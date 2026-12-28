import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { LOCAL_ENGINE_IDS, sanitizeLocalAiConfig } from '../src/config.mjs';
import { getUnslothDetails, normalizeUnslothBaseUrl } from '../src/ai-models.mjs';
import { LocalRuntimeSwitcher, diagnoseTaskProfile } from '../src/local-runtime-switcher.mjs';
import { buildAiRoster } from '../src/swarm.mjs';

test('LOCAL_ENGINE_IDS includes unsloth and sanitizeLocalAiConfig validates/clamps all Unsloth options', () => {
  assert.ok(LOCAL_ENGINE_IDS.includes('unsloth'));
  const sanitized = sanitizeLocalAiConfig({
    unsloth: {
      endpointUrl: 'http://192.168.34.161:8888/',
      access: 'lan',
      port: 11434, // collides with ollama -> resets to 8888
      model: 'unsloth/Qwen3-UD-Q4_K_XL',
      autoSwitch: false,
      vramExclusive: false,
      idleAutoStopMin: 999, // clamped to 240
      extraArgs: '--no-browser; rm -rf /'
    }
  });
  assert.equal(sanitized.unsloth.endpointUrl, 'http://192.168.34.161:8888');
  assert.equal(sanitized.unsloth.access, 'lan');
  assert.equal(sanitized.unsloth.port, 8888);
  assert.equal(sanitized.unsloth.model, 'unsloth/Qwen3-UD-Q4_K_XL');
  assert.equal(sanitized.unsloth.autoSwitch, false);
  assert.equal(sanitized.unsloth.vramExclusive, false);
  assert.equal(sanitized.unsloth.idleAutoStopMin, 240);
  assert.ok(!sanitized.unsloth.extraArgs.includes('rm'));
  assert.equal(normalizeUnslothBaseUrl('http://127.0.0.1:8888/v1/models'), 'http://127.0.0.1:8888');
});

test('getUnslothDetails detects a live OpenAI-compatible Unsloth server and prefers configured model', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'unsloth/Qwen3-32B-UD-Q4_K_XL', owned_by: 'unsloth' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const details = await getUnslothDetails(`http://127.0.0.1:${port}`, {
      unslothConfig: { endpointUrl: `http://127.0.0.1:${port}`, port, model: 'custom-unsloth-model' }
    });
    assert.equal(details.available, true);
    assert.equal(details.apiBaseUrl, `http://127.0.0.1:${port}/v1`);
    assert.equal(details.models.length, 1);
    assert.equal(details.activeModel, 'custom-unsloth-model');
  } finally {
    server.close();
  }
});

test('LocalRuntimeSwitcher respects Unsloth autoSwitch, vramExclusive, and idleAutoStopMin options', async () => {
  // autoSwitch=false blocks explicit routing
  const blockedPlan = diagnoseTaskProfile({
    instruction: 'dùng unsloth phân tích code này',
    availableOllamaModels: [{ name: 'qwen2.5-coder:7b' }],
    unsloth: { available: true, hasModels: true, models: ['unsloth-q4'], autoSwitch: false }
  });
  assert.notEqual(blockedPlan.engine, 'unsloth');

  // autoSwitch=true routes explicitly to unsloth
  const allowedPlan = diagnoseTaskProfile({
    instruction: 'dùng unsloth phân tích code này',
    availableOllamaModels: [{ name: 'qwen2.5-coder:7b' }],
    unsloth: { available: true, hasModels: true, models: ['unsloth-q4'], autoSwitch: true }
  });
  assert.equal(allowedPlan.engine, 'unsloth');

  // vramExclusive=false does NOT stop Unsloth when switching away; vramExclusive=true DOES
  let stopped = 0;
  let exclusive = false;
  let idleAllowed = false;
  const switcher = new LocalRuntimeSwitcher({
    fetchFn: async () => ({ ok: true, json: async () => ({ models: [] }) }),
    unslothHooks: {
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

test('buildAiRoster exposes unsloth engine and UI wires configurable Unsloth options panel', () => {
  const roster = buildAiRoster([
    {
      nodeId: 'node-unsloth-test',
      nodeName: 'Unsloth-Box',
      online: true,
      ollama: { available: false, models: [] },
      unsloth: { available: true, installed: true, models: [{ name: 'unsloth/qwen3' }], apiBaseUrl: 'http://127.0.0.1:8888/v1' }
    }
  ]);
  assert.equal(roster[0].unslothAvailable, true);
  assert.deepEqual(roster[0].unslothModels, ['unsloth/qwen3']);
  assert.ok(roster[0].engines.includes('unsloth'));

  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  assert.match(appJs, /saveNodeUnslothConfig/);
  assert.match(appJs, /startUnslothOnNode/);
  assert.match(appJs, /stopUnslothOnNode/);
  assert.match(appJs, /un-autoswitch-/);
  assert.match(appJs, /un-vramex-/);
  assert.match(appJs, /un-idle-/);
  assert.match(html, /data-local-engine="unsloth"/);
});
