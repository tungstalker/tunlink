import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  scanLocalGgufCatalog,
  estimateTaskContext,
  diagnoseTaskProfile,
  buildLlamaServerArgs,
  LocalRuntimeSwitcher
} from '../src/local-runtime-switcher.mjs';

function makeMockChild({ exitAfterMs = 0, exitCode = 0, stderrText = '' } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    setImmediate(() => child.emit('exit', 0));
    return true;
  };
  if (exitAfterMs > 0) {
    setTimeout(() => {
      if (stderrText) child.stderr.emit('data', stderrText);
      child.emit('exit', exitCode);
    }, exitAfterMs);
  }
  return child;
}

test('scanLocalGgufCatalog ignores helper mmproj files and assigns dual-GPU profiles', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gguf-'));
  try {
    const densePath = path.join(tmpDir, 'Qwen3-32B-Q4_K_M.gguf');
    const moePath = path.join(tmpDir, 'Qwen3-Coder-Next-UD-Q4_K_M.gguf');
    const mmprojPath = path.join(tmpDir, 'mmproj-vision.gguf');

    // Sparse files with realistic sizes without wasting disk
    fs.writeFileSync(densePath, '');
    fs.truncateSync(densePath, 19_762_150_048);
    fs.writeFileSync(moePath, '');
    fs.truncateSync(moePath, 49_301_055_488);
    fs.writeFileSync(mmprojPath, 'helper');

    const cat = scanLocalGgufCatalog(tmpDir);
    assert.equal(cat.length, 2);

    const moe = cat.find((m) => m.model === 'Qwen3-Coder-Next-UD-Q4_K_M.gguf');
    const dense = cat.find((m) => m.model === 'Qwen3-32B-Q4_K_M.gguf');
    assert.equal(moe.role, 'coding_large');
    assert.equal(moe.isMoe, true);
    assert.equal(moe.tensorSplit, '0.78,0.22');
    assert.equal(moe.maxSafeCtx, 262144);

    assert.equal(dense.role, 'reasoning');
    assert.equal(dense.isMoe, false);
    assert.equal(dense.tensorSplit, '0.55,0.45');
    assert.equal(dense.maxSafeCtx, 24576);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('diagnoseTaskProfile routes fast_chat, vision, reasoning, 64K/128K/256K coding_large, and GAMING', () => {
  const ollamaModels = ['qwen2.5-coder:7b', 'qwen4:35b-a3b'];
  const ggufCatalog = [
    {
      model: 'Qwen3-Coder-Next-UD-Q4_K_M.gguf',
      path: '/models/Qwen3-Coder-Next-UD-Q4_K_M.gguf',
      role: 'coding_large',
      isMoe: true,
      maxSafeCtx: 262144,
      tensorSplit: '0.78,0.22',
      threads: 12
    },
    {
      model: 'Qwen3-32B-Q4_K_M.gguf',
      path: '/models/Qwen3-32B-Q4_K_M.gguf',
      role: 'reasoning',
      isMoe: false,
      maxSafeCtx: 24576,
      tensorSplit: '0.55,0.45',
      threads: 8
    }
  ];

  // fast_chat -> Ollama light
  const fast = diagnoseTaskProfile({
    instruction: 'Chào em, hôm nay thế nào?',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true
  });
  assert.equal(fast.engine, 'ollama');
  assert.equal(fast.model, 'qwen2.5-coder:7b');
  assert.equal(fast.numCtx, 16384);

  // vision -> Ollama vision model
  const vis = diagnoseTaskProfile({
    instruction: 'Đọc ảnh lỗi UI này giúp anh',
    hasImages: true,
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true
  });
  assert.equal(vis.engine, 'ollama');
  assert.equal(vis.model, 'qwen4:35b-a3b');

  // reasoning 24K -> llama-server Qwen3-32B with 0.52,0.48
  const reason24 = diagnoseTaskProfile({
    instruction: 'Phân tích sâu kiến trúc hệ thống với context 24k',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true
  });
  assert.equal(reason24.engine, 'llama-server');
  assert.equal(reason24.model, 'Qwen3-32B-Q4_K_M.gguf');
  assert.equal(reason24.numCtx, 24576);
  assert.equal(reason24.tensorSplit, '0.52,0.48');

  // coding_large 256K -> llama-server Qwen3-Coder-Next with ncmoe=34
  const large256 = diagnoseTaskProfile({
    instruction: 'Refactor hệ thống nhiều file trong toàn bộ dự án, context 256k',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true
  });
  assert.equal(large256.engine, 'llama-server');
  assert.equal(large256.model, 'Qwen3-Coder-Next-UD-Q4_K_M.gguf');
  assert.equal(large256.numCtx, 262144);
  assert.equal(large256.ncmoe, 34);
  assert.equal(large256.threads, 12);

  // 64K / 128K -> ncmoe=32
  const args128 = buildLlamaServerArgs(
    diagnoseTaskProfile({
      instruction: 'Cập nhật dự án nhiều file 128k',
      availableOllamaModels: ollamaModels,
      ggufCatalog,
      llamaBinAvailable: true
    }),
    { port: 11438 }
  );
  assert.equal(args128.includes('32'), true);
  assert.equal(args128.includes('0.78,0.22'), true);
  assert.equal(args128.includes('q8_0'), true);

  // GAMING -> cloud-fallback
  const gaming = diagnoseTaskProfile({
    instruction: 'Viết hàm fibonacci',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true,
    hostState: 'GAMING'
  });
  assert.equal(gaming.engine, 'cloud-fallback');

  // Explicit 1M capped to safe native 256K
  assert.equal(estimateTaskContext('Cần 1M context cho codebase'), 262144);
});

test('anti-thrashing keeps active runtime within cooldown but breaks immediately for vision or larger ctx', () => {
  const activeRuntime = {
    engine: 'llama-server',
    model: 'Qwen3-32B-Q4_K_M.gguf',
    modelPath: '/models/Qwen3-32B-Q4_K_M.gguf',
    maxSafeCtx: 24576,
    numCtx: 16384,
    tensorSplit: '0.55,0.45',
    threads: 8,
    startedAt: 100_000
  };
  const ggufCatalog = [{
    model: 'Qwen3-Coder-Next-UD-Q4_K_M.gguf',
    path: '/models/Qwen3-Coder-Next-UD-Q4_K_M.gguf',
    role: 'coding_large',
    isMoe: true,
    maxSafeCtx: 262144,
    tensorSplit: '0.78,0.22',
    threads: 12
  }];

  // Simple follow-up within cooldown -> stays sticky on Qwen3-32B
  const sticky = diagnoseTaskProfile({
    instruction: 'Ok cảm ơn em',
    availableOllamaModels: ['qwen2.5-coder:7b', 'qwen4:35b-a3b'],
    ggufCatalog,
    llamaBinAvailable: true,
    activeRuntime,
    switchCooldownMs: 45_000,
    nowMs: 110_000
  });
  assert.equal(sticky.sticky, true);
  assert.equal(sticky.model, 'Qwen3-32B-Q4_K_M.gguf');

  // Vision breaks stickiness immediately
  const breakVis = diagnoseTaskProfile({
    instruction: 'Xem ảnh này đi',
    hasImages: true,
    availableOllamaModels: ['qwen2.5-coder:7b', 'qwen4:35b-a3b'],
    ggufCatalog,
    llamaBinAvailable: true,
    activeRuntime,
    switchCooldownMs: 45_000,
    nowMs: 110_000
  });
  assert.equal(breakVis.sticky, false);
  assert.equal(breakVis.engine, 'ollama');
  assert.equal(breakVis.model, 'qwen4:35b-a3b');

  // Large 128K context breaks stickiness immediately
  const breakCtx = diagnoseTaskProfile({
    instruction: 'Refactor codebase 128k',
    availableOllamaModels: ['qwen4:35b-a3b'],
    ggufCatalog,
    llamaBinAvailable: true,
    activeRuntime,
    switchCooldownMs: 45_000,
    nowMs: 110_000
  });
  assert.equal(breakCtx.sticky, false);
  assert.equal(breakCtx.model, 'Qwen3-Coder-Next-UD-Q4_K_M.gguf');
});

test('LocalRuntimeSwitcher enforces exclusive GPU lock, evicts Ollama, self-heals OOM retry, and stops llama-server when returning to Ollama', async () => {
  const evicted = [];
  const spawnCalls = [];
  let attempt = 0;

  const switcher = new LocalRuntimeSwitcher({
    config: { llamaPort: 19999, loadTimeoutMs: 5000, maxOomRetries: 1, idleStopMs: 0 },
    binExistsFn: () => true,
    catalogScannerFn: () => [{
      model: 'Qwen3-Coder-Next-UD-Q4_K_M.gguf',
      path: '/models/Qwen3-Coder-Next-UD-Q4_K_M.gguf',
      role: 'coding_large',
      isMoe: true,
      maxSafeCtx: 262144,
      tensorSplit: '0.78,0.22',
      threads: 12
    }],
    spawnFn: (bin, args) => {
      attempt += 1;
      spawnCalls.push({ bin, args });
      if (attempt === 1) {
        return makeMockChild({ exitAfterMs: 15, exitCode: 1, stderrText: 'error: unable to allocate CUDA0 buffer' });
      }
      return makeMockChild();
    },
    fetchFn: async (url, init) => {
      if (url.endsWith('/api/ps')) {
        return { ok: true, json: async () => ({ models: [{ name: 'qwen4:35b-a3b' }] }) };
      }
      if (url.endsWith('/api/generate')) {
        evicted.push(JSON.parse(init.body));
        return { ok: true, json: async () => ({ done: true }) };
      }
      if (url.endsWith('/health')) {
        return { ok: attempt >= 2 };
      }
      if (url.endsWith('/api/tags')) {
        return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5-coder:7b' }] }) };
      }
      return { ok: false, status: 404 };
    }
  });

  // Switch to MoE -> evicts Ollama, hits OOM on attempt 1 (ncmoe=32), retries with ncmoe=36 and succeeds
  const res = await switcher.switchForRequest({
    instruction: 'Cập nhật toàn bộ dự án nhiều file 64k'
  });
  assert.equal(res.ok, true);
  assert.equal(res.oomHealed, true);
  assert.equal(evicted.length, 1);
  assert.equal(evicted[0].model, 'qwen4:35b-a3b');
  assert.equal(evicted[0].keep_alive, 0);
  assert.equal(spawnCalls.length, 2);
  assert.equal(res.runtime.ncmoe, 36);
  assert.equal(switcher.getStatus().stats.oomSelfHeals, 1);

  // Switch back to Ollama (break cooldown by forcing direct ensureRuntime) -> stops llama-server
  const back = await switcher.ensureRuntime({ engine: 'ollama', model: 'qwen2.5-coder:7b', numCtx: 16384 });
  assert.equal(back.ok, true);
  assert.equal(switcher.getStatus().activeRuntime.engine, 'ollama');
  assert.equal(switcher.getStatus().stats.llamaStops >= 1, true);
});

test('4-engine resource-aware routing selects Strata for ultra_heavy, Magnitude/Ollama 7B under low RAM/VRAM, and enforces 4-way exclusive stops', async () => {
  const ollamaModels = ['qwen2.5-coder:7b', 'qwen4:35b-a3b'];
  const ggufCatalog = [{
    model: 'Qwen3-Coder-Next-UD-Q4_K_M.gguf',
    path: '/models/Qwen3-Coder-Next-UD-Q4_K_M.gguf',
    role: 'coding_large',
    isMoe: true,
    maxSafeCtx: 262144,
    tensorSplit: '0.78,0.22',
    threads: 12
  }];
  const strata = { installed: true, hasModels: true, models: ['Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S'], baseUrl: 'http://127.0.0.1:11435/v1' };
  const magnitude = { installed: true, hasModels: true, models: ['mag-coder'], baseUrl: 'http://127.0.0.1:10100/inference/v1' };

  // Abundant RAM -> ultra_heavy routes to Strata
  const ultra = diagnoseTaskProfile({
    instruction: 'Thiết kế kiến trúc toàn hệ thống siêu nặng, research sâu',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true,
    resources: { ramAvailableGb: 52, vramFreeGb: 24, hostState: 'IDLE' },
    strata,
    magnitude
  });
  assert.equal(ultra.engine, 'strata');
  assert.equal(ultra.model, 'Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S');

  // Low RAM (16GB) on heavy coding -> routes to Magnitude streaming
  const lowRamMag = diagnoseTaskProfile({
    instruction: 'Refactor nhiều file toàn bộ dự án 64k',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true,
    resources: { ramAvailableGb: 16, vramFreeGb: 10, hostState: 'IDLE' },
    strata,
    magnitude
  });
  assert.equal(lowRamMag.engine, 'magnitude');
  assert.equal(lowRamMag.resourceGuarded, true);

  // Low RAM without Magnitude models -> safely falls back to Ollama 7B
  const lowRamOllama = diagnoseTaskProfile({
    instruction: 'Refactor nhiều file toàn bộ dự án 64k',
    availableOllamaModels: ollamaModels,
    ggufCatalog,
    llamaBinAvailable: true,
    resources: { ramAvailableGb: 16, vramFreeGb: 10, hostState: 'IDLE' },
    strata,
    magnitude: { installed: true, hasModels: false, models: [] }
  });
  assert.equal(lowRamOllama.engine, 'ollama');
  assert.equal(lowRamOllama.model, 'qwen2.5-coder:7b');
  assert.equal(lowRamOllama.resourceGuarded, true);

  // 4-way exclusive stop order across strata -> magnitude -> ollama
  const events = [];
  const switcher = new LocalRuntimeSwitcher({
    strataHooks: {
      baseUrl: 'http://127.0.0.1:11435/v1',
      start: async () => { events.push('strata:start'); return { ok: true }; },
      stop: async () => { events.push('strata:stop'); }
    },
    magnitudeHooks: {
      baseUrl: 'http://127.0.0.1:10100/inference/v1',
      start: async () => { events.push('magnitude:start'); return { ok: true }; },
      stop: async () => { events.push('magnitude:stop'); }
    },
    fetchFn: async (url) => {
      if (url.endsWith('/api/ps')) return { ok: true, json: async () => ({ models: [] }) };
      return { ok: true, json: async () => ({}) };
    },
    readResourcesFn: () => ({ ramAvailableGb: 52, ramTotalGb: 62, vramFreeGb: 24, hostState: 'IDLE' }),
    detectExternalEnginesFn: () => ({ strata, magnitude })
  });

  assert.equal((await switcher.ensureRuntime(ultra)).ok, true);
  assert.equal(events.includes('magnitude:stop'), true);
  assert.equal(events.includes('strata:start'), true);

  events.length = 0;
  assert.equal((await switcher.ensureRuntime(lowRamMag)).ok, true);
  assert.equal(events.includes('strata:stop'), true);
  assert.equal(events.includes('magnitude:start'), true);

  events.length = 0;
  assert.equal((await switcher.ensureRuntime({ engine: 'ollama', model: 'qwen2.5-coder:7b', numCtx: 16384 })).ok, true);
  assert.equal(events.includes('strata:stop'), true);
  assert.equal(events.includes('magnitude:stop'), true);
});

test('idle auto-sleep unloads all active engines only after idleStopMs and never while work is active', async () => {
  let nowMs = 1_000_000;
  let busy = true;
  const evicted = [];
  const stopped = [];
  let strataRunning = true;
  let magRunning = false;

  const switcher = new LocalRuntimeSwitcher({
    config: { idleStopMs: 10 * 60 * 1000 },
    nowFn: () => nowMs,
    isWorkActiveFn: () => busy,
    strataHooks: {
      getDetails: async () => ({ available: strataRunning }),
      stop: async () => { strataRunning = false; stopped.push('strata'); }
    },
    magnitudeHooks: {
      getDetails: async () => ({ available: magRunning }),
      stop: async () => { magRunning = false; stopped.push('magnitude'); }
    },
    fetchFn: async (url, init) => {
      if (url.endsWith('/api/ps')) {
        return { ok: true, json: async () => ({ models: [{ name: 'qwen4:35b-a3b' }] }) };
      }
      if (url.endsWith('/api/generate')) {
        evicted.push(JSON.parse(init.body));
        return { ok: true, json: async () => ({ done: true }) };
      }
      return { ok: true, json: async () => ({}) };
    }
  });

  // While work is active -> never sleep
  nowMs += 30 * 60 * 1000;
  const sBusy = await switcher.checkIdleSleep(nowMs);
  assert.equal(sBusy.skipped, true);
  assert.equal(sBusy.reason, 'WORK_ACTIVE');

  // Work finishes -> before 10m waits
  busy = false;
  nowMs += 5 * 60 * 1000;
  const sWait = await switcher.checkIdleSleep(nowMs);
  assert.equal(sWait.waiting, true);
  assert.equal(evicted.length, 0);

  // Past 10m idle -> unloads Ollama + stops running Strata; leaves stopped Magnitude alone!
  nowMs += 6 * 60 * 1000;
  const sSleep = await switcher.checkIdleSleep(nowMs);
  assert.equal(sSleep.ok, true);
  assert.equal(evicted.length, 1);
  assert.equal(evicted[0].keep_alive, 0);
  assert.deepEqual(stopped, ['strata']);
  assert.equal(switcher.getStatus().stats.idleSleeps, 1);
});

test('ensureOllamaExclusive stops active non-Ollama engine before Ollama runs', async () => {
  let stopCalled = 0;
  const switcher = new LocalRuntimeSwitcher({
    dataDir: '',
    config: { enabled: true, llamaPort: 11438 },
    strataHooks: { stop: async () => { stopCalled += 1; } }
  });
  switcher._activeRuntime = { engine: 'strata', model: 'Qwen3.8-Flash' };
  const res = await switcher.ensureOllamaExclusive('test_ollama');
  assert.equal(res.ok, true);
  assert.equal(res.stopped, true);
  assert.equal(stopCalled, 1);
});
