import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ContributorReviewQueue,
  classifyCoreSecuritySensitivity,
  evaluateEvolutionWriteAccess,
  OvernightDailyController
} from '../src/evolution/index.mjs';
import { OwnerSovereigntyGuard } from '../src/owner-sovereignty.mjs';
import { handleOvernightDailyRoutes } from '../src/routes/overnight-daily-routes.mjs';
import { handleMemoryProfilesRoutes } from '../src/routes/memory-profiles-routes.mjs';
import {
  DailyTaskManager,
  TUNLINK_SELF_EVOLVE_DAILY_TASK_ID,
  ensureBuiltInDailyTasks
} from '../src/daily-tasks.mjs';

function makeMockRes() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(s, h) { this.statusCode = s; Object.assign(this.headers, h || {}); },
    end(d) { this.body = d; }
  };
}

function makeSendJson() {
  return (res, status, data) => {
    res.statusCode = status;
    res.body = data;
  };
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Owner/Contributor governance enforces TungStalker approval and routes contributor edits to AI proposal queue', () => {
  const sens = classifyCoreSecuritySensitivity(['src/server.mjs', 'src/auth.mjs', 'custom-modules/my-plugin/module.json']);
  assert.equal(sens.touchesCoreOrSecurity, true);
  assert.deepEqual(sens.layer1Files, ['src/auth.mjs']);
  assert.deepEqual(sens.coreFiles, ['src/server.mjs']);
  assert.deepEqual(sens.safeCustomFiles, ['custom-modules/my-plugin/module.json']);

  const coreBlocked = evaluateEvolutionWriteAccess({
    targetPath: 'src/server.mjs',
    ownerDevMode: false,
    contributor: 'dev-alice'
  });
  assert.equal(coreBlocked.allowed, false);
  assert.equal(coreBlocked.code, 'SOURCE_EVOLUTION_OWNER_ONLY');
  assert.equal(coreBlocked.requireContributorAiAggregation, true);
  assert.equal(coreBlocked.reviewEndpoint, '/api/evolution/contributor-proposals');
  assert.match(coreBlocked.aiReviewDirective.instruction, /TungStalker/);
  assert.match(coreBlocked.aiReviewDirective.instruction, /dev-alice/);

  const l1Blocked = evaluateEvolutionWriteAccess({
    targetPath: 'src/auth.mjs',
    ownerDevMode: false,
    contributor: 'dev-bob'
  });
  assert.equal(l1Blocked.allowed, false);
  assert.equal(l1Blocked.code, 'FROZEN_KERNEL_BLOCKED');
  assert.equal(l1Blocked.requireContributorAiAggregation, true);
  assert.equal(l1Blocked.aiReviewDirective.ownerApprovalRequired, true);
});

