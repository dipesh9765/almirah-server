@echo off
cd /d "%~dp0"
netstat -ano | findstr /R /C:":47322 .*LISTENING" >nul && (echo Almirah is already running. Look for its tray icon, or open http://localhost:47322 & pause & exit /b)
node apps\server\dist\main.js
pause
