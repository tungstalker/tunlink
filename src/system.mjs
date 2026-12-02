import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let cachedGpu = null;
let cachedAgy = null;

export function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const lower = name.toLowerCase();
        // Skip WSL/Hyper-V/VirtualBox/Docker virtual adapters when picking primary LAN IP
        const isVirtual =
          lower.includes('vethernet') ||
          lower.includes('wsl') ||
          lower.includes('docker') ||
          lower.includes('vmware') ||
          lower.includes('virtualbox') ||
          lower.includes('tailscale') === false && addr.address.startsWith('172.');
        ips.push({ name, address: addr.address, isVirtual });
      }
    }
  }
  ips.sort((a, b) => Number(a.isVirtual) - Number(b.isVirtual));
  return ips;
}

export function getPrimaryLanIp() {
  const ips = getLanAddresses();
  return ips.length > 0 ? ips[0].address : '127.0.0.1';
}

export async function detectGpu() {
  if (cachedGpu !== null) return cachedGpu;
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader'],
      { timeout: 3000, windowsHide: true }
    );
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length > 0) {
      const [name, mem] = lines[0].split(',').map((s) => s.trim());
      const vramMb = parseInt(mem, 10) || 0;
      cachedGpu = {
        name,
        vramGb: Math.round((vramMb / 1024) * 10) / 10,
        vendor: 'NVIDIA'
      };
      return cachedGpu;
    }
  } catch {
    // no nvidia-smi
  }
  cachedGpu = { name: 'Integrated / CPU Only', vramGb: 0, vendor: 'None' };
  return cachedGpu;
}

export async function detectAgyCli() {
  if (cachedAgy !== null) return cachedAgy;
  try {
    const cmd = process.platform === 'win32' ? 'cmd.exe' : 'sh';
    const args = process.platform === 'win32' ? ['/c', 'agy --version'] : ['-c', 'agy --version'];
    const { stdout } = await execFileAsync(cmd, args, { timeout: 4000, windowsHide: true });
    cachedAgy = { available: true, version: stdout.trim().split(/\r?\n/)[0] || 'installed' };
  } catch {
    cachedAgy = { available: false, version: null };
  }
  return cachedAgy;
}

export async function detectOllama(ollamaUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${ollamaUrl}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { available: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => ({
      name: m.name,
      sizeGb: Math.round(((m.size || 0) / 1024 / 1024 / 1024) * 10) / 10
    }));
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  }
}

export async function getSystemProfile(config, busyState) {
  const [gpu, agy, ollama] = await Promise.all([
    detectGpu(),
    detectAgyCli(),
    detectOllama(config.ollamaUrl)
  ]);

  const totalMemGb = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
  const freeMemGb = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;
  const cpus = os.cpus();

  return {
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    platform: os.platform(),
    arch: os.arch(),
    lanIp: getPrimaryLanIp(),
    allIps: getLanAddresses().map((i) => i.address),
    httpPort: config.httpPort,
    cpu: {
      model: cpus[0]?.model?.trim() || 'Unknown CPU',
      cores: cpus.length
    },
    ram: {
      totalGb: totalMemGb,
      freeGb: freeMemGb
    },
    gpu,
    agy,
    ollama,
    projects: config.projects || [],
    busy: Boolean(busyState.busy),
    currentTask: busyState.currentTask || null,
    aiScore: (gpu.vramGb || 0) * 10 + (ollama.available ? 50 : 0) + Math.min(totalMemGb, 128) * 0.5,
    updatedAt: new Date().toISOString()
  };
}
