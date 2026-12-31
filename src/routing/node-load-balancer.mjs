/**
 * Equal-Tier Least-Busy + Round-Robin + Parallel-Wave Node Load Balancer (Layer 2 `routing` domain).
 * Fixes starvation when multiple identical nodes (e.g. Quangs-Mac-Mini.local & Tungs-Mac-Mini.local)
 * are online with equal capability scores and 0/4 active slots.
 * Pure ESM, ≤ 180 LOC, zero cross-domain imports, zero npm dependencies.
 */

import { estimateModelTierScore } from './orchestrator-brain.mjs';

const defaultCursorMap = new Map();
const BLOCKED_SYNTH_HOST_STATES = new Set(['GAMING', 'HEAVY_GPU']);
const NON_LLM_SYNTH_ENGINES = new Set([
  'shell',
  'android-agent',
  'android-gemini',
  'computer-control',
  'browser-control',
  'vm-agent',
  'cloud-action',
  'image-gen'
]);
const UTILITY_ONLY_MODEL_RE = /(embed|rerank|bge-|ocr|whisper|tts)/i;
const SYNTH_ROLE_RE = /(research|review|analy|synth|report|plan)/i;
const SYNTH_TEXT_RE = /(tổng\s*hợp|báo\s*cáo|phân\s*tích|tóm\s*tắt|đánh\s*giá|nhận\s*xét|kết\s*luận|suy\s*luận|so\s*sánh|giải\s*thích|synthesi[sz]|analy[sz]|summar|report|reason|compar|review|diagnos)/i;

function normalizeModelName(m) {
  if (!m) return '';
  if (typeof m === 'string') return m.trim();
  return String(m.name || m.model || m.id || '').trim();
}

function isShellLikeSubtask(sub = {}) {
  const eng = String(sub?.engine || '').trim().toLowerCase();
  if (eng === 'shell' || eng === 'bash' || eng === 'sh' || eng === 'zsh' || eng === 'powershell' || eng === 'pwsh' || eng === 'cmd') return true;
  return String(sub?.subtaskType || sub?.type || '').trim().toLowerCase() === 'shell_command';
}

export function isSynthesisOrAnalysisSubtask(sub = {}, allSubtasks = []) {
  if (!sub || typeof sub !== 'object') return false;
  const eng = String(sub.engine || '').trim().toLowerCase();
  if (NON_LLM_SYNTH_ENGINES.has(eng) || eng.startsWith('ecosystem:')) return false;
  if (isShellLikeSubtask(sub)) return false;
  if (Array.isArray(sub.targetFiles) && sub.targetFiles.length > 0) return false;

  const role = String(sub.role || '').trim();
  if (role && SYNTH_ROLE_RE.test(role)) return true;

  const combinedText = `${sub.title || ''} ${sub.instruction || ''} ${sub.description || ''}`;
  if (SYNTH_TEXT_RE.test(combinedText)) return true;

  const deps = Array.isArray(sub.deps) ? sub.deps.map((d) => String(d)) : [];
  if (deps.length > 0 && Array.isArray(allSubtasks) && allSubtasks.length > 0) {
    const depSet = new Set(deps);
    const hasShellUpstream = allSubtasks.some((u, idx) => {
      if (!u || typeof u !== 'object') return false;
      const uid = String(u.id || `sub-${idx + 1}`);
      return depSet.has(uid) && isShellLikeSubtask(u);
    });
    if (hasShellUpstream) return true;
  }
  return false;
}

