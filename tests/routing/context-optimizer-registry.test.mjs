import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPTIMIZER_MODES,
  DEFAULT_CONTEXT_OPTIMIZER,
  EXTERNAL_INBOUND_CONTEXT_OPTIMIZER,
  isRemGraphProvider,
  clearRemGraphAvailabilityCache,
  probeRemGraphAvailability,
  normalizeOptimizerProviderId,
  normalizeContextOptimizerConfig,
  ContextOptimizerRegistry,
  defaultContextOptimizerRegistry
} from '../../src/routing/context-optimizer-registry.mjs';

test('isRemGraphProvider identifies various rem-graph spellings', () => {
  assert.strictEqual(isRemGraphProvider('rem-graph'), true);
  assert.strictEqual(isRemGraphProvider('remgraph'), true);
  assert.strictEqual(isRemGraphProvider('REM-GRAPH'), true);
  assert.strictEqual(isRemGraphProvider('  rem-graph  '), true);
  assert.strictEqual(isRemGraphProvider('none'), false);
  assert.strictEqual(isRemGraphProvider(''), false);
  assert.strictEqual(isRemGraphProvider(null), false);
});

test('normalizeOptimizerProviderId inputs', () => {
  assert.strictEqual(normalizeOptimizerProviderId('REM-GRAPH'), 'rem-graph');
  assert.strictEqual(normalizeOptimizerProviderId('remgraph'), 'rem-graph');
  assert.strictEqual(normalizeOptimizerProviderId('customprov'), 'customprov');
  assert.strictEqual(normalizeOptimizerProviderId(''), 'rem-graph');
  assert.strictEqual(normalizeOptimizerProviderId(null, 'fallback-prov'), 'fallback-prov');
});

test('normalizeContextOptimizerConfig handles missing/invalid fields', () => {
  const res1 = normalizeContextOptimizerConfig(null);
  assert.strictEqual(res1.enabled, DEFAULT_CONTEXT_OPTIMIZER.enabled);
  assert.strictEqual(res1.provider, 'rem-graph');
  assert.strictEqual(res1.mode, 'token_saver');

  const res2 = normalizeContextOptimizerConfig({ enabled: false, provider: 'none', mode: 'invalid_mode' });
  assert.strictEqual(res2.enabled, false);
  assert.strictEqual(res2.provider, 'none');
  assert.strictEqual(res2.mode, 'token_saver');
});

test('clearRemGraphAvailabilityCache is idempotent', () => {
  clearRemGraphAvailabilityCache();
  assert.doesNotThrow(() => clearRemGraphAvailabilityCache());
});

test('probeRemGraphAvailability runs with mocked fs/env', () => {
  const res = probeRemGraphAvailability({
    cwd: '/nonexistent',
    homeDir: '/nonexistent',
    env: { PATH: '' },
    fsMod: {
      existsSync: () => false,
      statSync: () => ({ isFile: () => false })
    }
  });
  assert.strictEqual(res.available, false);
  assert.strictEqual(res.hasBinary, false);
  assert.strictEqual(res.hasMcp, false);
  assert.strictEqual(res.reason, 'REMGRAPH_NOT_INSTALLED');
});

test('ContextOptimizerRegistry basic registration and resolution', () => {
  const registry = new ContextOptimizerRegistry();
  assert.strictEqual(registry.has('rem-graph'), true);
  assert.strictEqual(registry.has('none'), true);

  const custom = registry.register({
    id: 'custom-ai',
    label: 'Custom AI',
    modes: ['token_saver'],
    description: 'Custom adapter'
  });
  assert.strictEqual(custom.id, 'custom-ai');
  assert.strictEqual(registry.has('custom-ai'), true);

  const resolved = registry.resolveEffective({ enabled: true, provider: 'none' });
  assert.strictEqual(resolved.active, false);
  assert.strictEqual(resolved.provider, 'none');

  registry.unregister('custom-ai');
  assert.strictEqual(registry.has('custom-ai'), false);
});
