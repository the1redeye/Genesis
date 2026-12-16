#!/usr/bin/env python3
"""Apply the candidate driver onto the supplied QEMU source archive's extracted root."""
from pathlib import Path
import sys, shutil
root=Path(sys.argv[1]).resolve()
if (root/'VERSION').read_text().strip()!='8.2.0':
    raise SystemExit('This overlay targets the received QEMU 8.2.0 fork only.')
source=Path(__file__).resolve().parent/'genesis-iso.c'
meson=root/'block/meson.build'
contents=meson.read_text()
fragment="\n# Genesis V145 ISO protocol: Emscripten builds only.\nif cc.get_define('__EMSCRIPTEN__') != ''\n  block_ss.add(files('genesis-iso.c'))\nendif\n"
if fragment not in contents:
    if "'genesis-iso.c'" in contents:
        raise SystemExit('Unexpected prior Genesis patch; refusing overwrite.')
    meson.write_text(contents+fragment)
shutil.copyfile(source,root/'block/genesis-iso.c')
print('Genesis ISO source installed:',root)
