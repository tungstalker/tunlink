import test from 'node:test';
import assert from 'node:assert/strict';
import { selectDynamicNumCtx, snapToCtxPreset, parseModelContextLimit, resolveContextPolicy } from '../../src/routing/context-policy.mjs';

test('selectDynamicNumCtx respects headroom and bounds', () => {
  const ctx = selectDynamicNumCtx({ estimatedInputTokens: 1000, outputHeadroom: 1048, nodeMaxContext: 32768 });
  assert.ok(ctx >= 8192);
  assert.ok(ctx <= 32768);
});

test('snapToCtxPreset snaps to correct tier', () => {
  assert.equal(snapToCtxPreset(10000), 8192);
  assert.equal(snapToCtxPreset(70000), 65536);
});

test('parseModelContextLimit extracts context from model name', () => {
  assert.equal(parseModelContextLimit('qwen2.5-7b-instruct-128k'), 131072);
  assert.equal(parseModelContextLimit('llama3-8b-32k'), 32768);
  assert.equal(parseModelContextLimit('unknown-model'), 16384);
});

test('resolveContextPolicy matches registered routes and falls back', () => {
  const match = resolveContextPolicy('help-requests');
  assert.equal(match.matched, true);
  assert.equal(match.handlerKind, 'help-requests');

  const unmatch = resolveContextPolicy('unknown-context');
  assert.equal(unmatch.matched, false);
  assert.equal(unmatch.handlerKind, 'default');
});
