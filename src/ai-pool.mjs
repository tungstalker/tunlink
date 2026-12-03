import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { getEnhancedEnv, detectAllAiClis } from './ai-models.mjs';

const execFileAsync = promisify(execFile);

const VAULT_PATH = path.join(DATA_DIR, 'ai-pool.vault.json');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'ai-pool.key');
export const CLI_PROFILES_DIR = path.join(DATA_DIR, 'cli-profiles');

export const API_PROVIDER_PRESETS = {
  openai: {
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1', 'o3-mini']
  },
  anthropic: {
    label: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest']
  },
  gemini: {
    label: 'Google Gemini API',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']
  },
  openrouter: {
    label: 'OpenRouter (Nhiều model / Free)',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash:free',
    models: ['google/gemini-2.5-flash:free', 'deepseek/deepseek-chat-v3-0324:free', 'openai/gpt-4o-mini', 'anthropic/claude-sonnet-4']
  },
  groq: {
    label: 'Groq (Siêu nhanh / Miễn phí)',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'qwen-qwq-32b', 'llama-3.1-8b-instant']
  },
  deepseek: {
    label: 'DeepSeek API',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner']
  },
  grok: {
    label: 'xAI Grok API (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    models: ['grok-3-mini', 'grok-3', 'grok-2-latest']
  },
  kimi: {
    label: 'Kimi / Kiwi (Moonshot AI Token)',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k2-0711-preview',
    models: ['kimi-k2-0711-preview', 'moonshot-v1-auto', 'moonshot-v1-128k']
  },
  qwen: {
    label: 'Qwen / DashScope (Alibaba Token)',
    protocol: 'openai',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen3-coder-plus']
  },
  zhipu: {
    label: 'Zhipu GLM (BigModel Token)',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    models: ['glm-4-plus', 'glm-4-flash', 'glm-4-air']
  },
  cerebras: {
    label: 'Cerebras (Siêu tốc / Token)',
    protocol: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'llama-3.3-70b',
    models: ['llama-3.3-70b', 'qwen-3-32b']
  },
  fireworks: {
    label: 'Fireworks AI (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    models: ['accounts/fireworks/models/deepseek-v3', 'accounts/fireworks/models/qwen2p5-coder-32b-instruct']
  },
  together: {
    label: 'Together AI (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'deepseek-ai/DeepSeek-V3']
  },
  mistral: {
    label: 'Mistral AI (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
    models: ['mistral-large-latest', 'codestral-latest', 'mistral-small-latest']
  },
  perplexity: {
    label: 'Perplexity Sonar (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.perplexity.ai',
    defaultModel: 'sonar-pro',
    models: ['sonar-pro', 'sonar', 'sonar-reasoning-pro']
  },
  huggingface: {
    label: 'Hugging Face Inference (HF Token)',
    protocol: 'openai',
    baseUrl: 'https://router.huggingface.co/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    models: ['Qwen/Qwen2.5-72B-Instruct', 'meta-llama/Llama-3.3-70B-Instruct']
  },
  custom: {
    label: 'Custom OpenAI-Compatible API / Bearer Token',
    protocol: 'openai',
    baseUrl: '',
    defaultModel: '',
    models: []
  }
};

export const SUPPORTED_CLI_ENGINES = ['gemini', 'claude', 'codex', 'agy', 'opencode'];
export const ACCOUNT_PLATFORMS = ['gemini', 'claude', 'codex', 'agy', 'opencode', 'otherFree'];

const TIER_DEFAULT_DAILY_TOKENS = {
  free: 50000,
  pro: 400000,
  ultra: 1500000,
  enterprise: 3000000
};

const TIER_RANK = { free: 1, pro: 2, ultra: 3, enterprise: 4 };

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeAccountPlatforms(acc) {
  const eng = String(acc?.engine || 'all').toLowerCase();
  const base = {};
  for (const p of ACCOUNT_PLATFORMS) {
    if (acc?.platforms && typeof acc.platforms[p] === 'boolean') {
      base[p] = acc.platforms[p];
    } else if (eng === 'all') {
      base[p] = true;
    } else {
      base[p] = p === eng;
    }
  }
  return base;
}

function normalizeQuota(acc) {
  const tier = acc?.planTier && acc.planTier !== 'auto'
    ? acc.planTier
    : (acc?.detectedTier || 'free');
  const today = todayIsoDate();
  const q = acc?.quota && typeof acc.quota === 'object' ? { ...acc.quota } : {};
  if (q.lastResetDate !== today) {
    q.usedTokensToday = 0;
    q.lastResetDate = today;
  }
  const dailyLimitTokens = Math.max(1000, Number(q.dailyLimitTokens) || TIER_DEFAULT_DAILY_TOKENS[tier] || 50000);
  const usedTokensToday = Math.max(0, Number(q.usedTokensToday) || 0);
  const inCooldown = Boolean(acc?.stats?.cooldownUntil && new Date(acc.stats.cooldownUntil).getTime() > Date.now());
  const computedPct = inCooldown
    ? 0
    : Math.max(0, Math.min(100, Math.round(((dailyLimitTokens - usedTokensToday) / dailyLimitTokens) * 100)));
  return {
    dailyLimitTokens,
    usedTokensToday,
    remainingPct: typeof q.overrideRemainingPct === 'number' ? Math.max(0, Math.min(100, q.overrideRemainingPct)) : computedPct,
    lastResetDate: today,
    lastCheckedAt: q.lastCheckedAt || null,
    probeDetail: q.probeDetail || ''
  };
}

// Patterns indicating token/rate/quota exhaustion (triggers automatic cooldown & rotation!)
const RATE_LIMIT_RE = /(429|rate[ _-]?limit|too many requests|quota[ _-]?exceeded|usage[ _-]?limit|credit balance|insufficient[ _-]?quota|limit reached|overloaded|exhausted|billing|try again in|token limit|out of credits|exceeded your current quota)/i;

export function isRateLimitError(text) {
  return RATE_LIMIT_RE.test(String(text || ''));
}

