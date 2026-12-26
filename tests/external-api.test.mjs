import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  ExternalApiManager,
  buildIntegrationSnippets,
  formatDailyApiKeyName,
  matchesAllowedModels,
  normalizeExternalV1Path,
  normalizeRoutingMode,
  splitTextIntoChunks
} from '../src/external-api.mjs';
import { checkPathAllowed, checkTextForSecrets } from '../src/secret-guard.mjs';
import { isAllowedGatewayApiPath, isAllowedPortalSlotApiPath } from '../src/slots.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-extapi-test-'));
}

test('ExternalApiManager: SHA-256 hash-only storage, timing-safe auth, disable/expire, RPM & daily quotas, rotate', () => {
  const dir = makeTmpDir();
  try {
    const cfg = { nodeId: 'node-1', nodeName: 'Tung-PC', swarms: { 'swarm-own': { id: 'swarm-own', memberNodeIds: ['node-1', 'node-2'] } }, activeSwarmId: 'swarm-own' };
    const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });

    const { key: machineKey, secret: machineSecret } = mgr.createKey({
      name: 'Hermes Local',
      scopeType: 'machine',
      targetNodeId: 'node-1',
      targetNodeName: 'Tung-PC',
      rpmLimit: 2,
      dailyReqLimit: 5,
      allowedModels: ['qwen2.5*', 'auto']
    });
    assert.ok(machineSecret.startsWith('sk-tl-node-'));
    assert.equal(machineKey.scopeType, 'machine');

    // Vault on disk must NEVER contain raw secret
    const rawVault = fs.readFileSync(path.join(dir, 'external-api.vault.json'), 'utf8');
    assert.equal(rawVault.includes(machineSecret), false);
    assert.equal(rawVault.includes(machineKey.keyPrefix), true);

    // Valid Bearer auth succeeds up to RPM limit = 2
    const reqBearer = { headers: { authorization: `Bearer ${machineSecret}` } };
    assert.equal(mgr.authenticateRequest(reqBearer).ok, true);
    assert.equal(mgr.authenticateRequest({ headers: { 'x-api-key': machineSecret } }).ok, true);

    // 3rd request within 60s hits 429 RPM limit
    const rpmHit = mgr.authenticateRequest(reqBearer);
    assert.equal(rpmHit.ok, false);
    assert.equal(rpmHit.status, 429);
    assert.equal(rpmHit.code, 'RPM_LIMIT_EXCEEDED');

    // Invalid token -> 401
    const bad = mgr.authenticateRequest({ headers: { authorization: 'Bearer sk-tl-node-invalid-token-value' } });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 401);

    // Model whitelist helper
    assert.equal(matchesAllowedModels(machineKey.allowedModels, 'qwen2.5:14b'), true);
    assert.equal(matchesAllowedModels(machineKey.allowedModels, 'llama3:8b'), false);

    // Rotate invalidates old secret & works with new secret
    const rotated = mgr.rotateKey(machineKey.id);
    assert.notEqual(rotated.secret, machineSecret);
    assert.equal(mgr.authenticateRequest(reqBearer).ok, false);
    assert.equal(mgr.authenticateRequest({ headers: { authorization: `Bearer ${rotated.secret}` } }).ok, true);

    // Disable key -> 403
    mgr.toggleKey(machineKey.id, false);
    const disabledRes = mgr.authenticateRequest({ headers: { authorization: `Bearer ${rotated.secret}` } });
    assert.equal(disabledRes.ok, false);
    assert.equal(disabledRes.status, 403);
    assert.equal(disabledRes.code, 'API_KEY_DISABLED');

    // Expired key -> 403
    const { key: expKey, secret: expSecret } = mgr.createKey({ name: 'Expired', scopeType: 'swarm' });
    mgr.vault.keys.find((k) => k.id === expKey.id).expiresAt = new Date(Date.now() - 60000).toISOString();
    const expRes = mgr.authenticateRequest({ headers: { authorization: `Bearer ${expSecret}` } });
    assert.equal(expRes.ok, false);
    assert.equal(expRes.code, 'API_KEY_EXPIRED');

    // Daily request quota enforcement
    const { key: dqKey, secret: dqSecret } = mgr.createKey({ name: 'DailyCap', scopeType: 'swarm', rpmLimit: 100, dailyReqLimit: 1 });
    assert.equal(mgr.authenticateRequest({ headers: { authorization: `Bearer ${dqSecret}` } }).ok, true);
    mgr.recordUsage(mgr.getKeyById(dqKey.id), { model: 'swarm/auto', promptTokens: 5, completionTokens: 5, status: 200, ok: true });
    const dqHit = mgr.authenticateRequest({ headers: { authorization: `Bearer ${dqSecret}` } });
    assert.equal(dqHit.ok, false);
    assert.equal(dqHit.code, 'DAILY_REQUEST_LIMIT_EXCEEDED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildIntegrationSnippets generates valid Hermes Agent config.yaml and SDK examples', () => {
  const snips = buildIntegrationSnippets({
    baseUrl: 'https://hub.example.com/2/v1',
    apiKey: 'demo-key-placeholder',
    model: 'qwen2.5:14b',
    scopeType: 'machine',
    nodeName: 'Ubuntu-GPU'
  });
  assert.ok(snips.nodAi.includes('Base URL'));
  assert.ok(snips.nodAi.includes('API Key'));
  assert.ok(snips.nodAi.includes('https://hub.example.com/2/v1'));
  assert.ok(snips.hermesYaml.includes('provider: custom'));
  assert.ok(snips.hermesYaml.includes('default: qwen2.5:14b'));
  assert.ok(snips.hermesYaml.includes('base_url: https://hub.example.com/2/v1'));
  assert.ok(snips.hermesYaml.includes('api_mode: "chat_completions"'));
  assert.ok(snips.python.includes('OpenAI(base_url="https://hub.example.com/2/v1"'));
  assert.ok(snips.curl.includes('/chat/completions'));
});

