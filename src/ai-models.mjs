import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const execFileAsync = promisify(execFile);
const SHA256_DIGEST_RE = /^sha256:[a-f0-9]{64}$/i;

let cachedClis = { at: 0, data: null };
const pullProgress = new Map(); // modelName -> { model, status, percent, error, startedAt, updatedAt }

export function getPullProgress() {
  return Array.from(pullProgress.values());
}

function getDynamicOllamaDirs() {
  const dirs = [];
  if (process.env.OLLAMA_HOME) dirs.push(process.env.OLLAMA_HOME);
  if (process.env.OLLAMA_MODELS) {
    // Support portable setups where Ollama sits next to OLLAMA_MODELS
    dirs.push(path.join(path.dirname(process.env.OLLAMA_MODELS), 'Ollama'));
  }
  if (process.platform === 'win32') {
    dirs.push(path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama'));
  }
  return dirs.filter(Boolean);
}

export function getEnhancedEnv() {
  const env = { ...process.env };
  const sep = process.platform === 'win32' ? ';' : ':';
  const extras =
    process.platform === 'win32'
      ? [
          path.join(os.homedir(), '.local', 'bin'),
          path.join(process.env.APPDATA || '', 'npm'),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'bin'),
          ...getDynamicOllamaDirs()
        ]
      : [
          path.join(os.homedir(), '.local', 'bin'),
          path.join(os.homedir(), '.npm-global', 'bin'),
          '/snap/bin',
          '/usr/local/bin',
          '/usr/bin'
        ];
  const cur = env.PATH || '';
  const merged = [...extras.filter((p) => p && !cur.includes(p)), cur].filter(Boolean).join(sep);
  env.PATH = merged;
  return env;
}

const AI_CLI_DEFS = [
  { id: 'agy', label: 'Antigravity CLI', cmd: 'agy', versionArgs: ['--version'] },
  { id: 'claude', label: 'Claude Code', cmd: 'claude', versionArgs: ['--version'] },
  { id: 'opencode', label: 'OpenCode', cmd: 'opencode', versionArgs: ['--version'] },
  { id: 'codex', label: 'Codex CLI', cmd: 'codex', versionArgs: ['--version'] },
  { id: 'gemini', label: 'Gemini CLI', cmd: 'gemini', versionArgs: ['--version'] },
  { id: 'openclaw', label: 'OpenClaw Agent', cmd: 'openclaw', versionArgs: ['--version'] },
  { id: 'hermes', label: 'Hermes Agent', cmd: 'hermes', versionArgs: ['--version'] }
];

function findExecutableInPath(cmd, env) {
  const sep = process.platform === 'win32' ? ';' : ':';
  const dirs = String(env.PATH || '').split(sep).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${cmd}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {}
    }
  }
  return null;
}

async function checkSingleCli(def, env) {
  const foundPath = findExecutableInPath(def.cmd, env);
  if (!foundPath) {
    return { id: def.id, label: def.label, available: false, version: null };
  }
  try {
    const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(foundPath);
    const { stdout } = isBatch
      ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', `"${foundPath}" ${def.versionArgs.join(' ')}`], {
          timeout: 2500,
          windowsHide: true,
          env
        })
      : await execFileAsync(foundPath, def.versionArgs, {
          timeout: 2500,
          windowsHide: true,
          env
        });
    return {
      id: def.id,
      label: def.label,
      available: true,
      path: foundPath,
      version: (stdout || '').trim().split(/\r?\n/)[0]?.slice(0, 60) || 'installed'
    };
  } catch {
    return {
      id: def.id,
      label: def.label,
      available: true,
      path: foundPath,
      version: 'installed'
    };
  }
}

export async function detectAllAiClis(force = false) {
  const now = Date.now();
  if (!force && cachedClis.data && now - cachedClis.at < 300000) {
    return cachedClis.data;
  }
  const env = getEnhancedEnv();
  const list = await Promise.all(AI_CLI_DEFS.map((d) => checkSingleCli(d, env)));
  const byId = {};
  for (const item of list) byId[item.id] = item;
  cachedClis = { at: now, data: byId };
  return byId;
}

