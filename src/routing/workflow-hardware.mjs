/**
 * Fact-Sheet-Driven Workflow Hardware Inspection & Capability Stages.
 * Based on Tungs-Mac-Mini.local draft (5 review fixes applied by Agy).
 * Layer 2 `routing` domain: zero cross-domain imports, zero npm deps.
 */

import { defaultContextOptimizerRegistry, isRemGraphProvider } from './context-optimizer-registry.mjs';

export const WORKFLOW_PRESET_TO_MODE = Object.freeze({
  'hardware-optimal': 'auto',
  'parallel-gpu-swarm': 'gpu-vram-first',
  'low-vram-sequential': 'resource-saver',
  'code-review-verify': 'quality-first',
  'hybrid-local-cloud': 'cloud-first',
  'research-synthesis': 'speed-first'
});

export const WORKFLOW_MODE_TO_PRESET = Object.freeze(
  Object.fromEntries(Object.entries(WORKFLOW_PRESET_TO_MODE).map(([k, v]) => [v, k]))
);

export const WORKFLOW_PRESET_META = Object.freeze([
  { presetId: 'hardware-optimal', mode: 'auto', label: '⚡ Tối ưu phần cứng tự động', shortLabel: 'Tối ưu phần cứng' },
  { presetId: 'parallel-gpu-swarm', mode: 'gpu-vram-first', label: '🚀 Song song tối đa GPU/Splash', shortLabel: 'Song song GPU/Splash' },
  { presetId: 'low-vram-sequential', mode: 'resource-saver', label: '🧊 Tiết kiệm VRAM / Máy yếu', shortLabel: 'Tiết kiệm VRAM' },
  { presetId: 'code-review-verify', mode: 'quality-first', label: '🛡️ Code → Review chéo → Test', shortLabel: 'Code → Review → Test' },
  { presetId: 'hybrid-local-cloud', mode: 'cloud-first', label: '☁️ Hybrid Local + Cloud API', shortLabel: 'Hybrid Local+Cloud' },
  { presetId: 'research-synthesis', mode: 'speed-first', label: '🔎 Nghiên cứu song song', shortLabel: 'Nghiên cứu song song' }
]);

const DEFAULT_PRESET = 'hardware-optimal';
const DEFAULT_MODE = 'auto';

const posNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const round1 = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 10) / 10 : 0);

const modelName = (m) => {
  if (!m) return '';
  if (typeof m === 'string') return m.trim();
  return String(m.name || m.model || m.id || '').trim();
};

const dedup = (arr) => [...new Set((Array.isArray(arr) ? arr : []).filter(Boolean).map((x) => String(x).trim()).filter(Boolean))];

const isMobileNode = (n) => /android/i.test(String(n?.platform || '')) || /mobile|tablet|phone/i.test(String(n?.deviceType || n?.device_type || ''));

export function presetIdFromWorkflowMode(mode) {
  if (!mode || typeof mode !== 'string') return DEFAULT_PRESET;
  const clean = mode.trim().toLowerCase();
  return WORKFLOW_MODE_TO_PRESET[clean] || (WORKFLOW_PRESET_TO_MODE[clean] ? clean : DEFAULT_PRESET);
}

export function workflowModeFromPresetId(presetId) {
  if (!presetId || typeof presetId !== 'string') return DEFAULT_MODE;
  const clean = presetId.trim().toLowerCase();
  return WORKFLOW_PRESET_TO_MODE[clean] || (WORKFLOW_MODE_TO_PRESET[clean] ? clean : DEFAULT_MODE);
}

