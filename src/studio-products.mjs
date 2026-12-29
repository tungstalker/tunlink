import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { calculateFairTaskPrice } from './ledger.mjs';
import { buildToolProcessEnv } from './tool-installer.mjs';
import { LIGHTWEIGHT_ALTERNATIVE_CATALOG, loadToolBenchmarks } from './tool-benchmarks.mjs';
import { MCP_BROWSER_TOOLS } from './mcp-browser-service.mjs';

const execFileAsync = promisify(execFile);

export const STUDIO_PRODUCTS = [
  {
    id: 'video',
    path: '/products/video',
    name: 'TunLink Video Studio',
    shortName: 'Video Studio',
    icon: '🎬',
    tagline: 'Làm Video AI • Kịch bản, Edge-TTS, FFmpeg, Remotion & Blender Render',
    accent: '#f43f5e',
    badge: 'Video • Media • Render',
    mcpTools: ['tunlink_list_nodes', 'tunlink_detect_studio_apps', 'tunlink_ai_generate', 'tunlink_companion_dispatch', 'tunlink_run_command'],
    features: [
      'Đạo diễn AI tạo kịch bản & phân cảnh JSON bằng Local AI / Swarm',
      'Điều khiển FFmpeg, Edge-TTS, Remotion & Blender VSE qua TunLink MCP',
      'Điều phối máy GPU mạnh trong Swarm qua Studio Bridge'
    ]
  },
  {
    id: 'game',
    path: '/products/game',
    name: 'TunLink Game & 3D Studio',
    shortName: 'Game & 3D',
    icon: '🎮',
    tagline: 'Làm Game & 3D • GDD, GDScript, Three.js & Blender Python (bpy)',
    accent: '#a855f7',
    badge: 'Game • 3D • Blender',
    mcpTools: ['tunlink_list_nodes', 'tunlink_detect_studio_apps', 'tunlink_ai_generate', 'tunlink_companion_dispatch', 'tunlink_run_command'],
    features: [
      'Thiết kế GDD, hệ thống combat/economy & sinh mã Godot / Three.js',
      'Chạy script Python Blender (bpy) tạo scene, ánh sáng & render Cycles',
      'Kết nối Blender / Godot / Unity trực tiếp qua TunLink Studio Bridge'
    ]
  },
  {
    id: 'admin',
    path: '/products/admin',
    name: 'TunLink Ops & Admin Studio',
    shortName: 'Quản trị & Ops',
    icon: '🛡️',
    tagline: 'Quản trị Hệ thống & Đa Máy • Giám sát Swarm, Chẩn đoán AI & Lệnh an toàn',
    accent: '#06b6d4',
    badge: 'Ops • Monitor • Sysadmin',
    mcpTools: ['tunlink_list_nodes', 'tunlink_ai_generate', 'tunlink_run_command', 'tunlink_list_files', 'tunlink_list_companions'],
    features: [
      'Theo dõi sức khỏe GPU/VRAM/RAM/OS toàn cụm Swarm theo thời gian thực',
      'AI Sysadmin phân tích log lỗi, đề xuất hướng xử lý & runbook chuẩn',
      'Thực thi lệnh kiểm tra an toàn (chặn lệnh phá hủy) trên từng máy'
    ]
  },
  {
    id: 'bridge',
    path: '/products/bridge',
    name: 'TunLink Studio Bridge & MCP',
    shortName: 'Studio Bridge',
    icon: '🌉',
    tagline: 'Phần mềm vệ tinh riêng • Kết nối Blender, FFmpeg, Godot, Unity, OBS vào MCP',
    accent: '#f59e0b',
    badge: 'Companion App • MCP JSON-RPC 2.0',
    mcpTools: ['tunlink_list_companions', 'tunlink_detect_studio_apps', 'tunlink_companion_dispatch'],
    features: [
      'Tải & chạy TunLink Studio Bridge độc lập trên máy render Windows/Linux/macOS',
      'Nhận job hàng đợi MCP để điều khiển Blender, FFmpeg, Edge-TTS, Godot, OBS',
      'Cấp sẵn cấu hình JSON-RPC 2.0 MCP (/v1/mcp) cho mọi app ngoài'
    ]
  },
  {
    id: 'design',
    path: '/products/design',
    name: 'TunLink Design Studio',
    shortName: 'Thiết kế Ảnh',
    icon: '🎨',
    tagline: 'Thiết kế Banner, Namecard, Poster & Logo Vector SVG/PNG tự động bằng AI',
    accent: '#10b981',
    badge: 'Banner • Namecard • Vector',
    mcpTools: ['tunlink_list_nodes', 'tunlink_detect_studio_apps', 'tunlink_ai_generate', 'tunlink_run_command'],
    features: [
      'Easy Mode: chỉ cần chat — AI tự cài công cụ (svgo, resvg) và xuất file SVG/PNG sắc nét',
      'Hỗ trợ sẵn preset Banner Web (1200×630), Hero (1920×600), Namecard (1050×600), Poster, Logo',
      'Advance Mode: tinh chỉnh kích thước, prompt kỹ thuật, chọn node GPU trong Swarm'
    ]
  },
  {
    id: 'web',
    path: '/products/web',
    name: 'TunLink Website Studio',
    shortName: 'Làm Website',
    icon: '🌐',
    tagline: 'Tự code Website trọn gói • Tự bật Server, LAN IP & Tên miền miễn phí',
    accent: '#3b82f6',
    badge: 'Fullstack • Auto-Host • Free URL',
    mcpTools: ['tunlink_list_nodes', 'tunlink_ai_generate', 'tunlink_run_command', 'tunlink_list_files'],
    features: [
      'Easy Mode: mô tả ý tưởng — AI tự viết HTML/CSS/JS, mở HTTP server & lấy link công khai miễn phí',
      'Tự tạo đường dẫn truy cập LAN IP, Localhost và Cloudflare Quick Tunnel (*.trycloudflare.com)',
      'Advance Mode: quản lý từng site đang chạy, port, mã nguồn và dừng/khởi chạy lại'
    ]
  }
];

const DESTRUCTIVE_CMD_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f?\s+\/(?:\s|$|\*)/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=.*\bof=\/dev\//i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\b(?:shutdown|reboot|poweroff|halt|init\s+0|init\s+6)\b/i,
  /\bformat\s+[a-z]:/i,
  />\s*\/dev\/(?:sd|nvme|vd)[a-z0-9]*/i
];

export function isDestructiveCommand(cmd = '') {
  const clean = String(cmd || '').trim();
  if (!clean) return false;
  return DESTRUCTIVE_CMD_PATTERNS.some((re) => re.test(clean));
}

