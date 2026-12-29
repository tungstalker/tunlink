import test from 'node:test';
import assert from 'node:assert/strict';

import {
  discoverMacosEngines,
  resolveEngineConcurrency,
  parseSplashListOutput,
  parseOllamaTagsPayload,
  parseOllamaPsPayload,
  parseOpenAiModelsPayload,
  distinguishSplashVsOmlx
} from '../src/runtime/index.mjs';

test('CLI and API parsers normalize Splash, Ollama & OpenAI model payloads', () => {
  assert.deepEqual(parseSplashListOutput(''), []);
  assert.deepEqual(
    parseSplashListOutput('No models installed'),
    []
  );
  assert.deepEqual(
    parseSplashListOutput(JSON.stringify({ models: [{ id: 'Qwen4-35B-A3B' }, { name: 'Llama-4-8B' }, 'Qwen4-35B-A3B'] })),
    ['Qwen4-35B-A3B', 'Llama-4-8B']
  );
  assert.deepEqual(
    parseSplashListOutput('MODEL                  SIZE\n----                   ----\nQwen4-35B-A3B          21.4GB\n• Phi-4-Mini           2.8GB\n'),
    ['Qwen4-35B-A3B', 'Phi-4-Mini']
  );

  assert.deepEqual(
    parseOllamaTagsPayload({ models: [{ name: 'qwen2.5-coder:7b' }, { model: 'llama3.2:3b' }] }),
    ['qwen2.5-coder:7b', 'llama3.2:3b']
  );
  assert.deepEqual(
    parseOllamaPsPayload({ models: [{ name: 'qwen2.5-coder:7b' }] }),
    ['qwen2.5-coder:7b']
  );
  assert.deepEqual(
    parseOpenAiModelsPayload({ data: [{ id: 'Qwen4-35B-A3B' }, { id: 'Gemma-3-12B' }] }),
    ['Qwen4-35B-A3B', 'Gemma-3-12B']
  );
});

test('distinguishSplashVsOmlx avoids misidentifying Splash and oMLX on port 8000', () => {
  assert.equal(distinguishSplashVsOmlx({ healthStatus: 200, healthJson: { status: 'ok' } }), 'splash');
  assert.equal(distinguishSplashVsOmlx({ modelsHeaders: { server: 'oMLX/1.0' }, modelsJson: { data: [] } }), 'omlx');
  assert.equal(distinguishSplashVsOmlx({ modelsJson: { data: [{ id: 'm1', owned_by: 'incoai-splash' }] } }), 'splash');
  assert.equal(distinguishSplashVsOmlx({ healthStatus: 404, modelsJson: { data: [{ id: 'mlx-qwen' }] } }), 'omlx');
  assert.equal(distinguishSplashVsOmlx({ healthStatus: 0, modelsJson: null }), 'unknown');
});

test('discoverMacosEngines returns [] on non-darwin, handles missing engines, prioritizes Tailscale URL & env concurrency', async () => {
  assert.deepEqual(await discoverMacosEngines({ platform: 'linux' }), []);

  // All binaries/ports absent -> zero crash
  const empty = await discoverMacosEngines({
    platform: 'darwin',
    env: {},
    tailscaleIp: '100.64.10.20',
    lanIp: '192.168.1.100',
    existsSyncFn: () => false,
    execFileFn: async () => { throw new Error('ENOENT'); },
    fetchFn: async () => { throw new Error('ECONNREFUSED'); }
  });
  assert.equal(empty.length, 4);
  for (const e of empty) {
    assert.equal(e.installed, false);
    assert.equal(e.running, false);
    assert.ok(e.base_url.includes('100.64.10.20'));
  }

  // Splash running on 8000 must NOT flag oMLX as running
  const env = {
    TUNLINK_SPLASH_MAX_CONCURRENCY: '6',
    TUNLINK_OLLAMA_MAX_CONCURRENCY: '2'
  };
  assert.equal(resolveEngineConcurrency('splash', env), 6);
  assert.equal(resolveEngineConcurrency('omlx', env), 4);
  assert.equal(resolveEngineConcurrency('ollama', env), 2);

  const detected = await discoverMacosEngines({
    platform: 'darwin',
    env,
    tailscaleIp: '100.64.10.20',
    lanIp: '192.168.1.100',
    managedState: { splash: { managed: false } },
    existsSyncFn: (p) => p === '/opt/homebrew/bin/splash' || p === '/Applications/oMLX.app',
    execFileFn: async (bin, args) => {
      if (bin === '/opt/homebrew/bin/splash' && args[0] === '--version') return { stdout: 'splash 0.9.1\n' };
      if (bin === '/opt/homebrew/bin/splash' && args[0] === 'list') return { stdout: 'Qwen4-35B-A3B\nLlama-4-8B\n' };
      throw new Error('missing');
    },
    fetchFn: async (url) => {
      if (url.endsWith(':8000/health')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ status: 'ok' }) };
      if (url.endsWith(':8000/v1/models')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ data: [{ id: 'Qwen4-35B-A3B', owned_by: 'splash' }] }) };
      if (url.endsWith(':11434/api/tags')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ models: [{ name: 'qwen2.5-coder:7b' }] }) };
      if (url.endsWith(':11434/api/ps')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ models: [] }) };
      return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
    }
  });

  const splash = detected.find((e) => e.type === 'splash');
  const omlx = detected.find((e) => e.type === 'omlx');
  const ollama = detected.find((e) => e.type === 'ollama');
  assert.equal(splash.installed, true);
  assert.equal(splash.running, true);
  assert.equal(splash.version, 'splash 0.9.1');
  assert.equal(splash.base_url, 'http://100.64.10.20:8000/v1');
  assert.equal(splash.max_concurrency, 6);
  assert.deepEqual(splash.active_models, ['Qwen4-35B-A3B']);
  assert.deepEqual(splash.installed_models, ['Qwen4-35B-A3B', 'Llama-4-8B']);

  assert.equal(omlx.installed, true);
  assert.equal(omlx.running, false);
  assert.equal(ollama.running, true);
  assert.equal(ollama.base_url, 'http://100.64.10.20:11434');
  assert.equal(ollama.max_concurrency, 2);
});
