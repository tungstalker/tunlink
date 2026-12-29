/**
 * macOS multi-engine auto-discovery & pure CLI/API output parsers.
 * Zero npm runtime dependencies; safely returns [] on non-darwin unless forceScan=true.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAC_PATH_EXTRAS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin'
];

const DEFAULT_PORTS = Object.freeze({
  splash: 8000,
  omlx: 8000,
  ollama: 11434,
  lmstudio: 1234
});

const DEFAULT_CONCURRENCY = Object.freeze({
  splash: 4,
  omlx: 4,
  ollama: 1,
  lmstudio: 2
});

const CONCURRENCY_ENV_KEYS = Object.freeze({
  splash: 'TUNLINK_SPLASH_MAX_CONCURRENCY',
  omlx: 'TUNLINK_OMLX_MAX_CONCURRENCY',
  ollama: 'TUNLINK_OLLAMA_MAX_CONCURRENCY',
  lmstudio: 'TUNLINK_LMSTUDIO_MAX_CONCURRENCY'
});

function buildMacPath(env = process.env) {
  const home = env.HOME || os.homedir() || '';
  const extras = [
    ...MAC_PATH_EXTRAS,
    home ? path.join(home, '.omlx', 'bin') : '',
    home ? path.join(home, '.cache', 'lm-studio', 'bin') : ''
  ].filter(Boolean);
  const current = String(env.PATH || '').split(':').filter(Boolean);
  return [...new Set([...extras, ...current])].join(':');
}

function uniqueStrings(list) {
  const seen = new Set();
  const out = [];
  for (const item of list || []) {
    const s = String(item || '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function resolveEngineConcurrency(type, env = process.env) {
  const key = String(type || '').trim().toLowerCase();
  const fallback = DEFAULT_CONCURRENCY[key] ?? 1;
  const envKey = CONCURRENCY_ENV_KEYS[key];
  if (!envKey) return fallback;
  const raw = Number(env?.[envKey]);
  if (Number.isInteger(raw) && raw >= 1 && raw <= 64) return raw;
  return fallback;
}

export function resolveEnginePort(type, env = process.env, overridePort = 0) {
  const explicit = Number(overridePort);
  if (Number.isInteger(explicit) && explicit >= 1024 && explicit <= 65535) return explicit;
  const key = String(type || '').trim().toLowerCase();
  const envMap = {
    splash: env?.SPLASH_PORT,
    omlx: env?.OMLX_PORT,
    ollama: env?.OLLAMA_PORT,
    lmstudio: env?.LMSTUDIO_PORT
  };
  const fromEnv = Number(envMap[key]);
  if (Number.isInteger(fromEnv) && fromEnv >= 1024 && fromEnv <= 65535) return fromEnv;
  return DEFAULT_PORTS[key] ?? 8000;
}

export function parseSplashListOutput(stdout = '') {
  const text = String(stdout || '').trim();
  if (!text) return [];
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.models) ? parsed.models : (Array.isArray(parsed?.data) ? parsed.data : []));
      return uniqueStrings(arr.map((m) => (typeof m === 'string' ? m : (m?.id || m?.model || m?.name || ''))));
    } catch {}
  }
  const models = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^[-=─│┌┐└┘┬┴┼]+$/.test(line)) continue;
    if (/^(no models|none|empty|installed|model\s+size|name\s+size|id\s+name)/i.test(line)) continue;
    const cleaned = line.replace(/^[•*\-\d.)\s]+/, '').trim();
    const token = cleaned.split(/\s+/)[0] || '';
    if (!token || token.length < 2) continue;
    if (/^(model|name|id|size|path|status|modified|quant)$/i.test(token)) continue;
    if (/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(token)) models.push(token);
  }
  return uniqueStrings(models);
}

export function parseOllamaTagsPayload(json) {
  const arr = Array.isArray(json?.models) ? json.models : [];
  return uniqueStrings(arr.map((m) => (typeof m === 'string' ? m : (m?.name || m?.model || ''))));
}

export function parseOllamaPsPayload(json) {
  const arr = Array.isArray(json?.models) ? json.models : [];
  return uniqueStrings(arr.map((m) => (typeof m === 'string' ? m : (m?.name || m?.model || ''))));
}

export function parseOpenAiModelsPayload(json) {
  const arr = Array.isArray(json?.data)
    ? json.data
    : (Array.isArray(json?.models) ? json.models : (Array.isArray(json) ? json : []));
  return uniqueStrings(arr.map((m) => (typeof m === 'string' ? m : (m?.id || m?.name || m?.model || ''))));
}

export function distinguishSplashVsOmlx({ healthStatus = 0, healthJson = null, modelsHeaders = null, modelsJson = null } = {}) {
  const getHeader = (name) => {
    if (!modelsHeaders) return '';
    if (typeof modelsHeaders.get === 'function') return String(modelsHeaders.get(name) || '');
    for (const [k, v] of Object.entries(modelsHeaders)) {
      if (k.toLowerCase() === name.toLowerCase()) return String(v || '');
    }
    return '';
  };
  const serverHdr = `${getHeader('server')} ${getHeader('x-powered-by')} ${getHeader('x-engine')}`.toLowerCase();
  if (/splash/.test(serverHdr)) return 'splash';
  if (/omlx/.test(serverHdr)) return 'omlx';

  const healthEngine = String(healthJson?.engine || healthJson?.service || healthJson?.server || '').toLowerCase();
  if (/splash/.test(healthEngine)) return 'splash';
  if (/omlx/.test(healthEngine)) return 'omlx';

  const owners = parseOpenAiModelsPayload(modelsJson).length > 0
    ? (Array.isArray(modelsJson?.data) ? modelsJson.data.map((m) => String(m?.owned_by || '').toLowerCase()).join(' ') : '')
    : '';
  if (/splash|incoai/.test(owners)) return 'splash';
  if (/omlx/.test(owners)) return 'omlx';

  if (healthStatus === 200 && String(healthJson?.status || '').toLowerCase() === 'ok') {
    return 'splash';
  }
  if (Array.isArray(modelsJson?.data) || Array.isArray(modelsJson?.models)) {
    return 'omlx';
  }
  return 'unknown';
}

async function fetchJsonQuick(fetchFn, url, { timeoutMs = 2000, apiKey = '' } = {}) {
  if (typeof fetchFn !== 'function') return { ok: false, status: 0, json: null, headers: null };
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });
    let json = null;
    try { json = await res.json(); } catch {}
    return { ok: Boolean(res?.ok), status: Number(res?.status) || 0, json, headers: res?.headers || null };
  } catch {
    return { ok: false, status: 0, json: null, headers: null };
  }
}

async function findBinary(candidates, { env, execFileFn, existsSyncFn, pathEnv }) {
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.includes('/')) {
      try {
        if (existsSyncFn(cand)) return cand;
      } catch {}
    } else {
      try {
        const out = await execFileFn('which', [cand], { timeout: 1500, env: { ...env, PATH: pathEnv } });
        const found = String(out?.stdout || '').trim().split(/\r?\n/)[0] || '';
        if (found) return found;
      } catch {}
    }
  }
  return '';
}

async function readVersion(bin, args, { env, execFileFn, pathEnv }) {
  if (!bin || bin.endsWith('.app')) return '';
  try {
    const out = await execFileFn(bin, args, { timeout: 2500, env: { ...env, PATH: pathEnv } });
    const first = `${String(out?.stdout || '')}\n${String(out?.stderr || '')}`.trim().split(/\r?\n/)[0] || '';
    return first.slice(0, 80);
  } catch {
    return '';
  }
}

function buildBaseUrl(type, host, port) {
  const cleanHost = String(host || '').trim() || '127.0.0.1';
  if (type === 'ollama') return `http://${cleanHost}:${port}`;
  return `http://${cleanHost}:${port}/v1`;
}

export async function discoverMacosEngines({
  platform = process.platform,
  forceScan = false,
  env = process.env,
  tailscaleIp = '',
  lanIp = '',
  managedState = {},
  portOverrides = {},
  apiKey = '',
  execFileFn = execFileAsync,
  fetchFn = globalThis.fetch,
  existsSyncFn = fs.existsSync,
  timeoutMs = 2000
} = {}) {
  if (platform !== 'darwin' && !forceScan) return [];

  const home = env.HOME || os.homedir() || '';
  const pathEnv = buildMacPath(env);
  const hostForUrl = String(tailscaleIp || lanIp || '127.0.0.1').trim();

  const splashPort = resolveEnginePort('splash', env, portOverrides.splash);
  const omlxPort = resolveEnginePort('omlx', env, portOverrides.omlx);
  const ollamaPort = resolveEnginePort('ollama', env, portOverrides.ollama);
  const lmsPort = resolveEnginePort('lmstudio', env, portOverrides.lmstudio);

  const probeSplashAndOmlx = async () => {
    const [splashBin, omlxBin, omlxApp] = await Promise.all([
      findBinary([
        '/opt/homebrew/bin/splash',
        '/usr/local/bin/splash',
        home ? path.join(home, '.local', 'bin', 'splash') : '',
        home ? path.join(home, '.cargo', 'bin', 'splash') : '',
        'splash'
      ], { env, execFileFn, existsSyncFn, pathEnv }),
      findBinary(['omlx', home ? path.join(home, '.omlx', 'bin', 'omlx') : '', '/opt/homebrew/bin/omlx', '/usr/local/bin/omlx'], { env, execFileFn, existsSyncFn, pathEnv }),
      Promise.resolve(existsSyncFn('/Applications/oMLX.app') ? '/Applications/oMLX.app' : '')
    ]);

    const [splashVer, splashListRaw, splashHealth, splashModelsRes] = await Promise.all([
      readVersion(splashBin, ['--version'], { env, execFileFn, pathEnv }),
      splashBin
        ? execFileFn(splashBin, ['list'], { timeout: 3500, env: { ...env, PATH: pathEnv } }).then((r) => String(r?.stdout || '')).catch(() => '')
        : Promise.resolve(''),
      fetchJsonQuick(fetchFn, `http://127.0.0.1:${splashPort}/health`, { timeoutMs }),
      fetchJsonQuick(fetchFn, `http://127.0.0.1:${splashPort}/v1/models`, { timeoutMs, apiKey })
    ]);

    const samePort = splashPort === omlxPort;
    const omlxModelsRes = samePort
      ? splashModelsRes
      : await fetchJsonQuick(fetchFn, `http://127.0.0.1:${omlxPort}/v1/models`, { timeoutMs, apiKey });
    const omlxHealthRes = samePort
      ? splashHealth
      : await fetchJsonQuick(fetchFn, `http://127.0.0.1:${omlxPort}/health`, { timeoutMs });

    const portOwnerSplash = distinguishSplashVsOmlx({
      healthStatus: splashHealth.status,
      healthJson: splashHealth.json,
      modelsHeaders: splashModelsRes.headers,
      modelsJson: splashModelsRes.json
    });
    const portOwnerOmlx = samePort
      ? portOwnerSplash
      : distinguishSplashVsOmlx({
          healthStatus: omlxHealthRes.status,
          healthJson: omlxHealthRes.json,
          modelsHeaders: omlxModelsRes.headers,
          modelsJson: omlxModelsRes.json
        });

    const splashRunning = portOwnerSplash === 'splash' && (
      (splashHealth.status === 200 && String(splashHealth.json?.status || '').toLowerCase() === 'ok')
      || splashModelsRes.ok
    );
    const omlxRunning = portOwnerOmlx === 'omlx' && omlxModelsRes.ok;

    const splashInstalledModels = parseSplashListOutput(splashListRaw);
    const splashActiveModels = splashRunning ? parseOpenAiModelsPayload(splashModelsRes.json) : [];
    const omlxActiveModels = omlxRunning ? parseOpenAiModelsPayload(omlxModelsRes.json) : [];
    const omlxVer = await readVersion(omlxBin, ['--version'], { env, execFileFn, pathEnv });

    return [
      {
        type: 'splash',
        installed: Boolean(splashBin || splashRunning),
        binary_path: splashBin || '',
        version: splashVer,
        running: splashRunning,
        managed_by_tunlink: Boolean(managedState?.splash?.managed),
        port: splashPort,
        base_url: buildBaseUrl('splash', hostForUrl, splashPort),
        api_format: 'openai',
        installed_models: uniqueStrings([...splashInstalledModels, ...splashActiveModels]),
        active_models: splashActiveModels,
        max_concurrency: resolveEngineConcurrency('splash', env)
      },
      {
        type: 'omlx',
        installed: Boolean(omlxBin || omlxApp),
        binary_path: omlxBin || omlxApp || '',
        version: omlxVer,
        running: omlxRunning,
        managed_by_tunlink: Boolean(managedState?.omlx?.managed),
        port: omlxPort,
        base_url: buildBaseUrl('omlx', hostForUrl, omlxPort),
        api_format: 'openai',
        installed_models: omlxActiveModels,
        active_models: omlxActiveModels,
        max_concurrency: resolveEngineConcurrency('omlx', env)
      }
    ];
  };

  const probeOllama = async () => {
    const [bin, app] = await Promise.all([
      findBinary(['ollama', '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama'], { env, execFileFn, existsSyncFn, pathEnv }),
      Promise.resolve(existsSyncFn('/Applications/Ollama.app') ? '/Applications/Ollama.app' : '')
    ]);
    const [ver, tagsRes, psRes] = await Promise.all([
      readVersion(bin, ['--version'], { env, execFileFn, pathEnv }),
      fetchJsonQuick(fetchFn, `http://127.0.0.1:${ollamaPort}/api/tags`, { timeoutMs }),
      fetchJsonQuick(fetchFn, `http://127.0.0.1:${ollamaPort}/api/ps`, { timeoutMs })
    ]);
    const running = Boolean(tagsRes.ok);
    const installedModels = running ? parseOllamaTagsPayload(tagsRes.json) : [];
    const activeModels = psRes.ok ? parseOllamaPsPayload(psRes.json) : [];
    return {
      type: 'ollama',
      installed: Boolean(bin || app || running),
      binary_path: bin || app || '',
      version: ver,
      running,
      managed_by_tunlink: Boolean(managedState?.ollama?.managed),
      port: ollamaPort,
      base_url: buildBaseUrl('ollama', hostForUrl, ollamaPort),
      api_format: 'ollama',
      installed_models: installedModels,
      active_models: activeModels,
      max_concurrency: resolveEngineConcurrency('ollama', env)
    };
  };

  const probeLmStudio = async () => {
    const [bin, app] = await Promise.all([
      findBinary(['lms', home ? path.join(home, '.cache', 'lm-studio', 'bin', 'lms') : ''], { env, execFileFn, existsSyncFn, pathEnv }),
      Promise.resolve(existsSyncFn('/Applications/LM Studio.app') ? '/Applications/LM Studio.app' : '')
    ]);
    const [ver, modelsRes] = await Promise.all([
      readVersion(bin, ['--version'], { env, execFileFn, pathEnv }),
      fetchJsonQuick(fetchFn, `http://127.0.0.1:${lmsPort}/v1/models`, { timeoutMs })
    ]);
    const running = Boolean(modelsRes.ok);
    const activeModels = running ? parseOpenAiModelsPayload(modelsRes.json) : [];
    return {
      type: 'lmstudio',
      installed: Boolean(bin || app || running),
      binary_path: bin || app || '',
      version: ver,
      running,
      managed_by_tunlink: Boolean(managedState?.lmstudio?.managed),
      port: lmsPort,
      base_url: buildBaseUrl('lmstudio', hostForUrl, lmsPort),
      api_format: 'openai',
      installed_models: activeModels,
      active_models: activeModels,
      max_concurrency: resolveEngineConcurrency('lmstudio', env)
    };
  };

  const [[splash, omlx], ollama, lmstudio] = await Promise.all([
    probeSplashAndOmlx(),
    probeOllama(),
    probeLmStudio()
  ]);

  return [splash, omlx, ollama, lmstudio];
}
