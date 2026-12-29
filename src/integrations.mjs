import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function getOsUsername() {
  try {
    return os.userInfo().username || '';
  } catch {
    return process.env.USER || process.env.LOGNAME || process.env.USERNAME || '';
  }
}

let cachedRustDeskBin = { at: 0, bin: undefined };
let cachedRustDeskStatus = { at: 0, data: null };
let cachedCrossDeskBin = { at: 0, bin: undefined };
let cachedCrossDeskStatus = { at: 0, data: null };
let cachedTailscaleBin = { at: 0, bin: undefined };
let cachedTailscaleStatus = { at: 0, data: null };

export function linuxGuiEnv() {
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
    if (!env.DBUS_SESSION_BUS_ADDRESS) {
      const busPath = path.join(runtimeDir, 'bus');
      try {
        if (fs.existsSync(busPath)) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`;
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
  if (!env.XDG_SESSION_TYPE) env.XDG_SESSION_TYPE = env.WAYLAND_DISPLAY ? 'wayland' : 'x11';
  return env;
}

// =========================================================
// 1. RustDesk Integration (Windows / Ubuntu / macOS)
// =========================================================
function getRustDeskConfigPaths() {
  const paths = [];
  const fileNames = ['RustDesk.toml', 'RustDesk2.toml'];
  const pushDir = (dir) => {
    if (!dir) return;
    for (const fn of fileNames) paths.push(path.join(dir, fn));
  };
  if (process.platform === 'win32') {
    if (process.env.APPDATA) pushDir(path.join(process.env.APPDATA, 'RustDesk', 'config'));
    if (process.env.LOCALAPPDATA) pushDir(path.join(process.env.LOCALAPPDATA, 'RustDesk', 'config'));
    pushDir('C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Roaming\\RustDesk\\config');
    pushDir('C:\\Windows\\ServiceProfiles\\NetworkService\\AppData\\Roaming\\RustDesk\\config');
    pushDir('C:\\ProgramData\\RustDesk\\config');
    const userHomeCfg = path.join(os.homedir(), 'AppData', 'Roaming', 'RustDesk', 'config');
    pushDir(userHomeCfg);
    try {
      const curUser = String(getOsUsername() || '').trim();
      if (curUser) {
        pushDir(path.join('C:\\Users', curUser, 'AppData', 'Roaming', 'RustDesk', 'config'));
      }
    } catch {}
  } else if (process.platform === 'darwin') {
    pushDir(path.join(os.homedir(), 'Library', 'Preferences', 'com.carriez.RustDesk'));
  } else {
    pushDir(path.join(os.homedir(), '.config', 'rustdesk'));
    pushDir(path.join(os.homedir(), '.var', 'app', 'com.rustdesk.RustDesk', 'config', 'rustdesk'));
    pushDir('/root/.config/rustdesk');
  }
  return Array.from(new Set(paths));
}

export function inspectRustDeskToml() {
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
  // Keep missing-binary scan lightweight (45s TTL) while force=true rescans immediately on install/rescan.
  if (!force && cachedRustDeskBin.bin !== undefined) {
    if (cachedRustDeskBin.bin && (cachedRustDeskBin.bin === 'rustdesk' || fs.existsSync(cachedRustDeskBin.bin))) {
      return cachedRustDeskBin.bin;
    }
    if (!cachedRustDeskBin.bin && now - cachedRustDeskBin.at < 45000) {
      return null;
    }
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const progFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const userHome = os.homedir();
    candidates.push(
      path.join(progFiles, 'RustDesk', 'rustdesk.exe'),
      path.join(progFiles86, 'RustDesk', 'rustdesk.exe'),
      path.join(localApp, 'RustDesk', 'rustdesk.exe'),
      path.join(localApp, 'Programs', 'RustDesk', 'rustdesk.exe'),
      path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'rustdesk.exe'),
      path.join(userHome, 'scoop', 'apps', 'rustdesk', 'current', 'rustdesk.exe'),
      'C:\\ProgramData\\chocolatey\\bin\\rustdesk.exe'
    );
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/RustDesk.app/Contents/MacOS/RustDesk');
  } else {
    candidates.push(
      '/usr/bin/rustdesk',
      '/usr/local/bin/rustdesk',
      '/snap/bin/rustdesk',
      path.join(os.homedir(), '.local', 'bin', 'rustdesk'),
      '/var/lib/flatpak/exports/bin/com.rustdesk.RustDesk',
      path.join(os.homedir(), '.local', 'share', 'flatpak', 'exports', 'bin', 'com.rustdesk.RustDesk')
    );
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

export async function applyLocalRustDeskPassword(
  password,
  {
    execFileFn = execFileAsync,
    platform = process.platform,
    uid = typeof process.getuid === 'function' ? process.getuid() : 1000,
    findBinFn = findRustDeskBinary
  } = {}
) {
  const cleanPass = String(password || '').trim();
  if (cleanPass.length < 6) {
    return { ok: false, appliedToRustDesk: false, error: 'Mật khẩu cố định RustDesk phải có ít nhất 6 ký tự.' };
  }
  const bin = await findBinFn(true);
  if (!bin) {
    return { ok: false, appliedToRustDesk: false, error: 'Chưa cài RustDesk trên máy này.' };
  }

  const rdOptions = [
    ['--option', 'approve-mode', 'password'],
    ['--option', 'verification-method', 'use-permanent-password'],
    ['--option', 'direct-server', 'Y']
  ];

  if (platform === 'linux') {
    const isRoot = uid === 0;
    let useSudo = false;
    if (!isRoot) {
      try {
        await execFileFn('sudo', ['-n', 'true'], { timeout: 1500 });
        useSudo = true;
      } catch {}
    }
    const elevated = isRoot || useSudo;
    const runRd = async (args) => {
      if (useSudo) return execFileFn('sudo', ['-n', bin, ...args], { timeout: 8000 });
      return execFileFn(bin, args, { timeout: 8000 });
    };

    let optionsApplied = false;
    let passwordApplied = false;
    let serviceRestarted = false;
    let resolvedId = '';
    try {
      for (const optArgs of rdOptions) {
        await runRd(optArgs).catch(() => {});
      }
      optionsApplied = true;
      await runRd(['--password', cleanPass]);
      passwordApplied = true;
      if (elevated) {
        try {
          if (useSudo) await execFileFn('sudo', ['-n', 'systemctl', 'restart', 'rustdesk.service'], { timeout: 12000 });
          else await execFileFn('systemctl', ['restart', 'rustdesk.service'], { timeout: 12000 });
          serviceRestarted = true;
        } catch {}
      }
      try {
        const idOut = await runRd(['--get-id']);
        resolvedId = normalizeRustDeskId(idOut?.stdout || '');
      } catch {}
    } catch {}

    cachedRustDeskStatus = { at: 0, data: null };
    return {
      ok: true,
      appliedToRustDesk: passwordApplied,
      elevated,
      optionsApplied,
      serviceRestarted,
      id: resolvedId,
      message: passwordApplied
        ? `Đã cấu hình RustDesk unattended (${elevated ? 'root/sudo -n' : 'user'}, approve-mode=password, direct-server=Y${serviceRestarted ? ', restarted' : ''})!`
        : 'Đã lưu mật khẩu trong TunLink (chưa bật sudo -n để ghi /root/.config/rustdesk/).'
    };
  }

  if (platform === 'win32') {
    const applyDirect = async () => {
      for (const optArgs of rdOptions) {
        await execFileFn(bin, optArgs, { timeout: 8000, windowsHide: true }).catch(() => {});
      }
      await execFileFn(bin, ['--password', cleanPass], { timeout: 8000, windowsHide: true });
      await execFileFn('sc.exe', ['stop', 'RustDesk'], { timeout: 6000, windowsHide: true }).catch(() => {});
      await execFileFn('sc.exe', ['start', 'RustDesk'], { timeout: 6000, windowsHide: true }).catch(() => {});
    };
    try {
      await applyDirect();
      const tomlAfter = inspectRustDeskToml();
      if (tomlAfter.hasPermanentPassword) {
        cachedRustDeskStatus = { at: 0, data: null };
        return { ok: true, appliedToRustDesk: true, optionsApplied: true, serviceRestarted: true, message: 'Đã cấu hình RustDesk unattended trên Windows!' };
      }
    } catch {}

    try {
      const escapedBin = bin.replace(/'/g, "''");
      const escapedPw = cleanPass.replace(/'/g, "''");
      const psCmd = [
        `& '${escapedBin}' --option approve-mode password`,
        `& '${escapedBin}' --option verification-method use-permanent-password`,
        `& '${escapedBin}' --option direct-server Y`,
        `& '${escapedBin}' --password '${escapedPw}'`,
        'Restart-Service -Name RustDesk -ErrorAction SilentlyContinue'
      ].join('; ');
      const b64 = Buffer.from(psCmd, 'utf16le').toString('base64');
      await execFileFn('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell.exe -ArgumentList '-NoProfile','-EncodedCommand','${b64}' -Verb RunAs -WindowStyle Hidden -Wait`], { timeout: 25000, windowsHide: true });
      cachedRustDeskStatus = { at: 0, data: null };
      return { ok: true, appliedToRustDesk: true, elevated: true, optionsApplied: true, serviceRestarted: true, message: 'Đã cấu hình RustDesk unattended (Admin) và khởi động lại dịch vụ!' };
    } catch {
      return { ok: true, appliedToRustDesk: false, message: 'Đã lưu mật khẩu trong TunLink (chưa cấp quyền Admin/UAC để cập nhật dịch vụ RustDesk).' };
    }
  }

  // macOS
  let macUseSudo = false;
  if (uid !== 0) {
    try {
      await execFileFn('sudo', ['-n', 'true'], { timeout: 1500 });
      macUseSudo = true;
    } catch {}
  }
  const runMacRd = (args) => macUseSudo
    ? execFileFn('sudo', ['-n', bin, ...args], { timeout: 8000 })
    : execFileFn(bin, args, { timeout: 8000 });
  let macApplied = false;
  try {
    for (const optArgs of rdOptions) {
      await runMacRd(optArgs).catch(() => {});
    }
    await runMacRd(['--password', cleanPass]);
    macApplied = true;
    if (uid === 0 || macUseSudo) {
      const kArgs = ['kickstart', '-k', 'system/com.carriez.RustDesk_service'];
      await (macUseSudo ? execFileFn('sudo', ['-n', 'launchctl', ...kArgs], { timeout: 8000 }) : execFileFn('launchctl', kArgs, { timeout: 8000 })).catch(() => {});
    }
  } catch {}
  cachedRustDeskStatus = { at: 0, data: null };
  return {
    ok: true,
    appliedToRustDesk: macApplied,
    elevated: Boolean(uid === 0 || macUseSudo),
    optionsApplied: macApplied,
    message: macApplied ? 'Đã cấu hình RustDesk unattended trên macOS!' : 'Đã lưu mật khẩu trong TunLink.'
  };
}

