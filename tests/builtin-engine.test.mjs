import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

// ─── Mock infrastructure ──────────────────────────────────────────────────────

class MockChildProcess extends EventEmitter {
  constructor() {
    super();
    this.pid = 4321;
    this.killed = [];
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this._exited = false;
  }

  kill(sig) {
    this.killed.push(sig);
    if (sig === 'SIGTERM' || sig === 'SIGKILL') {
      this._exited = true;
      queueMicrotask(() => this.emit('exit', 0, sig));
    }
  }
}

// ─── Imports from the module under test ───────────────────────────────────────

import {
  BUILTIN_ENGINE_ID,
  DEFAULT_BUILTIN_HOST,
  DEFAULT_BUILTIN_PORT,
  SPECIALIZED_ENGINES,
  ENGINE_PREFERENCE_MODES,
  resolveBuiltinBinaryPath,
  detectBuiltinBackend,
  detectMacMlxAdapter,
  validateBuiltinModelPath,
  buildLlamaServerArgs,
  selectPreferredEngine,
  BuiltinEngineManager,
  clearShieldAuditLog,
} from '../src/runtime/index.mjs';

import {
  SAFE_ENGINE_ALLOWLIST,
  selectProvisionEngine,
  microSmokeTest,
} from '../src/evolution/index.mjs';

// ─── Helpers ───────────────────────────────────────────────────────────────────

const STORAGE = [{ mount: '/mnt/models', allow_models: true }];
const ALLOWED_ROOTS = ['/mnt/models'];
const MODEL = '/mnt/models/qwen.gguf';

function makeManager(overrides = {}) {
  const spawned = [];
  const spawnFn = (cmd, args, opts) => {
    const cp = new MockChildProcess();
    spawned.push({ cp, cmd, args, opts });
    return cp;
  };
  const mgr = new BuiltinEngineManager({
    spawnFn,
    platform: 'linux',
    arch: 'x86_64',
    binPath: '/usr/bin/llama-server',
    storage: STORAGE,
    allowedRoots: ALLOWED_ROOTS,
    stopGraceMs: 200,
    env: {},
    onSlotCrash: overrides.onSlotCrash ?? (() => {}),
    ...overrides,
  });
  return { mgr, spawned };
}

// ─── Suite 1: startSlot ───────────────────────────────────────────────────────

describe('startSlot', () => {
  it('spawns llama-server with correct array args and shell:false', () => {
    const { mgr, spawned } = makeManager();

    const result = mgr.startSlot({
      slotId: 'slot-1',
      modelPath: MODEL,
      port: 8080,
      host: '127.0.0.1',
    });

    assert.equal(result.ok, true);
    assert.equal(result.slotId, 'slot-1');
    assert.equal(result.pid, 4321);
    assert.equal(result.host, '127.0.0.1');
    assert.equal(result.port, 8080);
    assert.equal(result.baseUrl, 'http://127.0.0.1:8080/v1');
    assert.equal(result.status, 'running');

    assert.equal(spawned.length, 1);
    const { args, opts } = spawned[0];
    assert.ok(Array.isArray(args), 'args must be an array');
    assert.ok(args.includes('--flash-attn'));
    assert.ok(args.includes('--cache-type-k'));
    assert.ok(args.includes('q8_0'));
    assert.ok(args.includes('--cache-type-v'));
    assert.ok(args.includes('q8_0'));
    assert.ok(args.includes('--host'));
    assert.ok(args.includes('127.0.0.1'));
    assert.equal(opts.shell, false);
  });

  it('separates CUDA_VISIBLE_DEVICES across two slots', () => {
    const { mgr, spawned } = makeManager();

    mgr.startSlot({
      slotId: 'slot-a',
      modelPath: MODEL,
      port: 8081,
      host: '127.0.0.1',
      cudaVisible: '0',
    });

    mgr.startSlot({
      slotId: 'slot-b',
      modelPath: MODEL,
      port: 8082,
      host: '127.0.0.1',
      cudaVisible: '1',
    });

    assert.equal(spawned.length, 2);
    assert.equal(spawned[0].opts.env?.CUDA_VISIBLE_DEVICES, '0');
    assert.equal(spawned[1].opts.env?.CUDA_VISIBLE_DEVICES, '1');
  });
});

// ─── Suite 2: Security guards ─────────────────────────────────────────────────

