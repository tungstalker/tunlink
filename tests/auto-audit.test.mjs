// Auto-audit regression tests (v5.19.3).
// Covers: concurrency slots (no leak / no over-subscription), retry + failover on
// 429 / transient errors, corrupt config & vault recovery, and node-slot bounds.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-audit-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;
process.env.TUNLINK_AI_MAX_CONCURRENCY = '4';
delete process.env.TUNLINK_PORT;
delete process.env.TUNLINK_DISCOVERY_PORT;

const {
  Semaphore,
  withRetry,
  HttpStatusError,
  parseRetryAfterMs,
  isRetryableError
} = await import('../src/concurrency-guard.mjs');
const {
  syncNodeSlots,
  adoptCanonicalNodeSlots,
  assignNodeSlot,
  parseSlotRoute
} = await import('../src/slots.mjs');
const { loadConfig, getOsUsername, CONFIG_PATH } = await import('../src/config.mjs');
const { AiPoolManager } = await import('../src/ai-pool.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startApiServer() {
  const calls = { p1: 0, p2: 0, p3: 0 };
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (url.startsWith('/p1/')) {
        calls.p1 += 1;
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
        res.end(JSON.stringify({ error: 'rate limited' }));
        return;
      }
      if (url.startsWith('/p2/')) {
        calls.p2 += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Phản hồi từ worker dự phòng' } }],
          usage: { total_tokens: 12 }
        }));
        return;
      }
      if (url.startsWith('/p3/')) {
        calls.p3 += 1;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>captive portal</html>');
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, calls, port: server.address().port });
    });
  });
}

test('slot semaphore caps concurrent work and drains back to zero', async () => {
  const sem = new Semaphore(4, { name: 'test-slots' });
  let active = 0;
  let peak = 0;
  const jobs = Array.from({ length: 32 }, () => sem.run(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(5);
    active -= 1;
  }));
  await Promise.all(jobs);
  assert.equal(peak, 4, 'không được vượt quá 4 slot');
  assert.equal(sem.active, 0, 'không được rò rỉ slot');
  assert.equal(sem.pending, 0);
  assert.equal(sem.completed, 32);
});

test('slot semaphore releases even when the worker throws', async () => {
  const sem = new Semaphore(2, { name: 'test-throw' });
  const jobs = Array.from({ length: 8 }, () => sem.run(async () => {
    await sleep(2);
    throw new Error('worker crashed');
  }).catch(() => {}));
  await Promise.all(jobs);
  assert.equal(sem.active, 0, 'slot phải được trả trong finally');
  assert.equal(sem.pending, 0);
  assert.equal(sem.completed, 8);
});

test('slot semaphore times out a waiting caller without corrupting counters', async () => {
  const sem = new Semaphore(1, { name: 'test-timeout' });
  const release = await sem.acquire();
  await assert.rejects(
    sem.acquire({ timeoutMs: 30 }),
    (err) => err.code === 'SEMAPHORE_TIMEOUT'
  );
  assert.equal(sem.active, 1);
  assert.equal(sem.pending, 0);
  release();
  release(); // idempotent: a double release must never make active negative
  assert.equal(sem.active, 0);
  assert.equal(sem.pending, 0);
});

test('withRetry retries 429 then succeeds and honours Retry-After', async () => {
  const delays = [];
  let calls = 0;
  const result = await withRetry(async () => {
    calls += 1;
    if (calls === 1) throw new HttpStatusError(429, 'HTTP 429: busy', { retryAfterMs: 20 });
    return 'ok';
  }, {
    attempts: 3,
    baseDelayMs: 5,
    maxDelayMs: 100,
    onRetry: ({ delayMs }) => delays.push(delayMs)
  });
  assert.equal(result, 'ok');
  assert.equal(calls, 2);
  assert.ok(delays[0] >= 19, `phải chờ theo Retry-After, nhận ${delays[0]}ms`);
});

test('withRetry does not retry a client error (400)', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => {
    calls += 1;
    throw new HttpStatusError(400, 'HTTP 400: bad request');
  }, { attempts: 3, baseDelayMs: 1 }), /HTTP 400/);
  assert.equal(calls, 1);
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(isRetryableError(new HttpStatusError(503, 'HTTP 503')), true);
});

