/**
 * Layer 2 modular route for Canvix Studio product health check & UI config persistence.
 * Zero external dependencies — uses node:fs, node:path, native fetch + AbortSignal.timeout.
 */
import fs from 'node:fs';
import path from 'node:path';

export const CANVIX_HEALTH_PATH = '/api/products/canvix/health';
export const CANVIX_CONFIG_PATH = '/api/products/canvix/config';
export const CANVIX_HEALTH_TIMEOUT_MS = 3000;

const CONFIG_FILENAME = 'canvix-config.json';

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

function resolveConfigFilePath(dataDir) {
  const dir = String(dataDir || '').trim();
  return dir ? path.join(dir, CONFIG_FILENAME) : '';
}

function readSavedCanvixConfig(dataDir) {
  const filePath = resolveConfigFilePath(dataDir);
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      url: normalizeHttpUrl(parsed.url),
      internalUrl: normalizeHttpUrl(parsed.internalUrl),
      mcpToken: typeof parsed.mcpToken === 'string' ? parsed.mcpToken.trim() : ''
    };
  } catch {
    return null;
  }
}

function writeSavedCanvixConfig(dataDir, nextCfg = {}) {
  const filePath = resolveConfigFilePath(dataDir);
  if (!filePath) return;

  const url = normalizeHttpUrl(nextCfg.url);
  const internalUrl = normalizeHttpUrl(nextCfg.internalUrl);
  const mcpToken = typeof nextCfg.mcpToken === 'string' ? nextCfg.mcpToken.trim() : '';

  if (!url && !internalUrl && !mcpToken) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {}
    return;
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify({ url, internalUrl, mcpToken, updatedAt: new Date().toISOString() }, null, 2);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    fs.writeFileSync(filePath, payload, { encoding: 'utf8', mode: 0o600 });
  }
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {}
}

function resolveEffectiveCanvixConfig({ env = process.env, dataDir = '' } = {}) {
  const saved = readSavedCanvixConfig(dataDir);
  const envPublicUrl = normalizeHttpUrl(env?.CANVIX_URL);
  const envInternalUrl = normalizeHttpUrl(env?.CANVIX_INTERNAL_URL);
  const envToken = String(env?.CANVIX_MCP_TOKEN || '').trim();

  const publicUrl = saved?.url || envPublicUrl;
  const rawInternalUrl = saved?.internalUrl || envInternalUrl || '';
  const internalUrl = rawInternalUrl || publicUrl;
  const hasSavedToken = Boolean(saved?.mcpToken);
  const mcpEnabled = Boolean(hasSavedToken || envToken);
  const source = saved?.url ? 'ui' : (envPublicUrl ? 'env' : 'none');

  return {
    publicUrl,
    internalUrl,
    rawInternalUrl,
    mcpEnabled,
    source,
    hasSavedToken
  };
}

function toPublicConfigView(cfg) {
  return {
    url: cfg.publicUrl,
    internalUrl: cfg.rawInternalUrl,
    mcpEnabled: cfg.mcpEnabled,
    source: cfg.source
  };
}

/**
 * Probe Canvix Studio health endpoint safely.
 * Never returns, logs, or forwards CANVIX_MCP_TOKEN.
 */
