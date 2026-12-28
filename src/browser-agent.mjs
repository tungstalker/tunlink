import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './config.mjs';
import {
  openUrlOnMachine,
  sendRemoteInput,
  captureScreenJpeg,
  getClipboardText,
  focusDesktopWindow,
  getActiveDesktopWindow
} from './control.mjs';

const execFileAsync = promisify(execFile);

/**
 * Pure Node.js RFC 6455 WebSocket client for Chrome DevTools Protocol (zero npm dependencies, works on Node 20+).
 */
export class MiniWebSocket {
  constructor(wsUrl, { timeoutMs = 8000 } = {}) {
    this.url = new URL(wsUrl);
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.connected = false;
    this.closed = false;
    this._fragChunks = [];
    this._fragOpcode = 0;
    this._listeners = { message: [], close: [], error: [] };
  }

  on(event, fn) {
    if (this._listeners[event] && typeof fn === 'function') {
      this._listeners[event].push(fn);
    }
    return this;
  }

  _emit(event, arg) {
    for (const fn of this._listeners[event] || []) {
      try { fn(arg); } catch {}
    }
  }

  connect() {
    return new Promise((resolve, reject) => {
      const port = Number(this.url.port) || (this.url.protocol === 'wss:' ? 443 : 80);
      const host = this.url.hostname || '127.0.0.1';
      const reqPath = `${this.url.pathname || '/'}${this.url.search || ''}`;
      const key = crypto.randomBytes(16).toString('base64');

      const socket = net.createConnection({ host, port });
      this.socket = socket;

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.destroy(); } catch {}
          reject(new Error(`Timeout kết nối WebSocket tới ${this.url.href}`));
        }
      }, this.timeoutMs);
      timer.unref?.();

      let handshakeDone = false;
      let handshakeBuf = '';

      socket.on('connect', () => {
        const req = [
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${host}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n'
        ].join('\r\n');
        socket.write(req);
      });

      socket.on('data', (chunk) => {
        if (!handshakeDone) {
          handshakeBuf += chunk.toString('latin1');
          const hdrEnd = handshakeBuf.indexOf('\r\n\r\n');
          if (hdrEnd === -1) return;
          const headers = handshakeBuf.slice(0, hdrEnd);
          const rest = Buffer.from(handshakeBuf.slice(hdrEnd + 4), 'latin1');
          handshakeDone = true;
          clearTimeout(timer);
          if (!/^HTTP\/1\.[01]\s+101\b/i.test(headers)) {
            if (!settled) {
              settled = true;
              socket.destroy();
              reject(new Error(`WebSocket handshake thất bại: ${headers.split('\r\n')[0]}`));
            }
            return;
          }
          this.connected = true;
          if (!settled) {
            settled = true;
            resolve(this);
          }
          if (rest.length > 0) {
            this.buffer = Buffer.concat([this.buffer, rest]);
            this._drainFrames();
          }
          return;
        }
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this._drainFrames();
      });

      socket.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          this._emit('error', err);
        }
      });

      socket.on('close', () => {
        clearTimeout(timer);
        this.connected = false;
        if (!this.closed) {
          this.closed = true;
          this._emit('close');
        }
      });
    });
  }

  _sendFrame(opcode, payloadBuf = Buffer.alloc(0)) {
    if (!this.socket || this.closed || !this.connected) return;
    const len = payloadBuf.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) {
      masked[i] = payloadBuf[i] ^ mask[i & 3];
    }
    try {
      this.socket.write(Buffer.concat([header, masked]));
    } catch {}
  }

  sendText(text) {
    this._sendFrame(0x1, Buffer.from(String(text || ''), 'utf8'));
  }

  _drainFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      }
      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this._sendFrame(0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        this._fragOpcode = opcode;
        this._fragChunks = [payload];
      } else if (opcode === 0x0) {
        this._fragChunks.push(payload);
      }

      if (fin && this._fragChunks.length > 0) {
        const full = Buffer.concat(this._fragChunks);
        const msgOpcode = this._fragOpcode;
        this._fragChunks = [];
        this._fragOpcode = 0;
        if (msgOpcode === 0x1) {
          this._emit('message', full.toString('utf8'));
        }
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this._sendFrame(0x8, Buffer.alloc(0)); } catch {}
    try { this.socket?.end(); } catch {}
    try { this.socket?.destroy(); } catch {}
    this.connected = false;
    this._emit('close');
  }
}

