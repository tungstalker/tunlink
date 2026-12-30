/**
 * Golden Template & Blueprint Generator for the 4-Wave Autonomous Website Factory.
 * Layer 2 `orchestrator` domain: pure ESM, zero cross-domain imports, zero npm dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';

export const REQUIRED_WEBSITE_ROUTES = Object.freeze([
  '/',
  '/san-pham',
  '/bai-viet',
  '/gioi-thieu',
  '/huong-dan',
  '/dang-ky'
]);

export const REQUIRED_SQLITE_TABLES = Object.freeze(['products', 'articles', 'registrations']);

function toSlug(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'website-demo';
}

function inferBrandFromPrompt(prompt = '') {
  const clean = String(prompt || '')
    .replace(/^(tạo|làm|xây\s*dựng|thiết\s*kế|build|create)\s+(?:1\s+|một\s+)?(?:website|trang\s*web|web\s*app|cửa\s*hàng\s*online)\s*(?:bán\s+|về\s+|cho\s+)?/i, '')
    .replace(/[.!?]+$/g, '')
    .trim();
  const label = clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Craft Store';
  return label.slice(0, 72);
}

function detectDomainSeed(prompt = '', brand = '') {
  const lower = String(prompt || '').toLowerCase();
  if (/(cocktail|mocktail|đồ\s*uống|pha\s*chế|bar|nước\s*uống)/i.test(lower)) {
    return {
      tagline: 'Tinh hoa pha chế thủ công — Giao lạnh tận nơi trong 30 phút',
      heroPrompt: `Cinematic wide hero banner photo of artisanal craft cocktails on a dark walnut bar counter with warm amber lighting, fresh citrus garnish, ice mist, ultra detailed photography, 16:9`,
      aboutPrompt: `Warm editorial photo of a modern cocktail mixologist crafting drinks with glass shakers and botanical herbs, shallow depth of field, golden lighting`,
      videoPrompt: `Slow cinematic pan across glistening craft cocktail glasses with rising mist and golden bar lights, smooth natural motion`,
      products: [
        { slug: 'saigon-sunset', name: 'Saigon Sunset Cocktail', price: '129.000đ', summary: 'Cam đỏ tươi, syrup hoa dâm bụt và thảo mộc nhẹ dịu.', image: 'assets/images/product-1.png', prompt: 'Studio product photo of vibrant orange red sunset cocktail in crystal glass with dried orange slice, dark moody bar backdrop' },
        { slug: 'emerald-mojito', name: 'Emerald Mint Tonic', price: '109.000đ', summary: 'Lá bạc hà Đà Lạt, chanh xanh ép lạnh và soda khoáng tươi.', image: 'assets/images/product-2.png', prompt: 'Studio product photo of refreshing green mint lime cocktail with crushed ice and condensation droplets, moody emerald lighting' },
        { slug: 'smoked-espresso', name: 'Smoked Espresso Martini', price: '149.000đ', summary: 'Cà phê Arabica Cầu Đất cold brew kết hợp caramel khói.', image: 'assets/images/product-3.png', prompt: 'Studio product photo of glossy dark espresso martini in coupe glass topped with coffee beans and fine crema, warm rim light' }
      ],
      articles: [
        { slug: 'cach-chon-ly-pha-che', title: 'Cách chọn ly chuẩn cho từng dòng Cocktail tại nhà', excerpt: 'Bí quyết giữ hương thơm và độ lạnh lý tưởng từ ly Highball đến Coupe.' },
        { slug: 'xu-huong-do-uong-2026', title: 'Xu hướng đồ uống thảo mộc ít đường 2026', excerpt: 'Kết hợp trái cây nhiệt đới Việt Nam cùng botanical syrup tự nhiên.' }
      ],
      guides: [
        'Bước 1: Ướp lạnh ly thủy tinh trong ngăn mát ít nhất 10 phút trước khi rót.',
        'Bước 2: Lắc đều chai cocktail thủ công với đá viên già trong 8–10 giây.',
        'Bước 3: Trang trí thêm lát cam sấy hoặc nhánh hương thảo để tăng tầng hương.'
      ]
    };
  }
  return {
    tagline: `${brand} — Trải nghiệm hiện đại, đặt hàng nhanh & tư vấn tận tâm`,
    heroPrompt: `Modern editorial wide hero banner photo representing ${brand}, clean composition, warm cinematic studio lighting, 16:9`,
    aboutPrompt: `Professional warm lifestyle photography depicting the story and craftsmanship behind ${brand}, natural lighting`,
    videoPrompt: `Smooth cinematic slow camera motion showcasing ${brand} studio scene with soft light reflections`,
    products: [
      { slug: 'combo-tieu-chuan', name: `${brand} Tiêu Chuẩn`, price: '199.000đ', summary: 'Lựa chọn cân bằng, phù hợp trải nghiệm hàng ngày.', image: 'assets/images/product-1.png', prompt: `Clean commercial studio product photograph for ${brand} standard edition, soft shadows` },
      { slug: 'combo-cao-cap', name: `${brand} Đặc Biệt`, price: '349.000đ', summary: 'Phiên bản hoàn thiện cao cấp, ưu đãi giao nhanh.', image: 'assets/images/product-2.png', prompt: `Premium studio product photograph for ${brand} signature edition, warm accent lighting` },
      { slug: 'combo-qua-tang', name: `${brand} Bộ Quà Tặng`, price: '499.000đ', summary: 'Hộp thiết kế sang trọng kèm hướng dẫn sử dụng chi tiết.', image: 'assets/images/product-3.png', prompt: `Elegant gift box studio photography for ${brand}, minimal modern backdrop` }
    ],
    articles: [
      { slug: 'huong-dan-lua-chon', title: `Kinh nghiệm chọn gói ${brand} phù hợp nhất`, excerpt: 'Tổng hợp tiêu chí chất lượng giúp bạn ra quyết định nhanh.' },
      { slug: 'cau-chuyen-thuong-hieu', title: `Hành trình phát triển của ${brand}`, excerpt: 'Từ ý tưởng bản địa đến quy trình kiểm định nghiêm ngặt.' }
    ],
    guides: [
      'Bước 1: Chọn sản phẩm phù hợp tại trang Sản phẩm.',
      'Bước 2: Điền thông tin tại trang Đăng ký để nhận ưu đãi & xác nhận.',
      'Bước 3: Theo dõi trạng thái giao hàng và phản hồi hỗ trợ 24/7.'
    ]
  };
}

export function buildWebsiteBlueprint({ prompt = '', slug = '', projectName = '', profileId = 'default' } = {}) {
  const brand = String(projectName || '').trim() || inferBrandFromPrompt(prompt);
  const cleanSlug = toSlug(slug || brand);
  const seed = detectDomainSeed(prompt, brand);

  return {
    schemaVersion: 1,
    slug: cleanSlug,
    projectName: brand,
    ownerProfileId: String(profileId || 'default').trim().toLowerCase() || 'default',
    prompt: String(prompt || '').trim(),
    tagline: seed.tagline,
    createdAt: new Date().toISOString(),
    pages: [
      { route: '/', title: `${brand} — Trang chủ`, template: 'home' },
      { route: '/san-pham', title: `Sản phẩm — ${brand}`, template: 'products' },
      { route: '/bai-viet', title: `Bài viết — ${brand}`, template: 'articles' },
      { route: '/gioi-thieu', title: `Giới thiệu — ${brand}`, template: 'about' },
      { route: '/huong-dan', title: `Hướng dẫn — ${brand}`, template: 'guide' },
      { route: '/dang-ky', title: `Đăng ký & Đặt hàng — ${brand}`, template: 'register' }
    ],
    database: {
      path: 'data/app.db',
      driver: 'sqlite',
      tables: [...REQUIRED_SQLITE_TABLES]
    },
    seedData: {
      products: seed.products,
      articles: seed.articles,
      guides: seed.guides
    },
    assetManifest: [
      { id: 'hero', kind: 'image', relPath: 'assets/images/hero.png', aspectRatio: '16:9', targetResolution: '2K', prompt: seed.heroPrompt, optional: false },
      { id: 'product-1', kind: 'image', relPath: 'assets/images/product-1.png', aspectRatio: '1:1', targetResolution: '1K', prompt: seed.products[0].prompt, optional: false },
      { id: 'product-2', kind: 'image', relPath: 'assets/images/product-2.png', aspectRatio: '1:1', targetResolution: '1K', prompt: seed.products[1].prompt, optional: false },
      { id: 'product-3', kind: 'image', relPath: 'assets/images/product-3.png', aspectRatio: '1:1', targetResolution: '1K', prompt: seed.products[2].prompt, optional: false },
      { id: 'about', kind: 'image', relPath: 'assets/images/about.png', aspectRatio: '16:9', targetResolution: '1K', prompt: seed.aboutPrompt, optional: false },
      { id: 'intro-video', kind: 'video', relPath: 'assets/videos/intro.mp4', aspectRatio: '16:9', targetResolution: '1K', prompt: seed.videoPrompt, optional: true }
    ]
  };
}

export function validateWebsiteBlueprint(blueprint) {
  const errors = [];
  if (!blueprint || typeof blueprint !== 'object') {
    return { ok: false, errors: ['Blueprint must be an object.'] };
  }
  if (!blueprint.slug || typeof blueprint.slug !== 'string') errors.push('Missing blueprint.slug');
  if (!blueprint.projectName || typeof blueprint.projectName !== 'string') errors.push('Missing blueprint.projectName');

  const routes = new Set((Array.isArray(blueprint.pages) ? blueprint.pages : []).map((p) => p?.route));
  for (const reqRoute of REQUIRED_WEBSITE_ROUTES) {
    if (!routes.has(reqRoute)) errors.push(`Missing required page route: ${reqRoute}`);
  }

  const dbPath = String(blueprint.database?.path || '');
  if (!dbPath.endsWith('.db')) errors.push('database.path must end with .db');
  const tables = new Set(Array.isArray(blueprint.database?.tables) ? blueprint.database.tables : []);
  for (const t of REQUIRED_SQLITE_TABLES) {
    if (!tables.has(t)) errors.push(`Missing required SQLite table: ${t}`);
  }

  const assets = Array.isArray(blueprint.assetManifest) ? blueprint.assetManifest : [];
  if (assets.length === 0) errors.push('assetManifest must not be empty');
  for (const a of assets) {
    const rel = String(a?.relPath || '');
    if (!rel.startsWith('assets/') || rel.includes('..')) {
      errors.push(`Invalid asset relPath: ${rel}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function buildDbModuleSource() {
  return `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
export const DB_PATH = path.join(ROOT, 'data', 'app.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

let nodeSqliteDb = null;
try {
  const mod = await import('node:sqlite');
  if (mod?.DatabaseSync) nodeSqliteDb = new mod.DatabaseSync(DB_PATH);
} catch {}

function pySqliteExec(mode, sql, params = []) {
  const script = [
    'import json, sqlite3, sys',
    'db_path, mode, sql, params_json = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]',
    'params = json.loads(params_json)',
    'conn = sqlite3.connect(db_path)',
    'conn.row_factory = sqlite3.Row',
    'cur = conn.cursor()',
    'if mode == "exec":',
    '    cur.executescript(sql)',
    '    conn.commit()',
    '    print(json.dumps({"ok": True}))',
    'elif mode == "run":',
    '    cur.execute(sql, params)',
    '    conn.commit()',
    '    print(json.dumps({"lastInsertRowid": cur.lastrowid, "changes": cur.rowcount}))',
    'else:',
    '    cur.execute(sql, params)',
    '    rows = [dict(r) for r in cur.fetchall()]',
    '    print(json.dumps(rows, ensure_ascii=False))',
    'conn.close()'
  ].join('\\n');
  const out = execFileSync('python3', ['-c', script, DB_PATH, mode, sql, JSON.stringify(params)], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  });
  return JSON.parse(out.trim() || '[]');
}

function execScript(sql) {
  if (nodeSqliteDb) return nodeSqliteDb.exec(sql);
  return pySqliteExec('exec', sql, []);
}
function runQuery(sql, params = []) {
  if (nodeSqliteDb) {
    const info = nodeSqliteDb.prepare(sql).run(...params);
    return { lastInsertRowid: Number(info.lastInsertRowid || 0), changes: Number(info.changes || 0) };
  }
  return pySqliteExec('run', sql, params);
}
function allQuery(sql, params = []) {
  if (nodeSqliteDb) return nodeSqliteDb.prepare(sql).all(...params);
  return pySqliteExec('all', sql, params);
}

export function initDatabase(seedData = {}) {
  execScript(\`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      price TEXT NOT NULL,
      summary TEXT NOT NULL,
      image TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      excerpt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );
  \`);
  for (const p of seedData.products || []) {
    runQuery(
      'INSERT OR IGNORE INTO products (slug, name, price, summary, image) VALUES (?, ?, ?, ?, ?)',
      [String(p.slug), String(p.name), String(p.price), String(p.summary), String(p.image)]
    );
  }
  for (const a of seedData.articles || []) {
    runQuery(
      'INSERT OR IGNORE INTO articles (slug, title, excerpt) VALUES (?, ?, ?)',
      [String(a.slug), String(a.title), String(a.excerpt)]
    );
  }
}

export const listProducts = () => allQuery('SELECT id, slug, name, price, summary, image FROM products ORDER BY id ASC');
export const listArticles = () => allQuery('SELECT id, slug, title, excerpt FROM articles ORDER BY id ASC');
export const listRegistrations = () => allQuery('SELECT id, full_name, phone, email, note, created_at FROM registrations ORDER BY id DESC LIMIT 100');
export function createRegistration({ fullName, phone, email = '', note = '' }) {
  const createdAt = new Date().toISOString();
  const info = runQuery(
    'INSERT INTO registrations (full_name, phone, email, note, created_at) VALUES (?, ?, ?, ?, ?)',
    [String(fullName || '').trim(), String(phone || '').trim(), String(email || '').trim(), String(note || '').trim(), createdAt]
  );
  return { id: info.lastInsertRowid, full_name: fullName, phone, email, note, created_at: createdAt };
}
`;
}

function buildServerSource() {
  return `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase, listProducts, listArticles, listRegistrations, createRegistration, DB_PATH } from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const blueprint = JSON.parse(fs.readFileSync(path.join(ROOT, 'project-blueprint.json'), 'utf8'));
initDatabase(blueprint.seedData || {});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.svg': 'image/svg+xml'
};
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function layout(title, body, activeRoute = '/') {
  const nav = [
    ['/', 'Trang chủ'], ['/san-pham', 'Sản phẩm'], ['/bai-viet', 'Bài viết'],
    ['/gioi-thieu', 'Giới thiệu'], ['/huong-dan', 'Hướng dẫn'], ['/dang-ky', 'Đăng ký']
  ].map(([href, lbl]) => \`<a href="\${href}" class="\${activeRoute === href ? 'active' : ''}">\${lbl}</a>\`).join('');
  return \`<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>\${esc(title)}</title><meta name="description" content="\${esc(blueprint.tagline || blueprint.projectName)}">
<link rel="stylesheet" href="/public/styles.css"></head><body>
<header class="site-hdr"><a class="brand" href="/">\${esc(blueprint.projectName)}</a><nav>\${nav}</nav></header>
<main class="container">\${body}</main>
<footer class="site-ftr">© \${new Date().getFullYear()} \${esc(blueprint.projectName)} • Powered by TunLink 4-Wave Factory</footer>
<script src="/public/app.js" defer></script></body></html>\`;
}

function renderPage(route) {
  const products = listProducts();
  const articles = listArticles();
  const guides = blueprint.seedData?.guides || [];
  const pCards = products.map((p) => \`<article class="card"><img src="/\${esc(p.image)}" alt="\${esc(p.name)}" loading="lazy"><h3>\${esc(p.name)}</h3><p class="price">\${esc(p.price)}</p><p>\${esc(p.summary)}</p></article>\`).join('');
  const aCards = articles.map((a) => \`<article class="card"><h3>\${esc(a.title)}</h3><p>\${esc(a.excerpt)}</p></article>\`).join('');
  if (route === '/') {
    const vidTag = fs.existsSync(path.join(ROOT, 'assets/videos/intro.mp4'))
      ? '<video class="hero-video" src="/assets/videos/intro.mp4" controls playsinline muted></video>' : '';
    return layout(\`\${blueprint.projectName} — Trang chủ\`, \`<section class="hero"><img src="/assets/images/hero.png" alt="\${esc(blueprint.projectName)}"><div class="hero-overlay"><h1>\${esc(blueprint.projectName)}</h1><p>\${esc(blueprint.tagline)}</p><a class="btn" href="/dang-ky">Đặt hàng &amp; Đăng ký ngay</a></div></section>\${vidTag}<h2>Sản phẩm nổi bật</h2><div class="grid">\${pCards}</div>\`, '/');
  }
  if (route === '/san-pham') return layout(\`Sản phẩm — \${blueprint.projectName}\`, \`<h1>Thực đơn &amp; Sản phẩm</h1><div class="grid">\${pCards}</div>\`, '/san-pham');
  if (route === '/bai-viet') return layout(\`Bài viết — \${blueprint.projectName}\`, \`<h1>Bài viết &amp; Cảm hứng</h1><div class="grid">\${aCards}</div>\`, '/bai-viet');
  if (route === '/gioi-thieu') return layout(\`Giới thiệu — \${blueprint.projectName}\`, \`<h1>Về \${esc(blueprint.projectName)}</h1><div class="split"><img class="round-img" src="/assets/images/about.png" alt="Giới thiệu"><div><p>\${esc(blueprint.tagline)}</p><p>Mọi nguyên liệu đều được chọn lọc kỹ càng và xử lý theo quy trình sạch chuẩn.</p></div></div>\`, '/gioi-thieu');
  if (route === '/huong-dan') return layout(\`Hướng dẫn — \${blueprint.projectName}\`, \`<h1>Hướng dẫn sử dụng</h1><ol class="guide-list">\${guides.map((g) => \`<li>\${esc(g)}</li>\`).join('')}</ol>\`, '/huong-dan');
  if (route === '/dang-ky') return layout(\`Đăng ký — \${blueprint.projectName}\`, \`<h1>Đăng ký &amp; Đặt hàng</h1><form id="reg-form" class="reg-form"><input name="fullName" required placeholder="Họ và tên"><input name="phone" required placeholder="Số điện thoại"><input name="email" type="email" placeholder="Email (tùy chọn)"><textarea name="note" rows="3" placeholder="Ghi chú đơn hàng..."></textarea><button class="btn" type="submit">Gửi đăng ký</button><p id="reg-msg"></p></form>\`, '/dang-ky');
  return null;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, slug: blueprint.slug, dbPath: DB_PATH }));
  }
  if (req.method === 'GET' && p === '/api/products') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, products: listProducts() }));
  }
  if (req.method === 'GET' && p === '/api/articles') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, articles: listArticles() }));
  }
  if (req.method === 'GET' && p === '/api/registrations') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, registrations: listRegistrations() }));
  }
  if (req.method === 'POST' && p === '/api/register') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 100000) req.destroy(); });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}');
        if (!body.fullName || !body.phone) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Thiếu họ tên hoặc số điện thoại.' }));
        }
        const record = createRegistration(body);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, record }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }
  if (p.startsWith('/public/') || p.startsWith('/assets/')) {
    const abs = path.resolve(ROOT, '.' + decodeURIComponent(p));
    if (abs.startsWith(ROOT + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream' });
      return fs.createReadStream(abs).pipe(res);
    }
    res.writeHead(404); return res.end('Not found');
  }
  const html = renderPage(p);
  if (html) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html); }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
});

const port = Number(process.env.PORT || 0);
server.listen(port, '127.0.0.1', () => {
  const addr = server.address();
  console.log(\`READY_PORT:\${addr.port}\`);
});
`;
}

const STYLES_CSS = `*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;line-height:1.6}
.site-hdr{display:flex;justify-content:space-between;align-items:center;padding:14px 24px;background:#020617;border-bottom:1px solid #1e293b;flex-wrap:wrap;gap:12px}
.brand{font-weight:800;font-size:1.15rem;color:#fbbf24;text-decoration:none}nav{display:flex;gap:14px;flex-wrap:wrap}
nav a{color:#cbd5e1;text-decoration:none;font-size:.92rem}nav a.active,nav a:hover{color:#fbbf24}
.container{max-width:1120px;margin:0 auto;padding:24px}.hero{position:relative;border-radius:16px;overflow:hidden;margin-bottom:28px;border:1px solid #334155}
.hero img{width:100%;max-height:460px;object-fit:cover;display:block}.hero-overlay{position:absolute;inset:auto 0 0 0;padding:28px;background:linear-gradient(transparent,rgba(2,6,23,.92))}
.hero-video{width:100%;border-radius:14px;margin-bottom:24px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:18px}
.card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:14px}.card img{width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:10px}
.price{color:#fbbf24;font-weight:700}.btn{display:inline-block;background:#f59e0b;color:#020617;font-weight:700;padding:10px 18px;border-radius:10px;border:0;text-decoration:none;cursor:pointer}
.split{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px;align-items:center}.round-img{width:100%;border-radius:14px}
.reg-form{display:grid;gap:12px;max-width:480px}.reg-form input,.reg-form textarea{padding:11px;border-radius:10px;border:1px solid #334155;background:#020617;color:#f8fafc}
.site-ftr{text-align:center;padding:20px;color:#64748b;border-top:1px solid #1e293b;margin-top:40px}`;

const APP_JS = `document.getElementById('reg-form')?.addEventListener('submit',async(e)=>{
  e.preventDefault();const fd=new FormData(e.target);const payload=Object.fromEntries(fd.entries());
  const msg=document.getElementById('reg-msg');
  const r=await fetch('/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const d=await r.json().catch(()=>({}));
  if(msg) msg.textContent=r.ok?'Đăng ký thành công! Chúng tôi sẽ liên hệ sớm.':(d.error||'Lỗi gửi đăng ký');
  if(r.ok) e.target.reset();
});`;

export function scaffoldGoldenWebsiteProject({ projectDir, blueprint }) {
  const dirs = ['assets/images', 'assets/videos', 'src', 'data', 'public'];
  for (const d of dirs) fs.mkdirSync(path.join(projectDir, d), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'project-blueprint.json'), JSON.stringify(blueprint, null, 2), 'utf8');
  fs.writeFileSync(path.join(projectDir, '.tunlink-project.json'), JSON.stringify({
    name: blueprint.projectName,
    slug: blueprint.slug,
    summary: blueprint.tagline,
    keywords: blueprint.projectName.toLowerCase().split(/\s+/).filter((w) => w.length >= 2),
    type: 'website',
    ownerProfileId: blueprint.ownerProfileId || 'default',
    updatedAt: new Date().toISOString()
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({
    name: blueprint.slug,
    version: '1.0.0',
    type: 'module',
    scripts: { start: 'node src/server.mjs' }
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'src', 'db.mjs'), buildDbModuleSource(), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'src', 'server.mjs'), buildServerSource(), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'public', 'styles.css'), STYLES_CSS, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'public', 'app.js'), APP_JS, 'utf8');
  return { ok: true, projectDir };
}
