# Offline Playwright browsers from D:\Peoples\*.zip — no download.
# Run: powershell -ExecutionPolicy Bypass -File .cursor\install-chrome-from-zip.ps1
$ErrorActionPreference = 'Stop'
$GenesisRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$env:GENESIS_ROOT = $GenesisRoot
. (Join-Path $PSScriptRoot 'setup-genesis-env.ps1')

$peoples = Split-Path $GenesisRoot -Parent
$zips = @(
  @{ Zip = Join-Path $peoples 'chromium-win64.zip'; Dir = 'chromium-1169'; Exe = 'chrome-win\chrome.exe' },
  @{ Zip = Join-Path $peoples 'chromium-headless-shell-win64.zip'; Dir = 'chromium_headless_shell-1169'; Exe = 'chrome-win\headless_shell.exe' }
)

foreach ($z in $zips) {
  if (-not (Test-Path -LiteralPath $z.Zip)) {
    Write-Host "Skip (no zip): $($z.Zip)"
    continue
  }
  $dest = Join-Path $env:PLAYWRIGHT_BROWSERS_PATH $z.Dir
  $exe = Join-Path $dest $z.Exe
  if (Test-Path -LiteralPath $exe) {
    Write-Host "OK already: $exe"
    continue
  }
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Write-Host "Extracting $($z.Zip) -> $dest"
  tar -xf $z.Zip -C $dest
  if (-not (Test-Path -LiteralPath $exe)) { throw "After unzip, missing: $exe" }
  Write-Host "OK $exe"
}

Write-Host 'Done. Test from genesis-qemu: node -e "require(''playwright'').chromium.launch().then(b=>b.close())"'