export function inspectNodeComputeProfile(node) {
  const n = node && typeof node === 'object' ? node : {};
  const fs = n.fact_sheet && typeof n.fact_sheet === 'object' ? n.fact_sheet : {};
  const tel = n.telemetry && typeof n.telemetry === 'object' ? n.telemetry : {};
  const nodeId = String(n.nodeId || n.node_id || n.id || fs.node_id || '').trim();
  const nodeName = String(n.nodeName || n.display_name || n.hostname || n.name || fs.node_name || nodeId).trim();
  const platform = String(n.platform || fs.platform || 'unknown').toLowerCase();
  const online = n.online !== false && fs.online !== false;

  const detectedEngines = Array.isArray(n.detected_engines)
    ? n.detected_engines
    : (Array.isArray(fs.detected_engines) ? fs.detected_engines : []);
  const runningSplash = detectedEngines.find((e) => e && e.running && String(e.type || '').toLowerCase() === 'splash') || null;
  const runningOmlx = detectedEngines.find((e) => e && e.running && String(e.type || '').toLowerCase() === 'omlx') || null;
  const runningBuiltin = detectedEngines.find((e) => e && e.running && /builtin/i.test(String(e.type || ''))) || null;

  const rawSplashModels = dedup([
    ...(Array.isArray(n.splashModels) ? n.splashModels.map(modelName) : []),
    ...(Array.isArray(runningSplash?.active_models) ? runningSplash.active_models.map(modelName) : [])
  ]);
  const rawOmlxModels = dedup([
    ...(Array.isArray(n.omlxModels) ? n.omlxModels.map(modelName) : []),
    ...(Array.isArray(runningOmlx?.active_models) ? runningOmlx.active_models.map(modelName) : [])
  ]);

  const rawFactSlots = Array.isArray(fs.compute_slots) && fs.compute_slots.length > 0 ? fs.compute_slots : null;
  let slotSource = rawFactSlots;
  if (!slotSource) {
    if (Array.isArray(n.gpus) && n.gpus.length > 0) {
      slotSource = n.gpus.map((g, i) => ({
        slot_id: `gpu${g?.index ?? i}`,
        kind: platform === 'darwin' ? 'unified_ram' : 'cuda',
        name: g?.name || 'GPU',
        vram_total_gb: Number(g?.vramGb ?? g?.vram_total_gb) || 0,
        vram_free_gb: Number(g?.vramFreeGb ?? g?.vram_free_gb ?? g?.vramGb) || 0,
        engines: n.ollama?.available ? ['ollama'] : [],
        loaded_models: []
      }));
    } else if (platform === 'darwin') {
      const macRamTot = Number(n.ram?.totalGb ?? n.ramGb ?? n.gpu?.vramGb ?? fs.unified_ram_total_gb) || 0;
      const macRamFree = Number(n.ram?.freeGb ?? (macRamTot > 0 && Number(n.ram?.usedGb) >= 0 ? Math.max(0, macRamTot - Number(n.ram.usedGb)) : macRamTot)) || macRamTot;
      slotSource = [{
        slot_id: 'unified0',
        kind: 'unified_ram',
        name: n.gpu?.name || 'Apple Silicon Unified RAM',
        vram_total_gb: macRamTot,
        vram_free_gb: macRamFree,
        engines: [...(runningSplash ? ['splash'] : []), ...(runningOmlx ? ['omlx'] : [])],
        loaded_models: [...rawSplashModels, ...rawOmlxModels]
      }];
    } else if ((Number(n.gpu?.vramGb ?? n.vramGb ?? tel.gpu?.vramTotalGb) || 0) > 0) {
      const tot = Number(tel.gpu?.vramTotalGb ?? n.gpu?.vramGb ?? n.vramGb) || 0;
      const used = Number(tel.gpu?.vramUsedGb ?? n.ollama?.loadedModels?.[0]?.vramGb) || 0;
      slotSource = [{
        slot_id: 'gpu0',
        kind: 'cuda',
        name: n.gpu?.name || 'GPU',
        vram_total_gb: tot,
        vram_free_gb: Math.max(0, round1(tot - used)),
        engines: n.ollama?.available ? ['ollama'] : [],
        loaded_models: (Array.isArray(n.ollama?.loadedModels) ? n.ollama.loadedModels.map(modelName) : [])
      }];
    } else {
      slotSource = [];
    }
  }

  const isAppleSilicon = platform === 'darwin' || slotSource.some((s) => String(s?.kind || '').toLowerCase() === 'unified_ram');
  const splashActive = Boolean(n.splashAvailable || runningSplash || rawSplashModels.length > 0);
  const omlxActive = Boolean(n.omlxAvailable || runningOmlx || rawOmlxModels.length > 0);
  const builtinActive = Boolean(runningBuiltin);
  const ollamaAvailable = Boolean(n.ollamaAvailable ?? n.ollama?.available);

  const realMacConcurrency = (() => {
    const rawCc = Number(runningSplash?.max_concurrency || runningOmlx?.max_concurrency || 0);
    if (Number.isFinite(rawCc) && rawCc > 0) return Math.max(2, Math.min(4, Math.round(rawCc)));
    return (splashActive || omlxActive) ? 2 : 1;
  })();

  const slots = slotSource.map((s, i) => {
    const kind = String(s?.kind || (isAppleSilicon ? 'unified_ram' : 'cuda')).toLowerCase();
    const vramTot = round1(Number(s?.vram_total_gb ?? s?.vramGb) || 0);
    const vramFree = round1(Number(s?.vram_free_gb ?? s?.freeVramGb ?? vramTot) || 0);
    const slotEngines = dedup((Array.isArray(s?.engines) ? s.engines : []).map((e) => String(e).toLowerCase()));
    const slotModels = dedup((Array.isArray(s?.loaded_models) ? s.loaded_models : []).map(modelName));
    const isUnified = kind === 'unified_ram';
    const isSmallGpu = !isUnified && kind !== 'cpu' && vramTot > 0 && vramTot <= 4;
    const isCpu = kind === 'cpu';
    const isPrimaryLlm = isUnified || (!isSmallGpu && !isCpu && vramTot > 4);
    const role = isPrimaryLlm ? 'llm-worker' : 'embed/ocr/cpu';
    const maxConcurrency = isUnified
      ? realMacConcurrency
      : (isSmallGpu || isCpu ? 1 : (Number(runningBuiltin?.max_concurrency) > 1 ? Math.min(4, Math.round(Number(runningBuiltin.max_concurrency))) : 1));
    return {
      slot_id: String(s?.slot_id || (isUnified ? 'unified0' : `gpu${i}`)),
      kind,
      name: String(s?.name || (isUnified ? 'Unified RAM' : 'GPU')),
      vram_total_gb: vramTot,
      vram_free_gb: vramFree,
      engines: slotEngines,
      loaded_models: slotModels,
      role,
      isPrimaryLlm,
      maxConcurrency
    };
  });

  const unifiedSlots = slots.filter((s) => s.kind === 'unified_ram');
  const cudaSlots = slots.filter((s) => s.kind === 'cuda' || (s.kind !== 'unified_ram' && s.kind !== 'cpu' && s.vram_total_gb > 0));
  const rawRamTotal = Number(tel.ramTotalGb ?? (typeof n.ram === 'object' ? n.ram?.totalGb : n.ram) ?? n.ramGb ?? fs.unified_ram_total_gb) || 0;
  const rawRamUsed = Number(tel.ramUsedGb ?? (typeof n.ram === 'object' ? n.ram?.usedGb : 0)) || 0;
  const rawRamFree = rawRamTotal > 0 ? Math.max(0, round1(rawRamTotal - rawRamUsed)) : 0;

  const unifiedRamTotalGb = isAppleSilicon
    ? round1(unifiedSlots.reduce((m, s) => Math.max(m, s.vram_total_gb), 0) || rawRamTotal)
    : 0;
  const unifiedRamFreeGb = isAppleSilicon
    ? round1(unifiedSlots.reduce((m, s) => Math.max(m, s.vram_free_gb), 0) || rawRamFree)
    : 0;

  const maxSlotVramGb = round1(cudaSlots.reduce((m, s) => Math.max(m, s.vram_total_gb), 0));
  const dedicatedVramTotalGb = round1(cudaSlots.reduce((s, sl) => s + sl.vram_total_gb, 0));
  const dedicatedVramFreeGb = round1(cudaSlots.reduce((s, sl) => s + sl.vram_free_gb, 0));

  const hasBigCudaSlot = cudaSlots.some((s) => s.vram_total_gb > 4);
  const primaryRole = (isAppleSilicon || hasBigCudaSlot) ? 'llm-worker' : 'embed/ocr/cpu';
  const primaryEngine = splashActive
    ? 'splash'
    : (omlxActive ? 'omlx' : (builtinActive ? 'tunlink-builtin' : (ollamaAvailable ? 'local-ai' : (n.strataAvailable ? 'strata' : 'cpu'))));

  const llmSlots = slots.filter((s) => s.isPrimaryLlm);
  const maxConcurrency = isAppleSilicon
    ? realMacConcurrency
    : (llmSlots.length > 0 ? Math.max(1, llmSlots.reduce((sum, s) => sum + (Number(s.maxConcurrency) || 1), 0)) : 1);

  const inFlight = Math.max(0, Number(n.active_work?.count ?? n.in_flight ?? 0) || 0);
  const tokPerSec = posNum(n.tok_per_sec ?? n.tokPerSec ?? fs.tok_per_sec ?? fs.tokPerSec);
  const avgTokPerSec = posNum(n.avg_tok_per_sec ?? n.avgTokPerSec ?? fs.avg_tok_per_sec ?? fs.avgTokPerSec);

  const activeModels = dedup([
    ...rawSplashModels,
    ...rawOmlxModels,
    ...slots.flatMap((s) => s.loaded_models),
    modelName(n.activeModel),
    ...(Array.isArray(n.ollama?.loadedModels) ? n.ollama.loadedModels.map(modelName) : []),
    ...(Array.isArray(n.models) ? n.models.map(modelName) : []),
    ...(Array.isArray(n.ollama?.models) ? n.ollama.models.map(modelName) : [])
  ]);

  const engines = dedup([
    ...detectedEngines.filter((e) => e && (e.running || e.installed)).map((e) => String(e.type || '').toLowerCase()),
    ...(splashActive ? ['splash'] : []),
    ...(omlxActive ? ['omlx'] : []),
    ...(ollamaAvailable ? ['ollama'] : []),
    ...(n.strataAvailable ? ['strata'] : []),
    ...slots.flatMap((s) => s.engines)
  ]);

  const maxTempC = Math.max(
    Number(tel.gpu?.tempC) || 0,
    Number(tel.cpuTempC) || 0,
    Number(fs.cpu_temp_c) || 0
  );

  return {
    nodeId,
    nodeName,
    platform,
    online,
    isAppleSilicon,
    unifiedRamTotalGb,
    unifiedRamFreeGb,
    ramTotalGb: round1(rawRamTotal || unifiedRamTotalGb),
    slots,
    maxSlotVramGb,
    dedicatedVramTotalGb,
    dedicatedVramFreeGb,
    ollamaAvailable,
    splashActive,
    omlxActive,
    builtinActive,
    primaryRole,
    primaryEngine,
    maxConcurrency,
    inFlight,
    tokPerSec,
    avgTokPerSec,
    activeModels,
    engines,
    maxTempC
  };
}

