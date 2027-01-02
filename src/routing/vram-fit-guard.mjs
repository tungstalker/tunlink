/**
 * VRAM-Fit Guard, Alternative Node Routing, Hub-Relay Engine Allowlist,
 * and Best-Effort Ollama Timeout Unload (zero local imports).
 */

export const VRAM_FIT_MAX_RATIO = 0.90;

export const SWARM_PEER_RELAY_ALLOWED_ENGINES = Object.freeze([
  'local-ai',
  'strata',
  'basalt',
  'magnitude',
  'splash',
  'omlx',
  'lmstudio',
  'unsloth',
  'gpt4all'
]);

const CAPABILITY_RANK = [
  /qwen4/i,
  /70b|72b/i,
  /32b|35b/i,
  /24b|27b/i,
  /14b|12b/i,
  /7b|8b|9b/i,
  /3b|4b/i
];

const QUANT_MULTIPLIERS = [
  { re: /fp16|f16/i, mult: 2.0 },
  { re: /q8/i, mult: 1.5 },
  { re: /iq2/i, mult: 0.65 },
  { re: /iq3/i, mult: 0.8 }
];

const SIZE_BUCKETS = [
  { re: /qwen4.*35b/i, base: null },
  { re: /70b|72b/i, base: 42 },
  { re: /32b|35b/i, base: 21 },
  { re: /27b|24b/i, base: 17 },
  { re: /14b|12b/i, base: 9 },
  { re: /7b|8b|9b/i, base: 5 },
  { re: /3b|4b/i, base: 2.6 },
  { re: /0\.5b|1b|1\.5b|2b/i, base: 1.2 }
];

function nameFromEntry(entry) {
  if (typeof entry === 'string') return entry.trim();
  if (entry && typeof entry === 'object') {
    return String(entry.name || entry.model || entry.id || '').trim();
  }
  return '';
}

function sizeFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  if (typeof entry.sizeGb === 'number' && entry.sizeGb > 0) return Number(entry.sizeGb.toFixed(2));
  if (typeof entry.size === 'number' && entry.size > 0) return Number((entry.size / 1e9).toFixed(2));
  if (typeof entry.size_vram === 'number' && entry.size_vram > 0) return Number((entry.size_vram / 1e9).toFixed(2));
  return 0;
}

function heuristicSizeGb(name) {
  const clean = String(name || '');
  if (!clean) return 0;
  for (const bucket of SIZE_BUCKETS) {
    if (!bucket.re.test(clean)) continue;
    let base = bucket.base === null
      ? (/mlx|4bit/i.test(clean) ? 20.5 : 33.5)
      : bucket.base;
    for (const q of QUANT_MULTIPLIERS) {
      if (q.re.test(clean)) {
        base *= q.mult;
        break;
      }
    }
    return Number(base.toFixed(2));
  }
  return 0;
}

export function estimateModelSizeGb(modelEntry) {
  if (typeof modelEntry === 'string') return heuristicSizeGb(modelEntry);
  if (!modelEntry || typeof modelEntry !== 'object') return 0;
  const direct = sizeFromEntry(modelEntry);
  if (direct > 0) return direct;
  const name = nameFromEntry(modelEntry);
  return name ? heuristicSizeGb(name) : 0;
}

