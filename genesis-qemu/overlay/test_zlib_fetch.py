"""Exercise the generated Docker RUN shell against controlled local responses."""
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

PATCHER = Path(__file__).with_name("patch-dockerfile.py")
PINNED_HASH = "9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23"

with tempfile.TemporaryDirectory() as d:
    root = Path(d)
    source = root / "Dockerfile"
    generated = root / "generated.Dockerfile"
    source.write_text("ARG ZLIB_VERSION=1.3.1\nRUN curl -Ls https://zlib.net/zlib-$ZLIB_VERSION.tar.xz | tar xJC /zlib --strip-components=1\n")
    subprocess.run([sys.executable, str(PATCHER), str(source), str(generated)], check=True)
    fragment = generated.read_text().split("RUN ", 1)[1]
    # Keep the production pinned hash in the actual recipe. Only the isolated
    # shell test uses an independently generated fixture and its true checksum.
    assert fragment.count(PINNED_HASH) == 1
    assert "sha256sum -c -" in fragment
    good = root / "fixture.tar.gz"
    with tarfile.open(good, "w:gz") as tar:
        data = b"verified archive\n"
        info = tarfile.TarInfo("zlib-1.3.1/proof.txt")
        info.size = len(data)
        tar.addfile(info, io.BytesIO(data))
    fragment = fragment.replace(PINNED_HASH, hashlib.sha256(good.read_bytes()).hexdigest())
    archive, dest = root / "download.tar.gz", root / "extract"
    fragment = fragment.replace("/tmp/zlib-1.3.1.tar.gz", str(archive)).replace("-C /zlib ", f"-C {dest} ")
    binpath = root / "bin"
    binpath.mkdir()
    curl = binpath / "curl"
    curl.write_text("""#!/usr/bin/env python3
import os, pathlib, shutil, sys
url = next(x for x in sys.argv if x.startswith('https://'))
out = pathlib.Path(sys.argv[sys.argv.index('-o') + 1])
with open(os.environ['ATTEMPTS'], 'a') as f:
    f.write(url + '\\n')
action = os.environ['SCENARIO']
is_primary = 'github.com' in url
if (action == 'bad_primary' and is_primary) or action == 'both_bad':
    out.write_bytes(b'<html>not a tarball</html>')
elif action == 'transfer_error' and is_primary:
    sys.exit(22)
else:
    shutil.copyfile(os.environ['GOOD'], out)
""")
    curl.chmod(0o755)
    for scenario, expected, calls in [
        ("primary_ok", True, 1),
        ("bad_primary", True, 2),
        ("transfer_error", True, 2),
        ("both_bad", False, 6),
    ]:
        dest.mkdir(exist_ok=True)
        proof = dest / "proof.txt"
        proof.unlink(missing_ok=True)
        attempts = root / "attempts"
        attempts.write_text("")
        env = dict(os.environ, PATH=str(binpath) + os.pathsep + os.environ["PATH"], SCENARIO=scenario, ATTEMPTS=str(attempts), GOOD=str(good))
        p = subprocess.run(["sh", "-c", fragment], env=env, capture_output=True, text=True)
        assert (p.returncode == 0) == expected, (scenario, p.stdout, p.stderr)
        assert len(attempts.read_text().splitlines()) == calls, scenario
        assert not archive.exists(), scenario
        assert proof.exists() == expected, scenario
        if expected:
            assert proof.read_bytes() == b"verified archive\n"
        print("PASS:", scenario)
print("4 checks passed: verified download fallback using local response fixtures")
