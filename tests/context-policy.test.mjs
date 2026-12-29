import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CTX_PRESETS,
  DYNAMIC_CTX_TIERS,
  DEFAULT_LIGHT_TIER_MAX_CTX,
  MIN_VALID_NUM_CTX,
  selectDynamicNumCtx,
  snapToCtxPreset,
  parseModelContextLimit,
  computeVramFallbackCap,
  computeVramContextCap,
  inferMaxContext,
  computeCodingDynCap,
  computeLightTierContext,
  resolveNodeNumCtx,
  computeEffectiveSwarmContext,
  getWorkerFileCharBudget
} from '../src/routing/index.mjs';
import {
  CTX_PRESETS as BANDIT_PRESETS,
  DYNAMIC_CTX_TIERS as BANDIT_TIERS,
  selectDynamicNumCtx as banditSelectDynamicNumCtx
} from '../src/bandit-router.mjs';
import { parseModelContextLimit as capParseModelContextLimit } from '../src/capability-routing.mjs';
import { getWorkerFileCharBudget as execGetWorkerFileCharBudget } from '../src/executor.mjs';
import { computeVramContextCap as sensorComputeVramContextCap } from '../src/host-sensor.mjs';

test('CTX_PRESETS, DYNAMIC_CTX_TIERS, and snapToCtxPreset obey canonical ordering', () => {
  assert.deepEqual(CTX_PRESETS, [4096, 8192, 16384, 32768, 65536, 131072]);
  assert.deepEqual(DYNAMIC_CTX_TIERS, [8192, 16384, 32768, 65536, 131072]);
  assert.equal(DEFAULT_LIGHT_TIER_MAX_CTX, 4096);
  assert.equal(MIN_VALID_NUM_CTX, 1024);

  assert.equal(snapToCtxPreset(0), 4096);
  assert.equal(snapToCtxPreset(5000), 4096);
  assert.equal(snapToCtxPreset(8192), 8192);
  assert.equal(snapToCtxPreset(20000), 16384);
  assert.equal(snapToCtxPreset(65536), 65536);
  assert.equal(snapToCtxPreset(262144), 131072);
});

test('selectDynamicNumCtx scales tiers and enforces num_ctx >= 1024 boundaries', () => {
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 1000, outputHeadroom: 2048 }), 8192);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 10000, outputHeadroom: 2048 }), 16384);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 18000, outputHeadroom: 2048 }), 32768);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 45000, outputHeadroom: 2048 }), 65536);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 150000, outputHeadroom: 2048 }), 131072);

  // configuredNumCtx < 1024 ignored; >= 1024 raises floor
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 1000, configuredNumCtx: 512 }), 8192);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 1000, configuredNumCtx: 1024 }), 8192);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 1000, configuredNumCtx: 32768 }), 32768);

  // nodeMaxContext < 1024 ignored; >= 1024 clamps ceiling
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 45000, nodeMaxContext: 512 }), 65536);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 45000, nodeMaxContext: 1024 }), 1024);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 45000, nodeMaxContext: 16384 }), 16384);
});

test('parseModelContextLimit handles explicit tags, modern long-ctx, and legacy models', () => {
  assert.equal(parseModelContextLimit(''), 0);
  assert.equal(parseModelContextLimit('custom-1m'), 1048576);
  assert.equal(parseModelContextLimit('model-512k'), 524288);
  assert.equal(parseModelContextLimit('model-256k'), 262144);
  assert.equal(parseModelContextLimit('model-128k'), 131072);
  assert.equal(parseModelContextLimit('model-64k'), 65536);
  assert.equal(parseModelContextLimit('demo-long-context'), 65536);
  assert.equal(parseModelContextLimit('qwen4:35b-a3b'), 131072);
  assert.equal(parseModelContextLimit('qwen3:8b'), 65536);
  assert.equal(parseModelContextLimit('qwen2.5:3b'), 32768);
  assert.equal(parseModelContextLimit('gemma3:4b'), 32768);
  assert.equal(parseModelContextLimit('llama2:70b'), 65536);
  assert.equal(parseModelContextLimit('llama2:13b'), 32768);
  assert.equal(parseModelContextLimit('llama2:7b'), 16384);
  assert.equal(parseModelContextLimit('llama2:3b'), 8192);
});

test('VRAM caps and computeCodingDynCap cover <= 8GB, >= 16GB, >= 48GB, and >= 64GB tiers', () => {
  assert.equal(computeVramFallbackCap(0), 0);
  assert.equal(computeVramFallbackCap(4), 8192);
  assert.equal(computeVramFallbackCap(8), 16384);
  assert.equal(computeVramFallbackCap(12), 32768);
  assert.equal(computeVramFallbackCap(16), 32768);
  assert.equal(computeVramFallbackCap(24), 65536);
  assert.equal(computeVramFallbackCap(48), 65536);
  assert.equal(computeVramFallbackCap(64), 131072);

  assert.equal(computeVramContextCap(0), 8192);
  assert.equal(computeVramContextCap(6 * 1024), 8192);
  assert.equal(computeVramContextCap(8 * 1024), 16384);
  assert.equal(computeVramContextCap(12 * 1024), 32768);
  assert.equal(computeVramContextCap(24 * 1024), 65536);
  assert.equal(computeVramContextCap(64 * 1024), 131072);

  assert.equal(computeCodingDynCap(0), 32768);
  assert.equal(computeCodingDynCap(8), 32768);
  assert.equal(computeCodingDynCap(15.9), 32768);
  assert.equal(computeCodingDynCap(16), 65536);
  assert.equal(computeCodingDynCap(47.9), 65536);
  assert.equal(computeCodingDynCap(48), 131072);
  assert.equal(computeCodingDynCap(64), 131072);
});

