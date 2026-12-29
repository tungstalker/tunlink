import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getEffectiveSudoPassword, runLinuxAdminCommand } from './machine-credentials.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const DEFAULTS = {
  enabled: false,
  mode: 'auto',
  targetGpu: 'all',
  floor: 70,
  fullTemp: 75,
  holdMinutes: 10,
  manualPct: 70
};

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
let lastControlBackend = '';
let lastNeedsSudo = false;
let nvsAvailable = null;
let lastSmiRaw = '';
let lastSmiErr = '';
let lastNvsOut = '';
let lastNvsErr = '';

const NVML_PROBE_PY = `
import ctypes, json, os, sys

def load_nvml():
    cands = ['nvml.dll', r'C:\\Windows\\System32\\nvml.dll'] if os.name == 'nt' else ['libnvidia-ml.so.1', 'libnvidia-ml.so']
    for c in cands:
        try:
            return ctypes.CDLL(c)
        except Exception:
            pass
    return None

nvml = load_nvml()
if not nvml:
    sys.exit(2)

class nvmlUtilization_t(ctypes.Structure):
    _fields_ = [('gpu', ctypes.c_uint), ('memory', ctypes.c_uint)]

class nvmlFanSpeedInfo_t(ctypes.Structure):
    _fields_ = [('version', ctypes.c_uint), ('fan', ctypes.c_uint), ('speed', ctypes.c_uint)]

if nvml.nvmlInit_v2() != 0:
    sys.exit(3)

try:
    cnt = ctypes.c_uint(0)
    if nvml.nvmlDeviceGetCount_v2(ctypes.byref(cnt)) != 0:
        sys.exit(4)
    out = []
    global_fan_idx = 0
    for i in range(cnt.value):
        h = ctypes.c_void_p()
        if nvml.nvmlDeviceGetHandleByIndex_v2(i, ctypes.byref(h)) != 0:
            continue
        name_buf = ctypes.create_string_buffer(128)
        name = name_buf.value.decode('utf-8', 'ignore') if nvml.nvmlDeviceGetName(h, name_buf, 128) == 0 else f'GPU #{i}'
        temp = ctypes.c_uint(0)
        temp_c = temp.value if nvml.nvmlDeviceGetTemperature(h, 0, ctypes.byref(temp)) == 0 else None
        sd_t = ctypes.c_uint(0)
        shutdown_c = sd_t.value if hasattr(nvml, 'nvmlDeviceGetTemperatureThreshold') and nvml.nvmlDeviceGetTemperatureThreshold(h, 0, ctypes.byref(sd_t)) == 0 else None
        sl_t = ctypes.c_uint(0)
        slowdown_c = sl_t.value if hasattr(nvml, 'nvmlDeviceGetTemperatureThreshold') and nvml.nvmlDeviceGetTemperatureThreshold(h, 1, ctypes.byref(sl_t)) == 0 else None
        pwr = ctypes.c_uint(0)
        power_w = round(pwr.value / 1000.0, 2) if hasattr(nvml, 'nvmlDeviceGetPowerUsage') and nvml.nvmlDeviceGetPowerUsage(h, ctypes.byref(pwr)) == 0 else None
        plim = ctypes.c_uint(0)
        power_lim_w = round(plim.value / 1000.0, 2) if hasattr(nvml, 'nvmlDeviceGetPowerManagementLimit') and nvml.nvmlDeviceGetPowerManagementLimit(h, ctypes.byref(plim)) == 0 else None
        util = nvmlUtilization_t()
        util_pct = util.gpu if hasattr(nvml, 'nvmlDeviceGetUtilizationRates') and nvml.nvmlDeviceGetUtilizationRates(h, ctypes.byref(util)) == 0 else None
        fan_all = ctypes.c_uint(0)
        fan_pct = fan_all.value if hasattr(nvml, 'nvmlDeviceGetFanSpeed') and nvml.nvmlDeviceGetFanSpeed(h, ctypes.byref(fan_all)) == 0 else None
        min_f, max_f = ctypes.c_uint(0), ctypes.c_uint(0)
        has_mm = hasattr(nvml, 'nvmlDeviceGetMinMaxFanSpeed') and nvml.nvmlDeviceGetMinMaxFanSpeed(h, ctypes.byref(min_f), ctypes.byref(max_f)) == 0
        nf = ctypes.c_uint(0)
        num_fans = nf.value if hasattr(nvml, 'nvmlDeviceGetNumFans') and nvml.nvmlDeviceGetNumFans(h, ctypes.byref(nf)) == 0 else 0
        fans = []
        for f in range(num_fans):
            sp = ctypes.c_uint(0)
            rc_sp = nvml.nvmlDeviceGetFanSpeed_v2(h, f, ctypes.byref(sp)) if hasattr(nvml, 'nvmlDeviceGetFanSpeed_v2') else -1
            tsp = ctypes.c_uint(0)
            rc_tsp = nvml.nvmlDeviceGetTargetFanSpeed(h, f, ctypes.byref(tsp)) if hasattr(nvml, 'nvmlDeviceGetTargetFanSpeed') else -1
            pol = ctypes.c_uint(0)
            rc_pol = nvml.nvmlDeviceGetFanControlPolicy_v2(h, f, ctypes.byref(pol)) if hasattr(nvml, 'nvmlDeviceGetFanControlPolicy_v2') else -1
            info = nvmlFanSpeedInfo_t(version=(ctypes.sizeof(nvmlFanSpeedInfo_t) | (1 << 24)), fan=f, speed=0)
            rc_rpm = nvml.nvmlDeviceGetFanSpeedRPM(h, ctypes.byref(info)) if hasattr(nvml, 'nvmlDeviceGetFanSpeedRPM') else -1
            fans.append({
                'fanIndex': f,
                'globalIndex': global_fan_idx,
                'speedPct': sp.value if rc_sp == 0 else None,
                'targetPct': tsp.value if rc_tsp == 0 else None,
                'rpm': info.speed if rc_rpm == 0 else None,
                'policy': pol.value if rc_pol == 0 else None
            })
            global_fan_idx += 1
        out.append({
            'index': i,
            'name': name,
            'tempC': temp_c,
            'slowdownTempC': slowdown_c,
            'shutdownTempC': shutdown_c,
            'powerW': power_w,
            'powerLimitW': power_lim_w,
            'utilPct': util_pct,
            'fanPct': fan_pct,
            'minFanPct': min_f.value if has_mm else None,
            'maxFanPct': max_f.value if has_mm else None,
            'fans': fans
        })
    print(json.dumps(out))
finally:
    try:
        nvml.nvmlShutdown()
    except Exception:
        pass
`;

