import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AntigravityBridgeManager, buildAgentApiArgs } from '../src/antigravity-bridge.mjs';
import { AutoUpdater } from '../src/updater.mjs';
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

test('hasActiveTasks stays true until callback completes and invokes onTaskSettled afterward', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-active-'));
  try {
    const events = [];
    const fakeExe = path.join(tmpDir, 'agentapi');
    fs.writeFileSync(fakeExe, '#!/bin/sh\n', { mode: 0o755 });
    let releaseTask;
    let releaseCallback;
    const taskGate = new Promise((r) => { releaseTask = r; });
    const cbGate = new Promise((r) => { releaseCallback = r; });

    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      execFileFn: async () => {
        events.push('cb-start');
        await cbGate;
        events.push('cb-end');
        return { stdout: 'ok', stderr: '' };
      }
    });
    mgr.setOnTaskSettled((t) => {
      events.push(`settled:${t.id}:active=${mgr.hasActiveTasks()}`);
    });
    mgr.registerSession({ conversationId: 'conv-act', agentapiExe: fakeExe });

    const disp = mgr.dispatchAsyncTask({
      taskTitle: 'Slow callback test',
      runTaskFn: async () => {
        await taskGate;
        return { ok: true, reply: 'done' };
      }
    });
    assert.equal(mgr.hasActiveTasks(), true);
    assert.equal(mgr.getActiveTaskCount(), 1);
    assert.equal(mgr.getStatus().activeTaskCount, 1);

    releaseTask();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(mgr.hasActiveTasks(), true, 'Must stay active while callback is in flight');
    assert.deepEqual(events, ['cb-start']);

    releaseCallback();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(mgr.hasActiveTasks(), false);
    assert.equal(mgr.getStatus().activeTaskCount, 0);
    assert.equal(mgr.getStatus().runningPersistedCount, 0);
    assert.equal(mgr.getStatus().lastCallbackOk, true);
    assert.deepEqual(events, ['cb-start', 'cb-end', `settled:${disp.taskId}:active=false`]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('notifyAntigravity retries agentapi send-message once before falling back', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-retry-'));
  try {
    const fakeExe = path.join(tmpDir, 'agentapi');
    fs.writeFileSync(fakeExe, '#!/bin/sh\n', { mode: 0o755 });
    let execCount = 0;
    let fetchCount = 0;
    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      retryDelayMs: 10,
      execFileFn: async () => {
        execCount += 1;
        if (execCount === 1) throw new Error('transient ECONNRESET');
        return { stdout: 'recovered', stderr: '' };
      },
      fetchFn: async () => {
        fetchCount += 1;
        return { ok: true, json: async () => ({ conversation: { id: 'fallback' } }) };
      }
    });
    mgr.registerSession({
      conversationId: 'conv-retry',
      lsAddress: '127.0.0.1:40000',
      csrfToken: 'tok',
      agentapiExe: fakeExe
    });
    const out = await mgr.notifyAntigravity({ title: 'Retry check', message: 'hello' });
    assert.equal(out.ok, true);
    assert.equal(out.callback.method, 'agentapi:send-message');
    assert.equal(out.callback.attempts, 2);
    assert.equal(execCount, 2);
    assert.equal(fetchCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('recoverInterruptedTasks resumes tasks with resumeSpec once and notifies legacy/exhausted orphans', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-recover-'));
  try {
    const fakeExe = path.join(tmpDir, 'agentapi');
    fs.writeFileSync(fakeExe, '#!/bin/sh\n', { mode: 0o755 });
    const now = new Date().toISOString();
    const persisted = {
      session: {
        conversationId: 'conv-rec',
        projectId: 'p1',
        lsAddress: '127.0.0.1:38297',
        csrfToken: 'secret',
        agentapiExe: fakeExe,
        defaultModel: 'flash',
        autoNotify: true,
        updatedAt: now
      },
      callbacks: [],
      tasks: [
        {
          id: 't-swarm-resume',
          title: 'Resumable Swarm',
          conversationId: 'conv-rec',
          status: 'running',
          resumeSpec: { kind: 'swarm', instruction: 'audit', subtasks: [{ id: 's1', prompt: 'hi' }] },
          resumeAttempts: 0,
          createdAt: now,
          finishedAt: null
        },
        {
          id: 't-legacy-orphan',
          title: 'Legacy Wave 6',
          conversationId: 'conv-rec',
          status: 'running',
          nextActionHint: 'Re-run Wave 6',
          createdAt: now,
          finishedAt: null
        },
        {
          id: 't-exhausted',
          title: 'Already Retried',
          conversationId: 'conv-rec',
          status: 'running',
          resumeSpec: { kind: 'swarm', instruction: 'loop' },
          resumeAttempts: 1,
          createdAt: now,
          finishedAt: null
        }
      ]
    };
    fs.writeFileSync(path.join(tmpDir, 'antigravity-bridge.json'), JSON.stringify(persisted, null, 2));

    const notified = [];
    let swarmCalls = 0;
    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      execFileFn: async (_exe, args) => {
        notified.push(args.join(' '));
        return { stdout: 'ok', stderr: '' };
      }
    });
    const rec = await mgr.recoverInterruptedTasks({
      runSwarmFn: async (spec) => {
        swarmCalls += 1;
        return {
          ok: true,
          subtaskCount: 1,
          succeededCount: 1,
          results: [{ subtask_id: 's1', title: 's1', node_name: 'pc', model: 'qwen', ok: true, duration_ms: 10, reply: `resumed:${spec.instruction}` }]
        };
      }
    });
    assert.equal(rec.ok, true);
    assert.equal(rec.checked, 3);
    assert.equal(rec.resumed, 1);
    assert.equal(rec.notifiedInterrupted, 2);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(swarmCalls, 1);
    assert.equal(mgr.getTask('t-swarm-resume').status, 'done');
    assert.equal(mgr.getTask('t-swarm-resume').resumeAttempts, 1);
    assert.equal(mgr.getTask('t-swarm-resume').callbackResult.ok, true);
    assert.equal(mgr.getTask('t-legacy-orphan').status, 'interrupted');
    assert.equal(mgr.getTask('t-legacy-orphan').callbackResult.ok, true);
    assert.equal(mgr.getTask('t-exhausted').status, 'interrupted');
    assert.equal(mgr.getTask('t-exhausted').callbackResult.ok, true);
    assert.equal(notified.length, 3);
    assert.ok(notified.some((n) => n.includes('resumed:audit')));
    assert.ok(notified.some((n) => n.includes('Legacy Wave 6')));
    assert.ok(notified.some((n) => n.includes('Already Retried')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.mjs wires busy guard, settled hook, recovery route, and AutoUpdater defers stale restarts', async () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverJs, /function isServerBusyForUpdate\(\)/);
  assert.match(serverJs, /antigravityBridge\.hasActiveTasks\(\)/);
  assert.match(serverJs, /isBusy:\s*\(\)\s*=>\s*isServerBusyForUpdate\(\)/);
  assert.match(serverJs, /antigravityBridge\.setOnTaskSettled\(/);
  assert.match(serverJs, /recoverInterruptedTasks\(/);
  assert.match(serverJs, /\/api\/antigravity\/recover/);

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-stale-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-data-'));
  try {
    fs.writeFileSync(path.join(tmpRepo, 'package.json'), JSON.stringify({ version: '5.25.81' }));
    let busy = true;
    const upd = new AutoUpdater({
      getConfig: () => ({ autoUpdate: true }),
      isBusy: () => busy,
      repoDir: tmpRepo,
      dataDir: tmpData,
      getAppVersion: () => '5.25.80',
      onBeforeRestart: async () => {}
    });
    let restarted = 0;
    upd.checkForUpdates = async () => ({ available: false, detached: false, isGitRepo: true, gitFound: true, status: 'up-to-date' });
    upd._scheduleRestart = () => { restarted += 1; };
    upd._syncDesktopAppAfterUpdate = async () => {};
    upd._restoreExecPermissions = () => {};

    const first = await upd.checkAndMaybeUpdate({ trigger: 'test', allowWhenAutoUpdateDisabled: true });
    assert.equal(first.deferred, true);
    assert.equal(upd._pendingStaleRestart, true);
    assert.equal(restarted, 0);

    busy = false;
    upd.onTaskFinished();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(upd._pendingStaleRestart, false);
    assert.equal(restarted, 1);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('taskTimeoutMs marks hanging task as timeout, notifies once, and ignores late resolve', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-timeout-'));
  try {
    const fakeExe = path.join(tmpDir, 'agentapi');
    fs.writeFileSync(fakeExe, '#!/bin/sh\n', { mode: 0o755 });
    const callbacks = [];
    const settled = [];
    let lateResolve;
    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      taskTimeoutMs: 40,
      execFileFn: async (_exe, args) => {
        callbacks.push(args.join(' '));
        return { stdout: 'ok', stderr: '' };
      }
    });
    mgr.setOnTaskSettled((t) => settled.push(t.id));
    mgr.registerSession({ conversationId: 'conv-to', agentapiExe: fakeExe });

    const disp = mgr.dispatchAsyncTask({
      taskTitle: 'Hanging Task',
      runTaskFn: () => new Promise((r) => { lateResolve = r; })
    });
    assert.equal(mgr.hasActiveTasks(), true);
    await new Promise((r) => setTimeout(r, 90));

    const t = mgr.getTask(disp.taskId);
    assert.equal(t.status, 'timeout');
    assert.equal(t.callbackResult.ok, true);
    assert.equal(mgr.hasActiveTasks(), false);
    assert.deepEqual(settled, [disp.taskId]);
    assert.equal(callbacks.length, 1);
    assert.match(callbacks[0], /Timeout:/);

    lateResolve({ ok: true, reply: 'too late' });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(mgr.getTask(disp.taskId).status, 'timeout');
    assert.equal(callbacks.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('checkStalledTasks marks stale running tasks, notifies, and watchdog toggles cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-stall-'));
  try {
    const fakeExe = path.join(tmpDir, 'agentapi');
    fs.writeFileSync(fakeExe, '#!/bin/sh\n', { mode: 0o755 });
    const sent = [];
    const settled = [];
    const oldTs = new Date(Date.now() - 12 * 60_000).toISOString();
    fs.writeFileSync(path.join(tmpDir, 'antigravity-bridge.json'), JSON.stringify({
      session: { conversationId: 'conv-st', agentapiExe: fakeExe, defaultModel: 'flash', autoNotify: true },
      callbacks: [],
      tasks: [{ id: 't-stale', title: 'Stale Job', conversationId: 'conv-st', status: 'running', createdAt: oldTs, finishedAt: null }]
    }, null, 2));

    const mgr = new AntigravityBridgeManager({
      dataDir: tmpDir,
      execFileFn: async (_exe, args) => { sent.push(args.join(' ')); return { stdout: 'ok', stderr: '' }; }
    });
    mgr.setOnTaskSettled((t) => settled.push(t.id));
    mgr.startWatchdog({ intervalMs: 60_000, staleAfterMs: 8 * 60_000 });
    assert.equal(mgr.getStatus().watchdogActive, true);
    mgr.stopWatchdog();
    assert.equal(mgr.getStatus().watchdogActive, false);

    const out = await mgr.checkStalledTasks({ staleAfterMs: 8 * 60_000 });
    assert.equal(out.stalledCount, 1);
    assert.equal(mgr.getTask('t-stale').status, 'stalled');
    assert.equal(mgr.getTask('t-stale').callbackResult.ok, true);
    assert.deepEqual(settled, ['t-stale']);
    assert.match(sent[0], /Stalled:/);

    const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
    assert.match(serverJs, /antigravityBridge\.startWatchdog\(/);
    assert.match(serverJs, /antigravityBridge\.stopWatchdog\(/);
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    assert.match(appJs, /\/api\/antigravity\/status/);
    assert.match(appJs, /window\.recoverAntigravityBridge\s*=/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('recoverInterruptedTasks isolates notifyAntigravity throws and recovers remaining orphans', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-agy-rec-iso-'));
  try {
    const nowIso = new Date().toISOString();
    fs.writeFileSync(path.join(tmpDir, 'antigravity-bridge.json'), JSON.stringify({
      session: { conversationId: 'conv-iso', defaultModel: 'flash', autoNotify: true },
      callbacks: [],
      tasks: [
        { id: 't-orph-1', title: 'Orphan 1', conversationId: 'conv-iso', status: 'running', createdAt: nowIso },
        { id: 't-orph-2', title: 'Orphan 2', conversationId: 'conv-iso', status: 'running', createdAt: nowIso }
      ]
    }, null, 2));
    const mgr = new AntigravityBridgeManager({ dataDir: tmpDir });
    let callNum = 0;
    mgr.notifyAntigravity = async () => {
      callNum += 1;
      if (callNum === 1) throw new Error('boom on first orphan');
      return { ok: true, method: 'mock' };
    };
    const out = await mgr.recoverInterruptedTasks();
    assert.equal(out.checked, 2);
    assert.equal(out.notifiedInterrupted, 2);
    assert.equal(mgr.getTask('t-orph-1').status, 'interrupted');
    assert.equal(mgr.getTask('t-orph-1').callbackResult.ok, false);
    assert.match(mgr.getTask('t-orph-1').callbackResult.error, /boom on first orphan/);
    assert.equal(mgr.getTask('t-orph-2').status, 'interrupted');
    assert.equal(mgr.getTask('t-orph-2').callbackResult.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
