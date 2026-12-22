#!/usr/bin/env bash
# Install Genesis build and browser dependencies on Ubuntu, including WSL2 Ubuntu.
set -euo pipefail

if [[ ! -f /etc/os-release ]] || ! grep -q '^ID=ubuntu' /etc/os-release; then
  echo "This installer supports Ubuntu only." >&2
  exit 1
fi

sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl git gnupg python3 python3-pip openssl \
  build-essential gcc make binutils \
  qemu-system-x86 qemu-utils \
  xorriso cpio isolinux syslinux-common gzip

if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
  sudo apt-get install -y --no-install-recommends docker.io docker-cli
  sudo service docker start || true
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker is installed but the daemon is not reachable." >&2
  echo "On WSL2, start Docker Desktop and enable integration for this Ubuntu distribution." >&2
  echo "Then reopen the shell and rerun this script." >&2
  exit 1
fi

if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" != "22" ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

sudo usermod -aG docker "$USER" || true

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT/genesis-qemu"
npm install --no-save --package-lock=false playwright@1.56.1 xterm@5.3.0 xterm-pty@0.10.1
npx playwright install --with-deps chromium

echo "GENESIS_LOCAL_INSTALL_PASSED node=$(node -v) docker=$(docker --version)"
echo "If docker was just added to your groups, reopen the shell before building."
