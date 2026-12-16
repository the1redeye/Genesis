#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
for header in qemu/osdep.h qapi/error.h qapi/qmp/qdict.h qemu/module.h qemu/iov.h block/block-io.h block/block_int.h emscripten.h; do
  mkdir -p "$TMP/$(dirname "$header")"
  printf '/* Intentional stub for isolated C unit testing. */\n' > "$TMP/$header"
done
cc -std=gnu11 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -I"$TMP" "$ROOT/driver-test.c" -o "$TMP/driver-test"
"$TMP/driver-test"
