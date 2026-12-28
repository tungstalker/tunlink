import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';
import { ROOT_DIR } from './config.mjs';

const execFileAsync = promisify(execFile);

let cachedCloudflared = null;

export function clearCloudflaredCache() {
  cachedCloudflared = null;
}

export function getCloudflaredCandidates(
  platform = process.platform,
  homeDir = os.homedir(),
  rootDir = ROOT_DIR,
  localAppData = process.env.LOCALAPPDATA || ''
) {
  const pJoin = platform === 'win32' ? path.win32.join : path.posix.join;
  const localBinName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const candidates = [
    pJoin(rootDir, 'data', 'bin', localBinName),
    pJoin(rootDir, '.cloudflared', localBinName),
    'cloudflared'
  ];
  if (platform === 'win32') {
    candidates.push(
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe'
    );
    if (localAppData) {
      candidates.push(pJoin(localAppData, 'cloudflared', 'cloudflared.exe'));
    }
  } else {
    candidates.push(
      pJoin(homeDir, '.local', 'bin', 'cloudflared'),
      '/usr/local/bin/cloudflared',
      '/opt/homebrew/bin/cloudflared',
      '/usr/bin/cloudflared'
    );
  }
  return [...new Set(candidates.filter(Boolean))];
}

export async function findCloudflared() {
  if (cachedCloudflared) return cachedCloudflared;
  const candidates = getCloudflaredCandidates();
  const env = getEnhancedEnv();

  for (const bin of candidates) {
    if (bin !== 'cloudflared' && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['--version'], { timeout: 3000, windowsHide: true, env });
      cachedCloudflared = bin;
      return bin;
    } catch {
      // try next
    }
  }
  return null;
}

function parseCloudflaredTunnelList(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*\{"level":/i.test(l));
  const raw = lines.join('\n');
  const idx = raw.indexOf('[');
  if (idx < 0) return [];
  try {
    const parsed = JSON.parse(raw.slice(idx));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function setupCloudflareNamedDomain({
  domain,
  tunnelName = 'tunlink-hub',
  httpPort = 48788,
  allowInteractiveLogin = true
} = {}) {
  const cleanDomain = String(domain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .toLowerCase();

  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(cleanDomain)) {
    throw new Error(`Tên miền Cloudflare không hợp lệ: "${domain || ''}"`);
  }

  const cleanTunnelName = String(tunnelName || 'tunlink-hub').trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,48}$/i.test(cleanTunnelName)) {
    throw new Error(`Tên Cloudflare Tunnel không hợp lệ: "${tunnelName}"`);
  }

  const portNum = Math.max(1, Math.min(65535, Math.round(Number(httpPort) || 48788)));
  const bin = await findCloudflared();
  if (!bin) {
    throw new Error('Chưa cài cloudflared trên máy này.');
  }

  const cfDir = path.join(os.homedir(), '.cloudflared');
  if (!fs.existsSync(cfDir)) {
    fs.mkdirSync(cfDir, { recursive: true });
  }
  const certPath = path.join(cfDir, 'cert.pem');

  if (!fs.existsSync(certPath)) {
    if (allowInteractiveLogin) {
      try {
        await execFileAsync(bin, ['tunnel', 'login'], { timeout: 120000, windowsHide: false });
      } catch {
        // User may still be finishing browser auth or closed window
      }
    }
    if (!fs.existsSync(certPath)) {
      return {
        ok: false,
        needsCloudflareLogin: true,
        domain: cleanDomain,
        tunnelName: cleanTunnelName,
        message: 'Chưa hoàn tất đăng nhập Cloudflare trên trình duyệt (thiếu cert.pem). Hãy bấm Authorize trên trình duyệt vừa mở rồi thử lại.'
      };
    }
  }

  const listTunnels = async () => {
    try {
      const { stdout } = await execFileAsync(bin, ['tunnel', 'list', '--output', 'json'], {
        timeout: 20000,
        windowsHide: true
      });
      return parseCloudflaredTunnelList(stdout);
    } catch {
      return [];
    }
  };

  const findActiveNamed = (list) =>
    list.find(
      (t) =>
        t &&
        String(t.name || '').toLowerCase() === cleanTunnelName.toLowerCase() &&
        (!t.deleted_at || String(t.deleted_at).startsWith('0001-'))
    );

  let existing = findActiveNamed(await listTunnels());
  if (!existing) {
    await execFileAsync(bin, ['tunnel', 'create', cleanTunnelName], {
      timeout: 30000,
      windowsHide: true
    });
    existing = findActiveNamed(await listTunnels());
  }

  if (!existing?.id) {
    throw new Error(`Không tìm thấy ID tunnel "${cleanTunnelName}" sau khi tạo trên Cloudflare.`);
  }

  const tunnelId = String(existing.id).trim();
  const credFile = path.join(cfDir, `${tunnelId}.json`);
  if (!fs.existsSync(credFile)) {
    throw new Error(`Không tìm thấy file thông tin xác thực tunnel: ${credFile}`);
  }

  await execFileAsync(bin, ['tunnel', 'route', 'dns', '--overwrite-dns', cleanTunnelName, cleanDomain], {
    timeout: 30000,
    windowsHide: true
  });

  const configPath = path.join(cfDir, 'tunlink-config.yml');
  const yaml = [
    `tunnel: ${tunnelId}`,
    `credentials-file: ${credFile}`,
    'ingress:',
    `  - hostname: ${cleanDomain}`,
    `    service: http://127.0.0.1:${portNum}`,
    '  - service: http_status:404',
    ''
  ].join('\n');
  fs.writeFileSync(configPath, yaml, 'utf8');

  return {
    ok: true,
    domain: cleanDomain,
    publicUrl: `https://${cleanDomain}`,
    tunnelName: cleanTunnelName,
    tunnelId,
    configPath
  };
}

