/**
 * Canonical Live Topology State: directed edges, Splash idle suppression,
 * 15s stale TTL reclamation, completion grace window, and persistent Node Alias.
 * Layer 2 `routing` domain: zero cross-domain imports, zero npm deps.
 */
import fs from 'node:fs';
import path from 'node:path';

export const TOPOLOGY_EDGE_ACTIVE_TTL_MS = 15000;
export const TOPOLOGY_EDGE_GRACE_MS = 2500;
export const NODE_ALIAS_MAX_LEN = 24;

const HTML_TAG_RE = /<[^>]*>/g;
const UNSAFE_ALIAS_CHARS_RE = /[<>"'`&\\]/g;
const CTRL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

export function sanitizeNodeAlias(raw = '') {
  if (raw === null || raw === undefined) return { ok: true, alias: '', error: '' };
  const input = String(raw);
  if (!input.trim()) return { ok: true, alias: '', error: '' };
  const stripped = input
    .replace(HTML_TAG_RE, '')
    .replace(CTRL_CHARS_RE, '')
    .replace(UNSAFE_ALIAS_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) {
    return { ok: false, alias: '', error: 'Tên hiển thị không hợp lệ sau khi lọc HTML/ký tự lạ.' };
  }
  if (stripped.length > NODE_ALIAS_MAX_LEN) {
    return { ok: false, alias: '', error: `Tên hiển thị tối đa ${NODE_ALIAS_MAX_LEN} ký tự.` };
  }
  return { ok: true, alias: stripped, error: '' };
}

export class NodeAliasStore {
  constructor({ filePath = '' } = {}) {
    this.filePath = filePath ? path.resolve(String(filePath)) : '';
    this.aliases = new Map();
    if (this.filePath) this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const src = parsed && typeof parsed === 'object' ? (parsed.aliases || parsed) : {};
      for (const [k, v] of Object.entries(src)) {
        const clean = sanitizeNodeAlias(v);
        if (k && clean.ok && clean.alias) this.aliases.set(String(k).trim(), clean.alias);
      }
    } catch {}
  }

  _save() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ aliases: this.getAll() }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  get(nodeId) {
    return this.aliases.get(String(nodeId || '').trim()) || '';
  }

  set(nodeId, rawAlias) {
    const id = String(nodeId || '').trim();
    if (!id) return { ok: false, node_id: '', display_name: '', error: 'Thiếu node_id.' };
    const clean = sanitizeNodeAlias(rawAlias);
    if (!clean.ok) return { ok: false, node_id: id, display_name: '', error: clean.error };
    if (clean.alias) this.aliases.set(id, clean.alias);
    else this.aliases.delete(id);
    this._save();
    return { ok: true, node_id: id, display_name: clean.alias };
  }

  getAll() {
    return Object.fromEntries(this.aliases.entries());
  }

  resolveDisplayName(nodeId, hostname = '') {
    return this.get(nodeId) || String(hostname || '').trim() || String(nodeId || '').trim();
  }
}

function parseTsMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (!val) return 0;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isSplashSlotTrulyActive({
  active_requests = 0,
  active_slots = 0,
  task_status = '',
  hasRunningFlow = false,
  updated_at = null,
  nowMs = Date.now(),
  ttlMs = TOPOLOGY_EDGE_ACTIVE_TTL_MS
} = {}) {
  const hasInFlight =
    Number(active_requests) > 0 ||
    Number(active_slots) > 0 ||
    String(task_status || '').trim().toLowerCase() === 'running' ||
    Boolean(hasRunningFlow);
  if (!hasInFlight) return false;
  if (updated_at !== null && updated_at !== undefined && updated_at !== '') {
    const updatedMs = parseTsMs(updated_at);
    if (updatedMs > 0 && nowMs - updatedMs > ttlMs) return false;
  }
  return true;
}

