import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ContextOptimizerRegistry,
  normalizeContextOptimizerConfig,
  normalizeOptimizerProviderId,
  isRemGraphProvider,
  clearRemGraphAvailabilityCache,
  OPTIMIZER_MODES,
  DEFAULT_CONTEXT_OPTIMIZER,
  EXTERNAL_INBOUND_CONTEXT_OPTIMIZER,
  defaultContextOptimizerRegistry
} from '../../src/routing/context-optimizer-registry.mjs';

// ── normalizeOptimizerProviderId ──────────────────────────────────────

test('normalizeOptimizerProviderId strips special chars and lowercases', () => {
  assert.equal(normalizeOptimizerProviderId('Rem-Graph'), 'rem-graph');
  assert.equal(normalizeOptimizerProviderId('remgraph'), 'rem-graph');
  assert.equal(normalizeOptimizerProviderId('  My Provider  '), 'myprovider');
  assert.equal(normalizeOptimizerProviderId(''), 'rem-graph');
  assert.equal(normalizeOptimizerProviderId(null), 'rem-graph');
  assert.equal(normalizeOptimizerProviderId(undefined, 'custom'), 'custom');
});

test('normalizeOptimizerProviderId truncates to 48 chars', () => {
  const long = 'a'.repeat(60);
  assert.equal(normalizeOptimizerProviderId(long).length, 48);
});

// ── isRemGraphProvider ───────────────────────────────────────────────

test('isRemGraphProvider matches rem-graph and remgraph variants', () => {
  assert.equal(isRemGraphProvider('rem-graph'), true);
  assert.equal(isRemGraphProvider('remgraph'), true);
  assert.equal(isRemGraphProvider('Rem-Graph'), true);
  assert.equal(isRemGraphProvider('none'), false);
  assert.equal(isRemGraphProvider(''), false);
  assert.equal(isRemGraphProvider(null), false);
});

// ── normalizeContextOptimizerConfig ──────────────────────────────────

test('normalizeContextOptimizerConfig returns defaults for null/undefined input', () => {
  const res = normalizeContextOptimizerConfig(null);
  assert.equal(res.enabled, true);
  assert.equal(res.provider, 'rem-graph');
  assert.equal(res.mode, 'token_saver');

  const res2 = normalizeContextOptimizerConfig(undefined);
  assert.equal(res2.enabled, true);
  assert.equal(res2.provider, 'rem-graph');
  assert.equal(res2.mode, 'token_saver');
});

test('normalizeContextOptimizerConfig returns defaults for array input', () => {
  const res = normalizeContextOptimizerConfig([]);
  assert.equal(res.enabled, true);
  assert.equal(res.provider, 'rem-graph');
  assert.equal(res.mode, 'token_saver');
});

test('normalizeContextOptimizerConfig respects explicit provider and mode', () => {
  const res = normalizeContextOptimizerConfig({ provider: 'none', mode: 'standard', enabled: false });
  assert.equal(res.enabled, false);
  assert.equal(res.provider, 'none');
  assert.equal(res.mode, 'standard');
});

test('normalizeContextOptimizerConfig falls back for invalid mode', () => {
  const res = normalizeContextOptimizerConfig({ mode: 'turbo' });
  assert.equal(res.mode, 'token_saver');
});

test('normalizeContextOptimizerConfig uses custom fallback object', () => {
  const custom = { enabled: false, provider: 'none', mode: 'standard' };
  const res = normalizeContextOptimizerConfig(null, custom);
  assert.equal(res.enabled, false);
  assert.equal(res.provider, 'none');
  assert.equal(res.mode, 'standard');
});

// ── ContextOptimizerRegistry basics ──────────────────────────────────

test('ContextOptimizerRegistry has built-in rem-graph and none adapters', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  assert.equal(reg.has('rem-graph'), true);
  assert.equal(reg.has('none'), true);
  assert.equal(reg.has('nonexistent'), false);
});

test('ContextOptimizerRegistry get() returns null for unknown provider', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  assert.equal(reg.get('non-existent-optimizer-id-999'), null);
});

test('ContextOptimizerRegistry get() returns null for null/undefined id', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  assert.equal(reg.get(null), null);
  assert.equal(reg.get(undefined), null);
});

test('ContextOptimizerRegistry register() rejects non-object adapter', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  assert.throws(() => reg.register(null), /must be an object/);
  assert.throws(() => reg.register('string'), /must be an object/);
  assert.throws(() => reg.register({}), /requires a valid id/);
});

test('ContextOptimizerRegistry register() and unregister() work correctly', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  reg.register({ id: 'custom-provider', label: 'Custom', modes: ['standard'] });
  assert.equal(reg.has('custom-provider'), true);
  assert.equal(reg.get('custom-provider').label, 'Custom');
  assert.equal(reg.unregister('custom-provider'), true);
  assert.equal(reg.has('custom-provider'), false);
});

