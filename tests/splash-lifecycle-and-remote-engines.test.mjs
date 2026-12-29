import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { createMacEngineLifecycleManager } from '../src/runtime/index.mjs';
import {
  buildOpenAiChatPayload,
  callOpenAiEngineChat,
  getNodeMaxConcurrency
} from '../src/routing/index.mjs';
import {
  validateEngineSetupPayload,
  validateAssignModelPayload,
  handleEngineControlRoutes
} from '../src/routes/index.mjs';
import { buildAiRoster, isLocalCapableRosterNode } from '../src/orchestrator/index.mjs';
import { buildNodeAiServices } from '../src/activity-matrix.mjs';
import { pickBalancedNodeForTask } from '../src/capability-routing.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-splash-test-'));
}

function makeFakeChild(pid = 99999) {
  const child = new EventEmitter();
  child.pid = pid;
  child.killed = false;
  child.exitCode = null;
  child.kills = [];
  child.kill = (sig) => {
    child.kills.push(sig);
    child.killed = true;
    child.exitCode = 0;
    setImmediate(() => child.emit('exit', 0));
    return true;
  };
  return child;
}

test('Splash lifecycle attaches to running instance without spawning & does not kill it on shutdown', async () => {
  const dir = makeTmpDir();
  let spawnCount = 0;
  try {
    const mgr = createMacEngineLifecycleManager({
      dataDir: dir,
      platform: 'darwin',
      config: { swarmSecret: 'internal-secret-xyz' },
      env: {},
      existsSyncFn: (p) => p === '/opt/homebrew/bin/splash',
      execFileFn: async (_b, args) => ({ stdout: args[0] === 'list' ? 'Qwen4-35B-A3B\n' : 'splash 0.9.1\n' }),
      fetchFn: async (url) => {
        if (url.endsWith('/health')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ status: 'ok' }) };
        if (url.endsWith('/v1/models')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ data: [{ id: 'Qwen4-35B-A3B', owned_by: 'splash' }] }) };
        return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
      },
      spawnFn: () => { spawnCount += 1; return makeFakeChild(); }
    });
    const boot = await mgr.autoStartOnBoot({ tailscaleIp: '100.64.10.20' });
    assert.equal(boot.ok, true);
    assert.equal(boot.action, 'attached');
    assert.equal(boot.managed_by_tunlink, false);
    assert.equal(spawnCount, 0);
    const shut = await mgr.shutdown();
    assert.deepEqual(shut.stoppedEngines, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Splash lifecycle spawns safely with argv array, assigns model, rolls back on failure & kills managed only', async () => {
  const dir = makeTmpDir();
  const spawns = [];
  let healthy = false;
  let activeModel = 'Qwen4-35B-A3B';
  let failModel = '';
  try {
    const mgr = createMacEngineLifecycleManager({
      dataDir: dir,
      platform: 'darwin',
      config: { swarmSecret: 'secret-never-leak' },
      env: { TUNLINK_SPLASH_MODEL: 'Qwen4-35B-A3B' },
      pollIntervalMs: 10,
      readyTimeoutMs: 120,
      existsSyncFn: (p) => p === '/opt/homebrew/bin/splash',
      execFileFn: async (_b, args) => ({
        stdout: args[0] === 'list' ? 'Qwen4-35B-A3B\nBroken-Model\nLlama-4-8B\n' : 'splash 0.9.1\n'
      }),
      fetchFn: async (url) => {
        if (url.endsWith('/health')) {
          return { ok: healthy, status: healthy ? 200 : 503, headers: new Map(), json: async () => ({ status: healthy ? 'ok' : 'down' }) };
        }
        if (url.endsWith('/v1/models')) {
          return { ok: healthy, status: healthy ? 200 : 503, headers: new Map(), json: async () => ({ data: [{ id: activeModel, owned_by: 'splash' }] }) };
        }
        return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
      },
      spawnFn: (bin, args, opts) => {
        assert.equal(opts.shell, false);
        const mIdx = args.indexOf('--model');
        const chosen = mIdx >= 0 ? args[mIdx + 1] : '';
        const child = makeFakeChild(1000 + spawns.length);
        spawns.push({ bin, args, chosen, child });
        if (chosen === failModel) {
          healthy = false;
        } else {
          activeModel = chosen;
          healthy = true;
        }
        return child;
      }
    });

    const boot = await mgr.autoStartOnBoot({ tailscaleIp: '100.64.10.20' });
    assert.equal(boot.ok, true);
    assert.equal(boot.action, 'spawned');
    assert.equal(boot.managed_by_tunlink, true);
    assert.equal(spawns[0].bin, '/opt/homebrew/bin/splash');
    assert.ok(spawns[0].args.includes('--persistent-cache'));
    assert.ok(spawns[0].args.includes('--no-webui'));
    assert.ok(!JSON.stringify(boot.detected_engines).includes('secret-never-leak'));

    // Reject injection model_id
    const bad = await mgr.assignModel({ engine: 'splash', model_id: 'Qwen4;rm -rf /' });
    assert.equal(bad.ok, false);
    assert.equal(bad.statusCode, 400);

    // Assign failing model triggers rollback to previousModel
    failModel = 'Broken-Model';
    const failed = await mgr.assignModel({ engine: 'splash', model_id: 'Broken-Model' });
    assert.equal(failed.ok, false);
    assert.equal(failed.rolled_back, true);
    assert.equal(failed.previous_model, 'Qwen4-35B-A3B');

    // Valid switch succeeds
    failModel = '';
    const okSwitch = await mgr.assignModel({ engine: 'splash', model_id: 'Llama-4-8B' });
    assert.equal(okSwitch.ok, true);
    assert.equal(okSwitch.model_id, 'Llama-4-8B');

    // Shutdown kills managed child
    const shut = await mgr.shutdown();
    assert.deepEqual(shut.stoppedEngines, ['splash']);
    assert.ok(spawns.at(-1).child.kills.includes('SIGTERM'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('assignModel returns 409 EADDRINUSE_FOREIGN for unmanaged running instance even with force_takeover', async () => {
  const dir = makeTmpDir();
  try {
    const mgr = createMacEngineLifecycleManager({
      dataDir: dir,
      platform: 'darwin',
      existsSyncFn: (p) => p === '/opt/homebrew/bin/splash',
      execFileFn: async (_b, args) => ({ stdout: args[0] === 'list' ? 'Qwen4-35B-A3B\nLlama-4-8B\n' : 'splash 0.9\n' }),
      fetchFn: async (url) => {
        if (url.endsWith('/health')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ status: 'ok' }) };
        if (url.endsWith('/v1/models')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ data: [{ id: 'Qwen4-35B-A3B', owned_by: 'splash' }] }) };
        return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
      },
      spawnFn: () => makeFakeChild()
    });
    const res = await mgr.assignModel({ engine: 'splash', model_id: 'Llama-4-8B', force_takeover: true });
    assert.equal(res.ok, false);
    assert.equal(res.statusCode, 409);
    assert.equal(res.code, 'EADDRINUSE_FOREIGN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('engine control validators & routes reject injection and enforce ACL', async () => {
  assert.equal(validateEngineSetupPayload({ engine: 'bash', action: 'start' }).ok, false);
  assert.equal(validateEngineSetupPayload({ engine: 'splash', action: 'start', port: 80 }).ok, false);
  assert.equal(validateEngineSetupPayload({ engine: 'splash', action: 'start', max_concurrency: 99 }).ok, false);
  assert.equal(validateEngineSetupPayload({ engine: 'splash', action: 'start', max_memory: '24GB;ls' }).ok, false);
  assert.equal(validateEngineSetupPayload({ engine: 'splash', action: 'restart', port: 8000, max_concurrency: 4, persistent_cache: true, max_memory: '24GB' }).ok, true);

  for (const badId of ['a;id', 'a|cat', '$(whoami)', '--model', '../etc/passwd', 'foo bar']) {
    assert.equal(validateAssignModelPayload({ engine: 'splash', model_id: badId }).ok, false, `should reject ${badId}`);
  }
  assert.equal(validateAssignModelPayload({ engine: 'splash', model_id: 'Qwen4-35B-A3B' }).ok, true);

  let resp = null;
  const handled = await handleEngineControlRoutes(
    { method: 'POST', url: '/api/node/engines/inspect' },
    {},
    {
      phase: 'auth',
      pathname: '/api/node/engines/inspect',
      config: { nodeId: 'mac-1', nodeName: 'demo-mac-mini' },
      sendJson: (_r, code, body) => { resp = { code, body }; },
      readJsonBody: async () => ({}),
      isLocalRequest: () => false,
      authenticatePeer: () => ({ ok: true, isLocal: false, peerNodeId: 'peer-x' }),
      checkRequestControlPermission: () => ({ allowed: false })
    }
  );
  assert.equal(handled, true);
  assert.equal(resp.code, 403);
  assert.equal(resp.body.code, 'CONTROL_PERMISSION_REQUIRED');
});

test('OpenAI/Splash adapter injects defaults, Authorization Bearer, thinking max_tokens guard & no secret leak', async () => {
  const pDefault = buildOpenAiChatPayload({ model: 'Qwen4-35B-A3B', prompt: 'hi' });
  assert.equal(pDefault.temperature, 0.4);
  assert.equal(pDefault.top_p, 0.95);
  assert.equal('prompt' in pDefault, false);

  const pFast = buildOpenAiChatPayload({ model: 'Qwen4-35B-A3B', prompt: 'hi', think: false });
  assert.equal(pFast.reasoning_effort, 'none');

  const pThink = buildOpenAiChatPayload({ model: 'Qwen4-35B-A3B', prompt: 'plan', reasoning_effort: 'high', max_tokens: 256 });
  assert.equal(pThink.max_tokens, 1024);

  let captured = null;
  const out = await callOpenAiEngineChat({
    baseUrl: 'http://100.64.10.20:8000',
    apiKey: 'top-secret-key-99',
    model: 'Qwen4-35B-A3B',
    prompt: 'ping',
    fetchFn: async (url, init) => {
      captured = { url, headers: init.headers, body: JSON.parse(init.body) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'Qwen4-35B-A3B', choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }] }) };
    }
  });
  assert.equal(captured.url, 'http://100.64.10.20:8000/v1/chat/completions');
  assert.equal(captured.headers.Authorization, 'Bearer top-secret-key-99');
  assert.equal(captured.body.temperature, 0.4);
  assert.equal(captured.body.top_p, 0.95);
  assert.equal(out.reply, 'pong');
  assert.ok(!JSON.stringify(out).includes('top-secret-key-99'));
});

