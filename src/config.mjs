import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.TUNLINK_DATA_DIR
  ? path.resolve(process.env.TUNLINK_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const CONFIG_PATH = path.join(DATA_DIR, 'tunlink.config.json');
export const HISTORY_PATH = path.join(DATA_DIR, 'tasks.history.json');
export const FILES_LOG_PATH = path.join(DATA_DIR, 'files.history.json');

export const HTTP_PORT = Number(process.env.TUNLINK_PORT || 48788);
export const DISCOVERY_PORT = Number(process.env.TUNLINK_DISCOVERY_PORT || 48787);

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generatePairPassword() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    if (i === 3) out += '-';
  }
  return out;
}

export function generateNodeId() {
  return `node-${crypto.randomBytes(4).toString('hex')}`;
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

  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      let changed = false;
      if (!parsed.nodeId) { parsed.nodeId = generateNodeId(); changed = true; }
      if (!parsed.nodeName) { parsed.nodeName = process.env.TUNLINK_NODE_NAME || os.hostname(); changed = true; }
      if (!parsed.pairPassword) { parsed.pairPassword = generatePairPassword(); changed = true; }
      if (!parsed.httpPort) { parsed.httpPort = HTTP_PORT; changed = true; }
      if (!parsed.discoveryPort) { parsed.discoveryPort = DISCOVERY_PORT; changed = true; }
      if (!Array.isArray(parsed.projects)) { parsed.projects = []; changed = true; }
      if (!Array.isArray(parsed.manualPeers)) { parsed.manualPeers = []; changed = true; }
      if (!parsed.trustedPeers || typeof parsed.trustedPeers !== 'object' || Array.isArray(parsed.trustedPeers)) {
        parsed.trustedPeers = {};
        changed = true;
      }
      if (!Array.isArray(parsed.blockedPeers)) { parsed.blockedPeers = []; changed = true; }
      if (!parsed.ollamaUrl) { parsed.ollamaUrl = 'http://127.0.0.1:11434'; changed = true; }
      if (!parsed.defaultModel) { parsed.defaultModel = 'qwen3.6'; changed = true; }
      if (!parsed.inboxDir) { parsed.inboxDir = defaultInbox; changed = true; }
      if (typeof parsed.autoUpdate !== 'boolean') { parsed.autoUpdate = true; changed = true; }
      if (!parsed.autoUpdateIntervalMin) { parsed.autoUpdateIntervalMin = 10; changed = true; }
      if ('meshKey' in parsed) { delete parsed.meshKey; changed = true; }

      // Env overrides for multi-instance testing
      if (process.env.TUNLINK_PORT) parsed.httpPort = HTTP_PORT;
      if (process.env.TUNLINK_DISCOVERY_PORT) parsed.discoveryPort = DISCOVERY_PORT;
      if (process.env.TUNLINK_NODE_NAME) parsed.nodeName = process.env.TUNLINK_NODE_NAME;

      ensureDataDir(parsed);
      if (changed) saveConfig(parsed);
      return parsed;
    } catch {
      // fall through to recreate
    }
  }

  const defaultConfig = {
    nodeId: generateNodeId(),
    nodeName: process.env.TUNLINK_NODE_NAME || os.hostname(),
    pairPassword: generatePairPassword(),
    httpPort: HTTP_PORT,
    discoveryPort: DISCOVERY_PORT,
    ollamaUrl: 'http://127.0.0.1:11434',
    defaultModel: 'qwen3.6',
    inboxDir: defaultInbox,
    autoUpdate: true,
    autoUpdateIntervalMin: 10,
    projects: [],
    trustedPeers: {},
    blockedPeers: [],
    manualPeers: []
  };
  ensureDataDir(defaultConfig);
  saveConfig(defaultConfig);
  return defaultConfig;
}

export function saveConfig(config) {
  ensureDataDir(config);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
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
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(items.slice(0, 100), null, 2), 'utf8');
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
  fs.writeFileSync(FILES_LOG_PATH, JSON.stringify(items.slice(0, 200), null, 2), 'utf8');
}
