import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-wlaudit-test-'));
process.env.TUNLINK_DATA_DIR = tempDataDir;

const { ROOT_DIR } = await import('../src/config.mjs');
const {
  WorkLogManager,
  analyzeWorklogEntryHealth,
  localDateKeyFromValue,
  shiftLocalDateKey
} = await import('../src/worklog.mjs');
const { LogAuditor } = await import('../src/log-auditor.mjs');
const { DailyTaskManager } = await import('../src/daily-tasks.mjs');
const { validateWorkerPatch, hasPlaceholderOrMissingTool } = await import('../src/executor.mjs');
const { SwarmOrchestrator, applyHostProjectPatches } = await import('../src/swarm.mjs');
const { runComputerControlSequence } = await import('../src/autonomous-router.mjs');
const { ModelCatalogManager } = await import('../src/model-catalog.mjs');

test.after(() => {
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  } catch {}
});

test('WorkLogManager filters issues, hidden anomalies, yesterday, custom dates, and >200 entries', () => {
  const fixedNow = new Date(2026, 11, 6, 18, 0, 0);
  const yesterdayIso = new Date(2026, 11, 5, 14, 30, 0).toISOString();
  const todayIso = new Date(2026, 11, 6, 10, 0, 0).toISOString();

  const mgr = new WorkLogManager({
    getConfig: () => ({ nodeId: 'n1', nodeName: 'Node-1' }),
    nowProvider: () => fixedNow
  });
  mgr.clearAll();

  // Seed 260 done entries today so older yesterday entries sit past index 200
  for (let i = 0; i < 260; i++) {
    mgr.entries.push({
      id: `wlog-ok-${i}`,
      nodeId: 'n1',
      nodeName: 'Node-1',
      agent: 'agent',
      title: `Task ok ${i}`,
      report: 'Completed cleanly',
      status: 'done',
      createdAt: todayIso
    });
  }

  // Yesterday entries: 1 explicit error, 1 hidden anomaly inside done, 1 clean done
  mgr.entries.push({
    id: 'wlog-y-err',
    nodeId: 'n1',
    nodeName: 'Node-1',
    agent: 'worker',
    title: 'Yesterday explicit error',
    report: 'AI Hub error (404): model not found',
    status: 'error',
    createdAt: yesterdayIso
  });
  mgr.entries.push({
    id: 'wlog-y-hidden',
    nodeId: 'n2',
    nodeName: 'Node-2',
    agent: 'worker',
    title: 'Sửa lỗi & tối ưu',
    report: 'Không thể sửa hoặc chạy build/test thực tế trong phiên này vì không có công cụ đọc/ghi file.',
    status: 'done',
    createdAt: yesterdayIso
  });
  mgr.entries.push({
    id: 'wlog-y-ok',
    nodeId: 'n2',
    nodeName: 'Node-2',
    agent: 'worker',
    title: 'Yesterday clean work',
    report: 'All checks passed',
    status: 'done',
    createdAt: yesterdayIso
  });

  // 1. Cap > 200 works (returns all 263 entries)
  const all = mgr.list({ limit: 500 });
  assert.equal(all.length, 263);

  // 2. Filtering yesterday + issues returns BOTH explicit error AND hidden anomaly, even past index 200!
  const yIssues = mgr.listWithMeta({ range: 'yesterday', status: 'issues', limit: 500 });
  assert.equal(yIssues.entries.length, 2);
  assert.deepEqual(
    yIssues.entries.map((e) => e.id).sort(),
    ['wlog-y-err', 'wlog-y-hidden']
  );
  assert.equal(yIssues.summary.yesterdayCount, 3);
  assert.equal(yIssues.summary.issuesCount, 2);
  assert.equal(yIssues.summary.anomalyCount, 1);

  // 3. Filtering exact custom date works
  const yKey = shiftLocalDateKey(-1, fixedNow);
  assert.equal(yKey, localDateKeyFromValue(yesterdayIso));
  const customRes = mgr.list({ date: yKey, status: 'anomaly', limit: 500 });
  assert.equal(customRes.length, 1);
  assert.equal(customRes[0].id, 'wlog-y-hidden');

  // 4. Auto-promotion on non-manual addReport prevents silent 'done' for crash/missing-tool outputs
  const autoWarn = mgr.addReport({
    title: 'Run shell check',
    report: "'curl' is not recognized as an internal or external command\nCommand failed: curl http://localhost",
    status: 'done',
    source: 'swarm-worker',
    broadcast: false
  });
  assert.equal(autoWarn.status, 'error');

  const autoToolWarn = mgr.addReport({
    title: 'Survey project',
    report: 'Không thể truy cập thực tế D:\\proj vì không có công cụ đọc/ghi file.',
    status: 'done',
    source: 'swarm-worker',
    broadcast: false
  });
  assert.equal(autoToolWarn.status, 'warning');

  const healthCheck = analyzeWorklogEntryHealth({
    status: 'error',
    title: 'Swarm',
    report: '✅ **Hoàn thành điều phối:** worker failed'
  });
  assert.equal(healthCheck.hasAnomaly, true);
  assert.equal(healthCheck.reasonCode, 'contradictory-lead-summary');
});

