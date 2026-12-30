import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OS_DISK_HARD_CAP_PERCENT, isPathOnOsDisk, roundPercent } from './disk-watch.mjs';

const execFileAsync = promisify(execFile);

export const VM_CATALOG_SCHEMA_VERSION = 1;

export const VM_ENGINES_CATALOG = {
  docker: {
    id: 'docker',
    label: 'Docker Sandbox (Linux / dockurr KVM)',
    name: 'Docker Sandbox (Linux / dockurr KVM)',
    icon: '🐳',
    supportedHostOs: ['linux', 'windows', 'macos'],
    recommendedOn: ['linux', 'windows'],
    requiresHwVirt: false,
    supportsNestedKvmImages: true,
    canCreate: true,
    execTransport: 'docker-exec',
    description: 'Chạy nhanh Linux container (2s) và máy ảo macOS/Windows qua dockurr + KVM.',
    installer: {
      linux: { strategy: 'apt-or-script', command: 'curl -fsSL https://get.docker.com | sh', cacheFile: null },
      windows: { strategy: 'winget-or-nas-cache', command: 'winget install -e --id Docker.DockerDesktop', cacheFile: 'installers/windows/DockerDesktopInstaller.exe' },
      macos: { strategy: 'brew-or-nas-cache', command: 'brew install --cask docker', cacheFile: 'installers/macos/Docker.dmg' }
    }
  },
  kvm: {
    id: 'kvm',
    label: 'KVM / QEMU (+ Quickemu)',
    name: 'KVM / QEMU (+ Quickemu)',
    icon: '⚡',
    supportedHostOs: ['linux'],
    recommendedOn: ['linux'],
    requiresHwVirt: true,
    supportsNestedKvmImages: true,
    canCreate: true,
    execTransport: 'ssh',
    description: 'Ảo hóa phần cứng Linux hiệu năng gần gốc qua QEMU/libvirt.',
    installer: {
      linux: { strategy: 'apt', packages: ['qemu-system-x86', 'libvirt-daemon-system', 'libvirt-clients', 'virtinst', 'bridge-utils'], cacheFile: null }
    }
  },
  quickemu: {
    id: 'quickemu',
    label: 'Quickemu (QEMU Wrapper)',
    name: 'Quickemu (QEMU Wrapper)',
    icon: '🚀',
    supportedHostOs: ['linux'],
    recommendedOn: [],
    requiresHwVirt: true,
    supportsNestedKvmImages: true,
    canCreate: true,
    execTransport: 'ssh',
    description: 'Trình cấu hình QEMU/KVM nhanh cho Ubuntu, macOS và Windows.',
    installer: {
      linux: { strategy: 'apt-or-ppa', command: 'sudo apt-get update && sudo apt-get install -y quickemu', cacheFile: null }
    }
  },
  multipass: {
    id: 'multipass',
    label: 'Multipass Ubuntu VM',
    name: 'Multipass Ubuntu VM',
    icon: '🐧',
    supportedHostOs: ['linux', 'windows', 'macos'],
    recommendedOn: [],
    requiresHwVirt: false,
    supportsNestedKvmImages: false,
    canCreate: true,
    execTransport: 'multipass-exec',
    description: 'Ubuntu VM chính chủ Canonical, khởi tạo gọn nhẹ trên đa nền tảng.',
    installer: {
      linux: { strategy: 'snap', command: 'snap install multipass', cacheFile: null },
      windows: { strategy: 'winget-or-nas-cache', command: 'winget install -e --id Canonical.Multipass', cacheFile: 'installers/windows/multipass-latest-win64.msi' },
      macos: { strategy: 'brew-or-nas-cache', command: 'brew install --cask multipass', cacheFile: 'installers/macos/multipass-latest.pkg' }
    }
  },
  vmware: {
    id: 'vmware',
    label: 'VMware Workstation / Fusion',
    name: 'VMware Workstation / Fusion',
    icon: '🧱',
    supportedHostOs: ['linux', 'windows', 'macos'],
    recommendedOn: [],
    requiresHwVirt: true,
    supportsNestedKvmImages: false,
    canCreate: false,
    execTransport: 'ssh',
    description: 'Quản lý VM VMware có sẵn qua vmrun (hỗ trợ Linux, Windows, macOS).',
    installer: {
      linux: { strategy: 'nas-cache-or-manual', command: '', cacheFile: 'installers/linux/VMware-Workstation.bundle' },
      windows: { strategy: 'nas-cache-or-manual', command: 'winget install -e --id VMware.WorkstationPro', cacheFile: 'installers/windows/VMware-Workstation.exe' },
      macos: { strategy: 'brew-or-nas-cache', command: 'brew install --cask vmware-fusion', cacheFile: 'installers/macos/VMware-Fusion.dmg' }
    }
  },
  virtualbox: {
    id: 'virtualbox',
    label: 'Oracle VirtualBox',
    name: 'Oracle VirtualBox',
    icon: '📦',
    supportedHostOs: ['linux', 'windows', 'macos'],
    recommendedOn: [],
    requiresHwVirt: true,
    supportsNestedKvmImages: false,
    canCreate: false,
    execTransport: 'ssh',
    description: 'Hypervisor mã nguồn mở đa nền tảng qua VBoxManage.',
    installer: {
      linux: { strategy: 'apt', packages: ['virtualbox'], cacheFile: null },
      windows: { strategy: 'winget-or-nas-cache', command: 'winget install -e --id Oracle.VirtualBox', cacheFile: 'installers/windows/VirtualBox-Win.exe' },
      macos: { strategy: 'brew-or-nas-cache', command: 'brew install --cask virtualbox', cacheFile: 'installers/macos/VirtualBox-macOS.dmg' }
    }
  },
  wsl: {
    id: 'wsl',
    label: 'WSL2 / Docker Desktop',
    name: 'WSL2 / Docker Desktop',
    icon: '🪟',
    supportedHostOs: ['windows'],
    recommendedOn: ['windows'],
    requiresHwVirt: false,
    supportsNestedKvmImages: false,
    canCreate: false,
    execTransport: 'wsl-exec',
    description: 'Môi trường Linux tích hợp trực tiếp trên Windows qua WSL2.',
    installer: {
      windows: { strategy: 'command', command: 'wsl --install', cacheFile: null }
    }
  },
  hyperv: {
    id: 'hyperv',
    label: 'Windows Hyper-V',
    name: 'Windows Hyper-V',
    icon: '🏢',
    supportedHostOs: ['windows'],
    recommendedOn: [],
    requiresHwVirt: true,
    supportsNestedKvmImages: false,
    canCreate: false,
    execTransport: 'ssh',
    description: 'Hypervisor Type-1 gốc của Windows Pro/Enterprise/Server.',
    installer: {
      windows: { strategy: 'powershell', command: 'Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All', cacheFile: null }
    }
  },
  utm: {
    id: 'utm',
    label: 'UTM / Apple Virtualization',
    name: 'UTM / Apple Virtualization',
    icon: '🍎',
    supportedHostOs: ['macos'],
    recommendedOn: ['macos'],
    requiresHwVirt: true,
    supportsNestedKvmImages: false,
    canCreate: false,
    execTransport: 'ssh',
    description: 'Chạy Linux/macOS/Windows bản địa trên Apple Silicon & Intel qua utmctl.',
    installer: {
      macos: { strategy: 'brew-or-nas-cache', command: 'brew install --cask utm', cacheFile: 'installers/macos/UTM.dmg' }
    }
  },
  orbstack: {
    id: 'orbstack',
    label: 'OrbStack (Docker & Linux VMs)',
    name: 'OrbStack (Docker & Linux VMs)',
    icon: '🌀',
    supportedHostOs: ['macos'],
    recommendedOn: ['macos'],
    requiresHwVirt: false,
    supportsNestedKvmImages: false,
    canCreate: true,
    execTransport: 'docker-exec',
    description: 'Docker & Linux VM siêu nhanh và tiết kiệm pin cho macOS.',
    installer: {
      macos: { strategy: 'brew-or-nas-cache', command: 'brew install --cask orbstack', cacheFile: 'installers/macos/OrbStack.dmg' }
    }
  },
  'mobile-runner': {
    id: 'mobile-runner',
    label: 'Mobile Runner (Android / iOS Simulator)',
    name: 'Mobile Runner (Android / iOS Simulator)',
    icon: '📱',
    category: 'mobile',
    supportedHostOs: ['linux', 'macos'],
    recommendedOn: ['macos'],
    requiresHwVirt: false,
    supportsNestedKvmImages: false,
    canCreate: false,
    execTransport: 'mobile-runner-mcp',
    description: 'Rust sidecar điều khiển lưới Android Emulator & iOS Simulator qua MCP + Studio UI (Linux: Android & x86Sim experimental; macOS: Android & iOS qua Xcode).',
    installer: {
      linux: { strategy: 'cargo-git', command: 'cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner', cacheFile: null },
      macos: { strategy: 'cargo-git', command: 'cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner && mobile-runner setup ios', cacheFile: null }
    }
  }
};

