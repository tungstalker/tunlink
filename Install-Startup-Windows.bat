@echo off
setlocal EnableExtensions
title TunLink v5.10.0 - Install Windows Auto-Start (Desktop Session)

:: Auto-elevate to Administrator (UAC prompt if not elevated)
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [UAC] Requesting Administrator privileges to register TunLink Auto-Start...
    set "TUNLINK_SELF=%~f0"
    set "TUNLINK_ARGS=%*"
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$q=[char]34; $p=$env:TUNLINK_SELF; $a=$env:TUNLINK_ARGS; $c='/c ' + $q + $q + $p + $q + ($(if($a){' '+$a}else{''})) + $q; Start-Process -FilePath 'cmd.exe' -ArgumentList $c -Verb RunAs"
    exit /b
)

cd /d "%~dp0"
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
set "VBS_PATH=%APP_DIR%\Start-TunLink-Silent.vbs"

echo ============================================================
echo   TunLink v5.10.0 - Windows Auto-Start Setup (Administrator)
echo ============================================================
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$q = [char]34;" ^
  "$appDir = $env:APP_DIR;" ^
  "$vbs = $env:VBS_PATH;" ^
  "$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name;" ^
  "$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ($q + $vbs + $q) -WorkingDirectory $appDir;" ^
  "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId;" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365) -MultipleInstances IgnoreNew;" ^
  "$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Highest;" ^
  "Register-ScheduledTask -TaskName 'TunLink' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null;" ^
  "Start-ScheduledTask -TaskName 'TunLink'"
if errorlevel 1 (
    echo [WARN] Could not register Scheduled Task. Falling back to Startup Registry...
    reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /t REG_SZ /d "wscript.exe \"%VBS_PATH%\"" /f >nul
    echo [OK] Added Startup Registry fallback: HKCU\...\Run\TunLink
) else (
    reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /t REG_SZ /d "wscript.exe \"%VBS_PATH%\"" /f >nul 2>&1
    echo [OK] TunLink v5.10.0 Scheduled Task registered (RunLevel Highest) and started!
    echo      Full support for Remote Screen, Mouse/Keyboard, Clipboard, Auto-Login & Wake-on-LAN.
)
pause
