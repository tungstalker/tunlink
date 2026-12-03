import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DailyTaskManager,
  isWithinActiveWindow,
  buildDailyPrompt,
  parseTimeToMinutes
} from '../src/daily-tasks.mjs';

function makeTempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-dt-test-'));
  return path.join(dir, name);
}

test('parseTimeToMinutes and isWithinActiveWindow handle daytime, overnight, and 24/7 windows', () => {
  assert.equal(parseTimeToMinutes('08:30'), 510);
  assert.equal(parseTimeToMinutes('25:00'), null);

  // Daytime 08:00 - 22:00 on Monday (2026-12-07 is Monday)
  const mon10 = new Date(2026, 11, 7, 10, 0, 0);
  const mon23 = new Date(2026, 11, 7, 23, 0, 0);
  const dayTask = { startTime: '08:00', endTime: '22:00', daysOfWeek: [1, 2, 3, 4, 5] };
  assert.equal(isWithinActiveWindow(dayTask, mon10), true);
  assert.equal(isWithinActiveWindow(dayTask, mon23), false);

  // Sunday (2026-12-06) should be excluded on Mon-Fri task
  const sun10 = new Date(2026, 11, 6, 10, 0, 0);
  assert.equal(isWithinActiveWindow(dayTask, sun10), false);

  // Overnight 22:00 - 06:00 (Monday night into Tuesday morning)
  const nightTask = { startTime: '22:00', endTime: '06:00', daysOfWeek: [1] };
  const mon2230 = new Date(2026, 11, 7, 22, 30, 0);
  const tue0300 = new Date(2026, 11, 8, 3, 0, 0);
  const tue0700 = new Date(2026, 11, 8, 7, 0, 0);
  assert.equal(isWithinActiveWindow(nightTask, mon2230), true);
  assert.equal(isWithinActiveWindow(nightTask, tue0300), true);
  assert.equal(isWithinActiveWindow(nightTask, tue0700), false);

  // 24/7 when start == end
  const alwaysTask = { startTime: '00:00', endTime: '00:00', daysOfWeek: [0, 1, 2, 3, 4, 5, 6] };
  assert.equal(isWithinActiveWindow(alwaysTask, tue0700), true);
});

test('buildDailyPrompt interpolates custom user variables and context', () => {
  const prompt = buildDailyPrompt(
    {
      title: 'Tối ưu code khi rảnh',
      prompt: 'Rảnh trên {{idle_nodes}} lúc {{time}}. Xử lý: {{event_title}} ({{event_source}}).'
    },
    {
      nowTime: '14:15',
      triggerType: 'worker_request',
      triggerDetail: 'Worker cần review API',
      idleNodes: [{ nodeName: 'Tung-PC' }, { nodeName: 'Ubuntu-GPU' }],
      event: {
        kind: 'worker_request',
        source: 'Ubuntu-GPU',
        title: 'Review endpoint /api/chat',
        detail: 'Kiểm tra timeout'
      }
    }
  );
  assert.match(prompt, /Tung-PC, Ubuntu-GPU/);
  assert.match(prompt, /14:15/);
  assert.match(prompt, /Review endpoint \/api\/chat/);
  assert.match(prompt, /Ubuntu-GPU/);
});

