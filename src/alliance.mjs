import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  ALLIANCE_CHAIN_ID,
  WELCOME_GRANT_TOKENS,
  MIN_JOB_TOKENS,
  DEFAULT_BLOCK_DIFFICULTY,
  GRANT_POW_DIFFICULTY,
  AllianceBlockchain,
  canonicalJson,
  sha256Hex,
  deriveWalletAddress,
  signPayload,
  verifyPayloadSignature,
  calculateComputeCost
} from './alliance-blockchain.mjs';
import {
  OFFICIAL_REPO_URL,
  OfficialAttestationVerifier,
  compareSemver
} from './alliance-attestation.mjs';
import { guardBoundaryPayload } from './runtime/index.mjs';

export const ALLIANCE_STATE_FILENAME = 'swarm-alliance.state.json';

/**
 * Strip any base64 media payloads, internal `/api/chat/attachments/` URLs, or `file://` URIs
 * so owner media NEVER leaves the private Swarm when dispatching to Alliance or Friend Groups.
 */
export function stripMediaPayloadsForAlliance(text = '') {
  let out = String(text ?? '');
  if (!out) return '';
  out = out.replace(/data:(image|video)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{32,}/gi, '[INTERNAL_MEDIA_STRIPPED]');
  out = out.replace(/\/api\/chat\/attachments\/att-[a-f0-9]{12,24}(?:\/[^\s"'<>)]*)?/gi, '[INTERNAL_MEDIA_STRIPPED]');
  out = out.replace(/file:\/\/\/[^\s"'<>)]+\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|mkv)/gi, '[INTERNAL_FILE_STRIPPED]');
  return out;
}

export const DEFAULT_ALLIANCE_POLICY = {
  preset: 'local-only',
  blockAllPaidResources: true, // Default ON: 0-cost Local AI only, cuts off ALL paid CLIs & APIs
  allowLocalOllama: true,
  allowedLocalModels: [], // Empty = all local Ollama models allowed (except excludedLocalModels)
  excludedLocalModels: [],
  allowPaidApis: false,
  allowedApiProviderIds: [],
  allowPaidClis: false,
  allowedCliEngines: [],
  allowShellExecution: false, // Hard-locked FALSE for Internet security
  allowFileAccess: false, // Hard-locked FALSE for Internet security
  maxConcurrentJobs: 2,
  maxTokensPerJob: 8192,
  maxDailySharedTokens: 5_000_000,
  pauseWhenGpuTempAboveC: 82,
  pauseWhenLocalBusy: true,
  shareEntireLocalSwarm: true
};

// Global default Alliance assistance settings for ALL new chats & projects without an explicit per-project override
export const DEFAULT_CHAT_ALLIANCE_PREFS = {
  defaultEnabled: false,
  defaultScope: 'private-only', // 'private-only' | 'group' | 'auto-private-first' | 'public'
  defaultGroupId: '',
  defaultMaxTokenBudget: 4000,
  redactSecrets: true // Hard-locked TRUE for security
};

export function sanitizeDefaultChatAlliance(raw = {}, prev = DEFAULT_CHAT_ALLIANCE_PREFS) {
  const base = { ...DEFAULT_CHAT_ALLIANCE_PREFS, ...(prev || {}) };
  const input = raw && typeof raw === 'object' ? raw : {};
  const validScopes = new Set(['private-only', 'group', 'auto-private-first', 'public']);
  const defaultEnabled =
    typeof input.defaultEnabled === 'boolean'
      ? input.defaultEnabled
      : typeof input.enabled === 'boolean'
        ? input.enabled
        : Boolean(base.defaultEnabled);
  const rawScope = input.defaultScope !== undefined ? input.defaultScope : input.scope;
  const defaultScope = validScopes.has(rawScope) ? rawScope : (validScopes.has(base.defaultScope) ? base.defaultScope : 'private-only');
  const rawGroupId = input.defaultGroupId !== undefined ? input.defaultGroupId : input.groupId;
  const defaultGroupId = rawGroupId !== undefined ? String(rawGroupId || '').trim() : String(base.defaultGroupId || '');
  const rawBudget = input.defaultMaxTokenBudget !== undefined ? input.defaultMaxTokenBudget : input.maxTokenBudget;
  const budgetNum = Number(rawBudget);
  const defaultMaxTokenBudget = Number.isFinite(budgetNum)
    ? Math.max(MIN_JOB_TOKENS, Math.min(100000, Math.floor(budgetNum)))
    : Math.max(MIN_JOB_TOKENS, Math.min(100000, Number(base.defaultMaxTokenBudget) || 4000));

  return {
    defaultEnabled,
    defaultScope,
    defaultGroupId,
    defaultMaxTokenBudget,
    redactSecrets: true,
    updatedAt: Date.now()
  };
}

const PAID_CLI_ENGINES = new Set(['claude', 'codex', 'gemini', 'agy', 'opencode', 'openclaw', 'hermes']);
const FORBIDDEN_INTERNET_ENGINES = new Set(['shell', 'terminal', 'file', 'explorer', 'computer-control', 'browser-control', 'android-agent', 'cloud-action']);
const MAX_PEER_TIMESTAMP_DRIFT_MS = 5 * 60 * 1000; // 5 min replay window
const MAX_STORED_JOBS = 120;
const MAX_KNOWN_PEERS = 64;

// Ledger readers historically returned a plain array; some paths expect { blocks }, { transactions }.
// Normalize both shapes so the chain explorer never silently shows an empty ledger.
function asLedgerRows(result, key) {
  if (Array.isArray(result)) return result;
  if (result && Array.isArray(result[key])) return result[key];
  return [];
}

function atomicWriteJson(filePath, data) {
  atomicWriteFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export function normalizeAlliancePeerUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let candidate = s;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;
  } catch {
    return '';
  }
}

export function sanitizeAlliancePolicy(raw = {}, prev = DEFAULT_ALLIANCE_POLICY) {
  const base = { ...DEFAULT_ALLIANCE_POLICY, ...(prev || {}) };
  const input = raw && typeof raw === 'object' ? raw : {};

  const blockAllPaidResources =
    typeof input.blockAllPaidResources === 'boolean'
      ? input.blockAllPaidResources
      : Boolean(base.blockAllPaidResources);

  const allowLocalOllama =
    typeof input.allowLocalOllama === 'boolean'
      ? input.allowLocalOllama
      : Boolean(base.allowLocalOllama);

  const toCleanStringArray = (val, fallback) => {
    const src = Array.isArray(val) ? val : fallback;
    if (!Array.isArray(src)) return [];
    const seen = new Set();
    const out = [];
    for (const item of src) {
      const clean = String(item || '').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  };

  const allowedLocalModels = toCleanStringArray(input.allowedLocalModels, base.allowedLocalModels);
  const excludedLocalModels = toCleanStringArray(input.excludedLocalModels, base.excludedLocalModels);
  const allowedApiProviderIds = toCleanStringArray(input.allowedApiProviderIds, base.allowedApiProviderIds);
  const allowedCliEngines = toCleanStringArray(input.allowedCliEngines, base.allowedCliEngines).filter((e) =>
    PAID_CLI_ENGINES.has(e)
  );

  const allowPaidApis = blockAllPaidResources
    ? false
    : typeof input.allowPaidApis === 'boolean'
      ? input.allowPaidApis
      : Boolean(base.allowPaidApis);

  const allowPaidClis = blockAllPaidResources
    ? false
    : typeof input.allowPaidClis === 'boolean'
      ? input.allowPaidClis
      : Boolean(base.allowPaidClis);

  const clampInt = (val, fallback, min, max) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
  };

  return {
    preset: blockAllPaidResources ? 'local-only' : 'custom',
    blockAllPaidResources,
    allowLocalOllama,
    allowedLocalModels,
    excludedLocalModels,
    allowPaidApis,
    allowedApiProviderIds,
    allowPaidClis,
    allowedCliEngines,
    allowShellExecution: false, // ALWAYS false for Internet Alliance peers
    allowFileAccess: false, // ALWAYS false for Internet Alliance peers
    maxConcurrentJobs: clampInt(input.maxConcurrentJobs, base.maxConcurrentJobs, 1, 16),
    maxTokensPerJob: clampInt(input.maxTokensPerJob, base.maxTokensPerJob, 256, 65536),
    maxDailySharedTokens: clampInt(input.maxDailySharedTokens, base.maxDailySharedTokens, 1000, 500_000_000),
    pauseWhenGpuTempAboveC: clampInt(input.pauseWhenGpuTempAboveC, base.pauseWhenGpuTempAboveC, 0, 105),
    pauseWhenLocalBusy:
      typeof input.pauseWhenLocalBusy === 'boolean' ? input.pauseWhenLocalBusy : Boolean(base.pauseWhenLocalBusy),
    shareEntireLocalSwarm:
      typeof input.shareEntireLocalSwarm === 'boolean'
        ? input.shareEntireLocalSwarm
        : Boolean(base.shareEntireLocalSwarm)
  };
}

function todayKeyUtc() {
  return new Date().toISOString().slice(0, 10);
}

function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

const MAX_GROUP_LOGS = 160;
const PEM_BLOCK_RE = new RegExp(
  `${'-'.repeat(5)}BEGIN [A-Z0-9 ]*KEY${'-'.repeat(5)}[\\s\\S]*?${'-'.repeat(5)}END [A-Z0-9 ]*KEY${'-'.repeat(5)}`,
  'g'
);

// Outbound Privacy & Secret Redactor — ALWAYS runs before any prompt/code leaves this machine to an Alliance peer!
export function sanitizeTextForAlliance(rawText, { projectPath = '' } = {}) {
  let text = String(rawText || '');
  if (!text) return { sanitizedText: '', redactedCount: 0, redactedTypes: [] };

  let redactedCount = 0;
  const typesSet = new Set();

  const applyRedaction = (re, typeName, replacer) => {
    text = text.replace(re, (...args) => {
      redactedCount += 1;
      typesSet.add(typeName);
      return typeof replacer === 'function' ? replacer(...args) : replacer;
    });
  };

  // 1. Private/Secret PEM key blocks
  applyRedaction(PEM_BLOCK_RE, 'PEM_KEY', '[REDACTED_PEM_KEY]');

  // 2. Cloud / AI / GitHub / Slack / AWS tokens & keys
  applyRedaction(/\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,})\b/g, 'API_KEY', '[REDACTED_API_KEY]');
  applyRedaction(/\b(ghp_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|gho_[A-Za-z0-9]{24,}|ghu_[A-Za-z0-9]{24,}|ghs_[A-Za-z0-9]{24,})\b/g, 'GITHUB_TOKEN', '[REDACTED_GITHUB_TOKEN]');
  applyRedaction(/\b(?:AIza[0-9A-Za-z_-]{30,}|AQ\.[0-9A-Za-z_-]{30,128})\b/g, 'GOOGLE_KEY', '[REDACTED_GOOGLE_KEY]');
  applyRedaction(/\bAKIA[0-9A-Z]{16}\b/g, 'AWS_KEY', '[REDACTED_AWS_KEY]');
  applyRedaction(/\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g, 'SLACK_TOKEN', '[REDACTED_SLACK_TOKEN]');
  applyRedaction(/\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g, 'JWT_TOKEN', '[REDACTED_JWT]');

  // 3. Database / broker connection strings with embedded credentials
  applyRedaction(
    /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/)([^:\s/]+):([^@\s/]+)@/gi,
    'DB_CREDENTIAL',
    '$1[REDACTED_USER]:[REDACTED_PASS]@'
  );

  // 4. Authorization Bearer/Basic headers
  applyRedaction(
    /(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s\r\n'"]+/gi,
    'AUTH_HEADER',
    '$1[REDACTED_TOKEN]'
  );

  // 5. Sensitive .env / JSON / config assignments (API_KEY, SECRET, PASSWORD, TOKEN, SHARED_SECRET, etc.)
  applyRedaction(
    /((?:["']?(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|CLIENT_SECRET|PASSWORD|PASSWD|DB_PASS|JWT_SECRET|SHARED_SECRET|MOBILE_SECRET|CF_TUNNEL_TOKEN|INVITE_SECRET|BOT_TOKEN))["']?)\s*[:=]\s*["']?)([^"'\s\r\n,;}{]{6,})(["']?)/gi,
    'ENV_SECRET',
    (match, prefix, val, suffix) => {
      if (val.startsWith('[REDACTED')) return match;
      return `${prefix}[REDACTED_SECRET]${suffix}`;
    }
  );

  // 6. Strip exact local project root path & OS user home directory paths (prevent leaking OS username / filesystem layout)
  if (projectPath && String(projectPath).trim().length >= 3) {
    const escaped = String(projectPath).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    applyRedaction(new RegExp(escaped, 'gi'), 'LOCAL_PATH', '[PROJECT_ROOT]');
  }
  applyRedaction(/\b[A-Z]:\\Users\\[^\\\s"'`]+/gi, 'LOCAL_PATH', '[USER_HOME]');
  applyRedaction(/(?:\/home\/|\/Users\/)[^/\s"'`]+/g, 'LOCAL_PATH', '[USER_HOME]');

  return {
    sanitizedText: text,
    redactedCount,
    redactedTypes: Array.from(typesSet)
  };
}

export function computeGroupProof(inviteSecret, { groupId, walletAddress, refId, timestamp }) {
  return crypto
    .createHmac('sha256', String(inviteSecret || ''))
    .update(canonicalJson({ groupId: String(groupId || ''), walletAddress: String(walletAddress || ''), refId: String(refId || ''), timestamp: Number(timestamp || 0) }))
    .digest('hex');
}

export function verifyGroupProof(inviteSecret, params, proofHex) {
  if (!inviteSecret || !proofHex || typeof proofHex !== 'string') return false;
  try {
    const expected = Buffer.from(computeGroupProof(inviteSecret, params), 'hex');
    const actual = Buffer.from(proofHex, 'hex');
    if (expected.length !== actual.length || expected.length === 0) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function encodeGroupInviteCode({ groupId, name, description = '', inviteSecret, seedUrl = '', creatorWallet = '', creatorName = '' }) {
  const payload = {
    v: 1,
    groupId: String(groupId || ''),
    name: String(name || 'Nhóm Swarm Riêng'),
    description: String(description || ''),
    inviteSecret: String(inviteSecret || ''),
    seedUrl: normalizeAlliancePeerUrl(seedUrl),
    creatorWallet: String(creatorWallet || ''),
    creatorName: String(creatorName || '')
  };
  return `tla-group://${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
}

export function decodeGroupInviteCode(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let jsonStr = s;
  if (s.startsWith('tla-group://')) {
    try {
      jsonStr = Buffer.from(s.slice('tla-group://'.length).trim(), 'base64url').toString('utf8');
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.groupId || !parsed.inviteSecret) return null;
    return {
      groupId: String(parsed.groupId).trim(),
      name: String(parsed.name || 'Nhóm Swarm Riêng').trim().slice(0, 80),
      description: String(parsed.description || '').trim().slice(0, 200),
      inviteSecret: String(parsed.inviteSecret).trim(),
      seedUrl: normalizeAlliancePeerUrl(parsed.seedUrl || ''),
      creatorWallet: String(parsed.creatorWallet || '').trim(),
      creatorName: String(parsed.creatorName || '').trim().slice(0, 64)
    };
  } catch {
    return null;
  }
}

export class SwarmAllianceManager {
  constructor({
    dataDir = DATA_DIR,
    rootDir = ROOT_DIR,
    getConfig = () => ({ nodeId: 'node-local', nodeName: 'TunLink-Node', ollamaUrl: 'http://127.0.0.1:11434' }),
    getAppVersion = () => '5.7.0',
    getPublicUrl = () => '',
    isTunnelAvailable = () => false,
    startQuickTunnel = null,
    getLinkedNodes = async () => [],
    getAiPoolState = () => ({ providers: [], accounts: [] }),
    callExternalApi = null,
    callLocalOllama = null,
    runCliEngine = null,
    getLiveTelemetry = async () => ({}),
    isLocalSwarmBusy = () => false,
    fetchFn = globalThis.fetch,
    execGitFn = null,
    hardwareSeed = null,
    difficulty = DEFAULT_BLOCK_DIFFICULTY,
    grantDifficulty = GRANT_POW_DIFFICULTY,
    attestationVerifier = null,
    defaultBootstrapSeeds = [],
    matrix = null,
    resolveInboundProfile = null
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.rootDir = path.resolve(rootDir || ROOT_DIR);
    this.statePath = path.join(this.dataDir, ALLIANCE_STATE_FILENAME);

    this.getConfig = getConfig;
    this.getAppVersion = getAppVersion;
    this.getPublicUrl = getPublicUrl;
    this.isTunnelAvailable = isTunnelAvailable;
    this.startQuickTunnel = startQuickTunnel;
    this.getLinkedNodes = getLinkedNodes;
    this.getAiPoolState = getAiPoolState;
    this.callExternalApi = callExternalApi;
    this.callLocalOllama = callLocalOllama;
    this.runCliEngine = runCliEngine;
    this.getLiveTelemetry = getLiveTelemetry;
    this.isLocalSwarmBusy = isLocalSwarmBusy;
    this.fetchFn = fetchFn;
    this.matrix = matrix;
    this.resolveInboundProfile = typeof resolveInboundProfile === 'function' ? resolveInboundProfile : null;

    fs.mkdirSync(this.dataDir, { recursive: true });

    const cfg = this.getConfig() || {};
    this.blockchain = new AllianceBlockchain({
      dataDir: this.dataDir,
      hardwareSeed: hardwareSeed || cfg.nodeId || null,
      difficulty,
      grantDifficulty
    });

    this.attestation =
      attestationVerifier ||
      new OfficialAttestationVerifier({
        rootDir: this.rootDir,
        getAppVersion: this.getAppVersion,
        fetchFn: this.fetchFn,
        execGitFn
      });

    this.state = this._loadState(defaultBootstrapSeeds);
    this.activeIncomingJobs = 0;
    this.activeIncomingBySource = { alliance: 0, 'friend-group': 0 };
    this.inflightJobIds = new Set();
    this.pendingProviderJobs = new Map(); // jobId -> { jobRequest, jobResult, createdAt }
    this.seenNonces = new Map(); // nonce -> expiresAt
    this.syncTimer = null;
  }

  _loadState(defaultBootstrapSeeds = []) {
    const defaults = {
      joined: false,
      joinedAt: null,
      customPublicUrl: '',
      policy: { ...DEFAULT_ALLIANCE_POLICY },
      bootstrapSeeds: Array.isArray(defaultBootstrapSeeds)
        ? defaultBootstrapSeeds.map(normalizeAlliancePeerUrl).filter(Boolean)
        : [],
      peers: {}, // walletAddress -> peerRecord
      privateGroups: {}, // groupId -> { groupId, name, description, inviteSecret, active, members, logs, ... }
      defaultChatAlliance: { ...DEFAULT_CHAT_ALLIANCE_PREFS, updatedAt: null },
      projectAlliancePrefs: {}, // workspaceKey ("nodeId:projectId") -> { enabled, scope, groupId, redactSecrets, maxTokenBudget }
      jobs: [],
      dailyStats: { date: todayKeyUtc(), sharedTokensUsed: 0, providedJobs: 0 }
    };
    if (!fs.existsSync(this.statePath)) {
      atomicWriteJson(this.statePath, defaults);
      return defaults;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      const merged = {
        ...defaults,
        ...(parsed && typeof parsed === 'object' ? parsed : {}),
        policy: sanitizeAlliancePolicy(parsed?.policy, DEFAULT_ALLIANCE_POLICY),
        peers: parsed?.peers && typeof parsed.peers === 'object' && !Array.isArray(parsed.peers) ? parsed.peers : {},
        privateGroups:
          parsed?.privateGroups && typeof parsed.privateGroups === 'object' && !Array.isArray(parsed.privateGroups)
            ? parsed.privateGroups
            : {},
        defaultChatAlliance: parsed?.defaultChatAlliance
          ? sanitizeDefaultChatAlliance(parsed.defaultChatAlliance, DEFAULT_CHAT_ALLIANCE_PREFS)
          : { ...DEFAULT_CHAT_ALLIANCE_PREFS, updatedAt: null },
        projectAlliancePrefs:
          parsed?.projectAlliancePrefs && typeof parsed.projectAlliancePrefs === 'object' && !Array.isArray(parsed.projectAlliancePrefs)
            ? parsed.projectAlliancePrefs
            : {},
        jobs: Array.isArray(parsed?.jobs) ? parsed.jobs.slice(0, MAX_STORED_JOBS) : [],
        bootstrapSeeds: Array.isArray(parsed?.bootstrapSeeds)
          ? parsed.bootstrapSeeds.map(normalizeAlliancePeerUrl).filter(Boolean)
          : defaults.bootstrapSeeds,
        dailyStats:
          parsed?.dailyStats && parsed.dailyStats.date === todayKeyUtc()
            ? parsed.dailyStats
            : { date: todayKeyUtc(), sharedTokensUsed: 0, providedJobs: 0 }
      };
      return merged;
    } catch {
      return defaults;
    }
  }

  _saveState() {
    this._rollDailyStatsIfNeeded();
    if (this.state.jobs.length > MAX_STORED_JOBS) {
      this.state.jobs = this.state.jobs.slice(0, MAX_STORED_JOBS);
    }
    atomicWriteJson(this.statePath, this.state);
  }

  _rollDailyStatsIfNeeded() {
    const today = todayKeyUtc();
    if (!this.state.dailyStats || this.state.dailyStats.date !== today) {
      this.state.dailyStats = { date: today, sharedTokensUsed: 0, providedJobs: 0 };
    }
  }

  _cleanupExpiredNonces() {
    const now = Date.now();
    for (const [nonce, exp] of this.seenNonces.entries()) {
      if (exp <= now) this.seenNonces.delete(nonce);
    }
    for (const [jobId, entry] of this.pendingProviderJobs.entries()) {
      if (now - entry.createdAt > 15 * 60 * 1000) {
        this.pendingProviderJobs.delete(jobId);
      }
    }
  }

  _checkAndRecordNonce(nonce) {
    this._cleanupExpiredNonces();
    const key = String(nonce || '').trim();
    if (!key || key.length < 8) return false;
    if (this.seenNonces.has(key)) return false;
    this.seenNonces.set(key, Date.now() + MAX_PEER_TIMESTAMP_DRIFT_MS * 2);
    return true;
  }

  getEffectivePublicUrl() {
    const live = normalizeAlliancePeerUrl(this.getPublicUrl?.() || '');
    if (live) return live;
    return normalizeAlliancePeerUrl(this.state.customPublicUrl || '');
  }

  startBackgroundSync() {
    if (this.syncTimer) return;
    this.syncTimer = setInterval(() => {
      if (this.state.joined) {
        this.syncPeersAndChain().catch(() => {});
      }
    }, 45 * 1000);
    if (typeof this.syncTimer.unref === 'function') this.syncTimer.unref();
  }

  stop() {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
  }

  // Collect all local/swarm AI resources so the user can choose exact sharing controls
  async collectLocalResources() {
    const nodes = await this.getLinkedNodes().catch(() => []);
    const cfg = this.getConfig() || {};
    const onlineNodes = (Array.isArray(nodes) ? nodes : []).filter((n) => n && n.online);
    const selfNode = onlineNodes.find((n) => n.isSelf || n.nodeId === cfg.nodeId) || onlineNodes[0] || null;
    const scopeNodes = this.state.policy.shareEntireLocalSwarm ? onlineNodes : selfNode ? [selfNode] : [];

    const localModels = [];
    const seenModelKeys = new Set();
    const cliMap = new Map();
    let totalVramGb = 0;
    let primaryGpu = selfNode?.gpu?.name || 'CPU';

    for (const node of scopeNodes) {
      totalVramGb += Number(node.gpu?.vramGb || 0);
      if (node.gpu?.vramGb > 0 && (!primaryGpu || primaryGpu === 'CPU')) {
        primaryGpu = node.gpu.name;
      }
      const models = Array.isArray(node.ollama?.models) ? node.ollama.models : [];
      for (const m of models) {
        const name = typeof m === 'string' ? m : m?.name;
        if (!name) continue;
        const key = `${name}@${node.nodeId}`;
        if (seenModelKeys.has(key)) continue;
        seenModelKeys.add(key);
        localModels.push({
          name,
          nodeId: node.nodeId,
          nodeName: node.nodeName || node.nodeId,
          isSelf: Boolean(node.isSelf || node.nodeId === cfg.nodeId),
          sizeGb: m?.size ? Number((m.size / (1024 ** 3)).toFixed(2)) : Number(m?.sizeGb || 0)
        });
      }
      const agents = node.agents && typeof node.agents === 'object' ? Object.values(node.agents) : [];
      for (const a of agents) {
        if (!a?.id || !PAID_CLI_ENGINES.has(a.id)) continue;
        const prev = cliMap.get(a.id);
        if (!prev || (!prev.available && a.available)) {
          cliMap.set(a.id, {
            id: a.id,
            label: a.name || a.id.toUpperCase(),
            available: Boolean(a.available),
            paid: true
          });
        }
      }
    }

    // Ensure standard CLI list is always visible in UI even if not installed
    for (const id of ['claude', 'codex', 'gemini', 'agy', 'opencode']) {
      if (!cliMap.has(id)) {
        cliMap.set(id, { id, label: id.toUpperCase(), available: false, paid: true });
      }
    }

    const aiPoolState = this.getAiPoolState?.() || {};
    const apiProviders = (Array.isArray(aiPoolState.providers) ? aiPoolState.providers : []).map((p) => ({
      id: p.id,
      name: p.name || p.label || p.provider,
      provider: p.provider || 'custom',
      model: p.model || '',
      paid: true,
      enabled: p.enabled !== false
    }));

    return {
      localModels,
      cliEngines: Array.from(cliMap.values()),
      apiProviders,
      swarmNodeCount: scopeNodes.length || 1,
      totalVramGb: Number(totalVramGb.toFixed(1)),
      primaryGpu
    };
  }

  // Compute the exact capabilities advertised to Internet Alliance peers (strictly filtered by sharing policy!)
  async getAdvertisedCapabilities() {
    const policy = this.state.policy;
    const resources = await this.collectLocalResources();

    const engines = [];
    let sharedLocalModels = [];

    if (policy.allowLocalOllama) {
      const excluded = new Set(policy.excludedLocalModels || []);
      const allowedSet = new Set(policy.allowedLocalModels || []);
      const uniqueNames = new Set();
      for (const m of resources.localModels) {
        if (excluded.has(m.name)) continue;
        if (allowedSet.size > 0 && !allowedSet.has(m.name)) continue;
        uniqueNames.add(m.name);
      }
      sharedLocalModels = Array.from(uniqueNames);
      if (sharedLocalModels.length > 0) {
        engines.push('local-ai');
      }
    }

    // Paid resources are ONLY advertised when master cutoff is OFF AND explicitly opted-in!
    if (!policy.blockAllPaidResources) {
      if (policy.allowPaidApis && policy.allowedApiProviderIds.length > 0) {
        const enabledIds = new Set(resources.apiProviders.filter((p) => p.enabled).map((p) => p.id));
        if (policy.allowedApiProviderIds.some((id) => enabledIds.has(id))) {
          engines.push('external-api');
        }
      }
      if (policy.allowPaidClis && policy.allowedCliEngines.length > 0) {
        const availClis = new Set(resources.cliEngines.filter((c) => c.available).map((c) => c.id));
        for (const cli of policy.allowedCliEngines) {
          if (availClis.has(cli)) engines.push(cli);
        }
      }
    }

    return {
      engines,
      models: sharedLocalModels,
      gpu: resources.primaryGpu,
      vramGb: resources.totalVramGb,
      swarmNodeCount: resources.swarmNodeCount,
      localOnlyMode: Boolean(policy.blockAllPaidResources),
      maxTokensPerJob: policy.maxTokensPerJob
    };
  }

  // HARD SERVER-SIDE POLICY ENFORCEMENT for incoming Alliance compute requests
  evaluateIncomingResourcePolicy({
    engineType = 'local-ai',
    providerId = '',
    modelName = '',
    maxTokenBudget = 0,
    localResources = null,
    gpuTempC = 0,
    localBusy = false,
    isPrivateGroup = false
  } = {}) {
    const policy = this.state.policy;
    const reqEngine = String(engineType || 'local-ai').trim().toLowerCase();

    if (!isPrivateGroup && !this.state.joined) {
      return { allowed: false, code: 'ALLIANCE_NOT_JOINED', reason: 'Node này hiện chưa tham gia Liên minh Swarm.' };
    }

    if (FORBIDDEN_INTERNET_ENGINES.has(reqEngine) || reqEngine.startsWith('ecosystem:')) {
      return {
        allowed: false,
        code: 'SECURITY_SANDBOX_BLOCKED',
        reason: `Chặn tuyệt đối tác vụ "${reqEngine}" từ Internet để bảo vệ máy (chỉ cho phép suy luận AI an toàn).`
      };
    }

    if (this.activeIncomingJobs >= policy.maxConcurrentJobs) {
      return {
        allowed: false,
        code: 'MAX_CONCURRENT_JOBS',
        reason: `Node đang chạy tối đa ${policy.maxConcurrentJobs} tác vụ Liên minh song song.`
      };
    }

    this._rollDailyStatsIfNeeded();
    if (this.state.dailyStats.sharedTokensUsed >= policy.maxDailySharedTokens) {
      return {
        allowed: false,
        code: 'DAILY_SHARE_QUOTA_REACHED',
        reason: `Node đã đạt hạn mức đóng góp ngày (${policy.maxDailySharedTokens.toLocaleString()} TLT).`
      };
    }

    if (policy.pauseWhenGpuTempAboveC > 0 && Number(gpuTempC) >= policy.pauseWhenGpuTempAboveC) {
      return {
        allowed: false,
        code: 'GPU_THERMAL_GUARD',
        reason: `Tạm dừng nhận việc Liên minh vì nhiệt độ GPU (${gpuTempC}°C) vượt ngưỡng ${policy.pauseWhenGpuTempAboveC}°C.`
      };
    }

    if (policy.pauseWhenLocalBusy && localBusy) {
      return {
        allowed: false,
        code: 'OWNER_LOCAL_BUSY',
        reason: 'Chủ máy đang sử dụng dàn AI cục bộ — tự động ưu tiên chủ máy.'
      };
    }

    if (reqEngine === 'external-api') {
      if (policy.blockAllPaidResources) {
        return {
          allowed: false,
          code: 'PAID_RESOURCES_BLOCKED',
          reason: 'Node đang bật chế độ Chỉ Local AI (đã ngắt 100% API trả phí để không tốn tiền).'
        };
      }
      if (!policy.allowPaidApis) {
        return {
          allowed: false,
          code: 'PAID_API_DISABLED',
          reason: 'Chủ máy đã tắt chia sẻ External API trả phí cho Liên minh.'
        };
      }
      const allowedIds = policy.allowedApiProviderIds || [];
      if (allowedIds.length === 0) {
        return {
          allowed: false,
          code: 'NO_ALLOWED_API_PROVIDER',
          reason: 'Chưa chọn API Provider cụ thể nào được phép chia sẻ cho Liên minh.'
        };
      }
      const resolvedProviderId = providerId || allowedIds[0];
      if (!allowedIds.includes(resolvedProviderId)) {
        return {
          allowed: false,
          code: 'API_PROVIDER_NOT_ALLOWED',
          reason: `API Provider "${resolvedProviderId}" không nằm trong danh sách được phép chia sẻ.`
        };
      }
      return { allowed: true, resolvedEngine: 'external-api', resolvedProviderId, resolvedModel: modelName || '' };
    }

    if (PAID_CLI_ENGINES.has(reqEngine)) {
      if (policy.blockAllPaidResources) {
        return {
          allowed: false,
          code: 'PAID_RESOURCES_BLOCKED',
          reason: `Node đang bật chế độ Chỉ Local AI (đã ngắt 100% CLI trả phí như "${reqEngine}").`
        };
      }
      if (!policy.allowPaidClis) {
        return {
          allowed: false,
          code: 'PAID_CLI_DISABLED',
          reason: 'Chủ máy đã tắt chia sẻ AI CLI trả phí cho Liên minh.'
        };
      }
      if (!(policy.allowedCliEngines || []).includes(reqEngine)) {
        return {
          allowed: false,
          code: 'CLI_ENGINE_NOT_ALLOWED',
          reason: `CLI "${reqEngine}" không được cấp phép chia sẻ cho Liên minh.`
        };
      }
      return { allowed: true, resolvedEngine: reqEngine, resolvedModel: modelName || '' };
    }

    if (reqEngine === 'local-ai') {
      if (!policy.allowLocalOllama) {
        return {
          allowed: false,
          code: 'LOCAL_AI_DISABLED',
          reason: 'Chủ máy đã tắt chia sẻ Local AI (Ollama) cho Liên minh.'
        };
      }
      const allLocal = Array.isArray(localResources?.localModels) ? localResources.localModels : [];
      const excluded = new Set(policy.excludedLocalModels || []);
      const allowedList = policy.allowedLocalModels || [];
      const allowedSet = new Set(allowedList);

      const eligibleModels = allLocal.filter((m) => {
        if (!m?.name || excluded.has(m.name)) return false;
        if (allowedSet.size > 0 && !allowedSet.has(m.name)) return false;
        return true;
      });

      if (eligibleModels.length === 0) {
        return {
          allowed: false,
          code: 'NO_ALLOWED_LOCAL_MODEL',
          reason: 'Không có Local AI model nào khả dụng theo chính sách chia sẻ của Node.'
        };
      }

      let chosen = eligibleModels[0];
      if (modelName) {
        const exact = eligibleModels.find((m) => m.name.toLowerCase() === String(modelName).toLowerCase());
        const partial = eligibleModels.find((m) => m.name.toLowerCase().includes(String(modelName).toLowerCase()));
        if (exact) {
          chosen = exact;
        } else if (partial) {
          chosen = partial;
        } else {
          return {
            allowed: false,
            code: 'MODEL_NOT_ALLOWED',
            reason: `Model "${modelName}" không có sẵn hoặc không được phép chia sẻ trên Node này.`
          };
        }
      }

      return {
        allowed: true,
        resolvedEngine: 'local-ai',
        resolvedModel: chosen.name,
        resolvedNodeId: chosen.nodeId || '',
        resolvedNodeName: chosen.nodeName || ''
      };
    }

    return {
      allowed: false,
      code: 'UNSUPPORTED_ENGINE',
      reason: `Engine "${reqEngine}" không được hỗ trợ trong Liên minh Swarm.`
    };
  }

  // Update resource sharing policy (with paid CLI/API cutoff controls)
  async updatePolicy(patch = {}) {
    this.state.policy = sanitizeAlliancePolicy(patch, this.state.policy);
    this._saveState();
    const localResources = await this.collectLocalResources();
    return {
      ok: true,
      policy: this.state.policy,
      localResources,
      advertised: await this.getAdvertisedCapabilities()
    };
  }

  async checkAttestation({ force = false } = {}) {
    return this.attestation.verify({ force });
  }

  async _createMySignedAttestation({ force = false } = {}) {
    const verification = await this.attestation.verify({ force });
    const signed = this.attestation.createSignedAttestation(this.blockchain.wallet, verification);
    return { verification, signed };
  }

  // Join the global Swarm Alliance:
  // 1. Verifies Official & Latest TunLink build
  // 2. Optionally starts 1-click Quick Tunnel for internet reachability
  // 3. Claims 10,000,000 free starter TLT on the Blockchain (first time only)
  // 4. Connects & syncs with bootstrap seeds / known peers
  async join({ publicUrl = '', autoStartQuickTunnel = false, bootstrapSeeds = null } = {}) {
    const verification = await this.attestation.verify({ force: true });
    if (!verification.eligible) {
      return {
        ok: false,
        code: 'OFFICIAL_LATEST_REQUIRED',
        error:
          verification.reasons?.[0] ||
          'Chỉ phiên bản TunLink chính thống và mới nhất mới được phép tham gia Liên minh Swarm.',
        attestation: verification
      };
    }

    if (publicUrl) {
      this.state.customPublicUrl = normalizeAlliancePeerUrl(publicUrl);
    }

    if (Array.isArray(bootstrapSeeds)) {
      const merged = new Set([
        ...this.state.bootstrapSeeds,
        ...bootstrapSeeds.map(normalizeAlliancePeerUrl).filter(Boolean)
      ]);
      this.state.bootstrapSeeds = Array.from(merged);
    }

    if (autoStartQuickTunnel && !this.getEffectivePublicUrl() && typeof this.startQuickTunnel === 'function') {
      try {
        await this.startQuickTunnel();
      } catch {
        // Non-fatal: user can still join in outbound/client mode and turn on tunnel anytime
      }
    }

    const signedAtt = this.attestation.createSignedAttestation(this.blockchain.wallet, verification);
    const grantRes = this.blockchain.claimWelcomeGrant({ attestation: signedAtt });
    if (!grantRes.ok && grantRes.code !== 'HARDWARE_GRANT_ALREADY_CLAIMED') {
      return {
        ok: false,
        code: grantRes.code || 'WELCOME_GRANT_FAILED',
        error: grantRes.error || 'Không thể khởi tạo ví Blockchain cho Liên minh.',
        attestation: verification
      };
    }

    this.state.joined = true;
    if (!this.state.joinedAt) this.state.joinedAt = Date.now();
    this._saveState();

    // Connect to configured seeds/peers in background (best effort)
    await this.syncPeersAndChain().catch(() => {});

    return {
      ok: true,
      welcomeGrantAwarded: Boolean(grantRes.ok && !grantRes.alreadyClaimed),
      welcomeGrantNote:
        grantRes.code === 'HARDWARE_GRANT_ALREADY_CLAIMED'
          ? grantRes.error
          : grantRes.alreadyClaimed
            ? 'Ví đã nhận quỹ 10,000,000 TLT trước đó.'
            : 'Chào mừng gia nhập Liên minh! Bạn đã được cấp 10,000,000 TLT miễn phí trên Blockchain.',
      status: await this.getDashboardStatus()
    };
  }

  async leave() {
    this.state.joined = false;
    this._saveState();
    return {
      ok: true,
      status: await this.getDashboardStatus()
    };
  }

  // Build our signed P2P Handshake payload
  async _buildSignedHandshakePayload() {
    const cfg = this.getConfig() || {};
    const { verification, signed } = await this._createMySignedAttestation({ force: false });
    const capabilities = await this.getAdvertisedCapabilities();
    const integrity = this.blockchain.verifyIntegrity();
    const knownPeers = Object.values(this.state.peers)
      .filter((p) => p?.online && p?.url && p?.walletAddress !== this.blockchain.wallet.walletAddress)
      .slice(0, 20)
      .map((p) => ({
        walletAddress: p.walletAddress,
        nodeName: p.nodeName,
        url: p.url,
        appVersion: p.appVersion
      }));

    const payload = {
      type: 'ALLIANCE_HANDSHAKE',
      chainId: ALLIANCE_CHAIN_ID,
      walletAddress: this.blockchain.wallet.walletAddress,
      publicKeyPem: this.blockchain.wallet.publicKeyPem,
      nodeName: cfg.nodeName || 'TunLink-Node',
      publicUrl: this.getEffectivePublicUrl(),
      joined: Boolean(this.state.joined),
      capabilities,
      attestation: signed,
      chainHeight: integrity.blockCount,
      tipHash: integrity.tipHash,
      knownPeers,
      nonce: crypto.randomBytes(12).toString('hex'),
      timestamp: Date.now()
    };
    const signature = signPayload(this.blockchain.wallet.privateKeyPem, payload);
    return { handshake: { ...payload, signature }, verification };
  }

  // Strict peer attestation check:
  //  - Ed25519 signature + official repo + eligible + freshness + minimum (latest) version
  //  - Attestation MUST belong to the same wallet that signed the request (blocks replaying another node's attestation)
  //  - When peer claims the exact same version as us and we are a verified clean official build,
  //    its SHA-256 code digest MUST match ours (detects modified forks reusing the official version number)
  _verifyPeerAtt(envelope, myAtt, expectedWallet = '') {
    const minVersion = myAtt?.latestOfficialVersion || myAtt?.currentVersion || '';
    const base = this.attestation.verifyPeerAttestation(envelope, {
      minVersion,
      expectedOfficialRepo: OFFICIAL_REPO_URL
    });
    if (!base.ok) return base;
    if (expectedWallet && envelope.walletAddress !== expectedWallet) {
      return {
        ok: false,
        code: 'ATTESTATION_WALLET_MISMATCH',
        reason: 'Chứng thư xác thực không thuộc về ví đã ký yêu cầu (nghi vấn dùng lại chứng thư của máy khác).'
      };
    }
    const myDigest = myAtt?.checks?.codeIntegrity?.digest || '';
    if (myAtt?.eligible && myDigest && envelope.appVersion === myAtt.currentVersion) {
      if (!envelope.codeIntegrityDigest || envelope.codeIntegrityDigest !== myDigest) {
        return {
          ok: false,
          code: 'CODE_DIGEST_MISMATCH',
          reason: `Mã nguồn của peer (v${envelope.appVersion}) không trùng khớp SHA-256 với bản chính thống cùng phiên bản.`
        };
      }
    }
    return { ok: true };
  }

  _verifySignedHandshake(envelope, { myAtt = null } = {}) {
    if (!envelope || typeof envelope !== 'object') {
      return { ok: false, code: 'INVALID_HANDSHAKE', error: 'Dữ liệu bắt tay Liên minh không hợp lệ.' };
    }
    const { signature, ...payload } = envelope;
    if (payload.chainId !== ALLIANCE_CHAIN_ID) {
      return { ok: false, code: 'CHAIN_ID_MISMATCH', error: 'Sai mạng Blockchain Liên minh Swarm.' };
    }
    if (!payload.publicKeyPem || deriveWalletAddress(payload.publicKeyPem) !== payload.walletAddress) {
      return { ok: false, code: 'WALLET_MISMATCH', error: 'Địa chỉ ví không khớp khóa công khai Ed25519.' };
    }
    if (!verifyPayloadSignature(payload.publicKeyPem, payload, signature)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Chữ ký mật mã Ed25519 của peer không hợp lệ.' };
    }
    if (Math.abs(Date.now() - Number(payload.timestamp || 0)) > MAX_PEER_TIMESTAMP_DRIFT_MS) {
      return { ok: false, code: 'STALE_TIMESTAMP', error: 'Yêu cầu bắt tay đã hết hạn thời gian (anti-replay).' };
    }
    const attCheck = this._verifyPeerAtt(payload.attestation, myAtt, payload.walletAddress);
    if (!attCheck.ok) {
      return {
        ok: false,
        code: attCheck.code || 'PEER_ATTESTATION_FAILED',
        error: `Từ chối peer không đạt chuẩn TunLink chính thống mới nhất: ${attCheck.reason}`
      };
    }
    return { ok: true, payload };
  }

  _upsertPeerFromHandshake(payload, { url = '', latencyMs = null } = {}) {
    const myAddr = this.blockchain.wallet.walletAddress;
    if (!payload?.walletAddress || payload.walletAddress === myAddr) return null;
    const prev = this.state.peers[payload.walletAddress] || {};
    const resolvedUrl = normalizeAlliancePeerUrl(url || payload.publicUrl || prev.url || '');
    const record = {
      walletAddress: payload.walletAddress,
      publicKeyPem: payload.publicKeyPem,
      nodeName: String(payload.nodeName || prev.nodeName || 'Alliance-Peer').slice(0, 64),
      url: resolvedUrl,
      online: true,
      joined: payload.joined !== false,
      appVersion: payload.attestation?.appVersion || prev.appVersion || '',
      officialRepo: payload.attestation?.officialRepo || OFFICIAL_REPO_URL,
      codeIntegrityDigest: payload.attestation?.codeIntegrityDigest || '',
      attestationVerified: true,
      gpu: payload.capabilities?.gpu || 'CPU',
      vramGb: Number(payload.capabilities?.vramGb || 0),
      swarmNodeCount: Number(payload.capabilities?.swarmNodeCount || 1),
      models: Array.isArray(payload.capabilities?.models) ? payload.capabilities.models : [],
      engines: Array.isArray(payload.capabilities?.engines) ? payload.capabilities.engines : [],
      localOnlyMode: payload.capabilities?.localOnlyMode !== false,
      maxTokensPerJob: Number(payload.capabilities?.maxTokensPerJob || 8192),
      chainHeight: Number(payload.chainHeight || 1),
      tipHash: String(payload.tipHash || ''),
      latencyMs: typeof latencyMs === 'number' ? Math.round(latencyMs) : prev.latencyMs ?? null,
      reputation: Number.isFinite(prev.reputation) ? prev.reputation : 100,
      lastSeenAt: Date.now(),
      firstSeenAt: prev.firstSeenAt || Date.now()
    };

    // Cap stored peers cleanly
    const keys = Object.keys(this.state.peers);
    if (!this.state.peers[payload.walletAddress] && keys.length >= MAX_KNOWN_PEERS) {
      const oldest = keys
        .map((k) => this.state.peers[k])
        .sort((a, b) => (a?.lastSeenAt || 0) - (b?.lastSeenAt || 0))[0];
      if (oldest?.walletAddress) delete this.state.peers[oldest.walletAddress];
    }

    this.state.peers[payload.walletAddress] = record;
    this._saveState();
    return record;
  }

  // Handle incoming GET /api/alliance/p2p/info
  async handleP2pInfo() {
    const cfg = this.getConfig() || {};
    const { signed } = await this._createMySignedAttestation({ force: false });
    const capabilities = await this.getAdvertisedCapabilities();
    const integrity = this.blockchain.verifyIntegrity();
    return {
      ok: true,
      chainId: ALLIANCE_CHAIN_ID,
      walletAddress: this.blockchain.wallet.walletAddress,
      publicKeyPem: this.blockchain.wallet.publicKeyPem,
      nodeName: cfg.nodeName || 'TunLink-Node',
      publicUrl: this.getEffectivePublicUrl(),
      joined: Boolean(this.state.joined),
      capabilities,
      attestation: signed,
      chainHeight: integrity.blockCount,
      tipHash: integrity.tipHash
    };
  }

  // Handle incoming POST /api/alliance/p2p/handshake
  async handleP2pHandshake(body) {
    if (!this.state.joined) {
      return { status: 403, body: { ok: false, code: 'ALLIANCE_NOT_JOINED', error: 'Node này chưa bật Liên minh Swarm.' } };
    }
    const myAtt = await this.attestation.verify({ force: false });
    if (!myAtt.eligible) {
      return {
        status: 403,
        body: { ok: false, code: 'LOCAL_NOT_ELIGIBLE', error: 'Node đích chưa đạt chuẩn TunLink chính thống mới nhất.' }
      };
    }

    const check = this._verifySignedHandshake(body, { myAtt });
    if (!check.ok) {
      return { status: 403, body: { ok: false, code: check.code, error: check.error } };
    }
    if (!this._checkAndRecordNonce(check.payload.nonce)) {
      return { status: 409, body: { ok: false, code: 'REPLAY_NONCE', error: 'Phát hiện lặp lại gói tin bắt tay (replay).' } };
    }

    if (check.payload.walletAddress === this.blockchain.wallet.walletAddress) {
      return { status: 400, body: { ok: false, code: 'SELF_HANDSHAKE', error: 'Không thể bắt tay với chính mình.' } };
    }

    this._upsertPeerFromHandshake(check.payload, { url: check.payload.publicUrl });
    const { handshake } = await this._buildSignedHandshakePayload();

    return {
      status: 200,
      body: {
        ok: true,
        handshake
      }
    };
  }

  // Handle incoming GET /api/alliance/p2p/chain
  handleP2pGetChain() {
    const integrity = this.blockchain.verifyIntegrity();
    return {
      status: 200,
      body: {
        ok: true,
        chainId: ALLIANCE_CHAIN_ID,
        height: integrity.blockCount,
        tipHash: integrity.tipHash,
        blocks: this.blockchain.getChainExport()
      }
    };
  }

  // Handle incoming POST /api/alliance/p2p/chain/gossip
  async handleP2pChainGossip(body) {
    if (!this.state.joined) {
      return { status: 403, body: { ok: false, code: 'ALLIANCE_NOT_JOINED', error: 'Node này chưa tham gia Liên minh.' } };
    }
    const myAtt = await this.attestation.verify({ force: false });
    if (!myAtt.eligible) {
      return { status: 403, body: { ok: false, code: 'LOCAL_NOT_ELIGIBLE', error: 'Node này chưa đạt chuẩn TunLink chính thống mới nhất.' } };
    }
    const attCheck = this._verifyPeerAtt(body?.attestation, myAtt);
    if (!attCheck.ok) {
      return { status: 403, body: { ok: false, code: attCheck.code, error: attCheck.reason } };
    }
    if (!Array.isArray(body?.blocks)) {
      return { status: 400, body: { ok: false, code: 'INVALID_BLOCKS', error: 'Thiếu danh sách block Blockchain.' } };
    }
    const res = this.blockchain.reconcileRemoteChain(body.blocks);
    return {
      status: res.ok ? 200 : 400,
      body: {
        ok: res.ok,
        adopted: Boolean(res.adopted),
        height: this.blockchain.blocks.length,
        reason: res.reason || res.error || ''
      }
    };
  }

  // Connect to a remote Alliance peer/seed URL over Internet (mutual signed handshake + gossip + chain sync)
  async addPeerByUrl(rawUrl, { gossipDepth = 1 } = {}) {
    const url = normalizeAlliancePeerUrl(rawUrl);
    if (!url) {
      return { ok: false, code: 'INVALID_URL', error: 'URL của máy Liên minh không hợp lệ.' };
    }
    const myUrl = this.getEffectivePublicUrl();
    if (myUrl && url === myUrl) {
      return { ok: false, code: 'SELF_URL', error: 'Không thể kết nối tới chính địa chỉ của máy này.' };
    }

    const { handshake, verification } = await this._buildSignedHandshakePayload();
    if (!verification.eligible) {
      return {
        ok: false,
        code: 'OFFICIAL_LATEST_REQUIRED',
        error: verification.reasons?.[0] || 'Máy này chưa đạt chuẩn TunLink chính thống mới nhất.'
      };
    }

    const started = Date.now();
    let res;
    try {
      res = await this.fetchFn(`${url}/api/alliance/p2p/handshake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(handshake),
        signal: AbortSignal.timeout(12000)
      });
    } catch (err) {
      return { ok: false, code: 'PEER_UNREACHABLE', error: `Không kết nối được tới ${url}: ${err.message}` };
    }
    const latencyMs = Date.now() - started;

    let data;
    try {
      data = await res.json();
    } catch {
      return { ok: false, code: 'INVALID_PEER_RESPONSE', error: `Phản hồi không hợp lệ từ ${url} (HTTP ${res.status}).` };
    }

    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        code: data?.code || 'HANDSHAKE_REJECTED',
        error: data?.error || `Peer từ chối kết nối (HTTP ${res.status}).`
      };
    }

    const minVersion = verification.latestOfficialVersion || verification.currentVersion || '';
    const remoteCheck = this._verifySignedHandshake(data.handshake, { myAtt: verification });
    if (!remoteCheck.ok) {
      return { ok: false, code: remoteCheck.code, error: remoteCheck.error };
    }
    if (remoteCheck.payload.walletAddress === this.blockchain.wallet.walletAddress) {
      return { ok: false, code: 'SELF_WALLET', error: 'Địa chỉ này thuộc về chính ví của máy này.' };
    }

    const peer = this._upsertPeerFromHandshake(remoteCheck.payload, { url, latencyMs });
    if (!this.state.bootstrapSeeds.includes(url)) {
      this.state.bootstrapSeeds.push(url);
      this._saveState();
    }

    // Sync Blockchain bidirectionally with this peer
    let syncedBlocks = 0;
    try {
      const chainRes = await this.fetchFn(`${url}/api/alliance/p2p/chain`, {
        method: 'GET',
        signal: AbortSignal.timeout(12000)
      });
      if (chainRes.ok) {
        const chainData = await chainRes.json();
        if (Array.isArray(chainData?.blocks)) {
          const prevHeight = this.blockchain.blocks.length;
          const rec = this.blockchain.reconcileRemoteChain(chainData.blocks);
          if (rec.ok && rec.adopted) {
            syncedBlocks = Math.max(0, this.blockchain.blocks.length - prevHeight);
          }
          // If our local chain is ahead, gossip it back so the peer gets our blocks too!
          if (this.blockchain.blocks.length > chainData.blocks.length) {
            await this._gossipChainToPeer(url).catch(() => {});
          }
        }
      }
    } catch {
      // Non-fatal; will retry on next sync
    }

    // Gossip discovery: connect to newly discovered peers advertised by this peer (depth 1)
    if (gossipDepth > 0 && Array.isArray(remoteCheck.payload.knownPeers)) {
      const knownUrls = new Set(Object.values(this.state.peers).map((p) => p.url).filter(Boolean));
      const candidates = remoteCheck.payload.knownPeers
        .map((kp) => normalizeAlliancePeerUrl(kp?.url || ''))
        .filter((u) => u && u !== url && u !== myUrl && !knownUrls.has(u))
        .slice(0, 4);
      for (const discoveredUrl of candidates) {
        await this.addPeerByUrl(discoveredUrl, { gossipDepth: 0 }).catch(() => {});
      }
    }

    return {
      ok: true,
      peer,
      syncedBlocks,
      chainHeight: this.blockchain.blocks.length
    };
  }

  removePeer({ walletAddress = '', url = '' } = {}) {
    const normUrl = normalizeAlliancePeerUrl(url);
    if (walletAddress && this.state.peers[walletAddress]) {
      const peerUrl = this.state.peers[walletAddress].url;
      delete this.state.peers[walletAddress];
      if (peerUrl) {
        this.state.bootstrapSeeds = this.state.bootstrapSeeds.filter((u) => u !== peerUrl);
      }
    }
    if (normUrl) {
      this.state.bootstrapSeeds = this.state.bootstrapSeeds.filter((u) => u !== normUrl);
      for (const [addr, p] of Object.entries(this.state.peers)) {
        if (p?.url === normUrl) delete this.state.peers[addr];
      }
    }
    this._saveState();
    return { ok: true };
  }

  async _gossipChainToPeer(url) {
    const { signed } = await this._createMySignedAttestation({ force: false });
    await this.fetchFn(`${url}/api/alliance/p2p/chain/gossip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attestation: signed,
        blocks: this.blockchain.getChainExport()
      }),
      signal: AbortSignal.timeout(10000)
    });
  }

  async _broadcastChainToOnlinePeers() {
    const targets = Object.values(this.state.peers)
      .filter((p) => p?.online && p?.url)
      .slice(0, 12);
    await Promise.allSettled(targets.map((p) => this._gossipChainToPeer(p.url)));
  }

  async syncPeersAndChain() {
    const urls = new Set([
      ...this.state.bootstrapSeeds,
      ...Object.values(this.state.peers)
        .map((p) => p?.url)
        .filter(Boolean)
    ]);
    let syncedPeers = 0;
    for (const url of urls) {
      const r = await this.addPeerByUrl(url, { gossipDepth: 1 }).catch(() => ({ ok: false }));
      if (r.ok) {
        syncedPeers += 1;
      } else {
        for (const p of Object.values(this.state.peers)) {
          if (p?.url === url) p.online = false;
        }
      }
    }
    this._saveState();
    return {
      ok: true,
      syncedPeers,
      chainHeight: this.blockchain.blocks.length,
      peers: this._getPeersList()
    };
  }

  // PROVIDER SIDE: Execute an incoming Alliance AI compute job (supports both Public Token Alliance & Private Friend Group Zero-Token!)
  async handleP2pExecute(body) {
    const { jobRequest, prompt, systemPrompt = '', requesterChain = null, groupId = '', groupProof = '' } = body || {};
    if (!jobRequest || typeof jobRequest !== 'object' || !prompt || !String(prompt).trim()) {
      return { status: 400, body: { ok: false, code: 'INVALID_JOB_REQUEST', error: 'Thiếu yêu cầu công việc hoặc prompt.' } };
    }

    // 0. Zero-trust media boundary: never expose internal image/video URLs or files on incoming P2P Alliance/Friend Group compute
    if (/\/api\/chat\/attachments\/att-/i.test(String(prompt)) || /file:\/\/\/[^\s]+/i.test(String(prompt))) {
      return {
        status: 403,
        body: { ok: false, code: 'INTERNAL_MEDIA_BLOCKED', error: 'Không cho phép truyền tham chiếu media nội bộ qua Liên minh / Nhóm bạn.' }
      };
    }

    const reqGroupId = String(groupId || jobRequest.groupId || '').trim();
    const isPrivateGroup = Boolean(reqGroupId);
    let activeGroup = null;

    if (isPrivateGroup) {
      activeGroup = this.state.privateGroups?.[reqGroupId] || null;
      if (!activeGroup) {
        return { status: 403, body: { ok: false, code: 'GROUP_NOT_FOUND', error: 'Mạng lưới riêng này không tồn tại trên máy đích.' } };
      }
      if (!activeGroup.active) {
        return { status: 403, body: { ok: false, code: 'GROUP_LEFT', error: 'Chủ máy đã rút khỏi nhóm bạn riêng này.' } };
      }
    } else {
      if (!this.state.joined) {
        return { status: 403, body: { ok: false, code: 'ALLIANCE_NOT_JOINED', error: 'Node này hiện không tham gia Liên minh Swarm.' } };
      }
    }

    // 1. Verify Ed25519 signature of jobRequest
    const { signature, ...reqPayload } = jobRequest;
    if (reqPayload.chainId !== ALLIANCE_CHAIN_ID || reqPayload.type !== 'JOB_REQUEST') {
      return { status: 400, body: { ok: false, code: 'INVALID_REQUEST_TYPE', error: 'Gói JOB_REQUEST không hợp lệ.' } };
    }
    if (!reqPayload.requesterPubKeyPem || deriveWalletAddress(reqPayload.requesterPubKeyPem) !== reqPayload.requesterAddress) {
      return { status: 403, body: { ok: false, code: 'INVALID_WALLET', error: 'Ví người gửi không khớp khóa công khai.' } };
    }
    if (!verifyPayloadSignature(reqPayload.requesterPubKeyPem, reqPayload, signature)) {
      return { status: 403, body: { ok: false, code: 'INVALID_REQUEST_SIGNATURE', error: 'Chữ ký Ed25519 của JOB_REQUEST không hợp lệ.' } };
    }
    if (reqPayload.requesterAddress === this.blockchain.wallet.walletAddress) {
      return { status: 403, body: { ok: false, code: 'SELF_DEALING_FORBIDDEN', error: 'Không cho phép tự gửi việc cho chính ví của mình.' } };
    }
    if (reqPayload.providerAddress && reqPayload.providerAddress !== this.blockchain.wallet.walletAddress) {
      return { status: 403, body: { ok: false, code: 'PROVIDER_MISMATCH', error: 'JOB_REQUEST không dành cho địa chỉ ví của máy này.' } };
    }
    if (sha256Hex(String(prompt)) !== reqPayload.promptHash) {
      return { status: 400, body: { ok: false, code: 'PROMPT_HASH_MISMATCH', error: 'Nội dung prompt bị thay đổi so với chữ ký promptHash.' } };
    }
    if (Math.abs(Date.now() - Number(reqPayload.timestamp || 0)) > MAX_PEER_TIMESTAMP_DRIFT_MS) {
      return { status: 403, body: { ok: false, code: 'STALE_REQUEST', error: 'Yêu cầu đã hết hạn thời gian (anti-replay).' } };
    }
    if (this.inflightJobIds.has(reqPayload.jobId) || this.blockchain.ledgerState.settledJobIds.has(reqPayload.jobId)) {
      return { status: 409, body: { ok: false, code: 'DUPLICATE_JOB_ID', error: 'Mã công việc (jobId) đã tồn tại hoặc đang chạy.' } };
    }

    let myAtt = null;
    const budget = Math.floor(Number(reqPayload.maxTokenBudget || 0));

    if (isPrivateGroup) {
      // Private Friend Group auth: constant-time HMAC-SHA256(inviteSecret) + member blocklist check — ZERO TOKEN BILLING!
      const proofValid = verifyGroupProof(
        activeGroup.inviteSecret,
        {
          groupId: reqGroupId,
          walletAddress: reqPayload.requesterAddress,
          refId: reqPayload.jobId,
          timestamp: reqPayload.timestamp
        },
        groupProof
      );
      if (!proofValid) {
        return { status: 403, body: { ok: false, code: 'INVALID_GROUP_PROOF', error: 'Mã xác thực nhóm bạn riêng không hợp lệ.' } };
      }
      const existingMember = activeGroup.members?.[reqPayload.requesterAddress];
      if (existingMember?.blocked) {
        return { status: 403, body: { ok: false, code: 'GROUP_MEMBER_BLOCKED', error: 'Thành viên này đã bị chủ máy chặn trong nhóm riêng.' } };
      }
    } else {
      // Public Global Alliance: STRICT Official & Latest Attestation + Blockchain Balance & Give-to-Get!
      myAtt = await this.attestation.verify({ force: false });
      if (!myAtt.eligible) {
        return {
          status: 403,
          body: { ok: false, code: 'LOCAL_NOT_ELIGIBLE', error: 'Node cung cấp chưa đạt chuẩn TunLink chính thống mới nhất.' }
        };
      }

      const attCheck = this._verifyPeerAtt(reqPayload.attestation, myAtt, reqPayload.requesterAddress);
      if (!attCheck.ok) {
        return {
          status: 403,
          body: {
            ok: false,
            code: attCheck.code || 'PEER_ATTESTATION_FAILED',
            error: `Chỉ hỗ trợ máy chạy TunLink chính thống mới nhất: ${attCheck.reason}`
          }
        };
      }

      if (Array.isArray(requesterChain) && requesterChain.length > 0) {
        const rec = this.blockchain.reconcileRemoteChain(requesterChain);
        if (!rec.ok) {
          return {
            status: 403,
            body: {
              ok: false,
              code: 'TAMPERED_REQUESTER_CHAIN',
              error: `Từ chối vì chuỗi Blockchain của người gửi không hợp lệ / bị giả mạo: ${rec.reason || rec.error}`
            }
          };
        }
      }

      if (budget < MIN_JOB_TOKENS) {
        return {
          status: 400,
          body: { ok: false, code: 'BUDGET_TOO_LOW', error: `Ngân sách tối thiểu cho mỗi tác vụ là ${MIN_JOB_TOKENS} TLT.` }
        };
      }
      const spendCheck = this.blockchain.canSpendTokens(reqPayload.requesterAddress, budget);
      if (!spendCheck.allowed) {
        return {
          status: 402,
          body: {
            ok: false,
            code: spendCheck.code || 'INSUFFICIENT_ALLIANCE_TOKENS',
            error: spendCheck.reason || 'Số dư Token Blockchain không đủ hoặc đã hết quỹ miễn phí 10M mà chưa đóng góp.'
          }
        };
      }
    }

    // 5. Enforce Local Resource Sharing Policy (Paid CLI/API Cutoff + Thermal + Owner Priority + Sandbox)
    const [localResources, telemetry] = await Promise.all([
      this.collectLocalResources(),
      this.getLiveTelemetry().catch(() => ({}))
    ]);
    const gpuTempC = Number(telemetry?.gpu?.tempC || telemetry?.gpuTempC || 0);
    const localBusy = Boolean(this.isLocalSwarmBusy?.());

    const policyCheck = this.evaluateIncomingResourcePolicy({
      engineType: reqPayload.engineType || 'local-ai',
      providerId: body.providerId || '',
      modelName: reqPayload.preferredModel || '',
      maxTokenBudget: budget,
      localResources,
      gpuTempC,
      localBusy,
      isPrivateGroup
    });
    if (!policyCheck.allowed) {
      return {
        status: 403,
        body: { ok: false, code: policyCheck.code, error: policyCheck.reason }
      };
    }

    // 6. Execute AI inference strictly using the policy-approved engine & model
    this.activeIncomingJobs += 1;
    this.inflightJobIds.add(reqPayload.jobId);
    const startedAt = Date.now();
    const requesterLabel = activeGroup
      ? (activeGroup.name || 'Nhóm bạn')
      : (this.state.peers?.[reqPayload.requesterAddress]?.nodeName || body.requesterName || reqPayload.requesterAddress.slice(0, 14));
    const flowSource = isPrivateGroup ? 'friend-group' : 'alliance';
    const inboundShield = guardBoundaryPayload({
      boundary: isPrivateGroup ? 'friend-group-in' : 'alliance-in',
      prompt: String(prompt),
      systemPrompt: String(systemPrompt || ''),
      taskId: `${isPrivateGroup ? 'group' : 'alliance'}-in:${reqPayload.requesterAddress}`,
      maxRunsPerHour: 180,
      checkLoop: true
    });
    if (!inboundShield.ok) {
      return {
        status: inboundShield.guard === 'loop' ? 429 : 403,
        body: { ok: false, code: inboundShield.code || 'SHIELD_BLOCKED', error: `[Swarm Shield] ${inboundShield.reason}` }
      };
    }
    const safeInboundPrompt = inboundShield.prompt;
    const safeInboundSystemPrompt = inboundShield.systemPrompt;
    const inbound = this.resolveInboundProfile
      ? this.resolveInboundProfile({ source: flowSource })
      : {
          profileId: 'external-inbound',
          isExternalInbound: true,
          lockMemoryProfile: true,
          policy: { swarm_shield_strict: true, owner_dev_mode: false, allow_internal_code_graph: false }
        };
    this.activeIncomingBySource[flowSource] = Number(this.activeIncomingBySource[flowSource] || 0) + 1;
    const flowId = this.matrix?.beginFlow?.({
      fromNodeId: isPrivateGroup ? '__friend_group__' : '__alliance_peer__',
      fromNodeName: requesterLabel,
      toNodeId: this.getConfig?.()?.nodeId || '',
      toNodeName: this.getConfig?.()?.nodeName || '',
      actionType: isPrivateGroup ? 'group-api' : 'alliance-api',
      source: flowSource,
      engine: policyCheck.resolvedEngine || '',
      model: policyCheck.resolvedModel || '',
      detail: `${isPrivateGroup ? 'Nhóm bạn' : 'Liên minh'} [${inbound.profileId}] • ${String(reqPayload.jobId || '').slice(0, 14)}${budget ? ` • ${budget} TLT` : ''}`
    });
    try {
      const messages = [];
      if (safeInboundSystemPrompt && String(safeInboundSystemPrompt).trim()) {
        messages.push({ role: 'system', content: String(safeInboundSystemPrompt).trim().slice(0, 4000) });
      }
      messages.push({ role: 'user', content: String(safeInboundPrompt).slice(0, 24000) });

      let output = '';
      let promptTokens = estimateTokens(messages.map((m) => m.content).join('\n'));
      let completionTokens = 0;
      let usedModel = policyCheck.resolvedModel || '';
      const usedEngine = policyCheck.resolvedEngine;

      if (usedEngine === 'local-ai') {
        if (typeof this.callLocalOllama !== 'function') {
          throw new Error('Local Ollama executor chưa được cấu hình trên máy này.');
        }
        const aiRes = await this.callLocalOllama({
          model: usedModel,
          messages,
          targetNodeId: policyCheck.resolvedNodeId || '',
          maxTokens: this.state.policy.maxTokensPerJob,
          memoryProfile: inbound.profileId,
          swarmShieldStrict: inbound.policy.swarm_shield_strict,
          ownerDevMode: false,
          allowInternalCodeGraph: false
        });
        output = typeof aiRes === 'string' ? aiRes : String(aiRes?.content || aiRes?.output || '');
        if (Number(aiRes?.promptTokens) > 0) promptTokens = Math.floor(Number(aiRes.promptTokens));
        completionTokens = Number(aiRes?.completionTokens) > 0 ? Math.floor(Number(aiRes.completionTokens)) : estimateTokens(output);
        if (aiRes?.model) usedModel = aiRes.model;
      } else if (usedEngine === 'external-api') {
        if (typeof this.callExternalApi !== 'function') {
          throw new Error('External API executor không khả dụng.');
        }
        const aiRes = await this.callExternalApi({
          messages,
          prompt: String(safeInboundPrompt),
          providerId: policyCheck.resolvedProviderId,
          model: usedModel,
          memoryProfile: inbound.profileId,
          swarmShieldStrict: inbound.policy.swarm_shield_strict,
          ownerDevMode: false,
          allowInternalCodeGraph: false
        });
        output = String(aiRes?.content || aiRes?.text || '');
        completionTokens = estimateTokens(output);
        if (aiRes?.model) usedModel = aiRes.model;
      } else {
        if (typeof this.runCliEngine !== 'function') {
          throw new Error(`CLI executor "${usedEngine}" không khả dụng.`);
        }
        const cliRes = await this.runCliEngine({
          engine: usedEngine,
          prompt: String(safeInboundPrompt),
          model: usedModel
        });
        output = typeof cliRes === 'string' ? cliRes : String(cliRes?.output || cliRes?.content || '');
        completionTokens = estimateTokens(output);
      }

      const estimatedTokens = Math.max(1, promptTokens + completionTokens);
      const rawCost = calculateComputeCost({
        promptTokens,
        completionTokens,
        engineType: usedEngine,
        modelName: usedModel
      });
      const billedTokens = isPrivateGroup ? 0 : Math.max(MIN_JOB_TOKENS, Math.min(budget, rawCost));
      const requestHash = sha256Hex(canonicalJson(jobRequest));
      const resultHash = sha256Hex(output);
      const signedProviderAtt = myAtt ? this.attestation.createSignedAttestation(this.blockchain.wallet, myAtt) : null;

      const jobResult = this.blockchain.createSignedJobResult({
        jobId: reqPayload.jobId,
        requestHash,
        requesterAddress: reqPayload.requesterAddress,
        resultHash,
        promptTokens,
        completionTokens,
        billedTokens,
        engineType: usedEngine,
        modelName: usedModel,
        attestation: signedProviderAtt
      });

      const durationMs = Date.now() - startedAt;
      if (flowId) {
        this.matrix?.endFlow?.(flowId, {
          status: 'done',
          engine: usedEngine,
          model: usedModel,
          detail: `${isPrivateGroup ? 'Nhóm bạn' : 'Liên minh'} → ${usedModel || usedEngine || 'AI'} • ${Math.round(durationMs / 100) / 10}s`
        });
      }

      if (isPrivateGroup && activeGroup) {
        // Record transparent Receive/Help log inside the Private Friend Group (0 Token charged!)
        this._recordGroupActivity(activeGroup, {
          direction: 'received',
          peerAddress: reqPayload.requesterAddress,
          peerName: activeGroup.members?.[reqPayload.requesterAddress]?.nodeName || body.requesterName || reqPayload.requesterAddress.slice(0, 14),
          engineType: usedEngine,
          modelName: usedModel,
          promptTokens,
          completionTokens,
          estimatedTokens,
          billedTokens: 0,
          durationMs
        });
        this.state.jobs.unshift({
          id: reqPayload.jobId,
          direction: 'provided',
          billingMode: 'group-free',
          groupId: activeGroup.groupId,
          groupName: activeGroup.name,
          status: 'settled',
          peerAddress: reqPayload.requesterAddress,
          peerName: activeGroup.members?.[reqPayload.requesterAddress]?.nodeName || body.requesterName || reqPayload.requesterAddress.slice(0, 14),
          engineType: usedEngine,
          modelName: usedModel,
          promptTokens,
          completionTokens,
          billedTokens: 0,
          txId: '',
          durationMs,
          createdAt: startedAt,
          finishedAt: Date.now()
        });
        this._saveState();
      } else {
        this.pendingProviderJobs.set(reqPayload.jobId, {
          jobRequest,
          jobResult,
          startedAt,
          durationMs,
          createdAt: Date.now()
        });
      }

      return {
        status: 200,
        body: {
          ok: true,
          billingMode: isPrivateGroup ? 'group-free' : 'blockchain-token',
          groupId: isPrivateGroup ? reqGroupId : '',
          inboundProfile: inbound.profileId,
          output,
          jobResult,
          durationMs
        }
      };
    } catch (err) {
      if (flowId) this.matrix?.endFlow?.(flowId, { status: 'error', detail: err.message || 'Lỗi thực thi' });
      return {
        status: 500,
        body: { ok: false, code: 'EXECUTION_FAILED', error: err.message || 'Lỗi thực thi tác vụ AI trên máy cung cấp.' }
      };
    } finally {
      this.activeIncomingJobs = Math.max(0, this.activeIncomingJobs - 1);
      this.activeIncomingBySource[flowSource] = Math.max(0, Number(this.activeIncomingBySource[flowSource] || 0) - 1);
      this.inflightJobIds.delete(reqPayload.jobId);
    }
  }

  // PROVIDER SIDE: Receive Requester's signed RECEIPT_ACK and commit dual-signed COMPUTE_SETTLE block
  async handleP2pSettle(body) {
    const { jobRequest, jobResult, receiptAck } = body || {};
    if (!jobRequest || !jobResult || !receiptAck) {
      return { status: 400, body: { ok: false, code: 'MISSING_SETTLE_PAYLOAD', error: 'Thiếu biên lai ký 2 chiều.' } };
    }

    const myAtt = await this.attestation.verify({ force: false });
    const signedAtt = this.attestation.createSignedAttestation(this.blockchain.wallet, myAtt);

    const settled = this.blockchain.settleComputeJob({
      jobRequest,
      jobResult,
      receiptAck,
      proposerAttestation: signedAtt
    });
    if (!settled.ok) {
      return { status: 400, body: { ok: false, code: settled.code, error: settled.error } };
    }

    const pending = this.pendingProviderJobs.get(jobRequest.jobId);
    this.pendingProviderJobs.delete(jobRequest.jobId);

    this._rollDailyStatsIfNeeded();
    this.state.dailyStats.sharedTokensUsed += Number(settled.tx.billedTokens || 0);
    this.state.dailyStats.providedJobs += 1;

    const peer = this.state.peers[jobRequest.requesterAddress];
    this.state.jobs.unshift({
      id: jobRequest.jobId,
      direction: 'provided',
      status: 'settled',
      peerAddress: jobRequest.requesterAddress,
      peerName: peer?.nodeName || jobRequest.requesterAddress.slice(0, 14),
      engineType: jobResult.engineType,
      modelName: jobResult.modelName,
      promptTokens: jobResult.promptTokens,
      completionTokens: jobResult.completionTokens,
      billedTokens: settled.tx.billedTokens,
      txId: settled.tx.id,
      blockIndex: settled.block.index,
      blockHash: settled.block.hash,
      durationMs: pending?.durationMs || 0,
      createdAt: pending?.startedAt || Date.now(),
      finishedAt: Date.now()
    });
    this._saveState();

    // Gossip the newly mined block to connected peers asynchronously
    this._broadcastChainToOnlinePeers().catch(() => {});

    return {
      status: 200,
      body: {
        ok: true,
        block: settled.block,
        tx: settled.tx,
        chainExport: this.blockchain.getChainExport(),
        providerAccount: settled.providerAccount,
        requesterAccount: settled.requesterAccount
      }
    };
  }

  _selectCandidatePeers({ targetPeerAddress = '', preferredModel = '', engineType = 'local-ai', count = 1, groupId = '' } = {}) {
    const myAddr = this.blockchain.wallet.walletAddress;
    let sourceList = [];
    if (groupId) {
      const grp = this.state.privateGroups?.[groupId];
      if (!grp || !grp.active) return [];
      sourceList = Object.values(grp.members || {}).filter(
        (m) => m && m.online && !m.blocked && m.url && m.walletAddress !== myAddr
      );
    } else {
      sourceList = Object.values(this.state.peers).filter(
        (p) => p && p.online && p.joined !== false && p.url && p.attestationVerified && p.walletAddress !== myAddr
      );
    }

    if (targetPeerAddress) {
      const exact = sourceList.find((p) => p.walletAddress === targetPeerAddress);
      return exact ? [exact] : [];
    }

    const scored = sourceList.map((p) => {
      let score = Number(p.reputation || 100);
      if (Array.isArray(p.engines) && p.engines.includes(engineType)) score += 30;
      if (preferredModel && Array.isArray(p.models)) {
        if (p.models.some((m) => m.toLowerCase() === preferredModel.toLowerCase())) score += 50;
        else if (p.models.some((m) => m.toLowerCase().includes(preferredModel.toLowerCase()))) score += 25;
      }
      score += Math.min(25, Number(p.vramGb || 0));
      if (typeof p.latencyMs === 'number') score -= Math.min(30, p.latencyMs / 50);
      return { peer: p, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, count)).map((x) => x.peer);
  }

  async _dispatchSinglePeer({
    peer,
    prompt,
    systemPrompt = '',
    taskType = 'general',
    preferredModel = '',
    engineType = 'local-ai',
    maxTokenBudget = 4000,
    signedAtt = null,
    group = null,
    projectName = '',
    projectPath = ''
  }) {
    const isPrivateGroup = Boolean(group && group.groupId);
    const jobId = `ally-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const budget = isPrivateGroup ? 0 : Math.max(MIN_JOB_TOKENS, Math.floor(Number(maxTokenBudget) || 4000));

    // ALWAYS sanitize outbound prompt & systemPrompt to prevent leaking secrets/passwords/API keys/local paths!
    const cleanPromptRes = sanitizeTextForAlliance(prompt, { projectPath });
    const cleanSysRes = sanitizeTextForAlliance(systemPrompt, { projectPath });
    const outboundPrompt = cleanPromptRes.sanitizedText;
    const outboundSys = cleanSysRes.sanitizedText;
    const redactedCount = cleanPromptRes.redactedCount + cleanSysRes.redactedCount;
    const redactedTypes = Array.from(new Set([...cleanPromptRes.redactedTypes, ...cleanSysRes.redactedTypes]));

    if (!isPrivateGroup) {
      const escrow = this.blockchain.reserveEscrow(jobId, budget);
      if (!escrow.ok) {
        throw Object.assign(new Error(escrow.reason || 'Không đủ số dư Token khả dụng.'), {
          code: escrow.code || 'INSUFFICIENT_ALLIANCE_TOKENS'
        });
      }
    }

    const startedAt = Date.now();
    try {
      const jobRequest = this.blockchain.createSignedJobRequest({
        jobId,
        providerAddress: peer.walletAddress,
        promptHash: sha256Hex(outboundPrompt),
        maxTokenBudget: budget,
        taskType,
        preferredModel,
        engineType,
        attestation: signedAtt
      });

      const groupProof = isPrivateGroup
        ? computeGroupProof(group.inviteSecret, {
            groupId: group.groupId,
            walletAddress: this.blockchain.wallet.walletAddress,
            refId: jobRequest.jobId,
            timestamp: jobRequest.timestamp
          })
        : '';

      const cfg = this.getConfig() || {};
      const execBody = {
        jobRequest,
        prompt: outboundPrompt,
        systemPrompt: outboundSys,
        requesterName: cfg.nodeName || 'TunLink-Node'
      };
      if (isPrivateGroup) {
        execBody.groupId = group.groupId;
        execBody.groupProof = groupProof;
      } else {
        execBody.requesterChain = this.blockchain.getChainExport();
      }

      const execRes = await this.fetchFn(`${peer.url}/api/alliance/p2p/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(execBody),
        signal: AbortSignal.timeout(180000)
      });

      const execData = await execRes.json().catch(() => ({}));
      if (!execRes.ok || !execData?.ok) {
        throw Object.assign(new Error(execData?.error || `Peer ${peer.nodeName} từ chối tác vụ (HTTP ${execRes.status}).`), {
          code: execData?.code || 'PEER_EXECUTION_FAILED'
        });
      }

      const { output = '', jobResult } = execData;
      if (!jobResult || typeof jobResult !== 'object') {
        throw new Error('Peer không trả về biên lai ký số JOB_RESULT.');
      }

      // Verify Provider's Ed25519 signature & result integrity!
      const { signature: resSig, ...resPayload } = jobResult;
      if (deriveWalletAddress(resPayload.providerPubKeyPem) !== peer.walletAddress) {
        throw new Error('Khóa công khai của peer trả về không khớp ví đã liên kết.');
      }
      if (!verifyPayloadSignature(resPayload.providerPubKeyPem, resPayload, resSig)) {
        throw new Error('Chữ ký mật mã Ed25519 của kết quả AI từ peer không hợp lệ.');
      }
      if (sha256Hex(String(output)) !== resPayload.resultHash) {
        throw new Error('Hash kết quả AI không khớp (dữ liệu bị thay đổi trên đường truyền).');
      }

      const durationMs = Date.now() - startedAt;

      if (isPrivateGroup) {
        const estTok = Math.max(1, Number(resPayload.promptTokens || 0) + Number(resPayload.completionTokens || 0));
        this._recordGroupActivity(group, {
          direction: 'sent',
          peerAddress: peer.walletAddress,
          peerName: peer.nodeName,
          engineType: resPayload.engineType,
          modelName: resPayload.modelName,
          promptTokens: resPayload.promptTokens,
          completionTokens: resPayload.completionTokens,
          estimatedTokens: estTok,
          billedTokens: 0,
          redactedCount,
          projectName,
          durationMs
        });

        const jobRecord = {
          id: jobId,
          direction: 'requested',
          billingMode: 'group-free',
          groupId: group.groupId,
          groupName: group.name,
          status: 'settled',
          peerAddress: peer.walletAddress,
          peerName: peer.nodeName,
          engineType: resPayload.engineType,
          modelName: resPayload.modelName,
          promptPreview: outboundPrompt.slice(0, 180),
          output: String(output),
          promptTokens: resPayload.promptTokens,
          completionTokens: resPayload.completionTokens,
          estimatedTokens: estTok,
          billedTokens: 0,
          redactedCount,
          redactedTypes,
          projectName,
          txId: '',
          durationMs,
          createdAt: startedAt,
          finishedAt: Date.now()
        };
        this.state.jobs.unshift(jobRecord);
        this._saveState();
        return jobRecord;
      }

      if (resPayload.billedTokens > budget || resPayload.billedTokens < MIN_JOB_TOKENS) {
        throw new Error(`Số Token peer tính (${resPayload.billedTokens}) vượt ngân sách cho phép (${budget}).`);
      }

      // Public Global Alliance: Sign RECEIPT_ACK and settle on both sides' Blockchains!
      const receiptAck = this.blockchain.createSignedReceiptAck({
        jobId,
        resultHash: resPayload.resultHash,
        providerAddress: peer.walletAddress,
        billedTokens: resPayload.billedTokens
      });

      let settleBlock = null;
      let settleTx = null;
      try {
        const settleRes = await this.fetchFn(`${peer.url}/api/alliance/p2p/settle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobRequest, jobResult, receiptAck }),
          signal: AbortSignal.timeout(20000)
        });
        const settleData = await settleRes.json().catch(() => ({}));
        if (settleRes.ok && settleData?.ok && Array.isArray(settleData.chainExport)) {
          const rec = this.blockchain.reconcileRemoteChain(settleData.chainExport);
          if (rec.ok && rec.adopted) {
            settleBlock = settleData.block;
            settleTx = settleData.tx;
          }
        }
      } catch {
        // Fallback: mine locally below if provider settle endpoint timed out
      }

      if (!settleTx && !this.blockchain.ledgerState.settledJobIds.has(jobId)) {
        const localSettle = this.blockchain.settleComputeJob({
          jobRequest,
          jobResult,
          receiptAck,
          proposerAttestation: signedAtt
        });
        if (!localSettle.ok) {
          throw new Error(`Lỗi ghi giao dịch lên Blockchain cục bộ: ${localSettle.error}`);
        }
        settleBlock = localSettle.block;
        settleTx = localSettle.tx;
        this._broadcastChainToOnlinePeers().catch(() => {});
      }

      if (this.state.peers[peer.walletAddress]) {
        this.state.peers[peer.walletAddress].reputation = Math.min(200, (this.state.peers[peer.walletAddress].reputation || 100) + 2);
        this.state.peers[peer.walletAddress].lastSeenAt = Date.now();
      }

      const jobRecord = {
        id: jobId,
        direction: 'requested',
        billingMode: 'blockchain-token',
        groupId: '',
        groupName: '',
        status: 'settled',
        peerAddress: peer.walletAddress,
        peerName: peer.nodeName,
        engineType: resPayload.engineType,
        modelName: resPayload.modelName,
        promptPreview: outboundPrompt.slice(0, 180),
        output: String(output),
        promptTokens: resPayload.promptTokens,
        completionTokens: resPayload.completionTokens,
        billedTokens: resPayload.billedTokens,
        redactedCount,
        redactedTypes,
        projectName,
        txId: settleTx?.id || '',
        blockIndex: settleBlock?.index ?? this.blockchain.blocks.length - 1,
        blockHash: settleBlock?.hash || this.blockchain.blocks[this.blockchain.blocks.length - 1]?.hash || '',
        durationMs,
        createdAt: startedAt,
        finishedAt: Date.now()
      };

      this.state.jobs.unshift(jobRecord);
      this._saveState();
      return jobRecord;
    } finally {
      if (!isPrivateGroup) {
        this.blockchain.releaseEscrow(jobId);
      }
    }
  }

  // REQUESTER SIDE: Dispatch a task to either a Private Friend Group (0 Token) or the Public Global Swarm Alliance (Blockchain Token)
  async dispatchJob({
    prompt = '',
    systemPrompt = '',
    taskType = 'general',
    preferredModel = '',
    engineType = 'local-ai',
    targetPeerAddress = '',
    mode = 'auto',
    maxTokenBudget = 4000,
    swarmPeersCount = 2,
    groupId = '',
    projectName = '',
    projectPath = '',
    hasMedia = false,
    attachments = [],
    images = []
  } = {}) {
    if (hasMedia || (Array.isArray(attachments) && attachments.length > 0) || (Array.isArray(images) && images.length > 0)) {
      return {
        ok: false,
        code: 'MEDIA_BLOCKED_FOR_ALLIANCE',
        error: '🛡️ Bảo mật nội bộ: Ảnh/video chat không bao giờ được gửi ra Liên minh hoặc Nhóm bạn.'
      };
    }
    const rawCleanPrompt = stripMediaPayloadsForAlliance(String(prompt || '').trim());
    const rawCleanSystemPrompt = stripMediaPayloadsForAlliance(String(systemPrompt || ''));
    if (!rawCleanPrompt) {
      return { ok: false, code: 'EMPTY_PROMPT', error: 'Vui lòng nhập yêu cầu cần Liên minh hỗ trợ.' };
    }
    const cleanGroupId = String(groupId || '').trim();
    const outboundShield = guardBoundaryPayload({
      boundary: cleanGroupId ? 'friend-group-out' : 'alliance-out',
      prompt: rawCleanPrompt,
      systemPrompt: rawCleanSystemPrompt,
      paths: projectPath ? [projectPath] : [],
      taskId: `${cleanGroupId ? 'group' : 'alliance'}-out:${cleanGroupId || 'global'}`,
      maxRunsPerHour: 180,
      checkLoop: true
    });
    if (!outboundShield.ok) {
      return {
        ok: false,
        code: outboundShield.code || 'SHIELD_BLOCKED',
        error: `[Swarm Shield] ${outboundShield.reason}`
      };
    }
    const cleanPrompt = outboundShield.prompt;
    const cleanSystemPrompt = outboundShield.systemPrompt;
    let activeGroup = null;
    let signedAtt = null;

    if (cleanGroupId) {
      activeGroup = this.state.privateGroups?.[cleanGroupId] || null;
      if (!activeGroup) {
        return { ok: false, code: 'GROUP_NOT_FOUND', error: 'Không tìm thấy mạng lưới nhóm bạn riêng này.' };
      }
      if (!activeGroup.active) {
        return { ok: false, code: 'GROUP_LEFT', error: `Bạn đã rút khỏi nhóm "${activeGroup.name}". Hãy tham gia lại nếu muốn tiếp tục gửi việc.` };
      }
    } else {
      if (!this.state.joined) {
        return {
          ok: false,
          code: 'ALLIANCE_NOT_JOINED',
          error: 'Bạn cần bấm "Tham gia Liên minh Swarm" (hoặc chọn một Nhóm Bạn Riêng 0 Token) trước khi gửi yêu cầu.'
        };
      }

      const { verification, signed } = await this._createMySignedAttestation({ force: false });
      if (!verification.eligible) {
        return {
          ok: false,
          code: 'OFFICIAL_LATEST_REQUIRED',
          error:
            verification.reasons?.[0] ||
            'Yêu cầu phiên bản TunLink chính thống và mới nhất để gửi việc lên Liên minh Toàn cầu.',
          attestation: verification
        };
      }
      signedAtt = signed;

      const totalBudget = Math.max(MIN_JOB_TOKENS, Math.floor(Number(maxTokenBudget) || 4000));
      const spendCheck = this.blockchain.canSpendTokens(this.blockchain.wallet.walletAddress, totalBudget);
      if (!spendCheck.allowed) {
        return {
          ok: false,
          code: spendCheck.code || 'GIVE_TO_GET_LOCKED',
          error: spendCheck.reason,
          account: spendCheck.account
        };
      }
    }

    const totalBudget = activeGroup ? 0 : Math.max(MIN_JOB_TOKENS, Math.floor(Number(maxTokenBudget) || 4000));
    const requestedCount = mode === 'swarm' ? Math.max(2, Math.min(4, Number(swarmPeersCount) || 2)) : 1;
    const candidates = this._selectCandidatePeers({
      targetPeerAddress: mode === 'single' ? targetPeerAddress : '',
      preferredModel,
      engineType,
      count: requestedCount,
      groupId: cleanGroupId
    });

    if (candidates.length === 0) {
      return {
        ok: false,
        code: activeGroup ? 'NO_GROUP_PEERS_ONLINE' : 'NO_ALLIANCE_PEERS',
        error: activeGroup
          ? `Chưa có thành viên nào trong nhóm "${activeGroup.name}" đang online. Hãy chia sẻ mã mời hoặc bấm Đồng bộ nhóm!`
          : 'Chưa có máy Liên minh nào đang online phù hợp. Hãy thêm địa chỉ Peer/Seed hoặc bấm Đồng bộ Mạng!'
      };
    }

    if (mode !== 'swarm' || candidates.length === 1) {
      try {
        const job = await this._dispatchSinglePeer({
          peer: candidates[0],
          prompt: cleanPrompt,
          systemPrompt: cleanSystemPrompt,
          taskType,
          preferredModel,
          engineType,
          maxTokenBudget: totalBudget,
          signedAtt,
          group: activeGroup,
          projectName,
          projectPath
        });
        return {
          ok: true,
          job,
          account: this.blockchain.getAccountState()
        };
      } catch (err) {
        return {
          ok: false,
          code: err.code || 'DISPATCH_FAILED',
          error: err.message || 'Gửi tác vụ lên Liên minh thất bại.',
          account: this.blockchain.getAccountState()
        };
      }
    }

    // Multi-peer Swarm Fan-out mode: run parallel specialist angles across multiple peers!
    const perPeerBudget = activeGroup ? 0 : Math.max(MIN_JOB_TOKENS, Math.floor(totalBudget / candidates.length));
    const roles = [
      'Phân tích kỹ thuật & đề xuất giải pháp chính xác nhất',
      'Phản biện, tìm edge-case, rủi ro bảo mật & tối ưu hiệu năng',
      'Tổng hợp các bước triển khai thực tế & ví dụ cụ thể',
      'Kiểm chứng giả định & đề xuất phương án dự phòng'
    ];

    const settledResults = await Promise.allSettled(
      candidates.map((peer, idx) =>
        this._dispatchSinglePeer({
          peer,
          prompt: `[Vai trò Swarm #${idx + 1}: ${roles[idx % roles.length]}]\n\nYêu cầu:\n${cleanPrompt}`,
          systemPrompt: cleanSystemPrompt,
          taskType,
          preferredModel,
          engineType,
          maxTokenBudget: perPeerBudget,
          signedAtt,
          group: activeGroup,
          projectName,
          projectPath
        })
      )
    );

    const successes = settledResults.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    const failures = settledResults.filter((r) => r.status === 'rejected').map((r) => r.reason?.message || 'Error');

    if (successes.length === 0) {
      return {
        ok: false,
        code: 'SWARM_DISPATCH_FAILED',
        error: `Tất cả máy Liên minh đều lỗi: ${failures.join('; ')}`,
        account: this.blockchain.getAccountState()
      };
    }

    const combinedOutput = successes
      .map((s, idx) => `### 🤖 Máy #${idx + 1}: ${s.peerName} (${s.modelName || s.engineType} • ${activeGroup ? '0 TLT Nhóm Riêng' : `${s.billedTokens} TLT`})\n\n${s.output}`)
      .join('\n\n---\n\n');

    const totalBilled = successes.reduce((sum, s) => sum + Number(s.billedTokens || 0), 0);
    const totalRedacted = successes.reduce((sum, s) => sum + Number(s.redactedCount || 0), 0);
    const summaryJob = {
      id: `ally-swarm-${Date.now()}`,
      direction: 'requested',
      billingMode: activeGroup ? 'group-free' : 'blockchain-token',
      groupId: activeGroup?.groupId || '',
      groupName: activeGroup?.name || '',
      mode: 'swarm',
      status: 'settled',
      peerName: successes.map((s) => s.peerName).join(', '),
      peerCount: successes.length,
      modelName: successes.map((s) => s.modelName).filter(Boolean).join(', '),
      promptPreview: cleanPrompt.slice(0, 180),
      output: combinedOutput,
      billedTokens: totalBilled,
      redactedCount: totalRedacted,
      txId: successes.map((s) => s.txId).filter(Boolean).join(', '),
      durationMs: Math.max(...successes.map((s) => s.durationMs || 0)),
      subJobs: successes,
      partialErrors: failures,
      createdAt: Date.now(),
      finishedAt: Date.now()
    };

    return {
      ok: true,
      job: summaryJob,
      account: this.blockchain.getAccountState()
    };
  }

  // =========================================================================
  // PRIVATE FRIEND ALLIANCE GROUPS (Zero-Token, Invite-Secret HMAC, Send/Receive Fair-Use Log, 1-Click Leave)
  // =========================================================================

  _recordGroupActivity(group, entry) {
    if (!group) return;
    if (!group.members || typeof group.members !== 'object') group.members = {};
    if (!Array.isArray(group.logs)) group.logs = [];

    const peerAddr = String(entry.peerAddress || '').trim();
    if (peerAddr && peerAddr !== this.blockchain.wallet.walletAddress) {
      if (!group.members[peerAddr]) {
        group.members[peerAddr] = {
          walletAddress: peerAddr,
          nodeName: entry.peerName || peerAddr.slice(0, 14),
          url: '',
          online: true,
          blocked: false,
          gpu: 'CPU',
          vramGb: 0,
          models: [],
          engines: ['local-ai'],
          localOnlyMode: true,
          sentToPeerJobs: 0,
          sentToPeerTokens: 0,
          providedToPeerJobs: 0,
          providedToPeerTokens: 0,
          lastSeenAt: Date.now()
        };
      }
      const m = group.members[peerAddr];
      m.lastSeenAt = Date.now();
      const tok = Math.max(0, Number(entry.estimatedTokens || 0));
      if (entry.direction === 'sent') {
        m.sentToPeerJobs = (Number(m.sentToPeerJobs) || 0) + 1;
        m.sentToPeerTokens = (Number(m.sentToPeerTokens) || 0) + tok;
      } else {
        m.providedToPeerJobs = (Number(m.providedToPeerJobs) || 0) + 1;
        m.providedToPeerTokens = (Number(m.providedToPeerTokens) || 0) + tok;
      }
    }

    group.logs.unshift({
      id: `glog-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      direction: entry.direction === 'sent' ? 'sent' : 'received',
      peerAddress: peerAddr,
      peerName: String(entry.peerName || peerAddr.slice(0, 14)),
      engineType: String(entry.engineType || 'local-ai'),
      modelName: String(entry.modelName || ''),
      promptTokens: Math.max(0, Number(entry.promptTokens || 0)),
      completionTokens: Math.max(0, Number(entry.completionTokens || 0)),
      estimatedTokens: Math.max(0, Number(entry.estimatedTokens || 0)),
      billedTokens: 0,
      redactedCount: Math.max(0, Number(entry.redactedCount || 0)),
      projectName: String(entry.projectName || ''),
      durationMs: Math.max(0, Number(entry.durationMs || 0)),
      timestamp: Date.now()
    });
    if (group.logs.length > MAX_GROUP_LOGS) {
      group.logs = group.logs.slice(0, MAX_GROUP_LOGS);
    }
  }

  _serializeGroupForDashboard(group) {
    const members = Object.values(group.members || {}).map((m) => ({
      walletAddress: m.walletAddress,
      nodeName: m.nodeName,
      url: m.url || '',
      online: Boolean(m.online),
      blocked: Boolean(m.blocked),
      gpu: m.gpu || 'CPU',
      vramGb: Number(m.vramGb || 0),
      models: Array.isArray(m.models) ? m.models : [],
      engines: Array.isArray(m.engines) ? m.engines : [],
      localOnlyMode: m.localOnlyMode !== false,
      latencyMs: m.latencyMs ?? null,
      lastSeenAt: m.lastSeenAt || null,
      sentToPeerJobs: Number(m.sentToPeerJobs || 0),
      sentToPeerTokens: Number(m.sentToPeerTokens || 0),
      providedToPeerJobs: Number(m.providedToPeerJobs || 0),
      providedToPeerTokens: Number(m.providedToPeerTokens || 0)
    }));

    const totals = members.reduce(
      (acc, m) => {
        acc.sentJobs += m.sentToPeerJobs;
        acc.sentTokens += m.sentToPeerTokens;
        acc.receivedJobs += m.providedToPeerJobs;
        acc.receivedTokens += m.providedToPeerTokens;
        if (m.online && !m.blocked) acc.onlineMembers += 1;
        return acc;
      },
      { sentJobs: 0, sentTokens: 0, receivedJobs: 0, receivedTokens: 0, onlineMembers: 0 }
    );

    const inviteCode = group.active
      ? encodeGroupInviteCode({
          groupId: group.groupId,
          name: group.name,
          description: group.description,
          inviteSecret: group.inviteSecret,
          seedUrl: this.getEffectivePublicUrl() || group.seedUrl || '',
          creatorWallet: group.creatorWallet,
          creatorName: group.creatorName
        })
      : '';

    return {
      groupId: group.groupId,
      name: group.name,
      description: group.description || '',
      active: Boolean(group.active),
      zeroToken: true,
      creatorWallet: group.creatorWallet,
      creatorName: group.creatorName,
      isCreator: group.creatorWallet === this.blockchain.wallet.walletAddress,
      seedUrl: group.seedUrl || '',
      inviteCode,
      createdAt: group.createdAt,
      joinedAt: group.joinedAt,
      leftAt: group.leftAt || null,
      memberCount: members.length,
      onlineMembers: totals.onlineMembers,
      totals,
      members,
      logs: (Array.isArray(group.logs) ? group.logs : []).slice(0, 60)
    };
  }

  getPrivateGroupsList() {
    return Object.values(this.state.privateGroups || {})
      .sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || (b.joinedAt || 0) - (a.joinedAt || 0))
      .map((g) => this._serializeGroupForDashboard(g));
  }

  createPrivateGroup({ name = '', description = '', seedUrl = '' } = {}) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) {
      return { ok: false, code: 'GROUP_NAME_REQUIRED', error: 'Vui lòng đặt tên cho mạng lưới nhóm bạn riêng.' };
    }
    const cfg = this.getConfig() || {};
    const groupId = `grp-${crypto.randomBytes(6).toString('hex')}`;
    const inviteSecret = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const resolvedSeed = normalizeAlliancePeerUrl(seedUrl || this.getEffectivePublicUrl());

    const group = {
      groupId,
      name: cleanName,
      description: String(description || '').trim().slice(0, 200),
      inviteSecret,
      creatorWallet: this.blockchain.wallet.walletAddress,
      creatorName: cfg.nodeName || 'TunLink-Node',
      seedUrl: resolvedSeed,
      active: true,
      createdAt: now,
      joinedAt: now,
      leftAt: null,
      members: {},
      logs: []
    };

    if (!this.state.privateGroups) this.state.privateGroups = {};
    this.state.privateGroups[groupId] = group;
    this._saveState();

    const serialized = this._serializeGroupForDashboard(group);
    return { ok: true, group: serialized, inviteCode: serialized.inviteCode };
  }

  async joinPrivateGroup({ inviteCode = '', groupId = '', name = '', description = '', inviteSecret = '', seedUrl = '' } = {}) {
    let parsed = null;
    if (inviteCode && String(inviteCode).trim()) {
      parsed = decodeGroupInviteCode(inviteCode);
      if (!parsed) {
        return { ok: false, code: 'INVALID_INVITE_CODE', error: 'Mã mời nhóm bạn không hợp lệ (cần dạng tla-group://...).' };
      }
    } else if (groupId && inviteSecret) {
      parsed = {
        groupId: String(groupId).trim(),
        name: String(name || 'Nhóm Swarm Riêng').trim().slice(0, 80),
        description: String(description || '').trim().slice(0, 200),
        inviteSecret: String(inviteSecret).trim(),
        seedUrl: normalizeAlliancePeerUrl(seedUrl),
        creatorWallet: '',
        creatorName: ''
      };
    } else {
      return { ok: false, code: 'MISSING_INVITE_CODE', error: 'Vui lòng dán Mã mời nhóm bạn (tla-group://...).' };
    }

    if (!this.state.privateGroups) this.state.privateGroups = {};
    const existing = this.state.privateGroups[parsed.groupId];
    const now = Date.now();
    const group = existing
      ? {
          ...existing,
          name: parsed.name || existing.name,
          description: parsed.description || existing.description,
          inviteSecret: parsed.inviteSecret,
          seedUrl: parsed.seedUrl || existing.seedUrl || '',
          active: true,
          leftAt: null,
          joinedAt: now
        }
      : {
          groupId: parsed.groupId,
          name: parsed.name,
          description: parsed.description,
          inviteSecret: parsed.inviteSecret,
          creatorWallet: parsed.creatorWallet || '',
          creatorName: parsed.creatorName || '',
          seedUrl: parsed.seedUrl || '',
          active: true,
          createdAt: now,
          joinedAt: now,
          leftAt: null,
          members: {},
          logs: []
        };

    this.state.privateGroups[parsed.groupId] = group;
    this._saveState();

    let syncError = '';
    if (group.seedUrl && group.seedUrl !== this.getEffectivePublicUrl()) {
      const h = await this._connectGroupPeer(group, group.seedUrl, { gossipDepth: 1 });
      if (!h.ok) syncError = h.error || '';
    }

    return {
      ok: true,
      group: this._serializeGroupForDashboard(this.state.privateGroups[parsed.groupId]),
      syncWarning: syncError || null
    };
  }

  leavePrivateGroup({ groupId = '' } = {}) {
    const id = String(groupId || '').trim();
    const group = this.state.privateGroups?.[id];
    if (!group) {
      return { ok: false, code: 'GROUP_NOT_FOUND', error: 'Không tìm thấy nhóm cần rời.' };
    }
    group.active = false;
    group.leftAt = Date.now();
    for (const m of Object.values(group.members || {})) {
      if (m) m.online = false;
    }
    this._saveState();
    return {
      ok: true,
      group: this._serializeGroupForDashboard(group)
    };
  }

  deletePrivateGroup({ groupId = '' } = {}) {
    const id = String(groupId || '').trim();
    if (!this.state.privateGroups?.[id]) {
      return { ok: false, code: 'GROUP_NOT_FOUND', error: 'Không tìm thấy nhóm cần xóa.' };
    }
    delete this.state.privateGroups[id];
    this._saveState();
    return { ok: true };
  }

  toggleBlockGroupMember({ groupId = '', walletAddress = '', blocked = true } = {}) {
    const group = this.state.privateGroups?.[String(groupId || '').trim()];
    if (!group) return { ok: false, code: 'GROUP_NOT_FOUND', error: 'Không tìm thấy nhóm.' };
    const m = group.members?.[String(walletAddress || '').trim()];
    if (!m) return { ok: false, code: 'MEMBER_NOT_FOUND', error: 'Không tìm thấy thành viên trong nhóm.' };
    m.blocked = Boolean(blocked);
    this._saveState();
    return { ok: true, group: this._serializeGroupForDashboard(group) };
  }

  async _buildSignedGroupHandshake(group) {
    const cfg = this.getConfig() || {};
    const capabilities = await this.getAdvertisedCapabilities();
    const knownMembers = Object.values(group.members || {})
      .filter((m) => m && m.online && !m.blocked && m.url && m.walletAddress !== this.blockchain.wallet.walletAddress)
      .slice(0, 24)
      .map((m) => ({ walletAddress: m.walletAddress, nodeName: m.nodeName, url: m.url }));

    const nonce = crypto.randomBytes(12).toString('hex');
    const timestamp = Date.now();
    const payload = {
      type: 'ALLIANCE_GROUP_HANDSHAKE',
      chainId: ALLIANCE_CHAIN_ID,
      groupId: group.groupId,
      walletAddress: this.blockchain.wallet.walletAddress,
      publicKeyPem: this.blockchain.wallet.publicKeyPem,
      nodeName: cfg.nodeName || 'TunLink-Node',
      publicUrl: this.getEffectivePublicUrl(),
      capabilities,
      knownMembers,
      nonce,
      timestamp
    };
    const signature = signPayload(this.blockchain.wallet.privateKeyPem, payload);
    const groupProof = computeGroupProof(group.inviteSecret, {
      groupId: group.groupId,
      walletAddress: payload.walletAddress,
      refId: nonce,
      timestamp
    });
    return { ...payload, signature, groupProof };
  }

  _verifySignedGroupHandshake(group, envelope) {
    if (!envelope || typeof envelope !== 'object') {
      return { ok: false, code: 'INVALID_GROUP_HANDSHAKE', error: 'Gói bắt tay nhóm không hợp lệ.' };
    }
    const { signature, groupProof, ...payload } = envelope;
    if (payload.type !== 'ALLIANCE_GROUP_HANDSHAKE' || payload.groupId !== group.groupId) {
      return { ok: false, code: 'GROUP_ID_MISMATCH', error: 'Sai mã nhóm bạn riêng.' };
    }
    if (!payload.publicKeyPem || deriveWalletAddress(payload.publicKeyPem) !== payload.walletAddress) {
      return { ok: false, code: 'WALLET_MISMATCH', error: 'Địa chỉ ví thành viên nhóm không khớp khóa công khai.' };
    }
    if (!verifyPayloadSignature(payload.publicKeyPem, payload, signature)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Chữ ký Ed25519 thành viên nhóm không hợp lệ.' };
    }
    if (Math.abs(Date.now() - Number(payload.timestamp || 0)) > MAX_PEER_TIMESTAMP_DRIFT_MS) {
      return { ok: false, code: 'STALE_TIMESTAMP', error: 'Gói bắt tay nhóm đã hết hạn.' };
    }
    if (
      !verifyGroupProof(
        group.inviteSecret,
        { groupId: group.groupId, walletAddress: payload.walletAddress, refId: payload.nonce, timestamp: payload.timestamp },
        groupProof
      )
    ) {
      return { ok: false, code: 'INVALID_GROUP_PROOF', error: 'Khóa bí mật nhóm bạn không khớp (từ chối truy cập).' };
    }
    return { ok: true, payload };
  }

  _upsertGroupMember(group, payload, { url = '', latencyMs = null } = {}) {
    const myAddr = this.blockchain.wallet.walletAddress;
    if (!payload?.walletAddress || payload.walletAddress === myAddr) return null;
    if (!group.members) group.members = {};
    const prev = group.members[payload.walletAddress] || {};
    const resolvedUrl = normalizeAlliancePeerUrl(url || payload.publicUrl || prev.url || '');
    const record = {
      walletAddress: payload.walletAddress,
      publicKeyPem: payload.publicKeyPem,
      nodeName: String(payload.nodeName || prev.nodeName || 'Friend-Node').slice(0, 64),
      url: resolvedUrl,
      online: true,
      blocked: Boolean(prev.blocked),
      gpu: payload.capabilities?.gpu || 'CPU',
      vramGb: Number(payload.capabilities?.vramGb || 0),
      models: Array.isArray(payload.capabilities?.models) ? payload.capabilities.models : [],
      engines: Array.isArray(payload.capabilities?.engines) ? payload.capabilities.engines : [],
      localOnlyMode: payload.capabilities?.localOnlyMode !== false,
      latencyMs: typeof latencyMs === 'number' ? Math.round(latencyMs) : prev.latencyMs ?? null,
      sentToPeerJobs: Number(prev.sentToPeerJobs || 0),
      sentToPeerTokens: Number(prev.sentToPeerTokens || 0),
      providedToPeerJobs: Number(prev.providedToPeerJobs || 0),
      providedToPeerTokens: Number(prev.providedToPeerTokens || 0),
      lastSeenAt: Date.now()
    };
    group.members[payload.walletAddress] = record;
    this._saveState();
    return record;
  }

  async handleP2pGroupHandshake(body) {
    const groupId = String(body?.groupId || '').trim();
    const group = this.state.privateGroups?.[groupId];
    if (!group) {
      return { status: 403, body: { ok: false, code: 'GROUP_NOT_FOUND', error: 'Nhóm bạn riêng không tồn tại trên máy này.' } };
    }
    if (!group.active) {
      return { status: 403, body: { ok: false, code: 'GROUP_LEFT', error: 'Máy này đã rời khỏi nhóm bạn riêng.' } };
    }
    const check = this._verifySignedGroupHandshake(group, body);
    if (!check.ok) {
      return { status: 403, body: { ok: false, code: check.code, error: check.error } };
    }
    if (!this._checkAndRecordNonce(check.payload.nonce)) {
      return { status: 409, body: { ok: false, code: 'REPLAY_NONCE', error: 'Phát hiện lặp lại gói bắt tay nhóm.' } };
    }
    if (check.payload.walletAddress === this.blockchain.wallet.walletAddress) {
      return { status: 400, body: { ok: false, code: 'SELF_HANDSHAKE', error: 'Không thể tự bắt tay với chính mình.' } };
    }
    if (group.members?.[check.payload.walletAddress]?.blocked) {
      return { status: 403, body: { ok: false, code: 'GROUP_MEMBER_BLOCKED', error: 'Bạn đã bị chủ máy chặn trong nhóm này.' } };
    }

    this._upsertGroupMember(group, check.payload, { url: check.payload.publicUrl });
    const reply = await this._buildSignedGroupHandshake(group);
    return { status: 200, body: { ok: true, handshake: reply } };
  }

  async _connectGroupPeer(group, rawUrl, { gossipDepth = 1 } = {}) {
    const url = normalizeAlliancePeerUrl(rawUrl);
    if (!url) return { ok: false, error: 'URL thành viên nhóm không hợp lệ.' };
    const myUrl = this.getEffectivePublicUrl();
    if (myUrl && url === myUrl) return { ok: false, error: 'Bỏ qua địa chỉ của chính máy này.' };

    const handshake = await this._buildSignedGroupHandshake(group);
    const started = Date.now();
    let res;
    try {
      res = await this.fetchFn(`${url}/api/alliance/p2p/group/handshake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(handshake),
        signal: AbortSignal.timeout(12000)
      });
    } catch (err) {
      return { ok: false, error: `Không kết nối được tới ${url}: ${err.message}` };
    }
    const latencyMs = Date.now() - started;
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return { ok: false, code: data?.code || 'GROUP_HANDSHAKE_REJECTED', error: data?.error || `Bị từ chối (HTTP ${res.status})` };
    }
    const verified = this._verifySignedGroupHandshake(group, data.handshake);
    if (!verified.ok) return { ok: false, code: verified.code, error: verified.error };
    if (verified.payload.walletAddress === this.blockchain.wallet.walletAddress) {
      return { ok: false, error: 'Địa chỉ này thuộc chính ví của bạn.' };
    }

    const member = this._upsertGroupMember(group, verified.payload, { url, latencyMs });
    if (gossipDepth > 0 && Array.isArray(verified.payload.knownMembers)) {
      const knownUrls = new Set(Object.values(group.members || {}).map((m) => m.url).filter(Boolean));
      const nextUrls = verified.payload.knownMembers
        .map((m) => normalizeAlliancePeerUrl(m?.url || ''))
        .filter((u) => u && u !== url && u !== myUrl && !knownUrls.has(u))
        .slice(0, 6);
      for (const nextUrl of nextUrls) {
        await this._connectGroupPeer(group, nextUrl, { gossipDepth: 0 }).catch(() => {});
      }
    }
    return { ok: true, member };
  }

  async syncPrivateGroup(groupId) {
    const group = this.state.privateGroups?.[String(groupId || '').trim()];
    if (!group) return { ok: false, code: 'GROUP_NOT_FOUND', error: 'Không tìm thấy nhóm bạn riêng.' };
    if (!group.active) return { ok: false, code: 'GROUP_LEFT', error: 'Bạn đã rời khỏi nhóm này.' };

    const urls = new Set([
      ...(group.seedUrl ? [group.seedUrl] : []),
      ...Object.values(group.members || {})
        .map((m) => m?.url)
        .filter(Boolean)
    ]);
    let synced = 0;
    for (const u of urls) {
      const r = await this._connectGroupPeer(group, u, { gossipDepth: 1 }).catch(() => ({ ok: false }));
      if (r.ok) {
        synced += 1;
      } else {
        for (const m of Object.values(group.members || {})) {
          if (m?.url === u) m.online = false;
        }
      }
    }
    this._saveState();
    return { ok: true, syncedMembers: synced, group: this._serializeGroupForDashboard(group) };
  }

  // =========================================================================
  // GLOBAL DEFAULT & PER-PROJECT ALLIANCE SECURITY OPT-IN (Inheritance + Override)
  // =========================================================================

  getDefaultChatAlliance() {
    const cur = this.state.defaultChatAlliance || DEFAULT_CHAT_ALLIANCE_PREFS;
    const validScopes = new Set(['private-only', 'group', 'auto-private-first', 'public']);
    return {
      defaultEnabled: Boolean(cur.defaultEnabled),
      defaultScope: validScopes.has(cur.defaultScope) ? cur.defaultScope : 'private-only',
      defaultGroupId: String(cur.defaultGroupId || ''),
      defaultMaxTokenBudget: Math.max(MIN_JOB_TOKENS, Math.min(100000, Number(cur.defaultMaxTokenBudget) || 4000)),
      redactSecrets: true,
      updatedAt: cur.updatedAt || null
    };
  }

  setDefaultChatAlliance(patch = {}, { applyToAllExistingProjects = false } = {}) {
    const next = sanitizeDefaultChatAlliance(patch, this.getDefaultChatAlliance());
    if (next.defaultScope === 'group' && next.defaultGroupId && !this.state.privateGroups?.[next.defaultGroupId]) {
      return { ok: false, code: 'GROUP_NOT_FOUND', error: 'Nhóm Bạn Riêng được chọn không tồn tại.' };
    }
    this.state.defaultChatAlliance = next;
    let clearedOverridesCount = 0;
    if (applyToAllExistingProjects && this.state.projectAlliancePrefs) {
      clearedOverridesCount = Object.keys(this.state.projectAlliancePrefs).length;
      this.state.projectAlliancePrefs = {};
    }
    this._saveState();
    return {
      ok: true,
      defaultChatAlliance: this.getDefaultChatAlliance(),
      clearedOverridesCount,
      projectAlliancePrefs: this.getAllProjectAlliancePolicies()
    };
  }

  getProjectAlliancePolicy(workspaceKey = '') {
    const key = String(workspaceKey || '').trim();
    const def = this.getDefaultChatAlliance();
    const saved = key ? this.state.projectAlliancePrefs?.[key] : null;
    const validScopes = new Set(['private-only', 'group', 'auto-private-first', 'public']);
    if (!saved) {
      return {
        workspaceKey: key,
        enabled: def.defaultEnabled,
        scope: def.defaultScope,
        groupId: def.defaultGroupId,
        redactSecrets: true,
        maxTokenBudget: def.defaultMaxTokenBudget,
        inheritedFromDefault: true,
        updatedAt: def.updatedAt || null
      };
    }
    return {
      workspaceKey: key,
      enabled: Boolean(saved.enabled),
      scope: validScopes.has(saved.scope) ? saved.scope : def.defaultScope,
      groupId: String(saved.groupId || ''),
      redactSecrets: true, // Always enforced ON for project safety!
      maxTokenBudget: Math.max(MIN_JOB_TOKENS, Math.min(100000, Number(saved.maxTokenBudget) || def.defaultMaxTokenBudget)),
      inheritedFromDefault: false,
      updatedAt: saved.updatedAt || null
    };
  }

  setProjectAlliancePolicy(workspaceKey, patch = {}) {
    const key = String(workspaceKey || '').trim();
    if (!key) {
      return { ok: false, code: 'MISSING_WORKSPACE_KEY', error: 'Thiếu mã dự án (workspaceKey).' };
    }
    const prev = this.getProjectAlliancePolicy(key);
    const validScopes = new Set(['private-only', 'group', 'auto-private-first', 'public']);
    const next = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled,
      scope: validScopes.has(patch.scope) ? patch.scope : prev.scope,
      groupId: patch.groupId !== undefined ? String(patch.groupId || '').trim() : prev.groupId,
      redactSecrets: true, // Hard-locked true
      maxTokenBudget: Math.max(MIN_JOB_TOKENS, Math.min(100000, Number(patch.maxTokenBudget) || prev.maxTokenBudget)),
      updatedAt: Date.now()
    };
    if (!this.state.projectAlliancePrefs) this.state.projectAlliancePrefs = {};
    this.state.projectAlliancePrefs[key] = next;
    this._saveState();
    return { ok: true, workspaceKey: key, policy: { workspaceKey: key, ...next, inheritedFromDefault: false } };
  }

  resetProjectAlliancePolicy(workspaceKey = '') {
    const key = String(workspaceKey || '').trim();
    if (!key) {
      return { ok: false, code: 'MISSING_WORKSPACE_KEY', error: 'Thiếu mã dự án (workspaceKey).' };
    }
    if (this.state.projectAlliancePrefs && this.state.projectAlliancePrefs[key]) {
      delete this.state.projectAlliancePrefs[key];
      this._saveState();
    }
    return { ok: true, workspaceKey: key, policy: this.getProjectAlliancePolicy(key) };
  }

  getAllProjectAlliancePolicies() {
    const out = {};
    for (const key of Object.keys(this.state.projectAlliancePrefs || {})) {
      out[key] = this.getProjectAlliancePolicy(key);
    }
    return out;
  }

  // Called by Chat AI / SwarmOrchestrator ONLY when enabled (either via project tick or inherited global default ON!)
  async requestProjectAssistance({
    workspaceKey = '',
    projectName = '',
    projectPath = '',
    prompt = '',
    systemPrompt = '',
    scope = '',
    groupId = '',
    preferredModel = '',
    maxTokenBudget = null,
    hasMedia = false,
    attachments = [],
    images = []
  } = {}) {
    if (hasMedia || (Array.isArray(attachments) && attachments.length > 0) || (Array.isArray(images) && images.length > 0)) {
      return {
        ok: false,
        code: 'MEDIA_BLOCKED_FOR_ALLIANCE',
        error: '🛡️ Bảo mật nội bộ: Không gửi yêu cầu có ảnh/video sang Liên minh / Nhóm bạn.'
      };
    }
    const def = this.getDefaultChatAlliance();
    // 1. HARD PER-PROJECT SECURITY GATE: Honors explicit per-project override OR inherited global default!
    let effectiveScope = scope || def.defaultScope || 'private-only';
    let effectiveGroupId = String(groupId || def.defaultGroupId || '').trim();
    let effectiveBudget = maxTokenBudget || def.defaultMaxTokenBudget || 4000;

    if (workspaceKey) {
      const pref = this.getProjectAlliancePolicy(workspaceKey);
      if (!pref.enabled) {
        return {
          ok: false,
          code: 'PROJECT_ALLIANCE_DISABLED',
          error: 'Dự án này đang TẮT hỗ trợ Liên minh. Đã chặn gửi dữ liệu dự án ra ngoài để bảo mật.'
        };
      }
      if (!scope) effectiveScope = pref.scope;
      if (!groupId) effectiveGroupId = pref.groupId;
      if (!maxTokenBudget) effectiveBudget = pref.maxTokenBudget;
    }

    const pickActiveGroupWithOnlinePeer = (preferredId = '') => {
      const groups = Object.values(this.state.privateGroups || {}).filter((g) => g && g.active);
      if (preferredId) {
        const g = groups.find((x) => x.groupId === preferredId);
        if (g && this._selectCandidatePeers({ groupId: g.groupId, preferredModel }).length > 0) return g;
        return null;
      }
      return groups.find((g) => this._selectCandidatePeers({ groupId: g.groupId, preferredModel }).length > 0) || null;
    };

    const safeSystemPrompt =
      systemPrompt ||
      `Bạn là máy AI hỗ trợ an toàn thuộc Liên minh TunLink. Chỉ phân tích và trả lời bằng văn bản/mã nguồn đề xuất dựa trên ngữ cảnh đã được ẩn thông tin nhạy cảm. Không yêu cầu thông tin mật khẩu hay khóa bí mật.`;

    let targetGroupId = '';
    if (effectiveScope === 'group') {
      if (!effectiveGroupId) {
        return { ok: false, code: 'GROUP_NOT_SELECTED', error: 'Chưa chọn Nhóm Bạn Riêng cho dự án này.' };
      }
      targetGroupId = effectiveGroupId;
    } else if (effectiveScope === 'private-only') {
      const grp = pickActiveGroupWithOnlinePeer(effectiveGroupId);
      if (!grp) {
        return {
          ok: false,
          code: 'NO_PRIVATE_GROUP_ONLINE',
          error: 'Dự án đang ở chế độ bảo mật "Chỉ Nhóm Bạn Riêng", nhưng hiện chưa có máy bạn bè nào online trong nhóm.'
        };
      }
      targetGroupId = grp.groupId;
    } else if (effectiveScope === 'auto-private-first') {
      const grp = pickActiveGroupWithOnlinePeer(effectiveGroupId);
      targetGroupId = grp ? grp.groupId : '';
    } else if (effectiveScope === 'public') {
      targetGroupId = '';
    }

    const res = await this.dispatchJob({
      prompt,
      systemPrompt: safeSystemPrompt,
      preferredModel,
      mode: 'auto',
      maxTokenBudget: effectiveBudget,
      groupId: targetGroupId,
      projectName,
      projectPath
    });

    if (!res.ok) return res;
    const job = res.job;
    return {
      ok: true,
      output: job.output,
      peerName: job.peerName,
      modelName: job.modelName || job.engineType,
      billingMode: job.billingMode,
      billedTokens: job.billedTokens || 0,
      groupId: job.groupId || '',
      groupName: job.groupName || '',
      networkLabel: job.groupId ? `👥 Nhóm bạn: ${job.groupName} (0 Token)` : `🌐 Liên minh Toàn cầu (${job.billedTokens} TLT)`,
      redactedCount: job.redactedCount || 0,
      redactedTypes: job.redactedTypes || [],
      txId: job.txId || '',
      durationMs: job.durationMs || 0
    };
  }

  _getPeersList() {
    return Object.values(this.state.peers)
      .sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)) || (b.reputation || 0) - (a.reputation || 0))
      .map((p) => ({
        walletAddress: p.walletAddress,
        nodeName: p.nodeName,
        url: p.url,
        online: Boolean(p.online),
        joined: p.joined !== false,
        appVersion: p.appVersion,
        attestationVerified: Boolean(p.attestationVerified),
        gpu: p.gpu,
        vramGb: p.vramGb,
        swarmNodeCount: p.swarmNodeCount || 1,
        models: p.models || [],
        engines: p.engines || [],
        localOnlyMode: p.localOnlyMode !== false,
        latencyMs: p.latencyMs,
        reputation: p.reputation,
        chainHeight: p.chainHeight,
        lastSeenAt: p.lastSeenAt
      }));
  }

  /**
   * Số liệu request API đến từ Liên minh (trả Token) và Nhóm bạn (0 Token),
   * tính từ lịch sử job đã nhận nên vẫn đúng sau khi restart.
   */
  getRequestSourceStats() {
    const out = {
      alliance: { source: 'alliance', label: 'Liên minh Swarm', count: 0, today: 0, lastAt: null, lastPeer: '', lastModel: '', running: 0, billing: 'blockchain-token' },
      'friend-group': { source: 'friend-group', label: 'Nhóm bạn riêng', count: 0, today: 0, lastAt: null, lastPeer: '', lastModel: '', running: 0, billing: 'group-free' }
    };
    const today = todayKeyUtc();
    for (const job of Array.isArray(this.state.jobs) ? this.state.jobs : []) {
      if (!job || job.direction !== 'provided') continue;
      const key = job.groupId ? 'friend-group' : 'alliance';
      const rec = out[key];
      rec.count += 1;
      const at = Number(job.finishedAt || job.createdAt || 0);
      if (at && new Date(at).toISOString().slice(0, 10) === today) rec.today += 1;
      if (at && (!rec.lastAt || at > Date.parse(rec.lastAt))) {
        rec.lastAt = new Date(at).toISOString();
        rec.lastPeer = job.peerName || job.groupName || rec.lastPeer;
        rec.lastModel = job.modelName || rec.lastModel;
      }
    }
    out.alliance.running = Number(this.activeIncomingBySource?.alliance || 0);
    out['friend-group'].running = Number(this.activeIncomingBySource?.['friend-group'] || 0);
    return out;
  }

  async getDashboardStatus() {
    this._rollDailyStatsIfNeeded();
    const cfg = this.getConfig() || {};
    const [attestation, localResources] = await Promise.all([
      this.attestation.verify({ force: false }),
      this.collectLocalResources()
    ]);

    const wallet = this.blockchain.getWalletPublicInfo();
    const account = this.blockchain.getAccountState(wallet.walletAddress);
    const integrity = this.blockchain.verifyIntegrity();
    const peers = this._getPeersList();
    const onlinePeers = peers.filter((p) => p.online);
    const totalSharedModels = onlinePeers.reduce((sum, p) => sum + (p.models?.length || 0), 0);
    const privateGroups = this.getPrivateGroupsList();
    const activeGroupPeers = privateGroups.filter((g) => g.active).reduce((sum, g) => sum + (g.onlineMembers || 0), 0);

    return {
      ok: true,
      joined: Boolean(this.state.joined),
      joinedAt: this.state.joinedAt,
      nodeId: cfg.nodeId || 'node-local',
      nodeName: cfg.nodeName || 'TunLink-Node',
      publicUrl: this.getEffectivePublicUrl(),
      tunnelAvailable: Boolean(this.isTunnelAvailable?.()),
      wallet,
      account,
      attestation,
      policy: this.state.policy,
      localResources,
      peers,
      privateGroups,
      defaultChatAlliance: this.getDefaultChatAlliance(),
      projectAlliancePrefs: this.getAllProjectAlliancePolicies(),
      requestSources: this.getRequestSourceStats(),
      stats: {
        onlinePeers: onlinePeers.length,
        totalPeers: peers.length,
        activePrivateGroups: privateGroups.filter((g) => g.active).length,
        onlinePrivateGroupPeers: activeGroupPeers,
        totalSharedModels,
        activeIncomingJobs: this.activeIncomingJobs,
        dailySharedTokensUsed: this.state.dailyStats.sharedTokensUsed || 0,
        dailyProvidedJobs: this.state.dailyStats.providedJobs || 0,
        chainHeight: integrity.blockCount,
        chainValid: integrity.ok,
        totalSupply: integrity.totalSupply,
        tipHash: integrity.tipHash
      },
      jobs: this.state.jobs.slice(0, 30),
      recentBlocks: asLedgerRows(this.blockchain.getBlocks({ limit: 12 }), 'blocks'),
      recentTxs: asLedgerRows(this.blockchain.getTransactions({ limit: 25 }), 'transactions'),
      bootstrapSeeds: this.state.bootstrapSeeds
    };
  }

  getChainExplorerData({ limit = 25 } = {}) {
    const integrity = this.blockchain.verifyIntegrity();
    const blocksRes = this.blockchain.getBlocks({ limit: Math.max(1, Math.min(100, Number(limit) || 25)) });
    const txRes = this.blockchain.getTransactions({ limit: Math.max(1, Math.min(100, (Number(limit) || 25) * 2)) });
    return {
      ok: true,
      integrity,
      height: integrity.blockCount,
      totalSupply: integrity.totalSupply,
      blocks: asLedgerRows(blocksRes, 'blocks'),
      transactions: asLedgerRows(txRes, 'transactions')
    };
  }

  verifyBlockchainIntegrity() {
    const integrity = this.blockchain.verifyIntegrity();
    return { ok: integrity.ok, integrity };
  }
}

export {
  ALLIANCE_CHAIN_ID,
  WELCOME_GRANT_TOKENS,
  MIN_JOB_TOKENS,
  OFFICIAL_REPO_URL,
  compareSemver
};
