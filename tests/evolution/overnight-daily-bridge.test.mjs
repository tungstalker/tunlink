import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  OVERNIGHT_DAILY_TASK_ID,
  VALID_RUN_CONDITIONS,
  DEFAULT_OVERNIGHT_DAILY_CONFIG,
  formatLocalDateKey,
  normalizeOvernightDailyConfig,
  isWithinOvernightSchedule,
  evaluateOvernightRunGate,
  shouldPublishOvernightReport,
  OvernightDailyController
} from '../../src/evolution/overnight-daily-bridge.mjs';

test('overnight-daily-bridge constants & defaults', () => {
  assert.equal(OVERNIGHT_DAILY_TASK_ID, 'dt-overnight-evolver');
  assert.ok(Array.isArray(VALID_RUN_CONDITIONS));
  assert.ok(VALID_RUN_CONDITIONS.includes('always_at_time'));
  assert.ok(VALID_RUN_CONDITIONS.includes('only_when_swarm_idle'));
  assert.equal(DEFAULT_OVERNIGHT_DAILY_CONFIG.enabled, false);
});

test('formatLocalDateKey handles Date and strings', () => {
  const d = new Date('2026-03-30T10:00:00.000Z');
  const key = formatLocalDateKey(d);
  assert.match(key, /^\d{4}-\d{2}-\d{2}$/);
});

test('normalizeOvernightDailyConfig handles valid/invalid inputs', () => {
  const norm = normalizeOvernightDailyConfig({
    enabled: true,
    schedule: { days_of_week: [1, 2, 'invalid', 8], start_time: '25:99', end_time: '04:00' },
    run_condition: 'always_at_time',
    report_time: 'invalid',
    owner_dev_mode: true,
    preferred_node_ids: ['  node-1 ', '', 'node-2']
  });
  assert.equal(norm.enabled, true);
  assert.deepEqual(norm.schedule.days_of_week, [1, 2]);
  assert.equal(norm.schedule.start_time, '01:00');
  assert.equal(norm.schedule.end_time, '04:00');
  assert.equal(norm.run_condition, 'always_at_time');
  assert.equal(norm.report_time, '07:30');
  assert.equal(norm.owner_dev_mode, true);
  assert.deepEqual(norm.preferred_node_ids, ['node-1', 'node-2']);
});

test('isWithinOvernightSchedule basic check', () => {
  const sched = { days_of_week: [0, 1, 2, 3, 4, 5, 6], start_time: '01:00', end_time: '05:30' };
  const d = new Date('2026-03-30T03:00:00');
  assert.equal(isWithinOvernightSchedule(sched, d), true);
});

test('evaluateOvernightRunGate handles hard block and disable', () => {
  const resDisabled = evaluateOvernightRunGate({ config: { enabled: false }, force: false });
  assert.equal(resDisabled.allowed, false);
  assert.equal(resDisabled.reason, 'disabled');

  const resBlock = evaluateOvernightRunGate({ config: { enabled: true }, hostState: 'HEAVY_GPU', force: true });
  assert.equal(resBlock.allowed, false);
  assert.match(resBlock.reason, /host_state_blocked/);
});

test('shouldPublishOvernightReport checks time & date key', () => {
  const cfg = { enabled: true, report_time: '07:30' };
  const dEarly = new Date('2026-03-30T06:00:00');
  assert.equal(shouldPublishOvernightReport({ config: cfg, now: dEarly, lastReportDateKey: '' }), false);

  const dLate = new Date('2026-03-30T08:00:00');
  assert.equal(shouldPublishOvernightReport({ config: cfg, now: dLate, lastReportDateKey: '' }), true);
  assert.equal(shouldPublishOvernightReport({ config: cfg, now: dLate, lastReportDateKey: '2026-03-30' }), false);
});

test('OvernightDailyController handles corrupt/malformed JSON state file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ovr-corrupt-'));
  const filePath = path.join(tmpDir, 'bridge.json');
  fs.writeFileSync(filePath, '{ bad_json: ...', 'utf8');
  const ctrl = new OvernightDailyController({ filePath });
  assert.equal(ctrl.config.enabled, false);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

test('OvernightDailyController persistence & runNow cycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ovr-test-'));
  const filePath = path.join(tmpDir, 'overnight-bridge.json');
  let runCalled = false;

  const evolver = {
    async runCycle() {
      runCalled = true;
      return { ok: true, skipped: false, reason: '', cycle: { id: 'c-123', testResult: { pass: 5, total: 5 } } };
    },
    buildMorningReport() {
      return { summary: { passedCycles: 1, totalCycles: 1, proposalsGenerated: 1 }, markdown: 'Morning report summary' };
    }
  };

  const ctrl = new OvernightDailyController({
    filePath,
    getOvernightEvolver: () => evolver,
    getHostState: () => 'IDLE',
    getActiveRequests: () => 0
  });

  ctrl.updateConfig({ enabled: true });
  const state = ctrl.getState();
  assert.equal(state.config.enabled, true);

  const res = await ctrl.runNow({ force: true, reason: 'test_run' });
  assert.equal(res.ok, true);
  assert.equal(runCalled, true);
  assert.equal(ctrl.reports.length, 1);

  const tickRes = await ctrl.tick({ now: new Date('2026-03-30T08:00:00') });
  assert.equal(tickRes.reportPublished, true);

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
