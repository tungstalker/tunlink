import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVOLVE_WORKFLOW_TEMPLATES, SwarmEvolveWorkflowManager } from '../src/swarm-evolve-workflows.mjs';
import { StudioStorageManager } from '../src/studio-storage.mjs';
import { SwarmEscalationManager } from '../src/swarm-escalation.mjs';
import { handleTunLinkMcpRpc } from '../src/studio-products.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('SwarmEvolveWorkflowManager runs VM sandbox, NAS knowledge sync & full local-first evolve loop', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evwf-'));
  try {
    const dataDir = path.join(tmpDir, 'data');
    const nasDir = path.join(tmpDir, 'nas-disk');
    fs.mkdirSync(nasDir, { recursive: true });

    const storage = new StudioStorageManager({ dataDir });
    const esc = new SwarmEscalationManager({ dataDir });
    const nasHost = {
      listShares: () => [{ id: 's1', name: 'SwarmNAS', rootPath: nasDir, enabled: true, readOnly: false, online: true }]
    };

    const execCalls = [];
    const notifications = [];
    const mgr = new SwarmEvolveWorkflowManager({
      dataDir,
      vmOps: {
        detectHostVmCapabilities: async () => ({ preferredEngine: 'multipass' }),
        listLocalVms: async () => [{ name: 'sandbox-1', status: 'running', engine: 'multipass' }],
        execInLocalVm: async (opts) => {
          execCalls.push(opts);
          return { ok: true, stdout: 'v20.18.0\nALL_OK' };
        }
      }
    });

    assert.equal(EVOLVE_WORKFLOW_TEMPLATES.length, 3);

    // 1. VM sandbox check
    const rVm = await mgr.runWorkflow({ workflowId: 'vm-sandbox-evolve', command: 'node --version' });
    assert.equal(rVm.status, 'done');
    assert.equal(rVm.steps[0].mode, 'vm-exec');
    assert.equal(execCalls.length, 1);

    // Destructive VM command blocked
    const rBad = await mgr.runWorkflow({ workflowId: 'vm-sandbox-evolve', command: 'rm -rf /' });
    assert.equal(rBad.status, 'error');
    assert.equal(rBad.steps[0].mode, 'blocked');

    // 2. NAS knowledge sync writes to NAS share
    const rNas = await mgr.runWorkflow({
      workflowId: 'nas-knowledge-sync',
      goal: 'Initial knowledge sync',
      storageManager: storage,
      swarmEscalation: esc,
      nasHost
    });
    assert.equal(rNas.status, 'done');
    assert.equal(rNas.steps[0].mode, 'nas-share');
    assert.match(rNas.steps[0].savedLocation, /evolve_0001\.md$/);
    assert.equal(fs.existsSync(path.join(nasDir, 'tunlink-evolution', 'evolve_0001.md')), true);

    // 3. Full closed-loop evolve (Local -> Web -> Antigravity -> VM -> NAS -> notify)
    const rFull = await mgr.runWorkflow({
      workflowId: 'local-first-escalate-evolve',
      goal: 'Add safer timeout retry to Studio fetch',
      storageManager: storage,
      swarmEscalation: esc,
      nasHost,
      callLocalAiFn: async () => ({ ok: true, model: 'qwen2.5:3b', reply: 'Use AbortSignal.timeout(15000) with 1 retry.' }),
      notifyAntigravityFn: async (o) => { notifications.push(o); }
    });
    assert.equal(rFull.status, 'done');
    assert.equal(rFull.steps.length, 3);
    assert.equal(notifications.length, 1);
    assert.equal(mgr.listRuns().length, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SwarmEvolveWorkflowManager falls back cleanly when no VM engine/running VM exists', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evwf-novm-'));
  try {
    const mgr = new SwarmEvolveWorkflowManager({
      dataDir: tmpDir,
      vmOps: {
        detectHostVmCapabilities: async () => ({ preferredEngine: 'none' }),
        listLocalVms: async () => [],
        execInLocalVm: async () => { throw new Error('Should not run'); }
      }
    });
    const res = await mgr.runWorkflow({ workflowId: 'vm-sandbox-evolve' });
    assert.equal(res.status, 'done');
    assert.equal(res.steps[0].mode, 'local-fallback');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP tool tunlink_evolve_run_workflow and server routes are wired', async () => {
  const res = await handleTunLinkMcpRpc({
    body: {
      jsonrpc: '2.0',
      id: 40,
      method: 'tools/call',
      params: { name: 'tunlink_evolve_run_workflow', arguments: { workflowId: 'nas-knowledge-sync' } }
    },
    ctx: {
      runEvolveWorkflow: async ({ workflowId }) => ({ id: 'evwf-mock', workflowId, status: 'done' })
    }
  });
  assert.equal(res.result.structuredContent.ok, true);
  assert.equal(res.result.structuredContent.run.workflowId, 'nas-knowledge-sync');

  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverJs, /\/api\/evolve\/workflows\/templates/);
  assert.match(serverJs, /\/api\/evolve\/workflows\/runs/);
  assert.match(serverJs, /\/api\/evolve\/workflows\/run/);
});
