#!/usr/bin/env bash
# Prepare a real BIOS-bootable Linux ISO for the next Genesis/QEMU acceptance.
# The upstream Tiny Core kernel and original initramfs bytes are preserved.
set -euo pipefail
OUT="${1:?Usage: prepare.sh OUTPUT_DIRECTORY [--writable]}"
WRITABLE=0
if [[ "${2:-}" == --writable ]]; then WRITABLE=1; elif [[ -n "${2:-}" ]]; then exit 2; fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
ISO="$TMP/TinyCorePure64-16.2.iso"
EXPECTED_SHA=774a47b91d1dc8a20fbd8b9b7570aaa3e770752a79f91220a6b85cc654e82ad6
for tool in sha256sum curl gzip cpio xorriso python3; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done
verified=0
for url in \
  https://distro.ibiblio.org/tinycorelinux/16.x/x86_64/release/TinyCorePure64-16.2.iso \
  https://mirror.cpsc.ucalgary.ca/mirror/tinycorelinux/16.x/x86_64/release/TinyCorePure64-16.2.iso; do
  rm -f "$ISO"
  if curl -fSL --retry 2 --connect-timeout 20 --max-time 180 "$url" -o "$ISO" \
    && printf '%s  %s\n' "$EXPECTED_SHA" "$ISO" | sha256sum -c -; then
    verified=1; break
  fi
  echo "Rejected mirror response: $url" >&2
done
[[ "$verified" == 1 ]] || { echo "No SHA-256-verified Tiny Core ISO" >&2; exit 1; }
SOURCE_BYTES="$(wc -c < "$ISO")"
mkdir -p "$TMP/tree/boot" "$TMP/tree/isolinux" "$TMP/init"
xorriso -osirrox on -indev "$ISO" \
  -extract /boot/vmlinuz64 "$TMP/tree/boot/vmlinuz64" \
  -extract /boot/corepure64.gz "$TMP/corepure64.gz"

# Append a separate initramfs member containing the test entrypoint. This does
# not replace or rebuild the original distro kernel/initial filesystem.
cat > "$TMP/init/genesis-probe-init" <<'SH'
#!/bin/sh
# PID 1 must be the instrumented script in the actual booted Linux kernel.
arch=$(/bin/busybox uname -m)
kernel=$(/bin/busybox uname -r)
if [ "$arch" != x86_64 ] || [ "$$" != 1 ]; then
  echo "GENESIS_LINUX_PROBE_FAILED arch=$arch pid=$$"
  while :; do /bin/busybox sleep 3600; done
fi
echo "GENESIS_LINUX_USERSPACE_OK arch=$arch pid=$$ kernel=$kernel"
counter=0
while :; do
  counter=$((counter+1))
  printf '\nGENESIS_LINUX_HEARTBEAT sequence=%s\n' "$counter"
  /bin/busybox sleep 1
done
SH
if [[ "$WRITABLE" == 1 ]]; then
  # Actual x86_64 PID-1 program with aligned direct block I/O and fsync.
  gcc -static -pthread -Os -s -Wall -Wextra -Werror "$ROOT/writable-probe.c" -o "$TMP/init/genesis-probe-init"
fi
chmod 755 "$TMP/init/genesis-probe-init"
(cd "$TMP/init"; printf '%s\n' genesis-probe-init | cpio -o -H newc) | gzip -n > "$TMP/probe-init.gz"
cat "$TMP/corepure64.gz" "$TMP/probe-init.gz" > "$TMP/tree/boot/genesis-initrd.gz"

# Use Ubuntu's BIOS ISOLINUX bootloader. This is a CD-ROM boot, not QEMU's
# -kernel/-initrd shortcut or a separately loaded kernel/initramfs.
ISOLINUX=/usr/lib/ISOLINUX/isolinux.bin
LDLINUX=/usr/lib/syslinux/modules/bios/ldlinux.c32
[[ -s "$ISOLINUX" && -s "$LDLINUX" ]] || { echo "Install isolinux and syslinux-common" >&2; exit 1; }
cp "$ISOLINUX" "$TMP/tree/isolinux/isolinux.bin"
cp "$LDLINUX" "$TMP/tree/isolinux/ldlinux.c32"
# Keep informational kernel output (including asynchronous RNG startup)
# off the serial stream shared with strict PID 1 sequence markers.
# Warnings and higher priorities remain on the console.
cat > "$TMP/tree/isolinux/isolinux.cfg" <<'CFG'
SERIAL 0 115200
DEFAULT genesis
PROMPT 0
TIMEOUT 1

