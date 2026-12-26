import test from 'node:test';
import assert from 'node:assert/strict';
import { MetricsRingBuffer, computeMetricsFromEntries } from '../src/metrics-ring.mjs';

test('MetricsRingBuffer bounds capacity, computes p50/p95, and raises threshold alerts', () => {
  const ring = new MetricsRingBuffer({ capacity: 16, p95WarnMs: 5000, errorRateWarn: 0.25, minSamplesForAlert: 4 });
  for (let i = 0; i < 20; i += 1) {
    ring.record({ latencyMs: i < 15 ? 1000 : 9000, ok: i % 3 !== 0, nodeId: i % 2 === 0 ? 'n1' : 'n2' });
  }
  const sum = ring.getSummary();
  assert.equal(sum.count, 16);
  assert.ok(sum.p95Ms >= 9000);
  assert.ok(sum.errorRate > 0.25);
  assert.equal(sum.byNode.length, 2);
  assert.ok(sum.alerts.some((a) => a.code === 'HIGH_P95_LATENCY'));
  assert.ok(sum.alerts.some((a) => a.code === 'HIGH_ERROR_RATE'));
});

test('computeMetricsFromEntries summarizes swarm dispatch telemetry entries cleanly', () => {
  const sum = computeMetricsFromEntries([
    { ts: new Date().toISOString(), duration_ms: 400, ok: true, node_id: 'light-1' },
    { ts: new Date().toISOString(), duration_ms: 1200, ok: true, node_id: 'heavy-1' }
  ]);
  assert.equal(sum.count, 2);
  assert.equal(sum.errors, 0);
  assert.equal(sum.alerts.length, 0);
  assert.equal(sum.p50Ms, 400);
  assert.equal(sum.p95Ms, 1200);
});

test('public/app.js Swarm banner displays live /api/metrics p50/p95 alerts and drain mode pill', async () => {
  const fs = await import('node:fs');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /\/api\/metrics/);
  assert.match(appJs, /\/api\/ai-bus\/drain/);
  assert.match(appJs, /DRAIN MODE/);
  assert.match(appJs, /tokenSavingRatio/);
  assert.match(appJs, /watchdogBreakerOpen/);
});

test('public/app.js exposes 1-click toggleSwarmDrainMode handler', async () => {
  const fs = await import('node:fs');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /window\.toggleSwarmDrainMode\s*=\s*async function/);
  assert.match(appJs, /Drain bảo trì/);
});

test('computeMetricsFromEntries tracks local vs cloud tokenSavingRatio, failoverCount & watchdog snapshot + static UI guards', async () => {
  const fs = await import('node:fs');
  const { MeshWatchdog } = await import('../src/watchdog.mjs');
  const sum = computeMetricsFromEntries([
    { ts: new Date().toISOString(), duration_ms: 500, ok: true, node_id: 'n1', model: 'qwen2.5:3b', tokens: 800, subtask_id: 's1' },
    { ts: new Date().toISOString(), duration_ms: 900, ok: true, node_id: 'n2', model: 'qwen4:35b-a3b', tokens: 100, subtask_id: 's2-fb' },
    { ts: new Date().toISOString(), duration_ms: 1200, ok: true, node_id: 'n1', model: 'Fallback API: Google AI Studio (gemini-3.5-flash-lite)', tokens: 100, subtask_id: 'ask' }
  ]);
  assert.equal(sum.localTokens, 900);
  assert.equal(sum.cloudFallbackTokens, 100);
  assert.equal(sum.tokenSavingRatio, 0.9);
  assert.equal(sum.failoverCount, 2);
  assert.equal(sum.topSlowest.length, 3);
  assert.equal(sum.topSlowest[0].durationMs, 1200);

  const wd = new MeshWatchdog({
    getConfig: () => ({ nodeId: 'n1', nodeName: 'TestPC' }),
    getLinkedNodes: () => [],
    peerAuthHeaders: () => ({}),
    getBusyState: () => ({ busy: false }),
    clearHungBusyState: () => {},
    getTunnelStatus: () => ({ status: 'running' }),
    restartTunnel: async () => ({ ok: true }),
    restartTunLink: () => {},
    onIncident: () => {},
    maxHealAttempts: 2,
    healWindowMs: 60_000
  });
  wd.saveDisk = () => {};
  wd.recordHealAction('restart-tunnel');
  wd.recordHealAction('restart-tunnel');
  const snap = wd.getCircuitBreakerSnapshot();
  assert.equal(snap.openCount, 1);
  assert.deepEqual(snap.openActions, ['restart-tunnel']);

  // Static UI contrast & mobile breakpoint guard across primary stylesheets
  for (const rel of ['../public/style.css', '../public/products.css', '../public/chat.css']) {
    const css = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(css, /color-scheme:\s*dark/i, `${rel} must guard dark native controls`);
    assert.match(css, /@media\s*\(\s*max-width:\s*(?:600|640|680|720)px\s*\)/i, `${rel} must include mobile breakpoint`);
  }
});

test('header/topbar offset and action button wrap guards prevent desktop clipping', async () => {
  const fs = await import('node:fs');
  const wsTabsJs = fs.readFileSync(new URL('../public/workspace-tabs-bar.js', import.meta.url), 'utf8');
  const styleCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const productsCss = fs.readFileSync(new URL('../public/products.css', import.meta.url), 'utf8');

  assert.match(wsTabsJs, /body\.tl-has-ws-tabs\s+\.site-shell/);
  assert.match(wsTabsJs, /body\.tl-has-ws-tabs\s+\.studio-topbar/);
  assert.match(wsTabsJs, /@media\s*\(min-width:\s*920px\)\s*\{[\s\S]*?body\.tl-has-ws-tabs\s+\.site-header\s*\{[\s\S]*?position:\s*relative\s*!important;[\s\S]*?top:\s*0\s*!important;/);
  assert.match(styleCss, /\.site-shell\s*\{[^}]*calc\(100dvh\s*-\s*var\(--tl-topbar-h,\s*0px\)\)/);
  assert.match(styleCss, /\.site-header\s*\{\s*flex-shrink:\s*0;\s*position:\s*relative;\s*top:\s*0;\s*\}/);
  assert.match(styleCss, /\.header-inner\s+\.top-actions\s*\{[^}]*flex-shrink:\s*1;/);
  assert.match(productsCss, /\.studio-topbar\s*\{[^}]*top:\s*var\(--tl-topbar-h,\s*0px\);/);
});

test('telemetry exposes viaHub metadata and /ai renders high-contrast via Hub badge', async () => {
  const fs = await import('node:fs');
  const serverMjs = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const styleCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

  assert.match(serverMjs, /viaHub:\s*Boolean\(r\.viaHub\)/);
  assert.match(appJs, /n\.viaHub[\s\S]{0,160}tl-via-hub-tag/);
  assert.match(styleCss, /#ai-swarm-load-banner\s+\.tl-via-hub-tag\s*\{/);
  assert.match(styleCss, /html\[data-theme="light"\]\s+#ai-swarm-load-banner\s+\.tl-via-hub-tag/);
  assert.match(styleCss, /\.side-dock-toolbar\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(styleCss, /\.side-dock-title\s*\{[^}]*flex:\s*1\s+1\s+160px;/);
  assert.match(styleCss, /#swarm-lead-select\s*\{[^}]*max-width:\s*100%;/);
});