export function normalizeRustDeskId(raw) {
  return String(raw || '').replace(/\s+/g, '').trim();
}

export async function launchRustDeskConnect({
  targetId = '',
  directHost = '',
  password = '',
  preferDirectIp = false,
  healthCheckMs = 0,
  rdpFallbackOpts = null,
  spawnFn = spawn,
  findBinFn = findRustDeskBinary
} = {}) {
  const bin = await findBinFn(true);
  if (!bin) {
    const err = new Error(
      process.platform === 'win32'
        ? 'Máy này chưa cài RustDesk. Bấm nút "⬇️ Cài" để TunLink tự tải từ GitHub và cài đặt!'
        : process.platform === 'darwin'
        ? 'Máy Mac này chưa cài RustDesk. Chạy: brew install --cask rustdesk'
        : 'Máy Ubuntu này chưa cài RustDesk. Tải từ https://github.com/rustdesk/rustdesk/releases/latest'
    );
    err.code = 'RUSTDESK_NOT_INSTALLED';
    throw err;
  }
  const cleanTargetId = normalizeRustDeskId(targetId);
  const cleanHost = String(directHost || '').trim();
  let useDirectHost = false;
  if (preferDirectIp && cleanHost) {
    useDirectHost = await new Promise((resolve) => {
      const sock = net.createConnection({ host: cleanHost, port: 21118 });
      const t = setTimeout(() => { try { sock.destroy(); } catch {} resolve(false); }, 300);
      sock.once('connect', () => { clearTimeout(t); try { sock.destroy(); } catch {} resolve(true); });
      sock.once('error', () => { clearTimeout(t); try { sock.destroy(); } catch {} resolve(false); });
    });
  }
  const target = useDirectHost ? cleanHost : (cleanTargetId || cleanHost);
  if (!target) {
    throw new Error('Máy đích chưa có RustDesk ID hoặc IP để kết nối.');
  }

  const cleanPass = String(password || '').trim();
  const args = ['--connect', target];
  if (cleanPass) {
    args.push('--password', cleanPass);
  }

  const env = process.platform === 'linux' ? linuxGuiEnv() : process.env;
  const child = spawnFn(bin, args, {
    detached: true,
    stdio: healthCheckMs > 0 ? ['ignore', 'ignore', 'pipe'] : 'ignore',
    env
  });

  const launchMs = Date.now();
  let triggeredFallback = false;
  const triggerRdpFallback = () => {
    if (triggeredFallback || !rdpFallbackOpts?.host || !rdpFallbackOpts?.username || !rdpFallbackOpts?.password) return;
    triggeredFallback = true;
    launchRdpWithCredentials(rdpFallbackOpts).catch(() => {});
  };

  if (child && typeof child.on === 'function') {
    if (healthCheckMs > 0) {
      let stderrBuf = '';
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.on('data', (chunk) => {
          stderrBuf += String(chunk || '');
          if (stderrBuf.length > 1600) stderrBuf = stderrBuf.slice(-1600);
        });
      }
      const sanitizeErr = (raw) => {
        let out = String(raw || '').trim();
        if (cleanPass) out = out.split(cleanPass).join('<redacted>');
        return out.slice(-400);
      };
      await new Promise((resolve, reject) => {
        let settled = false;
        const waitMs = Math.min(1500, Math.max(100, Number(healthCheckMs) || 1200));
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve();
        }, waitMs);
        const fail = (err, cleanedStderr = '') => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const e = err instanceof Error ? err : new Error(String(err || 'RustDesk exited early'));
          e.code = 'RUSTDESK_LAUNCH_FAILED';
          if (cleanedStderr) e.stderr = cleanedStderr;
          reject(e);
        };
        child.once('error', (err) => fail(err, sanitizeErr(stderrBuf)));
        child.once('exit', (code, signal) => {
          if (settled) {
            if ((code && code !== 0) || (signal && Date.now() - launchMs < 8000)) {
              triggerRdpFallback();
            }
            return;
          }
          const cleaned = sanitizeErr(stderrBuf);
          if (code && code !== 0) {
            fail(new Error(`RustDesk exited with code ${code}${cleaned ? `: ${cleaned}` : ''}`), cleaned);
          } else if (signal) {
            fail(new Error(`RustDesk killed by ${signal}${cleaned ? `: ${cleaned}` : ''}`), cleaned);
          } else {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        });
      });
    } else if (rdpFallbackOpts) {
      child.once('error', () => triggerRdpFallback());
      child.once('exit', (code) => {
        if (code && code !== 0 && Date.now() - launchMs < 8000) {
          triggerRdpFallback();
        }
      });
    }
  }

  child?.unref?.();
  return {
    ok: true,
    verified: healthCheckMs > 0,
    pid: child?.pid || null,
    client: 'rustdesk',
    target,
    targetId: cleanTargetId,
    usedPassword: Boolean(cleanPass),
    autoFilled: Boolean(target && cleanPass)
  };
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
// 1B. CrossDesk Integration (github.com/kunkundi/crossdesk)
// =========================================================
const CROSSDESK_DEFAULT_WEB_URL = 'https://web.crossdesk.cn/';

export function normalizeCrossDeskWebUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return CROSSDESK_DEFAULT_WEB_URL;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return CROSSDESK_DEFAULT_WEB_URL;
}

export function parseCrossDeskConfigIni(raw) {
  const result = {
    ipDirectEnabled: true,
    ipDirectOnly: false,
    selfHosted: false,
    serverHost: '',
    serverPort: 9099,
    directPort: 52888
  };
  const text = String(raw || '');
  if (!text) return result;
  const parseBool = (val, fallback) => {
    const v = String(val || '').trim().toLowerCase();
    if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
    if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
    return fallback;
  };
  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith(';') || clean.startsWith('[')) continue;
    const eqIdx = clean.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = clean.slice(0, eqIdx).trim().toLowerCase();
    const val = clean.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key === 'enable_ip_direct') result.ipDirectEnabled = parseBool(val, true);
    else if (key === 'ip_direct_only') result.ipDirectOnly = parseBool(val, false);
    else if (key === 'enable_self_hosted') result.selfHosted = parseBool(val, false);
    else if (key === 'signal_server_host') result.serverHost = val;
    else if (key === 'signal_server_port') {
      const p = Number(val);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) result.serverPort = p;
    } else if (key === 'direct_port' || key === 'lan_port') {
      const p = Number(val);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) result.directPort = p;
    }
  }
  return result;
}

