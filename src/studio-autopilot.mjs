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
  a4_menu: { w: 1240, h: 1754, label: 'Menu / Tờ rơi A4 dọc (1240×1754)' },
  a4_landscape: { w: 1754, h: 1240, label: 'A4 ngang (1754×1240)' },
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
  if (/\ba4\b/.test(lower) && /ngang|landscape/.test(lower)) return 'a4_landscape';
  if (/\bmenu\b|thực đơn|bảng giá|\ba4\b/.test(lower)) return 'a4_menu';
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

  if (presetKey === 'a4_menu') {
    const isPho = /phở|pho\b/i.test(prompt);
    const headerTitle = escapeXml((isPho ? 'PHỞ TRUYỀN THỐNG' : rawTitle.slice(0, 32) || 'THỰC ĐƠN ĐẶC BIỆT').toUpperCase());
    const headerSub = escapeXml((isPho ? 'Hương vị gia truyền • Nước dùng hầm xương 12 giờ' : rawTitle.slice(0, 62)) || 'Menu / Bảng giá A4');
    const items = isPho
      ? [
          { cat: 'MÓN PHỞ ĐẶC TRƯNG', rows: [['Phở Tái Lăn / Tái Chín', '55.000đ'], ['Phở Nạm Gầu Giòn', '60.000đ'], ['Phở Gân Bò Hầm', '60.000đ'], ['Phở Bò Viên Đặc Biệt', '55.000đ'], ['Phở Đặc Biệt (Đầy đủ)', '70.000đ']] },
          { cat: 'MÓN GỌI THÊM', rows: [['Quẩy giòn nóng (đĩa)', '10.000đ'], ['Trứng chần', '10.000đ'], ['Thịt tái / nạm thêm', '25.000đ'], ['Bánh phở thêm', '10.000đ']] },
          { cat: 'ĐỒ UỐNG', rows: [['Trà đá / Trà nóng', '5.000đ'], ['Trà chanh tươi', '15.000đ'], ['Nước sấu / Me đá', '20.000đ'], ['Nước ngọt lon', '18.000đ']] }
        ]
      : [
          { cat: 'MỤC CHÍNH', rows: [['Lựa chọn Đặc biệt', '70.000đ'], ['Lựa chọn Tiêu chuẩn', '55.000đ'], ['Combo Đầy đủ', '85.000đ'], ['Món bán chạy nhất', '60.000đ']] },
          { cat: 'DỊCH VỤ / BỔ SUNG', rows: [['Tùy chọn thêm A', '15.000đ'], ['Tùy chọn thêm B', '20.000đ'], ['Đóng gói / Mang về', '5.000đ']] },
          { cat: 'ĐỒ UỐNG / KÈM THEO', rows: [['Trà / Nước suối', '10.000đ'], ['Thức uống đặc chế', '25.000đ']] }
        ];
    let curY = 420;
    const sectionsSvg = items.map((sec) => {
      const catSvg = `<text x="110" y="${curY}" font-family="Georgia,serif" font-size="34" font-weight="700" fill="#f59e0b" letter-spacing="2">${escapeXml(sec.cat)}</text>
  <line x1="110" y1="${curY + 18}" x2="1130" y2="${curY + 18}" stroke="#b45309" stroke-width="2" stroke-opacity="0.7"/>`;
      curY += 72;
      const rowsSvg = sec.rows.map(([name, price]) => {
        const row = `<text x="120" y="${curY}" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="30" fill="#fef3c7">${escapeXml(name)}</text>
  <line x1="560" y1="${curY - 8}" x2="940" y2="${curY - 8}" stroke="#78350f" stroke-width="2" stroke-dasharray="4 8"/>
  <text x="1120" y="${curY}" text-anchor="end" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="30" font-weight="700" fill="#fbbf24">${escapeXml(price)}</text>`;
        curY += 66;
        return row;
      }).join('\n  ');
      curY += 48;
      return `${catSvg}\n  ${rowsSvg}`;
    }).join('\n  ');

    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${p.w} ${p.h}" width="${p.w}" height="${p.h}">
  <defs>
    <linearGradient id="menuBg" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#1c120d"/>
      <stop offset="50%" stop-color="#271710"/>
      <stop offset="100%" stop-color="#140c08"/>
    </linearGradient>
    <linearGradient id="goldGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#d97706"/>
      <stop offset="50%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#d97706"/>
    </linearGradient>
  </defs>
  <rect width="${p.w}" height="${p.h}" fill="url(#menuBg)"/>
  <rect x="44" y="44" width="${p.w - 88}" height="${p.h - 88}" rx="18" fill="none" stroke="url(#goldGrad)" stroke-width="6"/>
  <rect x="64" y="64" width="${p.w - 128}" height="${p.h - 128}" rx="12" fill="none" stroke="#b45309" stroke-width="2" stroke-opacity="0.65"/>
  <text x="620" y="165" text-anchor="middle" font-family="Georgia,serif" font-size="24" fill="#fbbf24" letter-spacing="8">— THỰC ĐƠN A4 —</text>
  <text x="620" y="255" text-anchor="middle" font-family="Georgia,serif" font-size="68" font-weight="700" fill="#fef3c7">${headerTitle}</text>
  <text x="620" y="310" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="26" fill="#e7e5e4">${headerSub}</text>
  <line x1="220" y1="348" x2="1020" y2="348" stroke="url(#goldGrad)" stroke-width="3"/>
  ${sectionsSvg}
  <line x1="160" y1="1585" x2="1080" y2="1585" stroke="#b45309" stroke-width="2" stroke-opacity="0.7"/>
  <text x="620" y="1635" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="24" fill="#fde68a">Hotline / Zalo: 09xx.xxx.xxx • Mở cửa: 06:00 – 21:30 hằng ngày</text>
  <text x="620" y="1675" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="18" fill="#a8a29e">Thiết kế tự động bởi TunLink Design Studio (A4 300DPI)</text>
</svg>`;
  }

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

function sanitizeWebsiteTitle(rawTitle = '', prompt = '') {
  const candidate = String(rawTitle || '').trim();
  const looksInternalPrompt = /^(xây dựng website|tạo website|làm website|thiết kế website|build a website)/i.test(candidate);
  if (candidate && !looksInternalPrompt) return candidate.slice(0, 60);
  const quoted = String(prompt || '').match(/dự án\s+"([^"]+)"/i);
  if (quoted?.[1]) return quoted[1].trim().slice(0, 60);
  const cleaned = String(prompt || '')
    .replace(/\[Asset đã tạo[\s\S]*$/i, '')
    .replace(/^(xây dựng|tạo|làm|thiết kế)\s+(website|trang web)\s*(responsive\s*html\/css\/js\s*hoàn chỉnh\s*(\([^)]*\))?\s*(cho\s+dự\s+án\s*)?)?/i, '')
    .trim();
  return (cleaned || 'TunLink Web Project').slice(0, 60);
}

function isCompleteHtmlDocument(html = '') {
  const s = String(html || '').trim();
  if (s.length < 40) return false;
  const hasStart = /<!doctype\s+html|<html[\s>]/i.test(s);
  const hasBodyOrEnd = /<\/html>\s*$/i.test(s) || /<\/body>/i.test(s);
  const hasVisibleTag = /<(h[1-6]|div|main|section|header|p|article|canvas|svg|form)\b/i.test(s);
  return hasStart && hasBodyOrEnd && hasVisibleTag;
}

function parseWebsiteArtifacts(replyText = '', prompt = '', { allowFallback = false } = {}) {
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
        if (cleanFiles['index.html'] && isCompleteHtmlDocument(cleanFiles['index.html'])) {
          return { title: sanitizeWebsiteTitle(parsed.title, prompt), files: cleanFiles };
        }
      }
    } catch {}
  }

  const htmlBlock = extractCodeArtifact(replyText, { preferLang: 'html' });
  if (htmlBlock?.code && isCompleteHtmlDocument(htmlBlock.code)) {
    const cssBlock = extractCodeArtifact(replyText, { preferLang: 'css' });
    const jsBlock = extractCodeArtifact(replyText, { preferLang: 'js' });
    const files = { 'index.html': htmlBlock.code };
    if (cssBlock?.lang === 'css') files['styles.css'] = cssBlock.code;
    if (jsBlock && (jsBlock.lang === 'js' || jsBlock.lang === 'javascript')) files['app.js'] = jsBlock.code;
    const titleMatch = htmlBlock.code.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
    return { title: sanitizeWebsiteTitle(titleMatch?.[1] || '', prompt), files };
  }

  if (allowFallback) {
    return buildFallbackWebsiteFiles({ prompt, title: sanitizeWebsiteTitle('', prompt) });
  }
  return null;
}

export class StudioWebSiteHost {
  constructor({
    dataDir = '',
    portStart = 48900,
    portEnd = 48999,
    getLanIpFn = () => '127.0.0.1',
    cloudflaredAvailableFn = () => false,
    spawnFn = spawn,
    verifyPublicUrlFn = null
  } = {}) {
    this.dataDir = dataDir ? path.resolve(dataDir) : '';
    this.storePath = this.dataDir ? path.join(this.dataDir, 'studio-sites.json') : '';
    this.portStart = portStart;
    this.portEnd = portEnd;
    this._getLanIpFn = getLanIpFn;
    this._cloudflaredAvailableFn = cloudflaredAvailableFn;
    this._spawnFn = spawnFn;
    this._verifyPublicUrlFn = typeof verifyPublicUrlFn === 'function' ? verifyPublicUrlFn : null;
    this.sites = new Map(); // siteId -> { siteId, dir, port, server, tunnelProc, localUrl, lanUrl, publicUrl, publicUrlLive, verified, enableFreeDomain, startedAt }
  }

  _persistSites() {
    if (!this.storePath) return;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const list = [...this.sites.values()].map((s) => ({
        siteId: s.siteId,
        dir: s.dir,
        title: s.title,
        port: s.port,
        enableFreeDomain: Boolean(s.enableFreeDomain),
        startedAt: s.startedAt
      }));
      const tmp = `${this.storePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ updatedAt: Date.now(), sites: list }, null, 2), 'utf8');
      fs.renameSync(tmp, this.storePath);
    } catch {}
  }

  async restorePersistedSites() {
    if (!this.storePath || !fs.existsSync(this.storePath)) {
      return { ok: true, restoredCount: 0, sites: [] };
    }
    let list = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      list = Array.isArray(parsed?.sites) ? parsed.sites : [];
    } catch {
      return { ok: false, restoredCount: 0, sites: [] };
    }
    const restored = [];
    for (const item of list.slice(0, 12)) {
      if (!item?.siteId || !item?.dir) continue;
      const indexPath = path.join(path.resolve(item.dir), 'index.html');
      if (!fs.existsSync(indexPath)) continue;
      if (this.sites.has(item.siteId)) continue;
      try {
        const res = await this.startSite({
          siteId: item.siteId,
          dir: item.dir,
          title: item.title || item.siteId,
          enableFreeDomain: Boolean(item.enableFreeDomain),
          port: Number(item.port) || 0
        });
        if (res?.ok) restored.push(res);
      } catch {}
    }
    return { ok: true, restoredCount: restored.length, sites: restored };
  }

  _findFreePort() {
    const used = new Set([...this.sites.values()].map((s) => s.port));
    for (let p = this.portStart; p <= this.portEnd; p++) {
      if (!used.has(p)) return p;
    }
    return 0;
  }

  async _verifyLocalHttp(localUrl, timeoutMs = 4000) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetch(`${localUrl}/`, {
          headers: { Connection: 'close' },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (res.status !== 200) return false;
        const body = await res.text();
        return body.trim().length > 0;
      } catch {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 80));
      }
    }
    return false;
  }

  async _verifyPublicHttp(publicUrl) {
    if (!publicUrl) return false;
    if (this._verifyPublicUrlFn) {
      try {
        return Boolean(await this._verifyPublicUrlFn(publicUrl));
      } catch {
        return false;
      }
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
      try {
        const res = await fetch(`${publicUrl}/`, { signal: AbortSignal.timeout(4000) });
        if (res.status >= 200 && res.status < 400) return true;
      } catch {}
    }
    return false;
  }

  async _tryQuickTunnel(port, timeoutMs = 15000) {
    if (!this._cloudflaredAvailableFn?.()) return { url: '', proc: null };
    return new Promise((resolve) => {
      let proc = null;
      let settled = false;
      let foundUrl = '';
      let regTimer = null;
      const done = (url) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (regTimer) clearTimeout(regTimer);
        if (!url) {
          try { proc?.kill?.('SIGTERM'); } catch {}
        }
        resolve({ url, proc: url ? proc : null });
      };
      const timer = setTimeout(() => {
        done(foundUrl ? '' : '');
      }, timeoutMs);
      timer.unref?.();
      try {
        proc = this._spawnFn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], {
          stdio: ['ignore', 'pipe', 'pipe']
        });
        const onData = (chunk) => {
          const text = String(chunk || '');
          const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
          if (m && !foundUrl) {
            foundUrl = m[0];
            // Wait briefly for tunnel edge registration unless already registered in same chunk
            if (!/registered tunnel connection/i.test(text)) {
              regTimer = setTimeout(() => done(foundUrl), Math.min(5000, Math.max(500, timeoutMs - 1000)));
              regTimer.unref?.();
            }
          }
          if (foundUrl && /registered tunnel connection/i.test(text)) {
            done(foundUrl);
          }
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
    if (!fs.existsSync(path.join(rootDir, 'index.html'))) {
      return { ok: false, reason: 'INDEX_HTML_MISSING' };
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
      server.once('error', (err) => {
        if (err?.code === 'EADDRINUSE' && listenPort !== 0) {
          server.listen(0, '0.0.0.0', () => {
            const addr = server.address();
            resolve(typeof addr === 'object' && addr ? addr.port : 0);
          });
          return;
        }
        reject(err);
      });
      server.listen(listenPort, '0.0.0.0', () => {
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : listenPort);
      });
    });

    const lanIp = this._getLanIpFn() || '127.0.0.1';
    const localUrl = `http://127.0.0.1:${boundPort}`;
    const lanUrl = `http://${lanIp}:${boundPort}`;

    const localOk = await this._verifyLocalHttp(localUrl);
    if (!localOk) {
      await new Promise((r) => { try { server.close(() => r()); } catch { r(); } });
      return { ok: false, reason: 'LOCAL_HTTP_VERIFY_FAILED' };
    }

    let publicUrl = '';
    let publicUrlLive = false;
    let tunnelProc = null;

    if (enableFreeDomain) {
      const tun = await this._tryQuickTunnel(boundPort);
      if (tun.url && tun.proc) {
        const pubOk = await this._verifyPublicHttp(tun.url);
        if (pubOk) {
          publicUrl = tun.url;
          publicUrlLive = true;
          tunnelProc = tun.proc;
        } else {
          try { tun.proc.kill?.('SIGTERM'); } catch {}
        }
      }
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
      publicUrlLive,
      verified: true,
      enableFreeDomain: Boolean(enableFreeDomain),
      startedAt: Date.now()
    };
    if (tunnelProc?.once) {
      tunnelProc.once('exit', () => {
        record.publicUrl = '';
        record.publicUrlLive = false;
        record.tunnelProc = null;
      });
    }
    this.sites.set(cleanId, record);
    this._persistSites();
    return { ok: true, ...this._publicSite(record) };
  }

  _publicSite(record) {
    return {
      siteId: record.siteId,
      title: record.title,
      port: record.port,
      localUrl: record.localUrl,
      lanUrl: record.lanUrl,
      publicUrl: record.publicUrlLive ? record.publicUrl : '',
      publicUrlLive: Boolean(record.publicUrlLive),
      verified: Boolean(record.verified),
      startedAt: record.startedAt
    };
  }

  async stopSite(siteId, { preservePersisted = false } = {}) {
    const record = this.sites.get(String(siteId || ''));
    if (!record) return { ok: false, reason: 'SITE_NOT_FOUND' };
    this.sites.delete(record.siteId);
    if (!preservePersisted) this._persistSites();
    try { record.tunnelProc?.kill?.('SIGTERM'); } catch {}
    await new Promise((resolve) => {
      try {
        record.server.close(() => resolve());
        record.server.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
    return { ok: true, stopped: true, siteId: record.siteId };
  }

  listSites() {
    return [...this.sites.values()].map((s) => this._publicSite(s));
  }

  async stopAll({ preservePersisted = false } = {}) {
    const ids = [...this.sites.keys()];
    await Promise.all(ids.map((id) => this.stopSite(id, { preservePersisted })));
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
    model = '',
    excludeNodeIds = [],
    signal = null,
    allowStubFallback = false,
    onProgress = null
  } = {}) {
    const emit = (payload) => {
      try { if (typeof onProgress === 'function') onProgress(payload); } catch {}
    };
    const cleanProd = String(productId || 'video').trim().toLowerCase();
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return { ok: false, error: 'Vui lòng nhập yêu cầu.' };
    }

    emit({ stage: 'validate', pct: 10, label: 'Kiểm tra an toàn & yêu cầu' });
    const guard = evaluateSafetyGuard({ text: cleanPrompt, command: cleanPrompt });
    if (!guard.allowed) {
      return {
        ok: false,
        code: 'SAFETY_BLOCKED',
        error: `Yêu cầu bị chặn bởi Rule bảo mật TunLink: ${guard.violations.map((v) => v.reason).join('; ')}`
      };
    }

    emit({ stage: 'tools', pct: 25, label: 'Kiểm tra / chuẩn bị công cụ Studio' });
    const steps = [];
    const { installedTools, steps: toolSteps } = await this._ensureTools(cleanProd, {
      autoInstallTools: mode === 'easy' && autoInstallTools
    });
    steps.push(...toolSteps);

    const presetKey = cleanProd === 'design' ? inferDesignPreset(cleanPrompt, preset) : '';
    const systemPrompt = this._buildSystemPrompt(cleanProd, presetKey);
    emit({ stage: 'ai_generate', pct: 45, label: 'AI Swarm đang thiết kế / sinh mã...', detail: presetKey ? `Preset: ${presetKey}` : '' });
    let aiOut = null;
    let replyText = '';
    let aiError = '';
    if (this._callAiFn) {
      try {
        aiOut = await this._callAiFn({
          product: cleanProd,
          systemPrompt,
          prompt: cleanPrompt,
          nodeId,
          model,
          excludeNodeIds: Array.isArray(excludeNodeIds) ? excludeNodeIds : [],
          signal
        });
        replyText = String(aiOut?.reply || '');
        const aiOk = aiOut?.ok !== false && replyText.trim().length > 0;
        if (!aiOk) {
          aiError = String(aiOut?.error || 'AI trả về phản hồi rỗng hoặc thất bại.');
        }
        steps.push({ step: 'ai_generate', ok: aiOk, engine: aiOut?.engine || 'local-ai', model: aiOut?.model || '', error: aiOk ? '' : aiError });
      } catch (err) {
        aiError = err?.message || 'AI_ERROR';
        steps.push({ step: 'ai_generate', ok: false, error: aiError });
      }
      if (aiError && !allowStubFallback) {
        emit({ stage: 'error', pct: 50, label: `Lỗi AI: ${aiError.slice(0, 120)}` });
        return {
          ok: false,
          code: 'AI_GENERATION_FAILED',
          error: aiError,
          mode,
          productId: cleanProd,
          preset: presetKey,
          steps,
          installedTools,
          reply: '',
          artifacts: [],
          site: null,
          aiMeta: {
            engine: aiOut?.engine || 'local-ai',
            model: aiOut?.model || '',
            nodeId: aiOut?.nodeId || nodeId || '',
            nodeName: aiOut?.nodeName || ''
          }
        };
      }
    }

    emit({ stage: 'build_deliverables', pct: 80, label: 'Đang kiểm chứng & xuất file kết quả vào Dự án...', model: aiOut?.model || '', nodeName: aiOut?.nodeName || '' });
    const slug = `${slugify(cleanPrompt, cleanProd)}-${Date.now().toString(36).slice(-4)}`;
    const outDir = path.join(this.outputsDir, cleanProd, slug);
    const artifacts = [];
    let site = null;

    if (cleanProd === 'design') {
      const extracted = extractCodeArtifact(replyText, { preferLang: 'svg' });
      const hasValidSvg = Boolean(extracted && /<svg[\s\S]*<\/svg>/i.test(extracted.code) && extracted.code.length >= 60);
      if (!hasValidSvg && this._callAiFn && !allowStubFallback) {
        emit({ stage: 'error', pct: 80, label: 'AI không sinh được file SVG hợp lệ' });
        return {
          ok: false,
          code: 'INVALID_SVG_ARTIFACT',
          error: 'AI không trả về mã SVG hoàn chỉnh (<svg>...</svg>), từ chối báo xong giả.',
          mode,
          productId: cleanProd,
          preset: presetKey,
          steps,
          installedTools,
          reply: replyText,
          artifacts: [],
          site: null,
          aiMeta: {
            engine: aiOut?.engine || 'local-ai',
            model: aiOut?.model || '',
            nodeId: aiOut?.nodeId || nodeId || '',
            nodeName: aiOut?.nodeName || ''
          }
        };
      }
      const svgCode = hasValidSvg
        ? extracted.code
        : buildFallbackDesignSvg({ prompt: cleanPrompt, presetKey });
      fs.mkdirSync(outDir, { recursive: true });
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
      const pkg = parseWebsiteArtifacts(replyText, cleanPrompt, { allowFallback: allowStubFallback || !this._callAiFn });
      if (!pkg) {
        emit({ stage: 'error', pct: 80, label: 'Mã website từ AI bị cắt cụt / thiếu index.html' });
        return {
          ok: false,
          code: 'INCOMPLETE_WEB_ARTIFACT',
          error: 'AI trả về mã website bị cắt cụt hoặc thiếu file index.html hoàn chỉnh, từ chối dựng web mẫu giả.',
          mode,
          productId: cleanProd,
          preset: presetKey,
          steps,
          installedTools,
          reply: replyText,
          artifacts: [],
          site: null,
          aiMeta: {
            engine: aiOut?.engine || 'local-ai',
            model: aiOut?.model || '',
            nodeId: aiOut?.nodeId || nodeId || '',
            nodeName: aiOut?.nodeName || ''
          }
        };
      }
      fs.mkdirSync(outDir, { recursive: true });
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
      if (!site?.ok) {
        emit({ stage: 'error', pct: 85, label: 'Không khởi chạy/kiểm chứng được Web Server' });
        return {
          ok: false,
          code: 'WEB_HOST_VERIFY_FAILED',
          error: `Không khởi chạy hoặc không kiểm chứng được HTTP 200 cho website (${site?.reason || 'HOST_FAILED'}).`,
          mode,
          productId: cleanProd,
          preset: presetKey,
          steps,
          installedTools,
          reply: replyText,
          artifacts,
          site: null,
          aiMeta: {
            engine: aiOut?.engine || 'local-ai',
            model: aiOut?.model || '',
            nodeId: aiOut?.nodeId || nodeId || '',
            nodeName: aiOut?.nodeName || ''
          }
        };
      }
      const indexArtifact = artifacts.find((a) => a.name === 'index.html');
      if (indexArtifact?.previewUrl) {
        site.previewUrl = indexArtifact.previewUrl;
      }
      const linkLine = site.publicUrl
        ? `🌐 Link công khai (đã kiểm chứng): ${site.publicUrl}\n🏠 LAN IP: ${site.lanUrl}\n💻 Local: ${site.localUrl}${site.previewUrl ? `\n📄 Bản lưu cố định: ${site.previewUrl}` : ''}`
        : `🏠 LAN IP: ${site.lanUrl}\n💻 Local: ${site.localUrl}${site.previewUrl ? `\n📄 Bản lưu cố định: ${site.previewUrl}` : ''}`;
      replyText = `✅ Đã tự code, kiểm chứng HTTP 200 & khởi chạy Website **${pkg.title}** thành công!\n${linkLine}\n\n${replyText ? replyText.slice(0, 400) : ''}`.trim();
    } else {
      if (this._callAiFn && replyText.trim().length < 20 && !allowStubFallback) {
        emit({ stage: 'error', pct: 80, label: 'AI trả về nội dung rỗng' });
        return {
          ok: false,
          code: 'EMPTY_DELIVERABLE',
          error: 'AI trả về nội dung rỗng hoặc quá ngắn, từ chối báo xong giả.',
          mode,
          productId: cleanProd,
          preset: presetKey,
          steps,
          installedTools,
          reply: replyText,
          artifacts: [],
          site: null,
          aiMeta: {
            engine: aiOut?.engine || 'local-ai',
            model: aiOut?.model || '',
            nodeId: aiOut?.nodeId || nodeId || '',
            nodeName: aiOut?.nodeName || ''
          }
        };
      }
      fs.mkdirSync(outDir, { recursive: true });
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

    emit({ stage: 'done', pct: 100, label: 'Hoàn tất tác vụ Studio' });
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

/**
 * Persistent async task tracker for Studio Products (Design / Web / Video / Game / Admin).
 * Tracks real-time stage progress so users can reload, switch tabs, or chat while tasks run.
 */
export class StudioAsyncTaskManager {
  constructor({ dataDir = '.', maxTasks = 60 } = {}) {
    this.dataDir = path.resolve(dataDir || '.');
    this.storePath = path.join(this.dataDir, 'studio-tasks.json');
    this.maxTasks = Math.max(10, Number(maxTasks) || 60);
    this.tasks = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const list = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
      let recovered = false;
      const now = Date.now();
      for (const t of list) {
        if (t && t.status === 'running') {
          const attempts = Number(t.resumeAttempts || 0);
          const ageMs = now - Number(t.startedAt || 0);
          if (attempts < 2 && ageMs < 12 * 3600 * 1000) {
            t.status = 'interrupted_resumable';
            t.resumable = true;
            t.label = 'Đang chờ tự động tiếp tục sau khi khởi động lại...';
          } else {
            t.status = 'interrupted';
            t.resumable = false;
            t.label = 'Tác vụ bị gián đoạn do server khởi động lại';
            t.finishedAt = now;
            t.elapsedMs = Math.max(0, now - (Number(t.startedAt) || now));
          }
          recovered = true;
        }
      }
      if (recovered) {
        this._saveList(list);
      }
      return list;
    } catch {
      return [];
    }
  }

  _saveList(list) {
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const tmp = `${this.storePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ updatedAt: Date.now(), tasks: list.slice(0, this.maxTasks) }, null, 2), 'utf8');
      fs.renameSync(tmp, this.storePath);
    } catch {}
  }

  _save() {
    if (this.tasks.length > this.maxTasks) this.tasks.length = this.maxTasks;
    this._saveList(this.tasks);
  }

  createTask({
    projectId = 'default',
    productId = 'design',
    conversationId = '',
    prompt = '',
    preset = '',
    mode = 'easy',
    nodeId = '',
    model = ''
  } = {}) {
    const now = Date.now();
    const task = {
      id: `stask-${crypto.randomBytes(5).toString('hex')}`,
      status: 'running',
      stage: 'queued',
      pct: 5,
      label: 'Đang khởi tạo tác vụ...',
      detail: '',
      projectId: String(projectId || 'default').trim() || 'default',
      productId: String(productId || 'design').trim().toLowerCase() || 'design',
      conversationId: String(conversationId || ''),
      prompt: String(prompt || '').slice(0, 600),
      preset: String(preset || ''),
      mode: mode === 'advance' ? 'advance' : 'easy',
      nodeId: String(nodeId || ''),
      model: String(model || ''),
      nodeName: '',
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      elapsedMs: 0,
      stages: [{ stage: 'queued', pct: 5, label: 'Đang khởi tạo tác vụ...', at: now }],
      artifacts: [],
      site: null,
      installedTools: [],
      reply: '',
      error: '',
      assistantMessageId: ''
    };
    this.tasks.unshift(task);
    this._save();
    return task;
  }

  updateProgress(taskId, { stage = '', pct = null, label = '', detail = '', model = '', nodeName = '' } = {}) {
    const task = this.getTask(taskId);
    if (!task) return null;
    const now = Date.now();
    if (stage) task.stage = String(stage);
    if (pct !== null && Number.isFinite(Number(pct))) {
      task.pct = Math.max(0, Math.min(100, Math.round(Number(pct))));
    }
    if (label) task.label = String(label);
    if (detail !== undefined) task.detail = String(detail || '');
    if (model) task.model = String(model);
    if (nodeName) task.nodeName = String(nodeName);
    task.updatedAt = now;
    task.elapsedMs = Math.max(0, now - (Number(task.startedAt) || now));
    task.stages.push({ stage: task.stage, pct: task.pct, label: task.label, at: now });
    if (task.stages.length > 25) task.stages = task.stages.slice(-25);
    this._save();
    return task;
  }

  completeTask(taskId, {
    ok = true,
    reply = '',
    artifacts = [],
    site = null,
    installedTools = [],
    aiMeta = null,
    error = '',
    assistantMessageId = ''
  } = {}) {
    const task = this.getTask(taskId);
    if (!task) return null;
    const now = Date.now();
    task.status = ok ? 'done' : 'error';
    task.stage = ok ? 'done' : 'error';
    task.pct = 100;
    task.label = ok ? 'Hoàn tất tác vụ Studio' : `Lỗi: ${String(error || 'Thất bại').slice(0, 120)}`;
    task.finishedAt = now;
    task.updatedAt = now;
    task.elapsedMs = Math.max(0, now - (Number(task.startedAt) || now));
    task.reply = String(reply || '');
    task.artifacts = Array.isArray(artifacts) ? artifacts : [];
    task.site = site || null;
    task.installedTools = Array.isArray(installedTools) ? installedTools : [];
    task.error = ok ? '' : String(error || 'Thất bại');
    if (aiMeta?.model) task.model = String(aiMeta.model);
    if (aiMeta?.nodeName) task.nodeName = String(aiMeta.nodeName);
    if (assistantMessageId) task.assistantMessageId = String(assistantMessageId);
    task.stages.push({ stage: task.stage, pct: 100, label: task.label, at: now });
    this._save();
    return task;
  }

  hasActiveTasks(maxAgeMs = 12 * 60 * 1000) {
    const now = Date.now();
    return this.tasks.some((t) => {
      if (!t || t.status !== 'running') return false;
      const last = Number(t.updatedAt || t.startedAt || 0);
      return last > 0 && (now - last) <= maxAgeMs;
    });
  }

  getResumableTasks() {
    return this.tasks.filter((t) => t && t.status === 'interrupted_resumable' && t.resumable !== false && Number(t.resumeAttempts || 0) < 2);
  }

  markResuming(taskId) {
    const task = this.getTask(taskId);
    if (!task) return null;
    const now = Date.now();
    task.resumeAttempts = Number(task.resumeAttempts || 0) + 1;
    task.status = 'running';
    task.stage = 'resuming';
    task.pct = Math.max(10, Number(task.pct || 10));
    task.label = '🔄 Đang tự động tiếp tục tác vụ...';
    task.updatedAt = now;
    task.stages.push({ stage: 'resuming', pct: task.pct, label: task.label, at: now });
    this._save();
    return task;
  }

  getTask(taskId) {
    const id = String(taskId || '').trim();
    if (!id) return null;
    return this.tasks.find((t) => t.id === id) || null;
  }

  listTasks({ projectId = '', productId = '', conversationId = '', status = '', limit = 20 } = {}) {
    const cleanProj = String(projectId || '').trim();
    const cleanProd = String(productId || '').trim().toLowerCase();
    const cleanConv = String(conversationId || '').trim();
    const cleanStatus = String(status || '').trim().toLowerCase();
    const max = Math.max(1, Math.min(100, Number(limit) || 20));
    const now = Date.now();
    return this.tasks
      .filter((t) => (!cleanProj || t.projectId === cleanProj)
        && (!cleanProd || t.productId === cleanProd)
        && (!cleanConv || t.conversationId === cleanConv)
        && (!cleanStatus || t.status === cleanStatus))
      .slice(0, max)
      .map((t) => ({
        ...t,
        elapsedMs: t.status === 'running' ? Math.max(0, now - (Number(t.startedAt) || now)) : t.elapsedMs
      }));
  }
}
