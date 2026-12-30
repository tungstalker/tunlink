import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  PROVISION_COMMAND,
  PROVISION_API_PATH,
  ProvisionRateLimiter,
  dispatchProvisionCommand,
  executeSafeModelPull,
  microSmokeTest,
  executeProvisionPlan,
  planCapabilityProvision
} from '../src/evolution/index.mjs';
import {
  ProvisionModelLedger,
  lruCleanup,
  PROVISION_MODEL_STATUS
} from '../ledger/index.mjs';

async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', resolve);
    server.on('error', reject);
  });
  const { address, port } = server.address();
  const baseUrl = `http://${address}:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
  });
}

describe('dispatchProvisionCommand', () => {
  it('sends PROVISION_MODEL via agentTunnel.fetchLike', async () => {
    const calls = [];
    const agentTunnel = {
      fetchLike: async (nodeId, reqPath, opts) => {
        calls.push({ nodeId, reqPath, opts });
        return { ok: true, json: async () => ({ ok: true, status: 'pulled' }) };
      }
    };
    const plan = {
      target_node_id: 'node-1',
      target_slot_id: 'gpu0',
      engine: 'ollama',
      model_id: 'qwen2.5-coder:7b',
      estimated_disk_gb: 5,
      estimated_vram_gb: 6
    };
    const res = await dispatchProvisionCommand(plan, { agentTunnel });
    assert.equal(res.ok, true);
    assert.equal(res.command, PROVISION_COMMAND);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].nodeId, 'node-1');
    assert.equal(calls[0].reqPath, PROVISION_API_PATH);
    assert.equal(calls[0].opts.method, 'POST');
    const sent = JSON.parse(calls[0].opts.body);
    assert.equal(sent.command, PROVISION_COMMAND);
    assert.equal(sent.target_slot_id, 'gpu0');
  });

  it('rejects raw shell fields and disallowed engines', async () => {
    const agentTunnel = { fetchLike: async () => ({ ok: true, json: async () => ({ ok: true }) }) };
    const shellRes = await dispatchProvisionCommand(
      { target_node_id: 'node-1', engine: 'ollama', model_id: 'qwen2.5:3b', shell: 'rm -rf /' },
      { agentTunnel }
    );
    assert.equal(shellRes.ok, false);
    assert.equal(shellRes.code, 'RAW_SHELL_FORBIDDEN');

    const engRes = await dispatchProvisionCommand(
      { target_node_id: 'node-1', engine: 'bash', model_id: 'qwen2.5:3b' },
      { agentTunnel }
    );
    assert.equal(engRes.ok, false);
    assert.equal(engRes.code, 'UNSAFE_ENGINE');
  });
});

describe('executeSafeModelPull & microSmokeTest (mock HTTP servers)', () => {
  it('pulls and smoke-tests Ollama model successfully', async () => {
    const seen = [];
    await withMockServer(async (req, res) => {
      const body = JSON.parse((await readBody(req)) || '{}');
      seen.push({ url: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/pull') {
        res.end(JSON.stringify({ status: 'success' }));
      } else if (req.url === '/api/generate') {
        res.end(JSON.stringify({ response: '{"ok":true,"echo":"smoke"}', eval_count: 20, eval_duration: 1_000_000_000 }));
      } else {
        res.writeHead(404);
        res.end('{}');
      }
    }, async (baseUrl) => {
      const pull = await executeSafeModelPull({ engine: 'ollama', model_id: 'qwen2.5:3b', ollamaBaseUrl: baseUrl });
      assert.equal(pull.ok, true);
      const smoke = await microSmokeTest({ engine: 'ollama', model_id: 'qwen2.5:3b', ollamaBaseUrl: baseUrl });
      assert.equal(smoke.passed, true);
      assert.equal(smoke.tok_per_sec, 20);
      assert.equal(smoke.valid_output, true);
    });
    assert.equal(seen[0].url, '/api/pull');
    assert.deepEqual(seen[0].body, { name: 'qwen2.5:3b', stream: false });
    assert.equal(seen[1].url, '/api/generate');
  });

  it('pulls and smoke-tests Splash model and strips /v1 for /api/pull', async () => {
    const seen = [];
    await withMockServer(async (req, res) => {
      const body = JSON.parse((await readBody(req)) || '{}');
      seen.push({ url: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/pull') {
        res.end(JSON.stringify({ ok: true, status: 'success' }));
      } else if (req.url === '/v1/chat/completions') {
        res.end(JSON.stringify({
          choices: [{ message: { content: '{"ok":true,"echo":"smoke"}' } }],
          usage: { completion_tokens: 20 },
          tok_per_sec: 25
        }));
      } else {
        res.writeHead(404);
        res.end('{}');
      }
    }, async (baseUrl) => {
      const pull = await executeSafeModelPull({
        engine: 'splash',
        model_id: 'mlx-community/Qwen4-35B-A3B-4bit',
        splashBaseUrl: `${baseUrl}/v1`
      });
      assert.equal(pull.ok, true);
      const smoke = await microSmokeTest({
        engine: 'splash',
        model_id: 'mlx-community/Qwen4-35B-A3B-4bit',
        splashBaseUrl: `${baseUrl}/v1`
      });
      assert.equal(smoke.passed, true);
      assert.equal(smoke.tok_per_sec, 25);
    });
    assert.equal(seen[0].url, '/api/pull');
    assert.deepEqual(seen[0].body, { model: 'mlx-community/Qwen4-35B-A3B-4bit' });
    assert.equal(seen[1].url, '/v1/chat/completions');
  });

  it('fails smoke test on slow output or invalid JSON and rejects non-whitelisted pull', async () => {
    const badPull = await executeSafeModelPull({ engine: 'ollama', model_id: 'evil-org/model', ollamaBaseUrl: 'http://127.0.0.1:1' });
    assert.equal(badPull.ok, false);
    assert.equal(badPull.status, 'rejected');

    await withMockServer(async (req, res) => {
      await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(req.url === '/api/generate'
        ? { response: '{"ok":true,"echo":"smoke"}', eval_count: 2, eval_duration: 1_000_000_000 }
        : {}));
    }, async (baseUrl) => {
      const slow = await microSmokeTest({ engine: 'ollama', model_id: 'qwen2.5:3b', ollamaBaseUrl: baseUrl, minTokPerSec: 5 });
      assert.equal(slow.passed, false);
      assert.match(slow.reason, /TOO_SLOW/);
    });

    await withMockServer(async (req, res) => {
      await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ response: 'not json', eval_count: 20, eval_duration: 1_000_000_000 }));
    }, async (baseUrl) => {
      const badJson = await microSmokeTest({ engine: 'ollama', model_id: 'qwen2.5:3b', ollamaBaseUrl: baseUrl, expectJson: true });
      assert.equal(badJson.passed, false);
      assert.equal(badJson.valid_output, false);
    });
  });
});

describe('ProvisionRateLimiter', () => {
  it('enforces cooldown after 2 consecutive failures and max 2 pulls/hour/node', () => {
    let now = 1_000_000;
    const limiter = new ProvisionRateLimiter({ nowFn: () => now });
    assert.equal(limiter.canAttemptPull('node-1', 'qwen2.5:3b').ok, true);
    limiter.recordPullAttempt('node-1', 'qwen2.5:3b', { ok: false, nowMs: now });
    limiter.recordPullAttempt('node-1', 'qwen2.5:3b', { ok: false, nowMs: now + 1000 });
    const cd = limiter.canAttemptPull('node-1', 'qwen2.5:3b', now + 2000);
    assert.equal(cd.ok, false);
    assert.equal(cd.code, 'PULL_COOLDOWN_ACTIVE');

    const rl = new ProvisionRateLimiter({ nowFn: () => now });
    rl.recordPullAttempt('node-2', 'm1', { ok: true, nowMs: now });
    rl.recordPullAttempt('node-2', 'm2', { ok: true, nowMs: now + 1000 });
    const capped = rl.canAttemptPull('node-2', 'm3', now + 2000);
    assert.equal(capped.ok, false);
    assert.equal(capped.code, 'PULL_RATE_LIMIT_EXCEEDED');
  });
});

describe('executeProvisionPlan & quarantine feedback loop', () => {
  it('activates healthy model and updates Capability Router', async () => {
    const ledger = new ProvisionModelLedger();
    const rateLimiter = new ProvisionRateLimiter();
    const routerCalls = [];
    const capabilityRouter = { registerProvisionedModel: async (info) => routerCalls.push(info) };
    const plan = { target_node_id: 'node-1', target_slot_id: 'gpu0', engine: 'ollama', model_id: 'qwen2.5-coder:7b', estimated_disk_gb: 5 };
    const res = await executeProvisionPlan(plan, {
      ledger,
      rateLimiter,
      capabilityRouter,
      localPullFn: async () => ({ ok: true }),
      smokeTestFn: async () => ({ passed: true, tok_per_sec: 42 }),
      capability: 'coding'
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, PROVISION_MODEL_STATUS.ACTIVE);
    assert.equal(res.router_updated, true);
    assert.equal(routerCalls.length, 1);
    assert.equal(ledger.listActive({ node_id: 'node-1' }).length, 1);
  });

  it('quarantines failed model and AI Provisioner avoids re-selecting it', async () => {
    const ledger = new ProvisionModelLedger();
    const plan = { target_node_id: 'node-1', target_slot_id: 'gpu0', engine: 'ollama', model_id: 'qwen2.5-coder:7b', estimated_disk_gb: 5 };
    const res = await executeProvisionPlan(plan, {
      ledger,
      localPullFn: async () => ({ ok: true }),
      smokeTestFn: async () => ({ passed: false, tok_per_sec: 1.5, reason: 'TOO_SLOW' })
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, PROVISION_MODEL_STATUS.QUARANTINED);
    assert.equal(ledger.isQuarantined('qwen2.5-coder:7b', { node_id: 'node-1' }), true);

    const swarm = [{
      node_id: 'node-1',
      fact_sheet: {
        os: 'linux',
        host_state: 'IDLE',
        storage: [{ id: 'model0', mount: '/mnt/models', allow_models: true, free_gb: 100 }],
        compute_slots: [{ slot_id: 'gpu0', kind: 'cuda', vram_total_gb: 12, engines: ['ollama'] }]
      }
    }];
    const prompts = [];
    const planned = await planCapabilityProvision('coding', swarm, {
      guardrailOptions: { ledger },
      maxRetries: 1,
      callPlannerFn: async (prompt) => {
        prompts.push(prompt);
        return JSON.stringify({
          action: 'pull_model', target_node_id: 'node-1', target_slot_id: 'gpu0',
          engine: 'ollama', model_id: 'qwen2.5-coder:7b',
          estimated_vram_gb: 6, estimated_disk_gb: 5, evict_models: [], reasoning: 'try'
        });
      }
    });
    assert.match(prompts[0], /qwen2\.5-coder:7b/);
    assert.equal(planned.fallback, true);
    assert.equal(planned.plan.action, 'route_cloud_api');
    assert.equal(planned.rejection_history[0].violations[0].code, 'MODEL_QUARANTINED');
  });
});

describe('ProvisionModelLedger & lruCleanup', () => {
  it('soft-deletes stale (>14d) auto-pulled models and oldest model when disk > 80%', async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const ledger = new ProvisionModelLedger({ nowFn: () => now });

    ledger.recordModel({ node_id: 'n1', engine: 'ollama', model_id: 'stale-auto', auto_pulled: true, now: now - 15 * dayMs });
    ledger.recordModel({ node_id: 'n1', engine: 'ollama', model_id: 'manual-old', auto_pulled: false, now: now - 30 * dayMs });
    ledger.recordModel({ node_id: 'n1', engine: 'ollama', model_id: 'older-active', auto_pulled: true, now: now - 5 * dayMs });
    ledger.recordModel({ node_id: 'n1', engine: 'ollama', model_id: 'newest-active', auto_pulled: true, now: now - 1 * dayMs });

    const r1 = await lruCleanup(ledger, { now, maxAgeDays: 14, modelDiskUsedPercent: 50 });
    assert.deepEqual(r1.evicted.map((e) => e.model_id), ['stale-auto']);
    assert.equal(r1.evicted[0].soft_deleted, true);
    assert.equal(r1.evicted[0].status, PROVISION_MODEL_STATUS.EVICTED);
    assert.equal(r1.evicted[0].evict_reason, 'stale_over_14d');
    assert.ok(r1.kept.some((e) => e.model_id === 'manual-old'));

    ledger.touchModelUsage({ node_id: 'n1', engine: 'ollama', model_id: 'newest-active', now });
    const r2 = await lruCleanup(ledger, { now, maxAgeDays: 14, diskHighWaterPercent: 80, modelDiskUsedPercent: 85 });
    assert.deepEqual(r2.evicted.map((e) => e.model_id), ['older-active']);
    assert.equal(r2.evicted[0].evict_reason, 'disk_over_80pct');
    assert.ok(r2.kept.some((e) => e.model_id === 'newest-active'));
    assert.ok(r2.kept.some((e) => e.model_id === 'manual-old'));
  });
});