function clamp(n, lo, hi) {
  const v = Number(n);
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

function toFiniteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toIntOrNull(v) {
  const n = toFiniteOrNull(v);
  return n == null ? null : Math.round(n);
}

function dataPath() {
  return path.join(process.cwd(), 'data/gpu-fan.json');
}

function loadConfig() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(dataPath(), 'utf8'));
    cfg = {
      ...DEFAULTS,
      ...raw,
      targetGpu: raw?.targetGpu === undefined || raw?.targetGpu === null ? 'all' : String(raw.targetGpu)
    };
  } catch {
    cfg = { ...DEFAULTS };
  }
  if (cfg.enabled) startLoop();
}

function saveConfig() {
  try {
    atomicWriteFileSync(dataPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch (err) {
    lastError = 'Không lưu được cấu hình: ' + err.message;
  }
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    if (display) env.DISPLAY = display;
    if (xauth) env.XAUTHORITY = xauth;
    execFile(cmd, args, { timeout: timeoutMs || 8000, env }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        code: err ? (err.code || 1) : 0
      });
    });
  });
}

async function runPython(script, args = [], timeoutMs = 8000) {
  const bins = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const bin of bins) {
    const res = await run(bin, ['-c', script, ...args], timeoutMs);
    if (res.ok || (res.code !== 'ENOENT' && !/not found|ENOENT/i.test(res.stderr))) {
      return res;
    }
  }
  return { ok: false, stdout: '', stderr: 'python not found', code: 'ENOENT' };
}

async function discoverDisplay() {
  if (!display) {
    const env = String(process.env.DISPLAY || '').trim();
    if (env) display = env;
  }
  if (!display && process.platform === 'linux') {
    for (const n of [0, 1]) {
      try {
        if (fs.existsSync('/tmp/.X11-unix/X' + n)) {
          display = ':' + n;
          break;
        }
      } catch {}
    }
  }
  if (!xauth && process.platform === 'linux') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const cands = [
      process.env.XAUTHORITY || '',
      path.join(process.env.HOME || '', '.Xauthority'),
      '/run/user/' + uid + '/gdm/Xauthority',
      '/run/user/' + uid + '/lightdm/Xauthority'
    ];
    for (const c of cands) {
      try {
        if (c && fs.existsSync(c)) {
          xauth = c;
          break;
        }
      } catch {}
    }
  }
  return display;
}

