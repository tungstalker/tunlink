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
import { sanitizeSafeExtraArgs } from './config.mjs';
import { runLinuxAdminCommand, getEffectiveSudoPassword } from './machine-credentials.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { OS_DISK_HARD_CAP_PERCENT, isPathOnOsDisk } from './disk-watch.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const execFileAsync = promisify(execFile);
const SHA256_DIGEST_RE = /^sha256:[a-f0-9]{64}$/i;

let cachedClis = { at: 0, data: null };
const pullProgress = new Map(); // modelName -> { model, status, percent, downloadedBytes, totalBytes, speedBytesPerSec, etaSeconds, detail, error, startedAt, updatedAt }
const pullControllers = new Map(); // modelName -> AbortController
const lastKnownOllamaSnapshot = new Map(); // baseUrl -> { at, models, loadedModels }
const OLLAMA_SNAPSHOT_TTL_MS = 5 * 60 * 1000;

function normalizeOllamaBaseUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return 'http://127.0.0.1:11434';
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(withProto);
    if (u.hostname === '0.0.0.0' || u.hostname === '::' || u.hostname === '[::]') {
      u.hostname = '127.0.0.1';
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return withProto.replace(/\/+$/, '');
  }
}

function isLocalOllamaHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0' || h === '::';
}

export function getOllamaCandidateUrls(ollamaUrl) {
  const configured = normalizeOllamaBaseUrl(ollamaUrl);
  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    return [configured];
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const rawInput = String(ollamaUrl || '').trim();
  // Preserve explicit non-11434 ports (and remote hosts) strictly so probes/tests targeting closed ports never fall back to 11434
  if ((rawInput && port !== '11434') || !isLocalOllamaHostname(parsed.hostname)) {
    return [configured];
  }

  const candidates = [configured];
  const add = (url) => {
    const norm = normalizeOllamaBaseUrl(url);
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  };

  if (process.env.OLLAMA_HOST) {
    const envNorm = normalizeOllamaBaseUrl(process.env.OLLAMA_HOST);
    try {
      const eu = new URL(envNorm);
      const ep = eu.port || (eu.protocol === 'https:' ? '443' : '80');
      if (isLocalOllamaHostname(eu.hostname) && ep === '11434') {
        add(envNorm);
      }
    } catch {}
  }

  add('http://127.0.0.1:11434');
  add('http://localhost:11434');
  return candidates;
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function readLinuxOllamaServiceEnv() {
  if (process.platform !== 'linux') return {};
  const extra = {};
  const parseAssign = (rawKey, rawVal) => {
    const key = String(rawKey || '').trim();
    if (!/^(OLLAMA_|LLAMA_ARG_|CUDA_VISIBLE_DEVICES)[A-Z0-9_]*$/.test(key)) return;
    let val = String(rawVal || '').trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (val !== '') extra[key] = val;
  };

  try {
    if (fs.existsSync('/etc/environment')) {
      const lines = fs.readFileSync('/etc/environment', 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const clean = line.trim();
        if (!clean || clean.startsWith('#')) continue;
        const m = clean.match(/^(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.+)$/);
        if (m) parseAssign(m[1], m[2]);
      }
    }
  } catch {}

  try {
    const dropInDir = '/etc/systemd/system/ollama.service.d';
    if (fs.existsSync(dropInDir)) {
      const files = fs.readdirSync(dropInDir).filter((f) => f.endsWith('.conf')).sort();
      for (const f of files) {
        const lines = fs.readFileSync(path.join(dropInDir, f), 'utf8').split(/\r?\n/);
        for (const line of lines) {
          const clean = line.trim();
          if (!clean || clean.startsWith('#') || clean.startsWith(';')) continue;
          const m = clean.match(/^Environment\s*=\s*(.+)$/i);
          if (!m) continue;
          let entry = m[1].trim();
          if (entry.startsWith('"') && entry.endsWith('"') && entry.length >= 2) {
            entry = entry.slice(1, -1);
          }
          const eq = entry.indexOf('=');
          if (eq > 0) parseAssign(entry.slice(0, eq), entry.slice(eq + 1));
        }
      }
    }
  } catch {}

  return extra;
}

export function getPullProgress() {
  return Array.from(pullProgress.values());
}

export function getPullProgressByModel(modelName = '') {
  const name = String(modelName || '').trim();
  if (!name) return null;
  return pullProgress.get(name) || null;
}

export function cancelPullOllamaModel(modelName = '') {
  const name = String(modelName || '').trim();
  if (name) {
    const ac = pullControllers.get(name);
    if (ac) {
      try { ac.abort(new Error('Đã hủy tải model.')); } catch {}
      pullControllers.delete(name);
    }
    const st = pullProgress.get(name);
    if (st && st.status !== 'success' && st.status !== 'error') {
      st.status = 'cancelled';
      st.error = 'Đã hủy tải model';
      st.detail = 'Đã hủy tải model';
      st.updatedAt = Date.now();
    }
    return { ok: true, cancelled: true, model: name };
  }
  const cancelledIds = [];
  for (const [mName, ac] of pullControllers.entries()) {
    cancelledIds.push(mName);
    try { ac.abort(new Error('Đã hủy tải model.')); } catch {}
    pullControllers.delete(mName);
    const st = pullProgress.get(mName);
    if (st && st.status !== 'success' && st.status !== 'error') {
      st.status = 'cancelled';
      st.error = 'Đã hủy tải model';
      st.detail = 'Đã hủy tải model';
      st.updatedAt = Date.now();
    }
  }
  return { ok: true, cancelled: cancelledIds };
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

function getDynamicPythonDirs() {
  if (process.platform !== 'win32') return [];
  const dirs = [];
  const roots = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files'),
    'C:\\'
  ];
  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    try {
      const entries = fs.readdirSync(root)
        .filter((d) => /^Python3\d+$/i.test(d))
        .sort()
        .reverse();
      for (const d of entries) {
        const pyDir = path.join(root, d);
        if (fs.existsSync(path.join(pyDir, 'python.exe'))) {
          dirs.push(pyDir, path.join(pyDir, 'Scripts'));
        }
      }
    } catch {}
  }
  const launcherDir = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Launcher');
  if (fs.existsSync(path.join(launcherDir, 'py.exe'))) dirs.push(launcherDir);
  return dirs;
}

export function getEnhancedEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  const isWin = process.platform === 'win32';
  const sep = isWin ? ';' : ':';
  const dataDir = env.TUNLINK_DATA_DIR
    ? path.resolve(env.TUNLINK_DATA_DIR)
    : path.join(path.resolve(__dirname, '..'), 'data');
  const toolsDir = env.TUNLINK_TOOLS_DIR
    ? path.resolve(env.TUNLINK_TOOLS_DIR)
    : path.join(dataDir, 'tools');
  env.TUNLINK_TOOLS_DIR = toolsDir;
  env.PLAYWRIGHT_BROWSERS_PATH = env.PLAYWRIGHT_BROWSERS_PATH || path.join(toolsDir, 'playwright-browsers');

  const toolExtras = [
    path.join(toolsDir, 'bin'),
    isWin ? path.join(toolsDir, 'venv', 'Scripts') : path.join(toolsDir, 'venv', 'bin'),
    path.join(toolsDir, 'node', 'node_modules', '.bin')
  ];

  const userExtras = isWin
    ? [
        ...toolExtras,
        path.join(os.homedir(), '.local', 'bin'),
        path.join(os.homedir(), '.opencode', 'bin'),
        path.join(os.homedir(), '.hermes', 'bin'),
        path.join(os.homedir(), '.cargo', 'bin'),
        path.join(env.APPDATA || process.env.APPDATA || '', 'npm'),
        path.join(env.LOCALAPPDATA || process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'bin'),
        path.join(env.LOCALAPPDATA || process.env.LOCALAPPDATA || '', 'Programs', 'nod'),
        path.join(env.LOCALAPPDATA || process.env.LOCALAPPDATA || '', 'nod'),
        ...getDynamicPythonDirs(),
        ...getDynamicOllamaDirs()
      ]
    : [
        ...toolExtras,
        path.join(os.homedir(), '.local', 'bin'),
        path.join(os.homedir(), '.strata', 'bin'),
        path.join(os.homedir(), '.opencode', 'bin'),
        path.join(os.homedir(), '.hermes', 'bin'),
        path.join(os.homedir(), '.cargo', 'bin'),
        path.join(os.homedir(), '.npm-global', 'bin')
      ];

  const systemRoot = env.SystemRoot || env.WINDIR || process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const systemFallbacks = isWin
    ? [
        path.dirname(process.execPath),
        path.join(env.ProgramFiles || process.env.ProgramFiles || 'C:\\Program Files', 'nodejs'),
        path.join(systemRoot, 'System32'),
        systemRoot,
        path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')
      ]
    : [
        path.dirname(process.execPath),
        '/snap/bin',
        '/usr/local/bin',
        '/usr/bin'
      ];

  // Collect all case-insensitive PATH keys (Windows commonly uses `Path`) and strip duplicates
  const existingEntries = [];
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path') {
      const val = String(env[key] || '');
      if (val) existingEntries.push(...val.split(sep));
      delete env[key];
    }
  }

  const seen = new Set();
  const mergedList = [];
  for (const rawEntry of [...userExtras, ...existingEntries, ...systemFallbacks]) {
    const entry = String(rawEntry || '').trim();
    if (!entry) continue;
    const norm = isWin ? entry.toLowerCase() : entry;
    if (seen.has(norm)) continue;
    seen.add(norm);
    mergedList.push(entry);
  }

  env.PATH = mergedList.join(sep);
  return env;
}

export function resolveWindowsCmd() {
  if (process.platform !== 'win32') return 'cmd.exe';
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    process.env.ComSpec,
    process.env.COMSPEC,
    path.join(systemRoot, 'System32', 'cmd.exe')
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return 'cmd.exe';
}

export function resolveWindowsPowerShell() {
  if (process.platform !== 'win32') return 'powershell.exe';
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidate = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  } catch {}
  return 'powershell.exe';
}

export const AI_CLI_DEFS = [
  { id: 'agy', label: 'Antigravity CLI', cmd: 'agy', versionArgs: ['--version'] },
  { id: 'claude', label: 'Claude Code', cmd: 'claude', versionArgs: ['--version'] },
  { id: 'opencode', label: 'OpenCode', cmd: 'opencode', versionArgs: ['--version'] },
  { id: 'codex', label: 'Codex CLI', cmd: 'codex', versionArgs: ['--version'] },
  { id: 'gemini', label: 'Gemini CLI', cmd: 'gemini', versionArgs: ['--version'] },
  { id: 'openclaw', label: 'OpenClaw Agent', cmd: 'openclaw', versionArgs: ['--version'] },
  { id: 'hermes', label: 'Hermes Agent', cmd: 'hermes', versionArgs: ['--version'] }
];

export function clearCliDetectCache() {
  cachedClis = { at: 0, data: null };
}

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
      ? await execFileAsync(resolveWindowsCmd(), ['/d', '/s', '/c', `"${foundPath}" ${def.versionArgs.join(' ')}`], {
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

function normalizeOllamaModelName(name) {
  const s = String(name || '').trim().toLowerCase();
  if (!s) return '';
  return s.includes(':') ? s : `${s}:latest`;
}

export function invalidateOllamaSnapshot(ollamaUrl) {
  for (const base of getOllamaCandidateUrls(ollamaUrl)) {
    lastKnownOllamaSnapshot.delete(base);
  }
}

export async function getOllamaDetails(ollamaUrl) {
  const candidates = getOllamaCandidateUrls(ollamaUrl);
  for (const base of candidates) {
    try {
      const [tagsRes, psRes] = await Promise.all([
        fetchWithTimeout(`${base}/api/tags`, 4500).catch(() => null),
        fetchWithTimeout(`${base}/api/ps`, 2500).catch(() => null)
      ]);

      if (tagsRes && tagsRes.ok) {
        const tagsData = await tagsRes.json();
        const psOk = Boolean(psRes && psRes.ok);
        const psData = psOk ? await psRes.json().catch(() => ({ models: [] })) : null;
        const loadedMap = new Map();
        if (psData && Array.isArray(psData.models)) {
          for (const m of psData.models) {
            loadedMap.set(m.name, {
              name: m.name,
              vramGb: Math.round(((m.size_vram || 0) / 1024 / 1024 / 1024) * 10) / 10,
              sizeGb: Math.round(((m.size || 0) / 1024 / 1024 / 1024) * 10) / 10,
              contextLength: Number(m.context_length) || 0,
              expiresAt: m.expires_at || null
            });
          }
        } else if (!psOk) {
          // If /api/ps timed out while /api/tags succeeded, keep last known loadedModels rather than wiping to []
          const snap = lastKnownOllamaSnapshot.get(base);
          const validSnap = snap && Date.now() - snap.at < OLLAMA_SNAPSHOT_TTL_MS ? snap : null;
          for (const m of validSnap?.loadedModels || []) {
            if (m?.name) loadedMap.set(m.name, m);
          }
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
            capabilities: Array.isArray(m.capabilities) ? m.capabilities.map((c) => String(c).toLowerCase()) : [],
            loaded: Boolean(loaded),
            vramGb: loaded?.vramGb || 0,
            contextLength: loaded?.contextLength || 0
          };
        });

        const loadedModels = Array.from(loadedMap.values());
        lastKnownOllamaSnapshot.set(base, {
          at: Date.now(),
          models,
          loadedModels
        });

        return {
          available: true,
          baseUrl: base,
          models,
          loadedModels,
          pulls: Array.from(pullProgress.values())
        };
      }

      // Fallback probe: if /api/tags is busy/slow while loading a huge model, /api/version responds quickly
      const verRes = await fetchWithTimeout(`${base}/api/version`, 1500).catch(() => null);
      if (verRes && verRes.ok) {
        const snap = lastKnownOllamaSnapshot.get(base);
        const validSnap = snap && Date.now() - snap.at < OLLAMA_SNAPSHOT_TTL_MS ? snap : null;
        return {
          available: true,
          busy: true,
          baseUrl: base,
          models: validSnap?.models || [],
          loadedModels: validSnap?.loadedModels || [],
          pulls: Array.from(pullProgress.values())
        };
      }
    } catch {
      // try next candidate URL
    }
  }

  return {
    available: false,
    models: [],
    loadedModels: [],
    pulls: Array.from(pullProgress.values())
  };
}

// ---------------------------------------------------------------------------
// Phân loại lỗi nạp model (GGUF hỏng/thiếu split, hết VRAM, model chưa pull...)
// Trước đây mọi lỗi từ llama-server đều bị ném thô -> HTTP 500 cho
// POST /api/peer-ai/switch-model và UI không biết phải làm gì tiếp.
// ---------------------------------------------------------------------------
const MODEL_LOAD_FAILURE_TTL_MS = 10 * 60 * 1000;
const modelLoadFailures = new Map();

const OLLAMA_LOAD_FAILURE_RULES = [
  {
    code: 'MODEL_BLOB_CORRUPT',
    statusCode: 422,
    retryable: false,
    test: (s) => /illegal split file idx|invalid magic|unexpected eof|tensor data|corrupt|blob (is )?missing|no such file or directory|cannot read blob|split file/i.test(s),
    message: (m) => `Model ${m} bị hỏng hoặc thiếu file split (GGUF). Hãy xoá và pull lại model này, hoặc chọn model khác.`
  },
  {
    code: 'INSUFFICIENT_MEMORY',
    statusCode: 422,
    retryable: false,
    test: (s) => /out of memory|requires more system memory|failed to allocate|cuda malloc|not enough vram|insufficient memory/i.test(s),
    message: (m) => `Không đủ VRAM/RAM để nạp ${m}. Hãy giảm num_ctx, unload model khác hoặc chọn model nhỏ hơn.`
  },
  {
    code: 'MODEL_NOT_FOUND',
    statusCode: 404,
    retryable: true,
    test: (s) => /model .*not found|not found: |manifest unknown|pull failed/i.test(s),
    message: (m) => `Model ${m} chưa có trên máy này. Hãy pull model trước khi chuyển.`
  },
  {
    code: 'LLAMA_SERVER_CRASH',
    statusCode: 422,
    retryable: false,
    test: (s) => /llama-server process has terminated|llama runner process has terminated|exit status|segfault|signal: killed/i.test(s),
    message: (m) => `llama-server sập khi nạp ${m}. Hãy kiểm tra log Ollama; nếu còn lặp lại thì pull lại model.`
  },
  {
    code: 'UNSUPPORTED_ARCH',
    statusCode: 422,
    retryable: false,
    test: (s) => /unsupported model architecture|unknown architecture|invalid model|failed to load model/i.test(s),
    message: (m) => `Model ${m} không được runtime hiện tại hỗ trợ.`
  }
];

export function classifyOllamaLoadFailure(raw, opts = {}) {
  const text = String(raw || '');
  if (!text.trim()) return null;
  const model = String(opts.model || '').trim();
  for (const rule of OLLAMA_LOAD_FAILURE_RULES) {
    let hit = false;
    try { hit = Boolean(rule.test(text)); } catch { hit = false; }
    if (!hit) continue;
    return {
      code: rule.code,
      statusCode: rule.statusCode,
      retryable: rule.retryable !== false,
      model,
      hint: rule.message(model || '(model)'),
      raw: text.slice(0, 1500),
      at: Date.now()
    };
  }
  return null;
}

export function noteModelLoadFailure(model, info) {
  const key = normalizeOllamaModelName(model);
  if (!key) return null;
  const rec = { ...(info || {}), model: key, at: Date.now() };
  modelLoadFailures.set(key, rec);
  if (modelLoadFailures.size > 200) {
    let oldestKey = '';
    let oldestAt = Infinity;
    for (const [k, v] of modelLoadFailures) {
      if (v.at < oldestAt) { oldestAt = v.at; oldestKey = k; }
    }
    if (oldestKey) modelLoadFailures.delete(oldestKey);
  }
  return rec;
}

export function getModelLoadFailure(model) {
  const key = normalizeOllamaModelName(model);
  if (!key) return null;
  const rec = modelLoadFailures.get(key);
  if (!rec) return null;
  if (Date.now() - Number(rec.at || 0) > MODEL_LOAD_FAILURE_TTL_MS) {
    modelLoadFailures.delete(key);
    return null;
  }
  return rec;
}

export function clearModelLoadFailure(model) {
  const key = normalizeOllamaModelName(model);
  if (!key) return false;
  return modelLoadFailures.delete(key);
}

export async function switchOllamaModel(ollamaUrl, { model, preload = true, unloadOthers = true, numCtx = 0, keepAlive = '' }) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const target = String(model || '').trim();
  if (!target) throw new Error('Thiếu tên model cần chuyển.');

  invalidateOllamaSnapshot(base);
  const details = await getOllamaDetails(base);
  if (!details.available) {
    throw new Error('Ollama trên máy này hiện chưa chạy. Hãy bấm "▶ Bật Ollama" trước.');
  }

  const targetNorm = normalizeOllamaModelName(target);

  // Pre-flight: model vừa thất bại với lỗi không thể tự phục hồi (blob GGUF hỏng/thiếu split,
  // sai kiến trúc, hết VRAM) thì KHÔNG cố nạp lại — tránh spam llama-server và trả 500 lặp lại.
  const priorFailure = getModelLoadFailure(targetNorm);
  if (priorFailure && priorFailure.retryable === false) {
    const blocked = new Error(
      `${priorFailure.hint || `Không nạp được model ${target}.`} (mã: ${priorFailure.code || 'MODEL_LOAD_BLOCKED'})`
    );
    blocked.code = priorFailure.code || 'MODEL_LOAD_BLOCKED';
    blocked.statusCode = priorFailure.statusCode || 422;
    blocked.modelLoadFailure = priorFailure;
    blocked.model = target;
    throw blocked;
  }

  // Unload other active models to free VRAM cleanly before loading the new one
  if (unloadOthers && details.loadedModels.length > 0) {
    for (const loaded of details.loadedModels) {
      if (normalizeOllamaModelName(loaded.name) !== targetNorm) {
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
    const cleanKeep = String(keepAlive ?? '').trim();
    if (cleanKeep) {
      bodyObj.keep_alive = cleanKeep === '-1' ? -1 : (cleanKeep === '0' ? 0 : cleanKeep);
    } else {
      // Ensure Ollama keeps the explicitly preloaded model in VRAM rather than unloading immediately
      bodyObj.keep_alive = '30m';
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
      const genData = await res.json().catch(() => null);
      if (genData?.error) {
        throw new Error(`Không nạp được model "${target}": ${String(genData.error).slice(0, 200)}`);
      }
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  invalidateOllamaSnapshot(base);
  let after = await getOllamaDetails(base);
  if (preload && !(after.loadedModels || []).some((m) => normalizeOllamaModelName(m.name) === targetNorm)) {
    await new Promise((r) => setTimeout(r, 350));
    invalidateOllamaSnapshot(base);
    after = await getOllamaDetails(base);
  }
  return { ok: true, model: target, ollama: after };
}

export async function unloadOllamaModel(ollamaUrl, model) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  invalidateOllamaSnapshot(base);
  const details = await getOllamaDetails(base);
  const targets = model ? [model] : details.loadedModels.map((m) => m.name);
  for (const name of targets) {
    await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, keep_alive: 0 })
    }).catch(() => {});
  }
  invalidateOllamaSnapshot(base);
  return { ok: true, unloaded: targets };
}

function fmtPullBytes(bytes = 0) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Danh sách onComplete cho mỗi model đang tải: nhiều người gọi có thể cùng chờ
// 1 pull (vd: _pullModelAndWait gọi lần 2 trong khi pull cũ vẫn đang chạy).
const pullListeners = new Map();

