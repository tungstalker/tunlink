/**
 * Modular routes for `/api/ext-api/keys*` CRUD, rotation, reveal, and test.
 */
import crypto from 'node:crypto';
import { syncSwarmKeyToPeers, revealSecretFromOnlinePeers } from './ext-api-state-routes.mjs';

async function forwardOwnerPeer(ctx, res, ownerNodeId, peerPath, fetchOpts, { safeJson = false } = {}) {
  const { findLinkedTarget, peerFetch, readJsonSafe, sendJson } = ctx;
  const resolved = findLinkedTarget(ownerNodeId, null);
  if (!resolved || resolved.isSelf || !resolved.node?.online) {
    sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
    return { handled: true };
  }
  const r = await peerFetch(resolved, peerPath, fetchOpts);
  const data = safeJson ? await readJsonSafe(r) : await r.json().catch(() => ({}));
  return { handled: false, r, data };
}

function normalizeRouteError(err) {
  const msg = typeof err?.message === 'string' ? err.message : 'Internal Server Error';
  if (/not found|không tìm thấy/i.test(msg)) return { status: 404, code: 'KEY_NOT_FOUND', error: 'Không tìm thấy API Key.' };
  if (/trống|invalid|không hợp lệ|bắt buộc|max length|oversized/i.test(msg)) return { status: 400, code: 'INVALID_KEY_REQUEST', error: msg };
  if (/conflict|trùng|already exists/i.test(msg)) return { status: 409, code: 'KEY_CONFLICT', error: msg };
  if (/unauthorized|forbidden|token/i.test(msg)) return { status: 403, code: 'FORBIDDEN', error: 'Không có quyền thao tác API Key.' };
  return { status: 500, code: 'INTERNAL_ERROR', error: 'Lỗi hệ thống xử lý API Key.' };
}

async function syncSwarmKeyIfNeeded(ctx, key, id) {
  if (key?.scopeType === 'swarm') {
    const rec = ctx.externalApi.exportKeyRecordForSync(id);
    if (rec) return syncSwarmKeyToPeers(ctx, 'upsert', { record: rec });
  }
  return { syncedCount: 0, attemptedCount: 0 };
}

function resolveKeyBaseAndModel(endpoints, key, fallbackNodeId = '') {
  const m = key.scopeType === 'machine'
    ? endpoints.machines.find((x) => x.nodeId === key.targetNodeId || (fallbackNodeId && x.nodeId === fallbackNodeId))
    : null;
  const baseUrl = key.scopeType === 'swarm' || key.hostedOn === 'hub-proxy'
    ? endpoints.swarmV1Url
    : (m?.preferredV1Url || endpoints.swarmV1Url);
  const model = key.scopeType === 'swarm' ? 'swarm/auto' : (m?.models?.[0] || 'auto');
  return { m, baseUrl, model };
}

