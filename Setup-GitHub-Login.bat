@echo off
chcp 65001 >nul
setlocal

set "TARGET_DIR=%~dp0"
if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"

if exist "%TARGET_DIR%\..\TunLink-GitHub\.git" (
  for %%I in ("%TARGET_DIR%\..\TunLink-GitHub") do set "TARGET_DIR=%%~fI"
)

set "GIT_EXE="
set "GIT_BIN_DIR="
set "GCM_EXE="

if exist "%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\cmd\git.exe" (
  set "GIT_BIN_DIR=%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\cmd"
  set "GIT_EXE=%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\cmd\git.exe"
  set "GCM_EXE=%LOCALAPPDATA%\hermes\tools\git-2.53.0+3-win32-x64\mingw64\bin\git-credential-manager.exe"
)

if not defined GIT_EXE (
  for /d %%D in ("%LOCALAPPDATA%\hermes\tools\git*") do (
    if exist "%%~fD\cmd\git.exe" (
      set "GIT_BIN_DIR=%%~fD\cmd"
      set "GIT_EXE=%%~fD\cmd\git.exe"
      set "GCM_EXE=%%~fD\mingw64\bin\git-credential-manager.exe"
    )
  )
)

if not defined GIT_EXE if exist "%ProgramFiles%\Git\cmd\git.exe" (
  set "GIT_BIN_DIR=%ProgramFiles%\Git\cmd"
  set "GIT_EXE=%ProgramFiles%\Git\cmd\git.exe"
  set "GCM_EXE=%ProgramFiles%\Git\mingw64\bin\git-credential-manager.exe"
)

if not defined GIT_EXE (
  for /d %%D in ("%LOCALAPPDATA%\GitHubDesktop\app-*") do (
    if exist "%%~fD\resources\app\git\cmd\git.exe" (
      set "GIT_BIN_DIR=%%~fD\resources\app\git\cmd"
      set "GIT_EXE=%%~fD\resources\app\git\cmd\git.exe"
      set "GCM_EXE=%%~fD\resources\app\git\mingw64\bin\git-credential-manager.exe"
    )
  )
)

if not defined GIT_EXE (
  for /f "delims=" %%G in ('where git 2^>nul') do (
    if not defined GIT_EXE set "GIT_EXE=%%~fG"
  )
)

if not defined GIT_EXE (
  echo [LOI] Khong tim thay Git tren may.
  pause
  exit /b 1
)

if defined GIT_BIN_DIR set "PATH=%GIT_BIN_DIR%;%PATH%"
cd /d "%TARGET_DIR%"

echo ============================================================
echo   TunLink - Dang nhap GitHub 1 lan duy nhat cho Auto-Push
echo   Git: %GIT_EXE%
echo   Thu muc publish sach: %TARGET_DIR%
echo   (Luu bao mat trong Windows Credential Manager, KHONG luu
echo    mat khau hay token vao ma nguon du an!)
echo ============================================================
echo.

if exist "%GCM_EXE%" (
  set "GCM_POSIX=%GCM_EXE:\=/%"
)
if defined GCM_POSIX (
  "%GIT_EXE%" -c credential.helper= -c credential.helper="%GCM_POSIX%" push origin main
) else (
  "%GIT_EXE%" push origin main
)

echo.
if %ERRORLEVEL%==0 (
  echo [OK] Dang nhap va Push tu TunLink-GitHub thanh cong!
  echo      Tu gio khi ban sua code trong TunLink, app se tu dong
  echo      copy file sach qua TunLink-GitHub va tu push len GitHub.
) else (
  echo [!] Chua dang nhap xong hoac push bi huy. Hay thu chay lai file nay.
)
pause
