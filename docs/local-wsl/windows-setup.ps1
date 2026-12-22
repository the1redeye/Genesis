# Prepare WSL2 Ubuntu for Genesis. Run from elevated PowerShell.
# This script does not compile QEMU and does not start GitHub Actions.
param(
  [string]$Distro = "Ubuntu-24.04"
)

$ErrorActionPreference = "Stop"

Write-Host "Checking WSL..."
wsl --status | Out-Host

$installed = (wsl -l -q) -contains $Distro
if (-not $installed) {
  Write-Host "Installing $Distro. Restart Windows if the installer asks, then rerun this script."
  wsl --install -d $Distro
  exit 0
}

$wslConfig = Join-Path $env:USERPROFILE ".wslconfig"
if (-not (Test-Path $wslConfig)) {
  @"
[wsl2]
memory=12GB
processors=4
networkingMode=mirrored
"@ | Set-Content -Encoding ascii $wslConfig
  Write-Host "Wrote $wslConfig. Run wsl --shutdown before the Ubuntu install step."
}

Write-Host "WSL distribution $Distro is installed."
Write-Host "Open Ubuntu, clone or copy the repository into the Linux filesystem, then run:"
Write-Host "  bash docs/local-wsl/install-ubuntu.sh"
Write-Host "  bash docs/local-wsl/genesis-local.sh build"
Write-Host "Docker Desktop must be running with WSL integration enabled for $Distro."
