/**
 * Hot/Cold Tiered Model Storage Manager (SSD 120GB Hot <-> HDD 2TB Cold).
 *
 * Lets users pin frequently used models to SSD (hot), rarely used models to HDD (cold),
 * or let TunLink automatically promote/demote models based on real task usage while
 * strictly enforcing SSD free-space headroom, daily TBW write budgets, move cooldowns,
 * and atomic copy-then-verify safety.
 */

import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { scanLocalGgufCatalog } from './local-runtime-switcher.mjs';
import { OS_DISK_HARD_CAP_PERCENT, isPathOnOsDisk, checkDiskCapGuard } from './disk-watch.mjs';

export const DEFAULT_HOT_MODEL_DIR = '/media/tun/SSD 120GB/Ollama/models';
export const DEFAULT_COLD_MODEL_DIR = '/media/tun/HDD 2TB/ModelAI-HDD-27122026/gguf';

export const DEFAULT_TIER_STORAGE_CONFIG = Object.freeze({
  enabled: true,
  hotDir: DEFAULT_HOT_MODEL_DIR,
  coldDir: DEFAULT_COLD_MODEL_DIR,
  mode: 'cache', // 'cache' (keep master on HDD) | 'move' (move verified single copy)
  autoPromoteEnabled: true,
  promoteMinHits: 3,
  hitWindowHours: 24,
  maxDailySsdWriteGb: 60,
  minReserveGb: 8,
  osDiskMaxUsedPercent: OS_DISK_HARD_CAP_PERCENT,
  moveCooldownHours: 12,
  demoteIdleDays: 7,
  pinnedHotModels: [],
  pinnedColdModels: [],
  locations: []
});

function normalizeLocations(rawLocations, hotDir, coldDir) {
  const src = Array.isArray(rawLocations) && rawLocations.length > 0
    ? rawLocations
    : [
        { id: 'loc-ssd-hot', label: 'SSD 120GB (Hot)', path: hotDir, tier: 'hot', enabled: true },
        { id: 'loc-hdd-cold', label: 'HDD 2TB (Cold)', path: coldDir, tier: 'cold', enabled: true }
      ];
  const seenPaths = new Set();
  const out = [];
  for (let i = 0; i < src.length; i++) {
    const item = src[i];
    if (!item || typeof item !== 'object') continue;
    const cleanPath = String(item.path || '').trim().replace(/\/+$/, '') || '/';
    if (!String(item.path || '').trim() || seenPaths.has(cleanPath)) continue;
    seenPaths.add(cleanPath);
    const tier = item.tier === 'cold' ? 'cold' : 'hot';
    out.push({
      id: String(item.id || `loc-${tier}-${i + 1}`).trim(),
      label: String(item.label || path.basename(cleanPath) || `${tier.toUpperCase()} ${i + 1}`).trim().slice(0, 64),
      path: cleanPath,
      tier,
      enabled: item.enabled !== false
    });
  }
  return out;
}

