import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDataDir } from './config.mjs';

export const GLOBAL_WORKFLOW_KEY = '__global__';

export const WORKFLOW_PRESETS = [
  {
    id: 'hardware-optimal',
    name: '⚡ Tối ưu phần cứng tự động',
    description: 'Tự cân bằng tải theo VRAM, RAM, CPU và nhiệt độ từng máy; ưu tiên model đang nạp để tránh reload chậm.',
    hardwarePolicy: {
      mode: 'auto',
      maxParallelTotal: 4,
      maxParallelPerGpuNode: 1,
      minFreeVramGb: 1.0,
      thermalThrottleTempC: 85,
      preferLoadedModel: true,
      allowCloudFallback: true
    },
    fileLocking: true,
    autoReviewStage: false,
    autoVerify: true,
    maxRetries: 1
  },
  {
    id: 'parallel-gpu-swarm',
    name: '🚀 Song song tối đa đa máy GPU',
    description: 'Ưu tiên máy có GPU/VRAM lớn, chạy nhiều wave song song trên nhiều máy cùng lúc, khóa file chống xung đột.',
    hardwarePolicy: {
      mode: 'gpu-vram-first',
      maxParallelTotal: 6,
      maxParallelPerGpuNode: 2,
      minFreeVramGb: 1.0,
      thermalThrottleTempC: 85,
      preferLoadedModel: true,
      allowCloudFallback: true
    },
    fileLocking: true,
    autoReviewStage: false,
    autoVerify: true,
    maxRetries: 1
  },
  {
    id: 'low-vram-sequential',
    name: '🧊 Tiết kiệm VRAM / Máy yếu',
    description: 'Chạy tuần tự từng bước (1 việc/lượt) để tránh tràn VRAM, giảm nhiệt độ và tiết kiệm RAM trên máy cấu hình vừa.',
    hardwarePolicy: {
      mode: 'resource-saver',
      maxParallelTotal: 1,
      maxParallelPerGpuNode: 1,
      minFreeVramGb: 0.5,
      thermalThrottleTempC: 80,
      preferLoadedModel: true,
      allowCloudFallback: true
    },
    fileLocking: true,
    autoReviewStage: false,
    autoVerify: true,
    maxRetries: 1
  },
  {
    id: 'code-review-verify',
    name: '🛡️ Code → Review → Test (Chất lượng cao)',
    description: 'Thêm bước Review soát lỗi/bảo mật trước khi đồng bộ và tự chạy kiểm thử xác minh (Verify) sau khi sửa code.',
    hardwarePolicy: {
      mode: 'quality-first',
      maxParallelTotal: 3,
      maxParallelPerGpuNode: 1,
      minFreeVramGb: 1.0,
      thermalThrottleTempC: 85,
      preferLoadedModel: true,
      allowCloudFallback: true
    },
    fileLocking: true,
    autoReviewStage: true,
    autoVerify: true,
    maxRetries: 2
  },
  {
    id: 'hybrid-local-cloud',
    name: '☁️ Hybrid Local GPU + Cloud API',
    description: 'Giao các bước lập kế hoạch/review nặng cho Cloud API hoặc CLI xoay vòng, còn việc code/test cục bộ chạy trên Local GPU.',
    hardwarePolicy: {
      mode: 'cloud-first',
      maxParallelTotal: 4,
      maxParallelPerGpuNode: 1,
      minFreeVramGb: 1.0,
      thermalThrottleTempC: 85,
      preferLoadedModel: true,
      allowCloudFallback: true
    },
    fileLocking: true,
    autoReviewStage: true,
    autoVerify: true,
    maxRetries: 1
  },
  {
    id: 'research-synthesis',
    name: '🔎 Nghiên cứu song song & Tổng hợp',
    description: 'Chạy nhanh nhiều luồng khảo sát/tra cứu song song không cần khóa file hay verify build.',
    hardwarePolicy: {
      mode: 'speed-first',
      maxParallelTotal: 4,
      maxParallelPerGpuNode: 1,
      minFreeVramGb: 0.5,
      thermalThrottleTempC: 85,
      preferLoadedModel: true,
      allowCloudFallback: true
    },
    fileLocking: false,
    autoReviewStage: false,
    autoVerify: false,
    maxRetries: 1
  }
];