export function checkModelVramFit({
  model,
  vramGb = 0,
  maxRatio = VRAM_FIT_MAX_RATIO,
  ramGb = 0,
  platform = '',
  unifiedMemory = false
} = {}) {
  const modelName = nameFromEntry(model);
  const estimatedGb = estimateModelSizeGb(model);
  const rawVram = Number(vramGb) || 0;
  const rawRam = Number(ramGb) || 0;
  const effectiveVramGb = Number.isFinite(rawVram) && rawVram > 0
    ? rawVram
    : ((platform === 'darwin' || unifiedMemory) && Number.isFinite(rawRam) && rawRam > 0 ? Number((rawRam * 0.75).toFixed(2)) : 0);
  if (!Number.isFinite(effectiveVramGb) || effectiveVramGb <= 0) {
    return { fits: false, reason: 'INVALID_VRAM_VALUE' };
  }
  const capRatio = Number.isFinite(maxRatio) && maxRatio > 0 ? maxRatio : VRAM_FIT_MAX_RATIO;
  const limitGb = Number((effectiveVramGb * capRatio).toFixed(2));
  const ratio = Number.isFinite(estimatedGb) && estimatedGb > 0 ? Number((estimatedGb / effectiveVramGb).toFixed(3)) : 0;
  const fits = !(Number.isFinite(estimatedGb) && estimatedGb > limitGb);
  return {
    fits,
    modelName,
    estimatedGb,
    vramGb: effectiveVramGb,
    limitGb,
    ratio,
    reason: fits ? 'OK' : 'MODEL_EXCEEDS_VRAM_CAP'
  };
}

function capabilityRank(name) {
  for (let i = 0; i < CAPABILITY_RANK.length; i += 1) {
    if (CAPABILITY_RANK[i].test(String(name || ''))) return i;
  }
  return CAPABILITY_RANK.length;
}

export function pickVramFittingModel({
  models = [],
  modelSizes = null,
  preferred = '',
  loadedModels = [],
  bad = '',
  vramGb = 0,
  maxRatio = VRAM_FIT_MAX_RATIO,
  ramGb = 0,
  platform = ''
} = {}) {
  const skippedOversized = [];
  const fitting = [];
  const badStr = typeof bad === 'string' ? bad.trim() : '';
  const badRe = bad instanceof RegExp ? bad : null;

  for (const m of Array.isArray(models) ? models : []) {
    const entry = typeof m === 'string' ? { name: m.trim(), model: m.trim() } : { ...m };
    const name = nameFromEntry(entry);
    if (!name) continue;
    entry.name = name;
    if (badRe ? badRe.test(name) : (badStr && badStr === name)) continue;

    if (modelSizes && typeof modelSizes === 'object' && !sizeFromEntry(entry)) {
      const sz = modelSizes[name];
      if (typeof sz === 'number' && sz > 0) entry.sizeGb = sz;
      else if (sz && typeof sz === 'object') {
        const parsed = sizeFromEntry(sz);
        if (parsed > 0) entry.sizeGb = parsed;
      }
    }

    const fit = checkModelVramFit({ model: entry, vramGb, maxRatio, ramGb, platform });
    if (fit.fits) {
      fitting.push({ entry, fit });
    } else {
      skippedOversized.push({ name, estimatedGb: fit.estimatedGb, limitGb: fit.limitGb });
    }
  }

  if (fitting.length === 0) {
    return { model: '', fits: false, fit: null, skippedOversized, reason: 'NO_MODEL_FITS_VRAM' };
  }

  const prefClean = String(preferred || '').trim();
  const loadedNames = new Set(
    (Array.isArray(loadedModels) ? loadedModels : []).map(nameFromEntry).filter(Boolean)
  );
  const prefHit = prefClean ? fitting.find((f) => f.entry.name === prefClean) : null;
  if (prefHit && (loadedNames.size === 0 || loadedNames.has(prefClean))) {
    return {
      model: prefHit.entry.name,
      fits: true,
      fit: prefHit.fit,
      skippedOversized,
      stickyLoaded: loadedNames.has(prefClean),
      reason: 'OK'
    };
  }
  if (loadedNames.size > 0) {
    const loadedHit = fitting.find((f) => loadedNames.has(f.entry.name));
    if (loadedHit) {
      return {
        model: loadedHit.entry.name,
        fits: true,
        fit: loadedHit.fit,
        skippedOversized,
        stickyLoaded: true,
        reason: 'STICKY_LOADED'
      };
    }
  }
  if (prefHit) {
    return { model: prefHit.entry.name, fits: true, fit: prefHit.fit, skippedOversized, reason: 'OK' };
  }

  fitting.sort((a, b) => {
    const ra = capabilityRank(a.entry.name);
    const rb = capabilityRank(b.entry.name);
    if (ra !== rb) return ra - rb;
    return b.fit.estimatedGb - a.fit.estimatedGb;
  });

  const best = fitting[0];
  return { model: best.entry.name, fits: true, fit: best.fit, skippedOversized, reason: 'OK' };
}

