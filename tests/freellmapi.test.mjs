import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-aipool-'));
process.env.TUNLINK_DATA_DIR = TEST_DATA_DIR;

const {
  AiPoolManager,
  computeNodeAccountHealth,
  formatCompactAiError,
  isMissingCliBinaryError
} = await import('../src/ai-pool.mjs');
const {
  FreeLlmApiManager,
  FREELMAPI_PLAYBOOKS,
  extractProviderKeysFromText,
  mapAiPoolProviderToFreeLlmApi,
  extractSetupCodeFromLogs
} = await import('../src/freellmapi.mjs');
const { isAllowedGatewayApiPath, isAllowedPortalSlotApiPath } = await import('../src/slots.mjs');

test.after(() => {
  try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch {}
});

test('extractProviderKeysFromText extracts and deduplicates known provider API keys', () => {
  const fakeGoogle = 'AIza' + 'SyD4xExampleKey'.padEnd(39, '0');
  const fakeGroq = 'gsk_' + 'a'.repeat(44);
  const fakeCerebras = 'csk-' + 'b'.repeat(34);
  const fakeOpenRouter = 'sk-or-' + 'v1-' + '0123456789abcdef'.repeat(4);
  const fakeHf = 'hf_' + 'AbCdEf'.repeat(6);
  const fakeNvidia = 'nvapi-' + 'c'.repeat(44);
  const sampleText = [
    `Google Key: ${fakeGoogle}`,
    `Duplicate: ${fakeGoogle}`,
    `Groq: ${fakeGroq}`,
    `Cerebras: ${fakeCerebras}`,
    `OpenRouter: ${fakeOpenRouter}`,
    `HuggingFace: ${fakeHf}`,
    `NVIDIA: ${fakeNvidia}`
  ].join('\n');

  const keys = extractProviderKeysFromText(sampleText);
  assert.equal(keys.length, 6);
  assert.deepEqual(
    keys.map((k) => k.platform),
    ['google', 'groq', 'cerebras', 'openrouter', 'huggingface', 'nvidia']
  );

  const mistralKeys = extractProviderKeysFromText('Your API key: AbCdEfGhIjKlMnOpQrStUvWxYz123456', 'mistral');
  assert.equal(mistralKeys.length, 1);
  assert.equal(mistralKeys[0].platform, 'mistral');
});

test('mapAiPoolProviderToFreeLlmApi & FREELMAPI_PLAYBOOKS cover 18 upstream FreeLLMAPI providers', () => {
  assert.ok(FREELMAPI_PLAYBOOKS.length >= 18);
  for (const slug of ['google', 'groq', 'cerebras', 'openrouter', 'mistral', 'huggingface', 'nvidia', 'sambanova', 'cohere', 'cloudflare', 'zhipu', 'opencode', 'siliconflow', 'sealion', 'routeway', 'requesty', 'bazaarlink', 'tavily']) {
    assert.ok(FREELMAPI_PLAYBOOKS.some((p) => p.platform === slug), `Missing playbook: ${slug}`);
  }
  assert.equal(mapAiPoolProviderToFreeLlmApi('gemini'), 'google');
  assert.equal(mapAiPoolProviderToFreeLlmApi('groq'), 'groq');
  assert.equal(mapAiPoolProviderToFreeLlmApi('cerebras'), 'cerebras');
  assert.equal(mapAiPoolProviderToFreeLlmApi('openrouter'), 'openrouter');
  assert.equal(mapAiPoolProviderToFreeLlmApi('mistral'), 'mistral');
  assert.equal(mapAiPoolProviderToFreeLlmApi('huggingface'), 'huggingface');
  assert.equal(mapAiPoolProviderToFreeLlmApi('zhipu'), 'zhipu');
  assert.equal(mapAiPoolProviderToFreeLlmApi('sambanova'), 'sambanova');
  assert.equal(mapAiPoolProviderToFreeLlmApi('cohere'), 'cohere');
  assert.equal(mapAiPoolProviderToFreeLlmApi('cloudflare'), 'cloudflare');
  assert.equal(mapAiPoolProviderToFreeLlmApi('opencode'), 'opencode');
  assert.equal(mapAiPoolProviderToFreeLlmApi('siliconflow'), 'siliconflow');
  assert.equal(mapAiPoolProviderToFreeLlmApi('sealion'), 'sealion');
  assert.equal(mapAiPoolProviderToFreeLlmApi('tavily'), 'tavily');
  assert.equal(mapAiPoolProviderToFreeLlmApi('unknown-xyz'), '');
});