/**
 * Parse JSON output produced by the NVML Python probe into normalized GPU objects.
 */
export function parseNvmlProbeOutput(jsonText) {
  const parsed = typeof jsonText === 'string' ? JSON.parse(String(jsonText || '[]')) : jsonText;
  if (!Array.isArray(parsed)) return [];
  let fallbackGlobalIdx = 0;
  return parsed.map((g, pos) => {
    const index = toIntOrNull(g?.index) ?? pos;
    const fansRaw = Array.isArray(g?.fans) ? g.fans : [];
    const fans = fansRaw.map((f, fPos) => {
      const globalIndex = toIntOrNull(f?.globalIndex) ?? fallbackGlobalIdx;
      fallbackGlobalIdx = Math.max(fallbackGlobalIdx + 1, globalIndex + 1);
      return {
        fanIndex: toIntOrNull(f?.fanIndex) ?? fPos,
        globalIndex,
        speedPct: toIntOrNull(f?.speedPct),
        targetPct: toIntOrNull(f?.targetPct),
        rpm: toIntOrNull(f?.rpm),
        policy: toIntOrNull(f?.policy),
        stalled: Boolean(f?.stalled)
      };
    });
    const fanPctFromFans = fans.find((f) => f.speedPct != null)?.speedPct ?? null;
    return {
      index,
      name: String(g?.name || `GPU #${index}`).trim(),
      tempC: toIntOrNull(g?.tempC),
      slowdownTempC: toIntOrNull(g?.slowdownTempC),
      shutdownTempC: toIntOrNull(g?.shutdownTempC),
      powerW: toFiniteOrNull(g?.powerW),
      powerLimitW: toFiniteOrNull(g?.powerLimitW),
      utilPct: toIntOrNull(g?.utilPct),
      fanPct: toIntOrNull(g?.fanPct) ?? fanPctFromFans,
      minFanPct: toIntOrNull(g?.minFanPct),
      maxFanPct: toIntOrNull(g?.maxFanPct),
      fans
    };
  });
}

/**
 * Parse `nvidia-smi --query-gpu=index,name,temperature.gpu,fan.speed,power.draw[,power.limit],utilization.gpu` CSV output.
 */
export function parseNvidiaSmiFanOutput(stdout) {
  const num = (v) => {
    const m = String(v || '').match(/-?[0-9]+(\.[0-9]+)?/);
    return m ? Number(m[0]) : null;
  };
  return String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, pos) => {
      const p = line.split(',').map((s) => s.trim());
      const hasLimit = p.length >= 7;
      const temp = num(p[2]);
      const fan = num(p[3]);
      const powerW = num(p[4]);
      const powerLimitW = hasLimit ? num(p[5]) : null;
      const utilPct = num(hasLimit ? p[6] : p[5]);
      const index = num(p[0]);
      return {
        index: index != null ? Math.round(index) : pos,
        name: p[1] || `GPU #${pos}`,
        tempC: temp != null && temp > 0 ? Math.round(temp) : null,
        slowdownTempC: null,
        shutdownTempC: null,
        powerW: powerW != null ? Math.round(powerW * 100) / 100 : null,
        powerLimitW: powerLimitW != null ? Math.round(powerLimitW * 100) / 100 : null,
        utilPct: utilPct != null ? Math.round(utilPct) : null,
        fanPct: fan != null ? Math.round(fan) : null,
        minFanPct: null,
        maxFanPct: null,
        fans: []
      };
    });
}

/**
 * Detect stalled fans (0 RPM when expected to spin) and high GPU temperatures (>= 80°C).
 */
