// public/node-image-engine-status.js — Layer 3: resilient fetcher for image-engine status
// Handles transient 500 / network errors with exponential backoff

const IMAGE_ENGINE_MAX_RETRIES = 3;
const IMAGE_ENGINE_BASE_DELAY_MS = 800;

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Fetch the image-engine status for a given node with automatic retry on 500 / network errors.
 * @param {string} nodeId  – e.g. 'node-9888bc6c'
 * @param {object} [opts]  – { signal, credentials }
 * @returns {Promise<{ ok: boolean, engine: string|null, status: string, error: string|null, raw: object|null }>}
 */
export async function fetchNodeImageEngineStatus(nodeId, opts = {}) {
  if (!nodeId || typeof nodeId !== 'string') {
    return { ok: false, engine: null, status: 'invalid', error: 'nodeId is required', raw: null };
  }

  const url = `/api/nodes/${encodeURIComponent(nodeId)}/image-engine/status`;
  let lastRes = null;
  let lastData = null;

  for (let attempt = 0; attempt <= IMAGE_ENGINE_MAX_RETRIES; attempt++) {
    try {
      lastRes = await fetch(url, {
        cache: 'no-store',
        credentials: opts.credentials || 'same-origin',
        signal: opts.signal || undefined,
        headers: { 'Content-Type': 'application/json' }
      });

      const text = await lastRes.text();
      try { lastData = text ? JSON.parse(text) : {}; } catch { lastData = {}; }

      // 2xx or 4xx → return immediately (client error, not transient)
      if (lastRes.status < 500) {
        return {
          ok: lastRes.ok,
          engine: lastData.engine || null,
          status: lastData.status || (lastRes.ok ? 'unknown' : 'error'),
          error: lastData.error || null,
          raw: lastData
        };
      }

      // 5xx → retryable
      if (attempt < IMAGE_ENGINE_MAX_RETRIES) {
        await _sleep(IMAGE_ENGINE_BASE_DELAY_MS * Math.pow(2, attempt));
        continue;
      }
    } catch (err) {
      lastData = { error: err?.message || 'Network error' };
      if (attempt < IMAGE_ENGINE_MAX_RETRIES) {
        await _sleep(IMAGE_ENGINE_BASE_DELAY_MS * Math.pow(2, attempt));
        continue;
      }
    }
  }

  // All retries exhausted – return last known state
  return {
    ok: false,
    engine: lastData?.engine || null,
    status: 'unreachable',
    error: lastData?.error || `Image-engine status failed after ${IMAGE_ENGINE_MAX_RETRIES + 1} attempts`,
    raw: lastData
  };
}

/**
 * Poll image-engine status until it reaches a terminal state or timeout.
 * @param {string} nodeId
 * @param {object} [cfg] – { intervalMs, timeoutMs, signal }
 * @returns {Promise<object>} – last status snapshot
 */
export async function pollNodeImageEngineStatus(nodeId, cfg = {}) {
  const interval = cfg.intervalMs ?? 2000;
  const timeout  = cfg.timeoutMs  ?? 30000;
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const snap = await fetchNodeImageEngineStatus(nodeId, { signal: cfg.signal });
    if (snap.ok && snap.status !== 'pending' && snap.status !== 'running') {
      return snap;
    }
    await _sleep(interval);
  }

  return {
    ok: false,
    engine: null,
    status: 'timeout',
    error: `Polling timed out after ${timeout}ms`,
    raw: null
  };
}
