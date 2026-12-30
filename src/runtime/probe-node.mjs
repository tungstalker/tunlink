/**
 * Cross-OS Node Fact Sheet Probe (Linux / macOS / Windows).
 * Zero npm dependencies; never throws on missing OS binaries.
 */
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseListeningServices, auditListeningBinds } from './swarm-shield.mjs';
import { BUILTIN_ENGINE_ID, probeBuiltinEngineStatus, detectMacMlxAdapter } from './builtin-engine.mjs';
import { probeAgyStatus } from './agy-status.mjs';

const execFileAsync = promisify(execFile);

export const FACT_SHEET_SCHEMA_VERSION = '1.0.0';

const VALID_HOST_STATES = new Set(['IDLE', 'ACTIVE_LIGHT', 'GAMING', 'HEAVY_GPU']);
const HOST_STATE_ALIASES = Object.freeze({ READY: 'IDLE', LIGHT: 'ACTIVE_LIGHT', DRAINED: 'HEAVY_GPU', CPU_ONLY: 'GAMING' });
const SKIP_FS_TYPES = new Set(['tmpfs', 'devtmpfs', 'overlay', 'squashfs', 'udev', 'efivarfs', 'devfs', 'map', 'none', 'run']);
const SKIP_MOUNT_EXACT = new Set([
  '/boot', '/boot/efi', '/System/Volumes/VM', '/System/Volumes/Preboot',
  '/System/Volumes/Update', '/System/Volumes/xarts', '/System/Volumes/iSCPreboot', '/System/Volumes/Hardware'
]);
const SKIP_MOUNT_PREFIXES = ['/boot/', '/snap/'];
const MODEL_MOUNT_PREFIXES = ['/mnt/', '/media/', '/Volumes/', '/data'];
const BYTES_PER_GIB = 1024 * 1024 * 1024;
const KIB_PER_GIB = 1024 * 1024;

let cachedFactSheet = { at: 0, value: null };

const round2 = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);
const round1 = (n) => (Number.isFinite(n) ? Number(n.toFixed(1)) : 0);
const shouldSkipMount = (m = '') => !m || SKIP_MOUNT_EXACT.has(m) || SKIP_MOUNT_PREFIXES.some((p) => m.startsWith(p));
const shouldSkipFs = (fs = '') => !String(fs).trim() || SKIP_FS_TYPES.has(String(fs).trim().toLowerCase());
const normMount = (p = '') => { const s = String(p || '').trim(); return !s ? '' : (s === '/' ? '/' : s.replace(/\/+$/, '')); };
const normWinDrive = (raw = '') => String(raw || '').trim().replace(/[\\/]+$/, '').toUpperCase();

function isModelMount(mount = '', modelPaths = []) {
  if (!mount || mount === '/') return false;
  if (MODEL_MOUNT_PREFIXES.some((p) => mount === p.replace(/\/$/, '') || mount.startsWith(p))) return true;
  return (Array.isArray(modelPaths) ? modelPaths : []).some((raw) => {
    const clean = normMount(raw);
    return Boolean(clean && clean !== '/' && (clean === mount || clean.startsWith(`${mount}/`) || mount.startsWith(`${clean}/`)));
  });
}

export function normalizeHostState(raw) {
  if (typeof raw !== 'string') return 'IDLE';
  const u = raw.trim().toUpperCase();
  return VALID_HOST_STATES.has(u) ? u : (HOST_STATE_ALIASES[u] || 'IDLE');
}

export function parseNvidiaSmiGpus(stdout = '') {
  const gpus = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /\[N\/A\]/i.test(line)) continue;
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 4) continue;
    const [idx, name] = parts;
    const totalMb = Number(parts[2]);
    const freeMb = Number(parts[3]);
    if (!/^\d+$/.test(idx) || !name || !Number.isFinite(totalMb) || !Number.isFinite(freeMb) || totalMb < 0 || freeMb < 0) continue;
    gpus.push({
      slot_id: `gpu${idx}`, kind: 'cuda', name, cuda_visible: String(idx),
      vram_total_gb: round2(totalMb / 1024), vram_free_gb: round2(freeMb / 1024),
      engines: [], loaded_models: []
    });
  }
  return gpus;
}

