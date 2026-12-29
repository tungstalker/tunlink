/**
 * Control-plane routes for remote macOS/node engine inspect, setup & model assignment.
 * Enforces strict engine allowlist, shell-injection-free model_id validation & ACL checks.
 */
const ALLOWED_ENGINES = new Set(['splash', 'omlx', 'ollama']);
const ALLOWED_ACTIONS = new Set(['start', 'stop', 'restart', 'status']);
const SAFE_MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/;
const SAFE_MEMORY_RE = /^\d+(?:\.\d+)?(?:GB|MB|G|M)?$/i;

function isSafeModelId(raw) {
  const s = String(raw || '').trim();
  if (!s || s.includes('..') || /\s/.test(s)) return false;
  return SAFE_MODEL_RE.test(s);
}

export function validateEngineSetupPayload(body = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const engine = String(b.engine || '').trim().toLowerCase();
  if (!ALLOWED_ENGINES.has(engine)) {
    return { ok: false, error: 'engine phải thuộc: splash, omlx, ollama.' };
  }
  const action = String(b.action || 'restart').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) {
    return { ok: false, error: 'action phải thuộc: start, stop, restart, status.' };
  }
  const out = {
    engine,
    action,
    force_takeover: Boolean(b.force_takeover)
  };
  if (b.port !== undefined && b.port !== null && b.port !== '') {
    const port = Number(b.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      return { ok: false, error: 'port phải là số nguyên từ 1024 đến 65535.' };
    }
    out.port = port;
  }
  if (b.max_concurrency !== undefined && b.max_concurrency !== null && b.max_concurrency !== '') {
    const cc = Number(b.max_concurrency);
    if (!Number.isInteger(cc) || cc < 1 || cc > 16) {
      return { ok: false, error: 'max_concurrency phải là số nguyên từ 1 đến 16.' };
    }
    out.max_concurrency = cc;
  }
  if (b.persistent_cache !== undefined) {
    out.persistent_cache = Boolean(b.persistent_cache);
  }
  if (b.max_memory !== undefined && b.max_memory !== null && b.max_memory !== '') {
    const mem = String(b.max_memory).trim();
    if (!SAFE_MEMORY_RE.test(mem)) {
      return { ok: false, error: 'max_memory không hợp lệ (ví dụ: 24GB, 16384MB).' };
    }
    out.max_memory = mem;
  }
  if (b.model !== undefined && b.model !== null && b.model !== '') {
    const m = String(b.model).trim();
    if (!isSafeModelId(m)) {
      return { ok: false, error: 'model không hợp lệ (chỉ cho phép [a-zA-Z0-9._:/-]).' };
    }
    out.model = m;
  }
  return { ok: true, value: out };
}

export function validateAssignModelPayload(body = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const engine = String(b.engine || 'splash').trim().toLowerCase();
  if (!ALLOWED_ENGINES.has(engine)) {
    return { ok: false, error: 'engine phải thuộc: splash, omlx, ollama.' };
  }
  const modelId = String(b.model_id ?? b.model ?? '').trim();
  if (!isSafeModelId(modelId)) {
    return { ok: false, error: 'model_id không hợp lệ hoặc chứa ký tự không an toàn.' };
  }
  const out = {
    engine,
    model_id: modelId,
    force_takeover: Boolean(b.force_takeover)
  };
  if (b.port !== undefined && b.port !== null && b.port !== '') {
    const port = Number(b.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      return { ok: false, error: 'port phải là số nguyên từ 1024 đến 65535.' };
    }
    out.port = port;
  }
  if (b.max_concurrency !== undefined && b.max_concurrency !== null && b.max_concurrency !== '') {
    const cc = Number(b.max_concurrency);
    if (!Number.isInteger(cc) || cc < 1 || cc > 16) {
      return { ok: false, error: 'max_concurrency phải là số nguyên từ 1 đến 16.' };
    }
    out.max_concurrency = cc;
  }
  if (b.persistent_cache !== undefined) out.persistent_cache = Boolean(b.persistent_cache);
  if (b.max_memory !== undefined && b.max_memory !== null && b.max_memory !== '') {
    const mem = String(b.max_memory).trim();
    if (!SAFE_MEMORY_RE.test(mem)) {
      return { ok: false, error: 'max_memory không hợp lệ.' };
    }
    out.max_memory = mem;
  }
  return { ok: true, value: out };
}

const NODE_OP_RE = /^\/api\/nodes\/([^/]+)\/engines\/(inspect|setup|assign-model)$/;
const SELF_OP_RE = /^\/api\/node\/engines\/(inspect|setup|assign-model)$/;