function getRunningEngineModels(node, type) {
  const detList = Array.isArray(node?.detected_engines) ? node.detected_engines : [];
  const detObj = detList.find((e) => e && typeof e === 'object' && String(e.type || '').toLowerCase() === type);
  if (detObj && detObj.running && Array.isArray(detObj.active_models) && detObj.active_models.length > 0) {
    return detObj.active_models.map(nameFromEntry).filter(Boolean);
  }
  if (type === 'splash' && node?.splashAvailable && Array.isArray(node.splashModels) && node.splashModels.length > 0) {
    return node.splashModels.map(nameFromEntry).filter(Boolean);
  }
  if (type === 'omlx' && node?.omlxAvailable && Array.isArray(node.omlxModels) && node.omlxModels.length > 0) {
    return node.omlxModels.map(nameFromEntry).filter(Boolean);
  }
  return [];
}

function getNodeInFlightCount(activeWorkByNode, node) {
  let count = 0;
  const nodeId = String(node?.nodeId || '').trim();
  if (activeWorkByNode && nodeId) {
    const entry = activeWorkByNode instanceof Map
      ? activeWorkByNode.get(nodeId)
      : activeWorkByNode[nodeId];
    if (typeof entry === 'number' && Number.isFinite(entry)) count = Math.max(0, entry);
    else if (entry && typeof entry.size === 'number') count = Math.max(0, entry.size);
    else if (entry && typeof entry.count === 'number') count = Math.max(0, entry.count);
  }
  const reported = Number(node?.inFlight ?? node?.activeCount ?? 0);
  if (Number.isFinite(reported) && reported > count) count = reported;
  if (count === 0 && node?.busy === true) count = 1;
  return count;
}

