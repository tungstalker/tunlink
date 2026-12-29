@echo off
setlocal EnableExtensions
title TunLink v5.11.0 - All-in-One Windows Installer

:: ============================================================
:: Auto-elevate to Administrator (UAC prompt if not elevated)
:: ============================================================
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [UAC] TunLink Installer requires Administrator privileges.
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
set "VBS_PATH=%APP_DIR%\Start-TunLink-Silent.vbs"
set "START_BAT=%APP_DIR%\Start-TunLink.bat"

echo ============================================================
echo   TunLink v5.11.0 - All-in-One Windows Installer (Admin)
echo ============================================================
echo   Install Directory: %APP_DIR%
echo.

:: Check winget availability
set "HAS_WINGET=0"
where winget >nul 2>&1
if %errorlevel% equ 0 set "HAS_WINGET=1"

:: ============================================================
:: Step 1/7: Check & Install Node.js LTS
:: ============================================================
echo [1/7] Checking Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo   [!] Node.js not found.
    if "%HAS_WINGET%"=="1" (
        echo   [*] Installing Node.js LTS via winget...
        winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
        call :RefreshPath
    ) else (
        echo   [!] winget is not available on this Windows installation.
    )
)

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] Node.js is required to run TunLink.
    echo Please download and install Node.js 20+ LTS manually from:
    echo   https://nodejs.org
    echo Then run Install-TunLink.bat again.
    echo.
    pause
    exit /b 1
)
for /f "delims=" %%V in ('node -v') do echo   [OK] Node.js %%V detected.
echo.

:: ============================================================
:: Step 2/7: Check & Install Git (best-effort)
:: ============================================================
echo [2/7] Checking Git...
where git >nul 2>&1
if %errorlevel% equ 0 goto :Step2_Ok
if not "%HAS_WINGET%"=="1" (
    echo   [WARN] Git not found and winget unavailable. Skipping ^(optional^).
    goto :Step2_Done
)
echo   [*] Git not found. Installing Git.Git via winget (best-effort)...
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements --silent >nul 2>&1
call :RefreshPath
where git >nul 2>&1
if %errorlevel% equ 0 goto :Step2_Ok
echo   [WARN] Git install skipped or requires a new terminal. Continuing...
goto :Step2_Done
:Step2_Ok
for /f "delims=" %%G in ('git --version') do echo   [OK] %%G detected.
:Step2_Done
echo.

:: ============================================================
:: Standalone Bootstrap Check (if downloaded without repo files)
:: ============================================================
if exist "%APP_DIR%\src\launcher.mjs" goto :Bootstrap_Done
echo [*] Standalone installer detected (src\launcher.mjs not found in %APP_DIR%).
set "BASE_DIR=%APP_DIR%"
set "APP_DIR=%BASE_DIR%\TunLink"
set "VBS_PATH=%APP_DIR%\Start-TunLink-Silent.vbs"
set "START_BAT=%APP_DIR%\Start-TunLink.bat"
echo   [*] Target install folder (in BAT directory): %APP_DIR%
if exist "%APP_DIR%\src\launcher.mjs" goto :Bootstrap_Ready

where git >nul 2>&1
if %errorlevel% equ 0 (
    echo   [*] Cloning official TunLink repository from GitHub...
    git clone --depth 1 https://github.com/tungstalker/tunlink.git "%APP_DIR%"
)

