$ErrorActionPreference = 'Stop'

$env:RUSTUP_HOME = "D:\Tools\rustup"
$env:CARGO_HOME = "D:\Tools\cargo"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$tauriDir = Join-Path $root "src-tauri"
$distDir = Join-Path $root "dist"

# Ensure GNU binutils + windres + genuine GNU dlltool (with clang assembler shim) are on PATH
$rustGnuBin = "D:\Tools\rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained"
$rustGccLdBin = "D:\Tools\rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\gcc-ld"
$ndkLlvmBin = "D:\Tools\android-sdk\ndk\26.3.11579264\toolchains\llvm\prebuilt\windows-x86_64\bin"
$shimBin = Join-Path $env:TEMP "tunlink-build-bin"
New-Item -ItemType Directory -Force -Path $shimBin | Out-Null

$llvmWindres = Join-Path $ndkLlvmBin "llvm-windres.exe"
if (-not (Test-Path $llvmWindres)) {
  throw "Không tìm thấy llvm-windres.exe tại $llvmWindres"
}
Copy-Item -Force $llvmWindres (Join-Path $shimBin "windres.exe")
Copy-Item -Force $llvmWindres (Join-Path $shimBin "x86_64-w64-mingw32-windres.exe")

$llvmAr = Join-Path $ndkLlvmBin "llvm-ar.exe"
if (-not (Test-Path $llvmAr)) {
  throw "Không tìm thấy llvm-ar.exe tại $llvmAr"
}
Copy-Item -Force $llvmAr (Join-Path $shimBin "ar.exe")
Copy-Item -Force $llvmAr (Join-Path $shimBin "x86_64-w64-mingw32-ar.exe")

$realGnuDlltool = Join-Path $rustGnuBin "dlltool.exe"
if (-not (Test-Path $realGnuDlltool)) {
  throw "Không tìm thấy GNU dlltool.exe tại $realGnuDlltool"
}

$env:PATH = "D:\Tools\cargo\bin;$rustGccLdBin;$rustGnuBin;$ndkLlvmBin;$shimBin;$env:PATH"
$env:RUSTFLAGS = ""

$asShimExe = Join-Path $shimBin "as_shim.exe"
$asShimSrc = Join-Path $shimBin "as_shim.rs"
@'
use std::env;
use std::process::{Command, exit};
fn main() {
    let mut clang_args = vec![
        "-target".to_string(),
        "x86_64-pc-windows-gnu".to_string(),
        "-c".to_string(),
        "-x".to_string(),
        "assembler".to_string(),
    ];
    for a in env::args().skip(1) {
        if a == "--64" { continue; }
        clang_args.push(a);
    }
    let status = Command::new("clang.exe")
        .args(&clang_args)
        .status()
        .expect("spawn clang.exe");
    exit(status.code().unwrap_or(1));
}
'@ | Set-Content $asShimSrc -Encoding Ascii
& rustc $asShimSrc -O -o $asShimExe
if ($LASTEXITCODE -ne 0) { throw "Failed to compile as_shim.exe" }

$dlltoolShimExe = Join-Path $shimBin "dlltool_gnu_shim.exe"
$dlltoolShimSrc = Join-Path $shimBin "dlltool_gnu_shim.rs"
@'
use std::env;
use std::process::{Command, exit};
fn main() {
    let exe = env::current_exe().unwrap();
    let as_exe = exe.with_file_name("as_shim.exe");
    let real_dlltool = env::var("REAL_GNU_DLLTOOL").expect("REAL_GNU_DLLTOOL not set");
    let mut args = vec!["-S".to_string(), as_exe.to_string_lossy().to_string()];
    args.extend(env::args().skip(1));
    let status = Command::new(real_dlltool)
        .args(&args)
        .status()
        .expect("spawn real GNU dlltool.exe");
    exit(status.code().unwrap_or(1));
}
'@ | Set-Content $dlltoolShimSrc -Encoding Ascii
& rustc $dlltoolShimSrc -O -o $dlltoolShimExe
if ($LASTEXITCODE -ne 0) { throw "Failed to compile dlltool_gnu_shim.exe" }

$env:REAL_GNU_DLLTOOL = $realGnuDlltool
$env:RUSTFLAGS = "-C dlltool=$dlltoolShimExe"

Write-Host "=== 1/2 Building TunLink Desktop (Tao/Wry, x86_64-pc-windows-gnu) ===" -ForegroundColor Cyan
Set-Location $tauriDir
& cargo build --release
if ($LASTEXITCODE -ne 0) { throw "Cargo build failed!" }

Write-Host "=== 2/2 Packaging portable dist/TunLink-Desktop.exe + WebView2Loader.dll ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

$exeSrc = Join-Path $tauriDir "target\release\tunlink-desktop.exe"
if (-not (Test-Path $exeSrc)) { throw "Không thấy binary đầu ra: $exeSrc" }
$exeDst = Join-Path $distDir "TunLink-Desktop.exe"
Copy-Item -Force $exeSrc $exeDst

# Locate x64 WebView2Loader.dll required by GNU WebView2 dynamic linkage
$wvDll = Get-ChildItem (Join-Path $tauriDir "target\release\build") -Recurse -Filter "WebView2Loader.dll" -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\x64\\' } |
  Select-Object -First 1

if (-not $wvDll) {
  $wvDll = Get-ChildItem "D:\Tools\cargo\registry\src" -Recurse -Filter "WebView2Loader.dll" -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match 'webview2-com-sys' -and $_.FullName -match '\\x64\\' } |
    Select-Object -First 1
}

if (-not $wvDll) {
  throw "Không tìm thấy x64 WebView2Loader.dll!"
}

$dllDst = Join-Path $distDir "WebView2Loader.dll"
Copy-Item -Force $wvDll.FullName $dllDst

Get-Item $exeDst, $dllDst | ForEach-Object {
  $hash = (Get-FileHash -Path $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host ("  -> {0} ({1:N0} bytes) sha256={2}" -f $_.Name, $_.Length, $hash) -ForegroundColor Green
}
Write-Host "✅ Build complete: $exeDst" -ForegroundColor Green