export function detectSecurityChallenge(text = '', url = '') {
  const combined = `${String(url || '')}\n${String(text || '')}`;
  const patterns = [
    { rx: /\b(?:recaptcha|g-recaptcha)\b/i, reason: 'Phát hiện Google reCAPTCHA' },
    { rx: /\b(?:hcaptcha)\b/i, reason: 'Phát hiện hCaptcha' },
    { rx: /\b(?:turnstile|cf-turnstile|challenges\.cloudflare\.com|__cf_chl_)\b/i, reason: 'Phát hiện Cloudflare Turnstile / Challenge' },
    { rx: /\b(?:verify you are human|i'?m not a robot|are you a robot|human verification|security check to continue)\b/i, reason: 'Phát hiện yêu cầu xác minh người thật (CAPTCHA/anti-bot)' },
    { rx: /<title>\s*(?:just a moment\.\.\.|attention required!?)\s*<\/title>/i, reason: 'Phát hiện trang chờ bảo vệ Cloudflare' }
  ];
  for (const p of patterns) {
    if (p.rx.test(combined)) {
      return { blocked: true, reason: p.reason };
    }
  }
  return { blocked: false, reason: '' };
}

function decodeHtmlEntities(str = '') {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'");
}

function stripTags(str = '') {
  return decodeHtmlEntities(String(str || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTagAttrs(attrStr = '') {
  const attrs = {};
  const rx = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = rx.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

export function parseHtmlPageSummary(html = '', url = '', { maxChars = 6000, maxElements = 40 } = {}) {
  const raw = String(html || '');
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';

  const cleaned = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const text = stripTags(cleaned).slice(0, maxChars);

  const elements = [];
  const pushEl = (item) => {
    if (elements.length >= maxElements) return;
    elements.push({ idx: elements.length + 1, ...item });
  };

  const elRx = /<(a|button|input|textarea|select)\b([^>]*)(?:>([\s\S]*?)<\/\1>|\/?>)/gi;
  let m;
  while ((m = elRx.exec(cleaned)) !== null) {
    if (elements.length >= maxElements) break;
    const tag = m[1].toLowerCase();
    const attrs = parseTagAttrs(m[2] || '');
    const innerText = stripTags(m[3] || '');
    const elType = (attrs.type || (tag === 'a' ? 'link' : tag)).toLowerCase();
    if (elType === 'hidden') continue;

    let resolvedHref = '';
    if (attrs.href && url) {
      try { resolvedHref = new URL(attrs.href, url).href; } catch { resolvedHref = attrs.href; }
    } else if (attrs.href) {
      resolvedHref = attrs.href;
    }

    const selector = attrs.id
      ? `#${attrs.id}`
      : attrs.name
        ? `${tag}[name="${attrs.name}"]`
        : attrs['aria-label']
          ? `${tag}[aria-label="${attrs['aria-label']}"]`
          : tag;

    pushEl({
      tag,
      type: elType,
      text: (innerText || attrs.value || attrs['aria-label'] || attrs.placeholder || '').slice(0, 120),
      href: resolvedHref,
      placeholder: attrs.placeholder || '',
      name: attrs.name || '',
      id: attrs.id || '',
      selector
    });
  }

  const challenge = detectSecurityChallenge(`${raw}\n${text}`, url);
  return {
    url,
    title,
    text,
    elements,
    hasCaptcha: challenge.blocked,
    captchaReason: challenge.reason
  };
}

function findExecutableOnPath(names = []) {
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const name of names) {
    if (path.isAbsolute(name) && fs.existsSync(name)) return name;
    for (const dir of pathDirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, `${name}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        } catch {}
      }
    }
  }
  return '';
}

export function findChromiumExecutable() {
  const explicit = [
    process.env.TUNLINK_CHROME_PATH,
    process.env.CHROME_PATH
  ].filter(Boolean);
  for (const p of explicit) {
    if (fs.existsSync(p)) return p;
  }

  const pathMatch = findExecutableOnPath(
    process.platform === 'win32'
      ? ['chrome', 'msedge', 'chromium', 'brave']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']
  );
  if (pathMatch) return pathMatch;

  const fixedCandidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/snap/bin/chromium'
        ];
  for (const c of fixedCandidates) {
    if (fs.existsSync(c)) return c;
  }

  // Check Playwright Chromium cache directories
  const cacheDirs = [
    path.join(DATA_DIR, 'tools', 'playwright-browsers'),
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
      : process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || '', 'ms-playwright')
        : path.join(os.homedir(), '.cache', 'ms-playwright')
  ].filter(Boolean);

  for (const dir of cacheDirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^chromium/i.test(entry.name)) continue;
        const sub = path.join(dir, entry.name);
        const bins = process.platform === 'win32'
          ? [path.join(sub, 'chrome-win', 'chrome.exe'), path.join(sub, 'chrome-win64', 'chrome.exe')]
          : process.platform === 'darwin'
            ? [path.join(sub, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')]
            : [path.join(sub, 'chrome-linux', 'chrome'), path.join(sub, 'chrome-linux64', 'chrome')];
        for (const b of bins) {
          if (fs.existsSync(b)) return b;
        }
      }
    } catch {}
  }
  return '';
}

export function detectBrowserBackends() {
  const cdpBin = findChromiumExecutable();
  const desktopBin = cdpBin || findExecutableOnPath(
    process.platform === 'win32'
      ? ['chrome', 'msedge', 'firefox']
      : process.platform === 'darwin'
        ? ['open']
        : ['firefox', 'xdg-open']
  );

  const venvPy = process.platform === 'win32'
    ? path.join(DATA_DIR, 'tools', 'venv', 'Scripts', 'python.exe')
    : path.join(DATA_DIR, 'tools', 'venv', 'bin', 'python');
  const hasVenvPlaywright = Boolean(venvPy && fs.existsSync(venvPy));

  const ext = process.platform === 'win32' ? '.exe' : '';
  const obscuraCandidates = [
    process.env.TUNLINK_OBSCURA_BIN,
    path.join(DATA_DIR, 'tools', 'bin', `obscura${ext}`),
    findExecutableOnPath(['obscura'])
  ].filter(Boolean);
  const obscuraBin = obscuraCandidates.find((p) => {
    try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
  }) || '';
  const obscuraWorker = obscuraBin ? path.join(path.dirname(obscuraBin), `obscura-worker${ext}`) : '';
  const hasObscuraWorker = Boolean(obscuraWorker && fs.existsSync(obscuraWorker));

  const capabilities = [];
  if (obscuraBin) capabilities.push('browser:obscura');
  if (cdpBin || hasVenvPlaywright) capabilities.push('browser:playwright');

  return {
    obscura: {
      available: Boolean(obscuraBin),
      executablePath: obscuraBin,
      workerPath: hasObscuraWorker ? obscuraWorker : '',
      workerFound: hasObscuraWorker
    },
    cdpChromium: { available: Boolean(cdpBin), executablePath: cdpBin || '' },
    playwrightPython: { available: hasVenvPlaywright, pythonPath: hasVenvPlaywright ? venvPy : '' },
    desktopBrowser: { available: Boolean(desktopBin), executablePath: desktopBin || '' },
    capabilities,
    preferredBackend: cdpBin ? 'cdp-chromium' : (obscuraBin ? 'obscura' : (desktopBin ? 'desktop-browser' : 'http-dom'))
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const CDP_READ_SCRIPT = `(() => {
  const qText = (el) => (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim();
  const isVis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const cssSel = (el) => {
    if (el.id) return '#' + CSS.escape(el.id);
    const name = el.getAttribute('name');
    if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
    const aria = el.getAttribute('aria-label');
    if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      let s = cur.tagName.toLowerCase();
      const sibs = cur.parentElement ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName) : [];
      if (sibs.length > 1) s += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
      parts.unshift(s);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };
  const nodes = Array.from(document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"]')).filter(isVis).slice(0, 40);
  const elements = nodes.map((el, i) => {
    const r = el.getBoundingClientRect();
    return {
      idx: i + 1,
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || (el.tagName === 'A' ? 'link' : el.tagName.toLowerCase())).toLowerCase(),
      text: qText(el).slice(0, 120),
      href: el.href || '',
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      selector: cssSel(el),
      rect: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) }
    };
  });
  const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
  return { url: location.href, title: document.title || '', text: bodyText, elements };
})()`;

export class BrowserAgentManager {
  constructor({ dataDir = DATA_DIR, openUrlFn = null } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.openUrlFn = typeof openUrlFn === 'function' ? openUrlFn : openUrlOnMachine;
    this.proc = null;
    this.ws = null;
    this.cdpPort = 0;
    this.cdpCmdId = 0;
    this.pendingCdp = new Map();
    this.backend = '';
    this.currentUrl = '';
    this.currentTitle = '';
    this.lastElements = [];
    this.lastHtmlSummary = null;
    this.cookies = new Map();
  }

  getStatus() {
    const backends = detectBrowserBackends();
    return {
      ok: true,
      active: Boolean(this.currentUrl || (this.ws && this.ws.connected)),
      backend: this.backend || backends.preferredBackend,
      url: this.currentUrl,
      title: this.currentTitle,
      elementCount: this.lastElements.length,
      backends
    };
  }

  async _cdpCall(method, params = {}, timeoutMs = 12000) {
    if (!this.ws || !this.ws.connected) {
      throw new Error('Phiên CDP trình duyệt chưa kết nối.');
    }
    const id = ++this.cdpCmdId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCdp.delete(id);
        reject(new Error(`Timeout lệnh trình duyệt CDP (${method})`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingCdp.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      this.ws.sendText(JSON.stringify({ id, method, params }));
    });
  }

  async _launchCdpChromium({ headless = false, profileName = 'default' } = {}) {
    const cdpBin = findChromiumExecutable();
    if (!cdpBin) return false;
    if (this.ws && this.ws.connected && this.proc && !this.proc.killed) {
      return true;
    }
    await this.close();

    const port = await getFreePort();
    const safeProf = String(profileName || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
    const userDataDir = path.join(this.dataDir, 'browser-profiles', safeProf);
    fs.mkdirSync(userDataDir, { recursive: true });

    const useHeadless = Boolean(headless || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY));
    const args = [
      '--remote-debugging-address=127.0.0.1',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--window-size=1280,860'
    ];
    if (useHeadless) args.push('--headless=new', '--disable-gpu');
    args.push('about:blank');

    const child = spawn(cdpBin, args, { detached: false, stdio: 'ignore' });
    this.proc = child;
    this.cdpPort = port;
    child.on('error', () => {});
    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
        this.ws = null;
        this.backend = '';
      }
    });

    // Wait for /json/list
    let targetWsUrl = '';
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const list = await res.json();
          const page = (list || []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || (list || [])[0];
          if (page?.webSocketDebuggerUrl) {
            targetWsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 180));
    }

    if (!targetWsUrl) {
      await this.close();
      return false;
    }

    const ws = new MiniWebSocket(targetWsUrl, { timeoutMs: 8000 });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.id && this.pendingCdp.has(msg.id)) {
          const pending = this.pendingCdp.get(msg.id);
          this.pendingCdp.delete(msg.id);
          if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else pending.resolve(msg.result || {});
        }
      } catch {}
    });
    ws.on('close', () => {
      for (const [, p] of this.pendingCdp) {
        p.reject(new Error('Kết nối CDP đã đóng.'));
      }
      this.pendingCdp.clear();
    });

    await ws.connect();
    this.ws = ws;
    this.backend = 'cdp-chromium';
    await this._cdpCall('Page.enable').catch(() => {});
    await this._cdpCall('Runtime.enable').catch(() => {});
    return true;
  }

  async _fetchHtmlAndParse(rawUrl, { maxChars = 6000 } = {}) {
    const res = await fetch(rawUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) TunLinkBrowser/1.0 Safari/537.36'
      }
    });
    const html = await res.text();
    const finalUrl = res.url || rawUrl;
    const summary = parseHtmlPageSummary(html, finalUrl, { maxChars });
    this.currentUrl = summary.url;
    this.currentTitle = summary.title;
    this.lastElements = summary.elements;
    this.lastHtmlSummary = summary;
    return { ...summary, status: res.status, backend: this.backend || 'http-dom' };
  }

  async open({ url = '', headless = false, profileName = 'default', desktopLaunch = true } = {}) {
    let clean = String(url || '').trim();
    if (!clean) throw new Error('Thiếu URL cần mở.');
    if (!/^https?:\/\//i.test(clean)) clean = `https://${clean}`;

    const useCdp = !desktopLaunch ? false : await this._launchCdpChromium({ headless, profileName }).catch(() => false);
    if (useCdp || (this.ws && this.ws.connected)) {
      this.backend = 'cdp-chromium';
      await this._cdpCall('Page.navigate', { url: clean });
      await new Promise((r) => setTimeout(r, 900));
      const pageData = await this.readPage();
      return { ok: true, backend: 'cdp-chromium', ...pageData };
    }

    // Fallback: Desktop Browser (if desktopLaunch && !headless) + HTTP DOM Summary
    const backends = detectBrowserBackends();
    if (desktopLaunch && !headless && backends.desktopBrowser.available && typeof this.openUrlFn === 'function') {
      try {
        await this.openUrlFn(clean);
        this.backend = 'desktop-browser';
      } catch {
        this.backend = 'http-dom';
      }
    } else {
      this.backend = 'http-dom';
    }

    try {
      const summary = await this._fetchHtmlAndParse(clean);
      return { ok: true, ...summary };
    } catch (err) {
      this.currentUrl = clean;
      return {
        ok: this.backend === 'desktop-browser',
        backend: this.backend,
        url: clean,
        title: '',
        text: '',
        elements: [],
        hasCaptcha: false,
        warning: err.message
      };
    }
  }

  async readPage({ maxChars = 6000, includeElements = true, includeScreenshot = false, fromActiveWindow = false } = {}) {
    if (this.ws && this.ws.connected && this.backend === 'cdp-chromium') {
      const evalRes = await this._cdpCall('Runtime.evaluate', {
        expression: CDP_READ_SCRIPT,
        returnByValue: true
      });
      const val = evalRes?.result?.value || {};
      this.currentUrl = val.url || this.currentUrl;
      this.currentTitle = val.title || this.currentTitle;
      this.lastElements = Array.isArray(val.elements) ? val.elements : [];
      const text = String(val.text || '').slice(0, maxChars);
      const challenge = detectSecurityChallenge(`${val.title || ''}\n${text}`, this.currentUrl);
      let screenshotBase64 = '';
      if (includeScreenshot) {
        try {
          const shot = await this._cdpCall('Page.captureScreenshot', { format: 'jpeg', quality: 65 });
          screenshotBase64 = shot?.data || '';
        } catch {}
      }
      return {
        ok: true,
        backend: 'cdp-chromium',
        url: this.currentUrl,
        title: this.currentTitle,
        text,
        elements: includeElements ? this.lastElements : [],
        hasCaptcha: challenge.blocked,
        captchaReason: challenge.reason,
        ...(screenshotBase64 ? { screenshotBase64 } : {})
      };
    }

    // Desktop / HTTP DOM fallback
    let activeWin = null;
    if (fromActiveWindow) {
      try {
        activeWin = await getActiveDesktopWindow();
        if (!/firefox|chrome|chromium|edge|brave/i.test(String(activeWin?.title || ''))) {
          await focusDesktopWindow('firefox').catch(() => focusDesktopWindow('chrome').catch(() => focusDesktopWindow('chromium').catch(() => {})));
          activeWin = await getActiveDesktopWindow();
        }
      } catch {}
    }

    let summary = this.lastHtmlSummary;
    if (this.currentUrl) {
      try {
        summary = await this._fetchHtmlAndParse(this.currentUrl, { maxChars });
      } catch {}
    }

    let clipboardText = '';
    if (fromActiveWindow) {
      try {
        await sendRemoteInput({ cmd: 'key', key: 'ctrl+a' });
        await new Promise((r) => setTimeout(r, 80));
        await sendRemoteInput({ cmd: 'key', key: 'ctrl+c' });
        await new Promise((r) => setTimeout(r, 120));
        clipboardText = await getClipboardText();
        await sendRemoteInput({ cmd: 'click', nx: 0.1, ny: 0.5 });
      } catch {}
    }

    let screenshotBase64 = '';
    if (includeScreenshot) {
      try {
        const img = await captureScreenJpeg({ quality: 60, maxWidth: 1280 });
        screenshotBase64 = img.buffer.toString('base64');
      } catch {}
    }

    const mergedText = (clipboardText || summary?.text || '').slice(0, maxChars);
    const challenge = detectSecurityChallenge(`${summary?.title || ''}\n${mergedText}`, this.currentUrl);
    return {
      ok: true,
      backend: this.backend || 'http-dom',
      url: this.currentUrl || '',
      title: activeWin?.title || summary?.title || '',
      text: mergedText,
      elements: includeElements ? (summary?.elements || this.lastElements || []) : [],
      hasCaptcha: challenge.blocked,
      captchaReason: challenge.reason,
      ...(screenshotBase64 ? { screenshotBase64 } : {})
    };
  }

  _resolveTargetElement({ selector = '', idx = 0, text = '' } = {}) {
    if (idx && Number(idx) > 0) {
      const found = this.lastElements.find((e) => e.idx === Number(idx));
      if (found) return found;
    }
    if (text) {
      const low = String(text).trim().toLowerCase();
      const found = this.lastElements.find(
        (e) =>
          String(e.text || '').toLowerCase().includes(low) ||
          String(e.ariaLabel || '').toLowerCase().includes(low) ||
          String(e.placeholder || '').toLowerCase().includes(low)
      );
      if (found) return found;
    }
    if (selector) {
      return { selector };
    }
    return null;
  }

  async click({ selector = '', idx = 0, text = '', x = null, y = null } = {}) {
    if (this.ws && this.ws.connected && this.backend === 'cdp-chromium') {
      if (x !== null && x !== undefined && y !== null && y !== undefined && !selector && !idx && !text) {
        const px = Number(x);
        const py = Number(y);
        await this._cdpCall('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py });
        await this._cdpCall('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
        await this._cdpCall('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 600));
        return { ok: true, clicked: `(${px}, ${py})`, ...(await this.readPage()) };
      }
      const target = this._resolveTargetElement({ selector, idx, text });
      const selJson = JSON.stringify(target?.selector || selector || '');
      const textJson = JSON.stringify(String(text || '').trim().toLowerCase());
      const expr = `(() => {
        let el = ${selJson} ? document.querySelector(${selJson}) : null;
        if (!el && ${textJson}) {
          const all = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"]'));
          el = all.find((n) => (n.innerText || n.textContent || n.value || n.getAttribute('aria-label') || '').toLowerCase().includes(${textJson}));
        }
        if (!el) return { ok: false, error: 'Không tìm thấy phần tử cần bấm' };
        el.scrollIntoView({ block: 'center', inline: 'center' });
        el.click();
        return { ok: true, clicked: (el.innerText || el.value || el.tagName).slice(0, 80) };
      })()`;
      const res = await this._cdpCall('Runtime.evaluate', { expression: expr, returnByValue: true });
      const val = res?.result?.value || {};
      if (!val.ok) throw new Error(val.error || 'Click trên trang web thất bại.');
      await new Promise((r) => setTimeout(r, 650));
      return { ok: true, clicked: val.clicked, ...(await this.readPage()) };
    }

    // Fallback: follow link href if element matches an <a>, or send desktop click if coordinates supplied
    const target = this._resolveTargetElement({ selector, idx, text });
    if (target?.href) {
      return this.open({ url: target.href, headless: true, desktopLaunch: false });
    }
    if (x !== null && x !== undefined && y !== null && y !== undefined) {
      await sendRemoteInput({ cmd: 'click', nx: Number(x), ny: Number(y), button: 'left' });
      return { ok: true, clicked: `desktop(${x},${y})`, backend: this.backend || 'desktop-browser' };
    }
    throw new Error('Không tìm thấy link hoặc tọa độ để bấm trên trình duyệt (cài Chrome/Chromium để điều khiển DOM đầy đủ).');
  }

  async fill({ selector = '', idx = 0, text = '', value = '', submit = false } = {}) {
    const valStr = String(value ?? '');
    if (this.ws && this.ws.connected && this.backend === 'cdp-chromium') {
      const target = this._resolveTargetElement({ selector, idx, text });
      const selJson = JSON.stringify(target?.selector || selector || '');
      const textJson = JSON.stringify(String(text || '').trim().toLowerCase());
      const valJson = JSON.stringify(valStr);
      const expr = `(() => {
        let el = ${selJson} ? document.querySelector(${selJson}) : null;
        if (!el && ${textJson}) {
          const all = Array.from(document.querySelectorAll('input,textarea,select,[contenteditable="true"]'));
          el = all.find((n) => (n.getAttribute('placeholder') || n.getAttribute('aria-label') || n.getAttribute('name') || '').toLowerCase().includes(${textJson}));
        }
        if (!el) return { ok: false, error: 'Không tìm thấy ô nhập liệu' };
        el.scrollIntoView({ block: 'center' });
        el.focus();
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, ${valJson});
        else el.value = ${valJson};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, filled: el.name || el.id || el.placeholder || el.tagName };
      })()`;
      const res = await this._cdpCall('Runtime.evaluate', { expression: expr, returnByValue: true });
      const out = res?.result?.value || {};
      if (!out.ok) throw new Error(out.error || 'Điền ô nhập liệu thất bại.');
      if (submit) {
        await this.pressKey({ key: 'Enter' });
      }
      await new Promise((r) => setTimeout(r, 400));
      return { ok: true, filled: out.filled, ...(await this.readPage()) };
    }

    // Desktop fallback
    await sendRemoteInput({ cmd: 'type', text: valStr, useClipboard: true });
    if (submit) {
      await sendRemoteInput({ cmd: 'key', key: 'enter' });
    }
    return { ok: true, filled: 'desktop-input', backend: this.backend || 'desktop-browser' };
  }

  async pressKey({ key = 'Enter' } = {}) {
    const clean = String(key || 'Enter').trim();
    if (this.ws && this.ws.connected && this.backend === 'cdp-chromium') {
      const keyName = /^enter$/i.test(clean) ? 'Enter' : /^tab$/i.test(clean) ? 'Tab' : /^esc(ape)?$/i.test(clean) ? 'Escape' : clean;
      const code = keyName === 'Enter' ? 'Enter' : keyName === 'Tab' ? 'Tab' : keyName === 'Escape' ? 'Escape' : keyName;
      const windowsVirtualKeyCode = keyName === 'Enter' ? 13 : keyName === 'Tab' ? 9 : keyName === 'Escape' ? 27 : 0;
      await this._cdpCall('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode });
      await this._cdpCall('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode });
      await new Promise((r) => setTimeout(r, 350));
      return { ok: true, key: keyName, backend: 'cdp-chromium' };
    }
    await sendRemoteInput({ cmd: 'key', key: clean });
    return { ok: true, key: clean, backend: this.backend || 'desktop-browser' };
  }

  async scroll({ deltaY = 500 } = {}) {
    const dy = Number(deltaY) || 500;
    if (this.ws && this.ws.connected && this.backend === 'cdp-chromium') {
      await this._cdpCall('Runtime.evaluate', { expression: `window.scrollBy(0, ${dy}); true;` });
      return { ok: true, deltaY: dy, backend: 'cdp-chromium' };
    }
    await sendRemoteInput({ cmd: 'wheel', delta: dy > 0 ? -120 : 120 });
    return { ok: true, deltaY: dy, backend: this.backend || 'desktop-browser' };
  }

  async waitFor({ text = '', selector = '', timeoutMs = 8000 } = {}) {
    const deadline = Date.now() + Math.max(500, Math.min(30000, Number(timeoutMs) || 8000));
    const needle = String(text || '').trim().toLowerCase();
    while (Date.now() < deadline) {
      const page = await this.readPage({ includeElements: true }).catch(() => null);
      if (page) {
        if (needle && String(page.text || '').toLowerCase().includes(needle)) {
          return { ok: true, matched: text, ...page };
        }
        if (selector && (page.elements || []).some((e) => e.selector === selector)) {
          return { ok: true, matched: selector, ...page };
        }
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`Hết thời gian chờ trên trình duyệt (${text || selector}).`);
  }

  async evalJs({ expression = '' } = {}) {
    const expr = String(expression || '').trim();
    if (!expr) throw new Error('Thiếu biểu thức JavaScript.');
    if (!this.ws || !this.ws.connected || this.backend !== 'cdp-chromium') {
      throw new Error('evalJs yêu cầu trình duyệt Chrome/Chromium CDP đang mở.');
    }
    const res = await this._cdpCall('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Lỗi thực thi JS trên trang.');
    }
    return { ok: true, value: res?.result?.value };
  }

  async screenshot() {
    if (this.ws && this.ws.connected && this.backend === 'cdp-chromium') {
      const shot = await this._cdpCall('Page.captureScreenshot', { format: 'jpeg', quality: 65 });
      return { ok: true, backend: 'cdp-chromium', base64: shot?.data || '', mimeType: 'image/jpeg' };
    }
    const img = await captureScreenJpeg({ quality: 60, maxWidth: 1280 });
    return { ok: true, backend: 'desktop-screen', base64: img.buffer.toString('base64'), width: img.width, height: img.height, mimeType: 'image/jpeg' };
  }

  async close() {
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.pendingCdp.clear();
    if (this.proc && !this.proc.killed) {
      try { this.proc.kill('SIGTERM'); } catch {}
    }
    this.proc = null;
    this.cdpPort = 0;
    this.backend = '';
    this.currentUrl = '';
    this.currentTitle = '';
    this.lastElements = [];
    this.lastHtmlSummary = null;
    return { ok: true };
  }
}
