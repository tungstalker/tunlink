/**
 * TunLink Studio Easy-Mode Autopilot & Autonomous Website Host.
 *
 * Powers zero-friction Easy Mode across Video, Game, Design (Banner/Namecard/Poster/Logo),
 * Website (auto-code + local/LAN HTTP server + free Cloudflare Quick Tunnel URL), and Admin:
 *   1) Validates prompt against TunLink Constitution (`evaluateSafetyGuard`).
 *   2) Checks & auto-installs missing lightweight tools for the product (non-fatal).
 *   3) Dispatches generation to Local AI / Swarm.
 *   4) Saves real deliverables under `data/studio-outputs/<product>/<slug>/` and starts
 *      live preview hosting for Websites without stalling to ask follow-up questions.
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { evaluateSafetyGuard } from './tunlink-rules.mjs';

const execFileAsync = promisify(execFile);

export const DESIGN_PRESETS = Object.freeze({
  banner: { w: 1200, h: 630, label: 'Banner Web (1200×630)' },
  hero_banner: { w: 1920, h: 600, label: 'Hero Banner (1920×600)' },
  namecard: { w: 1050, h: 600, label: 'Namecard 300DPI (90×54mm)' },
  poster: { w: 1080, h: 1350, label: 'Poster (1080×1350)' },
  logo: { w: 512, h: 512, label: 'Logo Vector (512×512)' }
});

export const PRODUCT_REQUIRED_TOOLS = Object.freeze({
  video: ['ffmpeg', 'edge-tts'],
  game: ['svgo', 'resvg'],
  design: ['svgo', 'resvg', 'oxipng'],
  web: ['node'],
  admin: ['jq']
});

const MIME_MAP = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
});

function escapeXml(str = '') {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtml(str = '') {
  return escapeXml(str);
}

function slugify(str = '', fallback = 'studio-item') {
  const clean = String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return clean || `${fallback}-${crypto.randomBytes(3).toString('hex')}`;
}

export function extractCodeArtifact(replyText = '', { preferLang = 'html' } = {}) {
  const raw = String(replyText || '');
  const blocks = [];
  const re = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    blocks.push({ lang: String(m[1] || '').toLowerCase(), code: m[2].trim() });
  }
  if (!blocks.length) {
    if (preferLang === 'svg' && /<svg[\s\S]*<\/svg>/i.test(raw)) {
      const svgMatch = raw.match(/<svg[\s\S]*?<\/svg>/i);
      return svgMatch ? { lang: 'svg', code: svgMatch[0] } : null;
    }
    if (preferLang === 'html' && /<!doctype html|<html[\s\S]*<\/html>/i.test(raw)) {
      const htmlMatch = raw.match(/(?:<!doctype html>[\s\S]*?)?<html[\s\S]*?<\/html>/i);
      return htmlMatch ? { lang: 'html', code: htmlMatch[0] } : null;
    }
    return null;
  }
  const preferred = blocks.find((b) => b.lang === preferLang || (preferLang === 'svg' && b.lang === 'xml' && /<svg/i.test(b.code)));
  return preferred || blocks[0];
}

export function inferDesignPreset(prompt = '', explicitPreset = '') {
  const clean = String(explicitPreset || '').toLowerCase().trim();
  if (DESIGN_PRESETS[clean]) return clean;
  const lower = String(prompt || '').toLowerCase();
  if (/name\s*card|danh thiếp|card visit|business card/.test(lower)) return 'namecard';
  if (/hero\s*banner|cover/.test(lower)) return 'hero_banner';
  if (/poster|áp phích|tờ rơi|flyer/.test(lower)) return 'poster';
  if (/logo|biểu tượng|icon/.test(lower)) return 'logo';
  return 'banner';
}

export function buildFallbackDesignSvg({ prompt = '', presetKey = 'banner' } = {}) {
  const p = DESIGN_PRESETS[presetKey] || DESIGN_PRESETS.banner;
  const rawTitle = String(prompt || 'TunLink Studio Design')
    .replace(/^(thiết kế|tạo|vẽ|làm)\s+(cho\s+anh\s+|giúp\s+|một\s+|1\s+|cái\s+)?/i, '')
    .trim();
  const title = escapeXml(rawTitle.slice(0, 44) || 'TunLink Studio');
  const subtitle = escapeXml(`${p.label} • TunLink AI Design Studio`);
  const cx = Math.round(p.w * 0.84);
  const cy = Math.round(p.h * 0.34);
  const r1 = Math.round(Math.min(p.w, p.h) * 0.34);
  const r2 = Math.round(Math.min(p.w, p.h) * 0.22);
  const titleSize = Math.round(Math.min(p.w * 0.052, p.h * 0.12));
  const subSize = Math.max(16, Math.round(titleSize * 0.42));
  const padX = Math.round(p.w * 0.07);
  const titleY = Math.round(p.h * 0.48);
  const subY = Math.round(titleY + titleSize * 1.05);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${p.w} ${p.h}" width="${p.w}" height="${p.h}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="52%" stop-color="#1e293b"/>
      <stop offset="100%" stop-color="#065f46"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="${p.w}" height="${p.h}" fill="url(#bg)"/>
  <circle cx="${cx}" cy="${cy}" r="${r1}" fill="#10b981" fill-opacity="0.16"/>
  <circle cx="${cx + Math.round(r2 * 0.6)}" cy="${cy + Math.round(r2 * 0.5)}" r="${r2}" fill="#38bdf8" fill-opacity="0.18"/>
  <rect x="${padX}" y="${Math.round(titleY - titleSize * 1.35)}" width="${Math.round(p.w * 0.14)}" height="8" rx="4" fill="url(#accent)"/>
  <text x="${padX}" y="${titleY}" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="${titleSize}" font-weight="700" fill="#f8fafc">${title}</text>
  <text x="${padX}" y="${subY}" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="${subSize}" fill="#cbd5e1">${subtitle}</text>
  <rect x="${padX}" y="${p.h - 48}" width="${p.w - padX * 2}" height="2" fill="#334155"/>
  <text x="${padX}" y="${p.h - 22}" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" fill="#94a3b8">Made autonomously with TunLink Swarm</text>
</svg>`;
}

export function buildFallbackWebsiteFiles({ prompt = '', title = '' } = {}) {
  const safeTitle = escapeHtml(String(title || prompt || 'TunLink Web Project').slice(0, 60));
  const safeDesc = escapeHtml(String(prompt || 'Website được khởi tạo tự động bởi TunLink Website Studio.').slice(0, 260));
  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <header class="hero">
    <nav class="nav">
      <div class="brand">⚡ ${safeTitle}</div>
      <a class="btn" href="#contact">Liên hệ</a>
    </nav>
    <div class="hero-content">
      <span class="badge">Built autonomously by TunLink Studio</span>
      <h1>${safeTitle}</h1>
      <p>${safeDesc}</p>
      <div class="actions">
        <a class="btn primary" href="#features">Khám phá ngay</a>
        <a class="btn ghost" href="#contact">Nhận tư vấn</a>
      </div>
    </div>
  </header>
  <main class="container">
    <section id="features" class="grid">
      <article class="card"><h3>🚀 Hiệu năng cao</h3><p>Giao diện tĩnh siêu nhẹ, tải nhanh trên cả điện thoại và máy tính.</p></article>
      <article class="card"><h3>🛡️ An toàn &amp; Chủ quyền</h3><p>Mã nguồn nằm ngay trên máy của bạn, dễ chỉnh sửa &amp; nâng cấp.</p></article>
      <article class="card"><h3>🌐 Sẵn sàng chia sẻ</h3><p>Tự bật server cục bộ, truy cập qua LAN IP hoặc tên miền miễn phí.</p></article>
    </section>
    <section id="contact" class="card contact">
      <h2>Liên hệ nhanh</h2>
      <form id="contact-form">
        <input type="text" placeholder="Tên của bạn" required />
        <input type="email" placeholder="Email / Số điện thoại" required />
        <button class="btn primary" type="submit">Gửi yêu cầu</button>
      </form>
      <p id="form-msg" class="muted"></p>
    </section>
  </main>
  <script src="./app.js"></script>
</body>
</html>`;

  const css = `:root{color-scheme:dark;--bg:#0b1220;--card:#111b2e;--text:#f1f5f9;--muted:#94a3b8;--accent:#3b82f6;--accent2:#10b981}
*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,Segoe UI,sans-serif;background:var(--bg);color:var(--text);line-height:1.6}
.hero{padding:24px 6vw 64px;background:radial-gradient(circle at 80% 20%,rgba(59,130,246,.28),transparent 45%),linear-gradient(135deg,#0b1220,#0f172a 55%,#0b253a)}
.nav{display:flex;justify-content:space-between;align-items:center;margin-bottom:48px}.brand{font-weight:700;font-size:1.1rem}
.hero-content{max-width:720px}.badge{display:inline-block;padding:4px 12px;border-radius:999px;background:rgba(16,185,129,.18);color:#6ee7b7;font-size:.82rem;margin-bottom:14px}
h1{font-size:clamp(2rem,4vw,3.2rem);margin:0 0 12px;line-height:1.15}.hero p{color:var(--muted);font-size:1.08rem;margin:0 0 24px}
.actions{display:flex;gap:12px;flex-wrap:wrap}.btn{display:inline-flex;align-items:center;padding:10px 18px;border-radius:10px;text-decoration:none;border:1px solid rgba(255,255,255,.16);color:var(--text);cursor:pointer;background:transparent;font-weight:600}
.btn.primary{background:linear-gradient(90deg,var(--accent),var(--accent2));border:none;color:#fff}
.container{padding:40px 6vw 64px;display:flex;flex-direction:column;gap:28px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
.card{background:var(--card);border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:22px}.card h3{margin-top:0}.muted{color:var(--muted)}
.contact form{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}.contact input{flex:1;min-width:180px;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0b1220;color:var(--text)}`;

  const js = `document.getElementById('contact-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const msg = document.getElementById('form-msg');
  if (msg) msg.textContent = 'Đã ghi nhận yêu cầu thành công!';
  e.target.reset();
});`;

  return {
    title: String(title || prompt || 'TunLink Web Project').slice(0, 60),
    files: { 'index.html': html, 'styles.css': css, 'app.js': js }
  };
}

function parseWebsiteArtifacts(replyText = '', prompt = '') {
  const jsonBlock = extractCodeArtifact(replyText, { preferLang: 'json' });
  if (jsonBlock?.code) {
    try {
      const parsed = JSON.parse(jsonBlock.code);
      if (parsed?.files && typeof parsed.files === 'object' && typeof parsed.files['index.html'] === 'string') {
        const cleanFiles = {};
        for (const [k, v] of Object.entries(parsed.files)) {
          const safeName = path.basename(String(k));
          if (!safeName || safeName.startsWith('.') || typeof v !== 'string') continue;
          cleanFiles[safeName] = v;
        }
        if (cleanFiles['index.html']) {
          return { title: String(parsed.title || prompt).slice(0, 60), files: cleanFiles };
        }
      }
    } catch {}
  }

  const htmlBlock = extractCodeArtifact(replyText, { preferLang: 'html' });
  if (htmlBlock?.code && /<html|<body|<h1|<div/i.test(htmlBlock.code)) {
    const cssBlock = extractCodeArtifact(replyText, { preferLang: 'css' });
    const jsBlock = extractCodeArtifact(replyText, { preferLang: 'js' });
    const files = { 'index.html': htmlBlock.code };
    if (cssBlock?.lang === 'css') files['styles.css'] = cssBlock.code;
    if (jsBlock && (jsBlock.lang === 'js' || jsBlock.lang === 'javascript')) files['app.js'] = jsBlock.code;
    return { title: String(prompt || 'TunLink Web').slice(0, 60), files };
  }

  return buildFallbackWebsiteFiles({ prompt });
}

export class StudioWebSiteHost {
  constructor({
    portStart = 48900,
    portEnd = 48999,
    getLanIpFn = () => '127.0.0.1',
    cloudflaredAvailableFn = () => false,
    spawnFn = spawn
  } = {}) {
    this.portStart = portStart;
    this.portEnd = portEnd;
    this._getLanIpFn = getLanIpFn;
    this._cloudflaredAvailableFn = cloudflaredAvailableFn;
    this._spawnFn = spawnFn;
    this.sites = new Map(); // siteId -> { siteId, dir, port, server, tunnelProc, localUrl, lanUrl, publicUrl, startedAt }
  }

  _findFreePort() {
    const used = new Set([...this.sites.values()].map((s) => s.port));
    for (let p = this.portStart; p <= this.portEnd; p++) {
      if (!used.has(p)) return p;
    }
    return 0;
  }

  async _tryQuickTunnel(port, timeoutMs = 8000) {
    if (!this._cloudflaredAvailableFn?.()) return { url: '', proc: null };
    return new Promise((resolve) => {
      let proc = null;
      let settled = false;
      const done = (url) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ url, proc: url ? proc : null });
      };
      const timer = setTimeout(() => {
        if (!settled) {
          try { proc?.kill?.('SIGTERM'); } catch {}
          done('');
        }
      }, timeoutMs);
      timer.unref?.();
      try {
        proc = this._spawnFn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], {
          stdio: ['ignore', 'pipe', 'pipe']
        });
        const onData = (chunk) => {
          const text = String(chunk || '');
          const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
          if (m) done(m[0]);
        };
        proc.stdout?.on?.('data', onData);
        proc.stderr?.on?.('data', onData);
        proc.once?.('exit', () => done(''));
        proc.once?.('error', () => done(''));
      } catch {
        done('');
      }
    });
  }

  async startSite({ siteId, dir, title = '', enableFreeDomain = false, port = 0 } = {}) {
    const cleanId = slugify(siteId || path.basename(dir || 'site'), 'site');
    const rootDir = path.resolve(dir);
    if (!fs.existsSync(rootDir)) {
      return { ok: false, reason: 'SITE_DIR_MISSING' };
    }
    if (this.sites.has(cleanId)) {
      await this.stopSite(cleanId);
    }

    const listenPort = Number(port) || this._findFreePort();
    const server = http.createServer((req, res) => {
      try {
        const reqPath = decodeURIComponent(String(req.url || '/').split('?')[0]);
        const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
        const resolved = path.resolve(rootDir, rel);
        if (!resolved.startsWith(rootDir + path.sep) && resolved !== path.join(rootDir, 'index.html')) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const target = fs.existsSync(resolved) && fs.statSync(resolved).isFile()
          ? resolved
          : path.join(rootDir, 'index.html');
        if (!fs.existsSync(target)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
        fs.createReadStream(target).pipe(res);
      } catch {
        res.writeHead(500);
        res.end('Server error');
      }
    });

    const boundPort = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenPort, '0.0.0.0', () => {
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : listenPort);
      });
    });

    const lanIp = this._getLanIpFn() || '127.0.0.1';
    const localUrl = `http://127.0.0.1:${boundPort}`;
    const lanUrl = `http://${lanIp}:${boundPort}`;
    let publicUrl = '';
    let tunnelProc = null;

    if (enableFreeDomain) {
      const tun = await this._tryQuickTunnel(boundPort);
      publicUrl = tun.url;
      tunnelProc = tun.proc;
    }

    const record = {
      siteId: cleanId,
      title: String(title || cleanId),
      dir: rootDir,
      port: boundPort,
      server,
      tunnelProc,
      localUrl,
      lanUrl,
      publicUrl,
      startedAt: Date.now()
    };
    this.sites.set(cleanId, record);
    return { ok: true, ...this._publicSite(record) };
  }

  _publicSite(record) {
    return {
      siteId: record.siteId,
      title: record.title,
      port: record.port,
      localUrl: record.localUrl,
      lanUrl: record.lanUrl,
      publicUrl: record.publicUrl,
      startedAt: record.startedAt
    };
  }

  async stopSite(siteId) {
    const record = this.sites.get(String(siteId || ''));
    if (!record) return { ok: false, reason: 'SITE_NOT_FOUND' };
    this.sites.delete(record.siteId);
    try { record.tunnelProc?.kill?.('SIGTERM'); } catch {}
    await new Promise((resolve) => {
      try { record.server.close(() => resolve()); } catch { resolve(); }
    });
    return { ok: true, stopped: true, siteId: record.siteId };
  }

  listSites() {
    return [...this.sites.values()].map((s) => this._publicSite(s));
  }

  async stopAll() {
    const ids = [...this.sites.keys()];
    await Promise.all(ids.map((id) => this.stopSite(id)));
  }
}

export class StudioEasyAutopilot {
  constructor({
    dataDir = '',
    callAiFn = null,
    detectAppsFn = async () => [],
    installToolFn = null,
    getLanIpFn = () => '127.0.0.1',
    cloudflaredAvailableFn = () => false,
    webHost = null
  } = {}) {
    this.dataDir = path.resolve(dataDir || '.');
    this.outputsDir = path.join(this.dataDir, 'studio-outputs');
    this._callAiFn = callAiFn;
    this._detectAppsFn = detectAppsFn;
    this._installToolFn = installToolFn;
    this._getLanIpFn = getLanIpFn;
    this._cloudflaredAvailableFn = cloudflaredAvailableFn;
    this.webHost = webHost || new StudioWebSiteHost({ getLanIpFn, cloudflaredAvailableFn });
  }

  async _ensureTools(productId, { autoInstallTools = true } = {}) {
    const required = PRODUCT_REQUIRED_TOOLS[productId] || [];
    if (!required.length) return { installedTools: [], steps: [] };
    const installedTools = [];
    const steps = [];
    let apps = [];
    try { apps = await this._detectAppsFn(); } catch { apps = []; }
    const appMap = new Map((apps || []).map((a) => [a.id, a]));

    for (const toolId of required) {
      const info = appMap.get(toolId);
      if (info?.installed) continue;
      if (!autoInstallTools || !this._installToolFn) continue;
      try {
        const res = await this._installToolFn(toolId);
        if (res?.ok !== false) {
          installedTools.push(toolId);
          steps.push({ step: 'install_tool', toolId, ok: true });
        }
      } catch (err) {
        steps.push({ step: 'install_tool', toolId, ok: false, error: err?.message || 'install_skipped' });
      }
    }
    return { installedTools, steps };
  }

  _buildSystemPrompt(productId, presetKey) {
    if (productId === 'design') {
      const p = DESIGN_PRESETS[presetKey] || DESIGN_PRESETS.banner;
      return [
        `Bạn là AI Graphic Designer của TunLink Design Studio.`,
        `Hãy tạo 1 file SVG vector sắc nét, hiện đại, kích thước ${p.w}x${p.h} (${p.label}).`,
        `Trả về DUY NHẤT 1 khối code \`\`\`svg ... \`\`\` hoàn chỉnh, không giải thích dài.`
      ].join('\n');
    }
    if (productId === 'web') {
      return [
        'Bạn là Fullstack Engineer của TunLink Website Studio.',
        'Tạo website hoàn chỉnh, responsive, hiện đại, không cần hỏi lại người dùng.',
        'Trả về JSON trong khối ```json {"title":"...","files":{"index.html":"...","styles.css":"...","app.js":"..."}} ``` hoặc 1 khối ```html ... ``` hoàn chỉnh.'
      ].join('\n');
    }
    return `Bạn là trợ lý tự động Easy Mode của TunLink Studio (${productId}). Hoàn thành trọn gói nhiệm vụ của người dùng mà không hỏi lại.`;
  }

  async run({
    productId = 'video',
    prompt = '',
    preset = '',
    mode = 'easy',
    enableFreeDomain = true,
    autoInstallTools = true,
    nodeId = '',
    model = ''
  } = {}) {
    const cleanProd = String(productId || 'video').trim().toLowerCase();
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return { ok: false, error: 'Vui lòng nhập yêu cầu.' };
    }

    const guard = evaluateSafetyGuard({ text: cleanPrompt, command: cleanPrompt });
    if (!guard.allowed) {
      return {
        ok: false,
        code: 'SAFETY_BLOCKED',
        error: `Yêu cầu bị chặn bởi Rule bảo mật TunLink: ${guard.violations.map((v) => v.reason).join('; ')}`
      };
    }

    const steps = [];
    const { installedTools, steps: toolSteps } = await this._ensureTools(cleanProd, {
      autoInstallTools: mode === 'easy' && autoInstallTools
    });
    steps.push(...toolSteps);

    const presetKey = cleanProd === 'design' ? inferDesignPreset(cleanPrompt, preset) : '';
    const systemPrompt = this._buildSystemPrompt(cleanProd, presetKey);
    let aiOut = null;
    let replyText = '';
    if (this._callAiFn) {
      try {
        aiOut = await this._callAiFn({
          product: cleanProd,
          systemPrompt,
          prompt: cleanPrompt,
          nodeId,
          model
        });
        replyText = String(aiOut?.reply || '');
        steps.push({ step: 'ai_generate', ok: aiOut?.ok !== false, engine: aiOut?.engine || 'local-ai', model: aiOut?.model || '' });
      } catch (err) {
        steps.push({ step: 'ai_generate', ok: false, error: err?.message || 'AI_ERROR' });
      }
    }

    const slug = `${slugify(cleanPrompt, cleanProd)}-${Date.now().toString(36).slice(-4)}`;
    const outDir = path.join(this.outputsDir, cleanProd, slug);
    fs.mkdirSync(outDir, { recursive: true });
    const artifacts = [];
    let site = null;

    if (cleanProd === 'design') {
      const extracted = extractCodeArtifact(replyText, { preferLang: 'svg' });
      const svgCode = extracted && /<svg[\s\S]*<\/svg>/i.test(extracted.code)
        ? extracted.code
        : buildFallbackDesignSvg({ prompt: cleanPrompt, presetKey });
      const svgName = `${slug}.svg`;
      const svgPath = path.join(outDir, svgName);
      fs.writeFileSync(svgPath, svgCode, 'utf8');
      artifacts.push({
        name: svgName,
        relPath: `${cleanProd}/${slug}/${svgName}`,
        previewUrl: `/api/studio/deliverables/${cleanProd}/${slug}/${svgName}`,
        mime: 'image/svg+xml'
      });

      // Best-effort PNG render when resvg is installed
      try {
        const pngName = `${slug}.png`;
        const pngPath = path.join(outDir, pngName);
        await execFileAsync('resvg', [svgPath, pngPath], { timeout: 10_000 });
        if (fs.existsSync(pngPath)) {
          artifacts.push({
            name: pngName,
            relPath: `${cleanProd}/${slug}/${pngName}`,
            previewUrl: `/api/studio/deliverables/${cleanProd}/${slug}/${pngName}`,
            mime: 'image/png'
          });
        }
      } catch {}
      steps.push({ step: 'save_design', ok: true, preset: presetKey, count: artifacts.length });
      if (!replyText) replyText = `Đã tự thiết kế xong **${DESIGN_PRESETS[presetKey].label}**!`;
    } else if (cleanProd === 'web') {
      const pkg = parseWebsiteArtifacts(replyText, cleanPrompt);
      for (const [fname, content] of Object.entries(pkg.files)) {
        const safe = path.basename(fname);
        fs.writeFileSync(path.join(outDir, safe), content, 'utf8');
        artifacts.push({
          name: safe,
          relPath: `${cleanProd}/${slug}/${safe}`,
          previewUrl: `/api/studio/deliverables/${cleanProd}/${slug}/${safe}`,
          mime: MIME_MAP[path.extname(safe).toLowerCase()] || 'text/plain; charset=utf-8'
        });
      }
      site = await this.webHost.startSite({
        siteId: slug,
        dir: outDir,
        title: pkg.title,
        enableFreeDomain: mode === 'easy' && enableFreeDomain
      });
      steps.push({ step: 'host_website', ok: Boolean(site?.ok), port: site?.port, publicUrl: site?.publicUrl || '' });
      const linkLine = site?.publicUrl
        ? `🌐 Link công khai miễn phí: ${site.publicUrl}\n🏠 LAN IP: ${site.lanUrl}\n💻 Local: ${site.localUrl}`
        : `🏠 LAN IP: ${site?.lanUrl}\n💻 Local: ${site?.localUrl}`;
      replyText = `✅ Đã tự code & khởi chạy Website **${pkg.title}** thành công!\n${linkLine}\n\n${replyText ? replyText.slice(0, 400) : ''}`.trim();
    } else {
      const mdName = 'output.md';
      fs.writeFileSync(path.join(outDir, mdName), replyText || `Tác vụ ${cleanProd}: ${cleanPrompt}`, 'utf8');
      artifacts.push({
        name: mdName,
        relPath: `${cleanProd}/${slug}/${mdName}`,
        previewUrl: `/api/studio/deliverables/${cleanProd}/${slug}/${mdName}`,
        mime: 'text/markdown; charset=utf-8'
      });
      steps.push({ step: 'save_output', ok: true, count: 1 });
    }

    return {
      ok: true,
      mode,
      productId: cleanProd,
      preset: presetKey,
      steps,
      installedTools,
      reply: replyText,
      artifacts,
      site,
      aiMeta: {
        engine: aiOut?.engine || 'local-ai',
        model: aiOut?.model || '',
        nodeId: aiOut?.nodeId || '',
        nodeName: aiOut?.nodeName || ''
      }
    };
  }
}
