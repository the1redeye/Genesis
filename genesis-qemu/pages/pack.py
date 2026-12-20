#!/usr/bin/env python3
"""Assemble a Cloudflare Pages directory from a compiled Genesis QEMU tree."""
from pathlib import Path
import shutil, sys, json, hashlib

root = Path(__file__).resolve().parents[1]
out = Path(sys.argv[1] if len(sys.argv) > 1 else root / 'build-output' / 'pages')
qemu = root / 'build-output' / 'qemu-web'
fixtures = root / 'build-output' / 'smoke'
if not (qemu / 'qemu-system-x86_64.wasm').is_file():
    raise SystemExit('Compile QEMU before packing Pages assets')
if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)

def copytree(src, dst):
    shutil.copytree(src, dst, dirs_exist_ok=True)

copytree(qemu, out / 'qemu')
copytree(root / 'smoke', out / 'smoke')
copytree(root / 'devices', out / 'devices')
vendor = out / 'vendor'
vendor.mkdir()
import os
qemu_modules = root / 'node_modules'
shutil.copyfile(qemu_modules / 'xterm' / 'lib' / 'xterm.js', vendor / 'xterm.js')
shutil.copyfile(qemu_modules / 'xterm' / 'css' / 'xterm.css', vendor / 'xterm.css')
xterm_pty = qemu_modules / 'xterm-pty' / 'index.js'
if not xterm_pty.is_file():
    xterm_pty = next((qemu_modules / 'xterm-pty').glob('*.js'))
shutil.copyfile(xterm_pty, vendor / 'xterm-pty.js')
copytree(root / 'overlay', out / 'overlay')
for name in ('genesis-ram', 'genesis-cpu', 'genesis-storage', 'genesis-net', 'genesis-rtc', 'genesis-control'):
    copytree(root.parent / name, out / name)
copytree(fixtures, out / 'fixtures')
shutil.copyfile(Path(__file__).with_name('index.html'), out / 'index.html')
shutil.copyfile(Path(__file__).with_name('_headers'), out / '_headers')

# Cloudflare Pages rejects individual assets over 25 MiB.
limit = 25 * 1024 * 1024
too_big = []
for path in out.rglob('*'):
    if path.is_file() and path.stat().st_size > limit:
        too_big.append((str(path.relative_to(out)), path.stat().st_size))
manifest = {
    'qemu_wasm_bytes': (qemu / 'qemu-system-x86_64.wasm').stat().st_size,
    'assets_over_25_mib': too_big,
    'sha256_wasm': hashlib.sha256((qemu / 'qemu-system-x86_64.wasm').read_bytes()).hexdigest(),
}
(out / 'pages-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
if too_big:
    raise SystemExit('Pages asset exceeds 25 MiB: ' + json.dumps(too_big))
print('GENESIS_PAGES_PACKED', out)
