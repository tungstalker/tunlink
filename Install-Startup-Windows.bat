@echo off
title Cai TunLink v3.1 tu dong khoi dong trong phien Desktop Windows
cd /d "%~dp0"
set "VBS=%~dp0Start-TunLink-Silent.vbs"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '\"%VBS%\"' -WorkingDirectory '%~dp0';" ^
  "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME;" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365);" ^
  "$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited;" ^
  "Register-ScheduledTask -TaskName 'TunLink' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null;" ^
  "Start-ScheduledTask -TaskName 'TunLink'"
if errorlevel 1 (
    echo [Loi] Khong the dang ky Scheduled Task! Thu dung Startup Registry...
    reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /t REG_SZ /d "wscript.exe \"%VBS%\"" /f >nul
) else (
    echo [OK] Da cai va khoi chay TunLink trong phien Desktop Windows!
    echo      Ho tro day du Remote Man hinh (2560x1440), Chuot/Phim, Clipboard va Wake-on-LAN.
)
pause
