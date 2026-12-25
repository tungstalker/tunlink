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
});

test('public/app.js exposes 1-click toggleSwarmDrainMode handler', async () => {
  const fs = await import('node:fs');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /window\.toggleSwarmDrainMode\s*=\s*async function/);
  assert.match(appJs, /Drain bảo trì/);
});
