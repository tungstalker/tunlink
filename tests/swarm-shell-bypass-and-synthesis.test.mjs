import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { SwarmOrchestrator } from '../src/swarm.mjs';
import { runIsolatedWorkerSubtask, executeTaskLocally } from '../src/executor.mjs';
import {
  isShellEngine,
  resolvePureShellCommand,
  buildVerbatimShellSynthesis
} from '../src/swarm-stability-guards.mjs';
import {
  buildInterAiHandoffBlock,
  prepareSubtaskExecutionInput
} from '../src/orchestrator/index.mjs';

function makeTempDir(prefix = 'tunlink-shell-reg-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeNodes() {
  return [
    {
      nodeId: 'node-host',
      nodeName: 'host-linux',
      online: true,
      isSelf: true,
      platform: 'linux',
      gpu: { name: 'RTX 3080', vramGb: 24 },
      vramGb: 24,
      ram: { totalGb: 64 },
      ollamaNumParallel: 1,
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
      activeModel: 'qwen4:35b-a3b'
    }
  ];
}

function makeTestSwarm({ dataDir, nodes = makeNodes(), localMemory = null, localAiSkills = null, projectContextManager = null, obsidianVault = null } = {}) {
  const cfg = {
    nodeId: 'node-host',
    nodeName: 'host-linux',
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
      return { isSelf: true, node: n, baseUrl: '', peer: {} };
    },
    peerAuthHeaders: () => ({}),
    localMemory,
    localAiSkills,
    projectContextManager,
    obsidianVault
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
  throw new Error(`Job ${job.id} did not reach terminal state (status=${job.status}, active=${swarm.activeJobIds.has(job.id)})`);
}

