import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OS_DISK_HARD_CAP_PERCENT } from './disk-watch.mjs';
import { buildMacExecEnv, stripMacQuarantine, detectMacMetalCapability } from './macos-node.mjs';
import {
  DEFAULT_DETAIL_REFINE_CONFIG,
  classifyResolutionBadge,
  parseMediaResolutionAndAspect,
  readImageDimensionsFromBuffer,
  computeTargetDimsFromSource,
  findInstalledUpscaleModel,
  appendUpscaleNodesToWorkflow,
  buildStandaloneUpscaleWorkflow,
  buildWan22I2vWorkflow,
  upscaleImageCpuSafe,
  transcodeVideoBrowserSafe,
  planDualGpuMediaExecution
} from './engines/index.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_COMFY_MOUNT_DIR = '/media/tun/HDD 2TB/ModelAI-HDD-27122026/comfyui';
export const MIN_ROOT_FREE_GB = 25;
export const DEFAULT_IMAGE_ENGINE_PORT = 8188;

export const IMAGE_MODEL_PRESETS = Object.freeze([
  {
    id: 'z-image-turbo-int8',
    name: 'Z-Image-Turbo 6B (INT8)',
    badge: 'Khuyên dùng • Apache 2.0',
    vramLabel: '~6–8 GB VRAM',
    requiredVramMb: 7500,
    totalSizeGb: 12.14,
    steps: 9,
    cfg: 1.2,
    sampler: 'res_multistep',
    scheduler: 'simple',
    clipType: 'lumina2',
    workflowKind: 'z-image-turbo',
    description: 'Model tạo ảnh 6B nhanh (8 bước), chất lượng cao, chạy mượt trên RTX 3080/3060 12GB.',
    files: [
      {
        subdir: 'diffusion_models',
        fileName: 'z_image_turbo_int8_convrot.safetensors',
        url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors',
        expectedBytes: 6200000000,
        role: 'unet'
      },
      {
        subdir: 'text_encoders',
        fileName: 'qwen_3_4b_fp8_mixed.safetensors',
        url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors',
        expectedBytes: 5630000000,
        role: 'clip'
      },
      {
        subdir: 'vae',
        fileName: 'ae.safetensors',
        url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors',
        expectedBytes: 340000000,
        role: 'vae'
      }
    ]
  },
  {
    id: 'flux2-klein-4b-fp8',
    name: 'FLUX.2 [klein] 4B (FP8)',
    badge: 'Siêu nhẹ • Apache 2.0',
    vramLabel: '~4–5 GB VRAM',
    requiredVramMb: 5500,
    totalSizeGb: 8.26,
    steps: 4,
    cfg: 1.0,
    sampler: 'euler',
    scheduler: 'simple',
    clipType: 'flux2',
    workflowKind: 'flux2-klein',
    description: 'Siêu nhẹ, siêu tốc (4 bước), phù hợp khi GPU đang bận hoặc ít VRAM.',
    files: [
      {
        subdir: 'diffusion_models',
        fileName: 'flux-2-klein-4b-fp8.safetensors',
        url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/flux-2-klein-4b-fp8.safetensors',
        expectedBytes: 4070000000,
        role: 'unet'
      },
      {
        subdir: 'text_encoders',
        fileName: 'qwen_3_4b_fp4_flux2.safetensors',
        url: 'https://huggingface.co/Comfy-Org/flux2-klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b_fp4_flux2.safetensors',
        expectedBytes: 3850000000,
        role: 'clip'
      },
      {
        subdir: 'vae',
        fileName: 'flux2-vae.safetensors',
        url: 'https://huggingface.co/Comfy-Org/flux2-klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors',
        expectedBytes: 340000000,
        role: 'vae'
      }
    ]
  },
  {
    id: 'qwen-image-2.1-q4',
    name: 'Qwen-Image 2.1 (GGUF Q4_K_M)',
    badge: 'Vẽ chữ đẹp • Text Rendering',
    vramLabel: '~6–8 GB VRAM',
    requiredVramMb: 7500,
    totalSizeGb: 19.43,
    steps: 20,
    cfg: 2.5,
    sampler: 'euler',
    scheduler: 'simple',
    clipType: 'qwen_image',
    workflowKind: 'qwen-image',
    description: 'Hiển thị chữ (typography) trong ảnh sắc nét, cần node ComfyUI-GGUF.',
    files: [
      {
        subdir: 'unet',
        fileName: 'qwen-image-Q4_K_M.gguf',
        url: 'https://huggingface.co/city96/Qwen-Image-gguf/resolve/main/qwen-image-Q4_K_M.gguf',
        expectedBytes: 13070000000,
        role: 'unet'
      },
      {
        subdir: 'text_encoders',
        fileName: 'qwen_2.5_vl_7b_nvfp4.safetensors',
        url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_nvfp4.safetensors',
        expectedBytes: 6110000000,
        role: 'clip'
      },
      {
        subdir: 'vae',
        fileName: 'qwen_image_vae.safetensors',
        url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/vae/qwen_image_vae.safetensors',
        expectedBytes: 250000000,
        role: 'vae'
      }
    ]
  },
  {
    id: 'wan2.2-ti2v-5b',
    name: 'Wan 2.2 TI2V-5B (FP16 Video)',
    badge: 'Video 5B • 12GB VRAM',
    mediaKind: 'video',
    vramLabel: '~9–11 GB VRAM',
    requiredVramMb: 9000,
    totalSizeGb: 16.5,
    steps: 20,
    cfg: 5.0,
    sampler: 'uni_pc',
    scheduler: 'simple',
    clipType: 'wan',
    workflowKind: 'wan2.2-ti2v',
    description: 'Tạo video từ văn bản/ảnh (Wan 2.2 TI2V-5B) tối ưu cho GPU 0 RTX 3080 12GB.',
    files: [
      {
        subdir: 'diffusion_models',
        fileName: 'wan2.2_ti2v_5B_fp16.safetensors',
        url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors',
        expectedBytes: 9000000000,
        role: 'unet'
      },
      {
        subdir: 'text_encoders',
        fileName: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
        url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors',
        expectedBytes: 5000000000,
        role: 'clip'
      },
      {
        subdir: 'vae',
        fileName: 'wan2.2_vae.safetensors',
        url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan2.2_vae.safetensors',
        expectedBytes: 1200000000,
        role: 'vae'
      }
    ]
  }
]);

export function getImageModelPreset(presetId) {
  const clean = String(presetId || '').trim().toLowerCase();
  return IMAGE_MODEL_PRESETS.find((p) => p.id === clean) || null;
}

export function getDefaultImageEngineDir({ fsMod = fs, platform = process.platform, homeDir = os.homedir() } = {}) {
  try {
    if (platform === 'darwin') {
      return path.join(homeDir, 'ModelAI', 'comfyui');
    }
    if (platform === 'linux' && fsMod.existsSync('/media/tun/HDD 2TB')) {
      return DEFAULT_COMFY_MOUNT_DIR;
    }
  } catch {}
  return '';
}

export function resolveImageEnginePaths(config = {}, { overrideInstallDir = '', overrideModelDir = '' } = {}) {
  const ie = config?.imageEngine && typeof config.imageEngine === 'object' ? config.imageEngine : {};
  const installDir = path.resolve(String(overrideInstallDir || ie.installDir || getDefaultImageEngineDir() || '').trim() || '/');
  const rawInstall = String(overrideInstallDir || ie.installDir || getDefaultImageEngineDir() || '').trim();
  if (!rawInstall) {
    return { configured: false, installDir: '', modelDir: '', comfyDir: '', venvDir: '', venvPython: '', outputDir: '', cacheDir: '', hfHome: '', pipCacheDir: '', uvCacheDir: '', torchHome: '', tmpDir: '', extraPathsFile: '' };
  }
  const modelDir = String(overrideModelDir || ie.modelDir || '').trim()
    ? path.resolve(String(overrideModelDir || ie.modelDir).trim())
    : path.join(installDir, 'models');
  const venvDir = path.join(installDir, '.venv');
  const venvPython = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
  const cacheDir = path.join(installDir, '.cache');
  return {
    configured: true,
    installDir,
    modelDir,
    comfyDir: path.join(installDir, 'ComfyUI'),
    venvDir,
    venvPython,
    outputDir: path.join(installDir, 'output'),
    cacheDir,
    hfHome: path.join(cacheDir, 'hf'),
    pipCacheDir: path.join(cacheDir, 'pip'),
    uvCacheDir: path.join(cacheDir, 'uv'),
    torchHome: path.join(cacheDir, 'torch'),
    tmpDir: path.join(installDir, '.tmp'),
    extraPathsFile: path.join(installDir, 'extra_model_paths.yaml')
  };
}