export function normalizeTopologyEdge(
  flow,
  { orchestratorNodeId = '', nowMs = Date.now(), graceMs = TOPOLOGY_EDGE_GRACE_MS, ttlMs = TOPOLOGY_EDGE_ACTIVE_TTL_MS } = {}
) {
  if (flow && (flow.status === 'peer_not_found' || flow.error === 'peer_not_found')) {
    const f = flow;
    const orchId = String(orchestratorNodeId || '').trim();
    const source_id = String(f.source_id || f.fromNodeId || orchId || 'orchestrator').trim();
    const target_id = String(f.target_id || f.toNodeId || 'worker').trim();
    return {
      id: String(f.id || `${source_id}->${target_id}:${f.task_id || 'peer_not_found'}`),
      source_id,
      target_id,
      fromNodeName: String(f.fromNodeName || source_id),
      toNodeName: String(f.toNodeName || target_id),
      direction: 'outbound',
      task_id: String(f.task_id || ''),
      task_label: String(f.taskLabel || f.task_label || 'Peer Not Found'),
      taskLabel: String(f.taskLabel || f.task_label || 'Peer Not Found'),
      source_type: 'probe',
      sourceType: 'probe',
      engine: '',
      model_id: '',
      model: '',
      started_at: '',
      startedAt: '',
      elapsed_ms: 0,
      tok_per_sec: null,
      status: 'error',
      active: false
    };
  }
  const f = flow && typeof flow === 'object' ? flow : {};
  const orchId = String(orchestratorNodeId || '').trim();
  const source_id = String(f.source_id || f.fromNodeId || orchId || 'orchestrator').trim();
  const target_id = String(f.target_id || f.toNodeId || 'worker').trim();
  const rawDir = String(f.direction || '').trim().toLowerCase();
  const direction = rawDir === 'inbound' || (!rawDir && orchId && target_id === orchId && source_id !== orchId)
    ? 'inbound'
    : 'outbound';

  const startedMs = parseTsMs(f.started_at || f.startedAt);
  const finishedMs = parseTsMs(f.finished_at || f.finishedAt);
  const updatedMs = parseTsMs(f.updated_at || f.updatedAt || f.last_seen_at || f.finished_at || f.finishedAt || f.started_at || f.startedAt);
  const rawStatus = String(f.status || f.task_status || 'running').trim().toLowerCase();
  const engine = String(f.engine || '').trim().toLowerCase();
  const isSplash = engine === 'splash' || engine === 'splash-ai';

  let status = 'running';
  let active = false;

  if (rawStatus === 'running') {
    const isStale = updatedMs > 0 && nowMs - updatedMs > ttlMs;
    if (isStale) {
      status = 'stale';
      active = false;
    } else if (isSplash) {
      const hasSignal = f.active_requests !== undefined || f.active_slots !== undefined;
      active = hasSignal
        ? isSplashSlotTrulyActive({
            active_requests: f.active_requests,
            active_slots: f.active_slots,
            task_status: rawStatus,
            hasRunningFlow: false,
            updated_at: updatedMs || null,
            nowMs,
            ttlMs
          })
        : true;
      status = active ? 'running' : 'completed';
    } else {
      status = 'running';
      active = true;
    }
  } else if (rawStatus === 'stale') {
    status = 'stale';
    active = false;
  } else if (rawStatus === 'error' || rawStatus === 'failed') {
    status = 'error';
    active = finishedMs > 0 && nowMs - finishedMs <= graceMs;
  } else {
    status = 'completed';
    active = finishedMs > 0 && nowMs - finishedMs <= graceMs;
  }

  const endMs = active && !finishedMs ? nowMs : (finishedMs || updatedMs || nowMs);
  const elapsed_ms = Number.isFinite(Number(f.elapsed_ms)) && Number(f.elapsed_ms) >= 0
    ? Number(f.elapsed_ms)
    : (startedMs > 0 ? Math.max(0, endMs - startedMs) : 0);
  const rawTps = Number(f.tok_per_sec);
  const tok_per_sec = Number.isFinite(rawTps) && rawTps > 0 ? Number(rawTps.toFixed(1)) : null;

  const rawSourceType = String(f.sourceType || f.source_type || '').trim().toLowerCase();
  const labelText = String(f.taskLabel || f.task_label || f.label || f.actionLabel || f.actionType || '').trim();
  const sourceHay = `${f.source || ''} ${labelText} ${f.detail || ''}`.toLowerCase();
  const sourceType = ['daily_task', 'chat_ai', 'evolution', 'probe'].includes(rawSourceType)
    ? rawSourceType
    : (/daily[\s_-]*task|project_self_heal/.test(sourceHay)
      ? 'daily_task'
      : (/overnight|self[-_\s]?evolv|self[-_\s]?heal|tiến\s*hóa|evolver/.test(sourceHay)
        ? 'evolution'
        : (/probe|kiểm\s*tra\s*kênh|model-catalog|refresh_model_catalog/.test(sourceHay) ? 'probe' : 'chat_ai')));
  const fromNodeName = String(f.fromNodeName || f.source_name || source_id).trim();
  const toNodeName = String(f.toNodeName || f.target_name || target_id).trim();
  const modelId = String(f.model_id || f.model || '');
  const startedAtIso = startedMs > 0 ? new Date(startedMs).toISOString() : '';

  return {
    id: String(f.id || `${source_id}->${target_id}:${f.task_id || f.jobId || 'flow'}`),
    source_id,
    target_id,
    fromNodeName,
    toNodeName,
    direction,
    task_id: String(f.task_id || f.jobId || f.id || ''),
    task_label: labelText,
    taskLabel: labelText,
    source_type: sourceType,
    sourceType,
    engine,
    model_id: modelId,
    model: modelId,
    started_at: startedAtIso,
    startedAt: startedAtIso,
    elapsed_ms,
    tok_per_sec,
    status,
    active
  };
}

