param(
  [Parameter(Mandatory = $true)]
  [string]$Domain,
  [string]$TunnelName = 'tunlink-hub',
  [int]$Port = 48788
)

$ErrorActionPreference = 'Continue'
$PSNativeCommandUseErrorActionPreference = $false
$cf = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
if (-not (Test-Path $cf)) { $cf = 'C:\Program Files\cloudflared\cloudflared.exe' }
if (-not (Test-Path $cf)) { $cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source }
if (-not $cf) { throw 'Chua cai cloudflared! Hay cai dat tu developers.cloudflare.com.' }

$cfDir = Join-Path $env:USERPROFILE '.cloudflared'
$certPath = Join-Path $cfDir 'cert.pem'
if (-not (Test-Path $cfDir)) { New-Item -ItemType Directory -Path $cfDir -Force | Out-Null }

if (-not (Test-Path $certPath)) {
  Write-Host ">>> Dang mo trang xac thuc Cloudflare (bam Authorize cho ten mien cua ban)..."
  & $cf tunnel login
  if (-not (Test-Path $certPath)) {
    throw "Chua nhan duoc $certPath sau khi dang nhap Cloudflare."
  }
}

function Get-CloudflaredTunnels {
  $lines = & $cf tunnel list --output json 2>$null
  $raw = ($lines | Where-Object { $_ -notmatch '^\s*\{"level":' }) -join "`n"
  $idx = $raw.IndexOf('[')
  if ($idx -lt 0) { return @() }
  return ($raw.Substring($idx) | ConvertFrom-Json)
}

Write-Host ">>> Da co chung chi Cloudflare ($certPath). Dang tao/kiem tra Named Tunnel '$TunnelName'..."
$listJson = Get-CloudflaredTunnels
$existing = $listJson | Where-Object { $_.name -eq $TunnelName -and (-not $_.deleted_at -or $_.deleted_at -like '0001-*') } | Select-Object -First 1

if ($existing) {
  $tunnelId = $existing.id
  Write-Host ">>> Da tim thay tunnel co san: $TunnelName ($tunnelId)"
} else {
  & $cf tunnel create $TunnelName
  if ($LASTEXITCODE -ne 0) { throw "Tao tunnel '$TunnelName' that bai (exit=$LASTEXITCODE)" }
  $listJson = Get-CloudflaredTunnels
  $existing = $listJson | Where-Object { $_.name -eq $TunnelName -and (-not $_.deleted_at -or $_.deleted_at -like '0001-*') } | Select-Object -First 1
  if (-not $existing) { throw "Khong tim thay ID tunnel '$TunnelName' sau khi tao." }
  $tunnelId = $existing.id
  Write-Host ">>> Da tao Named Tunnel: $TunnelName ($tunnelId)"
}

$credFile = Join-Path $cfDir "$tunnelId.json"
if (-not (Test-Path $credFile)) {
  throw "Khong tim thay file thong tin tunnel: $credFile"
}

Write-Host ">>> Dang tro DNS $Domain -> tunnel $TunnelName..."
& $cf tunnel route dns --overwrite-dns $TunnelName $Domain
if ($LASTEXITCODE -ne 0) { throw "Tro DNS $Domain that bai (exit=$LASTEXITCODE)" }

$cfgPath = Join-Path $cfDir 'tunlink-config.yml'
$yaml = @"
tunnel: $tunnelId
credentials-file: $credFile
ingress:
  - hostname: $Domain
    service: http://127.0.0.1:$Port
  - service: http_status:404
"@
[System.IO.File]::WriteAllText($cfgPath, ($yaml -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ">>> Da ghi cau hinh tunnel tai: $cfgPath"

Write-Host ">>> Dang kich hoat tunnel trong TunLink (http://127.0.0.1:$Port)..."
$payload = @{
  publicUrl      = "https://$Domain"
  tunnelMode     = 'config'
  cfTunnelName   = $TunnelName
  cfTunnelConfig = $cfgPath
} | ConvertTo-Json

$resp = Invoke-RestMethod -Method Post "http://127.0.0.1:$Port/api/remote/config" -ContentType 'application/json' -Body $payload
Write-Host ">>> TunLink tunnel status: $($resp.remote.status) ($($resp.remote.activePublicUrl))"

Write-Host ">>> Dang cho DNS cap nhat & kiem tra https://$Domain/api/health ..."
for ($i = 1; $i -le 15; $i++) {
  Start-Sleep -Seconds 2
  try {
    $h = Invoke-RestMethod "https://$Domain/api/health" -TimeoutSec 5
    Write-Host ">>> THANH CONG! https://$Domain dang hoat dong! (Node=$($h.nodeName) v$($h.version))"
    exit 0
  } catch {
    Write-Host "    [$i/15] Dang cho Cloudflare edge cap nhat DNS..."
  }
}
Write-Host ">>> Da cau hinh xong! Neu DNS chua kip cap nhat, hay mo https://$Domain sau 10-20 giay."
