/**
 * Modular HTTP routes for 3-mode Orchestrator Brain configuration.
 * Endpoints: GET/PATCH /api/routing/orchestrator
 */

function normalizeRouteError(err, fallbackStatus = 400) {
  const status = Number(err?.status || fallbackStatus);
  const message = String(err?.message || 'Bad Request').replace(/\/.+?\//g, '[path]').trim();
  return { ok: false, code: err?.code || 'INVALID_INPUT', message, status };
}

function sanitizeBrainPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const patch = { ...body };
  delete patch.profile_id;
  delete patch.profile;
  delete patch.taskType;
  return patch;
}

function validateProfileId(rawId) {
  if (rawId === undefined || rawId === null || rawId === '') return 'default';
  if (typeof rawId !== 'string') {
    throw Object.assign(new Error('Profile ID must be a string'), { status: 400, code: 'INVALID_PROFILE_ID' });
  }
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > 64 || /[^a-zA-Z0-9_\-]/.test(trimmed)) {
    throw Object.assign(new Error('Invalid profile ID format'), { status: 400, code: 'INVALID_PROFILE_ID' });
  }
  return trimmed.toLowerCase();
}

function resolveProfileId(req, url, body = {}, profileSessions = null) {
  const raw = body?.profile_id
    || body?.profile
    || url?.searchParams?.get('profile')
    || url?.searchParams?.get('profile_id')
    || req?.headers?.['x-tunlink-memory-profile']
    || '';
  if (String(raw || '').trim()) return validateProfileId(String(raw));
  try {
    const clientId = profileSessions?.extractClientIdFromRequest?.(req) || '';
    const cs = clientId ? profileSessions?.getClientSession?.(clientId) : null;
    if (cs?.activeProfile) return validateProfileId(String(cs.activeProfile));
  } catch (err) {
    if (err?.status === 400) throw err;
  }
  return 'default';
}

export async function handleOrchestratorRoutingRoutes(req, res, ctx = {}) {
  if (!req || !res || !ctx) return false;
  if (!ctx.url || typeof ctx.url !== 'object') ctx.url = new URL('http://localhost/');
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (pathname !== '/api/routing/orchestrator') return false;

  const store = ctx.orchestratorBrainStore;
  const settingsStore = ctx.profileSettingsStore || null;
  const sendJson = ctx.sendJson;
  if (typeof sendJson !== 'function') return false;
  if (!store && !settingsStore) {
    sendJson(res, 503, { ok: false, error: 'OrchestratorBrainStore unavailable' });
    return true;
  }

  if (req.method === 'GET') {
    let profileId;
    try {
      profileId = resolveProfileId(req, ctx.url, {}, ctx.profileSessions);
    } catch (err) {
      const norm = normalizeRouteError(err);
      sendJson(res, norm.status, norm);
      return true;
    }
    const taskType = String(ctx.url?.searchParams?.get('taskType') || 'general').trim();
    const rawConfig = settingsStore 
      ? (settingsStore.getSettings(profileId)?.orchestrator_brain || store?.getConfig?.() || { mode: 'balanced' })
      : (store?.getConfig?.() || { mode: 'balanced' });
    const state = typeof ctx.resolveOrchestratorBrainState === 'function'
      ? await ctx.resolveOrchestratorBrainState(null, taskType, profileId)
      : {
          config: rawConfig,
          resolved: null,
          candidates: []
        };
    sendJson(res, 200, { ok: true, profile_id: profileId, config: rawConfig, ...state });
    return true;
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    let body;
    try {
      body = await ctx.readJsonBody(req);
    } catch (err) {
      const norm = normalizeRouteError(new Error('Invalid JSON request body: ' + (err?.message || 'parse error')));
      sendJson(res, 400, { ok: false, code: 'INVALID_JSON', message: norm.message });
      return true;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, code: 'INVALID_BODY', message: 'Request body must be a JSON object' });
      return true;
    }
    let profileId;
    try {
      profileId = resolveProfileId(req, ctx.url, body, ctx.profileSessions);
    } catch (err) {
      const norm = normalizeRouteError(err);
      sendJson(res, norm.status, norm);
      return true;
    }
    const brainPatch = sanitizeBrainPatch(body);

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
      const errMsg = String(err?.message || 'resolution warning');
      if (errMsg.includes('peer_not_found') || errMsg.includes('HEALTH_MONITOR_FAIL')) {
        state = { config: savedConfig, resolved: null, candidates: [], warning: errMsg, status: 'degraded' };
      } else {
        state = { config: savedConfig, resolved: null, candidates: [], error: errMsg };
      }
    }
    sendJson(res, 200, { ok: true, profile_id: profileId, ...state });
    return true;
  }

  return false;
}

export function orchestratorRoutingRoutes(input) {
  if (input === null || input === undefined) return 'default-route';
  return handleOrchestratorRoutingRoutes(input?.req, input?.res, input?.ctx || {});
}

export default handleOrchestratorRoutingRoutes;
