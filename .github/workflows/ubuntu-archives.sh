#!/usr/bin/env bash
# Genesis acceptance installs packages from Ubuntu archives only.
# Hosted runners also enable packages.microsoft.com. A 403 from that unused
# source makes apt-get update fail before any Genesis check runs.
set -euo pipefail

sudo python3 - <<'PY'
import pathlib

paths = [pathlib.Path("/etc/apt/sources.list")]
paths.extend(sorted(pathlib.Path("/etc/apt/sources.list.d").glob("*")))

for path in paths:
    if not path.is_file():
        continue
    text = path.read_text(errors="replace")
    if "packages.microsoft.com" not in text:
        continue
    if path.name.endswith(".sources"):
        uris = []
        for line in text.splitlines():
            if line.lower().startswith("uris:"):
                uris.append(line.split(":", 1)[1])
        if uris and all("packages.microsoft.com" in uri for uri in uris):
            path.unlink()
            print(f"removed unused apt source {path}")
            continue
        raise SystemExit(f"unexpected mixed apt source {path}")
    lines = []
    changed = False
    for line in text.splitlines(keepends=True):
        if "packages.microsoft.com" in line and not line.lstrip().startswith("#"):
            lines.append("# " + line)
            changed = True
        else:
            lines.append(line)
    if changed:
        path.write_text("".join(lines))
        print(f"disabled unused Microsoft entries in {path}")
PY
