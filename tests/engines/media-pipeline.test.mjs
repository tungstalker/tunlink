import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyResolutionBadge,
  normalizeResolutionTier,
  parseMediaResolutionAndAspect,
  readImageDimensionsFromBuffer,
  computeTargetDimsFromSource,
  findInstalledUpscaleModel,
  appendUpscaleNodesToWorkflow,
  buildStandaloneUpscaleWorkflow,
  buildWan22I2vWorkflow,
  resolveFfmpegBinary,
upscaleImageCpuSafe,
  transcodeVideoBrowserSafe,
  planDualGpuMediaExecution
} from '../../src/engines/media-pipeline.mjs';

test('classifyResolutionBadge handles various dimensions correctly', () => {
  assert.equal(classifyResolutionBadge(8192, 8192), '8K');
  assert.equal(classifyResolutionBadge(4096, 4096), '4K');
  assert.equal(classifyResolutionBadge(2048, 2048), '2K');
  assert.equal(classifyResolutionBadge(1024, 1024), '1K');
  assert.equal(classifyResolutionBadge(), '1K');
});

test('normalizeResolutionTier converts raw strings accurately', () => {
  assert.equal(normalizeResolutionTier('8K'), '8K');
  assert.equal(normalizeResolutionTier('4320p'), '8K');
  assert.equal(normalizeResolutionTier('UHD'), '4K');
  assert.equal(normalizeResolutionTier('QHD'), '2K');
  assert.equal(normalizeResolutionTier('HD'), '1K');
  assert.equal(normalizeResolutionTier('unknown'), '');
});

test('parseMediaResolutionAndAspect parses prompt and options', () => {
  const res1 = parseMediaResolutionAndAspect('generate a 4k landscape image');
  assert.equal(res1.resolutionTier, '4K');
  assert.equal(res1.aspectRatio, '16:9');
  assert.equal(res1.needsUpscale, true);

  const res2 = parseMediaResolutionAndAspect('portrait tiktok video', { mediaKind: 'video' });
  assert.equal(res2.aspectRatio, '9:16');
  assert.equal(res2.needsUpscale, false);
});

test('readImageDimensionsFromBuffer handles invalid or small buffers', () => {
  const dims = readImageDimensionsFromBuffer(Buffer.from([0x00, 0x01]));
  assert.deepEqual(dims, { width: 0, height: 0 });
});

test('computeTargetDimsFromSource computes proportional target dimensions', () => {
  const dims = computeTargetDimsFromSource(1024, 1024, '4K');
  assert.equal(dims.resolutionTier, '4K');
  assert.equal(dims.targetWidth, 4096);
  assert.equal(dims.targetHeight, 4096);
});

test('findInstalledUpscaleModel returns empty string when directories missing', () => {
  const found = findInstalledUpscaleModel({ comfyDir: '/nonexistent' });
  assert.equal(found, '');
});

test('appendUpscaleNodesToWorkflow builds upscale workflow nodes', () => {
  const wf = { '1': { class_type: 'LoadImage', inputs: { image: 'test.png' } } };
  const updated = appendUpscaleNodesToWorkflow(wf, {
    sourceImageNodeId: '1',
    upscaleModelName: 'RealESRGAN_x4plus.pth',
    targetWidth: 2048,
    targetHeight: 2048
  });
  assert.ok(updated);
  assert.ok(Object.values(updated).some((n) => n.class_type === 'ImageUpscaleWithModel'));
});

test('buildStandaloneUpscaleWorkflow constructs complete workflow', () => {
  const wf = buildStandaloneUpscaleWorkflow({ inputImageName: 'input.png', upscaleModelName: '' });
  assert.ok(wf['1']);
  assert.equal(wf['1'].class_type, 'LoadImage');
});

test('buildWan22I2vWorkflow constructs video workflow', () => {
  const wf = buildWan22I2vWorkflow({ inputImageName: 'input.png', prompt: 'smooth motion' });
  assert.ok(wf['12']);
  assert.equal(wf['12'].class_type, 'LoadImage');
  assert.ok(wf['11']);
  assert.equal(wf['11'].class_type, 'SaveVideo');
});

test('resolveFfmpegBinary falls back to default ffmpeg string', () => {
  const bin = resolveFfmpegBinary({ dataDir: '/nonexistent', fsMod: { existsSync: () => false } });
  assert.equal(bin, 'ffmpeg');
});

test('planDualGpuMediaExecution selects correct gpu and role', () => {
  const plan = planDualGpuMediaExecution({
    gpus: [{ index: 0, freeMb: 10000 }, { index: 1, freeMb: 8000 }],
    gpu0Busy: true,
    taskKind: 'upscale',
    ollamaGpu1MinReserveMb: 3500
  });
  assert.equal(plan.gpuIndex, 1);
  assert.equal(plan.role, 'secondary-upscale-gpu1');
});
