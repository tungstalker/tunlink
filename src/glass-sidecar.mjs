import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const GLASS_DEFAULT_HTTP_PORT = 8080;
export const GLASS_DEFAULT_HTTPS_PORT = 443;

let cachedGlassStatus = { at: 0, key: '', data: null };

export function invalidateGlassCache() {
  cachedGlassStatus = { at: 0, key: '', data: null };
}

function defaultCheckPort(port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const p = Number(port);
    if (!Number.isFinite(p) || p <= 0 || p > 65535) return resolve(false);
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const sock = net.createConnection({ host: '127.0.0.1', port: p });
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      done(false);
    }, Math.max(100, Number(timeoutMs) || 350));
    sock.once('connect', () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      done(true);
    });
    sock.once('error', () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      done(false);
    });
  });
}

export function buildGlassLinuxSystemdUnit({ binPath, hasNvidiaGpu = false, httpPort = GLASS_DEFAULT_HTTP_PORT } = {}) {
  const cleanBin = String(binPath || '').trim() || 'glass';
  const binDir = path.posix.dirname(cleanBin.replace(/\\/g, '/'));
  const port = Number(httpPort) > 0 && Number(httpPort) <= 65535 ? Number(httpPort) : GLASS_DEFAULT_HTTP_PORT;
  const lines = [
    '[Unit]',
    'Description=Glass Remote Desktop Host (TunLink Sidecar)',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(binDir && binDir !== '.' ? [`Environment=PATH=${binDir}:/usr/local/bin:/usr/bin:/bin`] : []),
    ...(hasNvidiaGpu ? ['Environment=GLASS_ENCODER=nvenc'] : []),
    `ExecStart=${cleanBin} --bind 0.0.0.0 --http-port ${port}`,
    'Restart=on-failure',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ];
  return lines.join('\n');
}

export function buildGlassInstallPlan({ platform = process.platform, hasNvidiaGpu = false } = {}) {
  if (platform === 'win32') {
    return {
      platform: 'win32',
      command: 'irm https://glassdesk.dev/install.ps1 | iex',
      encoder: hasNvidiaGpu ? 'nvenc' : 'software',
      serviceKind: 'windows-service'
    };
  }
  if (platform === 'darwin') {
    return {
      platform: 'darwin',
      command: 'curl -fsSL https://glassdesk.dev | sh',
      encoder: 'videotoolbox',
      serviceKind: 'launchagent'
    };
  }
  return {
    platform: 'linux',
    command: 'curl -fsSL https://glassdesk.dev | sh',
    encoder: hasNvidiaGpu ? 'nvenc' : 'software',
    serviceKind: 'systemd-user'
  };
}

export async function findGlassBinary({
  platform = process.platform,
  homeDir = os.homedir(),
  fsMod = fs,
  execFileFn = execFileAsync
} = {}) {
  const candidates = platform === 'win32'
    ? [
        path.join(homeDir, '.glass', 'bin', 'glass.exe'),
        path.join(homeDir, '.glass', 'glass.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Glass', 'glass.exe')
      ]
    : [
        path.join(homeDir, '.glass', 'bin', 'glass'),
        path.join(homeDir, '.local', 'bin', 'glass'),
        path.join(homeDir, '.glass', 'glass'),
        '/usr/local/bin/glass',
        '/opt/homebrew/bin/glass',
        '/usr/bin/glass'
      ];
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fsMod.existsSync(c)) return c;
    } catch {}
  }
  try {
    const probe = platform === 'win32' ? 'where' : 'which';
    const env = platform === 'win32'
      ? process.env
      : { ...process.env, PATH: `${path.join(homeDir, '.local', 'bin')}:${path.join(homeDir, '.glass', 'bin')}:${process.env.PATH || ''}` };
    const { stdout } = await execFileFn(probe, ['glass'], { timeout: 2000, env });
    const first = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) return first;
  } catch {}
  return '';
}

