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

test('overnight-daily-bridge: constants and exports', () => {
  assert.equal(OVERNIGHT_DAILY_TASK_ID, 'dt-overnight-evolver');
  assert.ok(Array.isArray(VALID_RUN_CONDITIONS));
  assert.ok(DEFAULT_OVERNIGHT_DAILY_CONFIG && typeof DEFAULT_OVERNIGHT_DAILY_CONFIG === 'object');
});

test('overnight-daily-bridge: formatLocalDateKey works with Date objects or timestamps', () => {
  const d = new Date(2026, 3, 15, 12, 30, 0);
  assert.equal(formatLocalDateKey(d), '2026-04-15');
  assert.equal(formatLocalDateKey(d.getTime()), '2026-04-15');
});

test('overnight-daily-bridge: normalizeOvernightDailyConfig handles malformed inputs and defaults', () => {
  const norm = normalizeOvernightDailyConfig({
    enabled: true,
    schedule: { days_of_week: [1, 2, 99, '3'], start_time: '25:99', end_time: '04:15' },
    run_condition: 'invalid_cond',
    preferred_node_ids: [' node-a ', '', 'node-a']
  });
  assert.equal(norm.enabled, true);
  assert.deepEqual(norm.schedule.days_of_week, [1, 2, 3]);
  assert.equal(norm.schedule.start_time, '01:00'); // fell back from 25:99
  assert.equal(norm.schedule.end_time, '04:15');
  assert.equal(norm.run_condition, 'only_when_swarm_idle'); // fell back from invalid_cond
  assert.deepEqual(norm.preferred_node_ids, ['node-a']);
});

test('overnight-daily-bridge: isWithinOvernightSchedule evaluates window correctly', () => {
  const sched = { days_of_week: [1], start_time: '01:00', end_time: '05:30' };
  // Monday at 02:00
  const monEarly = new Date(2026, 3, 6, 2, 0, 0); // April 6, 2026 is Monday
  assert.equal(isWithinOvernightSchedule(sched, monEarly), true);

  // Monday at 12:00 (outside)
  const monMid = new Date(2026, 3, 6, 12, 0, 0);
  assert.equal(isWithinOvernightSchedule(sched, monMid), false);
});

test('overnight-daily-bridge: evaluateOvernightRunGate checks host state, schedule, and conditions', () => {
  const config = { enabled: true, schedule: { days_of_week: [0, 1, 2, 3, 4, 5, 6], start_time: '00:00', end_time: '23:59' }, run_condition: 'only_when_swarm_idle' };
  
  // Blocked state (GAMING)
  let res = evaluateOvernightRunGate({ config, hostState: 'GAMING', activeRequests: 0, force: false });
  assert.equal(res.allowed, false);
  assert.match(res.reason, /host_state_blocked/);

  // Disabled and not forced
  res = evaluateOvernightRunGate({ config: { ...config, enabled: false }, hostState: 'IDLE', activeRequests: 0, force: false });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'disabled');

  // Swarm busy
  res = evaluateOvernightRunGate({ config, hostState: 'IDLE', activeRequests: 2, force: false });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'swarm_busy');

  // Allowed when idle and enabled
  res = evaluateOvernightRunGate({ config, hostState: 'IDLE', activeRequests: 0, force: false });
  assert.equal(res.allowed, true);
});

test('overnight-daily-bridge: shouldPublishOvernightReport checks time and lastReportDateKey', () => {
  const config = { enabled: true, report_time: '07:30' };
  const now = new Date(2026, 3, 15, 8, 0, 0);
  assert.equal(shouldPublishOvernightReport({ config, now, lastReportDateKey: '2026-04-15' }), false);
  assert.equal(shouldPublishOvernightReport({ config, now, lastReportDateKey: '2026-04-14' }), true);
});

