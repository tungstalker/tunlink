/**
 * TunLink Swarm Master Project Orchestrator.
 *
 * Bridges Main Chat AI (`/chat`), isolated per-Project Folders (`data/projects/<slug>/`),
 * Studio Products (`/products/design`, `/products/video`, `/products/web`, `/products/game`),
 * multi-source compute routing (Local Swarm GPU + External API Pool + Swarm Alliance Mesh),
 * in-app multi-tab deep-linking, and safe post-task evolution traces.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { evaluateSafetyGuard } from './tunlink-rules.mjs';
import {
  shouldRouteImageGenBeforeStudio,
  shouldRouteVideoGenComfyBeforeStudio,
  isExplicitDesignStudioPrompt
} from './routing/index.mjs';

const PRODUCT_META = Object.freeze({
  design: { icon: '🎨', label: 'Design Studio' },
  video: { icon: '🎬', label: 'Video Studio' },
  web: { icon: '🌐', label: 'Website Studio' },
  game: { icon: '🎮', label: 'Game & 3D Studio' },
  admin: { icon: '🛡️', label: 'Admin Ops' }
});

const PROJECT_SUBDIRS = Object.freeze(['design', 'web', 'video', 'game', 'docs', 'assets']);

function slugify(str = '', fallback = 'project') {
  const clean = String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || `${fallback}-${crypto.randomBytes(3).toString('hex')}`;
}

function safeJsonParse(raw = '') {
  const txt = String(raw || '').trim();
  const block = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = block ? block[1].trim() : txt;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * Strictly classify a chat prompt into full_project, delta_subtask, or normal_chat.
 */
