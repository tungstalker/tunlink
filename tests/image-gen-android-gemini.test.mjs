import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-imggen-andgem-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const { AiPoolManager, GENERATED_IMAGES_DIR } = await import('../src/ai-pool.mjs');
const { ActivityMatrix, buildNodeAiServices } = await import('../src/activity-matrix.mjs');
const { analyzePromptIntent, selectSmartComputeStrategy } = await import('../src/autonomous-router.mjs');
const {
  detectGeminiAppFromList,
  findGeminiUiElements,
  extractGeminiReplyFromTree,
  probeAndroidGeminiStatus,
  runAndroidGeminiWorker
} = await import('../src/android-gemini-worker.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('ActivityMatrix & buildNodeAiServices show "☁️ API dùng chung từ Hub" on 3080/member card from both Hub and Member views', () => {
  const matrix = new ActivityMatrix();

  // 1. Hub view (Hub has Gemini API shared, 3080 has no local API)
  const hubViewNodes = [
    {
      nodeId: 'node-hub',
      nodeName: 'tungstalker-ubuntu24',
      isSelf: true,
      online: true,
      platform: 'linux',
      ollama: { available: false, models: [], loadedModels: [] },
      agents: {}
    },
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: false,
      online: true,
      platform: 'linux',
      gpu: { name: 'RTX 3080', vramGb: 10 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }], loadedModels: [] },
      agents: {},
      aiPoolSummary: { sharedApiCount: 0, activeApiCount: 0, configuredApis: [] }
    },
    {
      nodeId: 'node-phone',
      nodeName: 'Samsung SM-M307F',
      isSelf: false,
      online: true,
      platform: 'android',
      deviceType: 'mobile',
      capabilities: ['android-ui'],
      agents: {}
    }
  ];

  const aiPoolPublicHub = {
    apiProviders: [
      {
        id: 'p-gem',
        provider: 'gemini',
        name: 'Gemini Free API',
        model: 'gemini-2.5-flash',
        enabled: true,
        hasKey: true,
        inCooldown: false,
        verified: true,
        shareWithMesh: true
      }
    ],
    webAiChannels: [],
    cliAccounts: [],
    nodeAssignmentsMap: {}
  };

  const snapHub = matrix.getSnapshot(hubViewNodes, aiPoolPublicHub);
  const card3080FromHub = snapHub.nodes.find((n) => n.nodeId === 'node-3080');
  const cardHub = snapHub.nodes.find((n) => n.nodeId === 'node-hub');
  const cardPhone = snapHub.nodes.find((n) => n.nodeId === 'node-phone');

  const sharedOn3080 = card3080FromHub.aiServices.find((s) => s.id === 'api:hub-shared');
  assert.ok(sharedOn3080, '3080 card should show api:hub-shared badge when viewed from Hub');
  assert.equal(sharedOn3080.icon, '☁️');
  assert.equal(sharedOn3080.label, 'API dùng chung từ Hub');
  assert.equal(sharedOn3080.kind, 'api-shared');
  assert.match(sharedOn3080.detail, /tungstalker-ubuntu24/);

  assert.ok(cardHub.aiServices.some((s) => s.id === 'api:gemini'), 'Hub keeps direct api:gemini badge');
  assert.equal(cardHub.aiServices.some((s) => s.id === 'api:hub-shared'), false, 'Hub does not show redundant hub-shared badge');
  assert.ok(cardPhone.aiServices.some((s) => s.id === 'android-gemini'), 'Android card exposes Gemini Android badge');

  // 2. Member view (running ON 3080 where 3080 isSelf=true with 0 local APIs, Hub peer shares API)
  const memberViewNodes = [
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      gpu: { name: 'RTX 3080', vramGb: 10 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }], loadedModels: [] },
      agents: {},
      aiPoolSummary: { sharedApiCount: 0, activeApiCount: 0, configuredApis: [] }
    },
    {
      nodeId: 'node-hub',
      nodeName: 'tungstalker-ubuntu24',
      isSelf: false,
      online: true,
      platform: 'linux',
      ollama: { available: false, models: [], loadedModels: [] },
      agents: {},
      aiPoolSummary: {
        sharedApiCount: 1,
        activeApiCount: 1,
        configuredApis: [
          {
            id: 'p-gem',
            provider: 'gemini',
            name: 'Gemini Free API',
            model: 'gemini-2.5-flash',
            enabled: true,
            shareWithMesh: true,
            verified: true,
            inCooldown: false
          }
        ]
      }
    }
  ];

  const servicesOn3080Local = buildNodeAiServices(memberViewNodes[0], {
    aiPoolPublic: { apiProviders: [], webAiChannels: [], cliAccounts: [], nodeAssignmentsMap: {} },
    allNodes: memberViewNodes
  });
  const sharedOn3080Local = servicesOn3080Local.find((s) => s.id === 'api:hub-shared');
  assert.ok(sharedOn3080Local, '3080 viewing itself should also see "☁️ API dùng chung từ Hub" from Hub peer');
  assert.equal(sharedOn3080Local.label, 'API dùng chung từ Hub');
  assert.match(sharedOn3080Local.detail, /tungstalker-ubuntu24/);
});

