import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ensureControlAclConfig } from './control-acl.mjs';
import { ensureSwarmState } from './swarm-membership.mjs';
import { ensureSwarmWebPasswordState, createDefaultSwarmWebPasswordState } from './swarm-web-password.mjs';
import { maybeInheritCanonicalData } from './machine-identity.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { cloneAutonomousPreset } from './tunlink-rules.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.TUNLINK_DATA_DIR
  ? path.resolve(process.env.TUNLINK_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const CONFIG_PATH = path.join(DATA_DIR, 'tunlink.config.json');
export const CONFIG_LAST_GOOD_PATH = path.join(DATA_DIR, 'tunlink.config.last-good.json');

// os.userInfo() throws ERR_SYSTEM_ERROR when the process uid has no passwd entry
// (common in containers / service accounts). A missing username must never crash boot.
export function getOsUsername() {
  try {
    return String(os.userInfo().username || '').trim();
  } catch {
    return String(process.env.USER || process.env.LOGNAME || process.env.USERNAME || '').trim();
  }
}
export const HISTORY_PATH = path.join(DATA_DIR, 'tasks.history.json');
export const FILES_LOG_PATH = path.join(DATA_DIR, 'files.history.json');

export const HTTP_PORT = Number(process.env.TUNLINK_PORT || 48788);
export const DISCOVERY_PORT = Number(process.env.TUNLINK_DISCOVERY_PORT || 48787);

export const DEFAULT_LOCAL_AI_CONFIG = Object.freeze({
  ollama: {
    flashAttention: '',
    kvCacheType: '',
    keepAlive: '',
    numParallel: 0,
    maxLoadedModels: 0,
    cudaVisibleDevices: ''
  },
  strata: {
    gpuIds: '',
    access: 'lan',
    port: 11435,
    extraArgs: ''
  },
  basalt: {
    gpuIds: '',
    access: 'lan',
    port: 11436,
    kvCache: 'bf16',
    extraArgs: ''
  },
  magnitude: {
    access: 'local',
    port: 10100,
    extraArgs: ''
  },
  unsloth: {
    endpointUrl: '',
    access: 'local',
    port: 8888,
    model: '',
    autoSwitch: true,
    vramExclusive: true,
    idleAutoStopMin: 10,
    extraArgs: ''
  },
  gpt4all: {
    endpointUrl: '',
    access: 'local',
    port: 4891,
    model: '',
    autoSwitch: true,
    vramExclusive: true,
    idleAutoStopMin: 10,
    extraArgs: ''
  }
});

export const LOCAL_ENGINE_IDS = Object.freeze(['ollama', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all']);

// Per-engine On/Off switches. Only explicit booleans are stored so older
// configs keep their current behaviour until the user flips a switch.
export function normalizeLocalEngineToggles(input = {}) {
  const out = {};
  for (const id of LOCAL_ENGINE_IDS) {
    if (input && typeof input[id] === 'boolean') out[id] = input[id];
  }
  return out;
}

export function sanitizeSafeExtraArgs(rawExtra = '') {
  const tokens = String(rawExtra ?? '')
    .slice(0, 160)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const safe = [];
  let expectValue = false;
  for (const tok of tokens) {
    if (/^--[a-zA-Z0-9][a-zA-Z0-9._:/=-]*$/.test(tok)) {
      safe.push(tok);
      expectValue = !tok.includes('=');
    } else if (/^-[a-zA-Z]$/.test(tok)) {
      safe.push(tok);
      expectValue = true;
    } else if (expectValue && /^[a-zA-Z0-9][a-zA-Z0-9._:/=-]*$/.test(tok)) {
      safe.push(tok);
      expectValue = false;
    } else {
      expectValue = false;
    }
  }
  return safe;
}

export function sanitizeLocalAiConfig(input = {}, base = DEFAULT_LOCAL_AI_CONFIG) {
  const srcOl = (input && typeof input.ollama === 'object' && !Array.isArray(input.ollama))
    ? input.ollama
    : {};
  const baseOl = (base && typeof base.ollama === 'object' && !Array.isArray(base.ollama))
    ? base.ollama
    : DEFAULT_LOCAL_AI_CONFIG.ollama;

  const rawFlash = srcOl.flashAttention !== undefined ? srcOl.flashAttention : baseOl.flashAttention;
  const flashStr = String(rawFlash ?? '').trim();
  const flashAttention = ['1', '0', ''].includes(flashStr)
    ? flashStr
    : (/^true$/i.test(flashStr) ? '1' : (/^false$/i.test(flashStr) ? '0' : ''));

  const rawKv = srcOl.kvCacheType !== undefined ? srcOl.kvCacheType : baseOl.kvCacheType;
  const kvClean = String(rawKv ?? '').trim().toLowerCase();
  const kvCacheType = ['f16', 'q8_0', 'q4_0', ''].includes(kvClean) ? kvClean : '';

  const rawKeep = srcOl.keepAlive !== undefined ? srcOl.keepAlive : baseOl.keepAlive;
  const keepClean = String(rawKeep ?? '').trim();
  const keepAlive = /^(-1|0|\d+[smhd])$/i.test(keepClean) ? keepClean : '';

  const rawPar = srcOl.numParallel !== undefined ? srcOl.numParallel : baseOl.numParallel;
  const numParallelNum = Number(rawPar);
  const numParallel = Number.isFinite(numParallelNum) && numParallelNum >= 0
    ? Math.min(8, Math.round(numParallelNum))
    : 0;

  const rawMaxLoad = srcOl.maxLoadedModels !== undefined ? srcOl.maxLoadedModels : baseOl.maxLoadedModels;
  const maxLoadedNum = Number(rawMaxLoad);
  const maxLoadedModels = Number.isFinite(maxLoadedNum) && maxLoadedNum >= 0
    ? Math.min(4, Math.round(maxLoadedNum))
    : 0;

  const rawCuda = srcOl.cudaVisibleDevices !== undefined ? srcOl.cudaVisibleDevices : baseOl.cudaVisibleDevices;
  const cudaClean = String(rawCuda ?? '').trim().replace(/\s+/g, '');
  const cudaVisibleDevices = (/^\d+(,\d+)*$/.test(cudaClean) || cudaClean === '-1') ? cudaClean : '';

  const srcSt = (input && typeof input.strata === 'object' && !Array.isArray(input.strata))
    ? input.strata
    : {};
  const baseSt = (base && typeof base.strata === 'object' && !Array.isArray(base.strata))
    ? base.strata
    : DEFAULT_LOCAL_AI_CONFIG.strata;

  const rawGpuIds = srcSt.gpuIds !== undefined ? srcSt.gpuIds : baseSt.gpuIds;
  const gpuIdsClean = String(rawGpuIds ?? '').trim().toLowerCase().replace(/\s+/g, '');
  const gpuIds = (gpuIdsClean === 'all' || /^\d+(,\d+)*$/.test(gpuIdsClean)) ? gpuIdsClean : '';

  const rawAccess = srcSt.access !== undefined ? srcSt.access : baseSt.access;
  const accessClean = String(rawAccess ?? 'lan').trim().toLowerCase();
  const access = accessClean === 'local' ? 'local' : 'lan';

  const rawPort = srcSt.port !== undefined ? srcSt.port : baseSt.port;
  const portNum = Math.round(Number(rawPort) || 11435);
  const port = (Number.isFinite(portNum) && portNum >= 1025 && portNum <= 65535 && portNum !== 11434)
    ? portNum
    : 11435;

  const rawExtra = srcSt.extraArgs !== undefined ? srcSt.extraArgs : baseSt.extraArgs;
  const extraArgs = sanitizeSafeExtraArgs(rawExtra).join(' ');

  const srcBa = (input && typeof input.basalt === 'object' && !Array.isArray(input.basalt))
    ? input.basalt
    : {};
  const baseBa = (base && typeof base.basalt === 'object' && !Array.isArray(base.basalt))
    ? base.basalt
    : DEFAULT_LOCAL_AI_CONFIG.basalt;

  const rawBaGpuIds = srcBa.gpuIds !== undefined ? srcBa.gpuIds : baseBa.gpuIds;
  const baGpuIdsClean = String(rawBaGpuIds ?? '').trim().toLowerCase().replace(/\s+/g, '');
  const baGpuIds = (baGpuIdsClean === 'all' || /^\d+(,\d+)*$/.test(baGpuIdsClean)) ? baGpuIdsClean : '';

  const rawBaAccess = srcBa.access !== undefined ? srcBa.access : baseBa.access;
  const baAccessClean = String(rawBaAccess ?? 'lan').trim().toLowerCase();
  const baAccess = baAccessClean === 'local' ? 'local' : 'lan';

  const rawBaPort = srcBa.port !== undefined ? srcBa.port : baseBa.port;
  const baPortNum = Math.round(Number(rawBaPort) || 11436);
  const baPort = (Number.isFinite(baPortNum) && baPortNum >= 1025 && baPortNum <= 65535 && baPortNum !== 11434 && baPortNum !== 11435)
    ? baPortNum
    : 11436;

  const rawBaKv = srcBa.kvCache !== undefined ? srcBa.kvCache : baseBa.kvCache;
  const baKvClean = String(rawBaKv ?? 'bf16').trim().toLowerCase();
  const baKvCache = ['bf16', 'fp8', 'q8', ''].includes(baKvClean) ? baKvClean : 'bf16';

  const rawBaExtra = srcBa.extraArgs !== undefined ? srcBa.extraArgs : baseBa.extraArgs;
  const baExtraArgs = sanitizeSafeExtraArgs(rawBaExtra).join(' ');

  const srcMg = (input && typeof input.magnitude === 'object' && !Array.isArray(input.magnitude))
    ? input.magnitude
    : {};
  const baseMg = (base && typeof base.magnitude === 'object' && !Array.isArray(base.magnitude))
    ? base.magnitude
    : DEFAULT_LOCAL_AI_CONFIG.magnitude;

  const rawMgAccess = srcMg.access !== undefined ? srcMg.access : baseMg.access;
  const mgAccessClean = String(rawMgAccess ?? 'local').trim().toLowerCase();
  const mgAccess = mgAccessClean === 'lan' ? 'lan' : 'local';

  const rawMgPort = srcMg.port !== undefined ? srcMg.port : baseMg.port;
  const mgPortNum = Math.round(Number(rawMgPort) || 10100);
  const mgPort = (Number.isFinite(mgPortNum) && mgPortNum >= 1025 && mgPortNum <= 65535 && ![11434, 11435, 11436].includes(mgPortNum))
    ? mgPortNum
    : 10100;

  const rawMgExtra = srcMg.extraArgs !== undefined ? srcMg.extraArgs : baseMg.extraArgs;
  const mgExtraArgs = sanitizeSafeExtraArgs(rawMgExtra).join(' ');

  const srcUn = (input && typeof input.unsloth === 'object' && !Array.isArray(input.unsloth))
    ? input.unsloth
    : {};
  const baseUn = (base && typeof base.unsloth === 'object' && !Array.isArray(base.unsloth))
    ? base.unsloth
    : DEFAULT_LOCAL_AI_CONFIG.unsloth;

  const rawUnUrl = String(srcUn.endpointUrl !== undefined ? srcUn.endpointUrl : (baseUn.endpointUrl || '')).trim();
  let unEndpointUrl = '';
  if (rawUnUrl) {
    try {
      const normalized = normalizeEndpointUrl(rawUnUrl, 8888);
      if (/^https?:\/\//i.test(normalized)) unEndpointUrl = normalized.slice(0, 240);
    } catch {}
  }

  const rawUnAccess = srcUn.access !== undefined ? srcUn.access : baseUn.access;
  const unAccess = String(rawUnAccess ?? 'local').trim().toLowerCase() === 'lan' ? 'lan' : 'local';

  const rawUnPort = srcUn.port !== undefined ? srcUn.port : baseUn.port;
  const unPortNum = Math.round(Number(rawUnPort) || 8888);
  const unPort = (Number.isFinite(unPortNum) && unPortNum >= 1025 && unPortNum <= 65535 && ![11434, 11435, 11436, 10100].includes(unPortNum))
    ? unPortNum
    : 8888;

  const unModel = String(srcUn.model !== undefined ? srcUn.model : (baseUn.model || '')).trim().slice(0, 120);
  const unAutoSwitch = srcUn.autoSwitch !== undefined ? Boolean(srcUn.autoSwitch) : (baseUn.autoSwitch !== false);
  const unVramExclusive = srcUn.vramExclusive !== undefined ? Boolean(srcUn.vramExclusive) : (baseUn.vramExclusive !== false);
  const rawUnIdle = srcUn.idleAutoStopMin !== undefined ? srcUn.idleAutoStopMin : (baseUn.idleAutoStopMin ?? 10);
  const unIdleNum = Number(rawUnIdle);
  const unIdleAutoStopMin = Number.isFinite(unIdleNum) ? Math.max(0, Math.min(240, Math.round(unIdleNum))) : 10;
  const rawUnExtra = srcUn.extraArgs !== undefined ? srcUn.extraArgs : baseUn.extraArgs;
  const unExtraArgs = sanitizeSafeExtraArgs(rawUnExtra).join(' ');

  const srcG4 = (input && typeof input.gpt4all === 'object' && !Array.isArray(input.gpt4all))
    ? input.gpt4all
    : {};
  const baseG4 = (base && typeof base.gpt4all === 'object' && !Array.isArray(base.gpt4all))
    ? base.gpt4all
    : DEFAULT_LOCAL_AI_CONFIG.gpt4all;

  const rawG4Url = String(srcG4.endpointUrl !== undefined ? srcG4.endpointUrl : (baseG4.endpointUrl || '')).trim();
  let g4EndpointUrl = '';
  if (rawG4Url) {
    try {
      const normalized = normalizeEndpointUrl(rawG4Url, 4891);
      if (/^https?:\/\//i.test(normalized)) g4EndpointUrl = normalized.slice(0, 240);
    } catch {}
  }

  const rawG4Access = srcG4.access !== undefined ? srcG4.access : baseG4.access;
  const g4Access = String(rawG4Access ?? 'local').trim().toLowerCase() === 'lan' ? 'lan' : 'local';

  const rawG4Port = srcG4.port !== undefined ? srcG4.port : baseG4.port;
  const g4PortNum = Math.round(Number(rawG4Port) || 4891);
  const g4Port = (Number.isFinite(g4PortNum) && g4PortNum >= 1025 && g4PortNum <= 65535 && ![11434, 11435, 11436, 10100, 8888, 48788].includes(g4PortNum))
    ? g4PortNum
    : 4891;

  const g4Model = String(srcG4.model !== undefined ? srcG4.model : (baseG4.model || '')).trim().slice(0, 120);
  const g4AutoSwitch = srcG4.autoSwitch !== undefined ? Boolean(srcG4.autoSwitch) : (baseG4.autoSwitch !== false);
  const g4VramExclusive = srcG4.vramExclusive !== undefined ? Boolean(srcG4.vramExclusive) : (baseG4.vramExclusive !== false);
  const rawG4Idle = srcG4.idleAutoStopMin !== undefined ? srcG4.idleAutoStopMin : (baseG4.idleAutoStopMin ?? 10);
  const g4IdleNum = Number(rawG4Idle);
  const g4IdleAutoStopMin = Number.isFinite(g4IdleNum) ? Math.max(0, Math.min(240, Math.round(g4IdleNum))) : 10;
  const rawG4Extra = srcG4.extraArgs !== undefined ? srcG4.extraArgs : baseG4.extraArgs;
  const g4ExtraArgs = sanitizeSafeExtraArgs(rawG4Extra).join(' ');

  return {
    ollama: {
      flashAttention,
      kvCacheType,
      keepAlive,
      numParallel,
      maxLoadedModels,
      cudaVisibleDevices
    },
    strata: {
      gpuIds,
      access,
      port,
      extraArgs
    },
    basalt: {
      gpuIds: baGpuIds,
      access: baAccess,
      port: baPort,
      kvCache: baKvCache,
      extraArgs: baExtraArgs
    },
    magnitude: {
      access: mgAccess,
      port: mgPort,
      extraArgs: mgExtraArgs
    },
    unsloth: {
      endpointUrl: unEndpointUrl,
      access: unAccess,
      port: unPort,
      model: unModel,
      autoSwitch: unAutoSwitch,
      vramExclusive: unVramExclusive,
      idleAutoStopMin: unIdleAutoStopMin,
      extraArgs: unExtraArgs
    },
    gpt4all: {
      endpointUrl: g4EndpointUrl,
      access: g4Access,
      port: g4Port,
      model: g4Model,
      autoSwitch: g4AutoSwitch,
      vramExclusive: g4VramExclusive,
      idleAutoStopMin: g4IdleAutoStopMin,
      extraArgs: g4ExtraArgs
    }
  };
}

export function generatePairPassword() {
  // Numeric-only 6-digit pairing code (XXX-XXX) for effortless virtual keypad & touch input
  const a = crypto.randomInt(100, 1000);
  const b = crypto.randomInt(100, 1000);
  return `${a}-${b}`;
}

export function formatNumericPairCode(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length === 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  if (digits.length === 8) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return digits;
}

export function generateMobilePin() {
  const num = crypto.randomInt(100000, 999999);
  return String(num);
}

export function generateNodeId() {
  return `node-${crypto.randomBytes(4).toString('hex')}`;
}

export function normalizeEndpointUrl(raw, defaultPort = HTTP_PORT) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) {
    const isBareIpOrLocal =
      /^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(s) ||
      /^\[[0-9a-f:]+\](:\d+)?(\/.*)?$/i.test(s);
    if (isBareIpOrLocal) {
      const slashIdx = s.indexOf('/');
      const hostPart = slashIdx >= 0 ? s.slice(0, slashIdx) : s;
      const pathPart = slashIdx >= 0 ? s.slice(slashIdx) : '';
      const hostWithPort = /:\d+$/.test(hostPart) ? hostPart : `${hostPart}:${defaultPort}`;
      s = `http://${hostWithPort}${pathPart}`;
    } else {
      s = `https://${s}`;
    }
  }
  const parsed = new URL(s);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;
}

export function isPrivateLanUrl(urlStr) {
  try {
    const { hostname } = new URL(urlStr);
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
    if (/^10\./.test(hostname)) return true;
    if (/^192\.168\./.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)) return true;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(hostname)) return true; // Tailscale CGNAT
    return false;
  } catch {
    return false;
  }
}

export function ensureDataDir(config) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const inboxDir = config?.inboxDir || path.join(DATA_DIR, 'inbox');
  if (!fs.existsSync(inboxDir)) {
    fs.mkdirSync(inboxDir, { recursive: true });
  }
}

