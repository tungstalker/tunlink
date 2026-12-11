/**
 * TunLink Connect & Integration Hub — OpenAI-compatible gateway.
 *
 * Normalises `GET /v1/models` and `POST /v1/chat/completions` (including SSE
 * streaming) so any OpenAI client can point at TunLink and use the whole
 * multi-machine swarm behind it.
 *
 * The actual model execution is injected as `generate()` by the server, which
 * routes through autonomous-router + swarm (capability based selection,
 * circuit breaker, failover). This module stays testable without a GPU.
 */
import crypto from 'node:crypto';
import { matchesAllowedModels, extractBearerToken } from './auth-keys.mjs';

export const HUB_VIRTUAL_MODELS = [
  { id: 'swarm/auto', owned_by: 'tunlink-swarm', hint: 'Tự chọn máy và model mạnh nhất còn rảnh' },
  { id: 'swarm/fast', owned_by: 'tunlink-swarm', hint: 'Ưu tiên phản hồi nhanh' },
  { id: 'swarm/coding', owned_by: 'tunlink-swarm', hint: 'Ưu tiên model lập trình' },
  { id: 'swarm/round-robin', owned_by: 'tunlink-swarm', hint: 'Luân phiên giữa các máy' },
  { id: 'swarm/orchestrate', owned_by: 'tunlink-swarm', hint: 'Chia nhỏ tác vụ và tổng hợp nhiều máy' }
];

export function normalizeContentToString(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        if (part && part.type === 'image_url') return '[image]';
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content === null || content === undefined) return '';
  return String(content);
}

export function messagesToPrompt(messages = []) {
  return (Array.isArray(messages) ? messages : [])
    .map((m) => `${String(m?.role || 'user').toUpperCase()}: ${normalizeContentToString(m?.content)}`)
    .join('\n\n');
}

