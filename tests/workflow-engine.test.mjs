import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  WORKFLOW_PRESETS,
  scoreNodeForSubtask,
  buildExecutionWaves,
  generateHardwareRecommendation,
  WorkflowEngine
} from '../src/workflow-engine.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';
import { isControlProtectedPeerPath } from '../src/control-acl.mjs';
import { getSwarmReadinessReport } from '../src/machine-setup.mjs';
import { MeshDiscovery } from '../src/discovery.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('buildExecutionWaves respects dependencies, breaks cycles, enforces file locks & GPU concurrency', () => {
  // 1. Dependency + File lock + GPU node cap
  const subtasks = [
    { id: 's1', targetNodeId: 'gpu-1', engine: 'local-ai', targetFiles: ['src/a.mjs'], deps: [] },
    { id: 's2', targetNodeId: 'gpu-1', engine: 'local-ai', targetFiles: ['src/b.mjs'], deps: [] }, // same GPU node -> wave 2
    { id: 's3', targetNodeId: 'gpu-2', engine: 'local-ai', targetFiles: ['src/a.mjs'], deps: [] }, // file conflict with s1 -> wave 2
    { id: 's4', targetNodeId: 'gpu-2', engine: 'local-ai', targetFiles: ['src/c.mjs'], deps: ['s1'] } // depends on s1 -> wave 2
  ];
  const waves = buildExecutionWaves(subtasks, {
    fileLocking: true,
    maxParallelTotal: 4,
    maxParallelPerGpuNode: 1
  });
  assert.equal(waves.length, 3);
  assert.deepEqual(waves[0].subtaskIds, ['s1']);
  assert.deepEqual(waves[1].subtaskIds.sort(), ['s2', 's3']);
  assert.deepEqual(waves[2].subtaskIds, ['s4']);

  // 2. Cycle breaking never loops forever and processes every subtask once
  const cyclic = [
    { id: 'c1', targetNodeId: 'n1', engine: 'local-ai', deps: ['c2'] },
    { id: 'c2', targetNodeId: 'n2', engine: 'local-ai', deps: ['c1'] }
  ];
  const cycWaves = buildExecutionWaves(cyclic, { maxParallelTotal: 2, maxParallelPerGpuNode: 1 });
  const totalScheduled = cycWaves.reduce((acc, w) => acc + w.subtaskIds.length, 0);
  assert.equal(totalScheduled, 2);

  // 3. Duplicate IDs are disambiguated without dropping or double-scheduling subtasks
  const dupWaves = buildExecutionWaves([
    { id: 's1', title: 'A', targetNodeId: 'n1', engine: 'local-ai' },
    { id: 's1', title: 'B', targetNodeId: 'n2', engine: 'local-ai' }
  ]);
  const dupIds = dupWaves.flatMap((w) => w.subtaskIds);
  assert.deepEqual(dupIds, ['s1', 's1-2']);

  // 4. Numeric and whitespace-padded deps are coerced before lookup
  const coercedWaves = buildExecutionWaves([
    { id: 1, targetNodeId: 'n1', engine: 'local-ai' },
    { id: 2, targetNodeId: 'n2', engine: 'local-ai', deps: [1] },
    { id: 3, targetNodeId: 'n3', engine: 'local-ai', deps: [' 2 '] }
  ], { maxParallelTotal: 4, maxParallelPerGpuNode: 2 });
  assert.equal(coercedWaves.length, 3);
  assert.deepEqual(coercedWaves.map((w) => w.subtaskIds), [['1'], ['2'], ['3']]);
});

