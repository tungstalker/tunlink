/**
 * Modular HTTP routes for 3-mode Orchestrator Brain configuration.
 * Endpoints: GET/PATCH /api/routing/orchestrator
 */

export async function handleOrchestratorRoutingRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (pathname !== '/api/routing/orchestrator') return false;

  const store = ctx.orchestratorBrainStore;
  const sendJson = ctx.sendJson;
  if (!store) {
    sendJson(res, 503, { ok: false, error: 'OrchestratorBrainStore unavailable' });
    return true;
  }

  if (req.method === 'GET') {
    const taskType = String(ctx.url?.searchParams?.get('taskType') || 'general').trim();
    const state = typeof ctx.resolveOrchestratorBrainState === 'function'
      ? await ctx.resolveOrchestratorBrainState(null, taskType)
      : { config: store.getConfig(), resolved: null, candidates: [] };
    sendJson(res, 200, { ok: true, ...state });
    return true;
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    const body = await ctx.readJsonBody(req).catch(() => ({}));
    const saved = store.updateConfig(body || {});
    if (!saved.ok) {
      sendJson(res, 400, saved);
      return true;
    }
    const state = typeof ctx.resolveOrchestratorBrainState === 'function'
      ? await ctx.resolveOrchestratorBrainState(null, String(body?.taskType || 'general').trim())
      : { config: saved.config, resolved: null, candidates: [] };
    sendJson(res, 200, { ok: true, ...state });
    return true;
  }

  return false;
}
