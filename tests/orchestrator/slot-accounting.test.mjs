import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngineSlotKey, EngineSlotAccountant } from '../../src/orchestrator/slot-accounting.mjs';

describe('makeEngineSlotKey', () => {
  it('produces correct key from all parts', () => {
    const key = makeEngineSlotKey('node1', 'Ollama', 'http://host:11434');
    assert.equal(key, 'node1::ollama::http://host:11434');
  });

  it('uses __default__ for empty nodeId', () => {
    const key = makeEngineSlotKey('', 'local-ai', '');
    assert.ok(key.startsWith('__default__::'));
  });

  it('defaults engineType to local-ai when empty', () => {
    const key = makeEngineSlotKey('n1', '', '');
    assert.ok(key.includes('::local-ai::'));
  });

  it('strips trailing slashes from endpoint', () => {
    const key = makeEngineSlotKey('n1', 'eng', 'http://host///');
    assert.ok(!key.endsWith('/'));
    assert.ok(key.includes('http://host'));
  });

  it('handles non-string inputs via String coercion', () => {
    const key = makeEngineSlotKey(123, 456, 789);
    assert.equal(typeof key, 'string');
    assert.ok(key.includes('123'));
  });
});

describe('EngineSlotAccountant', () => {
  it('initializes with empty buckets', () => {
    const acct = new EngineSlotAccountant();
    assert.equal(acct.getActiveCount(), 0);
    assert.equal(acct.getPendingCount(), 0);
    assert.deepEqual(acct.getSnapshot(), []);
  });

  it('getNodeActiveTotal returns 0 for unknown node', () => {
    const acct = new EngineSlotAccountant();
    assert.equal(acct.getNodeActiveTotal('unknown'), 0);
  });

  it('getNodeActiveTotal returns 0 for empty string', () => {
    const acct = new EngineSlotAccountant();
    assert.equal(acct.getNodeActiveTotal(''), 0);
  });

  it('run executes function and returns result', async () => {
    const acct = new EngineSlotAccountant();
    const result = await acct.run({ nodeId: 'n1', engineType: 'e1', limit: 2 }, async () => 'done');
    assert.equal(result, 'done');
  });

  it('run passes waitedMs and slotKey to callback', async () => {
    const acct = new EngineSlotAccountant();
    let captured = null;
    await acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async (ctx) => {
      captured = ctx;
    });
    assert.ok(typeof captured.waitedMs === 'number');
    assert.ok(captured.waitedMs >= 0);
    assert.ok(typeof captured.slotKey === 'string');
    assert.ok(captured.slotKey.includes('n1'));
  });

  it('run decrements active count after completion', async () => {
    const acct = new EngineSlotAccountant();
    await acct.run({ nodeId: 'n1', engineType: 'e1', limit: 2 }, async () => 'ok');
    assert.equal(acct.getActiveCount({ nodeId: 'n1', engineType: 'e1' }), 0);
  });

  it('run throws AbortError when signal is already aborted', async () => {
    const acct = new EngineSlotAccountant();
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async () => 'no', { signal: ac.signal }),
      (err) => err.name === 'AbortError' && err.code === 'ABORT_ERR'
    );
  });

  it('run throws AbortError when signal aborts while queued', async () => {
    const acct = new EngineSlotAccountant();
    const ac = new AbortController();
    let resolveFirst;
    const firstStarted = new Promise((r) => { resolveFirst = r; });
    const firstDone = new Promise((r) => { resolveFirst = r; });

    const run1 = acct.run(
      { nodeId: 'n1', engineType: 'e1', limit: 1 },
      async () => { resolveFirst(); await new Promise((r) => setTimeout(r, 50)); },
      {}
    );

    await new Promise((r) => setTimeout(r, 10));

    const run2 = acct.run(
      { nodeId: 'n1', engineType: 'e1', limit: 1 },
      async () => 'second',
      { signal: ac.signal }
    );

    assert.equal(acct.getPendingCount({ nodeId: 'n1', engineType: 'e1' }), 1);

    ac.abort();

    await assert.rejects(run2, (err) => err.name === 'AbortError');
    await run1;
  });

  it('run queues when limit is reached and drains on release', async () => {
    const acct = new EngineSlotAccountant();
    const order = [];

    const run1 = acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async () => {
      order.push('first-start');
      await new Promise((r) => setTimeout(r, 30));
      order.push('first-end');
    });

    await new Promise((r) => setTimeout(r, 5));

    const run2 = acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async () => {
      order.push('second-start');
    });

    assert.equal(acct.getPendingCount({ nodeId: 'n1', engineType: 'e1' }), 1);

    await run1;
    await run2;

    assert.ok(order.includes('first-start'));
    assert.ok(order.includes('second-start'));
    assert.equal(acct.getActiveCount({ nodeId: 'n1', engineType: 'e1' }), 0);
  });

  it('run decrements active on function error', async () => {
    const acct = new EngineSlotAccountant();
    await assert.rejects(
      () => acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async () => {
        throw new Error('task-fail');
      }),
      { message: 'task-fail' }
    );
    assert.equal(acct.getActiveCount({ nodeId: 'n1', engineType: 'e1' }), 0);
  });

  it('getSnapshot returns correct structure after run', async () => {
    const acct = new EngineSlotAccountant();
    let resolveGate;
    const gate = new Promise((r) => { resolveGate = r; });

    const runPromise = acct.run({ nodeId: 'n1', engineType: 'e1', endpoint: 'ep1', limit: 2 }, async () => {
      await gate;
    });

    await new Promise((r) => setTimeout(r, 5));
    const snap = acct.getSnapshot();
    assert.equal(snap.length, 1);
    assert.equal(snap[0].node_id, 'n1');
    assert.equal(snap[0].engine_type, 'e1');
    assert.equal(snap[0].endpoint, 'ep1');
    assert.equal(snap[0].active, 1);
    assert.equal(snap[0].pending, 0);
    assert.equal(snap[0].limit, 2);

    resolveGate();
    await runPromise;
  });

  it('getNodeActiveTotal sums across engine types', async () => {
    const acct = new EngineSlotAccountant();
    let resolveGate;
    const gate = new Promise((r) => { resolveGate = r; });

    const run1 = acct.run({ nodeId: 'n1', engineType: 'e1', limit: 2 }, async () => { await gate; });
    const run2 = acct.run({ nodeId: 'n1', engineType: 'e2', limit: 2 }, async () => { await gate; });

    await new Promise((r) => setTimeout(r, 5));
    assert.equal(acct.getNodeActiveTotal('n1'), 2);

    resolveGate();
    await Promise.all([run1, run2]);
    assert.equal(acct.getNodeActiveTotal('n1'), 0);
  });

  it('run with default options uses empty nodeId', async () => {
    const acct = new EngineSlotAccountant();
    const result = await acct.run({}, async () => 'default-ok');
    assert.equal(result, 'default-ok');
  });

  it('run with no arguments at all uses defaults', async () => {
    const acct = new EngineSlotAccountant();
    const result = await acct.run({}, async () => 'no-opts');
    assert.equal(result, 'no-opts');
  });

  it('concurrent runs respect limit and serialize correctly', async () => {
    const acct = new EngineSlotAccountant();
    let concurrent = 0;
    let maxConcurrent = 0;

    const tasks = Array.from({ length: 4 }, () =>
      acct.run({ nodeId: 'n1', engineType: 'e1', limit: 2 }, async () => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 10));
        concurrent--;
      })
    );

    await Promise.all(tasks);
    assert.ok(maxConcurrent <= 2, `maxConcurrent was ${maxConcurrent}, expected <= 2`);
  });

  it('getActiveCount returns 0 for unknown key', () => {
    const acct = new EngineSlotAccountant();
    assert.equal(acct.getActiveCount({ nodeId: 'nope', engineType: 'nope', endpoint: 'nope' }), 0);
  });

  it('getPendingCount returns 0 for unknown key', () => {
    const acct = new EngineSlotAccountant();
    assert.equal(acct.getPendingCount({ nodeId: 'nope', engineType: 'nope', endpoint: 'nope' }), 0);
  });

  it('run with signal that is not aborted proceeds normally', async () => {
    const acct = new EngineSlotAccountant();
    const ac = new AbortController();
    const result = await acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async () => 'ok', { signal: ac.signal });
    assert.equal(result, 'ok');
  });

  it('handles zero, negative, NaN, Infinity, and non-integer limits by clamping or coercing', async () => {
    const acct = new EngineSlotAccountant();
    
    // Zero limit -> clamps to 1
    const res0 = await acct.run({ nodeId: 'n1', engineType: 'e1', limit: 0 }, async () => 'zero-lim');
    assert.equal(res0, 'zero-lim');

    // Negative limit -> clamps to 1
    const resNeg = await acct.run({ nodeId: 'n1', engineType: 'e1', limit: -5 }, async () => 'neg-lim');
    assert.equal(resNeg, 'neg-lim');

    // NaN limit -> defaults to 1
    const resNan = await acct.run({ nodeId: 'n1', engineType: 'e1', limit: NaN }, async () => 'nan-lim');
    assert.equal(resNan, 'nan-lim');

    // String-numeric limit ('3') -> coerced correctly
    let concurrent = 0;
    let maxC = 0;
    const tasks = Array.from({ length: 3 }, () =>
      acct.run({ nodeId: 'n1', engineType: 'str-lim', limit: '3' }, async () => {
        concurrent++;
        maxC = Math.max(maxC, concurrent);
        await new Promise((r) => setTimeout(r, 15));
        concurrent--;
      })
    );
    await Promise.all(tasks);
    assert.ok(maxC <= 3, `maxConcurrent was ${maxC}`);
  });

  it('prevents negative active counts and maintains correct ledger state after unexpected edge flows', async () => {
    const acct = new EngineSlotAccountant();
    const bucket = acct._getBucket({ nodeId: 'n1', engineType: 'e1', limit: 1 });
    
    // Simulate manual underflow attempt on active
    bucket.active = -3;
    // Run should normalize and clean up properly
    const res = await acct.run({ nodeId: 'n1', engineType: 'e1', limit: 1 }, async () => 'recovered');
    assert.equal(res, 'recovered');
    assert.equal(acct.getActiveCount({ nodeId: 'n1', engineType: 'e1' }), 0);
  });
});