export function detectFanAnomalies(gpus = []) {
  const warnings = [];
  const annotated = (Array.isArray(gpus) ? gpus : []).map((rawGpu) => {
    const gpu = { ...rawGpu, fans: Array.isArray(rawGpu?.fans) ? rawGpu.fans.map((f) => ({ ...f })) : [] };
    const anySiblingSpinning = gpu.fans.some((f) => (f.rpm != null && f.rpm > 0) || (f.speedPct != null && f.speedPct > 0));
    const hotAlert = gpu.tempC != null && gpu.tempC >= 80;
    if (hotAlert) {
      warnings.push(`🔥 VGA #${gpu.index} (${gpu.name}) đang nóng ${gpu.tempC}°C — cần tăng tốc quạt hoặc kiểm tra tản nhiệt.`);
    }
    for (const fan of gpu.fans) {
      const isZeroRpm = fan.rpm === 0;
      const minFloor = gpu.minFanPct != null ? gpu.minFanPct : 30;
      const targetHigh = fan.targetPct != null && fan.targetPct > minFloor;
      const speedHigh = fan.speedPct != null && fan.speedPct >= 25;
      const hotZero = gpu.tempC != null && gpu.tempC >= 70;
      const siblingMismatch = anySiblingSpinning && (gpu.tempC == null || gpu.tempC >= 45);
      const stalled = Boolean(isZeroRpm && (targetHigh || speedHigh || hotZero || siblingMismatch));
      fan.stalled = stalled;
      if (stalled) {
        const fanLabel = `Quạt #${(fan.fanIndex ?? 0) + 1}`;
        const targetText = fan.targetPct != null ? ` (mục tiêu ${fan.targetPct}%)` : '';
        const siblingText = anySiblingSpinning ? ', trong khi quạt còn lại trên card vẫn đang quay' : '';
        const tempText = gpu.tempC != null ? ` ở ${gpu.tempC}°C` : '';
        warnings.push(
          `⚠️ VGA #${gpu.index} (${gpu.name}${tempText}): ${fanLabel} đang 0 RPM${targetText}${siblingText} — kiểm tra dây quạt, kẹt cánh hoặc lỗi motor quạt.`
        );
      }
    }
    return gpu;
  });
  return { gpus: annotated, warnings };
}

async function readNvidiaSmiFallback() {
  const r = await run(
    'nvidia-smi',
    ['--query-gpu=index,name,temperature.gpu,fan.speed,power.draw,power.limit,utilization.gpu', '--format=csv,noheader,nounits'],
    8000
  );
  lastSmiRaw = r.stdout.trim().slice(0, 500);
  lastSmiErr = r.stderr.trim().slice(0, 200);
  if (!r.ok) {
    lastError = 'nvidia-smi: ' + (lastSmiErr || 'không chạy được');
    return [];
  }
  return parseNvidiaSmiFanOutput(lastSmiRaw);
}

async function enrichNvidiaSettingsFans(gpus) {
  await discoverDisplay();
  if (!display || !gpus.length || process.platform !== 'linux') return gpus;
  const fanMapRes = await run('nvidia-settings', ['-c', display, '-q', 'fans'], 6000);
  if (!fanMapRes.ok) return gpus;
  const fanIndices = [];
  for (const m of fanMapRes.stdout.matchAll(/\[fan:(\d+)\]/g)) {
    const idx = Number(m[1]);
    if (!fanIndices.includes(idx)) fanIndices.push(idx);
  }
  if (!fanIndices.length) return gpus;

  const perFan = [];
  for (const fi of fanIndices) {
    const [sp, rpm, tsp] = await Promise.all([
      run('nvidia-settings', ['-c', display, '-q', `[fan:${fi}]/GPUCurrentFanSpeed`, '-t'], 5000),
      run('nvidia-settings', ['-c', display, '-q', `[fan:${fi}]/GPUCurrentFanSpeedRPM`, '-t'], 5000),
      run('nvidia-settings', ['-c', display, '-q', `[fan:${fi}]/GPUTargetFanSpeed`, '-t'], 5000)
    ]);
    perFan.push({
      globalIndex: fi,
      speedPct: sp.ok ? toIntOrNull(sp.stdout.trim()) : null,
      rpm: rpm.ok ? toIntOrNull(rpm.stdout.trim()) : null,
      targetPct: tsp.ok ? toIntOrNull(tsp.stdout.trim()) : null
    });
  }

  const perGpuCount = Math.max(1, Math.floor(perFan.length / gpus.length));
  let cursor = 0;
  return gpus.map((g, gi) => {
    const count = gi === gpus.length - 1 ? perFan.length - cursor : perGpuCount;
    const slice = perFan.slice(cursor, cursor + count).map((f, fPos) => ({
      fanIndex: fPos,
      globalIndex: f.globalIndex,
      speedPct: f.speedPct,
      targetPct: f.targetPct,
      rpm: f.rpm,
      policy: null,
      stalled: false
    }));
    cursor += count;
    return { ...g, fans: slice };
  });
}

