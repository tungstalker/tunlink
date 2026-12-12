import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = { enabled: false, mode: 'auto', floor: 70, fullTemp: 75, holdMinutes: 10, manualPct: 70 };
let cfg = { ...DEFAULTS };
let holdUntil = 0;
let timer = null;
let busy = false;
let lastError = '';
let lastAppliedAt = 0;
let display = '';
let xauth = '';
let loaded = false;
let applied = null;
let lastSmiRaw = '';
let lastSmiErr = '';
let nvsAvailable = null;
let lastNvsOut = '';
let lastNvsErr = '';

function clamp(n, lo, hi) { const v = Number(n); if (!Number.isFinite(v)) return lo; return Math.min(hi, Math.max(lo, v)); }
function dataPath() { return path.join(process.cwd(), 'data/gpu-fan.json'); }

function loadConfig() {
  if (loaded) return;
  loaded = true;
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(dataPath(), 'utf8')) }; }
  catch { cfg = { ...DEFAULTS }; }
  if (cfg.enabled) startLoop();
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(dataPath()), { recursive: true });
    fs.writeFileSync(dataPath(), JSON.stringify(cfg, null, 2));
  } catch (err) { lastError = 'Khong luu duoc cau hinh: ' + err.message; }
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    if (display) env.DISPLAY = display;
    if (xauth) env.XAUTHORITY = xauth;
    execFile(cmd, args, { timeout: timeoutMs || 8000, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), code: err ? (err.code || 1) : 0 });
    });
  });
}

async function discoverDisplay() {
  if (!display) {
    const env = String(process.env.DISPLAY || '').trim();
    if (env) display = env;
  }
  if (!display) {
    for (const n of [0, 1]) {
      try { if (fs.existsSync('/tmp/.X11-unix/X' + n)) { display = ':' + n; break; } } catch {}
    }
  }
  if (!xauth) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const cands = [process.env.XAUTHORITY || '', path.join(process.env.HOME || '', '.Xauthority'), '/run/user/' + uid + '/gdm/Xauthority', '/run/user/' + uid + '/lightdm/Xauthority'];
    for (const c of cands) { try { if (c && fs.existsSync(c)) { xauth = c; break; } } catch {} }
  }
  return display;
}

async function readGpus() {
  const r = await run('nvidia-smi', ['--query-gpu=index,name,temperature.gpu,fan.speed,power.draw,utilization.gpu', '--format=csv,noheader,nounits'], 8000);
  lastSmiRaw = r.stdout.trim().slice(0, 500);
  lastSmiErr = r.stderr.trim().slice(0, 200);
  if (!r.ok) { lastError = 'nvidia-smi: ' + (lastSmiErr || 'khong chay duoc'); return []; }
  const num = (v) => { const m = String(v || '').match(/-?[0-9]+(\.[0-9]+)?/); return m ? Number(m[0]) : null; };
  return lastSmiRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const p = line.split(',').map((s) => s.trim());
    const temp = num(p[2]);
    const fan = num(p[3]);
    return {
      index: Number(p[0]) || 0,
      name: p[1] || 'GPU',
      tempC: temp != null && temp > 0 ? Math.round(temp) : null,
      fanPct: fan != null ? Math.round(fan) : null,
      powerW: num(p[4]),
      utilPct: num(p[5])
    };
  });
}

async function nvs(args) {
  await discoverDisplay();
  if (!display) { lastError = 'Khong tim thay X display (DISPLAY) de dieu khien quat.'; return false; }
  if (nvsAvailable === null) {
    const chk = await run('which', ['nvidia-settings'], 3000);
    nvsAvailable = chk.ok && chk.stdout.trim().length > 0;
  }
  if (!nvsAvailable) { lastError = 'May nay khong co nvidia-settings (goi NVIDIA driver chua day du).'; return false; }
  const r = await run('nvidia-settings', args, 15000);
  lastNvsOut = r.stdout.trim().slice(0, 400);
  lastNvsErr = r.stderr.trim().slice(0, 400);
  if (!r.ok) {
    lastError = 'nvidia-settings loi: ' + (lastNvsErr || lastNvsOut || 'khong dat duoc toc do quat') + ' (can Coolbits=4 trong xorg.conf)';
    return false;
  }
  lastError = '';
  return true;
}

async function applyPct(gpus, pct) {
  const args = ['-c', display || ':0'];
  for (const g of gpus) {
    args.push('-a', '[gpu:' + g.index + ']/GPUFanControlState=1');
    args.push('-a', '[fan:' + g.index + ']/GPUTargetFanSpeed=' + Math.round(pct));
  }
  return nvs(args);
}

