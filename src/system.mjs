import os from 'node:os';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detectRustDesk, detectCrossDesk, detectTailscale } from './integrations.mjs';
import { detectAllAiClis, getOllamaDetails } from './ai-models.mjs';
import { getCachedLiveSnapshot } from './control.mjs';

const execFileAsync = promisify(execFile);

let cachedGpu = null;
let cachedAgy = null;

function checkLocalPortOpen(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function computeBroadcastIp(ip, netmask) {
  try {
    const ipParts = ip.split('.').map(Number);
    const maskParts = netmask.split('.').map(Number);
    if (ipParts.length !== 4 || maskParts.length !== 4) return '255.255.255.255';
    return ipParts.map((octet, i) => (octet | (~maskParts[i] & 255)) & 255).join('.');
  } catch {
    return '255.255.255.255';
  }
}

export function isVirtualLanInterface(name, address) {
  const lower = String(name || '').toLowerCase();
  const addr = String(address || '').trim();
  const isTailscaleIp = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(addr);
  const isApipa = addr.startsWith('169.254.');
  const isHotspotIcs = addr.startsWith('192.168.137.');
  return (
    isTailscaleIp ||
    isApipa ||
    isHotspotIcs ||
    addr.startsWith('172.') ||
    lower.includes('*') ||
    lower.includes('wi-fi direct') ||
    lower.includes('wifi direct') ||
    lower.includes('virtual') ||
    lower.includes('hyper-v') ||
    lower.includes('npcap') ||
    lower.includes('km-test') ||
    lower.includes('vethernet') ||
    lower.includes('wsl') ||
    lower.includes('docker') ||
    lower.includes('vmware') ||
    lower.includes('virtualbox') ||
    lower.includes('tailscale') ||
    lower.includes('zerotier') ||
    lower.includes('wireguard') ||
    lower.includes('openvpn') ||
    lower.includes('hamachi') ||
    lower.includes('parsec') ||
    lower.includes('bluetooth') ||
    lower.includes('rndis') ||
    lower.includes('loopback') ||
    /^(tun|tap|utun|wg|br-|veth|virbr|cni|flannel)\d*/.test(lower)
  );
}

export function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const lower = name.toLowerCase();
        const isVirtual = isVirtualLanInterface(name, addr.address);
        const isWired =
          !isVirtual &&
          !lower.includes('*') &&
          (lower.includes('ethernet') ||
            lower.includes('local area') ||
            /^(eth|enp|eno|ens|em)\d/.test(lower));
        const rawMac = addr.mac ? addr.mac.toUpperCase() : '';
        const mac =
          rawMac && rawMac !== '00:00:00:00:00:00' && rawMac !== '02:00:00:00:00:00'
            ? rawMac
            : '';
        ips.push({
          name,
          address: addr.address,
          netmask: addr.netmask || '255.255.255.0',
          broadcast: computeBroadcastIp(addr.address, addr.netmask || '255.255.255.0'),
          mac,
          isVirtual,
          isWired
        });
      }
    }
  }
  // Sort priority: physical wired Ethernet -> physical Wi-Fi -> virtual adapters
  ips.sort((a, b) => {
    if (a.isVirtual !== b.isVirtual) return Number(a.isVirtual) - Number(b.isVirtual);
    if (a.isWired !== b.isWired) return Number(b.isWired) - Number(a.isWired);
    return 0;
  });
  return ips;
}

export function getPrimaryLanInfo() {
  const ips = getLanAddresses();
  if (ips.length > 0) return ips[0];
  return { name: '', address: '127.0.0.1', netmask: '255.255.255.0', broadcast: '255.255.255.255', mac: '', isVirtual: false, isWired: false };
}

export function getPhysicalMacInfo() {
  const ips = getLanAddresses();
  const physical = ips.filter((i) => !i.isVirtual && i.mac);
  const allMacs = Array.from(new Set(physical.map((i) => i.mac)));
  const primary = physical[0] || ips.find((i) => i.mac) || getPrimaryLanInfo();
  return {
    macAddress: primary.mac || allMacs[0] || '',
    broadcastIp: primary.broadcast || '255.255.255.255',
    macAddresses: allMacs
  };
}

