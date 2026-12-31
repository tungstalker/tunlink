import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ProjectHealQueue,
  SwarmContinuousOrchestrator,
  SWARM_24X7_STATE_FILENAME,
  resolveBrainNodes,
  selectDiscoveryBatch,
  parseDiscoveredIssuesJson
} from '../src/evolution/index.mjs';
import { handleOvernightDailyRoutes } from '../src/routes/overnight-daily-routes.mjs';
import { DailyTaskManager } from '../src/daily-tasks.mjs';

function makeTmpDir(prefix = 'tunlink-247-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function makeMockMatrix() {
  const begun = [];
  const updated = [];
  const ended = [];
  return {
    begun,
    updated,
    ended,
    beginFlow(p) {
      const id = `flow-${begun.length + 1}`;
      begun.push({ id, ...p });
      return id;
    },
    updateFlow(id, p) { updated.push({ id, ...p }); },
    endFlow(id, p) { ended.push({ id, ...p }); }
  };
}

const MAC_TUNG = {
  nodeId: 'node-mac-f6ad990df4',
  nodeName: 'Tungs-Mac-Mini.local',
  platform: 'darwin',
  online: true,
  splashAvailable: true,
  ollamaAvailable: false,
  models: ['mlx-community/Qwen4-35B-A3B-4bit'],
  vramGb: 24
};

const MAC_QUANG = {
  nodeId: 'node-mac-19eccb934e',
  nodeName: 'Quangs-Mac-Mini.local',
  platform: 'darwin',
  online: true,
  splashAvailable: true,
  ollamaAvailable: false,
  models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
  vramGb: 24
};

const UBUNTU24_3B = {
  nodeId: 'node-9888bc6c',
  nodeName: 'tungstalker-ubuntu24',
  platform: 'linux',
  online: true,
  splashAvailable: false,
  ollamaAvailable: true,
  models: ['qwen2.5-coder:3b'],
  vramGb: 4
};

