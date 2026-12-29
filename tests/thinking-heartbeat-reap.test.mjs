import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { callOllamaChat } from '../src/executor.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

test('callOllamaChat fires onDelta during thinking-only NDJSON streaming before content arrives', async () => {
  const srv = http.createServer(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { thinking: 'Step 1 analyzing prompt...' }, done: false }) + '\n');
    await new Promise((r) => setTimeout(r, 400));
    res.write(JSON.stringify({ message: { thinking: ' Step 2 planning output...' }, done: false }) + '\n');
    await new Promise((r) => setTimeout(r, 400));
    res.write(JSON.stringify({ message: { content: 'Final answer.' }, done: true, done_reason: 'stop' }) + '\n');
    res.end();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const events = [];
  try {
    const reply = await callOllamaChat(
      `http://127.0.0.1:${port}/api/chat`,
      null,
      'qwen4:35b-a3b',
      [{ role: 'user', content: 'analyze' }],
      {
        onDelta: (d) => events.push({ content: d.content, thinking: d.thinking })
      }
    );
    assert.equal(reply, 'Final answer.');
    const thinkingOnlyEvents = events.filter((e) => !e.content && e.thinking.length > 0);
    assert.ok(thinkingOnlyEvents.length >= 1, 'Expected at least 1 onDelta callback during thinking-only phase');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('Direct Chat thinking-only deltas refresh job.lastActivityAt and prevent false auto-reap', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-think-hb-'));
  try {
    const orch = new SwarmOrchestrator({
      dataDir: tmp,
      getConfig: () => ({
        nodeId: 'self',
        nodeName: 'tun-ubun-3080',
        activeModel: 'qwen4:35b-a3b',
        ollamaUrl: 'http://127.0.0.1:1'
      }),
      getLinkedNodes: async () => [
        {
          nodeId: 'self',
          nodeName: 'tun-ubun-3080',
          isSelf: true,
          online: true,
          platform: 'linux',
          deviceType: 'desktop',
          ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
          activeModel: 'qwen4:35b-a3b',
          gpu: { name: 'RTX 3080', vramGb: 10 },
          ram: { totalGb: 32 },
          agents: {},
          projects: []
        }
      ],
      resolveTarget: () => ({ isSelf: true, node: { nodeId: 'self', nodeName: 'tun-ubun-3080', online: true } }),
      peerAuthHeaders: () => ({})
    });

    let releaseReply;
    const gate = new Promise((resolve) => { releaseReply = resolve; });
    orch.callNodeAi = async ({ onDelta }) => {
      // Simulate a heavy model that started thinking long after lastActivityAt was old
      await new Promise((r) => setTimeout(r, 20));
      onDelta?.({ content: '', thinking: 'Deep reasoning chunk 1...' });
      await gate;
      return { ok: true, nodeId: 'self', nodeName: 'tun-ubun-3080', engine: 'local-ai', model: 'qwen4:35b-a3b', reply: 'Done!' };
    };

    const { job } = await orch.submitChatRequest({ text: 'Explain architecture', mode: 'direct' });
    // Backdate lastActivityAt before thinking delta runs
    job.lastActivityAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await new Promise((r) => setTimeout(r, 80));

    const reaped = orch.reapStaleJobs(20 * 60 * 1000, { inactivityMs: 5 * 60 * 1000 });
    assert.equal(reaped, 0, 'Actively thinking job must NOT be auto-reaped');
    assert.notEqual(job.status, 'error');
    const ageMs = Date.now() - new Date(job.lastActivityAt).getTime();
    assert.ok(ageMs < 5000, `Expected fresh lastActivityAt, got ageMs=${ageMs}`);

    releaseReply();
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && job.status !== 'done') {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(job.status, 'done');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('reapStaleJobs aborts in-memory AbortController and updates assistant chat message on idle stall', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-reap-abort-'));
  try {
    const sw = new SwarmOrchestrator({
      dataDir: tmp,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    const ac = new AbortController();
    const jobId = 'swarm-stalled-abort-1';
    const oldTs = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    sw.jobs = [{
      id: jobId,
      status: 'running',
      startedAt: oldTs,
      lastActivityAt: oldTs,
      progressSteps: [],
      workflow: { stages: [{ id: 'done', status: 'pending' }] }
    }];
    sw.chatMessages = [{
      id: 'msg-1',
      jobId,
      role: 'assistant',
      text: 'Đang suy luận...',
      meta: { status: 'running' }
    }];
    sw.activeJobIds.add(jobId);
    sw._jobAbortControllers.set(jobId, ac);

    const reaped = sw.reapStaleJobs(20 * 60 * 1000, { inactivityMs: 5 * 60 * 1000 });
    assert.equal(reaped, 1);
    assert.equal(ac.signal.aborted, true, 'Reaping must abort the stuck AbortController');
    assert.equal(sw._jobAbortControllers.has(jobId), false);
    assert.equal(sw.chatMessages[0].meta.status, 'error');
    assert.equal(sw.chatMessages[0].meta.resumable, true);
    assert.match(sw.chatMessages[0].text, /auto-reaped/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('cancelActiveJobsInConversation stops stale planning messages even when linked job already errored or is missing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stop-stale-'));
  try {
    const sw = new SwarmOrchestrator({
      dataDir: tmp,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    sw.jobs = [{
      id: 'job-already-errored',
      conversationId: 'conv-1',
      status: 'error',
      resumable: true,
      progressSteps: [{ id: 'plan', title: 'Planning', status: 'running' }],
      workflow: { stages: [{ id: 'execute', status: 'running' }, { id: 'done', status: 'pending' }] }
    }];
    sw.chatMessages = [
      {
        id: 'msg-stale-linked',
        conversationId: 'conv-1',
        jobId: 'job-already-errored',
        role: 'assistant',
        text: 'Đang đọc ngữ cảnh...',
        meta: { status: 'planning', steps: [{ id: 'plan', title: 'Planning', status: 'running' }] }
      },
      {
        id: 'msg-orphan',
        conversationId: 'conv-1',
        jobId: 'job-missing',
        role: 'assistant',
        text: 'Đang suy nghĩ...',
        meta: { status: 'running', steps: [{ id: 'gen', title: 'Generate', status: 'running' }] }
      }
    ];

    const stopped = sw.cancelActiveJobsInConversation('conv-1');
    assert.ok(stopped.includes('job-already-errored'));
    assert.ok(stopped.includes('job-missing'));
    assert.equal(sw.jobs[0].status, 'cancelled');
    assert.equal(sw.jobs[0].resumable, false);
    assert.equal(sw.jobs[0].progressSteps[0].status, 'cancelled');
    assert.equal(sw.chatMessages[0].meta.status, 'cancelled');
    assert.equal(sw.chatMessages[0].meta.steps[0].status, 'cancelled');
    assert.equal(sw.chatMessages[1].meta.status, 'cancelled');
    assert.equal(sw.chatMessages[1].meta.steps[0].status, 'cancelled');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('_reconcileInterruptedJobs syncs stale assistant chatMessages and progressSteps after restart', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-reconcile-chat-'));
  try {
    const sw = new SwarmOrchestrator({
      dataDir: tmp,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    sw.jobs = [{
      id: 'job-rst-chat',
      conversationId: 'conv-1',
      status: 'running',
      progressSteps: [{ id: 'plan', title: 'Plan', status: 'running' }],
      workflow: { stages: [{ id: 'done', status: 'pending' }] }
    }];
    sw.chatMessages = [
      {
        id: 'msg-rst',
        conversationId: 'conv-1',
        jobId: 'job-rst-chat',
        role: 'assistant',
        text: 'Đang xử lý...',
        meta: { status: 'running', steps: [{ id: 'plan', title: 'Plan', status: 'running' }] }
      },
      {
        id: 'msg-ghost',
        conversationId: 'conv-1',
        jobId: 'job-gone',
        role: 'assistant',
        text: 'Đang lập kế hoạch...',
        meta: { status: 'planning', steps: [{ id: 'plan', title: 'Plan', status: 'running' }] }
      }
    ];
    sw._reconcileInterruptedJobs();
    assert.equal(sw.jobs[0].status, 'error');
    assert.equal(sw.jobs[0].progressSteps[0].status, 'error');
    assert.equal(sw.chatMessages[0].meta.status, 'error');
    assert.equal(sw.chatMessages[0].meta.steps[0].status, 'error');
    assert.equal(sw.chatMessages[1].meta.status, 'cancelled');
    assert.equal(sw.chatMessages[1].meta.steps[0].status, 'cancelled');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('public/chat.js gives terminal job.status precedence and passes jobId to stopActiveChatJob', () => {
  const src = fs.readFileSync(new URL('../public/chat.js', import.meta.url), 'utf8');
  assert.match(src, /const TERMINAL_JOB_STATUSES = new Set\(\['done', 'error', 'cancelled', 'warning'\]\)/);
  assert.match(src, /TERMINAL_JOB_STATUSES\.has\(jobStatus\) \? jobStatus : \(metaStatus \|\| jobStatus \|\| ''\)/);
  assert.match(src, /stopActiveChatJob\(\{ jobId:/);
  assert.match(src, /async function stopActiveChatJob\(\{ silent = false, jobId = '' \} = \{\}\)/);
});
