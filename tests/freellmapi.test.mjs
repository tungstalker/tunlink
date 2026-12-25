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
  const fakeGoogleAq = 'AQ.' + 'Ab8TestGoogleKey_'.padEnd(50, 'x');
  const fakeGroq = 'gsk_' + 'a'.repeat(44);
  const fakeCerebras = 'csk-' + 'b'.repeat(34);
  const fakeOpenRouter = 'sk-or-' + 'v1-' + '0123456789abcdef'.repeat(4);
  const fakeHf = 'hf_' + 'AbCdEf'.repeat(6);
  const fakeNvidia = 'nvapi-' + 'c'.repeat(44);
  const sampleText = [
    `Google Key: ${fakeGoogle}`,
    `Google AQ Key: ${fakeGoogleAq}`,
    `Duplicate: ${fakeGoogle}`,
    `Duplicate AQ: ${fakeGoogleAq}`,
    `Groq: ${fakeGroq}`,
    `Cerebras: ${fakeCerebras}`,
    `OpenRouter: ${fakeOpenRouter}`,
    `HuggingFace: ${fakeHf}`,
    `NVIDIA: ${fakeNvidia}`
  ].join('\n');

  const keys = extractProviderKeysFromText(sampleText);
  assert.equal(keys.length, 7);
  assert.deepEqual(
    keys.map((k) => k.platform),
    ['google', 'google', 'groq', 'cerebras', 'openrouter', 'huggingface', 'nvidia']
  );
  assert.equal(keys[1].key, fakeGoogleAq);

  const mistralKeys = extractProviderKeysFromText('Your API key: AbCdEfGhIjKlMnOpQrStUvWxYz123456', 'mistral');
  assert.equal(mistralKeys.length, 1);
  assert.equal(mistralKeys[0].platform, 'mistral');
});

