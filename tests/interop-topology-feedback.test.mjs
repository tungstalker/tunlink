import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FeedbackForumManager } from '../src/feedback-forum.mjs';
import { ActivityMatrix } from '../src/activity-matrix.mjs';
import { selectSmartComputeStrategy } from '../src/autonomous-router.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('FeedbackForumManager supports CRUD, dedupe, comments, status transitions, upvotes, and developer Markdown export', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-fb-'));
  try {
    const forum = new FeedbackForumManager({ dataDir: tmpDir });
    const p1 = forum.createPost({
      title: 'Kênh Gemini CLI bị cooldown không tự xoay vòng',
      category: 'bug',
      severity: 'high',
      authorType: 'user',
      authorName: 'Tun',
      component: 'Gemini CLI',
      body: 'Khi hết quota, job không chuyển sang Claude API.',
      reproSteps: '1. Hello ngoài dự án -> 2. Quota = 0%',
      expectedFix: 'Tự fallback qua API / CLI còn quota.'
    });
    assert.ok(p1.id.startsWith('fb-'));
    assert.equal(p1.status, 'open');

    // Dedupe window increments occurrences instead of duplicating open thread
    const p1Dup = forum.createPost(
      {
        title: 'Kênh Gemini CLI bị cooldown không tự xoay vòng',
        category: 'ai-incident',
        authorType: 'ai',
        body: 'Duplicate event'
      },
      { dedupeWindowMs: 60000 }
    );
    assert.equal(p1Dup.id, p1.id);
    assert.equal(p1Dup.occurrences, 2);

    const p2 = forum.createPost({
      title: 'Tối ưu tốc độ Strata',
      category: 'optimize',
      authorType: 'ai',
      authorName: 'Strata Monitor',
      body: 'Giữ KV cache ổn định.'
    });
    assert.equal(forum.list({ category: 'ai-incident' }).length, 0);
    assert.equal(forum.list({ category: 'optimize' }).length, 1);

    forum.addComment(p1.id, { authorType: 'ai', authorName: 'Reviewer', body: 'Kiểm tra src/swarm.mjs escalateFromLocalAi' });
    forum.upvote(p1.id);
    forum.updateStatus(p1.id, 'testing');

    const stats = forum.getStats();
    assert.equal(stats.total, 2);
    assert.equal(stats.testing, 1);
    assert.equal(stats.fromAi, 1);

    const md = forum.exportMarkdownReport();
    assert.match(md, /\[TESTING\]\[BUG\]\[high\]/);
    assert.match(md, /escalateFromLocalAi/);

    forum.deletePost(p2.id);
    assert.equal(forum.list().length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ActivityMatrix tracks channel signals (no-signal alerts -> ok recovery), quota, and setupCompliance', () => {
  const mtx = new ActivityMatrix();
  mtx.recordChannelSignal('node-3080', 'claude', {
    status: 'no-signal',
    error: 'Claude CLI timeout 401',
    hint: 'Đăng nhập lại Claude CLI'
  });

  const nodes = [
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      preferredLocalEngine: 'strata',
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }], loadedModels: [] },
      strata: { available: false, installed: true, models: [] },
      agents: {
        claude: { id: 'claude', available: true, version: '1.0.5' }
      },
      clis: ['claude']
    }
  ];

  const poolState = {
    apiProviders: [],
    webAiChannels: [],
    cliAccounts: [{ id: 'acc-1', engine: 'claude', label: 'Work', email: 'tun@example.com', enabled: true, inCooldown: false, remainingPct: 82 }],
    nodeAssignmentsMap: { 'node-3080': { nodeId: 'node-3080', dedicatedCli: 'claude', effectiveCli: 'claude', accountEmail: 'tun@example.com' } }
  };

  const snap1 = mtx.getSnapshot(nodes, poolState, {
    quotaGraph: { items: [{ id: 'claude', remainingPct: 82, usedPct: 18, status: 'ok' }] }
  });
  assert.ok(snap1.signalAlerts.some((a) => a.serviceId === 'strata-ai' && a.status === 'no-signal'));
  assert.ok(snap1.signalAlerts.some((a) => a.serviceId === 'claude' && /timeout 401/.test(a.error)));
  const n1 = snap1.nodes[0];
  assert.equal(n1.setupCompliance.ok, false);
  const claudeSvc = n1.aiServices.find((s) => s.id === 'claude');
  assert.equal(claudeSvc.quota.remainingPct, 82);
  assert.equal(claudeSvc.setupCompliance.ok, true);

  // Recovery clears signal alert on that channel
  mtx.recordChannelSignal('node-3080', 'claude', { status: 'ok', engine: 'claude' });
  const snap2 = mtx.getSnapshot(nodes, poolState, {
    quotaGraph: { items: [{ id: 'claude', remainingPct: 82, usedPct: 18, status: 'ok' }] }
  });
  assert.ok(!snap2.signalAlerts.some((a) => a.serviceId === 'claude'));
});