test('ContributorReviewQueue rejects secrets & traversal, files help ticket, and persists review decisions', () => {
  const tmp = makeTempDir('tunlink-crp-');
  try {
    const tickets = [];
    const queue = new ContributorReviewQueue({
      dataDir: tmp,
      helpRequests: { create: (t) => { tickets.push(t); return t; } }
    });

    assert.throws(
      () => queue.submitProposal({
        title: 'Leak test',
        affectedFiles: ['src/updater.mjs'],
        patch: 'const tok = "ghp_1234567890abcdefghijklmno";'
      }),
      (err) => err.code === 'SECRET_DETECTED' && err.statusCode === 400
    );

    assert.throws(
      () => queue.submitProposal({
        title: 'Traversal test',
        affectedFiles: ['../outside.mjs']
      }),
      (err) => err.code === 'CUSTOM_MODULE_PATH_ESCAPE' && err.statusCode === 400
    );

    const created = queue.submitProposal({
      contributor: 'dev-alice',
      contributorNodeId: 'node-alice',
      title: 'Optimize updater timeout',
      summary: 'Adjust retry interval slightly',
      affectedFiles: ['src/updater.mjs'],
      securityImpact: 'low',
      verification: 'node --test tests/updater-dirty-guard.test.mjs'
    });
    assert.equal(created.ok, true);
    assert.equal(created.proposal.status, 'pending');
    assert.equal(tickets.length, 1);
    assert.match(tickets[0].title, /dev-alice/);

    const reviewed = queue.reviewProposal(created.proposal.id, {
      decision: 'approve',
      ownerNote: 'Looks safe for next release',
      reviewedBy: 'TungStalker'
    });
    assert.equal(reviewed.proposal.status, 'approved');
    assert.equal(reviewed.proposal.reviewedBy, 'TungStalker');
    assert.equal(queue.listProposals({ status: 'approved' }).counts.approved, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Security gates block owner_dev_mode=true and proposal review without verified Owner session', async () => {
  const tmp = makeTempDir('tunlink-sec-gate-');
  try {
    const owner = new OwnerSovereigntyGuard({ dataDir: tmp });
    const enrolled = owner.enrollOwner({ ownerName: 'TungStalker', masterPassphrase: 'Correct-Horse-Battery-99!' });
    assert.equal(enrolled.ok, true);
    const verified = owner.verifyOwner({ ownerName: 'TungStalker', masterPassphrase: 'Correct-Horse-Battery-99!' });
    assert.equal(verified.ok, true);
    const validToken = verified.token;

    const ctrl = new OvernightDailyController({ filePath: path.join(tmp, 'ov.json') });
    const queue = new ContributorReviewQueue({ dataDir: tmp });
    const prop = queue.submitProposal({
      contributor: 'dev-carol',
      title: 'Proposal needing review',
      affectedFiles: ['src/routes/health-routes.mjs']
    }).proposal;

    // 1. PATCH /api/daily-tasks/overnight { owner_dev_mode: true } WITHOUT token -> 403
    const res1 = makeMockRes();
    await handleOvernightDailyRoutes(
      { method: 'PATCH', headers: {} },
      res1,
      {
        phase: 'auth',
        pathname: '/api/daily-tasks/overnight',
        sendJson: makeSendJson(),
        readJsonBody: async () => ({ owner_dev_mode: true }),
        overnightDailyController: ctrl,
        ownerSovereignty: owner,
        contributorReviewQueue: queue
      }
    );
    assert.equal(res1.statusCode, 403);
    assert.equal(ctrl.isOwnerDevModeEnabled(), false);

    // 2. PATCH /api/daily-tasks/overnight { owner_dev_mode: true } WITH valid token -> 200
    const res2 = makeMockRes();
    await handleOvernightDailyRoutes(
      { method: 'PATCH', headers: { 'x-tunlink-owner-token': validToken } },
      res2,
      {
        phase: 'auth',
        pathname: '/api/daily-tasks/overnight',
        sendJson: makeSendJson(),
        readJsonBody: async () => ({ owner_dev_mode: true }),
        overnightDailyController: ctrl,
        ownerSovereignty: owner,
        contributorReviewQueue: queue
      }
    );
    assert.equal(res2.statusCode, 200);
    assert.equal(ctrl.isOwnerDevModeEnabled(), true);

    // 3. POST /api/evolution/contributor-proposals/:id/review WITHOUT token -> 403
    const res3 = makeMockRes();
    await handleOvernightDailyRoutes(
      { method: 'POST', headers: {} },
      res3,
      {
        phase: 'auth',
        pathname: `/api/evolution/contributor-proposals/${prop.id}/review`,
        sendJson: makeSendJson(),
        readJsonBody: async () => ({ decision: 'approve' }),
        contributorReviewQueue: queue,
        ownerSovereignty: owner
      }
    );
    assert.equal(res3.statusCode, 403);

    // 4. POST /api/evolution/contributor-proposals/:id/review WITH valid token -> 200
    const res4 = makeMockRes();
    await handleOvernightDailyRoutes(
      { method: 'POST', headers: { 'x-tunlink-owner-token': validToken } },
      res4,
      {
        phase: 'auth',
        pathname: `/api/evolution/contributor-proposals/${prop.id}/review`,
        sendJson: makeSendJson(),
        readJsonBody: async () => ({ decision: 'approve', ownerNote: 'Approved by owner' }),
        contributorReviewQueue: queue,
        ownerSovereignty: owner
      }
    );
    assert.equal(res4.statusCode, 200);
    assert.equal(res4.body.proposal.status, 'approved');

    // 5. POST /api/memory/profiles { owner_dev_mode: true } WITHOUT token -> 403
    const res5 = makeMockRes();
    await handleMemoryProfilesRoutes(
      { method: 'POST', headers: {} },
      res5,
      {
        phase: 'auth',
        pathname: '/api/memory/profiles',
        url: new URL('http://127.0.0.1:48788/api/memory/profiles'),
        config: { nodeId: 'node-host', nodeName: 'demo-host' },
        sendJson: makeSendJson(),
        readJsonBody: async () => ({ slug: 'demo', name: 'Demo', owner_dev_mode: true }),
        resolveSwarmMemoryHostTarget: async () => ({ isRemoteHost: false }),
        centralMemoryProfiles: { getProfile: () => null, upsertProfile: () => { throw new Error('should not be called'); }, listProfiles: () => [] },
        profileSettingsStore: { getSettings: () => ({}), updateSettings: () => ({ ok: true }) },
        ownerSovereignty: owner
      }
    );
    assert.equal(res5.statusCode, 403);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DailyTaskManager seeds idle self-evolution task and auto-failovers when ticked nodes are offline or throw', async () => {
  const tmp = makeTempDir('tunlink-dt-fo-');
  try {
    const ensured = ensureBuiltInDailyTasks([], undefined, { includeSelfEvolveIdle: true });
    const evoTask = ensured.tasks.find((t) => t.id === TUNLINK_SELF_EVOLVE_DAILY_TASK_ID);
    assert.ok(evoTask);
    assert.equal(evoTask.enabled, true);
    assert.equal(evoTask.autoFailover, true);
    assert.ok(evoTask.conditions.includes('machines_idle'));
    assert.match(evoTask.prompt, /TungStalker/);
    assert.match(evoTask.prompt, /contributor-proposals/);

    // Simulate offline ticked node + android phone + 2 online AI nodes where nodeA throws on dispatch
    const calls = [];
    const nodes = [
      { nodeId: 'phone-1', nodeName: 'Phone', online: true, platform: 'android', deviceType: 'mobile', vramGb: 0, ramGb: 8 },
      { nodeId: 'node-heavy-a', nodeName: 'HeavyA', online: true, platform: 'darwin', deviceType: 'desktop', vramGb: 24, ramGb: 32 },
      { nodeId: 'node-heavy-b', nodeName: 'HeavyB', online: true, platform: 'linux', deviceType: 'desktop', vramGb: 16, ramGb: 32 }
    ];
    const mgr = new DailyTaskManager({
      storagePath: path.join(tmp, 'daily-tasks.json'),
      getConfig: () => ({ nodeId: 'node-host', leadAi: { nodeId: '__auto__', engine: 'auto-smart' } }),
      getLinkedNodes: async () => nodes,
      swarm: {
        submitChatRequest: async (req) => {
          calls.push(req.leadAi.nodeId);
          if (req.leadAi.nodeId === 'node-heavy-a') throw new Error('ECONNREFUSED node-heavy-a offline');
          return { job: { id: `job-${req.leadAi.nodeId}` } };
        }
      }
    });

    const task = mgr.saveTask({
      title: 'Test failover task',
      prompt: 'Audit TunLink',
      scope: 'machines',
      targetNodeIds: ['node-offline-gone'],
      autoFailover: true
    });

    const res = await mgr.runTaskNow(task.id);
    assert.equal(res.ok, true);
    assert.deepEqual(calls, ['node-heavy-a', 'node-heavy-b']);
    assert.equal(res.run.targetNodeId, 'node-heavy-b');
    assert.equal(res.run.failoverChain.length, 1);
    assert.equal(res.run.failoverChain[0].fromNodeId, 'node-heavy-a');
    assert.equal(res.run.failoverChain[0].toNodeId, 'node-heavy-b');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