function collectNodeLocalLlmPairs(node = {}) {
  const pairs = [];
  const addList = (list, engine, bonus) => {
    for (const raw of Array.isArray(list) ? list : []) {
      const model = normalizeModelName(raw);
      if (model) pairs.push({ engine, model, bonus });
    }
  };
  const activeModel = normalizeModelName(node.activeModel);

  addList(node.splashModels, 'splash', 18);
  if ((!Array.isArray(node.splashModels) || node.splashModels.length === 0) && node.splashAvailable && activeModel) {
    pairs.push({ engine: 'splash', model: activeModel, bonus: 18 });
  }
  addList(node.omlxModels, 'omlx', 18);
  if ((!Array.isArray(node.omlxModels) || node.omlxModels.length === 0) && node.omlxAvailable && activeModel) {
    pairs.push({ engine: 'omlx', model: activeModel, bonus: 18 });
  }
  addList(node.strataModels, 'strata', 4);
  addList(node.basaltModels, 'basalt', 4);
  addList(node.magnitudeModels, 'magnitude', 4);
  addList(node.lmstudioModels, 'lmstudio', 4);
  addList(node.unslothModels, 'unsloth', 4);

  const hasOllama = Boolean(node.ollamaAvailable || node.ollama?.available);
  const hasAnyLocal = Boolean(
    hasOllama
    || node.splashAvailable
    || node.omlxAvailable
    || node.lmstudioAvailable
    || node.unslothAvailable
    || node.strataAvailable
  );
  if (hasAnyLocal) {
    const inferredEng = hasOllama
      ? 'local-ai'
      : (node.splashAvailable ? 'splash'
        : (node.omlxAvailable ? 'omlx'
          : (node.strataAvailable ? 'strata'
            : (node.lmstudioAvailable ? 'lmstudio'
              : (node.unslothAvailable ? 'unsloth' : 'local-ai')))));
    const inferredBonus = (inferredEng === 'splash' || inferredEng === 'omlx') ? 18 : 0;
    addList(node.models, inferredEng, inferredBonus);
    addList(node.ollama?.models, hasOllama ? 'local-ai' : inferredEng, hasOllama ? 0 : inferredBonus);
    if (activeModel) pairs.push({ engine: inferredEng, model: activeModel, bonus: inferredBonus });
  }

  // Deduplicate by engine+model preserving highest bonus
  const dedupMap = new Map();
  for (const p of pairs) {
    const key = `${p.engine}::${p.model.toLowerCase()}`;
    const prev = dedupMap.get(key);
    if (!prev || p.bonus > prev.bonus) dedupMap.set(key, p);
  }
  const all = [...dedupMap.values()];
  const nonUtility = all.filter((p) => !UTILITY_ONLY_MODEL_RE.test(p.model));
  return nonUtility.length > 0 ? nonUtility : all;
}

/**
 * Select the strongest online desktop Local LLM worker for synthesis/analysis subtasks.
 * Always prefers top-tier models (e.g. Qwen4-35B on Mac Mini Splash) with free capacity,
 * balanced evenly across equal-tier nodes, falling back to smaller models (e.g. 7B)
 * only when all stronger nodes are offline or saturated.
 */
