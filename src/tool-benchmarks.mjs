import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './config.mjs';
import { buildToolProcessEnv, getToolsRuntimeDir } from './tool-installer.mjs';

const execFileAsync = promisify(execFile);

export const TOOL_CATEGORIES = Object.freeze([
  { id: 'all', label: 'Tất cả', icon: '🧰' },
  { id: '3d', label: '3D & CAD', icon: '🧊' },
  { id: 'docs', label: 'Docs & Slides', icon: '📄' },
  { id: 'diagram', label: 'Diagrams', icon: '📊' },
  { id: 'graphics', label: 'Vector & Ảnh', icon: '🎨' },
  { id: 'data', label: 'Data & SQL', icon: '🗄️' },
  { id: 'video', label: 'Video', icon: '🎬' },
  { id: 'audio', label: 'Audio', icon: '🎙️' },
  { id: 'automation', label: 'Automation', icon: '🤖' }
]);

export function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

export function assertCatalogValid(catalog) {
  if (!Array.isArray(catalog)) {
    throw new Error('Tool catalog must be an array');
  }
  const cats = new Set(TOOL_CATEGORIES.map((c) => c.id).filter((id) => id !== 'all'));
  const seen = new Set();
  for (const t of catalog) {
    const { id, category, approxMb, manifestId, installKind } = t ?? {};
    if (typeof id !== 'string' || !id.trim()) throw new Error(`bad id: ${id}`);
    if (seen.has(id)) throw new Error(`duplicate id: ${id}`);
    seen.add(id);
    if (!cats.has(category)) throw new Error(`${id}: unknown category ${category}`);
    if (!Number.isFinite(approxMb) || approxMb < 0) throw new Error(`${id}: bad approxMb`);
    if (!manifestId && installKind !== 'external') {
      throw new Error(`${id}: needs manifestId or installKind "external"`);
    }
  }
  return deepFreeze(catalog);
}

