import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv, resolveWindowsCmd, resolveWindowsPowerShell } from '../src/ai-models.mjs';
import { getEssentialSoftwareCatalog, getAiCliCatalogItems } from '../src/machine-setup.mjs';

const execFileAsync = promisify(execFile);
import { computeCliQuotaGraph } from '../src/ai-pool.mjs';
import { selectSmartComputeStrategy } from '../src/autonomous-router.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';
import { DailyTaskManager } from '../src/daily-tasks.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('getEssentialSoftwareCatalog & getAiCliCatalogItems include remote AI CLIs on Windows, Linux, and macOS', () => {
  const expectedIds = ['cli-agy', 'cli-opencode', 'cli-claude', 'cli-codex', 'cli-gemini', 'cli-openclaw', 'cli-hermes', 'app-nod'];
  for (const plat of ['win32', 'linux', 'darwin']) {
    const items = getEssentialSoftwareCatalog(plat);
    for (const id of expectedIds) {
      assert.ok(items.some((i) => i.id === id && i.category === 'ai-cli'), `${plat} catalog includes ${id}`);
    }
  }
  assert.deepEqual(getAiCliCatalogItems('android'), []);
});

test('computeCliQuotaGraph computes remaining %, cooldown exhaustion, unlimited local AI, and allocation priority', () => {
  const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0);
  const futureCd = new Date(nowMs + 20 * 60 * 1000).toISOString();

  const graph = computeCliQuotaGraph({
    nowMs,
    nodes: [
      {
        nodeId: 'node-win',
        nodeName: 'Tung-PC',
        online: true,
        platform: 'win32',
        gpu: { name: 'RTX 3080', vramGb: 12 },
        ollama: { available: true, models: [{ name: 'qwen2.5-coder:14b' }] },
        activeModel: 'qwen2.5-coder:14b',
        agents: {
          claude: { available: true, version: '1.0.0' },
          opencode: { available: true, version: '0.2.0' },
          codex: { available: true, version: '0.1.0' },
          gemini: { available: false }
        }
      }
    ],
    cliAccounts: [
      {
        id: 'acc-claude',
        engine: 'claude',
        enabled: true,
        platforms: { claude: true },
        quota: { dailyLimitTokens: 100000, usedTokensToday: 20000, remainingPct: 80 },
        stats: {}
      },
      {
        id: 'acc-codex',
        engine: 'codex',
        enabled: true,
        platforms: { codex: true },
        quota: { dailyLimitTokens: 100000, usedTokensToday: 95000, remainingPct: 0 },
        stats: { cooldownUntil: futureCd }
      }
    ],
    apiProviders: [
      { id: 'api-1', provider: 'openrouter', enabled: true, hasKey: true, stats: {} }
    ]
  });

  const byId = new Map(graph.items.map((x) => [x.id, x]));
  assert.equal(byId.get('local-ai')?.unlimited, true);
  assert.equal(byId.get('local-ai')?.remainingPct, 100);
  assert.equal(byId.get('local-ai')?.status, 'healthy');

  assert.equal(byId.get('claude')?.remainingPct, 80);
  assert.equal(byId.get('claude')?.status, 'healthy');
  assert.equal(byId.get('claude')?.recommendedForAi, true);

  assert.equal(byId.get('opencode')?.installed, true);
  assert.equal(byId.get('opencode')?.remainingPct, 100);

  assert.equal(byId.get('codex')?.remainingPct, 0);
  assert.equal(byId.get('codex')?.status, 'exhausted');
  assert.equal(byId.get('codex')?.recommendedForAi, false);

  assert.equal(byId.get('gemini')?.installed, false);
  assert.equal(byId.get('gemini')?.status, 'not_installed');

  assert.equal(graph.summary.localAiAvailable, true);
  assert.ok(['opencode', 'claude'].includes(graph.summary.bestCliId));
});

