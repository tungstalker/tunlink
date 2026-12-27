import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectOrchestrationIntent,
  ensureProjectWorkspace,
  selectComputeAssignment,
  SwarmProjectOrchestrator
} from '../src/project-orchestrator.mjs';
import { StudioChatManager } from '../src/studio-chat.mjs';
import { ActivityMatrix } from '../src/activity-matrix.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-orch-'));
}

test('detectOrchestrationIntent classifies full project, surgical delta edit, and normal chat accurately', () => {
  const full = detectOrchestrationIntent('Làm 1 website hoàn chỉnh về việc bán phở ở Mỹ');
  assert.equal(full.mode, 'full_project');
  assert.ok(full.targetProducts.includes('design'));
  assert.ok(full.targetProducts.includes('video'));
  assert.ok(full.targetProducts.includes('web'));

  const delta = detectOrchestrationIntent('Sửa lại ảnh banner trang con sang màu vàng ấm', { activeProjectId: 'pho-usa' });
  assert.equal(delta.mode, 'delta_subtask');
  assert.deepEqual(delta.targetProducts, ['design']);

  const q = detectOrchestrationIntent('2 + 2 bằng mấy?');
  assert.equal(q.mode, 'normal_chat');
});

test('ensureProjectWorkspace creates isolated folder + manifest and reuses it on follow-up delta tasks', () => {
  const tmp = makeTmpDir();
  try {
    const config = { projects: [] };
    let saves = 0;
    const w1 = ensureProjectWorkspace({
      prompt: 'Website bán phở ở Mỹ',
      dataDir: tmp,
      config,
      saveConfig: () => { saves += 1; }
    });
    assert.equal(w1.isNew, true);
    assert.equal(saves, 1);
    assert.ok(fs.existsSync(path.join(w1.project.path, 'design')));
    assert.ok(fs.existsSync(path.join(w1.project.path, 'web')));
    assert.ok(fs.existsSync(w1.manifestPath));

    const w2 = ensureProjectWorkspace({
      projectId: w1.project.id,
      prompt: 'Sửa ảnh banner',
      dataDir: tmp,
      config,
      saveConfig: () => { saves += 1; }
    });
    assert.equal(w2.isNew, false);
    assert.equal(w2.project.id, w1.project.id);
    assert.equal(saves, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('selectComputeAssignment spreads tasks across Swarm nodes, External API, and Alliance peers', () => {
  const swarmNodes = [{ nodeId: 'n1', nodeName: 'GPU-1', online: true }];
  const apiProviders = [{ id: 'api-1', name: 'Gemini', enabled: true }];
  const alliancePeers = [{ nodeId: 'ally-1', nodeName: 'AllyNode', online: true }];

  const a0 = selectComputeAssignment({}, 0, { swarmNodes, apiProviders, alliancePeers });
  assert.equal(a0.computeSource, 'swarm-local');
  const a1 = selectComputeAssignment({}, 1, { swarmNodes, apiProviders, alliancePeers });
  assert.equal(a1.computeSource, 'external-api');
  const a2 = selectComputeAssignment({}, 2, { swarmNodes, apiProviders, alliancePeers });
  assert.equal(a2.computeSource, 'swarm-alliance');
});

test('SwarmProjectOrchestrator runs Wave 1 parallel -> Wave 2 with deep-linked Studio conversations and evolution trace', async () => {
  const tmp = makeTmpDir();
  try {
    const config = { projects: [] };
    const studioChat = new StudioChatManager({ dataDir: tmp });
    const outputsDir = path.join(tmp, 'studio-outputs');
    const traceLog = [];
    const promptsSeen = [];

    const orchMgr = new SwarmProjectOrchestrator({
      dataDir: tmp,
      config,
      saveConfig: () => {},
      studioChat,
      studioAutopilot: {
        outputsDir,
        run: async ({ productId, prompt }) => {
          promptsSeen.push({ productId, prompt });
          const dir = path.join(outputsDir, productId, 'demo');
          fs.mkdirSync(dir, { recursive: true });
          const fname = productId === 'design' ? 'hero.svg' : (productId === 'web' ? 'index.html' : 'script.md');
          fs.writeFileSync(path.join(dir, fname), 'demo content', 'utf8');
          return {
            ok: true,
            reply: `Done ${productId}`,
            artifacts: [{ name: fname, relPath: `${productId}/demo/${fname}`, previewUrl: `/api/studio/deliverables/${productId}/demo/${fname}` }],
            aiMeta: { engine: 'local-ai', nodeName: 'MockGPU' }
          };
        }
      },
      postTaskEvolution: { enqueueTaskTrace: (t) => traceLog.push(t) }
    });

    const startRes = await orchMgr.startOrchestration({
      prompt: 'Làm 1 website hoàn chỉnh về việc bán phở ở Mỹ',
      conversationId: 'conv-main-1'
    });
    assert.equal(startRes.ok, true);
    const orchId = startRes.orchestration.id;

    // Wait for background waves to complete
    for (let i = 0; i < 40; i++) {
      const cur = orchMgr.getOrchestration(orchId);
      if (cur && cur.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const done = orchMgr.getOrchestration(orchId);
    assert.equal(done.status, 'done');
    assert.equal(done.pct, 100);
    assert.ok(done.subtasks.every((s) => s.studioUrl.includes(`projectId=${encodeURIComponent(done.projectId)}`) && s.studioUrl.includes('conversationId=')));
    const webPrompt = promptsSeen.find((p) => p.productId === 'web')?.prompt || '';
    assert.ok(webPrompt.includes('Wave 1'), 'Wave 2 web subtask must receive Wave 1 asset context');
    assert.ok(fs.existsSync(path.join(done.projectDir, 'web', 'index.html')));
    assert.equal(traceLog.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Main Chat & Studio Products wire orchestration cards, tab deep-linking, and conversationId URL param', () => {
  const chatJs = fs.readFileSync(path.resolve('public/chat.js'), 'utf8');
  const prodJs = fs.readFileSync(path.resolve('public/products.js'), 'utf8');
  assert.match(chatJs, /orch-plan-card/);
  assert.match(chatJs, /window\.openOrchestratedStudioTab/);
  assert.match(chatJs, /TunLinkWorkspaceTabs/);
  assert.match(prodJs, /conversationId/);
  assert.match(prodJs, /initialConvIdFromUrl/);
});

test('SwarmProjectOrchestrator resumes unfinished orchestrations skipping done subtasks and notifies user', async () => {
  const tmp = makeTmpDir();
  try {
    const config = { projects: [{ id: 'pho-demo', name: 'Pho Demo', path: path.join(tmp, 'projects', 'pho-demo') }] };
    fs.mkdirSync(path.join(tmp, 'projects', 'pho-demo', 'design'), { recursive: true });
    const outputsDir = path.join(tmp, 'studio-outputs');
    const executed = [];
    const notifications = [];

    const persistedRun = {
      id: 'orch-resume-test',
      status: 'running',
      mode: 'full_project',
      projectId: 'pho-demo',
      projectName: 'Pho Demo',
      projectDir: path.join(tmp, 'projects', 'pho-demo'),
      mainConversationId: 'conv-main',
      prompt: 'Tạo demo website bán phở',
      title: 'Kế hoạch Pho Demo',
      summary: 'Test resume',
      script: '',
      pct: 50,
      startedAt: Date.now() - 60_000,
      finishedAt: null,
      subtasks: [
        { id: 'st-design-card', wave: 1, productId: 'design', title: 'Menu', prompt: 'Menu', status: 'done', pct: 100, artifacts: [{ name: 'menu.svg', previewUrl: '/api/studio/deliverables/design/menu.svg' }] },
        { id: 'st-video-script', wave: 1, productId: 'video', title: 'Video', prompt: 'Video', status: 'done', pct: 100, artifacts: [] },
        { id: 'st-design-hero', wave: 1, productId: 'design', title: 'Hero', prompt: 'Hero', status: 'running', pct: 45, artifacts: [] },
        { id: 'st-web-site', wave: 2, productId: 'web', title: 'Web', prompt: 'Web', status: 'queued', pct: 0, artifacts: [] }
      ]
    };
    fs.writeFileSync(path.join(tmp, 'project-orchestrations.json'), JSON.stringify({ updatedAt: Date.now(), runs: [persistedRun] }));

    const orchMgr = new SwarmProjectOrchestrator({
      dataDir: tmp,
      config,
      saveConfig: () => {},
      studioAutopilot: {
        outputsDir,
        run: async ({ productId, prompt }) => {
          executed.push(`${productId}:${prompt.slice(0, 12)}`);
          return {
            ok: true,
            reply: `Resumed ${productId}`,
            artifacts: [],
            site: productId === 'web' ? { localUrl: 'http://127.0.0.1:48901' } : null,
            aiMeta: { engine: 'local-ai', nodeName: 'MockGPU' }
          };
        }
      },
      notifyUserFn: async (evt) => { notifications.push(evt); }
    });

    assert.equal(orchMgr.getResumableOrchestrations().length, 1);
    const res = await orchMgr.resumeIncompleteOrchestrations();
    assert.equal(res.count, 1);

    for (let i = 0; i < 40; i++) {
      const cur = orchMgr.getOrchestration('orch-resume-test');
      if (cur && cur.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const done = orchMgr.getOrchestration('orch-resume-test');
    assert.equal(done.status, 'done');
    assert.equal(done.resumeAttempts, 1);
    assert.equal(executed.length, 2, 'must only run the 2 unfinished subtasks (Hero + Web)');
    assert.ok(notifications.some((n) => n.kind === 'resumed'));
    assert.ok(notifications.some((n) => n.kind === 'complete' && n.text.includes('48901')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('selectComputeAssignment prioritizes 24GB GPU over 4GB weak node and Android phone for heavy creative tasks', () => {
  const swarmNodes = [
    { nodeId: 'phone', nodeName: 'Samsung', online: true, platform: 'android', deviceType: 'mobile', vramGb: 0 },
    { nodeId: 'weak', nodeName: 'WeakPC', online: true, platform: 'linux', vramGb: 4 },
    { nodeId: 'gpu', nodeName: 'RTX3080+3060', online: true, platform: 'linux', vramGb: 24 }
  ];
  const a0 = selectComputeAssignment({ productId: 'design' }, 0, { swarmNodes });
  assert.equal(a0.nodeId, 'gpu');
  const a1 = selectComputeAssignment({ productId: 'web' }, 1, { swarmNodes });
  assert.equal(a1.nodeId, 'weak');
});

test('SwarmProjectOrchestrator subtask timeout triggers failover so Wave 2 never deadlocks', async () => {
  const tmp = makeTmpDir();
  try {
    const config = { projects: [] };
    let calls = 0;
    const orchMgr = new SwarmProjectOrchestrator({
      dataDir: tmp,
      config,
      saveConfig: () => {},
      subtaskTimeoutMs: 50,
      studioAutopilot: {
        outputsDir: path.join(tmp, 'studio-outputs'),
        run: async ({ productId, nodeId }) => {
          calls += 1;
          if (productId === 'design' && nodeId) {
            await new Promise((r) => setTimeout(r, 200)); // simulate hung weak peer
            return { ok: true, reply: 'late', artifacts: [] };
          }
          return { ok: true, reply: `Recovered ${productId}`, artifacts: [] };
        }
      }
    });
    const res = await orchMgr.startOrchestration({ prompt: 'Làm website hoàn chỉnh bán phở' });
    for (let i = 0; i < 40; i++) {
      const cur = orchMgr.getOrchestration(res.orchestration.id);
      if (cur && cur.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const final = orchMgr.getOrchestration(res.orchestration.id);
    assert.equal(final.status, 'done');
    assert.ok(calls >= 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ActivityMatrix reapStaleFlows ends hung running flows older than maxAgeMs', () => {
  const matrix = new ActivityMatrix({ maxHistory: 20 });
  const id = matrix.beginFlow({ fromNodeId: 'hub', toNodeId: 'hub', actionLabel: 'stuck' });
  const f = matrix.flows.find((x) => x.id === id);
  f.startedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const reaped = matrix.reapStaleFlows(8 * 60 * 1000);
  assert.equal(reaped, 1);
  assert.equal(f.status, 'error');
});
