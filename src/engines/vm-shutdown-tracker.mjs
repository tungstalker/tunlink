import { execFile, spawn } from 'node:child_process';

export const FULL_OS_GRACE_TIMEOUT_SEC = 120;
export const LIGHT_CONTAINER_GRACE_TIMEOUT_SEC = 30;

const FULL_OS_ENGINES = new Set(['kvm', 'quickemu', 'multipass', 'virtualbox', 'vmware', 'hyperv', 'utm']);
const FULL_OS_PATTERN_RE = /(dockurr|macos|sequoia|tahoe|windows|win11|win10|osx)/i;
const STOPPED_STATUS_RE = /^(exited|stopped|dead|missing|shut\s*off|shutoff|poweroff|off|not\s*found)$/i;
const FINISHED_RETENTION_MS = 30_000;

export function resolveGraceTimeoutSec({ engine = 'docker', image = '', template = '', name = '' } = {}) {
  const eng = String(engine || 'docker').toLowerCase().trim();
  if (FULL_OS_ENGINES.has(eng)) return FULL_OS_GRACE_TIMEOUT_SEC;
  if (FULL_OS_PATTERN_RE.test(`${image || ''} ${template || ''} ${name || ''}`)) return FULL_OS_GRACE_TIMEOUT_SEC;
  return LIGHT_CONTAINER_GRACE_TIMEOUT_SEC;
}

export function computeShutdownPhaseAndProgress({
  elapsedSec = 0,
  graceTimeoutSec = LIGHT_CONTAINER_GRACE_TIMEOUT_SEC,
  finished = false,
  forced = false
} = {}) {
  if (finished) return { phase: forced ? 'Đã tắt cưỡng bức' : 'Đã tắt hoàn toàn', progressPct: 100 };
  const grace = Math.max(1, Number(graceTimeoutSec) || LIGHT_CONTAINER_GRACE_TIMEOUT_SEC);
  const ratio = Math.max(0, Math.min(1, Math.max(0, Number(elapsedSec) || 0) / grace));
  const progressPct = Math.min(95, Math.max(5, Math.round(5 + ratio * 90)));
  const phase = ratio < 0.2
    ? 'Gửi tín hiệu tắt an toàn (ACPI)...'
    : ratio < 0.7
    ? 'Đang chờ hệ điều hành đóng tiến trình...'
    : 'Đang lưu trạng thái đĩa...';
  return { phase, progressPct };
}

function buildEngineCmd(kind, engine, name, graceTimeoutSec = LIGHT_CONTAINER_GRACE_TIMEOUT_SEC) {
  const eng = String(engine || 'docker').toLowerCase().trim();
  const grace = String(Math.max(5, Math.round(Number(graceTimeoutSec) || LIGHT_CONTAINER_GRACE_TIMEOUT_SEC)));
  const safePs = String(name || '').replace(/'/g, "''");
  if (kind === 'stop') {
    const map = {
      docker: { bin: 'docker', args: ['stop', '-t', grace, name] },
      multipass: { bin: 'multipass', args: ['stop', name] },
      kvm: { bin: 'virsh', args: ['shutdown', name] },
      virtualbox: { bin: 'VBoxManage', args: ['controlvm', name, 'acpipowerbutton'] },
      wsl: { bin: 'wsl', args: ['--terminate', name] },
      hyperv: { bin: 'powershell.exe', args: ['-NoProfile', '-Command', `Stop-VM -Name '${safePs}'`] }
    };
    return map[eng] || null;
  }
  const killMap = {
    docker: { bin: 'docker', args: ['kill', name] },
    multipass: { bin: 'multipass', args: ['stop', '--force', name] },
    kvm: { bin: 'virsh', args: ['destroy', name] },
    virtualbox: { bin: 'VBoxManage', args: ['controlvm', name, 'poweroff'] },
    wsl: { bin: 'wsl', args: ['--terminate', name] },
    hyperv: { bin: 'powershell.exe', args: ['-NoProfile', '-Command', `Stop-VM -Name '${safePs}' -TurnOff`] }
  };
  return killMap[eng] || null;
}

function execFilePromise(bin, args, timeoutMs = 6000) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err ? (err.message || String(err)) : '' });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: '', error: err?.message || String(err) });
    }
  });
}