function dateKeyFor(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function uniqueStringList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = String(item || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function getDiskFreeBytes(dirPath = '') {
  const clean = String(dirPath || '').trim();
  if (!clean) return { ok: false, freeBytes: 0, totalBytes: 0, freeGb: 0, totalGb: 0 };
  try {
    if (!fs.existsSync(clean)) {
      return { ok: false, freeBytes: 0, totalBytes: 0, freeGb: 0, totalGb: 0, reason: 'DIR_MISSING' };
    }
    const st = fs.statfsSync(clean);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    return {
      ok: true,
      freeBytes,
      totalBytes,
      freeGb: Number((freeBytes / 1e9).toFixed(2)),
      totalGb: Number((totalBytes / 1e9).toFixed(2))
    };
  } catch (err) {
    return { ok: false, freeBytes: 0, totalBytes: 0, freeGb: 0, totalGb: 0, reason: err?.message || 'STATFS_FAILED' };
  }
}

export class ModelTierStorageManager {
  constructor({
    dataDir = '',
    config = {},
    getConfig = null,
    saveConfig = null,
    nowFn = () => Date.now(),
    diskInfoFn = getDiskFreeBytes,
    isOsDiskFn = isPathOnOsDisk,
    checkOsDiskGuardFn = null,
    copyFileFn = null,
    catalogScannerFn = scanLocalGgufCatalog,
    getActiveModelFn = () => ''
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this._baseConfig = {
      ...DEFAULT_TIER_STORAGE_CONFIG,
      ...(config && typeof config === 'object' ? config : {})
    };
    this._getConfig = typeof getConfig === 'function' ? getConfig : null;
    this._saveConfig = typeof saveConfig === 'function' ? saveConfig : null;
    this._nowFn = nowFn;
    this._diskInfoFn = diskInfoFn;
    this._isOsDiskFn = typeof isOsDiskFn === 'function' ? isOsDiskFn : isPathOnOsDisk;
    this._checkOsDiskGuardFn = typeof checkOsDiskGuardFn === 'function' ? checkOsDiskGuardFn : null;
    this._copyFileFn = typeof copyFileFn === 'function' ? copyFileFn : null;
    this._catalogScannerFn = catalogScannerFn;
    this._getActiveModelFn = getActiveModelFn;

    this.statsPath = this.dataDir ? path.join(this.dataDir, 'model-tier-stats.json') : '';
    this._transferLock = Promise.resolve();
    this._activeTransfer = null;
    this._rebalanceScheduled = false;
    this.state = this._loadStats();
  }

  _defaultStats() {
    return {
      usage: {},
      dailySsdWrites: { dateKey: dateKeyFor(this._nowFn()), bytes: 0 },
      events: []
    };
  }

  _loadStats() {
    if (!this.statsPath || !fs.existsSync(this.statsPath)) return this._defaultStats();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statsPath, 'utf8'));
      const def = this._defaultStats();
      return {
        usage: parsed?.usage && typeof parsed.usage === 'object' ? parsed.usage : def.usage,
        dailySsdWrites: parsed?.dailySsdWrites && typeof parsed.dailySsdWrites === 'object'
          ? parsed.dailySsdWrites
          : def.dailySsdWrites,
        events: Array.isArray(parsed?.events) ? parsed.events.slice(-30) : def.events
      };
    } catch {
      return this._defaultStats();
    }
  }

  _saveStats() {
    if (!this.statsPath) return;
    try {
      fs.mkdirSync(path.dirname(this.statsPath), { recursive: true });
      this.state.events = (this.state.events || []).slice(-30);
      atomicWriteFileSync(this.statsPath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {}
  }

  _recordEvent(event) {
    this.state.events.push({ at: this._nowFn(), ...event });
    if (this.state.events.length > 30) this.state.events.shift();
    this._saveStats();
  }

  _ensureDailyWriteBucket(nowMs = this._nowFn()) {
    const key = dateKeyFor(nowMs);
    if (!this.state.dailySsdWrites || this.state.dailySsdWrites.dateKey !== key) {
      this.state.dailySsdWrites = { dateKey: key, bytes: 0 };
    }
    return this.state.dailySsdWrites;
  }

  getSettings() {
    const ext = this._getConfig?.()?.modelTierStorage;
    const merged = {
      ...DEFAULT_TIER_STORAGE_CONFIG,
      ...this._baseConfig,
      ...(ext && typeof ext === 'object' ? ext : {})
    };
    const pinnedHotModels = uniqueStringList(merged.pinnedHotModels);
    const hotSet = new Set(pinnedHotModels);
    const pinnedColdModels = uniqueStringList(merged.pinnedColdModels).filter((m) => !hotSet.has(m));
    const hotDirRaw = String(merged.hotDir || DEFAULT_HOT_MODEL_DIR).trim();
    const coldDirRaw = String(merged.coldDir || DEFAULT_COLD_MODEL_DIR).trim();
    const locations = normalizeLocations(merged.locations, hotDirRaw, coldDirRaw);
    const primaryHot = locations.find((l) => l.enabled && l.tier === 'hot')?.path || hotDirRaw;
    const primaryCold = locations.find((l) => l.enabled && l.tier === 'cold')?.path || coldDirRaw;
    return {
      enabled: merged.enabled !== false,
      hotDir: primaryHot,
      coldDir: primaryCold,
      mode: merged.mode === 'move' ? 'move' : 'cache',
      autoPromoteEnabled: merged.autoPromoteEnabled !== false,
      promoteMinHits: Math.max(1, Math.min(100, Math.round(Number(merged.promoteMinHits) || 3))),
      hitWindowHours: Math.max(1, Math.min(168, Math.round(Number(merged.hitWindowHours) || 24))),
      maxDailySsdWriteGb: Math.max(1, Math.min(1000, Number(merged.maxDailySsdWriteGb) || 60)),
      minReserveGb: Math.max(1, Math.min(100, Number(merged.minReserveGb) || 8)),
      osDiskMaxUsedPercent: Math.max(50, Math.min(OS_DISK_HARD_CAP_PERCENT, Number(merged.osDiskMaxUsedPercent ?? merged.maxDiskUsedPercent) || OS_DISK_HARD_CAP_PERCENT)),
      moveCooldownHours: Math.max(0, Math.min(168, Number(merged.moveCooldownHours) ?? 12)),
      demoteIdleDays: Math.max(1, Math.min(90, Number(merged.demoteIdleDays) || 7)),
      pinnedHotModels,
      pinnedColdModels,
      locations
    };
  }

  updateSettings(patch = {}) {
    const cur = this.getSettings();
    const next = { ...cur };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.hotDir === 'string' && patch.hotDir.trim()) {
      next.hotDir = patch.hotDir.trim();
      const idx = next.locations.findIndex((l) => l.tier === 'hot');
      if (idx >= 0) next.locations = next.locations.map((l, i) => (i === idx ? { ...l, path: next.hotDir } : l));
    }
    if (typeof patch.coldDir === 'string' && patch.coldDir.trim()) {
      next.coldDir = patch.coldDir.trim();
      const idx = next.locations.findIndex((l) => l.tier === 'cold');
      if (idx >= 0) next.locations = next.locations.map((l, i) => (i === idx ? { ...l, path: next.coldDir } : l));
    }
    if (Array.isArray(patch.locations)) {
      next.locations = normalizeLocations(patch.locations, next.hotDir, next.coldDir);
    }
    if (patch.mode === 'cache' || patch.mode === 'move') next.mode = patch.mode;
    if (typeof patch.autoPromoteEnabled === 'boolean') next.autoPromoteEnabled = patch.autoPromoteEnabled;
    if (patch.promoteMinHits !== undefined) next.promoteMinHits = Math.max(1, Math.min(100, Math.round(Number(patch.promoteMinHits) || 3)));
    if (patch.hitWindowHours !== undefined) next.hitWindowHours = Math.max(1, Math.min(168, Math.round(Number(patch.hitWindowHours) || 24)));
    if (patch.maxDailySsdWriteGb !== undefined) next.maxDailySsdWriteGb = Math.max(1, Math.min(1000, Number(patch.maxDailySsdWriteGb) || 60));
    if (patch.minReserveGb !== undefined) next.minReserveGb = Math.max(1, Math.min(100, Number(patch.minReserveGb) || 8));
    if (patch.osDiskMaxUsedPercent !== undefined || patch.maxDiskUsedPercent !== undefined) {
      next.osDiskMaxUsedPercent = Math.max(50, Math.min(OS_DISK_HARD_CAP_PERCENT, Number(patch.osDiskMaxUsedPercent ?? patch.maxDiskUsedPercent) || OS_DISK_HARD_CAP_PERCENT));
    }
    if (patch.moveCooldownHours !== undefined) next.moveCooldownHours = Math.max(0, Math.min(168, Number(patch.moveCooldownHours) ?? 12));
    if (patch.demoteIdleDays !== undefined) next.demoteIdleDays = Math.max(1, Math.min(90, Number(patch.demoteIdleDays) || 7));
    if (Array.isArray(patch.pinnedHotModels)) next.pinnedHotModels = uniqueStringList(patch.pinnedHotModels);
    if (Array.isArray(patch.pinnedColdModels)) {
      const hotSet = new Set(next.pinnedHotModels);
      next.pinnedColdModels = uniqueStringList(patch.pinnedColdModels).filter((m) => !hotSet.has(m));
    }

    this._baseConfig = next;
    const cfgObj = this._getConfig?.();
    if (cfgObj && typeof cfgObj === 'object') {
      cfgObj.modelTierStorage = next;
      try { this._saveConfig?.(cfgObj); } catch {}
    }
    return this.getSettings();
  }

  addLocation({ label = '', path: dirPath = '', tier = 'hot', enabled = true } = {}) {
    const cleanPath = String(dirPath || '').trim().replace(/\/+$/, '');
    if (!cleanPath) return { ok: false, reason: 'PATH_REQUIRED' };
    const cleanTier = tier === 'cold' ? 'cold' : 'hot';
    const cur = this.getSettings();
    if (cur.locations.some((l) => l.path === cleanPath)) {
      return { ok: false, reason: 'LOCATION_ALREADY_EXISTS' };
    }
    const loc = {
      id: `loc-${cleanTier}-${Date.now().toString(36)}`,
      label: String(label || path.basename(cleanPath) || `${cleanTier.toUpperCase()} folder`).trim().slice(0, 64),
      path: cleanPath,
      tier: cleanTier,
      enabled: enabled !== false
    };
    const locations = [...cur.locations, loc];
    this.updateSettings({ locations });
    this._recordEvent({ type: 'location_add', location: loc });
    return { ok: true, location: loc, locations: this.getSettings().locations };
  }

  removeLocation(idOrPath = '') {
    const target = String(idOrPath || '').trim();
    if (!target) return { ok: false, reason: 'ID_REQUIRED' };
    const cur = this.getSettings();
    const next = cur.locations.filter((l) => l.id !== target && l.path !== target);
    if (next.length === cur.locations.length) {
      return { ok: false, reason: 'LOCATION_NOT_FOUND' };
    }
    if (next.length === 0) {
      return { ok: false, reason: 'CANNOT_REMOVE_LAST_LOCATION' };
    }
    this.updateSettings({ locations: next });
    this._recordEvent({ type: 'location_remove', target });
    return { ok: true, locations: this.getSettings().locations };
  }

  setModelPin(modelName, pin = 'auto') {
    const cleanModel = String(modelName || '').trim();
    if (!cleanModel) return { ok: false, reason: 'MODEL_REQUIRED' };
    const mode = pin === 'hot' || pin === 'cold' ? pin : 'auto';
    const cur = this.getSettings();
    const hot = cur.pinnedHotModels.filter((m) => m !== cleanModel);
    const cold = cur.pinnedColdModels.filter((m) => m !== cleanModel);
    if (mode === 'hot') hot.push(cleanModel);
    if (mode === 'cold') cold.push(cleanModel);
    this.updateSettings({ pinnedHotModels: hot, pinnedColdModels: cold });
    this._recordEvent({ type: 'pin', model: cleanModel, pin: mode });
    return { ok: true, model: cleanModel, pin: mode };
  }

  _getUsageSummary(modelName, nowMs = this._nowFn()) {
    const settings = this.getSettings();
    const windowMs = settings.hitWindowHours * 3600 * 1000;
    const entry = this.state.usage[modelName] || { totalHits: 0, hitTimestamps: [], lastUsedAt: 0, lastMovedAt: 0 };
    const recent = (Array.isArray(entry.hitTimestamps) ? entry.hitTimestamps : []).filter((ts) => nowMs - Number(ts) <= windowMs);
    return {
      totalHits: Number(entry.totalHits) || 0,
      recentHits24h: recent.length,
      lastUsedAt: Number(entry.lastUsedAt) || 0,
      lastMovedAt: Number(entry.lastMovedAt) || 0
    };
  }

  getUnifiedGgufCatalog() {
    const settings = this.getSettings();
    const nowMs = this._nowFn();
    const hotSet = new Set(settings.pinnedHotModels);
    const coldSet = new Set(settings.pinnedColdModels);
    const merged = new Map();

    const scanOrder = settings.locations.filter((l) => l.enabled);
    for (const loc of scanOrder) {
      const found = this._catalogScannerFn(loc.path) || [];
      for (const item of found) {
        const copyInfo = {
          locationId: loc.id,
          label: loc.label,
          tier: loc.tier,
          path: item.path,
          sizeBytes: item.sizeBytes
        };
        const existing = merged.get(item.model);
        if (!existing) {
          merged.set(item.model, {
            ...item,
            hotPath: loc.tier === 'hot' ? item.path : '',
            coldPath: loc.tier === 'cold' ? item.path : '',
            copies: [copyInfo]
          });
        } else {
          existing.copies.push(copyInfo);
          if (loc.tier === 'hot' && !existing.hotPath) existing.hotPath = item.path;
          if (loc.tier === 'cold' && !existing.coldPath) existing.coldPath = item.path;
          if (item.sizeBytes > existing.sizeBytes) existing.sizeBytes = item.sizeBytes;
        }
      }
    }

    const out = [];
    for (const item of merged.values()) {
      const activePath = item.hotPath || item.coldPath || item.path;
      const tier = item.hotPath && item.coldPath
        ? 'hot+cold'
        : (item.hotPath ? 'hot' : 'cold');
      const pin = hotSet.has(item.model) ? 'hot' : (coldSet.has(item.model) ? 'cold' : 'auto');
      out.push({
        ...item,
        path: activePath,
        activePath,
        tier,
        pin,
        usage: this._getUsageSummary(item.model, nowMs)
      });
    }
    return out.sort((a, b) => b.sizeGb - a.sizeGb);
  }

  recordModelUse(modelName, { triggerAutoRebalance = true } = {}) {
    const clean = String(modelName || '').trim();
    if (!clean) return;
    const nowMs = this._nowFn();
    const settings = this.getSettings();
    const windowMs = settings.hitWindowHours * 3600 * 1000;
    const entry = this.state.usage[clean] || { totalHits: 0, hitTimestamps: [], lastUsedAt: 0, lastMovedAt: 0 };
    entry.totalHits = (Number(entry.totalHits) || 0) + 1;
    entry.hitTimestamps = [...(Array.isArray(entry.hitTimestamps) ? entry.hitTimestamps : []), nowMs]
      .filter((ts) => nowMs - Number(ts) <= windowMs)
      .slice(-200);
    entry.lastUsedAt = nowMs;
    this.state.usage[clean] = entry;
    this._saveStats();

    if (triggerAutoRebalance && settings.enabled && settings.autoPromoteEnabled && !this._rebalanceScheduled) {
      this._rebalanceScheduled = true;
      setImmediate(() => {
        this._rebalanceScheduled = false;
        this.rebalance({ reason: 'auto_usage' }).catch(() => {});
      });
    }
  }

  async _copyWithVerify(srcPath, dstPath, expectedBytes, meta = {}) {
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    if (this._copyFileFn) {
      this._activeTransfer = { ...meta, from: srcPath, to: dstPath, copiedBytes: 0, totalBytes: expectedBytes, percent: 0, startedAt: this._nowFn() };
      try {
        await this._copyFileFn(srcPath, dstPath, expectedBytes);
      } finally {
        this._activeTransfer = null;
      }
      return;
    }

    const tmpPath = `${dstPath}.tunlink.tmp`;
    let copiedBytes = 0;
    this._activeTransfer = {
      ...meta,
      from: srcPath,
      to: dstPath,
      copiedBytes: 0,
      totalBytes: expectedBytes,
      percent: 0,
      startedAt: this._nowFn()
    };

    try {
      await new Promise((resolve, reject) => {
        const rs = fs.createReadStream(srcPath, { highWaterMark: 4 * 1024 * 1024 });
        const ws = fs.createWriteStream(tmpPath);
        rs.on('data', (chunk) => {
          copiedBytes += chunk.length;
          if (this._activeTransfer) {
            this._activeTransfer.copiedBytes = copiedBytes;
            this._activeTransfer.percent = expectedBytes > 0 ? Math.min(100, Math.round((copiedBytes / expectedBytes) * 100)) : 0;
          }
        });
        rs.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        rs.pipe(ws);
      });

      const actualBytes = fs.statSync(tmpPath).size;
      if (expectedBytes > 0 && actualBytes !== expectedBytes) {
        throw new Error(`VERIFY_SIZE_MISMATCH: expected ${expectedBytes}, got ${actualBytes}`);
      }
      fs.renameSync(tmpPath, dstPath);
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      throw err;
    } finally {
      this._activeTransfer = null;
    }
  }

  _withLock(fn) {
    const run = this._transferLock.then(fn, fn);
    this._transferLock = run.catch(() => {});
    return run;
  }

  _demoteInner(modelName, { force = false } = {}) {
    return (async () => {
      const settings = this.getSettings();
      const entry = this.getUnifiedGgufCatalog().find((m) => m.model === modelName);
      if (!entry) return { ok: false, reason: 'MODEL_NOT_FOUND', model: modelName };
      if (!entry.hotPath) return { ok: true, alreadyCold: true, model: modelName };
      if (entry.pin === 'hot' && !force) return { ok: false, reason: 'MODEL_PINNED_HOT', model: modelName };

      const targetCold = entry.coldPath || path.join(settings.coldDir, entry.model);
      let coldValid = false;
      try {
        coldValid = fs.existsSync(targetCold) && fs.statSync(targetCold).size === entry.sizeBytes;
      } catch {
        coldValid = false;
      }

      if (!coldValid) {
        // Apply 80% cap on coldDir ONLY when it resolves onto the OS disk (e.g. unmounted HDD fallback onto '/').
        if (this._isOsDiskFn(settings.coldDir)) {
          const coldInfo = this._diskInfoFn(settings.coldDir);
          if (coldInfo.ok && coldInfo.totalBytes > 0) {
            const coldCapReserve = Math.ceil(coldInfo.totalBytes * (1 - settings.osDiskMaxUsedPercent / 100));
            if (coldInfo.freeBytes < entry.sizeBytes + coldCapReserve) {
              this._recordEvent({ type: 'skip_os_disk_cap', model: entry.model, freeGb: coldInfo.freeGb, osDiskMaxUsedPercent: settings.osDiskMaxUsedPercent });
              return { ok: false, reason: 'INSUFFICIENT_COLD_SPACE', model: entry.model, osDiskCapApplied: true, osDiskMaxUsedPercent: settings.osDiskMaxUsedPercent };
            }
          }
        }
        await this._copyWithVerify(entry.hotPath, targetCold, entry.sizeBytes, { model: entry.model, action: 'demote' });
      }
      fs.unlinkSync(entry.hotPath);
      const u = this.state.usage[entry.model] || { totalHits: 0, hitTimestamps: [], lastUsedAt: 0, lastMovedAt: 0 };
      u.lastMovedAt = this._nowFn();
      this.state.usage[entry.model] = u;
      this._recordEvent({ type: 'demote', model: entry.model, sizeGb: entry.sizeGb });
      return { ok: true, action: 'demote', model: entry.model, coldPath: targetCold };
    })();
  }

  demoteModel(modelName, opts = {}) {
    return this._withLock(() => this._demoteInner(modelName, opts));
  }

  _promoteInner(modelName, { force = false } = {}) {
    return (async () => {
      const settings = this.getSettings();
      const nowMs = this._nowFn();
      const catalog = this.getUnifiedGgufCatalog();
      const entry = catalog.find((m) => m.model === modelName);
      if (!entry) return { ok: false, reason: 'MODEL_NOT_FOUND', model: modelName };
      if (entry.hotPath) return { ok: true, alreadyHot: true, model: modelName, hotPath: entry.hotPath };
      if (entry.pin === 'cold' && !force) return { ok: false, reason: 'MODEL_PINNED_COLD', model: modelName };

      // Cooldown check (unless force or explicitly pinned hot)
      const cooldownMs = settings.moveCooldownHours * 3600 * 1000;
      if (!force && entry.pin !== 'hot' && entry.usage.lastMovedAt > 0 && nowMs - entry.usage.lastMovedAt < cooldownMs) {
        return { ok: false, reason: 'MOVE_COOLDOWN', model: modelName };
      }

      // Daily SSD TBW budget guard
      const bucket = this._ensureDailyWriteBucket(nowMs);
      const maxDailyBytes = settings.maxDailySsdWriteGb * 1e9;
      if (!force && bucket.bytes + entry.sizeBytes > maxDailyBytes) {
        this._recordEvent({ type: 'skip_tbw_guard', model: modelName, neededGb: entry.sizeGb, usedGb: Number((bucket.bytes / 1e9).toFixed(2)), limitGb: settings.maxDailySsdWriteGb });
        return { ok: false, reason: 'TBW_DAILY_LIMIT_REACHED', model: modelName };
      }

      // Check SSD free space; apply hard 80% cap ONLY when hotDir resolves onto the OS disk
      // (dedicated SSD 120GB / HDD 2TB drives keep normal minReserveGb headroom).
      const reserveBytes = settings.minReserveGb * 1e9;
      const isHotOnOsDisk = Boolean(this._isOsDiskFn(settings.hotDir));
      const osGuard = this._checkOsDiskGuardFn
        ? this._checkOsDiskGuardFn({ paths: [settings.hotDir], additionalBytes: isHotOnOsDisk ? entry.sizeBytes : 0, maxUsedPercent: settings.osDiskMaxUsedPercent })
        : checkDiskCapGuard({ paths: [settings.hotDir], additionalBytes: isHotOnOsDisk ? entry.sizeBytes : 0, maxUsedPercent: settings.osDiskMaxUsedPercent });
      if (osGuard && osGuard.allowed === false && !isHotOnOsDisk) {
        this._recordEvent({ type: 'skip_os_disk_cap', model: modelName, reason: osGuard.reason });
        return { ok: false, reason: 'OS_DISK_CAP_EXCEEDED', model: modelName, osDiskCapApplied: true, osDiskMaxUsedPercent: settings.osDiskMaxUsedPercent, detail: osGuard.reason };
      }

      let ssdInfo = this._diskInfoFn(settings.hotDir);
      if (!ssdInfo.ok) {
        return { ok: false, reason: 'HOT_DIR_UNAVAILABLE', hotDir: settings.hotDir };
      }
      const capReserveBytes = (isHotOnOsDisk && ssdInfo.totalBytes > 0)
        ? Math.ceil(ssdInfo.totalBytes * (1 - settings.osDiskMaxUsedPercent / 100))
        : 0;
      const requiredFreeBytes = entry.sizeBytes + Math.max(reserveBytes, capReserveBytes);
      if (ssdInfo.freeBytes < requiredFreeBytes) {
        const activeModel = String(this._getActiveModelFn?.() || '');
        const evictable = catalog
          .filter((m) => m.hotPath && m.model !== modelName && m.pin !== 'hot' && m.model !== activeModel)
          .sort((a, b) => (a.usage.lastUsedAt || 0) - (b.usage.lastUsedAt || 0));

        for (const cand of evictable) {
          if (ssdInfo.freeBytes >= requiredFreeBytes) break;
          await this._demoteInner(cand.model, { force: true });
          ssdInfo = this._diskInfoFn(settings.hotDir);
        }
      }

      if (ssdInfo.freeBytes < requiredFreeBytes) {
        const neededGb = Number((requiredFreeBytes / 1e9).toFixed(2));
        this._recordEvent({ type: 'skip_no_space', model: modelName, neededGb, freeGb: ssdInfo.freeGb, osDiskCapApplied: isHotOnOsDisk, osDiskMaxUsedPercent: settings.osDiskMaxUsedPercent });
        return { ok: false, reason: 'INSUFFICIENT_SSD_SPACE', model: modelName, neededGb, freeGb: ssdInfo.freeGb, osDiskCapApplied: isHotOnOsDisk, osDiskMaxUsedPercent: settings.osDiskMaxUsedPercent };
      }

      const dstPath = path.join(settings.hotDir, entry.model);
      await this._copyWithVerify(entry.coldPath, dstPath, entry.sizeBytes, { model: entry.model, action: 'promote' });

      bucket.bytes += entry.sizeBytes;
      const u = this.state.usage[entry.model] || { totalHits: 0, hitTimestamps: [], lastUsedAt: 0, lastMovedAt: 0 };
      u.lastMovedAt = this._nowFn();
      this.state.usage[entry.model] = u;

      if (settings.mode === 'move' && entry.coldPath && fs.existsSync(entry.coldPath)) {
        fs.unlinkSync(entry.coldPath);
      }

      this._recordEvent({ type: 'promote', model: entry.model, mode: settings.mode, sizeGb: entry.sizeGb });
      return { ok: true, action: 'promote', mode: settings.mode, model: entry.model, hotPath: dstPath };
    })();
  }

  promoteModel(modelName, opts = {}) {
    return this._withLock(() => this._promoteInner(modelName, opts));
  }

  rebalance({ force = false, reason = 'manual' } = {}) {
    return this._withLock(async () => {
      const settings = this.getSettings();
      if (!settings.enabled && !force) return { ok: false, skipped: true, reason: 'DISABLED' };
      const nowMs = this._nowFn();
      const idleDemoteMs = settings.demoteIdleDays * 24 * 3600 * 1000;
      const actions = [];

      // 1. Demote models explicitly pinned cold
      for (const m of this.getUnifiedGgufCatalog()) {
        if (m.pin === 'cold' && m.hotPath) {
          actions.push(await this._demoteInner(m.model, { force }));
        }
      }

      // 2. Demote unpinned idle hot models older than demoteIdleDays
      const activeModel = String(this._getActiveModelFn?.() || '');
      for (const m of this.getUnifiedGgufCatalog()) {
        if (m.pin === 'auto' && m.hotPath && m.model !== activeModel && m.usage.lastUsedAt > 0 && nowMs - m.usage.lastUsedAt > idleDemoteMs) {
          actions.push(await this._demoteInner(m.model, { force }));
        }
      }

      // 3. Promote models explicitly pinned hot
      for (const m of this.getUnifiedGgufCatalog()) {
        if (m.pin === 'hot' && !m.hotPath) {
          actions.push(await this._promoteInner(m.model, { force }));
        }
      }

      // 4. Auto-promote frequently used cold models
      if (settings.autoPromoteEnabled) {
        const candidates = this.getUnifiedGgufCatalog()
          .filter((m) => m.pin === 'auto' && !m.hotPath && m.usage.recentHits24h >= settings.promoteMinHits)
          .sort((a, b) => b.usage.recentHits24h - a.usage.recentHits24h);
        for (const cand of candidates) {
          actions.push(await this._promoteInner(cand.model, { force }));
        }
      }

      return { ok: true, reason, actions };
    });
  }

  getStatus() {
    const settings = this.getSettings();
    const bucket = this._ensureDailyWriteBucket();
    return {
      enabled: settings.enabled,
      settings,
      locations: settings.locations.map((loc) => ({ ...loc, ...this._diskInfoFn(loc.path) })),
      disks: {
        hot: { path: settings.hotDir, ...this._diskInfoFn(settings.hotDir) },
        cold: { path: settings.coldDir, ...this._diskInfoFn(settings.coldDir) }
      },
      models: this.getUnifiedGgufCatalog(),
      dailySsdWritesGb: Number((bucket.bytes / 1e9).toFixed(2)),
      maxDailySsdWriteGb: settings.maxDailySsdWriteGb,
      activeTransfer: this._activeTransfer ? { ...this._activeTransfer } : null,
      events: (this.state.events || []).slice(-15)
    };
  }
}
