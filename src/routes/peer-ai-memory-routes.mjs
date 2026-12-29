/**
 * Modular routes for `/api/peer-ai/memory/*` (`phase: 'peer-control'`).
 */
import os from 'node:os';

export async function handlePeerAiMemoryRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'peer-control') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/peer-ai/memory/')) return false;

  const {
    url, auth = {}, config = {}, saveConfig, sendJson, readJsonBody,
    enforceProfileAuth, handleBrainApiRequest, centralMemoryProfiles,
    handleProfileActionRoute, profileSessions, buildMcpMemoryConfigPayload
  } = ctx;

  if (pathname.startsWith('/api/peer-ai/memory/brain/')) {
    const subPath = pathname.slice('/api/peer-ai/memory/brain'.length);
    const body = (req.method === 'POST' || req.method === 'PUT') ? await readJsonBody(req).catch(() => ({})) : {};
    const reqProf = String(body?.profile || body?.profile_slug || url.searchParams.get('profile') || 'default').trim().toLowerCase() || 'default';
    if (!enforceProfileAuth({ req, res, profileSlug: reqProf, isPeerRoute: true })) return true;
    try {
      await handleBrainApiRequest({ method: req.method, subPath, url, body, res });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'BRAIN_ERROR', error: err.message });
    }
    return true;
  }

  const peerAdminActor = {
    isAdmin: true, role: 'host', nodeId: auth.peerNodeId || config.nodeId,
    agentName: 'swarm-peer-ui', scopes: ['memory:admin', 'memory:write_shared']
  };

  if (pathname === '/api/peer-ai/memory/profiles/session' && req.method === 'GET') {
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
      expiresAt: valid && isLocked ? (cs.expiresAt || 0) : 0
    });
    return true;
  }
  if (pathname === '/api/peer-ai/memory/profiles' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true, hostNodeId: config.nodeId,
      hostNodeName: config.nodeName || os.hostname(),
      profiles: centralMemoryProfiles.listProfiles()
    });
    return true;
  }
  if (pathname === '/api/peer-ai/memory/profiles' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const editSlug = String(body.slug || '').trim().toLowerCase();
    if (editSlug && centralMemoryProfiles.getProfile(editSlug, { includePrivateHashes: true })) {
      if (!enforceProfileAuth({ req, res, profileSlug: editSlug, isPeerRoute: true })) return true;
    }
    try {
      const out = centralMemoryProfiles.upsertProfile(body, { nodeId: auth.peerNodeId || config.nodeId });
      sendJson(res, 200, { ...out, profiles: centralMemoryProfiles.listProfiles() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_PROFILE_ERROR', error: err.message });
    }
    return true;
  }
  if (pathname.startsWith('/api/peer-ai/memory/profiles/') && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    try {
      const handled = await handleProfileActionRoute({ req, res, pathname, basePrefix: '/api/peer-ai/memory/profiles', body, isPeerRoute: true });
      if (handled !== false) return true;
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'PROFILE_ACTION_ERROR', error: err.message });
      return true;
    }
  }
  if (pathname.startsWith('/api/peer-ai/memory/profiles/') && req.method === 'DELETE') {
    const slug = decodeURIComponent(pathname.slice('/api/peer-ai/memory/profiles/'.length));
    if (!enforceProfileAuth({ req, res, profileSlug: slug, isPeerRoute: true })) return true;
    try {
      const out = await centralMemoryProfiles.deleteProfile(slug);
      profileSessions.lockProfile(slug);
      sendJson(res, 200, { ...out, profiles: centralMemoryProfiles.listProfiles() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_PROFILE_ERROR', error: err.message });
    }
    return true;
  }

  try {
    if (pathname === '/api/peer-ai/memory/entries' && req.method === 'GET') {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const confidence = url.searchParams.get('confidence') || '';
      const nsParam = url.searchParams.get('namespace') || url.searchParams.get('namespaces') || '';
      const [resData, stats] = await Promise.all([
        bundle.service.search({
          query: url.searchParams.get('q') || url.searchParams.get('query') || '',
          namespaces: nsParam ? [nsParam] : [],
          tags: url.searchParams.get('tags') || '',
          confidence, tier: url.searchParams.get('tier') || '',
          include_archived: url.searchParams.get('include_archived') === '1',
          include_drafts: url.searchParams.get('include_drafts') === '1' || confidence === 'draft' || confidence === 'all' || !confidence,
          limit: Number(url.searchParams.get('limit') || 50),
          offset: Number(url.searchParams.get('offset') || 0),
          profile: bundle.profile
        }, peerAdminActor, { profile: bundle.profile }),
        bundle.service.stats()
      ]);
      sendJson(res, 200, { ...resData, profile: bundle.profile.slug, stats });
      return true;
    }
    if (pathname === '/api/peer-ai/memory/entry' && req.method === 'GET') {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.get({ id: url.searchParams.get('id') || '', namespace: url.searchParams.get('namespace') || '', key: url.searchParams.get('key') || '', profile: bundle.profile }, peerAdminActor, { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug });
      return true;
    }
    if (pathname === '/api/peer-ai/memory/upsert' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const profileSlug = body.profile || url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.upsert({ ...body, profile: bundle.profile }, peerAdminActor, { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
      return true;
    }
    if (pathname === '/api/peer-ai/memory/approve' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const profileSlug = body.profile || url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.approve({ id: body.id || '', targetNamespace: body.target_namespace || body.targetNamespace || '' }, peerAdminActor);
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
      return true;
    }
    if (pathname === '/api/peer-ai/memory/delete' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const profileSlug = body.profile || url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.delete({ id: body.id || '', namespace: body.namespace || '', key: body.key || '', profile: bundle.profile }, peerAdminActor, { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
      return true;
    }
    if (pathname.startsWith('/api/peer-ai/memory/entries/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/peer-ai/memory/entries/'.length));
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.delete({ id, profile: bundle.profile }, peerAdminActor, { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
      return true;
    }
    if (pathname === '/api/peer-ai/memory/namespaces' && req.method === 'GET') {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug, isPeerRoute: true })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const [nsRes, stats] = await Promise.all([
        bundle.service.listNamespaces(peerAdminActor, { profile: bundle.profile }),
        bundle.service.stats()
      ]);
      sendJson(res, 200, { ...nsRes, profile: bundle.profile.slug, stats });
      return true;
    }
    if (pathname === '/api/peer-ai/memory/config' && req.method === 'GET') {
      sendJson(res, 200, await buildMcpMemoryConfigPayload(url.searchParams.get('profile') || 'default'));
      return true;
    }
    if (pathname === '/api/peer-ai/memory/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (typeof body.memoryAutoInject === 'boolean') config.memoryAutoInject = body.memoryAutoInject;
      if (body.memoryInjectMaxTokens !== undefined) config.memoryInjectMaxTokens = Math.max(100, Math.min(4000, Math.round(Number(body.memoryInjectMaxTokens) || 600)));
      saveConfig(config);
      sendJson(res, 200, { ok: true, memoryAutoInject: config.memoryAutoInject !== false, memoryInjectMaxTokens: Number(config.memoryInjectMaxTokens || 600) });
      return true;
    }
  } catch (err) {
    sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    return true;
  }

  return false;
}
