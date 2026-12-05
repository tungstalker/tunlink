import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let cachedCloudflared = null;

export async function findCloudflared() {
  if (cachedCloudflared) return cachedCloudflared;
  const candidates = ['cloudflared'];
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
      path.join(process.env.LOCALAPPDATA || '', 'cloudflared', 'cloudflared.exe')
    );
  } else {
    candidates.push('/usr/local/bin/cloudflared', '/usr/bin/cloudflared');
  }

  for (const bin of candidates) {
    if (bin !== 'cloudflared' && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['--version'], { timeout: 3000, windowsHide: true });
      cachedCloudflared = bin;
      return bin;
    } catch {
      // try next
    }
  }
  return null;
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
  }

  async init() {
    const bin = await findCloudflared();
    this.cloudflaredAvailable = Boolean(bin);
    const cfg = this.getConfig();
    if (cfg.tunnelMode === 'named' && cfg.cfTunnelToken && this.cloudflaredAvailable) {
      await this.startNamedTunnel(cfg.cfTunnelToken);
    } else if (cfg.tunnelMode === 'config' && cfg.cfTunnelConfig && cfg.cfTunnelName && this.cloudflaredAvailable) {
      await this.startConfigTunnel({ configPath: cfg.cfTunnelConfig, tunnelName: cfg.cfTunnelName });
    } else if (cfg.tunnelMode === 'quick' && this.cloudflaredAvailable) {
      await this.startQuickTunnel();
    }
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
      lastError: this.lastError
    };
  }

  stop() {
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
    this.quickUrl = '';
    this.status = 'idle';
    this.mode = 'manual';
  }

  async startNamedTunnel(token) {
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
      windowsHide: true
    });
    this.proc = child;

    const onOutput = (chunk) => {
      const text = chunk.toString('utf8');
      if (/Registered tunnel connection/i.test(text) || /Connected/i.test(text)) {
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
        if (code !== 0 && code !== null) {
          this.status = 'error';
          this.lastError = this.lastError || `cloudflared thoát với mã ${code}`;
        } else {
          this.status = 'idle';
        }
      }
    });

    // Wait briefly to catch immediate invalid token errors
    await new Promise((r) => setTimeout(r, 1500));
    if (this.proc === child && this.status === 'starting') {
      this.status = 'running';
    }
    return this.getState();
  }

  async startConfigTunnel({ configPath, tunnelName }) {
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
        windowsHide: true
      }
    );
    this.proc = child;

    const onOutput = (chunk) => {
      const text = chunk.toString('utf8');
      if (/Registered tunnel connection/i.test(text) || /Connected/i.test(text)) {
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
        if (code !== 0 && code !== null) {
          this.status = 'error';
          this.lastError = this.lastError || `cloudflared thoát với mã ${code}`;
        } else {
          this.status = 'idle';
        }
      }
    });

    await new Promise((r) => setTimeout(r, 1800));
    if (this.proc === child && this.status === 'starting') {
      this.status = 'running';
    }
    return this.getState();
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
      windowsHide: true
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
