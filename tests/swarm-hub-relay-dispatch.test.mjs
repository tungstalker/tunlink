import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMapReduceEnabled } from '../src/task-decomposer.mjs';
import { pickBalancedNodeForTask } from '../src/capability-routing.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

test('isMapReduceEnabled defaults to true and respects TUNLINK_MAP_REDUCE=0', () => {
  const prev = process.env.TUNLINK_MAP_REDUCE;
  try {
    delete process.env.TUNLINK_MAP_REDUCE;
    assert.equal(isMapReduceEnabled(), true);
    process.env.TUNLINK_MAP_REDUCE = '0';
    assert.equal(isMapReduceEnabled(), false);
  } finally {
    if (prev === undefined) delete process.env.TUNLINK_MAP_REDUCE;
    else process.env.TUNLINK_MAP_REDUCE = prev;
  }
});

test('pickBalancedNodeForTask uses warmBonus and EWMA latency tie-breaking on equal active counts', () => {
  const nodes = [
    { nodeId: 'a-slow', nodeName: 'SlowLight', online: true, ollamaAvailable: true, vramGb: 4, ramGb: 16, models: ['qwen2.5:3b'] },
    { nodeId: 'b-fast', nodeName: 'FastLight', online: true, ollamaAvailable: true, vramGb: 4, ramGb: 16, models: ['qwen2.5:3b'], loadedModels: [{ name: 'qwen2.5:3b' }] }
  ];
  const pick = pickBalancedNodeForTask(
    nodes,
    { instruction: 'hello', explicitWeight: 'light' },
    { roundRobinState: { lightCursor: 0 }, ewmaLatencyByNode: { 'a-slow': 8000, 'b-fast': 1200 } }
  );
  assert.equal(pick.node.nodeId, 'b-fast');
});

test('SwarmOrchestrator._callNodeAiCore transparently forwards viaHub peer through hubNodeId', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-relay-'));
  const origFetch = globalThis.fetch;
  try {
    let seenUrl = '';
    let seenBody = null;
    globalThis.fetch = async (url, opts) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(opts.body || '{}'));
      return new Response(JSON.stringify({ ok: true, reply: 'RELAY_PONG', nodeId: 'node-relay', nodeName: 'RelayPC' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'self-node', nodeName: 'Self' }),
      resolveTarget: (id) => {
        if (id === 'hub-1') return { isSelf: false, baseUrl: 'http://hub.local:48788', peer: { token: 't' }, node: { nodeId: 'hub-1', nodeName: 'Hub1', online: true } };
        return null;
      }
    });
    sw.getKnownPeer = (id) => id === 'node-relay' ? { nodeId: 'node-relay', nodeName: 'RelayPC', viaHub: true, hubNodeId: 'hub-1' } : null;
    const res = await sw._callNodeAiCore({ targetNodeId: 'node-relay', engine: 'local-ai', prompt: 'ping' });
    assert.equal(res.reply, 'RELAY_PONG');
    assert.equal(res.relayedViaHub, 'hub-1');
    assert.equal(seenUrl, 'http://hub.local:48788/api/ai-bus/ask');
    assert.equal(seenBody.targetNodeId, 'node-relay');
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('computeNormalizedNodeLoad and shouldRebalanceSwarmLoad enforce hysteresis and bounded moves', async () => {
  const { computeNormalizedNodeLoad, shouldRebalanceSwarmLoad } = await import('../src/capability-routing.mjs');
  const heavy = computeNormalizedNodeLoad({ activeCount: 2, avgLatencyMs: 2000, vramGb: 24, swarmTier: 'heavy' });
  const light = computeNormalizedNodeLoad({ activeCount: 2, avgLatencyMs: 6000, vramGb: 4, swarmTier: 'light' });
  assert.ok(light.load > heavy.load, 'light saturated node must have higher normalized load than heavy node');

  const now = 100000;
  const nodes = [
    { nodeId: 'n-busy', nodeName: 'BusyLight', online: true, ollamaAvailable: true, vramGb: 4, ramGb: 16, activeCount: 3, avgLatencyMs: 6000 },
    { nodeId: 'n-idle', nodeName: 'IdleHeavy', online: true, ollamaAvailable: true, vramGb: 24, ramGb: 64, activeCount: 0, avgLatencyMs: 1000 }
  ];
  const cooled = shouldRebalanceSwarmLoad(nodes, { lastRebalanceAt: now - 5000, cooldownMs: 15000, nowMs: now });
  assert.equal(cooled.shouldRebalance, false);
  assert.match(cooled.reason, /cooldown/);

  const trigger = shouldRebalanceSwarmLoad(nodes, { lastRebalanceAt: now - 20000, cooldownMs: 15000, nowMs: now, maxMoves: 2 });
  assert.equal(trigger.shouldRebalance, true);
  assert.equal(trigger.donorNodeId, 'n-busy');
  assert.equal(trigger.receiverNodeId, 'n-idle');
  assert.ok(trigger.maxMoves >= 1 && trigger.maxMoves <= 2);

  const balanced = shouldRebalanceSwarmLoad([
    { nodeId: 'a', online: true, ollamaAvailable: true, vramGb: 4, activeCount: 0 },
    { nodeId: 'b', online: true, ollamaAvailable: true, vramGb: 4, activeCount: 0 }
  ]);
  assert.equal(balanced.shouldRebalance, false);
});

