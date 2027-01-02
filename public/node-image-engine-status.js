// public/node-image-engine-status.js — Layer 3: resilient fetcher for image-engine status
// Handles transient 500 / network errors with exponential backoff

const IMAGE_ENGINE_MAX_RETRIES = 3;
const IMAGE_ENGINE_BASE_DELAY_MS = 800;
const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_OPEN_DURATION = 30000;
const _circuitBreakers = new Map();

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function _isCircuitOpen(nodeId) {
  const entry = _circuitBreakers.get(nodeId);
  if (!entry) return false;
  if (entry.failures >= CIRCUIT_BREAKER_THRESHOLD) {
    if (Date.now() - entry.lastFailureTime < CIRCUIT_OPEN_DURATION) return true;
    _circuitBreakers.delete(nodeId);
  }
  return false;
}

function _recordCircuitFailure(nodeId) {
  const entry = _circuitBreakers.get(nodeId) || { failures: 0, lastFailureTime: 0 };
  entry.failures += 1;
  entry.lastFailureTime = Date.now();
  _circuitBreakers.set(nodeId, entry);
}

/**
 * Fetch the image-engine status for a given node with automatic retry on 500 / network errors.
 * @param {string} nodeId  – e.g. 'node-9888bc6c'
 * @param {object} [opts]  – { signal, credentials }
 * @returns {Promise<{ ok: boolean, engine: string|null, status: string, error: string|null, raw: object|null }>}
 */
function resolveContainer(elOrSelector) {
  if (!elOrSelector) return null;
  if (typeof elOrSelector === 'string') {
    try { return document.querySelector(elOrSelector); } catch { return null; }
  }
  return elOrSelector instanceof Element ? elOrSelector : null;
}

export function renderStatusText(container, statusObj) {
  const el = resolveContainer(container);
  if (!el) return;
  const status = statusObj?.status || 'unknown';
  const error = statusObj?.error;
  const engine = statusObj?.engine || 'standard';
  
  let label = 'Không xác định';
  let badgeClass = 'tl-status-unknown';
  
  if (status === 'loading' || status === 'pending' || status === 'running') {
    label = 'Đang tải / Khởi động...';
    badgeClass = 'tl-status-loading';
  } else if (status === 'error' || status === 'unreachable' || status === 'timeout' || error) {
    label = `Lỗi: ${error || status}`;
    badgeClass = 'tl-status-error';
  } else if (status === 'ok' || status === 'ready' || status === 'online') {
    label = `Sẵn sàng (${engine})`;
    badgeClass = 'tl-status-ok';
  } else {
    label = `Trạng thái: ${status}`;
    badgeClass = 'tl-status-info';
  }

  el.className = `tl-engine-status-panel ${badgeClass}`;
  el.innerHTML = `<span class="tl-status-badge"></span><span class="tl-status-label">${esc(label)}</span>`;
}

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function fetchNodeImageEngineStatus(nodeId, opts = {}) {
  if (!nodeId || typeof nodeId !== 'string') {
    return { ok: false, engine: null, status: 'invalid', error: 'nodeId is required', raw: null };
  }

  const url = `/api/nodes/${encodeURIComponent(nodeId)}/image-engine/status`;
  let lastRes = null;
  let lastData = null;

  if (_isCircuitOpen(nodeId)) {
    return { ok: false, engine: null, status: 'unreachable', error: 'Circuit breaker open', raw: null };
  }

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
        _circuitBreakers.delete(nodeId);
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

  _recordCircuitFailure(nodeId);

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
