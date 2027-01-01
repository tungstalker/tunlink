/**
 * Single source of truth for TunLink context-window (num_ctx) & VRAM budget policy.
 * Pure Node.js ESM with zero runtime dependencies and zero side effects.
 */

export const CTX_PRESETS = Object.freeze([4096, 8192, 16384, 32768, 65536, 131072]);
export const DYNAMIC_CTX_TIERS = Object.freeze([8192, 16384, 32768, 65536, 131072]);
export const DEFAULT_LIGHT_TIER_MAX_CTX = 4096;
export const MIN_VALID_NUM_CTX = 1024;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function selectDynamicNumCtx({
  estimatedInputTokens = 0,
  outputHeadroom = 2048,
  nodeMaxContext = 0,
  configuredNumCtx = 0
} = {}) {
  const needed = Math.max(
    DYNAMIC_CTX_TIERS[0],
    Math.ceil((Number(estimatedInputTokens) || 0) + (Number(outputHeadroom) || 2048))
  );
  let target = DYNAMIC_CTX_TIERS[DYNAMIC_CTX_TIERS.length - 1];
  for (const tier of DYNAMIC_CTX_TIERS) {
    if (tier >= needed) {
      target = tier;
      break;
    }
  }
  const cfgCtx = Number(configuredNumCtx) || 0;
  if (cfgCtx >= MIN_VALID_NUM_CTX) {
    target = Math.max(target, Math.round(cfgCtx));
  }
  const maxCtx = Number(nodeMaxContext) || 0;
  if (maxCtx >= MIN_VALID_NUM_CTX) {
    target = Math.min(target, Math.round(maxCtx));
  }
  return target;
}

export function snapToCtxPreset(target = 0) {
  const numeric = Number(target) || 0;
  let snapped = CTX_PRESETS[0];
  for (const preset of CTX_PRESETS) {
    if (numeric >= preset) snapped = preset;
  }
  return snapped;
}

export function parseModelContextLimit(name = '') {
  const raw = String(name || '').toLowerCase();
  if (!raw) return 0;
  if (/(?:^|[:\-_/\s])1m\b/.test(raw)) return 1048576;
  const explicitK = raw.match(/(\d{2,3})\s*k\b/);
  if (explicitK) return clamp(Number(explicitK[1]) * 1024, 2048, 1048576);
  if (/512k/.test(raw)) return 524288;
  if (/256k/.test(raw)) return 262144;
  if (/128k/.test(raw)) return 131072;
  if (/long[-_ ]?context/.test(raw)) return 65536;
  const isModernLongCtx = /(qwen4|qwen3|qwen2\.5|gemma3|gemma4|deepseek-r1|llama3\.3|llama4|mistral-small3|phi4)/i.test(raw);
  const billions = raw.match(/(\d+(?:\.\d+)?)b\b/);
  if (billions) {
    const size = Number(billions[1]);
    if (isModernLongCtx) {
      if (size >= 30) return 131072;
      if (size >= 7) return 65536;
      if (size >= 3) return 32768;
      return 16384;
    }
    if (size >= 70) return 65536;
    if (size >= 30) return 65536;
    if (size >= 12) return 32768;
    if (size >= 7) return 16384;
    return 8192;
  }
  return isModernLongCtx ? 32768 : 16384;
}

export function computeVramFallbackCap(vramGb = 0) {
  const gb = Number(vramGb) || 0;
  if (gb >= 64) return 131072;
  if (gb >= 24) return 65536;
  if (gb >= 12) return 32768;
  if (gb >= 8) return 16384;
  if (gb > 0) return 8192;
  return 0;
}

export function computeVramContextCap(vramTotalMb = 0) {
  const vramGb = (Number(vramTotalMb) || 0) / 1024;
  return computeVramFallbackCap(vramGb) || 8192;
}

export function inferMaxContext({
  reportedMax = 0,
  parsedModelMax = 0,
  vramGb = 0,
  sensorMaxCtx = null,
  hasLocalLlm = false
} = {}) {
  const vramFallbackCap = computeVramFallbackCap(vramGb);
  const repMax = Number(reportedMax) || 0;
  const parsedMax = Number(parsedModelMax) || 0;
  const gb = Number(vramGb) || 0;
  const sensorCtx = sensorMaxCtx !== null && sensorMaxCtx !== undefined ? Number(sensorMaxCtx) : null;
  const hasSensor = sensorCtx !== null && Number.isFinite(sensorCtx) && sensorCtx > 0;

  const inferredMaxContext = repMax > 0
    ? repMax
    : (hasSensor
      ? sensorCtx
      : (parsedMax > 0
        ? (vramFallbackCap > 0 && gb <= 8 ? Math.min(parsedMax, vramFallbackCap) : parsedMax)
        : (hasLocalLlm ? (vramFallbackCap || 8192) : 0)));

  return hasSensor
    ? Math.min(inferredMaxContext || sensorCtx, sensorCtx)
    : inferredMaxContext;
}

