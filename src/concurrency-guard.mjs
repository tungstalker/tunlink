// Concurrency + retry guards shared by the AI pool.
//
// Goals:
// - Never let parallel AI requests grow without bound (429 storms / RAM spikes).
// - Always release a concurrency slot, including on timeout, abort or throw.
// - Retry only failures that are safe to retry (429 / 408 / 5xx / connection reset),
//   honouring Retry-After when the provider sends one.

export const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH']);

export class HttpStatusError extends Error {
  constructor(status, message, { retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = Number(status) || 0;
    this.retryAfterMs = Math.max(0, Number(retryAfterMs) || 0);
    this.retryable = RETRYABLE_HTTP_STATUS.has(this.status);
  }
}

function makeAbortError(message = 'Thao tác đã bị hủy.') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

export function isAbortError(err) {
  return err?.name === 'AbortError' || err?.name === 'TimeoutError' || err?.code === 'ABORT_ERR';
}

export function isRetryableError(err) {
  if (!err || isAbortError(err)) return false;
  if (err.retryable === true) return true;
  if (Number(err.status)) return RETRYABLE_HTTP_STATUS.has(Number(err.status));
  const code = String(err.code || err.cause?.code || '');
  if (RETRYABLE_NETWORK_CODES.has(code)) return true;
  return false;
}

// Retry-After may be delta-seconds ("2") or an HTTP date.
export function parseRetryAfterMs(value, nowMs = Date.now()) {
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Math.min(60000, Number(raw) * 1000);
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, Math.min(60000, at - nowMs));
}

export function sleep(ms, signal = null) {
  const wait = Math.max(0, Number(ms) || 0);
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, wait);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class Semaphore {
  constructor(limit = 4, { name = 'semaphore' } = {}) {
    this.limit = Math.max(1, Math.min(256, Math.floor(Number(limit) || 1)));
    this.name = name;
    this.active = 0;
    this.peak = 0;
    this.completed = 0;
    this._queue = [];
  }

  get pending() {
    return this._queue.length;
  }

  get stats() {
    return {
      name: this.name,
      limit: this.limit,
      active: this.active,
      pending: this._queue.length,
      peak: this.peak,
      completed: this.completed
    };
  }

  _makeRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.active > 0) this.active -= 1;
      this.completed += 1;
      this._drain();
    };
  }

  _drain() {
    while (this.active < this.limit && this._queue.length > 0) {
      const entry = this._queue.shift();
      if (entry.settled) continue;
      entry.settled = true;
      entry.cleanup();
      this.active += 1;
      if (this.active > this.peak) this.peak = this.active;
      entry.resolve(this._makeRelease());
    }
  }

  acquire({ timeoutMs = 0, signal = null } = {}) {
    if (signal?.aborted) return Promise.reject(makeAbortError());
    if (this.active < this.limit) {
      this.active += 1;
      if (this.active > this.peak) this.peak = this.active;
      return Promise.resolve(this._makeRelease());
    }

    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, settled: false, timer: null, onAbort: null, cleanup: null };
      entry.cleanup = () => {
        if (entry.timer) clearTimeout(entry.timer);
        if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
        entry.timer = null;
        entry.onAbort = null;
      };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (entry.settled) return;
          entry.settled = true;
          entry.cleanup();
          const idx = this._queue.indexOf(entry);
          if (idx >= 0) this._queue.splice(idx, 1);
          const err = new Error(`Hết thời gian chờ slot "${this.name}" (${timeoutMs}ms).`);
          err.code = 'SEMAPHORE_TIMEOUT';
          reject(err);
        }, timeoutMs);
      }
      if (signal) {
        entry.onAbort = () => {
          if (entry.settled) return;
          entry.settled = true;
          entry.cleanup();
          const idx = this._queue.indexOf(entry);
          if (idx >= 0) this._queue.splice(idx, 1);
          reject(makeAbortError());
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this._queue.push(entry);
    });
  }

  // Guarantees release even when fn throws or times out.
  async run(fn, options = {}) {
    const release = await this.acquire(options);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export async function withRetry(fn, {
  attempts = 3,
  baseDelayMs = 300,
  maxDelayMs = 5000,
  shouldRetry = isRetryableError,
  onRetry = null,
  signal = null
} = {}) {
  const total = Math.max(1, Math.min(6, Math.floor(Number(attempts) || 1)));
  let lastErr = null;

  for (let attempt = 1; attempt <= total; attempt += 1) {
    if (signal?.aborted) throw makeAbortError();
    try {
      return await fn({ attempt });
    } catch (err) {
      lastErr = err;
      if (attempt >= total || !shouldRetry(err, attempt)) throw err;
      const expo = Math.max(1, Number(baseDelayMs) || 1) * 2 ** (attempt - 1);
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(expo * 0.25)));
      const retryAfter = Math.max(0, Number(err?.retryAfterMs) || 0);
      const delayMs = Math.max(1, Math.min(Number(maxDelayMs) || 5000, Math.max(retryAfter, expo + jitter)));
      if (typeof onRetry === 'function') {
        try {
          onRetry({ attempt, delayMs, error: err });
        } catch {}
      }
      await sleep(delayMs, signal);
    }
  }
  throw lastErr || new Error('Thử lại thất bại.');
}
