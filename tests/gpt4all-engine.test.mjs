import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_ENGINE_IDS, sanitizeLocalAiConfig } from '../src/config.mjs';
import { getGpt4AllDetails, normalizeGpt4AllBaseUrl } from '../src/ai-models.mjs';
import { LocalRuntimeSwitcher, diagnoseTaskProfile } from '../src/local-runtime-switcher.mjs';
import { buildAiRoster } from '../src/swarm.mjs';

test('LOCAL_ENGINE_IDS includes gpt4all and sanitizeLocalAiConfig validates/clamps all GPT4All options', () => {
  assert.ok(LOCAL_ENGINE_IDS.includes('gpt4all'));
  const sanitized = sanitizeLocalAiConfig({
    gpt4all: {
      endpointUrl: 'http://192.168.34.161:4891/',
      access: 'lan',
      port: 11434, // collides with ollama -> resets to 4891
      model: 'Meta-Llama-3-8B-Instruct.Q4_0.gguf',
      autoSwitch: false,
      vramExclusive: false,
      idleAutoStopMin: 999, // clamped to 240
      extraArgs: '--verbose; rm -rf /'
    }
  });
  assert.equal(sanitized.gpt4all.endpointUrl, 'http://192.168.34.161:4891');
  assert.equal(sanitized.gpt4all.access, 'lan');
  assert.equal(sanitized.gpt4all.port, 4891);
  assert.equal(sanitized.gpt4all.model, 'Meta-Llama-3-8B-Instruct.Q4_0.gguf');
  assert.equal(sanitized.gpt4all.autoSwitch, false);
  assert.equal(sanitized.gpt4all.vramExclusive, false);
  assert.equal(sanitized.gpt4all.idleAutoStopMin, 240);
  assert.ok(!sanitized.gpt4all.extraArgs.includes('rm'));
  assert.equal(normalizeGpt4AllBaseUrl('http://127.0.0.1:4891/v1/models'), 'http://127.0.0.1:4891');
});

test('getGpt4AllDetails detects a live OpenAI-compatible GPT4All Local API server (:4891) and local GGUF folder', async () => {
  const tmpModels = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gpt4all-models-'));
  fs.writeFileSync(path.join(tmpModels, 'orca-mini-3b-gguf2-q4_0.gguf'), 'fake-gguf');
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'Llama 3 8B Instruct', owned_by: 'gpt4all' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const details = await getGpt4AllDetails(`http://127.0.0.1:${port}`, {
      gpt4allConfig: { endpointUrl: `http://127.0.0.1:${port}`, port, model: 'custom-gpt4all-model' },
      modelsDir: tmpModels
    });
    assert.equal(details.available, true);
    assert.equal(details.apiBaseUrl, `http://127.0.0.1:${port}/v1`);
    assert.equal(details.models.length, 1);
    assert.equal(details.activeModel, 'custom-gpt4all-model');
    assert.ok(details.localModelFiles.includes('orca-mini-3b-gguf2-q4_0.gguf'));
  } finally {
    server.close();
    fs.rmSync(tmpModels, { recursive: true, force: true });
  }
});

test('LocalRuntimeSwitcher respects GPT4All autoSwitch, vramExclusive, and idleAutoStopMin options', async () => {
  const blockedPlan = diagnoseTaskProfile({
    instruction: 'dùng gpt4all tóm tắt tài liệu này',
    availableOllamaModels: [{ name: 'qwen2.5-coder:7b' }],
    gpt4all: { available: true, hasModels: true, models: ['Llama 3 8B Instruct'], autoSwitch: false }
  });
  assert.notEqual(blockedPlan.engine, 'gpt4all');

  const allowedPlan = diagnoseTaskProfile({
    instruction: 'dùng gpt4all tóm tắt tài liệu này',
    availableOllamaModels: [{ name: 'qwen2.5-coder:7b' }],
    gpt4all: { available: true, hasModels: true, models: ['Llama 3 8B Instruct'], autoSwitch: true }
  });
  assert.equal(allowedPlan.engine, 'gpt4all');

  let stopped = 0;
  let exclusive = false;
  let idleAllowed = false;
  const switcher = new LocalRuntimeSwitcher({
    fetchFn: async () => ({ ok: true, json: async () => ({ models: [] }) }),
    gpt4allHooks: {
      getDetails: async () => ({ available: true }),
      stop: async () => { stopped += 1; },
      isVramExclusive: () => exclusive,
      isIdleStopAllowed: () => idleAllowed
    }
  });
  await switcher.stopAllNonTargetEngines('ollama', 'test');
  assert.equal(stopped, 0);
  await switcher.sleepAllLocalEngines('idle_cooldown');
  assert.equal(stopped, 0);

  exclusive = true;
  idleAllowed = true;
  await switcher.stopAllNonTargetEngines('ollama', 'test');
  assert.equal(stopped, 1);
  await switcher.sleepAllLocalEngines('idle_cooldown');
  assert.equal(stopped, 2);
});

test('buildAiRoster exposes gpt4all engine and UI wires configurable GPT4All options panel', () => {
  const roster = buildAiRoster([
    {
      nodeId: 'node-gpt4all-test',
      nodeName: 'GPT4All-Box',
      online: true,
      ollama: { available: false, models: [] },
      gpt4all: { available: true, installed: true, models: [{ name: 'Llama 3 8B Instruct' }], apiBaseUrl: 'http://127.0.0.1:4891/v1' }
    }
  ]);
  assert.equal(roster[0].gpt4allAvailable, true);
  assert.deepEqual(roster[0].gpt4allModels, ['Llama 3 8B Instruct']);
  assert.ok(roster[0].engines.includes('gpt4all'));

  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  assert.match(appJs, /saveNodeGpt4AllConfig/);
  assert.match(appJs, /startGpt4AllOnNode/);
  assert.match(appJs, /stopGpt4AllOnNode/);
  assert.match(appJs, /g4a-autoswitch-/);
  assert.match(appJs, /g4a-vramex-/);
  assert.match(appJs, /g4a-idle-/);
  assert.match(html, /data-local-engine="gpt4all"/);
});
