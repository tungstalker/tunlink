import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MOBILE_REPORT_SETTINGS,
  MAX_PENDING_REPORTS_PER_NODE,
  MobileReportPushManager
} from '../src/mobile-report-push.mjs';

function makeTempFile(name = 'mobile-reports.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mrp-test-'));
  return { dir, file: path.join(dir, name) };
}

function makeFakeTunnel({ online = new Set(), profiles = {} } = {}) {
  const sent = [];
  return {
    sent,
    hasSession: (nodeId) => online.has(nodeId),
    getProfile: (nodeId) => profiles[nodeId] || null,
    getAllSessions: () => Array.from(online).map((nodeId) => ({ nodeId, profile: profiles[nodeId] || null })),
    pushAiReport: (nodeId, report) => {
      if (!online.has(nodeId)) return false;
      sent.push({ nodeId, report });
      return true;
    }
  };
}

test('MobileReportPushManager pushes immediately to online Android peers and skips desktop peers', () => {
  const { dir, file } = makeTempFile();
  try {
    const tunnel = makeFakeTunnel({
      online: new Set(['android-1', 'pc-1']),
      profiles: {
        'android-1': { nodeId: 'android-1', nodeName: 'Galaxy S24', platform: 'android', deviceType: 'mobile' },
        'pc-1': { nodeId: 'pc-1', nodeName: 'PC Hub', platform: 'linux', deviceType: 'desktop' }
      }
    });
    const mgr = new MobileReportPushManager({
      storagePath: file,
      getConfig: () => ({
        trustedPeers: {
          'android-1': { nodeId: 'android-1', nodeName: 'Galaxy S24', platform: 'android' },
          'pc-1': { nodeId: 'pc-1', nodeName: 'PC Hub', platform: 'linux' }
        }
      }),
      agentTunnel: tunnel
    });

    const out = mgr.pushReport({
      category: 'dailyTasks',
      title: 'Daily OK',
      summary: 'All done',
      body: 'Full details here'
    });
    assert.equal(out.ok, true);
    assert.deepEqual(out.pushedNodes, ['android-1']);
    assert.deepEqual(out.queuedNodes, []);
    assert.equal(tunnel.sent.length, 1);
    assert.equal(tunnel.sent[0].nodeId, 'android-1');
    assert.equal(tunnel.sent[0].report.title, 'Daily OK');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MobileReportPushManager queues offline Android reports and flushes on reconnect', () => {
  const { dir, file } = makeTempFile();
  try {
    const online = new Set();
    const tunnel = makeFakeTunnel({
      online,
      profiles: { 'android-1': { nodeId: 'android-1', nodeName: 'Pixel', platform: 'android' } }
    });
    const mgr = new MobileReportPushManager({
      storagePath: file,
      getConfig: () => ({
        trustedPeers: { 'android-1': { nodeId: 'android-1', nodeName: 'Pixel', platform: 'android' } }
      }),
      agentTunnel: tunnel
    });

    const out = mgr.pushReport({ category: 'alerts', title: 'Disk 82%', body: 'OS disk warning' });
    assert.deepEqual(out.pushedNodes, []);
    assert.deepEqual(out.queuedNodes, ['android-1']);
    assert.equal(mgr.getStatus().pendingCounts['android-1'], 1);

    online.add('android-1');
    const flushed = mgr.flushPendingForNode('android-1');
    assert.equal(flushed.ok, true);
    assert.equal(flushed.flushed, 1);
    assert.equal(flushed.remaining, 0);
    assert.equal(tunnel.sent.length, 1);
    assert.deepEqual(mgr.getStatus().reports[0].deliveredTo, ['android-1']);
    assert.deepEqual(mgr.getStatus().reports[0].queuedFor, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MobileReportPushManager honors global/category toggles and targetNodeIds filter', () => {
  const { dir, file } = makeTempFile();
  try {
    const online = new Set(['android-1', 'android-2']);
    const tunnel = makeFakeTunnel({ online });
    const mgr = new MobileReportPushManager({
      storagePath: file,
      getConfig: () => ({
        trustedPeers: {
          'android-1': { nodeId: 'android-1', platform: 'android' },
          'android-2': { nodeId: 'android-2', platform: 'android' }
        }
      }),
      agentTunnel: tunnel
    });

    assert.equal(DEFAULT_MOBILE_REPORT_SETTINGS.enabled, true);
    mgr.updateSettings({
      channels: { dailyTasks: false },
      targetNodeIds: ['android-2']
    });

    const skipped = mgr.pushReport({ category: 'dailyTasks', title: 'Skip me' });
    assert.equal(skipped.skipped, 'channel_disabled');
    assert.equal(tunnel.sent.length, 0);

    const sent = mgr.pushReport({ category: 'swarmTasks', title: 'Only A2' });
    assert.deepEqual(sent.pushedNodes, ['android-2']);

    mgr.updateSettings({ enabled: false });
    const disabled = mgr.pushReport({ category: 'alerts', title: 'Disabled' });
    assert.equal(disabled.skipped, 'disabled');
    assert.equal(tunnel.sent.length, 1);

    const bypassed = mgr.pushReport({ category: 'alerts', title: 'Manual test', bypassChannelCheck: true });
    assert.deepEqual(bypassed.pushedNodes, ['android-2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MobileReportPushManager enforces pending queue cap (25), stored report cap, read/clear, and persistence', () => {
  const { dir, file } = makeTempFile();
  try {
    const tunnel = makeFakeTunnel({ online: new Set() });
    const mgr = new MobileReportPushManager({
      storagePath: file,
      getConfig: () => ({
        trustedPeers: { 'android-1': { nodeId: 'android-1', platform: 'android' } }
      }),
      agentTunnel: tunnel
    });
    mgr.updateSettings({ maxStoredReports: 12 });
    for (let i = 1; i <= 30; i += 1) {
      mgr.pushReport({ category: 'alerts', title: `R${i}`, body: `Body ${i}` });
    }
    const st = mgr.getStatus();
    assert.equal(st.reports.length, 12);
    assert.equal(st.reports[0].title, 'R30');
    assert.equal(st.pendingCounts['android-1'], MAX_PENDING_REPORTS_PER_NODE);

    const reloaded = new MobileReportPushManager({
      storagePath: file,
      getConfig: () => ({
        trustedPeers: { 'android-1': { nodeId: 'android-1', platform: 'android' } }
      }),
      agentTunnel: tunnel
    });
    assert.equal(reloaded.getStatus().totalReports, 12);
    assert.equal(reloaded.markRead({ all: true }).unreadCount, 0);
    assert.equal(reloaded.clearReports({ clearPending: true }).totalReports, 0);
    assert.deepEqual(reloaded.getStatus().pendingCounts, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Direct mobile report push is wired across tunnel, server, Rust, Kotlin, and UI', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const tunnelSrc = fs.readFileSync(path.join(root, 'src/agent-tunnel.mjs'), 'utf8');
  assert.match(tunnelSrc, /pushAiReport\s*\(/);
  assert.match(tunnelSrc, /type:\s*'ai_report_notify'/);
  assert.match(tunnelSrc, /onPeerConnected/);

  const serverSrc = fs.readFileSync(path.join(root, 'src/server.mjs'), 'utf8');
  assert.match(serverSrc, /pathname\.startsWith\('\/api\/mobile\/reports\/'\)/);
  assert.match(serverSrc, /\/api\/mobile\/reports/);
  assert.match(serverSrc, /\/api\/mobile\/reports\/settings/);
  assert.match(serverSrc, /\/api\/mobile\/reports\/test/);
  assert.match(serverSrc, /new MobileReportPushManager/);

  const rustSrc = fs.readFileSync(path.join(root, 'mobile/rust/src/network.rs'), 'utf8');
  assert.match(rustSrc, /mtype == "ai_report_notify"/);
  assert.match(rustSrc, /platform_call\("ai_report_notify"/);

  const bridgeSrc = fs.readFileSync(path.join(root, 'mobile/android/app/src/main/java/com/tunlink/agent/RustBridge.kt'), 'utf8');
  assert.match(bridgeSrc, /"ai_report_notify"\s*->\s*showAiReportNotification/);
  assert.match(bridgeSrc, /tunlink_ai_reports/);

  const mainSrc = fs.readFileSync(path.join(root, 'mobile/android/app/src/main/java/com/tunlink/agent/MainActivity.kt'), 'utf8');
  assert.match(mainSrc, /EXTRA_AI_REPORT_ID/);
  assert.match(mainSrc, /handleAiReportIntent/);

  const htmlSrc = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.match(htmlSrc, /id="card-mobile-report-push"/);
  assert.match(htmlSrc, /id="btn-mrp-test"/);

  const appSrc = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.match(appSrc, /window\.loadMobileReportPush\s*=/);
});
