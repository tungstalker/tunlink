/**
 * Modular routes for `/api/vm/*` (post-ACL `peer-control` phase).
 * Keeps 100% identical scope checks, status codes, and JSON payloads.
 */
export async function handleVmRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'peer-control') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/vm/')) return false;

  const {
    url,
    auth = {},
    config = {},
    sendJson,
    readJsonBody,
    dataDir,
    getVmLocationsSafe,
    getCatalogWithNasStatus,
    isPeerScopeAllowed,
    getLinkedNodes,
    nasMeshRegistry,
    saveVmLocations,
    startHubDownload,
    getHubDownloadJobs,
    cancelHubDownloadJob,
    runVmClusterOperation,
    listGoldenImages,
    saveGoldenImageFromDir,
    VM_AUTH_SCOPES = [],
    FULL_CONTROL_SCOPE_BUNDLE,
    FULL_CONTROL_SCOPES = [],
    findLinkedTarget,
    accessRequestManager,
    getLocalTailscaleIpBestEffort,
    peerFetch,
    discovery
  } = ctx;

  if (req.method === 'GET' && pathname === '/api/vm/catalog') {
    const engineId = url.searchParams.get('engine') || '';
    const hostArch = url.searchParams.get('arch') || '';
    const locations = await getVmLocationsSafe();
    const catalog = getCatalogWithNasStatus({
      hubRoot: locations.nasHubLocation.rootPath,
      engineId,
      hostArch
    });
    sendJson(res, 200, { ok: true, ...catalog, locations });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/vm/locations') {
    const locations = await getVmLocationsSafe();
    sendJson(res, 200, { ok: true, ...locations });
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/vm/locations') {
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, 'vm:admin')) {
      sendJson(res, 403, { ok: false, code: 'VM_ADMIN_REQUIRED', error: 'Cần quyền vm:admin để thay đổi vị trí lưu VM/NAS.' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const linked = await getLinkedNodes().catch(() => []);
      const reg = nasMeshRegistry.listVolumes({ nodes: linked, includeOffline: false });
      saveVmLocations({
        nasVolumeId: body.nasVolumeId,
        nasSubPath: body.nasSubPath,
        runtimeStorageDir: body.runtimeStorageDir,
        nasVolumes: Array.isArray(reg?.volumes) ? reg.volumes : [],
        dataDir
      });
      sendJson(res, 200, { ok: true, ...(await getVmLocationsSafe()) });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/images/download') {
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, 'vm:control')) {
      sendJson(res, 403, { ok: false, code: 'VM_CONTROL_REQUIRED', error: 'Cần quyền vm:control để tải OS Image/Installer.' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const locations = await getVmLocationsSafe();
      const out = await startHubDownload({
        hubRoot: locations.nasHubLocation.rootPath,
        artifactId: body.artifactId || '',
        kind: body.kind || 'os-image',
        templateId: body.templateId || '',
        engineId: body.engineId || '',
        hostOs: body.hostOs || undefined,
        nodeId: config.nodeId,
        downloadUrl: body.downloadUrl || '',
        estimatedGb: body.estimatedGb,
        syncWait: Boolean(body.syncWait)
      });
      sendJson(res, out.ok ? 200 : (out.locked ? 409 : 400), out);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/vm/images/jobs') {
    sendJson(res, 200, { ok: true, jobs: getHubDownloadJobs() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/images/cancel') {
    const body = await readJsonBody(req);
    const out = cancelHubDownloadJob(body.jobId || '');
    sendJson(res, out.ok ? 200 : 404, out);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/create') {
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, 'vm:control')) {
      sendJson(res, 403, { ok: false, code: 'VM_CONTROL_REQUIRED', error: 'Cần quyền vm:control để tạo VM.' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const out = await runVmClusterOperation({
        targetNodeId: body.targetNodeId || config.nodeId,
        op: 'create',
        payload: body,
        forAi: Boolean(body.forAi)
      });
      sendJson(res, 200, out);
    } catch (err) {
      sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/clone') {
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, 'vm:control')) {
      sendJson(res, 403, { ok: false, code: 'VM_CONTROL_REQUIRED', error: 'Cần quyền vm:control để clone VM.' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const out = await runVmClusterOperation({
        targetNodeId: body.targetNodeId || config.nodeId,
        op: 'clone',
        payload: body
      });
      sendJson(res, 200, out);
    } catch (err) {
      sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/golden-image') {
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, 'vm:admin')) {
      sendJson(res, 403, { ok: false, code: 'VM_ADMIN_REQUIRED', error: 'Cần quyền vm:admin để quản lý Golden Image.' });
      return true;
    }
    const body = await readJsonBody(req);
    const locations = await getVmLocationsSafe();
    const hubRoot = locations.nasHubLocation.rootPath;
    if (body.action === 'list') {
      sendJson(res, 200, { ok: true, goldenImages: listGoldenImages(hubRoot) });
      return true;
    }
    try {
      const out = await saveGoldenImageFromDir({
        hubRoot,
        goldenId: body.goldenId || body.name || `golden-${Date.now()}`,
        sourceDir: body.sourceDir || '',
        meta: {
          name: body.name || body.goldenId,
          templateId: body.templateId || '',
          engine: body.engine || 'docker',
          sshUser: body.sshUser || '',
          defaultPorts: body.defaultPorts || {}
        }
      });
      sendJson(res, 200, out);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/action') {
    const body = await readJsonBody(req);
    const act = String(body.action || 'start').toLowerCase().trim();
    const needScope = (act === 'delete' || act === 'toggle-ai') ? 'vm:admin' : 'vm:control';
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, needScope)) {
      sendJson(res, 403, { ok: false, code: 'VM_SCOPE_REQUIRED', error: `Cần quyền ${needScope} để thực hiện thao tác "${act}".` });
      return true;
    }
    try {
      const out = await runVmClusterOperation({
        targetNodeId: body.targetNodeId || config.nodeId,
        op: act,
        payload: body
      });
      sendJson(res, 200, out);
    } catch (err) {
      sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/exec') {
    if (!auth.isLocal && !isPeerScopeAllowed(config, auth.peerNodeId, 'vm:control')) {
      sendJson(res, 403, { ok: false, code: 'VM_CONTROL_REQUIRED', error: 'Cần quyền vm:control để chạy lệnh trong VM.' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const out = await runVmClusterOperation({
        targetNodeId: body.targetNodeId || config.nodeId,
        op: 'exec',
        payload: body,
        forAi: Boolean(body.forAi)
      });
      sendJson(res, 200, out);
    } catch (err) {
      sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/vm/auth/status') {
    const targetNodeId = url.searchParams.get('nodeId') || config.nodeId;
    if (!targetNodeId || targetNodeId === config.nodeId) {
      sendJson(res, 200, {
        ok: true,
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        allowed: true,
        grantedScopes: ['control.all', ...VM_AUTH_SCOPES],
        hasPin: Boolean(config.controlPin || config.pairPassword),
        pendingRequest: null
      });
      return true;
    }
    const resolved = findLinkedTarget(targetNodeId, null);
    const { outgoing = [] } = accessRequestManager.listForNode(config.nodeId);
    const pending = outgoing.find(
      (r) => r.status === 'pending' && r.from_node_id === config.nodeId && r.to_node_id === targetNodeId
    ) || null;
    if (!resolved || !resolved.node?.online) {
      sendJson(res, 200, {
        ok: true,
        nodeId: targetNodeId,
        online: false,
        allowed: false,
        grantedScopes: [],
        hasPin: true,
        pendingRequest: pending
      });
      return true;
    }
    const granted = Boolean(resolved.node.callerControlAllowed);
    sendJson(res, 200, {
      ok: true,
      nodeId: targetNodeId,
      nodeName: resolved.node.nodeName || targetNodeId,
      online: true,
      allowed: granted,
      grantedScopes: granted ? ['control.all', ...VM_AUTH_SCOPES] : [],
      hasPin: true,
      pendingRequest: pending
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/auth/request') {
    const body = await readJsonBody(req);
    const toNodeId = String(body.nodeId || body.targetNodeId || body.to_node_id || '').trim();
    const scope = VM_AUTH_SCOPES.includes(String(body.scope || '')) ? String(body.scope) : 'vm:control';
    const rememberGrant = body.remember_grant !== false;
    const resolved = findLinkedTarget(toNodeId, null);
    if (!resolved) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy đích.' }); return true; }
    if (resolved.isSelf) { sendJson(res, 200, { ok: true, granted: true, message: 'Máy hiện tại đã có toàn quyền VM.' }); return true; }
    if (!resolved.node?.online) { sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' }); return true; }
    const reqTailscaleIp = await getLocalTailscaleIpBestEffort().catch(() => '');
    const reqScopes = (scope === FULL_CONTROL_SCOPE_BUNDLE || scope === 'control.all')
      ? [...FULL_CONTROL_SCOPES]
      : (Array.isArray(body.scopes) && body.scopes.length > 0 ? body.scopes : [scope]);
    const created = accessRequestManager.createRequest({
      from_node_id: config.nodeId,
      from_node_name: config.nodeName || config.nodeId,
      from_tailscale_ip: reqTailscaleIp || '',
      to_node_id: resolved.node.nodeId,
      to_node_name: resolved.node.nodeName || resolved.node.nodeId,
      scope,
      scopes: reqScopes,
      remember_grant: rememberGrant
    });
    if (!created.ok) { sendJson(res, created.statusCode || 429, created); return true; }
    try {
      await peerFetch(resolved, '/api/peer/access-requests/incoming', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(created.request),
        timeoutMs: 8000
      });
    } catch (err) {
      sendJson(res, 502, { ok: false, error: `Không gửi được popup tới máy đích: ${err.message}` });
      return true;
    }
    sendJson(res, 200, { ok: true, request: created.request, message: `Đã gửi yêu cầu quyền ${scope} (hết hạn sau 60s).` });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vm/auth/unlock-pin') {
    const body = await readJsonBody(req);
    const targetNodeId = String(body.nodeId || body.targetNodeId || '').trim();
    const scope = VM_AUTH_SCOPES.includes(String(body.scope || '')) ? String(body.scope) : 'vm:control';
    const scopes = Array.isArray(body.scopes) && body.scopes.length > 0 ? body.scopes : [scope];
    const resolved = findLinkedTarget(targetNodeId, null);
    if (!resolved) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy đích.' }); return true; }
    if (resolved.isSelf) { sendJson(res, 200, { ok: true, granted: true, targetNodeId: config.nodeId }); return true; }
    if (!resolved.node?.online) { sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' }); return true; }
    const remoteRes = await peerFetch(resolved, '/api/control-acl/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pin: body.pin || '',
        scopes,
        remember: body.remember !== false,
        ttlMs: Number(body.ttlMs) > 0 ? Number(body.ttlMs) : undefined
      })
    });
    const data = await remoteRes.json().catch(() => ({ ok: false, error: 'Phản hồi không hợp lệ từ máy đích.' }));
    if (remoteRes.ok) {
      accessRequestManager.resolvePendingByPin({
        from_node_id: config.nodeId,
        to_node_id: resolved.node.nodeId
      });
      await discovery.pollTrustedPeers().catch(() => {});
    }
    sendJson(res, remoteRes.status, data);
    return true;
  }

  return false;
}