describe('Security guards', () => {
  it('rejects non-loopback bind (0.0.0.0) with UNSAFE_PUBLIC_BIND', () => {
    const { mgr } = makeManager();

    const result = mgr.startSlot({
      slotId: 'slot-bad',
      modelPath: MODEL,
      port: 9090,
      host: '0.0.0.0',
    });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'UNSAFE_PUBLIC_BIND');
  });

  it('rejects model path outside allowed roots with PATH_OUTSIDE_ROOT', () => {
    const { mgr } = makeManager();

    const result = mgr.startSlot({
      slotId: 'slot-outside',
      modelPath: '/etc/passwd',
      port: 9091,
      host: '127.0.0.1',
    });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'PATH_OUTSIDE_ROOT');
  });

  it('rejects storage entry missing allow_models flag with NO_ALLOW_MODELS_ROOT', () => {
    const { mgr } = makeManager({
      storage: [{ mount: '/mnt/models' }],
      allowedRoots: [],
    });

    const result = mgr.startSlot({
      slotId: 'slot-noroot',
      modelPath: '/mnt/models/qwen.gguf',
      port: 9092,
      host: '127.0.0.1',
    });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'NO_ALLOW_MODELS_ROOT');
  });

  it('rejects sensitive path .tunlink', () => {
    const { mgr } = makeManager({
      storage: [{ mount: '/mnt/models', allow_models: true }],
      allowedRoots: ['/mnt/models'],
    });

    const result = mgr.startSlot({
      slotId: 'slot-sensitive',
      modelPath: '/mnt/models/.tunlink/secret.gguf',
      port: 9093,
      host: '127.0.0.1',
    });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'PATH_BLOCKED');
  });

  it('rejects sensitive path .env', () => {
    const { mgr } = makeManager({
      storage: [{ mount: '/mnt/models', allow_models: true }],
      allowedRoots: ['/mnt/models'],
    });

    const result = mgr.startSlot({
      slotId: 'slot-env',
      modelPath: '/mnt/models/.env',
      port: 9094,
      host: '127.0.0.1',
    });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'PATH_BLOCKED');
  });
});

// ─── Suite 3: stopSlot VRAM release ──────────────────────────────────────────

describe('stopSlot VRAM release', () => {
  it('sends SIGTERM and exits cleanly (forcedKill: false)', async () => {
    const { mgr, spawned } = makeManager();

    mgr.startSlot({
      slotId: 'slot-stop',
      modelPath: MODEL,
      port: 8080,
      host: '127.0.0.1',
    });

    const cp = spawned[0].cp;

    const result = await mgr.stopSlot('slot-stop', { graceMs: 200 });

    assert.equal(result.ok, true);
    assert.equal(result.slotId, 'slot-stop');
    assert.equal(result.forcedKill, false);
    assert.ok(cp.killed.includes('SIGTERM'));
  });

  it('escalates to SIGKILL after graceMs when process ignores SIGTERM (forcedKill: true)', async () => {
    const { mgr, spawned } = makeManager();

    mgr.startSlot({
      slotId: 'slot-hang',
      modelPath: MODEL,
      port: 8081,
      host: '127.0.0.1',
    });

    const cp = spawned[0].cp;

    // Simulate hung process: SIGTERM does not cause exit
    // Override kill to NOT emit 'exit' on SIGTERM
    const origKill = cp.kill.bind(cp);
    cp.kill = (sig) => {
      cp.killed.push(sig);
      // SIGTERM is ignored — process hangs
    };

    const result = await mgr.stopSlot('slot-hang', { graceMs: 50 });

    assert.equal(result.ok, true);
    assert.equal(result.forcedKill, true);
    assert.ok(cp.killed.includes('SIGTERM'), 'should have sent SIGTERM');
    assert.ok(cp.killed.includes('SIGKILL'), 'should have escalated to SIGKILL');
  });
});

// ─── Suite 4: Crash isolation ────────────────────────────────────────────────

describe('Crash isolation', () => {
  it('child error event does NOT throw or crash parent', () => {
    let crashCalled = false;
    const { mgr, spawned } = makeManager({
      onSlotCrash: () => { crashCalled = true; },
    });

    mgr.startSlot({
      slotId: 'slot-err',
      modelPath: MODEL,
      port: 8080,
      host: '127.0.0.1',
    });

    const cp = spawned[0].cp;

    // Emit error on child — should not propagate to parent
    assert.doesNotThrow(() => {
      cp.emit('error', new Error('spawn failure'));
    });

    const status = mgr.getSlotStatus('slot-err');
    assert.equal(status.status, 'crashed');
    assert.equal(crashCalled, true);
  });

  it('unexpected exit (code 1) transitions slot to crashed and invokes onSlotCrash', () => {
    let crashSlotId = null;
    const { mgr, spawned } = makeManager({
      onSlotCrash: (info) => { crashSlotId = info?.slotId ?? info; },
    });

    mgr.startSlot({
      slotId: 'slot-crash',
      modelPath: MODEL,
      port: 8082,
      host: '127.0.0.1',
    });

    const cp = spawned[0].cp;

    // Simulate unexpected exit
    cp.emit('exit', 1, null);

    const status = mgr.getSlotStatus('slot-crash');
    assert.equal(status.status, 'crashed');
    assert.equal(status.exitCode, 1);
    assert.equal(crashSlotId, 'slot-crash');
  });
});

