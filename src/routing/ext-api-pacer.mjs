/**
 * Anti-Ban Pacer for Free External API Keys (Gemini, OpenRouter, FreeLLMAPI, NVIDIA NIM).
 * Zero local imports — enforces per-provider min spacing, sliding-window RPM cap,
 * LRU account rotation, and exponential backoff cooldown on 429/quota hits.
 */

export const DEFAULT_PROVIDER_LIMITS = Object.freeze({
  gemini: Object.freeze({ minSpacingMs: 5000, maxPerMin: 10 }),
  openrouter: Object.freeze({ minSpacingMs: 6000, maxPerMin: 8 }),
  freellmapi: Object.freeze({ minSpacingMs: 4000, maxPerMin: 12 }),
  nvidia: Object.freeze({ minSpacingMs: 6000, maxPerMin: 8 }),
  default: Object.freeze({ minSpacingMs: 5000, maxPerMin: 8 })
});

export function collectNodeExternalModelsAndEngines(node = {}) {
  const models = new Set();
  const addModels = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const name = typeof item === 'string' ? item.trim() : String(item?.name || item?.model || item?.id || '').trim();
      if (name) models.add(name);
    }
  };
  const engines = {
    ollama: Boolean(node.ollama?.available || node.ollamaAvailable),
    magnitude: Boolean(node.magnitude?.available || node.magnitudeAvailable),
    strata: Boolean(node.strata?.available || node.strataAvailable),
    basalt: Boolean(node.basalt?.available || node.basaltAvailable),
    splash: Boolean(node.splashAvailable),
    omlx: Boolean(node.omlxAvailable),
    lmstudio: Boolean(node.lmstudioAvailable),
    unsloth: Boolean(node.unsloth?.available || node.unslothAvailable),
    gpt4all: Boolean(node.gpt4all?.available || node.gpt4allAvailable)
  };

  addModels(node.ollama?.models);
  addModels(node.magnitude?.models);
  addModels(node.strata?.models);
  addModels(node.basalt?.models);
  addModels(node.unsloth?.models);
  addModels(node.gpt4all?.models);
  addModels(node.splashModels);
  addModels(node.omlxModels);
  addModels(node.lmstudioModels);

  for (const det of Array.isArray(node.detected_engines) ? node.detected_engines : []) {
    if (!det || typeof det !== 'object') continue;
    const type = String(det.type || '').trim().toLowerCase();
    if (det.running && Object.prototype.hasOwnProperty.call(engines, type)) {
      engines[type] = true;
      addModels(det.active_models);
    }
  }

  const rawVram = Number(node.gpu?.vramGb || node.vramGb || 0);
  const ramGb = Number(node.ram?.totalGb || node.ramGb || 0);
  const vramGb = rawVram > 0 ? rawVram : (node.platform === 'darwin' && ramGb > 0 ? Math.round(ramGb * 0.75) : 0);

  return { models: Array.from(models), engines, vramGb };
}

export class ExternalApiAntiBanPacer {
  constructor({
    limits = DEFAULT_PROVIDER_LIMITS,
    baseCooldownMs = 60_000,
    maxCooldownMs = 15 * 60_000,
    nowFn = () => Date.now()
  } = {}) {
    this._limits = limits || DEFAULT_PROVIDER_LIMITS;
    this._baseCooldownMs = Math.max(1000, Number(baseCooldownMs) || 60_000);
    this._maxCooldownMs = Math.max(this._baseCooldownMs, Number(maxCooldownMs) || 15 * 60_000);
    this._nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this._totalDispatched = 0;
    this._totalRateLimited = 0;
    this._accounts = new Map();
  }

  _resolveNow({ now } = {}) {
    return typeof now === 'number' && Number.isFinite(now) ? now : this._nowFn();
  }

  _getLimit(provider) {
    const p = String(provider || 'default').trim().toLowerCase();
    return this._limits[p] || this._limits.default || DEFAULT_PROVIDER_LIMITS.default;
  }

