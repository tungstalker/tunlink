import os from 'node:os';

// Zero-leak slot manager.
//
// Every execution slot is a real object with an id, an owner and a heartbeat.
// Release is idempotent, always happens in `finally`, and a periodic cleaner
// reclaims leases whose owner stopped heartbeating (crash, hung promise, killed
// worker) so the pool can never stay permanently full.
//
// API is close to the old Semaphore used by AiPoolManager:
//   const lease = await slots.acquire({ timeoutMs });
//   try { ...; lease.touch(); } finally { lease.release(); }
//   await slots.run(fn, { timeoutMs });   // wraps acquire/finally for you

function makeTimeoutError(message, code = 'SLOT_TIMEOUT') {
  const err = new Error(message);
  err.code = code;
  return err;
}

function makeAbortError() {
  const err = new Error('Thao tác đã bị hủy.');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

export class ZeroLeakSlotManager {
  constructor({
    limit = 4,
    name = 'slots',
    leaseTimeoutMs = 5 * 60 * 1000,
    orphanSweepIntervalMs = 15000,
    onOrphan = null,
    now = () => Date.now(),
    autoStartCleaner = true
  } = {}) {
    this.limit = Math.max(1, Math.min(512, Math.floor(Number(limit) || 1)));
    this.name = String(name || 'slots');
    this.leaseTimeoutMs = Math.max(5000, Number(leaseTimeoutMs) || 5 * 60 * 1000);
    this.orphanSweepIntervalMs = Math.max(1000, Number(orphanSweepIntervalMs) || 15000);
    this.onOrphan = typeof onOrphan === 'function' ? onOrphan : null;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.active = new Map();
    this.queue = [];
    this.peak = 0;
    this.totalAcquired = 0;
    this.totalReleased = 0;
    this.totalTimedOut = 0;
    this.totalOrphansReaped = 0;
    this.totalQueueTimeouts = 0;
    this._seq = 0;
    this._cleaner = null;
    if (autoStartCleaner && this.orphanSweepIntervalMs > 0) this.startCleaner();
  }

  get pending() {
    return this.queue.length;
  }

  get activeCount() {
    return this.active.size;
  }

  get stats() {
    return {
      name: this.name,
      limit: this.limit,
      active: this.active.size,
      pending: this.queue.length,
      peak: this.peak,
      totalAcquired: this.totalAcquired,
      totalReleased: this.totalReleased,
      totalTimedOut: this.totalTimedOut,
      totalQueueTimeouts: this.totalQueueTimeouts,
      orphansReaped: this.totalOrphansReaped,
      leaseTimeoutMs: this.leaseTimeoutMs,
      orphanSweepIntervalMs: this.orphanSweepIntervalMs,
      oldestLeaseAgeMs: this._oldestLeaseAgeMs()
    };
  }

  _oldestLeaseAgeMs() {
    const now = this.now();
    let oldest = 0;
    for (const lease of this.active.values()) {
      oldest = Math.max(oldest, now - lease.startedAt);
    }
    return oldest;
  }

  _newLease({ owner = '', ttlMs = this.leaseTimeoutMs } = {}) {
    this._seq += 1;
    const id = `${this.name}-${this._seq}-${Math.random().toString(36).slice(2, 8)}`;
    const now = this.now();
    const manager = this;
    // Callable release keeps the old Semaphore contract: `const release = await acquire(); release();`
    // while still exposing lease metadata for diagnostics and heartbeats.
    const lease = function releaseLease() {
      return manager.release(id);
    };
    lease.id = id;
    lease.owner = String(owner || '');
    lease.startedAt = now;
    lease.lastTouchAt = now;
    lease.ttlMs = Math.max(1000, Number(ttlMs) || this.leaseTimeoutMs);
    lease.released = false;
    lease.release = lease;
    lease.touch = () => {
      lease.lastTouchAt = manager.now();
      return lease;
    };
    return lease;
  }

  acquire({ timeoutMs = 0, signal = null, owner = '', ttlMs = this.leaseTimeoutMs } = {}) {
    if (signal?.aborted) return Promise.reject(makeAbortError());
    if (this.active.size < this.limit) {
      const lease = this._newLease({ owner, ttlMs });
      this.active.set(lease.id, lease);
      this.totalAcquired += 1;
      this.peak = Math.max(this.peak, this.active.size);
      return Promise.resolve(lease);
    }

    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, settled: false, timer: null, onAbort: null, owner, ttlMs };
      const cleanup = () => {
        if (entry.timer) clearTimeout(entry.timer);
        if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
        entry.timer = null;
        entry.onAbort = null;
      };
      entry.cleanup = cleanup;
      if (Number(timeoutMs) > 0) {
        entry.timer = setTimeout(() => {
          if (entry.settled) return;
          entry.settled = true;
          cleanup();
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          this.totalQueueTimeouts += 1;
          reject(makeTimeoutError(`Hết thời gian chờ slot "${this.name}" (${timeoutMs}ms).`));
        }, Number(timeoutMs));
        if (typeof entry.timer?.unref === 'function') entry.timer.unref();
      }
      if (signal) {
        entry.onAbort = () => {
          if (entry.settled) return;
          entry.settled = true;
          cleanup();
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(makeAbortError());
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
    });
  }

  release(id) {
    const leaseId = typeof id === 'string' ? id : id?.id;
    const lease = this.active.get(leaseId);
    if (!lease || lease.released) return false;
    lease.released = true;
    this.active.delete(leaseId);
    this.totalReleased += 1;
    this._drain();
    return true;
  }

  _drain() {
    while (this.active.size < this.limit && this.queue.length > 0) {
      const entry = this.queue.shift();
      if (!entry || entry.settled) continue;
      entry.settled = true;
      entry.cleanup();
      const lease = this._newLease({ owner: entry.owner || 'queued', ttlMs: entry.ttlMs });
      this.active.set(lease.id, lease);
      this.totalAcquired += 1;
      this.peak = Math.max(this.peak, this.active.size);
      entry.resolve(lease);
    }
  }

  // Guarantees release on throw, timeout or abort.
  async run(fn, { timeoutMs = 0, owner = '', ttlMs = this.leaseTimeoutMs, signal = null } = {}) {
    const lease = await this.acquire({ timeoutMs, signal, owner, ttlMs });
    let timer = null;
    try {
      if (Number(timeoutMs) > 0) {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            this.totalTimedOut += 1;
            reject(makeTimeoutError(`Slot "${this.name}" quá thời gian thực thi (${timeoutMs}ms).`));
          }, Number(timeoutMs));
          if (typeof timer?.unref === 'function') timer.unref();
          Promise.resolve()
            .then(fn)
            .then(resolve, reject);
        });
      }
      return await fn();
    } finally {
      if (timer) clearTimeout(timer);
      lease.release();
    }
  }

  // Reclaims leases that stopped heartbeating. Returns the number reclaimed.
  sweep(nowMs = null) {
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    let reaped = 0;
    for (const [id, lease] of [...this.active.entries()]) {
      const age = now - (lease.lastTouchAt || lease.startedAt || 0);
      if (age < lease.ttlMs) continue;
      lease.released = true;
      this.active.delete(id);
      this.totalReleased += 1;
      this.totalOrphansReaped += 1;
      reaped += 1;
      if (this.onOrphan) {
        try {
          this.onOrphan({ id, owner: lease.owner, ageMs: age, ttlMs: lease.ttlMs });
        } catch {}
      }
    }
    if (reaped > 0) this._drain();
    return reaped;
  }

  startCleaner() {
    if (this._cleaner) return;
    this._cleaner = setInterval(() => {
      try {
        this.sweep();
      } catch {}
    }, this.orphanSweepIntervalMs);
    if (typeof this._cleaner?.unref === 'function') this._cleaner.unref();
  }

  stopCleaner() {
    if (this._cleaner) clearInterval(this._cleaner);
    this._cleaner = null;
  }

  closeAll() {
    for (const id of [...this.active.keys()]) this.release(id);
    for (const entry of this.queue.splice(0)) {
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanup?.();
        entry.reject(makeAbortError());
      }
    }
    this.stopCleaner();
  }

  snapshot() {
    return {
      ...this.stats,
      leases: [...this.active.values()].map((l) => ({
        id: l.id,
        owner: l.owner,
        startedAt: l.startedAt,
        ageMs: this.now() - l.startedAt,
        ttlMs: l.ttlMs
      }))
    };
  }
}