test('overnight-daily-bridge: OvernightDailyController controller workflow and persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ovr-test-'));
  const filePath = path.join(tmpDir, 'overnight-state.json');

  let runCalled = false;
  const mockEvolver = {
    runCycle: async () => {
      runCalled = true;
      return { ok: true, skipped: false, cycle: { id: 'cyc-1', testResult: { pass: 5, total: 5 } } };
    },
    buildMorningReport: () => ({
      summary: { passedCycles: 1, totalCycles: 1, proposalsGenerated: 1 },
      markdown: 'Mock morning report markdown'
    })
  };

  const ctrl = new OvernightDailyController({
    filePath,
    getOvernightEvolver: () => mockEvolver,
    getHostState: () => 'IDLE',
    getActiveRequests: () => 0,
    nowFn: () => new Date(2026, 3, 15, 8, 0, 0)
  });

  ctrl.updateConfig({ enabled: true, schedule: { start_time: '00:00', end_time: '23:59' }, run_condition: 'always_at_time', report_time: '07:30' });

  const state = ctrl.getState();
  assert.equal(state.config.enabled, true);

  // Tick triggers report and run
  const tickResult = await ctrl.tick({ now: new Date(2026, 3, 15, 8, 0, 0) });
  assert.equal(tickResult.ok, true);
  assert.equal(tickResult.triggered, true);
  assert.equal(tickResult.reportPublished, true);
  assert.equal(runCalled, true);

  // Check persistence file was written
  assert.ok(fs.existsSync(filePath));

  // Reload controller from file
  const ctrlReloaded = new OvernightDailyController({
    filePath,
    getOvernightEvolver: () => mockEvolver
  });
  assert.equal(ctrlReloaded.getState().lastReportDateKey, '2026-04-15');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('overnight-daily-bridge: handles midnight crossing and overnight window edge cases', () => {
  const sched = { days_of_week: [0, 1, 2, 3, 4, 5, 6], start_time: '23:00', end_time: '04:00' };
  // 23:30 should be inside (past start before midnight)
  const lateNight = new Date(2026, 3, 6, 23, 30, 0);
  assert.equal(isWithinOvernightSchedule(sched, lateNight), true);

  // 02:30 next day should be inside (after midnight before end)
  const earlyMorning = new Date(2026, 3, 7, 2, 30, 0);
  assert.equal(isWithinOvernightSchedule(sched, earlyMorning), true);

  // 12:00 noon should be outside
  const noon = new Date(2026, 3, 7, 12, 0, 0);
  assert.equal(isWithinOvernightSchedule(sched, noon), false);
});

