import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import { AiPoolManager, isRateLimitError } from '../src/ai-pool.mjs';
import { runCliWithRotation, isCliQuotaError } from '../src/executor.mjs';
import { SwarmOrchestrator, isCliOrShellFailoverEligible } from '../src/swarm.mjs';
import { selectSmartComputeStrategy } from '../src/autonomous-router.mjs';
import { getSharedCircuitBreakers, nodeEngineKey, cliAccountKey } from '../src/circuit-breaker.mjs';

describe('CLI Rotation Quota Auto-Failover Across CLIs & Local AI', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-cli-failover-'));
    getSharedCircuitBreakers().resetAll();
  });

  afterEach(() => {
    getSharedCircuitBreakers().resetAll();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('detects English and Vietnamese CLI quota/rate-limit/cooldown exhaustion strings', () => {
    const samples = [
      'Error 429 RESOURCE_EXHAUSTED: quota exceeded',
      "You've hit your limit · resets in 4h 12m",
      '5-hour limit reached for your session',
      'TooManyRequests: daily limit reached',
      'Kênh CLI hết quota tạm thời',
      'Tất cả CLI trên máy này đang cooldown',
      'Tất cả CLI/tài khoản trong vòng xoay đều thất bại hoặc hết hạn mức.'
    ];
    for (const s of samples) {
      assert.equal(isRateLimitError(s), true, `isRateLimitError should match: ${s}`);
      assert.equal(isCliQuotaError(s), true, `isCliQuotaError should match: ${s}`);
      assert.equal(isCliOrShellFailoverEligible('gemini', { ok: false, output: s }), true);
      assert.equal(isCliOrShellFailoverEligible('claude', { ok: true, output: s }), true);
    }
    assert.equal(
      isCliOrShellFailoverEligible('claude', { ok: true, output: 'Đã hoàn tất phân tích hệ thống.' }),
      false
    );
  });

  it('buildCliRotationPlan adds cross-CLI fallbacks and skips circuit-open / cooldown CLIs', () => {
    const pool = new AiPoolManager({
      vaultPath: path.join(tmpDir, 'vault.enc.json'),
      cliProfilesDir: path.join(tmpDir, 'profiles'),
      isTest: true
    });
    pool.upsertCliAccount({ label: 'gem-1', engine: 'gemini', accountEmail: 'g1@example.com', enabled: true });
    pool.upsertCliAccount({ label: 'cla-1', engine: 'claude', accountEmail: 'c1@example.com', enabled: true });

    const planSpecific = pool.buildCliRotationPlan({
      requestedEngine: 'gemini',
      availableClis: ['gemini', 'claude', 'codex'],
      nodeId: 'node-win'
    });
    assert.equal(planSpecific[0].engine, 'gemini');
    assert.ok(planSpecific.some((s) => s.engine === 'claude'), 'Should include other installed CLIs for cross-CLI failover');
    assert.ok(planSpecific.some((s) => s.engine === 'codex'), 'Should include codex fallback');

    // Simulate gemini quota exhaustion on g1 -> puts g1 in cooldown AND opens engine breaker when no other gemini account exists
    const g1 = pool.getPublicState().cliAccounts.find((a) => a.accountEmail === 'g1@example.com');
    pool.reportCliResult({ engine: 'gemini', accountId: g1.id, ok: false, output: 'RESOURCE_EXHAUSTED: quota exceeded' });

    const planAfterCooldown = pool.buildCliRotationPlan({
      requestedEngine: 'auto-rotate',
      availableClis: ['gemini', 'claude'],
      nodeId: 'node-win'
    });
    assert.equal(planAfterCooldown.length, 1);
    assert.equal(planAfterCooldown[0].engine, 'claude', 'Should skip cooled-down gemini and start with healthy claude');
  });

  it('runCliWithRotation rotates past exitCode=0 silent quota responses to next CLI', async () => {
    const pool = new AiPoolManager({
      vaultPath: path.join(tmpDir, 'vault2.enc.json'),
      cliProfilesDir: path.join(tmpDir, 'profiles2'),
      isTest: true
    });
    pool.vault.rotation.strategy = 'priority-failover';
    pool.vault.rotation.cliOrder = ['gemini', 'claude', 'codex'];

    const calls = [];
    const res = await runCliWithRotation({
      requestedEngine: 'gemini',
      instruction: 'Fix bug',
      cwd: tmpDir,
      aiPool: pool,
      availableClis: ['gemini', 'claude', 'codex'],
      nodeId: 'node-a',
      _runCliAgent: async ({ engine }) => {
        calls.push(engine);
        if (engine === 'gemini') {
          return { exitCode: 0, output: "You've hit your limit · resets in 2h", logs: [] };
        }
        if (engine === 'claude') {
          return { exitCode: 1, output: 'Error 429: too many requests', logs: [] };
        }
        return { exitCode: 0, output: 'Fixed via codex!', logs: [] };
      }
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.usedEngine, 'codex');
    assert.equal(res.output, 'Fixed via codex!');
    assert.ok(calls.includes('gemini') && calls.includes('claude') && calls.includes('codex'));
  });

  it('SwarmOrchestrator.callNodeAi fails over exhausted Node A CLI -> Node B healthy CLI -> Local AI GPU', async () => {
    const mockNodes = [
      {
        nodeId: 'node-win',
        nodeName: 'Win-CLI',
        online: true,
        isSelf: true,
        agents: {
          gemini: { id: 'gemini', available: true },
          claude: { id: 'claude', available: true }
        },
        ollama: { available: false, models: [] },
        ram: { totalGb: 16 }
      },
      {
        nodeId: 'node-peer-cli',
        nodeName: 'Mac-CLI',
        online: true,
        agents: {
          codex: { id: 'codex', available: true }
        },
        ollama: { available: false, models: [] },
        ram: { totalGb: 16 }
      },
      {
        nodeId: 'node-gpu',
        nodeName: 'tun-ubun-3080',
        online: true,
        activeModel: 'qwen4:35b-a3b',
        gpu: { name: 'RTX 3080', vramGb: 24 },
        ram: { totalGb: 64 },
        ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }
      }
    ];

    const calls = [];
    let failPeerCli = false;
    const swarm = new SwarmOrchestrator({
      getConfig: () => ({
        nodeId: 'node-win',
        nodeName: 'Win-CLI',
        ollamaUrl: 'http://127.0.0.1:11434',
        mediaStorage: { blockMediaToCloudApi: true }
      }),
      getLinkedNodes: async () => mockNodes,
      resolveTarget: (id) => {
        const n = mockNodes.find((x) => x.nodeId === id);
        return n ? { isSelf: Boolean(n.isSelf), node: n } : null;
      },
      aiPool: {
        getPublicState: () => ({ activeApiCount: 1, apiProviders: [{ id: 'p1', provider: 'openai', enabled: true, hasKey: true, inCooldown: false }], rotation: { fallbackToExternalApi: true } })
      },
      callMeshExternalApi: async () => {
        calls.push('external-api');
        return { reply: 'Cloud response', providerName: 'OpenAI', model: 'gpt-4o' };
      }
    });

    // Stub _callNodeAiCore low-level execution by mocking dispatchWorkerSubtask and remote local-ai behavior
    const origCore = swarm._callNodeAiCore.bind(swarm);
    swarm.dispatchWorkerSubtask = async ({ targetNodeId, engine }) => {
      calls.push(`cli:${targetNodeId}:${engine}`);
      if (targetNodeId === 'node-win') {
        return { ok: false, exitCode: 1, quotaExhausted: true, engine, output: 'Error 429: quota exceeded' };
      }
      if (targetNodeId === 'node-peer-cli') {
        if (failPeerCli) {
          return { ok: false, exitCode: 1, quotaExhausted: true, engine, output: 'Usage limit reached' };
        }
        return { ok: true, exitCode: 0, usedEngine: 'codex', model: 'codex', output: 'Solved on Mac CLI' };
      }
      return { ok: false, exitCode: 1, output: 'Unavailable' };
    };
    swarm._callNodeAiCore = async (args) => {
      if (args.engine === 'local-ai' && args.targetNodeId === 'node-gpu') {
        calls.push(`local:${args.targetNodeId}:${args.model}`);
        return { ok: true, nodeId: 'node-gpu', nodeName: 'tun-ubun-3080', engine: 'local-ai', model: 'qwen4:35b-a3b', reply: 'Solved by Local AI qwen4!' };
      }
      return origCore(args);
    };

    // Case 1: Node A CLI hits quota -> succeeds on Node B healthy CLI
    const peerRes = await swarm.callNodeAi({ targetNodeId: 'node-win', engine: 'auto-rotate', prompt: 'Hello' });
    assert.equal(peerRes.ok, true);
    assert.equal(peerRes.failover, true);
    assert.equal(peerRes.nodeId, 'node-peer-cli');
    assert.equal(peerRes.reply, 'Solved on Mac CLI');

    // Case 2: Both CLI nodes exhausted AND image attached (media shield active -> MUST skip external-api and route to Local AI GPU!)
    calls.length = 0;
    failPeerCli = true;
    try { swarm.breakers.resetAll?.(); } catch {}
    const localRes = await swarm.callNodeAi({
      targetNodeId: 'node-win',
      engine: 'auto-rotate',
      prompt: 'Analyze attached diagram',
      imageParts: [{ base64: 'AAA', mimeType: 'image/png' }]
    });
    assert.equal(localRes.ok, true);
    assert.equal(localRes.failover, true);
    assert.equal(localRes.engine, 'local-ai');
    assert.equal(localRes.nodeId, 'node-gpu');
    assert.equal(localRes.model, 'qwen4:35b-a3b');
    assert.equal(calls.includes('external-api'), false, 'Media privacy shield must skip external-api on CLI failover');
  });

  it('_failoverWorkerSubtask iterates through multiple Local AI nodes until one succeeds', async () => {
    const swarm = new SwarmOrchestrator({
      getConfig: () => ({ nodeId: 'node-a', nodeName: 'NodeA' }),
      getLinkedNodes: async () => []
    });

    const roster = [
      {
        nodeId: 'node-cli-busy',
        nodeName: 'NodeCli',
        online: true,
        clis: ['gemini'],
        ollamaAvailable: false,
        models: []
      },
      {
        nodeId: 'node-local-dead',
        nodeName: 'LocalDead',
        online: true,
        gpu: { vramGb: 16 },
        vramGb: 16,
        ollamaAvailable: true,
        activeModel: 'qwen2.5:14b',
        models: ['qwen2.5:14b']
      },
      {
        nodeId: 'node-local-healthy',
        nodeName: 'tun-ubun-3080',
        online: true,
        gpu: { vramGb: 12 },
        vramGb: 12,
        ollamaAvailable: true,
        activeModel: 'qwen4:35b-a3b',
        models: ['qwen4:35b-a3b']
      }
    ];

    const triedTargets = [];
    swarm.dispatchWorkerSubtask = async ({ targetNodeId, engine, model }) => {
      triedTargets.push(`${targetNodeId}:${engine}`);
      if (targetNodeId === 'node-cli-busy') {
        return { ok: false, exitCode: 1, quotaExhausted: true, output: '429 quota exceeded' };
      }
      if (targetNodeId === 'node-local-dead') {
        throw new Error('ECONNREFUSED Ollama');
      }
      return { ok: true, exitCode: 0, engine, model, output: 'Completed on qwen4 GPU' };
    };

    const sub = { id: 's1', title: 'Code module', engine: 'gemini', model: 'gemini-2.5-pro', targetNodeId: 'node-a', targetNodeName: 'NodeA', targetFiles: [] };
    const job = { id: 'job-1', hostNodeId: 'node-a', progressSteps: [], downloads: [] };

    const rec = await swarm._failoverWorkerSubtask({
      job,
      sub,
      roster,
      effectiveInstruction: 'Implement module',
      prevEngine: 'gemini',
      failReason: '429 quota exceeded'
    });

    assert.equal(rec.recovered, true);
    assert.equal(sub.engine, 'local-ai');
    assert.equal(sub.targetNodeId, 'node-local-healthy');
    assert.match(rec.result.output, /Completed on qwen4 GPU/);
    assert.deepEqual(triedTargets, [
      'node-cli-busy:auto-rotate',
      'node-local-dead:local-ai',
      'node-local-healthy:local-ai'
    ]);
  });

  it('selectSmartComputeStrategy routes around circuit-open CLI to healthy CLI or Local AI GPU', () => {
    const pool = new AiPoolManager({
      vaultPath: path.join(tmpDir, 'vault3.enc.json'),
      cliProfilesDir: path.join(tmpDir, 'profiles3'),
      isTest: true
    });
    const breakers = getSharedCircuitBreakers();
    breakers.failure(nodeEngineKey('node-1', 'gemini'), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
    breakers.failure(nodeEngineKey('node-1', 'gemini'), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
    breakers.failure(nodeEngineKey('node-1', 'gemini'), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
    // Also mark pool breaker for gemini default open
    pool.breakers.failure(cliAccountKey('gemini', ''), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
    pool.breakers.failure(cliAccountKey('gemini', ''), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
    pool.breakers.failure(cliAccountKey('gemini', ''), { rateLimit: true, cooldownMs: 60000, error: 'quota' });

    const roster = [
      {
        nodeId: 'node-1',
        nodeName: 'Win-Dev',
        online: true,
        isSelf: true,
        clis: ['gemini', 'claude'],
        ollamaAvailable: true,
        models: ['qwen4:35b-a3b'],
        activeModel: 'qwen4:35b-a3b',
        vramGb: 24,
        ramGb: 32
      }
    ];

    const s1 = selectSmartComputeStrategy({
      instruction: 'Refactor code',
      roster,
      aiPool: pool,
      preferredLead: { nodeId: 'node-1', engine: 'gemini', model: 'gemini-2.5-pro' }
    });
    assert.equal(s1.leadAi.engine, 'auto-rotate');
    assert.equal(s1.leadAi.model, 'claude', 'Should switch from open gemini to healthy claude on same node');

    // Now open claude too -> must route to Local AI GPU!
    for (let i = 0; i < 3; i++) {
      breakers.failure(nodeEngineKey('node-1', 'claude'), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
      pool.breakers.failure(cliAccountKey('claude', ''), { rateLimit: true, cooldownMs: 60000, error: 'quota' });
    }
    const s2 = selectSmartComputeStrategy({
      instruction: 'Refactor code',
      roster,
      aiPool: pool,
      preferredLead: { nodeId: 'node-1', engine: 'auto-rotate', model: 'gemini' }
    });
    assert.equal(s2.leadAi.engine, 'local-ai');
    assert.equal(s2.leadAi.model, 'qwen4:35b-a3b');
  });
});
