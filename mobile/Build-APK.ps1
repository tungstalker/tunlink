param(
  [int]$VersionCode = 0,
  [string]$VersionName = ""
)
$ErrorActionPreference = 'Stop'
$env:RUSTUP_HOME = "D:\Tools\rustup"
$env:CARGO_HOME = "D:\Tools\cargo"
$env:JAVA_HOME = "D:\Tools\jdk17"
$env:ANDROID_HOME = "D:\Tools\android-sdk"
$env:ANDROID_SDK_ROOT = "D:\Tools\android-sdk"
$env:ANDROID_NDK_HOME = "D:\Tools\android-sdk\ndk\26.3.11579264"
$env:GRADLE_USER_HOME = "D:\Tools\gradle-cache"
$env:PATH = "D:\Tools\cargo\bin;D:\Tools\jdk17\bin;D:\Tools\gradle\bin;D:\Tools\platform-tools;$env:PATH"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Write-Host "=== 1/2 Building Rust Native Core (arm64-v8a + armeabi-v7a) ===" -ForegroundColor Cyan
Set-Location (Join-Path $root "rust")
& cargo ndk -t arm64-v8a -t armeabi-v7a --platform 24 -o "..\android\app\src\main\jniLibs" build --release
if ($LASTEXITCODE -ne 0) { throw "Rust cargo-ndk build failed!" }

Write-Host "=== 2/2 Packaging Android APK (Gradle) ===" -ForegroundColor Cyan
Set-Location (Join-Path $root "android")
$gradleArgs = @("assembleDebug", "--no-daemon")
if ($VersionCode -gt 0) { $gradleArgs += "-PtunlinkVersionCode=$VersionCode" }
if ($VersionName) { $gradleArgs += "-PtunlinkVersionName=$VersionName" }
& gradle @gradleArgs
if ($LASTEXITCODE -ne 0) { throw "Gradle build failed!" }

$distDir = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $distDir | Out-Null
$apkOut = Join-Path $distDir "tunlink-agent.apk"
Copy-Item -Force "app\build\outputs\apk\debug\app-debug.apk" $apkOut

# Parse effective versionCode/versionName from build.gradle.kts if not passed
$gradleText = Get-Content "app\build.gradle.kts" -Raw
if ($VersionCode -le 0) {
  if ($gradleText -match 'tunlinkVersionCode[^\r\n]*\?:\s*(\d+)') { $VersionCode = [int]$Matches[1] } else { $VersionCode = 2 }
}
if (-not $VersionName) {
  if ($gradleText -match 'tunlinkVersionName[^\r\n]*\?:\s*"([^"]+)"') { $VersionName = $Matches[1] } else { $VersionName = "0.2.0-rust" }
}
$sha256 = (Get-FileHash -Path $apkOut -Algorithm SHA256).Hash.ToLowerInvariant()
$sizeBytes = (Get-Item $apkOut).Length
$meta = [ordered]@{
  versionCode = $VersionCode
  versionName = $VersionName
  sha256      = $sha256
  sizeBytes   = $sizeBytes
  builtAt     = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$metaJson = $meta | ConvertTo-Json -Depth 3
[System.IO.File]::WriteAllText((Join-Path $distDir "version.json"), $metaJson, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "✅ Build complete: $apkOut (v$VersionName, code=$VersionCode, sha256=$($sha256.Substring(0,12))...)" -ForegroundColor Green
