import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SwarmOrchestrator } from '../src/swarm.mjs';
import {
  DIRECT_MODE_ANTI_FABRICATION_RULE,
  evaluateForceDelegateGuard,
  classifyChatIntent,
  buildDirectSystemPrompt,
  countExecutedSubtasks,
  detectSimulatedCommandReport,
  guardZeroSubtaskReply
} from '../src/orchestrator/index.mjs';

function makeTempDir(prefix = 'tunlink-force-del-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeNodes() {
  return [
    {
      nodeId: 'node-a',
      nodeName: 'lab-gpu-a',
      online: true,
      isSelf: true,
      platform: 'linux',
      gpu: { name: 'RTX 3080', vramGb: 10 },
      vramGb: 10,
      ram: { totalGb: 32, freeGb: 18 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
      activeModel: 'qwen4:35b-a3b'
    },
    {
      nodeId: 'node-b',
      nodeName: 'lab-gpu-b',
      online: true,
      isSelf: false,
      platform: 'linux',
      gpu: { name: 'RTX 4090', vramGb: 24 },
      vramGb: 24,
      ram: { totalGb: 64, freeGb: 40 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
      activeModel: 'qwen4:35b-a3b'
    },
    {
      nodeId: 'node-mac',
      nodeName: 'mac-m1',
      online: true,
      isSelf: false,
      platform: 'darwin',
      gpu: { name: 'Apple M1', vramGb: 16 },
      vramGb: 16,
      ram: { totalGb: 16, freeGb: 8 },
      ollama: { available: true, models: [{ name: 'qwen3:14b' }] },
      activeModel: 'qwen3:14b'
    }
  ];
}

function makeTestSwarm({ dataDir, nodes = makeNodes() } = {}) {
  const cfg = {
    nodeId: 'node-a',
    nodeName: 'lab-gpu-a',
    swarms: {},
    ollamaUrl: 'http://127.0.0.1:11434',
    activeModel: 'qwen4:35b-a3b',
    defaultModel: 'qwen4:35b-a3b'
  };
  return new SwarmOrchestrator({
    dataDir,
    getConfig: () => cfg,
    getLinkedNodes: async () => nodes,
    resolveTarget: (targetId) => {
      const n = nodes.find((x) => x.nodeId === targetId) || nodes[0];
      return { isSelf: n.nodeId === 'node-a', node: n, baseUrl: '', peer: {} };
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

describe('Force Delegate Guard & Direct-Mode Anti-Fabrication', () => {
  it('forces mode=delegate with engine=shell for system commands & named-node checks, refusing direct', () => {
    const roster = makeNodes().map((n) => ({
      nodeId: n.nodeId,
      nodeName: n.nodeName,
      isSelf: n.isSelf,
      online: n.online,
      platform: n.platform,
      deviceType: 'desktop'
    }));

    const forcedPrompts = [
      'Chạy df -h để kiểm tra ổ đĩa',
      'Xem nvidia-smi và free -h',
      'Chạy ollama list trên máy',
      'Chạy git status xem thay đổi',
      'Mở shell kiểm tra thư mục hiện tại',
      'Kiểm tra ổ đĩa, GPU, RAM trên máy mac-m1'
    ];
    for (const p of forcedPrompts) {
      const res = evaluateForceDelegateGuard(p, { roster });
      assert.equal(res.forceDelegate, true, `Expected forceDelegate for: ${p}`);
      assert.equal(res.suggestedSubtasks[0].engine, 'shell');
      assert.ok(res.suggestedSubtasks[0].command.length > 0);
      const intent = classifyChatIntent(p, { mode: 'direct', roster });
      assert.equal(intent.kind, 'multi_step_swarm');
      assert.equal(intent.shouldSkipPlanner, false);
      assert.equal(intent.forceDelegate, true);
    }

    const macRes = evaluateForceDelegateGuard('Kiểm tra ổ đĩa, GPU, RAM trên máy mac-m1', { roster });
    assert.equal(macRes.targetNode?.nodeId, 'node-mac');

    // Pure conversational & general Swarm summary remain allowed in non-forced mode
    assert.equal(evaluateForceDelegateGuard('Viết bài thơ ngắn về mùa thu', { roster }).forceDelegate, false);
    assert.equal(evaluateForceDelegateGuard('Trạng thái Swarm hiện tại và các máy online thế nào?', { roster }).forceDelegate, false);
  });

  it('E2E: overrides planner returning mode="direct" with fabricated table and executes real shell on target node', async () => {
    const tmpDir = makeTempDir();
    try {
      const swarm = makeTestSwarm({ dataDir: tmpDir });
      swarm.scheduleAutoTitleConversation = () => {};
      swarm.callNodeAi = async () => ({
        ok: true,
        nodeId: 'node-a',
        nodeName: 'lab-gpu-a',
        engine: 'local-ai',
        model: 'qwen4:35b-a3b',
        reply: JSON.stringify({
          mode: 'direct',
          directReply: '| Filesystem | Avail |\n|---|---|\n| /dev/sda1 | 500G |'
        })
      });

      const dispatches = [];
      swarm.dispatchWorkerSubtask = async (args) => {
        dispatches.push(args);
        return {
          ok: true,
          exitCode: 0,
          stdout: '/dev/nvme0n1 120G avail\nRTX 3080 10GiB',
          stderr: '',
          output: '/dev/nvme0n1 120G avail\nRTX 3080 10GiB',
          commandOutputs: [{
            command: args.command,
            exitCode: 0,
            stdout: '/dev/nvme0n1 120G avail\nRTX 3080 10GiB',
            stderr: '',
            output: '/dev/nvme0n1 120G avail\nRTX 3080 10GiB'
          }]
        };
      };

      const { job } = await swarm.submitChatRequest({
        text: 'Chạy df -h và nvidia-smi trên máy lab-gpu-b',
        mode: 'direct'
      });
      await waitForJobTerminal(swarm, job);

      assert.equal(job.mode, 'swarm');
      assert.equal(job.forceDelegate, true);
      assert.equal(dispatches.length, 1);
      assert.equal(dispatches[0].targetNodeId, 'node-b');
      assert.equal(dispatches[0].engine, 'shell');
      assert.match(dispatches[0].command, /df -h/);
      assert.match(dispatches[0].command, /nvidia-smi/);
      assert.equal(job.executedSubtasks, 1);
      assert.match(job.finalSummary, /\/dev\/nvme0n1 120G avail/);
      assert.equal(job.finalSummary.includes('500G'), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('always injects DIRECT_MODE_ANTI_FABRICATION_RULE across fast_chat, coding, and general direct prompts', () => {
    const expectedLine = 'KHÔNG có lệnh nào vừa được chạy. CẤM tuyệt đối việc giả vờ đã chạy lệnh, tạo bảng kết quả lệnh (df -h, nvidia-smi, ollama list...), hoặc báo dung lượng ổ đĩa/VRAM/RAM chưa kiểm chứng.';
    assert.ok(DIRECT_MODE_ANTI_FABRICATION_RULE.includes(expectedLine));

    const fastPrompt = buildDirectSystemPrompt({ nodeName: 'lab-gpu-a', instruction: 'Chào bạn' });
    const codingPrompt = buildDirectSystemPrompt({ nodeName: 'lab-gpu-a', projectId: 'p1', instruction: 'Giải thích hàm auth' });
    const generalPrompt = buildDirectSystemPrompt({
      nodeName: 'lab-gpu-a',
      instruction: 'Phân tích tổng quan kiến trúc và các thành phần mở rộng của hệ thống dài hơn bình thường'
    });

    assert.ok(fastPrompt.includes(expectedLine), 'fast_chat missing anti-fabrication rule');
    assert.ok(codingPrompt.includes(expectedLine), 'coding missing anti-fabrication rule');
    assert.ok(generalPrompt.includes(expectedLine), 'general missing anti-fabrication rule');
  });

  it('blocks fabricated command reports when executedSubtasks=0 and enforces UI transparency gate', async () => {
    const fakeTable = '| Filesystem | Size | Used | Avail |\n|---|---|---|---|\n| /dev/sda1 | 100G | 20G | 80G |';
    const rawDf = 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/sda1       100G   20G   80G  20% /';

    assert.equal(detectSimulatedCommandReport(fakeTable), true);
    assert.equal(detectSimulatedCommandReport(rawDf), true);
    assert.equal(detectSimulatedCommandReport('Xin chào, tôi có thể giúp gì?'), false);

    assert.equal(guardZeroSubtaskReply({ reply: fakeTable, executedSubtasks: 0 }).blocked, true);
    assert.equal(guardZeroSubtaskReply({ reply: rawDf, executedSubtasks: 0, hasLiveTelemetry: true }).blocked, true);
    assert.equal(guardZeroSubtaskReply({ reply: 'Xin chào anh!', executedSubtasks: 0 }).blocked, false);
    assert.equal(guardZeroSubtaskReply({ reply: fakeTable, executedSubtasks: 1 }).blocked, false);

    assert.equal(countExecutedSubtasks([{ status: 'pending' }, { status: 'skipped' }]), 0);
    assert.equal(countExecutedSubtasks([{ status: 'done' }, { status: 'pending' }]), 1);

    const tmpDir = makeTempDir();
    try {
      const swarm = makeTestSwarm({ dataDir: tmpDir });
      swarm.scheduleAutoTitleConversation = () => {};
      swarm.callNodeAi = async () => ({
        ok: true,
        nodeId: 'node-a',
        nodeName: 'lab-gpu-a',
        engine: 'local-ai',
        model: 'qwen4:35b-a3b',
        reply: `${rawDf}\nNVIDIA-SMI 550.54`
      });

      const { job, assistantMsg } = await swarm.submitChatRequest({
        text: 'Chào bạn, tóm tắt giúp mình',
        mode: 'direct'
      });
      await waitForJobTerminal(swarm, job);

      assert.equal(job.executedSubtasks, 0);
      assert.match(job.finalSummary, /executedSubtasks = 0/);
      assert.equal(assistantMsg.meta.executedSubtasks, 0);
      assert.equal(assistantMsg.meta.simulatedReportBlocked, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const chatJs = fs.readFileSync(path.resolve('public/chat.js'), 'utf8');
    assert.match(chatJs, /job && job\.subtasks && job\.subtasks\.length > 0 && executedSubtasksCount > 0/);
  });
});
