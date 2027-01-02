import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { vmShutdownTracker } from './vm-shutdown-tracker.mjs';

export const MOBILE_RUNNER_DEFAULT_PORT = 48990;
export const MOBILE_RUNNER_STUDIO_PROXY_PREFIX = '/api/mobile-runner/studio';
export const MOBILE_RUNNER_INSTALL_CMD = 'cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner';
const SHUTDOWN_ENGINE = 'mobile-runner';
const SHUTDOWN_NAME = 'studio';

export function getMobileRunnerOsRole(platform = process.platform) {
  const p = String(platform || process.platform).toLowerCase();
  if (p === 'darwin') {
    return {
      platform: 'darwin',
      supportsAndroid: true,
      supportsIos: true,
      supportsX86SimExperimental: false,
      note: 'macOS: hỗ trợ cả Android Emulator và iOS Simulator (Xcode — chạy `mobile-runner setup ios`).'
    };
  }
  if (p === 'linux') {
    return {
      platform: 'linux',
      supportsAndroid: true,
      supportsIos: false,
      supportsX86SimExperimental: true,
      note: 'Linux: ưu tiên Android Emulator (và x86Sim ở chế độ experimental).'
    };
  }
  return {
    platform: p,
    supportsAndroid: false,
    supportsIos: false,
    supportsX86SimExperimental: false,
    note: `Hệ điều hành ${p} chưa được mobile-runner hỗ trợ chính thức (khuyên dùng Linux hoặc macOS).`
  };
}

export function parseAdbDevicesOutput(stdout = '') {
  const safeStdout = stdout === null || stdout === undefined ? '' : String(stdout);
  const devices = [];
  for (const rawLine of safeStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^List of devices/i.test(line) || line.startsWith('*')) continue;
    const m = line.match(/^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader)(?:\s+(.*))?$/i);
    if (!m) continue;
    const meta = {};
    for (const tok of String(m[3] || '').split(/\s+/)) {
      const idx = tok.indexOf(':');
      if (idx > 0) meta[tok.slice(0, idx)] = tok.slice(idx + 1);
    }
    devices.push({ id: m[1], state: m[2].toLowerCase(), model: meta.model || meta.device || m[1], product: meta.product || '', platform: 'android' });
  }
  return devices;
}

export function parseX86SimOutput(stdout = '') {
  const safeStdout = stdout === null || stdout === undefined ? '' : String(stdout);
  const text = safeStdout.trim();
  if (!text) return [];
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.simulators) ? parsed.simulators : []);
      return list.map((it) => ({ id: String(it?.id || it?.name || ''), name: String(it?.name || it?.id || ''), state: String(it?.state || it?.status || 'unknown').toLowerCase(), platform: 'x86sim' })).filter((d) => d.id);
    } catch {}
  }
  const sims = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(no |found |available)/i.test(line)) continue;
    const m = line.match(/^([A-Za-z0-9._:-]+)(?:\s+\(([^)]+)\)|\s+(\w+))?/);
    if (m) sims.push({ id: m[1], name: m[1], state: String(m[2] || m[3] || 'available').toLowerCase(), platform: 'x86sim' });
  }
  return sims;
}

function defaultExecFn(bin, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          notFound: Boolean(err && err.code === 'ENOENT'),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? (err.message || String(err)) : ''
        });
      });
    } catch (err) {
      resolve({ ok: false, exitCode: 1, notFound: err?.code === 'ENOENT', stdout: '', stderr: '', error: err?.message || String(err) });
    }
  });
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

const isSafeScenarioArg = (raw) => {
  if (raw === null || raw === undefined) return false;
  const s = String(raw).trim();
  return Boolean(s && s.length <= 500 && !/[\0\r\n]/.test(s) && !s.split(/[\\/]/).includes('..'));
};