export async function getOllamaDetails(ollamaUrl) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  try {
    const c1 = new AbortController();
    const t1 = setTimeout(() => c1.abort(), 2200);
    const [tagsRes, psRes] = await Promise.all([
      fetch(`${base}/api/tags`, { signal: c1.signal }),
      fetch(`${base}/api/ps`, { signal: c1.signal }).catch(() => null)
    ]);
    clearTimeout(t1);
    if (!tagsRes.ok) return { available: false, models: [], loadedModels: [] };

    const tagsData = await tagsRes.json();
    const psData = psRes && psRes.ok ? await psRes.json() : { models: [] };
    const loadedMap = new Map();
    for (const m of psData.models || []) {
      loadedMap.set(m.name, {
        name: m.name,
        vramGb: Math.round(((m.size_vram || 0) / 1024 / 1024 / 1024) * 10) / 10,
        sizeGb: Math.round(((m.size || 0) / 1024 / 1024 / 1024) * 10) / 10,
        contextLength: Number(m.context_length) || 0,
        expiresAt: m.expires_at || null
      });
    }

    const models = (tagsData.models || []).map((m) => {
      const loaded = loadedMap.get(m.name);
      return {
        name: m.name,
        sizeGb: Math.round(((m.size || 0) / 1024 / 1024 / 1024) * 10) / 10,
        family: m.details?.family || '',
        parameterSize: m.details?.parameter_size || '',
        quantization: m.details?.quantization_level || '',
        maxContext: Number(m.details?.context_length) || 0,
        loaded: Boolean(loaded),
        vramGb: loaded?.vramGb || 0,
        contextLength: loaded?.contextLength || 0
      };
    });

    return {
      available: true,
      models,
      loadedModels: Array.from(loadedMap.values()),
      pulls: Array.from(pullProgress.values())
    };
  } catch {
    return {
      available: false,
      models: [],
      loadedModels: [],
      pulls: Array.from(pullProgress.values())
    };
  }
}

export async function switchOllamaModel(ollamaUrl, { model, preload = true, unloadOthers = true, numCtx = 0 }) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const target = String(model || '').trim();
  if (!target) throw new Error('Thiếu tên model cần chuyển.');

  const details = await getOllamaDetails(base);
  if (!details.available) {
    throw new Error('Ollama trên máy này hiện chưa chạy. Hãy bấm "▶ Bật Ollama" trước.');
  }

  // Unload other active models to free VRAM cleanly before loading the new one
  if (unloadOthers && details.loadedModels.length > 0) {
    for (const loaded of details.loadedModels) {
      if (loaded.name !== target) {
        await fetch(`${base}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: loaded.name, keep_alive: 0 })
        }).catch(() => {});
      }
    }
  }

  if (preload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);
    const bodyObj = { model: target, prompt: '', stream: false };
    const ctxVal = Number(numCtx) || 0;
    if (ctxVal >= 1024) {
      bodyObj.options = { num_ctx: ctxVal };
    }
    try {
      const res = await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Không nạp được model "${target}": ${txt.slice(0, 200)}`);
      }
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  return { ok: true, model: target, ollama: await getOllamaDetails(base) };
}

export async function unloadOllamaModel(ollamaUrl, model) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const details = await getOllamaDetails(base);
  const targets = model ? [model] : details.loadedModels.map((m) => m.name);
  for (const name of targets) {
    await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, keep_alive: 0 })
    }).catch(() => {});
  }
  return { ok: true, unloaded: targets };
}

export function startPullOllamaModel(ollamaUrl, modelName) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const name = String(modelName || '').trim();
  if (!name) throw new Error('Thiếu tên model cần tải (vd: qwen2.5-coder:7b).');

  const state = { model: name, status: 'starting', percent: 0, error: null, updatedAt: Date.now() };
  pullProgress.set(name, state);

  (async () => {
    try {
      const res = await fetch(`${base}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, stream: true })
      });
      if (!res.ok || !res.body) {
        state.status = 'error';
        state.error = `HTTP ${res.status}`;
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line);
            state.status = j.status || state.status;
            if (j.total > 0 && typeof j.completed === 'number') {
              state.percent = Math.min(100, Math.round((j.completed / j.total) * 100));
            }
            if (j.error) {
              state.status = 'error';
              state.error = j.error;
            }
            state.updatedAt = Date.now();
          } catch {}
        }
      }
      if (state.status !== 'error') {
        state.status = 'success';
        state.percent = 100;
      }
    } catch (err) {
      state.status = 'error';
      state.error = err.message;
    }
    setTimeout(() => pullProgress.delete(name), 60000);
  })();

  return { ok: true, pull: state };
}

export async function startLocalOllama(ollamaUrl) {
  const current = await getOllamaDetails(ollamaUrl);
  if (current.available) {
    return { ok: true, alreadyRunning: true, message: 'Ollama đã đang chạy.' };
  }

  const env = getEnhancedEnv();
  if (process.platform === 'win32') {
    const candidates = getDynamicOllamaDirs().map((d) => path.join(d, 'ollama app.exe'));
    const guiApp = candidates.find((p) => fs.existsSync(p));
    if (guiApp) {
      spawn(guiApp, [], { detached: true, stdio: 'ignore', env }).unref();
    } else {
      spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
    }
  } else {
    // Ubuntu / Linux: try systemd service first, fallback to detached `ollama serve`
    try {
      await execFileAsync('sh', ['-c', 'systemctl is-active --quiet ollama || nohup ollama serve >/tmp/tunlink-ollama.log 2>&1 &'], {
        timeout: 4000,
        env
      });
    } catch {
      spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', env }).unref();
    }
  }

  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 700));
    const check = await getOllamaDetails(ollamaUrl);
    if (check.available) {
      return { ok: true, message: `Đã bật Ollama thành công (${check.models.length} model sẵn sàng)!`, ollama: check };
    }
  }
  return { ok: false, error: 'Đã gửi lệnh bật Ollama nhưng chưa kết nối được tới cổng 11434.' };
}
