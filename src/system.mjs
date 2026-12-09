import os from 'node:os';
import fs from 'node:fs';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detectRustDesk, detectCrossDesk, detectTailscale } from './integrations.mjs';
import { detectAllAiClis, getOllamaDetails, getStrataDetails } from './ai-models.mjs';
import { getCachedLiveSnapshot } from './control.mjs';
import { getMachineHardwareId } from './machine-identity.mjs';

const execFileAsync = promisify(execFile);

let cachedGpu = null;
let cachedAgy = null;
let cachedSystemProfile = { at: 0, nodeId: '', data: null };
let systemProfileInFlight = null;

function normalizeOllamaModelTag(name) {
  const c = String(name || '').trim().toLowerCase();
  if (!c) return '';
  return c.includes(':') ? c : `${c}:latest`;
}

function resolveEffectiveActiveModel(config, ollama) {
  const installed = Array.isArray(ollama?.models) ? ollama.models : [];
  if (ollama?.available && installed.length > 0) {
    const wanted = normalizeOllamaModelTag(config?.activeModel);
    if (wanted) {
      const matched = installed.find((m) => normalizeOllamaModelTag(m.name) === wanted);
      if (matched) return matched.name;
    }
    return ollama.loadedModels?.[0]?.name || installed[0].name;
  }
  return (
    config?.activeModel ||
    ollama?.loadedModels?.[0]?.name ||
    installed[0]?.name ||
    config?.defaultModel ||
    ''
  );
}

/** Clear cached system profile so model switches, integrations, or config edits reflect immediately. */
export function invalidateSystemProfileCache() {
  cachedSystemProfile = { at: 0, nodeId: '', data: null };
}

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

function readLinuxDrmCards() {
  const drmDir = '/sys/class/drm';
  const cards = [];
  if (!fs.existsSync(drmDir)) return cards;
  try {
    for (const entry of fs.readdirSync(drmDir)) {
      if (!/^card\d+$/.test(entry)) continue;
      const devDir = `${drmDir}/${entry}/device`;
      try {
        const vendor = fs.existsSync(`${devDir}/vendor`)
          ? fs.readFileSync(`${devDir}/vendor`, 'utf8').trim().toLowerCase()
          : '';
        const vramBytes = fs.existsSync(`${devDir}/mem_info_vram_total`)
          ? Number(fs.readFileSync(`${devDir}/mem_info_vram_total`, 'utf8').trim()) || 0
          : 0;
        const uevent = fs.existsSync(`${devDir}/uevent`)
          ? fs.readFileSync(`${devDir}/uevent`, 'utf8')
          : '';
        const slotMatch = uevent.match(/PCI_SLOT_NAME=([^\r\n]+)/);
        cards.push({
          card: entry,
          vendor,
          vramGb: vramBytes > 0 ? Math.round((vramBytes / (1024 ** 3)) * 10) / 10 : 0,
          pciSlot: slotMatch ? slotMatch[1].trim() : ''
        });
      } catch {}
    }
  } catch {}
  return cards;
}

function cleanPciGpuName(desc = '', vendor = '') {
  const bracketMatches = Array.from(String(desc).matchAll(/\[([^\]]+)\]/g)).map((m) => m[1].trim());
  let model = bracketMatches.find((b) => !/^(rev\s|prog-if)/i.test(b) && !/^(nvidia|amd|ati|intel)$/i.test(b)) || '';
  if (!model) {
    model = String(desc)
      .replace(/\(rev [^)]+\)/gi, '')
      .replace(/NVIDIA Corporation/gi, '')
      .replace(/Advanced Micro Devices,?\s*Inc\.?/gi, '')
      .replace(/\[AMD\/ATI\]/gi, '')
      .replace(/Intel Corporation/gi, '')
      .trim();
  }
  model = model.replace(/\s+/g, ' ').trim();
  if (!model) model = vendor && vendor !== 'None' ? `${vendor} GPU` : 'GPU';
  if (vendor && vendor !== 'None' && !model.toLowerCase().includes(vendor.toLowerCase())) {
    return `${vendor} ${model}`;
  }
  return model;
}

