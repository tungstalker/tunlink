import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngineSlotKey, EngineSlotAccountant } from '../../src/orchestrator/slot-accounting.mjs';

describe('makeEngineSlotKey', () => {
  it('returns default key for empty inputs', () => {
    const key = makeEngineSlotKey('', '', '');
    assert.equal(key, '__default__::local-ai::');
  });

  it('trims and lowercases engine type', () => {
    const key = makeEngineSlotKey('node1', '  LOCAL-AI  ', 'endpoint');
    assert.equal(key, 'node1::local-ai::endpoint');
  });

  it('removes trailing slashes from endpoint', () => {
    const key = makeEngineSlotKey('node1', 'engine', 'http://host///');
    assert.equal(key, 'node1::engine::http://host');
  });

  it('handles null/undefined inputs with defaults', () => {
    const key = makeEngineSlotKey(null, undefined, null);
    assert.equal(key, '__default__::local-ai::');
  });

  it('handles whitespace-only inputs', () => {
    const key = makeEngineSlotKey('   ', '   ', '   ');
    assert.equal(key, '__default__::local-ai::');
  });

  it('preserves non-empty node id and engine type', () => {
    const key = makeEngineSlotKey('node-123', 'splash', 'http://localhost:8080');
    assert.equal(key, 'node-123::splash::http://localhost:8080');
  });
});

