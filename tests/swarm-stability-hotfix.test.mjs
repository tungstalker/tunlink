import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  extractCleanSubtaskTitle,
  isDegenerateSubtaskText,
  normalizeFanOutSubtasks,
  NodeConcurrencyQueue,
  validateAiShellCommand,
  resolveEffectiveShellCwd,
  shouldAutoFanOut,
  enforceHonestPartialFailureSummary,
  shouldNudgeZeroToolActionReply,
  isVerbatimShellSynthesis,
  buildVerbatimShellSynthesis,
  rankLocalFailoverNodes,
  formatFailoverTrail
} from '../src/swarm-stability-guards.mjs';
import { decomposeTask, isDecomposable, runMapReduce } from '../src/task-decomposer.mjs';
import { ActivityMatrix } from '../src/activity-matrix.mjs';
import { runShell, runShellWithProgress } from '../src/executor.mjs';
import { AiPoolManager } from '../src/ai-pool.mjs';
import { ExternalApiAntiBanPacer } from '../src/routing/index.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';
import { planSelfHealRecovery } from '../src/swarm-self-heal.mjs';
import { CircuitBreakerRegistry, apiProviderKey } from '../src/circuit-breaker.mjs';

function makeTempDir(prefix = 'tunlink-hotfix-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockNodes() {
  return [
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      online: true,
      isSelf: true,
      platform: 'linux',
      gpu: { name: 'RTX 3080', vramGb: 24 },
      vramGb: 24,
      ram: { totalGb: 64 },
      ollamaNumParallel: 1,
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
      activeModel: 'qwen4:35b-a3b'
    },
    {
      nodeId: 'node-3070',
      nodeName: 'DESKTOP-NNDGK3C',
      online: true,
      isSelf: false,
      platform: 'win32',
      gpu: { name: 'RTX 3070', vramGb: 8 },
      vramGb: 8,
      ram: { totalGb: 32 },
      ollamaNumParallel: 1,
      ollama: { available: true, models: [{ name: 'qwen3.5:4b' }, { name: 'qwen2.5-coder:7b' }] },
      activeModel: 'qwen2.5-coder:7b'
    }
  ];
}

function makeTestSwarm({ dataDir, nodes = makeMockNodes(), aiPool = null, callMeshExternalApi = null, matrix = null } = {}) {
  const cfg = { nodeId: 'node-3080', nodeName: 'tun-ubun-3080', swarms: {}, ollamaUrl: 'http://127.0.0.1:11434' };
  const swarm = new SwarmOrchestrator({
    dataDir,
    getConfig: () => cfg,
    getLinkedNodes: async () => nodes,
    resolveTarget: (targetId) => {
      const n = nodes.find((x) => x.nodeId === targetId) || nodes[0];
      return { isSelf: n.nodeId === cfg.nodeId, node: n, baseUrl: n.nodeId === cfg.nodeId ? '' : 'http://127.0.0.1:49999', peer: {} };
    },
    peerAuthHeaders: () => ({}),
    aiPool,
    callMeshExternalApi,
    matrix: matrix || new ActivityMatrix()
  });
  swarm.breakers = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 30_000 });
  return swarm;
}

