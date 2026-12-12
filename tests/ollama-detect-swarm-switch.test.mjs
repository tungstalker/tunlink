import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOllamaDetails, getOllamaCandidateUrls, switchOllamaModel } from '../src/ai-models.mjs';
import { getSystemProfile, invalidateSystemProfileCache } from '../src/system.mjs';
import { ActivityMatrix } from '../src/activity-matrix.mjs';
import { selectBestLocalModelAcrossMesh } from '../src/autonomous-router.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function createMockOllamaServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

test('getOllamaCandidateUrls preserves explicit non-11434 port strictly', () => {
  const urls = getOllamaCandidateUrls('http://127.0.0.1:19999');
  assert.deepEqual(urls, ['http://127.0.0.1:19999']);

  const defaultUrls = getOllamaCandidateUrls('http://0.0.0.0:11434');
  assert.equal(defaultUrls[0], 'http://127.0.0.1:11434');
  assert.ok(defaultUrls.includes('http://localhost:11434'));
});

test('getOllamaDetails succeeds when /api/tags succeeds even if /api/ps fails or hangs', async () => {
  const mock = await createMockOllamaServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          {
            name: 'qwen4:35b-a3b',
            size: 36078191648,
            details: { family: 'qwen4', parameter_size: '35B', quantization_level: 'Q4_K_M' }
          }
        ]
      }));
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(500);
      res.end('ps error');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const details = await getOllamaDetails(mock.url);
    assert.equal(details.available, true);
    assert.equal(details.models.length, 1);
    assert.equal(details.models[0].name, 'qwen4:35b-a3b');
  } finally {
    await mock.close();
  }
});

test('getOllamaDetails reports available=true and keeps cached snapshot when /api/tags errors while /api/version is 200', async () => {
  let tagsHealthy = true;
  const mock = await createMockOllamaServer((req, res) => {
    if (req.url === '/api/tags') {
      if (tagsHealthy) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [{ name: 'frognano:4b', size: 2800000000, details: {} }]
        }));
      } else {
        res.writeHead(503);
        res.end('busy loading model');
      }
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [] }));
      return;
    }
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.40.21' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const first = await getOllamaDetails(mock.url);
    assert.equal(first.available, true);
    assert.equal(first.models.length, 1);
    assert.equal(first.models[0].name, 'frognano:4b');

    tagsHealthy = false;
    const busySnap = await getOllamaDetails(mock.url);
    assert.equal(busySnap.available, true);
    assert.equal(busySnap.busy, true);
    assert.equal(busySnap.models.length, 1);
    assert.equal(busySnap.models[0].name, 'frognano:4b');
  } finally {
    await mock.close();
  }
});

test('getSystemProfile reconciles stale config.activeModel when Ollama is online with models, and preserves it when offline', async () => {
  const mock = await createMockOllamaServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'qwen4:35b-a3b', size: 36000000000, details: {} },
          { name: 'frognano:4b', size: 2800000000, details: {} }
        ]
      }));
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    invalidateSystemProfileCache();
    const onlineCfg = {
      nodeId: 'node-reconcile-online',
      nodeName: 'Reconcile-Online',
      defaultNodeName: 'Reconcile-Online',
      httpPort: 48788,
      ollamaUrl: mock.url,
      activeModel: 'qwen3.6',
      defaultModel: 'qwen3.6',
      projects: []
    };
    const pOnline = await getSystemProfile(onlineCfg, { busy: false, currentTask: null }, { force: true });
    assert.equal(pOnline.ollama.available, true);
    assert.equal(pOnline.activeModel, 'qwen4:35b-a3b');

    invalidateSystemProfileCache();
    const offlineCfg = {
      nodeId: 'node-reconcile-offline',
      nodeName: 'Reconcile-Offline',
      defaultNodeName: 'Reconcile-Offline',
      httpPort: 48788,
      ollamaUrl: 'http://127.0.0.1:19998',
      activeModel: 'qwen3.6',
      defaultModel: 'qwen3.6',
      projects: []
    };
    const pOffline = await getSystemProfile(offlineCfg, { busy: false, currentTask: null }, { force: true });
    assert.equal(pOffline.ollama.available, false);
    assert.equal(pOffline.activeModel, 'qwen3.6');
  } finally {
    await mock.close();
    invalidateSystemProfileCache();
  }
});