test('scoreNodeForSubtask prioritizes free VRAM, loaded model, and avoids hot or overloaded GPUs', () => {
  const strongIdle = {
    nodeId: 'gpu-4090',
    nodeName: 'RTX-4090',
    ollamaAvailable: true,
    activeModel: 'qwen3:14b',
    models: ['qwen3:14b'],
    telemetry: {
      cpuPercent: 18,
      cpuTempC: 52,
      ramTotalGb: 64,
      ramUsedGb: 16,
      gpu: { vramTotalGb: 24, vramUsedGb: 4, tempC: 58 }
    }
  };
  const hotLoaded = {
    nodeId: 'gpu-1050',
    nodeName: 'GTX-1050',
    ollamaAvailable: true,
    activeModel: 'llama3:8b',
    models: ['llama3:8b'],
    busy: true,
    telemetry: {
      cpuPercent: 90,
      cpuTempC: 88,
      ramTotalGb: 16,
      ramUsedGb: 14,
      gpu: { vramTotalGb: 4, vramUsedGb: 3.6, tempC: 89 }
    }
  };

  const scStrong = scoreNodeForSubtask(strongIdle, { engine: 'local-ai', model: 'qwen3:14b' }, { mode: 'gpu-vram-first' }, {});
  const scHot = scoreNodeForSubtask(hotLoaded, { engine: 'local-ai', model: 'qwen3:14b' }, { mode: 'gpu-vram-first', thermalThrottleTempC: 85 }, { 'gpu-1050': 1 });
  assert.ok(scStrong.score > scHot.score + 50, `Expected ${scStrong.score} >> ${scHot.score}`);
});

test('generateHardwareRecommendation chooses optimal presets per cluster hardware profile', () => {
  const multiGpu = generateHardwareRecommendation([
    { nodeId: 'n1', online: true, platform: 'win32', gpu: { vramGb: 12 }, ram: { totalGb: 32 } },
    { nodeId: 'n2', online: true, platform: 'linux', gpu: { vramGb: 8 }, ram: { totalGb: 16 } }
  ]);
  assert.equal(multiGpu.recommendedPresetId, 'parallel-gpu-swarm');
  assert.ok(multiGpu.suggestedMaxParallel >= 2);

  const lowVram = generateHardwareRecommendation([
    { nodeId: 'n1', online: true, platform: 'linux', gpu: { vramGb: 4 }, ram: { totalGb: 8 } }
  ]);
  assert.equal(lowVram.recommendedPresetId, 'low-vram-sequential');
  assert.equal(lowVram.suggestedMaxParallel, 1);
});