function readStatfs(targetPath, fsMod = fs) {
  let probe = path.resolve(String(targetPath || '/'));
  for (let i = 0; i < 16; i++) {
    try {
      if (fsMod.existsSync(probe)) {
        const st = fsMod.statfsSync(probe);
        const bsize = Number(st?.bsize) || 0;
        const totalBytes = (Number(st?.blocks) || 0) * bsize;
        const freeBytes = (Number(st?.bavail ?? st?.bfree) || 0) * bsize;
        const usedPct = totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : 0;
        return {
          ok: true,
          probePath: probe,
          totalGb: Math.round((totalBytes / 1024 ** 3) * 10) / 10,
          freeGb: Math.round((freeBytes / 1024 ** 3) * 10) / 10,
          usedPct
        };
      }
    } catch {}
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return { ok: false, probePath: targetPath, totalGb: 0, freeGb: 0, usedPct: 0 };
}

export function inspectInstallPathDisk(targetDir = '', { fsMod = fs, statfsOverride = null } = {}) {
  const rootPath = process.platform === 'win32' ? path.parse(process.cwd()).root : '/';
  const rootInfo = statfsOverride ? statfsOverride(rootPath) : readStatfs(rootPath, fsMod);
  const cleanDir = String(targetDir || '').trim();
  const targetInfo = cleanDir
    ? (statfsOverride ? statfsOverride(cleanDir) : readStatfs(cleanDir, fsMod))
    : rootInfo;
  const targetsRoot = cleanDir
    ? (path.resolve(cleanDir) === path.resolve(rootPath) || (targetInfo.probePath && rootInfo.totalGb > 0 && targetInfo.totalGb === rootInfo.totalGb && targetInfo.freeGb === rootInfo.freeGb))
    : true;
  const rootLowSpace = Number(rootInfo.freeGb) < MIN_ROOT_FREE_GB;
  const rootHardCap = Number(rootInfo.usedPct) >= OS_DISK_HARD_CAP_PERCENT;
  const blockedByRootSpace = rootLowSpace || (targetsRoot && rootHardCap);
  const warnings = [];
  if (rootLowSpace) {
    warnings.push(`Phân vùng gốc (${rootPath}) chỉ còn ${rootInfo.freeGb} GB trống (< ${MIN_ROOT_FREE_GB} GB an toàn) — tạm chặn cài đặt.`);
  }
  if (targetsRoot && rootHardCap) {
    warnings.push(`Đường dẫn đích nằm trên ổ OS (${rootPath}) đã dùng ${rootInfo.usedPct}% (trần cứng ${OS_DISK_HARD_CAP_PERCENT}%). Hãy chọn ổ đĩa phụ.`);
  }
  if (!targetsRoot && targetInfo.ok && targetInfo.freeGb < 15) {
    warnings.push(`Ổ đích (${cleanDir}) chỉ còn ${targetInfo.freeGb} GB trống — có thể không đủ để tải model.`);
  }
  return {
    ok: !blockedByRootSpace,
    installDir: cleanDir,
    targetsRoot,
    freeGb: targetInfo.freeGb,
    totalGb: targetInfo.totalGb,
    usedPct: targetInfo.usedPct,
    probePath: targetInfo.probePath,
    rootPath,
    rootFreeGb: rootInfo.freeGb,
    rootTotalGb: rootInfo.totalGb,
    rootUsedPct: rootInfo.usedPct,
    minRootFreeGb: MIN_ROOT_FREE_GB,
    blockedByRootSpace,
    warnings
  };
}

export async function queryNvidiaGpus({ execFileFn = execFileAsync } = {}) {
  try {
    const { stdout } = await execFileFn(
      'nvidia-smi',
      ['--query-gpu=index,name,memory.total,memory.free', '--format=csv,noheader,nounits'],
      { timeout: 4000 }
    );
    return String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(',').map((s) => s.trim());
        const index = Number(parts[0]);
        const name = parts[1] || `GPU ${parts[0]}`;
        const totalMb = Number(parts[2]) || 0;
        const freeMb = Number(parts[3]) || 0;
        return {
          index: Number.isFinite(index) ? index : 0,
          name,
          totalMb,
          freeMb,
          usedMb: Math.max(0, totalMb - freeMb)
        };
      });
  } catch {
    return [];
  }
}