const STUDIO_APP_PROBES = [
  { id: 'ffmpeg', name: 'FFmpeg', category: 'video', bin: 'ffmpeg', args: ['-version'] },
  { id: 'edge-tts', name: 'Edge-TTS', category: 'video', bin: 'edge-tts', args: ['--version'] },
  { id: 'yt-dlp', name: 'yt-dlp', category: 'video', bin: 'yt-dlp', args: ['--version'] },
  { id: 'sharp-img', name: 'Sharp Image', category: 'video', bin: 'sharp-img', args: ['--version'] },
  { id: 'oxipng', name: 'Oxipng', category: 'video', bin: 'oxipng', args: ['--version'] },
  { id: 'svgo', name: 'SVGO', category: 'game', bin: 'svgo', args: ['--version'] },
  { id: 'sculta', name: 'Sculta 3D', category: 'game', bin: 'sculta-3d', args: ['--help'] },
  { id: 'resvg', name: 'resvg', category: 'game', bin: 'resvg', args: ['--version'] },
  { id: 'blender', name: 'Blender 3D', category: 'game', bin: 'blender', args: ['--version'] },
  { id: 'godot', name: 'Godot Engine', category: 'game', bin: 'godot', args: ['--version'] },
  { id: 'unity', name: 'Unity Editor', category: 'game', bin: 'unity-editor', args: ['-version'] },
  { id: 'obs', name: 'OBS Studio', category: 'video', bin: 'obs', args: ['--version'] },
  { id: 'typst', name: 'Typst PDF', category: 'admin', bin: 'typst', args: ['--version'] },
  { id: 'd2', name: 'D2 Diagrams', category: 'admin', bin: 'd2', args: ['--version'] },
  { id: 'duckdb', name: 'DuckDB SQL', category: 'admin', bin: 'duckdb', args: ['--version'] },
  { id: 'jq', name: 'jq JSON', category: 'admin', bin: 'jq', args: ['--version'] },
  { id: 'pandoc', name: 'Pandoc', category: 'admin', bin: 'pandoc', args: ['--version'] },
  { id: 'docker', name: 'Docker', category: 'admin', bin: 'docker', args: ['--version'] },
  { id: 'python3', name: 'Python 3', category: 'game', bin: process.platform === 'win32' ? 'python' : 'python3', args: ['--version'] },
  { id: 'node', name: 'Node.js', category: 'admin', bin: 'node', args: ['--version'] }
];

const LOCAL_APPS_CACHE_TTL_MS = 15_000;
let _localAppsCache = { at: 0, data: null };

export function invalidateLocalStudioAppsCache() {
  _localAppsCache = { at: 0, data: null };
}