export function selectStrongestSynthesisWorker(
  roster = [],
  {
    activeLoadByNode = {},
    excludeNodeIds = [],
    poolKey = 'synthesis-worker',
    scoreTolerance = 10,
    advanceCursor = true,
    requireCapacity = false
  } = {}
) {
  const excluded = new Set((Array.isArray(excludeNodeIds) ? excludeNodeIds : []).filter(Boolean).map(String));
  const list = Array.isArray(roster) ? roster : [];
  const entries = [];

  for (const node of list) {
    if (!node || typeof node !== 'object') continue;
    if (node.online === false) continue;
    if (node.deviceType === 'mobile' || String(node.platform || '').toLowerCase() === 'android') continue;
    const nodeId = String(node.nodeId || node.id || '').trim();
    if (!nodeId || excluded.has(nodeId)) continue;
    const hs = String(node.host_state || node.hostState || 'IDLE').trim().toUpperCase();
    if (BLOCKED_SYNTH_HOST_STATES.has(hs)) continue;

    const pairs = collectNodeLocalLlmPairs(node);
    if (pairs.length === 0) continue;

    const memGb = Number(node.vramGb || node.ramGb || node.ram?.totalGb || 0) || 0;
    const memBonus = Math.min(8, memGb * 0.15);
    let best = null;
    for (const p of pairs) {
      const sc = estimateModelTierScore(p.model) + p.bonus + memBonus;
      if (!best || sc > best.score) best = { engine: p.engine, model: p.model, score: Math.round(sc * 10) / 10 };
    }
    if (!best) continue;

    const baseLoad = getNodeActiveLoad(node);
    const inWaveLoad = Math.max(0, Number(activeLoadByNode?.[nodeId]) || 0);
    const effectiveActive = baseLoad.active + inWaveLoad;
    const maxConcurrency = baseLoad.maxConcurrency;
    const hasCapacity = effectiveActive < maxConcurrency;

    entries.push({
      node,
      nodeId,
      nodeName: node.nodeName || nodeId,
      engine: best.engine,
      model: best.model,
      score: best.score,
      hasCapacity,
      activeLoad: effectiveActive,
      maxConcurrency,
      _balNode: { ...node, activeWorkCount: effectiveActive, maxConcurrency }
    });
  }

  if (entries.length === 0) return null;

  const withCapacity = entries.filter((e) => e.hasCapacity);
  const saturated = entries.filter((e) => !e.hasCapacity);

  const rankedWithCapacity = withCapacity.length > 0
    ? rankEqualTierWithLoadBalance(
      withCapacity.map((e) => ({ node: e._balNode, score: e.score, _orig: e })),
      { poolKey, scoreTolerance, advanceCursor }
    ).map((x) => x._orig)
    : [];

  const rankedSaturated = saturated.sort((a, b) => (
    ((a.activeLoad / a.maxConcurrency) - (b.activeLoad / b.maxConcurrency))
    || (b.score - a.score)
  ));

  if (requireCapacity && rankedWithCapacity.length === 0) return null;

  const rankedCandidates = [...rankedWithCapacity, ...rankedSaturated].map(({ _balNode, ...rest }) => rest);
  const picked = rankedCandidates[0];
  if (!picked) return null;

  const capLabel = `${picked.activeLoad}/${picked.maxConcurrency} luồng`;
  const reason = picked.hasCapacity
    ? `Ưu tiên synthesis model mạnh ${picked.model} (${picked.engine}, ${capLabel})`
    : `Tất cả node mạnh đang kín tải → fallback ${picked.model} (${picked.engine}, ${capLabel})`;

  return {
    ...picked,
    rankedCandidates,
    reason
  };
}

export function getNodeActiveLoad(node = {}) {
  const activeRaw = node?.activeWorkCount
    ?? node?.active_work?.count
    ?? node?.splash?.activeRequests
    ?? node?.activeRequests
    ?? (node?.busy ? 1 : 0);
  const active = Math.max(0, Number(activeRaw) || 0);
  const maxRaw = node?.maxConcurrency
    ?? node?.max_concurrency
    ?? node?.splash?.maxConcurrency
    ?? node?.omlx?.maxConcurrency
    ?? 4;
  const maxConcurrency = Math.max(1, Number(maxRaw) || 4);
  return {
    active,
    maxConcurrency,
    loadRatio: active / maxConcurrency,
    hasCapacity: active < maxConcurrency
  };
}

function getEntryNode(entry) {
  return entry?.node && typeof entry.node === 'object' ? entry.node : entry;
}

function getEntryScore(entry) {
  return Number(entry?.score) || 0;
}

/**
 * Reorder already-score-sorted entries so equal-tier top candidates pick least-busy first,
 * and rotate ties round-robin across calls so no peer (e.g. Tungs-Mac-Mini.local) is starved.
 */
export function rankEqualTierWithLoadBalance(
  scoredEntries = [],
  {
    poolKey = 'default',
    scoreTolerance = 8,
    advanceCursor = true,
    cursorMap = defaultCursorMap
  } = {}
) {
  const list = Array.isArray(scoredEntries) ? [...scoredEntries] : [];
  if (list.length <= 1) return list;

  list.sort((a, b) => getEntryScore(b) - getEntryScore(a));
  const bestScore = getEntryScore(list[0]);
  const topTier = [];
  const rest = [];
  for (const entry of list) {
    if (bestScore - getEntryScore(entry) <= scoreTolerance) {
      topTier.push(entry);
    } else {
      rest.push(entry);
    }
  }
  if (topTier.length <= 1) return [...topTier, ...rest];

  const withLoad = topTier.map((entry, idx) => ({
    entry,
    idx,
    load: getNodeActiveLoad(getEntryNode(entry))
  }));
  withLoad.sort((a, b) => (
    (a.load.loadRatio - b.load.loadRatio)
    || (a.load.active - b.load.active)
    || (getEntryScore(b.entry) - getEntryScore(a.entry))
    || (a.idx - b.idx)
  ));

  const minRatio = withLoad[0].load.loadRatio;
  const minActive = withLoad[0].load.active;
  const tied = [];
  const busier = [];
  for (const item of withLoad) {
    if (item.load.loadRatio === minRatio && item.load.active === minActive) {
      tied.push(item.entry);
    } else {
      busier.push(item.entry);
    }
  }

  let orderedTied = tied;
  if (tied.length > 1 && cursorMap && typeof cursorMap.get === 'function') {
    const key = String(poolKey || 'default');
    const cursor = Number(cursorMap.get(key)) || 0;
    const offset = cursor % tied.length;
    orderedTied = [...tied.slice(offset), ...tied.slice(0, offset)];
    if (advanceCursor && typeof cursorMap.set === 'function') {
      cursorMap.set(key, cursor + 1);
    }
  }

  return [...orderedTied, ...busier, ...rest];
}

