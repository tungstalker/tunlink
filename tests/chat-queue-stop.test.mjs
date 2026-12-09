import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callOllamaChat } from '../src/executor.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('callOllamaChat streams deltas via onDelta and aborts immediately with JOB_CANCELLED on external signal', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { content: 'Xin chào ' }, done: false }) + '\n');
    const t1 = setTimeout(() => {
      if (!res.writableEnded) {
        res.write(JSON.stringify({ message: { content: 'anh!' }, done: true, done_reason: 'stop' }) + '\n');
        res.end();
      }
    }, 30);
    req.on('close', () => clearTimeout(t1));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  try {
    const deltas = [];
    const reply = await callOllamaChat(`http://127.0.0.1:${port}/api/chat`, null, 'qwen3:8b', [{ role: 'user', content: 'hi' }], {
      onDelta: (d) => deltas.push(d.content)
    });
    assert.equal(reply, 'Xin chào anh!');
    assert.ok(deltas.length >= 1);

    // Abort mid-flight with external AbortController
    const slowSrv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { content: 'Đang chạy...' }, done: false }) + '\n');
      // Never ends on its own until aborted
    });
    await new Promise((resolve) => slowSrv.listen(0, '127.0.0.1', resolve));
    const slowPort = slowSrv.address().port;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);
    try {
      await assert.rejects(
        () => callOllamaChat(`http://127.0.0.1:${slowPort}/api/chat`, null, 'qwen3:8b', [{ role: 'user', content: 'hi' }], {
          signal: ac.signal
        }),
        (err) => err && err.code === 'JOB_CANCELLED'
      );
    } finally {
      await new Promise((resolve) => slowSrv.close(resolve));
    }
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('SwarmOrchestrator tracks live progressSteps, streams direct deltas, and cancelJob aborts immediately', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-queue-stop-'));
  try {
    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'Ubuntu-Main', activeModel: 'qwen3:8b' }),
      getLinkedNodes: async () => [
        { nodeId: 'n1', nodeName: 'Ubuntu-Main', isSelf: true, online: true, ollama: { available: true, models: [{ name: 'qwen3:8b' }] }, agents: {} }
      ],
      resolveTarget: () => ({ isSelf: true }),
      peerAuthHeaders: () => ({})
    });

    // 1. Direct execution records progressSteps & updates assistant message
    orch.callNodeAi = async ({ onDelta }) => {
      onDelta?.({ content: 'Bước đầu...' });
      return { ok: true, nodeId: 'n1', nodeName: 'Ubuntu-Main', engine: 'local-ai', model: 'qwen3:8b', reply: 'Hoàn tất phân tích!' };
    };
    const conv = orch.createConversation({ title: 'Queue & Stop Test' });
    const submitted = await orch.submitChatRequest({
      text: 'Kiểm tra tiến độ từng bước',
      mode: 'direct',
      conversationId: conv.id,
      leadAi: { nodeId: 'n1', nodeName: 'Ubuntu-Main', engine: 'local-ai', model: 'qwen3:8b' }
    });
    await new Promise((r) => setTimeout(r, 60));
    const finishedMsg = orch.chatMessages.find((m) => m.jobId === submitted.job.id && m.role === 'assistant');
    assert.equal(finishedMsg.text, 'Hoàn tất phân tích!');
    assert.equal(finishedMsg.meta.status, 'done');
    assert.ok(Array.isArray(finishedMsg.meta.steps) && finishedMsg.meta.steps.length >= 2);
    assert.ok(finishedMsg.meta.steps.every((s) => s.status === 'done'));

    // 2. Cancellation aborts AbortController immediately and marks job/message cancelled
    let abortObserved = false;
    orch.callNodeAi = async ({ signal }) => new Promise((_, reject) => {
      signal?.addEventListener('abort', () => {
        abortObserved = true;
        const err = new Error('aborted');
        err.code = 'JOB_CANCELLED';
        reject(err);
      }, { once: true });
    });
    const sub2 = await orch.submitChatRequest({
      text: 'Tác vụ dài để test Ngừng',
      mode: 'direct',
      conversationId: conv.id,
      leadAi: { nodeId: 'n1', nodeName: 'Ubuntu-Main', engine: 'local-ai', model: 'qwen3:8b' }
    });
    await new Promise((r) => setTimeout(r, 25));
    const stoppedIds = orch.cancelActiveJobsInConversation(conv.id);
    assert.deepEqual(stoppedIds, [sub2.job.id]);
    assert.equal(abortObserved, true);
    const cancelledMsg = orch.chatMessages.find((m) => m.jobId === sub2.job.id && m.role === 'assistant');
    assert.equal(cancelledMsg.meta.status, 'cancelled');
    assert.match(cancelledMsg.text, /Đã dừng Local AI/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Frontend & server wire Stop button, Queue bar, optimistic prompt, and /api/chat/stop', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  const easyCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'easy-mode.css'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

  assert.match(chatHtml, /id="btn-stop-ai"/);
  assert.match(chatHtml, /id="chat-queue-bar"/);
  assert.match(chatHtml, /id="chat-queue-list"/);
  assert.match(chatHtml, /id="btn-queue-clear"/);

  // Easy mode must NOT hide stop or queue controls
  assert.equal(easyCss.includes('#btn-stop-ai'), false);
  assert.equal(easyCss.includes('#chat-queue-bar'), false);

  assert.match(chatCss, /\.stop-ai-btn/);
  assert.match(chatCss, /\.chat-queue-bar/);
  assert.match(chatCss, /\.queue-send-now-btn/);
  assert.match(chatCss, /\.msg-steps-box/);

  assert.match(chatJs, /function enqueuePrompt\(/);
  assert.match(chatJs, /async function stopActiveChatJob\(/);
  assert.match(chatJs, /window\.sendQueuedPromptNow\s*=/);
  assert.match(chatJs, /optimisticPendingTurn\s*=/);
  assert.match(chatJs, /\/api\/chat\/stop/);

  assert.match(serverMjs, /\/api\/chat\/stop/);
  assert.match(serverMjs, /cancelActiveJobsInConversation/);
});
