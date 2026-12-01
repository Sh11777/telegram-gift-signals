@echo off
setlocal
if not "%~1"=="" goto run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" menu
pause
exit /b
:run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
exit /b %errorlevel%
