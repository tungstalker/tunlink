import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const chatHtml = fs.readFileSync('public/chat.html', 'utf8');
const chatJs = fs.readFileSync('public/chat.js', 'utf8');
const chatCss = fs.readFileSync('public/chat.css', 'utf8');
const easyCss = fs.readFileSync('public/easy-mode.css', 'utf8');
const appJs = fs.readFileSync('public/app.js', 'utf8');

function extractFunction(source, signature, endMarker) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `Function signature not found: ${signature}`);
  const end = source.indexOf(endMarker, start + signature.length);
  assert.ok(end > start, `End marker not found after ${signature}: ${endMarker}`);
  return source.slice(start, end);
}

test('chat.html includes mini strip, expand button, and menu badge for collapsed matrix', () => {
  assert.match(chatHtml, /id="chat-matrix-mini-strip"/);
  assert.match(chatHtml, /id="btn-expand-matrix"/);
  assert.match(chatHtml, /id="matrix-menu-badge"/);
  assert.match(chatHtml, /id="chat-matrix-drawer"/);
  assert.match(chatHtml, /id="btn-close-matrix"/);
  assert.match(easyCss, /html\[data-ui-mode="easy"\] #chat-matrix-mini-strip/);
  assert.match(chatCss, /\.chat-matrix-mini-strip/);
  assert.match(chatCss, /\.cm-task-row/);
  assert.match(chatCss, /\.cm-ready-chip/);
});

test('renderChatMatrix never auto-opens collapsed drawer on polling updates', () => {
  const fnSrc = extractFunction(chatJs, 'function renderChatMatrix(mat) {', '\nconst lastRosterActiveModelMap');
  assert.doesNotMatch(fnSrc, /drawer\.classList\.remove\(\s*['"]hidden['"]\s*\)/);
  assert.doesNotMatch(fnSrc, /setChatMatrixDrawerOpen\(\s*true/);
  assert.match(fnSrc, /buildActiveMatrixView\(mat\)/);
  assert.match(fnSrc, /updateChatMatrixMiniStrip\(view\)/);
});

test('chat.js persists matrix drawer preference and wires open/close/mini-strip controls', () => {
  assert.match(chatJs, /const MATRIX_DRAWER_PREF_KEY = 'tunlink_chat_matrix_drawer_pref_v1'/);
  assert.match(chatJs, /localStorage\.setItem\(MATRIX_DRAWER_PREF_KEY,\s*chatMatrixDrawerPref\)/);
  assert.match(chatJs, /document\.getElementById\('btn-close-matrix'\)\?\.addEventListener\('click'[\s\S]*?setChatMatrixDrawerOpen\(false\)/);
  assert.match(chatJs, /document\.getElementById\('btn-toggle-matrix'\)\?\.addEventListener\('click'[\s\S]*?setChatMatrixDrawerOpen\(/);
  assert.match(chatJs, /document\.getElementById\('btn-expand-matrix'\)\?\.addEventListener\('click'[\s\S]*?setChatMatrixDrawerOpen\(true\)/);
  assert.match(chatJs, /document\.getElementById\('chat-matrix-mini-strip'\)\?\.addEventListener\('click'[\s\S]*?setChatMatrixDrawerOpen\(true\)/);
  assert.match(chatJs, /chatMatrixRecentFlowsOpen = det\.open/);
});

test('buildActiveMatrixView drops offline nodes and idle virtual nodes, surfacing running tasks first', () => {
  const helpersSrc = extractFunction(chatJs, 'function shortMatrixModel(model) {', '\nfunction updateChatMatrixMiniStrip(view)');
  const sandbox = {};
  vm.runInNewContext(`${helpersSrc}\nthis.buildActiveMatrixView = buildActiveMatrixView;`, sandbox);

  const now = Date.now();
  const view = sandbox.buildActiveMatrixView({
    nodes: [
      {
        nodeId: 'n-off',
        nodeName: 'old-laptop',
        online: false,
        state: 'offline',
        deviceType: 'desktop',
        activeModel: 'qwen2.5:3b'
      },
      {
        nodeId: 'n-run',
        nodeName: 'tun-ubun-3080',
        online: true,
        state: 'running',
        busy: true,
        deviceType: 'desktop',
        icon: '🖥️',
        activeModel: 'hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS',
        activeEngine: 'local-ai',
        actionLabel: 'Local AI'
      },
      {
        nodeId: 'n-ready',
        nodeName: 'mini-pc',
        online: true,
        state: 'idle',
        busy: false,
        deviceType: 'desktop',
        icon: '🖥️',
        activeModel: 'qwen2.5:3b',
        activeEngine: 'local-ai',
        vramGb: 8
      },
      {
        nodeId: '__external_api__',
        nodeName: 'External API Cloud',
        online: true,
        state: 'idle',
        busy: false,
        deviceType: 'cloud',
        activeModel: 'FreeLLMAPI'
      },
      {
        nodeId: '__external_client__',
        nodeName: 'World API',
        online: true,
        state: 'idle',
        busy: false,
        deviceType: 'world',
        activeModel: '5 keys'
      }
    ],
    flows: [
      {
        fromNodeId: 'n-ready',
        fromNodeName: 'mini-pc',
        toNodeId: 'n-run',
        toNodeName: 'tun-ubun-3080',
        actionLabel: 'Review PR',
        detail: 'chat.js diff',
        model: 'hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS',
        engine: 'local-ai',
        status: 'running',
        liveDurationMs: 12400
      },
      {
        fromNodeId: 'n-ready',
        fromNodeName: 'mini-pc',
        toNodeId: 'n-run',
        toNodeName: 'tun-ubun-3080',
        actionLabel: 'Summarize logs',
        status: 'done',
        durationMs: 3200
      }
    ],
    activeJobs: [
      {
        id: 'job-1',
        status: 'running',
        prompt: 'Optimize live matrix UI',
        leadNodeId: 'n-run',
        leadModel: 'qwen4:35b-a3b',
        createdAt: new Date(now - 15000).toISOString(),
        subtasks: [
          {
            id: 'st-1',
            title: 'Fix drawer collapse bug',
            status: 'running',
            nodeId: 'n-run',
            engine: 'local-ai',
            model: 'hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS'
          }
        ]
      }
    ]
  });

  // Offline node must never appear anywhere
  const allIds = [...view.running, ...view.errored, ...view.ready].map((n) => n.nodeId);
  assert.ok(!allIds.includes('n-off'), 'offline node must be excluded');
  // Idle virtual nodes must be excluded
  assert.ok(!allIds.includes('__external_api__'), 'idle cloud virtual node must be excluded');
  assert.ok(!allIds.includes('__external_client__'), 'idle world virtual node must be excluded');
  // Running node surfaces exact subtask title, shortened model, and elapsed duration
  const runNode = view.running.find((n) => n.nodeId === 'n-run');
  assert.ok(runNode, 'running node should be in running bucket');
  assert.equal(runNode.taskTitle, 'Fix drawer collapse bug');
  assert.equal(runNode.modelShort, 'Qwen4-35B-A3B-GGUF:IQ4_XS');
  assert.equal(runNode.durationMs, 12400);
  // Recent finished flows stay separate from running flows
  assert.equal(view.recentFinishedFlows.length, 1);
  assert.equal(view.recentFinishedFlows[0].actionLabel, 'Summarize logs');
});

test('dashboard buildDashboardMatrixView drops offline and idle virtual nodes', () => {
  const dashSrc = extractFunction(appJs, 'function shortDashMatrixModel(model) {', '\nfunction renderAiMatrix(mat) {');
  const sandbox = {};
  vm.runInNewContext(`${dashSrc}\nthis.buildDashboardMatrixView = buildDashboardMatrixView;`, sandbox);

  const view = sandbox.buildDashboardMatrixView({
    nodes: [
      { nodeId: 'off-1', nodeName: 'offline-pc', online: false, state: 'offline', deviceType: 'desktop' },
      { nodeId: 'cloud-idle', nodeName: 'External API Cloud', online: true, state: 'idle', deviceType: 'cloud' },
      { nodeId: 'run-1', nodeName: 'gpu-box', online: true, state: 'running', busy: true, deviceType: 'desktop', actionLabel: 'Generate code', activeModel: 'qwen4:35b-a3b' },
      { nodeId: 'idle-1', nodeName: 'worker-2', online: true, state: 'idle', deviceType: 'desktop', activeModel: 'qwen2.5:3b' }
    ],
    flows: [],
    activeJobs: []
  });

  assert.deepEqual(Array.from(view.running.map((n) => n.nodeId)), ['run-1']);
  assert.deepEqual(Array.from(view.ready.map((n) => n.nodeId)), ['idle-1']);
  assert.equal(view.errored.length, 0);
});
