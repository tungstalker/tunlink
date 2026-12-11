// Circuit breaker with cooldown, half-open probing and adaptive re-open.
//
// A breaker is keyed by a free-form string such as:
//   node:<nodeId>:local-ai
//   api:<providerId>
//   cli:<engine>:<accountId>
//
// States:
//   closed    -> traffic flows; consecutive failures are counted.
//   open      -> traffic is rejected until openUntil.
//   half_open -> a small number of probe requests are allowed through; a success
//                closes the breaker, a failure re-opens it with a longer cooldown.
//
// The registry is intentionally dependency free so it can be unit tested and
// reused by the router, the API pool and the swarm orchestrator.

function envInt(name, fallback, min, max) {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

export const DEFAULT_CB_FAILURE_THRESHOLD = envInt('TUNLINK_CB_FAILURES', 3, 1, 100);
export const DEFAULT_CB_COOLDOWN_MS = envInt('TUNLINK_CB_COOLDOWN_MS', 30000, 1000, 3600000);
export const DEFAULT_CB_HALF_OPEN_MAX = envInt('TUNLINK_CB_HALF_OPEN_MAX', 1, 1, 10);

export class CircuitBreakerRegistry {
  constructor({
    failureThreshold = DEFAULT_CB_FAILURE_THRESHOLD,
    cooldownMs = DEFAULT_CB_COOLDOWN_MS,
    halfOpenMax = DEFAULT_CB_HALF_OPEN_MAX,
    maxCooldownMs = 15 * 60 * 1000,
    now = () => Date.now()
  } = {}) {
    this.failureThreshold = Math.max(1, Number(failureThreshold) || 1);
    this.cooldownMs = Math.max(1000, Number(cooldownMs) || 30000);
    this.halfOpenMax = Math.max(1, Number(halfOpenMax) || 1);
    this.maxCooldownMs = Math.max(this.cooldownMs, Number(maxCooldownMs) || 15 * 60 * 1000);
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.entries = new Map();
  }

  _entry(key) {
    const id = String(key || '').trim();
    if (!id) throw new Error('Circuit breaker cần một key.');
    let e = this.entries.get(id);
    if (!e) {
      e = {
        key: id,
        state: 'closed',
        failures: 0,
        consecutiveOpens: 0,
        openedAt: 0,
        openUntil: 0,
        cooldownMs: this.cooldownMs,
        halfOpenInFlight: 0,
        successes: 0,
        rejections: 0,
        lastError: '',
        lastStateChangeAt: this.now()
      };
      this.entries.set(id, e);
    }
    return e;
  }

  _toHalfOpen(e, now) {
    e.state = 'half_open';
    e.halfOpenInFlight = 0;
    e.lastStateChangeAt = now;
  }

  // Read-only state: open -> half_open transition is reflected once the cooldown
  // elapsed, but no probe slot is consumed.
  state(key, nowMs = null) {
    const e = this._entry(key);
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    if (e.state === 'open' && now >= e.openUntil) this._toHalfOpen(e, now);
    return {
      key: e.key,
      state: e.state,
      failures: e.failures,
      consecutiveOpens: e.consecutiveOpens,
      cooldownMs: e.cooldownMs,
      openUntil: e.openUntil,
      cooldownSecLeft: e.state === 'open' ? Math.max(0, Math.ceil((e.openUntil - now) / 1000)) : 0,
      halfOpenInFlight: e.halfOpenInFlight,
      successes: e.successes,
      rejections: e.rejections,
      lastError: e.lastError,
      lastStateChangeAt: e.lastStateChangeAt
    };
  }

  isOpen(key, nowMs = null) {
    return this.state(key, nowMs).state !== 'closed';
  }

  // Returns true when the caller may send one request through this key.
  allow(key, nowMs = null) {
    const e = this._entry(key);
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    if (e.state === 'open') {
      if (now < e.openUntil) {
        e.rejections += 1;
        return false;
      }
      this._toHalfOpen(e, now);
    }
    if (e.state === 'half_open') {
      if (e.halfOpenInFlight >= this.halfOpenMax) {
        e.rejections += 1;
        return false;
      }
      e.halfOpenInFlight += 1;
    }
    return true;
  }

  success(key, nowMs = null) {
    const e = this._entry(key);
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    e.successes += 1;
    e.failures = 0;
    e.consecutiveOpens = 0;
    e.halfOpenInFlight = Math.max(0, e.halfOpenInFlight - 1);
    if (e.state !== 'closed') {
      e.state = 'closed';
      e.openUntil = 0;
      e.openedAt = 0;
      e.cooldownMs = this.cooldownMs;
      e.lastStateChangeAt = now;
    }
    e.lastError = '';
    return this.state(key, now);
  }

  // rateLimit=true opens immediately (429 / quota) using Retry-After when given.
  failure(key, { cooldownMs = 0, rateLimit = false, error = '', nowMs = null } = {}) {
    const e = this._entry(key);
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    e.failures += 1;
    e.lastError = String(error || '').slice(0, 220);
    e.halfOpenInFlight = Math.max(0, e.halfOpenInFlight - 1);

    const shouldOpen = rateLimit || e.failures >= this.failureThreshold;
    if (!shouldOpen) return this.state(key, now);

    e.consecutiveOpens += 1;
    const base = Math.max(1000, Number(cooldownMs) || e.cooldownMs || this.cooldownMs);
    const escalated = rateLimit
      ? base
      : Math.min(this.maxCooldownMs, base * 2 ** Math.min(6, e.consecutiveOpens - 1));
    e.state = 'open';
    e.openedAt = now;
    e.cooldownMs = escalated;
    e.openUntil = now + escalated;
    e.halfOpenInFlight = 0;
    e.lastStateChangeAt = now;
    return this.state(key, now);
  }

  // Release a half-open probe without judging the request (used for user aborts).
  releaseProbe(key, nowMs = null) {
    const e = this._entry(key);
    e.halfOpenInFlight = Math.max(0, e.halfOpenInFlight - 1);
    return this.state(key, nowMs);
  }

  reset(key, nowMs = null) {
    const e = this._entry(key);
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    e.state = 'closed';
    e.failures = 0;
    e.consecutiveOpens = 0;
    e.openUntil = 0;
    e.openedAt = 0;
    e.cooldownMs = this.cooldownMs;
    e.halfOpenInFlight = 0;
    e.lastError = '';
    e.lastStateChangeAt = now;
    return this.state(key, now);
  }

  resetAll(nowMs = null) {
    for (const key of this.entries.keys()) this.reset(key, nowMs);
  }

  // Drop long-idle closed entries so a long-lived server does not grow forever.
  prune({ maxEntries = 2000, idleMs = 6 * 60 * 60 * 1000, nowMs = null } = {}) {
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    if (this.entries.size <= maxEntries) return 0;
    let removed = 0;
    for (const [key, e] of this.entries) {
      if (this.entries.size - removed <= maxEntries) break;
      if (e.state === 'closed' && now - (e.lastStateChangeAt || 0) > idleMs) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  snapshot(nowMs = null) {
    const now = nowMs === null || nowMs === undefined ? this.now() : Number(nowMs);
    return [...this.entries.keys()]
      .map((key) => this.state(key, now))
      .sort((a, b) => b.cooldownSecLeft - a.cooldownSecLeft || a.key.localeCompare(b.key));
  }

  openKeys(nowMs = null) {
    return this.snapshot(nowMs).filter((s) => s.state !== 'closed').map((s) => s.key);
  }
}

let sharedRegistry = null;

export function getSharedCircuitBreakers() {
  if (!sharedRegistry) sharedRegistry = new CircuitBreakerRegistry();
  return sharedRegistry;
}

export function nodeEngineKey(nodeId, engine = 'local-ai') {
  return `node:${String(nodeId || '').trim()}:${String(engine || 'local-ai').toLowerCase()}`;
}

export function apiProviderKey(providerId) {
  return `api:${String(providerId || '').trim()}`;
}

export function cliAccountKey(engine, accountId = '') {
  const suffix = accountId ? `:${accountId}` : '';
  return `cli:${String(engine || '').toLowerCase()}${suffix}`;
}
