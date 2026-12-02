@echo off
title TunLink v2.2 - LAN + Custom Domain AI Mesh
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo [Loi] May chua cai Node.js. Vui long cai Node.js 20+ tu https://nodejs.org
    pause
    exit /b 1
)
echo Dang khoi dong TunLink v2.2...
start "" http://localhost:48788
node src\launcher.mjs
pause
