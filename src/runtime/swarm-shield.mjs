/**
 * TunLink Swarm Shield — fail-closed runtime self-protection guards.
 * Zero npm dependencies; bounded in-memory audit ring buffer (no disk bloat).
 */
import path from 'node:path';

export const DEFAULT_AUDIT_MAX_ENTRIES = 200;
export const DEFAULT_LOOP_WINDOW_MS = 3600000;
export const DEFAULT_MAX_RUNS_PER_HOUR = 12;

const MAX_AUDIT_CAPACITY = 2000;
const MAX_TRACKED_TASKS = 500;
const BLOCKED_EXACT_SEGMENTS = new Set(['.tunlink', '.ssh', '.gnupg', '.aws']);
const BLOCKED_SEGMENT_PATTERNS = Object.freeze([
  /^\.env(?:$|[._-])/i,
  /\.pem$/i,
  /\.key$/i,
  /^credentials(?:$|[._-])/i,
  /^id_rsa(?:$|[._-])/i,
  /^id_(?:ed25519|ecdsa|dsa)(?:$|[._-])/i
]);

const SECRET_PATTERNS = Object.freeze([
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED]'],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]'],
  [/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[REDACTED]']
]);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '*']);

let auditMaxEntries = DEFAULT_AUDIT_MAX_ENTRIES;
let auditOnEvent = null;
const auditBuffer = [];
const loopState = new Map();

function redactRaw(input) {
  let out = input == null ? '' : String(input);
  let count = 0;
  for (const [regex, replacement] of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    out = out.replace(regex, (...args) => {
      count += 1;
      return replacement === '$1[REDACTED]' ? `${args[1]}[REDACTED]` : replacement;
    });
  }
  return { text: out, count };
}

function safeDecode(raw) {
  let cur = raw;
  for (let i = 0; i < 3; i += 1) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch { break; }
  }
  return cur;
}

function parseIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  return octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ? null : octets;
}

const isTailscaleIpv4 = (host) => {
  const o = parseIpv4(host);
  return Boolean(o && o[0] === 100 && o[1] >= 64 && o[1] <= 127);
};

const isPrivateRfc1918Ipv4 = (host) => {
  const o = parseIpv4(host);
  return Boolean(o && (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168)));
};

function normalizeHost(rawHost) {
  if (typeof rawHost !== 'string') return '';
  let h = rawHost.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  return h.startsWith('::ffff:') ? h.slice(7) : h;
}

function splitHostPort(endpoint = '') {
  const raw = String(endpoint || '').trim();
  if (!raw) return { host: '', port: null };
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end === -1) return { host: raw, port: null };
    const p = raw.slice(end + 1).replace(/^:/, '');
    return { host: raw.slice(1, end), port: /^\d+$/.test(p) ? Number(p) : null };
  }
  const idx = raw.lastIndexOf(':');
  if (idx === -1) return { host: raw, port: null };
  const p = raw.slice(idx + 1);
  return { host: raw.slice(0, idx), port: /^\d+$/.test(p) ? Number(p) : null };
}

export function configureShieldAudit({ maxEntries, onEvent } = {}) {
  if (maxEntries !== undefined && Number.isFinite(Number(maxEntries))) {
    auditMaxEntries = Math.max(1, Math.min(MAX_AUDIT_CAPACITY, Math.floor(Number(maxEntries))));
    while (auditBuffer.length > auditMaxEntries) auditBuffer.shift();
  }
  if (onEvent !== undefined) auditOnEvent = typeof onEvent === 'function' ? onEvent : null;
  return { maxEntries: auditMaxEntries, hasCallback: Boolean(auditOnEvent) };
}