describe('1. Anti-shredding & GPU 1-slot concurrency', () => {
  it('never splits hostnames tun-ubun-3080 / DESKTOP-NNDGK3C at hyphen into stub titles', () => {
    assert.equal(
      extractCleanSubtaskTitle('tun-ubun-3080 xử lý phân tích hiệu năng hệ thống'),
      'tun-ubun-3080 xử lý phân tích hiệu năng hệ thống'
    );
    assert.equal(
      extractCleanSubtaskTitle('### Phân việc đúng sức - DESKTOP-NNDGK3C chạy test'),
      'Phân việc đúng sức'
    );
    assert.equal(isDegenerateSubtaskText('tun'), true);
    assert.equal(isDegenerateSubtaskText('DESKTOP'), true);
    assert.equal(isDegenerateSubtaskText('tun-ubun-3080'), true);
    assert.equal(isDegenerateSubtaskText('### Phân việc đúng sức'), true);
    assert.equal(
      isDegenerateSubtaskText('Phân tích chi tiết nhật ký lỗi backend của cụm máy chủ và đề xuất bản vá tối ưu.'),
      false
    );
  });

  it('collapses hostname/heading fragments into a single unified task', () => {
    const original = [
      '### Phân việc đúng sức cho cụm AI',
      '- tun-ubun-3080',
      '- DESKTOP-NNDGK3C',
      'Thực hiện audit thống nhất toàn bộ kiến trúc hệ thống và báo cáo lỗi ưu tiên.'
    ].join('\n');

    const dec = decomposeTask(original, { multiNode: true });
    for (const part of dec.parts) {
      assert.ok(!/^tun$|^DESKTOP$/i.test(part.title), `Unexpected shredded title: ${part.title}`);
      assert.ok(part.title.length >= 4);
    }

    const norm = normalizeFanOutSubtasks(
      [
        { id: 's1', title: 'tun', prompt: 'tun' },
        { id: 's2', title: 'DESKTOP', prompt: 'DESKTOP' },
        { id: 's3', title: '### Phân việc đúng sức', prompt: '### Phân việc đúng sức' }
      ],
      original
    );
    assert.equal(norm.collapsedToSingle, true);
    assert.equal(norm.plan.length, 1);
    assert.equal(norm.plan[0].prompt, original);
  });

  it('queues same 1-slot GPU node sequentially and starts timeout AFTER queue wait', async () => {
    const dataDir = makeTempDir();
    try {
      const nodes = [makeMockNodes()[0]];
      const swarm = makeTestSwarm({ dataDir, nodes });
      let inFlight = 0;
      let maxConcurrent = 0;
      swarm.callNodeAi = async ({ prompt, signal }) => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        const waitMs = prompt.includes('FIRST') ? 120 : 80;
        try {
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, waitMs);
            if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('ABORTED')); }, { once: true });
          });
          return { ok: true, nodeId: 'node-3080', nodeName: 'tun-ubun-3080', model: 'qwen4:35b-a3b', reply: `ok:${prompt.slice(0, 12)}` };
        } finally {
          inFlight -= 1;
        }
      };

      const res = await swarm.runParallelFanOut({
        rootTaskId: 'gpu-queue-test',
        subtaskTimeoutMs: 150,
        subtasks: [
          { id: 's1', title: 'First heavy GPU task', targetNodeId: 'node-3080', prompt: 'FIRST subtask with sufficient real content characters for GPU slot test' },
          { id: 's2', title: 'Second heavy GPU task', targetNodeId: 'node-3080', prompt: 'SECOND subtask with sufficient real content characters waiting in queue' }
        ]
      });
      assert.equal(maxConcurrent, 1);
      assert.equal(res.succeededCount, 2);
      assert.equal(res.failedCount, 0);
      assert.equal(swarm.matrix.getSnapshot([]).activeCount, 0);
      assert.ok(res.results[1].queued_ms >= 90, `Expected queued_ms >= 90, got ${res.results[1].queued_ms}`);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('2. Zombie ActivityMatrix cleanup & 0/0 step reconciliation', () => {
  it('cleans up ActivityMatrix flows on timeout, throw, and abort (0 zombies)', async () => {
    const matrix = new ActivityMatrix();
    const ctrl = new AbortController();
    const f1 = matrix.beginFlow({ fromNodeId: 'n1', toNodeId: 'n2', detail: 'aborted', signal: ctrl.signal });
    assert.equal(matrix.getSnapshot([]).activeCount, 1);
    ctrl.abort();
    assert.equal(matrix.getSnapshot([]).activeCount, 0);
    assert.equal(matrix.flows.find((f) => f.id === f1)?.status, 'cancelled');

    const f2 = matrix.beginFlow({ fromNodeId: 'n1', toNodeId: 'n2', detail: 'auto-timeout', timeoutMs: 30 });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(matrix.getSnapshot([]).activeCount, 0);
    assert.equal(matrix.flows.find((f) => f.id === f2)?.status, 'error');

    await assert.rejects(
      () => matrix.withFlow({ fromNodeId: 'n1', toNodeId: 'n2', detail: 'throws' }, async () => {
        throw new Error('boom');
      }),
      /boom/
    );
    assert.equal(matrix.getSnapshot([]).activeCount, 0);

    // Also verify runParallelFanOut leaves 0 zombies on timeout
    const dataDir = makeTempDir();
    try {
      const swarm = makeTestSwarm({ dataDir, matrix });
      swarm.callNodeAi = async ({ signal }) => new Promise((_, reject) => {
        const t = setTimeout(() => reject(new Error('late')), 500);
        if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
      });
      const fan = await swarm.runParallelFanOut({
        rootTaskId: 'zombie-timeout',
        subtaskTimeoutMs: 40,
        subtasks: [
          { id: 't1', title: 'Timeout subtask one', targetNodeId: 'node-3080', prompt: 'Long hanging inference task that must time out and clean matrix entry' }
        ]
      });
      assert.equal(fan.failedCount, 1);
      assert.equal(matrix.getSnapshot([]).activeCount, 0);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('closes unstarted 0/0 step jobs cleanly and keeps real jobs resumable', () => {
    const dataDir = makeTempDir();
    try {
      const swarm = makeTestSwarm({ dataDir });
      swarm.jobs = [
        { id: 'job-empty', status: 'running', subtasks: [], progressSteps: [], conversationId: 'c1' },
        { id: 'job-real', status: 'running', subtasks: [{ id: 's1', status: 'pending', title: 'Real subtask' }], progressSteps: [{ id: 'p1', status: 'done', label: 'Plan' }], conversationId: 'c1' }
      ];
      swarm._reconcileInterruptedJobs();

      const emptyJob = swarm.jobs.find((j) => j.id === 'job-empty');
      const realJob = swarm.jobs.find((j) => j.id === 'job-real');
      assert.equal(emptyJob.status, 'cancelled');
      assert.equal(emptyJob.resumable, false);
      assert.equal(emptyJob.expired, true);
      assert.equal(realJob.status, 'error');
      assert.equal(realJob.resumable, true);

      const resumable = swarm.getResumableJobs('c1');
      assert.deepEqual(resumable.map((j) => j.id), ['job-real']);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('3. Shell hallucination & placeholder guard', () => {
  it('blocks unreplaced placeholders before spawning', async () => {
    for (const bad of [
      'adb -s <device_id_1> shell ls',
      'cat <path>',
      'curl -H "Authorization: Bearer <token>" https://example.com/api'
    ]) {
      const chk = validateAiShellCommand(bad);
      assert.equal(chk.ok, false, `Expected block for: ${bad}`);
      assert.equal(chk.code, 'SHELL_PLACEHOLDER_DETECTED');
    }
    const r1 = await runShell('adb -s <device_id_1> shell ls', os.tmpdir());
    assert.equal(r1.blocked, true);
    assert.equal(r1.blockCode, 'SHELL_PLACEHOLDER_DETECTED');
    assert.equal(r1.exitCode, 2);

    const r2 = await runShellWithProgress('cat <path>', os.tmpdir());
    assert.equal(r2.blocked, true);
    assert.equal(r2.blockCode, 'SHELL_PLACEHOLDER_DETECTED');
  });

  it('blocks missing npm scripts and returns real scripts from package.json', async () => {
    const tmpProj = makeTempDir('tunlink-pkg-');
    try {
      fs.writeFileSync(path.join(tmpProj, 'package.json'), JSON.stringify({
        name: 'demo',
        scripts: { test: 'node --test', lint: 'echo ok' }
      }));
      const chk = validateAiShellCommand('npm run test:backend', tmpProj);
      assert.equal(chk.ok, false);
      assert.equal(chk.code, 'NPM_SCRIPT_NOT_FOUND');
      assert.deepEqual(chk.availableScripts, ['test', 'lint']);
      assert.match(chk.reason, /test, lint/);

      const r = await runShell('npm run test:backend', tmpProj);
      assert.equal(r.blocked, true);
      assert.equal(r.blockCode, 'NPM_SCRIPT_NOT_FOUND');

      assert.equal(validateAiShellCommand('npm run test', tmpProj).ok, true);
      assert.equal(validateAiShellCommand('wc -l < package.json', tmpProj).ok, true);
    } finally {
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });
});

describe('4. 3-Tier failover chain (Rotating API -> Primary Local -> Secondary Local)', () => {
  it('rotates on 429 and stall with cooldown and logs exact failover trail', async () => {
    const dataDir = makeTempDir('tunlink-aipool-');
    const origFetch = globalThis.fetch;
    try {
      const pool = new AiPoolManager({ vaultPath: path.join(dataDir, 'vault.json'), isTest: true });
      pool.breakers = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 60_000 });
      pool.vault.rotation.strategy = 'priority-failover';
      pool.vault.rotation.cooldownMinutes = 5;
      pool.vault.apiProviders = [
        { id: 'p-gemini', name: 'Gemini', provider: 'gemini', protocol: 'openai', baseUrl: 'https://example.com/v1', model: 'gemini-flash', priority: 1, enabled: true, apiKeyEnc: 'plain-key-1', stats: { requests: 0, success: 0, errors: 0, estTokens: 0 } },
        { id: 'p-nvidia', name: 'Nvidia', provider: 'nvidia', protocol: 'openai', baseUrl: 'https://example.com/v1', model: 'llama-3', priority: 2, enabled: true, apiKeyEnc: 'plain-key-2', stats: { requests: 0, success: 0, errors: 0, estTokens: 0 } }
      ];
      pool.save = () => {};

      // Make decryptSecret work with test keys by mocking selectNextApiProvider decrypt path? Use addApiProvider if available.
      if (typeof pool.addApiProvider === 'function') {
        pool.vault.apiProviders = [];
        pool.addApiProvider({ name: 'Gemini', provider: 'gemini', protocol: 'openai', baseUrl: 'https://gemini.example.com/v1', model: 'gemini-flash', apiKey: 'test-key-1', priority: 1, enabled: true });
        pool.addApiProvider({ name: 'Nvidia', provider: 'nvidia', protocol: 'openai', baseUrl: 'https://nvidia.example.com/v1', model: 'llama-3', apiKey: 'test-key-2', priority: 2, enabled: true });
      }
      const [geminiProv, nvidiaProv] = pool.vault.apiProviders;
      geminiProv.baseUrl = 'https://gemini.example.com/v1';
      nvidiaProv.baseUrl = 'https://nvidia.example.com/v1';
      geminiProv.priority = 1;
      nvidiaProv.priority = 2;

      // Case A: Gemini returns 429 -> immediately cooled down -> Nvidia succeeds
      globalThis.fetch = async (url) => {
        const u = String(url).toLowerCase();
        if (u.includes('generativelanguage') || u.includes('gemini')) {
          return new Response(JSON.stringify({ error: { message: 'rate limit 429' } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: 'from-nvidia' } }], usage: { total_tokens: 12 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      const okRes = await pool.callExternalApi({ prompt: 'hello', stallTimeoutMs: 80 });
      assert.equal(okRes.reply, 'from-nvidia');
      assert.equal(okRes.failoverTrail, 'API[gemini:429] → API[nvidia:ok]');
      assert.equal(pool.breakers.state(apiProviderKey(geminiProv.id)).state, 'open');

      // Case B: Reset breakers, anti-ban pacer & errors; Gemini stalls -> aborted as API_STREAM_STALL -> Nvidia also stalls -> API[exhausted]
      pool.breakers.resetAll();
      pool.antiBanPacer = new ExternalApiAntiBanPacer();
      geminiProv.stats.cooldownUntil = null;
      geminiProv.stats.lastError = null;
      nvidiaProv.stats.cooldownUntil = null;
      nvidiaProv.stats.lastError = null;
      globalThis.fetch = async (_url, opts) => new Promise((_, reject) => {
        const onAbort = () => reject(opts.signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (opts?.signal?.aborted) return onAbort();
        opts?.signal?.addEventListener('abort', onAbort, { once: true });
      });

      await assert.rejects(
        () => pool.callExternalApi({ prompt: 'hello', stallTimeoutMs: 50, stallCooldownMs: 60_000 }),
        (err) => {
          assert.equal(err.code, 'EXTERNAL_API_EXHAUSTED');
          assert.equal(err.failoverTrail, 'API[gemini:stall] → API[nvidia:stall] → API[exhausted]');
          return true;
        }
      );
      assert.equal(pool.breakers.state(apiProviderKey(geminiProv.id)).state, 'open');
      assert.equal(pool.breakers.state(apiProviderKey(nvidiaProv.id)).state, 'open');
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('cascades API[exhausted] -> Local[tun-ubun-3080] -> Local[DESKTOP-NNDGK3C]', async () => {
    const dataDir = makeTempDir('tunlink-cascade-');
    try {
      const nodes = makeMockNodes();
      const fakePool = {
        getPublicState: () => ({
          apiProviders: [{ id: 'p1', enabled: true, provider: 'gemini', hasKey: true, inCooldown: false }]
        })
      };
      const calls = [];
      const swarm = makeTestSwarm({
        dataDir,
        nodes,
        aiPool: fakePool,
        callMeshExternalApi: async () => {
          calls.push('api');
          const e = new Error('all apis down');
          e.code = 'EXTERNAL_API_EXHAUSTED';
          e.failoverSteps = ['API[gemini:429]', 'API[nvidia:stall]', 'API[exhausted]'];
          e.failoverTrail = formatFailoverTrail(e.failoverSteps);
          throw e;
        }
      });

      const origCore = swarm._callNodeAiCore.bind(swarm);
      swarm._callNodeAiCore = async (args) => {
        if (args.engine === 'external-api') return origCore(args);
        calls.push(`${args.targetNodeId}:${args.engine}`);
        if (args.targetNodeId === 'node-3080') {
          throw new Error('tun-ubun-3080 VRAM OOM');
        }
        return { ok: true, nodeId: 'node-3070', nodeName: 'DESKTOP-NNDGK3C', engine: 'local-ai', model: 'qwen2.5-coder:7b', reply: 'rescued-by-3070' };
      };

      const res = await swarm.callNodeAi({ engine: 'auto', prompt: 'Audit backend stability across swarm nodes' });
      assert.equal(res.reply, 'rescued-by-3070');
      assert.equal(res.nodeName, 'DESKTOP-NNDGK3C');
      assert.equal(
        res.failoverTrail,
        'API[gemini:429] → API[nvidia:stall] → API[exhausted] → Local[tun-ubun-3080:err] → Local[DESKTOP-NNDGK3C:ok]'
      );
      assert.deepEqual(calls, ['api', 'node-3080:local-ai', 'node-3070:local-ai']);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('prefers busy strong GPU over weak 3B node for heavy tasks', () => {
    const roster = [
      { nodeId: 'n-3080', nodeName: 'tun-ubun-3080', online: true, ollamaAvailable: true, models: ['qwen4:35b-a3b'], vramGb: 24, busy: true },
      { nodeId: 'n-weak', nodeName: 'tiny-cpu', online: true, ollamaAvailable: true, models: ['qwen2.5:3b'], vramGb: 0, busy: false }
    ];
    const ranked = rankLocalFailoverNodes(roster, { taskWeight: 'heavy' });
    assert.equal(ranked.ordered[0].nodeName, 'tun-ubun-3080');
    assert.equal(ranked.ordered[1].nodeName, 'tiny-cpu');
  });

  it('defaults runParallelFanOut to auto mode using rotating API when healthy and cascading on failure', async () => {
    const dataDir = makeTempDir('tunlink-fanout-auto-');
    try {
      const fakePool = {
        getPublicState: () => ({
          apiProviders: [{ id: 'p-auto', enabled: true, provider: 'nvidia', hasKey: true, inCooldown: false }]
        })
      };
      const seen = [];
      const swarm = makeTestSwarm({
        dataDir,
        aiPool: fakePool,
        callMeshExternalApi: async () => {
          seen.push('api');
          const e = new Error('api exhausted');
          e.code = 'EXTERNAL_API_EXHAUSTED';
          e.failoverSteps = ['API[nvidia:429]', 'API[exhausted]'];
          throw e;
        }
      });
      const origCore = swarm._callNodeAiCore.bind(swarm);
      swarm._callNodeAiCore = async (args) => {
        if (args.engine === 'external-api') return origCore(args);
        seen.push(`${args.targetNodeId}:${args.engine}`);
        return { ok: true, nodeId: 'node-3080', nodeName: 'tun-ubun-3080', engine: 'local-ai', model: 'qwen4:35b-a3b', reply: 'auto-local-ok' };
      };

      const res = await swarm.runParallelFanOut({
        rootTaskId: 'auto-default-test',
        subtasks: [
          { id: 'a1', title: 'Auto subtask one', prompt: 'Analyze backend latency metrics and propose safe tuning improvements.' }
        ]
      });
      assert.equal(res.succeededCount, 1);
      assert.equal(res.results[0].reply, 'auto-local-ok');
      assert.equal(res.results[0].failoverTrail, 'API[nvidia:429] → API[exhausted] → Local[tun-ubun-3080:ok]');
      assert.deepEqual(seen, ['api', 'node-3080:local-ai']);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('5. 19:41 Regression Guards (No Spec Shredding, MapReduce FailoverTrail, Git CWD, Honest Partial Failure)', () => {
  it('blocks auto fan-out on structured Prompt 1 audit/rule headings', () => {
    const prompt1 = [
      'Tổng kiểm tra lỗi TunLink trên dự án tunlink.',
      '',
      '### Nguyên tắc bắt buộc',
      '- **CHỈ ĐỌC, CHẠY TEST CÔ LẬP VÀ BÁO CÁO** — tuyệt đối không sửa mã nguồn và không restart server chính.',
      '- **Tận dụng tối đa cụm máy theo chế độ AI Tự động** để kiểm chứng Backend, Swarm và giao diện Mobile trên SM-M307F, SM-A566B.',
      '',
      '### 5 hạng mục kiểm tra',
      '- **Kiến trúc & Ranh giới:** chạy node scripts/check-boundaries.mjs --strict và xác nhận 0 deep-import, 0 circular import.',
      '- **Git status:** xác nhận trạng thái nhánh hiện tại mà không làm bẩn workspace.'
    ].join('\n');

    assert.equal(isDecomposable(prompt1, { multiNode: true }), false);
    assert.equal(decomposeTask(prompt1, { multiNode: true }).parts.length, 0);
    assert.equal(shouldAutoFanOut(prompt1), false);
    assert.equal(shouldAutoFanOut(prompt1, { explicitFanOut: true }), false);
  });

  it('allows explicit parallel independent task list when no rule/audit structure exists', () => {
    const parallelPrompt = [
      'Hãy chạy song song các tác vụ độc lập sau trên nhiều máy:',
      '- Tóm tắt toàn bộ nhật ký hiệu năng ngày hôm qua của dịch vụ API cổng 8080 và xuất bảng ngắn gọn.',
      '- Tạo danh sách 5 trường hợp kiểm thử đơn vị cho module tính toán chi phí vận chuyển quốc tế.'
    ].join('\n');

    assert.equal(shouldAutoFanOut(parallelPrompt, { explicitFanOut: true }), true);
    assert.equal(isDecomposable(parallelPrompt, { multiNode: true, explicitParallel: true }), true);
    assert.ok(decomposeTask(parallelPrompt, { multiNode: true, explicitParallel: true }).parts.length >= 2);
  });

  it('aborts timed-out runMapReduce tasks and preserves failoverTrail on failure', async () => {
    let sawAbort = false;
    const mr = await runMapReduce({
      tasks: [{ id: 'm1', title: 'Slow audit part' }],
      taskTimeoutMs: 40,
      runTask: async (_task, _idx, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          sawAbort = true;
          const e = new Error('timed out via signal');
          e.failoverTrail = 'API[gemini:429] → Local[tun-ubun-3080:timeout]';
          reject(e);
        }, { once: true });
      })
    });
    assert.equal(mr.failed, 1);
    assert.equal(sawAbort, true);
    assert.equal(mr.failures[0].failoverTrail, 'API[gemini:429] → Local[tun-ubun-3080:timeout]');
  });

  it('blocks git status in non-repo cwd and redirects via resolveEffectiveShellCwd', () => {
    const nonGit = makeTempDir('tunlink-nongit-');
    try {
      const chk = validateAiShellCommand('git status', nonGit);
      assert.equal(chk.ok, false);
      assert.equal(chk.code, 'GIT_NOT_A_REPO');
      const resolved = resolveEffectiveShellCwd('git status', nonGit, [process.cwd()]);
      assert.equal(resolved.redirected, true);
      assert.equal(resolved.cwd, process.cwd());
      assert.equal(validateAiShellCommand('git status', resolved.cwd).ok, true);
      const bRes = resolveEffectiveShellCwd('node scripts/check-boundaries.mjs --strict', nonGit, [process.cwd()]);
      assert.equal(bRes.redirected, true);
      assert.equal(bRes.cwd, process.cwd());
      assert.equal(bRes.reason, 'project-root');
      const tRes = resolveEffectiveShellCwd('node --test tests/*.test.mjs', nonGit, [process.cwd()]);
      assert.equal(tRes.redirected, true);
      assert.equal(tRes.cwd, process.cwd());
    } finally {
      fs.rmSync(nonGit, { recursive: true, force: true });
    }
  });

  it('strips hollow progress stubs and attaches last 12 stderr lines for failed commands', () => {
    const stderrLines = Array.from({ length: 20 }, (_, i) => `ERR_LINE_${i + 1}`).join('\n');
    const res = enforceHonestPartialFailureSummary({
      summary: 'Đang phân bổ subtask...',
      failedCommands: [
        { command: 'node scripts/check-boundaries.mjs --strict', exitCode: 1, output: stderrLines },
        { command: 'node --test tests/*.test.mjs', exitCode: 1, output: 'AssertionError: boom' }
      ]
    });
    assert.equal(res.status, 'partial_failure');
    assert.match(res.summary, /^⚠️ \*\*PARTIAL_FAILURE\*\*/);
    assert.ok(!/Đang phân bổ subtask/i.test(res.summary));
    assert.ok(!/ERR_LINE_8\b/.test(res.summary));
    assert.match(res.summary, /ERR_LINE_9/);
    assert.match(res.summary, /ERR_LINE_20/);
    assert.match(res.summary, /AssertionError: boom/);
  });

  it('enforces honest PARTIAL_FAILURE summary instead of fake all-clear text', () => {
    const res = enforceHonestPartialFailureSummary({
      summary: 'Hệ thống vận hành ổn định, không phát hiện lỗi.\nChi tiết khác giữ nguyên.',
      totalParts: 4,
      failedParts: [
        { title: 'Kiến trúc & Ranh giới', error: 'timeout 180000ms', failoverTrail: 'API[exhausted] → Local[tun-ubun-3080:timeout]' }
      ],
      failedCommands: [
        { command: 'git status', exitCode: 128, output: 'not a git repository' }
      ]
    });
    assert.equal(res.status, 'partial_failure');
    assert.equal(res.enforced, true);
    assert.match(res.summary, /^⚠️ \*\*PARTIAL_FAILURE\*\*/);
    assert.ok(!/không phát hiện lỗi/i.test(res.summary));
    assert.match(res.summary, /Kiến trúc & Ranh giới/);
    assert.match(res.summary, /API\[exhausted\] → Local\[tun-ubun-3080:timeout\]/);
    assert.match(res.summary, /git status.*exit 128/);
  });

  it('detects 0-tool hollow acknowledgment on action/audit prompts for single nudge', () => {
    assert.equal(shouldNudgeZeroToolActionReply({
      instruction: 'Hãy kiểm tra và chạy test audit toàn bộ backend',
      reply: 'Đã tiếp nhận yêu cầu của anh. Đã lập kế hoạch và đang phân bổ subtask cho cụm máy.',
      toolCallCount: 0
    }), true);
    assert.equal(shouldNudgeZeroToolActionReply({
      instruction: 'Hãy kiểm tra và chạy test audit toàn bộ backend',
      reply: 'Đã tiếp nhận yêu cầu của anh.',
      toolCallCount: 1
    }), false);
    assert.equal(shouldNudgeZeroToolActionReply({
      instruction: 'Hãy kiểm tra và chạy test audit toàn bộ backend',
      reply: 'Đã kiểm tra xong:\n```\nnode scripts/check-boundaries.mjs --strict\nResult: OK\n``` exit 0',
      toolCallCount: 0
    }), false);
    assert.equal(shouldNudgeZeroToolActionReply({
      instruction: 'Giải thích ngắn gọn REST API là gì',
      reply: 'Đã tiếp nhận yêu cầu. REST API là kiến trúc giao tiếp HTTP.',
      toolCallCount: 0
    }), false);
  });
});

describe('6. 21:32 Regression Guards (Strict Shell Pinning & Zero-Hang Synthesis)', () => {
  it('refuses to failover engine=shell subtasks to peer CLI or External Cloud API', async () => {
    const dataDir = makeTempDir('tunlink-shell-pin-');
    try {
      const swarm = makeTestSwarm({ dataDir });
      let dispatchCalls = 0;
      swarm.dispatchWorkerSubtask = async () => { dispatchCalls += 1; return { ok: true, output: 'wrong' }; };
      const sub = { id: 's1', title: 'Run boundaries', engine: 'shell', targetNodeId: 'node-3080', targetNodeName: 'tun-ubun-3080', subtaskType: 'shell_command' };
      const rec = await swarm._failoverWorkerSubtask({
        job: { id: 'j1', hostNodeId: 'node-3080', intent: {} },
        sub,
        roster: makeMockNodes(),
        effectiveInstruction: 'node scripts/check-boundaries.mjs --strict',
        prevEngine: 'shell',
        failReason: 'exit 1'
      });
      assert.equal(rec.recovered, false);
      assert.equal(sub.engine, 'shell');
      assert.equal(sub.targetNodeId, 'node-3080');
      assert.equal(dispatchCalls, 0);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('bypasses LLM for verbatim shell synthesis and stitches exact stdout/stderr', () => {
    const upstream = [
      { id: 's1', title: 'Check boundaries', engine: 'shell', targetNodeName: 'tun-ubun-3080', status: 'done', commandOutputs: [{ command: 'node scripts/check-boundaries.mjs --strict', exitCode: 0, output: 'Result: OK' }] },
      { id: 's2', title: 'Run tests', engine: 'shell', targetNodeName: 'tun-ubun-3080', status: 'error', commandOutputs: [{ command: 'node --test tests/x.test.mjs', exitCode: 1, output: 'AssertionError: fail' }] }
    ];
    const synthSub = { id: 's3', title: 'Tổng hợp & dán nguyên văn kết quả 2 lệnh', engine: 'local-ai', instruction: 'Dán nguyên văn output' };
    assert.equal(isVerbatimShellSynthesis(synthSub, upstream), true);
    const stitched = buildVerbatimShellSynthesis(upstream);
    assert.match(stitched, /Result: OK/);
    assert.match(stitched, /AssertionError: fail/);
    assert.match(stitched, /exit 1/);
  });

  it('times out hanging local synthesis and falls back to rotating external API', async () => {
    const dataDir = makeTempDir('tunlink-synth-timeout-');
    try {
      const fakePool = { getPublicState: () => ({ apiProviders: [{ id: 'p1', enabled: true, provider: 'nvidia', hasKey: true, inCooldown: false }] }) };
      const swarm = makeTestSwarm({
        dataDir,
        aiPool: fakePool,
        callMeshExternalApi: async () => ({ ok: true, reply: 'api-synth-ok', model: 'nvidia:llama' })
      });
      swarm.callNodeAi = async ({ engine, signal }) => {
        if (engine === 'external-api') return { ok: true, reply: 'api-synth-ok', model: 'nvidia:llama' };
        return new Promise((_res, rej) => signal?.addEventListener('abort', () => rej(new Error('ABORTED')), { once: true }));
      };
      const out = await swarm._runBoundedSynthesis({
        job: { id: 'j2', intent: { wantsLocalPrivacy: false } },
        sub: { id: 's3', title: 'Tổng hợp kết quả', engine: 'local-ai', targetNodeId: 'node-3080', model: 'qwen4:35b-a3b' },
        roster: makeMockNodes(),
        upstreamSubs: [{ id: 's1', title: 'Cmd 1', engine: 'shell', targetNodeName: 'tun-ubun-3080', status: 'done', output: 'raw-out' }],
        effectiveInstruction: 'Tổng hợp',
        timeoutMs: 50
      });
      assert.equal(out.ok, true);
      assert.equal(out.output, 'api-synth-ok');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('never reroutes Linux shell subtask to Windows peer during self-heal', () => {
    const sub = { id: 'w2', title: 'Read discovery log', engine: 'shell', targetNodeId: 'node-3080', targetNodeName: 'tun-ubun-3080', subtaskType: 'shell_command' };
    const plan0 = planSelfHealRecovery({
      errorCode: 'AUTO_REAPED',
      reasonRaw: 'exit 1',
      sub,
      roster: makeMockNodes(),
      hostNodeId: 'node-3080',
      triedNodes: new Set(['node-3080']),
      healRound: 0
    });
    assert.equal(plan0.canRetry, true);
    assert.equal(plan0.nextNodeId, 'node-3080');
    assert.equal(plan0.nextEngine, 'shell');
    assert.notEqual(plan0.nextNodeId, 'node-3070');

    const plan1 = planSelfHealRecovery({
      errorCode: 'GENERIC',
      reasonRaw: 'exit 1',
      sub,
      roster: makeMockNodes(),
      hostNodeId: 'node-3080',
      triedNodes: new Set(['node-3080']),
      triedStrategies: new Set([plan0.strategyKey]),
      healRound: 1,
      maxSelfHeal: 1
    });
    assert.equal(plan1.canRetry, false);
  });
});
