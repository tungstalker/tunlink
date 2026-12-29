/**
 * Modular routes for `/api/ext-api/{sync-key,state,cluster,settings,snippets}`
 * and shared peer-sync/reveal helpers for `ext-api-keys-routes.mjs`.
 */
export async function syncSwarmKeyToPeers(ctx, action, payload = {}) {
  const { config, getActiveSwarmId, getLinkedNodes, isNodeInSwarm, findLinkedTarget, peerFetch } = ctx;
  const activeSwarmId = getActiveSwarmId(config);
  const allNodes = await getLinkedNodes();
  const peers = allNodes.filter((n) => !n.isSelf && n.online && (!activeSwarmId || isNodeInSwarm(config, n.nodeId, activeSwarmId)));
  if (peers.length === 0) return { syncedCount: 0, attemptedCount: 0 };
  const results = await Promise.allSettled(
    peers.map(async (p) => {
      const resolved = findLinkedTarget(p.nodeId, null);
      if (!resolved || resolved.isSelf) return false;
      const r = await peerFetch(resolved, '/api/ext-api/sync-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
        body: JSON.stringify({ action, ...payload }),
        signal: AbortSignal.timeout(5000)
      });
      return r.ok;
    })
  );
  const syncedCount = results.filter((x) => x.status === 'fulfilled' && x.value === true).length;
  return { syncedCount, attemptedCount: peers.length };
}

export async function revealSecretFromOnlinePeers(ctx, keyId, endpoints, skipNodeIds = new Set()) {
  const { findLinkedTarget, peerFetch, readJsonSafe } = ctx;
  for (const m of endpoints?.machines || []) {
    if (!m || m.isSelf || !m.online || skipNodeIds.has(m.nodeId)) continue;
    const resolved = findLinkedTarget(m.nodeId, null);
    if (!resolved || resolved.isSelf || !resolved.node?.online) continue;
    try {
      const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(keyId)}/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
        timeoutMs: 5000,
        body: JSON.stringify({ noPeerFallback: true })
      });
      const d = await readJsonSafe(r);
      if (r.ok && d?.secret) {
        return { secret: d.secret, key: d.key || null };
      }
    } catch {}
  }
  return null;
}