export function createSlotManager(options = {}) {
  return new ZeroLeakSlotManager(options);
}

/**
 * VRAM/RAM-aware dynamic slot queue with model-affinity anti-thrashing and idle eviction.
 */
export class DynamicSlotQueue extends ZeroLeakSlotManager {
  constructor({
    limit = 4,
    name = 'dynamic-slots',
    leaseTimeoutMs = 5 * 60 * 1000,
    orphanSweepIntervalMs = 15000,
    lowVramThresholdMb = 1500,
    lowRamThresholdMb = 2048,
    maxSkips = 3,
    idleEvictMs = 300_000,
    getResourcePressure = null,
    onIdle = null,
    ...rest
  } = {}) {
    super({ limit, name, leaseTimeoutMs, orphanSweepIntervalMs, ...rest });
    this.lowVramThresholdMb = Math.max(256, Number(lowVramThresholdMb) || 1500);
    this.lowRamThresholdMb = Math.max(256, Number(lowRamThresholdMb) || 2048);
    this.maxSkips = Math.max(1, Math.floor(Number(maxSkips) || 3));
    this.idleEvictMs = Math.max(0, Number(idleEvictMs) || 0);
    this.getResourcePressure = typeof getResourcePressure === 'function'
      ? getResourcePressure
      : () => ({
          freeRamMb: Math.round(os.freemem() / (1024 * 1024)),
          freeVramMb: null
        });
    this.onIdle = typeof onIdle === 'function' ? onIdle : null;
    this.currentLoadedModel = '';
    this.affinityHits = 0;
    this.starvationOverrides = 0;
    this._idleTimer = null;
  }

