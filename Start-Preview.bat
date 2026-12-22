@echo off
title Genesis preview (port 8788)
cd /d "%~dp0"
call "%~dp0.cursor\set-genesis-env.cmd"
echo.
echo Genesis preview - caches on D: under %GENESIS_WORK_ROOT%
echo Browser: http://127.0.0.1:8788/  (hard refresh Ctrl+F5 after updates)
echo Leave this window open while testing. Ctrl+C stops the server.
echo If port 8788 is busy, run Stop-Genesis-Preview.bat first.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "try { $r=Invoke-WebRequest -Uri 'http://127.0.0.1:8788/genesis-preview-health' -UseBasicParsing -TimeoutSec 2; if ($r.Content -match 'ok') { Write-Host 'Preview already running: http://127.0.0.1:8788/'; exit 0 } } catch {} exit 1"
if %ERRORLEVEL%==0 (
  echo.
  pause
  exit /b 0
)
echo Starting server...
echo You must see GENESIS_PREVIEW_LISTENING below before opening the browser.
echo.
node "%~dp0.cursor\genesis-preview-server.mjs"
pause