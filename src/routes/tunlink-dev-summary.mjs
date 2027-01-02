const DEFAULT_DEV_URL = process.env.TUNLINK_DEV_URL || 'http://127.0.0.1:4999';
const DEFAULT_TIMEOUT_MS = 2500;

async function fetchJsonWithTimeout(url, timeoutMs, fetchImpl) {
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

export async function fetchTunLinkDevSummary({
  baseUrl = DEFAULT_DEV_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_DEV_URL).replace(/\/+$/, '');
  const updatedAt = new Date().toISOString();
  try {
    const [statusRes, fleetRes, runsRes] = await Promise.all([
      fetchJsonWithTimeout(`${cleanBase}/api/status`, timeoutMs, fetchImpl),
      fetchJsonWithTimeout(`${cleanBase}/api/fleet`, timeoutMs, fetchImpl).catch(() => null),
      fetchJsonWithTimeout(`${cleanBase}/api/runs`, timeoutMs, fetchImpl).catch(() => null)
    ]);

    if (!statusRes || statusRes.ok === false) {
      throw new Error(statusRes?.error || 'TunLink-Dev status unavailable');
    }

    const rawActiveRuns = Array.isArray(statusRes.activeRuns)
      ? statusRes.activeRuns
      : (statusRes.activeRun ? [statusRes.activeRun] : []);

    const activeRuns = rawActiveRuns.filter(Boolean).map((r) => ({
      id: String(r.id || ''),
      lane: r.lane ?? null,
      stage: String(r.stage || ''),
      round: Number(r.currentRound ?? r.round ?? 0),
      goal: String(r.goal || '').slice(0, 160),
      targetFiles: Array.isArray(r.targetFiles) ? r.targetFiles.slice(0, 4).map(String) : [],
      startedAt: r.startedAt || null
    }));

    const rawWorkers = Array.isArray(statusRes.activeWorkers) && statusRes.activeWorkers.length > 0
      ? statusRes.activeWorkers
      : (Array.isArray(fleetRes?.activeWorkers) ? fleetRes.activeWorkers : []);

    const activeWorkers = rawWorkers.filter(Boolean).map((w) => ({
      runId: String(w.runId || ''),
      nodeName: String(w.nodeName || w.nodeId || ''),
      model: String(w.model || ''),
      role: String(w.role || ''),
      stage: String(w.stage || ''),
      startedAt: w.startedAt || null
    }));

    const rawNodes = Array.isArray(fleetRes?.nodes) ? fleetRes.nodes : [];
    const activeNodes = rawNodes.filter(Boolean).map((n) => ({
      nodeId: String(n.nodeId || ''),
      nodeName: String(n.nodeName || n.nodeId || ''),
      online: Boolean(n.online),
      busy: Boolean(n.busy || n.devOwnedBusy || (Number(n.activeTaskCount) || 0) > 0),
      activeTaskCount: Number(n.activeTaskCount || 0),
      activeModel: String(n.activeModel || ''),
      gpuUtilPercent: n.gpuUtilPercent ?? null,
      gpuTempC: n.gpuTempC ?? null,
      platform: String(n.platform || '')
    })).sort((a, b) => {
      if (a.busy !== b.busy) return a.busy ? -1 : 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.nodeName.localeCompare(b.nodeName);
    });

    const allRuns = Array.isArray(runsRes?.runs) ? runsRes.runs : (Array.isArray(runsRes) ? runsRes : []);
    const completedRuns = allRuns.filter((r) => r && r.status !== 'running');
    const approved = completedRuns.filter((r) => r.status === 'approved' || r.status === 'done' || r.status === 'ok').length;
    const failed = completedRuns.filter((r) => r.status === 'failed' || r.status === 'error').length;

    const history = completedRuns.slice(0, 10).map((r) => ({
      id: String(r.id || ''),
      status: String(r.status || ''),
      lane: r.lane ?? null,
      stage: String(r.stage || ''),
      goal: String(r.goal || '').slice(0, 120),
      changedFiles: Array.isArray(r.changedFiles) ? r.changedFiles.slice(0, 4).map(String) : [],
      durationMs: Number(r.durationMs || 0),
      finishedAt: r.finishedAt || null,
      commit: String(r.promotion?.commit || ''),
      error: String(r.error || '').slice(0, 120)
    }));

    return {
      ok: true,
      running: true,
      version: String(statusRes.version || ''),
      targetVersion: String(statusRes.targetVersion || ''),
      uptimeSec: Number(statusRes.uptimeSec || 0),
      pid: Number(statusRes.pid || 0),
      rssMb: Number(statusRes.memory?.rssMb ?? 0),
      loopRunning: Boolean(statusRes.loop?.running || statusRes.loop?.enabled),
      loopEnabled: Boolean(statusRes.loop?.enabled),
      githubRelease: {
        pendingCount: Number(statusRes.githubRelease?.pendingCount || statusRes.githubRelease?.queuedCount || 0),
        lastVersion: String(statusRes.githubRelease?.lastVersion || '')
      },
      activeRuns,
      activeWorkers,
      activeNodes,
      history,
      stats: {
        approved,
        failed,
        total: completedRuns.length
      },
      updatedAt
    };
  } catch (err) {
    return {
      ok: true,
      running: false,
      error: String(err?.message || 'TunLink-Dev offline'),
      activeRuns: [],
      activeWorkers: [],
      activeNodes: [],
      history: [],
      stats: { approved: 0, failed: 0, total: 0 },
      updatedAt
    };
  }
}

let cachedDevPeer = { nodeId: '', expiresAt: 0 };

export function resetDevPeerCache() {
  cachedDevPeer = { nodeId: '', expiresAt: 0 };
}

export async function handleTunLinkDevSummaryRoute(req, res, ctx = {}) {
  if (ctx.phase !== 'auth') return false;
  if (req.method !== 'GET' || ctx.pathname !== '/api/tunlink-dev/summary') return false;

  const local = await fetchTunLinkDevSummary();
  if (local.running) {
    ctx.sendJson(res, 200, {
      ...local,
      hostNodeId: String(ctx.config?.nodeId || ''),
      hostNodeName: String(ctx.config?.nodeName || '')
    });
    return true;
  }

  const isProxied = String(req.headers?.['x-tunlink-dev-proxy'] || '') === '1';
  if (!isProxied && typeof ctx.getLinkedNodes === 'function' && typeof ctx.findLinkedTarget === 'function' && typeof ctx.peerFetch === 'function') {
    try {
      const nodes = await ctx.getLinkedNodes({ includeHubSiblings: true });
      const onlinePeers = (Array.isArray(nodes) ? nodes : []).filter(
        (n) => n && n.online && !n.isSelf && n.platform !== 'android' && n.platform !== 'ios' && n.nodeId
      );

      const probePeer = async (nodeId) => {
        try {
          const resolved = ctx.findLinkedTarget(nodeId, null);
          if (!resolved || resolved.isSelf) return null;
          const r = await ctx.peerFetch(resolved, '/api/tunlink-dev/summary', {
            headers: { 'x-tunlink-dev-proxy': '1' },
            timeoutMs: 3500
          });
          if (!r || !r.ok) return null;
          const data = await r.json().catch(() => null);
          if (data && data.running === true) {
            return {
              ...data,
              hostNodeId: String(data.hostNodeId || nodeId),
              hostNodeName: String(data.hostNodeName || resolved.nodeName || nodeId)
            };
          }
        } catch {}
        return null;
      };

      const peerIds = new Set(onlinePeers.map((n) => n.nodeId));
      if (cachedDevPeer.nodeId && Date.now() < cachedDevPeer.expiresAt && peerIds.has(cachedDevPeer.nodeId)) {
        const hit = await probePeer(cachedDevPeer.nodeId);
        if (hit) {
          ctx.sendJson(res, 200, hit);
          return true;
        }
      }

      const candidates = onlinePeers.slice(0, 8).map((n) => n.nodeId);
      const results = await Promise.all(candidates.map((id) => probePeer(id)));
      const found = results.find(Boolean);
      if (found) {
        cachedDevPeer = { nodeId: found.hostNodeId, expiresAt: Date.now() + 60_000 };
        ctx.sendJson(res, 200, found);
        return true;
      }

      ctx.sendJson(res, 200, {
        ...local,
        error: 'Không tìm thấy TunLink-Dev đang chạy trong Swarm'
      });
      return true;
    } catch {}
  }

  ctx.sendJson(res, 200, local);
  return true;
}
