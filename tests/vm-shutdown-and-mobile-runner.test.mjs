import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import {
  FULL_OS_GRACE_TIMEOUT_SEC,
  LIGHT_CONTAINER_GRACE_TIMEOUT_SEC,
  resolveGraceTimeoutSec,
  computeShutdownPhaseAndProgress,
  createVmShutdownTracker,
  createMobileRunnerAdapter,
  parseAdbDevicesOutput,
  parseX86SimOutput,
  getMobileRunnerOsRole
} from '../src/engines/index.mjs';
import {
  handleMobileRunnerRoutes,
  MOBILE_RUNNER_STUDIO_PREFIX
} from '../src/routes/index.mjs';
import { VM_ENGINES_CATALOG, getEnginesForHostOs } from '../src/vm-engine-os-catalog.mjs';

function makeMockReqRes(method, pathWithQuery) {
  const req = new EventEmitter();
  req.method = method;
  req.url = pathWithQuery;
  req.headers = { host: '127.0.0.1:48788' };
  req.pipe = (dest) => { req.on('data', (c) => dest.write(c)); req.on('end', () => dest.end()); };

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.headersSent = false;
  res._chunks = [];
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    res.headers = { ...res.headers, ...hdrs };
    res.headersSent = true;
  };
  res.write = (chunk) => {
    res._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  };
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk);
    res.body = Buffer.concat(res._chunks).toString('utf8');
    res.emit('finish');
  };
  return { req, res };
}

describe('v5.25.333 Graceful Async VM Shutdown Tracker', () => {
  it('resolveGraceTimeoutSec returns 120s for full OS VMs and 30s for light containers', () => {
    assert.equal(resolveGraceTimeoutSec({ engine: 'docker', image: 'dockurr/macos', name: 'MacOS1' }), FULL_OS_GRACE_TIMEOUT_SEC);
    assert.equal(resolveGraceTimeoutSec({ engine: 'docker', template: 'windows-11', name: 'win-box' }), FULL_OS_GRACE_TIMEOUT_SEC);
    assert.equal(resolveGraceTimeoutSec({ engine: 'kvm', name: 'ubuntu-kvm' }), FULL_OS_GRACE_TIMEOUT_SEC);
    assert.equal(resolveGraceTimeoutSec({ engine: 'multipass', name: 'dev-mp' }), FULL_OS_GRACE_TIMEOUT_SEC);
    assert.equal(resolveGraceTimeoutSec({ engine: 'docker', image: 'alpine:3.19', name: 'lite-1' }), LIGHT_CONTAINER_GRACE_TIMEOUT_SEC);
    assert.equal(resolveGraceTimeoutSec({ engine: 'docker', image: 'ubuntu:24.04', name: 'ai-box' }), LIGHT_CONTAINER_GRACE_TIMEOUT_SEC);
  });

  it('tracks running -> stopping (no timeout error >15s, smooth progress) -> stopped (100%)', async () => {
    let now = 1_000_000;
    let dockerStatus = 'running';
    let spawnedArgs = null;
    const tracker = createVmShutdownTracker({
      pollIntervalMs: 60,
      nowFn: () => now,
      spawnStopFn: ({ engine, name, graceTimeoutSec }) => {
        spawnedArgs = { engine, name, graceTimeoutSec };
        return { ok: true, pid: 1234 };
      },
      probeStatusFn: async () => dockerStatus,
      forceKillFn: async () => {
        dockerStatus = 'exited';
        return { ok: true };
      }
    });

    try {
      const startRes = tracker.beginGracefulStop({
        engine: 'docker',
        name: 'MacOS1',
        image: 'dockurr/macos'
      });
      assert.equal(startRes.ok, true);
      assert.equal(startRes.status, 'stopping');
      assert.equal(startRes.async, true);
      assert.equal(spawnedArgs.graceTimeoutSec, 120);
      assert.equal(startRes.shutdown.progressPct, 5);
      assert.match(startRes.shutdown.phase, /ACPI/);

      // Simulate 40s elapsed (well past old 15s timeout) — must still be stopping smoothly
      now += 40_000;
      const mid = tracker.getState('docker', 'MacOS1');
      assert.equal(mid.status, 'stopping');
      assert.equal(mid.elapsedSec, 40);
      assert.ok(mid.progressPct > 20 && mid.progressPct < 50);
      assert.match(mid.phase, /đóng tiến trình/);

      // Simulate 95s elapsed -> disk sync phase, capped <= 95%
      now += 55_000;
      const late = tracker.getState('docker', 'MacOS1');
      assert.equal(late.status, 'stopping');
      assert.ok(late.progressPct <= 95 && late.progressPct >= 70);
      assert.match(late.phase, /lưu trạng thái đĩa/);

      // Now container actually exits -> poll transitions to stopped at 100%
      dockerStatus = 'exited';
      await new Promise((r) => setTimeout(r, 120));
      const done = tracker.getState('docker', 'MacOS1');
      assert.equal(done.status, 'stopped');
      assert.equal(done.progressPct, 100);
      assert.equal(done.forced, false);
      assert.equal(computeShutdownPhaseAndProgress({ finished: true }).progressPct, 100);
    } finally {
      tracker.dispose();
    }
  });

  it('forceStop kills VM immediately and marks forced=true at 100%', async () => {
    let killed = false;
    const tracker = createVmShutdownTracker({
      pollIntervalMs: 500,
      spawnStopFn: () => ({ ok: true, pid: 100 }),
      probeStatusFn: async () => 'running',
      forceKillFn: async () => {
        killed = true;
        return { ok: true };
      }
    });

    try {
      tracker.beginGracefulStop({ engine: 'docker', name: 'MacOS1', image: 'dockurr/macos' });
      const res = await tracker.forceStop({ engine: 'docker', name: 'MacOS1' });
      assert.equal(killed, true);
      assert.equal(res.ok, true);
      assert.equal(res.status, 'stopped');
      assert.equal(res.forced, true);
      assert.equal(res.shutdown.progressPct, 100);
    } finally {
      tracker.dispose();
    }
  });
});

