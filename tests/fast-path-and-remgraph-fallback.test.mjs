import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  shouldTriggerImageGenIntent,
  shouldSkipOllamaPullFastPath,
  ContextOptimizerRegistry,
  buildCapabilityStages
} from '../src/routing/index.mjs';
import { parseDirectOllamaPullIntent } from '../src/orchestrator/index.mjs';
import {
  buildComfyWorkflow,
  LocalImageEngineManager
} from '../src/image-engine.mjs';

describe('Fast-Path Router anti-false-positive guards', () => {
  it('blocks image-gen for all 10 technical/system signals while allowing legitimate image prompts', () => {
    const blocked = [
      'Chạy shell tạo ảnh thử nghiệm',
      'Đặt CUDA_VISIBLE_DEVICES=0 để tạo ảnh',
      'Khởi động ComfyUI tạo ảnh cục bộ',
      'Dùng ollama để hỗ trợ tạo ảnh',
      'Dùng wget tải checkpoint tạo ảnh',
      'Kiểm tra df -h trước khi tạo ảnh',
      'Chạy nvidia-smi xem VRAM tạo ảnh',
      'Cấu hình pipeline tạo ảnh',
      'Tải model tạo ảnh mới về máy',
      'Cài đặt công cụ tạo ảnh'
    ];
    for (const p of blocked) {
      assert.equal(shouldTriggerImageGenIntent(p), false, `Must NOT trigger image-gen: ${p}`);
    }

    assert.equal(shouldTriggerImageGenIntent('Hãy tạo ảnh một chú mèo phi hành gia'), true);
    assert.equal(shouldTriggerImageGenIntent('Vẽ tranh phong cảnh Đà Lạt lúc bình minh'), true);
    assert.equal(shouldTriggerImageGenIntent('Generate an image of a snowy cabin'), true);
  });

  it('blocks HuggingFace -> Ollama fast-path when prompt references ComfyUI/wget/shell/.safetensors/diffusion_models/text_encoders/vae', () => {
    const hfBlocked = [
      'Tải https://huggingface.co/Comfy-Org/Z-Image-Turbo về ComfyUI',
      'wget -c https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/a.safetensors',
      'Chạy shell kéo https://huggingface.co/Comfy-Org/Z-Image-Turbo',
      'Tải file model.safetensors từ https://huggingface.co/org/repo',
      'Tải vào diffusion_models từ https://huggingface.co/org/repo',
      'Tải vào text_encoders từ https://huggingface.co/org/repo',
      'Tải vào vae từ https://huggingface.co/org/repo'
    ];
    for (const p of hfBlocked) {
      assert.equal(shouldSkipOllamaPullFastPath(p), true, `Expected skip flag for: ${p}`);
      assert.equal(parseDirectOllamaPullIntent(p), null, `Must NOT hijack to Ollama pull: ${p}`);
    }

    const okHf = parseDirectOllamaPullIntent('https://huggingface.co/bartowski/Qwen4-35B-A3B-GGUF tải vào ollama');
    assert.ok(okHf && okHf.matched === true && okHf.isHuggingFace === true);

    const okCli = parseDirectOllamaPullIntent('ollama pull qwen3:8b');
    assert.ok(okCli && okCli.matched === true && okCli.rawRef === 'qwen3:8b');
  });
});

