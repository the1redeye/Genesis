#!/usr/bin/env bash
# Build the actual patched QEMU, not an alternative emulator.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMMIT=0ef7b4e2814b231705d8371dd7997f5b72e70baf
REPO=https://github.com/ktock/qemu-wasm.git
for tool in git docker python3 sha256sum; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done
docker info >/dev/null
SRC="$ROOT/.build/qemu-$COMMIT"
OUT="$ROOT/build-output"
mkdir -p "$ROOT/.build" "$OUT"
if [[ ! -d "$SRC/.git" ]]; then
  mkdir -p "$SRC"
  git -C "$SRC" init
  git -C "$SRC" remote add origin "$REPO"
  git -C "$SRC" fetch --depth=1 origin "$COMMIT"
  git -C "$SRC" checkout --detach FETCH_HEAD
fi
[[ "$(git -C "$SRC" rev-parse HEAD)" == "$COMMIT" ]] || { echo "Wrong QEMU commit" >&2; exit 1; }
python3 "$ROOT/overlay/apply-qemu-overlay.py" "$SRC"
# Upstream dependencies are compiled using its pinned Emscripten Dockerfile.
export DOCKER_BUILDKIT=1
IMAGE="genesis-qemu-build:8.2.0-0ef7b4e"
# The pinned upstream zlib URL is retired; make a checked, narrowly scoped
# Dockerfile copy. QEMU's actual pinned source is unchanged by this repair.
python3 "$ROOT/overlay/test_zlib_fetch.py"
python3 "$ROOT/overlay/patch-dockerfile.py" "$SRC/Dockerfile" "$ROOT/.build/qemu-pinned.Dockerfile"
python3 "$ROOT/overlay/test_build_image.py"
bash "$ROOT/overlay/build-image.sh" "$IMAGE" "$ROOT/.build/qemu-pinned.Dockerfile"
CONTAINER="$(docker run --detach --rm -v "$SRC":/qemu:rw "$IMAGE")"
cleanup(){ docker stop "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker exec "$CONTAINER" git config --global --add safe.directory /qemu
docker exec "$CONTAINER" bash -lc 'emcc --version; mkdir -p /build/genesis-qemu'
# Match the supplied fork's x86_64 build settings. Reduce debug symbols only.
FLAGS="-O3 -g0 -Wno-error=unused-command-line-argument -matomics -mbulk-memory -DNDEBUG -DG_DISABLE_ASSERT -D_GNU_SOURCE -sASYNCIFY=1 -pthread -sPROXY_TO_PTHREAD=1 -sFORCE_FILESYSTEM -sALLOW_TABLE_GROWTH -sTOTAL_MEMORY=2300MB -sWASM_BIGINT -sMALLOC=mimalloc --js-library=/build/node_modules/xterm-pty/emscripten-pty.js -sEXPORT_ES6=1 -sASYNCIFY_IMPORTS=ffi_call_js"
docker exec -w /build/genesis-qemu -e "GENESIS_FLAGS=$FLAGS" "$CONTAINER" bash -lc '
  set -e
  emconfigure /qemu/configure --static --target-list=x86_64-softmmu --cpu=wasm32 --cross-prefix= \
    --without-default-features --enable-system --with-coroutine=fiber --enable-virtfs \
    --extra-cflags="$GENESIS_FLAGS" --extra-cxxflags="$GENESIS_FLAGS" \
    --extra-ldflags="-sEXPORTED_RUNTIME_METHODS=getTempRet0,setTempRet0,addFunction,removeFunction,TTY,FS"
  emmake make -j "$(nproc)" qemu-system-x86_64
'
# Copy to a fresh staging tree; do not leave a stale runtime advertised on failure.
STAGE="$(mktemp -d "$OUT/.stage.XXXXXX")"
docker cp "$CONTAINER:/build/genesis-qemu/qemu-system-x86_64" "$STAGE/out.js"
for f in qemu-system-x86_64.wasm qemu-system-x86_64.worker.js; do
  docker cp "$CONTAINER:/build/genesis-qemu/$f" "$STAGE/$f"
done
mkdir "$STAGE/rom"
# Keep the actual firmware sources needed by the PC model.
for f in bios-256k.bin bios.bin vgabios-stdvga.bin vgabios.bin kvmvapic.bin linuxboot_dma.bin efi-virtio.rom; do
  cp "$SRC/pc-bios/$f" "$STAGE/rom/$f"
done
cp "$SRC/COPYING" "$STAGE/QEMU-COPYING"
cp "$ROOT/overlay/genesis-iso.c" "$STAGE/genesis-iso.c"
cp "$ROOT/../genesis-storage/qemu/genesis-disk.c" "$STAGE/genesis-disk.c"
cp "$ROOT/overlay/apply-qemu-overlay.py" "$STAGE/apply-qemu-overlay.py"
cp "$ROOT/overlay/genesis-fabric.c" "$STAGE/genesis-fabric.c"
cp "$ROOT/overlay/genesis-fabric.h" "$STAGE/genesis-fabric.h"
cp "$ROOT/overlay/genesis-serial.h" "$STAGE/genesis-serial.h"
printf '%s\n%s\n' "$REPO" "$COMMIT" > "$STAGE/QEMU-SOURCE.txt"
python3 - "$STAGE" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1])
assert (p/'qemu-system-x86_64.wasm').read_bytes()[:4] == b'\0asm', 'Invalid WASM header'
assert (p/'qemu-system-x86_64.worker.js').stat().st_size>0
# This particular import's channel prefix is unique; absence is a build failure.
assert b'genesis-iso-v145:' in (p/'out.js').read_bytes(), 'Genesis import was not linked'
assert b'genesis-iso-read-v146' in (p/'out.js').read_bytes(), 'Direct browser mailbox import was not linked'
assert b'genesis-disk-io-v146' in (p/'out.js').read_bytes(), 'Writable disk import was not linked'
assert b'genesis-ram-io-v147' in (p/'out.js').read_bytes(), 'Genesis RAM mailbox import was not linked'
assert b'genesis-cpu-io-v147' in (p/'out.js').read_bytes(), 'Genesis CPU mailbox import was not linked'
assert b'genesis-fabric-diag-v147' in (p/'out.js').read_bytes(), 'Genesis fabric diagnostics were not linked'
assert b'cpu-provider-ready' in (p/'qemu-system-x86_64.wasm').read_bytes() or b'cpu-provider-ready' in (p/'out.js').read_bytes(), 'CPU provider execution threads were not linked'
PY
(cd "$STAGE" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
# Keep a previously successful runtime intact until all checks finish.
if [[ -e "$OUT/qemu-web" ]]; then mv "$OUT/qemu-web" "$OUT/qemu-web-previous-$(date +%s)"; fi
mv "$STAGE" "$OUT/qemu-web"
(cd "$OUT/qemu-web" && sha256sum -c SHA256SUMS)
cat "$OUT/qemu-web/SHA256SUMS"
echo "PATCHED_GENESIS_QEMU_WASM_BUILD_PASSED"
echo "Patched QEMU build files: $OUT/qemu-web"