test('resolveBrainNodes ranks both Mac Mini Splash 35B nodes ahead of ubuntu24 3B and preserves preference order', () => {
  const brains = resolveBrainNodes([UBUNTU24_3B, MAC_QUANG, MAC_TUNG], [MAC_TUNG.nodeId, MAC_QUANG.nodeId]);
  assert.equal(brains[0].nodeId, MAC_TUNG.nodeId);
  assert.equal(brains[1].nodeId, MAC_QUANG.nodeId);
  assert.equal(brains[0].engine, 'splash');
  assert.equal(brains[1].engine, 'splash');
  assert.equal(brains[0].model, 'mlx-community/Qwen4-35B-A3B-4bit');
  assert.equal(brains[1].model, 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated');
});

test('selectDiscoveryBatch skips Layer 1 Frozen Kernel, tests, and data, and rotates cursor cleanly', () => {
  const dir = makeTmpDir('tunlink-disc-');
  try {
    writeFiles(dir, {
      'src/auth.mjs': 'export const frozen = true;',
      'src/owner-sovereignty.mjs': 'export const sec = true;',
      'src/a.mjs': 'export const a = 1;',
      'src/b.mjs': 'export const b = 2;',
      'public/ui.js': 'console.log(1);',
      'tests/a.test.mjs': 'console.log("test");',
      'data/secret.json': '{}'
    });
    const b1 = selectDiscoveryBatch(dir, 0, 2);
    assert.deepEqual(b1.files, ['src/a.mjs', 'src/b.mjs']);
    assert.equal(b1.totalFiles, 3);
    const b2 = selectDiscoveryBatch(dir, b1.nextCursor, 2);
    assert.deepEqual(b2.files, ['public/ui.js', 'src/a.mjs']);
    assert.ok(!b1.files.includes('src/auth.mjs'));
    assert.ok(!b2.files.includes('src/owner-sovereignty.mjs'));

    const parsed = parseDiscoveredIssuesJson(
      '```json\n[{"priority":"P1","file":"src/auth.mjs","line":1,"message":"bad"},{"priority":"P1","file":"src/a.mjs","line":5,"symbol":"a","message":"Real bug"},{"priority":"P2","file":"src/ghost.mjs","line":1,"message":"hallucinated"}]\n```',
      ['src/a.mjs', 'src/b.mjs']
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].file, 'src/a.mjs');
    assert.equal(parsed[0].fingerprint.length, 16);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Dual-Brain parallel Discovery + Coder/Companion + Cross-Review runs across 2 cycles and lights BOTH Mac Minis on Topology', async () => {
  const projDir = makeTmpDir('tunlink-247-proj-');
  const dataDir = makeTmpDir('tunlink-247-data-');
  try {
    writeFiles(projDir, {
      'src/a.mjs': 'export function a() { return 1; }',
      'src/b.mjs': 'export function b() { return 2; }',
      'public/ui.js': 'export function ui() {}',
      'public/panel.js': 'export function panel() {}'
    });
    const matrix = makeMockMatrix();
    const proposals = [];
    const coderNodes = [];
    const swarmCalls = [];

    const selfHealer = {
      listProposals: () => ({ proposals: proposals.filter((p) => p.status === 'pending') }),
      async runSelfHealForProject({ projectPath, preferredNodeIds, targetIssue }) {
        coderNodes.push(preferredNodeIds[0]);
        const proposal = {
          id: `bp-${proposals.length + 1}`,
          status: 'pending',
          projectPath,
          branch: `ai-nightly/fix-${proposals.length + 1}`,
          baseBranch: 'main',
          diffPreview: '+ fixed line',
          changedFiles: [targetIssue.file],
          issueFingerprint: targetIssue.fingerprint
        };
        proposals.push(proposal);
        return { ok: true, proposal };
      },
      async approveBranch(id) {
        const p = proposals.find((x) => x.id === id);
        if (p) p.status = 'approved';
        return { ok: true, merged: true, proposal: p };
      }
    };

    const healQueue = new ProjectHealQueue({ dataDir, selfHealer, auditFn: () => ({ issues: [] }) });
    let discoveryCall = 0;
    const orch = new SwarmContinuousOrchestrator({
      dataDir,
      rootDir: projDir,
      healQueue,
      selfHealer,
      matrix,
      canAutoPublish: () => true,
      autoReleaseFn: async ({ proposal }) => ({ ok: true, released: true, version: `5.25.${407 + proposals.length}`, branch: proposal.branch }),
      getConfig: () => ({ nodeId: 'node-hub', nodeName: 'Hub' }),
      getLinkedNodes: () => [UBUNTU24_3B, MAC_TUNG, MAC_QUANG],
      callSwarmNodeFn: async ({ targetNodeId, prompt }) => {
        swarmCalls.push(targetNodeId);
        if (prompt.includes('Strict bug audit')) {
          discoveryCall += 1;
          const file = targetNodeId === MAC_TUNG.nodeId ? 'src/a.mjs' : 'public/ui.js';
          if (prompt.includes(file)) {
            return { reply: JSON.stringify([{ priority: 'P1', category: 'ai_audit', file, line: 1, symbol: `s${discoveryCall}`, message: `Issue ${discoveryCall} in ${file}` }]) };
          }
          return { reply: '[]' };
        }
        if (prompt.includes('Review diff')) return { reply: 'PASS looks clean' };
        return { reply: 'Root cause hint for next issue' };
      }
    });

    const out = await orch.start24x7({
      projectPath: '__self__',
      preferredNodeIds: [MAC_TUNG.nodeId, MAC_QUANG.nodeId],
      autoPublish: true,
      interTaskDelayMs: 0,
      interCycleDelayMs: 0,
      maxCycles: 2
    });

    assert.equal(out.ok, true);
    assert.equal(out.stopReason, 'MAX_CYCLES_REACHED');
    assert.equal(out.status.stats.cyclesCompleted, 2);
    assert.ok(out.status.stats.discovered >= 2, 'Dual-Brain discovery must enqueue issues from both brains');
    assert.ok(out.status.stats.fixed >= 2);
    assert.ok(out.status.stats.reviewed >= 2);
    assert.ok(out.status.stats.released >= 2);
    assert.ok(swarmCalls.includes(MAC_TUNG.nodeId), 'Tungs-Mac-Mini must be invoked');
    assert.ok(swarmCalls.includes(MAC_QUANG.nodeId), 'Quangs-Mac-Mini must be invoked');
    assert.ok(!swarmCalls.includes(UBUNTU24_3B.nodeId), 'ubuntu24 3B must NOT be used as brain');
    assert.ok(coderNodes.includes(MAC_TUNG.nodeId) && coderNodes.includes(MAC_QUANG.nodeId), 'Both Mac Minis must alternate Coder role');
    const topoTargets = new Set(matrix.begun.map((f) => f.toNodeId));
    assert.ok(topoTargets.has(MAC_TUNG.nodeId) && topoTargets.has(MAC_QUANG.nodeId), 'Both Mac Minis must light up on Live Topology');
    assert.ok(matrix.begun.every((f) => f.sourceType === 'evolution'));
    assert.ok(fs.existsSync(path.join(dataDir, SWARM_24X7_STATE_FILENAME)));
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('pause() aborts 24/7 inter-cycle sleep immediately, HTTP routes work, and regular users never get 24/7 task by default', async () => {
  const projDir = makeTmpDir('tunlink-p247-');
  const dataDir = makeTmpDir('tunlink-p247-data-');
  try {
    writeFiles(projDir, { 'src/x.mjs': 'export const x = 1;' });
    const healQueue = new ProjectHealQueue({ dataDir, selfHealer: { listProposals: () => ({ proposals: [] }) }, auditFn: () => ({ issues: [] }) });
    const orch = new SwarmContinuousOrchestrator({
      dataDir,
      rootDir: projDir,
      healQueue,
      selfHealer: { listProposals: () => ({ proposals: [] }) },
      getLinkedNodes: () => [MAC_TUNG, MAC_QUANG]
    });

    const t0 = Date.now();
    setTimeout(() => orch.pause(), 30);
    const out = await orch.start24x7({ projectPath: '__self__', interCycleDelayMs: 30_000, maxCycles: 0 });
    assert.equal(out.stopReason, 'PAUSED_BY_USER');
    assert.ok(Date.now() - t0 < 2000, 'pause() must interrupt 24/7 sleep promptly');

    const callRoute = async (method, pathname, body = null) => {
      const res = { statusCode: 0, body: null };
      const handled = await handleOvernightDailyRoutes({ method, headers: {} }, res, {
        phase: 'auth',
        pathname,
        url: new URL(`http://127.0.0.1:48788${pathname}`),
        swarmContinuousOrchestrator: orch,
        readJsonBody: async () => body || {},
        sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
      });
      assert.equal(handled, true);
      return res;
    };

    const g1 = await callRoute('GET', '/api/evolution/swarm-24x7');
    assert.equal(g1.statusCode, 200);
    assert.equal(g1.body.paused, true);

    const p1 = await callRoute('POST', '/api/evolution/swarm-24x7/pause', {});
    assert.equal(p1.statusCode, 200);
    assert.equal(p1.body.paused, true);

    // Owner-only safety: fresh DailyTaskManager never auto-creates a 24/7 or TunLink self-evolve task
    const dm = new DailyTaskManager({
      storagePath: path.join(dataDir, 'daily-tasks.json'),
      getConfig: () => ({}),
      getLinkedNodes: () => [],
      swarmContinuousOrchestrator: orch
    });
    assert.equal(dm.state.tasks.some((t) => t.continuous24x7 || t.systemAction === 'swarm_continuous_evolve'), false);
    const saved = dm.saveTask({
      title: 'Owner 24/7 Test',
      prompt: 'Run 24/7',
      systemAction: 'swarm_continuous_evolve',
      continuous24x7: true,
      cooldownMin: 0,
      preferredNodeIds: [MAC_TUNG.nodeId, MAC_QUANG.nodeId]
    });
    assert.equal(saved.continuous24x7, true);
    assert.equal(saved.cooldownMin, 0);
    assert.equal(dm._isOnCooldown(saved, new Date()), false);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
