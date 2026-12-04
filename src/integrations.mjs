import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let cachedRustDeskBin = { at: 0, bin: undefined };
let cachedRustDeskStatus = { at: 0, data: null };
let cachedTailscaleBin = { at: 0, bin: undefined };
let cachedTailscaleStatus = { at: 0, data: null };

function linuxGuiEnv() {
  const env = { ...process.env };
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  if (fs.existsSync(runtimeDir)) {
    env.XDG_RUNTIME_DIR = runtimeDir;
    if (!env.WAYLAND_DISPLAY) {
      try {
        const wl = fs.readdirSync(runtimeDir).find((f) => /^wayland-\d+$/.test(f));
        if (wl) env.WAYLAND_DISPLAY = wl;
      } catch {}
    }
    if (!env.XAUTHORITY) {
      const candidates = [
        path.join(os.homedir(), '.Xauthority'),
        path.join(runtimeDir, 'gdm', 'Xauthority')
      ];
      try {
        for (const f of fs.readdirSync(runtimeDir)) {
          if (f.startsWith('.mutter-Xwaylandauth')) candidates.unshift(path.join(runtimeDir, f));
        }
      } catch {}
      const found = candidates.find((p) => fs.existsSync(p));
      if (found) env.XAUTHORITY = found;
    }
  }
  if (!env.DISPLAY) env.DISPLAY = ':0';
  return env;
}

// =========================================================
// 1. RustDesk Integration (Windows / Ubuntu / macOS)
// =========================================================
function getRustDeskConfigPaths() {
  const paths = [];
  if (process.platform === 'win32') {
    if (process.env.APPDATA) paths.push(path.join(process.env.APPDATA, 'RustDesk', 'config', 'RustDesk.toml'));
    if (process.env.LOCALAPPDATA) paths.push(path.join(process.env.LOCALAPPDATA, 'RustDesk', 'config', 'RustDesk.toml'));
    paths.push('C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Roaming\\RustDesk\\config\\RustDesk.toml');
    paths.push('C:\\ProgramData\\RustDesk\\config\\RustDesk.toml');
  } else if (process.platform === 'darwin') {
    paths.push(path.join(os.homedir(), 'Library', 'Preferences', 'com.carriez.RustDesk', 'RustDesk.toml'));
  } else {
    paths.push(
      path.join(os.homedir(), '.config', 'rustdesk', 'RustDesk.toml'),
      '/root/.config/rustdesk/RustDesk.toml'
    );
  }
  return paths;
}

