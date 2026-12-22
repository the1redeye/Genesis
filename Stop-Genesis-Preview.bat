@echo off
title Stop Genesis preview on port 8788
cd /d "%~dp0"
echo Looking for process listening on TCP 8788...
set FOUND=0
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":8788" ^| findstr "LISTENING"') do (
  set FOUND=1
  echo Stopping PID %%P
  taskkill /F /PID %%P >nul 2>&1
)
if "%FOUND%"=="0" (
  echo No listener on port 8788.
) else (
  echo Done. You can run Start-Preview.bat again.
)
pause