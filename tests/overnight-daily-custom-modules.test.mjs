import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OVERNIGHT_DAILY_TASK_ID,
  VALID_RUN_CONDITIONS,
  DEFAULT_OVERNIGHT_DAILY_CONFIG,
  normalizeOvernightDailyConfig,
  isWithinOvernightSchedule,
  evaluateOvernightRunGate,
  shouldPublishOvernightReport,
  OvernightDailyController,
  validateCustomModuleManifest,
  assertInsideCustomModulesDir,
  evaluateEvolutionWriteAccess,
  CustomModuleManager
} from '../src/evolution/index.mjs';
import { handleOvernightDailyRoutes } from '../src/routes/index.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('OvernightEvolver Daily Task schedule & idle gate', () => {
  it('exposes safe defaults (disabled for normal users, owner_dev_mode=false)', () => {
    assert.equal(OVERNIGHT_DAILY_TASK_ID, 'dt-overnight-evolver');
    assert.deepEqual([...VALID_RUN_CONDITIONS], ['always_at_time', 'only_when_swarm_idle']);
    assert.equal(DEFAULT_OVERNIGHT_DAILY_CONFIG.enabled, false);
    assert.equal(DEFAULT_OVERNIGHT_DAILY_CONFIG.owner_dev_mode, false);
    assert.equal(DEFAULT_OVERNIGHT_DAILY_CONFIG.run_condition, 'only_when_swarm_idle');
    assert.equal(normalizeOvernightDailyConfig({ run_condition: 'invalid' }).run_condition, 'only_when_swarm_idle');
  });

  it('handles daytime, cross-midnight windows, and day-of-week filtering', () => {
    const daySched = { days_of_week: [1, 3, 5], start_time: '09:00', end_time: '12:00' };
    assert.equal(isWithinOvernightSchedule(daySched, new Date(2026, 11, 28, 10, 0)), true); // Mon
    assert.equal(isWithinOvernightSchedule(daySched, new Date(2026, 11, 29, 10, 0)), false); // Tue
    assert.equal(isWithinOvernightSchedule(daySched, new Date(2026, 11, 28, 14, 0)), false);

    const nightSched = { days_of_week: [1], start_time: '23:00', end_time: '04:00' };
    assert.equal(isWithinOvernightSchedule(nightSched, new Date(2026, 11, 28, 23, 30)), true); // Mon night
    assert.equal(isWithinOvernightSchedule(nightSched, new Date(2026, 11, 29, 2, 0)), true); // Tue early AM (prev day Mon)
    assert.equal(isWithinOvernightSchedule(nightSched, new Date(2026, 11, 30, 2, 0)), false); // Wed early AM
  });

  it('enforces only_when_swarm_idle, always_at_time, and GAMING/HEAVY_GPU hard blocks', () => {
    const inWindow = new Date(2026, 11, 28, 2, 0);
    const outWindow = new Date(2026, 11, 28, 14, 0);
    const baseCfg = {
      enabled: true,
      schedule: { days_of_week: [0, 1, 2, 3, 4, 5, 6], start_time: '01:00', end_time: '05:30' },
      run_condition: 'only_when_swarm_idle',
      report_time: '07:30'
    };

    assert.equal(evaluateOvernightRunGate({ config: { ...baseCfg, enabled: false }, now: inWindow }).reason, 'disabled');
    assert.equal(evaluateOvernightRunGate({ config: baseCfg, now: outWindow }).reason, 'outside_schedule');
    assert.equal(evaluateOvernightRunGate({ config: baseCfg, now: inWindow, hostState: 'ACTIVE', activeRequests: 0 }).reason, 'host_not_idle');
    assert.equal(evaluateOvernightRunGate({ config: baseCfg, now: inWindow, hostState: 'IDLE', activeRequests: 2 }).reason, 'swarm_busy');
    assert.equal(evaluateOvernightRunGate({ config: baseCfg, now: inWindow, hostState: 'IDLE', activeRequests: 0 }).allowed, true);

    const alwaysCfg = { ...baseCfg, run_condition: 'always_at_time' };
    assert.equal(evaluateOvernightRunGate({ config: alwaysCfg, now: inWindow, hostState: 'ACTIVE', activeRequests: 3 }).allowed, true);
    assert.equal(evaluateOvernightRunGate({ config: alwaysCfg, now: inWindow, hostState: 'GAMING', activeRequests: 0 }).reason, 'host_state_blocked:GAMING');
    assert.equal(evaluateOvernightRunGate({ config: alwaysCfg, now: inWindow, hostState: 'HEAVY_GPU', force: true }).reason, 'host_state_blocked:HEAVY_GPU');
  });

  it('publishes morning report to Web UI once per day at report_time and persists config', async () => {
    const dir = makeTempDir('tunlink-ovd-');
    try {
      const filePath = path.join(dir, 'overnight-daily.json');
      let now = new Date(2026, 11, 28, 7, 15);
      let syncedCfg = null;
      let runCalls = 0;
      const ctrl = new OvernightDailyController({
        filePath,
        nowFn: () => now,
        getHostState: () => 'IDLE',
        getActiveRequests: () => 0,
        onSyncDailyTask: (cfg) => { syncedCfg = cfg; },
        getOvernightEvolver: () => ({
          runCycle: async () => {
            runCalls += 1;
            return { ok: true, cycle: { id: 'ov-1', testResult: { pass: 5, total: 5 } } };
          },
          buildMorningReport: () => ({
            summary: { passedCycles: 1, totalCycles: 1, proposalsGenerated: 2 },
            markdown: '# Morning Report'
          })
        })
      });

      assert.equal(shouldPublishOvernightReport({ config: ctrl.config, now }), false);
      ctrl.updateConfig({ enabled: true, report_time: '07:30' });
      assert.equal(syncedCfg.enabled, true);

      assert.equal(ctrl.checkScheduledReport(new Date(2026, 11, 28, 7, 29)).published, false);
      const pub1 = ctrl.checkScheduledReport(new Date(2026, 11, 28, 7, 30));
      assert.equal(pub1.published, true);
      assert.equal(pub1.report.channel, 'webui');
      assert.equal(ctrl.checkScheduledReport(new Date(2026, 11, 28, 9, 0)).published, false);

      const run = await ctrl.runNow({ force: true, reason: 'manual_test' });
      assert.equal(run.ok, true);
      assert.equal(runCalls, 1);

      const reloaded = new OvernightDailyController({ filePath });
      assert.equal(reloaded.config.enabled, true);
      assert.equal(reloaded.reports.length, 2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('custom-modules isolation, owner_dev_mode & HTTP routes', () => {
  it('validates manifests, rejects path traversal, and isolates writes from core/frozen kernel', () => {
    assert.equal(validateCustomModuleManifest({ id: '../evil', name: 'Bad', kind: 'prompt' }).ok, false);
    assert.equal(validateCustomModuleManifest({ id: 'ok-mod', name: 'OK', kind: 'prompt', entry: '../escape.js' }).ok, false);
    assert.equal(validateCustomModuleManifest({ id: 'ok-mod', name: 'OK', kind: 'task', entry: 'run.mjs' }).ok, true);

    const tmp = makeTempDir('tunlink-cm-');
    try {
      const modDir = path.join(tmp, 'custom-modules');
      assert.throws(
        () => assertInsideCustomModulesDir(modDir, '../../etc/passwd'),
        (err) => err.code === 'CUSTOM_MODULE_PATH_ESCAPE' && err.statusCode === 403
      );

      // Isolation matrix
      assert.equal(evaluateEvolutionWriteAccess({ targetPath: 'custom-modules/a/module.json', ownerDevMode: false }).scope, 'custom_module');
      const coreBlocked = evaluateEvolutionWriteAccess({ targetPath: 'src/server.mjs', ownerDevMode: false });
      assert.equal(coreBlocked.allowed, false);
      assert.equal(coreBlocked.code, 'SOURCE_EVOLUTION_OWNER_ONLY');
      assert.equal(coreBlocked.statusCode, 403);

      const coreOwner = evaluateEvolutionWriteAccess({ targetPath: 'src/server.mjs', ownerDevMode: true });
      assert.equal(coreOwner.allowed, true);
      assert.equal(coreOwner.scope, 'source_evolution');

      const kernelBlocked = evaluateEvolutionWriteAccess({ targetPath: 'src/auth.mjs', ownerDevMode: true });
      assert.equal(kernelBlocked.allowed, false);
      assert.equal(kernelBlocked.code, 'FROZEN_KERNEL_BLOCKED');
      assert.equal(kernelBlocked.statusCode, 403);

      // CRUD
      const mgr = new CustomModuleManager({ repoRoot: tmp });
      const created = mgr.saveModule({ id: 'my-opt', name: 'My Opt', kind: 'optimization', prompt: 'Hello', enabled: false });
      assert.equal(created.ok, true);
      assert.equal(mgr.listModules().modules.length, 1);
      assert.equal(mgr.toggleModule('my-opt', true).module.enabled, true);
      assert.equal(mgr.deleteModule('my-opt').ok, true);
      assert.equal(mgr.listModules().modules.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('handles HTTP routes for overnight config/run and custom-modules CRUD', async () => {
    const tmp = makeTempDir('tunlink-ov-routes-');
    try {
      const ctrl = new OvernightDailyController({
        filePath: path.join(tmp, 'ov.json'),
        getOvernightEvolver: () => ({ runCycle: async () => ({ ok: true, cycle: { id: 'ov-r1', testResult: { pass: 2, total: 2 } } }) })
      });
      const modMgr = new CustomModuleManager({ repoRoot: tmp });
      const call = async (method, pathname, body = {}) => {
        let out = null;
        const matched = await handleOvernightDailyRoutes({ method }, {}, {
          phase: 'auth',
          pathname,
          overnightDailyController: ctrl,
          customModuleManager: modMgr,
          sendJson: (_r, status, data) => { out = { status, data }; },
          readJsonBody: async () => body
        });
        assert.equal(matched, true);
        return out;
      };

      assert.equal((await call('GET', '/api/daily-tasks/overnight')).data.config.enabled, false);
      assert.equal((await call('PATCH', '/api/daily-tasks/overnight', { enabled: true, owner_dev_mode: true })).data.config.owner_dev_mode, true);
      assert.equal((await call('POST', '/api/daily-tasks/overnight/run', { force: true })).status, 200);
      assert.equal((await call('POST', '/api/custom-modules', { id: 'demo-mod', name: 'Demo', kind: 'prompt' })).status, 201);
      assert.equal((await call('GET', '/api/custom-modules')).data.modules.length, 1);
      assert.equal((await call('PATCH', '/api/custom-modules/demo-mod/toggle', { enabled: true })).data.module.enabled, true);
      assert.equal((await call('DELETE', '/api/custom-modules/demo-mod')).status, 200);
      assert.equal((await call('GET', '/api/custom-modules')).data.modules.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('removes unconditional overnightEvolver.startScheduler() from src/server.mjs', () => {
    const srv = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
    assert.equal(srv.includes('overnightEvolver.startScheduler('), false);
    assert.ok(srv.includes('new OvernightDailyController('));
    assert.ok(srv.includes('OWNER_DEV_MODE_REQUIRED'));
  });
});
