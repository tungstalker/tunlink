/**
 * Modular routes for `/api/memory/state|search|add|reindex|profiles*|brain/*`
 * (local RAG memory, multi-profile management, and Brain Hub + Antigravity sync).
 */
import os from 'node:os';
import path from 'node:path';

export function makeMemoryAdminActor(config, agentName = 'dashboard-admin') {
  return {
    isAdmin: true,
    role: 'host',
    nodeId: config.nodeId,
    agentName,
    scopes: ['memory:admin', 'memory:write_shared']
  };
}

export async function handleMemoryProfilesRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/memory/')) return false;

  const {
    url, config = {}, dataDir, rootDir,
    sendJson = (res, status, payload) => {
      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      }
    },
    readJsonBody = async (req) => {
      return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try {
            resolve(body ? JSON.parse(body) : {});
          } catch (err) {
            reject(new Error('Invalid JSON body'));
          }
        });
        req.on('error', reject);
      });
    },
    localMemory, obsidianVault, learningSignals, selfEvolve,
    resolveSwarmMemoryHostTarget, maybeProxyMemoryToHost, getActiveSwarmId,
    centralMemoryProfiles, enforceProfileAuth, handleProfileActionRoute,
    buildRemoteBrainAdapter, getAntigravitySyncStatus, syncToAntigravity,
    handleBrainApiRequest, profileSessions, profileSettingsStore
  } = ctx;

  const enrichProfile = (p) => {
    if (!p || !profileSettingsStore) return p;
    try {
      return { ...p, settings: profileSettingsStore.getSettings(p.slug || 'default') };
    } catch {
      return p;
    }
  };
  const listEnrichedProfiles = () => {
    try {
      const profiles = typeof centralMemoryProfiles?.listProfiles === 'function' ? centralMemoryProfiles.listProfiles() : [];
      return Array.isArray(profiles) ? profiles.slice(0, 500).map(enrichProfile) : [];
    } catch {
      return [];
    }
  };
  const extractSettingsPatch = (body) => {
    if (!body || typeof body !== 'object') return null;
    const base = body.settings && typeof body.settings === 'object' ? { ...body.settings } : {};
    for (const k of ['orchestrator_brain', 'workflow_mode', 'context_optimizer', 'engine_preference', 'swarm_shield_strict', 'owner_dev_mode']) {
      if (body[k] !== undefined && base[k] === undefined) base[k] = body[k];
    }
    return Object.keys(base).length > 0 ? base : null;
  };

  if (req.method === 'GET' && pathname === '/api/memory/state') {
    sendJson(res, 200, localMemory.getPublicState());
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/memory/search') {
    if (!url || typeof url.searchParams?.get !== 'function') {
      sendJson(res, 400, { ok: false, error: 'Invalid search request parameters' });
      return true;
    }
    const q = String(url.searchParams.get('q') || '').slice(0, 1000);
    const topK = Math.max(1, Math.min(100, Number(url.searchParams.get('topK') || 3)) );
    const projectKey = String(url.searchParams.get('projectKey') || '').slice(0, 256);
    try {
      const results = localMemory && typeof localMemory.search === 'function'
        ? await localMemory.search(q, { topK, projectKey })
        : [];
      sendJson(res, 200, Array.isArray(results) ? results : []);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || 'Search error' });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/memory/add') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message || 'Invalid JSON body' });
      return true;
    }
    if (!body || typeof body !== 'object') {
      sendJson(res, 400, { ok: false, error: 'Request body must be a valid JSON object' });
      return true;
    }
    try {
      const item = await localMemory.addMemory(body);
      sendJson(res, 200, { ok: true, item, state: localMemory.getPublicState() });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/memory/reindex') {
    const body = await readJsonBody(req).catch(() => ({}));
    const out = await localMemory.reindex({
      vaultDir: obsidianVault?.vaultDir || path.join(dataDir, 'obsidian-vault'),
      learningSignals,
      selfEvolve,
      clearAutoSources: Boolean(body.clearAutoSources)
    });
    sendJson(res, 200, { ...out, state: localMemory.getPublicState() });
    return true;
  }

  if (pathname === '/api/memory/profiles/session' && req.method === 'GET') {
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/profiles/session', method: 'GET', query: url.search || '' });
      if (proxied !== false) return true;
    }
    const clientId = profileSessions.extractClientIdFromRequest(req);
    const reqProf = String(url.searchParams.get('profile') || req.headers['x-tunlink-memory-profile'] || '').trim().toLowerCase();
    const cs = profileSessions.getClientSession(clientId);
    const effectiveSlug = reqProf || cs.activeProfile || 'default';
    const rawProfile = centralMemoryProfiles.getProfile(effectiveSlug, { includePrivateHashes: true });
    const isLocked = Boolean(rawProfile?.password_hash);
    const reqTok = profileSessions.extractTokenFromRequest(req, effectiveSlug);
    const valid = !isLocked || Boolean(reqTok && profileSessions.validateSession(effectiveSlug, reqTok, { clientId }));
    sendJson(res, 200, {
      ok: true,
      clientId,
      activeProfile: cs.activeProfile || 'default',
      profile: effectiveSlug,
      authenticated: valid,
      isLocked,
      requiresUnlock: isLocked && !valid,
      expiresAt: valid && isLocked ? (cs.expiresAt || 0) : 0,
      ...(profileSettingsStore ? { settings: profileSettingsStore.getSettings(effectiveSlug) } : {})
    });
    return true;
  }
  if (pathname === '/api/memory/profiles' && req.method === 'GET') {
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/profiles', method: 'GET' });
      if (proxied !== false) return true;
    }
    sendJson(res, 200, {
      ok: true,
      source: 'local',
      activeSwarmId: hostTarget.activeSwarmId || getActiveSwarmId(config),
      hostNodeId: config.nodeId,
      hostNodeName: config.nodeName || os.hostname(),
      profiles: listEnrichedProfiles()
    });
    return true;
  }
  if (pathname === '/api/memory/profiles' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/profiles', method: 'POST', body });
      if (proxied !== false) return true;
    }
    const editSlug = String(body.slug || '').trim().toLowerCase();
    if (editSlug && centralMemoryProfiles.getProfile(editSlug, { includePrivateHashes: true })) {
      if (!enforceProfileAuth({ req, res, profileSlug: editSlug })) return true;
    }
    try {
      const settingsPatch = extractSettingsPatch(body);
      if (settingsPatch?.owner_dev_mode === true && ctx.ownerSovereignty && typeof ctx.ownerSovereignty.requireOwnerSession === 'function') {
        const ownerGate = ctx.ownerSovereignty.requireOwnerSession(req.headers?.['x-tunlink-owner-token'], { allowWhenUnconfigured: true });
        if (!ownerGate.ok) {
          sendJson(res, 403, ownerGate);
          return true;
        }
      }
      const out = centralMemoryProfiles.upsertProfile(body, { nodeId: config.nodeId });
      if (settingsPatch && profileSettingsStore) {
        const savedSettings = profileSettingsStore.updateSettings(out.profile.slug, settingsPatch);
        if (!savedSettings.ok) {
          sendJson(res, savedSettings.statusCode || 400, savedSettings);
          return true;
        }
      }
      sendJson(res, 200, {
        ...out,
        profile: enrichProfile(out.profile),
        source: 'local',
        hostNodeId: config.nodeId,
        hostNodeName: config.nodeName || os.hostname(),
        profiles: listEnrichedProfiles()
      });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_PROFILE_ERROR', error: err.message });
    }
    return true;
  }

  if (pathname.startsWith('/api/memory/profiles/') && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const relPath = pathname.slice('/api/memory/profiles'.length);
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: `/api/peer-ai/memory/profiles${relPath}`, method: 'POST', body, query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const handled = await handleProfileActionRoute({ req, res, pathname, basePrefix: '/api/memory/profiles', body, isPeerRoute: false });
      if (handled !== false) return true;
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'PROFILE_ACTION_ERROR', error: err.message });
      return true;
    }
  }

  if (pathname.startsWith('/api/memory/brain/')) {
    const subPath = pathname.slice('/api/memory/brain'.length);
    const body = (req.method === 'POST' || req.method === 'PUT') ? await readJsonBody(req).catch(() => ({})) : {};
    const reqProf = String(body?.profile || body?.profile_slug || url.searchParams.get('profile') || 'default').trim().toLowerCase() || 'default';
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost && ((subPath === '/sync/status' && req.method === 'GET') || (subPath === '/sync/antigravity' && req.method === 'POST'))) {
      try {
        const localBaseUrl = body.baseUrl || `http://127.0.0.1:${Number(config.httpPort) || 48788}`;
        const remoteAdapter = buildRemoteBrainAdapter({ req, hostTarget, profile: reqProf });
        const wsDir = body.workspaceDir || url.searchParams.get('workspaceDir') || rootDir;
        if (subPath === '/sync/status') {
          const st = await getAntigravitySyncStatus({ profileSlug: reqProf, brainHub: remoteAdapter, baseUrl: localBaseUrl, workspaceDir: wsDir });
          sendJson(res, 200, { ok: true, profile: reqProf, localMachine: os.hostname(), source: 'swarm-host-to-local', ...st });
          return true;
        }
        const rep = await syncToAntigravity({
          profileSlug: reqProf,
          brainHub: remoteAdapter,
          baseUrl: localBaseUrl,
          workspaceDir: wsDir,
          syncWorkspace: Boolean(body.syncWorkspace),
          importLocalSkills: body.importLocalSkills !== false,
          dryRun: Boolean(body.dryRun)
        });
        const st = await getAntigravitySyncStatus({ profileSlug: reqProf, brainHub: remoteAdapter, baseUrl: localBaseUrl, workspaceDir: wsDir });
        sendJson(res, 200, { ...rep, localMachine: os.hostname(), source: 'swarm-host-to-local', syncStatus: st });
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'SYNC_ERROR', error: err.message });
      }
      return true;
    }
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({
        req, res, hostTarget,
        peerPath: `/api/peer-ai/memory/brain${subPath}`,
        method: req.method,
        body: (req.method === 'POST' || req.method === 'PUT') ? body : null,
        query: url.search || ''
      });
      if (proxied !== false) return true;
    }
    if (!enforceProfileAuth({ req, res, profileSlug: reqProf })) return true;
    try {
      await handleBrainApiRequest({ method: req.method, subPath, url, body, res });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'BRAIN_ERROR', error: err.message });
    }
    return true;
  }

  if (pathname.startsWith('/api/memory/profiles/') && req.method === 'DELETE') {
    const slug = decodeURIComponent(pathname.slice('/api/memory/profiles/'.length));
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: `/api/peer-ai/memory/profiles/${encodeURIComponent(slug)}`, method: 'DELETE' });
      if (proxied !== false) return true;
    }
    if (!enforceProfileAuth({ req, res, profileSlug: slug })) return true;
    try {
      const out = await centralMemoryProfiles.deleteProfile(slug);
      profileSessions.lockProfile(slug);
      profileSettingsStore?.deleteSettings?.(slug);
      sendJson(res, 200, { ...out, source: 'local', hostNodeId: config.nodeId, hostNodeName: config.nodeName || os.hostname(), profiles: listEnrichedProfiles() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_PROFILE_ERROR', error: err.message });
    }
    return true;
  }

  return false;
}
