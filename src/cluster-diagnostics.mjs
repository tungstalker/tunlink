// Cluster-wide health & topology diagnostics.
//
// One JSON document that answers: which machines exist, what each one can do,
// how fast/reliable it has been (telemetry score), which circuits are open and
// how many execution slots are busy. Safe to expose to the owner UI and to the
// Telegram bot: no API keys or secrets are included.

import { inferNodeCapabilities } from './capability-routing.mjs';

function engineKeysForNode(node, cap) {
  const keys = [];
  if (cap.hasLocalLlm) keys.push('local-ai');
  if (node?.strataAvailable) keys.push('strata');
  if (cap.cliCount > 0) keys.push('auto-rotate');
  return keys;
}

export function buildClusterDiagnostics({
  nodes = [],
  roster = [],
  aiPool = null,
  swarm = null,
  breakers = null,
  telemetry = null,
  nowMs = Date.now()
} = {}) {
  // Prefer the enriched AI roster (it carries GPU/RAM/models). Merge it over raw
  // node records so offline nodes still appear while online ones get capabilities.
  const rosterList = Array.isArray(roster) ? roster.filter(Boolean) : [];
  const rosterById = new Map(rosterList.map((n) => [n.nodeId, n]));
  const source = Array.isArray(nodes) && nodes.length > 0
    ? nodes.map((n) => ({ ...n, ...(rosterById.get(n.nodeId) || {}) }))
    : rosterList;
  const cb = breakers || aiPool?.breakers || swarm?.breakers || null;
  const tel = telemetry || aiPool?.telemetry || swarm?.telemetry || null;

  const nodeRows = source.map((node) => {
    const cap = inferNodeCapabilities(node);
    const engines = engineKeysForNode(node, cap);
    const circuit = {};
    let bestScore = 0;
    let bestLatency = 0;
    for (const engine of engines) {
      const key = `node:${cap.nodeId}:${engine}`;
      const st = cb ? cb.state(key, nowMs) : { state: 'closed', cooldownSecLeft: 0 };
      circuit[engine] = { state: st.state, cooldownSecLeft: st.cooldownSecLeft };
      const entry = tel?.get?.(key);
      if (entry) {
        if (entry.score > bestScore) bestScore = entry.score;
        if (entry.avgLatencyMs > 0) bestLatency = entry.avgLatencyMs;
      }
    }
    const taskScore = tel?.score ? Math.round(engines.reduce((acc, engine) => acc + tel.score(`node:${cap.nodeId}:${engine}`, nowMs), 0) / Math.max(1, engines.length)) : 50;
    return {
      nodeId: cap.nodeId,
      nodeName: cap.nodeName,
      online: node?.offline === true ? false : (typeof node?.online === 'boolean' ? node.online : true),
      platform: node?.platform || '',
      aiRole: node?.aiRole || '',
      tier: cap.tier,
      isLocalGPU: cap.isLocalGPU,
      capabilities: cap.capabilities,
      maxContext: cap.maxContext,
      vramGb: cap.vramGb,
      ramGb: cap.ramGb,
      models: cap.models.slice(0, 12),
      clis: Array.isArray(node?.clis) ? node.clis.slice(0, 12) : [],
      activeModel: node?.activeModel || '',
      score: taskScore || bestScore,
      avgLatencyMs: bestLatency,
      circuit
    };
  }).sort((a, b) => (b.isLocalGPU ? 1 : 0) - (a.isLocalGPU ? 1 : 0) || b.score - a.score);

  const openCircuits = nodeRows.reduce((acc, n) => acc + Object.values(n.circuit).filter((c) => c.state !== 'closed').length, 0);
  const apiSlots = aiPool?.apiCallSlots?.snapshot?.() || null;
  const warm = swarm?.warmPool?.snapshot?.() || null;

  return {
    ok: true,
    generatedAt: new Date(nowMs).toISOString(),
    summary: {
      nodeCount: nodeRows.length,
      onlineCount: nodeRows.filter((n) => n.online).length,
      gpuNodeCount: nodeRows.filter((n) => n.isLocalGPU).length,
      openCircuits,
      busySlots: apiSlots?.active || 0,
      pendingSlots: apiSlots?.pending || 0,
      warmPeers: warm?.warmCount || 0,
      averageScore: nodeRows.length > 0
        ? Math.round(nodeRows.reduce((a, n) => a + n.score, 0) / nodeRows.length)
        : 0
    },
    nodes: nodeRows,
    slots: {
      api: apiSlots,
      mapReduce: null
    },
    circuitBreakers: cb ? cb.snapshot(nowMs) : [],
    telemetry: tel ? tel.snapshot({ limit: 40 }) : [],
    warmPool: warm
  };
}
