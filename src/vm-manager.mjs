import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { runLinuxAdminCommand, getEffectiveSudoPassword } from './machine-credentials.mjs';
import { OS_DISK_HARD_CAP_PERCENT, checkDiskCapGuard } from './disk-watch.mjs';
import {
  VALID_VM_ENGINE_IDS,
  VM_ENGINES_CATALOG,
  VM_OS_TEMPLATES,
  detectCrossPlatformEngines,
  normalizeHostArch,
  normalizeHostOs,
  resolveOsTemplate
} from './vm-engine-os-catalog.mjs';
import {
  HUB_DIR_NAME,
  ensureHubStructure,
  restoreGoldenImageToDir,
  safeCrossDeviceCopy
} from './vm-image-hub.mjs';
import { vmShutdownTracker } from './engines/index.mjs';

const execFileAsync = promisify(execFile);

export const VM_TEMPLATES = {
  ...Object.fromEntries(
    Object.values(VM_OS_TEMPLATES).map((t) => [t.id, {
      ...t,
      name: t.label,
      dockerImage: t.dockerImage || t.artifact?.source || 'ubuntu:24.04',
      multipassImage: t.multipassImage || '24.04',
      defaultCpus: t.defaults?.cpus || 2,
      defaultRamGb: t.defaults?.ramGb || 4,
      defaultDiskGb: t.defaults?.diskGb || 20
    }])
  ),
  'ubuntu-ai': {
    id: 'ubuntu-ai',
    name: 'Ubuntu 24.04 AI Sandbox',
    label: 'Ubuntu 24.04 AI Sandbox',
    family: 'linux',
    compatibleEngines: ['docker', 'multipass', 'kvm', 'orbstack', 'utm', 'wsl'],
    dockerImage: 'ubuntu:24.04',
    multipassImage: '24.04',
    defaultCpus: 2,
    defaultRamGb: 4,
    defaultDiskGb: 20,
    desc: 'Ubuntu 24.04 đầy đủ để AI chạy Bash, Python, cài gói & test hệ thống'
  },
  'node-dev': {
    id: 'node-dev',
    name: 'Node.js 20 + TunLink Ready',
    label: 'Node.js 20 + TunLink Ready',
    family: 'linux',
    compatibleEngines: ['docker', 'orbstack', 'wsl'],
    dockerImage: 'node:20-bookworm',
    multipassImage: '24.04',
    defaultCpus: 2,
    defaultRamGb: 4,
    defaultDiskGb: 20,
    desc: 'Sẵn Node.js 20 để chạy TunLink Agent, web dev & tự động hóa JS/TS'
  },
  'python-ai': {
    id: 'python-ai',
    name: 'Python 3.12 Data/AI Sandbox',
    label: 'Python 3.12 Data/AI Sandbox',
    family: 'linux',
    compatibleEngines: ['docker', 'orbstack', 'wsl'],
    dockerImage: 'python:3.12-bookworm',
    multipassImage: '24.04',
    defaultCpus: 2,
    defaultRamGb: 4,
    defaultDiskGb: 20,
    desc: 'Sẵn Python 3.12 cho AI viết script, phân tích dữ liệu & kiểm thử'
  },
  'alpine-lite': {
    id: 'alpine-lite',
    name: 'Alpine Linux Siêu nhẹ',
    label: 'Alpine Linux Siêu nhẹ',
    family: 'linux',
    compatibleEngines: ['docker', 'orbstack', 'wsl'],
    dockerImage: 'alpine:3.20',
    multipassImage: '24.04',
    defaultCpus: 1,
    defaultRamGb: 1,
    defaultDiskGb: 10,
    desc: 'Siêu nhẹ (~10MB), bật trong 2 giây cho tác vụ shell/network cô lập'
  }
};

export const VALID_VM_ENGINES = new Set(VALID_VM_ENGINE_IDS);

export function validateVmName(raw) {
  const name = String(raw || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/.test(name)) {
    throw new Error('Tên máy ảo chỉ được gồm chữ, số, dấu gạch ngang (-), gạch dưới (_) hoặc chấm (.), dài 1-48 ký tự.');
  }
  return name;
}

export function validateVmImage(raw) {
  const img = String(raw || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(img)) {
    throw new Error('Tên image máy ảo không hợp lệ.');
  }
  return img;
}

export function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function clampFloat(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n * 10) / 10));
}

function getVmsMetaPath(dataDir = DATA_DIR) {
  const dir = path.resolve(String(dataDir || DATA_DIR));
  return { dir, filePath: path.join(dir, 'vms.json') };
}

