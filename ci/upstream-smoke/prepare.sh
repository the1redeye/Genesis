#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${RUNNER_TEMP:?RUNNER_TEMP must point at the QEMU build workspace}"
RUNTIME="$RUNNER_TEMP/qemu-output"
FIRMWARE="$RUNNER_TEMP/qemu-wasm/pc-bios"
TEST="$RUNNER_TEMP/upstream-boot-test"
mkdir -p "$TEST/qemu/rom" "$TEST/iso"
cp "$RUNTIME/qemu-system-x86_64" "$TEST/qemu/out.js"
cp "$RUNTIME/qemu-system-x86_64.wasm" "$RUNTIME/qemu-system-x86_64.worker.js" "$TEST/qemu/"
for name in bios-256k.bin bios.bin vgabios-stdvga.bin vgabios.bin kvmvapic.bin linuxboot_dma.bin efi-virtio.rom; do
  cp "$FIRMWARE/$name" "$TEST/qemu/rom/$name"
done
as --32 "$HERE/boot.S" -o "$TEST/boot.o"
ld -m elf_i386 -Ttext 0x7c00 --oformat binary "$TEST/boot.o" -o "$TEST/iso/boot.img"
[[ "$(wc -c < "$TEST/iso/boot.img")" -eq 2048 ]]
xorriso -as mkisofs -R -V UPSTREAM_PROBE -b boot.img -c boot.cat -no-emul-boot -boot-load-size 4 -o "$TEST/probe.iso" "$TEST/iso"
python3 - "$TEST/probe.iso" <<'PY'
from pathlib import Path
import struct, sys
b=Path(sys.argv[1]).read_bytes()
assert b[16*2048:16*2048+7]==b'\x01CD001\x01'
r=next(b[i:i+2048] for i in range(17*2048,min(len(b),32*2048),2048) if b[i:i+7]==b'\x00CD001\x01')
cat=struct.unpack_from('<I',r,71)[0]*2048
v=b[cat:cat+32]
assert len(v)==32 and v[0]==1 and v[30:32]==b'\x55\xaa' and sum(struct.unpack('<16H',v))%65536==0
e=b[cat+32:cat+64]
assert e[0]==0x88 and e[1]==0
lba=struct.unpack_from('<I',e,8)[0]
assert b'UPSTREAM_QEMU_X86_BOOT_OK\n' in b[lba*2048:(lba+1)*2048]
print('Verified El Torito boot catalog and probe code')
PY
cp "$HERE/browser.mjs" "$TEST/browser.mjs"
mkdir -p "$TEST/vendor"
cp "$(node -p "require.resolve('xterm')")" "$TEST/vendor/xterm.js"
cp "$(node -p "require.resolve('xterm-pty')")" "$TEST/vendor/xterm-pty.js"
cp node_modules/xterm/css/xterm.css "$TEST/vendor/xterm.css"
