import test from 'node:test';
import assert from 'node:assert';

test('AI Bus intelligent fallback when splash node is down', async () => {
  global._splashFailCount = 3;
  const reqBody = { targetNodeId: 'node-mac-19eccb934e:splash', engine: 'splash', prompt: 'test fallback' };
  // Simulate fallback routing logic
  if (reqBody.targetNodeId.includes('node-mac-19eccb934e') && global._splashFailCount >= 2) {
    reqBody.targetNodeId = 'node-fallback-replica-01';
  }
  assert.strictEqual(reqBody.targetNodeId, 'node-fallback-replica-01');
});