function ensureTargetDir(dir) {
  if (path.resolve(dir) === path.resolve(DATA_DIR)) {
    ensureDataDir();
    return;
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function loadVmsMeta(dataDir = DATA_DIR) {
  const { filePath } = getVmsMetaPath(dataDir);
  if (!fs.existsSync(filePath)) return { vms: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed.vms === 'object' && !Array.isArray(parsed.vms)) {
      return parsed;
    }
  } catch {}
  return { vms: {} };
}

export function saveVmsMeta(meta, dataDir = DATA_DIR) {
  const { dir, filePath } = getVmsMetaPath(dataDir);
  ensureTargetDir(dir);
  fs.writeFileSync(filePath, JSON.stringify(meta, null, 2), 'utf8');
}

function makeVmKey(engine, name) {
  return `${String(engine || '').toLowerCase()}:${String(name || '')}`;
}

function shellQuote(arg) {
  return `'${String(arg ?? '').replace(/'/g, `'\\''`)}'`;
}

async function safeExec(bin, args = [], timeout = 4500) {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    });
    return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || ''),
      error: err?.message || String(err),
      code: err?.code
    };
  }
}

function canUseAdminFallback() {
  if (process.platform !== 'linux') return false;
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  return Boolean(getEffectiveSudoPassword('').password);
}

async function execDocker(args = [], timeout = 20000) {
  const direct = await safeExec('docker', args, timeout);
  if (direct.ok) return direct;
  const errText = `${direct.stderr}\n${direct.error}`;
  if (
    process.platform === 'linux' &&
    /permission denied|got permission denied/i.test(errText) &&
    canUseAdminFallback()
  ) {
    const cmd = `docker ${args.map(shellQuote).join(' ')}`;
    return runLinuxAdminCommand(cmd, '', timeout);
  }
  return direct;
}

function getFreeDiskGb() {
  try {
    if (typeof fs.statfsSync === 'function') {
      const target = process.platform === 'win32' ? (process.env.SystemDrive || 'C:\\') : os.homedir();
      const st = fs.statfsSync(target);
      const bytes = Number(st.bavail) * Number(st.bsize);
      if (Number.isFinite(bytes) && bytes > 0) {
        return Math.round((bytes / 1024 / 1024 / 1024) * 10) / 10;
      }
    }
  } catch {}
  return null;
}

function detectHardwareVirt() {
  const platform = process.platform;
  if (platform === 'linux') {
    const kvmAvailable = fs.existsSync('/dev/kvm');
    let vmxCount = 0;
    try {
      const cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
      const matches = cpuinfo.match(/\b(vmx|svm)\b/g);
      vmxCount = matches ? matches.length : 0;
    } catch {}
    const supported = Boolean(kvmAvailable || vmxCount > 0);
    return {
      supported,
      kvmAvailable,
      vmxCount,
      detail: kvmAvailable
        ? `KVM phần cứng sẵn sàng (${vmxCount || os.cpus().length} luồng VT-x/AMD-V)`
        : vmxCount > 0
        ? `CPU hỗ trợ ảo hóa (${vmxCount} luồng) nhưng chưa mở /dev/kvm`
        : 'Không phát hiện KVM (vẫn chạy được Docker Sandbox)'
    };
  }
  if (platform === 'win32') {
    return { supported: true, kvmAvailable: false, vmxCount: os.cpus().length, detail: 'Hỗ trợ WSL2 / Hyper-V / Docker Desktop' };
  }
  if (platform === 'darwin') {
    return { supported: true, kvmAvailable: false, vmxCount: os.cpus().length, detail: 'Hỗ trợ Apple Virtualization / Multipass / Docker' };
  }
  return { supported: false, kvmAvailable: false, vmxCount: 0, detail: 'Nền tảng không hỗ trợ' };
}

const VM_CAP_CACHE_TTL_MS = 15_000;
let _vmCapCache = { at: 0, data: null };

export function invalidateVmCapabilitiesCache() {
  _vmCapCache = { at: 0, data: null };
}

/**
 * Detect host hardware virtualization and installed/runnable VM engines.
 */
export async function detectHostVmCapabilities({ force = false } = {}) {
  const now = Date.now();
  if (!force && _vmCapCache.data && now - _vmCapCache.at < VM_CAP_CACHE_TTL_MS) {
    return _vmCapCache.data;
  }
  const platform = process.platform;
  const arch = os.arch();
  const cpuCores = os.cpus().length || 1;
  const ramTotalGb = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
  const ramFreeGb = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;
  const diskFreeGb = getFreeDiskGb();
  const hardwareVirt = detectHardwareVirt();

  const [snapRes, crossCaps] = await Promise.all([
    platform === 'linux' ? safeExec('snap', ['--version'], 2000) : Promise.resolve({ ok: false }),
    detectCrossPlatformEngines(safeExec, { platform, arch })
  ]);

  const hasSnap = platform === 'linux' ? Boolean(snapRes.ok) : false;
  const engines = (crossCaps.engines || []).map((e) => {
    if (e.id === 'docker') {
      return {
        ...e,
        name: e.label || 'Docker Sandbox (Linux / dockurr KVM)',
        installable: !e.runnable && platform === 'linux'
      };
    }
    return { ...e, name: e.label || e.name };
  });

  // Refresh docker socket info using sudo fallback when needed
  const dockerEng = engines.find((e) => e.id === 'docker');
  if (dockerEng && dockerEng.installed && !dockerEng.runnable) {
    const dockerInfo = await execDocker(['info', '--format', '{{.ServerVersion}}'], 3000);
    if (dockerInfo.ok) {
      dockerEng.runnable = true;
      dockerEng.canCreate = true;
      dockerEng.installable = false;
      dockerEng.version = dockerInfo.stdout.trim();
      dockerEng.detail = `Sẵn sàng (${dockerInfo.stdout.trim()})`;
    }
  }

  const runnableCreators = engines.filter((e) => e.runnable && e.canCreate);
  const canCreateVm = runnableCreators.length > 0;
  const installableEngines = engines.filter((e) => !e.runnable && e.installable);
  const canInstallEngine = installableEngines.length > 0;
  const recommendedEngine =
    runnableCreators.find((e) => e.recommended)?.id ||
    runnableCreators.find((e) => e.id === 'docker')?.id ||
    runnableCreators[0]?.id ||
    installableEngines.find((e) => e.recommended)?.id ||
    installableEngines.find((e) => e.id === 'docker')?.id ||
    installableEngines[0]?.id ||
    '';

  const result = {
    os: normalizeHostOs(platform),
    platform,
    arch: normalizeHostArch(arch),
    cpuCores,
    ramTotalGb,
    ramFreeGb,
    diskFreeGb,
    hardwareVirt: {
      ...hardwareVirt,
      type: crossCaps.hwVirt?.type || hardwareVirt.type || (hardwareVirt.kvmAvailable ? 'kvm' : 'none'),
      devKvm: Boolean(crossCaps.hwVirt?.devKvm ?? hardwareVirt.kvmAvailable)
    },
    hwVirt: crossCaps.hwVirt,
    disks: crossCaps.disks || [],
    hasSnap,
    canCreateVm,
    canInstallEngine,
    recommendedEngine,
    recommended: engines.filter((e) => e.recommended).map((e) => e.id),
    engines
  };
  _vmCapCache = { at: Date.now(), data: result };
  return result;
}

/**
 * Install or enable a VM engine on this host (using sudo -n when adminPrivileged or saved encrypted sudo password).
 */
export async function installLocalVmEngine(engineId, { sudoPassword = '', hubRoot = '', adminPrivileged = false } = {}) {
  invalidateVmCapabilitiesCache();
  const eng = String(engineId || 'docker').toLowerCase().trim();
  const platform = process.platform;
  const runAdmin = async (script, timeoutMs = 240000) => {
    if (adminPrivileged && platform === 'linux' && !sudoPassword) {
      const r = await safeExec('sudo', ['-n', 'bash', '-lc', script], timeoutMs);
      if (r.ok) return r;
    }
    return runLinuxAdminCommand(script, sudoPassword, timeoutMs);
  };

  if (hubRoot) {
    try { ensureHubStructure(hubRoot); } catch {}
  }

  if (platform === 'win32') {
    const winCmd = VM_ENGINES_CATALOG[eng]?.installer?.windows?.command || 'winget install Docker.DockerDesktop';
    return {
      ok: false,
      installCommand: winCmd,
      error: `Trên Windows, hãy chạy lệnh cài đặt: \`${winCmd}\`.`
    };
  }
  if (platform === 'darwin') {
    const macCmd = VM_ENGINES_CATALOG[eng]?.installer?.macos?.command || 'brew install --cask docker';
    return {
      ok: false,
      installCommand: macCmd,
      error: `Trên macOS, hãy chạy lệnh cài đặt: \`${macCmd}\`.`
    };
  }
  if (platform !== 'linux') {
    return { ok: false, error: `Hệ điều hành ${platform} không hỗ trợ cài engine máy ảo.` };
  }

  let rawUser = '';
  try { rawUser = os.userInfo().username || ''; } catch { rawUser = process.env.USER || process.env.LOGNAME || ''; }
  const currentUser = rawUser.replace(/[^a-zA-Z0-9._-]/g, '');

  if (eng === 'docker') {
    const script = [
      'export DEBIAN_FRONTEND=noninteractive',
      'apt-get update -qq',
      'apt-get install -y docker.io',
      'systemctl enable --now docker',
      currentUser ? `usermod -aG docker "${currentUser}" || true` : 'true',
      'chmod 666 /var/run/docker.sock || true'
    ].join(' && ');
    const r = await runAdmin(script, 240000);
    if (!r.ok) return r;
    const capabilities = await detectHostVmCapabilities({ force: true });
    return {
      ok: true,
      engine: 'docker',
      capabilities,
      message: '✅ Đã cài đặt & bật Docker Engine thành công! Anh có thể tạo ngay các máy ảo / AI Sandbox.'
    };
  }

  if (eng === 'multipass') {
    const snapRes = await safeExec('snap', ['--version'], 2500);
    if (!snapRes.ok) {
      return { ok: false, error: 'Ubuntu trên máy này chưa có `snap` để cài Multipass.' };
    }
    const script = [
      'snap install multipass',
      currentUser && fs.existsSync('/dev/kvm') ? `usermod -aG kvm "${currentUser}" || true` : 'true'
    ].join(' && ');
    const r = await runAdmin(script, 300000);
    if (!r.ok) return r;
    const capabilities = await detectHostVmCapabilities({ force: true });
    return {
      ok: true,
      engine: 'multipass',
      capabilities,
      message: '✅ Đã cài đặt Multipass (Ubuntu Full VM) thành công!'
    };
  }

  if (eng === 'kvm') {
    const script = [
      'export DEBIAN_FRONTEND=noninteractive',
      'apt-get update -qq',
      'apt-get install -y qemu-kvm libvirt-daemon-system libvirt-clients virtinst cloud-image-utils',
      'systemctl enable --now libvirtd',
      currentUser ? `usermod -aG libvirt,kvm "${currentUser}" || true` : 'true'
    ].join(' && ');
    const r = await runAdmin(script, 240000);
    if (!r.ok) return r;
    const capabilities = await detectHostVmCapabilities({ force: true });
    return {
      ok: true,
      engine: 'kvm',
      capabilities,
      message: '✅ Đã cài đặt KVM / Libvirt (virsh + qemu-kvm) thành công!'
    };
  }

  if (eng === 'quickemu') {
    const script = [
      'export DEBIAN_FRONTEND=noninteractive',
      'apt-get update -qq',
      'apt-get install -y quickemu || (apt-get install -y software-properties-common && add-apt-repository -y ppa:flexiondotorg/quickemu && apt-get update -qq && apt-get install -y quickemu)'
    ].join(' && ');
    const r = await runAdmin(script, 240000);
    if (!r.ok) return r;
    const capabilities = await detectHostVmCapabilities({ force: true });
    return { ok: true, engine: 'quickemu', capabilities, message: '✅ Đã cài đặt Quickemu thành công!' };
  }

  if (eng === 'virtualbox') {
    const script = 'export DEBIAN_FRONTEND=noninteractive && apt-get update -qq && apt-get install -y virtualbox';
    const r = await runAdmin(script, 240000);
    if (!r.ok) return r;
    const capabilities = await detectHostVmCapabilities({ force: true });
    return { ok: true, engine: 'virtualbox', capabilities, message: '✅ Đã cài đặt Oracle VirtualBox thành công!' };
  }

  if (eng === 'vmware') {
    return {
      ok: false,
      installCommand: 'Tải bundle VMware Workstation và đặt vào kho chung NAS/installers/linux/',
      error: 'VMware Workstation cần bộ cài bản quyền (.bundle). Hãy đặt file cài vào kho chung NAS hoặc cài thủ công.'
    };
  }

  if (eng === 'mobile-runner') {
    const cmd = platform === 'darwin'
      ? 'cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner && mobile-runner setup ios'
      : 'cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner';
    return {
      ok: false,
      installCommand: cmd,
      error: `Cài đặt Mobile Runner sidecar (Rust) bằng lệnh: \`${cmd}\`.`
    };
  }

  return { ok: false, error: `Engine "${eng}" không hỗ trợ cài tự động.` };
}