export function computeCodingDynCap(vramFreeGb = 0) {
  const free = Number(vramFreeGb) || 0;
  if (free >= 48) return 131072;
  if (free >= 16) return 65536;
  return 32768;
}

export function computeLightTierContext({
  vramAvailable = false,
  vramFreeMb = 0,
  vramTotalMb = 0,
  extVramLowForCtx = true,
  envCtx = 0,
  configuredNumCtx = 0,
  lightTierMaxCtx = DEFAULT_LIGHT_TIER_MAX_CTX,
  explicitLightTierMaxCtx = false
} = {}) {
  const baseLightCtx = Number(lightTierMaxCtx) || DEFAULT_LIGHT_TIER_MAX_CTX;
  if (explicitLightTierMaxCtx) {
    return baseLightCtx;
  }
  const freeMb = vramAvailable ? (Number(vramFreeMb) || 0) : 0;
  const totalMb = Number(vramTotalMb) || 0;
  const cfgNumCtx = Number(configuredNumCtx) || 0;
  const resolvedEnvCtx = Math.max(0, Math.round(Number(envCtx) || 0));
  const vramCap = computeVramContextCap(totalMb);
  const safeConfiguredCeiling = totalMb >= 65536 ? 131072 : (totalMb >= 16384 ? 65536 : 32768);
  const configuredLightCtx = (extVramLowForCtx && cfgNumCtx >= 8192)
    ? Math.min(cfgNumCtx, safeConfiguredCeiling)
    : 0;

  if (vramAvailable && freeMb >= 16384) {
    return Math.max(32768, resolvedEnvCtx, configuredLightCtx, extVramLowForCtx ? vramCap : 32768);
  }
  if (vramAvailable && freeMb >= 8192) {
    return Math.max(16384, configuredLightCtx, extVramLowForCtx ? Math.min(32768, vramCap) : 16384);
  }
  return Math.max(
    baseLightCtx,
    configuredLightCtx,
    (vramAvailable && freeMb >= 4096 && extVramLowForCtx) ? 8192 : 0
  );
}

export function resolveNodeNumCtx(node = {}, fallbackCtx = 8192) {
  const n = node && typeof node === 'object' ? node : {};
  return Number(
    n.hostSensor?.max_ctx ||
    n.max_ctx ||
    n.ollama?.loadedModels?.[0]?.contextLength ||
    n.localAiConfig?.ollama?.ollamaNumCtx ||
    n.ollamaNumCtx ||
    n.ollama?.numCtx ||
    fallbackCtx ||
    8192
  );
}

export function computeEffectiveSwarmContext(nodes = []) {
  if (!Array.isArray(nodes) || nodes.length === 0) return 0;
  return nodes.reduce((max, entry) => {
    if (typeof entry === 'number') {
      return Number.isFinite(entry) ? Math.max(max, entry) : max;
    }
    const ctx = entry && typeof entry === 'object'
      ? (Number(entry.numCtx) || resolveNodeNumCtx(entry, 0))
      : 0;
    return Math.max(max, ctx);
  }, 0);
}

export function getWorkerFileCharBudget(activeNumCtx = 0) {
  const ctx = Number(activeNumCtx) || 0;
  if (ctx >= 65536) return 32000;
  if (ctx >= 32768) return 16000;
  if (ctx >= 16384) return 10000;
  return 6000;
}

export function resolveContextPolicy(context = '') {
  const normalized = String(context || '').toLowerCase().trim();
  
  const policies = {
    'help-requests': { routeTarget: '/api/help-requests', handlerKind: 'help-requests' },
    'metrics': { routeTarget: '/api/metrics', handlerKind: 'metrics' },
    'health': { routeTarget: '/api/health', handlerKind: 'health' },
  };
  
  const policy = policies[normalized];
  if (policy) {
    return { ...policy, matched: true };
  }
  
  return { 
    routeTarget: '/api/default', 
    handlerKind: 'default', 
    matched: false,
    originalContext: context
  };
}
