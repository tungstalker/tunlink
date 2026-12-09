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

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-multi-ai-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const { AiPoolManager, WEB_AI_PRESETS, computeCliQuotaGraph } = await import('../src/ai-pool.mjs');
const {
  analyzePromptIntent,
  assessTaskHeaviness,
  isLocalAiFailureOrInadequate,
  selectSmartComputeStrategy
} = await import('../src/autonomous-router.mjs');
const { ActivityMatrix, buildNodeAiServices } = await import('../src/activity-matrix.mjs');
const { SwarmOrchestrator } = await import('../src/swarm.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('AiPoolManager supports Web AI channels CRUD, persistence, round-robin rotation, HTTP bridge, and enriched mesh summary', async () => {
  assert.ok(WEB_AI_PRESETS['gemini-web']);
  assert.ok(WEB_AI_PRESETS['aistudio-web']);
  assert.ok(WEB_AI_PRESETS['chatgpt-web']);
  assert.ok(WEB_AI_PRESETS['claude-web']);

  // Start a local mock OpenAI-compatible bridge server to verify bridge mode & testWebAiChannel
  let bridgeCalls = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gemini-web-bridge' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      bridgeCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Phản hồi từ Gemini Bản Web Bridge!' } }]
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
    const ch1 = pool.upsertWebAiChannel({
      preset: 'gemini-web',
      name: 'Gemini Web Bridge',
      url: 'https://gemini.google.com/app',
      bridgeEndpoint: `http://127.0.0.1:${port}/v1`,
      bridgeModel: 'gemini-web-bridge'
    });
    const ch2 = pool.upsertWebAiChannel({
      preset: 'claude-web',
      name: 'Claude Web',
      url: 'https://claude.ai/new'
    });

    assert.equal(ch1.hasBridge, true);
    assert.equal(ch2.hasBridge, false);

    // Test verification on bridge channel
    const testRes = await pool.testWebAiChannel(ch1.id);
    assert.equal(testRes.ok, true);
    assert.equal(testRes.verified, true);

    // Round-robin selection alternates across ch1 and ch2
    const pick1 = pool.selectNextWebAiChannel();
    const pick2 = pool.selectNextWebAiChannel();
    assert.notEqual(pick1.id, pick2.id);

    // Bridge call
    const bridgeOut = await pool.callWebAiChannel({
      channelId: ch1.id,
      prompt: 'Xin chào bản web'
    });
    assert.equal(bridgeOut.ok, true);
    assert.equal(bridgeOut.mode, 'bridge');
    assert.equal(bridgeOut.reply, 'Phản hồi từ Gemini Bản Web Bridge!');
    assert.equal(bridgeCalls, 1);

    // Handoff call (clipboard + openUrl)
    let openedUrl = '';
    let copiedText = '';
    const handoffOut = await pool.callWebAiChannel({
      channelId: ch2.id,
      prompt: 'Phân tích kiến trúc hệ thống',
      openUrlFn: async (u) => { openedUrl = u; },
      setClipboardFn: async (t) => { copiedText = t; }
    });
    assert.equal(handoffOut.ok, true);
    assert.equal(handoffOut.mode, 'web-handoff');
    assert.equal(openedUrl, 'https://claude.ai/new');
    assert.equal(copiedText, 'Phân tích kiến trúc hệ thống');

    // Enriched mesh summary + quota graph
    pool.upsertApiProvider({
      provider: 'gemini',
      name: 'Gemini API #1',
      model: 'gemini-2.5-flash',
      apiKey: 'AIzaTestMockKey123456',
      shareWithMesh: true
    });
    const summary = pool.getMeshSummary();
    assert.equal(summary.activeWebAiCount, 2);
    assert.equal(summary.webAiChannels.length, 2);
    assert.equal(summary.activeApiCount, 1);
    assert.equal(summary.configuredApis.length, 1);

    const graph = pool.buildCliQuotaGraph({ nodes: [] });
    const webItem = graph.items.find((x) => x.id === 'web-ai');
    assert.ok(webItem, 'Quota graph exposes web-ai item');
    assert.equal(webItem.installed, true);
    assert.equal(webItem.accountCount, 2);

    // Persistence check across reload
    const poolReloaded = new AiPoolManager();
    const pubReloaded = poolReloaded.getPublicState();
    assert.equal(pubReloaded.webAiChannels.length, 2);
    assert.equal(pubReloaded.rotation.autoEscalateLocalToApi, true);

    poolReloaded.deleteWebAiChannel(ch2.id);
    assert.equal(poolReloaded.getPublicState().webAiChannels.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('assessTaskHeaviness, isLocalAiFailureOrInadequate & selectSmartComputeStrategy handle heavy escalation and explicit tools', () => {
  const weakLocalRoster = [
    {
      nodeId: 'n-weak',
      nodeName: 'Mini-PC',
      isSelf: true,
      platform: 'win32',
      deviceType: 'desktop',
      ollamaAvailable: true,
      vramGb: 4,
      ramGb: 8,
      activeModel: 'qwen2.5:3b',
      models: ['qwen2.5:3b'],
      clis: ['agy', 'opencode', 'claude', 'gemini'],
      engines: ['local-ai', 'external-api', 'web-ai', 'auto-rotate', 'agy', 'opencode', 'claude', 'gemini']
    }
  ];

  const strongLocalRoster = [
    {
      nodeId: 'n-strong',
      nodeName: 'Workstation-GPU',
      isSelf: true,
      platform: 'linux',
      deviceType: 'desktop',
      ollamaAvailable: true,
      vramGb: 16,
      ramGb: 64,
      activeModel: 'qwen2.5-coder:14b',
      models: ['qwen2.5-coder:14b'],
      clis: ['agy', 'opencode', 'claude', 'gemini'],
      engines: ['local-ai', 'external-api', 'web-ai', 'auto-rotate', 'agy', 'opencode', 'claude', 'gemini']
    }
  ];

  const mockPool = {
    getPublicState: () => ({
      rotation: { preferExternalApiOverLocal: false, autoEscalateLocalToApi: true, rotateWithWebAi: true },
      apiProviders: [{ id: 'api-gem', name: 'Gemini API', provider: 'gemini', model: 'gemini-2.5-pro', enabled: true, hasKey: true, inCooldown: false }],
      cliAccounts: [],
      webAiChannels: [{ id: 'w1', name: 'Google Gemini Web', url: 'https://gemini.google.com/app', enabled: true, verified: true, hasBridge: false }]
    }),
    buildCliQuotaGraph: () => ({
      items: [
        { id: 'agy', kind: 'cli', installed: true, status: 'healthy', remainingPct: 90 },
        { id: 'opencode', kind: 'cli', installed: true, status: 'healthy', remainingPct: 95 },
        { id: 'claude', kind: 'cli', installed: true, status: 'healthy', remainingPct: 80 },
        { id: 'gemini', kind: 'cli', installed: true, status: 'healthy', remainingPct: 85 }
      ]
    })
  };

  // 1. Weak Local GPU + heavy architecture/refactor prompt -> escalates to External API!
  const heavyArchPrompt = 'Hãy phân tích sâu kiến trúc và refactor toàn bộ dự án sang microservices với kiểm toán bảo mật chi tiết và thiết kế hệ thống phân tán.';
  const weakHeavy = assessTaskHeaviness(heavyArchPrompt, { localNode: weakLocalRoster[0] });
  assert.equal(weakHeavy.localCapability, 'weak');
  assert.equal(weakHeavy.exceedsLocalCapability, true);

  const stratHeavyWeak = selectSmartComputeStrategy({ instruction: heavyArchPrompt, roster: weakLocalRoster, aiPool: mockPool });
  assert.equal(stratHeavyWeak.leadAi.engine, 'external-api');

  // 2. Strong 16GB GPU + normal coding prompt -> stays on free Local AI!
  const normalCodingPrompt = 'Viết hàm parse JSON an toàn bằng Node.js và thêm unit test kiểm tra.';
  const strongNormal = assessTaskHeaviness(normalCodingPrompt, { localNode: strongLocalRoster[0] });
  assert.equal(strongNormal.localCapability, 'strong');
  assert.equal(strongNormal.exceedsLocalCapability, false);

  const stratStrongNormal = selectSmartComputeStrategy({ instruction: normalCodingPrompt, roster: strongLocalRoster, aiPool: mockPool });
  assert.equal(stratStrongNormal.leadAi.engine, 'local-ai');

  // 3. Vision task without local vision model -> escalates to External API!
  const visionPrompt = 'Hãy đọc ảnh chụp màn hình lỗi và phân tích OCR chi tiết.';
  const stratVision = selectSmartComputeStrategy({ instruction: visionPrompt, roster: strongLocalRoster, aiPool: mockPool });
  assert.equal(stratVision.heaviness.visionUnsupported, true);
  assert.equal(stratVision.leadAi.engine, 'external-api');

  // 4. Ultra-heavy prompt (>2400 chars) even on strong local GPU -> escalates to External API!
  const ultraHeavyPrompt = 'Phân tích toàn bộ codebase và đề xuất bản vá chi tiết. '.repeat(60);
  const stratUltra = selectSmartComputeStrategy({ instruction: ultraHeavyPrompt, roster: strongLocalRoster, aiPool: mockPool });
  assert.equal(stratUltra.leadAi.engine, 'external-api');

  // 5. Strict local privacy keeps it on Local AI even when heavy
  const stratPrivate = selectSmartComputeStrategy({
    instruction: `Dùng local ai nội bộ không gửi lên mạng: ${heavyArchPrompt}`,
    roster: weakLocalRoster,
    aiPool: mockPool
  });
  assert.equal(stratPrivate.leadAi.engine, 'local-ai');

  // 6. Explicit Web AI ("bản web") and explicit CLI ("Antigravity" / "OpenCode")
  const intentWeb = analyzePromptIntent('Mở Gemini bản web để hỏi đáp');
  assert.equal(intentWeb.wantsWebAi, true);
  const stratWeb = selectSmartComputeStrategy({ instruction: 'Dùng bản web Gemini Web xử lý giúp tôi', roster: strongLocalRoster, aiPool: mockPool });
  assert.equal(stratWeb.leadAi.engine, 'web-ai');

  const stratAgy = selectSmartComputeStrategy({ instruction: 'Dùng Antigravity kiểm tra codebase này', roster: strongLocalRoster, aiPool: mockPool });
  assert.equal(stratAgy.leadAi.engine, 'agy');

  const stratOc = selectSmartComputeStrategy({ instruction: 'Dùng OpenCode sửa file router', roster: strongLocalRoster, aiPool: mockPool });
  assert.equal(stratOc.leadAi.engine, 'opencode');

  // 7. isLocalAiFailureOrInadequate checks
  assert.equal(isLocalAiFailureOrInadequate('', null).inadequate, true);
  assert.equal(isLocalAiFailureOrInadequate('x', new Error('timeout')).inadequate, true);
  assert.equal(isLocalAiFailureOrInadequate('abc\n⚠️ *(Local AI dừng vì hết ngữ cảnh/num_ctx)*').inadequate, true);
  assert.equal(isLocalAiFailureOrInadequate('Xin lỗi, tôi không thể thực hiện tác vụ này vì vượt quá giới hạn ngữ cảnh.').inadequate, true);
  assert.equal(isLocalAiFailureOrInadequate('Đây là câu trả lời đầy đủ và chính xác.').inadequate, false);
});

test('SwarmOrchestrator automatically escalates Direct Chat from failed Local AI to External API', async () => {
  const swDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-esc-'));
  try {
    const pool = new AiPoolManager();
    const orch = new SwarmOrchestrator({
      dataDir: swDir,
      getConfig: () => ({
        nodeId: 'node-local',
        nodeName: 'Tung-PC',
        ollamaUrl: 'http://127.0.0.1:11434',
        activeModel: 'qwen2.5:3b'
      }),
      getLinkedNodes: async () => [{
        nodeId: 'node-local',
        nodeName: 'Tung-PC',
        isSelf: true,
        online: true,
        platform: 'win32',
        deviceType: 'desktop',
        gpu: { name: 'RTX 3080', vramGb: 12 },
        ram: { totalGb: 32 },
        ollama: { available: true, models: [{ name: 'qwen2.5:14b' }], loadedModels: [{ name: 'qwen2.5:14b' }] },
        agents: {},
        aiPoolSummary: { sharedApiCount: 1, activeApiCount: 1 }
      }],
      resolveTarget: () => ({ isSelf: true, node: { nodeId: 'node-local', nodeName: 'Tung-PC', online: true } }),
      peerAuthHeaders: () => ({}),
      aiPool: pool,
      callMeshExternalApi: async () => ({
        servedByNodeId: 'node-local',
        servedByNodeName: 'Tung-PC',
        providerName: 'Gemini API',
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        reply: 'Kết quả giải quyết thành công từ Gemini External API!',
        estTokens: 120
      })
    });

    // Stub callNodeAi so local-ai fails while external-api succeeds via callMeshExternalApi
    const origCallNodeAi = orch.callNodeAi.bind(orch);
    orch.callNodeAi = async (args) => {
      if (args.engine === 'local-ai') {
        throw new Error('Ollama CUDA out of memory');
      }
      return origCallNodeAi(args);
    };

    const { job } = await orch.submitChatRequest({
      text: 'Giải thích ngắn gọn cách hoạt động của TCP handshake',
      mode: 'direct',
      leadAi: { nodeId: 'node-local', engine: 'local-ai', model: 'qwen2.5:14b' }
    });

    // Wait briefly for async execution
    let finished = null;
    for (let i = 0; i < 40; i++) {
      finished = orch.getJob(job.id);
      if (finished && finished.status !== 'running' && finished.status !== 'planning') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(finished.status, 'done');
    assert.ok(finished.escalatedFrom, 'Should record escalatedFrom metadata');
    assert.equal(finished.escalatedFrom.engine, 'local-ai');
    assert.match(finished.finalSummary, /External API/);
    assert.match(finished.finalSummary, /Kết quả giải quyết thành công từ Gemini External API!/);
  } finally {
    try { fs.rmSync(swDir, { recursive: true, force: true }); } catch {}
  }
});

test('ActivityMatrix & buildNodeAiServices expose Local AI, CLIs, External APIs, Web AI, and Ecosystem software around each machine', () => {
  const matrix = new ActivityMatrix();
  const nodes = [
    {
      nodeId: 'n-hub',
      nodeName: 'Tung-Main',
      isSelf: true,
      online: true,
      platform: 'win32',
      gpu: { name: 'RTX 4090', vramGb: 24 },
      ram: { totalGb: 64 },
      ollama: {
        available: true,
        models: [{ name: 'qwen2.5-coder:14b' }],
        loadedModels: [{ name: 'qwen2.5-coder:14b', vramGb: 9.5 }]
      },
      agents: {
        agy: { id: 'agy', available: true, version: '1.2.0' },
        opencode: { id: 'opencode', available: true, version: '0.3.1' },
        claude: { id: 'claude', available: true, version: '1.0.5' },
        gemini: { id: 'gemini', available: true, version: '0.4.0' }
      }
    }
  ];

  const aiPoolPublic = {
    apiProviders: [
      { id: 'p1', provider: 'gemini', name: 'Gemini API', model: 'gemini-2.5-pro', enabled: true, hasKey: true, inCooldown: false, verified: true, shareWithMesh: true },
      { id: 'p2', provider: 'openrouter', name: 'OpenRouter', model: 'deepseek-chat', enabled: true, hasKey: true, inCooldown: true, assignedNodeId: 'n-hub' }
    ],
    webAiChannels: [
      { id: 'w1', preset: 'gemini-web', name: 'Google Gemini Web', icon: '✨', url: 'https://gemini.google.com/app', enabled: true, verified: true, shareWithMesh: true }
    ],
    cliAccounts: [
      { id: 'a1', engine: 'agy', enabled: true, hasSessionFiles: true, platforms: { agy: true } }
    ],
    nodeAssignmentsMap: {
      'n-hub': { nodeId: 'n-hub', effectiveCli: 'agy', accountEmail: 'tung@gmail.com' }
    }
  };
  const ecosystemState = {
    builtins: [
      { id: 'nod', name: 'NOD AI Desktop', icon: '🧠', installed: true, running: true },
      { id: 'unsloth', name: 'Unsloth Studio', icon: '🦥', installed: true, running: false }
    ]
  };

  const flowId = matrix.beginFlow({
    fromNodeId: 'n-hub',
    fromNodeName: 'Tung-Main',
    toNodeId: '__external_api__',
    toNodeName: 'External API Cloud',
    actionType: 'api-call',
    engine: 'external-api',
    model: 'Gemini API: gemini-2.5-pro'
  });

  const snap = matrix.getSnapshot(nodes, aiPoolPublic, { ecosystemState });
  const hubNode = snap.nodes.find((n) => n.nodeId === 'n-hub');
  assert.ok(hubNode);
  assert.ok(Array.isArray(hubNode.aiServices));

  const byId = new Map(hubNode.aiServices.map((s) => [s.id, s]));
  assert.equal(byId.get('local-ai')?.status, 'active');
  assert.equal(byId.get('api:gemini')?.status, 'active');
  assert.equal(byId.get('api:gemini')?.verified, true);
  assert.equal(byId.get('api:openrouter')?.status, 'cooldown');
  assert.equal(byId.get('agy')?.configured, true);
  assert.equal(byId.get('opencode')?.configured, true);
  assert.equal(byId.get('claude')?.configured, true);
  assert.equal(byId.get('gemini')?.configured, true);
  assert.equal(byId.get('web:w1')?.configured, true);
  assert.equal(byId.get('web:w1')?.verified, true);
  assert.equal(byId.get('sw:nod')?.status, 'active');
  assert.equal(byId.get('sw:unsloth')?.status, 'configured');

  matrix.endFlow(flowId, { status: 'done' });
  const standalone = buildNodeAiServices(nodes[0], { aiPoolPublic, ecosystemState });
  assert.ok(standalone.length >= 9);
});

test('Homepage & API Pool frontend files wire aiServices, .hmc-ai-stack, Web AI channels, and heavy-task escalation controls', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  assert.match(html, /id="aipool-webai-card"/);
  assert.match(html, /id="ap-rot-auto-escalate"/);
  assert.match(html, /id="ap-rot-web-ai"/);
  assert.match(html, /id="home-detail-ai-stack"/);

  assert.match(appJs, /renderMachineAiStackHtml/);
  assert.match(appJs, /hmc-ai-stack/);
  assert.match(appJs, /\/api\/ai-pool\/web-channels/);
  assert.match(appJs, /autoEscalateLocalToApi/);

  assert.match(topoJs, /aiServices/);
  assert.match(topoJs, /topo-icon-api/);
  assert.match(topoJs, /topo-icon-web/);
  assert.match(topoJs, /topo-icon-software/);

  assert.match(serverJs, /'\/api\/ai-pool\/web-channels'/);
  assert.match(serverJs, /pathname\.startsWith\('\/api\/ai-pool\/web-channels\/'\)/);
});
