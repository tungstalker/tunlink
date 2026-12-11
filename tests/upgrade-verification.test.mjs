// Upgrade verification tests for TunLink v5.20.0 architecture upgrade.
//
// Covers: capability routing, circuit breaker, zero-leak slots, task decomposer
// + map-reduce, dynamic telemetry scoring and the diagnostics payload.
//
// Run: node --test tests/upgrade-verification.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  inferNodeCapabilities,
  rankNodesForTask,
  selectCapabilityRoute
} from '../src/capability-routing.mjs';
import { CircuitBreakerRegistry } from '../src/circuit-breaker.mjs';
import { ZeroLeakSlotManager } from '../src/slot-manager.mjs';
import {
  decomposeTask,
  isDecomposable,
  runMapReduce,
  splitInstruction
} from '../src/task-decomposer.mjs';
import { TelemetryStore, computeTelemetryScore } from '../src/telemetry-scoring.mjs';
import { WarmPool } from '../src/warm-pool.mjs';
import { buildClusterDiagnostics } from '../src/cluster-diagnostics.mjs';
import { selectSmartComputeStrategy } from '../src/autonomous-router.mjs';

const GPU_NODE = {
  nodeId: 'node-gpu',
  nodeName: 'tun-ubun-3080',
  platform: 'linux',
  deviceType: 'desktop',
  vramGb: 24,
  ramGb: 64,
  ollamaAvailable: true,
  models: ['qwen2.5-coder:14b', 'qwen2.5-vl:7b'],
  activeModel: 'qwen2.5-coder:14b',
  clis: ['claude'],
  engines: ['local-ai', 'external-api'],
  preferredLocalEngine: 'auto'
};

const LIGHT_NODE = {
  nodeId: 'node-thinkpad',
  nodeName: 'ThinkPad-X1',
  platform: 'linux',
  deviceType: 'desktop',
  vramGb: 4,
  ramGb: 16,
  ollamaAvailable: true,
  models: ['qwen2.5:1.5b'],
  activeModel: 'qwen2.5:1.5b',
  clis: [],
  engines: ['local-ai'],
  preferredLocalEngine: 'auto'
};

const THIN_NODE = {
  nodeId: 'node-vps',
  nodeName: 'VPS-gateway',
  platform: 'linux',
  deviceType: 'desktop',
  vramGb: 0,
  ramGb: 2,
  ollamaAvailable: false,
  models: [],
  clis: [],
  engines: ['external-api']
};

test('capability routing: heavy coding task lands on the GPU node', () => {
  const ranked = rankNodesForTask([LIGHT_NODE, THIN_NODE, GPU_NODE], {
    instruction: 'refactor toàn bộ dự án, sửa lỗi kiến trúc và tối ưu code',
    heavyScore: 90,
    category: 'coding'
  });
  assert.ok(ranked.length >= 1);
  assert.equal(ranked[0].nodeId, 'node-gpu');
  assert.equal(ranked[0].tier, 'gpu-heavy');
  assert.equal(ranked[0].isLocalGPU, true);
  assert.ok(ranked[0].capabilities.includes('coding'));
});

test('capability routing: light chat prefers the secondary node over the big GPU', () => {
  const best = selectCapabilityRoute([GPU_NODE, LIGHT_NODE], {
    instruction: 'chào bạn, hôm nay thế nào?',
    heavyScore: 5,
    category: 'fast_chat'
  });
  assert.ok(best);
  assert.equal(best.nodeId, 'node-thinkpad');
});

test('capability routing: vision task excludes nodes without a vision model', () => {
  const ranked = rankNodesForTask([LIGHT_NODE, GPU_NODE], {
    instruction: 'đọc ảnh screenshot này và nhận diện ảnh giúp tôi',
    category: 'vision',
    needsVision: true
  });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].nodeId, 'node-gpu');
  assert.ok(ranked[0].capabilities.includes('vision'));
});