test('ContextOptimizerRegistry unregister() refuses to remove none', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  assert.equal(reg.unregister('none'), false);
  assert.equal(reg.has('none'), true);
});

test('ContextOptimizerRegistry list() returns all registered adapters', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  const list = reg.list();
  assert.ok(Array.isArray(list));
  assert.ok(list.length >= 2);
  const ids = list.map((a) => a.id);
  assert.ok(ids.includes('rem-graph'));
  assert.ok(ids.includes('none'));
});

test('ContextOptimizerRegistry constructor skips invalid initial adapters', () => {
  const reg = new ContextOptimizerRegistry([null, 'bad', { id: 'valid-extra', label: 'Extra' }], {
    probeRemGraphFn: () => ({ available: false })
  });
  assert.equal(reg.has('valid-extra'), true);
  assert.equal(reg.has('rem-graph'), true);
  assert.equal(reg.has('none'), true);
});

// ── resolveEffective ─────────────────────────────────────────────────

test('resolveEffective returns inactive when provider is none', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  const result = reg.resolveEffective({ enabled: true, provider: 'none', mode: 'standard' });
  assert.equal(result.active, false);
  assert.equal(result.enabled, false);
  assert.equal(result.provider, 'none');
});

test('resolveEffective returns inactive when config is disabled', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  const result = reg.resolveEffective({ enabled: false, provider: 'rem-graph', mode: 'token_saver' });
  assert.equal(result.active, false);
  assert.equal(result.enabled, false);
});

test('resolveEffective falls back to none when rem-graph unavailable', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { logger: { warn: () => {} } }
  );
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
  assert.equal(result.fallbackReason, 'REMGRAPH_NOT_INSTALLED');
  assert.ok(result.warning);
});

test('resolveEffective returns active when rem-graph is available', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: true }) });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { logger: { warn: () => {} } }
  );
  assert.equal(result.active, true);
  assert.equal(result.enabled, true);
  assert.equal(result.provider, 'rem-graph');
  assert.equal(result.mode, 'token_saver');
  assert.ok(result.adapter);
  assert.equal(result.adapter.id, 'rem-graph');
});

test('resolveEffective respects allowInternalGraph=false', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: true }) });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { allowInternalGraph: false, logger: { warn: () => {} } }
  );
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
});

test('resolveEffective uses remGraphAvailable boolean override', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: true }) });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { remGraphAvailable: false, logger: { warn: () => {} } }
  );
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
  assert.equal(result.fallbackReason, 'REMGRAPH_NOT_INSTALLED');
});

test('resolveEffective uses per-call probeRemGraphFn override', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { probeRemGraphFn: () => ({ available: true }), logger: { warn: () => {} } }
  );
  assert.equal(result.active, true);
  assert.equal(result.provider, 'rem-graph');
});

// ── exported constants and default registry ──────────────────────────

test('OPTIMIZER_MODES is frozen and contains expected values', () => {
  assert.ok(Array.isArray(OPTIMIZER_MODES));
  assert.ok(OPTIMIZER_MODES.includes('token_saver'));
  assert.ok(OPTIMIZER_MODES.includes('standard'));
  assert.equal(Object.isFrozen(OPTIMIZER_MODES), true);
});

test('DEFAULT_CONTEXT_OPTIMIZER has correct shape', () => {
  assert.equal(DEFAULT_CONTEXT_OPTIMIZER.enabled, true);
  assert.equal(DEFAULT_CONTEXT_OPTIMIZER.provider, 'rem-graph');
  assert.equal(DEFAULT_CONTEXT_OPTIMIZER.mode, 'token_saver');
});

test('EXTERNAL_INBOUND_CONTEXT_OPTIMIZER has correct shape', () => {
  assert.equal(EXTERNAL_INBOUND_CONTEXT_OPTIMIZER.enabled, false);
  assert.equal(EXTERNAL_INBOUND_CONTEXT_OPTIMIZER.provider, 'none');
  assert.equal(EXTERNAL_INBOUND_CONTEXT_OPTIMIZER.mode, 'standard');
});

test('defaultContextOptimizerRegistry is a ContextOptimizerRegistry instance', () => {
  assert.ok(defaultContextOptimizerRegistry instanceof ContextOptimizerRegistry);
  assert.equal(defaultContextOptimizerRegistry.has('rem-graph'), true);
  assert.equal(defaultContextOptimizerRegistry.has('none'), true);
});

test('clearRemGraphAvailabilityCache does not throw', () => {
  assert.doesNotThrow(() => clearRemGraphAvailabilityCache());
});