export const LIGHTWEIGHT_ALTERNATIVE_CATALOG = assertCatalogValid([
  {
    id: 'sculta',
    name: 'Sculta 3D',
    icon: '🪨',
    category: '3d',
    replaces: 'Blender 3D (code/parametric)',
    repo: 'wrong-nebula/sculta',
    officialUrl: 'https://github.com/wrong-nebula/sculta',
    approxMb: 3,
    mcpNative: true,
    cliFriendly: true,
    products: ['game', 'video', 'bridge'],
    installKind: 'manifest',
    manifestId: 'sculta',
    description: 'Engine tạo mô hình 3D polyhedral bằng Rust (~2-3 MB), pipe DSL, render PNG/SVG không cần GPU & tích hợp sẵn MCP.',
    smokeCmd: 'sculta-3d --help',
    realSmoke: 'sculta',
    smokeArgs: ['--help']
  },
  {
    id: 'sculptgl',
    name: 'SculptGL (WebGL)',
    icon: '🗿',
    category: '3d',
    replaces: 'ZBrush / Blender Sculpt',
    repo: 'stephomi/sculptgl',
    officialUrl: 'https://github.com/stephomi/sculptgl',
    approxMb: 2,
    mcpNative: false,
    cliFriendly: false,
    products: ['game'],
    installKind: 'external',
    description: 'Ứng dụng điêu khắc 3D WebGL mã nguồn mở chạy thẳng trên trình duyệt (0 MB cài đặt).'
  },
  {
    id: 'typst',
    name: 'Typst',
    icon: '📄',
    category: 'docs',
    replaces: 'LaTeX / Word / InDesign / Slides',
    repo: 'typst/typst',
    officialUrl: 'https://github.com/typst/typst',
    approxMb: 38,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'admin', 'bridge'],
    installKind: 'manifest',
    manifestId: 'typst',
    description: 'Biên dịch tài liệu PDF & slide báo cáo siêu tốc (mili-giây) bằng 1 binary Rust duy nhất thay LaTeX nặng hàng GB.',
    smokeCmd: 'typst compile --input test=1',
    realSmoke: 'typst'
  },
  {
    id: 'd2',
    name: 'D2 Diagrams',
    icon: '🗺️',
    category: 'diagram',
    replaces: 'Visio / Lucidchart / Draw.io',
    repo: 'terrastruct/d2',
    officialUrl: 'https://github.com/terrastruct/d2',
    approxMb: 42,
    mcpNative: false,
    cliFriendly: true,
    products: ['admin', 'video', 'game'],
    installKind: 'manifest',
    manifestId: 'd2',
    description: 'Vẽ sơ đồ kiến trúc, flowchart & ERD ra SVG/PNG đẹp mắt bằng ngôn ngữ khai báo ngắn gọn (1 binary Go).',
    smokeCmd: 'd2 --version',
    realSmoke: 'd2'
  },
  {
    id: 'mermaid-cli',
    name: 'Mermaid CLI (mmdc)',
    icon: '🧜',
    category: 'diagram',
    replaces: 'Draw.io / Flowchart GUI',
    repo: 'mermaid-js/mermaid-cli',
    officialUrl: 'https://github.com/mermaid-js/mermaid-cli',
    approxMb: 120,
    mcpNative: false,
    cliFriendly: true,
    products: ['admin', 'video'],
    installKind: 'external',
    description: 'Xuất sơ đồ Mermaid (sequence, flowchart, class, ER) sang SVG/PNG tự động qua CLI.'
  },
  {
    id: 'marp-cli',
    name: 'Marp CLI',
    icon: '📽️',
    category: 'docs',
    replaces: 'PowerPoint / Keynote',
    repo: 'marp-team/marp-cli',
    officialUrl: 'https://github.com/marp-team/marp-cli',
    approxMb: 65,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'admin'],
    installKind: 'manifest',
    manifestId: 'marp-cli',
    description: 'Biến file Markdown thành slide thuyết trình HTML/PDF/PPTX chuyên nghiệp chỉ bằng 1 lệnh CLI.',
    smokeCmd: 'marp --version'
  },
  {
    id: 'resvg',
    name: 'resvg',
    icon: '✒️',
    category: 'graphics',
    replaces: 'Inkscape (headless SVG→PNG)',
    repo: 'linebender/resvg',
    officialUrl: 'https://github.com/linebender/resvg',
    approxMb: 6,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'game'],
    installKind: 'manifest',
    manifestId: 'resvg',
    description: 'Trình render SVG sang PNG cực nhẹ bằng Rust (~6 MB), tốc độ nhanh gấp nhiều lần Inkscape.',
    smokeCmd: 'resvg --version',
    realSmoke: 'resvg'
  },
  {
    id: 'imagemagick',
    name: 'ImageMagick / libvips',
    icon: '🖼️',
    category: 'graphics',
    replaces: 'GIMP / Photoshop (batch CLI)',
    repo: 'ImageMagick/ImageMagick',
    officialUrl: 'https://github.com/ImageMagick/ImageMagick',
    approxMb: 35,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'game', 'admin'],
    installKind: 'external',
    description: 'Cắt, resize, ghép layer, chuyển đổi hàng loạt ảnh raster nhanh chóng qua dòng lệnh không cần mở GUI.'
  },
  {
    id: 'yt-dlp',
    name: 'yt-dlp',
    icon: '📥',
    category: 'video',
    replaces: 'Trình tải media GUI',
    repo: 'yt-dlp/yt-dlp',
    officialUrl: 'https://github.com/yt-dlp/yt-dlp',
    approxMb: 18,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'bridge'],
    installKind: 'manifest',
    manifestId: 'yt-dlp',
    description: 'Tải, trích xuất audio/phụ đề & metadata video từ hàng nghìn nền tảng bằng 1 binary duy nhất.',
    smokeCmd: 'yt-dlp --version'
  },
  {
    id: 'ffmpeg',
    name: 'FFmpeg & FFprobe',
    icon: '🎬',
    category: 'video',
    replaces: 'Premiere / DaVinci (pipeline CLI)',
    repo: 'yt-dlp/FFmpeg-Builds',
    officialUrl: 'https://ffmpeg.org/download.html',
    approxMb: 110,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'openmotion', 'bridge'],
    installKind: 'manifest',
    manifestId: 'ffmpeg',
    description: 'Cắt ghép video, trộn âm thanh lồng tiếng, gắn phụ đề .srt/.ass và encode GPU NVENC.',
    realSmoke: 'ffmpeg'
  },
  {
    id: 'edge-tts',
    name: 'Edge-TTS (Voice AI)',
    icon: '🎙️',
    category: 'audio',
    replaces: 'TTS Studio / Thu âm cơ bản',
    repo: 'rany2/edge-tts',
    officialUrl: 'https://github.com/rany2/edge-tts',
    approxMb: 12,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'bridge'],
    installKind: 'manifest',
    manifestId: 'edge-tts',
    description: 'Tổng hợp giọng đọc tiếng Việt/Anh tự nhiên miễn phí kèm phụ đề .srt đồng bộ.',
    smokeCmd: 'edge-tts --version'
  },
  {
    id: 'sox',
    name: 'SoX Audio',
    icon: '🎧',
    category: 'audio',
    replaces: 'Audacity (batch audio CLI)',
    repo: 'chirlu/sox',
    officialUrl: 'https://sourceforge.net/projects/sox/',
    approxMb: 4,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'audio'],
    installKind: 'external',
    description: 'Xử lý, lọc nhiễu, cắt nối và chuẩn hóa âm thanh siêu nhẹ (~4 MB) thay Audacity khi tự động hóa.'
  },
  {
    id: 'cli-anything',
    name: 'CLI-Anything Hub',
    icon: '🔌',
    category: 'automation',
    replaces: 'Click GUI thủ công (Computer-Use)',
    repo: 'HKUDS/CLI-Anything',
    officialUrl: 'https://github.com/HKUDS/CLI-Anything',
    approxMb: 15,
    mcpNative: true,
    cliFriendly: true,
    products: ['game', 'video', 'admin', 'bridge'],
    installKind: 'external',
    description: 'Khung bọc JSON CLI cho AI agent điều khiển headless Blender, GIMP, Inkscape & Audacity cực nhanh và chuẩn xác.'
  },
  {
    id: 'pandoc',
    name: 'Pandoc',
    icon: '📚',
    category: 'docs',
    replaces: 'MS Office / LibreOffice (convert)',
    repo: 'jgm/pandoc',
    officialUrl: 'https://github.com/jgm/pandoc',
    approxMb: 45,
    mcpNative: false,
    cliFriendly: true,
    products: ['admin', 'video', 'bridge'],
    installKind: 'manifest',
    manifestId: 'pandoc',
    description: 'Chuyển đổi đa năng Markdown/HTML/DOCX/EPUB/RTF/LaTeX bằng 1 binary duy nhất.',
    smokeCmd: 'pandoc --version',
    realSmoke: 'pandoc'
  },
  {
    id: 'duckdb',
    name: 'DuckDB CLI',
    icon: '🦆',
    category: 'data',
    replaces: 'Excel / Tableau (SQL analytics)',
    repo: 'duckdb/duckdb',
    officialUrl: 'https://github.com/duckdb/duckdb',
    approxMb: 32,
    mcpNative: false,
    cliFriendly: true,
    products: ['admin', 'bridge'],
    installKind: 'manifest',
    manifestId: 'duckdb',
    description: 'Engine SQL phân tích CSV/Parquet/JSON siêu tốc trong bộ nhớ bằng 1 binary gọn nhẹ.',
    smokeCmd: 'duckdb --version',
    realSmoke: 'duckdb'
  },
  {
    id: 'jq',
    name: 'jq JSON',
    icon: '🧩',
    category: 'data',
    replaces: 'GUI JSON viewer / scripts nặng',
    repo: 'jqlang/jq',
    officialUrl: 'https://github.com/jqlang/jq',
    approxMb: 2,
    mcpNative: false,
    cliFriendly: true,
    products: ['admin', 'video', 'game', 'bridge'],
    installKind: 'manifest',
    manifestId: 'jq',
    description: 'Lọc, truy xuất và biến đổi JSON tức thì (~2 MB) cho mọi pipeline tự động hóa AI.',
    smokeCmd: 'jq --version',
    realSmoke: 'jq'
  },
  {
    id: 'sharp-img',
    name: 'Sharp Image (libvips)',
    icon: '🖼️',
    category: 'graphics',
    replaces: 'GIMP / Photoshop (batch resize/convert)',
    repo: 'lovell/sharp',
    officialUrl: 'https://github.com/lovell/sharp',
    approxMb: 25,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'game', 'admin'],
    installKind: 'manifest',
    manifestId: 'sharp-img',
    description: 'CLI xử lý ảnh libvips siêu tốc (resize, convert PNG/JPG/WebP/AVIF) không cần mở GUI.',
    smokeCmd: 'sharp-img --version',
    realSmoke: 'sharp-img'
  },
  {
    id: 'oxipng',
    name: 'Oxipng',
    icon: '🗜️',
    category: 'graphics',
    replaces: 'OptiPNG / GUI PNG compressors',
    repo: 'oxipng/oxipng',
    officialUrl: 'https://github.com/oxipng/oxipng',
    approxMb: 1,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'game', 'admin'],
    installKind: 'manifest',
    manifestId: 'oxipng',
    description: 'Tối ưu ảnh PNG không suy hao (lossless) bằng Rust (~1.1 MB static musl, 0 dependency).',
    smokeCmd: 'oxipng --version',
    realSmoke: 'oxipng'
  },
  {
    id: 'svgo',
    name: 'SVGO',
    icon: '✨',
    category: 'graphics',
    replaces: 'Inkscape clean-SVG / GUI SVG optimizers',
    repo: 'svg/svgo',
    officialUrl: 'https://github.com/svg/svgo',
    approxMb: 8,
    mcpNative: false,
    cliFriendly: true,
    products: ['video', 'game', 'admin'],
    installKind: 'manifest',
    manifestId: 'svgo',
    description: 'Tối ưu vector SVG tự động (loại bỏ comment/metadata thừa), tích hợp mượt với d2 + resvg.',
    smokeCmd: 'svgo --version',
    realSmoke: 'svgo'
  }
]);