export function estimateTokens(text = '') {
  const s = String(text || '');
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

export function estimateMessagesTokens(messages = []) {
  const text = messagesToPrompt(messages);
  return Math.max(1, estimateTokens(text));
}

export function buildOpenAiError(status, message, type = 'invalid_request_error', code = null) {
  return {
    status,
    body: {
      error: {
        message,
        type,
        param: null,
        code: code || null
      }
    }
  };
}

export function resolveModelRoute(requestedModel = '') {
  const raw = String(requestedModel || '').trim();
  const lower = raw.toLowerCase();
  if (!raw || lower === 'auto' || lower === 'swarm/auto') return { requestedModel: raw || 'swarm/auto', mode: 'auto_smart' };
  if (lower === 'swarm/fast') return { requestedModel: raw, mode: 'speed_first' };
  if (lower === 'swarm/coding') return { requestedModel: raw, category: 'coding', mode: 'quality_first' };
  if (lower === 'swarm/round-robin') return { requestedModel: raw, mode: 'round_robin' };
  if (lower === 'swarm/orchestrate') return { requestedModel: raw, mode: 'orchestrate' };
  const nodeMatch = lower.match(/^node\/([^/]+)\/(.+)$/);
  if (nodeMatch) {
    return { requestedModel: raw, slot: nodeMatch[1], model: raw.slice('node/'.length + nodeMatch[1].length + 1) };
  }
  return { requestedModel: raw, model: raw };
}

function sseChunk(res, payload) {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export class OpenAICompatGateway {
  constructor({ keyStore, generate, listModels = null, logger = null, version = '', hubName = 'TunLink' } = {}) {
    if (!keyStore) throw new Error('OpenAICompatGateway requires keyStore');
    if (typeof generate !== 'function') throw new Error('OpenAICompatGateway requires generate()');
    this.keyStore = keyStore;
    this.generate = generate;
    this.listModels = listModels;
    this.logger = logger;
    this.version = version;
    this.hubName = hubName;
  }

  async listModelsFor(key) {
    const base = HUB_VIRTUAL_MODELS.map((m) => ({
      id: m.id,
      object: 'model',
      created: Math.floor(Date.parse(key.createdAt || Date.now()) / 1000) || Math.floor(Date.now() / 1000),
      owned_by: m.owned_by
    }));
    const seen = new Set(base.map((m) => m.id));
    let extra = [];
    try {
      const raw = this.listModels ? await this.listModels() : [];
      extra = Array.isArray(raw) ? raw : raw?.data || [];
    } catch (err) {
      this.logger?.warn?.(`[hub] listModels lỗi: ${err.message}`);
    }
    for (const item of extra) {
      const id = String(item?.id || item?.name || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      base.push({
        id,
        object: 'model',
        created: Number(item.created) || Math.floor(Date.now() / 1000),
        owned_by: String(item.owned_by || item.owner || 'tunlink-swarm')
      });
    }
    return {
      object: 'list',
      data: base.filter((m) => matchesAllowedModels(key.allowedModels, m.id))
    };
  }

  sendAuthError(res, auth) {
    const err = buildOpenAiError(
      auth.status || 401,
      auth.message || 'Unauthorized',
      auth.status === 429 ? 'rate_limit_error' : 'authentication_error',
      auth.code || 'UNAUTHORIZED'
    );
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'WWW-Authenticate': 'Bearer'
    };
    if (auth.retryAfterSec) headers['Retry-After'] = String(auth.retryAfterSec);
    res.writeHead(err.status, headers);
    res.end(JSON.stringify(err.body));
    return true;
  }

  /**
   * Handle one HTTP request. Returns true when the path belongs to the hub.
   */
  async handle({ req, res, urlPath = '', clientIp = '', body = null, allowOnlyHubKeys = true } = {}) {
    const method = String(req?.method || 'GET').toUpperCase();
    const pathname = String(urlPath || '').split('?')[0].replace(/\/+$/, '') || '/';
    const startedAt = Date.now();
    const userAgent = String(req?.headers?.['user-agent'] || '');

    const auth = this.keyStore.authenticateRequest(req, { clientIp });
    if (!auth.ok) {
      if (auth.notHubKey && allowOnlyHubKeys) {
        // Not a hub key: let legacy /v1 auth try instead of shadowing it.
        return false;
      }
      this.keyStore.recordAuthFailure({
        req,
        status: auth.status,
        code: auth.code,
        message: auth.message,
        endpoint: pathname,
        clientIp
      });
      return this.sendAuthError(res, auth);
    }

    const key = auth.key;
    const baseHeaders = {
      'Access-Control-Allow-Origin': '*',
      'X-TunLink-Hub': '1',
      'X-TunLink-App': key.app
    };

    if (method === 'GET' && (pathname === '/models' || pathname === '/v1/models')) {
      const payload = await this.listModelsFor(key);
      this.keyStore.recordRequest(key, {
        endpoint: '/v1/models',
        model: '',
        status: 200,
        ok: true,
        latencyMs: Date.now() - startedAt,
        node: 'hub',
        nodeName: this.hubName,
        clientIp,
        userAgent
      });
      res.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      return true;
    }

    const modelMatch = pathname.match(/^(\/v1)?\/models\/(.+)$/);
    if (method === 'GET' && modelMatch) {
      const wanted = decodeURIComponent(modelMatch[2]);
      const found = (await this.listModelsFor(key)).data.find((m) => m.id === wanted);
      if (!found) {
        const err = buildOpenAiError(404, `Model "${wanted}" không tồn tại hoặc key không được phép dùng.`, 'invalid_request_error', 'MODEL_NOT_FOUND');
        res.writeHead(err.status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(err.body));
        return true;
      }
      res.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(found));
      return true;
    }

    if (method === 'POST' && (pathname === '/chat/completions' || pathname === '/v1/chat/completions')) {
      return this.handleChatCompletions({ req, res, key, clientIp, userAgent, body, startedAt, baseHeaders });
    }

    const err = buildOpenAiError(404, `Không có endpoint "${pathname}" trong Integration Hub.`, 'invalid_request_error', 'NOT_FOUND');
    res.writeHead(err.status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(err.body));
    return true;
  }

  async handleChatCompletions({ req, res, key, clientIp = '', userAgent = '', body = null, startedAt = Date.now(), baseHeaders = {} }) {
    const started = startedAt || Date.now();
    let payload = body;
    if (!payload || typeof payload !== 'object') {
      payload = {};
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    if (messages.length === 0) {
      const err = buildOpenAiError(400, 'Trường "messages" phải là mảng và không được rỗng.');
      res.writeHead(err.status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(err.body));
      return true;
    }

    const isStream = Boolean(payload.stream);
    if (isStream && key.allowStream === false) {
      const err = buildOpenAiError(403, 'Key này không được phép dùng streaming.', 'permission_error', 'STREAM_FORBIDDEN');
      res.writeHead(err.status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(err.body));
      return true;
    }

    const requestedModel = String(payload.model || 'swarm/auto').trim() || 'swarm/auto';
    if (!matchesAllowedModels(key.allowedModels, requestedModel)) {
      const err = buildOpenAiError(
        403,
        `Model "${requestedModel}" không nằm trong danh sách được phép của key này (${key.allowedModels.join(', ')}).`,
        'permission_error',
        'MODEL_NOT_ALLOWED'
      );
      this.keyStore.recordRequest(key, {
        endpoint: '/v1/chat/completions',
        model: requestedModel,
        status: 403,
        ok: false,
        latencyMs: Date.now() - started,
        clientIp,
        userAgent,
        error: err.body.error.message
      });
      res.writeHead(err.status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(err.body));
      return true;
    }

    const route = resolveModelRoute(requestedModel);
    const promptTokens = estimateMessagesTokens(messages);
    const completionId = `chatcmpl-hub-${crypto.randomBytes(8).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);
    const abortController = new AbortController();
    let clientGone = false;
    const onClose = () => {
      if (!res.writableEnded) {
        clientGone = true;
        abortController.abort();
      }
    };
    // 'req' closes as soon as its body has been read; only 'res' tells us the
    // client actually went away. Listening on req aborted every long request.
    res.once('close', onClose);

    let streamStarted = false;
    let streamedChars = 0;
    let deltaCount = 0;
    let activeModel = requestedModel;

    const openStream = (modelLabel) => {
      if (streamStarted) return;
      streamStarted = true;
      res.writeHead(200, {
        ...baseHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-TunLink-Model': modelLabel || requestedModel
      });
      res.write(': tunlink-hub-stream\n\n');
      sseChunk(res, {
        id: completionId,
        object: 'chat.completion.chunk',
        created,
        model: modelLabel || requestedModel,
        choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]
      });
    };

    const writeDelta = (text, modelLabel) => {
      if (!text || clientGone) return;
      deltaCount += 1;
      streamedChars += String(text).length;
      openStream(modelLabel || activeModel);
      sseChunk(res, {
        id: completionId,
        object: 'chat.completion.chunk',
        created,
        model: modelLabel || requestedModel,
        choices: [{ index: 0, delta: { content: String(text) }, finish_reason: null }]
      });
    };

    let result = null;
    try {
      result = await this.generate({
        messages,
        route,
        signal: abortController.signal,
        onDelta: isStream
          ? ({ content } = {}) => {
              writeDelta(content, activeModel);
            }
          : null
      });
    } catch (err) {
      const message = String(err?.message || err || 'Hub generation failed');
      this.keyStore.recordRequest(key, {
        endpoint: '/v1/chat/completions',
        model: requestedModel,
        status: 502,
        ok: false,
        latencyMs: Date.now() - started,
        clientIp,
        userAgent,
        stream: isStream,
        promptTokens,
        error: message
      });
      if (!res.headersSent) {
        const errOut = buildOpenAiError(
          err?.statusCode || 502,
          message,
          'api_error',
          err?.code || 'UPSTREAM_ERROR'
        );
        res.writeHead(errOut.status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(errOut.body));
      } else if (!res.writableEnded) {
        sseChunk(res, { error: { message, type: 'api_error', code: err?.code || 'UPSTREAM_ERROR' } });
        res.write('data: [DONE]\n\n');
        res.end();
      }
      return true;
    }

    const reply = String(result?.reply || '');
    const usedModel = String(result?.model || requestedModel);
    activeModel = usedModel;
    const servedBy = String(result?.servedBy || result?.nodeName || this.hubName);
    const completionTokens = Math.max(1, estimateTokens(reply));
    const latencyMs = Date.now() - started;

    this.keyStore.recordRequest(key, {
      endpoint: '/v1/chat/completions',
      model: usedModel,
      status: 200,
      ok: true,
      latencyMs,
      node: result?.nodeId || '',
      nodeName: servedBy,
      clientIp,
      userAgent,
      stream: isStream,
      promptTokens,
      completionTokens
    });

    if (isStream) {
      if (!streamStarted) openStream(usedModel);
      if (deltaCount === 0 && reply) {
        // The upstream engine answered in one block: still emit a proper SSE stream.
        streamedChars = reply.length;
        sseChunk(res, {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: usedModel,
          choices: [{ index: 0, delta: { content: reply }, finish_reason: null }]
        });
      }
      sseChunk(res, {
        id: completionId,
        object: 'chat.completion.chunk',
        created,
        model: usedModel,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens
        }
      });
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
      return true;
    }

    const out = {
      id: completionId,
      object: 'chat.completion',
      created,
      model: usedModel,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: reply },
          finish_reason: 'stop'
        }
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens
      }
    };
    res.writeHead(200, {
      ...baseHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'X-TunLink-Served-By': servedBy,
      'X-TunLink-Model': usedModel,
      'X-TunLink-Latency': String(latencyMs)
    });
    res.end(JSON.stringify(out));
    return true;
  }
}

/**
 * Ready-to-paste snippets for the studio UI (copy in one click).
 */
export function buildHubSnippets({
  baseUrl = 'https://tunlink.example.com/v1',
  apiKey = '<YOUR_HUB_KEY>',
  model = 'swarm/auto',
  webhookUrl = 'https://tunlink.example.com/hub/webhook/<connectorId>',
  webhookSecret = '<CONNECTOR_SECRET>'
} = {}) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '') || 'http://127.0.0.1:48788/v1';
  const origin = cleanBase.replace(/\/v1$/, '');
  const key = String(apiKey || '<YOUR_HUB_KEY>').trim();
  const cleanModel = String(model || 'swarm/auto').trim();

  const curl = [
    `curl -X POST "${cleanBase}/chat/completions" \\`,
    `  -H "Authorization: Bearer ${key}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"model":"${cleanModel}","messages":[{"role":"user","content":"Xin chào TunLink!"}]}'`
  ].join('\n');

  const curlStream = [
    `curl -N -X POST "${cleanBase}/chat/completions" \\`,
    `  -H "Authorization: Bearer ${key}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"model":"${cleanModel}","stream":true,"messages":[{"role":"user","content":"Viết một hàm Python đọc CSV"}]}'`
  ].join('\n');

  const openaiPython = [
    `from openai import OpenAI`,
    ``,
    `client = OpenAI(base_url="${cleanBase}", api_key="${key}")`,
    `resp = client.chat.completions.create(`,
    `    model="${cleanModel}",`,
    `    messages=[{"role": "user", "content": "Hello from TunLink Hub!"}],`,
    `)`,
    `print(resp.choices[0].message.content)`
  ].join('\n');

  const openaiNode = [
    `import OpenAI from "openai";`,
    ``,
    `const client = new OpenAI({ baseURL: "${cleanBase}", apiKey: "${key}" });`,
    `const resp = await client.chat.completions.create({`,
    `  model: "${cleanModel}",`,
    `  messages: [{ role: "user", content: "Hello from TunLink Hub!" }]`,
    `});`,
    `console.log(resp.choices[0].message.content);`
  ].join('\n');

  const vscodeContinue = [
    `# ~/.continue/config.yaml — dùng TunLink làm provider OpenAI`,
    `models:`,
    `  - name: TunLink Swarm`,
    `    provider: openai`,
    `    model: ${cleanModel}`,
    `    apiBase: ${cleanBase}`,
    `    apiKey: ${key}`,
    `    roles:`,
    `      - chat`,
    `      - edit`,
    `      - apply`
  ].join('\n');

  const opencode = [
    `{`,
    `  "$schema": "https://opencode.ai/config.json",`,
    `  "provider": {`,
    `    "tunlink": {`,
    `      "npm": "@ai-sdk/openai-compatible",`,
    `      "name": "TunLink Swarm",`,
    `      "options": {`,
    `        "baseURL": "${cleanBase}",`,
    `        "apiKey": "${key}"`,
    `      },`,
    `      "models": {`,
    `        "${cleanModel}": { "name": "TunLink ${cleanModel}" }`,
    `      }`,
    `    }`,
    `  },`,
    `  "model": "tunlink/${cleanModel}"`,
    `}`,
    `// Lưu thành opencode.json trong thư mục dự án (hoặc ~/.config/opencode/opencode.json).`
  ].join('\n');

  const n8n = [
    `# n8n → HTTP Request node (đấu TunLink như một LLM API)`,
    `Method : POST`,
    `URL    : ${cleanBase}/chat/completions`,
    `Auth   : Header Auth → Name: Authorization, Value: Bearer ${key}`,
    `Body   : JSON`,
    `{`,
    `  "model": "${cleanModel}",`,
    `  "messages": [`,
    `    { "role": "user", "content": "={{ $json.prompt }}" }`,
    `  ]`,
    `}`,
    ``,
    `# Hoặc dùng node "OpenAI" có sẵn của n8n:`,
    `Base URL : ${cleanBase}`,
    `API Key  : ${key}`,
    `Model    : ${cleanModel}`
  ].join('\n');

  const webhookCurl = [
    `curl -X POST "${webhookUrl}" \\`,
    `  -H "Content-Type: application/json" \\`,
    webhookSecret ? `  -H "x-hub-secret: ${webhookSecret}" \\` : `  -H "x-hub-secret: <CONNECTOR_SECRET>" \\`,
    `  -d '{"event":"new_booking","text":"Khách đặt phòng 2 đêm từ 20/12","payload":{"name":"Nguyen Van A","room":"Deluxe"}}'`
  ].join('\n');

  return {
    baseUrl: cleanBase,
    origin,
    model: cleanModel,
    curl,
    curlStream,
    openaiPython,
    openaiNode,
    vscodeContinue,
    opencode,
    n8n,
    webhookCurl
  };
}
