import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-localaiconf-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const { sanitizeLocalAiConfig } = await import('../src/config.mjs');
const { buildStrataLaunchArgs, getEffectiveOllamaRuntimeSettings } = await import('../src/ai-models.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('sanitizeLocalAiConfig validates Ollama & Strata settings, blocks port 11434, and strips unsafe tokens', () => {
  const clean = sanitizeLocalAiConfig({
    ollama: {
      flashAttention: '1',
      kvCacheType: 'Q8_0',
      keepAlive: '30m',
      numParallel: 2,
      maxLoadedModels: 1,
      cudaVisibleDevices: '0, 1'
    },
    strata: {
      gpuIds: 'all',
      access: 'local',
      port: 11435,
      extraArgs: '--ctx-size 32768 --threads 8'
    }
  });

  assert.deepEqual(clean.ollama, {
    flashAttention: '1',
    kvCacheType: 'q8_0',
    keepAlive: '30m',
    numParallel: 2,
    maxLoadedModels: 1,
    cudaVisibleDevices: '0,1'
  });
  assert.deepEqual(clean.strata, {
    gpuIds: 'all',
    access: 'local',
    port: 11435,
    extraArgs: '--ctx-size 32768 --threads 8'
  });

  // Rejects port 11434 (Ollama) and strips shell injection attempts
  const unsafe = sanitizeLocalAiConfig({
    ollama: {
      flashAttention: 'invalid',
      kvCacheType: 'bad',
      keepAlive: '10m; rm -rf /',
      numParallel: 99,
      maxLoadedModels: 99,
      cudaVisibleDevices: '0;whoami'
    },
    strata: {
      gpuIds: '0;rm',
      access: 'public',
      port: 11434,
      extraArgs: '--ctx-size 8192 $(whoami) | cat'
    }
  });
  assert.equal(unsafe.ollama.flashAttention, '');
  assert.equal(unsafe.ollama.kvCacheType, '');
  assert.equal(unsafe.ollama.keepAlive, '');
  assert.equal(unsafe.ollama.numParallel, 8);
  assert.equal(unsafe.ollama.maxLoadedModels, 4);
  assert.equal(unsafe.ollama.cudaVisibleDevices, '');
  assert.equal(unsafe.strata.gpuIds, '');
  assert.equal(unsafe.strata.access, 'lan');
  assert.equal(unsafe.strata.port, 11435);
  assert.equal(unsafe.strata.extraArgs, '--ctx-size 8192');
});

test('buildStrataLaunchArgs emits multi-GPU --gpu 0,1, single GPU, --access local, custom port, and safe extraArgs', () => {
  assert.deepEqual(
    buildStrataLaunchArgs({ port: 11435, access: 'lan', gpuIds: 'all', gpuCount: 2 }),
    ['launch', '--access', 'lan', '--port', '11435', '--no-tui', '--gpu', '0,1']
  );

  assert.deepEqual(
    buildStrataLaunchArgs({ port: 11436, access: 'local', gpuIds: '1', gpuCount: 2, extraArgs: '--ctx-size 32768 ; rm -rf /' }),
    ['launch', '--access', 'local', '--port', '11436', '--no-tui', '--gpu', '1', '--ctx-size', '32768']
  );

  // port 11434 is always blocked -> falls back to 11435
  const fallbackPort = buildStrataLaunchArgs({ port: 11434, access: 'lan' });
  assert.equal(fallbackPort.includes('11435'), true);
  assert.equal(fallbackPort.includes('11434'), false);
});