export function buildGlassUrl({ host = '', port = GLASS_DEFAULT_HTTP_PORT, hasHttps443 = false, scheme = 'https' } = {}) {
  const cleanHost = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!cleanHost) return '';
  const proto = String(scheme || 'https').toLowerCase() === 'http' ? 'http' : 'https';
  const hostPart = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
  if (hasHttps443 || (proto === 'https' && Number(port) === GLASS_DEFAULT_HTTPS_PORT)) {
    return `https://${hostPart}/`;
  }
  const cleanPort = Number(port) > 0 && Number(port) <= 65535 ? Number(port) : GLASS_DEFAULT_HTTP_PORT;
  return `${proto}://${hostPart}:${cleanPort}/`;
}

export function probeGlassHttpEndpoint(baseUrl, { timeoutMs = 1800 } = {}) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(String(baseUrl || '').trim());
    } catch {
      return resolve({ ok: false, status: 0, server: '', reason: 'URL Glass không hợp lệ' });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return resolve({ ok: false, status: 0, server: '', reason: `Giao thức không hỗ trợ: ${parsed.protocol}` });
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const ms = Math.max(250, Number(timeoutMs) || 1800);
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const req = mod.request(
      parsed,
      {
        method: 'GET',
        timeout: ms,
        ...(parsed.protocol === 'https:' ? { rejectUnauthorized: false } : {}),
        headers: { 'User-Agent': 'TunLink-GlassProbe/1.0', Accept: 'text/html,*/*' }
      },
      (resp) => {
        const status = Number(resp.statusCode) || 0;
        const server = String(resp.headers?.server || '').trim();
        let bytesRead = 0;
        const chunks = [];
        const finish = () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (status === 200 && /glass-config|glassdesk/i.test(body)) {
            done({ ok: true, status, server });
          } else if (status === 200) {
            done({ ok: false, status, server, reason: 'Phản hồi HTTP 200 nhưng không phải giao diện Glass' });
          } else {
            done({ ok: false, status, server, reason: `HTTP ${status || 'error'}${server ? ` (${server})` : ''}` });
          }
          try { resp.destroy(); } catch {}
        };
        resp.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || '');
          const remaining = 4096 - bytesRead;
          if (remaining > 0) {
            chunks.push(buf.subarray(0, remaining));
            bytesRead += Math.min(buf.length, remaining);
          }
          if (bytesRead >= 4096) finish();
        });
        resp.on('end', finish);
        resp.on('error', (err) => done({ ok: false, status, server, reason: err?.message || 'Lỗi đọc phản hồi' }));
      }
    );
    req.on('timeout', () => {
      try { req.destroy(); } catch {}
      done({ ok: false, status: 0, server: '', reason: `Timeout (${ms}ms)` });
    });
    req.on('error', (err) => {
      done({ ok: false, status: 0, server: '', reason: err?.message || 'Lỗi kết nối HTTP' });
    });
    req.end();
  });
}

export async function inspectLinuxGlassSockets({ execFileFn = execFileAsync } = {}) {
  const ports = [];
  const bindAddrs = [];
  const allOccupiedPorts = [];
  let ssSucceeded = false;
  try {
    const { stdout } = await execFileFn('ss', ['-tlnp'], { timeout: 2000 });
    ssSucceeded = true;
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 4 || parts[0] !== 'LISTEN') continue;
      const localAddr = parts[3] || '';
      const m = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(localAddr);
      if (!m) continue;
      const addr = (m[1] || m[2] || '').trim().toLowerCase();
      const p = Number(m[3]);
      if (p > 0 && p <= 65535 && !allOccupiedPorts.includes(p)) allOccupiedPorts.push(p);
      if (!/glass/i.test(line)) continue;
      if (p > 0 && p <= 65535 && !ports.includes(p)) ports.push(p);
      if (addr && !bindAddrs.includes(addr)) bindAddrs.push(addr);
    }
  } catch {}
  const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === 'localhost';
  const loopbackOnly = bindAddrs.length > 0 && bindAddrs.every(isLoopback);
  return { ports, bindAddrs, loopbackOnly, ssSucceeded, allOccupiedPorts };
}

