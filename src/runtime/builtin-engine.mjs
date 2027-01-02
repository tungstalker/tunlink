/**
 * TunLink Built-In Engine — cross-OS `llama-server` sidecar manager + macOS MLX adapter.
 * Zero npm dependencies; enforces loopback bind, `allow_models: true` path fence,
 * per-slot `CUDA_VISIBLE_DEVICES`, and SIGTERM -> 5s -> SIGKILL clean VRAM release.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkPathAllowed, recordShieldEvent, validateServiceBind } from './swarm-shield.mjs';

export const BUILTIN_ENGINE_ID = 'tunlink-builtin';
export const DEFAULT_BUILTIN_HOST = '127.0.0.1';
export const DEFAULT_BUILTIN_PORT = 11438;
export const DEFAULT_STOP_GRACE_MS = 5000;
export const SPECIALIZED_ENGINES = Object.freeze(['splash', 'omlx', 'comfyui', 'mlx']);
export const ENGINE_PREFERENCE_MODES = Object.freeze(['auto', 'builtin_first', 'external_first']);

const LOOPBACK_ONLY_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const isSafeHost = (h) => LOOPBACK_ONLY_HOSTS.has(String(h || '').trim().toLowerCase());

export function resolveBuiltinBinaryPath({ platform = process.platform, homeDir = os.homedir(), customBinPath = '' } = {}) {
  const custom = String(customBinPath || '').trim();
  if (custom) return custom;
  return path.join(String(homeDir || os.homedir()), '.tunlink', 'bin', platform === 'win32' ? 'llama-server.exe' : 'llama-server');
}

export function detectBuiltinBackend({ platform = process.platform, arch = process.arch, hasNvidiaGpu = false, hasVulkan = false } = {}) {
  if (platform === 'darwin') return { os: 'darwin', backend: 'metal', supportsMlx: arch === 'arm64' };
  if (platform === 'win32') return { os: 'win32', backend: hasNvidiaGpu ? 'cuda' : (hasVulkan ? 'vulkan' : 'cpu'), supportsMlx: false };
  return { os: platform || 'linux', backend: hasNvidiaGpu ? 'cuda' : 'cpu', supportsMlx: false };
}

export function detectMacMlxAdapter({ platform = process.platform, detectedEngines = [], listeningServices = [] } = {}) {
  if (platform !== 'darwin') return { available: false, engine: '', baseUrl: '', activeModels: [] };
  const mlxNames = new Set(['splash', 'omlx', 'mlx']);
  for (const eng of Array.isArray(detectedEngines) ? detectedEngines : []) {
    if (!eng || typeof eng !== 'object' || !eng.running) continue;
    const type = String(eng.type || '').trim().toLowerCase();
    if (!mlxNames.has(type)) continue;
    const models = Array.isArray(eng.active_models) ? eng.active_models.map((m) => String(m || '').trim()).filter(Boolean) : [];
    return { available: true, engine: type, baseUrl: String(eng.base_url || '').trim(), activeModels: models };
  }
  for (const svc of Array.isArray(listeningServices) ? listeningServices : []) {
    const name = String(svc?.serviceName || svc?.service || '').trim().toLowerCase();
    if (!/(splash|omlx|mlx)/.test(name)) continue;
    const engine = name.includes('splash') ? 'splash' : (name.includes('omlx') ? 'omlx' : 'mlx');
    const port = Number(svc?.port) || 0;
    return { available: true, engine, baseUrl: port > 0 ? `http://127.0.0.1:${port}/v1` : '', activeModels: [] };
  }
  return { available: false, engine: '', baseUrl: '', activeModels: [] };
}

export function getAllowedModelRootsFromStorage(storage = []) {
  const roots = new Set();
  for (const entry of Array.isArray(storage) ? storage : []) {
    if (!entry || entry.allow_models !== true) continue;
    const mount = String(entry.mount || entry.path || '').trim();
    if (mount) roots.add(mount);
  }
  return [...roots];
}

export function validateBuiltinModelPath(modelPath, { storage = [], allowedRoots = [] } = {}) {
  const roots = [...new Set([
    ...(Array.isArray(allowedRoots) ? allowedRoots : []).map((r) => String(r || '').trim()).filter(Boolean),
    ...getAllowedModelRootsFromStorage(storage)
  ])];
  if (roots.length === 0) {
    recordShieldEvent({ type: 'path_fence', code: 'NO_ALLOW_MODELS_ROOT', action: 'blocked', target: String(modelPath || ''), reason: 'No allow_models:true storage root configured' });
    return { allowed: false, code: 'NO_ALLOW_MODELS_ROOT', reason: 'Không có thư mục model nào bật allow_models: true', normalizedPath: '' };
  }
  return checkPathAllowed(modelPath, { allowedRoots: roots });
}

export function buildLlamaServerArgs({ modelPath, host = DEFAULT_BUILTIN_HOST, port = DEFAULT_BUILTIN_PORT, ctxSize = 8192, parallel = 2, extraArgs = [] } = {}) {
  const cleanCtx = Math.max(512, Math.floor(Number(ctxSize) || 8192));
  const cleanParallel = Math.max(1, Math.floor(Number(parallel) || 2));
  const cleanPort = Math.max(1, Math.min(65535, Math.floor(Number(port) || DEFAULT_BUILTIN_PORT)));
  const cleanExtra = Array.isArray(extraArgs) ? extraArgs.map((a) => String(a ?? '')).filter((a) => a.length > 0) : [];
  return ['-m', String(modelPath || ''), '--host', String(host || DEFAULT_BUILTIN_HOST), '--port', String(cleanPort), '-c', String(cleanCtx), '-np', String(cleanParallel), '--flash-attn', '--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0', ...cleanExtra];
}

export function selectPreferredEngine({
  platform = process.platform,
  slotKind = 'cuda',
  detectedEngines = [],
  availableEngines = [],
  enginePreference = 'auto',
  hasBuiltinBinary = false,
  hasOllama = false,
  taskType = 'general'
} = {}) {
  const rawPref = String(enginePreference || 'auto').trim().toLowerCase();
  const preference = ENGINE_PREFERENCE_MODES.includes(rawPref) ? rawPref : 'auto';
  const availSet = new Set((Array.isArray(availableEngines) ? availableEngines : []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean));
  const runningList = (Array.isArray(detectedEngines) ? detectedEngines : [])
    .filter((e) => e && typeof e === 'object' && e.running && e.healthy !== false)
    .map((e) => String(e.type || '').trim().toLowerCase())
    .filter(Boolean);

  let specialized = '';
  if (platform === 'darwin') {
    specialized = runningList.find((t) => t === 'splash' || t === 'omlx' || t === 'mlx') || '';
  }
  if (!specialized && (taskType === 'media' || slotKind === 'cuda')) {
    specialized = runningList.find((t) => t === 'comfyui') || '';
  }
  if (!specialized) {
    specialized = runningList.find((t) => SPECIALIZED_ENGINES.includes(t)) || '';
  }

  const builtinReady = runningList.includes(BUILTIN_ENGINE_ID) || availSet.has(BUILTIN_ENGINE_ID) || Boolean(hasBuiltinBinary);
  const ollamaReady = runningList.includes('ollama') || availSet.has('ollama') || Boolean(hasOllama);

  const candidates = {
    specialized: specialized ? { id: specialized, tier: 'specialized', reason: `Specialized engine "${specialized}" running & healthy` } : null,
    builtin: builtinReady ? { id: BUILTIN_ENGINE_ID, tier: 'builtin', reason: `TunLink Built-In Engine (${BUILTIN_ENGINE_ID}) ready` } : null,
    ollama: ollamaReady ? { id: 'ollama', tier: 'ollama', reason: 'Ollama fallback ready' } : null
  };

  const order = preference === 'builtin_first'
    ? ['builtin', 'specialized', 'ollama']
    : (preference === 'external_first'
      ? ['specialized', 'ollama', 'builtin']
      : ['specialized', 'builtin', 'ollama']);

  for (const key of order) {
    const hit = candidates[key];
    if (hit) {
      return { selected: hit.id, tier: hit.tier, reason: hit.reason, order, preference };
    }
  }
  return { selected: '', tier: 'none', reason: 'No ready local inference engine found', order, preference };
}

export async function probeBuiltinEngineStatus({ fetchFn = globalThis.fetch, port = DEFAULT_BUILTIN_PORT, host = DEFAULT_BUILTIN_HOST, binPath = '', platform = process.platform, timeoutMs = 400 } = {}) {
  const executable = resolveBuiltinBinaryPath({ platform, customBinPath: binPath });
  let installed = false;
  try { installed = fs.existsSync(executable); } catch { installed = false; }
  const cleanHost = isSafeHost(host) ? String(host).trim() : DEFAULT_BUILTIN_HOST;
  const cleanPort = Math.max(1, Math.min(65535, Math.floor(Number(port) || DEFAULT_BUILTIN_PORT)));
  const base_url = `http://${cleanHost}:${cleanPort}/v1`;
  let running = false;
  let active_models = [];
  if (typeof fetchFn === 'function') {
    const signal = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    try { const h = await fetchFn(`http://${cleanHost}:${cleanPort}/health`, { signal }); if (h?.ok) running = true; } catch {}
    if (running) {
      try {
        const mr = await fetchFn(`${base_url}/models`, { signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined });
        const md = mr?.ok ? await mr.json().catch(() => null) : null;
        if (Array.isArray(md?.data)) active_models = md.data.map((m) => String(m?.id || '').trim()).filter(Boolean);
      } catch {}
    }
  }
  return { engine: BUILTIN_ENGINE_ID, installed, running, base_url, active_models, backend: detectBuiltinBackend({ platform }).backend };
}

export class BuiltinEngineManager {
  constructor({
    spawnFn = spawn,
    platform = process.platform,
    arch = process.arch,
    binPath = '',
    storage = [],
    allowedRoots = [],
    stopGraceMs = DEFAULT_STOP_GRACE_MS,
    env = process.env,
    onSlotCrash = null
  } = {}) {
    this.spawnFn = typeof spawnFn === 'function' ? spawnFn : spawn;
    this.platform = platform;
    this.arch = arch;
    this.binPath = binPath;
    this.storage = Array.isArray(storage) ? storage : [];
    this.allowedRoots = Array.isArray(allowedRoots) ? allowedRoots : [];
    this.stopGraceMs = Math.max(20, Number(stopGraceMs) || DEFAULT_STOP_GRACE_MS);
    this.env = env && typeof env === 'object' ? env : process.env;
    this.onSlotCrash = typeof onSlotCrash === 'function' ? onSlotCrash : null;
    this._slots = new Map();
  }

  startSlot({
    slotId = 'slot0',
    modelPath = '',
    port = DEFAULT_BUILTIN_PORT,
    host = DEFAULT_BUILTIN_HOST,
    cudaVisible = null,
    ctxSize = 8192,
    parallel = 2,
    storage = null,
    allowedRoots = null,
    extraArgs = []
  } = {}) {
    const cleanSlot = String(slotId || 'slot0').trim() || 'slot0';
    const cleanHost = String(host || DEFAULT_BUILTIN_HOST).trim();
    const cleanPort = Number.isFinite(Number(port)) ? Number(port) : DEFAULT_BUILTIN_PORT;
    if (!cleanHost) {
      return { ok: false, code: 'INVALID_HOST', error: 'host must be a non-empty string' };
    }

    const bindCheck = validateServiceBind(cleanHost, cleanPort, `${BUILTIN_ENGINE_ID}:${cleanSlot}`);
    if (!bindCheck.allowed || !isSafeHost(cleanHost)) {
      return {
        ok: false,
        code: bindCheck.code === 'OK' ? 'UNSAFE_PUBLIC_BIND' : (bindCheck.code || 'UNSAFE_PUBLIC_BIND'),
        error: bindCheck.reason || `Built-in engine must bind loopback (127.0.0.1), got "${cleanHost}"`
      };
    }

    const pathCheck = validateBuiltinModelPath(modelPath, {
      storage: storage ?? this.storage,
      allowedRoots: allowedRoots ?? this.allowedRoots
    });
    if (!pathCheck.allowed) {
      return { ok: false, code: pathCheck.code || 'PATH_BLOCKED', error: pathCheck.reason };
    }

    const executable = resolveBuiltinBinaryPath({ platform: this.platform, customBinPath: this.binPath });
    const args = buildLlamaServerArgs({ modelPath, host: cleanHost, port: cleanPort, ctxSize, parallel, extraArgs });
    const childEnv = { ...this.env };
    const cleanCuda = cudaVisible !== null && cudaVisible !== undefined ? String(cudaVisible).trim() : '';
    if (cleanCuda !== '') childEnv.CUDA_VISIBLE_DEVICES = cleanCuda;

    let proc;
    try {
      proc = this.spawnFn(executable, args, {
        shell: false,
        windowsHide: true,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      return { ok: false, code: 'SPAWN_FAILED', error: err?.message || 'Failed to spawn llama-server' };
    }

    const entry = {
      slotId: cleanSlot,
      proc,
      pid: proc?.pid ?? null,
      host: cleanHost,
      port: cleanPort,
      baseUrl: `http://${cleanHost}:${cleanPort}/v1`,
      modelPath: String(modelPath),
      cudaVisible: cleanCuda || null,
      args,
      status: 'running',
      stopping: false,
      exitCode: null,
      signal: null,
      lastError: '',
      exitWaiters: []
    };

    const settleExit = (code, signal) => {
      entry.exitCode = code ?? null;
      entry.signal = signal ?? null;
      if (!entry.stopping && entry.status !== 'stopped') {
        entry.status = 'crashed';
        if (this.onSlotCrash) {
          try { this.onSlotCrash({ slotId: cleanSlot, code: entry.exitCode, signal: entry.signal, error: entry.lastError }); } catch {}
        }
      } else {
        entry.status = 'stopped';
      }
      const waiters = entry.exitWaiters.splice(0);
      for (const resolve of waiters) resolve({ code: entry.exitCode, signal: entry.signal });
    };

    proc?.on?.('error', (err) => {
      entry.lastError = err?.message || 'child error';
      if (!entry.stopping) settleExit(entry.exitCode ?? -1, entry.signal);
    });
    proc?.on?.('exit', (code, signal) => settleExit(code, signal));

    this._slots.set(cleanSlot, entry);
    return {
      ok: true,
      slotId: cleanSlot,
      pid: entry.pid,
      host: entry.host,
      port: entry.port,
      baseUrl: entry.baseUrl,
      cudaVisible: entry.cudaVisible,
      args: [...args],
      status: entry.status
    };
  }

  async stopSlot(slotId, { graceMs = this.stopGraceMs } = {}) {
    const cleanSlot = String(slotId || '').trim();
    const entry = this._slots.get(cleanSlot);
    if (!entry || entry.status === 'stopped' || entry.status === 'crashed') {
      this._slots.delete(cleanSlot);
      return { ok: true, slotId: cleanSlot, status: 'already_stopped', forcedKill: false, exitCode: entry?.exitCode ?? null, signal: entry?.signal ?? null };
    }

    entry.stopping = true;
    const waitMs = Math.max(10, Number(graceMs) || this.stopGraceMs);
    let forcedKill = false;
    let timer = null;

    const exitPromise = new Promise((resolve) => {
      entry.exitWaiters.push(resolve);
      timer = setTimeout(() => {
        if (entry.status === 'running') {
          forcedKill = true;
          try { entry.proc?.kill?.('SIGKILL'); } catch {}
        }
        // Safety resolve if a mock child ignores SIGKILL too
        setTimeout(() => resolve({ code: entry.exitCode, signal: entry.signal || (forcedKill ? 'SIGKILL' : null) }), 20);
      }, waitMs);
    });

    try { entry.proc?.kill?.('SIGTERM'); } catch {}
    const res = await exitPromise;
    if (timer) clearTimeout(timer);
    entry.status = 'stopped';
    this._slots.delete(cleanSlot);
    return {
      ok: true,
      slotId: cleanSlot,
      status: 'stopped',
      forcedKill,
      exitCode: res?.code ?? entry.exitCode,
      signal: res?.signal ?? entry.signal
    };
  }

  async stopAll(opts = {}) {
    const ids = [...this._slots.keys()];
    return Promise.all(ids.map((id) => this.stopSlot(id, opts)));
  }

  getSlotStatus(slotId) {
    const e = this._slots.get(String(slotId || '').trim());
    if (!e) return null;
    return {
      slotId: e.slotId, pid: e.pid, host: e.host, port: e.port,
      baseUrl: e.baseUrl, modelPath: e.modelPath, cudaVisible: e.cudaVisible,
      status: e.status, exitCode: e.exitCode, signal: e.signal, lastError: e.lastError
    };
  }

  listSlots() {
    return [...this._slots.keys()].map((id) => this.getSlotStatus(id)).filter(Boolean);
  }
}