async function detectLinuxGpuFallback() {
  const drmCards = readLinuxDrmCards();

  // 1. Check /proc/driver/nvidia/gpus/*/information
  const nvidiaProcDir = '/proc/driver/nvidia/gpus';
  let procNvidiaName = '';
  if (fs.existsSync(nvidiaProcDir)) {
    try {
      for (const slot of fs.readdirSync(nvidiaProcDir)) {
        const infoPath = `${nvidiaProcDir}/${slot}/information`;
        if (fs.existsSync(infoPath)) {
          const txt = fs.readFileSync(infoPath, 'utf8');
          const m = txt.match(/Model:\s*(.+)/i);
          if (m && m[1]) {
            procNvidiaName = m[1].trim();
            break;
          }
        }
      }
    } catch {}
  }

  // 2. Parse lspci for VGA / 3D / Display controllers
  let lspciLines = [];
  let lspciBinUsed = '';
  for (const bin of ['lspci', '/usr/bin/lspci', '/sbin/lspci', '/usr/sbin/lspci']) {
    try {
      const { stdout } = await execFileAsync(bin, [], { timeout: 3000 });
      lspciBinUsed = bin;
      lspciLines = stdout.split(/\r?\n/).filter((l) => /(VGA compatible controller|3D controller|Display controller)/i.test(l));
      if (lspciLines.length > 0) break;
    } catch {}
  }

  const candidates = [];
  for (const line of lspciLines) {
    const m = line.match(/^([0-9a-f:.]+)\s+(VGA compatible controller|3D controller|Display controller):\s*(.+)$/i);
    if (!m) continue;
    const [, slot, kind, desc] = m;
    let vendor = 'Other';
    let vendorHex = '';
    if (/nvidia/i.test(desc)) { vendor = 'NVIDIA'; vendorHex = '0x10de'; }
    else if (/\b(amd|ati|radeon)\b/i.test(desc)) { vendor = 'AMD'; vendorHex = '0x1002'; }
    else if (/intel/i.test(desc)) { vendor = 'Intel'; vendorHex = '0x8086'; }

    let score = 0;
    if (vendor === 'NVIDIA' || vendor === 'AMD') score += 100;
    else if (vendor === 'Intel') score += 30;
    if (/3D controller/i.test(kind)) score += 25;
    if (/geforce|rtx|gtx|quadro|tesla|radeon|rx\s*\d|arc\s*a\d/i.test(desc)) score += 30;

    const matchingDrm = drmCards.find((c) => (c.pciSlot && c.pciSlot.endsWith(slot)) || (vendorHex && c.vendor === vendorHex));
    let vramGb = matchingDrm?.vramGb || 0;
    let name = (vendor === 'NVIDIA' && procNvidiaName) ? procNvidiaName : cleanPciGpuName(desc, vendor);
    if (vendor === 'NVIDIA' && !/nvidia/i.test(name)) name = `NVIDIA ${name}`;

    candidates.push({ slot, vendor, name, vramGb, score });
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (best) {
    if (best.vramGb <= 0 && lspciBinUsed) {
      try {
        const { stdout } = await execFileAsync(lspciBinUsed, ['-v', '-s', best.slot], { timeout: 2500 });
        let maxMb = 0;
        for (const m of stdout.matchAll(/Memory at [0-9a-f]+ .*?prefetchable.*?\[size=(\d+)([GM])\]/gi)) {
          const val = Number(m[1]) || 0;
          const mb = m[2].toUpperCase() === 'G' ? val * 1024 : val;
          if (mb > maxMb) maxMb = mb;
        }
        if (maxMb >= 512) {
          best.vramGb = Math.round((maxMb / 1024) * 10) / 10;
        }
      } catch {}
    }
    return { name: best.name, vramGb: best.vramGb, vendor: best.vendor };
  }

  if (procNvidiaName) {
    return {
      name: /nvidia/i.test(procNvidiaName) ? procNvidiaName : `NVIDIA ${procNvidiaName}`,
      vramGb: drmCards.find((c) => c.vendor === '0x10de')?.vramGb || 0,
      vendor: 'NVIDIA'
    };
  }

  const drmWithVram = drmCards.find((c) => c.vramGb > 0);
  if (drmWithVram) {
    const vName = drmWithVram.vendor === '0x1002' ? 'AMD' : drmWithVram.vendor === '0x10de' ? 'NVIDIA' : drmWithVram.vendor === '0x8086' ? 'Intel' : 'GPU';
    return { name: `${vName} Graphics`, vramGb: drmWithVram.vramGb, vendor: vName };
  }

  return null;
}

export async function detectGpu() {
  if (cachedGpu !== null) return cachedGpu;
  const smiBins = process.platform === 'win32'
    ? ['nvidia-smi']
    : ['nvidia-smi', '/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi', '/opt/nvidia/bin/nvidia-smi'];

  for (const bin of smiBins) {
    try {
      const { stdout } = await execFileAsync(
        bin,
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
    } catch {}
  }

  if (process.platform === 'linux') {
    const linuxGpu = await detectLinuxGpuFallback();
    if (linuxGpu) {
      cachedGpu = linuxGpu;
      return cachedGpu;
    }
  } else if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress'],
        { timeout: 4000, windowsHide: true }
      );
      const parsed = JSON.parse(stdout || '[]');
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const real = list
        .filter((g) => g?.Name && !/microsoft basic/i.test(g.Name))
        .sort((a, b) => Number(b?.AdapterRAM || 0) - Number(a?.AdapterRAM || 0))[0];
      if (real?.Name) {
        const vramGb = real.AdapterRAM ? Math.round((Number(real.AdapterRAM) / (1024 ** 3)) * 10) / 10 : 0;
        const vendor = /nvidia/i.test(real.Name) ? 'NVIDIA' : (/amd|radeon/i.test(real.Name) ? 'AMD' : (/intel/i.test(real.Name) ? 'Intel' : 'Other'));
        cachedGpu = { name: String(real.Name).trim(), vramGb, vendor };
        return cachedGpu;
      }
    } catch {}
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('system_profiler', ['SPDisplaysDataType'], { timeout: 4000 });
      const mName = stdout.match(/Chipset Model:\s*(.+)/i);
      const mVram = stdout.match(/VRAM[^:]*:\s*(\d+)\s*(GB|MB)/i);
      if (mName?.[1]) {
        const vramGb = mVram ? (mVram[2].toUpperCase() === 'GB' ? Number(mVram[1]) : Math.round((Number(mVram[1]) / 1024) * 10) / 10) : 0;
        cachedGpu = { name: mName[1].trim(), vramGb, vendor: /apple/i.test(mName[1]) ? 'Apple' : 'Other' };
        return cachedGpu;
      }
    } catch {}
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

