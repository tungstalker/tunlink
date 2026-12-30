import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ContextOptimizerRegistry,
  defaultContextOptimizerRegistry,
  OPTIMIZER_MODES,
  DEFAULT_CONTEXT_OPTIMIZER,
  EXTERNAL_INBOUND_CONTEXT_OPTIMIZER,
  normalizeContextOptimizerConfig,
  ProfileSettingsStore,
  EXTERNAL_INBOUND_PROFILE_SLUG,
  EXTERNAL_INBOUND_PROFILE_NAME,
  DEFAULT_PROFILE_SETTINGS,
  EXTERNAL_INBOUND_DEFAULTS,
  buildExternalInboundProfileDefinition,
  VALID_WORKFLOW_MODES,
  VALID_ENGINE_PREFERENCES,
} from '../src/routing/index.mjs';

import { McpMemoryProfileManager } from '../src/mcp-memory-profiles.mjs';
import { McpMemoryStore } from '../src/mcp-memory-store.mjs';

/* ──────────────────────────── helpers ──────────────────────────── */

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'psstore-test-'));
}

function makeStore(dir, registry) {
  return new ProfileSettingsStore({
    filePath: path.join(dir, 'profiles.json'),
    optimizerRegistry: registry,
  });
}

/* ═══════════════════════════════════════════════════════════════════
   SUITE 1 — Profile Settings Inheritance & Persistence
   ═══════════════════════════════════════════════════════════════════ */

