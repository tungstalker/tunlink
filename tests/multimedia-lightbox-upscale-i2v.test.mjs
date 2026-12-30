import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DETAIL_REFINE_CONFIG,
  classifyResolutionBadge,
  parseMediaResolutionAndAspect,
  computeTargetDimsFromSource,
  readImageDimensionsFromBuffer,
  buildStandaloneUpscaleWorkflow,
  buildWan22I2vWorkflow,
  planDualGpuMediaExecution
} from '../src/engines/index.mjs';
import {
  getImageModelPreset,
  buildComfyWorkflow,
  translatePromptForImageGen,
  enhancePromptForPhotorealism,
  PHOTOREALISM_ENHANCER_SUFFIX
} from '../src/image-engine.mjs';
import { handleImageMediaRoutes } from '../src/routes/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function makePngHeader(width, height) {
  const buf = Buffer.alloc(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test('parseMediaResolutionAndAspect parses 2K/4K/8K, 16:9/9:16/4:3/1:1 and keeps 12GB-VRAM base dims', () => {
  const def = parseMediaResolutionAndAspect('Tạo ảnh quán cà phê Sài Gòn');
  assert.equal(def.resolutionTier, '1K');
  assert.equal(def.aspectRatio, '1:1');
  assert.equal(def.baseWidth, 1024);
  assert.equal(def.baseHeight, 1024);
  assert.equal(def.needsGpuUpscale, false);
  assert.equal(def.needsCpu8kStage, false);

  const p2k = parseMediaResolutionAndAspect('Tạo ảnh phong cảnh Đà Lạt 2K 16:9');
  assert.equal(p2k.resolutionTier, '2K');
  assert.equal(p2k.aspectRatio, '16:9');
  assert.equal(p2k.baseWidth, 1344);
  assert.equal(p2k.baseHeight, 768);
  assert.equal(p2k.gpuTargetWidth, 2560);
  assert.equal(p2k.gpuTargetHeight, 1440);
  assert.equal(p2k.needsGpuUpscale, true);
  assert.equal(p2k.needsCpu8kStage, false);

  const p4k = parseMediaResolutionAndAspect('Ảnh thời trang 4K tỷ lệ 9:16');
  assert.equal(p4k.resolutionTier, '4K');
  assert.equal(p4k.aspectRatio, '9:16');
  assert.equal(p4k.baseWidth, 768);
  assert.equal(p4k.baseHeight, 1344);
  assert.equal(p4k.targetWidth, 2160);
  assert.equal(p4k.targetHeight, 3840);
  assert.equal(p4k.needsGpuUpscale, true);
  assert.equal(p4k.needsCpu8kStage, false);

  const p8k = parseMediaResolutionAndAspect('Chụp kiến trúc 8K 16:9 sắc nét');
  assert.equal(p8k.resolutionTier, '8K');
  assert.equal(p8k.gpuTargetWidth, 3840);
  assert.equal(p8k.gpuTargetHeight, 2160);
  assert.equal(p8k.targetWidth, 7680);
  assert.equal(p8k.targetHeight, 4320);
  assert.equal(p8k.needsGpuUpscale, true);
  assert.equal(p8k.needsCpu8kStage, true);

  assert.equal(classifyResolutionBadge(1024, 1024), '1K');
  assert.equal(classifyResolutionBadge(2560, 1440), '2K');
  assert.equal(classifyResolutionBadge(3840, 2160), '4K');
  assert.equal(classifyResolutionBadge(7680, 4320), '8K');

  const dims = readImageDimensionsFromBuffer(makePngHeader(1344, 768));
  assert.deepEqual(dims, { width: 1344, height: 768 });
  const srcPlan = computeTargetDimsFromSource(1344, 768, '8K');
  assert.equal(srcPlan.gpuTargetWidth, 3840);
  assert.equal(srcPlan.targetWidth, 7680);
  assert.equal(srcPlan.needsCpu8kStage, true);
});

test('ComfyUI workflows wire UpscaleModelLoader + ImageUpscaleWithModel + ImageScale and Wan 2.2 I2V start_image', () => {
  const wf4k = buildComfyWorkflow({
    presetId: 'z-image-turbo-int8',
    prompt: 'cyberpunk street',
    width: 1344,
    height: 768,
    upscaleModelName: '4x-UltraSharp.pth',
    targetWidth: 3840,
    targetHeight: 2160
  });
  const types = Object.values(wf4k).map((n) => n.class_type);
  assert.ok(types.includes('UpscaleModelLoader'));
  assert.ok(types.includes('ImageUpscaleWithModel'));
  assert.ok(types.includes('ImageScale'));
  assert.equal(types.filter((t) => t === 'SaveImage').length, 1);

  const loaderNode = Object.values(wf4k).find((n) => n.class_type === 'UpscaleModelLoader');
  assert.equal(loaderNode.inputs.model_name, '4x-UltraSharp.pth');
  const scaleNode = Object.values(wf4k).find((n) => n.class_type === 'ImageScale');
  assert.equal(scaleNode.inputs.upscale_method, 'lanczos');
  assert.equal(scaleNode.inputs.width, 3840);
  assert.equal(scaleNode.inputs.height, 2160);

  const standalone = buildStandaloneUpscaleWorkflow({
    inputImageName: 'src.png',
    upscaleModelName: '4x-UltraSharp.pth',
    targetWidth: 2560,
    targetHeight: 1440
  });
  const sTypes = Object.values(standalone).map((n) => n.class_type);
  assert.deepEqual(sTypes, ['LoadImage', 'UpscaleModelLoader', 'ImageUpscaleWithModel', 'ImageScale', 'SaveImage']);

  const i2v = buildWan22I2vWorkflow({
    inputImageName: 'cafe.png',
    prompt: 'gentle rain falling',
    width: 832,
    height: 480
  });
  assert.equal(i2v['12'].class_type, 'LoadImage');
  assert.equal(i2v['12'].inputs.image, 'cafe.png');
  assert.deepEqual(i2v['7'].inputs.start_image, ['13', 0]);
  assert.equal(i2v['7'].class_type, 'Wan22ImageToVideoLatent');
});

test('planDualGpuMediaExecution protects GPU 1 Ollama reserve and routes heavy diffusion to GPU 0', () => {
  const gpus = [
    { index: 0, name: 'RTX 3080', freeMb: 11000 },
    { index: 1, name: 'RTX 3060', freeMb: 5000 }
  ];
  assert.equal(planDualGpuMediaExecution({ gpus, gpu0Busy: true, taskKind: 'generate' }).gpuIndex, 0);
  assert.equal(planDualGpuMediaExecution({ gpus, gpu0Busy: true, taskKind: 'animate' }).gpuIndex, 0);
  assert.equal(planDualGpuMediaExecution({ gpus, gpu0Busy: true, taskKind: 'upscale' }).gpuIndex, 1);
  const tightGpu1 = [
    { index: 0, name: 'RTX 3080', freeMb: 11000 },
    { index: 1, name: 'RTX 3060', freeMb: 1800 }
  ];
  assert.equal(planDualGpuMediaExecution({ gpus: tightGpu1, gpu0Busy: true, taskKind: 'upscale' }).gpuIndex, 0);
});

test('handleImageMediaRoutes handles local upscale and relays Hub -> TunU3080 for upscale & I2V animate', async () => {
  const pngB64 = makePngHeader(1024, 1024).toString('base64');
  const relayed = [];
  const appendedMsgs = [];

  for (const pathname of ['/api/image-engine/upscale', '/api/image-engine/animate']) {
    const res = { statusCode: 0, body: null };
    const handled = await handleImageMediaRoutes(
      { method: 'POST' },
      res,
      {
        phase: 'auth',
        pathname,
        config: { nodeId: 'hub-1', nodeName: 'Hub' },
        readJsonBody: async () => ({
          imageBase64: pngB64,
          targetResolution: '4K',
          prompt: 'camera pan',
          conversationId: 'conv-test',
          appendToChat: true
        }),
        localImageEngine: { getSummary: async () => ({ installed: false, installedPresets: [] }) },
        getLinkedNodes: async () => [
          {
            nodeId: 'u3080',
            nodeName: 'TunU3080',
            online: true,
            isSelf: false,
            imageEngine: { installed: true, installedPresets: ['z-image-turbo-int8', 'wan2.2-ti2v-5b'], running: true }
          }
        ],
        selectBestComfyMediaWorker: (nodes) => ({ node: nodes[0], presetId: 'wan2.2-ti2v-5b' }),
        findLinkedTarget: (id) => (id === 'u3080' ? { node: { nodeId: 'u3080', nodeName: 'TunU3080' }, isSelf: false } : null),
        peerFetch: async (_target, urlPath) => {
          relayed.push(urlPath);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              base64: pngB64,
              mimeType: urlPath.endsWith('/animate') ? 'video/mp4' : 'image/png',
              model: urlPath.endsWith('/animate') ? 'wan2.2-ti2v-5b' : '4x-UltraSharp.pth',
              width: urlPath.endsWith('/animate') ? 832 : 4096,
              height: urlPath.endsWith('/animate') ? 480 : 4096,
              resolutionBadge: urlPath.endsWith('/animate') ? 'VIDEO' : '4K'
            })
          };
        },
        aiPool: {
          saveGeneratedImageBase64: ({ mimeType }) => ({
            imageUrl: mimeType.startsWith('video/') ? '/api/ai-pool/images/i2v_test.mp4' : '/api/ai-pool/images/up_test.png',
            fileName: mimeType.startsWith('video/') ? 'i2v_test.mp4' : 'up_test.png'
          })
        },
        swarm: {
          appendChat: (msg) => { appendedMsgs.push(msg); return msg; }
        },
        sendJson: (r, status, payload) => { r.statusCode = status; r.body = payload; }
      }
    );
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.servedByNodeName, 'TunU3080');
  }
  assert.deepEqual(relayed, ['/api/image-engine/upscale', '/api/image-engine/animate']);
  assert.equal(appendedMsgs.length, 2);
  assert.match(appendedMsgs[0].text, /4K/);
  assert.match(appendedMsgs[1].text, /\.mp4/);
});

