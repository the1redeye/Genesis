# Windows preview server (no WSL / Git Bash required)
$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$env:GENESIS_ROOT = $Repo
. (Join-Path $PSScriptRoot 'setup-genesis-env.ps1')

$logDir = Join-Path $env:GENESIS_WORK_ROOT 'tmp'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'genesis-preview.log'
$script = Join-Path $Repo '.cursor\genesis-preview-server.mjs'

try {
  $null = Invoke-WebRequest -Uri 'http://127.0.0.1:8788/' -Method Head -TimeoutSec 2 -UseBasicParsing
  Write-Host 'Genesis preview already running: http://127.0.0.1:8788/'
  exit 0
} catch {}

Start-Process -FilePath 'node' -ArgumentList @($script) -WindowStyle Hidden `
  -RedirectStandardOutput $log -RedirectStandardError $log -WorkingDirectory $Repo
Start-Sleep -Seconds 1
Write-Host 'Genesis preview started: http://127.0.0.1:8788/'
Write-Host "Log: $log"