test('Security boundaries: secret-guard blocks external-api vault and slots restricts /api/ext-api/* to portal proxy', () => {
  assert.equal(checkPathAllowed('data/external-api.vault.json').allowed, false);
  assert.equal(checkPathAllowed('external-api.key').allowed, false);
  assert.equal(isAllowedPortalSlotApiPath('/api/ext-api/state'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/ext-api/keys'), true);
  assert.equal(isAllowedGatewayApiPath('/api/ext-api/state'), false);
});

test('Live HTTP OpenAI-compatible Gateway: /v1/models, /v1/chat/completions (tools + SSE stream), /v1/status', async (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. Mock upstream Ollama OpenAI-compatible server
  const mockOllama = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello ' }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { content: 'Hermes!' }, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      // Preserve tool_calls when tools are passed (Hermes Agent tool calling!)
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      return res.end(JSON.stringify({
        id: 'chatcmpl-mock-1',
        object: 'chat.completion',
        created: 1700000000,
        model: body.model,
        choices: [{
          index: 0,
          message: hasTools
            ? {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'call_1', type: 'function', function: { name: body.tools[0].function.name, arguments: '{"x":1}' } }]
              }
            : { role: 'assistant', content: 'Mock OK' },
          finish_reason: hasTools ? 'tool_calls' : 'stop'
        }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
      }));
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockOllama.listen(0, '127.0.0.1', resolve));
  t.after(() => mockOllama.close());
  const ollamaPort = mockOllama.address().port;

  const cfg = {
    nodeId: 'hub-1',
    nodeName: 'Hub-PC',
    ollamaUrl: `http://127.0.0.1:${ollamaPort}`,
    activeSwarmId: 'swarm-hub-1',
    trustedPeers: {
      'peer-2': { nodeId: 'peer-2', nodeName: 'Worker-Ubuntu', swarmIds: ['swarm-hub-1'] }
    },
    swarms: { 'swarm-hub-1': { swarmId: 'swarm-hub-1', hubNodeId: 'hub-1', role: 'owner' } }
  };
  const linkedNodes = [
    {
      nodeId: 'hub-1',
      nodeName: 'Hub-PC',
      isSelf: true,
      online: true,
      aiScore: 100,
      gpu: { name: 'RTX 4090', vramGb: 24 },
      ollama: { available: true, models: [{ name: 'qwen2.5:14b' }] }
    },
    {
      nodeId: 'peer-2',
      nodeName: 'Worker-Ubuntu',
      isSelf: false,
      online: true,
      aiScore: 60,
      gpu: { name: 'RTX 3060', vramGb: 12 },
      ollama: { available: true, models: [{ name: 'llama3.1:8b' }] }
    }
  ];
  const nodeToSlot = { 'hub-1': 1, 'peer-2': 2 };

  const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
  const { secret: swarmSecret } = mgr.createKey({
    name: 'Swarm Hermes',
    scopeType: 'swarm',
    allowLocalAi: true,
    allowSwarmOrchestrate: true
  });
  const { secret: machineSecret } = mgr.createKey({
    name: 'Hub Only',
    scopeType: 'machine',
    targetNodeId: 'hub-1',
    targetNodeName: 'Hub-PC',
    allowLocalAi: true,
    allowSwarmOrchestrate: false
  });

  const gwServer = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const auth = mgr.authenticateRequest(req, '127.0.0.1');
    if (!auth.ok) {
      res.writeHead(auth.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: auth.error, code: auth.code } }));
    }
    const ctx = { config: cfg, linkedNodes, nodeToSlot, aiPoolState: { apiProviders: [] }, modelLab: null };
    if (req.method === 'GET' && pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(mgr.listModelsForKey(auth.key, ctx)));
    }
    if (req.method === 'GET' && pathname === '/v1/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(await mgr.handleStatusForKey(auth.key, ctx)));
    }
    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return mgr.handleChatCompletions({
        key: auth.key,
        body,
        req,
        res,
        clientIp: '127.0.0.1',
        deps: { ...ctx, matrix: null, aiPool: null, swarm: null }
      });
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => gwServer.listen(0, '127.0.0.1', resolve));
  t.after(() => gwServer.close());
  const gwBase = `http://127.0.0.1:${gwServer.address().port}`;

  // Test 1: Unauthenticated -> 401
  const unauth = await fetch(`${gwBase}/v1/models`);
  assert.equal(unauth.status, 401);

  // Test 2: Swarm key sees both nodes' models + swarm/* virtual routes
  const swarmModelsRes = await fetch(`${gwBase}/v1/models`, {
    headers: { Authorization: `Bearer ${swarmSecret}` }
  });
  assert.equal(swarmModelsRes.status, 200);
  const swarmModels = (await swarmModelsRes.json()).data.map((m) => m.id);
  assert.ok(swarmModels.includes('swarm/auto'));
  assert.ok(swarmModels.includes('swarm/orchestrate'));
  assert.ok(swarmModels.includes('node/2/llama3.1:8b'));

  // Test 3: Machine key sees ONLY Hub-PC models (NOT peer-2's llama3.1:8b!)
  const machModelsRes = await fetch(`${gwBase}/v1/models`, {
    headers: { Authorization: `Bearer ${machineSecret}` }
  });
  const machModels = (await machModelsRes.json()).data.map((m) => m.id);
  assert.ok(machModels.includes('qwen2.5:14b'));
  assert.equal(machModels.includes('llama3.1:8b'), false);
  assert.equal(machModels.includes('swarm/auto'), false);

  // Test 4: Non-streaming chat completion with tool_calls preserved
  const toolRes = await fetch(`${gwBase}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${swarmSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'swarm/auto',
      messages: [{ role: 'user', content: 'Run check' }],
      tools: [{ type: 'function', function: { name: 'check_system', parameters: { type: 'object' } } }]
    })
  });
  assert.equal(toolRes.status, 200);
  const toolJson = await toolRes.json();
  assert.equal(toolJson.choices[0].finish_reason, 'tool_calls');
  assert.equal(toolJson.choices[0].message.tool_calls[0].function.name, 'check_system');

  // Test 5: Real-time SSE streaming
  const sseRes = await fetch(`${gwBase}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${machineSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'auto',
      stream: true,
      messages: [{ role: 'user', content: 'Stream please' }]
    })
  });
  assert.equal(sseRes.status, 200);
  assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));
  const sseText = await sseRes.text();
  assert.ok(sseText.includes('Hello '));
  assert.ok(sseText.includes('Hermes!'));
  assert.ok(sseText.includes('data: [DONE]'));

  // Test 6: /v1/status reflects incremented todayRequests without exposing secrets
  const stRes = await fetch(`${gwBase}/v1/status`, {
    headers: { Authorization: `Bearer ${swarmSecret}` }
  });
  const stJson = await stRes.json();
  assert.equal(stJson.ok, true);
  assert.equal(stJson.scopeType, 'swarm');
  assert.ok(stJson.quota.todayRequests >= 1);
  assert.equal(JSON.stringify(stJson).includes(swarmSecret), false);
});

