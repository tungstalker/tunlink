// src/runtime/resilient-fetch.mjs — Circuit-breaker + retry wrapper for upstream fetch

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_DELAY_MS = 800;
const DEFAULT_TIMEOUT_MS = 30_000;
const CB_FAILURE_THRESHOLD = 3;
const CB_RESET_TIMEOUT_MS = 15_000;

/** @type {{ failures: number, lastFail: number, state: 'closed'|'open'|'half-open' }} */
const cb = { failures: 0, lastFail: 0, state: 'closed' };

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isRetryable(status) {
  return status >= 500;
}

/**
 * Check circuit-breaker state. Throws if circuit is open.
 */
function checkCircuit() {
  if (cb.state === 'open') {
    const elapsed = Date.now() - cb.lastFail;
    if (elapsed >= CB_RESET_TIMEOUT_MS) {
      cb.state = 'half-open';
      cb.failures = 0;
    } else {
      const retryAfter = Math.ceil(CB_RESET_TIMEOUT_MS / 1000);
      throw Object.assign(new Error('Service Unavailable (circuit open)'), {
        statusCode: 503,
        retryAfter
      });
    }
  }
}

/**
 * Record a success or failure on the circuit breaker.
 */
function recordResult(ok) {
  if (ok) {
    cb.failures = 0;
    cb.state = 'closed';
  } else {
    cb.failures++;
    if (cb.failures >= CB_FAILURE_THRESHOLD) {
      cb.state = 'open';
      cb.lastFail = Date.now();
    }
  }
}

/**
 * Resilient fetch wrapper with circuit breaker, exponential backoff retry, and timeout.
 *
 * @param {string} url
 * @param {object} [opts]  – standard fetch options
 * @param {object} [cfg]   – { maxRetries, baseDelayMs, timeoutMs }
 * @returns {Promise<Response>}
 */
export async function resilientFetch(url, opts = {}, cfg = {}) {
  const maxRetries = cfg.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = cfg.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    checkCircuit();

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const res = await fetch(url, { ...opts, signal: controller.signal });
      clearTimeout(timer);

      if (isRetryable(res.status) && attempt < maxRetries) {
        recordResult(false);
        await sleep(baseDelayMs * Math.pow(2, attempt));
        continue;
      }

      recordResult(res.status < 500);
      return res;
    } catch (err) {
      clearTimeout(err.signal ?? undefined);
      lastError = err;

      if (attempt < maxRetries) {
        recordResult(false);
        await sleep(baseDelayMs * Math.pow(2, attempt));
        continue;
      }
    }
  }

  // All retries exhausted
  const retryAfter = Math.ceil(baseDelayMs * Math.pow(2, maxRetries) / 1000);
  throw Object.assign(
    new Error(lastError?.message || 'Upstream fetch failed after retries'),
    { statusCode: 503, retryAfter }
  );
}

/**
 * Get current circuit-breaker state (for diagnostics / health checks).
 * @returns {{ state: string, failures: number }}
 */
export function getCircuitState() {
  return { state: cb.state, failures: cb.failures };
}

/**
 * Reset circuit breaker to closed (for testing / admin).
 */
export function resetCircuit() {
  cb.state = 'closed';
  cb.failures = 0;
  cb.lastFail = 0;
}

export default { resilientFetch, getCircuitState, resetCircuit };
