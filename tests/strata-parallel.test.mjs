import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-strata-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const {
  getOllamaDetails,
  getStrataDetails,
  getStrataCandidateUrls,
  getStrataLocalApiKey,
  benchmarkLocalEngines,
  stopLocalOllama,
  stopLocalStrata,
  switchLocalAiRuntime
} = await import('../src/ai-models.mjs');
const { AiPoolManager } = await import('../src/ai-pool.mjs');
const {
  analyzePromptIntent,
  compareLocalEnginesSpeed,
  selectSmartComputeStrategy
} = await import('../src/autonomous-router.mjs');
const { ActivityMatrix, buildNodeAiServices } = await import('../src/activity-matrix.mjs');
const { buildAiRoster } = await import('../src/swarm.mjs');
const { getEssentialSoftwareCatalog } = await import('../src/machine-setup.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('Parallel Ollama (:11434 mock) + Strata (:11435 mock) detection, independent Pool registration, and speed tracking', async () => {
  const ollamaServer = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen4:35b-a3b', size: 18e9 }] }));
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen4:35b-a3b', size_vram: 10e9, context_length: 32768 }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  let strataChatCalls = 0;
  const strataServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'qwen3-moe-30b', owned_by: 'strata' },
          { id: 'deepseek-r1-distill', owned_by: 'strata' }
        ]
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      strataChatCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Trả lời siêu tốc từ Strata AI!' } }],
        usage: { total_tokens: 150 }
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => ollamaServer.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => strataServer.listen(0, '127.0.0.1', resolve));
  const ollamaUrl = `http://127.0.0.1:${ollamaServer.address().port}`;
  const strataUrl = `http://127.0.0.1:${strataServer.address().port}`;

  try {
    assert.deepEqual(getStrataCandidateUrls(strataUrl), [strataUrl]);

    const [ollama, strata, bench] = await Promise.all([
      getOllamaDetails(ollamaUrl),
      getStrataDetails(strataUrl),
      benchmarkLocalEngines({ ollamaUrl, strataUrl })
    ]);

    assert.equal(ollama.available, true);
    assert.equal(ollama.models[0].name, 'qwen4:35b-a3b');
    assert.equal(strata.available, true);
    assert.equal(strata.apiBaseUrl, `${strataUrl}/v1`);
    assert.equal(strata.models.length, 2);
    assert.equal(strata.activeModel, 'qwen3-moe-30b');
    assert.ok(strata.latencyMs >= 1);
    assert.equal(bench.ollama.available, true);
    assert.equal(bench.strata.available, true);
    assert.ok(['strata', 'ollama'].includes(bench.fasterEngine));

    // Register Strata AI as an independent keyless provider in AiPoolManager
    const pool = new AiPoolManager();
    const reg = pool.syncStrataProvider(strata, { nodeId: 'node-3080', shareWithMesh: true });
    assert.ok(reg);
    assert.equal(reg.provider, 'strata');
    assert.equal(reg.name, 'Strata AI');
    assert.equal(reg.baseUrl, `${strataUrl}/v1`);
    assert.equal(reg.model, 'qwen3-moe-30b');

    const callOut = await pool.callExternalApi({
      preferredProvider: 'strata',
      prompt: 'Xin chào Strata AI',
      workerNodeId: 'node-3080'
    });
    assert.equal(callOut.ok, true);
    assert.equal(callOut.provider, 'strata');
    assert.equal(callOut.reply, 'Trả lời siêu tốc từ Strata AI!');
    assert.equal(strataChatCalls, 1);

    const summary = pool.getMeshSummary();
    assert.ok(summary.activeApiCount >= 1);
    assert.ok(summary.sharedApiCount >= 1);
    const pubStrata = pool.getPublicState().apiProviders.find((p) => p.id === 'prov-strata-local');
    assert.ok(pubStrata.avgLatencyMs >= 1);
    assert.ok(pubStrata.tokensPerSec > 0);
  } finally {
    await Promise.all([
      new Promise((resolve) => ollamaServer.close(resolve)),
      new Promise((resolve) => strataServer.close(resolve))
    ]);
  }
});

