@echo off
setlocal
if not "%~1"=="" goto run
if exist "%~dp0GiftBotPanel.exe" (
    start "" "%~dp0GiftBotPanel.exe"
    exit /b
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" menu
pause
exit /b
:run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
exit /b %errorlevel%
