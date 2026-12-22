@echo off
REM Genesis paths on D: (no PowerShell required)
set "GENESIS_ROOT=%~dp0.."
for %%I in ("%GENESIS_ROOT%") do set "GENESIS_ROOT=%%~fI"
set "GENESIS_WORK_ROOT=%GENESIS_ROOT%\.cache"
set "TMP=%GENESIS_WORK_ROOT%\tmp"
set "TEMP=%TMP%"
set "TMPDIR=%TMP%"
set "NPM_CONFIG_CACHE=%GENESIS_WORK_ROOT%\npm-cache"
set "PLAYWRIGHT_BROWSERS_PATH=%GENESIS_WORK_ROOT%\playwright"
if not exist "%TMP%" mkdir "%TMP%" 2>nul
if not exist "%NPM_CONFIG_CACHE%" mkdir "%NPM_CONFIG_CACHE%" 2>nul
if not exist "%PLAYWRIGHT_BROWSERS_PATH%" mkdir "%PLAYWRIGHT_BROWSERS_PATH%" 2>nul