test('selectSmartComputeStrategy prioritizes idle strong Local GPU over external APIs and skips exhausted CLIs', () => {
  const roster = [
    {
      nodeId: 'node-win',
      nodeName: 'Tung-PC',
      isSelf: true,
      platform: 'win32',
      deviceType: 'desktop',
      ollamaAvailable: true,
      vramGb: 12,
      ramGb: 32,
      activeModel: 'qwen2.5-coder:14b',
      models: ['qwen2.5-coder:14b'],
      clis: ['codex', 'claude'],
      engines: ['local-ai', 'external-api', 'auto-rotate', 'codex', 'claude']
    }
  ];

  const mockPool = {
    getPublicState: () => ({
      rotation: { preferExternalApiOverLocal: false },
      apiProviders: [{ id: 'p1', name: 'OpenRouter', model: 'gpt-4o-mini', enabled: true, hasKey: true, inCooldown: false }],
      cliAccounts: []
    }),
    buildCliQuotaGraph: () => ({
      items: [
        { id: 'codex', kind: 'cli', installed: true, status: 'exhausted', remainingPct: 0 },
        { id: 'claude', kind: 'cli', installed: true, status: 'healthy', remainingPct: 85 }
      ]
    })
  };

  // Long coding prompt MUST NOT starve strong 12GB Local GPU!
  const longCodingPrompt = 'Hãy phân tích cấu trúc hệ thống và sửa lỗi refactor toàn bộ module server.mjs và app.js với đầy đủ unit test kiểm chứng chi tiết. '.repeat(3);
  const stratLocal = selectSmartComputeStrategy({ instruction: longCodingPrompt, roster, aiPool: mockPool });
  assert.equal(stratLocal.leadAi.engine, 'local-ai');
  assert.equal(stratLocal.leadAi.nodeId, 'node-win');

  // When user explicitly requests API/rotate, skip exhausted codex (0%) and pick healthy claude (85%)
  const stratRotate = selectSmartComputeStrategy({
    instruction: 'Dùng CLI xoay vòng phân tích nhanh',
    roster: [{ ...roster[0], ollamaAvailable: false, models: [], vramGb: 0 }],
    aiPool: {
      ...mockPool,
      getPublicState: () => ({ rotation: { preferExternalApiOverLocal: false }, apiProviders: [], cliAccounts: [] })
    }
  });
  assert.equal(stratRotate.leadAi.engine, 'auto-rotate');
  assert.equal(stratRotate.leadAi.model, 'claude');
});