// ─── Suite 5: Backends & macOS MLX adapter ───────────────────────────────────

describe('Backends & macOS MLX adapter', () => {
  describe('detectBuiltinBackend', () => {
    it('win32 with nvidia GPU returns cuda', () => {
      const result = detectBuiltinBackend({
        platform: 'win32',
        arch: 'x86_64',
        hasNvidiaGpu: true,
        hasVulkan: false,
      });
      assert.equal(result.backend, 'cuda');
    });

    it('win32 with vulkan returns vulkan', () => {
      const result = detectBuiltinBackend({
        platform: 'win32',
        arch: 'x86_64',
        hasNvidiaGpu: false,
        hasVulkan: true,
      });
      assert.equal(result.backend, 'vulkan');
    });

    it('win32 without GPU returns cpu', () => {
      const result = detectBuiltinBackend({
        platform: 'win32',
        arch: 'x86_64',
        hasNvidiaGpu: false,
        hasVulkan: false,
      });
      assert.equal(result.backend, 'cpu');
    });

    it('linux with nvidia GPU returns cuda', () => {
      const result = detectBuiltinBackend({
        platform: 'linux',
        arch: 'x86_64',
        hasNvidiaGpu: true,
        hasVulkan: false,
      });
      assert.equal(result.backend, 'cuda');
    });

    it('linux without GPU returns cpu', () => {
      const result = detectBuiltinBackend({
        platform: 'linux',
        arch: 'x86_64',
        hasNvidiaGpu: false,
        hasVulkan: false,
      });
      assert.equal(result.backend, 'cpu');
    });

    it('darwin returns metal backend', () => {
      const result = detectBuiltinBackend({
        platform: 'darwin',
        arch: 'arm64',
        hasNvidiaGpu: false,
        hasVulkan: false,
      });
      assert.equal(result.backend, 'metal');
      assert.equal(result.supportsMlx, true);
    });
  });

  describe('detectMacMlxAdapter', () => {
    it('finds splash/omlx/mlx on darwin', () => {
      const result = detectMacMlxAdapter({
        platform: 'darwin',
        detectedEngines: [{ type: 'splash', running: true, base_url: 'http://127.0.0.1:8000/v1', active_models: ['qwen'] }],
        listeningServices: [],
      });
      assert.equal(result.available, true);
      assert.equal(result.engine, 'splash');
      assert.deepEqual(result.activeModels, ['qwen']);
    });

    it('returns available: false on linux', () => {
      const result = detectMacMlxAdapter({
        platform: 'linux',
        detectedEngines: [{ type: 'splash', running: true }],
        listeningServices: [],
      });
      assert.equal(result.available, false);
    });
  });
});

// ─── Suite 6: 3-tier engine priority ─────────────────────────────────────────

