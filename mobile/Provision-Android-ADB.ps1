param(
  [string]$DeviceSerial = "",
  [string]$HubUrl = "http://127.0.0.1:48788"
)
$ErrorActionPreference = 'Stop'
$adb = "D:\Tools\platform-tools\adb.exe"
$apk = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "dist\tunlink-agent.apk"
if (-not (Test-Path $apk)) { throw "APK not found: $apk — run Build-APK.ps1 first!" }

$adbArgs = @()
if ($DeviceSerial) { $adbArgs += @("-s", $DeviceSerial) }

Write-Host "=== 1/4 Installing TunLink Mobile Agent APK ===" -ForegroundColor Cyan
& $adb @adbArgs install -r -g $apk

Write-Host "=== 2/4 Granting Full-Control Android Permissions via ADB ===" -ForegroundColor Cyan
$pkg = "com.tunlink.agent"
$accSvc = "$pkg/$pkg.TunLinkAccessibilityService"
$notifSvc = "$pkg/$pkg.NotificationBridgeService"

# Preserve existing accessibility services while adding TunLink
$existingAcc = (& $adb @adbArgs shell settings get secure enabled_accessibility_services).Trim()
if ($existingAcc -eq "null" -or [string]::IsNullOrWhiteSpace($existingAcc)) {
  $newAcc = $accSvc
} elseif ($existingAcc -notlike "*$accSvc*") {
  $newAcc = "$existingAcc`:$accSvc"
} else {
  $newAcc = $existingAcc
}
& $adb @adbArgs shell settings put secure enabled_accessibility_services "$newAcc"
& $adb @adbArgs shell settings put secure accessibility_enabled 1
& $adb @adbArgs shell cmd notification allow_listener "$notifSvc"
& $adb @adbArgs shell appops set $pkg PROJECT_MEDIA allow
& $adb @adbArgs shell appops set $pkg SYSTEM_ALERT_WINDOW allow
& $adb @adbArgs shell appops set $pkg MANAGE_EXTERNAL_STORAGE allow
& $adb @adbArgs shell appops set $pkg REQUEST_INSTALL_PACKAGES allow
& $adb @adbArgs shell dumpsys deviceidle whitelist "+$pkg"

Write-Host "=== 3/4 Generating 1-Touch QR/Deep-Link Invite from TunLink Hub ===" -ForegroundColor Cyan
$inv = Invoke-RestMethod -Uri "$HubUrl/api/pair/invite-create" -Method POST -ContentType "application/json" -Body '{"ttlMinutes":15,"multiUse":false,"label":"ADB Auto-Pair"}'
$joinUri = $inv.joinUri
Write-Host "Join URI: $joinUri" -ForegroundColor Yellow

Write-Host "=== 4/4 Launching App & Auto-Joining TunLink Platform ===" -ForegroundColor Cyan
$escapedUri = $joinUri -replace "'", "'\''"
& $adb @adbArgs shell "am start -a android.intent.action.VIEW -d '$escapedUri' $pkg"
Write-Host "✅ Provisioned & linked!" -ForegroundColor Green
