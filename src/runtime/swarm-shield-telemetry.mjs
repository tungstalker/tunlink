/**
 * TunLink Swarm Shield Telemetry & Boundary Guard Helper (Layer 2 `runtime`).
 * Zero cross-domain imports, zero npm dependencies.
 */
import {
  DEFAULT_MAX_RUNS_PER_HOUR,
  getShieldAuditLog,
  getLoopBreakerSnapshot,
  checkPathAllowed,
  redactSecrets,
  checkLoopBreaker
} from './swarm-shield.mjs';

export const SHIELD_ACTIVE_GUARDS = Object.freeze(['bind', 'path', 'secret', 'loop']);

const circuitBreakerState = {
  failures: 0,
  lastFailureTime: 0,
  state: 'CLOSED',
  threshold: 3,
  cooldownMs: 10000,
  healthMonitorFail: false
};

export function getCircuitBreakerStatus() {
  return { ...circuitBreakerState };
}

export function resetCircuitBreaker() {
  circuitBreakerState.failures = 0;
  circuitBreakerState.lastFailureTime = 0;
  circuitBreakerState.state = 'CLOSED';
}

export async function fetchWithRetryAndCircuitBreaker(url, options = {}, fetchFn = globalThis.fetch) {
  const now = Date.now();
  if (circuitBreakerState.state === 'OPEN') {
    if (now - circuitBreakerState.lastFailureTime > circuitBreakerState.cooldownMs) {
      circuitBreakerState.state = 'HALF-OPEN';
    } else {
      circuitBreakerState.healthMonitorFail = true;
      throw new Error('Circuit breaker is OPEN');
    }
  }

  const retries = Number(options.retries ?? 3);
  const backoffMs = Number(options.backoffMs ?? 100);
  const maxBackoffMs = Number(options.maxBackoffMs ?? 5000);

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchFn(url, options);
      if (!res.ok) {
        if (attempt < retries) {
          throw new Error(`HTTP Error: ${res.status}`);
        }
        circuitBreakerState.failures += 1;
        circuitBreakerState.lastFailureTime = Date.now();
        if (circuitBreakerState.failures >= circuitBreakerState.threshold) {
          circuitBreakerState.state = 'OPEN';
        }
        return res;
      }
      if (circuitBreakerState.state === 'HALF-OPEN' || circuitBreakerState.state === 'OPEN') {
        if (!circuitBreakerState.healthMonitorFail) {
          resetCircuitBreaker();
        }
        circuitBreakerState.healthMonitorFail = false;
      }
      circuitBreakerState.failures = 0;
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const jitter = Math.random() * 50;
        const delay = Math.min(maxBackoffMs, backoffMs * Math.pow(2, attempt) + jitter);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  circuitBreakerState.failures += 1;
  circuitBreakerState.lastFailureTime = Date.now();
  if (circuitBreakerState.failures >= circuitBreakerState.threshold) {
    circuitBreakerState.state = 'OPEN';
  }
  throw lastErr || new Error('Fetch failed with retries exhausted');
}