export function loadConfig() {
  ensureDataDir();
  const defaultInbox = path.join(DATA_DIR, 'inbox');

  if (!fs.existsSync(CONFIG_PATH)) {
    try {
      const inh = maybeInheritCanonicalData({ dataDir: DATA_DIR, rootDir: ROOT_DIR });
      if (inh?.inherited) {
        console.log(`[TunLink Identity] Đã kế thừa dữ liệu gốc (${inh.nodeId}) từ "${inh.fromDataDir}" sang "${DATA_DIR}".`);
      }
    } catch {}
  }

  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const rawJson = fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(rawJson);
      let changed = false;
      if (!parsed.nodeId) { parsed.nodeId = generateNodeId(); changed = true; }
      if (!parsed.nodeName) { parsed.nodeName = process.env.TUNLINK_NODE_NAME || os.hostname(); changed = true; }
      if (!parsed.pairPassword || !/^\d[\d\s-]*\d$/.test(String(parsed.pairPassword).trim())) {
        parsed.pairPassword = generatePairPassword();
        changed = true;
      }
      if (!parsed.httpPort) { parsed.httpPort = HTTP_PORT; changed = true; }
      if (!parsed.discoveryPort) { parsed.discoveryPort = DISCOVERY_PORT; changed = true; }
      if (!Number.isInteger(parsed.nasMeshPort) || parsed.nasMeshPort <= 0 || parsed.nasMeshPort > 65535) {
        parsed.nasMeshPort = 48790;
        changed = true;
      }
      if (typeof parsed.nasMeshBindAll !== 'boolean') { parsed.nasMeshBindAll = false; changed = true; }
      if (typeof parsed.nasMeshEnabled !== 'boolean') { parsed.nasMeshEnabled = true; changed = true; }
      if (!parsed.meshProvider) { parsed.meshProvider = 'tailscale'; changed = true; }
      if (!Array.isArray(parsed.projects)) { parsed.projects = []; changed = true; }
      if (!Array.isArray(parsed.manualPeers)) { parsed.manualPeers = []; changed = true; }
      if (!parsed.trustedPeers || typeof parsed.trustedPeers !== 'object' || Array.isArray(parsed.trustedPeers)) {
        parsed.trustedPeers = {};
        changed = true;
      }
      if (!Array.isArray(parsed.blockedPeers)) { parsed.blockedPeers = []; changed = true; }
      if (!parsed.ollamaUrl) { parsed.ollamaUrl = 'http://127.0.0.1:11434'; changed = true; }
      if (!parsed.basaltUrl) { parsed.basaltUrl = 'http://127.0.0.1:11436'; changed = true; }
      if (!parsed.magnitudeUrl) { parsed.magnitudeUrl = 'http://127.0.0.1:10100'; changed = true; }
      if (!parsed.unslothUrl) { parsed.unslothUrl = 'http://127.0.0.1:8888'; changed = true; }
      if (!parsed.gpt4allUrl) { parsed.gpt4allUrl = 'http://127.0.0.1:4891'; changed = true; }
      if (!parsed.defaultModel) { parsed.defaultModel = 'qwen3.6'; changed = true; }
      if (!parsed.activeModel) { parsed.activeModel = parsed.defaultModel || ''; changed = true; }
      if (typeof parsed.ollamaNumCtx !== 'number' || !Number.isFinite(parsed.ollamaNumCtx) || parsed.ollamaNumCtx < 0) {
        parsed.ollamaNumCtx = 0; // 0 = Auto (matches loaded Ollama context_length without triggering model reload)
        changed = true;
      }
      if (typeof parsed.chatContextMessages !== 'number' || !Number.isFinite(parsed.chatContextMessages) || parsed.chatContextMessages < 2) {
        parsed.chatContextMessages = 32;
        changed = true;
      }
      if (typeof parsed.nodeName !== 'string' || !parsed.nodeName.trim()) {
        parsed.nodeName = os.hostname();
        changed = true;
      }
      if (typeof parsed.defaultNodeName !== 'string' || !parsed.defaultNodeName.trim()) {
        parsed.defaultNodeName = os.hostname();
        changed = true;
      }
      if (typeof parsed.autoModelSwitch !== 'boolean') { parsed.autoModelSwitch = true; changed = true; }
      if (typeof parsed.memoryAutoInject !== 'boolean') { parsed.memoryAutoInject = true; changed = true; }
      if (!Number.isFinite(Number(parsed.memoryInjectMaxTokens)) || Number(parsed.memoryInjectMaxTokens) <= 0) {
        parsed.memoryInjectMaxTokens = Number(process.env.MEMORY_INJECT_MAX_TOKENS || 600);
        changed = true;
      }
      {
        const preset = cloneAutonomousPreset();
        for (const key of ['localRuntimeSwitcher', 'modelTierStorage', 'taskLease', 'postTaskEvolution', 'tunlinkConstitution']) {
          if (!parsed[key] || typeof parsed[key] !== 'object' || Array.isArray(parsed[key])) {
            parsed[key] = preset[key];
            changed = true;
          } else {
            for (const [subKey, subVal] of Object.entries(preset[key])) {
              if (parsed[key][subKey] === undefined) {
                parsed[key][subKey] = subVal;
                changed = true;
              }
            }
          }
        }
      }
      if (typeof parsed.aiRole !== 'string') { parsed.aiRole = 'auto'; changed = true; }
      if (!parsed.mobilePin) { parsed.mobilePin = generateMobilePin(); changed = true; }
      if (!parsed.mobileSecret) { parsed.mobileSecret = crypto.randomBytes(32).toString('hex'); changed = true; }
      if (!parsed.leadAi || typeof parsed.leadAi !== 'object') {
        parsed.leadAi = { nodeId: parsed.nodeId, engine: 'local-ai', model: parsed.activeModel || parsed.defaultModel || '' };
        changed = true;
      }
      if (!parsed.inboxDir) { parsed.inboxDir = defaultInbox; changed = true; }
      if (typeof parsed.autoUpdate !== 'boolean') { parsed.autoUpdate = true; changed = true; }
      if (!parsed.autoUpdateIntervalMin) { parsed.autoUpdateIntervalMin = 10; changed = true; }
      if (typeof parsed.autoPush !== 'boolean') { parsed.autoPush = false; changed = true; }
      if (!parsed.autoPushDebounceSec) { parsed.autoPushDebounceSec = 25; changed = true; }
      if (typeof parsed.autoPushRepoDir !== 'string') { parsed.autoPushRepoDir = ''; changed = true; }
      if (typeof parsed.clipboardSync !== 'boolean') { parsed.clipboardSync = false; changed = true; }
      if (!parsed.rdpCredentials || typeof parsed.rdpCredentials !== 'object') {
        parsed.rdpCredentials = { username: getOsUsername(), password: '', port: os.platform() === 'darwin' ? 5900 : 3389 };
        changed = true;
      }
      if (!parsed.rustdesk || typeof parsed.rustdesk !== 'object') {
        parsed.rustdesk = { id: '', password: '' };
        changed = true;
      }
      if (!parsed.crossdesk || typeof parsed.crossdesk !== 'object') {
        parsed.crossdesk = {
          id: '',
          password: '',
          directPort: 52888,
          direct_endpoint: '',
          serverHost: '',
          serverPort: 9099,
          webUrl: 'https://web.crossdesk.cn/'
        };
        changed = true;
      } else {
        if (typeof parsed.crossdesk.id !== 'string') { parsed.crossdesk.id = ''; changed = true; }
        if (typeof parsed.crossdesk.password !== 'string') { parsed.crossdesk.password = ''; changed = true; }
        if (typeof parsed.crossdesk.direct_endpoint !== 'string') { parsed.crossdesk.direct_endpoint = ''; changed = true; }
        if (!Number.isFinite(Number(parsed.crossdesk.directPort)) || Number(parsed.crossdesk.directPort) < 1) {
          parsed.crossdesk.directPort = 52888;
          changed = true;
        }
        if (typeof parsed.crossdesk.serverHost !== 'string') { parsed.crossdesk.serverHost = ''; changed = true; }
        if (!Number.isFinite(Number(parsed.crossdesk.serverPort)) || Number(parsed.crossdesk.serverPort) < 1) {
          parsed.crossdesk.serverPort = 9099;
          changed = true;
        }
        if (typeof parsed.crossdesk.webUrl !== 'string' || !parsed.crossdesk.webUrl.trim()) {
          parsed.crossdesk.webUrl = 'https://web.crossdesk.cn/';
          changed = true;
        }
      }
      if (typeof parsed.allow_remote_sync !== 'boolean') { parsed.allow_remote_sync = true; changed = true; }
      if (!parsed.imageEngine || typeof parsed.imageEngine !== 'object' || Array.isArray(parsed.imageEngine)) {
        parsed.imageEngine = {
          enabled: true,
          installDir: '',
          modelDir: '',
          port: 8188,
          bindHost: '0.0.0.0',
          gpuDevice: 'auto',
          activePreset: 'z-image-turbo-int8',
          autoEvictOllama: true
        };
        changed = true;
      } else {
        if (typeof parsed.imageEngine.enabled !== 'boolean') { parsed.imageEngine.enabled = true; changed = true; }
        if (typeof parsed.imageEngine.installDir !== 'string') { parsed.imageEngine.installDir = ''; changed = true; }
        if (typeof parsed.imageEngine.modelDir !== 'string') { parsed.imageEngine.modelDir = ''; changed = true; }
        if (!Number.isInteger(Number(parsed.imageEngine.port)) || Number(parsed.imageEngine.port) < 1025 || Number(parsed.imageEngine.port) > 65535) {
          parsed.imageEngine.port = 8188;
          changed = true;
        }
        if (typeof parsed.imageEngine.bindHost !== 'string' || !parsed.imageEngine.bindHost.trim()) {
          parsed.imageEngine.bindHost = '0.0.0.0';
          changed = true;
        }
        if (typeof parsed.imageEngine.gpuDevice !== 'string' || !parsed.imageEngine.gpuDevice.trim()) {
          parsed.imageEngine.gpuDevice = 'auto';
          changed = true;
        }
        if (typeof parsed.imageEngine.activePreset !== 'string' || !parsed.imageEngine.activePreset.trim()) {
          parsed.imageEngine.activePreset = 'z-image-turbo-int8';
          changed = true;
        }
        if (typeof parsed.imageEngine.autoEvictOllama !== 'boolean') {
          parsed.imageEngine.autoEvictOllama = true;
          changed = true;
        }
      }
      if (typeof parsed.swarmSecret !== 'string' || !/^[a-fA-F0-9]{64}$/.test(parsed.swarmSecret)) {
        parsed.swarmSecret = crypto.randomBytes(32).toString('hex');
        changed = true;
      }
      if (!parsed.remoteProvisionState || typeof parsed.remoteProvisionState !== 'object' || Array.isArray(parsed.remoteProvisionState)) {
        parsed.remoteProvisionState = { provisionedAt: null, lastRotatedAt: null };
        changed = true;
      } else {
        if (parsed.remoteProvisionState.provisionedAt === undefined) { parsed.remoteProvisionState.provisionedAt = null; changed = true; }
        if (parsed.remoteProvisionState.lastRotatedAt === undefined) { parsed.remoteProvisionState.lastRotatedAt = null; changed = true; }
      }
      if (typeof parsed.publicUrl !== 'string') { parsed.publicUrl = ''; changed = true; }
      if (typeof parsed.tunnelMode !== 'string') { parsed.tunnelMode = 'manual'; changed = true; } // manual | named | config | quick
      if (typeof parsed.cfTunnelToken !== 'string') { parsed.cfTunnelToken = ''; changed = true; }
      if (typeof parsed.cfTunnelName !== 'string') { parsed.cfTunnelName = ''; changed = true; }
      if (typeof parsed.cfTunnelConfig !== 'string') { parsed.cfTunnelConfig = ''; changed = true; }
      if (!parsed.nodeSlots || typeof parsed.nodeSlots !== 'object' || Array.isArray(parsed.nodeSlots)) {
        parsed.nodeSlots = {};
        changed = true;
      }
      if (typeof parsed.activeSwarmId !== 'string') {
        parsed.activeSwarmId = '';
        changed = true;
      }
      if (typeof parsed.swarms !== 'object' || !parsed.swarms || Array.isArray(parsed.swarms)) {
        parsed.swarms = {};
        changed = true;
      }
      if (typeof parsed.enableLanBroadcast !== 'boolean') {
        parsed.enableLanBroadcast = false;
        changed = true;
      }
      if (!parsed.browserRouter || typeof parsed.browserRouter !== 'object' || Array.isArray(parsed.browserRouter)) {
        parsed.browserRouter = {
          enabled: true,
          profileDir: path.join(os.homedir(), '.tunlink', 'browser-profile'),
          mcpBindHost: '127.0.0.1',
          mcpPort: 48791,
          mcpStandaloneEnabled: false,
          obscuraBin: '',
          autoEscalate: true,
          defaultConcurrency: 4,
          testAppAllowlist: ['http://127.0.0.1:48788', 'http://localhost:48788']
        };
        changed = true;
      } else {
        if (typeof parsed.browserRouter.enabled !== 'boolean') { parsed.browserRouter.enabled = true; changed = true; }
        if (typeof parsed.browserRouter.profileDir !== 'string' || !parsed.browserRouter.profileDir.trim()) {
          parsed.browserRouter.profileDir = path.join(os.homedir(), '.tunlink', 'browser-profile');
          changed = true;
        }
        if (typeof parsed.browserRouter.mcpBindHost !== 'string' || !parsed.browserRouter.mcpBindHost.trim()) {
          parsed.browserRouter.mcpBindHost = '127.0.0.1';
          changed = true;
        }
        if (!Number.isInteger(parsed.browserRouter.mcpPort) || parsed.browserRouter.mcpPort <= 0 || parsed.browserRouter.mcpPort > 65535) {
          parsed.browserRouter.mcpPort = 48791;
          changed = true;
        }
        if (typeof parsed.browserRouter.mcpStandaloneEnabled !== 'boolean') { parsed.browserRouter.mcpStandaloneEnabled = false; changed = true; }
        if (typeof parsed.browserRouter.obscuraBin !== 'string') { parsed.browserRouter.obscuraBin = ''; changed = true; }
        if (typeof parsed.browserRouter.autoEscalate !== 'boolean') { parsed.browserRouter.autoEscalate = true; changed = true; }
        if (!Number.isInteger(parsed.browserRouter.defaultConcurrency) || parsed.browserRouter.defaultConcurrency < 1 || parsed.browserRouter.defaultConcurrency > 12) {
          parsed.browserRouter.defaultConcurrency = 4;
          changed = true;
        }
        if (!Array.isArray(parsed.browserRouter.testAppAllowlist)) {
          parsed.browserRouter.testAppAllowlist = ['http://127.0.0.1:48788', 'http://localhost:48788'];
          changed = true;
        }
      }
      if (!parsed.logRetention || typeof parsed.logRetention !== 'object') {
        parsed.logRetention = { enabled: false, days: 14, lastCleanupAt: null };
        changed = true;
      } else {
        const validDays = [7, 14, 30];
        if (!validDays.includes(Number(parsed.logRetention.days))) {
          parsed.logRetention.days = 14;
          changed = true;
        }
        if (typeof parsed.logRetention.enabled !== 'boolean') {
          parsed.logRetention.enabled = false;
          changed = true;
        }
      }
      if (!Array.isArray(parsed.sidebarModules) && parsed.sidebarModules !== null) {
        parsed.sidebarModules = null;
        changed = true;
      }
      if (!['auto', 'ollama', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all', 'none', 'parallel'].includes(String(parsed.preferredLocalEngine || '').trim().toLowerCase())) {
        parsed.preferredLocalEngine = 'auto';
        changed = true;
      } else {
        parsed.preferredLocalEngine = String(parsed.preferredLocalEngine).trim().toLowerCase();
      }
      const normalizedLocalEngines = normalizeLocalEngineToggles(parsed.localEngines);
      if (JSON.stringify(parsed.localEngines || {}) !== JSON.stringify(normalizedLocalEngines)) {
        parsed.localEngines = normalizedLocalEngines;
        changed = true;
      }
      if (typeof parsed.parallelLocalEngines !== 'boolean') {
        parsed.parallelLocalEngines = true;
        changed = true;
      }
      if (typeof parsed.strataIdleAutoStopMin !== 'number' || !Number.isFinite(parsed.strataIdleAutoStopMin) || parsed.strataIdleAutoStopMin < 0) {
        parsed.strataIdleAutoStopMin = 0;
        changed = true;
      }
      const normalizedLocalAi = sanitizeLocalAiConfig(parsed.localAiConfig);
      if (JSON.stringify(parsed.localAiConfig || null) !== JSON.stringify(normalizedLocalAi)) {
        parsed.localAiConfig = normalizedLocalAi;
        changed = true;
      }
      if ('meshKey' in parsed) { delete parsed.meshKey; changed = true; }

      // Migrate trustedPeers to include lanUrl / remoteUrl fields
      for (const peer of Object.values(parsed.trustedPeers)) {
        if (!peer.lanUrl && peer.lanIp) {
          peer.lanUrl = `http://${peer.lanIp}:${peer.httpPort || 48788}`;
          changed = true;
        }
        if (typeof peer.remoteUrl !== 'string') {
          peer.remoteUrl = '';
          changed = true;
        }
      }

      if (ensureSwarmState(parsed)) changed = true;
      if (ensureControlAclConfig(parsed)) changed = true;
      if (ensureSwarmWebPasswordState(parsed).changed) changed = true;

      if (process.env.TUNLINK_PORT) parsed.httpPort = HTTP_PORT;
      if (process.env.TUNLINK_DISCOVERY_PORT) parsed.discoveryPort = DISCOVERY_PORT;
      if (process.env.TUNLINK_NODE_NAME) parsed.nodeName = process.env.TUNLINK_NODE_NAME;
      if (process.env.TUNLINK_PUBLIC_URL) parsed.publicUrl = normalizeEndpointUrl(process.env.TUNLINK_PUBLIC_URL);

      ensureDataDir(parsed);
      if (changed) saveConfig(parsed);
      return parsed;
    } catch (err) {
      // Preserve corrupted file as .bak before falling back to defaults!
      try {
        fs.copyFileSync(CONFIG_PATH, `${CONFIG_PATH}.corrupt-${Date.now()}.bak`);
      } catch {}
      // Attempt recovery from rolling last-good snapshot before generating blank defaults.
      try {
        if (fs.existsSync(CONFIG_LAST_GOOD_PATH)) {
          const recRaw = fs.readFileSync(CONFIG_LAST_GOOD_PATH, 'utf8').replace(/^\uFEFF/, '');
          const rec = JSON.parse(recRaw);
          if (rec && typeof rec === 'object' && rec.nodeId) {
            safeAtomicWriteJsonFile(CONFIG_PATH, JSON.stringify(rec, null, 2));
            console.warn(`[TunLink Config] Recovered config from ${CONFIG_LAST_GOOD_PATH} (${rec.nodeId}, ${Object.keys(rec.trustedPeers || {}).length} peers).`);
            ensureSwarmState(rec);
            ensureControlAclConfig(rec);
            ensureDataDir(rec);
            return rec;
          }
        }
      } catch {}
    }
  }

  const initialPin = generatePairPassword();
  const defaultConfig = {
    nodeId: generateNodeId(),
    nodeName: process.env.TUNLINK_NODE_NAME || os.hostname(),
    defaultNodeName: os.hostname(),
    pairPassword: initialPin,
    controlPin: initialPin,
    controlAllowedPeers: {},
    controlAclInitialized: true,
    swarmWebPassword: createDefaultSwarmWebPasswordState(),
    httpPort: HTTP_PORT,
    discoveryPort: DISCOVERY_PORT,
    nasMeshPort: 48790,
    nasMeshBindAll: false,
    nasMeshEnabled: true,
    meshProvider: 'tailscale',
    ollamaUrl: 'http://127.0.0.1:11434',
    basaltUrl: 'http://127.0.0.1:11436',
    magnitudeUrl: 'http://127.0.0.1:10100',
    unslothUrl: 'http://127.0.0.1:8888',
    gpt4allUrl: 'http://127.0.0.1:4891',
    defaultModel: 'qwen3.6',
    activeModel: 'qwen3.6',
    ollamaNumCtx: 0,
    chatContextMessages: 32,
    aiRole: 'auto',
    preferredLocalEngine: 'auto',
    localEngines: {},
    parallelLocalEngines: true,
    strataIdleAutoStopMin: 10,
    autoModelSwitch: true,
    memoryAutoInject: true,
    memoryInjectMaxTokens: Number(process.env.MEMORY_INJECT_MAX_TOKENS || 600),
    localRuntimeSwitcher: cloneAutonomousPreset().localRuntimeSwitcher,
    modelTierStorage: cloneAutonomousPreset().modelTierStorage,
    taskLease: cloneAutonomousPreset().taskLease,
    postTaskEvolution: cloneAutonomousPreset().postTaskEvolution,
    tunlinkConstitution: cloneAutonomousPreset().tunlinkConstitution,
    localAiConfig: sanitizeLocalAiConfig({}),
    mobilePin: generateMobilePin(),
    mobileSecret: crypto.randomBytes(32).toString('hex'),
    leadAi: { nodeId: '', engine: 'local-ai', model: '' },
    inboxDir: defaultInbox,
    autoUpdate: true,
    autoUpdateIntervalMin: 10,
    autoPush: false,
    autoPushDebounceSec: 25,
    autoPushRepoDir: '',
    clipboardSync: false,
    rdpCredentials: { username: getOsUsername(), password: '', port: os.platform() === 'darwin' ? 5900 : 3389 },
    rustdesk: { id: '', password: '' },
    crossdesk: { id: '', password: '', directPort: 52888, direct_endpoint: '', serverHost: '', serverPort: 9099, webUrl: 'https://web.crossdesk.cn/' },
    allow_remote_sync: true,
    imageEngine: {
      enabled: true,
      installDir: '',
      modelDir: '',
      port: 8188,
      bindHost: '0.0.0.0',
      gpuDevice: 'auto',
      activePreset: 'z-image-turbo-int8',
      autoEvictOllama: true
    },
    swarmSecret: crypto.randomBytes(32).toString('hex'),
    remoteProvisionState: { provisionedAt: null, lastRotatedAt: null },
    publicUrl: process.env.TUNLINK_PUBLIC_URL ? normalizeEndpointUrl(process.env.TUNLINK_PUBLIC_URL) : '',
    tunnelMode: 'manual',
    cfTunnelToken: '',
    cfTunnelName: '',
    cfTunnelConfig: '',
    nodeSlots: {},
    activeSwarmId: '',
    swarms: {},
    enableLanBroadcast: false,
    browserRouter: {
      enabled: true,
      profileDir: path.join(os.homedir(), '.tunlink', 'browser-profile'),
      mcpBindHost: '127.0.0.1',
      mcpPort: 48791,
      mcpStandaloneEnabled: false,
      obscuraBin: '',
      autoEscalate: true,
      defaultConcurrency: 4,
      testAppAllowlist: ['http://127.0.0.1:48788', 'http://localhost:48788']
    },
    logRetention: { enabled: false, days: 14, lastCleanupAt: null },
    sidebarModules: null,
    projects: [],
    trustedPeers: {},
    blockedPeers: [],
    manualPeers: []
  };
  ensureSwarmState(defaultConfig);
  ensureDataDir(defaultConfig);
  saveConfig(defaultConfig);
  return defaultConfig;
}