export function findAlternativeNodeForModel({
  nodes = [],
  excludeNodeId = '',
  model = '',
  maxRatio = VRAM_FIT_MAX_RATIO,
  activeWorkByNode = null,
  roundRobinState = null
} = {}) {
  const online = (Array.isArray(nodes) ? nodes : []).filter(
    (n) => n && n.online !== false && n.nodeId && n.nodeId !== excludeNodeId
  );
  if (online.length === 0) return null;

  // 1. Prefer online Apple Silicon / MLX nodes running splash or omlx,
  //    load-balanced by in-flight count + round-robin cursor across equal-ranked nodes.
  const mlxCandidates = [];
  for (const n of online) {
    const detList = Array.isArray(n.detected_engines) ? n.detected_engines : [];
    const inFlight = getNodeInFlightCount(activeWorkByNode, n);
    for (const eng of ['splash', 'omlx']) {
      const active = getRunningEngineModels(n, eng);
      if (active.length === 0) continue;
      const unifiedMemory = n.platform === 'darwin';
      const vramGb = Number(n.vramGb || n.gpu?.vramGb || 0);
      const ramGb = Number(n.ramGb || n.ram?.totalGb || 0);
      const pickedModel = (model && active.includes(model)) ? model : active[0];
      const fit = checkModelVramFit({ model: pickedModel, vramGb, maxRatio, ramGb, platform: n.platform || '', unifiedMemory });
      if (fit.fits || (fit.reason === 'INVALID_VRAM_VALUE' && active.includes(pickedModel))) {
        const det = detList.find((e) => e && String(e.type || '').toLowerCase() === eng);
        const slotLimit = Math.max(1, Number(det?.max_concurrency) || 4);
        const exactMatch = Boolean(model && active.includes(model));
        mlxCandidates.push({
          node: n,
          engine: eng,
          model: pickedModel,
          inFlight,
          loadRatio: inFlight / slotLimit,
          exactMatch,
          score: (n.platform === 'darwin' ? 10 : 0) + (eng === 'splash' ? 5 : 2) + (exactMatch ? 20 : 0),
          reason: `VRAM-Fit reroute → ${n.nodeName || n.nodeId} (${eng}: ${pickedModel})`
        });
      }
    }
  }
  if (mlxCandidates.length > 0) {
    mlxCandidates.sort((a, b) =>
      (Number(b.exactMatch) - Number(a.exactMatch))
      || (a.inFlight - b.inFlight)
      || (a.loadRatio - b.loadRatio)
      || (b.score - a.score)
      || String(a.node.nodeId).localeCompare(String(b.node.nodeId))
    );
    const top = mlxCandidates[0];
    const tied = mlxCandidates.filter(
      (c) => c.exactMatch === top.exactMatch && c.inFlight === top.inFlight && c.score === top.score
    );
    let best = top;
    if (tied.length > 1 && roundRobinState && typeof roundRobinState === 'object') {
      const idx = Math.abs(Number(roundRobinState.mlxCursor) || 0) % tied.length;
      best = tied[idx];
      roundRobinState.mlxCursor = (idx + 1) % tied.length;
    }
    return { node: best.node, engine: best.engine, model: best.model, reason: best.reason };
  }

  // 2. Fallback: online ollama nodes where a model fits within VRAM cap
  const ollamaCandidates = [];
  for (const n of online) {
    const hasOllama = Boolean(n.ollamaAvailable || n.ollama?.available);
    if (!hasOllama) continue;
    const rawModels = Array.isArray(n.ollama?.models) && n.ollama.models.length > 0
      ? n.ollama.models
      : (Array.isArray(n.models) ? n.models : []);
    if (rawModels.length === 0) continue;
    const vramGb = Number(n.vramGb || n.gpu?.vramGb || 0);
    const ramGb = Number(n.ramGb || n.ram?.totalGb || 0);
    const picked = pickVramFittingModel({
      models: rawModels,
      modelSizes: n.modelSizes || null,
      preferred: model || n.activeModel || '',
      vramGb,
      maxRatio,
      ramGb,
      platform: n.platform || ''
    });
    if (!picked.fits || !picked.model) continue;
    ollamaCandidates.push({
      node: n,
      engine: 'local-ai',
      model: picked.model,
      exactMatch: Boolean(model && picked.model === model),
      inFlight: getNodeInFlightCount(activeWorkByNode, n),
      vramGb,
      reason: `VRAM-Fit reroute → ${n.nodeName || n.nodeId} (ollama: ${picked.model})`
    });
  }
  if (ollamaCandidates.length === 0) return null;
  ollamaCandidates.sort((a, b) =>
    (Number(b.exactMatch) - Number(a.exactMatch))
    || (a.inFlight - b.inFlight)
    || (b.vramGb - a.vramGb)
    || String(a.node.nodeId).localeCompare(String(b.node.nodeId))
  );
  const best = ollamaCandidates[0];
  return { node: best.node, engine: best.engine, model: best.model, reason: best.reason };
}

export async function unloadOllamaModelBestEffort({
  ollamaUrl,
  model,
  authHeaders = null,
  fetchFn = fetch,
  timeoutMs = 4000
} = {}) {
  try {
    const rawUrl = String(ollamaUrl || '').trim();
    const cleanModel = String(model || '').trim();
    if (!rawUrl || !cleanModel) {
      return { ok: false, error: 'MISSING_ARGS' };
    }
    const base = rawUrl.replace(/\/api\/(?:chat|generate)\/?$/i, '').replace(/\/+$/, '');
    if (!base) return { ok: false, error: 'MISSING_ARGS' };

    const headers = { 'Content-Type': 'application/json', ...(authHeaders || {}) };
    const res = await fetchFn(`${base}/api/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: cleanModel, prompt: '', stream: false, keep_alive: 0 }),
      signal: AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 4000))
    });
    return { ok: Boolean(res?.ok), status: Number(res?.status) || 0 };
  } catch (err) {
    return { ok: false, error: String(err?.message || err || 'unload failed') };
  }
}