export function scoreToGrade(score = 0) {
  const n = Number(score) || 0;
  if (n >= 90) return 'S';
  if (n >= 78) return 'A';
  if (n >= 65) return 'B';
  if (n >= 50) return 'C';
  return 'D';
}

export function computeToolScore({
  installed = false,
  passRate = 0,
  latencyMs = 0,
  footprintMb = 50,
  mcpNative = false,
  cliFriendly = true,
  userRating = null
} = {}) {
  const safePassRate = Number.isFinite(Number(passRate)) ? Math.max(0, Math.min(1, Number(passRate))) : 0;
  const reliabilityPts = installed ? safePassRate * 35 : 0;

  let speedPts = 0;
  if (installed && safePassRate > 0 && latencyMs > 0) {
    if (latencyMs <= 150) speedPts = 25;
    else if (latencyMs <= 500) speedPts = 21;
    else if (latencyMs <= 1500) speedPts = 17;
    else if (latencyMs <= 4000) speedPts = 12;
    else speedPts = 7;
  } else if (installed && safePassRate > 0) {
    speedPts = 15;
  }

  const mb = Math.max(0.5, Number(footprintMb) || 50);
  let footprintPts = 6;
  if (mb <= 10) footprintPts = 20;
  else if (mb <= 50) footprintPts = 17;
  else if (mb <= 120) footprintPts = 13;
  else if (mb <= 300) footprintPts = 9;

  const autoPts = (cliFriendly ? 12 : 3) + (mcpNative ? 8 : 3);
  const baseScore = Math.max(0, Math.min(100, Math.round(reliabilityPts + speedPts + footprintPts + autoPts)));

  let finalScore = baseScore;
  const ratingNum = Number(userRating);
  if (Number.isFinite(ratingNum) && ratingNum >= 1 && ratingNum <= 5) {
    const ratingScaled = ratingNum * 20;
    finalScore = Math.max(0, Math.min(100, Math.round(baseScore * 0.75 + ratingScaled * 0.25)));
  }

  return {
    score: finalScore,
    baseScore,
    grade: scoreToGrade(finalScore),
    breakdown: {
      reliability: Math.round(reliabilityPts),
      speed: Math.round(speedPts),
      footprint: Math.round(footprintPts),
      automation: Math.round(autoPts)
    }
  };
}

