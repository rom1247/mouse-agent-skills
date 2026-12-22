"""One foreground lease per linked worktree. No project-supplied shell or Compose file."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time

CATALOG = json.loads(Path(__file__).with_name("images.json").read_text(encoding="utf8"))
IMAGES = {k: (v["image"], v["port"]) for k, v in CATALOG.items()}
LABEL = "org.openspec.test.owner"
MARKER = Path("test-environment.json")


class Blocked(Exception):
    pass


def check(ok, reason):
    if not ok:
        raise Blocked(reason)


def run(*args, stdin=None, timeout=20, cwd=None):
    try:
        proc = subprocess.run(args, input=stdin, capture_output=True, timeout=timeout, cwd=cwd,
                              encoding="utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        raise Blocked("tool-unavailable") from None
    check(proc.returncode == 0, "command-failed")
    return proc.stdout.strip()


def docker(*args, **kw):
    return run("docker", *args, **kw)


def compose():
    if shutil.which("docker-compose"):
        return ["docker-compose"]
    docker("compose", "version")
    return ["docker", "compose"]


def nonce():
    return secrets.token_hex(12)


def elapsed(start):
    return round((time.monotonic() - start) * 1000)


def config():
    check(MARKER.is_file() and MARKER.resolve() == MARKER.absolute(), "missing-adapter")
    data = json.loads(MARKER.read_text("utf-8-sig"))
    services = data.get("services")
    check(data.get("version") == 1 and isinstance(services, list) and services and
          len(set(services)) == len(services) and all(s in IMAGES for s in services), "invalid-adapter")
    return services


def specification(state):
    # Admin secrets are generated inside the container, never passed to Docker or stored in Git.
    services = {}
    for name in state["images"]:
        image, port = IMAGES[name]
        start = "umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \\n' > /run/pw; test -s /run/pw; "
        if name == "mysql":
            start += "export MYSQL_ROOT_PASSWORD_FILE=/run/pw; exec docker-entrypoint.sh mysqld"
        else:
            start += """printf 'requirepass %s\\n' "$$(cat /run/pw)" > /run/redis.conf; chown redis /run/redis.conf; exec docker-entrypoint.sh redis-server /run/redis.conf"""
        services[name] = {"image": image, "pull_policy": "never", "entrypoint": ["sh", "-ec", start],
                          "command": [], "labels": {LABEL: state["owner"]}, "tmpfs": ["/run"],
                          "ports": [f"127.0.0.1::{port}"]}
    return {"services": services, "networks": {"default": {"labels": {LABEL: state["owner"]}}}}


def sql(cid, statement):
    return docker("exec", "-i", cid, "sh", "-ec",
                  'MYSQL_PWD="$(cat /run/pw)" exec mysql --protocol=TCP -h127.0.0.1 -uroot -N -B',
                  stdin=statement + "\n", timeout=8)


def redis(cid, command):
    result = docker("exec", "-i", cid, "sh", "-ec",
                    'REDISCLI_AUTH="$(cat /run/pw)" exec redis-cli --raw', stdin=command + "\n")
    check(not re.search(r"(?m)^(ERR|NOAUTH|WRONGPASS|NOPERM)", result), "redis-failed")
    return result


class Environment:
    def __init__(self):
        top, git, common = run("git", "rev-parse", "--path-format=absolute", "--show-toplevel",
                               "--absolute-git-dir", "--git-common-dir").splitlines()
        self.root = Path(git).resolve()
        check(Path(top).resolve() == Path.cwd() and self.root != Path(common).resolve(), "linked-tree-required")
        self.file = self.root / "environment.json"
        self.identity = hashlib.sha256(str(self.root).encode()).hexdigest()
        self.state = None

    @contextlib.contextmanager
    def locked(self):
        lock = self.root / "environment.lock"
        # Kernel locks are released on process death. Keep the inode stable for competing callers.
        guard = self.root / "environment.guard"
        check(guard.resolve() == guard and lock.resolve() == lock, "invalid-state")
        with guard.open("a+b") as handle:
            handle.seek(0)
            try:
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise Blocked("environment-busy") from None
            lock.unlink(missing_ok=True)
            with lock.open("x") as out:
                out.write(str(os.getpid()))
            try:
                yield
            finally:
                lock.unlink(missing_ok=True)

    def save(self):
        tmp = self.file.with_suffix("." + nonce())
        tmp.write_text(json.dumps(self.state), encoding="utf-8")
        tmp.replace(self.file)

    def load(self):
        if self.file.exists():
            check(self.file.resolve() == self.file, "invalid-state")
            s = json.loads(self.file.read_text("utf-8"))
            check(re.fullmatch("[a-f0-9]{24}", s["id"]) and s["owner"] == self.identity + s["id"]
                  and set(s["images"]) <= IMAGES.keys(), "ownership-mismatch")
            self.state = s

    def resources(self):
        s = self.state
        owner = s["owner"]
        ids = docker("ps", "-aq", "--no-trunc", "--filter", "label=" + LABEL + "=" + owner).splitlines()
        found = {}
        for cid in ids:
            info = json.loads(docker("inspect", cid))[0]
            labels = info["Config"]["Labels"]
            service = labels.get("com.docker.compose.service")
            check(labels.get("com.docker.compose.project") == "os" + s["id"] and labels.get(LABEL) == owner
                  and service in s["images"] and service not in found and
                  s["containers"].get(service, cid) == cid, "ownership-mismatch")
            found[service] = info
        return found

    def cleanup(self):
        if not self.state:
            return
        s = self.state
        for info in self.resources().values():
            docker("rm", "-fv", info["Id"], timeout=40)
        networks = docker("network", "ls", "-q", "--no-trunc", "--filter", "label=" + LABEL + "=" + s["owner"])
        for network in networks.splitlines():
            info = json.loads(docker("network", "inspect", network))[0]
            check(info["Name"] == "os" + s["id"] + "_default" and not info["Containers"] and
                  info["Labels"].get(LABEL) == s["owner"], "network-mismatch")
            docker("network", "rm", network)
        self.file.unlink()
        self.state = None

    def prepare(self, images):
        start = time.monotonic()
        if self.state and (images != self.state["images"] or self.state.get("lease")):
            self.cleanup()
        if self.state:
            found = self.resources()
            if set(found) != set(images) or any(not x["State"]["Running"] for x in found.values()):
                self.cleanup()
        cold = not self.state
        if cold:
            uid = nonce()
            self.state = dict(owner=self.identity + uid, id=uid, images=images, containers={})
            self.save()
            run(*compose(), "--project-name", "os" + uid, "-f", "-", "up", "-d", "--pull", "never",
                stdin=json.dumps(specification(self.state)), cwd=self.root, timeout=90)
            found = self.resources()
        check(set(found) == set(images), "missing-service")
        ports = {}
        for name, info in found.items():
            cid = info["Id"]
            check(info["Image"] == images[name], "image-changed")
            self.state["containers"][name] = cid
            binding = info["NetworkSettings"]["Ports"][str(IMAGES[name][1]) + "/tcp"]
            check(len(binding) == 1 and binding[0]["HostIp"] == "127.0.0.1", "unsafe-binding")
            ports[name] = int(binding[0]["HostPort"])
            self.save()
            deadline = time.monotonic() + 60
            while True:
                try:
                    if name == "mysql":
                        check(sql(cid, "CREATE TEMPORARY TABLE mysql.env_probe(i int); INSERT INTO mysql.env_probe VALUES(1); SELECT i FROM mysql.env_probe;") == "1", "mysql-not-ready")
                    else:
                        check(redis(cid, "SET envprobe 1 EX 5\nGET envprobe\nDEL envprobe") == "OK\n1\n1", "redis-not-ready")
                    break
                except Blocked:
                    check(time.monotonic() < deadline, name + "-not-ready")
                    time.sleep(0.4)
        return ports, {"mode": "task", "runId": self.state["id"], "images": images, "started": cold,
                       "adapter": 1, "prepareMs": elapsed(start)}

    @contextlib.contextmanager
    def lease(self, ports, evidence):
        start = time.monotonic()
        db = "p" + nonce()
        user, observer = db, "o" + db[1:]
        self.state["lease"] = db
        self.save()
        ids = self.state["containers"]
        env = {}
        if "mysql" in ids:
            pw, opw = nonce(), nonce()
            sql(ids["mysql"], f"""CREATE DATABASE {db};
