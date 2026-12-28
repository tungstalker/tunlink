import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HostSensorManager,
  HOST_STATES,
  NODE_ROUTING_STATES,
  parseNvidiaSmiMemory,
  parseNvidiaSmiComputeApps,
  parseWindowsQunsOutput,
  parseXprintidleOutput,
  parseGdbusIdleOutput,
  matchBlacklistedProcesses
} from '../src/host-sensor.mjs';

test('parsers handle nvidia-smi, QUNS, xprintidle, gdbus, and blacklist cleanly', () => {
  const mem = parseNvidiaSmiMemory('10240, 8192, 2048\n');
  assert.deepEqual(mem, { totalMb: 10240, freeMb: 8192, usedMb: 2048 });

  const apps = parseNvidiaSmiComputeApps([
    '101, /usr/local/bin/ollama_llama_server, 7500',
    '202, C:\\Program Files\\Blender Foundation\\Blender\\blender.exe, 3200',
    '303, cs2.exe, 1800',
    'malformed line'
  ].join('\n'));
  assert.equal(apps.externalVramMb, 5000);
  assert.equal(apps.excludedApps.length, 1);
  assert.equal(apps.externalApps.length, 2);

  assert.deepEqual(parseWindowsQunsOutput('3\r\n'), { state: 3, fullscreenD3D: true });
  assert.deepEqual(parseWindowsQunsOutput('5\n'), { state: 5, fullscreenD3D: false });
  assert.equal(parseXprintidleOutput('360500\n'), 360);
  assert.equal(parseXprintidleOutput('bad'), null);
  assert.equal(parseGdbusIdleOutput('(uint64 420000,)'), 420);

  const matched = matchBlacklistedProcesses(['bash', 'cs2.exe', 'SteamWebHelper', 'node']);
  assert.ok(matched.includes('cs2'));
  assert.ok(matched.includes('steamwebhelper'));
});

test('Case 1: sudden game launch immediately evicts VRAM (keep_alive: 0) and marks DRAINED', async () => {
  let nowMs = 1_000_000;
  let evictCalls = 0;
  let stateChanges = [];

  const sensor = new HostSensorManager({
    config: { idleThresholdSec: 300, recoveryCooldownSec: 180, gamingFallbackMode: 'pause' },
    nowFn: () => nowMs,
    onStateChange: (ev) => stateChanges.push(ev),
    actions: {
      evictVram: async () => { evictCalls += 1; },
      applyLightMode: async () => {},
      restoreNormalPriority: async () => {}
    }
  });

  // Start in IDLE (READY, full tier, 32K ctx)
  const idlePayload = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 10240, externalVramMb: 120 },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 600 }
  }, nowMs);
  assert.equal(idlePayload.host_state, HOST_STATES.IDLE);
  assert.equal(idlePayload.node_state, NODE_ROUTING_STATES.READY);
  assert.equal(idlePayload.max_ctx, 32768);
  assert.equal(idlePayload.active_model_tier, 'full');
  assert.equal(evictCalls, 0);

  // Next poll (2s later): cs2 + D3D fullscreen detected
  nowMs += 2000;
  const gamePayload = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 4096, externalVramMb: 4000 },
    game: { fullscreenD3D: true, matchedProcesses: ['cs2'], isGameOrHeavyApp: true },
    idle: { available: true, idleSec: 1 }
  }, nowMs);
  assert.equal(gamePayload.host_state, HOST_STATES.GAMING);
  assert.equal(gamePayload.node_state, NODE_ROUTING_STATES.DRAINED);
  assert.equal(gamePayload.game_detected, true);
  assert.equal(gamePayload.inference_overrides.blocked, true);
  assert.equal(evictCalls, 1);

  // Repeated ticks during same gaming episode do NOT spam evictVram
  nowMs += 2500;
  await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 4096, externalVramMb: 4000 },
    game: { fullscreenD3D: true, matchedProcesses: ['cs2'], isGameOrHeavyApp: true },
    idle: { available: true, idleSec: 1 }
  }, nowMs);
  assert.equal(evictCalls, 1);
  assert.ok(stateChanges.some((e) => e.from === HOST_STATES.IDLE && e.to === HOST_STATES.GAMING));
});