test('Unified Swarm dispatch schedules concurrent subtasks across Ubuntu Ollama and Mac Splash', () => {
  const nodes = [
    {
      nodeId: 'ubuntu-1',
      nodeName: 'ubuntu-ollama',
      online: true,
      platform: 'linux',
      gpu: { name: 'RTX 3080', vramGb: 12 },
      ram: { totalGb: 32 },
      ollama: { available: true, models: [{ name: 'qwen2.5-coder:7b' }], loadedModels: [{ name: 'qwen2.5-coder:7b' }] }
    },
    {
      nodeId: 'mac-1',
      nodeName: 'demo-mac-mini',
      online: true,
      platform: 'darwin',
      gpu: { name: 'Apple Silicon', vramGb: 0 },
      ram: { totalGb: 64 },
      detected_engines: [{
        type: 'splash',
        installed: true,
        running: true,
        port: 8000,
        base_url: 'http://100.64.10.20:8000/v1',
        installed_models: ['Qwen4-35B-A3B'],
        active_models: ['Qwen4-35B-A3B'],
        max_concurrency: 4
      }]
    }
  ];
  const roster = buildAiRoster(nodes);
  const mac = roster.find((r) => r.nodeId === 'mac-1');
  const ub = roster.find((r) => r.nodeId === 'ubuntu-1');
  assert.equal(mac.splashAvailable, true);
  assert.ok(mac.engines.includes('splash'));
  assert.equal(getNodeMaxConcurrency(mac), 4);
  assert.equal(ub.ollamaAvailable, true);

  const rr = { lightCursor: 0 };
  const active = new Map([['ubuntu-1', 0], ['mac-1', 0]]);
  const pick1 = pickBalancedNodeForTask(roster, { instruction: 'quick summary', explicitWeight: 'light' }, { roundRobinState: rr, activeWorkByNode: active });
  assert.equal(pick1.node.nodeId, 'mac-1');
  active.set('mac-1', 1);
  const pick2 = pickBalancedNodeForTask(roster, { instruction: 'heavy refactor', explicitWeight: 'heavy' }, { roundRobinState: rr, activeWorkByNode: active });
  assert.equal(pick2.node.nodeId, 'ubuntu-1');
});