  _getEntry(keyId, provider = 'default') {
    const id = String(keyId || '').trim();
    if (!this._accounts.has(id)) {
      this._accounts.set(id, {
        provider: String(provider || 'default').trim().toLowerCase(),
        timestamps: [],
        strikes: 0,
        cooldownUntil: 0,
        lastDispatchedAt: 0
      });
    } else if (provider && provider !== 'default') {
      this._accounts.get(id).provider = String(provider).trim().toLowerCase();
    }
    return this._accounts.get(id);
  }

  canDispatch(keyId, provider = 'default', { now } = {}) {
    const t = this._resolveNow({ now });
    const entry = this._getEntry(keyId, provider);
    const { minSpacingMs, maxPerMin } = this._getLimit(provider || entry.provider);

    entry.timestamps = entry.timestamps.filter((ts) => t - ts < 60_000);
    const rpmUsed = entry.timestamps.length;

    if (entry.cooldownUntil > t) {
      return { ok: false, waitMs: entry.cooldownUntil - t, reason: 'COOLDOWN', rpmUsed, maxPerMin };
    }
    if (rpmUsed >= maxPerMin) {
      const waitMs = Math.max(0, 60_000 - (t - entry.timestamps[0]));
      return { ok: false, waitMs, reason: 'RPM_LIMIT', rpmUsed, maxPerMin };
    }
    if (entry.timestamps.length > 0) {
      const lastTs = entry.timestamps[entry.timestamps.length - 1];
      const elapsed = t - lastTs;
      if (elapsed < minSpacingMs) {
        return { ok: false, waitMs: minSpacingMs - elapsed, reason: 'SPACING', rpmUsed, maxPerMin };
      }
    }
    return { ok: true, waitMs: 0, reason: 'OK', rpmUsed, maxPerMin };
  }

  pickNextHealthyAccount(accounts = [], { now } = {}) {
    const t = this._resolveNow({ now });
    if (!Array.isArray(accounts) || accounts.length === 0) {
      return { account: null, waitMs: 0, reason: 'NO_ACCOUNTS' };
    }
    const candidates = accounts.filter((acc) => acc && acc.enabled !== false && acc.inCooldown !== true);
    if (candidates.length === 0) {
      return { account: null, waitMs: 0, reason: 'ALL_PACED_OR_COOLDOWN' };
    }

    let bestAccount = null;
    let bestLastAt = Infinity;
    let bestWaitMs = Infinity;

    for (const acc of candidates) {
      const keyId = String(acc.id || acc.keyId || acc.email || '').trim();
      if (!keyId) continue;
      const provider = String(acc.provider || 'default').trim().toLowerCase();
      const gate = this.canDispatch(keyId, provider, { now: t });
      if (gate.ok) {
        const entry = this._getEntry(keyId, provider);
        const lastAt = entry.lastDispatchedAt || Number(acc.lastDispatchedAt) || 0;
        if (bestAccount === null || lastAt < bestLastAt) {
          bestAccount = acc;
          bestLastAt = lastAt;
          bestWaitMs = 0;
        }
      } else if (gate.waitMs < bestWaitMs) {
        bestWaitMs = gate.waitMs;
      }
    }

    if (bestAccount) {
      return { account: bestAccount, waitMs: 0, reason: 'OK' };
    }
    return {
      account: null,
      waitMs: Number.isFinite(bestWaitMs) ? bestWaitMs : 0,
      reason: 'ALL_PACED_OR_COOLDOWN'
    };
  }

