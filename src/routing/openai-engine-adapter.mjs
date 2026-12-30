/**
 * OpenAI-compatible inference adapter for Splash, oMLX & LM Studio local/remote engines.
 * - Always passes explicit temperature/top_p (Splash /v1 defaults to greedy 0.0).
 * - Defaults reasoning_effort to "none"; enforces max_tokens >= 1024 when thinking is active.
 * - Retries once on empty content with finish_reason="length", never returns empty silently.
 * - Reads API key at call time only and redacts Authorization/secrets at a single choke point.
 */
import { redactAuthHeaders } from '../engines/index.mjs';

export { redactAuthHeaders };
export const DEFAULT_SPLASH_TEMPERATURE = 0.4;
export const DEFAULT_SPLASH_TOP_P = 0.95;
export const DEFAULT_SPLASH_REASONING_EFFORT = 'none';
export const MIN_THINKING_MAX_TOKENS = 1024;
export const DEFAULT_THINKING_MAX_TOKENS = 2048;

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

async function postChatOnce({ fetchFn, endpoint, payload, cleanKey, reqSignal }) {
  const headers = { 'Content-Type': 'application/json' };
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
  const t0 = Date.now();
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: reqSignal
  });
  const rawText = await res.text();
  const elapsedMs = Math.max(0, Date.now() - t0);
  if (!res.ok) {
    const safeErr = redactAuthHeaders(rawText.slice(0, 260), [cleanKey]);
    throw new Error(`HTTP ${res.status}: ${safeErr}`);
  }
  let data = {};
  try { data = JSON.parse(rawText); } catch {}
  const choice = data?.choices?.[0] || {};
  const finishReason = String(choice?.finish_reason || '');
  const reply = String(choice?.message?.content ?? data?.message?.content ?? '').trim();
  const tok_per_sec = extractRealTokPerSec(data, elapsedMs);
  return { data, finishReason, reply, tok_per_sec };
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
    const res = await fetchFn(modelsUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 4000))
    });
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
  timeoutMs = 120000,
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
  const reqSignal = signal || AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 120000));

  let attempt;
  let retriedForModelNotFound = false;
  try {
    attempt = await postChatOnce({ fetchFn, endpoint, payload, cleanKey, reqSignal });
  } catch (err) {
    const msg = String(err?.message || '');
    const isModelNotFound404 = /HTTP 404\b/i.test(msg)
      && /(model[_\s-]*not[_\s-]*found|model\b[^"]*not found|invalid_request_error)/i.test(msg);
    if (isModelNotFound404) {
      const liveModels = await fetchOpenAiLoadedModels({ baseUrl, apiKey, getApiKey, fetchFn });
      const fallbackModel = liveModels.find((m) => m && m !== payload.model) || '';
      if (fallbackModel) {
        payload.model = fallbackModel;
        retriedForModelNotFound = true;
        try {
          attempt = await postChatOnce({ fetchFn, endpoint, payload, cleanKey, reqSignal });
        } catch (retryErr) {
          throw new Error(redactAuthHeaders(String(retryErr?.message || 'OpenAI engine retry failed'), [cleanKey]));
        }
      } else {
        throw new Error(redactAuthHeaders(msg || 'OpenAI engine request failed', [cleanKey]));
      }
    } else {
      throw new Error(redactAuthHeaders(msg || 'OpenAI engine request failed', [cleanKey]));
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
    try {
      attempt = await postChatOnce({ fetchFn, endpoint, payload: retryPayload, cleanKey, reqSignal });
    } catch (err) {
      throw new Error(redactAuthHeaders(String(err?.message || 'OpenAI engine retry failed'), [cleanKey]));
    }
  }

  if (!attempt.reply && attempt.finishReason === 'length') {
    const err = new Error('Engine trả nội dung rỗng với finish_reason=length sau khi retry (tăng max_tokens hoặc đặt reasoning_effort=none).');
    err.code = 'EMPTY_LENGTH_TRUNCATION';
    err.finishReason = 'length';
    throw err;
  }

  return {
    ok: true,
    model: String(attempt.data?.model || payload.model),
    reply: attempt.reply,
    finishReason: attempt.finishReason,
    retriedForLength,
    retriedForModelNotFound,
    usage: attempt.data?.usage || null,
    tok_per_sec: attempt.tok_per_sec ?? null
  };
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
