import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPartWeight,
  isDecomposable,
  decomposeTask
} from '../src/task-decomposer.mjs';
import { parseModelContextLimit } from '../src/capability-routing.mjs';

test('multiNode mode decomposes compact Vietnamese multi-clause requests with part weights', () => {
  const prompt = 'Hãy thiết kế kiến trúc backend API mới cho TunLink để hỗ trợ tự động chia tải đa máy đồng thời tóm tắt tài liệu README hiện tại và kiểm tra unit test CSS giao diện cho thật gọn nhẹ, dễ dùng trên cả desktop lẫn mobile.';
  assert.equal(isDecomposable(prompt, { multiNode: false }), false);
  assert.equal(isDecomposable(prompt, { multiNode: true }), true);

  const dec = decomposeTask(prompt, { maxParts: 4, multiNode: true });
  assert.ok(dec.parts.length >= 2, `expected >= 2 parts, got ${dec.parts.length}`);
  assert.ok(dec.parts.every((p) => ['light', 'heavy'].includes(p.weight)));
  assert.equal(classifyPartWeight('tóm tắt tài liệu README ngắn gọn'), 'light');
  assert.equal(classifyPartWeight('thiết kế kiến trúc backend database và security'), 'heavy');
});

test('parseModelContextLimit scales modern long-context models generously', () => {
  assert.ok(parseModelContextLimit('qwen4:35b-a3b') >= 131072);
  assert.ok(parseModelContextLimit('qwen2.5:3b') >= 32768);
  assert.ok(parseModelContextLimit('gemma3:4b') >= 32768);
  assert.ok(parseModelContextLimit('qwen3:8b') >= 65536);
  assert.equal(parseModelContextLimit('custom-1m'), 1048576);
});