export function recordShieldEvent({ type = 'shield', code = 'EVENT', action = 'blocked', target = '', reason = '', meta = null } = {}) {
  const entry = {
    ts: new Date().toISOString(),
    type: String(type),
    code: String(code),
    action: String(action),
    target: redactRaw(target).text.slice(0, 200),
    reason: redactRaw(reason).text.slice(0, 240),
    meta: meta && typeof meta === 'object' ? { ...meta } : null
  };
  while (auditBuffer.length >= auditMaxEntries) auditBuffer.shift();
  auditBuffer.push(entry);
  if (auditOnEvent) {
    try { auditOnEvent(entry); } catch { /* never break fail-closed guard */ }
  }
  return entry;
}

export function getShieldAuditLog({ limit, type } = {}) {
  let list = type ? auditBuffer.filter((e) => e.type === type) : auditBuffer;
  const lim = Number(limit);
  if (Number.isInteger(lim) && lim > 0 && lim < list.length) list = list.slice(list.length - lim);
  return list.map((e) => ({ ...e, meta: e.meta ? { ...e.meta } : null }));
}

export function clearShieldAuditLog() {
  auditBuffer.length = 0;
}

function isSensitiveSegment(seg) {
  const lower = String(seg || '').trim().toLowerCase();
  if (!lower) return false;
  return BLOCKED_EXACT_SEGMENTS.has(lower) || BLOCKED_SEGMENT_PATTERNS.some((re) => re.test(lower));
}

export function checkPathAllowed(targetPath, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const doAudit = opts.audit !== false;
  const fail = (code, reason, normalizedPath = '') => {
    if (doAudit) recordShieldEvent({ type: 'path_fence', code, action: 'blocked', target: normalizedPath || String(targetPath ?? ''), reason });
    return { allowed: false, code, reason, normalizedPath };
  };

  if (typeof targetPath !== 'string' || !targetPath.trim()) return fail('PATH_INVALID', 'Path must be a non-empty string');
  if (targetPath.includes('\0')) return fail('PATH_INVALID', 'Path contains null byte');

  const decoded = safeDecode(targetPath).replace(/\\/g, '/');
  if (decoded.includes('\0')) return fail('PATH_INVALID', 'Decoded path contains null byte');

  const normalizedPath = path.posix.normalize(decoded);
  for (const seg of [...decoded.split('/'), ...normalizedPath.split('/')]) {
    if (isSensitiveSegment(seg)) {
      return fail('PATH_BLOCKED', `Access to sensitive path segment "${seg}" is blocked`, normalizedPath);
    }
  }

  const allowedRoots = Array.isArray(opts.allowedRoots) ? opts.allowedRoots : [];
  if (allowedRoots.length > 0) {
    const resolvedTarget = path.resolve(decoded);
    const inside = allowedRoots.some((root) => {
      if (typeof root !== 'string' || !root.trim()) return false;
      const rr = path.resolve(root);
      return resolvedTarget === rr || resolvedTarget.startsWith(`${rr}${path.sep}`);
    });
    if (!inside) return fail('PATH_OUTSIDE_ROOT', `Path "${normalizedPath}" is outside allowed roots`, normalizedPath);
  }
  return { allowed: true, code: 'OK', reason: '', normalizedPath };
}

export function redactSecrets(text, options = {}) {
  const { text: redacted, count } = redactRaw(text);
  if (count > 0 && options?.audit !== false) {
    recordShieldEvent({ type: 'secret_redaction', code: 'SECRET_REDACTED', action: 'redacted', target: 'payload', reason: `Redacted ${count} secret pattern(s)` });
  }
  return redacted;
}

