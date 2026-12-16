set -euo pipefail
COMMIT=0ef7b4e2814b231705d8371dd7997f5b72e70baf
REPO=https://github.com/ktock/qemu-wasm.git
SRC="$RUNNER_TEMP/qemu-wasm"
git init "$SRC"
git -C "$SRC" remote add origin "$REPO"
git -C "$SRC" fetch --depth=1 origin "$COMMIT"
git -C "$SRC" checkout --detach FETCH_HEAD
test "$(git -C "$SRC" rev-parse HEAD)" = "$COMMIT"
echo "Building exact upstream source: $COMMIT"
docker info
# Use the upstream build recipe. No Genesis source or credentials are involved.
# Repair the retired upstream zlib URL while keeping version 1.3.1 pinned.
# Verify the official release tarball before extracting, and preserve the exact QEMU commit.
python3 - "$SRC/Dockerfile" "$RUNNER_TEMP/qemu-preflight.Dockerfile" <<'PY_DOCKER'
from pathlib import Path
import sys
source=Path(sys.argv[1]).read_text()
old='RUN curl -Ls https://zlib.net/zlib-$ZLIB_VERSION.tar.xz | tar xJC /zlib --strip-components=1'
assert 'ARG ZLIB_VERSION=1.3.1' in source, 'Unexpected zlib version'
assert source.count(old)==1, 'Unexpected upstream Dockerfile; check patch manually'
replacement='''RUN (curl -fSL --retry 3 https://zlib.net/fossils/zlib-1.3.1.tar.gz -o /tmp/zlib-1.3.1.tar.gz || curl -fSL --retry 3 https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz -o /tmp/zlib-1.3.1.tar.gz) \\
    && echo "9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23  /tmp/zlib-1.3.1.tar.gz" | sha256sum -c - \\
    && tar -xzf /tmp/zlib-1.3.1.tar.gz -C /zlib --strip-components=1 \\
    && rm /tmp/zlib-1.3.1.tar.gz'''
Path(sys.argv[2]).write_text(source.replace(old,replacement))
PY_DOCKER
docker build --progress=plain -t qemu-wasm-preflight - < "$RUNNER_TEMP/qemu-preflight.Dockerfile"
CONTAINER="$(docker run --detach --rm -v "$SRC":/qemu:rw qemu-wasm-preflight)"
trap 'docker stop "$CONTAINER" >/dev/null 2>&1 || true' EXIT
docker exec "$CONTAINER" git config --global --add safe.directory /qemu
docker exec "$CONTAINER" bash -lc 'emcc --version; mkdir -p /build/genesis-qemu'
FLAGS="-O3 -g0 -Wno-error=unused-command-line-argument -matomics -mbulk-memory -DNDEBUG -DG_DISABLE_ASSERT -D_GNU_SOURCE -sASYNCIFY=1 -pthread -sPROXY_TO_PTHREAD=1 -sFORCE_FILESYSTEM -sALLOW_TABLE_GROWTH -sTOTAL_MEMORY=2300MB -sWASM_BIGINT -sMALLOC=mimalloc --js-library=/build/node_modules/xterm-pty/emscripten-pty.js -sEXPORT_ES6=1 -sASYNCIFY_IMPORTS=ffi_call_js"
docker exec -w /build/genesis-qemu -e "GENESIS_FLAGS=$FLAGS" "$CONTAINER" bash -lc '
  set -e
  emconfigure /qemu/configure --static --target-list=x86_64-softmmu --cpu=wasm32 --cross-prefix= \
    --without-default-features --enable-system --with-coroutine=fiber --enable-virtfs \
    --extra-cflags="$GENESIS_FLAGS" --extra-cxxflags="$GENESIS_FLAGS" \
    --extra-ldflags="-sEXPORTED_RUNTIME_METHODS=getTempRet0,setTempRet0,addFunction,removeFunction,TTY,FS"
  emmake make -j "$(nproc)" qemu-system-x86_64
'
mkdir -p "$RUNNER_TEMP/qemu-output"
for f in qemu-system-x86_64 qemu-system-x86_64.wasm qemu-system-x86_64.worker.js; do
  docker cp "$CONTAINER:/build/genesis-qemu/$f" "$RUNNER_TEMP/qemu-output/$f"
done
python3 - "$RUNNER_TEMP/qemu-output" <<'PY'
from pathlib import Path
import sys, hashlib
p=Path(sys.argv[1])
assert (p/'qemu-system-x86_64.wasm').read_bytes()[:4]==b'\0asm', 'Invalid WASM header'
for f in sorted(p.iterdir()):
    assert f.stat().st_size>0
    print(f.name, f.stat().st_size, 'sha256='+hashlib.sha256(f.read_bytes()).hexdigest())
print('UPSTREAM_QEMU_WASM_BUILD_PASSED')
PY