async function readGpusAndFans() {
  const pyRes = await runPython(NVML_PROBE_PY, [], 8000);
  if (pyRes.ok && pyRes.stdout.trim()) {
    try {
      const gpus = parseNvmlProbeOutput(pyRes.stdout.trim());
      if (gpus.length > 0) {
        return detectFanAnomalies(gpus);
      }
    } catch {}
  }

  const smiGpus = await readNvidiaSmiFallback();
  const enriched = await enrichNvidiaSettingsFans(smiGpus);
  return detectFanAnomalies(enriched);
}

/**
 * Scan Linux /sys/class/hwmon for system/chassis/CPU/AMD fan RPM and PWM readings.
 */
export function readSystemFans() {
  if (process.platform !== 'linux') return [];
  const base = '/sys/class/hwmon';
  if (!fs.existsSync(base)) return [];
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(base).filter((d) => d.startsWith('hwmon')).sort();
  } catch {
    return [];
  }
  for (const dir of dirs) {
    const hwPath = path.join(base, dir);
    let chip = dir;
    try {
      chip = fs.readFileSync(path.join(hwPath, 'name'), 'utf8').trim() || dir;
    } catch {}
    let entries = [];
    try {
      entries = fs.readdirSync(hwPath);
    } catch {
      continue;
    }
    for (const file of entries) {
      const m = file.match(/^fan(\d+)_input$/);
      if (!m) continue;
      const num = m[1];
      let rpm = null;
      try {
        const raw = Number(fs.readFileSync(path.join(hwPath, file), 'utf8').trim());
        if (!Number.isFinite(raw) || raw < 0) continue;
        rpm = Math.round(raw);
      } catch {
        continue;
      }
      let label = `Fan ${num}`;
      try {
        const lbl = fs.readFileSync(path.join(hwPath, `fan${num}_label`), 'utf8').trim();
        if (lbl) label = lbl;
      } catch {}
      let pwmPct = null;
      try {
        const pwmPath = path.join(hwPath, `pwm${num}`);
        if (fs.existsSync(pwmPath)) {
          const pwmVal = Number(fs.readFileSync(pwmPath, 'utf8').trim());
          if (Number.isFinite(pwmVal) && pwmVal >= 0 && pwmVal <= 255) {
            pwmPct = Math.round((pwmVal / 255) * 100);
          }
        }
      } catch {}
      out.push({ chip, label, rpm, pwmPct });
    }
  }
  return out;
}

function selectTargetGpus(gpus, targetGpu = cfg.targetGpu) {
  const key = String(targetGpu ?? 'all').trim();
  if (!key || key === 'all') return gpus;
  const idx = Number(key);
  if (!Number.isFinite(idx)) return gpus;
  const matched = gpus.filter((g) => g.index === idx);
  return matched.length ? matched : gpus;
}

function buildNvmlSetterScript(targetIndices, pct, isReset = false) {
  const idxJson = JSON.stringify(targetIndices);
  const safePct = Math.round(clamp(pct, 30, 100));
  return `
import ctypes, json, os, sys
cands = ['nvml.dll', r'C:\\Windows\\System32\\nvml.dll'] if os.name == 'nt' else ['libnvidia-ml.so.1', 'libnvidia-ml.so']
nvml = None
for c in cands:
    try:
        nvml = ctypes.CDLL(c)
        break
    except Exception:
        pass
if not nvml or nvml.nvmlInit_v2() != 0:
    print('NVML_INIT_FAIL', file=sys.stderr)
    sys.exit(2)
try:
    targets = json.loads(${JSON.stringify(idxJson)})
    is_reset = ${isReset ? 'True' : 'False'}
    pct = ${safePct}
    errors = []
    for idx in targets:
        h = ctypes.c_void_p()
        rc = nvml.nvmlDeviceGetHandleByIndex_v2(int(idx), ctypes.byref(h))
        if rc != 0:
            errors.append(f'gpu{idx}:handle_rc={rc}')
            continue
        nf = ctypes.c_uint(0)
        num_fans = nf.value if hasattr(nvml, 'nvmlDeviceGetNumFans') and nvml.nvmlDeviceGetNumFans(h, ctypes.byref(nf)) == 0 else 1
        for f in range(max(1, num_fans)):
            if is_reset:
                if hasattr(nvml, 'nvmlDeviceSetDefaultFanSpeed_v2'):
                    r = nvml.nvmlDeviceSetDefaultFanSpeed_v2(h, f)
                    if r != 0:
                        errors.append(f'gpu{idx}fan{f}:reset_rc={r}')
                elif hasattr(nvml, 'nvmlDeviceSetFanControlPolicy'):
                    r = nvml.nvmlDeviceSetFanControlPolicy(h, f, 0)
                    if r != 0:
                        errors.append(f'gpu{idx}fan{f}:policy_rc={r}')
            else:
                if hasattr(nvml, 'nvmlDeviceSetFanSpeed_v2'):
                    r = nvml.nvmlDeviceSetFanSpeed_v2(h, f, int(pct))
                    if r != 0:
                        errors.append(f'gpu{idx}fan{f}:set_rc={r}')
                else:
                    errors.append(f'gpu{idx}fan{f}:no_nvmlDeviceSetFanSpeed_v2')
    if errors:
        print('; '.join(errors), file=sys.stderr)
        sys.exit(4)
    print('OK')
finally:
    try:
        nvml.nvmlShutdown()
    except Exception:
        pass
`;
}

