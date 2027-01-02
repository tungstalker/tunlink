/**
 * swarm-lease-failover.mjs – Layer 3
 * Manages swarm member lease lifecycle, health-check, and automatic
 * failover to the next healthy member when the leader is unreachable.
 */

const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_HEALTH_INTERVAL_MS = 10_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BACKOFF_BASE_MS = 800;

/**
 * @typedef {Object} SwarmMember
 * @property {string} id
 * @property {string} host
 * @property {number} [port]
 * @property {boolean} [healthy]
 */

/**
 * @typedef {Object} LeaseRecord
 * @property {string} memberId
 * @property {number} acquiredAt
 * @property {number} expiresAt
 */

export class SwarmLeaseFailover {
  #members = [];
  #leases = new Map();
  #leaderId = null;
  #ttl;
  #healthInterval;
  #maxRetries;
  #backoffBase;
  #timer = null;
  #onFailover = null;
  #running = false;

  constructor(opts = {}) {
    if (opts !== null && typeof opts !== 'object') {
      throw new Error('SwarmLeaseFailover: opts must be an object');
    }
    if (opts.leaseTtlMs !== undefined && (typeof opts.leaseTtlMs !== 'number' || Number.isNaN(opts.leaseTtlMs))) {
      throw new Error('SwarmLeaseFailover: leaseTtlMs must be a number');
    }
    if (opts.healthIntervalMs !== undefined && (typeof opts.healthIntervalMs !== 'number' || Number.isNaN(opts.healthIntervalMs))) {
      throw new Error('SwarmLeaseFailover: healthIntervalMs must be a number');
    }
    if (opts.maxRetries !== undefined && (typeof opts.maxRetries !== 'number' || Number.isNaN(opts.maxRetries))) {
      throw new Error('SwarmLeaseFailover: maxRetries must be a number');
    }
    if (opts.backoffBaseMs !== undefined && (typeof opts.backoffBaseMs !== 'number' || Number.isNaN(opts.backoffBaseMs))) {
      throw new Error('SwarmLeaseFailover: backoffBaseMs must be a number');
    }
    this.#ttl = opts.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.#healthInterval = opts.healthIntervalMs ?? DEFAULT_HEALTH_INTERVAL_MS;
    this.#maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#backoffBase = opts.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.#onFailover = opts.onFailover ?? null;
  }

