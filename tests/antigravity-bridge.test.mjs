import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AntigravityBridgeManager, buildAgentApiArgs } from '../src/antigravity-bridge.mjs';
import { handleTunLinkMcpRpc } from '../src/studio-products.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('AntigravityBridgeManager registers session safely without leaking csrfToken and notifies via agentapi & HTTP', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-bridge-'));
  try {
    const execCalls = [];
    const fetchCalls = [];
    const fakeExe = path.join(tmpDir, 'agentapi');
    fs.writeFileSync(fakeExe, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      execFileFn: async (exe, args, opts) => {
        execCalls.push({ exe, args, envHasToken: Boolean(opts?.env?.ANTIGRAVITY_CSRF_TOKEN) });
        return { stdout: 'sent', stderr: '' };
      },
      fetchFn: async (url, opts) => {
        fetchCalls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
        return { ok: true, json: async () => ({ conversation: { id: 'conv-new-123' } }) };
      }
    });

    const st = mgr.registerSession({
      conversationId: 'conv-active-1',
      projectId: 'proj-1',
      lsAddress: '127.0.0.1:45678',
      csrfToken: 'super-secret-csrf-token',
      agentapiExe: fakeExe
    });
    assert.equal(st.connected, true);
    assert.equal(st.hasCsrfToken, true);
    assert.equal('csrfToken' in st, false);
    assert.doesNotMatch(JSON.stringify(st), /super-secret-csrf-token/);

    // Strategy 1: agentapi send-message
    const r1 = await mgr.notifyAntigravity({ title: 'Draft ready', message: 'Module drafted successfully' });
    assert.equal(r1.ok, true);
    assert.equal(r1.callback.method, 'agentapi:send-message');
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].args[0], 'send-message');
    assert.equal(execCalls[0].envHasToken, true);

    // Strategy 2: HTTP ConversationService/CreateConversation
    const r2 = await mgr.notifyAntigravity({ title: 'New handoff', message: 'Please review', mode: 'new-conversation' });
    assert.equal(r2.ok, true);
    assert.equal(r2.callback.method, 'http:CreateConversation');
    assert.equal(r2.callback.conversationId, 'conv-new-123');
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].headers['Connect-Protocol-Version'], '1');
    assert.equal(fetchCalls[0].headers['x-antigravity-csrf-token'], 'super-secret-csrf-token');

    // Async dispatch runs task in background and notifies Antigravity automatically
    const disp = mgr.dispatchAsyncTask({
      taskTitle: 'Generate helper tests',
      prompt: 'Write unit tests',
      targetNodeId: 'node-1',
      model: 'qwen2.5:3b',
      nextActionHint: 'Run node --test',
      runTaskFn: async () => ({ ok: true, nodeId: 'node-1', nodeName: 'LocalGPU', model: 'qwen2.5:3b', reply: 'Tests done!' })
    });
    assert.equal(disp.ok, true);
    assert.equal(disp.status, 'queued');
    await new Promise((r) => setTimeout(r, 60));

    const taskDone = mgr.getTask(disp.taskId);
    assert.equal(taskDone.status, 'done');
    assert.equal(taskDone.callbackResult.ok, true);
    assert.equal(execCalls.length, 2);
    assert.match(execCalls[1].args[3], /Tests done!/);
    assert.match(execCalls[1].args[3], /Run node --test/);

    // Async error also reports back to Antigravity
    const dispErr = mgr.dispatchAsyncTask({
      taskTitle: 'Failing task',
      prompt: 'Break',
      runTaskFn: async () => { throw new Error('VRAM OOM'); }
    });
    await new Promise((r) => setTimeout(r, 60));
    const taskErr = mgr.getTask(dispErr.taskId);
    assert.equal(taskErr.status, 'error');
    assert.equal(taskErr.callbackResult.ok, true);
    assert.match(execCalls[2].args[3], /VRAM OOM/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP tool tunlink_notify_antigravity and server routes are wired', async () => {
  let received = null;
  const res = await handleTunLinkMcpRpc({
    body: {
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: { name: 'tunlink_notify_antigravity', arguments: { title: 'Done', message: 'Ready for review' } }
    },
    ctx: {
      notifyAntigravity: async (opts) => {
        received = opts;
        return { ok: true, callback: { id: 'cb-1' } };
      }
    }
  });
  assert.equal(res.result.structuredContent.ok, true);
  assert.equal(received.title, 'Done');
  assert.equal(received.message, 'Ready for review');

  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverJs, /\/api\/antigravity\/status/);
  assert.match(serverJs, /\/api\/antigravity\/register/);
  assert.match(serverJs, /\/api\/antigravity\/notify/);
  assert.match(serverJs, /\/api\/antigravity\/dispatch/);
  assert.match(serverJs, /\/api\/antigravity\/dispatch-swarm/);
  assert.match(serverJs, /\/api\/antigravity\/tasks/);
  assert.match(serverJs, /job\?\.callback\?\.notifyAntigravity/);
});

test('buildAgentApiArgs prepends agentapi subcommand for language_server binary only and formats fan-out results', async () => {
  assert.deepEqual(
    buildAgentApiArgs('/snap/antigravity/102/opt/antigravity/resources/bin/language_server', ['send-message', 'c1', 'hi']),
    ['agentapi', 'send-message', 'c1', 'hi']
  );
  assert.deepEqual(
    buildAgentApiArgs('/home/tun/.gemini/antigravity/bin/agentapi', ['send-message', 'c1', 'hi']),
    ['send-message', 'c1', 'hi']
  );
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-fanout-'));
  try {
    const sent = [];
    const fakeExe = path.join(tmpDir, 'language_server');
    fs.writeFileSync(fakeExe, '#!/bin/sh\n', { mode: 0o755 });
    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      execFileFn: async (_exe, args) => { sent.push(args); return { stdout: 'ok', stderr: '' }; }
    });
    mgr.registerSession({ conversationId: 'conv-fanout', agentapiExe: fakeExe });
    mgr.dispatchAsyncTask({
      taskTitle: 'Swarm Audit',
      nextActionHint: 'Implement Wave 5',
      runTaskFn: async () => ({
        ok: true,
        subtaskCount: 2,
        succeededCount: 2,
        total_duration_ms: 4200,
        total_tokens: 300,
        results: [
          { subtask_id: 's1', title: 'Chat audit', node_name: 'ubu24', model: 'qwen2.5-coder:3b', ok: true, duration_ms: 1900, reply: 'No blockers' },
          { subtask_id: 's2', title: 'Updater audit', node_name: 'pc3080', model: 'qwen2.5-coder:7b', ok: true, duration_ms: 4200, reply: 'Add retry' }
        ]
      })
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 'agentapi');
    assert.match(sent[0][4], /Chat audit/);
    assert.match(sent[0][4], /Add retry/);
    assert.match(sent[0][4], /Implement Wave 5/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