test('DailyTaskManager triggers on machines_idle, respects window & cooldown, and tracks job finish', async () => {
  let fakeNow = new Date(2026, 11, 7, 10, 0, 0); // Mon 10:00
  const submitted = [];
  const fakeJobs = new Map();

  const fakeSwarm = {
    getJobs: () => Array.from(fakeJobs.values()),
    getJob: (id) => fakeJobs.get(id) || null,
    getBusMessages: () => [],
    submitChatRequest: async (req) => {
      const id = `job-${submitted.length + 1}`;
      const job = { id, status: 'running', startedAt: fakeNow.toISOString(), finishedAt: null };
      fakeJobs.set(id, job);
      submitted.push({ id, req });
      return { ok: true, job };
    }
  };
  const fakeMatrix = {
    getSnapshot: () => ({ activeCount: 0, nodes: [{ nodeId: 'pc-1', state: 'idle' }] })
  };

  const storagePath = makeTempFile('daily-tasks.json');
  const mgr = new DailyTaskManager({
    storagePath,
    getLinkedNodes: async () => [{ nodeId: 'pc-1', nodeName: 'Tung-PC', online: true, platform: 'win32' }],
    swarm: fakeSwarm,
    matrix: fakeMatrix,
    nowProvider: () => fakeNow
  });

  const task = mgr.saveTask({
    title: 'Việc khi máy rảnh',
    prompt: 'Kiểm tra và tối ưu workflow trên {{idle_nodes}}.',
    enabled: true,
    startTime: '09:00',
    endTime: '18:00',
    conditions: ['machines_idle'],
    idleMinutes: 5,
    cooldownMin: 60,
    maxRunsPerDay: 2
  });

  // Immediately after boot (0 min idle) -> must NOT fire
  let res = await mgr.tick();
  assert.equal(res.triggered.length, 0);

  // Advance 6 minutes (still inside 09:00-18:00) -> MUST fire!
  fakeNow = new Date(2026, 11, 7, 10, 6, 0);
  res = await mgr.tick();
  assert.equal(res.triggered.length, 1);
  assert.equal(res.triggered[0].taskId, task.id);
  assert.equal(res.triggered[0].triggerType, 'machines_idle');
  assert.equal(submitted.length, 1);
  assert.match(submitted[0].req.text, /Tung-PC/);

  // Complete the job
  const finishedJob = {
    id: 'job-1',
    status: 'done',
    finishedAt: new Date(2026, 11, 7, 10, 7, 0).toISOString(),
    finalSummary: 'Đã rà soát xong, không có lỗi.'
  };
  fakeJobs.set('job-1', finishedJob);
  mgr.onSwarmJobFinished(finishedJob);

  const pub = mgr.getPublicState();
  const updated = pub.tasks.find((t) => t.id === task.id);
  assert.equal(updated.lastStatus, 'done');
  assert.equal(updated.runsToday, 1);
  assert.match(updated.lastOutputPreview, /không có lỗi/);

  // Advance 10 minutes -> still on 60m cooldown -> must NOT fire
  fakeNow = new Date(2026, 11, 7, 10, 17, 0);
  res = await mgr.tick();
  assert.equal(res.triggered.length, 0);

  // Advance to 19:30 (outside 09:00-18:00 active window) -> must NOT fire
  fakeNow = new Date(2026, 11, 7, 19, 30, 0);
  res = await mgr.tick();
  assert.equal(res.triggered.length, 0);
});

test('DailyTaskManager reacts to worker_request and external_fix events', async () => {
  const fakeNow = new Date(2026, 11, 7, 14, 0, 0);
  const submitted = [];
  const busMessages = [];
  const openIssues = [];

  const fakeSwarm = {
    getJobs: () => [],
    getJob: () => null,
    getBusMessages: () => busMessages,
    submitChatRequest: async (req) => {
      const id = `job-${submitted.length + 1}`;
      submitted.push({ id, req });
      return { ok: true, job: { id, status: 'done', finalSummary: 'OK' } };
    }
  };
  const fakeMatrix = { getSnapshot: () => ({ activeCount: 0, nodes: [] }) };
  const fakeEvolve = { getPublicState: () => ({ issues: openIssues }) };

  const storagePath = makeTempFile('daily-events.json');
  const mgr = new DailyTaskManager({
    storagePath,
    getLinkedNodes: async () => [{ nodeId: 'pc-1', nodeName: 'Tung-PC', online: true }],
    swarm: fakeSwarm,
    matrix: fakeMatrix,
    selfEvolve: () => fakeEvolve,
    nowProvider: () => fakeNow
  });
  mgr.updateSettings({ maxConcurrentDailyRuns: 2 });

  const workerTask = mgr.saveTask({
    title: 'Xử lý yêu cầu worker',
    prompt: 'Hỗ trợ worker: {{event_title}}',
    enabled: true,
    startTime: '00:00',
    endTime: '00:00',
    conditions: ['worker_request'],
    cooldownMin: 1
  });
  const fixTask = mgr.saveTask({
    title: 'Sửa lỗi từ bên ngoài',
    prompt: 'Khắc phục ngay: {{event_title}} - {{event_detail}}',
    enabled: true,
    startTime: '00:00',
    endTime: '00:00',
    conditions: ['external_fix'],
    cooldownMin: 1
  });

  // Push a bus message from a worker + an open external issue from Telegram
  busMessages.push({
    id: 'bus-1',
    from: 'ubuntu-worker',
    to: 'all',
    channel: 'worker',
    content: 'Cần review lại module đồng bộ file',
    createdAt: fakeNow.toISOString()
  });
  openIssues.push({
    id: 'iss-99',
    status: 'open',
    source: 'telegram',
    title: 'Nút lưu bị chậm trên mobile',
    detail: 'Người dùng báo bấm Lưu mất 3 giây',
    count: 1,
    createdAt: fakeNow.toISOString(),
    lastSeenAt: fakeNow.toISOString()
  });

  const res = await mgr.tick();
  assert.equal(res.triggered.length, 2);
  const triggeredTypes = res.triggered.map((x) => x.triggerType).sort();
  assert.deepEqual(triggeredTypes, ['external_fix', 'worker_request']);
  assert.ok(submitted.some((s) => s.req.sender.includes(workerTask.title) && s.req.text.includes('ubuntu-worker')));
  assert.ok(submitted.some((s) => s.req.sender.includes(fixTask.title) && s.req.text.includes('Nút lưu bị chậm')));

  // Next tick should NOT re-fire on the same already-processed signals
  mgr.onSwarmJobFinished({ id: 'job-1', status: 'done', finalSummary: 'Done 1' });
  mgr.onSwarmJobFinished({ id: 'job-2', status: 'done', finalSummary: 'Done 2' });
  const res2 = await mgr.tick();
  assert.equal(res2.triggered.length, 0);
});