export function validateServiceBind(host, port, serviceName = 'service', options = {}) {
  const doAudit = options?.audit !== false;
  const svc = String(serviceName || 'service').trim() || 'service';
  const cleanHost = normalizeHost(host);
  const parsedPort = port === undefined || port === null || port === '' ? null : Number(port);
  const fail = (code, severity, reason) => {
    if (doAudit) recordShieldEvent({ type: 'service_bind', code, action: 'warn', target: `${svc}@${cleanHost}:${parsedPort ?? ''}`, reason });
    return { allowed: false, code, severity, host: cleanHost, port: parsedPort, serviceName: svc, reason };
  };

  if (!cleanHost) return fail('INVALID_BIND_HOST', 'error', `Service "${svc}" has empty or invalid bind host`);
  if (parsedPort !== null && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
    return fail('INVALID_PORT', 'error', `Service "${svc}" has invalid port "${port}"`);
  }
  if (LOOPBACK_HOSTS.has(cleanHost) || isTailscaleIpv4(cleanHost)) {
    return { allowed: true, code: 'OK', severity: 'info', host: cleanHost, port: parsedPort, serviceName: svc, reason: '' };
  }
  if (WILDCARD_HOSTS.has(cleanHost)) {
    return fail('UNSAFE_PUBLIC_BIND', 'warn', `Service "${svc}" binds wildcard address ${cleanHost}${parsedPort ? `:${parsedPort}` : ''}`);
  }
  if (options?.hasAuth === true && isPrivateRfc1918Ipv4(cleanHost)) {
    return { allowed: true, code: 'OK', severity: 'info', host: cleanHost, port: parsedPort, serviceName: svc, reason: '' };
  }
  return fail('UNSAFE_PUBLIC_BIND', 'warn', `Service "${svc}" binds non-loopback/non-Tailscale address ${cleanHost}${parsedPort ? `:${parsedPort}` : ''}`);
}

export function checkLoopBreaker(taskId, maxRunsPerHour = DEFAULT_MAX_RUNS_PER_HOUR, options = {}) {
  const doAudit = options?.audit !== false;
  const nowMs = Number.isFinite(Number(options?.nowMs)) ? Number(options.nowMs) : Date.now();
  const windowMs = Number.isFinite(Number(options?.windowMs)) && Number(options.windowMs) > 0 ? Number(options.windowMs) : DEFAULT_LOOP_WINDOW_MS;
  const id = typeof taskId === 'string' ? taskId.trim() : '';
  const max = Number(maxRunsPerHour);

  if (!id || !Number.isFinite(max) || max < 1) {
    const reason = !id ? 'taskId must be a non-empty string' : 'maxRunsPerHour must be a number >= 1';
    if (doAudit) recordShieldEvent({ type: 'loop_breaker', code: 'INVALID_LOOP_BREAKER_INPUT', action: 'blocked', target: id || 'unknown', reason });
    return { allowed: false, quarantined: true, code: 'INVALID_LOOP_BREAKER_INPUT', taskId: id, count: 0, maxRunsPerHour: Number.isFinite(max) ? max : 0, quarantinedAt: nowMs, reason };
  }

  let entry = loopState.get(id);
  if (!entry) {
    if (loopState.size >= MAX_TRACKED_TASKS) {
      for (const [k, v] of loopState) {
        if (!v.quarantined) { loopState.delete(k); break; }
      }
      if (loopState.size >= MAX_TRACKED_TASKS) loopState.delete(loopState.keys().next().value);
    }
    entry = { runs: [], quarantined: false, quarantinedAt: null };
    loopState.set(id, entry);
  }

  if (entry.quarantined) {
    const reason = `Task "${id}" is quarantined due to prior loop breach`;
    if (doAudit) recordShieldEvent({ type: 'loop_breaker', code: 'TASK_QUARANTINED', action: 'blocked', target: id, reason });
    return { allowed: false, quarantined: true, code: 'TASK_QUARANTINED', taskId: id, count: entry.runs.length, maxRunsPerHour: max, quarantinedAt: entry.quarantinedAt, reason };
  }

  entry.runs = entry.runs.filter((ts) => nowMs - ts < windowMs);
  if (entry.runs.length >= max) {
    entry.runs.push(nowMs);
    entry.quarantined = true;
    entry.quarantinedAt = nowMs;
    const reason = `Task "${id}" exceeded ${max} runs per window (count=${entry.runs.length}); quarantined`;
    if (doAudit) recordShieldEvent({ type: 'loop_breaker', code: 'LOOP_BREAKER_TRIPPED', action: 'quarantined', target: id, reason });
    return { allowed: false, quarantined: true, code: 'LOOP_BREAKER_TRIPPED', taskId: id, count: entry.runs.length, maxRunsPerHour: max, quarantinedAt: entry.quarantinedAt, reason };
  }

  entry.runs.push(nowMs);
  return { allowed: true, quarantined: false, code: 'OK', taskId: id, count: entry.runs.length, maxRunsPerHour: max, quarantinedAt: null, reason: '' };
}

