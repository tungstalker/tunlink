@echo off
title TunLink v3.0 - Unified Dual-Machine Cockpit
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo [Loi] May chua cai Node.js. Vui long cai Node.js 20+ tu https://nodejs.org
    pause
    exit /b 1
)
echo Dang khoi dong TunLink v3.0...
start "" http://localhost:48788
node src\launcher.mjs
pause
