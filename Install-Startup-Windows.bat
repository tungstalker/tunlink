@echo off
title Cai TunLink v3.0 tu dong khoi dong cung Windows
cd /d "%~dp0"
set "VBS=%~dp0Start-TunLink-Silent.vbs"
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /t REG_SZ /d "wscript.exe \"%VBS%\"" /f >nul
if errorlevel 1 (
    echo [Loi] Khong the ghi muc Startup!
) else (
    echo [OK] Da cai TunLink tu dong chay ngam trong phien Desktop moi khi mo Windows!
    echo      (Ho tro day du Remote Man hinh, Clipboard va Wake-on-LAN)
)
pause