test('SwarmOrchestrator reconciles zombie jobs on boot so DailyTaskManager detects idle and auto-triggers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-zombie-fix-'));
  try {
    // Seed a zombie "running" job from a previous crashed/restarted session
    fs.writeFileSync(path.join(tmpDir, 'swarm.jobs.json'), JSON.stringify([
      {
        id: 'swarm-zombie-1',
        status: 'running',
        startedAt: new Date(Date.now() - 3600000).toISOString(),
        subtasks: [{ id: 's1', status: 'running' }]
      }
    ]), 'utf8');

    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      getConfig: () => ({ nodeId: 'pc-1', nodeName: 'Tung-PC' }),
      getLinkedNodes: async () => [],
      resolveTarget: () => null,
      peerAuthHeaders: () => ({})
    });

    const reconciled = orch.getJob('swarm-zombie-1');
    assert.equal(reconciled.status, 'error');
    assert.equal(reconciled.subtasks[0].status, 'error');
    assert.equal(orch.isJobActiveInMemory('swarm-zombie-1'), false);

    // Now verify DailyTaskManager computes idle cleanly and fires machines_idle task!
    let fakeNow = new Date(2026, 11, 7, 11, 0, 0);
    const fakeMatrix = { getSnapshot: () => ({ activeCount: 0, nodes: [{ nodeId: 'pc-1', state: 'idle' }] }) };
    const dtMgr = new DailyTaskManager({
      storagePath: path.join(tmpDir, 'daily-tasks.json'),
      getConfig: () => ({ nodeId: 'pc-1', nodeName: 'Tung-PC' }),
      getLinkedNodes: async () => [{
        nodeId: 'pc-1',
        nodeName: 'Tung-PC',
        online: true,
        platform: 'win32',
        ollama: { available: true, models: [{ name: 'qwen2.5-coder:14b' }] }
      }],
      swarm: orch,
      matrix: fakeMatrix,
      nowProvider: () => fakeNow
    });

    const submitted = [];
    orch.submitChatRequest = async (req) => {
      submitted.push(req);
      return { ok: true, job: { id: 'swarm-daily-ok', status: 'done', finishedAt: fakeNow.toISOString(), finalSummary: 'OK' } };
    };

    const task = dtMgr.saveTask({
      title: 'Tận dụng Local AI khi rảnh',
      prompt: 'Rà soát code trên {{idle_nodes}}',
      enabled: true,
      startTime: '08:00',
      endTime: '22:00',
      conditions: ['machines_idle'],
      idleMinutes: 5,
      cooldownMin: 60
    });

    fakeNow = new Date(2026, 11, 7, 11, 6, 0);
    const tickRes = await dtMgr.tick();
    assert.equal(tickRes.cluster.isClusterIdle, true);
    assert.ok(tickRes.cluster.idleForMin >= 5);
    assert.equal(tickRes.triggered.length, 1);
    assert.equal(tickRes.triggered[0].taskId, task.id);
    assert.equal(submitted.length, 1);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('Frontend HTML & app.js expose AI CLI filter, Quota Graph, and Workflow Local AI / Daily Task diagnostics', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(html, /id="msw-filter-bar"/);
  assert.match(html, /id="wf-quota-graph"/);
  assert.match(html, /id="ap-quota-graph"/);
  assert.match(html, /id="wf-local-ai-grid"/);
  assert.match(html, /id="wf-daily-diag"/);
  assert.match(html, /id="btn-wf-trigger-daily"/);

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /function renderCliQuotaGraph\(/);
  assert.match(appJs, /function renderWorkflowLocalAndDaily\(/);
  assert.match(appJs, /\/api\/ai-pool\/quota-graph\/probe/);
});

test('getEnhancedEnv merges mixed-case Path without duplicates and resolves Windows cmd.exe cleanly', async () => {
  const sep = process.platform === 'win32' ? ';' : ':';
  const sampleExisting = process.platform === 'win32' ? 'C:\\CustomTools\\bin;C:\\Windows\\System32' : '/custom/tools/bin:/usr/bin';
  const mergedEnv = getEnhancedEnv({
    Path: sampleExisting,
    SystemRoot: 'C:\\Windows'
  });

  const pathKeys = Object.keys(mergedEnv).filter((k) => k.toLowerCase() === 'path');
  assert.deepEqual(pathKeys, ['PATH']);

  const entries = mergedEnv.PATH.split(sep).filter(Boolean);
  assert.ok(entries.includes(path.dirname(process.execPath)));
  assert.ok(
    entries.some((p) => (process.platform === 'win32' ? p.toLowerCase() === 'c:\\customtools\\bin' : p === '/custom/tools/bin')),
    'preserves original Path entries'
  );

  if (process.platform === 'win32') {
    assert.ok(entries.some((p) => p.toLowerCase().includes('\\system32')));
    const cmdExe = resolveWindowsCmd();
    const psExe = resolveWindowsPowerShell();
    assert.ok(fs.existsSync(cmdExe), `resolveWindowsCmd() exists: ${cmdExe}`);
    assert.ok(fs.existsSync(psExe), `resolveWindowsPowerShell() exists: ${psExe}`);

    const realEnv = getEnhancedEnv();
    const { stdout } = await execFileAsync(cmdExe, ['/d', '/s', '/c', 'echo', 'ok'], {
      env: realEnv,
      windowsHide: true
    });
    assert.match(stdout.trim(), /ok/i);
  }
});