function getStorePath(dataDir = DATA_DIR) {
  return path.join(path.resolve(dataDir || DATA_DIR), 'tool-benchmarks.json');
}

export function loadToolBenchmarks(dataDir = DATA_DIR) {
  const filePath = getStorePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return { updatedAt: null, tools: {} };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed.tools === 'object') {
      return { updatedAt: parsed.updatedAt || null, tools: parsed.tools };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('[tool-benchmarks] Failed to load benchmarks:', err?.message || err);
    }
  }
  return { updatedAt: null, tools: {} };
}

export function saveToolBenchmarks(state, dataDir = DATA_DIR) {
  const filePath = getStorePath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = {
    updatedAt: new Date().toISOString(),
    tools: state?.tools || {}
  };
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
  return payload;
}

export function rateTool({ toolId, rating, note = '', dataDir = DATA_DIR } = {}) {
  const cleanId = String(toolId || '').trim().toLowerCase();
  const r = Number(rating);
  if (!cleanId) throw new Error('Thiếu toolId.');
  if (!Number.isFinite(r) || r < 1 || r > 5) throw new Error('Điểm đánh giá (rating) phải từ 1 đến 5 sao.');

  const spec = LIGHTWEIGHT_ALTERNATIVE_CATALOG.find((t) => t.id === cleanId) || {
    id: cleanId,
    approxMb: 50,
    mcpNative: false,
    cliFriendly: true
  };
  const state = loadToolBenchmarks(dataDir);
  const prev = state.tools[cleanId] || {};
  const computed = computeToolScore({
    installed: Boolean(prev.installed),
    passRate: prev.passRate ?? (prev.ok ? 1 : 0),
    latencyMs: prev.latencyMs || 0,
    footprintMb: spec.approxMb,
    mcpNative: spec.mcpNative,
    cliFriendly: spec.cliFriendly,
    userRating: Math.round(r)
  });

  state.tools[cleanId] = {
    ...prev,
    id: cleanId,
    userRating: Math.round(r),
    note: String(note || prev.note || '').slice(0, 300),
    score: computed.score,
    grade: computed.grade,
    breakdown: computed.breakdown,
    ratedAt: new Date().toISOString()
  };
  saveToolBenchmarks(state, dataDir);
  return state.tools[cleanId];
}

