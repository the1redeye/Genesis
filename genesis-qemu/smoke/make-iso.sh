#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${1:-$ROOT/../build-output/smoke}"
mkdir -p "$OUT"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/iso"
as --32 "$ROOT/boot.S" -o "$TMP/boot.o"
ld -m elf_i386 -Ttext 0x7c00 --oformat binary "$TMP/boot.o" -o "$TMP/iso/boot.img"
[[ "$(wc -c < "$TMP/iso/boot.img")" -eq 2048 ]]
xorriso -as mkisofs -R -V GENESIS_PROBE -b boot.img -c boot.cat -no-emul-boot -boot-load-size 4 -o "$OUT/probe.iso" "$TMP/iso"
python3 - "$OUT/probe.iso" <<'PY'
from pathlib import Path
import sys, struct
b=Path(sys.argv[1]).read_bytes()
assert b[16*2048:16*2048+7]==b'\x01CD001\x01'
# El Torito boot record and catalog must be valid and point at the actual marker.
r=next(b[i:i+2048] for i in range(17*2048,min(len(b),32*2048),2048) if b[i:i+7]==b'\x00CD001\x01')
assert r[7:39].rstrip(b'\x00 ')==b'EL TORITO SPECIFICATION'
cat=struct.unpack_from('<I',r,71)[0]*2048
v=b[cat:cat+32]; assert len(v)==32 and v[0]==1 and v[30:32]==b'\x55\xaa' and sum(struct.unpack('<16H',v))%65536==0
e=b[cat+32:cat+64]; assert e[0]==0x88 and e[1]==0
lba=struct.unpack_from('<I',e,8)[0]
assert b'GENESIS_V146_BOOTED\n' in b[lba*2048:(lba+1)*2048]
print('Verified ISO descriptor, El Torito catalog checksum, and boot image marker')
PY
