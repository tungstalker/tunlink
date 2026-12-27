import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SwarmChaosTester } from '../src/swarm-chaos-tester.mjs';
import { selectComputeAssignment } from '../src/project-orchestrator.mjs';
import { selectBestLocalModelAcrossMesh } from '../src/autonomous-router.mjs';
import { OvernightEvolver } from '../src/overnight-evolver.mjs';

test('SwarmChaosTester passes all 7 Local-AI Swarm chaos scenarios and writes Vietnamese report', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-chaos-e2e-'));
  try {
    const traces = [];
    const tester = new SwarmChaosTester({
      dataDir: tmp,
      onCompleteTraceFn: (t) => traces.push(t)
    });
    const out = await tester.runAll({ mode: 'sandbox', reason: 'unit_test' });
    assert.equal(out.total, 7);
    assert.equal(out.passed, 7, `Failed scenarios: ${out.scenarios.filter((s) => !s.ok).map((s) => `${s.id}:${s.error}`).join('; ')}`);
    assert.equal(out.scorePct, 100);
    assert.equal(out.ok, true);
    assert.match(out.markdown, /Kết quả Chaos Self-Test TunLink/);
    assert.equal(traces.length, 1);
    assert.equal(tester.getStatus().historyCount, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('selectComputeAssignment handles GB-unit vram_free and excludes weak 4GB/1GB-free Hub for heavy creative tasks', () => {
  const nodes = [
    { nodeId: 'phone', nodeName: 'Android', online: true, platform: 'android', deviceType: 'mobile', vram_free: 0 },
    { nodeId: 'hub', nodeName: 'GTX1050', online: true, platform: 'linux', vramGb: 4, vram_free: 1.01 },
    { nodeId: 'gpu', nodeName: 'Dual3080', online: true, platform: 'linux', vramGb: 24, vram_free: 23.19 }
  ];
  const d = selectComputeAssignment({ productId: 'design' }, 0, { swarmNodes: nodes });
  const w = selectComputeAssignment({ productId: 'web' }, 1, { swarmNodes: nodes });
  assert.equal(d.nodeId, 'gpu');
  assert.equal(w.nodeId, 'gpu');
});

test('selectBestLocalModelAcrossMesh keeps hot loaded model on VRAM to avoid HDD thrashing', () => {
  const res = selectBestLocalModelAcrossMesh({
    instruction: 'viết helper format số tiền',
    roster: [
      {
        nodeId: 'gpu',
        nodeName: 'tun-ubun-3080',
        online: true,
        vramGb: 24,
        vram_free: 4.0,
        ollamaAvailable: true,
        models: ['qwen2.5-coder:7b', 'qwen4:35b-a3b'],
        activeModel: 'qwen4:35b-a3b',
        loadedModels: ['qwen4:35b-a3b']
      }
    ],
    rotation: { mode: 'auto_smart', allowCrossNode: true }
  });
  assert.equal(res.recommended.model, 'qwen4:35b-a3b');
  assert.match(res.recommended.reason, /đang nóng trên VRAM/);
});

test('OvernightEvolver includes chaosResult in cycle & morning report markdown', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ov-chaos-'));
  try {
    const ev = new OvernightEvolver({
      dataDir: tmp,
      getHostState: () => 'IDLE',
      runRegressionTestsFn: async () => ({ ok: true, total: 10, pass: 10, fail: 0, durationMs: 50 }),
      runChaosSuiteFn: async () => ({ ok: true, passed: 7, total: 7, scorePct: 100, scenarios: [] })
    });
    const out = await ev.runCycle({ reason: 'test' });
    assert.equal(out.cycle.ok, true);
    assert.equal(out.cycle.chaosResult.scorePct, 100);
    const report = ev.buildMorningReport();
    assert.match(report.markdown, /Chaos self-test 7 kịch bản: \*\*7\/7 PASS \(100%\)\*\*/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('server.mjs wires SwarmChaosTester endpoints and /api/ps hot model reuse', () => {
  const src = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  assert.match(src, /new SwarmChaosTester\(/);
  assert.match(src, /pathname === '\/api\/evolve\/chaos\/status'/);
  assert.match(src, /pathname === '\/api\/evolve\/chaos\/run'/);
  assert.match(src, /\/api\/ps/);
});