function getOrCreateVaultKey() {
  ensureDataDir();
  if (fs.existsSync(VAULT_KEY_PATH)) {
    try {
      const hex = fs.readFileSync(VAULT_KEY_PATH, 'utf8').trim();
      if (/^[a-fA-F0-9]{64}$/.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    } catch {}
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_PATH, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

function encryptSecret(plain) {
  const text = String(plain || '');
  if (!text) return '';
  const key = getOrCreateVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptSecret(stored) {
  const s = String(stored || '');
  if (!s) return '';
  if (!s.startsWith('enc:v1:')) return s;
  try {
    const [, , ivHex, tagHex, dataHex] = s.split(':');
    const key = getOrCreateVaultKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

export function maskSecret(plain) {
  const s = String(plain || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}...${s.slice(-4)}`;
}

function isLocalOrPrivateBaseUrl(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      /^192\.168\./.test(host) ||
      /^10\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  } catch {
    return false;
  }
}

export function assessApiProviderRisk(prov, allProviders = [], rotation = {}) {
  const reasons = [];
  let level = 'low';
  const elevate = (next) => {
    const rank = { low: 0, medium: 1, high: 2 };
    if (rank[next] > rank[level]) level = next;
  };

  const provider = String(prov.provider || 'custom').toLowerCase();
  const baseUrl = String(prov.baseUrl || '').trim();
  const model = String(prov.model || '').toLowerCase();
  const rawKey = prov.apiKeyEnc ? decryptSecret(prov.apiKeyEnc) : String(prov.apiKey || '');
  const strategy = rotation.strategy || 'round-robin';

  if (isLocalOrPrivateBaseUrl(baseUrl)) {
    return {
      level: 'low',
      badge: '🟢 An toàn (Nội bộ)',
      title: 'Endpoint tự host / mạng LAN nội bộ',
      reasons: ['API chạy trên máy nội bộ / LAN nên hoàn toàn không có rủi ro bị khóa tài khoản.'],
      recommendation: 'Có thể dùng thoải mái và chia sẻ cho toàn mạng.'
    };
  }

  let hostKey = provider;
  if (provider === 'custom') {
    try { hostKey = new URL(baseUrl).hostname.toLowerCase(); } catch { hostKey = 'custom'; }
  }

  const sameVendorList = allProviders.filter((p) => {
    if (p.id === prov.id) return prov.enabled !== false;
    if (p.enabled === false) return false;
    if (provider === 'custom') {
      try { return new URL(p.baseUrl || '').hostname.toLowerCase() === hostKey; } catch { return false; }
    }
    return String(p.provider || '').toLowerCase() === provider;
  });
  const sameVendorEnabled = sameVendorList.length;
  const provNodeScope = String(prov.assignedNodeId || '').trim();
  const sameNodeSameVendor = sameVendorList.filter(
    (p) => String(p.assignedNodeId || '').trim() === provNodeScope
  ).length;
  const assignedNodeSet = new Set(sameVendorList.map((p) => String(p.assignedNodeId || '').trim()).filter(Boolean));
  const isStrictFreeProvider = provider === 'gemini' || provider === 'groq';
  const isTokenFriendlyProvider = [
    'kimi', 'grok', 'deepseek', 'qwen', 'zhipu', 'cerebras', 'fireworks',
    'together', 'mistral', 'perplexity', 'huggingface', 'openrouter',
    'openai', 'anthropic', 'custom'
  ].includes(provider);

  // 1. Multi-token pool evaluation:
  // Token/API providers (Kimi/Kiwi, Grok, DeepSeek, Qwen, OpenAI, Anthropic, etc.) & worker-isolated keys are SAFE!
  // Only show a gentle medium advisory if 3+ strict free-tier keys (Gemini/Groq) share the exact same single node without isolation.
  if (sameVendorEnabled >= 2) {
    if (isStrictFreeProvider) {
      if (!provNodeScope && sameNodeSameVendor >= 3) {
        elevate('medium');
        reasons.push(`Đang có ${sameNodeSameVendor} key miễn phí ${provider.toUpperCase()} dùng chung trên cùng 1 node chưa tách Worker — nên gắn mỗi key cho 1 máy Worker riêng để tối ưu hạn mức.`);
      } else if (provNodeScope) {
        reasons.push(`🟢 Đang xoay vòng ${sameVendorEnabled} key ${provider.toUpperCase()} với cách ly theo từng máy Worker (${provNodeScope}) — giảm thiểu xung đột rate-limit.`);
      } else {
        reasons.push(`🟢 Đang chạy ${sameVendorEnabled} key ${provider.toUpperCase()} trong Pool xoay vòng (có thể gắn từng key cho máy Worker riêng nếu tăng số lượng).`);
      }
    } else if (isTokenFriendlyProvider) {
      const scopeHint = provNodeScope
        ? `gắn riêng cho máy "${provNodeScope}"`
        : assignedNodeSet.size > 0
        ? `phân tách cho ${assignedNodeSet.size} máy Worker`
        : 'xoay vòng đa-token tự động trên Pool';
      reasons.push(`🟢 Pool đa-token ${provider.toUpperCase()} (${sameVendorEnabled} token) — ${scopeHint}, an toàn & tự động chuyển token khi hết hạn mức.`);
    } else {
      reasons.push(`🟢 Đang xoay vòng ${sameVendorEnabled} token cùng nhà cung cấp (${hostKey}) trong Pool.`);
    }
  }

  // 2. Sending official vendor API keys to unofficial custom third-party proxy URLs
  if (provider === 'custom' && baseUrl && rawKey) {
    const looksOfficialKey = /^(sk-ant-|AIza|sk-proj-|gsk_)/i.test(rawKey);
    if (looksOfficialKey) {
      elevate('high');
      reasons.push('Phát hiện API Key chính chủ (Claude/Gemini/OpenAI/Groq) gửi tới Custom Base URL không chính thức — nguy cơ lộ key hoặc bị hãng khóa tài khoản!');
    }
  }

  // 3. Positive safe note if single provider key
  if (reasons.length === 0) {
    reasons.push(`🟢 API ${provider.toUpperCase()} hoạt động ổn định — hỗ trợ thêm nhiều token cùng hãng (vd: Kimi/Kiwi #1, #2, Grok #1, #2) hoặc gắn riêng cho từng máy Worker.`);
  }

  const meta = {
    low: {
      badge: '🟢 An toàn',
      title: 'Mức rủi ro thấp — An toàn sử dụng',
      recommendation: 'An toàn để giữ hoạt động và xoay vòng chéo với các hãng AI khác.'
    },
    medium: {
      badge: '🟡 Rủi ro TB',
      title: 'Cảnh báo rủi ro trung bình',
      recommendation: 'Nên dùng chế độ "Ưu tiên & dự phòng (Failover)" hoặc tạm ngưng bớt key trùng hãng nếu không cần thiết.'
    },
    high: {
      badge: '🔴 Nguy cơ BAN',
      title: 'CẢNH BÁO RỦI RO CAO — Dễ bị khóa tài khoản (BAN)!',
      recommendation: 'Khuyến nghị bấm "⏸️ Tạm ngưng" hoặc "🗑️ Xoá" key trùng hãng này, chỉ nên giữ 1 key/hãng và xoay vòng chéo giữa nhiều hãng khác nhau.'
    }
  }[level];

  return {
    level,
    sameVendorCount: sameVendorEnabled,
    ...meta,
    reasons
  };
}

export function assessCliAccountRisk(acc, allAccounts = [], rotation = {}) {
  const reasons = [];
  let level = 'low';
  const elevate = (next) => {
    const rank = { low: 0, medium: 1, high: 2 };
    if (rank[next] > rank[level]) level = next;
  };

  const engine = String(acc.engine || 'all').toLowerCase();
  const platforms = normalizeAccountPlatforms(acc);
  const hasApiKey = Boolean(acc.apiKeyEnc ? decryptSecret(acc.apiKeyEnc) : acc.apiKey);
  const isOAuthSub = !hasApiKey;
  const geminiEnabledOnThis = Boolean(platforms.gemini);

  // Count how many OTHER enabled accounts ALSO have Gemini active simultaneously!
  const geminiActiveCount = allAccounts.filter((a) => {
    const enabled = a.id === acc.id ? acc.enabled !== false : a.enabled !== false;
    if (!enabled) return false;
    const p = normalizeAccountPlatforms(a);
    return Boolean(p.gemini);
  }).length;

  // Count active accounts sharing the exact same strict vendor (claude/codex/agy)
  const strictOverlaps = [];
  for (const strictEng of ['gemini', 'claude', 'codex', 'agy']) {
    if (!platforms[strictEng]) continue;
    const cnt = allAccounts.filter((a) => {
      const enabled = a.id === acc.id ? acc.enabled !== false : a.enabled !== false;
      if (!enabled) return false;
      return Boolean(normalizeAccountPlatforms(a)[strictEng]);
    }).length;
    if (cnt >= 2) strictOverlaps.push({ engine: strictEng, count: cnt });
  }

  const sameEngineEnabled = strictOverlaps.reduce((mx, x) => Math.max(mx, x.count), 1);

  if (geminiEnabledOnThis && geminiActiveCount >= 2) {
    elevate('high');
    reasons.push(`Đang có ${geminiActiveCount} tài khoản Gmail cùng bật xoay vòng Gemini đồng thời — dễ bị Google quét & BAN! Nên tắt xoay vòng Gemini trên tài khoản phụ này và chỉ giữ cho các nền tảng AI miễn phí khác (hoặc dùng nút "🔀 Bật độc quyền" để tắt TK kia khi chuyển sang TK này).`);
  } else if (strictOverlaps.length > 0 && isOAuthSub) {
    elevate('high');
    const overlapStr = strictOverlaps.map((o) => `${o.engine.toUpperCase()} (${o.count} TK)`).join(', ');
    reasons.push(`Đang có nhiều tài khoản cùng bật xoay vòng trên ${overlapStr} — nên chỉ bật 1 tài khoản/hãng tại một thời điểm (tự tắt TK cũ trước khi bật TK mới).`);
  } else if (!geminiEnabledOnThis && (platforms.otherFree || platforms.opencode || platforms.claude || platforms.codex)) {
    reasons.push(`Đã tắt xoay vòng Gemini trên Gmail này — an toàn để dùng Gmail đăng nhập các nền tảng AI Free giới hạn token khác mà không gây trùng lặp Gemini!`);
  } else if (isOAuthSub && ['claude', 'codex', 'agy'].includes(engine)) {
    elevate('medium');
    reasons.push(`Tài khoản OAuth "${engine.toUpperCase()}" dùng 1 tài khoản hoạt động tại 1 thời điểm là an toàn; khi hết quota hãy tắt TK này rồi mới bật TK khác.`);
  } else {
    reasons.push(`Tài khoản đang hoạt động an toàn (1 tài khoản/hãng tại 1 thời điểm — hỗ trợ tự động tắt/mở chuyển đổi theo nhu cầu & Quota còn lại).`);
  }

  const meta = {
    low: {
      badge: '🟢 An toàn',
      title: 'Rủi ro thấp — An toàn sử dụng',
      recommendation: 'Có thể dùng thoải mái cho các nền tảng đã bật hoặc xoay vòng chéo sang hãng khác.'
    },
    medium: {
      badge: '🟡 Lưu ý',
      title: 'Rủi ro trung bình — Dùng có kiểm soát',
      recommendation: 'Giữ tối đa 1 tài khoản bật đồng thời cho mỗi hãng; khi hết quota hãy dùng chế độ tắt TK cũ → mở TK mới.'
    },
    high: {
      badge: '🔴 Nguy cơ BAN',
      title: 'CẢNH BÁO TRÙNG HÃNG — Nên tắt xoay vòng Gemini hoặc dùng chế độ Bật độc quyền!',
      recommendation: 'Hệ thống khuyến nghị tắt xoay vòng Gemini trên tài khoản này (vẫn giữ các nền tảng AI Free khác) hoặc bật chế độ tự động tắt TK cũ → mở TK mới theo Quota.'
    }
  }[level];

  return {
    level,
    sameEngineCount: sameEngineEnabled,
    geminiOverlap: geminiEnabledOnThis && geminiActiveCount >= 2,
    strictOverlaps,
    ...meta,
    reasons
  };
}

function defaultVaultState() {
  return {
    version: 2,
    rotation: {
      strategy: 'round-robin', // round-robin | least-used | priority-failover
      cliOrder: ['gemini', 'claude', 'codex', 'agy', 'opencode'],
      cooldownMinutes: 30,
      safeAntiBan: true,
      autoDisableDuplicateGemini: true,
      autoSwitchByQuota: true,
      preferExternalApiOverLocal: false,
      fallbackToExternalApi: true,
      fallbackToLocalAi: true,
      rrApiCursor: 0,
      rrCliCursor: 0,
      rrAccountCursors: {},
      rrBucketCursors: {}
    },
    workerPolicy: { ...DEFAULT_WORKER_POLICY },
    nodeAssignments: {},
    cliModelPools: cloneDefaultCliModelPools(),
    activeLocalLease: null,
    apiProviders: [],
    cliAccounts: [],
    rotationLog: []
  };
}

export class AiPoolManager {
  constructor({ getExtraEnv = null } = {}) {
    this.getExtraEnv = getExtraEnv;
    this.vault = this.load();
  }

  load() {
    ensureDataDir();
    if (!fs.existsSync(CLI_PROFILES_DIR)) {
      fs.mkdirSync(CLI_PROFILES_DIR, { recursive: true });
    }
    if (!fs.existsSync(VAULT_PATH)) {
      const init = defaultVaultState();
      this.save(init);
      return init;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(VAULT_PATH, 'utf8'));
      const base = defaultVaultState();
      const mergedPools = {};
      for (const eng of SUPPORTED_CLI_ENGINES) {
        mergedPools[eng] = normalizeCliModelPool(eng, raw.cliModelPools?.[eng]);
      }
      const rawAssignments = raw.nodeAssignments && typeof raw.nodeAssignments === 'object' && !Array.isArray(raw.nodeAssignments)
        ? raw.nodeAssignments
        : {};
      const nodeAssignments = {};
      for (const [nid, asgn] of Object.entries(rawAssignments)) {
        if (!nid || !asgn || typeof asgn !== 'object') continue;
        nodeAssignments[nid] = {
          nodeId: nid,
          nodeName: String(asgn.nodeName || nid),
          platform: String(asgn.platform || ''),
          dedicatedCli: String(asgn.dedicatedCli || 'auto'),
          effectiveCli: String(asgn.effectiveCli || ''),
          accountId: String(asgn.accountId || ''),
          accountEmail: String(asgn.accountEmail || ''),
          assignedAt: asgn.assignedAt || null,
          rotateAt: asgn.rotateAt || null,
          lastRotatedAt: asgn.lastRotatedAt || null,
          rotationCount: Math.max(0, Number(asgn.rotationCount) || 0),
          preferredApiProvider: String(asgn.preferredApiProvider || '').toLowerCase(),
          preferredApiId: String(asgn.preferredApiId || ''),
          manualAccountLock: Boolean(asgn.manualAccountLock),
          availableClis: Array.isArray(asgn.availableClis) ? asgn.availableClis : []
        };
      }
      return {
        ...base,
        ...raw,
        version: Math.max(2, Number(raw.version) || 2),
        rotation: {
          ...base.rotation,
          ...(raw.rotation || {}),
          rrAccountCursors: { ...(raw.rotation?.rrAccountCursors || {}) },
          rrBucketCursors: { ...(raw.rotation?.rrBucketCursors || {}) }
        },
        workerPolicy: normalizeWorkerPolicy(raw.workerPolicy || {}),
        nodeAssignments,
        cliModelPools: mergedPools,
        activeLocalLease: raw.activeLocalLease && typeof raw.activeLocalLease === 'object' ? raw.activeLocalLease : null,
        apiProviders: Array.isArray(raw.apiProviders) ? raw.apiProviders : [],
        cliAccounts: Array.isArray(raw.cliAccounts) ? raw.cliAccounts : [],
        rotationLog: Array.isArray(raw.rotationLog) ? raw.rotationLog : []
      };
    } catch {
      return defaultVaultState();
    }
  }

  save(nextVault = this.vault) {
    ensureDataDir();
    fs.writeFileSync(VAULT_PATH, JSON.stringify(nextVault, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  recordLog(entry) {
    this.vault.rotationLog.unshift({
      id: `rot-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      ...entry
    });
    if (this.vault.rotationLog.length > 80) {
      this.vault.rotationLog = this.vault.rotationLog.slice(0, 80);
    }
    this.save();
  }

  // Public/UI-safe view (NEVER exposes plaintext API keys!)
  getPublicState() {
    const now = Date.now();
    const providerCounters = {};
    const providerGroups = {};

    const apiProviders = this.vault.apiProviders.map((p) => {
      const plain = decryptSecret(p.apiKeyEnc);
      const cooldownMs = p.stats?.cooldownUntil ? Math.max(0, new Date(p.stats.cooldownUntil).getTime() - now) : 0;
      const risk = assessApiProviderRisk(p, this.vault.apiProviders, this.vault.rotation);
      const provKey = String(p.provider || 'custom').toLowerCase();
      providerCounters[provKey] = (providerCounters[provKey] || 0) + 1;
      const tokenIndex = providerCounters[provKey];
      const assignedNodeId = String(p.assignedNodeId || '').trim();
      const enabled = p.enabled !== false;
      const inCooldown = cooldownMs > 0;

      if (!providerGroups[provKey]) {
        providerGroups[provKey] = {
          provider: provKey,
          label: API_PROVIDER_PRESETS[provKey]?.label || provKey,
          total: 0,
          active: 0,
          cooldown: 0,
          disabled: 0,
          assignedNodes: []
        };
      }
      const grp = providerGroups[provKey];
      grp.total += 1;
      if (!enabled) grp.disabled += 1;
      else if (inCooldown) grp.cooldown += 1;
      else if (Boolean(plain) || provKey === 'custom') grp.active += 1;
      if (assignedNodeId && !grp.assignedNodes.includes(assignedNodeId)) {
        grp.assignedNodes.push(assignedNodeId);
      }

      return {
        id: p.id,
        name: p.name,
        provider: p.provider,
        protocol: p.protocol || API_PROVIDER_PRESETS[p.provider]?.protocol || 'openai',
        baseUrl: p.baseUrl,
        model: p.model,
        hasKey: Boolean(plain),
        keyPreview: maskSecret(plain),
        assignedNodeId,
        notes: p.notes || '',
        tokenIndex,
        priority: p.priority ?? 10,
        enabled,
        shareWithMesh: p.shareWithMesh !== false,
        dailyLimit: p.dailyLimit || 0,
        inCooldown,
        cooldownSecLeft: Math.ceil(cooldownMs / 1000),
        risk,
        stats: p.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 }
      };
    });

    const cliAccounts = this.vault.cliAccounts.map((a) => {
      const plain = decryptSecret(a.apiKeyEnc);
      const hasPassword = Boolean(decryptSecret(a.accountPasswordEnc));
      const hasTwoFa = Boolean(decryptSecret(a.twoFaNoteEnc));
      const cooldownMs = a.stats?.cooldownUntil ? Math.max(0, new Date(a.stats.cooldownUntil).getTime() - now) : 0;
      const profileExists = Boolean(a.profileDir && fs.existsSync(a.profileDir));
      let hasSessionFiles = false;
      if (profileExists) {
        try {
          hasSessionFiles = fs.readdirSync(a.profileDir).length > 0;
        } catch {}
      }
      const risk = assessCliAccountRisk(a, this.vault.cliAccounts, this.vault.rotation);
      const platforms = normalizeAccountPlatforms(a);
      const quota = normalizeQuota(a);
      const effectiveTier = a.planTier && a.planTier !== 'auto' ? a.planTier : (a.detectedTier || 'free');
      return {
        id: a.id,
        label: a.accountEmail || a.label,
        note: a.label && a.accountEmail && a.label !== a.accountEmail ? a.label : (a.note || ''),
        engine: a.engine,
        accountEmail: a.accountEmail || (/@/.test(a.label || '') ? a.label : ''),
        hasPassword,
        hasTwoFa,
        authMode: a.authMode || 'profile-dir',
        hasApiKey: Boolean(plain),
        keyPreview: maskSecret(plain),
        baseUrl: a.baseUrl || '',
        modelOverride: a.modelOverride || '',
        profileDir: a.profileDir || '',
        hasSessionFiles,
        autoSetupDone: Boolean(a.autoSetupDone),
        lastIntegrationCheck: a.lastIntegrationCheck || null,
        platforms,
        autoDisabledGemini: Boolean(a.autoDisabledGemini),
        planTier: a.planTier || 'auto',
        detectedTier: a.detectedTier || '',
        effectiveTier,
        quota,
        leasedToNodeId: a.leasedToNodeId || '',
        leasedToNodeName: a.leasedToNodeName || '',
        lastLeasedAt: a.lastLeasedAt || null,
        priority: a.priority ?? 10,
        enabled: a.enabled !== false,
        inCooldown: cooldownMs > 0,
        cooldownSecLeft: Math.ceil(cooldownMs / 1000),
        risk,
        stats: a.stats || { runs: 0, success: 0, rateLimits: 0, errors: 0 }
      };
    });

    const highRiskCount =
      apiProviders.filter((p) => p.enabled && p.risk?.level === 'high').length +
      cliAccounts.filter((a) => a.enabled && a.risk?.level === 'high').length;

    return {
      presets: API_PROVIDER_PRESETS,
      supportedClis: SUPPORTED_CLI_ENGINES,
      rotation: this.vault.rotation,
      workerPolicy: this.vault.workerPolicy,
      nodeAssignments: this.getWorkerAssignmentsList(),
      nodeAssignmentsMap: this.vault.nodeAssignments,
      cliModelPools: this.vault.cliModelPools,
      cliModelDefaults: CLI_MODEL_DEFAULTS,
      activeLocalLease: this.vault.activeLocalLease || null,
      providerGroups,
      apiProviders,
      cliAccounts,
      highRiskCount,
      sharedApiCount: apiProviders.filter((p) => p.enabled && p.shareWithMesh && p.hasKey).length,
      activeApiCount: apiProviders.filter((p) => p.enabled && p.hasKey && !p.inCooldown).length,
      activeAccountCount: cliAccounts.filter((a) => a.enabled && !a.inCooldown).length,
      rotationLog: this.vault.rotationLog.slice(0, 30)
    };
  }

  getMeshSummary() {
    const now = Date.now();
    const sharedProviders = this.vault.apiProviders.filter((p) => {
      const cooldownMs = p.stats?.cooldownUntil ? new Date(p.stats.cooldownUntil).getTime() - now : 0;
      return p.enabled !== false && p.shareWithMesh !== false && Boolean(decryptSecret(p.apiKeyEnc)) && cooldownMs <= 0;
    });
    const activeAccounts = this.vault.cliAccounts.filter((a) => {
      const cooldownMs = a.stats?.cooldownUntil ? new Date(a.stats.cooldownUntil).getTime() - now : 0;
      return a.enabled !== false && cooldownMs <= 0;
    });
    return {
      sharedApiCount: sharedProviders.length,
      models: sharedProviders.map((p) => `${p.name} (${p.model})`).slice(0, 6),
      cliAccountCount: activeAccounts.length,
      strategy: this.vault.rotation.strategy
    };
  }

  // =========================================================
  // CRUD: External API Providers
  // =========================================================
  upsertApiProvider(payload) {
    const providerType = String(payload.provider || 'openai').toLowerCase();
    const preset = API_PROVIDER_PRESETS[providerType] || API_PROVIDER_PRESETS.custom;
    const id = payload.id || `api-${crypto.randomBytes(4).toString('hex')}`;
    const existing = this.vault.apiProviders.find((p) => p.id === id);

    const baseUrl = String(payload.baseUrl || existing?.baseUrl || preset.baseUrl || '').trim().replace(/\/+$/, '');
    const model = String(payload.model || existing?.model || preset.defaultModel || '').trim();
    const name = String(payload.name || existing?.name || `${preset.label} (${model || 'API'})`).trim();
    if (!baseUrl) throw new Error('Thiếu Base URL của API.');
    if (!model) throw new Error('Thiếu tên Model cần gọi.');

    const rawKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKeyEnc = rawKey ? encryptSecret(rawKey) : (existing?.apiKeyEnc || '');
    if (!apiKeyEnc && providerType !== 'custom') {
      throw new Error('Thiếu API Key.');
    }

    const record = {
      id,
      name,
      provider: providerType,
      protocol: payload.protocol || preset.protocol || 'openai',
      baseUrl,
      model,
      apiKeyEnc,
      assignedNodeId: payload.assignedNodeId !== undefined ? String(payload.assignedNodeId || '').trim() : String(existing?.assignedNodeId || '').trim(),
      notes: payload.notes !== undefined ? String(payload.notes || '').trim() : String(existing?.notes || '').trim(),
      priority: Math.max(1, Math.min(100, Number(payload.priority ?? existing?.priority ?? 10) || 10)),
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled : true),
      shareWithMesh: payload.shareWithMesh !== undefined ? Boolean(payload.shareWithMesh) : (existing ? existing.shareWithMesh : true),
      dailyLimit: Math.max(0, Number(payload.dailyLimit ?? existing?.dailyLimit ?? 0) || 0),
      stats: existing?.stats || { requests: 0, success: 0, errors: 0, estTokens: 0, lastUsedAt: null, cooldownUntil: null, lastError: null }
    };

    if (existing) {
      Object.assign(existing, record);
    } else {
      this.vault.apiProviders.push(record);
    }
    this.save();
    return this.getPublicState().apiProviders.find((p) => p.id === id);
  }

  upsertManyApiTokens(payload = {}) {
    const providerType = String(payload.provider || 'kimi').toLowerCase();
    const preset = API_PROVIDER_PRESETS[providerType] || API_PROVIDER_PRESETS.custom;
    const baseUrl = String(payload.baseUrl || preset.baseUrl || '').trim().replace(/\/+$/, '');
    const model = String(payload.model || preset.defaultModel || '').trim();
    const baseName = String(payload.namePrefix || preset.label || providerType.toUpperCase()).trim();
    const assignedNodeId = String(payload.assignedNodeId || '').trim();
    const shareWithMesh = payload.shareWithMesh !== undefined ? Boolean(payload.shareWithMesh) : true;
    const priority = Math.max(1, Math.min(100, Number(payload.priority ?? 10) || 10));
    const notes = String(payload.notes || '').trim();

    if (!baseUrl) throw new Error('Thiếu Base URL của API.');
    if (!model) throw new Error('Thiếu tên Model cần gọi.');

    const rawLines = Array.isArray(payload.apiKeys)
      ? payload.apiKeys.flatMap((x) => String(x || '').split(/\r?\n/))
      : String(payload.apiKeys || '').split(/\r?\n/);

    const existingKeys = new Set();
    let existingCount = 0;
    for (const p of this.vault.apiProviders) {
      if (String(p.provider || '').toLowerCase() === providerType) {
        existingCount += 1;
        const plain = decryptSecret(p.apiKeyEnc);
        if (plain) existingKeys.add(plain);
      }
    }

    const added = [];
    const skipped = [];
    let nextIdx = existingCount + 1;

    for (const rawLine of rawLines) {
      const line = String(rawLine || '').trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;

      let customLabel = '';
      let key = line;
      const pipeIdx = line.indexOf('|');
      if (pipeIdx > 0) {
        customLabel = line.slice(0, pipeIdx).trim();
        key = line.slice(pipeIdx + 1).trim();
      }
      if (!key) {
        skipped.push({ raw: line, reason: 'empty' });
        continue;
      }
      if (existingKeys.has(key)) {
        skipped.push({ keyPreview: maskSecret(key), label: customLabel, reason: 'duplicate' });
        continue;
      }

      existingKeys.add(key);
      const entryName = customLabel || `${baseName} #${nextIdx}`;
      nextIdx += 1;

      const created = this.upsertApiProvider({
        provider: providerType,
        protocol: payload.protocol || preset.protocol || 'openai',
        name: entryName,
        baseUrl,
        model,
        apiKey: key,
        assignedNodeId,
        shareWithMesh,
        priority,
        notes,
        enabled: true
      });
      if (created) added.push(created);
    }

    if (added.length > 0) {
      this.recordLog({
        kind: 'api-batch-import',
        engine: providerType,
        target: `${baseName} (+${added.length} tokens)`,
        status: 'ok',
        message: `🔑 Đã thêm ${added.length} token ${providerType.toUpperCase()}${assignedNodeId ? ` cho máy ${assignedNodeId}` : ' vào Pool chung'}${skipped.length > 0 ? ` (bỏ qua ${skipped.length} trùng/trống)` : ''}`
      });
    }

    return {
      ok: true,
      added,
      skipped,
      count: added.length
    };
  }

  deleteApiProvider(id) {
    this.vault.apiProviders = this.vault.apiProviders.filter((p) => p.id !== id);
    this.save();
  }

  // =========================================================
  // CRUD: AI CLI Accounts (Multi-Account Rotation)
  // =========================================================
  upsertCliAccount(payload) {
    const engine = String(payload.engine || 'gemini').toLowerCase();
    if (engine !== 'all' && !SUPPORTED_CLI_ENGINES.includes(engine)) {
      throw new Error(`CLI không hỗ trợ: ${engine}`);
    }
    const id = payload.id || `acc-${crypto.randomBytes(4).toString('hex')}`;
    const existing = this.vault.cliAccounts.find((a) => a.id === id);

    const profileDir = existing?.profileDir || path.join(CLI_PROFILES_DIR, `${engine}-${id}`);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(path.join(profileDir, 'browser-profile'), { recursive: true });

    const rawKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKeyEnc = rawKey ? encryptSecret(rawKey) : (existing?.apiKeyEnc || '');

    const rawPass = typeof payload.accountPassword === 'string' ? payload.accountPassword : '';
    const accountPasswordEnc = rawPass ? encryptSecret(rawPass) : (existing?.accountPasswordEnc || '');

    const rawTwoFa = typeof payload.twoFaNote === 'string' ? payload.twoFaNote.trim() : '';
    const twoFaNoteEnc = rawTwoFa ? encryptSecret(rawTwoFa) : (existing?.twoFaNoteEnc || '');

    const mergedPlatforms = normalizeAccountPlatforms({
      engine,
      platforms: {
        ...(existing ? normalizeAccountPlatforms(existing) : {}),
        ...(payload.platforms && typeof payload.platforms === 'object' ? payload.platforms : {})
      }
    });

    // AUTO ANTI-BAN PROTECTION:
    // When adding a NEW Gmail/AI account and another enabled account ALREADY has Gemini rotation ON,
    // automatically turn OFF Gemini rotation by default on the new account so it can safely log into
    // other free-token AI platforms without triggering Google multi-account BAN!
    let autoDisabledGemini = existing ? Boolean(existing.autoDisabledGemini) : false;
    const otherActiveGeminiExists = this.vault.cliAccounts.some((a) => {
      if (a.id === id || a.enabled === false) return false;
      return Boolean(normalizeAccountPlatforms(a).gemini);
    });
    const autoGuardOn = this.vault.rotation.autoDisableDuplicateGemini !== false;
    if (!existing && autoGuardOn && mergedPlatforms.gemini && otherActiveGeminiExists && payload.forceEnableGemini !== true) {
      mergedPlatforms.gemini = false;
      autoDisabledGemini = true;
      // Ensure other free AI platforms stay available for this Gmail!
      mergedPlatforms.otherFree = true;
    } else if (payload.platforms && typeof payload.platforms.gemini === 'boolean') {
      autoDisabledGemini = !payload.platforms.gemini && otherActiveGeminiExists;
    }

    const validTiers = ['auto', 'free', 'pro', 'ultra', 'enterprise'];
    const planTier = validTiers.includes(String(payload.planTier || '').toLowerCase())
      ? String(payload.planTier).toLowerCase()
      : (existing?.planTier || 'auto');

    const prevQuota = existing?.quota && typeof existing.quota === 'object' ? { ...existing.quota } : {};
    if (payload.dailyLimitTokens && Number(payload.dailyLimitTokens) > 0) {
      prevQuota.dailyLimitTokens = Math.round(Number(payload.dailyLimitTokens));
    }
    if (typeof payload.overrideRemainingPct === 'number') {
      prevQuota.overrideRemainingPct = Math.max(0, Math.min(100, Math.round(payload.overrideRemainingPct)));
    }

    const cleanEmail = String(
      payload.accountEmail ??
      (/@/.test(String(payload.label || '')) ? payload.label : '') ??
      existing?.accountEmail ??
      ''
    ).trim();
    const effectiveEmail = cleanEmail || String(existing?.accountEmail || '').trim();
    const effectiveLabel = effectiveEmail || String(payload.label || existing?.label || `${engine === 'all' ? 'Gmail Đa Nền Tảng' : engine.toUpperCase()} #${this.vault.cliAccounts.length + 1}`).trim();
    const noteText = String(payload.note ?? (payload.label && effectiveEmail && payload.label.trim() !== effectiveEmail ? payload.label : existing?.note) ?? '').trim();

    const record = {
      id,
      label: effectiveLabel,
      note: noteText,
      engine,
      accountEmail: effectiveEmail,
      accountPasswordEnc,
      twoFaNoteEnc,
      authMode: rawKey || apiKeyEnc ? 'api-key' : (payload.authMode || existing?.authMode || 'profile-dir'),
      apiKeyEnc,
      baseUrl: String(payload.baseUrl ?? existing?.baseUrl ?? '').trim(),
      modelOverride: String(payload.modelOverride ?? existing?.modelOverride ?? '').trim(),
      profileDir,
      autoSetupDone: existing?.autoSetupDone || false,
      lastIntegrationCheck: existing?.lastIntegrationCheck || null,
      platforms: mergedPlatforms,
      autoDisabledGemini,
      planTier,
      detectedTier: existing?.detectedTier || '',
      quota: prevQuota,
      priority: Math.max(1, Math.min(100, Number(payload.priority ?? existing?.priority ?? (this.vault.cliAccounts.length + 1)) || 10)),
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled : true),
      stats: existing?.stats || { runs: 0, success: 0, rateLimits: 0, errors: 0, lastUsedAt: null, cooldownUntil: null, lastError: null }
    };

    if (existing) {
      Object.assign(existing, record);
    } else {
      this.vault.cliAccounts.push(record);
    }
    this.save();
    if (autoDisabledGemini && !existing) {
      this.recordLog({
        kind: 'anti-ban-guard',
        engine: 'gemini',
        target: record.label,
        status: 'ok',
        message: '🛡️ Phát hiện đã có Gmail bật Gemini → Tự tắt xoay vòng Gemini trên tài khoản mới (vẫn bật cho các nền tảng AI Free khác).'
      });
    }
    return this.getPublicState().cliAccounts.find((a) => a.id === id);
  }

  // Exclusive 1-at-a-time Account Activation (Off other accounts on same vendor -> On THIS account!)
  activateExclusiveAccount(accountId, { platform = 'gemini' } = {}) {
    const target = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!target) throw new Error('Không tìm thấy tài khoản.');
    const plat = ACCOUNT_PLATFORMS.includes(platform) ? platform : 'gemini';
    const turnedOff = [];

    for (const a of this.vault.cliAccounts) {
      const p = normalizeAccountPlatforms(a);
      if (a.id === target.id) {
        p[plat] = true;
        a.platforms = p;
        a.enabled = true;
        if (plat === 'gemini') a.autoDisabledGemini = false;
        if (a.stats) a.stats.cooldownUntil = null;
      } else if (p[plat]) {
        p[plat] = false;
        a.platforms = p;
        if (plat === 'gemini') a.autoDisabledGemini = true;
        turnedOff.push(a.label);
      }
    }
    this.save();
    this.recordLog({
      kind: 'exclusive-switch',
      engine: plat,
      target: target.label,
      status: 'ok',
      message: turnedOff.length > 0
        ? `🔀 Đã tắt ${plat.toUpperCase()} trên [${turnedOff.join(', ')}] → Mở độc quyền "${target.label}" (tránh BAN trùng hãng)`
        : `🟢 Đã bật độc quyền ${plat.toUpperCase()} trên "${target.label}"`
    });
    return {
      ok: true,
      platform: plat,
      activated: target.label,
      turnedOff,
      account: this.getPublicState().cliAccounts.find((a) => a.id === accountId)
    };
  }

  // Probe Account Plan Tier (Free / AI Pro / AI Ultra / Enterprise) & Remaining Quota!
  async probeAccountTierAndQuota(accountId) {
    const acc = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!acc) throw new Error('Không tìm thấy tài khoản.');

    let detectedTier = acc.detectedTier || 'free';
    const notes = [];
    const apiKey = decryptSecret(acc.apiKeyEnc);

    // 1. Inspect isolated CLI profile files for subscription / tier hints
    if (acc.profileDir && fs.existsSync(acc.profileDir)) {
      const scanCandidates = [
        path.join(acc.profileDir, '.gemini', 'settings.json'),
        path.join(acc.profileDir, '.gemini', 'oauth_creds.json'),
        path.join(acc.profileDir, '.claude', '.credentials.json'),
        path.join(acc.profileDir, '.codex', 'auth.json'),
        path.join(acc.profileDir, '.agy', 'account.json')
      ];
      for (const fp of scanCandidates) {
        if (!fs.existsSync(fp)) continue;
        try {
          const raw = fs.readFileSync(fp, 'utf8');
          if (/ultra|max_20x|ai_ultra/i.test(raw)) {
            detectedTier = 'ultra';
            notes.push(`Phát hiện dấu hiệu gói Ultra/Max trong ${path.basename(fp)}`);
          } else if (/pro|plus|max|paid|one_ai_premium|advanced/i.test(raw) && TIER_RANK[detectedTier] < TIER_RANK.pro) {
            detectedTier = 'pro';
            notes.push(`Phát hiện dấu hiệu gói Pro/Plus trong ${path.basename(fp)}`);
          } else if (/enterprise|workspace|business|team/i.test(raw)) {
            detectedTier = 'enterprise';
            notes.push(`Phát hiện gói Workspace/Enterprise trong ${path.basename(fp)}`);
          } else {
            notes.push(`Đã có phiên đăng nhập tại ${path.basename(fp)}`);
          }
        } catch {}
      }
    }

    // 2. If Gemini API Key present, run free metadata probe (/v1beta/models)
    if (apiKey && /^AIza/i.test(apiKey)) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, {
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const data = await res.json();
          const names = (data.models || []).map((m) => String(m.name || '').toLowerCase());
          if (names.some((n) => /ultra/.test(n))) {
            detectedTier = 'ultra';
            notes.push('Google API Key hỗ trợ model Ultra');
          } else if (names.some((n) => /gemini-2\.5-pro|gemini-3/.test(n))) {
            if (TIER_RANK[detectedTier] < TIER_RANK.pro) detectedTier = 'pro';
            notes.push(`Google API hợp lệ (${names.length} models, có dòng Pro)`);
          } else {
            notes.push(`Google API hợp lệ (${names.length} models)`);
          }
        } else if (res.status === 429) {
          notes.push('API đang chạm giới hạn 429 (Quota tạm cạn)');
          acc.stats = acc.stats || {};
          acc.stats.cooldownUntil = new Date(Date.now() + (this.vault.rotation.cooldownMinutes || 30) * 60 * 1000).toISOString();
        } else {
          notes.push(`Google API trả HTTP ${res.status}`);
        }
      } catch (err) {
        notes.push(`Không gọi được Google API: ${err.message}`);
      }
    }

    // 3. Fallback hint from label/email if user named it (e.g. "Gmail Ultra #1" or "TK Pro")
    const hintText = `${acc.label || ''} ${acc.accountEmail || ''}`;
    if (detectedTier === 'free') {
      if (/\bultra\b/i.test(hintText)) {
        detectedTier = 'ultra';
        notes.push('Nhận diện gói AI Ultra theo nhãn tài khoản');
      } else if (/\bpro\b|\bplus\b|\bpremium\b/i.test(hintText)) {
        detectedTier = 'pro';
        notes.push('Nhận diện gói AI Pro theo nhãn tài khoản');
      }
    }

    acc.detectedTier = detectedTier;
    const effectiveTier = acc.planTier && acc.planTier !== 'auto' ? acc.planTier : detectedTier;
    acc.quota = {
      ...(acc.quota || {}),
      dailyLimitTokens: acc.quota?.dailyLimitTokens || TIER_DEFAULT_DAILY_TOKENS[effectiveTier] || 50000,
      lastCheckedAt: new Date().toISOString(),
      probeDetail: notes.length > 0 ? notes.join(' • ') : `Gói ước tính: ${effectiveTier.toUpperCase()} (bạn có thể chọn chính xác Free / Pro / Ultra trên thẻ)`
    };
    this.save();
    this.recordLog({
      kind: 'tier-probe',
      engine: acc.engine,
      target: acc.label,
      status: 'ok',
      message: `🔍 Kiểm tra gói & Quota: ${effectiveTier.toUpperCase()} — ${acc.quota.probeDetail}`
    });
    return {
      ok: true,
      detectedTier,
      effectiveTier,
      account: this.getPublicState().cliAccounts.find((a) => a.id === accountId)
    };
  }

  reorderItems({ kind, order = [] }) {
    if (!Array.isArray(order) || order.length === 0) return this.getPublicState();
    if (kind === 'cliOrder') {
      const cleaned = order.filter((e) => SUPPORTED_CLI_ENGINES.includes(e));
      // Append any remaining supported CLIs not listed so nothing disappears
      for (const e of SUPPORTED_CLI_ENGINES) {
        if (!cleaned.includes(e)) cleaned.push(e);
      }
      this.vault.rotation.cliOrder = cleaned;
      this.save();
      return this.getPublicState();
    }
    if (kind === 'apiProviders') {
      const map = new Map(this.vault.apiProviders.map((p) => [p.id, p]));
      const next = [];
      for (const id of order) {
        if (map.has(id)) {
          next.push(map.get(id));
          map.delete(id);
        }
      }
      for (const rest of map.values()) next.push(rest);
      next.forEach((p, idx) => { p.priority = idx + 1; });
      this.vault.apiProviders = next;
      this.save();
      return this.getPublicState();
    }
    if (kind === 'cliAccounts') {
      const map = new Map(this.vault.cliAccounts.map((a) => [a.id, a]));
      const next = [];
      for (const id of order) {
        if (map.has(id)) {
          next.push(map.get(id));
          map.delete(id);
        }
      }
      for (const rest of map.values()) next.push(rest);
      next.forEach((a, idx) => { a.priority = idx + 1; });
      this.vault.cliAccounts = next;
      this.save();
      return this.getPublicState();
    }
    return this.getPublicState();
  }

  getDecryptedAccountForLocalSetup(accountId) {
    const a = this.vault.cliAccounts.find((x) => x.id === accountId);
    if (!a) throw new Error('Không tìm thấy tài khoản.');
    return {
      id: a.id,
      label: a.label,
      engine: a.engine,
      accountEmail: a.accountEmail || '',
      accountPassword: decryptSecret(a.accountPasswordEnc),
      twoFaNote: decryptSecret(a.twoFaNoteEnc),
      apiKey: decryptSecret(a.apiKeyEnc),
      profileDir: a.profileDir,
      browserProfileDir: path.join(a.profileDir, 'browser-profile')
    };
  }

  deleteCliAccount(id) {
    const target = this.vault.cliAccounts.find((a) => a.id === id);
    this.vault.cliAccounts = this.vault.cliAccounts.filter((a) => a.id !== id);
    for (const asgn of Object.values(this.vault.nodeAssignments || {})) {
      if (asgn && asgn.accountId === id) {
        asgn.accountId = '';
        asgn.accountEmail = '';
        asgn.rotateAt = null;
      }
    }
    this.save();
    if (target?.profileDir && target.profileDir.startsWith(CLI_PROFILES_DIR)) {
      try { fs.rmSync(target.profileDir, { recursive: true, force: true }); } catch {}
    }
  }

  updateRotationSettings(patch = {}) {
    const r = this.vault.rotation;
    if (['round-robin', 'least-used', 'priority-failover'].includes(patch.strategy)) {
      r.strategy = patch.strategy;
    }
    if (Array.isArray(patch.cliOrder) && patch.cliOrder.length > 0) {
      const cleaned = patch.cliOrder.filter((e) => SUPPORTED_CLI_ENGINES.includes(e));
      if (cleaned.length > 0) r.cliOrder = cleaned;
    }
    if (patch.cooldownMinutes && Number(patch.cooldownMinutes) >= 1) {
      r.cooldownMinutes = Math.min(1440, Math.round(Number(patch.cooldownMinutes)));
    }
    if (typeof patch.safeAntiBan === 'boolean') {
      r.safeAntiBan = patch.safeAntiBan;
    }
    if (typeof patch.preferExternalApiOverLocal === 'boolean') {
      r.preferExternalApiOverLocal = patch.preferExternalApiOverLocal;
    }
    if (typeof patch.fallbackToExternalApi === 'boolean') {
      r.fallbackToExternalApi = patch.fallbackToExternalApi;
    }
    if (typeof patch.fallbackToLocalAi === 'boolean') {
      r.fallbackToLocalAi = patch.fallbackToLocalAi;
    }
    this.save();
    return this.vault.rotation;
  }

  resetAllCooldowns() {
    for (const p of this.vault.apiProviders) {
      if (p.stats) {
        p.stats.cooldownUntil = null;
        p.stats.lastError = null;
      }
    }
    for (const a of this.vault.cliAccounts) {
      if (a.stats) {
        a.stats.cooldownUntil = null;
        a.stats.lastError = null;
      }
    }
    this.save();
  }

  // Build isolated env vars for a specific CLI account (keeps multiple accounts cleanly separated!)
  buildAccountEnv(account) {
    const base = getEnhancedEnv();
    const extra = typeof this.getExtraEnv === 'function' ? (this.getExtraEnv() || {}) : {};
    if (!account) return { ...base, ...extra };
    const env = { ...base, ...extra };
    const profileDir = account.profileDir;
    const apiKey = decryptSecret(account.apiKeyEnc);

    if (profileDir) {
      fs.mkdirSync(profileDir, { recursive: true });
      const xdgConfig = path.join(profileDir, '.config');
      const browserProfile = path.join(profileDir, 'browser-profile');
      fs.mkdirSync(xdgConfig, { recursive: true });
      fs.mkdirSync(browserProfile, { recursive: true });
      env.XDG_CONFIG_HOME = xdgConfig;
      env.TUNLINK_ACCOUNT_ID = account.id;
      env.TUNLINK_ACCOUNT_EMAIL = account.accountEmail || '';
      env.TUNLINK_PROFILE_DIR = profileDir;
      env.TUNLINK_BROWSER_PROFILE_DIR = browserProfile;
      if (account.engine === 'claude' || account.engine === 'all') {
        env.CLAUDE_CONFIG_DIR = path.join(profileDir, '.claude');
      }
      if (account.engine === 'codex' || account.engine === 'all') {
        env.CODEX_HOME = path.join(profileDir, '.codex');
      }
      if (account.engine === 'gemini' || account.engine === 'all') {
        env.GEMINI_CLI_HOME = path.join(profileDir, '.gemini');
      }
      if (account.engine === 'opencode' || account.engine === 'all') {
        env.OPENCODE_CONFIG_DIR = path.join(profileDir, '.opencode');
      }
      if (account.engine === 'agy' || account.engine === 'all') {
        env.ANTIGRAVITY_HOME = path.join(profileDir, '.agy');
        env.AGY_HOME = path.join(profileDir, '.agy');
      }
    }

    if (apiKey) {
      if (account.engine === 'claude') env.ANTHROPIC_API_KEY = apiKey;
      else if (account.engine === 'codex') env.OPENAI_API_KEY = apiKey;
      else if (account.engine === 'gemini') {
        env.GEMINI_API_KEY = apiKey;
        env.GOOGLE_API_KEY = apiKey;
      } else if (account.engine === 'opencode') {
        env.OPENAI_API_KEY = apiKey;
        env.OPENROUTER_API_KEY = apiKey;
        env.ANTHROPIC_API_KEY = apiKey;
      } else if (account.engine === 'agy') {
        env.GEMINI_API_KEY = apiKey;
      }
    }

    if (account.baseUrl) {
      if (account.engine === 'claude') env.ANTHROPIC_BASE_URL = account.baseUrl;
      else if (account.engine === 'codex' || account.engine === 'opencode') env.OPENAI_BASE_URL = account.baseUrl;
    }

    return env;
  }

  // Auto-setup isolated profile, auto-install missing CLI if requested, and open pre-configured login flow!
  autoSetupCliAccount(accountId, { targetEngine = '' } = {}) {
    const account = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Không tìm thấy tài khoản CLI.');
    const eng = (targetEngine || (account.engine === 'all' ? 'gemini' : account.engine)).toLowerCase();
    const env = this.buildAccountEnv(account);
    const browserProfile = path.join(account.profileDir, 'browser-profile');
    fs.mkdirSync(browserProfile, { recursive: true });

    // Pre-seed isolated CLI config directories cleanly
    const subDirs = ['.claude', '.codex', '.gemini', '.opencode', '.agy'];
    for (const d of subDirs) {
      fs.mkdirSync(path.join(account.profileDir, d), { recursive: true });
    }

    const npmPkgMap = {
      gemini: '@google/gemini-cli',
      claude: '@anthropic-ai/claude-code',
      codex: '@openai/codex',
      opencode: 'opencode-ai'
    };
    const loginCmdMap = {
      claude: 'claude',
      codex: 'codex login',
      gemini: 'gemini',
      agy: 'agy',
      opencode: 'opencode auth login'
    };
    const cmd = loginCmdMap[eng] || eng;
    const npmPkg = npmPkgMap[eng] || '';

    if (process.platform === 'win32') {
      const title = `TunLink Auto-Setup - ${account.label} (${eng})`;
      const installStep = npmPkg
        ? `where ${eng} >nul 2>&1 || (echo [TunLink] Chua thay ${eng}, dang tu cai dat ${npmPkg}... && npm install -g ${npmPkg})`
        : `echo [TunLink] Kiem tra CLI ${eng}...`;
      const emailHint = account.accountEmail ? `echo Tai khoan Gmail/ID: ${account.accountEmail}` : 'echo Tai khoan rieng biet';
      const fullBatCmd = `echo ================================================ && echo  TunLink Auto-Setup [${account.label}] (${eng}) && ${emailHint} && echo  Profile rieng: ${account.profileDir} && echo ================================================ && ${installStep} && echo. && ${cmd}`;
      const child = spawn(
        'cmd.exe',
        ['/c', 'start', title, 'cmd.exe', '/k', fullBatCmd],
        { detached: true, stdio: 'ignore', env }
      );
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', ['-a', 'Terminal', account.profileDir], { detached: true, stdio: 'ignore', env });
      child.unref();
    } else {
      const installLine = npmPkg ? `command -v ${eng} >/dev/null 2>&1 || npm install -g ${npmPkg};` : '';
      const child = spawn('x-terminal-emulator', ['-e', `bash -lc "${installLine} ${cmd}; exec bash"`], { detached: true, stdio: 'ignore', env });
      child.unref();
    }

    account.autoSetupDone = true;
    this.save();
    this.recordLog({
      kind: 'cli-autosetup',
      engine: eng,
      target: account.label,
      status: 'opened',
      message: `Khởi chạy Tự Setup & Đăng nhập (${eng}) cho ${account.accountEmail || account.label}`
    });
    return {
      ok: true,
      label: account.label,
      engine: eng,
      accountEmail: account.accountEmail || '',
      profileDir: account.profileDir,
      browserProfile,
      command: cmd
    };
  }

  // Update / Change encrypted account password (and optional 2FA note)
  updateAccountPassword(accountId, { newPassword = '', twoFaNote = undefined } = {}) {
    const account = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Không tìm thấy tài khoản.');
    const pw = String(newPassword || '').trim();
    if (!pw || pw.length < 3) {
      throw new Error('Mật khẩu mới phải có ít nhất 3 ký tự.');
    }
    account.accountPasswordEnc = encryptSecret(pw);
    if (twoFaNote !== undefined) {
      const clean2fa = String(twoFaNote || '').trim();
      account.twoFaNoteEnc = clean2fa ? encryptSecret(clean2fa) : '';
    }
    this.save();
    this.recordLog({
      kind: 'password-change',
      engine: account.engine,
      target: account.accountEmail || account.label,
      status: 'ok',
      message: `🔑 Đã đổi và mã hóa AES-256-GCM mật khẩu mới cho ${account.accountEmail || account.label}`
    });
    return {
      ok: true,
      account: this.getPublicState().cliAccounts.find((a) => a.id === accountId)
    };
  }

  // Test companion CLI tools, Google Drive, GitHub, OneDrive & Cloud channels to optimize companion apps!
  async testCompanionIntegrations(accountId, { cloudHub = null } = {}) {
    const account = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Không tìm thấy tài khoản.');

    const email = String(account.accountEmail || account.label || '').trim().toLowerCase();
    const env = this.buildAccountEnv(account);
    const items = [];

    // 1. Test installed AI CLIs + isolated session status
    try {
      const clis = await detectAllAiClis(true);
      const installed = Object.values(clis || {}).filter((c) => c && c.available);
      const installedNames = installed.map((c) => c.id);
      const hasSession = Boolean(
        account.profileDir &&
        ['.gemini/oauth_creds.json', '.claude/.credentials.json', '.codex/auth.json', '.agy/account.json'].some((rel) =>
          fs.existsSync(path.join(account.profileDir, rel))
        )
      );
      items.push({
        id: 'cli',
        name: 'AI CLI Tools',
        status: installedNames.length > 0 ? 'ok' : 'warn',
        detail: installedNames.length > 0
          ? `Đã cài ${installedNames.length} CLI (${installedNames.join(', ')})${hasSession ? ' • Đã có phiên đăng nhập riêng' : ' • Sẵn sàng đăng nhập'}`
          : 'Chưa phát hiện CLI nào trong PATH — cửa sổ Setup sẽ tự cài'
      });
    } catch (err) {
      items.push({ id: 'cli', name: 'AI CLI Tools', status: 'warn', detail: err.message });
    }

    // 2. Test Google Drive & OneDrive via CloudHub
    try {
      const cloudState = cloudHub && typeof cloudHub.getPublicState === 'function' ? cloudHub.getPublicState() : null;
      const drives = cloudState?.drives || [];
      const channels = cloudState?.channels || [];

      const gdriveMatch = drives.find(
        (d) =>
          (d.provider === 'gdrive' || /google\s*drive/i.test(d.name || d.provider || '')) &&
          ((d.linkedAccountId && d.linkedAccountId === account.id) ||
            (d.email && email && d.email.toLowerCase() === email))
      );
      const anyGdrive = gdriveMatch || drives.find((d) => d.provider === 'gdrive' || /google/i.test(d.provider || ''));
      items.push({
        id: 'gdrive',
        name: 'Google Drive',
        status: gdriveMatch ? 'ok' : anyGdrive ? 'info' : 'warn',
        detail: gdriveMatch
          ? `Đã gắn Google Drive cho ${email} (${gdriveMatch.name || 'Sẵn sàng backup & đồng bộ'})`
          : anyGdrive
          ? `Có ổ Google Drive (${anyGdrive.name}) nhưng chưa gắn riêng cho ${email} — bấm "☁️ Drive & Kênh" để tối ưu`
          : 'Chưa kết nối Google Drive — bấm "☁️ Drive & Kênh" để gắn ổ sao lưu tự động'
      });

      const onedrive = drives.find((d) => /onedrive/i.test(d.provider || d.name || ''));
      if (onedrive) {
        items.push({
          id: 'onedrive',
          name: 'OneDrive',
          status: 'ok',
          detail: `Sẵn sàng (${onedrive.name || 'OneDrive'})`
        });
      }

      // 3. Test GitHub (CloudHub GitHub token + `gh auth status` + `git config user.email`)
      const ghChannel = channels.find((c) => /github/i.test(c.provider || c.type || c.name || '') && c.enabled !== false);
      let ghCliOk = false;
      let ghUser = '';
      let gitEmail = '';
      try {
        const { stdout } = await execFileAsync('gh', ['auth', 'status'], { timeout: 3000, windowsHide: true, env });
        ghCliOk = /Logged in to/i.test(stdout || '');
        const m = String(stdout || '').match(/account\s+([^\s(]+)/i);
        if (m) ghUser = m[1];
      } catch (ghErr) {
        const combined = `${ghErr?.stdout || ''}\n${ghErr?.stderr || ''}`;
        if (/Logged in to/i.test(combined)) {
          ghCliOk = true;
          const m = combined.match(/account\s+([^\s(]+)/i);
          if (m) ghUser = m[1];
        }
      }
      try {
        const { stdout } = await execFileAsync('git', ['config', '--global', 'user.email'], { timeout: 2500, windowsHide: true, env });
        gitEmail = String(stdout || '').trim();
      } catch {}

      const ghReady = Boolean(ghChannel || ghCliOk);
      items.push({
        id: 'github',
        name: 'GitHub',
        status: ghReady ? 'ok' : (gitEmail ? 'info' : 'warn'),
        detail: ghCliOk
          ? `GitHub CLI đã đăng nhập${ghUser ? ` (${ghUser})` : ''}${gitEmail ? ` • git email: ${gitEmail}` : ''}`
          : ghChannel
          ? `Đã kết nối kênh GitHub trên Cloud Hub${gitEmail ? ` • git email: ${gitEmail}` : ''}`
          : gitEmail
          ? `Git đã cấu hình (${gitEmail}) — chưa đăng nhập GitHub CLI/Token`
          : 'Chưa kết nối GitHub CLI / Token (có thể kết nối trong Cloud Hub)'
      });
    } catch (err) {
      items.push({ id: 'cloud', name: 'Google Drive & GitHub', status: 'warn', detail: err.message });
    }

    const okCount = items.filter((x) => x.status === 'ok').length;
    const summary = `${okCount}/${items.length} ứng dụng đi kèm sẵn sàng (${items.map((x) => `${x.status === 'ok' ? '✅' : x.status === 'info' ? 'ℹ️' : '⚠️'} ${x.name}`).join(' • ')})`;
    const result = {
      checkedAt: new Date().toISOString(),
      okCount,
      totalCount: items.length,
      summary,
      items
    };

    account.lastIntegrationCheck = result;
    this.save();
    this.recordLog({
      kind: 'companion-test',
      engine: account.engine,
      target: account.accountEmail || account.label,
      status: okCount > 0 ? 'ok' : 'info',
      message: `🧪 Test ứng dụng đi kèm (CLI, Google Drive, GitHub): ${summary}`
    });
    return result;
  }

  // Combined Auto-Setup + Login + Companion Integration Test (CLI, Google Drive, GitHub, Quota)
  async autoSetupAndTestAccount(accountId, { targetEngine = '', cloudHub = null } = {}) {
    const setupOut = this.autoSetupCliAccount(accountId, { targetEngine });
    const [integrationCheck, tierProbe] = await Promise.all([
      this.testCompanionIntegrations(accountId, { cloudHub }).catch((err) => ({
        checkedAt: new Date().toISOString(),
        okCount: 0,
        totalCount: 0,
        summary: `Lỗi kiểm tra ứng dụng đi kèm: ${err.message}`,
        items: []
      })),
      this.probeAccountTierAndQuota(accountId).catch(() => null)
    ]);
    return {
      ...setupOut,
      integrationCheck,
      tierProbe: tierProbe ? { detectedTier: tierProbe.detectedTier, effectiveTier: tierProbe.effectiveTier } : null
    };
  }

  // Launch interactive terminal on host so user can log into a specific isolated CLI account!
  launchCliAccountLogin(accountId) {
    return this.autoSetupCliAccount(accountId);
  }

  // =========================================================
  // Smart Selector: Pick next External API Provider
  // =========================================================
  selectNextApiProvider({ preferredId = '', meshOnly = false, excludeIds = [] } = {}) {
    const now = Date.now();
    const candidates = this.vault.apiProviders.filter((p) => {
      if (p.enabled === false) return false;
      if (meshOnly && p.shareWithMesh === false) return false;
      if (excludeIds.includes(p.id)) return false;
      if (p.provider !== 'custom' && !decryptSecret(p.apiKeyEnc)) return false;
      const cd = p.stats?.cooldownUntil ? new Date(p.stats.cooldownUntil).getTime() : 0;
      if (cd > now) return false;
      return true;
    });

    if (candidates.length === 0) return null;
    if (preferredId) {
      const exact = candidates.find((p) => p.id === preferredId);
      if (exact) return exact;
    }

    const strategy = this.vault.rotation.strategy || 'round-robin';
    if (strategy === 'priority-failover') {
      candidates.sort((a, b) => (a.priority ?? 10) - (b.priority ?? 10));
      return candidates[0];
    }
    if (strategy === 'least-used') {
      candidates.sort((a, b) => (a.stats?.requests || 0) - (b.stats?.requests || 0));
      return candidates[0];
    }
    // round-robin
    const idx = (this.vault.rotation.rrApiCursor || 0) % candidates.length;
    this.vault.rotation.rrApiCursor = (idx + 1) % Math.max(1, candidates.length);
    return candidates[idx];
  }

  // =========================================================
  // Execute Chat Completion against External API Pool (with Automatic Failover & Rotation!)
  // =========================================================
  async callExternalApi({ messages = [], prompt = '', model = '', providerId = '', meshRequest = false, temperature = 0.2 } = {}) {
    const chatMessages = messages.length > 0 ? messages : [{ role: 'user', content: String(prompt || '') }];
    const triedIds = [];
    let lastErr = null;

    for (let attempt = 0; attempt < Math.max(1, this.vault.apiProviders.length); attempt++) {
      const prov = this.selectNextApiProvider({
        preferredId: attempt === 0 ? providerId : '',
        meshOnly: meshRequest,
        excludeIds: triedIds
      });
      if (!prov) break;
      triedIds.push(prov.id);

      const apiKey = decryptSecret(prov.apiKeyEnc);
      const useModel = (attempt === 0 && model) ? model : prov.model;
      const startedAt = Date.now();
      prov.stats = prov.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 };
      prov.stats.requests += 1;
      prov.stats.lastUsedAt = new Date().toISOString();

      try {
        let reply = '';
        let estTokens = 0;

        if (prov.protocol === 'anthropic') {
          const sysMsgs = chatMessages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
          const nonSys = chatMessages.filter((m) => m.role !== 'system').map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: String(m.content || '')
          }));
          const endpoint = prov.baseUrl.endsWith('/messages') ? prov.baseUrl : `${prov.baseUrl}/messages`;
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify({
              model: useModel,
              max_tokens: 4096,
              temperature,
              ...(sysMsgs ? { system: sysMsgs } : {}),
              messages: nonSys.length > 0 ? nonSys : [{ role: 'user', content: String(prompt || 'Hello') }]
            }),
            signal: AbortSignal.timeout(90000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 300)}`);
          const data = JSON.parse(rawText);
          reply = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
          estTokens = (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0);
        } else {
          // OpenAI-compatible (OpenAI, Gemini OpenAI endpoint, OpenRouter, Groq, DeepSeek, Custom)
          const endpoint = prov.baseUrl.endsWith('/chat/completions')
            ? prov.baseUrl
            : `${prov.baseUrl}/chat/completions`;
          const headers = { 'Content-Type': 'application/json' };
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
          if (prov.provider === 'openrouter') {
            headers['HTTP-Referer'] = 'https://tunlink.local';
            headers['X-Title'] = 'TunLink AI Swarm';
          }
          const res = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: useModel,
              temperature,
              messages: chatMessages
            }),
            signal: AbortSignal.timeout(90000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 300)}`);
          const data = JSON.parse(rawText);
          reply = data.choices?.[0]?.message?.content || data.message?.content || '';
          estTokens = data.usage?.total_tokens || Math.ceil((JSON.stringify(chatMessages).length + reply.length) / 4);
        }

        prov.stats.success += 1;
        prov.stats.estTokens = (prov.stats.estTokens || 0) + estTokens;
        prov.stats.lastError = null;
        this.save();

        this.recordLog({
          kind: 'external-api',
          engine: prov.provider,
          target: `${prov.name} (${useModel})`,
          status: 'ok',
          durationMs: Date.now() - startedAt,
          estTokens,
          message: meshRequest ? 'Phục vụ máy khác trong mạng' : 'Gọi API thành công'
        });

        return {
          ok: true,
          providerId: prov.id,
          providerName: prov.name,
          provider: prov.provider,
          model: useModel,
          reply: String(reply || '').trim(),
          estTokens,
          durationMs: Date.now() - startedAt
        };
      } catch (err) {
        lastErr = err;
        prov.stats.errors = (prov.stats.errors || 0) + 1;
        prov.stats.lastError = String(err.message || err).slice(0, 220);

        // Auto-cooldown on rate-limit / quota / 429 / auth failure so pool immediately rotates!
        if (isRateLimitError(err.message) || /HTTP (401|402|403|429)/i.test(err.message)) {
          const cdMin = Math.max(5, Number(this.vault.rotation.cooldownMinutes) || 30);
          prov.stats.cooldownUntil = new Date(Date.now() + cdMin * 60 * 1000).toISOString();
        }
        this.save();

        this.recordLog({
          kind: 'external-api',
          engine: prov.provider,
          target: `${prov.name} (${useModel})`,
          status: 'failover',
          message: `Chuyển xoay vòng do lỗi: ${prov.stats.lastError}`
        });
      }
    }

    throw new Error(
      lastErr
        ? `Tất cả External API đều lỗi hoặc hết hạn mức. Lỗi cuối: ${lastErr.message}`
        : 'Chưa có External API nào đang bật (hoặc tất cả đang trong thời gian chờ cooldown).'
    );
  }

  // =========================================================
  // Smart Selector: Pick next CLI Account & CLI Engine Rotation Plan
  // =========================================================
  selectAccountForEngine(engine, excludeIds = []) {
    const now = Date.now();
    const candidates = this.vault.cliAccounts.filter((a) => {
      if ((a.engine !== engine && a.engine !== 'all') || a.enabled === false) return false;
      if (excludeIds.includes(a.id)) return false;
      const cd = a.stats?.cooldownUntil ? new Date(a.stats.cooldownUntil).getTime() : 0;
      return cd <= now;
    });
    if (candidates.length === 0) return null;

    const strategy = this.vault.rotation.strategy || 'round-robin';
    if (strategy === 'priority-failover') {
      candidates.sort((a, b) => (a.priority ?? 10) - (b.priority ?? 10));
      return candidates[0];
    }
    if (strategy === 'least-used') {
      candidates.sort((a, b) => (a.stats?.runs || 0) - (b.stats?.runs || 0));
      return candidates[0];
    }
    const cur = this.vault.rotation.rrAccountCursors[engine] || 0;
    const idx = cur % candidates.length;
    this.vault.rotation.rrAccountCursors[engine] = (idx + 1) % Math.max(1, candidates.length);
    return candidates[idx];
  }

  /**
   * Build an ordered rotation plan of CLI candidates:
   * - If `engine === 'auto-rotate'`: rotates across installed CLIs (`cliOrder`) & their configured accounts!
   * - If a specific CLI (`claude`, `gemini`, `codex`, `agy`, `opencode`) is chosen: rotates across its configured accounts first, then default system profile!
   */
  buildCliRotationPlan({ requestedEngine = 'auto-rotate', availableClis = [] } = {}) {
    const installedSet = new Set(availableClis);
    const plan = [];

    let engineOrder = [];
    if (requestedEngine === 'auto-rotate') {
      const configuredOrder = (this.vault.rotation.cliOrder || SUPPORTED_CLI_ENGINES).filter(
        (e) => installedSet.size === 0 || installedSet.has(e)
      );
      const list = configuredOrder.length > 0 ? configuredOrder : [...installedSet].filter((e) => SUPPORTED_CLI_ENGINES.includes(e));
      if (list.length > 0) {
        const strategy = this.vault.rotation.strategy || 'round-robin';
        if (strategy === 'round-robin') {
          const startIdx = (this.vault.rotation.rrCliCursor || 0) % list.length;
          this.vault.rotation.rrCliCursor = (startIdx + 1) % list.length;
          engineOrder = [...list.slice(startIdx), ...list.slice(0, startIdx)];
        } else {
          engineOrder = [...list];
        }
      }
    } else if (SUPPORTED_CLI_ENGINES.includes(requestedEngine)) {
      engineOrder = [requestedEngine];
    }

    // For each engine in rotation order:
    // In Safe Anti-Ban mode, pick AT MOST 1 primary account per CLI engine to avoid same-vendor multi-account BAN!
    // (When user explicitly disables safeAntiBan, all enabled accounts of that engine are included in rotation.)
    const safeAntiBan = this.vault.rotation.safeAntiBan !== false;
    for (const eng of engineOrder) {
      const usedAccIds = [];
      let picked = this.selectAccountForEngine(eng, usedAccIds);
      if (picked) {
        if (safeAntiBan) {
          plan.push({ engine: eng, account: picked });
        } else {
          while (picked) {
            usedAccIds.push(picked.id);
            plan.push({ engine: eng, account: picked });
            picked = this.selectAccountForEngine(eng, usedAccIds);
          }
        }
      } else {
        plan.push({ engine: eng, account: null });
      }
    }

    this.save();
    return plan;
  }

  reportCliResult({ engine, accountId = null, ok, output = '', durationMs = 0 }) {
    const acc = accountId ? this.vault.cliAccounts.find((a) => a.id === accountId) : null;
    const hitLimit = !ok && isRateLimitError(output);

    if (acc) {
      acc.stats = acc.stats || { runs: 0, success: 0, rateLimits: 0, errors: 0 };
      acc.stats.runs += 1;
      acc.stats.lastUsedAt = new Date().toISOString();
      if (ok) {
        acc.stats.success += 1;
        acc.stats.lastError = null;
      } else {
        acc.stats.errors += 1;
        acc.stats.lastError = String(output || 'CLI error').slice(0, 220);
        if (hitLimit) {
          acc.stats.rateLimits = (acc.stats.rateLimits || 0) + 1;
          const cdMin = Math.max(5, Number(this.vault.rotation.cooldownMinutes) || 30);
          acc.stats.cooldownUntil = new Date(Date.now() + cdMin * 60 * 1000).toISOString();
        }
      }
      this.save();
    }

    this.recordLog({
      kind: 'cli-rotate',
      engine,
      target: acc ? `${acc.label} (${engine})` : `${engine} (mặc định)`,
      status: ok ? 'ok' : (hitLimit ? 'rate-limit' : 'error'),
      durationMs,
      message: ok
        ? 'Hoàn thành bằng CLI'
        : (hitLimit ? 'Chạm giới hạn token/quota → đưa vào cooldown & xoay vòng' : String(output || '').slice(0, 140))
    });

    return { hitLimit };
  }
}
