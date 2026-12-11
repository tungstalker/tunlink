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

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-magnitude-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const { sanitizeLocalAiConfig } = await import('../src/config.mjs');
const {
  DEFAULT_MAGNITUDE_URL,
  normalizeMagnitudeBaseUrl,
  getMagnitudeDetails,
  syncLocalEngineAutostart,
  recommendLocalAiEngine,
  stopLocalOllama,
  switchLocalAiRuntime
} = await import('../src/ai-models.mjs');
const { getEssentialSoftwareCatalog } = await import('../src/machine-setup.mjs');
const { ActivityMatrix } = await import('../src/activity-matrix.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('sanitizeLocalAiConfig validates Magnitude config and isolates port 10100 from Ollama/Strata/Basalt', () => {
  const clean = sanitizeLocalAiConfig({
    magnitude: {
      access: 'lan',
      port: 10200,
      extraArgs: '--host 0.0.0.0 --ctx-size 32768'
    }
  });
  assert.deepEqual(clean.magnitude, {
    access: 'lan',
    port: 10200,
    extraArgs: '--host 0.0.0.0 --ctx-size 32768'
  });

  for (const reservedPort of [11434, 11435, 11436]) {
    const collision = sanitizeLocalAiConfig({
      magnitude: {
        access: 'invalid',
        port: reservedPort,
        extraArgs: '--ctx-size 8192 && rm -rf /'
      }
    });
    assert.equal(collision.magnitude.access, 'local');
    assert.equal(collision.magnitude.port, 10100);
    assert.equal(collision.magnitude.extraArgs, '--ctx-size 8192');
  }
});

test('normalizeMagnitudeBaseUrl strips /inference/v1 and /v1 suffixes and defaults to 127.0.0.1:10100', () => {
  assert.equal(DEFAULT_MAGNITUDE_URL, 'http://127.0.0.1:10100');
  assert.equal(normalizeMagnitudeBaseUrl(''), 'http://127.0.0.1:10100');
  assert.equal(normalizeMagnitudeBaseUrl('http://192.168.1.50:10100/inference/v1/'), 'http://192.168.1.50:10100');
  assert.equal(normalizeMagnitudeBaseUrl('http://127.0.0.1:10100/v1'), 'http://127.0.0.1:10100');
});

test('getMagnitudeDetails probes live mock /inference/v1/models endpoint cleanly', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/inference/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'Qwen3-32B-AWQ', state: 'loaded' },
          { id: 'Llama-3.3-70B-Q4' }
        ]
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const details = await getMagnitudeDetails(`http://127.0.0.1:${port}`, { timeoutMs: 2000 });
    assert.equal(details.available, true);
    assert.equal(details.installed, true);
    assert.equal(details.activeModel, 'Qwen3-32B-AWQ');
    assert.deepEqual(
      details.models.map((m) => m.name),
      ['Qwen3-32B-AWQ', 'Llama-3.3-70B-Q4']
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('syncLocalEngineAutostart enables magnitude.service only when engine is magnitude', async () => {
  const callsMagnitude = [];
  await syncLocalEngineAutostart({
    engine: 'magnitude',
    platform: 'linux',
    execFn: async (bin, args) => {
      callsMagnitude.push([bin, ...args]);
    }
  });
  assert.ok(callsMagnitude.some((c) => c[0] === 'systemctl' && c.includes('enable') && c.includes('magnitude.service')));
  assert.ok(callsMagnitude.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('strata.service')));
  assert.ok(callsMagnitude.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('basalt.service')));

  for (const other of ['ollama', 'strata', 'basalt', 'none']) {
    const callsOther = [];
    await syncLocalEngineAutostart({
      engine: other,
      platform: 'linux',
      execFn: async (bin, args) => {
        callsOther.push([bin, ...args]);
      }
    });
    assert.ok(
      callsOther.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('magnitude.service')),
      `engine=${other} disables magnitude.service`
    );
  }
});

test('recommendLocalAiEngine reports magnitudeCompatible across hardware tiers while preserving primary recommendations', () => {
  const blackwell = recommendLocalAiEngine({
    platform: 'linux',
    gpu: { name: 'NVIDIA GeForce RTX 5090', vramGb: 32 },
    ram: { totalGb: 128 }
  });
  assert.equal(blackwell.recommended, 'basalt');
  assert.equal(blackwell.basaltCompatible, true);
  assert.equal(blackwell.magnitudeCompatible, true);
  assert.equal(blackwell.engines.magnitude.tier, 'good');

  const rtx30 = recommendLocalAiEngine({
    platform: 'linux',
    gpu: { name: 'NVIDIA GeForce RTX 3090', vramGb: 24 },
    ram: { totalGb: 64 }
  });
  assert.equal(rtx30.recommended, 'ollama');
  assert.equal(rtx30.basaltCompatible, false);
  assert.equal(rtx30.magnitudeCompatible, true);

  const mac = recommendLocalAiEngine({
    platform: 'darwin',
    gpu: { name: 'Apple M3 Max GPU', vramGb: 36 },
    ram: { totalGb: 64 }
  });
  assert.equal(mac.recommended, 'ollama');
  assert.equal(mac.magnitudeCompatible, true);
});

test('getEssentialSoftwareCatalog includes magnitude in local-ai across linux, win32, and darwin', () => {
  for (const plat of ['linux', 'win32', 'darwin']) {
    const items = getEssentialSoftwareCatalog(plat);
    const mag = items.find((i) => i.id === 'magnitude');
    assert.ok(mag, `${plat} catalog should include magnitude`);
    assert.equal(mag.category, 'local-ai');
  }
});

