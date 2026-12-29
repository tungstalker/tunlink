/**
 * Helper utilities for Mac engine state persistence, model ID validation & child process management.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveEnginePort } from './macos-engine-discovery.mjs';

export const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/;
export const ALLOWED_MANAGED_ENGINES = new Set(['splash', 'omlx', 'ollama']);
export const SAFE_MEMORY_RE = /^\d+(?:\.\d+)?(?:GB|MB|G|M)?$/i;

export function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeJsonSafe(filePath, data) {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {}
}

export function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

export function sanitizeModelId(raw) {
  const s = String(raw || '').trim();
  if (!s || s.includes('..') || /\s/.test(s) || !SAFE_MODEL_ID_RE.test(s)) return '';
  return s;
}

export function sanitizeCachedEngine(e) {
  return {
    type: e.type,
    installed: Boolean(e.installed),
    binary_path: String(e.binary_path || ''),
    version: String(e.version || ''),
    running: Boolean(e.running),
    managed_by_tunlink: Boolean(e.managed_by_tunlink),
    port: Number(e.port) || 0,
    base_url: String(e.base_url || ''),
    api_format: String(e.api_format || 'openai'),
    installed_models: Array.isArray(e.installed_models) ? [...e.installed_models] : [],
    active_models: Array.isArray(e.active_models) ? [...e.active_models] : [],
    max_concurrency: Number(e.max_concurrency) || 1
  };
}

export function buildEngineSpawnArgs({ engine, model, port, apiKey = '', persistentCache = true, maxMemory = '' }) {
  if (engine === 'splash') {
    const args = ['serve', '--model', model, '--host', '0.0.0.0', '--port', String(port)];
    if (apiKey) args.push('--api-key', apiKey);
    if (persistentCache) args.push('--persistent-cache');
    if (maxMemory && SAFE_MEMORY_RE.test(maxMemory)) args.push('--max-memory', maxMemory);
    args.push('--no-webui');
    return args;
  }
  if (engine === 'omlx') {
    const args = ['serve', '--model', model, '--host', '0.0.0.0', '--port', String(port)];
    if (apiKey) args.push('--api-key', apiKey);
    return args;
  }
  if (engine === 'ollama') return ['serve'];
  throw new Error(`Engine không hỗ trợ spawn: ${engine}`);
}

export async function probeEngineReady({ fetchFn, engine, port, apiKey = '', timeoutMs = 2000 }) {
  try {
    if (engine === 'splash') {
      const res = await fetchFn(`http://127.0.0.1:${port}/health`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
      if (!res?.ok) return false;
      const j = await res.json().catch(() => null);
      return String(j?.status || '').toLowerCase() === 'ok';
    }
    if (engine === 'ollama') {
      const r = await fetchFn(`http://127.0.0.1:${port}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
      return Boolean(r?.ok);
    }
    const r = await fetchFn(`http://127.0.0.1:${port}/v1/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs)
    });
    return Boolean(r?.ok);
  } catch {
    return false;
  }
}

export async function forceKillByPort({ execFileFn, platform, port }) {
  if (platform !== 'darwin' && platform !== 'linux') return false;
  try {
    const out = await execFileFn('lsof', [`-tiTCP:${port}`, '-sTCP:LISTEN'], { timeout: 2500 });
    const pids = String(out?.stdout || '').split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 1 && n !== process.pid);
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
    if (pids.length > 0) await sleepMs(400);
    return pids.length > 0;
  } catch {
    return false;
  }
}

export async function stopManagedChildEntry(entry, graceMs = 2500) {
  if (!entry || !entry.managed) return { stopped: false, reason: 'not_managed' };
  const child = entry.child;
  if (child && typeof child.kill === 'function') {
    try { child.kill('SIGTERM'); } catch {}
    if (typeof child.once === 'function' && child.exitCode === null && !child.killed) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, graceMs);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  }
  return { stopped: true, pid: entry.pid || 0 };
}

export function getSavedPortOverrides(persisted) {
  const out = {};
  for (const eng of ALLOWED_MANAGED_ENGINES) {
    const p = Number(persisted?.engines?.[eng]?.port);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) out[eng] = p;
  }
  return out;
}

export { resolveEnginePort };
