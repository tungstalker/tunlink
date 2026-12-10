import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-multigpu-test-'));
process.env.TUNLINK_DATA_DIR = TMP_DIR;

const {
  formatMultiGpuName,
  aggregateGpuDevices,
  parseNvidiaSmiInventory
} = await import('../src/system.mjs');
const { parseNvidiaSmiTelemetry } = await import('../src/control.mjs');
const { syncLocalEngineAutostart } = await import('../src/ai-models.mjs');
const { MeshWatchdog } = await import('../src/watchdog.mjs');
const { buildAiRoster } = await import('../src/swarm.mjs');
const { selectSmartComputeStrategy } = await import('../src/autonomous-router.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
});

test('parseNvidiaSmiInventory & aggregateGpuDevices handle single, identical dual, and mixed multi-GPU setups', () => {
  const single = parseNvidiaSmiInventory('0, NVIDIA GeForce RTX 3080, 12288 MiB, 00000000:01:00.0');
  assert.equal(single.count, 1);
  assert.equal(single.name, 'NVIDIA GeForce RTX 3080');
  assert.equal(single.vramGb, 12);
  assert.equal(single.gpus.length, 1);

  const sameDual = aggregateGpuDevices([
    { index: 0, name: 'NVIDIA GeForce RTX 3060', vramGb: 12, vendor: 'NVIDIA' },
    { index: 1, name: 'NVIDIA GeForce RTX 3060', vramGb: 12, vendor: 'NVIDIA' }
  ]);
  assert.equal(sameDual.count, 2);
  assert.equal(sameDual.name, '2× NVIDIA GeForce RTX 3060');
  assert.equal(sameDual.vramGb, 24);

  const mixedStdout = [
    '0, NVIDIA GeForce RTX 3080, 12288 MiB, 00000000:01:00.0',
    '1, NVIDIA GeForce RTX 3060, 12288 MiB, 00000000:06:00.0'
  ].join('\n');
  const mixed = parseNvidiaSmiInventory(mixedStdout);
  assert.equal(mixed.count, 2);
  assert.equal(mixed.vramGb, 24);
  assert.equal(mixed.vendor, 'NVIDIA');
  assert.equal(mixed.name, 'NVIDIA GeForce RTX 3080 + NVIDIA GeForce RTX 3060');
  assert.equal(mixed.gpus.length, 2);
  assert.equal(mixed.gpus[0].index, 0);
  assert.equal(mixed.gpus[1].index, 1);
  assert.equal(mixed.gpus[1].pciBusId, '00000000:06:00.0');
  assert.equal(formatMultiGpuName([]), 'Integrated / CPU Only');
});

test('parseNvidiaSmiTelemetry aggregates total VRAM, max temp, avg util, and per-GPU entries', () => {
  const stdout = [
    '0, NVIDIA GeForce RTX 3080, 40, 66, 11264, 12288, 150.5, 350.0',
    '1, NVIDIA GeForce RTX 3060, 60, 58, 9216, 12288, 95.2, 170.0'
  ].join('\n');

  const tele = parseNvidiaSmiTelemetry(stdout);
  assert.ok(tele);
  assert.equal(tele.count, 2);
  assert.equal(tele.name, 'NVIDIA GeForce RTX 3080 + NVIDIA GeForce RTX 3060');
  assert.equal(tele.utilPercent, 50);
  assert.equal(tele.tempC, 66);
  assert.equal(tele.vramUsedGb, 20);
  assert.equal(tele.vramTotalGb, 24);
  assert.equal(tele.gpus.length, 2);
  assert.equal(tele.gpus[0].vramUsedGb, 11);
  assert.equal(tele.gpus[1].vramUsedGb, 9);
  assert.equal(tele.gpus[0].powerW, 151);
});

test('syncLocalEngineAutostart disables strata.service for ollama/none/auto and enables it only for strata', async () => {
  for (const engine of ['ollama', 'none', 'auto']) {
    const calls = [];
    const res = await syncLocalEngineAutostart({
      engine,
      platform: 'linux',
      execFn: async (bin, args) => {
        calls.push([bin, ...args]);
        return { stdout: '', stderr: '' };
      }
    });
    assert.equal(res.ok, true);
    assert.ok(
      calls.some((c) => c[0] === 'systemctl' && c.includes('disable') && c.includes('strata.service')),
      `Expected strata.service to be disabled when engine=${engine}`
    );
  }

  const strataCalls = [];
  await syncLocalEngineAutostart({
    engine: 'strata',
    platform: 'linux',
    execFn: async (bin, args) => {
      strataCalls.push([bin, ...args]);
      return { stdout: '', stderr: '' };
    }
  });
  assert.ok(
    strataCalls.some((c) => c[0] === 'systemctl' && c.includes('enable') && c.includes('strata.service')),
    'Expected strata.service to be enabled when engine=strata'
  );
});

