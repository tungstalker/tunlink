@echo off
title TunLink - Unified Dual-Machine Cockpit
cd /d "%~dp0"
if exist "%~dp0desktop\dist\TunLink-Desktop.exe" (
    echo Dang khoi dong TunLink Desktop ^(App doc lap^)...
    start "" /D "%~dp0desktop\dist" "%~dp0desktop\dist\TunLink-Desktop.exe"
    exit /b 0
)
where node >nul 2>nul
if errorlevel 1 (
    echo [Loi] May chua cai Node.js. Vui long cai Node.js 20+ tu https://nodejs.org
    pause
    exit /b 1
)
echo Dang khoi dong TunLink...
node src\launcher.mjs
pause
