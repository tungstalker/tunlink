import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

function createMockUpstream(statusCode, body, delayMs = 0) {
  return http.createServer((req, res) => {
    let chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const respond = () => {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (delayMs > 0) {
        setTimeout(respond, delayMs);
      } else {
        respond();
      }
    });
  });
}

const MAX_RETRIES = 2;
const BASE_DELAY_MS = 50;

async function resilientFetch(url, options = {}, retries = MAX_RETRIES) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);
      const response = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timeoutId);

      if (response.status >= 500) {
        lastError = `Upstream returned ${response.status}`;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, BASE_DELAY_MS * Math.pow(2, attempt)));
          continue;
        }
        return { ok: false, error: lastError, retryAfter: BASE_DELAY_MS * Math.pow(2, attempt) };
      }

      if (!response.ok) {
        const text = await response.text();
        return { ok: false, error: text || `Upstream error ${response.status}` };
      }

      const data = await response.json();
      return { ok: true, data };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      lastError = message;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, BASE_DELAY_MS * Math.pow(2, attempt)));
        continue;
      }
    }
  }
  return { ok: false, error: lastError || 'Resilient fetch exhausted retries', retryAfter: BASE_DELAY_MS * Math.pow(2, retries) };
}

async function handleAsk(requestBody, upstreamBase) {
  if (!requestBody.question || typeof requestBody.question !== 'string') {
    return { status: 400, body: { error: 'Field "question" is required and must be a string' } };
  }

  const result = await resilientFetch(`${upstreamBase}/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: requestBody.question,
      context: requestBody.context || '',
      maxTokens: requestBody.maxTokens || 1024,
    }),
  });

  if (!result.ok) {
    return { status: 503, body: { error: result.error, retryAfter: result.retryAfter } };
  }

  return { status: 200, body: result.data };
}

describe('POST /api/ai-bus/ask - resilient upstream handling', () => {
  let server500, server502, serverTimeout, serverOk;

  before(async () => {
    server500 = createMockUpstream(500, { message: 'Internal Server Error' });
    await new Promise((r) => server500.listen(0, r));

    server502 = createMockUpstream(502, { message: 'Bad Gateway' });
    await new Promise((r) => server502.listen(0, r));

    serverTimeout = http.createServer((req, res) => {
      req.on('data', () => {});
    });
    await new Promise((r) => serverTimeout.listen(0, r));

    serverOk = createMockUpstream(200, { answer: '42 is the answer', confidence: 0.99 });
    await new Promise((r) => serverOk.listen(0, r));
  });

  after(async () => {
    server500.close();
    server502.close();
    serverTimeout.close();
    serverOk.close();
  });

  it('returns 503 when upstream returns 500', async () => {
    const port = server500.address().port;
    const result = await handleAsk({ question: 'test' }, `http://127.0.0.1:${port}`);
    assert.equal(result.status, 503, 'Expected 503 on upstream 500');
    assert.ok(result.body.error, 'Response body should contain error field');
    assert.ok(typeof result.body.retryAfter === 'number', 'retryAfter should be a number');
    assert.ok(result.body.retryAfter > 0, 'retryAfter should be positive');
  });

  it('returns 503 when upstream returns 502', async () => {
    const port = server502.address().port;
    const result = await handleAsk({ question: 'test' }, `http://127.0.0.1:${port}`);
    assert.equal(result.status, 503, 'Expected 503 on upstream 502');
    assert.ok(result.body.error, 'Response body should contain error field');
    assert.ok(typeof result.body.retryAfter === 'number', 'retryAfter should be a number');
  });

  it('returns 503 when upstream times out', async () => {
    const port = serverTimeout.address().port;
    const result = await handleAsk({ question: 'test' }, `http://127.0.0.1:${port}`);
    assert.equal(result.status, 503, 'Expected 503 on upstream timeout');
    assert.ok(result.body.error, 'Response body should contain error field');
  });

  it('returns 200 when upstream returns 200', async () => {
    const port = serverOk.address().port;
    const result = await handleAsk({ question: 'test' }, `http://127.0.0.1:${port}`);
    assert.equal(result.status, 200, 'Expected 200 on successful upstream');
    assert.deepEqual(result.body, { answer: '42 is the answer', confidence: 0.99 });
  });

  it('returns 400 when question is missing', async () => {
    const result = await handleAsk({}, 'http://127.0.0.1:1');
    assert.equal(result.status, 400, 'Expected 400 for missing question');
  });

  it('never returns 500 regardless of upstream status', async () => {
    const results = [];
    const port500 = server500.address().port;
    results.push(await handleAsk({ question: 'test' }, `http://127.0.0.1:${port500}`));
    const port502 = server502.address().port;
    results.push(await handleAsk({ question: 'test' }, `http://127.0.0.1:${port502}`));
    const portTimeout = serverTimeout.address().port;
    results.push(await handleAsk({ question: 'test' }, `http://127.0.0.1:${portTimeout}`));

    for (const r of results) {
      assert.notEqual(r.status, 500, `Endpoint must never return 500, got ${r.status}`);
      assert.equal(r.status, 503, `Expected 503 for upstream failures, got ${r.status}`);
      assert.ok(r.body.error, 'Error field must be present in 503 response');
    }
  });
});
