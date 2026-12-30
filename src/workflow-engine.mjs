import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  inspectNodeComputeProfile,
  summarizeClusterCompute,
  buildCapabilityStages,
  estimateModelTierScore
} from './routing/index.mjs';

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
    autoReviewStage: true,
    autoVerify: true,
    maxRetries: 1
  },
  {
    id: 'parallel-gpu-swarm',
    name: '🚀 Song song tối đa GPU/Splash',
    description: 'Ưu tiên máy có GPU/VRAM lớn & Apple Silicon Splash (2–4 luồng/máy theo max_concurrency thật), khóa file chống xung đột.',
    hardwarePolicy: {
      mode: 'gpu-vram-first',
      maxParallelTotal: 8,
      maxParallelPerGpuNode: 4,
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
    enabled: true,
    preferredNodeId: 'auto',
    preferredEngine: 'auto',
    preferredModel: '',
    parallel: false,
    crossNodeReview: true,
    swarmShield: true,
    capabilityHint: 'Cross-review node khác + swarm-shield'
  },
  {
    id: 'tester',
    label: 'Xác minh & Chạy Test (Verify)',
    role: 'tester',
    enabled: true,
    preferredNodeId: 'auto',
    preferredEngine: 'shell',
    preferredModel: '',
    parallel: false,
    gpuRequired: false,
    capabilityHint: 'shell thuần CPU (không chiếm GPU)'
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
  const cp = inspectNodeComputeProfile(node);
  const activeLoad = Number(activeLoadByNode?.[node.nodeId]) || cp.inFlight || 0;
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

  const subEngine = String(subtask.engine || 'local-ai').toLowerCase();
  const subRole = String(subtask.role || '').toLowerCase();
  const isShellTask = subEngine === 'shell';
  const isLocalAi = !isShellTask && ['local-ai', 'splash', 'omlx', 'tunlink-builtin', 'strata', 'auto'].includes(subEngine);
  const hasAnyLocalEngine = cp.ollamaAvailable || cp.splashActive || cp.omlxActive || cp.builtinActive || Boolean(node.strataAvailable);

  if (isShellTask) {
    score += 25;
    reasons.push('CPU/shell (không chiếm GPU)');
  } else if (isLocalAi && !hasAnyLocalEngine) {
    score -= 80;
    reasons.push('Chưa bật engine Local AI');
  } else if (isLocalAi && hasAnyLocalEngine) {
    score += 20;
    if (cp.isAppleSilicon && (cp.splashActive || cp.omlxActive)) {
      score += 18;
      reasons.push(`Apple Silicon ${cp.primaryEngine} (${cp.unifiedRamTotalGb}GB Unified)`);
    }
    const allModels = Array.isArray(cp.activeModels) ? cp.activeModels : [];
    const nonUtilModels = allModels.filter((m) => !/(embed|rerank|bge-|ocr|whisper|tts)/i.test(String(m)));
    const tierModels = nonUtilModels.length > 0 ? nonUtilModels : allModels;
    let bestTier = 0;
    for (const m of tierModels) {
      const t = estimateModelTierScore(m);
      if (t > bestTier) bestTier = t;
    }
    if (bestTier > 0) {
      score += Math.min(45, Math.round(bestTier * 0.25));
    }
  }

  // Embed/OCR/CPU (<=4GB VRAM) role routing
  if (!isShellTask && cp.primaryRole === 'embed/ocr/cpu') {
    if (subRole.includes('research') || subRole.includes('embed') || subRole.includes('ocr')) {
      score += 20;
      reasons.push('Vai trò embed/ocr/cpu');
    } else if (subRole.includes('coder') || subRole.includes('planner') || subRole.includes('code')) {
      score -= 45;
      reasons.push('GPU ≤4GB (chỉ embed/ocr)');
    }
  }

  // Cross-review bonus: prefer a different node than coderNodeId
  if (subRole.includes('review') && subtask.coderNodeId && node.nodeId !== subtask.coderNodeId) {
    score += 25;
    reasons.push('Cross-review node khác');
  }

  // VRAM / Unified RAM scoring
  const effFreeMemGb = cp.isAppleSilicon ? cp.unifiedRamFreeGb : (cp.dedicatedVramFreeGb || hw.freeVramGb);
  const effTotMemGb = cp.isAppleSilicon ? cp.unifiedRamTotalGb : (cp.maxSlotVramGb || hw.vramTotal);
  const vramWeight = policy.mode === 'gpu-vram-first' ? 3.5 : policy.mode === 'resource-saver' ? 1.5 : 2.5;
  if (!isShellTask) {
    score += Math.min(45, effFreeMemGb * vramWeight);
    if (effTotMemGb > 0) {
      reasons.push(cp.isAppleSilicon
        ? `${effFreeMemGb}/${effTotMemGb}GB Unified`
        : `${cp.dedicatedVramFreeGb || hw.freeVramGb}/${cp.maxSlotVramGb || hw.vramTotal}GB slot`);
    }
    if (isLocalAi && effTotMemGb > 0 && effFreeMemGb < policy.minFreeVramGb) {
      score -= 25;
      reasons.push('Bộ nhớ trống thấp');
    }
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

  // Real concurrency cap (Apple Silicon Splash allows 2–4 streams/node)
  const nodeCap = Math.max(1, Math.min(policy.maxParallelPerGpuNode, cp.maxConcurrency || 1));
  if (!isShellTask && activeLoad >= nodeCap) {
    score -= 60;
    reasons.push(`Đang gánh ${activeLoad}/${nodeCap} luồng`);
  } else if (activeLoad > 0) {
    score -= activeLoad * 12;
  } else {
    score += 10;
    reasons.push('Đang rảnh');
  }

  if (node.busy && activeLoad >= nodeCap) {
    score -= 25;
    reasons.push('Đang bận');
  }

  // Prefer node with model already loaded in memory to avoid cold model swap
  const activeModel = cp.activeModels[0] || String(node.activeModel || node.ollama?.loadedModels?.[0]?.name || '').trim();
  if (policy.preferLoadedModel && isLocalAi && activeModel) {
    const requestedModel = String(subtask.model || '').trim();
    if (!requestedModel || activeModel === requestedModel || activeModel.startsWith(requestedModel)) {
      score += 15;
      reasons.push(`Sẵn model ${activeModel}`);
    } else if (cp.activeModels.includes(requestedModel)) {
      score += 6;
    }
  }

  // Role affinity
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
    vramGb: cp.isAppleSilicon ? cp.unifiedRamTotalGb : cp.maxSlotVramGb || hw.vramTotal,
    ramGb: hw.ramTotal,
    maxConcurrency: cp.maxConcurrency,
    primaryRole: cp.primaryRole,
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
      const isGpuTask = ['local-ai', 'auto-rotate', 'splash', 'omlx', 'tunlink-builtin', 'strata'].includes(eng);
      const nid = String(sub.targetNodeId || '');
      if (isGpuTask && nid) {
        const curLoad = gpuLoadInWave.get(nid) || 0;
        const perNodeCap = Number(options.nodeConcurrencyMap?.[nid] ?? sub.maxNodeConcurrency) || maxParallelPerGpuNode;
        const effCap = Math.max(1, Math.min(4, perNodeCap));
        if (curLoad >= effCap && waveSubs.length > 0) {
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
  return summarizeClusterCompute(nodes);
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
      atomicWriteFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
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

  getOverview({ nodes = [], jobs = [], activeSwarmId = '', quotaGraph = null, dailyTasksState = null, liveMatrix = null, orchestratorBrain = null, contextOptimizer = null } = {}) {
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
        const cp = inspectNodeComputeProfile(n);
        const clis = Object.values(n.agents || {}).filter((a) => a && a.available).map((a) => a.id);
        const activeModel = cp.activeModels[0] || n.activeModel || n.ollama?.loadedModels?.[0]?.name || n.ollama?.models?.[0]?.name || '';
        const liveTps = Number(mx?.tok_per_sec ?? cp.tokPerSec);
        const avgTps = Number(mx?.avg_tok_per_sec ?? cp.avgTokPerSec);
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName || n.nodeId,
          online: Boolean(n.online),
          platform: n.platform,
          gpu: cp.isAppleSilicon ? (n.gpu?.name || 'Apple Silicon Unified RAM') : (n.gpu?.name || 'CPU'),
          isAppleSilicon: cp.isAppleSilicon,
          unifiedRamGb: cp.unifiedRamTotalGb,
          freeUnifiedRamGb: cp.unifiedRamFreeGb,
          vramGb: cp.isAppleSilicon ? cp.unifiedRamTotalGb : (cp.dedicatedVramTotalGb || hw.vramTotal),
          freeVramGb: cp.isAppleSilicon ? cp.unifiedRamFreeGb : (cp.dedicatedVramFreeGb || hw.freeVramGb),
          maxSlotVramGb: cp.maxSlotVramGb,
          slots: cp.slots,
          primaryRole: cp.primaryRole,
          primaryEngine: cp.primaryEngine,
          inFlight: cp.inFlight,
          maxConcurrency: cp.maxConcurrency,
          tokPerSec: Number.isFinite(liveTps) && liveTps > 0 ? liveTps : null,
          avgTokPerSec: Number.isFinite(avgTps) && avgTps > 0 ? avgTps : null,
          ramGb: hw.ramTotal || cp.unifiedRamTotalGb,
          ollamaAvailable: Boolean(n.ollama?.available),
          splashActive: cp.splashActive,
          omlxActive: cp.omlxActive,
          modelsCount: cp.activeModels.length,
          activeModels: cp.activeModels,
          activeModel,
          engines: cp.engines,
          clis,
          state: !n.online ? 'offline' : (mx?.state || (n.busy ? 'running' : 'idle')),
          actionLabel: mx?.actionLabel || (n.online ? 'Đang rảnh — Chờ lệnh' : 'Offline')
        };
      });

    const capabilityStages = buildCapabilityStages({
      presetId: globalProfile.presetId,
      nodes,
      orchestratorBrain,
      contextOptimizer
    });

    return {
      ok: true,
      activeSwarmId,
      presets: WORKFLOW_PRESETS,
      defaultStages: DEFAULT_STAGES,
      capabilityStages,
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
