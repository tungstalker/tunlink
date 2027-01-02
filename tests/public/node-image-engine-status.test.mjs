import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchNodeImageEngineStatus } from '../../public/node-image-engine-status.js';

// Mock global fetch
globalThis.fetch = async () => {
  return { status: 500, ok: false, text: async () => JSON.stringify({ error: 'Internal Server Error' }) };
};

test('circuit breaker triggers after multiple failures', async () => {
  for (let i = 0; i < 6; i++) {
    await fetchNodeImageEngineStatus('node-123');
  }
  const result = await fetchNodeImageEngineStatus('node-123');
  assert.strictEqual(result.status, 'unreachable');
  assert.strictEqual(result.error, 'Circuit breaker open');
});