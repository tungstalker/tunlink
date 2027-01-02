/**
 * TunLink `engines` policy — single source of truth for ports, fingerprinting,
 * Anti-SSRF host pinning, model ID validation & Authorization redaction.
 * Leaf domain module: zero imports from runtime/routing/orchestrator/routes.
 */
import net from 'node:net';

export const ENGINE_DEFAULT_PORTS = Object.freeze({
  splash: 8000,
  omlx: 8001,
  ollama: 11434,
  lmstudio: 1234
});

export const ENGINE_DEFAULT_CONCURRENCY = Object.freeze({
  splash: 4,
  omlx: 4,
  ollama: 1,
  lmstudio: 2
});

export const ALLOWED_ENGINES = new Set(['splash', 'omlx', 'ollama', 'lmstudio']);
export const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/;

const PORT_ENV_KEYS = Object.freeze({
  splash: ['TUNLINK_SPLASH_PORT', 'SPLASH_PORT'],
  omlx: ['TUNLINK_OMLX_PORT', 'OMLX_PORT'],
  ollama: ['TUNLINK_OLLAMA_PORT', 'OLLAMA_PORT'],
  lmstudio: ['TUNLINK_LMSTUDIO_PORT', 'LMSTUDIO_PORT']
});

const CONCURRENCY_ENV_KEYS = Object.freeze({
  splash: 'TUNLINK_SPLASH_MAX_CONCURRENCY',
  omlx: 'TUNLINK_OMLX_MAX_CONCURRENCY',
  ollama: 'TUNLINK_OLLAMA_MAX_CONCURRENCY',
  lmstudio: 'TUNLINK_LMSTUDIO_MAX_CONCURRENCY'
});

const MAGIC_DNS_RE = /^[a-z0-9][a-z0-9.-]*\.ts\.net$/i;
const SENSITIVE_KEY_RE = /^(api[-_]?key|authorization|bearer|token|secret|password|x-api-key)$/i;

export function sanitizeModelId(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('-') || s.includes('..') || /\s/.test(s) || !SAFE_MODEL_ID_RE.test(s)) return '';
  return s;
}

export function resolveEnginePort(type, env = process.env, overridePort = 0) {
  const explicit = Number(overridePort);
  if (Number.isInteger(explicit) && explicit >= 1024 && explicit <= 65535) return explicit;
  const key = String(type || '').trim().toLowerCase();
  const keys = PORT_ENV_KEYS[key] || [];
  for (const envKey of keys) {
    const val = Number(env?.[envKey]);
    if (Number.isInteger(val) && val >= 1024 && val <= 65535) return val;
  }
  return ENGINE_DEFAULT_PORTS[key] ?? 8000;
}

export function resolveEngineConcurrency(type, env = process.env, override = 0) {
  const explicit = Number(override);
  if (Number.isInteger(explicit) && explicit >= 1 && explicit <= 64) return explicit;
  const key = String(type || '').trim().toLowerCase();
  const fallback = ENGINE_DEFAULT_CONCURRENCY[key] ?? 1;
  const envKey = CONCURRENCY_ENV_KEYS[key];
  if (!envKey) return fallback;
  const val = Number(env?.[envKey]);
  if (Number.isInteger(val) && val >= 1 && val <= 64) return val;
  return fallback;
}

function readHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === target) return String(v ?? '');
  }
  return '';
}

