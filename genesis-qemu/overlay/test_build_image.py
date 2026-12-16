"""Exercise the Docker frontend fallback against a fake Docker CLI."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

helper = Path(__file__).with_name("build-image.sh")
directive = "# syntax = docker/dockerfile:1.5\n"
body = "FROM emscripten/emsdk:3.1.50\nRUN echo pinned-build\n"
with tempfile.TemporaryDirectory() as d:
    root = Path(d)
    docker = root / "docker"
    docker.write_text("""#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
record = Path(os.environ["CALLS"])
calls = json.loads(record.read_text())
calls.append({"args": sys.argv[1:], "recipe": sys.stdin.read()})
record.write_text(json.dumps(calls))
scenario = os.environ["SCENARIO"]
if len(calls) == 1 and scenario.startswith("frontend"):
    print("ERROR: failed to resolve source metadata for docker.io/docker/dockerfile:1.5: token request: 401 Unauthorized")
    sys.exit(1)
if scenario == "other-error":
    print("ERROR: failed to resolve source metadata for docker.io/emscripten/emsdk:3.1.50: 401 Unauthorized")
    sys.exit(1)
if len(calls) > 1 and scenario == "frontend-then-fail":
    print("ERROR: actual build failed")
    sys.exit(1)
""")
    docker.chmod(0o755)
    cases = [
        ("success", directive, 0, 1),
        ("frontend-then-success", directive, 0, 2),
        ("frontend-then-fail", directive, 1, 2),
        ("other-error", directive, 1, 1),
        ("frontend-unexpected-directive", "# syntax = docker/dockerfile:1.6\n", 1, 1),
    ]
    for scenario, header, expected, count in cases:
        record, recipe = root / "calls.json", root / "Dockerfile"
        record.write_text("[]")
        recipe.write_text(header + body)
        env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"],
                   SCENARIO=scenario, CALLS=str(record))
        result = subprocess.run(["bash", str(helper), "genesis-test", str(recipe)],
                                env=env, capture_output=True, text=True)
        calls = json.loads(record.read_text())
        assert (result.returncode == 0) == (expected == 0), (scenario, result)
        assert len(calls) == count, (scenario, calls)
        assert calls[0]["recipe"] == header + body
        assert all(c["args"] == ["build", "--progress=plain", "-t", "genesis-test", "-"] for c in calls)
        if count == 2:
            assert calls[1]["recipe"] == body, "Fallback changed build instructions"
        assert recipe.read_text() == header + body
        print("PASS:", scenario)
print("5 checks passed: external Dockerfile frontend fallback (mock Docker CLI)")