const FILE_URI_RE = /file:\/\/\/[^\s"'<>)\]}]+/gi;
const REDACT_COUNT_RE = /Redacted\s+(\d+)/i;

function normalizeUnsafeBind(item, nodeId = '', nodeName = '') {
  if (!item || typeof item !== 'object') return null;
  const host = String(item.host || '').trim();
  const port = item.port === undefined || item.port === null || item.port === '' ? null : Number(item.port);
  const service = String(item.service || item.serviceName || 'service').trim() || 'service';
  return {
    nodeId: String(item.nodeId || nodeId || '').trim(),
    nodeName: String(item.nodeName || nodeName || nodeId || '').trim(),
    service,
    host,
    port: Number.isFinite(port) ? port : null,
    code: String(item.code || 'UNSAFE_PUBLIC_BIND'),
    severity: String(item.severity || 'warn').toLowerCase() === 'error' ? 'error' : 'warn',
    message: String(item.message || item.reason || '').slice(0, 240)
  };
}

export function collectUnsafeBindsFromNodes(nodes = []) {
  const out = [];
  const seen = new Set();
  const add = (item, nodeId, nodeName) => {
    const norm = normalizeUnsafeBind(item, nodeId, nodeName);
    if (!norm) return;
    const key = `${norm.host}:${norm.port ?? ''}:${norm.service}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(norm);
  };

  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || typeof n !== 'object') continue;
    const nodeId = String(n.nodeId || n.node_id || '').trim();
    const nodeName = String(n.display_name || n.nodeName || n.hostname || nodeId).trim();
    for (const src of [n.fact_sheet?.security_warnings, n.security_warnings]) {
      if (!Array.isArray(src)) continue;
      for (const w of src) add(w, nodeId, nodeName);
    }
  }

  for (const ev of getShieldAuditLog({ type: 'service_bind' })) {
    const target = String(ev.target || '');
    const atIdx = target.indexOf('@');
    const svc = atIdx > 0 ? target.slice(0, atIdx) : 'service';
    const hp = atIdx >= 0 ? target.slice(atIdx + 1) : '';
    const colonIdx = hp.lastIndexOf(':');
    const host = colonIdx >= 0 ? hp.slice(0, colonIdx) : hp;
    const portRaw = colonIdx >= 0 ? hp.slice(colonIdx + 1) : '';
    add({
      service: svc,
      host,
      port: /^\d+$/.test(portRaw) ? Number(portRaw) : null,
      code: ev.code || 'UNSAFE_PUBLIC_BIND',
      severity: ev.action === 'blocked' ? 'error' : 'warn',
      message: ev.reason || ''
    });
  }

  return out;
}

export function getSwarmShieldTelemetry({ nodes = [], unsafeBinds = [], recentLimit = 5 } = {}) {
  let logs = [];
  let loopSnap = {};
  try {
    logs = getShieldAuditLog() || [];
    loopSnap = getLoopBreakerSnapshot() || {};
  } catch {
    logs = [];
    loopSnap = {};
  }
  const latencySamples = [];
  const errorCounters = { total: 0 };

  let redacted_count = 0;
  let blocked_count = 0;
  for (const ev of logs) {
    if (!ev) continue;
    if (ev.type === 'secret_redaction') {
      const metaCnt = Number(ev.meta?.count);
      if (Number.isFinite(metaCnt) && metaCnt > 0) {
        redacted_count += Math.floor(metaCnt);
      } else {
        const m = REDACT_COUNT_RE.exec(String(ev.reason || ''));
        redacted_count += m ? Math.max(1, Number(m[1])) : 1;
      }
    }
    if (ev.action === 'blocked' || ev.action === 'quarantined') {
      blocked_count += 1;
    }
  }

  const mergedBinds = [];
  const seenBinds = new Set();
  const pushBind = (item) => {
    const norm = normalizeUnsafeBind(item);
    if (!norm) return;
    const key = `${norm.host}:${norm.port ?? ''}:${norm.service}`;
    if (seenBinds.has(key)) return;
    seenBinds.add(key);
    mergedBinds.push(norm);
  };
  for (const b of Array.isArray(unsafeBinds) ? unsafeBinds : []) pushBind(b);
  for (const b of collectUnsafeBindsFromNodes(nodes)) pushBind(b);

  const cap = Math.min(5, Math.max(1, Math.floor(Number(recentLimit) || 5)));
  const recent_events = logs
    .slice(Math.max(0, logs.length - cap))
    .reverse()
    .map((ev) => ({
      ts: String(ev.ts || ''),
      type: String(ev.type || 'shield'),
      code: String(ev.code || 'EVENT'),
      action: String(ev.action || 'blocked'),
      target: String(ev.target || ''),
      reason: String(ev.reason || '')
    }));

  const hasQuarantine = Object.values(loopSnap).some((v) => v && v.quarantined === true);
  const hasBindError = mergedBinds.some((b) => b.severity === 'error');
  let status = 'ok';
  if (hasQuarantine || blocked_count > 0 || hasBindError) {
    status = 'alert';
  } else if (mergedBinds.length > 0 || redacted_count > 0) {
    status = 'warn';
  }

  return {
    status,
    active_guards: [...SHIELD_ACTIVE_GUARDS],
    redacted_count,
    blocked_count,
    unsafe_binds: mergedBinds,
    recent_events
  };
}

function extractPathsFromText(text, out) {
  if (typeof text !== 'string' || !text.includes('file://')) return;
  FILE_URI_RE.lastIndex = 0;
  let m;
  while ((m = FILE_URI_RE.exec(text)) !== null) {
    const raw = m[0].replace(/^file:\/\//i, '');
    if (raw) out.push(raw);
  }
}

export function extractFileUriPaths(textOrMessages) {
  const out = [];
  if (typeof textOrMessages === 'string') {
    extractPathsFromText(textOrMessages, out);
  } else if (Array.isArray(textOrMessages)) {
    for (const msg of textOrMessages) {
      if (!msg) continue;
      if (typeof msg.content === 'string') {
        extractPathsFromText(msg.content, out);
      } else if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (part && typeof part.text === 'string') extractPathsFromText(part.text, out);
        }
      }
    }
  }
  return out;
}

function redactMessagesValue(messages) {
  if (!Array.isArray(messages)) return { messages, redacted: false };
  let redacted = false;
  const out = messages.map((msg) => {
    if (!msg || typeof msg !== 'object') return msg;
    if (typeof msg.content === 'string') {
      const clean = redactSecrets(msg.content);
      if (clean !== msg.content) redacted = true;
      return clean === msg.content ? msg : { ...msg, content: clean };
    }
    if (Array.isArray(msg.content)) {
      let partChanged = false;
      const parts = msg.content.map((part) => {
        if (!part || typeof part.text !== 'string') return part;
        const clean = redactSecrets(part.text);
        if (clean !== part.text) {
          redacted = true;
          partChanged = true;
          return { ...part, text: clean };
        }
        return part;
      });
      return partChanged ? { ...msg, content: parts } : msg;
    }
    return msg;
  });
  return { messages: out, redacted };
}

export function guardBoundaryPayload({
  boundary = 'external',
  prompt = '',
  systemPrompt = '',
  messages = null,
  paths = [],
  taskId = '',
  maxRunsPerHour = DEFAULT_MAX_RUNS_PER_HOUR,
  checkLoop = false,
  allowedRoots = []
} = {}) {
  if (checkLoop && taskId) {
    const lb = checkLoopBreaker(taskId, maxRunsPerHour);
    if (!lb.allowed) {
      return {
        ok: false,
        blocked: true,
        guard: 'loop',
        code: lb.code,
        reason: lb.reason,
        boundary
      };
    }
  }

  const candidatePaths = [
    ...(Array.isArray(paths) ? paths : []),
    ...extractFileUriPaths(prompt),
    ...extractFileUriPaths(systemPrompt),
    ...extractFileUriPaths(messages)
  ];
  for (const p of candidatePaths) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const pc = checkPathAllowed(p, { allowedRoots });
    if (!pc.allowed) {
      return {
        ok: false,
        blocked: true,
        guard: 'path',
        code: pc.code,
        reason: pc.reason,
        path: p,
        boundary
      };
    }
  }

  let redacted = false;
  let outPrompt = prompt;
  if (typeof prompt === 'string' && prompt) {
    outPrompt = redactSecrets(prompt);
    if (outPrompt !== prompt) redacted = true;
  }
  let outSystemPrompt = systemPrompt;
  if (typeof systemPrompt === 'string' && systemPrompt) {
    outSystemPrompt = redactSecrets(systemPrompt);
    if (outSystemPrompt !== systemPrompt) redacted = true;
  }
  let outMessages = messages;
  if (Array.isArray(messages)) {
    const res = redactMessagesValue(messages);
    outMessages = res.messages;
    if (res.redacted) redacted = true;
  }

  return {
    ok: true,
    blocked: false,
    boundary,
    prompt: outPrompt,
    systemPrompt: outSystemPrompt,
    messages: outMessages,
    redacted
  };
}
