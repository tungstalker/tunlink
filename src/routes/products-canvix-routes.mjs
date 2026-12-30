/**
 * Layer 2 modular route for Canvix Studio product health check.
 * Zero external dependencies — uses native fetch + AbortSignal.timeout.
 */

export const CANVIX_HEALTH_PATH = '/api/products/canvix/health';
export const CANVIX_HEALTH_TIMEOUT_MS = 3000;

const UNCONFIGURED_PAYLOAD = Object.freeze({
  configured: false,
  online: false,
  url: '',
  mcpEnabled: false,
  latencyMs: null,
  version: null
});

function normalizeHttpUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return trimmed.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function extractVersion(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload.version ?? payload.appVersion ?? payload.data?.version;
  if (raw == null) return null;
  const str = String(raw).trim();
  return str ? str.slice(0, 64) : null;
}

function isTimeoutError(err) {
  if (!err || typeof err !== 'object') return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    err.code === 'ABORT_ERR'
  );
}

/**
 * Probe Canvix Studio health endpoint safely.
 * Never returns, logs, or forwards CANVIX_MCP_TOKEN.
 */
export async function probeCanvixHealth({
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = CANVIX_HEALTH_TIMEOUT_MS,
  now = () => Date.now()
} = {}) {
  const publicUrl = normalizeHttpUrl(env?.CANVIX_URL);
  if (!publicUrl) {
    return { ...UNCONFIGURED_PAYLOAD };
  }

  const internalBase = normalizeHttpUrl(env?.CANVIX_INTERNAL_URL) || publicUrl;
  const mcpEnabled = Boolean(String(env?.CANVIX_MCP_TOKEN || '').trim());
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : CANVIX_HEALTH_TIMEOUT_MS;

  if (typeof fetchImpl !== 'function') {
    return {
      configured: true,
      online: false,
      url: publicUrl,
      mcpEnabled,
      latencyMs: null,
      version: null
    };
  }

  async function attemptProbe(endpointUrl) {
    const t0 = now();
    try {
      const res = await fetchImpl(endpointUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(effectiveTimeout)
      });
      const latencyMs = Math.max(0, Math.round(now() - t0));
      if (!res || !res.ok) {
        return { ok: false, timedOut: false, status: Number(res?.status || 0) };
      }
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (data && typeof data === 'object' && data.ok === false) {
        return { ok: false, timedOut: false, status: Number(res.status || 200) };
      }
      return {
        ok: true,
        latencyMs,
        version: extractVersion(data)
      };
    } catch (err) {
      return {
        ok: false,
        timedOut: isTimeoutError(err)
      };
    }
  }

  const primary = await attemptProbe(`${internalBase}/api/health?v=2`);
  if (primary.ok) {
    return {
      configured: true,
      online: true,
      url: publicUrl,
      mcpEnabled,
      latencyMs: primary.latencyMs,
      version: primary.version
    };
  }

  if (!primary.timedOut) {
    const fallback = await attemptProbe(`${internalBase}/api/health`);
    if (fallback.ok) {
      return {
        configured: true,
        online: true,
        url: publicUrl,
        mcpEnabled,
        latencyMs: fallback.latencyMs,
        version: fallback.version
      };
    }
  }

  return {
    configured: true,
    online: false,
    url: publicUrl,
    mcpEnabled,
    latencyMs: null,
    version: null
  };
}

export async function handleProductsCanvixRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (req.method !== 'GET' || pathname !== CANVIX_HEALTH_PATH) return false;

  let payload;
  try {
    payload = await probeCanvixHealth({
      env: ctx.env || process.env,
      fetchImpl: ctx.fetchImpl || globalThis.fetch,
      timeoutMs: ctx.timeoutMs
    });
  } catch {
    payload = { ...UNCONFIGURED_PAYLOAD };
  }

  ctx.sendJson(res, 200, payload, { 'Cache-Control': 'no-store' });
  return true;
}
