#!/usr/bin/env bash
set -euo pipefail
: "${RUNNER_TEMP:?}"
TEST="$RUNNER_TEMP/upstream-boot-test"
DIR="$TEST/linux"
mkdir -p "$DIR"
ISO="$DIR/TinyCorePure64-16.2.iso"
HASH=774a47b91d1dc8a20fbd8b9b7570aaa3e770752a79f91220a6b85cc654e82ad6
verified=0
for url in \
  https://distro.ibiblio.org/tinycorelinux/16.x/x86_64/release/TinyCorePure64-16.2.iso \
  https://mirror.cpsc.ucalgary.ca/mirror/tinycorelinux/16.x/x86_64/release/TinyCorePure64-16.2.iso; do
  rm -f "$ISO"
  if curl -fSL --retry 2 --connect-timeout 20 --max-time 180 "$url" -o "$ISO" \
    && printf '%s  %s\n' "$HASH" "$ISO" | sha256sum -c -; then
    verified=1
    break
  fi
  echo "Rejected mirror response: $url" >&2
done
[[ "$verified" == 1 ]] || { rm -f "$ISO"; echo "No SHA-256 verified TinyCore ISO" >&2; exit 1; }
# Extract, rather than alter, the verified ISO's kernel/initramfs.
xorriso -osirrox on -indev "$ISO" -extract /boot/vmlinuz64 "$DIR/vmlinuz64" -extract /boot/corepure64.gz "$DIR/corepure64.gz"
# Append a separate test initramfs member to obtain positive PID-1 proof.
# The distro kernel and original initramfs bytes stay unchanged.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cat > "$STAGE/upstream-probe-init" <<'SHELL'
#!/bin/sh
arch=$(/bin/busybox uname -m)
kernel=$(/bin/busybox uname -r)
if [ "$arch" != x86_64 ] || [ "$$" != 1 ]; then
  echo "UPSTREAM_LINUX_PROBE_FAILED arch=$arch pid=$$"
  while :; do /bin/busybox sleep 3600; done
fi
echo "UPSTREAM_LINUX_USERSPACE_OK arch=$arch pid=$$ kernel=$kernel"
while :; do /bin/busybox sleep 3600; done
SHELL
chmod 755 "$STAGE/upstream-probe-init"
(cd "$STAGE"; printf '%s\n' upstream-probe-init | cpio -o -H newc) | gzip -n > "$DIR/probe-init.gz"
cat "$DIR/corepure64.gz" "$DIR/probe-init.gz" > "$DIR/initrd.gz"
sha256sum "$DIR/vmlinuz64" "$DIR/corepure64.gz" "$DIR/initrd.gz"
echo "PINNED_TINYCORE_KERNEL_AND_INITRAMFS_PREPARED"
