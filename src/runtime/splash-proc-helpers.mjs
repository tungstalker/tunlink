/**
 * Helper utilities for Mac engine state persistence, model ID validation & child process management.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  SAFE_MODEL_ID_RE,
  sanitizeModelId,
  resolveEnginePort,
  sanitizeEnginePublicView
} from '../engines/index.mjs';

export { SAFE_MODEL_ID_RE, sanitizeModelId };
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

export function sanitizeCachedEngine(e) {
  return sanitizeEnginePublicView({
    type: e.type,
    installed: Boolean(e.installed),
    binary_path: String(e.binary_path || ''),
    version: String(e.version || ''),
    running: Boolean(e.running),
    managed_by_tunlink: Boolean(e.managed_by_tunlink),
    port: Number(e.port) || 0,
    port_squatted_by: e.port_squatted_by || null,
    base_url: String(e.base_url || ''),
    api_format: String(e.api_format || 'openai'),
    installed_models: Array.isArray(e.installed_models) ? [...e.installed_models] : [],
    active_models: Array.isArray(e.active_models) ? [...e.active_models] : [],
    max_concurrency: Number(e.max_concurrency) || 1,
    api_key_state: e.api_key_state === 'SET' ? 'SET' : 'UNSET'
  });
}

export function buildEngineSpawnArgs({ engine, model, port, apiKey = '', persistentCache = true, maxMemory = '', scriptPath = '' }) {
  if (scriptPath && typeof scriptPath === 'string' && !fs.existsSync(scriptPath)) {
    throw new Error(`Engine entry script not found: ${scriptPath}`);
  }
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

export async function stopManagedChildEntry(entry, graceMs = 2500) {
  if (!entry || !entry.managed) return { stopped: false, reason: 'not_managed' };
  const child = entry.child;
  const pid = Number(entry.pid || child?.pid) || 0;
  if (pid > 0) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err?.code === 'ESRCH') {
        return { stopped: true, pid, reason: 'already_exited' };
      }
      if (err?.code === 'EPERM') {
        return { stopped: false, pid, reason: 'permission_denied', code: 'EPERM' };
      }
    }
  }
  if (child && typeof child.kill === 'function') {
    try {
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGTERM');
      }
    } catch (err) {
      if (err?.code === 'ESRCH') {
        return { stopped: true, pid, reason: 'already_exited' };
      }
      if (err?.code === 'EPERM') {
        return { stopped: false, pid, reason: 'permission_denied', code: 'EPERM' };
      }
      if (err?.code !== 'EPIPE') {
        // ignore benign process termination errors
      }
    }

    if (typeof child.once === 'function' && child.exitCode === null && !child.killed) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            if (child.exitCode === null && !child.killed) {
              child.kill('SIGKILL');
            }
          } catch (err) {
            if (err?.code === 'EPERM') {}
          }
          resolve();
        }, Math.max(100, Number(graceMs) || 2500));

        const onExit = () => {
          clearTimeout(timer);
          try { child.removeListener?.('exit', onExit); } catch {}
          try { child.removeListener?.('error', onError); } catch {}
          resolve();
        };
        const onError = () => {
          clearTimeout(timer);
          try { child.removeListener?.('exit', onExit); } catch {}
          try { child.removeListener?.('error', onError); } catch {}
          resolve();
        };
        child.once('exit', onExit);
        child.once('error', onError);
      });
    }
  }
  try {
    if (entry.child && typeof entry.child.removeAllListeners === 'function') {
      entry.child.removeAllListeners();
    }
  } catch {}
  return { stopped: true, pid: Number(entry.pid) || 0 };
}

export function captureStderrTail(stderrStream, maxBytes = 4096) {
  const chunks = [];
  let totalLen = 0;
  if (!stderrStream || typeof stderrStream.on !== 'function') return Promise.resolve('');
  return new Promise((resolve) => {
    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''));
      chunks.push(buf);
      totalLen += buf.length;
      if (totalLen > maxBytes * 2) {
        const combined = Buffer.concat(chunks);
        chunks.length = 0;
        chunks.push(combined.subarray(combined.length - maxBytes));
        totalLen = chunks[0].length;
      }
    };
    const onEnd = () => {
      cleanup();
      const finalBuf = Buffer.concat(chunks);
      resolve(finalBuf.subarray(Math.max(0, finalBuf.length - maxBytes)).toString('utf8'));
    };
    const cleanup = () => {
      try { stderrStream.removeListener('data', onData); } catch {}
      try { stderrStream.removeListener('end', onEnd); } catch {}
      try { stderrStream.removeListener('error', onEnd); } catch {}
    };
    stderrStream.on('data', onData);
    stderrStream.on('end', onEnd);
    stderrStream.on('error', onEnd);
  });
}

export function classifySpawnError(err) {
  if (!err) return { code: 'UNKNOWN', message: 'Unknown spawn error' };
  const code = String(err.code || '');
  if (code === 'ENOENT') {
    return { code: 'ENOENT', message: `Executable or entry script not found: ${err.path || err.message}` };
  }
  if (code === 'EACCES') {
    return { code: 'EACCES', message: `Permission denied executing process: ${err.path || err.message}` };
  }
  if (code === 'ECHILD') {
    return { code: 'ECHILD', message: `Child process error or already reaped: ${err.message}` };
  }
  return { code: code || 'SPAWN_ERROR', message: String(err.message || err) };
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