export async function detectGlass({
  lanIp = '',
  tailscaleIp = '',
  hasNvidiaGpu = false,
  force = false,
  platform = process.platform,
  homeDir = os.homedir(),
  fsMod = fs,
  execFileFn = execFileAsync,
  checkPortFn = defaultCheckPort,
  probeGlassHttpFn = null
} = {}) {
  const cacheKey = `${platform}|${tailscaleIp}|${lanIp}|${hasNvidiaGpu ? 1 : 0}`;
  if (!force && cachedGlassStatus.data && cachedGlassStatus.key === cacheKey && Date.now() - cachedGlassStatus.at < 10_000) {
    return cachedGlassStatus.data;
  }

  const encoder = platform === 'darwin' ? 'videotoolbox' : (hasNvidiaGpu ? 'nvenc' : 'software');
  const binPath = await findGlassBinary({ platform, homeDir, fsMod, execFileFn });
  let port = GLASS_DEFAULT_HTTP_PORT;
  let serviceActive = false;
  let statusJson = null;

  if (binPath) {
    try {
      const { stdout } = await execFileFn(binPath, ['status', '--json'], { timeout: 2500 });
      const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
      if (parsed && typeof parsed === 'object') {
        statusJson = parsed;
        const nested = parsed.status && typeof parsed.status === 'object' ? parsed.status : {};
        if (
          parsed.running === true ||
          parsed.active === true ||
          parsed.status === 'running' ||
          parsed.remote_ready === true ||
          nested.running === true ||
          nested.active === true
        ) {
          serviceActive = true;
        }
        const p = Number(
          parsed.port || parsed.httpPort || parsed.httpsPort ||
          nested.port || nested.http_port || nested.https_port
        );
        if (Number.isFinite(p) && p > 0 && p <= 65535) port = p;
      }
    } catch {}
  }

  const sockInfo = platform === 'linux'
    ? await inspectLinuxGlassSockets({ execFileFn })
    : { ports: [], bindAddrs: [], loopbackOnly: false, ssSucceeded: false, allOccupiedPorts: [] };
  if (sockInfo.ports.length > 0 && !sockInfo.ports.includes(port)) {
    port = sockInfo.ports.includes(443) ? 443 : (sockInfo.ports.includes(8080) ? 8080 : sockInfo.ports[0]);
  }

  const [p443, p8080, pCustom] = await Promise.all([
    checkPortFn(GLASS_DEFAULT_HTTPS_PORT, 300).catch(() => false),
    checkPortFn(GLASS_DEFAULT_HTTP_PORT, 300).catch(() => false),
    port !== GLASS_DEFAULT_HTTPS_PORT && port !== GLASS_DEFAULT_HTTP_PORT
      ? checkPortFn(port, 300).catch(() => false)
      : Promise.resolve(false)
  ]);

  const effectivePort = p443
    ? GLASS_DEFAULT_HTTPS_PORT
    : (sockInfo.ports.length > 0 ? port : (pCustom ? port : GLASS_DEFAULT_HTTP_PORT));

  let verifiedTcp = p443 || p8080 || pCustom;
  if (platform === 'linux' && sockInfo.ssSucceeded && sockInfo.ports.length === 0 && !serviceActive) {
    verifiedTcp = false;
  } else if (
    sockInfo.ports.length === 0 &&
    !serviceActive &&
    !sockInfo.ssSucceeded &&
    verifiedTcp &&
    (typeof probeGlassHttpFn === 'function' || checkPortFn === defaultCheckPort)
  ) {
    const prober = typeof probeGlassHttpFn === 'function' ? probeGlassHttpFn : probeGlassHttpEndpoint;
    const probeUrl = p443 ? 'https://127.0.0.1/' : `http://127.0.0.1:${effectivePort}/`;
    const probeRes = await prober(probeUrl, { timeoutMs: 1200 }).catch(() => ({ ok: false }));
    verifiedTcp = Boolean(probeRes?.ok);
  }

  const online = Boolean((binPath || sockInfo.ports.length > 0) && (serviceActive || sockInfo.ports.length > 0 || verifiedTcp));
  const preferredHost = String(tailscaleIp || lanIp || '').trim();
  const rawNestedUrl = String(statusJson?.url || statusJson?.status?.tailscale_url || statusJson?.status?.url || '').trim();
  const nestedIsLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[?::1\]?)(:\d+)?(\/|$)/i.test(rawNestedUrl);
  const usableNestedUrl = rawNestedUrl && (!nestedIsLoopback || !preferredHost) ? rawNestedUrl : '';
  const url = online
    ? (usableNestedUrl || buildGlassUrl({ host: preferredHost || '127.0.0.1', port: effectivePort, hasHttps443: p443, scheme: p443 ? 'https' : 'http' }))
    : '';

  let diagnostic = '';
  if (!binPath && sockInfo.ports.length === 0) {
    diagnostic = 'Chưa cài Glass (glassdesk.dev).';
  } else if (!online) {
    const portConflict = platform === 'linux' && sockInfo.ssSucceeded && sockInfo.allOccupiedPorts.includes(GLASS_DEFAULT_HTTP_PORT) && !sockInfo.ports.includes(GLASS_DEFAULT_HTTP_PORT);
    const prob = Array.isArray(statusJson?.remote_problems) ? statusJson.remote_problems[0] : '';
    if (portConflict) {
      diagnostic = `Đã cài Glass (${binPath || 'detected'}) nhưng dịch vụ chưa chạy (cổng 8080 đang bị dịch vụ khác chiếm).`;
    } else {
      diagnostic = `Đã cài Glass (${binPath || 'detected'}) nhưng dịch vụ chưa chạy${prob ? `: ${prob}` : ''}.`;
    }
  } else if (sockInfo.loopbackOnly) {
    diagnostic = `Glass đang chạy ở cổng ${effectivePort} nhưng chỉ bind 127.0.0.1 — chưa mở LAN/Tailscale (chạy với --bind 0.0.0.0 hoặc bật Tailscale).`;
  }

  const result = {
    installed: Boolean(binPath || sockInfo.ports.length > 0),
    online,
    binPath,
    port: effectivePort,
    url,
    encoder,
    bindAddrs: sockInfo.bindAddrs,
    loopbackOnly: sockInfo.loopbackOnly,
    diagnostic,
    serviceActive: Boolean(serviceActive || sockInfo.ports.length > 0 || verifiedTcp)
  };
  cachedGlassStatus = { at: Date.now(), key: cacheKey, data: result };
  return result;
}