export function parseCrossDeskBinaryCache(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 28) return { id: '' };
  try {
    const magic = buf.readUInt32LE(0);
    const version = buf.readUInt32LE(4);
    if (magic !== 0x33444358 || version !== 3) return { id: '' };
    const slice = buf.subarray(8, 25);
    const nulIdx = slice.indexOf(0);
    const raw = slice.subarray(0, nulIdx >= 0 ? nulIdx : slice.length).toString('utf8').trim();
    if (!raw) return { id: '' };
    const idPart = raw.split('@')[0].trim();
    if (/^\d{6,12}$/.test(idPart)) {
      return { id: idPart };
    }
  } catch {}
  return { id: '' };
}

export function selectCrossDeskReleaseAsset(assets, targetPlatform = process.platform, targetArch = process.arch) {
  const list = Array.isArray(assets) ? assets : [];
  if (targetPlatform === 'win32') {
    return (
      list.find((a) => /^crossdesk-win-x64-.*\.exe$/i.test(a.name)) ||
      list.find((a) => /\.exe$/i.test(a.name) && !/portable/i.test(a.name) && !/\.zip$/i.test(a.name)) ||
      null
    );
  }
  if (targetPlatform === 'darwin') {
    const macArch = targetArch === 'arm64' ? 'arm64' : 'x64';
    return (
      list.find((a) => new RegExp(`^crossdesk-macos-${macArch}-.*\\.pkg$`, 'i').test(a.name)) ||
      list.find((a) => /\.pkg$/i.test(a.name)) ||
      null
    );
  }
  if (targetPlatform === 'android') {
    return (
      list.find((a) => /^crossdesk-android-.*\.apk$/i.test(a.name)) ||
      list.find((a) => /\.apk$/i.test(a.name)) ||
      null
    );
  }
  const debArch = targetArch === 'arm64' ? 'arm64' : 'amd64';
  return (
    list.find((a) => new RegExp(`^crossdesk-linux-${debArch}-.*\\.deb$`, 'i').test(a.name)) ||
    list.find((a) => /^crossdesk-linux-.*\.deb$/i.test(a.name) && !/virtual-desktop-xfce/i.test(a.name)) ||
    null
  );
}

export function getCrossDeskDataDirs(binPath = '') {
  const dirs = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'CrossDesk', 'cache'));
      dirs.push(path.join(process.env.LOCALAPPDATA, 'CrossDesk'));
    }
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'CrossDesk'));
    dirs.push('C:\\ProgramData\\CrossDeskUnattended');
  } else if (process.platform === 'darwin') {
    const xdgCache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    const xdgCfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    dirs.push(path.join(xdgCache, 'CrossDesk'), path.join(xdgCfg, 'CrossDesk'));
  } else {
    const xdgCache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    const xdgCfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    dirs.push(
      path.join(xdgCache, 'CrossDesk'),
      path.join(xdgCfg, 'CrossDesk'),
      '/root/.cache/CrossDesk',
      '/root/.config/CrossDesk'
    );
  }
  if (binPath && binPath !== 'crossdesk') {
    try {
      dirs.push(path.join(path.dirname(binPath), 'data'));
    } catch {}
  }
  return Array.from(new Set(dirs));
}

export async function findCrossDeskBinary(force = false) {
  const now = Date.now();
  if (!force && cachedCrossDeskBin.bin !== undefined) {
    if (cachedCrossDeskBin.bin && (cachedCrossDeskBin.bin === 'crossdesk' || fs.existsSync(cachedCrossDeskBin.bin))) {
      return cachedCrossDeskBin.bin;
    }
    if (!cachedCrossDeskBin.bin && now - cachedCrossDeskBin.at < 45000) {
      return null;
    }
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const progFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    candidates.push(
      path.join(progFiles, 'CrossDesk', 'CrossDesk.exe'),
      path.join(progFiles, 'CrossDesk', 'crossdesk.exe'),
      path.join(progFiles86, 'CrossDesk', 'CrossDesk.exe'),
      path.join(localApp, 'CrossDesk', 'CrossDesk.exe'),
      path.join(localApp, 'Programs', 'CrossDesk', 'CrossDesk.exe'),
      path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'crossdesk.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/CrossDesk.app/Contents/MacOS/CrossDesk',
      '/Applications/CrossDesk.app/Contents/MacOS/crossdesk',
      '/usr/local/bin/crossdesk'
    );
  } else {
    candidates.push('/usr/bin/crossdesk', '/usr/local/bin/crossdesk', path.join(os.homedir(), '.local', 'bin', 'crossdesk'));
  }

  for (const bin of candidates) {
    try {
      if (fs.existsSync(bin) && fs.statSync(bin).isFile()) {
        cachedCrossDeskBin = { at: now, bin };
        return bin;
      }
    } catch {}
  }

  if (process.platform !== 'win32') {
    try {
      const { stdout } = await execFileAsync('which', ['crossdesk'], { timeout: 2500 });
      const resolved = String(stdout || '').trim().split(/\r?\n/)[0]?.trim();
      if (resolved && fs.existsSync(resolved)) {
        cachedCrossDeskBin = { at: now, bin: resolved };
        return resolved;
      }
    } catch {}
  } else {
    try {
      const psCmd = [
        '$p = Get-Process CrossDesk -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path;',
        'if (-not $p) {',
        '  $hkcu = (Get-ItemProperty "HKCU:\\Software\\CrossDesk" -ErrorAction SilentlyContinue).InstallDir;',
        '  if ($hkcu) {',
        '    if (Test-Path (Join-Path $hkcu "CrossDesk.exe")) { $p = Join-Path $hkcu "CrossDesk.exe" }',
        '    elseif (Test-Path (Join-Path $hkcu "crossdesk.exe")) { $p = Join-Path $hkcu "crossdesk.exe" }',
        '  }',
        '}',
        'if (-not $p) {',
        '  $regs = @("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*");',
        '  $app = Get-ItemProperty $regs -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like "*CrossDesk*" } | Select-Object -First 1;',
        '  if ($app) {',
        '    if ($app.InstallLocation -and (Test-Path (Join-Path $app.InstallLocation "CrossDesk.exe"))) { $p = Join-Path $app.InstallLocation "CrossDesk.exe" }',
        '    elseif ($app.InstallLocation -and (Test-Path (Join-Path $app.InstallLocation "crossdesk.exe"))) { $p = Join-Path $app.InstallLocation "crossdesk.exe" }',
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
        cachedCrossDeskBin = { at: now, bin: procPath };
        return procPath;
      }
    } catch {}
  }

  cachedCrossDeskBin = { at: now, bin: null };
  return null;
}

export function inspectCrossDeskLocalData(binPath = '') {
  const dirs = getCrossDeskDataDirs(binPath);
  let id = '';
  let configPath = '';
  let iniParsed = parseCrossDeskConfigIni('');
  let hasIni = false;

  for (const dir of dirs) {
    try {
      const iniPath = path.join(dir, 'config.ini');
      if (!hasIni && fs.existsSync(iniPath) && fs.statSync(iniPath).isFile()) {
        configPath = iniPath;
        iniParsed = parseCrossDeskConfigIni(fs.readFileSync(iniPath, 'utf8'));
        hasIni = true;
      }
      if (!id) {
        const sharedJson = path.join(dir, 'shared-identity.json');
        if (fs.existsSync(sharedJson) && fs.statSync(sharedJson).isFile()) {
          try {
            const parsed = JSON.parse(fs.readFileSync(sharedJson, 'utf8'));
            const cand = String(parsed?.user_id || parsed?.device_id || parsed?.client_id || '').trim().split('@')[0];
            if (/^\d{6,12}$/.test(cand)) id = cand;
          } catch {}
        }
      }
      if (!id && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        for (const entry of fs.readdirSync(dir)) {
          if (!/\.(dat|bin|cache)$/i.test(entry) && entry !== 'cache') continue;
          const fp = path.join(dir, entry);
          try {
            const st = fs.statSync(fp);
            if (!st.isFile() || st.size < 28 || st.size > 4096) continue;
            const parsedCache = parseCrossDeskBinaryCache(fs.readFileSync(fp));
            if (parsedCache.id) {
              id = parsedCache.id;
              break;
            }
          } catch {}
        }
      }
    } catch {}
  }

  return {
    id,
    configPath,
    ...iniParsed
  };
}

