/**
 * Modular HTTP routes for per-profile operational settings & Context Optimizer registry.
 * Endpoints:
 *   GET /api/profiles/optimizer/providers
 *   GET/PATCH/POST /api/profiles/settings
 */
import {
  EXTERNAL_INBOUND_PROFILE_SLUG,
  defaultContextOptimizerRegistry,
  WORKFLOW_PRESET_META,
  presetIdFromWorkflowMode,
  workflowModeFromPresetId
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
  const presetId = presetIdFromWorkflowMode(settings.workflow_mode);
  const presetMeta = WORKFLOW_PRESET_META.find((p) => p.presetId === presetId) || WORKFLOW_PRESET_META[0];
  return {
    ok: true,
    profile_id: id,
    is_external_inbound: isExternalInbound,
    settings,
    effective: settings,
    workflow_preset_id: presetId,
    workflow_preset_label: presetMeta.label,
    workflow_preset_short_label: presetMeta.shortLabel,
    workflow_presets: WORKFLOW_PRESET_META,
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
  if (req && req.method && !['GET', 'POST', 'PATCH', 'OPTIONS'].includes(req.method.toUpperCase())) {
    if (typeof ctx.sendJson === 'function') {
      ctx.sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' });
    }
    return true;
  }

  const { sendJson, readJsonBody, profileSettingsStore, profileSessions, enforceProfileAuth, orchestratorBrainStore, workflowEngine } = ctx;
  const registry = ctx.contextOptimizerRegistry || defaultContextOptimizerRegistry;

  if (pathname === '/api/profiles/optimizer/providers' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, providers: registry.list() });
    return true;
  }

  if (pathname === '/api/profiles/settings' && req.method === 'GET') {
    if (!profileSettingsStore) {
      sendJson(res, 503, { ok: false, code: 'PROFILE_SETTINGS_UNAVAILABLE', error: 'ProfileSettingsStore unavailable' });
      return true;
    }
    const profileId = resolveProfileId(req, ctx.url, {}, profileSessions);
    sendJson(res, 200, buildSettingsResponse(profileSettingsStore, registry, profileId));
    return true;
  }

  if (pathname === '/api/profiles/settings' && (req.method === 'PATCH' || req.method === 'POST')) {
    if (typeof readJsonBody !== 'function') {
      sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', error: 'Missing readJsonBody' });
      return true;
    }
    const body = await readJsonBody(req).catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, code: 'INVALID_JSON_BODY', error: 'Malformed or non-object JSON body' });
      return true;
    }
    if (body.settings && typeof body.settings !== 'object') {
      sendJson(res, 400, { ok: false, code: 'INVALID_SETTINGS_OBJECT', error: 'Settings field must be an object' });
      return true;
    }
    if (!profileSettingsStore) {
      sendJson(res, 503, { ok: false, code: 'PROFILE_SETTINGS_UNAVAILABLE', error: 'ProfileSettingsStore unavailable' });
      return true;
    }
    const profileId = resolveProfileId(req, ctx.url, body, profileSessions);
    if (typeof enforceProfileAuth === 'function' && profileId !== 'default') {
      if (!enforceProfileAuth({ req, res, profileSlug: profileId })) return true;
    }
    const patch = body?.settings && typeof body.settings === 'object' ? { ...body.settings } : { ...body };
    delete patch.profile_id;
    delete patch.profile;
    if (patch.workflow_preset_id !== undefined && patch.workflow_mode === undefined) {
      patch.workflow_mode = workflowModeFromPresetId(patch.workflow_preset_id);
    }
    delete patch.workflow_preset_id;
    if (patch.owner_dev_mode !== undefined && ctx.ownerSovereignty && typeof ctx.ownerSovereignty.requireOwnerSession === 'function') {
      const ownerGate = ctx.ownerSovereignty.requireOwnerSession(req.headers?.['x-tunlink-owner-token'], { allowWhenUnconfigured: true });
      if (!ownerGate.ok) {
        sendJson(res, 403, ownerGate);
        return true;
      }
    }
    let saved;
    try {
      if (!profileSettingsStore || typeof profileSettingsStore.updateSettings !== 'function') {
        sendJson(res, 503, { ok: false, code: 'PROFILE_SETTINGS_UNAVAILABLE', error: 'ProfileSettingsStore unavailable' });
        return true;
      }
      saved = profileSettingsStore.updateSettings(profileId, patch);
    } catch (err) {
      sendJson(res, 500, { ok: false, code: 'PROFILE_SETTINGS_STORAGE_ERROR', error: 'Internal storage error updating profile settings' });
      return true;
    }
    if (!saved || !saved.ok) {
      const status = Number(saved?.statusCode) || 400;
      sendJson(res, status, {
        ok: false,
        code: saved?.code || 'PROFILE_SETTINGS_UPDATE_FAILED',
        error: typeof saved?.error === 'string' ? saved.error : 'Failed to update profile settings'
      });
      return true;
    }
    if (saved.profile_id === 'default' && patch.orchestrator_brain && typeof orchestratorBrainStore?.updateConfig === 'function') {
      orchestratorBrainStore.updateConfig(saved.settings.orchestrator_brain);
    }
    if (patch.workflow_mode !== undefined) {
      const targetPresetId = presetIdFromWorkflowMode(saved.settings.workflow_mode);
      const wfKey = saved.profile_id === 'default' ? '__global__' : saved.profile_id;
      try {
        if (typeof workflowEngine?.applyPreset === 'function') {
          workflowEngine.applyPreset(wfKey, targetPresetId);
        } else if (typeof workflowEngine?.saveProfile === 'function') {
          workflowEngine.saveProfile(wfKey, { presetId: targetPresetId });
        }
      } catch {}
    }
    sendJson(res, 200, buildSettingsResponse(profileSettingsStore, registry, saved.profile_id));
    return true;
  }

  return false;
}
