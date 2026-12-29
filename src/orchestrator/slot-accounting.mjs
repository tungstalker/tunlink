/**
 * Composite concurrency slot accountant keyed by (node_id, engine_type, endpoint).
 * Ensures multi-engine nodes (e.g. Splash + Ollama on the same host) have independent quotas.
 */
function makeAbortError(message = 'Aborted while waiting in engine slot queue') {
  return Object.assign(new Error(message), { name: 'AbortError', code: 'ABORT_ERR' });
}

export function makeEngineSlotKey(nodeId = '', engineType = 'local-ai', endpoint = '') {
  const nid = String(nodeId || '__default__').trim() || '__default__';
  const eng = String(engineType || 'local-ai').trim().toLowerCase() || 'local-ai';
  const ep = String(endpoint || '').trim().toLowerCase().replace(/\/+$/, '');
  return `${nid}::${eng}::${ep}`;
}

export class EngineSlotAccountant {
  constructor() {
    this._buckets = new Map();
  }

  _getBucket({ nodeId, engineType, endpoint, limit = 1 }) {
    const key = makeEngineSlotKey(nodeId, engineType, endpoint);
    const effLimit = Math.max(1, Math.floor(Number(limit) || 1));
    let bucket = this._buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        nodeId: String(nodeId || '__default__').trim() || '__default__',
        engineType: String(engineType || 'local-ai').trim().toLowerCase() || 'local-ai',
        endpoint: String(endpoint || '').trim().toLowerCase().replace(/\/+$/, ''),
        active: 0,
        limit: effLimit,
        queue: []
      };
      this._buckets.set(key, bucket);
    } else {
      bucket.limit = effLimit;
    }
    return bucket;
  }

  getActiveCount({ nodeId, engineType, endpoint } = {}) {
    return this._buckets.get(makeEngineSlotKey(nodeId, engineType, endpoint))?.active || 0;
  }

  getPendingCount({ nodeId, engineType, endpoint } = {}) {
    return this._buckets.get(makeEngineSlotKey(nodeId, engineType, endpoint))?.queue.length || 0;
  }

  getNodeActiveTotal(nodeId = '') {
    const nid = String(nodeId || '').trim();
    if (!nid) return 0;
    let total = 0;
    for (const bucket of this._buckets.values()) {
      if (bucket.nodeId === nid) total += bucket.active;
    }
    return total;
  }

  getSnapshot() {
    const out = [];
    for (const bucket of this._buckets.values()) {
      out.push({
        key: bucket.key,
        node_id: bucket.nodeId,
        engine_type: bucket.engineType,
        endpoint: bucket.endpoint,
        active: bucket.active,
        pending: bucket.queue.length,
        limit: bucket.limit
      });
    }
    return out;
  }

  async run({ nodeId, engineType = 'local-ai', endpoint = '', limit = 1 } = {}, fn, { signal = null } = {}) {
    if (signal?.aborted) throw makeAbortError();
    const bucket = this._getBucket({ nodeId, engineType, endpoint, limit });
    const enqueueAt = Date.now();
    if (bucket.active < bucket.limit) {
      bucket.active += 1;
    } else {
      await new Promise((resolve, reject) => {
        const entry = {
          resolve: () => { cleanup(); resolve(); },
          reject: (e) => { cleanup(); reject(e); }
        };
        const onAbort = () => {
          const idx = bucket.queue.indexOf(entry);
          if (idx >= 0) bucket.queue.splice(idx, 1);
          entry.reject(makeAbortError());
        };
        const cleanup = () => {
          if (signal) signal.removeEventListener('abort', onAbort);
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        bucket.queue.push(entry);
      });
    }
    if (signal?.aborted) {
      bucket.active = Math.max(0, bucket.active - 1);
      this._drain(bucket.key);
      throw makeAbortError();
    }
    const waitedMs = Math.max(0, Date.now() - enqueueAt);
    try {
      return await fn({ waitedMs, slotKey: bucket.key });
    } finally {
      bucket.active = Math.max(0, bucket.active - 1);
      this._drain(bucket.key);
    }
  }

  _drain(key) {
    const bucket = this._buckets.get(key);
    if (!bucket) return;
    while (bucket.active < bucket.limit && bucket.queue.length > 0) {
      bucket.active += 1;
      bucket.queue.shift().resolve();
    }
    if (bucket.active === 0 && bucket.queue.length === 0) {
      this._buckets.delete(key);
    }
  }
}
