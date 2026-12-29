import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildLinuxRdpLaunchArgs } from './integrations.mjs';

const execFileAsync = promisify(execFile);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAlive(proc) {
  return Boolean(proc && !proc.killed && proc.exitCode === null && proc.signalCode === null);
}

/**
 * Headless Web-RDP bridge for Wayland targets (and mobile/remote browsers that cannot spawn native xfreerdp).
 * Launches an isolated Xvfb display (:90..:129) running xfreerdp3/xfreerdp pointed at the target RDP server
 * using stdin-piped credentials (never exposed in ps aux), then captures JPEG frames via scrot/import and
 * forwards mouse/keyboard input via xdotool. Sessions auto-close after idleTimeoutMs.
 */
export class WaylandRdpBridge {
  constructor({
    spawnFn = spawn,
    execFileFn = execFileAsync,
    fsMod = fs,
    idleTimeoutMs = 60_000,
    coldStartDelayMs = 700,
    displayStart = 90,
    displayEnd = 129,
    normalizeInputFn = null
  } = {}) {
    this.spawnFn = spawnFn;
    this.execFileFn = execFileFn;
    this.fsMod = fsMod;
    this.idleTimeoutMs = Number(idleTimeoutMs) || 60_000;
    this.coldStartDelayMs = Math.max(0, Number(coldStartDelayMs) || 0);
    this.displayStart = Number(displayStart) || 90;
    this.displayEnd = Number(displayEnd) || 129;
    this.normalizeInputFn = normalizeInputFn;
    this.sessions = new Map();
    this._starting = new Map();
  }

  async _which(bin) {
    try {
      const res = await this.execFileFn('which', [bin], { timeout: 2000 });
      const out = String(res?.stdout || '').trim();
      return out || bin;
    } catch {
      return '';
    }
  }

  async detectTools() {
    if (process.platform !== 'linux') {
      return { available: false, reason: 'non-linux', xvfb: '', freerdp: '', capture: '', xdotool: '' };
    }
    const [xvfb, freerdp3, freerdp2, scrot, imImport, xdotool] = await Promise.all([
      this._which('Xvfb'),
      this._which('xfreerdp3'),
      this._which('xfreerdp'),
      this._which('scrot'),
      this._which('import'),
      this._which('xdotool')
    ]);
    const freerdp = freerdp3 ? 'xfreerdp3' : (freerdp2 ? 'xfreerdp' : '');
    const capture = scrot ? 'scrot' : (imImport ? 'import' : '');
    const missing = [];
    if (!xvfb) missing.push('xvfb');
    if (!freerdp) missing.push('freerdp3-x11');
    if (!capture) missing.push('scrot');
    if (!xdotool) missing.push('xdotool');
    return {
      available: missing.length === 0,
      missing,
      xvfb,
      freerdp,
      capture,
      xdotool
    };
  }

  async isAvailable() {
    const info = await this.detectTools();
    return Boolean(info.available);
  }

  _pickDisplay() {
    const used = new Set(Array.from(this.sessions.values()).map((s) => s.displayNum));
    for (let n = this.displayStart; n <= this.displayEnd; n++) {
      if (used.has(n)) continue;
      const sock = `/tmp/.X11-unix/X${n}`;
      try {
        if (this.fsMod.existsSync(sock)) continue;
      } catch {}
      return n;
    }
    throw new Error('Không còn display Xvfb trống (:90-:129) cho Web-RDP bridge.');
  }