export function parseDfOutput(stdout = '', { platform = 'linux', modelPaths = [] } = {}) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const parsed = [];
  for (let i = 1; i < lines.length; i += 1) {
    const m = lines[i].match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)%\s+(.+)$/);
    if (!m) continue;
    const filesystem = m[1];
    const totalKb = Number(m[2]);
    const usedKb = Number(m[3]);
    const availKb = Number(m[4]);
    const capPct = Number(m[5]);
    const mount = normMount(m[6]);
    if (shouldSkipFs(filesystem) || shouldSkipMount(mount) || !Number.isFinite(totalKb) || totalKb <= 0) continue;
    const denom = usedKb + availKb;
    parsed.push({
      filesystem, mount,
      total_gb: round2(totalKb / KIB_PER_GIB),
      free_gb: round2(availKb / KIB_PER_GIB),
      used_percent: denom > 0 ? round1((usedKb / denom) * 100) : round1(capPct)
    });
  }
  const makeEntry = (e, id, mount, role) => ({
    id, mount, filesystem: e.filesystem, role, allow_models: role === 'model',
    total_gb: e.total_gb, free_gb: e.free_gb, used_percent: e.used_percent
  });
  let osEntry = null;
  if (platform === 'darwin') {
    const chosen = parsed.find((e) => e.mount === '/System/Volumes/Data') || parsed.find((e) => e.mount === '/');
    if (chosen) osEntry = makeEntry(chosen, 'os', '/', 'os');
  }
  const models = [];
  let modelIdx = 0;
  for (const e of parsed) {
    if (platform === 'darwin' && (e.mount === '/' || e.mount === '/System/Volumes/Data')) continue;
    if (e.mount === '/') {
      if (!osEntry) osEntry = makeEntry(e, 'os', '/', 'os');
    } else if (isModelMount(e.mount, modelPaths)) {
      models.push(makeEntry(e, `model${modelIdx++}`, e.mount, 'model'));
    }
  }
  return osEntry ? [osEntry, ...models] : models;
}

export function parseWindowsDiskOutput(stdout = '', { systemDrive = 'C:', modelPaths: _modelPaths = [] } = {}) {
  const raw = String(stdout || '').trim();
  if (!raw) return [];
  let disks = [];
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      disks = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : []);
    } catch { disks = []; }
  } else {
    for (const line of raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      if (/^deviceid\s*,/i.test(line)) continue;
      const parts = line.split(',').map((s) => s.trim());
      if (parts.length >= 3) disks.push({ DeviceID: parts[0], FreeSpace: Number(parts[1]), Size: Number(parts[2]) });
    }
  }
  const sysDrive = normWinDrive(systemDrive || 'C:');
  const entries = [];
  let modelIdx = 0;
  for (const d of disks) {
    const mount = normWinDrive(d?.DeviceID);
    const freeBytes = Number(d?.FreeSpace);
    const sizeBytes = Number(d?.Size);
    if (!mount || !Number.isFinite(sizeBytes) || sizeBytes <= 0 || !Number.isFinite(freeBytes) || freeBytes < 0) continue;
    const isOs = mount === sysDrive;
    entries.push({
      id: isOs ? 'os' : `model${modelIdx++}`, mount, filesystem: 'ntfs',
      role: isOs ? 'os' : 'model', allow_models: !isOs,
      total_gb: round2(sizeBytes / BYTES_PER_GIB), free_gb: round2(freeBytes / BYTES_PER_GIB),
      used_percent: round1(((sizeBytes - freeBytes) / sizeBytes) * 100)
    });
  }
  return entries;
}

export function parseMacSysctl(sysctlStdout = '', vmStatStdout = '') {
  const sysText = String(sysctlStdout || '');
  const memMatch = sysText.match(/hw\.memsize\s*[:=]\s*(\d+)/i);
  const totalBytes = memMatch ? Number(memMatch[1]) : 0;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const chip = (sysText.match(/machdep\.cpu\.brand_string\s*[:=]\s*(.+)/i)?.[1] || '').trim();
  const armFlag = sysText.match(/hw\.optional\.arm64\s*[:=]\s*(\d+)/i)?.[1];
  const isAppleSilicon = Boolean(armFlag === '1' || /apple\s+m\d/i.test(chip));
  const totalGb = round2(totalBytes / BYTES_PER_GIB);
  let freeGb = 0;
  const vmText = String(vmStatStdout || '');
  if (vmText.trim()) {
    const pageSize = Number(vmText.match(/page size of\s+(\d+)\s+bytes/i)?.[1]) || 16384;
    const pages = (label) => Number(vmText.match(new RegExp(`^${label}\\s*:\\s*(\\d+)`, 'im'))?.[1]) || 0;
    const freePages = pages('Pages free') + pages('Pages inactive') + pages('Pages speculative');
    if (freePages > 0 && pageSize > 0) freeGb = round2((freePages * pageSize) / BYTES_PER_GIB);
  }
  if (freeGb <= 0) freeGb = round2(totalGb * 0.75);
  return {
    chip: chip || (isAppleSilicon ? 'Apple Silicon' : 'macOS RAM'),
    unified_memory_total_gb: totalGb, unified_memory_free_gb: Math.min(totalGb, freeGb),
    is_apple_silicon: isAppleSilicon
  };
}

