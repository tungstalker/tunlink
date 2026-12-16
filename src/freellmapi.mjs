import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './config.mjs';
import { runLinuxAdminCommand } from './machine-credentials.mjs';
import { getEnhancedEnv } from './ai-models.mjs';
import { getClipboardText } from './control.mjs';

const execFileAsync = promisify(execFile);

export const FREELMAPI_REPO_URL = 'https://github.com/tashfeenahmed/freellmapi.git';
export const FREELMAPI_DEFAULT_PORT = 3001;

export const FREELMAPI_PLAYBOOKS = [
  {
    platform: 'google',
    icon: '✨',
    label: 'Google AI Studio',
    aiPoolType: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.5-flash-lite',
    fallbackModels: ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-flash'],
    url: 'https://aistudio.google.com/apikey',
    keyRegex: /(?<![0-9A-Za-z_.-])(AIza[0-9A-Za-z_-]{33,45}|AQ\.[0-9A-Za-z_-]{30,128})(?![0-9A-Za-z_.-])/g,
    createButtonHints: ['create api key', 'tạo khóa api', 'new api key', 'generate api key']
  },
  {
    platform: 'nvidia',
    icon: '🟢',
    label: 'NVIDIA NIM',
    aiPoolType: 'nvidia',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    url: 'https://build.nvidia.com/',
    keyRegex: /\b(nvapi-[0-9A-Za-z_-]{40,})\b/g,
    createButtonHints: ['get api key', 'generate key', 'create api key']
  },
  {
    platform: 'openrouter',
    icon: '🧭',
    label: 'OpenRouter',
    aiPoolType: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash:free',
    url: 'https://openrouter.ai/settings/keys',
    keyRegex: /\b(sk-or-v1-[0-9a-fA-F]{40,})\b/g,
    createButtonHints: ['create api key', 'create key']
  },
  {
    platform: 'cloudflare',
    icon: '☁️',
    label: 'Cloudflare Workers AI',
    aiPoolType: 'cloudflare',
    baseUrl: 'https://api.cloudflare.com/client/v4/ai/v1',
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    url: 'https://dash.cloudflare.com/profile/api-tokens',
    keyRegex: null,
    createButtonHints: ['create token', 'create api token']
  },
  {
    platform: 'cohere',
    icon: '🧠',
    label: 'Cohere',
    aiPoolType: 'cohere',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    defaultModel: 'command-a-03-2025',
    url: 'https://dashboard.cohere.com/api-keys',
    keyRegex: null,
    createButtonHints: ['new trial key', 'create key', 'generate api key']
  },
  {
    platform: 'zhipu',
    icon: '⚡',
    label: 'Z.ai (Zhipu)',
    aiPoolType: 'zhipu',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    defaultModel: 'glm-4.5-flash',
    url: 'https://z.ai/manage-apikey/apikey-list',
    keyRegex: null,
    createButtonHints: ['create api key', '添加新的 api key', 'new key', 'create a new api key']
  },
  {
    platform: 'alibaba',
    icon: '🌏',
    label: 'Alibaba Model Studio',
    aiPoolType: 'qwen',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    url: 'https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key',
    keyRegex: /\b(sk-[0-9A-Za-z]{28,})\b/g,
    createButtonHints: ['create api-key', 'create api key', 'tạo khóa api']
  },
  {
    platform: 'onomeo',
    icon: '🔮',
    label: 'onomeo',
    aiPoolType: 'onomeo',
    baseUrl: 'https://onomeo.com/v1',
    defaultModel: 'auto',
    url: 'https://onomeo.com/',
    keyRegex: null,
    createButtonHints: ['create api key', 'api key', 'generate key']
  },
  {
    platform: 'iteracompute',
    icon: '🚀',
    label: 'IteraCompute',
    aiPoolType: 'iteracompute',
    baseUrl: 'https://api.iteracompute.com/v1',
    defaultModel: 'auto',
    url: 'https://iteracompute.com/',
    keyRegex: null,
    createButtonHints: ['create api key', 'generate key', 'api key']
  },
  {
    platform: 'fireworks',
    icon: '🔥',
    label: 'Fireworks AI',
    aiPoolType: 'fireworks',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    url: 'https://fireworks.ai/account/api-keys',
    keyRegex: /\b(fw_[0-9A-Za-z_-]{20,})\b/g,
    createButtonHints: ['create api key', 'new api key', 'generate key']
  },
  {
    platform: 'keyless',
    icon: '🆓',
    label: 'Keyless Auto',
    aiPoolType: 'freellmapi',
    baseUrl: 'http://127.0.0.1:3001/v1',
    defaultModel: 'auto',
    url: '',
    isKeyless: true,
    keylessProviders: ['kilo', 'ovh', 'aihorde'],
    description: 'Bật Kilo Code, OVH, AI Horde (không cần key)',
    keyRegex: null,
    createButtonHints: []
  }
];

const KEY_EXTRACT_PATTERNS = [
  { platform: 'google', regex: /(?<![0-9A-Za-z_.-])(AIza[0-9A-Za-z_-]{33,45}|AQ\.[0-9A-Za-z_-]{30,128})(?![0-9A-Za-z_.-])/g },
  { platform: 'groq', regex: /\b(gsk_[0-9A-Za-z]{40,})\b/g },
  { platform: 'cerebras', regex: /\b(csk-[0-9A-Za-z_-]{30,})\b/g },
  { platform: 'openrouter', regex: /\b(sk-or-v1-[0-9a-fA-F]{40,})\b/g },
  { platform: 'huggingface', regex: /\b(hf_[0-9A-Za-z]{25,})\b/g },
  { platform: 'nvidia', regex: /\b(nvapi-[0-9A-Za-z_-]{40,})\b/g },
  { platform: 'fireworks', regex: /\b(fw_[0-9A-Za-z_-]{20,})\b/g },
  { platform: 'tavily', regex: /\b(tvly-[0-9A-Za-z_-]{20,})\b/g }
];

const AI_POOL_TO_FREELMAPI_MAP = {
  gemini: 'google',
  google: 'google',
  nvidia: 'nvidia',
  openrouter: 'openrouter',
  cloudflare: 'cloudflare',
  cohere: 'cohere',
  zhipu: 'zhipu',
  qwen: 'alibaba',
  alibaba: 'alibaba',
  onomeo: 'onomeo',
  iteracompute: 'iteracompute',
  fireworks: 'fireworks',
  groq: 'groq',
  cerebras: 'cerebras',
  mistral: 'mistral',
  huggingface: 'huggingface',
  sambanova: 'sambanova',
  opencode: 'opencode',
  siliconflow: 'siliconflow',
  sealion: 'sealion',
  routeway: 'routeway',
  requesty: 'requesty',
  bazaarlink: 'bazaarlink',
  tavily: 'tavily'
};

/**
 * Map a TunLink Kho API provider identifier to the corresponding FreeLLMAPI platform slug.
 */
export function mapAiPoolProviderToFreeLlmApi(providerType = '') {
  const key = String(providerType || '').trim().toLowerCase();
  return AI_POOL_TO_FREELMAPI_MAP[key] || '';
}

/**
 * Extract and deduplicate known provider API keys from arbitrary page/DOM/clipboard text.
 */
export function extractProviderKeysFromText(text = '', hintPlatform = '') {
  const src = String(text || '');
  if (!src) return [];
  const seen = new Set();
  const out = [];

  for (const { platform, regex } of KEY_EXTRACT_PATTERNS) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(src)) !== null) {
      const key = match[1];
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ platform, key });
    }
  }

  if (String(hintPlatform || '').toLowerCase() === 'mistral') {
    const modalMatch = src.match(/(?:api\s*key|secret\s*key|your\s*key|copy)[^A-Za-z0-9]{0,24}([A-Za-z0-9]{32})\b/i);
    if (modalMatch && !seen.has(modalMatch[1])) {
      seen.add(modalMatch[1]);
      out.push({ platform: 'mistral', key: modalMatch[1] });
    }
  }
  return out;
}

function getPlaybook(platform) {
  const p = String(platform || '').toLowerCase().trim();
  return FREELMAPI_PLAYBOOKS.find((x) => x.platform === p) || null;
}