export async function ensureGlassServiceHealed({
  hasNvidiaGpu = false,
  platform = process.platform,
  homeDir = os.homedir(),
  fsMod = fs,
  execFileFn = execFileAsync,
  waitMs = 1200
} = {}) {
  if (platform !== 'linux') {
    return { ok: false, installed: false, healed: false, active: false, binPath: '' };
  }
  const binPath = await findGlassBinary({ platform, homeDir, fsMod, execFileFn });
  if (!binPath) {
    return { ok: false, installed: false, healed: false, active: false, binPath: '' };
  }
  const unitDir = path.join(homeDir, '.config', 'systemd', 'user');
  const unitPath = path.join(unitDir, 'glass.service');
  let existingUnit = '';
  try {
    if (fsMod.existsSync(unitPath)) existingUnit = String(fsMod.readFileSync(unitPath, 'utf8') || '');
  } catch {}

  let active = false;
  try {
    const st = await execFileFn('systemctl', ['--user', 'is-active', 'glass.service'], { timeout: 3000 });
    active = String(st?.stdout || '').trim() === 'active';
  } catch {}

  const sockInfo = await inspectLinuxGlassSockets({ execFileFn });
  const port8080Conflict = sockInfo.ssSucceeded && sockInfo.allOccupiedPorts.includes(GLASS_DEFAULT_HTTP_PORT) && !sockInfo.ports.includes(GLASS_DEFAULT_HTTP_PORT);
  let httpPort = GLASS_DEFAULT_HTTP_PORT;
  if (port8080Conflict) {
    const fallbackPorts = [8088, 8089, 18080, 18081];
    httpPort = fallbackPorts.find((p) => !sockInfo.allOccupiedPorts.includes(p)) || 8088;
  }

  const brokenUnit = !existingUnit || existingUnit.includes('service-run') || (!active && httpPort !== GLASS_DEFAULT_HTTP_PORT && existingUnit.includes('--http-port 8080'));
  if (!brokenUnit && active) {
    return { ok: true, installed: true, healed: false, active: true, binPath, httpPort };
  }

  try {
    const unitBody = buildGlassLinuxSystemdUnit({ binPath, hasNvidiaGpu, httpPort });
    fsMod.mkdirSync(unitDir, { recursive: true });
    fsMod.writeFileSync(unitPath, unitBody, 'utf8');
  } catch (err) {
    return { ok: false, installed: true, healed: false, active: false, binPath, error: err?.message || 'write unit failed' };
  }

  await execFileFn('systemctl', ['--user', 'daemon-reload'], { timeout: 5000 }).catch(() => {});
  await execFileFn('systemctl', ['--user', 'enable', '--now', 'glass.service'], { timeout: 8000 }).catch(() => {});
  await execFileFn('systemctl', ['--user', 'restart', 'glass.service'], { timeout: 8000 }).catch(() => {});
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  invalidateGlassCache();
  try {
    const st = await execFileFn('systemctl', ['--user', 'is-active', 'glass.service'], { timeout: 3000 });
    active = String(st?.stdout || '').trim() === 'active';
  } catch {
    active = false;
  }
  return { ok: active, installed: true, healed: true, active, binPath, httpPort };
}

