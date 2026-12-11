/**
 * TunLink Connect & Integration Hub — API Key & Tenant Scope Manager.
 *
 * One TunLink installation can serve many third-party apps (Cursor, VS Code,
 * OpenCode, n8n, Cline, custom scripts...). Each app gets its own key with:
 *   - per-minute rate limit (sliding 60s window)
 *   - daily request quota
 *   - model allow-list (exact, prefix `swarm/*` or `*`)
 *   - tier preset (free / standard / pro / unlimited)
 *   - instant revocation (old key returns HTTP 401)
 *
 * Only a SHA-256 hash of each secret is stored on disk. The plaintext secret
 * is returned exactly once, at creation/rotation time.
 */
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ensurePrivateDir,
  readJsonFile,
  writeJsonAtomic,
  sha256Hex,
  randomId,
  todayKey,
  clampInt,
  truncate
} from './store.mjs';

export const HUB_KEY_PREFIX = 'sk-hub-';
export const HUB_KEYS_FILE = 'hub-keys.json';

export const TIER_PRESETS = {
  free: { label: 'Free', rpmLimit: 10, dailyRequestLimit: 200, allowedModels: ['swarm/auto', 'swarm/fast'] },
  standard: { label: 'Standard', rpmLimit: 60, dailyRequestLimit: 5000, allowedModels: ['*'] },
  pro: { label: 'Pro', rpmLimit: 240, dailyRequestLimit: 50000, allowedModels: ['*'] },
  unlimited: { label: 'Unlimited', rpmLimit: 0, dailyRequestLimit: 0, allowedModels: ['*'] }
};

export const APP_PRESETS = [
  'Cursor',
  'VS Code / Continue',
  'OpenCode',
  'Cline / Roo Code',
  'n8n',
  'LangChain',
  'Obsidian',
  'Chatbot / Web',
  'Custom App'
];

function cleanModels(input, fallback = ['*']) {
  const list = Array.isArray(input)
    ? input
    : String(input || '')
        .split(',')
        .map((s) => s.trim());
  const out = Array.from(new Set(list.map((s) => String(s || '').trim()).filter(Boolean)));
  return out.length > 0 ? out.slice(0, 60) : fallback;
}

export function matchesAllowedModels(allowedModels, requestedModel) {
  const list = Array.isArray(allowedModels) && allowedModels.length > 0 ? allowedModels : ['*'];
  const target = String(requestedModel || '').trim();
  if (!target) return false;
  return list.some((raw) => {
    const pat = String(raw || '').trim();
    if (!pat) return false;
    if (pat === '*') return true;
    if (pat.endsWith('*')) return target.toLowerCase().startsWith(pat.slice(0, -1).toLowerCase());
    return target.toLowerCase() === pat.toLowerCase();
  });
}

export function extractBearerToken(req) {
  const clean = (raw) => {
    let s = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
    while (/^Bearer\s+/i.test(s)) s = s.replace(/^Bearer\s+/i, '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      s = s.slice(1, -1).trim();
    }
    return s;
  };
  const auth = String(req?.headers?.authorization || '').trim();
  if (/^Bearer\s+/i.test(auth) || /^sk-hub-/i.test(auth)) {
    const parsed = clean(auth);
    if (parsed) return parsed;
  }
  for (const name of ['x-api-key', 'api-key', 'x-hub-key']) {
    const val = clean(req?.headers?.[name]);
    if (val) return val;
  }
  const rawUrl = String(req?.url || '');
  if (rawUrl.includes('?')) {
    try {
      const parsed = new URL(rawUrl, 'http://localhost');
      const q = clean(parsed.searchParams.get('api_key') || parsed.searchParams.get('key'));
      if (q) return q;
    } catch {}
  }
  return '';
}