export async function handleExtApiStateRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/ext-api/')) return false;

  const {
    config = {},
    sendJson,
    readJsonBody,
    readJsonSafe,
    externalApi,
    buildExternalApiEndpoints,
    buildIntegrationSnippets,
    findLinkedTarget,
    peerFetch
  } = ctx;

  if (req.method === 'POST' && pathname === '/api/ext-api/sync-key') {
    const body = await readJsonBody(req).catch(() => ({}));
    const action = String(body.action || '').trim();
    try {
      if (action === 'upsert') {
        const key = externalApi.upsertSyncedKey(body.record);
        sendJson(res, 200, { ok: true, action, key });
        return true;
      }
      if (action === 'delete') {
        sendJson(res, 200, externalApi.deleteSyncedKey(body.keyId || body.id));
        return true;
      }
      sendJson(res, 400, { ok: false, error: 'Unsupported sync-key action.' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/ext-api/state') {
    const endpoints = await buildExternalApiEndpoints(req);
    sendJson(res, 200, {
      ok: true,
      nodeId: config.nodeId,
      nodeName: config.nodeName,
      ...externalApi.getPublicState(endpoints)
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/ext-api/cluster') {
    const endpoints = await buildExternalApiEndpoints(req);
    const localState = externalApi.getPublicState(endpoints);
    const remoteStates = {};
    const peerErrors = {};

    await Promise.all(
      endpoints.machines
        .filter((m) => !m.isSelf && m.online)
        .map(async (m) => {
          try {
            const resolved = findLinkedTarget(m.nodeId, null);
            if (!resolved || resolved.isSelf) return;
            const r = await peerFetch(resolved, '/api/ext-api/state', {
              headers: { 'x-tunlink-portal-proxy': '1' },
              signal: AbortSignal.timeout(4500)
            });
            const d = await r.json().catch(() => null);
            if (r.ok && d && Array.isArray(d.keys)) {
              remoteStates[m.nodeId] = d;
            } else {
              peerErrors[m.nodeId] = d?.error || `HTTP ${r.status}`;
            }
          } catch (err) {
            peerErrors[m.nodeId] = err.message || 'Unreachable';
          }
        })
    );

    const rawCombinedKeys = [
      ...localState.keys.map((k) => ({ ...k, ownerNodeId: config.nodeId, ownerNodeName: config.nodeName }))
    ];
    for (const [peerId, st] of Object.entries(remoteStates)) {
      const machineMeta = endpoints.machines.find((m) => m.nodeId === peerId);
      for (const k of st.keys || []) {
        rawCombinedKeys.push({
          ...k,
          ownerNodeId: peerId,
          ownerNodeName: machineMeta?.nodeName || st.nodeName || peerId
        });
      }
    }

    const keyMap = new Map();
    for (const item of rawCombinedKeys) {
      const existing = keyMap.get(item.id);
      if (!existing) {
        keyMap.set(item.id, {
          ...item,
          secretOwnerNodeId: item.hasStoredSecret ? item.ownerNodeId : '',
          syncedNodesCount: 1
        });
      } else {
        existing.syncedNodesCount = (existing.syncedNodesCount || 1) + 1;
        if (!existing.hasStoredSecret && item.hasStoredSecret) {
          existing.hasStoredSecret = true;
          existing.secretOwnerNodeId = item.ownerNodeId;
        }
      }
    }
    const combinedKeys = Array.from(keyMap.values());

    const machineStates = {
      [config.nodeId]: {
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        settings: localState.settings,
        keysCount: localState.keys.length,
        nativeSupported: true
      }
    };
    for (const m of endpoints.machines) {
      if (m.isSelf) continue;
      const rs = remoteStates[m.nodeId];
      machineStates[m.nodeId] = {
        nodeId: m.nodeId,
        nodeName: m.nodeName,
        settings: rs?.settings || null,
        keysCount: rs?.keys?.length || 0,
        nativeSupported: Boolean(rs),
        error: peerErrors[m.nodeId] || ''
      };
    }

    sendJson(res, 200, {
      ok: true,
      hubNodeId: config.nodeId,
      hubNodeName: config.nodeName,
      settings: localState.settings,
      endpoints,
      machineStates,
      keys: combinedKeys,
      recentLogs: localState.recentLogs
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ext-api/settings') {
    const body = await readJsonBody(req).catch(() => ({}));
    const targetNodeId = String(body.targetNodeId || '').trim();
    if (targetNodeId && targetNodeId !== config.nodeId) {
      const resolved = findLinkedTarget(targetNodeId, null);
      if (!resolved || resolved.isSelf || !resolved.node?.online) {
        sendJson(res, 503, { ok: false, error: 'Máy đích hiện đang offline.' });
        return true;
      }
      const r = await peerFetch(resolved, '/api/ext-api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
        body: JSON.stringify({ ...body, targetNodeId: '' })
      });
      const data = await r.json().catch(() => ({}));
      sendJson(res, r.status, data);
      return true;
    }
    const settings = externalApi.updateSettings(body);
    sendJson(res, 200, { ok: true, settings });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ext-api/snippets') {
    const body = await readJsonBody(req).catch(() => ({}));
    const endpoints = await buildExternalApiEndpoints(req);
    const keyId = String(body.keyId || '').trim();
    const ownerNodeId = String(body.ownerNodeId || '').trim();
    let resolvedApiKey = String(body.apiKey || '').trim();
    let resolvedKeyObj = null;

    if ((!resolvedApiKey || resolvedApiKey === '<YOUR_API_KEY>') && keyId) {
      const triedNodes = new Set();
      if (ownerNodeId && ownerNodeId !== config.nodeId) {
        triedNodes.add(ownerNodeId);
        const resolved = findLinkedTarget(ownerNodeId, null);
        if (resolved && !resolved.isSelf && resolved.node?.online) {
          try {
            const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(keyId)}/reveal`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
              timeoutMs: 6000,
              body: JSON.stringify({ noPeerFallback: true })
            });
            const d = await readJsonSafe(r);
            if (r.ok && d.secret) {
              resolvedApiKey = d.secret;
              resolvedKeyObj = d.key || null;
            }
          } catch {}
        }
      }
      if (!resolvedApiKey || resolvedApiKey === '<YOUR_API_KEY>') {
        try {
          const rev = externalApi.revealKeySecret(keyId);
          if (rev.secret) resolvedApiKey = rev.secret;
          if (!resolvedKeyObj) resolvedKeyObj = rev.key;
        } catch {}
      }
      if (!resolvedApiKey || resolvedApiKey === '<YOUR_API_KEY>') {
        const peerRev = await revealSecretFromOnlinePeers(ctx, keyId, endpoints, triedNodes);
        if (peerRev?.secret) {
          resolvedApiKey = peerRev.secret;
          if (!resolvedKeyObj && peerRev.key) resolvedKeyObj = peerRev.key;
        }
      }
    }

    const scopeType = (resolvedKeyObj?.scopeType || body.scopeType) === 'machine' ? 'machine' : 'swarm';
    const targetNodeId = resolvedKeyObj?.targetNodeId || body.targetNodeId;
    const m = scopeType === 'machine'
      ? endpoints.machines.find((x) => x.nodeId === targetNodeId)
      : null;
    const baseUrl = body.baseUrl || (scopeType === 'swarm' || resolvedKeyObj?.hostedOn === 'hub-proxy'
      ? endpoints.swarmV1Url
      : (m?.preferredV1Url || endpoints.swarmV1Url));
    const model = body.model || (scopeType === 'swarm' ? 'swarm/auto' : (m?.models?.[0] || 'auto'));
    const finalKey = (resolvedApiKey && resolvedApiKey !== '<YOUR_API_KEY>') ? resolvedApiKey : '<YOUR_API_KEY>';
    const hasRealSecret = finalKey !== '<YOUR_API_KEY>';
    sendJson(res, 200, {
      ok: true,
      secret: hasRealSecret ? finalKey : '',
      hasStoredSecret: hasRealSecret,
      snippets: buildIntegrationSnippets({
        baseUrl,
        apiKey: finalKey,
        model,
        scopeType,
        nodeName: m?.nodeName || resolvedKeyObj?.targetNodeName || config.nodeName
      })
    });
    return true;
  }

  return false;
}