test('getEffectiveOllamaRuntimeSettings merges config fields cleanly', () => {
  const eff = getEffectiveOllamaRuntimeSettings({
    ollamaNumCtx: 32768,
    chatContextMessages: 24,
    autoModelSwitch: false,
    localAiConfig: {
      ollama: {
        flashAttention: '1',
        kvCacheType: 'q8_0',
        keepAlive: '30m',
        numParallel: 2,
        maxLoadedModels: 1,
        cudaVisibleDevices: '0,1'
      }
    }
  });
  assert.equal(eff.ollamaNumCtx, 32768);
  assert.equal(eff.chatContextMessages, 24);
  assert.equal(eff.autoModelSwitch, false);
  assert.equal(eff.flashAttention, '1');
  assert.equal(eff.kvCacheType, 'q8_0');
  assert.equal(eff.keepAlive, '30m');
  assert.equal(eff.numParallel, 2);
  assert.equal(eff.maxLoadedModels, 1);
  assert.equal(eff.cudaVisibleDevices, '0,1');
});

test('#tab-ai streamlines task dispatch out to /chat and wires deep Ollama/Strata config UI & routes', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  const tabAiStart = html.indexOf('<div id="tab-ai"');
  const tabAiEnd = html.indexOf('<div id="tab-workflow"', tabAiStart);
  const tabAiHtml = html.slice(tabAiStart, tabAiEnd);

  assert.doesNotMatch(tabAiHtml, /id="swarm-form"/);
  assert.doesNotMatch(tabAiHtml, /id="task-form"/);
  assert.doesNotMatch(tabAiHtml, /id="mobile-pin-display"/);
  assert.match(tabAiHtml, /id="ai-cluster-routing-card"/);
  assert.match(tabAiHtml, /id="ai-fleet-list"/);
  assert.match(tabAiHtml, /id="swarm-lead-select"/);
  assert.match(tabAiHtml, /id="ai-matrix-card"/);
  assert.match(tabAiHtml, /href="\/chat"/);
  assert.match(html, /data-mob-view="tab-ai"[\s\S]{0,120}Model AI/);

  assert.match(appJs, /saveNodeOllamaConfig/);
  assert.match(appJs, /saveNodeStrataConfig/);
  assert.match(appJs, /openAiTuningPanels/);
  assert.match(appJs, /\/api\/ai-control\/local-ai-config/);

  assert.match(serverJs, /'\/api\/ai-control\/local-ai-config'/);
  assert.match(serverJs, /'\/api\/peer-ai\/local-ai-config'/);
});

test('public/app.js does not have unguarded top-level addEventListener or renderMesh lookups for missing HTML IDs', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

  const lines = appJs.split('\n');
  const missingListeners = [];
  lines.forEach((line, idx) => {
    for (const m of line.matchAll(/document\.getElementById\((["'`])([^"'`$]+)\1\)\.addEventListener\(/g)) {
      if (!htmlIds.has(m[2])) {
        missingListeners.push(`app.js:${idx + 1} #${m[2]}`);
      }
    }
  });
  assert.deepEqual(missingListeners, [], `Found unguarded .addEventListener on missing IDs: ${missingListeners.join(', ')}`);

  assert.match(appJs, /document\.getElementById\('select-node'\)\?\.addEventListener\('change',\s*updateProjectDropdown\)/);
  assert.match(appJs, /const selNode = document\.getElementById\('select-node'\);\s*if \(selNode\)/);
  assert.match(appJs, /function updateProjectDropdown\(\)\s*\{[\s\S]{0,180}if \(!selNode \|\| !selProj\) return;/);
});

test('Context length (num_ctx) presets and backend limits support 64K, 128K, 256K, 512K, and 1M (1048576)', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  const expectedValues = ['65536', '131072', '262144', '524288', '1048576'];
  for (const val of expectedValues) {
    assert.ok(indexHtml.includes(`value="${val}"`), `public/index.html missing option ${val}`);
    assert.ok(chatHtml.includes(`value="${val}"`), `public/chat.html missing option ${val}`);
    assert.ok(appJs.includes(val), `public/app.js missing ctxPreset ${val}`);
    assert.ok(chatJs.includes(`'${val}'`), `public/chat.js missing preset ${val}`);
  }
  assert.match(chatHtml, /id="inp-custom-ctx"[^>]*max="1048576"/);
  assert.match(chatJs, /ollamaNumCtx > 1048576/);
  assert.match(serverJs, /rawCtx > 1048576/);
});
