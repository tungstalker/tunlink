/**
 * Equal-Tier Least-Busy + Round-Robin + Parallel-Wave Node Load Balancer (Layer 2 `routing` domain).
 * Fixes starvation when multiple identical nodes (e.g. Quangs-Mac-Mini.local & Tungs-Mac-Mini.local)
 * are online with equal capability scores and 0/4 active slots.
 * Pure ESM, ≤ 180 LOC, zero cross-domain imports, zero npm dependencies.
 */

const defaultCursorMap = new Map();

export function getNodeActiveLoad(node = {}) {
  const activeRaw = node?.activeWorkCount
    ?? node?.active_work?.count
    ?? node?.splash?.activeRequests
    ?? node?.activeRequests
    ?? (node?.busy ? 1 : 0);
  const active = Math.max(0, Number(activeRaw) || 0);
  const maxRaw = node?.maxConcurrency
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
  const ranked = rankEqualTierWithLoadBalance(scoredEntries, opts);
  return ranked[0] || null;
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
