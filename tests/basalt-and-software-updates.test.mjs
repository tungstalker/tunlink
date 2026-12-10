import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-basalt-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const { sanitizeLocalAiConfig } = await import('../src/config.mjs');
const { recommendLocalAiEngine, syncLocalEngineAutostart } = await import('../src/ai-models.mjs');
const {
  getEssentialSoftwareCatalog,
  extractVersionString,
  compareSoftwareVersions,
  detectMachineSoftwareStatus
} = await import('../src/machine-setup.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('recommendLocalAiEngine recommends Basalt for Blackwell, Ollama+Strata for RTX 30/40, and Ollama for Apple/CPU', () => {
  const blackwell = recommendLocalAiEngine({
    platform: 'linux',
    gpu: { name: 'NVIDIA GeForce RTX 5090', vramGb: 32 },
    ram: { totalGb: 128 }
  });
  assert.equal(blackwell.recommended, 'basalt');
  assert.equal(blackwell.basaltCompatible, true);
  assert.equal(blackwell.engines.basalt.tier, 'recommended');

  const spark = recommendLocalAiEngine({
    platform: 'linux',
    gpu: { name: 'NVIDIA GB10 DGX Spark', vramGb: 128 },
    ram: { totalGb: 128 }
  });
  assert.equal(spark.recommended, 'basalt');
  assert.equal(spark.basaltCompatible, true);

  const dual30 = recommendLocalAiEngine({
    platform: 'linux',
    gpu: {
      name: 'NVIDIA GeForce RTX 3080 + NVIDIA GeForce RTX 3060',
      vramGb: 24,
      gpus: [{ name: 'NVIDIA GeForce RTX 3080' }, { name: 'NVIDIA GeForce RTX 3060' }]
    },
    ram: { totalGb: 64 }
  });
  assert.equal(dual30.recommended, 'ollama');
  assert.equal(dual30.secondary, 'strata');
  assert.equal(dual30.basaltCompatible, false);
  assert.equal(dual30.engines.basalt.tier, 'unsupported');

  const mac = recommendLocalAiEngine({
    platform: 'darwin',
    gpu: { name: 'Apple M3 Max GPU', vramGb: 36 },
    ram: { totalGb: 64 }
  });
  assert.equal(mac.recommended, 'ollama');
  assert.equal(mac.basaltCompatible, false);
});

test('sanitizeLocalAiConfig validates Basalt config and isolates ports from Ollama/Strata', () => {
  const clean = sanitizeLocalAiConfig({
    basalt: {
      gpuIds: '0, 1',
      access: 'local',
      port: 11438,
      kvCache: 'FP8',
      extraArgs: '--ctx-size 32768'
    }
  });
  assert.deepEqual(clean.basalt, {
    gpuIds: '0,1',
    access: 'local',
    port: 11438,
    kvCache: 'fp8',
    extraArgs: '--ctx-size 32768'
  });

  const collision = sanitizeLocalAiConfig({
    basalt: {
      port: 11435,
      kvCache: 'invalid',
      gpuIds: '0;whoami',
      extraArgs: '--ctx-size 8192 && rm -rf /'
    }
  });
  assert.equal(collision.basalt.port, 11436);
  assert.equal(collision.basalt.kvCache, 'bf16');
  assert.equal(collision.basalt.gpuIds, '');
  assert.equal(collision.basalt.extraArgs, '--ctx-size 8192');
});

test('syncLocalEngineAutostart enables basalt.service only when engine is basalt and disables it otherwise', async () => {
  const callsDisable = [];
  await syncLocalEngineAutostart({
    engine: 'ollama',
    platform: 'linux',
    execFn: async (bin, args) => {
      callsDisable.push([bin, ...args]);
    }
  });
  assert.ok(callsDisable.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('basalt.service')));
  assert.ok(callsDisable.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('strata.service')));

  const callsBasalt = [];
  await syncLocalEngineAutostart({
    engine: 'basalt',
    platform: 'linux',
    execFn: async (bin, args) => {
      callsBasalt.push([bin, ...args]);
    }
  });
  assert.ok(callsBasalt.some((c) => c[0] === 'systemctl' && c.includes('enable') && c.includes('basalt.service')));
  assert.ok(callsBasalt.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('strata.service')));
});

test('extractVersionString and compareSoftwareVersions handle semver, calver, and prereleases', () => {
  assert.equal(extractVersionString('ollama version is 0.11.4'), '0.11.4');
  assert.equal(extractVersionString('git version 2.43.0'), '2.43.0');
  assert.equal(extractVersionString('v0.7.2\n'), '0.7.2');
  assert.equal(extractVersionString('cloudflared version 2026.2.1 (built 2026-02-10)'), '2026.2.1');
  assert.equal(extractVersionString('installed'), '');

  assert.equal(compareSoftwareVersions('0.7.1', '0.7.2'), -1);
  assert.equal(compareSoftwareVersions('v0.7.2', '0.7.2'), 0);
  assert.equal(compareSoftwareVersions('0.12.0', '0.11.9'), 1);
  assert.equal(compareSoftwareVersions('1.0.0-rc1', '1.0.0'), -1);
  assert.equal(compareSoftwareVersions('invalid', '1.0.0'), null);
});

test('getEssentialSoftwareCatalog includes Basalt, Strata, Ollama in local-ai category and detectMachineSoftwareStatus emits version fields', async () => {
  for (const plat of ['linux', 'win32']) {
    const items = getEssentialSoftwareCatalog(plat);
    const localAi = items.filter((i) => i.category === 'local-ai');
    assert.ok(localAi.some((i) => i.id === 'ollama'), `${plat} includes ollama`);
    assert.ok(localAi.some((i) => i.id === 'strata'), `${plat} includes strata`);
    assert.ok(localAi.some((i) => i.id === 'basalt'), `${plat} includes basalt`);
  }

  const status = await detectMachineSoftwareStatus();
  assert.equal(status.ok, true);
  assert.ok(status.items.some((i) => i.id === 'basalt'));
  for (const item of status.items) {
    assert.equal(typeof item.version, 'string');
  }
});

test('server routes & Home/Swarm UI include Basalt engine switch, hardware recommendation, and remote software updates', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.match(serverJs, /\/api\/mesh\/machine\/software\/check-updates/);
  assert.match(serverJs, /\/api\/mesh\/machine\/software\/update/);
  assert.match(serverJs, /\/api\/machine\/software\/check-updates/);
  assert.match(serverJs, /\/api\/machine\/software\/update/);
  assert.match(serverJs, /\/api\/ai-control\/start-basalt/);
  assert.match(serverJs, /\/api\/ai-control\/stop-basalt/);
  assert.match(serverJs, /'basalt'/);

  assert.match(html, /id="home-detail-engine-rec"/);
  assert.match(html, /data-local-engine="basalt"/);
  assert.match(html, /id="btn-detail-install-basalt"/);
  assert.match(html, /id="btn-msw-check-updates"/);
  assert.match(html, /id="btn-msw-update-all"/);
  assert.match(html, /data-msw-filter="local-ai"/);

  assert.match(appJs, /computeClientLocalAiRecommendation/);
  assert.match(appJs, /checkMachineSoftwareUpdatesOnTarget/);
  assert.match(appJs, /triggerMachineSoftwareUpdate/);
  assert.match(appJs, /installBasaltOnNode/);
});