export function fingerprintEngineEndpoint({
  expectedType = '',
  healthStatus = 0,
  healthJson = null,
  modelsStatus = 0,
  modelsHeaders = null,
  modelsJson = null,
  ollamaTagsStatus = 0,
  ollamaTagsJson = null
} = {}) {
  const expected = String(expectedType || '').trim().toLowerCase();
  const serverSig = `${readHeader(modelsHeaders, 'server')} ${readHeader(modelsHeaders, 'x-powered-by')} ${readHeader(modelsHeaders, 'x-engine')}`.toLowerCase();
  const healthSig = String(healthJson?.engine || healthJson?.service || healthJson?.server || '').toLowerCase();
  const dataArr = Array.isArray(modelsJson?.data) ? modelsJson.data : null;
  const ownersSig = dataArr ? dataArr.map((m) => String(m?.owned_by || '').toLowerCase()).join(' ') : '';
  const hasHealthOk = Number(healthStatus) === 200 && String(healthJson?.status || '').toLowerCase() === 'ok';
  const hasOpenAiModels = Number(modelsStatus) === 200 && Array.isArray(dataArr);
  const hasOllamaTags = Number(ollamaTagsStatus) === 200 && Array.isArray(ollamaTagsJson?.models);

  let detectedType = 'unknown';
  let confidence = 'none';

  if (hasOllamaTags || /ollama/.test(serverSig) || /ollama/.test(healthSig)) {
    detectedType = 'ollama';
    confidence = 'high';
  } else if (/splash/.test(serverSig) || /splash/.test(healthSig) || /splash|incoai/.test(ownersSig)) {
    detectedType = 'splash';
    confidence = 'high';
  } else if (/omlx/.test(serverSig) || /omlx/.test(healthSig) || /omlx/.test(ownersSig)) {
    detectedType = 'omlx';
    confidence = 'high';
  } else if (/lm[\s-]?studio/.test(serverSig) || /lm[\s-]?studio/.test(healthSig) || /lm[\s-]?studio/.test(ownersSig)) {
    detectedType = 'lmstudio';
    confidence = 'high';
  } else if (hasHealthOk) {
    detectedType = 'splash';
    confidence = 'medium';
  } else if (hasOpenAiModels) {
    if (expected === 'omlx' || expected === 'lmstudio' || expected === 'splash') {
      detectedType = expected;
      confidence = 'low';
    } else {
      detectedType = 'omlx';
      confidence = 'low';
    }
  }

  const matched = Boolean(expected && detectedType === expected);
  const port_squatted_by = (expected && detectedType !== 'unknown' && detectedType !== expected)
    ? detectedType
    : null;

  return { detectedType, confidence, matched, port_squatted_by };
}

function normalizeHost(raw) {
  return String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
}

export function isTailscaleIp(ip) {
  const clean = normalizeHost(ip);
  const parts = clean.split('.');
  if (parts.length !== 4 || net.isIP(clean) !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return a === 100 && b >= 64 && b <= 127;
}

export function isPrivateLanIp(ip) {
  const clean = normalizeHost(ip);
  if (net.isIP(clean) !== 4) return false;
  const [a, b] = clean.split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function isTailscaleMagicDns(host) {
  return MAGIC_DNS_RE.test(normalizeHost(host));
}

export function isBlockedSsrfHost(host) {
  const clean = normalizeHost(host);
  if (!clean || /[\s\x00-\x1f\x7f@]/.test(clean)) return true;
  if (clean === 'localhost' || clean.endsWith('.localhost')) return true;
  if (clean === 'metadata.google.internal' || clean === 'metadata.internal') return true;
  if (clean === '0.0.0.0' || clean === '::' || clean === '::1') return true;
  if (clean.startsWith('127.') || clean.startsWith('169.254.') || clean.startsWith('fe80:')) return true;
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (mapped.startsWith('127.') || mapped.startsWith('169.254.') || mapped === '0.0.0.0') return true;
  }
  return false;
}

export function validateAndPinRemoteEndpoint({
  baseUrl = '',
  host = '',
  port = 0,
  engine = 'splash',
  allowLan = true
} = {}) {
  const eng = String(engine || 'splash').trim().toLowerCase();
  if (!ALLOWED_ENGINES.has(eng)) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: `Engine "${eng}" không hợp lệ.` };
  }
  let raw = String(baseUrl || '').trim();
  if (!raw) {
    const h = String(host || '').trim();
    if (!h) return { ok: false, code: 'INVALID_ENDPOINT', error: 'Thiếu host hoặc base_url.' };
    if (h.includes('://')) {
      raw = h;
    } else {
      const p = resolveEnginePort(eng, process.env, port);
      const formattedHost = net.isIP(h) === 6 ? `[${h}]` : h;
      raw = `http://${formattedHost}:${p}`;
    }
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'URL chứa ký tự điều khiển không hợp lệ.' };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'base_url không đúng định dạng URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'SSRF_BLOCKED', error: 'Chỉ chấp nhận giao thức http: hoặc https:.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: 'SSRF_BLOCKED', error: 'Không cho phép nhúng thông tin đăng nhập trong URL.' };
  }

  const pinnedHost = normalizeHost(parsed.hostname);
  if (isBlockedSsrfHost(pinnedHost)) {
    return { ok: false, code: 'SSRF_BLOCKED', error: `Host "${pinnedHost}" bị chặn bởi chính sách chống SSRF.` };
  }

  const allowed = isTailscaleIp(pinnedHost) || isTailscaleMagicDns(pinnedHost) || (allowLan && isPrivateLanIp(pinnedHost));
  if (!allowed) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      error: `Chỉ cho phép địa chỉ Tailscale (100.64.0.0/10, *.ts.net)${allowLan ? ' hoặc LAN nội bộ RFC1918' : ''}.`
    };
  }

  const resolvedPort = parsed.port ? Number(parsed.port) : resolveEnginePort(eng, process.env, port);
  if (!Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Port endpoint không hợp lệ.' };
  }

  const origin = `${parsed.protocol}//${net.isIP(pinnedHost) === 6 ? `[${pinnedHost}]` : pinnedHost}:${resolvedPort}`;
  const base_url = eng === 'ollama' ? origin : `${origin}/v1`;
  return { ok: true, pinned_host: pinnedHost, protocol: parsed.protocol, port: resolvedPort, origin, base_url };
}

