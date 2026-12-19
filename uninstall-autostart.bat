@echo off
cd /d "%~dp0"
rem Registering a logon task and a firewall rule needs administrator rights: ask Windows for them.
set "SELF=%~f0"
net session >nul 2>&1 || (powershell -NoProfile -Command "Start-Process -FilePath $env:SELF -Verb RunAs" & exit /b)
node apps\server\dist\main.js uninstall
pause