function inspectRustDeskToml() {
  let id = '';
  let hasPermanentPassword = false;
  let configPath = '';
  for (const fp of getRustDeskConfigPaths()) {
    try {
      if (!fs.existsSync(fp)) continue;
      const raw = fs.readFileSync(fp, 'utf8');
      if (!configPath) configPath = fp;
      const idMatch = raw.match(/^\s*id\s*=\s*['"]([0-9a-zA-Z_-]{6,20})['"]/m);
      if (idMatch && !id) id = idMatch[1].trim();
      const pwMatch = raw.match(/^\s*password\s*=\s*['"]([^'"]+)['"]/m);
      if (pwMatch && pwMatch[1].trim().length > 0) hasPermanentPassword = true;
    } catch {}
  }
  return { id, hasPermanentPassword, configPath };
}

export async function findRustDeskBinary(force = false) {
  const now = Date.now();
  // Never cache a missing binary forever! Re-scan after 10s so manual/auto installs are detected immediately.
  if (!force && cachedRustDeskBin.bin !== undefined) {
    if (cachedRustDeskBin.bin && (cachedRustDeskBin.bin === 'rustdesk' || fs.existsSync(cachedRustDeskBin.bin))) {
      return cachedRustDeskBin.bin;
    }
    if (!cachedRustDeskBin.bin && now - cachedRustDeskBin.at < 10000) {
      return null;
    }
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const progFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    candidates.push(
      path.join(progFiles, 'RustDesk', 'rustdesk.exe'),
      path.join(progFiles86, 'RustDesk', 'rustdesk.exe'),
      path.join(localApp, 'RustDesk', 'rustdesk.exe'),
      path.join(localApp, 'Programs', 'RustDesk', 'rustdesk.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/RustDesk.app/Contents/MacOS/RustDesk');
  } else {
    candidates.push('/usr/bin/rustdesk', '/usr/local/bin/rustdesk');
  }

  // Fast check explicit paths on disk first (avoids slow GUI --version spawn on Windows!)
  for (const bin of candidates) {
    try {
      if (fs.existsSync(bin) && fs.statSync(bin).isFile()) {
        cachedRustDeskBin = { at: now, bin };
        return bin;
      }
    } catch {}
  }

  // Fallback: check if rustdesk is on PATH
  try {
    await execFileAsync('rustdesk', ['--version'], { timeout: 3000, windowsHide: true });
    cachedRustDeskBin = { at: now, bin: 'rustdesk' };
    return 'rustdesk';
  } catch {}

  // Fallback on Windows: inspect running rustdesk.exe process path or Uninstall registry
  if (process.platform === 'win32') {
    try {
      const psCmd = [
        '$p = Get-Process rustdesk -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path;',
        'if (-not $p) {',
        '  $regs = @("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*");',
        '  $app = Get-ItemProperty $regs -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like "*RustDesk*" } | Select-Object -First 1;',
        '  if ($app) {',
        '    if ($app.InstallLocation -and (Test-Path (Join-Path $app.InstallLocation "rustdesk.exe"))) { $p = Join-Path $app.InstallLocation "rustdesk.exe" }',
        '    elseif ($app.DisplayIcon -and (Test-Path ($app.DisplayIcon -replace ",.*$","" -replace \'"\',""))) { $p = ($app.DisplayIcon -replace ",.*$","" -replace \'"\',"") }',
        '  }',
        '}',
        'if ($p) { Write-Output $p }'
      ].join(' ');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', psCmd],
        { timeout: 4500, windowsHide: true }
      );
      const procPath = (stdout || '').trim();
      if (procPath && fs.existsSync(procPath)) {
        cachedRustDeskBin = { at: now, bin: procPath };
        return procPath;
      }
    } catch {}
  }

  cachedRustDeskBin = { at: now, bin: null };
  return null;
}

export async function detectRustDesk(config, force = false) {
  const now = Date.now();
  // Shorten cache TTL when not installed or ID missing so new installs show up right away!
  const ttlMs = cachedRustDeskStatus.data?.installed && cachedRustDeskStatus.data?.id ? 20000 : 5000;
  if (!force && cachedRustDeskStatus.data && now - cachedRustDeskStatus.at < ttlMs) {
    return {
      ...cachedRustDeskStatus.data,
      id: config?.rustdesk?.id || cachedRustDeskStatus.data.id || '',
      hasPassword: Boolean(config?.rustdesk?.password)
    };
  }

  const bin = await findRustDeskBinary(force);
  const tomlInfo = inspectRustDeskToml();
  let detectedId = String(config?.rustdesk?.id || '').trim();

  if (bin && !detectedId) {
    try {
      const { stdout } = await execFileAsync(bin, ['--get-id'], { timeout: 6000, windowsHide: true });
      const lines = String(stdout || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (/^[0-9a-zA-Z_-]{6,20}$/.test(lines[i])) {
          detectedId = lines[i];
          break;
        }
      }
    } catch {
      // rustdesk service may still be starting; fall back to toml
    }
  }
  if (!detectedId && tomlInfo.id) {
    detectedId = tomlInfo.id;
  }

  const data = {
    installed: Boolean(bin),
    binPath: bin || null,
    id: detectedId,
    hasPassword: Boolean(config?.rustdesk?.password),
    rustdeskHasPermanentPassword: Boolean(tomlInfo.hasPermanentPassword),
    passwordHint: config?.rustdesk?.password
      ? 'Đã lưu mật khẩu tự đăng nhập trong TunLink.'
      : 'RustDesk mã hóa mật khẩu 1 chiều nên không đọc ngược được — hãy bấm "⚡ Tự tạo & Cấp Pass" hoặc nhập mật khẩu cố định rồi Lưu.',
    installCmd:
      process.platform === 'win32'
        ? 'Tự tải từ GitHub Releases hoặc: winget install -e --id RustDesk.RustDesk'
        : process.platform === 'darwin'
        ? 'brew install --cask rustdesk'
        : 'Tải .deb mới nhất từ https://github.com/rustdesk/rustdesk/releases',
    downloadUrl: 'https://github.com/rustdesk/rustdesk/releases/latest'
  };
  cachedRustDeskStatus = { at: now, data };
  return data;
}

export async function applyLocalRustDeskPassword(password) {
  const cleanPass = String(password || '').trim();
  if (cleanPass.length < 6) {
    return { ok: false, appliedToRustDesk: false, error: 'Mật khẩu cố định RustDesk phải có ít nhất 6 ký tự.' };
  }
  const bin = await findRustDeskBinary(true);
  if (!bin) {
    return { ok: false, appliedToRustDesk: false, error: 'Chưa cài RustDesk trên máy này.' };
  }

  // First try direct CLI: `rustdesk --password <pw>`
  try {
    await execFileAsync(bin, ['--password', cleanPass], { timeout: 8000, windowsHide: true });
    // Verify if RustDesk.toml now has a permanent password hash (or if Windows UAC is needed)
    const tomlAfter = inspectRustDeskToml();
    if (tomlAfter.hasPermanentPassword || process.platform !== 'win32') {
      cachedRustDeskStatus = { at: 0, data: null };
      return {
        ok: true,
        appliedToRustDesk: true,
        message: 'Đã cấp mật khẩu cố định trực tiếp vào RustDesk và lưu vào TunLink!'
      };
    }
  } catch {}

  // On Windows, RustDesk installed as LocalService often requires UAC Admin to run `--password`
  if (process.platform === 'win32') {
    try {
      const escapedBin = bin.replace(/'/g, "''");
      const escapedPw = cleanPass.replace(/'/g, "''");
      const psCmd = `Start-Process -FilePath '${escapedBin}' -ArgumentList '--password','${escapedPw}' -Verb RunAs -WindowStyle Hidden -Wait`;
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psCmd], { timeout: 25000, windowsHide: true });
      cachedRustDeskStatus = { at: 0, data: null };
      return {
        ok: true,
        appliedToRustDesk: true,
        elevated: true,
        message: 'Đã cấp mật khẩu cố định vào RustDesk (Admin) và lưu vào TunLink!'
      };
    } catch {
      return {
        ok: true,
        appliedToRustDesk: false,
        message: 'Đã lưu mật khẩu trong TunLink (lưu ý: bạn chưa bấm Yes ở UAC hoặc hãy đặt cùng mật khẩu này trong RustDesk → Cài đặt → Bảo mật → Mật khẩu cố định).'
      };
    }
  }

  return {
    ok: true,
    appliedToRustDesk: false,
    message: 'Đã lưu mật khẩu trong TunLink. Nếu máy đích yêu cầu quyền root để đổi pass RustDesk, hãy chạy: sudo rustdesk --password "<pass>"'
  };
}

export async function launchRustDeskConnect({ targetId = '', directHost = '', password = '' }) {
  const bin = await findRustDeskBinary(true);
  if (!bin) {
    throw new Error(
      process.platform === 'win32'
        ? 'Máy này chưa cài RustDesk. Bấm nút "⬇️ Cài" để TunLink tự tải từ GitHub và cài đặt!'
        : process.platform === 'darwin'
        ? 'Máy Mac này chưa cài RustDesk. Chạy: brew install --cask rustdesk'
        : 'Máy Ubuntu này chưa cài RustDesk. Tải từ https://github.com/rustdesk/rustdesk/releases/latest'
    );
  }
  const target = String(targetId || directHost || '').trim();
  if (!target) {
    throw new Error('Máy đích chưa có RustDesk ID hoặc IP để kết nối.');
  }

  const args = ['--connect', target];
  if (password && String(password).trim()) {
    args.push('--password', String(password).trim());
  }

  const env = process.platform === 'linux' ? linuxGuiEnv() : process.env;
  spawn(bin, args, { detached: true, stdio: 'ignore', env }).unref();
  return { ok: true, target, usedPassword: Boolean(password) };
}

export async function fetchLatestRustDeskAsset(targetPlatform = process.platform) {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';

  // Primary: GitHub Releases API
  try {
    const res = await fetch('https://api.github.com/repos/rustdesk/rustdesk/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-Installer' },
      signal: AbortSignal.timeout(12000)
    });
    if (res.ok) {
      const rel = await res.json();
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      let asset = null;
      if (targetPlatform === 'win32') {
        asset =
          assets.find((a) => new RegExp(`rustdesk-.*-${arch}\\.exe$`, 'i').test(a.name)) ||
          assets.find((a) => /rustdesk-.*x86_64.*\.exe$/i.test(a.name)) ||
          assets.find((a) => /\.exe$/i.test(a.name) && !/portable/i.test(a.name));
      } else if (targetPlatform === 'darwin') {
        asset =
          assets.find((a) => new RegExp(`rustdesk-.*-${arch}\\.dmg$`, 'i').test(a.name)) ||
          assets.find((a) => /\.dmg$/i.test(a.name));
      } else {
        asset =
          assets.find((a) => new RegExp(`rustdesk-.*-${arch}\\.deb$`, 'i').test(a.name)) ||
          assets.find((a) => /x86_64\.deb$/i.test(a.name));
      }
      if (asset?.browser_download_url) {
        return { tag: rel.tag_name || 'latest', name: asset.name, url: asset.browser_download_url };
      }
    }
  } catch {}

  // Fallback: Resolve tag via HTML redirect (avoids GitHub REST API 60/hr rate limit!)
  const redirRes = await fetch('https://github.com/rustdesk/rustdesk/releases/latest', {
    redirect: 'follow',
    headers: { 'User-Agent': 'TunLink-Installer' },
    signal: AbortSignal.timeout(12000)
  });
  const tagMatch = String(redirRes.url || '').match(/\/releases\/tag\/([^/?#]+)/i);
  const tag = tagMatch?.[1]?.trim();
  if (!tag) {
    throw new Error(`Không lấy được phiên bản RustDesk mới nhất từ GitHub (HTTP ${redirRes.status}).`);
  }
  const cleanVer = tag.replace(/^v/i, '');
  const ext = targetPlatform === 'win32' ? 'exe' : targetPlatform === 'darwin' ? 'dmg' : 'deb';
  const fileName = `rustdesk-${cleanVer}-${arch}.${ext}`;
  return {
    tag,
    name: fileName,
    url: `https://github.com/rustdesk/rustdesk/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`
  };
}

export async function installRustDeskOnThisMachine() {
  const existingBin = await findRustDeskBinary(true);
  if (existingBin) {
    cachedRustDeskStatus = { at: 0, data: null };
    return {
      ok: true,
      alreadyInstalled: true,
      binPath: existingBin,
      message: `RustDesk đã được cài sẵn tại ${existingBin}! TunLink đã quét lại tự động.`
    };
  }

  if (process.platform === 'win32') {
    const errors = [];
    let installerPath = '';
    try {
      // 1. Download official RustDesk .exe installer from GitHub Releases
      const asset = await fetchLatestRustDeskAsset('win32');
      const dlDir = path.join(os.tmpdir(), 'tunlink-installers');
      fs.mkdirSync(dlDir, { recursive: true });
      installerPath = path.join(dlDir, asset.name.replace(/[^a-zA-Z0-9._-]/g, ''));

      const dlRes = await fetch(asset.url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'TunLink-Installer' },
        signal: AbortSignal.timeout(120000)
      });
      if (!dlRes.ok) throw new Error(`Tải RustDesk thất bại (HTTP ${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (buf.length < 5 * 1024 * 1024) {
        throw new Error(`File tải về không hợp lệ (${(buf.length / 1024).toFixed(0)} KB).`);
      }
      fs.writeFileSync(installerPath, buf);

      // 2. Run official silent install and AWAIT completion
      const escaped = installerPath.replace(/'/g, "''");
      const psScript = [
        '$ErrorActionPreference = "Stop";',
        '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);',
        `if ($isAdmin) { $p = Start-Process -FilePath '${escaped}' -ArgumentList '--silent-install' -Wait -PassThru -WindowStyle Hidden }`,
        `else { $p = Start-Process -FilePath '${escaped}' -ArgumentList '--silent-install' -Verb RunAs -Wait -PassThru -WindowStyle Hidden };`,
        'if ($p -and $p.ExitCode -ne 0) { throw ("Bộ cài RustDesk trả về mã lỗi " + $p.ExitCode) }'
      ].join(' ');

      try {
        await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
          timeout: 180000,
          windowsHide: true
        });
      } catch (psErr) {
        const msg = String(psErr.stderr || psErr.message || '');
        if (/canceled by the user|The operation was canceled/i.test(msg)) {
          errors.push('Người dùng đã hủy hộp thoại cấp quyền Administrator (UAC)');
        } else {
          errors.push(msg.trim().slice(0, 260) || 'Lỗi chạy bộ cài --silent-install');
        }
      }

      // Poll up to 12s because RustDesk --silent-install finalizes service/files asynchronously
      let installedBin = null;
      for (let i = 0; i < 24; i++) {
        installedBin = await findRustDeskBinary(true);
        if (installedBin) break;
        await new Promise((r) => setTimeout(r, 500));
      }

      // 3. Fallback via winget if GitHub --silent-install failed
      if (!installedBin) {
        try {
          const wingetPs = [
            'if (Get-Command winget -ErrorAction SilentlyContinue) {',
            '  winget install -e --id RustDesk.RustDesk --source winget --accept-package-agreements --accept-source-agreements --silent --disable-interactivity | Out-Null;',
            '  exit $LASTEXITCODE',
            '} else { exit 127 }'
          ].join(' ');
          await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', wingetPs], {
            timeout: 180000,
            windowsHide: true
          });
          installedBin = await findRustDeskBinary(true);
        } catch (wErr) {
          errors.push(`winget fallback: ${(wErr.stderr || wErr.message || '').trim().slice(0, 180)}`);
        }
      }

      if (installedBin) {
        cachedRustDeskBin = { at: 0, bin: undefined };
        cachedRustDeskStatus = { at: 0, data: null };
        return {
          ok: true,
          version: asset.tag,
          binPath: installedBin,
          message: `Đã tải và cài xong RustDesk ${asset.tag} tại ${installedBin}! Bấm "🔄 Quét ID" nếu chưa thấy ID hiện lên.`
        };
      }

      throw new Error(errors.filter(Boolean).join(' | ') || 'Không tìm thấy rustdesk.exe sau khi chạy bộ cài.');
    } catch (err) {
      return {
        ok: false,
        error: `Cài RustDesk trên Windows thất bại: ${err.message}. Thử chạy TunLink với quyền Administrator hoặc tải thủ công tại https://github.com/rustdesk/rustdesk/releases/latest`
      };
    } finally {
      if (installerPath) {
        try { if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath); } catch {}
      }
    }
  }

  if (process.platform === 'darwin') {
    return { ok: false, error: 'Trên macOS hãy chạy trong Terminal: brew install --cask rustdesk (hoặc tải tại https://github.com/rustdesk/rustdesk/releases/latest)' };
  }
  return { ok: false, error: 'Trên Ubuntu hãy tải bản .deb mới nhất tại https://github.com/rustdesk/rustdesk/releases/latest rồi chạy: sudo apt install -y ./rustdesk-*.deb' };
}

