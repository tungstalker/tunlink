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
