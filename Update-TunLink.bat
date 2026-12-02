@echo off
title Cap nhat TunLink tu GitHub
cd /d "%~dp0"
echo Dang lay ban moi nhat tu GitHub...
git pull --ff-only
if errorlevel 1 (
    echo [Loi] Khong the cap nhat. Kiem tra ket noi mang hoac git.
) else (
    echo [OK] Da cap nhat xong! Hay khoi dong lai TunLink.
)
pause
