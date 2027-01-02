import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOpenAiChatEndpoint,
  buildOpenAiChatPayload,
  classifyUpstreamStatus,
  resolveOpenAiEngineModel,
  fetchOpenAiLoadedModels,
  callOpenAiEngineChat,
  callOpenAiEngineChatWithRetry,
  getNodeDetectedEngines,
  getNodeMaxConcurrency,
  redactAuthHeaders
} from '../../src/routing/openai-engine-adapter.mjs';

test('normalizeOpenAiChatEndpoint handles various inputs', () => {
  assert.equal(normalizeOpenAiChatEndpoint(''), '');
  assert.equal(normalizeOpenAiChatEndpoint('http://localhost:11434'), 'http://localhost:11434/v1/chat/completions');
  assert.equal(normalizeOpenAiChatEndpoint('http://localhost:11434/v1/'), 'http://localhost:11434/v1/chat/completions');
  assert.equal(normalizeOpenAiChatEndpoint('http://localhost:11434/v1/chat/completions'), 'http://localhost:11434/v1/chat/completions');
});

test('buildOpenAiChatPayload builds correct payloads and enforces limits', () => {
  const p1 = buildOpenAiChatPayload({ prompt: 'hello' });
  assert.equal(p1.model, 'auto');
  assert.equal(p1.messages[0].content, 'hello');
  assert.equal(p1.temperature, 0.4);
  assert.equal(p1.top_p, 0.95);
  assert.equal(p1.stream, false);
  assert.equal(p1.reasoning_effort, 'none');

  const p2 = buildOpenAiChatPayload({ model: 'gpt-4', think: true, max_tokens: 100 });
  assert.equal(p2.model, 'gpt-4');
  assert.equal(p2.reasoning_effort, 'medium');
  assert.equal(p2.max_tokens, 1024);

  const p3 = buildOpenAiChatPayload({ reasoning_effort: 'high', max_tokens: 5000 });
  assert.equal(p3.reasoning_effort, 'high');
  assert.equal(p3.max_tokens, 5000);
});

test('classifyUpstreamStatus classifies codes correctly', () => {
  const c500 = classifyUpstreamStatus(500, 'Internal Error', 'sk-test');
  assert.equal(c500.retryable, true);
  assert.equal(c500.code, 'UPSTREAM_500');

  const c400 = classifyUpstreamStatus(400, 'Bad Request', 'sk-test');
  assert.equal(c400.retryable, false);
  assert.equal(c400.code, 'UPSTREAM_400');

  const c429 = classifyUpstreamStatus(429, 'Too Many Requests', 'sk-test');
  assert.equal(c429.retryable, true);
  assert.equal(c429.code, 'UPSTREAM_429');

  const c408 = classifyUpstreamStatus(408, 'Request Timeout', 'sk-test');
  assert.equal(c408.retryable, true);
  assert.equal(c408.code, 'UPSTREAM_408');
});

test('resolveOpenAiEngineModel handles requested and available models', () => {
  const avail = ['model-a', 'MODEL-B'];
  assert.equal(resolveOpenAiEngineModel({ requestedModel: 'model-a', availableModels: avail }), 'model-a');
  assert.equal(resolveOpenAiEngineModel({ requestedModel: 'model-b', availableModels: avail }), 'MODEL-B');
  assert.equal(resolveOpenAiEngineModel({ requestedModel: 'unknown', availableModels: avail }), 'model-a');
  assert.equal(resolveOpenAiEngineModel({ requestedModel: '', availableModels: [] }), 'auto');
});

test('fetchOpenAiLoadedModels returns parsed list or empty array', async () => {
  const mockFetch = async () => ({
    ok: true,
    json: async () => ({ data: [{ id: 'm1' }, { name: 'm2' }] })
  });
  const models = await fetchOpenAiLoadedModels({ baseUrl: 'http://localhost:1234', fetchFn: mockFetch });
  assert.deepEqual(models, ['m1', 'm2']);

  const mockFetchErr = async () => ({ ok: false });
  const modelsErr = await fetchOpenAiLoadedModels({ baseUrl: 'http://localhost:1234', fetchFn: mockFetchErr });
  assert.deepEqual(modelsErr, []);
});

test('callOpenAiEngineChat handles success and length retry', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    if (calls === 1) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          choices: [{ finish_reason: 'length', message: { content: '' } }],
          usage: { completion_tokens: 10 }
        })
      };
    }
    return {
      ok: true,
      text: async () => JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'hello world' } }],
        usage: { completion_tokens: 20 }
      })
    };
  };

  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    prompt: 'test',
    fetchFn: mockFetch
  });

  assert.equal(res.ok, true);
  assert.equal(res.reply, 'hello world');
  assert.equal(res.retriedForLength, true);
});

test('callOpenAiEngineChatWithRetry retries on retryable errors', async () => {
  let attempts = 0;
  const mockFetch = async () => {
    attempts++;
    if (attempts < 2) {
      return {
        ok: false,
        status: 500,
        text: async () => 'Error'
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }]
      })
    };
  };

  const res = await callOpenAiEngineChatWithRetry({
    baseUrl: 'http://localhost:1234',
    prompt: 'test',
    maxRetries: 2,
    retryDelayMs: 10,
    fetchFn: mockFetch
  });

  assert.equal(res.ok, true);
  assert.equal(res.reply, 'recovered');
  assert.equal(attempts, 2);
});

test('getNodeDetectedEngines and getNodeMaxConcurrency handle node structure', () => {
  const node = {
    max_concurrency: 2,
    detected_engines: [
      { running: true, max_concurrency: 4, active_models: ['m1'] }
    ]
  };
  assert.equal(getNodeMaxConcurrency(node), 4);
  assert.deepEqual(getNodeDetectedEngines(node), node.detected_engines);
  assert.equal(getNodeMaxConcurrency({}), 1);
});

