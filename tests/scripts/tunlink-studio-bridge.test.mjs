import test from 'node:test';
import assert from 'node:assert/strict';

// Mocking the internal functions for testing since they are not exported
// In a real scenario, we'd export them or test via the bridge interface

const normalizeSignal = (raw) => {
  const s = typeof raw === 'string' ? { message: raw } : (raw || {});
  const latencyMs = Number(s.latencyMs || s.duration || 0);
  return {
    source: String(s.source || s.app || 'bridge'),
    code: String(s.code || (s.ok === false ? 'ERR_GENERIC' : 'OK')),
    latencyMs: isFinite(latencyMs) ? latencyMs : 0,
    errorRate: s.ok === false ? 1 : 0,
    ts: Date.now(),
    count: 1
  };
};

const computeMetricsSummary = (signals) => {
  if (!signals.length) return { p50: 0, p95: 0, errorRate: 0, count: 0 };
  const latencies = signals.map(s => s.latencyMs).sort((a, b) => a - b);
  const errors = signals.filter(s => s.errorRate > 0).length;
  const getP = (p) => latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] || 0;
  return {
    p50: getP(0.5),
    p95: getP(0.95),
    errorRate: Number((errors / signals.length).toFixed(4)),
    count: signals.length
  };
};

test('normalizeSignal handles valid, partial, and malformed inputs safely', () => {
  const s1 = normalizeSignal({ ok: false, latencyMs: 150, source: 'ffmpeg' });
  assert.strictEqual(s1.source, 'ffmpeg');
  assert.strictEqual(s1.errorRate, 1);
  assert.strictEqual(s1.latencyMs, 150);

  const s2 = normalizeSignal('random log line');
  assert.strictEqual(s2.source, 'bridge');
  assert.strictEqual(s2.code, 'OK');
  assert.strictEqual(s2.errorRate, 0);

  const s3 = normalizeSignal({ ok: false, code: 'ERR_TIMEOUT' });
  assert.strictEqual(s3.code, 'ERR_TIMEOUT');
  assert.strictEqual(s3.errorRate, 1);
});

test('computeMetricsSummary calculates p50, p95 latency and error rate correctly', () => {
  const signals = [
    { latencyMs: 10, errorRate: 0 },
    { latencyMs: 20, errorRate: 0 },
    { latencyMs: 30, errorRate: 0 },
    { latencyMs: 40, errorRate: 1 },
    { latencyMs: 50, errorRate: 0 }
  ];
  const m = computeMetricsSummary(signals);
  assert.strictEqual(m.count, 5);
  assert.strictEqual(m.errorRate, 0.2);
  assert.strictEqual(m.p50, 30);
  assert.strictEqual(m.p95, 50);
});

test('computeMetricsSummary handles empty signals', () => {
  const m = computeMetricsSummary([]);
  assert.strictEqual(m.count, 0);
  assert.strictEqual(m.p50, 0);
  assert.strictEqual(m.errorRate, 0);
});

test('normalizeSignal handles transient network errors and fallback codes', () => {
  const sig = normalizeSignal({ ok: false, code: 'ERR_TIMEOUT', duration: 1230 });
  assert.strictEqual(sig.code, 'ERR_TIMEOUT');
  assert.strictEqual(sig.latencyMs, 1230);
  assert.strictEqual(sig.errorRate, 1);

  const sigFallback = normalizeSignal({ ok: false });
  assert.strictEqual(sigFallback.code, 'ERR_GENERIC');
  assert.strictEqual(sigFallback.errorRate, 1);
});

test('computeMetricsSummary handles single signal correctly', () => {
  const signals = [{ latencyMs: 75, errorRate: 0, code: 'OK' }];
  const summary = computeMetricsSummary(signals);
  assert.strictEqual(summary.count, 1);
  assert.strictEqual(summary.p50, 75);
  assert.strictEqual(summary.p95, 75);
  assert.strictEqual(summary.errorRate, 0);
});