describe('Suite 1 · Profile Settings Inheritance & Persistence', () => {
  let dir;
  let registry;

  beforeEach(() => {
    dir = tmpDir();
    registry = new ContextOptimizerRegistry();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /* ── constants ── */

  it('OPTIMIZER_MODES contains exactly token_saver and standard', () => {
    assert.deepEqual(OPTIMIZER_MODES, ['token_saver', 'standard']);
  });

  it('DEFAULT_CONTEXT_OPTIMIZER has correct shape', () => {
    assert.deepEqual(DEFAULT_CONTEXT_OPTIMIZER, {
      enabled: true,
      provider: 'rem-graph',
      mode: 'token_saver',
    });
  });

  it('EXTERNAL_INBOUND_CONTEXT_OPTIMIZER has correct shape', () => {
    assert.deepEqual(EXTERNAL_INBOUND_CONTEXT_OPTIMIZER, {
      enabled: false,
      provider: 'none',
      mode: 'standard',
    });
  });

  it('DEFAULT_PROFILE_SETTINGS contains all expected keys', () => {
    assert.equal(DEFAULT_PROFILE_SETTINGS.workflow_mode, 'auto');
    assert.equal(DEFAULT_PROFILE_SETTINGS.engine_preference, 'auto');
    assert.equal(DEFAULT_PROFILE_SETTINGS.swarm_shield_strict, false);
    assert.equal(DEFAULT_PROFILE_SETTINGS.owner_dev_mode, false);
    assert.deepEqual(DEFAULT_PROFILE_SETTINGS.context_optimizer, DEFAULT_CONTEXT_OPTIMIZER);
    assert.deepEqual(DEFAULT_PROFILE_SETTINGS.orchestrator_brain, {
      mode: 'auto',
      manual_node_id: '',
      manual_model_id: '',
      manual_engine: '',
    });
  });

  it('EXTERNAL_INBOUND_DEFAULTS has swarm_shield_strict true and optimizer disabled', () => {
    assert.equal(EXTERNAL_INBOUND_DEFAULTS.swarm_shield_strict, true);
    assert.equal(EXTERNAL_INBOUND_DEFAULTS.owner_dev_mode, false);
    assert.equal(EXTERNAL_INBOUND_DEFAULTS.workflow_mode, 'auto');
    assert.equal(EXTERNAL_INBOUND_DEFAULTS.engine_preference, 'auto');
    assert.deepEqual(EXTERNAL_INBOUND_DEFAULTS.context_optimizer, EXTERNAL_INBOUND_CONTEXT_OPTIMIZER);
  });

  it('EXTERNAL_INBOUND_PROFILE_SLUG and NAME are correct', () => {
    assert.equal(EXTERNAL_INBOUND_PROFILE_SLUG, 'external-inbound');
    assert.equal(EXTERNAL_INBOUND_PROFILE_NAME, 'External Inbound · API/Liên minh');
  });

  it('VALID_WORKFLOW_MODES and VALID_ENGINE_PREFERENCES are correct', () => {
    assert.deepEqual(VALID_WORKFLOW_MODES, [
      'auto', 'gpu-vram-first', 'resource-saver', 'quality-first', 'cloud-first', 'speed-first',
    ]);
    assert.deepEqual(VALID_ENGINE_PREFERENCES, ['auto', 'builtin_first', 'external_first']);
  });

  /* ── normalizeContextOptimizerConfig ── */

  it('normalizeContextOptimizerConfig merges partial config with fallback', () => {
    const result = normalizeContextOptimizerConfig({ mode: 'standard' }, DEFAULT_CONTEXT_OPTIMIZER);
    assert.equal(result.mode, 'standard');
    assert.equal(result.provider, 'rem-graph');
    assert.equal(result.enabled, true);
  });

  it('normalizeContextOptimizerConfig returns fallback when raw is null', () => {
    const result = normalizeContextOptimizerConfig(null, DEFAULT_CONTEXT_OPTIMIZER);
    assert.deepEqual(result, DEFAULT_CONTEXT_OPTIMIZER);
  });

  /* ── buildExternalInboundProfileDefinition ── */

  it('buildExternalInboundProfileDefinition returns correct structure', () => {
    const nowIso = new Date().toISOString();
    const def = buildExternalInboundProfileDefinition(nowIso);
    assert.equal(def.slug, 'external-inbound');
    assert.equal(def.name, 'External Inbound · API/Liên minh');
    assert.ok(def.settings);
    assert.equal(def.settings.swarm_shield_strict, true);
    assert.equal(def.settings.owner_dev_mode, false);
    assert.deepEqual(def.settings.context_optimizer, EXTERNAL_INBOUND_CONTEXT_OPTIMIZER);
  });

  /* ── inheritance ── */

  it('custom profile inherits unset fields from default', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('dev-x', { workflow_mode: 'speed-first' });

    const settings = store.getSettings('dev-x');
    assert.equal(settings.workflow_mode, 'speed-first');
    // inherited from default
    assert.equal(settings.engine_preference, 'auto');
    assert.equal(settings.swarm_shield_strict, false);
    assert.equal(settings.owner_dev_mode, false);
  });

  it('partial override persists across new instance reload', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('dev-x', {
      workflow_mode: 'quality-first',
      orchestrator_brain: { mode: 'manual', manual_node_id: 'node-1', manual_model_id: '', manual_engine: '' },
    });

    // reload from disk
    const store2 = makeStore(dir, registry);
    const settings = store2.getSettings('dev-x');
    assert.equal(settings.workflow_mode, 'quality-first');
    assert.equal(settings.orchestrator_brain.mode, 'manual');
    assert.equal(settings.orchestrator_brain.manual_node_id, 'node-1');
  });

  it('updating default propagates only to non-overridden fields', () => {
    const store = makeStore(dir, registry);

    // custom profile overrides workflow_mode
    store.updateSettings('dev-x', { workflow_mode: 'speed-first' });

    // update default engine_preference
    store.updateSettings('default', { engine_preference: 'external_first' });

    const settings = store.getSettings('dev-x');
    // overridden field stays
    assert.equal(settings.workflow_mode, 'speed-first');
    // non-overridden field picks up new default
    assert.equal(settings.engine_preference, 'external_first');
  });

  /* ── validation rejects invalid values ── */

  it('rejects invalid orchestrator_brain.mode', () => {
    const store = makeStore(dir, registry);
    const result = store.updateSettings('dev-x', {
      orchestrator_brain: { mode: 'turbo', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.equal(result.code, 'INVALID_PROFILE_SETTING');
  });

  it('rejects invalid workflow_mode', () => {
    const store = makeStore(dir, registry);
    const result = store.updateSettings('dev-x', { workflow_mode: 'turbo' });
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.equal(result.code, 'INVALID_PROFILE_SETTING');
  });

  it('rejects invalid engine_preference', () => {
    const store = makeStore(dir, registry);
    const result = store.updateSettings('dev-x', { engine_preference: 'turbo' });
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.equal(result.code, 'INVALID_PROFILE_SETTING');
  });

  it('rejects invalid context_optimizer.mode', () => {
    const store = makeStore(dir, registry);
    const result = store.updateSettings('dev-x', {
      context_optimizer: { enabled: true, provider: 'rem-graph', mode: 'turbo' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.equal(result.code, 'INVALID_PROFILE_SETTING');
  });

  it('updateSettings returns ok with correct shape on success', () => {
    const store = makeStore(dir, registry);
    const result = store.updateSettings('dev-x', { workflow_mode: 'auto' });
    assert.equal(result.ok, true);
    assert.equal(result.profile_id, 'dev-x');
    assert.ok(result.overrides);
    assert.ok(result.settings);
    assert.ok(result.effective);
  });

  it('getRawOverrides returns only the overrides, not merged defaults', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('dev-x', { workflow_mode: 'speed-first' });
    const raw = store.getRawOverrides('dev-x');
    assert.equal(raw.workflow_mode, 'speed-first');
    // engine_preference was not overridden, should not appear
    assert.equal(raw.engine_preference, undefined);
  });

  it('listAll returns all known profiles', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('dev-x', { workflow_mode: 'auto' });
    const all = store.listAll();
    assert.equal(typeof all, 'object');
    assert.ok(all !== null && !Array.isArray(all));
    const ids = Object.keys(all);
    assert.ok(ids.includes('default'));
    assert.ok(ids.includes('external-inbound'));
    assert.ok(ids.includes('dev-x'));
  });
});

/* ═══════════════════════════════════════════════════════════════════
   SUITE 2 — External Inbound Isolation
   ═══════════════════════════════════════════════════════════════════ */

describe('Suite 2 · External Inbound Isolation', () => {
  let dir;
  let registry;

  beforeEach(() => {
    dir = tmpdir();
    registry = new ContextOptimizerRegistry();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function tmpdir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'ext-inbound-test-'));
  }

  /* ── external-inbound defaults ── */

  it('external-inbound has swarm_shield_strict true, owner_dev_mode false, optimizer disabled', () => {
    const store = makeStore(dir, registry);
    const settings = store.getSettings('external-inbound');
    assert.equal(settings.swarm_shield_strict, true);
    assert.equal(settings.owner_dev_mode, false);
    assert.equal(settings.context_optimizer.enabled, false);
    assert.equal(settings.context_optimizer.provider, 'none');
    assert.equal(settings.context_optimizer.mode, 'standard');
  });

  it('zero leakage when default changes', () => {
    const store = makeStore(dir, registry);

    // change default workflow_mode
    store.updateSettings('default', { workflow_mode: 'quality-first' });

    const ext = store.getSettings('external-inbound');
    // external-inbound should still use its own defaults, not the new default
    assert.equal(ext.workflow_mode, 'auto');
    assert.equal(ext.swarm_shield_strict, true);
  });

  /* ── resolveExternalInboundProfile ── */

  it('world-api with no keyProfile resolves to external-inbound', () => {
    const store = makeStore(dir, registry);
    const result = store.resolveExternalInboundProfile({ source: 'world-api' });
    assert.equal(result.profileId, 'external-inbound');
    assert.equal(result.isExternalInbound, true);
    assert.equal(result.lockMemoryProfile, true);
    assert.equal(result.policy.owner_dev_mode, false);
    assert.equal(result.policy.swarm_shield_strict, true);
    assert.equal(result.policy.allow_internal_code_graph, false);
  });

  it('world-api with explicit keyProfile uses that profile', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('partner-a', { workflow_mode: 'speed-first' });
    const result = store.resolveExternalInboundProfile({ source: 'world-api', keyProfile: 'partner-a' });
    assert.equal(result.profileId, 'partner-a');
    assert.equal(result.isExternalInbound, false);
  });

  it('v1 with no keyProfile resolves to external-inbound', () => {
    const store = makeStore(dir, registry);
    const result = store.resolveExternalInboundProfile({ source: 'v1' });
    assert.equal(result.profileId, 'external-inbound');
    assert.equal(result.isExternalInbound, true);
  });

  it('v1 with explicit keyProfile uses that profile', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('partner-a', { workflow_mode: 'auto' });
    const result = store.resolveExternalInboundProfile({ source: 'v1', keyProfile: 'partner-a' });
    assert.equal(result.profileId, 'partner-a');
    assert.equal(result.isExternalInbound, false);
  });

  it('alliance always forces external-inbound even when keyProfile is provided', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('partner-a', { workflow_mode: 'speed-first' });
    const result = store.resolveExternalInboundProfile({ source: 'alliance', keyProfile: 'partner-a' });
    assert.equal(result.profileId, 'external-inbound');
    assert.equal(result.isExternalInbound, true);
    assert.equal(result.lockMemoryProfile, true);
  });

  it('friend-group always forces external-inbound even when keyProfile is provided', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('partner-a', { workflow_mode: 'speed-first' });
    const result = store.resolveExternalInboundProfile({ source: 'friend-group', keyProfile: 'partner-a' });
    assert.equal(result.profileId, 'external-inbound');
    assert.equal(result.isExternalInbound, true);
    assert.equal(result.lockMemoryProfile, true);
  });

  /* ── deleteSettings protection ── */

  it('deleteSettings("external-inbound") returns SYSTEM_PROFILE_PROTECTED', () => {
    const store = makeStore(dir, registry);
    const result = store.deleteSettings('external-inbound');
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.equal(result.code, 'SYSTEM_PROFILE_PROTECTED');
  });

  it('deleteSettings("default") returns SYSTEM_PROFILE_PROTECTED', () => {
    const store = makeStore(dir, registry);
    const result = store.deleteSettings('default');
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.equal(result.code, 'SYSTEM_PROFILE_PROTECTED');
  });

  it('deleteSettings on custom profile succeeds', () => {
    const store = makeStore(dir, registry);
    store.updateSettings('dev-x', { workflow_mode: 'auto' });
    const result = store.deleteSettings('dev-x');
    assert.equal(result.ok, true);
  });

  /* ── McpMemoryProfileManager integration ── */

  describe('McpMemoryProfileManager', () => {
    let memDir;
    let manager;
    let memStore;

    before(async () => {
      memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-mem-test-'));
      memStore = new McpMemoryStore({ dbPath: path.join(memDir, 'memory.db') });
      manager = new McpMemoryProfileManager({ dataDir: memDir, sharedStore: memStore });
    });

    after(async () => {
      await manager.closeAll();
      fs.rmSync(memDir, { recursive: true, force: true });
    });

    it('listProfiles includes default and external-inbound as system profiles', () => {
      const profiles = manager.listProfiles();
      assert.ok(Array.isArray(profiles));

      const defaultP = profiles.find((p) => p.id === 'default' || p.slug === 'default' || p.name === 'default');
      const extP = profiles.find((p) => p.id === 'external-inbound' || p.slug === 'external-inbound');

      assert.ok(defaultP, 'default profile should exist');
      assert.ok(extP, 'external-inbound profile should exist');
      assert.equal(extP.isSystem, true);
      assert.equal(extP.name, 'External Inbound · API/Liên minh');
    });

    it('deleteProfile("external-inbound") rejects with MEMORY_PROFILE_PROTECTED', async () => {
      let caught;
      try {
        await manager.deleteProfile('external-inbound');
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, 'should have thrown');
      assert.equal(caught.code, 'MEMORY_PROFILE_PROTECTED');
    });

    it('deleteProfile on custom profile succeeds', async () => {
      // create a custom profile first
      manager.upsertProfile({ slug: 'temp-custom', name: 'Temp Custom' });
      await manager.deleteProfile('temp-custom');
      const profiles = manager.listProfiles();
      const found = profiles.find((p) => p.id === 'temp-custom' || p.slug === 'temp-custom');
      assert.equal(found, undefined);
    });
  });
});