export async function installGlassOnThisMachine({
  hasNvidiaGpu = false,
  platform = process.platform,
  homeDir = os.homedir(),
  fsMod = fs,
  execFileFn = execFileAsync
} = {}) {
  const plan = buildGlassInstallPlan({ platform, hasNvidiaGpu });

  if (platform === 'win32') {
    await execFileFn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', plan.command],
      { timeout: 180_000, windowsHide: true }
    );
    invalidateGlassCache();
    const binPath = await findGlassBinary({ platform, homeDir, fsMod, execFileFn });
    return {
      ok: true,
      installed: Boolean(binPath),
      binPath,
      encoder: plan.encoder,
      serviceActive: Boolean(binPath),
      message: 'Đã cài Glass (glassdesk.dev) trên Windows!'
    };
  }

  // Linux & macOS share official installer script
  await execFileFn('sh', ['-c', plan.command], { timeout: 180_000 });
  invalidateGlassCache();
  const binPath = (await findGlassBinary({ platform, homeDir, fsMod, execFileFn })) || path.join(homeDir, '.glass', 'glass');
  let serviceActive = false;

  if (platform === 'linux') {
    const unitDir = path.join(homeDir, '.config', 'systemd', 'user');
    const unitPath = path.join(unitDir, 'glass.service');
    const unitBody = buildGlassLinuxSystemdUnit({ binPath, hasNvidiaGpu });
    fsMod.mkdirSync(unitDir, { recursive: true });
    fsMod.writeFileSync(unitPath, unitBody, 'utf8');
    await execFileFn('systemctl', ['--user', 'daemon-reload'], { timeout: 5000 }).catch(() => {});
    await execFileFn('systemctl', ['--user', 'enable', '--now', 'glass.service'], { timeout: 8000 }).catch(() => {});
    const st = await execFileFn('systemctl', ['--user', 'is-active', 'glass.service'], { timeout: 3000 }).catch(() => ({ stdout: '' }));
    serviceActive = String(st?.stdout || '').trim() === 'active';
    invalidateGlassCache();
    return {
      ok: true,
      installed: true,
      binPath,
      encoder: plan.encoder,
      unitPath,
      serviceActive,
      message: `Đã cài Glass (${plan.encoder}) và cấu hình systemd user service glass.service!`
    };
  }

  // macOS LaunchAgent / service install
  try {
    await execFileFn(binPath, ['service', 'install'], { timeout: 15_000 });
    serviceActive = true;
  } catch {
    try {
      const agentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
      const plistPath = path.join(agentsDir, 'dev.glassdesk.glass.plist');
      fsMod.mkdirSync(agentsDir, { recursive: true });
      const plist = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        '<key>Label</key><string>dev.glassdesk.glass</string>',
        `<key>ProgramArguments</key><array><string>${binPath}</string><string>service-run</string></array>`,
        '<key>RunAtLoad</key><true/>',
        '<key>KeepAlive</key><true/>',
        '</dict></plist>',
        ''
      ].join('\n');
      fsMod.writeFileSync(plistPath, plist, 'utf8');
      await execFileFn('launchctl', ['load', '-w', plistPath], { timeout: 5000 }).catch(() => {});
      serviceActive = true;
    } catch {}
  }

  invalidateGlassCache();
  return {
    ok: true,
    installed: true,
    binPath,
    encoder: plan.encoder,
    serviceActive,
    message: 'Đã cài Glass (VideoToolbox) trên macOS!'
  };
}

