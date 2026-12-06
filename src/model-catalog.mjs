import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { getEnhancedEnv, detectAllAiClis } from './ai-models.mjs';

const execFileAsync = promisify(execFile);

export const MODEL_CATALOG_PATH = path.join(DATA_DIR, 'model-catalog.json');
export const MODEL_CATALOG_MD_PATH = path.join(DATA_DIR, 'live-models-catalog.md');

export const INVALID_MODEL_ERROR_RE = /(invalid model selection|model\s+["'`]?[^\s"'`]+["'`]?\s+is not recognized|unknown model|model[ _-]?not[ _-]?found|model.*does not exist|not a valid model|has been deprecated|deprecated model|decommissioned|retired model|not supported for this account|no access to model|Available models:)/i;

export function isInvalidModelError(text) {
  return INVALID_MODEL_ERROR_RE.test(String(text || ''));
}

export function extractInvalidModelName(text) {
  const s = String(text || '');
  const m1 = s.match(/model\s+["'`]?([^"'`\r\n:]+?)["'`]?\s+(?:is not recognized|not found|does not exist|is deprecated|has been deprecated|is not supported)/i);
  if (m1?.[1]) return m1[1].trim();
  const m2 = s.match(/--model\s+["']([^"']+)["']/i);
  if (m2?.[1]) return m2[1].trim();
  return '';
}

export function parseAvailableModelsFromOutput(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/);
  const found = [];
  const seen = new Set();
  const push = (val) => {
    const clean = String(val || '')
      .replace(/^[\s\-*•>]+/, '')
      .replace(/\s+\(default\)\s*$/i, '')
      .trim();
    if (!clean || clean.length < 2 || clean.length > 120) return;
    if (/^(usage|error|warning|options|available models|run |note:|tip:|http)/i.test(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    found.push(clean);
  };

  // 1. Parse explicit "Available models:" / "Supported models:" indented blocks (Antigravity, Gemini CLI, etc.)
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(available models|supported models|valid models|known models)\s*:/i.test(line)) {
      const afterColon = line.replace(/^\s*(available models|supported models|valid models|known models)\s*:/i, '').trim();
      if (afterColon) {
        for (const part of afterColon.split(/[,;]+/)) push(part);
      }
      inBlock = true;
      continue;
    }
    if (inBlock) {
      if (!line.trim()) {
        if (found.length > 0) inBlock = false;
        continue;
      }
      if (/^(\s{2,}|\t|\s*[-*•]\s+)/.test(line)) {
        push(line);
      } else {
        inBlock = false;
      }
    }
  }

  return found;
}

export function classifyModelTiers(models = []) {
  const list = [...new Set((models || []).map((m) => String(m || '').trim()).filter(Boolean))];
  if (list.length === 0) {
    return { saver: '', fast: '', coding: '', reasoning: '' };
  }

  const pickByPatterns = (patterns, fallbackIdx = 0) => {
    for (const re of patterns) {
      const hit = list.find((m) => re.test(m));
      if (hit) return hit;
    }
    return list[Math.min(fallbackIdx, list.length - 1)] || list[0];
  };

  const saver = pickByPatterns([
    /\(low\)/i,
    /flash-lite|lite\b/i,
    /\bnano\b|\bmini\b|\bhaiku\b|\bsmall\b|\b8b\b|:free\b|\bfast\b/i,
    /\(medium\)|flash\b/i
  ], list.length - 1);

  const fast = pickByPatterns([
    /\(medium\)/i,
    /\bflash\b(?!-lite)/i,
    /\bmini\b|\bsonnet\b|\bturbo\b|\bchat\b|\bstandard\b/i,
    /\(low\)/i
  ], 0);

  const coding = pickByPatterns([
    /\(high\)/i,
    /coder|codestral/i,
    /\bsonnet\b|\bpro\b/i,
    /\(xhigh\)|\bopus\b|\bo4\b|\bgpt-5|\bgpt-4\.1/i,
    /\(medium\)/i
  ], 0);

  const reasoning = pickByPatterns([
    /\(xhigh\)/i,
    /\bultra\b|\bopus\b|\breasoner\b|\bthinking\b|\bo3\b|\br1\b/i,
    /\(high\)/i,
    /\bpro\b|\bmax\b/i
  ], 0);

  return { saver, fast, coding, reasoning };
}

function makeEntryKey({ nodeId, appType, app, accountKey }) {
  return `${String(nodeId || 'local').trim()}::${String(appType || 'cli').trim()}::${String(app || '').trim().toLowerCase()}::${String(accountKey || 'default').trim().toLowerCase()}`;
}

async function execProbe(bin, args, { env, timeoutMs = 12000 } = {}) {
  try {
    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(bin || ''));
    const { stdout, stderr } = isWinBatch
      ? await execFileAsync(
          'cmd.exe',
          ['/d', '/s', '/c', `"${bin}" ${args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ')}`],
          { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true, env }
        )
      : await execFileAsync(bin, args, {
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          env
        });
    return { exitCode: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (err) {
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || err.message || '')
    };
  }
}

