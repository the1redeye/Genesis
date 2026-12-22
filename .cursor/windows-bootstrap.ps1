# One-time (or repeat) local Windows setup for D:\Peoples\Genesis
# Run in PowerShell 5.1+ (not necessarily admin):
#   Set-ExecutionPolicy -Scope Process Bypass -Force
#   cd D:\Peoples\Genesis
#   .\.cursor\windows-bootstrap.ps1
param(
  [string]$GenesisRoot = '',
  [string]$RepoUrl = 'https://github.com/the1redeye/Genesis.git',
  [string]$Branch = 'genesis-v146-build'
)

$ErrorActionPreference = 'Stop'

if (-not $GenesisRoot) {
  $GenesisRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}
Write-Host "==> Genesis root: $GenesisRoot"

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
$env:GENESIS_ROOT = $GenesisRoot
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

function Install-PlaywrightFromZip {
  param([string]$ZipPath, [string]$FolderName, [string]$ExeRel)
  if (-not (Test-Path -LiteralPath $ZipPath)) { return $false }
  $base = $env:PLAYWRIGHT_BROWSERS_PATH
  $dest = Join-Path $base $FolderName
  Write-Host "==> Installing $FolderName from zip: $ZipPath"
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  & tar -xf $ZipPath -C $dest
  $exe = Join-Path $dest $ExeRel
  if (-not (Test-Path -LiteralPath $exe)) {
    Write-Warning "Expected $exe after unzip; fix layout (chrome-win folder under $FolderName)."
    return $false
  }
  Write-Host "    OK $exe"
  return $true
}

Set-Location -LiteralPath (Join-Path $GenesisRoot 'genesis-qemu')
Write-Host '==> npm install (playwright, xterm)...'
Invoke-Npm install --no-save --package-lock=false playwright@1.52.0 xterm@5.3.0 xterm-pty@0.10.1

$headlessZip = Join-Path (Split-Path $GenesisRoot -Parent) 'chromium-headless-shell-win64.zip'
$chromiumZip = Join-Path (Split-Path $GenesisRoot -Parent) 'chromium-win64.zip'
$usedZip = Install-PlaywrightFromZip -ZipPath $headlessZip -FolderName 'chromium_headless_shell-1169' -ExeRel 'chrome-win\headless_shell.exe'
if (-not $usedZip) {
  Write-Host '==> npx playwright install chromium (may take several minutes; Norton can slow this)...'
  Invoke-Npx playwright install chromium
} else {
  Write-Host '==> Skipping chromium download; using zip under D:\Peoples'
}

if (Test-Path -LiteralPath $chromiumZip) {
  Install-PlaywrightFromZip -ZipPath $chromiumZip -FolderName 'chromium-1169' -ExeRel 'chrome-win\chrome.exe' | Out-Null
} else {
  Write-Host '==> npx playwright install chromium-headless-shell (optional full browser: place chromium-win64.zip in D:\Peoples)'
  Invoke-Npx playwright install chromium 2>$null
}

Set-Location -LiteralPath $GenesisRoot
Write-Host '==> bash .cursor/install.sh ...'
bash .cursor/install.sh

Write-Host ''
Write-Host "Local Genesis ready under $GenesisRoot"
Write-Host '  Quick test:  node genesis-net\test-ip.mjs'
Write-Host '  Preview:     bash -l .cursor/start.sh  then open http://127.0.0.1:8788/'
Write-Host '  QEMU build:  cd genesis-qemu; bash build-qemu.sh'
Write-Host "  Caches live in $($env:GENESIS_WORK_ROOT) on drive D"