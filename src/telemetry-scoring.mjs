// Dynamic telemetry scoring for nodes, models, API providers and CLI accounts.
//
// Every real execution records: success/failure, latency (ms) and optional token
// counts. From that we derive a 0..100 score that the scheduler can use to
// prefer the fastest, most reliable source at any moment.
//
// The score blends:
//   - success rate            (60%)
//   - latency, log-scaled     (30%)
//   - recency of last use     (10%)
//
// Records are kept in memory and flushed to disk on a debounce so hot request
// paths never block on file I/O. A closed store with filePath=null (used by tests)
// never writes anything.

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function envFlag(name, fallback = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return !/^(0|false|off|no)$/i.test(String(raw).trim());
}

export function isTelemetryEnabled() {
  return envFlag('TUNLINK_SMART_TELEMETRY', true);
}

export function computeTelemetryScore(entry = {}, nowMs = Date.now()) {
  const attempts = Math.max(0, Number(entry.attempts) || 0);
  if (attempts <= 0) return 50;
  const successRate = clamp((Number(entry.success) || 0) / attempts, 0, 1);
  const avg = Number(entry.avgLatencyMs) || 0;

  // 200ms -> ~1.0, 2s -> ~0.55, 20s -> ~0.1
  const latencyScore = avg > 0
    ? clamp(1 - Math.log10(Math.max(1, avg) / 200) / 2, 0, 1)
    : 0.55;

  let recencyScore = 0.7;
  const lastUsed = Number(entry.lastUsedAtMs) || 0;
  if (lastUsed > 0) {
    const ageMs = Math.max(0, nowMs - lastUsed);
    recencyScore = clamp(1 - ageMs / (7 * 24 * 60 * 60 * 1000), 0.5, 1);
  }

  const score = 100 * (0.6 * successRate + 0.3 * latencyScore + 0.1 * recencyScore);
  return Math.round(clamp(score, 0, 100));
}

export class TelemetryStore {
  constructor({
    filePath = null,
    now = () => Date.now(),
    persistDebounceMs = 2500,
    maxEntries = 1000,
    enabled = isTelemetryEnabled()
  } = {}) {
    this.filePath = filePath;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.persistDebounceMs = Math.max(0, Number(persistDebounceMs) || 0);
    this.maxEntries = Math.max(10, Number(maxEntries) || 1000);
    this.enabled = enabled !== false;
    this.entries = new Map();
    this._saveTimer = null;
    this._dirty = false;
    this.load();
  }

  load() {
    if (!this.filePath) return false;
    try {
      if (!fs.existsSync(this.filePath)) return false;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const records = Array.isArray(parsed) ? parsed : (parsed?.entries || []);
      for (const rec of records) {
        const key = String(rec?.key || '').trim();
        if (!key) continue;
        this.entries.set(key, {
          key,
          attempts: Math.max(0, Number(rec.attempts) || 0),
          success: Math.max(0, Number(rec.success) || 0),
          failures: Math.max(0, Number(rec.failures) || 0),
          consecutiveFailures: Math.max(0, Number(rec.consecutiveFailures) || 0),
          avgLatencyMs: Math.max(0, Number(rec.avgLatencyMs) || 0),
          lastLatencyMs: Math.max(0, Number(rec.lastLatencyMs) || 0),
          tokens: Math.max(0, Number(rec.tokens) || 0),
          lastOk: rec.lastOk === undefined ? null : Boolean(rec.lastOk),
          lastError: String(rec.lastError || '').slice(0, 200),
          lastUsedAtMs: Math.max(0, Number(rec.lastUsedAtMs) || 0)
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  _prune() {
    if (this.entries.size <= this.maxEntries) return;
    const sorted = [...this.entries.values()].sort((a, b) => (a.lastUsedAtMs || 0) - (b.lastUsedAtMs || 0));
    const excess = this.entries.size - this.maxEntries;
    for (let i = 0; i < excess; i += 1) this.entries.delete(sorted[i].key);
  }

  record({ key, ok = false, latencyMs = 0, tokens = 0, error = '' } = {}) {
    if (!this.enabled) return null;
    const id = String(key || '').trim();
    if (!id) return null;
    const now = this.now();
    const latency = Math.max(0, Number(latencyMs) || 0);
    let e = this.entries.get(id);
    if (!e) {
      e = {
        key: id,
        attempts: 0,
        success: 0,
        failures: 0,
        consecutiveFailures: 0,
        avgLatencyMs: 0,
        lastLatencyMs: 0,
        tokens: 0,
        lastOk: null,
        lastError: '',
        lastUsedAtMs: 0
      };
      this.entries.set(id, e);
    }
    e.attempts += 1;
    e.lastUsedAtMs = now;
    e.lastOk = Boolean(ok);
    if (ok) {
      e.success += 1;
      e.consecutiveFailures = 0;
      e.lastError = '';
      e.lastLatencyMs = latency;
      if (latency > 0) {
        e.avgLatencyMs = e.avgLatencyMs > 0
          ? Math.round(e.avgLatencyMs * 0.7 + latency * 0.3)
          : latency;
      }
      if (Number(tokens) > 0) e.tokens += Math.max(0, Number(tokens) || 0);
    } else {
      e.failures += 1;
      e.consecutiveFailures += 1;
      e.lastError = String(error || '').slice(0, 200);
    }
    this._prune();
    this._scheduleSave();
    return this.get(id);
  }

  get(key) {
    const e = this.entries.get(String(key || '').trim());
    if (!e) return null;
    return { ...e, score: computeTelemetryScore(e, this.now()) };
  }

  score(key, nowMs = null) {
    const e = this.entries.get(String(key || '').trim());
    if (!e) return 50;
    return computeTelemetryScore(e, nowMs === null || nowMs === undefined ? this.now() : nowMs);
  }

  rank(keys = []) {
    return (Array.isArray(keys) ? keys : []).map((key) => {
      const item = this.get(key);
      return item || { key, attempts: 0, score: 50 };
    }).sort((a, b) => b.score - a.score || String(a.key).localeCompare(String(b.key)));
  }

  snapshot({ limit = 50, prefix = '' } = {}) {
    const now = this.now();
    const list = [...this.entries.values()]
      .filter((e) => !prefix || e.key.startsWith(prefix))
      .map((e) => ({ ...e, score: computeTelemetryScore(e, now) }))
      .sort((a, b) => b.score - a.score || b.attempts - a.attempts);
    return typeof limit === 'number' && limit > 0 ? list.slice(0, limit) : list;
  }

  _scheduleSave() {
    if (!this.filePath || !this.enabled) return;
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveNow();
    }, this.persistDebounceMs);
    if (typeof this._saveTimer?.unref === 'function') this._saveTimer.unref();
  }

  saveNow() {
    if (!this.filePath || !this.enabled || !this._dirty) return false;
    this._dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload = JSON.stringify({ version: 1, savedAt: new Date(this.now()).toISOString(), entries: [...this.entries.values()] }, null, 2);
      const tmp = `${this.filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  reset(key = '') {
    const clean = String(key || '').trim();
    if (clean) this.entries.delete(clean);
    else this.entries.clear();
    this._dirty = true;
    this._scheduleSave();
  }
}

let sharedStore = null;

export function getSharedTelemetry() {
  if (!sharedStore) {
    const filePath = process.env.TUNLINK_TELEMETRY_PATH
      ? path.resolve(process.env.TUNLINK_TELEMETRY_PATH)
      : path.join(DATA_DIR, 'ai-telemetry.json');
    sharedStore = new TelemetryStore({ filePath });
  }
  return sharedStore;
}
