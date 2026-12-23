"""Maven 3.9+ diagnostics, project-local switches and guarded offline builds."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

CONFIG = Path(".mvn/maven.config")
DIR = Path(".mvn/mirror-switch")
MANIFEST = DIR / "manifest.json"
GLOBAL = DIR / "global.xml"
USER = DIR / "user.xml"
PUBLIC = "https://maven.aliyun.com/repository/public"
FLAGS = ["--global-settings", GLOBAL.as_posix(), "--settings", USER.as_posix()]
PROBE = """<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId>
<artifactId>probe</artifactId><version>1</version><repositories>
<repository><id>spring-milestone</id><url>https://example.invalid/repo</url></repository>
</repositories></project>"""


def require(ok, error):
    if not ok:
        raise ValueError(error)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sha(p):
    return digest(p.read_bytes()) if p.is_file() else None


def settings(p):
    if not p.exists():
        return {}, None
    root = ET.parse(p).getroot()
    for el in root.iter():
        el.tag = el.tag.split("}")[-1]
    require(root.tag == "settings", "invalid-settings")
    mirrors = {}
    for m in root.findall("./mirrors/mirror"):
        mirrors[m.findtext("id")] = tuple((m.findtext(k) or "").strip()
                                         for k in ("mirrorOf", "url", "blocked"))
    return mirrors, root.findtext("localRepository")


def tool():
    exe = shutil.which("mvn")
    require(exe, "system-maven-missing")
    return str(Path(exe).resolve())


def command(args, timeout, cwd=None, env=None, echo=False):
    if os.name == "nt":
        require(not any(re.search(r'["&|<>^%!\r\n]', a) for a in args), "unsafe-cmd-argument")
    with tempfile.TemporaryFile() as log:
        proc = subprocess.Popen([tool(), *args], cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=log, stderr=subprocess.STDOUT, start_new_session=os.name != "nt")
        try:
            code = proc.wait(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as exc:
            if os.name == "nt":
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
            else:
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait(timeout=10)
            if isinstance(exc, KeyboardInterrupt):
                raise
            code = 124
        log.seek(0)
        if echo:
            shutil.copyfileobj(log, sys.stderr.buffer)
            log.seek(0)
        return code, log.read().decode("utf8", "replace")


def inspect():
    exe = Path(tool())
    g = exe.parents[1] / "conf/settings.xml"
    u = Path.home() / ".m2/settings.xml"
    original = (g, u)
    tokens = CONFIG.read_text("utf-8-sig").splitlines() if CONFIG.exists() else []
    tokens = [t.strip() for t in tokens if t.strip() and not t.strip().startswith("#")]
    custom = bool(os.getenv("MAVEN_ARGS", "").strip())
    paths = {}
    it = iter(tokens)
    for arg in it:
        opt, _, val = arg.partition("=")
        if opt in ("-s", "--settings", "-gs", "--global-settings"):
            key = "global" if opt in ("-gs", "--global-settings") else "user"
            value = val or next(it, "")
            require(value and key not in paths and Path(value).is_file(), "ambiguous-settings")
            paths[key] = Path(value).resolve()
        elif arg not in ("-B", "--batch-mode", "-o", "--offline", "-ntp", "--no-transfer-progress"):
            custom = True
    g, u = paths.get("global", g), paths.get("user", u)
    gm, gr = settings(g)
    um, ur = settings(u)
    active = {k: v for k, v in {**gm, **um}.items() if v[2] != "true"}
    nexus = active.get("nexus")
    home = active.get("aliyun-public", ())[:2] == ("central", PUBLIC)
    mode = "custom"
    if not custom:
        if nexus and home:
            mode = "mixed"
        elif nexus and nexus[0] == "*" and len(active) == 1:
            mode = "company"
        elif home and len(active) == 1:
            mode = "home"
    repo = (ur or gr or str(Path.home() / ".m2/repository")).replace(
        "$" + "{user.home}", str(Path.home()))
    env = {k: os.environ.get(k) for k in ("JAVA_HOME", "MAVEN_ARGS", "MAVEN_OPTS", "JAVA_TOOL_OPTIONS")}
    if env["JAVA_HOME"]:
        env["JAVA_HOME"] = os.path.normcase(str(Path(env["JAVA_HOME"]).resolve()))
    java = Path(env["JAVA_HOME"]) / "release" if env["JAVA_HOME"] else Path(shutil.which("java") or ".")
    files = [CONFIG, g, u, Path(".mvn/jvm.config"), Path(".mvn/extensions.xml"), Path("pom.xml"), exe, java]
    files.extend(sorted((exe.parents[1] / "lib").glob("maven-core-*.jar")))
    inputs = [env, [(os.path.normcase(str(p)), sha(p)) for p in files]]
    def portable_path(p):
        resolved = p.resolve()
        if resolved.is_relative_to(Path.cwd()):
            return os.path.normcase(str(resolved.relative_to(Path.cwd())))
        return os.path.normcase(str(resolved))
    portable = digest(json.dumps([env, [(portable_path(p), sha(p)) for p in files]]).encode())
    fingerprint = digest(json.dumps([str(Path.cwd()), *inputs]).encode())
    info = dict(configMode=mode, localRepository=repo, fingerprint=fingerprint, portableFingerprint=portable,
                managed=MANIFEST.exists(), projectConfig=CONFIG.exists(), executionMode="offline"
                if "-o" in tokens or "--offline" in tokens else "default",
                systemMaven=str(exe), javaHome=env["JAVA_HOME"])
    return info, (g, u), original, nexus


def routes(paths, info=None):
    args = ["-B", "-o", "-X", "validate"]
    for flag, path in zip(("-gs", "-s"), paths):
        if path.exists():
            args.extend([flag, str(path.resolve())])
    with tempfile.TemporaryDirectory() as name:
        (Path(name) / "pom.xml").write_text(PROBE, "utf8")
        code, log = command(args, 20, name, {**os.environ, "MAVEN_ARGS": ""})
    require(code == 0, "mirror-verification-failed")
    if info is not None:
        for key, pattern in [("mavenVersion", r"Apache Maven ([\d.]+)"), ("javaVersion", r"Java version: ([\w.+-]+)")]:
            version = re.search(pattern, log)
            info[key] = version.group(1) if version else None
    found = {r: m for m, r in re.findall(r"Using mirror (\S+) .*? for (\S+) ", log)}
    return {k: found.get(k, "direct") for k in ("central", "spring-milestone")}


def reachable(nexus, original):
    if not nexus or not any(settings(p)[0].get("nexus") == nexus for p in original):
        return None
    url = urlsplit(nexus[1])
    if url.scheme not in ("http", "https") or url.username or not url.hostname:
        return None
    try:
        cls = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
        conn = cls(url.hostname, url.port, timeout=2)
        try:
            conn.request("HEAD", url.path or "/")
            return 200 <= conn.getresponse().status < 400
        finally:
            conn.close()
    except (OSError, http.client.HTTPException):
        return False


def verify(mode, paths):
    actual = routes(paths)
    expected = ["nexus", "nexus"] if mode == "company" else ["aliyun-public", "blocked-external"]
    require(list(actual.values()) == expected, "unexpected-mirror-routes")
    return actual


def templates(repo, public):
    require(Path(repo).is_absolute() and "$" not in repo, "unresolved-local-repository")
    root = ET.Element("settings")
    ET.SubElement(root, "localRepository").text = repo
    mirrors = ET.SubElement(root, "mirrors")
    for mid, match, url in [("aliyun-public", "central", PUBLIC),
                            ("blocked-external", "*", "http://0.0.0.0/")]:
        el = ET.SubElement(mirrors, "mirror")
        for key, val in [("id", mid), ("mirrorOf", match), ("url", url)]:
            ET.SubElement(el, key).text = val
        if mid == "blocked-external":
            ET.SubElement(el, "blocked").text = "true"
    files = {GLOBAL: b"<settings/>\n", USER: ET.tostring(root, encoding="utf-8"),
             CONFIG: ("\n".join(FLAGS + ([] if public else ["--offline"])) + "\n").encode()}
    files[MANIFEST] = json.dumps({p.as_posix(): digest(v) for p, v in files.items()}).encode()
    return files


def switch(action, public=False):
    require(Path("pom.xml").is_file(), "run-at-project-root")
    for p in (CONFIG.parent, DIR, CONFIG, GLOBAL, USER, MANIFEST):
        require(p.absolute() == p.resolve(), "linked-config")
    info, paths, original, _ = inspect()
    if MANIFEST.exists():
        files = templates(info["localRepository"], info["executionMode"] != "offline")
        require(all(sha(p) == digest(v) for p, v in files.items()), "managed-config-changed")
    if action == "home":
        require(not os.getenv("MAVEN_ARGS"), "custom-maven-args")
        if MANIFEST.exists():
            require(public == (info["executionMode"] != "offline"), "restore-before-changing-policy")
            return dict(info, routes=verify("home", paths))
        require(not CONFIG.exists() and not DIR.exists() and not Path(".mvn/settings.xml").exists(),
                "existing-config-preserved")
        files = templates(info["localRepository"], public)
        DIR.mkdir(parents=True)
        created = []
        try:
            for p, data in files.items():
                with p.open("xb") as f:
                    created.append(p)
                    f.write(data)
            return dict(inspect()[0], routes=verify("home", (GLOBAL, USER)))
        except BaseException:
            for p in reversed(created):
                if sha(p) == digest(files[p]):
                    p.unlink()
            if not any(DIR.iterdir()):
                DIR.rmdir()
            raise
    if action == "company":
        require(not os.getenv("MAVEN_ARGS"), "custom-maven-args")
        verify("company", original)
    if MANIFEST.exists():
        try:
            for p in (CONFIG, USER, GLOBAL, MANIFEST):
                require(sha(p) == digest(files[p]), "config-changed")
                p.unlink()
            DIR.rmdir()
        except BaseException:
            for p, data in files.items():
                if not p.exists():
                    with p.open("xb") as f:
                        f.write(data)
            raise
    info = inspect()[0]
    if action == "company":
        require(info["configMode"] == "company", "custom-config-preserved")
    return info


def classify(code, log):
    if code == 0:
        return "ok"
    if code == 124:
        return "timeout"
    if re.search("offline mode|could not (transfer|resolve|find artifact)|non-resolvable|"
                 "cannot access .* offline|pluginresolutionexception", log, re.I):
        return "dependency"
    if re.search(r"COMPILATION ERROR|Compilation failure", log, re.I):
        return "compile"
    return "build"


def preflight(recover=False, skip_git=False):
    require(Path("pom.xml").is_file(), "run-at-project-root")
    require(not os.getenv("MAVEN_ARGS"), "custom-maven-args")
    info, paths, original, nexus = inspect()
    info.update(routes=routes(paths, info), nexusReachable=reachable(nexus, original), recoveryAttempts=0)
    args = ["-B", "-DskipTests", "test"]
    if skip_git:
        args.insert(1, "-Dmaven.gitcommitid.skip=true")
    start = time.monotonic()
    code, log = command(["-o", *args], 300)
    if (classify(code, log) == "dependency" and recover and info["configMode"] == "company"
            and paths == original and info["nexusReachable"] and info["executionMode"] != "offline"
            and set(info["routes"].values()) == {"nexus"}):
        info["recoveryAttempts"] = 1
        code, log = command(["-nsu", *args], 120)
        if not code:
            code, log = command(["-o", *args], 300)
    info.update(executionMode="offline" if not code or classify(code, log) == "compile" else "blocked", offlineVerified=code == 0,
                skipGit=skip_git, reason=classify(code, log), exitCode=code,
                elapsedMs=round((time.monotonic()-start)*1000))
    return info


def build(args, timeout=1200, expected=None, skip_git=False):
    require(not os.getenv("MAVEN_ARGS"), "custom-maven-args")
    info = inspect()[0]
    require(not expected or info["fingerprint"] == expected, "environment-changed")
    allowed = {"test", "verify", "compile", "test-compile", "package", "clean", "validate"}
    require(any(a in allowed for a in args) and all(
        a in allowed or re.fullmatch(r"-D[\w.-]+(=[\w./,:#=+-]+)?", a) and
        not a.startswith(("-Dmaven.repo.", "-Dmaven.ext.", "-Duser.home", "-Dsettings."))
        for a in args), "unsupported-build-arguments")
    flags = ["-o", "-B"] + (["-Dmaven.gitcommitid.skip=true"] if skip_git else [])
    start = time.monotonic()
    code, log = command(flags + args, timeout, echo=True)
    counts = re.findall(r"Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)", log)
    return dict(exitCode=code, reason=classify(code, log), fingerprint=info["fingerprint"],
                elapsedMs=round((time.monotonic()-start)*1000), executionMode="offline",
                commandDigest=digest(json.dumps(flags + args).encode()),
                lastSummary=list(map(int, counts[-1])) if counts else None)


def main():
    if sys.argv[1:2] == ["run"]:
        args = sys.argv[2:]
        require("--" in args, "missing-separator")
        options = argparse.ArgumentParser()
        options.add_argument("--expected")
        options.add_argument("--skip-git", action="store_true")
        options.add_argument("--timeout", type=int, default=1200)
        opts = options.parse_args(args[:args.index("--")])
        require(0 < opts.timeout <= 7200, "invalid-timeout")
        result = build(args[args.index("--")+1:], opts.timeout, opts.expected, opts.skip_git)
        print(json.dumps(result))
        return result["exitCode"]
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["status", "doctor", "auto", "home", "restore", "company"])
    parser.add_argument("--public-only", action="store_true")
    parser.add_argument("--recover", action="store_true")
    parser.add_argument("--skip-git", action="store_true")
    opts = parser.parse_args()
    if opts.action in ("home", "company", "restore"):
        result = switch(opts.action, opts.public_only)
    elif opts.action == "auto":
        result = preflight(opts.recover, opts.skip_git)
    else:
        result, paths, original, nexus = inspect()
        if opts.action == "doctor" and os.getenv("MAVEN_ARGS"):
            result.update(routes=None, nexusReachable=None, warning="custom-maven-args")
        elif opts.action == "doctor":
            result.update(routes=routes(paths, result), nexusReachable=reachable(nexus, original))
    print(json.dumps(result))
    return result.get("exitCode", 0)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, ET.ParseError, subprocess.SubprocessError) as exc:
        print(json.dumps(dict(error=str(exc) if type(exc) is ValueError and
                              re.fullmatch("[a-z-]+", str(exc)) else "maven-environment-error")))
        sys.exit(2)
