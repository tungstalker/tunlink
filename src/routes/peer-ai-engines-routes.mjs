/**
 * Modular routes for `/api/peer-ai/{start-*,stop-*,set-local-engine,local-ai-config}` (`phase: 'peer-control'`).
 */
function buildRuntimeSwitchOpts(ctx, engine, gpuCount, sudoPassword = '') {
  const { config = {}, DEFAULT_BASALT_URL, DEFAULT_MAGNITUDE_URL, DEFAULT_UNSLOTH_URL, DEFAULT_GPT4ALL_URL } = ctx;
  return {
    engine,
    ollamaUrl: config.ollamaUrl,
    strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
    basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
    magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
    unslothUrl: config.unslothUrl || DEFAULT_UNSLOTH_URL,
    gpt4allUrl: config.gpt4allUrl || DEFAULT_GPT4ALL_URL,
    strataConfig: config.localAiConfig?.strata || null,
    ollamaConfig: config.localAiConfig?.ollama || null,
    basaltConfig: config.localAiConfig?.basalt || null,
    magnitudeConfig: config.localAiConfig?.magnitude || null,
    unslothConfig: config.localAiConfig?.unsloth || null,
    gpt4allConfig: config.localAiConfig?.gpt4all || null,
    gpuCount,
    sudoPassword
  };
}

async function stopEngineAndFallback(ctx, engine, stopPromise) {
  const { config = {}, saveConfig, getOllamaDetails, invalidateSystemProfileCache, desktopTunnelClient } = ctx;
  const out = await stopPromise;
  if (config.preferredLocalEngine === engine) {
    const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
    config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
    saveConfig(config);
  }
  invalidateSystemProfileCache();
  desktopTunnelClient.pushProfilesNow().catch(() => {});
  return { status: out.ok ? 200 : 400, payload: { ...out, preferredLocalEngine: config.preferredLocalEngine } };
}

const START_LABELS = {
  ollama: 'Đã bật Ollama (:11434)!',
  strata: 'Đã bật Strata AI (:11435)!',
  basalt: 'Đã bật Basalt AI (:11436)!',
  magnitude: 'Đã bật Magnitude AI (:10100)!',
  unsloth: 'Đã bật Unsloth Studio!',
  gpt4all: 'Đã bật GPT4All!'
};
const START_ERRORS = {
  ollama: 'Không khởi động được Ollama (:11434).',
  strata: 'Không khởi động được Strata AI.',
  basalt: 'Không khởi động được Basalt AI.',
  magnitude: 'Không khởi động được Magnitude AI.',
  unsloth: 'Không khởi động được Unsloth Studio.',
  gpt4all: 'Không khởi động được GPT4All.'
};