test('mapAiPoolProviderToFreeLlmApi & FREELMAPI_PLAYBOOKS cover 7 genuine free no-card external providers', () => {
  assert.equal(FREELMAPI_PLAYBOOKS.length, 7);
  for (const slug of ['google', 'openrouter', 'groq', 'cerebras', 'nvidia', 'mistral', 'cohere']) {
    assert.ok(FREELMAPI_PLAYBOOKS.some((p) => p.platform === slug), `Missing playbook: ${slug}`);
  }
  assert.equal(mapAiPoolProviderToFreeLlmApi('gemini'), 'google');
  assert.equal(mapAiPoolProviderToFreeLlmApi('openrouter'), 'openrouter');
  assert.equal(mapAiPoolProviderToFreeLlmApi('groq'), 'groq');
  assert.equal(mapAiPoolProviderToFreeLlmApi('cerebras'), 'cerebras');
  assert.equal(mapAiPoolProviderToFreeLlmApi('nvidia'), 'nvidia');
  assert.equal(mapAiPoolProviderToFreeLlmApi('mistral'), 'mistral');
  assert.equal(mapAiPoolProviderToFreeLlmApi('cohere'), 'cohere');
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
    assert.equal(keylessEnabled, false);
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

    const status = await mgr.getStatus();
    assert.equal(status.running, true);
    assert.equal(status.keyCount, 2);
    assert.equal(status.unifiedKeyLinked, true);

    // Calling startAutoProvision with NO email resolves pinned Gmail automatically
    const provOut = await mgr.startAutoProvision({ autoInstall: false });
    assert.equal(provOut.ok, true);
    assert.equal(provOut.provisionJob.email, 'pinned.worker@gmail.com');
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
    const linkOut = await mgr.handleProvisionAction({ action: 'submit-manual', text: 'https://openrouter.ai/settings/keys' });
    assert.equal(linkOut.ok, true);
    assert.equal(linkOut.openedUrl, 'https://openrouter.ai/settings/keys');
    assert.ok(openedUrls.includes('https://openrouter.ai/settings/keys'));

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

test('FreeLLMAPI curates 7 free no-card providers, verifies live health-check ping, OpenRouter openrouter/free fallback, and drag priority Swarm sync', async () => {
  const { FREELMAPI_PLAYBOOKS } = await import('../src/freellmapi.mjs');
  const slugs = FREELMAPI_PLAYBOOKS.map((p) => p.platform);
  assert.deepEqual(slugs, [
    'google', 'openrouter', 'groq', 'cerebras', 'nvidia', 'mistral', 'cohere'
  ]);
  for (const excluded of ['cloudflare', 'zhipu', 'alibaba', 'onomeo', 'iteracompute', 'fireworks', 'keyless', 'ollama', 'strata']) {
    assert.equal(slugs.includes(excluded), false, `${excluded} must not be in curated 7 free no-card playbooks`);
  }
  const orPb = FREELMAPI_PLAYBOOKS.find((p) => p.platform === 'openrouter');
  assert.equal(orPb.defaultModel, 'openrouter/free');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-health-'));
  let chatMode = 'ok';
  let chromeOpens = 0;

  const mockSrv = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/ping') {
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.url === '/api/auth/status') {
      return res.end(JSON.stringify({ setupComplete: true }));
    }
    if (req.url === '/api/auth/login' && req.method === 'POST') {
      return res.end(JSON.stringify({ token: 'sess-tok-1' }));
    }
    if (req.url === '/api/client-profiles' && req.method === 'POST') {
      return res.end(JSON.stringify({ key: 'flm-unified-key-1' }));
    }
    if (req.url === '/api/keys') {
      return res.end(JSON.stringify({ keys: [{ platform: 'nvidia', enabled: true }] }));
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw || '{}');
      if (body.model === 'google/gemini-2.5-flash:free') {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: { message: 'google/gemini-2.5-flash:free is no longer available on OpenRouter: no provider serves this model anymore.' } }));
      }
      if (chatMode === 'ok') {
        res.statusCode = 200;
        return res.end(JSON.stringify({ id: 'chatcmpl-test', choices: [{ message: { content: 'ok' } }] }));
      }
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: { message: 'Invalid or expired API key' } }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => mockSrv.listen(0, '127.0.0.1', resolve));
  const mockPort = mockSrv.address().port;

  try {
    const poolA = new AiPoolManager({ vaultPath: path.join(tmpDir, 'poolA.json') });
    const poolB = new AiPoolManager({ vaultPath: path.join(tmpDir, 'poolB.json') });

    const nvKey = 'nvapi-' + 'testKey9'.repeat(6);
    poolA.upsertApiProvider({
      provider: 'nvidia',
      name: 'NVIDIA Test',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      apiKey: nvKey,
      shareWithMesh: true,
      priority: 9
    });

    const mgr = new FreeLlmApiManager({
      dataDir: tmpDir,
      installDir: path.join(tmpDir, 'nonexistent'),
      aiPool: poolA,
      browserAgent: {
        async open() { chromeOpens += 1; return { url: 'about:blank', elements: [] }; }
      },
      getConfig: () => ({ nodeId: 'node-v52436', nodeName: 'Rig3080' })
    });
    mgr.vault.port = mockPort;
    mgr.vault.sessionTokenEnc = mgr._crypto.encrypt('sess-tok-1');
    mgr.vault.unifiedKeyEnc = mgr._crypto.encrypt('flm-unified-key-1');
    mgr._saveVault();

    // 1. Healthy ping turns nvidia lit (healthy: true); unconfigured google stays dim
    const stOk = await mgr.getStatus({ probe: true });
    assert.equal(stOk.health.nvidia.configured, true);
    assert.equal(stOk.health.nvidia.healthy, true);
    assert.equal(stOk.health.google.configured, false);
    assert.equal(stOk.health.google.healthy, false);

    // 2. Failing ping flips nvidia back to dim with exact error tooltip
    chatMode = 'fail';
    const stFail = await mgr.getStatus({ probe: true });
    assert.equal(stFail.health.nvidia.configured, true);
    assert.equal(stFail.health.nvidia.healthy, false);
    assert.match(stFail.health.nvidia.error, /Invalid or expired API key/);

    // 3. OpenRouter legacy google/gemini-2.5-flash:free auto-heals to openrouter/free on 404
    chatMode = 'ok';
    const orKey = 'sk-or-v1-' + 'ab12'.repeat(12);
    const orSaved = poolA.upsertApiProvider({
      provider: 'openrouter',
      name: 'OpenRouter Legacy',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      model: 'google/gemini-2.5-flash:free',
      apiKey: orKey
    });
    const orCall = await poolA.callExternalApi({ providerId: orSaved.id, strictProviderId: true, prompt: 'hi' });
    assert.equal(orCall.ok, true);
    assert.equal(orCall.model, 'openrouter/free');
    assert.equal(poolA.getPublicState().apiProviders.find((p) => p.id === orSaved.id).model, 'openrouter/free');
    assert.equal(chromeOpens, 0);

    // 4. Priority reorder persists on local aiPool + syncs to Swarm peer vault
    const newOrder = ['groq', 'nvidia', 'google', 'openrouter', 'cerebras', 'mistral', 'cohere'];
    const reordered = await mgr.controlService({ action: 'reorder', order: newOrder });
    assert.equal(reordered.ok, true);
    assert.deepEqual(reordered.order, newOrder);
    assert.deepEqual(reordered.status.providerOrder, newOrder);
    const nvEntryA = poolA.getPublicState().apiProviders.find((p) => p.provider === 'nvidia');
    assert.equal(nvEntryA.priority, 2, 'nvidia dragged to #2 must get priority=2 in aiPool');

    const bundle = poolA.exportSwarmProvidersSyncPayload('pair-tok-sync');
    assert.equal(bundle.hasOrder, true);
    const imp = poolB.importSwarmProvidersSyncPayload('pair-tok-sync', bundle);
    assert.equal(imp.ok, true);
    assert.deepEqual(imp.freeLlmApiOrder, newOrder);
    assert.deepEqual(poolB.getFreeLlmApiOrder(), newOrder);

    // 5. Verify UI & CSS artifacts contain curated 7 free no-card providers and drop card-gated/keyless
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
    assert.match(html, /Kéo thả.*từ trái qua phải/);
    assert.match(html, /data-flm-provider="groq"/);
    assert.doesNotMatch(html, /data-flm-provider="keyless"/);
    assert.doesNotMatch(html, /data-flm-provider="cloudflare"/);
    assert.match(appJs, /function bindFreeLlmApiProviderDrag/);
    assert.match(appJs, /openrouter:\s*\{\s*baseUrl:\s*'https:\/\/openrouter\.ai\/api\/v1',\s*model:\s*'openrouter\/free'\s*\}/);
    assert.match(styleCss, /\.ap-flm-prov-card\.is-lit/);
    assert.match(styleCss, /\.ap-flm-prov-card\.is-dim/);

    // 6. Regression guard: fetchMesh must not throw ReferenceError on undeclared pinned before renderAll()
    const fetchMeshBody = appJs.match(/async function fetchMesh\([^)]*\)[\s\S]*?\n\}/)?.[0] || '';
    assert.ok(fetchMeshBody.includes('renderAll()'), 'fetchMesh must invoke renderAll()');
    assert.doesNotMatch(fetchMeshBody, /\bpinned\b/, 'fetchMesh must never reference undeclared variable pinned');
    assert.match(fetchMeshBody, /try\s*\{\s*ensureLocalMachineIdentityProbe\(\);\s*\}\s*catch/);
  } finally {
    await new Promise((resolve) => mockSrv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Kho API FreeLLMAPI drawer: dedup, accountEmail, key reveal, inline strict test & fix error flow', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-flm-kho-drawer-'));
  let failKey = true;

  const mockSrv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      if (failKey) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: { message: 'User not found or invalid key' } }));
      }
      res.statusCode = 200;
      return res.end(JSON.stringify({ id: 'cmpl-1', choices: [{ message: { content: 'OK TunLink' } }], usage: { total_tokens: 9 } }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => mockSrv.listen(0, '127.0.0.1', resolve));
  const port = mockSrv.address().port;

  try {
    const pool = new AiPoolManager({ vaultPath: path.join(tmpDir, 'pool.json') });
    const mgr = new FreeLlmApiManager({
      dataDir: tmpDir,
      installDir: path.join(tmpDir, 'nonexistent'),
      aiPool: pool
    });

    const keyV1 = 'sk-or-v1-' + 'ab12'.repeat(12);
    const saved1 = pool.upsertApiProvider({
      provider: 'openrouter',
      name: 'OpenRouter (tungstalkerubuntu2@gmail.com)',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'google/gemini-2.5-flash:free',
      apiKey: keyV1,
      accountEmail: 'tungstalkerubuntu2@gmail.com',
      notes: 'FreeLLMAPI External Worker'
    });
    // Dedup when importing identical key without id
    const savedDup = pool.upsertApiProvider({
      provider: 'openrouter',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'google/gemini-2.5-flash:free',
      apiKey: keyV1,
      accountEmail: 'tungstalkerubuntu2@gmail.com'
    });
    assert.equal(savedDup.id, saved1.id, 'Identical provider + apiKey must deduplicate');
    assert.equal(pool.getPublicState().apiProviders.length, 1);
    assert.equal(savedDup.accountEmail, 'tungstalkerubuntu2@gmail.com');

    // Reveal returns raw key + accountEmail
    const revealed = pool.getRevealedApiProviderKey(saved1.id);
    assert.equal(revealed.apiKey, keyV1);
    assert.equal(revealed.accountEmail, 'tungstalkerubuntu2@gmail.com');

    // Strict provider test catches error & syncs health error to FreeLLMAPI
    await assert.rejects(
      () => pool.callExternalApi({ providerId: saved1.id, strictProviderId: true, prompt: 'test' }),
      /User not found or invalid key/
    );
    const pubErr = pool.getPublicState().apiProviders.find((p) => p.id === saved1.id);
    assert.match(pubErr.stats.lastError, /User not found or invalid key/);
    const syncedErr = mgr.syncExternalHealthFromPoolTest('openrouter', { ok: false, error: pubErr.stats.lastError });
    assert.equal(syncedErr.healthy, false);

    // Fix key & re-test strictly (even though previous failure triggered cooldown)
    failKey = false;
    const keyV2 = 'sk-or-v1-' + 'cd34'.repeat(12);
    const fixed = pool.upsertApiProvider({
      id: saved1.id,
      provider: 'openrouter',
      apiKey: keyV2,
      accountEmail: 'tungstalkerubuntu2@gmail.com',
      enabled: true
    });
    assert.equal(fixed.stats.lastError, null);
    assert.equal(fixed.inCooldown, false);

    const testOut = await pool.callExternalApi({ providerId: saved1.id, strictProviderId: true, prompt: 'test' });
    assert.equal(testOut.ok, true);
    assert.equal(testOut.reply, 'OK TunLink');
    const syncedOk = mgr.syncExternalHealthFromPoolTest('openrouter', { ok: true, durationMs: testOut.durationMs });
    assert.equal(syncedOk.healthy, true);

    // Verify manual-open UI and Kho API drawer controls exist cleanly
    const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    assert.match(serverMjs, /pathname\.endsWith\('\/reveal'\)/);
    assert.match(serverMjs, /strictProviderId:\s*true/);
    assert.match(appJs, /function openFreeLlmApiProviderPage/);
    assert.match(appJs, /toggleFlmKhoApiDrawer/);
    assert.match(appJs, /revealAiProviderKey/);
    assert.match(appJs, /saveEditedAiProvider/);
    assert.match(appJs, /ap-flm-child-error/);
    assert.match(html, /id="ap-flm-manual-feedback"/);
    assert.doesNotMatch(html, /id="btn-ap-flm-harvest-clip"/);
  } finally {
    await new Promise((resolve) => mockSrv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Strict 1-Email-per-machine lock, Export Note/CSV plain keys, and <details><summary> fallback', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-strict-email-export-'));
  try {
    const pool = new AiPoolManager({ vaultPath: path.join(tmpDir, 'pool.json') });
    const accA = pool.upsertCliAccount({ engine: 'all', accountEmail: 'alpha@gmail.com' });
    const accB = pool.upsertCliAccount({ engine: 'all', accountEmail: 'beta@gmail.com' });

    // Assign Email A to Machine 1
    const a1 = pool.updateWorkerAssignment('node-1', { nodeName: 'May-1', accountId: accA.id });
    assert.equal(a1.accountId, accA.id);
    assert.equal(a1.manualAccountLock, true);

    // Trying to swap Machine 1 directly to Email B must throw (must remove Email A first)
    assert.throws(
      () => pool.updateWorkerAssignment('node-1', { nodeName: 'May-1', accountId: accB.id }),
      /Không cho phép đổi trực tiếp/
    );

    // Trying to assign Email A to Machine 2 must throw (already used by Machine 1)
    assert.throws(
      () => pool.updateWorkerAssignment('node-2', { nodeName: 'May-2', accountId: accA.id }),
      /đã được dùng cố định bởi máy/
    );

    // Explicit unassign unlocks Machine 1 and frees Email A
    const cleared = pool.updateWorkerAssignment('node-1', { nodeName: 'May-1', accountId: '' });
    assert.equal(cleared.accountId, '');
    assert.equal(cleared.manualAccountLock, false);

    // Now Machine 1 can assign Email B and Machine 2 can assign Email A
    const a1b = pool.updateWorkerAssignment('node-1', { nodeName: 'May-1', accountId: accB.id });
    const a2a = pool.updateWorkerAssignment('node-2', { nodeName: 'May-2', accountId: accA.id });
    assert.equal(a1b.accountId, accB.id);
    assert.equal(a2a.accountId, accA.id);

    // Export plain keys helper includes decrypted key + accountEmail
    const testKey = 'sk-or-v1-' + 'ef56'.repeat(12);
    pool.upsertApiProvider({
      provider: 'openrouter',
      name: 'OpenRouter Export Test',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'google/gemini-2.5-flash:free',
      apiKey: testKey,
      accountEmail: 'beta@gmail.com'
    });
    const exported = pool.exportAllApiKeysPlain();
    assert.equal(exported.length, 1);
    assert.equal(exported[0].apiKey, testKey);
    assert.equal(exported[0].accountEmail, 'beta@gmail.com');

    const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    assert.match(serverMjs, /\/api\/ai-pool\/providers\/export/);
    assert.match(serverMjs, /\\uFEFF/);
    assert.match(html, /id="btn-ap-export-txt"/);
    assert.match(html, /id="btn-ap-export-csv"/);
    assert.match(html, /id="btn-ap-copy-all-keys"/);
    assert.match(appJs, /unassign-worker-gmail/);
    assert.match(appJs, /summaryEl\s*&&\s*detailsEl/);
    assert.match(appJs, /exportAllApiKeys/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Google AI Studio 404 array-error unwrapping, fallback model healing, probe sync & UI visibility', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-google-404-fix-'));
  let mode = 'fallback_works';

  const mockGoogle = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1beta/openai/chat/completions' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body || '{}');
      if (parsed.model === 'gemini-2.5-flash' || mode === 'all_404') {
        res.statusCode = 404;
        return res.end(JSON.stringify([{
          error: {
            code: 404,
            message: `This model models/${parsed.model} is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.`,
            status: 'NOT_FOUND'
          }
        }]));
      }
      res.statusCode = 200;
      return res.end(JSON.stringify({
        choices: [{ message: { content: 'OK Gemini' } }],
        usage: { total_tokens: 11 }
      }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Unknown route' }));
  });

  await new Promise((resolve) => mockGoogle.listen(0, '127.0.0.1', resolve));
  const port = mockGoogle.address().port;

  try {
    const pool = new AiPoolManager({ vaultPath: path.join(tmpDir, 'pool.json') });
    const mgr = new FreeLlmApiManager({
      dataDir: tmpDir,
      installDir: path.join(tmpDir, 'nonexistent'),
      aiPool: pool
    });

    // Default playbook for Google uses gemini-3.5-flash-lite
    const googlePb = FREELMAPI_PLAYBOOKS.find((p) => p.platform === 'google');
    assert.equal(googlePb.defaultModel, 'gemini-3.5-flash-lite');

    // 1) pingTestProvider unwraps array-wrapped 404 and auto-heals saved provider to fallback model
    const gKey = 'AIzaSy' + 'A1b2C3d4E5f6'.repeat(3);
    const saved = pool.upsertApiProvider({
      provider: 'gemini',
      name: 'Google AI Studio (legacy@gmail.com)',
      baseUrl: `http://127.0.0.1:${port}/v1beta/openai`,
      model: 'gemini-2.5-flash',
      apiKey: gKey,
      accountEmail: 'legacy@gmail.com',
      notes: 'FreeLLMAPI External Worker'
    });

    const pingOk = await mgr.pingTestProvider('google', {
      apiKey: gKey,
      baseUrl: `http://127.0.0.1:${port}/v1beta/openai`,
      model: 'gemini-2.5-flash',
      providerId: saved.id
    });
    assert.equal(pingOk.healthy, true);
    assert.equal(pingOk.model, 'gemini-3.5-flash-lite');
    const healed = pool.getPublicState().apiProviders.find((p) => p.id === saved.id);
    assert.equal(healed.model, 'gemini-3.5-flash-lite');

    // 2) callExternalApi also auto-heals legacy gemini-2.5-flash entries on HTTP 404
    pool.upsertApiProvider({ id: saved.id, provider: 'gemini', model: 'gemini-2.5-flash' });
    const callOut = await pool.callExternalApi({ providerId: saved.id, strictProviderId: true, prompt: 'hi' });
    assert.equal(callOut.ok, true);
    assert.equal(callOut.model, 'gemini-3.5-flash-lite');
    assert.equal(pool.getPublicState().apiProviders.find((p) => p.id === saved.id).model, 'gemini-3.5-flash-lite');

    // 3) When all models fail during submit-manual, clean error is synced to aiPool stats.lastError & returned
    mode = 'all_404';
    const gKeyBad = 'AIzaSy' + 'Z9y8X7w6V5u4'.repeat(3);
    const prevBase = googlePb.baseUrl;
    googlePb.baseUrl = `http://127.0.0.1:${port}/v1beta/openai`;
    try {
      const subOut = await mgr.handleProvisionAction({
        action: 'submit-manual',
        platform: 'google',
        text: gKeyBad,
        accountEmail: 'failtest@gmail.com'
      });
      assert.equal(subOut.ok, true);
      assert.equal(subOut.imported, 1);
      assert.equal(subOut.savedProviderIds.length, 1);
      assert.ok(subOut.aiPool);
      assert.equal(subOut.testResults[0].healthy, false);
      assert.match(subOut.testResults[0].error, /no longer available/i);
      const storedErrProv = subOut.aiPool.apiProviders.find((p) => p.id === subOut.savedProviderIds[0]);
      assert.ok(storedErrProv);
      assert.match(storedErrProv.stats.lastError, /no longer available/i);
    } finally {
      googlePb.baseUrl = prevBase;
    }

    // 3b) New Google AI Studio AQ.* key auto-detects without platform selector and passes test
    mode = 'fallback_works';
    const fakeAqKey = 'AQ.' + 'Ab8TestKeyForAutoDetect-'.padEnd(50, '9');
    googlePb.baseUrl = `http://127.0.0.1:${port}/v1beta/openai`;
    try {
      const aqOut = await mgr.handleProvisionAction({
        action: 'submit-manual',
        platform: '',
        text: fakeAqKey,
        accountEmail: 'aqtest@gmail.com'
      });
      assert.equal(aqOut.ok, true);
      assert.equal(aqOut.imported, 1);
      assert.deepEqual(aqOut.platforms, ['google']);
      assert.equal(aqOut.testResults[0].healthy, true);
      const savedAq = aqOut.aiPool.apiProviders.find((p) => p.id === aqOut.savedProviderIds[0]);
      assert.ok(savedAq);
      assert.equal(savedAq.provider, 'gemini');
      assert.equal(savedAq.accountEmail, 'aqtest@gmail.com');
    } finally {
      googlePb.baseUrl = prevBase;
    }

    // 4) UI defaults drawer open, preserves edit form across polls, and exposes focusAndEditAiProvider
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    assert.match(appJs, /let flmKhoApiDrawerOpen = true;/);
    assert.match(appJs, /window\.focusAndEditAiProvider\s*=/);
    assert.match(appJs, /!provEl\.contains\(document\.activeElement\)\s*&&\s*!flmEditingProviderId/);
    assert.match(appJs, /gemini:\s*\{\s*baseUrl:\s*'https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai',\s*model:\s*'gemini-3\.5-flash-lite'\s*\}/);
  } finally {
    await new Promise((resolve) => mockGoogle.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Swarm API sync preserves addedByNodeId/Name, accountEmail & portalUrl across machines without key clobbering', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-api-meta-'));
  try {
    const poolA = new AiPoolManager({ vaultPath: path.join(tmpDir, 'poolA.json') });
    const poolB = new AiPoolManager({ vaultPath: path.join(tmpDir, 'poolB.json') });
    const sharedSecret = 'peer-shared-secret-xyz';

    const key1 = 'AQ.' + 'Ab8PeerOneKey-'.padEnd(50, '1');
    const key2 = 'AQ.' + 'Ab8PeerTwoKey-'.padEnd(50, '2');

    poolA.upsertApiProvider({
      provider: 'gemini',
      name: 'Google AI Studio (one@gmail.com)',
      model: 'gemini-3.5-flash-lite',
      apiKey: key1,
      accountEmail: 'one@gmail.com',
      addedByNodeId: 'node-3080',
      addedByNodeName: 'tun-ubun-3080',
      portalUrl: 'https://aistudio.google.com/apikey'
    });
    poolB.upsertApiProvider({
      provider: 'gemini',
      name: 'Google AI Studio (two@gmail.com)',
      model: 'gemini-3.5-flash-lite',
      apiKey: key2,
      accountEmail: 'two@gmail.com',
      addedByNodeId: 'node-ub24',
      addedByNodeName: 'tungstalker-ubuntu24',
      portalUrl: 'https://aistudio.google.com/apikey'
    });

    const payloadFromA = poolA.exportSwarmProvidersSyncPayload(sharedSecret);
    const imp = poolB.importSwarmProvidersSyncPayload(sharedSecret, payloadFromA);
    assert.equal(imp.count, 1);

    const allOnB = poolB.getPublicState().apiProviders;
    assert.equal(allOnB.length, 2, 'Distinct keys from two machines must both remain in Swarm list');
    const fromA = allOnB.find((p) => p.accountEmail === 'one@gmail.com');
    const fromB = allOnB.find((p) => p.accountEmail === 'two@gmail.com');
    assert.ok(fromA && fromB);
    assert.equal(fromA.addedByNodeId, 'node-3080');
    assert.equal(fromA.addedByNodeName, 'tun-ubun-3080');
    assert.equal(fromA.portalUrl, 'https://aistudio.google.com/apikey');
    assert.equal(fromB.addedByNodeName, 'tungstalker-ubuntu24');

    const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
    assert.match(serverMjs, /getPeerSyncSecret/);
    assert.match(serverMjs, /\/api\/peer-ai\/providers\/pull/);
    assert.match(serverMjs, /pullProvidersFromTrustedPeers/);
    assert.match(appJs, /resolveProviderSourceMachine/);
    assert.match(appJs, /resolveProviderPortalUrl/);
    assert.match(appJs, /Trang cấp API/);
    assert.match(appJs, /isPrimaryFlmGateway/);

    // Filter bar & compact UI assertions
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
    assert.match(html, /id="ap-providers-filter-bar"/);
    assert.match(html, /id="ap-filter-machine"/);
    assert.match(html, /id="ap-filter-email"/);
    assert.match(html, /id="ap-filter-model"/);
    assert.match(html, /id="btn-ap-filter-reset"/);
    assert.match(appJs, /apFilterMachine/);
    assert.match(appJs, /apFilterEmail/);
    assert.match(appJs, /apFilterModel/);
    assert.match(appJs, /resetApiProviderFilters/);
    assert.match(css, /\.ap-filter-bar/);
    assert.match(css, /\.ap-pill-trunc/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NVIDIA NIM HTTP 410 Gone RFC 7807 detail parsing & auto-fallback to nemotron-3.5-lightning-30b-a3b', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nv-410-'));
  let mode = 'heal';

  const mockNv = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw || '{}');
      if (body.model === 'meta/llama-3.3-70b-instruct' || mode === 'all_410') {
        res.statusCode = 410;
        return res.end(JSON.stringify({
          type: 'about:blank',
          title: 'Gone',
          status: 410,
          detail: `The model '${body.model}' has reached its end of life and is no longer available.`
        }));
      }
      res.statusCode = 200;
      return res.end(JSON.stringify({
        choices: [{ message: { content: 'OK NV' } }],
        usage: { total_tokens: 7 }
      }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => mockNv.listen(0, '127.0.0.1', resolve));
  const port = mockNv.address().port;

  try {
    const nvPb = FREELMAPI_PLAYBOOKS.find((p) => p.platform === 'nvidia');
    assert.equal(nvPb.defaultModel, 'nvidia/nemotron-3.5-lightning-30b-a3b');

    const pool = new AiPoolManager({ vaultPath: path.join(tmpDir, 'pool.json') });
    const mgr = new FreeLlmApiManager({ dataDir: tmpDir, installDir: path.join(tmpDir, 'none'), aiPool: pool });
    const fakeNvKey = 'nvapi-' + 'MockNvKey410Test'.repeat(3);

    const saved = pool.upsertApiProvider({
      provider: 'nvidia',
      name: 'NVIDIA Legacy',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'meta/llama-3.3-70b-instruct',
      apiKey: fakeNvKey
    });

    // 1) pingTestProvider heals 410 -> nvidia/nemotron-3.5-lightning-30b-a3b
    const pingOut = await mgr.pingTestProvider('nvidia', {
      apiKey: fakeNvKey,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'meta/llama-3.3-70b-instruct',
      providerId: saved.id
    });
    assert.equal(pingOut.healthy, true);
    assert.equal(pingOut.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
    assert.equal(pool.getPublicState().apiProviders.find((p) => p.id === saved.id).model, 'nvidia/nemotron-3.5-lightning-30b-a3b');

    // 2) callExternalApi also auto-heals legacy meta/llama-3.3-70b-instruct on 410
    pool.upsertApiProvider({ id: saved.id, provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct' });
    const callOut = await pool.callExternalApi({ providerId: saved.id, strictProviderId: true, prompt: 'hi' });
    assert.equal(callOut.ok, true);
    assert.equal(callOut.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');

    // 3) When 410 persists on all models, RFC 7807 detail message is extracted cleanly
    mode = 'all_410';
    const failPing = await mgr.pingTestProvider('nvidia', {
      apiKey: fakeNvKey,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'meta/llama-3.3-70b-instruct',
      providerId: saved.id
    });
    assert.equal(failPing.healthy, false);
    assert.match(failPing.error, /reached its end of life/i);

    // 4) Fast-first Swarm External API selection prefers direct healthy keys over FreeLLMAPI gateway & excludes Strata
    const poolFast = new AiPoolManager({ vaultPath: path.join(tmpDir, 'pool-fast.json') });
    poolFast.upsertApiProvider({
      id: 'prov-strata-local',
      provider: 'strata',
      name: 'Strata Local',
      baseUrl: 'http://127.0.0.1:11435/v1',
      model: 'auto',
      apiKey: 'strata-local',
      priority: 1
    });
    poolFast.upsertApiProvider({
      id: 'prov-flm-gw',
      provider: 'freellmapi',
      name: 'FreeLLMAPI Gateway',
      baseUrl: 'http://127.0.0.1:3001/v1',
      model: 'auto',
      apiKey: 'sk-cp-gw-1234',
      priority: 2
    });
    poolFast.upsertApiProvider({
      id: 'prov-direct-gemini',
      provider: 'gemini',
      name: 'Google Direct',
      model: 'gemini-3.5-flash-lite',
      apiKey: 'AQ.' + 'Ab8DirectPickTest'.padEnd(48, '1'),
      priority: 5
    });
    const picked = poolFast.selectNextApiProvider({ workerNodeId: 'node-1' });
    assert.equal(picked?.id, 'prov-direct-gemini', 'Direct healthy Swarm API must be selected before freellmapi/strata');
  } finally {
    await new Promise((resolve) => mockNv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
