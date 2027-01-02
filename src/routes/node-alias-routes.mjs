/**
 * Modular HTTP routes for Node Aliases & Canonical Live Topology.
 */

export async function handleNodeAliasRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  const sendJson = ctx.sendJson;

  if (req.method === 'GET' && pathname === '/api/nodes/aliases') {
    const aliases = ctx.nodeAliasStore?.getAll?.() || {};
    sendJson(res, 200, { ok: true, aliases });
    return true;
  }

  const mAlias = pathname.match(/^\/api\/nodes\/([^/]+)\/alias$/);
  if (req.method === 'PATCH' && mAlias) {
    if (!ctx.nodeAliasStore) {
      sendJson(res, 503, { ok: false, error: 'NodeAliasStore unavailable' });
      return true;
    }
    const nodeId = decodeURIComponent(mAlias[1]);
    if (!nodeId || !nodeId.trim()) {
      sendJson(res, 400, { ok: false, error: 'Invalid nodeId' });
      return true;
    }
    const body = await ctx.readJsonBody(req).catch(() => ({}));
    const rawAlias = body?.display_name !== undefined ? body.display_name : (body?.alias ?? '');
    const trimmedAlias = typeof rawAlias === 'string' ? rawAlias.trim() : String(rawAlias || '');
    const out = ctx.nodeAliasStore.set(nodeId, trimmedAlias);
    if (!out.ok) {
      sendJson(res, 400, out);
      return true;
    }
    sendJson(res, 200, { ok: true, ...out, aliases: ctx.nodeAliasStore.getAll() });
    return true;
  }

  if (req.method === 'GET' && (pathname === '/api/topology/live' || pathname === '/api/topology')) {
    if (typeof ctx.buildLiveTopologySnapshot !== 'function') {
      sendJson(res, 503, { ok: false, error: 'Live topology builder unavailable' });
      return true;
    }
    const payload = await ctx.buildLiveTopologySnapshot();
    sendJson(res, 200, { ok: true, ...payload });
    return true;
  }

  return false;
}
