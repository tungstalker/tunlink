/**
 * OpenAI-compatible inference adapter for Splash, oMLX & LM Studio local/remote engines.
 * - Always passes explicit temperature/top_p (Splash /v1 defaults to greedy 0.0).
 * - Defaults reasoning_effort to "none"; enforces max_tokens >= 1024 when thinking is active.
 * - Retries once on empty content with finish_reason="length", never returns empty silently.
 * - Reads API key at call time only and redacts Authorization/secrets at a single choke point.
 * - Normalises upstream failures into {code, retryable, upstreamStatus, latencyMs}.
 * - Enforces explicit per-request timeout via AbortController.
 * - Stops retrying non-retryable statuses (4xx except 408/429).
 */
import { redactAuthHeaders } from '../engines/index.mjs';

export { redactAuthHeaders };
export const DEFAULT_SPLASH_TEMPERATURE = 0.4;
export const DEFAULT_SPLASH_TOP_P = 0.95;
export const DEFAULT_SPLASH_REASONING_EFFORT = 'none';
export const MIN_THINKING_MAX_TOKENS = 1024;
export const DEFAULT_THINKING_MAX_TOKENS = 2048;
export const DEFAULT_REQUEST_TIMEOUT_MS = 120000;

const THINKING_EFFORTS = new Set(['low', 'medium', 'high']);
const VALID_EFFORTS = new Set(['none', 'low', 'medium', 'high']);

export function normalizeOpenAiChatEndpoint(baseUrl = '') {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v1$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export function buildOpenAiChatPayload({
  model = 'auto',
  messages = [],
  prompt = '',
  temperature,
  top_p,
  max_tokens,
  reasoning_effort,
  think,
  stream = false
} = {}) {
  const normalizedMessages = Array.isArray(messages) && messages.length > 0
    ? messages
    : [{ role: 'user', content: String(prompt || '') }];

  const tempVal = (temperature !== undefined && temperature !== null && Number.isFinite(Number(temperature)))
    ? Number(temperature)
    : DEFAULT_SPLASH_TEMPERATURE;
  const topPVal = (top_p !== undefined && top_p !== null && Number.isFinite(Number(top_p)))
    ? Number(top_p)
    : DEFAULT_SPLASH_TOP_P;

  const payload = {
    model: String(model || 'auto').trim() || 'auto',
    messages: normalizedMessages,
    temperature: tempVal,
    top_p: topPVal,
    stream: Boolean(stream)
  };

  let effort = typeof reasoning_effort === 'string' ? reasoning_effort.trim().toLowerCase() : '';
  if (!effort) {
    effort = think === true ? 'medium' : DEFAULT_SPLASH_REASONING_EFFORT;
  }
  if (VALID_EFFORTS.has(effort)) {
    payload.reasoning_effort = effort;
  } else {
    payload.reasoning_effort = DEFAULT_SPLASH_REASONING_EFFORT;
  }

  const thinkingActive = think === true || THINKING_EFFORTS.has(payload.reasoning_effort);
  const rawMax = Number(max_tokens);
  if (Number.isFinite(rawMax) && rawMax > 0) {
    payload.max_tokens = thinkingActive ? Math.max(MIN_THINKING_MAX_TOKENS, Math.round(rawMax)) : Math.round(rawMax);
  } else if (thinkingActive) {
    payload.max_tokens = DEFAULT_THINKING_MAX_TOKENS;
  }

  return payload;
}

function resolveCallTimeKey(apiKey, getApiKey) {
  if (typeof getApiKey === 'function') {
    const k = String(getApiKey() || '').trim();
    if (k) return k;
  }
  return String(apiKey || '').trim();
}

function extractRealTokPerSec(data, elapsedMs) {
  const timed = Number(data?.timings?.predicted_per_second);
  if (Number.isFinite(timed) && timed > 0) return Number(timed.toFixed(1));
  const evalCount = Number(data?.eval_count);
  const evalDurNs = Number(data?.eval_duration);
  if (Number.isFinite(evalCount) && evalCount > 0 && Number.isFinite(evalDurNs) && evalDurNs > 0) {
    return Number((evalCount / (evalDurNs / 1e9)).toFixed(1));
  }
  const completionTokens = Number(data?.usage?.completion_tokens);
  if (Number.isFinite(completionTokens) && completionTokens > 0 && Number.isFinite(elapsedMs) && elapsedMs >= 20) {
    return Number((completionTokens / (elapsedMs / 1000)).toFixed(1));
  }
  return null;
}

/**
 * Classify an HTTP status code into a structured error descriptor.
 * 4xx codes are non-retryable except 408 (Request Timeout) and 429 (Too Many Requests).
 */
export function classifyUpstreamStatus(status, rawBody, cleanKey) {
  const safeBody = redactAuthHeaders(String(rawBody || '').slice(0, 260), [cleanKey]);
  const is4xx = status >= 400 && status < 500;
  const retryable4xx = status === 408 || status === 429;
  return {
    code: `UPSTREAM_${status}`,
    retryable: is4xx ? retryable4xx : status >= 500,
    upstreamStatus: status,
    message: `HTTP ${status}: ${safeBody}`
  };
}

/**
 * Low-level single HTTP POST to an OpenAI-compatible /chat/completions endpoint.
 * Returns { ok, data, reply, finishReason, tok_per_sec, latencyMs } on success
 * or { ok: false, code, retryable, upstreamStatus, latencyMs, message } on failure.
 */
async function postChatOnce({ fetchFn, endpoint, payload, cleanKey, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, externalSignal }) {
  const headers = { 'Content-Type': 'application/json' };
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS));

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return { ok: false, code: 'ABORTED', retryable: false, upstreamStatus: 0, latencyMs: 0, message: 'Request aborted by caller' };
    }
    externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const t0 = Date.now();
  let res;
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timer);
    const latencyMs = Math.max(0, Date.now() - t0);
    const isAbort = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
    return {
      ok: false,
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      retryable: !isAbort,
      upstreamStatus: 0,
      latencyMs,
      message: isAbort ? `Request timed out after ${latencyMs}ms` : redactAuthHeaders(String(err?.message || 'Network error'), [cleanKey])
    };
  } finally {
    clearTimeout(timer);
  }

  const rawText = await res.text();
  const latencyMs = Math.max(0, Date.now() - t0);

  if (!res.ok) {
    const classified = classifyUpstreamStatus(res.status, rawText, cleanKey);
    return { ok: false, ...classified, latencyMs };
  }

  let data = {};
  try { data = JSON.parse(rawText); } catch {}
  const choice = data?.choices?.[0] || {};
  const finishReason = String(choice?.finish_reason || '');
  const reply = String(choice?.message?.content ?? data?.message?.content ?? '').trim();
  const tok_per_sec = extractRealTokPerSec(data, latencyMs);
  return { ok: true, data, finishReason, reply, tok_per_sec, latencyMs };
}

