import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const {
  FreeLlmApiManager,
  extractProviderKeysFromText,
  mapAiPoolProviderToFreeLlmApi
} = await import('../src/freellmapi.mjs');
const { isAllowedGatewayApiPath, isAllowedPortalSlotApiPath } = await import('../src/slots.mjs');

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

test('mapAiPoolProviderToFreeLlmApi maps TunLink providers to FreeLLMAPI platform slugs', () => {
  assert.equal(mapAiPoolProviderToFreeLlmApi('gemini'), 'google');
  assert.equal(mapAiPoolProviderToFreeLlmApi('groq'), 'groq');
  assert.equal(mapAiPoolProviderToFreeLlmApi('cerebras'), 'cerebras');
  assert.equal(mapAiPoolProviderToFreeLlmApi('openrouter'), 'openrouter');
  assert.equal(mapAiPoolProviderToFreeLlmApi('mistral'), 'mistral');
  assert.equal(mapAiPoolProviderToFreeLlmApi('huggingface'), 'huggingface');
  assert.equal(mapAiPoolProviderToFreeLlmApi('zhipu'), 'zhipu');
  assert.equal(mapAiPoolProviderToFreeLlmApi('unknown-xyz'), '');
});

test('FreeLlmApiManager provisions admin, unified key, syncs Kho API keys, and registers freellmapi provider', async () => {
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
    const mockAiPool = {
      upsertApiProvider(p) { upsertedProviders.push(p); return p; },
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
      getConfig: () => ({ nodeId: 'node-test-1', nodeName: 'Test PC' })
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

    const syncOut = await mgr.syncExistingAiPoolKeys(authOut.token);
    assert.equal(syncOut.syncedCount, 2);
    assert.deepEqual(syncOut.platforms, ['google', 'groq']);
    assert.equal(postedKeys.length, 2);

    const status = await mgr.getStatus();
    assert.equal(status.running, true);
    assert.equal(status.keyCount, 2);
    assert.equal(status.unifiedKeyLinked, true);
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('slots.mjs and server.mjs expose /api/freellmapi/* and /api/mesh/freellmapi/* routes', () => {
  assert.equal(isAllowedGatewayApiPath('/api/freellmapi/status'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/freellmapi/status'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/freellmapi/status'), true);

  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverMjs, /\/api\/mesh\/freellmapi\//);
  assert.match(serverMjs, /\/api\/freellmapi\//);
  assert.match(serverMjs, /new FreeLlmApiManager\(/);
});

test('tab-aipool includes FreeLLMAPI 1-click card, defaults to pool subview, and keeps all legacy IDs', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const extApiJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'ext-api.js'), 'utf8');

  assert.match(html, /id="aipool-freellmapi-card"/);
  assert.match(html, /id="btn-ap-flm-install"/);
  assert.match(html, /id="btn-ap-flm-provision"/);
  assert.match(html, /id="ap-flm-email"/);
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