describe('EngineSlotAccountant', () => {
  let accountant;

  beforeEach(() => {
    accountant = new EngineSlotAccountant();
  });

  describe('constructor', () => {
    it('initializes with empty buckets map', () => {
      assert.equal(accountant._buckets.size, 0);
    });
  });

  describe('_getBucket', () => {
    it('creates new bucket with default limit of 1', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(bucket.key, 'node1::engine1::ep1');
      assert.equal(bucket.nodeId, 'node1');
      assert.equal(bucket.engineType, 'engine1');
      assert.equal(bucket.endpoint, 'ep1');
      assert.equal(bucket.active, 0);
      assert.equal(bucket.limit, 1);
      assert.equal(bucket.queue.length, 0);
    });

    it('uses provided limit', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 5 });
      assert.equal(bucket.limit, 5);
    });

    it('coerces limit to integer >= 1', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 2.7 });
      assert.equal(bucket.limit, 2);
    });

    it('handles invalid limit values', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 0 });
      assert.equal(bucket.limit, 1);
    });

    it('handles NaN limit', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: NaN });
      assert.equal(bucket.limit, 1);
    });

    it('handles negative limit', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: -5 });
      assert.equal(bucket.limit, 1);
    });

    it('updates existing bucket limit', () => {
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 3 });
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 7 });
      assert.equal(bucket.limit, 7);
    });

    it('returns same bucket for same key', () => {
      const bucket1 = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      const bucket2 = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(bucket1, bucket2);
    });
  });

  describe('getActiveCount', () => {
    it('returns 0 for non-existent bucket', () => {
      const count = accountant.getActiveCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(count, 0);
    });

    it('returns 0 for empty options', () => {
      const count = accountant.getActiveCount();
      assert.equal(count, 0);
    });

    it('returns active count for existing bucket', () => {
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' }).active = 3;
      const count = accountant.getActiveCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(count, 3);
    });
  });

  describe('getPendingCount', () => {
    it('returns 0 for non-existent bucket', () => {
      const count = accountant.getPendingCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(count, 0);
    });

    it('returns 0 for empty options', () => {
      const count = accountant.getPendingCount();
      assert.equal(count, 0);
    });

    it('returns pending count for existing bucket', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      bucket.queue.push({ resolve: () => {}, reject: () => {} });
      bucket.queue.push({ resolve: () => {}, reject: () => {} });
      const count = accountant.getPendingCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(count, 2);
    });
  });

  describe('getNodeActiveTotal', () => {
    it('returns 0 for non-existent node', () => {
      const total = accountant.getNodeActiveTotal('nonexistent');
      assert.equal(total, 0);
    });

    it('returns 0 for empty node id', () => {
      const total = accountant.getNodeActiveTotal('');
      assert.equal(total, 0);
    });

    it('returns 0 for whitespace-only node id', () => {
      const total = accountant.getNodeActiveTotal('   ');
      assert.equal(total, 0);
    });

    it('sums active counts across all buckets for node', () => {
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' }).active = 2;
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine2', endpoint: 'ep2' }).active = 3;
      accountant._getBucket({ nodeId: 'node2', engineType: 'engine1', endpoint: 'ep1' }).active = 1;
      const total = accountant.getNodeActiveTotal('node1');
      assert.equal(total, 5);
    });
  });

  describe('getSnapshot', () => {
    it('returns empty array when no buckets', () => {
      const snapshot = accountant.getSnapshot();
      assert.deepEqual(snapshot, []);
    });

    it('returns snapshot of all buckets', () => {
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 3 });
      accountant._getBucket({ nodeId: 'node2', engineType: 'engine2', endpoint: 'ep2', limit: 2 });
      const snapshot = accountant.getSnapshot();
      assert.equal(snapshot.length, 2);
      assert.equal(snapshot[0].node_id, 'node1');
      assert.equal(snapshot[0].engine_type, 'engine1');
      assert.equal(snapshot[0].endpoint, 'ep1');
      assert.equal(snapshot[0].active, 0);
      assert.equal(snapshot[0].pending, 0);
      assert.equal(snapshot[0].limit, 3);
      assert.equal(snapshot[1].node_id, 'node2');
      assert.equal(snapshot[1].engine_type, 'engine2');
      assert.equal(snapshot[1].endpoint, 'ep2');
      assert.equal(snapshot[1].limit, 2);
    });
  });

  describe('run', () => {
    it('executes function and returns result', async () => {
      const result = await accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 2 },
        async () => 'test-result'
      );
      assert.equal(result, 'test-result');
    });

    it('passes waitedMs and slotKey to function', async () => {
      let receivedArgs = null;
      await accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' },
        async (args) => {
          receivedArgs = args;
          return 'done';
        }
      );
      assert.equal(typeof receivedArgs.waitedMs, 'number');
      assert.equal(receivedArgs.slotKey, 'node1::engine1::ep1');
    });

    it('increments active count during execution', async () => {
      let activeDuringRun = 0;
      await accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' },
        async () => {
          activeDuringRun = accountant.getActiveCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
        }
      );
      assert.equal(activeDuringRun, 1);
    });

    it('decrements active count after execution', async () => {
      await accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' },
        async () => 'done'
      );
      const count = accountant.getActiveCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(count, 0);
    });

    it('throws AbortError if signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(
        () => accountant.run(
          { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' },
          async () => 'done',
          { signal: controller.signal }
        ),
        (err) => err.name === 'AbortError' && err.code === 'ABORT_ERR'
      );
    });

    it('throws AbortError if signal is aborted during wait', async () => {
      const controller = new AbortController();
      const limit = 1;
      // First run to occupy the slot
      const firstRun = accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit },
        async () => new Promise((resolve) => setTimeout(resolve, 100))
      );
      // Second run should queue
      const secondRun = accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit },
        async () => 'second',
        { signal: controller.signal }
      );
      // Abort the second run
      setTimeout(() => controller.abort(), 10);
      await assert.rejects(
        () => secondRun,
        (err) => err.name === 'AbortError' && err.code === 'ABORT_ERR'
      );
      await firstRun;
    });

    it('handles function that throws', async () => {
      await assert.rejects(
        () => accountant.run(
          { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' },
          async () => {
            throw new Error('test error');
          }
        ),
        (err) => err.message === 'test error'
      );
    });

    it('cleans up active count even if function throws', async () => {
      try {
        await accountant.run(
          { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' },
          async () => {
            throw new Error('test error');
          }
        );
      } catch (e) {
        // ignore
      }
      const count = accountant.getActiveCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(count, 0);
    });

    it('queues when limit is reached', async () => {
      const limit = 1;
      let firstResolve = null;
      const firstPromise = new Promise((resolve) => { firstResolve = resolve; });
      
      // Start first run
      const firstRun = accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit },
        async () => {
          await firstPromise;
          return 'first';
        }
      );
      
      // Start second run (should queue)
      const secondRun = accountant.run(
        { nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit },
        async () => 'second'
      );
      
      // Check pending count
      const pending = accountant.getPendingCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(pending, 1);
      
      // Resolve first run
      firstResolve();
      await firstRun;
      await secondRun;
    });
  });

  describe('_drain', () => {
    it('does nothing for non-existent bucket', () => {
      accountant._drain('nonexistent::key');
      // Should not throw
    });

    it('drains queue when active < limit', () => {
      const bucket = accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 2 });
      let resolved = false;
      bucket.queue.push({
        resolve: () => { resolved = true; },
        reject: () => {}
      });
      bucket.active = 0;
      accountant._drain('node1::engine1::ep1');
      assert.equal(resolved, true);
      assert.equal(bucket.active, 1);
      assert.equal(bucket.queue.length, 0);
    });

    it('deletes bucket when active and queue are both 0', () => {
      accountant._getBucket({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      assert.equal(accountant._buckets.size, 1);
      accountant._drain('node1::engine1::ep1');
      assert.equal(accountant._buckets.size, 0);
    });
  });

  describe('edge cases', () => {
    it('handles concurrent runs with same key', async () => {
      const results = [];
      const promises = [
        accountant.run({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 2 }, async () => {
          results.push('a');
          return 'a';
        }),
        accountant.run({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 2 }, async () => {
          results.push('b');
          return 'b';
        }),
        accountant.run({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1', limit: 2 }, async () => {
          results.push('c');
          return 'c';
        })
      ];
      await Promise.all(promises);
      assert.equal(results.length, 3);
    });

    it('handles different keys independently', async () => {
      await accountant.run({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' }, async () => 'a');
      await accountant.run({ nodeId: 'node2', engineType: 'engine2', endpoint: 'ep2' }, async () => 'b');
      
      const count1 = accountant.getActiveCount({ nodeId: 'node1', engineType: 'engine1', endpoint: 'ep1' });
      const count2 = accountant.getActiveCount({ nodeId: 'node2', engineType: 'engine2', endpoint: 'ep2' });
      assert.equal(count1, 0);
      assert.equal(count2, 0);
    });

    it('handles empty options object', async () => {
      const result = await accountant.run({}, async () => 'default');
      assert.equal(result, 'default');
    });

    it('handles missing options', async () => {
      const result = await accountant.run(undefined, async () => 'default');
      assert.equal(result, 'default');
    });
  });
});