export const DEFAULT_STAGES = [
  {
    id: 'planner',
    label: 'Phân tích & Lập DAG',
    role: 'planner',
    enabled: true,
    preferredNodeId: 'auto',
    preferredEngine: 'auto',
    preferredModel: '',
    parallel: false
  },
  {
    id: 'researcher',
    label: 'Khảo sát & Đọc ngữ cảnh',
    role: 'researcher',
    enabled: true,
    preferredNodeId: 'auto',
    preferredEngine: 'auto',
    preferredModel: '',
    parallel: true
  },
  {
    id: 'coder',
    label: 'Triển khai / Sửa code song song',
    role: 'coder',
    enabled: true,
    preferredNodeId: 'auto',
    preferredEngine: 'auto',
    preferredModel: '',
    parallel: true
  },
  {
    id: 'reviewer',
    label: 'Review lỗi & Bảo mật',
    role: 'reviewer',
    enabled: false,
    preferredNodeId: 'auto',
    preferredEngine: 'auto',
    preferredModel: '',
    parallel: false
  },
  {
    id: 'tester',
    label: 'Xác minh & Chạy Test (Verify)',
    role: 'tester',
    enabled: true,
    preferredNodeId: 'auto',
    preferredEngine: 'auto',
    preferredModel: '',
    parallel: false
  }
];

function getPresetById(presetId) {
  return WORKFLOW_PRESETS.find((p) => p.id === presetId) || WORKFLOW_PRESETS[0];
}

function sanitizeHardwarePolicy(raw, fallback) {
  const base = fallback || WORKFLOW_PRESETS[0].hardwarePolicy;
  const src = raw && typeof raw === 'object' ? raw : {};
  const validModes = new Set(['auto', 'gpu-vram-first', 'resource-saver', 'quality-first', 'cloud-first', 'speed-first', 'manual']);
  const mode = validModes.has(String(src.mode || '')) ? String(src.mode) : base.mode;
  const maxParallelTotal = Math.max(1, Math.min(12, Math.round(Number(src.maxParallelTotal ?? base.maxParallelTotal) || 4)));
  const maxParallelPerGpuNode = Math.max(1, Math.min(4, Math.round(Number(src.maxParallelPerGpuNode ?? base.maxParallelPerGpuNode) || 1)));
  const minFreeVramGb = Math.max(0, Math.min(64, Number(src.minFreeVramGb ?? base.minFreeVramGb ?? 1.0) || 0));
  const thermalThrottleTempC = Math.max(60, Math.min(105, Math.round(Number(src.thermalThrottleTempC ?? base.thermalThrottleTempC) || 85)));
  return {
    mode,
    maxParallelTotal,
    maxParallelPerGpuNode,
    minFreeVramGb,
    thermalThrottleTempC,
    preferLoadedModel: typeof src.preferLoadedModel === 'boolean' ? src.preferLoadedModel : Boolean(base.preferLoadedModel),
    allowCloudFallback: typeof src.allowCloudFallback === 'boolean' ? src.allowCloudFallback : Boolean(base.allowCloudFallback)
  };
}

function sanitizeStages(rawStages, fallbackStages = DEFAULT_STAGES) {
  const srcList = Array.isArray(rawStages) ? rawStages : [];
  const byId = new Map();
  for (const item of srcList) {
    if (item && item.id) byId.set(String(item.id), item);
  }
  return fallbackStages.map((def) => {
    const custom = byId.get(def.id) || {};
    return {
      id: def.id,
      label: String(custom.label || def.label).trim().slice(0, 80) || def.label,
      role: def.role,
      enabled: typeof custom.enabled === 'boolean' ? custom.enabled : def.enabled,
      preferredNodeId: String(custom.preferredNodeId || def.preferredNodeId || 'auto').trim() || 'auto',
      preferredEngine: String(custom.preferredEngine || def.preferredEngine || 'auto').trim() || 'auto',
      preferredModel: String(custom.preferredModel || def.preferredModel || '').trim().slice(0, 100),
      parallel: typeof custom.parallel === 'boolean' ? custom.parallel : def.parallel
    };
  });
}