export async function rotateGlassCredentials({
  platform = process.platform,
  homeDir = os.homedir(),
  fsMod = fs,
  execFileFn = execFileAsync
} = {}) {
  const binPath = await findGlassBinary({ platform, homeDir, fsMod, execFileFn });
  if (!binPath) {
    return { ok: true, rotated: false, skipped: true, reason: 'glass_not_installed' };
  }
  const glassDir = path.join(homeDir, '.glass');
  const tokenPath = path.join(glassDir, 'tunlink-token');
  const nextToken = crypto.randomBytes(24).toString('hex');
  try {
    fsMod.mkdirSync(glassDir, { recursive: true, mode: 0o700 });
    fsMod.writeFileSync(tokenPath, `${nextToken}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    return { ok: false, rotated: false, error: err?.message || 'failed to write glass token' };
  }
  let restarted = false;
  if (platform === 'linux') {
    await execFileFn('systemctl', ['--user', 'restart', 'glass.service'], { timeout: 6000 })
      .then(() => { restarted = true; })
      .catch(() => {});
  } else if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    await execFileFn('launchctl', ['kickstart', '-k', `gui/${uid}/dev.glassdesk.glass`], { timeout: 6000 })
      .then(() => { restarted = true; })
      .catch(() => {});
  }
  invalidateGlassCache();
  return { ok: true, rotated: true, restarted, tokenPath };
}

export async function createGlassRemoteMagicLink({
  duration = '24h',
  platform = process.platform,
  homeDir = os.homedir(),
  fsMod = fs,
  execFileFn = execFileAsync
} = {}) {
  const cleanDuration = /^\d+[mhd]$/i.test(String(duration || '').trim())
    ? String(duration).trim().toLowerCase()
    : '24h';
  const binPath = await findGlassBinary({ platform, homeDir, fsMod, execFileFn });
  if (!binPath) {
    return { ok: false, error: 'Chưa cài Glass trên máy này.' };
  }
  try {
    const { stdout } = await execFileFn(binPath, ['link', '--for', cleanDuration, '--json'], { timeout: 10_000 });
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
    const url = String(parsed?.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: 'Glass không trả về link WebRTC hợp lệ.' };
    }
    return {
      ok: true,
      url,
      linkExpires: parsed?.link_expires || null,
      grantSecs: Number(parsed?.grant_secs) || 0,
      summary: String(parsed?.summary || ''),
      remoteWebRtc: true
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err?.stderr || err?.message || 'Không tạo được link Glass WebRTC.').trim().slice(0, 300)
    };
  }
}