function collectEnginesAndModels({ engines = [], detectedEngines = [], loadedModels = [] } = {}) {
  const engineSet = new Set();
  for (const e of Array.isArray(engines) ? engines : []) {
    if (typeof e === 'string' && e.trim()) engineSet.add(e.trim().toLowerCase());
  }
  const normalizedModels = [];
  const pushModel = (m) => {
    if (typeof m === 'string' && m.trim()) normalizedModels.push({ name: m.trim(), gpuKey: null });
    else if (m && typeof m === 'object') {
      const name = String(m.name || m.model || m.id || '').trim();
      if (!name) return;
      const rawKey = m.cuda_visible ?? m.gpu_index ?? null;
      normalizedModels.push({ name, gpuKey: rawKey == null ? null : String(rawKey).trim() });
    }
  };
  for (const m of Array.isArray(loadedModels) ? loadedModels : []) pushModel(m);
  for (const eng of Array.isArray(detectedEngines) ? detectedEngines : []) {
    if (!eng || typeof eng !== 'object' || !eng.running) continue;
    const type = String(eng.type || '').trim().toLowerCase();
    if (type) engineSet.add(type);
    for (const m of Array.isArray(eng.active_models) ? eng.active_models : []) pushModel(m);
  }
  return { engineList: [...engineSet], normalizedModels };
}

export function buildComputeSlots({
  platform = process.platform, gpus = [], macSysctl = null,
  engines = [], detectedEngines = [], loadedModels = [], slotEnginesMap = null
} = {}) {
  const { engineList, normalizedModels } = collectEnginesAndModels({ engines, detectedEngines, loadedModels });
  if (Array.isArray(gpus) && gpus.length > 0) {
    const slots = gpus.map((gpu, i) => {
      const slotId = gpu.slot_id || `gpu${i}`;
      const perSlot = slotEnginesMap && typeof slotEnginesMap === 'object' ? slotEnginesMap[slotId] : null;
      const mergedEngines = [...new Set([...engineList, ...(Array.isArray(perSlot?.engines) ? perSlot.engines : [])])];
      const slotModels = Array.isArray(perSlot?.loaded_models) ? [...new Set(perSlot.loaded_models.filter(Boolean))] : [];
      return {
        slot_id: slotId, kind: gpu.kind || 'cuda', name: gpu.name || 'GPU',
        cuda_visible: gpu.cuda_visible != null ? String(gpu.cuda_visible) : String(i),
        vram_total_gb: round2(Number(gpu.vram_total_gb) || 0), vram_free_gb: round2(Number(gpu.vram_free_gb) || 0),
        engines: mergedEngines, loaded_models: slotModels
      };
    });
    for (const item of normalizedModels) {
      const target = (item.gpuKey !== null && item.gpuKey !== '')
        ? (slots.find((s, idx) => s.cuda_visible === item.gpuKey || s.slot_id === `gpu${item.gpuKey}` || String(idx) === item.gpuKey) || slots[0])
        : slots[0];
      if (!target.loaded_models.includes(item.name)) target.loaded_models.push(item.name);
    }
    return slots;
  }
  const allModelNames = [...new Set(normalizedModels.map((m) => m.name))];
  if (platform === 'darwin' && macSysctl) {
    return [{
      slot_id: 'unified0', kind: 'unified_ram', name: macSysctl.chip || 'Apple Silicon Unified RAM',
      cuda_visible: null, vram_total_gb: round2(Number(macSysctl.unified_memory_total_gb) || 0),
      vram_free_gb: round2(Number(macSysctl.unified_memory_free_gb) || 0),
      engines: [...engineList], loaded_models: allModelNames
    }];
  }
  return [{
    slot_id: 'cpu0', kind: 'cpu', name: 'CPU', cuda_visible: null,
    vram_total_gb: 0, vram_free_gb: 0, engines: [...engineList], loaded_models: allModelNames
  }];
}