test('capability routing: open circuit breaker removes a node from candidates', () => {
  let now = 1000;
  const cb = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 5000, now: () => now });
  cb.failure('node:node-gpu:local-ai', { error: 'timeout' });
  assert.equal(cb.state('node:node-gpu:local-ai').state, 'open');

  const soloGpu = { ...GPU_NODE, clis: [], engines: ['local-ai'] };
  const ranked = rankNodesForTask([soloGpu, LIGHT_NODE], {
    instruction: 'phân tích sâu kiến trúc hệ thống',
    heavyScore: 80,
    category: 'reasoning',
    breakers: cb,
    nowMs: now
  });
  assert.ok(ranked.every((n) => n.nodeId !== 'node-gpu'));
  assert.equal(ranked[0].nodeId, 'node-thinkpad');

  now += 6000;
  const after = rankNodesForTask([soloGpu], {
    instruction: 'phân tích sâu kiến trúc hệ thống',
    heavyScore: 80,
    category: 'reasoning',
    breakers: cb,
    nowMs: now
  });
  assert.equal(after.length, 1);
  assert.equal(after[0].nodeId, 'node-gpu');
});

test('inferNodeCapabilities tags tier, maxContext and isLocalGPU', () => {
  const cap = inferNodeCapabilities(GPU_NODE);
  assert.equal(cap.tier, 'gpu-heavy');
  assert.equal(cap.isLocalGPU, true);
  assert.ok(cap.maxContext >= 16384);
  assert.ok(cap.capabilities.includes('local-llm'));
});

test('circuit breaker: opens after failures, blocks, half-opens and recovers', () => {
  let now = 0;
  const cb = new CircuitBreakerRegistry({ failureThreshold: 2, cooldownMs: 1000, now: () => now });
  assert.equal(cb.allow('api:a'), true);
  cb.failure('api:a', { error: 'HTTP 500' });
  assert.equal(cb.state('api:a').state, 'closed');
  cb.failure('api:a', { error: 'HTTP 500' });
  assert.equal(cb.state('api:a').state, 'open');
  assert.equal(cb.allow('api:a'), false);
  assert.equal(cb.allow('api:a'), false);
  assert.equal(cb.state('api:a').rejections, 2);

  now = 1001;
  assert.equal(cb.state('api:a').state, 'half_open');
  assert.equal(cb.allow('api:a'), true, 'first half-open probe allowed');
  assert.equal(cb.allow('api:a'), false, 'second probe blocked while first is in flight');
  cb.success('api:a');
  assert.equal(cb.state('api:a').state, 'closed');
  assert.equal(cb.state('api:a').failures, 0);
  assert.equal(cb.allow('api:a'), true);
});

test('circuit breaker: 429 opens immediately and respects cooldown', () => {
  let now = 5000;
  const cb = new CircuitBreakerRegistry({ failureThreshold: 5, cooldownMs: 30000, now: () => now });
  cb.failure('cli:claude:acc-1', { rateLimit: true, cooldownMs: 20000, error: '429 Too Many Requests' });
  const st = cb.state('cli:claude:acc-1');
  assert.equal(st.state, 'open');
  assert.equal(st.cooldownSecLeft, 20);
  assert.equal(cb.allow('cli:claude:acc-1'), false);
  now += 20001;
  assert.equal(cb.allow('cli:claude:acc-1'), true);
});

test('circuit breaker: a failed half-open probe re-opens with a longer cooldown', () => {
  let now = 0;
  const cb = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1000, now: () => now });
  cb.failure('node:a:local-ai');
  const firstCooldown = cb.state('node:a:local-ai').cooldownMs;
  now = firstCooldown + 1;
  assert.equal(cb.allow('node:a:local-ai'), true);
  cb.failure('node:a:local-ai');
  const second = cb.state('node:a:local-ai');
  assert.equal(second.state, 'open');
  assert.ok(second.cooldownMs > firstCooldown);
});

test('slot manager: concurrency stays bounded and every slot is released', async () => {
  const slots = new ZeroLeakSlotManager({ limit: 2, name: 'test', autoStartCleaner: false });
  let running = 0;
  let maxRunning = 0;
  const jobs = Array.from({ length: 6 }, (_, i) => slots.run(async () => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 15));
    running -= 1;
    return i;
  }));
  const results = await Promise.all(jobs);
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5]);
  assert.ok(maxRunning <= 2, `max concurrency ${maxRunning} must be <= 2`);
  assert.equal(slots.stats.active, 0);
  assert.equal(slots.stats.pending, 0);
  assert.equal(slots.stats.totalAcquired, 6);
  assert.equal(slots.stats.totalReleased, 6);
});

