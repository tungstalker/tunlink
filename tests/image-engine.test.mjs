import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  IMAGE_MODEL_PRESETS,
  MIN_ROOT_FREE_GB,
  inspectInstallPathDisk,
  ensureVramForImageGen,
  buildComfyWorkflow,
  buildExtraModelPathsYaml,
  translatePromptForImageGen,
  LocalImageEngineManager
} from '../src/image-engine.mjs';

const ROOT_DIR = path.resolve(new URL('..', import.meta.url).pathname);

test('IMAGE_MODEL_PRESETS exposes all 3 curated presets with valid model paths and VRAM budgets', () => {
  const ids = IMAGE_MODEL_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ['z-image-turbo-int8', 'flux2-klein-4b-fp8', 'qwen-image-2.1-q4']);
  for (const p of IMAGE_MODEL_PRESETS) {
    assert.ok(p.requiredVramMb >= 4000 && p.requiredVramMb <= 10000);
    assert.ok(p.files.some((f) => f.role === 'unet'));
    assert.ok(p.files.some((f) => f.role === 'clip'));
    assert.ok(p.files.some((f) => f.role === 'vae'));
    assert.ok(p.files.every((f) => /^https:\/\/huggingface\.co\//.test(f.url)));
  }
});

test('inspectInstallPathDisk blocks when root / free space < 25 GB and allows healthy disk', () => {
  const lowRoot = inspectInstallPathDisk('/media/tun/HDD 2TB/ModelAI-HDD-27122026/comfyui', {
    statfsOverride: (p) => p === '/'
      ? { ok: true, probePath: '/', freeGb: MIN_ROOT_FREE_GB - 5, totalGb: 200, usedPct: 90 }
      : { ok: true, probePath: '/media/tun/HDD 2TB', freeGb: 100, totalGb: 1800, usedPct: 94 }
  });
  assert.equal(lowRoot.blockedByRootSpace, true);
  assert.equal(lowRoot.ok, false);
  assert.ok(lowRoot.warnings.length >= 1);

  const okDisk = inspectInstallPathDisk('/media/tun/HDD 2TB/ModelAI-HDD-27122026/comfyui', {
    statfsOverride: (p) => p === '/'
      ? { ok: true, probePath: '/', freeGb: 110, totalGb: 218, usedPct: 47 }
      : { ok: true, probePath: '/media/tun/HDD 2TB', freeGb: 80, totalGb: 1900, usedPct: 95 }
  });
  assert.equal(okDisk.blockedByRootSpace, false);
  assert.equal(okDisk.ok, true);
  assert.equal(okDisk.freeGb, 80);
});

test('buildComfyWorkflow produces valid API workflow JSON for Z-Image-Turbo and FLUX.2 klein 4B', () => {
  const z = buildComfyWorkflow({ presetId: 'z-image-turbo-int8', prompt: 'peaceful afternoon sunset', width: 1024, height: 1024, seed: 42 });
  assert.equal(z['1'].class_type, 'UNETLoader');
  assert.equal(z['1'].inputs.unet_name, 'z_image_turbo_int8_convrot.safetensors');
  assert.equal(z['3'].inputs.clip_name, 'qwen_3_4b_fp8_mixed.safetensors');
  assert.equal(z['4'].inputs.vae_name, 'ae.safetensors');
  assert.equal(z['8'].inputs.steps, 8);
  assert.equal(z['8'].inputs.cfg, 1.0);
  assert.equal(z['7'].inputs.width, 1024);
  assert.equal(z['7'].inputs.height, 1024);

  const fl = buildComfyWorkflow({ presetId: 'flux2-klein-4b-fp8', prompt: 'sunset', width: 1024, height: 1024, seed: 7 });
  assert.equal(fl['1'].inputs.unet_name, 'flux-2-klein-4b-fp8.safetensors');
  assert.equal(fl['2'].inputs.type, 'flux2');
  assert.equal(fl['7'].inputs.steps, 4);

  const yaml = buildExtraModelPathsYaml({ modelDir: '/media/tun/HDD 2TB/ModelAI-HDD-27122026/comfyui/models' });
  assert.match(yaml, /base_path: "\/media\/tun\/HDD 2TB\/ModelAI-HDD-27122026\/comfyui\/models"/);
});

test('ensureVramForImageGen evicts loaded Ollama models when free VRAM < threshold and waits until freed', async () => {
  let evicted = false;
  let calls = 0;
  const res = await ensureVramForImageGen({
    requiredVramMb: 7500,
    gpuDevice: '0',
    ollamaUrl: 'http://127.0.0.1:11434',
    autoEvictOllama: true,
    pollIntervalMs: 10,
    waitMs: 500,
    queryGpusFn: async () => {
      calls += 1;
      return [{ index: 0, name: 'RTX 3080', totalMb: 12288, freeMb: evicted ? 11500 : 390 }];
    },
    evictOllamaFn: async () => {
      evicted = true;
      return { ok: true, evicted: ['qwen4:35b-a3b'] };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.evictionTriggered, true);
  assert.deepEqual(res.evictedModels, ['qwen4:35b-a3b']);
  assert.equal(res.beforeFreeMb, 390);
  assert.equal(res.afterFreeMb, 11500);
  assert.ok(calls >= 2);
});

test('translatePromptForImageGen converts Vietnamese scene prompt to English without needing cloud API', async () => {
  const out = await translatePromptForImageGen('buổi chiều hoàng hôn yên bình');
  assert.match(out, /sunset/i);
  assert.doesNotMatch(out, /hoàng hôn/);
});

test('LocalImageEngineManager generates PNG via ComfyUI API (/prompt -> /history -> /view) without Gemini API key', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-comfy-mock-'));
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const mockComfy = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/system_stats') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ system: { os: 'linux' } }));
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ prompt_id: 'pid-123' }));
    }
    if (u.pathname === '/history/pid-123') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        'pid-123': {
          status: { status_str: 'success' },
          outputs: { '10': { images: [{ filename: 'tunlink-test.png', subfolder: '', type: 'output' }] } }
        }
      }));
    }
    if (u.pathname === '/view') {
      res.setHeader('Content-Type', 'image/png');
      return res.end(fakePng);
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => mockComfy.listen(0, '127.0.0.1', r));
  const { port } = mockComfy.address();

  try {
    // Create fake ComfyUI install & preset files
    fs.mkdirSync(path.join(tmpDir, 'ComfyUI'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'ComfyUI', 'main.py'), '# mock');
    fs.mkdirSync(path.join(tmpDir, '.venv', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.venv', 'bin', 'python'), '#!/bin/sh\n');
    fs.mkdirSync(path.join(tmpDir, 'output'), { recursive: true });
    const preset = IMAGE_MODEL_PRESETS[0];
    for (const f of preset.files) {
      const fp = path.join(tmpDir, 'models', f.subdir, f.fileName);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      const fd = fs.openSync(fp, 'w');
      fs.ftruncateSync(fd, f.expectedBytes);
      fs.closeSync(fd);
    }

    const cfg = {
      ollamaUrl: 'http://127.0.0.1:1',
      imageEngine: {
        enabled: true,
        installDir: tmpDir,
        port,
        gpuDevice: '0',
        activePreset: 'z-image-turbo-int8',
        autoEvictOllama: true
      }
    };
    const mgr = new LocalImageEngineManager({ getConfig: () => cfg, saveConfig: () => {} });
    const out = await mgr.generateImage({
      prompt: 'buổi chiều hoàng hôn yên bình',
      queryGpusFn: async () => [{ index: 0, name: 'RTX 3080', totalMb: 12288, freeMb: 11000 }],
      evictOllamaFn: async () => ({ ok: true, evicted: [] })
    });

    assert.equal(out.ok, true);
    assert.equal(out.mode, 'local-comfyui');
    assert.equal(out.model, 'z-image-turbo-int8');
    assert.equal(out.fileName, 'tunlink-test.png');
    assert.deepEqual(Buffer.from(out.base64, 'base64'), fakePng);
  } finally {
    await new Promise((r) => mockComfy.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UI contract exposes Local Image AI (ComfyUI) panel, folder picker, and API endpoints', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(html, /id="machine-image-engine-box"/);
  assert.match(html, /id="img-eng-install-dir"/);
  assert.match(html, /id="img-eng-gpu-select"/);
  assert.match(html, /id="img-eng-presets-grid"/);
  assert.match(appJs, /\/image-engine\/install/);
  assert.match(appJs, /\/image-engine\/download-model/);
  assert.match(appJs, /window\.loadImageEnginePanel\s*=/);
});