test('server /api/ai-bus/telemetry exposes nodeLoads and rebalanceAdvice', () => {
  const srv = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.match(srv, /computeNormalizedNodeLoad/);
  assert.match(srv, /shouldRebalanceSwarmLoad/);
  assert.match(srv, /nodeLoads:\s*enrichedNodes,\s*rebalanceAdvice/);
});

test('idle nodes report load 0 and no false rebalance despite high historical latency', async () => {
  const { computeNormalizedNodeLoad, shouldRebalanceSwarmLoad } = await import('../src/capability-routing.mjs');
  const idleSlow = computeNormalizedNodeLoad({ activeCount: 0, avgLatencyMs: 15000, queueDepth: 0, vramGb: 4, swarmTier: 'light' });
  assert.equal(idleSlow.load, 0);
  assert.equal(idleSlow.rawLoad, 0);

  const advice = shouldRebalanceSwarmLoad([
    { nodeId: 'n1', nodeName: 'Light', online: true, ollamaAvailable: true, vramGb: 4, activeCount: 0, avgLatencyMs: 18000 },
    { nodeId: 'n2', nodeName: 'Heavy', online: true, ollamaAvailable: true, vramGb: 24, activeCount: 0, avgLatencyMs: 22000 }
  ]);
  assert.equal(advice.shouldRebalance, false);
  assert.match(advice.reason, /rảnh/);
});

