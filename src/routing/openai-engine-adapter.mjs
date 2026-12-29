/**
 * OpenAI-compatible inference adapter for Splash, oMLX & LM Studio local engines.
 * Always passes explicit temperature/top_p (Splash defaults to greedy 0.0) and guards thinking max_tokens.
 */
export const DEFAULT_SPLASH_TEMPERATURE = 0.4;
export const DEFAULT_SPLASH_TOP_P = 0.95;
export const MIN_THINKING_MAX_TOKENS = 1024;
export const DEFAULT_THINKING_MAX_TOKENS = 2048;

const THINKING_EFFORTS = new Set(['low', 'medium', 'high']);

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
  if (!effort && think === false) effort = 'none';
  if (effort && ['none', 'low', 'medium', 'high'].includes(effort)) {
    payload.reasoning_effort = effort;
  }

  const thinkingActive = think === true || THINKING_EFFORTS.has(effort);
  const rawMax = Number(max_tokens);
  if (Number.isFinite(rawMax) && rawMax > 0) {
    payload.max_tokens = thinkingActive ? Math.max(MIN_THINKING_MAX_TOKENS, Math.round(rawMax)) : Math.round(rawMax);
  } else if (thinkingActive) {
    payload.max_tokens = DEFAULT_THINKING_MAX_TOKENS;
  }

  return payload;
}

export async function callOpenAiEngineChat({
  baseUrl = '',
  apiKey = '',
  model = 'auto',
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

  const payload = buildOpenAiChatPayload({
    model, messages, prompt, temperature, top_p, max_tokens, reasoning_effort, think, stream: false
  });
  const headers = { 'Content-Type': 'application/json' };
  const cleanKey = String(apiKey || '').trim();
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

  const reqSignal = signal || AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 120000));
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: reqSignal
  });
  const rawText = await res.text();
  if (!res.ok) {
    const safeErr = rawText.slice(0, 220).replaceAll(cleanKey || '\0', '[REDACTED]');
    throw new Error(`HTTP ${res.status}: ${safeErr}`);
  }
  let data = {};
  try { data = JSON.parse(rawText); } catch {}
  const choice = data?.choices?.[0] || {};
  const finishReason = String(choice?.finish_reason || '');
  const reply = String(choice?.message?.content ?? data?.message?.content ?? '').trim();
  if (!reply && finishReason === 'length') {
    throw new Error('Engine trả nội dung rỗng với finish_reason=length (tăng max_tokens >= 1024 hoặc đặt reasoning_effort=none).');
  }
  return {
    ok: true,
    model: String(data?.model || payload.model),
    reply,
    finishReason,
    usage: data?.usage || null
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