describe('3-tier engine priority', () => {
  describe('selectPreferredEngine', () => {
    it('auto mode: specialized engines first, then tunlink-builtin, then ollama', () => {
      const result = selectPreferredEngine({
        platform: 'darwin',
        slotKind: 'unified_ram',
        detectedEngines: [{ type: 'splash', running: true, healthy: true }],
        availableEngines: ['splash', 'tunlink-builtin', 'ollama'],
        enginePreference: 'auto',
        hasBuiltinBinary: true,
        hasOllama: true,
        taskType: 'general',
      });
      assert.equal(result.selected, 'splash');
      assert.equal(result.tier, 'specialized');
      assert.ok(result.reason);
      assert.deepEqual(result.order, ['specialized', 'builtin', 'ollama']);
      assert.equal(result.preference, 'auto');
    });

    it('builtin_first mode: prefers tunlink-builtin over specialized', () => {
      const result = selectPreferredEngine({
        platform: 'linux',
        slotKind: 'cuda',
        detectedEngines: [{ type: 'comfyui', running: true, healthy: true }],
        availableEngines: ['comfyui', 'tunlink-builtin'],
        enginePreference: 'builtin_first',
        hasBuiltinBinary: true,
        hasOllama: false,
        taskType: 'general',
      });
      assert.equal(result.selected, 'tunlink-builtin');
      assert.equal(result.preference, 'builtin_first');
    });

    it('external_first mode: prefers specialized engines over builtin', () => {
      const result = selectPreferredEngine({
        platform: 'linux',
        slotKind: 'cuda',
        detectedEngines: [{ type: 'splash', running: true, healthy: true }],
        availableEngines: ['splash', 'tunlink-builtin'],
        enginePreference: 'external_first',
        hasBuiltinBinary: true,
        hasOllama: false,
        taskType: 'general',
      });
      assert.equal(result.selected, 'splash');
      assert.equal(result.preference, 'external_first');
    });

    it('clean machine without Ollama picks tunlink-builtin', () => {
      const result = selectPreferredEngine({
        platform: 'linux',
        slotKind: 'default',
        detectedEngines: [],
        availableEngines: [],
        enginePreference: 'auto',
        hasBuiltinBinary: true,
        hasOllama: false,
        taskType: 'chat',
      });
      assert.equal(result.selected, 'tunlink-builtin');
    });
  });

  describe('selectProvisionEngine', () => {
    it('auto mode with no specialized engines picks tunlink-builtin', () => {
      const result = selectProvisionEngine({
        platform: 'linux',
        slotKind: 'default',
        detectedEngines: [],
        availableEngines: [],
        enginePreference: 'auto',
        hasBuiltinBinary: true,
        hasOllama: false,
        taskType: 'chat',
      });
      assert.equal(result.selected, 'tunlink-builtin');
    });

    it('builtin_first mode always picks tunlink-builtin when binary exists', () => {
      const result = selectProvisionEngine({
        platform: 'linux',
        slotKind: 'default',
        detectedEngines: ['splash'],
        availableEngines: ['splash', 'tunlink-builtin'],
        enginePreference: 'builtin_first',
        hasBuiltinBinary: true,
        hasOllama: false,
        taskType: 'chat',
      });
      assert.equal(result.selected, 'tunlink-builtin');
    });

    it('external_first mode picks specialized over builtin', () => {
      const result = selectProvisionEngine({
        platform: 'linux',
        slotKind: 'cuda',
        detectedEngines: [{ type: 'splash', running: true, healthy: true }],
        availableEngines: ['splash', 'tunlink-builtin'],
        enginePreference: 'external_first',
        hasBuiltinBinary: true,
        hasOllama: false,
        taskType: 'general',
      });
      assert.equal(result.selected, 'splash');
    });
  });
});

// ─── Suite 7: SAFE_ENGINE_ALLOWLIST & microSmokeTest ─────────────────────────

describe('SAFE_ENGINE_ALLOWLIST & microSmokeTest', () => {
  it('SAFE_ENGINE_ALLOWLIST includes tunlink-builtin', () => {
    assert.ok(
      SAFE_ENGINE_ALLOWLIST.includes('tunlink-builtin'),
      'SAFE_ENGINE_ALLOWLIST must include tunlink-builtin'
    );
  });

  it('microSmokeTest works against builtinBaseUrl', async () => {
    const mockFetch = mock.fn(async (url) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'ok', model: 'test' }),
        text: async () => '{"status":"ok"}',
      };
    });

    const result = await microSmokeTest({
      engine: 'tunlink-builtin',
      model_id: 'qwen',
      builtinBaseUrl: 'http://127.0.0.1:11438',
      fetchFn: mockFetch,
    });

    assert.equal(mockFetch.mock.callCount() > 0, true, 'fetchFn should have been called');
    assert.ok(result, 'microSmokeTest should return a result');
  });
});

// ─── Exports sanity ───────────────────────────────────────────────────────────

describe('Module exports', () => {
  it('exports correct constants', () => {
    assert.equal(BUILTIN_ENGINE_ID, 'tunlink-builtin');
    assert.equal(DEFAULT_BUILTIN_HOST, '127.0.0.1');
    assert.equal(DEFAULT_BUILTIN_PORT, 11438);
    assert.deepEqual(SPECIALIZED_ENGINES, ['splash', 'omlx', 'comfyui', 'mlx']);
    assert.deepEqual(ENGINE_PREFERENCE_MODES, ['auto', 'builtin_first', 'external_first']);
  });

  it('clearShieldAuditLog is a function', () => {
    assert.equal(typeof clearShieldAuditLog, 'function');
  });

  it('resolveBuiltinBinaryPath is a function', () => {
    assert.equal(typeof resolveBuiltinBinaryPath, 'function');
  });

  it('buildLlamaServerArgs returns array args', () => {
    const args = buildLlamaServerArgs({
      modelPath: MODEL,
      host: '127.0.0.1',
      port: 8080,
      ctxSize: 4096,
      parallel: 2,
      extraArgs: ['--verbose'],
    });
    assert.ok(Array.isArray(args));
    assert.ok(args.includes(MODEL));
    assert.ok(args.includes('--verbose'));
  });

  it('validateBuiltinModelPath accepts valid path', () => {
    const result = validateBuiltinModelPath(MODEL, {
      storage: STORAGE,
      allowedRoots: ALLOWED_ROOTS,
    });
    assert.equal(result.allowed, true);
  });
});
