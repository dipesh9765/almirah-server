@echo off
cd /d "%~dp0"
rem Registering a logon task and a firewall rule needs administrator rights: ask Windows for them.
rem The prompt may be approved by another administrator account, so pass in who is logged in:
rem the task must run on THEIR desktop, or it has no tray icon.
set "SELF=%~f0"
set "WHO=%USERDOMAIN%\%USERNAME%"
net session >nul 2>&1 || (powershell -NoProfile -Command "Start-Process -FilePath $env:SELF -ArgumentList ([char]34 + $env:WHO + [char]34) -Verb RunAs" & exit /b)
if "%~1"=="" (
  echo Run this file by double-clicking it, not from an administrator terminal.
  pause
  exit /b 1
)
if not exist apps\server\dist\main.js call npm run build
node apps\server\dist\main.js install --user "%~1"
pause
