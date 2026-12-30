# Install official ggml-org/llama.cpp `llama-server.exe` into %USERPROFILE%\.tunlink\bin\
# Auto-selects CUDA (NVIDIA), Vulkan, or CPU release asset.
param([string]$Tag = "")
$ErrorActionPreference = "Stop"

$BinDir = if ($env:TUNLINK_BIN_DIR) { $env:TUNLINK_BIN_DIR } else { Join-Path $env:USERPROFILE ".tunlink\bin" }
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$HasCuda = $null -ne (Get-Command nvidia-smi -ErrorAction SilentlyContinue)
$Patterns = if ($HasCuda) { @("bin-win-cuda", "bin-win-vulkan", "bin-win-cpu-x64") } else { @("bin-win-vulkan", "bin-win-cpu-x64") }

$ApiUrl = if ($Tag) {
  "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/$Tag"
} else {
  "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest"
}

Write-Host "[TunLink Built-In] Checking official llama.cpp release..."
$Release = Invoke-RestMethod -Uri $ApiUrl -Headers @{ "User-Agent" = "TunLink-Installer" }

$Asset = $null
foreach ($Pat in $Patterns) {
  $Asset = $Release.assets | Where-Object { $_.name -like "*$Pat*.zip" } | Select-Object -First 1
  if ($Asset) { break }
}
if (-not $Asset) { throw "No matching Windows llama-server archive found in release $($Release.tag_name)." }

$TmpDir = Join-Path $env:TEMP ("tunlink-llama-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
try {
  $ZipPath = Join-Path $TmpDir "llama.zip"
  Write-Host "[TunLink Built-In] Downloading $($Asset.name)..."
  Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $ZipPath
  Expand-Archive -Path $ZipPath -DestinationPath $TmpDir -Force
  $ServerExe = Get-ChildItem -Path $TmpDir -Recurse -Filter "llama-server.exe" | Select-Object -First 1
  if (-not $ServerExe) { throw "llama-server.exe not found in archive." }
  Copy-Item -Path (Join-Path $ServerExe.DirectoryName "*") -Destination $BinDir -Force
  $Installed = Join-Path $BinDir "llama-server.exe"
  Write-Host "[TunLink Built-In] Installed to $Installed"
  & $Installed --version | Select-Object -First 3
} finally {
  Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
