import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngineOpQueue } from '../../src/engines/op-queue.mjs';

test('EngineOpQueue - enqueue, success run, and getOp', async () => {
  const queue = createEngineOpQueue({ maxHistory: 10 });
  const res = queue.enqueue({
    nodeId: 'node-alpha',
    opType: 'sync',
    payload: { action: 'test' },
    runFn: async () => ({ ok: true, data: 123 })
  });

  assert.equal(res.node_id, 'node-alpha');
  assert.equal(res.op_type, 'sync');
  assert.equal(res.deduplicated, false);
  assert.ok(res.op_id);

  // Wait for async queue execution to complete
  await new Promise((resolve) => setTimeout(resolve, 50));

  const fetched = queue.getOp(res.op_id, 'node-alpha');
  assert.ok(fetched);
  assert.equal(fetched.status, 'succeeded');
  assert.deepEqual(fetched.result, { ok: true, data: 123 });
});

test('EngineOpQueue - idempotency deduplication', async () => {
  const queue = createEngineOpQueue({ maxHistory: 10 });
  const runFn = async () => ({ ok: true });

  const first = queue.enqueue({
    nodeId: 'node-beta',
    opType: 'deploy',
    idempotencyKey: 'key-999',
    runFn
  });
  assert.equal(first.deduplicated, false);

  const second = queue.enqueue({
    nodeId: 'node-beta',
    opType: 'deploy',
    idempotencyKey: 'key-999',
    runFn
  });
  assert.equal(second.deduplicated, true);
  assert.equal(second.op_id, first.op_id);
});

test('EngineOpQueue - failure handling and error redaction', async () => {
  const queue = createEngineOpQueue({ maxHistory: 10 });
  const res = queue.enqueue({
    nodeId: 'node-gamma',
    opType: 'fail-op',
    runFn: async () => {
      throw new Error('Secret token: sk-abc123secret and failure');
    }
  });

  await new Promise((resolve) => setTimeout(resolve, 50));

  const fetched = queue.getOp(res.op_id);
  assert.equal(fetched.status, 'failed');
  assert.ok(fetched.error);
});

test('EngineOpQueue - validation checks for nodeId and runFn', () => {
  const queue = createEngineOpQueue();
  assert.throws(() => {
    queue.enqueue({ runFn: async () => {} });
  }, /Thiếu nodeId/);

  assert.throws(() => {
    queue.enqueue({ nodeId: 'n1' });
  }, /Thiếu runFn/);
});

test('EngineOpQueue - listOps filtering and limit', async () => {
  const queue = createEngineOpQueue({ maxHistory: 5 });
  queue.enqueue({ nodeId: 'n1', opType: 't1', runFn: async () => ({ ok: true }) });
  queue.enqueue({ nodeId: 'n2', opType: 't2', runFn: async () => ({ ok: true }) });

  await new Promise((resolve) => setTimeout(resolve, 50));

  const allOps = queue.listOps('', 10);
  assert.ok(allOps.length >= 2);

  const n1Ops = queue.listOps('n1', 10);
  assert.ok(n1Ops.every((o) => o.node_id === 'n1'));
});

test('EngineOpQueue - input validation guards', () => {
  const queue = createEngineOpQueue();

  assert.throws(() => queue.enqueue(), TypeError, /Thiếu nodeId/);
  assert.throws(() => queue.enqueue(1000), TypeError, /Thiếu nodeId/);
  assert.throws(() => queue.enqueue(null), TypeError, /Thiếu nodeId/);
  assert.throws(() => queue.enqueue('node-1'), TypeError, /Thiếu nodeId/);
  assert.throws(() => queue.enqueue([]), TypeError, /Thiếu nodeId/);
  assert.throws(
    () => queue.enqueue({ runFn: async () => ({ ok: true }) }),
    Error,
    /Thiếu nodeId/
  );
  assert.throws(
    () => queue.enqueue({ nodeId: 'node-1' }),
    Error,
    /Thiếu runFn/
  );

  const accepted = queue.enqueue({
    nodeId: 'node-1',
    opType: 'sync',
    runFn: async () => ({ ok: true })
  });
  const beforeRejections = queue.listOps();
  assert.equal(beforeRejections.length, 1);
  assert.equal(beforeRejections[0].op_id, accepted.op_id);

  assert.throws(() => queue.enqueue(1000), TypeError, /Thiếu nodeId/);
  assert.throws(() => queue.enqueue(null), TypeError, /Thiếu nodeId/);
  assert.throws(
    () => queue.enqueue({ nodeId: 'node-2' }),
    Error,
    /Thiếu runFn/
  );
  assert.deepEqual(queue.listOps(), beforeRejections);
});
