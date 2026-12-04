import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  ExternalApiManager,
  buildIntegrationSnippets,
  matchesAllowedModels
} from '../src/external-api.mjs';
import { checkPathAllowed } from '../src/secret-guard.mjs';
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