// =========================================================
// 2. Tailscale VPN Mesh Integration (Windows / Ubuntu / macOS)
// =========================================================
export async function findTailscaleBinary(force = false) {
  const now = Date.now();
  if (!force && cachedTailscaleBin.bin !== undefined) {
    if (cachedTailscaleBin.bin && (cachedTailscaleBin.bin === 'tailscale' || fs.existsSync(cachedTailscaleBin.bin))) {
      return cachedTailscaleBin.bin;
    }
    if (!cachedTailscaleBin.bin && now - cachedTailscaleBin.at < 15000) {
      return null;
    }
  }
  const candidates = ['tailscale'];
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Tailscale\\tailscale.exe',
      'C:\\Program Files (x86)\\Tailscale\\tailscale.exe'
    );
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale');
  } else {
    candidates.push('/usr/bin/tailscale', '/usr/local/bin/tailscale');
  }

  for (const bin of candidates) {
    if (bin !== 'tailscale' && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['version'], { timeout: 3000, windowsHide: true });
      cachedTailscaleBin = { at: now, bin };
      return bin;
    } catch {}
  }
  cachedTailscaleBin = { at: now, bin: null };
  return null;
}

export async function detectTailscale(force = false) {
  const now = Date.now();
  if (!force && cachedTailscaleStatus.data && now - cachedTailscaleStatus.at < 10000) {
    return cachedTailscaleStatus.data;
  }

  const bin = await findTailscaleBinary(force);
  const installCmd =
    process.platform === 'win32'
      ? 'winget install -e --id Tailscale.Tailscale'
      : process.platform === 'darwin'
      ? 'brew install --cask tailscale'
      : 'curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up';

  if (!bin) {
    const data = {
      installed: false,
      running: false,
      backendState: 'NotInstalled',
      selfIp: '',
      dnsName: '',
      peers: [],
      installCmd,
      downloadUrl: 'https://tailscale.com/download'
    };
    cachedTailscaleStatus = { at: now, data };
    return data;
  }

  try {
    const { stdout } = await execFileAsync(bin, ['status', '--json'], { timeout: 4000, windowsHide: true });
    const st = JSON.parse(stdout || '{}');
    const backendState = st.BackendState || 'Unknown';
    const selfIps = st.Self?.TailscaleIPs || [];
    const ipv4 = selfIps.find((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) || '';
    const dnsName = String(st.Self?.DNSName || '').replace(/\.$/, '');
    const peers = Object.values(st.Peer || {}).map((p) => {
      const pIp = (p.TailscaleIPs || []).find((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) || '';
      return {
        name: p.HostName || String(p.DNSName || '').split('.')[0] || pIp,
        ip: pIp,
        dnsName: String(p.DNSName || '').replace(/\.$/, ''),
        os: p.OS || 'unknown',
        online: Boolean(p.Online)
      };
    }).filter((p) => p.ip);

    const data = {
      installed: true,
      running: backendState === 'Running' && Boolean(ipv4),
      backendState,
      selfIp: ipv4,
      dnsName,
      authUrl: st.AuthURL || '',
      peers,
      installCmd,
      downloadUrl: 'https://tailscale.com/download'
    };
    cachedTailscaleStatus = { at: now, data };
    return data;
  } catch (err) {
    const data = {
      installed: true,
      running: false,
      backendState: 'Stopped',
      selfIp: '',
      dnsName: '',
      peers: [],
      lastError: (err.stderr || err.message || '').slice(0, 200),
      installCmd,
      downloadUrl: 'https://tailscale.com/download'
    };
    cachedTailscaleStatus = { at: now, data };
    return data;
  }
}

export async function controlTailscale(action) {
  const act = String(action || '').toLowerCase();
  if (act === 'install') {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', 'cmd', '/k', 'winget install -e --id Tailscale.Tailscale --accept-package-agreements --accept-source-agreements'], {
        detached: true,
        stdio: 'ignore'
      }).unref();
      return { ok: true, message: 'Đã mở cửa sổ cài Tailscale (winget). Cài và đăng nhập xong TunLink sẽ tự nhận IP 100.x!' };
    }
    return { ok: false, error: 'Chạy trong Terminal trên máy này: curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up' };
  }

  const bin = await findTailscaleBinary(true);
  if (!bin) throw new Error('Máy này chưa cài Tailscale.');

  if (act === 'down') {
    await execFileAsync(bin, ['down'], { timeout: 8000, windowsHide: true });
    return { ok: true, status: await detectTailscale(true), message: 'Đã ngắt kết nối Tailscale.' };
  }
  if (act === 'up') {
    try {
      await execFileAsync(bin, ['up'], { timeout: 10000, windowsHide: true });
    } catch (err) {
      const combined = `${err.stdout || ''}\n${err.stderr || ''}`;
      const m = combined.match(/https:\/\/login\.tailscale\.com\/\S+/i);
      if (m) {
        return { ok: true, authUrl: m[0], status: await detectTailscale(true), message: `Cần đăng nhập Tailscale tại: ${m[0]}` };
      }
      throw new Error(combined.trim().slice(0, 240) || 'Không bật được Tailscale (có thể cần quyền sudo trên Linux).');
    }
    return { ok: true, status: await detectTailscale(true), message: 'Đã bật Tailscale VPN!' };
  }
  return { ok: true, status: await detectTailscale(true) };
}

