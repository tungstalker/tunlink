import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-aipool-v530-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const { AiPoolManager, CLI_MODEL_DEFAULTS, assessApiProviderRisk, assessCliAccountRisk } = await import('../src/ai-pool.mjs');

const MOCK_NODES = [
  {
    nodeId: 'node-win-01',
    nodeName: 'Tung-PC',
    platform: 'win32',
    deviceType: 'desktop',
    online: true,
    agents: {
      agy: { id: 'agy', available: true },
      gemini: { id: 'gemini', available: true },
      claude: { id: 'claude', available: true }
    }
  },
  {
    nodeId: 'node-ubuntu-02',
    nodeName: 'Ubuntu-Worker',
    platform: 'linux',
    deviceType: 'desktop',
    online: true,
    agents: {
      agy: { id: 'agy', available: true },
      gemini: { id: 'gemini', available: true },
      codex: { id: 'codex', available: true }
    }
  },
  {
    nodeId: 'node-android-03',
    nodeName: 'Samsung-M30',
    platform: 'android',
    deviceType: 'mobile',
    online: true,
    agents: {}
  }
];

describe('TunLink v5.3.0 — Per-Worker CLI, Timed Gmail Rotation (5-10h), CLI Model Rotation & Multi-Token API', () => {
  after(() => {
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('1. Auto-assigns exclusive CLI and exclusive Gmail per desktop worker (anti-BAN isolation)', () => {
    const pool = new AiPoolManager();
    pool.updateWorkerPolicy({
      autoAssignGmail: true,
      rotateIntervalHours: 6,
      enforceExclusiveCliPerNode: true,
      enforceExclusiveGmailPerNode: true
    });

    pool.upsertCliAccount({ engine: 'all', accountEmail: 'worker.a1@gmail.com', planTier: 'pro' });
    pool.upsertCliAccount({ engine: 'all', accountEmail: 'worker.a2@gmail.com', planTier: 'pro' });
    pool.upsertCliAccount({ engine: 'all', accountEmail: 'worker.a3@gmail.com', planTier: 'free' });
    pool.upsertCliAccount({ engine: 'all', accountEmail: 'worker.a4@gmail.com', planTier: 'free' });

    const t0 = Date.parse('2026-12-03T00:00:00.000Z');
    const res = pool.reconcileWorkerLeases(MOCK_NODES, { nowMs: t0 });
    assert.equal(res.ok, true);
    assert.equal(res.changed, true);

    const aWin = res.assignments.find((x) => x.nodeId === 'node-win-01');
    const aUbu = res.assignments.find((x) => x.nodeId === 'node-ubuntu-02');
    const aMob = res.assignments.find((x) => x.nodeId === 'node-android-03');

    assert.ok(aWin && aUbu, 'Desktop workers must receive assignments');
    assert.equal(aMob, undefined, 'Android mobile nodes should not consume desktop CLI/Gmail leases');
    assert.ok(aWin.effectiveCli && aUbu.effectiveCli);
    assert.notEqual(aWin.effectiveCli, aUbu.effectiveCli, 'Two workers must receive distinct dedicated CLIs');
    assert.ok(aWin.accountId && aUbu.accountId);
    assert.notEqual(aWin.accountId, aUbu.accountId, 'Two workers must NEVER share the same Gmail concurrently');
    assert.equal(Date.parse(aWin.rotateAt) - t0, 6 * 3600 * 1000, 'Next rotation scheduled in 6 hours');
  });

  it('2. Automatically rotates each worker to a different free Gmail after configured 5-10h interval without collision', () => {
    const pool = new AiPoolManager();
    const stateBefore = pool.getPublicState();
    const winBefore = stateBefore.nodeAssignmentsMap['node-win-01'];
    const ubuBefore = stateBefore.nodeAssignmentsMap['node-ubuntu-02'];

    // Before 6h expires: should NOT rotate
    const t3h = Date.parse('2026-12-03T03:00:00.000Z');
    const mid = pool.reconcileWorkerLeases(MOCK_NODES, { nowMs: t3h });
    assert.equal(mid.changed, false, 'Should not rotate before rotateAt expires');

    // After 6h+1m: both workers automatically switch to different unused Gmails
    const t6h = Date.parse('2026-12-03T06:01:00.000Z');
    const rotated = pool.reconcileWorkerLeases(MOCK_NODES, { nowMs: t6h });
    assert.equal(rotated.changed, true, 'Must auto-rotate after 6 hours');

    const winAfter = rotated.assignments.find((x) => x.nodeId === 'node-win-01');
    const ubuAfter = rotated.assignments.find((x) => x.nodeId === 'node-ubuntu-02');
    assert.notEqual(winAfter.accountId, winBefore.accountId, 'Win worker rotated to a new Gmail');
    assert.notEqual(ubuAfter.accountId, ubuBefore.accountId, 'Ubuntu worker rotated to a new Gmail');
    assert.notEqual(winAfter.accountId, ubuAfter.accountId, 'No collision after timed rotation');
    assert.ok(winAfter.rotationCount >= 1 && ubuAfter.rotationCount >= 1);

    // buildCliRotationPlan for Win worker must NEVER include Ubuntu worker's currently leased Gmail!
    const plan = pool.buildCliRotationPlan({
      requestedEngine: 'auto-rotate',
      availableClis: ['agy', 'gemini', 'claude'],
      nodeId: 'node-win-01',
      instruction: 'Hãy refactor function server.mjs và sửa lỗi bug API'
    });
    assert.ok(plan.length > 0);
    assert.equal(plan[0].accountId, winAfter.accountId, 'First plan step uses worker leased Gmail');
    assert.equal(
      plan.some((s) => s.accountId === ubuAfter.accountId),
      false,
      'Plan must strictly exclude Gmail currently leased to another worker'
    );
    assert.ok(plan[0].model, 'Plan step includes rotated CLI model');
  });

  it('3. Automatically rotates CLI models by task complexity and token-saving mode', () => {
    const pool = new AiPoolManager();
    assert.ok(CLI_MODEL_DEFAULTS.agy && CLI_MODEL_DEFAULTS.claude);

    // auto_smart: fast chat -> saver/fast, coding -> coding, reasoning -> reasoning
    pool.updateWorkerPolicy({ autoRotateCliModels: true, cliModelMode: 'auto_smart' });
    const fastPick = pool.pickCliModelForTask({ engine: 'agy', instruction: 'Chào bạn, tóm tắt nhanh 2 câu nhé' });
    const codePick = pool.pickCliModelForTask({ engine: 'agy', instruction: 'Viết hàm TypeScript refactor endpoint API và unit test' });
    const reasonPick = pool.pickCliModelForTask({ engine: 'agy', instruction: 'Phân tích sâu kiến trúc hệ thống và trade-off thuật toán' });
    assert.equal(fastPick.category, 'fast_chat');
    assert.equal(codePick.category, 'coding');
    assert.equal(reasonPick.category, 'reasoning');
    assert.notEqual(fastPick.model, codePick.model);

    // token_saver: even coding uses saver/cheapest model to save tokens
    pool.updateWorkerPolicy({ cliModelMode: 'token_saver' });
    const saverPick = pool.pickCliModelForTask({ engine: 'agy', instruction: 'Viết script python fix bug' });
    assert.equal(saverPick.model, CLI_MODEL_DEFAULTS.agy.saver);

    // round_robin: cycles through model pool
    pool.updateWorkerPolicy({ cliModelMode: 'round_robin' });
    const r1 = pool.pickCliModelForTask({ engine: 'gemini', instruction: 'test 1' });
    const r2 = pool.pickCliModelForTask({ engine: 'gemini', instruction: 'test 2' });
    assert.notEqual(r1.model, r2.model, 'Round-robin rotates CLI models sequentially');
  });

  it('4. Supports multiple API tokens for same provider (Kimi/Kiwi, Grok) with per-worker affinity & rotation', () => {
    const pool = new AiPoolManager();

    // Bulk add 3 Kimi/Kiwi tokens + 2 Grok tokens (with duplicate ignored)
    const kimiRes = pool.upsertManyApiTokens({
      provider: 'kimi',
      namePrefix: 'Kiwi Pool',
      apiKeys: 'Kiwi Key A | sk-kimi-test-111\nsk-kimi-test-222\nsk-kimi-test-333\nsk-kimi-test-222'
    });
    assert.equal(kimiRes.ok, true);
    assert.equal(kimiRes.count, 3, 'Should add 3 unique Kimi/Kiwi tokens and skip 1 duplicate');
    assert.equal(Array.isArray(kimiRes.skipped) ? kimiRes.skipped.length : kimiRes.skipped, 1);

    const grokRes = pool.upsertManyApiTokens({
      provider: 'grok',
      namePrefix: 'Grok Pool',
      apiKeys: ['xai-grok-test-aaa', 'xai-grok-test-bbb']
    });
    assert.equal(grokRes.count, 2);

    // Add 1 worker-pinned DeepSeek token exclusively for Ubuntu worker
    const pinnedDs = pool.upsertApiProvider({
      provider: 'deepseek',
      name: 'DeepSeek Riêng Ubuntu',
      apiKey: 'sk-ds-ubuntu-only',
      assignedNodeId: 'node-ubuntu-02'
    });
    assert.equal(pinnedDs.assignedNodeId, 'node-ubuntu-02');

    // Risk assessment must NOT false-alarm HIGH risk for multi-token Kimi/Grok pools
    const pub = pool.getPublicState();
    const kimiGroup = pub.providerGroups.find((g) => g.provider === 'kimi');
    assert.equal(kimiGroup.total, 3);
    assert.equal(kimiGroup.active, 3);
    for (const p of pub.apiProviders.filter((x) => x.provider === 'kimi' || x.provider === 'grok')) {
      assert.equal(p.risk?.level, 'low', `Multi-token ${p.provider} must be low risk`);
    }

    // Worker preferences: Win -> kimi, Ubuntu -> grok (note: Ubuntu also has pinned DeepSeek)
    pool.updateWorkerAssignment('node-win-01', { preferredApiProvider: 'kimi' });
    pool.updateWorkerAssignment('node-ubuntu-02', { preferredApiProvider: 'grok' });

    // Win rotates through all 3 Kimi/Kiwi tokens without touching Ubuntu's pinned DeepSeek!
    const winPicks = [
      pool.selectNextApiProvider({ workerNodeId: 'node-win-01' }),
      pool.selectNextApiProvider({ workerNodeId: 'node-win-01' }),
      pool.selectNextApiProvider({ workerNodeId: 'node-win-01' })
    ];
    assert.equal(winPicks.every((p) => p.provider === 'kimi'), true, 'Win worker stays on preferred Kimi/Kiwi pool');
    assert.equal(new Set(winPicks.map((p) => p.id)).size, 3, 'Win worker rotates across all 3 Kimi/Kiwi tokens');

    // Win worker must NEVER be handed Ubuntu's exclusively pinned DeepSeek token
    const allExcludedExceptPinned = pub.apiProviders.filter((x) => x.id !== pinnedDs.id).map((x) => x.id);
    const blockedForWin = pool.selectNextApiProvider({
      workerNodeId: 'node-win-01',
      excludeIds: allExcludedExceptPinned
    });
    assert.equal(blockedForWin, null, 'Worker A must not receive token pinned exclusively to Worker B');

    // Ubuntu worker can use its preferred Grok provider when explicitly selecting grok or when dedicated token matches
    const ubuGrok1 = pool.selectNextApiProvider({ workerNodeId: 'node-ubuntu-02', preferredProvider: 'grok' });
    const ubuGrok2 = pool.selectNextApiProvider({ workerNodeId: 'node-ubuntu-02', preferredProvider: 'grok' });
    assert.equal(ubuGrok1.provider, 'grok');
    assert.equal(ubuGrok2.provider, 'grok');
    assert.notEqual(ubuGrok1.id, ubuGrok2.id, 'Ubuntu worker rotates across its 2 Grok tokens');
  });

  it('5. Applies non-secret Hub worker lease snapshot on remote worker', () => {
    const pool = new AiPoolManager();
    const applied = pool.applyRemoteWorkerLease({
      nodeId: 'node-ubuntu-02',
      nodeName: 'Ubuntu-Worker',
      dedicatedCli: 'codex',
      effectiveCli: 'codex',
      accountId: 'acc-remote-1',
      accountEmail: 'remote.lease@gmail.com',
      rotateAt: '2026-12-03T12:00:00.000Z',
      preferredApiProvider: 'kimi',
      workerPolicy: { cliModelMode: 'token_saver', rotateIntervalHours: 8 }
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.activeLocalLease.effectiveCli, 'codex');
    assert.equal(applied.activeLocalLease.preferredApiProvider, 'kimi');
    const pub = pool.getPublicState();
    assert.equal(pub.activeLocalLease.accountEmail, 'remote.lease@gmail.com');
    assert.equal(pub.workerPolicy.cliModelMode, 'token_saver');
    assert.equal(pub.workerPolicy.rotateIntervalHours, 8);
  });

  it('6. assessApiProviderRisk safely handles null/non-object provider and allProviders entries', () => {
    const nullRisk = assessApiProviderRisk(null, [null, { id: 'p1', provider: 'kimi', enabled: true }], null);
    assert.equal(nullRisk.level, 'low');
    const objRisk = assessApiProviderRisk(
      { id: 'p1', provider: 'kimi', enabled: true },
      [null, undefined, 'bad', { id: 'p1', provider: 'kimi', enabled: true }],
      null
    );
    assert.equal(typeof objRisk.level, 'string');
  });

  it('7. assessCliAccountRisk safely handles null/non-object account and allAccounts entries', () => {
    const nullCliRisk = assessCliAccountRisk(null, [null, { id: 'a1', engine: 'gemini', enabled: true }], null);
    assert.equal(nullCliRisk.level, 'low');
    assert.equal(nullCliRisk.sameEngineCount, 0);
    const objCliRisk = assessCliAccountRisk(
      { id: 'a1', engine: 'gemini', enabled: true },
      [null, undefined, 'bad', { id: 'a1', engine: 'gemini', enabled: true }],
      null
    );
    assert.equal(typeof objCliRisk.level, 'string');
  });
});