test('Chat AI UI wires full-screen Lightbox, zoom, dimensions/tier badge, inline video, upscale & I2V actions', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');

  assert.match(chatHtml, /id="lb-zoom-in"/);
  assert.match(chatHtml, /id="lb-zoom-out"/);
  assert.match(chatHtml, /id="lb-zoom-fit"/);
  assert.match(chatHtml, /id="lb-zoom-100"/);
  assert.match(chatHtml, /id="lb-meta-dims"/);
  assert.match(chatHtml, /id="lb-meta-tier"/);
  assert.match(chatHtml, /id="chat-media-lightbox-video"/);
  assert.match(chatHtml, /data-lb-upscale="2K"/);
  assert.match(chatHtml, /data-lb-upscale="4K"/);
  assert.match(chatHtml, /data-lb-upscale="8K"/);
  assert.match(chatHtml, /id="lb-btn-i2v"/);

  assert.match(chatCss, /cursor:\s*zoom-in/);
  assert.match(chatCss, /\.md-video-player/);
  assert.match(chatCss, /\.lb-badge-tier/);

  assert.match(chatJs, /classifyLightboxResolutionTier/);
  assert.match(chatJs, /triggerChatMediaUpscale/);
  assert.match(chatJs, /triggerChatMediaAnimateI2v/);
  assert.match(chatJs, /\/api\/image-engine\/upscale/);
  assert.match(chatJs, /\/api\/image-engine\/animate/);
  assert.match(chatJs, /<video class="md-video-player"/);
  assert.match(chatJs, /naturalWidth/);
  assert.match(chatJs, /ev\.key === 'Escape'/);
  assert.match(chatJs, /setLightboxActionsLocked/);
  assert.match(chatJs, /resolveActiveConversationIdForMedia/);
  assert.match(chatJs, /Đã upscale xong ảnh/);
  assert.match(chatCss, /\.lb-status\.is-loading/);
  assert.match(chatCss, /\.lb-status\.is-success/);
  assert.match(chatCss, /\.lb-status\.is-error/);
  assert.match(chatCss, /\.toast\.is-success/);
});