test('Case 2: alt-tab spam respects hysteresis cooldown and prevents premature reload', async () => {
  let nowMs = 0;
  let evictCalls = 0;
  let lightCalls = 0;

  const sensor = new HostSensorManager({
    config: { idleThresholdSec: 300, recoveryCooldownSec: 180 },
    nowFn: () => nowMs,
    actions: {
      evictVram: async () => { evictCalls += 1; },
      applyLightMode: async () => { lightCalls += 1; },
      restoreNormalPriority: async () => {}
    }
  });

  const gameSample = {
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 6000, externalVramMb: 3500 },
    game: { fullscreenD3D: true, matchedProcesses: ['cs2'], isGameOrHeavyApp: true },
    idle: { available: true, idleSec: 0 }
  };
  const altTabOutIdleSample = {
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 11000, externalVramMb: 200 },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 400 }
  };

  // t=0s: launch game
  let p = await sensor.evaluateSample(gameSample, nowMs);
  assert.equal(p.node_state, NODE_ROUTING_STATES.DRAINED);
  assert.equal(evictCalls, 1);

  // t=10s: alt-tab out -> still inside cooldown
  nowMs = 10_000;
  p = await sensor.evaluateSample(altTabOutIdleSample, nowMs);
  assert.equal(p.host_state, HOST_STATES.GAMING);
  assert.equal(p.node_state, NODE_ROUTING_STATES.DRAINED);
  assert.equal(lightCalls, 0);

  // t=40s: alt-tab back in -> resets cooldown timer
  nowMs = 40_000;
  p = await sensor.evaluateSample(gameSample, nowMs);
  assert.equal(p.host_state, HOST_STATES.GAMING);
  assert.equal(evictCalls, 1);

  // t=60s: alt-tab out again -> still inside cooldown (since last trigger was t=40s)
  nowMs = 60_000;
  p = await sensor.evaluateSample(altTabOutIdleSample, nowMs);
  assert.equal(p.host_state, HOST_STATES.GAMING);
  assert.ok(p.cooldown_remaining_sec >= 159);

  // t=219s: only 179s since t=40s -> STILL held in GAMING
  nowMs = 219_000;
  p = await sensor.evaluateSample(altTabOutIdleSample, nowMs);
  assert.equal(p.host_state, HOST_STATES.GAMING);
  assert.equal(p.node_state, NODE_ROUTING_STATES.DRAINED);

  // t=241s: >180s since t=40s -> recovers cleanly to IDLE / READY
  nowMs = 241_000;
  p = await sensor.evaluateSample(altTabOutIdleSample, nowMs);
  assert.equal(p.host_state, HOST_STATES.IDLE);
  assert.equal(p.node_state, NODE_ROUTING_STATES.READY);
  assert.equal(p.cooldown_remaining_sec, 0);
});

test('Case 3: Ollama VRAM is excluded while external Blender VRAM triggers HEAVY_GPU eviction', async () => {
  let evictCalls = 0;
  const sensor = new HostSensorManager({
    config: { idleThresholdSec: 300, externalVramHeavyMb: 2048, externalVramLightMb: 512 },
    actions: {
      evictVram: async () => { evictCalls += 1; },
      applyLightMode: async () => {},
      restoreNormalPriority: async () => {}
    }
  });

  // Only Ollama using 10GB -> parsed external VRAM is 0 -> stays IDLE
  const onlyLlm = parseNvidiaSmiComputeApps('12, /usr/bin/ollama, 10240\n');
  assert.equal(onlyLlm.externalVramMb, 0);
  let p = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 2048, externalVramMb: onlyLlm.externalVramMb },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 500 }
  }, 1000);
  assert.equal(p.host_state, HOST_STATES.IDLE);
  assert.equal(evictCalls, 0);

  // Blender using 4GB external VRAM -> HEAVY_GPU + evict
  const withBlender = parseNvidiaSmiComputeApps('12, /usr/bin/ollama, 6000\n99, blender, 4096\n');
  assert.equal(withBlender.externalVramMb, 4096);
  p = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 12288, vramFreeMb: 2048, externalVramMb: withBlender.externalVramMb },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 500 }
  }, 3500);
  assert.equal(p.host_state, HOST_STATES.HEAVY_GPU);
  assert.equal(p.node_state, NODE_ROUTING_STATES.DRAINED);
  assert.equal(evictCalls, 1);
});

test('Case 4: ACTIVE_LIGHT lowers priority/ctx and cpu_only gaming mode exposes CPU overrides', async () => {
  let lightApplied = 0;
  let restored = 0;
  let evicted = 0;

  const sensor = new HostSensorManager({
    config: {
      idleThresholdSec: 300,
      recoveryCooldownSec: 60,
      gamingFallbackMode: 'cpu_only',
      cpuOnlyMaxThreads: 3,
      lightTierMaxCtx: 4096
    },
    actions: {
      evictVram: async () => { evicted += 1; },
      applyLightMode: async () => { lightApplied += 1; },
      restoreNormalPriority: async () => { restored += 1; }
    }
  });

  // User active (idleSec = 15s) -> ACTIVE_LIGHT
  let p = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 8192, vramFreeMb: 7500, externalVramMb: 256 },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 15 }
  }, 1000);
  assert.equal(p.host_state, HOST_STATES.ACTIVE_LIGHT);
  assert.equal(p.node_state, NODE_ROUTING_STATES.LIGHT);
  assert.equal(p.max_ctx, 4096);
  assert.equal(p.active_model_tier, 'light');
  assert.equal(lightApplied, 1);

  // User goes idle -> priority restored
  p = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 8192, vramFreeMb: 7500, externalVramMb: 100 },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 600 }
  }, 5000);
  assert.equal(p.host_state, HOST_STATES.IDLE);
  assert.equal(restored, 1);

  // Game launched in cpu_only fallback mode -> evicts VRAM, sets CPU_ONLY with num_gpu: 0
  p = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 8192, vramFreeMb: 2048, externalVramMb: 4096 },
    game: { fullscreenD3D: true, matchedProcesses: ['valorant'], isGameOrHeavyApp: true },
    idle: { available: true, idleSec: 1 }
  }, 7000);
  assert.equal(evicted, 1);
  assert.equal(p.node_state, NODE_ROUTING_STATES.CPU_ONLY);
  assert.equal(p.inference_overrides.blocked, false);
  assert.equal(p.inference_overrides.num_gpu, 0);
  assert.equal(p.inference_overrides.num_thread, 3);
});

