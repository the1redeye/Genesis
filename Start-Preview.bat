@echo off
title Genesis preview (port 8788)
cd /d "%~dp0"
call "%~dp0.cursor\set-genesis-env.cmd"
echo.
echo Genesis preview - caches on D: under %GENESIS_WORK_ROOT%
echo Browser: http://127.0.0.1:8788/  (hard refresh Ctrl+F5 after updates)
echo Leave this window open while testing. Ctrl+C stops the server.
echo You must see GENESIS_PREVIEW_LISTENING below before opening the browser.
echo.
node "%~dp0.cursor\genesis-preview-server.mjs"
pause