async function applyViaNvidiaSettings(targets, pct, isReset = false) {
  if (process.platform !== 'linux') return { ok: false, error: '' };
  await discoverDisplay();
  if (!display) return { ok: false, error: 'Không tìm thấy X display (DISPLAY) để điều khiển qua nvidia-settings.' };
  if (nvsAvailable === null) {
    const chk = await run('which', ['nvidia-settings'], 3000);
    nvsAvailable = chk.ok && chk.stdout.trim().length > 0;
  }
  if (!nvsAvailable) return { ok: false, error: 'Máy chưa có nvidia-settings.' };

  const args = ['-c', display];
  const targetIndices = [];
  for (const g of targets) {
    targetIndices.push(g.index);
    if (isReset) {
      args.push('-a', `[gpu:${g.index}]/GPUFanControlState=0`);
    } else {
      args.push('-a', `[gpu:${g.index}]/GPUFanControlState=1`);
      const fanIds = Array.isArray(g.fans) && g.fans.length > 0
        ? g.fans.map((f) => f.globalIndex)
        : [g.index];
      for (const fi of fanIds) {
        args.push('-a', `[fan:${fi}]/GPUTargetFanSpeed=${Math.round(pct)}`);
      }
    }
  }

  const r = await run('nvidia-settings', args, 12000);
  lastNvsOut = r.stdout.trim().slice(0, 400);
  lastNvsErr = r.stderr.trim().slice(0, 400);
  const hasStderrError = /\bERROR:/i.test(r.stderr);
  if (!r.ok || hasStderrError) {
    if (!isReset && targetIndices.length > 0) {
      const rollbackArgs = ['-c', display];
      for (const idx of targetIndices) {
        rollbackArgs.push('-a', `[gpu:${idx}]/GPUFanControlState=0`);
      }
      await run('nvidia-settings', rollbackArgs, 6000);
    }
    return {
      ok: false,
      error: lastNvsErr || lastNvsOut || 'nvidia-settings không đặt được tốc độ quạt (cần Coolbits=4)'
    };
  }
  return { ok: true, backend: 'nvidia-settings' };
}

async function applyViaNvml(targets, pct, isReset = false, { sudoPassword = '', allowAdmin = false } = {}) {
  const targetIndices = targets.map((g) => g.index);
  const pyScript = buildNvmlSetterScript(targetIndices, pct, isReset);

  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  if (process.platform === 'win32' || isRoot) {
    const r = await runPython(pyScript, [], 10000);
    if (r.ok) return { ok: true, backend: 'nvml' };
    return { ok: false, error: (r.stderr || r.stdout || 'NVML không đặt được tốc độ quạt').trim().slice(0, 260) };
  }

  if (process.platform === 'linux' && allowAdmin) {
    const b64 = Buffer.from(pyScript, 'utf8').toString('base64');
    const cmd = `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`;
    const adminRes = await runLinuxAdminCommand(cmd, sudoPassword, 15000);
    if (adminRes.ok) {
      return { ok: true, backend: 'nvml-sudo' };
    }
    return {
      ok: false,
      needsSudoPassword: Boolean(adminRes.needsSudoPassword),
      error: adminRes.needsSudoPassword
        ? 'Cần mật khẩu sudo Ubuntu (hoặc bật Coolbits=4 trong Xorg) để điều khiển quạt GPU trực tiếp qua NVML.'
        : (adminRes.error || 'NVML sudo thất bại')
    };
  }

  return { ok: false, error: '' };
}