export async function evictOllamaVram({ ollamaUrl = 'http://127.0.0.1:11434', fetchFn = fetch } = {}) {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const evicted = [];
  try {
    const psRes = await fetchFn(`${base}/api/ps`, { signal: AbortSignal.timeout(4000) });
    if (!psRes.ok) return { ok: false, evicted, reason: `HTTP ${psRes.status}` };
    const psData = await psRes.json().catch(() => ({}));
    const models = Array.isArray(psData?.models) ? psData.models : [];
    for (const m of models) {
      const name = String(m?.name || m?.model || '').trim();
      if (!name) continue;
      try {
        const evRes = await fetchFn(`${base}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: name, keep_alive: 0 }),
          signal: AbortSignal.timeout(10000)
        });
        if (evRes.ok) evicted.push(name);
      } catch {}
    }
    return { ok: true, evicted };
  } catch (err) {
    return { ok: false, evicted, reason: err?.message || 'ollama unreachable' };
  }
}

function pickTargetGpu(gpus = [], gpuDevice = 'auto') {
  if (!Array.isArray(gpus) || gpus.length === 0) return null;
  const dev = String(gpuDevice || 'auto').trim().toLowerCase();
  if (dev !== 'auto' && /^\d+$/.test(dev)) {
    const explicit = gpus.find((g) => g.index === Number(dev));
    if (explicit) return explicit;
  }
  return [...gpus].sort((a, b) => (b.freeMb || 0) - (a.freeMb || 0))[0];
}

export async function ensureVramForImageGen({
  requiredVramMb = 7500,
  gpuDevice = 'auto',
  ollamaUrl = 'http://127.0.0.1:11434',
  autoEvictOllama = true,
  queryGpusFn = queryNvidiaGpus,
  evictOllamaFn = evictOllamaVram,
  waitMs = 15000,
  pollIntervalMs = 750
} = {}) {
  const beforeGpus = await queryGpusFn();
  const targetBefore = pickTargetGpu(beforeGpus, gpuDevice);
  const info = {
    gpuIndex: targetBefore?.index ?? null,
    gpuName: targetBefore?.name || '',
    totalMb: targetBefore?.totalMb || 0,
    beforeFreeMb: targetBefore?.freeMb || 0,
    afterFreeMb: targetBefore?.freeMb || 0,
    requiredVramMb,
    evictedModels: [],
    evictionTriggered: false
  };
  if (!targetBefore || targetBefore.freeMb >= requiredVramMb || !autoEvictOllama) {
    return { ok: true, ...info };
  }

  info.evictionTriggered = true;
  const ev = await evictOllamaFn({ ollamaUrl });
  info.evictedModels = Array.isArray(ev?.evicted) ? ev.evicted : [];

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollIntervalMs));
    const curGpus = await queryGpusFn();
    const curTarget = pickTargetGpu(curGpus, gpuDevice);
    if (curTarget) {
      info.afterFreeMb = curTarget.freeMb;
      info.gpuIndex = curTarget.index;
      info.gpuName = curTarget.name;
      if (curTarget.freeMb >= requiredVramMb) {
        return { ok: true, ...info };
      }
    }
  }
  return { ok: info.afterFreeMb >= Math.min(requiredVramMb, 5000), ...info };
}

export function buildExtraModelPathsYaml(paths) {
  return [
    'tunlink:',
    `  base_path: "${paths.modelDir}"`,
    '  checkpoints: checkpoints',
    '  diffusion_models: diffusion_models',
    '  unet: unet',
    '  text_encoders: text_encoders',
    '  clip: text_encoders',
    '  vae: vae',
    '  loras: loras',
    '  upscale_models: upscale_models',
    ''
  ].join('\n');
}

export const PHOTOREALISM_ENHANCER_SUFFIX = 'photorealistic candid photography, sharp natural facial features, realistic skin texture, natural lighting, 35mm lens, high detail';
export const DEFAULT_NEGATIVE_PHOTO_PROMPT = 'blurry, out of focus, distorted face, asymmetrical eyes, deformed fingers, oversaturated, neon color burn, plastic skin, wax figure, lowres, jpeg artifacts, watermark, text';
export const NON_PHOTO_STYLE_RE = /\b(anime|manga|cartoon|chibi|pixel\s*art|watercolor|oil\s*painting|sketch|line\s*art|comic|vector|svg|3d\s*render|low\s*poly|isometric|tranh\s*vẽ|hoạt\s*hình)\b/i;

const VI_SCENE_DICT = [
  [/buổi chiều hoàng hôn yên bình/gi, 'peaceful golden afternoon sunset over a calm horizon, warm soft sunlight, serene atmosphere, gentle clouds'],
  [/quán cà phê|cà phê/gi, 'cozy coffee shop cafe'],
  [/sài gòn/gi, 'Saigon Ho Chi Minh City'],
  [/hà nội/gi, 'Hanoi'],
  [/đà lạt/gi, 'Da Lat misty highlands'],
  [/mưa nhẹ/gi, 'light soft rain with wet street reflections'],
  [/ánh đèn vàng ấm/gi, 'warm golden tungsten ambient lights'],
  [/buổi tối/gi, 'evening night atmosphere'],
  [/điện ảnh/gi, 'cinematic film look'],
  [/chân dung/gi, 'natural portrait'],
  [/khuôn mặt/gi, 'expressive face'],
  [/đường phố/gi, 'vibrant street scene'],
  [/nước cocktail|cocktail/gi, 'artisanal craft cocktail glass'],
  [/hoàng hôn/gi, 'golden hour sunset'],
  [/bình minh/gi, 'serene sunrise morning light'],
  [/buổi chiều/gi, 'warm afternoon light'],
  [/buổi sáng/gi, 'fresh morning light'],
  [/ban đêm/gi, 'night scene with soft ambient lighting'],
  [/yên bình/gi, 'peaceful serene tranquil atmosphere'],
  [/bãi biển/gi, 'calm beach ocean waves'],
  [/biển/gi, 'ocean sea'],
  [/núi/gi, 'scenic mountains'],
  [/rừng/gi, 'lush forest trees'],
  [/thành phố/gi, 'cityscape skyline'],
  [/con mèo|mèo/gi, 'cute cat'],
  [/con chó|chó/gi, 'friendly dog'],
  [/cô gái/gi, 'young woman'],
  [/chàng trai/gi, 'young man'],
  [/hoa/gi, 'blooming flowers'],
  [/mưa/gi, 'soft rain reflections'],
  [/tuyết/gi, 'snowy winter landscape'],
  [/tranh vẽ|vẽ/gi, 'digital illustration artwork'],
  [/chân thực|ảnh thật/gi, 'photorealistic'],
  [/tạo ảnh|vẽ ảnh/gi, '']
];

function hasVietnameseText(text = '') {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(String(text || ''));
}

export function enhancePromptForPhotorealism(englishPrompt = '', { originalPrompt = '' } = {}) {
  const clean = String(englishPrompt || '').replace(/\s{2,}/g, ' ').trim();
  if (!clean) return PHOTOREALISM_ENHANCER_SUFFIX;
  if (NON_PHOTO_STYLE_RE.test(originalPrompt) || NON_PHOTO_STYLE_RE.test(clean)) return clean;
  if (/photorealistic candid photography/i.test(clean)) return clean;
  return `${clean.replace(/[.,;:\s]+$/g, '')}, ${PHOTOREALISM_ENHANCER_SUFFIX}`.slice(0, 760);
}

export async function translatePromptForImageGen(rawPrompt = '', { translateFn = null, enhance = true } = {}) {
  const clean = String(rawPrompt || '').trim();
  if (!clean) return '';
  let base = clean;
  if (hasVietnameseText(clean)) {
    let translated = '';
    if (typeof translateFn === 'function') {
      try {
        const res = String(await translateFn(clean) || '').trim();
        if (res && res.length >= 4 && !hasVietnameseText(res)) {
          translated = res.slice(0, 600);
        }
      } catch {}
    }
    if (translated) {
      base = translated;
    } else {
      let fallback = clean;
      for (const [re, rep] of VI_SCENE_DICT) {
        fallback = fallback.replace(re, rep);
      }
      base = fallback.replace(/\s{2,}/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '').trim() || clean;
    }
  }
  return enhance !== false ? enhancePromptForPhotorealism(base, { originalPrompt: clean }) : base;
}

export function buildComfyWorkflow({
  presetId = 'z-image-turbo-int8',
  prompt = '',
  negativePrompt = '',
  width = 1024,
  height = 1024,
  steps = null,
  cfg = null,
  seed = null,
  filenamePrefix = 'tunlink',
  upscaleModelName = '',
  targetWidth = 0,
  targetHeight = 0,
  inputImageName = '',
  length = 49,
  fps = 24
} = {}) {
  const preset = getImageModelPreset(presetId) || IMAGE_MODEL_PRESETS[0];
  const w = Math.max(256, Math.min(2048, Math.round(Number(width) / 16) * 16 || 1024));
  const h = Math.max(256, Math.min(2048, Math.round(Number(height) / 16) * 16 || 1024));
  const tgtW = Number(targetWidth) || 0;
  const tgtH = Number(targetHeight) || 0;
  const shouldAppendUpscale = Boolean(upscaleModelName && (tgtW > w || tgtH > h));
  const effSteps = steps !== null && steps !== undefined && steps !== '' && Number.isFinite(Number(steps)) && Number(steps) > 0 ? Number(steps) : preset.steps;
  const effCfg = cfg !== null && cfg !== undefined && cfg !== '' && Number.isFinite(Number(cfg)) && Number(cfg) >= 0 ? Number(cfg) : preset.cfg;
  const effSeed = seed !== null && seed !== undefined && seed !== '' && Number.isFinite(Number(seed)) && Number(seed) >= 0
    ? Math.floor(Number(seed))
    : Math.floor(Math.random() * 2147483647);

  const unetFile = preset.files.find((f) => f.role === 'unet')?.fileName || '';
  const clipFile = preset.files.find((f) => f.role === 'clip')?.fileName || '';
  const vaeFile = preset.files.find((f) => f.role === 'vae')?.fileName || '';

  if (preset.workflowKind === 'flux2-klein') {
    const wf = {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: unetFile, weight_dtype: 'default' }
      },
      '2': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: clipFile, type: 'flux2' }
      },
      '3': {
        class_type: 'VAELoader',
        inputs: { vae_name: vaeFile }
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: prompt, clip: ['2', 0] }
      },
      '5': {
        class_type: 'ConditioningZeroOut',
        inputs: { conditioning: ['4', 0] }
      },
      '6': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width: w, height: h, batch_size: 1 }
      },
      '7': {
        class_type: 'KSampler',
        inputs: {
          seed: effSeed,
          steps: effSteps,
          cfg: effCfg,
          sampler_name: preset.sampler,
          scheduler: preset.scheduler,
          denoise: 1.0,
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0]
        }
      },
      '8': {
        class_type: 'VAEDecode',
        inputs: { samples: ['7', 0], vae: ['3', 0] }
      },
      '9': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: filenamePrefix, images: ['8', 0] }
      }
    };
    return shouldAppendUpscale
      ? appendUpscaleNodesToWorkflow(wf, { sourceImageNodeId: '8', saveNodeId: '9', upscaleModelName, targetWidth: tgtW || w, targetHeight: tgtH || h, filenamePrefix })
      : wf;
  }

  if (preset.workflowKind === 'qwen-image') {
    const wf = {
      '1': {
        class_type: 'UnetLoaderGGUF',
        inputs: { unet_name: unetFile }
      },
      '2': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: clipFile, type: 'qwen_image' }
      },
      '3': {
        class_type: 'VAELoader',
        inputs: { vae_name: vaeFile }
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: prompt, clip: ['2', 0] }
      },
      '5': {
        class_type: 'CLIPTextEncode',
        inputs: { text: negativePrompt || '', clip: ['2', 0] }
      },
      '6': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width: w, height: h, batch_size: 1 }
      },
      '7': {
        class_type: 'KSampler',
        inputs: {
          seed: effSeed,
          steps: effSteps,
          cfg: effCfg,
          sampler_name: preset.sampler,
          scheduler: preset.scheduler,
          denoise: 1.0,
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0]
        }
      },
      '8': {
        class_type: 'VAEDecode',
        inputs: { samples: ['7', 0], vae: ['3', 0] }
      },
      '9': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: filenamePrefix, images: ['8', 0] }
      }
    };
    return shouldAppendUpscale
      ? appendUpscaleNodesToWorkflow(wf, { sourceImageNodeId: '8', saveNodeId: '9', upscaleModelName, targetWidth: tgtW || w, targetHeight: tgtH || h, filenamePrefix })
      : wf;
  }

  if (preset.workflowKind === 'wan2.2-ti2v') {
    if (inputImageName) {
      return buildWan22I2vWorkflow({
        preset,
        inputImageName,
        prompt,
        negativePrompt,
        width,
        height,
        length,
        fps,
        steps: effSteps,
        cfg: effCfg,
        seed: effSeed,
        filenamePrefix
      });
    }
    const vidW = Math.max(256, Math.min(1280, Math.round((Number(width) || 832) / 32) * 32 || 832));
    const vidH = Math.max(256, Math.min(1280, Math.round((Number(height) || 480) / 32) * 32 || 480));
    return {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: unetFile, weight_dtype: 'default' }
      },
      '2': {
        class_type: 'ModelSamplingSD3',
        inputs: { model: ['1', 0], shift: 8.0 }
      },
      '3': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: clipFile, type: 'wan' }
      },
      '4': {
        class_type: 'VAELoader',
        inputs: { vae_name: vaeFile }
      },
      '5': {
        class_type: 'CLIPTextEncode',
        inputs: { text: prompt, clip: ['3', 0] }
      },
      '6': {
        class_type: 'CLIPTextEncode',
        inputs: { text: negativePrompt || '', clip: ['3', 0] }
      },
      '7': {
        class_type: 'Wan22ImageToVideoLatent',
        inputs: { vae: ['4', 0], width: vidW, height: vidH, length: 49, batch_size: 1 }
      },
      '8': {
        class_type: 'KSampler',
        inputs: {
          seed: effSeed,
          steps: effSteps,
          cfg: effCfg,
          sampler_name: preset.sampler,
          scheduler: preset.scheduler,
          denoise: 1.0,
          model: ['2', 0],
          positive: ['5', 0],
          negative: ['6', 0],
          latent_image: ['7', 0]
        }
      },
      '9': {
        class_type: 'VAEDecode',
        inputs: { samples: ['8', 0], vae: ['4', 0] }
      },
      '10': {
        class_type: 'CreateVideo',
        inputs: { images: ['9', 0], fps: 24 }
      },
      '11': {
        class_type: 'SaveVideo',
        inputs: { video: ['10', 0], filename_prefix: filenamePrefix, format: 'auto', codec: 'auto' }
      }
    };
  }

  // Default: Z-Image-Turbo (8 steps, cfg 1.0, 1024x1024, AuraFlow shift=3)
  const wf = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: unetFile, weight_dtype: 'default' }
    },
    '2': {
      class_type: 'ModelSamplingAuraFlow',
      inputs: { model: ['1', 0], shift: 3.0 }
    },
    '3': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: clipFile, type: 'lumina2' }
    },
    '4': {
      class_type: 'VAELoader',
      inputs: { vae_name: vaeFile }
    },
    '5': {
      class_type: 'CLIPTextEncode',
      inputs: { text: prompt, clip: ['3', 0] }
    },
    '6': effCfg > 1.05
      ? {
          class_type: 'CLIPTextEncode',
          inputs: { text: negativePrompt || DEFAULT_NEGATIVE_PHOTO_PROMPT, clip: ['3', 0] }
        }
      : {
          class_type: 'ConditioningZeroOut',
          inputs: { conditioning: ['5', 0] }
        },
    '7': {
      class_type: 'EmptySD3LatentImage',
      inputs: { width: w, height: h, batch_size: 1 }
    },
    '8': {
      class_type: 'KSampler',
      inputs: {
        seed: effSeed,
        steps: effSteps,
        cfg: effCfg,
        sampler_name: preset.sampler,
        scheduler: preset.scheduler,
        denoise: 1.0,
        model: ['2', 0],
        positive: ['5', 0],
        negative: ['6', 0],
        latent_image: ['7', 0]
      }
    },
    '9': {
      class_type: 'VAEDecode',
      inputs: { samples: ['8', 0], vae: ['4', 0] }
    },
    '10': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: filenamePrefix, images: ['9', 0] }
    }
  };
  return shouldAppendUpscale
    ? appendUpscaleNodesToWorkflow(wf, { sourceImageNodeId: '9', saveNodeId: '10', upscaleModelName, targetWidth: tgtW || w, targetHeight: tgtH || h, filenamePrefix })
    : wf;
}

export class LocalImageEngineManager {
  constructor({ getConfig, saveConfig } = {}) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this._proc = null;
    this._pid = null;
    this._runningPort = null;
    this._runningGpu = null;
    this._taskState = {
      active: false,
      kind: '',
      presetId: '',
      status: 'idle',
      stage: '',
      percent: 0,
      currentFile: '',
      fileIndex: 0,
      fileCount: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      error: '',
      startedAt: null,
      finishedAt: null,
      logs: []
    };
  }

  _pushLog(line) {
    const clean = String(line || '').trim();
    if (!clean) return;
    const stamped = `[${new Date().toISOString().slice(11, 19)}] ${clean}`;
    this._taskState.logs.push(stamped);
    if (this._taskState.logs.length > 80) {
      this._taskState.logs = this._taskState.logs.slice(-80);
    }
  }

  _updateTask(patch = {}) {
    Object.assign(this._taskState, patch);
  }

  _getPaths(overrideInstallDir = '', overrideModelDir = '') {
    return resolveImageEnginePaths(this.getConfig?.() || {}, { overrideInstallDir, overrideModelDir });
  }

  _isInstalledAt(paths) {
    return Boolean(
      paths.configured &&
      fs.existsSync(path.join(paths.comfyDir, 'main.py')) &&
      fs.existsSync(paths.venvPython)
    );
  }

  listPresetStatuses(paths) {
    return IMAGE_MODEL_PRESETS.map((preset) => {
      const files = preset.files.map((f) => {
        const candidates = paths.configured
          ? [
              path.join(paths.modelDir, f.subdir, f.fileName),
              path.join(paths.comfyDir, 'models', f.subdir, f.fileName)
            ]
          : [];
        let dest = candidates[0] || '';
        let sizeBytes = 0;
        let exists = false;
        for (const cand of candidates) {
          if (!cand || !fs.existsSync(cand)) continue;
          try {
            const st = fs.statSync(cand);
            if (!st.isFile()) continue;
            if (!exists || st.size > sizeBytes) {
              dest = cand;
              exists = true;
              sizeBytes = st.size;
            }
          } catch {}
        }
        const complete = exists && sizeBytes >= Math.floor(f.expectedBytes * 0.9);
        return { ...f, destPath: dest, exists, sizeBytes, complete };
      });
      return {
        id: preset.id,
        name: preset.name,
        badge: preset.badge,
        mediaKind: preset.mediaKind || 'image',
        vramLabel: preset.vramLabel,
        requiredVramMb: preset.requiredVramMb,
        totalSizeGb: preset.totalSizeGb,
        steps: preset.steps,
        description: preset.description,
        installed: files.every((f) => f.complete),
        partial: files.some((f) => f.sizeBytes > 0) && !files.every((f) => f.complete),
        files: files.map(({ subdir, fileName, expectedBytes, sizeBytes, exists, complete }) => ({
          subdir, fileName, expectedBytes, sizeBytes, exists, complete
        }))
      };
    });
  }

  async isComfyHttpAlive(port = DEFAULT_IMAGE_ENGINE_PORT) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async getSummary() {
    const cfg = this.getConfig?.() || {};
    const ie = cfg.imageEngine || {};
    const paths = this._getPaths();
    const port = Number(ie.port) || DEFAULT_IMAGE_ENGINE_PORT;
    const installed = this._isInstalledAt(paths);
    const running = installed ? await this.isComfyHttpAlive(port) : false;
    const presets = this.listPresetStatuses(paths);
    const installedPresets = presets.filter((p) => p.installed).map((p) => p.id);
    return {
      installed,
      running,
      port,
      installDir: paths.installDir || '',
      gpuDevice: ie.gpuDevice || 'auto',
      activePreset: ie.activePreset || 'z-image-turbo-int8',
      installedPresets
    };
  }

  async getStatus() {
    const cfg = this.getConfig?.() || {};
    const ie = cfg.imageEngine || {};
    const paths = this._getPaths();
    const port = Number(ie.port) || DEFAULT_IMAGE_ENGINE_PORT;
    const installed = this._isInstalledAt(paths);
    const [running, gpus] = await Promise.all([
      installed ? this.isComfyHttpAlive(port) : Promise.resolve(false),
      queryNvidiaGpus()
    ]);
    const presets = this.listPresetStatuses(paths);
    const disk = inspectInstallPathDisk(paths.installDir || getDefaultImageEngineDir() || '');
    return {
      ok: true,
      installed,
      running,
      pid: this._pid,
      port,
      bindHost: ie.bindHost || '0.0.0.0',
      gpuDevice: ie.gpuDevice || 'auto',
      activePreset: ie.activePreset || 'z-image-turbo-int8',
      autoEvictOllama: ie.autoEvictOllama !== false,
      installDir: paths.installDir || '',
      defaultInstallDir: getDefaultImageEngineDir(),
      modelDir: paths.modelDir || '',
      outputDir: paths.outputDir || '',
      gpus,
      disk,
      presets,
      installedPresets: presets.filter((p) => p.installed).map((p) => p.id),
      task: { ...this._taskState, logs: [...this._taskState.logs] }
    };
  }

  updateConfig(patch = {}) {
    const cfg = this.getConfig?.();
    if (!cfg) throw new Error('Missing config');
    cfg.imageEngine = cfg.imageEngine && typeof cfg.imageEngine === 'object' ? cfg.imageEngine : {};
    if (typeof patch.installDir === 'string') cfg.imageEngine.installDir = patch.installDir.trim();
    if (typeof patch.modelDir === 'string') cfg.imageEngine.modelDir = patch.modelDir.trim();
    if (patch.port !== undefined) {
      const p = Number(patch.port);
      if (Number.isInteger(p) && p >= 1025 && p <= 65535) cfg.imageEngine.port = p;
    }
    if (typeof patch.bindHost === 'string' && patch.bindHost.trim()) cfg.imageEngine.bindHost = patch.bindHost.trim();
    if (typeof patch.gpuDevice === 'string' && patch.gpuDevice.trim()) cfg.imageEngine.gpuDevice = patch.gpuDevice.trim();
    if (typeof patch.activePreset === 'string' && getImageModelPreset(patch.activePreset)) {
      cfg.imageEngine.activePreset = patch.activePreset.trim().toLowerCase();
    }
    if (typeof patch.autoEvictOllama === 'boolean') cfg.imageEngine.autoEvictOllama = patch.autoEvictOllama;
    this.saveConfig?.(cfg);
    return cfg.imageEngine;
  }

  _runStreamingCmd(cmd, args, { env = process.env, cwd = undefined, onLine = null } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      let outBuf = '';
      let errBuf = '';
      const flushLines = (chunk, isErr) => {
        const text = String(chunk || '');
        if (isErr) errBuf += text;
        else outBuf += text;
        for (const rawLine of text.split(/\r?\n|\r/)) {
          const line = rawLine.trim();
          if (line && onLine) onLine(line, isErr);
        }
      };
      child.stdout?.on('data', (c) => flushLines(c, false));
      child.stderr?.on('data', (c) => flushLines(c, true));
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve({ ok: true, stdout: outBuf, stderr: errBuf });
        else reject(new Error(`${cmd} exited with code ${code}: ${(errBuf || outBuf).slice(-400)}`));
      });
    });
  }

  async _findUvBinary() {
    for (const cand of ['uv', path.join(os.homedir(), '.local', 'bin', 'uv')]) {
      try {
        await execFileAsync(cand, ['--version'], { timeout: 3000 });
        return cand;
      } catch {}
    }
    return '';
  }

  async startInstall({ installDir = '', modelDir = '', port = null, gpuDevice = '' } = {}) {
    if (this._taskState.active) {
      throw new Error(`Đang có tiến trình "${this._taskState.kind}" chạy — vui lòng chờ hoàn tất.`);
    }
    const targetDir = String(installDir || this.getConfig?.()?.imageEngine?.installDir || getDefaultImageEngineDir() || '').trim();
    if (!targetDir) {
      throw new Error('Vui lòng chọn thư mục đích (install_dir) trước khi cài đặt ComfyUI.');
    }
    const disk = inspectInstallPathDisk(targetDir);
    if (disk.blockedByRootSpace) {
      throw new Error(disk.warnings.join(' | ') || 'Ổ hệ điều hành / không đủ dung lượng an toàn (< 25 GB).');
    }

    this.updateConfig({
      installDir: targetDir,
      ...(modelDir ? { modelDir } : {}),
      ...(port ? { port: Number(port) } : {}),
      ...(gpuDevice ? { gpuDevice } : {})
    });

    this._updateTask({
      active: true,
      kind: 'install',
      presetId: '',
      status: 'running',
      stage: 'Chuẩn bị thư mục & bộ nhớ đệm trên ổ đích...',
      percent: 5,
      currentFile: '',
      fileIndex: 0,
      fileCount: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      error: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: []
    });

    this._runInstallJob(this._getPaths()).catch((err) => {
      this._pushLog(`ERROR: ${err?.message || err}`);
      this._updateTask({
        active: false,
        status: 'error',
        stage: `Lỗi cài đặt: ${err?.message || err}`,
        error: String(err?.message || err),
        finishedAt: new Date().toISOString()
      });
    });

    return { ok: true, started: true, status: await this.getStatus() };
  }

  async _runInstallJob(paths) {
    const ensureDirs = [
      paths.installDir,
      paths.modelDir,
      path.join(paths.modelDir, 'diffusion_models'),
      path.join(paths.modelDir, 'text_encoders'),
      path.join(paths.modelDir, 'vae'),
      path.join(paths.modelDir, 'unet'),
      path.join(paths.modelDir, 'loras'),
      path.join(paths.modelDir, 'checkpoints'),
      paths.outputDir,
      paths.hfHome,
      paths.pipCacheDir,
      paths.uvCacheDir,
      paths.torchHome,
      paths.tmpDir
    ];
    for (const d of ensureDirs) fs.mkdirSync(d, { recursive: true });

    const installEnv = {
      ...(process.platform === 'darwin' ? buildMacExecEnv() : process.env),
      HF_HOME: paths.hfHome,
      HUGGINGFACE_HUB_CACHE: path.join(paths.hfHome, 'hub'),
      PIP_CACHE_DIR: paths.pipCacheDir,
      UV_CACHE_DIR: paths.uvCacheDir,
      TORCH_HOME: paths.torchHome,
      TMPDIR: paths.tmpDir,
      TEMP: paths.tmpDir,
      TMP: paths.tmpDir
    };

    // 1. Clone or update ComfyUI
    if (!fs.existsSync(path.join(paths.comfyDir, 'main.py'))) {
      this._updateTask({ stage: 'Đang tải mã nguồn ComfyUI...', percent: 15 });
      this._pushLog(`Cloning ComfyUI into ${paths.comfyDir}`);
      await this._runStreamingCmd('git', ['clone', '--depth', '1', 'https://github.com/comfyanonymous/ComfyUI.git', paths.comfyDir], {
        env: installEnv,
        onLine: (l) => this._pushLog(l)
      });
    } else {
      this._pushLog(`ComfyUI repo already present at ${paths.comfyDir}`);
    }

    // 2. Write extra_model_paths.yaml pointing strictly inside <installDir>
    fs.writeFileSync(paths.extraPathsFile, buildExtraModelPathsYaml(paths), 'utf8');
    this._pushLog(`Wrote ${paths.extraPathsFile}`);

    // 3. Create Python venv inside <installDir>/.venv
    const uvBin = await this._findUvBinary();
    if (!fs.existsSync(paths.venvPython)) {
      this._updateTask({ stage: 'Đang tạo Python .venv trên ổ đích...', percent: 30 });
      if (uvBin) {
        this._pushLog(`Creating venv with ${uvBin}`);
        await this._runStreamingCmd(uvBin, ['venv', paths.venvDir, '--python', '3.12'], {
          env: installEnv,
          onLine: (l) => this._pushLog(l)
        }).catch(async () => {
          await this._runStreamingCmd(uvBin, ['venv', paths.venvDir], {
            env: installEnv,
            onLine: (l) => this._pushLog(l)
          });
        });
      } else {
        this._pushLog('Creating venv with python3 -m venv');
        await this._runStreamingCmd('python3', ['-m', 'venv', paths.venvDir], {
          env: installEnv,
          onLine: (l) => this._pushLog(l)
        });
      }
    }

    // 4. Install CUDA PyTorch (cu124) into <installDir>/.venv
    this._updateTask({ stage: 'Đang cài CUDA PyTorch vào .venv...', percent: 45 });
    const pipInstall = async (pkgs) => {
      if (uvBin) {
        return this._runStreamingCmd(uvBin, ['pip', 'install', '--python', paths.venvPython, ...pkgs], {
          env: installEnv,
          onLine: (l) => { if (/Downloading|Installed|Resolved|Prepared|Using/i.test(l)) this._pushLog(l); }
        });
      }
      return this._runStreamingCmd(paths.venvPython, ['-m', 'pip', 'install', '--no-input', ...pkgs], {
        env: installEnv,
        onLine: (l) => { if (/Downloading|Collecting|Successfully|Requirement/i.test(l)) this._pushLog(l); }
      });
    };

    if (process.platform === 'darwin') {
      this._updateTask({ stage: 'Đang cài PyTorch (Metal/MPS cho Apple Silicon)...', percent: 45 });
      await pipInstall(['torch', 'torchvision', 'torchaudio']);
    } else {
      try {
        await pipInstall(['torch', 'torchvision', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cu128']);
      } catch (err) {
        this._pushLog(`cu128 failed (${err.message.slice(0, 120)}), retrying cu124...`);
        try {
          await pipInstall(['torch', 'torchvision', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cu124']);
        } catch (err2) {
          this._pushLog(`cu124 failed (${err2.message.slice(0, 120)}), retrying default PyTorch wheel...`);
          await pipInstall(['torch', 'torchvision', 'torchaudio']);
        }
      }
    }

    // 5. Install ComfyUI requirements
    this._updateTask({ stage: 'Đang cài thư viện phụ thuộc của ComfyUI...', percent: 80 });
    await pipInstall(['-r', path.join(paths.comfyDir, 'requirements.txt')]);
    if (process.platform === 'darwin') {
      await stripMacQuarantine(paths.comfyDir);
    }

    this._pushLog('ComfyUI installation complete!');
    this._updateTask({
      active: false,
      status: 'done',
      stage: '✅ Đã cài xong ComfyUI & CUDA PyTorch!',
      percent: 100,
      finishedAt: new Date().toISOString()
    });
  }

  async startDownloadPreset(presetId = 'z-image-turbo-int8') {
    if (this._taskState.active) {
      throw new Error(`Đang có tiến trình "${this._taskState.kind}" chạy — vui lòng chờ hoàn tất.`);
    }
    const preset = getImageModelPreset(presetId);
    if (!preset) {
      throw new Error(`Preset model không hợp lệ: ${presetId}`);
    }
    const paths = this._getPaths();
    if (!paths.configured) {
      throw new Error('Chưa cấu hình thư mục đích (install_dir) cho ComfyUI.');
    }
    const disk = inspectInstallPathDisk(paths.installDir);
    if (disk.blockedByRootSpace) {
      throw new Error(disk.warnings.join(' | ') || 'Ổ hệ điều hành / không đủ dung lượng an toàn (< 25 GB).');
    }

    const totalExpectedBytes = preset.files.reduce((acc, f) => acc + (Number(f.expectedBytes) || 0), 0);
    this._updateTask({
      active: true,
      kind: 'download-model',
      presetId: preset.id,
      status: 'running',
      stage: `Chuẩn bị tải ${preset.name}...`,
      percent: 2,
      currentFile: '',
      fileIndex: 0,
      fileCount: preset.files.length,
      downloadedBytes: 0,
      totalBytes: totalExpectedBytes,
      error: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: []
    });

    this._runDownloadPresetJob(preset, paths).catch((err) => {
      this._pushLog(`ERROR: ${err?.message || err}`);
      this._updateTask({
        active: false,
        status: 'error',
        stage: `Lỗi tải model: ${err?.message || err}`,
        error: String(err?.message || err),
        finishedAt: new Date().toISOString()
      });
    });

    return { ok: true, started: true, presetId: preset.id, status: await this.getStatus() };
  }

  async _probeRemoteSize(url) {
    try {
      const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(10000) });
      const len = Number(res.headers.get('content-length') || 0);
      return Number.isFinite(len) && len > 0 ? len : 0;
    } catch {
      return 0;
    }
  }

  async _runDownloadPresetJob(preset, paths) {
    let completedBeforeBytes = 0;
    for (let i = 0; i < preset.files.length; i++) {
      const f = preset.files[i];
      const destDir = path.join(paths.modelDir, f.subdir);
      fs.mkdirSync(destDir, { recursive: true });
      const destPath = path.join(destDir, f.fileName);
      const remoteBytes = (await this._probeRemoteSize(f.url)) || f.expectedBytes;
      const existingBytes = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;

      if (existingBytes > 0 && remoteBytes > 0 && existingBytes >= remoteBytes) {
        this._pushLog(`Skip complete file: ${f.fileName} (${(existingBytes / 1e9).toFixed(2)} GB)`);
        completedBeforeBytes += existingBytes;
        const pct = Math.min(99, Math.round((completedBeforeBytes / Math.max(1, this._taskState.totalBytes)) * 100));
        this._updateTask({ fileIndex: i + 1, currentFile: f.fileName, downloadedBytes: completedBeforeBytes, percent: pct });
        continue;
      }

      this._updateTask({
        fileIndex: i + 1,
        currentFile: f.fileName,
        stage: `Đang tải (${i + 1}/${preset.files.length}): ${f.fileName}...`
      });
      this._pushLog(`Downloading ${f.fileName} -> ${destPath} (resume from ${(existingBytes / 1e6).toFixed(1)} MB)`);

      const pollTimer = setInterval(() => {
        try {
          const curSize = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
          const totalDone = completedBeforeBytes + curSize;
          const pct = Math.min(99, Math.round((totalDone / Math.max(1, this._taskState.totalBytes)) * 100));
          this._updateTask({
            downloadedBytes: totalDone,
            percent: Math.max(this._taskState.percent, pct),
            stage: `Đang tải (${i + 1}/${preset.files.length}) ${f.fileName}: ${(curSize / 1e9).toFixed(2)}/${(remoteBytes / 1e9).toFixed(2)} GB`
          });
        } catch {}
      }, 1500);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();

      try {
        await this._runStreamingCmd(
          'curl',
          ['-fSL', '-C', '-', '--retry', '3', '--retry-delay', '2', '-o', destPath, f.url],
          { onLine: (l) => { if (/curl:|error|HTTP/i.test(l)) this._pushLog(l); } }
        );
      } finally {
        clearInterval(pollTimer);
      }

      const finalSize = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
      completedBeforeBytes += finalSize;
      this._pushLog(`Completed ${f.fileName} (${(finalSize / 1e9).toFixed(2)} GB)`);
    }

    // Set newly downloaded preset as active automatically
    this.updateConfig({ activePreset: preset.id });
    this._updateTask({
      active: false,
      status: 'done',
      stage: `✅ Đã tải xong ${preset.name}!`,
      percent: 100,
      downloadedBytes: completedBeforeBytes,
      finishedAt: new Date().toISOString()
    });
  }

  async startComfyUi({ gpuDevice = '' } = {}) {
    const cfg = this.getConfig?.() || {};
    const ie = cfg.imageEngine || {};
    const paths = this._getPaths();
    if (!this._isInstalledAt(paths)) {
      throw new Error('ComfyUI chưa được cài đặt trên máy này.');
    }
    const port = Number(ie.port) || DEFAULT_IMAGE_ENGINE_PORT;
    const bindHost = String(ie.bindHost || '0.0.0.0').trim() || '0.0.0.0';
    if (await this.isComfyHttpAlive(port)) {
      return { ok: true, alreadyRunning: true, port, gpuDevice: ie.gpuDevice || 'auto' };
    }

    if (gpuDevice) this.updateConfig({ gpuDevice });
    const gpus = await queryNvidiaGpus();
    const chosenGpu = pickTargetGpu(gpus, gpuDevice || ie.gpuDevice || 'auto');

    fs.mkdirSync(paths.outputDir, { recursive: true });
    fs.mkdirSync(paths.hfHome, { recursive: true });
    fs.mkdirSync(paths.torchHome, { recursive: true });
    fs.mkdirSync(paths.tmpDir, { recursive: true });
    if (!fs.existsSync(paths.extraPathsFile)) {
      fs.writeFileSync(paths.extraPathsFile, buildExtraModelPathsYaml(paths), 'utf8');
    }

    const env = {
      ...(process.platform === 'darwin' ? buildMacExecEnv() : process.env),
      HF_HOME: paths.hfHome,
      HUGGINGFACE_HUB_CACHE: path.join(paths.hfHome, 'hub'),
      TORCH_HOME: paths.torchHome,
      TMPDIR: paths.tmpDir,
      TEMP: paths.tmpDir,
      TMP: paths.tmpDir,
      PYTHONUNBUFFERED: '1'
    };
    if (chosenGpu) {
      env.CUDA_VISIBLE_DEVICES = String(chosenGpu.index);
    }

    const args = [
      path.join(paths.comfyDir, 'main.py'),
      '--listen', bindHost,
      '--port', String(port),
      '--base-directory', paths.installDir,
      '--output-directory', paths.outputDir,
      '--extra-model-paths-config', paths.extraPathsFile,
      '--disable-auto-launch'
    ];
    if (process.platform === 'darwin') {
      const metalCap = await detectMacMetalCapability().catch(() => ({ hasMetal: false, useCpuFallback: true }));
      if (metalCap.useCpuFallback) {
        args.push('--cpu');
        this._pushLog(`macOS Metal unavailable (${metalCap.reason || 'vm'}) -> falling back to --cpu`);
      } else {
        env.PYTORCH_ENABLE_MPS_FALLBACK = '1';
        this._pushLog('macOS Apple Silicon Metal/MPS enabled (PYTORCH_ENABLE_MPS_FALLBACK=1)');
      }
    }
    const logPath = path.join(paths.installDir, 'comfyui.log');
    const logFd = fs.openSync(logPath, 'a');
    const proc = spawn(paths.venvPython, args, {
      cwd: paths.comfyDir,
      env,
      detached: true,
      stdio: ['ignore', logFd, logFd]
    });
    fs.closeSync(logFd);
    proc.unref();
    this._proc = proc;
    this._pid = proc.pid || null;
    this._runningPort = port;
    this._runningGpu = chosenGpu?.index ?? null;
    this._pushLog(`Started ComfyUI (PID ${this._pid}, port ${port}, GPU ${chosenGpu ? `${chosenGpu.index}:${chosenGpu.name}` : 'auto'})`);

    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (await this.isComfyHttpAlive(port)) {
        return { ok: true, started: true, pid: this._pid, port, gpuUsed: chosenGpu || null };
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`ComfyUI đã khởi chạy (PID ${this._pid}) nhưng chưa phản hồi /system_stats sau 60s. Xem log: ${logPath}`);
  }

  async stopComfyUi() {
    const port = Number(this.getConfig?.()?.imageEngine?.port) || DEFAULT_IMAGE_ENGINE_PORT;
    if (this._pid) {
      try { process.kill(-this._pid, 'SIGTERM'); } catch {
        try { process.kill(this._pid, 'SIGTERM'); } catch {}
      }
      this._pid = null;
      this._proc = null;
    }
    if (process.platform !== 'win32') {
      try {
        await execFileAsync('pkill', ['-f', `ComfyUI/main.py.*--port ${port}`], { timeout: 3000 });
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 800));
    return { ok: true, running: await this.isComfyHttpAlive(port) };
  }

  async restartComfyUi({ gpuDevice = '' } = {}) {
    await this.stopComfyUi();
    return this.startComfyUi({ gpuDevice });
  }

  async _uploadInputImageToComfy({ port, buffer, filename = 'input.png', mimeType = 'image/png', fetchFn = fetch }) {
    const form = new FormData();
    form.append('image', new Blob([buffer], { type: mimeType || 'image/png' }), filename);
    form.append('overwrite', 'true');
    const res = await fetchFn(`http://127.0.0.1:${port}/upload/image`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.name) {
      throw new Error(`Không upload được ảnh lên ComfyUI (${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
    }
    return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
  }

  async _submitAndWaitComfy({ port, workflow, timeoutMs = 240000, fetchFn = fetch }) {
    const promptRes = await fetchFn(`http://127.0.0.1:${port}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
      signal: AbortSignal.timeout(15000)
    });
    const promptData = await promptRes.json().catch(() => ({}));
    if (!promptRes.ok || !promptData?.prompt_id) {
      throw new Error(`ComfyUI từ chối workflow (${promptRes.status}): ${JSON.stringify(promptData).slice(0, 300)}`);
    }
    const promptId = promptData.prompt_id;

    let imageMeta = null;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      const histRes = await fetchFn(`http://127.0.0.1:${port}/history/${encodeURIComponent(promptId)}`, {
        signal: AbortSignal.timeout(8000)
      });
      if (!histRes.ok) continue;
      const hist = await histRes.json().catch(() => ({}));
      const entry = hist?.[promptId];
      if (!entry) continue;
      if (entry.status?.status_str === 'error') {
        throw new Error(`ComfyUI render lỗi: ${JSON.stringify(entry.status?.messages || entry.status).slice(0, 400)}`);
      }
      const outputs = entry.outputs || {};
      for (const nodeOut of Object.values(outputs)) {
        for (const key of ['images', 'videos', 'gifs']) {
          if (Array.isArray(nodeOut?.[key]) && nodeOut[key].length > 0) {
            imageMeta = nodeOut[key][0];
            break;
          }
        }
        if (imageMeta) break;
      }
      if (imageMeta) break;
    }
    if (!imageMeta?.filename) {
      throw new Error(`ComfyUI không trả về ảnh/video sau ${Math.round(timeoutMs / 1000)}s (prompt_id=${promptId}).`);
    }

    const qs = new URLSearchParams({
      filename: imageMeta.filename,
      subfolder: imageMeta.subfolder || '',
      type: imageMeta.type || 'output'
    });
    const viewRes = await fetchFn(`http://127.0.0.1:${port}/view?${qs.toString()}`, {
      signal: AbortSignal.timeout(45000)
    });
    if (!viewRes.ok) {
      throw new Error(`Không lấy được file từ ComfyUI /view (HTTP ${viewRes.status}).`);
    }
    return {
      buf: Buffer.from(await viewRes.arrayBuffer()),
      imageMeta,
      promptId
    };
  }

  async generateImage({
    prompt = '',
    negativePrompt = '',
    presetId = '',
    width = 0,
    height = 0,
    targetResolution = '',
    aspectRatio = '',
    steps = null,
    cfg = null,
    seed = null,
    dataDir = '',
    translateFn = null,
    fetchFn = fetch,
    queryGpusFn = queryNvidiaGpus,
    evictOllamaFn = evictOllamaVram
  } = {}) {
    const t0 = Date.now();
    const config = this.getConfig?.() || {};
    const ie = config.imageEngine || {};
    const paths = this._getPaths();
    if (!this._isInstalledAt(paths)) {
      throw new Error('ComfyUI chưa được cài đặt trên máy này.');
    }
    const presets = this.listPresetStatuses(paths);
    const chosenId = String(presetId || ie.activePreset || '').trim().toLowerCase();
    const chosenPresetStatus = presets.find((p) => p.id === chosenId && p.installed)
      || presets.find((p) => p.installed)
      || null;
    if (!chosenPresetStatus) {
      throw new Error('Chưa có model tạo ảnh nào được tải trong ComfyUI.');
    }
    const preset = getImageModelPreset(chosenPresetStatus.id);
    const isVideoPreset = preset.workflowKind === 'wan2.2-ti2v';
    const port = Number(ie.port) || DEFAULT_IMAGE_ENGINE_PORT;

    const plan = parseMediaResolutionAndAspect(prompt, {
      width,
      height,
      targetResolution,
      aspectRatio,
      mediaKind: isVideoPreset ? 'video' : 'image'
    });
    const upscaleModelName = (!isVideoPreset && plan.needsGpuUpscale)
      ? findInstalledUpscaleModel(paths)
      : '';

    const translatedPrompt = await translatePromptForImageGen(prompt, { translateFn });

    const vramInfo = await ensureVramForImageGen({
      requiredVramMb: preset.requiredVramMb,
      gpuDevice: ie.gpuDevice || 'auto',
      ollamaUrl: config.ollamaUrl || 'http://127.0.0.1:11434',
      autoEvictOllama: ie.autoEvictOllama !== false,
      queryGpusFn,
      evictOllamaFn
    });

    if (!(await this.isComfyHttpAlive(port))) {
      await this.startComfyUi({ gpuDevice: vramInfo.gpuIndex !== null ? String(vramInfo.gpuIndex) : (ie.gpuDevice || 'auto') });
    }

    const workflow = buildComfyWorkflow({
      presetId: preset.id,
      prompt: translatedPrompt,
      negativePrompt,
      width: plan.baseWidth,
      height: plan.baseHeight,
      steps,
      cfg,
      seed,
      filenamePrefix: `tunlink-${preset.id}`,
      upscaleModelName,
      targetWidth: plan.gpuTargetWidth,
      targetHeight: plan.gpuTargetHeight
    });

    const { buf: rawBuf, imageMeta, promptId } = await this._submitAndWaitComfy({
      port,
      workflow,
      timeoutMs: isVideoPreset ? 360000 : 240000,
      fetchFn
    });

    let finalBuf = rawBuf;
    let upscalePipeline = upscaleModelName ? `comfy:${upscaleModelName}` : 'base';
    const ext = path.extname(imageMeta.filename).toLowerCase();
    let mimeType = ext === '.mp4' ? 'video/mp4' : (ext === '.webm' ? 'video/webm' : (ext === '.webp' ? 'image/webp' : 'image/png'));

    if (!isVideoPreset && plan.needsCpu8kStage) {
      const cpuRes = await upscaleImageCpuSafe({
        inputBuffer: rawBuf,
        targetWidth: plan.targetWidth,
        targetHeight: plan.targetHeight,
        dataDir,
        comfyPythonPath: paths.venvPython
      });
      finalBuf = cpuRes.buffer;
      mimeType = 'image/png';
      upscalePipeline = `${upscalePipeline}+cpu:${cpuRes.backend}`;
    } else if (isVideoPreset && (ext === '.mp4' || ext === '.webm')) {
      const vidRes = await transcodeVideoBrowserSafe({ inputBuffer: rawBuf, dataDir });
      if (vidRes.transcoded) {
        finalBuf = vidRes.buffer;
        mimeType = 'video/mp4';
        upscalePipeline = `wan2.2+ffmpeg:${vidRes.threads}t`;
      }
    }

    const actualDims = !isVideoPreset ? readImageDimensionsFromBuffer(finalBuf) : { width: plan.baseWidth, height: plan.baseHeight };
    const finalW = actualDims.width || plan.targetWidth;
    const finalH = actualDims.height || plan.targetHeight;
    const outputPath = path.join(paths.outputDir, imageMeta.subfolder || '', imageMeta.filename);

    return {
      ok: true,
      mode: 'local-comfyui',
      providerName: 'Local ComfyUI',
      model: preset.id,
      modelName: preset.name,
      fileName: imageMeta.filename,
      outputPath,
      mimeType,
      base64: finalBuf.toString('base64'),
      bytes: finalBuf.length,
      width: finalW,
      height: finalH,
      resolutionBadge: isVideoPreset ? 'VIDEO' : classifyResolutionBadge(finalW, finalH),
      aspectRatio: plan.aspectRatio,
      upscalePipeline,
      durationMs: Date.now() - t0,
      promptId,
      translatedPrompt,
      gpuUsed: vramInfo.gpuIndex !== null ? `GPU ${vramInfo.gpuIndex}: ${vramInfo.gpuName}` : (ie.gpuDevice || 'auto'),
      vramInfo
    };
  }

  async upscaleImage({
    imageBuffer,
    mimeType = 'image/png',
    targetResolution = '4K',
    targetWidth = 0,
    targetHeight = 0,
    prompt = '',
    negativePrompt = '',
    enableDetailRefine = true,
    dataDir = '',
    fetchFn = fetch,
    queryGpusFn = queryNvidiaGpus,
    evictOllamaFn = evictOllamaVram
  } = {}) {
    if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
      throw new Error('Thiếu dữ liệu ảnh gốc để upscale.');
    }
    const t0 = Date.now();
    const config = this.getConfig?.() || {};
    const ie = config.imageEngine || {};
    const paths = this._getPaths();
    if (!this._isInstalledAt(paths)) {
      throw new Error('ComfyUI chưa được cài đặt trên máy này.');
    }
    const port = Number(ie.port) || DEFAULT_IMAGE_ENGINE_PORT;
    const srcDims = readImageDimensionsFromBuffer(imageBuffer);
    const srcW = srcDims.width || 1024;
    const srcH = srcDims.height || 1024;
    const dimsPlan = (Number(targetWidth) > 0 && Number(targetHeight) > 0)
      ? {
          resolutionTier: classifyResolutionBadge(targetWidth, targetHeight),
          targetWidth: Number(targetWidth),
          targetHeight: Number(targetHeight),
          gpuTargetWidth: Math.min(4096, Number(targetWidth)),
          gpuTargetHeight: Math.min(4096, Number(targetHeight)),
          needsCpu8kStage: Math.max(Number(targetWidth), Number(targetHeight)) >= 7000
        }
      : computeTargetDimsFromSource(srcW, srcH, targetResolution);

    const gpus = await queryGpusFn().catch(() => []);
    const gpuPlan = planDualGpuMediaExecution({ gpus, taskKind: 'upscale' });
    const upscaleModelName = findInstalledUpscaleModel(paths);

    const vramInfo = await ensureVramForImageGen({
      requiredVramMb: 4000,
      gpuDevice: String(gpuPlan.gpuIndex ?? ie.gpuDevice ?? 'auto'),
      ollamaUrl: config.ollamaUrl || 'http://127.0.0.1:11434',
      autoEvictOllama: ie.autoEvictOllama !== false,
      queryGpusFn,
      evictOllamaFn
    });

    if (!(await this.isComfyHttpAlive(port))) {
      await this.startComfyUi({ gpuDevice: vramInfo.gpuIndex !== null ? String(vramInfo.gpuIndex) : (ie.gpuDevice || 'auto') });
    }

    const inputExt = mimeType.includes('webp') ? '.webp' : (mimeType.includes('jpeg') || mimeType.includes('jpg') ? '.jpg' : '.png');
    const uploadedName = await this._uploadInputImageToComfy({
      port,
      buffer: imageBuffer,
      filename: `tunlink-src-${Date.now()}${inputExt}`,
      mimeType,
      fetchFn
    });
    const zPreset = getImageModelPreset('z-image-turbo-int8');
    const zInstalled = this.listPresetStatuses(paths).some((p) => p.id === 'z-image-turbo-int8' && p.installed);
    const detailRefine = (enableDetailRefine !== false && zInstalled && zPreset)
      ? {
          unetFile: zPreset.files.find((f) => f.role === 'unet')?.fileName || '',
          clipFile: zPreset.files.find((f) => f.role === 'clip')?.fileName || '',
          vaeFile: zPreset.files.find((f) => f.role === 'vae')?.fileName || '',
          clipType: zPreset.clipType || 'lumina2',
          prompt: enhancePromptForPhotorealism(String(prompt || 'high resolution detailed photograph')),
          negativePrompt: negativePrompt || DEFAULT_NEGATIVE_PHOTO_PROMPT,
          ...DEFAULT_DETAIL_REFINE_CONFIG
        }
      : null;

    const workflow = buildStandaloneUpscaleWorkflow({
      inputImageName: uploadedName,
      upscaleModelName,
      targetWidth: dimsPlan.gpuTargetWidth,
      targetHeight: dimsPlan.gpuTargetHeight,
      filenamePrefix: `tunlink-upscale-${dimsPlan.resolutionTier.toLowerCase()}`,
      detailRefine
    });
    const { buf: gpuBuf, imageMeta, promptId } = await this._submitAndWaitComfy({
      port,
      workflow,
      timeoutMs: 240000,
      fetchFn
    });

    let finalBuf = gpuBuf;
    let upscalePipeline = upscaleModelName ? `comfy:${upscaleModelName}` : 'comfy:lanczos';
    if (detailRefine) upscalePipeline = `${upscalePipeline}+img2img-refine(${detailRefine.denoise})`;
    if (dimsPlan.needsCpu8kStage) {
      const cpuRes = await upscaleImageCpuSafe({
        inputBuffer: gpuBuf,
        targetWidth: dimsPlan.targetWidth,
        targetHeight: dimsPlan.targetHeight,
        dataDir,
        comfyPythonPath: paths.venvPython
      });
      finalBuf = cpuRes.buffer;
      upscalePipeline = `${upscalePipeline}+cpu:${cpuRes.backend}`;
    }

    const finalDims = readImageDimensionsFromBuffer(finalBuf);
    const finalW = finalDims.width || dimsPlan.targetWidth;
    const finalH = finalDims.height || dimsPlan.targetHeight;

    return {
      ok: true,
      mode: 'local-comfyui-upscale',
      providerName: 'Local ComfyUI Upscale',
      model: upscaleModelName || 'lanczos',
      detailRefined: Boolean(detailRefine),
      fileName: imageMeta.filename,
      mimeType: 'image/png',
      base64: finalBuf.toString('base64'),
      bytes: finalBuf.length,
      width: finalW,
      height: finalH,
      sourceWidth: srcW,
      sourceHeight: srcH,
      resolutionBadge: classifyResolutionBadge(finalW, finalH),
      targetResolution: dimsPlan.resolutionTier,
      upscalePipeline,
      durationMs: Date.now() - t0,
      promptId,
      gpuUsed: vramInfo.gpuIndex !== null ? `GPU ${vramInfo.gpuIndex}: ${vramInfo.gpuName}` : gpuPlan.role
    };
  }

  async animateImage({
    imageBuffer,
    mimeType = 'image/png',
    prompt = '',
    negativePrompt = '',
    aspectRatio = '',
    width = 0,
    height = 0,
    length = 49,
    fps = 24,
    dataDir = '',
    translateFn = null,
    fetchFn = fetch,
    queryGpusFn = queryNvidiaGpus,
    evictOllamaFn = evictOllamaVram
  } = {}) {
    if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
      throw new Error('Thiếu dữ liệu ảnh nguồn để tạo video I2V.');
    }
    const t0 = Date.now();
    const config = this.getConfig?.() || {};
    const ie = config.imageEngine || {};
    const paths = this._getPaths();
    if (!this._isInstalledAt(paths)) {
      throw new Error('ComfyUI chưa được cài đặt trên máy này.');
    }
    const presets = this.listPresetStatuses(paths);
    const wanStatus = presets.find((p) => p.id === 'wan2.2-ti2v-5b' && p.installed);
    if (!wanStatus) {
      throw new Error('Model Wan 2.2 TI2V-5B chưa được tải trên máy này.');
    }
    const preset = getImageModelPreset('wan2.2-ti2v-5b');
    const port = Number(ie.port) || DEFAULT_IMAGE_ENGINE_PORT;
    const srcDims = readImageDimensionsFromBuffer(imageBuffer);
    const inferredRatio = aspectRatio || (srcDims.width && srcDims.height
      ? (srcDims.width / srcDims.height > 1.2 ? '16:9' : (srcDims.height / srcDims.width > 1.2 ? '9:16' : '1:1'))
      : '16:9');
    const vidPlan = parseMediaResolutionAndAspect(prompt, {
      width,
      height,
      aspectRatio: inferredRatio,
      mediaKind: 'video'
    });

    const motionPrompt = String(prompt || '').trim() || 'Subtle cinematic camera movement, smooth natural motion, crisp lighting, atmospheric depth';
    const translatedPrompt = await translatePromptForImageGen(motionPrompt, { translateFn });

    const vramInfo = await ensureVramForImageGen({
      requiredVramMb: preset.requiredVramMb,
      gpuDevice: ie.gpuDevice || '0',
      ollamaUrl: config.ollamaUrl || 'http://127.0.0.1:11434',
      autoEvictOllama: ie.autoEvictOllama !== false,
      queryGpusFn,
      evictOllamaFn
    });

    if (!(await this.isComfyHttpAlive(port))) {
      await this.startComfyUi({ gpuDevice: vramInfo.gpuIndex !== null ? String(vramInfo.gpuIndex) : (ie.gpuDevice || '0') });
    }

    const inputExt = mimeType.includes('webp') ? '.webp' : (mimeType.includes('jpeg') || mimeType.includes('jpg') ? '.jpg' : '.png');
    const uploadedName = await this._uploadInputImageToComfy({
      port,
      buffer: imageBuffer,
      filename: `tunlink-i2v-src-${Date.now()}${inputExt}`,
      mimeType,
      fetchFn
    });
    const workflow = buildWan22I2vWorkflow({
      preset,
      inputImageName: uploadedName,
      prompt: translatedPrompt,
      negativePrompt,
      width: vidPlan.baseWidth,
      height: vidPlan.baseHeight,
      length,
      fps,
      filenamePrefix: 'tunlink-i2v-wan22'
    });
    const { buf: rawBuf, imageMeta, promptId } = await this._submitAndWaitComfy({
      port,
      workflow,
      timeoutMs: 360000,
      fetchFn
    });

    const vidRes = await transcodeVideoBrowserSafe({ inputBuffer: rawBuf, dataDir });
    const finalBuf = vidRes.transcoded ? vidRes.buffer : rawBuf;

    return {
      ok: true,
      mode: 'local-comfyui-i2v',
      providerName: 'Local ComfyUI Wan 2.2 I2V',
      model: preset.id,
      modelName: preset.name,
      fileName: imageMeta.filename,
      mimeType: vidRes.transcoded ? 'video/mp4' : (path.extname(imageMeta.filename).toLowerCase() === '.webm' ? 'video/webm' : 'video/mp4'),
      base64: finalBuf.toString('base64'),
      bytes: finalBuf.length,
      width: vidPlan.baseWidth,
      height: vidPlan.baseHeight,
      fps: Number(fps) || 24,
      length: Number(length) || 49,
      transcoded: Boolean(vidRes.transcoded),
      durationMs: Date.now() - t0,
      promptId,
      translatedPrompt,
      gpuUsed: vramInfo.gpuIndex !== null ? `GPU ${vramInfo.gpuIndex}: ${vramInfo.gpuName}` : 'GPU 0'
    };
  }
}