test('Z-Image-Turbo tuned defaults, Auto Prompt Enhancer, and Img2Img Detail Refine pass (<=2048px VRAM safe)', async () => {
  const zPreset = getImageModelPreset('z-image-turbo-int8');
  assert.ok(zPreset.steps >= 8 && zPreset.steps <= 9, `expected steps 8..9, got ${zPreset.steps}`);
  assert.ok(zPreset.cfg >= 1.0 && zPreset.cfg <= 1.5, `expected cfg 1.0..1.5, got ${zPreset.cfg}`);

  // Workflow uses CLIPTextEncode negative prompt when cfg > 1.05
  const baseWf = buildComfyWorkflow({ presetId: 'z-image-turbo-int8', prompt: 'portrait of young woman' });
  assert.equal(baseWf['6'].class_type, 'CLIPTextEncode');
  assert.match(baseWf['6'].inputs.text, /distorted face/);

  // Auto Prompt Enhancer enriches Vietnamese prompt with photographic realism cues, leaves anime intact
  const enhanced = await translatePromptForImageGen('Tạo ảnh chân dung cô gái tại quán cà phê Sài Gòn ánh đèn vàng ấm', {
    translateFn: async () => { throw new Error('LLM busy'); }
  });
  assert.match(enhanced, /photorealistic candid photography/i);
  assert.match(enhanced, /sharp natural facial features/i);
  assert.match(enhanced, /realistic skin texture/i);
  assert.match(enhanced, /35mm lens/i);
  assert.equal(enhancePromptForPhotorealism('cute anime girl with cat ears', { originalPrompt: 'vẽ anime cô gái' }), 'cute anime girl with cat ears');
  assert.ok(PHOTOREALISM_ENHANCER_SUFFIX.includes('35mm lens'));

  // Img2Img Detail Refine pass on 4K upscale caps VAEEncode stage at <=2048px and uses low denoise/steps/cfg
  const refineWf = buildStandaloneUpscaleWorkflow({
    inputImageName: 'src.png',
    upscaleModelName: '4x-UltraSharp.pth',
    targetWidth: 3840,
    targetHeight: 2160,
    detailRefine: {
      unetFile: 'z_image_turbo_int8_convrot.safetensors',
      clipFile: 'qwen_3_4b_fp8_mixed.safetensors',
      vaeFile: 'ae.safetensors',
      prompt: enhanced,
      ...DEFAULT_DETAIL_REFINE_CONFIG
    }
  });
  const nodes = Object.values(refineWf);
  const classTypes = nodes.map((n) => n.class_type);
  assert.ok(classTypes.includes('UpscaleModelLoader'));
  assert.ok(classTypes.includes('ImageUpscaleWithModel'));
  assert.ok(classTypes.includes('VAEEncode'));
  assert.ok(classTypes.includes('KSampler'));
  assert.ok(classTypes.includes('VAEDecode'));
  assert.equal(classTypes.filter((t) => t === 'SaveImage').length, 1);

  const scaleNodes = nodes.filter((n) => n.class_type === 'ImageScale');
  assert.equal(scaleNodes.length, 2, 'must scale to 2K refine stage then final 4K target');
  assert.ok(Math.max(scaleNodes[0].inputs.width, scaleNodes[0].inputs.height) <= 2048, 'Img2Img refine stage must be capped <=2048px for 12GB VRAM safety');
  assert.equal(scaleNodes[1].inputs.width, 3840);
  assert.equal(scaleNodes[1].inputs.height, 2160);

  const kNode = nodes.find((n) => n.class_type === 'KSampler');
  assert.ok(kNode.inputs.denoise >= 0.25 && kNode.inputs.denoise <= 0.30, `denoise out of range: ${kNode.inputs.denoise}`);
  assert.ok(kNode.inputs.steps >= 4 && kNode.inputs.steps <= 6, `steps out of range: ${kNode.inputs.steps}`);
  assert.ok(kNode.inputs.cfg >= 1.0 && kNode.inputs.cfg <= 1.2, `cfg out of range: ${kNode.inputs.cfg}`);
});