function createVaultCrypto(dataDir) {
  const dir = path.resolve(String(dataDir || DATA_DIR));
  const vaultPath = path.join(dir, 'freellmapi.vault.json');
  const keyPath = path.join(dir, 'freellmapi.key');

  const ensureDir = () => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  };

  const getKey = () => {
    ensureDir();
    if (fs.existsSync(keyPath)) {
      try {
        const hex = fs.readFileSync(keyPath, 'utf8').trim();
        if (/^[a-fA-F0-9]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
      } catch {}
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(keyPath, 0o600); } catch {}
    return key;
  };

  const encrypt = (plain) => {
    const s = String(plain || '');
    if (!s) return '';
    const key = getKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
    return `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
  };

  const decrypt = (stored) => {
    const s = String(stored || '');
    if (!s) return '';
    if (!s.startsWith('enc:v1:')) return s;
    try {
      const [, , ivHex, tagHex, dataHex] = s.split(':');
      const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  };

  return { vaultPath, ensureDir, encrypt, decrypt };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: { error: err?.message || 'network' } };
  } finally {
    clearTimeout(timer);
  }
}

function extractHttpErrorMessage(data, status, fallback = 'Lỗi kết nối') {
  const item = Array.isArray(data) ? data[0] : data;
  const raw = item?.error?.message
    || (typeof item?.error === 'string' ? item.error : '')
    || item?.message
    || (status ? `HTTP ${status}` : fallback);
  return String(raw || fallback).trim();
}

export function extractSetupCodeFromLogs(text = '') {
  const clean = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
  let lastCode = '';
  const re = /First-run setup code:\s*([A-Za-z0-9_-]+)/gi;
  let m;
  while ((m = re.exec(clean)) !== null) {
    if (m[1]) lastCode = String(m[1]).trim();
  }
  return lastCode;
}

async function runCmd(cmd, args, { cwd, timeoutMs = 180000 } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: getEnhancedEnv(),
      windowsHide: true
    });
    return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || ''), code: 0 };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || err?.message || ''),
      code: err?.code ?? 1
    };
  }
}

export class FreeLlmApiManager {
  constructor({
    dataDir = DATA_DIR,
    installDir = path.join(os.homedir(), 'freellmapi'),
    getPrimaryLanIp = () => '127.0.0.1',
    aiPool = null,
    browserAgent = null,
    authAssist = null,
    readAccountOtpInternal = null,
    getConfig = () => ({ nodeId: 'local' }),
    callLocalAiFn = null,
    onProvidersUpdated = null
  } = {}) {
    this.dataDir = path.resolve(String(dataDir || DATA_DIR));
    this.defaultInstallDir = path.resolve(String(installDir || path.join(os.homedir(), 'freellmapi')));
    this.getPrimaryLanIp = getPrimaryLanIp;
    this.aiPool = aiPool;
    this.browserAgent = browserAgent;
    this.authAssist = authAssist;
    this.readAccountOtpInternal = readAccountOtpInternal;
    this.getConfig = getConfig;
    this.callLocalAiFn = callLocalAiFn;
    this.onProvidersUpdated = onProvidersUpdated;
    this._crypto = createVaultCrypto(this.dataDir);
    this.vault = this._loadVault();
    this.installJob = null;
    this.provisionJob = null;
    this._waitResolver = null;
  }

  _loadVault() {
    const defaults = {
      installDir: this.defaultInstallDir,
      port: FREELMAPI_DEFAULT_PORT,
      mode: '',
      adminEmail: '',
      adminPasswordEnc: '',
      sessionTokenEnc: '',
      unifiedKeyEnc: '',
      lastSyncedAt: null,
      providerOrder: [],
      providerHealth: {},
      keylessEnabled: false
    };
    try {
      if (fs.existsSync(this._crypto.vaultPath)) {
        const parsed = JSON.parse(fs.readFileSync(this._crypto.vaultPath, 'utf8'));
        return { ...defaults, ...parsed };
      }
    } catch {}
    return defaults;
  }

  _saveVault() {
    this._crypto.ensureDir();
    fs.writeFileSync(this._crypto.vaultPath, JSON.stringify(this.vault, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(this._crypto.vaultPath, 0o600); } catch {}
  }

  _baseUrl() {
    const port = Number(this.vault.port) || FREELMAPI_DEFAULT_PORT;
    return `http://127.0.0.1:${port}`;
  }

  _lanUrl() {
    const port = Number(this.vault.port) || FREELMAPI_DEFAULT_PORT;
    const ip = String(this.getPrimaryLanIp?.() || '127.0.0.1').trim() || '127.0.0.1';
    return `http://${ip}:${port}`;
  }

  _isInstalled() {
    const dir = this.vault.installDir || this.defaultInstallDir;
    return fs.existsSync(path.join(dir, 'package.json')) || fs.existsSync(path.join(dir, 'docker-compose.yml'));
  }

  async _hasDocker() {
    const r = await runCmd('docker', ['info'], { timeoutMs: 3500 });
    return r.ok;
  }

  async _probeServer() {
    const base = this._baseUrl();
    const ping = await fetchJsonWithTimeout(`${base}/api/ping`, {}, 2500);
    if (!ping.ok) return { running: false, setupComplete: null };
    const authSt = await fetchJsonWithTimeout(`${base}/api/auth/status`, {}, 2500);
    const setupComplete = authSt.ok ? Boolean(authSt.data?.setupComplete ?? authSt.data?.initialized ?? (authSt.data?.needsSetup === false)) : null;
    return { running: true, setupComplete, authStatus: authSt.data };
  }

  getOrderedPlaybooks() {
    const rawOrder = (typeof this.aiPool?.getFreeLlmApiOrder === 'function' ? this.aiPool.getFreeLlmApiOrder() : null)
      || (Array.isArray(this.vault.providerOrder) ? this.vault.providerOrder : []);
    const map = new Map(FREELMAPI_PLAYBOOKS.map((pb) => [pb.platform, pb]));
    const ordered = [];
    for (const rawId of rawOrder) {
      const id = String(rawId || '').trim().toLowerCase();
      if (id && map.has(id)) {
        ordered.push(map.get(id));
        map.delete(id);
      }
    }
    for (const pb of map.values()) ordered.push(pb);
    return ordered;
  }

  setProviderOrder(order = []) {
    const allowed = new Set(FREELMAPI_PLAYBOOKS.map((pb) => pb.platform));
    const cleaned = [];
    for (const raw of Array.isArray(order) ? order : []) {
      const id = String(raw || '').trim().toLowerCase();
      if (id && allowed.has(id) && !cleaned.includes(id)) cleaned.push(id);
    }
    for (const pb of FREELMAPI_PLAYBOOKS) {
      if (!cleaned.includes(pb.platform)) cleaned.push(pb.platform);
    }
    this.vault.providerOrder = cleaned;
    this._saveVault();
    if (typeof this.aiPool?.setFreeLlmApiOrder === 'function') {
      this.aiPool.setFreeLlmApiOrder(cleaned, { notify: false });
    }
    try { this.onProvidersUpdated?.(); } catch {}
    return { ok: true, order: cleaned };
  }

  _findLocalProviderConfig(platform) {
    const slug = String(platform || '').trim().toLowerCase();
    const pb = getPlaybook(slug);
    if (!pb || typeof this.aiPool?.getDecryptedApiProvidersForSync !== 'function') return null;
    const all = this.aiPool.getDecryptedApiProvidersForSync();
    return all.find((p) => {
      const pType = String(p.provider || '').toLowerCase();
      const mapped = mapAiPoolProviderToFreeLlmApi(pType);
      const baseLow = String(p.baseUrl || '').toLowerCase();
      const pbHost = pb.baseUrl ? new URL(pb.baseUrl).hostname : '';
      return mapped === slug || pType === slug || (pbHost && baseLow.includes(pbHost));
    }) || null;
  }

  _buildPingEndpoint(baseUrl) {
    const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
  }

  async pingTestProvider(platform, { apiKey = '', baseUrl = '', model = '', remotePlatforms = null, providerId = '' } = {}) {
    const slug = String(platform || '').trim().toLowerCase();
    const pb = getPlaybook(slug);
    if (!pb) return { platform: slug, configured: false, healthy: false, error: 'Hãng không hợp lệ', checkedAt: new Date().toISOString() };

    const t0 = Date.now();
    const checkedAt = new Date().toISOString();
    this.vault.providerHealth = this.vault.providerHealth && typeof this.vault.providerHealth === 'object'
      ? { ...this.vault.providerHealth }
      : {};

    if (pb.isKeyless) {
      const probe = await this._probeServer();
      const unifiedKey = this._crypto.decrypt(this.vault.unifiedKeyEnc);
      const isEnabled = Boolean(this.vault.keylessEnabled || (remotePlatforms && pb.keylessProviders?.some((k) => remotePlatforms.has(k))));
      if (!probe.running || !unifiedKey || !isEnabled) {
        const entry = {
          configured: isEnabled,
          healthy: false,
          error: !probe.running
            ? 'FreeLLMAPI chưa chạy trên máy đích'
            : (!isEnabled ? 'Chưa bật Keyless Auto' : 'Chưa kết nối Unified Key'),
          latencyMs: Date.now() - t0,
          checkedAt
        };
        this.vault.providerHealth[slug] = entry;
        this._saveVault();
        return { platform: slug, ...entry };
      }
      const res = await fetchJsonWithTimeout(`${this._baseUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${unifiedKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: pb.defaultModel || 'auto',
          max_tokens: 4,
          temperature: 0,
          stream: false,
          messages: [{ role: 'user', content: 'hi' }]
        })
      }, 9000);
      const entry = res.ok
        ? { configured: true, healthy: true, error: '', latencyMs: Date.now() - t0, checkedAt }
        : {
            configured: true,
            healthy: false,
            error: extractHttpErrorMessage(res.data, res.status, 'Lỗi kết nối /v1/chat/completions'),
            latencyMs: Date.now() - t0,
            checkedAt
          };
      this.vault.providerHealth[slug] = entry;
      this._saveVault();
      return { platform: slug, ...entry };
    }

    const localProv = this._findLocalProviderConfig(slug);
    const resolvedProviderId = String(providerId || localProv?.id || '').trim();
    const activeKey = String(apiKey || localProv?.apiKey || '').trim();
    const hasRemote = Boolean(remotePlatforms && remotePlatforms.has(slug));
    const unifiedKey = this._crypto.decrypt(this.vault.unifiedKeyEnc);

    if (!activeKey && !hasRemote) {
      const entry = { configured: false, healthy: false, error: 'Chưa nạp API key', latencyMs: 0, checkedAt };
      this.vault.providerHealth[slug] = entry;
      this._saveVault();
      return { platform: slug, ...entry };
    }

    let endpoint = this._buildPingEndpoint(baseUrl || localProv?.baseUrl || pb.baseUrl);
    let bearerKey = activeKey;
    let targetModel = String(model || localProv?.model || pb.defaultModel || 'auto').trim();

    if (!bearerKey && hasRemote && unifiedKey) {
      endpoint = `${this._baseUrl()}/v1/chat/completions`;
      bearerKey = unifiedKey;
    }

    if (!endpoint || !bearerKey) {
      const entry = { configured: true, healthy: false, error: 'Chưa có key/endpoint cục bộ để test ping', latencyMs: 0, checkedAt };
      this.vault.providerHealth[slug] = entry;
      this._saveVault();
      return { platform: slug, ...entry };
    }

    const sendPing = (m) => fetchJsonWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearerKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: m,
        max_tokens: 4,
        temperature: 0,
        stream: false,
        messages: [{ role: 'user', content: 'hi' }]
      })
    }, 9000);

    let res = await sendPing(targetModel);
    if (!res.ok && res.status === 404 && Array.isArray(pb.fallbackModels) && pb.fallbackModels.length > 0 && endpoint !== `${this._baseUrl()}/v1/chat/completions`) {
      for (const fbModel of pb.fallbackModels) {
        if (!fbModel || fbModel === targetModel) continue;
        const res2 = await sendPing(fbModel);
        if (res2.ok) {
          res = res2;
          targetModel = fbModel;
          if (resolvedProviderId && typeof this.aiPool?.upsertApiProvider === 'function' && pb.aiPoolType) {
            try {
              this.aiPool.upsertApiProvider({ id: resolvedProviderId, provider: pb.aiPoolType, model: fbModel });
            } catch {}
          }
          break;
        }
      }
    }

    const errMsg = res.ok
      ? ''
      : extractHttpErrorMessage(res.data, res.status, 'Không gọi được /v1/chat/completions');

    const entry = {
      configured: true,
      healthy: Boolean(res.ok),
      error: errMsg.slice(0, 220),
      latencyMs: Date.now() - t0,
      checkedAt
    };
    this.vault.providerHealth[slug] = entry;
    this._saveVault();
    return { platform: slug, model: targetModel, providerId: resolvedProviderId, ...entry };
  }

  async _getRemoteConfiguredPlatforms(token) {
    const set = new Set();
    if (!token) return set;
    const keysRes = await fetchJsonWithTimeout(`${this._baseUrl()}/api/keys`, {
      headers: { Authorization: `Bearer ${token}` }
    }, 2500);
    const list = Array.isArray(keysRes.data)
      ? keysRes.data
      : (Array.isArray(keysRes.data?.keys) ? keysRes.data.keys : []);
    for (const item of list) {
      const plat = String(item?.platform || item?.provider || '').trim().toLowerCase();
      if (plat && item?.enabled !== false) set.add(plat);
    }
    return set;
  }

  async probeAllConfiguredProviders() {
    const probe = await this._probeServer();
    let token = this._crypto.decrypt(this.vault.sessionTokenEnc);
    if (probe.running && !token && this.vault.adminEmail && this.vault.adminPasswordEnc) {
      try {
        token = await this._loginExisting(this.vault.adminEmail, this._crypto.decrypt(this.vault.adminPasswordEnc));
      } catch {}
    }
    const remotePlatforms = probe.running && token
      ? await this._getRemoteConfiguredPlatforms(token)
      : new Set();

    const ordered = this.getOrderedPlaybooks();
    await Promise.all(ordered.map(async (pb) => {
      if (pb.isKeyless) {
        const isEnabled = Boolean(this.vault.keylessEnabled || pb.keylessProviders?.some((k) => remotePlatforms.has(k)));
        if (isEnabled && probe.running) {
          await this.pingTestProvider(pb.platform, { remotePlatforms });
        } else {
          this.vault.providerHealth = {
            ...(this.vault.providerHealth || {}),
            [pb.platform]: {
              configured: isEnabled,
              healthy: false,
              error: isEnabled ? 'FreeLLMAPI chưa chạy trên máy đích' : 'Chưa bật Keyless Auto',
              latencyMs: 0,
              checkedAt: new Date().toISOString()
            }
          };
        }
        return;
      }
      const localProv = this._findLocalProviderConfig(pb.platform);
      const hasRemote = remotePlatforms.has(pb.platform);
      if (localProv || hasRemote) {
        await this.pingTestProvider(pb.platform, {
          apiKey: localProv?.apiKey || '',
          baseUrl: localProv?.baseUrl || pb.baseUrl,
          model: localProv?.model || pb.defaultModel,
          remotePlatforms
        });
      } else {
        this.vault.providerHealth = {
          ...(this.vault.providerHealth || {}),
          [pb.platform]: {
            configured: false,
            healthy: false,
            error: 'Chưa nạp API key',
            latencyMs: 0,
            checkedAt: new Date().toISOString()
          }
        };
      }
    }));
    this._saveVault();
    return this.vault.providerHealth;
  }

  async enableKeylessProviders() {
    const st = await this.getStatus();
    if (!st.running) {
      if (st.installed) {
        await this.controlService({ action: 'start' });
      } else {
        throw new Error('Cần cài & chạy FreeLLMAPI trên máy đích trước khi bật Keyless Auto.');
      }
    }
    const authOut = await this.ensureAdminAndUnifiedKey();
    const res = await fetchJsonWithTimeout(`${this._baseUrl()}/api/keys/keyless-available/enable`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authOut.token}` }
    }, 6000);
    if (!res.ok) {
      throw new Error(String(res.data?.error?.message || res.data?.error || 'Không bật được Keyless Auto trên FreeLLMAPI.'));
    }
    this.vault.keylessEnabled = true;
    this._saveVault();
    const health = await this.pingTestProvider('keyless', { remotePlatforms: new Set(['kilo', 'ovh', 'aihorde']) });
    return { ok: true, platform: 'keyless', keylessEnabled: true, health, status: await this.getStatus() };
  }

  async getStatus({ probe: shouldProbe = false } = {}) {
    if (shouldProbe) {
      await this.probeAllConfiguredProviders().catch(() => {});
    }
    const installed = this._isInstalled();
    const [hasDocker, probe] = await Promise.all([this._hasDocker(), this._probeServer()]);
    let keyCount = null;
    let remotePlatforms = new Set();
    let token = this._crypto.decrypt(this.vault.sessionTokenEnc);
    if (probe.running && !token && this.vault.adminEmail && this.vault.adminPasswordEnc) {
      try {
        token = await this._loginExisting(this.vault.adminEmail, this._crypto.decrypt(this.vault.adminPasswordEnc));
      } catch {}
    }
    if (probe.running && token) {
      const keysRes = await fetchJsonWithTimeout(`${this._baseUrl()}/api/keys`, {
        headers: { Authorization: `Bearer ${token}` }
      }, 2500);
      if (keysRes.ok) {
        const list = Array.isArray(keysRes.data) ? keysRes.data : (Array.isArray(keysRes.data?.keys) ? keysRes.data.keys : null);
        if (list) {
          keyCount = list.length;
          for (const item of list) {
            const plat = String(item?.platform || item?.provider || '').trim().toLowerCase();
            if (plat && item?.enabled !== false) remotePlatforms.add(plat);
          }
        }
      }
    }
    const port = Number(this.vault.port) || FREELMAPI_DEFAULT_PORT;
    const savedHealth = this.vault.providerHealth && typeof this.vault.providerHealth === 'object' ? this.vault.providerHealth : {};
    const orderedPlaybooks = this.getOrderedPlaybooks();
    const healthMap = {};
    const playbooksOut = orderedPlaybooks.map((pb, idx) => {
      const isKeyless = Boolean(pb.isKeyless);
      const localProv = isKeyless ? null : this._findLocalProviderConfig(pb.platform);
      const hasRemote = isKeyless
        ? Boolean(this.vault.keylessEnabled || pb.keylessProviders?.some((k) => remotePlatforms.has(k)))
        : remotePlatforms.has(pb.platform);
      const configured = Boolean(localProv || hasRemote);
      const prev = savedHealth[pb.platform] || {};
      const healthy = configured ? Boolean(prev.healthy) : false;
      const error = configured
        ? (healthy ? '' : String(prev.error || 'Chưa test ping thành công'))
        : 'Chưa nạp API key';
      const statusEntry = {
        configured,
        healthy,
        error,
        latencyMs: Number(prev.latencyMs) || 0,
        checkedAt: prev.checkedAt || null
      };
      healthMap[pb.platform] = statusEntry;
      return {
        platform: pb.platform,
        icon: pb.icon || '🔌',
        label: pb.label,
        url: pb.url,
        aiPoolType: pb.aiPoolType,
        isKeyless,
        description: pb.description || '',
        rank: idx + 1,
        ...statusEntry
      };
    });
    return {
      ok: true,
      installed,
      running: probe.running,
      mode: this.vault.mode || (hasDocker ? 'docker' : 'node'),
      port,
      url: this._baseUrl(),
      lanUrl: this._lanUrl(),
      installDir: this.vault.installDir || this.defaultInstallDir,
      setupComplete: probe.setupComplete,
      keyCount,
      unifiedKeyLinked: Boolean(this._crypto.decrypt(this.vault.unifiedKeyEnc)),
      keylessEnabled: Boolean(this.vault.keylessEnabled),
      adminEmail: this.vault.adminEmail || '',
      hasDocker,
      lastSyncedAt: this.vault.lastSyncedAt || null,
      providerOrder: orderedPlaybooks.map((p) => p.platform),
      health: healthMap,
      installJob: this.installJob ? { ...this.installJob, logs: [...(this.installJob.logs || [])] } : null,
      provisionJob: this.provisionJob ? {
        ...this.provisionJob,
        providers: (this.provisionJob.providers || []).map((p) => ({ ...p })),
        logs: [...(this.provisionJob.logs || [])]
      } : null,
      playbooks: playbooksOut
    };
  }

  _logInstall(line) {
    if (!this.installJob) return;
    this.installJob.logs.push(`[${new Date().toLocaleTimeString('vi-VN')}] ${line}`);
    if (this.installJob.logs.length > 60) this.installJob.logs = this.installJob.logs.slice(-60);
    this.installJob.updatedAt = new Date().toISOString();
  }

  _ensureEnvFile(dir, port, hostBind) {
    const envPath = path.join(dir, '.env');
    if (fs.existsSync(envPath)) {
      const existing = fs.readFileSync(envPath, 'utf8');
      if (/ENCRYPTION_KEY=[0-9a-fA-F]{32,}/.test(existing)) {
        return;
      }
    }
    const encKey = crypto.randomBytes(32).toString('hex');
    const content = `ENCRYPTION_KEY=${encKey}\nPORT=${port}\nHOST_BIND=${hostBind}\n`;
    fs.writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
  }

  async _waitUntilReady(timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const probe = await this._probeServer();
      if (probe.running) return true;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }

  async _spawnNodeServer(dir, port) {
    const distEntry = path.join(dir, 'server', 'dist', 'index.js');
    if (!fs.existsSync(distEntry)) {
      throw new Error('Không tìm thấy server/dist/index.js sau khi build FreeLLMAPI.');
    }
    const logPath = path.join(this.dataDir, 'freellmapi.log');
    this._crypto.ensureDir();
    const outFd = fs.openSync(logPath, 'a');
    const child = spawn(process.execPath, [distEntry], {
      cwd: dir,
      detached: true,
      stdio: ['ignore', outFd, outFd],
      env: { ...getEnhancedEnv(), PORT: String(port), HOST: '0.0.0.0' },
      windowsHide: true
    });
    child.unref();
    try { fs.closeSync(outFd); } catch {}
    if (child.pid) {
      fs.writeFileSync(path.join(this.dataDir, 'freellmapi.pid'), String(child.pid), 'utf8');
    }
  }

  async _runDockerCompose(args, { cwd, sudoPassword = '', timeoutMs = 180000 } = {}) {
    let r = await runCmd('docker', ['compose', ...args], { cwd, timeoutMs });
    if (!r.ok && /unknown shorthand flag|is not a docker command|compose.*not found|ENOENT/i.test(`${r.stderr} ${r.code}`)) {
      r = await runCmd('docker-compose', args, { cwd, timeoutMs });
    }
    if (!r.ok && process.platform === 'linux' && /permission denied|got permission denied/i.test(r.stderr)) {
      const cmdStr = args.map((a) => (/[^a-zA-Z0-9._:/-]/.test(a) ? JSON.stringify(a) : a)).join(' ');
      const adm = await runLinuxAdminCommand(`cd "${cwd}" && (docker compose ${cmdStr} || docker-compose ${cmdStr})`, sudoPassword, timeoutMs);
      r = { ok: adm.ok, stderr: adm.error || adm.stderr || '', stdout: adm.stdout || '', code: adm.ok ? 0 : 1 };
    }
    return r;
  }

  async startInstall({ mode = 'auto', port = FREELMAPI_DEFAULT_PORT, hostBind = '0.0.0.0', sudoPassword = '' } = {}) {
    if (this.installJob && this.installJob.status === 'running') {
      return { ok: true, alreadyRunning: true, installJob: this.installJob };
    }
    const cleanPort = Math.max(1024, Math.min(65535, Number(port) || FREELMAPI_DEFAULT_PORT));
    const dir = this.vault.installDir || this.defaultInstallDir;
    this.vault.port = cleanPort;
    this.vault.installDir = dir;

    this.installJob = {
      id: `flm-inst-${Date.now()}`,
      status: 'running',
      step: 'Đang kiểm tra môi trường...',
      error: '',
      logs: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const runInstallAsync = async () => {
      try {
        const hasDocker = mode === 'node' ? false : await this._hasDocker();
        const chosenMode = mode === 'docker' ? 'docker' : (mode === 'node' ? 'node' : (hasDocker ? 'docker' : 'node'));
        this.vault.mode = chosenMode;
        this._saveVault();
        this._logInstall(`Chế độ cài đặt: ${chosenMode === 'docker' ? 'Docker Compose' : 'Node.js bản địa'}`);

        this.installJob.step = 'Đang tải mã nguồn FreeLLMAPI từ GitHub...';
        if (fs.existsSync(path.join(dir, '.git'))) {
          this._logInstall(`Cập nhật repo tại ${dir}...`);
          const pullRes = await runCmd('git', ['pull', '--ff-only'], { cwd: dir, timeoutMs: 120000 });
          if (!pullRes.ok) {
            this._logInstall(`git pull bỏ qua (${(pullRes.stderr || pullRes.stdout || '').trim().slice(0, 120)}), giữ nguyên mã nguồn hiện có.`);
          }
        } else {
          if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0 && !this._isInstalled()) {
            throw new Error(`Thư mục ${dir} đã tồn tại nhưng không phải repo FreeLLMAPI.`);
          }
          if (!fs.existsSync(dir)) {
            fs.mkdirSync(path.dirname(dir), { recursive: true });
            this._logInstall(`Clone ${FREELMAPI_REPO_URL} -> ${dir}...`);
            const cloneRes = await runCmd('git', ['clone', '--depth', '1', FREELMAPI_REPO_URL, dir], { timeoutMs: 180000 });
            if (!cloneRes.ok) throw new Error(`git clone thất bại: ${cloneRes.stderr || cloneRes.stdout}`);
          }
        }

        this.installJob.step = 'Đang tạo .env & khóa mã hóa AES-256...';
        this._ensureEnvFile(dir, cleanPort, hostBind);
        this._logInstall('Đã kiểm tra/tạo .env với ENCRYPTION_KEY an toàn.');

        const installNodeMode = async () => {
          const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
          this.installJob.step = 'Đang cài npm dependencies (có thể mất 1-3 phút)...';
          this._logInstall('Chạy npm install...');
          const instRes = await runCmd(npmBin, ['install'], { cwd: dir, timeoutMs: 300000 });
          if (!instRes.ok) throw new Error(`npm install thất bại: ${instRes.stderr.slice(-400)}`);

          this.installJob.step = 'Đang build server & dashboard...';
          this._logInstall('Chạy npm run build...');
          const buildRes = await runCmd(npmBin, ['run', 'build'], { cwd: dir, timeoutMs: 300000 });
          if (!buildRes.ok) throw new Error(`npm run build thất bại: ${buildRes.stderr.slice(-400)}`);

          this.installJob.step = 'Đang khởi động server FreeLLMAPI...';
          await this._spawnNodeServer(dir, cleanPort);
        };

        if (chosenMode === 'docker') {
          this.installJob.step = 'Đang kéo image & khởi chạy Docker container...';
          let upRes = await this._runDockerCompose(['up', '-d'], { cwd: dir, sudoPassword, timeoutMs: 300000 });
          if (!upRes.ok) {
            this._logInstall('Kéo image sẵn thất bại — thử build Docker image tại máy...');
            upRes = await this._runDockerCompose(['up', '-d', '--build'], { cwd: dir, sudoPassword, timeoutMs: 300000 });
          }
          if (!upRes.ok) {
            if (mode === 'auto') {
              this._logInstall(`Docker Compose lỗi (${(upRes.stderr || upRes.stdout || '').trim().slice(0, 120)}) — tự chuyển sang Node.js bản địa...`);
              this.vault.mode = 'node';
              this._saveVault();
              await installNodeMode();
            } else {
              throw new Error(`docker compose up thất bại: ${upRes.stderr || upRes.stdout}`);
            }
          }
        } else {
          await installNodeMode();
        }

        this.installJob.step = 'Đang chờ FreeLLMAPI phản hồi cổng :' + cleanPort + '...';
        const ready = await this._waitUntilReady(90000);
        if (!ready) {
          throw new Error(`FreeLLMAPI chưa phản hồi tại ${this._baseUrl()} sau 90 giây.`);
        }

        this._logInstall('FreeLLMAPI đã chạy thành công!');
        this.installJob.status = 'done';
        this.installJob.step = 'Hoàn tất cài đặt & đang chạy!';
        this.installJob.updatedAt = new Date().toISOString();
      } catch (err) {
        this._logInstall(`Lỗi: ${err?.message || err}`);
        this.installJob.status = 'error';
        this.installJob.error = err?.message || 'Lỗi cài đặt FreeLLMAPI';
        this.installJob.step = 'Cài đặt thất bại';
        this.installJob.updatedAt = new Date().toISOString();
      }
    };

    runInstallAsync();
    return { ok: true, started: true, installJob: this.installJob };
  }

  async _loginExisting(email, password) {
    const res = await fetchJsonWithTimeout(`${this._baseUrl()}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    }, 5000);
    if (!res.ok || !res.data?.token) {
      throw new Error(res.data?.error?.message || res.data?.error || 'Đăng nhập FreeLLMAPI thất bại.');
    }
    this.vault.sessionTokenEnc = this._crypto.encrypt(res.data.token);
    this._saveVault();
    return res.data.token;
  }

  async _readSetupCodeFromLogs({ sudoPassword = '' } = {}) {
    const dir = this.vault.installDir || this.defaultInstallDir;
    if (fs.existsSync(dir)) {
      const r = await this._runDockerCompose(['logs', '--no-color', '--tail', '200', 'freellmapi'], { cwd: dir, sudoPassword, timeoutMs: 12000 });
      const code1 = extractSetupCodeFromLogs(`${r.stdout || ''}\n${r.stderr || ''}`);
      if (code1) return code1;
      if (!r.ok || (!r.stdout && !r.stderr)) {
        const r2 = await this._runDockerCompose(['logs', '--no-color', '--tail', '200'], { cwd: dir, sudoPassword, timeoutMs: 12000 });
        const code2 = extractSetupCodeFromLogs(`${r2.stdout || ''}\n${r2.stderr || ''}`);
        if (code2) return code2;
      }
    }
    const logPath = path.join(this.dataDir, 'freellmapi.log');
    if (fs.existsSync(logPath)) {
      try {
        const stat = fs.statSync(logPath);
        const start = Math.max(0, stat.size - 32768);
        const fd = fs.openSync(logPath, 'r');
        try {
          const buf = Buffer.alloc(stat.size - start);
          fs.readSync(fd, buf, 0, buf.length, start);
          const code3 = extractSetupCodeFromLogs(buf.toString('utf8'));
          if (code3) return code3;
        } finally {
          try { fs.closeSync(fd); } catch {}
        }
      } catch {}
    }
    return '';
  }

  async ensureAdminAndUnifiedKey({ email = '', password = '', setupCode = '', sudoPassword = '' } = {}) {
    const base = this._baseUrl();
    const probe = await this._probeServer();
    if (!probe.running) {
      throw new Error('FreeLLMAPI chưa chạy trên máy này.');
    }

    const rawEmail = String(email || this.vault.adminEmail || '').trim();
    const cleanEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : 'admin@tunlink.local';
    const savedPass = this._crypto.decrypt(this.vault.adminPasswordEnc);
    let cleanPass = String(password || savedPass || '').trim();
    if (cleanPass.length < 8) {
      cleanPass = crypto.randomBytes(12).toString('base64url');
    }

    let token = this._crypto.decrypt(this.vault.sessionTokenEnc);
    if (token) {
      const meCheck = await fetchJsonWithTimeout(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` }
      }, 3000);
      if (!meCheck.ok) token = '';
    }

    if (!token) {
      const needsSetup = probe.setupComplete === false || probe.authStatus?.needsSetup === true;
      if (needsSetup) {
        let activeSetupCode = String(setupCode || '').trim();
        const postSetup = (codeVal) => fetchJsonWithTimeout(`${base}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: cleanEmail,
            password: cleanPass,
            ...(codeVal ? { setupCode: codeVal } : {})
          })
        }, 6000);

        let setupRes = await postSetup(activeSetupCode);
        const setupErrMsg = String(setupRes.data?.error?.message || setupRes.data?.error || '');
        if (
          setupRes.status === 403 &&
          (!activeSetupCode || setupRes.data?.error?.type === 'setup_code_required' || /setup code/i.test(setupErrMsg))
        ) {
          const discoveredCode = await this._readSetupCodeFromLogs({ sudoPassword });
          if (discoveredCode && discoveredCode !== activeSetupCode) {
            activeSetupCode = discoveredCode;
            setupRes = await postSetup(activeSetupCode);
          }
        }

        if (setupRes.ok && setupRes.data?.token) {
          token = setupRes.data.token;
        } else if (setupRes.status === 409) {
          token = await this._loginExisting(cleanEmail, cleanPass);
        } else {
          throw new Error(setupRes.data?.error?.message || setupRes.data?.error || 'Setup tài khoản FreeLLMAPI thất bại.');
        }
      } else {
        token = await this._loginExisting(cleanEmail, cleanPass);
      }
    }

    this.vault.adminEmail = cleanEmail;
    this.vault.adminPasswordEnc = this._crypto.encrypt(cleanPass);
    this.vault.sessionTokenEnc = this._crypto.encrypt(token);

    // Enable built-in keyless providers (best effort)
    await fetchJsonWithTimeout(`${base}/api/keys/keyless-available/enable`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    }, 5000).catch(() => {});

    let unifiedKey = this._crypto.decrypt(this.vault.unifiedKeyEnc);
    if (!unifiedKey) {
      const profRes = await fetchJsonWithTimeout(`${base}/api/client-profiles`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ name: 'TunLink Swarm' })
      }, 5000);
      if (profRes.ok && profRes.data?.key) {
        unifiedKey = String(profRes.data.key).trim();
        this.vault.unifiedKeyEnc = this._crypto.encrypt(unifiedKey);
      }
    }

    this.vault.lastSyncedAt = new Date().toISOString();
    this._saveVault();

    if (unifiedKey && this.aiPool) {
      const nodeId = String(this.getConfig?.()?.nodeId || os.hostname() || 'local').trim();
      const lanUrl = `${this._lanUrl()}/v1`;
      this.aiPool.upsertApiProvider({
        id: `prov-freellmapi-${nodeId}`,
        provider: 'freellmapi',
        name: `FreeLLMAPI (${this.getConfig?.()?.nodeName || os.hostname()})`,
        protocol: 'openai',
        baseUrl: lanUrl,
        model: 'auto',
        apiKey: unifiedKey,
        addedByNodeId: nodeId,
        addedByNodeName: String(this.getConfig?.()?.nodeName || os.hostname()).trim(),
        portalUrl: this._lanUrl(),
        assignedNodeId: '',
        shareWithMesh: true,
        priority: 4,
        enabled: true,
        notes: 'Tự động kết nối FreeLLMAPI (/v1 auto router)'
      });
      try { this.onProvidersUpdated?.(); } catch {}
    }

    return { ok: true, token, unifiedKey, adminEmail: cleanEmail };
  }

  async pushKeyToFreeLlmApi(token, { platform, key, label = '' }) {
    const cleanPlatform = String(platform || '').trim().toLowerCase();
    const cleanKey = String(key || '').trim();
    if (!cleanPlatform || !cleanKey) return { ok: false, error: 'Thiếu platform hoặc key' };

    const res = await fetchJsonWithTimeout(`${this._baseUrl()}/api/keys`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        platform: cleanPlatform,
        key: cleanKey,
        label: label || `TunLink (${cleanPlatform})`
      })
    }, 6000);
    return {
      ok: res.ok || res.status === 409,
      status: res.status,
      error: res.ok ? '' : (res.data?.error?.message || res.data?.error || `HTTP ${res.status}`)
    };
  }

  async syncExistingAiPoolKeys(token) {
    if (!this.aiPool || typeof this.aiPool.getDecryptedApiProvidersForSync !== 'function') {
      return { syncedCount: 0, platforms: [] };
    }
    const providers = this.aiPool.getDecryptedApiProvidersForSync();
    let syncedCount = 0;
    const platforms = [];
    for (const p of providers) {
      if (p.provider === 'freellmapi' || p.provider === 'strata') continue;
      const targetPlat = mapAiPoolProviderToFreeLlmApi(p.provider);
      if (!targetPlat) continue;
      const r = await this.pushKeyToFreeLlmApi(token, {
        platform: targetPlat,
        key: p.apiKey,
        label: p.name || `TunLink-${p.provider}`
      });
      if (r.ok) {
        syncedCount += 1;
        if (!platforms.includes(targetPlat)) platforms.push(targetPlat);
      }
    }
    this.vault.lastSyncedAt = new Date().toISOString();
    this._saveVault();
    return { syncedCount, platforms };
  }

  async controlService({ action = 'status', sudoPassword = '', order = null } = {}) {
    const act = String(action || '').toLowerCase().trim();
    const dir = this.vault.installDir || this.defaultInstallDir;
    const port = Number(this.vault.port) || FREELMAPI_DEFAULT_PORT;

    if (act === 'reorder') {
      const saved = this.setProviderOrder(order);
      return { ok: true, ...saved, status: await this.getStatus() };
    }

    if (act === 'enable-keyless') {
      return await this.enableKeylessProviders();
    }

    if (act === 'probe-health') {
      const health = await this.probeAllConfiguredProviders();
      return { ok: true, health, status: await this.getStatus() };
    }

    if (act === 'sync-keys') {
      const authOut = await this.ensureAdminAndUnifiedKey();
      const syncOut = await this.syncExistingAiPoolKeys(authOut.token);
      await this.probeAllConfiguredProviders().catch(() => {});
      return { ok: true, ...syncOut, unifiedKeyLinked: Boolean(authOut.unifiedKey), status: await this.getStatus() };
    }

    if (!this._isInstalled()) {
      throw new Error('Chưa cài đặt FreeLLMAPI trên máy này.');
    }

    const useDocker = this.vault.mode === 'docker' || (fs.existsSync(path.join(dir, 'docker-compose.yml')) && await this._hasDocker());
    if (act === 'stop') {
      if (useDocker) {
        await this._runDockerCompose(['stop'], { cwd: dir, sudoPassword, timeoutMs: 45000 });
      } else {
        const pidFile = path.join(this.dataDir, 'freellmapi.pid');
        if (fs.existsSync(pidFile)) {
          const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
          if (pid > 0) {
            try { process.kill(pid, 'SIGTERM'); } catch {}
          }
          try { fs.unlinkSync(pidFile); } catch {}
        }
      }
      return { ok: true, status: await this.getStatus() };
    }

    if (act === 'start' || act === 'restart') {
      if (act === 'restart') {
        await this.controlService({ action: 'stop', sudoPassword });
      }
      if (useDocker) {
        const r = await this._runDockerCompose(['up', '-d'], { cwd: dir, sudoPassword, timeoutMs: 120000 });
        if (!r.ok) {
          throw new Error(r.stderr || r.stdout || 'docker compose up thất bại');
        }
      } else {
        await this._spawnNodeServer(dir, port);
      }
      await this._waitUntilReady(30000);
      return { ok: true, status: await this.getStatus() };
    }

    return { ok: true, status: await this.getStatus() };
  }

  _logProvision(line) {
    if (!this.provisionJob) return;
    this.provisionJob.logs.push(`[${new Date().toLocaleTimeString('vi-VN')}] ${line}`);
    if (this.provisionJob.logs.length > 80) this.provisionJob.logs = this.provisionJob.logs.slice(-80);
    this.provisionJob.updatedAt = new Date().toISOString();
  }

  _waitForUserDecision() {
    return new Promise((resolve) => {
      this._waitResolver = resolve;
    });
  }

  async handleProvisionAction({ action = 'resume', text = '', platform = '', accountEmail = '' } = {}) {
    const act = String(action || '').toLowerCase().trim();

    if (act === 'submit-manual') {
      const rawText = String(text || '').trim();
      if (!rawText) {
        throw new Error('Vui lòng dán API Key hoặc Link trang web cần mở.');
      }
      if (/^https?:\/\//i.test(rawText)) {
        if (!this.browserAgent) throw new Error('Browser Agent chưa sẵn sàng để mở link trên máy này.');
        await this.browserAgent.open({ url: rawText, headless: false });
        if (this.provisionJob) {
          this._logProvision(`🌐 Đã mở link người dùng dán trên Chrome máy này: ${rawText}`);
          this.provisionJob.updatedAt = new Date().toISOString();
        }
        return { ok: true, openedUrl: rawText, provisionJob: this.provisionJob };
      }

      const currentProv = this.provisionJob?.providers?.find((p) => p.status === 'running' || p.status === 'waiting-user') || null;
      const cleanPlatform = String(platform || currentProv?.platform || '').trim().toLowerCase();
      let found = extractProviderKeysFromText(rawText, cleanPlatform);
      if (found.length === 0 && cleanPlatform && !/\s/.test(rawText) && rawText.length >= 16) {
        found = [{ platform: cleanPlatform, key: rawText }];
      }
      if (found.length === 0) {
        throw new Error('Không nhận diện được định dạng API Key hợp lệ. Hãy chọn đúng Hãng API ở ô bên cạnh hoặc dán Link https://...');
      }

      let token = this._crypto.decrypt(this.vault.sessionTokenEnc);
      if (!token) {
        const authOut = await this.ensureAdminAndUnifiedKey().catch(() => null);
        if (authOut?.token) token = authOut.token;
      }
      let imported = 0;
      const platforms = [];
      const testResults = [];
      const savedProviderIds = [];
      for (const item of found) {
        const pingOut = await this._importDiscoveredKey(token, item.platform, item.key, { accountEmail });
        if (pingOut) {
          testResults.push(pingOut);
          if (pingOut.providerId && !savedProviderIds.includes(pingOut.providerId)) {
            savedProviderIds.push(pingOut.providerId);
          }
        }
        imported += 1;
        if (!platforms.includes(item.platform)) platforms.push(item.platform);
        if (this.provisionJob) {
          this.provisionJob.importedCount = (this.provisionJob.importedCount || 0) + 1;
          const matched = (this.provisionJob.providers || []).find((p) => p.platform === item.platform);
          if (matched) {
            matched.status = 'imported';
            matched.message = 'Đã nạp từ ô dán thủ công';
          }
        }
      }
      if (this.provisionJob) {
        if (currentProv && currentProv.status !== 'imported') {
          currentProv.status = 'imported';
          currentProv.message = `Đã nạp ${imported} key thủ công`;
        }
        this._logProvision(`✅ Đã nạp ${imported} API key thủ công (${platforms.join(', ')}) vào Kho API & FreeLLMAPI!`);
        if (this._waitResolver) {
          const res = this._waitResolver;
          this._waitResolver = null;
          res('resume');
        }
      }
      return {
        ok: true,
        imported,
        platforms,
        savedProviderIds,
        testResults,
        health: this.vault.providerHealth || {},
        aiPool: typeof this.aiPool?.getPublicState === 'function' ? this.aiPool.getPublicState() : undefined,
        provisionJob: this.provisionJob,
        status: await this.getStatus()
      };
    }

    if (act === 'harvest-current') {
      if (!this.browserAgent) throw new Error('Browser Agent chưa sẵn sàng.');
      let token = this._crypto.decrypt(this.vault.sessionTokenEnc);
      if (!token) {
        const authOut = await this.ensureAdminAndUnifiedKey().catch(() => null);
        if (authOut?.token) token = authOut.token;
      }
      const currentProv = this.provisionJob?.providers?.find((p) => p.status === 'running' || p.status === 'waiting-user') || null;
      const cleanPlatform = String(platform || currentProv?.platform || '').trim().toLowerCase();
      const found = await this._harvestKeysFromBrowserAndClipboard(cleanPlatform, { clickCopy: true });
      let imported = 0;
      for (const item of found) {
        await this._importDiscoveredKey(token, item.platform, item.key);
        imported += 1;
        if (this.provisionJob) {
          this.provisionJob.importedCount = (this.provisionJob.importedCount || 0) + 1;
        }
      }
      if (this.provisionJob) {
        if (imported > 0 && currentProv) {
          currentProv.status = 'imported';
          currentProv.message = `Đã quét DOM/Clipboard & lưu ${imported} key`;
        }
        this._logProvision(imported > 0 ? `✅ Quét tab & Clipboard: đã lưu ${imported} API key!` : 'ℹ️ Chưa thấy chuỗi API key mới trong trang hoặc Clipboard.');
        if (this._waitResolver && imported > 0) {
          const res = this._waitResolver;
          this._waitResolver = null;
          res('resume');
        }
      }
      return { ok: true, imported, found: found.map((x) => ({ platform: x.platform })), provisionJob: this.provisionJob, status: await this.getStatus() };
    }

    if (!this.provisionJob) {
      throw new Error('Không có phiên tự động đăng nhập / lấy token nào đang chạy.');
    }

    if (act === 'cancel') {
      this.provisionJob.status = 'cancelled';
      this.provisionJob.step = 'Đã dừng theo yêu cầu người dùng.';
      this._logProvision('⏹️ Người dùng đã dừng phiên tự động.');
      if (this._waitResolver) {
        const res = this._waitResolver;
        this._waitResolver = null;
        res('cancel');
      }
      return { ok: true, provisionJob: this.provisionJob };
    }

    if (act === 'skip' || act === 'resume') {
      if (this._waitResolver) {
        const res = this._waitResolver;
        this._waitResolver = null;
        res(act);
      }
      return { ok: true, provisionJob: this.provisionJob };
    }

    return { ok: true, provisionJob: this.provisionJob };
  }

  async _harvestKeysFromBrowserAndClipboard(hintPlatform = '', { clickCopy = false } = {}) {
    const chunks = [];
    let page = null;
    const readDomTexts = async () => {
      if (!this.browserAgent) return;
      page = await this.browserAgent.readPage({ includeElements: true }).catch(() => null);
      if (page?.text) chunks.push(String(page.text));
      if (typeof this.browserAgent.evalJs === 'function') {
        const domOut = await this.browserAgent.evalJs({
          expression: `(() => {
            const vals = [];
            document.querySelectorAll('input, textarea, code, pre, [data-clipboard-text]').forEach((el) => {
              const v = (el.value !== undefined ? String(el.value) : '') + ' ' + (el.getAttribute('data-clipboard-text') || '') + ' ' + (el.textContent || '');
              if (v.trim()) vals.push(v.trim());
            });
            return vals.join('\\n');
          })()`
        }).catch(() => null);
        const rawDom = typeof domOut === 'string' ? domOut : (domOut?.result ?? domOut?.value ?? '');
        if (rawDom) chunks.push(String(rawDom));
      }
    };

    await readDomTexts();
    const clipBefore = await getClipboardText().catch(() => '');
    if (clipBefore) chunks.push(clipBefore);

    let found = extractProviderKeysFromText(chunks.join('\n'), hintPlatform);
    if (found.length === 0 && clickCopy && this.browserAgent && Array.isArray(page?.elements)) {
      const copyOrRevealBtn = page.elements.find((e) => {
        const txt = `${e.text || ''} ${e.ariaLabel || ''}`.toLowerCase().trim();
        return /^(copy|copy key|copy api key|sao chép|reveal|show key|view key)/.test(txt) || /\b(copy api key|copy key|sao chép key)\b/.test(txt);
      });
      if (copyOrRevealBtn) {
        await this.browserAgent.click({ idx: copyOrRevealBtn.idx }).catch(() => {});
        await new Promise((r) => setTimeout(r, 550));
        await readDomTexts();
        const clipAfter = await getClipboardText().catch(() => '');
        if (clipAfter) chunks.push(clipAfter);
        found = extractProviderKeysFromText(chunks.join('\n'), hintPlatform);
      }
    }
    return found;
  }

  syncExternalHealthFromPoolTest(providerType, { ok = false, error = '', durationMs = 0 } = {}) {
    const slug = mapAiPoolProviderToFreeLlmApi(providerType);
    if (!slug) return null;
    this.vault.providerHealth = this.vault.providerHealth && typeof this.vault.providerHealth === 'object'
      ? { ...this.vault.providerHealth }
      : {};
    const entry = {
      configured: true,
      healthy: Boolean(ok),
      error: ok ? '' : String(error || 'Test ping lỗi').slice(0, 220),
      latencyMs: Number(durationMs) || 0,
      checkedAt: new Date().toISOString()
    };
    this.vault.providerHealth[slug] = entry;
    this._saveVault();
    return { platform: slug, ...entry };
  }

  async _importDiscoveredKey(token, platform, key, { accountEmail = '' } = {}) {
    const pb = getPlaybook(platform);
    const cleanEmail = String(accountEmail || this.provisionJob?.email || '').trim();
    const label = cleanEmail ? `${pb?.label || platform} (${cleanEmail})` : `${pb?.label || platform}`;
    if (token) {
      await this.pushKeyToFreeLlmApi(token, { platform, key, label });
    }
    const orderIdx = this.getOrderedPlaybooks().findIndex((p) => p.platform === platform);
    const priority = orderIdx >= 0 ? orderIdx + 1 : 8;
    const sourceNodeId = String(this.getConfig?.()?.nodeId || '').trim();
    const sourceNodeName = String(this.getConfig?.()?.nodeName || os.hostname()).trim();
    let savedProv = null;
    if (this.aiPool && pb?.aiPoolType) {
      savedProv = this.aiPool.upsertApiProvider({
        provider: pb.aiPoolType,
        name: label,
        baseUrl: pb.baseUrl,
        model: pb.defaultModel,
        apiKey: key,
        accountEmail: cleanEmail,
        addedByNodeId: sourceNodeId,
        addedByNodeName: sourceNodeName,
        portalUrl: pb.url || '',
        shareWithMesh: true,
        priority,
        enabled: true,
        notes: 'FreeLLMAPI External Worker'
      });
    }
    const pingOut = await this.pingTestProvider(platform, {
      apiKey: key,
      baseUrl: pb?.baseUrl,
      model: pb?.defaultModel,
      providerId: savedProv?.id || ''
    }).catch(() => null);
    if (savedProv?.id && pingOut && typeof this.aiPool?.recordApiProviderProbeResult === 'function') {
      try {
        this.aiPool.recordApiProviderProbeResult(savedProv.id, {
          ok: Boolean(pingOut.healthy),
          error: pingOut.error || '',
          durationMs: pingOut.latencyMs || 0,
          model: pingOut.model || ''
        });
      } catch {}
    }
    if (savedProv) {
      try { this.onProvidersUpdated?.(); } catch {}
    }
    return pingOut ? { ...pingOut, providerId: savedProv?.id || pingOut.providerId || '' } : null;
  }

  async _suggestButtonWithLocalAi(page, goalText) {
    if (typeof this.callLocalAiFn !== 'function' || !Array.isArray(page?.elements) || page.elements.length === 0) {
      return null;
    }
    try {
      const compactEls = page.elements.slice(0, 35).map((e) => ({
        idx: e.idx,
        tag: e.tag,
        text: (e.text || '').slice(0, 50),
        aria: (e.ariaLabel || '').slice(0, 40)
      }));
      const prompt = `Chọn 1 idx nút bấm phù hợp nhất cho mục tiêu: "${goalText}". Chỉ trả lời JSON {"idx": số} hoặc {"idx": null}.\nElements: ${JSON.stringify(compactEls)}`;
      const ans = await this.callLocalAiFn(prompt);
      const m = String(ans || '').match(/\{\s*"idx"\s*:\s*(\d+)\s*\}/);
      return m ? Number(m[1]) : null;
    } catch {
      return null;
    }
  }

  async _progressConsentAndContinue(page, creds) {
    if (!this.browserAgent) return { page, needsHuman: false };
    let cur = page || await this.browserAgent.readPage({ includeElements: true }).catch(() => null);
    const emailLow = String(creds?.email || '').trim().toLowerCase();

    for (let round = 0; round < 5; round++) {
      if (!cur) break;
      const urlLow = String(cur.url || '').toLowerCase();
      const textLow = String(cur.text || '').toLowerCase();
      const needsHuman = Boolean(
        cur.hasCaptcha ||
        /2-step|two-step|verify it.s you|confirm on your phone|tap yes on your phone|xác minh danh tính|nhấn vào điện thoại|enter a phone number|verify your phone|captcha|turnstile/i.test(textLow)
      );
      if (needsHuman) {
        return { page: cur, needsHuman: true };
      }

      const els = Array.isArray(cur.elements) ? cur.elements : [];
      let acted = false;

      // 1. Auto-click matching Email on Google/OAuth Account Chooser
      if (emailLow) {
        const emailTile = els.find((e) => {
          const hay = `${e.text || ''} ${e.ariaLabel || ''}`.toLowerCase();
          return hay.includes(emailLow) && !/use another|thêm tài khoản|remove|xóa/i.test(hay);
        });
        if (emailTile) {
          await this.browserAgent.click({ idx: emailTile.idx }).catch(() => {});
          await new Promise((r) => setTimeout(r, 1400));
          cur = await this.browserAgent.readPage({ includeElements: true }).catch(() => cur);
          acted = true;
          continue;
        }
      }

      // 2. Click "Continue with Google" / "Sign in with Google"
      const googleBtn = els.find((e) => {
        const hay = `${e.text || ''} ${e.ariaLabel || ''}`.toLowerCase();
        return /google|gmail/.test(hay) && /(continue|sign in|log in|đăng nhập|tiếp tục)/.test(hay);
      });
      if (googleBtn && !/accounts\.google\.com/.test(urlLow)) {
        await this.browserAgent.click({ idx: googleBtn.idx }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1500));
        cur = await this.browserAgent.readPage({ includeElements: true }).catch(() => cur);
        acted = true;
        continue;
      }

      // 3. Fill Email / Password / OTP if prompt inputs are visible
      const emailInput = els.find((e) =>
        e.tag === 'input' && e.type !== 'password' && e.type !== 'hidden' &&
        /email|identifier|tên đăng nhập/i.test(`${e.type} ${e.name} ${e.placeholder} ${e.ariaLabel}`)
      );
      if (emailInput && creds?.email) {
        await this.browserAgent.fill({ idx: emailInput.idx, value: creds.email, submit: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1500));
        cur = await this.browserAgent.readPage({ includeElements: true }).catch(() => cur);
        acted = true;
        continue;
      }

      const passInput = els.find((e) =>
        e.tag === 'input' && (e.type === 'password' || /password|mật khẩu/i.test(`${e.name} ${e.placeholder} ${e.ariaLabel}`))
      );
      if (passInput && creds?.password) {
        await this.browserAgent.fill({ idx: passInput.idx, value: creds.password, submit: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1800));
        cur = await this.browserAgent.readPage({ includeElements: true }).catch(() => cur);
        acted = true;
        continue;
      }

      const otpInput = els.find((e) =>
        e.tag === 'input' && /otp|code|verification|mã xác nhận/i.test(`${e.name} ${e.placeholder} ${e.ariaLabel}`)
      );
      if (otpInput && typeof this.readAccountOtpInternal === 'function') {
        const otpOut = await this.readAccountOtpInternal({
          accountId: creds.accountId || '',
          email: creds.email,
          requestedBy: 'ai'
        }).catch(() => null);
        if (otpOut?.ok && otpOut.code) {
          await this.browserAgent.fill({ idx: otpInput.idx, value: otpOut.code, submit: true }).catch(() => {});
          await new Promise((r) => setTimeout(r, 1500));
          cur = await this.browserAgent.readPage({ includeElements: true }).catch(() => cur);
          acted = true;
          continue;
        }
      }

      // 4. Tick unchecked Terms/Agreement checkboxes if consent language is present
      const uncheckedConsentBox = els.find((e) =>
        e.tag === 'input' && e.type === 'checkbox' && e.checked !== true &&
        /agree|terms|policy|accept|consent|privacy|điều khoản|đồng ý/i.test(`${e.text} ${e.ariaLabel} ${e.name}`)
      );
      if (uncheckedConsentBox) {
        await this.browserAgent.click({ idx: uncheckedConsentBox.idx }).catch(() => {});
        await new Promise((r) => setTimeout(r, 400));
        acted = true;
      }

      // 5. Auto-click safe Accept / Agree / Allow / Continue / Next / Confirm buttons
      const safeAdvanceBtn = els.find((e) => {
        const label = `${e.text || ''} ${e.ariaLabel || ''}`.replace(/\s+/g, ' ').trim();
        if (!label || label.length > 48) return false;
        const low = label.toLowerCase();
        if (/(delete|revoke|remove|cancel|deny|reject|decline|skip for now|sign out|log out|back|previous|hủy|xóa|từ chối|quay lại)/i.test(low)) {
          return false;
        }
        return /^(i\s+accept|accept(\s+all)?|i\s+agree|agree|allow|continue|next|confirm|got\s+it|get\s+started|done|ok|finish|tiếp tục|chấp nhận|đồng ý|cho phép|xác nhận|hoàn tất)$/i.test(low)
          || /(^|\b)(accept|i agree|allow access|continue|next step)(\b|$)/i.test(low);
      });
      if (safeAdvanceBtn) {
        await this.browserAgent.click({ idx: safeAdvanceBtn.idx }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1400));
        cur = await this.browserAgent.readPage({ includeElements: true }).catch(() => cur);
        acted = true;
      }

      if (!acted) break;
    }

    const finalLow = String(cur?.text || '').toLowerCase();
    const stillNeedsLogin = Boolean(
      cur?.hasCaptcha ||
      /2-step|two-step|verify it.s you|confirm on your phone|tap yes on your phone|choose an account|use another account|enter your password|xác minh danh tính|nhấn vào điện thoại/i.test(finalLow) ||
      (/sign in|log in|đăng nhập/i.test(finalLow) && /accounts\.google\.com/i.test(cur?.url || ''))
    );
    return { page: cur, needsHuman: stillNeedsLogin };
  }

  async _attemptGuidedLogin(page, creds, pb) {
    return this._progressConsentAndContinue(page, creds, pb);
  }

  async startAutoProvision({
    accountId = '',
    email = '',
    password = '',
    appPassword = '',
    providers = ['google', 'groq', 'cerebras', 'openrouter'],
    autoInstall = true,
    saveAccount = false,
    forceRestart = false,
    sudoPassword = ''
  } = {}) {
    if (this.provisionJob && (this.provisionJob.status === 'running' || this.provisionJob.status === 'waiting-user')) {
      const wantSingle = Array.isArray(providers) && providers.length === 1 ? String(providers[0] || '').toLowerCase() : '';
      const activeList = (this.provisionJob.providers || []).map((p) => p.platform);
      const isSameJob = !forceRestart && (!wantSingle || (activeList.length === 1 && activeList[0] === wantSingle));
      if (isSameJob) {
        return { ok: true, alreadyRunning: true, provisionJob: this.provisionJob };
      }
      this.provisionJob.status = 'cancelled';
      if (this._waitResolver) {
        const res = this._waitResolver;
        this._waitResolver = null;
        res('cancel');
      }
    }

    const reqProviders = Array.isArray(providers) && providers.length ? providers.map((p) => String(p || '').trim().toLowerCase()) : ['google', 'nvidia', 'openrouter'];
    if (reqProviders.length === 1 && reqProviders[0] === 'keyless') {
      return await this.enableKeylessProviders();
    }

    let resolvedEmail = String(email || '').trim();
    let resolvedPassword = String(password || '');
    let resolvedAppPass = String(appPassword || '');

    if (accountId && this.aiPool) {
      try {
        if (typeof this.aiPool.getAccountCredentialsForTrustedUse === 'function') {
          const creds = this.aiPool.getAccountCredentialsForTrustedUse(accountId);
          if (creds) {
            if (!resolvedEmail) resolvedEmail = creds.accountEmail || '';
            if (!resolvedPassword) resolvedPassword = creds.password || '';
            if (!resolvedAppPass) resolvedAppPass = creds.gmailAppPassword || '';
          }
        } else if (typeof this.aiPool.getDecryptedAccountForLocalSetup === 'function') {
          const creds = this.aiPool.getDecryptedAccountForLocalSetup(accountId);
          if (!resolvedEmail) resolvedEmail = creds.accountEmail || '';
          if (!resolvedPassword) resolvedPassword = creds.accountPassword || '';
        }
      } catch {}
    }

    if (!resolvedEmail && this.aiPool && typeof this.aiPool.getAssignedAccountForNode === 'function') {
      try {
        const nodeId = String(this.getConfig?.()?.nodeId || '').trim();
        const pinned = this.aiPool.getAssignedAccountForNode(nodeId);
        if (pinned) {
          accountId = accountId || pinned.id || '';
          resolvedEmail = pinned.accountEmail || '';
          if (!resolvedPassword) resolvedPassword = pinned.password || '';
          if (!resolvedAppPass) resolvedAppPass = pinned.gmailAppPassword || '';
        }
      } catch {}
    }

    if (!resolvedEmail) {
      throw new Error('Chưa có tài khoản Gmail nào trong Kho Tài khoản. Hãy thêm 1 Gmail dùng chung trước rồi bấm 1-Click.');
    }

    if (saveAccount && !accountId && this.aiPool && typeof this.aiPool.upsertCliAccount === 'function') {
      try {
        const saved = this.aiPool.upsertCliAccount({
          engine: 'all',
          accountEmail: resolvedEmail,
          accountPassword: resolvedPassword,
          gmailAppPassword: resolvedAppPass,
          allowAutoOtpRead: true
        });
        accountId = saved?.id || '';
      } catch {}
    }

    const selectedPlatforms = reqProviders
      .map((p) => getPlaybook(p))
      .filter((pb) => pb && !pb.isKeyless);

    const targetNodeId = String(this.getConfig?.()?.nodeId || '').trim();
    const targetNodeName = String(this.getConfig?.()?.nodeName || os.hostname() || targetNodeId || 'local').trim();
    this.provisionJob = {
      id: `flm-prov-${Date.now()}`,
      status: 'running',
      nodeId: targetNodeId,
      nodeName: targetNodeName,
      email: resolvedEmail,
      step: `Đang chuẩn bị FreeLLMAPI & tài khoản Email trên ${targetNodeName}...`,
      error: '',
      authSessionId: '',
      importedCount: 0,
      providers: selectedPlatforms.map((pb) => ({
        platform: pb.platform,
        label: pb.label,
        status: 'pending',
        message: 'Chờ xử lý'
      })),
      logs: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const runWorkflow = async () => {
      try {
        // Step 1: Ensure FreeLLMAPI is installed & running
        let st = await this.getStatus();
        if (!st.running) {
          if (!st.installed && autoInstall) {
            this._logProvision('Chưa thấy FreeLLMAPI — tự động cài đặt trước...');
            await this.startInstall({ mode: 'auto', sudoPassword });
            while (this.installJob && this.installJob.status === 'running') {
              this.provisionJob.step = this.installJob.step || 'Đang cài FreeLLMAPI...';
              await new Promise((r) => setTimeout(r, 1500));
            }
            if (this.installJob?.status === 'error') {
              throw new Error(this.installJob.error || 'Cài đặt FreeLLMAPI thất bại.');
            }
          } else if (st.installed) {
            this.provisionJob.step = 'Đang khởi động FreeLLMAPI...';
            await this.controlService({ action: 'start', sudoPassword });
          } else {
            throw new Error('FreeLLMAPI chưa được cài đặt.');
          }
        }

        // Step 2: Setup/login FreeLLMAPI + mint unified key + sync existing Kho API keys
        this.provisionJob.step = 'Đang tạo/kết nối Unified Key & đồng bộ Kho API...';
        const authOut = await this.ensureAdminAndUnifiedKey({ email: resolvedEmail, password: resolvedPassword });
        const token = authOut.token;
        const syncOut = await this.syncExistingAiPoolKeys(token);
        this._logProvision(`✅ Đã kết nối FreeLLMAPI (${authOut.adminEmail}) • Đồng bộ ${syncOut.syncedCount} key sẵn có.`);

        // Step 3: Browser automation across selected free providers
        if (!this.browserAgent) {
          this.provisionJob.status = 'done';
          this.provisionJob.step = 'Đã cấu hình FreeLLMAPI & đồng bộ key sẵn có (không có Browser Agent).';
          return;
        }

        this.provisionJob.step = `Đang mở trình duyệt Chrome trên ${targetNodeName} để đăng nhập ${resolvedEmail}...`;
        try {
          let googlePage = await this.browserAgent.open({ url: 'https://accounts.google.com/', headless: false });
          this._logProvision(`🌐 Đã mở Chrome trên ${targetNodeName} cho phiên Email ${resolvedEmail}.`);
          await this._progressConsentAndContinue(googlePage, {
            accountId,
            email: resolvedEmail,
            password: resolvedPassword
          });
        } catch (browserErr) {
          this._logProvision(`⚠️ Không mở được Chrome (${browserErr.message}). Hoàn tất phần đồng bộ FreeLLMAPI.`);
          this.provisionJob.status = 'done';
          this.provisionJob.step = 'Đã cài & đồng bộ FreeLLMAPI (cần Chrome/Chromium để tự động đăng nhập web).';
          return;
        }

        for (const item of this.provisionJob.providers) {
          if (this.provisionJob.status === 'cancelled') break;
          const pb = getPlaybook(item.platform);
          if (!pb) continue;

          item.status = 'running';
          item.message = `Đang mở ${pb.label}...`;
          this.provisionJob.step = `Đang xử lý ${pb.label} trên ${targetNodeName}...`;
          this._logProvision(`🔎 Mở ${pb.label}: ${pb.url}`);

          let page = await this.browserAgent.open({ url: pb.url, headless: false }).catch((e) => ({ error: e.message }));
          if (page?.error) {
            item.status = 'failed';
            item.message = page.error;
            continue;
          }
          await new Promise((r) => setTimeout(r, 1200));
          const prog1 = await this._progressConsentAndContinue(page, {
            accountId,
            email: resolvedEmail,
            password: resolvedPassword
          }, pb);
          page = prog1.page;

          // Check CAPTCHA or human verification (NEVER bypass)
          if (prog1.needsHuman || page?.hasCaptcha) {
            this.provisionJob.status = 'waiting-user';
            item.status = 'waiting-user';
            item.message = page?.captchaReason || `Cần bạn xác minh/đăng nhập ${pb.label} trên Chrome của ${targetNodeName}`;
            this.provisionJob.step = `⏸️ ${pb.label} chờ bạn xác minh trên Chrome (${targetNodeName}), rồi bấm Tiếp tục / Quét Key hoặc dán Key vào ô bên dưới.`;
            this._logProvision(`⏸️ ${pb.label}: Cần bạn xác nhận trên trình duyệt — có thể bấm Tiếp tục, Quét Key/Clipboard hoặc dán Key/Link bên dưới.`);
            if (this.authAssist) {
              const sess = this.authAssist.createSession({
                accountId,
                accountEmail: resolvedEmail,
                service: `FreeLLMAPI • ${pb.label}`,
                verifyUrl: pb.url,
                requestedBy: 'ai',
                notes: item.message
              });
              this.provisionJob.authSessionId = sess.id;
            }
            const decision = await this._waitForUserDecision();
            if (decision === 'cancel' || this.provisionJob.status === 'cancelled') break;
            if (decision === 'skip') {
              item.status = 'skipped';
              item.message = 'Đã bỏ qua';
              this.provisionJob.status = 'running';
              continue;
            }
            this.provisionJob.status = 'running';
            page = await this.browserAgent.readPage({ includeElements: true }).catch(() => page);
          }

          // Extract keys from DOM / <input> / Clipboard
          let found = item.status === 'imported'
            ? [{ platform: pb.platform, key: '__already_imported__' }]
            : await this._harvestKeysFromBrowserAndClipboard(pb.platform, { clickCopy: true });

          // If none visible yet, try clicking Create API Key button then re-run consent + harvest
          if (found.length === 0) {
            const els = Array.isArray(page?.elements) ? page.elements : [];
            let btn = els.find((e) => pb.createButtonHints.some((h) => `${e.text} ${e.ariaLabel}`.toLowerCase().includes(h)));
            if (!btn) {
              const aiIdx = await this._suggestButtonWithLocalAi(page, `Create or reveal API key on ${pb.label}`);
              if (aiIdx != null) btn = els.find((e) => e.idx === aiIdx);
            }
            if (btn) {
              await this.browserAgent.click({ idx: btn.idx }).catch(() => {});
              await new Promise((r) => setTimeout(r, 1500));
              const prog2 = await this._progressConsentAndContinue(null, {
                accountId,
                email: resolvedEmail,
                password: resolvedPassword
              }, pb);
              page = prog2.page;
              found = await this._harvestKeysFromBrowserAndClipboard(pb.platform, { clickCopy: true });
            }
          }

          // If still not found (e.g. key is masked or modal requires manual click/copy), pause so user can Copy or Paste directly
          if (found.length === 0 && item.status !== 'imported') {
            this.provisionJob.status = 'waiting-user';
            item.status = 'waiting-user';
            item.message = `Chờ copy/dán API Key của ${pb.label}`;
            this.provisionJob.step = `⏸️ ${pb.label}: hãy tạo & bấm Copy API Key trên Chrome (${targetNodeName}), rồi bấm "📋 Quét Key / Clipboard" hoặc dán thẳng vào ô bên dưới.`;
            this._logProvision(`⏸️ ${pb.label}: Chưa đọc được key tự động (có thể key bị ẩn hoặc cần chọn Project) — hãy Copy key rồi bấm Quét Key/Clipboard hoặc dán vào ô bên dưới.`);
            const decision = await this._waitForUserDecision();
            if (decision === 'cancel' || this.provisionJob.status === 'cancelled') break;
            if (decision === 'skip') {
              item.status = 'skipped';
              item.message = 'Đã bỏ qua';
              this.provisionJob.status = 'running';
              continue;
            }
            this.provisionJob.status = 'running';
            if (item.status !== 'imported') {
              found = await this._harvestKeysFromBrowserAndClipboard(pb.platform, { clickCopy: true });
            }
          }

          if (item.status === 'imported') {
            this._logProvision(`✅ ${pb.label}: Đã lưu API key.`);
          } else if (found.length > 0 && found[0].key !== '__already_imported__') {
            for (const f of found) {
              await this._importDiscoveredKey(token, f.platform, f.key);
              this.provisionJob.importedCount += 1;
            }
            item.status = 'imported';
            item.message = `Đã điền ${found.length} key`;
            this._logProvision(`✅ ${pb.label}: Đã tự động điền ${found.length} key vào FreeLLMAPI & Kho API.`);
          } else if (item.status !== 'imported') {
            item.status = 'skipped';
            item.message = 'Chưa thấy key hiển thị (có thể dán thủ công hoặc bấm Quét Key sau)';
            this._logProvision(`ℹ️ ${pb.label}: Bỏ qua vì chưa có API key.`);
          }
        }

        if (this.provisionJob.status !== 'cancelled') {
          this.provisionJob.status = 'done';
          this.provisionJob.step = `Hoàn tất! Đã điền ${this.provisionJob.importedCount} key mới + đồng bộ ${syncOut.syncedCount} key sẵn có vào FreeLLMAPI.`;
          this._logProvision('🎉 Hoàn tất quy trình 1-Click FreeLLMAPI.');
        }
      } catch (err) {
        this._logProvision(`❌ Lỗi: ${err?.message || err}`);
        this.provisionJob.status = 'error';
        this.provisionJob.error = err?.message || 'Lỗi quy trình tự động';
        this.provisionJob.step = 'Thất bại';
      } finally {
        this.provisionJob.updatedAt = new Date().toISOString();
      }
    };

    runWorkflow();
    return { ok: true, started: true, provisionJob: this.provisionJob };
  }
}
