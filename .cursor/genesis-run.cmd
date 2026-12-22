@echo off
REM Run any command with Genesis env on D: (works from cmd or PowerShell)
call "%~dp0set-genesis-env.cmd"
cd /d "%GENESIS_ROOT%"
if "%~1"=="" (
  echo Usage: .cursor\genesis-run.cmd node genesis-net\test-ip.mjs
  exit /b 1
)
%*
exit /b %ERRORLEVEL%