export async function handlePeerAiEnginesRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'peer-control') return false;
  const pathname = ctx.pathname ?? '';
  if (req.method !== 'POST' || !pathname.startsWith('/api/peer-ai/')) return false;

  const {
    config = {}, saveConfig, sendJson, readJsonBody, detectGpu, switchLocalAiRuntime,
    maybeSaveValidSudoPassword, invalidateSystemProfileCache = () => {},
    desktopTunnelClient = { pushProfilesNow: async () => {} },
    touchStrataActivity = () => {}, syncLocalStrataInPool = async () => {},
    stopLocalStrata, stopLocalBasalt, stopLocalGpt4All, stopLocalUnsloth, stopLocalMagnitude, hostSensor,
    sanitizeLocalAiConfig, applyOllamaRuntimeEnvToSystem, switchOllamaModel,
    getStrataDetails, updateLinuxStrataServiceUnit, getBasaltDetails, updateLinuxBasaltServiceUnit,
    getMagnitudeDetails, updateLinuxMagnitudeServiceUnit, getStrataIdleAutoStopMin,
    getEffectiveOllamaRuntimeSettings, DEFAULT_BASALT_URL, DEFAULT_MAGNITUDE_URL,
    DEFAULT_UNSLOTH_URL, DEFAULT_GPT4ALL_URL
  } = ctx;

  const startMatch = pathname.match(/^\/api\/peer-ai\/start-(ollama|strata|basalt|magnitude|unsloth|gpt4all)$/);
  if (startMatch) {
    const engine = startMatch[1];
    const body = await readJsonBody(req).catch(() => ({}));
    if (engine === 'strata') touchStrataActivity();
    const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
    const rt = await switchLocalAiRuntime(buildRuntimeSwitchOpts(ctx, engine, gpuCount, String(body.sudoPassword || '')))
      .catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
    let out;
    if (rt?.ok) {
      config.preferredLocalEngine = engine;
      saveConfig(config);
      maybeSaveValidSudoPassword(body);
      out = {
        ok: true,
        ...(engine !== 'ollama' ? { starting: Boolean(rt[engine]?.starting && !rt[engine]?.available) } : {}),
        message: rt.actions?.join(' • ') || START_LABELS[engine],
        ollama: rt.ollama, strata: rt.strata, basalt: rt.basalt, magnitude: rt.magnitude,
        ...(rt.unsloth !== undefined ? { unsloth: rt.unsloth } : {}),
        ...(rt.gpt4all !== undefined ? { gpt4all: rt.gpt4all } : {})
      };
    } else {
      out = {
        ok: false,
        ...(engine !== 'ollama' ? { needsSudoPassword: Boolean(rt?.needsSudoPassword) } : {}),
        error: rt?.error || START_ERRORS[engine]
      };
    }
    invalidateSystemProfileCache();
    if (engine === 'strata' && out.strata?.available) await syncLocalStrataInPool(out.strata);
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
    return true;
  }

  if (pathname === '/api/peer-ai/stop-strata') {
    const p = stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', { disableAutostart: true })
      .then(async (r) => { await syncLocalStrataInPool(null, { enabled: false }).catch(() => {}); return r; });
    const done = await stopEngineAndFallback(ctx, 'strata', p);
    sendJson(res, done.status, done.payload);
    return true;
  }
  if (pathname === '/api/peer-ai/stop-basalt') {
    const done = await stopEngineAndFallback(ctx, 'basalt', stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, { disableAutostart: true }));
    sendJson(res, done.status, done.payload);
    return true;
  }
  if (pathname === '/api/peer-ai/stop-gpt4all') {
    const done = await stopEngineAndFallback(ctx, 'gpt4all', stopLocalGpt4All(config.gpt4allUrl || DEFAULT_GPT4ALL_URL, { gpt4allConfig: config.localAiConfig?.gpt4all || null }));
    sendJson(res, done.status, done.payload);
    return true;
  }
  if (pathname === '/api/peer-ai/stop-unsloth') {
    const done = await stopEngineAndFallback(ctx, 'unsloth', stopLocalUnsloth(config.unslothUrl || DEFAULT_UNSLOTH_URL, { unslothConfig: config.localAiConfig?.unsloth || null }));
    sendJson(res, done.status, done.payload);
    return true;
  }
  if (pathname === '/api/peer-ai/stop-magnitude') {
    const done = await stopEngineAndFallback(ctx, 'magnitude', stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, { disableAutostart: true }));
    sendJson(res, done.status, done.payload);
    return true;
  }

  if (pathname === '/api/peer-ai/set-local-engine') {
    const body = await readJsonBody(req).catch(() => ({}));
    const engine = String(body.engine || 'auto').trim().toLowerCase();
    if (engine === 'strata') touchStrataActivity();
    if (!['auto', 'ollama', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all', 'none'].includes(engine)) {
      sendJson(res, 400, { error: 'Động cơ không hợp lệ.' });
      return true;
    }
    let rt = null;
    if (body.manageRuntime !== false) {
      try {
        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        rt = await switchLocalAiRuntime(buildRuntimeSwitchOpts(ctx, engine, gpuCount, String(body.sudoPassword || '')));
        maybeSaveValidSudoPassword(body);
        if (rt?.strata?.available && !['ollama', 'basalt', 'magnitude', 'none'].includes(engine)) {
          await syncLocalStrataInPool(rt.strata, { enabled: true });
        } else if (['ollama', 'basalt', 'magnitude', 'none'].includes(engine)) {
          await syncLocalStrataInPool(null, { enabled: false });
        }
      } catch (rtErr) {
        if (rtErr?.needsSudoPassword) sendJson(res, 200, { ok: false, needsSudoPassword: true, error: rtErr.message });
        else sendJson(res, 400, { ok: false, error: rtErr.message });
        return true;
      }
    }
    config.preferredLocalEngine = engine;
    saveConfig(config);
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    sendJson(res, 200, {
      ok: true, preferredLocalEngine: config.preferredLocalEngine, runtimeActions: rt?.actions || [],
      ...(rt?.ollama ? { ollama: rt.ollama } : {}), ...(rt?.strata ? { strata: rt.strata } : {}),
      ...(rt?.basalt ? { basalt: rt.basalt } : {}), ...(rt?.magnitude ? { magnitude: rt.magnitude } : {})
    });
    return true;
  }

  if (pathname === '/api/peer-ai/local-ai-config') {
    const body = await readJsonBody(req).catch(() => ({}));
    try {
      if (body.ollamaNumCtx !== undefined) {
        const rawCtx = Number(body.ollamaNumCtx);
        if (!Number.isFinite(rawCtx) || rawCtx < 0 || rawCtx > 1048576 || (rawCtx > 0 && rawCtx < 1024)) {
          sendJson(res, 400, { error: 'Giá trị num_ctx phải là 0 (Auto) hoặc từ 1024 đến 1048576 (1M).' });
          return true;
        }
        config.ollamaNumCtx = Math.round(rawCtx);
        try { hostSensor.updateConfig({ configuredNumCtx: config.ollamaNumCtx }); } catch {}
      }
      if (body.chatContextMessages !== undefined) {
        const rawTurns = Number(body.chatContextMessages);
        if (!Number.isFinite(rawTurns) || rawTurns < 2 || rawTurns > 120) {
          sendJson(res, 400, { error: 'Số tin nhắn nhớ ngữ cảnh phải từ 2 đến 120.' });
          return true;
        }
        config.chatContextMessages = Math.round(rawTurns);
      }
      if (body.autoModelSwitch !== undefined) config.autoModelSwitch = Boolean(body.autoModelSwitch);
      if (body.strataIdleAutoStopMin !== undefined) {
        config.strataIdleAutoStopMin = Math.max(0, Math.min(240, Math.round(Number(body.strataIdleAutoStopMin) || 0)));
        touchStrataActivity();
      }
      if (body.ollama || body.strata || body.basalt || body.magnitude || body.unsloth || body.gpt4all) {
        config.localAiConfig = sanitizeLocalAiConfig({
          ollama: body.ollama ?? config.localAiConfig?.ollama,
          strata: body.strata ?? config.localAiConfig?.strata,
          basalt: body.basalt ?? config.localAiConfig?.basalt,
          magnitude: body.magnitude ?? config.localAiConfig?.magnitude,
          unsloth: body.unsloth ?? config.localAiConfig?.unsloth,
          gpt4all: body.gpt4all ?? config.localAiConfig?.gpt4all
        }, config.localAiConfig);
        config.strataUrl = `http://127.0.0.1:${config.localAiConfig?.strata?.port || 11435}`;
        config.basaltUrl = `http://127.0.0.1:${config.localAiConfig?.basalt?.port || 11436}`;
        config.magnitudeUrl = `http://127.0.0.1:${config.localAiConfig?.magnitude?.port || 10100}`;
        const unCfg = config.localAiConfig?.unsloth || {};
        config.unslothUrl = unCfg.endpointUrl || `http://127.0.0.1:${unCfg.port || 8888}`;
        const g4Cfg = config.localAiConfig?.gpt4all || {};
        config.gpt4allUrl = g4Cfg.endpointUrl || `http://127.0.0.1:${g4Cfg.port || 4891}`;
      }
      saveConfig(config);

      const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
      let systemEnvResult = null;
      let reloadResult = null;
      const results = { strata: null, basalt: null, magnitude: null, unsloth: null, gpt4all: null };

      if (body.section === 'ollama' || body.ollama) {
        if (body.applySystemEnv) {
          systemEnvResult = await applyOllamaRuntimeEnvToSystem({ ollamaConfig: config.localAiConfig?.ollama || {}, restartService: Boolean(body.restartOllama) }).catch((e) => ({ ok: false, error: e.message }));
        }
        if (body.reloadModel && config.activeModel) {
          reloadResult = await switchOllamaModel(config.ollamaUrl, { model: config.activeModel, preload: true, unloadOthers: false, numCtx: Number(config.ollamaNumCtx) || 0, keepAlive: config.localAiConfig?.ollama?.keepAlive || '' }).catch((e) => ({ ok: false, error: e.message }));
        }
      }

      const restartPlans = [
        ['strata', body.restartStrata, () => getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435'), (st) => process.platform === 'linux' && st?.installed && updateLinuxStrataServiceUnit({ port: config.localAiConfig?.strata?.port || 11435, access: config.localAiConfig?.strata?.access || 'lan', gpuIds: config.localAiConfig?.strata?.gpuIds || '', gpuCount, extraArgs: config.localAiConfig?.strata?.extraArgs || '' }), () => stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', { disableAutostart: config.preferredLocalEngine !== 'strata' })],
        ['basalt', body.restartBasalt, () => getBasaltDetails(config.basaltUrl || DEFAULT_BASALT_URL), (ba) => process.platform === 'linux' && ba?.installed && updateLinuxBasaltServiceUnit({ port: config.localAiConfig?.basalt?.port || 11436, access: config.localAiConfig?.basalt?.access || 'lan', gpuIds: config.localAiConfig?.basalt?.gpuIds || '', kvCache: config.localAiConfig?.basalt?.kvCache || 'bf16', extraArgs: config.localAiConfig?.basalt?.extraArgs || '' }), () => stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, { disableAutostart: config.preferredLocalEngine !== 'basalt' })],
        ['magnitude', body.restartMagnitude, () => getMagnitudeDetails(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL), (mg) => process.platform === 'linux' && mg?.installed && updateLinuxMagnitudeServiceUnit({ port: config.localAiConfig?.magnitude?.port || 10100, extraArgs: config.localAiConfig?.magnitude?.extraArgs || '' }), () => stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, { disableAutostart: config.preferredLocalEngine !== 'magnitude' })],
        ['unsloth', body.restartUnsloth, null, null, () => stopLocalUnsloth(config.unslothUrl || DEFAULT_UNSLOTH_URL, { unslothConfig: config.localAiConfig?.unsloth || null })],
        ['gpt4all', body.restartGpt4All, null, null, () => stopLocalGpt4All(config.gpt4allUrl || DEFAULT_GPT4ALL_URL, { gpt4allConfig: config.localAiConfig?.gpt4all || null })]
      ];
      for (const [eng, shouldRestart, getDet, updUnit, stopFn] of restartPlans) {
        if (body.section !== eng && !body[eng]) continue;
        if (getDet && updUnit) {
          const det = await getDet().catch(() => ({ installed: false }));
          await Promise.resolve(updUnit(det)).catch(() => {});
        }
        if (shouldRestart) {
          await stopFn().catch(() => {});
          const rt = await switchLocalAiRuntime(buildRuntimeSwitchOpts(ctx, eng, gpuCount)).catch((e) => ({ ok: false, error: e.message }));
          if (rt?.ok) {
            config.preferredLocalEngine = eng;
            saveConfig(config);
            if (eng === 'strata' && rt.strata?.available) await syncLocalStrataInPool(rt.strata);
          }
          results[eng] = rt;
        }
      }

      invalidateSystemProfileCache();
      desktopTunnelClient.pushProfilesNow().catch(() => {});
      sendJson(res, 200, {
        ok: true,
        preferredLocalEngine: config.preferredLocalEngine,
        strataIdleAutoStopMin: getStrataIdleAutoStopMin(),
        localAiConfig: {
          ollama: getEffectiveOllamaRuntimeSettings(config),
          strata: { ...(config.localAiConfig?.strata || {}), idleAutoStopMin: Number(config.strataIdleAutoStopMin || 0) },
          basalt: { ...(config.localAiConfig?.basalt || {}) },
          magnitude: { ...(config.localAiConfig?.magnitude || {}) },
          unsloth: { ...(config.localAiConfig?.unsloth || {}) },
          gpt4all: { ...(config.localAiConfig?.gpt4all || {}) }
        },
        systemEnvResult, reloadResult,
        strataResult: results.strata, basaltResult: results.basalt,
        magnitudeResult: results.magnitude, unslothResult: results.unsloth, gpt4allResult: results.gpt4all
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  return false;
}