export function buildRemoteCliProbeCommand(engine) {
  const eng = String(engine || '').trim().toLowerCase();
  if (eng === 'agy') return 'agy -p ping --model __tunlink_probe_invalid__ --output-format text 2>&1 || agy models 2>&1 || true';
  if (eng === 'opencode') return 'opencode models 2>&1 || true';
  if (eng === 'gemini') return 'gemini -m __tunlink_probe_invalid__ -p ping 2>&1 || true';
  if (eng === 'claude') return 'claude -p ping --model __tunlink_probe_invalid__ 2>&1 || true';
  if (eng === 'codex') return 'codex exec -m __tunlink_probe_invalid__ ping 2>&1 || true';
  return '';
}

export function parseCliProbeOutputForEngine(engine, combinedText) {
  const eng = String(engine || '').trim().toLowerCase();
  const raw = String(combinedText || '');
  if (eng === 'opencode') {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && /^[a-z0-9_.-]+\/[a-z0-9_.:-]+$/i.test(l));
    if (lines.length > 0) return [...new Set(lines)].slice(0, 60);
  }
  return parseAvailableModelsFromOutput(raw);
}

function readLocalCliConfigModels(engine, customEnv = null) {
  const home = customEnv?.HOME || customEnv?.USERPROFILE || os.homedir();
  const models = [];
  const push = (v) => {
    const clean = String(v || '').trim();
    if (clean && !models.includes(clean)) models.push(clean);
  };

  try {
    if (engine === 'gemini') {
      const p = path.join(home, '.gemini', 'settings.json');
      if (fs.existsSync(p)) {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (j?.model?.name) push(j.model.name);
        if (typeof j?.model === 'string') push(j.model);
        if (Array.isArray(j?.models)) j.models.forEach(push);
      }
      if (customEnv?.GEMINI_MODEL) push(customEnv.GEMINI_MODEL);
    } else if (engine === 'claude') {
      const p = path.join(home, '.claude', 'settings.json');
      if (fs.existsSync(p)) {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (typeof j?.model === 'string') push(j.model);
        if (j?.env?.ANTHROPIC_MODEL) push(j.env.ANTHROPIC_MODEL);
      }
      if (customEnv?.ANTHROPIC_MODEL) push(customEnv.ANTHROPIC_MODEL);
    } else if (engine === 'codex') {
      const tomlPath = path.join(home, '.codex', 'config.toml');
      if (fs.existsSync(tomlPath)) {
        const raw = fs.readFileSync(tomlPath, 'utf8');
        const m = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        if (m?.[1]) push(m[1]);
      }
      const jsonPath = path.join(home, '.codex', 'config.json');
      if (fs.existsSync(jsonPath)) {
        const j = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        if (typeof j?.model === 'string') push(j.model);
      }
    } else if (engine === 'agy') {
      for (const candidate of [
        path.join(home, '.gemini', 'antigravity', 'settings.json'),
        path.join(home, '.antigravity', 'settings.json')
      ]) {
        if (fs.existsSync(candidate)) {
          const j = JSON.parse(fs.readFileSync(candidate, 'utf8'));
          if (typeof j?.model === 'string') push(j.model);
          if (Array.isArray(j?.customModels)) {
            for (const cm of j.customModels) push(typeof cm === 'string' ? cm : cm?.name || cm?.id);
          }
        }
      }
    }
  } catch {}

  return models;
}