test('AiPoolManager.generateImage supports Gemini generateContent, Imagen :predict fallback, and Web AI handoff', async () => {
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  let mode = 'gemini-inline';

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.includes(':generateContent')) {
      if (mode === 'fallback-to-imagen') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model not found for generateContent' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { text: 'A cute cyberpunk cat' },
              { inlineData: { mimeType: 'image/png', data: pngBytes.toString('base64') } }
            ]
          }
        }]
      }));
      return;
    }
    if (req.method === 'POST' && req.url.includes(':predict')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        predictions: [{ mimeType: 'image/png', bytesBase64Encoded: pngBytes.toString('base64') }]
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const pool = new AiPoolManager();
    const prov = pool.upsertApiProvider({
      provider: 'gemini',
      name: 'Gemini Free Image',
      baseUrl: `http://127.0.0.1:${port}/v1beta/openai`,
      model: 'gemini-2.5-flash',
      apiKey: 'AIzaMockFreeKey999',
      shareWithMesh: true
    });

    // 1. Gemini native generateContent inlineData
    const out1 = await pool.generateImage({ prompt: 'A cute cyberpunk cat' });
    assert.equal(out1.ok, true);
    assert.equal(out1.mode, 'api');
    assert.equal(out1.provider, 'gemini');
    assert.match(out1.imageUrl, /^\/api\/ai-pool\/images\/img-.*\.png$/);
    assert.ok(fs.existsSync(path.join(GENERATED_IMAGES_DIR, out1.fileName)));
    assert.equal(out1.revisedPrompt, 'A cute cyberpunk cat');

    // 2. Fallback from Gemini 404 to Imagen :predict
    mode = 'fallback-to-imagen';
    const out2 = await pool.generateImage({ prompt: 'Futuristic Saigon skyline' });
    assert.equal(out2.ok, true);
    assert.equal(out2.mode, 'api');
    assert.match(out2.model, /^imagen-/);
    assert.ok(fs.existsSync(path.join(GENERATED_IMAGES_DIR, out2.fileName)));

    // 3. Web AI fallback when no API providers are active
    pool.deleteApiProvider(prov.id);
    pool.upsertWebAiChannel({
      preset: 'gemini-web',
      name: 'Gemini Web Free',
      url: 'https://gemini.google.com/app'
    });
    let opened = '';
    let copied = '';
    const out3 = await pool.generateImage({
      prompt: 'Chibi dragon',
      openUrlFn: async (u) => { opened = u; },
      setClipboardFn: async (t) => { copied = t; }
    });
    assert.equal(out3.ok, true);
    assert.equal(out3.mode, 'web-handoff');
    assert.equal(opened, 'https://gemini.google.com/app');
    assert.match(copied, /Chibi dragon/);
    assert.ok(pool.listGeneratedImages(10).length >= 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Android Gemini Worker detects app, parses UI elements, polls reply, and reads clipboard cleanly', async () => {
  const detected = detectGeminiAppFromList([
    { label: 'Chrome', packageName: 'com.android.chrome' },
    { label: 'Gemini', packageName: 'com.google.android.apps.bard' },
    { label: 'Google', packageName: 'com.google.android.googlequicksearchbox' }
  ]);
  assert.equal(detected.installed, true);
  assert.equal(detected.packageName, 'com.google.android.apps.bard');

  const sampleUi = {
    packageName: 'com.google.android.apps.bard',
    elements: [
      { id: 1, text: 'Ask Gemini', editable: true, clickable: true },
      { id: 2, desc: 'Send', clickable: true },
      { id: 3, text: 'Tóm tắt Node.js', editable: false },
      { id: 4, text: 'Node.js là môi trường chạy JavaScript phía server rất nhanh.', editable: false },
      { id: 5, desc: 'Copy', clickable: true }
    ]
  };
  const els = findGeminiUiElements(sampleUi);
  assert.equal(els.inputEl?.id, 1);
  assert.equal(els.sendBtn?.id, 2);
  assert.equal(els.copyBtn?.id, 5);
  assert.equal(els.isGenerating, false);
  const extracted = extractGeminiReplyFromTree(sampleUi, 'Tóm tắt Node.js');
  assert.equal(extracted, 'Node.js là môi trường chạy JavaScript phía server rất nhanh.');

  // Full worker flow with mocked peerFetch
  const androidNode = {
    nodeId: 'node-mob-1',
    nodeName: 'Galaxy S23',
    platform: 'android',
    deviceType: 'mobile',
    online: true,
    capabilities: ['android-ui']
  };
  let statePollCount = 0;
  const mockPeerFetch = async (_resolved, reqPath, opts = {}) => {
    if (reqPath === '/api/mobile/apps') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ apps: [{ label: 'Gemini', packageName: 'com.google.android.apps.bard' }] })
      };
    }
    if (reqPath.startsWith('/api/mobile/state')) {
      statePollCount += 1;
      const doneState = {
        packageName: 'com.google.android.apps.bard',
        elements: [
          { id: 1, text: '', hint: 'Ask Gemini', editable: true, clickable: true },
          { id: 2, desc: 'Send', clickable: true },
          ...(statePollCount >= 2
            ? [
                { id: 3, text: 'Xin chào từ Gemini trên điện thoại Android!', editable: false },
                { id: 4, desc: 'Copy', clickable: true }
              ]
            : [])
        ]
      };
      return { ok: true, status: 200, json: async () => doneState };
    }
    if (reqPath === '/api/mobile/act') {
      const body = JSON.parse(opts.body || '{}');
      const hasClipboard = (body.actions || []).some((a) => a.action === 'get_clipboard');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          ...(hasClipboard ? { clipboard: 'Xin chào từ Gemini trên điện thoại Android! (Clipboard)' } : {}),
          state: {
            packageName: 'com.google.android.apps.bard',
            elements: [
              { id: 1, hint: 'Ask Gemini', editable: true, clickable: true },
              { id: 2, desc: 'Send', clickable: true }
            ]
          }
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const statusOut = await probeAndroidGeminiStatus({
    linkedNodes: [androidNode],
    findLinkedTarget: (id) => ({ isSelf: false, node: androidNode, peer: { nodeId: id } }),
    peerFetch: mockPeerFetch
  });
  assert.equal(statusOut.onlineCount, 1);
  assert.equal(statusOut.geminiReadyCount, 1);

  const runOut = await runAndroidGeminiWorker({
    prompt: 'Chào bạn',
    nodeId: 'node-mob-1',
    pollIntervalMs: 20,
    timeoutMs: 6000,
    linkedNodes: [androidNode],
    findLinkedTarget: (id) => ({ isSelf: false, node: androidNode, peer: { nodeId: id } }),
    peerFetch: mockPeerFetch
  });
  assert.equal(runOut.ok, true);
  assert.equal(runOut.engine, 'android-gemini');
  assert.equal(runOut.usedClipboard, true);
  assert.equal(runOut.reply, 'Xin chào từ Gemini trên điện thoại Android! (Clipboard)');
});

