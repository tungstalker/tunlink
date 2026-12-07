$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent (Split-Path -Parent $scriptDir)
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
$iconIco = Join-Path $repoRoot 'desktop\src-tauri\icons\icon.ico'
$desktopExe = Join-Path $repoRoot 'desktop\dist\TunLink-Desktop.exe'
$webviewDll = Join-Path $repoRoot 'desktop\dist\WebView2Loader.dll'

if (-not (Test-Path $iconIco)) { throw "Không thấy icon.ico tại $iconIco" }
if (-not (Test-Path $desktopExe)) { throw "Không thấy TunLink-Desktop.exe tại $desktopExe (hãy build Desktop trước)" }
if (-not (Test-Path $webviewDll)) { throw "Không thấy WebView2Loader.dll tại $webviewDll" }

$launcherExe = Join-Path $distDir 'TunLink.exe'
$uninstallExe = Join-Path $distDir 'TunLink-Uninstall.exe'
$setupExe = Join-Path $distDir 'TunLink-Setup.exe'

$tmpGzDir = Join-Path $env:TEMP ('tunlink-setup-gz-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmpGzDir | Out-Null
$desktopGz = Join-Path $tmpGzDir 'TunLink-Desktop.exe.gz'
$webviewGz = Join-Path $tmpGzDir 'WebView2Loader.dll.gz'

function Compress-GzipFile([string]$src, [string]$dst) {
  $inFs = [System.IO.File]::OpenRead($src)
  $outFs = [System.IO.File]::Create($dst)
  $gz = New-Object System.IO.Compression.GZipStream($outFs, [System.IO.Compression.CompressionLevel]::Optimal)
  $inFs.CopyTo($gz)
  $gz.Dispose()
  $outFs.Dispose()
  $inFs.Dispose()
}

try {
  Compress-GzipFile $desktopExe $desktopGz
  Compress-GzipFile $webviewDll $webviewGz

  Write-Host '[1/3] Compiling TunLink.exe (System Tray Launcher)...'
  & $csc /nologo /target:winexe /platform:anycpu /optimize+ `
    "/win32icon:$iconIco" `
    /out:$launcherExe `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
    (Join-Path $scriptDir 'TunLinkLauncher.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Failed to compile TunLink.exe' }

  Write-Host '[2/3] Compiling TunLink-Uninstall.exe (Native Uninstaller)...'
  & $csc /nologo /target:winexe /platform:anycpu /optimize+ `
    "/win32manifest:$manifest" `
    "/win32icon:$iconIco" `
    /out:$uninstallExe `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
    (Join-Path $scriptDir 'TunLinkUninstall.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Failed to compile TunLink-Uninstall.exe' }

  Write-Host '[3/3] Compiling TunLink-Setup.exe (Standalone Desktop App Setup Wizard)...'
  & $csc /nologo /target:winexe /platform:anycpu /optimize+ `
    "/win32manifest:$manifest" `
    "/win32icon:$iconIco" `
    /out:$setupExe `
    "/resource:$launcherExe,TunLink.exe" `
    "/resource:$uninstallExe,TunLink-Uninstall.exe" `
    "/resource:$desktopGz,TunLink-Desktop.exe.gz" `
    "/resource:$webviewGz,WebView2Loader.dll.gz" `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
    (Join-Path $scriptDir 'TunLinkSetup.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Failed to compile TunLink-Setup.exe' }
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmpGzDir
}

$built = Get-Item $launcherExe, $uninstallExe, $setupExe
$built | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
foreach ($f in $built) {
  if ($f.Length -ge 2097152) {
    throw "File $($f.Name) vượt giới hạn 2 MB của GitHub secret-guard ($($f.Length) bytes)!"
  }
}
Write-Host 'Windows native .exe installers built successfully!'