async function resetAuto() {
  const gpus = await readGpus();
  if (!gpus.length) return false;
  const args = ['-c', display || ':0'];
  for (const g of gpus) args.push('-a', '[gpu:' + g.index + ']/GPUFanControlState=0');
  return nvs(args);
}

function targetPercent(gpus) {
  const now = Date.now();
  const holdMs = clamp(cfg.holdMinutes, 0, 60) * 60000;
  let maxTemp = 0;
  for (const g of gpus) if (g.tempC != null && g.tempC > maxTemp) maxTemp = g.tempC;
  const hot = maxTemp > clamp(cfg.fullTemp, 50, 95);
  if (hot) holdUntil = now + holdMs;
  const holding = holdUntil > now;
  if (cfg.mode === 'manual') return hot ? 100 : clamp(cfg.manualPct, 30, 100);
  return hot || holding ? 100 : clamp(cfg.floor, 30, 100);
}

async function tick(force) {
  if (!cfg.enabled) return;
  if (busy) return;
  busy = true;
  try {
    const gpus = await readGpus();
    if (!gpus.length) return;
    const pct = targetPercent(gpus);
    if (force || applied == null || Math.abs(applied - pct) >= 1) {
      const ok = await applyPct(gpus, pct);
      if (ok) { applied = pct; lastAppliedAt = Date.now(); } else { applied = null; }
    }
  } finally { busy = false; }
}

function startLoop() {
  if (timer) return;
  timer = setInterval(() => { tick(false).catch(() => {}); }, 5000);
  if (timer.unref) timer.unref();
}

function stopLoop() { if (timer) { clearInterval(timer); timer = null; } }

async function readFanDetails(gpus) {
  if (!display) return [];
  const out = [];
  for (const g of gpus) {
    const a = await run('nvidia-settings', ['-c', display, '-q', '[fan:' + g.index + ']/GPUCurrentFanSpeed', '-t'], 6000);
    const b = await run('nvidia-settings', ['-c', display, '-q', '[fan:' + g.index + ']/GPUCurrentFanSpeedRPM', '-t'], 6000);
    out.push({ index: g.index, pct: a.ok ? String(a.stdout).trim().slice(0, 12) : '', rpm: b.ok ? String(b.stdout).trim().slice(0, 12) : '' });
  }
  return out;
}
async function state() {
  const gpus = await readGpus();
  let maxTemp = 0;
  for (const g of gpus) if (g.tempC != null && g.tempC > maxTemp) maxTemp = g.tempC;
  const hasFan = gpus.some((g) => g.fanPct != null);
  return {
    ok: true,
    supported: gpus.length > 0 && hasFan,
    readOnlyReason: gpus.length === 0 ? 'Khong thay GPU NVIDIA tren may nay.' : (hasFan ? '' : 'GPU/driver khong bao toc do quat (Fan N/A).'),
    hostname: (await run('hostname', [], 3000)).stdout.trim(),
    gpus,
    maxTempC: maxTemp || null,
    fanDetails: await readFanDetails(gpus),
    holdRemainSec: holdUntil > Date.now() ? Math.round((holdUntil - Date.now()) / 1000) : 0,
    appliedPct: applied,
    lastAppliedAt: lastAppliedAt || null,
    display: display || '',
    lastError,
    raw: { smi: lastSmiRaw, smiErr: lastSmiErr, nvsOut: lastNvsOut, nvsErr: lastNvsErr, nvsAvailable },
    config: cfg
  };
}

export async function handleGpuFanRequest(req, res, url, sendJson, readJsonBody) {
  loadConfig();
  if (req.method === 'GET') return sendJson(res, 200, await state());
  const body = await readJsonBody(req);
  const action = String(body.action || 'save');
  if (action === 'reset') {
    cfg.enabled = false; cfg.mode = 'auto'; applied = null; holdUntil = 0;
    saveConfig(); stopLoop();
    await resetAuto();
    return sendJson(res, 200, await state());
  }
  if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
  if (body.mode === 'auto' || body.mode === 'manual') cfg.mode = body.mode;
  if (body.floor != null) cfg.floor = clamp(body.floor, 30, 100);
  if (body.fullTemp != null) cfg.fullTemp = clamp(body.fullTemp, 50, 95);
  if (body.holdMinutes != null) cfg.holdMinutes = clamp(body.holdMinutes, 0, 60);
  if (body.manualPct != null) cfg.manualPct = clamp(body.manualPct, 30, 100);
  saveConfig();
  if (cfg.enabled) { startLoop(); await tick(true); } else { stopLoop(); applied = null; await resetAuto(); }
  return sendJson(res, 200, await state());
}