const UNPINNED_ENGINE_MODELS = new Set(['', 'auto', 'splash', 'omlx', 'lmstudio']);

export function resolveOpenAiEngineModel({ requestedModel = '', availableModels = [], fallback = 'auto' } = {}) {
  const rawReq = String(requestedModel || '').trim();
  const req = UNPINNED_ENGINE_MODELS.has(rawReq.toLowerCase()) ? '' : rawReq;
  const avail = (Array.isArray(availableModels) ? availableModels : [])
    .map((m) => String(typeof m === 'string' ? m : (m?.id || m?.name || '')).trim())
    .filter(Boolean);

  if (avail.length > 0) {
    if (req) {
      const exact = avail.find((m) => m === req);
      if (exact) return exact;
      const reqLower = req.toLowerCase();
      const ci = avail.find((m) => m.toLowerCase() === reqLower);
      if (ci) return ci;
    }
    return avail[0];
  }
  return req || fallback;
}

export async function fetchOpenAiLoadedModels({
  baseUrl = '',
  apiKey = '',
  getApiKey = null,
  timeoutMs = 4000,
  fetchFn = globalThis.fetch
} = {}) {
  const chatEndpoint = normalizeOpenAiChatEndpoint(baseUrl);
  if (!chatEndpoint) return [];
  const modelsUrl = chatEndpoint.replace(/\/chat\/completions$/i, '/models');
  const cleanKey = resolveCallTimeKey(apiKey, getApiKey);
  const headers = {};
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeoutMs) || 4000));
    let res;
    try {
      res = await fetchFn(modelsUrl, {
        method: 'GET',
        headers,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return [];
    const j = await res.json();
    const list = Array.isArray(j?.data) ? j.data : (Array.isArray(j?.models) ? j.models : []);
    return list
      .map((m) => String(typeof m === 'string' ? m : (m?.id || m?.name || '')).trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Build a structured error result from a failed postChatOnce result.
 */
function structuredError(result, cleanKey) {
  return {
    ok: false,
    code: result.code || 'UNKNOWN',
    retryable: Boolean(result.retryable),
    upstreamStatus: result.upstreamStatus || 0,
    latencyMs: result.latencyMs || 0,
    message: redactAuthHeaders(String(result.message || 'OpenAI engine request failed'), [cleanKey])
  };
}

export async function callOpenAiEngineChat({
  baseUrl = '',
  apiKey = '',
  getApiKey = null,
  model = 'auto',
  availableModels = [],
  messages = [],
  prompt = '',
  temperature,
  top_p,
  max_tokens,
  reasoning_effort,
  think,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  signal,
  fetchFn = globalThis.fetch
} = {}) {
  const endpoint = normalizeOpenAiChatEndpoint(baseUrl);
  if (!endpoint) throw new Error('Thiếu địa chỉ baseUrl của OpenAI-compatible engine.');

  const effectiveModel = resolveOpenAiEngineModel({ requestedModel: model, availableModels, fallback: 'auto' });
  const payload = buildOpenAiChatPayload({
    model: effectiveModel, messages, prompt, temperature, top_p, max_tokens, reasoning_effort, think, stream: false
  });
  const cleanKey = resolveCallTimeKey(apiKey, getApiKey);

  let attempt = await postChatOnce({ fetchFn, endpoint, payload, cleanKey, timeoutMs, externalSignal: signal });

  if (!attempt.ok) {
    if (attempt.upstreamStatus === 404 && /model[_\s-]*not[_\s-]*found|invalid_request_error/i.test(attempt.message || '')) {
      const liveModels = await fetchOpenAiLoadedModels({ baseUrl, apiKey, getApiKey, fetchFn });
      const fallbackModel = liveModels.find((m) => m && m !== payload.model) || '';
      if (fallbackModel) {
        payload.model = fallbackModel;
        attempt = await postChatOnce({ fetchFn, endpoint, payload, cleanKey, timeoutMs, externalSignal: signal });
      }
    }
    if (!attempt.ok) {
      return structuredError(attempt, cleanKey);
    }
  }

  let retriedForLength = false;
  if (!attempt.reply && attempt.finishReason === 'length') {
    retriedForLength = true;
    const retryPayload = { ...payload };
    const thinkingWasActive = THINKING_EFFORTS.has(retryPayload.reasoning_effort);
    if (thinkingWasActive && (Number(retryPayload.max_tokens) || 0) >= 4096) {
      retryPayload.reasoning_effort = 'none';
      retryPayload.max_tokens = Math.max(MIN_THINKING_MAX_TOKENS, Number(retryPayload.max_tokens) || 2048);
    } else if (thinkingWasActive) {
      retryPayload.max_tokens = Math.max(2048, (Number(retryPayload.max_tokens) || MIN_THINKING_MAX_TOKENS) * 2);
    } else {
      retryPayload.max_tokens = Math.min(4096, Math.max(MIN_THINKING_MAX_TOKENS, (Number(retryPayload.max_tokens) || 512) * 2));
    }
    attempt = await postChatOnce({ fetchFn, endpoint, payload: retryPayload, cleanKey, timeoutMs, externalSignal: signal });
    if (!attempt.ok) {
      return structuredError(attempt, cleanKey);
    }
  }

  if (!attempt.reply && attempt.finishReason === 'length') {
    return {
      ok: false,
      code: 'EMPTY_LENGTH_TRUNCATION',
      retryable: false,
      upstreamStatus: 200,
      latencyMs: attempt.latencyMs || 0,
      message: 'Engine trả nội dung rỗng với finish_reason=length sau khi retry (tăng max_tokens hoặc đặt reasoning_effort=none).'
    };
  }

  return {
    ok: true,
    model: String(attempt.data?.model || payload.model),
    reply: attempt.reply,
    finishReason: attempt.finishReason,
    retriedForLength,
    usage: attempt.data?.usage || null,
    tok_per_sec: attempt.tok_per_sec ?? null,
    latencyMs: attempt.latencyMs || 0
  };
}

/**
 * Retry-aware wrapper around callOpenAiEngineChat.
 * Only retries on retryable errors (5xx, 429, 408, network errors).
 * Non-retryable 4xx errors (except 408/429) are returned immediately.
 */
const CIRCUIT_BREAKERS = new Map();

function getCircuitBreakerKey(chatOpts = {}) {
  const raw = String(chatOpts.baseUrl || chatOpts.url || '').trim().toLowerCase().replace(/\/+$/, '');
  return raw || 'default';
}

export async function callOpenAiEngineChatWithRetry({
  maxRetries = 2,
  retryDelayMs = 1000,
  ...chatOpts
} = {}) {
  const cbKey = getCircuitBreakerKey(chatOpts);
  const now = Date.now();
  const cb = CIRCUIT_BREAKERS.get(cbKey) || { failures: 0, lastFailure: 0, openUntil: 0 };
  if (cb.openUntil > now) {
    return { ok: false, code: 'CIRCUIT_OPEN', retryable: false, message: 'Circuit breaker active' };
  }

  let lastResult = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastResult = await callOpenAiEngineChat(chatOpts);
    if (lastResult.ok) {
      CIRCUIT_BREAKERS.delete(cbKey);
      return lastResult;
    }
    if (!lastResult.retryable) return lastResult;

    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, retryDelayMs * Math.pow(2, attempt)));
    }
  }

  const nextFailures = cb.failures + 1;
  CIRCUIT_BREAKERS.set(cbKey, {
    failures: nextFailures,
    lastFailure: Date.now(),
    openUntil: nextFailures >= 5 ? Date.now() + 30000 : 0
  });
  return lastResult;
}

export function getNodeDetectedEngines(node = {}) {
  return Array.isArray(node?.detected_engines) ? node.detected_engines : [];
}

export function getNodeMaxConcurrency(node = {}) {
  const engines = getNodeDetectedEngines(node);
  let best = Number(node?.max_concurrency) || 0;
  for (const e of engines) {
    if (e && e.running && Array.isArray(e.active_models) && e.active_models.length > 0) {
      const cc = Number(e.max_concurrency) || 1;
      if (cc > best) best = cc;
    }
  }
  return best > 0 ? best : 1;
}