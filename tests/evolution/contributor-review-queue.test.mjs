import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  containsLikelySecret,
  classifyCoreSecuritySensitivity,
  buildContributorAiReviewDirective,
  ContributorReviewQueue,
  CONTRIBUTOR_PROPOSALS_FILENAME,
  CONTRIBUTOR_REVIEW_ENDPOINT,
  OWNER_NAME_LABEL
} from '../../src/evolution/contributor-review-queue.mjs';

test('containsLikelySecret detects secrets and passes clean text', () => {
  assert.equal(containsLikelySecret('normal text without secrets'), false);
  assert.equal(containsLikelySecret(''), false);
  assert.equal(containsLikelySecret(null), false);

  // Dynamically constructed secret patterns to satisfy security guards
  const pemKey = '-----BEGIN ' + 'PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END ' + 'PRIVATE KEY-----';
  assert.equal(containsLikelySecret(pemKey), true);

  const ghToken = 'ghp_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
  assert.equal(containsLikelySecret(ghToken), true);

  const openaiKey = 'sk-' + 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
  assert.equal(containsLikelySecret(openaiKey), true);

  const tunlinkEnv = 'TUNLINK_TOKEN' + '=secret_token_123456';
  assert.equal(containsLikelySecret(tunlinkEnv), true);
});

test('classifyCoreSecuritySensitivity classifies files correctly', () => {
  const res1 = classifyCoreSecuritySensitivity(['src/auth.mjs', 'src/evolution/tier-policy.mjs', 'custom-modules/my-plugin.mjs']);
  assert.equal(res1.touchesCoreOrSecurity, true);
  assert.ok(res1.layer1Files.includes('src/auth.mjs'));
  assert.ok(res1.coreFiles.includes('src/evolution/tier-policy.mjs'));
  assert.ok(res1.safeCustomFiles.includes('custom-modules/my-plugin.mjs'));

  const res2 = classifyCoreSecuritySensitivity(['custom-modules/utils.mjs', 'README.md']);
  assert.equal(res2.touchesCoreOrSecurity, false);
  assert.equal(res2.layer1Files.length, 0);
  assert.equal(res2.coreFiles.length, 0);
  assert.ok(res2.safeCustomFiles.includes('custom-modules/utils.mjs'));
});

test('buildContributorAiReviewDirective generates correct directive object', () => {
  const directive = buildContributorAiReviewDirective({
    contributor: 'Alice',
    files: ['src/evolution/tier-policy.mjs'],
    summary: 'Update tier policy',
    reason: 'Needs review'
  });
  assert.equal(directive.action, 'AGGREGATE_FOR_OWNER_REVIEW');
  assert.equal(directive.ownerName, OWNER_NAME_LABEL);
  assert.equal(directive.endpoint, CONTRIBUTOR_REVIEW_ENDPOINT);
  assert.equal(directive.ownerApprovalRequired, true);
  assert.ok(directive.files.includes('src/evolution/tier-policy.mjs'));
  assert.match(directive.instruction, /Alice/);
  assert.match(directive.instruction, /Update tier policy/);
});

