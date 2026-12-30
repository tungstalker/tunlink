// Capability-Based Routing for the heterogeneous TunLink swarm.
//
// Every machine is described with the same small vocabulary (tier, capabilities,
// maxContext, isLocalGPU) so the router can reason about *what* a node can do
// instead of only looking at its raw VRAM number. The helpers here are pure:
// they never touch the network and never mutate the node objects they receive.
//
// Env switches:
//   TUNLINK_CAPABILITY_ROUTING=0   -> fall back to the legacy "sort by VRAM" order

import { parseModelContextLimit, inferMaxContext, getNodeActiveLoad, rankEqualTierWithLoadBalance } from './routing/index.mjs';

export { parseModelContextLimit };

const TIER_ORDER = { thin: 0, cpu: 1, 'gpu-light': 2, 'gpu-heavy': 3 };

export const VISION_MODEL_RE = /(vl|vision|llava|minicpm-v|pixtral|bakllava|moondream|qwen2\.5-vl|qwen2-vl|llama3\.2-vision|gemma3|gemma-3|gemma4|gemma-4|llama4|qwen4|qwen3\.5|mimo|mistral-small3\.1|inkling)/i;
export const RECOMMENDED_LIGHT_VISION_MODELS = [
  { name: 'moondream', approxSize: '~1.7 GB', note: 'Siêu nhẹ, chạy tốt cả máy 4GB VRAM / CPU' },
  { name: 'qwen2.5vl:3b', approxSize: '~3.2 GB', note: 'Đọc ảnh & OCR tiếng Việt/Anh tốt, nhẹ' },
  { name: 'gemma3:4b', approxSize: '~3.3 GB', note: 'Đa phương thức cân bằng, hiểu ảnh & text tốt' }
];
export const VISION_MODEL_MISSING_HINT = '⚠️ Không có máy nào trong cụm TunLink đang cài model Vision (đọc ảnh). Model đang chọn chỉ hỗ trợ text nên không thể hiểu hình ảnh. Hãy tải 1 model Vision nhẹ (ví dụ: `moondream` ~1.7 GB, `qwen2.5vl:3b` ~3.2 GB, hoặc `gemma3:4b` ~3.3 GB) rồi gửi lại ảnh.';

export function isVisionModel(entry) {
  if (!entry) return false;
  if (typeof entry === 'object') {
    if (Array.isArray(entry.capabilities) && entry.capabilities.some((c) => /vision|image/i.test(String(c)))) {
      return true;
    }
    const name = String(entry.name || entry.model || '');
    return Boolean(name && VISION_MODEL_RE.test(name));
  }
  return VISION_MODEL_RE.test(String(entry));
}

