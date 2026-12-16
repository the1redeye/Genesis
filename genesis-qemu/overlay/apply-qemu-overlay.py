#!/usr/bin/env python3
"""Apply the candidate driver onto the supplied QEMU source archive's extracted root."""
from pathlib import Path
import sys, shutil
root=Path(sys.argv[1]).resolve()
if (root/'VERSION').read_text().strip()!='8.2.0':
    raise SystemExit('This overlay targets the received QEMU 8.2.0 fork only.')
iso_source=Path(__file__).resolve().parent/'genesis-iso.c'
disk_source=Path(__file__).resolve().parents[2]/'genesis-storage/qemu/genesis-disk.c'
meson=root/'block/meson.build'
contents=meson.read_text()
fragment="\n# Genesis V145 ISO protocol: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  block_ss.add(files('genesis-iso.c'))\nendif\n"
if fragment not in contents:
    if "'genesis-iso.c'" in contents:
        raise SystemExit('Unexpected prior Genesis patch; refusing overwrite.')
    meson.write_text(contents+fragment)
shutil.copyfile(iso_source,root/'block/genesis-iso.c')
disk_fragment="\n# Genesis writable disk protocol: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  block_ss.add(files('genesis-disk.c'))\nendif\n"
contents=meson.read_text()
if disk_fragment not in contents:
    if "'genesis-disk.c'" in contents:
        raise SystemExit('Unexpected prior Genesis writable patch; refusing overwrite.')
    meson.write_text(contents+disk_fragment)
shutil.copyfile(disk_source,root/'block/genesis-disk.c')
print('Genesis ISO and writable disk sources installed:',root)
