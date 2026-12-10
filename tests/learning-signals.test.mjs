import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LearningSignalsManager } from '../src/learning-signals.mjs';

test('LearningSignalsManager records JSONL, redacts secrets, detects 90s implicit signals, votes and stats', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-learn-test-'));
  try {
    const mgr = new LearningSignalsManager({ dataDir: tmpDir, maxLines: 12 });

    // 1. Secret redaction check
    const s1 = mgr.recordInteraction({
      conversationId: 'conv-1',
      messageId: 'msg-1',
      nodeId: 'node-a',
      engine: 'local-ai',
      model: 'qwen2.5-coder:14b',
      latencyMs: 1200,
      tokensPerSec: 45,
      promptExcerpt: 'Fix API key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 and AIzaSyDummyKey1234567890123456789012345',
      replyExcerpt: 'Use Bearer ghp_123456789012345678901234567890123456 safely.'
    });
    assert.ok(!s1.promptExcerpt.includes('sk-proj-'));
    assert.ok(!s1.promptExcerpt.includes('AIzaSy'));
    assert.ok(!s1.replyExcerpt.includes('ghp_'));
    assert.match(s1.promptExcerpt, /\[REDACTED_SECRET\]/);

    // 2. Implicit retry_within_90s when same model & similar prompt within 90s
    const s2 = mgr.recordInteraction({
      conversationId: 'conv-1',
      messageId: 'msg-2',
      nodeId: 'node-a',
      engine: 'local-ai',
      model: 'qwen2.5-coder:14b',
      latencyMs: 900,
      tokensPerSec: 50,
      promptExcerpt: 'Fix API key [REDACTED_SECRET] and [REDACTED_SECRET]',
      replyExcerpt: 'Done cleanly.'
    });
    assert.equal(s2.implicitSignal, 'completed_clean');

    // 3. Implicit switched_model when model changes within 90s
    const s3 = mgr.recordInteraction({
      conversationId: 'conv-1',
      messageId: 'msg-3',
      nodeId: 'node-a',
      engine: 'strata',
      model: 'qwen4:35b-a3b',
      latencyMs: 1500,
      tokensPerSec: 38,
      promptExcerpt: 'Write architecture plan for TunLink',
      replyExcerpt: 'Here is the plan.'
    });

    const listed = mgr.listSignals({ limit: 10 });
    const byId = new Map(listed.map((r) => [r.id, r]));
    assert.equal(byId.get(s1.id).implicitSignal, 'retry_within_90s');
    assert.equal(byId.get(s2.id).implicitSignal, 'switched_model');
    assert.equal(byId.get(s3.id).implicitSignal, 'completed_clean');

    // 4. Vote 👍 / 👎 with secret-redacted note
    const fb = mgr.recordFeedback({
      messageId: 'msg-3',
      vote: 'down',
      note: 'Quá chậm • token=ghp_123456789012345678901234567890123456'
    });
    assert.equal(fb.userVote, 'down');
    assert.ok(!fb.userNote.includes('ghp_'));

    const fbUp = mgr.recordFeedback({ signalId: s2.id, vote: 'up' });
    assert.equal(fbUp.userVote, 'up');

    const stats = mgr.getLearningStats();
    assert.equal(stats.ok, true);
    assert.equal(stats.summary.total, 3);
    assert.equal(stats.summary.upVotes, 1);
    assert.equal(stats.summary.downVotes, 1);

    // 5. Log rotation when exceeding maxLines
    for (let i = 0; i < 16; i++) {
      mgr.recordInteraction({
        conversationId: `conv-rot-${i}`,
        messageId: `msg-rot-${i}`,
        nodeId: 'node-a',
        runtime: 'ollama',
        model: 'qwen3:8b',
        promptExcerpt: `Turn ${i}`,
        replyExcerpt: `Answer ${i}`
      });
    }
    const rawLines = fs.readFileSync(path.join(tmpDir, 'learning-signals.jsonl'), 'utf8').trim().split('\n');
    assert.ok(rawLines.length <= 12, `Expected rotated lines <= 12, got ${rawLines.length}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
