import test from 'node:test';
import assert from 'node:assert/strict';
import { 
  presetIdFromWorkflowMode, 
  workflowModeFromPresetId, 
  inspectNodeComputeProfile 
} from '../../src/routing/workflow-hardware.mjs';

test('presetIdFromWorkflowMode mapping', () => {
  assert.strictEqual(presetIdFromWorkflowMode('auto'), 'hardware-optimal');
  assert.strictEqual(presetIdFromWorkflowMode('invalid-mode'), 'hardware-optimal');
  assert.strictEqual(presetIdFromWorkflowMode('gpu-vram-first'), 'parallel-gpu-swarm');
});

test('workflowModeFromPresetId mapping', () => {
  assert.strictEqual(workflowModeFromPresetId('hardware-optimal'), 'auto');
  assert.strictEqual(workflowModeFromPresetId('parallel-gpu-swarm'), 'gpu-vram-first');
  assert.strictEqual(workflowModeFromPresetId('unknown'), 'auto');
});

test('inspectNodeComputeProfile handles empty input', () => {
  const profile = inspectNodeComputeProfile({});
  assert.strictEqual(profile.nodeId, '');
  assert.strictEqual(profile.platform, 'unknown');
  assert.strictEqual(profile.online, true);
  assert.ok(Array.isArray(profile.slots));
});

test('inspectNodeComputeProfile detects Apple Silicon', () => {
  const node = {
    platform: 'darwin',
    ram: { totalGb: 16, usedGb: 4 }
  };
  const profile = inspectNodeComputeProfile(node);
  assert.strictEqual(profile.isAppleSilicon, true);
  assert.strictEqual(profile.unifiedRamTotalGb, 16);
  assert.strictEqual(profile.unifiedRamFreeGb, 12);
});

test('inspectNodeComputeProfile handles GPU slots', () => {
  const node = {
    gpus: [{ name: 'RTX 4090', vramGb: 24, vramFreeGb: 20 }]
  };
  const profile = inspectNodeComputeProfile(node);
  assert.strictEqual(profile.slots.length, 1);
  assert.strictEqual(profile.slots[0].vram_total_gb, 24);
  assert.strictEqual(profile.primaryRole, 'llm-worker');
});