test('AI pool fails over from a 429 provider to the backup provider and frees its slot', async () => {
  const { server, calls, port } = await startApiServer();
  try {
    const pool = new AiPoolManager();
    pool.vault.apiProviders = [];
    pool.upsertApiProvider({
      id: 'audit-p1', provider: 'custom', name: 'Provider 1', protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/p1`, model: 'mock-1', apiKey: 'test-key-1', priority: 1
    });
    pool.upsertApiProvider({
      id: 'audit-p2', provider: 'custom', name: 'Provider 2', protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/p2`, model: 'mock-2', apiKey: 'test-key-2', priority: 2
    });

    const out = await pool.callExternalApi({ prompt: 'xin chào', workerNodeId: 'node-audit' });
    assert.equal(out.ok, true);
    assert.equal(out.providerId, 'audit-p2');
    assert.match(out.reply, /dự phòng/);
    assert.equal(calls.p1, 2, 'provider 429 phải được thử lại trước khi chuyển máy');
    assert.equal(calls.p2, 1);
    assert.ok(pool.vault.apiProviders.find((p) => p.id === 'audit-p1').stats.cooldownUntil, 'provider 429 phải vào cooldown');
    assert.equal(pool.apiCallSlots.stats.active, 0, 'slot phải được giải phóng sau failover');
    assert.equal(pool.apiCallSlots.stats.pending, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('AI pool reports a non-JSON provider reply and still releases the slot', async () => {
  const { server, port } = await startApiServer();
  try {
    const pool = new AiPoolManager();
    pool.vault.apiProviders = [];
    pool.upsertApiProvider({
      id: 'audit-p3', provider: 'custom', name: 'Provider HTML', protocol: 'openai',
      baseUrl: `http://127.0.0.1:${port}/p3`, model: 'mock-3', apiKey: 'test-key-3'
    });
    await assert.rejects(
      pool.callExternalApi({ prompt: 'xin chào' }),
      /không phải JSON/
    );
    assert.equal(pool.apiCallSlots.stats.active, 0);
    assert.equal(pool.apiCallSlots.stats.pending, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('corrupt AI vault is backed up instead of being silently overwritten', () => {
  const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-corrupt-vault-'));
  try {
    const vaultPath = path.join(isoDir, 'ai-pool.vault.json');
    fs.writeFileSync(vaultPath, '{ this is not json', 'utf8');
    const pool = new AiPoolManager({ vaultPath, isTest: true });
    assert.deepEqual(pool.vault.apiProviders, []);
    const backups = fs.readdirSync(isoDir).filter((f) => f.startsWith('ai-pool.vault.json.corrupt-'));
    assert.ok(backups.length >= 1, 'phải giữ bản vault hỏng để phục hồi');
    pool.save();
    const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    assert.equal(parsed.version, 2, 'vault mới phải ghi được sau khi phục hồi');
  } finally {
    fs.rmSync(isoDir, { recursive: true, force: true });
  }
});

test('config initialisation works without a passwd entry and backs up corrupt config', () => {
  assert.equal(typeof getOsUsername(), 'string');
  try { fs.rmSync(CONFIG_PATH, { force: true }); } catch {}
  const cfg = loadConfig();
  assert.ok(cfg.nodeId, 'phải tạo nodeId khi chưa có cấu hình');
  assert.equal(typeof cfg.nodeSlots, 'object');
  assert.equal(typeof cfg.rdpCredentials.username, 'string');

  fs.writeFileSync(CONFIG_PATH, '{ broken json', 'utf8');
  const recovered = loadConfig();
  assert.ok(recovered.nodeId);
  const backups = fs.readdirSync(TMP_DIR).filter((f) => f.startsWith('tunlink.config.json.corrupt-'));
  assert.ok(backups.length >= 1, 'phải sao lưu config hỏng');
});

test('node slots stay unique, bounded to /99 and keep the hub on /1 with a large swarm', () => {
  const trustedPeers = {};
  for (let i = 0; i < 130; i += 1) {
    const id = `peer-${String(i).padStart(3, '0')}`;
    trustedPeers[id] = { nodeId: id, pairedAt: new Date(2026, 0, 1, 0, 0, i).toISOString() };
  }
  const cfg = { nodeId: 'hub-main', nodeSlots: {}, trustedPeers };
  const { slotToNode, nodeToSlot } = syncNodeSlots(cfg, null);
  const slots = Object.keys(slotToNode).map(Number);
  assert.equal(slotToNode['1'], 'hub-main');
  assert.equal(new Set(Object.values(slotToNode)).size, Object.keys(slotToNode).length, 'không trùng máy');
  assert.ok(Math.max(...slots) <= 99, 'không được sinh slot /100 trở lên');
  assert.equal(Object.keys(slotToNode).length, 99);
  assert.equal(nodeToSlot['hub-main'], 1);
  assert.equal(parseSlotRoute('/100/api/health'), null);
});

test('canonical slot adoption filters invalid, duplicate and foreign entries', () => {
  const cfg = {
    nodeId: 'node-b',
    nodeSlots: {},
    trustedPeers: {
      'node-a': { nodeId: 'node-a', pairedAt: '2026-01-01T00:00:00.000Z' },
      'node-b': { nodeId: 'node-b', pairedAt: '2026-01-02T00:00:00.000Z' }
    }
  };
  const out = adoptCanonicalNodeSlots(cfg, {
    '1': 'node-a',
    '2': 'node-b',
    '100': 'node-b',
    '3': 'node-b',
    '4': 'node-unknown'
  }, 5000);
  assert.equal(out.changed, true);
  assert.deepEqual(cfg.nodeSlots, { '1': 'node-a', '2': 'node-b' });
  assert.equal(cfg.nodeSlotsUpdatedAt, 5000);

  const untouched = { nodeId: 'node-b', nodeSlots: { '2': 'node-b' }, trustedPeers: {} };
  const res = adoptCanonicalNodeSlots(untouched, { '100': 'node-b' }, 9000);
  assert.equal(res.changed, false);
  assert.equal(untouched.nodeSlots['100'], undefined);
});

test('manual slot assignment swaps nodes without losing or duplicating any node', () => {
  const cfg = {
    nodeId: 'node-a',
    nodeSlots: {},
    trustedPeers: {
      'node-b': { nodeId: 'node-b', pairedAt: '2026-01-01T00:00:00.000Z' },
      'node-c': { nodeId: 'node-c', pairedAt: '2026-01-02T00:00:00.000Z' }
    }
  };
  syncNodeSlots(cfg, null);
  assignNodeSlot(cfg, null, { slot: 1, nodeId: 'node-c' });
  const values = Object.values(cfg.nodeSlots);
  assert.equal(values.length, 3);
  assert.equal(new Set(values).size, 3);
  assert.ok(values.includes('node-a') && values.includes('node-b') && values.includes('node-c'));
  assert.equal(cfg.nodeSlots['1'], 'node-c');
});