export async function handleExtApiKeysRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (pathname !== '/api/ext-api/keys' && !pathname.startsWith('/api/ext-api/keys/')) return false;

  const {
    url, config = {}, sendJson, readJsonBody, externalApi,
    buildExternalApiEndpoints, buildIntegrationSnippets,
    findLinkedTarget, peerFetch, getActiveSwarmId, getLinkedNodes,
    syncNodeSlots, saveConfig, aiPool
  } = ctx;
  const jsonHdrs = { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' };

  if (req.method === 'POST' && pathname === '/api/ext-api/keys') {
    const body = await readJsonBody(req).catch(() => ({}));
    if (body && typeof body === 'object' && body.name && typeof body.name === 'string' && body.name.length > 256) {
      sendJson(res, 400, { ok: false, code: 'INVALID_KEY_REQUEST', error: 'Tên API Key quá dài (tối đa 256 ký tự).' });
      return true;
    }
    const scopeType = body.scopeType === 'swarm' ? 'swarm' : 'machine';
    const targetNodeId = scopeType === 'machine' ? String(body.targetNodeId || config.nodeId).trim() : config.nodeId;
    const endpoints = await buildExternalApiEndpoints(req);
    const targetMachine = endpoints.machines.find((m) => m.nodeId === targetNodeId);

    if (scopeType === 'machine' && targetNodeId !== config.nodeId) {
      const resolved = findLinkedTarget(targetNodeId, null);
      if (resolved && !resolved.isSelf && resolved.node?.online) {
        try {
          const r = await peerFetch(resolved, '/api/ext-api/keys', {
            method: 'POST', headers: jsonHdrs, signal: AbortSignal.timeout(8000),
            body: JSON.stringify({ ...body, scopeType: 'machine', targetNodeId, targetNodeName: targetMachine?.nodeName || resolved.node?.nodeName || targetNodeId })
          });
          const d = await r.json().catch(() => null);
          if (r.ok && d?.ok && d?.secret) {
            sendJson(res, 200, {
              ...d, ownerNodeId: targetNodeId, ownerNodeName: targetMachine?.nodeName || targetNodeId,
              snippets: buildIntegrationSnippets({ baseUrl: targetMachine?.preferredV1Url || endpoints.swarmV1Url, apiKey: d.secret, model: targetMachine?.models?.[0] || 'auto', scopeType: 'machine', nodeName: targetMachine?.nodeName || targetNodeId })
            });
            return true;
          }
          if (body.fallbackToHubProxy === false) {
            sendJson(res, r.status || 502, { ok: false, error: d?.error || 'Không tạo được API Key trực tiếp trên máy đích.' });
            return true;
          }
        } catch {}
      }
      const created = externalApi.createKey({ ...body, scopeType: 'machine', targetNodeId, targetNodeName: targetMachine?.nodeName || targetNodeId, hostedOn: 'hub-proxy' });
      sendJson(res, 200, {
        ok: true, hostedOn: 'hub-proxy', ownerNodeId: config.nodeId, ownerNodeName: config.nodeName, ...created,
        snippets: buildIntegrationSnippets({ baseUrl: endpoints.swarmV1Url, apiKey: created.secret, model: targetMachine?.models?.[0] || 'auto', scopeType: 'machine', nodeName: `${targetMachine?.nodeName || targetNodeId} (via Hub)` }),
        hubSlotV1Url: targetMachine?.hubSlotV1Url || endpoints.swarmV1Url
      });
      return true;
    }

    const created = externalApi.createKey({
      ...body, scopeType,
      targetNodeId: scopeType === 'machine' ? config.nodeId : '',
      targetNodeName: scopeType === 'machine' ? config.nodeName : '',
      swarmId: body.swarmId || getActiveSwarmId(config), hostedOn: 'local'
    });
    const syncRes = await syncSwarmKeyIfNeeded(ctx, { scopeType }, created.key.id);
    sendJson(res, 200, {
      ok: true, hostedOn: 'local', ownerNodeId: config.nodeId, ownerNodeName: config.nodeName,
      syncedPeersCount: syncRes.syncedCount, ...created,
      snippets: buildIntegrationSnippets({
        baseUrl: scopeType === 'swarm' ? endpoints.swarmV1Url : (targetMachine?.preferredV1Url || endpoints.swarmV1Url),
        apiKey: created.secret,
        model: scopeType === 'swarm' ? 'swarm/auto' : (targetMachine?.models?.[0] || 'auto'),
        scopeType, nodeName: scopeType === 'swarm' ? 'Swarm' : config.nodeName
      })
    });
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/')) {
    const suffixMatch = pathname.slice('/api/ext-api/keys/'.length).match(/^(.+)\/(toggle|rename|routing|target|rotate|reveal|test)$/);
    if (!suffixMatch) return false;
    const id = decodeURIComponent(suffixMatch[1]);
    if (!id || typeof id !== 'string' || id.length > 128) {
      sendJson(res, 400, { ok: false, code: 'INVALID_KEY_REQUEST', error: 'ID API Key không hợp lệ.' });
      return true;
    }
    const action = suffixMatch[2];
    const body = await readJsonBody(req).catch(() => ({}));
    const ownerNodeId = String(body.ownerNodeId || '').trim();
    const isRemote = Boolean(ownerNodeId && ownerNodeId !== config.nodeId);
    const encId = encodeURIComponent(id);

    if (action === 'toggle' || action === 'rename' || action === 'routing' || action === 'target') {
      if (action === 'rename' && !String(body.name || '').trim()) {
        sendJson(res, 400, { ok: false, error: 'Tên API Key không được để trống.' });
        return true;
      }
      const patch = action === 'target' ? {
        engine: body.engine !== undefined ? String(body.engine || '') : undefined,
        model: body.model !== undefined ? String(body.model || '') : undefined,
        nodeId: body.nodeId !== undefined ? String(body.nodeId || '') : undefined
      } : null;
      const peerBody = action === 'toggle' ? { enabled: body.enabled }
        : action === 'rename' ? { name: String(body.name || '').trim() }
        : action === 'routing' ? { routingMode: String(body.routingMode || 'auto').trim() }
        : patch;

      if (isRemote) {
        const fw = await forwardOwnerPeer(ctx, res, ownerNodeId, `/api/ext-api/keys/${encId}/${action}`, {
          method: 'POST', headers: jsonHdrs, ...(action !== 'toggle' ? { timeoutMs: 8000 } : {}),
          body: JSON.stringify(peerBody)
        }, { safeJson: action !== 'toggle' });
        if (!fw.handled) sendJson(res, fw.r.status, fw.data);
        return true;
      }
      try {
        const key = action === 'toggle' ? externalApi.toggleKey(id, body.enabled)
          : action === 'rename' ? externalApi.renameKey(id, peerBody.name)
          : action === 'routing' ? externalApi.updateRoutingMode(id, peerBody.routingMode)
          : externalApi.updateKeyTarget(id, patch);
        await syncSwarmKeyIfNeeded(ctx, key, id);
        sendJson(res, 200, { ok: true, key });
      } catch (err) {
        sendJson(res, action === 'rename' && /trống/i.test(err.message) ? 400 : 404, { ok: false, error: err.message });
      }
      return true;
    }

    if (action === 'rotate') {
      const endpoints = await buildExternalApiEndpoints(req);
      if (isRemote) {
        const fw = await forwardOwnerPeer(ctx, res, ownerNodeId, `/api/ext-api/keys/${encId}/rotate`, { method: 'POST', headers: jsonHdrs, body: '{}' });
        if (!fw.handled) {
          if (fw.r.ok && fw.data.secret) {
            const m = endpoints.machines.find((x) => x.nodeId === ownerNodeId);
            fw.data.snippets = buildIntegrationSnippets({ baseUrl: m?.preferredV1Url || endpoints.swarmV1Url, apiKey: fw.data.secret, model: m?.models?.[0] || 'auto', scopeType: 'machine', nodeName: m?.nodeName || ownerNodeId });
          }
          sendJson(res, fw.r.status, fw.data);
        }
        return true;
      }
      try {
        const out = externalApi.rotateKey(id);
        await syncSwarmKeyIfNeeded(ctx, out.key, id);
        const { m, baseUrl, model } = resolveKeyBaseAndModel(endpoints, out.key);
        sendJson(res, 200, { ok: true, ...out, snippets: buildIntegrationSnippets({ baseUrl, apiKey: out.secret, model, scopeType: out.key.scopeType, nodeName: m?.nodeName || out.key.targetNodeName || config.nodeName }) });
      } catch (err) {
        const norm = normalizeRouteError(err);
        sendJson(res, norm.status, { ok: false, code: norm.code, error: norm.error });
      }
      return true;
    }

    if (action === 'reveal') {
      const endpoints = await buildExternalApiEndpoints(req);
      if (isRemote) {
        const fw = await forwardOwnerPeer(ctx, res, ownerNodeId, `/api/ext-api/keys/${encId}/reveal`, { method: 'POST', headers: jsonHdrs, timeoutMs: 8000, body: JSON.stringify({ noPeerFallback: Boolean(body.noPeerFallback) }) }, { safeJson: true });
        if (!fw.handled) {
          if (fw.r.ok && !fw.data.secret && !body.noPeerFallback) {
            const localRev = (() => { try { return externalApi.revealKeySecret(id); } catch { return null; } })();
            const peerRev = localRev?.secret ? localRev : await revealSecretFromOnlinePeers(ctx, id, endpoints, new Set([ownerNodeId]));
            if (peerRev?.secret) { fw.data.secret = peerRev.secret; fw.data.hasStoredSecret = true; }
          }
          if (fw.r.ok && fw.data.key) {
            const { m, baseUrl, model } = resolveKeyBaseAndModel(endpoints, fw.data.key, ownerNodeId);
            fw.data.snippets = buildIntegrationSnippets({ baseUrl, apiKey: fw.data.secret || '<YOUR_API_KEY>', model, scopeType: fw.data.key.scopeType, nodeName: m?.nodeName || fw.data.key.targetNodeName || ownerNodeId });
          }
          sendJson(res, fw.r.status, fw.data);
        }
        return true;
      }
      try {
        const revealed = externalApi.revealKeySecret(id);
        if (!revealed.secret && !body.noPeerFallback) {
          const peerRev = await revealSecretFromOnlinePeers(ctx, id, endpoints);
          if (peerRev?.secret) { revealed.secret = peerRev.secret; revealed.hasStoredSecret = true; }
        }
        const { m, baseUrl, model } = resolveKeyBaseAndModel(endpoints, revealed.key);
        sendJson(res, 200, { ok: true, ...revealed, snippets: buildIntegrationSnippets({ baseUrl, apiKey: revealed.secret || '<YOUR_API_KEY>', model, scopeType: revealed.key.scopeType, nodeName: m?.nodeName || revealed.key.targetNodeName || config.nodeName }) });
      } catch (err) {
        sendJson(res, 404, { ok: false, error: err.message });
      }
      return true;
    }

    if (action === 'test') {
      if (isRemote) {
        const fw = await forwardOwnerPeer(ctx, res, ownerNodeId, `/api/ext-api/keys/${encId}/test`, { method: 'POST', headers: jsonHdrs, body: '{}' });
        if (!fw.handled) sendJson(res, fw.r.status, fw.data);
        return true;
      }
      const key = externalApi.getKeyById(id);
      if (!key) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy API Key.' }); return true; }
      const t0 = Date.now();
      const allNodes = await getLinkedNodes();
      const { nodeToSlot } = syncNodeSlots(config, saveConfig);
      const list = externalApi.listModelsForKey(key, { config, linkedNodes: allNodes, nodeToSlot, aiPoolState: aiPool.getPublicState() });
      const eligible = externalApi.getEligibleNodesForKey(key, { config, linkedNodes: allNodes });
      let hasStoredSecret = false;
      let secretVerified = null;
      try {
        const revealed = externalApi.revealKeySecret(id);
        hasStoredSecret = Boolean(revealed.secret);
        if (revealed.secret && key.keyHash) {
          secretVerified = crypto.createHash('sha256').update(revealed.secret, 'utf8').digest('hex') === key.keyHash;
        }
      } catch {}
      sendJson(res, 200, { ok: true, latencyMs: Date.now() - t0, hasStoredSecret, secretVerified, eligibleNodesCount: eligible.length, modelsCount: list.data.length, sampleModels: list.data.slice(0, 8).map((m) => m.id) });
      return true;
    }
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/ext-api/keys/')) {
    const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length));
    const ownerNodeId = String(url.searchParams.get('ownerNodeId') || '').trim();
    if (ownerNodeId && ownerNodeId !== config.nodeId) {
      const fw = await forwardOwnerPeer(ctx, res, ownerNodeId, `/api/ext-api/keys/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'x-tunlink-portal-proxy': '1' } });
      if (!fw.handled) sendJson(res, fw.r.status, fw.data);
      return true;
    }
    try {
      const existingKey = externalApi.getKeyById(id);
      const delOut = externalApi.deleteKey(id);
      if (existingKey?.scopeType === 'swarm') await syncSwarmKeyToPeers(ctx, 'delete', { keyId: id });
      sendJson(res, 200, delOut);
    } catch (err) {
      sendJson(res, 404, { ok: false, error: err.message });
    }
    return true;
  }

  return false;
}