test('inferMaxContext prioritizes reportedMax, clamps sensorMaxCtx, and caps VRAM <= 8GB', () => {
  assert.equal(inferMaxContext({ reportedMax: 65536, parsedModelMax: 131072, vramGb: 8 }), 65536);
  assert.equal(inferMaxContext({ reportedMax: 65536, sensorMaxCtx: 16384, vramGb: 24 }), 16384);
  assert.equal(inferMaxContext({ reportedMax: 0, sensorMaxCtx: 32768, parsedModelMax: 131072, vramGb: 24 }), 32768);

  // VRAM <= 8GB caps parsedModelMax via vramFallbackCap
  assert.equal(inferMaxContext({ parsedModelMax: 131072, vramGb: 8 }), 16384);
  assert.equal(inferMaxContext({ parsedModelMax: 131072, vramGb: 6 }), 8192);
  // VRAM > 8GB keeps parsedModelMax
  assert.equal(inferMaxContext({ parsedModelMax: 131072, vramGb: 16 }), 131072);
  // No models, hasLocalLlm fallback
  assert.equal(inferMaxContext({ hasLocalLlm: true, vramGb: 0 }), 8192);
  assert.equal(inferMaxContext({ hasLocalLlm: true, vramGb: 24 }), 65536);
  assert.equal(inferMaxContext({ hasLocalLlm: false, vramGb: 0 }), 0);
});

test('computeLightTierContext respects explicit override, free VRAM, and lightTierMaxCtx fallback', () => {
  assert.equal(computeLightTierContext({
    vramAvailable: true,
    vramFreeMb: 24576,
    vramTotalMb: 24576,
    lightTierMaxCtx: 6144,
    explicitLightTierMaxCtx: true
  }), 6144);

  assert.equal(computeLightTierContext({
    vramAvailable: true,
    vramFreeMb: 20000,
    vramTotalMb: 24576,
    extVramLowForCtx: true
  }), 65536);

  assert.equal(computeLightTierContext({
    vramAvailable: true,
    vramFreeMb: 10000,
    vramTotalMb: 12288,
    extVramLowForCtx: true
  }), 32768);

  assert.equal(computeLightTierContext({
    vramAvailable: true,
    vramFreeMb: 6000,
    vramTotalMb: 8192,
    extVramLowForCtx: true,
    lightTierMaxCtx: 4096
  }), 8192);

  assert.equal(computeLightTierContext({
    vramAvailable: false,
    vramFreeMb: 0,
    vramTotalMb: 0,
    lightTierMaxCtx: 4096
  }), 4096);

  assert.equal(computeLightTierContext({
    vramAvailable: true,
    vramFreeMb: 2048,
    vramTotalMb: 8192,
    configuredNumCtx: 16384,
    extVramLowForCtx: true,
    lightTierMaxCtx: 4096
  }), 16384);
});

test('resolveNodeNumCtx, computeEffectiveSwarmContext, and getWorkerFileCharBudget behave consistently', () => {
  assert.equal(resolveNodeNumCtx({ hostSensor: { max_ctx: 32768 }, max_ctx: 16384 }), 32768);
  assert.equal(resolveNodeNumCtx({ localAiConfig: { ollama: { ollamaNumCtx: 24576 } } }), 24576);
  assert.equal(resolveNodeNumCtx({}, 16384), 16384);
  assert.equal(resolveNodeNumCtx({}), 8192);

  assert.equal(computeEffectiveSwarmContext([]), 0);
  assert.equal(computeEffectiveSwarmContext([{ numCtx: 8192 }, { numCtx: 16384 }]), 16384);
  assert.equal(computeEffectiveSwarmContext([4096, 32768, 16384]), 32768);

  assert.equal(getWorkerFileCharBudget(8192), 6000);
  assert.equal(getWorkerFileCharBudget(16384), 10000);
  assert.equal(getWorkerFileCharBudget(32768), 16000);
  assert.equal(getWorkerFileCharBudget(65536), 32000);
  assert.equal(getWorkerFileCharBudget(131072), 32000);
});

test('legacy module re-exports point to canonical src/routing/index.mjs functions', () => {
  assert.equal(BANDIT_PRESETS, CTX_PRESETS);
  assert.equal(BANDIT_TIERS, DYNAMIC_CTX_TIERS);
  assert.equal(banditSelectDynamicNumCtx, selectDynamicNumCtx);
  assert.equal(capParseModelContextLimit, parseModelContextLimit);
  assert.equal(execGetWorkerFileCharBudget, getWorkerFileCharBudget);
  assert.equal(sensorComputeVramContextCap, computeVramContextCap);
});
