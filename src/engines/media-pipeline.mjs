/**
 * Multimedia Resolution / Upscale / I2V / Dual-GPU Pipeline (Layer 2 `engines` domain).
 * Pure ESM, ≤ 400 LOC, zero cross-domain imports, zero npm dependencies.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_UPSCALE_MODELS = Object.freeze(['4x-UltraSharp.pth', 'RealESRGAN_x4plus.pth']);

export const DEFAULT_DETAIL_REFINE_CONFIG = Object.freeze({
  denoise: 0.28,
  steps: 5,
  cfg: 1.15,
  maxRefineLongEdge: 2048,
  sampler: 'res_multistep',
  scheduler: 'simple'
});

const BASE_IMAGE_DIMS = Object.freeze({
  '1:1': { width: 1024, height: 1024 },
  '16:9': { width: 1344, height: 768 },
  '9:16': { width: 768, height: 1344 },
  '4:3': { width: 1152, height: 896 }
});

const TARGET_IMAGE_DIMS = Object.freeze({
  '1K': BASE_IMAGE_DIMS,
  '2K': Object.freeze({
    '1:1': { width: 2048, height: 2048 },
    '16:9': { width: 2560, height: 1440 },
    '9:16': { width: 1440, height: 2560 },
    '4:3': { width: 2048, height: 1536 }
  }),
  '4K': Object.freeze({
    '1:1': { width: 4096, height: 4096 },
    '16:9': { width: 3840, height: 2160 },
    '9:16': { width: 2160, height: 3840 },
    '4:3': { width: 3840, height: 2880 }
  }),
  '8K': Object.freeze({
    '1:1': { width: 8192, height: 8192 },
    '16:9': { width: 7680, height: 4320 },
    '9:16': { width: 4320, height: 7680 },
    '4:3': { width: 7680, height: 5760 }
  })
});

const BASE_VIDEO_DIMS = Object.freeze({
  '1:1': { width: 640, height: 640 },
  '16:9': { width: 832, height: 480 },
  '9:16': { width: 480, height: 832 },
  '4:3': { width: 768, height: 576 }
});

export function classifyResolutionBadge(width = 0, height = 0) {
  const maxDim = Math.max(Number(width) || 0, Number(height) || 0);
  if (maxDim >= 7000) return '8K';
  if (maxDim >= 3400) return '4K';
  if (maxDim >= 1900) return '2K';
  return '1K';
}

export function normalizeResolutionTier(raw = '') {
  const s = String(raw || '').trim().toUpperCase();
  if (s === '8K' || s === '4320P') return '8K';
  if (s === '4K' || s === 'UHD' || s === '2160P') return '4K';
  if (s === '2K' || s === 'QHD' || s === '1440P') return '2K';
  if (s === '1K' || s === 'HD' || s === '1080P') return '1K';
  return '';
}

export function parseMediaResolutionAndAspect(
  prompt = '',
  { width = 0, height = 0, targetResolution = '', aspectRatio = '', mediaKind = 'image' } = {}
) {
  const s = String(prompt || '');
  let tier = normalizeResolutionTier(targetResolution);
  if (!tier) {
    if (/\b8k\b|7680\s*[x×]\s*4320|8192\s*[x×]\s*8192/i.test(s)) tier = '8K';
    else if (/\b4k\b|\buhd\b|3840\s*[x×]\s*2160|4096\s*[x×]\s*4096/i.test(s)) tier = '4K';
    else if (/\b2k\b|\bqhd\b|2560\s*[x×]\s*1440|2048\s*[x×]\s*2048/i.test(s)) tier = '2K';
    else tier = '1K';
  }

  let ratio = String(aspectRatio || '').trim();
  if (!['1:1', '16:9', '9:16', '4:3'].includes(ratio)) {
    if (/\b16\s*:\s*9\b|widescreen|tỷ\s*lệ\s*ngang|khung\s*ngang|landscape/i.test(s)) ratio = '16:9';
    else if (/\b9\s*:\s*16\b|khung\s*dọc|tỷ\s*lệ\s*dọc|portrait|\btiktok\b|\breels\b|\bshorts\b/i.test(s)) ratio = '9:16';
    else if (/\b4\s*:\s*3\b/i.test(s)) ratio = '4:3';
    else ratio = '1:1';
  }

  const reqW = Number(width) || 0;
  const reqH = Number(height) || 0;
  const hasCustomExplicitDims = reqW > 0 && reqH > 0 && !(reqW === 1024 && reqH === 1024);

  if (String(mediaKind || 'image').toLowerCase() === 'video') {
    const vBase = BASE_VIDEO_DIMS[ratio] || BASE_VIDEO_DIMS['16:9'];
    const baseW = hasCustomExplicitDims ? Math.max(256, Math.min(1280, Math.round(reqW / 32) * 32)) : vBase.width;
    const baseH = hasCustomExplicitDims ? Math.max(256, Math.min(1280, Math.round(reqH / 32) * 32)) : vBase.height;
    return {
      resolutionTier: tier,
      aspectRatio: ratio,
      baseWidth: baseW,
      baseHeight: baseH,
      gpuTargetWidth: baseW,
      gpuTargetHeight: baseH,
      targetWidth: baseW,
      targetHeight: baseH,
      needsUpscale: false,
      needsGpuUpscale: false,
      needsCpu8kStage: false
    };
  }

  const base = BASE_IMAGE_DIMS[ratio] || BASE_IMAGE_DIMS['1:1'];
  const baseW = (hasCustomExplicitDims && reqW <= 1536 && reqH <= 1536) ? Math.max(256, Math.round(reqW / 16) * 16) : base.width;
  const baseH = (hasCustomExplicitDims && reqW <= 1536 && reqH <= 1536) ? Math.max(256, Math.round(reqH / 16) * 16) : base.height;
  const finalTarget = (TARGET_IMAGE_DIMS[tier] || TARGET_IMAGE_DIMS['1K'])[ratio] || base;
  const gpuTarget = tier === '8K'
    ? (TARGET_IMAGE_DIMS['4K'][ratio] || TARGET_IMAGE_DIMS['4K']['1:1'])
    : finalTarget;

  return {
    resolutionTier: tier,
    aspectRatio: ratio,
    baseWidth: baseW,
    baseHeight: baseH,
    gpuTargetWidth: gpuTarget.width,
    gpuTargetHeight: gpuTarget.height,
    targetWidth: finalTarget.width,
    targetHeight: finalTarget.height,
    needsUpscale: tier !== '1K',
    needsGpuUpscale: tier !== '1K',
    needsCpu8kStage: tier === '8K'
  };
}

export function readImageDimensionsFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return { width: 0, height: 0 };
  // PNG
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset += 1; continue; }
      const marker = buf[offset + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
      }
      if (marker === 0xd8 || marker === 0xd9) { offset += 2; continue; }
      const len = buf.readUInt16BE(offset + 2);
      if (len < 2) break;
      offset += 2 + len;
    }
  }
  // WebP
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      return {
        width: 1 + buf.readUIntLE(24, 3),
        height: 1 + buf.readUIntLE(27, 3)
      };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return {
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff
      };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      return {
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
      };
    }
  }
  return { width: 0, height: 0 };
}

function roundEven(n, fallback = 1024) {
  const v = Math.max(64, Math.round(Number(n) || fallback));
  return v % 2 === 0 ? v : v + 1;
}

export function computeTargetDimsFromSource(srcW = 1024, srcH = 1024, targetResolution = '4K') {
  const w = Math.max(1, Number(srcW) || 1024);
  const h = Math.max(1, Number(srcH) || 1024);
  const tier = normalizeResolutionTier(targetResolution) || '4K';
  const ratio = w / h;
  const isSquare = Math.abs(ratio - 1) < 0.08;
  const longEdge = tier === '8K' ? (isSquare ? 8192 : 7680) : (tier === '4K' ? (isSquare ? 4096 : 3840) : 2048);
  const targetWidth = w >= h ? longEdge : roundEven(longEdge * ratio);
  const targetHeight = h >= w ? longEdge : roundEven(longEdge / ratio);
  const gpuLong = tier === '8K' ? (isSquare ? 4096 : 3840) : longEdge;
  const gpuTargetWidth = w >= h ? gpuLong : roundEven(gpuLong * ratio);
  const gpuTargetHeight = h >= w ? gpuLong : roundEven(gpuLong / ratio);
  return {
    resolutionTier: tier,
    targetWidth,
    targetHeight,
    gpuTargetWidth,
    gpuTargetHeight,
    needsCpu8kStage: tier === '8K'
  };
}

export function findInstalledUpscaleModel(paths = {}, { fsMod = fs } = {}) {
  const dirs = [];
  if (paths.comfyDir) dirs.push(path.join(paths.comfyDir, 'models', 'upscale_models'));
  if (paths.modelDir) dirs.push(path.join(paths.modelDir, 'upscale_models'));
  const found = [];
  for (const dir of dirs) {
    try {
      if (!dir || !fsMod.existsSync(dir)) continue;
      for (const name of fsMod.readdirSync(dir)) {
        if (/\.(pth|safetensors|pt)$/i.test(name)) found.push(name);
      }
    } catch {}
  }
  for (const preferred of DEFAULT_UPSCALE_MODELS) {
    const match = found.find((f) => f.toLowerCase() === preferred.toLowerCase());
    if (match) return match;
  }
  return found[0] || '';
}

function nextNodeIdFactory(workflow) {
  let maxId = 0;
  for (const k of Object.keys(workflow || {})) {
    const n = Number(k);
    if (Number.isFinite(n) && n > maxId) maxId = n;
  }
  return () => String(++maxId);
}

export function appendUpscaleNodesToWorkflow(
  workflow,
  {
    sourceImageNodeId,
    upscaleModelName = '',
    targetWidth = 2048,
    targetHeight = 2048,
    filenamePrefix = 'tunlink-upscaled',
    saveNodeId = '',
    detailRefine = null
  } = {}
) {
  const nextId = nextNodeIdFactory(workflow);
  if (saveNodeId && workflow[saveNodeId]) delete workflow[saveNodeId];
  const outW = roundEven(targetWidth, 2048);
  const outH = roundEven(targetHeight, 2048);

  let imgRef = [String(sourceImageNodeId), 0];
  if (upscaleModelName) {
    const loaderId = nextId();
    const upscaleId = nextId();
    workflow[loaderId] = {
      class_type: 'UpscaleModelLoader',
      inputs: { model_name: upscaleModelName }
    };
    workflow[upscaleId] = {
      class_type: 'ImageUpscaleWithModel',
      inputs: { upscale_model: [loaderId, 0], image: imgRef }
    };
    imgRef = [upscaleId, 0];
  }

  const canRefine = Boolean(
    detailRefine && detailRefine.unetFile && detailRefine.clipFile && detailRefine.vaeFile
  );
  if (canRefine) {
    // Cap Img2Img refine pass at <= 2048px long edge (multiples of 16) for 12GB VRAM safety on RTX 3080
    const maxEdge = Math.min(2048, Math.max(1024, Number(detailRefine.maxRefineLongEdge) || DEFAULT_DETAIL_REFINE_CONFIG.maxRefineLongEdge));
    const scaleFactor = Math.min(1, maxEdge / Math.max(outW, outH));
    const refW = Math.max(256, Math.round((outW * scaleFactor) / 16) * 16);
    const refH = Math.max(256, Math.round((outH * scaleFactor) / 16) * 16);

    const refScaleId = nextId();
    workflow[refScaleId] = {
      class_type: 'ImageScale',
      inputs: { image: imgRef, upscale_method: 'lanczos', width: refW, height: refH, crop: 'disabled' }
    };
    const unetId = nextId();
    const auraId = nextId();
    const clipId = nextId();
    const vaeId = nextId();
    const posId = nextId();
    const negId = nextId();
    const vaeEncId = nextId();
    const kId = nextId();
    const vaeDecId = nextId();

    const effDenoise = Math.max(0.15, Math.min(0.45, Number(detailRefine.denoise) || DEFAULT_DETAIL_REFINE_CONFIG.denoise));
    const effSteps = Math.max(3, Math.min(12, Math.round(Number(detailRefine.steps) || DEFAULT_DETAIL_REFINE_CONFIG.steps)));
    const effCfg = Math.max(1.0, Math.min(2.0, Number(detailRefine.cfg) || DEFAULT_DETAIL_REFINE_CONFIG.cfg));
    const effSeed = detailRefine.seed !== undefined && detailRefine.seed !== null && Number.isFinite(Number(detailRefine.seed))
      ? Math.floor(Number(detailRefine.seed))
      : Math.floor(Math.random() * 2147483647);

    workflow[unetId] = { class_type: 'UNETLoader', inputs: { unet_name: detailRefine.unetFile, weight_dtype: 'default' } };
    workflow[auraId] = { class_type: 'ModelSamplingAuraFlow', inputs: { model: [unetId, 0], shift: 3.0 } };
    workflow[clipId] = { class_type: 'CLIPLoader', inputs: { clip_name: detailRefine.clipFile, type: detailRefine.clipType || 'lumina2' } };
    workflow[vaeId] = { class_type: 'VAELoader', inputs: { vae_name: detailRefine.vaeFile } };
    workflow[posId] = { class_type: 'CLIPTextEncode', inputs: { text: String(detailRefine.prompt || 'photorealistic candid photography, sharp natural facial features, realistic skin texture, natural lighting'), clip: [clipId, 0] } };
    workflow[negId] = { class_type: 'CLIPTextEncode', inputs: { text: String(detailRefine.negativePrompt || 'blurry, distorted face, asymmetrical eyes, plastic skin, oversaturated, color burn, lowres, watermark'), clip: [clipId, 0] } };
    workflow[vaeEncId] = { class_type: 'VAEEncode', inputs: { pixels: [refScaleId, 0], vae: [vaeId, 0] } };
    workflow[kId] = {
      class_type: 'KSampler',
      inputs: {
        seed: effSeed,
        steps: effSteps,
        cfg: effCfg,
        sampler_name: detailRefine.sampler || DEFAULT_DETAIL_REFINE_CONFIG.sampler,
        scheduler: detailRefine.scheduler || DEFAULT_DETAIL_REFINE_CONFIG.scheduler,
        denoise: effDenoise,
        model: [auraId, 0],
        positive: [posId, 0],
        negative: [negId, 0],
        latent_image: [vaeEncId, 0]
      }
    };
    workflow[vaeDecId] = { class_type: 'VAEDecode', inputs: { samples: [kId, 0], vae: [vaeId, 0] } };
    imgRef = [vaeDecId, 0];

    if (outW > refW || outH > refH) {
      const finalScaleId = nextId();
      workflow[finalScaleId] = {
        class_type: 'ImageScale',
        inputs: { image: imgRef, upscale_method: 'lanczos', width: outW, height: outH, crop: 'disabled' }
      };
      imgRef = [finalScaleId, 0];
    }
    const outSaveId = nextId();
    workflow[outSaveId] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: filenamePrefix, images: imgRef }
    };
    return workflow;
  }

  const scaleId = nextId();
  workflow[scaleId] = {
    class_type: 'ImageScale',
    inputs: {
      image: imgRef,
      upscale_method: 'lanczos',
      width: outW,
      height: outH,
      crop: 'disabled'
    }
  };
  const outSaveId = nextId();
  workflow[outSaveId] = {
    class_type: 'SaveImage',
    inputs: { filename_prefix: filenamePrefix, images: [scaleId, 0] }
  };
  return workflow;
}

export function buildStandaloneUpscaleWorkflow({
  inputImageName = '',
  upscaleModelName = '',
  targetWidth = 2048,
  targetHeight = 2048,
  filenamePrefix = 'tunlink-upscale',
  detailRefine = null
} = {}) {
  const wf = {
    '1': {
      class_type: 'LoadImage',
      inputs: { image: inputImageName }
    }
  };
  return appendUpscaleNodesToWorkflow(wf, {
    sourceImageNodeId: '1',
    upscaleModelName,
    targetWidth,
    targetHeight,
    filenamePrefix,
    detailRefine
  });
}

export function buildWan22I2vWorkflow({
  preset = {},
  inputImageName = '',
  prompt = '',
  negativePrompt = '',
  width = 832,
  height = 480,
  length = 49,
  fps = 24,
  steps = null,
  cfg = null,
  seed = null,
  filenamePrefix = 'tunlink-i2v'
} = {}) {
  const files = Array.isArray(preset.files) ? preset.files : [];
  const unetFile = files.find((f) => f.role === 'unet')?.fileName || 'wan2.2_ti2v_5B_fp16.safetensors';
  const clipFile = files.find((f) => f.role === 'clip')?.fileName || 'umt5_xxl_fp8_e4m3fn_scaled.safetensors';
  const vaeFile = files.find((f) => f.role === 'vae')?.fileName || 'wan2.2_vae.safetensors';
  const vidW = Math.max(256, Math.min(1280, Math.round((Number(width) || 832) / 32) * 32 || 832));
  const vidH = Math.max(256, Math.min(1280, Math.round((Number(height) || 480) / 32) * 32 || 480));
  const effLen = Math.max(17, Math.min(121, 1 + Math.round(((Number(length) || 49) - 1) / 4) * 4));
  const effSteps = steps !== null && Number(steps) > 0 ? Number(steps) : (Number(preset.steps) || 20);
  const effCfg = cfg !== null && Number(cfg) >= 0 ? Number(cfg) : (Number(preset.cfg) || 5.0);
  const effSeed = seed !== null && Number(seed) >= 0 ? Math.floor(Number(seed)) : Math.floor(Math.random() * 2147483647);

  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unetFile, weight_dtype: 'default' } },
    '2': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8.0 } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: clipFile, type: 'wan' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: vaeFile } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['3', 0] } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt || '', clip: ['3', 0] } },
    '12': { class_type: 'LoadImage', inputs: { image: inputImageName } },
    '13': {
      class_type: 'ImageScale',
      inputs: { image: ['12', 0], upscale_method: 'lanczos', width: vidW, height: vidH, crop: 'center' }
    },
    '7': {
      class_type: 'Wan22ImageToVideoLatent',
      inputs: { vae: ['4', 0], width: vidW, height: vidH, length: effLen, batch_size: 1, start_image: ['13', 0] }
    },
    '8': {
      class_type: 'KSampler',
      inputs: {
        seed: effSeed, steps: effSteps, cfg: effCfg,
        sampler_name: preset.sampler || 'uni_pc', scheduler: preset.scheduler || 'simple',
        denoise: 1.0, model: ['2', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0]
      }
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['4', 0] } },
    '10': { class_type: 'CreateVideo', inputs: { images: ['9', 0], fps: Number(fps) || 24 } },
    '11': { class_type: 'SaveVideo', inputs: { video: ['10', 0], filename_prefix: filenamePrefix, format: 'auto', codec: 'auto' } }
  };
}

export function resolveFfmpegBinary({ dataDir = '', fsMod = fs } = {}) {
  const candidates = [
    dataDir ? path.join(dataDir, 'tools', 'bin', 'ffmpeg') : '',
    path.join(process.cwd(), 'data', 'tools', 'bin', 'ffmpeg'),
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg'
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      if (fsMod.existsSync(bin)) return bin;
    } catch {}
  }
  return 'ffmpeg';
}

function resolveCpuThreads(threads = 0) {
  const n = Number(threads) || 0;
  if (n > 0) return Math.min(32, Math.floor(n));
  return Math.max(2, Math.min(20, (os.cpus()?.length || 4)));
}

export async function upscaleImageCpuSafe({
  inputBuffer,
  targetWidth,
  targetHeight,
  dataDir = '',
  comfyPythonPath = '',
  threads = 0,
  execFileFn = execFileAsync
} = {}) {
  const w = roundEven(targetWidth, 7680);
  const h = roundEven(targetHeight, 4320);
  const nThreads = resolveCpuThreads(threads);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-8k-'));
  const inPath = path.join(tmpDir, 'in.png');
  const outPath = path.join(tmpDir, 'out.png');
  try {
    fs.writeFileSync(inPath, inputBuffer);
    const ffmpegBin = resolveFfmpegBinary({ dataDir });
    try {
      await execFileFn(ffmpegBin, [
        '-y', '-threads', String(nThreads), '-i', inPath,
        '-vf', `scale=${w}:${h}:flags=lanczos`,
        '-frames:v', '1', outPath
      ], { timeout: 120000 });
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        return { buffer: fs.readFileSync(outPath), backend: 'ffmpeg-lanczos', threads: nThreads };
      }
    } catch {}
    if (comfyPythonPath && fs.existsSync(comfyPythonPath)) {
      const py = 'import sys; from PIL import Image; Image.MAX_IMAGE_PIXELS=None; img=Image.open(sys.argv[1]); out=img.resize((int(sys.argv[2]), int(sys.argv[3])), Image.Resampling.LANCZOS); out.save(sys.argv[4], "PNG")';
      await execFileFn(comfyPythonPath, ['-c', py, inPath, String(w), String(h), outPath], { timeout: 120000 });
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        return { buffer: fs.readFileSync(outPath), backend: 'pillow-lanczos', threads: 1 };
      }
    }
    throw new Error('Không có FFmpeg hoặc Pillow để upscale 8K an toàn trên CPU.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function transcodeVideoBrowserSafe({ inputBuffer, dataDir = '', threads = 0, execFileFn = execFileAsync } = {}) {
  const nThreads = resolveCpuThreads(threads);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vid-'));
  const inPath = path.join(tmpDir, 'in.mp4');
  const outPath = path.join(tmpDir, 'out.mp4');
  try {
    fs.writeFileSync(inPath, inputBuffer);
    const ffmpegBin = resolveFfmpegBinary({ dataDir });
    await execFileFn(ffmpegBin, [
      '-y', '-threads', String(nThreads), '-i', inPath,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      '-preset', 'fast', '-crf', '20', '-an', outPath
    ], { timeout: 180000 });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return { buffer: fs.readFileSync(outPath), transcoded: true, threads: nThreads };
    }
  } catch {}
  finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return { buffer: inputBuffer, transcoded: false, threads: nThreads };
}

export function planDualGpuMediaExecution({
  gpus = [],
  gpu0Busy = false,
  taskKind = 'generate',
  ollamaGpu1MinReserveMb = 3500
} = {}) {
  const list = Array.isArray(gpus) ? gpus : [];
  const gpu0 = list.find((g) => Number(g.index) === 0) || list[0] || null;
  const gpu1 = list.find((g) => Number(g.index) === 1) || null;
  const kind = String(taskKind || 'generate').toLowerCase();

  if (kind === 'upscale' && gpu0Busy && gpu1) {
    const gpu1Free = Number(gpu1.freeMb ?? gpu1.memoryFreeMb ?? 0);
    if (gpu1Free >= ollamaGpu1MinReserveMb) {
      return {
        gpuIndex: 1,
        role: 'secondary-upscale-gpu1',
        cpuOffload8k: true,
        normalVram: true,
        reason: `GPU 0 busy; GPU 1 free ${gpu1Free}MB >= reserve ${ollamaGpu1MinReserveMb}MB`
      };
    }
  }

  return {
    gpuIndex: gpu0 ? Number(gpu0.index) : 0,
    role: kind === 'animate' ? 'i2v-gpu0-normalvram' : (kind === 'upscale' ? 'upscale-gpu0' : 'diffusion-gpu0-normalvram'),
    cpuOffload8k: true,
    normalVram: true,
    reason: 'GPU 0 dedicated to ComfyUI (--normalvram, 64GB RAM offload); GPU 1 reserved for Ollama :11435'
  };
}