test('DailyTaskManager separates project-scoped tasks from multi-machine ticked tasks', async () => {
  const fakeNow = new Date(2026, 11, 7, 15, 0, 0);
  const submitted = [];
  const fakeJobs = new Map();

  const fakeSwarm = {
    getJobs: () => Array.from(fakeJobs.values()),
    getJob: (id) => fakeJobs.get(id) || null,
    getBusMessages: () => [],
    submitChatRequest: async (req) => {
      const id = `job-scope-${submitted.length + 1}`;
      const job = { id, status: 'running', startedAt: fakeNow.toISOString(), finishedAt: null };
      fakeJobs.set(id, job);
      submitted.push({ id, req });
      return { ok: true, job };
    }
  };
  const fakeMatrix = {
    getSnapshot: () => ({ activeCount: 0, nodes: [] })
  };

  const nodes = [
    {
      nodeId: 'pc-win',
      nodeName: 'Tung-PC',
      online: true,
      platform: 'win32',
      projects: [{ id: 'proj-usb', name: 'USB-App', path: 'E:\\USB-App' }]
    },
    {
      nodeId: 'pc-linux',
      nodeName: 'Ubuntu-24',
      online: true,
      platform: 'linux',
      projects: []
    }
  ];

  const storagePath = makeTempFile('daily-scope.json');
  const mgr = new DailyTaskManager({
    storagePath,
    getLinkedNodes: async () => nodes,
    swarm: fakeSwarm,
    matrix: fakeMatrix,
    nowProvider: () => fakeNow
  });

  // 1. Project-scoped Daily Task
  const projTask = mgr.saveTask({
    title: 'Rà soát riêng dự án USB-App',
    prompt: 'Kiểm tra dự án {{project_name}} tại {{project_path}}.',
    scope: 'project',
    hostNodeId: 'pc-win',
    projectId: 'proj-usb',
    projectName: 'USB-App',
    projectPath: 'E:\\USB-App',
    conditions: ['schedule_interval']
  });
  assert.equal(projTask.scope, 'project');

  const pRes = await mgr.runTaskNow(projTask.id);
  assert.equal(pRes.ok, true);
  assert.equal(pRes.dispatchedCount, 1);
  assert.equal(submitted[0].req.projectId, 'proj-usb');
  assert.equal(submitted[0].req.hostNodeId, 'pc-win');
  assert.match(submitted[0].req.text, /CHỈ DÀNH RIÊNG CHO DỰ ÁN "USB-App"/);
  assert.match(submitted[0].req.text, /E:\\USB-App/);

  // 2. Machine-scoped Daily Task (tick 2 machines after creating!)
  const machTask = mgr.saveTask({
    title: 'Cập nhật phần mềm trên máy',
    prompt: 'Cập nhật gói phần mềm trên máy {{target_node}}.',
    scope: 'machines',
    conditions: ['schedule_interval']
  });
  mgr.setTaskMachines(machTask.id, ['pc-win', 'pc-linux']);

  const mRes = await mgr.runTaskNow(machTask.id);
  assert.equal(mRes.ok, true);
  assert.equal(mRes.dispatchedCount, 2);
  assert.equal(submitted.length, 3);
  assert.equal(submitted[1].req.projectId, '');
  assert.equal(submitted[1].req.leadAi.nodeId, 'pc-win');
  assert.match(submitted[1].req.text, /Tung-PC/);
  assert.equal(submitted[2].req.projectId, '');
  assert.equal(submitted[2].req.leadAi.nodeId, 'pc-linux');
  assert.match(submitted[2].req.text, /Ubuntu-24/);

  // Task stays running until BOTH dispatched machine jobs finish
  mgr.onSwarmJobFinished({ id: 'job-scope-2', status: 'done', finalSummary: 'Win updated' });
  let stateNow = mgr.getPublicState().tasks.find((t) => t.id === machTask.id);
  assert.equal(stateNow.lastStatus, 'running');

  mgr.onSwarmJobFinished({ id: 'job-scope-3', status: 'done', finalSummary: 'Linux updated' });
  stateNow = mgr.getPublicState().tasks.find((t) => t.id === machTask.id);
  assert.equal(stateNow.lastStatus, 'done');

  // 3. Unticked machine task falls back to activeNodeId (currently selected machine)
  const fallbackTask = mgr.saveTask({
    title: 'Dọn file tạm máy đang chọn',
    prompt: 'Dọn file tạm cho {{target_node}}.',
    scope: 'machines',
    targetNodeIds: [],
    conditions: ['schedule_interval']
  });
  const fRes = await mgr.runTaskNow(fallbackTask.id, { activeNodeId: 'pc-linux' });
  assert.equal(fRes.ok, true);
  assert.equal(submitted[3].req.leadAi.nodeId, 'pc-linux');
  assert.match(submitted[3].req.text, /Ubuntu-24/);
});

