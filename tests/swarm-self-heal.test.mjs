import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MAX_SELF_HEAL,
  formatCurrentDateTimeContext,
  classifySubtaskType,
  shouldApplyCodeEditAntiCheatGate,
  requiresNodeToolExecution,
  classifySubtaskFailure,
  planSelfHealRecovery
} from '../src/swarm-self-heal.mjs';
import { buildDirectSystemPrompt, SwarmOrchestrator } from '../src/swarm.mjs';

function makeTestOrchestrator(tmpDir, { nodes = [], aiPool = null } = {}) {
  const defaultNodes = nodes.length > 0 ? nodes : [
    {
      nodeId: 'node-a',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      busy: false,
      platform: 'linux',
      deviceType: 'desktop',
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }, { name: 'qwen2.5-coder:7b' }] },
      activeModel: 'qwen4:35b-a3b',
      gpu: { name: 'RTX 3080', vramGb: 24 },
      ram: { totalGb: 32 },
      clis: ['codex'],
      agents: { codex: { available: true } },
      projects: []
    },
    {
      nodeId: 'node-b',
      nodeName: 'DESKTOP-NNDGK3C',
      isSelf: false,
      online: true,
      busy: false,
      platform: 'win32',
      deviceType: 'desktop',
      ollama: { available: true, models: [{ name: 'qwen3.5:4b' }] },
      activeModel: 'qwen3.5:4b',
      gpu: { name: 'RTX 4060', vramGb: 8 },
      ram: { totalGb: 16 },
      clis: [],
      agents: {},
      projects: []
    }
  ];
  return new SwarmOrchestrator({
    dataDir: tmpDir,
    getConfig: () => ({
      nodeId: 'node-a',
      nodeName: 'tun-ubun-3080',
      activeModel: 'qwen4:35b-a3b',
      ollamaUrl: 'http://127.0.0.1:1'
    }),
    getLinkedNodes: async () => defaultNodes,
    resolveTarget: (id) => {
      const found = defaultNodes.find((n) => n.nodeId === id) || defaultNodes[0];
      return { isSelf: found.isSelf, node: found };
    },
    peerAuthHeaders: () => ({}),
    aiPool,
    worklog: { addReport: () => {}, list: () => [] }
  });
}

async function waitForTerminalJob(job, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !['done', 'warning', 'error', 'cancelled'].includes(job.status)) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('formatCurrentDateTimeContext injects Vietnamese weekday, date, and timezone into direct and planner prompts', () => {
  const sampleDate = new Date('2026-12-29T05:30:00Z');
  const ctx = formatCurrentDateTimeContext(sampleDate);
  assert.match(ctx.weekdayVi, /^(Chủ Nhật|Thứ Hai|Thứ Ba|Thứ Tư|Thứ Năm|Thứ Sáu|Thứ Bảy)$/);
  assert.match(ctx.dateVi, /^\d{2}\/\d{2}\/\d{4}$/);
  assert.match(ctx.offset, /^UTC[+-]\d{2}:\d{2}$/);
  assert.match(ctx.promptLine, /^current_datetime:/);

  const directFast = buildDirectSystemPrompt({ nodeName: 'tun-ubun-3080', instruction: 'Hôm nay thứ mấy?' });
  assert.match(directFast, /current_datetime:/);

  const swarmSrc = fs.readFileSync(new URL('../src/swarm.mjs', import.meta.url), 'utf8');
  assert.match(swarmSrc, /const dateTimeCtx = formatCurrentDateTimeContext\(\);[\s\S]{0,260}dateTimeCtx\.promptLine/);
});

