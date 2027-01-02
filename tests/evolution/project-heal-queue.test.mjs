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

test('ProjectHealQueue drain and empty queue handling', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'sample-proj-'));
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const res = await hq.startContinuous({ projectPath: projDir, rescanFirst: false });
    assert.equal(res.ok, true);
    assert.equal(res.stopReason, 'QUEUE_EMPTY');
    assert.equal(res.processed, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue retry cap and skipped items', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'sample-proj-'));
    const mockSelfHealer = {
      runSelfHealForProject: async () => ({ ok: false, reason: 'VERIFY_FAILED' })
    };
    const hq = new ProjectHealQueue({ dataDir: tmpDir, selfHealer: mockSelfHealer });
    const issues = [{ file: 'src/fail.mjs', priority: 'P0', message: 'Fail heal', fingerprint: 'fp-fail' }];
    hq.enqueueIssues(projDir, issues, { maxRetries: 1 });
    const res = await hq.startContinuous({ projectPath: projDir, rescanFirst: false, maxRetries: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, 1);
    const status = hq.getQueueStatus({ projectPath: projDir });
    assert.equal(status.counts.skipped, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue invalid project path handling', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-test-'));
  try {
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const res = hq.enqueueIssues('/non/existent/path/xyz', [{ file: 'a.mjs', message: 'test' }]);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'PROJECT_PATH_MISSING');

    const startRes = await hq.startContinuous({ projectPath: '/non/existent/path/xyz' });
    assert.equal(startRes.ok, false);
    assert.equal(startRes.code, 'PROJECT_PATH_MISSING');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue handles large data payloads and many issues robustly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-large-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'large-proj-'));
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const largeIssues = [];
    for (let i = 0; i < 150; i++) {
      largeIssues.push({
        file: `src/file-${i % 10}.mjs`,
        priority: i % 3 === 0 ? 'P0' : i % 3 === 1 ? 'P1' : 'P2',
        message: `Issue number ${i} with long description payload padding text ...`.repeat(5),
        line: i + 1,
        fingerprint: `fp-large-${i}`
      });
    }
    const res = hq.enqueueIssues(projDir, largeIssues);
    assert.equal(res.ok, true);
    assert.equal(res.added, 150);
    const status = hq.getQueueStatus({ projectPath: projDir });
    assert.equal(status.counts.total, 150);
    assert.equal(status.counts.pending, 150);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue triggers infra circuit breaker on consecutive infra failures', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-breaker-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'breaker-proj-'));
    let callCount = 0;
    const mockSelfHealer = {
      runSelfHealForProject: async () => {
        callCount += 1;
        return { ok: false, reason: 'SWARM_UNAVAILABLE' };
      },
      listProposals: () => ({ proposals: [] })
    };
    const hq = new ProjectHealQueue({ dataDir: tmpDir, selfHealer: mockSelfHealer });
    const issues = [{ file: 'src/infra.mjs', priority: 'P0', message: 'Infra down', fingerprint: 'fp-infra' }];
    hq.enqueueIssues(projDir, issues, { maxRetries: 5 });
    const res = await hq.startContinuous({ projectPath: projDir, rescanFirst: false, infraFailLimit: 2, cooldownMs: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.stopReason, 'INFRA_CIRCUIT_BREAKER');
    assert.equal(callCount, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue should manage queue items and persist state', () => {
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'test-heal-'));
  try {
    const q = new ProjectHealQueue({ dataDir: tmpDir });
    const projPath = path.resolve(tmpDir, 'test-proj');
    fs.mkdirSync(projPath);
    
    const issues = [{ file: 'test.js', line: 1, message: 'error' }];
    const res = q.enqueueIssues(projPath, issues);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.added, 1);
    assert.strictEqual(res.counts.pending, 1);

    const status = q.getQueueStatus({ projectPath: projPath });
    assert.strictEqual(status.items.length, 1);
    assert.strictEqual(status.items[0].issue.file, 'test.js');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue should handle proposal resolution', () => {
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'test-heal-'));
  try {
    const q = new ProjectHealQueue({ dataDir: tmpDir });
    const projPath = path.resolve(tmpDir, 'test-proj');
    fs.mkdirSync(projPath);
    
    q.enqueueIssues(projPath, [{ file: 'a.js', line: 1 }]);
    const item = q.getNextPendingItems(projPath)[0];
    q.updateItem(projPath, item.id, { proposalId: 'prop-123' });
    
    const resolved = q.markProposalResolved('prop-123', 'done');
    assert.strictEqual(resolved, true);
    const status = q.getQueueStatus({ projectPath: projPath });
    assert.strictEqual(status.items[0].status, 'done');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue should handle pause and resume', () => {
  const q = new ProjectHealQueue();
  q.pause();
  const status = q.getQueueStatus();
  assert.strictEqual(status.paused, true);
  assert.strictEqual(status.running, false);
});

test('ProjectHealQueue handles empty and invalid inputs gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-empty-'));
  try {
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    const res = hq.enqueueIssues('', []);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'PROJECT_PATH_MISSING');

    const status = hq.getQueueStatus({ projectPath: '' });
    assert.equal(status.ok, true);
    assert.equal(status.items.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue handles malformed queue entries and incomplete fields gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-malformed-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'proj-malformed-'));
    const hq = new ProjectHealQueue({ dataDir: tmpDir });
    
    // Enqueue a mix of valid and malformed / empty issue objects
    const issues = [
      null,
      undefined,
      {},
      { file: '', message: 'missing file' },
      { file: 'src/valid.mjs', priority: 'P0', message: 'valid issue', fingerprint: 'fp-valid' }
    ];
    
    const res = hq.enqueueIssues(projDir, issues);
    assert.equal(res.ok, true);
    assert.equal(res.added, 1);
    assert.equal(res.counts.pending, 1);
    
    const status = hq.getQueueStatus({ projectPath: projDir });
    assert.equal(status.items.length, 1);
    assert.equal(status.items[0].issue.file, 'src/valid.mjs');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProjectHealQueue handles circuit breaker and max pending proposals threshold', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-queue-breaker-full-'));
  try {
    const projDir = fs.mkdtempSync(path.join(tmpDir, 'proj-breaker-'));
    const mockSelfHealer = {
      listProposals: () => ({ proposals: [{ id: 'p-1', projectPath: projDir, issueFingerprint: 'fp-1' }] }),
      runSelfHealForProject: async () => ({ ok: true, proposal: { id: 'p-2', branch: 'feat/fix' } })
    };
    
    const hq = new ProjectHealQueue({ dataDir: tmpDir, selfHealer: mockSelfHealer });
    hq.enqueueIssues(projDir, [{ file: 'src/a.mjs', priority: 'P0', message: 'test', fingerprint: 'fp-a' }]);
    
    // With maxPendingProposals set to 1, since listProposals returns 1 pending proposal, _checkBreaker should trigger limit
    const res = await hq.startContinuous({ projectPath: projDir, rescanFirst: false, maxPendingProposals: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.stopReason, 'MAX_PENDING_PROPOSALS_REACHED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
