import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ProjectHealQueue, HEAL_QUEUE_FILENAME } from '../../src/evolution/project-heal-queue.mjs';

test('ProjectHealQueue initialization and default state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const status = hq.getQueueStatus();
    assert.equal(status.ok, true);
    assert.equal(status.running, false);
    assert.equal(status.paused, false);
    assert.deepEqual(status.counts, { pending: 0, in_progress: 0, proposed: 0, skipped: 0, done: 0, total: 0 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue enqueueIssues and sorting order', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'sample-proj-'));
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const issues = [
      { file: 'src/b.mjs', priority: 'P2', message: 'Low prio', line: 10, fingerprint: 'fp-b' },
      { file: 'src/a.mjs', priority: 'P0', message: 'High prio', line: 5, fingerprint: 'fp-a' },
      { file: 'src/a.mjs', priority: 'P1', message: 'Med prio', line: 1, fingerprint: 'fp-med' }
    ];
    const res = hq.enqueueIssues(projDir, issues);
    assert.equal(res.ok, true);
    assert.equal(res.added, 3);
    assert.equal(res.counts.pending, 3);
    assert.equal(res.queue[0].issue.file, 'src/a.mjs');
    assert.equal(res.queue[0].issue.priority, 'P0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue pause and resume controls', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const pauseRes = hq.pause();
    assert.equal(pauseRes.ok, true);
    assert.equal(pauseRes.paused, true);
    const status = hq.getQueueStatus();
    assert.equal(status.paused, true);
    assert.equal(status.running, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue item update and proposal resolution', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'sample-proj-'));
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const issues = [{ file: 'src/index.mjs', priority: 'P0', message: 'Fix bug', fingerprint: 'fp-fix' }];
    hq.enqueueIssues(projDir, issues);
    const nextItems = hq.getNextPendingItems(projDir, 1);
    assert.equal(nextItems.length, 1);
    const itemId = nextItems[0].id;
    hq.updateItem(projDir, itemId, { branch: 'feat/fix-bug', proposalId: 'prop-123' });
    const updatedStatus = hq.getQueueStatus({ projectPath: projDir });
    assert.equal(updatedStatus.items[0].branch, 'feat/fix-bug');
    const resolved = hq.markProposalResolved('prop-123', 'done');
    assert.equal(resolved, true);
    const finalStatus = hq.getQueueStatus({ projectPath: projDir });
    assert.equal(finalStatus.counts.done, 1);
    assert.equal(finalStatus.counts.pending, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
