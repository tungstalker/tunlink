@echo off
setlocal EnableExtensions
title TunLink v5.10.0 - Setup Windows Firewall

:: Auto-elevate to Administrator (UAC prompt if not elevated)
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [UAC] Requesting Administrator privileges to configure Windows Firewall...
    set "TUNLINK_SELF=%~f0"
    set "TUNLINK_ARGS=%*"
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$q=[char]34; $p=$env:TUNLINK_SELF; $a=$env:TUNLINK_ARGS; $c='/c ' + $q + $q + $p + $q + ($(if($a){' '+$a}else{''})) + $q; Start-Process -FilePath 'cmd.exe' -ArgumentList $c -Verb RunAs"
    exit /b
)

echo ============================================================
echo   TunLink v5.10.0 - Windows Firewall Configuration (Admin)
echo ============================================================
echo Opening LAN ports (Private & Public profiles)...
netsh advfirewall firewall delete rule name="TunLink HTTP (LAN)" >nul 2>&1
netsh advfirewall firewall delete rule name="TunLink Discovery (LAN)" >nul 2>&1
netsh advfirewall firewall add rule name="TunLink HTTP (LAN)" dir=in action=allow protocol=TCP localport=48788 profile=private,public >nul 2>&1
set "FW_TCP=%errorlevel%"
netsh advfirewall firewall add rule name="TunLink Discovery (LAN)" dir=in action=allow protocol=UDP localport=48787 profile=private,public >nul 2>&1
set "FW_UDP=%errorlevel%"
if "%FW_TCP%"=="0" if "%FW_UDP%"=="0" (
    echo [OK] Opened TCP 48788 (HTTP) and UDP 48787 (LAN Discovery) for Private & Public LAN!
) else (
    echo [ERROR] Could not configure Windows Firewall rules.
)
pause
