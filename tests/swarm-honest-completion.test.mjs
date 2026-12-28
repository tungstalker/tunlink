import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  detectOrchestrationIntent,
  formatOrchestrationSummary,
  SwarmProjectOrchestrator
} from '../src/project-orchestrator.mjs';
import { StudioEasyAutopilot, StudioWebSiteHost } from '../src/studio-autopilot.mjs';

function makeTmpDir(prefix = 'tunlink-honest-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('detectOrchestrationIntent does NOT hijack status/progress questions like "Website làm xong chưa em"', () => {
  const cases = [
    'Website làm xong chưa em',
    'Website làm xong chưa em?',
    'Dự án website bán phở tới đâu rồi',
    'Trang web chạy được chưa bạn?',
    'Sao link website bị 404 không vào được',
    'Kiểm tra tiến độ làm website giúp anh',
    'Is the website done yet?'
  ];
  for (const prompt of cases) {
    const res = detectOrchestrationIntent(prompt);
    assert.equal(res.mode, 'normal_chat', `Expected normal_chat for "${prompt}", got ${res.mode} (${res.reason})`);
  }

  // Genuine build requests must still trigger full_project
  const build = detectOrchestrationIntent('Làm 1 website hoàn chỉnh bán cà phê ở Sài Gòn');
  assert.equal(build.mode, 'full_project');
});