async function defaultProbeStatusFn(engine, name) {
  const eng = String(engine || 'docker').toLowerCase().trim();
  if (eng === 'docker') {
    const r = await execFilePromise('docker', ['inspect', '-f', '{{.State.Status}}', name], 5000);
    if (!r.ok) return /no such (object|container)/i.test(`${r.stderr} ${r.error}`) ? 'missing' : 'unknown';
    return r.stdout.trim().toLowerCase() || 'unknown';
  }
  if (eng === 'kvm') {
    const r = await execFilePromise('virsh', ['domstate', name], 5000);
    return r.ok ? (r.stdout.trim().toLowerCase() || 'unknown') : 'missing';
  }
  if (eng === 'virtualbox') {
    const r = await execFilePromise('VBoxManage', ['showvminfo', name, '--machinereadable'], 5000);
    if (!r.ok) return 'missing';
    const m = r.stdout.match(/^VMState="([^"]+)"/m);
    return m ? m[1].trim().toLowerCase() : 'unknown';
  }
  if (eng === 'multipass') {
    const r = await execFilePromise('multipass', ['info', name, '--format', 'json'], 5000);
    if (!r.ok) return 'missing';
    try { return String(JSON.parse(r.stdout || '{}')?.info?.[name]?.state || 'unknown').trim().toLowerCase(); } catch { return 'unknown'; }
  }
  return 'unknown';
}