async function runShell(cmd, env, timeout = 15000) {
  const isWin = process.platform === 'win32';
  const file = isWin ? 'powershell.exe' : (fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash');
  const args = isWin
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd]
    : ['-lc', cmd];
  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { timeout, env, maxBuffer: 512 * 1024 });
    return {
      ok: true,
      exitCode: 0,
      latencyMs: Math.max(1, Date.now() - t0),
      output: `${stdout || ''}\n${stderr || ''}`.trim().slice(0, 300)
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      latencyMs: Math.max(1, Date.now() - t0),
      output: `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`.trim().slice(0, 300)
    };
  }
}

function getSmokeCommandForTool(spec) {
  if (spec.realSmoke === 'ffmpeg') {
    return 'ffmpeg -hide_banner -f lavfi -i testsrc=duration=0.1:size=64x64:rate=10 -frames:v 1 -f null - 2>&1';
  }
  if (spec.realSmoke === 'sculta') {
    const tmpSvg = path.join(os.tmpdir(), 'tunlink-sculta-bench.svg').replace(/\\/g, '/');
    return `printf 'box(2, 1.5, 1)\\n' | sculta-3d draw --out "${tmpSvg}" && ls -s "${tmpSvg}" && rm -f "${tmpSvg}"`;
  }
  if (spec.realSmoke === 'typst') {
    const tmpDir = os.tmpdir();
    const inFile = path.join(tmpDir, 'tunlink-bench.typ').replace(/\\/g, '/');
    const outFile = path.join(tmpDir, 'tunlink-bench.pdf').replace(/\\/g, '/');
    return `printf '= TunLink OK\\nHello Typst benchmark.' > "${inFile}" && typst compile "${inFile}" "${outFile}" && ls -s "${outFile}" && rm -f "${inFile}" "${outFile}"`;
  }
  if (spec.realSmoke === 'd2') {
    const tmpDir = os.tmpdir();
    const inFile = path.join(tmpDir, 'tunlink-bench.d2').replace(/\\/g, '/');
    const outFile = path.join(tmpDir, 'tunlink-bench.svg').replace(/\\/g, '/');
    return `printf 'a -> b: OK\\n' > "${inFile}" && d2 "${inFile}" "${outFile}" && ls -s "${outFile}" && rm -f "${inFile}" "${outFile}"`;
  }
  if (spec.realSmoke === 'resvg') {
    const tmpDir = os.tmpdir();
    const inFile = path.join(tmpDir, 'tunlink-bench.svg').replace(/\\/g, '/');
    const outFile = path.join(tmpDir, 'tunlink-bench-resvg.png').replace(/\\/g, '/');
    return `printf '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#3b82f6"/></svg>' > "${inFile}" && resvg "${inFile}" "${outFile}" && ls -s "${outFile}" && rm -f "${inFile}" "${outFile}"`;
  }
  if (spec.realSmoke === 'pandoc') {
    return `printf '# TunLink OK\\n' | pandoc -f markdown -t html`;
  }
  if (spec.realSmoke === 'duckdb') {
    return `duckdb -c "SELECT 40+2 AS ans;"`;
  }
  if (spec.realSmoke === 'jq') {
    return `printf '{"ok":true,"n":42}' | jq -r '.n'`;
  }
  if (spec.realSmoke === 'sharp-img') {
    return `sharp-img smoke`;
  }
  if (spec.realSmoke === 'oxipng') {
    const tmpDir = os.tmpdir();
    const inPng = path.join(tmpDir, 'tunlink-bench-oxi.png').replace(/\\/g, '/');
    return `node -e "const fs=require('fs'),z=require('zlib');const crc=b=>{let c=~0;for(const x of b){c^=x;for(let k=0;k<8;k++)c=(c>>>1)^(0xedb88320&-(c&1));}return (~c)>>>0;};const ch=(t,d)=>{const tb=Buffer.from(t),l=Buffer.alloc(4);l.writeUInt32BE(d.length);const cb=Buffer.alloc(4);cb.writeUInt32BE(crc(Buffer.concat([tb,d])));return Buffer.concat([l,tb,d,cb]);};const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(8,0);ihdr.writeUInt32BE(8,4);ihdr[8]=8;ihdr[9]=2;const raw=Buffer.alloc(8*(1+8*3));fs.writeFileSync('${inPng}',Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),ch('IHDR',ihdr),ch('IDAT',z.deflateSync(raw)),ch('IEND',Buffer.alloc(0))]));" && oxipng -o 2 --strip safe "${inPng}" && rm -f "${inPng}" && oxipng --version`;
  }
  if (spec.realSmoke === 'svgo') {
    const tmpDir = os.tmpdir();
    const inSvg = path.join(tmpDir, 'tunlink-bench-svgo.svg').replace(/\\/g, '/');
    const outSvg = path.join(tmpDir, 'tunlink-bench-svgo-min.svg').replace(/\\/g, '/');
    return `printf '<!-- comment --><svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect x="0" y="0" width="32" height="32" fill="#3b82f6"/></svg>' > "${inSvg}" && svgo "${inSvg}" -o "${outSvg}" && test -s "${outSvg}" && rm -f "${inSvg}" "${outSvg}" && svgo --version`;
  }
  if (spec.smokeCmd) return spec.smokeCmd;
  return `${spec.id} --version`;
}