  _isUnderPressure() {
    try {
      const p = this.getResourcePressure() || {};
      const lowVram = p.freeVramMb !== null && p.freeVramMb !== undefined && Number(p.freeVramMb) < this.lowVramThresholdMb;
      const lowRam = p.freeRamMb !== null && p.freeRamMb !== undefined && Number(p.freeRamMb) < this.lowRamThresholdMb;
      return Boolean(lowVram || lowRam);
    } catch {
      return false;
    }
  }

  _activeHeavyCount() {
    let count = 0;
    for (const lease of this.active.values()) {
      if (lease.tier === 'heavy') count += 1;
    }
    return count;
  }

  _canAcquireNow(tier = 'standard') {
    if (this.active.size >= this.limit) return false;
    if (tier === 'heavy' && this._isUnderPressure() && this._activeHeavyCount() >= 1) {
      return false;
    }
    return true;
  }

  _clearIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  _scheduleIdleCheck() {
    this._clearIdleTimer();
    if (!this.onIdle || this.idleEvictMs <= 0 || this.active.size > 0 || !this.currentLoadedModel) return;
    const modelSnapshot = this.currentLoadedModel;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this.active.size === 0 && this.queue.length === 0) {
        try {
          this.onIdle(modelSnapshot);
        } catch {}
      }
    }, this.idleEvictMs);
    if (typeof this._idleTimer.unref === 'function') this._idleTimer.unref();
  }

  acquire({ timeoutMs = 0, signal = null, owner = '', ttlMs = this.leaseTimeoutMs, tier = 'standard', model = '' } = {}) {
    if (signal?.aborted) return Promise.reject(makeAbortError());
    this._clearIdleTimer();

    const cleanTier = String(tier || 'standard');
    const cleanModel = String(model || '').trim();

    if (this._canAcquireNow(cleanTier)) {
      const lease = this._newLease({ owner, ttlMs });
      lease.tier = cleanTier;
      lease.model = cleanModel;
      if (cleanModel) this.currentLoadedModel = cleanModel;
      this.active.set(lease.id, lease);
      this.totalAcquired += 1;
      this.peak = Math.max(this.peak, this.active.size);
      return Promise.resolve(lease);
    }

    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        settled: false,
        timer: null,
        onAbort: null,
        owner,
        ttlMs,
        tier: cleanTier,
        model: cleanModel,
        skips: 0
      };
      const cleanup = () => {
        if (entry.timer) clearTimeout(entry.timer);
        if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
        entry.timer = null;
        entry.onAbort = null;
      };
      entry.cleanup = cleanup;
      if (Number(timeoutMs) > 0) {
        entry.timer = setTimeout(() => {
          if (entry.settled) return;
          entry.settled = true;
          cleanup();
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          this.totalQueueTimeouts += 1;
          reject(makeTimeoutError(`Hết thời gian chờ slot "${this.name}" (${timeoutMs}ms).`));
        }, Number(timeoutMs));
        if (typeof entry.timer?.unref === 'function') entry.timer.unref();
      }
      if (signal) {
        entry.onAbort = () => {
          if (entry.settled) return;
          entry.settled = true;
          cleanup();
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(makeAbortError());
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
    });
  }

  release(id) {
    const ok = super.release(id);
    if (ok && this.active.size === 0 && this.queue.length === 0) {
      this._scheduleIdleCheck();
    }
    return ok;
  }

  _drain() {
    while (this.active.size < this.limit && this.queue.length > 0) {
      // Remove any already-settled entries at the head
      while (this.queue.length > 0 && (!this.queue[0] || this.queue[0].settled)) {
        this.queue.shift();
      }
      if (this.queue.length === 0) break;

      let chosenIdx = -1;
      const head = this.queue[0];

      // Prevent starvation if head has been skipped >= maxSkips times
      if ((head.skips || 0) >= this.maxSkips) {
        if (this._canAcquireNow(head.tier)) {
          chosenIdx = 0;
          this.starvationOverrides += 1;
        }
      }

      // Prefer model affinity among eligible entries to prevent GPU load/unload thrashing
      if (chosenIdx === -1 && this.currentLoadedModel) {
        const affIdx = this.queue.findIndex(
          (e) => e && !e.settled && e.model === this.currentLoadedModel && this._canAcquireNow(e.tier)
        );
        if (affIdx > 0) {
          chosenIdx = affIdx;
          this.affinityHits += 1;
          for (let j = 0; j < affIdx; j += 1) {
            if (this.queue[j]) this.queue[j].skips = (this.queue[j].skips || 0) + 1;
          }
        }
      }

      // Otherwise pick first eligible entry whose tier can run under current pressure
      if (chosenIdx === -1) {
        chosenIdx = this.queue.findIndex((e) => e && !e.settled && this._canAcquireNow(e.tier));
      }

      if (chosenIdx === -1) break;

      const [entry] = this.queue.splice(chosenIdx, 1);
      if (!entry || entry.settled) continue;
      entry.settled = true;
      entry.cleanup();
      const lease = this._newLease({ owner: entry.owner || 'queued', ttlMs: entry.ttlMs });
      lease.tier = entry.tier || 'standard';
      lease.model = entry.model || '';
      if (lease.model) this.currentLoadedModel = lease.model;
      this.active.set(lease.id, lease);
      this.totalAcquired += 1;
      this.peak = Math.max(this.peak, this.active.size);
      entry.resolve(lease);
    }
  }

  async run(fn, { timeoutMs = 0, owner = '', ttlMs = this.leaseTimeoutMs, signal = null, tier = 'standard', model = '' } = {}) {
    const lease = await this.acquire({ timeoutMs, signal, owner, ttlMs, tier, model });
    let timer = null;
    try {
      if (Number(timeoutMs) > 0) {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            this.totalTimedOut += 1;
            reject(makeTimeoutError(`Slot "${this.name}" quá thời gian thực thi (${timeoutMs}ms).`));
          }, Number(timeoutMs));
          if (typeof timer?.unref === 'function') timer.unref();
          Promise.resolve()
            .then(fn)
            .then(resolve, reject);
        });
      }
      return await fn();
    } finally {
      if (timer) clearTimeout(timer);
      lease.release();
    }
  }

  closeAll() {
    this._clearIdleTimer();
    super.closeAll();
  }

  get stats() {
    return {
      ...super.stats,
      activeHeavy: this._activeHeavyCount(),
      currentLoadedModel: this.currentLoadedModel,
      underPressure: this._isUnderPressure(),
      affinityHits: this.affinityHits,
      starvationOverrides: this.starvationOverrides
    };
  }
}