test('Autonomous router compares Ollama vs Strata speed and rotates cleanly without breaking Ollama-only mode', () => {
  const parallelNode = {
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    isSelf: true,
    platform: 'linux',
    deviceType: 'desktop',
    ollamaAvailable: true,
    busy: false,
    vramGb: 10,
    ramGb: 32,
    activeModel: 'qwen4:35b-a3b',
    models: ['qwen4:35b-a3b'],
    strataAvailable: true,
    strataModels: ['qwen3-moe-30b'],
    strataLatencyMs: 12,
    latencyMs: 60,
    clis: ['agy', 'opencode']
  };

  const cmpFaster = compareLocalEnginesSpeed({
    ollamaNode: parallelNode,
    strataInfo: { available: true, latencyMs: 12 }
  });
  assert.equal(cmpFaster.preferred, 'strata');

  const cmpBusy = compareLocalEnginesSpeed({
    ollamaNode: { ...parallelNode, busy: true, latencyMs: 10 },
    strataInfo: { available: true, latencyMs: 50 }
  });
  assert.equal(cmpBusy.preferred, 'strata');

  const mockPool = {
    getPublicState: () => ({
      rotation: { preferExternalApiOverLocal: false, autoEscalateLocalToApi: true, rotateWithWebAi: true },
      apiProviders: [
        { id: 'prov-strata-local', provider: 'strata', name: 'Strata AI', model: 'qwen3-moe-30b', enabled: true, hasKey: false, inCooldown: false, avgLatencyMs: 12, tokensPerSec: 85 }
      ],
      cliAccounts: [],
      webAiChannels: []
    }),
    buildCliQuotaGraph: () => ({ items: [] })
  };

  const explicitIntent = analyzePromptIntent('Dùng Strata AI viết script kiểm tra hệ thống');
  assert.equal(explicitIntent.wantsStrata, true);
  const stratExplicit = selectSmartComputeStrategy({
    instruction: 'Dùng Strata AI viết script kiểm tra hệ thống',
    roster: [parallelNode],
    aiPool: mockPool
  });
  assert.equal(stratExplicit.leadAi.engine, 'strata');
  assert.equal(stratExplicit.leadAi.nodeId, 'node-3080');

  const stratAutoFast = selectSmartComputeStrategy({
    instruction: 'Giải thích ngắn gọn event loop trong Node.js',
    roster: [parallelNode],
    aiPool: mockPool
  });
  assert.equal(stratAutoFast.leadAi.engine, 'strata');
});

test('Peer node (tun-ubun-3080) syncs Ollama + Strata AI + CLIs to Host ActivityMatrix, Swarm Roster & Topology', () => {
  const matrix = new ActivityMatrix();
  const nodes = [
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
      ollama: {
        available: true,
        models: [{ name: 'qwen4:35b-a3b' }],
        loadedModels: [{ name: 'qwen4:35b-a3b', vramGb: 8.2 }]
      },
      strata: {
        available: true,
        baseUrl: 'http://192.168.1.50:11435',
        apiBaseUrl: 'http://192.168.1.50:11435/v1',
        models: [{ name: 'qwen3-moe-30b' }],
        activeModel: 'qwen3-moe-30b',
        latencyMs: 9
      },
      agents: {
        agy: { id: 'agy', available: true, version: '1.2.0' },
        claude: { id: 'claude', available: true, version: '1.0.5' }
      },
      clis: ['agy', 'claude', 'opencode']
    }
  ];

  const snap = matrix.getSnapshot(nodes, { apiProviders: [], webAiChannels: [], cliAccounts: [], nodeAssignmentsMap: {} });
  const peer3080 = snap.nodes.find((n) => n.nodeId === 'node-3080');
  assert.ok(peer3080);
  assert.equal(peer3080.strataAvailable, true);
  assert.deepEqual(peer3080.strataModels, ['qwen3-moe-30b']);
  assert.ok(peer3080.clis.includes('agy'));
  assert.ok(peer3080.clis.includes('claude'));
  assert.ok(peer3080.clis.includes('opencode'));

  const svcIds = new Set(peer3080.aiServices.map((s) => s.id));
  assert.ok(svcIds.has('local-ai'), '3080 exposes Local AI (Ollama)');
  assert.ok(svcIds.has('strata-ai'), '3080 exposes Strata AI');
  assert.ok(svcIds.has('agy'), '3080 exposes agy CLI');
  assert.ok(svcIds.has('claude'), '3080 exposes claude CLI');
  assert.ok(svcIds.has('opencode'), '3080 exposes opencode CLI');

  const roster = buildAiRoster(nodes);
  const r3080 = roster.find((r) => r.nodeId === 'node-3080');
  assert.equal(r3080.strataAvailable, true);
  assert.ok(r3080.engines.includes('local-ai'));
  assert.ok(r3080.engines.includes('strata'));
  assert.ok(r3080.clis.includes('opencode'));

  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');
  assert.match(topoJs, /strata-ai/);
  assert.match(topoJs, /Strata AI/);
});