test('Contract checks: peerFetch routing, >=180s switch timeout, and UI refresh/switching guards', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const tunnelSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'agent-tunnel.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const mlabJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'model-lab.js'), 'utf8');

  // Server routes should use peerFetch (and not raw fetch to resolved.baseUrl/api/peer-ai/)
  assert.doesNotMatch(serverSrc, /fetch\(`\$\{resolved\.baseUrl\}\/api\/peer-ai\/(switch-model|start-ollama|unload-model|pull-model|set-role)`/);
  assert.match(serverSrc, /peerFetch\(resolved,\s*'\/api\/peer-ai\/switch-model'/);
  assert.match(serverSrc, /peerFetch\(resolved,\s*'\/api\/peer-ai\/start-ollama'/);

  // AgentTunnelManager.fetchLike should grant >=180000ms for /switch-model
  assert.match(tunnelSrc, /apiPath\.includes\('\/switch-model'\)[\s\S]{0,120}185000/);

  // UI guards
  assert.match(appJs, /switchingModelNodes/);
  assert.match(appJs, /window\.switchNodeModel\s*=\s*async function\s*\(nodeId,\s*explicitModel/);
  assert.match(mlabJs, /\/api\/model-lab\/overview\?refresh=1/);
  assert.match(mlabJs, /data-action="recheck-ollama"/);
});

test('switchOllamaModel unloads old model, sends keep_alive, and returns fresh loadedModels', async () => {
  let loaded = [{ name: 'qwen2.5-coder:14b', size_vram: 9 * 1024 ** 3, size: 9 * 1024 ** 3 }];
  const generateCalls = [];

  const mock = await createMockOllamaServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'qwen2.5-coder:14b', size: 9 * 1024 ** 3 },
          { name: 'qwen4:35b-a3b', size: 22 * 1024 ** 3 }
        ]
      }));
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: loaded }));
      return;
    }
    if (req.url === '/api/generate' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        generateCalls.push(body);
        if (body.keep_alive === 0) {
          loaded = loaded.filter((m) => m.name !== body.model);
        } else {
          loaded = [{ name: body.model, size_vram: 22 * 1024 ** 3, size: 22 * 1024 ** 3 }];
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: body.model, done: true, done_reason: 'load' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    // Prime snapshot with old model first
    const before = await getOllamaDetails(mock.url);
    assert.equal(before.loadedModels[0]?.name, 'qwen2.5-coder:14b');

    const out = await switchOllamaModel(mock.url, { model: 'qwen4:35b-a3b', preload: true, unloadOthers: true });
    assert.equal(out.ok, true);
    assert.equal(out.ollama.loadedModels.length, 1);
    assert.equal(out.ollama.loadedModels[0].name, 'qwen4:35b-a3b');

    const unloadCall = generateCalls.find((c) => c.model === 'qwen2.5-coder:14b');
    assert.equal(unloadCall?.keep_alive, 0);
    const loadCall = generateCalls.find((c) => c.model === 'qwen4:35b-a3b');
    assert.equal(loadCall?.keep_alive, '30m');
  } finally {
    await mock.close();
  }
});

test('ActivityMatrix prioritizes newly loaded/activeModel over stale recent activity and clearNodeRecentActivity clears it', () => {
  const mat = new ActivityMatrix();
  mat.recordInstant({
    fromNodeId: 'node-1',
    fromNodeName: 'Node 1',
    toNodeId: 'node-1',
    toNodeName: 'Node 1',
    actionType: 'local-llm',
    engine: 'local-ai',
    model: 'qwen2.5-coder:14b',
    status: 'done'
  });

  const snap1 = mat.getSnapshot([
    {
      nodeId: 'node-1',
      nodeName: 'Node 1',
      online: true,
      activeModel: 'qwen4:35b-a3b',
      ollama: {
        available: true,
        models: [{ name: 'qwen2.5-coder:14b' }, { name: 'qwen4:35b-a3b' }],
        loadedModels: [{ name: 'qwen4:35b-a3b', vramGb: 22 }]
      }
    }
  ]);

  assert.equal(snap1.nodes[0].activeModel, 'qwen4:35b-a3b');
  mat.clearNodeRecentActivity('node-1');
  const snap2 = mat.getSnapshot([
    {
      nodeId: 'node-1',
      nodeName: 'Node 1',
      online: true,
      activeModel: 'qwen4:35b-a3b',
      ollama: {
        available: true,
        models: [{ name: 'qwen2.5-coder:14b' }, { name: 'qwen4:35b-a3b' }],
        loadedModels: [{ name: 'qwen4:35b-a3b', vramGb: 22 }]
      }
    }
  ]);
  assert.equal(snap2.nodes[0].activeModel, 'qwen4:35b-a3b');
  assert.equal(snap2.nodes[0].state, 'idle');
});

test('selectBestLocalModelAcrossMesh does not auto-switch qwen4:35b-a3b back to qwen2.5-coder:14b on fast_chat greeting', () => {
  const pick = selectBestLocalModelAcrossMesh({
    instruction: 'Chào',
    roster: [
      {
        nodeId: 'node-1',
        nodeName: 'Node 1',
        isSelf: true,
        online: true,
        ollamaAvailable: true,
        activeModel: 'qwen4:35b-a3b',
        vramGb: 24,
        models: ['qwen2.5-coder:14b', 'qwen4:35b-a3b']
      }
    ],
    rotation: { enabled: true, mode: 'auto_smart', allowCrossNode: false }
  });
  assert.equal(pick.category, 'fast_chat');
  assert.equal(pick.recommended?.model, 'qwen4:35b-a3b');
  assert.equal(pick.recommended?.shouldSwitch, false);
});
