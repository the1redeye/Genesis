#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
: "${GENESIS_KERNEL:?Set GENESIS_KERNEL to a readable x86-64 Linux bzImage}"
dir=$(mktemp -d /tmp/genesis-linux.XXXXXXXX)
trap 'rm -rf "$dir"' EXIT
gcc -Os -static -s init.c -o "$dir/init"
(cd "$dir"; printf 'init\n' | cpio --quiet -o -H newc > initrd)
python3 recovery.py "$dir"