export function enforcePinnedHostForHeartbeat(pinnedHost, incomingBaseUrl) {
  const pin = normalizeHost(pinnedHost);
  if (!pin || !incomingBaseUrl) return { allowed: true };
  let parsed;
  try {
    parsed = new URL(String(incomingBaseUrl).trim());
  } catch {
    return { allowed: false, code: 'PINNED_HOST_MISMATCH', pinned_host: pin };
  }
  const incomingHost = normalizeHost(parsed.hostname);
  if (incomingHost !== pin) {
    return { allowed: false, code: 'PINNED_HOST_MISMATCH', pinned_host: pin, incoming_host: incomingHost };
  }
  return { allowed: true };
}

export function formatApiKeyState(keyOrBool) {
  if (typeof keyOrBool === 'boolean') return keyOrBool ? 'SET' : 'UNSET';
  return String(keyOrBool || '').trim().length > 0 ? 'SET' : 'UNSET';
}

export function redactAuthHeaders(input, extraSecrets = []) {
  const secrets = (Array.isArray(extraSecrets) ? extraSecrets : [extraSecrets])
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 4);

  if (typeof input === 'string') {
    let out = input.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"',;]+/gi, '$1[REDACTED]');
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1[REDACTED]');
    out = out.replace(/(["']?(?:api[-_]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]');
    for (const sec of secrets) out = out.replaceAll(sec, '[REDACTED]');
    return out;
  }

  if (input && typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else if (typeof v === 'string') {
        out[k] = redactAuthHeaders(v, secrets);
      } else if (v !== null && typeof v === 'object') {
        out[k] = redactAuthHeaders(v, secrets);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  return input;
}

export function sanitizeEnginePublicView(eng = {}, { hasKey } = {}) {
  const src = eng && typeof eng === 'object' ? eng : {};
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = Array.isArray(v) ? [...v] : v;
  }
  const keySet = hasKey !== undefined
    ? formatApiKeyState(hasKey)
    : (src.api_key_state === 'SET' ? 'SET' : 'UNSET');
  out.api_key_state = keySet;
  out.port_squatted_by = src.port_squatted_by || null;
  if (out.last_error) out.last_error = redactAuthHeaders(String(out.last_error));
  return out;
}