export function normalizeTopologyFlowRecord(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    status: String(r.status || 'unknown').trim().toLowerCase(),
    latency_ms: Number.isFinite(Number(r.latency_ms)) ? Number(r.latency_ms) : 0,
    error_rate: Number.isFinite(Number(r.error_rate)) ? Number(r.error_rate) : 0,
    payload: r.payload && typeof r.payload === 'object' ? r.payload : {}
  };
}

export function buildCanonicalTopologyPayload({
  nodes = [],
  flows = [],
  activeJobs = [],
  orchestratorNodeId = '',
  aliasStore = null,
  swarmShield = null,
  nowMs = Date.now(),
  graceMs = TOPOLOGY_EDGE_GRACE_MS,
  ttlMs = TOPOLOGY_EDGE_ACTIVE_TTL_MS
} = {}) {
  const orchId = String(orchestratorNodeId || '').trim();
  const normalizedNodes = (Array.isArray(nodes) ? nodes : []).map((n) => {
    const id = String(n?.node_id || n?.nodeId || '').trim();
    const hostname = String(n?.hostname || n?.nodeName || id).trim();
    const display_name = aliasStore ? aliasStore.resolveDisplayName(id, hostname) : (String(n?.display_name || '').trim() || hostname);
    const rawTps = Number(n?.tok_per_sec);
    const rawAvgTps = Number(n?.avg_tok_per_sec);
    const tok_per_sec = Number.isFinite(rawTps) && rawTps > 0 ? Number(rawTps.toFixed(1)) : null;
    const avg_tok_per_sec = Number.isFinite(rawAvgTps) && rawAvgTps > 0 ? Number(rawAvgTps.toFixed(1)) : null;
    return { ...n, node_id: id, nodeId: id, hostname, display_name, tok_per_sec, avg_tok_per_sec };
  });

  const nameById = new Map(normalizedNodes.map((n) => [n.node_id, n.display_name || n.hostname || n.node_id]));
  const edgeMap = new Map();
  const addEdge = (raw) => {
    const e = normalizeTopologyEdge({
      ...raw,
      fromNodeName: raw?.fromNodeName || raw?.source_name || nameById.get(raw?.source_id || raw?.fromNodeId || '') || '',
      toNodeName: raw?.toNodeName || raw?.target_name || nameById.get(raw?.target_id || raw?.toNodeId || '') || ''
    }, { orchestratorNodeId: orchId, nowMs, graceMs, ttlMs });
    edgeMap.set(e.id, e);
  };

  for (const f of Array.isArray(flows) ? flows : []) {
    if (f) addEdge(f);
  }
  for (const job of Array.isArray(activeJobs) ? activeJobs : []) {
    if (!job) continue;
    const jobId = String(job.id || job.task_id || 'job');
    const jobStatus = String(job.status || 'running').toLowerCase();
    const jobSourceType = String(job.sourceType || job.source_type || (String(job.sender || '').includes('Daily Task') ? 'daily_task' : 'chat_ai'));
    for (const sub of Array.isArray(job.subtasks) ? job.subtasks : []) {
      if (!sub || !sub.nodeId) continue;
      const src = String(sub.parentNodeId || orchId || 'orchestrator').trim();
      addEdge({
        id: `job:${jobId}:${src}->${sub.nodeId}`,
        source_id: src,
        target_id: sub.nodeId,
        direction: 'outbound',
        task_id: jobId,
        task_label: String(sub.label || job.taskLabel || job.title || job.label || ''),
        sourceType: sub.sourceType || jobSourceType,
        engine: sub.engine || '',
        model_id: sub.model || sub.model_id || '',
        started_at: sub.startedAt || job.createdAt || '',
        updated_at: sub.updatedAt || job.updatedAt || job.createdAt || '',
        finished_at: sub.finishedAt || job.finishedAt || '',
        status: sub.status || jobStatus,
        active_requests: sub.active_requests
      });
      if (sub.downstreamTarget) {
        addEdge({
          id: `job:${jobId}:${sub.nodeId}->${sub.downstreamTarget}`,
          source_id: sub.nodeId,
          target_id: sub.downstreamTarget,
          direction: 'outbound',
          task_id: jobId,
          task_label: String(sub.downstreamLabel || sub.label || ''),
          engine: sub.downstreamEngine || sub.engine || '',
          model_id: sub.downstreamModel || '',
          started_at: sub.startedAt || job.createdAt || '',
          updated_at: sub.updatedAt || job.updatedAt || '',
          finished_at: sub.finishedAt || job.finishedAt || '',
          status: sub.status || jobStatus
        });
      }
    }
  }
  const activeTargetIds = new Set([...edgeMap.values()].filter((e) => e.active).map((e) => e.target_id));
  for (const n of normalizedNodes) {
    if (!n || n.online === false || !n.node_id || n.node_id.startsWith('__') || activeTargetIds.has(n.node_id)) continue;
    const svcs = Array.isArray(n.aiServices) ? n.aiServices : [];
    const activeSvc = svcs.find((s) => s && (Number(s.active_requests) > 0 || s.status === 'active' || s.active === true));
    if (!activeSvc && n.state !== 'running' && !n.busy) continue;
    const src = orchId && orchId !== n.node_id ? orchId : 'orchestrator';
    const eng = String(activeSvc?.id || n.activeEngine || 'local-ai').toLowerCase().replace(/-ai$/, '');
    addEdge({
      id: `live:${src}->${n.node_id}:${eng}`,
      source_id: src,
      target_id: n.node_id,
      direction: 'outbound',
      task_id: `live:${n.node_id}`,
      task_label: String(activeSvc?.label || n.actionLabel || 'Đang xử lý'),
      engine: eng,
      model_id: String(activeSvc?.activeModel || n.activeModel || ''),
      started_at: n.updatedAt || new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
      status: 'running',
      active_requests: Number(activeSvc?.active_requests) || 1
    });
  }

  const activeRunningEdges = [...edgeMap.values()].filter((e) => e && e.active && e.status === 'running');
  const activeEdgeByNode = new Map();
  for (const e of activeRunningEdges) {
    if (e.target_id && !activeEdgeByNode.has(e.target_id)) activeEdgeByNode.set(e.target_id, e);
    if (e.source_id && !activeEdgeByNode.has(e.source_id)) activeEdgeByNode.set(e.source_id, e);
  }
  const elevatedNodes = normalizedNodes.map((n) => {
    if (!n || n.online === false || !n.node_id) return n;
    const edge = activeEdgeByNode.get(n.node_id) || null;
    const workCount = Number(n.active_work?.count) || 0;
    if (!edge && workCount <= 0) return n;
    const taskCount = Math.max(workCount, edge ? 1 : 0);
    return {
      ...n,
      state: 'running',
      busy: true,
      activeTaskCount: taskCount,
      activeModel: edge?.model_id || n.activeModel,
      activeEngine: edge?.engine || n.activeEngine,
      actionLabel: (n.state === 'running' && n.actionLabel) ? n.actionLabel : (edge?.task_label || '⚡ Đang xử lý AI')
    };
  });

  return {
    orchestrator_node_id: orchId,
    generated_at: new Date(nowMs).toISOString(),
    nodes: elevatedNodes,
    edges: [...edgeMap.values()],
    ...(swarmShield ? { swarm_shield: swarmShield } : {})
  };
}