test('strict subtask classification restricts anti-cheat diff gate strictly to code_edit', () => {
  assert.equal(classifySubtaskType({ title: 'Trả lời hôm nay thứ mấy', engine: 'external-api' }), 'text_qa');
  assert.equal(classifySubtaskType({ title: 'Tạo ảnh buổi chiều', engine: 'image-gen' }), 'media_gen');
  assert.equal(classifySubtaskType({ title: 'Kiểm tra dung lượng ổ cứng', engine: 'shell', instruction: 'df -h' }), 'shell_command');
  assert.equal(classifySubtaskType({ title: 'Fix bug login', role: 'coder', engine: 'codex', targetFiles: ['src/auth.mjs'] }), 'code_edit');

  // Even if Planner mislabels a date/time Q&A as code_edit, classifier corrects it to text_qa
  assert.equal(classifySubtaskType({ type: 'code_edit', title: 'Trả lời hôm nay thứ mấy', role: 'coder', engine: 'codex' }), 'text_qa');

  assert.equal(shouldApplyCodeEditAntiCheatGate({ subtaskType: 'text_qa', engine: 'codex' }), false);
  assert.equal(shouldApplyCodeEditAntiCheatGate({ subtaskType: 'shell_command', engine: 'shell' }), false);
  assert.equal(shouldApplyCodeEditAntiCheatGate({ subtaskType: 'media_gen', engine: 'image-gen' }), false);
  assert.equal(shouldApplyCodeEditAntiCheatGate({ subtaskType: 'code_edit', engine: 'codex' }), true);
  assert.equal(shouldApplyCodeEditAntiCheatGate({ subtaskType: 'code_edit', engine: 'codex', bypassCodeEditGate: true }), false);

  assert.equal(requiresNodeToolExecution({ subtaskType: 'shell_command', engine: 'shell' }), true);
  assert.equal(requiresNodeToolExecution({ subtaskType: 'code_edit', engine: 'codex' }), true);
  assert.equal(requiresNodeToolExecution({ subtaskType: 'text_qa', engine: 'external-api' }), false);
  assert.equal(requiresNodeToolExecution({ subtaskType: 'media_gen', engine: 'image-gen' }), false);
});