export function clearFactSheetCache() { cachedFactSheet = { at: 0, value: null }; }

async function runCmd(execFileFn, file, args) {
  try {
    const out = await execFileFn(file, args, { timeout: 1500, windowsHide: true });
    return typeof out === 'string' ? out : (typeof out?.stdout === 'string' ? out.stdout : '');
  } catch { return ''; }
}

function deriveProfileEnginesAndModels(baseProfile = null) {
  const engines = [];
  const loadedModels = [];
  if (!baseProfile || typeof baseProfile !== 'object') return { engines, loadedModels };
  for (const name of ['ollama', 'strata', 'basalt', 'unsloth']) {
    const eng = baseProfile[name];
    if (eng?.available) {
      engines.push(name);
      for (const m of Array.isArray(eng.loadedModels) ? eng.loadedModels : []) loadedModels.push(m);
    }
  }
  return { engines, loadedModels };
}

async function probeJsonOk(fetchFn, url, timeoutMs = 400) {
  try {
    const signal = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    const resp = await fetchFn(url, { signal });
    if (!resp?.ok) return null;
    return await resp.json().catch(() => ({}));
  } catch { return null; }
}

async function probeLocalModeBSlotEngines(gpus, { fetchFn = globalThis.fetch, timeoutMs = 400 } = {}) {
  if (typeof fetchFn !== 'function' || !Array.isArray(gpus) || gpus.length === 0) return null;
  const map = {};
  const slotDefs = {
    gpu0: { ollamaPort: 11434, extras: [['comfyui', 'http://127.0.0.1:8188/system_stats']] },
    gpu1: { ollamaPort: 11435, extras: [['faster-whisper', 'http://127.0.0.1:8001/health'], ['tts', 'http://127.0.0.1:8002/health']] }
  };
  await Promise.all(gpus.map(async (gpu) => {
    const def = slotDefs[gpu?.slot_id];
    if (!def) return;
    const engines = [];
    const loaded_models = [];
    const [psData, tagsData, ...extraResults] = await Promise.all([
      probeJsonOk(fetchFn, `http://127.0.0.1:${def.ollamaPort}/api/ps`, timeoutMs),
      probeJsonOk(fetchFn, `http://127.0.0.1:${def.ollamaPort}/api/tags`, timeoutMs),
      ...def.extras.map(([, url]) => probeJsonOk(fetchFn, url, timeoutMs))
    ]);
    if (psData || tagsData) {
      engines.push('ollama');
      for (const m of Array.isArray(psData?.models) ? psData.models : []) {
        const name = String(m?.name || m?.model || '').trim();
        if (name && !loaded_models.includes(name)) loaded_models.push(name);
      }
    }
    def.extras.forEach(([engName], idx) => {
      if (extraResults[idx]) engines.push(engName);
    });
    if (engines.length > 0 || loaded_models.length > 0) map[gpu.slot_id] = { engines, loaded_models };
  }));
  return Object.keys(map).length > 0 ? map : null;
}

function collectBindServices(detectedEngines = [], extraServices = [], listenStdout = '', platform = 'linux') {
  const list = [...parseListeningServices(listenStdout, { platform })];
  for (const s of Array.isArray(extraServices) ? extraServices : []) {
    if (s && typeof s === 'object') list.push(s);
  }
  for (const eng of Array.isArray(detectedEngines) ? detectedEngines : []) {
    if (!eng?.running || !eng?.base_url) continue;
    try {
      const u = new URL(eng.base_url);
      list.push({ host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), serviceName: eng.type || 'engine' });
    } catch { /* ignore invalid URL */ }
  }
  return list;
}