LABEL genesis
  KERNEL /boot/vmlinuz64
  APPEND initrd=/boot/genesis-initrd.gz console=ttyS0,115200n8 rdinit=/genesis-probe-init panic=-1 loglevel=5
CFG

# Build and inspect the ISO in a fresh staging directory; don't advertise
# unverified media on failure.
xorriso -as mkisofs -R -V GENESIS_LINUX_PROBE \
  -b isolinux/isolinux.bin -c isolinux/boot.cat -no-emul-boot \
  -boot-load-size 4 -boot-info-table -o "$TMP/genesis-linux.iso" "$TMP/tree"
mkdir -p "$TMP/extracted"
xorriso -osirrox on -indev "$TMP/genesis-linux.iso" \
  -extract /boot/vmlinuz64 "$TMP/extracted/vmlinuz64" \
  -extract /boot/genesis-initrd.gz "$TMP/extracted/genesis-initrd.gz" \
  -extract /isolinux/isolinux.cfg "$TMP/extracted/isolinux.cfg"
cmp "$TMP/tree/boot/vmlinuz64" "$TMP/extracted/vmlinuz64"
cmp "$TMP/tree/boot/genesis-initrd.gz" "$TMP/extracted/genesis-initrd.gz"
cmp "$TMP/tree/isolinux/isolinux.cfg" "$TMP/extracted/isolinux.cfg"
python3 - "$TMP/genesis-linux.iso" "$TMP/extracted" "$TMP/corepure64.gz" "$TMP/probe-init.gz" "$EXPECTED_SHA" "$SOURCE_BYTES" "$WRITABLE" <<'PY'
from pathlib import Path
import hashlib, json, struct, sys
image, extracted, original, probe = map(Path, sys.argv[1:5])
data = image.read_bytes()
assert 0 < len(data) <= 64*1024*1024 and len(data) % 2048 == 0, "Media exceeds Genesis ISO geometry"
assert data[16*2048:16*2048+7] == b'\x01CD001\x01', "Invalid ISO descriptor"
record = next(data[i:i+2048] for i in range(17*2048,min(len(data),32*2048),2048) if data[i:i+7] == b'\x00CD001\x01')
assert record[7:39].rstrip(b'\x00 ') == b'EL TORITO SPECIFICATION'
cat = struct.unpack_from('<I',record,71)[0]*2048
v,e = data[cat:cat+32],data[cat+32:cat+64]
assert len(v)==32 and v[0]==1 and v[1]==0 and v[30:32]==b'\x55\xaa' and sum(struct.unpack('<16H',v))%65536==0
assert e[0]==0x88 and e[1]==0, "Missing bootable no-emulation BIOS entry"
boot_lba = struct.unpack_from('<I',e,8)[0]
assert 0 < boot_lba*2048 < len(data)
kernel = (extracted/'vmlinuz64').read_bytes()
initrd = (extracted/'genesis-initrd.gz').read_bytes()
original_bytes = original.read_bytes()
assert initrd == original_bytes + probe.read_bytes(), "Original initramfs changed"
assert kernel[0x202:0x206] == b'HdrS', "Not a Linux x86 boot image"
assert b'rdinit=/genesis-probe-init' in (extracted/'isolinux.cfg').read_bytes()
sha = lambda b: hashlib.sha256(b).hexdigest()
report = {
    'source': 'TinyCorePure64-16.2.iso', 'source_sha256':sys.argv[5], 'source_bytes':int(sys.argv[6]),
    'iso_sha256':sha(data), 'iso_bytes':len(data), 'kernel_sha256':sha(kernel),
    'original_initramfs_sha256':sha(original_bytes), 'initramfs_sha256':sha(initrd),
    'boot_catalog_verified':True, 'original_initramfs_preserved':True, 'geometry_verified':True,
    'writable_probe':sys.argv[7]=='1', 'native_control_passed':False, 'qemu_wasm_booted':False, 'genesis_storage_booted':False,
}
print(json.dumps(report,indent=2))
image.with_suffix('.json').write_text(json.dumps(report,indent=2)+'\n')
PY
mv "$TMP/genesis-linux.iso" "$OUT/genesis-linux.iso"
mv "$TMP/genesis-linux.json" "$OUT/genesis-linux.json"
echo "GENESIS_LINUX_ISO_PREPARED"