export function buildDefaultWorkflowProfile(presetId = 'hardware-optimal', projectKey = GLOBAL_WORKFLOW_KEY, projectName = '') {
  const preset = getPresetById(presetId);
  const stages = DEFAULT_STAGES.map((st) => {
    if (st.id === 'reviewer') return { ...st, enabled: Boolean(preset.autoReviewStage) };
    if (st.id === 'tester') return { ...st, enabled: Boolean(preset.autoVerify) };
    return { ...st };
  });
  return {
    projectKey,
    projectName: String(projectName || (projectKey === GLOBAL_WORKFLOW_KEY ? 'Mặc định toàn hệ thống' : projectKey)),
    presetId: preset.id,
    name: preset.name,
    hardwarePolicy: { ...preset.hardwarePolicy },
    stages,
    fileLocking: Boolean(preset.fileLocking),
    autoReviewStage: Boolean(preset.autoReviewStage),
    autoVerify: Boolean(preset.autoVerify),
    verifyCommand: '',
    maxRetries: Number(preset.maxRetries) || 1,
    customInstructions: '',
    updatedAt: new Date().toISOString()
  };
}

function extractNodeHardwareStats(node) {
  const tel = node?.telemetry || {};
  const vramTotal = Number(tel.gpu?.vramTotalGb ?? node?.gpu?.vramGb ?? node?.vramGb) || 0;
  const vramUsed = Number(tel.gpu?.vramUsedGb ?? node?.ollama?.loadedModels?.[0]?.vramGb) || 0;
  const freeVramGb = Math.max(0, Math.round((vramTotal - vramUsed) * 10) / 10);
  const ramTotal = Number(tel.ramTotalGb ?? node?.ram?.totalGb ?? node?.ramGb) || 0;
  const ramUsed = Number(tel.ramUsedGb ?? node?.ram?.usedGb) || 0;
  const freeRamGb = ramTotal > 0 ? Math.max(0, Math.round((ramTotal - ramUsed) * 10) / 10) : 0;
  const cpuPercent = tel.cpuPercent != null ? Number(tel.cpuPercent) : null;
  const gpuTempC = tel.gpu?.tempC != null ? Number(tel.gpu.tempC) : null;
  const cpuTempC = tel.cpuTempC != null ? Number(tel.cpuTempC) : null;
  const maxTempC = Math.max(gpuTempC || 0, cpuTempC || 0);
  return {
    vramTotal,
    vramUsed,
    freeVramGb,
    ramTotal,
    freeRamGb,
    cpuPercent,
    maxTempC
  };
}