export function detectOrchestrationIntent(prompt = '', { activeProjectId = '' } = {}) {
  const raw = String(prompt || '').trim();
  if (!raw || raw.length < 8) {
    return { mode: 'normal_chat', targetProducts: [], reason: 'short_or_empty' };
  }
  const lower = raw.toLowerCase();

  // Do not hijack direct questions, status checks, error reports, or debugging queries
  const isStatusOrComplaint =
    /(xong\s+chưa|được\s+chưa|chưa\s+(em|bạn|vậy|nhỉ|à|ạ|hả)|tới\s+đâu|đến\s+đâu|bao\s+giờ\s+xong|khi\s+nào\s+xong|đang\s+làm\s+gì|trạng\s+thái|tiến\s+độ|còn\s+chạy|ngưng\s+giữa|bị\s+treo|bị\s+lỗi|không\s+vào\s+được|link\s+(chết|hỏng|lỗi)|can'?t\s+be\s+found|\b404\b|is\s+.*\bdone\b|done\s+yet|\bstatus\b|\bprogress\b)/i.test(lower)
    || /\?\s*$/.test(raw);
  if (isStatusOrComplaint) {
    return { mode: 'normal_chat', targetProducts: [], reason: 'status_or_question_query' };
  }
  if (/^(giải thích|hỏi|cho hỏi|tại sao|làm sao|cách |what |how |why |debug|kiểm tra|check )/i.test(lower)
      && !/(tạo|làm\s+(?!xong|được|gì)|xây dựng|vẽ|thiết kế|sửa).*(website|trang web|banner|menu|video|logo)/i.test(lower)) {
    return { mode: 'normal_chat', targetProducts: [], reason: 'question_or_debug' };
  }

  const hasWebProject = /\b(website|web\s*app|app\s*web|landing\s*page|trang\s*web|cửa\s*hàng|shop|thương\s*hiệu|brand|dự\s*án)\b/i.test(lower);
  const cleanedForBuildVerb = lower.replace(/\b(đã|đang|vừa|mới)\s+làm\b/g, ' ').replace(/\blàm\s+(xong|được|gì|sao|thế\s+nào)\b/g, ' ');
  const hasBuildVerb = /(?:^|[\s,.;:!?])(làm|tạo|thiết\s*kế|vẽ|xây\s*dựng|hoàn\s*chỉnh|trọn\s*bộ|bán\s*hàng|bán|kèm|triển\s*khai|build|create|design|complete|full)(?:$|[\s,.;:!?])/i.test(cleanedForBuildVerb);
  const hasFullScope = /\b(hoàn\s*chỉnh|trọn\s*bộ|đầy\s*đủ|complete|full|từ\s*a\s*đến\s*z|a-z)\b/i.test(lower);
  const hasEditOnly = /^\s*(sửa|chỉnh|đổi|cập\s*nhật|thay|fix)\b/i.test(lower) && !hasFullScope;

  // Prefer ComfyUI image-gen / video-gen directly in chat before Design Studio
  if (!hasEditOnly && !activeProjectId && shouldRouteImageGenBeforeStudio(raw)) {
    return { mode: 'normal_chat', targetProducts: [], reason: 'prefer_image_gen_comfyui' };
  }
  if (!hasEditOnly && !activeProjectId && shouldRouteVideoGenComfyBeforeStudio(raw)) {
    return { mode: 'normal_chat', targetProducts: [], reason: 'prefer_video_gen_comfyui' };
  }

  const hits = [];
  const hasExplicitDesignAsset = /(banner|name\s*card|danh\s*thiếp|poster|logo|menu|thực\s*đơn|bìa|icon|màu\s*sắc|\bsvg\b|\bvector\b)/i.test(lower);
  const hasGenericImageWord = /(hình\s*ảnh|ảnh|\bpng\b)/i.test(lower);
  if (hasExplicitDesignAsset || (hasGenericImageWord && (hasWebProject || hasEditOnly || isExplicitDesignStudioPrompt(raw)))) hits.push('design');
  if (/(video|kịch\s*bản|clip|storyboard|lồng\s*tiếng|tiktok|reels|short|trailer|quảng\s*cáo\s*video)/i.test(lower)) hits.push('video');
  if (/(game|blender|godot|3d|three\.?js|nhân\s*vật|scene\s*3d)/i.test(lower)) hits.push('game');
  if (/(trang\s*con|header|footer|navbar|form|liên\s*hệ|landing|nút|bố\s*cục|layout|css|giao\s*diện|trang\s*chủ|website|trang\s*web)/i.test(lower)) hits.push('web');

  // Surgical delta edit / single-asset task inside a project (or direct single-studio request)
  if (hasEditOnly && hits.length >= 1) {
    const pick = hits.includes('design') && /ảnh|banner|logo|menu|màu|hình|poster|namecard/.test(lower)
      ? 'design'
      : hits[0];
    return {
      mode: 'delta_subtask',
      targetProducts: [pick],
      reason: activeProjectId ? `delta_edit_in_${activeProjectId}` : 'delta_single_product'
    };
  }

  // Full multi-discipline project orchestration
  if ((hasWebProject && hasBuildVerb && !hasEditOnly) || (hits.length >= 2 && hasBuildVerb)) {
    const products = new Set(hits);
    if (hasWebProject) {
      products.add('design');
      products.add('web');
      if (hasFullScope || /bán|quảng\s*cáo|marketing|video|mỹ|thương\s*hiệu|brand|phở/.test(lower)) {
        products.add('video');
      }
    }
    const order = ['design', 'video', 'game', 'web'];
    const ordered = order.filter((p) => products.has(p));
    return {
      mode: 'full_project',
      targetProducts: ordered.length ? ordered : ['design', 'web'],
      reason: hasWebProject ? 'full_web_project' : 'multi_discipline_build'
    };
  }

  // Single-discipline creative task
  if (hasBuildVerb && hits.length === 1 && ['design', 'video', 'game'].includes(hits[0])) {
    return {
      mode: 'delta_subtask',
      targetProducts: [hits[0]],
      reason: `single_product_${hits[0]}`
    };
  }

  return { mode: 'normal_chat', targetProducts: [], reason: 'no_studio_orchestration_needed' };
}

function readManifest(manifestPath) {
  try {
    if (fs.existsSync(manifestPath)) {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    }
  } catch {}
  return null;
}

/**
 * Guarantee an isolated Project Folder + project-manifest.json registered in config.projects.
 */
export function ensureProjectWorkspace({
  projectId = '',
  projectName = '',
  prompt = '',
  dataDir = '.',
  config = {},
  saveConfig = () => {}
} = {}) {
  if (!config.projects || !Array.isArray(config.projects)) {
    config.projects = [];
  }
  const cleanId = String(projectId || '').trim();
  let existing = cleanId && cleanId !== 'default'
    ? config.projects.find((p) => p && p.id === cleanId)
    : null;

  const isNew = !existing;
  if (!existing) {
    const derivedName = String(projectName || prompt || 'Dự án TunLink')
      .replace(/^(làm|tạo|xây dựng|viết|vẽ|thiết kế)\s+(giúp|cho anh|cho tôi|một|1|cái)?\s*/i, '')
      .trim()
      .slice(0, 48) || 'Dự án TunLink';
    const baseSlug = slugify(derivedName, 'project');
    let finalId = baseSlug;
    let suffix = 2;
    while (config.projects.some((p) => p && p.id === finalId)) {
      finalId = `${baseSlug}-${suffix++}`;
    }
    const projDir = path.resolve(dataDir, 'projects', finalId);
    existing = {
      id: finalId,
      name: derivedName,
      path: projDir,
      createdAt: new Date().toISOString()
    };
    config.projects.unshift(existing);
    try { saveConfig(config); } catch {}
  }

  const projDir = path.resolve(existing.path || path.join(dataDir, 'projects', existing.id));
  existing.path = projDir;
  for (const sub of PROJECT_SUBDIRS) {
    fs.mkdirSync(path.join(projDir, sub), { recursive: true });
  }

  const manifestPath = path.join(projDir, 'project-manifest.json');
  const existingManifest = readManifest(manifestPath);
  const manifest = existingManifest || {
    projectId: existing.id,
    projectName: existing.name,
    projectDir: projDir,
    brief: String(prompt || '').slice(0, 1200),
    createdAt: existing.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    orchestrations: [],
    deliverables: [],
    studioConversations: []
  };
  manifest.projectId = existing.id;
  manifest.projectName = existing.name;
  manifest.projectDir = projDir;
  if (!manifest.brief && prompt) manifest.brief = String(prompt).slice(0, 1200);
  manifest.updatedAt = new Date().toISOString();
  writeJsonAtomic(manifestPath, manifest);

  return { project: existing, manifest, manifestPath, isNew };
}

function buildDeterministicPlan(prompt, intent, project, manifest) {
  const cleanPrompt = String(prompt || '').trim();
  const isFood = /phở|pho\b|quán ăn|nhà hàng|restaurant|menu|thực đơn|cà phê|coffee|bánh|trà sữa/i.test(cleanPrompt);
  const products = Array.isArray(intent?.targetProducts) && intent.targetProducts.length > 0
    ? intent.targetProducts
    : ['design', 'web'];

  if (intent?.mode === 'delta_subtask') {
    const prod = products[0] || 'design';
    const existingList = (manifest?.deliverables || []).slice(-6).map((d) => d.name).join(', ');
    return {
      title: `Cập nhật ${PRODUCT_META[prod]?.label || prod}: ${project?.name || ''}`.trim(),
      summary: `Phân bổ 1 tác vụ riêng vào ${PRODUCT_META[prod]?.label || prod} trong dự án "${project?.name || 'default'}" để chỉnh sửa chính xác phần cần đổi mà không động tới phần còn lại.`,
      script: existingList ? `File hiện có trong dự án: ${existingList}` : 'Bổ sung file mới vào đúng thư mục dự án.',
      subtasks: [
        {
          id: `st-${prod}-1`,
          wave: 1,
          productId: prod,
          title: `Chỉnh sửa / tạo phần ${PRODUCT_META[prod]?.label || prod}`,
          prompt: existingList
            ? `Trong dự án "${project?.name}" (file hiện có: ${existingList}), hãy thực hiện yêu cầu nhỏ sau mà không làm hỏng các file khác: ${cleanPrompt}`
            : cleanPrompt,
          preset: prod === 'design' ? '' : ''
        }
      ]
    };
  }

  const subtasks = [];
  if (products.includes('design')) {
    subtasks.push({
      id: 'st-design-hero',
      wave: 1,
      productId: 'design',
      preset: 'hero_banner',
      title: isFood ? 'Hero Banner & Hình ảnh thương hiệu' : 'Hero Banner & Visual chính',
      prompt: `Thiết kế hero banner sắc nét, hiện đại, chuẩn thương hiệu cho dự án "${project?.name}": ${cleanPrompt}`
    });
    subtasks.push({
      id: 'st-design-card',
      wave: 1,
      productId: 'design',
      preset: isFood ? 'a4_menu' : 'logo',
      title: isFood ? 'Menu / Thực đơn A4 in ấn' : 'Logo Vector thương hiệu',
      prompt: isFood
        ? `Thiết kế thực đơn / menu khổ A4 đẹp mắt, có giá rõ ràng (USD/VNĐ phù hợp ngữ cảnh) cho: ${cleanPrompt}`
        : `Thiết kế logo vector tối giản, sang trọng cho: ${cleanPrompt}`
    });
  }
  if (products.includes('video')) {
    subtasks.push({
      id: 'st-video-script',
      wave: 1,
      productId: 'video',
      title: 'Kịch bản & Storyboard Video quảng bá 45s',
      prompt: `Viết kịch bản & storyboard video quảng bá 45 giây (Hook, Câu chuyện, Sản phẩm nổi bật, Call-to-Action) kèm gợi ý lồng tiếng & âm nhạc cho: ${cleanPrompt}`
    });
  }
  if (products.includes('game')) {
    subtasks.push({
      id: 'st-game-3d',
      wave: 1,
      productId: 'game',
      title: 'Concept 3D / Interactive Scene',
      prompt: `Thiết kế scene 3D / tương tác nổi bật (kèm mã Three.js hoặc Blender bpy gọn) cho: ${cleanPrompt}`
    });
  }
  if (products.includes('web')) {
    subtasks.push({
      id: 'st-web-site',
      wave: subtasks.length > 0 ? 2 : 1,
      productId: 'web',
      title: 'Website hoàn chỉnh & Tự mở Server (LAN / Free URL)',
      prompt: `Xây dựng website responsive HTML/CSS/JS hoàn chỉnh (trang chủ, câu chuyện, sản phẩm/menu, liên hệ) cho dự án "${project?.name}": ${cleanPrompt}`
    });
  }

  return {
    title: `Kế hoạch dự án: ${project?.name || cleanPrompt.slice(0, 42)}`,
    summary: `Chia thành ${subtasks.length} task con qua ${new Set(subtasks.map((s) => s.wave)).size} wave song song. Mỗi phần có thư mục & hội thoại riêng bên Sản phẩm khác để anh dễ mở tab mới chỉnh sửa từng mục.`,
    script: subtasks.map((s, i) => `${i + 1}. [Wave ${s.wave}] ${PRODUCT_META[s.productId]?.icon || '•'} ${s.title}`).join('\n'),
    subtasks
  };
}

/**
 * Draft Master Plan via Local AI (fast timeout) with rich deterministic fallback.
 */
export async function buildMasterOrchestrationPlan({
  prompt = '',
  intent = null,
  project = null,
  manifest = null,
  callPlannerAiFn = null
} = {}) {
  const fallback = buildDeterministicPlan(prompt, intent, project, manifest);
  if (typeof callPlannerAiFn !== 'function') return fallback;

  try {
    const plannerPrompt = [
      'Bạn là Master Project Architect của TunLink Swarm.',
      `Phân tích yêu cầu và trả về DUY NHẤT JSON: {"title":"...","summary":"...","script":"...","subtasks":[{"wave":1,"productId":"design|video|game|web","title":"...","prompt":"...","preset":""}]}.`,
      `Chế độ: ${intent?.mode || 'full_project'}. Sản phẩm liên quan: ${(intent?.targetProducts || []).join(', ')}.`,
      `Dự án: "${project?.name || ''}" (thư mục: ${project?.path || ''}).`,
      `Yêu cầu: ${String(prompt || '').slice(0, 1000)}`
    ].join('\n');

    const aiRes = await Promise.race([
      Promise.resolve().then(() => callPlannerAiFn(plannerPrompt)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('planner_timeout')), 12_000))
    ]);
    const parsed = safeJsonParse(aiRes?.reply || aiRes || '');
    if (parsed && Array.isArray(parsed.subtasks) && parsed.subtasks.length > 0) {
      const validSubtasks = parsed.subtasks
        .filter((s) => s && PRODUCT_META[String(s.productId || '').toLowerCase()] && String(s.prompt || s.title || '').trim())
        .slice(0, 6)
        .map((s, idx) => ({
          id: `st-${String(s.productId).toLowerCase()}-${idx + 1}`,
          wave: Number(s.wave) >= 2 ? 2 : 1,
          productId: String(s.productId).toLowerCase(),
          preset: String(s.preset || ''),
          title: String(s.title || `Task ${idx + 1}`).slice(0, 80),
          prompt: String(s.prompt || s.title).slice(0, 1200)
        }));
      if (validSubtasks.length > 0) {
        return {
          title: String(parsed.title || fallback.title).slice(0, 90),
          summary: String(parsed.summary || fallback.summary).slice(0, 500),
          script: String(parsed.script || fallback.script).slice(0, 1500),
          subtasks: validSubtasks
        };
      }
    }
  } catch {}
  return fallback;
}