test('Scenario (a): "Hôm nay thứ mấy + tạo ảnh buổi chiều" runs text_qa + image-gen cleanly with zero anti-cheat block', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-sh-a-'));
  try {
    const orch = makeTestOrchestrator(tmp);
    let capturedPlannerPrompt = '';
    orch.callNodeAi = async ({ messages = [] }) => {
      if (!capturedPlannerPrompt) {
        capturedPlannerPrompt = messages.map((m) => m.content || '').join('\n');
      }
      return {
        ok: true,
        nodeId: 'node-a',
        nodeName: 'tun-ubun-3080',
        engine: 'local-ai',
        model: 'qwen4:35b-a3b',
        reply: JSON.stringify({
          mode: 'delegate',
          planSummary: 'Trả lời thứ ngày hiện tại & tạo ảnh buổi chiều',
          subtasks: [
            {
              id: 'sub-1',
              type: 'text_qa',
              title: 'Hôm nay thứ mấy',
              role: 'researcher',
              deps: [],
              targetNodeId: 'node-a',
              engine: 'codex',
              instruction: 'Trả lời hôm nay thứ mấy dựa trên current_datetime'
            },
            {
              id: 'sub-2',
              type: 'media_gen',
              title: 'Tạo ảnh buổi chiều',
              role: 'researcher',
              deps: [],
              targetNodeId: 'node-a',
              engine: 'image-gen',
              instruction: 'Tạo ảnh hoàng hôn buổi chiều ấm áp'
            }
          ]
        })
      };
    };
    orch.dispatchWorkerSubtask = async ({ engine, instruction }) => {
      if (engine === 'image-gen') {
        return { ok: true, output: 'Đã tạo ảnh afternoon.png', durationMs: 20 };
      }
      return { ok: true, output: `Hôm nay là ${formatCurrentDateTimeContext().weekdayVi}.`, durationMs: 10, patches: [], executedCommands: [] };
    };

    const { job } = await orch.submitChatRequest({ text: 'Hôm nay thứ mấy + tạo ảnh buổi chiều', mode: 'swarm' });
    await waitForTerminalJob(job);

    assert.match(capturedPlannerPrompt, /current_datetime:/);
    assert.equal(job.status, 'done');
    assert.equal(job.subtasks[0].subtaskType, 'text_qa');
    assert.equal(job.subtasks[1].subtaskType, 'media_gen');
    assert.equal(job.subtasks[0].dishonestCompletionBlocked, false);
    assert.equal(job.subtasks[1].dishonestCompletionBlocked, false);
    assert.match(job.finalSummary, /afternoon\.png/);
    assert.doesNotMatch(job.finalSummary, /chống gian dối/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Scenario (b): ANTI_CHEAT_NO_DIFF on read-only task auto-heals by reclassifying & bypassing diff gate', async () => {
  const errCode = classifySubtaskFailure('Bị chặn chống gian dối: không có diff/patch', { sub: { subtaskType: 'code_edit' } });
  assert.equal(errCode, 'ANTI_CHEAT_NO_DIFF');

  const plan = planSelfHealRecovery({
    errorCode: 'ANTI_CHEAT_NO_DIFF',
    reasonRaw: 'Bị chặn chống gian dối: không có diff/patch',
    sub: { id: 'sub-ro', title: 'Kiểm tra trạng thái cụm máy', role: 'coder', subtaskType: 'code_edit', engine: 'codex', targetFiles: [] },
    healRound: 0,
    maxSelfHeal: DEFAULT_MAX_SELF_HEAL
  });
  assert.equal(plan.canRetry, true);
  assert.equal(plan.acceptExistingOutputIfValid, true);
  assert.equal(plan.bypassCodeEditGate, true);
  assert.equal(plan.nextSubtaskType, 'text_qa');

  // Verify true code_edit does NOT bypass gate — instead feeds rejection reason back
  const trueCodePlan = planSelfHealRecovery({
    errorCode: 'ANTI_CHEAT_NO_DIFF',
    reasonRaw: 'ANTI_CHEAT_NO_DIFF: no diff/patch produced',
    sub: { id: 'sub-code', title: 'Sửa bug auth.mjs', role: 'coder', subtaskType: 'code_edit', engine: 'codex', targetFiles: ['src/auth.mjs'] },
    roster: [
      { nodeId: 'node-a', nodeName: 'Node-A', online: true, clis: ['codex'], ollamaAvailable: true, models: ['qwen2.5-coder:7b'], vramGb: 12 }
    ],
    healRound: 0,
    maxSelfHeal: DEFAULT_MAX_SELF_HEAL
  });
  assert.equal(trueCodePlan.canRetry, true);
  assert.equal(Boolean(trueCodePlan.acceptExistingOutputIfValid), false);
  assert.equal(trueCodePlan.bypassCodeEditGate, false);
  assert.match(trueCodePlan.repairPromptNote, /ANTI_CHEAT_NO_DIFF/);
});

test('Scenario (c): AUTO_REAPED timeout auto-reroutes to idle healthy peer node while sibling image-gen succeeds', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-sh-c-'));
  try {
    const orch = makeTestOrchestrator(tmp);
    orch.callNodeAi = async () => ({
      ok: true,
      nodeId: 'node-a',
      nodeName: 'tun-ubun-3080',
      engine: 'local-ai',
      model: 'qwen4:35b-a3b',
      reply: JSON.stringify({
        mode: 'delegate',
        planSummary: 'Tóm tắt & tạo ảnh song song',
        subtasks: [
          {
            id: 'sub-1',
            type: 'text_qa',
            title: 'Phân tích nội dung',
            role: 'researcher',
            deps: [],
            targetNodeId: 'node-a',
            engine: 'local-ai',
            instruction: 'Phân tích ngắn gọn'
          },
          {
            id: 'sub-2',
            type: 'media_gen',
            title: 'Tạo ảnh minh họa',
            role: 'researcher',
            deps: [],
            targetNodeId: 'node-a',
            engine: 'image-gen',
            instruction: 'Vẽ ảnh'
          }
        ]
      })
    });

    const seenNodesForSub1 = [];
    orch.dispatchWorkerSubtask = async ({ targetNodeId, engine }) => {
      if (engine === 'image-gen') {
        return { ok: true, output: 'Created img.png', durationMs: 10 };
      }
      seenNodesForSub1.push(targetNodeId);
      if (targetNodeId === 'node-a') {
        throw new Error('AUTO_REAPED: Bị treo không có tín hiệu hoạt động mới (auto-reaped)');
      }
      return { ok: true, output: 'Hoàn thành từ node dự phòng DESKTOP-NNDGK3C!', durationMs: 15 };
    };

    const { job } = await orch.submitChatRequest({ text: 'Phân tích và tạo ảnh minh họa', mode: 'swarm' });
    await waitForTerminalJob(job);

    assert.equal(job.status, 'done');
    assert.ok(seenNodesForSub1.includes('node-a'));
    assert.ok(seenNodesForSub1.includes('node-b'), `Expected reroute to idle node-b, got: ${JSON.stringify(seenNodesForSub1)}`);
    assert.equal(job.subtasks[0].status, 'done');
    assert.equal(job.subtasks[1].status, 'done');
    assert.match(job.finalSummary, /DESKTOP-NNDGK3C/);
    assert.match(job.finalSummary, /img\.png/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Scenario (d): Exhausted max_self_heal=2 triggers circuit breaker cleanly and TOOL_UNAVAILABLE_ON_FALLBACK never routes shell to cloud text-only API', async () => {
  const errCode = classifySubtaskFailure('TOOL_UNAVAILABLE_ON_FALLBACK: Google AI Studio text-only', {
    sub: { subtaskType: 'shell_command', engine: 'external-api' }
  });
  assert.equal(errCode, 'TOOL_UNAVAILABLE_ON_FALLBACK');

  // Verify tool-requiring fallback routes back to local node agent, never external-api
  const toolHeal = planSelfHealRecovery({
    errorCode: 'TOOL_UNAVAILABLE_ON_FALLBACK',
    reasonRaw: 'no tool calling on cloud api',
    sub: { id: 's-shell', title: 'Chạy df -h', subtaskType: 'shell_command', engine: 'external-api', targetNodeId: 'node-a' },
    roster: [
      { nodeId: 'node-a', nodeName: 'tun-ubun-3080', online: true, ollamaAvailable: true, models: ['qwen2.5-coder:7b'], vramGb: 24, clis: ['codex'] }
    ],
    healRound: 0,
    maxSelfHeal: DEFAULT_MAX_SELF_HEAL
  });
  assert.equal(toolHeal.canRetry, true);
  assert.notEqual(toolHeal.nextEngine, 'external-api');

  // Verify exhausted max_self_heal = 2 trips circuit breaker without infinite loop
  const exhausted = planSelfHealRecovery({
    errorCode: 'AUTO_REAPED',
    reasonRaw: 'AUTO_REAPED timeout',
    sub: {
      id: 's-ex',
      selfHealHistory: [
        { round: 1, errorCode: 'AUTO_REAPED', strategy: 'reroute-idle-node', detail: 'Chuyển node-b' },
        { round: 2, errorCode: 'AUTO_REAPED', strategy: 'fallback-lighter-model', detail: 'Đổi sang qwen2.5:3b' }
      ]
    },
    healRound: 2,
    maxSelfHeal: DEFAULT_MAX_SELF_HEAL
  });
  assert.equal(exhausted.canRetry, false);
  assert.equal(exhausted.circuitBroken, true);
  assert.match(exhausted.summary, /2\/2/);
  assert.match(exhausted.summary, /reroute-idle-node/);
  assert.match(exhausted.summary, /fallback-lighter-model/);

  // Integration: shell_command with external-api available in pool must NEVER fallback to external-api
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-sh-d-'));
  try {
    const fakeAiPool = {
      vault: { rotation: { autoEscalateLocalToApi: true } },
      getPublicState: () => ({ activeApiCount: 2, rotation: { fallbackToExternalApi: true } })
    };
    const orch = makeTestOrchestrator(tmp, { aiPool: fakeAiPool });
    orch.callNodeAi = async () => ({
      ok: true,
      nodeId: 'node-a',
      nodeName: 'tun-ubun-3080',
      engine: 'local-ai',
      model: 'qwen4:35b-a3b',
      reply: JSON.stringify({
        mode: 'delegate',
        planSummary: 'Test tool fallback & circuit breaker',
        subtasks: [
          {
            id: 'sub-shell',
            type: 'shell_command',
            title: 'Chạy lệnh kiểm tra đĩa',
            role: 'tester',
            deps: [],
            targetNodeId: 'node-a',
            engine: 'shell',
            instruction: 'df -h'
          }
        ]
      })
    });
    const enginesCalled = [];
    orch.dispatchWorkerSubtask = async ({ engine }) => {
      enginesCalled.push(engine);
      throw new Error('AUTO_REAPED: worker timed out');
    };

    const { job } = await orch.submitChatRequest({ text: 'Chạy lệnh df -h', mode: 'swarm' });
    await waitForTerminalJob(job);

    assert.equal(job.status, 'error');
    assert.ok(!enginesCalled.includes('external-api'), `shell_command must NEVER fallback to text-only external-api, got: ${JSON.stringify(enginesCalled)}`);
    assert.ok(enginesCalled.length <= 10, `Circuit breaker should stop loop cleanly, got ${enginesCalled.length} calls: ${JSON.stringify(enginesCalled)}`);
    assert.ok(job.subtasks[0].selfHealAttempts <= DEFAULT_MAX_SELF_HEAL);
    assert.equal(job.subtasks[0].selfHealAttempts, DEFAULT_MAX_SELF_HEAL);
    assert.ok(job.subtasks[0].selfHealSummary.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
