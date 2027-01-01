import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateModelSizeGb,
  checkModelVramFit,
  pickVramFittingModel,
  findAlternativeNodeForModel,
  unloadOllamaModelBestEffort,
  VRAM_FIT_MAX_RATIO,
  SWARM_PEER_RELAY_ALLOWED_ENGINES
} from '../../src/routing/vram-fit-guard.mjs';

test('VRAM Fit Guard constants & exports sanity', () => {
  assert.equal(typeof VRAM_FIT_MAX_RATIO, 'number');
  assert.ok(Array.isArray(SWARM_PEER_RELAY_ALLOWED_ENGINES));
  assert.ok(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('local-ai'));
  assert.ok(SWARM_PEER_RELAY_ALLOWED_ENGINES.includes('strata'));
});

test('estimateModelSizeGb with string heuristics and object metadata', () => {
  // String heuristic matching
  assert.equal(estimateModelSizeGb('qwen2:7b-instruct'), 5);
  assert.equal(estimateModelSizeGb('llama3:70b-fp16'), 84);
  assert.equal(estimateModelSizeGb(''), 0);
  assert.equal(estimateModelSizeGb(null), 0);

  // Object with direct sizeGb
  assert.equal(estimateModelSizeGb({ name: 'custom', sizeGb: 12.5 }), 12.5);

  // Object with size in bytes
  assert.equal(estimateModelSizeGb({ name: 'bytes-model', size: 8500000000 }), 8.5);

  // Object with size_vram in bytes
  assert.equal(estimateModelSizeGb({ name: 'vram-model', size_vram: 14000000000 }), 14);

  // Fallback to name heuristic if size properties are missing
  assert.equal(estimateModelSizeGb({ name: 'deepseek-r1:14b' }), 9);
});

test('checkModelVramFit calculations and limits', () => {
  // Fits within VRAM
  const fitOk = checkModelVramFit({
    model: 'qwen2:7b',
    vramGb: 16,
    maxRatio: 0.9
  });
  assert.equal(fitOk.fits, true);
  assert.equal(fitOk.vramGb, 16);
  assert.equal(fitOk.limitGb, 14.4);
  assert.equal(fitOk.estimatedGb, 5);
  assert.equal(fitOk.reason, 'OK');

  // Exceeds VRAM limit
  const fitExceed = checkModelVramFit({
    model: 'llama3:70b',
    vramGb: 16,
    maxRatio: 0.9
  });
  assert.equal(fitExceed.fits, false);
  assert.equal(fitExceed.reason, 'MODEL_EXCEEDS_VRAM_CAP');

  // Unified memory fallback on darwin platform with system RAM
  const fitDarwin = checkModelVramFit({
    model: 'qwen2:7b',
    ramGb: 32,
    platform: 'darwin'
  });
  // 32 * 0.75 = 24GB effective VRAM, 5GB model fits easily
  assert.equal(fitDarwin.fits, true);
  assert.equal(fitDarwin.vramGb, 24);
});

test('pickVramFittingModel selection and fallback strategies', () => {
  const models = ['qwen2:7b', 'llama3:70b', 'qwen2:1.5b'];

  // Small VRAM only fits 1.5b or 7b
  const picked = pickVramFittingModel({
    models,
    vramGb: 8,
    maxRatio: 0.9
  });
  assert.equal(picked.fits, true);
  assert.ok(['qwen2:1.5b', 'qwen2:7b'].includes(picked.model));

  // Preferred model that fits
  const pickedPreferred = pickVramFittingModel({
    models,
    preferred: 'qwen2:7b',
    vramGb: 16
  });
  assert.equal(pickedPreferred.model, 'qwen2:7b');
  assert.equal(pickedPreferred.reason, 'OK');

  // No model fits scenario
  const pickedNone = pickVramFittingModel({
    models: ['llama3:70b'],
    vramGb: 4
  });
  assert.equal(pickedNone.fits, false);
  assert.equal(pickedNone.model, '');
  assert.equal(pickedNone.reason, 'NO_MODEL_FITS_VRAM');
});

test('findAlternativeNodeForModel routing across MLX and Ollama nodes', () => {
  const nodes = [
    {
      nodeId: 'node-busy',
      online: true,
      platform: 'darwin',
      detected_engines: [
        { type: 'splash', running: true, active_models: ['qwen2:7b'], max_concurrency: 4 }
      ]
    },
    {
      nodeId: 'node-ollama',
      online: true,
      ollamaAvailable: true,
      ollama: { models: ['qwen2:7b'] },
      vramGb: 16
    }
  ];

  const alt = findAlternativeNodeForModel({
    nodes,
    excludeNodeId: 'node-self',
    model: 'qwen2:7b'
  });

  assert.ok(alt);
  assert.equal(alt.node.nodeId, 'node-busy');
  assert.equal(alt.engine, 'splash');
  assert.equal(alt.model, 'qwen2:7b');
});

test('unloadOllamaModelBestEffort success and error handling', async () => {
  // Mock fetch success
  const mockFetchSuccess = async () => ({ ok: true, status: 200 });
  const resOk = await unloadOllamaModelBestEffort({
    ollamaUrl: 'http://localhost:11434',
    model: 'qwen2:7b',
    fetchFn: mockFetchSuccess
  });
  assert.equal(resOk.ok, true);
  assert.equal(resOk.status, 200);

  // Missing args handling
  const resMissing = await unloadOllamaModelBestEffort({
    ollamaUrl: '',
    model: ''
  });
  assert.equal(resMissing.ok, false);
  assert.equal(resMissing.error, 'MISSING_ARGS');

  // Fetch failure exception handling
  const mockFetchFail = async () => { throw new Error('Network timeout'); };
  const resErr = await unloadOllamaModelBestEffort({
    ollamaUrl: 'http://localhost:11434',
    model: 'qwen2:7b',
    fetchFn: mockFetchFail
  });
  assert.equal(resErr.ok, false);
  assert.match(resErr.error, /Network timeout/);
});
