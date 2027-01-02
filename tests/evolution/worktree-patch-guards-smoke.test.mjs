import test from 'node:test';
import assert from 'node:assert/strict';

test('worktree patch guards module loads as an ES module namespace', async () => {
  const mod = await import('../../src/evolution/worktree-patch-guards.mjs');
  assert.equal(typeof mod, 'object');
  assert.notEqual(mod, null);
});
