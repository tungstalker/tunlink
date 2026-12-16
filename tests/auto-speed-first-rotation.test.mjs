import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelLabManager } from '../src/model-lab.mjs';

// Dữ liệu giống hệt tests/model-lab.test.mjs (test 5)
const BENCH = {
  'fast-node::fast:3b': {
    efficiencyScore: 76,
    qualityScore: 62,
    speedScore: 98,
    resourceScore: 90,
    tokensPerSec: 90,
    grade: 'B',
    categoryScores: { fast_chat: 88, coding: 60, reasoning: 52, vision: 0 }
  },
  'smart-node::smart-coder:14b': {
    efficiencyScore: 91,
    qualityScore: 95,
    speedScore: 40,
    resourceScore: 78,
    tokensPerSec: 14,
    grade: 'S',
    categoryScores: { fast_chat: 74, coding: 95, reasoning: 93, vision: 0 }
  }
};

function makeLab() {
  const lab = Object.create(ModelLabManager.prototype);
  lab.getBenchmarkRecord = (nodeId, model) => BENCH[`${nodeId}::${model}`] || null;
  return lab;
}

test('speed_first: fast-node (98 tok/s) phải thắng smart-node (efficiency 91)', () => {
  const lab = makeLab();
  const fast = lab._rotationFitScore({ nodeId: 'fast-node', model: 'fast:3b' }, 'speed_first', 'coding');
  const smart = lab._rotationFitScore({ nodeId: 'smart-node', model: 'smart-coder:14b' }, 'speed_first', 'coding');
  assert.ok(fast > smart, `expected fast(${fast}) > smart(${smart})`);
});

test('quality_first: smart-node vẫn phải thắng fast-node', () => {
  const lab = makeLab();
  const fast = lab._rotationFitScore({ nodeId: 'fast-node', model: 'fast:3b' }, 'quality_first', 'coding');
  const smart = lab._rotationFitScore({ nodeId: 'smart-node', model: 'smart-coder:14b' }, 'quality_first', 'coding');
  assert.ok(smart > fast, `expected smart(${smart}) > fast(${fast})`);
});

test('_rerankRotationResult hoán đổi recommendation sang fast-node cho speed_first', () => {
  const lab = makeLab();
  const result = {
    ok: true,
    category: 'coding',
    mode: 'speed_first',
    recommendation: { nodeId: 'smart-node', model: 'smart-coder:14b', shouldSwitch: true, pinned: false },
    candidates: [
      { nodeId: 'smart-node', model: 'smart-coder:14b' },
      { nodeId: 'fast-node', model: 'fast:3b' }
    ]
  };
  const out = lab._rerankRotationResult(result, { mode: 'speed_first' });
  assert.equal(out.recommendation.nodeId, 'fast-node');
  assert.equal(out.recommendation.model, 'fast:3b');
  assert.equal(out.candidates[0].nodeId, 'fast-node');
});

test('manual và recommendation đã pin không bị xếp hạng lại', () => {
  const lab = makeLab();
  const base = {
    category: 'coding',
    recommendation: { nodeId: 'smart-node', model: 'smart-coder:14b', shouldSwitch: false, pinned: false },
    candidates: [
      { nodeId: 'smart-node', model: 'smart-coder:14b' },
      { nodeId: 'fast-node', model: 'fast:3b' }
    ]
  };

  const manual = lab._rerankRotationResult({ ...base, mode: 'manual' }, { mode: 'manual' });
  assert.equal(manual.recommendation.nodeId, 'smart-node');
  assert.equal(manual.recommendation.shouldSwitch, false);

  const pinned = lab._rerankRotationResult(
    { ...base, mode: 'speed_first', recommendation: { ...base.recommendation, pinned: true } },
    { mode: 'speed_first' }
  );
  assert.equal(pinned.recommendation.nodeId, 'smart-node');
});