/**
 * ENOSPC-safe atomic JSON writer.
 * NEVER truncates or overwrites `targetPath` in place when writing the temp file fails
 * (e.g. ENOSPC / disk full). Only replaces `targetPath` after the full temp file is verified.
 * Optionally maintains a rolling `lastGoodPath` backup (refusing to overwrite a populated
 * backup with a blank crash-reset config when `shouldUpdateLastGood` returns false).
 */
export function safeAtomicWriteJsonFile(targetPath, payload, {
  mode,
  lastGoodPath = '',
  shouldUpdateLastGood = null,
  fsImpl = fs
} = {}) {
  const target = path.resolve(String(targetPath));
  const data = String(payload ?? '');
  const expectedBytes = Buffer.byteLength(data, 'utf8');
  const tmpPath = `${target}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const writeOpts = mode !== undefined ? { encoding: 'utf8', mode } : 'utf8';

  try {
    fsImpl.mkdirSync(path.dirname(target), { recursive: true });
    fsImpl.writeFileSync(tmpPath, data, writeOpts);
    const writtenStat = fsImpl.statSync(tmpPath);
    if (writtenStat.size !== expectedBytes) {
      throw new Error(`SHORT_WRITE: expected ${expectedBytes} bytes, wrote ${writtenStat.size}`);
    }
  } catch (err) {
    try { if (fsImpl.existsSync(tmpPath)) fsImpl.unlinkSync(tmpPath); } catch {}
    throw err;
  }

  try {
    fsImpl.renameSync(tmpPath, target);
  } catch (renameErr) {
    const code = renameErr?.code || '';
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EACCES') {
      // Temp file is already verified complete; copy instead of truncating blindly on rename quirks.
      try {
        fsImpl.copyFileSync(tmpPath, target);
        if (mode !== undefined) {
          try { fsImpl.chmodSync(target, mode); } catch {}
        }
      } finally {
        try { if (fsImpl.existsSync(tmpPath)) fsImpl.unlinkSync(tmpPath); } catch {}
      }
    } else {
      try { if (fsImpl.existsSync(tmpPath)) fsImpl.unlinkSync(tmpPath); } catch {}
      throw renameErr;
    }
  }

  if (lastGoodPath) {
    try {
      const updateBackup = typeof shouldUpdateLastGood === 'function'
        ? Boolean(shouldUpdateLastGood(lastGoodPath))
        : true;
      if (updateBackup) {
        const bakTarget = path.resolve(String(lastGoodPath));
        const bakTmp = `${bakTarget}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        try {
          fsImpl.writeFileSync(bakTmp, data, writeOpts);
          if (fsImpl.statSync(bakTmp).size === expectedBytes) {
            fsImpl.renameSync(bakTmp, bakTarget);
          } else {
            try { fsImpl.unlinkSync(bakTmp); } catch {}
          }
        } catch {
          try { if (fsImpl.existsSync(bakTmp)) fsImpl.unlinkSync(bakTmp); } catch {}
        }
      }
    } catch {}
  }

  return target;
}

