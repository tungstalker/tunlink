import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

// CRITICAL ISOLATION RULE:
// Set TUNLINK_DATA_DIR BEFORE dynamically importing any TunLink module so
// config.mjs / model-lab.mjs never read or pollute real TunLink/data/ files.
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mlab-test-'));
process.env.TUNLINK_DATA_DIR = tempDataDir;

const {
  MODEL_LAB_STATE_PATH,
  ModelLabManager,
  runLocalBenchmark,
  isStrictLocalLanUrl,
  getNodeNetworkInfo,
  evaluateTransferRoute
} = await import('../src/model-lab.mjs');
const {
  streamBenchmarkOllamaChat,
  resolveLocalBlobPath
} = await import('../src/ai-models.mjs');
const { checkPathAllowed } = await import('../src/secret-guard.mjs');

assert.equal(
  path.dirname(path.resolve(MODEL_LAB_STATE_PATH)),
  path.resolve(tempDataDir),
  'MODEL_LAB_STATE_PATH must resolve inside isolated tempDataDir'
);

const extraTempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  extraTempDirs.push(dir);
  return dir;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function startHttpServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    baseUrl,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}

function makeMockDeps({ selfId = 'self-node', selfName = 'Self-Node', ollamaUrl = 'http://127.0.0.1:11434', nodes = [], peerUrls = {}, switchCalls = null } = {}) {
  let currentNodes = nodes;
  const peerHeaders = { 'x-tunlink-test': '1' };

  const resolveTarget = (targetId) => {
    if (!targetId || targetId === selfId || targetId === selfName) {
      return { isSelf: true, node: { nodeId: selfId, nodeName: selfName, online: true } };
    }
    const found = currentNodes.find((n) => n.nodeId === targetId || n.nodeName === targetId);
    const baseUrl = peerUrls[targetId] || peerUrls[found?.nodeId] || '';
    if (!found && !baseUrl) return null;
    return {
      isSelf: false,
      baseUrl,
      peer: found || { nodeId: targetId, nodeName: targetId, online: true },
      node: found || { nodeId: targetId, nodeName: targetId, online: true }
    };
  };

  return {
    setNodes(nextNodes) {
      currentNodes = nextNodes;
    },
    deps: {
      getConfig: () => ({ nodeId: selfId, nodeName: selfName, ollamaUrl }),
      getLinkedNodes: async () => currentNodes,
      resolveTarget,
      peerFetch: (resolved, apiPath, options = {}) => {
        const headers = { ...peerHeaders, ...(options.headers || {}) };
        return fetch(`${resolved.baseUrl}${apiPath}`, { ...options, headers });
      },
      peerAuthHeaders: () => ({ ...peerHeaders }),
      switchNodeModel: async ({ targetNodeId, model }) => {
        if (Array.isArray(switchCalls)) switchCalls.push({ targetNodeId, model });
        return { ok: true, nodeId: targetNodeId, model };
      }
    }
  };
}

