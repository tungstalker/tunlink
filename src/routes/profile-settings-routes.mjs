/**
 * Modular HTTP routes for per-profile operational settings & Context Optimizer registry.
 * Endpoints:
 *   GET /api/profiles/optimizer/providers
 *   GET/PATCH/POST /api/profiles/settings
 */
import {
  EXTERNAL_INBOUND_PROFILE_SLUG,
  defaultContextOptimizerRegistry
} from '../routing/index.mjs';

function resolveProfileId(req, url, body = {}, profileSessions = null) {
  const raw = body?.profile_id
    || body?.profile
    || url?.searchParams?.get('profile')
    || url?.searchParams?.get('profile_id')
    || req?.headers?.['x-tunlink-memory-profile']
    || '';
  if (String(raw || '').trim()) {
    return String(raw).trim().toLowerCase();
  }
  try {
    const clientId = profileSessions?.extractClientIdFromRequest?.(req) || '';
    const cs = clientId ? profileSessions?.getClientSession?.(clientId) : null;
    if (cs?.activeProfile) return String(cs.activeProfile).trim().toLowerCase();
  } catch {}
  return 'default';
}

function buildSettingsResponse(store, registry, profileId) {
  const id = store.normalizeId(profileId);
  const settings = store.getSettings(id);
  const isExternalInbound = id === EXTERNAL_INBOUND_PROFILE_SLUG;
  const optimizerState = registry.resolveEffective(settings.context_optimizer, {
    allowInternalGraph: !isExternalInbound
  });
  return {
    ok: true,
    profile_id: id,
    is_external_inbound: isExternalInbound,
    settings,
    effective: settings,
    optimizer_state: optimizerState,
    providers: registry.list()
  };
}

export async function handleProfileSettingsRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (pathname !== '/api/profiles/settings' && pathname !== '/api/profiles/optimizer/providers') {
    return false;
  }

  const { sendJson, readJsonBody, profileSettingsStore, profileSessions, enforceProfileAuth, orchestratorBrainStore, workflowEngine } = ctx;
  const registry = ctx.contextOptimizerRegistry || defaultContextOptimizerRegistry;

  if (pathname === '/api/profiles/optimizer/providers' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, providers: registry.list() });
    return true;
  }

  if (!profileSettingsStore) {
    sendJson(res, 503, { ok: false, code: 'PROFILE_SETTINGS_UNAVAILABLE', error: 'ProfileSettingsStore unavailable' });
    return true;
  }

  if (pathname === '/api/profiles/settings' && req.method === 'GET') {
    const profileId = resolveProfileId(req, ctx.url, {}, profileSessions);
    sendJson(res, 200, buildSettingsResponse(profileSettingsStore, registry, profileId));
    return true;
  }

  if (pathname === '/api/profiles/settings' && (req.method === 'PATCH' || req.method === 'POST')) {
    const body = await readJsonBody(req).catch(() => ({}));
    const profileId = resolveProfileId(req, ctx.url, body, profileSessions);
    if (typeof enforceProfileAuth === 'function' && profileId !== 'default') {
      if (!enforceProfileAuth({ req, res, profileSlug: profileId })) return true;
    }
    const patch = body?.settings && typeof body.settings === 'object' ? { ...body.settings } : { ...body };
    delete patch.profile_id;
    delete patch.profile;
    const saved = profileSettingsStore.updateSettings(profileId, patch);
    if (!saved.ok) {
      sendJson(res, saved.statusCode || 400, saved);
      return true;
    }
    if (saved.profile_id === 'default' && patch.orchestrator_brain && typeof orchestratorBrainStore?.updateConfig === 'function') {
      orchestratorBrainStore.updateConfig(saved.settings.orchestrator_brain);
    }
    if (patch.workflow_mode !== undefined && typeof workflowEngine?.saveProfile === 'function') {
      try {
        const wfKey = saved.profile_id === 'default' ? '__global__' : saved.profile_id;
        workflowEngine.saveProfile(wfKey, { mode: saved.settings.workflow_mode });
      } catch {}
    }
    sendJson(res, 200, buildSettingsResponse(profileSettingsStore, registry, saved.profile_id));
    return true;
  }

  return false;
}