export function isTaskQuarantined(taskId) {
  const id = typeof taskId === 'string' ? taskId.trim() : '';
  return Boolean(id && loopState.get(id)?.quarantined);
}

export function resetLoopBreaker(taskId) {
  if (taskId === undefined || taskId === null || taskId === '') loopState.clear();
  else loopState.delete(String(taskId).trim());
}

export function getLoopBreakerSnapshot() {
  const out = {};
  for (const [id, v] of loopState) out[id] = { count: v.runs.length, quarantined: v.quarantined, quarantinedAt: v.quarantinedAt };
  return out;
}

export function parseListeningServices(stdout = '', { platform = 'linux' } = {}) {
  const services = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (platform === 'darwin') {
      const m = /^(\S+)\s+\d+\s+.*\bTCP\s+(\S+)\s+\(LISTEN\)/i.exec(line);
      if (!m) continue;
      const { host, port } = splitHostPort(m[2]);
      if (host && port !== null) services.push({ host, port, serviceName: m[1] });
    } else if (platform === 'win32') {
      const m = /^TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
      if (!m) continue;
      const { host, port } = splitHostPort(m[1]);
      if (host && port !== null) services.push({ host, port, serviceName: `pid:${m[2]}` });
    } else {
      const parts = line.split(/\s+/);
      if (parts.length < 4 || parts[0].toUpperCase() !== 'LISTEN') continue;
      const { host, port } = splitHostPort(parts[3]);
      if (!host || port === null) continue;
      services.push({ host, port, serviceName: /users:\(\("([^"]+)"/.exec(line)?.[1] || 'unknown' });
    }
  }
  return services;
}

export function handleHealthMonitorIncident(incident = {}) {
  const type = String(incident?.type || '').trim();
  const peerId = String(incident?.peerId || '').trim();
  if (type === 'HEALTH_MONITOR_FAIL' && incident?.reason === 'peer_not_found') {
    recordShieldEvent({
      type: 'health_monitor',
      code: 'PEER_NOT_FOUND_GRACEFUL',
      action: 'mitigated',
      target: peerId || 'unknown',
      reason: 'Gracefully handled peer_not_found during health monitor check'
    });
    return { handled: true, status: 'ignored_missing_peer', peerId };
  }
  return { handled: false, status: 'unhandled', peerId };
}

export function auditListeningBinds(services = [], { maxWarnings = 20, audit = true } = {}) {
  const seen = new Set();
  const warnings = [];
  const cap = Number.isInteger(maxWarnings) && maxWarnings > 0 ? maxWarnings : 20;
  for (const svc of Array.isArray(services) ? services : []) {
    if (!svc || typeof svc !== 'object') continue;
    const res = validateServiceBind(svc.host ?? '', svc.port ?? null, svc.serviceName || svc.service || 'service', { hasAuth: Boolean(svc.hasAuth), audit });
    if (res.allowed) continue;
    const key = `${res.host}:${res.port ?? ''}:${res.serviceName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    warnings.push({ code: res.code, severity: res.severity, service: res.serviceName, host: res.host, port: res.port, message: res.reason });
    if (warnings.length >= cap) break;
  }
  return warnings;
}