export function scoreNodeForSubtask(node, subtask = {}, hardwarePolicy = {}, activeLoadByNode = {}) {
  const policy = sanitizeHardwarePolicy(hardwarePolicy);
  const hw = extractNodeHardwareStats(node);
  const activeLoad = Number(activeLoadByNode?.[node.nodeId]) || 0;
  const reasons = [];
  let score = 30;

  const isMobile = node.deviceType === 'mobile' || node.platform === 'android';
  if (isMobile && subtask.engine !== 'android-agent') {
    return {
      nodeId: node.nodeId,
      nodeName: node.nodeName || node.nodeId,
      score: -100,
      reason: 'Thiết bị Android không chạy worker PC',
      vramGb: 0,
      ramGb: hw.ramTotal,
      activeLoad
    };
  }

  const isLocalAi = !subtask.engine || subtask.engine === 'local-ai';
  const ollamaAvailable = Boolean(node.ollamaAvailable ?? node.ollama?.available);
  if (isLocalAi && !ollamaAvailable) {
    score -= 80;
    reasons.push('Ollama tắt');
  } else if (isLocalAi && ollamaAvailable) {
    score += 20;
  }

  // VRAM scoring (Exo-inspired VRAM-first allocation)
  const vramWeight = policy.mode === 'gpu-vram-first' ? 3.5 : policy.mode === 'resource-saver' ? 1.5 : 2.5;
  score += Math.min(45, hw.freeVramGb * vramWeight);
  if (hw.vramTotal > 0) {
    reasons.push(`${hw.freeVramGb}/${hw.vramTotal}GB VRAM`);
  }
  if (isLocalAi && hw.vramTotal > 0 && hw.freeVramGb < policy.minFreeVramGb) {
    score -= 25;
    reasons.push('VRAM trống thấp');
  }

  // RAM & CPU pressure
  score += Math.min(12, hw.ramTotal * 0.25);
  if (hw.cpuPercent != null && hw.cpuPercent >= 85) {
    score -= 15;
    reasons.push(`CPU ${hw.cpuPercent}%`);
  }

  // Thermal throttle guard
  if (hw.maxTempC > 0 && hw.maxTempC >= policy.thermalThrottleTempC) {
    score -= 35;
    reasons.push(`Nhiệt cao ${hw.maxTempC}°C`);
  }

  // Active wave concurrency cap / GPU load spreading
  if (activeLoad >= policy.maxParallelPerGpuNode) {
    score -= 60;
    reasons.push(`Đang gánh ${activeLoad} việc`);
  } else if (activeLoad > 0) {
    score -= activeLoad * 18;
  } else {
    score += 10;
    reasons.push('Đang rảnh');
  }

  if (node.busy) {
    score -= 25;
    reasons.push('Đang bận');
  }

  // Prefer node with model already loaded in VRAM to avoid cold model swap
  const modelsList = Array.isArray(node.models)
    ? node.models
    : (node.ollama?.models || []).map((m) => m.name);
  const activeModel = String(node.activeModel || node.ollama?.loadedModels?.[0]?.name || '').trim();
  if (policy.preferLoadedModel && isLocalAi && activeModel) {
    const requestedModel = String(subtask.model || '').trim();
    if (!requestedModel || activeModel === requestedModel || activeModel.startsWith(requestedModel)) {
      score += 15;
      reasons.push(`Sẵn model ${activeModel}`);
    } else if (modelsList.includes(requestedModel)) {
      score += 6;
    }
  }

  // Role affinity
  const subRole = String(subtask.role || '').toLowerCase();
  const nodeRole = String(node.aiRole || 'auto').toLowerCase();
  if (subRole && nodeRole && nodeRole !== 'auto' && subRole.includes(nodeRole)) {
    score += 12;
    reasons.push(`Đúng vai trò ${nodeRole}`);
  }

  return {
    nodeId: node.nodeId,
    nodeName: node.nodeName || node.nodeId,
    score: Math.round(score * 10) / 10,
    reason: reasons.slice(0, 4).join(' • '),
    vramGb: hw.vramTotal,
    ramGb: hw.ramTotal,
    activeLoad
  };
}

