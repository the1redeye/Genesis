@echo off
title Genesis QEMU WASM build (Git Bash + Docker)
cd /d "%~dp0"
call "%~dp0.cursor\set-genesis-env.cmd"
echo.
echo Repo: %GENESIS_ROOT%
echo Caches and build tree stay on D: under genesis-qemu\.build and build-output
echo Requires: Git for Windows, Docker Desktop running, python3 on PATH in Git Bash
echo This window uses Git Bash — do not paste /d/... paths into PowerShell.
echo.
where docker >nul 2>&1
if errorlevel 1 (
  echo Docker not on PATH. Start Docker Desktop and retry.
  pause
  exit /b 1
)
if not exist "%ProgramFiles%\Git\bin\bash.exe" (
  echo Install Git for Windows: https://git-scm.com/download/win
  pause
  exit /b 1
)
"%ProgramFiles%\Git\bin\bash.exe" -l "%~dp0.cursor\build-qemu.sh"
set EC=%ERRORLEVEL%
echo.
if %EC%==0 (echo Build finished OK.) else (echo Build failed, exit %EC%.)
pause
exit /b %EC%