if not exist "%APP_DIR%\src\launcher.mjs" (
    echo   [*] Downloading official TunLink ZIP archive from GitHub...
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$ErrorActionPreference = 'Stop';" ^
      "$zip = Join-Path $env:TEMP 'tunlink-main.zip';" ^
      "$ext = Join-Path $env:TEMP 'tunlink-main-extract';" ^
      "if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue };" ^
      "if (Test-Path $ext) { Remove-Item $ext -Recurse -Force -ErrorAction SilentlyContinue };" ^
      "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;" ^
      "Invoke-WebRequest -Uri 'https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip' -OutFile $zip -UseBasicParsing;" ^
      "Expand-Archive -Path $zip -DestinationPath $ext -Force;" ^
      "$inner = Get-ChildItem -Path $ext -Directory | Select-Object -First 1;" ^
      "if (-not $inner) { throw 'Extracted archive is empty.' };" ^
      "if (-not (Test-Path $env:APP_DIR)) { New-Item -ItemType Directory -Path $env:APP_DIR -Force | Out-Null };" ^
      "Copy-Item -Path (Join-Path $inner.FullName '*') -Destination $env:APP_DIR -Recurse -Force;" ^
      "Remove-Item $zip -Force -ErrorAction SilentlyContinue;" ^
      "Remove-Item $ext -Recurse -Force -ErrorAction SilentlyContinue"
)

if not exist "%APP_DIR%\src\launcher.mjs" (
    echo.
    echo [ERROR] Could not download TunLink source from GitHub.
    echo Please check your internet connection or clone manually:
    echo   git clone https://github.com/tungstalker/tunlink.git "%APP_DIR%"
    echo.
    pause
    exit /b 1
)

:Bootstrap_Ready
cd /d "%APP_DIR%"
echo   [OK] TunLink ready in %APP_DIR%.
echo.
:Bootstrap_Done

:: ============================================================
:: Step 3/7: Check & Install Python 3 + Pillow (for Remote Web)
:: ============================================================
echo [3/7] Checking Python 3 and Pillow (for Windows Remote Web screen capture)...
python -c "import PIL" >nul 2>&1
if %errorlevel% equ 0 goto :Step3_PilOk
py -3 -c "import PIL" >nul 2>&1
if %errorlevel% equ 0 goto :Step3_PilOk

set "PY_CMD="
python --version >nul 2>&1
if %errorlevel% equ 0 set "PY_CMD=python"
if not defined PY_CMD (
    py -3 --version >nul 2>&1
    if %errorlevel% equ 0 set "PY_CMD=py -3"
)

if defined PY_CMD goto :Step3_InstallPil
if not "%HAS_WINGET%"=="1" (
    echo   [WARN] Python 3 not found and winget unavailable. Skipping ^(optional^).
    goto :Step3_Done
)
echo   [*] Python 3 not found. Installing Python 3.12 via winget (best-effort)...
winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
call :RefreshPath
python --version >nul 2>&1
if %errorlevel% equ 0 set "PY_CMD=python"
if not defined PY_CMD (
    py -3 --version >nul 2>&1
    if %errorlevel% equ 0 set "PY_CMD=py -3"
)

:Step3_InstallPil
if not defined PY_CMD (
    echo   [WARN] Python 3 unavailable; Windows Remote Web will fall back to PowerShell capture.
    goto :Step3_Done
)
echo   [*] Installing/upgrading Pillow via pip...
%PY_CMD% -m pip install --upgrade pillow >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] Pillow installed successfully.
    goto :Step3_Done
)
pip install --upgrade pillow >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] Pillow installed successfully.
) else (
    echo   [WARN] Could not install Pillow automatically ^(non-fatal^).
)
goto :Step3_Done

:Step3_PilOk
echo   [OK] Python 3 + Pillow already installed.
:Step3_Done
echo.

:: ============================================================
:: Step 4/7: Open Windows Firewall Ports (48788 TCP, 48787 UDP)
:: ============================================================
echo [4/7] Configuring Windows Firewall (LAN Private & Public)...
netsh advfirewall firewall delete rule name="TunLink HTTP (LAN)" >nul 2>&1
netsh advfirewall firewall delete rule name="TunLink Discovery (LAN)" >nul 2>&1
netsh advfirewall firewall add rule name="TunLink HTTP (LAN)" dir=in action=allow protocol=TCP localport=48788 profile=private,public >nul 2>&1
set "FW_TCP=%errorlevel%"
netsh advfirewall firewall add rule name="TunLink Discovery (LAN)" dir=in action=allow protocol=UDP localport=48787 profile=private,public >nul 2>&1
set "FW_UDP=%errorlevel%"
reg add "HKLM\System\CurrentControlSet\Control\Terminal Server" /v fDenyTSConnections /t REG_DWORD /d 0 /f >nul 2>&1
netsh advfirewall firewall set rule group="remote desktop" new enable=Yes >nul 2>&1
if "%FW_TCP%"=="0" if "%FW_UDP%"=="0" (
    echo   [OK] Firewall rules created: TCP 48788 (HTTP) & UDP 48787 (LAN Discovery).
) else (
    echo   [WARN] Failed to create one or more Firewall rules.
)
echo.