export async function probeCanvixHealth({
  env = process.env,
  dataDir = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = CANVIX_HEALTH_TIMEOUT_MS,
  now = () => Date.now()
} = {}) {
  const cfg = resolveEffectiveCanvixConfig({ env, dataDir });
  if (!cfg.publicUrl) {
    return { ...UNCONFIGURED_PAYLOAD };
  }

  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : CANVIX_HEALTH_TIMEOUT_MS;

  if (typeof fetchImpl !== 'function') {
    return {
      configured: true,
      online: false,
      url: cfg.publicUrl,
      mcpEnabled: cfg.mcpEnabled,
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

  const primary = await attemptProbe(`${cfg.internalUrl}/api/health?v=2`);
  if (primary.ok) {
    return {
      configured: true,
      online: true,
      url: cfg.publicUrl,
      mcpEnabled: cfg.mcpEnabled,
      latencyMs: primary.latencyMs,
      version: primary.version
    };
  }

  if (!primary.timedOut) {
    const fallback = await attemptProbe(`${cfg.internalUrl}/api/health`);
    if (fallback.ok) {
      return {
        configured: true,
        online: true,
        url: cfg.publicUrl,
        mcpEnabled: cfg.mcpEnabled,
        latencyMs: fallback.latencyMs,
        version: fallback.version
      };
    }
  }

  return {
    configured: true,
    online: false,
    url: cfg.publicUrl,
    mcpEnabled: cfg.mcpEnabled,
    latencyMs: null,
    version: null
  };
}

export async function handleProductsCanvixRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  const env = ctx.env || process.env;
  const dataDir = ctx.dataDir || '';

  if (req.method === 'GET' && pathname === CANVIX_HEALTH_PATH) {
    let payload;
    try {
      payload = await probeCanvixHealth({
        env,
        dataDir,
        fetchImpl: ctx.fetchImpl || globalThis.fetch,
        timeoutMs: ctx.timeoutMs
      });
    } catch {
      payload = { ...UNCONFIGURED_PAYLOAD };
    }
    ctx.sendJson(res, 200, payload, { 'Cache-Control': 'no-store' });
    return true;
  }

  if (req.method === 'GET' && pathname === CANVIX_CONFIG_PATH) {
    const cfg = resolveEffectiveCanvixConfig({ env, dataDir });
    ctx.sendJson(res, 200, { ok: true, ...toPublicConfigView(cfg) }, { 'Cache-Control': 'no-store' });
    return true;
  }

  if (req.method === 'POST' && pathname === CANVIX_CONFIG_PATH) {
    let body = {};
    try {
      body = typeof ctx.readJsonBody === 'function' ? await ctx.readJsonBody(req) : {};
    } catch {
      ctx.sendJson(res, 400, { ok: false, error: 'Dữ liệu JSON không hợp lệ.' }, { 'Cache-Control': 'no-store' });
      return true;
    }

    const rawUrl = String(body?.url ?? '').trim();
    const rawInternal = String(body?.internalUrl ?? '').trim();
    const cleanUrl = normalizeHttpUrl(rawUrl);
    const cleanInternal = normalizeHttpUrl(rawInternal);

    if (rawUrl && !cleanUrl) {
      ctx.sendJson(res, 400, { ok: false, error: 'CANVIX_URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://).' }, { 'Cache-Control': 'no-store' });
      return true;
    }
    if (rawInternal && !cleanInternal) {
      ctx.sendJson(res, 400, { ok: false, error: 'CANVIX_INTERNAL_URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://).' }, { 'Cache-Control': 'no-store' });
      return true;
    }

    const prev = readSavedCanvixConfig(dataDir);
    let nextMcpToken = prev?.mcpToken || '';
    if (body?.clearMcpToken === true) {
      nextMcpToken = '';
    } else if (typeof body?.mcpToken === 'string' && body.mcpToken.trim()) {
      nextMcpToken = body.mcpToken.trim();
    }

    try {
      writeSavedCanvixConfig(dataDir, { url: cleanUrl, internalUrl: cleanInternal, mcpToken: nextMcpToken });
    } catch (err) {
      ctx.sendJson(res, 500, { ok: false, error: err?.message || 'Không thể lưu cấu hình Canvix.' }, { 'Cache-Control': 'no-store' });
      return true;
    }

    const cfg = resolveEffectiveCanvixConfig({ env, dataDir });
    const health = await probeCanvixHealth({
      env,
      dataDir,
      fetchImpl: ctx.fetchImpl || globalThis.fetch,
      timeoutMs: ctx.timeoutMs
    });
    ctx.sendJson(res, 200, { ok: true, config: toPublicConfigView(cfg), health }, { 'Cache-Control': 'no-store' });
    return true;
  }

  return false;
}