export async function getSystemProfile(config, busyState, { force = false } = {}) {
  const now = Date.now();
  const nodeId = String(config?.nodeId || '');
  if (
    !force &&
    cachedSystemProfile.data &&
    cachedSystemProfile.nodeId === nodeId &&
    now - cachedSystemProfile.at < 1800
  ) {
    return {
      ...cachedSystemProfile.data,
      nodeName: config.nodeName,
      aiRole: config.aiRole || 'auto',
      activeModel: resolveEffectiveActiveModel(config, cachedSystemProfile.data.ollama),
      projects: config.projects || [],
      busy: Boolean(busyState.busy),
      currentTask: busyState.currentTask || null,
      updatedAt: new Date().toISOString()
    };
  }
  if (!force && systemProfileInFlight) {
    return systemProfileInFlight;
  }

  systemProfileInFlight = (async () => {
    const [gpu, agents, ollama, strata, rdpPortOpen, vncPortOpen, rustdesk, crossdesk, tailscale, telemetry] = await Promise.all([
      detectGpu(),
      detectAllAiClis(),
      getOllamaDetails(config.ollamaUrl),
      getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435').catch(() => ({ available: false, installed: false, models: [], loadedModels: [] })),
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
    const activeModel = resolveEffectiveActiveModel(config, ollama);
    const clis = Object.values(agents || {}).filter((a) => a && a.available).map((a) => a.id);

    const profile = {
      nodeId: config.nodeId,
      nodeName: config.nodeName,
      defaultName: config.defaultNodeName || os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      osUser: os.userInfo().username || '',
      sessionType: process.platform === 'linux' ? (process.env.XDG_SESSION_TYPE || (process.env.WAYLAND_DISPLAY ? 'wayland' : 'x11')) : os.platform(),
      aiRole: config.aiRole || 'auto',
      preferredLocalEngine: config.preferredLocalEngine || 'auto',
      activeModel,
      agents,
      clis,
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
      machineId: getMachineHardwareId(),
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
      strata,
      projects: config.projects || [],
      busy: Boolean(busyState.busy),
      currentTask: busyState.currentTask || null,
      aiScore: (gpu.vramGb || 0) * 10 + (ollama.available ? 50 : 0) + (strata.available ? 50 : 0) + Math.min(totalMemGb, 128) * 0.5,
      updatedAt: new Date().toISOString()
    };
    cachedSystemProfile = { at: Date.now(), nodeId, data: profile };
    return profile;
  })();

  try {
    return await systemProfileInFlight;
  } finally {
    systemProfileInFlight = null;
  }
}