test('handleImageMediaRoutes durably syncs upscale/I2V message to Hub POST /api/chat/media-result with conversationId', async () => {
  const pngB64 = makePngHeader(1024, 1024).toString('base64');
  const syncCalls = [];
  const res = { statusCode: 0, body: null };

  const handled = await handleImageMediaRoutes(
    { method: 'POST' },
    res,
    {
      phase: 'auth',
      pathname: '/api/image-engine/upscale',
      config: { nodeId: 'u3080', nodeName: 'TunU3080' },
      readJsonBody: async () => ({
        imageBase64: pngB64,
        targetResolution: '8K',
        conversationId: 'conv-persist-42',
        profileSlug: 'default',
        appendToChat: true
      }),
      localImageEngine: {
        getSummary: async () => ({ installed: true, installedPresets: ['z-image-turbo-int8'] }),
        upscaleImage: async () => ({
          ok: true,
          base64: pngB64,
          mimeType: 'image/png',
          model: '4x-UltraSharp.pth',
          detailRefined: true,
          width: 8192,
          height: 8192,
          resolutionBadge: '8K'
        })
      },
      getSwarmHostProxyTarget: () => ({ target: { nodeId: 'hub-1', nodeName: 'Hub' } }),
      peerFetch: async (_target, urlPath, opts) => {
        const payload = JSON.parse(opts.body);
        syncCalls.push({ urlPath, payload });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            persistedOnHub: true,
            conversationId: payload.conversationId,
            imageUrl: '/api/ai-pool/images/hub_8k_persisted.png',
            fileName: 'hub_8k_persisted.png',
            message: { id: 'msg-hub-8k', conversationId: payload.conversationId }
          })
        };
      },
      aiPool: { saveGeneratedImageBase64: () => ({ imageUrl: '/api/ai-pool/images/local_8k.png', fileName: 'local_8k.png' }) },
      sendJson: (r, status, payload) => { r.statusCode = status; r.body = payload; }
    }
  );

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(syncCalls.length, 1);
  assert.equal(syncCalls[0].urlPath, '/api/chat/media-result');
  assert.equal(syncCalls[0].payload.conversationId, 'conv-persist-42');
  assert.equal(res.body.persistedOnHub, true);
  assert.equal(res.body.conversationId, 'conv-persist-42');
  assert.equal(res.body.imageUrl, '/api/ai-pool/images/hub_8k_persisted.png');
  assert.equal(res.body.detailRefined, true);
});