test('Multi-machine Swarm load balancing & automatic failover across nodes', async (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Node 1 fails with HTTP 503 when failNode1 is true; Node 2 succeeds
  let failNode1 = false;
  const mockSelfOllama = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if (failNode1) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Overloaded GPU 1' } }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-n1',
      object: 'chat.completion',
      model: 'qwen4:35b-a3b',
      choices: [{ index: 0, message: { role: 'assistant', content: 'From Node 1' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
    }));
  });

  const mockPeer2 = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-n2',
      object: 'chat.completion',
      model: 'qwen2.5:14b',
      choices: [{ index: 0, message: { role: 'assistant', content: 'From Node 2' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
    }));
  });

  await new Promise((r) => mockSelfOllama.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockPeer2.listen(0, '127.0.0.1', r));
  t.after(() => {
    mockSelfOllama.close();
    mockPeer2.close();
  });

  const n1Port = mockSelfOllama.address().port;
  const n2Port = mockPeer2.address().port;
  const cfg = {
    nodeId: 'node-1',
    nodeName: 'PC-GPU',
    ollamaUrl: `http://127.0.0.1:${n1Port}`,
    activeSwarmId: 'sw-1',
    trustedPeers: { 'node-2': { nodeId: 'node-2', nodeName: 'Ubuntu-Box', swarmIds: ['sw-1'] } },
    swarms: { 'sw-1': { swarmId: 'sw-1', hubNodeId: 'node-1', role: 'owner' } }
  };
  const linkedNodes = [
    {
      nodeId: 'node-1',
      nodeName: 'PC-GPU',
      isSelf: true,
      online: true,
      aiScore: 100,
      gpu: { name: 'RTX 3080', vramGb: 12 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }
    },
    {
      nodeId: 'node-2',
      nodeName: 'Ubuntu-Box',
      isSelf: false,
      online: true,
      aiScore: 60,
      gpu: { name: 'CPU/GPU', vramGb: 8 },
      ollama: { available: true, models: [{ name: 'qwen2.5:14b' }] }
    }
  ];
  const nodeToSlot = { 'node-1': 1, 'node-2': 2 };

  const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
  const { key, secret } = mgr.createKey({ name: 'NOD AI Swarm', scopeType: 'swarm', allowLocalAi: true });

  // 1. Concurrent load balancing: normally picks node-1 (higher VRAM/score), but when node-1 has 1 in-flight, picks node-2
  const idleFirst = mgr.resolveLocalModelTarget({ key, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
  assert.equal(idleFirst.node.nodeId, 'node-1');

  mgr.trackNodeInFlight('node-1', 1);
  const busySpillover = mgr.resolveLocalModelTarget({ key, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
  assert.equal(busySpillover.node.nodeId, 'node-2');
  mgr.trackNodeInFlight('node-1', -1);
  assert.equal(mgr.getInFlightCount('node-1'), 0);

  // 2. Automatic failover: node-1 returns 503 -> transparently fails over to node-2
  const gwServer = http.createServer(async (req, res) => {
    const auth = mgr.authenticateRequest(req, '127.0.0.1');
    if (!auth.ok) {
      res.writeHead(auth.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: auth.error } }));
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return mgr.handleChatCompletions({
      key: auth.key,
      body,
      req,
      res,
      clientIp: '127.0.0.1',
      deps: {
        config: cfg,
        linkedNodes,
        nodeToSlot,
        modelLab: null,
        matrix: null,
        aiPool: null,
        swarm: null,
        findLinkedTarget: (nodeId) => ({
          isSelf: false,
          node: linkedNodes.find((n) => n.nodeId === nodeId),
          peer: {},
          baseUrl: `http://127.0.0.1:${n2Port}`
        }),
        peerAuthHeaders: () => ({})
      }
    });
  });

  await new Promise((r) => gwServer.listen(0, '127.0.0.1', r));
  t.after(() => gwServer.close());
  const gwBase = `http://127.0.0.1:${gwServer.address().port}`;

  failNode1 = true;
  const failoverRes = await fetch(`${gwBase}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'swarm/auto', messages: [{ role: 'user', content: 'Hi failover' }] })
  });
  assert.equal(failoverRes.status, 200);
  assert.equal(failoverRes.headers.get('x-tunlink-served-by'), 'Ubuntu-Box');
  const failoverJson = await failoverRes.json();
  assert.equal(failoverJson.choices[0].message.content, 'From Node 2');
});

test('Swarm key hash-only sync across nodes (exportKeyRecordForSync / upsertSyncedKey / deleteSyncedKey)', () => {
  const dirA = makeTmpDir();
  const dirB = makeTmpDir();
  try {
    const cfgA = { nodeId: 'node-a', nodeName: 'Node-A', activeSwarmId: 'sw-sync' };
    const cfgB = { nodeId: 'node-b', nodeName: 'Node-B', activeSwarmId: 'sw-sync' };
    const mgrA = new ExternalApiManager({ dataDir: dirA, getConfig: () => cfgA });
    const mgrB = new ExternalApiManager({ dataDir: dirB, getConfig: () => cfgB });

    const { key, secret } = mgrA.createKey({ name: 'NOD AI Sync', scopeType: 'swarm', allowSwarmOrchestrate: true });
    const syncRecord = mgrA.exportKeyRecordForSync(key.id);
    assert.ok(syncRecord);
    assert.equal(syncRecord.scopeType, 'swarm');
    assert.equal(JSON.stringify(syncRecord).includes(secret), false);

    // Manager B imports only SHA-256 hash record and authenticates the exact same secret
    mgrB.upsertSyncedKey(syncRecord);
    const authOnB = mgrB.authenticateRequest({ headers: { authorization: `Bearer ${secret}` } });
    assert.equal(authOnB.ok, true);
    assert.equal(authOnB.key.id, key.id);

    // Vault on disk in B must NEVER contain raw secret
    const rawVaultB = fs.readFileSync(path.join(dirB, 'external-api.vault.json'), 'utf8');
    assert.equal(rawVaultB.includes(secret), false);

    // Delete synced key revokes access on B
    mgrB.deleteSyncedKey(key.id);
    const afterDelete = mgrB.authenticateRequest({ headers: { authorization: `Bearer ${secret}` } });
    assert.equal(afterDelete.ok, false);
    assert.equal(afterDelete.status, 401);
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('Daily date/time sequence naming, AES-256-GCM secretEnc reveal/rotate, and openaiGeneric snippets', () => {
  const dir = makeTmpDir();
  try {
    const fixedNow = new Date(2026, 11, 9, 0, 36, 0);
    const firstName = formatDailyApiKeyName([], { scopeType: 'swarm', now: fixedNow });
    assert.equal(firstName, 'API Key Swarm 09/12/2026 00:36 (#1)');

    const secondName = formatDailyApiKeyName(
      [{ name: firstName, createdAt: fixedNow.toISOString() }],
      { scopeType: 'swarm', now: fixedNow }
    );
    assert.equal(secondName, 'API Key Swarm 09/12/2026 00:36 (#2)');

    const machName = formatDailyApiKeyName(
      [{ name: firstName, createdAt: fixedNow.toISOString() }],
      { scopeType: 'machine', nodeName: 'tun-ubun-3080', now: fixedNow }
    );
    assert.equal(machName, 'API Key tun-ubun-3080 09/12/2026 00:36 (#2)');

    const cfg = { nodeId: 'node-1', nodeName: 'tun-ubun-3080', activeSwarmId: 'sw-1' };
    const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });

    const { key, secret } = mgr.createKey({ scopeType: 'swarm', clientType: 'openai' });
    assert.match(key.name, /^API Key Swarm \d{2}\/\d{2}\/\d{4} \d{2}:\d{2} \(#1\)$/);
    assert.equal(key.clientType, 'openai');
    assert.equal(key.hasStoredSecret, true);
    assert.equal(key.secret, undefined);
    assert.equal(key.secretEnc, undefined);

    // Vault on disk must NEVER store plaintext secret, and external-api.key must exist
    const rawVault = fs.readFileSync(path.join(dir, 'external-api.vault.json'), 'utf8');
    assert.equal(rawVault.includes(secret), false);
    assert.equal(fs.existsSync(path.join(dir, 'external-api.key')), true);

    // revealKeySecret decrypts exact original secret
    const revealed = mgr.revealKeySecret(key.id);
    assert.equal(revealed.hasStoredSecret, true);
    assert.equal(revealed.secret, secret);

    // rotateKey updates encrypted secret so revealKeySecret returns the new secret
    const rotated = mgr.rotateKey(key.id);
    assert.notEqual(rotated.secret, secret);
    assert.equal(mgr.revealKeySecret(key.id).secret, rotated.secret);

    // Peer sync record never leaks secret or secretEnc
    const syncRec = mgr.exportKeyRecordForSync(key.id);
    assert.equal(syncRec.clientType, 'openai');
    assert.equal(syncRec.secret, undefined);
    assert.equal(syncRec.secretEnc, undefined);
    assert.equal(JSON.stringify(syncRec).includes(rotated.secret), false);

    // buildIntegrationSnippets includes openaiGeneric with real API key alongside nodAi/hermesYaml/curl/python/nodejs
    const snips = buildIntegrationSnippets({
      baseUrl: 'http://127.0.0.1:48788/v1',
      apiKey: rotated.secret,
      model: 'swarm/auto',
      scopeType: 'swarm'
    });
    assert.ok(snips.openaiGeneric.includes(`API Key       : ${rotated.secret}`));
    assert.ok(snips.nodAi.includes(rotated.secret));
    assert.ok(snips.hermesYaml.includes(rotated.secret));
    assert.ok(snips.curl.includes(rotated.secret));
    assert.ok(snips.python.includes(rotated.secret));
    assert.ok(snips.nodejs.includes(rotated.secret));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renameKey updates key name, preserves auth/secretEnc, rejects empty/unknown, and syncs across Swarm peers', () => {
  const dirA = makeTmpDir();
  const dirB = makeTmpDir();
  try {
    const cfgA = { nodeId: 'node-a', nodeName: 'Node-A', activeSwarmId: 'sw-rename' };
    const cfgB = { nodeId: 'node-b', nodeName: 'Node-B', activeSwarmId: 'sw-rename' };
    const mgrA = new ExternalApiManager({ dataDir: dirA, getConfig: () => cfgA });
    const mgrB = new ExternalApiManager({ dataDir: dirB, getConfig: () => cfgB });

    const { key, secret } = mgrA.createKey({ scopeType: 'swarm', clientType: 'openai' });

    assert.throws(() => mgrA.renameKey(key.id, '   '), /không được để trống/);
    assert.throws(() => mgrA.renameKey('extk-nonexistent', 'New Name'), /Không tìm thấy/);

    const renamed = mgrA.renameKey(key.id, '  Cursor Pro Key  ');
    assert.equal(renamed.name, 'Cursor Pro Key');

    // Secret & authentication remain intact after rename
    assert.equal(mgrA.revealKeySecret(key.id).secret, secret);
    assert.equal(mgrA.authenticateRequest({ headers: { authorization: `Bearer ${secret}` } }).ok, true);

    // Persisted to disk
    const mgrAReloaded = new ExternalApiManager({ dataDir: dirA, getConfig: () => cfgA });
    assert.equal(mgrAReloaded.getKeyById(key.id)?.name, 'Cursor Pro Key');

    // Swarm sync propagates new name to peer
    const rec = mgrA.exportKeyRecordForSync(key.id);
    assert.equal(rec.name, 'Cursor Pro Key');
    mgrB.upsertSyncedKey(rec);
    assert.equal(mgrB.getKeyById(key.id)?.name, 'Cursor Pro Key');
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('Cherry Studio compatibility: normalizeExternalV1Path, flexible extractBearerKey, masked key detection, findKeyByHash & safe auth failure logging', () => {
  assert.equal(normalizeExternalV1Path('/v1/models'), '/v1/models');
  assert.equal(normalizeExternalV1Path('/v1/models/'), '/v1/models');
  assert.equal(normalizeExternalV1Path('/v1//models'), '/v1/models');
  assert.equal(normalizeExternalV1Path('/v1/v1/models'), '/v1/models');
  assert.equal(normalizeExternalV1Path('/v1/v1/chat/completions'), '/v1/chat/completions');
  assert.equal(normalizeExternalV1Path('/models'), '/v1/models');
  assert.equal(normalizeExternalV1Path('/models/qwen4:35b-a3b'), '/v1/models/qwen4:35b-a3b');
  assert.equal(normalizeExternalV1Path('/chat/completions'), '/v1/chat/completions');

  const dir = makeTmpDir();
  try {
    const cfg = { nodeId: 'node-cherry', nodeName: 'Cherry-Host', activeSwarmId: 'sw-cherry' };
    const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
    const { key, secret } = mgr.createKey({ name: 'Cherry Key', scopeType: 'swarm', clientType: 'openai' });

    // Flexible header & query formats
    assert.equal(mgr.authenticateRequest({ headers: { authorization: `Bearer Bearer ${secret}` } }).ok, true);
    assert.equal(mgr.authenticateRequest({ headers: { authorization: `Bearer "${secret}"` } }).ok, true);
    assert.equal(mgr.authenticateRequest({ headers: { authorization: `  ${secret}\n` } }).ok, true);
    assert.equal(mgr.authenticateRequest({ headers: { 'x-api-key': secret } }).ok, true);
    assert.equal(mgr.authenticateRequest({ headers: { 'api-key': secret } }).ok, true);
    assert.equal(mgr.authenticateRequest({ headers: {}, url: `/v1/models?api_key=${encodeURIComponent(secret)}` }).ok, true);

    // Masked key or template placeholder gets distinct MASKED_API_KEY error
    const maskedRes = mgr.authenticateRequest({ headers: { authorization: `Bearer ${key.keyPrefix}` } });
    assert.equal(maskedRes.ok, false);
    assert.equal(maskedRes.code, 'MASKED_API_KEY');
    const tplRes = mgr.authenticateRequest({ headers: { authorization: 'Bearer <YOUR_API_KEY>' } });
    assert.equal(tplRes.ok, false);
    assert.equal(tplRes.code, 'MASKED_API_KEY');

    // Timing-safe hash lookup
    const secretHash = crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
    assert.equal(mgr.findKeyByHash(secretHash)?.id, key.id);
    assert.equal(mgr.findKeyByHash('not-a-valid-hash'), null);

    // Unknown key includes keyHash so gateway can look up on peers
    const unknownSecret = 'sk-tl-swarm-fakeUnknownToken1234567890';
    const invalidRes = mgr.authenticateRequest({ headers: { authorization: `Bearer ${unknownSecret}` } });
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.code, 'INVALID_API_KEY');
    assert.match(invalidRes.keyHash || '', /^[0-9a-f]{64}$/);

    // recordAuthFailure never stores raw secret tokens
    mgr.recordAuthFailure({
      status: 401,
      code: 'INVALID_API_KEY',
      error: 'API Key invalid test',
      endpoint: '/v1/models',
      clientIp: '127.0.0.1',
      userAgent: 'CherryStudio/1.0'
    });
    const vaultRaw = fs.readFileSync(path.join(dir, 'external-api.vault.json'), 'utf8');
    assert.ok(!vaultRaw.includes(unknownSecret));
    assert.equal(mgr.vault.recentLogs[0]?.code || mgr.vault.recentLogs[0]?.keyName, 'INVALID_API_KEY');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('docs/USER_GUIDE.md is present, secret-free, within 512 KB, and covers UI, Cherry Studio & AI API spec', () => {
  const guidePath = path.resolve(process.cwd(), 'docs', 'USER_GUIDE.md');
  assert.equal(fs.existsSync(guidePath), true);
  const content = fs.readFileSync(guidePath, 'utf8');
  const bytes = Buffer.byteLength(content, 'utf8');
  assert.ok(bytes > 4000, 'USER_GUIDE.md should be comprehensive');
  assert.ok(bytes <= 512 * 1024, 'USER_GUIDE.md must fit /api/guide 512 KB cap');

  const secretCheck = checkTextForSecrets(content);
  assert.equal(secretCheck.ok, true, `Secret guard triggered: ${secretCheck.secretName || ''}`);

  assert.ok(content.includes('Header'));
  assert.ok(content.includes('AI Swarm'));
  assert.ok(content.includes('Cherry Studio'));
  assert.ok(content.includes('/v1/chat/completions'));
  assert.ok(content.includes('/api/ai-bus/'));
});

test('Swarm Round-Robin rotation, Map-Reduce chunking, updateRoutingMode sync & multi-machine orchestration', async () => {
  assert.equal(normalizeRoutingMode('round-robin'), 'round-robin');
  assert.equal(normalizeRoutingMode('rr'), 'round-robin');
  assert.equal(normalizeRoutingMode('orchestrate'), 'orchestrate');
  assert.equal(normalizeRoutingMode('unknown'), 'auto');

  const longDoc = Array.from({ length: 240 }, (_, i) => `Section ${i}: Important architectural notes about node ${i % 2}.`).join('\n');
  const chunks = splitTextIntoChunks(longDoc, 2, 200);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].includes('Section 0:'));
  assert.ok(chunks[1].includes('Section 239:'));

  const dir = makeTmpDir();
  try {
    const cfg = {
      nodeId: 'node-1',
      nodeName: 'Node-1',
      trustedPeers: { 'node-2': { nodeId: 'node-2', nodeName: 'Node-2', swarmIds: ['sw-rr'] } },
      swarms: { 'sw-rr': { swarmId: 'sw-rr', hubNodeId: 'node-1', role: 'owner' } },
      activeSwarmId: 'sw-rr'
    };
    const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
    const { key, secret } = mgr.createKey({ name: 'Multi-Node Key', scopeType: 'swarm', routingMode: 'round-robin' });
    assert.equal(key.routingMode, 'round-robin');

    const linkedNodes = [
      {
        nodeId: 'node-1',
        nodeName: 'Node-1',
        isSelf: true,
        online: true,
        gpu: { vramGb: 12 },
        aiScore: 100,
        ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }
      },
      {
        nodeId: 'node-2',
        nodeName: 'Node-2',
        isSelf: false,
        online: true,
        gpu: { vramGb: 8 },
        aiScore: 60,
        ollama: { available: true, models: [{ name: 'qwen3:8b' }] }
      }
    ];
    const nodeToSlot = { 'node-1': 1, 'node-2': 2 };

    // Model list includes swarm/round-robin & effectiveSwarmContext reported in /v1/status
    const keyObj = mgr.getKeyById(key.id);
    const models = mgr.listModelsForKey(keyObj, { config: cfg, linkedNodes, nodeToSlot });
    assert.ok(models.data.some((m) => m.id === 'swarm/round-robin'));

    const statusObj = await mgr.handleStatusForKey(keyObj, { config: cfg, linkedNodes, nodeToSlot });
    assert.equal(statusObj.routingMode, 'round-robin');
    assert.equal(statusObj.effectiveSwarmContext, 16384);
    assert.equal(statusObj.nodes.length, 2);

    // Round-robin alternates Node-1 -> Node-2 -> Node-1
    const c1 = mgr.resolveLocalModelCandidates({ key: keyObj, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
    const c2 = mgr.resolveLocalModelCandidates({ key: keyObj, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
    const c3 = mgr.resolveLocalModelCandidates({ key: keyObj, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
    assert.equal(c1[0].node.nodeId, 'node-1');
    assert.equal(c2[0].node.nodeId, 'node-2');
    assert.equal(c3[0].node.nodeId, 'node-1');

    // Update routingMode to orchestrate enables allowSwarmOrchestrate & exports for sync
    const updated = mgr.updateRoutingMode(key.id, 'orchestrate');
    assert.equal(updated.routingMode, 'orchestrate');
    assert.equal(updated.allowSwarmOrchestrate, true);
    const syncRec = mgr.exportKeyRecordForSync(key.id);
    assert.equal(syncRec.routingMode, 'orchestrate');

    // Multi-machine orchestration: standard parallel collab + long-context Map-Reduce
    const calledTargets = [];
    const mockSwarm = {
      async callNodeAi({ targetNodeId, model, messages }) {
        calledTargets.push({ targetNodeId, model, promptLen: JSON.stringify(messages).length });
        return {
          ok: true,
          nodeId: targetNodeId,
          nodeName: targetNodeId === 'node-1' ? 'Node-1' : 'Node-2',
          model,
          reply: `Answer from ${targetNodeId}`
        };
      }
    };

    const collabOut = await mgr.runMultiNodeOrchestration({
      key: mgr.getKeyById(key.id),
      messages: [{ role: 'user', content: 'Compare X and Y' }],
      config: cfg,
      linkedNodes,
      nodeToSlot,
      swarm: mockSwarm
    });
    assert.equal(collabOut.nodesUsed, 2);
    assert.equal(collabOut.mode, 'parallel-collab');
    assert.ok(collabOut.servedBy.includes('Node-1') && collabOut.servedBy.includes('Node-2'));
    assert.ok(calledTargets.some((c) => c.targetNodeId === 'node-1'));
    assert.ok(calledTargets.some((c) => c.targetNodeId === 'node-2'));

    calledTargets.length = 0;
    const hugePrompt = 'A'.repeat(11500) + '\nSummarize this entire document.';
    const mrOut = await mgr.runMultiNodeOrchestration({
      key: mgr.getKeyById(key.id),
      messages: [{ role: 'user', content: hugePrompt }],
      config: cfg,
      linkedNodes,
      nodeToSlot,
      swarm: mockSwarm
    });
    assert.equal(mrOut.nodesUsed, 2);
    assert.equal(mrOut.mode, 'map-reduce');
    assert.ok(mrOut.servedBy.includes('Node-1') && mrOut.servedBy.includes('Node-2'));
    // In Map-Reduce, each worker received only a chunk (< 8,500 chars) rather than full 11,500+
    assert.ok(calledTargets[0].promptLen < 9000);
    assert.ok(calledTargets[1].promptLen < 9000);
    void secret;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('swarm/auto with stale preferredNodeId/enginePreference/modelPreference fails over across engines & nodes instead of 502', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-api-stale-pin-'));
  const mockMagnitude = http.createServer(async (req, res) => {
    if (req.url === '/inference/v1/chat/completions' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        id: 'chatcmpl-mag-1',
        object: 'chat.completion',
        model: 'local:qwen4-35b',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Magnitude OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }
      }));
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockMagnitude.listen(0, '127.0.0.1', resolve));
  const magPort = mockMagnitude.address().port;

  try {
    const cfg = {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      ollamaUrl: 'http://127.0.0.1:1',
      magnitudeUrl: `http://127.0.0.1:${magPort}`,
      activeSwarmId: 'swarm-1',
      trustedPeers: { 'node-hub': { swarmId: 'swarm-1' } }
    };
    const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
    const { key } = mgr.createKey({
      name: 'NOD AI Swarm',
      scopeType: 'swarm',
      routingMode: 'auto',
      enginePreference: 'ollama',
      modelPreference: 'qwen2.5-coder:14b',
      preferredNodeId: 'node-3080',
      allowLocalAi: true,
      allowApiPool: true
    });
    const keyObj = mgr.getKeyById(key.id);

    const linkedNodes = [
      {
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        isSelf: true,
        online: true,
        preferredLocalEngine: 'magnitude',
        gpu: { vramGb: 24 },
        ollama: { available: false, models: [] },
        magnitude: { available: true, activeModel: 'local:qwen4-35b', models: [{ name: 'local:qwen4-35b' }] }
      },
      {
        nodeId: 'node-hub',
        nodeName: 'hub-node',
        isSelf: false,
        online: true,
        gpu: { vramGb: 4 },
        ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] }
      }
    ];
    const nodeToSlot = { 'node-hub': 1, 'node-3080': 3 };

    // 1. getEligibleNodesForKey keeps all online swarm nodes (preferred node first, not exclusive)
    const eligible = mgr.getEligibleNodesForKey(keyObj, { config: cfg, linkedNodes });
    assert.deepEqual(eligible.map((n) => n.nodeId), ['node-3080', 'node-hub']);

    // 1a. handleStatusForKey pools VRAM across all online Swarm nodes (24 + 4 = 28 GB)
    const swarmStatus = await mgr.handleStatusForKey(keyObj, { config: cfg, linkedNodes, nodeToSlot });
    assert.equal(swarmStatus.effectiveSwarmVramGb, 28);
    assert.ok(swarmStatus.nodes.some((n) => n.nodeId === 'node-3080' && n.engines.includes('magnitude')));

    // 1b. Preferred 24GB node with Magnitude beats non-preferred 4GB Ollama node even with stale enginePreference='ollama',
    //     and keeps accepting concurrent requests while inFlight < parallelCap (4)
    const candsIdle = mgr.resolveLocalModelCandidates({ key: keyObj, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
    assert.equal(candsIdle[0].node.nodeId, 'node-3080');
    assert.equal(candsIdle[0].engine, 'magnitude');
    mgr.trackNodeInFlight('node-3080', 1, 'magnitude');
    const candsConcurrent = mgr.resolveLocalModelCandidates({ key: keyObj, requestedModel: 'swarm/auto', config: cfg, linkedNodes, nodeToSlot });
    assert.equal(candsConcurrent[0].node.nodeId, 'node-3080');
    assert.equal(candsConcurrent[0].engine, 'magnitude');
    mgr.trackNodeInFlight('node-3080', -1, 'magnitude');

    // 2. handleChatCompletions with model=swarm/auto must NOT fall into callMeshExternalApi 502;
    //    it falls back from missing qwen2.5-coder:14b -> Magnitude on preferred node-3080!
    let apiPoolCalled = false;
    const gwServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      await mgr.handleChatCompletions({
        key: keyObj,
        body,
        req,
        res,
        deps: {
          config: cfg,
          linkedNodes,
          nodeToSlot,
          aiPoolState: { activeApiCount: 0 },
          callMeshExternalApi: async () => {
            apiPoolCalled = true;
            throw new Error('Chưa có External API nào trong mạng.');
          },
          findLinkedTarget: () => null,
          peerAuthHeaders: () => ({})
        }
      });
    });
    await new Promise((resolve) => gwServer.listen(0, '127.0.0.1', resolve));
    const gwPort = gwServer.address().port;

    try {
      const r1 = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'swarm/auto', messages: [{ role: 'user', content: 'ping' }] })
      });
      const d1 = await r1.json();
      assert.equal(r1.status, 200);
      assert.equal(apiPoolCalled, false);
      assert.equal(d1.choices[0].message.content, 'Magnitude OK');
      assert.equal(r1.headers.get('x-tunlink-engine'), 'magnitude');

      // 3. If all local engines are offline and mesh has no API Pool keys, return 503 (not 502 from empty API Pool)
      linkedNodes[0].magnitude.available = false;
      linkedNodes[1].ollama.available = false;
      const r2 = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'swarm/auto', messages: [{ role: 'user', content: 'ping' }] })
      });
      const d2 = await r2.json();
      assert.equal(r2.status, 503);
      assert.equal(apiPoolCalled, false);
      assert.equal(d2.error.code, 'LOCAL_AI_UNAVAILABLE');

      // 4. If node-3080 Magnitude returns 409 memory_shortage, swarm/auto fails over to node-hub instead of returning 409!
      const mockMag409 = http.createServer((req, res) => {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            message: 'Not enough GPU memory (VRAM) right now. This model needs 18.9 GB of GPU memory (VRAM) and 12.4 GB is available.',
            type: 'model_error',
            code: 'memory_shortage'
          }
        }));
      });
      const mockHubOllama = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-hub-ok',
          object: 'chat.completion',
          model: 'qwen2.5:3b',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Hub Failover OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
        }));
      });
      await new Promise((resolve) => mockMag409.listen(0, '127.0.0.1', resolve));
      await new Promise((resolve) => mockHubOllama.listen(0, '127.0.0.1', resolve));
      const oldMagUrl = cfg.magnitudeUrl;
      cfg.magnitudeUrl = `http://127.0.0.1:${mockMag409.address().port}`;
      linkedNodes[0].magnitude.available = true;
      linkedNodes[1].ollama.available = true;
      const hubPort = mockHubOllama.address().port;
      const gwWithPeer = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        await mgr.handleChatCompletions({
          key: keyObj,
          body,
          req,
          res,
          deps: {
            config: cfg,
            linkedNodes,
            nodeToSlot,
            aiPoolState: { activeApiCount: 0 },
            callMeshExternalApi: async () => { throw new Error('Should not be called'); },
            findLinkedTarget: (nid) => nid === 'node-hub'
              ? { isSelf: false, baseUrl: `http://127.0.0.1:${hubPort}`, peer: {} }
              : null,
            peerAuthHeaders: () => ({})
          }
        });
      });
      await new Promise((resolve) => gwWithPeer.listen(0, '127.0.0.1', resolve));
      try {
        const r3 = await fetch(`http://127.0.0.1:${gwWithPeer.address().port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'swarm/auto', messages: [{ role: 'user', content: 'ping' }] })
        });
        const d3 = await r3.json();
        assert.equal(r3.status, 200);
        assert.equal(d3.choices[0].message.content, 'Hub Failover OK');
      } finally {
        cfg.magnitudeUrl = oldMagUrl;
        await new Promise((resolve) => gwWithPeer.close(resolve));
        await new Promise((resolve) => mockMag409.close(resolve));
        await new Promise((resolve) => mockHubOllama.close(resolve));
      }
    } finally {
      await new Promise((resolve) => gwServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => mockMagnitude.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ExternalApiManager rejects chat completions exceeding 200 messages with HTTP 400', async () => {
  const dir = makeTmpDir();
  try {
    const cfg = { nodeId: 'node-1', nodeName: 'Test-PC' };
    const mgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
    const { key: keyObj } = mgr.createKey({ name: 'cap-test', scopeType: 'machine', targetNodeId: 'node-1' });
    const messages = Array.from({ length: 201 }, (_, i) => ({ role: 'user', content: `m${i}` }));
    let statusCode = 0;
    let payload = '';
    const res = {
      writeHead(code) { statusCode = code; },
      end(chunk) { payload = String(chunk || ''); }
    };
    await mgr.handleChatCompletions({ key: keyObj, body: { model: 'auto', messages }, req: { headers: {} }, res, deps: {} });
    assert.equal(statusCode, 400);
    assert.match(payload, /exceeds maximum of 200/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
