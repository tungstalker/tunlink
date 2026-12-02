@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

set "TARGET_DIR=%~dp0"
if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"

rem Auto-target sibling TunLink-GitHub publish mirror if run from live TunLink runtime folder
if exist "%TARGET_DIR%\..\TunLink-GitHub\.git" (
  for %%I in ("%TARGET_DIR%\..\TunLink-GitHub") do set "TARGET_DIR=%%~fI"
)

set "GIT_EXE="
if exist "%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\cmd\git.exe" (
  set "GIT_DIR=%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\cmd"
  set "GCM_EXE=%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\mingw64\bin\git-credential-manager.exe"
  set "GIT_EXE=!GIT_DIR!\git.exe"
) else if exist "%ProgramFiles%\Git\cmd\git.exe" (
  set "GIT_DIR=%ProgramFiles%\Git\cmd"
  set "GCM_EXE=%ProgramFiles%\Git\mingw64\bin\git-credential-manager.exe"
  set "GIT_EXE=!GIT_DIR!\git.exe"
) else (
  for /f "delims=" %%G in ('where git 2^>nul') do (
    if not defined GIT_EXE set "GIT_EXE=%%G"
  )
)

if not defined GIT_EXE (
  echo [!] Khong tim thay Git tren may.
  pause
  exit /b 1
)

if defined GIT_DIR set "PATH=%GIT_DIR%;%PATH%"
cd /d "%TARGET_DIR%"

echo ============================================================
echo   TunLink — Dang nhap GitHub 1 lan duy nhat cho Auto-Push
echo   Thu muc publish sach: %TARGET_DIR%
echo   (Luu bao mat trong Windows Credential Manager, KHONG luu
echo    mat khau hay token vao ma nguon du an!)
echo ============================================================
echo.

if defined GCM_EXE if exist "%GCM_EXE%" (
  set "GCM_POSIX=%GCM_EXE:\=/%"
  "%GIT_EXE%" -c credential.helper= -c credential.helper="!GCM_POSIX!" push origin main
) else (
  "%GIT_EXE%" push origin main
)

echo.
if %ERRORLEVEL%==0 (
  echo [OK] Dang nhap ^& Push tu TunLink-GitHub thanh cong!
  echo      Tu gio khi ban sua code trong TunLink, app se tu dong
  echo      copy file sach qua TunLink-GitHub va tu push len GitHub.
) else (
  echo [!] Chua dang nhap xong hoac push bi huy. Hay thu chay lai file nay.
)
pause
