import test from 'node:test';
import assert from 'node:assert/strict';
import { robustFetchWithBackoff } from '../../src/runtime/agy-status.mjs';

test('robustFetchWithBackoff succeeds on first attempt', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) });
  const res = await robustFetchWithBackoff('http://localhost/test', {}, { fetchFn: fakeFetch });
  assert.strictEqual(res.status, 200);
});

test('robustFetchWithBackoff retries on failure and succeeds', async () => {
  let attempts = 0;
  const fakeFetch = async () => {
    attempts++;
    if (attempts < 2) {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };
  const res = await robustFetchWithBackoff('http://localhost/test', {}, { fetchFn: fakeFetch, baseDelayMs: 10 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(attempts, 2);
});