export async function detectCrossDesk(config, force = false) {
  const now = Date.now();
  const ttlMs = cachedCrossDeskStatus.data?.installed && cachedCrossDeskStatus.data?.id ? 20000 : 5000;
  if (!force && cachedCrossDeskStatus.data && now - cachedCrossDeskStatus.at < ttlMs) {
    return {
      ...cachedCrossDeskStatus.data,
      id: String(config?.crossdesk?.id || cachedCrossDeskStatus.data.id || '').trim(),
      hasPassword: Boolean(config?.crossdesk?.password),
      directPort: Number(config?.crossdesk?.directPort || cachedCrossDeskStatus.data.directPort || 52888),
      serverHost: config?.crossdesk?.serverHost || cachedCrossDeskStatus.data.serverHost || '',
      serverPort: Number(config?.crossdesk?.serverPort || cachedCrossDeskStatus.data.serverPort || 9099),
      webUrl: normalizeCrossDeskWebUrl(config?.crossdesk?.webUrl)
    };
  }

  const bin = await findCrossDeskBinary(force);
  const localInfo = inspectCrossDeskLocalData(bin || '');
  const detectedId = String(config?.crossdesk?.id || localInfo.id || '').trim();
  const directPort = Number(config?.crossdesk?.directPort || localInfo.directPort || 52888);
  const serverHost = String(config?.crossdesk?.serverHost || localInfo.serverHost || '').trim();
  const serverPort = Number(config?.crossdesk?.serverPort || localInfo.serverPort || 9099);
  const webUrl = normalizeCrossDeskWebUrl(config?.crossdesk?.webUrl);

  const data = {
    installed: Boolean(bin),
    binPath: bin || null,
    id: detectedId,
    hasPassword: Boolean(config?.crossdesk?.password),
    directPort: Number.isInteger(directPort) && directPort >= 1 && directPort <= 65535 ? directPort : 52888,
    serverHost,
    serverPort: Number.isInteger(serverPort) && serverPort >= 1 && serverPort <= 65535 ? serverPort : 9099,
    selfHosted: Boolean(serverHost || localInfo.selfHosted),
    ipDirectEnabled: localInfo.ipDirectEnabled !== false,
    webUrl,
    passwordHint: config?.crossdesk?.password
      ? 'Đã lưu mật khẩu CrossDesk trong TunLink (dùng cho kết nối nhanh / Web Client).'
      : 'Mở CrossDesk trên máy này để lấy ID 9 số và mật khẩu 6 ký tự, sau đó nhập vào đây rồi Lưu (hỗ trợ cả Web Client web.crossdesk.cn & Direct IP :52888).',
    installCmd:
      process.platform === 'win32'
        ? 'Tự tải bộ cài .exe chính chủ từ github.com/kunkundi/crossdesk/releases'
        : process.platform === 'darwin'
        ? 'Tải gói .pkg từ https://github.com/kunkundi/crossdesk/releases/latest'
        : 'Tải .deb từ https://github.com/kunkundi/crossdesk/releases/latest rồi chạy: sudo apt install -y ./crossdesk-*.deb',
    downloadUrl: 'https://github.com/kunkundi/crossdesk/releases/latest',
    repoUrl: 'https://github.com/kunkundi/crossdesk'
  };
  cachedCrossDeskStatus = { at: now, data };
  return data;
}

export async function fetchLatestCrossDeskAsset(targetPlatform = process.platform) {
  try {
    const res = await fetch('https://api.github.com/repos/kunkundi/crossdesk/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-Installer' },
      signal: AbortSignal.timeout(12000)
    });
    if (res.ok) {
      const rel = await res.json();
      const asset = selectCrossDeskReleaseAsset(rel.assets, targetPlatform, process.arch);
      if (asset?.browser_download_url) {
        return { tag: rel.tag_name || 'latest', name: asset.name, url: asset.browser_download_url };
      }
    }
  } catch {}

  // Fallback: Resolve tag via HTML redirect (KEEP v prefix, e.g. v1.7.8-1-20261201!)
  const redirRes = await fetch('https://github.com/kunkundi/crossdesk/releases/latest', {
    redirect: 'follow',
    headers: { 'User-Agent': 'TunLink-Installer' },
    signal: AbortSignal.timeout(12000)
  });
  const tagMatch = String(redirRes.url || '').match(/\/releases\/tag\/([^/?#]+)/i);
  const tag = tagMatch?.[1]?.trim();
  if (!tag) {
    throw new Error(`Không lấy được phiên bản CrossDesk mới nhất từ GitHub (HTTP ${redirRes.status}).`);
  }

  let fileName = '';
  if (targetPlatform === 'win32') {
    fileName = `crossdesk-win-x64-${tag}.exe`;
  } else if (targetPlatform === 'darwin') {
    const macArch = process.arch === 'arm64' ? 'arm64' : 'x64';
    fileName = `crossdesk-macos-${macArch}-${tag}.pkg`;
  } else if (targetPlatform === 'android') {
    fileName = `crossdesk-android-arm64-${tag}.apk`;
  } else {
    const debArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    fileName = `crossdesk-linux-${debArch}-${tag}.deb`;
  }

  return {
    tag,
    name: fileName,
    url: `https://github.com/kunkundi/crossdesk/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`
  };
}

export async function installCrossDeskOnThisMachine() {
  const existingBin = await findCrossDeskBinary(true);
  if (existingBin) {
    cachedCrossDeskStatus = { at: 0, data: null };
    return {
      ok: true,
      alreadyInstalled: true,
      binPath: existingBin,
      message: `CrossDesk đã được cài sẵn tại ${existingBin}! TunLink đã quét lại tự động.`
    };
  }

  if (process.platform === 'win32') {
    const errors = [];
    let installerPath = '';
    try {
      const asset = await fetchLatestCrossDeskAsset('win32');
      const dlDir = path.join(os.tmpdir(), 'tunlink-installers');
      fs.mkdirSync(dlDir, { recursive: true });
      installerPath = path.join(dlDir, asset.name.replace(/[^a-zA-Z0-9._-]/g, ''));

      const dlRes = await fetch(asset.url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'TunLink-Installer' },
        signal: AbortSignal.timeout(120000)
      });
      if (!dlRes.ok) throw new Error(`Tải CrossDesk thất bại (HTTP ${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (buf.length < 5 * 1024 * 1024) {
        throw new Error(`File tải về không hợp lệ (${(buf.length / 1024).toFixed(0)} KB).`);
      }
      fs.writeFileSync(installerPath, buf);

      // NSIS silent install switch /S
      const escaped = installerPath.replace(/'/g, "''");
      const psScript = [
        '$ErrorActionPreference = "Stop";',
        '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);',
        `if ($isAdmin) { $p = Start-Process -FilePath '${escaped}' -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden }`,
        `else { $p = Start-Process -FilePath '${escaped}' -ArgumentList '/S' -Verb RunAs -Wait -PassThru -WindowStyle Hidden };`,
        'if ($p -and $p.ExitCode -ne 0) { throw ("Bộ cài CrossDesk trả về mã lỗi " + $p.ExitCode) }'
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
          errors.push(msg.trim().slice(0, 260) || 'Lỗi chạy bộ cài NSIS /S');
        }
      }

      let installedBin = null;
      for (let i = 0; i < 30; i++) {
        installedBin = await findCrossDeskBinary(true);
        if (installedBin) break;
        await new Promise((r) => setTimeout(r, 500));
      }

      if (installedBin) {
        cachedCrossDeskBin = { at: 0, bin: undefined };
        cachedCrossDeskStatus = { at: 0, data: null };
        return {
          ok: true,
          version: asset.tag,
          binPath: installedBin,
          message: `Đã tải và cài xong CrossDesk ${asset.tag} tại ${installedBin}! Mở app để lấy ID 9 số và nhập vào TunLink.`
        };
      }

      throw new Error(errors.filter(Boolean).join(' | ') || 'Không tìm thấy CrossDesk.exe sau khi chạy bộ cài.');
    } catch (err) {
      return {
        ok: false,
        error: `Cài CrossDesk trên Windows thất bại: ${err.message}. Thử chạy TunLink với quyền Administrator hoặc tải thủ công tại https://github.com/kunkundi/crossdesk/releases/latest`
      };
    } finally {
      if (installerPath) {
        try { if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath); } catch {}
      }
    }
  }

  if (process.platform === 'darwin') {
    return { ok: false, error: 'Trên macOS hãy tải gói .pkg từ https://github.com/kunkundi/crossdesk/releases/latest (hoặc dùng nút Cài phần mềm).' };
  }
  return { ok: false, error: 'Trên Ubuntu hãy dùng trung tâm "📦 Cài phần mềm" hoặc tải gói .deb tại https://github.com/kunkundi/crossdesk/releases/latest rồi chạy: sudo apt install -y ./crossdesk-*.deb' };
}

