import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DATA_REL = 'data/gpu-fan.json';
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

function clamp(n, lo, hi) { const v = Number(n); if (!Number.isFinite(v)) return lo; return Math.min(hi, Math.max(lo, v)); }
function dataPath() { return path.join(process.cwd(), DATA_REL); }

function loadConfig() {
  if (loaded) return;
  loaded = true;
  try {
    const parsed = JSON.parse(fs.readFileSync(dataPath(), 'utf8'));
    cfg = { ...DEFAULTS, ...parsed };
  } catch { cfg = { ...DEFAULTS }; }
  if (cfg.enabled) startLoop();
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(dataPath()), { recursive: true });
    fs.writeFileSync(dataPath(), JSON.stringify(cfg, null, 2));
  } catch (err) { lastError = 'Không lưu được cấu hình: ' + err.message; }
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    if (display) env.DISPLAY = display;
    if (xauth) env.XAUTHORITY = xauth;
    execFile(cmd, args, { timeout: timeoutMs || 8000, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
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
  const r = await run('nvidia-smi', ['--query-gpu=index,name,temperature.gpu,fan.speed,power.draw', '--format=csv,noheader,nounits'], 8000);
  if (!r.ok) { lastError = 'nvidia-smi: ' + (r.stderr || r.stdout || 'không chạy được').trim().slice(0, 200); return []; }
  return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const p = line.split(',').map((s) => s.trim());
    return {
      index: Number(p[0]) || 0,
      name: p[1] || 'GPU',
      tempC: /^[0-9]+$/.test(p[2] || '') ? Number(p[2]) : null,
      fanPct: /^[0-9]+$/.test(p[3] || '') ? Number(p[3]) : null,
      powerW: Number(p[4]) || null
    };
  });
}

async function applyPct(gpus, pct) {
  await discoverDisplay();
  if (!display) { lastError = 'Không tìm thấy màn hình X (DISPLAY) để điều khiển quạt bằng nvidia-settings.'; return false; }
  const args = ['-c', display];
  for (const g of gpus) {
    args.push('-a', '[gpu:' + g.index + ']/GPUFanControlState=1');
    args.push('-a', '[fan:' + g.index + ']/GPUTargetFanSpeed=' + Math.round(pct));
  }
  const r = await run('nvidia-settings', args, 12000);
  if (!r.ok) {
    lastError = 'nvidia-settings lỗi: ' + (r.stderr || r.stdout || 'không đặt được tốc độ quạt').trim().slice(0, 240) + ' (cần Coolbits=4 trong xorg.conf)';
    return false;
  }
  lastError = '';
  return true;
}

async function resetAuto() {
  await discoverDisplay();
  if (!display) return false;
  const list = await readGpus();
  if (!list.length) return false;
  const args = ['-c', display];
  for (const g of list) args.push('-a', '[gpu:' + g.index + ']/GPUFanControlState=0');
  const r = await run('nvidia-settings', args, 12000);
  if (!r.ok) { lastError = 'Không trả được quạt về Auto: ' + (r.stderr || '').trim().slice(0, 200); return false; }
  return true;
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
  if (busy) return;
  busy = true;
  try {
    const gpus = await readGpus();
    if (!gpus.length || !cfg.enabled) return;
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
  tick(true).catch(() => {});
}

function stopLoop() { if (timer) { clearInterval(timer); timer = null; } }

async function state() {
  const gpus = await readGpus();
  let maxTemp = 0;
  for (const g of gpus) if (g.tempC != null && g.tempC > maxTemp) maxTemp = g.tempC;
  const hasFan = gpus.some((g) => g.fanPct != null);
  return {
    ok: true,
    supported: gpus.length > 0 && hasFan,
    readOnlyReason: gpus.length === 0 ? 'Không thấy GPU NVIDIA trên máy này.' : (hasFan ? '' : 'GPU/driver không báo tốc độ quạt (Fan N/A) nên không điều khiển được.'),
    hostname: (await run('hostname', [], 3000)).stdout.trim(),
    gpus,
    maxTempC: maxTemp || null,
    holdRemainSec: holdUntil > Date.now() ? Math.round((holdUntil - Date.now()) / 1000) : 0,
    appliedPct: applied,
    lastAppliedAt: lastAppliedAt || null,
    display: display || '',
    lastError,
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
