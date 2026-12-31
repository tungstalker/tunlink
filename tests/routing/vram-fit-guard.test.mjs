import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VRAM_FIT_MAX_RATIO,
  SWARM_PEER_RELAY_ALLOWED_ENGINES,
  estimateModelSizeGb,
  checkModelVramFit,
  pickVramFittingModel,
  findAlternativeNodeForModel,
  unloadOllamaModelBestEffort
} from '../../src/routing/vram-fit-guard.mjs';

test('vram-fit-guard constants', () => {
  assert.equal(typeof VRAM_FIT_MAX_RATIO, 'number');
  assert.ok(VRAM_FIT_MAX_RATIO > 0 && VRAM_FIT_MAX_RATIO <= 1);
  assert.ok(Array.isArray(SWARM_PEER_RELAY_ALLOWED_ENGINES));
  assert.ok(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('local-ai'));
});

test('estimateModelSizeGb handles various inputs', () => {
  assert.equal(estimateModelSizeGb(''), 0);
  assert.equal(estimateModelSizeGb(null), 0);
  assert.equal(estimateModelSizeGb({}), 0);
  assert.equal(estimateModelSizeGb('llama3:8b-instruct-q4_0'), 5);
  assert.equal(estimateModelSizeGb({ name: 'qwen2.5:72b', sizeGb: 45 }), 45);
  assert.equal(estimateModelSizeGb({ size: 14000000000 }), 14);
  assert.equal(estimateModelSizeGb({ size_vram: 9000000000 }), 9);
});

test('checkModelVramFit checks limits correctly', () => {
  const fitOk = checkModelVramFit({ model: 'llama3:8b', vramGb: 16 });
  assert.equal(fitOk.fits, true);
  assert.equal(fitOk.reason, 'OK');

  const fitFail = checkModelVramFit({ model: 'llama3:70b', vramGb: 16 });
  assert.equal(fitFail.fits, false);
  assert.equal(fitFail.reason, 'MODEL_EXCEEDS_VRAM_CAP');

  const macUnified = checkModelVramFit({ model: 'qwen2.5:7b', platform: 'darwin', ramGb: 32, unifiedMemory: true });
  assert.equal(macUnified.vramGb, 24);
  assert.equal(macUnified.fits, true);
});

test('pickVramFittingModel picks appropriate model', () => {
  const models = ['llama3:8b', 'llama3:70b'];
  const res = pickVramFittingModel({ models, vramGb: 12, preferred: 'llama3:70b' });
  assert.equal(res.model, 'llama3:8b');
  assert.equal(res.fits, true);

  const resEmpty = pickVramFittingModel({ models: ['llama3:70b'], vramGb: 4 });
  assert.equal(resEmpty.fits, false);
  assert.equal(resEmpty.reason, 'NO_MODEL_FITS_VRAM');
});

test('findAlternativeNodeForModel finds valid nodes', () => {
  const nodes = [
    {
      nodeId: 'node-1',
      online: true,
      platform: 'darwin',
      vramGb: 32,
      detected_engines: [
        { type: 'splash', running: true, active_models: ['qwen2.5:7b'], max_concurrency: 4 }
      ]
    }
  ];
  const alt = findAlternativeNodeForModel({ nodes, model: 'qwen2.5:7b' });
  assert.ok(alt);
  assert.equal(alt.node.nodeId, 'node-1');
  assert.equal(alt.engine, 'splash');
  assert.equal(alt.model, 'qwen2.5:7b');

  const none = findAlternativeNodeForModel({ nodes: [], model: 'llama3:8b' });
  assert.equal(none, null);
});

test('unloadOllamaModelBestEffort handles clean calls and errors', async () => {
  const resMissing = await unloadOllamaModelBestEffort({ ollamaUrl: '', model: '' });
  assert.equal(resMissing.ok, false);
  assert.equal(resMissing.error, 'MISSING_ARGS');

  const mockFetch = async () => ({ ok: true, status: 200 });
  const resOk = await unloadOllamaModelBestEffort({
    ollamaUrl: 'http://localhost:11434',
    model: 'llama3:8b',
    fetchFn: mockFetch
  });
  assert.equal(resOk.ok, true);
  assert.equal(resOk.status, 200);
});
