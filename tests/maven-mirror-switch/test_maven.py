import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

file = Path(__file__).resolve().parents[2] / "skills/maven-mirror-switch/scripts/maven.py"
spec = importlib.util.spec_from_file_location("mirror", file)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class TestMirror(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(t.name)
        self.root = Path.cwd()
        Path("pom.xml").write_text("<project/>")
        exe = self.root / "maven/bin/mvn"
        g = self.root / "maven/conf/settings.xml"
        g.parent.mkdir(parents=True)
        g.write_text("<settings><mirrors><mirror><id>nexus</id><mirrorOf>*</mirrorOf>"
                     "<url>https://repo.invalid/</url></mirror></mirrors></settings>")
        for p in [patch.object(m, "tool", return_value=str(exe)), patch.object(Path, "home", return_value=self.root),
                  patch.dict(os.environ, {"MAVEN_ARGS": ""}), patch.object(m, "command")]:
            p.start()
            self.addCleanup(p.stop)

    def test_comparable_worktrees_keep_distinct_local_fingerprints(self):
        jdk = self.root / "jdk"
        jdk.mkdir()
        (jdk / "release").write_text("jdk-a")
        results = []
        for name in ("candidate", "base"):
            tree = self.root / name
            tree.mkdir()
            os.chdir(tree)
            Path("pom.xml").write_text("<project/>")
            m.CONFIG.parent.mkdir()
            m.CONFIG.write_text("--settings\n.mvn/settings.xml\n")
            Path(".mvn/settings.xml").write_text("<settings/>")
            with patch.dict(os.environ, {"JAVA_HOME": str(jdk)}):
                info = m.inspect()[0]
            with patch.dict(os.environ, {"JAVA_HOME": jdk.as_posix() + "/"}):
                self.assertEqual(info["fingerprint"], m.inspect()[0]["fingerprint"])
            results.append(info)
        self.assertNotEqual(results[0]["fingerprint"], results[1]["fingerprint"])
        self.assertEqual(results[0]["portableFingerprint"], results[1]["portableFingerprint"])
        (jdk / "release").write_text("jdk-b")
        with patch.dict(os.environ, {"JAVA_HOME": str(jdk)}):
            self.assertNotEqual(results[1]["portableFingerprint"], m.inspect()[0]["portableFingerprint"])

    def test_config_is_not_mode(self):
        m.CONFIG.parent.mkdir()
        m.CONFIG.write_text("-B\n")
        self.assertEqual(m.inspect()[0]["configMode"], "company")
        with self.assertRaisesRegex(ValueError, "existing-config"):
            m.switch("home")
        self.assertEqual(m.CONFIG.read_text(), "-B\n")
        settings = Path(".mvn/settings.xml")
        settings.write_bytes(m.templates(str(self.root), True)[m.USER])
        m.CONFIG.write_text("--settings\n.mvn/settings.xml\n")
        self.assertEqual(m.inspect()[0]["configMode"], "mixed")

    def test_switch_restore_idempotent(self):
        m.command.return_value = (0, "Using mirror aliyun-public (a) for central (b)\n"
                                     "Using mirror blocked-external (a) for spring-milestone (b)")
        for i in range(2):
            self.assertEqual(m.switch("home")["executionMode"], "offline")
        self.assertEqual(m.switch("restore")["configMode"], "company")
        self.assertFalse(m.CONFIG.exists())
        self.assertFalse(m.DIR.exists())

    def test_rollback_and_user_edits(self):
        m.command.return_value = (1, "")
        with self.assertRaisesRegex(ValueError, "verification"):
            m.switch("home")
        self.assertFalse(m.CONFIG.exists())
        with patch.object(m, "verify"):
            m.switch("home", True)
        self.assertNotIn("--offline", m.CONFIG.read_text())
        m.CONFIG.write_text(m.CONFIG.read_text() + "-B\n")
        with self.assertRaisesRegex(ValueError, "changed"):
            m.switch("restore")
        self.assertTrue(m.CONFIG.exists())

    def test_fingerprint_and_safe_build(self):
        fp = m.inspect()[0]["fingerprint"]
        m.command.return_value = (1, "COMPILATION ERROR")
        self.assertEqual(m.build(["test"], expected=fp)["reason"], "compile")
        self.assertIn("-o", m.command.call_args.args[0])
        Path("pom.xml").write_text("<project> </project>")
        with self.assertRaisesRegex(ValueError, "environment-changed"):
            m.build(["test"], expected=fp)
        for args in [["deploy"], ["test", "-U"], ["test", "-Dmaven.repo.local=other"]]:
            with self.assertRaises(ValueError):
                m.build(args)
        os.environ["MAVEN_ARGS"] = "--settings custom.xml"
        self.assertEqual(m.inspect()[0]["configMode"], "custom")
        with self.assertRaisesRegex(ValueError, "custom-maven-args"):
            m.preflight(True)
        self.assertEqual(m.command.call_count, 1)

    @patch.object(m, "routes", return_value={"central":"nexus", "spring-milestone":"nexus"})
    @patch.object(m, "reachable")
    def test_recovery_is_bounded(self, reachable, routes):
        for available, err, count in [(False,"offline mode",1), (True,"COMPILATION ERROR",1),
                                      (True,"offline mode",3)]:
            reachable.return_value = available
            m.command.reset_mock()
            m.command.side_effect = [(1,err),(0,""),(0,"")]
            result = m.preflight(True)
            self.assertEqual(m.command.call_count, count)
            self.assertEqual(result["offlineVerified"], count == 3)
            self.assertIn("-o", m.command.call_args.args[0])
        m.command.reset_mock()
        m.command.side_effect = [(1,"offline mode"),(124,"")]
        self.assertEqual(m.preflight(True)["reason"], "timeout")
        self.assertEqual(m.command.call_count, 2)


if __name__ == "__main__":
    unittest.main()
