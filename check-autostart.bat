@echo off
set "SELF=%~f0"
net session >nul 2>&1 || (powershell -NoProfile -Command "Start-Process -FilePath $env:SELF -Verb RunAs" & exit /b)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-autostart.ps1"
echo Report written to autostart-report.txt
pause