test('slot manager: a throwing task still releases its slot', async () => {
  const slots = new ZeroLeakSlotManager({ limit: 1, name: 'throw-test', autoStartCleaner: false });
  await assert.rejects(slots.run(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(slots.stats.active, 0);
  const ok = await slots.run(async () => 'next');
  assert.equal(ok, 'next');
});

test('slot manager: task timeout releases the slot', async () => {
  const slots = new ZeroLeakSlotManager({ limit: 1, name: 'timeout-test', autoStartCleaner: false });
  await assert.rejects(
    slots.run(() => new Promise((r) => setTimeout(r, 100)), { timeoutMs: 20 }),
    (err) => err.code === 'SLOT_TIMEOUT'
  );
  assert.equal(slots.stats.active, 0);
  assert.equal(slots.stats.totalTimedOut, 1);
});

test('slot manager: orphan cleaner reclaims a lease that stopped heartbeating', async () => {
  let now = 0;
  const reaped = [];
  const slots = new ZeroLeakSlotManager({
    limit: 1,
    name: 'orphan-test',
    leaseTimeoutMs: 1000,
    autoStartCleaner: false,
    now: () => now,
    onOrphan: (info) => reaped.push(info)
  });
  const lease = await slots.acquire({ owner: 'dead-worker', ttlMs: 1000 });
  assert.equal(slots.stats.active, 1);
  now = 2500;
  assert.equal(slots.sweep(), 1);
  assert.equal(slots.stats.active, 0);
  assert.equal(slots.stats.orphansReaped, 1);
  assert.equal(reaped.length, 1);
  assert.equal(reaped[0].owner, 'dead-worker');
  lease.release();
  assert.equal(slots.stats.active, 0, 'double release is a no-op');
});

test('task decomposer: bullet list becomes independent parts', () => {
  const instruction = [
    'Hãy làm giúp tôi ba việc lớn sau đây cho dự án, cần chi tiết và đầy đủ:',
    '- Kiểm tra toàn bộ endpoint xác thực và liệt kê lỗ hổng bảo mật cần sửa ngay.',
    '- Tối ưu truy vấn cơ sở dữ liệu cho trang danh sách đơn hàng bị chậm hơn 2 giây.',
    '- Viết bộ test hồi quy cho luồng thanh toán và chạy lại toàn bộ suite.'
  ].join('\n');
  assert.equal(isDecomposable(instruction, { minChars: 100 }), true);
  const dec = decomposeTask(instruction, { maxParts: 4, minChars: 100 });
  assert.equal(dec.parts.length, 3);
  assert.ok(dec.parts.every((p) => p.role === 'map'));
  assert.ok(dec.parts.every((p) => p.instruction.includes(String(p.title).slice(0, 5)) || p.instruction.includes('PHẦN')));
  assert.equal(splitInstruction('quá ngắn').length, 0);
});

test('map-reduce: runs parts in parallel, preserves order and synthesizes', async () => {
  const tasks = Array.from({ length: 4 }, (_, i) => ({ id: `p${i + 1}`, title: `Phần ${i + 1}`, role: 'map' }));
  let running = 0;
  let maxRunning = 0;
  let synthesizedInput = null;
  const out = await runMapReduce({
    tasks,
    concurrency: 2,
    taskTimeoutMs: 2000,
    runTask: async (task) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 20));
      running -= 1;
      return `kết quả ${task.id}`;
    },
    synthesize: async ({ results, joined }) => {
      synthesizedInput = results;
      return `TỔNG: ${joined.length} ký tự từ ${results.length} phần`;
    }
  });
  assert.equal(out.ok, true);
  assert.equal(out.total, 4);
  assert.equal(out.succeeded, 4);
  assert.equal(out.failed, 0);
  assert.ok(maxRunning <= 2, `max parallel ${maxRunning} must be <= 2`);
  assert.deepEqual(out.results.map((r) => r.task.id), ['p1', 'p2', 'p3', 'p4']);
  assert.equal(synthesizedInput.length, 4);
  assert.match(out.summary, /^TỔNG:/);
  assert.equal(out.synthesisMode, 'synthesized');
  assert.equal(out.slots.active, 0);
  assert.equal(out.slots.totalReleased, 4);
});