CREATE USER '{user}'@'%' IDENTIFIED BY '{pw}';
GRANT ALL ON {db}.* TO '{user}'@'%';
CREATE USER '{observer}'@'%' IDENTIFIED BY '{opw}';
GRANT SELECT ON {db}.* TO '{observer}'@'%';
GRANT SELECT ON performance_schema.threads TO '{observer}'@'%';
GRANT SELECT ON performance_schema.data_locks TO '{observer}'@'%';
GRANT SELECT ON performance_schema.data_lock_waits TO '{observer}'@'%';""")
            env.update(PIPELINE_DB_NAME=db, PIPELINE_DB_PORT=str(ports["mysql"]), PIPELINE_DB_PASSWORD=pw,
                       PIPELINE_OBSERVER=observer, PIPELINE_OBSERVER_PASSWORD=opw)
        if "redis" in ids:
            pw = nonce()
            result = redis(ids["redis"], f"ACL SETUSER {user} reset on >{pw} ~{db}:* &{db}:* +get +set +del +ping +expire +ttl")
            check(result == "OK", "redis-acl")
            env.update(PIPELINE_REDIS_PORT=str(ports["redis"]), PIPELINE_REDIS_USER=user,
                       PIPELINE_REDIS_PASSWORD=pw, PIPELINE_REDIS_PREFIX=db + ":")
        evidence.update(buildId=db, allocateMs=elapsed(start))
        try:
            yield env
        finally:
            start = time.monotonic()
            if "mysql" in ids:
                check(sql(ids["mysql"], f"SELECT COUNT(*) FROM information_schema.processlist WHERE USER IN ('{user}','{observer}');") == "0", "active-connections")
                sql(ids["mysql"], f"DROP USER '{user}'@'%', '{observer}'@'%'; DROP DATABASE {db};")
            if "redis" in ids:
                check(redis(ids["redis"], f"ACL DELUSER {user}") == "1", "redis-release")
                # Only the bounded test ACL can write these keys. Never flush a shared database.
                redis(ids["redis"], f"""EVAL "local k=redis.call('keys','{db}:*'); for _,v in ipairs(k) do redis.call('unlink',v) end; return #k" 0""")
            self.state.pop("lease")
            self.save()
            evidence.update(released=True, releaseMs=elapsed(start))


def images():
    compose()
    return {s: docker("image", "inspect", "--format", "{{.Id}}", IMAGES[s][0]) for s in config()}


def main(args):
    env = Environment()
    check(not os.getenv("DOCKER_HOST") and docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}").startswith(("npipe://", "unix://")), "local-engine-required")
    op, *rest = args
    if op == "detect":
        return {"images": images()}
    with env.locked():
        env.load()
        if op == "cleanup":
            env.cleanup()
            return {"clean": True}
        if op == "status":
            return {"active": bool(env.state), "services": list(env.resources()) if env.state else []}
        check(op in ("prepare", "recover", "run"), "usage")
        if op == "run":
            check(rest and rest[0] == "run", "invalid-build")
        selected = images()
        try:
            ports, evidence = env.prepare(selected)
        except Blocked:
            env.cleanup()
            raise
        if op != "run":
            return evidence
        helper = Path(__file__).resolve().parents[2] / "maven-mirror-switch/scripts/maven.py"
        with env.lease(ports, evidence) as extra:
            evidence["buildStartedAt"] = time.time_ns() // 1_000_000
            result = subprocess.run([sys.executable, "-I", str(helper), *rest],
                                    stdout=subprocess.PIPE, env={**os.environ, **extra})
            data = json.loads(result.stdout)
        return {**data, "environment": evidence}


if __name__ == "__main__":
    try:
        output = main(sys.argv[1:])
    except Blocked as exc:
        output = {"error": str(exc)}
    except Exception:
        output = {"error": "environment-failed"}
    print(json.dumps(output))
    sys.exit(output.get("exitCode", int("error" in output)))
