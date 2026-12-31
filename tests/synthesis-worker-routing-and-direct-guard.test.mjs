import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SwarmOrchestrator } from '../src/swarm.mjs';
import {
  selectStrongestSynthesisWorker,
  isSynthesisOrAnalysisSubtask,
  resetLoadBalancerCursors,
  detectSimulatedCommandReport,
  hasSimulatedSystemTable,
  hasSimulatedCheckStatusTable,
  guardZeroSubtaskReply,
  evaluateForceDelegateGuard,
  deriveDeterministicShellCommand,
  DIRECT_MODE_ANTI_FABRICATION_RULE,
  EXPLANATORY_QUESTION_RE,
  FAKE_EXECUTION_TRACE_RE
} from '../src/routing/index.mjs';

function makeTempDir(prefix = 'tunlink-synth-guard-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSwarmNodes({ tungOverrides = {}, quangOverrides = {}, u3080Overrides = {} } = {}) {
  return [
    {
      nodeId: 'node-679f1574',
      nodeName: 'TunU3080',
      online: true,
      isSelf: true,
      platform: 'linux',
      deviceType: 'desktop',
      gpu: { name: 'RTX 3080', vramGb: 24 },
      vramGb: 24,
      ram: { totalGb: 62, freeGb: 48 },
      ollamaAvailable: true,
      ollama: { available: true, models: [{ name: 'qwen2.5-coder:7b' }] },
      strataAvailable: true,
      strataModels: ['qwen2.5-coder:7b'],
      models: ['qwen2.5-coder:7b'],
      activeModel: 'qwen2.5-coder:7b',
      maxConcurrency: 2,
      activeWorkCount: 0,
      ...u3080Overrides
    },
    {
      nodeId: 'node-mac-f6ad990df4',
      nodeName: 'Tungs-Mac-Mini.local',
      online: true,
      isSelf: false,
      platform: 'darwin',
      deviceType: 'desktop',
      gpu: { name: 'Apple M6', vramGb: 24 },
      vramGb: 24,
      ram: { totalGb: 32, freeGb: 10 },
      ollamaAvailable: false,
      splashAvailable: true,
      splashModels: ['mlx-community/Qwen4-35B-A3B-4bit'],
      detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'], max_concurrency: 2 }],
      models: ['mlx-community/Qwen4-35B-A3B-4bit'],
      activeModel: 'mlx-community/Qwen4-35B-A3B-4bit',
      maxConcurrency: 2,
      activeWorkCount: 0,
      ...tungOverrides
    },
    {
      nodeId: 'node-mac-19eccb934e',
      nodeName: 'Quangs-Mac-Mini.local',
      online: true,
      isSelf: false,
      platform: 'darwin',
      deviceType: 'desktop',
      gpu: { name: 'Apple M6', vramGb: 24 },
      vramGb: 24,
      ram: { totalGb: 32, freeGb: 10 },
      ollamaAvailable: false,
      splashAvailable: true,
      splashModels: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
      detected_engines: [{ type: 'splash', running: true, active_models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'], max_concurrency: 2 }],
      models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
      activeModel: 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated',
      maxConcurrency: 2,
      activeWorkCount: 0,
      ...quangOverrides
    }
  ];
}

function makeTestSwarm({ dataDir, nodes }) {
  const cfg = {
    nodeId: 'node-679f1574',
    nodeName: 'TunU3080',
    swarms: {},
    ollamaUrl: 'http://127.0.0.1:11434',
    activeModel: 'qwen2.5-coder:7b',
    defaultModel: 'qwen2.5-coder:7b'
  };
  return new SwarmOrchestrator({
    dataDir,
    getConfig: () => cfg,
    getLinkedNodes: async () => nodes,
    resolveTarget: (targetId) => {
      const n = nodes.find((x) => x.nodeId === targetId) || nodes[0];
      return { isSelf: n.nodeId === 'node-679f1574', node: n, baseUrl: '', peer: {} };
    },
    peerAuthHeaders: () => ({})
  });
}

async function waitForJobTerminal(swarm, job, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!swarm.activeJobIds.has(job.id) && !['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(job.status)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Job ${job.id} stuck in status=${job.status}`);
}

describe('[W2] synthesis/analysis worker selection prioritizes Qwen4-35B Mac Minis', () => {
  beforeEach(() => {
    resetLoadBalancerCursors();
  });

  it('classifies synthesis/analysis/post-shell subtasks accurately without catching shell or code-edit tasks', () => {
    const subs = [
      { id: 'w1', engine: 'shell', role: 'tester', title: 'Kiểm tra hệ thống', command: 'df -h' },
      { id: 'w2', engine: 'local-ai', role: 'researcher', deps: ['w1'], title: 'Tổng hợp kết quả' },
      { id: 'w3', engine: 'local-ai', role: 'coder', targetFiles: ['src/app.mjs'], title: 'Sửa code' },
      { id: 'w4', engine: 'local-ai', role: 'worker', deps: ['w1'], title: 'Bước tiếp theo sau shell' }
    ];
    assert.equal(isSynthesisOrAnalysisSubtask(subs[0], subs), false);
    assert.equal(isSynthesisOrAnalysisSubtask(subs[1], subs), true);
    assert.equal(isSynthesisOrAnalysisSubtask(subs[2], subs), false);
    assert.equal(isSynthesisOrAnalysisSubtask(subs[3], subs), true);
  });

  it('selects & load-balances between both Qwen4-35B Mac Minis over TunU3080 7b', () => {
    const nodes = makeSwarmNodes();
    const pick1 = selectStrongestSynthesisWorker(nodes, { poolKey: 'test-bal' });
    const pick2 = selectStrongestSynthesisWorker(nodes, { poolKey: 'test-bal' });

    assert.ok(pick1 && pick2);
    const macIds = new Set(['node-mac-f6ad990df4', 'node-mac-19eccb934e']);
    assert.equal(macIds.has(pick1.nodeId), true);
    assert.equal(macIds.has(pick2.nodeId), true);
    assert.notEqual(pick1.nodeId, pick2.nodeId, 'must balance evenly across both Mac Minis');
    assert.equal(pick1.engine, 'splash');
    assert.equal(pick2.engine, 'splash');
    assert.match(pick1.model, /Qwen4-35B/i);
    assert.match(pick2.model, /Qwen4-35B/i);
  });

  it('routes to the other Mac Mini when one is offline or full, and falls back to 7b only when both are unavailable', () => {
    const oneOffline = makeSwarmNodes({ tungOverrides: { online: false } });
    const pOff = selectStrongestSynthesisWorker(oneOffline, { poolKey: 'test-off' });
    assert.equal(pOff.nodeId, 'node-mac-19eccb934e');
    assert.match(pOff.model, /Qwen4-35B/i);

    const oneFull = makeSwarmNodes({ tungOverrides: { activeWorkCount: 2, maxConcurrency: 2 } });
    const pFull = selectStrongestSynthesisWorker(oneFull, { poolKey: 'test-full' });
    assert.equal(pFull.nodeId, 'node-mac-19eccb934e');
    assert.match(pFull.model, /Qwen4-35B/i);

    const bothFull = makeSwarmNodes({
      tungOverrides: { activeWorkCount: 2, maxConcurrency: 2 },
      quangOverrides: { activeWorkCount: 2, maxConcurrency: 2 }
    });
    const pFallback = selectStrongestSynthesisWorker(bothFull, { poolKey: 'test-fb' });
    assert.equal(pFallback.nodeId, 'node-679f1574');
    assert.equal(pFallback.model, 'qwen2.5-coder:7b');

    const bothOffline = makeSwarmNodes({
      tungOverrides: { online: false },
      quangOverrides: { online: false }
    });
    const pOfflineFb = selectStrongestSynthesisWorker(bothOffline, { poolKey: 'test-fb-off' });
    assert.equal(pOfflineFb.nodeId, 'node-679f1574');
    assert.equal(pOfflineFb.model, 'qwen2.5-coder:7b');
  });

  it('E2E: [W2] synthesis after [W1] shell on TunU3080 routes to Qwen4-35B Mac Minis and balances across jobs', async () => {
    const tmpDir = makeTempDir();
    try {
      const nodes = makeSwarmNodes();
      const swarm = makeTestSwarm({ dataDir: tmpDir, nodes });
      swarm.scheduleAutoTitleConversation = () => {};

      const synthesisCalls = [];
      swarm.callNodeAi = async (args) => {
        const sys = String(args.messages?.[0]?.content || '');
        const isPlanner = sys.includes('Autonomous Lead Orchestrator') || sys.includes('JSON');
        if (isPlanner) {
          return {
            ok: true,
            nodeId: args.targetNodeId,
            nodeName: 'planner',
            engine: args.engine,
            model: args.model,
            reply: JSON.stringify({
              mode: 'delegate',
              planSummary: 'Run shell then synthesize',
              subtasks: [
                {
                  id: 'w1',
                  title: 'Thu thập thông tin',
                  role: 'tester',
                  deps: [],
                  targetNodeId: 'node-679f1574',
                  engine: 'shell',
                  command: 'echo DISK_OK_120G'
                },
                {
                  id: 'w2',
                  title: 'Tổng hợp và phân tích kết quả',
                  role: 'researcher',
                  deps: ['w1'],
                  targetNodeId: 'node-679f1574',
                  engine: 'local-ai',
                  model: 'qwen2.5-coder:7b',
                  instruction: 'Tổng hợp và phân tích kết quả bước w1'
                }
              ]
            })
          };
        }
        synthesisCalls.push({ nodeId: args.targetNodeId, engine: args.engine, model: args.model });
        return {
          ok: true,
          nodeId: args.targetNodeId,
          nodeName: nodes.find((n) => n.nodeId === args.targetNodeId)?.nodeName || args.targetNodeId,
          engine: args.engine,
          model: args.model,
          reply: 'Báo cáo tổng hợp: w1 trả về DISK_OK_120G.'
        };
      };

      swarm.dispatchWorkerSubtask = async (args) => ({
        ok: true,
        exitCode: 0,
        stdout: 'DISK_OK_120G',
        stderr: '',
        output: 'DISK_OK_120G',
        commandOutputs: [{ command: args.command, exitCode: 0, stdout: 'DISK_OK_120G', stderr: '', output: 'DISK_OK_120G' }]
      });

      const r1 = await swarm.submitChatRequest({ text: 'Chạy shell kiểm tra rồi phân tích kết quả lần 1', mode: 'swarm' });
      await waitForJobTerminal(swarm, r1.job);
      const r2 = await swarm.submitChatRequest({ text: 'Chạy shell kiểm tra rồi phân tích kết quả lần 2', mode: 'swarm' });
      await waitForJobTerminal(swarm, r2.job);

      assert.equal(synthesisCalls.length, 2);
      const macIds = new Set(['node-mac-f6ad990df4', 'node-mac-19eccb934e']);
      assert.equal(macIds.has(synthesisCalls[0].nodeId), true, `Expected Mac Mini 35B, got ${synthesisCalls[0].nodeId}`);
      assert.equal(macIds.has(synthesisCalls[1].nodeId), true, `Expected Mac Mini 35B, got ${synthesisCalls[1].nodeId}`);
      assert.notEqual(synthesisCalls[0].nodeId, synthesisCalls[1].nodeId, 'Consecutive [W2] jobs must balance across both Mac Minis');
      assert.equal(synthesisCalls[0].engine, 'splash');
      assert.match(synthesisCalls[0].model, /Qwen4-35B/i);
      assert.match(synthesisCalls[1].model, /Qwen4-35B/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('E2E: [W2] falls back to TunU3080 qwen2.5-coder:7b when both 35B Mac Minis are saturated', async () => {
    const tmpDir = makeTempDir();
    try {
      const nodes = makeSwarmNodes({
        tungOverrides: { activeWorkCount: 2, maxConcurrency: 2 },
        quangOverrides: { activeWorkCount: 2, maxConcurrency: 2 }
      });
      const swarm = makeTestSwarm({ dataDir: tmpDir, nodes });
      swarm.scheduleAutoTitleConversation = () => {};

      const synthesisCalls = [];
      swarm.callNodeAi = async (args) => {
        const sys = String(args.messages?.[0]?.content || '');
        const isPlanner = sys.includes('Autonomous Lead Orchestrator') || sys.includes('JSON');
        if (isPlanner) {
          return {
            ok: true,
            nodeId: args.targetNodeId,
            nodeName: 'planner',
            engine: args.engine,
            model: args.model,
            reply: JSON.stringify({
              mode: 'delegate',
              planSummary: 'Run shell then synthesize',
              subtasks: [
                {
                  id: 'w1',
                  title: 'Thu thập thông tin',
                  role: 'tester',
                  deps: [],
                  targetNodeId: 'node-679f1574',
                  engine: 'shell',
                  command: 'echo FALLBACK_OK'
                },
                {
                  id: 'w2',
                  title: 'Tổng hợp kết quả',
                  role: 'researcher',
                  deps: ['w1'],
                  targetNodeId: 'node-679f1574',
                  engine: 'local-ai',
                  instruction: 'Tổng hợp kết quả bước w1'
                }
              ]
            })
          };
        }
        synthesisCalls.push({ nodeId: args.targetNodeId, engine: args.engine, model: args.model });
        return {
          ok: true,
          nodeId: args.targetNodeId,
          nodeName: 'TunU3080',
          engine: args.engine,
          model: args.model,
          reply: 'Fallback synthesis: FALLBACK_OK'
        };
      };

      swarm.dispatchWorkerSubtask = async (args) => ({
        ok: true,
        exitCode: 0,
        stdout: 'FALLBACK_OK',
        stderr: '',
        output: 'FALLBACK_OK',
        commandOutputs: [{ command: args.command, exitCode: 0, stdout: 'FALLBACK_OK', stderr: '', output: 'FALLBACK_OK' }]
      });

      const r = await swarm.submitChatRequest({ text: 'Chạy shell rồi tổng hợp khi 2 Mac bận', mode: 'swarm' });
      await waitForJobTerminal(swarm, r.job);

      assert.equal(synthesisCalls.length, 1);
      assert.equal(synthesisCalls[0].nodeId, 'node-679f1574');
      assert.equal(synthesisCalls[0].model, 'qwen2.5-coder:7b');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Direct-Mode Anti-Fabrication Guard allows explanations while blocking fake command outputs', () => {
  it('allows explanatory "Tại sao..." answers with routing prose and node comparison tables', () => {
    const explanatoryReply = [
      'Tại sao bước [W2] lại bám trên `TunU3080`?',
      '',
      'Vì bước [W1] đã chạy lệnh trên `TunU3080` (ví dụ `df -h`, `nvidia-smi`), bộ chọn cũ ưu tiên node đang giữ ngữ cảnh nên vô tình hạ cấp xuống `qwen2.5-coder:7b` thay vì chuyển sang 2 Mac Mini 35B.',
      '',
      '| Máy | Engine | Model | RAM / VRAM | Vai trò |',
      '|---|---|---|---|---|',
      '| TunU3080 | Strata / Ollama | qwen2.5-coder:7b | 24 GB VRAM / 62 GB RAM | Shell & dự phòng |',
      '| Tungs-Mac-Mini.local | Splash | Qwen4-35B | 32 GB Unified RAM | Tổng hợp / suy luận |',
      '| Quangs-Mac-Mini.local | Splash | Qwen4-35B | 32 GB Unified RAM | Tổng hợp / suy luận |'
    ].join('\n');

    assert.equal(hasSimulatedSystemTable(explanatoryReply), false);
    assert.equal(detectSimulatedCommandReport(explanatoryReply), false);

    const guarded = guardZeroSubtaskReply({
      reply: explanatoryReply,
      executedSubtasks: 0,
      instruction: 'Tại sao [W2] lại chạy trên TunU3080 thay vì 2 máy Mac Mini?',
      mode: 'direct'
    });
    assert.equal(guarded.blocked, false);
    assert.equal(guarded.reply, explanatoryReply);
  });

  it('still blocks genuine fabricated df -h, nvidia-smi, free -h, uptime, and RAM/CPU tables when executedSubtasks=0', () => {
    const fakeCases = [
      'Filesystem      Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2  500G  120G  380G  24% /',
      '| Filesystem | Size | Used | Avail |\n|---|---|---|---|\n| /dev/sda1 | 100G | 20G | 80G |',
      'Thu Oct 1 12:00:00 2026\nNVIDIA-SMI 550.54.15   Driver Version: 550.54.15\n| 0%  42C   P8   12W / 320W |  1024MiB / 24576MiB |',
      '| GPU | Temp | GPU-Util | Memory-Usage |\n|---|---|---|---|\n| RTX 3080 | 45C | 12% | 4096MiB / 24576MiB |',
      '               total        used        free      shared  buff/cache   available\nMem:            62Gi        18Gi        30Gi       1.2Gi        14Gi        42Gi\nSwap:            8Gi         0Gi         8Gi',
      '| Memory | Used | Free | Available |\n|---|---|---|---|\n| RAM | 18 GB / 62 GB | 30 GB | 42 GB |',
      ' 14:22:01 up 5 days, 3:14, 1 user, load average: 0.42, 0.38, 0.31',
      'CPU usage: 23.4% | RAM used: 18.2 GB / 62 GB'
    ];
    for (const sample of fakeCases) {
      assert.equal(detectSimulatedCommandReport(sample), true, `Expected simulated report detected: ${sample.slice(0, 60)}`);
      const res = guardZeroSubtaskReply({ reply: sample, executedSubtasks: 0, mode: 'direct' });
      assert.equal(res.blocked, true, `Expected blocked for: ${sample.slice(0, 60)}`);
      assert.equal(res.reason, 'SIMULATED_COMMAND_REPORT_BLOCKED');
    }
  });

  it('E2E: direct mode does not block "Tại sao..." explanation with comparison table', async () => {
    const tmpDir = makeTempDir();
    try {
      const nodes = makeSwarmNodes();
      const swarm = makeTestSwarm({ dataDir: tmpDir, nodes });
      swarm.scheduleAutoTitleConversation = () => {};
      const explanation = [
        'Vì bước [W1] đã chạy lệnh trên TunU3080 nên planner giữ nguyên `targetNodeId` cho [W2].',
        '',
        '| Máy | Model | RAM / VRAM | Vai trò |',
        '|---|---|---|---|',
        '| TunU3080 | qwen2.5-coder:7b | 24 GB VRAM | Shell / dự phòng |',
        '| Tungs-Mac-Mini.local | Qwen4-35B | 32 GB | Tổng hợp |'
      ].join('\n');
      swarm.callNodeAi = async () => ({
        ok: true,
        nodeId: 'node-679f1574',
        nodeName: 'TunU3080',
        engine: 'local-ai',
        model: 'qwen2.5-coder:7b',
        reply: explanation
      });

      const { job, assistantMsg } = await swarm.submitChatRequest({
        text: 'Tại sao [W2] lại chạy trên TunU3080 thay vì Mac Mini 35B?',
        mode: 'direct'
      });
      await waitForJobTerminal(swarm, job);

      assert.equal(job.executedSubtasks, 0);
      assert.equal(assistantMsg.meta.simulatedReportBlocked, undefined);
      assert.match(job.finalSummary, /planner giữ nguyên/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks Step X/Y, delegate -> shell, and Kết quả kiểm tra Offline/Online tables when executedSubtasks=0', () => {
    const fakeTraces = [
      'Step 1/2: Chạy curl kiểm tra các máy trong cụm...',
      'Đang chạy delegate -> shell trên Mac Mini...',
      'Đang chuyển tiếp delegate → shell trên node-1...',
      '### Kết quả kiểm tra\n| Máy | Trạng thái | Ghi chú |\n|---|---|---|\n| Quangs-Mac-Mini | Offline | timeout |\n| Tungs-Mac-Mini | Online | ok |',
      '| Kết quả kiểm tra | Trạng thái |\n|---|---|\n| Mac Mini | Offline |'
    ];
    assert.equal(FAKE_EXECUTION_TRACE_RE.test(fakeTraces[0]), true);
    assert.equal(FAKE_EXECUTION_TRACE_RE.test(fakeTraces[1]), true);
    assert.equal(FAKE_EXECUTION_TRACE_RE.test(fakeTraces[2]), true);
    assert.equal(hasSimulatedCheckStatusTable(fakeTraces[3]), true);
    assert.equal(hasSimulatedCheckStatusTable(fakeTraces[4]), true);

    for (const sample of fakeTraces) {
      assert.equal(detectSimulatedCommandReport(sample), true, `Expected detected: ${sample.slice(0, 60)}`);
      const res = guardZeroSubtaskReply({
        reply: sample,
        executedSubtasks: 0,
        instruction: 'Kiểm tra trạng thái các máy Mac Mini giúp tôi',
        mode: 'direct'
      });
      assert.equal(res.blocked, true, `Expected blocked: ${sample.slice(0, 60)}`);
      assert.equal(res.reason, 'SIMULATED_COMMAND_REPORT_BLOCKED');
      assert.match(res.reply, /chưa chạy lệnh kiểm tra thực tế/i);
      assert.equal(/chuyển sang\s+"?AI Tự động"?/i.test(res.reply), false);
    }
  });

  it('preserves EXPLANATORY_QUESTION_RE exemption for "Tại sao..." questions and uses neutral direct-mode rule', () => {
    assert.equal(EXPLANATORY_QUESTION_RE.test('Tại sao hệ thống dùng delegate -> shell ở Step 1/2?'), true);
    const explainReply = [
      'Hệ thống dùng `delegate -> shell` ở Step 1/2 để đảm bảo chạy lệnh thật thay vì đoán.',
      '',
      '### Kết quả kiểm tra (minh họa lý thuyết)',
      '| Máy | Trạng thái |',
      '|---|---|',
      '| Mac Mini | Online |'
    ].join('\n');
    const guarded = guardZeroSubtaskReply({
      reply: explainReply,
      executedSubtasks: 0,
      instruction: 'Tại sao hệ thống dùng delegate -> shell ở Step 1/2?',
      mode: 'direct'
    });
    assert.equal(guarded.blocked, false);
    assert.equal(guarded.reply, explainReply);

    assert.match(DIRECT_MODE_ANTI_FABRICATION_RULE, /chưa chạy lệnh kiểm tra thực tế/i);
    assert.match(DIRECT_MODE_ANTI_FABRICATION_RULE, /nêu rõ lệnh\/node/i);
    assert.equal(/chuyển sang\s+"?AI Tự động"?/i.test(DIRECT_MODE_ANTI_FABRICATION_RULE), false);
    assert.match(DIRECT_MODE_ANTI_FABRICATION_RULE, /curl/i);
  });

  it('forces mode=delegate with safe read-only commands for TunLink self-optimization, daily-tasks, and swarm health checks', () => {
    const roster = makeSwarmNodes().map((n) => ({
      nodeId: n.nodeId,
      nodeName: n.nodeName,
      online: n.online,
      isSelf: n.isSelf,
      platform: n.platform,
      deviceType: n.deviceType
    }));

    const res = evaluateForceDelegateGuard('Kiểm tra thực tế trạng thái tự tối ưu và các Daily Task đang chạy trên cụm', { roster });
    assert.equal(res.forceDelegate, true);
    assert.equal(res.suggestedSubtasks[0].engine, 'shell');
    const cmd = res.suggestedSubtasks[0].command;
    assert.match(cmd, /data\/daily-tasks\.json/);
    assert.match(cmd, /data\/self-evolve\.state\.json/);
    assert.match(cmd, /127\.0\.0\.1:48788\/api\/ai-bus\/roster/);

    const verRes = evaluateForceDelegateGuard('Kiểm tra phiên bản và health của swarm', { roster });
    assert.equal(verRes.forceDelegate, true);
    assert.match(deriveDeterministicShellCommand('Kiểm tra phiên bản và health của swarm', roster[0]), /package\.json/);

    // Pure conversational question remains non-forced
    assert.equal(evaluateForceDelegateGuard('Trạng thái Swarm hiện tại và các máy online thế nào?', { roster }).forceDelegate, false);
  });
});