export async function runToolBenchmark(toolId, { dataDir = DATA_DIR, toolsDir = '', env = null, execOverride = null } = {}) {
  const cleanId = String(toolId || '').trim().toLowerCase();
  const spec = LIGHTWEIGHT_ALTERNATIVE_CATALOG.find((t) => t.id === cleanId);
  if (!spec) {
    throw new Error(`Không tìm thấy công cụ "${cleanId}" trong danh mục benchmark.`);
  }
  const procEnv = env || buildToolProcessEnv({ toolsDir: toolsDir || getToolsRuntimeDir() });
  const cmd = getSmokeCommandForTool(spec);
  const res = typeof execOverride === 'function'
    ? await execOverride(cmd, procEnv, spec)
    : await runShell(cmd, procEnv, 20000);

  const state = loadToolBenchmarks(dataDir);
  const prev = state.tools[cleanId] || {};
  const runs = (Number(prev.runs) || 0) + 1;
  const passes = (Number(prev.passes) || 0) + (res.ok ? 1 : 0);
  const passRate = passes / runs;

  const computed = computeToolScore({
    installed: Boolean(res.ok),
    passRate: res.ok ? Math.max(0.9, passRate) : passRate * 0.5,
    latencyMs: res.latencyMs,
    footprintMb: spec.approxMb,
    mcpNative: spec.mcpNative,
    cliFriendly: spec.cliFriendly,
    userRating: prev.userRating ?? null
  });

  const record = {
    ...prev,
    id: cleanId,
    name: spec.name,
    category: spec.category,
    replaces: spec.replaces,
    repo: spec.repo,
    installed: Boolean(res.ok),
    ok: Boolean(res.ok),
    exitCode: res.exitCode,
    latencyMs: res.latencyMs,
    version: String(res.output || '').split(/\r?\n/)[0].slice(0, 100),
    runs,
    passes,
    passRate: Number(passRate.toFixed(3)),
    score: computed.score,
    baseScore: computed.baseScore,
    grade: computed.grade,
    breakdown: computed.breakdown,
    testedAt: new Date().toISOString()
  };

  state.tools[cleanId] = record;
  saveToolBenchmarks(state, dataDir);
  return record;
}

export async function runAllInstalledBenchmarks({ dataDir = DATA_DIR, toolsDir = '', env = null, execOverride = null } = {}) {
  const procEnv = env || buildToolProcessEnv({ toolsDir: toolsDir || getToolsRuntimeDir() });
  const results = [];
  for (const spec of LIGHTWEIGHT_ALTERNATIVE_CATALOG) {
    if (!spec.smokeCmd && !spec.realSmoke && spec.installKind === 'external') {
      continue;
    }
    const rec = await runToolBenchmark(spec.id, { dataDir, toolsDir, env: procEnv, execOverride }).catch((err) => ({
      id: spec.id,
      ok: false,
      installed: false,
      score: 0,
      grade: 'D',
      error: err?.message || String(err)
    }));
    results.push(rec);
  }
  return {
    ok: true,
    testedCount: results.length,
    passedCount: results.filter((r) => r.ok).length,
    results,
    leaderboard: getBestToolByCategory(dataDir)
  };
}

export function getBestToolByCategory(dataDir = DATA_DIR) {
  const state = loadToolBenchmarks(dataDir);
  const byCat = {};
  for (const spec of LIGHTWEIGHT_ALTERNATIVE_CATALOG) {
    const rec = state.tools[spec.id];
    const score = rec ? Number(rec.score || 0) : 0;
    const entry = {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      replaces: spec.replaces,
      repo: spec.repo,
      installed: Boolean(rec?.installed),
      score,
      grade: rec?.grade || '—',
      latencyMs: rec?.latencyMs || 0,
      approxMb: spec.approxMb,
      mcpNative: spec.mcpNative,
      userRating: rec?.userRating || null,
      testedAt: rec?.testedAt || null
    };
    if (!byCat[spec.category]) byCat[spec.category] = [];
    byCat[spec.category].push(entry);
  }
  const best = {};
  for (const [cat, list] of Object.entries(byCat)) {
    list.sort((a, b) => Number(b.installed) - Number(a.installed) || b.score - a.score || a.approxMb - b.approxMb);
    best[cat] = list[0];
  }
  return { best, rankedByCategory: byCat, updatedAt: state.updatedAt };
}