  recordDispatch(keyId, provider = 'default', { now, cost = 1 } = {}) {
    const t = this._resolveNow({ now });
    const cleanProv = String(provider || 'default').trim().toLowerCase();
    const entry = this._getEntry(keyId, cleanProv);
    const { maxPerMin } = this._getLimit(cleanProv);

    const numericCost = Number.isFinite(Number(cost)) ? Math.max(0, Number(cost)) : 1;
    const lastRefill = Number.isFinite(entry.lastRefill) ? entry.lastRefill : t;
    const elapsed = Math.max(0, t - lastRefill);
    if (elapsed > 0) {
      entry.lastRefill = t;
    }

    for (let i = 0; i < Math.ceil(numericCost); i++) {
      entry.timestamps.push(t);
    }
    entry.timestamps = entry.timestamps.filter((ts) => Number.isFinite(ts) && t - ts < 60_000);
    entry.lastDispatchedAt = t;
    this._totalDispatched += numericCost;

    return {
      keyId: String(keyId || '').trim(),
      provider: cleanProv,
      rpmUsed: entry.timestamps.length,
      maxPerMin,
      lastDispatchedAt: t
    };
  }

  recordRateLimit(keyId, { retryAfterMs = 0, now } = {}) {
    const t = this._resolveNow({ now });
    const entry = this._getEntry(keyId);
    entry.strikes += 1;
    this._totalRateLimited += 1;
    const expMs = Math.min(this._maxCooldownMs, this._baseCooldownMs * Math.pow(2, Math.min(10, entry.strikes - 1)));
    const parsedRetry = Number(retryAfterMs);
    const safeRetry = Number.isFinite(parsedRetry) && parsedRetry > 0 ? Math.min(parsedRetry, this._maxCooldownMs) : 0;
    const backoffMs = Math.max(safeRetry, expMs);
    entry.cooldownUntil = t + backoffMs;
    return { cooldownUntil: entry.cooldownUntil, strikes: entry.strikes, backoffMs };
  }

  recordSuccess(keyId) {
    const entry = this._accounts.get(String(keyId || '').trim());
    if (!entry) return;
    entry.strikes = 0;
    entry.cooldownUntil = 0;
    if (Array.isArray(entry.pendingSlots)) {
      entry.pendingSlots = [];
    }
  }

  recordError(keyId, { status = 500, now } = {}) {
    const t = this._resolveNow({ now });
    const entry = this._getEntry(keyId);
    const st = Number(status) || 500;
    if (st === 429) {
      return this.recordRateLimit(keyId, { now: t });
    }
    if (st >= 500) {
      entry.strikes = Math.min(5, entry.strikes + 1);
      const backoff = Math.min(this._maxCooldownMs, 10_000 * Math.pow(2, Math.max(0, entry.strikes - 1)));
      entry.cooldownUntil = Math.max(entry.cooldownUntil, t + backoff);
      return { cooldownUntil: entry.cooldownUntil, strikes: entry.strikes, backoffMs: backoff };
    }
    return { cooldownUntil: entry.cooldownUntil, strikes: entry.strikes, backoffMs: 0 };
  }

  releasePendingSlot(keyId, { now } = {}) {
    const entry = this._accounts.get(String(keyId || '').trim());
    if (!entry) return;
    if (Array.isArray(entry.timestamps) && entry.timestamps.length > 0) {
      entry.timestamps.pop();
    }
  }

  getTelemetry({ now } = {}) {
    const t = this._resolveNow({ now });
    const accounts = [];
    for (const [keyId, entry] of this._accounts.entries()) {
      entry.timestamps = entry.timestamps.filter((ts) => t - ts < 60_000);
      accounts.push({
        keyId,
        provider: entry.provider,
        rpmUsed: entry.timestamps.length,
        lastDispatchedAt: entry.lastDispatchedAt,
        strikes: entry.strikes,
        cooldownUntil: entry.cooldownUntil
      });
    }
    return {
      totalDispatched: this._totalDispatched,
      totalRateLimited: this._totalRateLimited,
      activeCooldowns: accounts.filter((a) => a.cooldownUntil > t).length,
      accounts
    };
  }