/**
 * Distribute sub-tasks across Local Swarm nodes, External API pool, and Swarm Alliance peers.
 */
export function selectComputeAssignment(subtask = {}, idx = 0, {
  swarmNodes = [],
  apiProviders = [],
  alliancePeers = [],
  requestAlliance = false
} = {}) {
  const rawOnline = (Array.isArray(swarmNodes) ? swarmNodes : []).filter((n) => n && n.online !== false);
  const isHeavyCreative = ['design', 'web', 'game'].includes(String(subtask?.productId || '').toLowerCase());
  const isMobileNode = (n) => {
    const plat = String(n?.platform || '').toLowerCase();
    const dt = String(n?.deviceType || n?.role || '').toLowerCase();
    return plat.includes('android') || plat.includes('ios') || dt.includes('mobile') || dt.includes('phone');
  };
  const freeGbOf = (n) => {
    const rawFree = Number(n?.vram_free ?? n?.hostSensor?.vram_free ?? 0);
    if (!Number.isFinite(rawFree) || rawFree <= 0) return 0;
    return rawFree > 256 ? rawFree / 1024 : rawFree;
  };
  const vramOf = (n) => Number(n?.vramGb || n?.gpuVramGb || freeGbOf(n) || 0);
  const notDrained = (n) => {
    const st = String(n?.node_state || n?.hostSensor?.node_state || '').trim().toUpperCase();
    return st !== 'DRAINED' && st !== 'OFFLINE';
  };
  const nonDrained = rawOnline.filter(notDrained);
  const poolBase = nonDrained.length > 0 ? nonDrained : rawOnline;
  const desktopGpuPool = isHeavyCreative ? poolBase.filter((n) => !isMobileNode(n)) : poolBase;
  const eligibleBase = desktopGpuPool.length > 0 ? desktopGpuPool : poolBase;
  const hasStrongDesktopGpu = isHeavyCreative && eligibleBase.some((n) => {
    const v = vramOf(n);
    const f = freeGbOf(n);
    return v >= 8 && !(f > 0 && f < 2.0);
  });
  const strongFiltered = hasStrongDesktopGpu
    ? eligibleBase.filter((n) => {
      const v = vramOf(n);
      const f = freeGbOf(n);
      return v >= 6 && !(f > 0 && f < 2.0);
    })
    : eligibleBase;
  const eligible = strongFiltered.length > 0 ? strongFiltered : eligibleBase;
  const onlineSwarm = [...eligible].sort((a, b) => {
    const vd = vramOf(b) - vramOf(a);
    if (vd !== 0) return vd;
    return Number(b?.aiScore || 0) - Number(a?.aiScore || 0);
  });
  const enabledApis = (Array.isArray(apiProviders) ? apiProviders : []).filter((p) => p && p.enabled !== false);
  const onlineAlliance = (Array.isArray(alliancePeers) ? alliancePeers : []).filter((p) => p && p.online !== false);

  // Use Swarm Alliance Mesh when explicitly requested or joined with online peers on secondary subtasks
  if (onlineAlliance.length > 0 && (requestAlliance || (idx > 0 && idx % 3 === 2))) {
    const peer = onlineAlliance[idx % onlineAlliance.length];
    return {
      computeSource: 'swarm-alliance',
      nodeId: String(peer.nodeId || peer.address || peer.publicUrl || 'alliance'),
      nodeName: String(peer.nodeName || peer.name || 'Alliance Peer'),
      model: String(peer.model || ''),
      label: `🤝 Alliance (${peer.nodeName || peer.name || 'Peer'})`
    };
  }

  // Spread across External API pool when multiple parallel wave tasks exceed local GPU nodes
  if (enabledApis.length > 0 && (onlineSwarm.length === 0 || idx >= onlineSwarm.length)) {
    const api = enabledApis[idx % enabledApis.length];
    return {
      computeSource: 'external-api',
      nodeId: String(api.id || 'api'),
      nodeName: String(api.name || api.provider || 'External API'),
      model: String(api.model || ''),
      label: `☁️ API (${api.name || api.provider || 'Pool'})`
    };
  }

  if (onlineSwarm.length > 0) {
    const node = onlineSwarm[idx % onlineSwarm.length];
    return {
      computeSource: 'swarm-local',
      nodeId: String(node.nodeId || ''),
      nodeName: String(node.nodeName || node.nodeId || 'Local Swarm'),
      model: String(node.activeModel || ''),
      label: `🖥️ Swarm (${node.nodeName || 'Local'})`
    };
  }

  return {
    computeSource: 'swarm-local',
    nodeId: '',
    nodeName: 'Local AI',
    model: '',
    label: '🖥️ Local AI'
  };
}