describe('P0: engine=shell bypasses prompt/rule/harness/memory injection', () => {
  it('resolvePureShellCommand separates pure command from prose/injected text and keeps quoted Vietnamese', () => {
    assert.equal(isShellEngine('shell'), true);
    assert.equal(isShellEngine({ engine: 'SHELL' }), true);
    assert.equal(isShellEngine({ engine: 'local-ai' }), false);

    const okPure = resolvePureShellCommand({
      command: 'echo PURE_SHELL_OK',
      description: 'TUÂN THỦ quy tắc tiếng Việt (mô tả)'
    });
    assert.equal(okPure.ok, true);
    assert.equal(okPure.command, 'echo PURE_SHELL_OK');
    assert.equal(okPure.source, 'command');

    const okQuotedVi = resolvePureShellCommand({
      command: 'echo "Xin chào thế giới"'
    });
    assert.equal(okQuotedVi.ok, true);
    assert.equal(okQuotedVi.command, 'echo "Xin chào thế giới"');

    const okFenced = resolvePureShellCommand({
      command: '```sh\nprintf "ok"\n```'
    });
    assert.equal(okFenced.ok, true);
    assert.equal(okFenced.command, 'printf "ok"');

    const missingCmd = resolvePureShellCommand({
      description: 'Kiểm tra hệ thống',
      prompt: 'Chạy lệnh kiểm tra đĩa'
    });
    assert.equal(missingCmd.ok, false);
    assert.equal(missingCmd.code, 'SHELL_COMMAND_MISSING');

    const injectedRule = resolvePureShellCommand({
      instruction: 'TUÂN THỦ (bắt buộc)\n[BỘ NHỚ NGỮ CẢNH DỰ ÁN]\necho hi'
    });
    assert.equal(injectedRule.ok, false);
    assert.equal(injectedRule.code, 'SHELL_PROSE_COMMAND_REJECTED');

    const proseInst = resolvePureShellCommand({
      instruction: 'Hãy kiểm tra dung lượng ổ đĩa & RAM'
    });
    assert.equal(proseInst.ok, false);
    assert.equal(proseInst.code, 'SHELL_PROSE_COMMAND_REJECTED');

    const enProse = resolvePureShellCommand({
      instruction: 'Please inspect all system logs and report errors'
    });
    assert.equal(enProse.ok, false);
    assert.equal(enProse.code, 'SHELL_PROSE_COMMAND_REJECTED');
  });

  it('prepareSubtaskExecutionInput strips ALL prompt/rule/harness/memory for engine=shell', () => {
    const out = prepareSubtaskExecutionInput(
      {
        id: 'sub-1',
        engine: 'shell',
        command: 'echo CLEAN_ONLY',
        description: 'Mô tả bằng tiếng Việt cho UI',
        instruction: 'TUÂN THỦ quy tắc cũ'
      },
      {
        workerProjectCtx: '[BỘ NHỚ NGỮ CẢNH DỰ ÁN — BẮT BUỘC ĐỌC & TUÂN THỦ]',
        interAiBlock: '=== BẢNG GIAO TIẾP SWARM ===',
        obsWorkerHint: '## Obsidian Memory',
        skillsRulesHint: 'TUÂN THỦ BỘ QUY TẮC & HARNESS',
        harness: { autoVerify: true, worktreeIsolation: true },
        localMemory: { buildPromptContext: async () => ({ context: '[BỘ NHỚ DÀI HẠN LIÊN QUAN]' }) },
        memoryContext: '[BỘ NHỚ DÀI HẠN LIÊN QUAN]'
      }
    );
    assert.equal(out.isShell, true);
    assert.equal(out.ok, true);
    assert.equal(out.command, 'echo CLEAN_ONLY');
    assert.equal(out.instruction, 'echo CLEAN_ONLY');
    assert.equal(out.harness, null);
    assert.equal(out.localMemory, null);
    assert.equal(out.memoryContext, '');
  });

  it('runIsolatedWorkerSubtask and executeTaskLocally never inject localMemory or run prose for engine=shell', async () => {
    const tmpDir = makeTempDir();
    let memoryCalls = 0;
    const fakeMemory = {
      buildPromptContext: async () => {
        memoryCalls += 1;
        return { context: '[BỘ NHỚ DÀI HẠN LIÊN QUAN (Local RAG)]\nTUÂN THỦ (bắt buộc)' };
      }
    };
    try {
      const okWorker = await runIsolatedWorkerSubtask({
        engine: 'shell',
        command: 'echo PURE_WORKER_OK',
        instruction: 'TUÂN THỦ quy tắc & [BỘ NHỚ]',
        projectPath: tmpDir,
        config: { nodeId: 'node-host', nodeName: 'host-linux' },
        harness: { autoVerify: true, worktreeIsolation: true },
        localMemory: fakeMemory,
        memoryContext: '[BỘ NHỚ DÀI HẠN LIÊN QUAN]\nTUÂN THỦ'
      });
      assert.equal(okWorker.ok, true);
      assert.equal(okWorker.exitCode, 0);
      assert.match(okWorker.stdout, /PURE_WORKER_OK/);
      assert.equal(memoryCalls, 0);

      const badWorker = await runIsolatedWorkerSubtask({
        engine: 'shell',
        command: '',
        instruction: 'TUÂN THỦ quy tắc (bắt buộc)\n[BỘ NHỚ NGỮ CẢNH]',
        projectPath: tmpDir,
        config: { nodeId: 'node-host', nodeName: 'host-linux' },
        localMemory: fakeMemory
      });
      assert.equal(badWorker.ok, false);
      assert.equal(badWorker.exitCode, 2);
      assert.equal(badWorker.commandOutputs?.[0]?.blockCode, 'SHELL_PROSE_COMMAND_REJECTED');
      assert.equal(memoryCalls, 0);

      const badLocal = await executeTaskLocally({
        project: { path: tmpDir },
        engine: 'shell',
        command: '',
        instruction: 'Hãy kiểm tra dung lượng đĩa',
        config: { nodeId: 'node-host', nodeName: 'host-linux' },
        localMemory: fakeMemory,
        memoryContext: '[BỘ NHỚ DÀI HẠN LIÊN QUAN]'
      });
      assert.equal(badLocal.exitCode, 2);
      assert.match(badLocal.stderr, /từ chối fallback/i);
      assert.equal(memoryCalls, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('SwarmOrchestrator dispatches pure shell command with active Rules/Harness/Memory and preserves it across self-heal', async () => {
    const tmpDir = makeTempDir();
    let localMemCalls = 0;
    const fakeMemory = {
      buildPromptContext: async () => {
        localMemCalls += 1;
        return { context: '[BỘ NHỚ DÀI HẠN LIÊN QUAN]\nTUÂN THỦ tuyệt đối' };
      }
    };
    const fakeSkills = {
      buildPromptContext: () => 'TUÂN THỦ BỘ QUY TẮC:\n[BỘ QUY TẮC BẮT BUỘC]',
      getEffectiveHarness: () => ({ autoVerify: true, worktreeIsolation: true, maxRepairRounds: 2 })
    };
    const fakeProjCtx = {
      buildPromptBlock: () => '[BỘ NHỚ NGỮ CẢNH DỰ ÁN — BẮT BUỘC ĐỌC & TUÂN THỦ]'
    };
    const fakeObsidian = {
      buildAiMemoryContext: () => '[BỘ NHỚ OBSIDIAN]\nTUÂN THỦ',
      recordSwarmJob: () => {}
    };
    try {
      const swarm = makeTestSwarm({
        dataDir: tmpDir,
        localMemory: fakeMemory,
        localAiSkills: fakeSkills,
        projectContextManager: fakeProjCtx,
        obsidianVault: fakeObsidian
      });
      swarm.callNodeAi = async () => ({
        ok: true,
        nodeId: 'node-host',
        nodeName: 'host-linux',
        engine: 'local-ai',
        model: 'qwen4:35b-a3b',
        reply: JSON.stringify({
          mode: 'delegate',
          planSummary: 'Run pure shell check',
          subtasks: [
            {
              id: 'sub-shell',
              type: 'shell_command',
              title: 'Echo marker',
              role: 'tester',
              deps: [],
              targetNodeId: 'node-host',
              engine: 'shell',
              command: 'echo PURE_SHELL_E2E',
              description: 'Chạy lệnh kiểm tra mẫu bằng tiếng Việt (mô tả)'
            }
          ]
        })
      });

      const observedDispatches = [];
      const origDispatch = swarm.dispatchWorkerSubtask.bind(swarm);
      swarm.dispatchWorkerSubtask = async (args) => {
        observedDispatches.push(args);
        return origDispatch(args);
      };

      const { job } = await swarm.submitChatRequest({ text: 'Chạy echo PURE_SHELL_E2E', mode: 'swarm' });
      await waitForJobTerminal(swarm, job);

      assert.equal(observedDispatches.length, 1);
      assert.equal(observedDispatches[0].command, 'echo PURE_SHELL_E2E');
      assert.equal(observedDispatches[0].instruction, 'echo PURE_SHELL_E2E');
      assert.equal(observedDispatches[0].harness, null);
      assert.ok(!/TUÂN|\[BỘ|BẢNG GIAO TIẾP SWARM/.test(observedDispatches[0].instruction));
      assert.equal(job.status, 'done');
      assert.equal(job.subtasks[0].exitCode, 0);
      assert.match(job.subtasks[0].stdout, /PURE_SHELL_E2E/);
      assert.equal(localMemCalls, 0);

      // Verify self-heal does NOT append [TỰ KHẮC PHỤC ...] prose onto shell command
      const healCalls = [];
      swarm.callNodeAi = async () => ({
        ok: true,
        nodeId: 'node-host',
        nodeName: 'host-linux',
        engine: 'local-ai',
        model: 'qwen4:35b-a3b',
        reply: JSON.stringify({
          mode: 'delegate',
          planSummary: 'Test shell self-heal purity',
          subtasks: [
            {
              id: 'sub-heal',
              type: 'shell_command',
              title: 'Failing shell step',
              role: 'tester',
              deps: [],
              targetNodeId: 'node-host',
              engine: 'shell',
              command: 'echo FAIL_ME && exit 17',
              description: 'Kiểm thử self-heal không chèn prose vào shell'
            }
          ]
        })
      });
      swarm.dispatchWorkerSubtask = async (args) => {
        healCalls.push(args);
        return {
          ok: false,
          exitCode: 17,
          stdout: 'before-fail',
          stderr: 'ERR_SYNTHETIC_17',
          output: 'before-fail\n--- STDERR ---\nERR_SYNTHETIC_17',
          error: 'ERR_SYNTHETIC_17',
          commandOutputs: [{ command: args.command, exitCode: 17, stdout: 'before-fail', stderr: 'ERR_SYNTHETIC_17', output: 'ERR_SYNTHETIC_17' }]
        };
      };
      const { job: healJob } = await swarm.submitChatRequest({ text: 'Run failing shell step', mode: 'swarm' });
      await waitForJobTerminal(swarm, healJob);
      assert.ok(healCalls.length >= 1);
      for (const call of healCalls) {
        assert.equal(call.command, 'echo FAIL_ME && exit 17');
        assert.equal(call.instruction, 'echo FAIL_ME && exit 17');
        assert.ok(!/TỰ KHẮC PHỤC|TUÂN|\[BỘ/.test(call.instruction));
      }
      assert.equal(healJob.status, 'error');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('P1: FAILED subtask stdout/stderr handoff to synthesis & parent status finalization', () => {
  it('buildInterAiHandoffBlock and buildVerbatimShellSynthesis include exitCode, stdout, and stderr of FAILED steps', () => {
    const subs = [
      { id: 'sub-1', title: 'Check A', waveIndex: 1, status: 'error', engine: 'shell', targetNodeName: 'host-linux', command: 'cmd-a', exitCode: 127, stdout: 'out-a', stderr: 'sh: cmd-a: not found', output: '', commandOutputs: [{ command: 'cmd-a', exitCode: 127, stdout: 'out-a', stderr: 'sh: cmd-a: not found', output: '' }] },
      { id: 'sub-2', title: 'Check B', waveIndex: 1, status: 'error', engine: 'shell', targetNodeName: 'host-linux', command: 'cmd-b', exitCode: 2, stdout: 'out-b', stderr: 'Syntax error: "(" unexpected', output: '', commandOutputs: [{ command: 'cmd-b', exitCode: 2, stdout: 'out-b', stderr: 'Syntax error: "(" unexpected', output: '' }] },
      { id: 'sub-3', title: 'Check C', waveIndex: 1, status: 'error', engine: 'shell', targetNodeName: 'host-linux', command: 'cmd-c', exitCode: 1, stdout: 'out-c', stderr: 'ERR_PERMISSION_DENIED', output: '', commandOutputs: [{ command: 'cmd-c', exitCode: 1, stdout: 'out-c', stderr: 'ERR_PERMISSION_DENIED', output: '' }] }
    ];
    const synth = { id: 'sub-4', title: 'Tổng hợp kết quả', waveIndex: 2, deps: ['sub-1', 'sub-2', 'sub-3'], engine: 'local-ai', model: 'qwen4:35b-a3b', targetNodeName: 'host-linux' };
    const subById = new Map([...subs, synth].map((s) => [s.id, s]));

    const block = buildInterAiHandoffBlock({ instruction: 'Run checks', planSummary: 'Checks', subtasks: [...subs, synth] }, synth, subById, []);
    assert.match(block, /\[sub-1\].*FAILED/);
    assert.match(block, /exitCode: 127/);
    assert.match(block, /out-a/);
    assert.match(block, /sh: cmd-a: not found/);
    assert.match(block, /exitCode: 2/);
    assert.match(block, /out-b/);
    assert.match(block, /Syntax error: "\(" unexpected/);
    assert.match(block, /exitCode: 1/);
    assert.match(block, /out-c/);
    assert.match(block, /ERR_PERMISSION_DENIED/);

    const verbatim = buildVerbatimShellSynthesis(subs);
    assert.match(verbatim, /exit 127/);
    assert.match(verbatim, /out-a/);
    assert.match(verbatim, /sh: cmd-a: not found/);
    assert.match(verbatim, /Syntax error: "\(" unexpected/);
    assert.match(verbatim, /ERR_PERMISSION_DENIED/);
  });

  it('Case A: hard fail gate skips LLM synthesis when all sub-1..3 fail; Case B: partial failure passes <verified_tool_output> at temperature=0.1', async () => {
    const tmpDir = makeTempDir();
    try {
      const swarm = makeTestSwarm({ dataDir: tmpDir });
      let synthesisCalls = 0;
      swarm.callNodeAi = async ({ messages, prompt }) => {
        const userTxt = String(prompt || messages?.find((m) => m.role === 'user')?.content || '');
        if (userTxt.includes('<verified_tool_output>') || userTxt.includes('=== BẢNG GIAO TIẾP SWARM ===') || userTxt.includes('STDERR:')) {
          synthesisCalls += 1;
          return {
            ok: true,
            nodeId: 'node-host',
            nodeName: 'host-linux',
            engine: 'local-ai',
            model: 'qwen4:35b-a3b',
            reply: 'SHOULD_NOT_BE_CALLED'
          };
        }
        return {
          ok: true,
          nodeId: 'node-host',
          nodeName: 'host-linux',
          engine: 'local-ai',
          model: 'qwen4:35b-a3b',
          reply: JSON.stringify({
            mode: 'delegate',
            planSummary: 'Verify 3 shell checks then synthesize',
            subtasks: [
              { id: 'sub-1', type: 'shell_command', title: 'Step 1', role: 'tester', deps: [], targetNodeId: 'node-host', engine: 'shell', command: 'check_one' },
              { id: 'sub-2', type: 'shell_command', title: 'Step 2', role: 'tester', deps: [], targetNodeId: 'node-host', engine: 'shell', command: 'check_two' },
              { id: 'sub-3', type: 'shell_command', title: 'Step 3', role: 'tester', deps: [], targetNodeId: 'node-host', engine: 'shell', command: 'check_three' },
              { id: 'sub-4', type: 'text_qa', title: 'Tổng hợp báo cáo', role: 'reviewer', deps: ['sub-1', 'sub-2', 'sub-3'], targetNodeId: 'node-host', engine: 'local-ai', model: 'qwen4:35b-a3b', instruction: 'Tổng hợp trung thực lỗi của sub-1, sub-2, sub-3' }
            ]
          })
        };
      };

      const failByCmd = {
        check_one: { exitCode: 127, stdout: 'STDOUT_STEP_1', stderr: 'STDERR_STEP_1_NOT_FOUND' },
        check_two: { exitCode: 2, stdout: 'STDOUT_STEP_2', stderr: 'STDERR_STEP_2_SYNTAX' },
        check_three: { exitCode: 13, stdout: 'STDOUT_STEP_3', stderr: 'STDERR_STEP_3_EACCES' }
      };
      swarm.dispatchWorkerSubtask = async ({ command }) => {
        const f = failByCmd[command] || { exitCode: 1, stdout: '', stderr: 'unknown' };
        return {
          ok: false,
          exitCode: f.exitCode,
          stdout: f.stdout,
          stderr: f.stderr,
          output: '',
          error: '',
          commandOutputs: [{ command, exitCode: f.exitCode, stdout: f.stdout, stderr: f.stderr, output: '' }]
        };
      };

      const { job } = await swarm.submitChatRequest({ text: 'Run 3 checks and summarize', mode: 'swarm' });
      await waitForJobTerminal(swarm, job);

      assert.equal(synthesisCalls, 0, 'Hard Fail Gate must skip LLM synthesis when all subtasks fail');
      const sub4 = job.subtasks.find((s) => s.id === 'sub-4');
      assert.equal(sub4.status, 'error');
      assert.equal(sub4.model, 'hard-fail-gate');
      for (const expected of ['127', 'STDERR_STEP_1_NOT_FOUND', '2', 'STDERR_STEP_2_SYNTAX', '13', 'STDERR_STEP_3_EACCES']) {
        assert.ok(sub4.output.includes(expected), `Deterministic report missing "${expected}"`);
        assert.ok(job.finalSummary.includes(expected), `Final summary missing "${expected}"`);
      }
      assert.equal(job.status, 'error');
      assert.ok(job.finishedAt);
      assert.equal(swarm.activeJobIds.has(job.id), false);

      // Case B: partial success — step 4 LLM synthesis IS invoked with <verified_tool_output> & temperature=0.1
      let synthesisUserPrompt = '';
      let synthesisTemp;
      swarm.callNodeAi = async ({ messages, prompt, temperature }) => {
        const userTxt = String(prompt || messages?.find((m) => m.role === 'user')?.content || '');
        if (userTxt.includes('<verified_tool_output>')) {
          synthesisUserPrompt = userTxt;
          synthesisTemp = temperature;
          return {
            ok: true,
            nodeId: 'node-host',
            nodeName: 'host-linux',
            engine: 'local-ai',
            model: 'qwen4:35b-a3b',
            reply: 'Đã tổng hợp trung thực sub-1 thành công và sub-2 lỗi.'
          };
        }
        return {
          ok: true,
          nodeId: 'node-host',
          nodeName: 'host-linux',
          engine: 'local-ai',
          model: 'qwen4:35b-a3b',
          reply: JSON.stringify({
            mode: 'delegate',
            planSummary: 'Partial shell checks then synthesize',
            subtasks: [
              { id: 'sub-1', type: 'shell_command', title: 'Step 1', role: 'tester', deps: [], targetNodeId: 'node-host', engine: 'shell', command: 'check_ok' },
              { id: 'sub-2', type: 'shell_command', title: 'Step 2', role: 'tester', deps: [], targetNodeId: 'node-host', engine: 'shell', command: 'check_two' },
              { id: 'sub-3', type: 'text_qa', title: 'Tổng hợp báo cáo', role: 'reviewer', deps: ['sub-1', 'sub-2'], targetNodeId: 'node-host', engine: 'local-ai', model: 'qwen4:35b-a3b', instruction: 'Tổng hợp trung thực sub-1 và sub-2' }
            ]
          })
        };
      };
      swarm.dispatchWorkerSubtask = async ({ command }) => {
        if (command === 'check_ok') {
          return {
            ok: true,
            exitCode: 0,
            stdout: 'STDOUT_STEP_1',
            stderr: '',
            output: 'STDOUT_STEP_1',
            commandOutputs: [{ command, exitCode: 0, stdout: 'STDOUT_STEP_1', stderr: '', output: 'STDOUT_STEP_1' }]
          };
        }
        return {
          ok: false,
          exitCode: 2,
          stdout: '',
          stderr: 'STDERR_STEP_2_SYNTAX',
          output: '',
          error: 'STDERR_STEP_2_SYNTAX',
          commandOutputs: [{ command, exitCode: 2, stdout: '', stderr: 'STDERR_STEP_2_SYNTAX', output: '' }]
        };
      };

      const { job: partialJob } = await swarm.submitChatRequest({ text: 'Run 2 checks and summarize', mode: 'swarm' });
      await waitForJobTerminal(swarm, partialJob);

      assert.equal(synthesisTemp, 0.1);
      for (const expected of ['<verified_tool_output>', 'STDOUT_STEP_1', 'status="FAILED"', 'exitCode="2"', 'STDERR_STEP_2_SYNTAX']) {
        assert.ok(synthesisUserPrompt.includes(expected), `Partial synthesis prompt missing "${expected}"`);
      }
      assert.equal(partialJob.subtasks.find((s) => s.id === 'sub-3').status, 'done');
      assert.equal(partialJob.status, 'warning');
      assert.equal(swarm.activeJobIds.has(partialJob.id), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('chat.js resolveSwarmJobDisplayStatus and getActiveConversationJob release busy state properly', () => {
    const src = fs.readFileSync(path.resolve('public/chat.js'), 'utf8');
    const matchStart = src.indexOf('const ACTIVE_JOB_STATUSES =');
    const matchEnd = src.indexOf('\nfunction renderPromptQueueBar()');
    assert.ok(matchStart >= 0 && matchEnd > matchStart);
    const snippet = src.slice(matchStart, matchEnd);
    const sandbox = {
      optimisticPendingTurn: null,
      activeConversationId: 'conv-1',
      chatState: { activeConversationId: 'conv-1', jobs: [] }
    };
    vm.runInNewContext(`${snippet}\nthis.resolve = resolveSwarmJobDisplayStatus; this.getActive = getActiveConversationJob;`, sandbox);

    assert.equal(sandbox.resolve({ status: 'warning', subtasks: [{ status: 'error' }, { status: 'done' }] }).label, 'Hoàn tất có lỗi');
    assert.equal(sandbox.resolve({ status: 'error', subtasks: [{ status: 'error' }] }).label, 'Thất bại');
    assert.equal(sandbox.resolve({ status: 'done', subtasks: [{ status: 'error' }, { status: 'done' }] }).label, 'Hoàn tất có lỗi');
    assert.equal(sandbox.resolve({ status: 'done', subtasks: [{ status: 'done' }] }).label, 'Hoàn thành');
    assert.equal(sandbox.resolve({ status: 'running', subtasks: [{ status: 'error' }, { status: 'done' }] }).label, 'Hoàn tất có lỗi');
    assert.equal(sandbox.resolve({ status: 'running', subtasks: [{ status: 'error' }, { status: 'running' }] }).label, 'Đang xử lý...');

    // Busy state must be released when parent is warning/error or all subtasks are terminal
    sandbox.chatState.jobs = [{ id: 'j1', conversationId: 'conv-1', status: 'warning', subtasks: [{ status: 'error' }, { status: 'done' }] }];
    assert.equal(sandbox.getActive(), null);
    sandbox.chatState.jobs = [{ id: 'j2', conversationId: 'conv-1', status: 'running', subtasks: [{ status: 'error' }, { status: 'done' }] }];
    assert.equal(sandbox.getActive(), null);
    sandbox.chatState.jobs = [{ id: 'j3', conversationId: 'conv-1', status: 'running', subtasks: [{ status: 'running' }] }];
    assert.equal(sandbox.getActive()?.id, 'j3');
  });
});
