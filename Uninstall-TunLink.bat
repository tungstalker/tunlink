@echo off
setlocal EnableExtensions
title TunLink v5.10.0 - Windows Uninstaller

:: ============================================================
:: Auto-elevate to Administrator (UAC prompt if not elevated)
:: ============================================================
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [UAC] TunLink Uninstaller requires Administrator privileges.
    echo [UAC] Requesting elevation via Windows UAC...
    set "TUNLINK_SELF=%~f0"
    set "TUNLINK_ARGS=%*"
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$q=[char]34; $p=$env:TUNLINK_SELF; $a=$env:TUNLINK_ARGS; $c='/c ' + $q + $q + $p + $q + ($(if($a){' '+$a}else{''})) + $q; Start-Process -FilePath 'cmd.exe' -ArgumentList $c -Verb RunAs"
    exit /b
)

chcp 65001 >nul 2>&1
cd /d "%~dp0"
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"

echo ============================================================
echo   TunLink v5.10.0 - Windows Uninstaller (Administrator)
echo ============================================================
echo   Directory: %APP_DIR%
echo.
echo This will stop TunLink and remove:
echo   - Scheduled Task 'TunLink'
echo   - Startup Registry entries (HKCU & HKLM)
echo   - Windows Firewall rules (48788/TCP & 48787/UDP)
echo   - Desktop shortcut (TunLink.lnk)
echo.
set "CONFIRM="
set /p "CONFIRM=Are you sure you want to uninstall TunLink? [Y/N]: "
if /i not "%CONFIRM%"=="Y" (
    echo [CANCELLED] Uninstall aborted by user.
    pause
    exit /b 0
)

echo.
echo [1/5] Stopping running TunLink processes...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$procs = Get-CimInstance Win32_Process | Where-Object { ($_.Name -match '^(node|wscript)\.exe$') -and ($_.CommandLine -match 'TunLink') -and ($_.CommandLine -match 'launcher\.mjs|server\.mjs|Start-TunLink-Silent\.vbs') };" ^
  "if ($procs) { foreach ($p in $procs) { Write-Host ('  Stopping PID ' + $p.ProcessId + ' (' + $p.Name + ')'); Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } } else { Write-Host '  [OK] No running TunLink processes found.' }"

echo.
echo [2/5] Unregistering Windows Scheduled Task 'TunLink'...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "if (Get-ScheduledTask -TaskName 'TunLink' -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName 'TunLink' -Confirm:$false; Write-Host '  [OK] Scheduled Task removed.' } else { Write-Host '  [OK] Scheduled Task not present.' }"

echo.
echo [3/5] Removing Startup Registry entries...
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /f >nul 2>&1
if %errorlevel% equ 0 (echo   [OK] Removed HKCU\...\Run\TunLink) else (echo   [OK] HKCU\...\Run\TunLink not present.)
reg delete "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /f >nul 2>&1
if %errorlevel% equ 0 (echo   [OK] Removed HKLM\...\Run\TunLink) else (echo   [OK] HKLM\...\Run\TunLink not present.)

echo.
echo [4/5] Removing Windows Firewall rules...
netsh advfirewall firewall delete rule name="TunLink HTTP (LAN)" >nul 2>&1
if %errorlevel% equ 0 (echo   [OK] Removed Firewall rule: TunLink HTTP (LAN)) else (echo   [OK] Firewall rule 'TunLink HTTP (LAN)' not present.)
netsh advfirewall firewall delete rule name="TunLink Discovery (LAN)" >nul 2>&1
if %errorlevel% equ 0 (echo   [OK] Removed Firewall rule: TunLink Discovery (LAN)) else (echo   [OK] Firewall rule 'TunLink Discovery (LAN)' not present.)

echo.
echo [5/5] Removing Desktop shortcut (TunLink.lnk)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$paths = @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'TunLink.lnk'), (Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'TunLink.lnk'));" ^
  "$removed = $false;" ^
  "foreach ($p in $paths) { if ($p -and (Test-Path $p)) { Remove-Item $p -Force -ErrorAction SilentlyContinue; Write-Host ('  [OK] Removed ' + $p); $removed = $true } };" ^
  "if (-not $removed) { Write-Host '  [OK] No Desktop shortcut found.' }"

echo.
echo ------------------------------------------------------------
echo   Optional Cleanup
echo ------------------------------------------------------------

:: Optional 1: Disable Windows Auto-Login
set "DIS_AUTOLOGIN="
set /p "DIS_AUTOLOGIN=Disable Windows Auto-Login (reset AutoAdminLogon & remove DefaultPassword)? [Y/N]: "
if /i "%DIS_AUTOLOGIN%"=="Y" (
    reg add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v "AutoAdminLogon" /t REG_SZ /d "0" /f >nul 2>&1
    reg delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v "DefaultPassword" /f >nul 2>&1
    echo   [OK] Windows Auto-Login disabled and DefaultPassword removed.
) else (
    echo   [SKIP] Windows Auto-Login settings unchanged.
)

:: Optional 2: Delete data\ folder
echo.
set "DEL_DATA="
if exist "%APP_DIR%\data" (
    set /p "DEL_DATA=Delete local 'data\' folder (config, credentials, history)? [Y/N]: "
    if /i "!DEL_DATA!"=="Y" goto :DoDelData
)
if /i "%DEL_DATA%"=="Y" (
    :DoDelData
    rd /s /q "%APP_DIR%\data" >nul 2>&1
    if not exist "%APP_DIR%\data" (
        echo   [OK] Deleted '%APP_DIR%\data'.
    ) else (
        echo   [WARN] Could not completely delete '%APP_DIR%\data'.
    )
) else (
    echo   [SKIP] Local 'data\' folder kept.
)

:: Optional 3: Delete entire TunLink installation folder
echo.
set "DEL_ALL="
set /p "DEL_ALL=Delete the ENTIRE TunLink installation folder (%APP_DIR%)? [Y/N]: "
if /i "%DEL_ALL%"=="Y" (
    echo.
    echo [INFO] Scheduling safe folder deletion after this window exits...
    echo [DONE] TunLink uninstall complete. Goodbye!
    cd /d "%TEMP%"
    start "" /b cmd /c "ping 127.0.0.1 -n 3 >nul & rd /s /q \"%APP_DIR%\""
    exit /b 0
)

echo.
echo ============================================================
echo   [DONE] TunLink has been uninstalled from Windows.
echo ============================================================
echo.
pause
exit /b 0
