import os from 'node:os';
import fs from 'node:fs';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detectRustDesk, detectCrossDesk, detectTailscale, findLinuxFreeRdpBin } from './integrations.mjs';
import { detectGlass } from './glass-sidecar.mjs';
import { detectAdminPrivileged } from './admin-privilege.mjs';
import { detectAllAiClis, getOllamaDetails, getStrataDetails, getBasaltDetails, DEFAULT_BASALT_URL, getMagnitudeDetails, DEFAULT_MAGNITUDE_URL, getUnslothDetails, DEFAULT_UNSLOTH_URL, getGpt4AllDetails, DEFAULT_GPT4ALL_URL, recommendLocalAiEngine, getEffectiveOllamaRuntimeSettings } from './ai-models.mjs';
import { getCachedLiveSnapshot } from './control.mjs';
import { getMachineHardwareId, computePhysicalHostId } from './machine-identity.mjs';

const execFileAsync = promisify(execFile);

// os.userInfo() throws when the uid has no passwd entry (containers/services).
function getOsUsername() {
  try {
    return os.userInfo().username || '';
  } catch {
    return process.env.USER || process.env.LOGNAME || process.env.USERNAME || '';
  }
}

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


const LOCAL_ENGINE_IDS = ['ollama', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all'];
function normalizeLocalEngineTogglesForProfile(input = {}) {
  const out = {};
  for (const id of LOCAL_ENGINE_IDS) {
    if (input && typeof input[id] === 'boolean') out[id] = input[id];
  }
  return out;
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

export function formatMultiGpuName(devices = []) {
  const names = (Array.isArray(devices) ? devices : [])
    .map((d) => String(d?.name || d || '').trim())
    .filter(Boolean);
  if (names.length === 0) return 'Integrated / CPU Only';
  if (names.length === 1) return names[0];

  const counts = new Map();
  for (const name of names) {
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const entries = Array.from(counts.entries());
  if (entries.length === 1) {
    return `${entries[0][1]}× ${entries[0][0]}`;
  }
  return entries
    .map(([name, cnt]) => (cnt > 1 ? `${cnt}× ${name}` : name))
    .join(' + ');
}

export function aggregateGpuDevices(devices = []) {
  const rawList = Array.isArray(devices) ? devices : [];
  const gpus = rawList
    .filter((d) => d && String(d.name || '').trim())
    .map((d, idx) => ({
      index: Number.isFinite(Number(d.index)) ? Number(d.index) : idx,
      name: String(d.name).trim(),
      vramGb: Math.round((Number(d.vramGb) || 0) * 10) / 10,
      vendor: String(d.vendor || 'Other').trim() || 'Other',
      pciBusId: String(d.pciBusId || d.slot || '').trim()
    }));

  if (gpus.length === 0) {
    return { name: 'Integrated / CPU Only', vramGb: 0, vendor: 'None', count: 0, gpus: [] };
  }

  const totalVramGb = Math.round(gpus.reduce((sum, g) => sum + (g.vramGb || 0), 0) * 10) / 10;
  const allVendors = Array.from(new Set(gpus.map((g) => g.vendor).filter(Boolean)));
  const majorVendors = allVendors.filter((v) => v !== 'None' && v !== 'Other');
  const vendor = (majorVendors.length > 0 ? majorVendors : allVendors).join(', ') || 'Other';

  return {
    name: formatMultiGpuName(gpus),
    vramGb: totalVramGb,
    vendor,
    count: gpus.length,
    gpus
  };
}

export function parseNvidiaSmiInventory(stdout = '') {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const devices = [];
  for (let i = 0; i < lines.length; i += 1) {
    const parts = lines[i].split(',').map((s) => s.trim());
    if (parts.length >= 3 && /^\d+$/.test(parts[0])) {
      const idx = Number(parts[0]);
      const name = parts[1] || 'NVIDIA GPU';
      const vramMb = parseInt(parts[2], 10) || 0;
      const pciBusId = parts[3] || '';
      devices.push({
        index: idx,
        name,
        vramGb: Math.round((vramMb / 1024) * 10) / 10,
        vendor: 'NVIDIA',
        pciBusId
      });
    } else if (parts.length >= 2) {
      const name = parts[0] || 'NVIDIA GPU';
      const vramMb = parseInt(parts[1], 10) || 0;
      devices.push({
        index: i,
        name,
        vramGb: Math.round((vramMb / 1024) * 10) / 10,
        vendor: 'NVIDIA',
        pciBusId: parts[2] || ''
      });
    }
  }
  return devices.length > 0 ? aggregateGpuDevices(devices) : null;
}

async function detectLinuxGpuFallback() {
  const drmCards = readLinuxDrmCards();

  // 1. Read ALL /proc/driver/nvidia/gpus/*/information keyed by normalized PCI slot
  const nvidiaProcDir = '/proc/driver/nvidia/gpus';
  const procNvidiaBySlot = new Map();
  let firstProcNvidiaName = '';
  if (fs.existsSync(nvidiaProcDir)) {
    try {
      for (const slot of fs.readdirSync(nvidiaProcDir)) {
        const infoPath = `${nvidiaProcDir}/${slot}/information`;
        if (fs.existsSync(infoPath)) {
          const txt = fs.readFileSync(infoPath, 'utf8');
          const m = txt.match(/Model:\s*(.+)/i);
          if (m && m[1]) {
            const modelName = m[1].trim();
            if (!firstProcNvidiaName) firstProcNvidiaName = modelName;
            const normSlot = slot.trim().toLowerCase();
            procNvidiaBySlot.set(normSlot, modelName);
            const shortSlot = normSlot.replace(/^0000:/, '');
            procNvidiaBySlot.set(shortSlot, modelName);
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

    const isDiscrete =
      vendor === 'NVIDIA' ||
      vendor === 'AMD' ||
      /3D controller/i.test(kind) ||
      /geforce|rtx|gtx|quadro|tesla|radeon|rx\s*\d|arc\s*a\d/i.test(desc);

    let score = 0;
    if (vendor === 'NVIDIA' || vendor === 'AMD') score += 100;
    else if (vendor === 'Intel') score += 30;
    if (/3D controller/i.test(kind)) score += 25;
    if (/geforce|rtx|gtx|quadro|tesla|radeon|rx\s*\d|arc\s*a\d/i.test(desc)) score += 30;

    const slotLower = slot.toLowerCase();
    const matchingDrm =
      drmCards.find((c) => c.pciSlot && (c.pciSlot.toLowerCase() === slotLower || c.pciSlot.toLowerCase().endsWith(slotLower))) ||
      (vendorHex && drmCards.filter((c) => c.vendor === vendorHex).length === 1
        ? drmCards.find((c) => c.vendor === vendorHex)
        : null);
    const vramGb = matchingDrm?.vramGb || 0;
    const procName = procNvidiaBySlot.get(slotLower) || procNvidiaBySlot.get(slotLower.replace(/^0000:/, '')) || '';
    let name = (vendor === 'NVIDIA' && procName) ? procName : cleanPciGpuName(desc, vendor);
    if (vendor === 'NVIDIA' && !/nvidia/i.test(name)) name = `NVIDIA ${name}`;

    candidates.push({ slot, vendor, name, vramGb, score, isDiscrete });
  }

  candidates.sort((a, b) => b.score - a.score);
  const discreteList = candidates.filter((c) => c.isDiscrete);
  const selected = discreteList.length > 0 ? discreteList : candidates;

  if (selected.length > 0) {
    for (const item of selected) {
      if (item.vramGb <= 0 && lspciBinUsed) {
        try {
          const { stdout } = await execFileAsync(lspciBinUsed, ['-v', '-s', item.slot], { timeout: 2500 });
          let maxMb = 0;
          for (const m of stdout.matchAll(/Memory at [0-9a-f]+ .*?prefetchable.*?\[size=(\d+)([GM])\]/gi)) {
            const val = Number(m[1]) || 0;
            const mb = m[2].toUpperCase() === 'G' ? val * 1024 : val;
            if (mb > maxMb) maxMb = mb;
          }
          if (maxMb >= 512) {
            item.vramGb = Math.round((maxMb / 1024) * 10) / 10;
          }
        } catch {}
      }
    }
    return aggregateGpuDevices(
      selected.map((c, idx) => ({
        index: idx,
        name: c.name,
        vramGb: c.vramGb,
        vendor: c.vendor,
        pciBusId: c.slot
      }))
    );
  }

  if (procNvidiaBySlot.size > 0 || firstProcNvidiaName) {
    const procDevices = [];
    let idx = 0;
    const seenSlots = new Set();
    for (const [slotKey, modelName] of procNvidiaBySlot.entries()) {
      const baseSlot = slotKey.replace(/^0000:/, '');
      if (seenSlots.has(baseSlot)) continue;
      seenSlots.add(baseSlot);
      const matchingDrm = drmCards.find((c) => c.pciSlot && c.pciSlot.toLowerCase().endsWith(baseSlot));
      procDevices.push({
        index: idx++,
        name: /nvidia/i.test(modelName) ? modelName : `NVIDIA ${modelName}`,
        vramGb: matchingDrm?.vramGb || drmCards.find((c) => c.vendor === '0x10de')?.vramGb || 0,
        vendor: 'NVIDIA',
        pciBusId: slotKey
      });
    }
    if (procDevices.length > 0) return aggregateGpuDevices(procDevices);
  }

  const drmWithVram = drmCards.filter((c) => c.vramGb > 0);
  if (drmWithVram.length > 0) {
    return aggregateGpuDevices(
      drmWithVram.map((c, idx) => {
        const vName = c.vendor === '0x1002' ? 'AMD' : c.vendor === '0x10de' ? 'NVIDIA' : c.vendor === '0x8086' ? 'Intel' : 'GPU';
        return { index: idx, name: `${vName} Graphics`, vramGb: c.vramGb, vendor: vName, pciBusId: c.pciSlot };
      })
    );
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
        ['--query-gpu=index,name,memory.total,pci.bus_id', '--format=csv,noheader'],
        { timeout: 3000, windowsHide: true }
      );
      const parsed = parseNvidiaSmiInventory(stdout);
      if (parsed && parsed.count > 0) {
        cachedGpu = parsed;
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
      const list = (Array.isArray(parsed) ? parsed : [parsed])
        .filter((g) => g?.Name && !/microsoft basic/i.test(g.Name));
      const discrete = list.filter((g) => /nvidia|geforce|rtx|gtx|quadro|tesla|amd|radeon|arc\s*a\d/i.test(g.Name));
      const chosen = (discrete.length > 0 ? discrete : list)
        .sort((a, b) => Number(b?.AdapterRAM || 0) - Number(a?.AdapterRAM || 0));
      if (chosen.length > 0) {
        cachedGpu = aggregateGpuDevices(
          chosen.map((g, idx) => {
            const name = String(g.Name).trim();
            const vramGb = g.AdapterRAM ? Math.round((Number(g.AdapterRAM) / (1024 ** 3)) * 10) / 10 : 0;
            const vendor = /nvidia/i.test(name) ? 'NVIDIA' : (/amd|radeon/i.test(name) ? 'AMD' : (/intel/i.test(name) ? 'Intel' : 'Other'));
            return { index: idx, name, vramGb, vendor, pciBusId: '' };
          })
        );
        return cachedGpu;
      }
    } catch {}
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('system_profiler', ['SPDisplaysDataType'], { timeout: 4000 });
      const blocks = stdout.split(/Chipset Model:\s*/i).slice(1);
      const macGpus = [];
      for (let i = 0; i < blocks.length; i += 1) {
        const blk = blocks[i];
        const name = (blk.split(/\r?\n/)[0] || '').trim();
        if (!name) continue;
        const mVram = blk.match(/VRAM[^:]*:\s*(\d+)\s*(GB|MB)/i);
        let vramGb = mVram ? (mVram[2].toUpperCase() === 'GB' ? Number(mVram[1]) : Math.round((Number(mVram[1]) / 1024) * 10) / 10) : 0;
        const isAppleSilicon = /apple\s+m\d/i.test(name);
        if (vramGb === 0 && isAppleSilicon) {
          const totalRamGb = os.totalmem() / (1024 ** 3);
          vramGb = Math.round(totalRamGb * 0.75);
        }
        macGpus.push({
          index: i,
          name,
          vramGb,
          ...(isAppleSilicon ? { unifiedMemory: true } : {}),
          vendor: /apple/i.test(name) ? 'Apple' : (/amd|radeon/i.test(name) ? 'AMD' : 'Other'),
          pciBusId: ''
        });
      }
      if (macGpus.length > 0) {
        cachedGpu = aggregateGpuDevices(macGpus);
        return cachedGpu;
      }
    } catch {}
  }

  cachedGpu = { name: 'Integrated / CPU Only', vramGb: 0, vendor: 'None', count: 0, gpus: [] };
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

export function detectLinuxSessionType() {
  if (process.platform !== 'linux') return os.platform();
  const xdg = String(process.env.XDG_SESSION_TYPE || '').trim().toLowerCase();
  if (xdg === 'wayland' || xdg === 'x11') return xdg;
  if (String(process.env.WAYLAND_DISPLAY || '').trim()) return 'wayland';
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
    if (fs.existsSync(runtimeDir)) {
      const hasWaylandSock = fs.readdirSync(runtimeDir).some((f) => /^wayland-\d+$/.test(f));
      if (hasWaylandSock) return 'wayland';
    }
  } catch {}
  return 'x11';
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
      localEngines: normalizeLocalEngineTogglesForProfile(config.localEngines),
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
    const [gpu, agents, ollama, strata, basalt, magnitude, unsloth, gpt4all, rdpPortOpen, vncPortOpen, sshPortOpen, rustdesk, crossdesk, tailscale, telemetry] = await Promise.all([
      detectGpu(),
      detectAllAiClis(),
      getOllamaDetails(config.ollamaUrl),
      getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435').catch(() => ({ available: false, installed: false, models: [], loadedModels: [] })),
      getBasaltDetails(config.basaltUrl || DEFAULT_BASALT_URL).catch(() => ({ available: false, installed: false, models: [], loadedModels: [] })),
      getMagnitudeDetails(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).catch(() => ({ available: false, installed: false, models: [], loadedModels: [] })),
      getUnslothDetails(config.unslothUrl || DEFAULT_UNSLOTH_URL, { unslothConfig: config.localAiConfig?.unsloth }).catch(() => ({ available: false, installed: false, models: [], loadedModels: [] })),
      getGpt4AllDetails(config.gpt4allUrl || DEFAULT_GPT4ALL_URL, { gpt4allConfig: config.localAiConfig?.gpt4all }).catch(() => ({ available: false, installed: false, models: [], loadedModels: [] })),
      checkLocalPortOpen(3389, 350),
      checkLocalPortOpen(5900, 350),
      os.platform() === 'darwin' ? checkLocalPortOpen(22, 350) : Promise.resolve(false),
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

    const macAddresses = Array.from(new Set([
      ...(getPhysicalMacInfo().macAddresses || []),
      ...(Array.isArray(config.selfMacAddresses) ? config.selfMacAddresses : []),
      ...(config.selfMacAddress ? [config.selfMacAddress] : [])
    ].filter(Boolean)));
    const physicalHostId = computePhysicalHostId(macAddresses);
    const sessionType = detectLinuxSessionType();

    const hasNvidiaGpu = /nvidia/i.test(String(gpu?.vendor || gpu?.name || ''));
    const [glass, adminPriv, freerdpBin] = await Promise.all([
      detectGlass({
        lanIp: primaryLan.address,
        tailscaleIp: tailscale?.selfIp || '',
        hasNvidiaGpu
      }).catch(() => ({ installed: false, online: false, port: 8080, url: '', encoder: hasNvidiaGpu ? 'nvenc' : 'software', serviceActive: false })),
      detectAdminPrivileged({ username: getOsUsername() }).catch(() => ({ admin_privileged: false, method: 'none', sudoersInstalled: false, launchDaemonInstalled: false, bootstrapCommand: '' })),
      os.platform() === 'linux' ? findLinuxFreeRdpBin().catch(() => '') : Promise.resolve('native')
    ]);

    const profile = {
      nodeId: config.nodeId,
      nodeName: config.nodeName,
      defaultName: config.defaultNodeName || os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      osUser: getOsUsername(),
      sessionType,
      isWayland: sessionType === 'wayland',
      allow_remote_sync: config?.allow_remote_sync !== false,
      admin_privileged: Boolean(adminPriv?.admin_privileged),
      adminPrivilege: {
        enabled: Boolean(adminPriv?.admin_privileged),
        method: adminPriv?.method || 'none',
        sudoersInstalled: Boolean(adminPriv?.sudoersInstalled),
        launchDaemonInstalled: Boolean(adminPriv?.launchDaemonInstalled),
        bootstrapCommand: adminPriv?.bootstrapCommand || ''
      },
      aiRole: config.aiRole || 'auto',
      preferredLocalEngine: config.preferredLocalEngine || 'auto',
      localEngines: normalizeLocalEngineTogglesForProfile(config.localEngines),
      activeModel,
      agents,
      clis,
      agy: agents.agy || { available: false, version: null },
      rdp: {
        available: rdpPortOpen || (os.platform() === 'darwin' && vncPortOpen),
        clientReady: os.platform() !== 'linux' || Boolean(freerdpBin),
        port: rdpPort,
        rdp3389: rdpPortOpen,
        vnc5900: vncPortOpen,
        username: config?.rdpCredentials?.username || getOsUsername(),
        hasPassword: Boolean(config?.rdpCredentials?.password)
      },
      nativeRemote: os.platform() === 'darwin'
        ? {
            vncAvailable: Boolean(vncPortOpen),
            vncPort: rdpPort,
            sshAvailable: Boolean(sshPortOpen),
            sshPort: 22
          }
        : null,
      glass: {
        installed: Boolean(glass.installed),
        online: Boolean(glass.online),
        port: glass.port || 8080,
        url: glass.url || '',
        encoder: glass.encoder || '',
        serviceActive: Boolean(glass.serviceActive)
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
        direct_endpoint: config?.crossdesk?.direct_endpoint || '',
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
      physicalHostId,
      macAddress: primaryLan.mac || config.selfMacAddress || '',
      macAddresses,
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
      gpus: Array.isArray(gpu?.gpus) ? gpu.gpus : [],
      telemetry,
      disk: telemetry?.disk || null,
      ollama,
      strata,
      basalt,
      magnitude,
      unsloth,
      gpt4all,
      localAiRecommendation: recommendLocalAiEngine({
        platform: os.platform(),
        arch: os.arch(),
        gpu,
        gpus: Array.isArray(gpu?.gpus) ? gpu.gpus : [],
        ram: { totalGb: totalMemGb }
      }),
      localAiConfig: {
        ollama: getEffectiveOllamaRuntimeSettings(config),
        strata: {
          ...(config.localAiConfig?.strata || { gpuIds: '', access: 'lan', port: 11435, extraArgs: '' }),
          idleAutoStopMin: Number(config.strataIdleAutoStopMin || 0)
        },
        basalt: {
          ...(config.localAiConfig?.basalt || { gpuIds: '', access: 'lan', port: 11436, kvCache: 'bf16', extraArgs: '' })
        },
        magnitude: {
          ...(config.localAiConfig?.magnitude || { access: 'local', port: 10100, extraArgs: '' })
        },
        unsloth: {
          ...(config.localAiConfig?.unsloth || { endpointUrl: '', access: 'local', port: 8888, model: '', autoSwitch: true, vramExclusive: true, idleAutoStopMin: 10, extraArgs: '' })
        },
        gpt4all: {
          ...(config.localAiConfig?.gpt4all || { endpointUrl: '', access: 'local', port: 4891, model: '', autoSwitch: true, vramExclusive: true, idleAutoStopMin: 10, extraArgs: '' })
        }
      },
      projects: config.projects || [],
      busy: Boolean(busyState.busy),
      currentTask: busyState.currentTask || null,
      aiScore: (gpu.vramGb || 0) * 10 + (ollama.available ? 50 : 0) + (strata.available ? 50 : 0) + (basalt.available ? 50 : 0) + (magnitude.available ? 50 : 0) + (unsloth.available ? 50 : 0) + (gpt4all.available ? 50 : 0) + Math.min(totalMemGb, 128) * 0.5,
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