export function createMobileRunnerAdapter({
  bin = process.env.MOBILE_RUNNER_BIN || 'mobile-runner',
  studioPort = MOBILE_RUNNER_DEFAULT_PORT,
  studioHost = '127.0.0.1',
  hostSensor = null,
  shutdownTracker = vmShutdownTracker,
  execFn = defaultExecFn,
  spawnFn = spawn,
  platform = process.platform,
  minFreeRamGb = 2.0,
  maxCpuLoadPct = 92
} = {}) {
  let activeChild = null;
  let activePid = null;
  let activePort = Math.max(1, Math.min(65535, Number(studioPort) || MOBILE_RUNNER_DEFAULT_PORT));
  let startedAt = '';
  let lastDoctor = null;

  const osRole = getMobileRunnerOsRole(platform);
  const installCommand = platform === 'darwin' ? `${MOBILE_RUNNER_INSTALL_CMD} && mobile-runner setup ios` : MOBILE_RUNNER_INSTALL_CMD;
  const isProcessRunning = () => Boolean((activeChild && !activeChild.killed && activeChild.exitCode === null) || isPidAlive(activePid));
  const getTargetEndpoint = () => ({ host: studioHost, port: activePort });

  async function checkDoctor() {
    const doc = await execFn(bin, ['doctor'], 6000);
    if (doc?.notFound || /ENOENT/i.test(String(doc?.error || ''))) {
      lastDoctor = { ok: true, installed: false, runnable: false, version: '', osRole, checks: [], rawOutput: '', installCommand };
      return lastDoctor;
    }
    const verRes = await execFn(bin, ['--version'], 4000);
    const verMatch = `${verRes?.stdout || ''} ${doc?.stdout || ''}`.match(/\bv?(\d+\.\d+(?:\.\d+)?)\b/);
    const rawOutput = `${doc?.stdout || ''}${doc?.stderr ? `\n${doc.stderr}` : ''}`.trim().slice(0, 4000);
    const checks = rawOutput.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 24);
    lastDoctor = { ok: true, installed: true, runnable: Boolean(doc?.ok), version: verMatch ? verMatch[1] : '', osRole, checks, rawOutput, installCommand };
    return lastDoctor;
  }

  async function listDevices() {
    const [adbRes, simRes] = await Promise.all([
      execFn(bin, ['android', 'adb', 'devices', '-l'], 5000),
      execFn(bin, ['list-x86sim'], 5000)
    ]);
    const android = adbRes?.ok ? parseAdbDevicesOutput(adbRes.stdout) : [];
    const x86Sim = simRes?.ok ? parseX86SimOutput(simRes.stdout) : [];
    const ios = [];
    return { ok: true, android, x86Sim, ios, counts: { android: android.length, ios: 0, x86Sim: x86Sim.length, total: android.length + x86Sim.length } };
  }

  function checkHostResources({ requestedDevices = 1 } = {}) {
    const reqDevs = Math.max(1, Number(requestedDevices) || 1);
    const sensor = typeof hostSensor?.getStatus === 'function' ? hostSensor.getStatus() : null;
    const freeRamGb = Number(sensor?.freeRamGb ?? sensor?.ramFreeGb ?? (os.freemem() / (1024 ** 3)));
    const fallbackLoadPct = Math.min(100, Math.round((os.loadavg()[0] / Math.max(1, os.cpus().length || 1)) * 100));
    const cpuLoadPct = Number(sensor?.cpuLoadPct ?? sensor?.cpuPct ?? fallbackLoadPct);
    const hostState = String(sensor?.state || 'IDLE').toUpperCase();
    const minNeededRam = reqDevs > 1 ? Math.max(minFreeRamGb, reqDevs * 1.5) : minFreeRamGb;
    const isHeavy = hostState === 'GAMING' || hostState === 'HEAVY_GPU';
    const lowRam = freeRamGb < minNeededRam;
    const highCpu = cpuLoadPct >= maxCpuLoadPct;
    const blocked = Boolean(lowRam || highCpu || (isHeavy && reqDevs > 1));
    const reason = lowRam
      ? `RAM trống thấp (${freeRamGb.toFixed(1)} GB < ${minNeededRam.toFixed(1)} GB cần thiết).`
      : highCpu
      ? `CPU đang quá tải (${cpuLoadPct}% >= ${maxCpuLoadPct}%).`
      : (isHeavy && reqDevs > 1)
      ? `Host đang ở trạng thái ${hostState}, hạn chế mở nhiều thiết bị cùng lúc.`
      : '';
    return { ok: !blocked, freeRamGb: Number(freeRamGb.toFixed(2)), cpuLoadPct: Number(cpuLoadPct.toFixed(1)), hostState, blocked, warning: blocked || isHeavy, reason };
  }

  function getMcpConfig() {
    return {
      ready: isProcessRunning(),
      transport: 'stdio',
      command: bin,
      args: ['mcp', '--studio'],
      studioUrl: `http://${studioHost}:${activePort}`,
      proxyPath: `${MOBILE_RUNNER_STUDIO_PROXY_PREFIX}/`,
      capabilities: ['take-over', 'hand-back', 'run-scenario', 'device-grid']
    };
  }

  async function getStatus({ refresh = false } = {}) {
    if (refresh || !lastDoctor) await checkDoctor();
    const sd = shutdownTracker?.getState?.(SHUTDOWN_ENGINE, SHUTDOWN_NAME) || null;
    const running = isProcessRunning();
    const state = sd?.status === 'stopping' ? 'stopping' : (running ? 'running' : 'stopped');
    const devices = running ? await listDevices() : { ok: true, android: [], x86Sim: [], ios: [], counts: { android: 0, ios: 0, x86Sim: 0, total: 0 } };
    return {
      ok: true,
      id: 'mobile-runner',
      name: 'Mobile Runner (Android & iOS)',
      engine: 'mobile-runner',
      installed: Boolean(lastDoctor?.installed),
      runnable: Boolean(lastDoctor?.runnable),
      version: lastDoctor?.version || '',
      state,
      running,
      pid: running ? activePid : null,
      studioHost,
      studioPort: activePort,
      studioProxyPath: `${MOBILE_RUNNER_STUDIO_PROXY_PREFIX}/`,
      startedAt: running ? startedAt : '',
      shutdown: state === 'stopping' ? sd : null,
      devices,
      counts: devices.counts,
      mcp: getMcpConfig(),
      osRole,
      hostResources: checkHostResources({ requestedDevices: 1 }),
      installCommand
    };
  }

  async function startStudio({ port = null, requestedDevices = 1 } = {}) {
    const doctor = await checkDoctor();
    if (!doctor.installed) {
      return { ok: false, code: 'BINARY_NOT_INSTALLED', installCommand, error: `Chưa cài binary "${bin}". Hãy cài bằng: ${installCommand}` };
    }
    if (isProcessRunning()) {
      return { ok: true, status: 'running', alreadyRunning: true, ...(await getStatus()), message: `Mobile Runner Studio đang chạy (PID ${activePid}, port ${activePort}).` };
    }
    const resources = checkHostResources({ requestedDevices });
    if (resources.blocked) {
      return { ok: false, code: 'HOST_OVERLOADED', hostResources: resources, error: `Tạm hoãn bật Mobile Runner Studio để bảo vệ máy: ${resources.reason}` };
    }
    if (port && Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535) activePort = Number(port);

    shutdownTracker?.clear?.(SHUTDOWN_ENGINE, SHUTDOWN_NAME);
    const child = spawnFn(bin, ['mcp', '--studio'], {
      env: { ...process.env, MOBILE_RUNNER_STUDIO_PORT: String(activePort) },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true
    });
    activeChild = child;
    activePid = child?.pid || null;
    startedAt = new Date().toISOString();
    const clearRef = () => { if (activeChild === child) { activeChild = null; activePid = null; startedAt = ''; } };
    child?.once?.('exit', clearRef);
    child?.once?.('error', clearRef);
    child?.unref?.();

    const snap = await getStatus();
    return { ...snap, ok: true, status: 'running', message: `🚀 Đã bật Mobile Runner Studio (port ${activePort}) — MCP sẵn sàng cho Swarm!` };
  }

  async function stopStudio({ force = false } = {}) {
    const childRef = activeChild;
    const pidRef = activePid;
    if (!isProcessRunning()) {
      shutdownTracker?.clear?.(SHUTDOWN_ENGINE, SHUTDOWN_NAME);
      activeChild = null;
      activePid = null;
      startedAt = '';
      return { ok: true, status: 'stopped', message: 'Mobile Runner Studio đã ở trạng thái tắt.' };
    }
    if (force) {
      const killRes = await shutdownTracker.forceStop({ engine: SHUTDOWN_ENGINE, name: SHUTDOWN_NAME, forceKillCmd: null });
      try { childRef?.kill?.('SIGKILL'); } catch {}
      try { if (pidRef) process.kill(pidRef, 'SIGKILL'); } catch {}
      activeChild = null;
      activePid = null;
      startedAt = '';
      return { ...killRes, ok: true, status: 'stopped', forced: true };
    }
    shutdownTracker.beginGracefulStop({
      engine: SHUTDOWN_ENGINE,
      name: SHUTDOWN_NAME,
      graceTimeoutSec: 30,
      probeFn: async () => (isProcessRunning() ? 'running' : 'stopped'),
      stopCmd: { bin: process.execPath, args: ['-e', 'process.exit(0)'] }
    });
    try { childRef?.kill?.('SIGTERM'); } catch {}
    try { if (pidRef) process.kill(pidRef, 'SIGTERM'); } catch {}
    return { ok: true, status: 'stopping', async: true, shutdown: shutdownTracker.getState(SHUTDOWN_ENGINE, SHUTDOWN_NAME), message: '⏳ Đang tắt Mobile Runner Studio an toàn...' };
  }

  async function runScenario({ scenarioPath = '', outDir = '', timeoutMs = 120_000 } = {}) {
    if (!isSafeScenarioArg(scenarioPath) || !isSafeScenarioArg(outDir)) {
      return { ok: false, code: 'INVALID_SCENARIO_ARGS', error: 'Đường dẫn scenarioPath hoặc outDir không hợp lệ.' };
    }
    const res = await execFn(bin, ['run', String(scenarioPath).trim(), String(outDir).trim()], Math.max(5000, Number(timeoutMs) || 120_000));
    if (res?.notFound) return { ok: false, code: 'BINARY_NOT_INSTALLED', installCommand, error: `Chưa cài binary "${bin}".` };
    return { ok: Boolean(res?.ok), exitCode: Number(res?.exitCode ?? (res?.ok ? 0 : 1)), stdout: String(res?.stdout || '').slice(0, 8000), stderr: String(res?.stderr || '').slice(0, 4000), outDir: String(outDir).trim() };
  }

  function dispose() {
    const childRef = activeChild;
    const pidRef = activePid;
    activeChild = null;
    activePid = null;
    startedAt = '';
    try { childRef?.kill?.('SIGTERM'); } catch {}
    try { if (pidRef) process.kill(pidRef, 'SIGTERM'); } catch {}
    try { shutdownTracker?.clear?.(SHUTDOWN_ENGINE, SHUTDOWN_NAME); } catch {}
  }

  return {
    studioHost,
    get studioPort() { return activePort; },
    getTargetEndpoint,
    checkDoctor,
    listDevices,
    checkHostResources,
    getMcpConfig,
    getStatus,
    startStudio,
    stopStudio,
    runScenario,
    dispose
  };
}
