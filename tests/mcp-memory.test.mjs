import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { McpMemoryStore } from '../src/mcp-memory-store.mjs';
import {
  CentralMemoryService,
  MCP_MEMORY_TOOLS,
  handleMcpMemoryRpc,
  buildMcpClientConfigs,
  estimateMemoryTokens,
  hasSharedMemoryTag
} from '../src/mcp-memory-service.mjs';
import { buildDirectSystemPrompt } from '../src/swarm.mjs';
import {
  McpMemoryProfileManager,
  normalizeProfileSlug,
  mergeProfileHarness,
  buildProfileCapabilityPrompt
} from '../src/mcp-memory-profiles.mjs';

function makeTempDir(prefix = 'tunlink-mcp-mem-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson({ port, method = 'POST', reqPath = '/mcp/memory', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: {
          ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

const HOST_ACTOR = { isAdmin: true, role: 'host', nodeId: 'host-01', agentName: 'host-admin', scopes: ['memory:admin', 'memory:write_shared'] };
const WORKER_ACTOR = { isAdmin: false, role: 'worker', nodeId: 'node-w1', agentName: 'ollama-worker', modelName: 'qwen3.5:35b' };
const SMALL_WORKER_ACTOR = { isAdmin: false, role: 'worker', nodeId: 'node-w2', agentName: 'small-worker', modelName: 'qwen2.5:7b', autoDraftSmallModel: true };
const OTHER_AGENT_ACTOR = { isAdmin: false, role: 'worker', nodeId: 'node-w9', agentName: 'other-agent' };

test('1. Upsert duplicate (namespace, key) updates in place without duplicating', async () => {
  const dir = makeTempDir();
  const store = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const svc = new CentralMemoryService({ store });
  try {
    const first = await svc.upsert(
      {
        namespace: 'shared/infra',
        key: 'host_hdd_model_layout',
        title: 'HDD layout v1',
        content: 'Models stored on /media/tun/HDD 2TB',
        tags: ['infra', 'hdd']
      },
      HOST_ACTOR
    );
    assert.equal(first.created, true);

    const second = await svc.upsert(
      {
        namespace: 'shared/infra',
        key: 'host_hdd_model_layout',
        title: 'HDD layout v2',
        content: 'Models stored on /media/tun/HDD 2TB and hot tier on SSD 120GB',
        tags: ['infra', 'hdd', 'ssd']
      },
      HOST_ACTOR
    );
    assert.equal(second.created, false);
    assert.equal(second.record.id, first.record.id);
    assert.equal(second.record.title, 'HDD layout v2');
    assert.equal(second.record.created_at, first.record.created_at);

    const stats = await svc.stats();
    assert.equal(stats.total, 1);
    assert.equal(stats.fts_count, 1);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2. FTS5 search handles Vietnamese diacritics/accentless (incl. đ/d) and cleans up on delete', async () => {
  const dir = makeTempDir();
  const store = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const svc = new CentralMemoryService({ store });
  try {
    const r1 = await svc.upsert(
      {
        namespace: 'project/tunlink',
        key: 'nas_os_rule',
        title: 'Quy tắc đường dẫn NAS',
        content: 'Chỉ cho phép phân vùng dữ liệu không chứa hệ điều hành làm ổ đĩa NAS chia sẻ.',
        tags: ['nas', 'duong-dan']
      },
      HOST_ACTOR
    );
    await svc.upsert(
      {
        namespace: 'project/my-app',
        key: 'arch_note',
        title: 'Kiến trúc tổng thể',
        content: 'Dịch vụ chạy cổng nội bộ qua mạng Tailscale.',
        tags: ['arch']
      },
      HOST_ACTOR
    );

    // Accentless query matching Vietnamese with diacritics & đ
    const res1 = await svc.search({ query: 'duong dan he dieu hanh', limit: 5 }, WORKER_ACTOR);
    assert.ok(res1.items.length >= 1);
    assert.equal(res1.items[0].key, 'nas_os_rule');
    assert.ok(res1.items[0].score > 0);

    // Diacritic query matching the same record
    const res2 = await svc.search({ query: 'đường dẫn phân vùng', limit: 5 }, WORKER_ACTOR);
    assert.ok(res2.items.length >= 1);
    assert.equal(res2.items[0].key, 'nas_os_rule');

    // Delete and confirm zero stale FTS5 hits
    await svc.delete({ id: r1.record.id }, HOST_ACTOR);
    const afterDel = await svc.search({ query: 'duong dan he dieu hanh', limit: 5 }, WORKER_ACTOR);
    assert.equal(afterDel.items.some((x) => x.key === 'nas_os_rule'), false);
    const stats = await svc.stats();
    assert.equal(stats.total, 1);
    assert.equal(stats.fts_count, 1);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3. ACL blocks regular workers from shared/project writes & deletes, isolates agent namespaces, routes small workers to pending drafts, and blocks secrets', async () => {
  const dir = makeTempDir();
  const store = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const svc = new CentralMemoryService({ store });
  try {
    const shared = await svc.upsert(
      {
        namespace: 'shared/infra',
        key: 'gateway_ip',
        title: 'Gateway IP',
        content: 'Swarm Gateway listens on port 48788 over Tailscale.'
      },
      HOST_ACTOR
    );

    // Regular worker can read shared/infra
    const got = await svc.get({ id: shared.record.id }, WORKER_ACTOR);
    assert.equal(got.record.key, 'gateway_ip');

    // Regular worker blocked from writing/deleting shared/infra
    await assert.rejects(
      () => svc.upsert({ namespace: 'shared/infra', key: 'bad_write', title: 'Bad', content: 'Polluted' }, WORKER_ACTOR),
      (e) => e.statusCode === 403 && e.code === 'MEMORY_ACL_DENIED'
    );
    await assert.rejects(
      () => svc.delete({ id: shared.record.id }, WORKER_ACTOR),
      (e) => e.statusCode === 403 && e.code === 'MEMORY_ACL_DENIED'
    );
    await assert.rejects(
      () => svc.upsert({ namespace: 'project/tunlink', key: 'bad_proj', title: 'Bad', content: 'Polluted' }, WORKER_ACTOR),
      (e) => e.statusCode === 403 && e.code === 'MEMORY_ACL_DENIED'
    );

    // Own agent namespace allowed, cross-agent blocked
    const own = await svc.upsert(
      { namespace: 'agent/node-w1/ollama-worker', key: 'pref', title: 'Pref', content: 'Prefer concise JSON replies.' },
      WORKER_ACTOR
    );
    assert.equal(own.record.namespace, 'agent/node-w1/ollama-worker');
    await assert.rejects(
      () => svc.get({ id: own.record.id }, OTHER_AGENT_ACTOR),
      (e) => e.statusCode === 403 && e.code === 'MEMORY_ACL_DENIED'
    );
    await assert.rejects(
      () => svc.upsert({ namespace: 'agent/node-w1/ollama-worker', key: 'hack', title: 'H', content: 'Cross write' }, OTHER_AGENT_ACTOR),
      (e) => e.statusCode === 403 && e.code === 'MEMORY_ACL_DENIED'
    );

    // Small worker (7B) writing to shared/infra is routed to pending/shared/infra as draft
    const routed = await svc.upsert(
      { namespace: 'shared/infra', key: 'new_node_note', title: 'Node Note', content: 'New worker GPU has 8GB VRAM.' },
      SMALL_WORKER_ACTOR
    );
    assert.equal(routed.routedToPending, true);
    assert.equal(routed.record.namespace, 'pending/shared/infra');
    assert.equal(routed.record.confidence, 'draft');

    // Draft hidden from default search
    const hiddenDraft = await svc.search({ query: 'worker GPU 8GB', include_drafts: false }, WORKER_ACTOR);
    assert.equal(hiddenDraft.items.some((x) => x.key === 'new_node_note'), false);

    // Host approves Draft -> Verified into shared/infra
    const approved = await svc.approve({ id: routed.record.id }, HOST_ACTOR);
    assert.equal(approved.record.namespace, 'shared/infra');
    assert.equal(approved.record.confidence, 'verified');
    const visibleAfterApprove = await svc.search({ query: 'worker GPU 8GB' }, WORKER_ACTOR);
    assert.equal(visibleAfterApprove.items.some((x) => x.key === 'new_node_note'), true);

    // Secret guard blocks API keys / Bearer tokens / ephemeral task leases
    await assert.rejects(
      () => svc.upsert({ namespace: 'shared/infra', key: 'leak', title: 'Leak', content: 'token sk-tl-abcdef1234567890abcdef' }, HOST_ACTOR),
      (e) => e.code === 'MEMORY_SECRET_BLOCKED' && e.statusCode === 400
    );
    await assert.rejects(
      () => svc.upsert({ namespace: 'shared/infra', key: 'task_lease:abc', title: 'Lease', content: '{"status":"LEASED","attempt_id":"1"}' }, HOST_ACTOR),
      (e) => e.code === 'MEMORY_EPHEMERAL_BLOCKED' && e.statusCode === 400
    );
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4. Pre-inject strictly caps tokens (<= MEMORY_INJECT_MAX_TOKENS), honors disable_memory_inject, and never throws on timeout', async () => {
  const dir = makeTempDir();
  const store = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const svc = new CentralMemoryService({ store });
  try {
    for (let i = 0; i < 6; i += 1) {
      await svc.upsert(
        {
          namespace: 'project/tunlink',
          key: `arch_long_${i}`,
          title: `Architecture decision ${i}`,
          content: `TunLink swarm gateway detail ${i}: `.repeat(25)
        },
        HOST_ACTOR
      );
    }

    const cap = 150;
    const injected = await svc.applyPreInjectToCallArgs(
      { prompt: 'Explain TunLink swarm gateway architecture', project: 'tunlink' },
      { maxTokens: cap, timeoutMs: 1000 }
    );
    assert.ok(injected.prompt.includes('<shared_memory>'));
    assert.ok(injected.prompt.includes('</shared_memory>'));
    assert.ok(injected.memoryInjectedTokens <= cap, `expected <= ${cap}, got ${injected.memoryInjectedTokens}`);
    const blockMatch = injected.prompt.match(/<shared_memory>[\s\S]*?<\/shared_memory>/);
    assert.ok(blockMatch);
    assert.ok(estimateMemoryTokens(blockMatch[0]) <= cap);

    // Disabled per task
    const disabled = await svc.applyPreInjectToCallArgs(
      { prompt: 'Explain TunLink swarm gateway', disable_memory_inject: true },
      { maxTokens: cap }
    );
    assert.equal(disabled.prompt.includes('<shared_memory>'), false);

    // Simulated slow/failing store never breaks task dispatch
    const slowStore = {
      search: () => new Promise((resolve) => setTimeout(() => resolve({ items: [] }), 600))
    };
    const slowSvc = new CentralMemoryService({ store: slowStore });
    const t0 = Date.now();
    const resSlow = await slowSvc.applyPreInjectToCallArgs(
      { prompt: 'Hello worker', project: 'tunlink' },
      { timeoutMs: 80 }
    );
    assert.equal(resSlow.prompt, 'Hello worker');
    assert.ok(Date.now() - t0 < 400);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5. Live /mcp/memory HTTP endpoint serves exact 5 MCP tools, handles real JSON-RPC calls, and supports JSONL + SQLite backups', async () => {
  const dir = makeTempDir();
  const backupPath = path.join(dir, 'backup.sqlite');
  const store = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const svc = new CentralMemoryService({ store });

  const server = http.createServer(async (req, res) => {
    if (req.url === '/mcp/memory' && req.method === 'POST') {
      const auth = req.headers.authorization;
      const actor = auth === 'Bearer host-token' ? HOST_ACTOR : (auth === 'Bearer worker-token' ? WORKER_ACTOR : null);
      if (!actor) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      }
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const rpcRes = await handleMcpMemoryRpc({ body: JSON.parse(raw), actor, service: svc, appVersion: '5.25.201' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rpcRes));
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    // 1. Unauthorized rejected
    const unauth = await httpJson({ port, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    assert.equal(unauth.status, 401);

    // 2. initialize
    const init = await httpJson({ port, headers: { Authorization: 'Bearer host-token' }, body: { jsonrpc: '2.0', id: 1, method: 'initialize' } });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.serverInfo.name, 'tunlink-mcp-memory');

    // 3. tools/list returns exact 5 tools
    const toolsList = await httpJson({ port, headers: { Authorization: 'Bearer host-token' }, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } });
    const names = toolsList.json.result.tools.map((t) => t.name);
    assert.deepEqual(names, ['memory_search', 'memory_get', 'memory_upsert', 'memory_delete', 'memory_list_namespaces']);
    assert.equal(MCP_MEMORY_TOOLS.length, 5);

    // 4. tools/call upsert -> get -> search -> list_namespaces -> delete
    const up = await httpJson({
      port,
      headers: { Authorization: 'Bearer host-token' },
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'memory_upsert',
          arguments: {
            namespace: 'shared/infra',
            key: 'tailscale_gw',
            title: 'Tailscale Gateway',
            content: 'Central memory served at /mcp/memory over Tailscale.',
            tags: ['tailscale', 'mcp']
          }
        }
      }
    });
    assert.equal(up.json.result.isError, undefined);
    const createdId = up.json.result.structuredContent.record.id;

    const getRes = await httpJson({
      port,
      headers: { Authorization: 'Bearer worker-token' },
      body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_get', arguments: { id: createdId } } }
    });
    assert.equal(getRes.json.result.structuredContent.record.key, 'tailscale_gw');

    const searchRes = await httpJson({
      port,
      headers: { Authorization: 'Bearer worker-token' },
      body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'Tailscale mcp' } } }
    });
    assert.equal(searchRes.json.result.structuredContent.items.length, 1);

    const nsRes = await httpJson({
      port,
      headers: { Authorization: 'Bearer worker-token' },
      body: { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'memory_list_namespaces', arguments: {} } }
    });
    assert.equal(nsRes.json.result.structuredContent.namespaces[0].namespace, 'shared/infra');

    // Worker delete denied via MCP isError
    const badDel = await httpJson({
      port,
      headers: { Authorization: 'Bearer worker-token' },
      body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'memory_delete', arguments: { id: createdId } } }
    });
    assert.equal(badDel.json.result.isError, true);
    assert.equal(badDel.json.result.structuredContent.code, 'MEMORY_ACL_DENIED');

    // Export JSONL & SQLite online backup before delete
    const snap = await svc.exportSnapshotJsonl(HOST_ACTOR);
    assert.equal(snap.count, 1);
    const bkp = await svc.backupSqlite(backupPath, HOST_ACTOR);
    assert.equal(bkp.ok, true);
    assert.ok(fs.statSync(backupPath).size > 0);

    // Host delete succeeds & re-import restores record
    const delRes = await httpJson({
      port,
      headers: { Authorization: 'Bearer host-token' },
      body: { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'memory_delete', arguments: { namespace: 'shared/infra', key: 'tailscale_gw' } } }
    });
    assert.equal(delRes.json.result.structuredContent.deleted, true);

    const reimp = await svc.importSnapshotJsonl(snap.jsonl, HOST_ACTOR);
    assert.equal(reimp.imported, 1);
    assert.equal((await svc.stats()).total, 1);

    // Client config snippet generator never leaks raw tokens
    const cfgs = buildMcpClientConfigs({ tailscaleUrl: 'http://100.64.1.10:48788' });
    assert.equal(cfgs.endpoint, 'http://100.64.1.10:48788/mcp/memory');
    assert.ok(JSON.stringify(cfgs).includes('<YOUR_TUNLINK_API_KEY>'));
  } finally {
    await new Promise((r) => server.close(r));
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('6. Multi-Profile Manager: CRUD, persistence, secret guard, shared-db namespace isolation, isolated-db physical isolation, Swarm policy, concurrent routing & locked API key', async () => {
  const dir = makeTempDir('tunlink-mcp-prof-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const mgr = new McpMemoryProfileManager({ dataDir: dir, sharedStore });

  try {
    // Built-in default exists and cannot be deleted
    assert.equal(mgr.listProfiles().length, 1);
    assert.equal(mgr.listProfiles()[0].slug, 'default');
    await assert.rejects(() => mgr.deleteProfile('default'), (e) => e.code === 'MEMORY_PROFILE_PROTECTED');

    // Secret guard blocks API key in systemInstruction
    assert.throws(
      () => mgr.upsertProfile({ slug: 'bad', name: 'Bad', systemInstruction: 'use sk-tl-abcdef1234567890abcdef' }),
      (e) => e.code === 'MEMORY_SECRET_BLOCKED'
    );

    // Create shared-db profiles alpha & beta + isolated-db profile secret-client
    const alpha = mgr.upsertProfile({
      slug: 'alpha',
      name: 'Project Alpha',
      storageMode: 'shared-db',
      readNamespaces: ['shared/infra', 'project/alpha'],
      defaultNamespace: 'project/alpha',
      workerWritePolicy: 'auto-draft',
      enginePreference: 'strata',
      modelPreference: 'qwen3.6:latest',
      maxTokens: 200,
      systemInstruction: 'Alpha uses strict TypeScript.'
    }, { nodeId: 'host-01' });
    assert.equal(alpha.created, true);

    mgr.upsertProfile({
      slug: 'beta',
      name: 'Project Beta',
      storageMode: 'shared-db',
      readNamespaces: ['project/beta'],
      defaultNamespace: 'project/beta',
      workerWritePolicy: 'strict',
      autoInject: false
    }, { nodeId: 'host-01' });

    mgr.upsertProfile({
      slug: 'secret-client',
      name: 'Secret Client',
      storageMode: 'isolated-db',
      readNamespaces: ['project/secret-client'],
      defaultNamespace: 'project/secret-client'
    }, { nodeId: 'host-01' });

    // Shared-db namespace isolation between alpha and beta
    const bAlpha = mgr.getServiceForProfile('alpha');
    const bBeta = mgr.getServiceForProfile('beta');
    const bIso = mgr.getServiceForProfile('secret-client');

    await bAlpha.service.upsert({ key: 'alpha_arch', title: 'Alpha Arch', content: 'Alpha uses Fastify gateway.', profile: bAlpha.profile }, HOST_ACTOR, { profile: bAlpha.profile });
    await bBeta.service.upsert({ key: 'beta_arch', title: 'Beta Arch', content: 'Beta uses GraphQL gateway.', profile: bBeta.profile }, HOST_ACTOR, { profile: bBeta.profile });
    await bIso.service.upsert({ key: 'client_nda', title: 'NDA Info', content: 'Confidential gateway rule.', profile: bIso.profile }, HOST_ACTOR, { profile: bIso.profile });

    // Concurrent MCP calls across alpha & beta never leak across profiles
    const [resA, resB] = await Promise.all([
      handleMcpMemoryRpc({
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'gateway' } } },
        actor: WORKER_ACTOR,
        service: bAlpha.service,
        profile: bAlpha.profile
      }),
      handleMcpMemoryRpc({
        body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'gateway' } } },
        actor: WORKER_ACTOR,
        service: bBeta.service,
        profile: bBeta.profile
      })
    ]);
    const keysA = resA.result.structuredContent.items.map((x) => x.key);
    const keysB = resB.result.structuredContent.items.map((x) => x.key);
    assert.deepEqual(keysA, ['alpha_arch']);
    assert.deepEqual(keysB, ['beta_arch']);

    // Isolated DB is physically stored in its own sqlite file & invisible in shared DB
    assert.ok(fs.existsSync(path.join(dir, 'mcp-memory-secret-client.sqlite')));
    const sharedSearch = await mgr.getServiceForProfile('default').service.search({ query: 'Confidential gateway' }, HOST_ACTOR);
    assert.equal(sharedSearch.items.some((x) => x.key === 'client_nda'), false);

    // Worker write policy: alpha auto-drafts into pending/project/alpha; beta rejects with 403
    const alphaDraft = await bAlpha.service.upsert(
      { namespace: 'project/alpha', key: 'w_note', title: 'Note', content: 'Worker suggestion for alpha', profile: bAlpha.profile },
      WORKER_ACTOR,
      { profile: bAlpha.profile }
    );
    assert.equal(alphaDraft.routedToPending, true);
    assert.equal(alphaDraft.record.namespace, 'pending/project/alpha');
    assert.equal(alphaDraft.record.confidence, 'draft');

    await assert.rejects(
      () => bBeta.service.upsert({ namespace: 'project/beta', key: 'w_bad', title: 'Bad', content: 'Should block', profile: bBeta.profile }, WORKER_ACTOR, { profile: bBeta.profile }),
      (e) => e.statusCode === 403 && e.code === 'MEMORY_ACL_DENIED'
    );

    // Profile Swarm policy applies engine/model defaults, <project_policy>, and respects autoInject:false
    const injectedAlpha = await bAlpha.service.applyPreInjectToCallArgs(
      { prompt: 'Explain gateway' },
      { profile: bAlpha.profile, timeoutMs: 1000 }
    );
    assert.equal(injectedAlpha.engine, 'strata');
    assert.equal(injectedAlpha.model, 'qwen3.6:latest');
    assert.ok(injectedAlpha.prompt.includes('<project_policy profile="alpha">'));
    assert.ok(injectedAlpha.prompt.includes('Alpha uses strict TypeScript.'));
    assert.ok(injectedAlpha.prompt.includes('<shared_memory>'));
    assert.ok(injectedAlpha.memoryInjectedTokens <= 200);

    const skippedBeta = await bBeta.service.applyPreInjectToCallArgs(
      { prompt: 'Explain gateway' },
      { profile: bBeta.profile, timeoutMs: 1000 }
    );
    assert.equal(skippedBeta.prompt, 'Explain gateway');

    // Locked API key cannot be overridden by ?profile=beta
    const locked = mgr.resolveProfileForRequest({ explicitSlug: 'beta', keyProfile: 'alpha', lockKeyProfile: true });
    assert.equal(locked.slug, 'alpha');
    const unlocked = mgr.resolveProfileForRequest({ explicitSlug: 'beta', keyProfile: 'alpha', lockKeyProfile: false });
    assert.equal(unlocked.slug, 'beta');

    // Client config generator creates unique serverKey and ?profile= URL
    const cfgs = buildMcpClientConfigs({ tailscaleUrl: 'http://100.64.1.10:48788', profileSlug: 'alpha' });
    assert.equal(cfgs.serverKey, 'tunlink-memory-alpha');
    assert.equal(cfgs.endpoint, 'http://100.64.1.10:48788/mcp/memory?profile=alpha');
    assert.ok(cfgs.antigravity.mcpServers['tunlink-memory-alpha']);
    assert.ok(cfgs.opencode.mcp['tunlink-memory-alpha']);
    assert.ok(cfgs.hermes.mcp_servers['tunlink-memory-alpha']);

    // Persistence across manager reload & non-destructive delete
    const sharedStore2 = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
    const mgr2 = new McpMemoryProfileManager({ dataDir: dir, sharedStore: sharedStore2 });
    try {
      assert.ok(mgr2.getProfile('alpha'));
      assert.ok(mgr2.getProfile('secret-client'));
      await mgr2.deleteProfile('secret-client');
      assert.equal(mgr2.getProfile('secret-client'), null);
      assert.ok(fs.existsSync(path.join(dir, 'mcp-memory-secret-client.sqlite')), 'deleting profile must not destroy DB file');
    } finally {
      await mgr2.closeAll();
    }
  } finally {
    await mgr.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('7. 2-row layout (unified header + docked tab bar underneath), no duplicate version, logout confirm modal & 2K 3-column shell', () => {
  const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.resolve('public/style.css'), 'utf8');
  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  const fsBar = fs.readFileSync(path.resolve('public/failsafe-bar.js'), 'utf8');
  const gtkPy = fs.readFileSync(path.resolve('desktop/linux/tunlink-desktop-gtk.py'), 'utf8');
  const wsTabsJs = fs.readFileSync(path.resolve('public/workspace-tabs-bar.js'), 'utf8');

  // 1. Unified single-row header has left nav controls, centered Logo+Version+IP, right switchers, NO subtitle or duplicate tab/cmd buttons
  const headerStart = indexHtml.indexOf('<header class="site-header">');
  const headerEnd = indexHtml.indexOf('</header>', headerStart);
  const headerHtml = indexHtml.slice(headerStart, headerEnd);
  assert.ok(headerHtml.includes('class="header-left-controls"'));
  assert.equal(headerHtml.includes('id="btn-hdr-new-tab"'), false, 'duplicate +Tab button must be removed from header');
  assert.equal(headerHtml.includes('id="btn-hdr-cmd-palette"'), false, 'duplicate cmd palette button must be removed from header');
  assert.ok(headerHtml.includes('header-brand-center'));
  assert.ok(headerHtml.includes('id="badge-version"'));
  assert.ok(headerHtml.includes('id="header-domain-pill"'));
  assert.equal(headerHtml.includes('<p class="subtitle'), false, 'header subtitle note must be removed');
  assert.equal(headerHtml.includes('id="btn-header-quick-join-swarm"'), false);
  assert.equal(headerHtml.includes('id="btn-header-guide"'), false);
  assert.equal(headerHtml.includes('id="btn-header-quick-help"'), false);
  assert.equal(headerHtml.includes('id="btn-header-theme-toggle"'), false);
  assert.ok(headerHtml.includes('id="header-profile-switcher"'));
  assert.ok(headerHtml.includes('id="header-swarm-switcher"'));
  assert.ok(headerHtml.includes('id="btn-swarm-menu-logout"'));
  assert.ok(headerHtml.includes('id="update-pill"'));
  assert.ok(headerHtml.includes('clickable-pill hidden'));

  // 2. Row 2: docked tab bar sits directly beneath </header>, always visible on #web-shell; GTK native bar auto-hides for exact 2 rows
  const dockPos = indexHtml.indexOf('<div id="ws-tabbar-dock"');
  const appPos = indexHtml.indexOf('<div class="app">', headerEnd);
  assert.ok(dockPos > headerEnd && dockPos < appPos, 'ws-tabbar-dock must sit directly between </header> and <div class="app">');
  assert.ok(wsTabsJs.includes("getElementById('ws-tabbar-dock')"));
  assert.ok(wsTabsJs.includes("tl-ws-docked"));
  assert.equal(wsTabsJs.includes('state.tabs.length === 0 && !state.splitId'), false, 'tab bar must stay visible as Row 2 on #web-shell');
  assert.ok(fsBar.includes('html.tl-unified-header'));
  assert.ok(appJs.includes("classList.add('tl-unified-header')"));
  assert.ok(appJs.includes("classList.add('tl-native-topbar-hidden')"));
  assert.ok(appJs.includes('setNativeTopBarVisible(false)'));
  assert.ok(gtkPy.includes('elif cmd == "set_native_topbar_visible":'));
  assert.ok(gtkPy.includes('topbar.set_visible(v)'));
  assert.equal(gtkPy.includes('lbl_status = Gtk.Label(label=f"TunLink Desktop v{APP_VERSION}")'), false, 'GTK top bar must not duplicate version');
  assert.ok(gtkPy.includes('btn_profile = Gtk.MenuButton'));
  assert.ok(gtkPy.includes('elif cmd == "sync_memory_profiles":'));
  assert.ok(styleCss.includes('html.tl-native-topbar.tl-native-topbar-hidden .hdr-nav-group'));

  // 3. Quick Help moved next to Guide in left sidebar
  const guidePos = indexHtml.indexOf('href="/guide"');
  const qhPos = indexHtml.indexOf('id="btn-sidebar-quick-help"');
  assert.ok(guidePos !== -1 && qhPos > guidePos && qhPos - guidePos < 350, 'Quick Help must sit right next to Guide in left sidebar');

  // 4. Swarm logout confirmation modal & Settings button exist and work cleanly
  assert.ok(indexHtml.includes('id="swarm-logout-confirm-modal"'));
  assert.ok(indexHtml.includes('id="btn-cancel-swarm-logout"'));
  assert.ok(indexHtml.includes('id="btn-confirm-swarm-logout"'));
  assert.ok(appJs.includes('function confirmSwarmLogoutModal()'));
  assert.ok(appJs.includes('const confirmed = await confirmSwarmLogoutModal();'));

  // 5. Centered 3-zone header grid + 2K 3-column flex viewport shell (header migrated to responsive flex in v5.25.241)
  assert.ok(styleCss.includes('.site-header .header-inner'));
  assert.ok(styleCss.includes('justify-content: space-between;'));
  assert.ok(styleCss.includes('height: 100dvh;'));
  assert.ok(styleCss.includes('box-sizing: border-box;'));
  assert.ok(styleCss.includes('padding-bottom: 48px;'));
  assert.ok(styleCss.includes('scroll-padding-bottom: 48px;'));
  assert.ok(wsTabsJs.includes('flex: 1 !important;'));
  assert.ok(wsTabsJs.includes('box-sizing: border-box !important;'));

  // 6. Swarm switch reloads profiles from the new Swarm Host safely
  const swStart = appJs.indexOf('async function switchActiveSwarm(');
  const swEnd = appJs.indexOf('function startRenameSwarm(', swStart);
  const swFn = appJs.slice(swStart, swEnd);
  assert.ok(swFn.includes('refreshHeaderMemoryProfiles(true)'), 'switchActiveSwarm must reload profiles from new Swarm Host');
  assert.ok(swFn.includes('safeReadJson(res)'));
  assert.equal(swFn.includes('.json('), false);

  assert.ok(appJs.includes('tunlink_mcp_memory_profile::${swarmKey}'));
  assert.ok(appJs.includes('window.selectMcpMemoryProfile'));
  assert.ok(appJs.includes('window.refreshHeaderMemoryProfiles'));
});

