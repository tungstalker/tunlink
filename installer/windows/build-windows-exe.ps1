$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$distDir = Join-Path $scriptDir 'dist'
New-Item -ItemType Directory -Path $distDir -Force | Out-Null

$cscCandidates = @(
  'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
  'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
  throw 'Không tìm thấy .NET Framework csc.exe để biên dịch bộ cài Windows .exe.'
}

$manifest = Join-Path $scriptDir 'app.manifest'
$launcherExe = Join-Path $distDir 'TunLink.exe'
$uninstallExe = Join-Path $distDir 'TunLink-Uninstall.exe'
$setupExe = Join-Path $distDir 'TunLink-Setup.exe'

Write-Host '[1/3] Compiling TunLink.exe (System Tray Launcher)...'
& $csc /nologo /target:winexe /platform:anycpu /optimize+ `
  /out:$launcherExe `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
  (Join-Path $scriptDir 'TunLinkLauncher.cs')
if ($LASTEXITCODE -ne 0) { throw 'Failed to compile TunLink.exe' }

Write-Host '[2/3] Compiling TunLink-Uninstall.exe (Native Uninstaller)...'
& $csc /nologo /target:winexe /platform:anycpu /optimize+ `
  "/win32manifest:$manifest" `
  /out:$uninstallExe `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
  (Join-Path $scriptDir 'TunLinkUninstall.cs')
if ($LASTEXITCODE -ne 0) { throw 'Failed to compile TunLink-Uninstall.exe' }

Write-Host '[3/3] Compiling TunLink-Setup.exe (Standalone All-in-One Setup Wizard)...'
& $csc /nologo /target:winexe /platform:anycpu /optimize+ `
  "/win32manifest:$manifest" `
  /out:$setupExe `
  "/resource:$launcherExe,TunLink.exe" `
  "/resource:$uninstallExe,TunLink-Uninstall.exe" `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
  (Join-Path $scriptDir 'TunLinkSetup.cs')
if ($LASTEXITCODE -ne 0) { throw 'Failed to compile TunLink-Setup.exe' }

Get-Item $launcherExe, $uninstallExe, $setupExe | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
Write-Host 'Windows native .exe installers built successfully!'