describe('v5.25.333 Mobile Runner Adapter, Catalog & Auth-Protected Proxy', () => {
  it('catalog includes mobile-runner on linux and macos with distinct OS role notes', () => {
    assert.ok(VM_ENGINES_CATALOG['mobile-runner']);
    assert.ok(getEnginesForHostOs('linux').some((e) => e.id === 'mobile-runner'));
    assert.ok(getEnginesForHostOs('macos').some((e) => e.id === 'mobile-runner'));
    assert.equal(getMobileRunnerOsRole('linux').supportsIos, false);
    assert.equal(getMobileRunnerOsRole('linux').supportsX86SimExperimental, true);
    assert.equal(getMobileRunnerOsRole('darwin').supportsIos, true);
  });

  it('gracefully handles missing mobile-runner binary (ENOENT) without crashing', async () => {
    const adapter = createMobileRunnerAdapter({
      bin: 'mobile-runner',
      execFn: async () => ({ ok: false, notFound: true, exitCode: 127, stdout: '', stderr: '', error: 'spawn ENOENT' })
    });
    const doc = await adapter.checkDoctor();
    assert.equal(doc.ok, true);
    assert.equal(doc.installed, false);
    assert.equal(doc.runnable, false);

    const status = await adapter.getStatus({ refresh: true });
    assert.equal(status.ok, true);
    assert.equal(status.installed, false);
    assert.equal(status.state, 'stopped');

    const startRes = await adapter.startStudio();
    assert.equal(startRes.ok, false);
    assert.equal(startRes.code, 'BINARY_NOT_INSTALLED');
  });

  it('handles installed CLI doctor, devices, RAM guard, start, graceful stop, force stop, MCP & runScenario', async () => {
    const tracker = createVmShutdownTracker({ pollIntervalMs: 60 });
    let ramGb = 1.0; // low RAM initially
    const fakeChild = new EventEmitter();
    fakeChild.pid = 424242;
    fakeChild.killed = false;
    fakeChild.exitCode = null;
    fakeChild.unref = () => {};
    fakeChild.kill = (sig) => {
      fakeChild.killed = true;
      fakeChild.exitCode = sig === 'SIGKILL' ? 137 : 0;
      fakeChild.emit('exit', fakeChild.exitCode);
    };

    const adapter = createMobileRunnerAdapter({
      bin: 'mobile-runner',
      platform: 'linux',
      studioPort: 49123,
      shutdownTracker: tracker,
      hostSensor: { getStatus: () => ({ state: 'IDLE', freeRamGb: ramGb, cpuLoadPct: 22 }) },
      spawnFn: () => fakeChild,
      execFn: async (_bin, args) => {
        if (args[0] === 'doctor') return { ok: true, stdout: 'mobile-runner 0.4.2\nandroid sdk: ok\n', stderr: '' };
        if (args[0] === '--version') return { ok: true, stdout: 'mobile-runner 0.4.2\n', stderr: '' };
        if (args[0] === 'android') {
          return {
            ok: true,
            stdout: 'List of devices attached\nemulator-5554 device product:sdk_gphone64 model:Pixel_8\n',
            stderr: ''
          };
        }
        if (args[0] === 'list-x86sim') {
          return { ok: true, stdout: 'sim-linux-1 (ready)\n', stderr: '' };
        }
        if (args[0] === 'run') {
          return { ok: true, exitCode: 0, stdout: 'scenario passed\n', stderr: '' };
        }
        return { ok: false, stdout: '', stderr: '' };
      }
    });

    try {
      assert.equal(parseAdbDevicesOutput('List of devices attached\nemulator-5554 device model:Pixel_8').length, 1);
      assert.equal(parseX86SimOutput('sim-1 (ready)').length, 1);

      const blocked = await adapter.startStudio({ requestedDevices: 2 });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'HOST_OVERLOADED');

      ramGb = 16.0;
      const started = await adapter.startStudio({ requestedDevices: 2 });
      assert.equal(started.ok, true);
      assert.equal(started.state, 'running');
      assert.equal(started.counts.android, 1);
      assert.equal(started.counts.x86Sim, 1);
      assert.equal(started.mcp.ready, true);
      assert.deepEqual(started.mcp.args, ['mcp', '--studio']);

      const badScenario = await adapter.runScenario({ scenarioPath: '../secret.json', outDir: '/tmp/out' });
      assert.equal(badScenario.ok, false);
      assert.equal(badScenario.code, 'INVALID_SCENARIO_ARGS');

      const okScenario = await adapter.runScenario({ scenarioPath: 'scenarios/login.json', outDir: '/tmp/out' });
      assert.equal(okScenario.ok, true);
      assert.match(okScenario.stdout, /scenario passed/);

      const stopped = await adapter.stopStudio({ force: false });
      assert.equal(stopped.ok, true);
      assert.equal(stopped.status, 'stopping');
      await new Promise((r) => setTimeout(r, 100));
      const finalStatus = await adapter.getStatus({ refresh: false });
      assert.equal(finalStatus.state, 'stopped');
    } finally {
      adapter.dispose();
      tracker.dispose();
    }
  });

  it('routes require TunLink auth (401) and reverse-proxy Studio UI cleanly', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html>studio:${req.url}</html>`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const fakeAdapter = {
      studioHost: '127.0.0.1',
      studioPort: port,
      getTargetEndpoint: () => ({ host: '127.0.0.1', port }),
      getStatus: async () => ({ ok: true, state: 'running', running: true }),
      checkDoctor: async () => ({ ok: true, installed: true, runnable: true }),
      listDevices: async () => ({ ok: true, counts: { total: 0 } }),
      startStudio: async () => ({ ok: true, status: 'running' }),
      stopStudio: async () => ({ ok: true, status: 'stopping' }),
      runScenario: async () => ({ ok: true })
    };

    try {
      // Unauthenticated request -> 401
      const unauth = makeMockReqRes('GET', '/api/mobile-runner/status');
      let jsonStatus = 0;
      await handleMobileRunnerRoutes(unauth.req, unauth.res, {
        phase: 'auth',
        pathname: '/api/mobile-runner/status',
        authenticated: false,
        mobileRunner: fakeAdapter,
        sendJson: (_r, st, data) => { jsonStatus = st; unauth.res.end(JSON.stringify(data)); }
      });
      assert.equal(jsonStatus, 401);

      // Authenticated status
      const okCall = makeMockReqRes('GET', '/api/mobile-runner/status');
      await handleMobileRunnerRoutes(okCall.req, okCall.res, {
        phase: 'auth',
        pathname: '/api/mobile-runner/status',
        authenticated: true,
        mobileRunner: fakeAdapter,
        sendJson: (_r, st, data) => { jsonStatus = st; okCall.res.end(JSON.stringify(data)); }
      });
      assert.equal(jsonStatus, 200);
      assert.equal(JSON.parse(okCall.res.body).state, 'running');

      // Authenticated reverse proxy to Studio UI
      const proxyCall = makeMockReqRes('GET', `${MOBILE_RUNNER_STUDIO_PREFIX}/grid?view=all`);
      const finished = new Promise((resolve) => proxyCall.res.once('finish', resolve));
      await handleMobileRunnerRoutes(proxyCall.req, proxyCall.res, {
        phase: 'auth',
        pathname: `${MOBILE_RUNNER_STUDIO_PREFIX}/grid`,
        url: new URL(`http://127.0.0.1:48788${MOBILE_RUNNER_STUDIO_PREFIX}/grid?view=all`),
        authenticated: true,
        mobileRunner: fakeAdapter
      });
      await finished;
      assert.equal(proxyCall.res.statusCode, 200);
      assert.equal(proxyCall.res.body, '<html>studio:/grid?view=all</html>');
      assert.equal(proxyCall.res.headers['x-tunlink-proxy'], 'mobile-runner-studio');
    } finally {
      server.close();
    }
  });
});