test('explorer listDirectory surfaces roots and externalDrives array cleanly', async () => {
  const { listDirectory } = await import('../src/explorer.mjs');
  const listing = listDirectory(os.tmpdir(), { refreshDrives: true });
  assert.ok(Array.isArray(listing.roots));
  assert.ok(listing.roots.length > 0);
  assert.ok(Array.isArray(listing.externalDrives));
  assert.ok(typeof listing.currentPath === 'string' && listing.currentPath.length > 0);
});

test('SwarmOrchestrator isolates conversations per project and prevents cross-conversation history leakage', async () => {
  const { SwarmOrchestrator, makeWorkspaceKey } = await import('../src/swarm.mjs');
  assert.equal(makeWorkspaceKey('pc-1', 'proj-a'), 'pc-1:proj-a');
  assert.equal(makeWorkspaceKey('', ''), '');

  const sw = new SwarmOrchestrator({
    getConfig: () => ({ nodeId: 'pc-1', nodeName: 'TestPC', chatContextMessages: 16 }),
    getLinkedNodes: async () => [],
    resolveTarget: () => null,
    peerAuthHeaders: () => ({})
  });

  // Snapshot existing arrays so we leave real DATA_DIR untouched at the end
  const prevConvs = [...sw.conversations];
  const prevMsgs = [...sw.chatMessages];

  try {
    const convA = sw.createConversation({ hostNodeId: 'pc-1', projectId: 'proj-a', title: 'Chat Dự án A' });
    const convB = sw.createConversation({ hostNodeId: 'pc-1', projectId: 'proj-b', title: 'Chat Dự án B' });

    sw.appendChat({ conversationId: convA.id, role: 'user', sender: 'Bạn', text: 'Tin nhắn riêng dự án A' });
    sw.appendChat({ conversationId: convB.id, role: 'user', sender: 'Bạn', text: 'Tin nhắn riêng dự án B' });

    const histA = sw.getChatHistory(50, convA.id);
    const histB = sw.getChatHistory(50, convB.id);
    assert.equal(histA.length, 1);
    assert.equal(histA[0].text, 'Tin nhắn riêng dự án A');
    assert.equal(histB.length, 1);
    assert.equal(histB[0].text, 'Tin nhắn riêng dự án B');

    // Clearing convA must NOT clear convB
    sw.clearChatHistory(convA.id);
    assert.equal(sw.getChatHistory(50, convA.id).length, 0);
    assert.equal(sw.getChatHistory(50, convB.id).length, 1);

    // Rename & delete
    sw.renameConversation(convB.id, 'Dự án B - Đã đổi tên');
    assert.equal(sw.getConversations({ workspaceKey: 'pc-1:proj-b' })[0].title, 'Dự án B - Đã đổi tên');
    sw.deleteConversation(convA.id);
    sw.deleteConversation(convB.id);
    assert.equal(sw.getConversations({ workspaceKey: 'pc-1:proj-b' }).length, 0);
  } finally {
    // Restore original persisted state cleanly
    sw.conversations = prevConvs;
    sw.chatMessages = prevMsgs;
    sw.clearChatHistory('__nonexistent_sync_only__');
  }
});