export async function detectLocalStudioApps({ execFn = execFileAsync, force = false } = {}) {
  const isDefaultExec = execFn === execFileAsync;
  if (isDefaultExec && !force && _localAppsCache.data && Date.now() - _localAppsCache.at < LOCAL_APPS_CACHE_TTL_MS) {
    return _localAppsCache.data;
  }
  const env = buildToolProcessEnv();
  const results = await Promise.all(STUDIO_APP_PROBES.map(async (spec) => {
    try {
      const { stdout, stderr } = await execFn(spec.bin, spec.args, { timeout: 2200, windowsHide: true, env });
      const firstLine = `${stdout || ''}\n${stderr || ''}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
      return {
        id: spec.id,
        name: spec.name,
        category: spec.category,
        binary: spec.bin,
        installed: true,
        version: firstLine.slice(0, 80)
      };
    } catch {
      return {
        id: spec.id,
        name: spec.name,
        category: spec.category,
        binary: spec.bin,
        installed: false,
        version: ''
      };
    }
  }));
  if (isDefaultExec) _localAppsCache = { at: Date.now(), data: results };
  return results;
}

export const STUDIO_TOOL_CATALOG = [
  {
    id: 'ffmpeg',
    name: 'FFmpeg & FFprobe',
    icon: '🎬',
    products: ['video', 'openmotion', 'bridge'],
    installKind: 'manifest',
    manifestId: 'ffmpeg',
    localAppId: 'ffmpeg',
    requiresGpu: false,
    officialUrl: 'https://ffmpeg.org/download.html',
    description: 'Cắt ghép video, trộn âm thanh lồng tiếng, gắn phụ đề .srt/.ass và encode NVENC.'
  },
  {
    id: 'edge-tts',
    name: 'Edge-TTS (Voice AI)',
    icon: '🎙️',
    products: ['video', 'bridge'],
    installKind: 'manifest',
    manifestId: 'edge-tts',
    localAppId: 'edge-tts',
    requiresGpu: false,
    officialUrl: 'https://github.com/rany2/edge-tts',
    description: 'Tổng hợp giọng đọc tiếng Việt/Anh tự nhiên miễn phí và xuất file phụ đề .srt.'
  },
  {
    id: 'remotion',
    name: 'Remotion CLI',
    icon: '🎞️',
    products: ['video', 'bridge'],
    installKind: 'manifest',
    manifestId: 'remotion',
    localAppId: null,
    requiresGpu: false,
    officialUrl: 'https://www.remotion.dev/docs/',
    description: 'Render video motion graphics và animation lập trình bằng React/TypeScript.'
  },
  {
    id: 'playwright',
    name: 'Playwright + Chromium',
    icon: '🎭',
    products: ['video', 'admin', 'bridge'],
    installKind: 'manifest',
    manifestId: 'playwright',
    localAppId: null,
    requiresGpu: false,
    officialUrl: 'https://playwright.dev/',
    description: 'Tự động hóa trình duyệt Chromium cho workflow web và cầu nối Gemini Web Chat.'
  },
  {
    id: 'comfyui',
    name: 'ComfyUI (Docker NVIDIA GPU)',
    icon: '🎨',
    products: ['video', 'game'],
    installKind: 'manifest',
    manifestId: 'comfyui',
    localAppId: null,
    requiresGpu: true,
    officialUrl: 'https://github.com/comfyanonymous/ComfyUI',
    description: 'Render ảnh & video AI cục bộ chất lượng cao qua Docker NVIDIA GPU (port 8188).'
  },
  {
    id: 'blender',
    name: 'Blender 3D',
    icon: '🧊',
    products: ['game', 'video', 'bridge'],
    installKind: 'external',
    manifestId: null,
    localAppId: 'blender',
    requiresGpu: false,
    officialUrl: 'https://www.blender.org/download/',
    description: 'Dựng cảnh 3D, chạy script Python headless (bpy) và render Cycles/VSE.'
  },
  {
    id: 'godot',
    name: 'Godot Engine 4',
    icon: '🎮',
    products: ['game', 'bridge'],
    installKind: 'external',
    manifestId: null,
    localAppId: 'godot',
    requiresGpu: false,
    officialUrl: 'https://godotengine.org/download/',
    description: 'Game engine mã nguồn mở chạy GDScript 2.0 và export game đa nền tảng.'
  },
  {
    id: 'obs',
    name: 'OBS Studio',
    icon: '📹',
    products: ['video', 'bridge'],
    installKind: 'external',
    manifestId: null,
    localAppId: 'obs',
    requiresGpu: false,
    officialUrl: 'https://obsproject.com/download',
    description: 'Quay màn hình, livestream và điều khiển scene qua TunLink Studio Bridge.'
  },
  {
    id: 'docker',
    name: 'Docker Engine',
    icon: '🐳',
    products: ['admin', 'video'],
    installKind: 'external',
    manifestId: null,
    localAppId: 'docker',
    requiresGpu: false,
    officialUrl: 'https://docs.docker.com/get-docker/',
    description: 'Quản lý container dịch vụ, ComfyUI GPU và hạ tầng triển khai trên Swarm.'
  },
  {
    id: 'studio-bridge',
    name: 'TunLink Studio Bridge',
    icon: '🌉',
    products: ['bridge', 'video', 'game', 'admin'],
    installKind: 'download',
    manifestId: null,
    localAppId: null,
    downloadUrl: '/api/studio/bridge/download',
    requiresGpu: false,
    officialUrl: '/products/bridge',
    description: 'Phần mềm vệ tinh Node.js chạy trên máy có Blender/FFmpeg/Godot để nhận job MCP.'
  },
  {
    id: 'openmotion',
    name: 'OpenMotion by Nexu.io',
    icon: '✨',
    products: ['openmotion', 'video'],
    installKind: 'module',
    manifestId: null,
    localAppId: null,
    moduleId: 'openmotion',
    requiresGpu: false,
    officialUrl: 'https://github.com/nexu-io/openmotion/releases',
    description: 'Studio video AI mã nguồn mở cài theo nhu cầu (Full Local Studio hoặc Agent Skill).'
  },
  {
    id: 'skydive',
    name: 'SkyDive Computer-Use Engine',
    icon: '🪂',
    products: ['admin', 'bridge', 'video', 'game'],
    installKind: 'builtin',
    manifestId: null,
    localAppId: null,
    requiresGpu: false,
    officialUrl: 'https://github.com/lymvista/DeskDive',
    description: 'Tích hợp sẵn trong TunLink: cho phép Local AI xem màn hình, điều khiển chuột/bàn phím/cửa sổ real-time (hỗ trợ Dry-Run, duyệt bước & ngắt giữa chừng).'
  },
  ...LIGHTWEIGHT_ALTERNATIVE_CATALOG
    .filter((t) => !['ffmpeg', 'edge-tts'].includes(t.id))
    .map((t) => ({
      id: t.id,
      name: t.name,
      icon: t.icon,
      category: t.category,
      replaces: t.replaces,
      repo: t.repo,
      approxMb: t.approxMb,
      mcpNative: t.mcpNative,
      products: t.products,
      installKind: t.installKind,
      manifestId: t.manifestId || null,
      localAppId: null,
      requiresGpu: false,
      officialUrl: t.officialUrl,
      description: t.description
    }))
];

export function buildStudioToolsCatalog({
  localApps = [],
  toolsStatus = null,
  optionalModules = [],
  companions = [],
  benchmarks = null
} = {}) {
  const localById = new Map((Array.isArray(localApps) ? localApps : []).map((a) => [a.id, a]));
  const manifestById = new Map((Array.isArray(toolsStatus?.tools) ? toolsStatus.tools : []).map((t) => [t.id, t]));
  const modById = new Map((Array.isArray(optionalModules) ? optionalModules : []).map((m) => [m.id, m]));
  const onlineBridges = (Array.isArray(companions) ? companions : []).filter((c) => c.online);
  const benchTools = benchmarks?.tools || loadToolBenchmarks()?.tools || {};
  const altById = new Map(LIGHTWEIGHT_ALTERNATIVE_CATALOG.map((t) => [t.id, t]));

  return STUDIO_TOOL_CATALOG.map((spec) => {
    const manifestEntry = spec.manifestId ? manifestById.get(spec.manifestId) : null;
    const localEntry = spec.localAppId ? localById.get(spec.localAppId) : null;
    const modEntry = spec.moduleId ? modById.get(spec.moduleId) : null;

    let installed = false;
    let version = '';
    let installing = false;
    let note = '';

    if (manifestEntry) {
      installed = Boolean(manifestEntry.installed);
      version = String(manifestEntry.version || '');
      installing = Boolean(manifestEntry.installing);
    }
    if (localEntry && localEntry.installed) {
      installed = true;
      if (!version) version = String(localEntry.version || '');
    }
    if (spec.id === 'studio-bridge') {
      installed = onlineBridges.length > 0;
      version = onlineBridges.length > 0 ? `${onlineBridges.length} bridge online` : '';
      note = onlineBridges.length > 0
        ? `Đang kết nối: ${onlineBridges.map((c) => c.name).join(', ')}`
        : 'Tải script tunlink-studio-bridge.mjs về máy render để chạy.';
    }
    if (spec.id === 'skydive') {
      installed = true;
      version = 'Built-in';
      note = 'Dùng trực tiếp tại /products/admin hoặc MCP tools tunlink_skydive_*.';
    }
    if (modEntry) {
      installed = Boolean(modEntry.localInstalled || modEntry.skillInstalled);
      version = modEntry.state === 'running'
        ? `Running :${modEntry.port}`
        : (modEntry.localInstalled ? `${modEntry.installedMb || 0} MB` : (modEntry.skillInstalled ? 'Agent Skill' : ''));
      installing = Boolean(modEntry.busy);
    }

    const altMeta = altById.get(spec.id);
    const benchRec = benchTools[spec.id] || null;
    if (benchRec && benchRec.installed && !installed) {
      installed = true;
      if (!version && benchRec.version) version = String(benchRec.version);
    }

    return {
      ...spec,
      category: spec.category || altMeta?.category || (spec.products?.[0] === 'video' ? 'video' : (spec.products?.[0] === 'game' ? '3d' : 'automation')),
      replaces: spec.replaces || altMeta?.replaces || '',
      repo: spec.repo || altMeta?.repo || '',
      approxMb: spec.approxMb || altMeta?.approxMb || null,
      mcpNative: Boolean(spec.mcpNative || altMeta?.mcpNative),
      installed,
      version,
      installing,
      note,
      benchmark: benchRec ? {
        score: benchRec.score,
        grade: benchRec.grade,
        latencyMs: benchRec.latencyMs,
        ok: Boolean(benchRec.ok),
        userRating: benchRec.userRating || null,
        testedAt: benchRec.testedAt || null
      } : null,
      canBenchmark: Boolean(altMeta?.smokeCmd || altMeta?.realSmoke),
      canOneClickInstall: spec.installKind === 'manifest' || spec.installKind === 'module' || spec.installKind === 'download'
    };
  });
}

export class StudioCompanionManager {
  constructor({ maxJobs = 120 } = {}) {
    this.companions = new Map();
    this.jobs = [];
    this.maxJobs = Math.max(20, Number(maxJobs) || 120);
  }

  registerCompanion({
    id = '',
    name = '',
    hostname = '',
    platform = '',
    arch = '',
    gpu = '',
    apps = [],
    version = '1.0.0',
    localPort = 48890
  } = {}) {
    const cleanId = String(id || '').trim() || `bridge-${crypto.randomBytes(4).toString('hex')}`;
    const prev = this.companions.get(cleanId);
    const nowMs = Date.now();
    const record = {
      id: cleanId,
      name: String(name || prev?.name || hostname || cleanId).trim().slice(0, 80),
      hostname: String(hostname || prev?.hostname || os.hostname()).trim().slice(0, 80),
      platform: String(platform || prev?.platform || process.platform).trim().slice(0, 32),
      arch: String(arch || prev?.arch || process.arch).trim().slice(0, 24),
      gpu: String(gpu ?? prev?.gpu ?? '').trim().slice(0, 120),
      apps: Array.isArray(apps) ? apps.slice(0, 24) : (prev?.apps || []),
      version: String(version || prev?.version || '1.0.0').trim().slice(0, 32),
      localPort: Number(localPort) || prev?.localPort || 48890,
      registeredAt: prev?.registeredAt || new Date(nowMs).toISOString(),
      lastSeenMs: nowMs,
      lastSeenAt: new Date(nowMs).toISOString()
    };
    this.companions.set(cleanId, record);
    return { ...record, online: true };
  }

  heartbeatCompanion(id, patch = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('Thiếu companion id.');
    const existing = this.companions.get(cleanId);
    if (!existing) {
      return this.registerCompanion({ id: cleanId, ...patch });
    }
    const nowMs = Date.now();
    if (patch.name !== undefined) existing.name = String(patch.name || existing.name).trim().slice(0, 80);
    if (patch.gpu !== undefined) existing.gpu = String(patch.gpu || '').trim().slice(0, 120);
    if (Array.isArray(patch.apps)) existing.apps = patch.apps.slice(0, 24);
    if (patch.version !== undefined) existing.version = String(patch.version || existing.version).trim().slice(0, 32);
    existing.lastSeenMs = nowMs;
    existing.lastSeenAt = new Date(nowMs).toISOString();
    return { ...existing, online: true };
  }

  listCompanions({ nowMs = Date.now() } = {}) {
    const out = [];
    for (const rec of this.companions.values()) {
      const ageMs = Math.max(0, nowMs - (rec.lastSeenMs || 0));
      out.push({
        ...rec,
        online: ageMs < 60_000,
        lastSeenSecAgo: Math.round(ageMs / 1000)
      });
    }
    out.sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeenMs || 0) - (a.lastSeenMs || 0));
    return out;
  }

  enqueueJob({ companionId = '', product = 'bridge', app = 'ops', action = 'check', args = {} } = {}) {
    const targetId = String(companionId || '').trim()
      || this.listCompanions().find((c) => c.online)?.id
      || '';
    if (!targetId) {
      throw new Error('Chưa có TunLink Studio Bridge nào đang kết nối online.');
    }
    const now = new Date().toISOString();
    const job = {
      id: `stjob-${crypto.randomBytes(5).toString('hex')}`,
      companionId: targetId,
      product: String(product || 'bridge').trim().slice(0, 32),
      app: String(app || 'ops').trim().slice(0, 32),
      action: String(action || 'check').trim().slice(0, 64),
      args: args && typeof args === 'object' ? args : {},
      status: 'queued',
      createdAt: now,
      claimedAt: null,
      finishedAt: null,
      ok: null,
      stdout: '',
      stderr: '',
      output: null,
      error: ''
    };
    this.jobs.unshift(job);
    if (this.jobs.length > this.maxJobs) {
      this.jobs.length = this.maxJobs;
    }
    return { ...job };
  }

  claimPendingJobs(companionId) {
    const cleanId = String(companionId || '').trim();
    if (!cleanId) return [];
    if (this.companions.has(cleanId)) {
      this.heartbeatCompanion(cleanId);
    }
    const now = new Date().toISOString();
    const claimed = [];
    for (let i = this.jobs.length - 1; i >= 0; i -= 1) {
      const j = this.jobs[i];
      if (j.companionId === cleanId && j.status === 'queued') {
        j.status = 'running';
        j.claimedAt = now;
        claimed.push({ ...j });
      }
    }
    return claimed;
  }

  completeJob(companionId, jobId, { ok = true, stdout = '', stderr = '', output = null, error = '' } = {}) {
    const cleanId = String(companionId || '').trim();
    const cleanJobId = String(jobId || '').trim();
    const job = this.jobs.find((j) => j.id === cleanJobId && (!cleanId || j.companionId === cleanId));
    if (!job) throw new Error(`Không tìm thấy Studio Bridge job "${cleanJobId}".`);
    job.status = ok ? 'done' : 'error';
    job.ok = Boolean(ok);
    job.stdout = String(stdout || '').slice(0, 32 * 1024);
    job.stderr = String(stderr || '').slice(0, 16 * 1024);
    job.output = output ?? null;
    job.error = String(error || '').slice(0, 2000);
    job.finishedAt = new Date().toISOString();
    return { ...job };
  }

  getJob(jobId) {
    const j = this.jobs.find((x) => x.id === String(jobId || '').trim());
    return j ? { ...j } : null;
  }

  listJobs({ product = '', limit = 30 } = {}) {
    const cleanProd = String(product || '').trim();
    const cap = Math.max(1, Math.min(100, Number(limit) || 30));
    const filtered = cleanProd ? this.jobs.filter((j) => j.product === cleanProd) : this.jobs;
    return filtered.slice(0, cap).map((j) => ({ ...j }));
  }
}

export const TUNLINK_MCP_TOOLS = [
  {
    name: 'tunlink_list_nodes',
    description: 'Liệt kê các máy trong TunLink Swarm cùng trạng thái online, GPU/VRAM, RAM và động cơ Local AI đang bật.',
    inputSchema: {
      type: 'object',
      properties: {
        onlineOnly: { type: 'boolean', description: 'Chỉ trả về máy đang online.' }
      }
    }
  },
  {
    name: 'tunlink_detect_studio_apps',
    description: 'Kiểm tra các phần mềm làm Video / Game / 3D / Ops đang cài đặt (FFmpeg, Blender, Edge-TTS, Godot, Unity, Docker...) và trạng thái Studio Bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'ID máy cần kiểm tra (bỏ trống = máy hiện tại).' }
      }
    }
  },
  {
    name: 'tunlink_ai_generate',
    description: 'Gọi AI của TunLink (Local AI Ollama/Strata/Basalt/Magnitude hoặc Swarm/External API) theo systemPrompt riêng của từng sản phẩm.',
    inputSchema: {
      type: 'object',
      properties: {
        product: { type: 'string', enum: ['video', 'game', 'admin', 'bridge'] },
        systemPrompt: { type: 'string', description: 'Vai trò & quy chuẩn của sản phẩm.' },
        prompt: { type: 'string', description: 'Yêu cầu chi tiết cần AI xử lý.' },
        nodeId: { type: 'string', description: 'Node AI ưu tiên (tùy chọn).' },
        model: { type: 'string', description: 'Tên model cụ thể (tùy chọn).' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'tunlink_run_command',
    description: 'Thực thi lệnh shell an toàn (không phá hủy) trên một máy trong Swarm để kiểm tra hoặc chạy tác vụ render/ops.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'ID máy đích (bỏ trống = máy hiện tại).' },
        command: { type: 'string', description: 'Lệnh shell cần chạy.' },
        cwd: { type: 'string', description: 'Thư mục làm việc (tùy chọn).' }
      },
      required: ['command']
    }
  },
  {
    name: 'tunlink_list_companions',
    description: 'Xem danh sách TunLink Studio Bridge (phần mềm vệ tinh điều khiển Blender/FFmpeg/Godot/Unity/OBS) và các job gần nhất.',
    inputSchema: {
      type: 'object',
      properties: {
        product: { type: 'string', description: 'Lọc job theo product (video/game/admin/bridge).' }
      }
    }
  },
  {
    name: 'tunlink_companion_dispatch',
    description: 'Gửi lệnh điều khiển ứng dụng sáng tạo/quản trị (blender, ffmpeg, edge-tts, godot, ops) tới Studio Bridge đang kết nối hoặc thực thi trực tiếp trên máy cục bộ.',
    inputSchema: {
      type: 'object',
      properties: {
        companionId: { type: 'string', description: 'ID Studio Bridge (tùy chọn — bỏ trống tự chọn Bridge online hoặc chạy fallback cục bộ).' },
        product: { type: 'string', enum: ['video', 'game', 'admin', 'bridge'] },
        app: { type: 'string', enum: ['blender', 'ffmpeg', 'edge-tts', 'godot', 'ops'] },
        action: { type: 'string', description: 'Hành động (vd: version, run_python, render_frame, speak, run, check).' },
        args: { type: 'object', description: 'Tham số hành động (script, command, text, voice, outputPath...).' }
      },
      required: ['app', 'action']
    }
  },
  {
    name: 'tunlink_list_files',
    description: 'Liệt kê file/thư mục trên máy trong Swarm để sản phẩm Video/Game/Ops chọn asset hoặc kiểm tra output.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'ID máy đích.' },
        dirPath: { type: 'string', description: 'Đường dẫn thư mục cần xem.' }
      }
    }
  },
  {
    name: 'tunlink_system_power',
    description: 'Inspect or configure host keep-awake inhibitor and screen-off timeout without blocking display blanking.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'update', 'screen_off'] },
        keepAwake: { type: 'boolean' },
        screenOffSeconds: { type: 'number' }
      }
    }
  },
  {
    name: 'tunlink_node_capabilities',
    description: 'Return live AI node capability discovery manifest (hardware, VRAM, loaded models, economics, reliability, power).',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'tunlink_ledger_quote',
    description: 'Quote fair outcome-to-cost Swarm Token pricing and physical kWh floor for a task.',
    inputSchema: {
      type: 'object',
      properties: {
        deliverableType: { type: 'string' },
        complexityScore: { type: 'number' },
        hardwareTier: { type: 'string', enum: ['edge', 'consumer_gpu', 'workstation_gpu', 'datacenter'] },
        estimatedDurationSec: { type: 'number' }
      }
    }
  },
  {
    name: 'tunlink_studio_list_workflows',
    description: 'Liệt kê các mẫu Workflow 1-Prompt và các Automation đã lưu cho từng TunLink Studio.',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: 'Lọc theo studio (video, game, admin, bridge, openmotion).' }
      }
    }
  },
  {
    name: 'tunlink_studio_run_workflow',
    description: 'Chạy tự động một Workflow Studio chỉ từ 1 prompt đầu vào và xuất kết quả ra thư mục Dự án / NAS.',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'string', enum: ['video', 'game', 'admin', 'bridge', 'openmotion'] },
        projectId: { type: 'string', description: 'ID dự án đích.' },
        prompt: { type: 'string', description: 'Yêu cầu 1-prompt của người dùng.' },
        templateId: { type: 'string', description: 'ID mẫu workflow tùy chọn.' },
        nodeId: { type: 'string', description: 'Node AI ưu tiên.' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'tunlink_skydive_start',
    description: 'Khởi chạy phiên SkyDive để Local AI quan sát màn hình và điều khiển máy tính real-time (mặc định bật Dry-Run an toàn).',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Mục tiêu thao tác máy tính cần thực hiện.' },
        nodeId: { type: 'string', description: 'Node Local AI lập kế hoạch.' },
        model: { type: 'string', description: 'Model AI cụ thể.' },
        maxSteps: { type: 'number', description: 'Số bước tối đa (mặc định 8).' },
        dryRun: { type: 'boolean', description: 'Chỉ mô phỏng bước không gửi chuột/phím (mặc định true).' },
        requireApproval: { type: 'boolean', description: 'Chờ người dùng duyệt trước mỗi thao tác thật.' }
      },
      required: ['goal']
    }
  },
  {
    name: 'tunlink_skydive_status',
    description: 'Xem trạng thái và các bước thực thi gần nhất của SkyDive Computer-Use Engine.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'ID phiên SkyDive (tùy chọn).' }
      }
    }
  },
  {
    name: 'tunlink_skydive_interrupt',
    description: 'Gửi chỉ dẫn đổi hướng giữa chừng cho phiên SkyDive đang chạy.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        instruction: { type: 'string' }
      },
      required: ['sessionId', 'instruction']
    }
  },
  {
    name: 'tunlink_skydive_stop',
    description: 'Dừng một phiên SkyDive hoặc dừng khẩn cấp toàn bộ phiên SkyDive.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Bỏ trống để dừng khẩn cấp toàn bộ.' }
      }
    }
  },
  {
    name: 'tunlink_notify_antigravity',
    description: 'Gửi báo cáo hoàn thành, lỗi hoặc bàn giao công việc từ Local AI / Studio Workflow về cuộc hội thoại Antigravity để tiếp tục.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Tiêu đề ngắn gọn.' },
        message: { type: 'string', description: 'Nội dung kết quả hoặc vướng mắc cần Antigravity tiếp tục xử lý.' },
        conversationId: { type: 'string', description: 'ID cuộc hội thoại Antigravity đích (bỏ trống = phiên đã đăng ký).' },
        metadata: { type: 'object', description: 'Thông tin đính kèm tùy chọn.' }
      },
      required: ['message']
    }
  },
  {
    name: 'tunlink_evolve_run_workflow',
    description: 'Chạy workflow tự tiến hóa TunLink dùng VM Sandbox & NAS Swarm (vm-sandbox-evolve | nas-knowledge-sync | local-first-escalate-evolve).',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', enum: ['vm-sandbox-evolve', 'nas-knowledge-sync', 'local-first-escalate-evolve'] },
        goal: { type: 'string', description: 'Mục tiêu cải tiến hoặc ghi chú.' },
        vmName: { type: 'string', description: 'Tên máy ảo sandbox (tùy chọn).' },
        command: { type: 'string', description: 'Lệnh kiểm tra an toàn (tùy chọn).' }
      }
    }
  },
  {
    name: 'tunlink_economy_health',
    description: 'Kiểm tra sức khỏe tổng hợp hệ thống Kinh tế phi lưu ký TunLink (x402 Gateway, Marketplace P2P, Settlement Bridge & ledger anchor). Chỉ đọc, không chứa private key.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'tunlink_economy_quote',
    description: 'Tạo báo giá TLA ↔ USDC kèm challenge chuẩn x402 (HTTP 402, testnet, phi lưu ký) cho một tác vụ AI Compute.',
    inputSchema: {
      type: 'object',
      properties: {
        deliverableType: { type: 'string', enum: ['classification', 'extraction', 'verification', 'summarization', 'synthesis', 'code', 'reasoning'] },
        hardwareTier: { type: 'string', enum: ['edge', 'consumer_gpu', 'workstation_gpu', 'datacenter'] },
        complexityScore: { type: 'number', minimum: 0, maximum: 100 },
        estimatedDurationSec: { type: 'number', minimum: 0.2 },
        rail: { type: 'string', enum: ['base-sepolia', 'solana-devnet', 'internal-pouw'] },
        resource: { type: 'string', description: 'Đường dẫn API cần báo giá (mặc định /v1/chat/completions).' }
      }
    }
  },
  {
    name: 'tunlink_marketplace_list',
    description: 'Liệt kê các lệnh niêm yết trên Chợ P2P Compute & Token (phi lưu ký, testnet). Hỗ trợ lọc theo category, side, status, rail.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['compute', 'token'] },
        side: { type: 'string', enum: ['sell', 'buy'] },
        status: { type: 'string', enum: ['open', 'escrowed', 'filled', 'cancelled'] },
        rail: { type: 'string', enum: ['base-sepolia', 'solana-devnet', 'internal-pouw'] },
        limit: { type: 'number', minimum: 1, maximum: 100 }
      }
    }
  },
  {
    name: 'tunlink_benchmark_tools',
    description: 'Chạy smoke-test benchmark và chấm điểm (0-100, hạng S/A/B/C/D) cho 1 hoặc toàn bộ công cụ sáng tạo gọn nhẹ (sculta, typst, d2, marp-cli, ffmpeg, edge-tts, yt-dlp).',
    inputSchema: {
      type: 'object',
      properties: {
        toolId: { type: 'string', description: 'ID công cụ cần benchmark (bỏ trống = test toàn bộ).' }
      }
    }
  },
  {
    name: 'tunlink_recommend_tool',
    description: 'Trả về bảng xếp hạng công cụ gọn nhẹ tốt nhất theo từng danh mục (3D, docs, diagram, graphics, video, audio, automation) kèm điểm benchmark.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Lọc theo danh mục (tùy chọn).' }
      }
    }
  },
  {
    name: 'tunlink_run_lightweight_pipeline',
    description: 'Chạy pipeline sáng tạo/dữ liệu gọn nhẹ không cần GUI: sculta_render, sculta_to_oxipng, d2_to_webp, d2_to_svgo, typst_pdf, pandoc_html, duckdb_sql.',
    inputSchema: {
      type: 'object',
      properties: {
        pipeline: { type: 'string', enum: ['sculta_render', 'sculta_to_oxipng', 'd2_to_webp', 'd2_to_svgo', 'typst_pdf', 'pandoc_html', 'duckdb_sql'] },
        input: { type: 'string' },
        cleanup: { type: 'boolean' }
      },
      required: ['pipeline']
    }
  },
  {
    name: 'vm_list',
    description: 'Liệt kê các Máy ảo & AI Sandbox trên toàn cụm TunLink Swarm (chỉ dùng cho AI khi allowAiUse = true nếu thao tác tiếp).',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'Lọc theo node chủ (tùy chọn).' },
        runningOnly: { type: 'boolean', description: 'Chỉ trả về VM đang chạy.' },
        aiOnly: { type: 'boolean', description: 'Chỉ trả về VM cho phép AI sử dụng.' }
      }
    }
  },
  {
    name: 'vm_create',
    description: 'Tạo Máy ảo / AI Sandbox mới (Ubuntu, Debian, Alpine, dockurr/macos 15/26, dockurr/windows 11, hoặc từ Golden Image). Hỗ trợ dryRun.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        name: { type: 'string' },
        engine: { type: 'string' },
        template: { type: 'string' },
        cpus: { type: 'number' },
        ramGb: { type: 'number' },
        diskGb: { type: 'number' },
        goldenImageId: { type: 'string' },
        dryRun: { type: 'boolean' },
        allowAiUse: { type: 'boolean' }
      },
      required: ['name']
    }
  },
  {
    name: 'vm_clone',
    description: 'Clone một Máy ảo / AI Sandbox hiện có (hoặc từ Golden Image) sang VM mới với port động không trùng.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        sourceName: { type: 'string' },
        sourceEngine: { type: 'string' },
        newName: { type: 'string' }
      },
      required: ['sourceName', 'newName']
    }
  },
  {
    name: 'vm_start',
    description: 'Bật một Máy ảo / AI Sandbox (chỉ cho phép trên VM bật cờ cho AI dùng).',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        name: { type: 'string' },
        engine: { type: 'string' }
      },
      required: ['name']
    }
  },
  {
    name: 'vm_stop',
    description: 'Tắt một Máy ảo / AI Sandbox (chỉ cho phép trên VM bật cờ cho AI dùng).',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        name: { type: 'string' },
        engine: { type: 'string' }
      },
      required: ['name']
    }
  },
  {
    name: 'vm_delete',
    description: 'Xóa một Máy ảo / AI Sandbox (có tùy chọn purgeDisk xóa ổ ảo giải phóng dung lượng).',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        name: { type: 'string' },
        engine: { type: 'string' },
        purgeDisk: { type: 'boolean' }
      },
      required: ['name']
    }
  },
  {
    name: 'vm_exec',
    description: 'Thực thi lệnh trong VM (tự chọn docker exec cho Linux container hoặc SSH/Agent cho KVM, dockurr/macos, Windows). Cưỡng chế allowAiUse = true.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        name: { type: 'string' },
        engine: { type: 'string' },
        command: { type: 'string' },
        timeoutMs: { type: 'number' }
      },
      required: ['name', 'command']
    }
  },
  ...MCP_BROWSER_TOOLS
];

function formatMcpToolResult(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2)
      }
    ],
    structuredContent: payload,
    isError: Boolean(isError)
  };
}

function summarizeNodeForMcp(n = {}) {
  const engine = n.basalt?.available
    ? 'basalt'
    : n.magnitude?.available
    ? 'magnitude'
    : n.strata?.available
    ? 'strata'
    : n.ollama?.available
    ? 'ollama'
    : 'none';
  return {
    nodeId: n.nodeId || '',
    nodeName: n.nodeName || n.nodeId || '',
    isSelf: Boolean(n.isSelf),
    online: Boolean(n.online),
    platform: n.platform || '',
    preferredLocalEngine: n.preferredLocalEngine || 'auto',
    activeEngine: engine,
    activeModel: n[engine]?.activeModel || n.activeModel || '',
    gpu: n.gpu?.name ? `${n.gpu.name} (${n.gpu.vramGb || 0} GB)` : 'CPU',
    vramGb: Number(n.gpu?.vramGb) || 0,
    ramGb: Number(n.ram?.totalGb) || 0
  };
}

export async function handleTunLinkMcpRpc({ body = {}, ctx = {} } = {}) {
  const id = body?.id ?? null;
  const method = String(body?.method || '').trim();
  const params = body?.params && typeof body.params === 'object' ? body.params : {};

  if (!method) {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid MCP request: missing method.' } };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false }
        },
        serverInfo: {
          name: 'tunlink-mcp-server',
          version: String(ctx.appVersion || '5.18.82')
        }
      }
    };
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: TUNLINK_MCP_TOOLS }
    };
  }

  if (method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: 'tunlink://studio/products',
            name: 'TunLink Studio Products',
            mimeType: 'application/json',
            description: 'Danh sách các sản phẩm chuyên biệt chạy trên nền TunLink MCP'
          },
          {
            uri: 'tunlink://cluster/nodes',
            name: 'TunLink Swarm Nodes',
            mimeType: 'application/json',
            description: 'Thông tin máy tính, GPU và động cơ AI trong mạng Swarm'
          },
          {
            uri: 'tunlink://studio/companions',
            name: 'TunLink Studio Bridge Companions',
            mimeType: 'application/json',
            description: 'Danh sách Studio Bridge đang kết nối và job gần nhất'
          }
        ]
      }
    };
  }

  if (method === 'resources/read') {
    const uri = String(params.uri || '').trim();
    if (uri === 'tunlink://studio/products') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(STUDIO_PRODUCTS, null, 2) }]
        }
      };
    }
    if (uri === 'tunlink://cluster/nodes') {
      const nodes = typeof ctx.getLinkedNodes === 'function' ? await ctx.getLinkedNodes() : [];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(nodes.map(summarizeNodeForMcp), null, 2) }]
        }
      };
    }
    if (uri === 'tunlink://studio/companions') {
      const cm = ctx.companionManager;
      const payload = {
        companions: cm ? cm.listCompanions() : [],
        recentJobs: cm ? cm.listJobs({ limit: 20 }) : []
      };
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }]
        }
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown MCP resource URI: ${uri}` } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '').trim();
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};

    try {
      if (toolName === 'tunlink_list_nodes') {
        const raw = typeof ctx.getLinkedNodes === 'function' ? await ctx.getLinkedNodes() : [];
        let nodes = raw.map(summarizeNodeForMcp);
        if (args.onlineOnly) nodes = nodes.filter((n) => n.online);
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, count: nodes.length, nodes }) };
      }

      if (toolName === 'tunlink_detect_studio_apps') {
        const apps = typeof ctx.detectStudioApps === 'function'
          ? await ctx.detectStudioApps({ nodeId: args.nodeId || '' })
          : await detectLocalStudioApps();
        const companions = ctx.companionManager ? ctx.companionManager.listCompanions() : [];
        return {
          jsonrpc: '2.0',
          id,
          result: formatMcpToolResult({
            ok: true,
            nodeId: args.nodeId || 'self',
            apps,
            companions
          })
        };
      }

      if (toolName === 'tunlink_ai_generate') {
        const prompt = String(args.prompt || '').trim();
        if (!prompt) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Thiếu prompt đầu vào.' }, true) };
        }
        if (typeof ctx.callAi !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'AI engine chưa được gắn vào MCP context.' }, true) };
        }
        const out = await ctx.callAi({
          product: args.product || 'studio',
          systemPrompt: String(args.systemPrompt || ''),
          prompt,
          nodeId: String(args.nodeId || ''),
          model: String(args.model || '')
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (toolName === 'tunlink_run_command') {
        const command = String(args.command || '').trim();
        if (!command) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Thiếu lệnh shell.' }, true) };
        }
        if (isDestructiveCommand(command)) {
          return {
            jsonrpc: '2.0',
            id,
            result: formatMcpToolResult({
              ok: false,
              blocked: true,
              error: 'Lệnh bị chặn vì có nguy cơ phá hủy hệ thống hoặc xóa dữ liệu diện rộng.'
            }, true)
          };
        }
        if (typeof ctx.runNodeCommand !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Không có terminal runner.' }, true) };
        }
        const out = await ctx.runNodeCommand({
          nodeId: String(args.nodeId || ''),
          command,
          cwd: String(args.cwd || '')
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (toolName === 'tunlink_list_companions') {
        const cm = ctx.companionManager;
        const companions = cm ? cm.listCompanions() : [];
        const jobs = cm ? cm.listJobs({ product: args.product || '', limit: 25 }) : [];
        return {
          jsonrpc: '2.0',
          id,
          result: formatMcpToolResult({ ok: true, companions, jobs })
        };
      }

      if (toolName === 'tunlink_companion_dispatch') {
        const app = String(args.app || 'ops').trim().toLowerCase();
        const action = String(args.action || 'check').trim().toLowerCase();
        const product = String(args.product || 'bridge').trim().toLowerCase();
        const actionArgs = args.args && typeof args.args === 'object' ? args.args : {};
        const cm = ctx.companionManager;
        const onlineBridge = cm
          ? (args.companionId
            ? cm.listCompanions().find((c) => c.id === args.companionId && c.online)
            : cm.listCompanions().find((c) => c.online))
          : null;

        if (onlineBridge && cm) {
          const job = cm.enqueueJob({
            companionId: onlineBridge.id,
            product,
            app,
            action,
            args: actionArgs
          });
          return {
            jsonrpc: '2.0',
            id,
            result: formatMcpToolResult({
              ok: true,
              mode: 'bridge-queued',
              companion: { id: onlineBridge.id, name: onlineBridge.name },
              job
            })
          };
        }

        if (typeof ctx.runLocalStudioAction === 'function') {
          const out = await ctx.runLocalStudioAction({ product, app, action, args: actionArgs });
          return {
            jsonrpc: '2.0',
            id,
            result: formatMcpToolResult({ mode: 'local-direct', ...out }, out?.ok === false)
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          result: formatMcpToolResult({
            ok: false,
            needsCompanion: true,
            error: 'Chưa có TunLink Studio Bridge nào online. Hãy tải & chạy tunlink-studio-bridge.mjs trên máy render.'
          }, true)
        };
      }

      if (toolName === 'tunlink_list_files') {
        if (typeof ctx.listNodeFiles !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Chưa hỗ trợ duyệt file từ MCP context.' }, true) };
        }
        const out = await ctx.listNodeFiles({
          nodeId: String(args.nodeId || ''),
          dirPath: String(args.dirPath || '')
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (toolName === 'tunlink_system_power') {
        const action = String(args.action || 'status').trim().toLowerCase();
        const pm = ctx.powerManager;
        if (!pm) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'PowerManager not attached to MCP context.' }, true) };
        }
        if (action === 'update') {
          const out = await pm.updateConfig({
            keepAwake: args.keepAwake,
            screenOffSeconds: args.screenOffSeconds
          });
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, ...out }) };
        }
        if (action === 'screen_off') {
          const out = await pm.turnScreenOffNow();
          return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
        }
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, ...pm.getStatus() }) };
      }

      if (toolName === 'tunlink_node_capabilities') {
        if (typeof ctx.getAiNodeManifest === 'function') {
          const manifest = await ctx.getAiNodeManifest();
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, manifest }) };
        }
        const raw = typeof ctx.getLinkedNodes === 'function' ? await ctx.getLinkedNodes() : [];
        return {
          jsonrpc: '2.0',
          id,
          result: formatMcpToolResult({
            ok: true,
            manifest: {
              schemaVersion: '1.0.0',
              version: String(ctx.appVersion || '5.24.99'),
              nodes: raw.map(summarizeNodeForMcp)
            }
          })
        };
      }

      if (toolName === 'tunlink_ledger_quote') {
        const quote = typeof ctx.quoteLedgerPrice === 'function'
          ? ctx.quoteLedgerPrice(args)
          : calculateFairTaskPrice(args);
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, quote }) };
      }

      if (toolName === 'tunlink_studio_list_workflows') {
        if (typeof ctx.listStudioWorkflows !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, templates: [], saved: [] }) };
        }
        const out = await ctx.listStudioWorkflows({ productId: String(args.productId || '') });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, ...out }) };
      }

      if (toolName === 'tunlink_studio_run_workflow') {
        const prompt = String(args.prompt || '').trim();
        if (!prompt) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Thiếu prompt để chạy workflow.' }, true) };
        }
        if (typeof ctx.runStudioWorkflow !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Studio workflow runner chưa được gắn vào MCP context.' }, true) };
        }
        const run = await ctx.runStudioWorkflow({
          productId: String(args.productId || 'video'),
          projectId: String(args.projectId || 'default'),
          prompt,
          templateId: String(args.templateId || ''),
          nodeId: String(args.nodeId || '')
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: run?.status !== 'error', run }, run?.status === 'error') };
      }

      if (toolName === 'tunlink_skydive_start') {
        const goal = String(args.goal || '').trim();
        if (!goal) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Thiếu goal cho SkyDive.' }, true) };
        }
        if (typeof ctx.startSkyDive !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SkyDive engine chưa được gắn vào MCP context.' }, true) };
        }
        const session = ctx.startSkyDive({
          goal,
          nodeId: String(args.nodeId || ''),
          model: String(args.model || ''),
          maxSteps: Number(args.maxSteps) || 8,
          dryRun: args.dryRun !== false,
          requireApproval: Boolean(args.requireApproval)
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, session }) };
      }

      if (toolName === 'tunlink_skydive_status') {
        const mgr = ctx.skyDiveAgent;
        if (!mgr) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SkyDive chưa sẵn sàng.' }, true) };
        }
        const session = args.sessionId ? mgr.getSession(args.sessionId) : null;
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, status: mgr.getStatus(), ...(session ? { session } : {}) }) };
      }

      if (toolName === 'tunlink_skydive_interrupt') {
        const mgr = ctx.skyDiveAgent;
        if (!mgr) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SkyDive chưa sẵn sàng.' }, true) };
        }
        const session = mgr.interruptSession(args.sessionId, args.instruction);
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: Boolean(session), session }, !session) };
      }

      if (toolName === 'tunlink_skydive_stop') {
        const mgr = ctx.skyDiveAgent;
        if (!mgr) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SkyDive chưa sẵn sàng.' }, true) };
        }
        const out = args.sessionId ? { ok: Boolean(mgr.stopSession(args.sessionId)), sessionId: args.sessionId } : mgr.emergencyStopAll();
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out) };
      }

      if (toolName === 'tunlink_notify_antigravity') {
        const msg = String(args.message || '').trim();
        if (!msg) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Thiếu message gửi về Antigravity.' }, true) };
        }
        if (typeof ctx.notifyAntigravity !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Antigravity bridge chưa được gắn vào MCP context.' }, true) };
        }
        const out = await ctx.notifyAntigravity({
          title: String(args.title || 'TunLink Local AI Report'),
          message: msg,
          conversationId: String(args.conversationId || ''),
          metadata: args.metadata && typeof args.metadata === 'object' ? args.metadata : {}
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (toolName === 'tunlink_evolve_run_workflow') {
        if (typeof ctx.runEvolveWorkflow !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SwarmEvolveWorkflowManager chưa được gắn vào MCP context.' }, true) };
        }
        const run = await ctx.runEvolveWorkflow({
          workflowId: String(args.workflowId || 'local-first-escalate-evolve'),
          goal: String(args.goal || ''),
          vmName: String(args.vmName || ''),
          command: String(args.command || '')
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: run?.status !== 'error', run }, run?.status === 'error') };
      }

      if (toolName === 'tunlink_economy_health') {
        if (typeof ctx.economyHealthFn !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Economy health check chưa được gắn vào MCP context.' }, true) };
        }
        const report = await ctx.economyHealthFn();
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(report, report?.ok === false) };
      }

      if (toolName === 'tunlink_economy_quote') {
        if (typeof ctx.economyQuoteFn !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SwarmEconomyGateway chưa được gắn vào MCP context.' }, true) };
        }
        const complexity = args.complexityScore !== undefined ? Math.max(0, Math.min(100, Number(args.complexityScore) || 50)) : 50;
        const duration = args.estimatedDurationSec !== undefined ? Math.max(0.2, Number(args.estimatedDurationSec) || 10) : 10;
        const out = await ctx.economyQuoteFn({
          deliverableType: String(args.deliverableType || 'code'),
          hardwareTier: String(args.hardwareTier || 'consumer_gpu'),
          complexityScore: complexity,
          estimatedDurationSec: duration,
          rail: String(args.rail || 'base-sepolia'),
          resource: String(args.resource || '/v1/chat/completions')
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: true, custodial: false, networkMode: 'testnet', ...out }, false) };
      }

      if (toolName === 'tunlink_marketplace_list') {
        if (typeof ctx.marketplaceListFn !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'SwarmMarketplaceManager chưa được gắn vào MCP context.' }, true) };
        }
        const limit = Math.max(1, Math.min(100, Math.floor(Number(args.limit) || 20)));
        const listings = await ctx.marketplaceListFn({
          category: String(args.category || ''),
          side: String(args.side || ''),
          status: String(args.status || ''),
          rail: String(args.rail || ''),
          limit
        });
        return {
          jsonrpc: '2.0',
          id,
          result: formatMcpToolResult({ ok: true, custodial: false, fiatEnabled: false, networkMode: 'testnet', count: listings.length, listings }, false)
        };
      }

      if (toolName === 'tunlink_benchmark_tools') {
        if (typeof ctx.runToolBenchmarkFn !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Tool benchmark engine chưa được gắn vào MCP context.' }, true) };
        }
        const out = await ctx.runToolBenchmarkFn({ toolId: String(args.toolId || '') });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (toolName === 'tunlink_recommend_tool') {
        if (typeof ctx.getToolLeaderboardFn !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Tool leaderboard chưa sẵn sàng.' }, true) };
        }
        const lb = ctx.getToolLeaderboardFn();
        const cat = String(args.category || '').trim().toLowerCase();
        const payload = cat
          ? { ok: true, category: cat, best: lb.best?.[cat] || null, ranked: lb.rankedByCategory?.[cat] || [] }
          : { ok: true, ...lb };
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(payload, false) };
      }

      if (toolName === 'tunlink_run_lightweight_pipeline') {
        if (typeof ctx.runLightweightPipelineFn !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'Lightweight pipeline runner chưa được gắn vào MCP context.' }, true) };
        }
        const out = await ctx.runLightweightPipelineFn({
          pipeline: String(args.pipeline || ''),
          input: String(args.input || ''),
          cleanup: args.cleanup !== false
        });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (
        toolName === 'vm_list' ||
        toolName === 'vm_create' ||
        toolName === 'vm_clone' ||
        toolName === 'vm_start' ||
        toolName === 'vm_stop' ||
        toolName === 'vm_delete' ||
        toolName === 'vm_exec'
      ) {
        if (typeof ctx.runVmTool !== 'function') {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, error: 'VM tool runner chưa được gắn vào MCP context.' }, true) };
        }
        const out = await ctx.runVmTool({ tool: toolName, args });
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      if (
        toolName === 'browser_read' ||
        toolName === 'browser_scrape' ||
        toolName === 'browser_interact' ||
        toolName === 'browser_test_app'
      ) {
        if (!ctx.browserRouter) {
          return { jsonrpc: '2.0', id, result: formatMcpToolResult({ ok: false, code: 'ROUTER_UNAVAILABLE', error: 'BrowserRouter chưa được gắn vào MCP context.' }, true) };
        }
        let out;
        if (toolName === 'browser_read') out = await ctx.browserRouter.browserRead(args);
        else if (toolName === 'browser_scrape') out = await ctx.browserRouter.browserScrape(args);
        else if (toolName === 'browser_interact') out = await ctx.browserRouter.browserInteract(args);
        else out = await ctx.browserRouter.browserTestApp(args);
        return { jsonrpc: '2.0', id, result: formatMcpToolResult(out, out?.ok === false) };
      }

      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown MCP tool: ${toolName}` } };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: formatMcpToolResult({ ok: false, error: err?.message || 'MCP tool execution failed.' }, true)
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported MCP method: ${method}` } };
}
