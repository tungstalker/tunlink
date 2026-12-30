/**
 * auto-resilient-fetch.test.mjs
 * Regression tests for resilientFetch utility (Layer 2).
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Minimal re-implementation mirroring src/lib/resilient-fetch.ts
async function resilientFetch(url, opts = {}) {
  const {
    timeoutMs = 8_000,
    maxRetries = 3,
    baseDelayMs = 1_000,
    jitterMs = 200,
    ...fetchInit
  } = opts;

  let lastStatus = 0;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const exponential = baseDelayMs * Math.pow(2, attempt - 1);
      const jitterOffset = (Math.random() * 2 - 1) * jitterMs;
      await sleep(Math.max(0, exponential + jitterOffset));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, { ...fetchInit, signal: controller.signal });
      clearTimeout(timer);
      lastStatus = response.status;

      let data = null;
      try {
        const text = await response.text();
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (response.ok || response.status < 500) {
        return {
          ok: response.ok,
          data,
          status: response.status,
          error: response.ok ? null : `HTTP ${response.status}`,
          attempts: attempt + 1,
        };
      }

      lastError = `HTTP ${response.status}`;
    } catch (err) {
      clearTimeout(timer);
      lastStatus = 0;
      lastError =
        err instanceof DOMException && err.name === 'AbortError'
          ? `Request timed out after ${timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'Unknown network error';
    }
  }

  return {
    ok: false,
    data: null,
    status: lastStatus,
    error: lastError ?? 'Request failed after retries',
    attempts: maxRetries + 1,
  };
}

function mockFetchResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  };
}

describe('resilientFetch', () => {
  let originalFetch;

  before(() => {
    originalFetch = globalThis.fetch;
  });

  after(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns ok=true with parsed data on 200', async () => {
    globalThis.fetch = async () => mockFetchResponse(200, { hello: 'world' });
    const result = await resilientFetch('http://test.local/api', { baseDelayMs: 10 });
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { hello: 'world' });
    assert.equal(result.error, null);
    assert.equal(result.attempts, 1);
  });

  it('returns ok=false on 4xx without retrying', async () => {
    globalThis.fetch = async () => mockFetchResponse(404, { error: 'not found' });
    const result = await resilientFetch('http://test.local/missing');
    assert.equal(result.ok, false);
    assert.equal(result.status, 404);
    assert.equal(result.attempts, 1);
  });

  it('retries on 500 and succeeds on later attempt', async () => {
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      if (callCount < 3) return mockFetchResponse(500, { error: 'internal' });
      return mockFetchResponse(200, { recovered: true });
    };
    const result = await resilientFetch('http://test.local/flaky', { baseDelayMs: 10, jitterMs: 5 });
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(result.attempts, 3);
    assert.equal(callCount, 3);
  });

  it('exhausts retries on persistent 500', async () => {
    globalThis.fetch = async () => mockFetchResponse(503, { error: 'unavailable' });
    const result = await resilientFetch('http://test.local/down', { maxRetries: 2, baseDelayMs: 10, jitterMs: 5 });
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.equal(result.attempts, 3);
    assert.ok(result.error);
  });

  it('returns correct shape with all expected keys', async () => {
    globalThis.fetch = async () => mockFetchResponse(200, { x: 1 });
    const result = await resilientFetch('http://test.local/shape', { baseDelayMs: 10 });
    assert.ok('ok' in result);
    assert.ok('data' in result);
    assert.ok('status' in result);
    assert.ok('error' in result);
    assert.ok('attempts' in result);
  });

  it('handles non-JSON response body gracefully', async () => {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => 'plain text',
    });
    const result = await resilientFetch('http://test.local/text', { baseDelayMs: 10 });
    assert.equal(result.ok, true);
    assert.equal(result.data, null);
  });

  it('respects timeout and reports abort error', async () => {
    globalThis.fetch = async (_url, init) => {
      return new Promise((_, reject) => {
        if (init?.signal) {
          init.signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }
      });
    };
    const result = await resilientFetch('http://test.local/slow', {
      timeoutMs: 100,
      maxRetries: 0,
      baseDelayMs: 10,
    });
    assert.equal(result.ok, false);
    assert.ok(result.error && result.error.includes('timed out'));
    assert.equal(result.attempts, 1);
  });

  it('passes custom headers to fetch', async () => {
    let capturedHeaders = null;
    globalThis.fetch = async (_url, init) => {
      capturedHeaders = init?.headers;
      return mockFetchResponse(200, {});
    };
    await resilientFetch('http://test.local/headers', {
      headers: { 'X-Custom': 'test-value' },
      baseDelayMs: 10,
    });
    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders['X-Custom'], 'test-value');
  });

  it('retries on network error (fetch throws)', async () => {
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      if (callCount === 1) throw new Error('ECONNREFUSED');
      return mockFetchResponse(200, { retry: 'success' });
    };
    const result = await resilientFetch('http://test.local/net-err', { baseDelayMs: 10, jitterMs: 5 });
    assert.equal(result.ok, true);
    assert.equal(result.attempts, 2);
    assert.equal(callCount, 2);
  });
});