test('map-reduce: one failed part does not break the others', async () => {
  const out = await runMapReduce({
    tasks: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }],
    concurrency: 2,
    runTask: async (task) => {
      if (task.id === 'b') throw new Error('worker died');
      return `ok-${task.id}`;
    }
  });
  assert.equal(out.ok, true);
  assert.equal(out.succeeded, 2);
  assert.equal(out.failed, 1);
  assert.equal(out.failures[0].id, 'b');
  assert.match(out.summary, /ok-a/);
  assert.match(out.summary, /ok-c/);
  assert.equal(out.synthesisMode, 'join');
});

test('telemetry: success raises the score, failures lower it, latency matters', () => {
  let now = 1000;
  const store = new TelemetryStore({ now: () => now, enabled: true });
  for (let i = 0; i < 5; i += 1) {
    store.record({ key: 'api:fast', ok: true, latencyMs: 300, tokens: 100 });
  }
  const fast = store.get('api:fast');
  assert.equal(fast.attempts, 5);
  assert.equal(fast.success, 5);
  assert.equal(fast.tokens, 500);
  assert.ok(fast.score >= 80, `fast score ${fast.score}`);

  for (let i = 0; i < 4; i += 1) {
    store.record({ key: 'api:slow', ok: false, latencyMs: 9000, error: 'HTTP 500' });
  }
  const slow = store.get('api:slow');
  assert.equal(slow.failures, 4);
  assert.ok(slow.score <= 45, `failed score ${slow.score}`);
  assert.ok(fast.score > slow.score);

  assert.ok(computeTelemetryScore({ attempts: 10, success: 10, avgLatencyMs: 200, lastUsedAtMs: now }, now) >
    computeTelemetryScore({ attempts: 10, success: 10, avgLatencyMs: 8000, lastUsedAtMs: now }, now));
});

test('telemetry: persists to disk and reloads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-tel-'));
  const file = path.join(dir, 'telemetry.json');
  try {
    const a = new TelemetryStore({ filePath: file, persistDebounceMs: 0 });
    a.record({ key: 'node:gpu:local-ai', ok: true, latencyMs: 500 });
    a.record({ key: 'node:gpu:local-ai', ok: false, latencyMs: 1200, error: 'timeout' });
    assert.equal(a.saveNow(), true);

    const b = new TelemetryStore({ filePath: file });
    const entry = b.get('node:gpu:local-ai');
    assert.ok(entry);
    assert.equal(entry.attempts, 2);
    assert.equal(entry.failures, 1);
    assert.equal(entry.lastError, 'timeout');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('warm pool: tracks warm peers and expires them', () => {
  let now = 0;
  const pool = new WarmPool({ ttlMs: 1000, now: () => now, enabled: true });
  pool.touch('node-a', { nodeName: 'A', latencyMs: 12 });
  assert.equal(pool.isWarm('node-a'), true);
  assert.equal(pool.snapshot().warmCount, 1);
  now = 1500;
  assert.equal(pool.isWarm('node-a'), false);
  pool.markCold('node-b', 'dead');
  assert.equal(pool.snapshot().entries.find((e) => e.key === 'node-b').warm, false);
});

test('diagnostics: reports nodes, capability tiers, slots, circuits and warm peers', () => {
  let now = 10000;
  const cb = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 60000, now: () => now });
  cb.failure('node:node-gpu:local-ai', { error: 'timeout' });
  const tel = new TelemetryStore({ now: () => now, enabled: true });
  tel.record({ key: 'node:node-thinkpad:local-ai', ok: true, latencyMs: 400 });
  const slots = new ZeroLeakSlotManager({ limit: 2, name: 'api', autoStartCleaner: false });
  const warm = new WarmPool({ now: () => now, enabled: true });
  warm.touch('node-thinkpad', { nodeName: 'ThinkPad-X1' });

  const report = buildClusterDiagnostics({
    nodes: [GPU_NODE, LIGHT_NODE],
    aiPool: { breakers: cb, telemetry: tel, apiCallSlots: slots },
    swarm: { warmPool: warm },
    nowMs: now
  });

  assert.equal(report.ok, true);
  assert.equal(report.summary.nodeCount, 2);
  assert.equal(report.summary.gpuNodeCount, 1);
  assert.ok(report.summary.openCircuits >= 1);
  assert.equal(report.summary.warmPeers, 1);
  assert.equal(report.nodes[0].nodeId, 'node-gpu');
  assert.equal(report.nodes[0].tier, 'gpu-heavy');
  assert.equal(report.nodes[0].circuit['local-ai'].state, 'open');
  assert.ok(Array.isArray(report.circuitBreakers));
  assert.ok(report.slots.api);
  assert.equal(report.telemetry.find((e) => e.key === 'node:node-thinkpad:local-ai').score > 0, true);
});

