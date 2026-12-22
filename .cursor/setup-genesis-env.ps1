# Genesis local paths — Windows desktop at D:\Peoples\Genesis
# Dot-source from PowerShell:  . .\.cursor\setup-genesis-env.ps1
# If dot-sourcing fails in PowerShell, use Genesis-Dev-Shell.bat or:
#   Set-ExecutionPolicy -Scope Process Bypass -Force
#   . .\.cursor\setup-genesis-env.ps1
$ErrorActionPreference = 'Stop'

$script:GenesisRoot = if ($env:GENESIS_ROOT) { $env:GENESIS_ROOT } else { 'D:\Peoples\Genesis' }
if (-not (Test-Path -LiteralPath $GenesisRoot)) {
  throw "GENESIS_ROOT not found: $GenesisRoot. Clone repo or set `$env:GENESIS_ROOT."
}
$script:GenesisWorkRoot = if ($env:GENESIS_WORK_ROOT) { $env:GENESIS_WORK_ROOT } else {
  Join-Path $GenesisRoot '.cache'
}

$env:GENESIS_ROOT = $GenesisRoot
$env:GENESIS_WORK_ROOT = $GenesisWorkRoot
$env:TMP = Join-Path $GenesisWorkRoot 'tmp'
$env:TEMP = $env:TMP
$env:TMPDIR = $env:TMP
$env:NPM_CONFIG_CACHE = Join-Path $GenesisWorkRoot 'npm-cache'
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $GenesisWorkRoot 'playwright'
# Keep QEMU clone/build trees on D: (under repo)
$env:GENESIS_QEMU_BUILD_ROOT = Join-Path $GenesisRoot 'genesis-qemu\.build'
$env:GENESIS_QEMU_OUTPUT = Join-Path $GenesisRoot 'genesis-qemu\build-output'

foreach ($d in @($env:TMP, $env:NPM_CONFIG_CACHE, $env:PLAYWRIGHT_BROWSERS_PATH, $env:GENESIS_QEMU_BUILD_ROOT, $env:GENESIS_QEMU_OUTPUT)) {
  if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
}

Write-Host "GENESIS_ROOT=$($env:GENESIS_ROOT)"
Write-Host "GENESIS_WORK_ROOT=$($env:GENESIS_WORK_ROOT)"