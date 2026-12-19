@echo off
rem Double-click to install Almirah on this laptop. Run it normally, not "as administrator".
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
pause
