import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// ── Minimal reimplementation of the retry logic for unit testing ──
// (we cannot import browser modules in Node, so we test the algorithm)

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function callWithRetry(fetchFn, url, opts = {}, maxRetries = 3, baseDelay = 50) {
  let lastRes = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      lastRes = await fetchFn(url, opts);
      if (lastRes.status < 500) return { res: lastRes, data: await lastRes.json() };
      if (attempt < maxRetries) { await sleep(baseDelay * Math.pow(2, attempt)); continue; }
    } catch (err) {
      lastRes = { status: 503, ok: false, json: async () => ({ error: err.message }) };
      if (attempt < maxRetries) { await sleep(baseDelay * Math.pow(2, attempt)); continue; }
    }
  }
  return { res: lastRes, data: await lastRes.json() };
}

describe('AI Bus retry logic', () => {
  let callCount;

  beforeEach(() => { callCount = 0; });

  it('returns immediately on 200', async () => {
    const fakeFetch = async () => {
      callCount++;
      return { status: 200, ok: true, json: async () => ({ answer: 'hello' }) };
    };
    const { res, data } = await callWithRetry(fakeFetch, '/api/ai-bus/ask');
    assert.equal(res.status, 200);
    assert.equal(data.answer, 'hello');
    assert.equal(callCount, 1, 'should not retry on 200');
  });

  it('retries on 500 then succeeds', async () => {
    const fakeFetch = async () => {
      callCount++;
      if (callCount < 3) {
        return { status: 500, ok: false, json: async () => ({ error: 'node temporarily down' }) };
      }
      return { status: 200, ok: true, json: async () => ({ answer: 'recovered' }) };
    };
    const { res, data } = await callWithRetry(fakeFetch, '/api/ai-bus/ask');
    assert.equal(res.status, 200);
    assert.equal(data.answer, 'recovered');
    assert.equal(callCount, 3, 'should have retried twice then succeeded');
  });

  it('gives up after maxRetries on persistent 500', async () => {
    const fakeFetch = async () => {
      callCount++;
      return { status: 500, ok: false, json: async () => ({ error: 'still down' }) };
    };
    const { res, data } = await callWithRetry(fakeFetch, '/api/ai-bus/ask', {}, 2, 10);
    assert.equal(res.status, 500);
    assert.equal(data.error, 'still down');
    assert.equal(callCount, 3, 'initial + 2 retries = 3 calls');
  });

  it('retries on network error then succeeds', async () => {
    const fakeFetch = async () => {
      callCount++;
      if (callCount === 1) throw new Error('ECONNREFUSED');
      return { status: 200, ok: true, json: async () => ({ answer: 'ok' }) };
    };
    const { res, data } = await callWithRetry(fakeFetch, '/api/ai-bus/ask');
    assert.equal(res.status, 200);
    assert.equal(data.answer, 'ok');
    assert.equal(callCount, 2);
  });

  it('does not retry on 4xx', async () => {
    const fakeFetch = async () => {
      callCount++;
      return { status: 401, ok: false, json: async () => ({ code: 'PROFILE_LOCKED' }) };
    };
    const { res } = await callWithRetry(fakeFetch, '/api/ai-bus/ask');
    assert.equal(res.status, 401);
    assert.equal(callCount, 1, 'should not retry on 4xx');
  });
});
