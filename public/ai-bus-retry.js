// public/ai-bus-retry.js — Retry wrapper for AI Bus endpoints
// Layer 3: handles transient 500 from nodes that are temporarily down

const AI_BUS_RETRY_MAX = 3;
const AI_BUS_RETRY_BASE_MS = 800;

/**
 * Call an AI Bus endpoint with automatic retry on 500 / network errors.
 * @param {string} path  – e.g. '/api/ai-bus/ask'
 * @param {object} opts  – fetch options (method, headers, body, …)
 * @param {object} [cfg] – { maxRetries, baseDelayMs }
 * @returns {Promise<{res: Response, data: object}>}
 */
export async function callAiBusEndpoint(path, opts = {}, cfg = {}) {
  const maxRetries = cfg.maxRetries ?? AI_BUS_RETRY_MAX;
  const baseDelay  = cfg.baseDelayMs ?? AI_BUS_RETRY_BASE_MS;

  let lastRes = null;
  let lastData = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      lastRes = await fetch(path, {
        cache: 'no-store',
        ...opts,
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
      });

      const text = await lastRes.text();
      try { lastData = text ? JSON.parse(text) : {}; } catch { lastData = {}; }

      // 2xx or 4xx → return immediately (client error, not transient)
      if (lastRes.status < 500) {
        return { res: lastRes, data: lastData };
      }

      // 5xx → retryable
      if (attempt < maxRetries) {
        await sleep(baseDelay * Math.pow(2, attempt));
        continue;
      }
    } catch (err) {
      lastData = { error: err?.message || 'Network error' };
      if (attempt < maxRetries) {
        await sleep(baseDelay * Math.pow(2, attempt));
        continue;
      }
    }
  }

  // All retries exhausted – return last response (or synthesise one)
  if (lastRes) return { res: lastRes, data: lastData };
  throw new Error(lastData?.error || 'AI Bus request failed after retries');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export default callAiBusEndpoint;