test('DailyTaskManager listLogs supports yesterday, issues, and anomaly filters', () => {
  const fixedNow = new Date(2026, 11, 6, 15, 0, 0);
  const yKey = shiftLocalDateKey(-1, fixedNow);
  const dtPath = path.join(tempDataDir, 'dt-audit-test.json');
  const mgr = new DailyTaskManager({
    storagePath: dtPath,
    nowProvider: () => fixedNow
  });
  mgr.state.runs = [
    {
      id: 'r-y-err',
      taskId: 't1',
      taskTitle: 'Check UI',
      status: 'error',
      dateKey: yKey,
      startedAt: new Date(2026, 11, 5, 11, 0, 0).toISOString(),
      summary: 'Error 500',
      report: 'Error 500'
    },
    {
      id: 'r-y-anom',
      taskId: 't1',
      taskTitle: 'Check code',
      status: 'done',
      dateKey: yKey,
      startedAt: new Date(2026, 11, 5, 10, 0, 0).toISOString(),
      summary: 'no output produced',
      report: 'jetski: no output produced'
    }
  ];

  const yIssues = mgr.listLogs({ date: 'yesterday', status: 'issues' });
  assert.equal(yIssues.logs.length, 2);
  const yAnom = mgr.listLogs({ date: 'yesterday', status: 'anomaly' });
  assert.equal(yAnom.logs.length, 1);
  assert.equal(yAnom.logs[0].id, 'r-y-anom');
});

test('validateWorkerPatch and applyHostProjectPatches block placeholders, bogus paths, shrink, and broken syntax', async () => {
  assert.equal(validateWorkerPatch('src/cli.mjs', 'Nội dung mới hoặc đã chỉnh sửa của file cli.mjs').ok, false);
  assert.equal(validateWorkerPatch('AGENTS.md', 'TOÀN BỘ nội dung file mới hoặc đã chỉnh sửa').ok, false);
  assert.equal(validateWorkerPatch('file_bị_lỗi.js', 'module.exports = {};').ok, false);
  assert.equal(validateWorkerPatch('src/bad.mjs', 'const x = {;').ok, false);
  assert.equal(validateWorkerPatch('package.json', '{bad json').ok, false);
  assert.equal(validateWorkerPatch('src/a.mjs', '// short', 'x'.repeat(500)).ok, false);

  assert.equal(validateWorkerPatch('src/good.mjs', 'export const ok = 42;\n').ok, true);
  assert.equal(validateWorkerPatch('data.json', '{"ok":true}').ok, true);
  assert.equal(hasPlaceholderOrMissingTool('Không có công cụ đọc/ghi trong phiên này'), true);

  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-proj-guard-'));
  try {
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'src', 'real.mjs'), 'export function real() { return 1; }\n', 'utf8');

    const res = await applyHostProjectPatches(
      { projects: [{ id: 'p1', name: 'P1', path: projDir }] },
      'p1',
      [
        { path: 'src/real.mjs', content: 'Nội dung mới hoặc đã chỉnh sửa của file real.mjs' },
        { path: 'src/new.mjs', content: 'export const ok = true;\n' }
      ]
    );
    assert.deepEqual(res.applied, ['src/new.mjs']);
    assert.equal(res.rejected.length, 1);
    assert.equal(
      fs.readFileSync(path.join(projDir, 'src', 'real.mjs'), 'utf8'),
      'export function real() { return 1; }\n',
      'Original file must remain untouched when placeholder patch is rejected'
    );
  } finally {
    try { fs.rmSync(projDir, { recursive: true, force: true }); } catch {}
  }
});