test('Autonomous router directs image-gen & android-gemini cleanly without breaking vision read routing', () => {
  const roster = [
    {
      nodeId: 'n-pc',
      nodeName: 'Tung-PC',
      isSelf: true,
      platform: 'linux',
      deviceType: 'desktop',
      ollamaAvailable: true,
      vramGb: 10,
      ramGb: 32,
      activeModel: 'qwen4:35b-a3b',
      models: ['qwen4:35b-a3b'],
      clis: ['agy']
    },
    {
      nodeId: 'n-phone',
      nodeName: 'Samsung SM-M307F',
      isSelf: false,
      platform: 'android',
      deviceType: 'mobile',
      ollamaAvailable: false,
      models: [],
      clis: []
    }
  ];

  const mockPool = {
    getPublicState: () => ({
      rotation: { preferExternalApiOverLocal: false, autoEscalateLocalToApi: true, rotateWithWebAi: true },
      apiProviders: [{ id: 'g1', provider: 'gemini', name: 'Gemini', model: 'gemini-2.5-flash', enabled: true, hasKey: true, inCooldown: false }],
      cliAccounts: [],
      webAiChannels: []
    }),
    buildCliQuotaGraph: () => ({ items: [] })
  };

  const imgIntent = analyzePromptIntent('Hãy tạo ảnh một chú mèo phi hành gia cyberpunk');
  assert.equal(imgIntent.wantsImageGen, true);
  const stratImg = selectSmartComputeStrategy({
    instruction: 'Hãy tạo ảnh một chú mèo phi hành gia cyberpunk',
    roster,
    aiPool: mockPool
  });
  assert.equal(stratImg.leadAi.engine, 'image-gen');

  const andGemIntent = analyzePromptIntent('Dùng Gemini trên điện thoại tóm tắt bài viết này giúp tôi');
  assert.equal(andGemIntent.wantsAndroidGemini, true);
  const stratAndGem = selectSmartComputeStrategy({
    instruction: 'Dùng Gemini trên điện thoại tóm tắt bài viết này giúp tôi',
    roster,
    aiPool: mockPool
  });
  assert.equal(stratAndGem.leadAi.engine, 'android-gemini');
  assert.equal(stratAndGem.leadAi.nodeId, 'n-phone');

  // Ensure vision-reading prompt is NOT misclassified as image-gen
  const readImgIntent = analyzePromptIntent('Hãy đọc ảnh chụp màn hình lỗi và phân tích OCR chi tiết.');
  assert.equal(readImgIntent.wantsImageGen, false);

  // Technical/system prompts mentioning image-gen / model setup MUST NOT route to image-gen
  const technicalPrompts = [
    'Chạy shell với CUDA_VISIBLE_DEVICES=0 khởi động ComfyUI tạo ảnh',
    'Dùng wget tải model tạo ảnh Z-Image vào ComfyUI và kiểm tra df -h, nvidia-smi',
    'Cấu hình ComfyUI và ollama để tạo ảnh cục bộ',
    'Cài đặt và setup model text-to-image trên GPU'
  ];
  for (const prompt of technicalPrompts) {
    const intent = analyzePromptIntent(prompt);
    assert.equal(intent.isTechnicalSystemTask, true, `Expected technical task for: ${prompt}`);
    assert.equal(intent.wantsImageGen, false, `Must NOT trigger image-gen for: ${prompt}`);
    const strat = selectSmartComputeStrategy({ instruction: prompt, roster, aiPool: mockPool });
    assert.notEqual(strat.leadAi?.engine, 'image-gen', `Must NOT route to image-gen for: ${prompt}`);
  }

  // Legitimate image-gen prompts must STILL trigger image-gen
  for (const prompt of [
    'Vẽ tranh phong cảnh Đà Lạt',
    'Generate an image of a golden retriever'
  ]) {
    const intent = analyzePromptIntent(prompt);
    assert.equal(intent.wantsImageGen, true, `Expected image-gen for: ${prompt}`);
    const strat = selectSmartComputeStrategy({ instruction: prompt, roster, aiPool: mockPool });
    assert.equal(strat.leadAi?.engine, 'image-gen', `Expected route to image-gen for: ${prompt}`);
  }
});