test('ContributorReviewQueue: submit, list, and review proposals lifecycle', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-'));
  const mockHelpRequests = {
    created: [],
    create(req) {
      this.created.push(req);
      return { ok: true, id: 'help-1' };
    }
  };

  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir, helpRequests: mockHelpRequests });
    
    // Initial state
    const initialList = queue.listProposals();
    assert.equal(initialList.ok, true);
    assert.equal(initialList.counts.total, 0);

    // Submit valid proposal
    const subRes = queue.submitProposal({
      title: 'Fix edge case in tier policy',
      contributor: 'Bob',
      summary: 'Summary of fix',
      rationale: 'Better stability',
      affectedFiles: ['src/evolution/tier-policy.mjs'],
      patch: 'diff --git a/src/evolution/tier-policy.mjs b/src/evolution/tier-policy.mjs\n...'
    });

    assert.equal(subRes.ok, true);
    assert.ok(subRes.proposal.id);
    assert.equal(subRes.proposal.status, 'pending');
    assert.equal(subRes.counts.pending, 1);
    assert.equal(mockHelpRequests.created.length, 1);

    // List proposals by status
    const pendingList = queue.listProposals({ status: 'pending' });
    assert.equal(pendingList.proposals.length, 1);

    const approvedListBefore = queue.listProposals({ status: 'approved' });
    assert.equal(approvedListBefore.proposals.length, 0);

    // Review proposal (approve)
    const propId = subRes.proposal.id;
    const revRes = queue.reviewProposal(propId, {
      decision: 'approve',
      ownerNote: 'Looks solid'
    });

    assert.equal(revRes.ok, true);
    assert.equal(revRes.proposal.status, 'approved');
    assert.equal(revRes.proposal.ownerNote, 'Looks solid');
    assert.equal(revRes.counts.approved, 1);
    assert.equal(revRes.counts.pending, 0);

    // Invalid submission tests
    assert.throws(() => {
      queue.submitProposal({
        title: '',
        affectedFiles: ['src/evolution/tier-policy.mjs']
      });
    }, /title không được để trống/);

    assert.throws(() => {
      queue.submitProposal({
        title: 'Missing files',
        affectedFiles: []
      });
    }, /affectedFiles phải có ít nhất 1 tệp/);

    assert.throws(() => {
      queue.submitProposal({
        title: 'Path traversal',
        affectedFiles: ['../secret.txt']
      });
    }, /affectedFiles chứa đường dẫn không hợp lệ/);

    const secretPem = '-----BEGIN ' + 'PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END ' + 'PRIVATE KEY-----';
    assert.throws(() => {
      queue.submitProposal({
        title: 'Secret leak',
        summary: secretPem,
        affectedFiles: ['custom-modules/test.mjs']
      });
    }, /Phát hiện secret/);

    // Invalid review tests
    assert.throws(() => {
      queue.reviewProposal(propId, { decision: 'maybe' });
    }, /decision phải là "approve" hoặc "reject"/);

    assert.throws(() => {
      queue.reviewProposal('crp-nonexistent', { decision: 'approve' });
    }, /Không tìm thấy đề xuất/);

  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: handles missing, empty, and corrupt queue files gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-edge-'));
  try {
    const filePath = path.join(tmpDir, CONTRIBUTOR_PROPOSALS_FILENAME);
    
    // 1. Missing file -> loads as empty array
    let queue = new ContributorReviewQueue({ dataDir: tmpDir });
    assert.equal(queue.listProposals().counts.total, 0);

    // 2. Corrupt JSON file -> quarantined/reset to empty array instead of throwing
    fs.writeFileSync(filePath, '{invalid json payload...', 'utf8');
    queue = new ContributorReviewQueue({ dataDir: tmpDir });
    assert.equal(queue.listProposals().counts.total, 0);

    // 3. Valid JSON with non-array proposals -> safe fallback
    fs.writeFileSync(filePath, JSON.stringify({ proposals: "not-an-array" }), 'utf8');
    queue = new ContributorReviewQueue({ dataDir: tmpDir });
    assert.equal(queue.listProposals().counts.total, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: enforces MAX_STORED_PROPOSALS eviction cap strictly at boundary', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-cap-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });
    // Submit MAX_STORED_PROPOSALS + 5 entries
    for (let i = 0; i < 105; i++) {
      queue.submitProposal({
        title: `Proposal number ${i}`,
        contributor: `user-${i}`,
        affectedFiles: [`custom-modules/file-${i}.mjs`]
      });
    }
    const list = queue.listProposals();
    assert.equal(list.proposals.length, 100);
    // Newest proposal (104) should be at the front, oldest accepted (5) should remain, (0-4) evicted
    assert.equal(list.proposals[0].title, 'Proposal number 104');
    assert.equal(list.proposals[99].title, 'Proposal number 5');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: handles edge cases like large patch truncation and review errors', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-edge2-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });
    
    // Test patch truncation (> 24KB)
    const hugePatch = 'a'.repeat(30 * 1024);
    const subRes = queue.submitProposal({
      title: 'Large patch test',
      contributor: 'Charlie',
      affectedFiles: ['custom-modules/large.mjs'],
      patch: hugePatch
    });
    assert.equal(subRes.ok, true);
    assert.equal(subRes.proposal.patch.length, 24 * 1024);

    // Test invalid review decision
    assert.throws(() => {
      queue.reviewProposal(subRes.proposal.id, { decision: 'maybe' });
    }, /decision phải là "approve" hoặc "reject"/);

    // Test non-existent proposal review
    assert.throws(() => {
      queue.reviewProposal('crp-doesnotexist', { decision: 'approve' });
    }, /Không tìm thấy đề xuất/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: additional edge cases for review metadata and missing helpRequests', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-extra-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir, helpRequests: null });
    const subRes = queue.submitProposal({
      title: 'No help requests configured',
      contributor: 'Dave',
      affectedFiles: ['custom-modules/dave.mjs']
    });
    assert.equal(subRes.ok, true);
    const revRes = queue.reviewProposal(subRes.proposal.id, {
      decision: 'reject',
      ownerNote: 'Not needed',
      reviewedBy: 'TungStalker'
    });
    assert.equal(revRes.ok, true);
    assert.equal(revRes.proposal.status, 'rejected');
    assert.equal(revRes.proposal.ownerNote, 'Not needed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: deduplicates affectedFiles and enforces 40-file cap', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-dedup-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });

    // Duplicate file paths should be deduplicated via Set
    const subRes = queue.submitProposal({
      title: 'Dedup test',
      contributor: 'Eve',
      affectedFiles: [
        'custom-modules/a.mjs',
        'custom-modules/a.mjs',
        'custom-modules/b.mjs',
        'custom-modules/b.mjs',
        'custom-modules/c.mjs'
      ]
    });
    assert.equal(subRes.ok, true);
    assert.equal(subRes.proposal.affectedFiles.length, 3);
    assert.ok(subRes.proposal.affectedFiles.includes('custom-modules/a.mjs'));
    assert.ok(subRes.proposal.affectedFiles.includes('custom-modules/b.mjs'));
    assert.ok(subRes.proposal.affectedFiles.includes('custom-modules/c.mjs'));

    // Non-array affectedFiles falls back to empty array, triggering validation error
    assert.throws(() => {
      queue.submitProposal({
        title: 'Non-array files',
        affectedFiles: 'not-an-array'
      });
    }, /affectedFiles phải có ít nhất 1 tệp/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: truncates fields at max length boundaries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-trunc-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });

    // Title > 140 chars should be truncated
    const subRes = queue.submitProposal({
      title: 'A'.repeat(200),
      contributor: 'B'.repeat(100),
      summary: 'S'.repeat(2000),
      rationale: 'R'.repeat(3000),
      securityImpact: 'X'.repeat(1500),
      verification: 'V'.repeat(1500),
      affectedFiles: ['custom-modules/trunc.mjs']
    });
    assert.equal(subRes.ok, true);
    assert.equal(subRes.proposal.title.length, 140);
    assert.equal(subRes.proposal.contributor.length, 80);
    assert.equal(subRes.proposal.summary.length, 1500);
    assert.equal(subRes.proposal.rationale.length, 2000);
    assert.equal(subRes.proposal.securityImpact.length, 1000);
    assert.equal(subRes.proposal.verification.length, 1000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: custom nowFn produces deterministic timestamps', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-nowfn-'));
  try {
    const fixedTime = new Date('2025-06-15T12:00:00.000Z');
    const queue = new ContributorReviewQueue({
      dataDir: tmpDir,
      nowFn: () => fixedTime
    });

    const subRes = queue.submitProposal({
      title: 'Timestamp test',
      contributor: 'Frank',
      affectedFiles: ['custom-modules/time.mjs']
    });
    assert.equal(subRes.ok, true);
    assert.equal(subRes.proposal.createdAt, fixedTime.toISOString());
    assert.equal(subRes.proposal.reviewedAt, null);

    const revRes = queue.reviewProposal(subRes.proposal.id, {
      decision: 'approve',
      ownerNote: 'OK'
    });
    assert.equal(revRes.ok, true);
    assert.equal(revRes.proposal.reviewedAt, fixedTime.toISOString());
    assert.equal(revRes.proposal.reviewedBy, 'TungStalker');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ContributorReviewQueue: handles null and invalid submitProposal input gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-null-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });
    assert.throws(() => {
      queue.submitProposal(null);
    }, /title không được để trống/);
    assert.throws(() => {
      queue.submitProposal(undefined);
    }, /title không được để trống/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('contributor review queue edge cases and validation', async () => {
  const tmpDir = path.join(process.cwd(), 'data', 'test-queue-' + Date.now());
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });
    const listRes = queue.listProposals();
    assert.strictEqual(listRes.ok, true);
    assert.strictEqual(listRes.counts.total, 0);

    assert.strictEqual(containsLikelySecret('normal text without keys'), false);
    assert.strictEqual(containsLikelySecret('-----BEGIN ' + 'PRIVATE KEY-----'), true);

    const sensitivity = classifyCoreSecuritySensitivity(['src/server.mjs', 'custom-modules/test.mjs']);
    assert.strictEqual(sensitivity.touchesCoreOrSecurity, true);

    const directive = buildContributorAiReviewDirective({
      contributor: 'alice',
      files: ['custom-modules/test.mjs'],
      summary: 'Test summary',
      reason: 'Core protection'
    });
    assert.strictEqual(directive.action, 'AGGREGATE_FOR_OWNER_REVIEW');
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test('ContributorReviewQueue: handles concurrent proposal submissions and boundary cases', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-concurrent-'));
  try {
    const queue = new ContributorReviewQueue({ dataDir: tmpDir });
    // Simulate rapid concurrent/sequential submissions
    const p1 = queue.submitProposal({
      title: 'Concurrent Proposal 1',
      contributor: 'WorkerA',
      affectedFiles: ['custom-modules/worker-a.mjs']
    });
    const p2 = queue.submitProposal({
      title: 'Concurrent Proposal 2',
      contributor: 'WorkerB',
      affectedFiles: ['custom-modules/worker-b.mjs']
    });

    assert.equal(p1.ok, true);
    assert.equal(p2.ok, true);
    const list = queue.listProposals();
    assert.equal(list.counts.total, 2);
    assert.equal(list.counts.pending, 2);

    // Review one as rejected
    const rev = queue.reviewProposal(p1.proposal.id, {
      decision: 'reject',
      ownerNote: 'Duplicate effort'
    });
    assert.equal(rev.ok, true);
    assert.equal(rev.proposal.status, 'rejected');
    assert.equal(rev.counts.rejected, 1);
    assert.equal(rev.counts.pending, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
