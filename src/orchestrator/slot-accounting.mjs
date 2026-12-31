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

    // Serialize acquire/release operations to prevent race conditions
    return this._serializeOperation(bucket, async () => {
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
    });
  }

  async _serializeOperation(bucket, operation) {
    // Use a mutex to ensure serialized access to the bucket
    const mutex = await this._getMutex(bucket.key);
    return mutex.runExclusive(async () => {
      try {
        return await operation();
      } finally {
        // Ensure active count is always non-negative
        bucket.active = Math.max(0, bucket.active);
        this._drain(bucket.key);
      }
    });
  }

  _getMutex(key) {
    if (!this._mutexMap) this._mutexMap = new Map();
    if (!this._mutexMap.has(key)) {
      this._mutexMap.set(key, new AsyncMutex());
    }
    return this._mutexMap.get(key);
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

// Simple mutex implementation for serialized operations
class AsyncMutex {
  constructor() {
    this._queue = [];
    this._locked = false;
  }

  async runExclusive(fn) {
    const release = await this._acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  _acquire() {
    return new Promise((resolve) => {
      this._queue.push(resolve);
      this._checkQueue();
    });
  }

  _release() {
    if (this._queue.length > 0) {
      const next = this._queue.shift();
      next();
    } else {
      this._locked = false;
    }
  }

  _checkQueue() {
    if (!this._locked && this._queue.length > 0) {
      this._locked = true;
      const release = () => this._release();
      this._queue.shift()(release);
    }
  }
}
