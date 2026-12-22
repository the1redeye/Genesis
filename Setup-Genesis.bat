@echo off
title Genesis local setup (D:\Peoples\Genesis)
cd /d "%~dp0"
echo.
echo Genesis one-shot setup - repo: %CD%
echo Browsers from zips in %CD%\..\  (chromium-win64.zip) - NO online Chrome download
echo Caches: %CD%\.cache
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0.cursor\windows-bootstrap.ps1"
if errorlevel 1 (
  echo.
  echo Setup failed. See errors above.
  pause
  exit /b 1
)
echo.
echo Setup finished. Running quick test...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Set-Location '%CD%'; . '%CD%\.cursor\setup-genesis-env.ps1'; node genesis-net\test-ip.mjs"
echo.
pause