export async function probeCliEngineModels({
  engine,
  executablePath = '',
  customEnv = null,
  timeoutMs = 12000
} = {}) {
  const eng = String(engine || '').trim().toLowerCase();
  const isWin = process.platform === 'win32';
  const env = customEnv ? { ...customEnv } : { ...getEnhancedEnv() };
  const bin = executablePath || (isWin ? `${eng}.cmd` : eng);

  let discovered = [];
  let source = 'cli_probe';
  let error = '';

  if (eng === 'agy') {
    // 1. Instant zero-token model catalog discovery: invalid model probe causes agy to print its exact Available models for the logged-in account!
    const probe = await execProbe(bin, ['-p', 'ping', '--model', '__tunlink_probe_invalid__', '--output-format', 'text'], { env, timeoutMs });
    discovered = parseAvailableModelsFromOutput(`${probe.stdout}\n${probe.stderr}`);
    if (discovered.length === 0) {
      // 2. Fallback: try `agy models`
      const mRes = await execProbe(bin, ['models'], { env, timeoutMs });
      discovered = parseAvailableModelsFromOutput(`Available models:\n${mRes.stdout}\n${mRes.stderr}`);
      if (discovered.length === 0 && probe.exitCode !== 0) {
        error = (probe.stderr || probe.stdout || '').trim().slice(0, 240);
      }
    }
  } else if (eng === 'opencode') {
    const mRes = await execProbe(bin, ['models'], { env, timeoutMs });
    const lines = `${mRes.stdout}\n${mRes.stderr}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && /^[a-z0-9_.-]+\/[a-z0-9_.:-]+$/i.test(l));
    discovered = [...new Set(lines)].slice(0, 60);
    if (discovered.length === 0) {
      discovered = parseAvailableModelsFromOutput(`${mRes.stdout}\n${mRes.stderr}`);
    }
    if (discovered.length === 0 && mRes.exitCode !== 0) {
      error = (mRes.stderr || mRes.stdout || '').trim().slice(0, 240);
    }
  } else if (eng === 'gemini') {
    const probe = await execProbe(bin, ['-m', '__tunlink_probe_invalid__', '-p', 'ping'], { env, timeoutMs });
    discovered = parseAvailableModelsFromOutput(`${probe.stdout}\n${probe.stderr}`);
    if (discovered.length === 0) {
      const cfgModels = readLocalCliConfigModels('gemini', env);
      if (cfgModels.length > 0) {
        discovered = cfgModels;
        source = 'config_only';
      }
    }
  } else if (eng === 'claude') {
    const probe = await execProbe(bin, ['-p', 'ping', '--model', '__tunlink_probe_invalid__'], { env, timeoutMs });
    discovered = parseAvailableModelsFromOutput(`${probe.stdout}\n${probe.stderr}`);
    if (discovered.length === 0) {
      const cfgModels = readLocalCliConfigModels('claude', env);
      if (cfgModels.length > 0) {
        discovered = cfgModels;
        source = 'config_only';
      }
    }
  } else if (eng === 'codex') {
    const probe = await execProbe(bin, ['exec', '-m', '__tunlink_probe_invalid__', 'ping'], { env, timeoutMs });
    discovered = parseAvailableModelsFromOutput(`${probe.stdout}\n${probe.stderr}`);
    if (discovered.length === 0) {
      const cfgModels = readLocalCliConfigModels('codex', env);
      if (cfgModels.length > 0) {
        discovered = cfgModels;
        source = 'config_only';
      }
    }
  } else {
    const cfgModels = readLocalCliConfigModels(eng, env);
    if (cfgModels.length > 0) {
      discovered = cfgModels;
      source = 'config_only';
    }
  }

  return {
    ok: discovered.length > 0,
    models: discovered,
    tiers: classifyModelTiers(discovered),
    source,
    error
  };
}

export async function probeExternalApiModels(providerRecord, { timeoutMs = 10000 } = {}) {
  const provider = String(providerRecord?.provider || 'custom').toLowerCase();
  const apiKey = String(providerRecord?.apiKey || '').trim();
  const baseUrl = String(providerRecord?.baseUrl || '').replace(/\/+$/, '');
  if (!apiKey || !baseUrl) {
    return { ok: false, models: [], error: 'Thiếu API Key hoặc Base URL.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let url = `${baseUrl}/models`;
    const headers = { Accept: 'application/json' };

    if (provider === 'anthropic' || providerRecord?.protocol === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (provider === 'gemini' && baseUrl.includes('generativelanguage.googleapis.com')) {
      url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, models: [], error: `HTTP ${res.status}: ${txt.slice(0, 140)}` };
    }
    const json = await res.json();
    const rawList = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
      ? json.models
      : Array.isArray(json)
      ? json
      : [];

    const models = [];
    const seen = new Set();
    for (const item of rawList) {
      // Skip Gemini models that do not support generateContent (e.g. embedding/aqa)
      if (provider === 'gemini' && Array.isArray(item?.supportedGenerationMethods)) {
        if (!item.supportedGenerationMethods.includes('generateContent')) continue;
      }
      let id = typeof item === 'string' ? item : String(item?.id || item?.name || '').trim();
      if (!id) continue;
      if (id.startsWith('models/')) id = id.slice('models/'.length);
      if (/embedding|whisper|tts|dall-e|moderation|audio|image-gen|rerank/i.test(id)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      models.push(id);
    }

    return {
      ok: models.length > 0,
      models: models.slice(0, 80),
      tiers: classifyModelTiers(models.slice(0, 80)),
      source: 'api_models',
      error: ''
    };
  } catch (err) {
    return { ok: false, models: [], error: err.message || 'Lỗi kết nối API /models' };
  } finally {
    clearTimeout(timer);
  }
}

export class ModelCatalogManager {
  constructor({
    storagePath = MODEL_CATALOG_PATH,
    markdownPath = MODEL_CATALOG_MD_PATH,
    getConfig = () => ({}),
    getLinkedNodes = async () => [],
    aiPool = null,
    peerFetch = null,
    worklog = null,
    nowProvider = () => new Date()
  } = {}) {
    this.storagePath = storagePath;
    this.markdownPath = markdownPath;
    this.getConfig = getConfig;
    this.getLinkedNodes = getLinkedNodes;
    this.aiPool = aiPool;
    this.peerFetch = peerFetch;
    this.worklog = worklog;
    this.nowProvider = nowProvider;
    this.refreshInFlight = false;
    this.state = this.load();
  }

  _nowIso() {
    const d = this.nowProvider();
    return (d instanceof Date ? d : new Date(d)).toISOString();
  }

  defaultState() {
    return {
      updatedAt: null,
      entries: {},
      history: []
    };
  }

  load() {
    ensureDataDir();
    const dir = path.dirname(this.storagePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(this.storagePath)) {
      return this.defaultState();
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      return {
        updatedAt: parsed.updatedAt || null,
        entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 40) : []
      };
    } catch {
      return this.defaultState();
    }
  }

  save() {
    const dir = path.dirname(this.storagePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.state.history = (this.state.history || []).slice(0, 40);
    fs.writeFileSync(this.storagePath, JSON.stringify(this.state, null, 2), 'utf8');
    this.writeMarkdownReference();
  }

  upsertEntry({
    nodeId = '',
    nodeName = '',
    appType = 'cli',
    app = '',
    accountKey = 'default',
    accountLabel = 'Mặc định',
    accountEmail = '',
    models = [],
    deprecated = [],
    status = 'verified',
    source = 'cli_probe',
    error = ''
  } = {}) {
    const cfg = this.getConfig() || {};
    const nid = String(nodeId || cfg.nodeId || 'local').trim();
    const nname = String(nodeName || cfg.nodeName || nid).trim();
    const cleanApp = String(app || '').trim().toLowerCase();
    if (!cleanApp) return null;

    const key = makeEntryKey({ nodeId: nid, appType, app: cleanApp, accountKey });
    const prev = this.state.entries[key] || null;
    const cleanModels = [...new Set((models || []).map((m) => String(m || '').trim()).filter(Boolean))];
    const prevModels = Array.isArray(prev?.models) ? prev.models : [];

    // Any previously known model missing from a fresh verified probe becomes deprecated!
    const nextDeprecated = new Set([...(prev?.deprecated || []), ...(deprecated || [])].map((m) => String(m || '').trim()).filter(Boolean));
    if (cleanModels.length > 0 && (status === 'verified' || status === 'error_healed')) {
      for (const oldM of prevModels) {
        if (!cleanModels.includes(oldM)) nextDeprecated.add(oldM);
      }
      for (const liveM of cleanModels) {
        nextDeprecated.delete(liveM);
      }
    }

    const finalModels = cleanModels.length > 0 ? cleanModels : prevModels;
    const entry = {
      key,
      nodeId: nid,
      nodeName: nname,
      appType,
      app: cleanApp,
      accountKey: String(accountKey || 'default').trim(),
      accountLabel: String(accountLabel || accountKey || 'Mặc định').trim(),
      accountEmail: String(accountEmail || '').trim(),
      models: finalModels,
      tiers: classifyModelTiers(finalModels),
      deprecated: [...nextDeprecated].slice(0, 50),
      status: cleanModels.length > 0 ? status : (prev?.models?.length ? prev.status : (error ? 'error' : 'empty')),
      source,
      error: String(error || '').slice(0, 240),
      checkedAt: this._nowIso()
    };

    this.state.entries[key] = entry;
    this.state.updatedAt = entry.checkedAt;

    // Sync live verified CLI models straight into AiPool so rotation NEVER picks deprecated models again!
    if (appType === 'cli' && cleanModels.length > 0 && this.aiPool && typeof this.aiPool.applyDiscoveredCliModels === 'function') {
      this.aiPool.applyDiscoveredCliModels({
        engine: cleanApp,
        models: cleanModels,
        tiers: entry.tiers,
        deprecated: entry.deprecated,
        nodeId: nid,
        accountKey: entry.accountKey,
        accountEmail: entry.accountEmail
      });
    }

    this.save();
    return entry;
  }

  /**
   * Called instantly by executor.mjs when ANY CLI rejects a deprecated/invalid model!
   * Parses `Available models:`, updates catalog + aiPool immediately, and returns a live replacement model.
   */
  recordRuntimeModelError({
    nodeId = '',
    nodeName = '',
    app = '',
    accountKey = 'default',
    accountLabel = 'Mặc định',
    accountEmail = '',
    failedModel = '',
    errorOutput = ''
  } = {}) {
    const discovered = parseAvailableModelsFromOutput(errorOutput);
    const badModel = String(failedModel || extractInvalidModelName(errorOutput) || '').trim();
    const entry = this.upsertEntry({
      nodeId,
      nodeName,
      appType: 'cli',
      app,
      accountKey,
      accountLabel,
      accountEmail,
      models: discovered,
      deprecated: badModel ? [badModel] : [],
      status: discovered.length > 0 ? 'error_healed' : 'error',
      source: 'live_error',
      error: badModel ? `Model "${badModel}" không còn hợp lệ` : ''
    });

    const tiers = entry?.tiers || classifyModelTiers(discovered);
    const replacementModel = tiers.coding || tiers.fast || discovered[0] || '';
    return {
      badModel,
      discoveredModels: discovered,
      tiers,
      replacementModel,
      entry
    };
  }

  getModelsFor({ nodeId = '', appType = 'cli', app = '', accountKey = '', accountEmail = '' } = {}) {
    const cleanApp = String(app || '').trim().toLowerCase();
    const list = Object.values(this.state.entries || {}).filter(
      (e) => e && e.appType === appType && e.app === cleanApp && Array.isArray(e.models) && e.models.length > 0
    );
    if (list.length === 0) return null;

    const accKeyLow = String(accountKey || '').trim().toLowerCase();
    const emailLow = String(accountEmail || '').trim().toLowerCase();

    // Priority 1: Exact (node + account)
    const exact = list.find(
      (e) => (!nodeId || e.nodeId === nodeId) &&
        ((accKeyLow && e.accountKey.toLowerCase() === accKeyLow) || (emailLow && e.accountEmail.toLowerCase() === emailLow))
    );
    if (exact) return exact;

    // Priority 2: Exact account on any node
    if (accKeyLow || emailLow) {
      const sameAcc = list.find(
        (e) => (accKeyLow && e.accountKey.toLowerCase() === accKeyLow) || (emailLow && e.accountEmail.toLowerCase() === emailLow)
      );
      if (sameAcc) return sameAcc;
    }

    // Priority 3: Exact node default
    if (nodeId) {
      const sameNode = list.find((e) => e.nodeId === nodeId);
      if (sameNode) return sameNode;
    }

    // Priority 4: Most recently verified entry for this app
    list.sort((a, b) => new Date(b.checkedAt || 0).getTime() - new Date(a.checkedAt || 0).getTime());
    return list[0];
  }

  getDeprecatedModelsFor(app) {
    const cleanApp = String(app || '').trim().toLowerCase();
    const out = new Set();
    for (const e of Object.values(this.state.entries || {})) {
      if (e && e.app === cleanApp && Array.isArray(e.deprecated)) {
        for (const d of e.deprecated) out.add(d);
      }
    }
    return [...out];
  }

  async probeLocalMachine() {
    const cfg = this.getConfig() || {};
    const nodeId = cfg.nodeId || 'local';
    const nodeName = cfg.nodeName || os.hostname();
    const results = [];

    // 1. Probe all installed AI CLIs (default account + each configured CLI account in aiPool!)
    const cliMap = await detectAllAiClis(true).catch(() => ({}));
    const installedClis = Object.values(cliMap)
      .filter((c) => c && c.available);

    const cliAccounts = this.aiPool?.vault?.cliAccounts || [];
    for (const cliInfo of installedClis) {
      const eng = cliInfo.id;
      const poolFallback = this.aiPool?.vault?.cliModelPools?.[eng]?.models || [];

      // Probe system default logged-in account
      const defRes = await probeCliEngineModels({ engine: eng, executablePath: cliInfo.path || '' });
      const defModels = defRes.models.length > 0 ? defRes.models : poolFallback;
      const defEntry = this.upsertEntry({
        nodeId,
        nodeName,
        appType: 'cli',
        app: eng,
        accountKey: 'default',
        accountLabel: 'Tài khoản mặc định máy',
        models: defModels,
        status: defRes.ok ? 'verified' : (defModels.length > 0 ? 'config_only' : 'error'),
        source: defRes.ok ? defRes.source : (defModels.length > 0 ? 'cli_pool_default' : defRes.source),
        error: defRes.ok ? '' : defRes.error
      });
      if (defEntry) results.push(defEntry);

      // Probe each enabled isolated account profile for this CLI
      const matchingAccounts = cliAccounts.filter(
        (a) => a && a.enabled !== false && (a.engine === 'all' || a.engine === eng || a.platforms?.[eng])
      );
      for (const acc of matchingAccounts) {
        const customEnv = typeof this.aiPool?.buildAccountEnv === 'function'
          ? this.aiPool.buildAccountEnv(acc)
          : null;
        const accRes = await probeCliEngineModels({ engine: eng, executablePath: cliInfo.path || '', customEnv });
        const accModels = accRes.models.length > 0 ? accRes.models : defModels;
        const accEntry = this.upsertEntry({
          nodeId,
          nodeName,
          appType: 'cli',
          app: eng,
          accountKey: acc.accountEmail || acc.id,
          accountLabel: acc.label || acc.accountEmail || acc.id,
          accountEmail: acc.accountEmail || '',
          models: accModels,
          status: accRes.ok ? 'verified' : (accModels.length > 0 ? 'config_only' : 'error'),
          source: accRes.ok ? accRes.source : (accModels.length > 0 ? 'cli_pool_default' : accRes.source),
          error: accRes.ok ? '' : accRes.error
        });
        if (accEntry) results.push(accEntry);
      }
    }

    // 2. Probe all enabled External API keys in aiPool (per account/key!)
    const apiKeys = typeof this.aiPool?.getDecryptedApiProvidersForProbe === 'function'
      ? this.aiPool.getDecryptedApiProvidersForProbe()
      : (this.aiPool?.vault?.apiKeys || []);
    for (const keyRec of apiKeys) {
      if (!keyRec || keyRec.enabled === false) continue;
      const apiRes = await probeExternalApiModels(keyRec);
      const deprecated = [];
      if (apiRes.ok && keyRec.model && !apiRes.models.includes(keyRec.model)) {
        deprecated.push(keyRec.model);
      }
      const apiEntry = this.upsertEntry({
        nodeId,
        nodeName,
        appType: 'api',
        app: keyRec.provider || 'custom',
        accountKey: keyRec.id || keyRec.label,
        accountLabel: keyRec.label || `${keyRec.provider} API`,
        accountEmail: keyRec.accountEmail || '',
        models: apiRes.ok ? apiRes.models : (keyRec.model ? [keyRec.model] : []),
        deprecated,
        status: apiRes.ok ? 'verified' : 'error',
        source: apiRes.ok ? 'api_models' : 'config_only',
        error: apiRes.error
      });
      if (apiEntry) results.push(apiEntry);
    }

    return {
      ok: true,
      nodeId,
      nodeName,
      checkedCount: results.length,
      verifiedCount: results.filter((r) => r.status === 'verified' || r.status === 'error_healed').length,
      entries: results
    };
  }

  mergeRemoteEntries(remoteEntries = []) {
    let merged = 0;
    for (const raw of remoteEntries || []) {
      if (!raw || !raw.app) continue;
      this.upsertEntry({
        nodeId: raw.nodeId,
        nodeName: raw.nodeName,
        appType: raw.appType || 'cli',
        app: raw.app,
        accountKey: raw.accountKey || 'default',
        accountLabel: raw.accountLabel || 'Mặc định',
        accountEmail: raw.accountEmail || '',
        models: Array.isArray(raw.models) ? raw.models : [],
        deprecated: Array.isArray(raw.deprecated) ? raw.deprecated : [],
        status: raw.status || 'verified',
        source: raw.source || 'peer_sync',
        error: raw.error || ''
      });
      merged++;
    }
    return merged;
  }

  async refreshAll({ includePeers = true, reason = 'manual' } = {}) {
    if (this.refreshInFlight) {
      return { ok: false, skipped: true, error: 'Đang quét danh mục model, vui lòng đợi giây lát.' };
    }
    this.refreshInFlight = true;
    const startedAt = this._nowIso();

    try {
      const localRes = await this.probeLocalMachine();
      const nodes = await Promise.resolve(this.getLinkedNodes()).catch(() => []);
      const cfg = this.getConfig() || {};

      // Collect Ollama live models from all online nodes
      for (const n of nodes || []) {
        if (!n || !n.online) continue;
        const ollamaModels = (n.ollama?.models || []).map((m) => m.name).filter(Boolean);
        if (ollamaModels.length > 0) {
          this.upsertEntry({
            nodeId: n.nodeId,
            nodeName: n.nodeName,
            appType: 'ollama',
            app: 'ollama',
            accountKey: 'local',
            accountLabel: 'Ollama Cục bộ',
            models: ollamaModels,
            status: 'verified',
            source: 'ollama'
          });
        }
      }

      // Ask remote online peers (e.g. Ubuntu) to probe THEIR installed CLIs & logged-in accounts!
      const peerReports = [];
      if (includePeers && typeof this.peerFetch === 'function') {
        const remotePeers = (nodes || []).filter((n) => n && n.online && !n.isSelf && n.deviceType !== 'mobile' && n.platform !== 'android');
        for (const pNode of remotePeers) {
          const peerCfg = cfg.trustedPeers?.[pNode.nodeId];
          if (!peerCfg) continue;
          try {
            const r = await this.peerFetch({ node: pNode, peer: peerCfg, isSelf: false }, '/api/peer-ai/model-catalog/refresh', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reason })
            });
            if (r.ok) {
              const data = await r.json();
              const count = this.mergeRemoteEntries(data.entries || []);
              peerReports.push({ nodeId: pNode.nodeId, nodeName: pNode.nodeName, ok: true, count });
            } else {
              // Fallback for older peer versions (before v5.6.0): probe installed CLIs directly via /api/control/exec!
              const remoteClis = Object.values(pNode.agents || {}).filter((a) => a && a.available).map((a) => a.id);
              let fallbackCount = 0;
              for (const eng of remoteClis) {
                const probeCmd = buildRemoteCliProbeCommand(eng);
                let models = [];
                let src = 'remote_exec_probe';
                let probeErr = '';
                if (probeCmd) {
                  try {
                    const exRes = await this.peerFetch({ node: pNode, peer: peerCfg, isSelf: false }, '/api/control/exec', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ command: probeCmd, timeoutMs: 15000 })
                    });
                    if (exRes.ok) {
                      const exData = await exRes.json();
                      const outText = `${exData.stdout || ''}\n${exData.stderr || ''}\n${exData.output || ''}`;
                      models = parseCliProbeOutputForEngine(eng, outText);
                    } else {
                      probeErr = `HTTP ${exRes.status}`;
                    }
                  } catch (e) {
                    probeErr = e.message;
                  }
                }
                const fallbackPool = this.aiPool?.vault?.cliModelPools?.[eng]?.models || [];
                const finalModels = models.length > 0 ? models : fallbackPool;
                const activeAcc = pNode.aiPoolSummary?.activeAccountEmail || '';
                const entry = this.upsertEntry({
                  nodeId: pNode.nodeId,
                  nodeName: pNode.nodeName,
                  appType: 'cli',
                  app: eng,
                  accountKey: activeAcc || 'default',
                  accountLabel: activeAcc || 'Tài khoản mặc định máy',
                  accountEmail: activeAcc,
                  models: finalModels,
                  status: models.length > 0 ? 'verified' : (finalModels.length > 0 ? 'config_only' : 'error'),
                  source: models.length > 0 ? src : 'cli_pool_default',
                  error: models.length > 0 ? '' : probeErr
                });
                if (entry) fallbackCount++;
              }
              peerReports.push({
                nodeId: pNode.nodeId,
                nodeName: pNode.nodeName,
                ok: fallbackCount > 0,
                count: fallbackCount,
                fallbackViaExec: true,
                error: fallbackCount > 0 ? '' : `HTTP ${r.status}`
              });
            }
          } catch (err) {
            peerReports.push({ nodeId: pNode.nodeId, nodeName: pNode.nodeName, ok: false, error: err.message });
          }
        }

        // Push merged cluster catalog back to remote peers so every node's AI & executor knows live models!
        const allEntries = Object.values(this.state.entries || {});
        for (const pNode of remotePeers) {
          const peerCfg = cfg.trustedPeers?.[pNode.nodeId];
          if (!peerCfg) continue;
          try {
            await this.peerFetch({ node: pNode, peer: peerCfg, isSelf: false }, '/api/peer-ai/model-catalog/sync', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ entries: allEntries })
            });
          } catch {}
        }
      }

      const allEntries = Object.values(this.state.entries || {});
      const totalModels = allEntries.reduce((acc, e) => acc + (e.models?.length || 0), 0);
      const deprecatedCount = allEntries.reduce((acc, e) => acc + (e.deprecated?.length || 0), 0);

      const histItem = {
        at: this._nowIso(),
        startedAt,
        reason,
        entryCount: allEntries.length,
        totalModels,
        deprecatedCount,
        peerReports
      };
      this.state.history.unshift(histItem);
      this.state.updatedAt = histItem.at;
      this.save();

      if (this.worklog && typeof this.worklog.addReport === 'function') {
        this.worklog.addReport({
          agent: 'Model Catalog',
          engine: 'model-catalog',
          title: 'Cập nhật danh mục Model AI sống (Toàn bộ App & Tài khoản)',
          report: `Đã kiểm tra ${allEntries.length} nguồn (${totalModels} model khả dụng, ${deprecatedCount} model bị loại/khai tử).`,
          status: 'done',
          source: 'model-catalog',
          broadcast: false
        });
      }

      return {
        ok: true,
        localRes,
        peerReports,
        summary: `Đã cập nhật ${allEntries.length} nguồn ứng dụng/tài khoản (${totalModels} model đang hoạt động, chặn ${deprecatedCount} model lỗi thời/khai tử).`,
        catalog: this.getPublicState()
      };
    } finally {
      this.refreshInFlight = false;
    }
  }

  writeMarkdownReference() {
    try {
      const dir = path.dirname(this.markdownPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const entries = Object.values(this.state.entries || {}).sort((a, b) =>
        `${a.nodeName}:${a.appType}:${a.app}`.localeCompare(`${b.nodeName}:${b.appType}:${b.app}`)
      );
      const lines = [
        '# TunLink Live AI Model Catalog (Auto-Updated)',
        `Updated: ${this.state.updatedAt || 'never'}`,
        '',
        'Danh sách model thực tế còn hoạt động theo từng Máy, Ứng dụng (CLI / API / Ollama) và Tài khoản đăng nhập. Các AI Agent hãy luôn chọn đúng model trong danh sách này và tránh các model đã bị đánh dấu khai tử.',
        ''
      ];
      for (const e of entries) {
        const badge = e.appType === 'cli' ? 'CLI' : (e.appType === 'api' ? 'API' : 'Ollama');
        const acc = e.accountEmail ? `${e.accountLabel} (${e.accountEmail})` : e.accountLabel;
        lines.push(`## [${badge}] ${e.app.toUpperCase()} — ${e.nodeName} • ${acc}`);
        lines.push(`- Trạng thái: ${e.status} (${e.checkedAt || ''})`);
        lines.push(`- Model khả dụng (${e.models.length}): ${e.models.length > 0 ? e.models.join(', ') : '(chưa phát hiện)'}`);
        if (e.tiers?.coding || e.tiers?.fast) {
          lines.push(`- Gợi ý theo vai trò: Saver=\`${e.tiers.saver}\` | Fast=\`${e.tiers.fast}\` | Coding=\`${e.tiers.coding}\` | Reasoning=\`${e.tiers.reasoning}\``);
        }
        if (e.deprecated?.length > 0) {
          lines.push(`- ❌ Đã khai tử / Không hợp lệ (KHÔNG DÙNG): ${e.deprecated.join(', ')}`);
        }
        lines.push('');
      }
      fs.writeFileSync(this.markdownPath, lines.join('\n'), 'utf8');
    } catch {}
  }

  getPromptSummaryForAgents(maxEntries = 18) {
    const entries = Object.values(this.state.entries || {})
      .filter((e) => e && Array.isArray(e.models) && e.models.length > 0)
      .slice(0, maxEntries);
    if (entries.length === 0) return '';
    const lines = ['Danh mục Model AI thực tế đang hoạt động (theo Máy / Ứng dụng / Tài khoản):'];
    for (const e of entries) {
      const acc = e.accountEmail || e.accountLabel || 'default';
      const depNote = e.deprecated?.length ? ` | ❌ Cấm dùng (khai tử): ${e.deprecated.slice(0, 4).join(', ')}` : '';
      lines.push(`- ${e.nodeName} [${e.appType.toUpperCase()}:${e.app} • ${acc}]: ${e.models.slice(0, 8).join(', ')}${depNote}`);
    }
    return lines.join('\n');
  }

  getPublicState() {
    const entries = Object.values(this.state.entries || {}).sort((a, b) =>
      `${a.appType}:${a.app}:${a.nodeName}`.localeCompare(`${b.appType}:${b.app}:${b.nodeName}`)
    );
    const totalModels = entries.reduce((acc, e) => acc + (e.models?.length || 0), 0);
    const deprecatedTotal = entries.reduce((acc, e) => acc + (e.deprecated?.length || 0), 0);
    return {
      updatedAt: this.state.updatedAt,
      refreshInFlight: this.refreshInFlight,
      markdownPath: this.markdownPath,
      counts: {
        sources: entries.length,
        models: totalModels,
        deprecated: deprecatedTotal
      },
      entries,
      history: (this.state.history || []).slice(0, 12)
    };
  }
}