export function summarizeClusterCompute(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  const onlineDesktops = list.filter((n) => n && n.online !== false && !isMobileNode(n));
  const nodeProfiles = onlineDesktops.map(inspectNodeComputeProfile);

  const appleSiliconNodes = nodeProfiles.filter((p) => p.isAppleSilicon).length;
  const totalUnifiedRamGb = round1(nodeProfiles.reduce((s, p) => s + p.unifiedRamTotalGb, 0));
  const cudaGpuNodes = nodeProfiles.filter((p) => p.dedicatedVramTotalGb > 0).length;
  const cudaSlotCount = nodeProfiles.reduce((s, p) => s + p.slots.filter((sl) => sl.kind === 'cuda' || (sl.kind !== 'unified_ram' && sl.kind !== 'cpu' && sl.vram_total_gb > 0)).length, 0);
  const totalDedicatedVramGb = round1(nodeProfiles.reduce((s, p) => s + p.dedicatedVramTotalGb, 0));
  const maxSingleSlotVramGb = round1(nodeProfiles.reduce((m, p) => Math.max(m, p.maxSlotVramGb), 0));
  const embedOnlyGpuNodes = nodeProfiles.filter((p) => p.dedicatedVramTotalGb > 0 && p.primaryRole === 'embed/ocr/cpu').length;
  const llmWorkerNodes = nodeProfiles.filter((p) => p.primaryRole === 'llm-worker').length;
  const totalEffectiveConcurrency = nodeProfiles.reduce((s, p) => s + (p.primaryRole === 'llm-worker' ? p.maxConcurrency : 0), 0);
  const totalRamGb = round1(nodeProfiles.reduce((s, p) => s + (p.ramTotalGb || p.unifiedRamTotalGb || 0), 0));
  const hotNodes = nodeProfiles.filter((p) => p.maxTempC >= 82).length;
  const gpuNodes = cudaGpuNodes + appleSiliconNodes;

  let recommendedPresetId = DEFAULT_PRESET;
  let suggestedMaxParallel = Math.max(1, Math.min(8, totalEffectiveConcurrency || onlineDesktops.length || 1));
  let suggestedPerGpu = Math.max(1, Math.min(4, Math.max(...nodeProfiles.map((p) => p.maxConcurrency || 1), 1)));
  let summary = '';

  if (llmWorkerNodes === 0 && maxSingleSlotVramGb > 0 && maxSingleSlotVramGb <= 4) {
    recommendedPresetId = 'low-vram-sequential';
    suggestedMaxParallel = 1;
    suggestedPerGpu = 1;
    summary = `Chỉ có GPU ≤4GB VRAM (${maxSingleSlotVramGb}GB) — khuyên dùng Tiết kiệm VRAM và gắn vai trò embed/ocr/cpu.`;
  } else if (llmWorkerNodes >= 2 || totalEffectiveConcurrency >= 4) {
    recommendedPresetId = 'parallel-gpu-swarm';
    suggestedMaxParallel = Math.min(8, Math.max(2, totalEffectiveConcurrency));
    summary = `Phát hiện ${llmWorkerNodes} LLM Worker (${appleSiliconNodes} Apple Silicon • ${totalUnifiedRamGb}GB Unified RAM, ${cudaSlotCount} CUDA slot • ${totalDedicatedVramGb}GB VRAM, max slot ${maxSingleSlotVramGb}GB${embedOnlyGpuNodes > 0 ? `, ${embedOnlyGpuNodes} GPU ≤4GB embed/ocr` : ''}) → tối đa ~${totalEffectiveConcurrency} luồng song song.`;
  } else {
    summary = `${onlineDesktops.length} PC online (${totalRamGb}GB RAM, ${totalDedicatedVramGb}GB VRAM, ${totalUnifiedRamGb}GB Unified RAM).`;
  }
  if (hotNodes > 0) summary += ` ⚠️ ${hotNodes} máy nhiệt độ ≥82°C.`;

  return {
    onlineDesktopCount: onlineDesktops.length,
    appleSiliconNodes,
    totalUnifiedRamGb,
    cudaGpuNodes,
    cudaSlotCount,
    totalDedicatedVramGb,
    maxSingleSlotVramGb,
    embedOnlyGpuNodes,
    llmWorkerNodes,
    totalEffectiveConcurrency,
    totalRamGb,
    hotNodes,
    gpuNodes,
    totalVramGb: totalDedicatedVramGb,
    maxSingleVramGb: maxSingleSlotVramGb,
    recommendedPresetId,
    suggestedMaxParallel,
    suggestedPerGpu,
    summary,
    nodeProfiles
  };
}