test('ActivityMatrix suppresses false Ollama/Strata alerts when Magnitude is running', () => {
  const matrix = new ActivityMatrix();
  const snap = matrix.getSnapshot([
    {
      nodeId: 'node-mag',
      nodeName: 'magnitude-box',
      online: true,
      preferredLocalEngine: 'magnitude',
      ollama: { available: false, models: [{ name: 'qwen3:8b' }], loadedModels: [] },
      strata: { available: false, installed: true, starting: false, models: [] },
      basalt: { available: false, installed: false, starting: false, models: [] },
      magnitude: { available: true, installed: true, starting: false, activeModel: 'Qwen3-32B-AWQ', models: ['Qwen3-32B-AWQ'] }
    }
  ], { activeApiCount: 0, apiProviders: [] });

  const mn = snap.nodes.find((n) => n.nodeId === 'node-mag');
  assert.ok(mn);
  assert.equal(mn.signalHealth.status, 'ok');
  assert.equal(snap.signalAlerts.filter((a) => a.serviceId === 'local-ai').length, 0);
});

test('server, swarm, model-lab, HTML and app.js include Magnitude runtime wiring', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const swarmJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'swarm.mjs'), 'utf8');
  const modelLabJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'model-lab.mjs'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.match(serverJs, /\/api\/ai-control\/start-magnitude/);
  assert.match(serverJs, /\/api\/ai-control\/stop-magnitude/);
  assert.match(serverJs, /\/api\/peer-ai\/start-magnitude/);
  assert.match(serverJs, /\/api\/peer-ai\/stop-magnitude/);
  assert.match(swarmJs, /engine === 'magnitude'/);
  assert.match(swarmJs, /\/inference\/v1/);
  assert.match(swarmJs, /magnitude-ai/);
  assert.match(modelLabJs, /id:\s*'magnitude'/);

  assert.match(html, /data-local-engine="magnitude"/);
  assert.match(html, /id="btn-detail-install-magnitude"/);
  assert.match(html, /value="magnitude"/);

  assert.match(appJs, /installMagnitudeOnNode/);
  assert.match(appJs, /startMagnitudeOnNode/);
  assert.match(appJs, /stopMagnitudeOnNode/);
  assert.match(appJs, /saveNodeMagnitudeConfig/);
  assert.match(appJs, /postLocalAiSwitchWithSudo/);
  assert.match(serverJs, /needsSudoPassword/);
  assert.match(serverJs, /saveOsCredentials/);

  const machineSetupJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'machine-setup.mjs'), 'utf8');
  assert.match(machineSetupJs, /stopLocalMagnitude\(DEFAULT_MAGNITUDE_URL/);
});

test('stopLocalOllama detects system Ollama running and reports needsSudoPassword when sudo fails, or ok when stopped', async () => {
  let ollamaUp = true;
  const probeFn = async () => ({ available: ollamaUp, models: [], loadedModels: [] });
  const execFn = async (_bin, args) => {
    if (args.includes('is-active')) return { stdout: ollamaUp ? 'active\n' : 'inactive\n' };
    return { stdout: '' };
  };

  // Case 1: Ollama stays up and adminRunner requires sudo password
  const blocked = await stopLocalOllama('http://127.0.0.1:19999', {
    disableAutostart: true,
    execFn,
    probeFn,
    adminRunner: async () => ({ ok: false, needsSudoPassword: true, error: 'Cần mật khẩu sudo.' })
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stopped, false);
  assert.equal(blocked.stillRunning, true);
  if (process.platform === 'linux') {
    assert.equal(blocked.needsSudoPassword, true);
  }

  // Case 2: adminRunner stops system Ollama cleanly
  const stopped = await stopLocalOllama('http://127.0.0.1:19999', {
    disableAutostart: true,
    execFn,
    probeFn,
    adminRunner: async () => {
      ollamaUp = false;
      return { ok: true };
    }
  });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.stillRunning, false);
  assert.equal(stopped.needsSudoPassword, false);
});

test('switchLocalAiRuntime refuses to start Magnitude if Ollama stays running, and starts ONLY Magnitude once Ollama is stopped', async () => {
  let startMagnitudeCalled = 0;
  await assert.rejects(
    () => switchLocalAiRuntime({
      engine: 'magnitude',
      ollamaUrl: 'http://127.0.0.1:19999',
      strataUrl: 'http://127.0.0.1:19998',
      basaltUrl: 'http://127.0.0.1:19997',
      magnitudeUrl: 'http://127.0.0.1:19996',
      stopOllamaFn: async () => ({ ok: false, stillRunning: true, needsSudoPassword: true, error: 'Need sudo' }),
      startMagnitudeFn: async () => {
        startMagnitudeCalled += 1;
        return { ok: true, magnitude: { available: true, baseUrl: 'http://127.0.0.1:19996', models: [] } };
      }
    }),
    (err) => err?.needsSudoPassword === true && /Need sudo/.test(err.message)
  );
  assert.equal(startMagnitudeCalled, 0, 'Must never start Magnitude when Ollama failed to stop');

  const okRes = await switchLocalAiRuntime({
    engine: 'magnitude',
    ollamaUrl: 'http://127.0.0.1:19999',
    strataUrl: 'http://127.0.0.1:19998',
    basaltUrl: 'http://127.0.0.1:19997',
    magnitudeUrl: 'http://127.0.0.1:19996',
    stopOllamaFn: async () => ({ ok: true, stillRunning: false, needsSudoPassword: false, unloaded: [] }),
    startMagnitudeFn: async () => {
      startMagnitudeCalled += 1;
      return { ok: true, magnitude: { available: true, baseUrl: 'http://127.0.0.1:19996', models: [] } };
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(startMagnitudeCalled, 1);
});