test('overnight-daily-bridge: handles missing schedule file and malformed JSON recovery gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ovr-malformed-'));
  const filePath = path.join(tmpDir, 'non-existent-or-malformed.json');
  
  // Write malformed JSON
  fs.writeFileSync(filePath, '{ malformed json content...', 'utf8');

  const ctrl = new OvernightDailyController({ filePath });
  const state = ctrl.getState();
  assert.ok(state.config);
  assert.equal(state.reports.length, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('overnight-daily-bridge: handles invalid time formats in normalization', () => {
  const norm = normalizeOvernightDailyConfig({
    schedule: { start_time: 'abc', end_time: '99:99' },
    report_time: 'invalid'
  });
  assert.equal(norm.schedule.start_time, '01:00');
  assert.equal(norm.schedule.end_time, '05:30');
  assert.equal(norm.report_time, '07:30');
});

test('overnight-daily-bridge: tick workflow runs cycle and handles disabled/busy states correctly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ovr-tick-'));
  const filePath = path.join(tmpDir, 'state.json');

  let runCalled = 0;
  const mockEvolver = {
    runCycle: async () => {
      runCalled++;
      return { ok: true, skipped: false, cycle: { id: 'cyc-tick-1', testResult: { pass: 10, total: 10 } } };
    },
    buildMorningReport: () => ({ summary: { passedCycles: 1, totalCycles: 1, proposalsGenerated: 2 }, markdown: 'Morning summary' })
  };

  const ctrl = new OvernightDailyController({
    filePath,
    getOvernightEvolver: () => mockEvolver,
    getHostState: () => 'IDLE',
    getActiveRequests: () => 0,
    nowFn: () => new Date(2026, 3, 20, 8, 0, 0)
  });

  ctrl.updateConfig({ enabled: false, schedule: { start_time: '00:00', end_time: '23:59' }, run_condition: 'always_at_time' });
  
  // Tick when disabled should not trigger run
  let res = await ctrl.tick({ now: new Date(2026, 3, 20, 8, 0, 0) });
  assert.equal(res.triggered, false);
  assert.equal(runCalled, 0);

  // Enable and tick
  ctrl.updateConfig({ enabled: true });
  res = await ctrl.tick({ now: new Date(2026, 3, 20, 8, 1, 0) });
  assert.equal(res.triggered, true);
  assert.equal(runCalled, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('overnight-daily-bridge: custom node preferred IDs and sync daily task callback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ovr-sync-'));
  const filePath = path.join(tmpDir, 'sync-state.json');

  let syncedConfig = null;
  const ctrl = new OvernightDailyController({
    filePath,
    onSyncDailyTask: (cfg) => { syncedConfig = cfg; }
  });

  ctrl.updateConfig({
    preferred_node_ids: [' node-x ', 'node-y', ''],
    owner_dev_mode: true
  });

  assert.equal(ctrl.isOwnerDevModeEnabled(), true);
  assert.deepEqual(syncedConfig.preferred_node_ids, ['node-x', 'node-y']);
  assert.equal(syncedConfig.owner_dev_mode, true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('overnight-daily-bridge: report history cap at MAX_STORED_REPORTS (20)', () => {
  const ctrl = new OvernightDailyController({});
  // Push 25 reports
  for (let i = 0; i < 25; i++) {
    ctrl._pushReport({ type: 'run', title: `Run ${i}`, summary: `Summary ${i}` });
  }
  const state = ctrl.getState();
  assert.equal(state.reports.length, 20);
});

test('overnight-daily-bridge constants & defaults check', () => {
  assert.equal(OVERNIGHT_DAILY_TASK_ID, 'dt-overnight-evolver');
  assert.ok(Array.isArray(VALID_RUN_CONDITIONS));
  assert.ok(DEFAULT_OVERNIGHT_DAILY_CONFIG.schedule);
});

test('normalizeOvernightDailyConfig handles null, empty and malformed inputs safely', () => {
  const normNull = normalizeOvernightDailyConfig(null);
  assert.equal(normNull.enabled, false);
  assert.deepEqual(normNull.schedule.days_of_week, [0, 1, 2, 3, 4, 5, 6]);

  const normInvalid = normalizeOvernightDailyConfig({ enabled: 'yes', schedule: { start_time: '25:99', end_time: 'invalid' } });
  assert.equal(normInvalid.enabled, false);
  assert.equal(normInvalid.schedule.start_time, '01:00');
});

test('evaluateOvernightRunGate handles null/invalid options gracefully', () => {
  const res = evaluateOvernightRunGate(null);
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'disabled');

  const blocked = evaluateOvernightRunGate({ hostState: 'GAMING', force: true });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /host_state_blocked/);
});

test('OvernightDailyController initialization and basic actions', async () => {
  const controller = new OvernightDailyController({
    getOvernightEvolver: () => ({
      runCycle: async () => ({ ok: true, cycle: { id: 'c-1', testResult: { pass: 5, total: 5 } } }),
      buildMorningReport: () => ({ summary: { passedCycles: 1, totalCycles: 1, proposalsGenerated: 0 }, markdown: 'OK' })
    }),
    getHostState: () => 'IDLE',
    getActiveRequests: () => 0
  });

  const state = controller.getState();
  assert.ok(state.config);
  assert.deepEqual(state.reports, []);

  const updateRes = controller.updateConfig({ enabled: true });
  assert.equal(updateRes.ok, true);
  assert.equal(controller.isOwnerDevModeEnabled(), false);

  const runRes = await controller.runNow({ force: true, reason: 'test_run' });
  assert.equal(runRes.ok, true);
  assert.equal(runRes.cycle.id, 'c-1');
});

test('overnight-daily-bridge: verify safeWriteJson handles invalid paths', () => {
  const ctrl = new OvernightDailyController({ filePath: '/invalid/path/to/nowhere.json' });
  // Should not throw
  assert.doesNotThrow(() => ctrl._save());
});