export function getPrimaryLanIp() {
  return getPrimaryLanInfo().address;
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
  const [gpu, agents, ollama, rdpPortOpen, vncPortOpen, rustdesk, crossdesk, tailscale, telemetry] = await Promise.all([
    detectGpu(),
    detectAllAiClis(),
    getOllamaDetails(config.ollamaUrl),
    checkLocalPortOpen(3389, 350),
    checkLocalPortOpen(5900, 350),
    detectRustDesk(config),
    detectCrossDesk(config),
    detectTailscale(),
    getCachedLiveSnapshot(4500)
  ]);

  const totalMemGb = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
  const freeMemGb = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;
  const cpus = os.cpus();
  const primaryLan = getPrimaryLanInfo();
  const rdpPort = config?.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389);
  const activeModel =
    config.activeModel ||
    ollama.loadedModels?.[0]?.name ||
    ollama.models?.[0]?.name ||
    config.defaultModel ||
    '';

  return {
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    defaultName: config.defaultNodeName || os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    osUser: os.userInfo().username || '',
    sessionType: process.platform === 'linux' ? (process.env.XDG_SESSION_TYPE || (process.env.WAYLAND_DISPLAY ? 'wayland' : 'x11')) : os.platform(),
    aiRole: config.aiRole || 'auto',
    activeModel,
    agents,
    agy: agents.agy || { available: false, version: null },
    rdp: {
      available: rdpPortOpen || (os.platform() === 'darwin' && vncPortOpen),
      port: rdpPort,
      rdp3389: rdpPortOpen,
      vnc5900: vncPortOpen,
      username: config?.rdpCredentials?.username || os.userInfo().username || '',
      hasPassword: Boolean(config?.rdpCredentials?.password)
    },
    rustdesk: {
      installed: rustdesk.installed,
      id: rustdesk.id || '',
      hasPassword: rustdesk.hasPassword
    },
    crossdesk: {
      installed: crossdesk.installed,
      id: crossdesk.id || '',
      hasPassword: crossdesk.hasPassword,
      directPort: crossdesk.directPort || 52888,
      webUrl: crossdesk.webUrl || 'https://web.crossdesk.cn/'
    },
    tailscale: {
      installed: tailscale.installed,
      running: tailscale.running,
      selfIp: tailscale.selfIp || '',
      dnsName: tailscale.dnsName || ''
    },
    lanIp: primaryLan.address,
    macAddress: primaryLan.mac || config.selfMacAddress || '',
    macAddresses: Array.from(new Set([
      ...(getPhysicalMacInfo().macAddresses || []),
      ...(Array.isArray(config.selfMacAddresses) ? config.selfMacAddresses : []),
      ...(config.selfMacAddress ? [config.selfMacAddress] : [])
    ].filter(Boolean))),
    broadcastIp: primaryLan.broadcast || config.selfBroadcastIp || '255.255.255.255',
    allIps: getLanAddresses().map((i) => i.address),
    httpPort: config.httpPort,
    uptimeSec: Math.round(os.uptime()),
    cpu: {
      model: cpus[0]?.model?.trim() || 'Unknown CPU',
      cores: cpus.length
    },
    ram: {
      totalGb: totalMemGb,
      freeGb: freeMemGb,
      usedGb: Math.round((totalMemGb - freeMemGb) * 10) / 10
    },
    gpu,
    telemetry,
    disk: telemetry?.disk || null,
    ollama,
    projects: config.projects || [],
    busy: Boolean(busyState.busy),
    currentTask: busyState.currentTask || null,
    aiScore: (gpu.vramGb || 0) * 10 + (ollama.available ? 50 : 0) + Math.min(totalMemGb, 128) * 0.5,
    updatedAt: new Date().toISOString()
  };
}