test('Apple M6 32GB unified memory with Splash running classifies as gpu-heavy (heavy)', () => {
  const macRoster = buildAiRoster([{
    nodeId: 'mac-m6',
    nodeName: 'demo-mac-mini',
    online: true,
    platform: 'darwin',
    gpu: { name: 'Apple M6', vramGb: 0 },
    ram: { totalGb: 32 },
    detected_engines: [{
      type: 'splash',
      installed: true,
      running: true,
      port: 8000,
      base_url: 'http://100.64.10.20:8000/v1',
      installed_models: ['Qwen4-35B-A3B'],
      active_models: ['Qwen4-35B-A3B'],
      max_concurrency: 4
    }]
  }]);
  assert.equal(macRoster[0].hardwareTier, 'gpu-heavy');
  assert.equal(macRoster[0].tier, 'heavy');
  assert.equal(isLocalCapableRosterNode(macRoster[0]), true);
  const pick = pickBalancedNodeForTask(macRoster, { instruction: 'heavy architecture review', explicitWeight: 'heavy' });
  assert.equal(pick.node.nodeId, 'mac-m6');
});

test('buildNodeAiServices surfaces Splash badge without false Ollama error & roster prefers active Splash model', () => {
  const macNode = {
    nodeId: 'mac-m6',
    nodeName: 'demo-mac-mini',
    online: true,
    platform: 'darwin',
    activeModel: 'stale-ollama-model',
    ollama: { available: false, models: [{ name: 'stale-ollama-model' }], loadedModels: [] },
    unsloth: { available: true, activeModel: 'Qwen4-35B-A3B', models: [{ name: 'Qwen4-35B-A3B' }] },
    detected_engines: [{
      type: 'splash',
      installed: true,
      running: true,
      port: 8000,
      base_url: 'http://100.64.10.20:8000/v1',
      installed_models: ['Qwen4-35B-A3B'],
      active_models: ['Qwen4-35B-A3B'],
      max_concurrency: 4
    }]
  };
  const services = buildNodeAiServices(macNode, {});
  const splashSvc = services.find((s) => s.id === 'splash-ai');
  const ollamaSvc = services.find((s) => s.id === 'local-ai');
  assert.ok(splashSvc, 'must include splash-ai badge');
  assert.equal(splashSvc.status, 'active');
  assert.match(splashSvc.detail, /Qwen4-35B-A3B.*4 slots/);
  assert.equal(services.some((s) => s.id === 'unsloth-ai'), false, 'must avoid duplicating same activeModel');
  assert.equal(ollamaSvc.signalHealth.status, 'ok', 'must not show false Ollama no-signal warning when Splash is running');

  const roster = buildAiRoster([macNode]);
  assert.equal(roster[0].activeModel, 'Qwen4-35B-A3B');
  assert.equal(roster[0].models[0], 'Qwen4-35B-A3B');
});

test('handleEngineControlRoutes proxies via tryProxyMeshViaHub for viaHub siblings', async () => {
  let proxiedArgs = null;
  let resp = null;
  const handled = await handleEngineControlRoutes(
    { method: 'POST', url: '/api/nodes/mac-sib/engines/inspect' },
    {},
    {
      phase: 'auth',
      pathname: '/api/nodes/mac-sib/engines/inspect',
      config: { nodeId: 'ubuntu-1', nodeName: 'Ubuntu' },
      sendJson: (_r, code, body) => { resp = { code, body }; },
      readJsonBody: async () => ({}),
      findLinkedTarget: () => null,
      tryProxyMeshViaHub: async (_req, _res, opts) => {
        proxiedArgs = opts;
        resp = { code: 200, body: { ok: true, proxied: true } };
        return true;
      }
    }
  );
  assert.equal(handled, true);
  assert.equal(proxiedArgs.targetNodeId, 'mac-sib');
  assert.equal(proxiedArgs.meshPath, '/api/nodes/mac-sib/engines/inspect');
  assert.equal(resp.code, 200);
});