  _resetIdleTimer(session) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.lastUsedAt = Date.now();
    session.idleTimer = setTimeout(() => {
      this.closeSession(session.key);
    }, this.idleTimeoutMs);
    if (typeof session.idleTimer.unref === 'function') session.idleTimer.unref();
  }

  getActiveSession(key) {
    const cleanKey = String(key || 'local').trim() || 'local';
    const existing = this.sessions.get(cleanKey);
    if (existing && isAlive(existing.xvfb) && isAlive(existing.rdp)) {
      this._resetIdleTimer(existing);
      return existing;
    }
    return null;
  }

  _credsSignature({ host, port, username, password, width, height }) {
    return crypto
      .createHash('sha256')
      .update(`${host}:${port}|${username}|${password}|${width}x${height}`, 'utf8')
      .digest('hex');
  }

  async ensureSession({
    key = 'local',
    host = '127.0.0.1',
    port = 3389,
    username = '',
    password = '',
    width = 1280,
    height = 720
  } = {}) {
    const cleanKey = String(key || 'local').trim() || 'local';
    const cleanHost = String(host || '127.0.0.1').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
    const cleanPort = Number(port) || 3389;
    const cleanUser = String(username || '').trim();
    const cleanPass = String(password || '');
    const w = Math.max(640, Math.min(3840, Number(width) || 1920));
    const h = Math.max(480, Math.min(2160, Number(height) || 1080));

    if (!cleanHost || !cleanUser || !cleanPass) {
      const err = new Error('Thiếu thông tin đăng nhập RDP tự động cho Wayland Web-RDP bridge.');
      err.code = 'WAYLAND_BRIDGE_MISSING_CREDS';
      throw err;
    }

    const sig = this._credsSignature({ host: cleanHost, port: cleanPort, username: cleanUser, password: cleanPass, width: w, height: h });
    const existing = this.sessions.get(cleanKey);
    if (existing && existing.sig === sig && isAlive(existing.xvfb) && isAlive(existing.rdp)) {
      this._resetIdleTimer(existing);
      return existing;
    }
    if (existing) {
      this.closeSession(cleanKey);
    }

    if (this._starting.has(cleanKey)) {
      return this._starting.get(cleanKey);
    }

    const startPromise = (async () => {
      const tools = await this.detectTools();
      if (!tools.available) {
        const err = new Error(`Thiếu công cụ cho Wayland Web-RDP bridge: ${(tools.missing || []).join(', ')}.`);
        err.code = 'WAYLAND_BRIDGE_UNAVAILABLE';
        throw err;
      }

      const displayNum = this._pickDisplay();
      const display = `:${displayNum}`;
      const sockPath = `/tmp/.X11-unix/X${displayNum}`;

      const xvfb = this.spawnFn(
        'Xvfb',
        [display, '-screen', '0', `${w}x${h}x24`, '-nolisten', 'tcp', '-ac'],
        { stdio: 'ignore' }
      );

      let sockReady = false;
      for (let i = 0; i < 25; i++) {
        if (!isAlive(xvfb)) break;
        try {
          if (this.fsMod.existsSync(sockPath)) {
            sockReady = true;
            break;
          }
        } catch {}
        await sleep(100);
      }
      if (!sockReady && !isAlive(xvfb)) {
        throw new Error(`Không khởi động được Xvfb trên display ${display}.`);
      }

      const rdpEnv = { ...process.env, DISPLAY: display };
      const rawArgs = buildLinuxRdpLaunchArgs({
        host: cleanHost,
        port: cleanPort,
        username: cleanUser,
        password: cleanPass,
        targetName: 'TunLink Bridge',
        useStdin: true
      });
      const args = rawArgs.map((a) => (a === '/dynamic-resolution' ? `/size:${w}x${h}` : a));
      if (!args.some((a) => a.startsWith('/smart-sizing'))) {
        args.push(`/smart-sizing:${w}x${h}`);
      }
      if (!args.includes('-decorations')) {
        args.push('-decorations');
      }
      const rdp = this.spawnFn(tools.freerdp, args, {
        stdio: ['pipe', 'ignore', 'ignore'],
        env: rdpEnv
      });
      if (rdp?.stdin) {
        rdp.stdin.on?.('error', () => {});
        rdp.stdin.write(`${cleanPass}\n`);
        rdp.stdin.end();
      }

      const session = {
        key: cleanKey,
        sig,
        displayNum,
        display,
        host: cleanHost,
        port: cleanPort,
        width: w,
        height: h,
        tools,
        xvfb,
        rdp,
        env: rdpEnv,
        idleTimer: null,
        lastUsedAt: Date.now()
      };
      this.sessions.set(cleanKey, session);
      this._resetIdleTimer(session);

      if (this.coldStartDelayMs > 0) {
        await sleep(this.coldStartDelayMs);
      }
      return session;
    })();

    this._starting.set(cleanKey, startPromise);
    try {
      return await startPromise;
    } finally {
      this._starting.delete(cleanKey);
    }
  }

  async captureFrame(opts = {}, { quality = 60, maxWidth = 1280, monitorRect = null } = {}) {
    const session = await this.ensureSession(opts);
    const q = Math.max(20, Math.min(95, Number(quality) || 60));
    const mw = Math.max(640, Math.min(1920, Number(maxWidth) || 1280));
    const tmpFile = path.join(os.tmpdir(), `tunlink-wl-bridge-${crypto.randomBytes(4).toString('hex')}.jpg`);
    try {
      if (session.tools.capture === 'scrot') {
        await this.execFileFn('scrot', ['-o', '-q', String(q), tmpFile], { env: session.env, timeout: 6000 });
      } else {
        await this.execFileFn('import', ['-window', 'root', '-quality', String(q), tmpFile], { env: session.env, timeout: 6000 });
      }
      let rawW = session.width;
      let rawH = session.height;
      let actualW = session.width;
      let actualH = session.height;
      const cropSpec = (monitorRect && Number(monitorRect.width) > 0 && Number(monitorRect.height) > 0)
        ? `${Math.max(0, Math.round(monitorRect.x || 0))},${Math.max(0, Math.round(monitorRect.y || 0))},${Math.round(monitorRect.width)},${Math.round(monitorRect.height)}`
        : '';
      try {
        const res = await this.execFileFn(
          'python3',
          [
            '-c',
            `from PIL import Image; im=Image.open("${tmpFile}"); w,h=im.size; ` +
            (cropSpec
              ? `mx,my,mw0,mh0=map(int,"${cropSpec}".split(",")); x0=max(0,min(w-1,mx)); y0=max(0,min(h-1,my)); x1=max(x0+1,min(w,mx+mw0)); y1=max(y0+1,min(h,my+mh0)); im=im.crop((x0,y0,x1,y1)) if (x1-x0<w or y1-y0<h) else im; w,h=im.size; `
              : '') +
            `nw,nh=(${mw}, max(1, int(round(h*${mw}/w)))) if w>${mw} else (w,h); ` +
            `resample=getattr(getattr(Image,"Resampling",Image),"LANCZOS",Image.BILINEAR); ` +
            `im=(im.resize((nw, nh), resample) if (nw,nh)!=(w,h) else im); ` +
            `im.convert("RGB").save("${tmpFile}", "JPEG", quality=${q}); print(f"{w}x{h}->{nw}x{nh}")`
          ],
          { timeout: 4000 }
        );
        const dimMatch = /^(\d+)x(\d+)->(\d+)x(\d+)$/.exec(String(res?.stdout || '').trim());
        if (dimMatch) {
          rawW = Number(dimMatch[1]) || rawW;
          rawH = Number(dimMatch[2]) || rawH;
          actualW = Number(dimMatch[3]) || actualW;
          actualH = Number(dimMatch[4]) || actualH;
        }
      } catch {}
      const dimSig = `${rawW}x${rawH}->${actualW}x${actualH}`;
      if (session._lastCaptureDimSig !== dimSig) {
        session._lastCaptureDimSig = dimSig;
        console.log(`[WaylandRdpBridge] capture raw=${rawW}x${rawH} -> out=${actualW}x${actualH} (maxWidth=${mw})`);
      }
      const buffer = this.fsMod.readFileSync(tmpFile);
      this._resetIdleTimer(session);
      return { buffer, width: actualW, height: actualH, rawWidth: rawW, rawHeight: rawH, ...(monitorRect ? { monitorRect } : {}), viaBridge: true };
    } finally {
      try {
        if (this.fsMod.existsSync(tmpFile)) this.fsMod.unlinkSync(tmpFile);
      } catch {}
    }
  }

  async sendInput(opts = {}, payload = {}) {
    const cleanKey = String(opts?.key || 'local').trim() || 'local';
    const session = this.getActiveSession(cleanKey) || await this.ensureSession(opts);
    const monRect = (payload?.monitorRect && Number(payload.monitorRect.width) > 0 && Number(payload.monitorRect.height) > 0)
      ? {
          x: Number(payload.monitorRect.x) || 0,
          y: Number(payload.monitorRect.y) || 0,
          width: Number(payload.monitorRect.width),
          height: Number(payload.monitorRect.height)
        }
      : null;
    const size = monRect ? { width: monRect.width, height: monRect.height } : { width: session.width, height: session.height };
    const norm = typeof this.normalizeInputFn === 'function'
      ? this.normalizeInputFn(payload, size)
      : { ...payload, cmd: String(payload?.cmd || '').trim().toLowerCase(), button: String(payload?.button || 'left').toLowerCase() };
    const btnMap = { left: '1', middle: '2', right: '3' };
    const btn = btnMap[norm.button] || '1';
    const xdotool = (args) => this.execFileFn('xdotool', args, { env: session.env, timeout: 4000 });
    const mapX = (val) => (monRect ? monRect.x + Math.round(Number(val ?? 0.5) * monRect.width) : Math.round(Number(val ?? 0.5) * session.width));
    const mapY = (val) => (monRect ? monRect.y + Math.round(Number(val ?? 0.5) * monRect.height) : Math.round(Number(val ?? 0.5) * session.height));
    const px = mapX(norm.nx);
    const py = mapY(norm.ny);

    if (norm.cmd === 'move') {
      await xdotool(['mousemove', String(px), String(py)]);
    } else if (norm.cmd === 'click') {
      await xdotool(['mousemove', String(px), String(py), 'click', btn]);
    } else if (norm.cmd === 'dblclick') {
      await xdotool(['mousemove', String(px), String(py), 'click', '--repeat', '2', '--delay', '80', btn]);
    } else if (norm.cmd === 'mousedown') {
      await xdotool(['mousemove', String(px), String(py), 'mousedown', btn]);
    } else if (norm.cmd === 'mouseup') {
      await xdotool(['mousemove', String(px), String(py), 'mouseup', btn]);
    } else if (norm.cmd === 'drag') {
      const x1 = mapX(norm.fromNx ?? 0.3);
      const y1 = mapY(norm.fromNy ?? 0.5);
      const x2 = mapX(norm.toNx ?? 0.7);
      const y2 = mapY(norm.toNy ?? 0.5);
      await xdotool(['mousemove', String(x1), String(y1), 'mousedown', btn, 'mousemove', String(x2), String(y2), 'mouseup', btn]);
    } else if (norm.cmd === 'wheel') {
      const up = Number(norm.delta) > 0;
      try {
        await xdotool(['mousemove', String(px), String(py)]);
        await xdotool(['click', '--repeat', '3', '--delay', '25', up ? '4' : '5']);
      } catch {
        this._resetIdleTimer(session);
        return { ok: true, viaBridge: true, warning: 'wheel-ignored' };
      }
    } else if (norm.cmd === 'type' || norm.cmd === 'paste') {
      if (norm.text) await xdotool(['type', '--delay', '8', '--clearmodifiers', '--', String(norm.text)]);
    } else if (norm.cmd === 'key') {
      const keyName = String(norm.key || 'Return').trim();
      const map = {
        enter: 'Return', return: 'Return', tab: 'Tab', esc: 'Escape', escape: 'Escape',
        backspace: 'BackSpace', delete: 'Delete', space: 'space',
        up: 'Up', down: 'Down', left: 'Left', right: 'Right',
        home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down',
        super: 'Super_L', win: 'Super_L'
      };
      const lower = keyName.toLowerCase();
      const mapped = map[lower] || keyName.replace(/\bctrl\b/gi, 'ctrl').replace(/\balt\b/gi, 'alt').replace(/\bshift\b/gi, 'shift');
      await xdotool(['key', '--clearmodifiers', mapped]);
    }
    this._resetIdleTimer(session);
    return { ok: true, viaBridge: true };
  }

  closeSession(key) {
    const cleanKey = String(key || 'local').trim() || 'local';
    const session = this.sessions.get(cleanKey);
    if (!session) return false;
    this.sessions.delete(cleanKey);
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    try { session.rdp?.kill?.('SIGTERM'); } catch {}
    try { session.xvfb?.kill?.('SIGTERM'); } catch {}
    return true;
  }

  closeAll() {
    for (const key of Array.from(this.sessions.keys())) {
      this.closeSession(key);
    }
  }
}