test('scripts/setup-strata.sh exists, passes bash -n, configures port 11435 with --access lan, and supports --check', () => {
  const scriptPath = path.join(ROOT_DIR, 'scripts/setup-strata.sh');
  assert.ok(fs.existsSync(scriptPath));
  const content = fs.readFileSync(scriptPath, 'utf8');
  assert.match(content, /https:\/\/github\.com\/Niko1221\/Strata\/releases\/latest\/download\/install\.sh/);
  assert.match(content, /11435/);
  assert.match(content, /--access/);
  execFileSync('bash', ['-n', scriptPath]);
  const out = execFileSync('bash', [scriptPath, '--check'], { encoding: 'utf8' });
  assert.match(out, /11435/);
});

test('User can choose preferredLocalEngine (ollama vs strata vs auto) and Home UI/installer exposes 1-click Strata install & switcher', () => {
  const dualNode = {
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    isSelf: true,
    platform: 'linux',
    deviceType: 'desktop',
    ollamaAvailable: true,
    busy: false,
    vramGb: 10,
    ramGb: 32,
    activeModel: 'qwen4:35b-a3b',
    models: ['qwen4:35b-a3b'],
    strataAvailable: true,
    strataModels: ['qwen3-moe-30b'],
    strataLatencyMs: 10,
    latencyMs: 60,
    clis: []
  };

  const mockPool = {
    getPublicState: () => ({
      rotation: { preferExternalApiOverLocal: false, autoEscalateLocalToApi: true, rotateWithWebAi: true },
      apiProviders: [
        { id: 'prov-strata-local', provider: 'strata', name: 'Strata AI', model: 'qwen3-moe-30b', enabled: true, hasKey: false, inCooldown: false, avgLatencyMs: 10, tokensPerSec: 90 }
      ],
      cliAccounts: [],
      webAiChannels: []
    }),
    buildCliQuotaGraph: () => ({ items: [] })
  };

  // Explicit Ollama preference overrides Strata speed advantage
  const cmpPreferOllama = compareLocalEnginesSpeed({
    ollamaNode: { ...dualNode, preferredLocalEngine: 'ollama' },
    strataInfo: { available: true, latencyMs: 10 },
    preferredEngine: 'ollama'
  });
  assert.equal(cmpPreferOllama.preferred, 'ollama');

  const stratPreferOllama = selectSmartComputeStrategy({
    instruction: 'Viết hàm kiểm tra số nguyên tố bằng Python',
    roster: [{ ...dualNode, preferredLocalEngine: 'ollama' }],
    aiPool: mockPool
  });
  assert.equal(stratPreferOllama.leadAi.engine, 'local-ai');

  // Explicit Strata preference picks Strata even if Ollama has faster latency
  const stratPreferStrata = selectSmartComputeStrategy({
    instruction: 'Viết hàm kiểm tra số nguyên tố bằng Python',
    roster: [{ ...dualNode, preferredLocalEngine: 'strata', latencyMs: 5, strataLatencyMs: 40 }],
    aiPool: mockPool
  });
  assert.equal(stratPreferStrata.leadAi.engine, 'strata');

  // Software catalog includes Strata across Linux and Windows
  const linuxCat = getEssentialSoftwareCatalog('linux');
  const winCat = getEssentialSoftwareCatalog('win32');
  assert.ok(linuxCat.some((x) => x.id === 'strata'));
  assert.ok(winCat.some((x) => x.id === 'strata'));

  // Home detail UI & server control routes are wired
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  assert.match(html, /id="home-detail-engine-bar"/);
  assert.match(html, /id="btn-detail-install-strata"/);
  assert.match(html, /data-local-engine="ollama"/);
  assert.match(html, /data-local-engine="strata"/);

  assert.match(appJs, /setNodeLocalEngine/);
  assert.match(appJs, /installStrataOnNode/);
  assert.match(appJs, /startStrataOnNode/);
  assert.match(appJs, /\/api\/ai-control\/set-local-engine/);
  assert.match(appJs, /\/api\/ai-control\/start-strata/);

  assert.match(serverJs, /'\/api\/ai-control\/set-local-engine'/);
  assert.match(serverJs, /'\/api\/ai-control\/start-strata'/);
  assert.match(serverJs, /'\/api\/peer-ai\/set-local-engine'/);
  assert.match(serverJs, /'\/api\/peer-ai\/start-strata'/);

  // Swapped order: Strata appears before Ollama in engine switcher & swap button exists
  assert.equal(typeof stopLocalOllama, 'function');
  assert.equal(typeof getStrataLocalApiKey, 'function');
  assert.equal(typeof stopLocalStrata, 'function');
  assert.equal(typeof switchLocalAiRuntime, 'function');
  const strataBtnPos = html.indexOf('data-local-engine="strata"');
  const ollamaBtnPos = html.indexOf('data-local-engine="ollama"');
  assert.ok(strataBtnPos > 0 && ollamaBtnPos > 0 && strataBtnPos < ollamaBtnPos, 'Strata button is placed before Ollama button in UI');
  assert.match(html, /id="btn-detail-swap-engine"/);

  // Exclusive mode: preferredLocalEngine='strata' overrides legacy leadAi='local-ai' & lights up strata-ai in ActivityMatrix
  const stratOverride = selectSmartComputeStrategy({
    instruction: 'Xin chào',
    roster: [{ ...dualNode, preferredLocalEngine: 'strata' }],
    aiPool: mockPool,
    preferredLead: { nodeId: 'node-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' }
  });
  assert.equal(stratOverride.leadAi.engine, 'strata');

  const mtx = new ActivityMatrix();
  const snapExclusive = mtx.getSnapshot([
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      preferredLocalEngine: 'strata',
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }], loadedModels: [] },
      strata: { available: true, models: [{ name: 'Qwen3.8-Flash-Next' }], activeModel: 'Qwen3.8-Flash-Next' },
      agents: {}
    }
  ]);
  const n3080 = snapExclusive.nodes[0];
  assert.equal(n3080.activeEngine, 'strata');
  assert.equal(n3080.aiServices.find((s) => s.id === 'strata-ai')?.active, true);
  assert.equal(n3080.aiServices.find((s) => s.id === 'local-ai')?.active, false);

  // setup-strata.sh uses Type=oneshot + RemainAfterExit=yes + --no-tui (never Type=simple + Restart=always loop)
  const setupSh = fs.readFileSync(path.join(ROOT_DIR, 'scripts/setup-strata.sh'), 'utf8');
  assert.match(setupSh, /Type=oneshot/);
  assert.match(setupSh, /RemainAfterExit=yes/);
  assert.match(setupSh, /--no-tui/);
  assert.doesNotMatch(setupSh, /Restart=always/);
});