export const VM_OS_TEMPLATES = {
  'ubuntu-24.04-ai': {
    id: 'ubuntu-24.04-ai',
    family: 'linux',
    label: 'Ubuntu 24.04 AI Sandbox',
    name: 'Ubuntu 24.04 AI Sandbox',
    badge: 'Khuyên dùng cho AI',
    warning: null,
    desc: 'Ubuntu 24.04 đầy đủ để AI chạy Bash, Python, cài gói & test hệ thống.',
    compatibleEngines: ['docker', 'multipass', 'kvm', 'orbstack', 'utm', 'wsl'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: false,
    dockerImage: 'ubuntu:24.04',
    multipassImage: '24.04',
    defaults: { cpus: 2, ramGb: 4, diskGb: 20 },
    defaultCpus: 2,
    defaultRamGb: 4,
    defaultDiskGb: 20,
    artifact: {
      type: 'docker-image',
      source: 'ubuntu:24.04',
      versionEnv: '',
      sha256: null,
      estimatedGb: 0.1,
      nasRelPath: 'os-images/ubuntu-24.04-ai.tar.gz'
    },
    remotePresets: { novncPort: null, sshPort: 22, vncPort: null, rdpPort: null }
  },
  'ubuntu-24.04-desktop': {
    id: 'ubuntu-24.04-desktop',
    family: 'linux',
    label: 'Ubuntu 24.04 Desktop',
    name: 'Ubuntu 24.04 Desktop',
    badge: null,
    warning: null,
    desc: 'Giao diện GNOME Ubuntu 24.04 cho test GUI/trình duyệt/desktop app.',
    compatibleEngines: ['kvm', 'quickemu', 'vmware', 'virtualbox', 'utm', 'hyperv', 'docker'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: false,
    dockerImage: 'dorowu/ubuntu-desktop-lxde-vnc:latest',
    multipassImage: '24.04',
    defaults: { cpus: 4, ramGb: 6, diskGb: 40 },
    defaultCpus: 4,
    defaultRamGb: 6,
    defaultDiskGb: 40,
    artifact: {
      type: 'iso',
      source: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.2-desktop-amd64.iso',
      versionEnv: '',
      sha256: null,
      estimatedGb: 5.9,
      nasRelPath: 'os-images/ubuntu-24.04-desktop.iso'
    },
    remotePresets: { novncPort: 8006, sshPort: 22, vncPort: 5900, rdpPort: 3389 }
  },
  'ubuntu-24.04-server': {
    id: 'ubuntu-24.04-server',
    family: 'linux',
    label: 'Ubuntu 24.04 Server',
    name: 'Ubuntu 24.04 Server',
    badge: null,
    warning: null,
    desc: 'Ubuntu Server headless nhẹ, phù hợp chạy dịch vụ & test CI/CD.',
    compatibleEngines: ['multipass', 'kvm', 'vmware', 'virtualbox', 'hyperv', 'utm', 'docker'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: false,
    dockerImage: 'ubuntu:24.04',
    multipassImage: '24.04',
    defaults: { cpus: 2, ramGb: 4, diskGb: 25 },
    defaultCpus: 2,
    defaultRamGb: 4,
    defaultDiskGb: 25,
    artifact: {
      type: 'iso',
      source: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.2-live-server-amd64.iso',
      versionEnv: '',
      sha256: null,
      estimatedGb: 2.6,
      nasRelPath: 'os-images/ubuntu-24.04-server.iso'
    },
    remotePresets: { novncPort: null, sshPort: 22, vncPort: null, rdpPort: null }
  },
  'debian-12': {
    id: 'debian-12',
    family: 'linux',
    label: 'Debian 12 Bookworm',
    name: 'Debian 12 Bookworm',
    badge: null,
    warning: null,
    desc: 'Debian 12 ổn định cho server, build môi trường sạch & kiểm thử.',
    compatibleEngines: ['docker', 'kvm', 'vmware', 'virtualbox', 'orbstack', 'utm'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: false,
    dockerImage: 'debian:12-slim',
    multipassImage: '24.04',
    defaults: { cpus: 2, ramGb: 2, diskGb: 16 },
    defaultCpus: 2,
    defaultRamGb: 2,
    defaultDiskGb: 16,
    artifact: {
      type: 'docker-image',
      source: 'debian:12-slim',
      versionEnv: '',
      sha256: null,
      estimatedGb: 0.08,
      nasRelPath: 'os-images/debian-12.tar.gz'
    },
    remotePresets: { novncPort: null, sshPort: 22, vncPort: null, rdpPort: null }
  },
  'alpine-dev': {
    id: 'alpine-dev',
    family: 'linux',
    label: 'Alpine / Node / Python Dev',
    name: 'Alpine / Node / Python Dev',
    badge: 'Siêu nhẹ',
    warning: null,
    desc: 'Container Node 22 Alpine bật trong ~1 giây cho dev JS/TS & test nhanh.',
    compatibleEngines: ['docker', 'orbstack', 'wsl'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: false,
    dockerImage: 'node:22-alpine',
    multipassImage: '24.04',
    defaults: { cpus: 1, ramGb: 1, diskGb: 10 },
    defaultCpus: 1,
    defaultRamGb: 1,
    defaultDiskGb: 10,
    artifact: {
      type: 'docker-image',
      source: 'node:22-alpine',
      versionEnv: '',
      sha256: null,
      estimatedGb: 0.05,
      nasRelPath: 'os-images/alpine-dev.tar.gz'
    },
    remotePresets: { novncPort: null, sshPort: 22, vncPort: null, rdpPort: null }
  },
  'macos-15-sequoia': {
    id: 'macos-15-sequoia',
    family: 'macos',
    label: 'macOS 15 Sequoia',
    name: 'macOS 15 Sequoia',
    badge: 'Khuyên dùng cho x86_64/KVM',
    warning: null,
    desc: 'Chạy macOS 15 Sequoia qua dockurr/macos + KVM, có sẵn noVNC :8006 & SSH :22.',
    compatibleEngines: ['docker', 'kvm', 'quickemu', 'utm'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: true,
    dockerImage: 'dockurr/macos',
    multipassImage: '',
    defaults: { cpus: 4, ramGb: 8, diskGb: 64 },
    defaultCpus: 4,
    defaultRamGb: 8,
    defaultDiskGb: 64,
    artifact: {
      type: 'dockurr',
      source: 'dockurr/macos',
      versionEnv: '15',
      sha256: null,
      estimatedGb: 14,
      nasRelPath: 'os-images/macos-15-sequoia.img'
    },
    remotePresets: { novncPort: 8006, sshPort: 22, vncPort: 5900, rdpPort: null }
  },
  'macos-26-tahoe': {
    id: 'macos-26-tahoe',
    family: 'macos',
    label: 'macOS 26 Tahoe',
    name: 'macOS 26 Tahoe',
    badge: 'Mới / Thử nghiệm',
    warning: 'Hiệu năng chậm nếu không có GPU Metal passthrough',
    desc: 'Chạy macOS 26 Tahoe qua dockurr/macos + KVM (ưu tiên máy nhiều CPU/RAM).',
    compatibleEngines: ['docker', 'kvm', 'quickemu', 'utm'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: true,
    dockerImage: 'dockurr/macos',
    multipassImage: '',
    defaults: { cpus: 4, ramGb: 8, diskGb: 64 },
    defaultCpus: 4,
    defaultRamGb: 8,
    defaultDiskGb: 64,
    artifact: {
      type: 'dockurr',
      source: 'dockurr/macos',
      versionEnv: '26',
      sha256: null,
      estimatedGb: 16,
      nasRelPath: 'os-images/macos-26-tahoe.img'
    },
    remotePresets: { novncPort: 8006, sshPort: 22, vncPort: 5900, rdpPort: null }
  },
  'windows-11': {
    id: 'windows-11',
    family: 'windows',
    label: 'Windows 11',
    name: 'Windows 11',
    badge: 'noVNC + RDP',
    warning: null,
    desc: 'Windows 11 qua dockurr/windows + KVM hoặc ISO cho KVM/VMware/VirtualBox/Hyper-V.',
    compatibleEngines: ['docker', 'kvm', 'quickemu', 'vmware', 'virtualbox', 'hyperv', 'utm'],
    archSupport: ['x86_64', 'arm64'],
    requiresKvmOnLinux: true,
    dockerImage: 'dockurr/windows',
    multipassImage: '',
    defaults: { cpus: 4, ramGb: 8, diskGb: 64 },
    defaultCpus: 4,
    defaultRamGb: 8,
    defaultDiskGb: 64,
    artifact: {
      type: 'dockurr',
      source: 'dockurr/windows',
      versionEnv: '11',
      sha256: null,
      estimatedGb: 10,
      nasRelPath: 'os-images/windows-11.iso'
    },
    remotePresets: { novncPort: 8006, sshPort: null, vncPort: null, rdpPort: 3389 }
  }
};

// Backward-compatible aliases for legacy TunLink template IDs
export const VM_TEMPLATE_ALIASES = {
  'ubuntu-ai': 'ubuntu-24.04-ai',
  'node-dev': 'alpine-dev',
  'python-ai': 'ubuntu-24.04-ai',
  'alpine-lite': 'alpine-dev'
};

export const VALID_VM_ENGINE_IDS = new Set(Object.keys(VM_ENGINES_CATALOG));

export function normalizeHostOs(platform = process.platform) {
  const p = String(platform || '').toLowerCase();
  if (p === 'win32' || p.includes('win')) return 'windows';
  if (p === 'darwin' || p.includes('mac')) return 'macos';
  return 'linux';
}

export function normalizeHostArch(arch = os.arch()) {
  const a = String(arch || '').toLowerCase();
  if (a === 'x64' || a === 'amd64' || a === 'x86_64') return 'x86_64';
  if (a === 'arm64' || a === 'aarch64') return 'arm64';
  return a || 'x86_64';
}

export function getEnginesForHostOs(hostOs = normalizeHostOs()) {
  const osKey = normalizeHostOs(hostOs);
  return Object.values(VM_ENGINES_CATALOG)
    .filter((eng) => eng.supportedHostOs.includes(osKey))
    .map((eng) => ({
      ...eng,
      recommended: eng.recommendedOn.includes(osKey)
    }))
    .sort((a, b) => Number(b.recommended) - Number(a.recommended));
}

export function resolveOsTemplate(templateId = 'ubuntu-24.04-ai') {
  const raw = String(templateId || '').trim().toLowerCase();
  const mappedId = VM_TEMPLATE_ALIASES[raw] || raw;
  return VM_OS_TEMPLATES[mappedId] || VM_OS_TEMPLATES['ubuntu-24.04-ai'];
}

export function getCompatibleTemplatesForEngine(engineId = '', hostArch = '') {
  const eng = String(engineId || '').trim().toLowerCase();
  const arch = hostArch ? normalizeHostArch(hostArch) : '';
  return Object.values(VM_OS_TEMPLATES).filter((tpl) => {
    if (eng && !tpl.compatibleEngines.includes(eng)) return false;
    if (arch && Array.isArray(tpl.archSupport) && !tpl.archSupport.includes(arch)) return false;
    return true;
  });
}

async function defaultExecFn(bin, args = [], timeout = 2500) {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout,
      maxBuffer: 2 * 1024 * 1024,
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

export function detectMountedDisksSync({ osRoot = process.platform === 'win32' ? (process.env.SystemDrive || 'C:\\') : '/' } = {}) {
  const disks = [];
  const seenDev = new Set();
  const candidates = [];

  if (process.platform === 'win32') {
    candidates.push(osRoot);
    for (const ch of ['D', 'E', 'F', 'G', 'H']) {
      const p = `${ch}:\\`;
      if (fs.existsSync(p)) candidates.push(p);
    }
  } else {
    candidates.push('/');
    try {
      const mountsRaw = fs.readFileSync('/proc/mounts', 'utf8');
      for (const line of mountsRaw.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 3) continue;
        const [dev, mountRaw, fsType] = parts;
        if (!dev.startsWith('/dev/')) continue;
        if (/^(squashfs|tmpfs|devtmpfs|overlay|proc|sysfs|cgroup)/i.test(fsType)) continue;
        const mount = mountRaw.replace(/\\040/g, ' ').replace(/\\011/g, '\t');
        if (mount.startsWith('/boot') || mount.startsWith('/snap')) continue;
        candidates.push(mount);
      }
    } catch {
      for (const base of ['/Volumes', '/media', '/mnt', os.homedir()]) {
        if (!fs.existsSync(base)) continue;
        if (base === os.homedir()) {
          candidates.push(base);
          continue;
        }
        try {
          for (const sub of fs.readdirSync(base)) {
            candidates.push(path.join(base, sub));
          }
        } catch {}
      }
    }
  }

  for (const mount of [...new Set(candidates)]) {
    try {
      if (!fs.existsSync(mount)) continue;
      const st = fs.statSync(mount);
      const devKey = `${st.dev}:${mount === '/' ? '/' : ''}`;
      if (seenDev.has(st.dev) && mount !== '/') continue;
      if (!seenDev.has(st.dev)) seenDev.add(st.dev);
      const sfs = fs.statfsSync(mount);
      const blockSize = Number(sfs.bsize) || 0;
      const totalBytes = Math.max(0, Number(sfs.blocks) * blockSize);
      const freeBytes = Math.max(0, Number(sfs.bavail ?? sfs.bfree) * blockSize);
      if (totalBytes <= 0) continue;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPct = roundPercent((usedBytes / totalBytes) * 100);
      const isOsDisk = isPathOnOsDisk(mount, { osRoot });
      const blockedBy80Cap = Boolean(isOsDisk && usedPct >= OS_DISK_HARD_CAP_PERCENT);
      disks.push({
        mount,
        freeGb: Math.round((freeBytes / 1024 / 1024 / 1024) * 10) / 10,
        totalGb: Math.round((totalBytes / 1024 / 1024 / 1024) * 10) / 10,
        freeBytes,
        totalBytes,
        usedPct,
        isOsDisk,
        blockedBy80Cap,
        warning: blockedBy80Cap
          ? `Ổ OS (${mount}) đã đạt ${usedPct}% (>= trần cứng ${OS_DISK_HARD_CAP_PERCENT}%)`
          : (isOsDisk && usedPct >= 70 ? `Ổ OS (${mount}) còn trống ít (${Math.round((freeBytes / 1024 / 1024 / 1024) * 10) / 10} GB)` : ''),
        _k: devKey
      });
    } catch {}
  }

  return disks
    .map(({ _k, ...rest }) => rest)
    .sort((a, b) => Number(a.isOsDisk) - Number(b.isOsDisk) || b.freeGb - a.freeGb);
}

function cleanVersion(raw = '') {
  const first = String(raw || '').trim().split(/\r?\n/)[0] || '';
  return first.replace(/^(Docker version|multipass|QEMU emulator version|virsh|VBoxManage|utmctl)\s+/i, '').split(',')[0].trim().slice(0, 64);
}

export async function detectCrossPlatformEngines(execFn = defaultExecFn, envHints = {}) {
  const hostOs = normalizeHostOs(envHints.platform || process.platform);
  const hostArch = normalizeHostArch(envHints.arch || os.arch());
  const existsFn = typeof envHints.existsSync === 'function' ? envHints.existsSync : fs.existsSync;
  const readFileFn = typeof envHints.readFileSync === 'function' ? envHints.readFileSync : fs.readFileSync;

  let hwVirt = { supported: false, type: 'none', devKvm: false, vmxCount: 0, detail: 'Chưa phát hiện ảo hóa phần cứng' };
  if (hostOs === 'linux') {
    const devKvm = Boolean(existsFn('/dev/kvm'));
    let vmxCount = 0;
    let virtType = devKvm ? 'kvm' : 'none';
    try {
      const cpuinfo = String(readFileFn('/proc/cpuinfo', 'utf8') || '');
      const vmx = cpuinfo.match(/\bvmx\b/g);
      const svm = cpuinfo.match(/\bsvm\b/g);
      vmxCount = (vmx ? vmx.length : 0) + (svm ? svm.length : 0);
      if (!devKvm && vmx?.length) virtType = 'vt-x';
      else if (!devKvm && svm?.length) virtType = 'amd-v';
    } catch {}
    hwVirt = {
      supported: Boolean(devKvm || vmxCount > 0),
      type: virtType,
      devKvm,
      kvmAvailable: devKvm,
      vmxCount,
      detail: devKvm
        ? `KVM phần cứng sẵn sàng (${vmxCount || os.cpus().length} luồng)`
        : vmxCount > 0
        ? `CPU hỗ trợ ${virtType.toUpperCase()} nhưng chưa bật /dev/kvm`
        : 'Không phát hiện KVM (vẫn chạy được Docker Sandbox)'
    };
  } else if (hostOs === 'windows') {
    hwVirt = { supported: true, type: 'hyperv', devKvm: false, kvmAvailable: false, vmxCount: os.cpus().length, detail: 'Hỗ trợ WSL2 / Hyper-V / Docker Desktop' };
  } else if (hostOs === 'macos') {
    hwVirt = { supported: true, type: 'apple-vz', devKvm: false, kvmAvailable: false, vmxCount: os.cpus().length, detail: 'Hỗ trợ Apple Virtualization / UTM / OrbStack' };
  }

  const supportedEngines = getEnginesForHostOs(hostOs);
  const probe = async (bin, args) => {
    try {
      return await execFn(bin, args, 2500);
    } catch {
      return { ok: false, stdout: '', stderr: '' };
    }
  };

  const [
    dockerVer,
    dockerInfo,
    virshVer,
    qemuVer,
    quickemuVer,
    mpVer,
    vmrunVer,
    vboxVer,
    wslVer,
    hvCheck,
    utmVer,
    orbVer,
    snapVer,
    mobileRunnerDoctor,
    mobileRunnerVer
  ] = await Promise.all([
    probe('docker', ['--version']),
    probe('docker', ['info', '--format', '{{.ServerVersion}}']),
    hostOs === 'linux' ? probe('virsh', ['--version']) : Promise.resolve({ ok: false }),
    hostOs === 'linux' ? probe('qemu-system-x86_64', ['--version']) : Promise.resolve({ ok: false }),
    hostOs === 'linux' ? probe('quickemu', ['--version']) : Promise.resolve({ ok: false }),
    probe('multipass', ['version']),
    probe('vmrun', ['list']),
    probe('VBoxManage', ['--version']),
    hostOs === 'windows' ? probe('wsl', ['--status']) : Promise.resolve({ ok: false }),
    hostOs === 'windows'
      ? probe('powershell.exe', ['-NoProfile', '-Command', '(Get-Command Get-VM -ErrorAction SilentlyContinue) -ne $null'])
      : Promise.resolve({ ok: false, stdout: '' }),
    hostOs === 'macos' ? probe('utmctl', ['--version']) : Promise.resolve({ ok: false }),
    hostOs === 'macos' ? probe('orb', ['version']) : Promise.resolve({ ok: false }),
    hostOs === 'linux' ? probe('snap', ['--version']) : Promise.resolve({ ok: false }),
    (hostOs === 'linux' || hostOs === 'macos') ? probe('mobile-runner', ['doctor']) : Promise.resolve({ ok: false }),
    (hostOs === 'linux' || hostOs === 'macos') ? probe('mobile-runner', ['--version']) : Promise.resolve({ ok: false })
  ]);

  const hasSnap = Boolean(snapVer.ok);
  const statusMap = {
    docker: {
      installed: Boolean(dockerVer.ok),
      runnable: Boolean(dockerInfo.ok),
      version: cleanVersion(dockerInfo.stdout || dockerVer.stdout),
      canInstall: !dockerInfo.ok,
      detail: dockerInfo.ok
        ? `Sẵn sàng (${cleanVersion(dockerInfo.stdout)})`
        : dockerVer.ok
        ? 'Đã cài nhưng Docker daemon chưa chạy hoặc thiếu quyền'
        : 'Chưa cài — hỗ trợ Linux container & dockurr macOS/Windows'
    },
    kvm: {
      installed: Boolean(virshVer.ok || qemuVer.ok),
      runnable: Boolean((virshVer.ok || qemuVer.ok) && hwVirt.devKvm),
      version: cleanVersion(virshVer.stdout || qemuVer.stdout),
      canInstall: Boolean(hostOs === 'linux' && hwVirt.devKvm && !(virshVer.ok && qemuVer.ok)),
      detail: (virshVer.ok || qemuVer.ok) && hwVirt.devKvm
        ? `Sẵn sàng (${cleanVersion(virshVer.stdout || qemuVer.stdout)})`
        : 'Chưa cài QEMU/KVM hoặc chưa bật /dev/kvm'
    },
    quickemu: {
      installed: Boolean(quickemuVer.ok),
      runnable: Boolean(quickemuVer.ok && hwVirt.devKvm),
      version: cleanVersion(quickemuVer.stdout),
      canInstall: Boolean(hostOs === 'linux' && hwVirt.devKvm && !quickemuVer.ok),
      detail: quickemuVer.ok ? `Sẵn sàng (${cleanVersion(quickemuVer.stdout)})` : 'Chưa cài Quickemu'
    },
    multipass: {
      installed: Boolean(mpVer.ok),
      runnable: Boolean(mpVer.ok),
      version: cleanVersion(mpVer.stdout),
      canInstall: Boolean(!mpVer.ok && (hostOs !== 'linux' || (hasSnap && hwVirt.devKvm))),
      detail: mpVer.ok ? `Sẵn sàng (${cleanVersion(mpVer.stdout)})` : 'Chưa cài Multipass'
    },
    vmware: {
      installed: Boolean(vmrunVer.ok),
      runnable: Boolean(vmrunVer.ok),
      version: vmrunVer.ok ? 'vmrun' : '',
      canInstall: !vmrunVer.ok,
      detail: vmrunVer.ok ? 'Sẵn sàng (VMware vmrun)' : 'Chưa cài VMware Workstation / Fusion'
    },
    virtualbox: {
      installed: Boolean(vboxVer.ok),
      runnable: Boolean(vboxVer.ok),
      version: cleanVersion(vboxVer.stdout),
      canInstall: !vboxVer.ok,
      detail: vboxVer.ok ? `Sẵn sàng (v${cleanVersion(vboxVer.stdout)})` : 'Chưa cài Oracle VirtualBox'
    },
    wsl: {
      installed: Boolean(wslVer.ok),
      runnable: Boolean(wslVer.ok),
      version: wslVer.ok ? 'WSL2' : '',
      canInstall: !wslVer.ok,
      detail: wslVer.ok ? 'WSL2 sẵn sàng' : 'Chưa bật WSL2'
    },
    hyperv: {
      installed: Boolean(hvCheck.ok && /true/i.test(hvCheck.stdout || '')),
      runnable: Boolean(hvCheck.ok && /true/i.test(hvCheck.stdout || '')),
      version: '',
      canInstall: !(hvCheck.ok && /true/i.test(hvCheck.stdout || '')),
      detail: hvCheck.ok && /true/i.test(hvCheck.stdout || '') ? 'Hyper-V sẵn sàng' : 'Chưa bật Hyper-V'
    },
    utm: {
      installed: Boolean(utmVer.ok || (hostOs === 'macos' && existsFn('/Applications/UTM.app'))),
      runnable: Boolean(utmVer.ok),
      version: cleanVersion(utmVer.stdout),
      canInstall: !utmVer.ok,
      detail: utmVer.ok ? `Sẵn sàng (${cleanVersion(utmVer.stdout)})` : 'Chưa cài UTM'
    },
    orbstack: {
      installed: Boolean(orbVer.ok || (hostOs === 'macos' && existsFn('/Applications/OrbStack.app'))),
      runnable: Boolean(orbVer.ok),
      version: cleanVersion(orbVer.stdout),
      canInstall: !orbVer.ok,
      detail: orbVer.ok ? `Sẵn sàng (${cleanVersion(orbVer.stdout)})` : 'Chưa cài OrbStack'
    },
    'mobile-runner': {
      installed: Boolean(mobileRunnerDoctor.ok || mobileRunnerVer.ok),
      runnable: Boolean(mobileRunnerDoctor.ok),
      version: cleanVersion(mobileRunnerVer.stdout || mobileRunnerDoctor.stdout),
      canInstall: !(mobileRunnerDoctor.ok || mobileRunnerVer.ok),
      detail: mobileRunnerDoctor.ok
        ? (hostOs === 'macos'
          ? 'Sẵn sàng — Android + iOS Simulator (Xcode)'
          : 'Sẵn sàng — Android Emulator (+ x86Sim experimental)')
        : mobileRunnerVer.ok
        ? 'Đã cài binary nhưng `mobile-runner doctor` báo thiếu công cụ SDK/Xcode'
        : (hostOs === 'macos'
          ? 'Chưa cài — chạy: cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner && mobile-runner setup ios'
          : 'Chưa cài — chạy: cargo install --git https://github.com/nassim-arifette/mobile-runner mobile-runner')
    }
  };

  const engines = supportedEngines.map((eng) => {
    const st = statusMap[eng.id] || { installed: false, runnable: false, version: '', canInstall: true, detail: 'Chưa cài' };
    return {
      id: eng.id,
      name: eng.label,
      label: eng.label,
      icon: eng.icon,
      ...(eng.category ? { category: eng.category } : {}),
      recommended: eng.recommended,
      requiresHwVirt: eng.requiresHwVirt,
      supportsNestedKvmImages: eng.supportsNestedKvmImages,
      execTransport: eng.execTransport,
      installed: st.installed,
      runnable: st.runnable,
      canCreate: Boolean(st.runnable && eng.canCreate),
      installable: Boolean(!st.runnable && st.canInstall),
      canInstall: Boolean(!st.runnable && st.canInstall),
      version: st.version,
      detail: st.detail,
      installer: eng.installer?.[hostOs] || null
    };
  });

  const disks = envHints.skipDisks ? [] : detectMountedDisksSync();

  return {
    os: hostOs,
    platform: envHints.platform || process.platform,
    arch: hostArch,
    hwVirt,
    hasSnap,
    engines,
    disks
  };
}
