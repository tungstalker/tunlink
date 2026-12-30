/**
 * Local-First Policy for Mac Mini M6 nodes (Layer 2 routing domain).
 * Ensures LLM/map-reduceanalysis/writing subtasks prefer local Mac Mini M6 nodes
 * before falling back to external-api / auto-rotate (Cloud).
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

/**
 * Check if a node is a Mac Mini M6 and currently online with available slots.
 * @param {object} node - Node descriptor with name, splashActive, slots, maxSlots.
 * @returns {boolean}
 */
export function isMacMiniM6Available(node) {
  if (!node || !node.name) return false;
  const isM6 = MAC_MINI_M6_NODES.includes(node.name);
  if (!isM6) return false;
  const isOnline = node.splashActive === true;
  const hasSlots = (node.slots ?? node.activeWorkloadCount ?? 0) < (node.maxSlots ?? node.maxConcurrency ?? 4);
  return isOnline && hasSlots;
}

/**
 * Get all available Mac Mini M6 nodes from a list.
 * @param {object[]} nodes - Array of node descriptors.
 * @returns {object[]} Filtered list of available M6 nodes.
 */
export function getAvailableMacMiniM6(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.filter(n => isMacMiniM6Available(n));
}

/**
 * Determine if a task type qualifies for Local-First routing.
 * @param {string} taskType - The task type identifier.
 * @returns {boolean}
 */
export function isLocalFirstTask(taskType) {
  if (!taskType || typeof taskType !== 'string') return false;
  return LOCAL_FIRST_TASK_TYPES.has(taskType.toLowerCase());
}

/**
 * Round-robin index generator for 50/50 split across M6 nodes.
 * @param {number} callIndex - Monotonically increasing call counter.
 * @param {number} nodeCount - Number of available M6 nodes.
 * @returns {number} Index into the M6 node array.
 */
export function roundRobinM6Index(callIndex, nodeCount) {
  if (nodeCount <= 0) return -1;
  return callIndex % nodeCount;
}

/**
 * Main entry: resolve the preferred worker node for a given task.
 * Returns the M6 node descriptor if Local-First applies, otherwise null
 * (caller should fallback to external-api / auto-rotate).
 *
 * @param {string} taskType - Task type (llm, map-*, analysis, writing, etc.).
 * @param {object[]} allNodes - Full list of online nodes.
 * @param {number} callIndex - Current invocation counter for round-robin.
 * @param {object} [options] - Override options.
 * @param {boolean} [options.forceCloud] - Skip local-first, go straight to cloud.
 * @returns {{ node: object|null, strategy: 'local-first'|'fallback' }}
 */
export function resolveLocalFirstWorker(taskType, allNodes, callIndex, options = {}) {
  if (options.forceCloud) {
    return { node: null, strategy: 'fallback' };
  }

  if (!isLocalFirstTask(taskType)) {
    return { node: null, strategy: 'fallback' };
  }

  const available = getAvailableMacMiniM6(allNodes);

  if (available.length === 0) {
    return { node: null, strategy: 'fallback' };
  }

  const idx = roundRobinM6Index(callIndex, available.length);
  return { node: available[idx], strategy: 'local-first' };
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
  const m6 = allNodes.filter(n => MAC_MINI_M6_NODES.includes(n.name));
  const avail = m6.filter(n => isMacMiniM6Available(n));
  return {
    totalM6: m6.length,
    availableM6: avail.length,
    names: avail.map(n => n.name),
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