function normalizeVmState(rawState = '') {
  const s = String(rawState || '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (/^(running|up|online|started)/.test(s) || s === 'running') return 'running';
  if (/^(starting|restarting|created|paused|suspended)/.test(s)) return 'starting';
  if (/^(stopped|exited|dead|shut off|shutoff|poweroff|off)/.test(s)) return 'stopped';
  return 'unknown';
}

function parseDockerCpuNano(nanoCpus) {
  const n = Number(nanoCpus);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round((n / 1e9) * 10) / 10;
}

function parseDockerMemGb(memBytes) {
  const n = Number(memBytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round((n / 1024 / 1024 / 1024) * 10) / 10;
}

/**
 * List all local VMs across runnable engines, merged with TunLink metadata in data/vms.json.
 */
export async function listLocalVms({ dataDir = DATA_DIR } = {}) {
  const meta = loadVmsMeta(dataDir);
  const vms = [];
  const seenKeys = new Set();

  const mergeMeta = (baseVm) => {
    const key = makeVmKey(baseVm.engine, baseVm.name);
    seenKeys.add(key);
    const saved = meta.vms?.[key] || null;
    const managedByTunLink = Boolean(baseVm.managedByTunLink || saved);
    const allowAiUse = saved && typeof saved.allowAiUse === 'boolean'
      ? saved.allowAiUse
      : managedByTunLink;
    const shutdownState = vmShutdownTracker.getState(baseVm.engine, baseVm.name);
    const effectiveState = shutdownState && shutdownState.status === 'stopping'
      ? 'stopping'
      : (baseVm.state || 'unknown');
    return {
      id: key,
      name: baseVm.name,
      engine: baseVm.engine,
      state: effectiveState,
      ...(shutdownState && shutdownState.status === 'stopping' ? { shutdown: shutdownState } : {}),
      rawState: baseVm.rawState || '',
      ip: baseVm.ip || '',
      image: baseVm.image || saved?.image || '',
      template: baseVm.template || saved?.template || '',
      cpus: baseVm.cpus ?? saved?.cpus ?? null,
      ramGb: baseVm.ramGb ?? saved?.ramGb ?? null,
      diskGb: baseVm.diskGb ?? saved?.diskGb ?? null,
      allowAiUse,
      canExec: baseVm.canExec !== false,
      canConnectTunLink: Boolean(baseVm.canConnectTunLink),
      tunlinkConnected: Boolean(saved?.tunlinkConnected),
      tunlinkNodeId: saved?.tunlinkNodeId || '',
      tunlinkNodeName: saved?.tunlinkNodeName || '',
      purpose: saved?.purpose || '',
      storagePath: saved?.storagePath || '',
      goldenImageId: saved?.goldenImageId || '',
      execTransport: saved?.execTransport || (baseVm.engine === 'docker' ? 'docker-exec' : baseVm.engine === 'multipass' ? 'multipass-exec' : baseVm.engine === 'wsl' ? 'wsl-exec' : 'ssh'),
      remote: saved?.remote || null,
      managedByTunLink,
      createdAt: baseVm.createdAt || saved?.createdAt || null
    };
  };

  // 1. Docker VMs / Sandboxes
  const dkPs = await execDocker(['ps', '-a', '--format', '{{json .}}'], 8000);
  if (dkPs.ok && dkPs.stdout.trim()) {
    const lines = dkPs.stdout.trim().split(/\r?\n/).filter(Boolean);
    const candidates = [];
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        const name = String(row.Names || '').replace(/^\//, '').trim();
        if (!name) continue;
        const labelsStr = String(row.Labels || '');
        const isTunLink = labelsStr.includes('tunlink.vm=1') || Boolean(meta.vms?.[makeVmKey('docker', name)]);
        if (!isTunLink) continue;
        const tplMatch = labelsStr.match(/tunlink\.template=([^,]+)/);
        candidates.push({
          name,
          engine: 'docker',
          state: normalizeVmState(row.State || row.Status || ''),
          rawState: row.Status || row.State || '',
          image: row.Image || '',
          template: tplMatch ? tplMatch[1].trim() : '',
          managedByTunLink: true,
          canExec: true,
          canConnectTunLink: true,
          createdAt: row.CreatedAt || null
        });
      } catch {}
    }
    if (candidates.length > 0) {
      const insp = await execDocker(['inspect', ...candidates.map((c) => c.name)], 8000);
      const inspByName = new Map();
      if (insp.ok && insp.stdout.trim()) {
        try {
          const arr = JSON.parse(insp.stdout);
          for (const item of arr || []) {
            const cname = String(item?.Name || '').replace(/^\//, '').trim();
            if (cname) inspByName.set(cname, item);
          }
        } catch {}
      }
      for (const c of candidates) {
        const info = inspByName.get(c.name);
        if (info) {
          const nets = info.NetworkSettings?.Networks || {};
          const firstIp = info.NetworkSettings?.IPAddress || Object.values(nets).map((n) => n?.IPAddress).find(Boolean) || '';
          c.ip = firstIp;
          c.cpus = parseDockerCpuNano(info.HostConfig?.NanoCpus);
          c.ramGb = parseDockerMemGb(info.HostConfig?.Memory);
          c.state = info.State?.Running ? 'running' : normalizeVmState(info.State?.Status || c.rawState);
        }
        vms.push(mergeMeta(c));
      }
    }
  }

  // 2. Multipass VMs
  const mpRes = await safeExec('multipass', ['list', '--format', 'json'], 6000);
  if (mpRes.ok && mpRes.stdout.trim()) {
    try {
      const parsed = JSON.parse(mpRes.stdout);
      for (const item of parsed?.list || []) {
        const name = String(item?.name || '').trim();
        if (!name) continue;
        const ips = Array.isArray(item.ipv4) ? item.ipv4 : [];
        vms.push(mergeMeta({
          name,
          engine: 'multipass',
          state: normalizeVmState(item.state),
          rawState: item.state || '',
          ip: ips[0] || '',
          image: item.release ? `Ubuntu ${item.release}` : 'Ubuntu',
          canExec: true,
          canConnectTunLink: true
        }));
      }
    } catch {}
  }

  // 3. KVM / Libvirt VMs (Linux)
  if (process.platform === 'linux') {
    const virshRes = await safeExec('virsh', ['list', '--all'], 5000);
    if (virshRes.ok && virshRes.stdout.trim()) {
      const rows = virshRes.stdout.split(/\r?\n/).slice(2);
      for (const line of rows) {
        const m = line.trim().match(/^(\S+)\s+(\S+)\s+(.+)$/);
        if (!m) continue;
        const name = m[2];
        const rawState = m[3].trim();
        vms.push(mergeMeta({
          name,
          engine: 'kvm',
          state: normalizeVmState(rawState),
          rawState,
          image: 'KVM/Libvirt',
          canExec: false,
          canConnectTunLink: false
        }));
      }
    }
  }

  // 4. VirtualBox VMs
  const vbAll = await safeExec('VBoxManage', ['list', 'vms'], 5000);
  if (vbAll.ok && vbAll.stdout.trim()) {
    const vbRun = await safeExec('VBoxManage', ['list', 'runningvms'], 5000);
    const runningSet = new Set();
    if (vbRun.ok) {
      for (const line of vbRun.stdout.split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)"/);
        if (m) runningSet.add(m[1]);
      }
    }
    for (const line of vbAll.stdout.split(/\r?\n/)) {
      const m = line.match(/^"([^"]+)"/);
      if (!m) continue;
      const name = m[1];
      const isRun = runningSet.has(name);
      vms.push(mergeMeta({
        name,
        engine: 'virtualbox',
        state: isRun ? 'running' : 'stopped',
        rawState: isRun ? 'running' : 'poweroff',
        image: 'VirtualBox',
        canExec: false,
        canConnectTunLink: false
      }));
    }
  }

  // 5. Windows WSL2 & Hyper-V VMs
  if (process.platform === 'win32') {
    const wslList = await safeExec('wsl', ['-l', '-v'], 5000);
    if (wslList.ok && wslList.stdout) {
      const cleanOut = wslList.stdout.replace(/\0/g, '');
      const lines = cleanOut.split(/\r?\n/).slice(1);
      for (const line of lines) {
        const trimmed = line.replace(/^\*/, '').trim();
        const m = trimmed.match(/^(\S+)\s+(Running|Stopped)\s+(\d+)/i);
        if (!m) continue;
        const name = m[1];
        const rawState = m[2];
        vms.push(mergeMeta({
          name,
          engine: 'wsl',
          state: normalizeVmState(rawState),
          rawState,
          image: `WSL v${m[3]}`,
          canExec: true,
          canConnectTunLink: true
        }));
      }
    }

    const hvList = await safeExec('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Get-VM | Select-Object Name,State,ProcessorCount,MemoryAssigned | ConvertTo-Json -Compress'
    ], 6000);
    if (hvList.ok && hvList.stdout.trim()) {
      try {
        const parsed = JSON.parse(hvList.stdout);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const row of list) {
          if (!row?.Name) continue;
          const rawState = String(row.State || '');
          vms.push(mergeMeta({
            name: String(row.Name),
            engine: 'hyperv',
            state: normalizeVmState(rawState),
            rawState,
            cpus: Number(row.ProcessorCount) || null,
            ramGb: parseDockerMemGb(row.MemoryAssigned),
            image: 'Hyper-V',
            canExec: false,
            canConnectTunLink: false
          }));
        }
      } catch {}
    }
  }

  return vms;
}

/**
 * Combined local host VM capability report + VM list.
 */
export async function getLocalVmStatus({ nodeId = '', nodeName = '', dataDir = DATA_DIR } = {}) {
  const [capabilities, vms] = await Promise.all([
    detectHostVmCapabilities(),
    listLocalVms({ dataDir })
  ]);
  return {
    ok: true,
    nodeId,
    nodeName: nodeName || os.hostname(),
    capabilities,
    vms,
    templates: Object.values(VM_TEMPLATES)
  };
}

async function isTcpPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, '0.0.0.0', () => {
      srv.close(() => resolve(true));
    });
  });
}

function collectUsedVmPorts(meta = { vms: {} }) {
  const used = new Set();
  for (const vm of Object.values(meta?.vms || {})) {
    const r = vm?.remote;
    if (!r || typeof r !== 'object') continue;
    for (const key of ['novncPort', 'sshPort', 'vncPort', 'rdpPort']) {
      const p = Number(r[key]);
      if (Number.isInteger(p) && p > 0) used.add(p);
    }
  }
  return used;
}

export async function allocateVmPorts(meta = { vms: {} }, preferred = { novnc: 8006, ssh: 2222, vnc: 5900, rdp: 3389 }, { checkListening = true } = {}) {
  const used = collectUsedVmPorts(meta);
  const pickFree = async (startPort) => {
    if (!startPort) return null;
    let candidate = Number(startPort);
    for (let i = 0; i < 200; i += 1) {
      if (!used.has(candidate) && (!checkListening || await isTcpPortFree(candidate))) {
        used.add(candidate);
        return candidate;
      }
      candidate += 1;
    }
    throw new Error(`Không tìm được port trống quanh cổng ${startPort}.`);
  };
  return {
    novncPort: preferred.novnc ? await pickFree(preferred.novnc) : null,
    sshPort: preferred.ssh ? await pickFree(preferred.ssh) : null,
    vncPort: preferred.vnc ? await pickFree(preferred.vnc) : null,
    rdpPort: preferred.rdp ? await pickFree(preferred.rdp) : null
  };
}