function normalizeFilePath(p) {
  return String(p || '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase();
}

export function buildExecutionWaves(subtasks = [], options = {}) {
  const list = Array.isArray(subtasks) ? subtasks.filter(Boolean) : [];
  if (list.length === 0) return [];

  const fileLocking = options.fileLocking !== false;
  const maxParallelTotal = Math.max(1, Math.min(12, Number(options.maxParallelTotal) || 4));
  const maxParallelPerGpuNode = Math.max(1, Math.min(4, Number(options.maxParallelPerGpuNode) || 1));

  const byId = new Map();
  const order = [];
  for (let i = 0; i < list.length; i++) {
    const sub = list[i];
    const baseId = String(sub.id ?? '').trim() || `sub-${i + 1}`;
    let id = baseId;
    let dupIdx = 2;
    while (byId.has(id)) {
      id = `${baseId}-${dupIdx}`;
      dupIdx += 1;
    }
    byId.set(id, { ...sub, id });
    order.push(id);
  }

  const remaining = new Set(order);
  const completed = new Set();
  const waves = [];

  while (remaining.size > 0) {
    // 1. Collect all subtasks whose valid deps are already completed
    let readyIds = [];
    for (const id of order) {
      if (!remaining.has(id)) continue;
      const sub = byId.get(id);
      const validDeps = (Array.isArray(sub.deps) ? sub.deps : [])
        .map((d) => String(d ?? '').trim())
        .filter((d) => d && byId.has(d) && d !== id);
      if (validDeps.every((d) => completed.has(d))) {
        readyIds.push(id);
      }
    }

    // Break dependency cycle deterministically if no subtask has satisfied deps
    if (readyIds.length === 0) {
      const nextId = order.find((id) => remaining.has(id));
      if (nextId) readyIds = [nextId];
    }

    // 2. Pack current wave respecting file locks, per-GPU-node load cap, and maxParallelTotal
    const waveSubs = [];
    const waveFileLocks = new Set();
    const gpuLoadInWave = new Map();

    for (const id of readyIds) {
      if (waveSubs.length >= maxParallelTotal) break;
      const sub = byId.get(id);
      const files = Array.isArray(sub.targetFiles) ? sub.targetFiles.map(normalizeFilePath).filter(Boolean) : [];

      if (fileLocking && files.some((f) => waveFileLocks.has(f))) {
        continue;
      }

      const eng = String(sub.engine || 'local-ai');
      const isGpuTask = eng === 'local-ai' || eng === 'auto-rotate';
      const nid = String(sub.targetNodeId || '');
      if (isGpuTask && nid) {
        const curLoad = gpuLoadInWave.get(nid) || 0;
        if (curLoad >= maxParallelPerGpuNode && waveSubs.length > 0) {
          continue;
        }
        gpuLoadInWave.set(nid, curLoad + 1);
      }

      for (const f of files) waveFileLocks.add(f);
      waveSubs.push(sub);
    }

    // Safety fallback: guarantee forward progress even if single item has conflicts
    if (waveSubs.length === 0 && readyIds.length > 0) {
      const fallbackSub = byId.get(readyIds[0]);
      for (const f of (fallbackSub.targetFiles || []).map(normalizeFilePath).filter(Boolean)) {
        waveFileLocks.add(f);
      }
      waveSubs.push(fallbackSub);
    }

    for (const sub of waveSubs) {
      remaining.delete(sub.id);
      completed.add(sub.id);
    }

    waves.push({
      waveIndex: waves.length + 1,
      subtaskIds: waveSubs.map((s) => s.id),
      subtasks: waveSubs,
      fileLocks: Array.from(waveFileLocks)
    });
  }

  return waves;
}

export function generateHardwareRecommendation(nodes = []) {
  const onlineDesktops = (Array.isArray(nodes) ? nodes : []).filter(
    (n) => n && n.online && n.platform !== 'android' && n.deviceType !== 'mobile'
  );

  let gpuNodes = 0;
  let strongGpuNodes = 0;
  let totalVramGb = 0;
  let maxSingleVramGb = 0;
  let totalRamGb = 0;
  let hotNodes = 0;

  for (const n of onlineDesktops) {
    const hw = extractNodeHardwareStats(n);
    totalRamGb += hw.ramTotal;
    if (hw.vramTotal > 0) {
      gpuNodes++;
      totalVramGb += hw.vramTotal;
      if (hw.vramTotal > maxSingleVramGb) maxSingleVramGb = hw.vramTotal;
      if (hw.vramTotal >= 6) strongGpuNodes++;
    }
    if (hw.maxTempC >= 82) hotNodes++;
  }

  totalVramGb = Math.round(totalVramGb * 10) / 10;
  totalRamGb = Math.round(totalRamGb * 10) / 10;

  let recommendedPresetId = 'hardware-optimal';
  let suggestedMaxParallel = Math.max(1, Math.min(4, onlineDesktops.length || 1));
  let suggestedPerGpu = 1;
  let summary = '';

  if (onlineDesktops.length <= 1 && maxSingleVramGb > 0 && maxSingleVramGb <= 4) {
    recommendedPresetId = 'low-vram-sequential';
    suggestedMaxParallel = 1;
    summary = `Cụm hiện có 1 máy GPU ${maxSingleVramGb} GB VRAM — khuyên dùng chế độ Tiết kiệm VRAM (1 việc/lượt) để tránh tràn bộ nhớ GPU.`;
  } else if (strongGpuNodes >= 2 || (gpuNodes >= 2 && totalVramGb >= 10)) {
    recommendedPresetId = 'parallel-gpu-swarm';
    suggestedMaxParallel = Math.min(6, Math.max(2, gpuNodes + 1));
    summary = `Phát hiện ${gpuNodes} máy có GPU (tổng ${totalVramGb} GB VRAM) — khuyên dùng Song song đa máy GPU (${suggestedMaxParallel} luồng, tối đa 1 tác vụ GPU/máy mỗi lượt).`;
  } else if (onlineDesktops.length >= 2) {
    recommendedPresetId = 'hardware-optimal';
    suggestedMaxParallel = Math.min(4, onlineDesktops.length);
    summary = `Cụm có ${onlineDesktops.length} máy tính (${totalRamGb} GB RAM, ${totalVramGb} GB VRAM) — chế độ Tối ưu phần cứng tự động cân bằng tải phù hợp nhất.`;
  } else {
    recommendedPresetId = 'hardware-optimal';
    suggestedMaxParallel = 2;
    summary = `Đang có ${onlineDesktops.length} máy online (${totalRamGb} GB RAM, ${totalVramGb} GB VRAM).`;
  }

  if (hotNodes > 0) {
    summary += ` ⚠️ Có ${hotNodes} máy nhiệt độ ≥ 82°C, ưu tiên điều phối sang máy mát hơn.`;
  }

  return {
    recommendedPresetId,
    suggestedMaxParallel,
    suggestedPerGpu,
    onlineDesktopCount: onlineDesktops.length,
    gpuNodes,
    totalVramGb,
    maxSingleVramGb,
    totalRamGb,
    hotNodes,
    summary
  };
}

export class WorkflowEngine {
  constructor({ dataDir = DATA_DIR, getConfig = null } = {}) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'workflows.config.json');
    this.getConfig = getConfig;
    this.state = this.load();
  }

  load() {
    try {
      ensureDataDir(this.getConfig ? this.getConfig() : null);
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const profiles = parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {};
          return { profiles };
        }
      }
    } catch {
      // fall back to defaults
    }
    return { profiles: { [GLOBAL_WORKFLOW_KEY]: buildDefaultWorkflowProfile('hardware-optimal', GLOBAL_WORKFLOW_KEY) } };
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // ignore write error
    }
  }

  getGlobalProfile() {
    const raw = this.state.profiles?.[GLOBAL_WORKFLOW_KEY];
    if (!raw) {
      const def = buildDefaultWorkflowProfile('hardware-optimal', GLOBAL_WORKFLOW_KEY);
      this.state.profiles[GLOBAL_WORKFLOW_KEY] = def;
      return def;
    }
    return this.mergeProfile(GLOBAL_WORKFLOW_KEY, raw, buildDefaultWorkflowProfile('hardware-optimal', GLOBAL_WORKFLOW_KEY));
  }

  mergeProfile(projectKey, raw, baseProfile) {
    const preset = getPresetById(raw?.presetId || baseProfile.presetId);
    const stages = sanitizeStages(raw?.stages, baseProfile.stages);
    const revStage = stages.find((s) => s.id === 'reviewer');
    const testStage = stages.find((s) => s.id === 'tester');
    const autoReviewStage = typeof raw?.autoReviewStage === 'boolean'
      ? raw.autoReviewStage
      : (revStage ? revStage.enabled : baseProfile.autoReviewStage);
    const autoVerify = typeof raw?.autoVerify === 'boolean'
      ? raw.autoVerify
      : (testStage ? testStage.enabled : baseProfile.autoVerify);

    return {
      projectKey,
      projectName: String(raw?.projectName || baseProfile.projectName || projectKey),
      presetId: preset.id,
      name: String(raw?.name || preset.name).trim() || preset.name,
      hardwarePolicy: sanitizeHardwarePolicy(raw?.hardwarePolicy, baseProfile.hardwarePolicy),
      stages: stages.map((st) => {
        if (st.id === 'reviewer') return { ...st, enabled: autoReviewStage };
        if (st.id === 'tester') return { ...st, enabled: autoVerify };
        return st;
      }),
      fileLocking: typeof raw?.fileLocking === 'boolean' ? raw.fileLocking : Boolean(baseProfile.fileLocking),
      autoReviewStage,
      autoVerify,
      verifyCommand: String(raw?.verifyCommand ?? baseProfile.verifyCommand ?? '').trim().slice(0, 300),
      maxRetries: Math.max(0, Math.min(3, Math.round(Number(raw?.maxRetries ?? baseProfile.maxRetries ?? 1) || 0))),
      customInstructions: String(raw?.customInstructions ?? baseProfile.customInstructions ?? '').trim().slice(0, 2000),
      isCustomOverride: projectKey !== GLOBAL_WORKFLOW_KEY && Boolean(this.state.profiles?.[projectKey]),
      updatedAt: raw?.updatedAt || new Date().toISOString()
    };
  }

  getProfile(projectKey = GLOBAL_WORKFLOW_KEY) {
    const cleanKey = String(projectKey || '').trim() || GLOBAL_WORKFLOW_KEY;
    const globalProf = this.getGlobalProfile();
    if (cleanKey === GLOBAL_WORKFLOW_KEY) return globalProf;
    const stored = this.state.profiles?.[cleanKey];
    if (!stored) {
      return {
        ...globalProf,
        projectKey: cleanKey,
        projectName: cleanKey,
        isCustomOverride: false
      };
    }
    return this.mergeProfile(cleanKey, stored, globalProf);
  }

  saveProfile(projectKey = GLOBAL_WORKFLOW_KEY, patch = {}) {
    const cleanKey = String(projectKey || '').trim() || GLOBAL_WORKFLOW_KEY;
    const current = this.getProfile(cleanKey);
    const preset = patch.presetId && patch.presetId !== current.presetId
      ? getPresetById(patch.presetId)
      : null;

    const mergedRaw = {
      ...current,
      ...patch,
      presetId: preset ? preset.id : (patch.presetId || current.presetId),
      name: patch.name || (preset ? preset.name : current.name),
      hardwarePolicy: patch.hardwarePolicy
        ? { ...current.hardwarePolicy, ...patch.hardwarePolicy }
        : (preset ? { ...preset.hardwarePolicy } : current.hardwarePolicy),
      updatedAt: new Date().toISOString()
    };
    const next = this.mergeProfile(cleanKey, mergedRaw, current);
    next.isCustomOverride = cleanKey !== GLOBAL_WORKFLOW_KEY;
    if (!this.state.profiles) this.state.profiles = {};
    this.state.profiles[cleanKey] = next;
    this.persist();
    return next;
  }

  applyPreset(projectKey = GLOBAL_WORKFLOW_KEY, presetId = 'hardware-optimal', { projectName = '', nodes = [] } = {}) {
    const cleanKey = String(projectKey || '').trim() || GLOBAL_WORKFLOW_KEY;
    if (presetId === 'auto-optimize') {
      const rec = generateHardwareRecommendation(nodes);
      const base = buildDefaultWorkflowProfile(rec.recommendedPresetId, cleanKey, projectName);
      base.hardwarePolicy.maxParallelTotal = rec.suggestedMaxParallel;
      base.hardwarePolicy.maxParallelPerGpuNode = rec.suggestedPerGpu;
      if (!this.state.profiles) this.state.profiles = {};
      this.state.profiles[cleanKey] = base;
      this.persist();
      return { profile: base, recommendation: rec };
    }
    const base = buildDefaultWorkflowProfile(presetId, cleanKey, projectName);
    if (!this.state.profiles) this.state.profiles = {};
    this.state.profiles[cleanKey] = base;
    this.persist();
    return { profile: base, recommendation: null };
  }

  resetProfile(projectKey = GLOBAL_WORKFLOW_KEY) {
    const cleanKey = String(projectKey || '').trim() || GLOBAL_WORKFLOW_KEY;
    if (cleanKey === GLOBAL_WORKFLOW_KEY) {
      const def = buildDefaultWorkflowProfile('hardware-optimal', GLOBAL_WORKFLOW_KEY);
      this.state.profiles[GLOBAL_WORKFLOW_KEY] = def;
      this.persist();
      return def;
    }
    if (this.state.profiles && this.state.profiles[cleanKey]) {
      delete this.state.profiles[cleanKey];
      this.persist();
    }
    return this.getProfile(cleanKey);
  }

  getOverview({ nodes = [], jobs = [], activeSwarmId = '', quotaGraph = null, dailyTasksState = null, liveMatrix = null } = {}) {
    const globalProfile = this.getGlobalProfile();
    const projects = [];
    for (const n of nodes || []) {
      for (const p of n?.projects || []) {
        const key = `${n.nodeId}::${p.id}`;
        const prof = this.getProfile(key);
        projects.push({
          projectKey: key,
          hostNodeId: n.nodeId,
          hostNodeName: n.nodeName || n.nodeId,
          projectId: p.id,
          projectName: p.name,
          projectPath: p.path || '',
          online: Boolean(n.online),
          presetId: prof.presetId,
          presetName: prof.name,
          isCustomOverride: Boolean(prof.isCustomOverride)
        });
      }
    }

    const profiles = {
      [GLOBAL_WORKFLOW_KEY]: globalProfile
    };
    for (const [k, v] of Object.entries(this.state.profiles || {})) {
      if (k !== GLOBAL_WORKFLOW_KEY && v) {
        profiles[k] = this.mergeProfile(k, v, globalProfile);
      }
    }

    const allJobs = Array.isArray(jobs) ? jobs : [];
    const activeJobs = allJobs.filter((j) => j && ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j.status));
    const recentJobs = allJobs.slice(0, 20);

    const matrixMap = new Map(((liveMatrix && liveMatrix.nodes) || []).map((m) => [m.nodeId, m]));
    const localAiNodes = (nodes || [])
      .filter((n) => n && n.platform !== 'android' && n.deviceType !== 'mobile')
      .map((n) => {
        const mx = matrixMap.get(n.nodeId);
        const hw = extractNodeHardwareStats(n);
        const clis = Object.values(n.agents || {}).filter((a) => a && a.available).map((a) => a.id);
        const activeModel = n.activeModel || n.ollama?.loadedModels?.[0]?.name || n.ollama?.models?.[0]?.name || '';
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName || n.nodeId,
          online: Boolean(n.online),
          gpu: n.gpu?.name || 'CPU',
          vramGb: hw.vramTotal,
          freeVramGb: hw.freeVramGb,
          ramGb: hw.ramTotal,
          ollamaAvailable: Boolean(n.ollama?.available),
          modelsCount: (n.ollama?.models || []).length,
          activeModel,
          clis,
          state: !n.online ? 'offline' : (mx?.state || (n.busy ? 'running' : 'idle')),
          actionLabel: mx?.actionLabel || (n.online ? 'Đang rảnh — Chờ lệnh' : 'Offline')
        };
      });

    return {
      ok: true,
      activeSwarmId,
      presets: WORKFLOW_PRESETS,
      defaultStages: DEFAULT_STAGES,
      globalProfile,
      profiles,
      projects,
      hardwareRecommendation: generateHardwareRecommendation(nodes),
      activeJobs,
      recentJobs,
      localAiNodes,
      quotaGraph,
      dailyTasksState
    };
  }
}