test('classifySubtaskType does not misclassify shell/ComfyUI download subtasks as media_gen', async () => {
  const { classifySubtaskType } = await import('../src/swarm-self-heal.mjs');
  assert.equal(
    classifySubtaskType({
      title: 'Tải model tạo ảnh cho ComfyUI',
      engine: 'shell',
      instruction: 'wget https://example.com/model.safetensors'
    }),
    'shell_command'
  );
  assert.equal(
    classifySubtaskType({
      title: 'Tạo ảnh minh họa sản phẩm',
      engine: 'local-ai',
      instruction: 'Vẽ ảnh nền cho banner'
    }),
    'media_gen'
  );
});

test('Environment config & UI wiring files are present and valid', () => {
  const envJsonPath = path.join(ROOT_DIR, '.agents/environment.json');
  const envScriptPath = path.join(ROOT_DIR, 'scripts/env-setup.sh');
  assert.ok(fs.existsSync(envJsonPath), '.agents/environment.json exists');
  assert.ok(fs.existsSync(envScriptPath), 'scripts/env-setup.sh exists');

  const envManifest = JSON.parse(fs.readFileSync(envJsonPath, 'utf8'));
  assert.equal(envManifest.setupScript, 'scripts/env-setup.sh');
  assert.ok(Array.isArray(envManifest.ports) && envManifest.ports.includes(48788));

  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  assert.match(html, /id="aipool-imagegen-card"/);
  assert.match(html, /id="aipool-android-gemini-card"/);
  assert.match(appJs, /API dùng chung từ Hub/);
  assert.match(appJs, /\/api\/ai-pool\/generate-image/);
  assert.match(appJs, /\/api\/android\/gemini-worker\/run/);
  assert.match(chatJs, /md-img-wrap/);
  assert.match(serverJs, /\/api\/ai-pool\/generate-image/);
  assert.match(serverJs, /\/api\/ai-pool\/image-gen/);
  assert.match(serverJs, /\/api\/android\/gemini-worker\/run/);
});
