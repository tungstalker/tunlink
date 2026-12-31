import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextOptimizerRegistry, normalizeContextOptimizerConfig } from '../../src/routing/context-optimizer-registry.mjs';

test('ContextOptimizerRegistry empty registry and unknown model id handling', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  assert.throws(() => {
    reg.get('non-existent-optimizer-id-999');
  }, /Unknown context optimizer provider/);

  assert.throws(() => {
    reg.get(null);
  }, /requires a valid provider/);
});

test('normalizeContextOptimizerConfig safe defaults with invalid input', () => {
  const res = normalizeContextOptimizerConfig(null);
  assert.equal(res.enabled, true);
  assert.equal(res.provider, 'rem-graph');
  assert.equal(res.mode, 'token_saver');
});