export async function handleEngineControlRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  if (req.method !== 'POST') return false;
  const pathname = ctx.pathname ?? '';

  const nodeMatch = pathname.match(NODE_OP_RE);
  const selfMatch = pathname.match(SELF_OP_RE);
  if (!nodeMatch && !selfMatch) return false;

  const {
    config = {}, sendJson, readJsonBody, findLinkedTarget, peerFetch, tryProxyMeshViaHub,
    macEngineManager, isLocalRequest, authenticatePeer, checkRequestControlPermission,
    getPrimaryLanIp, getLocalTailscaleIpBestEffort, discovery,
    invalidateSystemProfileCache, desktopTunnelClient
  } = ctx;

  const op = nodeMatch ? nodeMatch[2] : selfMatch[1];
  const rawNodeId = nodeMatch ? decodeURIComponent(nodeMatch[1]) : config.nodeId;
  const body = await readJsonBody(req).catch(() => ({}));

  let validated = {};
  if (op === 'setup') {
    const v = validateEngineSetupPayload(body);
    if (!v.ok) { sendJson(res, 400, { ok: false, error: v.error }); return true; }
    validated = v.value;
  } else if (op === 'assign-model') {
    const v = validateAssignModelPayload(body);
    if (!v.ok) { sendJson(res, 400, { ok: false, error: v.error }); return true; }
    validated = v.value;
  }

  // Enforce peer control permission on direct worker endpoint (/api/node/engines/*)
  if (selfMatch) {
    const auth = typeof isLocalRequest === 'function' && isLocalRequest(req)
      ? { isLocal: true, peerNodeId: '' }
      : (typeof authenticatePeer === 'function' ? authenticatePeer(req) : { isLocal: false, peerNodeId: '' });
    const perm = typeof checkRequestControlPermission === 'function'
      ? checkRequestControlPermission(config, req, auth)
      : { allowed: Boolean(auth?.isLocal) };
    if (!perm.allowed) {
      sendJson(res, 403, {
        ok: false,
        code: 'CONTROL_PERMISSION_REQUIRED',
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        error: 'Chưa có quyền điều khiển engine trên node này.'
      });
      return true;
    }
  }

  const runLocal = async () => {
    if (!macEngineManager) {
      sendJson(res, 501, { ok: false, error: 'Engine lifecycle manager chưa được khởi tạo.' });
      return;
    }
    const tailscaleIp = typeof getLocalTailscaleIpBestEffort === 'function'
      ? await getLocalTailscaleIpBestEffort().catch(() => '')
      : '';
    const lanIp = typeof getPrimaryLanIp === 'function' ? (getPrimaryLanIp() || '') : '';
    const out = op === 'inspect'
      ? await macEngineManager.inspect({ tailscaleIp, lanIp })
      : (op === 'setup'
        ? await macEngineManager.setup({ ...validated, tailscaleIp, lanIp })
        : await macEngineManager.assignModel({ ...validated, tailscaleIp, lanIp }));
    if (typeof invalidateSystemProfileCache === 'function') invalidateSystemProfileCache();
    desktopTunnelClient?.pushProfilesNow?.().catch?.(() => {});
    sendJson(res, out?.ok ? 200 : (Number(out?.statusCode) || 400), out);
  };

  if (selfMatch) {
    await runLocal();
    return true;
  }

  const resolved = typeof findLinkedTarget === 'function' ? findLinkedTarget(rawNodeId, null) : null;
  if (!resolved) {
    if (typeof tryProxyMeshViaHub === 'function') {
      const proxied = await tryProxyMeshViaHub(req, res, {
        targetNodeId: rawNodeId,
        meshPath: `/api/nodes/${encodeURIComponent(rawNodeId)}/engines/${op}`,
        method: 'POST',
        body: validated,
        timeoutMs: op === 'inspect' ? 15000 : 135000
      });
      if (proxied) return true;
    }
    sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy đích.' });
    return true;
  }
  if (resolved.isSelf) {
    await runLocal();
    return true;
  }
  if (!resolved.node?.online) {
    sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
    return true;
  }

  try {
    const rr = await peerFetch(resolved, `/api/node/engines/${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validated),
      timeoutMs: op === 'inspect' ? 15000 : 135000
    });
    const out = await rr.json().catch(() => ({ ok: false, error: 'Phản hồi không hợp lệ từ node đích.' }));
    if (rr.ok && out?.ok) {
      discovery?.pollTrustedPeers?.().catch?.(() => {});
    }
    sendJson(res, rr.status, out);
  } catch (err) {
    sendJson(res, 502, { ok: false, error: err?.message || 'Lỗi gửi lệnh engine tới node đích.' });
  }
  return true;
}
