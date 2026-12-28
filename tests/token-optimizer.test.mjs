import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compressMessages } from '../src/token-optimizer.mjs';
import { compactToolOutput, getWorkerFileCharBudget } from '../src/executor.mjs';

test('compressMessages preserves ~20k-char history when activeNumCtx=65536', () => {
  const chunk = 'A'.repeat(2500);
  const messages = [
    { role: 'system', content: 'System prompt' },
    ...Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${i}: ${chunk}`
    }))
  ];

  const withLargeCtx = compressMessages(messages, { activeNumCtx: 65536 });
  assert.equal(withLargeCtx.summarized, false);
  assert.equal(withLargeCtx.messages.length, messages.length);

  const withDefaultCtx = compressMessages(messages);
  assert.equal(withDefaultCtx.summarized, true);
  assert.ok(withDefaultCtx.messages.length < messages.length);
});

test('compactToolOutput spills large stdout/stderr to temp file and keeps head/tail', () => {
  const longText = `HEAD_MARKER\n${'x'.repeat(12000)}\nTAIL_MARKER`;
  const res = compactToolOutput({ text: longText, kind: 'test', jobId: 'job-1', maxChars: 6000 });
  assert.equal(res.truncated, true);
  assert.ok(res.text.includes('HEAD_MARKER'));
  assert.ok(res.text.includes('TAIL_MARKER'));
  assert.ok(res.text.length < longText.length);
  assert.ok(res.spilledPath && fs.existsSync(res.spilledPath));
  assert.equal(fs.readFileSync(res.spilledPath, 'utf8'), longText);
  fs.unlinkSync(res.spilledPath);
});

test('getWorkerFileCharBudget scales with activeNumCtx', () => {
  assert.equal(getWorkerFileCharBudget(8192), 6000);
  assert.equal(getWorkerFileCharBudget(16384), 10000);
  assert.equal(getWorkerFileCharBudget(32768), 16000);
  assert.equal(getWorkerFileCharBudget(65536), 32000);
  assert.equal(getWorkerFileCharBudget(131072), 32000);
});