test('AiPoolManager defaults to sticky 1 Gmail per machine without timed rotation and pins rotation plan', () => {
  const pool = new AiPoolManager();
  assert.equal(pool.getPublicState().workerPolicy.stickyOneGmailPerMachine, true);
  assert.equal(pool.getPublicState().workerPolicy.rotateIntervalHours, 0);

  pool.upsertCliAccount({ engine: 'all', accountEmail: 'sticky.m1@gmail.com' });
  pool.upsertCliAccount({ engine: 'all', accountEmail: 'sticky.m2@gmail.com' });
  pool.upsertCliAccount({ engine: 'all', accountEmail: 'sticky.m3@gmail.com' });

  const nodes = [
    { nodeId: 'node-a', nodeName: 'PC-A', platform: 'linux', deviceType: 'desktop', online: true, agents: { gemini: { id: 'gemini', available: true }, agy: { id: 'agy', available: true } } },
    { nodeId: 'node-b', nodeName: 'PC-B', platform: 'win32', deviceType: 'desktop', online: true, agents: { gemini: { id: 'gemini', available: true }, claude: { id: 'claude', available: true } } }
  ];

  const t0 = Date.parse('2026-12-16T00:00:00.000Z');
  const first = pool.reconcileWorkerLeases(nodes, { nowMs: t0 });
  const a1 = first.assignments.find((x) => x.nodeId === 'node-a');
  const b1 = first.assignments.find((x) => x.nodeId === 'node-b');
  assert.ok(a1.accountId && b1.accountId);
  assert.notEqual(a1.accountId, b1.accountId);
  assert.equal(a1.rotateAt, null, 'Sticky 1-Gmail mode must not schedule timed rotation');

  // Even 48h later, reconcileWorkerLeases must NOT rotate Gmails
  const t48h = t0 + 48 * 3600 * 1000;
  const later = pool.reconcileWorkerLeases(nodes, { nowMs: t48h });
  assert.equal(later.changed, false);
  assert.equal(later.assignments.find((x) => x.nodeId === 'node-a').accountId, a1.accountId);

  const plan = pool.buildCliRotationPlan({
    requestedEngine: 'auto-rotate',
    availableClis: ['gemini', 'agy'],
    nodeId: 'node-a',
    instruction: 'Kiểm tra code'
  });
  assert.ok(plan.length > 0);
  assert.ok(plan.every((step) => step.accountId === a1.accountId), 'Machine plan must stay pinned strictly to its 1 Gmail');
});

test('computeNodeAccountHealth flags missing Gmail, account errors, missing App Pass, and missing API token', () => {
  const noGmail = computeNodeAccountHealth({ nodeId: 'n1', accountId: '' }, null, []);
  assert.equal(noGmail.status, 'error');
  assert.ok(noGmail.issues.some((i) => i.code === 'no_gmail' && i.fixAction === 'assign_gmail'));
  assert.ok(noGmail.issues.some((i) => i.code === 'missing_api_token' && i.fixAction === 'provision_api'));

  const withErr = computeNodeAccountHealth(
    { nodeId: 'n1', accountId: 'acc-1' },
    { id: 'acc-1', enabled: true, stats: { lastError: 'Quota exceeded' } },
    [{ id: 'p1', enabled: true, shareWithMesh: true, apiKeyEnc: 'enc:v1:abc' }]
  );
  assert.equal(withErr.status, 'error');
  assert.ok(withErr.issues.some((i) => i.code === 'account_error' && i.fixAction === 'fix_account_or_api'));
  assert.ok(withErr.issues.some((i) => i.code === 'missing_app_pass' && i.fixAction === 'setup_app_pass'));
  assert.ok(!withErr.issues.some((i) => i.code === 'missing_api_token'));
});

