/**
 * Modular routes for `/api/peer-ai/nas/*` and `/api/peer-ai/model-lab/*` (`phase: 'peer-control'`).
 */
import fs from 'node:fs';
import path from 'node:path';

export async function handlePeerAiModelLabRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'peer-control') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/peer-ai/nas/') && !pathname.startsWith('/api/peer-ai/model-lab/')) return false;

  const {
    url, auth = {}, config = {}, saveConfig, sendJson: rawSendJson, readJsonBody, rootDir,
    cloudHub, nasMeshRegistry, nasHost, getPeerSyncSecret, getLocalProfile,
    DEFAULT_BASALT_URL, DEFAULT_MAGNITUDE_URL, runLocalBenchmark,
    classifyModelLoadFailure, deleteOllamaModel, getOllamaDetails,
    invalidateSystemProfileCache, desktopTunnelClient,
    inspectLocalOllamaModelBlobs, resolveLocalBlobPath,
    checkOllamaBlobExists, pushStreamToOllamaBlob, createOllamaModelFromBlobs
  } = ctx;
  const sendJson = (...args) => { rawSendJson(...args); return true; };

  if (req.method === 'POST' && pathname === '/api/peer-ai/nas/sync') {
    const body = await readJsonBody(req);
    const peerRec = config.trustedPeers?.[auth.peerNodeId];
    if (auth.peerNodeId && !peerRec) {
      sendJson(res, 404, { ok: false, error: 'peer_not_found' });
      return true;
    }
    const fromNodeId = auth.peerNodeId || body.fromNodeId || '';
    const applied = cloudHub.applySwarmNasSyncPayload(body, {
      peerToken: getPeerSyncSecret(peerRec), fromNodeId, fromNodeName: peerRec?.nodeName || body.fromNodeName || ''
    });
    if (fromNodeId && Array.isArray(body.nasVolumes)) {
      try {
        nasMeshRegistry.ingestPeerVolumes(fromNodeId, body.nasVolumes, {
          online: true, meshIp: peerRec?.tailscaleIp || '', lanIp: peerRec?.lanIp || '',
          httpPort: peerRec?.httpPort || 48788, nodeName: peerRec?.nodeName || body.fromNodeName || fromNodeId,
          lastSeenMs: Date.now()
        });
      } catch {}
    }
    const localProf = await getLocalProfile().catch(() => null);
    const localModels = (localProf?.ollama?.models || []).map((m) => m?.name).filter(Boolean);
    for (const drv of applied.drives || []) {
      if (drv.autoProvisionSpaces === false) continue;
      for (const mod of localModels) {
        try {
          cloudHub.ensureLocalAiSpace({ driveId: drv.id, nodeId: config.nodeId, nodeName: config.nodeName, engine: 'local-ai', model: mod, createFoldersOnNas: false });
        } catch {}
      }
    }
    sendJson(res, 200, { ok: true, appliedCount: applied.appliedCount, prunedCount: applied.prunedCount || 0 });
    return true;
  }

  if (pathname.startsWith('/api/peer-ai/nas/fs/') && ['GET', 'HEAD', 'PUT', 'POST', 'DELETE'].includes(req.method)) {
    const rest = pathname.slice('/api/peer-ai/nas/fs/'.length);
    const slashIdx = rest.indexOf('/');
    let volumeId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const subPath = slashIdx >= 0 ? rest.slice(slashIdx + 1) : '';
    try { volumeId = decodeURIComponent(volumeId); } catch {}
    await nasHost.handleUnifiedFsRequest(req, res, { volumeId, subPath, method: req.method, query: url.searchParams });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/benchmark-local') {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid_payload' });
      return true;
    }
    if (body.model != null && typeof body.model !== 'string') {
      sendJson(res, 400, { ok: false, error: 'invalid_model' });
      return true;
    }
    const localProf = await getLocalProfile();
    try {
      const record = await runLocalBenchmark({
        ollamaUrl: config.ollamaUrl,
        strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
        basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
        magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
        runtime: body.runtime || 'ollama', model: body.model,
        profile: body.profile || 'quick', numCtx: Number(body.numCtx) || 0,
        nodeId: config.nodeId, nodeName: config.nodeName,
        gpuName: localProf?.gpu?.name || '', gpuCount: Number(localProf?.gpu?.count) || 1,
        gpus: Array.isArray(localProf?.gpu?.gpus) ? localProf.gpu.gpus : [],
        gpuVramGb: localProf?.gpu?.vramGb || 0, ramTotalGb: localProf?.ram?.totalGb || 0
      });
      sendJson(res, 200, record);
    } catch (err) {
      const diag = classifyModelLoadFailure(err?.message || '', body.model || '');
      const code = err?.code || diag.code || 'BENCHMARK_FAILED';
      const fatal = Boolean(diag.fatal || err?.fatal);
      const corruptModel = Boolean(diag.corruptModel || err?.corruptModel);
      sendJson(res, fatal ? 422 : 500, {
        ok: false, error: err?.message || 'Benchmark thất bại',
        code, fatal, corruptModel, model: body.model || '',
        runtime: body.runtime || 'ollama', hint: err?.hint || diag.hint || ''
      });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/delete-model') {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid_payload' });
      return true;
    }
    if (body.model != null && typeof body.model !== 'string') {
      sendJson(res, 400, { ok: false, error: 'invalid_model' });
      return true;
    }
    const out = await deleteOllamaModel(config.ollamaUrl, body.model);
    const norm = (s) => { const c = String(s || '').trim().toLowerCase(); return c ? (c.includes(':') ? c : `${c}:latest`) : ''; };
    const delNorm = norm(body.model);
    if (norm(config.activeModel) === delNorm || norm(config.defaultModel) === delNorm) {
      const afterDetails = await getOllamaDetails(config.ollamaUrl).catch(() => ({ models: [] }));
      const fallback = afterDetails.models?.[0]?.name || '';
      if (norm(config.activeModel) === delNorm) config.activeModel = fallback;
      if (norm(config.defaultModel) === delNorm) config.defaultModel = fallback;
      saveConfig(config);
    }
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, 200, out);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/peer-ai/model-lab/inspect-model') {
    const modelName = url.searchParams.get('model') || '';
    if (!modelName.trim()) { sendJson(res, 400, { ok: false, error: 'Thiếu tham số model cần kiểm tra blobs.' }); return true; }
    const extraDirs = [path.resolve(rootDir, '..', 'OllamaModels')];
    if (process.env.OLLAMA_MODELS) extraDirs.unshift(process.env.OLLAMA_MODELS);
    let info;
    try {
      info = await inspectLocalOllamaModelBlobs(config.ollamaUrl, modelName, extraDirs);
    } catch (err) {
      const status = /không tìm thấy|not found/i.test(err?.message || '') ? 404 : 400;
      sendJson(res, status, { ok: false, error: err?.message || 'Không kiểm tra được model trên máy này.' });
      return true;
    }
    const safeBlobs = (info.blobs || []).map(({ digest, fileName, mediaType, size }) => ({ digest, fileName, mediaType, size }));
    sendJson(res, 200, {
      ok: true, model: info.model, blobs: safeBlobs, totalBytes: info.totalBytes,
      template: info.template, system: info.system, parameters: info.parameters,
      license: info.license, details: info.details, capabilities: info.capabilities
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/peer-ai/model-lab/export-blob') {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    const digest = String(url.searchParams.get('digest') || '').trim().toLowerCase();
    if (!digest) return sendJson(res, 400, { ok: false, error: 'Thiếu tham số digest blob.' });
    const extraDirs = [path.resolve(rootDir, '..', 'OllamaModels')];
    if (process.env.OLLAMA_MODELS) extraDirs.unshift(process.env.OLLAMA_MODELS);
    const blobPath = resolveLocalBlobPath(digest, extraDirs);
    if (!blobPath || !fs.existsSync(blobPath)) {
      sendJson(res, 404, { ok: false, error: `Không tìm thấy blob ${digest}` });
      return true;
    }
    const stat = fs.statSync(blobPath);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(stat.size), 'Cache-Control': 'no-store' });
    const stream = fs.createReadStream(blobPath, { highWaterMark: 256 * 1024 });
    res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
    stream.on('error', () => { if (!res.writableEnded) res.end(); });
    stream.pipe(res);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/blob-exists') {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid_payload' });
      return true;
    }
    if (body.digest != null && typeof body.digest !== 'string') {
      sendJson(res, 400, { ok: false, error: 'invalid_digest' });
      return true;
    }
    sendJson(res, 200, { ok: true, digest: body.digest, exists: await checkOllamaBlobExists(config.ollamaUrl, body.digest) });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/receive-blob') {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    const digest = String(url.searchParams.get('digest') || '').trim().toLowerCase();
    const contentLength = Number(req.headers['content-length']) || 0;
    sendJson(res, 200, await pushStreamToOllamaBlob(config.ollamaUrl, digest, req, contentLength));
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/finalize-model') {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid_payload' });
      return true;
    }
    if (body.model != null && typeof body.model !== 'string') {
      sendJson(res, 400, { ok: false, error: 'invalid_model' });
      return true;
    }
    sendJson(res, 200, await createOllamaModelFromBlobs(config.ollamaUrl, {
      model: body.model, files: body.files || {}, template: body.template || '',
      system: body.system || '', parameters: body.parameters || {}, license: body.license || ''
    }));
    return true;
  }

  return false;
}