test('smart compute strategy: light chat -> secondary node, heavy refactor -> GPU node', () => {
  const gpu = {
    nodeId: 'node-gpu', nodeName: 'tun-ubun-3080', platform: 'linux', deviceType: 'desktop',
    vramGb: 24, ramGb: 64, ollamaAvailable: true, models: ['qwen2.5-coder:14b'],
    activeModel: 'qwen2.5-coder:14b', clis: [], engines: ['local-ai'],
    preferredLocalEngine: 'auto', isSelf: true, busy: false
  };
  const light = {
    nodeId: 'node-thinkpad', nodeName: 'ThinkPad-X1', platform: 'linux', deviceType: 'desktop',
    vramGb: 4, ramGb: 16, ollamaAvailable: true, models: ['qwen2.5:1.5b'],
    activeModel: 'qwen2.5:1.5b', clis: [], engines: ['local-ai'],
    preferredLocalEngine: 'auto', busy: false
  };
  const small = selectSmartComputeStrategy({ instruction: 'chào bạn, hôm nay thế nào?', roster: [gpu, light] });
  assert.equal(small.leadAi.nodeId, 'node-thinkpad');

  const heavy = selectSmartComputeStrategy({
    instruction: 'refactor toàn bộ dự án, kiến trúc lại toàn bộ mã nguồn, sửa lỗi và tối ưu hiệu năng toàn bộ repo',
    roster: [gpu, light]
  });
  assert.equal(heavy.leadAi.nodeId, 'node-gpu');
  assert.equal(heavy.leadAi.tier, 'gpu-heavy');
  assert.ok(heavy.leadAi.capabilities.includes('coding'));
});

test('capability inference reads nested gpu/ram/ollama fields from real node payloads', () => {
  const raw = {
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    platform: 'linux',
    deviceType: 'desktop',
    gpu: { vramGb: 12, count: 2, gpus: [{ vramGb: 12 }, { vramGb: 12 }] },
    ram: { totalGb: 64 },
    ollama: { available: true, models: [{ name: 'qwen2.5-coder:14b' }, { name: 'qwen2.5-vl:7b' }] },
    agents: { claude: { available: true } }
  };
  const cap = inferNodeCapabilities(raw);
  assert.equal(cap.vramGb, 24);
  assert.equal(cap.ramGb, 64);
  assert.equal(cap.tier, 'gpu-heavy');
  assert.equal(cap.isLocalGPU, true);
  assert.ok(cap.capabilities.includes('coding'));
  assert.ok(cap.capabilities.includes('vision'));
  assert.equal(cap.cliCount, 1);
});

test('diagnostics merges the enriched roster over raw linked nodes', () => {
  const raw = [{ nodeId: 'node-3080', nodeName: 'tun-ubun-3080', online: true }];
  const roster = [{
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    online: true,
    platform: 'linux',
    deviceType: 'desktop',
    vramGb: 24,
    ramGb: 64,
    ollamaAvailable: true,
    models: ['qwen2.5-coder:14b', 'qwen2.5-vl:7b'],
    clis: ['claude'],
    engines: ['local-ai']
  }];
  const report = buildClusterDiagnostics({ nodes: raw, roster, nowMs: Date.now() });
  assert.equal(report.nodes[0].tier, 'gpu-heavy');
  assert.equal(report.nodes[0].isLocalGPU, true);
  assert.equal(report.summary.gpuNodeCount, 1);
});
