#!/usr/bin/env bash
# Local Genesis build, isolated tests, full acceptance, and page hosting.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
QEMU="$ROOT/genesis-qemu"
CACHE="$QEMU/build-output/qemu-web"
export NODE_PATH="$QEMU/node_modules${NODE_PATH:+:$NODE_PATH}"

need_runtime() {
  if [[ ! -f "$CACHE/qemu-system-x86_64.wasm" ]]; then
    echo "Compile the QEMU WASM runtime first: bash docs/local-wsl/genesis-local.sh build" >&2
    exit 1
  fi
}

need_linux_fixture() {
  need_runtime
  if [[ ! -f "$QEMU/build-output/smoke/genesis-linux.iso" ]]; then
    echo "Prepare fixtures first: bash docs/local-wsl/genesis-local.sh fixtures" >&2
    exit 1
  fi
}

need_writable_fixture() {
  need_linux_fixture
  if [[ ! -f "$QEMU/build-output/writable/genesis-linux.iso" ]]; then
    echo "Prepare fixtures first: bash docs/local-wsl/genesis-local.sh fixtures" >&2
    exit 1
  fi
}

cmd="${1:-}"
shift || true

case "$cmd" in
  build)
    if [[ "${GENESIS_FORCE_BUILD:-}" != 1 && -f "$CACHE/SHA256SUMS" ]] && (cd "$CACHE" && sha256sum -c SHA256SUMS >/dev/null); then
      echo "GENESIS_QEMU_WASM_CACHE_HIT $CACHE"
      (cd "$CACHE" && sha256sum qemu-system-x86_64.wasm)
      exit 0
    fi
    bash "$QEMU/build-qemu.sh"
    ;;
  fixtures)
    need_runtime
    cd "$QEMU"
    bash smoke/make-iso.sh
    bash ../tests/linux-iso/prepare.sh build-output/smoke
    python3 ../tests/linux-iso/native-control.py build-output/smoke/genesis-linux.iso
    bash ../tests/linux-iso/prepare.sh build-output/writable --writable
    python3 ../tests/linux-iso/native-control.py build-output/writable/genesis-linux.iso --writable
    ;;
  unit)
    cd "$QEMU"
    bash native-test/run.sh
    node overlay/test_iso_v144.cjs
    node overlay/test_mailbox.cjs
    if [[ -f build-output/qemu-web/qemu-system-x86_64.wasm ]]; then
      node overlay/test_mailbox.cjs --wasm
    fi
    node overlay/test_direct_mailbox.cjs
    node overlay/test_socket_peers.cjs
    node smoke/test_socket_harness.cjs
    node smoke/test_boot_proof.mjs
    node cloud/test-service.cjs
    node cloud/test-project.cjs
    node cloud/test-native-without-adapter.cjs
    bash ../genesis-storage/qemu/test-driver.sh
    node ../genesis-storage/qemu/test-writable-acceptance.mjs
    node ../genesis-ram/test-live.mjs
    node ../genesis-ram/test-guest-http.mjs
    node ../genesis-net/test-ip.mjs
    node ../genesis-net/test-pair.mjs
    gcc -pthread -Os -Wall -Wextra -Werror ../tests/linux-iso/test-pair.c -o /tmp/genesis-test-pair
    /tmp/genesis-test-pair
    node ../genesis-ram/test-swap.mjs
    node ../genesis-ram/test-pressure-loss.mjs
    node ../genesis-ram/test-inflight.mjs
    node ../genesis-ram/test-physical.mjs
    node ../genesis-ram/test-mailbox.mjs
    node ../genesis-cpu/test-fabric.mjs
    node devices/test-enroll.mjs
    node devices/test-shard-link.mjs
    node devices/test-remote.mjs
    node devices/test-remote-fabric.mjs
    node devices/test-remote-hardware.mjs
    ;;
  browser-preflight)
    cd "$QEMU"
    node smoke/test-browser-quorum.cjs
    node ../genesis-rtc/test.cjs
    node devices/test-discovery.mjs
    node devices/test-browser-ram.mjs
    ;;
  pair)
    need_writable_fixture
    repeats="${1:-1}"
    [[ "$repeats" =~ ^[1-9][0-9]*$ ]]
    cd "$QEMU"
    mkdir -p build-output
    passed=0
    for attempt in $(seq 1 "$repeats"); do
      echo "GENESIS_PAIR_REGRESSION_ATTEMPT $attempt/$repeats"
      if ! node cloud/test-pair.cjs 2>&1 | tee "build-output/pair-regression-$attempt.log"; then
        echo "GENESIS_PAIR_REGRESSION_FAILED attempt=$attempt passed=$passed"
        exit 1
      fi
      grep -q GENESIS_VM_TO_VM_HTTP_PASSED "build-output/pair-regression-$attempt.log"
      passed=$((passed + 1))
      echo "GENESIS_PAIR_REGRESSION_PASSED attempt=$attempt consecutive=$passed"
    done
    echo "GENESIS_PAIR_REGRESSION_CONSECUTIVE $passed"
    ;;
  native)
    need_writable_fixture
    repeats="${1:-1}"
    [[ "$repeats" =~ ^[1-9][0-9]*$ ]]
    cd "$QEMU"
    mkdir -p build-output
    passed=0
    for attempt in $(seq 1 "$repeats"); do
      echo "GENESIS_NATIVE_REGRESSION_ATTEMPT $attempt/$repeats"
      if ! node cloud/test-native-management.cjs 2>&1 | tee "build-output/native-regression-$attempt.log"; then
        echo "GENESIS_NATIVE_REGRESSION_FAILED attempt=$attempt passed=$passed"
        exit 1
      fi
      grep -q GENESIS_NATIVE_MANAGEMENT_PASSED "build-output/native-regression-$attempt.log"
      passed=$((passed + 1))
      echo "GENESIS_NATIVE_REGRESSION_PASSED attempt=$attempt consecutive=$passed"
    done
    echo "GENESIS_NATIVE_REGRESSION_CONSECUTIVE $passed"
    ;;
  acceptance)
    need_writable_fixture
    bash "$ROOT/docs/local-wsl/genesis-local.sh" unit
    bash "$ROOT/docs/local-wsl/genesis-local.sh" browser-preflight
    cd "$QEMU"
    node smoke/browser-test.cjs --local-control
    node smoke/browser-test.cjs
    node smoke/browser-test.cjs --socket-peers
    node smoke/browser-test.cjs --linux-iso --local-control
    node devices/test-standalone.mjs
    node smoke/browser-test.cjs --linux-iso --socket-peers
    node smoke/browser-test.cjs --linux-iso --socket-peers --distributed
    node cloud/test-pair.cjs
    node smoke/browser-test.cjs --linux-iso --socket-peers --writable-disk
    node cloud/test-linux.cjs
    node cloud/test-native-management.cjs
    bash "$ROOT/docs/local-wsl/genesis-local.sh" pack
    ;;
  pack)
    need_linux_fixture
    python3 "$QEMU/pages/pack.py" "$QEMU/build-output/pages"
    python3 "$QEMU/pages/zip.py" "$QEMU/build-output/pages" "$ROOT/genesis-bz8-pages.zip"
    ;;
  serve)
    if [[ ! -f "$QEMU/build-output/pages/index.html" ]]; then
      echo "Pack the site first: bash docs/local-wsl/genesis-local.sh pack" >&2
      exit 1
    fi
    cd "$QEMU"
    GENESIS_PAGES_HOST="${GENESIS_PAGES_HOST:-0.0.0.0}" GENESIS_PAGES_PORT="${GENESIS_PAGES_PORT:-8788}" \
      node pages/serve.mjs
    ;;
  serve-https)
    if [[ ! -f "$QEMU/build-output/pages/index.html" ]]; then
      echo "Pack the site first: bash docs/local-wsl/genesis-local.sh pack" >&2
      exit 1
    fi
    node "$ROOT/docs/local-wsl/serve-https.mjs"
    ;;
  *)
    echo "usage: genesis-local.sh build|fixtures|unit|browser-preflight|pair [count]|native [count]|acceptance|pack|serve|serve-https" >&2
    exit 2
    ;;
esac