export function buildCapabilityStages({
  presetId = DEFAULT_PRESET,
  nodes = [],
  orchestratorBrain = null,
  contextOptimizer = null,
  remGraphAvailable = undefined,
  probeRemGraphFn = null,
  logger = console
} = {}) {
  const pid = presetIdFromWorkflowMode(presetId);
  const profiles = (Array.isArray(nodes) ? nodes : []).map(inspectNodeComputeProfile);
  const online = profiles.filter((p) => p.online);
  const embedNode = online.find((p) => p.primaryRole === 'embed/ocr/cpu');
  const resolvedOpt = defaultContextOptimizerRegistry.resolveEffective(
    contextOptimizer || { enabled: false, provider: 'none' },
    { remGraphAvailable, probeRemGraphFn, logger }
  );
  const useRemGraph = Boolean(resolvedOpt.active && isRemGraphProvider(resolvedOpt.provider));

  return [
    {
      id: 'planner',
      label: 'Phân tích & Lập DAG',
      role: 'planner',
      enabled: true,
      preferredNodeId: orchestratorBrain?.node_id || 'auto',
      preferredEngine: orchestratorBrain?.engine || 'auto',
      preferredModel: orchestratorBrain?.model || '',
      parallel: false,
      capabilityHint: 'Não điều phối AI'
    },
    {
      id: 'researcher',
      label: 'Khảo sát & Đọc ngữ cảnh',
      role: 'researcher',
      enabled: true,
      useRemGraph,
      contextOptimizerResolved: {
        active: resolvedOpt.active,
        provider: resolvedOpt.provider,
        fallbackReason: resolvedOpt.fallbackReason || ''
      },
      preferredNodeId: embedNode?.nodeId || 'auto',
      preferredEngine: 'auto',
      preferredModel: '',
      parallel: true,
      capabilityHint: useRemGraph ? 'RemGraph MCP + embed/cpu' : 'embed/cpu'
    },
    {
      id: 'coder',
      label: 'Triển khai / Sửa code song song',
      role: 'coder',
      enabled: true,
      preferredNodeId: 'auto',
      preferredEngine: 'auto',
      preferredModel: '',
      parallel: true,
      targetSlotPolicy: 'splash-or-vram-gt-4gb',
      capabilityHint: 'Mac Mini Splash / builtin slot đủ VRAM'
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
      enabled: pid !== 'research-synthesis',
      preferredNodeId: 'auto',
      preferredEngine: 'shell',
      preferredModel: '',
      parallel: false,
      gpuRequired: false,
      capabilityHint: 'shell thuần CPU (không chiếm GPU)'
    }
  ];
}
