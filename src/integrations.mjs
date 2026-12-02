import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let cachedRustDeskBin = undefined;
let cachedRustDeskStatus = { at: 0, data: null };
let cachedTailscaleBin = undefined;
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
export async function findRustDeskBinary(force = false) {
  if (!force && cachedRustDeskBin !== undefined) return cachedRustDeskBin;
  const candidates = ['rustdesk'];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files\\RustDesk\\rustdesk.exe',
      'C:\\Program Files (x86)\\RustDesk\\rustdesk.exe',
      path.join(localApp, 'RustDesk', 'rustdesk.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/RustDesk.app/Contents/MacOS/RustDesk');
  } else {
    candidates.push('/usr/bin/rustdesk', '/usr/local/bin/rustdesk');
  }

  for (const bin of candidates) {
    if (bin !== 'rustdesk' && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['--version'], { timeout: 3000, windowsHide: true });
      cachedRustDeskBin = bin;
      return bin;
    } catch {
      if (bin !== 'rustdesk' && fs.existsSync(bin)) {
        cachedRustDeskBin = bin;
        return bin;
      }
    }
  }
  cachedRustDeskBin = null;
  return null;
}

export async function detectRustDesk(config, force = false) {
  const now = Date.now();
  if (!force && cachedRustDeskStatus.data && now - cachedRustDeskStatus.at < 20000) {
    return {
      ...cachedRustDeskStatus.data,
      id: config?.rustdesk?.id || cachedRustDeskStatus.data.id || '',
      hasPassword: Boolean(config?.rustdesk?.password)
    };
  }

  const bin = await findRustDeskBinary(force);
  let detectedId = config?.rustdesk?.id || '';
  if (bin && !detectedId) {
    try {
      const { stdout } = await execFileAsync(bin, ['--get-id'], { timeout: 3500, windowsHide: true });
      const clean = stdout.trim().split(/\r?\n/).pop()?.trim() || '';
      if (/^[0-9a-zA-Z_-]{6,20}$/.test(clean)) {
        detectedId = clean;
      }
    } catch {
      // rustdesk service may not have generated ID yet
    }
  }

  const data = {
    installed: Boolean(bin),
    binPath: bin || null,
    id: detectedId,
    hasPassword: Boolean(config?.rustdesk?.password),
    installCmd:
      process.platform === 'win32'
        ? 'winget install -e --id RustDesk.RustDesk'
        : process.platform === 'darwin'
        ? 'brew install --cask rustdesk'
        : 'wget -O /tmp/rustdesk.deb https://github.com/rustdesk/rustdesk/releases/latest/download/rustdesk-1.3.7-x86_64.deb && sudo apt install -y /tmp/rustdesk.deb',
    downloadUrl: 'https://rustdesk.com/download'
  };
  cachedRustDeskStatus = { at: now, data };
  return data;
}

export async function launchRustDeskConnect({ targetId = '', directHost = '', password = '' }) {
  const bin = await findRustDeskBinary(true);
  if (!bin) {
    throw new Error(
      process.platform === 'win32'
        ? 'Máy này chưa cài RustDesk. Bấm nút "⬇️ Cài RustDesk" hoặc chạy: winget install -e --id RustDesk.RustDesk'
        : process.platform === 'darwin'
        ? 'Máy Mac này chưa cài RustDesk. Chạy: brew install --cask rustdesk'
        : 'Máy Ubuntu này chưa cài RustDesk. Tải từ https://rustdesk.com/download'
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

export async function installRustDeskOnThisMachine() {
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', 'cmd', '/k', 'winget install -e --id RustDesk.RustDesk --accept-package-agreements --accept-source-agreements'], {
      detached: true,
      stdio: 'ignore'
    }).unref();
    return { ok: true, message: 'Đã mở cửa sổ cài đặt RustDesk (winget). Cài xong bấm làm mới để TunLink tự nhận!' };
  }
  if (process.platform === 'darwin') {
    return { ok: false, error: 'Trên macOS hãy chạy trong Terminal: brew install --cask rustdesk (hoặc tải tại https://rustdesk.com/download)' };
  }
  return { ok: false, error: 'Trên Ubuntu hãy tải bản .deb mới nhất tại https://github.com/rustdesk/rustdesk/releases rồi chạy: sudo apt install ./rustdesk-*.deb' };
}

// =========================================================
// 2. Tailscale VPN Mesh Integration (Windows / Ubuntu / macOS)
// =========================================================
export async function findTailscaleBinary(force = false) {
  if (!force && cachedTailscaleBin !== undefined) return cachedTailscaleBin;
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
      cachedTailscaleBin = bin;
      return bin;
    } catch {}
  }
  cachedTailscaleBin = null;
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