export function generateCrossDeskPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function setOsClipboardBestEffort(text, env = process.env) {
  const value = String(text || '');
  if (!value) return;
  try {
    if (process.platform === 'linux') {
      const child = spawn('xclip', ['-selection', 'clipboard'], { detached: false, stdio: ['pipe', 'ignore', 'ignore'], env });
      child.on('error', () => {
        try {
          const fb = spawn('xsel', ['--clipboard', '--input'], { detached: false, stdio: ['pipe', 'ignore', 'ignore'], env });
          fb.on('error', () => {});
          fb.stdin.end(value);
        } catch {}
      });
      child.stdin.end(value);
    } else if (process.platform === 'win32') {
      const escaped = value.replace(/'/g, "''");
      const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `Set-Clipboard -Value '${escaped}'`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('pbcopy', [], { detached: false, stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('error', () => {});
      child.stdin.end(value);
    }
  } catch {}
}

function scheduleCrossDeskAutoFill({ targetId = '', password = '', directAddress = '' } = {}) {
  const cleanId = String(targetId || '').trim() || String(directAddress || '').trim();
  const cleanPass = String(password || '').trim();
  if (!cleanId) return;
  const env = process.platform === 'linux' ? linuxGuiEnv() : process.env;
  setOsClipboardBestEffort(cleanId, env);

  if (process.platform === 'linux') {
    // Clipboard copy only (avoids IME & focus races from simulated keystrokes)
    if (cleanPass) {
      setOsClipboardBestEffort(cleanPass, env);
    }
    return;
  }

  if (process.platform === 'win32') {
    const idB64 = Buffer.from(cleanId, 'utf8').toString('base64');
    const pwB64 = Buffer.from(cleanPass, 'utf8').toString('base64');
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$sig = \'[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);\'',
      '$w = Add-Type -MemberDefinition $sig -Name WinApiCD -Namespace TunLink -PassThru',
      `$id = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${idB64}'))`,
      `$pw = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${pwB64}'))`,
      'for ($i = 0; $i -lt 24; $i++) {',
      '  $p = Get-Process -Name "CrossDesk","crossdesk" -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
      '  if ($p) {',
      '    [void]$w::SetForegroundWindow($p.MainWindowHandle)',
      '    Start-Sleep -Milliseconds 250',
      '    $sb = New-Object System.Text.StringBuilder 256',
      '    [void]$w::GetWindowText($w::GetForegroundWindow(), $sb, 256)',
      '    if ($sb.ToString() -match "(?i)crossdesk") {',
      '      Set-Clipboard -Value $id',
      '      [System.Windows.Forms.SendKeys]::SendWait("^a^v")',
      '      if ($pw) { Start-Sleep -Milliseconds 150; Set-Clipboard -Value $pw }',
      '    }',
      '    break',
      '  }',
      '  Start-Sleep -Milliseconds 250',
      '}'
    ].join('; ');
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.on('error', () => {});
      child.unref();
    } catch {}
  }
}

export async function launchCrossDeskApp({
  targetId = '',
  directHost = '',
  directPort = 52888,
  password = '',
  mode = 'desktop',
  webUrl = CROSSDESK_DEFAULT_WEB_URL,
  autoFill = true
} = {}) {
  const cleanWebUrl = normalizeCrossDeskWebUrl(webUrl);
  const cleanPort = Number(directPort) || 52888;
  const cleanHost = String(directHost || '').trim();
  const directAddress = cleanHost ? `${cleanHost}:${cleanPort}` : '';
  const cleanTargetId = String(targetId || '').trim();
  const cleanPassword = String(password || '').trim();

  if (mode === 'web') {
    return {
      ok: true,
      mode: 'web',
      launched: false,
      webUrl: cleanWebUrl,
      targetId: cleanTargetId,
      directAddress,
      usedPassword: Boolean(cleanPassword),
      autoFilled: false
    };
  }

  const bin = await findCrossDeskBinary(true);
  if (!bin) {
    throw new Error('Máy này chưa cài CrossDesk. Bấm "⬇️ Tự tải & Cài" hoặc dùng nút "🌐 Mở CrossDesk Web" ngay trên trình duyệt!');
  }

  const env = process.platform === 'linux' ? linuxGuiEnv() : process.env;
  spawn(bin, [], { detached: true, stdio: 'ignore', env }).unref();
  if (autoFill !== false && (cleanTargetId || directAddress)) {
    scheduleCrossDeskAutoFill({ targetId: cleanTargetId, password: cleanPassword, directAddress });
  }
  return {
    ok: true,
    mode: 'desktop',
    launched: true,
    binPath: bin,
    targetId: cleanTargetId,
    directAddress,
    webUrl: cleanWebUrl,
    usedPassword: Boolean(cleanPassword),
    autoFilled: Boolean((cleanTargetId || directAddress) && cleanPassword)
  };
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
    if (!cachedTailscaleBin.bin && now - cachedTailscaleBin.at < 45000) {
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
      username: user || getOsUsername(),
      port: rdpPort,
      message: 'Đã lưu tài khoản Screen Sharing / VNC cho máy Mac! (Bật System Settings → General → Sharing → Screen Sharing để nhận kết nối.)'
    };
  }

  return {
    ok: true,
    appliedToOs: false,
    username: user || getOsUsername(),
    port: rdpPort,
    message: 'Đã lưu tài khoản Windows RDP trong TunLink để các máy đã liên kết tự điền khi kết nối! (Đảm bảo đã bật Remote Desktop trong Windows Settings.)'
  };
}

const windowsCmdkeyTimers = new Map();

