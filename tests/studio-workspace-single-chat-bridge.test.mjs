import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildUnifiedProjectsList, handleUnifiedProjectsRoutes } from '../src/routes/index.mjs';
import { detectOrchestrationIntent } from '../src/project-orchestrator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function makeMockRes() {
  return {
    statusCode: 0,
    body: null,
    headers: {}
  };
}

test('buildUnifiedProjectsList merges Hub + linked Swarm peers + local + orchestrations and deduplicates cleanly', () => {
  const projects = buildUnifiedProjectsList({
    nodes: [
      {
        nodeId: 'hub-1',
        nodeName: 'Hub PC',
        platform: 'linux',
        online: true,
        isSelf: false,
        projects: [
          { id: 'hotel-web', name: 'Hotel Web', path: '/srv/hotel-web' },
          { id: 'shared-app', name: 'Shared App', path: '/srv/shared-app' }
        ]
      },
      {
        nodeId: 'worker-1',
        nodeName: 'Worker GPU',
        platform: 'linux',
        online: true,
        isSelf: true,
        projects: [
          { id: 'shared-app', name: 'Shared App GPU', path: '/home/user/shared-app' }
        ]
      },
      {
        nodeId: 'offline-1',
        nodeName: 'Mac Offline',
        platform: 'darwin',
        online: false,
        projects: [
          { id: 'video-demo', name: 'Video Demo', path: '/Users/dev/video-demo' }
        ]
      }
    ],
    localProjects: [
      { id: 'shared-app', name: 'Shared App Local', path: '/home/user/shared-app' },
      { id: 'local-only', name: 'Local Only', path: '/home/user/local-only' }
    ],
    selfNodeId: 'worker-1',
    selfNodeName: 'Worker GPU',
    selfPlatform: 'linux',
    orchestrationRuns: [
      { projectId: 'orch-proj', projectName: 'Orch Project', projectDir: '/home/user/orch-proj', finishedAt: Date.now() },
      { projectId: 'default', projectName: 'Default' }
    ]
  });

  const keys = projects.map((p) => p.workspaceKey);
  assert.equal(new Set(keys).size, keys.length, 'workspaceKeys must be unique');
  assert.ok(keys.includes('hub-1:hotel-web'));
  assert.ok(keys.includes('hub-1:shared-app'));
  assert.ok(keys.includes('worker-1:shared-app'));
  assert.ok(keys.includes('worker-1:local-only'));
  assert.ok(keys.includes('worker-1:orch-proj'));
  assert.ok(keys.includes('offline-1:video-demo'));
  assert.ok(!keys.includes('worker-1:default'), 'default placeholder project must be skipped from orchestration runs');

  // Online self projects sorted before non-self online, and offline last
  assert.equal(projects[0].online, true);
  assert.equal(projects[0].isSelf, true);
  assert.equal(projects[projects.length - 1].online, false);
});

test('handleUnifiedProjectsRoutes serves GET /api/projects/unified and GET /api/studio/projects', async () => {
  for (const pathname of ['/api/projects/unified', '/api/studio/projects']) {
    const res = makeMockRes();
    let syncCalled = false;
    const handled = await handleUnifiedProjectsRoutes(
      { method: 'GET' },
      res,
      {
        phase: 'auth',
        pathname,
        config: {
          nodeId: 'self-node',
          nodeName: 'Self Node',
          projects: [{ id: 'p-local', name: 'Local Proj', path: '/tmp/local-proj' }]
        },
        syncLocalProjectsFolderExistence: () => { syncCalled = true; },
        getLinkedNodes: async () => [
          {
            nodeId: 'hub-node',
            nodeName: 'Hub Node',
            platform: 'linux',
            online: true,
            projects: [{ id: 'p-hub', name: 'Hub Proj', path: '/tmp/hub-proj' }]
          }
        ],
        projectOrchestrator: {
          listOrchestrations: () => []
        },
        sendJson: (r, status, payload) => {
          r.statusCode = status;
          r.body = payload;
        }
      }
    );
    assert.equal(handled, true);
    assert.equal(syncCalled, true);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.count, 2);
    assert.ok(res.body.projects.some((p) => p.workspaceKey === 'hub-node:p-hub'));
    assert.ok(res.body.projects.some((p) => p.workspaceKey === 'self-node:p-local'));
  }

  // Ignores non-auth phases and unrelated routes
  const skippedPhase = await handleUnifiedProjectsRoutes({ method: 'GET' }, makeMockRes(), { phase: 'public', pathname: '/api/projects/unified' });
  assert.equal(skippedPhase, false);
  const skippedPath = await handleUnifiedProjectsRoutes({ method: 'GET' }, makeMockRes(), { phase: 'auth', pathname: '/api/other' });
  assert.equal(skippedPath, false);
});

