import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VRAM_FIT_MAX_RATIO,
  SWARM_PEER_RELAY_ALLOWED_ENGINES,
  estimateModelSizeGb,
  checkModelVramFit,
  pickVramFittingModel,
  findAlternativeNodeForModel,
  unloadOllamaModelBestEffort
} from '../src/routing/index.mjs';
import { rankLocalFailoverNodes } from '../src/swarm-stability-guards.mjs';
import { pickBalancedNodeForTask } from '../src/capability-routing.mjs';
import { hydrateHubSiblingNode } from '../src/topology-sync.mjs';
import { callOllamaChat } from '../src/executor.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

test('VRAM-Fit Guard blocks 32.9 GB and 36.98 GB models on 24 GB VRAM node and picks qwen2.5-coder:7b', () => {
  assert.equal(VRAM_FIT_MAX_RATIO, 0.90);

  const fit32 = checkModelVramFit({
    model: { name: 'qwen4:35b-a3b', size: 32.9e9 },
    vramGb: 24
  });
  assert.equal(fit32.fits, false);
  assert.equal(fit32.limitGb, 21.6);
  assert.equal(fit32.reason, 'MODEL_EXCEEDS_VRAM_CAP');

  const fit37 = checkModelVramFit({
    model: { name: 'qwen4:35b-a3b', size: 36.98e9 },
    vramGb: 24
  });
  assert.equal(fit37.fits, false);
  assert.equal(fit37.estimatedGb, 36.98);
  assert.equal(fit37.limitGb, 21.6);

  const pick = pickVramFittingModel({
    models: [
      { name: 'qwen4:35b-a3b', size: 36.98e9 },
      { name: 'hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS', size: 33.13e9 },
      { name: 'qwen2.5-coder:7b', size: 4.68e9 }
    ],
    preferred: 'qwen4:35b-a3b',
    vramGb: 24
  });
  assert.equal(pick.fits, true);
  assert.equal(pick.model, 'qwen2.5-coder:7b');
  assert.equal(pick.skippedOversized.length, 2);
  assert.deepEqual(
    pick.skippedOversized.map((s) => s.name),
    ['qwen4:35b-a3b', 'hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ4_XS']
  );

  // Also works with string model names + modelSizes enrichment
  const pickEnriched = pickVramFittingModel({
    models: ['qwen4:35b-a3b', 'qwen2.5-coder:7b'],
    modelSizes: { 'qwen4:35b-a3b': 36.98, 'qwen2.5-coder:7b': 4.68 },
    vramGb: 24
  });
  assert.equal(pickEnriched.model, 'qwen2.5-coder:7b');
  assert.equal(pickEnriched.skippedOversized.length, 1);
});

test('Heuristic estimateModelSizeGb works from model name without byte metadata', () => {
  const ggufSize = estimateModelSizeGb('qwen4:35b-a3b');
  assert.ok(ggufSize > 21.6, `Expected >21.6 GB, got ${ggufSize}`);

  const mlxName = 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated';
  const mlxSize = estimateModelSizeGb(mlxName);
  assert.equal(mlxSize, 20.5);
  assert.equal(checkModelVramFit({ model: mlxName, vramGb: 24 }).fits, true);
  assert.equal(checkModelVramFit({ model: mlxName, ramGb: 32, platform: 'darwin', unifiedMemory: true }).fits, true);
  assert.equal(estimateModelSizeGb('unknown-custom-model'), 0);
});