// =========================================================
// 3. Cross-Platform RDP / Screen Sharing Credentials & Auto-Login
// =========================================================
export async function applyLocalRdpCredentials({ username, password, port = 3389 }) {
  const user = String(username || '').trim();
  const pass = String(password || '');
  const rdpPort = Number(port) || (process.platform === 'darwin' ? 5900 : 3389);

  if (process.platform === 'linux') {
    // Ubuntu GNOME Remote Desktop (grdctl)
    try {
      await execFileAsync('grdctl', ['status'], { timeout: 3000 });
      if (user && pass) {
        await execFileAsync('grdctl', ['rdp', 'set-credentials', user, pass], { timeout: 4000 });
      }
      await execFileAsync('grdctl', ['rdp', 'disable-view-only'], { timeout: 4000 }).catch(() => {});
      await execFileAsync('grdctl', ['rdp', 'enable'], { timeout: 4000 }).catch(() => {});
      return {
        ok: true,
        appliedToOs: true,
        username: user,
        port: rdpPort,
        message: `Đã cấp tài khoản "${user}" và bật GNOME Remote Desktop (RDP cổng ${rdpPort}) trên Ubuntu!`
      };
    } catch (err) {
      return {
        ok: true,
        appliedToOs: false,
        username: user,
        port: rdpPort,
        message: `Đã lưu tài khoản đăng nhập RDP trong TunLink (lưu ý: không gọi được grdctl: ${err.message}).`
      };
    }
  }

  if (process.platform === 'darwin') {
    return {
      ok: true,
      appliedToOs: false,
      username: user || os.userInfo().username,
      port: rdpPort,
      message: 'Đã lưu tài khoản Screen Sharing / VNC cho máy Mac! (Bật System Settings → General → Sharing → Screen Sharing để nhận kết nối.)'
    };
  }

  return {
    ok: true,
    appliedToOs: false,
    username: user || os.userInfo().username,
    port: rdpPort,
    message: 'Đã lưu tài khoản Windows RDP trong TunLink để các máy đã liên kết tự điền khi kết nối! (Đảm bảo đã bật Remote Desktop trong Windows Settings.)'
  };
}

