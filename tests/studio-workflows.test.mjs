import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STUDIO_WORKFLOW_TEMPLATES,
  planWorkflowFromPrompt,
  StudioWorkflowManager
} from '../src/studio-workflows.mjs';
import { StudioStorageManager } from '../src/studio-storage.mjs';
import { handleTunLinkMcpRpc } from '../src/studio-products.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('STUDIO_WORKFLOW_TEMPLATES covers all 5 Studio products and planWorkflowFromPrompt supports template & AI planning', async () => {
  const prods = new Set(STUDIO_WORKFLOW_TEMPLATES.map((t) => t.productId));
  for (const p of ['video', 'game', 'admin', 'openmotion', 'bridge']) {
    assert.equal(prods.has(p), true, `Missing workflow template for ${p}`);
  }

  const tplPlan = await planWorkflowFromPrompt({
    productId: 'video',
    templateId: 'video-ai-pipeline',
    prompt: 'Tạo video giới thiệu TunLink 45s'
  });
  assert.equal(tplPlan.steps.length, 3);
  assert.equal(tplPlan.plannerSource, 'template:video-ai-pipeline');

  // Local AI JSON planner with destructive command neutralization
  const aiPlan = await planWorkflowFromPrompt({
    productId: 'admin',
    prompt: 'Kiểm tra hệ thống',
    askLocalAiFn: async () => ({
      reply: JSON.stringify([
        { id: 's1', title: 'Bad cmd', action: 'run_command', params: { command: 'rm -rf /' } },
        { id: 's2', title: 'Export', action: 'export_file', params: { filename: 'ok.md' } }
      ])
    })
  });
  assert.equal(aiPlan.plannerSource, 'local-ai');
  assert.equal(aiPlan.steps[0].action, 'ai_generate'); // destructive rm -rf / neutralized
  assert.equal(aiPlan.steps[1].action, 'export_file');
});

test('StudioWorkflowManager executes multi-step pipeline, exports 0001 file, persists saved automations & blocks unsafe commands', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-studio-wf-'));
  try {
    const dataDir = path.join(tmpDir, 'data');
    const projDir = path.join(tmpDir, 'proj-game');
    fs.mkdirSync(projDir, { recursive: true });
    const projects = [{ id: 'proj-game', name: 'SciFi Game', path: projDir }];

    const storage = new StudioStorageManager({ dataDir });
    const wfMgr = new StudioWorkflowManager({ dataDir });

    const saved = wfMgr.saveAutomation({
      name: 'Blender Tower Preset',
      productId: 'game',
      projectId: 'proj-game',
      templateId: 'game-blender-pipeline',
      prompt: 'Dựng tháp năng lượng neon bằng Blender bpy'
    });
    assert.equal(wfMgr.listSavedAutomations('game').length, 1);

    const plan = await planWorkflowFromPrompt({
      productId: 'game',
      templateId: 'game-blender-pipeline',
      prompt: saved.prompt
    });

    const aiCalls = [];
    const run = await wfMgr.executeWorkflow({
      plan,
      projectId: 'proj-game',
      productId: 'game',
      projects,
      storageManager: storage,
      mcpCtx: {
        callAi: async ({ systemPrompt, prompt }) => {
          aiCalls.push({ systemPrompt, prompt });
          if (aiCalls.length === 2) {
            return { ok: true, engine: 'local-ai', model: 'qwen', reply: '```python\nimport bpy\nprint("TOWER_OK")\n```' };
          }
          return { ok: true, engine: 'local-ai', model: 'qwen', reply: 'Spec: Neon energy tower' };
        }
      }
    });

    assert.equal(run.status, 'done');
    assert.equal(run.stepResults.length, 3);
    assert.equal(run.exportedFiles.length, 1);
    assert.equal(run.exportedFiles[0].filename, '0001.py');
    const exportedContent = fs.readFileSync(run.exportedFiles[0].absFilePath, 'utf8');
    assert.match(exportedContent, /import bpy/);
    assert.doesNotMatch(exportedContent, /```/);

    // Persistence check
    const wfMgr2 = new StudioWorkflowManager({ dataDir });
    assert.equal(wfMgr2.listRuns({ projectId: 'proj-game' }).length, 1);
    assert.equal(wfMgr2.deleteAutomation(saved.id), true);

    // Unsafe direct run_command in plan must fail safely
    const unsafeRun = await wfMgr2.executeWorkflow({
      plan: {
        id: 'unsafe',
        productId: 'admin',
        prompt: 'bad',
        steps: [{ id: 's1', title: 'bad', action: 'run_command', params: { command: 'rm -rf /' } }]
      },
      mcpCtx: { runNodeCommand: async () => ({ ok: true }) }
    });
    assert.equal(unsafeRun.status, 'error');
    assert.match(unsafeRun.error, /an toàn/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP tools tunlink_studio_list_workflows & tunlink_studio_run_workflow and UI/server wiring work end-to-end', async () => {
  const ctx = {
    listStudioWorkflows: async ({ productId }) => ({
      templates: STUDIO_WORKFLOW_TEMPLATES.filter((t) => !productId || t.productId === productId),
      saved: []
    }),
    runStudioWorkflow: async ({ productId, projectId, prompt }) => ({
      id: 'wfrun-mock',
      status: 'done',
      productId,
      projectId,
      prompt
    })
  };

  const listRes = await handleTunLinkMcpRpc({
    body: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'tunlink_studio_list_workflows', arguments: { productId: 'video' } } },
    ctx
  });
  assert.equal(listRes.result.structuredContent.templates.length, 1);

  const runRes = await handleTunLinkMcpRpc({
    body: { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'tunlink_studio_run_workflow', arguments: { productId: 'video', prompt: 'Demo' } } },
    ctx
  });
  assert.equal(runRes.result.structuredContent.ok, true);
  assert.equal(runRes.result.structuredContent.run.id, 'wfrun-mock');

  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');
  assert.match(serverJs, /\/api\/studio\/workflows\/run/);
  assert.match(prodHtml, /id="studio-workflow-panel"/);
  assert.match(prodJs, /\/api\/studio\/workflows\/run/);
});