/* ═══════════════════════════════════════════════════════════════════
   SUITE 3 — Context Optimizer Toggle & Registry
   ═══════════════════════════════════════════════════════════════════ */

describe('Suite 3 · Context Optimizer Toggle & Registry', () => {
  let registry;

  beforeEach(() => {
    registry = new ContextOptimizerRegistry();
  });

  /* ── rem-graph enabled ── */

  it('rem-graph enabled → active: true, label "RemGraph · Bật"', () => {
    registry.register({
      id: 'rem-graph',
      label: 'RemGraph',
      modes: ['token_saver', 'standard'],
      description: 'Graph-based context optimizer',
      optimize: (ctx) => ctx,
    });

    const result = registry.resolveEffective(
      {
        enabled: true,
        provider: 'rem-graph',
        mode: 'token_saver',
      },
      { remGraphAvailable: true }
    );

    assert.equal(result.active, true);
    assert.equal(result.enabled, true);
    assert.equal(result.provider, 'rem-graph');
    assert.equal(result.mode, 'token_saver');
    assert.equal(result.label, 'RemGraph · Bật');
    assert.ok(result.adapter);
  });

  /* ── disabled or provider none ── */

  it('enabled: false → active: false, label "Tắt"', () => {
    const result = registry.resolveEffective({
      enabled: false,
      provider: 'rem-graph',
      mode: 'standard',
    });

    assert.equal(result.active, false);
    assert.equal(result.label, 'Tắt');
  });

  it('provider: "none" → active: false, label "Tắt"', () => {
    const result = registry.resolveEffective({
      enabled: true,
      provider: 'none',
      mode: 'standard',
    });

    assert.equal(result.active, false);
    assert.equal(result.label, 'Tắt');
  });

  /* ── mode switch ── */

  it('mode switch token_saver ↔ standard works', () => {
    registry.register({
      id: 'rem-graph',
      label: 'RemGraph',
      modes: ['token_saver', 'standard'],
      description: 'Graph-based context optimizer',
      optimize: (ctx) => ctx,
    });

    const r1 = registry.resolveEffective({ enabled: true, provider: 'rem-graph', mode: 'token_saver' }, { remGraphAvailable: true });
    assert.equal(r1.mode, 'token_saver');
    assert.equal(r1.active, true);

    const r2 = registry.resolveEffective({ enabled: true, provider: 'rem-graph', mode: 'standard' }, { remGraphAvailable: true });
    assert.equal(r2.mode, 'standard');
    assert.equal(r2.active, true);
  });

  /* ── allowInternalGraph: false ── */

  it('allowInternalGraph: false forces active: false, provider: "none", label "Tắt"', () => {
    registry.register({
      id: 'rem-graph',
      label: 'RemGraph',
      modes: ['token_saver', 'standard'],
      description: 'Graph-based context optimizer',
      optimize: (ctx) => ctx,
    });

    const result = registry.resolveEffective(
      { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
      { allowInternalGraph: false },
    );

    assert.equal(result.active, false);
    assert.equal(result.provider, 'none');
    assert.equal(result.label, 'Tắt');
  });

  /* ── custom adapter register / resolveEffective / unregister ── */

  it('custom adapter can be registered and resolved', () => {
    const customAdapter = {
      id: 'custom-opt',
      label: 'CustomOpt',
      modes: ['token_saver'],
      description: 'Custom adapter',
      optimize: (ctx) => ({ ...ctx, optimized: true }),
    };

    registry.register(customAdapter);
    assert.equal(registry.has('custom-opt'), true);

    const resolved = registry.resolveEffective({
      enabled: true,
      provider: 'custom-opt',
      mode: 'token_saver',
    });

    assert.equal(resolved.active, true);
    assert.equal(resolved.provider, 'custom-opt');
    assert.equal(resolved.label, 'CustomOpt · Bật');
  });

  it('unregister removes adapter', () => {
    registry.register({
      id: 'temp-adapter',
      label: 'Temp',
      modes: ['standard'],
      description: 'Temporary',
      optimize: (ctx) => ctx,
    });

    assert.equal(registry.has('temp-adapter'), true);
    registry.unregister('temp-adapter');
    assert.equal(registry.has('temp-adapter'), false);
  });

  it('cannot unregister "none"', () => {
    const result = registry.unregister('none');
    assert.equal(result, false);
  });

  it('get returns the registered adapter', () => {
    const adapter = {
      id: 'rem-graph',
      label: 'RemGraph',
      modes: ['token_saver', 'standard'],
      description: 'Graph-based',
      optimize: (ctx) => ctx,
    };
    registry.register(adapter);
    const got = registry.get('rem-graph');
    assert.equal(got.id, 'rem-graph');
    assert.equal(got.label, 'RemGraph');
  });

  it('list returns all registered adapters', () => {
    registry.register({
      id: 'a-adapter',
      label: 'A',
      modes: ['standard'],
      description: 'Adapter A',
      optimize: (ctx) => ctx,
    });
    registry.register({
      id: 'b-adapter',
      label: 'B',
      modes: ['token_saver'],
      description: 'Adapter B',
      optimize: (ctx) => ctx,
    });

    const list = registry.list();
    assert.ok(Array.isArray(list));
    assert.ok(list.length >= 2);
    const ids = list.map((a) => a.id);
    assert.ok(ids.includes('a-adapter'));
    assert.ok(ids.includes('b-adapter'));
  });

  /* ── defaultContextOptimizerRegistry ── */

  it('defaultContextOptimizerRegistry is a ContextOptimizerRegistry instance', () => {
    assert.ok(defaultContextOptimizerRegistry instanceof ContextOptimizerRegistry);
  });

  it('defaultContextOptimizerRegistry has rem-graph registered', () => {
    assert.equal(defaultContextOptimizerRegistry.has('rem-graph'), true);
  });

  it('defaultContextOptimizerRegistry resolves rem-graph correctly', () => {
    const result = defaultContextOptimizerRegistry.resolveEffective(
      {
        enabled: true,
        provider: 'rem-graph',
        mode: 'token_saver',
      },
      { remGraphAvailable: true }
    );
    assert.equal(result.active, true);
    assert.equal(result.label, 'RemGraph · Bật');
  });

  it('resolveEffective with missing config returns inactive', () => {
    const result = registry.resolveEffective({
      enabled: false,
      provider: 'none',
      mode: 'standard',
    });
    assert.equal(result.active, false);
    assert.equal(result.label, 'Tắt');
  });
});