test('Topology inspector exposes running task info, emergency-stop button, and ActivityMatrix.endFlowsForNode stops node flows selectively', () => {
  const mtx = new ActivityMatrix();
  const f3080 = mtx.beginFlow({
    fromNodeId: 'node-hub',
    fromNodeName: 'Hub',
    toNodeId: 'node-3080',
    toNodeName: 'tun-ubun-3080',
    actionLabel: 'Chat Strata',
    detail: 'Đang trả lời user'
  });
  const fOther = mtx.beginFlow({
    fromNodeId: 'node-hub',
    fromNodeName: 'Hub',
    toNodeId: 'node-pc',
    toNodeName: 'Tung-PC',
    actionLabel: 'Chat PC',
    detail: 'Giữ nguyên'
  });

  const snapBefore = mtx.getSnapshot([], null, {
    activeJobs: [{ id: 'job-1', status: 'running', prompt: 'Viết code', leadNodeId: 'node-3080', subtasks: [] }]
  });
  assert.equal(snapBefore.activeCount, 2);
  assert.equal(snapBefore.activeJobs.length, 1);
  assert.equal(snapBefore.activeJobs[0].id, 'job-1');

  const ended = mtx.endFlowsForNode('node-3080');
  assert.deepEqual(ended, [f3080]);
  const snapAfter = mtx.getSnapshot([]);
  assert.equal(snapAfter.activeCount, 1);
  assert.equal(snapAfter.flows.find((f) => f.id === fOther)?.status, 'running');
  assert.equal(snapAfter.flows.find((f) => f.id === f3080)?.status, 'cancelled');

  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  assert.match(topoJs, /topo-insp-task-box/);
  assert.match(topoJs, /data-topo-act="emergency-stop"/);
  assert.match(topoJs, /data-topo-edge-target/);
  assert.match(appJs, /emergencyStopAndCleanNode/);
  assert.match(appJs, /\/api\/ai-control\/emergency-stop/);
  assert.match(serverJs, /'\/api\/ai-control\/emergency-stop'/);
  assert.match(serverJs, /'\/api\/peer-ai\/emergency-stop'/);
});