export class TunnelManager {
  constructor(getConfig) {
    this.getConfig = getConfig;
    this.proc = null;
    this.mode = 'manual'; // manual | named | quick
    this.status = 'idle'; // idle | starting | running | error
    this.quickUrl = '';
    this.lastError = null;
    this.cloudflaredAvailable = false;
    this.registered = false;
  }

  async init() {
    const bin = await findCloudflared();
    this.cloudflaredAvailable = Boolean(bin);
    const cfg = this.getConfig();
    const needsTunnel =
      (cfg.tunnelMode === 'named' && Boolean(cfg.cfTunnelToken)) ||
      (cfg.tunnelMode === 'config' && Boolean(cfg.cfTunnelConfig && cfg.cfTunnelName)) ||
      cfg.tunnelMode === 'quick';

    if (needsTunnel && !this.cloudflaredAvailable) {
      this.status = 'error';
      this.lastError = 'Chưa tìm thấy cloudflared trên máy này.';
      return this.getState();
    }

    if (cfg.tunnelMode === 'named' && cfg.cfTunnelToken) {
      await this.startNamedTunnel(cfg.cfTunnelToken);
    } else if (cfg.tunnelMode === 'config' && cfg.cfTunnelConfig && cfg.cfTunnelName) {
      await this.startConfigTunnel({ configPath: cfg.cfTunnelConfig, tunnelName: cfg.cfTunnelName });
    } else if (cfg.tunnelMode === 'quick') {
      await this.startQuickTunnel();
    }
    return this.getState();
  }

  getActivePublicUrl() {
    const cfg = this.getConfig();
    if (this.mode === 'quick' && this.quickUrl) {
      return this.quickUrl;
    }
    return cfg.publicUrl || '';
  }

  getState() {
    const cfg = this.getConfig();
    return {
      cloudflaredAvailable: this.cloudflaredAvailable,
      mode: this.mode,
      configuredMode: cfg.tunnelMode || 'manual',
      status: this.status,
      publicUrl: cfg.publicUrl || '',
      quickUrl: this.quickUrl || '',
      activePublicUrl: this.getActivePublicUrl(),
      hasCfToken: Boolean(cfg.cfTunnelToken),
      registered: this.registered,
      lastError: this.lastError
    };
  }

