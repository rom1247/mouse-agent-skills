import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import shutil
import unittest
from unittest.mock import patch

file = Path(__file__).resolve().parents[2] / "skills/test-environment/scripts/environment.py"
spec = importlib.util.spec_from_file_location("test_environment", file)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class EnvironmentTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        for args in (["init", "-q"], ["-c", "user.name=test", "-c", "user.email=t@example.org",
                                       "commit", "--allow-empty", "-qm", "init"],
                     ["worktree", "add", "-q", "-b", "sample", "sample"]):
            subprocess.run(["git", *args], check=True)
        os.chdir("sample")
        self.manager = mod.Environment()

    def test_exclusive_lock_and_owner(self):
        with self.manager.locked():
            with self.assertRaisesRegex(mod.Blocked, "busy"):
                with mod.Environment().locked():
                    self.fail()
        self.manager.file.write_text(json.dumps(dict(id="a"*24, owner="wrong")))
        with self.assertRaisesRegex(mod.Blocked, "ownership"):
            self.manager.load()

    @unittest.skipUnless(os.getenv("PIPELINE_SPRING_TEST") == "1", "requires cached Maven dependencies and Docker")
    def test_spring_leases(self):
        shutil.copytree(file.parents[3] / "tests/fixtures/spring-lease", ".", dirs_exist_ok=True)
        script = file.with_name("project.mjs")
        for op in ("apply", "verify"):
            data = json.loads(subprocess.check_output(["node", str(script), op, "."]))
            self.assertEqual(data["status"], "READY")
        env = self.manager
        mvn = [shutil.which("mvn"), "-o", "test"]
        with env.locked():
            try:
                ports, evidence = env.prepare(mod.images())
                for _ in range(2):
                    with env.lease(ports, evidence) as extra:
                        subprocess.run(mvn, env={**os.environ, **extra}, check=True, timeout=150)
                    self.assertTrue(evidence["released"])
            finally:
                env.cleanup()
        subprocess.run(mvn, check=True, timeout=150)

    def test_process_death_releases_lock(self):
        script = ("import os,sys; sys.path.insert(0,sys.argv[1]); import environment as e; "
                  "guard=e.Environment().locked(); guard.__enter__(); os._exit(0)")
        subprocess.run([os.sys.executable, "-B", "-c", script, str(file.parent)], check=True)
        with self.manager.locked():
            self.assertTrue((self.manager.root / "environment.lock").exists())

    def test_wrong_container_never_deleted_and_failed_cleanup_keeps_state(self):
        env = self.manager
        uid = "a" * 24
        env.state = dict(id=uid, owner=env.identity + uid, images={"mysql": "img"},
                         containers={"mysql": "known"})
        env.save()
        labels = {"com.docker.compose.service": "mysql", "com.docker.compose.project": "os" + uid,
                  mod.LABEL: env.state["owner"]}
        info = json.dumps([{"Config": {"Labels": labels}, "Id": "foreign"}])
        with patch.object(mod, "docker", side_effect=["foreign", info]) as docker:
            with self.assertRaisesRegex(mod.Blocked, "ownership"):
                env.cleanup()
            self.assertEqual(docker.call_count, 2)
        with patch.object(env, "resources", return_value={"mysql": {"Id": "known"}}), \
             patch.object(mod, "docker", side_effect=mod.Blocked("cannot-remove")):
            with self.assertRaisesRegex(mod.Blocked, "cannot-remove"):
                env.cleanup()
        self.assertTrue(env.file.exists())

    def test_unhealthy_instance_times_out(self):
        env = self.manager
        env.state = dict(images={"mysql": "img"}, containers={"mysql": "known"})
        info = dict(Id="known", Image="img", State={"Running": True},
                    NetworkSettings={"Ports": {"3306/tcp": [{"HostIp": "127.0.0.1", "HostPort": "33060"}]}})
        with patch.object(env, "resources", return_value={"mysql": info}), \
             patch.object(mod, "sql", side_effect=mod.Blocked("not-ready")), \
             patch.object(mod.time, "monotonic", side_effect=[0, 0, 61]):
            with self.assertRaisesRegex(mod.Blocked, "mysql-not-ready"):
                env.prepare(env.state["images"])

    def test_no_arbitrary_services(self):
        mod.MARKER.write_text('{"version":1,"services":["other"]}')
        with self.assertRaisesRegex(mod.Blocked, "invalid-adapter"):
            mod.config()

    @unittest.skipUnless(os.getenv("PIPELINE_DOCKER_TEST") == "1", "requires local Docker images")
    def test_real_leases(self):
        env = self.manager
        mod.MARKER.write_text('{"version":1,"services":["mysql","redis"]}')
        with env.locked():
            try:
                images = mod.images()
                first, evidence = env.prepare(images)
                self.assertTrue(evidence["started"])
                with env.lease(first, evidence) as variables:
                    db = variables["PIPELINE_DB_NAME"]
                    mysql = env.state["containers"]["mysql"]
                    redis = env.state["containers"]["redis"]
                    mod.sql(mysql, f"CREATE TABLE {db}.sample (id INT); INSERT INTO {db}.sample VALUES (1);")
                    auth = "AUTH " + variables["PIPELINE_REDIS_USER"] + " " + variables["PIPELINE_REDIS_PASSWORD"]
                    self.assertIn("OK", mod.redis(redis, auth + "\nSET " + db + ":key 1"))
                    with self.assertRaises(mod.Blocked):
                        mod.redis(redis, auth + "\nSET other:key 1")
                    self.assertNotIn(variables["PIPELINE_DB_PASSWORD"], env.file.read_text())
                self.assertTrue(evidence["released"])
                self.assertEqual(mod.redis(redis, "EXISTS " + db + ":key"), "0")
                ports, evidence = env.prepare(images)
                self.assertFalse(evidence["started"])
                self.assertEqual(first, ports)
                with env.lease(ports, evidence) as variables:
                    self.assertNotEqual(db, variables["PIPELINE_DB_NAME"])
                    self.assertEqual(mod.sql(mysql, f"SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name='{db}';"), "0")
                # Another worktree must keep its own resources when this one is torn down.
                subprocess.run(["git", "worktree", "add", "-q", "-b", "other", "../other"], check=True)
                original = Path.cwd()
                try:
                    os.chdir("../other")
                    other = mod.Environment()
                    with other.locked():
                        try:
                            other_ports, _ = other.prepare({"redis": images["redis"]})
                            self.assertNotEqual(first["redis"], other_ports["redis"])
                            self.assertNotEqual(other.state["owner"], env.state["owner"])
                        finally:
                            other.cleanup()
                finally:
                    os.chdir(original)
                self.assertEqual(mod.redis(redis, "PING"), "PONG")
                mod.docker("stop", "-t", "1", redis)
                _, renewed = env.prepare(images)
                self.assertTrue(renewed["started"])
                self.assertNotEqual(redis, env.state["containers"]["redis"])
            finally:
                env.cleanup()
        self.assertFalse(env.file.exists())