export function buildLinuxRdpLaunchArgs({
  host,
  port = 3389,
  username = '',
  password = '',
  targetName = '',
  useStdin = true,
  multiMonitor = false,
  spanMonitors = false,
  fullscreen = false,
  monitors = '',
  smartSizing = false,
  fitWidth = 0,
  fitHeight = 0
} = {}) {
  const cleanHost = String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
  const cleanPort = Number(port) || 3389;
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const cleanTitle = String(targetName || cleanHost).replace(/[\r\n"]/g, '').trim() || cleanHost;
  const cleanMonitors = String(monitors || '').trim();
  const validMonitors = /^\d+(,\d+)*$/.test(cleanMonitors) ? cleanMonitors : '';
  const w = Math.round(Number(fitWidth) || 0);
  const h = Math.round(Number(fitHeight) || 0);
  const smartSizingArg = (w >= 640 && w <= 7680 && h >= 480 && h <= 4320) ? `/smart-sizing:${w}x${h}` : '+smart-sizing';
  const stdinAuth = Boolean(useStdin && cleanPass);
  const displayArgs = [];
  // FreeRDP 3.33+ rejects /dynamic-resolution combined with /smart-sizing; never emit both together.
  // Never force fullscreen (+f) or +span for fit/multimon/span modes so the user always keeps window controls.
  if (spanMonitors || multiMonitor) {
    displayArgs.push('+decorations', '+workarea', smartSizingArg);
  } else if (fullscreen) {
    displayArgs.push(smartSizing ? smartSizingArg : '/dynamic-resolution', '+f', '/floatbar:sticky:off,default:visible,show:fullscreen');
    if (validMonitors) displayArgs.push(`/monitors:${validMonitors}`);
  } else if (smartSizing) {
    displayArgs.push('+decorations', '+workarea', smartSizingArg);
  } else {
    displayArgs.push('/dynamic-resolution');
  }
  return [
    `/v:${cleanHost}:${cleanPort}`,
    ...(cleanUser ? [`/u:${cleanUser}`] : []),
    '/d:',
    ...(stdinAuth ? ['/from-stdin'] : []),
    ...(!stdinAuth && cleanPass ? [`/p:${cleanPass}`] : []),
    '/cert:ignore',
    ...displayArgs,
    '+clipboard',
    '/gfx',
    `/t:TunLink — ${cleanTitle}`
  ];
}

export async function findLinuxFreeRdpBin({ execFileFn = execFileAsync } = {}) {
  for (const freerdpBin of ['xfreerdp3', 'xfreerdp']) {
    try {
      await execFileFn('which', [freerdpBin], { timeout: 2000 });
      return freerdpBin;
    } catch {}
  }
  return '';
}

export async function launchRdpWithCredentials({
  host,
  port = 3389,
  username = '',
  password = '',
  targetPlatform = '',
  targetName = '',
  allowRemminaFallback = false,
  multiMonitor = false,
  spanMonitors = false,
  fullscreen = false,
  monitors = '',
  smartSizing = false,
  fitWidth = 0,
  fitHeight = 0,
  monitorsList = [],
  displayMode = '',
  targetNodeId = '',
  selectedMonitor = '',
  useEmbeddedViewer = undefined,
  platform = process.platform,
  spawnFn = spawn,
  execFileFn = execFileAsync,
  probePortFn = null,
  verifyConnectivity = undefined,
  verifyAliveMs = undefined
}) {
  const cleanHost = String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
  const cleanPort = Number(port) || (targetPlatform === 'darwin' ? 5900 : 3389);
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const cleanTitle = String(targetName || cleanHost).replace(/[\r\n"]/g, '').trim() || cleanHost;
  if (!cleanHost) throw new Error('Thiếu địa chỉ IP hoặc Tailscale IP của máy đích.');

  const isMockSpawn = spawnFn !== spawn;
  const shouldVerifyConn = verifyConnectivity !== undefined ? Boolean(verifyConnectivity) : !isMockSpawn;
  const aliveWaitMs = verifyAliveMs !== undefined ? Math.max(0, Number(verifyAliveMs) || 0) : (isMockSpawn ? 0 : 1500);

  if (shouldVerifyConn) {
    const checkPort = typeof probePortFn === 'function'
      ? probePortFn
      : (h, p, ms = 1800) => new Promise((resolve) => {
          const sock = net.createConnection({ host: h, port: Number(p) });
          const timer = setTimeout(() => { try { sock.destroy(); } catch {} resolve(false); }, ms);
          sock.once('connect', () => { clearTimeout(timer); try { sock.destroy(); } catch {} resolve(true); });
          sock.once('error', () => { clearTimeout(timer); try { sock.destroy(); } catch {} resolve(false); });
        });
    const reachable = await checkPort(cleanHost, cleanPort, 1800);
    if (!reachable) {
      const err = new Error(`Không kết nối được cổng RDP ${cleanHost}:${cleanPort} từ máy này (khác mạng LAN, Tailscale chưa bật hoặc GNOME Remote Desktop chưa mở).`);
      err.code = 'RDP_PORT_UNREACHABLE';
      throw err;
    }
  }

  // Windows Client
  if (platform === 'win32') {
    if (targetPlatform === 'darwin' && cleanPort === 5900) {
      const vncUrl = cleanUser
        ? `vnc://${encodeURIComponent(cleanUser)}@${cleanHost}:${cleanPort}`
        : `vnc://${cleanHost}:${cleanPort}`;
      spawnFn('cmd.exe', ['/c', 'start', '', vncUrl], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, client: 'vnc', target: `${cleanHost}:${cleanPort}` };
    }

    const existingTimer = windowsCmdkeyTimers.get(cleanHost);
    if (existingTimer) {
      clearTimeout(existingTimer);
      windowsCmdkeyTimers.delete(cleanHost);
    }

    // Store credential in Windows Credential Manager for zero-prompt auto-login via mstsc.exe
    if (cleanUser && cleanPass) {
      await execFileFn(
        'cmdkey.exe',
        [`/generic:TERMSRV/${cleanHost}`, `/user:${cleanUser}`, `/pass:${cleanPass}`],
        { timeout: 4000, windowsHide: true }
      ).catch(() => {});
      if (cleanPort !== 3389) {
        await execFileFn(
          'cmdkey.exe',
          [`/generic:TERMSRV/${cleanHost}:${cleanPort}`, `/user:${cleanUser}`, `/pass:${cleanPass}`],
          { timeout: 4000, windowsHide: true }
        ).catch(() => {});
      }
    }

    const mstscArgs = [
      ...(multiMonitor ? ['/multimon'] : (spanMonitors ? ['/span'] : (fullscreen ? ['/f'] : []))),
      `/v:${cleanHost}:${cleanPort}`
    ];
    spawnFn('mstsc.exe', mstscArgs, { detached: true, stdio: 'ignore' }).unref();

    if (cleanUser && cleanPass) {
      const cleanupTimer = setTimeout(() => {
        windowsCmdkeyTimers.delete(cleanHost);
        execFileFn('cmdkey.exe', [`/delete:TERMSRV/${cleanHost}`], { timeout: 4000, windowsHide: true }).catch(() => {});
        if (cleanPort !== 3389) {
          execFileFn('cmdkey.exe', [`/delete:TERMSRV/${cleanHost}:${cleanPort}`], { timeout: 4000, windowsHide: true }).catch(() => {});
        }
      }, 30000);
      if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
      windowsCmdkeyTimers.set(cleanHost, cleanupTimer);
    }

    return {
      ok: true,
      client: 'mstsc.exe',
      target: `${cleanHost}:${cleanPort}`,
      autoLogin: Boolean(cleanUser && cleanPass)
    };
  }

  // macOS Client
  if (platform === 'darwin') {
    if (targetPlatform === 'darwin' || cleanPort === 5900) {
      const auth = cleanUser
        ? `${encodeURIComponent(cleanUser)}${cleanPass ? ':' + encodeURIComponent(cleanPass) : ''}@`
        : '';
      spawnFn('open', [`vnc://${auth}${cleanHost}:${cleanPort}`], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, client: 'macOS Screen Sharing', target: `${cleanHost}:${cleanPort}` };
    }
    const rdpPath = path.join(os.tmpdir(), `tunlink-${crypto.randomBytes(4).toString('hex')}.rdp`);
    const lines = [
      `full address:s:${cleanHost}:${cleanPort}`,
      cleanUser ? `username:s:${cleanUser}` : '',
      'redirectclipboard:i:1'
    ].filter(Boolean);
    fs.writeFileSync(rdpPath, lines.join('\n') + '\n', 'utf8');
    spawnFn('open', [rdpPath], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => { try { fs.unlinkSync(rdpPath); } catch {} }, 60000);
    return { ok: true, client: 'macOS RDP', target: `${cleanHost}:${cleanPort}` };
  }

  // Linux / Ubuntu Client — zero-prompt xfreerdp3 (fallback xfreerdp) with stdin password piping
  const env = linuxGuiEnv();
  const freerdpBin = await findLinuxFreeRdpBin({ execFileFn });
  if (freerdpBin) {
    const useStdin = Boolean(cleanPass);
    const viewerScript = path.resolve(import.meta.dirname, '..', 'desktop', 'linux', 'tunlink-rdp-viewer.py');
    const shouldUseEmbedded = useEmbeddedViewer !== undefined
      ? Boolean(useEmbeddedViewer)
      : (!isMockSpawn && fs.existsSync(viewerScript));
    const resolvedMode = String(
      displayMode ||
      (spanMonitors ? 'span' : (multiMonitor ? 'multimon' : (fullscreen ? 'fullscreen' : (smartSizing ? 'fit' : 'fit'))))
    ).toLowerCase();

    if (shouldUseEmbedded) {
      const viewerArgs = [
        viewerScript,
        '--rdp-bin', freerdpBin,
        '--host', cleanHost,
        '--port', String(cleanPort),
        '--title', cleanTitle,
        '--mode', resolvedMode,
        '--fit-width', String(Math.round(Number(fitWidth) || 0)),
        '--fit-height', String(Math.round(Number(fitHeight) || 0)),
        '--monitors-json', JSON.stringify(Array.isArray(monitorsList) ? monitorsList : [])
      ];
      if (targetNodeId) viewerArgs.push('--target-node-id', String(targetNodeId).trim());
      if (selectedMonitor) viewerArgs.push('--selected-monitor', String(selectedMonitor).trim());
      if (cleanUser) viewerArgs.push('--user', cleanUser);
      if (useStdin) viewerArgs.push('--password-stdin');

      const viewerChild = spawnFn('python3', viewerArgs, {
        detached: true,
        stdio: [useStdin ? 'pipe' : 'ignore', 'ignore', aliveWaitMs > 0 ? 'pipe' : 'ignore'],
        env: { ...env, GDK_BACKEND: 'x11' }
      });
      if (useStdin && viewerChild?.stdin) {
        viewerChild.stdin.on?.('error', () => {});
        viewerChild.stdin.write(`${cleanPass}\n`);
        viewerChild.stdin.end();
      }
      if (aliveWaitMs > 0 && viewerChild && typeof viewerChild.once === 'function') {
        let stderrBuf = '';
        if (viewerChild.stderr && typeof viewerChild.stderr.on === 'function') {
          viewerChild.stderr.on('data', (chunk) => {
            stderrBuf += String(chunk || '');
            if (stderrBuf.length > 1600) stderrBuf = stderrBuf.slice(-1600);
          });
        }
        const sanitizeErr = (raw) => {
          let out = String(raw || '').trim();
          if (cleanPass) out = out.split(cleanPass).join('<redacted>');
          return out.slice(-400);
        };
        const outcome = await new Promise((resolve) => {
          let settled = false;
          const finish = (val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(val);
          };
          const timer = setTimeout(() => finish({ alive: true }), aliveWaitMs);
          viewerChild.once('error', (err) => finish({ alive: false, err }));
          viewerChild.once('exit', (code, signal) => finish({ alive: false, code, signal }));
        });
        if (!outcome.alive) {
          const cleanedStderr = sanitizeErr(stderrBuf || outcome.err?.message || '');
          const err = new Error(
            `RDP Viewer thoát sớm (code=${outcome.code ?? outcome.signal ?? 'error'}) khi kết nối ${cleanHost}:${cleanPort}.${cleanedStderr ? ` ${cleanedStderr}` : ''}`
          );
          err.code = 'RDP_LAUNCH_FAILED';
          err.stderr = cleanedStderr;
          throw err;
        }
      }
      viewerChild?.unref?.();
      return {
        ok: true,
        verified: aliveWaitMs > 0,
        pid: viewerChild?.pid || null,
        client: `tunlink-rdp-viewer (${freerdpBin})`,
        target: `${cleanHost}:${cleanPort}`,
        autoLogin: Boolean(cleanUser && cleanPass),
        stdinAuth: useStdin,
        floatingBar: true
      };
    }

    const args = buildLinuxRdpLaunchArgs({
      host: cleanHost,
      port: cleanPort,
      username: cleanUser,
      password: cleanPass,
      targetName: cleanTitle,
      useStdin,
      multiMonitor,
      spanMonitors,
      fullscreen,
      monitors,
      smartSizing,
      fitWidth,
      fitHeight
    });
    const child = spawnFn(freerdpBin, args, {
      detached: true,
      stdio: [useStdin ? 'pipe' : 'ignore', 'ignore', aliveWaitMs > 0 ? 'pipe' : 'ignore'],
      env
    });
    if (useStdin && child?.stdin) {
      child.stdin.on?.('error', () => {});
      child.stdin.write(`${cleanPass}\n`);
      child.stdin.end();
    }

    if (aliveWaitMs > 0 && child && typeof child.once === 'function') {
      let stderrBuf = '';
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.on('data', (chunk) => {
          stderrBuf += String(chunk || '');
          if (stderrBuf.length > 1600) stderrBuf = stderrBuf.slice(-1600);
        });
      }
      const sanitizeErr = (raw) => {
        let out = String(raw || '').trim();
        if (cleanPass) out = out.split(cleanPass).join('<redacted>');
        return out.slice(-400);
      };
      const outcome = await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };
        const timer = setTimeout(() => finish({ alive: true }), aliveWaitMs);
        child.once('error', (err) => finish({ alive: false, err }));
        child.once('exit', (code, signal) => finish({ alive: false, code, signal }));
      });
      if (!outcome.alive) {
        const cleanedStderr = sanitizeErr(stderrBuf || outcome.err?.message || '');
        const err = new Error(
          `FreeRDP (${freerdpBin}) thoát sớm (code=${outcome.code ?? outcome.signal ?? 'error'}) khi kết nối ${cleanHost}:${cleanPort}.${cleanedStderr ? ` ${cleanedStderr}` : ''}`
        );
        err.code = 'RDP_LAUNCH_FAILED';
        err.stderr = cleanedStderr;
        throw err;
      }
    }

    child?.unref?.();
    return {
      ok: true,
      verified: aliveWaitMs > 0,
      pid: child?.pid || null,
      client: freerdpBin,
      target: `${cleanHost}:${cleanPort}`,
      autoLogin: Boolean(cleanUser && cleanPass),
      stdinAuth: useStdin
    };
  }

  // Optional manual fallback ONLY when explicitly requested from the gear (⚙️) modal
  if (allowRemminaFallback) {
    try {
      await execFileFn('which', ['remmina'], { timeout: 2000 });
      const remPath = path.join(os.tmpdir(), `tunlink-${crypto.randomBytes(4).toString('hex')}.remmina`);
      const proto = targetPlatform === 'darwin' && cleanPort === 5900 ? 'VNC' : 'RDP';
      const remContent = [
        '[remmina]',
        `name=TunLink ${cleanTitle}`,
        `protocol=${proto}`,
        `server=${cleanHost}:${cleanPort}`,
        cleanUser ? `username=${cleanUser}` : '',
        'cert_ignore=1',
        'resolution_mode=2',
        'disableclipboard=0'
      ].filter(Boolean).join('\n') + '\n';
      fs.writeFileSync(remPath, remContent, 'utf8');
      spawnFn('remmina', ['-c', remPath], { detached: true, stdio: 'ignore', env }).unref();
      setTimeout(() => { try { fs.unlinkSync(remPath); } catch {} }, 60000);
      return { ok: true, client: 'remmina', target: `${cleanHost}:${cleanPort}`, autoLogin: false, fallback: true };
    } catch {}
  }

  const err = new Error('Ubuntu chưa cài xfreerdp3 / xfreerdp (FreeRDP) để mở RDP tự động không hỏi mật khẩu. Cài nhanh: sudo apt install -y freerdp3-x11 (hoặc freerdp2-x11).');
  err.code = 'FREERDP_NOT_INSTALLED';
  throw err;
}