describe('RemGraph missing-binary/MCP safe fallback', () => {
  it('falls back safely from provider remgraph/rem-graph to none with warning when uninstalled', () => {
    const warnings = [];
    const logger = { warn: (msg) => warnings.push(String(msg)) };
    const registry = new ContextOptimizerRegistry([], {
      probeRemGraphFn: () => ({ available: false, reason: 'REMGRAPH_NOT_INSTALLED' })
    });

    for (const prov of ['remgraph', 'rem-graph']) {
      const res = registry.resolveEffective(
        { enabled: true, provider: prov, mode: 'token_saver' },
        { logger }
      );
      assert.equal(res.active, false);
      assert.equal(res.enabled, false);
      assert.equal(res.provider, 'none');
      assert.equal(res.fallbackReason, 'REMGRAPH_NOT_INSTALLED');
    }
    assert.ok(warnings.length >= 2);
    assert.match(warnings[0], /fallback về provider="none"/);

    const stages = buildCapabilityStages({
      presetId: 'hardware-optimal',
      nodes: [{ nodeId: 'n1', nodeName: 'cpu-node', platform: 'linux', online: true, fact_sheet: { compute_slots: [{ slot_id: 'gpu0', kind: 'cuda', vram_total_gb: 4, vram_free_gb: 3 }] } }],
      contextOptimizer: { enabled: true, provider: 'remgraph', mode: 'token_saver' },
      probeRemGraphFn: () => ({ available: false, reason: 'REMGRAPH_NOT_INSTALLED' }),
      logger
    });
    const researcher = stages.find((s) => s.id === 'researcher');
    assert.equal(researcher.useRemGraph, false);
    assert.equal(researcher.capabilityHint, 'embed/cpu');
    assert.equal(researcher.contextOptimizerResolved.provider, 'none');
    assert.equal(researcher.contextOptimizerResolved.fallbackReason, 'REMGRAPH_NOT_INSTALLED');

    const stagesEnabled = buildCapabilityStages({
      presetId: 'hardware-optimal',
      nodes: [],
      contextOptimizer: { enabled: true, provider: 'rem-graph', mode: 'token_saver' },
      remGraphAvailable: true,
      logger
    });
    assert.equal(stagesEnabled.find((s) => s.id === 'researcher').useRemGraph, true);
  });
});

describe('ComfyUI Wan 2.2 TI2V-5B preset & dual model-dir discovery', () => {
  it('builds a valid Wan22ImageToVideoLatent -> SaveVideo workflow and detects files in ComfyUI/models/*', () => {
    const wf = buildComfyWorkflow({ presetId: 'wan2.2-ti2v-5b', prompt: 'A cinematic ocean wave' });
    assert.equal(wf['1'].class_type, 'UNETLoader');
    assert.equal(wf['1'].inputs.unet_name, 'wan2.2_ti2v_5B_fp16.safetensors');
    assert.equal(wf['7'].class_type, 'Wan22ImageToVideoLatent');
    assert.equal(wf['10'].class_type, 'CreateVideo');
    assert.equal(wf['11'].class_type, 'SaveVideo');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-comfy-dual-'));
    try {
      const comfyModels = path.join(tmp, 'ComfyUI', 'models');
      fs.mkdirSync(path.join(comfyModels, 'diffusion_models'), { recursive: true });
      fs.mkdirSync(path.join(comfyModels, 'text_encoders'), { recursive: true });
      fs.mkdirSync(path.join(comfyModels, 'vae'), { recursive: true });
      // Write stub files >= 90% is impractical for GB sizes; verify exists=true & sizeBytes>0 from ComfyUI/models/*
      fs.writeFileSync(path.join(comfyModels, 'diffusion_models', 'wan2.2_ti2v_5B_fp16.safetensors'), 'stub-unet');
      fs.writeFileSync(path.join(comfyModels, 'text_encoders', 'umt5_xxl_fp8_e4m3fn_scaled.safetensors'), 'stub-clip');
      fs.writeFileSync(path.join(comfyModels, 'vae', 'wan2.2_vae.safetensors'), 'stub-vae');

      const mgr = new LocalImageEngineManager({ getConfig: () => ({ imageEngine: { installDir: tmp } }) });
      const statuses = mgr.listPresetStatuses(mgr._getPaths());
      const wan = statuses.find((p) => p.id === 'wan2.2-ti2v-5b');
      assert.ok(wan);
      assert.equal(wan.mediaKind, 'video');
      assert.equal(wan.partial, true);
      assert.equal(wan.files.every((f) => f.exists && f.sizeBytes > 0), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
