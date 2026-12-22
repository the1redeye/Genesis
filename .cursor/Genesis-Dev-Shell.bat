@echo off
REM Opens PowerShell with Genesis env on D: (no execution-policy change for the whole user)
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -NoExit -Command ^
  "Set-Location '%CD%'; . '%CD%\.cursor\setup-genesis-env.ps1'; Write-Host ''; Write-Host 'Genesis dev shell ready. Try: node genesis-net\test-ip.mjs'"