/**
 * Generate portable .rdp connection content so any browser client OS can launch Remote Desktop cleanly.
 */
export function buildRdpFileContent({ host, port = 3389, username = '', targetPlatform = '', multiMonitor = false, spanMonitors = false }) {
  const cleanHost = String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
  const cleanPort = Number(port) || (targetPlatform === 'darwin' ? 5900 : 3389);
  const cleanUser = String(username || '').trim();
  if (!cleanHost) throw new Error('Thiếu địa chỉ IP hoặc Tailscale IP của máy đích.');
  const lines = [
    `full address:s:${cleanHost}:${cleanPort}`,
    'screen mode id:i:2',
    multiMonitor ? 'use multimon:i:1' : '',
    spanMonitors ? 'span monitors:i:1' : '',
    'smart sizing:i:1',
    'dynamic resolution:i:1',
    'redirectclipboard:i:1',
    'authentication level:i:2',
    'enablecredsspsupport:i:1',
    'negotiate security layer:i:1',
    cleanUser ? `username:s:${cleanUser}` : '',
    'prompt for credentials:i:1'
  ].filter(Boolean);
  return lines.join('\r\n') + '\r\n';
}

/**
 * Generate a strong random password for unattended remote access (RustDesk / CrossDesk / RDP).
 */
export function generateAutoRemotePassword() {
  return `TL${crypto.randomBytes(6).toString('base64url').slice(0, 10)}`;
}

export function getRdpFilesDir(dataDir) {
  return path.join(String(dataDir || ''), 'rdp');
}

export function sanitizeRdpFileStem(name) {
  const stem = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return stem || 'machine';
}

export function writeRdpConnectionFile({ dataDir, fileName, host, port = 3389, username = '', targetPlatform = '' }) {
  if (!dataDir) throw new Error('Thiếu thư mục dataDir để tạo file .rdp.');
  const rdpDir = getRdpFilesDir(dataDir);
  fs.mkdirSync(rdpDir, { recursive: true });
  const rawName = String(fileName || '').trim();
  const safeBase = sanitizeRdpFileStem(rawName.replace(/\.rdp$/i, ''));
  const finalName = `${safeBase}.rdp`;
  const cleanPort = Number(port) || (targetPlatform === 'darwin' ? 5900 : 3389);
  const content = buildRdpFileContent({ host, port: cleanPort, username, targetPlatform });
  const filePath = path.join(rdpDir, finalName);
  fs.writeFileSync(filePath, content, 'utf8');
  return {
    ok: true,
    filePath,
    fileName: finalName,
    host: String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, ''),
    port: cleanPort,
    username: String(username || '').trim()
  };
}

export async function ensureLocalRdpReady({ config, dataDir, host = '', saveConfig = null, osCredentials = null } = {}) {
  if (!config || typeof config !== 'object') {
    return { ok: false, changed: false, rdpFileReady: false, error: 'Missing config' };
  }
  const defaultPort = process.platform === 'darwin' ? 5900 : 3389;
  let changed = false;
  if (!config.rdpCredentials || typeof config.rdpCredentials !== 'object') {
    config.rdpCredentials = { username: '', password: '', port: defaultPort };
    changed = true;
  }
  if (!Number.isFinite(Number(config.rdpCredentials.port)) || Number(config.rdpCredentials.port) <= 0) {
    config.rdpCredentials.port = defaultPort;
    changed = true;
  }
  if (!config.rdpCredentials.username) {
    const resolvedUser = String(osCredentials?.username || getOsUsername() || '').trim();
    if (resolvedUser) {
      config.rdpCredentials.username = resolvedUser;
      changed = true;
    }
  }
  if (process.platform === 'linux' && !config.rdpCredentials.password) {
    const pw = generateAutoRemotePassword();
    await applyLocalRdpCredentials({
      username: config.rdpCredentials.username,
      password: pw,
      port: Number(config.rdpCredentials.port) || 3389
    }).catch(() => {});
    config.rdpCredentials.password = pw;
    changed = true;
  } else if (process.platform === 'win32' && !config.rdpCredentials.password && osCredentials?.password) {
    config.rdpCredentials.password = String(osCredentials.password);
    changed = true;
  }

  if (changed && typeof saveConfig === 'function') {
    try { saveConfig(config); } catch {}
  }

  const effectiveHost = String(host || '127.0.0.1').trim() || '127.0.0.1';
  const port = Number(config.rdpCredentials.port) || defaultPort;
  const username = String(config.rdpCredentials.username || getOsUsername() || '').trim();
  const fileStem = `tunlink-${sanitizeRdpFileStem(config.nodeName || 'local')}`;
  let fileInfo = null;
  if (dataDir) {
    fileInfo = writeRdpConnectionFile({
      dataDir,
      fileName: `${fileStem}.rdp`,
      host: effectiveHost,
      port,
      username,
      targetPlatform: process.platform
    });
  }

  return {
    ok: true,
    changed,
    username,
    hasPassword: Boolean(config.rdpCredentials.password),
    port,
    host: effectiveHost,
    rdpFileReady: Boolean(fileInfo?.filePath),
    rdpFilePath: fileInfo?.filePath || '',
    rdpFileName: fileInfo?.fileName || ''
  };
}