function isDockurrTemplate(tpl) {
  return Boolean(tpl && (tpl.artifact?.type === 'dockurr' || /^dockurr\//i.test(tpl.dockerImage || tpl.artifact?.source || '')));
}

function parseSizeGb(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : fallback;
  }
  const cleaned = String(raw).trim().replace(/\s*(gb|g)\s*$/i, '').trim();
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function formatSizeG(num, allowDecimal = false) {
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0) return allowDecimal ? '8G' : '64G';
  if (allowDecimal) {
    const rounded = Math.round(n * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded : rounded}G`;
  }
  return `${Math.round(n)}G`;
}

function parseResolution(resolution = '', width = null, height = null, fallback = { width: 1920, height: 1080 }) {
  let w = width !== null && width !== undefined && width !== '' ? Number(width) : 0;
  let h = height !== null && height !== undefined && height !== '' ? Number(height) : 0;
  if ((!(Number.isFinite(w) && w > 0) || !(Number.isFinite(h) && h > 0)) && resolution) {
    const m = String(resolution).trim().match(/^(\d{3,4})\s*[xX×]\s*(\d{3,4})$/);
    if (m) {
      w = Number(m[1]);
      h = Number(m[2]);
    }
  }
  if (!Number.isFinite(w) || w <= 0) w = fallback.width;
  if (!Number.isFinite(h) || h <= 0) h = fallback.height;
  return {
    width: Math.max(800, Math.min(3840, Math.round(w))),
    height: Math.max(600, Math.min(2160, Math.round(h)))
  };
}

export function buildDockurrCreatePlan({
  name,
  template = 'macos-15-sequoia',
  cpus,
  ramGb,
  diskGb,
  resolution = '',
  width = null,
  height = null,
  storagePath = '',
  ports = {},
  kvmAvailable = process.platform === 'linux' ? fs.existsSync('/dev/kvm') : false,
  hostOs = normalizeHostOs(),
  hostArch = normalizeHostArch()
} = {}) {
  const cleanName = validateVmName(name);
  const tpl = resolveOsTemplate(template);
  const isMac = tpl.family === 'macos';
  const isWin = tpl.family === 'windows';
  const image = isMac ? 'dockurr/macos' : (isWin ? 'dockurr/windows' : (tpl.dockerImage || 'dockurr/macos'));
  const versionEnv = String(tpl.artifact?.versionEnv || (isMac ? '15' : '11'));
  const parsedRamGb = parseSizeGb(ramGb, tpl.defaults?.ramGb || 8);
  const parsedDiskGb = parseSizeGb(diskGb, tpl.defaults?.diskGb || 64);

  if ((isMac || isWin) && parsedDiskGb < 32) {
    throw new Error(`Ổ đĩa cho ${isMac ? 'macOS' : 'Windows'} tối thiểu 32 GB (nhận: ${parsedDiskGb} GB). Vui lòng nhập >= 32 GB (khuyên dùng 64 GB).`);
  }

  const finalCpus = clampInt(cpus, 1, 64, tpl.defaults?.cpus || 4);
  const finalRamGb = clampFloat(parsedRamGb, 1, 256, tpl.defaults?.ramGb || 8);
  const finalDiskGb = clampInt(parsedDiskGb, (isMac || isWin) ? 32 : 16, 2000, tpl.defaults?.diskGb || 64);
  const res = parseResolution(resolution, width, height, { width: 1920, height: 1080 });
  const resolvedStorage = storagePath || path.join(DATA_DIR, 'vms-runtime', cleanName, 'storage');

  const novncPort = Number(ports.novncPort) || 8006;
  const sshPort = isMac ? (Number(ports.sshPort) || 2222) : null;
  const vncPort = isMac ? (Number(ports.vncPort) || 5900) : null;
  const rdpPort = isWin ? (Number(ports.rdpPort) || 3389) : null;

  const warnings = [];
  if (tpl.warning) warnings.push(tpl.warning);
  if (hostOs === 'linux' && !kvmAvailable) {
    warnings.push('Máy Linux chưa bật /dev/kvm — dockurr/macos và dockurr/windows cần KVM để chạy mượt.');
  }

  const env = {
    VERSION: versionEnv,
    CPU_CORES: String(finalCpus),
    RAM_SIZE: formatSizeG(finalRamGb, true),
    DISK_SIZE: formatSizeG(finalDiskGb, false),
    WIDTH: String(res.width),
    HEIGHT: String(res.height)
  };

  const dockerArgs = [
    'run', '-d',
    '--name', cleanName,
    '--hostname', cleanName,
    '--label', 'tunlink.vm=1',
    '--label', `tunlink.template=${tpl.id}`,
    '--label', 'tunlink.dockurr=1',
    '--cap-add', 'NET_ADMIN',
    '--stop-timeout', '120',
    '--restart', 'unless-stopped',
    '-e', `VERSION=${env.VERSION}`,
    '-e', `CPU_CORES=${env.CPU_CORES}`,
    '-e', `RAM_SIZE=${env.RAM_SIZE}`,
    '-e', `DISK_SIZE=${env.DISK_SIZE}`,
    '-e', `WIDTH=${env.WIDTH}`,
    '-e', `HEIGHT=${env.HEIGHT}`,
    '-p', `${novncPort}:8006`,
    '-v', `${resolvedStorage}:/storage`
  ];
  if (kvmAvailable) {
    dockerArgs.push('--device=/dev/kvm');
  }
  if (hostOs === 'linux' && fs.existsSync('/dev/net/tun')) {
    dockerArgs.push('--device=/dev/net/tun');
  }
  if (sshPort) dockerArgs.push('-p', `${sshPort}:22`);
  if (vncPort) dockerArgs.push('-p', `${vncPort}:5900`);
  if (rdpPort) dockerArgs.push('-p', `${rdpPort}:3389`);
  dockerArgs.push(image);

  return {
    engine: 'docker',
    template: tpl.id,
    family: tpl.family,
    image,
    hostOs,
    hostArch,
    cpus: finalCpus,
    ramGb: finalRamGb,
    diskGb: finalDiskGb,
    resolution: `${res.width}x${res.height}`,
    storagePath: resolvedStorage,
    env,
    ports: { novncPort, sshPort, vncPort, rdpPort },
    dockerArgs,
    warnings,
    execTransport: isMac || isWin ? 'ssh' : 'docker-exec',
    sshUser: isMac ? 'docker' : (isWin ? 'Docker' : 'root')
  };
}

function getDefaultHostIp() {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces || {})) {
    for (const info of list || []) {
      if (info && info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return '127.0.0.1';
}

/**
 * Create a new VM / AI Sandbox using Docker (including dockurr/macos & dockurr/windows) or Multipass.
 */
export async function createLocalVm({
  name,
  engine = '',
  template = 'ubuntu-24.04-ai',
  image = '',
  cpus,
  ramGb,
  diskGb,
  resolution = '',
  width = null,
  height = null,
  storagePath = '',
  runtimeStorageDir = '',
  goldenImageId = '',
  hubRoot = '',
  dryRun = false,
  allowAiUse = true,
  purpose = '',
  dataDir = DATA_DIR
} = {}) {
  const cleanName = validateVmName(name);
  const resolvedTpl = resolveOsTemplate(template);
  const tpl = VM_TEMPLATES[template] || resolvedTpl;
  const isDockurr = isDockurrTemplate(resolvedTpl);
  const meta = loadVmsMeta(dataDir);

  if (dryRun && isDockurr) {
    const ports = await allocateVmPorts(
      meta,
      {
        novnc: resolvedTpl.remotePresets?.novncPort || 8006,
        ssh: resolvedTpl.remotePresets?.sshPort ? 2222 : null,
        vnc: resolvedTpl.remotePresets?.vncPort || null,
        rdp: resolvedTpl.remotePresets?.rdpPort || null
      },
      { checkListening: false }
    );
    const targetStorage = storagePath || path.join(runtimeStorageDir || path.join(dataDir, 'vms-runtime'), cleanName, 'storage');
    const guard = checkDiskCapGuard({ paths: [targetStorage], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT });
    const plan = buildDockurrCreatePlan({
      name: cleanName,
      template: resolvedTpl.id,
      cpus,
      ramGb,
      diskGb,
      resolution,
      width,
      height,
      storagePath: targetStorage,
      ports
    });
    if (!guard.allowed) plan.warnings.push(guard.reason);
    return {
      ok: true,
      dryRun: true,
      plan,
      message: `Dry-run thành công cho "${cleanName}" (${plan.image}, VERSION=${plan.env.VERSION}).`
    };
  }

  invalidateVmCapabilitiesCache();
  const caps = await detectHostVmCapabilities();

  let chosenEngine = String(engine || '').toLowerCase().trim();
  if (!chosenEngine) {
    const runnable = caps.engines.filter((e) => e.runnable && e.canCreate);
    chosenEngine = runnable.find((e) => e.id === 'docker')?.id || runnable[0]?.id || '';
  }
  if (!chosenEngine || !['docker', 'multipass'].includes(chosenEngine)) {
    throw new Error('Máy này chưa có Docker hoặc Multipass sẵn sàng. Hãy bấm cài đặt engine tạo máy ảo trước.');
  }
  const engInfo = caps.engines.find((e) => e.id === chosenEngine);
  if (!engInfo?.runnable) {
    throw new Error(`Engine "${chosenEngine}" trên máy này chưa sẵn sàng. Hãy cài hoặc bật "${chosenEngine}" trước.`);
  }

  const parsedRamGb = parseSizeGb(ramGb, tpl.defaultRamGb || 4);
  const parsedDiskGb = parseSizeGb(diskGb, tpl.defaultDiskGb || 20);
  if (isDockurr && (resolvedTpl.family === 'macos' || resolvedTpl.family === 'windows') && parsedDiskGb < 32) {
    throw new Error(`Ổ đĩa cho ${resolvedTpl.family === 'macos' ? 'macOS' : 'Windows'} tối thiểu 32 GB (nhận: ${parsedDiskGb} GB). Vui lòng nhập >= 32 GB (khuyên dùng 64 GB).`);
  }
  const finalCpus = clampInt(cpus, 1, Math.max(1, caps.cpuCores), tpl.defaultCpus || 2);
  const finalRamGb = clampFloat(parsedRamGb, 0.5, Math.max(1, caps.ramTotalGb), tpl.defaultRamGb || 4);
  const finalDiskGb = clampInt(parsedDiskGb, isDockurr ? 32 : 5, 2000, tpl.defaultDiskGb || 20);
  const parsedRes = parseResolution(resolution, width, height, { width: 1920, height: 1080 });
  const finalResolution = `${parsedRes.width}x${parsedRes.height}`;
  const finalImage = image
    ? validateVmImage(image)
    : (chosenEngine === 'docker' ? (tpl.dockerImage || resolvedTpl.dockerImage || 'ubuntu:24.04') : (tpl.multipassImage || '24.04'));

  const targetStorage = storagePath || path.join(runtimeStorageDir || path.join(dataDir, 'vms-runtime'), cleanName, 'storage');
  if (isDockurr || goldenImageId || storagePath) {
    const guard = checkDiskCapGuard({ paths: [targetStorage], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT });
    if (!guard.allowed) {
      throw new Error(guard.reason || `Ổ OS vượt trần ${OS_DISK_HARD_CAP_PERCENT}% — không thể tạo VM tại "${targetStorage}".`);
    }
    fs.mkdirSync(targetStorage, { recursive: true });
    if (goldenImageId && hubRoot) {
      await restoreGoldenImageToDir({ hubRoot, goldenId: goldenImageId, destDir: targetStorage });
    }
  }

  let remoteInfo = null;
  let execTransport = chosenEngine === 'docker' ? 'docker-exec' : 'multipass-exec';
  let sshUser = 'root';

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      plan: {
        engine: chosenEngine,
        template: tpl.id,
        image: finalImage,
        cpus: finalCpus,
        ramGb: finalRamGb,
        diskGb: finalDiskGb,
        storagePath: targetStorage,
        goldenImageId
      },
      message: `Dry-run thành công cho "${cleanName}" (${chosenEngine} • ${finalImage}).`
    };
  }

  if (chosenEngine === 'docker' && isDockurr) {
    const ports = await allocateVmPorts(meta, {
      novnc: resolvedTpl.remotePresets?.novncPort || 8006,
      ssh: resolvedTpl.remotePresets?.sshPort ? 2222 : null,
      vnc: resolvedTpl.remotePresets?.vncPort || null,
      rdp: resolvedTpl.remotePresets?.rdpPort || null
    });
    const plan = buildDockurrCreatePlan({
      name: cleanName,
      template: resolvedTpl.id,
      cpus: finalCpus,
      ramGb: finalRamGb,
      diskGb: finalDiskGb,
      resolution: finalResolution,
      storagePath: targetStorage,
      ports,
      kvmAvailable: Boolean(caps.hardwareVirt?.kvmAvailable)
    });
    const r = await execDocker(plan.dockerArgs, 240000);
    if (!r.ok) {
      throw new Error(r.stderr || r.error || `Không tạo được dockurr VM "${cleanName}".`);
    }
    const lanIp = getDefaultHostIp();
    execTransport = plan.execTransport;
    sshUser = plan.sshUser;
    remoteInfo = {
      novncPort: plan.ports.novncPort,
      novncUrl: `http://${lanIp}:${plan.ports.novncPort}`,
      sshPort: plan.ports.sshPort,
      sshUser,
      vncPort: plan.ports.vncPort,
      rdpPort: plan.ports.rdpPort,
      resolution: plan.resolution,
      lanIp,
      tailscaleIp: ''
    };
  } else if (chosenEngine === 'docker') {
    const args = [
      'run', '-d',
      '--name', cleanName,
      '--hostname', cleanName,
      '--label', 'tunlink.vm=1',
      '--label', `tunlink.template=${tpl.id}`,
      '--add-host=host.docker.internal:host-gateway',
      '--cpus', String(finalCpus),
      '--memory', `${finalRamGb}g`,
      '--restart', 'unless-stopped'
    ];
    if (storagePath || goldenImageId) {
      args.push('-v', `${targetStorage}:/workspace`);
    }
    args.push(finalImage, 'sleep', 'infinity');
    const r = await execDocker(args, 240000);
    if (!r.ok) {
      throw new Error(r.stderr || r.error || `Không tạo được Docker VM "${cleanName}".`);
    }
  } else {
    const args = [
      'launch', finalImage,
      '--name', cleanName,
      '--cpus', String(finalCpus),
      '--memory', `${finalRamGb}G`,
      '--disk', `${finalDiskGb}G`
    ];
    const r = await safeExec('multipass', args, 300000);
    if (!r.ok) {
      throw new Error(r.stderr || r.error || `Không tạo được Multipass VM "${cleanName}".`);
    }
  }

  const key = makeVmKey(chosenEngine, cleanName);
  meta.vms[key] = {
    key,
    name: cleanName,
    engine: chosenEngine,
    template: tpl.id,
    image: finalImage,
    cpus: finalCpus,
    ramGb: finalRamGb,
    diskGb: finalDiskGb,
    resolution: isDockurr ? finalResolution : '',
    storagePath: (isDockurr || storagePath || goldenImageId) ? targetStorage : '',
    goldenImageId: String(goldenImageId || ''),
    execTransport,
    remote: remoteInfo,
    allowAiUse: allowAiUse !== false,
    purpose: String(purpose || '').trim().slice(0, 200),
    tunlinkConnected: false,
    tunlinkNodeId: '',
    tunlinkNodeName: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  saveVmsMeta(meta, dataDir);

  const list = await listLocalVms({ dataDir });
  const vm = list.find((v) => v.id === key) || {
    id: key,
    name: cleanName,
    engine: chosenEngine,
    state: 'running',
    image: finalImage,
    template: tpl.id,
    cpus: finalCpus,
    ramGb: finalRamGb,
    diskGb: finalDiskGb,
    storagePath: meta.vms[key].storagePath,
    remote: remoteInfo,
    execTransport,
    allowAiUse: allowAiUse !== false
  };

  return {
    ok: true,
    vm,
    message: `✅ Đã tạo & bật máy ảo "${cleanName}" (${chosenEngine} • ${finalImage})!`
  };
}

/**
 * Clone a local VM (or create from a Golden Image) with fresh non-conflicting remote ports.
 * Uses EXDEV-safe sha256-verified copy for storage-backed VMs.
 */
export async function cloneLocalVm({
  sourceName,
  sourceEngine = 'docker',
  newName,
  targetStorageDir = '',
  goldenImageId = '',
  hubRoot = '',
  dataDir = DATA_DIR
} = {}) {
  const srcClean = validateVmName(sourceName || 'golden');
  const dstClean = validateVmName(newName);
  const eng = String(sourceEngine || 'docker').toLowerCase().trim();
  const meta = loadVmsMeta(dataDir);
  const srcKey = makeVmKey(eng, srcClean);
  const srcMeta = meta.vms?.[srcKey] || null;

  if (goldenImageId && hubRoot) {
    return createLocalVm({
      name: dstClean,
      engine: eng,
      template: srcMeta?.template || 'ubuntu-24.04-ai',
      cpus: srcMeta?.cpus,
      ramGb: srcMeta?.ramGb,
      diskGb: srcMeta?.diskGb,
      runtimeStorageDir: targetStorageDir,
      goldenImageId,
      hubRoot,
      allowAiUse: srcMeta?.allowAiUse !== false,
      dataDir
    });
  }

  if (eng !== 'docker') {
    throw new Error(`Hiện chỉ hỗ trợ clone trực tiếp cho Docker/dockurr VM (không hỗ trợ engine "${eng}").`);
  }

  const baseStorageDir = targetStorageDir || path.join(dataDir, 'vms-runtime');
  const dstStorage = path.join(baseStorageDir, dstClean, 'storage');

  if (srcMeta?.storagePath && fs.existsSync(srcMeta.storagePath)) {
    const guard = checkDiskCapGuard({ paths: [dstStorage], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT });
    if (!guard.allowed) {
      throw new Error(guard.reason || `Chặn clone vì ổ OS vượt trần ${OS_DISK_HARD_CAP_PERCENT}%.`);
    }
    await safeCrossDeviceCopy(srcMeta.storagePath, dstStorage, { removeSource: false });
    const ports = await allocateVmPorts(meta, {
      novnc: srcMeta.remote?.novncPort ? 8006 : null,
      ssh: srcMeta.remote?.sshPort ? 2222 : null,
      vnc: srcMeta.remote?.vncPort ? 5900 : null,
      rdp: srcMeta.remote?.rdpPort ? 3389 : null
    });
    const plan = buildDockurrCreatePlan({
      name: dstClean,
      template: srcMeta.template || 'macos-15-sequoia',
      cpus: srcMeta.cpus,
      ramGb: srcMeta.ramGb,
      diskGb: srcMeta.diskGb,
      storagePath: dstStorage,
      ports
    });
    const r = await execDocker(plan.dockerArgs, 240000);
    if (!r.ok) throw new Error(r.stderr || r.error || `Không clone được VM "${dstClean}".`);
    const lanIp = getDefaultHostIp();
    const dstKey = makeVmKey('docker', dstClean);
    meta.vms[dstKey] = {
      ...srcMeta,
      key: dstKey,
      name: dstClean,
      storagePath: dstStorage,
      remote: {
        novncPort: plan.ports.novncPort,
        novncUrl: `http://${lanIp}:${plan.ports.novncPort}`,
        sshPort: plan.ports.sshPort,
        sshUser: plan.sshUser,
        vncPort: plan.ports.vncPort,
        rdpPort: plan.ports.rdpPort,
        lanIp,
        tailscaleIp: ''
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    saveVmsMeta(meta, dataDir);
    return { ok: true, vm: meta.vms[dstKey], message: `✅ Đã clone "${srcClean}" → "${dstClean}" thành công!` };
  }

  // Standard Docker Linux container clone via docker commit + run
  const cloneTag = `tunlink-clone-${dstClean.toLowerCase()}:latest`;
  const commitRes = await execDocker(['commit', srcClean, cloneTag], 120000);
  if (!commitRes.ok) {
    throw new Error(commitRes.stderr || commitRes.error || `Không commit được container "${srcClean}" để clone.`);
  }
  const finalCpus = clampInt(srcMeta?.cpus, 1, Math.max(1, os.cpus().length), 2);
  const finalRamGb = clampFloat(srcMeta?.ramGb, 0.5, 256, 2);
  const runArgs = [
    'run', '-d',
    '--name', dstClean,
    '--hostname', dstClean,
    '--label', 'tunlink.vm=1',
    '--label', `tunlink.template=${srcMeta?.template || 'ubuntu-24.04-ai'}`,
    '--add-host=host.docker.internal:host-gateway',
    '--cpus', String(finalCpus),
    '--memory', `${finalRamGb}g`,
    '--restart', 'unless-stopped',
    cloneTag,
    'sleep', 'infinity'
  ];
  const runRes = await execDocker(runArgs, 120000);
  if (!runRes.ok) {
    throw new Error(runRes.stderr || runRes.error || `Không tạo được container clone "${dstClean}".`);
  }
  const dstKey = makeVmKey('docker', dstClean);
  meta.vms[dstKey] = {
    key: dstKey,
    name: dstClean,
    engine: 'docker',
    template: srcMeta?.template || 'ubuntu-24.04-ai',
    image: cloneTag,
    cpus: finalCpus,
    ramGb: finalRamGb,
    diskGb: srcMeta?.diskGb || 20,
    storagePath: '',
    goldenImageId: '',
    execTransport: 'docker-exec',
    remote: null,
    allowAiUse: srcMeta?.allowAiUse !== false,
    purpose: `Clone từ ${srcClean}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  saveVmsMeta(meta, dataDir);
  return { ok: true, vm: meta.vms[dstKey], message: `✅ Đã clone "${srcClean}" → "${dstClean}" thành công!` };
}

/**
 * Start, stop, restart, delete (with optional purgeDisk), remote-info, or toggle AI permission on a local VM.
 */
export async function controlLocalVm({ name, engine, action, allowAiUse, purgeDisk = false, tailscaleIp = '', dataDir = DATA_DIR } = {}) {
  const cleanName = validateVmName(name);
  invalidateVmCapabilitiesCache();
  const eng = String(engine || '').toLowerCase().trim();
  const act = String(action || '').toLowerCase().trim();

  if (!VALID_VM_ENGINES.has(eng)) {
    throw new Error(`Engine máy ảo không hợp lệ: ${eng}`);
  }
  if (!['start', 'stop', 'force-stop', 'forcestop', 'restart', 'delete', 'toggle-ai', 'remote-info'].includes(act)) {
    throw new Error(`Thao tác máy ảo không hợp lệ: ${act}`);
  }

  const key = makeVmKey(eng, cleanName);
  const meta = loadVmsMeta(dataDir);

  if (act === 'remote-info') {
    const saved = meta.vms?.[key];
    const lanIp = saved?.remote?.lanIp || getDefaultHostIp();
    const r = saved?.remote || {};
    const ipForUrl = tailscaleIp || r.tailscaleIp || lanIp;
    const novncUrl = r.novncPort ? `http://${ipForUrl}:${r.novncPort}` : '';
    const novncScaleUrl = novncUrl ? `${novncUrl}/?autoconnect=1&resize=scale` : '';

    let containerState = null;
    if (eng === 'docker') {
      const insp = await execDocker(
        ['inspect', '--format', '{{.State.Status}}|{{.State.ExitCode}}|{{.State.Restarting}}|{{.State.Error}}', cleanName],
        5000
      );
      if (!insp.ok) {
        containerState = {
          status: 'missing',
          exitCode: 0,
          restarting: false,
          error: (insp.stderr || insp.error || 'Container không tồn tại').trim().slice(0, 400),
          unhealthy: true,
          recentLogs: ''
        };
      } else {
        const rawLine = String(insp.stdout || '').trim().split(/\r?\n/)[0] || '';
        const [stRaw = 'unknown', exitRaw = '0', restartRaw = 'false', ...errParts] = rawLine.split('|');
        const status = stRaw.trim().toLowerCase() || 'unknown';
        const restarting = restartRaw.trim().toLowerCase() === 'true';
        const exitCode = Number(exitRaw) || 0;
        const error = errParts.join('|').trim().slice(0, 400);
        const unhealthy = status !== 'running' || restarting;
        let recentLogs = '';
        if (unhealthy) {
          const logsRes = await execDocker(['logs', '--tail', '15', cleanName], 6000);
          const combined = [logsRes.stdout, logsRes.stderr].filter(Boolean).join('\n').trim();
          recentLogs = combined.split(/\r?\n/).slice(-15).join('\n').slice(0, 4000);
        }
        containerState = {
          status,
          exitCode,
          restarting,
          error,
          unhealthy,
          recentLogs
        };
      }
    }

    return {
      ok: true,
      name: cleanName,
      engine: eng,
      containerState,
      remote: {
        ...r,
        lanIp,
        tailscaleIp: tailscaleIp || r.tailscaleIp || '',
        novncUrl,
        novncScaleUrl,
        sshCmd: r.sshPort ? `ssh -p ${r.sshPort} ${r.sshUser || 'docker'}@${ipForUrl}` : '',
        vncAddr: r.vncPort ? `${ipForUrl}:${r.vncPort}` : '',
        rdpAddr: r.rdpPort ? `${ipForUrl}:${r.rdpPort}` : ''
      }
    };
  }

  if (act === 'toggle-ai') {
    const prev = meta.vms[key] || { key, name: cleanName, engine: eng, createdAt: new Date().toISOString() };
    const nextAllow = typeof allowAiUse === 'boolean' ? allowAiUse : !(prev.allowAiUse !== false);
    meta.vms[key] = {
      ...prev,
      allowAiUse: nextAllow,
      updatedAt: new Date().toISOString()
    };
    saveVmsMeta(meta, dataDir);
    return {
      ok: true,
      allowAiUse: nextAllow,
      message: nextAllow
        ? `🤖 Đã cho phép AI Local & Swarm sử dụng máy ảo "${cleanName}".`
        : `🔒 Đã tắt quyền AI truy cập máy ảo "${cleanName}".`
    };
  }

  if (act === 'stop') {
    const saved = meta.vms?.[key];
    return vmShutdownTracker.beginGracefulStop({
      engine: eng,
      name: cleanName,
      image: saved?.image || '',
      template: saved?.template || ''
    });
  }
  if (act === 'force-stop' || act === 'forcestop') {
    return await vmShutdownTracker.forceStop({ engine: eng, name: cleanName });
  }
  if (act === 'start') {
    vmShutdownTracker.clear(eng, cleanName);
  }

  let res;
  if (eng === 'docker') {
    const argsMap = {
      start: ['start', cleanName],
      stop: ['stop', cleanName],
      restart: ['restart', cleanName],
      delete: ['rm', '-f', cleanName]
    };
    res = await execDocker(argsMap[act], 45000);
  } else if (eng === 'multipass') {
    const argsMap = {
      start: ['start', cleanName],
      stop: ['stop', cleanName],
      restart: ['restart', cleanName],
      delete: ['delete', '--purge', cleanName]
    };
    res = await safeExec('multipass', argsMap[act], 60000);
  } else if (eng === 'kvm') {
    const argsMap = {
      start: ['start', cleanName],
      stop: ['shutdown', cleanName],
      restart: ['reboot', cleanName],
      delete: ['undefine', cleanName]
    };
    res = await safeExec('virsh', argsMap[act], 30000);
  } else if (eng === 'virtualbox') {
    const argsMap = {
      start: ['startvm', cleanName, '--type', 'headless'],
      stop: ['controlvm', cleanName, 'acpipowerbutton'],
      restart: ['controlvm', cleanName, 'reset'],
      delete: ['unregistervm', cleanName, '--delete']
    };
    res = await safeExec('VBoxManage', argsMap[act], 30000);
  } else if (eng === 'wsl') {
    if (act === 'start') {
      res = await safeExec('wsl', ['-d', cleanName, '--', 'true'], 15000);
    } else if (act === 'stop' || act === 'restart') {
      res = await safeExec('wsl', ['--terminate', cleanName], 15000);
      if (res.ok && act === 'restart') {
        res = await safeExec('wsl', ['-d', cleanName, '--', 'true'], 15000);
      }
    } else {
      return { ok: false, error: 'Không xóa trực tiếp distro WSL từ TunLink để tránh mất dữ liệu.' };
    }
  } else if (eng === 'hyperv') {
    const safePsName = cleanName.replace(/'/g, "''");
    const cmdMap = {
      start: `Start-VM -Name '${safePsName}'`,
      stop: `Stop-VM -Name '${safePsName}'`,
      restart: `Restart-VM -Name '${safePsName}' -Force`,
      delete: `Remove-VM -Name '${safePsName}' -Force`
    };
    res = await safeExec('powershell.exe', ['-NoProfile', '-Command', cmdMap[act]], 45000);
  } else {
    return { ok: false, error: `Engine "${eng}" chưa hỗ trợ thao tác ${act} tự động.` };
  }

  if (!res?.ok) {
    throw new Error(res?.stderr || res?.error || `Thao tác ${act} trên máy ảo "${cleanName}" thất bại.`);
  }

  let purgedPath = '';
  if (act === 'delete') {
    const savedStorage = String(meta.vms[key]?.storagePath || '').trim();
    const savedImg = String(meta.vms[key]?.image || '').trim();
    if (purgeDisk && savedStorage && fs.existsSync(savedStorage)) {
      const normalized = path.resolve(savedStorage);
      if (
        (normalized.includes(`${path.sep}vms-runtime${path.sep}`) || normalized.includes(`${path.sep}TunLink-VMs${path.sep}`) || normalized.includes(`${path.sep}${HUB_DIR_NAME}${path.sep}`)) &&
        normalized.endsWith(`${path.sep}storage`)
      ) {
        fs.rmSync(path.dirname(normalized), { recursive: true, force: true });
        purgedPath = path.dirname(normalized);
      }
    }
    if (purgeDisk && eng === 'docker' && savedImg.startsWith('tunlink-clone-')) {
      await execDocker(['rmi', savedImg], 15000).catch(() => {});
    }
    delete meta.vms[key];
    saveVmsMeta(meta, dataDir);
  }

  const labelMap = {
    start: `▶️ Đã bật máy ảo "${cleanName}"!`,
    stop: `⏹️ Đã tắt máy ảo "${cleanName}"!`,
    restart: `🔄 Đã khởi động lại máy ảo "${cleanName}"!`,
    delete: purgedPath
      ? `🗑️ Đã xóa máy ảo "${cleanName}" và dọn ổ ảo (${purgedPath})!`
      : `🗑️ Đã xóa máy ảo "${cleanName}"!`
  };
  return { ok: true, purgedPath, message: labelMap[act] };
}

/**
 * Execute a shell command inside a running local VM.
 * Smart transport: docker exec for Linux containers, multipass exec, wsl, or SSH for KVM/dockurr/macOS/Windows.
 */
export async function execInLocalVm({
  name,
  engine,
  command,
  timeoutMs = 45000,
  forAi = false,
  envVars = {},
  dataDir = DATA_DIR
} = {}) {
  const cleanName = validateVmName(name);
  invalidateVmCapabilitiesCache();
  const eng = String(engine || '').toLowerCase().trim();
  const cmd = String(command || '').trim();
  if (!cmd) throw new Error('Thiếu lệnh cần chạy trong máy ảo.');

  const meta = loadVmsMeta(dataDir);
  const key = makeVmKey(eng, cleanName);
  const savedMeta = meta.vms?.[key] || null;

  if (forAi) {
    if (savedMeta && savedMeta.allowAiUse === false) {
      throw new Error(`Máy ảo "${cleanName}" đang tắt quyền cho AI sử dụng.`);
    }
    if (!savedMeta) {
      const vms = await listLocalVms({ dataDir });
      const found = vms.find((v) => v.name === cleanName && v.engine === eng);
      if (!found) {
        throw new Error(`Không tìm thấy máy ảo "${cleanName}" (${eng}).`);
      }
      if (found.allowAiUse !== true) {
        throw new Error(`Máy ảo "${cleanName}" đang tắt quyền cho AI sử dụng.`);
      }
    }
  }

  const startedAt = Date.now();
  const transport = savedMeta?.execTransport || (eng === 'docker' ? 'docker-exec' : eng === 'multipass' ? 'multipass-exec' : eng === 'wsl' ? 'wsl-exec' : 'ssh');
  if (act === 'stop') {
    const saved = meta.vms?.[key];
    return vmShutdownTracker.beginGracefulStop({
      engine: eng,
      name: cleanName,
      image: saved?.image || '',
      template: saved?.template || ''
    });
  }
  if (act === 'force-stop' || act === 'forcestop') {
    return await vmShutdownTracker.forceStop({ engine: eng, name: cleanName });
  }
  if (act === 'start') {
    vmShutdownTracker.clear(eng, cleanName);
  }

  let res;

  if (transport === 'docker-exec' && eng === 'docker') {
    const args = ['exec'];
    for (const [k, v] of Object.entries(envVars || {})) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        args.push('-e', `${k}=${String(v ?? '')}`);
      }
    }
    args.push(cleanName, '/bin/sh', '-lc', cmd);
    res = await execDocker(args, timeoutMs);
  } else if (transport === 'multipass-exec' || eng === 'multipass') {
    const envAssigns = Object.entries(envVars || {})
      .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      .map(([k, v]) => `export ${k}=${shellQuote(String(v ?? ''))}`)
      .join('; ');
    const wrapped = envAssigns ? `${envAssigns}; ${cmd}` : cmd;
    res = await safeExec('multipass', ['exec', cleanName, '--', '/bin/bash', '-lc', wrapped], timeoutMs);
  } else if (transport === 'wsl-exec' || eng === 'wsl') {
    res = await safeExec('wsl', ['-d', cleanName, '--', 'sh', '-lc', cmd], timeoutMs);
  } else if (transport === 'ssh' || ['kvm', 'quickemu', 'vmware', 'virtualbox', 'utm', 'hyperv'].includes(eng)) {
    const sshPort = Number(savedMeta?.remote?.sshPort) || 22;
    const sshUser = String(savedMeta?.remote?.sshUser || 'docker').trim();
    const sshHost = String(savedMeta?.remote?.sshHost || '127.0.0.1').trim();
    res = await safeExec(
      'ssh',
      [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=/dev/null',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=8',
        '-p', String(sshPort),
        `${sshUser}@${sshHost}`,
        '--',
        cmd
      ],
      timeoutMs
    );
    if (!res.ok && !res.stderr.trim()) {
      res.stderr = `SSH tới guest "${cleanName}" (${sshUser}@${sshHost}:${sshPort}) chưa sẵn sàng hoặc thiếu SSH key.`;
    }
  } else {
    throw new Error(`Engine "${eng}" chưa hỗ trợ chạy lệnh trực tiếp qua TunLink.`);
  }

  return {
    ok: Boolean(res.ok),
    transport,
    exitCode: res.ok ? 0 : (typeof res.code === 'number' ? res.code : 1),
    stdout: String(res.stdout || '').slice(0, 12000),
    stderr: String(res.stderr || res.error || '').slice(0, 4000),
    durationMs: Date.now() - startedAt
  };
}

/**
 * Bootstrap TunLink Agent inside a VM and pair it directly with this host.
 */
export async function connectLocalVmToTunLink({
  name,
  engine,
  hostConfig,
  pairing,
  hostUrl,
  dataDir = DATA_DIR
} = {}) {
  const cleanName = validateVmName(name);
  invalidateVmCapabilitiesCache();
  const eng = String(engine || '').toLowerCase().trim();
  if (!['docker', 'multipass'].includes(eng)) {
    throw new Error('Hiện chỉ hỗ trợ tự kết nối TunLink vào máy ảo Docker hoặc Multipass.');
  }
  if (!hostConfig?.nodeId || !pairing?.createInvite) {
    throw new Error('Thiếu cấu hình Host hoặc PairingManager để kết nối máy ảo vào TunLink.');
  }

  const vms = await listLocalVms({ dataDir });
  let vm = vms.find((v) => v.name === cleanName && v.engine === eng);
  if (!vm) throw new Error(`Không tìm thấy máy ảo "${cleanName}".`);
  if (vm.state !== 'running') {
    await controlLocalVm({ name: cleanName, engine: eng, action: 'start', dataDir });
  }

  const inv = pairing.createInvite({
    ttlMinutes: 30,
    multiUse: false,
    label: `VM: ${cleanName}`
  });

  const vmNodeId = `node-${crypto.createHash('sha256').update(`${hostConfig.nodeId}:${eng}:${cleanName}`).digest('hex').slice(0, 8)}`;

  const bootstrapScript = `set -e
export DEBIAN_FRONTEND=noninteractive
need_pkgs=""
command -v curl >/dev/null 2>&1 || need_pkgs="$need_pkgs curl"
command -v git >/dev/null 2>&1 || need_pkgs="$need_pkgs git"
command -v ca-certificates >/dev/null 2>&1 || true

if command -v apt-get >/dev/null 2>&1; then
  if [ -n "$need_pkgs" ] || ! command -v node >/dev/null 2>&1; then
    apt-get update -qq
    apt-get install -y -qq curl git ca-certificates >/dev/null
  fi
  if ! command -v node >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
  fi
elif command -v apk >/dev/null 2>&1; then
  apk add --no-cache curl git nodejs npm bash >/dev/null
fi

if [ ! -d /opt/tunlink/.git ]; then
  rm -rf /opt/tunlink
  git clone --depth 1 https://github.com/tungstalker/tunlink.git /opt/tunlink >/dev/null
fi

mkdir -p /opt/tunlink/data
node --input-type=module -e '
import fs from "node:fs";
import crypto from "node:crypto";
import { deriveSharedSecret } from "/opt/tunlink/src/pairing.mjs";

const cfgPath = "/opt/tunlink/data/tunlink.config.json";
let cfg = {};
if (fs.existsSync(cfgPath)) {
  try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch {}
}
cfg.nodeId = cfg.nodeId || process.env.TL_VM_NODE_ID;
cfg.nodeName = process.env.TL_VM_NAME;
cfg.httpPort = Number(cfg.httpPort || 48788);
cfg.discoveryPort = Number(cfg.discoveryPort || 48787);
cfg.trustedPeers = cfg.trustedPeers || {};
cfg.controlAllowedPeers = cfg.controlAllowedPeers || {};

const halfSecretA = crypto.randomBytes(32).toString("hex");
const res = await fetch(process.env.TL_HOST_URL + "/api/pair/invite-redeem", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    token: process.env.TL_INVITE_TOKEN,
    nodeId: cfg.nodeId,
    nodeName: cfg.nodeName,
    platform: "linux",
    deviceType: "desktop",
    arch: process.arch,
    lanIp: "",
    httpPort: cfg.httpPort,
    halfSecretA
  })
});
const data = await res.json();
if (!res.ok || !data.halfSecretB || !data.hubNodeId) {
  throw new Error(data.error || ("Invite redeem HTTP " + res.status));
}
const sharedSecret = deriveSharedSecret(halfSecretA, data.halfSecretB, cfg.nodeId, data.hubNodeId);
cfg.trustedPeers[data.hubNodeId] = {
  nodeId: data.hubNodeId,
  nodeName: data.hubNodeName || data.hubNodeId,
  remoteUrl: process.env.TL_HOST_URL,
  lanUrl: data.hubLanUrl || process.env.TL_HOST_URL,
  platform: "linux",
  sharedSecret,
  pairedAt: new Date().toISOString()
};
cfg.controlAllowedPeers[data.hubNodeId] = {
  nodeId: data.hubNodeId,
  nodeName: data.hubNodeName || data.hubNodeId,
  grantedAt: new Date().toISOString(),
  grantedBy: "vm-bootstrap"
};
cfg.controlAclInitialized = true;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
console.log("TUNLINK_VM_PAIRED:" + cfg.nodeId);
'

if ! pgrep -f "/opt/tunlink/src/launcher.mjs" >/dev/null 2>&1; then
  cd /opt/tunlink
  nohup node /opt/tunlink/src/launcher.mjs >/var/log/tunlink-vm.log 2>&1 &
  sleep 1
fi`;

  const execRes = await execInLocalVm({
    name: cleanName,
    engine: eng,
    command: bootstrapScript,
    timeoutMs: 240000,
    forAi: false,
    envVars: {
      TL_HOST_URL: String(hostUrl || '').replace(/\/+$/, ''),
      TL_INVITE_TOKEN: inv.token,
      TL_VM_NAME: cleanName,
      TL_VM_NODE_ID: vmNodeId
    },
    dataDir
  });

  if (!execRes.ok) {
    throw new Error(execRes.stderr || execRes.stdout || `Không cài/kết nối được TunLink trong máy ảo "${cleanName}".`);
  }

  const meta = loadVmsMeta(dataDir);
  const key = makeVmKey(eng, cleanName);
  meta.vms[key] = {
    ...(meta.vms[key] || { key, name: cleanName, engine: eng, createdAt: new Date().toISOString() }),
    tunlinkConnected: true,
    tunlinkNodeId: vmNodeId,
    tunlinkNodeName: cleanName,
    updatedAt: new Date().toISOString()
  };
  saveVmsMeta(meta, dataDir);

  return {
    ok: true,
    vmNodeId,
    message: `🔗 Đã cài & kết nối máy ảo "${cleanName}" vào mạng TunLink (${vmNodeId})!`
  };
}

/**
 * Build a concise prompt section informing Local AI / Swarm AI about available VM hosts and AI-allowed VMs.
 */
export function buildVmSummaryForAiPrompt(clusterOverview) {
  if (!clusterOverview || !Array.isArray(clusterOverview.hosts)) return '';
  const hosts = clusterOverview.hosts;
  const vms = Array.isArray(clusterOverview.vms) ? clusterOverview.vms : [];
  const capableHosts = hosts.filter((h) => h.capabilities?.canCreateVm || h.capabilities?.canInstallEngine);
  const aiVms = vms.filter((v) => v.allowAiUse !== false);

  if (capableHosts.length === 0 && aiVms.length === 0) return '';

  const hostLines = capableHosts.map((h) => {
    const engines = (h.capabilities?.engines || []).filter((e) => e.runnable).map((e) => e.id).join(', ') || 'chưa cài engine';
    return `- Host nodeId="${h.nodeId}" (${h.nodeName}): canCreateVm=${Boolean(h.capabilities?.canCreateVm)}, engines=[${engines}]`;
  });

  const vmLines = aiVms.map((v) => {
    return `- VM name="${v.name}" engine="${v.engine}" hostNodeId="${v.hostNodeId}" (${v.hostNodeName}) state=${v.state} ip=${v.ip || 'n/a'} template=${v.template || v.image || 'n/a'}`;
  });

  return [
    '🖥️ **MÁY ẢO / SANDBOX AI CỦA TUNLINK:**',
    hostLines.length ? `Máy chủ hỗ trợ tạo máy ảo:\n${hostLines.join('\n')}` : '',
    aiVms.length
      ? `Máy ảo AI được phép sử dụng:\n${vmLines.join('\n')}`
      : 'Hiện chưa có máy ảo nào đang chạy (có thể tạo mới khi cần môi trường cô lập).',
    'Nếu người dùng yêu cầu chạy thử code, test môi trường sạch, tạo/bật/tắt/kiểm tra máy ảo, hãy xuất block sau để hệ thống tự thực thi:',
    '```vm-action',
    '{"op":"list|create|start|stop|restart|exec","hostNodeId":"...","name":"ten-may-ao","engine":"docker|multipass","template":"ubuntu-ai|node-dev|python-ai|alpine-lite","command":"lệnh bash nếu op=exec"}',
    '```'
  ].filter(Boolean).join('\n');
}

/**
 * Extract validated `vm-action` blocks from an AI reply.
 */
export function extractVmActionsFromReply(replyText = '', maxActions = 4) {
  const raw = String(replyText || '');
  if (!raw.includes('vm-action')) return [];

  const actions = [];
  const blockRe = /```vm-action\s*([\s\S]*?)```/gi;
  let match;
  while ((match = blockRe.exec(raw)) !== null && actions.length < maxActions) {
    const body = String(match[1] || '').trim();
    if (!body) continue;

    const pushNormalized = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      const op = String(obj.op || obj.action || '').toLowerCase().replace(/^vm_/, '').trim();
      if (!['list', 'create', 'start', 'stop', 'restart', 'exec'].includes(op)) return;
      actions.push({
        op,
        hostNodeId: String(obj.hostNodeId || obj.targetNodeId || '').trim(),
        name: String(obj.name || obj.vmName || '').trim(),
        engine: String(obj.engine || '').toLowerCase().trim(),
        template: String(obj.template || 'ubuntu-ai').trim(),
        command: String(obj.command || obj.cmd || '').trim(),
        cpus: obj.cpus,
        ramGb: obj.ramGb,
        diskGb: obj.diskGb
      });
    };

    try {
      const parsed = JSON.parse(body);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (actions.length >= maxActions) break;
          pushNormalized(item);
        }
      } else {
        pushNormalized(parsed);
      }
      continue;
    } catch {}

    for (const line of body.split(/\r?\n/)) {
      if (actions.length >= maxActions) break;
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        pushNormalized(JSON.parse(trimmed));
      } catch {}
    }
  }
  return actions.slice(0, maxActions);
}

