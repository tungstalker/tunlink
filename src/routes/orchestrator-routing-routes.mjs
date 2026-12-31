/**
 * Modular HTTP routes for 3-mode Orchestrator Brain configuration.
 * Endpoints: GET/PATCH /api/routing/orchestrator
 */

function resolveProfileId(req, url, body = {}, profileSessions = null) {
  const raw = body?.profile_id
    || body?.profile
    || url?.searchParams?.get('profile')
    || url?.searchParams?.get('profile_id')
    || req?.headers?.['x-tunlink-memory-profile']
    || '';
  if (String(raw || '').trim()) return String(raw).trim().toLowerCase();
  try {
    const clientId = profileSessions?.extractClientIdFromRequest?.(req) || '';
    const cs = clientId ? profileSessions?.getClientSession?.(clientId) : null;
    if (cs?.activeProfile) return String(cs.activeProfile).trim().toLowerCase();
  } catch {}
  return 'default';
}

export async function handleOrchestratorRoutingRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (pathname !== '/api/routing/orchestrator') return false;

  const store = ctx.orchestratorBrainStore;
  const settingsStore = ctx.profileSettingsStore || null;
  const sendJson = ctx.sendJson;
  if (!store && !settingsStore) {
    sendJson(res, 503, { ok: false, error: 'OrchestratorBrainStore unavailable' });
    return true;
  }

  if (req.method === 'GET') {
    const taskType = String(ctx.url?.searchParams?.get('taskType') || 'general').trim();
    const profileId = resolveProfileId(req, ctx.url, {}, ctx.profileSessions);
    const state = typeof ctx.resolveOrchestratorBrainState === 'function'
      ? await ctx.resolveOrchestratorBrainState(null, taskType, profileId)
      : {
          config: settingsStore ? settingsStore.getSettings(profileId).orchestrator_brain : store.getConfig(),
          resolved: null,
          candidates: []
        };
    sendJson(res, 200, { ok: true, profile_id: profileId, ...state });
    return true;
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    let body;
    try {
      body = await ctx.readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON request body', message: String(err?.message || 'parse error') });
      return true;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
      return true;
    }
    const profileId = resolveProfileId(req, ctx.url, body, ctx.profileSessions);
    const brainPatch = { ...(body || {}) };
    delete brainPatch.profile_id;
    delete brainPatch.profile;
    delete brainPatch.taskType;

    let savedConfig = null;
    if (settingsStore) {
      try {
        const saved = settingsStore.updateSettings(profileId, { orchestrator_brain: brainPatch });
        if (!saved || !saved.ok) {
          sendJson(res, saved?.statusCode || 400, saved || { ok: false, error: 'Failed to update settings' });
          return true;
        }
        savedConfig = saved.settings?.orchestrator_brain || {};
        if (profileId === 'default' && store) {
          store.updateConfig(brainPatch);
        }
      } catch (err) {
        sendJson(res, 500, { ok: false, error: 'Internal settings store error', message: String(err?.message || 'unknown') });
        return true;
      }
    } else {
      try {
        const saved = store.updateConfig(brainPatch);
        if (!saved || !saved.ok) {
          sendJson(res, 400, saved || { ok: false, error: 'Failed to update orchestrator config' });
          return true;
        }
        savedConfig = saved.config || {};
      } catch (err) {
        sendJson(res, 500, { ok: false, error: 'Internal store error', message: String(err?.message || 'unknown') });
        return true;
      }
    }

    let state;
    try {
      state = typeof ctx.resolveOrchestratorBrainState === 'function'
        ? await ctx.resolveOrchestratorBrainState(null, String(body?.taskType || 'general').trim(), profileId)
        : { config: savedConfig, resolved: null, candidates: [] };
    } catch (err) {
      state = { config: savedConfig, resolved: null, candidates: [], error: String(err?.message || 'resolution warning') };
    }
    sendJson(res, 200, { ok: true, profile_id: profileId, ...state });
    return true;
  }

  return false;
}