function registerPullListener(name, onComplete) {
  if (typeof onComplete !== 'function') return;
  const list = pullListeners.get(name);
  if (Array.isArray(list)) {
    if (!list.includes(onComplete)) list.push(onComplete);
  } else {
    pullListeners.set(name, [onComplete]);
  }
}

function flushPullListeners(name, state) {
  const list = pullListeners.get(name);
  pullListeners.delete(name);
  if (!Array.isArray(list)) return;
  for (const cb of list) {
    try {
      Promise.resolve(cb({ ...state })).catch(() => {});
    } catch {}
  }
}

export function normalizePullModelInput(raw = '') {
  let s = String(raw ?? '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  s = s.replace(/^ollama\s+(?:pull|run)\s+/i, '').trim();
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();

  if (!s) {
    throw new Error('Thiếu tên model cần tải (vd: qwen2.5-coder:7b).');
  }

  const ollamaLibMatch = s.match(/^https?:\/\/(?:www\.)?ollama\.com\/library\/([^/?#]+)(?:[/?#].*)?$/i);
  if (ollamaLibMatch && ollamaLibMatch[1]) {
    s = decodeURIComponent(ollamaLibMatch[1]).trim();
  }

  const hfMatch = s.match(/^https?:\/\/(?:www\.)?huggingface\.co\/([^/\s]+\/[^/?#\s]+)(?:[/?#].*)?$/i);
  if (hfMatch && hfMatch[1]) {
    s = `hf.co/${hfMatch[1].trim()}`;
  }

  if (!s || /\s/.test(s)) {
    throw new Error(`Tên model không hợp lệ: "${String(raw).trim()}". Chỉ nhập tên model (vd: qwen3:8b hoặc hf.co/owner/repo).`);
  }
  return s;
}

export function startPullOllamaModel(ollamaUrl, modelName, { onComplete, connectTimeoutMs = 30000, stallTimeoutMs = 120000, autoStartOllama = false, ollamaConfig = null } = {}) {
  const candidates = getOllamaCandidateUrls(ollamaUrl);
  const name = normalizePullModelInput(modelName);

  const existing = pullProgress.get(name);
  if (existing && existing.status !== 'success' && existing.status !== 'error' && existing.status !== 'cancelled') {
    // Pull đang chạy: VẪN phải đăng ký onComplete của người gọi mới, nếu không
    // _pullModelAndWait() sẽ chờ mãi mãi dù pull đã success (treo test).
    registerPullListener(name, onComplete);
    const out = { ok: true, pull: existing, alreadyRunning: true };
    Object.defineProperty(out, 'readyPromise', {
      value: Promise.resolve({ ok: true, verified: true, alreadyRunning: true, pull: existing }),
      enumerable: false
    });
    return out;
  }

  const now = Date.now();
  const state = {
    model: name,
    status: 'starting',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    speedBytesPerSec: 0,
    etaSeconds: null,
    detail: `Đang kết nối Ollama (${name})...`,
    error: null,
    startedAt: now,
    updatedAt: now
  };
  pullProgress.set(name, state);

  const ac = new AbortController();
  pullControllers.set(name, ac);
  let timeoutReason = '';
  let connectTimer = null;
  let stallTimer = null;
  let activeBase = candidates[0] || String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  let readySettled = false;
  let resolveReady;
  const readyPromise = new Promise((resolve) => {
    resolveReady = resolve;
  });
  const settleReady = (payload) => {
    if (readySettled) return;
    readySettled = true;
    resolveReady(payload);
  };

  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    if (stallTimeoutMs > 0) {
      stallTimer = setTimeout(() => {
        timeoutReason = 'stall';
        try { ac.abort(new Error(`Tiến trình tải model bị treo/không có dữ liệu mới trong ${Math.round(stallTimeoutMs / 1000)} giây.`)); } catch {}
      }, stallTimeoutMs);
      stallTimer.unref?.();
    }
  };

  const handleLine = (line) => {
    if (!line || !line.trim()) return;
    try {
      const j = JSON.parse(line);
      if (j.status) state.status = j.status;
      if (typeof j.completed === 'number') state.downloadedBytes = j.completed;
      if (typeof j.total === 'number') state.totalBytes = j.total;
      if (j.total > 0 && typeof j.completed === 'number') {
        state.percent = Math.min(100, Math.round((j.completed / j.total) * 100));
        const elapsedSec = Math.max(0.1, (Date.now() - state.startedAt) / 1000);
        state.speedBytesPerSec = j.completed > 0 ? Math.round(j.completed / elapsedSec) : 0;
        state.etaSeconds = state.speedBytesPerSec > 0
          ? Math.max(0, Math.round((j.total - j.completed) / state.speedBytesPerSec))
          : null;
        state.detail = `${state.status} • ${fmtPullBytes(j.completed)} / ${fmtPullBytes(j.total)}${state.speedBytesPerSec > 0 ? ` • ${fmtPullBytes(state.speedBytesPerSec)}/s` : ''}`;
      } else if (j.status) {
        state.detail = String(j.status);
      }
      if (j.error) {
        state.status = 'error';
        state.error = String(j.error);
        state.detail = String(j.error);
        settleReady({ ok: false, error: state.error, pull: state });
      } else if (j.status) {
        settleReady({ ok: true, verified: true, baseUrl: activeBase, pull: state });
      }
      state.updatedAt = Date.now();
    } catch {}
  };

  const tryConnectPull = async (urls) => {
    let lastErr = null;
    for (const candidate of urls) {
      try {
        const resp = await fetch(`${candidate}/api/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, model: name, stream: true }),
          signal: ac.signal
        });
        activeBase = candidate;
        return resp;
      } catch (err) {
        lastErr = err;
        if (ac.signal.aborted) throw err;
      }
    }
    throw lastErr || new Error('Không thể kết nối Ollama.');
  };

  (async () => {
    try {
      if (connectTimeoutMs > 0) {
        connectTimer = setTimeout(() => {
          timeoutReason = 'connect';
          try { ac.abort(new Error(`Ollama không phản hồi trong ${Math.round(connectTimeoutMs / 1000)} giây.`)); } catch {}
        }, connectTimeoutMs);
        connectTimer.unref?.();
      }
      let res;
      try {
        res = await tryConnectPull(candidates);
      } catch (connErr) {
        const primaryHost = (() => {
          try { return new URL(activeBase).hostname; } catch { return ''; }
        })();
        if (autoStartOllama && !ac.signal.aborted && isLocalOllamaHostname(primaryHost)) {
          await startLocalOllama(ollamaUrl, { ollamaConfig }).catch(() => null);
          res = await tryConnectPull(candidates);
        } else {
          throw connErr;
        }
      }
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }

      if (!res.ok || !res.body) {
        let errTxt = `HTTP ${res.status}`;
        try {
          const txt = await res.text();
          if (txt) errTxt = `${errTxt}: ${txt.slice(0, 200)}`;
        } catch {}
        state.status = 'error';
        state.error = errTxt;
        state.detail = errTxt;
        state.updatedAt = Date.now();
        settleReady({ ok: false, error: errTxt, pull: state });
      } else {
        resetStallTimer();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetStallTimer();
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) handleLine(line);
        }
        buf += decoder.decode();
        if (buf.trim()) handleLine(buf);

        if (state.status !== 'error' && state.status !== 'cancelled') {
          state.status = 'success';
          state.percent = 100;
          state.detail = `Đã tải xong ${name}`;
          state.updatedAt = Date.now();
          invalidateOllamaSnapshot(activeBase);
          settleReady({ ok: true, verified: true, baseUrl: activeBase, pull: state });
        } else if (state.status === 'error') {
          settleReady({ ok: false, error: state.error || state.detail || 'Lỗi tải model Ollama', pull: state });
        }
      }
    } catch (err) {
      if (state.status !== 'cancelled') {
        const msg =
          timeoutReason === 'connect'
            ? `Ollama không phản hồi trong ${Math.round(connectTimeoutMs / 1000)} giây.`
            : timeoutReason === 'stall'
              ? `Tiến trình tải model bị treo/không có dữ liệu mới trong ${Math.round(stallTimeoutMs / 1000)} giây.`
              : (ac.signal.aborted && ac.signal.reason?.message ? ac.signal.reason.message : (err.message || 'Lỗi tải model Ollama'));
        state.status = 'error';
        state.error = msg;
        state.detail = msg;
        state.updatedAt = Date.now();
        settleReady({ ok: false, error: msg, pull: state });
      } else {
        settleReady({ ok: false, error: 'Đã hủy tải model.', pull: state });
      }
    } finally {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      if (pullControllers.get(name) === ac) pullControllers.delete(name);
      if (typeof onComplete === 'function') registerPullListener(name, onComplete);
      flushPullListeners(name, state);
      const retainMs = state.status === 'error' ? 180000 : 60000;
      const cleanupTimer = setTimeout(() => {
        if (pullProgress.get(name) === state) {
          pullProgress.delete(name);
        }
      }, retainMs);
      cleanupTimer.unref?.();
    }
  })();

  const out = { ok: true, pull: state };
  Object.defineProperty(out, 'readyPromise', {
    value: readyPromise,
    enumerable: false
  });
  return out;
}

export function estimateOllamaPullSizeGb(modelName = '') {
  const low = String(modelName || '').toLowerCase();
  if (/405b/.test(low)) return 240;
  if (/120b|123b/.test(low)) return 72;
  if (/70b|72b/.test(low)) return 42;
  if (/32b|34b|35b/.test(low)) return 22;
  if (/24b|27b/.test(low)) return 16;
  if (/14b|12b|13b|11b/.test(low)) return 9.5;
  if (/7b|8b|9b/.test(low)) return 5.5;
  if (/3b|4b/.test(low)) return 2.8;
  if (/moondream|0\.5b|1b|1\.5b|1\.7b|2b/.test(low)) return 1.7;
  return 2.0;
}

export function checkModelPullResources(modelName = '', {
  diskFreeBytes = null,
  diskTotalBytes = null,
  maxDiskUsedPercent = OS_DISK_HARD_CAP_PERCENT,
  targetIsOsDisk = null,
  checkOsRoot = true,
  ramTotalGb = null,
  ramFreeGb = null,
  vramGb = 0,
  modelsDir = '',
  force = false
} = {}) {
  const estimatedSizeGb = estimateOllamaPullSizeGb(modelName);
  const requiredDiskGb = Math.round((estimatedSizeGb + 2.0) * 10) / 10;
  const capPct = Number.isFinite(Number(maxDiskUsedPercent))
    ? Math.max(10, Math.min(99, Number(maxDiskUsedPercent)))
    : OS_DISK_HARD_CAP_PERCENT;
  const targetPath = (modelsDir && fs.existsSync(modelsDir)) ? modelsDir : os.homedir();
  const resolvedTargetIsOsDisk = targetIsOsDisk !== null
    ? Boolean(targetIsOsDisk)
    : (diskFreeBytes === null ? isPathOnOsDisk(targetPath) : true);
  let freeDiskGb = null;
  let resolvedFreeBytes = null;
  let resolvedTotalBytes = null;
  if (diskFreeBytes !== null && diskFreeBytes !== undefined && Number.isFinite(Number(diskFreeBytes)) && Number(diskFreeBytes) >= 0) {
    resolvedFreeBytes = Number(diskFreeBytes);
    freeDiskGb = Math.round((resolvedFreeBytes / (1024 ** 3)) * 10) / 10;
    if (diskTotalBytes !== null && diskTotalBytes !== undefined && Number.isFinite(Number(diskTotalBytes)) && Number(diskTotalBytes) > 0) {
      resolvedTotalBytes = Number(diskTotalBytes);
    }
  } else {
    try {
      const st = fs.statfsSync(targetPath);
      resolvedFreeBytes = st.bavail * st.bsize;
      resolvedTotalBytes = st.blocks * st.bsize;
      freeDiskGb = Math.round((resolvedFreeBytes / (1024 ** 3)) * 10) / 10;
    } catch {
      freeDiskGb = null;
    }
  }
  const currentUsedPercent = (resolvedTotalBytes && resolvedTotalBytes > 0 && resolvedFreeBytes !== null)
    ? Math.round((((resolvedTotalBytes - resolvedFreeBytes) / resolvedTotalBytes) * 100) * 10) / 10
    : null;
  const projectedUsedPercent = (resolvedTotalBytes && resolvedTotalBytes > 0 && resolvedFreeBytes !== null)
    ? Math.round((((resolvedTotalBytes - resolvedFreeBytes + estimatedSizeGb * (1024 ** 3)) / resolvedTotalBytes) * 100) * 10) / 10
    : null;
  const totalRamGb = ramTotalGb !== null && ramTotalGb !== undefined && Number.isFinite(Number(ramTotalGb)) && Number(ramTotalGb) > 0
    ? Number(ramTotalGb)
    : Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const freeRamGb = ramFreeGb !== null && ramFreeGb !== undefined && Number.isFinite(Number(ramFreeGb)) && Number(ramFreeGb) >= 0
    ? Number(ramFreeGb)
    : Math.round((os.freemem() / (1024 ** 3)) * 10) / 10;
  const totalVramGb = Math.max(0, Number(vramGb) || 0);
  const memoryCapacityGb = Math.round((totalVramGb + totalRamGb * 0.85) * 10) / 10;
  const recommendations = ['qwen2.5:3b', 'gemma3:4b', 'moondream'];

  if (force) {
    return { ok: true, blocked: false, overridden: true, estimatedSizeGb, requiredDiskGb, diskFreeGb: freeDiskGb, currentUsedPercent, projectedUsedPercent, maxDiskUsedPercent: capPct, targetIsOsDisk: resolvedTargetIsOsDisk, ramTotalGb: totalRamGb, ramFreeGb: freeRamGb, vramGb: totalVramGb, memoryCapacityGb, recommendations };
  }
  // Enforce hard 80% cap STRICTLY on the OS disk ('/') to prevent OS freeze / failed to start gdm.service.
  // Dedicated external model drives (HDD 2TB, SSD 120GB) use normal requiredDiskGb headroom instead.
  if (resolvedTargetIsOsDisk && currentUsedPercent !== null && (currentUsedPercent >= capPct || (projectedUsedPercent !== null && projectedUsedPercent > capPct))) {
    return {
      ok: false,
      blocked: true,
      blockedByDiskCap: true,
      blockedByOsDiskCap: true,
      targetIsOsDisk: true,
      maxDiskUsedPercent: capPct,
      currentUsedPercent,
      projectedUsedPercent,
      reason: `⛔ Chặn tải model "${modelName}" để giữ rule ổ đĩa OS / <= ${capPct}% (tránh đầy ổ gây treo máy / failed to start gdm.service; hiện dùng ${currentUsedPercent}%, dự kiến sau khi tải ~${estimatedSizeGb} GB sẽ lên ${projectedUsedPercent}%). Hãy chuyển model sang HDD 2TB hoặc SSD 120GB.`,
      estimatedSizeGb,
      requiredDiskGb,
      diskFreeGb: freeDiskGb,
      ramTotalGb: totalRamGb,
      ramFreeGb: freeRamGb,
      vramGb: totalVramGb,
      memoryCapacityGb,
      recommendations
    };
  }
  if (diskFreeBytes === null && checkOsRoot && process.platform !== 'win32') {
    try {
      const rootSt = fs.statfsSync('/');
      const rootTotal = rootSt.blocks * rootSt.bsize;
      const rootFree = rootSt.bavail * rootSt.bsize;
      if (rootTotal > 0) {
        const rootUsedPct = Math.round((((rootTotal - rootFree) / rootTotal) * 100) * 10) / 10;
        if (rootUsedPct >= capPct) {
          return {
            ok: false,
            blocked: true,
            blockedByDiskCap: true,
            blockedByOsDiskCap: true,
            maxDiskUsedPercent: capPct,
            currentUsedPercent: rootUsedPct,
            reason: `⛔ Chặn tải model "${modelName}" để giữ rule ổ đĩa OS / <= ${capPct}% (tránh đầy ổ gây treo máy / failed to start gdm.service): / đang dùng ${rootUsedPct}%.`,
            estimatedSizeGb,
            requiredDiskGb,
            diskFreeGb: freeDiskGb,
            ramTotalGb: totalRamGb,
            ramFreeGb: freeRamGb,
            vramGb: totalVramGb,
            memoryCapacityGb,
            recommendations
          };
        }
      }
    } catch {}
  }
  if (freeDiskGb !== null && freeDiskGb < requiredDiskGb) {
    return {
      ok: false,
      blocked: true,
      reason: `⛔ Không đủ ổ đĩa để tải "${modelName}" (ước tính ~${estimatedSizeGb} GB + 2 GB đệm = ${requiredDiskGb} GB, còn trống ${freeDiskGb} GB). Khuyên dùng model nhẹ: ${recommendations.join(', ')}.`,
      estimatedSizeGb,
      requiredDiskGb,
      diskFreeGb: freeDiskGb,
      ramTotalGb: totalRamGb,
      ramFreeGb: freeRamGb,
      vramGb: totalVramGb,
      memoryCapacityGb,
      recommendations
    };
  }
  if (estimatedSizeGb >= 8 && estimatedSizeGb > memoryCapacityGb) {
    return {
      ok: false,
      blocked: true,
      reason: `⛔ Model "${modelName}" quá nặng (~${estimatedSizeGb} GB) so với RAM+VRAM hiện có (${totalVramGb} GB VRAM + ${totalRamGb} GB RAM ≈ ${memoryCapacityGb} GB khả dụng). Khuyên dùng model nhẹ: ${recommendations.join(', ')}.`,
      estimatedSizeGb,
      requiredDiskGb,
      diskFreeGb: freeDiskGb,
      ramTotalGb: totalRamGb,
      ramFreeGb: freeRamGb,
      vramGb: totalVramGb,
      memoryCapacityGb,
      recommendations
    };
  }
  return {
    ok: true,
    blocked: false,
    estimatedSizeGb,
    requiredDiskGb,
    diskFreeGb: freeDiskGb,
    ramTotalGb: totalRamGb,
    ramFreeGb: freeRamGb,
    vramGb: totalVramGb,
    memoryCapacityGb,
    recommendations
  };
}

export async function startPullOllamaModelVerified(
  ollamaUrl,
  modelName,
  { verifyTimeoutMs = 6000, autoStartOllama = true, ollamaConfig = null, force = false, vramGb = 0, resourceOverrides = null, ...rest } = {}
) {
  const resCheck = checkModelPullResources(modelName, {
    modelsDir: ollamaConfig?.modelsDir || '',
    vramGb,
    force,
    ...(resourceOverrides && typeof resourceOverrides === 'object' ? resourceOverrides : {})
  });
  if (resCheck.blocked) {
    return {
      ok: false,
      verified: false,
      blockedByResourceGuard: true,
      error: resCheck.reason,
      resourceCheck: resCheck
    };
  }
  let started;
  try {
    started = startPullOllamaModel(ollamaUrl, modelName, {
      ...rest,
      autoStartOllama,
      ollamaConfig
    });
  } catch (err) {
    return {
      ok: false,
      verified: false,
      error: err?.message || 'Tên model không hợp lệ.'
    };
  }
  if (started.alreadyRunning) {
    return {
      ok: true,
      verified: true,
      alreadyRunning: true,
      pull: started.pull
    };
  }
  let timer = null;
  try {
    const verdict = await Promise.race([
      started.readyPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ pending: true }), Math.max(200, Number(verifyTimeoutMs) || 6000));
        timer.unref?.();
      })
    ]);
    if (verdict?.pending) {
      if (started.pull?.status === 'error') {
        return {
          ok: false,
          verified: false,
          error: started.pull.error || started.pull.detail || 'Lỗi tải model Ollama',
          pull: started.pull
        };
      }
      return {
        ok: true,
        verified: false,
        pendingVerify: true,
        pull: started.pull
      };
    }
    if (verdict?.ok === false) {
      return {
        ok: false,
        verified: false,
        error: verdict.error || started.pull?.error || 'Ollama từ chối tải model.',
        pull: started.pull
      };
    }
    return {
      ok: true,
      verified: true,
      baseUrl: verdict?.baseUrl || '',
      pull: started.pull
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildOllamaEnvMap(ollamaConfig = {}) {
  const out = {};
  if (!ollamaConfig || typeof ollamaConfig !== 'object') return out;
  if (ollamaConfig.flashAttention === '1' || ollamaConfig.flashAttention === '0') {
    out.OLLAMA_FLASH_ATTENTION = ollamaConfig.flashAttention;
  }
  if (ollamaConfig.kvCacheType) {
    out.OLLAMA_KV_CACHE_TYPE = String(ollamaConfig.kvCacheType).trim().toLowerCase();
  }
  if (ollamaConfig.keepAlive) {
    out.OLLAMA_KEEP_ALIVE = String(ollamaConfig.keepAlive).trim();
  }
  if (Number(ollamaConfig.numParallel) > 0) {
    out.OLLAMA_NUM_PARALLEL = String(Math.min(8, Math.round(Number(ollamaConfig.numParallel))));
  }
  if (Number(ollamaConfig.maxLoadedModels) > 0) {
    out.OLLAMA_MAX_LOADED_MODELS = String(Math.min(4, Math.round(Number(ollamaConfig.maxLoadedModels))));
  }
  if (ollamaConfig.cudaVisibleDevices) {
    out.CUDA_VISIBLE_DEVICES = String(ollamaConfig.cudaVisibleDevices).trim();
  }
  return out;
}

export function getEffectiveOllamaRuntimeSettings(config = {}) {
  const live = { ...readLinuxOllamaServiceEnv() };
  for (const k of [
    'OLLAMA_FLASH_ATTENTION',
    'OLLAMA_KV_CACHE_TYPE',
    'OLLAMA_KEEP_ALIVE',
    'OLLAMA_NUM_PARALLEL',
    'OLLAMA_MAX_LOADED_MODELS',
    'OLLAMA_MODELS',
    'CUDA_VISIBLE_DEVICES'
  ]) {
    if (!live[k] && process.env[k]) live[k] = process.env[k];
  }
  const cfgOl = config?.localAiConfig?.ollama || {};
  return {
    ollamaNumCtx: Number(config?.ollamaNumCtx) || 0,
    chatContextMessages: Number(config?.chatContextMessages) || 16,
    autoModelSwitch: config?.autoModelSwitch !== false,
    flashAttention: cfgOl.flashAttention !== undefined && cfgOl.flashAttention !== '' ? cfgOl.flashAttention : (live.OLLAMA_FLASH_ATTENTION || ''),
    kvCacheType: cfgOl.kvCacheType || live.OLLAMA_KV_CACHE_TYPE || '',
    keepAlive: cfgOl.keepAlive || live.OLLAMA_KEEP_ALIVE || '',
    numParallel: Number(cfgOl.numParallel) > 0 ? Number(cfgOl.numParallel) : (Number(live.OLLAMA_NUM_PARALLEL) || 0),
    maxLoadedModels: Number(cfgOl.maxLoadedModels) > 0 ? Number(cfgOl.maxLoadedModels) : (Number(live.OLLAMA_MAX_LOADED_MODELS) || 0),
    cudaVisibleDevices: cfgOl.cudaVisibleDevices || live.CUDA_VISIBLE_DEVICES || '',
    modelsDir: live.OLLAMA_MODELS || ''
  };
}

export async function applyOllamaRuntimeEnvToSystem({
  ollamaConfig = {},
  restartService = false,
  execFn = execFileAsync
} = {}) {
  const envMap = buildOllamaEnvMap(ollamaConfig);
  const envLines = Object.entries(envMap).map(([k, v]) => `Environment="${k}=${v}"`);
  if (process.platform !== 'linux') {
    return { ok: true, systemApplied: false, envMap, message: 'Đã lưu cấu hình Ollama vào TunLink config.' };
  }

  const dropInPath = '/etc/systemd/system/ollama.service.d/tunlink-tuning.conf';
  const dropInContent = envLines.length > 0
    ? `[Service]\n${envLines.join('\n')}\n`
    : '[Service]\n';

  const env = getEnhancedEnv();
  try {
    await execFn('sudo', ['-n', 'true'], { timeout: 2000, env });
  } catch {
    return {
      ok: true,
      systemApplied: false,
      requiresManualSudo: envLines.length > 0,
      dropInPath,
      dropInContent,
      commandHint: envLines.length > 0
        ? `sudo mkdir -p /etc/systemd/system/ollama.service.d && sudo tee ${dropInPath} <<'EOF'\n${dropInContent}EOF\nsudo systemctl daemon-reload && sudo systemctl restart ollama`
        : ''
    };
  }

  try {
    if (envLines.length === 0) {
      await execFn('sudo', ['-n', 'rm', '-f', dropInPath], { timeout: 3000, env }).catch(() => {});
    } else {
      const b64 = Buffer.from(dropInContent, 'utf8').toString('base64');
      await execFn(
        'sudo',
        ['-n', 'sh', '-c', `mkdir -p /etc/systemd/system/ollama.service.d && echo '${b64}' | base64 -d > '${dropInPath}'`],
        { timeout: 4000, env }
      );
    }
    await execFn('sudo', ['-n', 'systemctl', 'daemon-reload'], { timeout: 4000, env });
    if (restartService) {
      await execFn('sudo', ['-n', 'systemctl', 'restart', 'ollama'], { timeout: 12000, env });
    }
    return { ok: true, systemApplied: true, restarted: Boolean(restartService), dropInPath, envMap };
  } catch (err) {
    return { ok: true, systemApplied: false, error: err.message, dropInPath, dropInContent };
  }
}

export async function startLocalOllama(ollamaUrl, { ollamaConfig = null, sudoPassword = '' } = {}) {
  const current = await getOllamaDetails(ollamaUrl);
  if (current.available) {
    return {
      ok: true,
      alreadyRunning: true,
      message: `Ollama đã đang chạy (${current.models.length} model sẵn sàng).`,
      ollama: current
    };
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
    // Ubuntu / Linux: prefer systemd service if active/activating or startable, avoiding duplicate user instances on port 11434
    let systemdState = '';
    try {
      const { stdout } = await execFileAsync('systemctl', ['is-active', 'ollama'], { timeout: 2500, env });
      systemdState = String(stdout || '').trim().toLowerCase();
    } catch (err) {
      systemdState = String(err?.stdout || '').trim().toLowerCase();
    }

    let startedViaSystemd = systemdState === 'active' || systemdState === 'activating';
    if (!startedViaSystemd) {
      const adm = await runLinuxAdminCommand('systemctl start ollama', sudoPassword, 8000).catch(() => ({ ok: false }));
      if (adm?.ok) {
        startedViaSystemd = true;
      } else {
        try {
          await execFileAsync('systemctl', ['--user', 'start', 'ollama'], { timeout: 4000, env });
          startedViaSystemd = true;
        } catch {}
      }
    }

    if (!startedViaSystemd) {
      const serviceEnv = { ...env, ...readLinuxOllamaServiceEnv(), ...buildOllamaEnvMap(ollamaConfig || {}) };
      spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', env: serviceEnv }).unref();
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

// =========================================================
// Model Lab Helpers: Delete, Show, Blobs, Streaming P2P & Benchmark
// =========================================================

export function parseOllamaParameters(rawParams) {
  if (!rawParams) return {};
  if (typeof rawParams === 'object' && !Array.isArray(rawParams)) {
    const out = {};
    for (const [k, v] of Object.entries(rawParams)) {
      if (v !== undefined && v !== null) out[k] = v;
    }
    return out;
  }
  if (typeof rawParams !== 'string') return {};

  const out = {};
  const lines = rawParams.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([a-zA-Z0-9_.-]+)\s+(.+)$/);
    if (!m) continue;
    const key = m[1].trim();
    let valStr = m[2].trim();
    let isQuoted = false;

    if (valStr.startsWith('"') && valStr.endsWith('"') && valStr.length >= 2) {
      isQuoted = true;
      try {
        valStr = JSON.parse(valStr);
      } catch {
        valStr = valStr.slice(1, -1);
      }
    } else if (valStr.startsWith("'") && valStr.endsWith("'") && valStr.length >= 2) {
      isQuoted = true;
      valStr = valStr.slice(1, -1);
    }

    let val = valStr;
    if (!isQuoted && key !== 'stop') {
      if (valStr === 'true') val = true;
      else if (valStr === 'false') val = false;
      else if (/^-?\d+(\.\d+)?$/.test(valStr)) val = Number(valStr);
    }

    if (key === 'stop') {
      if (!Array.isArray(out.stop)) out.stop = [];
      out.stop.push(String(val));
    } else if (Object.prototype.hasOwnProperty.call(out, key)) {
      if (Array.isArray(out[key])) out[key].push(val);
      else out[key] = [out[key], val];
    } else {
      out[key] = val;
    }
  }
  return out;
}

function getCandidateOllamaModelRoots(extraModelDirs = []) {
  const raw = [];
  if (Array.isArray(extraModelDirs)) {
    for (const d of extraModelDirs) {
      if (d && typeof d === 'string') raw.push(d);
    }
  }
  if (process.env.OLLAMA_MODELS) raw.push(process.env.OLLAMA_MODELS);
  // Portable workspace layout (e.g. ../OllamaModels alongside TunLink)
  raw.push(path.resolve(__dirname, '..', '..', 'OllamaModels'));
  raw.push(path.join(os.homedir(), '.ollama', 'models'));
  raw.push('/usr/share/ollama/.ollama/models');
  raw.push('/var/lib/ollama/.ollama/models');

  const seen = new Set();
  const roots = [];
  for (const r of raw) {
    const trimmed = String(r || '').trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      roots.push(resolved);
    }
  }
  return roots;
}

export async function deleteOllamaModel(ollamaUrl, modelName) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const target = String(modelName || '').trim();
  if (!target) throw new Error('Thiếu tên model cần xóa.');

  const res = await fetch(`${base}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: target, model: target }),
    signal: AbortSignal.timeout(30000)
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const txt = await res.text();
      if (txt) {
        try {
          const parsed = JSON.parse(txt);
          detail = parsed.error || txt.slice(0, 220);
        } catch {
          detail = txt.slice(0, 220);
        }
      }
    } catch {}
    throw new Error(`Không thể xóa model "${target}": ${detail}`);
  }
  return { ok: true, deleted: target };
}

export async function showOllamaModel(ollamaUrl, modelName) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const target = String(modelName || '').trim();
  if (!target) throw new Error('Thiếu tên model cần kiểm tra.');

  const res = await fetch(`${base}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: target, model: target }),
    signal: AbortSignal.timeout(15000)
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const txt = await res.text();
      if (txt) {
        try {
          const parsed = JSON.parse(txt);
          detail = parsed.error || txt.slice(0, 220);
        } catch {
          detail = txt.slice(0, 220);
        }
      }
    } catch {}
    throw new Error(`Không đọc được metadata model "${target}": ${detail}`);
  }
  return res.json();
}

export async function checkOllamaBlobExists(ollamaUrl, digest) {
  const cleanDigest = String(digest || '').trim().toLowerCase();
  if (!SHA256_DIGEST_RE.test(cleanDigest)) return false;
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/api/blobs/${cleanDigest}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(10000)
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

export function pushStreamToOllamaBlob(ollamaUrl, digest, readableStream, contentLength = 0) {
  const cleanDigest = String(digest || '').trim().toLowerCase();
  if (!SHA256_DIGEST_RE.test(cleanDigest)) {
    return Promise.reject(new Error(`Digest blob không hợp lệ: ${digest}`));
  }
  if (!readableStream) {
    return Promise.reject(new Error('Thiếu readableStream để gửi blob sang Ollama.'));
  }

  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const targetUrl = new URL(`${base}/api/blobs/${cleanDigest}`);
  const client = targetUrl.protocol === 'https:' ? https : http;
  const nodeStream =
    typeof readableStream.pipe === 'function'
      ? readableStream
      : typeof readableStream.getReader === 'function'
      ? Readable.fromWeb(readableStream)
      : null;

  if (!nodeStream) {
    return Promise.reject(new Error('readableStream không hỗ trợ pipe hoặc getReader.'));
  }

  const headers = { 'Content-Type': 'application/octet-stream' };
  const lenNum = Number(contentLength);
  if (Number.isFinite(lenNum) && lenNum > 0) {
    headers['Content-Length'] = String(Math.floor(lenNum));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const req = client.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'POST',
        headers
      },
      (res) => {
        const chunks = [];
        let collected = 0;
        res.on('data', (chunk) => {
          if (collected < 4096) {
            chunks.push(chunk);
            collected += chunk.length;
          }
        });
        res.on('end', () => {
          const status = res.statusCode || 0;
          if (status === 200 || status === 201) {
            finish(null, { ok: true, status, digest: cleanDigest });
          } else {
            try { nodeStream.destroy(); } catch {}
            try { req.destroy(); } catch {}
            const errBody = Buffer.concat(chunks).toString('utf8').slice(0, 300);
            finish(new Error(`Ollama từ chối blob ${cleanDigest.slice(0, 19)} (HTTP ${status})${errBody ? `: ${errBody}` : ''}`));
          }
        });
        res.on('error', (err) => {
          try { nodeStream.destroy(); } catch {}
          try { req.destroy(); } catch {}
          finish(new Error(`Lỗi phản hồi khi ghi blob ${cleanDigest.slice(0, 19)}: ${err.message}`));
        });
      }
    );

    // Multi-GB GGUF stream over LAN/WAN must not hit default Node socket timeout
    req.setTimeout(0);

    req.on('error', (err) => {
      try { nodeStream.destroy(); } catch {}
      finish(new Error(`Lỗi đẩy blob ${cleanDigest.slice(0, 19)} tới Ollama: ${err.message}`));
    });

    nodeStream.on('error', (err) => {
      try { req.destroy(err); } catch {}
      finish(new Error(`Lỗi đọc luồng nguồn blob ${cleanDigest.slice(0, 19)}: ${err.message}`));
    });

    nodeStream.pipe(req);
  });
}

export async function createOllamaModelFromBlobs(
  ollamaUrl,
  { model, files, template = '', system = '', parameters = null, license = '', modelfile = '' } = {}
) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const target = String(model || '').trim();
  if (!target) throw new Error('Thiếu tên model cần khởi tạo trên Ollama.');
  if (!files || typeof files !== 'object' || Object.keys(files).length === 0) {
    throw new Error(`Không có danh sách blob files để tạo model "${target}".`);
  }

  for (const [fname, dig] of Object.entries(files)) {
    if (!SHA256_DIGEST_RE.test(String(dig || '').trim())) {
      throw new Error(`Digest không hợp lệ cho file "${fname}": ${dig}`);
    }
  }

  const parsedParams = parseOllamaParameters(parameters);
  const payload = {
    model: target,
    files,
    ...(template ? { template } : {}),
    ...(system ? { system } : {}),
    ...(parsedParams && Object.keys(parsedParams).length > 0 ? { parameters: parsedParams } : {}),
    ...(license ? { license } : {}),
    stream: true
  };

  const runCreateRequest = async (bodyObj) => {
    const res = await fetch(`${base}/api/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(300000)
    });

    if (!res.ok || !res.body) {
      let detail = `HTTP ${res.status}`;
      try {
        const txt = await res.text();
        if (txt) detail = `${detail}: ${txt.slice(0, 260)}`;
      } catch {}
      const err = new Error(`Không thể tạo model "${target}" trên Ollama (${detail})`);
      err.status = res.status;
      throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let lastStatus = '';
    let sawSuccess = false;

    const processLine = (line) => {
      if (!line || !line.trim()) return;
      let j = null;
      try {
        j = JSON.parse(line);
      } catch {
        return;
      }
      if (j.error) {
        throw new Error(`Ollama tạo model "${target}" thất bại: ${j.error}`);
      }
      if (j.status) {
        lastStatus = j.status;
        if (String(j.status).toLowerCase() === 'success') sawSuccess = true;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) processLine(line);
    }
    buf += decoder.decode();
    if (buf.trim()) processLine(buf);

    return { ok: true, model: target, status: sawSuccess ? 'success' : (lastStatus || 'success') };
  };

  try {
    return await runCreateRequest(payload);
  } catch (err) {
    // Fallback for older Ollama versions requiring `modelfile` instead of `files`
    if (modelfile && err.status === 400 && /modelfile/i.test(String(err.message || ''))) {
      return runCreateRequest({ name: target, model: target, modelfile, stream: true });
    }
    throw err;
  }
}

export async function streamBenchmarkOllamaChat(
  ollamaUrl,
  { model, messages, options = {}, timeoutMs = 120000 } = {}
) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const target = String(model || '').trim();
  if (!target) throw new Error('Thiếu tên model để benchmark.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(5000, Number(timeoutMs) || 120000));
  const startedAt = performance.now();

  try {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: target,
        messages: Array.isArray(messages) ? messages : [],
        stream: true,
        options: options && typeof options === 'object' ? options : {}
      }),
      signal: controller.signal
    });

    if (!res.ok || !res.body) {
      let detail = `HTTP ${res.status}`;
      try {
        const txt = await res.text();
        if (txt) detail = `${detail}: ${txt.slice(0, 220)}`;
      } catch {}
      throw new Error(`Benchmark model "${target}" lỗi (${detail})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let content = '';
    let thinking = '';
    let firstTokenAt = null;
    let finalStats = null;

    const processLine = (line) => {
      if (!line || !line.trim()) return;
      let j = null;
      try {
        j = JSON.parse(line);
      } catch {
        return;
      }
      if (j.error) {
        throw new Error(`Ollama trả lỗi khi benchmark "${target}": ${j.error}`);
      }
      const chunkContent = typeof j.message?.content === 'string' ? j.message.content : '';
      const chunkThinking = typeof j.message?.thinking === 'string' ? j.message.thinking : '';
      if (firstTokenAt === null && (chunkContent.length > 0 || chunkThinking.length > 0)) {
        firstTokenAt = performance.now();
      }
      if (chunkContent) content += chunkContent;
      if (chunkThinking) thinking += chunkThinking;
      if (j.done === true) {
        finalStats = j;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) processLine(line);
    }
    buf += decoder.decode();
    if (buf.trim()) processLine(buf);

    const finishedAt = performance.now();
    const wallMs = Math.max(1, Math.round(finishedAt - startedAt));
    const ttftMs = firstTokenAt !== null ? Math.max(1, Math.round(firstTokenAt - startedAt)) : wallMs;
    const loadMs = Math.round((Number(finalStats?.load_duration) || 0) / 1e6);
    const totalDurationMs = finalStats?.total_duration
      ? Math.round(Number(finalStats.total_duration) / 1e6)
      : wallMs;
    const warmTtftMs = Math.max(0, Math.round(ttftMs - loadMs));

    const promptEvalCount = Number(finalStats?.prompt_eval_count) || 0;
    const promptEvalSec = (Number(finalStats?.prompt_eval_duration) || 0) / 1e9;
    const promptTokensPerSec =
      promptEvalSec > 0 && promptEvalCount > 0
        ? Math.round((promptEvalCount / promptEvalSec) * 10) / 10
        : 0;

    const evalCount = Number(finalStats?.eval_count) || 0;
    const evalSec = (Number(finalStats?.eval_duration) || 0) / 1e9;
    let tokensPerSec = 0;
    if (evalSec > 0 && evalCount > 0) {
      tokensPerSec = Math.round((evalCount / evalSec) * 10) / 10;
    } else if (evalCount > 0 && wallMs > loadMs) {
      tokensPerSec = Math.round((evalCount / ((wallMs - loadMs) / 1000)) * 10) / 10;
    }

    return {
      ok: true,
      model: target,
      content,
      thinking,
      wallMs,
      ttftMs,
      warmTtftMs,
      loadMs,
      promptEvalCount,
      promptTokensPerSec,
      evalCount,
      tokensPerSec,
      totalDurationMs
    };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveLocalBlobPath(digest, extraModelDirs = []) {
  const clean = String(digest || '').trim().toLowerCase();
  if (!SHA256_DIGEST_RE.test(clean)) return null;
  const hex = clean.slice('sha256:'.length);
  const blobFileName = `sha256-${hex}`;
  const roots = getCandidateOllamaModelRoots(extraModelDirs);

  for (const root of roots) {
    const blobsDir = path.resolve(root, 'blobs');
    const candidate = path.resolve(blobsDir, blobFileName);
    if (!candidate.startsWith(blobsDir + path.sep)) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return null;
}

function parseModelNameParts(modelName) {
  const raw = String(modelName || '').trim();
  const lastColon = raw.lastIndexOf(':');
  const lastSlash = raw.lastIndexOf('/');
  const hasTag = lastColon > lastSlash;
  const namePart = hasTag ? raw.slice(0, lastColon) : raw;
  const tag = hasTag ? raw.slice(lastColon + 1) : 'latest';
  const segs = namePart.split('/').filter(Boolean);

  if (segs.length === 1) {
    return { registries: ['ollama.com', 'registry.ollama.ai'], namespace: 'library', repo: segs[0], tag };
  }
  if (segs.length === 2) {
    return { registries: ['ollama.com', 'registry.ollama.ai'], namespace: segs[0], repo: segs[1], tag };
  }
  return {
    registries: [segs[0]],
    namespace: segs[1],
    repo: segs.slice(2).join('/'),
    tag
  };
}

function isSafePathInside(rootDir, targetPath) {
  const normRoot = path.resolve(rootDir);
  const normTarget = path.resolve(targetPath);
  if (process.platform === 'win32') {
    return normTarget.toLowerCase().startsWith((normRoot + path.sep).toLowerCase());
  }
  return normTarget.startsWith(normRoot + path.sep);
}

export async function inspectLocalOllamaModelBlobs(ollamaUrl, modelName, extraModelDirs = []) {
  const target = String(modelName || '').trim();
  if (!target) throw new Error('Thiếu tên model cần kiểm tra blobs.');

  const showData = await showOllamaModel(ollamaUrl, target);
  const modelfile = String(showData.modelfile || '');

  // 1. Extract candidate roots & direct blob paths from `FROM ...` lines (supports spaces in Windows paths!)
  const fromRoots = [];
  const fromBlobs = [];
  const fromRe = /^FROM\s+(.+)$/gmi;
  let match;
  while ((match = fromRe.exec(modelfile)) !== null) {
    let fromVal = match[1].trim();
    if (
      (fromVal.startsWith('"') && fromVal.endsWith('"')) ||
      (fromVal.startsWith("'") && fromVal.endsWith("'"))
    ) {
      fromVal = fromVal.slice(1, -1).trim();
    }
    const blobMatch = fromVal.match(/^(.+?)[/\\]blobs[/\\]sha256-([a-f0-9]{64})$/i);
    if (blobMatch) {
      const derivedRoot = blobMatch[1].trim();
      const digest = `sha256:${blobMatch[2].toLowerCase()}`;
      if (derivedRoot) fromRoots.push(derivedRoot);
      fromBlobs.push({ digest, filePath: fromVal });
    }
  }

  const candidateRoots = getCandidateOllamaModelRoots([...fromRoots, ...(Array.isArray(extraModelDirs) ? extraModelDirs : [])]);
  const blobMap = new Map(); // digest -> { digest, fileName, mediaType, size, filePath }
  let discoveredRoot = fromRoots[0] ? path.resolve(fromRoots[0]) : '';

  // 2. Inspect manifest files (manifests-v2 & manifests) to preserve projector/adapter & original GGUF file names
  const parts = parseModelNameParts(target);
  const manifestCandidates = [];
  for (const root of candidateRoots) {
    for (const reg of parts.registries) {
      manifestCandidates.push({
        root,
        manifestPath: path.resolve(root, 'manifests-v2', reg, parts.namespace, parts.repo, parts.tag)
      });
      manifestCandidates.push({
        root,
        manifestPath: path.resolve(root, 'manifests', reg, parts.namespace, parts.repo, parts.tag)
      });
    }
  }

  for (const cand of manifestCandidates) {
    if (!isSafePathInside(cand.root, cand.manifestPath)) continue;
    try {
      if (!fs.existsSync(cand.manifestPath) || !fs.statSync(cand.manifestPath).isFile()) continue;
      const manifest = JSON.parse(fs.readFileSync(cand.manifestPath, 'utf8'));
      const layers = Array.isArray(manifest?.layers) ? manifest.layers : [];
      let foundInManifest = false;

      for (const layer of layers) {
        const mediaType = String(layer?.mediaType || '').toLowerCase();
        const digest = String(layer?.digest || '').trim().toLowerCase();
        if (!SHA256_DIGEST_RE.test(digest)) continue;

        const fromHint = layer?.from ? path.basename(String(layer.from)) : '';
        const isWeightLayer =
          mediaType.includes('model') ||
          mediaType.includes('projector') ||
          mediaType.includes('adapter') ||
          /\.(gguf|safetensors|bin)$/i.test(fromHint);
        const isConfigMetaLayer =
          mediaType.includes('template') ||
          mediaType.includes('params') ||
          mediaType.includes('system') ||
          mediaType.includes('license') ||
          mediaType.includes('messages');
        if (!isWeightLayer || isConfigMetaLayer) continue;

        const hex = digest.slice('sha256:'.length);
        const expectedPath = path.resolve(cand.root, 'blobs', `sha256-${hex}`);
        let blobPath = null;
        if (isSafePathInside(path.resolve(cand.root, 'blobs'), expectedPath) && fs.existsSync(expectedPath)) {
          blobPath = expectedPath;
        } else {
          blobPath = resolveLocalBlobPath(digest, candidateRoots);
        }
        if (!blobPath) continue;

        const stat = fs.statSync(blobPath);
        if (!stat.isFile()) continue;

        let fileName = fromHint;
        if (!fileName) {
          if (mediaType.includes('projector')) fileName = 'mmproj.gguf';
          else if (mediaType.includes('adapter')) fileName = 'adapter.gguf';
          else fileName = 'model.gguf';
        }

        if (!blobMap.has(digest)) {
          blobMap.set(digest, {
            digest,
            fileName,
            mediaType: layer.mediaType || 'application/vnd.ollama.image.model',
            size: stat.size,
            filePath: blobPath
          });
          foundInManifest = true;
        }
      }

      if (foundInManifest) {
        discoveredRoot = cand.root;
        break;
      }
    } catch {
      // Try next candidate manifest path
    }
  }

  // 3. Merge any direct FROM blob paths not already captured from manifest
  for (const fb of fromBlobs) {
    if (!SHA256_DIGEST_RE.test(fb.digest) || blobMap.has(fb.digest)) continue;
    let blobPath = null;
    try {
      if (fb.filePath && fs.existsSync(fb.filePath) && fs.statSync(fb.filePath).isFile()) {
        blobPath = path.resolve(fb.filePath);
      }
    } catch {}
    if (!blobPath) {
      blobPath = resolveLocalBlobPath(fb.digest, candidateRoots);
    }
    if (!blobPath) continue;

    const stat = fs.statSync(blobPath);
    const idx = blobMap.size;
    blobMap.set(fb.digest, {
      digest: fb.digest,
      fileName: idx === 0 ? 'model.gguf' : `blob-${idx}.gguf`,
      mediaType: idx === 0 ? 'application/vnd.ollama.image.model' : 'application/vnd.ollama.image.projector',
      size: stat.size,
      filePath: blobPath
    });
    if (!discoveredRoot) {
      discoveredRoot = path.dirname(path.dirname(blobPath));
    }
  }

  // Ensure unique fileNames for Ollama's `/api/create` `files` object
  const usedNames = new Set();
  const blobs = [];
  for (const b of blobMap.values()) {
    let fname = String(b.fileName || 'model.gguf').replace(/[\\/]/g, '_');
    if (usedNames.has(fname)) {
      const ext = path.extname(fname) || '.gguf';
      const stem = path.basename(fname, ext);
      let suffix = 2;
      while (usedNames.has(`${stem}-${suffix}${ext}`)) suffix++;
      fname = `${stem}-${suffix}${ext}`;
    }
    usedNames.add(fname);
    blobs.push({ ...b, fileName: fname });
  }

  if (blobs.length === 0) {
    throw new Error(`Không tìm thấy file blob (GGUF) cục bộ cho model "${target}". Hãy kiểm tra biến môi trường OLLAMA_MODELS.`);
  }

  const totalBytes = blobs.reduce((sum, b) => sum + (Number(b.size) || 0), 0);
  return {
    model: target,
    blobs,
    totalBytes,
    template: typeof showData.template === 'string' ? showData.template : '',
    system: typeof showData.system === 'string' ? showData.system : '',
    parameters: parseOllamaParameters(showData.parameters),
    rawParameters: typeof showData.parameters === 'string' ? showData.parameters : '',
    license: typeof showData.license === 'string' ? showData.license : '',
    details: showData.details || {},
    capabilities: Array.isArray(showData.capabilities) ? showData.capabilities : [],
    modelsRoot: discoveredRoot
  };
}

// =========================================================
// Strata AI Local Engine (:11435) Detection, Launch & Speed Comparison
// =========================================================
export const DEFAULT_STRATA_URL = 'http://127.0.0.1:11435';

function normalizeStrataBaseUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return DEFAULT_STRATA_URL;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(withProto);
    if (u.hostname === '0.0.0.0' || u.hostname === '::' || u.hostname === '[::]') {
      u.hostname = '127.0.0.1';
    }
    const cleanPath = u.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
    u.pathname = cleanPath || '/';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return withProto.replace(/\/+$/, '').replace(/\/v1$/i, '');
  }
}

export function getStrataCandidateUrls(strataUrl) {
  const configured = normalizeStrataBaseUrl(strataUrl || process.env.STRATA_URL || process.env.STRATA_HOST || DEFAULT_STRATA_URL);
  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    return [configured];
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const rawInput = String(strataUrl || '').trim();
  if ((rawInput && port !== '11435') || !isLocalOllamaHostname(parsed.hostname)) {
    return [configured];
  }

  const candidates = [configured];
  const add = (url) => {
    const norm = normalizeStrataBaseUrl(url);
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  };
  add('http://127.0.0.1:11435');
  add('http://localhost:11435');
  return candidates;
}

let cachedStrataApiKey = { at: 0, key: '' };

export async function getStrataLocalApiKey(force = false) {
  const now = Date.now();
  if (!force && cachedStrataApiKey.key && now - cachedStrataApiKey.at < 60000) {
    return cachedStrataApiKey.key;
  }
  const env = getEnhancedEnv();
  const binPath = findExecutableInPath('strata', env);
  if (!binPath) return '';
  try {
    const { stdout } = await execFileAsync(binPath, ['launch', '--show-key'], {
      timeout: 2500,
      windowsHide: true,
      env
    });
    const raw = String(stdout || '').trim();
    const tokMatch = raw.match(/(sk-strata-[A-Za-z0-9._-]+)/);
    const key = tokMatch ? tokMatch[1] : (raw.split(/\s+/).find((x) => x.startsWith('sk-')) || '');
    if (key) {
      cachedStrataApiKey = { at: now, key };
    }
    return key;
  } catch {
    return '';
  }
}

async function probeLinuxStrataServiceStatus() {
  if (process.platform !== 'linux') {
    return { serviceActive: false, starting: false, statusDetail: '' };
  }
  const env = getEnhancedEnv();
  try {
    const { stdout } = await execFileAsync('systemctl', ['--user', 'show', '-p', 'ActiveState', '--value', 'strata'], { timeout: 1500, env });
    const st = String(stdout || '').trim().toLowerCase();
    if (st !== 'active' && st !== 'activating') {
      return { serviceActive: false, starting: false, statusDetail: '' };
    }
    let statusDetail = '';
    try {
      const { stdout: jOut } = await execFileAsync(
        'journalctl',
        ['--user', '-u', 'strata.service', '-n', '3', '--no-pager', '-o', 'cat'],
        { timeout: 1500, env }
      );
      const lines = String(jOut || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        statusDetail = lines[lines.length - 1].slice(0, 180);
      }
    } catch {}
    return { serviceActive: true, starting: true, statusDetail };
  } catch {
    return { serviceActive: false, starting: false, statusDetail: '' };
  }
}

export async function getStrataDetails(strataUrl = DEFAULT_STRATA_URL, { apiKey = '', timeoutMs = 3500 } = {}) {
  const env = getEnhancedEnv();
  const binPath = findExecutableInPath('strata', env);
  const installed = Boolean(binPath);
  const candidates = getStrataCandidateUrls(strataUrl);
  let effectiveKey = String(apiKey || '').trim();
  if (!effectiveKey && installed) {
    try {
      const u0 = new URL(candidates[0] || DEFAULT_STRATA_URL);
      if (isLocalOllamaHostname(u0.hostname)) {
        effectiveKey = await getStrataLocalApiKey();
      }
    } catch {}
  }
  const headers = {};
  if (effectiveKey) headers.Authorization = `Bearer ${effectiveKey}`;

  for (const base of candidates) {
    const started = performance.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        res = await fetch(`${base}/v1/models`, { headers, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      const latencyMs = Math.max(1, Math.round(performance.now() - started));

      if (res.ok) {
        const payload = await res.json().catch(() => ({}));
        const rawList = Array.isArray(payload.data)
          ? payload.data
          : (Array.isArray(payload.models) ? payload.models : []);
        const models = rawList
          .map((m) => {
            const name = String(m?.id || m?.name || '').trim();
            if (!name) return null;
            return {
              name,
              id: name,
              ownedBy: m?.owned_by || 'strata',
              loaded: true
            };
          })
          .filter(Boolean);
        const activeModel = models[0]?.name || 'auto';
        return {
          available: true,
          installed: true,
          starting: false,
          serviceActive: true,
          statusDetail: '',
          binPath: binPath || null,
          baseUrl: base,
          apiBaseUrl: `${base}/v1`,
          models,
          loadedModels: models.map((m) => ({ name: m.name, vramGb: 0 })),
          activeModel,
          latencyMs,
          authRequired: false
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          available: true,
          installed: true,
          starting: false,
          serviceActive: true,
          statusDetail: '',
          binPath: binPath || null,
          baseUrl: base,
          apiBaseUrl: `${base}/v1`,
          models: [],
          loadedModels: [],
          activeModel: 'auto',
          latencyMs,
          authRequired: true
        };
      }
    } catch {
      // try health endpoint on same base or next candidate
    }

    try {
      const hStart = performance.now();
      const hRes = await fetchWithTimeout(`${base}/health`, Math.min(2000, timeoutMs));
      if (hRes && hRes.ok) {
        return {
          available: true,
          installed: true,
          starting: false,
          serviceActive: true,
          statusDetail: '',
          binPath: binPath || null,
          baseUrl: base,
          apiBaseUrl: `${base}/v1`,
          models: [],
          loadedModels: [],
          activeModel: 'auto',
          latencyMs: Math.max(1, Math.round(performance.now() - hStart)),
          authRequired: false
        };
      }
    } catch {}
  }

  let svc = { serviceActive: false, starting: false, statusDetail: '' };
  try {
    const u = new URL(candidates[0] || DEFAULT_STRATA_URL);
    if (installed && isLocalOllamaHostname(u.hostname) && (u.port || '11435') === '11435') {
      svc = await probeLinuxStrataServiceStatus();
    }
  } catch {}

  return {
    available: false,
    installed,
    starting: Boolean(svc.starting),
    serviceActive: Boolean(svc.serviceActive),
    statusDetail: svc.statusDetail || '',
    binPath: binPath || null,
    baseUrl: candidates[0] || DEFAULT_STRATA_URL,
    apiBaseUrl: `${candidates[0] || DEFAULT_STRATA_URL}/v1`,
    models: [],
    loadedModels: [],
    activeModel: '',
    latencyMs: null,
    authRequired: false
  };
}

export function buildStrataLaunchArgs({
  port = 11435,
  access = 'lan',
  gpuIds = '',
  gpuCount = 1,
  extraArgs = ''
} = {}) {
  const cleanPortNum = Math.round(Number(port) || 11435);
  const cleanPort = (Number.isFinite(cleanPortNum) && cleanPortNum >= 1025 && cleanPortNum <= 65535 && cleanPortNum !== 11434)
    ? cleanPortNum
    : 11435;
  const cleanAccess = String(access || 'lan').trim().toLowerCase() === 'local' ? 'local' : 'lan';
  const args = ['launch', '--access', cleanAccess, '--port', String(cleanPort), '--no-tui'];

  const cleanGpu = String(gpuIds || '').trim().toLowerCase().replace(/\s+/g, '');
  if (cleanGpu === 'all') {
    if (Number(gpuCount) > 1) {
      args.push('--gpu', Array.from({ length: Number(gpuCount) }, (_, i) => String(i)).join(','));
    }
  } else if (/^\d+(,\d+)*$/.test(cleanGpu)) {
    args.push('--gpu', cleanGpu);
  }

  const safeExtra = sanitizeSafeExtraArgs(extraArgs);
  for (const tok of safeExtra) {
    args.push(tok);
  }
  return args;
}

export async function updateLinuxStrataServiceUnit({
  binPath = '',
  port = 11435,
  access = 'lan',
  gpuIds = '',
  gpuCount = 1,
  extraArgs = '',
  execFn = execFileAsync
} = {}) {
  if (process.platform !== 'linux') {
    return { ok: false, skipped: true };
  }
  const env = getEnhancedEnv();
  const resolvedBin = binPath || findExecutableInPath('strata', env);
  if (!resolvedBin) {
    return { ok: false, error: 'Chưa tìm thấy lệnh strata.' };
  }
  const args = buildStrataLaunchArgs({ port, access, gpuIds, gpuCount, extraArgs });
  const serviceDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const unitPath = path.join(serviceDir, 'strata.service');
  const cleanPort = args[args.indexOf('--port') + 1] || '11435';
  const unitContent = [
    '[Unit]',
    `Description=Strata AI Local Inference Service (TunLink Port ${cleanPort})`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=oneshot',
    'RemainAfterExit=yes',
    'TimeoutStartSec=900',
    'KillMode=control-group',
    `ExecStart=${resolvedBin} ${args.join(' ')}`,
    `ExecStop=${resolvedBin} launch --stop`,
    `Environment=PATH=${path.join(os.homedir(), '.local', 'bin')}:${path.join(os.homedir(), '.strata', 'bin')}:/usr/local/bin:/usr/bin:/bin`,
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n');

  try {
    fs.mkdirSync(serviceDir, { recursive: true });
    fs.writeFileSync(unitPath, unitContent, 'utf8');
    await execFn('systemctl', ['--user', 'daemon-reload'], { timeout: 4000, env }).catch(() => {});
    return { ok: true, unitPath, args };
  } catch (err) {
    return { ok: false, error: err.message, args };
  }
}

export async function startLocalStrata(strataUrl = DEFAULT_STRATA_URL, { strataConfig = null, gpuCount = 1 } = {}) {
  const current = await getStrataDetails(strataUrl);
  if (current.available) {
    return {
      ok: true,
      message: `Strata AI đang chạy tại ${current.baseUrl} (${current.models.length} model).`,
      strata: current
    };
  }
  if (current.starting) {
    return {
      ok: true,
      starting: true,
      message: `⏳ Strata đang khởi động / tải model trên nền: ${current.statusDetail || 'đang chuẩn bị...'}`,
      strata: current
    };
  }

  const env = getEnhancedEnv();
  const binPath = findExecutableInPath('strata', env);
  if (!binPath) {
    return { ok: false, error: 'Chưa tìm thấy lệnh `strata`. Hãy chạy scripts/setup-strata.sh để cài đặt.' };
  }

  let urlPort = '11435';
  try {
    urlPort = new URL(normalizeStrataBaseUrl(strataUrl)).port || '11435';
  } catch {}
  const effPort = Number(strataConfig?.port) || Number(urlPort) || 11435;
  const effAccess = strataConfig?.access || 'lan';
  const effGpuIds = strataConfig?.gpuIds || '';
  const effExtra = strataConfig?.extraArgs || '';
  const launchArgs = buildStrataLaunchArgs({
    port: effPort,
    access: effAccess,
    gpuIds: effGpuIds,
    gpuCount,
    extraArgs: effExtra
  });

  if (process.platform === 'linux') {
    if (strataConfig) {
      await updateLinuxStrataServiceUnit({
        binPath,
        port: effPort,
        access: effAccess,
        gpuIds: effGpuIds,
        gpuCount,
        extraArgs: effExtra
      }).catch(() => {});
    }
    let usedSystemd = false;
    try {
      await execFileAsync('systemctl', ['--user', 'start', '--no-block', 'strata'], { timeout: 8000, env });
      usedSystemd = true;
    } catch {}
    if (!usedSystemd) {
      try {
        spawn(binPath, launchArgs, {
          detached: true,
          stdio: 'ignore',
          env
        }).unref();
      } catch {}
    }
  } else {
    try {
      spawn(binPath, launchArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env
      }).unref();
    } catch {}
  }

  let lastCheck = current;
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 700));
    lastCheck = await getStrataDetails(strataUrl);
    if (lastCheck.available) {
      return {
        ok: true,
        message: `Đã bật Strata AI thành công tại ${lastCheck.baseUrl}!`,
        strata: lastCheck
      };
    }
  }

  if (lastCheck?.starting) {
    return {
      ok: true,
      starting: true,
      message: `⏳ Strata đang khởi động & nạp model vào RAM/VRAM trên nền (mất 1–3 phút)${lastCheck.statusDetail ? `: ${lastCheck.statusDetail}` : '...'}`,
      strata: lastCheck
    };
  }

  return { ok: false, error: `Đã gửi lệnh khởi động Strata nhưng chưa kết nối được tới cổng ${effPort}.` };
}

export async function stopLocalOllama(
  ollamaUrl = 'http://127.0.0.1:11434',
  {
    sudoPassword = '',
    disableAutostart = false,
    execFn = execFileAsync,
    adminRunner = runLinuxAdminCommand,
    probeFn = getOllamaDetails
  } = {}
) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const unloaded = await unloadOllamaModel(base).catch(() => ({ unloaded: [] }));
  const env = getEnhancedEnv();
  let adminRes = null;
  if (process.platform === 'linux') {
    const userAction = disableAutostart ? ['--user', 'disable', '--now', 'ollama'] : ['--user', 'stop', 'ollama'];
    await execFn('systemctl', userAction, { timeout: 3000, env }).catch(() => {});
    await execFn('pkill', ['-f', 'ollama serve'], { timeout: 2500, env }).catch(() => {});

    const mid = await probeFn(base).catch(() => ({ available: false }));
    let sysActive = false;
    try {
      const { stdout } = await execFn('systemctl', ['is-active', 'ollama'], { timeout: 2000, env });
      sysActive = String(stdout || '').trim().toLowerCase() === 'active';
    } catch {}

    if (mid?.available || sysActive) {
      const sysCmd = disableAutostart
        ? 'systemctl disable --now ollama 2>/dev/null || systemctl stop ollama 2>/dev/null || true; pkill -f "ollama serve" 2>/dev/null || true'
        : 'systemctl stop ollama 2>/dev/null || true; pkill -f "ollama serve" 2>/dev/null || true';
      adminRes = await adminRunner(sysCmd, sudoPassword, 10000).catch((err) => ({
        ok: false,
        needsSudoPassword: Boolean(err?.needsSudoPassword),
        error: err?.message || 'Lỗi dừng Ollama hệ thống.'
      }));
    }
  } else if (process.platform === 'darwin') {
    await execFn('pkill', ['-f', 'ollama serve'], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'win32') {
    await execFn('taskkill', ['/IM', 'ollama.exe', '/F'], { timeout: 3500, windowsHide: true, env }).catch(() => {});
  }

  let after = { available: false, models: [], loadedModels: [] };
  for (let i = 0; i < 4; i++) {
    after = await probeFn(base).catch(() => ({ available: false, models: [], loadedModels: [] }));
    if (!after.available) break;
    if (i < 3) await new Promise((r) => setTimeout(r, 350));
  }

  const stillRunning = Boolean(after.available);
  const needsSudoPassword = Boolean(stillRunning && adminRes?.needsSudoPassword);
  return {
    ok: !stillRunning,
    stopped: !stillRunning,
    stillRunning,
    needsSudoPassword,
    error: stillRunning
      ? (adminRes?.error || 'Ollama (:11434) vẫn đang chạy ở quyền hệ thống — cần mật khẩu sudo để tắt hẳn.')
      : '',
    unloaded: unloaded?.unloaded || [],
    ollama: after
  };
}

export async function syncLocalEngineAutostart({
  engine = 'auto',
  platform = process.platform,
  sudoPassword = '',
  execFn = execFileAsync,
  adminRunner = runLinuxAdminCommand
} = {}) {
  const target = String(engine || 'auto').trim().toLowerCase();
  const env = getEnhancedEnv();
  const actions = [];
  const runSystemOllamaUnit = async (op) => {
    try {
      await execFn('sudo', ['-n', 'systemctl', op, 'ollama'], { timeout: 3000, env });
    } catch {
      if (execFn === execFileAsync && (sudoPassword || getEffectiveSudoPassword().password)) {
        await adminRunner(`systemctl ${op} ollama 2>/dev/null || true`, sudoPassword, 6000).catch(() => {});
      }
    }
  };

  if (platform === 'linux') {
    if (target === 'strata') {
      try {
        await execFn('systemctl', ['--user', 'enable', 'strata.service'], { timeout: 4000, env });
        actions.push('Bật tự khởi động Strata (strata.service)');
      } catch {}
      await execFn('systemctl', ['--user', 'disable', 'basalt.service'], { timeout: 4000, env }).catch(() => {});
      await execFn('systemctl', ['--user', 'disable', 'magnitude.service'], { timeout: 4000, env }).catch(() => {});
      await execFn('systemctl', ['--user', 'disable', 'ollama'], { timeout: 3000, env }).catch(() => {});
      await runSystemOllamaUnit('disable');
    } else if (target === 'basalt') {
      try {
        await execFn('systemctl', ['--user', 'enable', 'basalt.service'], { timeout: 4000, env });
        actions.push('Bật tự khởi động Basalt (basalt.service)');
      } catch {}
      await execFn('systemctl', ['--user', 'disable', 'strata.service'], { timeout: 4000, env }).catch(() => {});
      await execFn('systemctl', ['--user', 'disable', 'magnitude.service'], { timeout: 4000, env }).catch(() => {});
      await execFn('systemctl', ['--user', 'disable', 'ollama'], { timeout: 3000, env }).catch(() => {});
      await runSystemOllamaUnit('disable');
    } else if (target === 'magnitude') {
      try {
        await execFn('systemctl', ['--user', 'enable', 'magnitude.service'], { timeout: 4000, env });
        actions.push('Bật tự khởi động Magnitude (magnitude.service)');
      } catch {}
      await execFn('systemctl', ['--user', 'disable', 'strata.service'], { timeout: 4000, env }).catch(() => {});
      await execFn('systemctl', ['--user', 'disable', 'basalt.service'], { timeout: 4000, env }).catch(() => {});
      await execFn('systemctl', ['--user', 'disable', 'ollama'], { timeout: 3000, env }).catch(() => {});
      await runSystemOllamaUnit('disable');
    } else {
      // Never leave Strata, Basalt, or Magnitude auto-starting at boot unless the user explicitly selected it
      try {
        await execFn('systemctl', ['--user', 'disable', 'strata.service'], { timeout: 4000, env });
        actions.push('Đã tắt tự khởi động Strata khi mở máy');
      } catch {}
      try {
        await execFn('systemctl', ['--user', 'disable', 'basalt.service'], { timeout: 4000, env });
        actions.push('Đã tắt tự khởi động Basalt khi mở máy');
      } catch {}
      try {
        await execFn('systemctl', ['--user', 'disable', 'magnitude.service'], { timeout: 4000, env });
        actions.push('Đã tắt tự khởi động Magnitude khi mở máy');
      } catch {}
      if (target === 'ollama') {
        await execFn('systemctl', ['--user', 'enable', 'ollama'], { timeout: 3000, env }).catch(() => {});
        await runSystemOllamaUnit('enable');
      } else if (target === 'none') {
        await execFn('systemctl', ['--user', 'disable', 'ollama'], { timeout: 3000, env }).catch(() => {});
        await runSystemOllamaUnit('disable');
      }
    }
  }

  return { ok: true, engine: target, actions };
}

// Enable/disable auto-start for ONE engine without touching the others.
// Used by the per-engine On/Off switches so several engines can stay enabled
// together (parallel mode) and keep their state across reboots.
export async function setLocalEngineAutostart(
  engine,
  enabled,
  { platform = process.platform, sudoPassword = '', execFn = execFileAsync, adminRunner = runLinuxAdminCommand } = {}
) {
  const target = String(engine || '').trim().toLowerCase();
  if (!['ollama', 'strata', 'basalt', 'magnitude'].includes(target)) {
    return { ok: false, error: `Động cơ không hợp lệ: ${target}` };
  }
  if (platform !== 'linux') return { ok: true, skipped: true, engine: target, enabled: Boolean(enabled) };
  const env = getEnhancedEnv();
  const verb = enabled ? 'enable' : 'disable';
  const actions = [];
  if (target === 'ollama') {
    await execFn('systemctl', ['--user', verb, 'ollama'], { timeout: 4000, env }).catch(() => {});
    try {
      await execFn('sudo', ['-n', 'systemctl', verb, 'ollama'], { timeout: 3500, env });
    } catch {
      if (sudoPassword || getEffectiveSudoPassword().password) {
        await adminRunner(`systemctl ${verb} ollama 2>/dev/null || true`, sudoPassword, 6000).catch(() => {});
      }
    }
    actions.push(`${enabled ? 'Bật' : 'Tắt'} tự khởi động Ollama`);
    return { ok: true, engine: target, enabled: Boolean(enabled), actions };
  }
  const unit = target === 'strata' ? 'strata.service' : target === 'basalt' ? 'basalt.service' : 'magnitude.service';
  await execFn('systemctl', ['--user', verb, unit], { timeout: 4000, env }).catch(() => {});
  actions.push(`${enabled ? 'Bật' : 'Tắt'} tự khởi động ${target}`);
  return { ok: true, engine: target, enabled: Boolean(enabled), actions };
}

export async function stopLocalStrata(strataUrl = DEFAULT_STRATA_URL, { disableAutostart = false } = {}) {
  let port = '11435';
  try {
    port = new URL(normalizeStrataBaseUrl(strataUrl)).port || '11435';
  } catch {}
  const env = getEnhancedEnv();
  const binPath = findExecutableInPath('strata', env);

  if (binPath) {
    await execFileAsync(binPath, ['launch', '--stop'], { timeout: 10000, windowsHide: true, env }).catch(() => {});
  }
  if (process.platform === 'linux') {
    if (disableAutostart) {
      await execFileAsync('systemctl', ['--user', 'disable', '--now', 'strata.service'], { timeout: 5000, env }).catch(() => {});
    } else {
      await execFileAsync('systemctl', ['--user', 'stop', 'strata'], { timeout: 5000, env }).catch(() => {});
    }
    await execFileAsync('pkill', ['-f', `strata.*--port[= ]${port}`], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'darwin') {
    await execFileAsync('pkill', ['-f', `strata.*--port[= ]${port}`], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/IM', 'strata.exe', '/F'], { timeout: 4000, windowsHide: true, env }).catch(() => {});
  }

  await new Promise((r) => setTimeout(r, 400));
  const after = await getStrataDetails(strataUrl).catch(() => ({ available: false, installed: false, models: [] }));
  return {
    ok: !after.available,
    strata: after,
    message: after.available
      ? `Chưa dừng được Strata trên cổng ${port}.`
      : `Đã dừng Strata AI (:${port}) và giải phóng RAM/VRAM.`
  };
}

// =========================================================
// Basalt Local AI Engine (:11436) — NVIDIA Blackwell NVFP4 MoE
// =========================================================
export const DEFAULT_BASALT_URL = 'http://127.0.0.1:11436';

export function getBasaltInstallDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'TunLink', 'basalt');
  }
  return path.join(os.homedir(), '.local', 'share', 'tunlink-basalt');
}

export function findBasaltBinary(env = getEnhancedEnv()) {
  const fromPath = findExecutableInPath('basalt', env);
  if (fromPath) return fromPath;
  const installDir = getBasaltInstallDir();
  const exeName = process.platform === 'win32' ? 'basalt.exe' : 'basalt';
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', exeName),
    path.join(installDir, 'bin', exeName),
    path.join(installDir, exeName)
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

function readBasaltInstalledVersion(binPath) {
  const dirs = [getBasaltInstallDir()];
  if (binPath) {
    dirs.unshift(path.dirname(binPath), path.resolve(path.dirname(binPath), '..'));
  }
  for (const d of dirs) {
    try {
      const vf = path.join(d, '.basalt-version');
      if (fs.existsSync(vf)) {
        const raw = fs.readFileSync(vf, 'utf8').trim().replace(/^v/i, '');
        if (raw) return raw;
      }
    } catch {}
  }
  return '';
}

export function normalizeBasaltBaseUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return DEFAULT_BASALT_URL;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(withProto);
    if (u.hostname === '0.0.0.0' || u.hostname === '::' || u.hostname === '[::]') {
      u.hostname = '127.0.0.1';
    }
    const cleanPath = u.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
    u.pathname = cleanPath || '/';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return withProto.replace(/\/+$/, '').replace(/\/v1$/i, '');
  }
}

export function getBasaltCandidateUrls(basaltUrl) {
  const configured = normalizeBasaltBaseUrl(basaltUrl || process.env.BASALT_URL || DEFAULT_BASALT_URL);
  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    return [configured];
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const rawInput = String(basaltUrl || '').trim();
  if ((rawInput && port !== '11436') || !isLocalOllamaHostname(parsed.hostname)) {
    return [configured];
  }
  const candidates = [configured];
  const add = (url) => {
    const norm = normalizeBasaltBaseUrl(url);
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  };
  add('http://127.0.0.1:11436');
  add('http://localhost:11436');
  add('http://127.0.0.1:8080');
  return candidates;
}

async function probeLinuxBasaltServiceStatus() {
  if (process.platform !== 'linux') {
    return { serviceActive: false, starting: false, statusDetail: '' };
  }
  const env = getEnhancedEnv();
  try {
    const { stdout } = await execFileAsync('systemctl', ['--user', 'show', '-p', 'ActiveState', '--value', 'basalt'], { timeout: 1500, env });
    const st = String(stdout || '').trim().toLowerCase();
    if (st !== 'active' && st !== 'activating') {
      return { serviceActive: false, starting: false, statusDetail: '' };
    }
    let statusDetail = '';
    try {
      const { stdout: jOut } = await execFileAsync(
        'journalctl',
        ['--user', '-u', 'basalt.service', '-n', '3', '--no-pager', '-o', 'cat'],
        { timeout: 1500, env }
      );
      const lines = String(jOut || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 0) statusDetail = lines[lines.length - 1].slice(0, 180);
    } catch {}
    return { serviceActive: true, starting: true, statusDetail };
  } catch {
    return { serviceActive: false, starting: false, statusDetail: '' };
  }
}

export async function getBasaltDetails(basaltUrl = DEFAULT_BASALT_URL, { apiKey = '', timeoutMs = 2800 } = {}) {
  const env = getEnhancedEnv();
  const binPath = findBasaltBinary(env);
  const installed = Boolean(binPath);
  let version = readBasaltInstalledVersion(binPath);
  if (!version && binPath) {
    try {
      const { stdout } = await execFileAsync(binPath, ['--version'], { timeout: 1800, windowsHide: true, env });
      const m = String(stdout || '').match(/v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/);
      if (m) version = m[1];
    } catch {}
  }

  const candidates = getBasaltCandidateUrls(basaltUrl);
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${String(apiKey).trim()}`;

  for (const base of candidates) {
    const probeTimeout = base.endsWith(':8080') ? Math.min(1100, timeoutMs) : timeoutMs;
    const started = performance.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), probeTimeout);
      let res;
      try {
        res = await fetch(`${base}/v1/models`, { headers, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      const latencyMs = Math.max(1, Math.round(performance.now() - started));

      if (res.ok) {
        const payload = await res.json().catch(() => ({}));
        const rawList = Array.isArray(payload.data)
          ? payload.data
          : (Array.isArray(payload.models) ? payload.models : []);
        // Guard against non-Basalt generic HTTP servers on :8080 (must have OpenAI object list or basalt header/models)
        if (base.endsWith(':8080') && !Array.isArray(payload.data) && !installed) {
          continue;
        }
        const models = rawList
          .map((m) => {
            const name = String(m?.id || m?.name || '').trim();
            if (!name) return null;
            return {
              name,
              id: name,
              ownedBy: m?.owned_by || 'basalt',
              loaded: true
            };
          })
          .filter(Boolean);
        return {
          available: true,
          installed: true,
          starting: false,
          serviceActive: true,
          statusDetail: '',
          binPath: binPath || null,
          version,
          baseUrl: base,
          apiBaseUrl: `${base}/v1`,
          models,
          loadedModels: models.map((m) => ({ name: m.name, vramGb: 0 })),
          activeModel: models[0]?.name || 'auto',
          latencyMs,
          authRequired: false
        };
      }
    } catch {}
  }

  let svc = { serviceActive: false, starting: false, statusDetail: '' };
  if (installed) {
    svc = await probeLinuxBasaltServiceStatus();
  }

  return {
    available: false,
    installed,
    starting: Boolean(svc.starting),
    serviceActive: Boolean(svc.serviceActive),
    statusDetail: svc.statusDetail || '',
    binPath: binPath || null,
    version,
    baseUrl: candidates[0] || DEFAULT_BASALT_URL,
    apiBaseUrl: `${candidates[0] || DEFAULT_BASALT_URL}/v1`,
    models: [],
    loadedModels: [],
    activeModel: '',
    latencyMs: null,
    authRequired: false
  };
}

export function ensureBasaltConfigFile({ port = 11436, access = 'lan', kvCache = 'bf16' } = {}) {
  const dir = getBasaltInstallDir();
  fs.mkdirSync(dir, { recursive: true });
  const cfgPath = path.join(dir, 'basalt_config.json');
  let existing = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
  } catch {
    existing = {};
  }
  const cleanPort = (Number.isFinite(Number(port)) && Number(port) >= 1025 && Number(port) <= 65535 && Number(port) !== 11434 && Number(port) !== 11435)
    ? Math.round(Number(port))
    : 11436;
  const host = String(access || 'lan').trim().toLowerCase() === 'local' ? '127.0.0.1' : '0.0.0.0';
  const merged = {
    ...existing,
    server: {
      ...((existing.server && typeof existing.server === 'object' && !Array.isArray(existing.server)) ? existing.server : {}),
      host,
      port: cleanPort
    }
  };
  if (kvCache && ['bf16', 'fp8', 'q8'].includes(String(kvCache).toLowerCase())) {
    merged.kv_cache = String(kvCache).toLowerCase();
  }
  atomicWriteFileSync(cfgPath, JSON.stringify(merged, null, 2), 'utf8');
  return { cfgPath, port: cleanPort, host };
}

export async function updateLinuxBasaltServiceUnit({
  binPath = '',
  port = 11436,
  access = 'lan',
  gpuIds = '',
  kvCache = 'bf16',
  extraArgs = '',
  execFn = execFileAsync
} = {}) {
  if (process.platform !== 'linux') return { ok: false, skipped: true };
  const env = getEnhancedEnv();
  const resolvedBin = binPath || findBasaltBinary(env);
  if (!resolvedBin) return { ok: false, error: 'Chưa tìm thấy lệnh basalt.' };

  const { cfgPath, port: cleanPort } = ensureBasaltConfigFile({ port, access, kvCache });
  const safeExtra = sanitizeSafeExtraArgs(extraArgs);
  const args = ['serve', '--config', cfgPath, ...safeExtra];
  const serviceDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const unitPath = path.join(serviceDir, 'basalt.service');
  const cleanGpu = String(gpuIds || '').trim().toLowerCase().replace(/\s+/g, '');
  const envLines = [
    `Environment=PATH=${path.dirname(resolvedBin)}:${path.join(os.homedir(), '.local', 'bin')}:/usr/local/bin:/usr/bin:/bin`
  ];
  if (/^\d+(,\d+)*$/.test(cleanGpu)) {
    envLines.push(`Environment=CUDA_VISIBLE_DEVICES=${cleanGpu}`);
  }
  const unitContent = [
    '[Unit]',
    `Description=Basalt AI Local Inference Service (TunLink Port ${cleanPort})`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${getBasaltInstallDir()}`,
    `ExecStart=${resolvedBin} ${args.join(' ')}`,
    'Restart=on-failure',
    'RestartSec=4',
    ...envLines,
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n');

  try {
    fs.mkdirSync(serviceDir, { recursive: true });
    fs.writeFileSync(unitPath, unitContent, 'utf8');
    await execFn('systemctl', ['--user', 'daemon-reload'], { timeout: 4000, env }).catch(() => {});
    return { ok: true, unitPath, args, cfgPath };
  } catch (err) {
    return { ok: false, error: err.message, args };
  }
}

export async function startLocalBasalt(basaltUrl = DEFAULT_BASALT_URL, { basaltConfig = null } = {}) {
  const current = await getBasaltDetails(basaltUrl);
  if (current.available) {
    return {
      ok: true,
      message: `Basalt AI đang chạy tại ${current.baseUrl} (${current.models.length} model).`,
      basalt: current
    };
  }
  const env = getEnhancedEnv();
  const binPath = findBasaltBinary(env);
  if (!binPath) {
    return { ok: false, error: 'Chưa cài đặt Basalt AI trên máy này. Hãy bấm "🪨 Cài Basalt AI" trước.' };
  }

  let urlPort = 11436;
  try {
    urlPort = Number(new URL(normalizeBasaltBaseUrl(basaltUrl)).port) || 11436;
  } catch {}
  const effPort = Number(basaltConfig?.port) || urlPort || 11436;
  const effAccess = basaltConfig?.access || 'lan';
  const effGpuIds = basaltConfig?.gpuIds || '';
  const effKv = basaltConfig?.kvCache || 'bf16';
  const effExtra = basaltConfig?.extraArgs || '';

  const { cfgPath } = ensureBasaltConfigFile({ port: effPort, access: effAccess, kvCache: effKv });
  const safeExtra = sanitizeSafeExtraArgs(effExtra);
  const serveArgs = ['serve', '--config', cfgPath, ...safeExtra];
  const childEnv = { ...env };
  const cleanGpu = String(effGpuIds || '').trim().toLowerCase().replace(/\s+/g, '');
  if (/^\d+(,\d+)*$/.test(cleanGpu)) {
    childEnv.CUDA_VISIBLE_DEVICES = cleanGpu;
  }

  if (process.platform === 'linux') {
    await updateLinuxBasaltServiceUnit({
      binPath,
      port: effPort,
      access: effAccess,
      gpuIds: effGpuIds,
      kvCache: effKv,
      extraArgs: effExtra
    }).catch(() => {});
    let usedSystemd = false;
    try {
      await execFileAsync('systemctl', ['--user', 'start', '--no-block', 'basalt'], { timeout: 6000, env: childEnv });
      usedSystemd = true;
    } catch {}
    if (!usedSystemd) {
      try {
        spawn(binPath, serveArgs, {
          cwd: getBasaltInstallDir(),
          detached: true,
          stdio: 'ignore',
          env: childEnv
        }).unref();
      } catch {}
    }
  } else {
    try {
      spawn(binPath, serveArgs, {
        cwd: getBasaltInstallDir(),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv
      }).unref();
    } catch {}
  }

  let lastCheck = current;
  for (let i = 0; i < 7; i++) {
    await new Promise((r) => setTimeout(r, 700));
    lastCheck = await getBasaltDetails(basaltUrl);
    if (lastCheck.available) {
      return {
        ok: true,
        message: `Đã bật Basalt AI thành công tại ${lastCheck.baseUrl}!`,
        basalt: lastCheck
      };
    }
  }
  if (lastCheck?.starting) {
    return {
      ok: true,
      starting: true,
      message: `⏳ Basalt đang khởi động tại :${effPort}${lastCheck.statusDetail ? `: ${lastCheck.statusDetail}` : '...'}`,
      basalt: lastCheck
    };
  }
  return {
    ok: false,
    error: `Đã gửi lệnh khởi động Basalt (:${effPort}) nhưng chưa kết nối được (lưu ý Basalt yêu cầu GPU NVIDIA Blackwell sm_120/sm_121).`
  };
}

export async function stopLocalBasalt(basaltUrl = DEFAULT_BASALT_URL, { disableAutostart = false } = {}) {
  let port = '11436';
  try {
    port = new URL(normalizeBasaltBaseUrl(basaltUrl)).port || '11436';
  } catch {}
  const env = getEnhancedEnv();
  if (process.platform === 'linux') {
    if (disableAutostart) {
      await execFileAsync('systemctl', ['--user', 'disable', '--now', 'basalt.service'], { timeout: 5000, env }).catch(() => {});
    } else {
      await execFileAsync('systemctl', ['--user', 'stop', 'basalt'], { timeout: 5000, env }).catch(() => {});
    }
    await execFileAsync('pkill', ['-f', 'basalt.*serve'], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'darwin') {
    await execFileAsync('pkill', ['-f', 'basalt.*serve'], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/IM', 'basalt.exe', '/F'], { timeout: 4000, windowsHide: true, env }).catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 350));
  const after = await getBasaltDetails(basaltUrl).catch(() => ({ available: false, installed: false, models: [] }));
  return {
    ok: !after.available,
    basalt: after,
    message: after.available
      ? `Chưa dừng được Basalt trên cổng ${port}.`
      : `Đã dừng Basalt AI (:${port}) và giải phóng RAM/VRAM.`
  };
}

// =========================================================
// Magnitude Local AI Engine (:10100) — GPU + RAM + SSD Inference
// =========================================================
export const DEFAULT_MAGNITUDE_URL = 'http://127.0.0.1:10100';

export function getMagnitudeInstallDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Magnitude');
  }
  return path.join(os.homedir(), '.local', 'share', 'magnitude');
}

export function findMagnitudeBinary(env = getEnhancedEnv()) {
  const fromPath = findExecutableInPath('magnitude', env);
  if (fromPath) return fromPath;
  const installDir = getMagnitudeInstallDir();
  const exeName = process.platform === 'win32' ? 'magnitude.exe' : 'magnitude';
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', exeName),
    path.join(os.homedir(), '.magnitude', 'bin', exeName),
    path.join(os.homedir(), '.cargo', 'bin', exeName),
    path.join(installDir, 'bin', exeName),
    path.join(installDir, exeName)
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

export function normalizeMagnitudeBaseUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return DEFAULT_MAGNITUDE_URL;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(withProto);
    if (u.hostname === '0.0.0.0' || u.hostname === '::' || u.hostname === '[::]') {
      u.hostname = '127.0.0.1';
    }
    const cleanPath = u.pathname
      .replace(/\/+$/, '')
      .replace(/\/inference\/v1$/i, '')
      .replace(/\/v1$/i, '');
    u.pathname = cleanPath || '/';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return withProto
      .replace(/\/+$/, '')
      .replace(/\/inference\/v1$/i, '')
      .replace(/\/v1$/i, '');
  }
}

export function getMagnitudeCandidateUrls(magnitudeUrl) {
  const configured = normalizeMagnitudeBaseUrl(magnitudeUrl || process.env.MAGNITUDE_URL || DEFAULT_MAGNITUDE_URL);
  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    return [configured];
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const rawInput = String(magnitudeUrl || '').trim();
  if ((rawInput && port !== '10100') || !isLocalOllamaHostname(parsed.hostname)) {
    return [configured];
  }
  const candidates = [configured];
  const add = (url) => {
    const norm = normalizeMagnitudeBaseUrl(url);
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  };
  add('http://127.0.0.1:10100');
  add('http://localhost:10100');
  return candidates;
}

async function probeLinuxMagnitudeServiceStatus() {
  if (process.platform !== 'linux') {
    return { serviceActive: false, starting: false, statusDetail: '' };
  }
  const env = getEnhancedEnv();
  try {
    const { stdout } = await execFileAsync('systemctl', ['--user', 'show', '-p', 'ActiveState', '--value', 'magnitude'], { timeout: 1500, env });
    const st = String(stdout || '').trim().toLowerCase();
    if (st !== 'active' && st !== 'activating') {
      return { serviceActive: false, starting: false, statusDetail: '' };
    }
    let statusDetail = '';
    try {
      const { stdout: jOut } = await execFileAsync(
        'journalctl',
        ['--user', '-u', 'magnitude.service', '-n', '3', '--no-pager', '-o', 'cat'],
        { timeout: 1500, env }
      );
      const lines = String(jOut || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 0) statusDetail = lines[lines.length - 1].slice(0, 180);
    } catch {}
    return { serviceActive: true, starting: true, statusDetail };
  } catch {
    return { serviceActive: false, starting: false, statusDetail: '' };
  }
}

export async function getMagnitudeDetails(magnitudeUrl = DEFAULT_MAGNITUDE_URL, { apiKey = '', timeoutMs = 2800 } = {}) {
  const env = getEnhancedEnv();
  const binPath = findMagnitudeBinary(env);
  const installed = Boolean(binPath);
  let version = '';
  if (binPath) {
    try {
      const { stdout } = await execFileAsync(binPath, ['--version'], { timeout: 1800, windowsHide: true, env });
      const m = String(stdout || '').match(/v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/);
      if (m) version = m[1];
    } catch {}
  }

  const candidates = getMagnitudeCandidateUrls(magnitudeUrl);
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${String(apiKey).trim()}`;

  for (const base of candidates) {
    const endpoints = [
      { modelsUrl: `${base}/inference/v1/models`, apiBase: `${base}/inference/v1` },
      { modelsUrl: `${base}/v1/models`, apiBase: `${base}/v1` }
    ];
    for (const ep of endpoints) {
      const started = performance.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let res;
        try {
          res = await fetch(ep.modelsUrl, { headers, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
        const latencyMs = Math.max(1, Math.round(performance.now() - started));

        if (res.ok) {
          const payload = await res.json().catch(() => ({}));
          const rawList = Array.isArray(payload.data)
            ? payload.data
            : (Array.isArray(payload.models) ? payload.models : []);
          const models = rawList
            .map((m) => {
              const name = String(m?.id || m?.name || '').trim();
              if (!name) return null;
              return {
                name,
                id: name,
                ownedBy: m?.owned_by || 'magnitude',
                loaded: true
              };
            })
            .filter(Boolean);
          return {
            available: true,
            installed: true,
            starting: false,
            serviceActive: true,
            statusDetail: '',
            binPath: binPath || null,
            version,
            baseUrl: base,
            apiBaseUrl: ep.apiBase,
            models,
            loadedModels: models.map((m) => ({ name: m.name, vramGb: 0 })),
            activeModel: models[0]?.name || 'auto',
            latencyMs,
            authRequired: false
          };
        }

        if (res.status === 401 || res.status === 403) {
          return {
            available: true,
            installed: true,
            starting: false,
            serviceActive: true,
            statusDetail: '',
            binPath: binPath || null,
            version,
            baseUrl: base,
            apiBaseUrl: ep.apiBase,
            models: [],
            loadedModels: [],
            activeModel: 'auto',
            latencyMs,
            authRequired: true
          };
        }
      } catch {}
    }
  }

  let svc = { serviceActive: false, starting: false, statusDetail: '' };
  if (installed) {
    svc = await probeLinuxMagnitudeServiceStatus();
  }

  return {
    available: false,
    installed,
    starting: Boolean(svc.starting),
    serviceActive: Boolean(svc.serviceActive),
    statusDetail: svc.statusDetail || '',
    binPath: binPath || null,
    version,
    baseUrl: candidates[0] || DEFAULT_MAGNITUDE_URL,
    apiBaseUrl: `${candidates[0] || DEFAULT_MAGNITUDE_URL}/inference/v1`,
    models: [],
    loadedModels: [],
    activeModel: '',
    latencyMs: null,
    authRequired: false
  };
}

export async function updateLinuxMagnitudeServiceUnit({
  binPath = '',
  port = 10100,
  extraArgs = '',
  execFn = execFileAsync
} = {}) {
  if (process.platform !== 'linux') return { ok: false, skipped: true };
  const env = getEnhancedEnv();
  const resolvedBin = binPath || findMagnitudeBinary(env);
  if (!resolvedBin) return { ok: false, error: 'Chưa tìm thấy lệnh magnitude.' };

  const safeExtra = sanitizeSafeExtraArgs(extraArgs);
  const args = ['serve', ...safeExtra];
  const serviceDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const unitPath = path.join(serviceDir, 'magnitude.service');
  const workDir = getMagnitudeInstallDir();
  fs.mkdirSync(workDir, { recursive: true });
  const envLines = [
    `Environment=PATH=${path.dirname(resolvedBin)}:${path.join(os.homedir(), '.local', 'bin')}:${path.join(os.homedir(), '.magnitude', 'bin')}:/usr/local/bin:/usr/bin:/bin`,
    `Environment=MAGNITUDE_PORT=${Number(port) || 10100}`
  ];
  const unitContent = [
    '[Unit]',
    `Description=Magnitude AI Local Inference Service (TunLink Port ${Number(port) || 10100})`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${workDir}`,
    `ExecStart=${resolvedBin} ${args.join(' ')}`,
    'Restart=on-failure',
    'RestartSec=4',
    ...envLines,
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n');

  try {
    fs.mkdirSync(serviceDir, { recursive: true });
    fs.writeFileSync(unitPath, unitContent, 'utf8');
    await execFn('systemctl', ['--user', 'daemon-reload'], { timeout: 4000, env }).catch(() => {});
    return { ok: true, unitPath, args };
  } catch (err) {
    return { ok: false, error: err.message, args };
  }
}

export async function startLocalMagnitude(magnitudeUrl = DEFAULT_MAGNITUDE_URL, { magnitudeConfig = null } = {}) {
  const current = await getMagnitudeDetails(magnitudeUrl);
  if (current.available) {
    return {
      ok: true,
      message: `Magnitude AI đang chạy tại ${current.baseUrl} (${current.models.length} model).`,
      magnitude: current
    };
  }
  const env = getEnhancedEnv();
  const binPath = findMagnitudeBinary(env);
  if (!binPath) {
    return { ok: false, error: 'Chưa cài đặt Magnitude AI trên máy này. Hãy bấm "🧲 Cài Magnitude (:10100)" trước.' };
  }

  let urlPort = 10100;
  try {
    urlPort = Number(new URL(normalizeMagnitudeBaseUrl(magnitudeUrl)).port) || 10100;
  } catch {}
  const effPort = Number(magnitudeConfig?.port) || urlPort || 10100;
  const effExtra = magnitudeConfig?.extraArgs || '';
  const safeExtra = sanitizeSafeExtraArgs(effExtra);
  const serveArgs = ['serve', ...safeExtra];
  const workDir = getMagnitudeInstallDir();
  fs.mkdirSync(workDir, { recursive: true });
  const childEnv = { ...env, MAGNITUDE_PORT: String(effPort) };

  if (process.platform === 'linux') {
    await updateLinuxMagnitudeServiceUnit({
      binPath,
      port: effPort,
      extraArgs: effExtra
    }).catch(() => {});
    let usedSystemd = false;
    try {
      await execFileAsync('systemctl', ['--user', 'start', '--no-block', 'magnitude'], { timeout: 6000, env: childEnv });
      usedSystemd = true;
    } catch {}
    if (!usedSystemd) {
      try {
        const ch = spawn(binPath, serveArgs, {
          cwd: workDir,
          detached: true,
          stdio: 'ignore',
          env: childEnv
        });
        ch.on('error', () => {});
        ch.unref();
      } catch {}
    }
  } else {
    try {
      const ch = spawn(binPath, serveArgs, {
        cwd: workDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv
      });
      ch.on('error', () => {});
      ch.unref();
    } catch {}
  }

  let lastCheck = current;
  for (let i = 0; i < 7; i++) {
    await new Promise((r) => setTimeout(r, 700));
    lastCheck = await getMagnitudeDetails(magnitudeUrl);
    if (lastCheck.available) {
      return {
        ok: true,
        message: `Đã bật Magnitude AI thành công tại ${lastCheck.baseUrl}!`,
        magnitude: lastCheck
      };
    }
  }
  if (lastCheck?.starting) {
    return {
      ok: true,
      starting: true,
      message: `⏳ Magnitude đang khởi động tại :${effPort}${lastCheck.statusDetail ? `: ${lastCheck.statusDetail}` : '...'}`,
      magnitude: lastCheck
    };
  }
  return {
    ok: false,
    error: `Đã gửi lệnh khởi động Magnitude (:${effPort}) nhưng chưa kết nối được (${lastCheck?.statusDetail || 'chạy thử `magnitude serve` trong terminal để kiểm tra'}).`
  };
}

export async function stopLocalMagnitude(magnitudeUrl = DEFAULT_MAGNITUDE_URL, { disableAutostart = false } = {}) {
  let port = '10100';
  try {
    port = new URL(normalizeMagnitudeBaseUrl(magnitudeUrl)).port || '10100';
  } catch {}
  const env = getEnhancedEnv();
  if (process.platform === 'linux') {
    if (disableAutostart) {
      await execFileAsync('systemctl', ['--user', 'disable', '--now', 'magnitude.service'], { timeout: 5000, env }).catch(() => {});
    } else {
      await execFileAsync('systemctl', ['--user', 'stop', 'magnitude'], { timeout: 5000, env }).catch(() => {});
    }
    await execFileAsync('pkill', ['-f', 'magnitude-service|magnitude-inference|magnitude serve'], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'darwin') {
    await execFileAsync('pkill', ['-f', 'magnitude-service|magnitude-inference|magnitude serve'], { timeout: 2500, env }).catch(() => {});
  } else if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/IM', 'magnitude.exe', '/F'], { timeout: 4000, windowsHide: true, env }).catch(() => {});
    await execFileAsync('taskkill', ['/IM', 'magnitude-service.exe', '/F'], { timeout: 4000, windowsHide: true, env }).catch(() => {});
    await execFileAsync('taskkill', ['/IM', 'magnitude-inference.exe', '/F'], { timeout: 4000, windowsHide: true, env }).catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 350));
  const after = await getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, installed: false, models: [] }));
  return {
    ok: !after.available,
    magnitude: after,
    message: after.available
      ? `Chưa dừng được Magnitude trên cổng ${port}.`
      : `Đã dừng Magnitude AI (:${port}) và giải phóng RAM/VRAM.`
  };
}

export function recommendLocalAiEngine(profile = {}) {
  const gpuName = String(profile?.gpu?.name || profile?.gpu || '').trim();
  const gpus = Array.isArray(profile?.gpus) ? profile.gpus : (Array.isArray(profile?.gpu?.gpus) ? profile.gpu.gpus : []);
  const allGpuText = [gpuName, ...gpus.map((g) => g?.name || '')].filter(Boolean).join(' | ');
  const vramGb = Number(profile?.vramGb ?? profile?.gpu?.vramGb ?? 0) || 0;
  const ramGb = Number(profile?.ramGb ?? profile?.ram?.totalGb ?? 0) || 0;
  const platform = String(profile?.platform || '').toLowerCase();

  const isBlackwell = /\b(rtx\s*50\d{2}|rtx\s*pro\s*\d+\s*blackwell|blackwell|gb10|gb200|dgx\s*spark|rtx\s*spark|b100|b200|b300)\b/i.test(allGpuText);
  const isNvidiaCuda = isBlackwell || /\b(nvidia|geforce|rtx|gtx|quadro|tesla|a100|h100|h200|l40|a6000|a5000|a4000)\b/i.test(allGpuText);
  const isMac = platform === 'darwin';

  if (isBlackwell) {
    return {
      recommended: 'basalt',
      secondary: 'ollama',
      gpuClass: 'nvidia-blackwell',
      basaltCompatible: true,
      strataCompatible: true,
      magnitudeCompatible: true,
      summary: `Phát hiện NVIDIA Blackwell (${gpuName || `${vramGb} GB VRAM`}) — Khuyên dùng 🪨 Basalt (NVFP4 tăng tốc 2–3x), 🦙 Ollama (GGUF) hoặc 🧲 Magnitude (chia tải GPU+RAM+SSD).`,
      engines: {
        ollama: {
          tier: 'good',
          badge: 'Đa năng (GGUF)',
          reason: 'Chạy mọi model GGUF, pull 1 chạm, ổn định.'
        },
        strata: {
          tier: 'good',
          badge: 'MoE siêu lớn',
          reason: 'Chuyên tải MoE cực lớn vượt VRAM.'
        },
        basalt: {
          tier: 'recommended',
          badge: '★ Khuyến nghị (Blackwell)',
          reason: 'Tối ưu Tensor Core sm_120/sm_121 + NVFP4 cho RTX 50 / GB10.'
        },
        magnitude: {
          tier: 'good',
          badge: 'GPU + RAM + SSD',
          reason: 'Chạy model siêu lớn chia tải GPU + RAM + SSD, tự tinh chỉnh kernel theo máy (:10100).'
        }
      }
    };
  }

  if (isNvidiaCuda) {
    const strataGood = vramGb >= 12 || ramGb >= 48;
    return {
      recommended: 'ollama',
      secondary: strataGood ? 'strata' : '',
      gpuClass: 'nvidia-cuda',
      basaltCompatible: false,
      strataCompatible: true,
      magnitudeCompatible: true,
      summary: `GPU ${gpuName || 'NVIDIA'} (${vramGb} GB VRAM • ${ramGb} GB RAM) — Khuyên dùng 🦙 Ollama (${vramGb >= 16 ? 'gánh tốt Q4/IQ3 24GB' : 'gọn nhẹ, ổn định'}). ${strataGood ? 'Hoặc ⚡ Strata / 🧲 Magnitude nếu chạy model lớn vượt VRAM.' : 'Hoặc 🧲 Magnitude (:10100) để chia tải GPU+RAM+SSD.'} (⚠️ Basalt chỉ hỗ trợ RTX 50 Blackwell).`,
      engines: {
        ollama: {
          tier: 'recommended',
          badge: '★ Khuyến nghị',
          reason: `Tối ưu & ổn định nhất cho ${gpuName || 'NVIDIA RTX 20/30/40'}, hỗ trợ ghép đa VGA & GGUF.`
        },
        strata: {
          tier: strataGood ? 'good' : 'caution',
          badge: strataGood ? 'Tốt cho MoE lớn' : 'Tốn RAM',
          reason: strataGood ? 'Phù hợp chạy model MoE siêu lớn tràn sang RAM.' : 'Cần nhiều RAM hệ thống để offload chuyên gia MoE.'
        },
        basalt: {
          tier: 'unsupported',
          badge: '⚠️ Cần RTX 50 (Blackwell)',
          reason: 'Basalt yêu cầu GPU NVIDIA Blackwell (RTX 5090/5080/5070 hoặc GB10/DGX Spark, sm_120+).'
        },
        magnitude: {
          tier: 'good',
          badge: 'GPU + RAM + SSD',
          reason: 'Chạy model siêu lớn chia tải GPU + RAM + SSD, tự tinh chỉnh kernel theo máy (:10100).'
        }
      }
    };
  }

  return {
    recommended: 'ollama',
    secondary: '',
    gpuClass: isMac ? 'apple-silicon' : 'amd-intel-cpu',
    basaltCompatible: false,
    strataCompatible: !isMac && ramGb >= 16,
    magnitudeCompatible: true,
    summary: isMac
      ? `Máy macOS (${ramGb} GB RAM) — Khuyên dùng 🦙 Ollama (Metal) hoặc 🧲 Magnitude (GPU+RAM+SSD, :10100).`
      : `Không phát hiện GPU NVIDIA Blackwell (${gpuName || 'CPU/iGPU'} • ${ramGb} GB RAM) — Khuyên dùng 🦙 Ollama hoặc 🧲 Magnitude (GPU+RAM+SSD).`,
    engines: {
      ollama: {
        tier: 'recommended',
        badge: '★ Khuyến nghị',
        reason: isMac ? 'Hỗ trợ Metal/Apple Silicon mượt mà nhất.' : 'Chạy tốt cả CPU lẫn GPU phổ thông.'
      },
      strata: {
        tier: (!isMac && ramGb >= 24) ? 'caution' : 'unsupported',
        badge: isMac ? 'Không ưu tiên' : 'Cần GPU NVIDIA',
        reason: isMac ? 'Ưu tiên Ollama trên macOS.' : 'Yêu cầu NVIDIA CUDA & RAM lớn.'
      },
      basalt: {
        tier: 'unsupported',
        badge: '⚠️ Cần RTX 50 (Blackwell)',
        reason: 'Basalt chỉ chạy trên Linux/Windows có GPU NVIDIA Blackwell.'
      },
      magnitude: {
        tier: 'good',
        badge: 'GPU + RAM + SSD',
        reason: 'Chạy model siêu lớn chia tải GPU + RAM + SSD, tự tinh chỉnh kernel theo máy (:10100).'
      }
    }
  };
}

export async function switchLocalAiRuntime({
  engine = 'auto',
  ollamaUrl = 'http://127.0.0.1:11434',
  strataUrl = DEFAULT_STRATA_URL,
  basaltUrl = DEFAULT_BASALT_URL,
  magnitudeUrl = DEFAULT_MAGNITUDE_URL,
  unslothUrl = DEFAULT_UNSLOTH_URL,
  gpt4allUrl = DEFAULT_GPT4ALL_URL,
  strataConfig = null,
  ollamaConfig = null,
  basaltConfig = null,
  magnitudeConfig = null,
  unslothConfig = null,
  gpt4allConfig = null,
  gpuCount = 1,
  sudoPassword = '',
  allowCoexist = false,
  stopOllamaFn = stopLocalOllama,
  startMagnitudeFn = startLocalMagnitude,
  startBasaltFn = startLocalBasalt,
  startStrataFn = startLocalStrata,
  startUnslothFn = startLocalUnsloth,
  stopUnslothFn = stopLocalUnsloth,
  startGpt4AllFn = startLocalGpt4All,
  stopGpt4AllFn = stopLocalGpt4All
} = {}) {
  const target = String(engine || 'auto').trim().toLowerCase();
  const actions = [];
  const assertOllamaStopped = (olStop) => {
    if (olStop?.stillRunning && !allowCoexist) {
      const err = new Error(
        olStop.error || 'Chưa tắt được Ollama (:11434) nên chưa bật động cơ mới để tránh chạy trùng 2 động cơ.'
      );
      err.needsSudoPassword = Boolean(olStop.needsSudoPassword);
      err.code = err.needsSudoPassword ? 'NEEDS_SUDO_PASSWORD' : 'OLLAMA_STILL_RUNNING';
      throw err;
    }
  };

  const unslothExclusive = unslothConfig?.vramExclusive !== false;
  const gpt4allExclusive = gpt4allConfig?.vramExclusive !== false;
  if (target === 'gpt4all') {
    if (gpt4allExclusive && !allowCoexist) {
      const [preOllama, preStrata, preBasalt, preMagnitude, preUnsloth] = await Promise.all([
        getOllamaDetails(ollamaUrl).catch(() => ({ available: false, loadedModels: [] })),
        getStrataDetails(strataUrl).catch(() => ({ available: false, starting: false })),
        getBasaltDetails(basaltUrl).catch(() => ({ available: false, starting: false })),
        getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, starting: false })),
        getUnslothDetails(unslothUrl, { unslothConfig, timeoutMs: 1200 }).catch(() => ({ available: false }))
      ]);
      const [olStop, stStop, baStop, mgStop, unStop] = await Promise.all([
        stopOllamaFn(ollamaUrl, { sudoPassword, disableAutostart: true }).catch((err) => ({ ok: false, stillRunning: preOllama.available, error: err?.message })),
        (preStrata.available || preStrata.starting || preStrata.serviceActive)
          ? stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null)
          : Promise.resolve(null),
        (preBasalt.available || preBasalt.starting || preBasalt.serviceActive)
          ? stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null)
          : Promise.resolve(null),
        (preMagnitude.available || preMagnitude.starting || preMagnitude.serviceActive)
          ? stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null)
          : Promise.resolve(null),
        preUnsloth.available && unslothExclusive
          ? stopUnslothFn(unslothUrl, { unslothConfig }).catch(() => null)
          : Promise.resolve(null)
      ]);
      assertOllamaStopped(olStop);
      if (olStop?.unloaded?.length) actions.push(`Đã giải phóng VRAM Ollama (${olStop.unloaded.join(', ')})`);
      else if (preOllama.available && !olStop?.ollama?.available) actions.push('Đã dừng Ollama (:11434)');
      if (stStop?.ok) actions.push('Đã dừng Strata (:11435)');
      if (baStop?.ok) actions.push('Đã dừng Basalt (:11436)');
      if (mgStop?.ok) actions.push('Đã dừng Magnitude (:10100)');
      if (unStop?.ok) actions.push('Đã dừng Unsloth Studio');
    }
    const g4Start = await startGpt4AllFn(gpt4allUrl, { gpt4allConfig }).catch((err) => ({ ok: false, error: err.message }));
    if (!g4Start?.ok) {
      throw new Error(g4Start?.error || 'Không khởi động được GPT4All.');
    }
    actions.push(g4Start.starting
      ? `GPT4All đang khởi động (${g4Start.gpt4all?.baseUrl || gpt4allUrl})`
      : `GPT4All sẵn sàng tại ${g4Start.gpt4all?.baseUrl || gpt4allUrl}`);
  } else if (target === 'unsloth') {
    if (unslothExclusive && !allowCoexist) {
      const [preOllama, preStrata, preBasalt, preMagnitude] = await Promise.all([
        getOllamaDetails(ollamaUrl).catch(() => ({ available: false, loadedModels: [] })),
        getStrataDetails(strataUrl).catch(() => ({ available: false, starting: false })),
        getBasaltDetails(basaltUrl).catch(() => ({ available: false, starting: false })),
        getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, starting: false }))
      ]);
      const [olStop, stStop, baStop, mgStop] = await Promise.all([
        stopOllamaFn(ollamaUrl, { sudoPassword, disableAutostart: true }).catch((err) => ({ ok: false, stillRunning: preOllama.available, error: err?.message })),
        (preStrata.available || preStrata.starting || preStrata.serviceActive)
          ? stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null)
          : Promise.resolve(null),
        (preBasalt.available || preBasalt.starting || preBasalt.serviceActive)
          ? stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null)
          : Promise.resolve(null),
        (preMagnitude.available || preMagnitude.starting || preMagnitude.serviceActive)
          ? stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null)
          : Promise.resolve(null)
      ]);
      assertOllamaStopped(olStop);
      if (olStop?.unloaded?.length) actions.push(`Đã giải phóng VRAM Ollama (${olStop.unloaded.join(', ')})`);
      else if (preOllama.available && !olStop?.ollama?.available) actions.push('Đã dừng Ollama (:11434)');
      if (stStop?.ok) actions.push('Đã dừng Strata (:11435)');
      if (baStop?.ok) actions.push('Đã dừng Basalt (:11436)');
      if (mgStop?.ok) actions.push('Đã dừng Magnitude (:10100)');
    }
    const unStart = await startUnslothFn(unslothUrl, { unslothConfig }).catch((err) => ({ ok: false, error: err.message }));
    if (!unStart?.ok) {
      throw new Error(unStart?.error || 'Không khởi động được Unsloth Studio.');
    }
    actions.push(unStart.starting
      ? `Unsloth Studio đang khởi động (${unStart.unsloth?.baseUrl || unslothUrl})`
      : `Unsloth Studio sẵn sàng tại ${unStart.unsloth?.baseUrl || unslothUrl}`);
  } else if (target === 'magnitude') {
    const [preOllama, preStrata, preBasalt] = await Promise.all([
      getOllamaDetails(ollamaUrl).catch(() => ({ available: false, loadedModels: [] })),
      getStrataDetails(strataUrl).catch(() => ({ available: false, starting: false })),
      getBasaltDetails(basaltUrl).catch(() => ({ available: false, starting: false }))
    ]);
    const [olStop, stStop, baStop] = await Promise.all([
      stopOllamaFn(ollamaUrl, { sudoPassword, disableAutostart: true }).catch((err) => ({ ok: false, stillRunning: preOllama.available, error: err?.message })),
      (preStrata.available || preStrata.starting || preStrata.serviceActive)
        ? stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null)
        : Promise.resolve(null),
      (preBasalt.available || preBasalt.starting || preBasalt.serviceActive)
        ? stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null)
        : Promise.resolve(null)
    ]);
    assertOllamaStopped(olStop);
    if (olStop?.unloaded?.length) {
      actions.push(`Đã giải phóng VRAM Ollama (${olStop.unloaded.join(', ')})`);
    } else if (preOllama.available && !olStop?.ollama?.available) {
      actions.push('Đã dừng Ollama (:11434)');
    }
    if (stStop?.ok) actions.push('Đã dừng Strata (:11435)');
    if (baStop?.ok) actions.push('Đã dừng Basalt (:11436)');
    await syncLocalEngineAutostart({ engine: 'magnitude', sudoPassword }).catch(() => null);
    const mgStart = await startMagnitudeFn(magnitudeUrl, { magnitudeConfig }).catch((err) => ({ ok: false, error: err.message }));
    if (!mgStart?.ok) {
      throw new Error(mgStart?.error || 'Không khởi động được Magnitude AI (:10100).');
    }
    actions.push(mgStart.starting
      ? `Magnitude AI đang khởi động (${mgStart.magnitude?.statusDetail || ':10100'})`
      : `Magnitude AI sẵn sàng tại ${mgStart.magnitude?.baseUrl || magnitudeUrl}`);
  } else if (target === 'basalt') {
    const [preOllama, preStrata, preMagnitude] = await Promise.all([
      getOllamaDetails(ollamaUrl).catch(() => ({ available: false, loadedModels: [] })),
      getStrataDetails(strataUrl).catch(() => ({ available: false, starting: false })),
      getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, starting: false }))
    ]);
    const [olStop, stStop, mgStop] = await Promise.all([
      stopOllamaFn(ollamaUrl, { sudoPassword, disableAutostart: true }).catch((err) => ({ ok: false, stillRunning: preOllama.available, error: err?.message })),
      (preStrata.available || preStrata.starting || preStrata.serviceActive)
        ? stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null)
        : Promise.resolve(null),
      (preMagnitude.available || preMagnitude.starting || preMagnitude.serviceActive)
        ? stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null)
        : Promise.resolve(null)
    ]);
    assertOllamaStopped(olStop);
    if (olStop?.unloaded?.length) {
      actions.push(`Đã giải phóng VRAM Ollama (${olStop.unloaded.join(', ')})`);
    } else if (preOllama.available && !olStop?.ollama?.available) {
      actions.push('Đã dừng Ollama (:11434)');
    }
    if (stStop?.ok) actions.push('Đã dừng Strata (:11435)');
    if (mgStop?.ok) actions.push('Đã dừng Magnitude (:10100)');
    await syncLocalEngineAutostart({ engine: 'basalt', sudoPassword }).catch(() => null);
    const baStart = await startBasaltFn(basaltUrl, { basaltConfig }).catch((err) => ({ ok: false, error: err.message }));
    if (!baStart?.ok) {
      throw new Error(baStart?.error || 'Không khởi động được Basalt AI (:11436).');
    }
    actions.push(baStart.starting
      ? `Basalt AI đang khởi động (${baStart.basalt?.statusDetail || ':11436'})`
      : `Basalt AI sẵn sàng tại ${baStart.basalt?.baseUrl || basaltUrl}`);
  } else if (target === 'strata') {
    const [preOllama, preBasalt, preMagnitude] = await Promise.all([
      getOllamaDetails(ollamaUrl).catch(() => ({ available: false, loadedModels: [] })),
      getBasaltDetails(basaltUrl).catch(() => ({ available: false, starting: false })),
      getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, starting: false }))
    ]);
    const [olStop, baStop, mgStop] = await Promise.all([
      stopOllamaFn(ollamaUrl, { sudoPassword, disableAutostart: true }).catch((err) => ({ ok: false, stillRunning: preOllama.available, error: err?.message })),
      (preBasalt.available || preBasalt.starting || preBasalt.serviceActive)
        ? stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null)
        : Promise.resolve(null),
      (preMagnitude.available || preMagnitude.starting || preMagnitude.serviceActive)
        ? stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null)
        : Promise.resolve(null)
    ]);
    assertOllamaStopped(olStop);
    if (olStop?.unloaded?.length) {
      actions.push(`Đã giải phóng VRAM Ollama (${olStop.unloaded.join(', ')})`);
    } else if (preOllama.available && !olStop?.ollama?.available) {
      actions.push('Đã dừng Ollama (:11434)');
    }
    if (baStop?.ok) actions.push('Đã dừng Basalt (:11436)');
    if (mgStop?.ok) actions.push('Đã dừng Magnitude (:10100)');
    await syncLocalEngineAutostart({ engine: 'strata', sudoPassword }).catch(() => null);
    const stStart = await startStrataFn(strataUrl, { strataConfig, gpuCount }).catch((err) => ({ ok: false, error: err.message }));
    if (!stStart?.ok) {
      throw new Error(stStart?.error || 'Không khởi động được Strata AI (:11435).');
    }
    actions.push(stStart.starting
      ? `Strata AI đang nạp model (${stStart.strata?.statusDetail || ':11435'})`
      : `Strata AI sẵn sàng tại ${stStart.strata?.baseUrl || strataUrl}`);
  } else if (target === 'ollama') {
    const [stStop, baStop, mgStop] = await Promise.all([
      stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null),
      stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null),
      stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null)
    ]);
    if (stStop?.ok) {
      actions.push('Đã dừng Strata (:11435) & tắt tự khởi động Strata');
    }
    if (baStop?.ok) {
      actions.push('Đã dừng Basalt (:11436) & tắt tự khởi động Basalt');
    }
    if (mgStop?.ok) {
      actions.push('Đã dừng Magnitude (:10100) & tắt tự khởi động Magnitude');
    }
    await syncLocalEngineAutostart({ engine: 'ollama', sudoPassword }).catch(() => null);
    const olStart = await startLocalOllama(ollamaUrl, { ollamaConfig, sudoPassword }).catch((err) => ({ ok: false, error: err.message }));
    if (!olStart?.ok) {
      throw new Error(olStart?.error || 'Không khởi động được Ollama (:11434).');
    }
    actions.push(`Ollama sẵn sàng (${(olStart.ollama?.models || []).length} model)`);
  } else if (target === 'none') {
    const [stStop, baStop, mgStop, olStop] = await Promise.all([
      stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null),
      stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null),
      stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null),
      stopOllamaFn(ollamaUrl, { sudoPassword, disableAutostart: true }).catch((err) => ({ ok: false, stillRunning: true, error: err?.message }))
    ]);
    await syncLocalEngineAutostart({ engine: 'none', sudoPassword }).catch(() => null);
    if (olStop?.stillRunning) {
      assertOllamaStopped(olStop);
    }
    if (stStop?.ok) actions.push('Đã dừng & tắt tự khởi động Strata (:11435)');
    if (baStop?.ok) actions.push('Đã dừng & tắt tự khởi động Basalt (:11436)');
    if (mgStop?.ok) actions.push('Đã dừng & tắt tự khởi động Magnitude (:10100)');
    if (olStop?.ok) actions.push('Đã dừng Ollama (:11434)');
    actions.push('Đã giải phóng toàn bộ RAM/VRAM Local AI trên máy này');
  } else {
    await syncLocalEngineAutostart({ engine: 'auto', sudoPassword }).catch(() => null);
    const [preOl, preSt, preBa, preMg] = await Promise.all([
      getOllamaDetails(ollamaUrl).catch(() => ({ available: false })),
      getStrataDetails(strataUrl).catch(() => ({ available: false, starting: false, serviceActive: false })),
      getBasaltDetails(basaltUrl).catch(() => ({ available: false, starting: false, serviceActive: false })),
      getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, starting: false, serviceActive: false }))
    ]);
    if (preOl.available && (preSt.available || preSt.starting || preSt.serviceActive)) {
      const stStop = await stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => null);
      if (stStop?.ok) actions.push('Phát hiện chạy song song — đã dừng Strata (:11435) để tránh quá tải');
    }
    if ((preOl.available || preSt.available) && (preBa.available || preBa.starting || preBa.serviceActive)) {
      const baStop = await stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => null);
      if (baStop?.ok) actions.push('Phát hiện chạy song song — đã dừng Basalt (:11436) để tránh quá tải');
    }
    if ((preOl.available || preSt.available || preBa.available) && (preMg.available || preMg.starting || preMg.serviceActive)) {
      const mgStop = await stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => null);
      if (mgStop?.ok) actions.push('Phát hiện chạy song song — đã dừng Magnitude (:10100) để tránh quá tải');
    }
  }

  if (target !== 'unsloth' && target !== 'auto' && unslothExclusive && !allowCoexist) {
    const preUn = await getUnslothDetails(unslothUrl, { unslothConfig, timeoutMs: 1200 }).catch(() => ({ available: false }));
    if (preUn?.available) {
      const unStop = await stopUnslothFn(unslothUrl, { unslothConfig }).catch(() => null);
      if (unStop?.ok) actions.push('Đã dừng Unsloth Studio để nhường VRAM');
    }
  }
  if (target !== 'gpt4all' && target !== 'auto' && gpt4allExclusive && !allowCoexist) {
    const preG4 = await getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1200 }).catch(() => ({ available: false }));
    if (preG4?.available) {
      const g4Stop = await stopGpt4AllFn(gpt4allUrl, { gpt4allConfig }).catch(() => null);
      if (g4Stop?.ok) actions.push('Đã dừng GPT4All để nhường VRAM');
    }
  }

  const [ollama, strata, basalt, magnitude, unsloth, gpt4all] = await Promise.all([
    getOllamaDetails(ollamaUrl).catch(() => ({ available: false, models: [], loadedModels: [] })),
    getStrataDetails(strataUrl).catch(() => ({ available: false, installed: false, models: [] })),
    getBasaltDetails(basaltUrl).catch(() => ({ available: false, installed: false, models: [] })),
    getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false, installed: false, models: [] })),
    getUnslothDetails(unslothUrl, { unslothConfig, timeoutMs: 1500 }).catch(() => ({ available: false, installed: false, models: [] })),
    getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1500 }).catch(() => ({ available: false, installed: false, models: [] }))
  ]);

  return {
    ok: true,
    engine: target,
    actions,
    ollama,
    strata,
    basalt,
    magnitude,
    unsloth,
    gpt4all
  };
}

export const DEFAULT_UNSLOTH_URL = 'http://127.0.0.1:8888';
let managedUnslothChild = null;

export function findUnslothBinary(env = getEnhancedEnv()) {
  const home = os.homedir();
  const dotUnsloth = path.join(home, '.unsloth');
  let studioHome = '';
  try {
    const marker = path.join(dotUnsloth, 'desktop_studio_home');
    if (fs.existsSync(marker)) {
      const txt = fs.readFileSync(marker, 'utf8').trim();
      if (txt && fs.existsSync(txt)) studioHome = txt;
    }
  } catch {}
  const candidates = [];
  if (studioHome) {
    if (process.platform === 'win32') {
      candidates.push(
        path.join(path.dirname(studioHome), 'unsloth-studio.exe'),
        path.join(studioHome, 'unsloth-studio.exe'),
        path.join(studioHome, 'bin', 'unsloth-studio.exe')
      );
    } else {
      candidates.push(
        path.join(path.dirname(studioHome), 'unsloth-studio'),
        path.join(studioHome, 'unsloth-studio'),
        path.join(studioHome, 'bin', 'unsloth')
      );
    }
  }
  if (process.platform === 'win32') {
    const localApp = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      'D:\\Unsloth\\unsloth-studio.exe',
      'C:\\Unsloth\\unsloth-studio.exe',
      path.join(localApp, 'Unsloth', 'unsloth-studio.exe'),
      path.join(localApp, 'Programs', 'Unsloth', 'unsloth-studio.exe')
    );
  } else {
    candidates.push(
      '/usr/local/bin/unsloth',
      path.join(home, '.local', 'bin', 'unsloth'),
      path.join(home, '.local', 'bin', 'unsloth-studio')
    );
  }
  const foundFile = candidates.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
  const binPath = foundFile || findExecutableInPath('unsloth', env) || findExecutableInPath('unsloth-studio', env) || null;
  return {
    binPath,
    studioHome: studioHome || (fs.existsSync(dotUnsloth) ? dotUnsloth : '')
  };
}

export function normalizeUnslothBaseUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return DEFAULT_UNSLOTH_URL;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(withProto);
    const cleanedPath = u.pathname.replace(/(?:\/+(?:v1|models|chat\/completions))+\/?$/i, '');
    return `${u.origin}${cleanedPath && cleanedPath !== '/' ? cleanedPath : ''}`;
  } catch {
    return DEFAULT_UNSLOTH_URL;
  }
}

export function getUnslothCandidateUrls(unslothUrl = DEFAULT_UNSLOTH_URL, unslothConfig = null) {
  const out = [];
  const push = (val) => {
    if (!val) return;
    const norm = normalizeUnslothBaseUrl(val);
    if (norm && !out.includes(norm)) out.push(norm);
  };
  if (unslothConfig?.endpointUrl) push(unslothConfig.endpointUrl);
  if (unslothConfig?.port) push(`http://127.0.0.1:${Number(unslothConfig.port) || 8888}`);
  push(unslothUrl || process.env.UNSLOTH_URL || DEFAULT_UNSLOTH_URL);
  push('http://127.0.0.1:8888');
  push('http://127.0.0.1:8000');
  return out;
}

export async function getUnslothDetails(
  unslothUrl = DEFAULT_UNSLOTH_URL,
  { apiKey = '', unslothConfig = null, timeoutMs = 2500 } = {}
) {
  const env = getEnhancedEnv();
  const { binPath, studioHome } = findUnslothBinary(env);
  const installed = Boolean(binPath || studioHome);
  const candidates = getUnslothCandidateUrls(unslothUrl, unslothConfig);
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${String(apiKey).trim()}`;

  for (const base of candidates) {
    const endpoints = [
      { modelsUrl: `${base}/v1/models`, apiBase: `${base}/v1` },
      { modelsUrl: `${base}/models`, apiBase: `${base}/v1` }
    ];
    for (const ep of endpoints) {
      const started = performance.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let res;
        try {
          res = await fetch(ep.modelsUrl, { headers, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
        const latencyMs = Math.max(1, Math.round(performance.now() - started));
        if (res.ok) {
          const payload = await res.json().catch(() => ({}));
          const rawList = Array.isArray(payload.data)
            ? payload.data
            : (Array.isArray(payload.models) ? payload.models : []);
          const models = rawList
            .map((m) => {
              const name = String(m?.id || m?.name || '').trim();
              if (!name) return null;
              return { name, id: name, ownedBy: m?.owned_by || 'unsloth', loaded: true };
            })
            .filter(Boolean);
          const preferredModel = String(unslothConfig?.model || '').trim();
          return {
            available: true,
            installed: true,
            starting: false,
            serviceActive: true,
            statusDetail: '',
            binPath: binPath || null,
            studioHome: studioHome || '',
            version: '',
            baseUrl: base,
            apiBaseUrl: ep.apiBase,
            models,
            loadedModels: models.map((m) => ({ name: m.name, vramGb: 0 })),
            activeModel: preferredModel || models[0]?.name || 'auto',
            latencyMs,
            authRequired: false
          };
        }
        if (res.status === 401 || res.status === 403) {
          return {
            available: true,
            installed: true,
            starting: false,
            serviceActive: true,
            statusDetail: '',
            binPath: binPath || null,
            studioHome: studioHome || '',
            version: '',
            baseUrl: base,
            apiBaseUrl: ep.apiBase,
            models: [],
            loadedModels: [],
            activeModel: String(unslothConfig?.model || '').trim() || 'auto',
            latencyMs,
            authRequired: true
          };
        }
      } catch {}
    }
  }

  return {
    available: false,
    installed,
    starting: false,
    serviceActive: false,
    statusDetail: '',
    binPath: binPath || null,
    studioHome: studioHome || '',
    version: '',
    baseUrl: candidates[0] || DEFAULT_UNSLOTH_URL,
    apiBaseUrl: `${candidates[0] || DEFAULT_UNSLOTH_URL}/v1`,
    models: [],
    loadedModels: [],
    activeModel: String(unslothConfig?.model || '').trim(),
    latencyMs: null,
    authRequired: false
  };
}

export async function startLocalUnsloth(unslothUrl = DEFAULT_UNSLOTH_URL, { unslothConfig = null } = {}) {
  const existing = await getUnslothDetails(unslothUrl, { unslothConfig, timeoutMs: 1800 }).catch(() => ({ available: false }));
  if (existing?.available) {
    return { ok: true, alreadyRunning: true, starting: false, unsloth: existing };
  }
  const env = getEnhancedEnv();
  const { binPath } = findUnslothBinary(env);
  if (!binPath) {
    return {
      ok: false,
      error: 'Chưa cài Unsloth Studio trên máy này (cài bằng: pip install unsloth hoặc tải Unsloth Studio Desktop).'
    };
  }
  const port = Number(unslothConfig?.port) || 8888;
  const host = unslothConfig?.access === 'lan' ? '0.0.0.0' : '127.0.0.1';
  const extraArgs = sanitizeSafeExtraArgs(unslothConfig?.extraArgs || '');
  const isDesktopExe = /unsloth-studio(?:\.exe)?$/i.test(path.basename(binPath));
  const args = isDesktopExe ? extraArgs : ['studio', '--host', host, '--port', String(port), ...extraArgs];

  try {
    const child = spawn(binPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env
    });
    child.unref();
    managedUnslothChild = child;
    child.on('exit', () => {
      if (managedUnslothChild === child) managedUnslothChild = null;
    });
  } catch (err) {
    return { ok: false, error: `Không khởi chạy được Unsloth (${err?.message || err}).` };
  }

  let details = null;
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    details = await getUnslothDetails(unslothUrl, { unslothConfig, timeoutMs: 1200 }).catch(() => null);
    if (details?.available) break;
  }
  return {
    ok: true,
    starting: !details?.available,
    unsloth: details || { available: false, installed: true, starting: true, baseUrl: normalizeUnslothBaseUrl(unslothConfig?.endpointUrl || unslothUrl) }
  };
}

export async function stopLocalUnsloth(unslothUrl = DEFAULT_UNSLOTH_URL, { unslothConfig = null } = {}) {
  const child = managedUnslothChild;
  managedUnslothChild = null;
  if (child && child.pid) {
    try {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 4000, windowsHide: true }).catch(() => {});
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch {
          try { child.kill('SIGTERM'); } catch {}
        }
      }
    } catch {}
  }
  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/IM', 'unsloth-studio.exe', '/F'], { timeout: 4000, windowsHide: true }).catch(() => {});
  } else {
    await execFileAsync('pkill', ['-f', 'unsloth.*studio'], { timeout: 3000 }).catch(() => {});
  }
  const unsloth = await getUnslothDetails(unslothUrl, { unslothConfig, timeoutMs: 1200 }).catch(() => ({ available: false }));
  return { ok: true, stopped: !unsloth?.available, unsloth };
}

export const DEFAULT_GPT4ALL_URL = 'http://127.0.0.1:4891';
let managedGpt4AllChild = null;

export function getDefaultGpt4AllModelsDir() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(localApp, 'nomic.ai', 'GPT4All');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'nomic.ai', 'GPT4All');
  }
  return path.join(home, '.local', 'share', 'nomic.ai', 'GPT4All');
}

export function findGpt4AllBinary(env = getEnhancedEnv()) {
  const home = os.homedir();
  const candidates = [];
  if (process.platform === 'win32') {
    const localApp = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(localApp, 'nomic.ai', 'GPT4All', 'bin', 'chat.exe'),
      path.join(home, 'gpt4all', 'bin', 'chat.exe'),
      'C:\\Program Files\\GPT4All\\bin\\chat.exe'
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/gpt4all.app/Contents/MacOS/chat',
      path.join(home, 'Applications', 'gpt4all.app', 'Contents', 'MacOS', 'chat'),
      '/usr/local/bin/gpt4all'
    );
  } else {
    candidates.push(
      path.join(home, 'gpt4all', 'bin', 'chat'),
      '/opt/gpt4all/bin/chat',
      '/usr/local/bin/gpt4all',
      path.join(home, '.local', 'bin', 'gpt4all')
    );
  }
  const foundFile = candidates.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
  const binPath = foundFile || findExecutableInPath('gpt4all', env) || null;
  const modelsDir = getDefaultGpt4AllModelsDir();
  const cacheDir = path.join(home, '.cache', 'gpt4all');
  const resolvedDir = fs.existsSync(modelsDir) ? modelsDir : (fs.existsSync(cacheDir) ? cacheDir : '');
  return { binPath, modelsDir: resolvedDir };
}

export function scanGpt4AllModelFiles(customDir = '') {
  const dirs = [];
  if (customDir) dirs.push(customDir);
  dirs.push(getDefaultGpt4AllModelsDir(), path.join(os.homedir(), '.cache', 'gpt4all'));
  const files = new Set();
  for (const d of dirs) {
    if (!d) continue;
    try {
      if (!fs.existsSync(d)) continue;
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.isFile() && /\.gguf$/i.test(ent.name)) {
          files.add(ent.name);
        }
      }
    } catch {}
  }
  return [...files];
}

export function normalizeGpt4AllBaseUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return DEFAULT_GPT4ALL_URL;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const u = new URL(withProto);
    const cleanedPath = u.pathname.replace(/(?:\/+(?:v1|models|chat\/completions))+\/?$/i, '');
    return `${u.origin}${cleanedPath && cleanedPath !== '/' ? cleanedPath : ''}`;
  } catch {
    return DEFAULT_GPT4ALL_URL;
  }
}

export function getGpt4AllCandidateUrls(gpt4allUrl = DEFAULT_GPT4ALL_URL, gpt4allConfig = null) {
  const out = [];
  const push = (val) => {
    if (!val) return;
    const norm = normalizeGpt4AllBaseUrl(val);
    if (norm && !out.includes(norm)) out.push(norm);
  };
  if (gpt4allConfig?.endpointUrl) push(gpt4allConfig.endpointUrl);
  if (gpt4allConfig?.port) push(`http://127.0.0.1:${Number(gpt4allConfig.port) || 4891}`);
  push(gpt4allUrl || process.env.GPT4ALL_URL || DEFAULT_GPT4ALL_URL);
  push('http://127.0.0.1:4891');
  return out;
}

export async function getGpt4AllDetails(
  gpt4allUrl = DEFAULT_GPT4ALL_URL,
  { apiKey = '', gpt4allConfig = null, modelsDir = '', timeoutMs = 2500 } = {}
) {
  const env = getEnhancedEnv();
  const { binPath, modelsDir: detectedDir } = findGpt4AllBinary(env);
  const localModelFiles = scanGpt4AllModelFiles(modelsDir || detectedDir);
  const installed = Boolean(binPath || detectedDir || localModelFiles.length > 0);
  const candidates = getGpt4AllCandidateUrls(gpt4allUrl, gpt4allConfig);
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${String(apiKey).trim()}`;

  for (const base of candidates) {
    const endpoints = [
      { modelsUrl: `${base}/v1/models`, apiBase: `${base}/v1` },
      { modelsUrl: `${base}/models`, apiBase: `${base}/v1` }
    ];
    for (const ep of endpoints) {
      const started = performance.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let res;
        try {
          res = await fetch(ep.modelsUrl, { headers, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
        const latencyMs = Math.max(1, Math.round(performance.now() - started));
        if (res.ok) {
          const payload = await res.json().catch(() => ({}));
          const rawList = Array.isArray(payload.data)
            ? payload.data
            : (Array.isArray(payload.models) ? payload.models : []);
          const models = rawList
            .map((m) => {
              const name = String(m?.id || m?.name || '').trim();
              if (!name) return null;
              return { name, id: name, ownedBy: m?.owned_by || 'gpt4all', loaded: true };
            })
            .filter(Boolean);
          const preferredModel = String(gpt4allConfig?.model || '').trim();
          return {
            available: true,
            installed: true,
            starting: false,
            serviceActive: true,
            statusDetail: '',
            binPath: binPath || null,
            modelsDir: modelsDir || detectedDir || '',
            localModelFiles,
            version: '',
            baseUrl: base,
            apiBaseUrl: ep.apiBase,
            models,
            loadedModels: models.map((m) => ({ name: m.name, vramGb: 0 })),
            activeModel: preferredModel || models[0]?.name || localModelFiles[0] || 'auto',
            latencyMs,
            authRequired: false
          };
        }
        if (res.status === 401 || res.status === 403) {
          return {
            available: true,
            installed: true,
            starting: false,
            serviceActive: true,
            statusDetail: '',
            binPath: binPath || null,
            modelsDir: modelsDir || detectedDir || '',
            localModelFiles,
            version: '',
            baseUrl: base,
            apiBaseUrl: ep.apiBase,
            models: [],
            loadedModels: [],
            activeModel: String(gpt4allConfig?.model || '').trim() || 'auto',
            latencyMs,
            authRequired: true
          };
        }
      } catch {}
    }
  }

  return {
    available: false,
    installed,
    starting: false,
    serviceActive: false,
    statusDetail: '',
    binPath: binPath || null,
    modelsDir: modelsDir || detectedDir || '',
    localModelFiles,
    version: '',
    baseUrl: candidates[0] || DEFAULT_GPT4ALL_URL,
    apiBaseUrl: `${candidates[0] || DEFAULT_GPT4ALL_URL}/v1`,
    models: localModelFiles.map((f) => ({ name: f, id: f, ownedBy: 'gpt4all', loaded: false })),
    loadedModels: [],
    activeModel: String(gpt4allConfig?.model || '').trim() || localModelFiles[0] || '',
    latencyMs: null,
    authRequired: false
  };
}

export async function installLocalGpt4All(gpt4allUrl = DEFAULT_GPT4ALL_URL, { gpt4allConfig = null } = {}) {
  const existing = await getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1800 }).catch(() => ({ available: false, installed: false }));
  if (existing?.available) {
    return { ok: true, alreadyInstalled: true, message: `GPT4All đã sẵn sàng tại ${existing.baseUrl}!`, gpt4all: existing };
  }
  const env = getEnhancedEnv();
  const attempts = [];

  if (process.platform === 'win32') {
    try {
      await execFileAsync('winget', ['install', '-e', '--id', 'Nomic.GPT4All', '--silent', '--accept-source-agreements', '--accept-package-agreements'], { timeout: 240000, windowsHide: true, env });
      attempts.push('winget:ok');
    } catch (err) {
      attempts.push(`winget:${err?.message?.slice(0, 80) || 'err'}`);
    }
    try {
      await execFileAsync('python', ['-m', 'pip', 'install', '--user', '--upgrade', 'gpt4all'], { timeout: 240000, windowsHide: true, env });
      attempts.push('pip:ok');
    } catch (err) {
      attempts.push(`pip:${err?.message?.slice(0, 80) || 'err'}`);
    }
  } else {
    const pyBin = findExecutableInPath('python3', env) || findExecutableInPath('python', env);
    if (pyBin) {
      try {
        await execFileAsync(pyBin, ['-m', 'pip', 'install', '--user', '--upgrade', '--break-system-packages', 'gpt4all'], { timeout: 240000, env });
        attempts.push('pip3:ok');
      } catch {
        try {
          await execFileAsync(pyBin, ['-m', 'pip', 'install', '--user', '--upgrade', 'gpt4all'], { timeout: 240000, env });
          attempts.push('pip3-legacy:ok');
        } catch (err) {
          attempts.push(`pip3:${err?.message?.slice(0, 80) || 'err'}`);
        }
      }
    }
    if (process.platform === 'linux') {
      const flatpak = findExecutableInPath('flatpak', env);
      if (flatpak) {
        try {
          await execFileAsync(flatpak, ['install', '-y', '--noninteractive', 'flathub', 'io.gpt4all.gpt4all'], { timeout: 240000, env });
          attempts.push('flatpak:ok');
        } catch (err) {
          attempts.push(`flatpak:${err?.message?.slice(0, 80) || 'err'}`);
        }
      }
    }
  }

  const after = await getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1800 }).catch(() => ({ available: false, installed: false }));
  const installedOk = Boolean(after?.available || after?.installed || attempts.some((a) => a.endsWith(':ok')));
  return {
    ok: installedOk,
    attempts,
    gpt4all: after,
    message: installedOk
      ? 'Đã cài đặt & chuẩn bị sẵn GPT4All (Local API Server :4891)!'
      : `Chưa cài tự động được GPT4All (${attempts.join('; ') || 'thiếu pip3/flatpak/winget'}). Có thể tải GPT4All Desktop hoặc nhập Endpoint ngoài.`
  };
}

const PY_GPT4ALL_OPENAI_BRIDGE = [
  'import json, os, sys',
  'from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer',
  'from gpt4all import GPT4All',
  'HOST = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"',
  'PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 4891',
  'MODEL_NAME = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else "Llama 3 8B Instruct"',
  'MODELS_DIR = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None',
  'loaded = {}',
  'def get_model(name):',
  '    key = name or MODEL_NAME',
  '    if key not in loaded:',
  '        loaded[key] = GPT4All(key, model_path=MODELS_DIR, allow_download=True)',
  '    return loaded[key]',
  'class Handler(BaseHTTPRequestHandler):',
  '    def log_message(self, *args): pass',
  '    def _send(self, code, obj):',
  '        raw = json.dumps(obj).encode("utf-8")',
  '        self.send_response(code)',
  '        self.send_header("Content-Type", "application/json")',
  '        self.send_header("Content-Length", str(len(raw)))',
  '        self.end_headers()',
  '        self.wfile.write(raw)',
  '    def do_GET(self):',
  '        if self.path in ("/v1/models", "/models"):',
  '            items = [{"id": MODEL_NAME, "object": "model", "owned_by": "gpt4all"}]',
  '            if MODELS_DIR and os.path.isdir(MODELS_DIR):',
  '                for f in os.listdir(MODELS_DIR):',
  '                    if f.lower().endswith(".gguf") and f != MODEL_NAME:',
  '                        items.append({"id": f, "object": "model", "owned_by": "gpt4all"})',
  '            return self._send(200, {"object": "list", "data": items})',
  '        return self._send(404, {"error": "not_found"})',
  '    def do_POST(self):',
  '        if self.path in ("/v1/chat/completions", "/chat/completions"):',
  '            length = int(self.headers.get("Content-Length", "0") or 0)',
  '            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")',
  '            msgs = body.get("messages") or []',
  '            prompt = "\\n".join([f"{m.get(\'role\',\'user\')}: {m.get(\'content\',\'\')}" for m in msgs])',
  '            req_model = body.get("model") or MODEL_NAME',
  '            if req_model == "auto": req_model = MODEL_NAME',
  '            m = get_model(req_model)',
  '            with m.chat_session():',
  '                reply = m.generate(prompt, max_tokens=int(body.get("max_tokens") or 1024), temp=float(body.get("temperature") or 0.2))',
  '            return self._send(200, {"id": "chatcmpl-gpt4all", "object": "chat.completion", "model": req_model, "choices": [{"index": 0, "message": {"role": "assistant", "content": reply}, "finish_reason": "stop"}]})',
  '        return self._send(404, {"error": "not_found"})',
  'ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()'
].join('\n');

export async function startLocalGpt4All(gpt4allUrl = DEFAULT_GPT4ALL_URL, { gpt4allConfig = null } = {}) {
  const existing = await getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1800 }).catch(() => ({ available: false }));
  if (existing?.available) {
    return { ok: true, alreadyRunning: true, starting: false, gpt4all: existing };
  }
  const env = getEnhancedEnv();
  const { binPath, modelsDir } = findGpt4AllBinary(env);
  const port = Number(gpt4allConfig?.port) || 4891;
  const host = gpt4allConfig?.access === 'lan' ? '0.0.0.0' : '127.0.0.1';
  const modelName = String(gpt4allConfig?.model || existing?.localModelFiles?.[0] || 'Llama 3 8B Instruct').trim();

  if (binPath) {
    const extraArgs = sanitizeSafeExtraArgs(gpt4allConfig?.extraArgs || '');
    try {
      const child = spawn(binPath, extraArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env
      });
      child.unref();
      managedGpt4AllChild = child;
      child.on('exit', () => {
        if (managedGpt4AllChild === child) managedGpt4AllChild = null;
      });
    } catch (err) {
      return { ok: false, error: `Không khởi chạy được GPT4All (${err?.message || err}).` };
    }
  } else {
    // Headless fallback: launch lightweight OpenAI-compatible bridge via Python gpt4all package if installed
    const pyBin = findExecutableInPath('python3', env) || findExecutableInPath('python', env);
    let hasPyGpt4All = false;
    if (pyBin) {
      try {
        await execFileAsync(pyBin, ['-c', 'import gpt4all'], { timeout: 5000, windowsHide: true, env });
        hasPyGpt4All = true;
      } catch {}
    }
    if (!hasPyGpt4All) {
      return {
        ok: false,
        error: 'Chưa cài GPT4All trên máy này. Bấm "⬇️ Cài & Cấu hình sẵn GPT4All" (hoặc cài GPT4All Desktop & bật Local API Server cổng 4891).'
      };
    }
    try {
      const child = spawn(pyBin, ['-c', PY_GPT4ALL_OPENAI_BRIDGE, host, String(port), modelName, modelsDir || getDefaultGpt4AllModelsDir()], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env
      });
      child.unref();
      managedGpt4AllChild = child;
      child.on('exit', () => {
        if (managedGpt4AllChild === child) managedGpt4AllChild = null;
      });
    } catch (err) {
      return { ok: false, error: `Không khởi chạy được GPT4All API Bridge (${err?.message || err}).` };
    }
  }

  let details = null;
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    details = await getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1200 }).catch(() => null);
    if (details?.available) break;
  }
  return {
    ok: true,
    starting: !details?.available,
    gpt4all: details || { available: false, installed: true, starting: true, baseUrl: normalizeGpt4AllBaseUrl(gpt4allConfig?.endpointUrl || gpt4allUrl) }
  };
}

export async function stopLocalGpt4All(gpt4allUrl = DEFAULT_GPT4ALL_URL, { gpt4allConfig = null } = {}) {
  const child = managedGpt4AllChild;
  managedGpt4AllChild = null;
  if (child && child.pid) {
    try {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 4000, windowsHide: true }).catch(() => {});
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch {
          try { child.kill('SIGTERM'); } catch {}
        }
      }
    } catch {}
  }
  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/IM', 'chat.exe', '/F'], { timeout: 4000, windowsHide: true }).catch(() => {});
  } else {
    await execFileAsync('pkill', ['-f', 'gpt4all.*chat'], { timeout: 3000 }).catch(() => {});
  }
  const gpt4all = await getGpt4AllDetails(gpt4allUrl, { gpt4allConfig, timeoutMs: 1200 }).catch(() => ({ available: false }));
  return { ok: true, stopped: !gpt4all?.available, gpt4all };
}

export async function benchmarkLocalEngines({
  ollamaUrl = 'http://127.0.0.1:11434',
  strataUrl = DEFAULT_STRATA_URL,
  basaltUrl = DEFAULT_BASALT_URL,
  magnitudeUrl = DEFAULT_MAGNITUDE_URL,
  unslothUrl = DEFAULT_UNSLOTH_URL,
  unslothConfig = null,
  gpt4allUrl = DEFAULT_GPT4ALL_URL,
  gpt4allConfig = null,
  strataApiKey = ''
} = {}) {
  const oStart = performance.now();
  const [ollama, strata, basalt, magnitude, unsloth, gpt4all] = await Promise.all([
    getOllamaDetails(ollamaUrl).then((d) => ({ ...d, latencyMs: Math.max(1, Math.round(performance.now() - oStart)) })),
    getStrataDetails(strataUrl, { apiKey: strataApiKey }),
    getBasaltDetails(basaltUrl),
    getMagnitudeDetails(magnitudeUrl),
    getUnslothDetails(unslothUrl, { unslothConfig }),
    getGpt4AllDetails(gpt4allUrl, { gpt4allConfig })
  ]);

  const candidates = [];
  if (ollama.available) candidates.push({ name: 'ollama', lat: ollama.latencyMs ?? Infinity });
  if (strata.available) candidates.push({ name: 'strata', lat: strata.latencyMs ?? Infinity });
  if (basalt.available) candidates.push({ name: 'basalt', lat: basalt.latencyMs ?? Infinity });
  if (magnitude.available) candidates.push({ name: 'magnitude', lat: magnitude.latencyMs ?? Infinity });
  if (unsloth.available) candidates.push({ name: 'unsloth', lat: unsloth.latencyMs ?? Infinity });
  if (gpt4all.available) candidates.push({ name: 'gpt4all', lat: gpt4all.latencyMs ?? Infinity });
  candidates.sort((a, b) => a.lat - b.lat);
  const fasterEngine = candidates[0]?.name || 'none';

  return {
    fasterEngine,
    ollama: {
      available: Boolean(ollama.available),
      baseUrl: ollama.baseUrl || ollamaUrl,
      latencyMs: ollama.available ? ollama.latencyMs : null,
      modelCount: (ollama.models || []).length,
      activeModel: ollama.loadedModels?.[0]?.name || ollama.models?.[0]?.name || ''
    },
    strata: {
      available: Boolean(strata.available),
      baseUrl: strata.baseUrl || strataUrl,
      apiBaseUrl: strata.apiBaseUrl || `${strataUrl}/v1`,
      latencyMs: strata.available ? strata.latencyMs : null,
      modelCount: (strata.models || []).length,
      activeModel: strata.activeModel || ''
    },
    basalt: {
      available: Boolean(basalt.available),
      baseUrl: basalt.baseUrl || basaltUrl,
      apiBaseUrl: basalt.apiBaseUrl || `${basaltUrl}/v1`,
      latencyMs: basalt.available ? basalt.latencyMs : null,
      modelCount: (basalt.models || []).length,
      activeModel: basalt.activeModel || ''
    },
    magnitude: {
      available: Boolean(magnitude.available),
      baseUrl: magnitude.baseUrl || magnitudeUrl,
      apiBaseUrl: magnitude.apiBaseUrl || `${magnitudeUrl}/inference/v1`,
      latencyMs: magnitude.available ? magnitude.latencyMs : null,
      modelCount: (magnitude.models || []).length,
      activeModel: magnitude.activeModel || ''
    },
    unsloth: {
      available: Boolean(unsloth.available),
      baseUrl: unsloth.baseUrl || unslothUrl,
      apiBaseUrl: unsloth.apiBaseUrl || `${unslothUrl}/v1`,
      latencyMs: unsloth.available ? unsloth.latencyMs : null,
      modelCount: (unsloth.models || []).length,
      activeModel: unsloth.activeModel || ''
    },
    gpt4all: {
      available: Boolean(gpt4all.available),
      baseUrl: gpt4all.baseUrl || gpt4allUrl,
      apiBaseUrl: gpt4all.apiBaseUrl || `${gpt4allUrl}/v1`,
      latencyMs: gpt4all.available ? gpt4all.latencyMs : null,
      modelCount: (gpt4all.models || []).length,
      activeModel: gpt4all.activeModel || ''
    }
  };
}