let cleanupTestsInFlight = false;

function parseDockerCreatedAtMs(raw) {
  const s = String(raw || '').replace(/\r/g, '').trim();
  if (!s) return NaN;
  const direct = Date.parse(s);
  if (Number.isFinite(direct)) return direct;
  // Docker often emits "YYYY-MM-DD HH:MM:SS +0700 +07" or "YYYY-MM-DD HH:MM:SS +0000 UTC"
  const m = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+([+-]\d{2})(\d{2})/);
  if (m) {
    return Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  }
  return NaN;
}

/**
 * Safely scan and optionally delete TunLink-owned Docker test containers matching *-tunlink-test.
 * Defaults strictly to dryRun=true and skips running containers unless force=true.
 */
export async function cleanupTestContainers({
  dryRun = true,
  maxAgeHours = 24,
  limit = 50,
  force = false,
  dataDir = DATA_DIR,
  dockerRunner = execDocker,
  nowMs = Date.now()
} = {}) {
  if (cleanupTestsInFlight) {
    return { ok: false, busy: true, error: 'Đang có phiên dọn container test khác chạy.' };
  }

  const isDryRun = dryRun !== false;
  const maxAgeHoursNum = Number(maxAgeHours);
  if (!Number.isFinite(maxAgeHoursNum) || maxAgeHoursNum < 0) {
    return { ok: false, validationError: true, error: 'maxAgeHours phải là số >= 0.' };
  }
  const limitNum = Number(limit);
  if (!Number.isFinite(limitNum) || limitNum < 1) {
    return { ok: false, validationError: true, error: 'limit phải là số >= 1.' };
  }
  const safeLimit = Math.min(Math.max(1, Math.floor(limitNum)), 50);

  cleanupTestsInFlight = true;
  try {
    const psRes = await dockerRunner(['ps', '-a', '--format', '{{json .}}'], 8000);
    if (!psRes?.ok) {
      return { ok: false, dryRun: isDryRun, error: psRes?.stderr || psRes?.error || 'Docker daemon không khả dụng.' };
    }

    const meta = loadVmsMeta(dataDir);
    const lines = String(psRes.stdout || '').split(/\r?\n/).filter((l) => l.trim());
    let scanned = 0;
    const candidates = [];
    const skipped = [];

    for (const line of lines) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      const name = String(row?.Names || '').replace(/^\//, '').replace(/\r/g, '').trim();
      const id = String(row?.ID || '').replace(/\r/g, '').trim();
      if (!name || !/-tunlink-test$/i.test(name)) continue;

      scanned += 1;
      const labelsStr = String(row?.Labels || '');
      const owned = labelsStr.includes('tunlink.vm=1') || Boolean(meta.vms?.[makeVmKey('docker', name)]);
      if (!owned) {
        skipped.push({ id, name, reason: 'not_owned' });
        continue;
      }
      if (!/^[0-9a-f]{12,64}$/i.test(id)) {
        skipped.push({ id, name, reason: 'invalid_id' });
        continue;
      }
      const state = normalizeVmState(row?.State || row?.Status || '');
      if (state === 'running' && !force) {
        skipped.push({ id, name, reason: 'running' });
        continue;
      }
      if (maxAgeHoursNum > 0) {
        const createdMs = parseDockerCreatedAtMs(row?.CreatedAt);
        if (Number.isFinite(createdMs) && nowMs - createdMs < maxAgeHoursNum * 3600_000) {
          skipped.push({ id, name, reason: 'too_new' });
          continue;
        }
      }
      if (candidates.length >= safeLimit) {
        skipped.push({ id, name, reason: 'limit_reached' });
        continue;
      }
      candidates.push({ id, name, state });
    }

    if (isDryRun) {
      return { ok: true, dryRun: true, scanned, wouldRemove: candidates, removed: [], skipped };
    }

    const removed = [];
    let metaDirty = false;
    for (const c of candidates) {
      const rmArgs = force ? ['rm', '-f', c.id] : ['rm', c.id];
      const rmRes = await dockerRunner(rmArgs, 10000);
      if (rmRes?.ok) {
        removed.push({ id: c.id, name: c.name });
        const key = makeVmKey('docker', c.name);
        if (meta.vms?.[key]) {
          delete meta.vms[key];
          metaDirty = true;
        }
      } else {
        skipped.push({ id: c.id, name: c.name, reason: rmRes?.stderr || rmRes?.error || 'rm_failed' });
      }
    }
    if (metaDirty) saveVmsMeta(meta, dataDir);

    return { ok: true, dryRun: false, scanned, removed, skipped };
  } catch (err) {
    return { ok: false, dryRun: isDryRun, error: err?.message || String(err) };
  } finally {
    cleanupTestsInFlight = false;
  }
}