async function applyPct(gpus, pct, { targetGpu = cfg.targetGpu, sudoPassword = '', allowAdmin = false } = {}) {
  const targets = selectTargetGpus(gpus, targetGpu);
  if (!targets.length) {
    lastError = 'Không tìm thấy GPU mục tiêu để đặt tốc độ quạt.';
    return false;
  }

  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  if (process.platform === 'win32' || isRoot) {
    const directRes = await applyViaNvml(targets, pct, false, { sudoPassword, allowAdmin: false });
    if (directRes.ok) {
      lastControlBackend = directRes.backend;
      lastNeedsSudo = false;
      lastError = '';
      return true;
    }
  }

  const nvsRes = await applyViaNvidiaSettings(targets, pct, false);
  if (nvsRes.ok) {
    lastControlBackend = nvsRes.backend;
    lastNeedsSudo = false;
    lastError = '';
    return true;
  }

  if (process.platform === 'linux' && allowAdmin) {
    const nvmlAdminRes = await applyViaNvml(targets, pct, false, { sudoPassword, allowAdmin: true });
    if (nvmlAdminRes.ok) {
      lastControlBackend = nvmlAdminRes.backend;
      lastNeedsSudo = false;
      lastError = '';
      return true;
    }
    lastNeedsSudo = Boolean(nvmlAdminRes.needsSudoPassword);
    lastError = nvmlAdminRes.error || nvsRes.error || 'Không đặt được tốc độ quạt GPU.';
    return false;
  }

  lastNeedsSudo = process.platform === 'linux';
  lastError = nvsRes.error || 'Cần mật khẩu sudo Ubuntu (hoặc bật Coolbits=4 trong Xorg) để điều khiển quạt GPU trực tiếp qua NVML.';
  return false;
}

async function resetAuto({ targetGpu = cfg.targetGpu, sudoPassword = '', allowAdmin = false } = {}) {
  const { gpus } = await readGpusAndFans();
  const targets = selectTargetGpus(gpus, targetGpu);
  if (!targets.length) return false;

  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  if (process.platform === 'win32' || isRoot) {
    const directRes = await applyViaNvml(targets, 0, true, { sudoPassword, allowAdmin: false });
    if (directRes.ok) {
      lastControlBackend = directRes.backend;
      lastNeedsSudo = false;
      lastError = '';
      return true;
    }
  }

  const nvsRes = await applyViaNvidiaSettings(targets, 0, true);
  if (nvsRes.ok) {
    lastControlBackend = nvsRes.backend;
    lastNeedsSudo = false;
    lastError = '';
    return true;
  }

  if (process.platform === 'linux' && allowAdmin) {
    const nvmlAdminRes = await applyViaNvml(targets, 0, true, { sudoPassword, allowAdmin: true });
    if (nvmlAdminRes.ok) {
      lastControlBackend = nvmlAdminRes.backend;
      lastNeedsSudo = false;
      lastError = '';
      return true;
    }
    lastNeedsSudo = Boolean(nvmlAdminRes.needsSudoPassword);
    lastError = nvmlAdminRes.error || nvsRes.error || 'Không trả được quạt GPU về Auto gốc.';
    return false;
  }

  lastError = nvsRes.error || 'Không trả được quạt GPU về Auto gốc.';
  return false;
}

function targetPercent(gpus) {
  const now = Date.now();
  const holdMs = clamp(cfg.holdMinutes, 0, 60) * 60000;
  const targets = selectTargetGpus(gpus, cfg.targetGpu);
  let maxTemp = 0;
  for (const g of targets) {
    if (g.tempC != null && g.tempC > maxTemp) maxTemp = g.tempC;
  }
  const hot = maxTemp > clamp(cfg.fullTemp, 50, 95);
  if (hot) holdUntil = now + holdMs;
  const holding = holdUntil > now;
  if (cfg.mode === 'manual') return hot ? 100 : clamp(cfg.manualPct, 30, 100);
  return hot || holding ? 100 : clamp(cfg.floor, 30, 100);
}

async function tick(force, { sudoPassword = '', interactive = false } = {}) {
  if (!cfg.enabled) return;
  if (busy) return;
  busy = true;
  try {
    const { gpus } = await readGpusAndFans();
    if (!gpus.length) return;
    const pct = targetPercent(gpus);
    if (force || applied == null || Math.abs(applied - pct) >= 1) {
      const hasVaultPass = Boolean(getEffectiveSudoPassword('').password);
      const allowAdmin = Boolean(interactive || sudoPassword || hasVaultPass || (typeof process.getuid === 'function' && process.getuid() === 0));
      const ok = await applyPct(gpus, pct, { targetGpu: cfg.targetGpu, sudoPassword, allowAdmin });
      if (ok) {
        applied = pct;
        lastAppliedAt = Date.now();
      } else {
        applied = null;
      }
    }
  } finally {
    busy = false;
  }
}