export function getVisionModelsForNode(node = {}) {
  const details = Array.isArray(node.ollama?.models) ? node.ollama.models : [];
  const rawNames = Array.isArray(node.models) ? node.models : [];
  const combined = [...details, ...rawNames];
  const seen = new Set();
  const out = [];
  for (const item of combined) {
    const name = typeof item === 'string' ? item : String(item?.name || item?.model || '');
    if (!name || seen.has(name)) continue;
    if (isVisionModel(item)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}
const CODER_MODEL_RE = /(coder|codestral|devstral|starcoder|codellama|deepseek-coder|qwen2\.5-coder|qwen3-coder|qwen4|35b)/i;
const REASON_MODEL_RE = /(r1|qwq|think|reason|deepseek-r1|qwen4|qwen3|phi4|llama3\.3|qwen2\.5|gemma3|mistral|70b|72b|35b|32b|27b|24b|14b)/i;
const FAST_MODEL_RE = /(\b(?:mini|flash|small|lite)\b|(^|[:\-_])(?:0\.5|1|1\.5|2|3|4|7|8|9)b\b)/i;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function modelName(entry) {
  if (typeof entry === 'string') return entry;
  return String(entry?.name || entry?.model || '');
}

function envFlag(name, fallback = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return !/^(0|false|off|no)$/i.test(String(raw).trim());
}

export function isCapabilityRoutingEnabled() {
  return envFlag('TUNLINK_CAPABILITY_ROUTING', true);
}

function numberFrom(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function collectModelNames(node = {}) {
  const detectedModels = Array.isArray(node.detected_engines)
    ? node.detected_engines.flatMap((e) => [...(Array.isArray(e?.active_models) ? e.active_models : []), ...(Array.isArray(e?.installed_models) ? e.installed_models : [])])
    : [];
  const groups = [
    Array.isArray(node.models) ? node.models : [],
    Array.isArray(node.ollama?.models) ? node.ollama.models : [],
    Array.isArray(node.ollama?.loadedModels) ? node.ollama.loadedModels : [],
    Array.isArray(node.loadedModels) ? node.loadedModels : [],
    Array.isArray(node.strataModels) ? node.strataModels : [],
    Array.isArray(node.basaltModels) ? node.basaltModels : [],
    Array.isArray(node.magnitudeModels) ? node.magnitudeModels : [],
    Array.isArray(node.splashModels) ? node.splashModels : [],
    Array.isArray(node.omlxModels) ? node.omlxModels : [],
    Array.isArray(node.lmstudioModels) ? node.lmstudioModels : [],
    Array.isArray(node.unslothModels) ? node.unslothModels : [],
    Array.isArray(node.unsloth?.models) ? node.unsloth.models : [],
    node.unsloth?.activeModel ? [node.unsloth.activeModel] : [],
    detectedModels
  ];
  return [...new Set(groups.flat().map(modelName).filter(Boolean))];
}

function collectCliNames(node = {}) {
  const fromAgents = Object.entries(node.agents || {})
    .filter(([, a]) => a && a.available)
    .map(([id, a]) => String(a.id || id || ''));
  const fromList = (Array.isArray(node.clis) ? node.clis : []).map((c) => String(c?.id || c || ''));
  return [...new Set([...fromAgents, ...fromList].map((c) => c.toLowerCase()).filter(Boolean))];
}

function totalVramGb(node = {}) {
  const gpus = Array.isArray(node.gpu?.gpus) ? node.gpu.gpus : (Array.isArray(node.gpus) ? node.gpus : []);
  const sum = gpus.reduce((acc, gpu) => acc + (Number(gpu?.vramGb ?? gpu?.vram ?? gpu?.memoryGb) || 0), 0);
  const direct = Math.max(
    numberFrom(node.vramGb),
    numberFrom(node.gpu?.vramGb),
    numberFrom(sum),
    numberFrom(node.hardware?.vramGb)
  );
  if (direct > 0) return direct;
  const plat = String(node.platform || '').toLowerCase();
  const gpuName = String(node.gpu?.name || node.gpu || '');
  const ramGb = numberFrom(node.ramGb, node.ram?.totalGb, node.totalRamGb, node.memory?.totalGb, node.hardware?.ramGb);
  if (plat === 'darwin' && /apple\s+m\d/i.test(gpuName) && ramGb >= 16) {
    return Math.round(ramGb * 0.75);
  }
  return 0;
}

function normalizeNodeState(node = {}) {
  const raw = String(
    node?.hostSensor?.node_state ??
    node?.node_state ??
    node?.nodeState ??
    ''
  ).trim().toUpperCase();
  if (raw === 'DRAINED' || raw === 'OFFLINE' || raw === 'CPU_ONLY' || raw === 'LIGHT' || raw === 'READY') {
    return raw;
  }
  return node?.online === false ? 'OFFLINE' : 'READY';
}

function sensorNumber(node, sensorKey, topKey) {
  const fromSensor = node?.hostSensor?.[sensorKey];
  if (fromSensor !== undefined && fromSensor !== null && fromSensor !== '') {
    const n = Number(fromSensor);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const fromTop = node?.[topKey];
  if (fromTop !== undefined && fromTop !== null && fromTop !== '') {
    const n = Number(fromTop);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

export function inferNodeCapabilities(node = {}) {
  const allModels = collectModelNames(node);
  const clis = collectCliNames(node);
  const engines = (Array.isArray(node.engines) ? node.engines : []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
  const vramGb = totalVramGb(node);
  const ramGb = numberFrom(node.ramGb, node.ram?.totalGb, node.totalRamGb, node.memory?.totalGb, node.hardware?.ramGb);
  const isMobile = node.deviceType === 'mobile' || String(node.platform || '').toLowerCase() === 'android';
  const hasDetectedRunningLlm = Array.isArray(node.detected_engines)
    && node.detected_engines.some((e) => e && e.running && Array.isArray(e.active_models) && e.active_models.length > 0);
  const hasLocalLlm = Boolean(
    node.ollamaAvailable || node.ollama?.available
    || node.strataAvailable || node.strata?.available
    || node.unslothAvailable || node.unsloth?.available
    || node.splashAvailable || node.omlxAvailable || node.lmstudioAvailable
    || hasDetectedRunningLlm
  ) && allModels.length > 0;
  const isLocalGPU = !isMobile && hasLocalLlm && vramGb >= 6;
  const nodeState = normalizeNodeState(node);
  const sensorVramFree = sensorNumber(node, 'vram_free', 'vram_free');
  const vramFreeGb = sensorVramFree !== null ? sensorVramFree : vramGb;
  const activeModelTier = String(
    node?.hostSensor?.active_model_tier ??
    node?.active_model_tier ??
    node?.activeModelTier ??
    ''
  ).trim().toLowerCase();
  const sensorMaxCtx = sensorNumber(node, 'max_ctx', 'max_ctx');
  const isDrained = nodeState === 'DRAINED' || nodeState === 'OFFLINE';

  let tier = 'thin';
  if (isMobile) tier = 'thin';
  else if (vramGb >= 12) tier = 'gpu-heavy';
  else if (vramGb >= 4) tier = 'gpu-light';
  else if (ramGb >= 16) tier = 'cpu';

  const swarmTier = isMobile
    ? 'thin'
    : (tier === 'gpu-heavy' ? 'heavy' : (hasLocalLlm || tier === 'gpu-light' || tier === 'cpu' ? 'light' : 'thin'));

  const capabilities = new Set();
  if (swarmTier === 'heavy') capabilities.add('heavy');
  if (swarmTier === 'light') capabilities.add('light');
  if (hasLocalLlm) capabilities.add('local-llm');
  if (isLocalGPU) capabilities.add('gpu');
  if (allModels.some((m) => VISION_MODEL_RE.test(m)) || (Array.isArray(node.ollama?.models) && node.ollama.models.some((m) => isVisionModel(m)))) capabilities.add('vision');
  if (allModels.some((m) => CODER_MODEL_RE.test(m))) capabilities.add('coding');
  if (allModels.some((m) => REASON_MODEL_RE.test(m))) capabilities.add('reasoning');
  if (allModels.some((m) => FAST_MODEL_RE.test(m))) capabilities.add('fast-chat');
  if (clis.length > 0) capabilities.add('cli');
  if (hasLocalLlm) capabilities.add('chat');
  if (engines.includes('external-api')) capabilities.add('cloud-api');
  if (engines.includes('web-ai')) capabilities.add('web-ai');
  if (engines.includes('image-gen')) capabilities.add('image-gen');
  if (!isMobile) capabilities.add('shell');
  if (!isMobile && String(node.platform || '').toLowerCase() !== 'android') capabilities.add('computer-use');
  // Browser router tier capabilities (low-RAM nodes without Chromium advertise only browser:obscura)
  if (node.browserBackends && typeof node.browserBackends === 'object') {
    if (node.browserBackends.obscura?.available) capabilities.add('browser:obscura');
    if (
      node.browserBackends.cdpChromium?.available ||
      node.browserBackends.playwrightPython?.available ||
      node.browserBackends.playwrightNode?.available
    ) {
      capabilities.add('browser:playwright');
    }
  }
  for (const bCap of Array.isArray(node.browserCapabilities) ? node.browserCapabilities : []) {
    const clean = String(bCap || '').trim().toLowerCase();
    if (clean === 'browser:obscura' || clean === 'browser:playwright') capabilities.add(clean);
  }
  for (const extra of Array.isArray(node.capabilities) ? node.capabilities : []) {
    const clean = String(extra || '').trim().toLowerCase();
    if (clean) capabilities.add(clean);
  }
  if (capabilities.size === 0) capabilities.add('thin-client');

  const loadedGroups = [
    ...(Array.isArray(node.ollama?.loadedModels) ? node.ollama.loadedModels : []),
    ...(Array.isArray(node.loadedModels) ? node.loadedModels : [])
  ];
  const maxLoadedCtx = loadedGroups.reduce((max, m) => Math.max(max, Number(m?.contextLength || m?.context_length || 0)), 0);
  const modelMetaGroups = [
    ...(Array.isArray(node.ollama?.models) ? node.ollama.models : []),
    ...(Array.isArray(node.models) ? node.models : [])
  ];
  const maxModelMetaCtx = modelMetaGroups.reduce((max, m) => (
    m && typeof m === 'object'
      ? Math.max(max, Number(m.contextLength || m.maxContext || m.details?.context_length || 0))
      : max
  ), 0);
  const configuredCtx = Math.max(
    0,
    Number(node.localAiConfig?.ollama?.ollamaNumCtx || 0),
    Number(node.ollamaNumCtx || 0),
    Number(node.ollama?.numCtx || 0)
  );
  const reportedMax = Math.max(0, maxLoadedCtx, maxModelMetaCtx, configuredCtx);
  const parsedModelMax = allModels.reduce((max, m) => Math.max(max, parseModelContextLimit(m)), 0);
  const maxContext = inferMaxContext({
    reportedMax,
    parsedModelMax,
    vramGb,
    sensorMaxCtx,
    hasLocalLlm
  });

  return {
    nodeId: String(node.nodeId || ''),
    nodeName: String(node.nodeName || ''),
    tier,
    swarmTier,
    tierRank: TIER_ORDER[tier] ?? 0,
    capabilities: [...capabilities].sort(),
    maxContext,
    isLocalGPU,
    hasLocalLlm,
    vramGb,
    vramFreeGb,
    ramGb,
    nodeState,
    activeModelTier,
    isDrained,
    isMobile,
    cliCount: clis.length,
    modelCount: allModels.length,
    models: allModels
  };
}

export function classifyRoutingCategory(instruction = '') {
  const lower = String(instruction || '').toLowerCase();
  const isImageAnalysis = /(đọc ảnh|xem ảnh|nhận diện ảnh|phân tích ảnh|screenshot|chụp màn hình|\bocr\b|\bvision\b)/i.test(lower);
  if (isImageAnalysis) return 'vision';
  if (/(code|lập trình|fix bug|sửa lỗi|debug|script|python|javascript|typescript|node\b|rust|kotlin|java\b|golang|c\+\+|html|css|sql|refactor|function|class\b|component|endpoint|api\b|patch|json|regex|git\b|docker|bash|powershell|unit test|test case|website|landing page|tạo web|làm web|ứng dụng|webapp|web app|frontend|backend|fullstack|thiết kế web|xây dựng trang|xây dựng hệ thống)/i.test(lower)) return 'coding';
  if (/(ảnh|hình)/i.test(lower)) return 'vision';
  if (/(phân tích sâu|kiến trúc|kế hoạch|so sánh|toán|logic|tối ưu|chiến lược|giải thích chi tiết|nghiên cứu|chứng minh|suy luận|đánh giá|thiết kế hệ thống|roadmap|benchmark|trade-?off|architecture|algorithm|reasoning|analyze|complex)/i.test(lower)) return 'reasoning';
  return 'fast_chat';
}

export function scoreNodeForCapabilityTask(cap, {
  category = 'fast_chat',
  heavyScore = 0,
  contextLength = 0,
  minVramFreeGb = 0,
  requiredModelTier = '',
  needsVision = false,
  requireLocal = false
} = {}) {
  const reasons = [];
  const vramFree = Number.isFinite(cap.vramFreeGb) ? cap.vramFreeGb : cap.vramGb;
  let score = cap.tierRank * 12 + Math.min(24, cap.vramGb) + Math.min(8, cap.ramGb / 6);
  if (cap.hasLocalLlm) score += 10;
  if (cap.capabilities.includes('fast-chat')) score += 14;
  if (cap.isDrained) {
    score -= 1000;
    reasons.push(`node_state=${cap.nodeState}`);
  } else if (cap.nodeState === 'LIGHT' && vramFree < 12) {
    score -= 10;
    reasons.push('host đang dùng nhẹ (LIGHT)');
  } else if (cap.nodeState === 'CPU_ONLY') {
    score -= 25;
    reasons.push('host đang chạy chế độ CPU_ONLY');
  }
  if (cap.hasLocalLlm && cap.vramGb > 0 && vramFree > 0 && vramFree < 2.0) {
    score -= 35;
    reasons.push(`VRAM trống quá thấp (${vramFree}GB < 2GB)`);
  }
  // Keep the big GPU free for heavy work ONLY on trivial fast_chat requests.
  if (category === 'fast_chat' && heavyScore <= 20 && cap.tier === 'gpu-heavy') {
    score -= 45;
    reasons.push('tác vụ nhẹ → ưu tiên máy phụ đủ tải, để GPU cho việc nặng');
  }
  if (cap.tier === 'thin' && cap.hasLocalLlm) {
    score -= 30;
    reasons.push('máy cấu hình mỏng → hạn chế nhận tác vụ từ GPU');
  }

  if (category === 'coding') {
    if (cap.capabilities.includes('coding')) {
      score += 26;
      reasons.push('có model code');
    }
    if (cap.tier === 'gpu-heavy') score += 16;
  } else if (category === 'reasoning') {
    if (cap.capabilities.includes('reasoning')) {
      score += 24;
      reasons.push('có model suy luận');
    }
    if (cap.tier === 'gpu-heavy') score += 18;
  } else if (category === 'vision') {
    if (cap.capabilities.includes('vision')) {
      score += 34;
      reasons.push('có model vision');
    } else {
      score -= 40;
      reasons.push('không có model vision');
    }
  } else if (cap.capabilities.includes('fast-chat')) {
    score += 10;
  }

  if (contextLength > 0) {
    if (cap.maxContext <= 0) {
      score -= 10;
    } else if (cap.maxContext >= contextLength) {
      score += 8;
      reasons.push(`context ${cap.maxContext} đủ tải`);
    } else {
      score -= 30;
      reasons.push(`context ${cap.maxContext} < ${contextLength}`);
    }
  }

  if (heavyScore >= 60 && cap.isLocalGPU) {
    score += 20;
    reasons.push('tác vụ nặng → GPU');
  } else if (category === 'fast_chat' && heavyScore <= 20 && cap.tier !== 'gpu-heavy' && cap.tier !== 'thin' && (vramFree <= 0 || vramFree >= 2.0)) {
    score += 6;
    reasons.push('tác vụ nhẹ → máy phụ');
  }

  const vramNeeded = Number(minVramFreeGb) || 0;
  if (vramNeeded > 0 && vramFree < vramNeeded) {
    score -= 50;
    reasons.push(`vram_free ${vramFree}GB < ${vramNeeded}GB`);
  }

  const activeLoad = getNodeActiveLoad(cap.node || {});
  if (activeLoad.active > 0) {
    score -= Math.min(40, activeLoad.active * 12);
    reasons.push(`active_slots=${activeLoad.active}/${activeLoad.maxConcurrency}`);
  }

  const reqTier = String(requiredModelTier || '').trim().toLowerCase();
  const tierMismatch = reqTier === 'full' && (cap.activeModelTier === 'light' || cap.activeModelTier === 'cpu-only');
  if (tierMismatch) {
    score -= 40;
    reasons.push(`model_tier ${cap.activeModelTier} < full`);
  }

  const eligible =
    !cap.isDrained &&
    !(needsVision && !cap.capabilities.includes('vision')) &&
    !(requireLocal && !cap.hasLocalLlm) &&
    !(contextLength > 0 && (cap.maxContext <= 0 || cap.maxContext < contextLength)) &&
    !(vramNeeded > 0 && vramFree < vramNeeded) &&
    !tierMismatch;

  return { score: Math.round(score), reasons, eligible };
}

export function rankNodesForTask(nodes = [], {
  instruction = '',
  category = '',
  heavyScore = 0,
  contextLength = 0,
  requiredContext = 0,
  minVramFreeGb = 0,
  requiredModelTier = '',
  needsVision = false,
  requireLocal = false,
  excludeNodeIds = [],
  breakers = null,
  nowMs = Date.now(),
  balanceEqualTier = true,
  advanceCursor = false
} = {}) {
  const cat = category || classifyRoutingCategory(instruction);
  const excluded = excludeNodeIds instanceof Set
    ? excludeNodeIds
    : new Set(Array.isArray(excludeNodeIds) ? excludeNodeIds.map((id) => String(id || '')).filter(Boolean) : []);
  const effectiveContext = Math.max(Number(contextLength) || 0, Number(requiredContext) || 0);
  const ranked = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || !node.nodeId) continue;
    if (excluded.has(String(node.nodeId))) continue;
    const cap = inferNodeCapabilities(node);
    const scored = scoreNodeForCapabilityTask(cap, {
      category: cat,
      heavyScore,
      contextLength: effectiveContext,
      minVramFreeGb,
      requiredModelTier,
      needsVision: needsVision || cat === 'vision',
      requireLocal
    });
    let circuitOpen = false;
    if (breakers && typeof breakers.state === 'function') {
      const engines = [];
      if (cap.hasLocalLlm) engines.push('local-ai');
      if (node.strataAvailable) engines.push('strata');
      if (cap.cliCount > 0) engines.push('auto-rotate');
      circuitOpen = engines.length > 0 && engines.every((engine) => breakers.state(`node:${cap.nodeId}:${engine}`, nowMs).state === 'open');
    }
    const eligible = scored.eligible && !circuitOpen;
    if (!eligible) continue;
    ranked.push({
      ...node,
      ...cap,
      node,
      category: cat,
      score: scored.score,
      reasons: [...scored.reasons, ...(circuitOpen ? ['circuit breaker đang mở'] : [])],
      circuitOpen
    });
  }
  ranked.sort((a, b) => b.score - a.score || b.tierRank - a.tierRank || b.vramGb - a.vramGb);
  return balanceEqualTier === false
    ? ranked
    : rankEqualTierWithLoadBalance(ranked, {
        poolKey: `cap:${cat}`,
        scoreTolerance: 8,
        advanceCursor: Boolean(advanceCursor)
      });
}

export function selectCapabilityRoute(nodes = [], options = {}) {
  const ranked = rankNodesForTask(nodes, { ...options, advanceCursor: options.advanceCursor !== false });
  return ranked[0] || null;
}

export function routeTaskWithFallback(nodes = [], options = {}) {
  const ranked = rankNodesForTask(nodes, options);
  if (ranked.length > 0) {
    return {
      target: 'local',
      node: ranked[0],
      candidates: ranked,
      reason: 'CAPABILITY_MATCH'
    };
  }
  if (options.allowCloudFallback !== false && !options.requireLocal) {
    return {
      target: 'cloud',
      node: null,
      candidates: [],
      reason: 'NO_QUALIFIED_LOCAL_NODE'
    };
  }
  if (options.queueIfNoLocal) {
    return {
      target: 'queue',
      node: null,
      candidates: [],
      reason: 'QUEUED_WAITING_LOCAL_NODE'
    };
  }
  return {
    target: 'none',
    node: null,
    candidates: [],
    reason: 'NO_QUALIFIED_LOCAL_NODE'
  };
}

export function annotateLeadWithCapabilities(leadAi = null, node = null) {
  if (!leadAi || !node) return leadAi;
  const cap = inferNodeCapabilities(node);
  return {
    ...leadAi,
    tier: cap.tier,
    capabilities: cap.capabilities,
    maxContext: cap.maxContext,
    isLocalGPU: cap.isLocalGPU
  };
}

export function capabilitySummary(nodes = [], options = {}) {
  const ranked = rankNodesForTask(nodes, options);
  return ranked.map((r) => ({
    nodeId: r.nodeId,
    nodeName: r.nodeName,
    tier: r.tier,
    capabilities: r.capabilities,
    maxContext: r.maxContext,
    isLocalGPU: r.isLocalGPU,
    score: r.score,
    reasons: r.reasons
  }));
}

const LIGHT_TASK_RE = /(lọc log|log filter|tóm tắt|summarize|summary|unit test|boilerplate|format|lint|verify|kiểm tra nhanh|health check|draft|soạn nhanh|trả lời ngắn|pong|ping|translate|dịch ngắn|readme|docstring|comment|json schema|extract|liệt kê)/i;
const HEAVY_TASK_RE = /(refactor toàn bộ|kiến trúc|architecture|migration|multi-file|đa file|thiết kế hệ thống|deep debug|phân tích sâu|chứng minh|algorithm|toàn hệ thống|security audit|tối ưu hiệu năng|làm\s+(?:1|một)?\s*website|tạo\s+(?:1|một)?\s*website|xây dựng\s+website|website\s+(?:bán|hoàn chỉnh|demo)|dự án\s+hoàn chỉnh|full[- ]?stack|landing page)/i;

export function classifyTaskWeight(instruction = '', {
  category = '',
  contextLength = 0,
  hasMedia = false,
  needsVision = false,
  explicitWeight = ''
} = {}) {
  const ew = String(explicitWeight || '').trim().toLowerCase();
  if (ew === 'light' || ew === 'heavy' || ew === 'vision') return ew;
  if (needsVision || hasMedia || category === 'vision') return 'vision';
  const text = String(instruction || '').trim();
  const ctxLen = Number(contextLength) || 0;
  if (ctxLen >= 8000 || HEAVY_TASK_RE.test(text)) return 'heavy';
  if (LIGHT_TASK_RE.test(text)) return 'light';
  if (text.length > 0 && text.length <= 280 && ctxLen < 6000 && !HEAVY_TASK_RE.test(text)) {
    const cat = category || classifyRoutingCategory(text);
    if (cat === 'fast_chat') return 'light';
    if (cat === 'coding' && /(test|boilerplate|snippet|regex|json|helper|format|check)/i.test(text)) return 'light';
  }
  const cat = category || classifyRoutingCategory(text);
  if (cat === 'reasoning') return 'heavy';
  return ctxLen >= 6000 ? 'heavy' : 'light';
}

export function pickBalancedNodeForTask(nodes = [], options = {}, state = {}) {
  const {
    instruction = '',
    category = '',
    contextLength = 0,
    hasMedia = false,
    needsVision = false,
    explicitWeight = '',
    excludeNodeIds = []
  } = options || {};
  const roundRobinState = state?.roundRobinState || { lightCursor: 0 };
  const activeWorkByNode = state?.activeWorkByNode || null;
  const ewmaLatencyByNode = state?.ewmaLatencyByNode || null;
  const getLatencyMs = (nodeId) => {
    if (!ewmaLatencyByNode) return 0;
    const v = ewmaLatencyByNode instanceof Map ? ewmaLatencyByNode.get(nodeId) : ewmaLatencyByNode[nodeId];
    return Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0;
  };
  const isWarm = (n) => {
    if (Array.isArray(n?.loadedModels) && n.loadedModels.length > 0) return 1;
    if (Array.isArray(n?.detected_engines) && n.detected_engines.some((e) => e && e.running && Array.isArray(e.active_models) && e.active_models.length > 0)) {
      return 1;
    }
    return 0;
  };
  const excluded = new Set(Array.isArray(excludeNodeIds) ? excludeNodeIds.map((id) => String(id || '')).filter(Boolean) : []);
  const weight = classifyTaskWeight(instruction, { category, contextLength, hasMedia, needsVision, explicitWeight });

  const getActiveCount = (nodeId) => {
    if (!activeWorkByNode) return 0;
    const entry = activeWorkByNode instanceof Map ? activeWorkByNode.get(nodeId) : activeWorkByNode[nodeId];
    if (!entry) return 0;
    if (typeof entry === 'number') return entry;
    if (typeof entry.size === 'number') return entry.size;
    if (typeof entry.count === 'number') return entry.count;
    return 0;
  };

  const candidates = (Array.isArray(nodes) ? nodes : [])
    .filter((n) => n && n.nodeId && n.online !== false && !excluded.has(String(n.nodeId)))
    .map((n) => {
      const cap = inferNodeCapabilities(n);
      const activeCount = getActiveCount(n.nodeId);
      return { node: n, cap, activeCount };
    })
    .filter((item) => item.cap.hasLocalLlm && !item.cap.isDrained);

  if (candidates.length === 0) {
    return { node: null, weight, reason: 'Không có node Local AI nào online và sẵn sàng.', activeCount: 0 };
  }

  if (weight === 'vision') {
    const visionPool = candidates.filter((c) => c.cap.capabilities.includes('vision'));
    if (visionPool.length === 0) {
      return { node: null, weight, visionUnavailable: true, reason: VISION_MODEL_MISSING_HINT, activeCount: 0 };
    }
    visionPool.sort((a, b) => a.activeCount - b.activeCount || b.cap.vramGb - a.cap.vramGb);
    const chosen = visionPool[0];
    return {
      node: chosen.node,
      cap: chosen.cap,
      weight,
      activeCount: chosen.activeCount,
      reason: `👁️ Tác vụ Vision → chọn ${chosen.node.nodeName || chosen.node.nodeId} (active=${chosen.activeCount}, VRAM=${chosen.cap.vramGb}GB)`
    };
  }

  if (weight === 'light') {
    const lightPool = candidates.filter((c) => c.cap.swarmTier === 'light');
    if (lightPool.length > 0) {
      const getLightCap = (c) => Math.max(c.cap.vramGb >= 8 ? 2 : 1, Number(c.node?.max_concurrency) || 1);
      const getHeavyCap = (c) => Math.max(2, Math.floor((c.cap.vramGb || 16) / 8), Number(c.node?.max_concurrency) || 1);
      const unsaturatedLight = lightPool.filter((c) => {
        const lowVram = c.cap.vramGb > 0 && Number.isFinite(c.cap.vramFreeGb) && c.cap.vramFreeGb > 0 && c.cap.vramFreeGb < 2.0;
        return !lowVram && c.activeCount < getLightCap(c);
      });
      if (unsaturatedLight.length > 0) {
        // Strictly avoid overloading heavy GPU nodes with light work when light nodes have spare capacity.
        const minActive = Math.min(...unsaturatedLight.map((c) => c.activeCount));
        const tied = unsaturatedLight
          .filter((c) => c.activeCount === minActive)
          .sort((a, b) => {
            const latA = getLatencyMs(a.node.nodeId);
            const latB = getLatencyMs(b.node.nodeId);
            if (latA > 0 && latB > 0 && Math.abs(latA - latB) > 1500) return latA - latB;
            const wDiff = isWarm(b.node) - isWarm(a.node);
            if (wDiff !== 0) return wDiff;
            return String(a.node.nodeId).localeCompare(String(b.node.nodeId));
          });
        const idx = Math.abs(Number(roundRobinState.lightCursor) || 0) % tied.length;
        const chosen = tied[idx];
        roundRobinState.lightCursor = (idx + 1) % tied.length;
        return {
          node: chosen.node,
          cap: chosen.cap,
          weight,
          activeCount: chosen.activeCount,
          reason: `⚖️ Tác vụ nhẹ (light) → chia vòng sang node yếu/phụ ${chosen.node.nodeName || chosen.node.nodeId} (active=${chosen.activeCount}, rr=${idx}/${tied.length})`
        };
      }
      const minLightActive = Math.min(...lightPool.map((c) => c.activeCount));
      const spareHeavy = candidates.filter(
        (c) => c.cap.swarmTier === 'heavy' && c.activeCount < getHeavyCap(c)
      );
      if (spareHeavy.length > 0) {
        spareHeavy.sort((a, b) => {
          if (a.activeCount !== b.activeCount) return a.activeCount - b.activeCount;
          const wDiff = isWarm(b.node) - isWarm(a.node);
          if (wDiff !== 0) return wDiff;
          return b.cap.vramGb - a.cap.vramGb;
        });
        const chosen = spareHeavy[0];
        return {
          node: chosen.node,
          cap: chosen.cap,
          weight,
          activeCount: chosen.activeCount,
          reason: `🌊 Light node bão hòa (${minLightActive} active, tránh OOM VRAM thấp) → san tải sang ${chosen.node.nodeName || chosen.node.nodeId} (active=${chosen.activeCount}, VRAM=${chosen.cap.vramGb}GB)`
        };
      }
      const minActive = Math.min(...lightPool.map((c) => c.activeCount));
      const tied = lightPool
        .filter((c) => c.activeCount === minActive)
        .sort((a, b) => {
          const latA = getLatencyMs(a.node.nodeId);
          const latB = getLatencyMs(b.node.nodeId);
          if (latA > 0 && latB > 0 && Math.abs(latA - latB) > 1500) return latA - latB;
          const wDiff = isWarm(b.node) - isWarm(a.node);
          if (wDiff !== 0) return wDiff;
          return String(a.node.nodeId).localeCompare(String(b.node.nodeId));
        });
      const idx = Math.abs(Number(roundRobinState.lightCursor) || 0) % tied.length;
      const chosen = tied[idx];
      roundRobinState.lightCursor = (idx + 1) % tied.length;
      return {
        node: chosen.node,
        cap: chosen.cap,
        weight,
        activeCount: chosen.activeCount,
        reason: `⚖️ Tác vụ nhẹ (light) → chia vòng sang node yếu/phụ ${chosen.node.nodeName || chosen.node.nodeId} (active=${chosen.activeCount}, rr=${idx}/${tied.length})`
      };
    }
  }

  // Heavy task (or fallback when zero light nodes exist)
  const heavyPool = candidates.filter((c) => c.cap.swarmTier === 'heavy');
  const pool = heavyPool.length > 0 ? heavyPool : candidates;
  pool.sort((a, b) => {
    if (a.activeCount !== b.activeCount) return a.activeCount - b.activeCount;
    const wDiff = isWarm(b.node) - isWarm(a.node);
    if (wDiff !== 0) return wDiff;
    const latA = getLatencyMs(a.node.nodeId);
    const latB = getLatencyMs(b.node.nodeId);
    if (latA > 0 && latB > 0 && Math.abs(latA - latB) > 2000) return latA - latB;
    if (b.cap.vramGb !== a.cap.vramGb) return b.cap.vramGb - a.cap.vramGb;
    return String(a.node.nodeId).localeCompare(String(b.node.nodeId));
  });
  const topHeavy = pool[0];
  const tiedHeavy = pool.filter((c) => {
    if (c.activeCount !== topHeavy.activeCount) return false;
    if (isWarm(c.node) !== isWarm(topHeavy.node)) return false;
    if (c.cap.vramGb !== topHeavy.cap.vramGb) return false;
    const latTop = getLatencyMs(topHeavy.node.nodeId);
    const latC = getLatencyMs(c.node.nodeId);
    if (latTop > 0 && latC > 0 && Math.abs(latTop - latC) > 2000) return false;
    return true;
  });
  let chosen = topHeavy;
  if (tiedHeavy.length > 1) {
    const idx = Math.abs(Number(roundRobinState.heavyCursor) || 0) % tiedHeavy.length;
    chosen = tiedHeavy[idx];
    roundRobinState.heavyCursor = (idx + 1) % tiedHeavy.length;
  }
  return {
    node: chosen.node,
    cap: chosen.cap,
    weight,
    activeCount: chosen.activeCount,
    reason: weight === 'heavy'
      ? `💪 Tác vụ nặng (heavy) → chọn ${chosen.node.nodeName || chosen.node.nodeId} (active=${chosen.activeCount}, VRAM=${chosen.cap.vramGb}GB)`
      : `ℹ️ Không có node nhẹ khả dụng → fallback sang ${chosen.node.nodeName || chosen.node.nodeId} (active=${chosen.activeCount})`
  };
}

export function computeNormalizedNodeLoad({
  activeCount = 0,
  avgLatencyMs = 0,
  queueDepth = 0,
  vramGb = 0,
  ramGb = 0,
  swarmTier = 'light'
} = {}) {
  const v = Number(vramGb) || 0;
  const r = Number(ramGb) || 0;
  const active = Math.max(0, Number(activeCount) || 0);
  const queue = Math.max(0, Number(queueDepth) || 0);
  const capacity = swarmTier === 'heavy'
    ? Math.max(2, v / 8)
    : Math.max(1, v >= 4 ? v / 4 : (r >= 16 ? 1.5 : 1));
  const latNorm = (active > 0 || queue > 0) && Number(avgLatencyMs) > 0 ? Math.min(3, Number(avgLatencyMs) / 4000) : 0;
  const rawLoad = (active * 1.0)
    + (latNorm * 0.5)
    + (queue * 0.8);
  return {
    capacity: Number(capacity.toFixed(2)),
    load: Number((rawLoad / capacity).toFixed(3)),
    rawLoad: Number(rawLoad.toFixed(3))
  };
}

export function shouldRebalanceSwarmLoad(nodes = [], {
  imbalanceThreshold = 0.25,
  lastRebalanceAt = 0,
  cooldownMs = 15000,
  nowMs = Date.now(),
  maxMoves = 2
} = {}) {
  const list = (Array.isArray(nodes) ? nodes : []).filter((n) => n && n.nodeId && n.online !== false);
  if (list.length < 2) {
    return { shouldRebalance: false, imbalance: 0, maxMoves: 0, reason: 'Cần ít nhất 2 node online để cân tải.' };
  }
  if (lastRebalanceAt > 0 && nowMs - lastRebalanceAt < cooldownMs) {
    return { shouldRebalance: false, imbalance: 0, maxMoves: 0, reason: 'Đang trong thời gian hysteresis cooldown chống thrashing.' };
  }
  const scored = list.map((n) => {
    const cap = inferNodeCapabilities(n);
    const activeCount = Number(n.activeCount ?? n.active_work?.count ?? 0) || 0;
    const queueDepth = Number(n.queueDepth ?? 0) || 0;
    const info = computeNormalizedNodeLoad({
      activeCount,
      avgLatencyMs: n.avgLatencyMs ?? n.ewmaLatencyMs ?? 0,
      queueDepth,
      vramGb: cap.vramGb,
      ramGb: cap.ramGb,
      swarmTier: cap.swarmTier
    });
    return { nodeId: n.nodeId, nodeName: n.nodeName || n.nodeId, activeCount, queueDepth, ...info };
  }).sort((a, b) => b.load - a.load);

  const highest = scored[0];
  const lowest = scored[scored.length - 1];
  const imbalance = Number((highest.load - lowest.load).toFixed(3));
  if (highest.activeCount <= 0 && highest.queueDepth <= 0) {
    return {
      shouldRebalance: false,
      imbalance,
      maxLoad: highest.load,
      minLoad: lowest.load,
      maxMoves: 0,
      reason: 'Các node đang rảnh — cân bằng tải ổn định.'
    };
  }
  if (imbalance <= imbalanceThreshold) {
    return {
      shouldRebalance: false,
      imbalance,
      maxLoad: highest.load,
      minLoad: lowest.load,
      maxMoves: 0,
      reason: `Độ lệch tải (${imbalance}) <= ngưỡng (${imbalanceThreshold}).`
    };
  }
  const moves = Math.max(1, Math.min(Number(maxMoves) || 2, Math.floor(imbalance / Math.max(0.25, imbalanceThreshold))));
  return {
    shouldRebalance: true,
    imbalance,
    maxLoad: highest.load,
    minLoad: lowest.load,
    maxMoves: moves,
    donorNodeId: highest.nodeId,
    receiverNodeId: lowest.nodeId,
    reason: `Lệch tải ${imbalance} > ${imbalanceThreshold}: chuyển tối đa ${moves} tác vụ từ ${highest.nodeName} → ${lowest.nodeName}.`
  };
}

/**
 * Selects an online, non-drained node advertising the required browser capability
 * (e.g. 'browser:playwright' or 'browser:obscura'). Prefers `preferLocalNodeId` when capable,
 * otherwise chooses the lowest-load capable peer.
 */
export function pickBrowserNodeForCapability(nodes = [], requiredCapability = 'browser:playwright', {
  preferLocalNodeId = ''
} = {}) {
  const targetCap = String(requiredCapability || '').trim().toLowerCase();
  if (!targetCap) return null;
  const list = (Array.isArray(nodes) ? nodes : []).filter((n) => n && n.nodeId && n.online !== false);
  const capable = list
    .map((n) => {
      const cap = inferNodeCapabilities(n);
      if (cap.isDrained || !cap.capabilities.includes(targetCap)) return null;
      const loadInfo = computeNormalizedNodeLoad({
        activeCount: Number(n.activeCount ?? n.active_work?.count ?? 0) || 0,
        avgLatencyMs: n.avgLatencyMs ?? n.ewmaLatencyMs ?? 0,
        queueDepth: Number(n.queueDepth ?? 0) || 0,
        vramGb: cap.vramGb,
        ramGb: cap.ramGb,
        swarmTier: cap.swarmTier
      });
      return { node: n, cap, load: loadInfo.load };
    })
    .filter(Boolean);

  if (capable.length === 0) return null;
  if (preferLocalNodeId) {
    const localHit = capable.find((x) => x.node.nodeId === preferLocalNodeId);
    if (localHit) return localHit.node;
  }
  capable.sort((a, b) => a.load - b.load);
  return capable[0].node;
}