export async function launchRdpWithCredentials({
  host,
  port = 3389,
  username = '',
  password = '',
  targetPlatform = ''
}) {
  const cleanHost = String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
  const cleanPort = Number(port) || (targetPlatform === 'darwin' ? 5900 : 3389);
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  if (!cleanHost) throw new Error('Thiếu địa chỉ IP hoặc Tailscale IP của máy đích.');

  // Windows Client
  if (process.platform === 'win32') {
    if (targetPlatform === 'darwin' && cleanPort === 5900) {
      const vncUrl = cleanUser
        ? `vnc://${encodeURIComponent(cleanUser)}@${cleanHost}:${cleanPort}`
        : `vnc://${cleanHost}:${cleanPort}`;
      spawn('cmd.exe', ['/c', 'start', '', vncUrl], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, client: 'vnc', target: `${cleanHost}:${cleanPort}` };
    }

    // Store credential in Windows Credential Manager for seamless auto-login via mstsc.exe
    if (cleanUser && cleanPass) {
      await execFileAsync(
        'cmdkey.exe',
        [`/generic:TERMSRV/${cleanHost}`, `/user:${cleanUser}`, `/pass:${cleanPass}`],
        { timeout: 4000, windowsHide: true }
      ).catch(() => {});
    }

    const rdpPath = path.join(os.tmpdir(), `tunlink-${crypto.randomBytes(4).toString('hex')}.rdp`);
    const lines = [
      `full address:s:${cleanHost}:${cleanPort}`,
      'screen mode id:i:2',
      'smart sizing:i:1',
      'dynamic resolution:i:1',
      'redirectclipboard:i:1',
      'authentication level:i:2',
      'enablecredsspsupport:i:1',
      'negotiate security layer:i:1',
      cleanUser ? `username:s:${cleanUser}` : '',
      cleanUser && cleanPass ? 'prompt for credentials:i:0' : 'prompt for credentials:i:1'
    ].filter(Boolean);

    fs.writeFileSync(rdpPath, lines.join('\r\n') + '\r\n', 'utf8');
    spawn('mstsc.exe', [rdpPath], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => { try { fs.unlinkSync(rdpPath); } catch {} }, 60000);

    return {
      ok: true,
      client: 'mstsc.exe',
      target: `${cleanHost}:${cleanPort}`,
      autoLogin: Boolean(cleanUser && cleanPass)
    };
  }

  // macOS Client
  if (process.platform === 'darwin') {
    if (targetPlatform === 'darwin' || cleanPort === 5900) {
      const auth = cleanUser
        ? `${encodeURIComponent(cleanUser)}${cleanPass ? ':' + encodeURIComponent(cleanPass) : ''}@`
        : '';
      spawn('open', [`vnc://${auth}${cleanHost}:${cleanPort}`], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, client: 'macOS Screen Sharing', target: `${cleanHost}:${cleanPort}` };
    }
    const rdpPath = path.join(os.tmpdir(), `tunlink-${crypto.randomBytes(4).toString('hex')}.rdp`);
    const lines = [
      `full address:s:${cleanHost}:${cleanPort}`,
      cleanUser ? `username:s:${cleanUser}` : '',
      'redirectclipboard:i:1'
    ].filter(Boolean);
    fs.writeFileSync(rdpPath, lines.join('\n') + '\n', 'utf8');
    spawn('open', [rdpPath], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => { try { fs.unlinkSync(rdpPath); } catch {} }, 60000);
    return { ok: true, client: 'macOS RDP', target: `${cleanHost}:${cleanPort}` };
  }

  // Linux / Ubuntu Client
  const env = linuxGuiEnv();
  // Prefer xfreerdp if installed (supports direct auto-login /u /p!)
  try {
    await execFileAsync('which', ['xfreerdp'], { timeout: 2000 });
    const args = [`/v:${cleanHost}:${cleanPort}`, '/cert:ignore', '/dynamic-resolution', '+clipboard'];
    if (cleanUser) args.push(`/u:${cleanUser}`);
    if (cleanPass) args.push(`/p:${cleanPass}`);
    spawn('xfreerdp', args, { detached: true, stdio: 'ignore', env }).unref();
    return { ok: true, client: 'xfreerdp', target: `${cleanHost}:${cleanPort}`, autoLogin: Boolean(cleanUser && cleanPass) };
  } catch {}

  // Fallback to Remmina (pre-installed on Ubuntu!)
  try {
    await execFileAsync('which', ['remmina'], { timeout: 2000 });
    const remPath = path.join(os.tmpdir(), `tunlink-${crypto.randomBytes(4).toString('hex')}.remmina`);
    const proto = targetPlatform === 'darwin' && cleanPort === 5900 ? 'VNC' : 'RDP';
    const remContent = [
      '[remmina]',
      `name=TunLink ${cleanHost}`,
      `protocol=${proto}`,
      `server=${cleanHost}:${cleanPort}`,
      cleanUser ? `username=${cleanUser}` : '',
      'cert_ignore=1',
      'resolution_mode=2',
      'disableclipboard=0'
    ].filter(Boolean).join('\n') + '\n';
    fs.writeFileSync(remPath, remContent, 'utf8');
    spawn('remmina', ['-c', remPath], { detached: true, stdio: 'ignore', env }).unref();
    setTimeout(() => { try { fs.unlinkSync(remPath); } catch {} }, 60000);
    return { ok: true, client: 'remmina', target: `${cleanHost}:${cleanPort}` };
  } catch {}

  throw new Error('Ubuntu chưa cài Remmina hoặc FreeRDP. Cài nhanh: sudo apt install -y freerdp2-x11 remmina');
}
