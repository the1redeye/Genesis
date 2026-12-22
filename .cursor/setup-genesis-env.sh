#!/usr/bin/env bash
# Genesis path layout: keep large caches and temp off the system volume when possible.
# Linux Cloud Agent: /tmp/genesis-work (on /tmp).
# Windows desktop default: D:/Peoples/Genesis (override with GENESIS_ROOT / GENESIS_WORK_ROOT).
set -euo pipefail

if [[ -n "${WINDIR:-}" ]] || [[ "$(uname -s 2>/dev/null || echo Linux)" == MINGW* ]]; then
  export GENESIS_ROOT="${GENESIS_ROOT:-D:/Peoples/Genesis}"
  export GENESIS_WORK_ROOT="${GENESIS_WORK_ROOT:-$GENESIS_ROOT/.cache}"
  export TMP="${TMP:-$GENESIS_WORK_ROOT/tmp}"
  export TEMP="${TEMP:-$GENESIS_WORK_ROOT/tmp}"
  export TMPDIR="${TMPDIR:-$GENESIS_WORK_ROOT/tmp}"
  export NPM_CONFIG_CACHE="${NPM_CONFIG_CACHE:-$GENESIS_WORK_ROOT/npm-cache}"
  export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$GENESIS_WORK_ROOT/playwright}"
else
  export GENESIS_WORK_ROOT="${GENESIS_WORK_ROOT:-/tmp/genesis-work}"
  export TMPDIR="${TMPDIR:-$GENESIS_WORK_ROOT/tmp}"
  export NPM_CONFIG_CACHE="${NPM_CONFIG_CACHE:-$GENESIS_WORK_ROOT/npm-cache}"
  export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$GENESIS_WORK_ROOT/playwright}"
fi

mkdir -p "$GENESIS_WORK_ROOT/tmp" "$NPM_CONFIG_CACHE" "$PLAYWRIGHT_BROWSERS_PATH"
if [[ -n "${GENESIS_ROOT:-}" ]]; then
  mkdir -p "$GENESIS_ROOT/genesis-qemu/.build" "$GENESIS_ROOT/genesis-qemu/build-output" 2>/dev/null || true
fi