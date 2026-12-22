#!/usr/bin/env bash
# Run from Build-QEMU.bat or Git Bash — not PowerShell.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO/.cursor/setup-genesis-env.sh"
cd "$REPO/genesis-qemu"
exec ./build-qemu.sh