export function formatOrchestrationSummary(orch) {
  if (!orch) return '';
  const resumeTag = Number(orch.resumeAttempts || 0) > 0 ? ' (🔄 Đã tự tiếp tục)' : '';
  const head = `📋 **${orch.title}**${resumeTag}\n📁 Dự án: \`${orch.projectName}\` (\`${orch.projectDir}\`)\n${orch.summary}`;
  const lines = (orch.subtasks || []).map((s) => {
    const ic = s.status === 'done' ? '✅' : (s.status === 'error' ? '❌' : (s.status === 'running' ? '⏳' : '🕒'));
    const pm = PRODUCT_META[s.productId]?.icon || '•';
    const siteLink = s.site?.publicUrl || s.site?.lanUrl || s.site?.localUrl || s.site?.previewUrl || '';
    const extra = s.status === 'error'
      ? (s.error ? ` — Lỗi: ${String(s.error).slice(0, 140)}` : ' — Thất bại')
      : (siteLink ? ` • 🌐 ${siteLink}` : '');
    const pctTag = s.status === 'error' ? 'Lỗi' : `${s.pct || 0}%`;
    return `- ${ic} [Wave ${s.wave}] ${pm} **${s.title}** (${pctTag}) — ${s.computeLabel || 'Local AI'}${extra}`;
  });
  return [head, '', ...lines].join('\n');
}

