import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SelfEvolveManager } from '../src/self-evolve.mjs';

describe('SelfEvolveManager._callAiWithFallback', () => {
  it('falls back to engine=auto when pinned peer circuit breaker is open', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evolve-fb-'));
    const calls = [];
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: {
          callNodeAi: async (args) => {
            calls.push({ targetNodeId: args.targetNodeId, engine: args.engine });
            if (args.engine === 'splash') {
              throw new Error('Nguồn node:node-mac:splash đang tạm ngắt sau lỗi liên tiếp');
            }
            return { ok: true, reply: '{"ok":true}' };
          }
        }
      });
      const res = await mgr._callAiWithFallback(
        { targetNodeId: 'node-mac', engine: 'splash', model: 'm6' },
        'fix bug',
        { timeoutMs: 5000 }
      );
      assert.equal(res.reply, '{"ok":true}');
      assert.deepEqual(calls, [
        { targetNodeId: 'node-mac', engine: 'splash' },
        { targetNodeId: '', engine: 'auto' }
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('does not double-call when primary target succeeds', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evolve-fb2-'));
    let calls = 0;
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: {
          callNodeAi: async () => {
            calls += 1;
            return { ok: true, reply: 'DONE' };
          }
        }
      });
      const res = await mgr._callAiWithFallback(
        { targetNodeId: 'node-mac', engine: 'splash', model: 'm6' },
        'fix bug'
      );
      assert.equal(res.reply, 'DONE');
      assert.equal(calls, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