test('Case 5: graceful fallback when all probes throw errors', async () => {
  const sensor = new HostSensorManager({
    probes: {
      vram: async () => { throw new Error('nvidia-smi missing'); },
      game: async () => { throw new Error('xprop missing'); },
      idle: async () => { throw new Error('xprintidle missing'); }
    },
    actions: {
      evictVram: async () => {},
      applyLightMode: async () => {},
      restoreNormalPriority: async () => {}
    }
  });

  const payload = await sensor.tick(10_000);
  assert.equal(payload.host_state, HOST_STATES.ACTIVE_LIGHT);
  assert.equal(payload.vram_free_mb, 0);
  assert.equal(payload.idle_sec, null);
  assert.equal(sensor.stats.polls, 1);
  assert.equal(sensor.lastError, '');
});

test('Case 6: configuredNumCtx preserves higher context on 4GB VRAM node during ACTIVE_LIGHT when external VRAM is low', async () => {
  const sensor = new HostSensorManager({
    config: { configuredNumCtx: 32768, idleThresholdSec: 300 },
    actions: {
      evictVram: async () => {},
      applyLightMode: async () => {},
      restoreNormalPriority: async () => {}
    }
  });
  const payload = await sensor.evaluateSample({
    vram: { available: true, vramTotalMb: 4096, vramFreeMb: 3800, externalVramMb: 0 },
    game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
    idle: { available: true, idleSec: 20 }
  }, 5000);
  assert.equal(payload.host_state, HOST_STATES.ACTIVE_LIGHT);
  assert.equal(payload.max_ctx, 32768);
  assert.equal(payload.inference_overrides.num_ctx, 32768);
});

test('Case 7: dynamic VRAM-based context cap (24GB IDLE=65536, 24GB ACTIVE_LIGHT >16GB free >=32768, 64GB IDLE=131072, 8GB low free <=8192)', async () => {
  const prevEnv = process.env.OLLAMA_CONTEXT_LENGTH;
  delete process.env.OLLAMA_CONTEXT_LENGTH;
  try {
    const sensor24 = new HostSensorManager({
      config: { idleThresholdSec: 300 },
      actions: {
        evictVram: async () => {},
        applyLightMode: async () => {},
        restoreNormalPriority: async () => {}
      }
    });
    const idle24 = await sensor24.evaluateSample({
      vram: { available: true, vramTotalMb: 24576, vramFreeMb: 22000, externalVramMb: 100 },
      game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
      idle: { available: true, idleSec: 500 }
    }, 1000);
    assert.equal(idle24.host_state, HOST_STATES.IDLE);
    assert.equal(idle24.max_ctx, 65536);

    const light24 = await sensor24.evaluateSample({
      vram: { available: true, vramTotalMb: 24576, vramFreeMb: 18432, externalVramMb: 200 },
      game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
      idle: { available: true, idleSec: 10 }
    }, 3000);
    assert.equal(light24.host_state, HOST_STATES.ACTIVE_LIGHT);
    assert.ok(light24.max_ctx >= 32768, `Expected >= 32768, got ${light24.max_ctx}`);
    assert.equal(light24.max_ctx, 65536);

    const sensor64 = new HostSensorManager({
      config: { idleThresholdSec: 300 },
      actions: {
        evictVram: async () => {},
        applyLightMode: async () => {},
        restoreNormalPriority: async () => {}
      }
    });
    const idle64 = await sensor64.evaluateSample({
      vram: { available: true, vramTotalMb: 65536, vramFreeMb: 60000, externalVramMb: 0 },
      game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
      idle: { available: true, idleSec: 500 }
    }, 1000);
    assert.equal(idle64.max_ctx, 131072);

    const sensor8 = new HostSensorManager({
      config: { idleThresholdSec: 300 },
      actions: {
        evictVram: async () => {},
        applyLightMode: async () => {},
        restoreNormalPriority: async () => {}
      }
    });
    const light8Low = await sensor8.evaluateSample({
      vram: { available: true, vramTotalMb: 8192, vramFreeMb: 6000, externalVramMb: 100 },
      game: { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
      idle: { available: true, idleSec: 10 }
    }, 1000);
    assert.equal(light8Low.host_state, HOST_STATES.ACTIVE_LIGHT);
    assert.ok(light8Low.max_ctx <= 8192, `Expected <= 8192, got ${light8Low.max_ctx}`);
  } finally {
    if (prevEnv === undefined) delete process.env.OLLAMA_CONTEXT_LENGTH;
    else process.env.OLLAMA_CONTEXT_LENGTH = prevEnv;
  }
});