// Helper dừng child process an toàn: SIGTERM -> đợi event 'exit' tối đa 1500ms -> fallback SIGKILL.
// Tránh tình trạng rmSync thư mục data ngay khi child còn giữ file handle (Windows EPERM) hoặc test treo.
const trackedChildren = new Set();

async function stopChild(child, timeoutMs = 1500) {
  if (!child) return;
  trackedChildren.add(child);
  if (child.exitCode !== null || child.signalCode !== null) {
    trackedChildren.delete(child);
    return;
  }
  const exited = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
    child.once('error', () => { clearTimeout(timer); resolve(false); });
  });
  try { child.kill('SIGTERM'); } catch {}
  const exitedOk = await exited;
  trackedChildren.delete(child);
  if (!exitedOk) {
    try { child.kill('SIGKILL'); } catch {}
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    for (const c of trackedChildren) { try { c.kill(sig); } catch {} }
  });
}

test('runComputerControlSequence propagates shell failure ok=false and ModelCatalog uses worklog.addReport', async () => {
  const res = await runComputerControlSequence({
    actions: [{ action: 'shell', command: 'node -e "process.exit(2)"' }]
  });
  assert.equal(res.ok, false);

  const logged = [];
  const mc = new ModelCatalogManager({
    storagePath: path.join(tempDataDir, 'mcat.json'),
    markdownPath: path.join(tempDataDir, 'mcat.md'),
    getConfig: () => ({ nodeId: 'n1', nodeName: 'N1', ollamaUrl: 'http://127.0.0.1:1' }),
    getLinkedNodes: async () => [],
    worklog: {
      addReport: (entry) => logged.push(entry)
    }
  });
  // Stub probeLocalMachine: refreshAll() bình thường gọi detectAllAiClis(true) + probeCliEngineModels()
  // quét mọi CLI thật trên máy (~29.8s). Test này chỉ cần xác nhận worklog.addReport được gọi
  // với source === 'model-catalog', nên stub trả về rỗng để chạy trong ~5ms.
  mc.probeLocalMachine = async () => ({ entries: [] });
  await mc.refreshAll({ includePeers: false, reason: 'test' });
  assert.equal(logged.length, 1);
  assert.equal(logged[0].source, 'model-catalog');
});

