/**
 * Local-First Policy for Mac Mini M6 nodes (Layer 2 routing domain).
 * Ensures LLM / map-reduce / analysis / writing subtasks prefer local Mac Mini M6 nodes
 * before falling back to external-api / auto-rotate (Cloud).
 * Supports both legacy test descriptors ({ name, splashActive, slots, maxSlots })
 * and live TunLink roster nodes ({ nodeId, nodeName, platform, online, splashAvailable, activeWorkCount, maxConcurrency }).
 */

const MAC_MINI_M6_NODES = [
  'Quangs-Mac-Mini.local',
  'Tungs-Mac-Mini.local',
];

const LOCAL_FIRST_TASK_TYPES = new Set([
  'llm',
  'map-1',
  'map-2',
  'map-3',
  'analysis',
  'writing',
  'coding',
  'review',
  'test',
]);

function getNodeName(node) {
  return String(node?.nodeName || node?.name || node?.id || '').trim();
}

function getNodeId(node) {
  if (!node || typeof node !== 'object') return '';
  return String(node?.nodeId || node?.id || node?.nodeName || node?.name || '').trim();
}

function isMacMiniM6Node(node) {
  if (!node || typeof node !== 'object') return false;
  const name = getNodeName(node);
  if (!name) return false;
  if (MAC_MINI_M6_NODES.includes(name)) return true;
  if (!/mac[\s-]*mini/i.test(name)) return false;
  const platform = String(node.platform || '').toLowerCase();
  const gpuText = String(node.gpu?.name || node.gpu || '');
  return platform === 'darwin' || /apple\s*m\d/i.test(gpuText);
}

function resolveNodeEngine(node) {
  if (!node || typeof node !== 'object') return 'local-ai';
  if (node?.splashActive === true || node?.splashAvailable === true) return 'splash';
  if (Array.isArray(node?.detected_engines) && node.detected_engines.some((e) => e && e?.running && String(e.type || '').toLowerCase() === 'splash')) {
    return 'splash';
  }
  return 'local-ai';
}

/**
 * Check if a node is a Mac Mini M6 and currently online with available slots.
 * @param {object} node
 * @returns {boolean}
 */
export function isMacMiniM6Available(node) {
  if (!node || typeof node !== 'object') return false;
  if (!isMacMiniM6Node(node)) return false;
  let isOnline = false;
  if (node.splashActive !== undefined) {
    isOnline = node.splashActive === true;
  } else if (node.splashAvailable !== undefined) {
    isOnline = node.splashAvailable === true && node.online !== false;
  } else {
    isOnline = node.online !== false && String(node.status || 'online').toLowerCase() === 'online';
  }
  const usedNum = Number(node.slots ?? node.activeWorkloadCount ?? node.activeWorkCount);
  const capNum = Number(node.maxSlots ?? node.maxConcurrency);
  const used = Number.isFinite(usedNum) ? Math.max(0, usedNum) : 0;
  const cap = Number.isFinite(capNum) && capNum > 0 ? capNum : 4;
  return isOnline && used < cap;
}

/**
 * Get all available Mac Mini M6 nodes from a list.
 * @param {object[]} nodes
 * @returns {object[]}
 */
export function getAvailableMacMiniM6(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.filter((n) => isMacMiniM6Available(n));
}

/**
 * Determine if a task type qualifies for Local-First routing.
 * @param {string} taskType
 * @returns {boolean}
 */
export function isLocalFirstTask(taskType) {
  if (!taskType || typeof taskType !== 'string') return false;
  const lower = taskType.toLowerCase();
  return LOCAL_FIRST_TASK_TYPES.has(lower) || /^map-\d+$/.test(lower);
}

/**
 * Round-robin index generator for even split across available M6 nodes.
 * @param {number} callIndex
 * @param {number} nodeCount
 * @returns {number}
 */
export function roundRobinM6Index(callIndex, nodeCount) {
  const count = Number(nodeCount);
  const index = Number(callIndex);
  if (!Number.isFinite(count) || count <= 0) return -1;
  const safeIndex = Number.isFinite(index) ? Math.abs(index) : 0;
  return safeIndex % count;
}

/**
 * Main entry: resolve the preferred worker node for a given task.
 * Returns the M6 node descriptor if Local-First applies, otherwise fallback to external-api.
 *
 * @param {string} taskType
 * @param {object[]} allNodes
 * @param {number} callIndex
 * @param {object} [options]
 * @param {boolean} [options.forceCloud]
 * @returns {{ node: object|null, strategy: 'local-first'|'fallback', nodeId: string|null, engine: string }}
 */
export function resolveLocalFirstWorker(taskType, allNodes, callIndex = 0, options = {}) {
  const safeTaskType = typeof taskType === 'string' ? taskType : String(taskType || '');
  const safeOptions = (options && typeof options === 'object') ? options : {};
  const safeNodes = Array.isArray(allNodes) ? allNodes : [];
  if (!safeOptions || typeof safeOptions !== 'object') {
    return { node: null, strategy: 'fallback', nodeId: null, engine: 'external-api' };
  }
  
  if (safeOptions.forceCloud || !isLocalFirstTask(safeTaskType)) {
    return { node: null, strategy: 'fallback', nodeId: null, engine: 'external-api' };
  }
  const available = getAvailableMacMiniM6(safeNodes);
  if (available.length === 0) {
    return { node: null, strategy: 'fallback', nodeId: null, engine: 'external-api' };
  }
  const idx = roundRobinM6Index(callIndex, available.length);
  const chosen = available[idx];
  if (!chosen) {
    return { node: null, strategy: 'fallback', nodeId: null, engine: 'external-api' };
  }
  return {
    node: chosen,
    strategy: 'local-first',
    nodeId: getNodeId(chosen),
    engine: resolveNodeEngine(chosen),
  };
}

/**
 * Get split statistics for reporting.
 * @param {object[]} allNodes
 * @returns {{ totalM6: number, availableM6: number, names: string[] }}
 */
export function getM6Status(allNodes) {
  if (!Array.isArray(allNodes)) {
    return { totalM6: 0, availableM6: 0, names: [] };
  }
  const m6 = allNodes.filter((n) => isMacMiniM6Node(n));
  const avail = m6.filter((n) => isMacMiniM6Available(n));
  return {
    totalM6: m6.length,
    availableM6: avail.length,
    names: avail.map((n) => getNodeName(n)),
  };
}

export default {
  isMacMiniM6Available,
  getAvailableMacMiniM6,
  isLocalFirstTask,
  roundRobinM6Index,
  resolveLocalFirstWorker,
  getM6Status,
};
