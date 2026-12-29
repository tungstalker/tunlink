#requires -Version 5.1
param(
  [string]$AppDir = $PSScriptRoot,
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'

# Self-elevate via 1-time UAC prompt if not already Administrator
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '[*] Requesting 1-time UAC elevation to register TunLink elevated service...'
  $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -AppDir `"$AppDir`""
  if ($NoStart) { $argList += ' -NoStart' }
  Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs -Wait
  exit $LASTEXITCODE
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error 'Node.js 20+ not found in PATH. Install Node.js first.'
  exit 1
}

$nodeExe = $nodeCmd.Source
$launcherPath = Join-Path $AppDir 'src\launcher.mjs'
if (-not (Test-Path $launcherPath)) {
  Write-Error "TunLink launcher not found: $launcherPath"
  exit 1
}

$taskName = 'TunLinkAgentSystem'
$action = New-ScheduledTaskAction -Execute $nodeExe -Argument "`"$launcherPath`"" -WorkingDirectory $AppDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 3650)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest -Force | Out-Null

# Open Windows Firewall ports for TunLink LAN/Swarm & RDP
New-NetFirewallRule -DisplayName 'TunLink HTTP 48788' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 48788 -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule -DisplayName 'TunLink Discovery 48787' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 48787 -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule -DisplayName 'TunLink RDP 3389' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3389 -ErrorAction SilentlyContinue | Out-Null

if (-not $NoStart) {
  Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null
}

Write-Host "[OK] Registered elevated TunLink Scheduled Task '$taskName' (SYSTEM / RunLevel Highest)."
