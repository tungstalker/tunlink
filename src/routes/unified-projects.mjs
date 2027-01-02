/**
 * Unified Projects List across Hub, Swarm linked nodes, local config, and orchestrations.
 * Single canonical source consumed by both Chat AI (`/api/chat/state`) and Studio (`/api/projects/unified`, `/api/studio/projects`).
 */

function normalizePlatform(raw = '') {
  const s = String(raw || '').trim().toLowerCase();
  return s || 'linux';
}

function pickTimestamp(candidate) {
  if (!candidate) return null;
  const ms = typeof candidate === 'number' ? candidate : Date.parse(String(candidate));
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function normalizeProjectEntry(rawProject, meta = {}) {
  if (!rawProject || typeof rawProject !== 'object') return null;
  const projectId = String(rawProject.id || rawProject.projectId || '').trim();
  if (!projectId) return null;
  const hostNodeId = String(meta.hostNodeId || rawProject.hostNodeId || '').trim();
  if (!hostNodeId) return null;
  const projectName = String(rawProject.name || rawProject.projectName || projectId).trim() || projectId;
  const projectPath = String(rawProject.path || rawProject.projectPath || rawProject.dir || '').trim();
  const hostNodeName = String(meta.hostNodeName || rawProject.nodeName || rawProject.hostNodeName || hostNodeId).trim() || hostNodeId;
  const platform = normalizePlatform(meta.platform || rawProject.platform || 'linux');
  const online = Boolean(meta.online ?? rawProject.online);
  const isSelf = Boolean(meta.isSelf ?? rawProject.isSelf);
  const updatedAt = pickTimestamp(rawProject.updatedAt || rawProject.createdAt || meta.updatedAt);

  return {
    id: projectId,
    projectId,
    name: projectName,
    projectName,
    path: projectPath,
    projectPath,
    hostNodeId,
    nodeName: hostNodeName,
    hostNodeName,
    platform,
    online,
    isSelf,
    workspaceKey: `${hostNodeId}:${projectId}`,
    updatedAt
  };
}

function shouldReplaceEntry(existing, candidate) {
  if (!existing) return true;
  if (candidate.online && !existing.online) return true;
  if (!candidate.online && existing.online) return false;
  if (candidate.isSelf && !existing.isSelf) return true;
  if (!existing.projectPath && candidate.projectPath) return true;
  if (existing.hostNodeName === existing.hostNodeId && candidate.hostNodeName !== candidate.hostNodeId) return true;
  const existingTs = existing.updatedAt ? Date.parse(existing.updatedAt) : 0;
  const candidateTs = candidate.updatedAt ? Date.parse(candidate.updatedAt) : 0;
  if (candidateTs > existingTs) return true;
  return false;
}

/**
 * Build a deduplicated, canonically shaped project list spanning Hub, Swarm peers, local projects, and orchestrations.
 */
export function buildUnifiedProjectsList(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const nodes = Array.isArray(opts.nodes) ? opts.nodes : [];
  const localProjects = Array.isArray(opts.localProjects) ? opts.localProjects : [];
  const selfNodeId = String(opts.selfNodeId || '');
  const selfNodeName = String(opts.selfNodeName || '');
  const selfPlatform = opts.selfPlatform || process.platform;
  const orchestrationRuns = Array.isArray(opts.orchestrationRuns) ? opts.orchestrationRuns : [];
  const byKey = new Map();
  const add = (entry) => {
    if (!entry) return;
    const prev = byKey.get(entry.workspaceKey);
    if (shouldReplaceEntry(prev, entry)) {
      byKey.set(entry.workspaceKey, entry);
    }
  };

  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || typeof node !== 'object') continue;
    const hostNodeId = String(node.nodeId || node.id || '').trim();
    if (!hostNodeId) continue;
    const meta = {
      hostNodeId,
      hostNodeName: node.nodeName || hostNodeId,
      platform: node.platform || 'linux',
      online: Boolean(node.online),
      isSelf: Boolean(node.isSelf || (selfNodeId && hostNodeId === selfNodeId))
    };
    for (const proj of Array.isArray(node.projects) ? node.projects : []) {
      add(normalizeProjectEntry(proj, meta));
    }
  }

  const effectiveSelfId = String(selfNodeId || '').trim();
  if (effectiveSelfId) {
    const selfMeta = {
      hostNodeId: effectiveSelfId,
      hostNodeName: selfNodeName || effectiveSelfId,
      platform: selfPlatform || 'linux',
      online: true,
      isSelf: true
    };
    for (const proj of Array.isArray(localProjects) ? localProjects : []) {
      add(normalizeProjectEntry(proj, selfMeta));
    }
  }

  for (const run of Array.isArray(orchestrationRuns) ? orchestrationRuns : []) {
    if (!run || typeof run !== 'object') continue;
    const projectId = String(run.projectId || '').trim();
    if (!projectId || projectId === 'default') continue;
    const hostNodeId = String(run.hostNodeId || effectiveSelfId || '').trim();
    if (!hostNodeId) continue;
    const isSelf = Boolean(effectiveSelfId && hostNodeId === effectiveSelfId);
    add(normalizeProjectEntry({
      id: projectId,
      name: run.projectName || projectId,
      path: run.projectDir || '',
      updatedAt: run.finishedAt || run.startedAt || null
    }, {
      hostNodeId,
      hostNodeName: isSelf ? (selfNodeName || hostNodeId) : (run.nodeName || hostNodeId),
      platform: isSelf ? selfPlatform : (run.platform || 'linux'),
      online: isSelf,
      isSelf
    }));
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    const nameCmp = String(a.projectName).localeCompare(String(b.projectName), 'vi', { sensitivity: 'base' });
    if (nameCmp !== 0) return nameCmp;
    return String(a.hostNodeName).localeCompare(String(b.hostNodeName), 'vi', { sensitivity: 'base' });
  });
}

/**
 * HTTP route handler for `GET /api/projects/unified` and `GET /api/studio/projects`.
 */
export async function handleUnifiedProjectsRoutes(req, res, ctx = {}) {
  if (!req || !res) return false;
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (req.method !== 'GET' || (pathname !== '/api/projects/unified' && pathname !== '/api/studio/projects')) {
    return false;
  }

  const { sendJson, config = {}, getLinkedNodes, syncLocalProjectsFolderExistence, projectOrchestrator } = ctx;
  try {
    syncLocalProjectsFolderExistence?.();
  } catch {}

  const nodes = typeof getLinkedNodes === 'function'
    ? await getLinkedNodes({ includeHubSiblings: true }).catch(() => [])
    : [];
  const orchSource = projectOrchestrator || globalThis.__tunlinkProjectOrchestrator;
  const orchestrationRuns = typeof orchSource?.listOrchestrations === 'function'
    ? orchSource.listOrchestrations({ limit: 50 })
    : [];

  const projects = buildUnifiedProjectsList({
    nodes,
    localProjects: config.projects || [],
    selfNodeId: config.nodeId || '',
    selfNodeName: config.nodeName || '',
    selfPlatform: process.platform,
    orchestrationRuns
  });

  sendJson(res, 200, {
    ok: true,
    selfNodeId: config.nodeId || '',
    selfNodeName: config.nodeName || '',
    count: projects.length,
    projects
  });
  return true;
}