test('exportSwarmProvidersSyncPayload & importSwarmProvidersSyncPayload sync shared APIs with peer token', () => {
  const srcPool = new AiPoolManager();
  srcPool.upsertApiProvider({
    id: 'prov-flm-sync-test',
    provider: 'freellmapi',
    name: 'FreeLLMAPI Shared',
    baseUrl: 'http://192.168.1.99:3001/v1',
    model: 'auto',
    apiKey: 'flm-' + 'sharedkey'.padEnd(24, '0'),
    shareWithMesh: true
  });

  const peerToken = 'pair-token-xyz-123';
  const payload = srcPool.exportSwarmProvidersSyncPayload(peerToken);
  assert.ok(payload.count >= 1);

  assert.throws(() => srcPool.importSwarmProvidersSyncPayload('wrong-token', payload));

  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-sync-dst-'));
  try {
    const imported = srcPool.importSwarmProvidersSyncPayload(peerToken, payload);
    assert.equal(imported.ok, true);
    assert.ok(imported.providers.some((p) => p.id === 'prov-flm-sync-test'));
  } finally {
    fs.rmSync(dstDir, { recursive: true, force: true });
  }
});

test('FreeLlmApiManager provisions admin, unified key, syncs Kho API keys, and resolves pinned Gmail automatically', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-test-'));
  const postedKeys = [];
  let setupCalled = false;
  let keylessEnabled = false;

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && req.url === '/api/ping') {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/auth/status') {
      res.end(JSON.stringify({ needsSetup: !setupCalled, setupComplete: setupCalled }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/auth/setup') {
      setupCalled = true;
      res.statusCode = 201;
      res.end(JSON.stringify({ token: 'jwt-test-token', email: body.email }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/auth/me') {
      res.end(JSON.stringify({ email: 'tester@gmail.com' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/keys/keyless-available/enable') {
      keylessEnabled = true;
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/client-profiles') {
      res.statusCode = 201;
      res.end(JSON.stringify({ id: 1, name: body.name, key: 'freellmapi-unified-test-key-123' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/keys') {
      postedKeys.push(body);
      res.statusCode = 201;
      res.end(JSON.stringify({ id: postedKeys.length, platform: body.platform }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/keys') {
      res.end(JSON.stringify(postedKeys));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;

  try {
    const upsertedProviders = [];
    let syncCallbackCount = 0;
    const mockAiPool = {
      upsertApiProvider(p) { upsertedProviders.push(p); return p; },
      getAssignedAccountForNode() {
        return { id: 'acc-pinned', accountEmail: 'pinned.worker@gmail.com', password: 'secret-pass-123', gmailAppPassword: '' };
      },
      getDecryptedApiProvidersForSync() {
        return [
          { id: 'p1', provider: 'gemini', name: 'My Gemini', apiKey: 'AIza' + 'SyTestKey'.padEnd(36, '0') },
          { id: 'p2', provider: 'groq', name: 'My Groq', apiKey: 'gsk_' + '0'.repeat(44) }
        ];
      }
    };

    const mgr = new FreeLlmApiManager({
      dataDir: tmpDir,
      installDir: path.join(tmpDir, 'freellmapi-src'),
      getPrimaryLanIp: () => '192.168.1.50',
      aiPool: mockAiPool,
      getConfig: () => ({ nodeId: 'node-test-1', nodeName: 'Test PC' }),
      onProvidersUpdated: () => { syncCallbackCount += 1; }
    });
    mgr.vault.port = port;
    mgr._saveVault();

    const authOut = await mgr.ensureAdminAndUnifiedKey({ email: 'tester@gmail.com', password: 'password123' });
    assert.equal(authOut.ok, true);
    assert.equal(setupCalled, true);
    assert.equal(keylessEnabled, true);
    assert.equal(authOut.unifiedKey, 'freellmapi-unified-test-key-123');
    assert.equal(upsertedProviders.length, 1);
    assert.equal(upsertedProviders[0].provider, 'freellmapi');
    assert.equal(upsertedProviders[0].baseUrl, `http://192.168.1.50:${port}/v1`);
    assert.equal(upsertedProviders[0].model, 'auto');
    assert.ok(syncCallbackCount >= 1);

    const syncOut = await mgr.syncExistingAiPoolKeys(authOut.token);
    assert.equal(syncOut.syncedCount, 2);
    assert.deepEqual(syncOut.platforms, ['google', 'groq']);
    assert.equal(postedKeys.length, 2);

    // Calling startAutoProvision with NO email resolves pinned Gmail automatically
    const provOut = await mgr.startAutoProvision({ autoInstall: false });
    assert.equal(provOut.ok, true);
    assert.equal(provOut.provisionJob.email, 'pinned.worker@gmail.com');

    const status = await mgr.getStatus();
    assert.equal(status.running, true);
    assert.equal(status.keyCount, 2);
    assert.equal(status.unifiedKeyLinked, true);
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('slots.mjs and server.mjs expose /api/freellmapi/*, /api/mesh/freellmapi/*, and provider sync routes', () => {
  assert.equal(isAllowedGatewayApiPath('/api/freellmapi/status'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/freellmapi/status'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/freellmapi/status'), true);

  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverMjs, /\/api\/mesh\/freellmapi\//);
  assert.match(serverMjs, /\/api\/freellmapi\//);
  assert.match(serverMjs, /\/api\/peer-ai\/providers\/sync/);
  assert.match(serverMjs, /\/api\/ai-pool\/providers\/sync-devices/);
  assert.match(serverMjs, /new FreeLlmApiManager\(/);
});

test('tab-aipool unifies Gmail pool, removes duplicate email inputs, and fixes manual API button', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const extApiJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'ext-api.js'), 'utf8');

  assert.match(html, /id="aipool-freellmapi-card"/);
  assert.match(html, /id="btn-ap-flm-install"/);
  assert.match(html, /id="ap-flm-provider-buttons"/);
  assert.match(html, /data-flm-provider="google"/);
  assert.match(html, /id="ap-flm-pinned-gmail"/);
  assert.doesNotMatch(html, /id="ap-flm-email"/);
  assert.match(html, /id="btn-ap-open-manual-form"/);
  assert.match(html, /id="btn-ap-sync-providers-mesh"/);
  assert.match(html, /id="ap-wp-sticky-gmail"/);
  assert.match(html, /id="aipool-provider-form"[^>]*novalidate/);
  assert.match(html, /id="ap-provider-form-details"/);
  assert.match(html, /id="ap-webai-form-details"/);
  assert.match(html, /id="ap-rotation-details"/);
  assert.match(html, /id="ap-account-form-details"/);
  assert.match(html, /<option value="freellmapi">/);
  assert.match(html, /class="extapi-subnav-btn active" data-aipool-subview="pool"/);

  assert.match(extApiJs, /function applyAipoolSubview\(view = 'pool'\)/);
  assert.match(extApiJs, /'aipool-freellmapi-card'/);
  assert.match(extApiJs, /'aipool-imagegen-card'/);
  assert.match(extApiJs, /'aipool-android-gemini-card'/);
});

test('ESM modules compile cleanly without duplicate top-level declarations', () => {
  const script = [
    "import fs from 'node:fs';",
    "import vm from 'node:vm';",
    "for (const f of ['src/server.mjs', 'src/ai-pool.mjs', 'src/freellmapi.mjs']) {",
    "  new vm.SourceTextModule(fs.readFileSync(f, 'utf8'), { identifier: f });",
    "}"
  ].join('\n');
  execFileSync(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', script],
    { cwd: ROOT_DIR, stdio: 'pipe' }
  );
});

test('formatCompactAiError & reportCliResult compact quota/ENOENT errors and skip missing CLI binaries', () => {
  const qErr = formatCompactAiError('429 Resource exhausted: Quota exceeded for quota metric RequestsPerMinute', 'Gemini API', { cooldownMin: 30 });
  assert.equal(qErr.kind, 'quota');
  assert.equal(qErr.shortText, 'Gemini API • Hết quota (30p)');
  assert.match(qErr.fullText, /Resource exhausted/);

  const enoentErr = formatCompactAiError('spawn codex ENOENT', 'Codex');
  assert.equal(enoentErr.kind, 'not_installed');
  assert.equal(enoentErr.shortText, 'Codex CLI • Chưa cài CLI');
  assert.equal(isMissingCliBinaryError('spawn codex ENOENT'), true);

  // Synced Hub lease with accountEmail only must not flag missing_gmail
  const syncedHealth = computeNodeAccountHealth(
    { nodeId: 'n-sync', accountId: 'acc-hub', accountEmail: 'synced@gmail.com', effectiveCli: 'gemini' },
    null,
    [{ id: 'p-shared', enabled: true, shareWithMesh: true, apiKeyEnc: 'enc:v1:ok' }]
  );
  assert.equal(syncedHealth.status, 'ok');
  assert.equal(syncedHealth.issues.length, 0);

  // Quota cooldown surfaces concise "<Service> • Hết quota" with full detail preserved
  const quotaHealth = computeNodeAccountHealth(
    { nodeId: 'n-q', accountId: 'acc-q', effectiveCli: 'gemini' },
    {
      id: 'acc-q',
      enabled: true,
      gmailAppPasswordEnc: 'enc:v1:apppass',
      stats: { lastError: 'Rate limit exceeded (429 Too Many Requests)', cooldownUntil: new Date(Date.now() + 25 * 60000).toISOString() }
    },
    [{ id: 'p-shared', enabled: true, shareWithMesh: true, apiKeyEnc: 'enc:v1:ok' }]
  );
  assert.equal(quotaHealth.status, 'error');
  assert.match(quotaHealth.issues[0].message, /Gemini CLI • Hết quota/);
  assert.match(quotaHealth.issues[0].detail, /Too Many Requests/);

  // reportCliResult must NOT pollute account.stats.lastError on spawn ENOENT, and plan skips uninstalled reqEng
  const pool = new AiPoolManager();
  const acc = pool.upsertCliAccount({ engine: 'all', accountEmail: 'clean.enoent@gmail.com' });
  const rep = pool.reportCliResult({ engine: 'codex', accountId: acc.id, ok: false, missingBinary: true, output: 'spawn codex ENOENT' });
  assert.equal(rep.missingBinary, true);
  const accAfter = pool.getPublicState().cliAccounts.find((a) => a.id === acc.id);
  assert.equal(accAfter.stats.lastError, null);

  const plan = pool.buildCliRotationPlan({
    requestedEngine: 'codex',
    availableClis: ['gemini', 'agy'],
    nodeId: 'n-no-codex',
    instruction: 'Fix bug'
  });
  assert.ok(plan.length > 0);
  assert.ok(plan.every((step) => step.engine !== 'codex'), 'Uninstalled codex should be skipped from rotation plan');

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /function formatCompactAiError/);
  assert.match(appJs, /ap-err-summary-bar/);
  assert.match(appJs, /ap-err-group/);
});

test('Email Pool mode switcher toggles Independent (keeps pinned Email even in cooldown) vs Rotate (unlocks & schedules rotateAt)', () => {
  const pool = new AiPoolManager();
  const a1 = pool.upsertCliAccount({ engine: 'all', accountEmail: 'indep1@example.com' });
  const a2 = pool.upsertCliAccount({ engine: 'all', accountEmail: 'indep2@example.com' });
  const nodes = [
    { nodeId: 'node-swarm-1', nodeName: 'Swarm-1', platform: 'linux', deviceType: 'desktop', online: true, agents: { gemini: { id: 'gemini', available: true } } },
    { nodeId: 'node-swarm-2', nodeName: 'Swarm-2', platform: 'linux', deviceType: 'desktop', online: true, agents: { agy: { id: 'agy', available: true } } }
  ];

  pool.updateWorkerPolicy({ stickyOneGmailPerMachine: true });
  pool.updateWorkerAssignment('node-swarm-1', { nodeName: 'Swarm-1', accountId: a1.id, manualAccountLock: true });
  pool.reconcileWorkerLeases(nodes);

  // Even when a1 hits cooldown, Independent mode must keep node-swarm-1 pinned to a1 (no jump to another Email)
  pool.reportCliResult({ engine: 'gemini', accountId: a1.id, ok: false, output: '429 Rate limit reached' });
  const stickyRec = pool.reconcileWorkerLeases(nodes);
  const w1Sticky = stickyRec.assignments.find((x) => x.nodeId === 'node-swarm-1');
  assert.equal(w1Sticky.accountId, a1.id, 'Independent 1-Email mode must keep pinned account even during cooldown');
  assert.equal(w1Sticky.rotateAt, null);

  // Switching to Rotate mode unlocks manualAccountLock and schedules rotateAt
  pool.updateWorkerPolicy({ stickyOneGmailPerMachine: false, rotateIntervalHours: 6 });
  assert.equal(pool.getPublicState().workerPolicy.stickyOneGmailPerMachine, false);
  assert.equal(pool.getPublicState().workerPolicy.rotateIntervalHours, 6);
  const rotAsgn = pool.getPublicState().nodeAssignments.find((x) => x.nodeId === 'node-swarm-1');
  assert.equal(rotAsgn.manualAccountLock, false);
  assert.ok(rotAsgn.rotateAt, 'Rotate mode must schedule rotateAt');
  assert.ok(a2.id);

  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(html, /Kho Tài khoản Email/);
  assert.match(html, /data-ap-email-mode="rotate"/);
  assert.match(html, /data-ap-email-mode="independent"/);
  assert.match(appJs, /async function applyEmailMode/);
  assert.match(appJs, /ap-acc-node-assign/);

  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.doesNotMatch(serverMjs, /getLinkedNodes\(\)\.filter\(/, 'getLinkedNodes() is async and must always be awaited before .filter()');
  assert.doesNotMatch(appJs, /fetchMeshOverview\(/, 'app.js should call fetchMesh(), not undefined fetchMeshOverview()');
});

test('extractSetupCodeFromLogs & FreeLlmApiManager auto-read setupCode from server logs when /api/auth/setup returns 403', async () => {
  const sampleLogs = [
    '\u001b[32m  First-run setup code: OLD-CODE-111\u001b[0m',
    'Server running on http://0.0.0.0:3001',
    '\u001b[33m  First-run setup code: FRESH-9X2Z\u001b[0m',
    '  Enter this code in the dashboard to create the first account.'
  ].join('\n');
  assert.equal(extractSetupCodeFromLogs(sampleLogs), 'FRESH-9X2Z');
  assert.equal(extractSetupCodeFromLogs('no code here'), '');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-setupcode-'));
  fs.writeFileSync(path.join(tmpDir, 'freellmapi.log'), 'Booting...\n  First-run setup code: ABCD-1234\nReady!\n', 'utf8');
  let setupComplete = false;
  let capturedSetupCode = '';

  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && req.url === '/api/ping') {
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'GET' && req.url === '/api/auth/status') {
      return res.end(JSON.stringify({ needsSetup: !setupComplete, setupComplete }));
    }
    if (req.method === 'POST' && req.url === '/api/auth/setup') {
      if (body.setupCode !== 'ABCD-1234') {
        res.statusCode = 403;
        return res.end(JSON.stringify({
          error: {
            message: 'Enter the setup code from the server logs to create the first account.',
            type: 'setup_code_required'
          }
        }));
      }
      capturedSetupCode = body.setupCode;
      setupComplete = true;
      res.statusCode = 201;
      return res.end(JSON.stringify({ token: 'jwt-setupcode-ok', email: body.email }));
    }
    if (req.method === 'POST' && req.url === '/api/keys/keyless-available/enable') {
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && req.url === '/api/client-profiles') {
      res.statusCode = 201;
      return res.end(JSON.stringify({ id: 1, name: body.name, key: 'freellmapi-setupcode-unified-key' }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  try {
    const mgr = new FreeLlmApiManager({
      dataDir: tmpDir,
      installDir: path.join(tmpDir, 'nonexistent-repo'),
      getConfig: () => ({ nodeId: 'node-setupcode', nodeName: 'SetupPC' })
    });
    mgr.vault.port = port;
    mgr._saveVault();

    const out = await mgr.ensureAdminAndUnifiedKey({ email: 'setup.user@gmail.com', password: 'password123' });
    assert.equal(out.ok, true);
    assert.equal(capturedSetupCode, 'ABCD-1234');
    assert.equal(out.unifiedKey, 'freellmapi-setupcode-unified-key');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FreeLlmApiManager harvests hidden <input> keys via evalJs, submits manual key/URL, and pins target machine UI', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-harvest-'));
  const openedUrls = [];
  const upsertedProviders = [];
  const fakeInputKey = 'AIza' + 'SyHiddenInputKey1234567890abcdefghijk';

  const mockBrowserAgent = {
    async open({ url }) {
      openedUrls.push(url);
      return { url, text: 'Click Copy to reveal', elements: [], hasCaptcha: false };
    },
    async readPage() {
      return { url: 'https://aistudio.google.com/apikey', text: 'Your API key is masked', elements: [], hasCaptcha: false };
    },
    async evalJs() {
      return { result: fakeInputKey };
    },
    async click() { return { ok: true }; },
    async fill() { return { ok: true }; }
  };

  try {
    const mgr = new FreeLlmApiManager({
      dataDir: tmpDir,
      installDir: path.join(tmpDir, 'nonexistent'),
      browserAgent: mockBrowserAgent,
      aiPool: {
        upsertApiProvider(p) { upsertedProviders.push(p); return p; }
      },
      getConfig: () => ({ nodeId: 'node-3080', nodeName: 'tun-ubun-3080' })
    });

    // Standalone harvest-current detects hidden key in <input> via evalJs
    const harvOut = await mgr.handleProvisionAction({ action: 'harvest-current', platform: 'google' });
    assert.equal(harvOut.ok, true);
    assert.equal(harvOut.imported, 1);
    assert.equal(upsertedProviders[0].provider, 'gemini');
    assert.equal(upsertedProviders[0].apiKey, fakeInputKey);

    // Standalone submit-manual opens URL in target Chrome
    const linkOut = await mgr.handleProvisionAction({ action: 'submit-manual', text: 'https://console.groq.com/keys' });
    assert.equal(linkOut.ok, true);
    assert.equal(linkOut.openedUrl, 'https://console.groq.com/keys');
    assert.ok(openedUrls.includes('https://console.groq.com/keys'));

    // Standalone submit-manual imports pasted API key directly
    const fakeGroqKey = 'gsk_' + 'z9y8x7'.repeat(8);
    const keyOut = await mgr.handleProvisionAction({ action: 'submit-manual', text: fakeGroqKey, platform: 'groq' });
    assert.equal(keyOut.ok, true);
    assert.equal(keyOut.imported, 1);
    assert.equal(upsertedProviders[1].provider, 'groq');
    assert.equal(upsertedProviders[1].apiKey, fakeGroqKey);

    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    const flmNodeSelect = html.match(/<select id="ap-flm-node"[\s\S]*?<\/select>/)?.[0] || '';
    assert.ok(flmNodeSelect.length > 0, '#ap-flm-node select should exist');
    assert.doesNotMatch(flmNodeSelect, /value="all"/);
    assert.match(html, /id="ap-flm-manual-input"/);
    assert.match(html, /id="btn-ap-flm-manual-submit"/);
    assert.match(appJs, /function getFreeLlmApiTargetNodeId\(\)[\s\S]*getFocusedSlotNode/);
    assert.match(appJs, /function getActualCurrentMachineNodeId\(\)[\s\S]*localBrowserAgent/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