test('WorkflowEngine persists per-project overrides, applies presets, and resets cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-wf-engine-'));
  try {
    const engine = new WorkflowEngine({ dataDir: tmpDir });
    assert.equal(WORKFLOW_PRESETS.length >= 6, true);

    const g = engine.getProfile('__global__');
    assert.equal(g.presetId, 'hardware-optimal');

    const projKey = 'node-1::proj-alpha';
    const saved = engine.saveProfile(projKey, {
      presetId: 'code-review-verify',
      autoReviewStage: true,
      verifyCommand: 'npm test',
      maxRetries: 2,
      hardwarePolicy: { maxParallelTotal: 3, maxParallelPerGpuNode: 1 }
    });
    assert.equal(saved.presetId, 'code-review-verify');
    assert.equal(saved.autoReviewStage, true);
    assert.equal(saved.verifyCommand, 'npm test');
    assert.equal(saved.isCustomOverride, true);

    // Reload from disk to verify persistence
    const engine2 = new WorkflowEngine({ dataDir: tmpDir });
    const loaded = engine2.getProfile(projKey);
    assert.equal(loaded.verifyCommand, 'npm test');
    assert.equal(loaded.maxRetries, 2);

    const applied = engine2.applyPreset(projKey, 'auto-optimize', {
      nodes: [
        { nodeId: 'a', online: true, platform: 'win32', gpu: { vramGb: 16 }, ram: { totalGb: 32 } },
        { nodeId: 'b', online: true, platform: 'linux', gpu: { vramGb: 8 }, ram: { totalGb: 16 } }
      ]
    });
    assert.equal(applied.profile.presetId, 'parallel-gpu-swarm');

    const reset = engine2.resetProfile(projKey);
    assert.equal(reset.isCustomOverride, false);
    assert.equal(reset.presetId, 'hardware-optimal');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('SwarmOrchestrator executes DAG waves with handoff context and auto-retries onto fallback node', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-wf-swarm-'));
  try {
    const wfEngine = new WorkflowEngine({ dataDir: tmpDir });
    const cfg = {
      nodeId: 'node-self',
      nodeName: 'Self-PC',
      swarms: {
        'swarm-node-self': { swarmId: 'swarm-node-self', hubNodeId: 'node-self', role: 'owner', nodeSlots: {} }
      },
      activeSwarmId: 'swarm-node-self',
      trustedPeers: {
        'node-peer': { nodeId: 'node-peer', nodeName: 'Peer-GPU', swarmIds: ['swarm-node-self'] }
      }
    };
    const nodes = [
      {
        nodeId: 'node-self',
        nodeName: 'Self-PC',
        isSelf: true,
        online: true,
        ollama: { available: true, models: [{ name: 'qwen3:8b' }] },
        gpu: { name: 'RTX 3060', vramGb: 12 },
        ram: { totalGb: 32, freeGb: 20 },
        projects: [],
        agents: {}
      },
      {
        nodeId: 'node-peer',
        nodeName: 'Peer-GPU',
        isSelf: false,
        online: true,
        ollama: { available: true, models: [{ name: 'qwen3:14b' }] },
        gpu: { name: 'RTX 4090', vramGb: 24 },
        ram: { totalGb: 64, freeGb: 40 },
        projects: [],
        agents: {}
      }
    ];

    const orchestrator = new SwarmOrchestrator({
      getConfig: () => cfg,
      getLinkedNodes: async () => nodes,
      resolveTarget: () => null,
      peerAuthHeaders: () => ({}),
      workflowEngine: wfEngine
    });

    const dispatchedCalls = [];
    orchestrator.callNodeAi = async () => ({
      reply: JSON.stringify({
        mode: 'delegate',
        planSummary: '2-wave test plan',
        subtasks: [
          {
            id: 'step-1',
            title: 'Research step',
            deps: [],
            targetNodeId: 'node-peer',
            engine: 'local-ai',
            model: 'qwen3:14b',
            instruction: 'Inspect schema'
          },
          {
            id: 'step-2',
            title: 'Implement step',
            deps: ['step-1'],
            targetNodeId: 'node-peer',
            engine: 'local-ai',
            model: 'qwen3:14b',
            instruction: 'Write code'
          }
        ]
      })
    });

    let failOnce = true;
    orchestrator.dispatchWorkerSubtask = async (args) => {
      dispatchedCalls.push({ targetNodeId: args.targetNodeId, instruction: args.instruction });
      // Simulate failure on first attempt of step-2 when dispatched to node-peer -> must retry onto node-self!
      if (args.instruction.includes('Write code') && failOnce) {
        failOnce = false;
        throw new Error('Simulated peer timeout');
      }
      return { ok: true, output: `Completed on ${args.targetNodeId}`, patches: [], durationMs: 12 };
    };

    const { job } = await orchestrator.submitChatRequest({
      text: 'Run 2-wave DAG workflow',
      mode: 'swarm'
    });

    // Wait briefly for async executeJobAsync to finish
    for (let i = 0; i < 40 && !['done', 'error', 'cancelled'].includes(job.status); i++) {
      await new Promise((r) => setTimeout(r, 30));
    }

    assert.equal(job.status, 'done');
    assert.equal(job.workflow.waves.length, 2);
    assert.ok(job.workflow.retriesCount >= 1);
    const step2Call = dispatchedCalls.find((c) => c.instruction.includes('Write code') && c.targetNodeId === 'node-self');
    assert.ok(step2Call, 'Step 2 should retry onto fallback node-self');
    assert.ok(step2Call.instruction.includes('Ngữ cảnh bàn giao'), 'Step 2 must receive handoff context from step 1');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('Security & Audit checks: file receive ACL, readiness schema, LAN broadcast disabled, and PE .exe binaries', async () => {
  // 1. /api/files/receive requires Control ACL when targeting a project, allows inbox without project
  assert.equal(isControlProtectedPeerPath('/api/files/receive', 'POST', null, { 'x-project-id': '__inbox__' }), false);
  assert.equal(isControlProtectedPeerPath('/api/files/receive', 'POST', null, { 'x-project-id': 'proj-1' }), true);
  assert.equal(isControlProtectedPeerPath('/api/machine/readiness', 'GET'), false);

  // 2. Swarm readiness report returns structured checklist
  const readiness = await getSwarmReadinessReport();
  assert.equal(readiness.ok, true);
  assert.equal(typeof readiness.ready, 'boolean');
  assert.ok(Array.isArray(readiness.items) && readiness.items.length >= 2);

  // 3. MeshDiscovery does not bind UDP socket when enableLanBroadcast is false
  const disc = new MeshDiscovery(
    () => ({ nodeId: 'n1', discoveryPort: 0, enableLanBroadcast: false, trustedPeers: {}, blockedPeers: [] }),
    () => ({ nodeId: 'n1' }),
    () => {}
  );
  disc.start();
  assert.equal(disc.socket, null);
  disc.stop();

  // 4. Compiled Windows native executables exist and start with PE 'MZ' header
  const distDir = path.join(ROOT_DIR, 'installer', 'windows', 'dist');
  for (const exeName of ['TunLink-Setup.exe', 'TunLink.exe', 'TunLink-Uninstall.exe']) {
    const p = path.join(distDir, exeName);
    assert.equal(fs.existsSync(p), true, `${exeName} must exist`);
    const buf = fs.readFileSync(p);
    assert.ok(buf.length > 4096, `${exeName} must be non-empty`);
    assert.equal(buf.subarray(0, 2).toString('ascii'), 'MZ', `${exeName} must be valid PE binary`);
  }
});

test('Live HTTP smoke: /api/workflows/*, /api/machine/readiness, and /download/TunLink-Setup.exe', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-wf-smoke-'));
  const port = 50000 + Math.floor(Math.random() * 8000);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-wf-smoke',
      nodeName: 'WF-Smoke',
      defaultNodeName: 'WF-Smoke',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: {},
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
      trustedPeers: {},
      blockedPeers: [],
      manualPeers: [],
      projects: [{ id: 'proj-smoke', name: 'SmokeProj', path: tmpDir }]
    }, null, 2),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: tmpDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort)
    },
    stdio: 'ignore'
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server should start');

    const ovRes = await fetch(`${baseUrl}/api/workflows/overview`);
    assert.equal(ovRes.status, 200);
    const ovData = await ovRes.json();
    assert.equal(ovData.ok, true);
    assert.ok(Array.isArray(ovData.presets) && ovData.presets.length >= 6);
    assert.equal(ovData.projects.length, 1);

    const saveRes = await fetch(`${baseUrl}/api/workflows/profile/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectKey: 'node-wf-smoke::proj-smoke',
        profile: { presetId: 'code-review-verify', verifyCommand: 'node -v', autoReviewStage: true }
      })
    });
    assert.equal(saveRes.status, 200);
    const saveData = await saveRes.json();
    assert.equal(saveData.profile.verifyCommand, 'node -v');
    assert.equal(saveData.profile.autoReviewStage, true);

    const optRes = await fetch(`${baseUrl}/api/workflows/profile/apply-preset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectKey: '__global__', presetId: 'auto-optimize' })
    });
    assert.equal(optRes.status, 200);
    const optData = await optRes.json();
    assert.equal(optData.ok, true);
    assert.ok(optData.recommendation?.summary);

    const rdRes = await fetch(`${baseUrl}/api/machine/readiness`);
    assert.equal(rdRes.status, 200);
    const rdData = await rdRes.json();
    assert.equal(rdData.ok, true);

    const exeRes = await fetch(`${baseUrl}/download/TunLink-Setup.exe`);
    assert.equal(exeRes.status, 200);
    const exeBuf = Buffer.from(await exeRes.arrayBuffer());
    assert.equal(exeBuf.subarray(0, 2).toString('ascii'), 'MZ');
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
