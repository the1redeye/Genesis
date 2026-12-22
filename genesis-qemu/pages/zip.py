#!/usr/bin/env python3
"""Write a Cloudflare Pages ZIP with site files at the archive root."""
from pathlib import Path
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1] if len(sys.argv) > 1 else root / 'build-output' / 'pages')
dest = Path(sys.argv[2] if len(sys.argv) > 2 else root / 'build-output' / 'genesis-bz8-pages.zip')
limit = 25 * 1024 * 1024
if not (source / 'index.html').is_file() or not (source / '_headers').is_file():
    raise SystemExit('Pages directory is missing index.html or _headers')
files = [path for path in source.rglob('*') if path.is_file()]
over = [(str(path.relative_to(source)), path.stat().st_size) for path in files if path.stat().st_size > limit]
if over:
    raise SystemExit('Pages asset exceeds 25 MiB: ' + str(over))
dest.parent.mkdir(parents=True, exist_ok=True)
if dest.exists():
    dest.unlink()
with zipfile.ZipFile(dest, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for path in files:
        archive.write(path, path.relative_to(source).as_posix())
with zipfile.ZipFile(dest) as archive:
    names = archive.namelist()
    if 'index.html' not in names or '_headers' not in names:
        raise SystemExit('ZIP is missing the Pages root files')
    if any(name.startswith('pages/') for name in names):
        raise SystemExit('ZIP files must be at the archive root')
print('GENESIS_PAGES_ZIP', dest, dest.stat().st_size)
