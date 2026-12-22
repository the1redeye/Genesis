#!/usr/bin/env bash
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO/.cursor/setup-genesis-env.sh"
if command -v dockerd >/dev/null && ! (docker info >/dev/null 2>&1 || sudo docker info >/dev/null 2>&1); then
  if ! pgrep -x dockerd >/dev/null 2>&1; then
    sudo nohup dockerd >>"$GENESIS_WORK_ROOT/tmp/dockerd.log" 2>&1 &
    for _ in $(seq 1 30); do
      sudo docker info >/dev/null 2>&1 && break
      sleep 1
    done
  fi
fi
if ! tmux has-session -t genesis-preview 2>/dev/null; then
  tmux new-session -d -s genesis-preview \
    "node $REPO/.cursor/genesis-preview-server.mjs 2>&1 | tee $GENESIS_WORK_ROOT/tmp/genesis-preview.log"
fi