test('Autonomous router handles online model interop & dead-Strata failover without dying', () => {
  const roster = [
    {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true,
      platform: 'linux',
      deviceType: 'desktop',
      preferredLocalEngine: 'strata',
      ollamaAvailable: true,
      strataAvailable: false,
      activeModel: 'qwen4:35b-a3b',
      models: ['qwen4:35b-a3b'],
      vramGb: 12,
      ramGb: 64,
      clis: ['claude', 'gemini']
    }
  ];

  const poolOnline = {
    getPublicState: () => ({
      rotation: { preferExternalApiOverLocal: false, autoEscalateLocalToApi: true, rotateWithWebAi: true },
      apiProviders: [
        { id: 'prov-gem', provider: 'gemini', name: 'Gemini API', model: 'gemini-2.5-flash', enabled: true, hasKey: true, inCooldown: false }
      ],
      cliAccounts: [],
      webAiChannels: []
    }),
    buildCliQuotaGraph: () => ({ items: [{ id: 'claude', remainingPct: 90, status: 'ok' }] })
  };

  // Explicit online request while pinned to local-ai switches cleanly to external-api
  const onlineStrat = selectSmartComputeStrategy({
    instruction: 'Hãy gọi model online qua API để trả lời câu hỏi này',
    roster,
    aiPool: poolOnline,
    preferredLead: { nodeId: 'node-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' }
  });
  assert.equal(onlineStrat.leadAi.engine, 'external-api');

  // Pinned to dead Strata falls back to healthy Ollama automatically
  const deadStrataStrat = selectSmartComputeStrategy({
    instruction: 'Xin chào',
    roster,
    aiPool: poolOnline,
    preferredLead: { nodeId: 'node-3080', engine: 'strata', model: 'qwen3.8-flash-next-iq3_s' }
  });
  assert.equal(deadStrataStrat.leadAi.engine, 'local-ai');
});

test('UI & Backend wire Live Topology hover/signal alerts, probe-all-channels, NAS unlock & Software Feedback Forum menu', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const swarmJs = fs.readFileSync(path.join(ROOT_DIR, 'src/swarm.mjs'), 'utf8');

  assert.match(indexHtml, /data-tab="tab-feedback"[^>]*data-easy="1"/);
  assert.match(indexHtml, /id="topo-hover-tip"/);
  assert.match(indexHtml, /id="topo-signal-banner"/);
  assert.match(indexHtml, /id="btn-topo-probe-channels"/);
  assert.match(chatHtml, /href="\/feedback"/);

  assert.match(topoJs, /buildTelemetryHoverHtml/);
  assert.match(topoJs, /renderSignalBanner/);
  assert.match(topoJs, /data-topo-act="report-feedback"/);

  assert.match(appJs, /probeAllAiChannels/);
  assert.match(appJs, /openFeedbackPrefilled/);
  assert.match(appJs, /fetchFeedbackForum/);

  assert.match(serverJs, /'\/api\/ai-pool\/probe-all-channels'/);
  assert.match(serverJs, /pathname === '\/api\/feedback'/);
  assert.match(serverJs, /'feedback'/);

  assert.match(swarmJs, /extractFeedbackTagsFromReply/);
  assert.match(swarmJs, /buildWorklogIncidentPromptBlock/);
  assert.match(swarmJs, /if \(this\.cloudHub\)/);
});