  async fetchWithRetry(keyId, url, options = {}, { maxRetries = 2, fetchFn = globalThis.fetch } = {}) {
    const t = this._resolveNow();
    const gate = this.canDispatch(keyId, 'default', { now: t });
    if (!gate.ok) {
      const err = new Error(`Circuit open or pacer blocked: ${gate.reason}`);
      err.code = gate.reason;
      err.waitMs = gate.waitMs;
      throw err;
    }

    const f = typeof fetchFn === 'function' ? fetchFn : globalThis.fetch;
    let attempts = 0;
    let lastErr = null;

    while (attempts <= maxRetries) {
      attempts++;
      try {
        this.recordDispatch(keyId, 'default', { now: this._resolveNow() });
        const res = await f(url, options);
        if (res && res.status >= 500) {
          this.recordError(keyId, { status: res.status, now: this._resolveNow() });
          if (attempts > maxRetries) return res;
          await new Promise((r) => setTimeout(r, 100 * Math.pow(2, attempts)));
          continue;
        }
        if (res && res.status === 429) {
          this.recordRateLimit(keyId, { now: this._resolveNow() });
          if (attempts > maxRetries) return res;
          await new Promise((r) => setTimeout(r, 200 * Math.pow(2, attempts)));
          continue;
        }
        this.recordSuccess(keyId);
        return res;
      } catch (err) {
        lastErr = err;
        this.recordError(keyId, { status: 500, now: this._resolveNow() });
        if (attempts > maxRetries) throw lastErr;
        await new Promise((r) => setTimeout(r, 100 * Math.pow(2, attempts)));
      }
    }
    throw lastErr || new Error('Max fetch retries exhausted');
  }
}

/**
 * Filters and deduplicates nodes for external API consumption so worker nodes
 * include hub-sibling machines (e.g. macOS Splash via Hub relay) matching the active swarm.
 *
 * @param {Array<object>} nodes
 * @param {object} config
 * @param {string} activeSwarmId
 * @param {Function|null} isNodeInSwarmFn
 * @returns {Array<object>}
 */
export function filterSwarmMachinesForExternalApi(
  nodes = [],
  config = {},
  activeSwarmId = '',
  isNodeInSwarmFn = null
) {
  if (!Array.isArray(nodes)) return [];

  const seen = new Set();
  const result = [];

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n == null) continue;

    const rawId = n.nodeId;
    if (typeof rawId !== 'string' || rawId.trim() === '') continue;

    const trimmedId = rawId.trim();
    if (seen.has(trimmedId)) continue;

    if (Boolean(n.isSelf)) {
      seen.add(trimmedId);
      result.push(n);
      continue;
    }

    if (typeof isNodeInSwarmFn === 'function') {
      let inSwarm = false;
      try {
        inSwarm =
          isNodeInSwarmFn(config, rawId, activeSwarmId) ||
          isNodeInSwarmFn(config, rawId, activeSwarmId, { includeKnownPeers: true });
      } catch {
        inSwarm = false;
      }
      if (inSwarm) {
        seen.add(trimmedId);
        result.push(n);
        continue;
      }
    }

    const isHubSibling = Boolean(
      n.viaHub ||
      n.relayedViaHub ||
      n.hubSibling ||
      n.isHubSibling ||
      n.source === 'hub-sibling' ||
      n.connectionType === 'hub-relay'
    );

    if (isHubSibling) {
      const nodeSwarmId = n.swarmId;
      const hasNodeSwarm = typeof nodeSwarmId === 'string' && nodeSwarmId.trim() !== '';
      const hasActiveSwarm = typeof activeSwarmId === 'string' && activeSwarmId.trim() !== '';

      if (hasNodeSwarm && hasActiveSwarm && String(nodeSwarmId) !== String(activeSwarmId)) {
        continue;
      }

      seen.add(trimmedId);
      result.push(n);
    }
  }

  return result;
}
