import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDirectOllamaPullIntent, extractPreferredQuantFromText, detectTruncatedReply, stitchContinuationText } from '../../src/orchestrator/hf-pull-intent.mjs';

test('hf-pull-intent robust handling of edge cases and health monitor guard', () => {
  assert.strictEqual(parseDirectOllamaPullIntent(null), null);
  assert.strictEqual(parseDirectOllamaPullIntent(undefined), null);
  assert.strictEqual(parseDirectOllamaPullIntent(''), null);
  assert.strictEqual(parseDirectOllamaPullIntent(12345), null);
  assert.strictEqual(extractPreferredQuantFromText(null), '');
  assert.strictEqual(detectTruncatedReply(null), false);
  assert.strictEqual(stitchContinuationText(null, 'test'), 'test');
  const intent = parseDirectOllamaPullIntent('ollama pull hf.co/Qwen/Qwen2.5-7B-Instruct-GGUF:Q4_K_M');
  assert.ok(intent);
  assert.strictEqual(intent.isHuggingFace, true);
});
