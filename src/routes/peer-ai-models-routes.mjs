import { callOpenAiEngineChat } from '../routing/index.mjs';

/**
 * Modular routes for `/api/peer-ai/{ext-api/lookup-key-hash,switch-model,unload-model,emergency-stop,pull-*,engine-chat,toggle-engine,set-role,set-strata-idle,install-gpt4all,auto-provision}` (`phase: 'peer-control'`).
 */
export async function handlePeerAiModelsRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'peer-control') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/peer-ai/')) return false;

  const {
    url, config = {}, saveConfig, sendJson, readJsonBody,
    externalApi, switchOllamaModel, unloadOllamaModel, invalidateSystemProfileCache,
    activityMatrix, matrix, desktopTunnelClient, runLocalEmergencyStopAndClean,
    getLocalProfile, startPullOllamaModelVerified, getPullProgressByModel,
    getPullProgress, cancelPullOllamaModel,
    DEFAULT_MAGNITUDE_URL, DEFAULT_UNSLOTH_URL, DEFAULT_GPT4ALL_URL, DEFAULT_BASALT_URL,
    getStrataLocalApiKey, LOCAL_ENGINE_IDS, applyLocalEngineToggle,
    maybeSaveValidSudoPassword, normalizeLocalEngineToggles, touchStrataActivity,
    swarmAutoProvisioner, provisionGpt4AllConfig, installLocalGpt4All, macEngineManager
  } = ctx;

  if (req.method === 'POST' && pathname === '/api/peer-ai/ext-api/lookup-key-hash') {
    const body = await readJsonBody(req).catch(() => ({}));
    const keyHash = String(body?.keyHash || '').trim().toLowerCase();
    const foundKey = keyHash ? externalApi.findKeyByHash(keyHash) : null;
    sendJson(res, 200, {
      ok: true, found: Boolean(foundKey),
      ownerNodeId: config.nodeId, ownerNodeName: config.nodeName,
      key: foundKey ? externalApi.sanitizeKeyForUi(foundKey) : null
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/switch-model') {
    const body = await readJsonBody(req);
    const out = await switchOllamaModel(config.ollamaUrl, {
      model: body.model, preload: body.preload !== false, unloadOthers: body.unloadOthers !== false,
      numCtx: Number(body.numCtx ?? config.ollamaNumCtx) || 0,
      keepAlive: body.keepAlive ?? config.localAiConfig?.ollama?.keepAlive ?? ''
    });
    config.activeModel = body.model;
    if (body.persistDefault !== false) config.defaultModel = body.model;
    saveConfig(config);
    invalidateSystemProfileCache();
    activityMatrix.clearNodeRecentActivity(config.nodeId);
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, 200, out);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/unload-model') {
    const body = await readJsonBody(req).catch(() => ({}));
    if (!body.model) { sendJson(res, 400, { ok: false, error: 'Missing model' }); return true; }
    const out = await unloadOllamaModel(config.ollamaUrl, body.model);
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, 200, out);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/emergency-stop') {
    sendJson(res, 200, await runLocalEmergencyStopAndClean());
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/pull-model') {
    const body = await readJsonBody(req);
    const localProf = await getLocalProfile().catch(() => null);
    const out = await startPullOllamaModelVerified(config.ollamaUrl, body.model, {
      ollamaConfig: config.localAiConfig?.ollama || null,
      vramGb: Number(localProf?.gpu?.vramGb || 0),
      force: Boolean(body.force)
    });
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/peer-ai/pull-status') {
    const reqModel = String(url.searchParams.get('model') || '').trim();
    sendJson(res, 200, { ok: true, progress: reqModel ? getPullProgressByModel(reqModel) : null, all: getPullProgress() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/pull-cancel') {
    const body = await readJsonBody(req).catch(() => ({}));
    sendJson(res, 200, cancelPullOllamaModel(body?.model || ''));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/engine-chat') {
    const body = await readJsonBody(req, 32 * 1024 * 1024).catch(() => ({}));
    const engine = String(body.engine || '').trim().toLowerCase();
    const model = String(body.model || 'auto').trim() || 'auto';
    const messages = Array.isArray(body.messages) && body.messages.length > 0
      ? body.messages
      : [{ role: 'user', content: String(body.prompt || '') }];
    let base = '';
    if (engine === 'magnitude') base = `${String(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).replace(/\/+$/, '')}/inference/v1`;
    else if (engine === 'unsloth') base = `${String(config.localAiConfig?.unsloth?.endpointUrl || config.unslothUrl || DEFAULT_UNSLOTH_URL).replace(/\/+$/, '')}/v1`;
    else if (engine === 'gpt4all') base = `${String(config.localAiConfig?.gpt4all?.endpointUrl || config.gpt4allUrl || DEFAULT_GPT4ALL_URL).replace(/\/+$/, '')}/v1`;
    else if (engine === 'basalt') base = `${String(config.basaltUrl || DEFAULT_BASALT_URL).replace(/\/+$/, '')}/v1`;
    else if (engine === 'strata') base = `${String(config.strataUrl || 'http://127.0.0.1:11435').replace(/\/+$/, '')}/v1`;
    else if (engine === 'splash' || engine === 'omlx' || engine === 'lmstudio') {
      const defPort = engine === 'lmstudio' ? 1234 : 8000;
      const engPort = macEngineManager?.getEnginePort?.(engine) || defPort;
      base = `http://127.0.0.1:${engPort}/v1`;
    }
    else { sendJson(res, 400, { ok: false, error: 'Động cơ không hợp lệ (strata, basalt, magnitude, unsloth, gpt4all, splash, omlx hoặc lmstudio).' }); return true; }
    const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (engine === 'strata') {
      const key = await getStrataLocalApiKey().catch(() => '');
      if (key) headers.Authorization = `Bearer ${key}`;
    }
    const engineTimeoutMs = Math.max(10000, Number(config.localAiConfig?.timeoutMs) || (engine === 'magnitude' ? 600000 : 300000));
    const originNodeId = String(req.headers['x-tunlink-node'] || req.headers['x-tunlink-origin-node'] || '').trim() || '__external_client__';
    const originNodeName = config.trustedPeers?.[originNodeId]?.nodeName || (originNodeId === '__external_client__' ? 'Swarm Gateway' : originNodeId);
    const flowId = matrix.beginFlow({
      fromNodeId: originNodeId, fromNodeName: originNodeName,
      toNodeId: config.nodeId, toNodeName: config.nodeName,
      actionType: 'local-llm', actionLabel: `Chạy ${engine} AI`, engine, model, detail: `${messages.length} msgs`
    });
    try {
      if (engine === 'splash' || engine === 'omlx' || engine === 'lmstudio') {
        const apiKey = (engine === 'splash' || engine === 'omlx') ? (macEngineManager?.getInternalApiKey?.() || '') : '';
        const cachedStatus = macEngineManager?.getCachedStatus?.();
        const availableModels = Array.isArray(cachedStatus?.engines?.[engine]?.active_models)
          ? cachedStatus.engines[engine].active_models
          : [];
        const out = await callOpenAiEngineChat({
          baseUrl: base,
          apiKey,
          model,
          availableModels,
          messages,
          temperature: body.temperature,
          top_p: body.top_p,
          max_tokens: body.max_tokens,
          reasoning_effort: body.reasoning_effort,
          think: body.think,
          timeoutMs: engineTimeoutMs
        });
        matrix.endFlow(flowId, { status: 'done', model: out.model || model });
        sendJson(res, 200, { ok: true, engine, model: out.model || model, reply: out.reply, finishReason: out.finishReason });
        return true;
      }
      const upstream = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ model, temperature: 0.2, messages }), signal: AbortSignal.timeout(engineTimeoutMs) });
      const rawText = await upstream.text();
      if (!upstream.ok) {
        matrix.endFlow(flowId, { status: 'error', detail: `HTTP ${upstream.status}` });
        sendJson(res, upstream.status, { ok: false, error: `HTTP ${upstream.status}: ${rawText.slice(0, 220)}` });
        return true;
      }
      let data = {};
      try { data = JSON.parse(rawText); } catch {}
      const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
      matrix.endFlow(flowId, { status: 'done', model: data.model || model });
      sendJson(res, 200, { ok: true, engine, model: data.model || model, reply });
    } catch (err) {
      matrix.endFlow(flowId, { status: 'error', detail: err.message });
      const timedOut = err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)));
      if (timedOut) {
        sendJson(res, 504, { ok: false, engine, model, timeoutMs: engineTimeoutMs, error: `${engine} chưa trả lời trong ${Math.round(engineTimeoutMs / 1000)}s (model có thể đang nạp lần đầu).` });
      } else {
        sendJson(res, 502, { ok: false, error: err.message });
      }
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/toggle-engine') {
    const body = await readJsonBody(req).catch(() => ({}));
    const engine = String(body.engine || '').trim().toLowerCase();
    const enabled = body.enabled !== false && body.enabled !== 0 && body.enabled !== 'false' && body.enabled !== '0';
    if (!LOCAL_ENGINE_IDS.includes(engine)) {
      sendJson(res, 400, { ok: false, error: 'Động cơ không hợp lệ (chọn ollama, strata, basalt hoặc magnitude).' });
      return true;
    }
    try {
      const out = await applyLocalEngineToggle({ engine, enabled, sudoPassword: String(body.sudoPassword || '') });
      maybeSaveValidSudoPassword(body);
      sendJson(res, 200, out);
    } catch (err) {
      if (err?.needsSudoPassword) {
        sendJson(res, 200, { ok: false, needsSudoPassword: true, error: err.message, localEngines: normalizeLocalEngineToggles(config.localEngines) });
      } else {
        sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/set-role') {
    const body = await readJsonBody(req);
    config.aiRole = String(body.aiRole || 'auto').trim();
    saveConfig(config);
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, 200, { ok: true, aiRole: config.aiRole });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/set-strata-idle') {
    const body = await readJsonBody(req).catch(() => ({}));
    const idleMinutes = Math.max(0, Math.min(240, Math.round(Number(body.idleMinutes) || 0)));
    config.strataIdleAutoStopMin = idleMinutes;
    saveConfig(config);
    touchStrataActivity();
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, 200, { ok: true, strataIdleAutoStopMin: idleMinutes });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/install-gpt4all') {
    const body = await readJsonBody(req).catch(() => ({}));
    const g4Settings = swarmAutoProvisioner.getConfig()?.targets?.gpt4all;
    const confRes = provisionGpt4AllConfig({ settings: g4Settings, config, saveConfig, respectUserEdits: body.forceOverwrite !== true, forceOverwrite: Boolean(body.forceOverwrite) });
    const instRes = await installLocalGpt4All(config.gpt4allUrl || DEFAULT_GPT4ALL_URL, { gpt4allConfig: config.localAiConfig?.gpt4all || null }).catch((err) => ({ ok: false, error: err.message }));
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, instRes.ok ? 200 : 400, { ...instRes, configResult: confRes });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/auto-provision') {
    const body = await readJsonBody(req).catch(() => ({}));
    if (body.settings && typeof body.settings === 'object') swarmAutoProvisioner.updateConfig(body.settings);
    const out = await swarmAutoProvisioner.runProvision({
      targets: Array.isArray(body.targets) ? body.targets : null,
      trigger: String(body.trigger || 'peer_push'),
      accountEmail: String(body.accountEmail || ''),
      installMissing: body.installMissing !== undefined ? Boolean(body.installMissing) : null,
      forceOverwrite: Boolean(body.forceOverwrite),
      pushToPeers: false
    });
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }

  return false;
}
