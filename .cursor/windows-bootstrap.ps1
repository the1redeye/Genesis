# One-time (or repeat) local Windows setup for D:\Peoples\Genesis
# Run in PowerShell 5.1+ (not necessarily admin):
#   Set-ExecutionPolicy -Scope Process Bypass -Force
#   cd D:\Peoples\Genesis
#   .\.cursor\windows-bootstrap.ps1
param(
  [string]$GenesisRoot = 'D:\Peoples\Genesis',
  [string]$RepoUrl = 'https://github.com/the1redeye/Genesis.git',
  [string]$Branch = 'genesis-v146-build'
)

$ErrorActionPreference = 'Stop'

function Require-Command($name) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
    throw "Missing required command: $name. Install Node 22 LTS, Git, and Docker Desktop (for QEMU builds)."
  }
}

# npm/npx are .ps1 shims on Windows; Restricted execution policy blocks them. Use .cmd instead.
function Invoke-Npm {
  $npm = if (Get-Command npm.cmd -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
  & $npm @Args
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
function Invoke-Npx {
  $npx = if (Get-Command npx.cmd -ErrorAction SilentlyContinue) { 'npx.cmd' } else { 'npx' }
  & $npx @Args
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$parent = Split-Path -Parent $GenesisRoot
if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }

if (-not (Test-Path -LiteralPath (Join-Path $GenesisRoot '.git'))) {
  if (Test-Path -LiteralPath $GenesisRoot) {
    throw "$GenesisRoot exists but is not a git repo. Use an empty folder or remove/rename it."
  }
  git clone --branch $Branch --single-branch $RepoUrl $GenesisRoot
} else {
  Set-Location -LiteralPath $GenesisRoot
  git fetch origin $Branch
  git checkout $Branch
  git pull --ff-only origin $Branch
}

Set-Location -LiteralPath $GenesisRoot
$setupPs1 = Join-Path $GenesisRoot '.cursor\setup-genesis-env.ps1'
if (-not (Test-Path -LiteralPath $setupPs1)) {
  throw "Missing $setupPs1. Run: git pull origin genesis-v146-build"
}
. $setupPs1

Require-Command git
Require-Command node
$nodeMajor = (node -p "process.versions.node.split('.')[0]")
if ([int]$nodeMajor -lt 22) { Write-Warning "Genesis CI uses Node 22; you have Node $(node -v)" }

Require-Command bash
if (Get-Command docker -ErrorAction SilentlyContinue) {
  docker version 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Warning "Docker CLI present but daemon not reachable. Start Docker Desktop." }
} else {
  Write-Warning "Docker not on PATH. bash genesis-qemu/build-qemu.sh needs Docker Desktop + WSL2 backend."
}

Set-Location -LiteralPath (Join-Path $GenesisRoot 'genesis-qemu')
Invoke-Npm install --no-save --package-lock=false playwright@1.52.0 xterm@5.3.0 xterm-pty@0.10.1
Invoke-Npx playwright install chromium

Set-Location -LiteralPath $GenesisRoot
bash .cursor/install.sh

Write-Host ''
Write-Host "Local Genesis ready under $GenesisRoot"
Write-Host '  Quick test:  node genesis-net\test-ip.mjs'
Write-Host '  Preview:     bash -l .cursor/start.sh  then open http://127.0.0.1:8788/'
Write-Host '  QEMU build:  cd genesis-qemu; bash build-qemu.sh'
Write-Host "  Caches live in $($env:GENESIS_WORK_ROOT) on drive D"