test('Strata stays visible in ActivityMatrix when stopped/starting and startLocalStrata uses non-blocking systemd + ActiveState probe', () => {
  const aiModelsJs = fs.readFileSync(path.join(ROOT_DIR, 'src/ai-models.mjs'), 'utf8');
  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');

  assert.match(aiModelsJs, /show', '-p', 'ActiveState', '--value', 'strata'/);
  assert.match(aiModelsJs, /'start', '--no-block', 'strata'/);
  assert.match(topoJs, /data-topo-act="start-strata"/);

  const mtx = new ActivityMatrix();
  const snapStopped = mtx.getSnapshot([
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      preferredLocalEngine: 'strata',
      ollama: { available: false, models: [], loadedModels: [] },
      strata: { available: false, installed: true, starting: false, models: [] },
      agents: {}
    }
  ]);
  const stoppedSvc = snapStopped.nodes[0]?.aiServices?.find((s) => s.id === 'strata-ai');
  assert.ok(stoppedSvc, 'strata-ai chip remains visible when stopped');
  assert.equal(stoppedSvc.status, 'stopped');

  const snapStarting = mtx.getSnapshot([
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      preferredLocalEngine: 'strata',
      ollama: { available: false, models: [], loadedModels: [] },
      strata: { available: false, installed: true, starting: true, statusDetail: 'Loading model...', models: [] },
      agents: {}
    }
  ]);
  const startingSvc = snapStarting.nodes[0]?.aiServices?.find((s) => s.id === 'strata-ai');
  assert.ok(startingSvc, 'strata-ai chip shows starting state');
  assert.equal(startingSvc.status, 'starting');
});

test('Strata optional idle auto-sleep (default 24/24 off) is wired in server, Home UI, and Topology', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');

  assert.match(serverJs, /'\/api\/ai-control\/set-strata-idle'/);
  assert.match(serverJs, /'\/api\/peer-ai\/set-strata-idle'/);
  assert.match(serverJs, /checkStrataIdleAutoStop/);
  assert.match(serverJs, /strataIdleAutoStopMin/);

  assert.match(html, /id="btn-detail-strata-auto-sleep"/);
  assert.match(appJs, /toggleStrataIdleAutoStop/);
  assert.match(appJs, /\/api\/ai-control\/set-strata-idle/);
  assert.match(topoJs, /data-topo-act="toggle-strata-idle"/);
});
