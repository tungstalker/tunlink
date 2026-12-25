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