  stop() {
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
    this.quickUrl = '';
    this.registered = false;
    this.status = 'idle';
    this.mode = 'manual';
  }

  async stopExternalCloudflared({ excludePid = null, matchToken = '', matchConfigName = '' } = {}) {
    const ownPid = Number(excludePid ?? this.proc?.pid ?? 0) || 0;
    const cleanToken = String(matchToken || '').trim();
    const cleanConfigName = String(matchConfigName || '').trim();
    const stoppedPids = [];

    // Only clean up orphaned cloudflared processes that explicitly belong to TunLink's own token or config!
    // Never touch system services or tunnels belonging to other projects (e.g. unrelated personal domains).
    if (!cleanToken && !cleanConfigName) {
      return { ok: true, stoppedPids };
    }

    const matchesTunLink = (cmdLine) => {
      const cmd = String(cmdLine || '');
      if (!cmd) return false;
      if (cleanToken && cmd.includes(cleanToken)) return true;
      if (cleanConfigName && cmd.includes(cleanConfigName)) return true;
      return false;
    };

    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" | ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }"
          ],
          { timeout: 4000, windowsHide: true }
        );
        for (const line of String(stdout || '').split(/\r?\n/)) {
          const sep = line.indexOf('|');
          if (sep <= 0) continue;
          const pid = Number(line.slice(0, sep).trim());
          const cmd = line.slice(sep + 1);
          if (!Number.isInteger(pid) || pid <= 0 || pid === ownPid) continue;
          if (!matchesTunLink(cmd)) continue;
          try {
            process.kill(pid, 'SIGTERM');
            stoppedPids.push(pid);
          } catch {}
        }
      } catch {}
      return { ok: true, stoppedPids };
    }

    try {
      const { stdout } = await execFileAsync('pgrep', ['-af', 'cloudflared'], { timeout: 3000 });
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (!m) continue;
        const pid = Number(m[1]);
        const cmd = m[2] || '';
        if (!Number.isInteger(pid) || pid <= 0 || pid === ownPid) continue;
        if (!matchesTunLink(cmd)) continue;
        try {
          process.kill(pid, 'SIGTERM');
          stoppedPids.push(pid);
        } catch {}
      }
    } catch {}
    return { ok: true, stoppedPids };
  }

  attachTunnelProcess(child, waitForRegisteredMs = 0, fallbackWaitMs = 1500) {
    this.proc = child;
    this.registered = false;

    let settleWait = null;
    const onOutput = (chunk) => {
      const text = chunk.toString('utf8');
      if (/Registered tunnel connection/i.test(text)) {
        this.registered = true;
        this.status = 'running';
        this.lastError = null;
        if (settleWait) settleWait();
      } else if (/Connected/i.test(text)) {
        this.status = 'running';
        this.lastError = null;
      }
      if (/error|failed|invalid/i.test(text) && this.status !== 'running') {
        this.lastError = text.trim().slice(-200);
      }
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.on('exit', (code) => {
      if (this.proc === child) {
        this.proc = null;
        this.registered = false;
        if (code !== 0 && code !== null) {
          this.status = 'error';
          this.lastError = this.lastError || `cloudflared thoát với mã ${code}`;
        } else {
          this.status = 'idle';
        }
      }
      if (settleWait) settleWait();
    });

    const targetWait = waitForRegisteredMs > 0 ? waitForRegisteredMs : fallbackWaitMs;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        settleWait = null;
        if (this.proc === child && this.status === 'starting') {
          this.status = 'running';
        }
        resolve(this.getState());
      };
      settleWait = finish;
      const timer = setTimeout(finish, targetWait);
      if (this.registered || this.proc !== child) {
        finish();
      }
    });
  }

  async startNamedTunnel(token, { waitForRegisteredMs = 0 } = {}) {
    this.stop();
    const bin = await findCloudflared();
    this.cloudflaredAvailable = Boolean(bin);
    if (!bin) {
      this.status = 'error';
      this.lastError = 'Chưa cài cloudflared trên máy này.';
      return this.getState();
    }
    if (!token || !token.trim()) {
      this.status = 'error';
      this.lastError = 'Thiếu Cloudflare Tunnel Token.';
      return this.getState();
    }

    this.mode = 'named';
    this.status = 'starting';
    this.lastError = null;

    const cfg = this.getConfig();
    const localTarget = `http://127.0.0.1:${cfg.httpPort || 48788}`;
    const child = spawn(bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run', '--token', token.trim(), '--url', localTarget], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: getEnhancedEnv()
    });
    return this.attachTunnelProcess(child, waitForRegisteredMs, 1500);
  }

  async startConfigTunnel({ configPath, tunnelName, waitForRegisteredMs = 0 }) {
    this.stop();
    const bin = await findCloudflared();
    this.cloudflaredAvailable = Boolean(bin);
    if (!bin) {
      this.status = 'error';
      this.lastError = 'Chưa cài cloudflared trên máy này.';
      return this.getState();
    }
    if (!configPath || !fs.existsSync(configPath) || !tunnelName) {
      this.status = 'error';
      this.lastError = 'Thiếu file cấu hình Cloudflare Named Tunnel.';
      return this.getState();
    }

    this.mode = 'config';
    this.status = 'starting';
    this.lastError = null;

    const child = spawn(
      bin,
      ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--config', configPath, 'run', tunnelName],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: getEnhancedEnv()
      }
    );
    return this.attachTunnelProcess(child, waitForRegisteredMs, 1800);
  }

  async waitUntilReachable(url, maxWaitMs = 20000) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      if (!this.proc || this.proc.killed) return false;
      try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(`${url}/api/health`, { signal: controller.signal });
        clearTimeout(t);
        if (res.ok) return true;
      } catch {
        // DNS / Cloudflare edge still propagating
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }

  async startQuickTunnel() {
    this.stop();
    await new Promise((r) => setTimeout(r, 250));
    const bin = await findCloudflared();
    this.cloudflaredAvailable = Boolean(bin);
    if (!bin) {
      this.status = 'error';
      this.lastError = 'Chưa cài cloudflared trên máy này. Tải miễn phí từ developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
      return this.getState();
    }

    const cfg = this.getConfig();
    const localTarget = `http://127.0.0.1:${cfg.httpPort || 48788}`;
    this.mode = 'quick';
    this.status = 'starting';
    this.quickUrl = '';
    this.lastError = null;

    const child = spawn(bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', localTarget], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: getEnhancedEnv()
    });
    this.proc = child;

    const gotUrl = await new Promise((resolve) => {
      let settled = false;
      let registered = false;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(ok);
        }
      };

      const timeout = setTimeout(() => {
        if (!this.quickUrl) {
          this.status = 'error';
          this.lastError = 'Quá thời gian chờ tạo Cloudflare Quick Tunnel.';
          done(false);
        } else {
          done(true);
        }
      }, 18000);

      const onOutput = (chunk) => {
        const text = chunk.toString('utf8');
        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && !this.quickUrl) {
          this.quickUrl = match[0];
        }
        if (/Registered tunnel connection/i.test(text)) {
          registered = true;
        }
        if (this.quickUrl && registered) {
          done(true);
        }
      };

      child.stdout.on('data', onOutput);
      child.stderr.on('data', onOutput);
      child.on('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          if (!this.quickUrl) {
            this.status = 'error';
            this.lastError = `cloudflared thoát sớm (code ${code})`;
          } else {
            this.status = 'idle';
          }
          done(false);
        }
      });
    });

    if (!gotUrl || !this.quickUrl || this.proc !== child) {
      return this.getState();
    }

    // Wait until Cloudflare Quick Tunnel DNS actually propagates & responds 200 on /api/health
    const reachable = await this.waitUntilReachable(this.quickUrl, 22000);
    if (this.proc === child) {
      this.status = 'running';
      this.lastError = reachable
        ? null
        : 'Tunnel đã mở nhưng DNS đang cập nhật chậm — thử bấm "🧪 Kiểm tra" lại sau 5 giây.';
    }
    return this.getState();
  }
}