export function pickLeastBusyBalancedNode(scoredEntries = [], opts = {}) {
  const rawList = Array.isArray(scoredEntries) ? scoredEntries.filter(Boolean) : [];
  if (rawList.length === 0) return null;
  // Exclude entries with unknown or stale samples (e.g. invalid score or offline/unhealthy nodes)
  const validEntries = rawList.filter((entry) => {
    if (!entry) return false;
    const node = getEntryNode(entry);
    if (node && (node.online === false || node.healthy === false || node.status === 'stale' || node.status === 'offline')) {
      return false;
    }
    const sc = getEntryScore(entry);
    return typeof sc === 'number' && Number.isFinite(sc) && sc > 0;
  });
  if (validEntries.length === 0) return null;

  const ranked = rankEqualTierWithLoadBalance(validEntries, opts);
  if (ranked && ranked.length > 0) return ranked[0];
  return validEntries.sort((a, b) => (
    (getEntryScore(b) - getEntryScore(a)) ||
    String(a?.nodeId || a?.node?.nodeId || '').localeCompare(String(b?.nodeId || b?.node?.nodeId || ''))
  ))[0] || null;
}

/**
 * Distribute parallel wave subtasks across eligible equal-tier nodes using virtual load tracking
 * so a 2-subtask wave splits simultaneously across both Mac Minis.
 */
export function distributeWaveSubtasksAcrossNodes(
  subtasks = [],
  rankedNodes = [],
  { scoreTolerance = 10, startCursor = 0 } = {}
) {
  const tasks = Array.isArray(subtasks) ? subtasks : [];
  const nodes = Array.isArray(rankedNodes) ? rankedNodes.filter(Boolean) : [];
  if (tasks.length === 0 || nodes.length === 0) return [];

  const sortedNodes = [...nodes].sort((a, b) => getEntryScore(b) - getEntryScore(a));
  const bestScore = getEntryScore(sortedNodes[0]);
  const pool = sortedNodes.filter((n) => (bestScore - getEntryScore(n)) <= scoreTolerance);
  const effectivePool = pool.length > 0 ? pool : sortedNodes;

  const assigned = new Map();
  let cursor = Math.max(0, Number(startCursor) || 0);

  return tasks.map((subtask) => {
    const withVirtual = effectivePool.map((entry, idx) => {
      const node = getEntryNode(entry);
      const id = String(node?.nodeId || node?.id || idx);
      const base = getNodeActiveLoad(node);
      const virt = assigned.get(id) || 0;
      const totalActive = base.active + virt;
      return {
        entry,
        node,
        id,
        totalActive,
        ratio: totalActive / base.maxConcurrency,
        idx
      };
    });

    withVirtual.sort((a, b) => (a.ratio - b.ratio) || (a.totalActive - b.totalActive) || (a.idx - b.idx));
    const minRatio = withVirtual[0].ratio;
    const minActive = withVirtual[0].totalActive;
    const tied = withVirtual.filter((x) => x.ratio === minRatio && x.totalActive === minActive);
    const chosen = tied[cursor % tied.length] || withVirtual[0];
    cursor += 1;
    assigned.set(chosen.id, (assigned.get(chosen.id) || 0) + 1);
    return { subtask, node: chosen.node, entry: chosen.entry };
  });
}

export function resetLoadBalancerCursors() {
  defaultCursorMap.clear();
}