:: ============================================================
:: Step 5/7: Register Scheduled Task (AtLogOn, Highest) + Run Key
:: ============================================================
echo [5/7] Registering Auto-Start Scheduled Task & Startup Registry...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$q = [char]34;" ^
  "$appDir = $env:APP_DIR;" ^
  "$vbs = $env:VBS_PATH;" ^
  "$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name;" ^
  "$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ($q + $vbs + $q) -WorkingDirectory $appDir;" ^
  "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId;" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365) -MultipleInstances IgnoreNew;" ^
  "$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Highest;" ^
  "Register-ScheduledTask -TaskName 'TunLink' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null"
if %errorlevel% equ 0 (
    echo   [OK] Scheduled Task 'TunLink' registered (AtLogOn, Interactive, RunLevel Highest).
) else (
    echo   [WARN] Scheduled Task registration returned an error; relying on Startup Registry fallback.
)

reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TunLink" /t REG_SZ /d "wscript.exe \"%VBS_PATH%\"" /f >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] Startup Registry fallback set (HKCU\...\Run\TunLink).
) else (
    echo   [WARN] Could not write HKCU Startup Registry entry.
)
echo.

:: ============================================================
:: Step 6/7: Create Desktop Shortcut (TunLink.lnk)
:: ============================================================
echo [6/7] Creating Desktop shortcut (TunLink.lnk)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$desktop = [Environment]::GetFolderPath('Desktop');" ^
  "$lnk = Join-Path $desktop 'TunLink.lnk';" ^
  "$ws = New-Object -ComObject WScript.Shell;" ^
  "$sc = $ws.CreateShortcut($lnk);" ^
  "$sc.TargetPath = $env:START_BAT;" ^
  "$sc.WorkingDirectory = $env:APP_DIR;" ^
  "$sc.Description = 'TunLink v5.10.0 - Personal AI Swarm & Remote Portal';" ^
  "$sc.IconLocation = 'shell32.dll,13';" ^
  "$sc.Save()"
if %errorlevel% equ 0 (
    echo   [OK] Desktop shortcut created: TunLink.lnk
) else (
    echo   [WARN] Could not create Desktop shortcut.
)
echo.

:: ============================================================
:: Step 7/7: Restart / Launch TunLink & Open Dashboard
:: ============================================================
echo [7/7] Starting TunLink v5.11.0...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Get-CimInstance Win32_Process | Where-Object { ($_.Name -match '^(node|wscript)\.exe$') -and ($_.CommandLine -match 'TunLink') -and ($_.CommandLine -match 'launcher\.mjs|server\.mjs|Start-TunLink-Silent\.vbs') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-ScheduledTask -TaskName 'TunLink'" >nul 2>&1
if %errorlevel% neq 0 (
    echo   [*] Launching TunLink via Start-TunLink-Silent.vbs...
    start "" wscript.exe "%VBS_PATH%"
)

echo   [*] Waiting 2 seconds for TunLink to initialize...
timeout /t 2 /nobreak >nul
start "" "http://localhost:48788"

echo.
echo ============================================================
echo   [DONE] TunLink v5.11.0 is installed and running!
echo   Dashboard URL : http://localhost:48788
echo   To uninstall  : Double-click Uninstall-TunLink.bat
echo ============================================================
echo.
pause
exit /b 0

:RefreshPath
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%P"
exit /b 0
