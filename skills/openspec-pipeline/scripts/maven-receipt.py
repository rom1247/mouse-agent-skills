"""Trusted single-module Surefire adapter. Run with python -I and literal test class names."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from uuid import uuid4
import xml.etree.ElementTree as ET


def run(classes):
    nonce = os.environ["PIPELINE_NONCE"]
    if not classes or not all(re.fullmatch(r"[A-Za-z_][\w.]*", name) for name in classes):
        raise ValueError("Use exact Java class names")
    suffix = uuid4().hex
    output = Path("target/surefire-reports")
    if os.environ.get("MAVEN_ARGS"):
        raise ValueError("Check custom MAVEN_ARGS before using the offline adapter")
    proc = subprocess.run([shutil.which("mvn",path=os.environ["PATH"]), "-o", "-B", "test", "-Dtest=" + ",".join(classes),
                           "-Dsurefire.reportNameSuffix=" + suffix],
                          stdout=sys.stderr, check=False)
    passed, failed = set(), set()
    for report in output.glob("TEST-*-" + suffix + ".xml"):
        for case in ET.parse(report).iter("testcase"):
            name = case.attrib["classname"].removesuffix("(" + suffix + ")") + "#" + case.attrib["name"]
            if case.find("skipped") is not None:
                raise ValueError("Unexpected skip " + name)
            if case.find("failure") is not None or case.find("error") is not None:
                failed.add(name)
            else:
                passed.add(name)
    if not (passed or failed) or passed & failed or proc.returncode != int(bool(failed)):
        raise RuntimeError("No trustworthy Surefire result. Check reportNameSuffix support and build logs.")
    print(json.dumps(dict(nonce=nonce, passed=sorted(passed), failed=sorted(failed))))
    return proc.returncode


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