// ── Robust fallback edge cases & resilience ──────────────────────────

test('ContextOptimizerRegistry robustly handles invalid/null config objects in resolveEffective', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  const result = reg.resolveEffective(null, { logger: { warn: () => {} } });
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
  assert.equal(result.fallbackReason, 'REMGRAPH_NOT_INSTALLED');
});

test('ContextOptimizerRegistry handles custom providers with fallback robustness', () => {
  const reg = new ContextOptimizerRegistry([], { probeRemGraphFn: () => ({ available: false }) });
  reg.register({ id: 'fallback-test', label: 'Fallback Test', modes: ['token_saver'] });
  const result = reg.resolveEffective({ enabled: true, provider: 'fallback-test', mode: 'token_saver' });
  assert.equal(result.active, true);
  assert.equal(result.provider, 'fallback-test');
});

test('ContextOptimizerRegistry resolveEffective handles probeRemGraphFn throwing gracefully', () => {
  const reg = new ContextOptimizerRegistry([], {
    probeRemGraphFn: () => {
      throw new Error('probe crashed');
    }
  });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { logger: { warn: () => {} } }
  );
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
  assert.equal(result.fallbackReason, 'HEALTH_MONITOR_FAIL: probe crashed');
  assert.ok(result.warning);
});

test('ContextOptimizerRegistry resolveEffective handles peer_not_found gracefully', () => {
  const reg = new ContextOptimizerRegistry();
  const throwingProbe = () => {
    throw new Error('peer_not_found: remote peer node disconnected');
  };
  const res = reg.resolveEffective({ enabled: true, provider: 'rem-graph' }, {
    probeRemGraphFn: throwingProbe,
    logger: { warn: () => {} }
  });
  assert.equal(res.active, true);
  assert.equal(res.provider, 'rem-graph');
});

test('ContextOptimizerRegistry resolveEffective handles HEALTH_MONITOR_FAIL error code gracefully', () => {
  const reg = new ContextOptimizerRegistry();
  const throwingProbe = () => {
    const err = new Error('health monitor timeout');
    err.code = 'HEALTH_MONITOR_FAIL';
    throw err;
  };
  const res = reg.resolveEffective({ enabled: true, provider: 'rem-graph' }, {
    probeRemGraphFn: throwingProbe,
    logger: { warn: () => {} }
  });
  assert.equal(res.active, true);
  assert.equal(res.provider, 'rem-graph');
});

test('ContextOptimizerRegistry resolveEffective handles peer_not_found gracefully', () => {
  const reg = new ContextOptimizerRegistry();
  const throwingProbe = () => {
    throw new Error('peer_not_found: remote peer node disconnected');
  };
  const res = reg.resolveEffective({ enabled: true, provider: 'rem-graph' }, {
    probeRemGraphFn: throwingProbe,
    logger: { warn: () => {} }
  });
  assert.equal(res.active, true);
  assert.equal(res.provider, 'rem-graph');
});

test('ContextOptimizerRegistry resolveEffective handles HEALTH_MONITOR_FAIL error code gracefully', () => {
  const reg = new ContextOptimizerRegistry();
  const throwingProbe = () => {
    const err = new Error('health monitor timeout');
    err.code = 'HEALTH_MONITOR_FAIL';
    throw err;
  };
  const res = reg.resolveEffective({ enabled: true, provider: 'rem-graph' }, {
    probeRemGraphFn: throwingProbe,
    logger: { warn: () => {} }
  });
  assert.equal(res.active, true);
  assert.equal(res.provider, 'rem-graph');
});

// ── Rem-graph fallback and malformed config resilience tests ────────────────

test('ContextOptimizerRegistry handles malformed and incomplete rem-graph configuration safely', () => {
  const reg = new ContextOptimizerRegistry([], {
    probeRemGraphFn: () => ({ available: false, reason: 'MALFORMED_ENDPOINT_OR_BINARY' })
  });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
    { logger: { warn: () => {} } }
  );
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
  assert.equal(result.fallbackReason, 'MALFORMED_ENDPOINT_OR_BINARY');
  assert.ok(result.warning);
});

test('ContextOptimizerRegistry handles missing rem-graph executable with clean fallback to none', () => {
  const reg = new ContextOptimizerRegistry([], {
    probeRemGraphFn: () => ({ available: false, reason: 'REMGRAPH_NOT_INSTALLED' })
  });
  const result = reg.resolveEffective(
    { enabled: true, provider: 'remgraph', mode: 'standard' },
    { logger: { warn: () => {} } }
  );
  assert.equal(result.active, false);
  assert.equal(result.provider, 'none');
  assert.equal(result.fallbackReason, 'REMGRAPH_NOT_INSTALLED');
});