export class SwarmProjectOrchestrator {
  constructor({
    dataDir = '.',
    config = {},
    saveConfig = () => {},
    studioChat = null,
    studioStorage = null,
    studioTasks = null,
    studioAutopilot = null,
    getLinkedNodes = async () => [],
    aiPool = null,
    swarmAlliance = null,
    allianceGlobalMesh = null,
    postTaskEvolution = null,
    callAiFn = null,
    defaultOnUpdate = null,
    notifyUserFn = null,
    subtaskTimeoutMs = 300_000
  } = {}) {
    this.dataDir = path.resolve(dataDir || '.');
    this.storePath = path.join(this.dataDir, 'project-orchestrations.json');
    this.config = config;
    this.saveConfig = saveConfig;
    this.studioChat = studioChat;
    this.studioStorage = studioStorage;
    this.studioTasks = studioTasks;
    this.studioAutopilot = studioAutopilot;
    this.getLinkedNodes = getLinkedNodes;
    this.aiPool = aiPool;
    this.swarmAlliance = swarmAlliance;
    this.allianceGlobalMesh = allianceGlobalMesh;
    this.postTaskEvolution = postTaskEvolution;
    this.callAiFn = callAiFn;
    this.defaultOnUpdate = defaultOnUpdate;
    this.notifyUserFn = notifyUserFn;
    this.subtaskTimeoutMs = Math.max(20, Number(subtaskTimeoutMs) || 300_000);
    this.maxRuns = 50;
    this._activeRunIds = new Set();
    this.runs = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const list = Array.isArray(parsed?.runs) ? parsed.runs.slice(0, this.maxRuns) : [];
      // Runs persisted as 'running' from a prior process are interrupted until auto-resumed
      for (const r of list) {
        if (r && r.status === 'running') {
          r.status = 'interrupted';
        }
      }
      return list;
    } catch {
      return [];
    }
  }

  hasActiveRuns(maxAgeMs = 15 * 60 * 1000) {
    const now = Date.now();
    for (const id of this._activeRunIds) {
      const r = this.getOrchestration(id);
      if (!r || r.status !== 'running') {
        this._activeRunIds.delete(id);
        continue;
      }
      const refTime = Number(r.updatedAt || r.resumedAt || r.startedAt || 0);
      if (refTime > 0 && (now - refTime) <= maxAgeMs) {
        return true;
      }
    }
    return false;
  }

  _save() {
    try {
      writeJsonAtomic(this.storePath, { updatedAt: Date.now(), runs: this.runs.slice(0, this.maxRuns) });
    } catch {}
  }

  _notifyUpdate(orch, onUpdate = null) {
    try { if (typeof onUpdate === 'function') onUpdate(orch); } catch {}
    try { if (typeof this.defaultOnUpdate === 'function') this.defaultOnUpdate(orch); } catch {}
  }

  _buildCompletionReport(orch) {
    const subs = orch.subtasks || [];
    const doneCount = subs.filter((s) => s.status === 'done').length;
    const errCount = subs.filter((s) => s.status === 'error').length;
    const total = subs.length;
    const headline = orch.status === 'done'
      ? `✅ **Đã hoàn tất dự án:** ${orch.title} (${doneCount}/${total} phần xong)`
      : (orch.status === 'partial'
        ? `⚠️ **Dự án CHƯA hoàn tất (${doneCount}/${total} phần xong, ${errCount} phần lỗi):** ${orch.title}`
        : `❌ **Dự án THẤT BẠI (0/${total} phần xong):** ${orch.title}`);
    const lines = [
      headline,
      `📁 Thư mục: \`${orch.projectDir}\``
    ];
    for (const s of subs) {
      const stIc = s.status === 'done' ? '✅' : '❌';
      if (s.status !== 'done') {
        const reason = String(s.error || 'Chưa hoàn thành / hết thời gian chờ').slice(0, 180);
        lines.push(`- ${stIc} ${PRODUCT_META[s.productId]?.icon || '•'} **${s.title}** → Lỗi: ${reason}`);
        continue;
      }
      const siteLinks = [s.site?.publicUrl, s.site?.lanUrl, s.site?.localUrl, s.site?.previewUrl].filter(Boolean);
      const primarySiteUrl = siteLinks[0] || '';
      const backupUrl = siteLinks.length > 1 && s.site?.publicUrl ? ` (dự phòng: ${siteLinks[1]})` : '';
      const arts = (s.artifacts || []).map((a) => a.name).join(', ');
      lines.push(`- ${stIc} ${PRODUCT_META[s.productId]?.icon || '•'} **${s.title}**${primarySiteUrl ? ` → 🌐 ${primarySiteUrl}${backupUrl}` : (arts ? ` → 📄 ${arts}` : '')}`);
    }
    return lines.join('\n');
  }

  _executeOrchestrationWaves(orch, {
    project,
    manifestPath,
    requestAlliance = false,
    allianceGroupId = '',
    onUpdate = null,
    isResume = false
  } = {}) {
    this._activeRunIds.add(orch.id);
    setImmediate(async () => {
      try {
        const wave1 = (orch.subtasks || []).filter((s) => s.wave <= 1);
        const wave2 = (orch.subtasks || []).filter((s) => s.wave >= 2);
        const wave1Assets = [];

        // Collect artifacts from already-completed Wave 1 subtasks (checkpoint preservation)
        for (const s of wave1) {
          if (s.status === 'done' && Array.isArray(s.artifacts)) {
            for (const a of s.artifacts) {
              wave1Assets.push({
                name: a.name,
                productId: s.productId,
                projectPath: path.join(project.path, s.productId, path.basename(a.name || '')),
                previewUrl: a.previewUrl || ''
              });
            }
          }
        }

        const pendingW1 = wave1.filter((s) => s.status !== 'done');
        if (pendingW1.length > 0) {
          const w1Res = await Promise.allSettled(
            pendingW1.map((subtask) => this._runSubtask({ orch, subtask, wave1Artifacts: [], project, manifestPath, requestAlliance, allianceGroupId }))
          );
          for (const r of w1Res) {
            if (r.status === 'fulfilled' && Array.isArray(r.value)) wave1Assets.push(...r.value);
          }
          orch.updatedAt = Date.now();
          this._notifyUpdate(orch, onUpdate);
        }

        const pendingW2 = wave2.filter((s) => s.status !== 'done');
        if (pendingW2.length > 0) {
          await Promise.allSettled(
            pendingW2.map((subtask) => this._runSubtask({ orch, subtask, wave1Artifacts: wave1Assets, project, manifestPath, requestAlliance, allianceGroupId }))
          );
        }

        const doneCount = (orch.subtasks || []).filter((s) => s.status === 'done').length;
        const total = (orch.subtasks || []).length;
        orch.status = total > 0 && doneCount === total ? 'done' : (doneCount > 0 ? 'partial' : 'error');
        orch.pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
        orch.finishedAt = Date.now();
        orch.updatedAt = orch.finishedAt;
        this._save();
        this._notifyUpdate(orch, onUpdate);

        // Report back to user in Chat / Telegram when complete or resumed
        if (typeof this.notifyUserFn === 'function' && (orch.mainConversationId || isResume)) {
          try {
            await this.notifyUserFn({
              conversationId: orch.mainConversationId || '',
              projectId: orch.projectId,
              kind: 'complete',
              text: this._buildCompletionReport(orch),
              orchestration: orch
            });
          } catch {}
        }

        // Safe post-task evolution trace & anonymized global mesh share
        try {
          this.postTaskEvolution?.enqueueTaskTrace?.({
            goal: orch.prompt,
            steps: orch.subtasks.map((s) => ({ productId: s.productId, status: s.status, computeSource: s.computeSource })),
            latencyMs: orch.finishedAt - orch.startedAt,
            pass: orch.status === 'done'
          });
        } catch {}
        try {
          if (orch.status === 'done' && this.allianceGlobalMesh?.publishKnowledge) {
            this.allianceGlobalMesh.publishKnowledge({
              kind: 'routing_plan',
              summary: `Orchestrated ${orch.mode} (${orch.subtasks.map((s) => s.productId).join('+')}) in ${Math.round((orch.finishedAt - orch.startedAt) / 1000)}s`,
              tags: ['orchestrator', orch.mode, ...new Set(orch.subtasks.map((s) => s.productId))]
            }).catch?.(() => {});
          }
        } catch {}
      } finally {
        this._activeRunIds.delete(orch.id);
      }
    });
  }

  getResumableOrchestrations() {
    const maxAgeMs = 24 * 60 * 60 * 1000;
    const now = Date.now();
    return this.runs.filter((r) => {
      if (!r || !Array.isArray(r.subtasks) || r.subtasks.length === 0) return false;
      if (Number(r.resumeAttempts || 0) >= 3) return false;
      if (now - Number(r.startedAt || 0) > maxAgeMs) return false;
      const hasPending = r.subtasks.some((s) => s && (s.status === 'running' || s.status === 'queued'));
      return hasPending && (r.status === 'running' || r.status === 'queued' || r.status === 'interrupted');
    });
  }

  async resumeOrchestration(orchId, { onUpdate = null } = {}) {
    const orch = this.getOrchestration(orchId);
    if (!orch) return { ok: false, error: 'Không tìm thấy orchestration.' };
    const maxAgeMs = 24 * 60 * 60 * 1000;
    if (Date.now() - Number(orch.startedAt || 0) > maxAgeMs) {
      return { ok: false, error: 'Tác vụ đã quá hạn 24 giờ.' };
    }
    if (Number(orch.resumeAttempts || 0) >= 3) {
      return { ok: false, error: 'Đã vượt quá số lần tự tiếp tục tối đa (3).' };
    }
    const pendingSubs = (orch.subtasks || []).filter((s) => s && (s.status === 'running' || s.status === 'queued'));
    if (pendingSubs.length === 0) {
      return { ok: true, resumed: false, orchestration: orch, reason: 'no_pending_subtasks' };
    }

    const swarmNodes = await Promise.resolve().then(() => this.getLinkedNodes?.()).catch(() => []);
    const apiProviders = this.aiPool?.getEnabledProviders?.() || [];
    const alliancePeers = Object.values(this.swarmAlliance?.state?.peers || {}).filter((p) => p && p.online !== false);
    pendingSubs.forEach((s, idx) => {
      if (s.status === 'running') {
        s.status = 'queued';
        s.pct = 0;
        s.label = 'Chờ tự tiếp tục...';
      }
      const assign = selectComputeAssignment(s, idx, { swarmNodes, apiProviders, alliancePeers });
      s.computeSource = assign.computeSource;
      s.nodeId = assign.nodeId;
      s.nodeName = assign.nodeName;
      s.model = assign.model;
      s.computeLabel = assign.label;
    });
    orch.status = 'running';
    orch.resumeAttempts = Number(orch.resumeAttempts || 0) + 1;
    orch.resumedAt = Date.now();
    this._recomputePct(orch);
    this._save();

    const { project, manifestPath } = ensureProjectWorkspace({
      projectId: orch.projectId,
      projectName: orch.projectName,
      prompt: orch.prompt,
      dataDir: this.dataDir,
      config: this.config,
      saveConfig: this.saveConfig
    });

    const doneCount = (orch.subtasks || []).filter((s) => s.status === 'done').length;
    if (typeof this.notifyUserFn === 'function') {
      try {
        await this.notifyUserFn({
          conversationId: orch.mainConversationId || '',
          projectId: orch.projectId,
          kind: 'resumed',
          text: `🔄 **Swarm đã hoạt động trở lại** — đang tự động tiếp tục dự án **${orch.projectName}** (giữ nguyên ${doneCount}/${orch.subtasks.length} phần đã xong, chạy tiếp ${pendingSubs.length} phần còn dở).`,
          orchestration: orch
        });
      } catch {}
    }

    this._notifyUpdate(orch, onUpdate);
    this._executeOrchestrationWaves(orch, { project, manifestPath, onUpdate, isResume: true });
    return { ok: true, resumed: true, orchestration: orch };
  }

  async resumeIncompleteOrchestrations() {
    const candidates = this.getResumableOrchestrations();
    const results = [];
    for (const r of candidates) {
      results.push(await this.resumeOrchestration(r.id).catch((err) => ({ ok: false, id: r.id, error: err?.message })));
    }
    return { ok: true, count: results.filter((x) => x?.resumed).length, results };
  }
  getOrchestration(id) {
    const clean = String(id || '').trim();
    return this.runs.find((r) => r.id === clean) || null;
  }

  listOrchestrations({ projectId = '', limit = 20 } = {}) {
    const cleanProj = String(projectId || '').trim();
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    return this.runs
      .filter((r) => !cleanProj || r.projectId === cleanProj)
      .slice(0, max);
  }

  _recomputePct(orch) {
    const subs = orch.subtasks || [];
    if (!subs.length) return 0;
    const sum = subs.reduce((acc, s) => {
      if (s.status === 'done') return acc + 100;
      if (s.status === 'error') return acc;
      return acc + Math.min(95, Number(s.pct) || 0);
    }, 0);
    orch.pct = Math.round(sum / subs.length);
    orch.updatedAt = Date.now();
    return orch.pct;
  }

  _copyDeliverablesToProject(projectDir, productId, artifacts = []) {
    const copied = [];
    const outputsRoot = path.resolve(this.studioAutopilot?.outputsDir || path.join(this.dataDir, 'studio-outputs'));
    const targetDir = path.join(projectDir, productId);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const art of artifacts || []) {
      try {
        const src = path.resolve(outputsRoot, String(art.relPath || '').replace(/^\/+/, ''));
        if (!src.startsWith(outputsRoot + path.sep) || !fs.existsSync(src)) continue;
        const dst = path.join(targetDir, path.basename(art.name || src));
        fs.copyFileSync(src, dst);
        copied.push({
          name: path.basename(dst),
          productId,
          projectPath: dst,
          previewUrl: art.previewUrl || ''
        });
      } catch {}
    }
    return copied;
  }

  async _runSubtask({ orch, subtask, wave1Artifacts = [], project, manifestPath, requestAlliance = false, allianceGroupId = '' }) {
    subtask.status = 'running';
    subtask.pct = 15;
    subtask.startedAt = Date.now();
    this._recomputePct(orch);
    this._save();

    const waveContext = wave1Artifacts.length > 0
      ? `\n\n[Asset đã tạo ở Wave 1 trong thư mục dự án "${project.path}"]:\n` +
        wave1Artifacts.map((a) => `- ${a.name} (${a.productId}): ${a.previewUrl || a.projectPath}`).join('\n')
      : '';
    const finalPrompt = `${subtask.prompt}${waveContext}`;

    let result = null;
    try {
      // Alliance peer execution when assigned & available
      if (subtask.computeSource === 'swarm-alliance' && typeof this.swarmAlliance?.dispatchJob === 'function') {
        try {
          const allyOut = await this.swarmAlliance.dispatchJob({
            prompt: finalPrompt,
            taskType: subtask.productId,
            groupId: allianceGroupId || '',
            projectName: project.name,
            projectPath: project.path
          });
          if (allyOut?.ok && (allyOut.reply || allyOut.result)) {
            result = {
              ok: true,
              reply: String(allyOut.reply || allyOut.result),
              artifacts: [],
              site: null,
              aiMeta: { engine: 'swarm-alliance', nodeName: subtask.nodeName }
            };
          }
        } catch {}
      }

      const runWithTimeout = (fn, timeoutMs) => new Promise((resolve, reject) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => {
          const err = new Error(`SUBTASK_TIMEOUT_${timeoutMs}ms`);
          try { ctrl.abort(err); } catch {}
          reject(err);
        }, timeoutMs);
        timer.unref?.();
        Promise.resolve().then(() => fn(ctrl.signal)).then(
          (val) => { clearTimeout(timer); resolve(val); },
          (err) => { clearTimeout(timer); reject(err); }
        );
      });

      if (!result && this.studioAutopilot) {
        let firstErrMsg = '';
        try {
          result = await runWithTimeout((signal) => this.studioAutopilot.run({
            productId: subtask.productId,
            prompt: finalPrompt,
            preset: subtask.preset || '',
            mode: 'easy',
            enableFreeDomain: subtask.productId === 'web',
            autoInstallTools: false,
            nodeId: subtask.computeSource === 'swarm-local' ? subtask.nodeId : '',
            model: subtask.model || '',
            signal,
            onProgress: (p) => {
              if (p?.pct !== undefined) subtask.pct = Math.max(subtask.pct, Math.min(95, Number(p.pct) || subtask.pct));
              if (p?.label) subtask.label = String(p.label);
              this._recomputePct(orch);
              this._save();
            }
          }), this.subtaskTimeoutMs);
          if (result?.ok === false) {
            firstErrMsg = String(result.error || 'subtask_failed');
          }
        } catch (firstErr) {
          firstErrMsg = firstErr?.message || 'subtask_failed';
          result = null;
        }

        // Failover once to another stronger node / API on timeout, error, or incomplete artifact
        if (!result || result.ok === false) {
          const fallbackTimeout = Math.max(20, Math.min(240_000, this.subtaskTimeoutMs));
          const excludeNodeIds = subtask.nodeId ? [subtask.nodeId] : [];
          const retryRes = await runWithTimeout((signal) => this.studioAutopilot.run({
            productId: subtask.productId,
            prompt: finalPrompt,
            preset: subtask.preset || '',
            mode: 'easy',
            enableFreeDomain: subtask.productId === 'web',
            autoInstallTools: false,
            nodeId: '',
            model: '',
            excludeNodeIds,
            signal,
            onProgress: (p) => {
              if (p?.pct !== undefined) subtask.pct = Math.max(subtask.pct, Math.min(95, Number(p.pct) || subtask.pct));
              if (p?.label) subtask.label = `${String(p.label)} (Failover)`;
              this._recomputePct(orch);
              this._save();
            }
          }), fallbackTimeout).catch((retryErr) => ({
            ok: false,
            error: firstErrMsg || retryErr?.message || 'subtask_failed',
            artifacts: []
          }));
          result = retryRes?.ok !== false
            ? retryRes
            : {
              ...(retryRes || {}),
              ok: false,
              error: retryRes?.error || firstErrMsg || 'subtask_failed',
              artifacts: Array.isArray(retryRes?.artifacts) ? retryRes.artifacts : []
            };
        }
      }

      if (!result) {
        throw new Error('Không có runtime nào khả dụng cho subtask.');
      }

      const copied = result.ok === false ? [] : this._copyDeliverablesToProject(project.path, subtask.productId, result.artifacts || []);
      subtask.status = result.ok === false ? 'error' : 'done';
      subtask.pct = result.ok === false ? Math.min(95, Number(subtask.pct) || 0) : 100;
      subtask.finishedAt = Date.now();
      subtask.artifacts = result.ok === false ? [] : (Array.isArray(result.artifacts) ? result.artifacts : []);
      subtask.site = result.ok === false ? null : (result.site || null);
      subtask.reply = String(result.reply || result.error || '').slice(0, 2000);
      subtask.error = result.ok === false ? String(result.error || 'Subtask failed') : '';
      this._recomputePct(orch);
      this._save();

      if (subtask.conversationId && this.studioChat) {
        try {
          this.studioChat.appendMessage(subtask.conversationId, {
            role: 'assistant',
            content: subtask.reply || 'Hoàn tất tác vụ.',
            meta: {
              engine: result.aiMeta?.engine || subtask.computeSource,
              model: result.aiMeta?.model || subtask.model || '',
              nodeName: result.aiMeta?.nodeName || subtask.nodeName || '',
              ok: subtask.status === 'done',
              elapsedMs: subtask.finishedAt - subtask.startedAt,
              artifacts: subtask.artifacts,
              site: subtask.site
            }
          });
        } catch {}
      }

      if (subtask.studioTaskId && this.studioTasks) {
        try {
          this.studioTasks.completeTask(subtask.studioTaskId, {
            ok: subtask.status === 'done',
            reply: subtask.reply,
            artifacts: subtask.artifacts,
            site: subtask.site,
            aiMeta: result.aiMeta || { nodeName: subtask.nodeName },
            error: subtask.error
          });
        } catch {}
      }

      // Persist deliverables into project-manifest.json
      const m = readManifest(manifestPath);
      if (m) {
        if (!Array.isArray(m.deliverables)) m.deliverables = [];
        for (const c of copied) m.deliverables.push({ ...c, orchestrationId: orch.id, subtaskId: subtask.id, at: new Date().toISOString() });
        m.updatedAt = new Date().toISOString();
        writeJsonAtomic(manifestPath, m);
      }

      return copied;
    } catch (err) {
      subtask.status = 'error';
      subtask.pct = Math.min(95, Number(subtask.pct) || 0);
      subtask.finishedAt = Date.now();
      subtask.error = err?.message || String(err);
      this._recomputePct(orch);
      this._save();
      if (subtask.conversationId && this.studioChat) {
        try {
          this.studioChat.appendMessage(subtask.conversationId, {
            role: 'assistant',
            content: `❌ Lỗi: ${subtask.error}`,
            meta: { ok: false, engine: subtask.computeSource }
          });
        } catch {}
      }
      if (subtask.studioTaskId && this.studioTasks) {
        try {
          this.studioTasks.completeTask(subtask.studioTaskId, { ok: false, error: subtask.error });
        } catch {}
      }
      return [];
    }
  }

  async startOrchestration({
    prompt = '',
    projectId = '',
    projectName = '',
    conversationId = '',
    modeOverride = '',
    requestAlliance = false,
    allianceGroupId = '',
    sender = 'Bạn',
    onUpdate = null
  } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) return { ok: false, error: 'Vui lòng nhập yêu cầu.' };

    const guard = evaluateSafetyGuard({ text: cleanPrompt, command: cleanPrompt });
    if (!guard.allowed) {
      return {
        ok: false,
        code: 'SAFETY_BLOCKED',
        error: `Yêu cầu bị chặn bởi Rule bảo mật TunLink: ${guard.violations.map((v) => v.reason).join('; ')}`
      };
    }

    const detected = detectOrchestrationIntent(cleanPrompt, { activeProjectId: projectId });
    const intent = modeOverride
      ? { ...detected, mode: modeOverride, targetProducts: detected.targetProducts.length ? detected.targetProducts : ['design', 'web'] }
      : (detected.mode === 'normal_chat' ? { mode: 'full_project', targetProducts: ['design', 'web'], reason: 'explicit_start' } : detected);

    const { project, manifest, manifestPath, isNew } = ensureProjectWorkspace({
      projectId,
      projectName,
      prompt: cleanPrompt,
      dataDir: this.dataDir,
      config: this.config,
      saveConfig: this.saveConfig
    });

    const plan = await buildMasterOrchestrationPlan({
      prompt: cleanPrompt,
      intent,
      project,
      manifest,
      callPlannerAiFn: this.callAiFn
        ? (p) => this.callAiFn({ product: 'admin', prompt: p, systemPrompt: 'Chỉ trả về JSON kế hoạch dự án.' })
        : null
    });

    const swarmNodes = await Promise.resolve().then(() => this.getLinkedNodes?.()).catch(() => []);
    const apiProviders = this.aiPool?.getEnabledProviders?.() || [];
    const alliancePeers = Object.values(this.swarmAlliance?.state?.peers || {}).filter((p) => p && p.online !== false);
    const useAlliance = Boolean(requestAlliance || this.swarmAlliance?.state?.joined);

    const orchId = `orch-${crypto.randomBytes(5).toString('hex')}`;
    const subtasks = plan.subtasks.map((st, idx) => {
      const assign = selectComputeAssignment(st, idx, {
        swarmNodes,
        apiProviders,
        alliancePeers,
        requestAlliance: useAlliance && Boolean(requestAlliance)
      });
      let conv = null;
      if (this.studioChat) {
        conv = intent.mode === 'delta_subtask'
          ? this.studioChat.ensureConversation({ projectId: project.id, productId: st.productId, title: st.title })
          : this.studioChat.createConversation({ projectId: project.id, productId: st.productId, title: st.title });
        this.studioChat.appendMessage(conv.id, {
          role: 'user',
          content: `[Dự án: ${project.name}] ${st.prompt}`
        });
      }
      const studioTask = this.studioTasks?.createTask?.({
        projectId: project.id,
        productId: st.productId,
        conversationId: conv?.id || '',
        prompt: st.prompt,
        preset: st.preset || '',
        mode: 'easy',
        nodeId: assign.nodeId
      }) || null;

      const convId = conv?.id || '';
      const studioUrl = `/products/${st.productId}?projectId=${encodeURIComponent(project.id)}${convId ? `&conversationId=${encodeURIComponent(convId)}` : ''}`;
      return {
        ...st,
        ...assign,
        computeLabel: assign.label,
        conversationId: convId,
        studioTaskId: studioTask?.id || '',
        studioUrl,
        status: 'queued',
        pct: 0,
        label: 'Chờ điều phối...',
        artifacts: [],
        site: null,
        reply: '',
        error: ''
      };
    });

    const orch = {
      id: orchId,
      status: 'running',
      mode: intent.mode,
      isNewProject: isNew,
      projectId: project.id,
      projectName: project.name,
      projectDir: project.path,
      mainConversationId: String(conversationId || ''),
      sender: String(sender || 'Bạn'),
      prompt: cleanPrompt,
      title: plan.title,
      summary: plan.summary,
      script: plan.script,
      pct: 5,
      startedAt: Date.now(),
      finishedAt: null,
      subtasks
    };

    // Update project-manifest.json immediately
    manifest.orchestrations.unshift({ id: orch.id, title: orch.title, mode: orch.mode, at: new Date().toISOString() });
    if (manifest.orchestrations.length > 30) manifest.orchestrations.length = 30;
    for (const st of subtasks) {
      manifest.studioConversations.push({ productId: st.productId, conversationId: st.conversationId, title: st.title, studioUrl: st.studioUrl });
    }
    manifest.updatedAt = new Date().toISOString();
    writeJsonAtomic(manifestPath, manifest);

    this.runs.unshift(orch);
    if (this.runs.length > this.maxRuns) this.runs.length = this.maxRuns;
    this._save();

    this._notifyUpdate(orch, onUpdate);
    this._executeOrchestrationWaves(orch, { project, manifestPath, requestAlliance, allianceGroupId, onUpdate, isResume: false });

    return { ok: true, orchestration: orch, project };
  }
}