  get leaderId() { return this.#leaderId; }
  get members() { return [...this.#members]; }
  get running() { return this.#running; }

  addMember(member) {
    if (!member?.id || typeof member.id !== 'string') {
      throw new Error('SwarmLeaseFailover: member must have a string id');
    }
    const existing = this.#members.findIndex((m) => m.id === member.id);
    if (existing >= 0) {
      this.#members[existing] = { ...this.#members[existing], ...member };
    } else {
      this.#members.push({ healthy: true, ...member });
    }
    return this;
  }

  removeMember(id) {
    this.#members = this.#members.filter((m) => m.id !== id);
    this.#leases.delete(id);
    if (this.#leaderId === id) this.#leaderId = null;
    return this;
  }

  acquire(memberId) {
    if (memberId === null || memberId === undefined) {
      throw new Error('SwarmLeaseFailover: memberId must be a non-empty string');
    }
    if (typeof memberId !== 'string' || !memberId.trim()) {
      throw new Error('SwarmLeaseFailover: memberId must be a non-empty string');
    }
    const member = this.#members.find((m) => m.id === memberId);
    if (!member) throw new Error(`SwarmLeaseFailover: unknown member "${memberId}"`);
    if (member.healthy === false) return null;
    const now = Date.now();
    const lease = { memberId, acquiredAt: now, expiresAt: now + this.#ttl };
    this.#leases.set(memberId, lease);
    if (!this.#leaderId) this.#leaderId = memberId;
    return lease;
  }

  renew(memberId) {
    const lease = this.#leases.get(memberId);
    if (!lease) return null;
    if (Date.now() >= lease.expiresAt) {
      this.#leases.delete(memberId);
      return null;
    }
    const renewed = { ...lease, acquiredAt: Date.now(), expiresAt: Date.now() + this.#ttl };
    this.#leases.set(memberId, renewed);
    return renewed;
  }

  release(memberId) {
    this.#leases.delete(memberId);
    if (this.#leaderId === memberId) {
      this.#leaderId = this.#members.find((m) => m.healthy !== false)?.id ?? null;
    }
  }

  isLeaseValid(memberId) {
    const lease = this.#leases.get(memberId);
    if (!lease) return false;
    if (Date.now() >= lease.expiresAt) {
      this.#leases.delete(memberId);
      return false;
    }
    return true;
  }

  getActiveLeases() {
    const now = Date.now();
    const active = [];
    for (const [id, lease] of this.#leases) {
      if (now < lease.expiresAt) active.push({ ...lease });
      else this.#leases.delete(id);
    }
    return active;
  }

  async failover() {
    const previousLeader = this.#leaderId;
    if (previousLeader) {
      this.#leases.delete(previousLeader);
      const prev = this.#members.find((m) => m.id === previousLeader);
      if (prev) prev.healthy = false;
    }
    const candidates = this.#members
      .filter((m) => m.healthy !== false)
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));
    if (candidates.length === 0) {
      this.#leaderId = null;
      if (this.#onFailover) this.#onFailover({ from: previousLeader, to: null, reason: 'no_healthy_members' });
      return null;
    }
    const next = candidates[0];
    this.#leaderId = next.id;
    const lease = this.acquire(next.id);
    if (this.#onFailover) this.#onFailover({ from: previousLeader, to: next.id, reason: 'explicit_failover' });
    return lease;
  }

  #circuitBreakers = new Map();

  async healthCheck(memberId, probe) {
    const now = Date.now();
    let cb = this.#circuitBreakers.get(memberId) || { failures: 0, openUntil: 0 };
    if (cb.openUntil > now) {
      return { ok: false, memberId, error: 'circuit_breaker_open' };
    }

    let lastError = null;
    for (let attempt = 0; attempt <= this.#maxRetries; attempt++) {
      try {
        if (attempt > 0) {
          const jitter = Math.random() * 200;
          const backoff = Math.min(8000, this.#backoffBase * Math.pow(2, attempt - 1)) + jitter;
          await this.#sleep(backoff);
        }
        if (typeof probe !== 'function') {
          throw new Error('probe must be a function');
        }
        const result = await probe(memberId);
        const member = this.#members.find((m) => m.id === memberId);
        if (member) member.healthy = result?.healthy !== false;
        this.#circuitBreakers.set(memberId, { failures: 0, openUntil: 0 });
        return { ok: result?.healthy !== false, memberId, attempt };
      } catch (err) {
        lastError = err;
      }
    }

    cb.failures += 1;
    if (cb.failures >= 3) {
      cb.openUntil = Date.now() + 30_000;
    }
    this.#circuitBreakers.set(memberId, cb);

    const member = this.#members.find((m) => m.id === memberId);
    if (member) member.healthy = false;
    return { ok: false, memberId, error: lastError?.message ?? 'probe_failed' };
  }

  startAutoFailover() {
    if (this.#running) return;
    this.#running = true;
    this.#timer = setInterval(() => {
      const leader = this.#members.find((m) => m.id === this.#leaderId);
      if (!leader || leader.healthy === false) {
        this.failover().catch(() => {});
      } else {
        this.renew(this.#leaderId);
      }
    }, this.#healthInterval);
    if (typeof this.#timer === 'object' && this.#timer?.unref) this.#timer.unref();
  }

  stopAutoFailover() {
    this.#running = false;
    if (this.#timer) { clearInterval(this.#timer); this.#timer = null; }
  }

  #sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
}

/**
 * Multi-tab state isolation via BroadcastChannel.
 * Each tab gets a unique windowId; messages are scoped to that tab.
 */
export class TabStateIsolator {
  #channel = null;
  #windowId;
  #handlers = new Map();
  #closed = false;

  constructor(channelName = 'tunlink-tab-sync') {
    this.#windowId = `tw_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    if (typeof BroadcastChannel === 'function') {
      this.#channel = new BroadcastChannel(channelName);
      this.#channel.addEventListener('message', (ev) => this.#dispatch(ev?.data));
    }
  }

  get windowId() { return this.#windowId; }
  get closed() { return this.#closed; }

  on(type, handler) {
    if (!this.#handlers.has(type)) this.#handlers.set(type, new Set());
    this.#handlers.get(type).add(handler);
    return this;
  }

  off(type, handler) {
    this.#handlers.get(type)?.delete(handler);
    return this;
  }

  post(type, payload) {
    if (!this.#channel || this.#closed) return false;
    try {
      this.#channel.postMessage({ type, payload, fromWindowId: this.#windowId });
      return true;
    } catch { return false; }
  }

  close() {
    this.#closed = true;
    this.#handlers.clear();
    try { this.#channel?.close(); } catch {}
    this.#channel = null;
  }

  #dispatch(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.fromWindowId === this.#windowId) return;
    this.#handlers.get(msg.type)?.forEach((fn) => {
      try { fn(msg.payload, msg.fromWindowId); } catch {}
    });
  }
}

export function createSwarmFailover(opts) {
  return new SwarmLeaseFailover(opts);
}

export function createTabIsolator(channelName) {
  return new TabStateIsolator(channelName);
}

export { DEFAULT_LEASE_TTL_MS, DEFAULT_HEALTH_INTERVAL_MS, DEFAULT_MAX_RETRIES, DEFAULT_BACKOFF_BASE_MS };
