@echo off
REM Use Git Bash instead of WSL's bash.exe
if exist "%ProgramFiles%\Git\bin\bash.exe" (
  "%ProgramFiles%\Git\bin\bash.exe" %*
  exit /b %ERRORLEVEL%
)
echo Install Git for Windows: https://git-scm.com/download/win
exit /b 1