export function buildToolRecommendationsPromptBlock(dataDir = DATA_DIR) {
  const { best } = getBestToolByCategory(dataDir);
  const lines = [];
  for (const [cat, item] of Object.entries(best)) {
    if (!item || !item.installed || item.score <= 0) continue;
    lines.push(`- ${cat}: \`${item.id}\` (${item.name}, thay ${item.replaces}, điểm ${item.score}/100 [${item.grade}], ${item.latencyMs}ms${item.mcpNative ? ', MCP-native' : ''})`);
  }
  if (lines.length === 0) return '';
  return [
    '[CÔNG CỤ GỌN NHẸ ĐÃ CHẤM ĐIỂM CAO NHẤT THEO TÁC VỤ]',
    'Ưu tiên gọi các CLI gọn nhẹ đã vượt benchmark dưới đây thay vì phần mềm GUI nặng:',
    ...lines
  ].join('\n');
}

export const LIGHTWEIGHT_PIPELINES = Object.freeze([
  'sculta_render',
  'sculta_to_oxipng',
  'd2_to_webp',
  'd2_to_svgo',
  'typst_pdf',
  'pandoc_html',
  'duckdb_sql'
]);

const UNSAFE_DUCKDB_SQL_RE = /\b(?:COPY\b[\s\S]*\bTO\b|ATTACH\b|DETACH\b|INSTALL\b|LOAD\b|CREATE\s+SECRET|EXPORT\s+DATABASE|IMPORT\s+DATABASE)\b/i;