test('SwarmOrchestrator reapStaleJobs prevents done overwrite and marks partial failure as warning', async () => {
  const tmpSwarmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-reap-'));
  try {
    const wlReports = [];
    const orch = new SwarmOrchestrator({
      dataDir: tmpSwarmDir,
      getConfig: () => ({ nodeId: 'self', nodeName: 'Self', activeModel: 'm1', ollamaUrl: 'http://127.0.0.1:1' }),
      getLinkedNodes: async () => [
        {
          nodeId: 'self',
          nodeName: 'Self',
          isSelf: true,
          online: true,
          platform: 'win32',
          deviceType: 'desktop',
          ollama: { available: true, models: [{ name: 'm1' }] },
          activeModel: 'm1',
          gpu: { name: 'GPU', vramGb: 12 },
          ram: { totalGb: 32 },
          agents: {},
          projects: []
        }
      ],
      resolveTarget: () => ({ isSelf: true, node: { nodeId: 'self', nodeName: 'Self', online: true } }),
      peerAuthHeaders: () => ({}),
      worklog: { addReport: (r) => wlReports.push(r), list: () => [] }
    });

    // 1. Reap stale job adds to cancelledJobs
    const staleJob = {
      id: 'swarm-stale-1',
      status: 'running',
      startedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      workflow: { stages: [{ id: 'done', status: 'pending' }] }
    };
    orch.jobs.unshift(staleJob);
    const reaped = orch.reapStaleJobs(20 * 60 * 1000);
    assert.equal(reaped, 1);
    assert.equal(staleJob.status, 'error');
    assert.equal(orch.cancelledJobs.has('swarm-stale-1'), true);

    // 2. Partial worker failure produces status='warning' and warning header
    orch.callNodeAi = async () => ({
      ok: true,
      nodeId: 'self',
      nodeName: 'Self',
      engine: 'local-ai',
      model: 'm1',
      reply: JSON.stringify({
        mode: 'delegate',
        planSummary: 'Test partial failure',
        subtasks: [
          { id: 's1', title: 'Step 1', role: 'researcher', deps: [], targetNodeId: 'self', engine: 'local-ai', instruction: 'ok' },
          { id: 's2', title: 'Step 2', role: 'coder', deps: ['s1'], targetNodeId: 'self', engine: 'local-ai', instruction: 'fail' }
        ]
      })
    });
    orch.dispatchWorkerSubtask = async ({ instruction }) => {
      // Match only the subtask's own instruction prefix (the injected swarm handoff block
      // mentions the planSummary, which itself contains the word "failure").
      if (String(instruction || '').startsWith('fail')) throw new Error('Simulated worker error');
      return { ok: true, output: 'Step 1 passed', patches: [], durationMs: 5 };
    };

    const { job } = await orch.submitChatRequest({ text: 'Run test partial', mode: 'swarm' });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !['done', 'warning', 'error', 'cancelled'].includes(job.status)) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(job.status, 'warning');
    assert.match(job.finalSummary, /^⚠️/);
    const leadLog = wlReports.find((r) => r.source === 'swarm-lead');
    assert.equal(leadLog?.status, 'warning');
  } finally {
    fs.rmSync(tmpSwarmDir, { recursive: true, force: true });
  }
});

test('SwarmOrchestrator stops healing when the same failure repeats on the same node', async () => {
  const tmpSwarmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-heal-'));
  try {
    const orch = new SwarmOrchestrator({
      dataDir: tmpSwarmDir,
      getConfig: () => ({ nodeId: 'self', nodeName: 'Self', activeModel: 'm1', ollamaUrl: 'http://127.0.0.1:1' }),
      getLinkedNodes: async () => [
        {
          nodeId: 'self', nodeName: 'Self', isSelf: true, online: true, platform: 'win32', deviceType: 'desktop',
          ollama: { available: true, models: [{ name: 'm1' }] }, activeModel: 'm1',
          gpu: { name: 'GPU', vramGb: 12 }, ram: { totalGb: 32 }, agents: {}, projects: []
        }
      ],
      resolveTarget: () => ({ isSelf: true, node: { nodeId: 'self', nodeName: 'Self', online: true } }),
      peerAuthHeaders: () => ({}),
      worklog: { addReport: () => {}, list: () => [] }
    });
    orch.callNodeAi = async () => ({
      ok: true, nodeId: 'self', nodeName: 'Self', engine: 'local-ai', model: 'm1',
      reply: JSON.stringify({
        mode: 'delegate', planSummary: 'Single node dead endpoint',
        subtasks: [
          { id: 's1', title: 'Only step', role: 'coder', deps: [], targetNodeId: 'self', engine: 'local-ai', instruction: 'work' }
        ]
      })
    });
    let calls = 0;
    orch.dispatchWorkerSubtask = async () => {
      calls++;
      throw new Error('Không kết nối được AI (http://127.0.0.1:1/api/chat): bad port');
    };

    const startedMs = Date.now();
    const { job } = await orch.submitChatRequest({ text: 'Run single dead node', mode: 'swarm' });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !['done', 'warning', 'error', 'cancelled'].includes(job.status)) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const elapsed = Date.now() - startedMs;
    assert.equal(job.status, 'error');
    assert.ok(calls <= 2, `expected at most 2 attempts, got ${calls}`);
    assert.ok(elapsed < 8000, `expected a fast bail-out, took ${elapsed}ms`);
  } finally {
    fs.rmSync(tmpSwarmDir, { recursive: true, force: true });
  }
});

