# Windows install checks without WSL bash
$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$env:GENESIS_ROOT = $Repo
. (Join-Path $PSScriptRoot 'setup-genesis-env.ps1')

Set-Location (Join-Path $Repo 'genesis-qemu')
if (-not (Test-Path (Join-Path $env:PLAYWRIGHT_BROWSERS_PATH 'chromium-1169\chrome-win\chrome.exe'))) {
  Write-Host 'Chromium zip not installed; run install-chrome-from-zip.ps1 or Setup-Genesis.bat first.'
}
& npm.cmd install --no-save --package-lock=false playwright@1.52.0 xterm@5.3.0 xterm-pty@0.10.1
Set-Location $Repo
node genesis-qemu/overlay/test_direct_mailbox.cjs | Out-Null
Write-Host 'GENESIS_INSTALL_OK'