export function syncPeerRdpFiles({ dataDir, peers = [] } = {}) {
  if (!dataDir) return { ok: false, count: 0, files: [] };
  const list = Array.isArray(peers) ? peers : [];
  const files = [];
  for (const peer of list) {
    if (!peer || typeof peer !== 'object') continue;
    if (peer.platform === 'android') continue;
    const host = String(peer.lanIp || peer.tailscaleIp || '').trim();
    if (!host) continue;
    const targetPlatform = peer.platform || '';
    const port = Number(peer.savedRdp?.port || peer.rdp?.port) || (targetPlatform === 'darwin' ? 5900 : 3389);
    const username = String(peer.savedRdp?.username || peer.rdp?.username || peer.osUser || '').trim();
    const stem = `tunlink-${sanitizeRdpFileStem(peer.nodeName || peer.nodeId || host)}`;
    try {
      const info = writeRdpConnectionFile({
        dataDir,
        fileName: `${stem}.rdp`,
        host,
        port,
        username,
        targetPlatform
      });
      files.push(info);
    } catch {}
  }
  return { ok: true, count: files.length, files };
}

export function notifyIncomingAccessRequestOs({ fromNodeName = 'Máy khác', scopeLabel = 'Điều khiển máy từ xa' } = {}) {
  const title = `TunLink: ${String(fromNodeName || 'Máy khác').slice(0, 80)} xin quyền điều khiển`;
  const body = `Phạm vi: ${String(scopeLabel || 'Điều khiển máy từ xa').slice(0, 120)}. Mở TunLink để Cho phép hoặc Từ chối (60s).`;
  try {
    if (process.platform === 'linux') {
      const child = spawn('notify-send', ['-u', 'critical', '-a', 'TunLink', title, body], {
        detached: true,
        stdio: 'ignore',
        env: linuxGuiEnv()
      });
      child.on('error', () => {});
      child.unref();
      return { ok: true, channel: 'notify-send' };
    }
    if (process.platform === 'darwin') {
      const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const child = spawn('osascript', ['-e', `display notification "${esc(body)}" with title "${esc(title)}"`], {
        detached: true,
        stdio: 'ignore'
      });
      child.on('error', () => {});
      child.unref();
      return { ok: true, channel: 'osascript' };
    }
    if (process.platform === 'win32') {
      const titleB64 = Buffer.from(title, 'utf8').toString('base64');
      const bodyB64 = Buffer.from(body, 'utf8').toString('base64');
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -AssemblyName System.Drawing',
        '$n = New-Object System.Windows.Forms.NotifyIcon',
        '$n.Icon = [System.Drawing.SystemIcons]::Shield',
        '$n.Visible = $true',
        `$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${titleB64}'))`,
        `$b = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${bodyB64}'))`,
        '$n.ShowBalloonTip(8000, $t, $b, [System.Windows.Forms.ToolTipIcon]::Warning)',
        'Start-Sleep -Seconds 9',
        '$n.Dispose()'
      ].join('; ');
      const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.on('error', () => {});
      child.unref();
      return { ok: true, channel: 'powershell-toast' };
    }
  } catch {}
  return { ok: false, channel: 'none' };
}

/**
 * Auto-detect and auto-provision remote access IDs & fixed passwords on this machine
 * so linked swarm peers can connect with 1 click and zero manual entry.
 */
export async function autoProvisionRemoteCredentials({ kind = 'all', config, saveConfig, dataDir = '', host = '', osCredentials = null } = {}) {
  if (!config || typeof config !== 'object') {
    return { ok: false, changed: false, error: 'Missing config' };
  }
  const rawKind = String(kind || 'all').trim().toLowerCase();
  const kinds = rawKind === 'all'
    ? ['rustdesk', 'crossdesk', 'rdp']
    : rawKind === 'remote-tools'
      ? ['rdp']
      : [rawKind];

  let changed = false;
  let rdInfo = null;
  let cdInfo = null;
  let rdpReadyInfo = null;

  if (kinds.includes('rustdesk')) {
    config.rustdesk = config.rustdesk && typeof config.rustdesk === 'object'
      ? config.rustdesk
      : { id: '', password: '' };
    let rd = await detectRustDesk(config, true).catch(() => ({ installed: false, id: '' }));
    if (rd.id && !config.rustdesk.id) {
      config.rustdesk.id = rd.id;
      changed = true;
    }
    if (rd.installed && !config.rustdesk.password) {
      const pw = generateAutoRemotePassword();
      await applyLocalRustDeskPassword(pw).catch(() => {});
      config.rustdesk.password = pw;
      changed = true;
      if (!config.rustdesk.id) {
        rd = await detectRustDesk(config, true).catch(() => rd);
        if (rd.id) config.rustdesk.id = rd.id;
      }
    }
    rdInfo = {
      installed: Boolean(rd.installed),
      id: config.rustdesk.id || rd.id || '',
      hasPassword: Boolean(config.rustdesk.password)
    };
  }

  if (kinds.includes('crossdesk')) {
    config.crossdesk = config.crossdesk && typeof config.crossdesk === 'object'
      ? config.crossdesk
      : { id: '', password: '', directPort: 52888, serverHost: '', serverPort: 9099, webUrl: 'https://web.crossdesk.cn/' };
    const cd = await detectCrossDesk(config, true).catch(() => ({ installed: false, id: '', directPort: 52888 }));
    if (cd.id && !config.crossdesk.id) {
      config.crossdesk.id = cd.id;
      changed = true;
    }
    if (cd.installed && !config.crossdesk.password) {
      const detectedPw = String(cd.detectedPassword || cd.password || '').trim();
      config.crossdesk.password = detectedPw || generateCrossDeskPassword();
      changed = true;
    }
    cdInfo = {
      installed: Boolean(cd.installed),
      id: config.crossdesk.id || cd.id || '',
      hasPassword: Boolean(config.crossdesk.password),
      directPort: Number(config.crossdesk.directPort) || cd.directPort || 52888,
      webUrl: normalizeCrossDeskWebUrl(config.crossdesk.webUrl || cd.webUrl)
    };
  }

  if (kinds.includes('rdp')) {
    if (dataDir) {
      rdpReadyInfo = await ensureLocalRdpReady({ config, dataDir, host, saveConfig, osCredentials }).catch(() => null);
      if (rdpReadyInfo?.changed) changed = true;
    } else {
      config.rdpCredentials = config.rdpCredentials && typeof config.rdpCredentials === 'object'
        ? config.rdpCredentials
        : { username: getOsUsername(), password: '', port: process.platform === 'darwin' ? 5900 : 3389 };
      if (!config.rdpCredentials.username) {
        const u = getOsUsername();
        if (u) {
          config.rdpCredentials.username = u;
          changed = true;
        }
      }
      if (process.platform === 'linux' && !config.rdpCredentials.password) {
        const pw = generateAutoRemotePassword();
        await applyLocalRdpCredentials({
          username: config.rdpCredentials.username,
          password: pw,
          port: Number(config.rdpCredentials.port) || 3389
        }).catch(() => {});
        config.rdpCredentials.password = pw;
        changed = true;
      }
    }
  }

  if (changed && typeof saveConfig === 'function') {
    try { saveConfig(config); } catch {}
  }

  return {
    ok: true,
    changed,
    rustdesk: rdInfo || {
      installed: Boolean(config.rustdesk?.id || config.rustdesk?.password),
      id: config.rustdesk?.id || '',
      hasPassword: Boolean(config.rustdesk?.password)
    },
    crossdesk: cdInfo || {
      installed: Boolean(config.crossdesk?.id || config.crossdesk?.password),
      id: config.crossdesk?.id || '',
      hasPassword: Boolean(config.crossdesk?.password),
      directPort: Number(config.crossdesk?.directPort) || 52888,
      webUrl: normalizeCrossDeskWebUrl(config.crossdesk?.webUrl)
    },
    rdp: {
      username: config.rdpCredentials?.username || getOsUsername() || '',
      hasPassword: Boolean(config.rdpCredentials?.password),
      port: Number(config.rdpCredentials?.port) || (process.platform === 'darwin' ? 5900 : 3389),
      rdpFileReady: Boolean(rdpReadyInfo?.rdpFileReady),
      rdpFileName: rdpReadyInfo?.rdpFileName || ''
    }
  };
}