test('LogAuditor scans anomalies, verifies fixes, formats Markdown, and passes live HTTP audit/telemetry checks', async () => {
  const auditor = new LogAuditor({
    dataDir: tempDataDir,
    rootDir: ROOT_DIR,
    worklog: {
      entries: [
        {
          id: 'w1',
          status: 'done',
          nodeName: 'N1',
          title: 'Test write',
          report: 'Nội dung mới hoặc đã chỉnh sửa của file cli.mjs',
          createdAt: new Date().toISOString()
        }
      ]
    },
    dailyTasks: { state: { runs: [] } },
    swarm: { jobs: [] },
    selfEvolve: {
      state: {
        issues: [
          {
            id: 'iss-1',
            status: 'open',
            count: 5,
            source: 'server',
            title: 'Server 500 tại GET /api/mesh/telemetry?nodeId=br-12345678: fetch failed',
            detail: 'fetch failed',
            createdAt: new Date().toISOString()
          }
        ]
      }
    },
    watchdog: { getState: () => ({ incidents: [] }) }
  });

  const scanRes = auditor.scan();
  assert.equal(scanRes.ok, true);
  assert.ok(scanRes.findings.some((f) => f.id === 'audit-worker-placeholder-overwrite'));
  assert.ok(scanRes.findings.some((f) => f.id === 'audit-telemetry-500-bridge'));
  const md = auditor.toMarkdown(scanRes);
  assert.match(md, /Báo cáo Kiểm chứng Bất thường Log Công Việc TunLink/);

  const rt = await auditor.runRetest();
  assert.equal(rt.ok, true, JSON.stringify(rt.checks));

  // Live isolated server HTTP check for /audit, /api/worklog, /api/worklog/audit, and /api/mesh/telemetry?nodeId=br-...
  const srvDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-http-'));
  const port = 52000 + Math.floor(Math.random() * 6000);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(srvDataDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-audit-http',
      nodeName: 'Audit-HTTP',
      defaultNodeName: 'Audit-HTTP',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: {},
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
      trustedPeers: {
        'br-98504392fe': {
          nodeId: 'br-98504392fe',
          nodeName: 'Browser Client',
          deviceType: 'browser',
          platform: 'web',
          httpPort: 0,
          lanUrl: '',
          remoteUrl: '',
          sharedSecret: 'secret-1'
        }
      },
      blockedPeers: [],
      manualPeers: [],
      projects: []
    }, null, 2),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: srvDataDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      TUNLINK_DISABLE_AUTOUPDATE: '1'
    },
    stdio: 'ignore'
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server must start');

    // 1. Browser node telemetry MUST NOT return 500!
    const telRes = await fetch(`${baseUrl}/api/mesh/telemetry?nodeId=br-98504392fe`);
    assert.equal(telRes.status, 200);
    const telData = await telRes.json();
    assert.equal(telData.unsupported, true);
    assert.equal(telData.isBrowserNode, true);

    // 2. /audit SPA route serves HTML
    const auditHtmlRes = await fetch(`${baseUrl}/audit`);
    assert.equal(auditHtmlRes.status, 200);
    const auditHtml = await auditHtmlRes.text();
    assert.match(auditHtml, /id="tab-audit"/);

    // 3. /api/worklog/audit?format=markdown returns Markdown report
    const mdRes = await fetch(`${baseUrl}/api/worklog/audit?format=markdown`);
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /Báo cáo Kiểm chứng Bất thường/);

    // 4. /api/worklog/report + /api/worklog?status=issues works
    await fetch(`${baseUrl}/api/worklog/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Warn check', report: 'no output produced', status: 'done', source: 'swarm-worker' })
    });
    const wlRes = await fetch(`${baseUrl}/api/worklog?status=issues&limit=500`);
    assert.equal(wlRes.status, 200);
    const wlJson = await wlRes.json();
    assert.equal(wlJson.ok, true);
    assert.equal(wlJson.entries.length, 1);
    assert.equal(wlJson.entries[0].status, 'warning');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(srvDataDir, { recursive: true, force: true }); } catch {}
  }
});
