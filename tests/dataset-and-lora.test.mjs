import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatasetBuilder } from '../src/dataset-builder.mjs';
import { LoraTrainer } from '../src/lora-trainer.mjs';
import { LearningSignalsManager } from '../src/learning-signals.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gd5-'));
}

test('DatasetBuilder sanitizes secrets + PII, deduplicates, exports ShareGPT/Alpaca JSONL, and warns below 200 samples', () => {
  const dir = makeTmpDir();
  const sig = new LearningSignalsManager({ dataDir: dir });
  sig.recordInteraction({
    messageId: 'u1',
    taskCategory: 'code',
    model: 'qwen3.6',
    promptExcerpt: 'Gửi API cho test@example.com với token ghp_123456789012345678901234567890123456',
    replyExcerpt: 'Gọi 0912345678 để xác nhận và dùng header.',
    userVote: 'up'
  });
  sig.recordInteraction({
    messageId: 'u2',
    taskCategory: 'code',
    model: 'qwen3.6',
    promptExcerpt: 'Gửi API cho test@example.com với token ghp_123456789012345678901234567890123456',
    replyExcerpt: 'Gọi 0912345678 để xác nhận và dùng header.',
    userVote: 'up'
  });
  sig.recordInteraction({
    messageId: 'd1',
    taskCategory: 'code',
    model: 'qwen3.6',
    promptExcerpt: 'Câu trả lời bị đánh 👎',
    replyExcerpt: 'Không được đưa vào dataset',
    userVote: 'down'
  });

  const builder = new DatasetBuilder({ dataDir: dir, learningSignals: sig });
  const sg = builder.buildDataset({ format: 'sharegpt' });
  assert.equal(sg.ok, true);
  assert.equal(sg.count, 1);
  assert.equal(sg.skippedDuplicates, 1);
  assert.ok(sg.warning && sg.warning.includes('200'));

  const sgRaw = fs.readFileSync(sg.path, 'utf8').trim();
  const row = JSON.parse(sgRaw);
  assert.ok(Array.isArray(row.conversations));
  assert.ok(!sgRaw.includes('ghp_123456789012345678901234567890123456'));
  assert.ok(!sgRaw.includes('test@example.com'));
  assert.ok(!sgRaw.includes('0912345678'));

  const alp = builder.buildDataset({ format: 'alpaca' });
  assert.equal(alp.count, 1);
  const alpRow = JSON.parse(fs.readFileSync(alp.path, 'utf8').trim());
  assert.ok(typeof alpRow.instruction === 'string' && typeof alpRow.output === 'string');
});

test('LoraTrainer enforces 10-min <15% GPU idle guard, generates scripts/Modelfile, aborts on user chat, and gates promotion', async () => {
  const dir = makeTmpDir();
  const sig = new LearningSignalsManager({ dataDir: dir });
  sig.recordInteraction({
    messageId: 's1',
    promptExcerpt: 'Cách tạo service systemd trên Ubuntu?',
    replyExcerpt: 'Tạo unit file trong ~/.config/systemd/user/tunlink.service',
    userVote: 'up'
  });

  const builder = new DatasetBuilder({ dataDir: dir, learningSignals: sig });
  const ds = builder.buildDataset({ format: 'sharegpt' });

  let fakeNow = 1_000_000;
  let fakeUtil = 55; // busy initially
  const spawnedChildren = [];
  const fakeSpawn = () => {
    const handlers = {};
    const child = {
      killed: false,
      stdout: { on() {} },
      stderr: { on() {} },
      on(ev, fn) { handlers[ev] = fn; },
      kill(signal) {
        this.killed = signal || true;
        handlers.exit?.(null, signal || 'SIGTERM');
      }
    };
    spawnedChildren.push(child);
    return child;
  };

  const trainer = new LoraTrainer({
    dataDir: dir,
    datasetBuilder: builder,
    idleThresholdMs: 10 * 60 * 1000,
    maxGpuUtilPct: 15,
    gpuProbeFn: async () => ({ available: true, utilPct: fakeUtil, vramUsedMb: 1200, vramTotalMb: 10240 }),
    spawnFn: fakeSpawn,
    nowFn: () => fakeNow
  });

  const prep = trainer.prepareTrainingJob({ datasetPath: ds.path, baseModel: 'qwen2.5-coder:7b', tag: 'test1' });
  assert.equal(prep.ok, true);
  assert.equal(prep.job.ollamaModel, 'tunlink-custom:test1');
  assert.ok(fs.existsSync(prep.job.trainPyPath));
  assert.ok(fs.existsSync(prep.job.modelfilePath));
  assert.ok(fs.existsSync(prep.job.scriptPath));
  assert.ok(fs.readFileSync(prep.job.modelfilePath, 'utf8').includes('FROM qwen2.5-coder:7b'));

  // Blocked while GPU busy (55%)
  const rBusy = await trainer.startTraining(prep.job.id);
  assert.equal(rBusy.blockedByIdleGuard, true);

  // Drop GPU to 4% at t=1_000_000 -> starts idle clock, still < 10 min
  fakeUtil = 4;
  const rWait = await trainer.startTraining(prep.job.id);
  assert.equal(rWait.blockedByIdleGuard, true);

  // Advance 11 minutes at 4% -> passes idle guard & spawns!
  fakeNow += 11 * 60 * 1000;
  const rRun = await trainer.startTraining(prep.job.id);
  assert.equal(rRun.ok, true);
  assert.equal(rRun.started, true);
  assert.equal(spawnedChildren.length, 1);

  // User starts chatting -> instant abort!
  const aborted = trainer.notifyUserChatStarted();
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.reason, 'aborted_for_user_chat');
  assert.equal(spawnedChildren[0].killed, 'SIGTERM');

  // Head-to-head evaluation gate: reject regression, promote improvement
  const rej = await trainer.evaluateAndPromote(prep.job.id, {
    benchmarkFn: async () => ({ baselineScore: 82, candidateScore: 76 })
  });
  assert.equal(rej.promoted, false);
  assert.equal(rej.job.status, 'rejected_regression');

  const pro = await trainer.evaluateAndPromote(prep.job.id, {
    benchmarkFn: async () => ({ baselineScore: 82, candidateScore: 88 })
  });
  assert.equal(pro.promoted, true);
  assert.equal(pro.promotedModel, 'tunlink-custom:test1');
  assert.equal(pro.job.status, 'promoted');
});