test('findAlternativeNodeForModel reroutes to online Apple M6 splash node when local models exceed VRAM', () => {
  const nodes = [
    {
      nodeId: 'demo-node-gpu',
      nodeName: 'demo-node-gpu',
      online: true,
      platform: 'linux',
      vramGb: 24,
      ollamaAvailable: true,
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b', size: 36.98e9 }] }
    },
    {
      nodeId: 'demo-mac-m6',
      nodeName: 'demo-mac-m6',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      splashAvailable: true,
      splashModels: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
      detected_engines: [{
        type: 'splash',
        running: true,
        active_models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated']
      }]
    },
    {
      nodeId: 'demo-node-small',
      nodeName: 'demo-node-small',
      online: true,
      platform: 'linux',
      vramGb: 4,
      ollamaAvailable: true,
      ollama: { available: true, models: [{ name: 'qwen2.5-coder:3b', size: 2.0e9 }] }
    }
  ];

  const alt = findAlternativeNodeForModel({
    nodes,
    excludeNodeId: 'demo-node-gpu',
    model: 'qwen4:35b-a3b'
  });
  assert.ok(alt);
  assert.equal(alt.node.nodeId, 'demo-mac-m6');
  assert.equal(alt.engine, 'splash');
  assert.equal(alt.model, 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated');
  assert.equal(findAlternativeNodeForModel({ nodes: [nodes[0]], excludeNodeId: 'demo-node-gpu', model: 'qwen4:35b-a3b' }), null);
});

test('callOllamaChat aborts hung fetchFn on idle timeout AND sends POST /api/generate keep_alive: 0', async () => {
  let unloadUrl = '';
  let unloadBody = null;
  let unloadDone;
  const unloadPromise = new Promise((resolve) => { unloadDone = resolve; });

  const mockFetch = (url, init) => {
    const u = String(url);
    if (u.includes('/api/generate')) {
      unloadUrl = u;
      unloadBody = JSON.parse(init?.body || '{}');
      unloadDone();
      return Promise.resolve({ ok: true, status: 200 });
    }
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    });
  };

  await assert.rejects(
    () => callOllamaChat(
      'http://192.168.1.100:11434/api/chat',
      { Authorization: 'Bearer demo-token' },
      'demo-model:7b',
      [{ role: 'user', content: 'hello' }],
      { idleTimeoutMs: 60, _allowShortTimeout: true, fetchFn: mockFetch }
    ),
    /Quá thời gian chờ|timeout|abort/i
  );

  await Promise.race([unloadPromise, new Promise((r) => setTimeout(r, 500))]);
  assert.equal(unloadUrl, 'http://192.168.1.100:11434/api/generate');
  assert.equal(unloadBody?.model, 'demo-model:7b');
  assert.equal(unloadBody?.keep_alive, 0);
  assert.equal(unloadBody?.stream, false);
});

test('unloadOllamaModelBestEffort strips /api/chat and never throws on network errors', async () => {
  let hitUrl = '';
  let hitBody = null;
  const res = await unloadOllamaModelBestEffort({
    ollamaUrl: 'http://192.168.1.100:11434/api/chat',
    model: 'demo-model:7b',
    fetchFn: async (url, init) => {
      hitUrl = String(url);
      hitBody = JSON.parse(init?.body || '{}');
      return { ok: true, status: 200 };
    }
  });
  assert.deepEqual(res, { ok: true, status: 200 });
  assert.equal(hitUrl, 'http://192.168.1.100:11434/api/generate');
  assert.equal(hitBody.keep_alive, 0);

  const failed = await unloadOllamaModelBestEffort({
    ollamaUrl: 'http://192.168.1.100:11434',
    model: 'demo-model:7b',
    fetchFn: async () => { throw new Error('ECONNREFUSED'); }
  });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /ECONNREFUSED/);

  const missing = await unloadOllamaModelBestEffort({ ollamaUrl: '', model: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'MISSING_ARGS');
});

test('callRemoteLocalEngine uses peerFetch over agent-ws hub tunnel for splash and omlx', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-relay-reg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const calls = [];
  const sw = new SwarmOrchestrator({
    dataDir: dir,
    getLinkedNodes: async () => [],
    getConfig: () => ({ nodeId: 'node-host', nodeName: 'demo-host' }),
    peerFetch: async (resolved, apiPath, opts) => {
      const parsed = JSON.parse(opts.body);
      calls.push({ resolved, apiPath, method: opts.method, engine: parsed.engine, timeoutMs: opts.timeoutMs });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, engine: parsed.engine, model: parsed.model, reply: `PONG_${parsed.engine}` })
      };
    },
    peerAuthHeaders: () => ({ Authorization: 'Bearer demo-secret' })
  });

  const peerResolved = {
    baseUrl: 'agent-ws://node-mac-m6',
    node: { nodeId: 'node-mac-m6', nodeName: 'demo-mac-m6', routeType: 'agent-ws' },
    peer: { nodeId: 'node-mac-m6', sharedSecret: 'demo-secret' }
  };

  for (const engine of ['splash', 'omlx']) {
    const out = await sw.callRemoteLocalEngine({
      engine,
      resolved: peerResolved,
      model: 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated',
      messages: [{ role: 'user', content: 'ping' }],
      timeoutMs: 15000
    });
    assert.equal(out.ok, true);
    assert.equal(out.reply, `PONG_${engine}`);
  }

  assert.equal(calls.length, 2);
  assert.equal(calls[0].apiPath, '/api/peer-ai/engine-chat');
  assert.equal(calls[0].engine, 'splash');
  assert.equal(calls[1].apiPath, '/api/peer-ai/engine-chat');
  assert.equal(calls[1].engine, 'omlx');
  assert.equal(calls[0].timeoutMs, 15000);
});

