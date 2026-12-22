#!/usr/bin/env bash
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
# shellcheck source=/dev/null
source "$REPO/.cursor/setup-genesis-env.sh"
if [[ ! -f "$REPO/.cursor/install.sh" ]] && git show-ref --verify --quiet refs/remotes/origin/genesis-v146-build 2>/dev/null; then
  git checkout -B genesis-v146-build origin/genesis-v146-build 2>/dev/null || git checkout genesis-v146-build
fi
cd "$REPO/genesis-qemu"
npm install --no-save --package-lock=false playwright@1.52.0 xterm@5.3.0 xterm-pty@0.10.1
npx playwright install chromium
node overlay/test_direct_mailbox.cjs >/dev/null
echo GENESIS_INSTALL_OK