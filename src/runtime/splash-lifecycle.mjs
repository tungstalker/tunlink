/**
 * Splash / oMLX / Ollama Auto-Start, Attach, Remote Assign-Model & Managed-Only Shutdown Lifecycle Manager.
 * Zero npm runtime dependencies; never uses shell:true and never persists or returns API keys.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { discoverMacosEngines, resolveEnginePort } from './macos-engine-discovery.mjs';
import {
  SAFE_MODEL_ID_RE,
  ALLOWED_MANAGED_ENGINES,
  readJsonSafe,
  writeJsonSafe,
  sleepMs,
  sanitizeModelId,
  sanitizeCachedEngine,
  buildEngineSpawnArgs,
  probeEngineReady,
  stopManagedChildEntry,
  getSavedPortOverrides
} from './splash-proc-helpers.mjs';

const execFileAsync = promisify(execFile);

export { SAFE_MODEL_ID_RE, ALLOWED_MANAGED_ENGINES };

export function createMacEngineLifecycleManager({
  dataDir = '',
  config = {},
  env = process.env,
  platform = process.platform,
  spawnFn = nodeSpawn,
  execFileFn = execFileAsync,
  fetchFn = globalThis.fetch,
  existsSyncFn = fs.existsSync,
  pollIntervalMs = 2000,
  readyTimeoutMs = 120000,
  onStateChange = null,
  logger = console
} = {}) {
  const statePath = dataDir ? path.join(dataDir, 'macos-engine-state.json') : '';
  const persisted = readJsonSafe(statePath);
  if (!persisted.engines || typeof persisted.engines !== 'object') persisted.engines = {};

  const managedProcs = new Map();
  let cachedEngines = [];

  const getInternalApiKey = () => String(
    env.TUNLINK_SPLASH_API_KEY || config.swarmSecret || config.mobileSecret || ''
  ).trim();

  const getManagedMap = () => {
    const out = {};
    for (const [k, v] of managedProcs.entries()) {
      out[k] = { managed: Boolean(v?.managed && v?.pid), pid: v?.pid || 0, model: v?.model || '', port: v?.port || 0 };
    }
    return out;
  };

  const savePersisted = () => writeJsonSafe(statePath, persisted);
  const getCachedEngines = () => cachedEngines.map(sanitizeCachedEngine);
  const emitChange = () => {
    if (typeof onStateChange === 'function') {
      try { onStateChange(getCachedEngines()); } catch {}
    }
  };
  const getEnginePort = (engine) => resolveEnginePort(engine, env, persisted.engines?.[engine]?.port);

  const waitForReady = async (engine, port, timeoutMs = readyTimeoutMs) => {
    const deadline = Date.now() + Math.max(50, Number(timeoutMs) || readyTimeoutMs);
    const step = Math.max(25, Number(pollIntervalMs) || 2000);
    while (Date.now() < deadline) {
      if (await probeEngineReady({ fetchFn, engine, port, apiKey: getInternalApiKey() })) return true;
      await sleepMs(step);
    }
    return false;
  };

  const inspect = async ({ tailscaleIp = '', lanIp = '', forceScan = false } = {}) => {
    const engines = await discoverMacosEngines({
      platform, forceScan, env, tailscaleIp, lanIp,
      managedState: getManagedMap(),
      portOverrides: getSavedPortOverrides(persisted),
      apiKey: getInternalApiKey(),
      execFileFn, fetchFn, existsSyncFn
    });
    cachedEngines = engines.map((e) => {
      const savedCc = Number(persisted.engines?.[e.type]?.max_concurrency);
      return Number.isInteger(savedCc) && savedCc >= 1 && savedCc <= 64 ? { ...e, max_concurrency: savedCc } : e;
    });
    emitChange();
    return { ok: true, detected_engines: getCachedEngines() };
  };

  const stopManagedProcess = async (engine) => {
    const entry = managedProcs.get(engine);
    if (!entry || !entry.managed) return { stopped: false, reason: 'not_managed' };
    managedProcs.delete(engine);
    return stopManagedChildEntry(entry);
  };

  const spawnEngineProcess = (engine, binaryPath, model, opts = {}) => {
    const cleanModel = engine === 'ollama' ? '' : sanitizeModelId(model);
    if (engine !== 'ollama' && !cleanModel) {
      throw new Error(`model_id không hợp lệ cho ${engine}.`);
    }
    const port = resolveEnginePort(engine, env, opts.port ?? persisted.engines?.[engine]?.port);
    const saved = persisted.engines?.[engine] || {};
    const args = buildEngineSpawnArgs({
      engine, model: cleanModel, port,
      apiKey: getInternalApiKey(),
      persistentCache: opts.persistent_cache !== undefined ? Boolean(opts.persistent_cache) : (saved.persistent_cache !== false),
      maxMemory: String(opts.max_memory ?? saved.max_memory ?? '').trim()
    });
    const child = spawnFn(binaryPath, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env } });
    const entry = { child, pid: child?.pid || 0, model: cleanModel, port, managed: true };
    managedProcs.set(engine, entry);
    if (child && typeof child.once === 'function') {
      child.once('exit', () => {
        if (managedProcs.get(engine) === entry) managedProcs.delete(engine);
      });
    }
    return entry;
  };

  const preloadOllamaModel = async (port, model) => {
    const res = await fetchFn(`http://127.0.0.1:${port}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: '', keep_alive: '30m' }),
      signal: AbortSignal.timeout(Math.min(readyTimeoutMs, 60000))
    });
    return Boolean(res?.ok);
  };

  const autoStartOnBoot = async ({ tailscaleIp = '', lanIp = '', forceScan = false } = {}) => {
    if (platform !== 'darwin' && !forceScan) return { ok: true, action: 'skipped_non_darwin' };
    if (String(env.TUNLINK_SPLASH_AUTOSTART || '').trim().toLowerCase() === 'false') {
      return { ok: true, action: 'disabled_by_env' };
    }
    const splashPort = getEnginePort('splash');
    // 1. Probe first — verify fingerprint before attaching (never spawn over or attach to squatted port)
    const preIns = await inspect({ tailscaleIp, lanIp, forceScan });
    const preSplash = preIns.detected_engines.find((e) => e.type === 'splash');
    if (preSplash?.port_squatted_by) {
      logger?.warn?.(`[Splash] Cổng :${splashPort} đang bị chiếm bởi ${preSplash.port_squatted_by} — bỏ qua attach/spawn.`);
      return { ok: false, action: 'port_squatted', code: 'EADDRINUSE_FOREIGN', port: splashPort, port_squatted_by: preSplash.port_squatted_by, detected_engines: preIns.detected_engines };
    }
    if (preSplash?.running) {
      return { ok: true, action: 'attached', managed_by_tunlink: false, engine: preSplash, detected_engines: preIns.detected_engines };
    }
    // 2. Discover installed Splash & models
    const sp = preSplash;
    if (!sp || !sp.installed || !sp.binary_path) return { ok: false, action: 'not_installed', detected_engines: preIns.detected_engines };
    // 3. Pick model: persisted -> TUNLINK_SPLASH_MODEL -> first from splash list
    const chosenModel = sanitizeModelId(persisted.engines?.splash?.model || env.TUNLINK_SPLASH_MODEL || sp.installed_models?.[0] || '');
    if (!chosenModel) {
      logger?.warn?.('[Splash] Đã cài nhưng chưa có model trong `splash list` — chờ gán model từ xa.');
      return { ok: false, action: 'no_model', detected_engines: preIns.detected_engines };
    }
    spawnEngineProcess('splash', sp.binary_path, chosenModel, { port: splashPort });
    if (!(await waitForReady('splash', splashPort, readyTimeoutMs))) {
      await stopManagedProcess('splash');
      return { ok: false, action: 'start_timeout', model: chosenModel, port: splashPort };
    }
    const refreshed = await inspect({ tailscaleIp, lanIp, forceScan });
    return { ok: true, action: 'spawned', managed_by_tunlink: true, model: chosenModel, port: splashPort, detected_engines: refreshed.detected_engines };
  };

  const assignModel = async ({
    engine = 'splash', model_id, force_takeover = false,
    port, max_concurrency, persistent_cache, max_memory,
    tailscaleIp = '', lanIp = '', forceScan = false
  } = {}) => {
    const eng = String(engine || '').trim().toLowerCase();
    if (!ALLOWED_MANAGED_ENGINES.has(eng)) {
      return { ok: false, statusCode: 400, error: 'Engine không nằm trong allowlist (splash, omlx, ollama).' };
    }
    const cleanModel = sanitizeModelId(model_id);
    if (!cleanModel) return { ok: false, statusCode: 400, error: 'model_id không hợp lệ.' };

    const ins = await inspect({ tailscaleIp, lanIp, forceScan });
    const cur = ins.detected_engines.find((e) => e.type === eng);
    if (!cur || !cur.installed) return { ok: false, statusCode: 404, error: `Engine "${eng}" chưa được cài trên node này.` };
    if (cur.installed_models?.length > 0 && !cur.installed_models.includes(cleanModel)) {
      return { ok: false, statusCode: 400, error: `Model "${cleanModel}" không có trong installed_models của ${eng}.` };
    }

    const usePort = resolveEnginePort(eng, env, port ?? persisted.engines?.[eng]?.port ?? cur.port);
    const previousModel = sanitizeModelId(cur.active_models?.[0] || persisted.engines?.[eng]?.model || '');

    if (eng === 'ollama') {
      if (!(await preloadOllamaModel(usePort, cleanModel).catch(() => false))) {
        return { ok: false, statusCode: 502, error: `Không nạp được model "${cleanModel}" trên Ollama.` };
      }
      persisted.engines.ollama = { ...(persisted.engines.ollama || {}), model: cleanModel, port: usePort, ...(max_concurrency ? { max_concurrency: Number(max_concurrency) } : {}) };
      savePersisted();
      const after = await inspect({ tailscaleIp, lanIp, forceScan });
      return { ok: true, engine: eng, model_id: cleanModel, previous_model: previousModel, detected_engines: after.detected_engines };
    }

    if (cur.port_squatted_by) {
      return {
        ok: false, statusCode: 409, code: 'EADDRINUSE_FOREIGN', port_squatted_by: cur.port_squatted_by,
        error: `Cổng :${cur.port} đang bị chiếm bởi engine khác (${cur.port_squatted_by}). TunLink không được phép kill tiến trình ngoài.`
      };
    }

    if (cur.running && !cur.managed_by_tunlink) {
      return {
        ok: false, statusCode: 409, code: 'EADDRINUSE_FOREIGN',
        error: `Port :${cur.port} đang được tiến trình ngoài TunLink sử dụng (managed_by_tunlink=false). TunLink chỉ được phép dừng/khởi động lại tiến trình do chính TunLink spawn.`
      };
    }

    if (cur.managed_by_tunlink) await stopManagedProcess(eng);

    spawnEngineProcess(eng, cur.binary_path, cleanModel, { port: usePort, persistent_cache, max_memory });
    if (!(await waitForReady(eng, usePort, readyTimeoutMs))) {
      await stopManagedProcess(eng);
      let rolledBack = false;
      if (previousModel && previousModel !== cleanModel) {
        spawnEngineProcess(eng, cur.binary_path, previousModel, { port: usePort, persistent_cache, max_memory });
        rolledBack = await waitForReady(eng, usePort, Math.min(readyTimeoutMs, 30000));
        if (!rolledBack) await stopManagedProcess(eng);
      }
      await inspect({ tailscaleIp, lanIp, forceScan }).catch(() => {});
      return {
        ok: false, statusCode: 500,
        error: `Khởi động ${eng} với model "${cleanModel}" thất bại hoặc hết thời gian chờ.`,
        rolled_back: rolledBack, previous_model: previousModel
      };
    }

    persisted.engines[eng] = {
      ...(persisted.engines[eng] || {}),
      model: cleanModel, port: usePort,
      ...(max_concurrency ? { max_concurrency: Number(max_concurrency) } : {}),
      ...(persistent_cache !== undefined ? { persistent_cache: Boolean(persistent_cache) } : {}),
      ...(max_memory !== undefined ? { max_memory: String(max_memory || '') } : {})
    };
    savePersisted();
    const after = await inspect({ tailscaleIp, lanIp, forceScan });
    return { ok: true, engine: eng, model_id: cleanModel, previous_model: previousModel, managed_by_tunlink: true, detected_engines: after.detected_engines };
  };

  const setup = async ({
    engine, action = 'restart', port, max_concurrency, persistent_cache, max_memory,
    model, force_takeover = false, tailscaleIp = '', lanIp = '', forceScan = false
  } = {}) => {
    const eng = String(engine || '').trim().toLowerCase();
    if (!ALLOWED_MANAGED_ENGINES.has(eng)) return { ok: false, statusCode: 400, error: 'Engine không hợp lệ (splash, omlx, ollama).' };
    if (port !== undefined || max_concurrency !== undefined || persistent_cache !== undefined || max_memory !== undefined) {
      persisted.engines[eng] = {
        ...(persisted.engines[eng] || {}),
        ...(port !== undefined ? { port: Number(port) } : {}),
        ...(max_concurrency !== undefined ? { max_concurrency: Number(max_concurrency) } : {}),
        ...(persistent_cache !== undefined ? { persistent_cache: Boolean(persistent_cache) } : {}),
        ...(max_memory !== undefined ? { max_memory: String(max_memory || '') } : {})
      };
      savePersisted();
    }
    if (action === 'status') return inspect({ tailscaleIp, lanIp, forceScan });
    const ins = await inspect({ tailscaleIp, lanIp, forceScan });
    const cur = ins.detected_engines.find((e) => e.type === eng);
    if (action === 'stop') {
      if (cur?.managed_by_tunlink) {
        await stopManagedProcess(eng);
      } else if (cur?.port_squatted_by) {
        return { ok: false, statusCode: 409, code: 'EADDRINUSE_FOREIGN', port_squatted_by: cur.port_squatted_by, error: `Cổng :${cur.port} đang bị chiếm bởi ${cur.port_squatted_by}.` };
      } else if (cur?.running) {
        return { ok: false, statusCode: 409, code: 'EADDRINUSE_FOREIGN', error: `Engine "${eng}" chạy ngoài quản lý TunLink — chỉ dừng được tiến trình managed_by_tunlink=true.` };
      }
      const after = await inspect({ tailscaleIp, lanIp, forceScan });
      return { ok: true, action: 'stopped', engine: eng, detected_engines: after.detected_engines };
    }
    if (!cur?.installed) return { ok: false, statusCode: 404, error: `Engine "${eng}" chưa được cài.` };
    if (cur?.port_squatted_by) {
      return { ok: false, statusCode: 409, code: 'EADDRINUSE_FOREIGN', port_squatted_by: cur.port_squatted_by, error: `Cổng :${cur.port} đang bị chiếm bởi ${cur.port_squatted_by}.` };
    }
    const useModel = sanitizeModelId(model || persisted.engines?.[eng]?.model || cur.active_models?.[0] || cur.installed_models?.[0] || '');
    if (eng !== 'ollama' && !useModel) return { ok: false, statusCode: 400, error: `Chưa có model để khởi động "${eng}".` };
    if (eng === 'ollama' && !cur.running) {
      spawnEngineProcess('ollama', cur.binary_path, '', { port: port ?? cur.port });
      if (!(await waitForReady('ollama', resolveEnginePort('ollama', env, port ?? cur.port), Math.min(readyTimeoutMs, 30000)))) {
        await stopManagedProcess('ollama');
        return { ok: false, statusCode: 500, error: 'Ollama không sẵn sàng.' };
      }
      return inspect({ tailscaleIp, lanIp, forceScan });
    }
    return assignModel({
      engine: eng, model_id: useModel || cur.installed_models?.[0],
      force_takeover: action === 'restart' ? force_takeover : false,
      port, max_concurrency, persistent_cache, max_memory, tailscaleIp, lanIp, forceScan
    });
  };

  const shutdown = async () => {
    const engines = [...managedProcs.keys()];
    for (const eng of engines) await stopManagedProcess(eng);
    return { stoppedEngines: engines };
  };

  return { getInternalApiKey, getEnginePort, getCachedEngines, autoStartOnBoot, inspect, setup, assignModel, shutdown };
}