function defaultSpawnStopFn({ engine, name, graceTimeoutSec, stopCmd, onExit }) {
  const cmd = stopCmd || buildEngineCmd('stop', engine, name, graceTimeoutSec);
  if (!cmd?.bin) {
    if (typeof onExit === 'function') queueMicrotask(() => onExit({ code: 1, error: `Unsupported stop engine: ${engine}` }));
    return { ok: false, error: `Unsupported stop engine: ${engine}` };
  }
  try {
    const child = spawn(cmd.bin, cmd.args || [], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr?.on('data', (c) => { if (stderr.length < 1000) stderr += String(c); });
    child.once('error', (err) => onExit?.({ code: 1, error: err?.message || String(err), stderr: stderr.trim() }));
    child.once('exit', (code) => onExit?.({ code: typeof code === 'number' ? code : 0, stderr: stderr.trim() }));
    child.unref?.();
    return { ok: true, pid: child.pid || null };
  } catch (err) {
    queueMicrotask(() => onExit?.({ code: 1, error: err?.message || String(err) }));
    return { ok: false, error: err?.message || String(err) };
  }
}

async function defaultForceKillFn({ engine, name, forceKillCmd }) {
  const cmd = forceKillCmd || buildEngineCmd('kill', engine, name);
  if (!cmd?.bin) return { ok: false, error: `Unsupported force-stop engine: ${engine}` };
  const r = await execFilePromise(cmd.bin, cmd.args || [], 15000);
  if (!r.ok && /not running|no such|is not running|shut off/i.test(`${r.stderr} ${r.error}`)) return { ok: true, alreadyStopped: true };
  return r;
}

export function createVmShutdownTracker({
  spawnStopFn = defaultSpawnStopFn,
  probeStatusFn = defaultProbeStatusFn,
  forceKillFn = defaultForceKillFn,
  pollIntervalMs = 1800,
  nowFn = () => Date.now()
} = {}) {
  const jobs = new Map();
  const makeKey = (engine, name) => `${String(engine || '').toLowerCase().trim()}:${String(name || '').trim()}`;
  const stopTimer = (rec) => { if (rec?.timer) { clearInterval(rec.timer); rec.timer = null; } };

  function snapshotOf(rec) {
    if (!rec) return null;
    const now = Number(nowFn()) || Date.now();
    const isFinished = rec.status === 'stopped';
    const elapsedSec = isFinished && typeof rec.finalElapsedSec === 'number'
      ? rec.finalElapsedSec
      : Math.max(0, Math.floor((now - rec.startedAtMs) / 1000));
    const { phase, progressPct } = computeShutdownPhaseAndProgress({ elapsedSec, graceTimeoutSec: rec.graceTimeoutSec, finished: isFinished, forced: rec.forced });
    return {
      key: rec.key,
      engine: rec.engine,
      name: rec.name,
      status: rec.status,
      startedAt: rec.startedAt,
      elapsedSec,
      graceTimeoutSec: rec.graceTimeoutSec,
      phase,
      progressPct,
      forced: Boolean(rec.forced),
      error: rec.error || '',
      finishedAt: rec.finishedAt || ''
    };
  }

  function markStopped(rec, { forced = false, error = '' } = {}) {
    if (!rec || rec.status === 'stopped') return;
    stopTimer(rec);
    const now = Number(nowFn()) || Date.now();
    rec.status = 'stopped';
    rec.forced = Boolean(forced);
    rec.error = error ? String(error).slice(0, 400) : '';
    rec.finalElapsedSec = Math.max(0, Math.floor((now - rec.startedAtMs) / 1000));
    rec.finishedAtMs = now;
    rec.finishedAt = new Date(now).toISOString();
  }

  function pruneStale() {
    const now = Number(nowFn()) || Date.now();
    for (const [k, rec] of jobs.entries()) {
      if (rec.status === 'stopped' && rec.finishedAtMs && now - rec.finishedAtMs > FINISHED_RETENTION_MS) jobs.delete(k);
    }
  }

  function getState(engine, name) {
    pruneStale();
    const rec = jobs.get(makeKey(engine, name));
    return rec ? snapshotOf(rec) : null;
  }

  function listActive() {
    pruneStale();
    return [...jobs.values()].map(snapshotOf);
  }

  function beginGracefulStop({ engine, name, image = '', template = '', graceTimeoutSec = null, stopCmd = null, probeFn = null, forceKillCmd = null } = {}) {
    const key = makeKey(engine, name);
    const existing = jobs.get(key);
    if (existing?.status === 'stopping') {
      const snap = snapshotOf(existing);
      return { ok: true, status: 'stopping', async: true, alreadyStopping: true, shutdown: snap, message: `⏳ "${name}" đang tắt an toàn (${snap.elapsedSec}s / ${snap.graceTimeoutSec}s)...` };
    }
    const now = Number(nowFn()) || Date.now();
    const resolvedGrace = Number(graceTimeoutSec) > 0 ? Math.round(Number(graceTimeoutSec)) : resolveGraceTimeoutSec({ engine, image, template, name });
    const rec = {
      key,
      engine: String(engine || 'docker').toLowerCase().trim(),
      name: String(name || '').trim(),
      status: 'stopping',
      startedAtMs: now,
      startedAt: new Date(now).toISOString(),
      graceTimeoutSec: resolvedGrace,
      forced: false,
      error: '',
      finishedAt: '',
      finishedAtMs: 0,
      finalElapsedSec: null,
      forceKillCmd,
      timer: null,
      polling: false,
      stopExitedCleanly: false
    };
    jobs.set(key, rec);

    const activeProbe = typeof probeFn === 'function' ? probeFn : probeStatusFn;
    const runProbe = async () => {
      if (rec.status !== 'stopping' || rec.polling) return;
      rec.polling = true;
      try {
        const norm = String((await activeProbe(rec.engine, rec.name)) || '').trim().toLowerCase();
        if (STOPPED_STATUS_RE.test(norm) || (rec.stopExitedCleanly && norm !== 'running')) markStopped(rec, { forced: false });
      } catch {} finally { rec.polling = false; }
    };

    rec.timer = setInterval(runProbe, Math.max(50, Number(pollIntervalMs) || 1800));
    rec.timer.unref?.();

    const spawnRes = spawnStopFn({
      engine: rec.engine,
      name: rec.name,
      graceTimeoutSec: resolvedGrace,
      stopCmd,
      onExit: (info = {}) => {
        if (rec.status !== 'stopping') return;
        if (info.code === 0 && !info.error) rec.stopExitedCleanly = true;
        else rec.error = String(info.error || info.stderr || '').slice(0, 400);
        runProbe();
      }
    });
    if (spawnRes?.ok === false && spawnRes.error) rec.error = String(spawnRes.error).slice(0, 400);

    const snap = snapshotOf(rec);
    return { ok: true, status: 'stopping', async: true, shutdown: snap, message: `⏳ Đang gửi tín hiệu tắt an toàn cho "${rec.name}" (chờ tối đa ${resolvedGrace}s)...` };
  }

  async function forceStop({ engine, name, forceKillCmd = null } = {}) {
    const key = makeKey(engine, name);
    const now = Number(nowFn()) || Date.now();
    let rec = jobs.get(key);
    if (!rec) {
      rec = {
        key,
        engine: String(engine || 'docker').toLowerCase().trim(),
        name: String(name || '').trim(),
        status: 'stopping',
        startedAtMs: now,
        startedAt: new Date(now).toISOString(),
        graceTimeoutSec: resolveGraceTimeoutSec({ engine, name }),
        forced: false,
        error: '',
        finishedAt: '',
        finishedAtMs: 0,
        finalElapsedSec: null,
        forceKillCmd,
        timer: null
      };
      jobs.set(key, rec);
    }
    stopTimer(rec);
    const killRes = await forceKillFn({ engine: rec.engine, name: rec.name, forceKillCmd: forceKillCmd || rec.forceKillCmd });
    if (!killRes || killRes.ok === false) {
      return { ok: false, status: rec.status, shutdown: snapshotOf(rec), error: killRes?.stderr || killRes?.error || `Không thể tắt cưỡng bức "${name}".` };
    }
    markStopped(rec, { forced: true });
    return { ok: true, status: 'stopped', forced: true, shutdown: snapshotOf(rec), message: `⚡ Đã tắt cưỡng bức "${rec.name}" thành công!` };
  }

  function clear(engine, name) {
    const key = makeKey(engine, name);
    const rec = jobs.get(key);
    if (rec) stopTimer(rec);
    return jobs.delete(key);
  }

  function dispose() {
    for (const rec of jobs.values()) stopTimer(rec);
    jobs.clear();
  }

  return { makeKey, getState, listActive, beginGracefulStop, forceStop, clear, dispose };
}

export const vmShutdownTracker = createVmShutdownTracker();