after(() => {
  for (const dir of [tempDataDir, ...extraTempDirs]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe('Model Lab Comprehensive Test Suite', () => {
  it('1. Ollama Streaming Benchmark & Evaluator (runLocalBenchmark + streamBenchmarkOllamaChat)', async () => {
    const modelName = 'test-coder:7b';
    const srv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;

      if (req.method === 'GET' && urlPath === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [
              {
                name: modelName,
                size: 4_700_000_000,
                details: {
                  family: 'qwen2',
                  parameter_size: '7B',
                  quantization_level: 'Q4_K_M',
                  context_length: 32768
                }
              }
            ]
          })
        );
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/ps') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [
              {
                name: modelName,
                size: 4_700_000_000,
                size_vram: 4_700_000_000,
                context_length: 8192
              }
            ]
          })
        );
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/show') {
        await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            capabilities: ['completion'],
            details: {
              family: 'qwen2',
              parameter_size: '7B',
              quantization_level: 'Q4_K_M'
            }
          })
        );
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/chat') {
        const body = await readJsonBody(req);
        const userPrompt = String(body.messages?.[1]?.content || '');
        let answer = '';
        if (/isPrime/i.test(userPrompt)) {
          answer = [
            '```js',
            'function isPrime(n) {',
            '  if (n <= 1) return false;',
            '  if (n === 2) return true;',
            '  if (n % 2 === 0) return false;',
            '  for (let i = 3; i * i <= n; i += 2) {',
            '    if (n % i === 0) return false;',
            '  }',
            '  return true;',
            '}',
            '```'
          ].join('\n');
        } else if (/totalVram/i.test(userPrompt)) {
          answer = '{"totalVram":24,"fitsOnGpu12":true,"remainingAfterA":6.5}';
        } else {
          answer = [
            '- Bảo mật dữ liệu tuyệt đối: xử lý cục bộ hoàn toàn, không gửi dữ liệu nhạy cảm ra ngoài.',
            '- Tốc độ phản hồi nhanh: độ trễ thấp và không phụ thuộc vào kết nối mạng.',
            '- Chủ động vận hành: hoạt động ổn định ngay cả khi offline.'
          ].join('\n');
        }

        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        const mid = Math.ceil(answer.length / 2);
        res.write(JSON.stringify({ message: { role: 'assistant', content: answer.slice(0, mid) }, done: false }) + '\n');
        await new Promise((r) => setTimeout(r, 10));
        res.write(JSON.stringify({ message: { role: 'assistant', content: answer.slice(mid) }, done: false }) + '\n');
        res.write(
          JSON.stringify({
            message: { role: 'assistant', content: '' },
            done: true,
            load_duration: 120_000_000,
            prompt_eval_count: 42,
            prompt_eval_duration: 350_000_000,
            eval_count: 72,
            eval_duration: 1_600_000_000,
            total_duration: 2_100_000_000
          }) + '\n'
        );
        res.end();
        return;
      }

      res.writeHead(404).end();
    });

    try {
      // Direct streamBenchmarkOllamaChat check
      const streamRes = await streamBenchmarkOllamaChat(srv.baseUrl, {
        model: modelName,
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'Viết hàm JavaScript tên isPrime(n)' }
        ]
      });
      assert.equal(streamRes.ok, true);
      assert.equal(streamRes.evalCount, 72);
      assert.equal(streamRes.tokensPerSec, 45);
      assert.ok(streamRes.ttftMs >= 1);

      // Full runLocalBenchmark quick profile check
      const bench = await runLocalBenchmark({
        ollamaUrl: srv.baseUrl,
        model: modelName,
        profile: 'quick',
        nodeId: 'n1',
        nodeName: 'Test-PC',
        gpuVramGb: 12,
        ramTotalGb: 32
      });

      assert.equal(bench.ok, true);
      assert.ok(bench.tokensPerSec > 0, `expected tokensPerSec > 0, got ${bench.tokensPerSec}`);
      assert.ok(bench.ttftMs >= 0, `expected ttftMs >= 0, got ${bench.ttftMs}`);
      assert.ok(bench.qualityScore >= 70, `expected qualityScore >= 70, got ${bench.qualityScore}`);
      assert.ok(bench.efficiencyScore >= 60, `expected efficiencyScore >= 60, got ${bench.efficiencyScore}`);
      assert.ok(['S', 'A', 'B', 'C', 'D'].includes(bench.grade), `unexpected grade ${bench.grade}`);
      assert.ok(bench.categoryScores && bench.categoryScores.coding > 0 && bench.categoryScores.fast_chat > 0);
      assert.equal(bench.tests.length, 3);
      assert.ok(bench.tests.every((t) => t.ok && t.qualityScore >= 90));
    } finally {
      await srv.close();
    }
  });

  it('2. Top-3 Quota Policy + Lock/Unlock Protection + 409 Delete Block', async () => {
    const deletedCalls = [];
    const ollamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'DELETE' && urlPath === '/api/delete') {
        const body = await readJsonBody(req);
        deletedCalls.push(body.name || body.model);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const makeNodeProfile = (names) => ({
        nodeId: 'n1',
        nodeName: 'Quota-Node',
        isSelf: true,
        online: true,
        platform: 'win32',
        deviceType: 'desktop',
        gpu: { name: 'RTX 3060', vramGb: 12 },
        ram: { totalGb: 32 },
        ollama: {
          available: true,
          models: names.map((name) => ({ name, sizeGb: 3.5 })),
          loadedModels: []
        }
      });

      const mock = makeMockDeps({
        selfId: 'n1',
        selfName: 'Quota-Node',
        ollamaUrl: ollamaSrv.baseUrl,
        nodes: [makeNodeProfile(['m1', 'm2', 'm3', 'm4', 'm5'])]
      });

      const lab = new ModelLabManager(mock.deps);
      lab.updateSettings({ maxModelsPerNode: 3 });

      const scores = { m1: 92, m2: 84, m3: 76, m4: 61, m5: 45 };
      for (const [m, sc] of Object.entries(scores)) {
        lab.state.benchmarks[`n1::${m}`] = {
          efficiencyScore: sc,
          qualityScore: sc,
          speedScore: sc,
          resourceScore: sc,
          tokensPerSec: 30,
          grade: sc >= 88 ? 'S' : sc >= 78 ? 'A' : sc >= 66 ? 'B' : 'C'
        };
      }

      // Lock weakest model m5
      lab.setModelLock('n1', 'm5', true, { source: 'user_request' });

      const ev1 = lab.evaluateNodeQuota(makeNodeProfile(['m1', 'm2', 'm3', 'm4', 'm5']));
      const byName1 = new Map(ev1.models.map((m) => [m.name, m]));
      assert.equal(byName1.get('m5').quotaStatus, 'locked_keep');
      assert.equal(byName1.get('m1').quotaStatus, 'top_keep');
      assert.equal(byName1.get('m2').quotaStatus, 'top_keep');
      assert.equal(byName1.get('m3').quotaStatus, 'evict_candidate');
      assert.equal(byName1.get('m4').quotaStatus, 'evict_candidate');
      assert.equal(ev1.keepCount, 3);
      assert.equal(ev1.evictCount, 2);

      // Direct delete of locked model must reject with 409 MODEL_LOCKED
      await assert.rejects(
        () => lab.deleteModelOnNode({ nodeId: 'n1', model: 'm5' }),
        (err) => err.statusCode === 409 && err.code === 'MODEL_LOCKED'
      );

      // Enforce quota deletes ONLY m3 and m4, never locked m5
      const enforced = await lab.enforceQuotaOnNode({ nodeId: 'n1', dryRun: false });
      assert.equal(enforced.removedCount, 2);
      assert.deepEqual(deletedCalls.slice().sort(), ['m3', 'm4']);
      assert.equal(deletedCalls.includes('m5'), false);

      // Unlock m5 and re-evaluate with 4 models (m1, m2, m3, m5) -> m5 is now evict_candidate
      lab.setModelLock('n1', 'm5', false);
      const ev2 = lab.evaluateNodeQuota(makeNodeProfile(['m1', 'm2', 'm3', 'm5']));
      const byName2 = new Map(ev2.models.map((m) => [m.name, m]));
      assert.equal(byName2.get('m1').quotaStatus, 'top_keep');
      assert.equal(byName2.get('m2').quotaStatus, 'top_keep');
      assert.equal(byName2.get('m3').quotaStatus, 'top_keep');
      assert.equal(byName2.get('m5').quotaStatus, 'evict_candidate');

      // Edge case: lock 4 models when maxModelsPerNode = 3 -> deletes 0 and warning is non-empty
      for (const m of ['m1', 'm2', 'm3', 'm5']) {
        lab.setModelLock('n1', m, true, { source: 'user_request' });
      }
      mock.setNodes([makeNodeProfile(['m1', 'm2', 'm3', 'm5'])]);
      const callsBefore = deletedCalls.length;
      const enforcedOverLocked = await lab.enforceQuotaOnNode({ nodeId: 'n1', dryRun: false });
      assert.equal(enforcedOverLocked.removedCount, 0);
      assert.equal(deletedCalls.length, callsBefore);
      assert.ok(enforcedOverLocked.evaluation.warning && enforcedOverLocked.evaluation.warning.length > 0);
    } finally {
      await ollamaSrv.close();
    }
  });

  it('3. End-to-End P2P Model Transfer (Zero Re-Download + Blob Dedup + SHA-256 Integrity)', async () => {
    const blobStoreDir = makeTempDir('tunlink-blobs-');
    const blobsDir = path.join(blobStoreDir, 'blobs');
    fs.mkdirSync(blobsDir, { recursive: true });

    const bufA = crypto.randomBytes(128 * 1024);
    const bufB = crypto.randomBytes(64 * 1024);
    const hexA = crypto.createHash('sha256').update(bufA).digest('hex');
    const hexB = crypto.createHash('sha256').update(bufB).digest('hex');
    const digestA = `sha256:${hexA}`;
    const digestB = `sha256:${hexB}`;

    fs.writeFileSync(path.join(blobsDir, `sha256-${hexA}`), bufA);
    fs.writeFileSync(path.join(blobsDir, `sha256-${hexB}`), bufB);

    const exportedDigests = [];
    const headCheckedDigests = [];
    const uploadedBlobs = new Map();
    let createPayload = null;

    // Mock Target Ollama HTTP server
    const targetOllamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;

      if (req.method === 'HEAD' && urlPath.startsWith('/api/blobs/')) {
        const digest = decodeURIComponent(urlPath.slice('/api/blobs/'.length)).toLowerCase();
        headCheckedDigests.push(digest);
        // blobB already exists (200 -> skipped!), blobA missing (404 -> streamed!)
        res.writeHead(digest === digestB ? 200 : 404);
        res.end();
        return;
      }

      if (req.method === 'POST' && urlPath.startsWith('/api/blobs/')) {
        const digest = decodeURIComponent(urlPath.slice('/api/blobs/'.length)).toLowerCase();
        const raw = await readRawBody(req);
        const sha = crypto.createHash('sha256').update(raw).digest('hex');
        uploadedBlobs.set(digest, { buffer: raw, sha256: sha });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/create') {
        createPayload = await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end('{"status":"success"}\n');
        return;
      }

      res.writeHead(404).end();
    });

    // Mock Source Peer HTTP server
    const sourcePeerSrv = await startHttpServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');

      if (req.method === 'GET' && u.pathname === '/api/peer-ai/model-lab/inspect-model') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'qwen2.5:3b',
            blobs: [
              {
                digest: digestA,
                fileName: 'model.gguf',
                size: bufA.length,
                mediaType: 'application/vnd.ollama.image.model'
              },
              {
                digest: digestB,
                fileName: 'mmproj.gguf',
                size: bufB.length,
                mediaType: 'application/vnd.ollama.image.projector'
              }
            ],
            totalBytes: bufA.length + bufB.length,
            template: '{{ .Prompt }}',
            system: 'You are helpful',
            parameters: { temperature: 0.7 },
            license: 'Apache-2.0'
          })
        );
        return;
      }

      if (req.method === 'GET' && u.pathname === '/api/peer-ai/model-lab/export-blob') {
        const digest = String(u.searchParams.get('digest') || '').trim().toLowerCase();
        exportedDigests.push(digest);
        const hex = digest.startsWith('sha256:') ? digest.slice('sha256:'.length) : '';
        const blobFile = path.join(blobsDir, `sha256-${hex}`);
        if (!hex || !fs.existsSync(blobFile)) {
          res.writeHead(404).end('Not found');
          return;
        }
        const stat = fs.statSync(blobFile);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(stat.size)
        });
        fs.createReadStream(blobFile).pipe(res);
        return;
      }

      res.writeHead(404).end();
    });

    try {
      const mock = makeMockDeps({
        selfId: 'self-dst',
        selfName: 'Self-Dst',
        ollamaUrl: targetOllamaSrv.baseUrl,
        nodes: [
          {
            nodeId: 'peer-src',
            nodeName: 'Peer-Src',
            isSelf: false,
            online: true,
            platform: 'linux',
            deviceType: 'desktop',
            ollama: { available: true, models: [{ name: 'qwen2.5:3b', sizeGb: 1.9 }] }
          },
          {
            nodeId: 'self-dst',
            nodeName: 'Self-Dst',
            isSelf: true,
            online: true,
            platform: 'win32',
            deviceType: 'desktop',
            ollama: { available: true, models: [] }
          }
        ],
        peerUrls: { 'peer-src': sourcePeerSrv.baseUrl }
      });

      const lab = new ModelLabManager(mock.deps);
      const { ok, job } = await lab.startTransferJob({
        sourceNodeId: 'peer-src',
        targetNodeId: 'self-dst',
        model: 'qwen2.5:3b',
        lockOnTarget: false
      });
      assert.equal(ok, true);

      const deadline = Date.now() + 10000;
      while (job.status !== 'done' && job.status !== 'error' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }

      assert.equal(job.status, 'done', `transfer failed: ${job.error}`);
      assert.equal(job.skippedBlobs, 1);
      assert.equal(job.completedBlobs, 2);
      assert.deepEqual(headCheckedDigests, [digestA, digestB]);
      assert.deepEqual(exportedDigests, [digestA], 'blobB must be deduplicated and never exported');

      const uploadedA = uploadedBlobs.get(digestA);
      assert.ok(uploadedA, 'blobA must be uploaded to target Ollama');
      assert.equal(uploadedA.sha256, hexA);
      assert.equal(Buffer.compare(uploadedA.buffer, bufA), 0);
      assert.equal(uploadedBlobs.has(digestB), false);

      assert.ok(createPayload, 'POST /api/create must be called');
      assert.equal(createPayload.model, 'qwen2.5:3b');
      assert.equal(createPayload.files['model.gguf'], digestA);
      assert.equal(createPayload.files['mmproj.gguf'], digestB);

      const meta = lab.getModelMeta('self-dst', 'qwen2.5:3b');
      assert.ok(meta);
      assert.equal(meta.locked, false);
      assert.equal(meta.source, 'p2p_transfer');
    } finally {
      await Promise.all([targetOllamaSrv.close(), sourcePeerSrv.close()]);
    }
  });

  it('4. Model Search (Categories + Hardware Compatibility + Peer Installed Detection) & Pull Auto-Lock', async () => {
    let pullCompletedResolve;
    const pullCompleted = new Promise((r) => {
      pullCompletedResolve = r;
    });

    const ollamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'POST' && urlPath === '/api/pull') {
        await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write('{"status":"pulling manifest"}\n');
        res.write('{"status":"downloading","completed":50,"total":100}\n');
        res.write('{"status":"success"}\n');
        res.end();
        pullCompletedResolve();
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const mock = makeMockDeps({
        selfId: 'gpu12',
        selfName: 'GPU-12GB',
        ollamaUrl: ollamaSrv.baseUrl,
        nodes: [
          {
            nodeId: 'gpu12',
            nodeName: 'GPU-12GB',
            isSelf: true,
            online: true,
            platform: 'win32',
            deviceType: 'desktop',
            gpu: { name: 'RTX 3060', vramGb: 12 },
            ram: { totalGb: 32 },
            ollama: { available: true, models: [{ name: 'qwen2.5-coder:7b', sizeGb: 4.7 }] }
          },
          {
            nodeId: 'gpu4',
            nodeName: 'GPU-4GB',
            isSelf: false,
            online: true,
            platform: 'linux',
            deviceType: 'desktop',
            gpu: { name: 'GTX 1650', vramGb: 4 },
            ram: { totalGb: 8 },
            ollama: { available: true, models: [{ name: 'qwen2.5-coder:14b', sizeGb: 9.0 }] }
          }
        ]
      });

      const lab = new ModelLabManager(mock.deps);

      const res12 = await lab.searchModels({ query: 'coder', category: 'coding', targetNodeId: 'gpu12' });
      const res4 = await lab.searchModels({ query: 'coder', category: 'coding', targetNodeId: 'gpu4' });

      assert.equal(res12.ok, true);
      assert.equal(res12.category, 'coding');

      const coder14On12 = res12.results.find((r) => r.name === 'qwen2.5-coder:14b');
      const coder14On4 = res4.results.find((r) => r.name === 'qwen2.5-coder:14b');
      assert.ok(coder14On12 && coder14On4);
      assert.equal(coder14On12.compatibility, 'optimal');
      assert.equal(coder14On4.compatibility, 'heavy');

      // Peer installed detection
      assert.ok(coder14On12.installedOn.some((n) => n.nodeId === 'gpu4'));
      const coder7On12 = res12.results.find((r) => r.name === 'qwen2.5-coder:7b');
      assert.ok(coder7On12.installedOn.some((n) => n.nodeId === 'gpu12'));
      assert.equal(coder7On12.installedOnTarget, true);

      // Category alias normalization
      const chatAliasRes = await lab.searchModels({ category: 'chat' });
      assert.equal(chatAliasRes.category, 'fast_chat');
      assert.ok(chatAliasRes.results.length > 0);
      assert.ok(chatAliasRes.results.every((r) => r.category === 'fast_chat' || r.categories.includes('fast_chat')));

      const liteAliasRes = await lab.searchModels({ category: 'lightweight' });
      assert.equal(liteAliasRes.category, 'small');
      assert.ok(liteAliasRes.results.length > 0);
      assert.ok(liteAliasRes.results.every((r) => r.category === 'small' || r.categories.includes('small')));

      // Pull on demand auto-locks with source: 'user_request'
      const pullRes = await lab.pullModelOnDemand({
        targetNodeId: 'gpu12',
        model: 'qwen3:8b',
        lockOnDownload: true
      });
      assert.equal(pullRes.ok, true);
      assert.equal(pullRes.locked, true);
      await pullCompleted;

      const pullMeta = lab.getModelMeta('gpu12', 'qwen3:8b');
      assert.ok(pullMeta);
      assert.equal(pullMeta.locked, true);
      assert.equal(pullMeta.source, 'user_request');
    } finally {
      await ollamaSrv.close();
    }
  });

  it('5. Dynamic Task-Based AI Model Rotation (speed_first, quality_first, manual, pins, applyRotation, getOverview)', async () => {
    const switchCalls = [];
    const nodes = [
      {
        nodeId: 'fast-node',
        nodeName: 'Fast-Node',
        isSelf: true,
        online: true,
        platform: 'win32',
        deviceType: 'desktop',
        gpu: { name: 'GTX 1650', vramGb: 4 },
        ram: { totalGb: 16 },
        activeModel: 'fast:3b',
        ollama: {
          available: true,
          models: [{ name: 'fast:3b', sizeGb: 2.0 }],
          loadedModels: [{ name: 'fast:3b', sizeGb: 2.0, vramGb: 2.0 }]
        }
      },
      {
        nodeId: 'smart-node',
        nodeName: 'Smart-Node',
        isSelf: false,
        online: true,
        platform: 'linux',
        deviceType: 'desktop',
        gpu: { name: 'RTX 4090', vramGb: 24 },
        ram: { totalGb: 64 },
        activeModel: 'smart-coder:14b',
        ollama: {
          available: true,
          models: [{ name: 'smart-coder:14b', sizeGb: 9.0 }],
          loadedModels: [{ name: 'smart-coder:14b', sizeGb: 9.0, vramGb: 9.0 }]
        }
      },
      {
        nodeId: 'android-1',
        nodeName: 'Pixel-Phone',
        isSelf: false,
        online: true,
        platform: 'android',
        deviceType: 'mobile',
        gpu: { name: 'Adreno', vramGb: 0 },
        ram: { totalGb: 8 },
        ollama: { available: false, models: [] }
      }
    ];

    const mock = makeMockDeps({
      selfId: 'fast-node',
      selfName: 'Fast-Node',
      nodes,
      switchCalls
    });

    const lab = new ModelLabManager(mock.deps);

    lab.state.benchmarks['fast-node::fast:3b'] = {
      efficiencyScore: 76,
      qualityScore: 62,
      speedScore: 98,
      resourceScore: 90,
      tokensPerSec: 90,
      ttftMs: 120,
      loadMs: 300,
      grade: 'B',
      vramFitLabel: '100% GPU',
      categoryScores: { fast_chat: 88, coding: 60, reasoning: 52, vision: 0 },
      tests: [{ id: 'fast_chat', ok: true, qualityScore: 88 }]
    };

    lab.state.benchmarks['smart-node::smart-coder:14b'] = {
      efficiencyScore: 91,
      qualityScore: 95,
      speedScore: 40,
      resourceScore: 78,
      tokensPerSec: 14,
      ttftMs: 450,
      loadMs: 1200,
      grade: 'S',
      vramFitLabel: '100% GPU',
      categoryScores: { fast_chat: 74, coding: 95, reasoning: 93, vision: 0 },
      tests: [{ id: 'coding', ok: true, qualityScore: 95 }]
    };

    // speed_first -> picks fast-node
    const speedRec = await lab.recommendRotation({
      instruction: 'Write a JavaScript function to sort an array',
      mode: 'speed_first'
    });
    assert.equal(speedRec.category, 'coding');
    assert.equal(speedRec.recommendation.nodeId, 'fast-node');
    assert.equal(speedRec.recommendation.model, 'fast:3b');

    // quality_first -> picks smart-node
    const qualRec = await lab.recommendRotation({
      instruction: 'Write a JavaScript function to sort an array',
      mode: 'quality_first'
    });
    assert.equal(qualRec.category, 'coding');
    assert.equal(qualRec.recommendation.nodeId, 'smart-node');
    assert.equal(qualRec.recommendation.model, 'smart-coder:14b');

    // manual -> shouldSwitch: false
    const manualRec = await lab.recommendRotation({
      instruction: 'Write a JavaScript function to sort an array',
      mode: 'manual'
    });
    assert.equal(manualRec.recommendation.shouldSwitch, false);
    lab.updateRotationConfig({ mode: 'manual' });
    const swarmManual = lab.selectOptimalLocalModelForTask({
      instruction: 'Write a JavaScript function',
      roster: lab._buildRosterFromNodes(nodes)
    });
    assert.equal(swarmManual.shouldSwitch, false);

    // Pin chat -> fast-node::fast:3b under quality_first
    const rotCfg = lab.updateRotationConfig({
      mode: 'quality_first',
      pins: { chat: { nodeId: 'fast-node', model: 'fast:3b' } }
    });
    assert.equal(rotCfg.taskOverrides.fast_chat, 'fast-node::fast:3b');

    const chatPinnedRec = await lab.recommendRotation({
      instruction: 'Xin chào, hôm nay thế nào?',
      category: 'fast_chat'
    });
    assert.equal(chatPinnedRec.category, 'fast_chat');
    assert.equal(chatPinnedRec.taskType, 'chat');
    assert.equal(chatPinnedRec.recommendation.nodeId, 'fast-node');
    assert.equal(chatPinnedRec.recommendation.model, 'fast:3b');
    assert.equal(chatPinnedRec.recommendation.pinned, true);

    // applyRotation invokes switchNodeModel & records history with category + taskType
    const applied = await lab.applyRotation({
      instruction: 'Refactor this TypeScript API endpoint',
      mode: 'quality_first'
    });
    assert.equal(applied.ok, true);
    assert.equal(switchCalls.length, 1);
    assert.deepEqual(switchCalls[0], { targetNodeId: 'smart-node', model: 'smart-coder:14b' });
    assert.equal(applied.rotationEntry.category, 'coding');
    assert.equal(applied.rotationEntry.taskType, 'coding');

    // getOverview returns comparison, comparisonMatrix, rotation.pins, rotation.taskMap.chat, and nodes (android ollamaCapable: false)
    const overview = await lab.getOverview();
    assert.equal(overview.ok, true);
    assert.ok(Array.isArray(overview.comparison) && overview.comparison.length >= 2);
    assert.ok(Array.isArray(overview.comparisonMatrix) && overview.comparisonMatrix.length >= 2);
    assert.equal(overview.rotation.pins.chat, 'fast-node::fast:3b');
    assert.ok(overview.rotation.taskMap.chat);
    assert.equal(overview.rotation.taskMap.chat.nodeId, 'fast-node');
    assert.equal(overview.rotation.taskMap.chat.model, 'fast:3b');

    const androidEval = overview.nodes.find((n) => n.nodeId === 'android-1');
    assert.ok(androidEval);
    assert.equal(androidEval.ollamaCapable, false);
  });

  it('6. Security Checks (resolveLocalBlobPath traversal/malformed + checkPathAllowed)', () => {
    assert.equal(resolveLocalBlobPath('../etc/passwd'), null);
    assert.equal(resolveLocalBlobPath('sha256:bad'), null);
    assert.equal(resolveLocalBlobPath('sha256:' + 'a'.repeat(63)), null);

    // Valid digest inside temp extraModelDir resolves cleanly
    const mockModelsDir = makeTempDir('tunlink-sec-');
    const validHex = 'b'.repeat(64);
    const blobsDir = path.join(mockModelsDir, 'blobs');
    fs.mkdirSync(blobsDir, { recursive: true });
    const blobFile = path.join(blobsDir, `sha256-${validHex}`);
    fs.writeFileSync(blobFile, Buffer.from('ok'));
    assert.equal(resolveLocalBlobPath(`sha256:${validHex}`, [mockModelsDir]), path.resolve(blobFile));

    const c1 = checkPathAllowed('model-lab.state.json');
    assert.equal(c1.allowed, false);

    const c2 = checkPathAllowed('data/model-lab.state.json');
    assert.equal(c2.allowed, false);

    const c3 = checkPathAllowed('tests/model-lab.test.mjs');
    assert.equal(c3.allowed, true);
  });

  it('7. Regression: Tagless (:latest) Lock Normalization & Global Efficiency Ranking', async () => {
    const normNodes = [
      {
        nodeId: 'norm-node',
        nodeName: 'Norm-PC',
        isSelf: true,
        online: true,
        platform: 'win32',
        deviceType: 'desktop',
        gpu: { name: 'RTX 3080', vramGb: 12 },
        ram: { totalGb: 32 },
        ollama: {
          available: true,
          models: [
            { name: 'moondream:latest', sizeGb: 1.7 },
            { name: 'qwen3:8b', sizeGb: 5.2 },
            { name: 'qwen2.5-coder:7b', sizeGb: 4.7 },
            { name: 'llama3.2:3b', sizeGb: 2.0 }
          ]
        }
      }
    ];
    const mock = makeMockDeps({
      selfId: 'norm-node',
      selfName: 'Norm-PC',
      nodes: normNodes
    });

    const lab = new ModelLabManager(mock.deps);
    // Lock using tagless name (as produced by catalog/ollama.com search)
    lab.setModelLock('norm-node', 'moondream', true, { source: 'user_request' });

    // Evaluating node where Ollama reports `moondream:latest` must recognize the lock AND assign a valid global rank >= 1
    const evalRes = lab.evaluateNodeQuota(normNodes[0]);
    const moon = evalRes.models.find((m) => m.name === 'moondream:latest');
    assert.ok(moon);
    assert.equal(moon.locked, true, 'tagless lock must protect :latest tag');
    assert.equal(moon.quotaStatus, 'locked_keep');
    assert.ok(moon.rank >= 1, 'locked model must have valid global rank >= 1');

    // Deleting `moondream:latest` must still throw 409 MODEL_LOCKED
    await assert.rejects(
      () => lab.deleteModelOnNode({ nodeId: 'norm-node', model: 'moondream:latest' }),
      (err) => err.statusCode === 409 && err.code === 'MODEL_LOCKED'
    );
  });

  it('8. Strict Local LAN vs Internet Route Detection (Excludes Tailscale & Remote Tunnels)', () => {
    assert.equal(isStrictLocalLanUrl('http://192.168.1.50:48788'), true);
    assert.equal(isStrictLocalLanUrl('http://10.0.0.15:48788'), true);
    assert.equal(isStrictLocalLanUrl('http://172.16.4.2:48788'), true);
    assert.equal(isStrictLocalLanUrl('http://127.0.0.1:48788'), true);
    assert.equal(isStrictLocalLanUrl('http://100.88.12.34:48788'), false, 'Tailscale CGNAT must not count as local LAN');
    assert.equal(isStrictLocalLanUrl('https://tunlink.example.com'), false);

    const selfN = { nodeId: 'self', nodeName: 'Self-PC', isSelf: true, online: true };
    const lanN = { nodeId: 'lan1', nodeName: 'LAN-PC', isSelf: false, online: true, routeType: 'lan', activeUrl: 'http://192.168.1.25:48788' };
    const tsN = { nodeId: 'ts1', nodeName: 'TS-PC', isSelf: false, online: true, routeType: 'tailscale', activeUrl: 'http://100.88.12.34:48788' };
    const wanN = { nodeId: 'wan1', nodeName: 'WAN-PC', isSelf: false, online: true, routeType: 'remote', activeUrl: 'https://remote.example.com' };
    const wsN = { nodeId: 'ws1', nodeName: 'WS-PC', isSelf: false, online: true, routeType: 'agent-ws', activeUrl: 'agent-ws://ws1' };

    assert.equal(getNodeNetworkInfo(selfN).isLan, true);
    assert.equal(getNodeNetworkInfo(lanN).isLan, true);
    assert.equal(getNodeNetworkInfo(tsN).isLan, false);
    assert.equal(getNodeNetworkInfo(wanN).isLan, false);
    assert.equal(getNodeNetworkInfo(wsN).isLan, false);

    assert.equal(evaluateTransferRoute(selfN, lanN).isLan, true);
    assert.equal(evaluateTransferRoute(lanN, lanN).isLan, true);
    assert.equal(evaluateTransferRoute(selfN, tsN).isLan, false);
    assert.equal(evaluateTransferRoute(selfN, wanN).isLan, false);
    assert.equal(evaluateTransferRoute(selfN, wsN).isLan, false);
    assert.equal(evaluateTransferRoute(lanN, wanN).isLan, false);
  });

  it('9. Auto LAN P2P Delivery on Benchmark (Missing on Target -> Auto LAN Transfer -> Benchmark, 0 Online Pulls)', async () => {
    const blobDir = makeTempDir('tunlink-autolan-');
    const buf = crypto.randomBytes(64 * 1024);
    const hex = crypto.createHash('sha256').update(buf).digest('hex');
    const digest = `sha256:${hex}`;
    const blobPath = path.join(blobDir, `sha256-${hex}`);
    fs.writeFileSync(blobPath, buf);

    let onlinePullCalls = 0;
    let uploadedBlobsCount = 0;
    let createdModels = [];
    const installedOnTarget = [];

    const targetOllamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'POST' && urlPath === '/api/pull') {
        onlinePullCalls += 1;
        res.writeHead(500).end('Should NOT pull online when LAN donor exists!');
        return;
      }
      if (req.method === 'HEAD' && urlPath.startsWith('/api/blobs/')) {
        res.writeHead(404).end();
        return;
      }
      if (req.method === 'POST' && urlPath.startsWith('/api/blobs/')) {
        await readRawBody(req);
        uploadedBlobsCount += 1;
        res.writeHead(201).end();
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/create') {
        const body = await readJsonBody(req);
        createdModels.push(body.model);
        installedOnTarget.push({ name: body.model, size: 2e9, details: { parameter_size: '3B', quantization_level: 'Q4_K_M' } });
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end('{"status":"success"}\n');
        return;
      }
      if (req.method === 'GET' && urlPath === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: installedOnTarget }));
        return;
      }
      if (req.method === 'GET' && urlPath === '/api/ps') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: installedOnTarget.map((m) => ({ name: m.name, size: 2e9, size_vram: 2e9, context_length: 8192 })) }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ details: { family: 'qwen2', parameter_size: '3B', quantization_level: 'Q4_K_M' }, capabilities: ['completion'] }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/chat') {
        const body = await readJsonBody(req);
        const promptText = (body.messages || []).map((m) => m.content).join('\n');
        const reply = /isPrime/i.test(promptText)
          ? '```js\nfunction isPrime(n) { if (n <= 1) return false; if (n === 2) return true; if (n % 2 === 0) return false; for (let i = 3; i * i <= n; i += 2) { if (n % i === 0) return false; } return true; }\n```'
          : /totalVram/i.test(promptText)
          ? '{"totalVram":24,"fitsOnGpu12":true,"remainingAfterA":6.5}'
          : '- Bảo mật dữ liệu riêng tư cục bộ\n- Tốc độ phản hồi nhanh không phụ thuộc mạng\n- Hoạt động offline ổn định';
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ model: body.model, message: { role: 'assistant', content: reply }, done: false }) + '\n');
        res.end(JSON.stringify({
          model: body.model,
          message: { role: 'assistant', content: '' },
          done: true,
          load_duration: 2e8,
          prompt_eval_count: 30,
          prompt_eval_duration: 1e8,
          eval_count: 50,
          eval_duration: 8e8,
          total_duration: 1.1e9
        }) + '\n');
        return;
      }
      res.writeHead(404).end();
    });

    const lanDonorSrv = await startHttpServer(async (req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && parsed.pathname === '/api/peer-ai/model-lab/inspect-model') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          model: 'qwen2.5:3b',
          blobs: [{ digest, fileName: 'model.gguf', mediaType: 'application/vnd.ollama.image.model', size: buf.length }],
          totalBytes: buf.length,
          template: '{{ .Prompt }}',
          parameters: {}
        }));
        return;
      }
      if (req.method === 'GET' && parsed.pathname === '/api/peer-ai/model-lab/export-blob') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) });
        fs.createReadStream(blobPath).pipe(res);
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const mock = makeMockDeps({
        selfId: 'self-target',
        selfName: 'Self-Target',
        ollamaUrl: targetOllamaSrv.baseUrl,
        nodes: [
          {
            nodeId: 'self-target',
            nodeName: 'Self-Target',
            isSelf: true,
            online: true,
            routeType: 'self',
            platform: 'win32',
            deviceType: 'desktop',
            gpu: { name: 'RTX 3080', vramGb: 12 },
            ram: { totalGb: 32 },
            ollama: { available: true, models: [] }
          },
          {
            nodeId: 'lan-donor',
            nodeName: 'LAN-Donor',
            isSelf: false,
            online: true,
            routeType: 'lan',
            activeUrl: lanDonorSrv.baseUrl,
            platform: 'linux',
            deviceType: 'desktop',
            gpu: { name: 'GTX 1050', vramGb: 4 },
            ram: { totalGb: 16 },
            ollama: { available: true, models: [{ name: 'qwen2.5:3b', sizeGb: 2.0 }] }
          }
        ],
        peerUrls: { 'lan-donor': lanDonorSrv.baseUrl }
      });

      const lab = new ModelLabManager(mock.deps);
      const { ok, job } = await lab.startBenchmarkJob({
        targets: [{ nodeId: 'self-target', model: 'qwen2.5:3b' }],
        profile: 'quick'
      });
      assert.equal(ok, true);

      const deadline = Date.now() + 15000;
      while (job.status !== 'done' && job.status !== 'error' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }

      assert.equal(job.status, 'done', `benchmark failed: ${JSON.stringify(job.errors)}`);
      assert.equal(onlinePullCalls, 0, 'Must NOT download online when a LAN donor has the model');
      assert.equal(uploadedBlobsCount, 1, 'Must transfer blob automatically over LAN');
      assert.deepEqual(createdModels, ['qwen2.5:3b']);
      assert.equal(job.results.length, 1);
      assert.equal(job.results[0].deliveryMethod, 'lan_p2p');
      assert.equal(job.results[0].deliverySource, 'LAN-Donor');
      assert.ok(job.results[0].efficiencyScore > 0);
    } finally {
      await Promise.all([targetOllamaSrv.close(), lanDonorSrv.close()]);
    }
  });

  it('10. Internet-Only Peer -> Auto Online Pull Fallback (DeliveryPlan + Pull + Transfer Guard + Benchmark)', async () => {
    let onlinePullCalls = 0;
    const installedOnTarget = [];

    const targetOllamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'POST' && urlPath === '/api/pull') {
        const body = await readJsonBody(req);
        onlinePullCalls += 1;
        if (!installedOnTarget.some((m) => m.name === body.name)) {
          installedOnTarget.push({ name: body.name, size: 2e9, details: { parameter_size: '3B', quantization_level: 'Q4_K_M' } });
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write('{"status":"downloading","completed":100,"total":100}\n');
        res.end('{"status":"success"}\n');
        return;
      }
      if (req.method === 'GET' && urlPath === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: installedOnTarget }));
        return;
      }
      if (req.method === 'GET' && urlPath === '/api/ps') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: installedOnTarget.map((m) => ({ name: m.name, size: 2e9, size_vram: 2e9, context_length: 8192 })) }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ details: { family: 'qwen2', parameter_size: '3B' }, capabilities: ['completion'] }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/chat') {
        const body = await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ model: body.model, message: { role: 'assistant', content: '{"totalVram":24,"fitsOnGpu12":true,"remainingAfterA":6.5}' }, done: false }) + '\n');
        res.end(JSON.stringify({
          model: body.model,
          message: { role: 'assistant', content: '' },
          done: true,
          load_duration: 1e8,
          prompt_eval_count: 20,
          prompt_eval_duration: 1e8,
          eval_count: 40,
          eval_duration: 6e8,
          total_duration: 8e8
        }) + '\n');
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const mock = makeMockDeps({
        selfId: 'self-target',
        selfName: 'Self-Target',
        ollamaUrl: targetOllamaSrv.baseUrl,
        nodes: [
          {
            nodeId: 'self-target',
            nodeName: 'Self-Target',
            isSelf: true,
            online: true,
            routeType: 'self',
            platform: 'win32',
            deviceType: 'desktop',
            gpu: { name: 'RTX 3080', vramGb: 12 },
            ram: { totalGb: 32 },
            ollama: { available: true, models: [] }
          },
          {
            nodeId: 'wan-peer',
            nodeName: 'Cloud-PC',
            isSelf: false,
            online: true,
            routeType: 'remote',
            activeUrl: 'https://cloud-pc.example.com',
            platform: 'linux',
            deviceType: 'desktop',
            gpu: { name: 'RTX 4090', vramGb: 24 },
            ram: { totalGb: 64 },
            ollama: { available: true, models: [{ name: 'qwen2.5:3b', sizeGb: 2.0 }] }
          },
          {
            nodeId: 'ts-peer',
            nodeName: 'Tailscale-PC',
            isSelf: false,
            online: true,
            routeType: 'tailscale',
            activeUrl: 'http://100.77.88.99:48788',
            platform: 'linux',
            deviceType: 'desktop',
            gpu: { name: 'RTX 3060', vramGb: 12 },
            ram: { totalGb: 32 },
            ollama: { available: true, models: [{ name: 'qwen2.5:3b', sizeGb: 2.0 }] }
          }
        ],
        peerUrls: {
          'wan-peer': 'https://cloud-pc.example.com',
          'ts-peer': 'http://100.77.88.99:48788'
        }
      });

      const lab = new ModelLabManager(mock.deps);

      // 1. Delivery plan must choose online_pull and report both internetPeers
      const dp = await lab.getDeliveryPlan({ nodeId: 'self-target', model: 'qwen2.5:3b' });
      assert.equal(dp.ok, true);
      assert.equal(dp.plans[0].method, 'online_pull');
      assert.equal(dp.plans[0].lanDonors.length, 0);
      assert.equal(dp.plans[0].internetPeers.length, 2);

      // 2. Direct transfer across Internet automatically switches to online pull (no WAN P2P!)
      const txGuard = await lab.startTransferJob({
        sourceNodeId: 'wan-peer',
        targetNodeId: 'self-target',
        model: 'qwen2.5:3b',
        lockOnTarget: false
      });
      assert.equal(txGuard.ok, true);
      assert.equal(txGuard.fallbackToOnline, true);
      assert.equal(txGuard.deliveryMethod, 'online_pull');

      // 3. Benchmark on target when only Internet peers have the model -> auto online pull -> benchmark!
      const { ok, job } = await lab.startBenchmarkJob({
        targets: [{ nodeId: 'self-target', model: 'qwen2.5:3b' }],
        profile: 'quick'
      });
      assert.equal(ok, true);
      const deadline = Date.now() + 15000;
      while (job.status !== 'done' && job.status !== 'error' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(job.status, 'done', `benchmark failed: ${JSON.stringify(job.errors)}`);
      assert.ok(onlinePullCalls >= 1, 'Must pull online when peers are Internet-only');
      assert.equal(job.results[0].deliveryMethod, 'online_pull');
    } finally {
      await targetOllamaSrv.close();
    }
  });

  it('11. pullModelOnDemand Auto-Redirects to LAN P2P (0 Online Pulls) & Preserves Auto-Lock', async () => {
    const blobDir = makeTempDir('tunlink-pull-lan-');
    const buf = crypto.randomBytes(32 * 1024);
    const hex = crypto.createHash('sha256').update(buf).digest('hex');
    const digest = `sha256:${hex}`;
    const blobPath = path.join(blobDir, `sha256-${hex}`);
    fs.writeFileSync(blobPath, buf);

    let onlinePullCalls = 0;
    const targetOllamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'POST' && urlPath === '/api/pull') {
        onlinePullCalls += 1;
        res.writeHead(500).end('Should NOT call /api/pull when LAN donor exists');
        return;
      }
      if (req.method === 'HEAD' && urlPath.startsWith('/api/blobs/')) {
        res.writeHead(404).end();
        return;
      }
      if (req.method === 'POST' && urlPath.startsWith('/api/blobs/')) {
        await readRawBody(req);
        res.writeHead(201).end();
        return;
      }
      if (req.method === 'POST' && urlPath === '/api/create') {
        await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end('{"status":"success"}\n');
        return;
      }
      res.writeHead(404).end();
    });

    const lanDonorSrv = await startHttpServer(async (req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && parsed.pathname === '/api/peer-ai/model-lab/inspect-model') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          model: 'qwen3:4b',
          blobs: [{ digest, fileName: 'model.gguf', mediaType: 'application/vnd.ollama.image.model', size: buf.length }],
          totalBytes: buf.length
        }));
        return;
      }
      if (req.method === 'GET' && parsed.pathname === '/api/peer-ai/model-lab/export-blob') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) });
        fs.createReadStream(blobPath).pipe(res);
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const mock = makeMockDeps({
        selfId: 'self-dst',
        selfName: 'Self-Dst',
        ollamaUrl: targetOllamaSrv.baseUrl,
        nodes: [
          {
            nodeId: 'self-dst',
            nodeName: 'Self-Dst',
            isSelf: true,
            online: true,
            routeType: 'self',
            platform: 'win32',
            deviceType: 'desktop',
            ollama: { available: true, models: [] }
          },
          {
            nodeId: 'lan-donor',
            nodeName: 'Ubuntu-LAN',
            isSelf: false,
            online: true,
            routeType: 'lan',
            activeUrl: lanDonorSrv.baseUrl,
            platform: 'linux',
            deviceType: 'desktop',
            ollama: { available: true, models: [{ name: 'qwen3:4b', sizeGb: 2.6 }] }
          }
        ],
        peerUrls: { 'lan-donor': lanDonorSrv.baseUrl }
      });

      const lab = new ModelLabManager(mock.deps);
      const pullRes = await lab.pullModelOnDemand({
        targetNodeId: 'self-dst',
        model: 'qwen3:4b',
        lockOnDownload: true
      });
      assert.equal(pullRes.ok, true);
      assert.equal(pullRes.deliveryMethod, 'lan_p2p');
      assert.equal(pullRes.sourceNodeId, 'lan-donor');
      assert.equal(pullRes.locked, true);
      assert.ok(pullRes.transfer);

      const deadline = Date.now() + 10000;
      while (pullRes.transfer.status !== 'done' && pullRes.transfer.status !== 'error' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.equal(pullRes.transfer.status, 'done', `LAN transfer failed: ${pullRes.transfer.error}`);
      assert.equal(onlinePullCalls, 0, 'Online /api/pull must NEVER be called when LAN donor exists');
      assert.equal(lab.getModelMeta('self-dst', 'qwen3:4b')?.locked, true, 'Requested download must remain locked');
    } finally {
      await Promise.all([targetOllamaSrv.close(), lanDonorSrv.close()]);
    }
  });
});
