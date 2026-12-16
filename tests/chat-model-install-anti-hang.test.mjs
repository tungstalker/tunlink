import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import {
  extractPreferredQuantFromText,
  parseDirectOllamaPullIntent,
  validateAndNormalizeHuggingFacePullRef,
  searchHuggingFaceGgufModels,
  SwarmOrchestrator
} from '../src/swarm.mjs';
import { pullOllamaModelWithProgress } from '../src/executor.mjs';
import {
  startPullOllamaModel,
  getPullProgressByModel,
  cancelPullOllamaModel
} from '../src/ai-models.mjs';

describe('Chat Model Install Anti-Hang (Natural Language HF Resolver + Watchdogs + Remote Peer Polling)', () => {
  it('parses Vietnamese/English natural-language model install prompts and spaced quant names', () => {
    assert.equal(extractPreferredQuantFromText('cài Model AI Qwen UD Q4 K XL vào'), 'UD-Q4_K_XL');
    assert.equal(extractPreferredQuantFromText('tải qwen Q4 K M'), 'Q4_K_M');
    assert.equal(extractPreferredQuantFromText('install model UD IQ4 XS'), 'UD-IQ4_XS');

    const nl = parseDirectOllamaPullIntent('cài Model AI Qwen UD Q4 K XL vào');
    assert.equal(nl?.matched, true);
    assert.equal(nl?.needsSearch, true);
    assert.equal(nl?.searchQuery, 'Qwen');
    assert.equal(nl?.preferredQuant, 'UD-Q4_K_XL');
    assert.equal(nl?.isHuggingFace, true);

    const exact = parseDirectOllamaPullIntent('cài đặt model qwen3:8b');
    assert.equal(exact?.matched, true);
    assert.equal(exact?.rawRef, 'qwen3:8b');
    assert.equal(exact?.isHuggingFace, false);

    const repoSpec = parseDirectOllamaPullIntent('install model unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL');
    assert.equal(repoSpec?.matched, true);
    assert.equal(repoSpec?.rawRef, 'unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL');
    assert.equal(repoSpec?.isHuggingFace, true);

    // Must still ignore generic prose / coding tasks with no recognized model or quant
    assert.equal(parseDirectOllamaPullIntent('cài đặt ứng dụng dashboard cho anh đi'), null);
  });

  it('searchHuggingFaceGgufModels skips split-GGUF 400-manifest repos and picks valid single-file repo matching quant', async () => {
    const fetchMock = async (url) => {
      if (url.includes('/api/models?search=')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { id: 'unsloth/Qwen4-35B-A3B-GGUF' },
            { id: 'unsloth/Qwen-Image-Edit-GGUF' },
            { id: 'unsloth/Qwen3.8-27B-GGUF' }
          ]
        };
      }
      if (url.includes('unsloth/Qwen4-35B-A3B-GGUF/manifests/')) {
        return { ok: false, status: 400 };
      }
      if (url.includes('unsloth/Qwen4-35B-A3B-GGUF/tree/main')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { path: 'UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf', size: 23 * 1024 ** 3 },
            { path: 'UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf', size: 10 * 1024 ** 3 }
          ]
        };
      }
      if (url.includes('unsloth/Qwen3.8-27B-GGUF/manifests/UD-Q4_K_XL')) {
        return { ok: true, status: 200 };
      }
      return { ok: false, status: 404 };
    };

    const res = await searchHuggingFaceGgufModels('Qwen', {
      preferredQuant: 'UD-Q4_K_XL',
      targetVramGb: 24,
      fetchImpl: fetchMock,
      timeoutMs: 2000
    });

    assert.equal(res.ok, true);
    assert.equal(res.pullRef, 'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL');
    assert.equal(res.repoId, 'unsloth/Qwen3.8-27B-GGUF');
    assert.equal(res.tag, 'UD-Q4_K_XL');
    assert.ok(res.skippedNotes.some((n) => n.includes('Qwen4-35B-A3B-GGUF')));
  });

  it('validateAndNormalizeHuggingFacePullRef times out cleanly instead of hanging forever', async () => {
    const hangingFetch = (_url, { signal } = {}) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('Aborted on timeout')), { once: true });
    });

    const t0 = Date.now();
    const res = await validateAndNormalizeHuggingFacePullRef('unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL', {
      fetchImpl: hangingFetch,
      timeoutMs: 60
    });
    const elapsed = Date.now() - t0;

    assert.equal(res.ok, false);
    assert.ok(elapsed < 1000, `Expected fast timeout abort, took ${elapsed}ms`);
  });

  it('pullOllamaModelWithProgress aborts cleanly when stream stalls beyond stallTimeoutMs', async () => {
    let openRes;
    const srv = http.createServer((_req, res) => {
      openRes = res;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'pulling manifest', completed: 0, total: 100 }) + '\n');
      // Intentionally stop writing chunks without ending the stream -> simulates a hung TCP pull
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      await assert.rejects(
        () => pullOllamaModelWithProgress(`http://127.0.0.1:${port}`, 'qwen4:35b-a3b', {
          connectTimeoutMs: 500,
          stallTimeoutMs: 120
        }),
        /bị treo|không có dữ liệu mới/
      );
    } finally {
      try { openRes?.destroy(); } catch {}
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it('startPullOllamaModel supports status inspection & explicit cancel without hanging', async () => {
    let openRes;
    const srv = http.createServer((_req, res) => {
      openRes = res;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'downloading', completed: 512, total: 2048 }) + '\n');
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      const started = startPullOllamaModel(`http://127.0.0.1:${port}`, 'test-cancel-model', {
        connectTimeoutMs: 1000,
        stallTimeoutMs: 5000
      });
      assert.equal(started.ok, true);
      await new Promise((r) => setTimeout(r, 80));
      const prog = getPullProgressByModel('test-cancel-model');
      assert.equal(prog?.percent, 25);

      const cancelled = cancelPullOllamaModel('test-cancel-model');
      assert.equal(cancelled.ok, true);
      assert.equal(getPullProgressByModel('test-cancel-model')?.status, 'cancelled');
    } finally {
      try { openRes?.destroy(); } catch {}
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it('SwarmOrchestrator._pullModelOnTargetNode pulls cleanly via agent-ws peerFetch status polling', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-peer-pull-'));
    try {
      let pollCount = 0;
      const downloads = [];
      const swarm = new SwarmOrchestrator({
        dataDir: tmpDir,
        getConfig: () => ({ nodeId: 'hub-1', nodeName: 'Hub', ollamaUrl: 'http://127.0.0.1:11434' }),
        resolveTarget: (id) => ({
          isSelf: false,
          baseUrl: 'agent-ws://peer-gpu',
          node: { nodeId: id, nodeName: 'tun-ubun-3080', online: true }
        }),
        peerFetch: async (_resolved, apiPath) => {
          if (apiPath === '/api/peer-ai/pull-model') {
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
          }
          if (apiPath.startsWith('/api/peer-ai/pull-status')) {
            pollCount += 1;
            const prog = pollCount < 2
              ? { status: 'downloading', percent: 45, downloadedBytes: 450, totalBytes: 1000, speedBytesPerSec: 100, etaSeconds: 5, detail: '45%', updatedAt: Date.now() }
              : { status: 'success', percent: 100, downloadedBytes: 1000, totalBytes: 1000, detail: 'done', updatedAt: Date.now() };
            return { ok: true, status: 200, json: async () => ({ ok: true, progress: prog }) };
          }
          return { ok: false, status: 404 };
        }
      });

      const res = await swarm._pullModelOnTargetNode({
        job: { id: 'job-pull-1' },
        targetOllama: { nodeId: 'peer-gpu', nodeName: 'tun-ubun-3080' },
        finalPullRef: 'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL',
        pollIntervalMs: 15,
        onDownload: (dl) => downloads.push(dl)
      });

      assert.equal(res.ok, true);
      assert.equal(res.status, 'success');
      assert.ok(downloads.some((d) => d.percent === 45));
      assert.ok(downloads.some((d) => d.status === 'done' && d.percent === 100));
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  });
});
