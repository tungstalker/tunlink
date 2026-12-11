import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mlab-redesign-'));
process.env.TUNLINK_DATA_DIR = tempDataDir;

const {
  LOCAL_AI_RUNTIMES,
  recommendOptimalModelConfig,
  runLocalBenchmark,
  ModelLabManager
} = await import('../src/model-lab.mjs');

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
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

after(() => {
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  } catch { /* ignore */ }
});

describe('Model Lab Redesign & /models/discover Suite', () => {
  it('1. LOCAL_AI_RUNTIMES exposes active Ollama/Strata/Basalt/Magnitude plus coming_soon environments', () => {
    const ids = LOCAL_AI_RUNTIMES.map((r) => r.id);
    assert.deepEqual(ids, ['ollama', 'strata', 'basalt', 'magnitude', 'llama_cpp', 'vllm', 'mlx']);

    const ollama = LOCAL_AI_RUNTIMES.find((r) => r.id === 'ollama');
    const strata = LOCAL_AI_RUNTIMES.find((r) => r.id === 'strata');
    const basalt = LOCAL_AI_RUNTIMES.find((r) => r.id === 'basalt');
    const magnitude = LOCAL_AI_RUNTIMES.find((r) => r.id === 'magnitude');
    assert.equal(ollama.status, 'active');
    assert.equal(ollama.supportsBenchmark, true);
    assert.equal(strata.status, 'active');
    assert.equal(strata.supportsBenchmark, true);
    assert.equal(basalt.status, 'active');
    assert.equal(basalt.requiresBlackwell, true);
    assert.equal(magnitude.status, 'active');
    assert.equal(magnitude.supportsBenchmark, true);

    for (const upcoming of ['llama_cpp', 'vllm', 'mlx']) {
      const rt = LOCAL_AI_RUNTIMES.find((r) => r.id === upcoming);
      assert.equal(rt.status, 'coming_soon');
      assert.equal(rt.supportsBenchmark, false);
    }
  });

  it('2. recommendOptimalModelConfig adapts to Dual-GPU, Blackwell Basalt NVFP4, and tight 8GB GPUs', () => {
    const dualGpuCfg = recommendOptimalModelConfig({
      model: 'qwen3.6:35b-a3b',
      modelMeta: { sizeGb: 18 },
      node: {
        platform: 'linux',
        gpu: {
          name: 'RTX 3080 12GB + RTX 3060 12GB',
          vramGb: 24,
          count: 2,
          gpus: [{ index: 0, vramGb: 12 }, { index: 1, vramGb: 12 }]
        },
        ram: { totalGb: 64 }
      }
    });
    assert.equal(dualGpuCfg.ollama.cudaVisibleDevices, '0,1');
    assert.equal(dualGpuCfg.ollama.flashAttention, '1');
    assert.equal(dualGpuCfg.strata.gpuIds, 'all');
    assert.ok(dualGpuCfg.summary.includes('num_ctx'));

    const blackwellCfg = recommendOptimalModelConfig({
      model: 'Qwen4-35B-A3B-NVFP4',
      modelMeta: { sizeGb: 18.5 },
      node: {
        platform: 'linux',
        gpu: { name: 'NVIDIA GeForce RTX 5090', vramGb: 32, count: 1 },
        ram: { totalGb: 64 }
      }
    });
    assert.equal(blackwellCfg.recommendedRuntime, 'basalt');
    assert.equal(blackwellCfg.suggestedQuant, 'NVFP4');

    const tight8gbCfg = recommendOptimalModelConfig({
      model: 'qwen3:8b',
      modelMeta: { sizeGb: 6.8 },
      node: {
        platform: 'win32',
        gpu: { name: 'RTX 3070', vramGb: 8, count: 1 },
        ram: { totalGb: 16 }
      }
    });
    assert.equal(tight8gbCfg.ollama.kvCacheType, 'q4_0');
    assert.equal(tight8gbCfg.ollama.numCtx, 4096);
  });

  it('3. runLocalBenchmark evaluates Strata & Basalt OpenAI SSE with 8 criteria and recommendedConfig', async () => {
    const openAiSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && urlPath === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'Qwen4-35B-A3B-NVFP4' }] }));
      }
      if (req.method === 'POST' && urlPath === '/v1/chat/completions') {
        const body = await readJsonBody(req);
        const userMsg = String(body.messages?.[body.messages.length - 1]?.content || '');
        let reply = 'Tôi là trợ lý TunLink chạy cục bộ nhanh và ổn định.';
        if (/isPrime/i.test(userMsg)) {
          reply = 'function isPrime(n){ if(n<=1) return false; if(n===2) return true; if(n%2===0) return false; for(let i=3;i*i<=n;i+=2){ if(n%i===0) return false; } return true; }';
        } else if (/totalVram/i.test(userMsg)) {
          reply = '{"totalVram":24,"fitsOnGpu12":true,"remainingAfterA":6.5}';
        } else if (/serverName/i.test(userMsg)) {
          reply = '{"serverName":"Tun-Alpha","port":8080,"tlsEnabled":true}';
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 48 }, timings: { predicted_per_second: 52.4 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      res.writeHead(404).end();
    });

    try {
      for (const rt of ['strata', 'basalt']) {
        const bench = await runLocalBenchmark({
          strataUrl: openAiSrv.baseUrl,
          basaltUrl: openAiSrv.baseUrl,
          runtime: rt,
          model: 'Qwen4-35B-A3B-NVFP4',
          profile: 'quick',
          nodeId: 'n-blackwell',
          nodeName: 'Workstation-5090',
          gpuName: 'NVIDIA GeForce RTX 5090',
          gpuVramGb: 32,
          ramTotalGb: 64
        });
        assert.equal(bench.ok, true);
        assert.equal(bench.runtime, rt);
        assert.ok(bench.efficiencyScore > 0, `${rt} efficiencyScore must be > 0`);
        assert.ok(bench.criteria, `${rt} benchmark must return criteria object`);
        for (const key of ['speed', 'quality', 'coding', 'reasoning', 'chat', 'jsonAccuracy', 'vramEfficiency', 'stability']) {
          assert.equal(typeof bench.criteria[key], 'number', `${rt} missing numeric criteria.${key}`);
        }
        assert.ok(bench.recommendedConfig?.summary, `${rt} must include recommendedConfig.summary`);
      }

      await assert.rejects(
        () =>
          runLocalBenchmark({
            runtime: 'vllm',
            model: 'qwen3:8b'
          }),
        /Sắp hỗ trợ/i
      );
    } finally {
      await openAiSrv.close();
    }
  });

  it('4. ModelLabManager.discoverModels() supports filters, recent sorting, target compatibility & recommendedConfig', async () => {
    const lab = new ModelLabManager({
      getConfig: () => ({ nodeId: 'self-node', nodeName: 'Main-DualGPU', ollamaUrl: 'http://127.0.0.1:11434' }),
      getLinkedNodes: async () => [
        {
          nodeId: 'self-node',
          nodeName: 'Main-DualGPU',
          isSelf: true,
          online: true,
          platform: 'linux',
          gpu: { name: 'RTX 3080 12GB + RTX 3060 12GB', vramGb: 24, count: 2 },
          ram: { totalGb: 64 },
          ollama: {
            available: true,
            models: [{ name: 'qwen3:8b', size: 5.2 * 1024 * 1024 * 1024 }]
          }
        },
        {
          nodeId: 'offline-node',
          nodeName: 'Win-Offline',
          isSelf: false,
          online: false,
          platform: 'win32',
          gpu: { name: 'RTX 3060 12GB', vramGb: 12, count: 1 },
          ram: { totalGb: 32 },
          ollama: { available: false, models: [] }
        }
      ],
      resolveTarget: () => null,
      peerFetch: async () => new Response('{}', { status: 404 }),
      peerAuthHeaders: () => ({})
    });

    const recentRes = await lab.discoverModels({ source: 'curated', sort: 'recent', targetNodeId: 'self-node' });
    assert.equal(recentRes.ok, true);
    assert.ok(recentRes.results.length >= 10);
    assert.equal(recentRes.targetNode?.nodeId, 'self-node');
    assert.equal(recentRes.results[0].isNew, true);

    const installedQwen = recentRes.results.find((r) => r.name === 'qwen3:8b');
    assert.ok(installedQwen);
    assert.equal(installedQwen.installedOnTarget, true);
    assert.ok(installedQwen.recommendedConfig?.summary);

    const basaltRes = await lab.discoverModels({ source: 'curated', runtime: 'basalt', targetNodeId: 'self-node' });
    assert.ok(basaltRes.results.length >= 1);
    assert.ok(basaltRes.results.every((r) => r.supportedRuntimes.includes('basalt')));

    const smallCoding = await lab.discoverModels({
      source: 'curated',
      category: 'coding',
      vramTier: 'under_8',
      sort: 'lightest',
      targetNodeId: 'self-node'
    });
    assert.ok(smallCoding.results.length >= 1);
    assert.ok(smallCoding.results.every((r) => r.sizeGb > 0 && r.sizeGb <= 8));
    for (let i = 1; i < smallCoding.results.length; i++) {
      assert.ok(smallCoding.results[i].sizeGb >= smallCoding.results[i - 1].sizeGb);
    }
  });

  it('5. UI & Server routing contracts for Model Lab redesign and /models/discover page', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="mlab-google-search-form"'));
    assert.ok(indexHtml.includes('id="mlab-btn-open-discover"'));
    assert.ok(indexHtml.includes('id="mlab-offline-drawer"'));
    assert.ok(indexHtml.includes('id="mlab-bench-runtime"'));
    assert.ok(indexHtml.includes('id="mlab-compare-filter-runtime"'));
    assert.ok(indexHtml.includes('id="mlab-compare-offline-drawer"'));
    assert.ok(!indexHtml.includes('id="mlab-transfer-section"'));
    assert.ok(!indexHtml.includes('id="mlab-bench-delivery-preview"'));

    const discHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/discover-models.html'), 'utf8');
    assert.ok(discHtml.includes('id="tunlink-failsafe-topbar"'));
    assert.ok(discHtml.includes('/failsafe-bar.js'));
    assert.ok(discHtml.includes('id="disc-search-form"'));
    assert.ok(discHtml.includes('id="disc-filter-sort"'));
    assert.ok(discHtml.includes('id="disc-filter-runtime"'));
    assert.ok(discHtml.includes('id="disc-filter-vram"'));
    assert.ok(discHtml.includes('id="disc-filter-source"'));

    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
    assert.ok(serverSrc.includes("'/api/model-lab/discover'"));
    assert.ok(serverSrc.includes("'/models/discover'"));
    assert.ok(serverSrc.includes("'discover-models.html'"));

    assert.ok(indexHtml.includes('id="mlab-bench-ctx"'));
    assert.ok(indexHtml.includes('id="mlab-btn-apply-ctx"'));
    for (const ctxVal of ['65536', '131072', '262144', '524288', '1048576']) {
      assert.ok(indexHtml.includes(`value="${ctxVal}"`), `missing option ${ctxVal} in index.html`);
    }
  });

  it('6. runLocalBenchmark forwards explicit numCtx (64K-1M) into Ollama options.num_ctx and records it', async () => {
    const seenNumCtx = [];
    const ollamaSrv = await startHttpServer(async (req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && urlPath === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ models: [{ name: 'qwen4:35b-a3b', size: 18e9 }] }));
      }
      if (req.method === 'POST' && urlPath === '/api/chat') {
        const body = await readJsonBody(req);
        seenNumCtx.push(body?.options?.num_ctx);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(`${JSON.stringify({ message: { content: 'function isPrime(n){if(n<=1)return false;if(n===2)return true;if(n%2===0)return false;for(let i=3;i*i<=n;i+=2){if(n%i===0)return false;}return true;}' }, done: false })}\n`);
        res.write(`${JSON.stringify({ message: { content: '' }, done: true, eval_count: 42, eval_duration: 1_000_000_000 })}\n`);
        return res.end();
      }
      if (req.method === 'GET' && urlPath === '/api/ps') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ models: [] }));
      }
      res.writeHead(404).end();
    });

    try {
      const bench = await runLocalBenchmark({
        ollamaUrl: ollamaSrv.baseUrl,
        runtime: 'ollama',
        model: 'qwen4:35b-a3b',
        profile: 'quick',
        numCtx: 262144,
        nodeId: 'n-ctx',
        nodeName: 'Test-PC',
        gpuVramGb: 24,
        ramTotalGb: 64
      });
      assert.equal(bench.ok, true);
      assert.equal(bench.numCtx, 262144);
      assert.ok(seenNumCtx.length >= 1 && seenNumCtx.every((v) => v === 262144));
    } finally {
      await ollamaSrv.close();
    }
  });
});