export async function probeNodeFactSheet({
  platform = process.platform, arch = process.arch, execFileFn = null,
  hostSensor = null, hostState = '', config = {}, baseProfile = null,
  detectedEngines = [], services = [], nowFn = Date.now, force = false, cacheTtlMs = 5000
} = {}) {
  const useCache = execFileFn === null && !force;
  const nowMs = nowFn();
  if (useCache && cachedFactSheet.value && nowMs - cachedFactSheet.at < cacheTtlMs) return cachedFactSheet.value;

  const runner = execFileFn || execFileAsync;
  const modelPaths = [...new Set([
    config?.storage?.modelsDir, config?.storage?.ollamaModelsDir,
    config?.storage?.hfHomeDir, config?.ollamaModelsDir
  ].filter((c) => typeof c === 'string' && c.trim()).map((c) => path.resolve(c.trim())))];
  const rawState = hostState || hostSensor?.getHeartbeatPayload?.()?.host_state || hostSensor?.getStatus?.()?.state || 'IDLE';
  let gpus = [];
  let macSysctl = null;
  let storage = [];
  let slotEnginesMap = null;
  let listenOut = '';

  if (platform === 'darwin') {
    const [sysctlOut, vmStatOut, dfOut, lsofOut] = await Promise.all([
      runCmd(runner, 'sysctl', ['hw.memsize', 'machdep.cpu.brand_string', 'hw.optional.arm64']),
      runCmd(runner, 'vm_stat', []),
      runCmd(runner, 'df', ['-kP']),
      runCmd(runner, 'lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])
    ]);
    macSysctl = parseMacSysctl(sysctlOut, vmStatOut);
    storage = parseDfOutput(dfOut, { platform: 'darwin', modelPaths });
    listenOut = lsofOut;
  } else if (platform === 'win32') {
    const [nvidiaOut, diskOut, netstatOut] = await Promise.all([
      runCmd(runner, 'nvidia-smi', ['--query-gpu=index,name,memory.total,memory.free', '--format=csv,noheader,nounits']),
      runCmd(runner, 'powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,FreeSpace,Size | ConvertTo-Json -Compress']),
      runCmd(runner, 'netstat', ['-ano', '-p', 'TCP'])
    ]);
    gpus = parseNvidiaSmiGpus(nvidiaOut);
    storage = parseWindowsDiskOutput(diskOut, { systemDrive: process.env.SystemDrive || 'C:', modelPaths });
    listenOut = netstatOut;
  } else {
    const [nvidiaOut, dfOut, ssOut] = await Promise.all([
      runCmd(runner, 'nvidia-smi', ['--query-gpu=index,name,memory.total,memory.free', '--format=csv,noheader,nounits']),
      runCmd(runner, 'df', ['-kP']),
      runCmd(runner, 'ss', ['-H', '-ltnp'])
    ]);
    gpus = parseNvidiaSmiGpus(nvidiaOut);
    storage = parseDfOutput(dfOut, { platform: 'linux', modelPaths });
    listenOut = ssOut;
    if (execFileFn === null && gpus.length > 0) {
      slotEnginesMap = await probeLocalModeBSlotEngines(gpus);
    }
  }

  const { engines, loadedModels } = deriveProfileEnginesAndModels(baseProfile);
  if (execFileFn === null) {
    const bt = await probeBuiltinEngineStatus({ platform }).catch(() => null);
    if (bt && (bt.installed || bt.running)) {
      if (!engines.includes(BUILTIN_ENGINE_ID)) engines.push(BUILTIN_ENGINE_ID);
      for (const m of bt.active_models || []) if (!loadedModels.includes(m)) loadedModels.push(m);
    }
  }
  if (platform === 'darwin') {
    const mlx = detectMacMlxAdapter({ platform, detectedEngines });
    if (mlx.available && mlx.engine && !engines.includes(mlx.engine)) engines.push(mlx.engine);
  }
  const security_warnings = auditListeningBinds(collectBindServices(detectedEngines, services, listenOut, platform), { audit: true });
  const agy_status = await probeAgyStatus({ platform, execFileFn, nowFn }).catch(() => ({ installed: false, running: false, active_recent: false, account: null, quota: { available: false, label: 'Không có API local' } }));
  const sheet = {
    schema_version: FACT_SHEET_SCHEMA_VERSION, os: platform, arch, host_state: normalizeHostState(rawState), storage,
    compute_slots: buildComputeSlots({ platform, gpus, macSysctl, engines, detectedEngines, loadedModels, slotEnginesMap }),
    security_warnings, agy_status, probed_at: new Date(nowMs).toISOString()
  };
  if (execFileFn === null) cachedFactSheet = { at: nowMs, value: sheet };
  return sheet;
}
