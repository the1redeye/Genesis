# Foreground preview server (no hidden Start-Process; fewer Norton IDP.Generic false positives)
$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$env:GENESIS_ROOT = $Repo
. (Join-Path $PSScriptRoot 'setup-genesis-env.ps1')

$script = Join-Path $Repo '.cursor\genesis-preview-server.mjs'
Write-Host 'Genesis preview: http://127.0.0.1:8788/'
Write-Host 'Press Ctrl+C to stop.'
Set-Location $Repo
& node $script