test('runParallelFanOut fails over failed subtask to healthy peer node', async () => {
  const { SwarmOrchestrator } = await import('../src/swarm.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-fanout-fb-'));
  try {
    const calls = [];
    const fakeOrch = Object.create(SwarmOrchestrator.prototype);
    fakeOrch.getConfig = () => ({ nodeId: 'node-heavy' });
    fakeOrch.getLinkedNodes = async () => ([
      {
        nodeId: 'node-light',
        nodeName: 'LightNode',
        online: true,
        ollama: { available: true, models: ['qwen2.5:3b'] },
        gpu: { gpus: [{ name: 'GTX 1050', vramGb: 4 }] },
        ram: { totalGb: 16 },
        activeModel: 'qwen2.5:3b',
        models: ['qwen2.5:3b']
      },
      {
        nodeId: 'node-heavy',
        nodeName: 'HeavyNode',
        online: true,
        ollama: { available: true, models: ['qwen2.5-coder:7b'] },
        gpu: { gpus: [{ name: 'RTX 3080', vramGb: 24 }] },
        ram: { totalGb: 64 },
        activeModel: 'qwen2.5-coder:7b',
        models: ['qwen2.5-coder:7b']
      }
    ]);
    fakeOrch.activeWorkByNode = new Map();
    fakeOrch.roundRobinState = new Map();
    fakeOrch.nodeGpuQueue = { run: async (_id, _lim, fn) => fn() };
    fakeOrch.engineSlots = { run: async (_opts, fn) => fn({ waitedMs: 0 }) };
    fakeOrch.dispatchLogPath = path.join(tmp, 'dispatch.jsonl');
    fakeOrch.postBusMessage = () => {};
    fakeOrch.callNodeAi = async ({ targetNodeId, model, prompt }) => {
      calls.push({ targetNodeId, model, prompt });
      if (targetNodeId === 'node-light') {
        throw new Error('ECONNRESET peer dropped');
      }
      return { ok: true, nodeId: targetNodeId, nodeName: 'HeavyNode', model, reply: `handled:${prompt}` };
    };

    const res = await fakeOrch.runParallelFanOut({
      rootTaskId: 'fb-test-1',
      subtasks: [
        { id: 's-light', title: 'Light audit', weight: 'light', prompt: 'short task' },
        { id: 's-heavy', title: 'Heavy audit', weight: 'heavy', prompt: 'deep task' }
      ],
      from: 'Tester'
    });
    assert.equal(res.ok, true);
    assert.equal(res.subtaskCount, 2);
    assert.equal(res.succeededCount, 2);
    assert.equal(res.failedCount, 0);
    assert.equal(res.failoverCount, 1);
    const sLight = res.results.find((r) => r.subtask_id === 's-light');
    assert.equal(sLight.ok, true);
    assert.equal(sLight.failoverFrom, 'LightNode');
    assert.equal(sLight.node_id, 'node-heavy');
    assert.equal(calls.filter((c) => c.targetNodeId === 'node-light').length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('recordDispatchTelemetry rotates dispatch log atomically when exceeding maxBytes', async () => {
  const { SwarmOrchestrator } = await import('../src/swarm.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-log-rot-'));
  try {
    const fakeOrch = Object.create(SwarmOrchestrator.prototype);
    fakeOrch.dispatchLogPath = path.join(tmp, 'dispatch.jsonl');
    for (let i = 0; i < 30; i += 1) {
      fakeOrch.recordDispatchTelemetry(
        { root_task_id: `r-${i}`, subtask_id: `s-${i}`, node_id: 'n1', node_name: 'pc', model: 'qwen', weight: 'light', duration_ms: 100 + i, tokens: 10, ok: true },
        { maxBytes: 1024, keepLines: 10 }
      );
    }
    const lines = fs.readFileSync(fakeOrch.dispatchLogPath, 'utf8').trim().split('\n').filter(Boolean);
    assert.ok(lines.length <= 12, `Expected rotated lines <= 12, got ${lines.length}`);
    const parsed = lines.map((l) => JSON.parse(l));
    assert.equal(parsed[parsed.length - 1].subtask_id, 's-29');
    assert.equal(fs.existsSync(`${fakeOrch.dispatchLogPath}.tmp`), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('isNodeInSwarm supports opt-in includeKnownPeers without changing default ACL behavior', async () => {
  const { isNodeInSwarm } = await import('../src/swarm-membership.mjs');
  const cfg = {
    nodeId: 'self-1',
    trustedPeers: { 'hub-1': { nodeId: 'hub-1', swarmIds: ['swarm-hub-1'] } },
    swarms: {
      'swarm-hub-1': {
        swarmId: 'swarm-hub-1',
        role: 'member',
        hubNodeId: 'hub-1',
        knownPeers: {
          'node-sibling': { nodeId: 'node-sibling', nodeName: 'DESKTOP-NNDGK3C', online: true }
        }
      }
    }
  };
  assert.equal(isNodeInSwarm(cfg, 'node-sibling', 'swarm-hub-1'), false);
  assert.equal(isNodeInSwarm(cfg, 'node-sibling', 'swarm-hub-1', { includeKnownPeers: true }), true);
  assert.equal(isNodeInSwarm(cfg, 'unknown-node', 'swarm-hub-1', { includeKnownPeers: true }), false);
});

test('SwarmOrchestrator runParallelFanOut includes viaHub sibling, honors tier/targetNodeId, and respects noRelay', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-relay-3n-'));
  const origFetch = globalThis.fetch;
  try {
    let relayCalls = 0;
    globalThis.fetch = async (url, opts) => {
      relayCalls += 1;
      const body = JSON.parse(String(opts.body || '{}'));
      assert.equal(String(url), 'http://hub.local:48788/api/ai-bus/ask');
      assert.equal(body.noRelay, true);
      assert.equal(body.targetNodeId, 'node-nndgk3c');
      return new Response(JSON.stringify({ ok: true, reply: 'PONG_NNDGK3C', nodeId: 'node-nndgk3c', nodeName: 'DESKTOP-NNDGK3C' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const sw = new SwarmOrchestrator({
      dataDir: tmp,
      getConfig: () => ({
        nodeId: 'node-heavy',
        nodeName: 'tun-ubun-3080',
        activeSwarmId: 'swarm-hub-1',
        trustedPeers: { 'hub-1': { nodeId: 'hub-1', swarmIds: ['swarm-hub-1'] } },
        swarms: {
          'swarm-hub-1': {
            swarmId: 'swarm-hub-1',
            role: 'member',
            hubNodeId: 'hub-1',
            knownPeers: {
              'node-nndgk3c': { nodeId: 'node-nndgk3c', nodeName: 'DESKTOP-NNDGK3C', online: true }
            }
          }
        }
      }),
      getLinkedNodes: async () => [
        { nodeId: 'node-heavy', nodeName: 'tun-ubun-3080', isSelf: true, online: true, ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }, gpu: { name: 'RTX 3080', vramGb: 24 }, ram: { totalGb: 62 } },
        { nodeId: 'hub-1', nodeName: 'tungstalker-ubuntu24', online: true, ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] }, gpu: { name: 'GTX 1050', vramGb: 4 }, ram: { totalGb: 11 } },
        { nodeId: 'node-nndgk3c', nodeName: 'DESKTOP-NNDGK3C', online: true, viaHub: true, hubNodeId: 'hub-1', routeType: 'hub-relay', ollama: { available: true, models: [{ name: 'qwen3.5:4b' }] }, gpu: { name: 'GPU', vramGb: 8 }, ram: { totalGb: 16 } }
      ],
      getKnownPeer: (id) => id === 'node-nndgk3c' ? { nodeId: 'node-nndgk3c', nodeName: 'DESKTOP-NNDGK3C', viaHub: true, hubNodeId: 'hub-1' } : null,
      resolveTarget: (id) => id === 'hub-1' ? { isSelf: false, baseUrl: 'http://hub.local:48788', peer: { token: 't' }, node: { nodeId: 'hub-1', nodeName: 'tungstalker-ubuntu24', online: true } } : null
    });

    await assert.rejects(
      () => sw._callNodeAiCore({ targetNodeId: 'node-nndgk3c', engine: 'local-ai', prompt: 'ping', noRelay: true }),
      /Không tìm thấy máy AI/
    );
    assert.equal(relayCalls, 0);

    sw.callNodeAi = async (args) => {
      if (args.targetNodeId === 'node-nndgk3c') return sw._callNodeAiCore(args);
      return { ok: true, nodeId: args.targetNodeId, nodeName: args.targetNodeId, model: args.model, reply: 'OK' };
    };
    const out = await sw.runParallelFanOut({
      rootTaskId: 'fan-3n',
      swarmId: 'swarm-hub-1',
      subtasks: [
        { id: 's1', title: 'Win sibling', tier: 'light', targetNodeId: 'node-nndgk3c', prompt: 'ping win' },
        { id: 's2', title: 'Heavy', weight: 'heavy', targetNodeId: 'node-heavy', prompt: 'deep work' }
      ]
    });
    assert.equal(out.succeededCount, 2);
    assert.equal(relayCalls, 1);
    const s1 = out.results.find((r) => r.subtask_id === 's1');
    assert.equal(s1.node_id, 'node-nndgk3c');
    assert.match(s1.routingReason, /targetNodeId/);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('server.mjs wires getKnownPeer, includeHubSiblings, and local-AI-only swarm-peer-relay guard', () => {
  const srv = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.match(srv, /getKnownPeer:\s*\(id\)\s*=>\s*findKnownHubPeer\(id\)/);
  assert.match(srv, /getLinkedNodes\(\{\s*includeHubSiblings:\s*true/);
  assert.match(srv, /authMethod:\s*'swarm-peer-relay'/);
  assert.match(srv, /Hub-relay chỉ cho phép Local AI engine/);
});

test('filterFallbackRoster skips dead Hub and siblings on network errors and prefers direct nodes', async () => {
  const { filterFallbackRoster } = await import('../src/swarm.mjs');
  const hubA = { nodeId: 'hub-a', nodeName: 'HubA', online: true, viaHub: false, hubNodeId: '' };
  const sibA1 = { nodeId: 'sib-a1', nodeName: 'WinA1', online: true, viaHub: true, hubNodeId: 'hub-a' };
  const sibA2 = { nodeId: 'sib-a2', nodeName: 'WinA2', online: true, viaHub: true, hubNodeId: 'hub-a' };
  const sibB1 = { nodeId: 'sib-b1', nodeName: 'WinB1', online: true, viaHub: true, hubNodeId: 'hub-b' };
  const lan1 = { nodeId: 'lan-1', nodeName: 'Lan1', online: true, viaHub: false, hubNodeId: '' };
  const roster = [hubA, sibA1, sibA2, sibB1, lan1];

  // 1. viaHub node fails with Hub-relay HTTP 503 -> drops hubA & sibA2, prefers lan1 over sibB1
  const f1 = filterFallbackRoster(roster, sibA1, 'Hub-relay HTTP 503');
  assert.deepEqual(f1.map((n) => n.nodeId), ['lan-1']);

  // 2. hubA itself fails with ETIMEDOUT -> drops sibA1 & sibA2 behind hubA, prefers lan1 over sibB1
  const f2 = filterFallbackRoster(roster, hubA, 'ETIMEDOUT connecting to hub-a');
  assert.deepEqual(f2.map((n) => n.nodeId), ['lan-1']);

  // 3. Non-network 400 error -> keeps other healthy nodes on hubA
  const f3 = filterFallbackRoster(roster, sibA1, 'HTTP 400 Bad Request: invalid model');
  assert.ok(f3.some((n) => n.nodeId === 'hub-a'));
  assert.ok(f3.some((n) => n.nodeId === 'sib-a2'));
});

test('callOllamaChat forwards normalized keep_alive (default/explicit/numeric)', async () => {
  const { callOllamaChat } = await import('../src/executor.mjs');
  const origFetch = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (_url, opts) => {
      seen.push(JSON.parse(String(opts.body || '{}')));
      const ndjson = JSON.stringify({ message: { content: 'ok' }, done: true }) + '\n';
      return new Response(ndjson, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
    };
    await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen2.5:3b', [{ role: 'user', content: 'hi' }], { keepAlive: '15m' });
    await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen2.5:3b', [{ role: 'user', content: 'hi' }], { keepAlive: '0' });
    await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen2.5:3b', [{ role: 'user', content: 'hi' }], { keepAlive: '-1' });
    await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen2.5:3b', [{ role: 'user', content: 'hi' }], {});
    assert.equal(seen[0].keep_alive, '15m');
    assert.equal(seen[1].keep_alive, 0);
    assert.equal(seen[2].keep_alive, -1);
    assert.equal('keep_alive' in seen[3], false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('MeshDiscovery.syncAll coalesces concurrent calls and probePeerProfile guards secret & cancels body', async () => {
  const { MeshDiscovery } = await import('../src/discovery.mjs');
  const d = Object.create(MeshDiscovery.prototype);
  let trustedRuns = 0;
  let manualRuns = 0;
  d.pollTrustedPeers = async () => {
    trustedRuns += 1;
    await new Promise((r) => setTimeout(r, 25));
    throw new Error('simulated poll error');
  };
  d.pollManualPeers = async () => {
    manualRuns += 1;
    await new Promise((r) => setTimeout(r, 25));
  };
  await Promise.all([d.syncAll(), d.syncAll()]);
  assert.equal(trustedRuns, 1);
  assert.equal(manualRuns, 1);
  assert.equal(d._syncInFlight, null);

  const origFetch = globalThis.fetch;
  try {
    let fetchCalls = 0;
    let cancels = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return {
        status: fetchCalls === 1 ? 500 : 200,
        ok: fetchCalls !== 1,
        headers: { get: () => 'bad-proof' },
        body: { cancel: async () => { cancels += 1; } },
        json: async () => ({})
      };
    };
    const noSecret = await d.probePeerProfile('http://peer.local:48788', {}, 'self-1');
    assert.equal(noSecret.status, 'offline');
    assert.equal(fetchCalls, 0);

    const errRes = await d.probePeerProfile('http://peer.local:48788', { sharedSecret: 'sec' }, 'self-1');
    assert.equal(errRes.status, 'error');
    const badProof = await d.probePeerProfile('http://peer.local:48788', { sharedSecret: 'sec' }, 'self-1');
    assert.equal(badProof.status, 'invalid-proof');
    assert.equal(cancels, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('isThinkingCapableOllamaModel detects reasoning models accurately', async () => {
  const { isThinkingCapableOllamaModel } = await import('../src/executor.mjs');
  assert.equal(isThinkingCapableOllamaModel('qwen3.5:4b'), true);
  assert.equal(isThinkingCapableOllamaModel('qwen4:35b-a3b'), true);
  assert.equal(isThinkingCapableOllamaModel('hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS'), true);
  assert.equal(isThinkingCapableOllamaModel('deepseek-r1:8b'), true);
  assert.equal(isThinkingCapableOllamaModel('qwq:32b'), true);
  assert.equal(isThinkingCapableOllamaModel('qwen2.5-coder:7b'), false);
  assert.equal(isThinkingCapableOllamaModel('llama3.2:3b'), false);
  assert.equal(isThinkingCapableOllamaModel(''), false);
});

test('callOllamaChat threads think flag for reasoning models and retries once without think on HTTP 400', async () => {
  const { callOllamaChat } = await import('../src/executor.mjs');
  const origFetch = globalThis.fetch;
  try {
    const sentBodies = [];
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(String(opts.body || '{}'));
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return new Response(JSON.stringify({ message: { content: 'FAST_OK' }, done_reason: 'stop' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (sentBodies.length === 2) {
        return new Response(JSON.stringify({ message: { content: 'PLAIN_OK' }, done_reason: 'stop' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (sentBodies.length === 3) {
        return new Response('model does not support thinking', { status: 400 });
      }
      return new Response(JSON.stringify({ message: { content: 'RETRY_OK' }, done_reason: 'stop' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const r1 = await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen3.5:4b', [{ role: 'user', content: 'hi' }], { think: false });
    assert.equal(r1, 'FAST_OK');
    assert.equal(sentBodies[0].think, false);

    const r2 = await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen2.5-coder:7b', [{ role: 'user', content: 'hi' }], { think: false });
    assert.equal(r2, 'PLAIN_OK');
    assert.equal('think' in sentBodies[1], false);

    const r3 = await callOllamaChat('http://127.0.0.1:11434/api/chat', null, 'qwen3.5:4b', [{ role: 'user', content: 'hi' }], { think: false });
    assert.equal(r3, 'RETRY_OK');
    assert.equal(sentBodies[2].think, false);
    assert.equal('think' in sentBodies[3], false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('runParallelFanOut honors explicit subtask.model and threads think flag through callNodeAi and hub-relay', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-fanout-model-'));
  const origFetch = globalThis.fetch;
  try {
    const calls = [];
    const fakeOrch = Object.create(SwarmOrchestrator.prototype);
    fakeOrch.getConfig = () => ({ nodeId: 'node-heavy' });
    fakeOrch.getLinkedNodes = async () => ([
      {
        nodeId: 'node-heavy',
        nodeName: 'HeavyNode',
        online: true,
        ollama: { available: true, models: ['qwen4:35b-a3b', 'qwen2.5-coder:7b'] },
        gpu: { gpus: [{ name: 'RTX 3080', vramGb: 24 }] },
        ram: { totalGb: 64 },
        activeModel: 'qwen4:35b-a3b',
        models: ['qwen4:35b-a3b', 'qwen2.5-coder:7b']
      }
    ]);
    fakeOrch.activeWorkByNode = new Map();
    fakeOrch.roundRobinState = new Map();
    fakeOrch.nodeGpuQueue = { run: async (_id, _lim, fn) => fn() };
    fakeOrch.engineSlots = { run: async (_opts, fn) => fn({ waitedMs: 0 }) };
    fakeOrch.dispatchLogPath = path.join(tmp, 'dispatch.jsonl');
    fakeOrch.postBusMessage = () => {};
    fakeOrch.callNodeAi = async ({ targetNodeId, model, think }) => {
      calls.push({ targetNodeId, model, think });
      return { ok: true, nodeId: targetNodeId, nodeName: 'HeavyNode', model, reply: 'OK' };
    };

    const res = await fakeOrch.runParallelFanOut({
      rootTaskId: 'model-pin-test',
      subtasks: [
        { id: 's1', targetNodeId: 'node-heavy', model: 'qwen2.5-coder:7b', think: false, prompt: 'code audit' },
        { id: 's2', targetNodeId: 'node-heavy', model: 'nonexistent:99b', prompt: 'fallback model' }
      ],
      from: 'Tester'
    });
    assert.equal(res.succeededCount, 2);
    assert.equal(calls.find((c) => c.model === 'qwen2.5-coder:7b')?.think, false);
    assert.equal(calls.some((c) => c.model === 'qwen4:35b-a3b'), true);

    let relayedBody = null;
    globalThis.fetch = async (_url, opts) => {
      relayedBody = JSON.parse(String(opts.body || '{}'));
      return new Response(JSON.stringify({ ok: true, reply: 'PONG', nodeId: 'node-relay', nodeName: 'RelayPC' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'self-node', nodeName: 'Self' }),
      resolveTarget: (id) => id === 'hub-1'
        ? { isSelf: false, baseUrl: 'http://hub.local:48788', peer: { token: 't' }, node: { nodeId: 'hub-1', nodeName: 'Hub1', online: true } }
        : null
    });
    sw.getKnownPeer = (id) => id === 'node-relay' ? { nodeId: 'node-relay', nodeName: 'RelayPC', viaHub: true, hubNodeId: 'hub-1' } : null;
    await sw._callNodeAiCore({ targetNodeId: 'node-relay', engine: 'local-ai', model: 'qwen3.5:4b', prompt: 'ping', think: false });
    assert.equal(relayedBody.think, false);
    assert.equal(relayedBody.model, 'qwen3.5:4b');
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SwarmOrchestrator marks CLI-to-External-API fallbacks with usedFallbackApi/cliLogs and avoids false CLI breaker success', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-cli-fb-'));
  try {
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'self-node', nodeName: 'Self' }),
      resolveTarget: (id) => id === 'n1'
        ? { isSelf: false, baseUrl: 'http://n1.local:48788', peer: { token: 't' }, node: { nodeId: 'n1', nodeName: 'PeerU24', online: true } }
        : null
    });
    sw.dispatchWorkerSubtask = async () => ({
      ok: true,
      engine: 'agy',
      model: 'Fallback API: OpenRouter (free)',
      usedFallbackApi: true,
      output: 'fallback-hi',
      logs: ['agy exited 1']
    });
    const res = await sw.callNodeAi({ targetNodeId: 'n1', engine: 'agy', prompt: 'hi' });
    assert.equal(res.usedFallbackApi, true);
    assert.deepEqual(res.cliLogs, ['agy exited 1']);
    const st = sw.breakers.state('node:n1:agy');
    assert.equal(st.successes, 0);
    assert.ok(st.failures >= 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