function isPathInsideDir(targetPath, baseDir) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function runLightweightPipeline({
  pipeline = '',
  input = '',
  outputPath = '',
  toolsDir = '',
  timeoutMs = 15000,
  cleanup = false
} = {}) {
  const name = String(pipeline || '').trim().toLowerCase();
  if (!LIGHTWEIGHT_PIPELINES.includes(name)) {
    throw new Error(`Pipeline "${name || '(trống)'}" không hợp lệ. Hỗ trợ: ${LIGHTWEIGHT_PIPELINES.join(', ')}`);
  }
  const rawInput = String(input || '');
  if (rawInput.length > 64_000) {
    throw new Error('Input vượt quá giới hạn 64KB cho pipeline gọn nhẹ.');
  }
  if (outputPath && String(outputPath).trim()) {
    const resolvedOut = path.resolve(String(outputPath).trim());
    const allowedRoots = [os.tmpdir(), DATA_DIR];
    if (!allowedRoots.some((root) => isPathInsideDir(resolvedOut, root))) {
      throw new Error('outputPath nằm ngoài thư mục sandbox cho phép (tmp/data).');
    }
  }
  const effTimeout = Math.max(1000, Math.min(60_000, Number(timeoutMs) || 15000));
  const execOpts = (env) => ({ env, timeout: effTimeout, maxBuffer: 4 * 1024 * 1024 });
  const env = buildToolProcessEnv({ toolsDir: toolsDir || getToolsRuntimeDir() });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pipe-'));
  const t0 = Date.now();
  const safeOut = (fallbackName) => (outputPath && String(outputPath).trim()
    ? path.resolve(String(outputPath).trim())
    : path.join(workDir, fallbackName));

  try {
    if (name === 'sculta_render') {
      const dsl = rawInput.trim() || 'box(2, 1.5, 1)';
      const inFile = path.join(workDir, 'model.sculta');
      const outFile = safeOut('model.png');
      fs.writeFileSync(inFile, dsl + '\n', 'utf8');
      const { stdout, stderr } = await execFileAsync('sculta-3d', ['render', '--out', outFile, '--size', '256', inFile], execOpts(env));
      const bytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      return { ok: bytes > 0, pipeline: name, outputPath: cleanup ? '' : outFile, bytes, latencyMs: Math.max(1, Date.now() - t0), stdout: `${stdout || ''}${stderr || ''}`.trim().slice(0, 300) };
    }

    if (name === 'sculta_to_oxipng') {
      const dsl = rawInput.trim() || 'box(2, 1.5, 1)';
      const inFile = path.join(workDir, 'model.sculta');
      const outFile = safeOut('model.png');
      fs.writeFileSync(inFile, dsl + '\n', 'utf8');
      await execFileAsync('sculta-3d', ['render', '--out', outFile, '--size', '256', inFile], execOpts(env));
      const beforeBytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      await execFileAsync('oxipng', ['-o', '2', '--strip', 'safe', outFile], execOpts(env));
      const afterBytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      const savedPct = beforeBytes > 0 ? Number((((beforeBytes - afterBytes) / beforeBytes) * 100).toFixed(1)) : 0;
      return {
        ok: afterBytes > 0,
        pipeline: name,
        outputPath: cleanup ? '' : outFile,
        bytes: afterBytes,
        beforeBytes,
        afterBytes,
        savedPct,
        latencyMs: Math.max(1, Date.now() - t0),
        stages: ['sculta-3d', 'oxipng']
      };
    }

    if (name === 'd2_to_webp') {
      const src = rawInput.trim() || 'User -> TunLink -> Swarm: OK';
      const d2File = path.join(workDir, 'diagram.d2');
      const svgFile = path.join(workDir, 'diagram.svg');
      const pngFile = path.join(workDir, 'diagram.png');
      const outFile = safeOut('diagram.webp');
      fs.writeFileSync(d2File, src + '\n', 'utf8');
      await execFileAsync('d2', [d2File, svgFile], execOpts(env));
      await execFileAsync('resvg', [svgFile, pngFile], execOpts(env));
      await execFileAsync('sharp-img', ['convert', pngFile, outFile], execOpts(env));
      const bytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      return { ok: bytes > 0, pipeline: name, outputPath: cleanup ? '' : outFile, bytes, latencyMs: Math.max(1, Date.now() - t0), stages: ['d2', 'resvg', 'sharp-img'] };
    }

    if (name === 'd2_to_svgo') {
      const src = rawInput.trim() || 'User -> TunLink -> Swarm: OK';
      const d2File = path.join(workDir, 'diagram.d2');
      const svgFile = path.join(workDir, 'diagram.svg');
      const outFile = safeOut('diagram.min.svg');
      fs.writeFileSync(d2File, src + '\n', 'utf8');
      await execFileAsync('d2', [d2File, svgFile], execOpts(env));
      const beforeBytes = fs.existsSync(svgFile) ? fs.statSync(svgFile).size : 0;
      await execFileAsync('svgo', [svgFile, '-o', outFile], execOpts(env));
      const afterBytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      const savedPct = beforeBytes > 0 ? Number((((beforeBytes - afterBytes) / beforeBytes) * 100).toFixed(1)) : 0;
      return {
        ok: afterBytes > 0,
        pipeline: name,
        outputPath: cleanup ? '' : outFile,
        bytes: afterBytes,
        beforeBytes,
        afterBytes,
        savedPct,
        latencyMs: Math.max(1, Date.now() - t0),
        stages: ['d2', 'svgo']
      };
    }

    if (name === 'typst_pdf') {
      const doc = rawInput.trim() || '= TunLink Report\nGenerated by Typst lightweight pipeline.';
      const inFile = path.join(workDir, 'doc.typ');
      const outFile = safeOut('doc.pdf');
      fs.writeFileSync(inFile, doc + '\n', 'utf8');
      await execFileAsync('typst', ['compile', inFile, outFile], execOpts(env));
      const bytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
      return { ok: bytes > 0, pipeline: name, outputPath: cleanup ? '' : outFile, bytes, latencyMs: Math.max(1, Date.now() - t0) };
    }

    if (name === 'pandoc_html') {
      const md = rawInput.trim() || '# TunLink OK\nLightweight Markdown → HTML.';
      const inFile = path.join(workDir, 'doc.md');
      fs.writeFileSync(inFile, md + '\n', 'utf8');
      const { stdout } = await execFileAsync('pandoc', [inFile, '-f', 'markdown', '-t', 'html'], execOpts(env));
      return { ok: true, pipeline: name, html: String(stdout || '').trim(), bytes: Buffer.byteLength(String(stdout || ''), 'utf8'), latencyMs: Math.max(1, Date.now() - t0) };
    }

    if (name === 'duckdb_sql') {
      const sql = rawInput.trim();
      if (!sql) throw new Error('Thiếu câu lệnh SQL cho duckdb_sql.');
      if (UNSAFE_DUCKDB_SQL_RE.test(sql)) {
        throw new Error('Câu lệnh SQL bị chặn vì chứa thao tác ghi file hoặc mở rộng không an toàn.');
      }
      const { stdout } = await execFileAsync('duckdb', ['-json', '-c', sql], execOpts(env));
      return { ok: true, pipeline: name, stdout: String(stdout || '').trim(), bytes: Buffer.byteLength(String(stdout || ''), 'utf8'), latencyMs: Math.max(1, Date.now() - t0) };
    }

    throw new Error(`Unsupported pipeline: ${name}`);
  } finally {
    if (cleanup || (!outputPath && ['pandoc_html', 'duckdb_sql'].includes(name))) {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
    }
  }
}