test('Watchdog skips Ollama alerts and restart-ollama when preferredLocalEngine is strata or none', async () => {
  for (const mode of ['strata', 'none']) {
    const wd = new MeshWatchdog({
      getConfig: () => ({
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        preferredLocalEngine: mode,
        ollamaUrl: 'http://127.0.0.1:59999',
        tunnelMode: 'manual'
      }),
      getBusyState: () => ({ busy: false }),
      getTunnelStatus: () => ({ status: 'idle' })
    });
    wd.ollamaWasHealthy = true;
    wd.localHealth.ollamaOk = false;

    const ping = wd.getPingPayload();
    assert.equal(ping.ollamaExpected, false);
    assert.equal(ping.preferredLocalEngine, mode);
    assert.equal(ping.ok, true);
    assert.equal(ping.issues.some((i) => /Ollama/i.test(i)), false);

    const heal = await wd.executeLocalHealAction('restart-ollama', 'peer-test');
    assert.equal(heal.ok, false);
    assert.equal(heal.skipped, true);
  }
});

test('buildAiRoster & selectSmartComputeStrategy exclude local AI engines when preferredLocalEngine is none', () => {
  const nodes = [
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      preferredLocalEngine: 'none',
      gpu: {
        name: 'NVIDIA GeForce RTX 3080 + NVIDIA GeForce RTX 3060',
        vramGb: 24,
        count: 2,
        gpus: [
          { index: 0, name: 'NVIDIA GeForce RTX 3080', vramGb: 12 },
          { index: 1, name: 'NVIDIA GeForce RTX 3060', vramGb: 12 }
        ]
      },
      ram: { totalGb: 64 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }], loadedModels: [] },
      strata: { available: true, models: [{ name: 'qwen3-moe-30b' }] },
      agents: { agy: { id: 'agy', available: true } },
      clis: ['agy']
    }
  ];

  const roster = buildAiRoster(nodes);
  assert.equal(roster.length, 1);
  assert.equal(roster[0].gpuCount, 2);
  assert.equal(roster[0].gpus.length, 2);
  assert.equal(roster[0].engines.includes('local-ai'), false);
  assert.equal(roster[0].engines.includes('strata'), false);
  assert.equal(roster[0].engines.includes('agy'), true);

  const strat = selectSmartComputeStrategy({
    instruction: 'Kiểm tra hệ thống',
    roster,
    aiPool: {
      getPublicState: () => ({
        rotation: { preferExternalApiOverLocal: false, autoEscalateLocalToApi: true, rotateWithWebAi: true },
        apiProviders: [{ id: 'p-gemini', provider: 'gemini', name: 'Gemini API', model: 'gemini-2.5-flash', enabled: true, hasKey: true, inCooldown: false }],
        cliAccounts: [],
        webAiChannels: []
      }),
      buildCliQuotaGraph: () => ({ items: [] })
    },
    preferredLead: { nodeId: 'node-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' }
  });
  assert.notEqual(strat.leadAi.engine, 'local-ai');
  assert.notEqual(strat.leadAi.engine, 'strata');
});

test('scripts/setup-strata.sh defaults STRATA_AUTOSTART=0 and passes bash -n', () => {
  const scriptPath = path.join(ROOT_DIR, 'scripts/setup-strata.sh');
  const content = fs.readFileSync(scriptPath, 'utf8');
  assert.match(content, /STRATA_AUTOSTART="\$\{STRATA_AUTOSTART:-0\}"/);
  assert.match(content, /systemctl --user disable strata\.service/);
  execFileSync('bash', ['-n', scriptPath]);
});

test('Server & UI wiring expose per-machine engine guard, stop-strata route, and none engine option', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const quickHelpJs = fs.readFileSync(path.join(ROOT_DIR, 'public/quick-help.js'), 'utf8');

  assert.match(serverJs, /reconcileLocalEngineOnStartup/);
  assert.match(serverJs, /'\/api\/ai-control\/stop-strata'/);
  assert.match(serverJs, /'\/api\/peer-ai\/stop-strata'/);
  assert.match(html, /id="card-local-ai-engine-settings"/);
  assert.match(html, /data-local-engine="none"/);
  assert.match(html, /id="btn-detail-emergency-stop"/);
  assert.match(html, /id="home-detail-engine-live-pill"/);
  assert.match(appJs, /stopStrataOnNode/);
  assert.match(appJs, /renderSettingsLocalAiNodes/);
  assert.match(appJs, /btn-detail-emergency-stop/);
  assert.match(appJs, /emergencyStopAndCleanNode\('/);
  assert.match(quickHelpJs, /cleanupDuplicateDots/);
  assert.match(quickHelpJs, /syncAfterDotVisibility/);
  assert.match(quickHelpJs, /classList\?\.contains\('ql-help-dot'\)/);
  assert.match(quickHelpJs, /closest\('\.ql-help-dot/);
});