export function saveConfig(config) {
  ensureDataDir(config);
  const payload = JSON.stringify(config, null, 2);
  const nextPeerCount = Object.keys(config?.trustedPeers || {}).length;
  try {
    safeAtomicWriteJsonFile(CONFIG_PATH, payload, {
      lastGoodPath: CONFIG_LAST_GOOD_PATH,
      shouldUpdateLastGood: (bakPath) => {
        if (nextPeerCount > 0 || !fs.existsSync(bakPath)) return true;
        try {
          const prevBak = JSON.parse(fs.readFileSync(bakPath, 'utf8'));
          const prevPeerCount = Object.keys(prevBak?.trustedPeers || {}).length;
          return prevPeerCount === 0;
        } catch {
          return true;
        }
      }
    });
  } catch (err) {
    console.error(`[TunLink Config] saveConfig failed (existing config preserved): ${err?.message || err}`);
  }
}

export function loadHistory() {
  ensureDataDir();
  if (!fs.existsSync(HISTORY_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
  } catch {
    return [];
  }
}

export function saveHistory(items) {
  ensureDataDir();
  atomicWriteFileSync(HISTORY_PATH, JSON.stringify(items.slice(0, 100), null, 2), 'utf8');
}

export function loadFilesLog() {
  ensureDataDir();
  if (!fs.existsSync(FILES_LOG_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(FILES_LOG_PATH, 'utf8'));
  } catch {
    return [];
  }
}

export function saveFilesLog(items) {
  ensureDataDir();
  atomicWriteFileSync(FILES_LOG_PATH, JSON.stringify(items.slice(0, 200), null, 2), 'utf8');
}