test('Studio UI removes duplicate chat and exposes Deliverables workspace + Continue in Chat AI bridge', () => {
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');

  assert.doesNotMatch(prodHtml, /id="studio-chat-panel"/);
  assert.doesNotMatch(prodHtml, /id="studio-chat-input"/);
  assert.doesNotMatch(prodHtml, /id="studio-conv-list"/);
  assert.doesNotMatch(prodHtml, /Hội thoại Studio/);
  assert.doesNotMatch(prodHtml, /Bảng Chat TunLink Studio/);

  assert.match(prodHtml, /id="studio-deliverables-panel"/);
  assert.match(prodHtml, /id="studio-deliverables-grid"/);
  assert.match(prodHtml, /id="btn-studio-continue-chat"/);
  assert.match(prodHtml, /id="btn-studio-sidebar-chat"/);
  assert.match(prodHtml, /id="btn-studio-deliverables-chat"/);
  assert.match(prodHtml, /id="btn-preview-edit-in-chat"/);
  assert.match(prodHtml, /id="btn-studio-sync-projects"/);
  assert.match(prodHtml, /Chỉnh tiếp trong Chat AI/);

  assert.match(prodJs, /\/api\/projects\/unified/);
  assert.match(prodJs, /function openInChatAi/);
  assert.match(prodJs, /tunlink-studio-to-chat/);
  assert.match(prodJs, /tunlink_studio_to_chat_handoff_v1/);
  assert.match(prodJs, /function renderStudioDeliverablesWorkspace/);
  assert.doesNotMatch(prodJs, /document\.getElementById\('studio-chat-input'\)/);
  assert.doesNotMatch(prodJs, /document\.getElementById\('studio-chat-node'\)/);
});

test('Chat AI wires Studio handoff bar, postMessage/URL context sync, and Mở trong Studio action', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');

  assert.match(chatHtml, /id="chat-studio-handoff-bar"/);
  assert.match(chatCss, /\.chat-studio-handoff-bar/);
  assert.match(chatJs, /parseStudioHandoffFromUrlOrStorage/);
  assert.match(chatJs, /applyPendingStudioHandoff/);
  assert.match(chatJs, /tunlink-studio-to-chat/);
  assert.match(chatJs, /fromStudio/);
  assert.match(chatJs, /studioFile/);
  assert.match(chatJs, /selectWorkspaceProject\(matched\.hostNodeId, matched\.projectId\)/);
  assert.match(chatJs, /🚀 Mở trong Studio/);
});

test('Quick standalone prompts (single image, short clip, status check, Q&A) do not create Studio projects', () => {
  const prompts = [
    'Tạo ảnh một quán cà phê Sài Gòn buổi tối mưa nhẹ, ánh đèn vàng ấm, phong cách điện ảnh',
    'Tạo 1 video ngắn 5 giây về hoàng hôn trên biển',
    'Kiểm tra df -h và nvidia-smi trên TunU3080',
    'Giải thích sự khác nhau giữa TCP và UDP ngắn gọn'
  ];
  for (const prompt of prompts) {
    const intent = detectOrchestrationIntent(prompt);
    const isNormal = intent === null || intent.mode === 'normal_chat';
    assert.equal(isNormal, true, `Quick standalone prompt must NOT trigger project orchestration: ${prompt} (got ${JSON.stringify(intent)})`);
    assert.equal((intent?.targetProducts || []).length, 0, `Quick standalone prompt must have 0 targetProducts: ${prompt}`);
  }
});
