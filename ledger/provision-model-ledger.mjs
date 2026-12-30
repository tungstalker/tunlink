/**
 * Provisioned Model Ledger with Quarantine Tracking & LRU Soft-Delete Cleanup.
 * Zero npm dependencies; optional JSON file persistence.
 */
import fs from 'node:fs';
import path from 'node:path';

export const PROVISION_MODEL_STATUS = Object.freeze({
  PENDING: 'pending',
  ACTIVE: 'active',
  QUARANTINED: 'quarantined',
  EVICTED: 'evicted'
});

export const DEFAULT_LRU_MAX_AGE_DAYS = 14;
export const DEFAULT_LRU_DISK_HIGH_WATER_PERCENT = 80;
const DAY_MS = 24 * 60 * 60 * 1000;

export function makeProvisionModelKey({ node_id = '', slot_id = 'gpu0', engine = '', model_id = '' } = {}) {
  return [
    String(node_id || '').trim().toLowerCase(),
    String(slot_id || 'gpu0').trim().toLowerCase(),
    String(engine || '').trim().toLowerCase(),
    String(model_id || '').trim().toLowerCase()
  ].join('::');
}

export class ProvisionModelLedger {
  constructor({ filePath = '', nowFn = Date.now } = {}) {
    this.filePath = filePath ? path.resolve(String(filePath)) : '';
    this.nowFn = typeof nowFn === 'function' ? nowFn : Date.now;
    this.entries = new Map();
    if (this.filePath) this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.entries) ? raw.entries : []);
      for (const e of list) {
        if (e && typeof e === 'object' && e.key) this.entries.set(e.key, { ...e });
      }
    } catch {}
  }

  _save() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ entries: [...this.entries.values()] }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  recordModel({
    node_id = '',
    slot_id = 'gpu0',
    engine = '',
    model_id = '',
    status = PROVISION_MODEL_STATUS.ACTIVE,
    disk_gb = 0,
    tok_per_sec = 0,
    capability = '',
    reason = '',
    auto_pulled = true,
    now = this.nowFn()
  } = {}) {
    const key = makeProvisionModelKey({ node_id, slot_id, engine, model_id });
    const prev = this.entries.get(key);
    const iso = new Date(now).toISOString();
    const entry = {
      key,
      node_id: String(node_id || '').trim(),
      slot_id: String(slot_id || 'gpu0').trim(),
      engine: String(engine || '').trim().toLowerCase(),
      model_id: String(model_id || '').trim(),
      status: String(status || PROVISION_MODEL_STATUS.ACTIVE).trim().toLowerCase(),
      disk_gb: Number(disk_gb) || prev?.disk_gb || 0,
      tok_per_sec: Number(tok_per_sec) || 0,
      capability: String(capability || prev?.capability || '').trim(),
      reason: String(reason || '').trim(),
      auto_pulled: Boolean(auto_pulled),
      created_at: prev?.created_at || iso,
      updated_at: iso,
      last_used_at: iso,
      last_used_ms: Number(now),
      evicted_at: null,
      evict_reason: '',
      soft_deleted: false
    };
    this.entries.set(key, entry);
    this._save();
    return { ...entry };
  }

  touchModelUsage({ node_id = '', slot_id = 'gpu0', engine = '', model_id = '', now = this.nowFn() } = {}) {
    const key = makeProvisionModelKey({ node_id, slot_id, engine, model_id });
    const existing = this.entries.get(key);
    if (!existing) return null;
    existing.last_used_ms = Number(now);
    existing.last_used_at = new Date(now).toISOString();
    existing.updated_at = existing.last_used_at;
    this._save();
    return { ...existing };
  }

  markQuarantined({ node_id = '', slot_id = 'gpu0', engine = '', model_id = '', reason = '', tok_per_sec = 0, now = this.nowFn() } = {}) {
    return this.recordModel({
      node_id,
      slot_id,
      engine,
      model_id,
      status: PROVISION_MODEL_STATUS.QUARANTINED,
      tok_per_sec,
      reason: reason || 'micro_smoke_test_failed',
      now
    });
  }

  isQuarantined(model_id = '', { node_id = '' } = {}) {
    const targetModel = String(model_id || '').trim().toLowerCase();
    const targetNode = String(node_id || '').trim().toLowerCase();
    if (!targetModel) return false;
    for (const entry of this.entries.values()) {
      if (entry.status !== PROVISION_MODEL_STATUS.QUARANTINED) continue;
      if (entry.model_id.toLowerCase() !== targetModel) continue;
      if (!targetNode || entry.node_id.toLowerCase() === targetNode) return true;
    }
    return false;
  }

  listQuarantined({ node_id = '' } = {}) {
    const targetNode = String(node_id || '').trim().toLowerCase();
    return [...this.entries.values()]
      .filter((e) => e.status === PROVISION_MODEL_STATUS.QUARANTINED && (!targetNode || e.node_id.toLowerCase() === targetNode))
      .map((e) => ({ ...e }));
  }

  listActive({ node_id = '' } = {}) {
    const targetNode = String(node_id || '').trim().toLowerCase();
    return [...this.entries.values()]
      .filter((e) => e.status === PROVISION_MODEL_STATUS.ACTIVE && !e.soft_deleted && (!targetNode || e.node_id.toLowerCase() === targetNode))
      .map((e) => ({ ...e }));
  }

  listAll() {
    return [...this.entries.values()].map((e) => ({ ...e }));
  }

  async lruCleanup({
    now = this.nowFn(),
    maxAgeDays = DEFAULT_LRU_MAX_AGE_DAYS,
    diskHighWaterPercent = DEFAULT_LRU_DISK_HIGH_WATER_PERCENT,
    modelDiskUsedPercent = 0,
    storageByNode = null,
    evictFn = null
  } = {}) {
    const maxAgeMs = Math.max(0, Number(maxAgeDays) || DEFAULT_LRU_MAX_AGE_DAYS) * DAY_MS;
    const evicted = [];
    const reasons = [];
    const remainingByNode = new Map();

    const softDelete = async (entry, reason) => {
      entry.status = PROVISION_MODEL_STATUS.EVICTED;
      entry.soft_deleted = true;
      entry.evicted_at = new Date(now).toISOString();
      entry.evict_reason = reason;
      entry.updated_at = entry.evicted_at;
      if (typeof evictFn === 'function') {
        try { await evictFn({ ...entry }); } catch {}
      }
      evicted.push({ ...entry });
      reasons.push({ key: entry.key, reason });
    };

    for (const entry of this.entries.values()) {
      if (entry.status !== PROVISION_MODEL_STATUS.ACTIVE || entry.soft_deleted || !entry.auto_pulled) continue;
      if (now - Number(entry.last_used_ms || 0) > maxAgeMs) {
        await softDelete(entry, 'stale_over_14d');
      } else {
        const list = remainingByNode.get(entry.node_id) || [];
        list.push(entry);
        remainingByNode.set(entry.node_id, list);
      }
    }

    for (const [nodeId, list] of remainingByNode.entries()) {
      const nodePct = Number(storageByNode?.[nodeId]?.used_percent ?? modelDiskUsedPercent) || 0;
      if (nodePct <= diskHighWaterPercent || list.length === 0) continue;
      list.sort((a, b) => Number(a.last_used_ms || 0) - Number(b.last_used_ms || 0));
      await softDelete(list[0], 'disk_over_80pct');
    }

    if (evicted.length > 0) this._save();

    const kept = [...this.entries.values()]
      .filter((e) => e.status === PROVISION_MODEL_STATUS.ACTIVE && !e.soft_deleted)
      .map((e) => ({ ...e }));

    return { evicted, kept, reasons };
  }
}

export function lruCleanup(ledger, opts = {}) {
  if (!ledger || typeof ledger.lruCleanup !== 'function') {
    throw new Error('lruCleanup requires a ProvisionModelLedger instance');
  }
  return ledger.lruCleanup(opts);
}

export function startLruCleanupScheduler(ledger, { intervalMs = 6 * 3600_000, getOptionsFn = null, onResult = null } = {}) {
  const timer = setInterval(async () => {
    try {
      const opts = typeof getOptionsFn === 'function' ? await getOptionsFn() : {};
      const res = await ledger.lruCleanup(opts || {});
      if (typeof onResult === 'function') onResult(res);
    } catch {}
  }, Math.max(1000, Number(intervalMs) || 6 * 3600_000));
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
