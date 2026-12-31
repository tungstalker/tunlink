import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEngineSetupPayload,
  validateAssignModelPayload,
  handleEngineControlRoutes
} from '../../src/routes/engine-control-routes.mjs';

test('validateEngineSetupPayload: valid payloads and defaults', () => {
  const res1 = validateEngineSetupPayload({ engine: 'splash', action: 'start' });
  assert.equal(res1.ok, true);
  assert.equal(res1.value.engine, 'splash');
  assert.equal(res1.value.action, 'start');
  assert.equal(res1.value.force_takeover, false);

  const res2 = validateEngineSetupPayload({
    engine: 'OLLAMA',
    action: 'status',
    port: '11434',
    max_concurrency: '4',
    persistent_cache: true,
    max_memory: '16GB',
    model: 'llama3:8b'
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.value.engine, 'ollama');
  assert.equal(res2.value.action, 'status');
  assert.equal(res2.value.port, 11434);
  assert.equal(res2.value.max_concurrency, 4);
  assert.equal(res2.value.persistent_cache, true);
  assert.equal(res2.value.max_memory, '16GB');
  assert.equal(res2.value.model, 'llama3:8b');
});

test('validateEngineSetupPayload: invalid engine and action', () => {
  const res1 = validateEngineSetupPayload({ engine: 'unknown', action: 'start' });
  assert.equal(res1.ok, false);
  assert.match(res1.error, /engine phải thuộc/);

  const res2 = validateEngineSetupPayload({ engine: 'splash', action: 'destroy' });
  assert.equal(res2.ok, false);
  assert.match(res2.error, /action phải thuộc/);
});

test('validateEngineSetupPayload: invalid port and concurrency', () => {
  const resPort = validateEngineSetupPayload({ engine: 'splash', port: 80 });
  assert.equal(resPort.ok, false);
  assert.match(resPort.error, /port phải là số nguyên/);

  const resCc = validateEngineSetupPayload({ engine: 'splash', max_concurrency: 32 });
  assert.equal(resCc.ok, false);
  assert.match(resCc.error, /max_concurrency phải là số nguyên/);
});

test('validateEngineSetupPayload: invalid max_memory and model', () => {
  const resMem = validateEngineSetupPayload({ engine: 'splash', max_memory: 'invalid_mem' });
  assert.equal(resMem.ok, false);
  assert.match(resMem.error, /max_memory không hợp lệ/);

  const resModel = validateEngineSetupPayload({ engine: 'splash', model: '-unsafe-model' });
  assert.equal(resModel.ok, false);
  assert.match(resModel.error, /model không hợp lệ/);
});

test('validateAssignModelPayload: valid and invalid payloads', () => {
  const valid = validateAssignModelPayload({ engine: 'omlx', model_id: 'deepseek-r1:8b' });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.engine, 'omlx');
  assert.equal(valid.value.model_id, 'deepseek-r1:8b');

  const fallbackEngine = validateAssignModelPayload({ model: 'llama3' });
  assert.equal(fallbackEngine.ok, true);
  assert.equal(fallbackEngine.value.engine, 'splash');
  assert.equal(fallbackEngine.value.model_id, 'llama3');

  const invalid = validateAssignModelPayload({ engine: 'splash', model_id: '-badmodel' });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /model_id không hợp lệ/);
});

test('handleEngineControlRoutes: GET ops poll and list', async () => {
  let sentStatus = 0;
  let sentData = null;
  const res = {};
  const sendJson = (r, status, data) => {
    sentStatus = status;
    sentData = data;
  };

  const mockQueue = {
    getOp: (opId) => (opId === 'op-123' ? { op_id: 'op-123', status: 'completed' } : null),
    listOps: () => [{ op_id: 'op-123' }]
  };

  // Test self poll
  const handledPoll = await handleEngineControlRoutes(
    { method: 'GET', headers: {} },
    res,
    { pathname: '/api/node/engines/ops/op-123', engineOpQueue: mockQueue, sendJson }
  );
  assert.equal(handledPoll, true);
  assert.equal(sentStatus, 200);
  assert.equal(sentData.ok, true);
  assert.equal(sentData.op.op_id, 'op-123');

  // Test not found poll
  await handleEngineControlRoutes(
    { method: 'GET', headers: {} },
    res,
    { pathname: '/api/node/engines/ops/missing', engineOpQueue: mockQueue, sendJson }
  );
  assert.equal(sentStatus, 404);

  // Test list ops
  const handledList = await handleEngineControlRoutes(
    { method: 'GET', headers: {} },
    res,
    { pathname: '/api/nodes/node-abc/engines/ops', engineOpQueue: mockQueue, sendJson }
  );
  assert.equal(handledList, true);
  assert.equal(sentStatus, 200);
  assert.equal(sentData.ops.length, 1);
});

test('handleEngineControlRoutes: POST setup with invalid payload returns 400', async () => {
  let sentStatus = 0;
  let sentData = null;
  const res = {};
  const sendJson = (r, status, data) => {
    sentStatus = status;
    sentData = data;
  };

  const handled = await handleEngineControlRoutes(
    {
      method: 'POST',
      headers: {},
      async *[Symbol.asyncIterator]() { yield JSON.stringify({ engine: 'unknown' }); }
    },
    res,
    {
      pathname: '/api/node/engines/setup',
      readJsonBody: async () => ({ engine: 'unknown' }),
      sendJson,
      isLocalRequest: () => true,
      checkRequestControlPermission: () => ({ allowed: true })
    }
  );
  assert.equal(handled, true);
  assert.equal(sentStatus, 400);
  assert.equal(sentData.ok, false);
});
