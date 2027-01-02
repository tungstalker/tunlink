import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDirectOllamaPullIntent, extractPreferredQuantFromText, detectTruncatedReply, stitchContinuationText } from '../../src/orchestrator/hf-pull-intent.mjs';

test('hf-pull-intent robust handling of edge cases', () => {
  assert.strictEqual(parseDirectOllamaPullIntent(null), null);
  assert.strictEqual(parseDirectOllamaPullIntent(undefined), null);
  assert.strictEqual(parseDirectOllamaPullIntent(''), null);
  assert.strictEqual(parseDirectOllamaPullIntent(12345), null);
  assert.deepStrictEqual(parseDirectOllamaPullIntent({ largeData: true }), null);
  assert.strictEqual(extractPreferredQuantFromText(null), '');
  assert.strictEqual(extractPreferredQuantFromText({}), '');
  assert.strictEqual(detectTruncatedReply(null), false);
  assert.strictEqual(detectTruncatedReply({}), false);
  assert.strictEqual(stitchContinuationText(null, 'test'), 'test');
  assert.strictEqual(stitchContinuationText({}, 'test'), 'test');
});

test('parseDirectOllamaPullIntent parses explicit hf pull', () => {
  const intent = parseDirectOllamaPullIntent('ollama pull hf.co/Qwen/Qwen2.5-7B-Instruct-GGUF:Q4_K_M');
  assert.ok(intent);
  assert.strictEqual(intent.isHuggingFace, true);
  assert.strictEqual(intent.matched, true);
});

test('extractPreferredQuantFromText extracts quant', () => {
  assert.strictEqual(extractPreferredQuantFromText('model Q4_K_M'), 'Q4_K_M');
  assert.strictEqual(extractPreferredQuantFromText(''), '');
});

test('detectTruncatedReply detects length reason', () => {
  assert.strictEqual(detectTruncatedReply('hello', { doneReason: 'length' }), true);
  assert.strictEqual(detectTruncatedReply('hello', {}), false);
});

test('stitchContinuationText stitches', () => {
  assert.strictEqual(stitchContinuationText('abc', ''), 'abc');
  assert.strictEqual(stitchContinuationText('', 'def'), 'def');
});

test('hf-pull-intent additional defensive validation tests', () => {
  assert.strictEqual(parseDirectOllamaPullIntent('hello world'), null);
  assert.strictEqual(extractPreferredQuantFromText('Q4_K_M'), 'Q4_K_M');
});

test('parseDirectOllamaPullIntent handles invalid model string inputs gracefully without throwing', () => {
  assert.strictEqual(parseDirectOllamaPullIntent('invalid_model'), null);
  assert.strictEqual(parseDirectOllamaPullIntent('foo/bar/baz/qux'), null);
  assert.strictEqual(parseDirectOllamaPullIntent('   '), null);
  assert.strictEqual(parseDirectOllamaPullIntent(false), null);
});

test('hf-pull-intent handles empty and boundary inputs cleanly', () => {
  assert.strictEqual(parseDirectOllamaPullIntent(''), null);
  assert.strictEqual(parseDirectOllamaPullIntent(null), null);
  assert.strictEqual(parseDirectOllamaPullIntent(undefined), null);
});

test('hfPullIntent helper and parseDirectOllamaPullIntent defensive validation', () => {
  assert.equal(parseDirectOllamaPullIntent(null), null);
  assert.equal(parseDirectOllamaPullIntent(undefined), null);
  assert.equal(parseDirectOllamaPullIntent(''), null);
  assert.equal(parseDirectOllamaPullIntent(12345), null);
  const res = parseDirectOllamaPullIntent('ollama pull qwen2.5');
  assert.ok(res === null || res.matched === true);
});

test('hf-pull-intent advanced defensive and boundary checks', () => {
  assert.strictEqual(extractPreferredQuantFromText(() => {}), '');
  assert.strictEqual(detectTruncatedReply(() => {}), false);
  assert.strictEqual(stitchContinuationText(() => {}, 'extra'), '');
  assert.strictEqual(parseDirectOllamaPullIntent({}), null);
  assert.strictEqual(parseDirectOllamaPullIntent('https://huggingface.co/unsloth/Qwen2.5-7B-Instruct-GGUF'), null);
});