export class HubKeyStore {
  constructor({ dataDir = '', fileName = HUB_KEYS_FILE, onSync = null, logger = null } = {}) {
    if (!dataDir) throw new Error('HubKeyStore requires dataDir');
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, fileName);
    this.onSync = typeof onSync === 'function' ? onSync : null;
    this.logger = logger;
    this.rpmBuckets = new Map();
    this.saveTimer = null;
    this.state = this.load();
    this.restoreRateWindows();
  }

  defaultState() {
    return {
      version: 1,
      settings: { enabled: true, defaultRpm: 60, defaultDailyRequests: 5000 },
      keys: [],
      inspector: []
    };
  }

  load() {
    ensurePrivateDir(this.dataDir);
    const parsed = readJsonFile(this.filePath, null);
    if (!parsed || typeof parsed !== 'object') {
      const init = this.defaultState();
      writeJsonAtomic(this.filePath, init);
      return init;
    }
    const def = this.defaultState();
    return {
      version: 1,
      settings: { ...def.settings, ...(parsed.settings || {}) },
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      inspector: Array.isArray(parsed.inspector) ? parsed.inspector.slice(0, 200) : [],
      rateWindows: parsed.rateWindows && typeof parsed.rateWindows === 'object' ? parsed.rateWindows : {}
    };
  }

  saveNow() {
    this.state.inspector = (this.state.inspector || []).slice(0, 200);
    this.state.rateWindows = this.exportRateWindows();
    writeJsonAtomic(this.filePath, this.state);
    if (this.onSync) {
      Promise.resolve()
        .then(() => this.onSync(HUB_KEYS_FILE, this.state))
        .catch((err) => this.logger?.warn?.(`[hub] NAS sync keys lỗi: ${err.message}`));
    }
    return true;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        this.saveNow();
      } catch (err) {
        this.logger?.warn?.(`[hub] không ghi được hub-keys.json: ${err.message}`);
      }
    }, 1500);
    this.saveTimer.unref?.();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      this.saveNow();
    } catch {}
  }

  generateSecret() {
    return `${HUB_KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
  }

  sanitize(key) {
    if (!key) return null;
    const stats = key.stats || {};
    return {
      id: key.id,
      name: key.name,
      app: key.app,
      tier: key.tier,
      prefix: key.prefix,
      createdAt: key.createdAt,
      createdBy: key.createdBy || '',
      expiresAt: key.expiresAt || '',
      revokedAt: key.revokedAt || '',
      enabled: key.enabled !== false && !key.revokedAt,
      note: key.note || '',
      allowedModels: Array.isArray(key.allowedModels) ? key.allowedModels : ['*'],
      rpmLimit: Number(key.rpmLimit) || 0,
      dailyRequestLimit: Number(key.dailyRequestLimit) || 0,
      allowStream: key.allowStream !== false,
      lastUsedAt: stats.lastUsedAt || '',
      lastUsedIp: stats.lastUsedIp || '',
      requests: Number(stats.requests) || 0,
      success: Number(stats.success) || 0,
      errors: Number(stats.errors) || 0,
      todayRequests: stats.todayDate === todayKey() ? Number(stats.todayRequests) || 0 : 0,
      avgLatencyMs: Number(stats.avgLatencyMs) || 0,
      promptTokens: Number(stats.promptTokens) || 0,
      completionTokens: Number(stats.completionTokens) || 0
    };
  }

  listKeys() {
    return this.state.keys.map((k) => this.sanitize(k));
  }

  /**
   * Rate-limit windows survive a restart.
   *
   * The per-minute buckets used to live only in memory, so a hub restart handed
   * every client a fresh quota. That is a real hole for a public gateway: bounce
   * the process and keep hammering. Windows are persisted inside hub-keys.json
   * (pruned to the last 60s, capped per key) and restored on boot, so the limit
   * holds across deploys.
   */
  exportRateWindows(now = Date.now()) {
    const out = {};
    for (const [keyId, bucket] of this.rpmBuckets.entries()) {
      const fresh = (Array.isArray(bucket) ? bucket : []).filter((ts) => now - ts < 60000 && ts <= now + 1000);
      if (fresh.length === 0) continue;
      out[keyId] = fresh.slice(-2000);
    }
    return out;
  }

  restoreRateWindows(now = Date.now()) {
    const stored = this.state && this.state.rateWindows;
    if (!stored || typeof stored !== 'object') return;
    for (const [keyId, bucket] of Object.entries(stored)) {
      if (!Array.isArray(bucket)) continue;
      const fresh = bucket
        .map((ts) => Number(ts))
        .filter((ts) => Number.isFinite(ts) && now - ts < 60000 && ts <= now + 1000)
        .slice(-2000);
      if (fresh.length > 0) this.rpmBuckets.set(keyId, fresh);
    }
  }

  findById(id) {
    return this.state.keys.find((k) => k.id === id) || null;
  }

  findByHash(hash) {
    return this.state.keys.find((k) => k.hash === hash) || null;
  }

  createKey({
    name = '',
    app = 'Custom App',
    tier = 'standard',
    allowedModels = null,
    rpmLimit = null,
    dailyRequestLimit = null,
    expiresAt = '',
    note = '',
    createdBy = 'portal'
  } = {}) {
    const cleanTier = TIER_PRESETS[tier] ? tier : 'standard';
    const preset = TIER_PRESETS[cleanTier];
    const secret = this.generateSecret();
    const now = new Date().toISOString();
    const cleanName = String(name || '').trim().slice(0, 80) || `${app} key`;
    const rec = {
      id: randomId('hk'),
      name: cleanName,
      app: String(app || 'Custom App').trim().slice(0, 60) || 'Custom App',
      tier: cleanTier,
      prefix: secret.slice(0, 14),
      hash: sha256Hex(secret),
      createdAt: now,
      createdBy: String(createdBy || '').slice(0, 80),
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : '',
      revokedAt: '',
      enabled: true,
      note: String(note || '').slice(0, 300),
      allowedModels: cleanModels(allowedModels, preset.allowedModels),
      rpmLimit: clampInt(rpmLimit, 0, 100000, preset.rpmLimit),
      dailyRequestLimit: clampInt(dailyRequestLimit, 0, 10000000, preset.dailyRequestLimit),
      allowStream: true,
      stats: {
        requests: 0,
        success: 0,
        errors: 0,
        promptTokens: 0,
        completionTokens: 0,
        todayDate: todayKey(),
        todayRequests: 0,
        lastUsedAt: '',
        lastUsedIp: '',
        totalLatencyMs: 0,
        avgLatencyMs: 0
      }
    };
    this.state.keys.unshift(rec);
    this.saveNow();
    return { key: this.sanitize(rec), secret };
  }

  updateKey(id, patch = {}) {
    const rec = this.findById(id);
    if (!rec) return { ok: false, error: 'Không tìm thấy API key.' };
    if (rec.revokedAt && patch.enabled === true) {
      return { ok: false, error: 'Key đã bị thu hồi vĩnh viễn; hãy tạo key mới.' };
    }
    if (patch.name !== undefined) rec.name = String(patch.name || '').trim().slice(0, 80) || rec.name;
    if (patch.app !== undefined) rec.app = String(patch.app || '').trim().slice(0, 60) || rec.app;
    if (patch.note !== undefined) rec.note = String(patch.note || '').slice(0, 300);
    if (patch.tier !== undefined && TIER_PRESETS[patch.tier]) {
      const preset = TIER_PRESETS[patch.tier];
      rec.tier = patch.tier;
      if (patch.rpmLimit === undefined) rec.rpmLimit = preset.rpmLimit;
      if (patch.dailyRequestLimit === undefined) rec.dailyRequestLimit = preset.dailyRequestLimit;
      if (patch.allowedModels === undefined) rec.allowedModels = preset.allowedModels.slice();
    }
    if (patch.allowedModels !== undefined) rec.allowedModels = cleanModels(patch.allowedModels, rec.allowedModels);
    if (patch.rpmLimit !== undefined) rec.rpmLimit = clampInt(patch.rpmLimit, 0, 100000, rec.rpmLimit);
    if (patch.dailyRequestLimit !== undefined) {
      rec.dailyRequestLimit = clampInt(patch.dailyRequestLimit, 0, 10000000, rec.dailyRequestLimit);
    }
    if (patch.allowStream !== undefined) rec.allowStream = patch.allowStream !== false;
    if (patch.expiresAt !== undefined) {
      rec.expiresAt = patch.expiresAt ? new Date(patch.expiresAt).toISOString() : '';
    }
    if (patch.enabled !== undefined) {
      if (patch.enabled === false) rec.enabled = false;
      else if (!rec.revokedAt) rec.enabled = true;
    }
    this.saveNow();
    return { ok: true, key: this.sanitize(rec) };
  }

  revokeKey(id, { reason = '' } = {}) {
    const rec = this.findById(id);
    if (!rec) return { ok: false, error: 'Không tìm thấy API key.' };
    rec.revokedAt = new Date().toISOString();
    rec.enabled = false;
    rec.revokedReason = String(reason || '').slice(0, 200);
    this.rpmBuckets.delete(rec.id);
    this.saveNow();
    return { ok: true, key: this.sanitize(rec) };
  }

  rotateKey(id) {
    const rec = this.findById(id);
    if (!rec) return { ok: false, error: 'Không tìm thấy API key.' };
    if (rec.revokedAt) return { ok: false, error: 'Key đã bị thu hồi; hãy tạo key mới.' };
    const secret = this.generateSecret();
    rec.hash = sha256Hex(secret);
    rec.prefix = secret.slice(0, 14);
    rec.rotatedAt = new Date().toISOString();
    this.rpmBuckets.delete(rec.id);
    this.saveNow();
    return { ok: true, key: this.sanitize(rec), secret };
  }

  deleteKey(id) {
    const before = this.state.keys.length;
    this.state.keys = this.state.keys.filter((k) => k.id !== id);
    if (this.state.keys.length === before) return { ok: false, error: 'Không tìm thấy API key.' };
    this.rpmBuckets.delete(id);
    this.saveNow();
    return { ok: true };
  }

  checkRateLimit(key, now = Date.now()) {
    const stats = key.stats || (key.stats = {});
    const today = todayKey(now);
    if (stats.todayDate !== today) {
      stats.todayDate = today;
      stats.todayRequests = 0;
    }
    const dailyLimit = Number(key.dailyRequestLimit) || 0;
    if (dailyLimit > 0 && Number(stats.todayRequests) >= dailyLimit) {
      return {
        ok: false,
        status: 429,
        code: 'DAILY_LIMIT_REACHED',
        message: `Key đã dùng hết hạn mức ${dailyLimit} request/ngày.`,
        retryAfterSec: Math.max(1, Math.ceil((new Date(`${today}T23:59:59`).getTime() - now) / 1000))
      };
    }
    const rpm = Number(key.rpmLimit) || 0;
    if (rpm > 0) {
      const bucket = (this.rpmBuckets.get(key.id) || []).filter((ts) => now - ts < 60000);
      if (bucket.length >= rpm) {
        const oldest = bucket[0] || now;
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: `Vượt giới hạn ${rpm} request/phút của key.`,
          retryAfterSec: Math.max(1, Math.ceil((60000 - (now - oldest)) / 1000))
        };
      }
      bucket.push(now);
      this.rpmBuckets.set(key.id, bucket.slice(-2000));
      this.scheduleSave();
    }
    stats.todayRequests = (Number(stats.todayRequests) || 0) + 1;
    return { ok: true };
  }

  authenticateRequest(req, { consume = true, clientIp = '' } = {}) {
    if (this.state.settings.enabled === false) {
      return {
        ok: false,
        status: 503,
        code: 'HUB_DISABLED',
        message: 'TunLink Integration Hub đang tạm tắt.'
      };
    }
    const token = extractBearerToken(req);
    if (!token) {
      return {
        ok: false,
        status: 401,
        code: 'MISSING_API_KEY',
        message: 'Thiếu API key. Gửi header "Authorization: Bearer sk-hub-..." hoặc "x-api-key".'
      };
    }
    if (!token.startsWith(HUB_KEY_PREFIX)) {
      return { ok: false, notHubKey: true, status: 401, code: 'NOT_HUB_KEY', message: 'Đây không phải hub key.' };
    }
    const rec = this.findByHash(sha256Hex(token));
    if (!rec) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_API_KEY',
        message: 'API key không hợp lệ hoặc chưa từng được tạo trên máy này.'
      };
    }
    if (rec.revokedAt) {
      return {
        ok: false,
        status: 401,
        code: 'API_KEY_REVOKED',
        message: 'API key đã bị thu hồi.'
      };
    }
    if (rec.enabled === false) {
      return { ok: false, status: 401, code: 'API_KEY_DISABLED', message: 'API key đang bị tạm khóa.' };
    }
    if (rec.expiresAt && Date.parse(rec.expiresAt) <= Date.now()) {
      return { ok: false, status: 401, code: 'API_KEY_EXPIRED', message: 'API key đã hết hạn.' };
    }
    if (consume) {
      const limited = this.checkRateLimit(rec);
      if (!limited.ok) return limited;
      rec.stats.lastUsedIp = String(clientIp || '').slice(0, 60);
      this.scheduleSave();
    }
    return { ok: true, key: rec, token };
  }

  recordRequest(key, {
    endpoint = '',
    model = '',
    status = 200,
    ok = true,
    latencyMs = 0,
    node = '',
    nodeName = '',
    clientIp = '',
    userAgent = '',
    promptTokens = 0,
    completionTokens = 0,
    stream = false,
    error = ''
  } = {}) {
    if (!key) return;
    const stats = key.stats || (key.stats = {});
    if (stats.todayDate !== todayKey()) {
      stats.todayDate = todayKey();
      stats.todayRequests = 0;
    }
    stats.requests = (Number(stats.requests) || 0) + 1;
    if (ok) stats.success = (Number(stats.success) || 0) + 1;
    else stats.errors = (Number(stats.errors) || 0) + 1;
    stats.promptTokens = (Number(stats.promptTokens) || 0) + Math.max(0, Number(promptTokens) || 0);
    stats.completionTokens = (Number(stats.completionTokens) || 0) + Math.max(0, Number(completionTokens) || 0);
    stats.totalLatencyMs = (Number(stats.totalLatencyMs) || 0) + Math.max(0, Number(latencyMs) || 0);
    stats.avgLatencyMs = Math.round(stats.totalLatencyMs / stats.requests);
    stats.lastUsedAt = new Date().toISOString();
    stats.lastUsedIp = String(clientIp || stats.lastUsedIp || '').slice(0, 60);

    const entry = {
      id: randomId('evt'),
      at: new Date().toISOString(),
      keyId: key.id,
      keyName: key.name,
      app: key.app,
      endpoint: String(endpoint || '').slice(0, 120),
      model: String(model || '').slice(0, 120),
      status: Number(status) || 0,
      ok: Boolean(ok),
      ms: Math.max(0, Math.round(Number(latencyMs) || 0)),
      node: String(node || '').slice(0, 80),
      nodeName: String(nodeName || '').slice(0, 80),
      ip: String(clientIp || '').slice(0, 60),
      ua: truncate(userAgent, 160),
      stream: Boolean(stream),
      promptTokens: Math.max(0, Math.round(Number(promptTokens) || 0)),
      completionTokens: Math.max(0, Math.round(Number(completionTokens) || 0)),
      error: truncate(error, 200)
    };
    this.state.inspector.unshift(entry);
    this.state.inspector = this.state.inspector.slice(0, 200);
    this.scheduleSave();
    return entry;
  }

  recordAuthFailure({ req, status = 401, code = '', message = '', endpoint = '', clientIp = '' } = {}) {
    const token = extractBearerToken(req);
    this.state.inspector.unshift({
      id: randomId('evt'),
      at: new Date().toISOString(),
      keyId: '',
      keyName: token ? `key ${token.slice(0, 10)}…` : 'unknown',
      app: 'Unknown app',
      endpoint: String(endpoint || '').slice(0, 120),
      model: '',
      status: Number(status) || 401,
      ok: false,
      ms: 0,
      node: '',
      nodeName: '',
      ip: String(clientIp || '').slice(0, 60),
      ua: '',
      stream: false,
      promptTokens: 0,
      completionTokens: 0,
      error: truncate(`${code}${message ? `: ${message}` : ''}`, 200)
    });
    this.state.inspector = this.state.inspector.slice(0, 200);
    this.scheduleSave();
  }

  getInspector(limit = 50) {
    return this.state.inspector.slice(0, Math.max(1, Math.min(200, Number(limit) || 50)));
  }

  clearInspector() {
    this.state.inspector = [];
    this.saveNow();
    return { ok: true };
  }

  updateSettings(patch = {}) {
    if (patch.enabled !== undefined) this.state.settings.enabled = patch.enabled !== false;
    if (patch.defaultRpm !== undefined) this.state.settings.defaultRpm = clampInt(patch.defaultRpm, 0, 100000, 60);
    if (patch.defaultDailyRequests !== undefined) {
      this.state.settings.defaultDailyRequests = clampInt(patch.defaultDailyRequests, 0, 10000000, 5000);
    }
    this.saveNow();
    return this.state.settings;
  }

  getStats() {
    const keys = this.state.keys;
    const active = keys.filter((k) => !k.revokedAt && k.enabled !== false);
    const totals = keys.reduce(
      (acc, k) => {
        const s = k.stats || {};
        acc.requests += Number(s.requests) || 0;
        acc.success += Number(s.success) || 0;
        acc.errors += Number(s.errors) || 0;
        acc.promptTokens += Number(s.promptTokens) || 0;
        acc.completionTokens += Number(s.completionTokens) || 0;
        return acc;
      },
      { requests: 0, success: 0, errors: 0, promptTokens: 0, completionTokens: 0 }
    );
    return {
      ...totals,
      totalKeys: keys.length,
      activeKeys: active.length,
      revokedKeys: keys.filter((k) => k.revokedAt).length,
      todayRequests: keys.reduce((sum, k) => sum + (k.stats?.todayDate === todayKey() ? Number(k.stats.todayRequests) || 0 : 0), 0)
    };
  }
}
