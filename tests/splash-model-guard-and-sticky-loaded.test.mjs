import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveOpenAiEngineModel,
  callOpenAiEngineChat,
  pickVramFittingModel
} from '../src/routing/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('v5.25.317 Splash model guard & sticky loaded model routing', () => {
  it('resolveOpenAiEngineModel maps stale default qwen3.6 to running Splash Qwen4 model', () => {
    const qwen4 = 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated';
    assert.equal(
      resolveOpenAiEngineModel({ requestedModel: 'qwen3.6', availableModels: [qwen4] }),
      qwen4
    );
    assert.equal(
      resolveOpenAiEngineModel({ requestedModel: 'shiftedx/qwen4-35b-a3b-mlx-4bit-abliterated', availableModels: [qwen4] }),
      qwen4
    );
    assert.equal(
      resolveOpenAiEngineModel({ requestedModel: 'auto', availableModels: [qwen4] }),
      qwen4
    );
    assert.equal(
      resolveOpenAiEngineModel({ requestedModel: 'qwen3.6', availableModels: [] }),
      'qwen3.6'
    );
  });

  it('callOpenAiEngineChat recovers once from HTTP 404 model_not_found by querying /v1/models', async () => {
    const qwen4 = 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated';
    const calls = [];
    const fakeFetch = async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (url.endsWith('/v1/models')) {
        return new Response(JSON.stringify({ data: [{ id: qwen4 }] }), { status: 200 });
      }
      const reqModel = opts.body ? JSON.parse(opts.body).model : '';
      if (reqModel === 'qwen3.6') {
        return new Response(
          JSON.stringify({ error: { message: 'model qwen3.6 not found', type: 'invalid_request_error', code: 'model_not_found' } }),
          { status: 404 }
        );
      }
      return new Response(
        JSON.stringify({ model: qwen4, choices: [{ message: { content: 'OK from Qwen4' }, finish_reason: 'stop' }] }),
        { status: 200 }
      );
    };

    const out = await callOpenAiEngineChat({
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'qwen3.6',
      messages: [{ role: 'user', content: 'ping' }],
      fetchFn: fakeFetch
    });

    assert.equal(out.ok, true);
    assert.equal(out.model, qwen4);
    assert.equal(out.reply, 'OK from Qwen4');
    assert.equal(out.retriedForModelNotFound, true);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].url, 'http://127.0.0.1:8000/v1/models');
    assert.equal(calls[2].body.model, qwen4);
  });

  it('pickVramFittingModel keeps warm loadedModels entry instead of swapping to preferred, while blocking oversized models', () => {
    const models = [
      { name: 'qwen2.5-coder:7b', sizeGb: 4.7 },
      { name: 'qwen4:35b-a3b', sizeGb: 20.5 },
      { name: 'huge-70b:latest', sizeGb: 42.0 }
    ];
    const sticky = pickVramFittingModel({
      models,
      preferred: 'qwen4:35b-a3b',
      loadedModels: [{ name: 'qwen2.5-coder:7b', sizeGb: 4.7 }],
      vramGb: 24
    });
    assert.equal(sticky.fits, true);
    assert.equal(sticky.model, 'qwen2.5-coder:7b');
    assert.equal(sticky.stickyLoaded, true);
    assert.equal(sticky.reason, 'STICKY_LOADED');

    const skipOversized = pickVramFittingModel({
      models,
      preferred: 'qwen2.5-coder:7b',
      loadedModels: [{ name: 'huge-70b:latest', sizeGb: 42.0 }],
      vramGb: 24
    });
    assert.equal(skipOversized.fits, true);
    assert.equal(skipOversized.model, 'qwen2.5-coder:7b');
    assert.ok(skipOversized.skippedOversized.some((x) => x.name === 'huge-70b:latest'));
  });

  it('src/swarm.mjs wires resolveOpenAiEngineModel and passes loadedModels to pickVramFittingModel', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'swarm.mjs'), 'utf8');
    assert.ok(src.includes('resolveOpenAiEngineModel({'));
    assert.ok(src.includes('loadedModels: Array.isArray(resolved.node?.ollama?.loadedModels)'));
  });
});