test('8. Profile creation regressions: Vietnamese slug/namespace normalization, direct /memory binding, per-Swarm persistence & form UX', async () => {
  // Backend normalization checks
  assert.equal(normalizeProfileSlug('Dự án Điện Tử'), 'du-an-dien-tu');
  assert.equal(normalizeProfileSlug('Đường_Dẫn 01'), 'duong_dan-01');

  const dir = makeTempDir('tunlink-mcp-prof-reg-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const mgr = new McpMemoryProfileManager({ dataDir: dir, sharedStore });

  try {
    const vn = mgr.upsertProfile({
      slug: 'Dự án Điện Tử',
      name: 'Dự án Điện Tử',
      defaultNamespace: 'project/',
      readNamespaces: []
    }, { nodeId: 'host-01' });
    assert.equal(vn.profile.slug, 'du-an-dien-tu');
    assert.equal(vn.profile.defaultNamespace, 'project/du-an-dien-tu');
    assert.deepEqual(vn.profile.readNamespaces, ['shared/infra', 'project/du-an-dien-tu', 'profile/du-an-dien-tu/']);

    const bare = mgr.upsertProfile({
      slug: 'my-app',
      name: 'My App',
      defaultNamespace: 'my-app',
      readNamespaces: []
    }, { nodeId: 'host-01' });
    assert.equal(bare.profile.defaultNamespace, 'project/my-app');
    assert.deepEqual(bare.profile.readNamespaces, ['shared/infra', 'project/my-app', 'profile/my-app/']);

    const spaced = mgr.upsertProfile({
      slug: 'my-app',
      name: 'My App',
      defaultNamespace: 'project/Dự án App'
    }, { nodeId: 'host-01' });
    assert.equal(spaced.profile.defaultNamespace, 'project/du-an-app');

    assert.throws(
      () => mgr.upsertProfile({ slug: 'bad-ns', name: 'Bad NS', defaultNamespace: 'invalid/ns' }, { nodeId: 'host-01' }),
      (e) => e.code === 'MEMORY_INVALID_NAMESPACE'
    );
  } finally {
    await mgr.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Frontend regression checks
  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');

  const initStart = appJs.indexOf('(function initMcpMemoryUi()');
  const initBlock = appJs.slice(initStart);
  assert.ok(initBlock.includes('function bootMcpMemoryUi()'));
  assert.ok(initBlock.includes('bindOnce();'));
  assert.ok(initBlock.includes("memTab && !memTab.classList.contains('hidden')"));
  assert.ok(initBlock.includes('refreshAll();'));
  assert.ok(initBlock.includes('const derivedSlug = toClientProfileSlug(rawSlug || rawName);'));
  assert.ok(initBlock.includes('showProfileFormError(`❌ ${msg}`);'));

  // Only saveProfileForSwarm should write the legacy key
  const legacyWriteMatches = initBlock.match(/localStorage\.setItem\(['"]tunlink_mcp_memory_profile['"]/g) || [];
  assert.equal(legacyWriteMatches.length, 1, 'Only saveProfileForSwarm may write legacy tunlink_mcp_memory_profile key');
  assert.ok((initBlock.match(/saveProfileForSwarm\(/g) || []).length >= 4);

  // HTML form sanity
  assert.ok(/<form\s+id="mcp-prof-form"[^>]*\bnovalidate\b/.test(indexHtml), '#mcp-prof-form must have novalidate to avoid silent WebKitGTK blocking');
  assert.ok(indexHtml.includes('id="mcp-prof-form-error"'));
  assert.ok(indexHtml.includes('id="btn-mcp-prof-submit"'));
  assert.ok(indexHtml.includes('id="mcp-prof-max-tokens" type="number" min="60" max="4000" step="1"'));
  assert.equal(
    /<label[^>]*>\s*<label class="checkbox-inline"><input type="checkbox" id="mcp-prof-auto-inject"/.test(indexHtml),
    false,
    'mcp-prof-auto-inject must not be wrapped in nested <label>'
  );
});

test('9. Profile bundle: Harness, Skills, Rules & Plugins persistence, secret guard, merge & Chat AI integration', async () => {
  const dir = makeTempDir('tunlink-mcp-prof-bundle-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const mgr = new McpMemoryProfileManager({ dataDir: dir, sharedStore });

  try {
    // Secret guard blocks API key inside skill/rule/harness content
    assert.throws(
      () => mgr.upsertProfile({
        slug: 'leak-skill',
        name: 'Leak Skill',
        skills: [{ name: 'Bad', content: 'use sk-tl-abcdef1234567890abcdef' }]
      }),
      (e) => e.code === 'MEMORY_SECRET_BLOCKED'
    );
    assert.throws(
      () => mgr.upsertProfile({
        slug: 'leak-rule',
        name: 'Leak Rule',
        rules: [{ name: 'Bad', content: 'Authorization: Bearer abcdefghijklmnopqrstuvwx' }]
      }),
      (e) => e.code === 'MEMORY_SECRET_BLOCKED'
    );
    assert.throws(
      () => mgr.upsertProfile({
        slug: 'leak-harness',
        name: 'Leak Harness',
        harness: { verifyChecklist: 'sk-tl-abcdef1234567890abcdef' }
      }),
      (e) => e.code === 'MEMORY_SECRET_BLOCKED'
    );

    const saved = mgr.upsertProfile({
      slug: 'bundled',
      name: 'Bundled Profile',
      harness: {
        stackLabel: 'Node ESM',
        testCommand: 'node --test',
        protectedPaths: ['data/', '.env'],
        verifyChecklist: 'Run tests before push.'
      },
      rules: [
        { id: 'r-normal', name: 'Normal Rule', priority: 'normal', content: 'Keep diffs small.', enabled: true },
        { id: 'r-always', name: 'Always Rule', priority: 'always', content: 'No fake results.', enabled: true },
        { id: 'r-off', name: 'Disabled Rule', priority: 'always', content: 'Should not appear.', enabled: false }
      ],
      skills: [
        { id: 's-global', name: 'Token Saver', triggerKeywords: [], content: 'Be concise.', enabled: true },
        { id: 's-debug', name: 'Debug Skill', triggerKeywords: ['bug', 'lỗi'], content: 'Find root cause first.', enabled: true },
        { id: 's-other', name: 'CSS Skill', triggerKeywords: ['css', 'animation'], content: 'Use transform only.', enabled: true },
        { id: 's-off', name: 'Off Skill', triggerKeywords: [], content: 'Disabled content.', enabled: false }
      ],
      plugins: [
        { id: 'p-sp', name: 'Superpowers', source: 'antigravity', description: 'Dev workflow', capabilities: ['tdd', 'debug'], enabled: true },
        { id: 'p-off', name: 'Disabled Plugin', source: 'other', description: 'Hidden', capabilities: ['x'], enabled: false }
      ]
    }, { nodeId: 'host-01' });

    assert.equal(saved.profile.harness.stackLabel, 'Node ESM');
    assert.equal(saved.profile.skills.length, 4);
    assert.equal(saved.profile.rules.length, 3);
    assert.equal(saved.profile.plugins.length, 2);

    // Partial update preserves existing bundle intact
    const patched = mgr.upsertProfile({
      slug: 'bundled',
      name: 'Bundled Profile v2'
    }, { nodeId: 'host-01' });
    assert.equal(patched.profile.name, 'Bundled Profile v2');
    assert.equal(patched.profile.harness.testCommand, 'node --test');
    assert.equal(patched.profile.skills.length, 4);
    assert.equal(patched.profile.rules.length, 3);
    assert.equal(patched.profile.plugins.length, 2);

    // Persistence across reload
    const sharedStore2 = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
    const mgr2 = new McpMemoryProfileManager({ dataDir: dir, sharedStore: sharedStore2 });
    try {
      const reloaded = mgr2.getProfile('bundled');
      assert.equal(reloaded.harness.stackLabel, 'Node ESM');
      assert.equal(reloaded.skills.length, 4);
      assert.equal(reloaded.plugins.length, 2);

      // mergeProfileHarness unions protectedPaths & preserves non-empty overrides
      const mergedH = mergeProfileHarness(
        { stackLabel: 'Base', buildCommand: 'node --check', protectedPaths: ['src/auth.mjs'], verifyChecklist: 'Base check.' },
        reloaded
      );
      assert.equal(mergedH.stackLabel, 'Node ESM');
      assert.equal(mergedH.buildCommand, 'node --check');
      assert.ok(mergedH.protectedPaths.includes('src/auth.mjs'));
      assert.ok(mergedH.protectedPaths.includes('data/'));
      assert.ok(mergedH.verifyChecklist.includes('Run tests before push.'));
      assert.ok(mergedH.verifyChecklist.includes('Base check.'));

      // buildProfileCapabilityPrompt honors priority, keyword matching & enabled flags
      const promptBlock = buildProfileCapabilityPrompt(reloaded, { instruction: 'Sửa lỗi bug này giúp anh' });
      assert.ok(promptBlock.includes('<profile_bundle profile="bundled"'));
      assert.ok(promptBlock.includes('Node ESM'));
      assert.ok(promptBlock.indexOf('Always Rule') < promptBlock.indexOf('Normal Rule'));
      assert.equal(promptBlock.includes('Disabled Rule'), false);
      assert.ok(promptBlock.includes('Token Saver'));
      assert.ok(promptBlock.includes('Debug Skill'));
      assert.equal(promptBlock.includes('CSS Skill'), false);
      assert.equal(promptBlock.includes('Off Skill'), false);
      assert.ok(promptBlock.includes('Superpowers'));
      assert.equal(promptBlock.includes('Disabled Plugin'), false);
    } finally {
      await mgr2.closeAll();
    }
  } finally {
    await mgr.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Static integration checks across Chat AI & backend
  const chatHtml = fs.readFileSync(path.resolve('public/chat.html'), 'utf8');
  const chatJs = fs.readFileSync(path.resolve('public/chat.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  const swarmMjs = fs.readFileSync(path.resolve('src/swarm.mjs'), 'utf8');
  assert.ok(chatHtml.includes('id="hdr-chat-profile"'));
  assert.ok(chatHtml.includes('id="btn-sr-pack-to-profile"'));
  assert.ok(chatJs.includes('memoryProfile: getActiveChatMemoryProfile()'));
  assert.ok(serverMjs.includes('memoryProfile: chatProfSlug') || serverMjs.includes("memoryProfile: String(body.memoryProfile || body.profile || '').trim().toLowerCase()"));
  assert.ok(swarmMjs.includes('buildProfileCapabilityPrompt'));
  assert.ok(swarmMjs.includes('mergeProfileHarness'));
});

test('10. Anti-duplicate <shared_memory> & task-aware buildDirectSystemPrompt fast_chat <= 4000 chars', async () => {
  assert.equal(hasSharedMemoryTag({ prompt: 'hello' }), false);
  assert.equal(hasSharedMemoryTag({ prompt: '<shared_memory>\n- item\n</shared_memory>' }), true);
  assert.equal(hasSharedMemoryTag({ messages: [{ role: 'system', content: 'prefix <shared_memory>x</shared_memory>' }] }), true);

  const dir = makeTempDir('tunlink-mcp-dedup-');
  const store = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const svc = new CentralMemoryService({ store, getConfig: () => ({ memoryAutoInject: true, memoryInjectMaxTokens: 400 }) });
  try {
    await svc.upsert({ namespace: 'shared/infra', key: 'k1', title: 'K1', content: 'Important fact about cluster.' }, HOST_ACTOR);
    const already = {
      messages: [
        { role: 'system', content: 'Sys\n<shared_memory>\n- [shared/infra/k1] K1: existing\n</shared_memory>' },
        { role: 'user', content: 'cluster fact' }
      ]
    };
    const res = await svc.applyPreInjectToCallArgs(already, { timeoutMs: 1000 });
    const count = (res.messages[0].content.match(/<shared_memory>/g) || []).length;
    assert.equal(count, 1, 'must not inject <shared_memory> twice');
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const fastSys = buildDirectSystemPrompt({
    nodeName: 'Node-A',
    instruction: 'Chào bạn, hôm nay khỏe không?',
    projectId: '',
    activeNumCtx: 32768,
    identityHotHeader: 'I'.repeat(2000),
    guideHint: 'GUIDE_SHOULD_DROP ' + 'G'.repeat(3000),
    vmHint: 'VM_SHOULD_DROP ' + 'V'.repeat(1000),
    toolsHint: 'TOOLS_SHOULD_DROP ' + 'T'.repeat(1000),
    cloudHint: 'CLOUD_SHOULD_DROP ' + 'C'.repeat(1000),
    memoryHint: 'M'.repeat(2500)
  });
  assert.ok(fastSys.length <= 4000, `fast_chat system prompt exceeded 4000 chars: ${fastSys.length}`);
  assert.equal(fastSys.includes('GUIDE_SHOULD_DROP'), false);
  assert.equal(fastSys.includes('VM_SHOULD_DROP'), false);
  assert.equal(fastSys.includes('TOOLS_SHOULD_DROP'), false);
});