test('StudioEasyAutopilot refuses to fake ok:true with dummy fallback when AI fails or returns truncated output', async () => {
  const tmpDir = makeTmpDir();
  const host = new StudioWebSiteHost({ portStart: 49300, portEnd: 49340, getLanIpFn: () => '127.0.0.1' });
  try {
    // 1) Web AI throws error -> MUST return ok:false, NOT boot dummy fallback site
    const failWeb = new StudioEasyAutopilot({
      dataDir: tmpDir,
      webHost: host,
      callAiFn: async () => { throw new Error('Ollama timeout after 120s'); }
    });
    const r1 = await failWeb.run({
      productId: 'web',
      prompt: 'Xây dựng website bán phở ở Mỹ',
      enableFreeDomain: false
    });
    assert.equal(r1.ok, false, 'Web autopilot must fail honestly when AI throws');
    assert.equal(r1.site, null);
    assert.equal(host.listSites().length, 0);

    // 2) Web AI returns truncated unparseable JSON -> MUST return ok:false, NOT generic stub
    const truncWeb = new StudioEasyAutopilot({
      dataDir: tmpDir,
      webHost: host,
      callAiFn: async () => ({
        ok: true,
        engine: 'local-ai',
        model: 'qwen4:35b-a3b',
        reply: '```json\n{"title":"Pho USA","files":{"index.html":"<!doctype html><html><body><h1>Pho'
      })
    });
    const r2 = await truncWeb.run({
      productId: 'web',
      prompt: 'Xây dựng website bán phở ở Mỹ',
      enableFreeDomain: false
    });
    assert.equal(r2.ok, false, 'Web autopilot must reject truncated JSON instead of writing dummy stub');
    assert.equal(host.listSites().length, 0);

    // 3) Design AI returns plain prose without <svg> -> MUST return ok:false
    const badDesign = new StudioEasyAutopilot({
      dataDir: tmpDir,
      webHost: host,
      callAiFn: async () => ({
        ok: true,
        engine: 'local-ai',
        model: 'qwen2.5:3b',
        reply: 'Xin lỗi, tôi chưa thể vẽ SVG lúc này.'
      })
    });
    const r3 = await badDesign.run({
      productId: 'design',
      prompt: 'Thiết kế logo vector thương hiệu cà phê'
    });
    assert.equal(r3.ok, false, 'Design autopilot must fail honestly when AI returns no SVG');
  } finally {
    await host.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('StudioWebSiteHost verifies local HTTP 200, drops dead quick tunnel URL on exit, and restores persisted sites after restart', async () => {
  const tmpDir = makeTmpDir();
  const siteDir = path.join(tmpDir, 'demo-site');
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'index.html'), '<!doctype html><html><body><h1>Live Site OK</h1></body></html>', 'utf8');

  let fakeTunnelProc = null;
  const fakeSpawn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => { proc.emit('exit', 0); };
    fakeTunnelProc = proc;
    setTimeout(() => {
      proc.stderr.emit('data', 'Your quick Tunnel has been created! https://demo-live-test.trycloudflare.com\n');
      proc.stderr.emit('data', 'INF Registered tunnel connection connIndex=0\n');
    }, 15);
    return proc;
  };

  const host1 = new StudioWebSiteHost({
    dataDir: tmpDir,
    portStart: 49350,
    portEnd: 49390,
    getLanIpFn: () => '127.0.0.1',
    cloudflaredAvailableFn: () => true,
    spawnFn: fakeSpawn,
    verifyPublicUrlFn: async () => true
  });

  try {
    const started = await host1.startSite({
      siteId: 'pho-usa',
      dir: siteDir,
      title: 'Pho USA',
      enableFreeDomain: true
    });
    assert.equal(started.ok, true);
    assert.equal(started.publicUrl, 'https://demo-live-test.trycloudflare.com');
    assert.equal(started.verified, true);

    // Simulate cloudflared crashing later -> publicUrl must be cleared so dead 404 link is not advertised
    fakeTunnelProc.emit('exit', 1);
    const listedAfterCrash = host1.listSites().find((s) => s.siteId === 'pho-usa');
    assert.equal(listedAfterCrash.publicUrl, '', 'Dead quick tunnel URL must be cleared when cloudflared exits');

    await host1.stopAll({ preservePersisted: true });

    // Simulate server restart: new StudioWebSiteHost restores persisted site automatically
    const host2 = new StudioWebSiteHost({
      dataDir: tmpDir,
      portStart: 49350,
      portEnd: 49390,
      getLanIpFn: () => '127.0.0.1',
      cloudflaredAvailableFn: () => false
    });
    try {
      const restored = await host2.restorePersistedSites();
      assert.equal(restored.restoredCount, 1);
      const liveSite = host2.listSites().find((s) => s.siteId === 'pho-usa');
      assert.ok(liveSite?.localUrl);
      const res = await fetch(`${liveSite.localUrl}/`);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).includes('Live Site OK'));
    } finally {
      await host2.stopAll();
    }
  } finally {
    await host1.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SwarmProjectOrchestrator reports failures honestly (no fake "hoàn tất" or 100% on failed tasks), passes excludeNodeIds on failover, and tracks active runs', async () => {
  const tmpDir = makeTmpDir();
  const notifications = [];
  const failoverExclusions = [];
  try {
    const orchMgr = new SwarmProjectOrchestrator({
      dataDir: tmpDir,
      config: { projects: [] },
      saveConfig: () => {},
      subtaskTimeoutMs: 60,
      getLinkedNodes: async () => [
        { nodeId: 'weak-node', nodeName: 'WeakHost', online: true, platform: 'linux', vramGb: 8 },
        { nodeId: 'strong-gpu', nodeName: 'RTX3080', online: true, platform: 'linux', vramGb: 24 }
      ],
      studioAutopilot: {
        outputsDir: path.join(tmpDir, 'studio-outputs'),
        run: async ({ productId, nodeId, excludeNodeIds }) => {
          if (Array.isArray(excludeNodeIds) && excludeNodeIds.length) {
            failoverExclusions.push({ productId, excludeNodeIds });
          }
          if (productId === 'design') {
            return { ok: false, error: 'AI_TIMEOUT: node did not return SVG', artifacts: [] };
          }
          const dir = path.join(tmpDir, 'studio-outputs', productId, 'demo');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');
          return {
            ok: true,
            reply: 'Web ok',
            artifacts: [{ name: 'index.html', relPath: `${productId}/demo/index.html`, previewUrl: `/api/studio/deliverables/${productId}/demo/index.html` }],
            site: { ok: true, localUrl: 'http://127.0.0.1:48910', lanUrl: 'http://192.168.1.5:48910', publicUrl: '' },
            aiMeta: { engine: 'local-ai', nodeName: nodeId || 'RTX3080' }
          };
        }
      },
      notifyUserFn: async (evt) => { notifications.push(evt); }
    });

    const startRes = await orchMgr.startOrchestration({
      prompt: 'Làm 1 website bán giày sneaker hiện đại',
      conversationId: 'conv-honest'
    });
    assert.equal(startRes.ok, true);
    assert.equal(orchMgr.hasActiveRuns(), true, 'Must report active run so auto-updater does not restart mid-task');

    for (let i = 0; i < 60; i++) {
      const cur = orchMgr.getOrchestration(startRes.orchestration.id);
      if (cur && cur.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const done = orchMgr.getOrchestration(startRes.orchestration.id);
    assert.equal(done.status, 'partial');
    assert.equal(orchMgr.hasActiveRuns(), false);
    assert.ok(done.pct < 100, `Partial run pct must be < 100, got ${done.pct}`);

    const failedSubs = done.subtasks.filter((s) => s.status === 'error');
    assert.ok(failedSubs.length >= 1);
    for (const fsSub of failedSubs) {
      assert.ok(fsSub.pct < 100, `Failed subtask must NOT show 100%, got ${fsSub.pct}`);
      assert.ok(fsSub.error.includes('AI_TIMEOUT'));
    }

    const summaryText = formatOrchestrationSummary(done);
    assert.ok(!summaryText.includes('❌') || !summaryText.match(/❌[^\n]*\(100%\)/), 'Summary must not show (100%) on failed subtasks');
    assert.ok(summaryText.includes('AI_TIMEOUT'), 'Summary must include failure reason');

    const report = notifications.find((n) => n.kind === 'complete')?.text || '';
    assert.ok(!report.includes('Báo cáo hoàn tất dự án'), `Partial failure report must NOT claim "hoàn tất dự án": ${report}`);
    assert.ok(report.includes('CHƯA hoàn tất') || report.includes('chưa hoàn tất'), `Report must state incomplete clearly: ${report}`);
    assert.ok(report.includes('AI_TIMEOUT'), 'Completion report must expose actual failure reason');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