test('SWARM_PEER_RELAY_ALLOWED_ENGINES allows splash/omlx, blocks shell/external-api, and is wired in server.mjs', () => {
  assert.ok(Object.isFrozen(SWARM_PEER_RELAY_ALLOWED_ENGINES));
  assert.ok(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('splash'));
  assert.ok(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('omlx'));
  assert.ok(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('local-ai'));
  assert.equal(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('shell'), false);
  assert.equal(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('external-api'), false);

  const serverSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'server.mjs'), 'utf8');
  assert.ok(serverSrc.includes('SWARM_PEER_RELAY_ALLOWED_ENGINES'));
});

test('findAlternativeNodeForModel load-balances across multiple Splash Mac nodes by inFlight and roundRobinState', () => {
  const nodes = [
    {
      nodeId: 'mac-a',
      nodeName: 'Mac-A',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      detected_engines: [{ type: 'splash', running: true, max_concurrency: 4, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
    },
    {
      nodeId: 'mac-b',
      nodeName: 'Mac-B',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      detected_engines: [{ type: 'splash', running: true, max_concurrency: 4, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
    }
  ];

  // When mac-a has active in-flight work, mac-b must be picked immediately
  const activeWork = new Map([['mac-a', new Set(['job-1', 'job-2'])]]);
  const pickBusy = findAlternativeNodeForModel({ nodes, activeWorkByNode: activeWork });
  assert.equal(pickBusy?.node?.nodeId, 'mac-b');

  // When both are equally idle, roundRobinState rotates evenly between mac-a and mac-b
  const rr = { mlxCursor: 0 };
  const first = findAlternativeNodeForModel({ nodes, roundRobinState: rr });
  const second = findAlternativeNodeForModel({ nodes, roundRobinState: rr });
  const third = findAlternativeNodeForModel({ nodes, roundRobinState: rr });
  assert.equal(first?.node?.nodeId, 'mac-a');
  assert.equal(second?.node?.nodeId, 'mac-b');
  assert.equal(third?.node?.nodeId, 'mac-a');
});

test('rankLocalFailoverNodes includes Splash-only Mac nodes and prioritizes least-busy node', () => {
  const roster = [
    {
      nodeId: 'mac-slot-9',
      nodeName: 'Mac-9',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      ollamaAvailable: false,
      splashAvailable: true,
      splashModels: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
      detected_engines: [{ type: 'splash', running: true, active_models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'] }]
    },
    {
      nodeId: 'mac-slot-10',
      nodeName: 'Mac-10',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      ollamaAvailable: false,
      splashAvailable: true,
      splashModels: ['mlx-community/Qwen4-35B-A3B-4bit'],
      detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
    }
  ];
  const activeWork = new Map([['mac-slot-9', new Set(['t1', 't2'])]]);
  const ranked = rankLocalFailoverNodes(roster, { activeWorkByNode: activeWork, taskWeight: 'heavy' });
  assert.equal(ranked.ordered.length, 2);
  assert.equal(ranked.ordered[0].nodeId, 'mac-slot-10');
  assert.equal(ranked.ordered[1].nodeId, 'mac-slot-9');
});

test('pickBalancedNodeForTask rotates equal-tier heavy Splash nodes via heavyCursor', () => {
  const nodes = [
    {
      nodeId: 'mac-1',
      nodeName: 'Mac-1',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
    },
    {
      nodeId: 'mac-2',
      nodeName: 'Mac-2',
      online: true,
      platform: 'darwin',
      vramGb: 24,
      ramGb: 32,
      detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
    }
  ];
  const rr = { lightCursor: 0, heavyCursor: 0 };
  const p1 = pickBalancedNodeForTask(nodes, { explicitWeight: 'heavy', instruction: 'deep reasoning task' }, { roundRobinState: rr });
  const p2 = pickBalancedNodeForTask(nodes, { explicitWeight: 'heavy', instruction: 'deep reasoning task' }, { roundRobinState: rr });
  assert.equal(p1.node?.nodeId, 'mac-1');
  assert.equal(p2.node?.nodeId, 'mac-2');
});

test('Control ACL grant UI uses virtual keypad modal (no desktop dead-end) and server forwards X-TunLink-Origin-Node', () => {
  const appJs = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("openPairKeypadModal('control-grant'"), 'postGrantControlAcl must open virtual keypad modal for remote PIN grants');
  assert.equal(
    appJs.includes("if (window.__TUNLINK_DESKTOP__) {\n    showToast(`⚠️ Không kết nối được TunLink cục bộ"),
    false,
    'Desktop webview must not dead-end on remote PIN grant'
  );
  assert.ok(appJs.includes('grantAclInFlightKeys'), 'grantHubControlOnLocalAgent must guard against double-submit');

  const serverSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'server.mjs'), 'utf8');
  assert.ok(serverSrc.includes("unlockHeaders['X-TunLink-Origin-Node'] = originNodeId"), '/api/mesh/control-acl/unlock must forward X-TunLink-Origin-Node');
  assert.ok(serverSrc.includes('__tunlinkMacEngineWatchTimer'), 'macOS periodic Splash auto-discovery timer must be registered and cleaned up');
});

test('hydrateHubSiblingNode reflects granted allowsInboundControl/allowsFullAdmin for Swarm siblings', () => {
  const denied = hydrateHubSiblingNode('node-679f1574', { nodeName: 'tun-ubun-3080', online: true }, {
    hubNodeId: 'node-9888bc6c',
    hubOnline: true
  });
  assert.equal(denied.allowsInboundControl, false);
  assert.equal(denied.allowsFullAdmin, false);

  const granted = hydrateHubSiblingNode('node-679f1574', { nodeName: 'tun-ubun-3080', online: true }, {
    hubNodeId: 'node-9888bc6c',
    hubOnline: true,
    allowsInboundControl: true,
    allowsFullAdmin: true
  });
  assert.equal(granted.allowsInboundControl, true);
  assert.equal(granted.allowsFullAdmin, true);

  const serverSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'server.mjs'), 'utf8');
  const matches = serverSrc.match(/hydrateHubSiblingNode\(/g) || [];
  const wired = serverSrc.match(/allowsInboundControl:\s*isPeerControlAllowed\(config,\s*sibId\)/g) || [];
  assert.equal(wired.length, matches.length, 'Every hydrateHubSiblingNode call site in server.mjs must wire isPeerControlAllowed(config, sibId)');
});

test('Topology positionEdgeLabels has no undefined out reference and server maps tunnel/upstream AI disconnects to 503', () => {
  const topoSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'public', 'topology-flow.js'), 'utf8');
  const posIdx = topoSrc.indexOf('function positionEdgeLabels(');
  const bundledIdx = topoSrc.indexOf('function buildBundledEdgePaths(');
  assert.ok(posIdx > 0 && bundledIdx > posIdx, 'expected positionEdgeLabels before buildBundledEdgePaths');
  const posBody = topoSrc.slice(posIdx, bundledIdx);
  assert.equal(posBody.includes('out.has('), false, 'positionEdgeLabels must not reference undefined out Map');
  const bundledBody = topoSrc.slice(bundledIdx, bundledIdx + 5500);
  assert.ok(bundledBody.includes('computeNonCrossingPortMap'), 'buildBundledEdgePaths must retain canonical computeNonCrossingPortMap');

  const serverSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'server.mjs'), 'utf8');
  assert.ok(serverSrc.includes("code: 'UPSTREAM_AI_UNAVAILABLE'"), '/api/ai-bus/ask must map transient upstream/circuit errors to HTTP 503');
  assert.ok(serverSrc.includes("code: 'PEER_TUNNEL_UNAVAILABLE'"), 'slot agent-ws proxy must map tunnel disconnects to HTTP 503');
});