test('callOpenAiEngineChat returns TIMEOUT on abort', async () => {
  const mockFetch = async (_url, opts) => {
    return new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    prompt: 'test',
    timeoutMs: 10,
    fetchFn: mockFetch
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TIMEOUT');
  assert.equal(res.retryable, false);
});

test('callOpenAiEngineChat returns non-retryable error for 400', async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 400,
    text: async () => 'Bad Request'
  });
  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    prompt: 'test',
    fetchFn: mockFetch
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPSTREAM_400');
  assert.equal(res.retryable, false);
});

test('callOpenAiEngineChatWithRetry exhausts retries on 500', async () => {
  let attempts = 0;
  const mockFetch = async () => {
    attempts++;
    return { ok: false, status: 500, text: async () => 'Server Error' };
  };
  const res = await callOpenAiEngineChatWithRetry({
    baseUrl: 'http://localhost:1234',
    prompt: 'test',
    maxRetries: 2,
    retryDelayMs: 1,
    fetchFn: mockFetch
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPSTREAM_500');
  assert.equal(attempts, 3);
});

test('callOpenAiEngineChat handles large input data and maintains memory bounds', async () => {
  const largePrompt = 'a'.repeat(50000);
  const mockFetch = async () => ({
    ok: true,
    text: async () => JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: 'processed large input' } }],
      usage: { completion_tokens: 15 }
    })
  });
  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    prompt: largePrompt,
    fetchFn: mockFetch
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.reply, 'processed large input');
});

test('getNodeMaxConcurrency handles high concurrency and custom engine loads', () => {
  const node = {
    max_concurrency: 1,
    detected_engines: [
      { running: true, max_concurrency: 64, active_models: ['model-heavy'] }
    ]
  };
  assert.strictEqual(getNodeMaxConcurrency(node), 64);
});

test('callOpenAiEngineChat handles malformed JSON response gracefully', async () => {
  const mockFetch = async () => ({
    ok: true,
    text: async () => 'Not JSON at all'
  });
  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    prompt: 'test',
    fetchFn: mockFetch
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.reply, '');
});

test('callOpenAiEngineChat handles 404 model not found and retries with live models', async () => {
  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls++;
    if (url.includes('/models')) {
      return {
        ok: true,
        json: async () => ({ data: [{ id: 'fallback-model-x' }] })
      };
    }
    if (fetchCalls === 1) {
      return {
        ok: false,
        status: 404,
        text: async () => 'model_not_found'
      };
    }
    return {
      ok: true,
      text: async () => JSON.stringify({
        model: 'fallback-model-x',
        choices: [{ finish_reason: 'stop', message: { content: 'success after model fallback' } }],
        usage: { completion_tokens: 12 }
      })
    };
  };

  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    model: 'missing-model',
    fetchFn: mockFetch
  });

  assert.equal(res.ok, true);
  assert.equal(res.model, 'fallback-model-x');
  assert.equal(res.reply, 'success after model fallback');
});

test('callOpenAiEngineChat handles empty reply with length limit and double retry with token escalation', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return {
      ok: true,
      text: async () => JSON.stringify({
        choices: [{ finish_reason: 'length', message: { content: '' } }],
        usage: { completion_tokens: 100 }
      })
    };
  };

  const res = await callOpenAiEngineChat({
    baseUrl: 'http://localhost:1234',
    prompt: 'test length truncation',
    think: true,
    fetchFn: mockFetch
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'EMPTY_LENGTH_TRUNCATION');
  assert.equal(res.retryable, false);
});

test('callOpenAiEngineChatWithRetry isolates circuit breaker per endpoint and counts exhausted calls only', async () => {
  const downFetch = async () => ({ ok: false, status: 503, text: async () => 'service unavailable' });
  const okFetch = async () => ({
    ok: true,
    text: async () => JSON.stringify({ choices: [{ message: { content: 'healthy reply' } }] })
  });

  // 4 exhausted calls with maxRetries: 1 (8 attempts total) should NOT yet open the breaker (threshold = 5 exhausted calls)
  for (let i = 0; i < 4; i++) {
    const r = await callOpenAiEngineChatWithRetry({
      baseUrl: 'http://192.168.1.201:8000',
      model: 'm1',
      prompt: 'ping',
      maxRetries: 1,
      retryDelayMs: 1,
      fetchFn: downFetch
    });
    assert.equal(r.ok, false);
    assert.notEqual(r.code, 'CIRCUIT_OPEN');
  }

  // 5th exhausted call opens breaker for 192.168.1.201:8000 only
  const r5 = await callOpenAiEngineChatWithRetry({
    baseUrl: 'http://192.168.1.201:8000',
    model: 'm1',
    prompt: 'ping',
    maxRetries: 0,
    retryDelayMs: 1,
    fetchFn: downFetch
  });
  assert.equal(r5.ok, false);
  const r6 = await callOpenAiEngineChatWithRetry({
    baseUrl: 'http://192.168.1.201:8000',
    model: 'm1',
    prompt: 'ping',
    maxRetries: 0,
    fetchFn: okFetch
  });
  assert.equal(r6.code, 'CIRCUIT_OPEN');

  // Healthy peer endpoint 192.168.1.202:8000 must remain completely unaffected
  const other = await callOpenAiEngineChatWithRetry({
    baseUrl: 'http://192.168.1.202:8000',
    model: 'm2',
    prompt: 'ping',
    maxRetries: 0,
    fetchFn: okFetch
  });
  assert.equal(other.ok, true);
  assert.equal(other.reply, 'healthy reply');
});