function startLoop() {
  if (timer) return;
  timer = setInterval(() => {
    tick(false, { interactive: false }).catch(() => {});
  }, 5000);
  if (timer.unref) timer.unref();
}

function stopLoop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function initGpuFanOnStartup() {
  loadConfig();
}

export function stopGpuFanLoop() {
  stopLoop();
}

async function state() {
  const [{ gpus, warnings }, systemFans] = await Promise.all([
    readGpusAndFans(),
    Promise.resolve(readSystemFans())
  ]);
  let maxTemp = 0;
  for (const g of gpus) {
    if (g.tempC != null && g.tempC > maxTemp) maxTemp = g.tempC;
  }
  const hasFan = gpus.some((g) => g.fanPct != null || (Array.isArray(g.fans) && g.fans.length > 0));
  const hasVaultPass = Boolean(getEffectiveSudoPassword('').password);
  const controllable = gpus.length > 0 && hasFan && (
    process.platform === 'win32' ||
    (typeof process.getuid === 'function' && process.getuid() === 0) ||
    hasVaultPass ||
    Boolean(display)
  );
  return {
    ok: true,
    supported: gpus.length > 0 && hasFan,
    controllable,
    controlBackend: lastControlBackend || (process.platform === 'win32' ? 'nvml' : (hasVaultPass ? 'nvml-sudo' : (display ? 'nvidia-settings' : 'none'))),
    needsSudoPassword: lastNeedsSudo,
    readOnlyReason: gpus.length === 0
      ? 'Không thấy GPU NVIDIA trên máy này.'
      : (hasFan ? '' : 'GPU/driver không báo tốc độ quạt (Fan N/A).'),
    hostname: os.hostname(),
    gpus,
    systemFans,
    warnings,
    maxTempC: maxTemp || null,
    holdRemainSec: holdUntil > Date.now() ? Math.round((holdUntil - Date.now()) / 1000) : 0,
    appliedPct: applied,
    lastAppliedAt: lastAppliedAt || null,
    display: display || '',
    lastError,
    raw: {
      smi: lastSmiRaw,
      smiErr: lastSmiErr,
      nvsOut: lastNvsOut,
      nvsErr: lastNvsErr,
      nvsAvailable
    },
    config: cfg
  };
}

export async function handleGpuFanRequest(req, res, url, sendJson, readJsonBody) {
  if (process.platform === 'darwin') {
    return sendJson(res, 200, {
      ok: true,
      supported: false,
      fanless: true,
      platform: 'darwin',
      controllable: false,
      gpus: [],
      systemFans: [],
      warnings: [],
      message: 'macOS không hỗ trợ điều khiển quạt GPU rời.'
    });
  }
  loadConfig();
  if (req.method === 'GET') {
    return sendJson(res, 200, await state());
  }
  const body = await readJsonBody(req);
  const action = String(body.action || 'save');
  const sudoPassword = String(body.sudoPassword || '');
  if (action === 'reset') {
    cfg.enabled = false;
    cfg.mode = 'auto';
    applied = null;
    holdUntil = 0;
    if (body.targetGpu !== undefined) cfg.targetGpu = String(body.targetGpu || 'all');
    saveConfig();
    stopLoop();
    await resetAuto({ targetGpu: cfg.targetGpu, sudoPassword, allowAdmin: true });
    return sendJson(res, 200, await state());
  }
  if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
  if (body.mode === 'auto' || body.mode === 'manual') cfg.mode = body.mode;
  if (body.targetGpu !== undefined) cfg.targetGpu = String(body.targetGpu || 'all');
  if (body.floor != null) cfg.floor = clamp(body.floor, 30, 100);
  if (body.fullTemp != null) cfg.fullTemp = clamp(body.fullTemp, 50, 95);
  if (body.holdMinutes != null) cfg.holdMinutes = clamp(body.holdMinutes, 0, 60);
  if (body.manualPct != null) cfg.manualPct = clamp(body.manualPct, 30, 100);
  saveConfig();
  if (cfg.enabled) {
    startLoop();
    await tick(true, { sudoPassword, interactive: true });
  } else {
    stopLoop();
    applied = null;
    await resetAuto({ targetGpu: cfg.targetGpu, sudoPassword, allowAdmin: true });
  }
  return sendJson(res, 200, await state());
}
