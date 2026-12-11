// Lightweight warm pool / keep-alive for swarm peers.
//
// Cold starts are expensive: a peer that just booted may still be scanning its
// projects, loading a model or reconnecting to the swarm. Instead of discovering
// that on a real job, the warm pool keeps a short-lived "warm" flag per peer and
// refreshes it with a cheap health request on a timer.
//
// Env switches:
//   TUNLINK_WARM_POOL=0              -> disable the background keep-alive
//   TUNLINK_WARM_POOL_INTERVAL_MS    -> ping interval (default 90000)
//   TUNLINK_WARM_POOL_TTL_MS         -> how long a peer stays "warm" (default 180000)

function envFlag(name, fallback = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return !/^(0|false|off|no)$/i.test(String(raw).trim());
}

function envInt(name, fallback, min, max) {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

export function isWarmPoolEnabled() {
  return envFlag('TUNLINK_WARM_POOL', true);
}

export class WarmPool {
  constructor({
    ttlMs = envInt('TUNLINK_WARM_POOL_TTL_MS', 180000, 10000, 3600000),
    intervalMs = envInt('TUNLINK_WARM_POOL_INTERVAL_MS', 90000, 10000, 3600000),
    enabled = isWarmPoolEnabled(),
    now = () => Date.now()
  } = {}) {
    this.ttlMs = ttlMs;
    this.intervalMs = intervalMs;
    this.enabled = enabled !== false;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.entries = new Map();
    this._timer = null;
    this._ticking = false;
    this.lastTickAt = 0;
    this.lastError = '';
    this.totalPings = 0;
    this.totalFailures = 0;
  }

  touch(key, meta = {}) {
    const id = String(key || '').trim();
    if (!id) return null;
    const now = this.now();
    const entry = {
      key: id,
      warm: true,
      lastSeenAt: now,
      lastLatencyMs: Math.max(0, Number(meta.latencyMs) || 0),
      nodeName: String(meta.nodeName || ''),
      error: ''
    };
    this.entries.set(id, entry);
    return entry;
  }

  markCold(key, error = '') {
    const id = String(key || '').trim();
    if (!id) return;
    const prev = this.entries.get(id) || { key: id };
    this.entries.set(id, { ...prev, warm: false, error: String(error || '').slice(0, 180) });
  }

  isWarm(key) {
    const id = String(key || '').trim();
    const e = this.entries.get(id);
    if (!e || !e.warm) return false;
    return this.now() - (e.lastSeenAt || 0) <= this.ttlMs;
  }

  prune() {
    const now = this.now();
    for (const [key, e] of this.entries) {
      if (now - (e.lastSeenAt || 0) > this.ttlMs * 4) this.entries.delete(key);
    }
  }

  // getKeys: async () => string[]; probe: async (key) => ({ok, latencyMs, nodeName})
  start({ getKeys, probe } = {}) {
    if (!this.enabled || this._timer || typeof getKeys !== 'function' || typeof probe !== 'function') return false;
    this._timer = setInterval(() => {
      this.tick({ getKeys, probe }).catch(() => {});
    }, this.intervalMs);
    if (typeof this._timer?.unref === 'function') this._timer.unref();
    // First probe shortly after boot so the first job already benefits.
    setTimeout(() => { this.tick({ getKeys, probe }).catch(() => {}); }, 5000).unref?.();
    return true;
  }

  async tick({ getKeys, probe } = {}) {
    if (!this.enabled || this._ticking) return 0;
    this._ticking = true;
    this.lastTickAt = this.now();
    let count = 0;
    try {
      const keys = await getKeys();
      for (const key of Array.isArray(keys) ? keys : []) {
        if (!key || this.isWarm(key)) continue;
        this.totalPings += 1;
        const t0 = Date.now();
        try {
          const res = await probe(key);
          if (res && res.ok !== false) {
            this.touch(key, { latencyMs: res.latencyMs || (Date.now() - t0), nodeName: res.nodeName || '' });
            count += 1;
          } else {
            this.markCold(key, res?.error || 'health check failed');
            this.totalFailures += 1;
          }
        } catch (err) {
          this.markCold(key, err?.message || err);
          this.totalFailures += 1;
        }
      }
      this.prune();
      this.lastError = '';
    } catch (err) {
      this.lastError = String(err?.message || err).slice(0, 180);
    } finally {
      this._ticking = false;
    }
    return count;
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  snapshot() {
    const now = this.now();
    return {
      enabled: this.enabled,
      ttlMs: this.ttlMs,
      intervalMs: this.intervalMs,
      lastTickAt: this.lastTickAt,
      totalPings: this.totalPings,
      totalFailures: this.totalFailures,
      warmCount: [...this.entries.values()].filter((e) => e.warm && now - (e.lastSeenAt || 0) <= this.ttlMs).length,
      entries: [...this.entries.values()]
        .map((e) => ({ ...e, ageMs: now - (e.lastSeenAt || 0), warm: Boolean(e.warm && now - (e.lastSeenAt || 0) <= this.ttlMs) }))
        .sort((a, b) => a.ageMs - b.ageMs)
    };
  }
}
