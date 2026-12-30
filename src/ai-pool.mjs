import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir, safeAtomicWriteJsonFile } from './config.mjs';
import { getEnhancedEnv, detectAllAiClis } from './ai-models.mjs';
import { classifyTaskCategory, classifyRoutingTier, selectTieredRoute } from './autonomous-router.mjs';
import { withRetry, parseRetryAfterMs, isRetryableError, HttpStatusError } from './concurrency-guard.mjs';
import { ZeroLeakSlotManager, DynamicSlotQueue } from './slot-manager.mjs';
import { ResponseCache, compressMessages } from './token-optimizer.mjs';
import { getSharedCircuitBreakers, apiProviderKey, cliAccountKey } from './circuit-breaker.mjs';
import { getSharedTelemetry } from './telemetry-scoring.mjs';
import { getOrCreateVaultKeyFile, encryptVaultSecret, decryptVaultSecret } from './vault-crypto.mjs';
import { formatFailoverTrail } from './swarm-stability-guards.mjs';
import { ExternalApiAntiBanPacer } from './routing/index.mjs';

async function readResponseTextWithStallTimeout(res, stallTimeoutMs, abortController) {
  const ms = Math.max(20, Number(stallTimeoutMs) || 28000);
  const makeStallErr = () => {
    const e = new Error(`Stream đứng > ${Math.round(ms / 1000)}s không có token mới`);
    e.code = 'API_STREAM_STALL';
    return e;
  };
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let out = '';
    try {
      while (true) {
        let timer = null;
        let result;
        try {
          result = await Promise.race([
            reader.read(),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                const sErr = makeStallErr();
                try { abortController?.abort(sErr); } catch {}
                try { reader.cancel(sErr).catch?.(() => {}); } catch {}
                reject(sErr);
              }, ms);
              if (typeof timer.unref === 'function') timer.unref();
            })
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (result?.done) break;
        if (result?.value) out += decoder.decode(result.value, { stream: true });
      }
      out += decoder.decode();
      return out;
    } finally {
      try { reader.releaseLock?.(); } catch {}
    }
  }
  let timer = null;
  try {
    return await Promise.race([
      res.text(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const sErr = makeStallErr();
          try { abortController?.abort(sErr); } catch {}
          reject(sErr);
        }, ms);
        if (typeof timer.unref === 'function') timer.unref();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const execFileAsync = promisify(execFile);

const VAULT_PATH = path.join(DATA_DIR, 'ai-pool.vault.json');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'ai-pool.key');
const DEFAULT_API_MAX_CONCURRENCY = 6;
const DEFAULT_API_RETRY_ATTEMPTS = 2;
export const CLI_PROFILES_DIR = path.join(DATA_DIR, 'cli-profiles');
export const GENERATED_IMAGES_DIR = path.join(DATA_DIR, 'generated-images');

export const IMAGE_GEN_DEFAULT_MODELS = {
  gemini: [
    'gemini-2.0-flash-preview-image-generation',
    'gemini-2.5-flash-image-preview',
    'imagen-3.0-generate-002'
  ],
  openai: ['gpt-image-1', 'dall-e-3'],
  openrouter: ['google/gemini-2.5-flash-image-preview']
};

function mimeToImageExt(mimeType = 'image/png') {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('mp4')) return 'mp4';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  return 'png';
}

export function ensureGeneratedImagesDir() {
  ensureDataDir();
  if (!fs.existsSync(GENERATED_IMAGES_DIR)) {
    fs.mkdirSync(GENERATED_IMAGES_DIR, { recursive: true });
  }
  return GENERATED_IMAGES_DIR;
}

export function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && part.type === 'text') return String(part.text || '');
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') {
    return content.text;
  }
  return String(content || '');
}

function parseDataUrlParts(url = '') {
  const m = /^data:([^;]+);base64,(.+)$/i.exec(String(url || '').trim());
  if (!m) return null;
  return { mimeType: m[1] || 'image/jpeg', base64: m[2] };
}

export function buildProviderMultimodalMessages(chatMessages = [], imageParts = [], protocol = 'openai') {
  const validParts = (Array.isArray(imageParts) ? imageParts : [])
    .filter((p) => p && typeof p.base64 === 'string' && p.base64.length > 0)
    .map((p) => ({
      mimeType: String(p.mimeType || 'image/jpeg'),
      base64: String(p.base64)
    }));

  if (protocol === 'anthropic') {
    const sysMsgs = chatMessages
      .filter((m) => m && m.role === 'system')
      .map((m) => extractTextFromMessageContent(m.content))
      .filter(Boolean)
      .join('\n\n');
    const nonSysRaw = chatMessages.filter((m) => m && m.role !== 'system');
    let lastUserIdx = -1;
    for (let i = nonSysRaw.length - 1; i >= 0; i -= 1) {
      if (nonSysRaw[i].role !== 'assistant') {
        lastUserIdx = i;
        break;
      }
    }
    const nonSys = nonSysRaw.map((m, idx) => {
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      let blocks = [];
      if (Array.isArray(m.content)) {
        for (const item of m.content) {
          if (item?.type === 'text') {
            blocks.push({ type: 'text', text: String(item.text || '') });
          } else if (item?.type === 'image_url' && item.image_url?.url) {
            const parsed = parseDataUrlParts(item.image_url.url);
            if (parsed) {
              blocks.push({
                type: 'image',
                source: { type: 'base64', media_type: parsed.mimeType, data: parsed.base64 }
              });
            }
          }
        }
      } else {
        blocks.push({ type: 'text', text: String(m.content || '') });
      }
      if (idx === lastUserIdx && validParts.length > 0) {
        for (const p of validParts) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: p.mimeType, data: p.base64 }
          });
        }
      }
      const hasImageBlock = blocks.some((b) => b.type === 'image');
      return {
        role,
        content: hasImageBlock ? blocks : blocks.map((b) => b.text).join('\n')
      };
    });
    return { system: sysMsgs, messages: nonSys };
  }

  const out = chatMessages.map((m) => ({ ...m }));
  if (validParts.length > 0 && out.length > 0) {
    let lastUserIdx = out.length - 1;
    for (let i = out.length - 1; i >= 0; i -= 1) {
      if (out[i]?.role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    const target = out[lastUserIdx];
    const existingArr = Array.isArray(target.content)
      ? [...target.content]
      : [{ type: 'text', text: String(target.content || '') }];
    for (const p of validParts) {
      existingArr.push({
        type: 'image_url',
        image_url: { url: `data:${p.mimeType};base64,${p.base64}` }
      });
    }
    out[lastUserIdx] = { ...target, content: existingArr };
  }
  return { system: '', messages: out };
}

export function saveGeneratedImageBuffer({ buffer, mimeType = 'image/png' } = {}) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Dữ liệu ảnh tạo ra bị rỗng.');
  }
  const dir = ensureGeneratedImagesDir();
  const ext = mimeToImageExt(mimeType);
  const fileName = `img-${Date.now()}-${crypto.randomBytes(2).toString('hex')}.${ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, buffer);

  try {
    const entries = fs.readdirSync(dir)
      .filter((f) => /\.(png|jpg|jpeg|webp|mp4|webm)$/i.test(f))
      .map((f) => {
        const p = path.join(dir, f);
        return { name: f, path: p, mtimeMs: fs.statSync(p).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(100)) {
      try { fs.unlinkSync(stale.path); } catch {}
    }
  } catch {}

  return {
    fileName,
    filePath,
    imageUrl: `/api/ai-pool/images/${encodeURIComponent(fileName)}`,
    mimeType: mimeType || `image/${ext === 'jpg' ? 'jpeg' : ext}`,
    bytes: buffer.length
  };
}

export const API_PROVIDER_PRESETS = {
  openai: {
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    portalUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1', 'o3-mini']
  },
  anthropic: {
    label: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    portalUrl: 'https://console.anthropic.com/settings/keys',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest']
  },
  gemini: {
    label: 'Google Gemini API',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.5-flash-lite',
    portalUrl: 'https://aistudio.google.com/apikey',
    models: ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-3.5-flash', 'gemini-2.5-flash']
  },
  openrouter: {
    label: 'OpenRouter (Nhiều model / Free)',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/free',
    portalUrl: 'https://openrouter.ai/settings/keys',
    models: ['openrouter/free', 'meta-llama/llama-3.3-70b-instruct:free', 'deepseek/deepseek-chat-v3-0324:free', 'openai/gpt-4o-mini']
  },
  groq: {
    label: 'Groq (Siêu nhanh / Miễn phí)',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    portalUrl: 'https://console.groq.com/keys',
    models: ['llama-3.3-70b-versatile', 'qwen-qwq-32b', 'llama-3.1-8b-instant']
  },
  deepseek: {
    label: 'DeepSeek API',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    portalUrl: 'https://platform.deepseek.com/api_keys',
    models: ['deepseek-chat', 'deepseek-reasoner']
  },
  grok: {
    label: 'xAI Grok API (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    portalUrl: 'https://console.x.ai/',
    models: ['grok-3-mini', 'grok-3', 'grok-2-latest']
  },
  kimi: {
    label: 'Kimi / Kiwi (Moonshot AI Token)',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k2-0711-preview',
    portalUrl: 'https://platform.moonshot.ai/console/api-keys',
    models: ['kimi-k2-0711-preview', 'moonshot-v1-auto', 'moonshot-v1-128k']
  },
  qwen: {
    label: 'Qwen / DashScope (Alibaba Token)',
    protocol: 'openai',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    portalUrl: 'https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen3-coder-plus']
  },
  zhipu: {
    label: 'Z.ai (Zhipu GLM)',
    protocol: 'openai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    defaultModel: 'glm-4.5-flash',
    portalUrl: 'https://z.ai/manage-apikey/apikey-list',
    models: ['glm-4.5-flash', 'glm-4-flash', 'glm-4-plus']
  },
  nvidia: {
    label: 'NVIDIA NIM',
    protocol: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    portalUrl: 'https://build.nvidia.com/',
    models: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'qwen/qwen4-35b-a3b', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nemotron-3-ultra-550b-a55b']
  },
  cloudflare: {
    label: 'Cloudflare Workers AI',
    protocol: 'openai',
    baseUrl: 'https://api.cloudflare.com/client/v4/ai/v1',
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    portalUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    models: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/qwen/qwen2.5-coder-32b-instruct']
  },
  cohere: {
    label: 'Cohere (Command A / R)',
    protocol: 'openai',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    defaultModel: 'command-a-03-2025',
    portalUrl: 'https://dashboard.cohere.com/api-keys',
    models: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-r7b-12-2024']
  },
  onomeo: {
    label: 'onomeo',
    protocol: 'openai',
    baseUrl: 'https://onomeo.com/v1',
    defaultModel: 'auto',
    portalUrl: 'https://onomeo.com/',
    models: ['auto']
  },
  iteracompute: {
    label: 'IteraCompute',
    protocol: 'openai',
    baseUrl: 'https://api.iteracompute.com/v1',
    defaultModel: 'auto',
    portalUrl: 'https://iteracompute.com/',
    models: ['auto']
  },
  cerebras: {
    label: 'Cerebras (Siêu tốc / Token)',
    protocol: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'llama-3.3-70b',
    portalUrl: 'https://cloud.cerebras.ai/',
    models: ['llama-3.3-70b', 'qwen-3-32b']
  },
  fireworks: {
    label: 'Fireworks AI (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    portalUrl: 'https://fireworks.ai/account/api-keys',
    models: ['accounts/fireworks/models/deepseek-v3', 'accounts/fireworks/models/qwen2p5-coder-32b-instruct']
  },
  together: {
    label: 'Together AI (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    portalUrl: 'https://api.together.xyz/settings/api-keys',
    models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'deepseek-ai/DeepSeek-V3']
  },
  mistral: {
    label: 'Mistral AI (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    portalUrl: 'https://console.mistral.ai/api-keys',
    models: ['mistral-small-latest', 'mistral-large-latest', 'codestral-latest']
  },
  perplexity: {
    label: 'Perplexity Sonar (Token)',
    protocol: 'openai',
    baseUrl: 'https://api.perplexity.ai',
    defaultModel: 'sonar-pro',
    portalUrl: 'https://www.perplexity.ai/settings/api',
    models: ['sonar-pro', 'sonar', 'sonar-reasoning-pro']
  },
  huggingface: {
    label: 'Hugging Face Inference (HF Token)',
    protocol: 'openai',
    baseUrl: 'https://router.huggingface.co/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    portalUrl: 'https://huggingface.co/settings/tokens',
    models: ['Qwen/Qwen2.5-72B-Instruct', 'meta-llama/Llama-3.3-70B-Instruct']
  },
  freellmapi: {
    label: 'FreeLLMAPI (1,300+ Free Models)',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:3001/v1',
    defaultModel: 'auto',
    portalUrl: '',
    models: ['auto', 'fusion']
  },
  strata: {
    label: 'Strata AI (Local :11435)',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11435/v1',
    defaultModel: 'auto',
    portalUrl: '',
    models: []
  },
  custom: {
    label: 'Custom OpenAI-Compatible API / Bearer Token',
    protocol: 'openai',
    baseUrl: '',
    defaultModel: '',
    portalUrl: '',
    models: []
  }
};

export const WEB_AI_PRESETS = {
  'gemini-web': {
    label: 'Google Gemini Web',
    icon: '✨',
    url: 'https://gemini.google.com/app',
    provider: 'gemini'
  },
  'aistudio-web': {
    label: 'Google AI Studio (Web)',
    icon: '🧪',
    url: 'https://aistudio.google.com/prompts/new_chat',
    provider: 'gemini'
  },
  'chatgpt-web': {
    label: 'ChatGPT Web',
    icon: '💬',
    url: 'https://chatgpt.com',
    provider: 'openai'
  },
  'claude-web': {
    label: 'Claude Web',
    icon: '🟠',
    url: 'https://claude.ai/new',
    provider: 'anthropic'
  },
  'deepseek-web': {
    label: 'DeepSeek Web',
    icon: '🐋',
    url: 'https://chat.deepseek.com',
    provider: 'deepseek'
  },
  'perplexity-web': {
    label: 'Perplexity Web',
    icon: '🔍',
    url: 'https://www.perplexity.ai',
    provider: 'perplexity'
  },
  'custom-web': {
    label: 'Custom Web AI',
    icon: '🌐',
    url: '',
    provider: 'custom'
  }
};

export const SUPPORTED_CLI_ENGINES = ['gemini', 'claude', 'codex', 'agy', 'opencode'];
export const ACCOUNT_PLATFORMS = ['gemini', 'claude', 'codex', 'agy', 'opencode', 'otherFree'];

export const DEFAULT_WORKER_POLICY = {
  autoAssignGmail: true,
  stickyOneGmailPerMachine: true,
  rotateIntervalHours: 0, // 0 = cố định 1 Gmail / máy (chống BAN); đặt 1..72 để bật xoay theo giờ
  enforceExclusiveCliPerNode: false,
  enforceExclusiveGmailPerNode: true,
  autoRotateCliModels: true,
  cliModelMode: 'auto_smart' // 'auto_smart' | 'token_saver' | 'quality_first' | 'round_robin'
};

export const CLI_MODEL_DEFAULTS = {
  agy: {
    engine: 'agy',
    enabled: true,
    fast: 'Gemini 4 Neon (Medium)',
    coding: 'Gemini 4 Neon (High)',
    reasoning: 'Gemini 4 Neon (XHigh)',
    saver: 'Gemini 4 Neon (Low)',
    models: ['Gemini 4 Neon (Medium)', 'Gemini 4 Neon (High)', 'Gemini 4 Neon (XHigh)', 'Gemini 4 Neon (Low)'],
    lastModel: '',
    rrCursor: 0
  },
  gemini: {
    engine: 'gemini',
    enabled: true,
    fast: 'gemini-2.5-flash',
    coding: 'gemini-2.5-pro',
    reasoning: 'gemini-2.5-pro',
    saver: 'gemini-2.5-flash-lite',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    lastModel: '',
    rrCursor: 0
  },
  claude: {
    engine: 'claude',
    enabled: true,
    fast: 'claude-3-5-haiku-latest',
    coding: 'claude-sonnet-4-5',
    reasoning: 'claude-opus-4-1',
    saver: 'claude-3-5-haiku-latest',
    models: ['claude-3-5-haiku-latest', 'claude-sonnet-4-5', 'claude-opus-4-1'],
    lastModel: '',
    rrCursor: 0
  },
  codex: {
    engine: 'codex',
    enabled: true,
    fast: 'gpt-4.1-mini',
    coding: 'o4-mini',
    reasoning: 'o3',
    saver: 'gpt-4.1-mini',
    models: ['gpt-4.1-mini', 'o4-mini', 'o3', 'gpt-4.1'],
    lastModel: '',
    rrCursor: 0
  },
  opencode: {
    engine: 'opencode',
    enabled: true,
    fast: 'gemini-2.5-flash',
    coding: 'claude-sonnet-4-5',
    reasoning: 'deepseek-reasoner',
    saver: 'gpt-4.1-mini',
    models: ['gemini-2.5-flash', 'claude-sonnet-4-5', 'deepseek-reasoner', 'gpt-4.1-mini'],
    lastModel: '',
    rrCursor: 0
  }
};

const VALID_CLI_MODEL_MODES = new Set(['auto_smart', 'token_saver', 'quality_first', 'round_robin']);

function cloneDefaultCliModelPools() {
  const out = {};
  for (const eng of SUPPORTED_CLI_ENGINES) {
    const def = CLI_MODEL_DEFAULTS[eng];
    out[eng] = { ...def, models: [...def.models] };
  }
  return out;
}

function parseModelListInput(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
    ? input.split(/[\r\n,]+/)
    : [];
  const seen = new Set();
  const cleaned = [];
  for (const item of rawList) {
    const m = String(item || '').trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    cleaned.push(m);
  }
  return cleaned;
}

function normalizeCliModelPool(engine, raw = {}) {
  const def = CLI_MODEL_DEFAULTS[engine] || {
    engine,
    enabled: true,
    fast: '',
    coding: '',
    reasoning: '',
    saver: '',
    models: [],
    lastModel: '',
    rrCursor: 0
  };
  const parsedModels = raw && raw.models !== undefined ? parseModelListInput(raw.models) : [...def.models];
  const models = parsedModels.length > 0 ? parsedModels : [...def.models];
  return {
    engine,
    enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : def.enabled,
    fast: String(raw?.fast ?? def.fast ?? '').trim(),
    coding: String(raw?.coding ?? def.coding ?? '').trim(),
    reasoning: String(raw?.reasoning ?? def.reasoning ?? '').trim(),
    saver: String(raw?.saver ?? def.saver ?? '').trim(),
    models,
    lastModel: String(raw?.lastModel || ''),
    rrCursor: Math.max(0, Number(raw?.rrCursor) || 0)
  };
}

function normalizeWorkerPolicy(raw = {}) {
  const hours = Number(raw?.rotateIntervalHours);
  const sticky = raw?.stickyOneGmailPerMachine !== undefined
    ? Boolean(raw.stickyOneGmailPerMachine)
    : (Number.isFinite(hours) && hours > 0 ? false : DEFAULT_WORKER_POLICY.stickyOneGmailPerMachine);
  const clampedHours = sticky
    ? 0
    : (Number.isFinite(hours) && hours > 0
      ? Math.max(1, Math.min(72, Math.round(hours * 10) / 10))
      : 6);
  const mode = String(raw?.cliModelMode || DEFAULT_WORKER_POLICY.cliModelMode);
  return {
    autoAssignGmail: raw?.autoAssignGmail !== undefined ? Boolean(raw.autoAssignGmail) : DEFAULT_WORKER_POLICY.autoAssignGmail,
    stickyOneGmailPerMachine: sticky,
    rotateIntervalHours: clampedHours,
    enforceExclusiveCliPerNode: raw?.enforceExclusiveCliPerNode !== undefined ? Boolean(raw.enforceExclusiveCliPerNode) : DEFAULT_WORKER_POLICY.enforceExclusiveCliPerNode,
    enforceExclusiveGmailPerNode: raw?.enforceExclusiveGmailPerNode !== undefined ? Boolean(raw.enforceExclusiveGmailPerNode) : DEFAULT_WORKER_POLICY.enforceExclusiveGmailPerNode,
    autoRotateCliModels: raw?.autoRotateCliModels !== undefined ? Boolean(raw.autoRotateCliModels) : DEFAULT_WORKER_POLICY.autoRotateCliModels,
    cliModelMode: VALID_CLI_MODEL_MODES.has(mode) ? mode : DEFAULT_WORKER_POLICY.cliModelMode
  };
}

/**
 * Compute actionable per-machine account & API health diagnostics for inline UI error resolution.
 */
export function computeNodeAccountHealth(asgn = null, acc = null, apiProviders = [], nowMs = Date.now()) {
  const issues = [];
  const rawCliId = String((asgn?.dedicatedCli && asgn.dedicatedCli !== 'auto' ? asgn.dedicatedCli : asgn?.effectiveCli) || acc?.engine || '').toLowerCase();
  const cliOrServiceLabel = CLI_COMPACT_LABELS[rawCliId] || acc?.accountEmail || asgn?.accountEmail || 'AI CLI';

  if (!acc && !asgn?.accountId && !asgn?.accountEmail) {
    issues.push({
      code: 'no_gmail',
      severity: 'error',
      kind: 'error',
      message: 'Chưa gán Gmail cho máy này',
      detail: 'Máy này chưa được gán tài khoản Gmail. Bấm "Gán Gmail ngay" để phân bổ.',
      fixAction: 'assign_gmail'
    });
  } else if (acc) {
    const cdMs = acc.stats?.cooldownUntil ? Math.max(0, new Date(acc.stats.cooldownUntil).getTime() - nowMs) : 0;
    if (acc.enabled === false) {
      issues.push({
        code: 'account_error',
        severity: 'error',
        kind: 'error',
        message: 'Gmail đang tạm ngưng',
        detail: 'Tài khoản Gmail đang tạm ngưng — bật lại hoặc cấp API/Token thay thế.',
        fixAction: 'fix_account_or_api'
      });
    } else if (cdMs > 0) {
      const cdMin = Math.ceil(cdMs / 60000);
      const formatted = formatCompactAiError(acc.stats?.lastError || '', cliOrServiceLabel, { cooldownMin: cdMin });
      issues.push({
        code: 'account_error',
        severity: 'error',
        kind: 'quota',
        message: formatted.shortText,
        detail: formatted.fullText || `Tài khoản đang trong thời gian chờ hồi quota (${cdMin} phút).`,
        fixAction: 'fix_account_or_api'
      });
    } else if (acc.stats?.lastError && !isMissingCliBinaryError(acc.stats.lastError)) {
      const formatted = formatCompactAiError(acc.stats.lastError, cliOrServiceLabel);
      issues.push({
        code: 'account_error',
        severity: 'error',
        kind: formatted.kind,
        message: formatted.shortText,
        detail: formatted.fullText,
        fixAction: 'fix_account_or_api'
      });
    }

    if (acc.lastConnectionTest?.overallStatus === 'error') {
      const connDetail = acc.lastConnectionTest.summary || 'Kiểm tra kết nối Gmail/CLI thất bại.';
      const formattedConn = formatCompactAiError(connDetail, 'Kết nối Gmail');
      issues.push({
        code: 'connection_error',
        severity: 'warning',
        kind: formattedConn.kind,
        message: formattedConn.shortText,
        detail: connDetail,
        fixAction: 'test_connection'
      });
    }

    if (!acc.gmailAppPasswordEnc && !acc.hasGmailAppPassword) {
      issues.push({
        code: 'missing_app_pass',
        severity: 'warning',
        kind: 'warning',
        message: 'Thiếu App Pass OTP',
        detail: 'Chưa có Gmail App Password 16 ký tự để tự đọc OTP.',
        fixAction: 'setup_app_pass'
      });
    }
  }

  const nodeId = String(asgn?.nodeId || '').trim();
  const hasUsableApi = (Array.isArray(apiProviders) ? apiProviders : []).some((p) => {
    if (!p || p.enabled === false) return false;
    const assigned = String(p.assignedNodeId || '').trim();
    const matchesNode = !assigned || (nodeId && assigned === nodeId) || p.shareWithMesh !== false;
    if (!matchesNode) return false;
    return Boolean(p.apiKeyEnc || p.hasKey || p.provider === 'custom' || p.provider === 'strata');
  });
  if (!hasUsableApi) {
    issues.push({
      code: 'missing_api_token',
      severity: 'warning',
      kind: 'warning',
      message: 'Thiếu API Token / FreeLLMAPI',
      detail: 'Chưa có API Token / FreeLLMAPI nào sẵn sàng dùng chung cho máy này.',
      fixAction: 'provision_api'
    });
  }

  const status = issues.some((i) => i.severity === 'error')
    ? 'error'
    : (issues.length > 0 ? 'warning' : 'ok');
  return { status, issues };
}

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
const RATE_LIMIT_RE = /(429|rate[ _-]?limit|too[ _-]?many[ _-]?requests|resource[ _-]?exhausted|quota(?:[ _-]?(?:exceeded|limit|reached|exhausted|depleted|full))?|out of quota|usage[ _-]?limit|credit balance|insufficient[ _-]?quota|limit reached|hit your limit|reached (?:your |the )?limit|(?:daily|weekly|hourly|5-hour|session|window|message|usage|spend|monthly)[ _-]?(?:limit|cap|quota)|resets? (?:in|at)\b|at capacity|capacity[ _-]?exhausted|service[ _-]?unavailable|overloaded|exhausted|billing|try again in|token limit|out of credits|exceeded your current quota|hết quota|hết hạn mức|chạm giới hạn|đang cooldown|không có phần mềm cli|thất bại hoặc hết hạn mức)/i;

export function isRateLimitError(text) {
  return RATE_LIMIT_RE.test(String(text || ''));
}

const CLI_COMPACT_LABELS = {
  codex: 'Codex CLI',
  gemini: 'Gemini CLI',
  claude: 'Claude Code',
  agy: 'Antigravity',
  opencode: 'OpenCode',
  openclaw: 'OpenClaw',
  hermes: 'Hermes Agent'
};

const MISSING_CLI_BINARY_RE = /spawn\s+(\S+)\s+ENOENT|\bENOENT\b|command not found|not recognized as an internal or external command|chưa được cài đặt trên máy này/i;

export function isMissingCliBinaryError(text) {
  return MISSING_CLI_BINARY_RE.test(String(text || ''));
}

/**
 * Format verbose AI/CLI/API error messages into concise badges while keeping full raw details for hover tooltips.
 */
export function formatCompactAiError(rawError, serviceLabel = '', { cooldownMin = 0 } = {}) {
  const fullText = String(rawError || '').replace(/\s+/g, ' ').trim();
  const svc = String(serviceLabel || '').trim();
  const cdMin = Math.max(0, Number(cooldownMin) || 0);

  if (!fullText && cdMin <= 0) {
    return { kind: 'none', shortText: '', fullText: '', isQuota: false };
  }

  if (isMissingCliBinaryError(fullText)) {
    const mSpawn = fullText.match(/spawn\s+([^\s]+)\s+ENOENT/i) || fullText.match(/lệnh\s+"([^"]+)"/i) || fullText.match(/^([a-z0-9_-]+)\s+chưa được cài/i);
    const binRaw = mSpawn ? path.basename(String(mSpawn[1] || ''), '.cmd').replace(/\.exe$/i, '').toLowerCase() : '';
    const cliLabel = CLI_COMPACT_LABELS[binRaw] || (svc || (binRaw ? binRaw.toUpperCase() : 'CLI'));
    return {
      kind: 'not_installed',
      shortText: `${cliLabel} • Chưa cài CLI`,
      fullText: fullText || `${cliLabel} chưa được cài đặt hoặc không có trong PATH.`,
      isQuota: false
    };
  }

  if (isRateLimitError(fullText) || (cdMin > 0 && !/(401|403|unauthorized|invalid api key)/i.test(fullText))) {
    const suffix = cdMin > 0 ? ` (${cdMin}p)` : '';
    return {
      kind: 'quota',
      shortText: `${svc ? `${svc} • ` : ''}Hết quota${suffix}`,
      fullText: fullText || `${svc || 'Dịch vụ'} đang hết quota / cooldown${suffix}`,
      isQuota: true
    };
  }

  if (/\b(401|403)\b|unauthorized|invalid[_ ]?api[_ ]?key|authentication|forbidden|key.*?invalid|incorrect api key/i.test(fullText)) {
    return {
      kind: 'auth',
      shortText: `${svc ? `${svc} • ` : ''}Lỗi xác thực / Key`,
      fullText,
      isQuota: false
    };
  }

  if (/timed?\s*out|timeout|ETIMEDOUT|AbortError|quá thời gian/i.test(fullText)) {
    return {
      kind: 'timeout',
      shortText: `${svc ? `${svc} • ` : ''}Quá thời gian`,
      fullText,
      isQuota: false
    };
  }

  const prefix = svc ? `${svc}: ` : '';
  const maxBody = Math.max(24, 60 - prefix.length);
  const clipped = fullText.length > maxBody ? `${fullText.slice(0, maxBody - 1).trim()}…` : fullText;
  return {
    kind: 'error',
    shortText: `${prefix}${clipped}`,
    fullText,
    isQuota: false
  };
}

function getOrCreateVaultKey() {
  return getOrCreateVaultKeyFile(VAULT_KEY_PATH, ensureDataDir);
}

function encryptSecret(plain) {
  return encryptVaultSecret(String(plain || ''), VAULT_KEY_PATH, ensureDataDir);
}

function decryptSecret(stored) {
  return decryptVaultSecret(stored, VAULT_KEY_PATH);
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
  const safeProv = prov && typeof prov === 'object' ? prov : null;
  if (!safeProv) {
    return {
      level: 'low',
      badge: '🟢 An toàn (Nội bộ)',
      title: 'Endpoint không xác định',
      reasons: [],
      recommendation: ''
    };
  }
  const safeAllProviders = Array.isArray(allProviders)
    ? allProviders.filter((p) => p && typeof p === 'object')
    : [];
  const safeRotation = rotation && typeof rotation === 'object' ? rotation : {};
  const reasons = [];
  let level = 'low';
  const elevate = (next) => {
    const rank = { low: 0, medium: 1, high: 2 };
    if (rank[next] > rank[level]) level = next;
  };

  const provider = String(safeProv.provider || 'custom').toLowerCase();
  const baseUrl = String(safeProv.baseUrl || '').trim();
  const model = String(safeProv.model || '').toLowerCase();
  const rawKey = safeProv.apiKeyEnc ? decryptSecret(safeProv.apiKeyEnc) : String(safeProv.apiKey || '');
  const strategy = safeRotation.strategy || 'round-robin';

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

  const sameVendorList = safeAllProviders.filter((p) => {
    if (p.id === safeProv.id) return safeProv.enabled !== false;
    if (p.enabled === false) return false;
    if (provider === 'custom') {
      try { return new URL(p.baseUrl || '').hostname.toLowerCase() === hostKey; } catch { return false; }
    }
    return String(p.provider || '').toLowerCase() === provider;
  });
  const sameVendorEnabled = sameVendorList.length;
  const provNodeScope = String(safeProv.assignedNodeId || '').trim();
  const sameNodeSameVendor = sameVendorList.filter(
    (p) => String(p.assignedNodeId || '').trim() === provNodeScope
  ).length;
  const assignedNodeSet = new Set(sameVendorList.map((p) => String(p.assignedNodeId || '').trim()).filter(Boolean));
  const isStrictFreeProvider = provider === 'gemini' || provider === 'groq';
  const isTokenFriendlyProvider = [
    'kimi', 'grok', 'deepseek', 'qwen', 'zhipu', 'cerebras', 'fireworks',
    'together', 'mistral', 'perplexity', 'huggingface', 'openrouter', 'freellmapi',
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
    const looksOfficialKey = /^(sk-ant-|AIza|AQ\.|sk-proj-|gsk_)/i.test(rawKey);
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
  const safeAcc = acc && typeof acc === 'object' ? acc : null;
  if (!safeAcc) {
    return {
      level: 'low',
      sameEngineCount: 0,
      geminiOverlap: false,
      strictOverlaps: [],
      badge: '🟢 An toàn',
      title: 'Tài khoản không xác định',
      recommendation: ''
    };
  }
  const safeAllAccounts = Array.isArray(allAccounts)
    ? allAccounts.filter((a) => a && typeof a === 'object')
    : [];
  const reasons = [];
  let level = 'low';
  const elevate = (next) => {
    const rank = { low: 0, medium: 1, high: 2 };
    if (rank[next] > rank[level]) level = next;
  };

  const engine = String(safeAcc.engine || 'all').toLowerCase();
  const platforms = normalizeAccountPlatforms(safeAcc);
  const hasApiKey = Boolean(safeAcc.apiKeyEnc ? decryptSecret(safeAcc.apiKeyEnc) : safeAcc.apiKey);
  const isOAuthSub = !hasApiKey;
  const geminiEnabledOnThis = Boolean(platforms.gemini);

  // Count how many OTHER enabled accounts ALSO have Gemini active simultaneously!
  const geminiActiveCount = safeAllAccounts.filter((a) => {
    const enabled = a.id === safeAcc.id ? safeAcc.enabled !== false : a.enabled !== false;
    if (!enabled) return false;
    const p = normalizeAccountPlatforms(a);
    return Boolean(p.gemini);
  }).length;

  // Count active accounts sharing the exact same strict vendor (claude/codex/agy)
  const strictOverlaps = [];
  for (const strictEng of ['gemini', 'claude', 'codex', 'agy']) {
    if (!platforms[strictEng]) continue;
    const cnt = safeAllAccounts.filter((a) => {
      const enabled = a.id === safeAcc.id ? safeAcc.enabled !== false : a.enabled !== false;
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
      freeLlmApiOrder: [
        'google', 'nvidia', 'openrouter', 'cloudflare', 'cohere',
        'zhipu', 'alibaba', 'onomeo', 'iteracompute', 'fireworks', 'keyless'
      ],
      cooldownMinutes: 30,
      safeAntiBan: true,
      autoDisableDuplicateGemini: true,
      autoSwitchByQuota: true,
      preferExternalApiOverLocal: false,
      fallbackToExternalApi: true,
      fallbackToLocalAi: true,
      autoEscalateLocalToApi: true,
      rotateWithWebAi: true,
      rrApiCursor: 0,
      rrCliCursor: 0,
      rrWebAiCursor: 0,
      rrAccountCursors: {},
      rrBucketCursors: {}
    },
    workerPolicy: { ...DEFAULT_WORKER_POLICY },
    nodeAssignments: {},
    cliModelPools: cloneDefaultCliModelPools(),
    activeLocalLease: null,
    apiProviders: [],
    webAiChannels: [],
    cliAccounts: [],
    rotationLog: []
  };
}

export function computeCliQuotaGraph({
  cliAccounts = [],
  apiProviders = [],
  webAiChannels = [],
  nodes = [],
  ecosystemState = null,
  nowMs = Date.now()
} = {}) {
  const CLI_META = [
    { id: 'agy', label: 'Antigravity (agy)', icon: '🚀' },
    { id: 'opencode', label: 'OpenCode', icon: '⚡' },
    { id: 'claude', label: 'Claude Code', icon: '🟠' },
    { id: 'codex', label: 'Codex CLI', icon: '🟢' },
    { id: 'gemini', label: 'Gemini CLI', icon: '💎' },
    { id: 'openclaw', label: 'OpenClaw', icon: '🦞' },
    { id: 'hermes', label: 'Hermes Agent', icon: '🪽' }
  ];

  const onlineNodes = (Array.isArray(nodes) ? nodes : []).filter((n) => n && n.online);
  const desktopNodes = onlineNodes.filter((n) => n.platform !== 'android' && n.deviceType !== 'mobile');
  const ollamaNodes = desktopNodes
    .filter((n) => Boolean(n.ollama?.available) && ((n.ollama?.models?.length || 0) > 0 || Boolean(n.activeModel)))
    .map((n) => ({
      nodeId: n.nodeId,
      nodeName: n.nodeName || n.nodeId,
      model: n.activeModel || n.ollama?.loadedModels?.[0]?.name || n.ollama?.models?.[0]?.name || '',
      vramGb: Number(n.gpu?.vramGb || 0),
      busy: Boolean(n.busy)
    }));

  const strataNodes = desktopNodes
    .filter((n) => Boolean(n.strata?.available))
    .map((n) => ({
      nodeId: n.nodeId,
      nodeName: n.nodeName || n.nodeId,
      model: n.strata?.activeModel || n.strata?.models?.[0]?.name || 'auto',
      latencyMs: Number(n.strata?.latencyMs || 0)
    }));

  const ecoBuiltins = new Map((ecosystemState?.builtins || []).map((b) => [String(b.id || '').toLowerCase(), b]));
  const items = [];

  // 1. Local AI (Ollama GPU) — always unlimited & 0-token cost when online
  items.push({
    id: 'local-ai',
    kind: 'local',
    label: 'Local AI (Ollama GPU)',
    icon: '🖥️',
    installed: ollamaNodes.length > 0,
    installedNodes: ollamaNodes.map((n) => ({ nodeId: n.nodeId, nodeName: n.nodeName, detail: n.model })),
    accountCount: ollamaNodes.length,
    activeAccountCount: ollamaNodes.length,
    cooldownAccountCount: 0,
    minCooldownSecLeft: 0,
    dailyLimitTokens: 0,
    usedTokensToday: 0,
    remainingTokens: 0,
    remainingPct: ollamaNodes.length > 0 ? 100 : 0,
    unlimited: true,
    estimated: false,
    status: ollamaNodes.length > 0 ? 'healthy' : 'not_installed',
    recommendedForAi: ollamaNodes.length > 0,
    allocationScore: ollamaNodes.length > 0 ? 95 : 0,
    detail: ollamaNodes.length > 0
      ? `${ollamaNodes.length} máy GPU sẵn sàng (${ollamaNodes.map((n) => `${n.nodeName}${n.model ? `: ${n.model}` : ''}`).join(', ')})`
      : 'Chưa có máy nào bật Ollama Local AI'
  });

  if (strataNodes.length > 0) {
    items.push({
      id: 'strata',
      kind: 'local',
      label: 'Strata AI (:11435)',
      icon: '⚡',
      installed: true,
      installedNodes: strataNodes.map((n) => ({ nodeId: n.nodeId, nodeName: n.nodeName, detail: n.model })),
      accountCount: strataNodes.length,
      activeAccountCount: strataNodes.length,
      cooldownAccountCount: 0,
      minCooldownSecLeft: 0,
      dailyLimitTokens: 0,
      usedTokensToday: 0,
      remainingTokens: 0,
      remainingPct: 100,
      unlimited: true,
      estimated: false,
      status: 'healthy',
      recommendedForAi: true,
      allocationScore: 94,
      detail: `${strataNodes.length} máy chạy Strata (${strataNodes.map((n) => `${n.nodeName}${n.latencyMs ? ` • ${n.latencyMs}ms` : ''}`).join(', ')})`
    });
  }

  // 2. Tracked AI CLIs (Antigravity, OpenCode, Claude, Codex, Gemini, OpenClaw, Hermes)
  const enabledCliAccounts = (Array.isArray(cliAccounts) ? cliAccounts : []).filter((a) => a && a.enabled !== false);
  for (const meta of CLI_META) {
    const installedOnNodes = [];
    for (const n of desktopNodes) {
      const ag = n.agents?.[meta.id];
      const inClis = Array.isArray(n.clis) && n.clis.some((c) => String(c || '').toLowerCase() === meta.id);
      if (ag?.available || inClis) {
        installedOnNodes.push({ nodeId: n.nodeId, nodeName: n.nodeName || n.nodeId, version: ag?.version || 'installed' });
      }
    }
    const eco = ecoBuiltins.get(meta.id);
    if (installedOnNodes.length === 0 && (eco?.installed || eco?.running || eco?.gatewayOnline)) {
      installedOnNodes.push({ nodeId: 'local', nodeName: 'Hub', version: eco.running ? 'running' : 'installed' });
    }

    const matchedAccs = enabledCliAccounts.filter((a) => {
      if (String(a.engine || '').toLowerCase() === meta.id) return true;
      const plats = a.platforms || normalizeAccountPlatforms(a);
      return Boolean(plats[meta.id]);
    });

    const installed = installedOnNodes.length > 0;
    let remainingPct = 0;
    let dailyLimitTokens = 0;
    let usedTokensToday = 0;
    let remainingTokens = 0;
    let cooldownCount = 0;
    let minCooldownSecLeft = 0;
    let estimated = false;

    if (matchedAccs.length > 0) {
      for (const acc of matchedAccs) {
        const q = acc.quota || normalizeQuota(acc);
        const cooldownMs = acc.stats?.cooldownUntil
          ? Math.max(0, new Date(acc.stats.cooldownUntil).getTime() - nowMs)
          : (Number(acc.cooldownSecLeft) > 0 ? Number(acc.cooldownSecLeft) * 1000 : 0);
        const inCooldown = Boolean(acc.inCooldown || cooldownMs > 0);
        const limit = Math.max(1000, Number(q.dailyLimitTokens) || 50000);
        const used = Math.max(0, Number(q.usedTokensToday) || 0);
        const pct = inCooldown ? 0 : Math.max(0, Math.min(100, Number(q.remainingPct ?? 100)));
        const rem = inCooldown ? 0 : Math.round((limit * pct) / 100);
        dailyLimitTokens += limit;
        usedTokensToday += Math.min(limit, used);
        remainingTokens += rem;
        if (inCooldown) {
          cooldownCount++;
          const secLeft = Math.ceil(cooldownMs / 1000);
          if (secLeft > 0 && (minCooldownSecLeft === 0 || secLeft < minCooldownSecLeft)) {
            minCooldownSecLeft = secLeft;
          }
        }
      }
      remainingPct = dailyLimitTokens > 0 ? Math.max(0, Math.min(100, Math.round((remainingTokens / dailyLimitTokens) * 100))) : 0;
    } else if (installed) {
      remainingPct = 100;
      estimated = true;
    }

    const activeAccountCount = Math.max(0, matchedAccs.length - cooldownCount);
    let status = 'not_installed';
    if (installed || matchedAccs.length > 0) {
      if ((matchedAccs.length > 0 && activeAccountCount === 0) || remainingPct < 15) status = 'exhausted';
      else if (remainingPct < 50) status = 'low';
      else status = 'healthy';
    }

    const recommendedForAi = installed && status !== 'exhausted';
    const allocationScore = !installed || status === 'exhausted'
      ? 0
      : Math.round(remainingPct * 0.8 + (matchedAccs.length > 0 ? 15 : 8) + Math.min(10, installedOnNodes.length * 4));

    const detailParts = [];
    if (installed) {
      detailParts.push(`Đã cài trên ${installedOnNodes.map((x) => x.nodeName).join(', ')}`);
    } else {
      detailParts.push('Chưa cài CLI trên máy online');
    }
    if (matchedAccs.length > 0) {
      detailParts.push(`${activeAccountCount}/${matchedAccs.length} TK sẵn sàng`);
      if (cooldownCount > 0 && minCooldownSecLeft > 0) {
        detailParts.push(`hồi sau ~${Math.ceil(minCooldownSecLeft / 60)}p`);
      }
    } else if (installed) {
      detailParts.push('Phiên mặc định (chưa gắn TK xoay vòng)');
    }

    items.push({
      id: meta.id,
      kind: 'cli',
      label: meta.label,
      icon: meta.icon,
      installed,
      installedNodes: installedOnNodes,
      accountCount: matchedAccs.length,
      activeAccountCount,
      cooldownAccountCount: cooldownCount,
      minCooldownSecLeft,
      dailyLimitTokens,
      usedTokensToday,
      remainingTokens,
      remainingPct,
      unlimited: false,
      estimated,
      status,
      recommendedForAi,
      allocationScore,
      detail: detailParts.join(' • ')
    });
  }

  // 3. NOD AI Desktop
  const nodEco = ecoBuiltins.get('nod');
  const nodInstalled = Boolean(nodEco?.installed || nodEco?.running);
  items.push({
    id: 'nod',
    kind: 'app',
    label: 'NOD AI Desktop',
    icon: '🧠',
    installed: nodInstalled,
    installedNodes: nodInstalled ? [{ nodeId: 'local', nodeName: 'Hub', version: nodEco?.running ? 'running' : 'installed' }] : [],
    accountCount: nodInstalled ? 1 : 0,
    activeAccountCount: nodInstalled ? 1 : 0,
    cooldownAccountCount: 0,
    minCooldownSecLeft: 0,
    dailyLimitTokens: 0,
    usedTokensToday: 0,
    remainingTokens: 0,
    remainingPct: nodInstalled ? 100 : 0,
    unlimited: true,
    estimated: false,
    status: nodInstalled ? 'healthy' : 'not_installed',
    recommendedForAi: nodInstalled,
    allocationScore: nodInstalled ? 85 : 0,
    detail: nodInstalled ? (nodEco?.running ? 'Đang chạy trên máy chủ' : 'Đã cài sẵn (không giới hạn token cục bộ)') : 'Chưa phát hiện NOD Desktop'
  });

  // 4. External API Pool aggregate
  const enabledApis = (Array.isArray(apiProviders) ? apiProviders : []).filter((p) => p && p.enabled !== false && (p.hasKey || p.apiKeyEnc || p.provider === 'custom' || p.provider === 'strata'));
  let apiActive = 0;
  let apiCooldown = 0;
  let apiMinCd = 0;
  for (const p of enabledApis) {
    const cdMs = p.stats?.cooldownUntil ? Math.max(0, new Date(p.stats.cooldownUntil).getTime() - nowMs) : (Number(p.cooldownSecLeft) > 0 ? Number(p.cooldownSecLeft) * 1000 : 0);
    if (p.inCooldown || cdMs > 0) {
      apiCooldown++;
      const sec = Math.ceil(cdMs / 1000);
      if (sec > 0 && (apiMinCd === 0 || sec < apiMinCd)) apiMinCd = sec;
    } else {
      apiActive++;
    }
  }
  const apiPct = enabledApis.length > 0 ? Math.round((apiActive / enabledApis.length) * 100) : 0;
  const apiStatus = enabledApis.length === 0 ? 'not_installed' : (apiActive === 0 ? 'exhausted' : (apiPct < 50 ? 'low' : 'healthy'));
  items.push({
    id: 'external-api',
    kind: 'api',
    label: 'External API Pool',
    icon: '☁️',
    installed: enabledApis.length > 0,
    installedNodes: enabledApis.length > 0 ? [{ nodeId: '__external_api__', nodeName: 'Cloud Pool' }] : [],
    accountCount: enabledApis.length,
    activeAccountCount: apiActive,
    cooldownAccountCount: apiCooldown,
    minCooldownSecLeft: apiMinCd,
    dailyLimitTokens: 0,
    usedTokensToday: 0,
    remainingTokens: 0,
    remainingPct: apiPct,
    unlimited: false,
    estimated: true,
    status: apiStatus,
    recommendedForAi: apiActive > 0,
    allocationScore: apiActive > 0 ? Math.round(apiPct * 0.75 + Math.min(15, apiActive * 3)) : 0,
    detail: enabledApis.length > 0 ? `${apiActive}/${enabledApis.length} API Token sẵn sàng` : 'Chưa cấu hình External API Token'
  });

  // 5. Web AI Channels ("Bản Web": Gemini Web, AI Studio, ChatGPT Web, Claude Web...)
  const enabledWebChannels = (Array.isArray(webAiChannels) ? webAiChannels : []).filter((w) => w && w.enabled !== false);
  const verifiedWebCount = enabledWebChannels.filter((w) => Boolean(w.verified || w.bridgeEndpoint)).length;
  items.push({
    id: 'web-ai',
    kind: 'web',
    label: 'AI Bản Web (Gemini / ChatGPT / Claude)',
    icon: '🌐',
    installed: enabledWebChannels.length > 0,
    installedNodes: enabledWebChannels.map((w) => ({
      nodeId: w.assignedNodeId || 'local',
      nodeName: w.name || w.preset || 'Web AI',
      version: w.verified ? 'verified' : 'configured'
    })),
    accountCount: enabledWebChannels.length,
    activeAccountCount: enabledWebChannels.length,
    cooldownAccountCount: 0,
    minCooldownSecLeft: 0,
    dailyLimitTokens: 0,
    usedTokensToday: 0,
    remainingTokens: 0,
    remainingPct: enabledWebChannels.length > 0 ? 100 : 0,
    unlimited: true,
    estimated: true,
    status: enabledWebChannels.length > 0 ? 'healthy' : 'not_installed',
    recommendedForAi: enabledWebChannels.length > 0,
    allocationScore: enabledWebChannels.length > 0 ? 78 : 0,
    detail: enabledWebChannels.length > 0
      ? `${enabledWebChannels.length} kênh Web (${verifiedWebCount} đã xác minh): ${enabledWebChannels.slice(0, 3).map((w) => w.name).join(', ')}`
      : 'Chưa cấu hình kênh AI Bản Web (Gemini Web, ChatGPT, Claude Web...)'
  });

  // Sort: Local AI first, then CLIs by allocationScore desc, then apps/api/web
  const kindOrder = { local: 0, cli: 1, app: 2, api: 3, web: 4 };
  items.sort((a, b) => {
    const ka = kindOrder[a.kind] ?? 9;
    const kb = kindOrder[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    if (b.allocationScore !== a.allocationScore) return b.allocationScore - a.allocationScore;
    return b.remainingPct - a.remainingPct;
  });

  const cliItems = items.filter((x) => x.kind === 'cli');
  const bestCli = cliItems.find((x) => x.recommendedForAi) || null;
  const bestItem = items.find((x) => x.recommendedForAi) || null;

  return {
    generatedAt: new Date(nowMs).toISOString(),
    summary: {
      totalTracked: items.length,
      healthyCount: items.filter((x) => x.status === 'healthy').length,
      lowCount: items.filter((x) => x.status === 'low').length,
      exhaustedCount: items.filter((x) => x.status === 'exhausted').length,
      notInstalledCount: items.filter((x) => x.status === 'not_installed').length,
      localAiAvailable: ollamaNodes.length > 0,
      bestCliId: bestCli?.id || '',
      bestEngine: bestItem?.id || ''
    },
    items
  };
}

function parseProviderJson(rawText, res) {
  try {
    return JSON.parse(rawText);
  } catch {
    const ctype = res?.headers?.get?.('content-type') || 'không rõ loại';
    throw new Error(`Phản hồi không phải JSON (HTTP ${res?.status || '?'}, ${ctype}): ${String(rawText || '').slice(0, 160)}`);
  }
}

export class AiPoolManager {
  constructor({ getExtraEnv = null, modelCatalog = null, vaultPath = '', cliProfilesDir = '', isTest = false, antiBanPacer = null } = {}) {
    this.getExtraEnv = getExtraEnv;
    this.modelCatalog = modelCatalog;
    this.isTest = Boolean(isTest);
    // Tests and secondary instances must be able to point at an isolated vault.
    // Ignoring vaultPath used to send every test write into the real user vault.
    this.vaultPath = vaultPath ? path.resolve(String(vaultPath)) : VAULT_PATH;
    this.cliProfilesDir = cliProfilesDir ? path.resolve(String(cliProfilesDir)) : CLI_PROFILES_DIR;
    if (this.vaultPath !== VAULT_PATH) {
      try { fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true, mode: 0o700 }); } catch {}
    }
    if (this.cliProfilesDir !== CLI_PROFILES_DIR) {
      try { fs.mkdirSync(this.cliProfilesDir, { recursive: true, mode: 0o700 }); } catch {}
    }
    this.vault = this.load();
    const rotation = this.vault.rotation || {};
    const configured = Number(rotation.maxConcurrentApiCalls);
    const envValue = Number(process.env.TUNLINK_AI_MAX_CONCURRENCY);
    const limit = Number.isFinite(envValue) && envValue > 0
      ? envValue
      : (Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_API_MAX_CONCURRENCY);
    this.apiCallSlotTimeoutMs = Math.max(5000, Math.min(300000, Number(rotation.apiSlotTimeoutMs) || 120000));
    this.breakers = getSharedCircuitBreakers();
    this.telemetry = getSharedTelemetry();
    this.antiBanPacer = antiBanPacer || new ExternalApiAntiBanPacer();
    // Zero-leak slot manager: idempotent release + periodic reclaim of slots whose
    // worker died without calling release().
    this.apiCallSlots = new ZeroLeakSlotManager({
      limit,
      name: 'external-api',
      leaseTimeoutMs: this.apiCallSlotTimeoutMs + 120000,
      orphanSweepIntervalMs: 20000,
      onOrphan: (info) => {
        try {
          this.recordLog({
            kind: 'slot',
            engine: 'external-api',
            target: info.id,
            status: 'orphan',
            message: `Thu hồi slot mồ côi của "${info.owner || '?'}" sau ${Math.round(info.ageMs / 1000)}s`
          });
        } catch {}
      }
    });
    this.responseCache = new ResponseCache({
      maxEntries: 500,
      ttlMs: 5 * 60 * 1000,
      persistPath: this.isTest ? null : path.join(path.dirname(this.vaultPath), 'response-cache.json')
    });
    this.dynamicSlots = new DynamicSlotQueue({
      limit,
      name: 'ai-pool-dynamic',
      leaseTimeoutMs: this.apiCallSlotTimeoutMs + 120000,
      orphanSweepIntervalMs: 20000
    });
  }

  setModelCatalog(catalog) {
    this.modelCatalog = catalog || null;
  }

  getDecryptedApiProvidersForProbe() {
    return (this.vault.apiProviders || [])
      .filter((p) => p && p.enabled !== false)
      .map((p) => ({
        id: p.id,
        provider: p.provider || 'custom',
        label: p.label || p.provider || 'API',
        protocol: p.protocol || 'openai',
        baseUrl: p.baseUrl || '',
        model: p.model || '',
        assignedNodeId: p.assignedNodeId || '',
        accountEmail: p.accountEmail || '',
        apiKey: decryptSecret(p.apiKeyEnc) || ''
      }))
      .filter((p) => p.apiKey && p.baseUrl);
  }

  applyDiscoveredCliModels({ engine, models = [], tiers = null, deprecated = [], nodeId = '', accountKey = '', accountEmail = '' } = {}) {
    const eng = String(engine || '').trim().toLowerCase();
    if (!SUPPORTED_CLI_ENGINES.includes(eng)) return null;
    const cleanModels = [...new Set((models || []).map((m) => String(m || '').trim()).filter(Boolean))];
    const cleanDep = [...new Set((deprecated || []).map((m) => String(m || '').trim()).filter(Boolean))];

    if (!this.vault.accountCliModels || typeof this.vault.accountCliModels !== 'object') {
      this.vault.accountCliModels = {};
    }
    const accScope = `${String(nodeId || 'any').trim()}::${eng}::${String(accountEmail || accountKey || 'default').trim().toLowerCase()}`;
    if (cleanModels.length > 0 || cleanDep.length > 0) {
      const prevAcc = this.vault.accountCliModels[accScope] || { models: [], deprecated: [] };
      const mergedDep = [...new Set([...(prevAcc.deprecated || []), ...cleanDep])].filter((m) => !cleanModels.includes(m));
      this.vault.accountCliModels[accScope] = {
        models: cleanModels.length > 0 ? cleanModels : (prevAcc.models || []).filter((m) => !mergedDep.includes(m)),
        tiers: tiers || prevAcc.tiers || null,
        deprecated: mergedDep,
        updatedAt: new Date().toISOString()
      };
    }

    if (!this.vault.cliModelPools || typeof this.vault.cliModelPools !== 'object') {
      this.vault.cliModelPools = cloneDefaultCliModelPools();
    }
    const prev = normalizeCliModelPool(eng, this.vault.cliModelPools[eng]);
    const depSet = new Set([...(prev.deprecated || []), ...cleanDep]);
    for (const m of cleanModels) depSet.delete(m);

    if (cleanModels.length > 0) {
      const next = normalizeCliModelPool(eng, {
        ...prev,
        models: cleanModels,
        saver: tiers?.saver || cleanModels[cleanModels.length - 1] || cleanModels[0],
        fast: tiers?.fast || cleanModels[0],
        coding: tiers?.coding || cleanModels[0],
        reasoning: tiers?.reasoning || cleanModels[0]
      });
      next.deprecated = [...depSet];
      this.vault.cliModelPools[eng] = next;
    } else if (cleanDep.length > 0) {
      const filtered = (prev.models || []).filter((m) => !depSet.has(m));
      const next = normalizeCliModelPool(eng, {
        ...prev,
        models: filtered.length > 0 ? filtered : prev.models,
        saver: depSet.has(prev.saver) ? (filtered[0] || '') : prev.saver,
        fast: depSet.has(prev.fast) ? (filtered[0] || '') : prev.fast,
        coding: depSet.has(prev.coding) ? (filtered[0] || '') : prev.coding,
        reasoning: depSet.has(prev.reasoning) ? (filtered[0] || '') : prev.reasoning
      });
      next.deprecated = [...depSet];
      this.vault.cliModelPools[eng] = next;
    }
    this.save();
    return this.vault.cliModelPools[eng];
  }

  load() {
    if (this.vaultPath === VAULT_PATH) ensureDataDir();
    if (!fs.existsSync(this.cliProfilesDir)) {
      fs.mkdirSync(this.cliProfilesDir, { recursive: true });
    }
    if (!fs.existsSync(this.vaultPath)) {
      const init = defaultVaultState();
      this.save(init);
      return init;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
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
          rrBucketCursors: { ...(raw.rotation?.rrBucketCursors || {}) },
          freeLlmApiOrder: Array.isArray(raw.rotation?.freeLlmApiOrder) && raw.rotation.freeLlmApiOrder.length > 0
            ? raw.rotation.freeLlmApiOrder.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
            : [...base.rotation.freeLlmApiOrder]
        },
        workerPolicy: normalizeWorkerPolicy(raw.workerPolicy || {}),
        nodeAssignments,
        cliModelPools: mergedPools,
        accountCliModels: raw.accountCliModels && typeof raw.accountCliModels === 'object' ? raw.accountCliModels : {},
        activeLocalLease: raw.activeLocalLease && typeof raw.activeLocalLease === 'object' ? raw.activeLocalLease : null,
        apiProviders: Array.isArray(raw.apiProviders) ? raw.apiProviders : [],
        webAiChannels: Array.isArray(raw.webAiChannels) ? raw.webAiChannels : [],
        cliAccounts: (Array.isArray(raw.cliAccounts) ? raw.cliAccounts : []).map((a) => {
          if (a?.stats?.lastError && isMissingCliBinaryError(a.stats.lastError)) {
            return { ...a, stats: { ...a.stats, lastError: null } };
          }
          return a;
        }),
        rotationLog: Array.isArray(raw.rotationLog) ? raw.rotationLog : []
      };
    } catch (err) {
      // Keep the damaged vault instead of silently overwriting every encrypted key
      // on the next save(). Mirrors config.mjs corrupt-file backup behaviour.
      try {
        fs.copyFileSync(this.vaultPath, `${this.vaultPath}.corrupt-${Date.now()}.bak`);
      } catch {}
      // Attempt recovery from rolling last-good snapshot before resetting to defaults.
      const lastGoodPath = `${this.vaultPath}.last-good.bak`;
      try {
        if (fs.existsSync(lastGoodPath)) {
          const recRaw = fs.readFileSync(lastGoodPath, 'utf8').replace(/^\uFEFF/, '');
          const rec = JSON.parse(recRaw);
          if (rec && typeof rec === 'object') {
            safeAtomicWriteJsonFile(this.vaultPath, JSON.stringify(rec, null, 2), { mode: 0o600 });
            console.warn(`[AI Pool] Đã khôi phục vault từ ${lastGoodPath}.`);
            return { ...defaultVaultState(), ...rec };
          }
        }
      } catch {}
      try {
        console.warn(`[AI Pool] Không đọc được vault (${err.message}); đã sao lưu bản hỏng và dùng cấu hình mặc định.`);
      } catch {}
      return defaultVaultState();
    }
  }

  save(nextVault = this.vault) {
    if (this.vaultPath === VAULT_PATH) ensureDataDir();
    const payload = JSON.stringify(nextVault, null, 2);
    const lastGoodPath = `${this.vaultPath}.last-good.bak`;
    const nextItemCount = (nextVault?.apiProviders?.length || 0) + (nextVault?.cliAccounts?.length || 0) + (nextVault?.webAiChannels?.length || 0);
    try {
      safeAtomicWriteJsonFile(this.vaultPath, payload, {
        mode: 0o600,
        lastGoodPath,
        shouldUpdateLastGood: (bakPath) => {
          if (nextItemCount > 0 || !fs.existsSync(bakPath)) return true;
          try {
            const prev = JSON.parse(fs.readFileSync(bakPath, 'utf8'));
            const prevCount = (prev?.apiProviders?.length || 0) + (prev?.cliAccounts?.length || 0) + (prev?.webAiChannels?.length || 0);
            return prevCount === 0;
          } catch {
            return true;
          }
        }
      });
    } catch (err) {
      console.error(`[AI Pool] Lưu vault thất bại (giữ nguyên bản cũ): ${err?.message || err}`);
    }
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
      else if (Boolean(plain) || provKey === 'custom' || provKey === 'strata') grp.active += 1;
      if (assignedNodeId && !grp.assignedNodes.includes(assignedNodeId)) {
        grp.assignedNodes.push(assignedNodeId);
      }

      const extractedEmail = String(p.accountEmail || '').trim()
        || (String(p.name || '').match(/\(([^()\s]+@[^()\s]+)\)/)?.[1] || '');
      return {
        id: p.id,
        name: p.name,
        provider: p.provider,
        protocol: p.protocol || API_PROVIDER_PRESETS[p.provider]?.protocol || 'openai',
        baseUrl: p.baseUrl,
        model: p.model,
        accountEmail: extractedEmail,
        addedByNodeId: String(p.addedByNodeId || '').trim(),
        addedByNodeName: String(p.addedByNodeName || '').trim(),
        portalUrl: String(p.portalUrl || API_PROVIDER_PRESETS[p.provider]?.portalUrl || '').trim(),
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
        verified: Boolean((p.stats?.success || 0) > 0 && !p.stats?.lastError),
        avgLatencyMs: Number(p.stats?.avgLatencyMs || 0) || null,
        tokensPerSec: Number(p.stats?.tokensPerSec || 0) || null,
        risk,
        stats: p.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 }
      };
    });

    const webAiChannels = (this.vault.webAiChannels || []).map((w) => {
      const presetMeta = WEB_AI_PRESETS[w.preset] || WEB_AI_PRESETS['custom-web'];
      const hasBridgeKey = Boolean(w.bridgeApiKeyEnc ? decryptSecret(w.bridgeApiKeyEnc) : '');
      return {
        id: w.id,
        preset: w.preset || 'custom-web',
        icon: w.icon || presetMeta.icon || '🌐',
        name: w.name || presetMeta.label || 'Web AI',
        url: w.url || presetMeta.url || '',
        provider: w.provider || presetMeta.provider || 'custom',
        bridgeEndpoint: w.bridgeEndpoint || '',
        bridgeModel: w.bridgeModel || '',
        hasBridge: Boolean(w.bridgeEndpoint),
        hasBridgeKey,
        linkedAccountId: w.linkedAccountId || '',
        assignedNodeId: w.assignedNodeId || '',
        notes: w.notes || '',
        priority: w.priority ?? 10,
        enabled: w.enabled !== false,
        shareWithMesh: w.shareWithMesh !== false,
        verified: Boolean(w.verified),
        lastTestedAt: w.lastTestedAt || null,
        lastStatus: w.lastStatus || '',
        stats: w.stats || { runs: 0, success: 0, errors: 0, lastUsedAt: null, lastError: null }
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
        hasGmailAppPassword: Boolean(a.gmailAppPasswordEnc),
        imapHost: a.imapHost || 'imap.gmail.com',
        imapPort: Number(a.imapPort || 993),
        allowAiOtpRead: a.allowAiOtpRead !== false,
        autoSyncToDevices: a.autoSyncToDevices !== false,
        syncedFromHub: Boolean(a.syncedFromHub),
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
        lastConnectionTest: a.lastConnectionTest || null,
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

    const nodeAssignments = this.getWorkerAssignmentsList();
    const nodeAssignmentsMap = Object.fromEntries(nodeAssignments.map((item) => [item.nodeId, { ...item }]));

    return {
      presets: API_PROVIDER_PRESETS,
      webAiPresets: WEB_AI_PRESETS,
      supportedClis: SUPPORTED_CLI_ENGINES,
      rotation: this.vault.rotation,
      workerPolicy: { ...(this.vault.workerPolicy || DEFAULT_WORKER_POLICY) },
      nodeAssignments,
      nodeAssignmentsMap,
      cliModelPools: this.vault.cliModelPools,
      cliModelDefaults: CLI_MODEL_DEFAULTS,
      activeLocalLease: this.vault.activeLocalLease ? { ...this.vault.activeLocalLease } : null,
      providerGroups: Object.values(providerGroups),
      providerGroupsMap: providerGroups,
      apiProviders,
      webAiChannels,
      cliAccounts,
      highRiskCount,
      sharedApiCount: apiProviders.filter((p) => p.enabled && p.shareWithMesh && p.hasKey).length,
      activeApiCount: apiProviders.filter((p) => p.enabled && p.hasKey && !p.inCooldown).length,
      activeWebAiCount: webAiChannels.filter((w) => w.enabled).length,
      verifiedWebAiCount: webAiChannels.filter((w) => w.enabled && w.verified).length,
      activeAccountCount: cliAccounts.filter((a) => a.enabled && !a.inCooldown).length,
      circuitBreakers: this.breakers.snapshot(),
      telemetry: this.telemetry.snapshot({ limit: 30 }),
      apiSlots: this.apiCallSlots.snapshot(),
      rotationLog: this.vault.rotationLog.slice(0, 30)
    };
  }

  buildCliQuotaGraph({ nodes = [], ecosystemState = null } = {}) {
    const pub = this.getPublicState();
    return computeCliQuotaGraph({
      cliAccounts: pub.cliAccounts,
      apiProviders: pub.apiProviders,
      webAiChannels: pub.webAiChannels,
      nodes,
      ecosystemState
    });
  }

  getQuotaSummaryForAiPrompt({ nodes = [], ecosystemState = null } = {}) {
    const graph = this.buildCliQuotaGraph({ nodes, ecosystemState });
    const lines = [
      '=== BẢNG QUOTA CLI & NGUỒN AI HIỆN TẠI (Bắt buộc kiểm tra trước khi phân bổ việc) ==='
    ];
    for (const item of graph.items) {
      if (!item.installed && item.kind !== 'local') continue;
      const pctText = item.unlimited ? '∞ (Không giới hạn)' : `${item.remainingPct}%`;
      const warn = item.status === 'exhausted' ? ' [⛔ HẾT QUOTA / COOLDOWN — TRÁNH DÙNG]' : (item.status === 'low' ? ' [⚠️ SẮP HẾT]' : ' [✅ SẴN SÀNG]');
      lines.push(`- ${item.id} (${item.label}): ${pctText}${warn} — ${item.detail}`);
    }
    if (graph.summary.bestCliId) {
      lines.push(`-> CLI còn nhiều quota nhất: "${graph.summary.bestCliId}". Nếu Local GPU đang rảnh, ưu tiên engine="local-ai" trước cho tác vụ phân tích/code cục bộ/daily task.`);
    }
    return lines.join('\n');
  }

  async probeAllCliQuotas() {
    const enabled = (this.vault.cliAccounts || []).filter((a) => a && a.enabled !== false);
    const probed = [];
    for (const acc of enabled) {
      try {
        const res = await Promise.race([
          this.probeAccountTierAndQuota(acc.id),
          new Promise((resolve) => setTimeout(() => resolve(null), 5000))
        ]);
        if (res?.ok) probed.push(acc.id);
      } catch {}
    }
    return { ok: true, probedCount: probed.length };
  }

  getMeshSummary() {
    const now = Date.now();
    const sharedProviders = this.vault.apiProviders.filter((p) => {
      const cooldownMs = p.stats?.cooldownUntil ? new Date(p.stats.cooldownUntil).getTime() - now : 0;
      return p.enabled !== false && p.shareWithMesh !== false && (Boolean(decryptSecret(p.apiKeyEnc)) || p.provider === 'strata') && cooldownMs <= 0;
    });
    const activeProviders = this.vault.apiProviders.filter((p) => {
      const cooldownMs = p.stats?.cooldownUntil ? new Date(p.stats.cooldownUntil).getTime() - now : 0;
      return p.enabled !== false && (Boolean(decryptSecret(p.apiKeyEnc)) || p.provider === 'custom' || p.provider === 'strata') && cooldownMs <= 0;
    });
    const activeAccounts = this.vault.cliAccounts.filter((a) => {
      const cooldownMs = a.stats?.cooldownUntil ? new Date(a.stats.cooldownUntil).getTime() - now : 0;
      return a.enabled !== false && cooldownMs <= 0;
    });
    const activeWebChannels = (this.vault.webAiChannels || []).filter((w) => w && w.enabled !== false);
    return {
      sharedApiCount: sharedProviders.length,
      activeApiCount: activeProviders.length,
      models: sharedProviders.map((p) => `${p.name} (${p.model})`).slice(0, 6),
      configuredApis: this.vault.apiProviders
        .filter((p) => p && p.enabled !== false)
        .slice(0, 10)
        .map((p) => {
          const cdMs = p.stats?.cooldownUntil ? Math.max(0, new Date(p.stats.cooldownUntil).getTime() - now) : 0;
          return {
            id: p.id,
            name: p.name,
            provider: p.provider,
            model: p.model,
            assignedNodeId: p.assignedNodeId || '',
            enabled: p.enabled !== false,
            inCooldown: cdMs > 0,
            verified: Boolean((p.stats?.success || 0) > 0 && !p.stats?.lastError),
            shareWithMesh: p.shareWithMesh !== false
          };
        }),
      activeWebAiCount: activeWebChannels.length,
      webAiChannels: activeWebChannels.slice(0, 8).map((w) => ({
        id: w.id,
        preset: w.preset || 'custom-web',
        name: w.name,
        url: w.url,
        enabled: w.enabled !== false,
        verified: Boolean(w.verified),
        hasBridge: Boolean(w.bridgeEndpoint),
        assignedNodeId: w.assignedNodeId || ''
      })),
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
    const rawKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    let existing = payload.id ? this.vault.apiProviders.find((p) => p.id === payload.id) : null;
    if (!existing && !payload.id && rawKey) {
      existing = (this.vault.apiProviders || []).find(
        (p) => p && String(p.provider || '').toLowerCase() === providerType && decryptSecret(p.apiKeyEnc || '') === rawKey
      ) || null;
    }
    const id = existing?.id || payload.id || `api-${crypto.randomBytes(4).toString('hex')}`;

    const baseUrl = String(payload.baseUrl || existing?.baseUrl || preset.baseUrl || '').trim().replace(/\/+$/, '');
    const model = String(payload.model || existing?.model || preset.defaultModel || '').trim();
    const rawName = String(payload.name || '').trim();
    const name = rawName || existing?.name || `${preset.label} (${model || 'API'})`;
    if (!baseUrl) throw new Error('Thiếu Base URL của API.');
    if (!model) throw new Error('Thiếu tên Model cần gọi.');

    const prevKey = existing?.apiKeyEnc ? decryptSecret(existing.apiKeyEnc) : '';
    const apiKeyEnc = rawKey ? encryptSecret(rawKey) : (existing?.apiKeyEnc || '');
    if (!apiKeyEnc && providerType !== 'custom' && providerType !== 'strata' && providerType !== 'freellmapi') {
      throw new Error('Thiếu API Key.');
    }

    const accountEmail = payload.accountEmail !== undefined
      ? String(payload.accountEmail || '').trim()
      : String(existing?.accountEmail || '').trim();
    const addedByNodeId = payload.addedByNodeId !== undefined
      ? String(payload.addedByNodeId || '').trim()
      : String(existing?.addedByNodeId || '').trim();
    const addedByNodeName = payload.addedByNodeName !== undefined
      ? String(payload.addedByNodeName || '').trim()
      : String(existing?.addedByNodeName || '').trim();
    const portalUrl = payload.portalUrl !== undefined
      ? String(payload.portalUrl || '').trim()
      : String(existing?.portalUrl || preset.portalUrl || '').trim();

    const stats = existing?.stats
      ? { ...existing.stats }
      : { requests: 0, success: 0, errors: 0, estTokens: 0, lastUsedAt: null, cooldownUntil: null, lastError: null };
    const shouldClearErr = Boolean(
      existing && (
        (rawKey && rawKey !== prevKey) ||
        (payload.model && payload.model !== existing.model) ||
        (payload.baseUrl && payload.baseUrl !== existing.baseUrl) ||
        payload.enabled === true
      )
    );
    if (shouldClearErr) {
      stats.lastError = null;
      stats.cooldownUntil = null;
      try { this.breakers.success(apiProviderKey(id)); } catch {}
    }

    const record = {
      id,
      name,
      provider: providerType,
      protocol: payload.protocol || existing?.protocol || preset.protocol || 'openai',
      baseUrl,
      model,
      apiKeyEnc,
      accountEmail,
      addedByNodeId,
      addedByNodeName,
      portalUrl,
      assignedNodeId: payload.assignedNodeId !== undefined ? String(payload.assignedNodeId || '').trim() : String(existing?.assignedNodeId || '').trim(),
      notes: payload.notes !== undefined ? String(payload.notes || '').trim() : String(existing?.notes || '').trim(),
      priority: Math.max(1, Math.min(100, Number(payload.priority ?? existing?.priority ?? 10) || 10)),
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled : true),
      shareWithMesh: payload.shareWithMesh !== undefined ? Boolean(payload.shareWithMesh) : (existing ? existing.shareWithMesh : true),
      dailyLimit: Math.max(0, Number(payload.dailyLimit ?? existing?.dailyLimit ?? 0) || 0),
      stats
    };

    if (existing) {
      Object.assign(existing, record);
    } else {
      this.vault.apiProviders.push(record);
    }
    this.save();
    return this.getPublicState().apiProviders.find((p) => p.id === id);
  }

  getRevealedApiProviderKey(id) {
    const cleanId = String(id || '').trim();
    const p = (this.vault.apiProviders || []).find((x) => x && x.id === cleanId);
    if (!p) throw new Error('Không tìm thấy API Provider.');
    const extractedEmail = String(p.accountEmail || '').trim()
      || (String(p.name || '').match(/\(([^()\s]+@[^()\s]+)\)/)?.[1] || '');
    return {
      id: p.id,
      provider: p.provider,
      name: p.name,
      accountEmail: extractedEmail,
      baseUrl: p.baseUrl,
      model: p.model,
      apiKey: decryptSecret(p.apiKeyEnc || '')
    };
  }

  recordApiProviderProbeResult(id, { ok = false, error = '', durationMs = 0, model = '' } = {}) {
    const cleanId = String(id || '').trim();
    const p = (this.vault.apiProviders || []).find((x) => x && x.id === cleanId);
    if (!p) return null;
    p.stats = p.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 };
    p.stats.lastLatencyMs = Math.max(0, Number(durationMs) || 0);
    if (ok) {
      p.stats.lastError = null;
      p.stats.cooldownUntil = null;
      try { this.breakers.success(apiProviderKey(p.id)); } catch {}
      const nextModel = String(model || '').trim();
      if (nextModel && nextModel !== p.model) p.model = nextModel;
    } else {
      p.stats.lastError = String(error || 'Test ping lỗi').slice(0, 220);
      p.stats.errors = (p.stats.errors || 0) + 1;
    }
    this.save();
    return this.getPublicState().apiProviders.find((x) => x.id === p.id) || null;
  }

  /**
   * Auto-register or update an independent "Strata AI" provider entry in AI Pool
   * when local Strata (:11435) is detected running alongside Ollama (:11434).
   */
  syncStrataProvider(strataDetails, { nodeId = '', shareWithMesh = true, apiKey = '' } = {}) {
    if (!strataDetails || !strataDetails.available) return null;
    const providerId = 'prov-strata-local';
    const existing = this.vault.apiProviders.find((p) => p.id === providerId);
    const modelName = String(strataDetails.activeModel || strataDetails.models?.[0]?.name || existing?.model || 'auto').trim();
    const baseUrl = String(strataDetails.apiBaseUrl || `${strataDetails.baseUrl || 'http://127.0.0.1:11435'}/v1`).trim().replace(/\/+$/, '');
    const lat = Number(strataDetails.latencyMs || 0);

    if (existing) {
      let dirty = false;
      if (existing.enabled === false) {
        existing.enabled = true;
        dirty = true;
      }
      if (apiKey && decryptSecret(existing.apiKeyEnc) !== apiKey) {
        existing.apiKeyEnc = encryptSecret(apiKey);
        dirty = true;
      }
      if (existing.baseUrl !== baseUrl) {
        existing.baseUrl = baseUrl;
        dirty = true;
      }
      if (modelName && modelName !== 'auto' && existing.model !== modelName) {
        existing.model = modelName;
        dirty = true;
      }
      if (lat > 0 && !existing.stats?.avgLatencyMs) {
        existing.stats = existing.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 };
        existing.stats.lastLatencyMs = lat;
        dirty = true;
      }
      if (dirty) this.save();
      return this.getPublicState().apiProviders.find((p) => p.id === providerId);
    }

    const created = this.upsertApiProvider({
      id: providerId,
      provider: 'strata',
      name: 'Strata AI',
      protocol: 'openai',
      baseUrl,
      model: modelName || 'auto',
      apiKey,
      assignedNodeId: nodeId || '',
      shareWithMesh,
      priority: 5,
      enabled: true,
      notes: 'Local Strata AI (:11435) chạy song song với Ollama (:11434)'
    });
    if (lat > 0) {
      const rec = this.vault.apiProviders.find((p) => p.id === providerId);
      if (rec) {
        rec.stats = rec.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 };
        rec.stats.lastLatencyMs = lat;
        this.save();
      }
    }
    return created;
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
        accountEmail: payload.accountEmail || '',
        addedByNodeId: payload.addedByNodeId || '',
        addedByNodeName: payload.addedByNodeName || '',
        portalUrl: payload.portalUrl || preset.portalUrl || '',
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
    for (const asgn of Object.values(this.vault.nodeAssignments || {})) {
      if (asgn && asgn.preferredApiId === id) {
        asgn.preferredApiId = '';
      }
    }
    this.save();
  }

  // =========================================================
  // CRUD, Verification & Rotation: Web AI Channels ("Bản Web")
  // =========================================================
  upsertWebAiChannel(payload = {}) {
    const presetKey = String(payload.preset || 'gemini-web').toLowerCase();
    const preset = WEB_AI_PRESETS[presetKey] || WEB_AI_PRESETS['custom-web'];
    const id = payload.id || `web-${crypto.randomBytes(4).toString('hex')}`;
    if (!Array.isArray(this.vault.webAiChannels)) this.vault.webAiChannels = [];
    const existing = this.vault.webAiChannels.find((w) => w.id === id);

    const url = String(payload.url ?? existing?.url ?? preset.url ?? '').trim();
    if (!/^https?:\/\/\S+/i.test(url)) {
      throw new Error('URL bản Web AI phải bắt đầu bằng http:// hoặc https://');
    }
    const name = String(payload.name ?? existing?.name ?? preset.label ?? 'Web AI').trim();
    const bridgeEndpoint = payload.bridgeEndpoint !== undefined
      ? String(payload.bridgeEndpoint || '').trim().replace(/\/+$/, '')
      : String(existing?.bridgeEndpoint || '').trim();
    const rawBridgeKey = typeof payload.bridgeApiKey === 'string' ? payload.bridgeApiKey.trim() : '';
    const bridgeApiKeyEnc = rawBridgeKey ? encryptSecret(rawBridgeKey) : (existing?.bridgeApiKeyEnc || '');

    const record = {
      id,
      preset: presetKey,
      icon: String(payload.icon ?? existing?.icon ?? preset.icon ?? '🌐'),
      name,
      url,
      provider: String(payload.provider ?? existing?.provider ?? preset.provider ?? 'custom').toLowerCase(),
      bridgeEndpoint,
      bridgeModel: payload.bridgeModel !== undefined
        ? String(payload.bridgeModel || '').trim()
        : String(existing?.bridgeModel || '').trim(),
      bridgeApiKeyEnc,
      linkedAccountId: payload.linkedAccountId !== undefined
        ? String(payload.linkedAccountId || '').trim()
        : String(existing?.linkedAccountId || '').trim(),
      assignedNodeId: payload.assignedNodeId !== undefined
        ? String(payload.assignedNodeId || '').trim()
        : String(existing?.assignedNodeId || '').trim(),
      notes: payload.notes !== undefined
        ? String(payload.notes || '').trim()
        : String(existing?.notes || '').trim(),
      priority: Math.max(1, Math.min(100, Number(payload.priority ?? existing?.priority ?? 10) || 10)),
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled !== false : true),
      shareWithMesh: payload.shareWithMesh !== undefined ? Boolean(payload.shareWithMesh) : (existing ? existing.shareWithMesh !== false : true),
      verified: payload.verified !== undefined ? Boolean(payload.verified) : Boolean(existing?.verified),
      lastTestedAt: existing?.lastTestedAt || null,
      lastStatus: existing?.lastStatus || '',
      stats: existing?.stats || { runs: 0, success: 0, errors: 0, lastUsedAt: null, lastError: null }
    };

    if (existing) {
      Object.assign(existing, record);
    } else {
      this.vault.webAiChannels.push(record);
    }
    this.save();
    return this.getPublicState().webAiChannels.find((w) => w.id === id);
  }

  deleteWebAiChannel(id) {
    if (!Array.isArray(this.vault.webAiChannels)) this.vault.webAiChannels = [];
    this.vault.webAiChannels = this.vault.webAiChannels.filter((w) => w.id !== id);
    this.save();
  }

  async testWebAiChannel(id) {
    const ch = (this.vault.webAiChannels || []).find((w) => w.id === id);
    if (!ch) throw new Error('Không tìm thấy kênh Web AI.');

    const targetUrl = ch.bridgeEndpoint
      ? `${ch.bridgeEndpoint.replace(/\/+$/, '')}/models`
      : ch.url;
    const headers = {};
    const bridgeKey = ch.bridgeApiKeyEnc ? decryptSecret(ch.bridgeApiKeyEnc) : '';
    if (ch.bridgeEndpoint && bridgeKey) {
      headers.Authorization = `Bearer ${bridgeKey}`;
    }

    let ok = false;
    let status = 0;
    let detail = '';
    try {
      let res = await fetch(targetUrl, {
        method: ch.bridgeEndpoint ? 'GET' : 'HEAD',
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(8000)
      }).catch(() => null);
      if ((!res || res.status === 405) && !ch.bridgeEndpoint) {
        res = await fetch(targetUrl, {
          method: 'GET',
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(8000)
        });
      }
      if (!res) throw new Error('Không kết nối được tới máy chủ.');
      status = res.status;
      ok = ch.bridgeEndpoint ? res.ok : res.status < 500;
      detail = ok
        ? (ch.bridgeEndpoint ? `Bridge HTTP ${res.status} sẵn sàng` : `Web AI phản hồi HTTP ${res.status} (khả dụng)`)
        : `HTTP ${res.status}`;
    } catch (err) {
      ok = false;
      detail = err.message || 'Lỗi kết nối';
    }

    ch.verified = ok;
    ch.lastTestedAt = new Date().toISOString();
    ch.lastStatus = detail;
    ch.stats = ch.stats || { runs: 0, success: 0, errors: 0, lastUsedAt: null, lastError: null };
    if (ok) ch.stats.lastError = null;
    else ch.stats.lastError = detail;
    this.save();

    this.recordLog({
      kind: 'web-ai',
      engine: ch.preset || 'web-ai',
      target: ch.name,
      status: ok ? 'ok' : 'error',
      message: `${ok ? '✅' : '⚠️'} Kiểm tra bản Web "${ch.name}": ${detail}`
    });

    return {
      ok,
      verified: ok,
      status,
      detail,
      channel: this.getPublicState().webAiChannels.find((w) => w.id === id)
    };
  }

  selectNextWebAiChannel({ preferredId = '', workerNodeId = '', bridgeOnly = false, excludeIds = [] } = {}) {
    const list = Array.isArray(this.vault.webAiChannels) ? this.vault.webAiChannels : [];
    const candidates = list.filter((w) => {
      if (!w || w.enabled === false) return false;
      if (excludeIds.includes(w.id)) return false;
      if (bridgeOnly && !w.bridgeEndpoint) return false;
      return true;
    });
    if (candidates.length === 0) return null;
    if (preferredId) {
      const exact = candidates.find((w) => w.id === preferredId);
      if (exact) return exact;
    }

    const nid = String(workerNodeId || '').trim();
    const scoped = nid ? candidates.filter((w) => w.assignedNodeId === nid) : [];
    const shared = candidates.filter((w) => !w.assignedNodeId || w.shareWithMesh !== false);
    const pool = scoped.length > 0 ? scoped : (shared.length > 0 ? shared : candidates);

    const strategy = this.vault.rotation?.strategy || 'round-robin';
    if (strategy === 'priority-failover') {
      pool.sort((a, b) => (a.priority ?? 10) - (b.priority ?? 10));
      return pool[0];
    }
    if (strategy === 'least-used') {
      pool.sort((a, b) => (a.stats?.runs || 0) - (b.stats?.runs || 0));
      return pool[0];
    }
    const cur = this.vault.rotation.rrWebAiCursor || 0;
    const idx = cur % pool.length;
    this.vault.rotation.rrWebAiCursor = (idx + 1) % Math.max(1, pool.length);
    return pool[idx];
  }

  async callWebAiChannel({
    messages = [],
    prompt = '',
    channelId = '',
    workerNodeId = '',
    openUrlFn = null,
    setClipboardFn = null,
    bridgeOnly = false,
    temperature = 0.2
  } = {}) {
    const ch = this.selectNextWebAiChannel({
      preferredId: channelId,
      workerNodeId,
      bridgeOnly
    });
    if (!ch) {
      throw new Error(
        bridgeOnly
          ? 'Chưa có kênh Web AI nào cấu hình Bridge API.'
          : 'Chưa có kênh AI Bản Web nào được bật. Hãy thêm ở tab "🔑 API & Xoay vòng AI".'
      );
    }

    const startedAt = Date.now();
    const promptText = String(prompt || messages?.[messages.length - 1]?.content || '').trim();
    ch.stats = ch.stats || { runs: 0, success: 0, errors: 0, lastUsedAt: null, lastError: null };
    ch.stats.runs += 1;
    ch.stats.lastUsedAt = new Date().toISOString();

    if (ch.bridgeEndpoint) {
      try {
        const endpoint = ch.bridgeEndpoint.endsWith('/chat/completions')
          ? ch.bridgeEndpoint
          : `${ch.bridgeEndpoint.replace(/\/+$/, '')}/chat/completions`;
        const headers = { 'Content-Type': 'application/json' };
        const bridgeKey = ch.bridgeApiKeyEnc ? decryptSecret(ch.bridgeApiKeyEnc) : '';
        if (bridgeKey) headers.Authorization = `Bearer ${bridgeKey}`;
        const chatMessages = messages.length > 0 ? messages : [{ role: 'user', content: promptText || 'Hello' }];
        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: ch.bridgeModel || ch.preset || 'default',
            temperature,
            messages: chatMessages
          }),
          signal: AbortSignal.timeout(90000)
        });
        const rawText = await res.text();
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 260)}`);
        const data = JSON.parse(rawText);
        const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
        ch.stats.success += 1;
        ch.stats.lastError = null;
        ch.verified = true;
        this.save();
        this.recordLog({
          kind: 'web-ai',
          engine: ch.preset || 'web-ai',
          target: ch.name,
          status: 'ok',
          durationMs: Date.now() - startedAt,
          message: `🌐 Bridge Web AI (${ch.name}) trả lời thành công`
        });
        return {
          ok: true,
          mode: 'bridge',
          channelId: ch.id,
          channelName: ch.name,
          preset: ch.preset,
          url: ch.url,
          model: ch.bridgeModel || ch.name,
          reply,
          durationMs: Date.now() - startedAt
        };
      } catch (err) {
        ch.stats.errors += 1;
        ch.stats.lastError = String(err.message || err).slice(0, 220);
        this.save();
        this.recordLog({
          kind: 'web-ai',
          engine: ch.preset || 'web-ai',
          target: ch.name,
          status: 'error',
          message: `⚠️ Bridge Web AI (${ch.name}) lỗi: ${ch.stats.lastError}`
        });
        throw err;
      }
    }

    if (bridgeOnly) {
      throw new Error(`Kênh Web AI "${ch.name}" chưa gắn Bridge API.`);
    }

    if (promptText && typeof setClipboardFn === 'function') {
      try { await setClipboardFn(promptText); } catch {}
    }
    if (typeof openUrlFn === 'function') {
      await openUrlFn(ch.url);
    }

    ch.stats.success += 1;
    ch.stats.lastError = null;
    this.save();
    this.recordLog({
      kind: 'web-ai',
      engine: ch.preset || 'web-ai',
      target: ch.name,
      status: 'ok',
      durationMs: Date.now() - startedAt,
      message: `🌐 Đã mở bản Web ${ch.name} (${ch.url})`
    });

    return {
      ok: true,
      mode: 'web-handoff',
      channelId: ch.id,
      channelName: ch.name,
      preset: ch.preset,
      url: ch.url,
      model: ch.name,
      reply: `🌐 Đã mở **${ch.name}** (${ch.url}) và chép sẵn nội dung yêu cầu vào Clipboard để bạn dán (Ctrl+V) & chạy trên bản Web.`,
      durationMs: Date.now() - startedAt
    };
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

    const profileDir = existing?.profileDir || path.join(this.cliProfilesDir, `${engine}-${id}`);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(path.join(profileDir, 'browser-profile'), { recursive: true });

    const rawKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKeyEnc = rawKey ? encryptSecret(rawKey) : (existing?.apiKeyEnc || '');

    const rawPass = typeof payload.accountPassword === 'string' ? payload.accountPassword : '';
    const accountPasswordEnc = rawPass ? encryptSecret(rawPass) : (existing?.accountPasswordEnc || '');

    const rawTwoFa = typeof payload.twoFaNote === 'string' ? payload.twoFaNote.trim() : '';
    const twoFaNoteEnc = rawTwoFa ? encryptSecret(rawTwoFa) : (existing?.twoFaNoteEnc || '');

    const rawAppPass = typeof payload.gmailAppPassword === 'string' ? payload.gmailAppPassword.replace(/\s+/g, '').trim() : '';
    const gmailAppPasswordEnc = rawAppPass ? encryptSecret(rawAppPass) : (existing?.gmailAppPasswordEnc || '');
    const imapHost = String(payload.imapHost ?? existing?.imapHost ?? 'imap.gmail.com').trim() || 'imap.gmail.com';
    const imapPort = Math.max(1, Math.min(65535, Number(payload.imapPort ?? existing?.imapPort ?? 993) || 993));
    const allowAiOtpRead = payload.allowAiOtpRead !== undefined ? Boolean(payload.allowAiOtpRead) : (existing ? existing.allowAiOtpRead !== false : true);
    const autoSyncToDevices = payload.autoSyncToDevices !== undefined ? Boolean(payload.autoSyncToDevices) : (existing ? existing.autoSyncToDevices !== false : true);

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
      gmailAppPasswordEnc,
      imapHost,
      imapPort,
      allowAiOtpRead,
      autoSyncToDevices,
      syncedFromHub: payload.syncedFromHub !== undefined ? Boolean(payload.syncedFromHub) : Boolean(existing?.syncedFromHub),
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
    if (apiKey && /^(AIza|AQ\.)/i.test(apiKey)) {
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

  getDecryptedApiProvidersForSync() {
    return (this.vault.apiProviders || [])
      .filter((p) => p && p.enabled !== false)
      .map((p) => ({
        id: p.id,
        provider: String(p.provider || 'custom').toLowerCase(),
        name: p.name || '',
        baseUrl: p.baseUrl || '',
        model: p.model || '',
        apiKey: decryptSecret(p.apiKeyEnc)
      }))
      .filter((p) => Boolean(p.apiKey));
  }

  clearAccountError(accountId) {
    const cleanId = String(accountId || '').trim();
    const acc = this.vault.cliAccounts.find((a) => a && a.id === cleanId);
    if (!acc) throw new Error('Không tìm thấy tài khoản.');
    acc.enabled = true;
    acc.stats = acc.stats || { runs: 0, success: 0, rateLimits: 0, errors: 0 };
    acc.stats.lastError = null;
    acc.stats.cooldownUntil = null;
    this.save();
    return this.getPublicState();
  }

  getAssignedAccountForNode(nodeId = '') {
    const nid = String(nodeId || '').trim();
    const asgn = nid
      ? (this.vault.nodeAssignments?.[nid] || (this.vault.activeLocalLease?.nodeId === nid ? this.vault.activeLocalLease : null))
      : this.vault.activeLocalLease;
    if (asgn?.accountId) {
      const creds = this.getAccountCredentialsForTrustedUse(asgn.accountId);
      if (creds) return creds;
    }
    if (asgn?.accountEmail) {
      const creds = this.getAccountCredentialsForTrustedUse(asgn.accountEmail);
      if (creds) return creds;
    }
    return this.getAccountCredentialsForTrustedUse('');
  }

  /**
   * Encrypts shared API providers (FreeLLMAPI, Strata, provider keys) for trusted Swarm peers.
   */
  exportSwarmProvidersSyncPayload(peerToken, { providerId = '', defaultSourceNodeId = '', defaultSourceNodeName = '' } = {}) {
    const token = String(peerToken || '').trim();
    if (!token) throw new Error('Thiếu pairToken của máy đích để mã hóa đồng bộ API.');
    const targetProviders = (this.vault.apiProviders || []).filter((p) => {
      if (!p || p.enabled === false) return false;
      if (p.shareWithMesh === false) return false;
      if (providerId && p.id !== providerId) return false;
      const base = String(p.baseUrl || '').trim();
      if (!base) return false;
      return true;
    });
    const plainItems = targetProviders.map((p) => ({
      id: p.id,
      name: p.name || '',
      provider: p.provider || 'custom',
      protocol: p.protocol || 'openai',
      baseUrl: p.baseUrl || '',
      model: p.model || '',
      apiKey: decryptSecret(p.apiKeyEnc || ''),
      accountEmail: String(p.accountEmail || '').trim(),
      addedByNodeId: String(p.addedByNodeId || defaultSourceNodeId || '').trim(),
      addedByNodeName: String(p.addedByNodeName || defaultSourceNodeName || '').trim(),
      portalUrl: String(p.portalUrl || API_PROVIDER_PRESETS[p.provider]?.portalUrl || '').trim(),
      assignedNodeId: p.assignedNodeId || '',
      notes: p.notes || '',
      priority: p.priority ?? 10,
      enabled: p.enabled !== false,
      shareWithMesh: true,
      dailyLimit: p.dailyLimit || 0,
      lastError: p.stats?.lastError || null
    }));
    const freeLlmApiOrder = this.getFreeLlmApiOrder();
    const key = crypto.createHash('sha256').update(`tunlink-providers-sync:${token}`).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(JSON.stringify({ providers: plainItems, freeLlmApiOrder }), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      v: 1,
      count: plainItems.length,
      hasOrder: freeLlmApiOrder.length > 0,
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: enc.toString('hex')
    };
  }

  /**
   * Returns saved left-to-right External API priority order for FreeLLMAPI cards.
   */
  getFreeLlmApiOrder() {
    const def = ['google', 'openrouter', 'groq', 'cerebras', 'nvidia', 'mistral', 'cohere'];
    const allowed = new Set(def);
    const saved = Array.isArray(this.vault.rotation?.freeLlmApiOrder) ? this.vault.rotation.freeLlmApiOrder : [];
    const out = [];
    for (const raw of saved) {
      const id = String(raw || '').trim().toLowerCase();
      if (id && allowed.has(id) && !out.includes(id)) out.push(id);
    }
    for (const id of def) {
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  /**
   * Persists left-to-right External API priority order and syncs matching apiProviders priority weights.
   */
  setFreeLlmApiOrder(order = [], { notify = true } = {}) {
    const allowed = new Set(['google', 'openrouter', 'groq', 'cerebras', 'nvidia', 'mistral', 'cohere']);
    const cleaned = [];
    for (const raw of Array.isArray(order) ? order : []) {
      const id = String(raw || '').trim().toLowerCase();
      if (id && allowed.has(id) && !cleaned.includes(id)) cleaned.push(id);
    }
    for (const id of allowed) {
      if (!cleaned.includes(id)) cleaned.push(id);
    }
    this.vault.rotation.freeLlmApiOrder = cleaned;
    const providerAliases = { google: ['google', 'gemini'], alibaba: ['alibaba', 'qwen'], zhipu: ['zhipu'] };
    for (let idx = 0; idx < cleaned.length; idx += 1) {
      const slug = cleaned[idx];
      const aliases = providerAliases[slug] || [slug];
      const rankPriority = idx + 1;
      for (const p of this.vault.apiProviders || []) {
        if (!p) continue;
        const pProv = String(p.provider || '').toLowerCase();
        const pName = String(p.name || '').toLowerCase();
        const isFreeLlmTagged = pName.includes('freellmapi') || String(p.notes || '').toLowerCase().includes('freellmapi');
        if (aliases.includes(pProv) || (isFreeLlmTagged && aliases.some((a) => pName.includes(a)))) {
          p.priority = rankPriority;
        }
      }
    }
    this.save();
    return cleaned;
  }

  /**
   * Decrypts shared API provider bundle from a trusted peer and saves locally.
   */
  importSwarmProvidersSyncPayload(peerToken, payload = {}, { fallbackSourceNodeId = '', fallbackSourceNodeName = '' } = {}) {
    const token = String(peerToken || '').trim();
    if (!token || !payload?.iv || !payload?.tag || !payload?.data) {
      throw new Error('Payload đồng bộ API không hợp lệ.');
    }
    const key = crypto.createHash('sha256').update(`tunlink-providers-sync:${token}`).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(payload.data, 'hex')), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain);
    const items = Array.isArray(parsed.providers) ? parsed.providers : [];
    const imported = [];
    for (const item of items) {
      if (!item || !item.baseUrl || !item.model) continue;
      const itemKey = String(item.apiKey || '').trim();
      const existing = this.vault.apiProviders.find((x) => {
        if (!x) return false;
        if (x.id === item.id) return true;
        if (itemKey && x.provider === item.provider) {
          return decryptSecret(x.apiKeyEnc || '') === itemKey;
        }
        return !itemKey && x.provider === item.provider && x.baseUrl === item.baseUrl && x.name === item.name;
      });
      const saved = this.upsertApiProvider({
        ...item,
        id: existing?.id || item.id,
        addedByNodeId: String(item.addedByNodeId || existing?.addedByNodeId || fallbackSourceNodeId || '').trim(),
        addedByNodeName: String(item.addedByNodeName || existing?.addedByNodeName || fallbackSourceNodeName || '').trim(),
        portalUrl: String(item.portalUrl || existing?.portalUrl || '').trim(),
        shareWithMesh: true
      });
      imported.push(saved);
    }
    if (Array.isArray(parsed.freeLlmApiOrder) && parsed.freeLlmApiOrder.length > 0) {
      this.setFreeLlmApiOrder(parsed.freeLlmApiOrder, { notify: false });
    }
    return { ok: true, count: imported.length, providers: imported, freeLlmApiOrder: this.getFreeLlmApiOrder() };
  }

  exportAllApiKeysPlain() {
    return (this.vault.apiProviders || [])
      .filter(Boolean)
      .map((p) => {
        const extractedEmail = String(p.accountEmail || '').trim()
          || (String(p.name || '').match(/\(([^()\s]+@[^()\s]+)\)/)?.[1] || '');
        return {
          id: p.id,
          provider: String(p.provider || 'custom').toLowerCase(),
          name: p.name || '',
          accountEmail: extractedEmail,
          addedByNodeName: String(p.addedByNodeName || '').trim(),
          portalUrl: String(p.portalUrl || API_PROVIDER_PRESETS[p.provider]?.portalUrl || '').trim(),
          baseUrl: p.baseUrl || '',
          model: p.model || '',
          apiKey: decryptSecret(p.apiKeyEnc || ''),
          priority: p.priority ?? 10,
          enabled: p.enabled !== false,
          shareWithMesh: p.shareWithMesh !== false,
          notes: p.notes || '',
          lastError: p.stats?.lastError || ''
        };
      });
  }

  deleteCliAccount(id) {
    const target = this.vault.cliAccounts.find((a) => a.id === id);
    this.vault.cliAccounts = this.vault.cliAccounts.filter((a) => a.id !== id);
    for (const asgn of Object.values(this.vault.nodeAssignments || {})) {
      if (asgn && asgn.accountId === id) {
        asgn.accountId = '';
        asgn.accountEmail = '';
        asgn.rotateAt = null;
        asgn.manualAccountLock = false;
      }
    }
    this.save();
    if (target?.profileDir && target.profileDir.startsWith(this.cliProfilesDir)) {
      try { fs.rmSync(target.profileDir, { recursive: true, force: true }); } catch {}
    }
  }

  updateRotationSettings(patch = {}) {
    const r = this.vault.rotation;
    if (['round-robin', 'least-used', 'priority-failover', 'smart-score'].includes(patch.strategy)) {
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
    if (typeof patch.autoEscalateLocalToApi === 'boolean') {
      r.autoEscalateLocalToApi = patch.autoEscalateLocalToApi;
    }
    if (typeof patch.rotateWithWebAi === 'boolean') {
      r.rotateWithWebAi = patch.rotateWithWebAi;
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
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', ['-a', 'Terminal', account.profileDir], { detached: true, stdio: 'ignore', env });
      child.on('error', () => {});
      child.unref();
    } else {
      const installLine = npmPkg ? `command -v ${eng} >/dev/null 2>&1 || npm install -g ${npmPkg};` : '';
      const child = spawn('x-terminal-emulator', ['-e', `bash -lc "${installLine} ${cmd}; exec bash"`], { detached: true, stdio: 'ignore', env });
      child.on('error', () => {});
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

  // Update / Save Gmail App Password (16-char 2FA app password) & IMAP OTP settings
  updateAccountAppPassword(accountId, { gmailAppPassword = '', imapHost = undefined, imapPort = undefined, allowAiOtpRead = undefined } = {}) {
    const account = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Không tìm thấy tài khoản.');
    const cleanAppPass = String(gmailAppPassword || '').replace(/\s+/g, '').trim();
    if (cleanAppPass) {
      if (cleanAppPass.length < 8) {
        throw new Error('Gmail App Password phải có đủ 16 ký tự (hoặc tối thiểu 8 ký tự cho máy chủ IMAP khác).');
      }
      account.gmailAppPasswordEnc = encryptSecret(cleanAppPass);
    } else if (!account.gmailAppPasswordEnc) {
      throw new Error('Vui lòng nhập Gmail App Password 16 ký tự.');
    }
    if (imapHost !== undefined && String(imapHost).trim()) {
      account.imapHost = String(imapHost).trim();
    }
    if (imapPort !== undefined && Number(imapPort) > 0) {
      account.imapPort = Math.max(1, Math.min(65535, Number(imapPort) || 993));
    }
    if (allowAiOtpRead !== undefined) {
      account.allowAiOtpRead = Boolean(allowAiOtpRead);
    }
    this.save();
    this.recordLog({
      kind: 'app-password-update',
      engine: account.engine,
      target: account.accountEmail || account.label,
      status: 'ok',
      message: `🗝️ Đã lưu và mã hóa AES-256-GCM Gmail App Password cho ${account.accountEmail || account.label}`
    });
    return {
      ok: true,
      account: this.getPublicState().cliAccounts.find((a) => a.id === accountId)
    };
  }

  // Persist sanitized connection test verdict & checklist on the account card
  recordAccountConnectionTest(accountId, result) {
    const account = this.vault.cliAccounts.find((a) => a.id === accountId);
    if (!account || !result) return null;
    account.lastConnectionTest = {
      checkedAt: result.checkedAt || new Date().toISOString(),
      overallStatus: result.overallStatus || 'needs-setup',
      mailReady: Boolean(result.mailReady),
      cliReady: Boolean(result.cliReady),
      summary: String(result.summary || '').slice(0, 300),
      checks: Array.isArray(result.checks)
        ? result.checks.map((c) => ({
            id: String(c.id || ''),
            name: String(c.name || ''),
            status: String(c.status || 'info'),
            detail: String(c.detail || '').slice(0, 300),
            actionHint: String(c.actionHint || '')
          }))
        : []
    };
    this.save();
    this.recordLog({
      kind: 'connection-test',
      engine: account.engine,
      target: account.accountEmail || account.label,
      status: result.overallStatus === 'ok' ? 'ok' : (result.overallStatus === 'error' ? 'error' : 'warning'),
      message: `🧪 Test kết nối (${account.accountEmail || account.label}): ${account.lastConnectionTest.summary}`
    });
    return account.lastConnectionTest;
  }

  /**
   * Decrypts account credentials strictly for trusted server-side use (login assist / email OTP reading).
   */
  getAccountCredentialsForTrustedUse(accountIdOrEmail = '') {
    const needle = String(accountIdOrEmail || '').trim().toLowerCase();
    const acc = needle
      ? this.vault.cliAccounts.find(
          (a) =>
            a &&
            (String(a.id || '').toLowerCase() === needle ||
              String(a.accountEmail || '').trim().toLowerCase() === needle ||
              String(a.label || '').trim().toLowerCase() === needle)
        )
      : this.vault.cliAccounts.find((a) => a && a.enabled !== false && a.accountEmail);
    if (!acc) return null;
    return {
      id: acc.id,
      label: acc.label || acc.accountEmail || acc.id,
      engine: acc.engine || 'all',
      accountEmail: acc.accountEmail || (/@/.test(acc.label || '') ? acc.label : ''),
      password: decryptSecret(acc.accountPasswordEnc || ''),
      gmailAppPassword: decryptSecret(acc.gmailAppPasswordEnc || ''),
      imapHost: acc.imapHost || 'imap.gmail.com',
      imapPort: Number(acc.imapPort || 993),
      twoFaNote: decryptSecret(acc.twoFaNoteEnc || ''),
      apiKey: decryptSecret(acc.apiKeyEnc || ''),
      profileDir: acc.profileDir || '',
      allowAiOtpRead: acc.allowAiOtpRead !== false,
      autoSyncToDevices: acc.autoSyncToDevices !== false
    };
  }

  /**
   * Encrypts sync-enabled accounts for a specific trusted peer using AES-256-GCM derived from pairToken.
   */
  exportSwarmAccountsSyncPayload(peerToken, { accountId = '' } = {}) {
    const token = String(peerToken || '').trim();
    if (!token) throw new Error('Thiếu pairToken của máy đích để mã hóa đồng bộ tài khoản.');
    const targetAccs = (this.vault.cliAccounts || []).filter((a) => {
      if (!a || a.enabled === false) return false;
      if (a.autoSyncToDevices === false) return false;
      if (accountId && a.id !== accountId) return false;
      return Boolean(a.accountEmail || a.accountPasswordEnc || a.gmailAppPasswordEnc || a.apiKeyEnc);
    });
    const plainItems = targetAccs.map((a) => ({
      id: a.id,
      engine: a.engine || 'all',
      accountEmail: a.accountEmail || '',
      label: a.label || a.accountEmail || '',
      note: a.note || '',
      accountPassword: decryptSecret(a.accountPasswordEnc || ''),
      gmailAppPassword: decryptSecret(a.gmailAppPasswordEnc || ''),
      imapHost: a.imapHost || 'imap.gmail.com',
      imapPort: Number(a.imapPort || 993),
      twoFaNote: decryptSecret(a.twoFaNoteEnc || ''),
      apiKey: decryptSecret(a.apiKeyEnc || ''),
      baseUrl: a.baseUrl || '',
      modelOverride: a.modelOverride || '',
      platforms: normalizeAccountPlatforms(a),
      planTier: a.planTier || 'auto',
      allowAiOtpRead: a.allowAiOtpRead !== false,
      autoSyncToDevices: true,
      priority: a.priority ?? 10
    }));
    const key = crypto.createHash('sha256').update(`tunlink-accounts-sync:${token}`).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(JSON.stringify({ accounts: plainItems }), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      v: 1,
      count: plainItems.length,
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: enc.toString('hex')
    };
  }

  /**
   * Decrypts synced account bundle from Hub and stores it encrypted locally with local Vault key.
   */
  importSwarmAccountsSyncPayload(peerToken, payload = {}) {
    const token = String(peerToken || '').trim();
    if (!token || !payload?.iv || !payload?.tag || !payload?.data) {
      throw new Error('Payload đồng bộ tài khoản không hợp lệ.');
    }
    const key = crypto.createHash('sha256').update(`tunlink-accounts-sync:${token}`).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(payload.data, 'hex')), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain);
    const items = Array.isArray(parsed.accounts) ? parsed.accounts : [];
    const imported = [];
    for (const item of items) {
      if (!item) continue;
      const byEmail = item.accountEmail
        ? this.vault.cliAccounts.find((x) => x && String(x.accountEmail || '').trim().toLowerCase() === String(item.accountEmail).trim().toLowerCase())
        : null;
      const existingById = this.vault.cliAccounts.find((x) => x && x.id === item.id);
      const targetId = existingById?.id || byEmail?.id || item.id;
      const saved = this.upsertCliAccount({
        ...item,
        id: targetId,
        syncedFromHub: true,
        forceEnableGemini: Boolean(item.platforms?.gemini)
      });
      imported.push(saved);
    }
    return { ok: true, count: imported.length, accounts: imported };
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
  // v5.3.0: Per-Machine Dedicated CLI, Exclusive Gmail Rotation (5-10h) & CLI Model Rotation
  // =========================================================
  _extractNodeClis(node) {
    if (!node) return [];
    const agents = node.agents ?? node.availableClis ?? node.clis ?? null;
    const found = [];
    if (Array.isArray(agents)) {
      for (const item of agents) {
        if (typeof item === 'string') {
          const id = item.trim().toLowerCase();
          if (SUPPORTED_CLI_ENGINES.includes(id) && !found.includes(id)) found.push(id);
        } else if (item && typeof item === 'object' && item.available !== false) {
          const id = String(item.id || item.engine || item.name || '').trim().toLowerCase();
          if (SUPPORTED_CLI_ENGINES.includes(id) && !found.includes(id)) found.push(id);
        }
      }
    } else if (agents && typeof agents === 'object') {
      for (const [k, v] of Object.entries(agents)) {
        const id = String(k || '').trim().toLowerCase();
        if (!SUPPORTED_CLI_ENGINES.includes(id)) continue;
        if (v === true || (v && typeof v === 'object' && v.available !== false)) {
          if (!found.includes(id)) found.push(id);
        }
      }
    }
    const cliOrder = this.vault.rotation.cliOrder || SUPPORTED_CLI_ENGINES;
    found.sort((a, b) => {
      const ia = cliOrder.indexOf(a);
      const ib = cliOrder.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    return found;
  }

  getWorkerAssignmentsList(nodes = []) {
    const now = Date.now();
    const nodeMap = new Map();
    if (Array.isArray(nodes)) {
      for (const n of nodes) {
        const nid = String(n?.nodeId || n?.id || '').trim();
        if (!nid) continue;
        nodeMap.set(nid, n);
      }
    }

    const allIds = new Set([
      ...Object.keys(this.vault.nodeAssignments || {}),
      ...nodeMap.keys()
    ]);

    const list = [];
    for (const nid of allIds) {
      const rawNode = nodeMap.get(nid) || null;
      const asgn = this.vault.nodeAssignments?.[nid] || null;
      const platform = String(rawNode?.platform || asgn?.platform || '');
      if (platform.toLowerCase() === 'android' && !asgn) continue;

      const acc = asgn?.accountId ? this.vault.cliAccounts.find((a) => a.id === asgn.accountId) : null;
      const cdMs = acc?.stats?.cooldownUntil ? Math.max(0, new Date(acc.stats.cooldownUntil).getTime() - now) : 0;
      const accountInCooldown = cdMs > 0;
      const accountHealthy = Boolean(acc && acc.enabled !== false && !accountInCooldown);
      const rotateAtMs = asgn?.rotateAt ? new Date(asgn.rotateAt).getTime() : 0;
      const msUntilRotation = rotateAtMs ? Math.max(0, rotateAtMs - now) : null;
      const overdue = Boolean(rotateAtMs && rotateAtMs <= now);
      const availableClis = rawNode ? this._extractNodeClis(rawNode) : (Array.isArray(asgn?.availableClis) ? asgn.availableClis : []);

      const accountHealth = computeNodeAccountHealth(
        asgn ? { ...asgn, nodeId: nid } : { nodeId: nid },
        acc,
        this.vault.apiProviders,
        now
      );

      list.push({
        nodeId: nid,
        nodeName: String(rawNode?.nodeName || rawNode?.name || asgn?.nodeName || nid),
        platform,
        online: rawNode ? rawNode.online !== false : false,
        isSelf: Boolean(rawNode?.isSelf),
        availableClis,
        dedicatedCli: String(asgn?.dedicatedCli || 'auto'),
        effectiveCli: String(asgn?.effectiveCli || (asgn?.dedicatedCli && asgn.dedicatedCli !== 'auto' ? asgn.dedicatedCli : '')),
        accountId: String(asgn?.accountId || ''),
        accountEmail: acc?.accountEmail || asgn?.accountEmail || acc?.label || '',
        accountLabel: acc ? (acc.accountEmail || acc.label) : (asgn?.accountEmail || ''),
        accountHealthy,
        accountInCooldown,
        accountHealth,
        assignedAt: asgn?.assignedAt || null,
        rotateAt: asgn?.rotateAt || null,
        lastRotatedAt: asgn?.lastRotatedAt || null,
        rotationCount: Math.max(0, Number(asgn?.rotationCount) || 0),
        msUntilRotation,
        hoursUntilRotation: msUntilRotation !== null ? Math.round((msUntilRotation / 3600000) * 10) / 10 : null,
        overdue,
        preferredApiProvider: String(asgn?.preferredApiProvider || '').toLowerCase(),
        preferredApiId: String(asgn?.preferredApiId || ''),
        manualAccountLock: Boolean(asgn?.manualAccountLock)
      });
    }

    list.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
      return a.nodeName.localeCompare(b.nodeName);
    });
    return list;
  }

  reconcileWorkerLeases(nodes = [], { forceRotateNodeId = '', forceRotateAll = false, nowMs = Date.now() } = {}) {
    const policy = normalizeWorkerPolicy(this.vault.workerPolicy || {});
    this.vault.workerPolicy = policy;
    if (!this.vault.nodeAssignments || typeof this.vault.nodeAssignments !== 'object') {
      this.vault.nodeAssignments = {};
    }

    const timedRotationEnabled = !policy.stickyOneGmailPerMachine && Number(policy.rotateIntervalHours) > 0;
    const intervalMs = Math.max(1, Math.min(72, Number(policy.rotateIntervalHours) || 6)) * 3600 * 1000;
    const cliOrder = this.vault.rotation.cliOrder || SUPPORTED_CLI_ENGINES;
    const changes = [];
    let mutated = false;

    // 1. Resolve active desktop/non-android nodes
    const activeNodes = [];
    if (Array.isArray(nodes) && nodes.length > 0) {
      for (const rawNode of nodes) {
        const nid = String(rawNode?.nodeId || rawNode?.id || '').trim();
        if (!nid) continue;
        const plat = String(rawNode?.platform || '').toLowerCase();
        if (plat === 'android') continue;
        if (rawNode.online === false) continue;

        const avail = this._extractNodeClis(rawNode);
        const existing = this.vault.nodeAssignments[nid];
        if (!existing) {
          this.vault.nodeAssignments[nid] = {
            nodeId: nid,
            nodeName: String(rawNode.nodeName || rawNode.name || nid),
            platform: String(rawNode.platform || ''),
            dedicatedCli: 'auto',
            effectiveCli: '',
            accountId: '',
            accountEmail: '',
            assignedAt: null,
            rotateAt: null,
            lastRotatedAt: null,
            rotationCount: 0,
            preferredApiProvider: '',
            preferredApiId: '',
            manualAccountLock: false,
            availableClis: avail
          };
          mutated = true;
        } else {
          const nextName = String(rawNode.nodeName || rawNode.name || existing.nodeName || nid);
          const nextPlat = String(rawNode.platform || existing.platform || '');
          if (existing.nodeName !== nextName) { existing.nodeName = nextName; mutated = true; }
          if (existing.platform !== nextPlat) { existing.platform = nextPlat; mutated = true; }
          if (avail.length > 0) { existing.availableClis = avail; }
        }
        activeNodes.push({
          nodeId: nid,
          nodeName: this.vault.nodeAssignments[nid].nodeName,
          platform: this.vault.nodeAssignments[nid].platform,
          availableClis: avail.length > 0 ? avail : (this.vault.nodeAssignments[nid].availableClis || [])
        });
      }
    } else {
      for (const [nid, asgn] of Object.entries(this.vault.nodeAssignments)) {
        if (!asgn || String(asgn.platform || '').toLowerCase() === 'android') continue;
        activeNodes.push({
          nodeId: nid,
          nodeName: asgn.nodeName || nid,
          platform: asgn.platform || '',
          availableClis: Array.isArray(asgn.availableClis) ? asgn.availableClis : []
        });
      }
    }

    // 2. Exclusive Dedicated CLI assignment per active node
    const usedClis = new Set();
    for (const node of activeNodes) {
      const asgn = this.vault.nodeAssignments[node.nodeId];
      const ded = String(asgn.dedicatedCli || 'auto').toLowerCase();
      if (ded !== 'auto' && SUPPORTED_CLI_ENGINES.includes(ded)) {
        if (asgn.effectiveCli !== ded) {
          asgn.effectiveCli = ded;
          mutated = true;
          changes.push({ nodeId: node.nodeId, nodeName: node.nodeName, kind: 'cli', effectiveCli: ded, reason: 'dedicated-cli' });
        }
        usedClis.add(ded);
      }
    }
    for (const node of activeNodes) {
      const asgn = this.vault.nodeAssignments[node.nodeId];
      const ded = String(asgn.dedicatedCli || 'auto').toLowerCase();
      if (ded !== 'auto' && SUPPORTED_CLI_ENGINES.includes(ded)) continue;

      const nodeClis = node.availableClis.length > 0
        ? node.availableClis.filter((c) => SUPPORTED_CLI_ENGINES.includes(c))
        : cliOrder.filter((c) => SUPPORTED_CLI_ENGINES.includes(c));
      const ordered = [...nodeClis].sort((a, b) => {
        const ia = cliOrder.indexOf(a);
        const ib = cliOrder.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });

      let chosenCli = '';
      if (policy.enforceExclusiveCliPerNode) {
        // Keep current effectiveCli if still available and not already claimed by another node
        if (asgn.effectiveCli && ordered.includes(asgn.effectiveCli) && !usedClis.has(asgn.effectiveCli)) {
          chosenCli = asgn.effectiveCli;
        } else {
          chosenCli = ordered.find((c) => !usedClis.has(c)) || ordered[0] || '';
        }
      } else {
        chosenCli = (asgn.effectiveCli && ordered.includes(asgn.effectiveCli)) ? asgn.effectiveCli : (ordered[0] || '');
      }

      if (chosenCli) usedClis.add(chosenCli);
      if (asgn.effectiveCli !== chosenCli) {
        const prevCli = asgn.effectiveCli;
        asgn.effectiveCli = chosenCli;
        mutated = true;
        changes.push({
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          kind: 'cli',
          previousCli: prevCli,
          effectiveCli: chosenCli,
          reason: 'auto-exclusive-cli'
        });
      }
    }

    // 3. Exclusive Gmail Account assignment + Timed Auto-Rotation (every 5-10h)
    const eligibleAccounts = this.vault.cliAccounts.filter((a) => {
      if (a.enabled === false) return false;
      const cd = a.stats?.cooldownUntil ? new Date(a.stats.cooldownUntil).getTime() : 0;
      return cd <= nowMs;
    });
    const eligibleById = new Map(eligibleAccounts.map((a) => [a.id, a]));
    const allAccountsById = new Map(this.vault.cliAccounts.map((a) => [a.id, a]));

    const matchesCli = (acc, cli) => {
      if (!cli) return true;
      if (acc.engine === 'all' || acc.engine === cli) return true;
      const plats = normalizeAccountPlatforms(acc);
      return Boolean(plats[cli]);
    };
    const isFallbackGmailAccount = (acc) =>
      acc.engine === 'all' || acc.engine === 'agy' || acc.engine === 'gemini' || Boolean(acc.accountEmail);

    const usedAccountIds = new Set();
    const needsRotation = [];

    // Pass A: keep valid, non-colliding, non-due leases first
    for (const node of activeNodes) {
      const asgn = this.vault.nodeAssignments[node.nodeId];
      const forced = Boolean(forceRotateAll || (forceRotateNodeId && forceRotateNodeId === node.nodeId));
      const rawPinnedAcc = (policy.stickyOneGmailPerMachine && !forced && asgn.accountId)
        ? allAccountsById.get(asgn.accountId)
        : null;
      const pinnedHealthyKeep = Boolean(
        rawPinnedAcc &&
        rawPinnedAcc.enabled !== false &&
        !(policy.enforceExclusiveGmailPerNode && usedAccountIds.has(rawPinnedAcc.id))
      );
      const curAcc = pinnedHealthyKeep
        ? rawPinnedAcc
        : (asgn.accountId ? eligibleById.get(asgn.accountId) : null);
      const collision = Boolean(curAcc && policy.enforceExclusiveGmailPerNode && usedAccountIds.has(curAcc.id));
      const rotateAtMs = asgn.rotateAt ? new Date(asgn.rotateAt).getTime() : 0;
      const dueForRotation = Boolean(timedRotationEnabled && !asgn.manualAccountLock && rotateAtMs > 0 && rotateAtMs <= nowMs);

      if (!curAcc || collision || dueForRotation || forced) {
        const reason = forced
          ? 'forced-rotation'
          : !asgn.accountId
          ? 'unassigned'
          : !curAcc
          ? 'account-unavailable-or-cooldown'
          : collision
          ? 'duplicate-lease-collision'
          : 'timed-rotation-due';
        needsRotation.push({ node, asgn, previousAcc: curAcc, reason, forced });
      } else {
        usedAccountIds.add(curAcc.id);
        if (!timedRotationEnabled) {
          if (asgn.rotateAt) {
            asgn.rotateAt = null;
            mutated = true;
          }
        } else if (!asgn.rotateAt) {
          const baseTs = asgn.assignedAt ? new Date(asgn.assignedAt).getTime() : nowMs;
          asgn.rotateAt = new Date(baseTs + intervalMs).toISOString();
          mutated = true;
        }
        const email = curAcc.accountEmail || curAcc.label || '';
        if (asgn.accountEmail !== email) { asgn.accountEmail = email; mutated = true; }
        if (curAcc.leasedToNodeId !== node.nodeId || curAcc.leasedToNodeName !== node.nodeName) {
          curAcc.leasedToNodeId = node.nodeId;
          curAcc.leasedToNodeName = node.nodeName;
          mutated = true;
        }
      }
    }

    // Pass B: assign or rotate nodes needing a fresh exclusive Gmail lease
    for (const item of needsRotation) {
      const { node, asgn, previousAcc, reason, forced } = item;
      const prevId = asgn.accountId || '';
      const prevEmail = asgn.accountEmail || '';

      if (!policy.autoAssignGmail && !forced && reason !== 'duplicate-lease-collision') {
        continue;
      }

      const cli = asgn.effectiveCli || '';
      const filterPool = (pool, avoidPrev) =>
        pool.filter((a) => {
          if (policy.enforceExclusiveGmailPerNode && usedAccountIds.has(a.id)) return false;
          if (avoidPrev && prevId && a.id === prevId) return false;
          return true;
        });

      const sortCandidates = (list) =>
        [...list].sort((a, b) => {
          const la = a.lastLeasedAt ? new Date(a.lastLeasedAt).getTime() : 0;
          const lb = b.lastLeasedAt ? new Date(b.lastLeasedAt).getTime() : 0;
          if (la !== lb) return la - lb;
          const ra = a.stats?.runs || 0;
          const rb = b.stats?.runs || 0;
          if (ra !== rb) return ra - rb;
          return (a.priority ?? 10) - (b.priority ?? 10);
        });

      const cliMatched = eligibleAccounts.filter((a) => matchesCli(a, cli));
      const basePool = cliMatched.length > 0 ? cliMatched : eligibleAccounts.filter(isFallbackGmailAccount);

      // Prefer a different free account first when rotating
      let candidates = sortCandidates(filterPool(basePool, true));
      let picked = candidates[0] || null;

      if (picked) {
        usedAccountIds.add(picked.id);
        const nowIso = new Date(nowMs).toISOString();
        const nextRotateIso = timedRotationEnabled ? new Date(nowMs + intervalMs).toISOString() : null;

        // Clear previous account's lease marker if it belonged to this node
        if (prevId && prevId !== picked.id) {
          const oldAcc = this.vault.cliAccounts.find((a) => a.id === prevId);
          if (oldAcc && oldAcc.leasedToNodeId === node.nodeId) {
            oldAcc.leasedToNodeId = '';
            oldAcc.leasedToNodeName = '';
          }
        }

        asgn.accountId = picked.id;
        asgn.accountEmail = picked.accountEmail || picked.label || '';
        asgn.assignedAt = nowIso;
        asgn.rotateAt = nextRotateIso;
        if (prevId && prevId !== picked.id) {
          asgn.lastRotatedAt = nowIso;
          asgn.rotationCount = (asgn.rotationCount || 0) + 1;
        }
        picked.lastLeasedAt = nowIso;
        picked.leasedToNodeId = node.nodeId;
        picked.leasedToNodeName = node.nodeName || node.nodeId;
        mutated = true;

        const change = {
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          kind: 'gmail-lease',
          action: prevId ? 'rotated' : 'assigned',
          reason,
          previousAccountId: prevId,
          previousAccountEmail: prevEmail,
          accountId: picked.id,
          accountEmail: asgn.accountEmail,
          effectiveCli: asgn.effectiveCli,
          rotateAt: nextRotateIso
        };
        changes.push(change);

        this.recordLog({
          kind: 'worker-lease',
          engine: asgn.effectiveCli || picked.engine || 'all',
          target: `${node.nodeName} → ${asgn.accountEmail}`,
          status: 'ok',
          message: prevId
            ? `🔄 Đổi Gmail định kỳ (${reason}): ${prevEmail || prevId} → ${asgn.accountEmail} (xoay tiếp sau ${policy.rotateIntervalHours}h)`
            : `🟢 Cấp Gmail độc quyền cho ${node.nodeName}: ${asgn.accountEmail} (CLI: ${asgn.effectiveCli || 'auto'}, xoay sau ${policy.rotateIntervalHours}h)`
        });
      } else if (previousAcc && (!policy.enforceExclusiveGmailPerNode || !usedAccountIds.has(previousAcc.id))) {
        // No other free account exists — keep current healthy account & extend rotation timer
        usedAccountIds.add(previousAcc.id);
        const nextRotateIso = new Date(nowMs + intervalMs).toISOString();
        asgn.rotateAt = nextRotateIso;
        asgn.accountEmail = previousAcc.accountEmail || previousAcc.label || '';
        previousAcc.leasedToNodeId = node.nodeId;
        previousAcc.leasedToNodeName = node.nodeName || node.nodeId;
        mutated = true;

        changes.push({
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          kind: 'gmail-lease',
          action: 'kept-no-alternative',
          reason: `${reason}: chỉ còn 1 Gmail rảnh nên giữ nguyên và gia hạn thêm ${policy.rotateIntervalHours}h`,
          accountId: previousAcc.id,
          accountEmail: asgn.accountEmail,
          effectiveCli: asgn.effectiveCli,
          rotateAt: nextRotateIso
        });
      } else {
        // Previous account is unavailable/collided and no free account left
        if (asgn.accountId || asgn.accountEmail) {
          asgn.accountId = '';
          asgn.accountEmail = '';
          asgn.rotateAt = null;
          mutated = true;
        }
        changes.push({
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          kind: 'gmail-lease',
          action: 'unassigned-no-free-account',
          reason: `${reason}: chưa có đủ tài khoản Gmail rảnh cho máy này`,
          accountId: '',
          accountEmail: '',
          effectiveCli: asgn.effectiveCli
        });
      }
    }

    // 4. Clean stale leasedToNodeId on accounts no longer assigned to any node
    const allAssignedPairs = new Map();
    for (const [nid, asgn] of Object.entries(this.vault.nodeAssignments)) {
      if (asgn?.accountId) allAssignedPairs.set(asgn.accountId, { nodeId: nid, nodeName: asgn.nodeName || nid });
    }
    for (const acc of this.vault.cliAccounts) {
      const owner = allAssignedPairs.get(acc.id);
      const nextNid = owner ? owner.nodeId : '';
      const nextNname = owner ? owner.nodeName : '';
      if ((acc.leasedToNodeId || '') !== nextNid || (acc.leasedToNodeName || '') !== nextNname) {
        acc.leasedToNodeId = nextNid;
        acc.leasedToNodeName = nextNname;
        mutated = true;
      }
    }

    if (mutated) {
      this.save();
    }

    return {
      ok: true,
      changed: changes.length > 0,
      changes,
      assignments: this.getWorkerAssignmentsList(nodes)
    };
  }

  updateWorkerPolicy(patch = {}) {
    const prevHours = this.vault.workerPolicy?.rotateIntervalHours || DEFAULT_WORKER_POLICY.rotateIntervalHours;
    const merged = {
      ...(this.vault.workerPolicy || DEFAULT_WORKER_POLICY),
      ...(patch || {})
    };
    if (patch?.stickyOneGmailPerMachine === undefined && Number(patch?.rotateIntervalHours) > 0) {
      merged.stickyOneGmailPerMachine = false;
    } else if (patch?.stickyOneGmailPerMachine === false && !(Number(merged.rotateIntervalHours) > 0)) {
      merged.rotateIntervalHours = 6;
    }
    const next = normalizeWorkerPolicy(merged);
    this.vault.workerPolicy = next;

    if (next.stickyOneGmailPerMachine) {
      for (const asgn of Object.values(this.vault.nodeAssignments || {})) {
        if (asgn) asgn.rotateAt = null;
      }
    } else {
      const intervalMs = next.rotateIntervalHours * 3600 * 1000;
      const nowMs = Date.now();
      for (const asgn of Object.values(this.vault.nodeAssignments || {})) {
        if (!asgn) continue;
        if (patch?.keepManualLocks !== true) {
          asgn.manualAccountLock = false;
        }
        if (asgn.accountId && (next.rotateIntervalHours !== prevHours || !asgn.rotateAt)) {
          const baseMs = asgn.assignedAt ? new Date(asgn.assignedAt).getTime() : nowMs;
          asgn.rotateAt = new Date(baseMs + intervalMs).toISOString();
        }
      }
    }

    this.save();
    return this.vault.workerPolicy;
  }

  updateWorkerAssignment(nodeId, patch = {}) {
    const nid = String(nodeId || '').trim();
    if (!nid) throw new Error('Thiếu nodeId của máy Worker.');
    if (!this.vault.nodeAssignments || typeof this.vault.nodeAssignments !== 'object') {
      this.vault.nodeAssignments = {};
    }

    const existing = this.vault.nodeAssignments[nid] || {
      nodeId: nid,
      nodeName: String(patch.nodeName || nid),
      platform: String(patch.platform || ''),
      dedicatedCli: 'auto',
      effectiveCli: '',
      accountId: '',
      accountEmail: '',
      assignedAt: null,
      rotateAt: null,
      lastRotatedAt: null,
      rotationCount: 0,
      preferredApiProvider: '',
      preferredApiId: '',
      manualAccountLock: false,
      availableClis: []
    };

    if (patch.nodeName !== undefined) existing.nodeName = String(patch.nodeName || nid).trim();
    if (patch.platform !== undefined) existing.platform = String(patch.platform || '').trim();

    if (patch.dedicatedCli !== undefined) {
      const cli = String(patch.dedicatedCli || 'auto').trim().toLowerCase();
      if (cli === 'auto' || SUPPORTED_CLI_ENGINES.includes(cli)) {
        existing.dedicatedCli = cli;
        if (cli !== 'auto') existing.effectiveCli = cli;
      }
    }

    if (patch.preferredApiProvider !== undefined) {
      existing.preferredApiProvider = String(patch.preferredApiProvider || '').trim().toLowerCase();
    }
    if (patch.preferredApiId !== undefined) {
      existing.preferredApiId = String(patch.preferredApiId || '').trim();
    }
    if (typeof patch.manualAccountLock === 'boolean') {
      existing.manualAccountLock = patch.manualAccountLock;
    }

    if (patch.accountId !== undefined) {
      const nextAccId = String(patch.accountId || '').trim();
      const prevAccId = existing.accountId || '';
      const isStrictSticky = this.vault.workerPolicy?.stickyOneGmailPerMachine !== false;
      const timedRotationEnabled = !isStrictSticky && Number(this.vault.workerPolicy?.rotateIntervalHours) > 0;
      const intervalMs = Math.max(1, Math.min(72, Number(this.vault.workerPolicy?.rotateIntervalHours) || 6)) * 3600 * 1000;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      if (!nextAccId) {
        if (prevAccId) {
          const oldAcc = this.vault.cliAccounts.find((a) => a.id === prevAccId);
          if (oldAcc && oldAcc.leasedToNodeId === nid) {
            oldAcc.leasedToNodeId = '';
            oldAcc.leasedToNodeName = '';
          }
        }
        existing.accountId = '';
        existing.accountEmail = '';
        existing.rotateAt = null;
        existing.manualAccountLock = false;
      } else {
        const targetAcc = this.vault.cliAccounts.find((a) => a.id === nextAccId);
        if (!targetAcc) throw new Error(`Không tìm thấy tài khoản CLI/Gmail: ${nextAccId}`);

        if (prevAccId && prevAccId !== nextAccId) {
          const prevAcc = this.vault.cliAccounts.find((a) => a.id === prevAccId);
          if (prevAcc) {
            throw new Error(`Máy "${existing.nodeName}" đã cố định Email "${prevAcc.accountEmail || prevAcc.label}". Không cho phép đổi trực tiếp — hãy gỡ/xóa Email cũ khỏi máy trước rồi mới chọn Email mới.`);
          }
        }
        const conflictingEntry = Object.entries(this.vault.nodeAssignments || {}).find(
          ([otherId, otherAsgn]) => otherId !== nid && otherAsgn && otherAsgn.accountId === nextAccId
        );
        if (conflictingEntry || (targetAcc.leasedToNodeId && targetAcc.leasedToNodeId !== nid)) {
          const ownerName = conflictingEntry?.[1]?.nodeName || targetAcc.leasedToNodeName || conflictingEntry?.[0] || targetAcc.leasedToNodeId;
          throw new Error(`Email "${targetAcc.accountEmail || targetAcc.label}" đã được dùng cố định bởi máy "${ownerName}". Máy khác không được chọn Email này (phải gỡ/xóa khỏi máy cũ trước).`);
        }

        // Enforce exclusive Gmail lease across nodes by unassigning any other node holding this account (rotate mode)
        if (!isStrictSticky && this.vault.workerPolicy?.enforceExclusiveGmailPerNode !== false) {
          for (const [otherId, otherAsgn] of Object.entries(this.vault.nodeAssignments)) {
            if (otherId !== nid && otherAsgn && otherAsgn.accountId === nextAccId) {
              otherAsgn.accountId = '';
              otherAsgn.accountEmail = '';
              otherAsgn.rotateAt = null;
              this.recordLog({
                kind: 'worker-lease',
                engine: existing.effectiveCli || targetAcc.engine || 'all',
                target: `${otherAsgn.nodeName || otherId} → ${existing.nodeName}`,
                status: 'ok',
                message: `🔀 Chuyển độc quyền Gmail ${targetAcc.accountEmail || targetAcc.label} từ ${otherAsgn.nodeName || otherId} sang ${existing.nodeName} (tránh 2 máy chạy cùng 1 Gmail)`
              });
            }
          }
        }

        if (prevAccId && prevAccId !== nextAccId) {
          const oldAcc = this.vault.cliAccounts.find((a) => a.id === prevAccId);
          if (oldAcc && oldAcc.leasedToNodeId === nid) {
            oldAcc.leasedToNodeId = '';
            oldAcc.leasedToNodeName = '';
          }
          existing.lastRotatedAt = nowIso;
          existing.rotationCount = (existing.rotationCount || 0) + 1;
        }

        existing.accountId = targetAcc.id;
        existing.accountEmail = targetAcc.accountEmail || targetAcc.label || '';
        existing.assignedAt = nowIso;
        existing.rotateAt = timedRotationEnabled ? new Date(nowMs + intervalMs).toISOString() : null;
        if (isStrictSticky && patch.manualAccountLock !== false) {
          existing.manualAccountLock = true;
        }
        targetAcc.lastLeasedAt = nowIso;
        targetAcc.leasedToNodeId = nid;
        targetAcc.leasedToNodeName = existing.nodeName || nid;
      }
    }

    this.vault.nodeAssignments[nid] = existing;
    this.save();
    return this.getWorkerAssignmentsList().find((x) => x.nodeId === nid) || existing;
  }

  applyRemoteWorkerLease(leasePayload = {}) {
    if (!leasePayload || typeof leasePayload !== 'object') {
      throw new Error('Payload worker lease không hợp lệ.');
    }
    const nid = String(leasePayload.nodeId || '').trim();
    const cleanLease = {
      nodeId: nid,
      nodeName: String(leasePayload.nodeName || nid),
      platform: String(leasePayload.platform || ''),
      dedicatedCli: String(leasePayload.dedicatedCli || 'auto'),
      effectiveCli: String(leasePayload.effectiveCli || (leasePayload.dedicatedCli && leasePayload.dedicatedCli !== 'auto' ? leasePayload.dedicatedCli : '')),
      accountId: String(leasePayload.accountId || ''),
      accountEmail: String(leasePayload.accountEmail || ''),
      assignedAt: leasePayload.assignedAt || null,
      rotateAt: leasePayload.rotateAt || null,
      lastRotatedAt: leasePayload.lastRotatedAt || null,
      rotationCount: Math.max(0, Number(leasePayload.rotationCount) || 0),
      preferredApiProvider: String(leasePayload.preferredApiProvider || '').toLowerCase(),
      preferredApiId: String(leasePayload.preferredApiId || ''),
      manualAccountLock: Boolean(leasePayload.manualAccountLock),
      syncedAt: new Date().toISOString()
    };

    this.vault.activeLocalLease = cleanLease;
    if (nid) {
      this.vault.nodeAssignments[nid] = {
        ...(this.vault.nodeAssignments[nid] || {}),
        ...cleanLease
      };
    }

    if (leasePayload.workerPolicy && typeof leasePayload.workerPolicy === 'object') {
      const mergedWp = {
        ...(this.vault.workerPolicy || DEFAULT_WORKER_POLICY),
        ...leasePayload.workerPolicy
      };
      if (leasePayload.workerPolicy.stickyOneGmailPerMachine === undefined && Number(leasePayload.workerPolicy.rotateIntervalHours) > 0) {
        mergedWp.stickyOneGmailPerMachine = false;
      }
      this.vault.workerPolicy = normalizeWorkerPolicy(mergedWp);
    }
    if (leasePayload.cliModelMode && VALID_CLI_MODEL_MODES.has(String(leasePayload.cliModelMode))) {
      this.vault.workerPolicy.cliModelMode = String(leasePayload.cliModelMode);
    }
    if (leasePayload.cliModelPools && typeof leasePayload.cliModelPools === 'object') {
      for (const eng of SUPPORTED_CLI_ENGINES) {
        if (leasePayload.cliModelPools[eng]) {
          this.vault.cliModelPools[eng] = normalizeCliModelPool(eng, leasePayload.cliModelPools[eng]);
        }
      }
    }

    this.save();
    this.recordLog({
      kind: 'worker-lease-sync',
      engine: cleanLease.effectiveCli || 'auto',
      target: `${cleanLease.nodeName || nid || 'local-worker'} (${cleanLease.accountEmail || 'no-gmail'})`,
      status: 'ok',
      message: `📡 Nhận đồng bộ cấu hình Worker từ Hub: CLI=${cleanLease.effectiveCli || cleanLease.dedicatedCli}, Gmail=${cleanLease.accountEmail || 'auto'}, API=${cleanLease.preferredApiProvider || 'shared'}`
    });

    return { ok: true, activeLocalLease: this.vault.activeLocalLease };
  }

  updateCliModelPool(engine, patch = {}) {
    const eng = String(engine || '').trim().toLowerCase();
    if (!SUPPORTED_CLI_ENGINES.includes(eng)) {
      throw new Error(`CLI không hỗ trợ cấu hình model: ${engine}`);
    }
    if (!this.vault.cliModelPools || typeof this.vault.cliModelPools !== 'object') {
      this.vault.cliModelPools = cloneDefaultCliModelPools();
    }
    const prev = normalizeCliModelPool(eng, this.vault.cliModelPools[eng]);
    const nextModels = patch.models !== undefined ? parseModelListInput(patch.models) : prev.models;
    const merged = normalizeCliModelPool(eng, {
      ...prev,
      ...(patch || {}),
      models: nextModels.length > 0 ? nextModels : prev.models
    });
    this.vault.cliModelPools[eng] = merged;
    this.save();
    return merged;
  }

  pickCliModelForTask({ engine, instruction = '', categoryOverride = '', excludeModels = [], modeOverride = '', nodeId = '', account = null } = {}) {
    const eng = String(engine || '').trim().toLowerCase();
    const basePool = this.vault.cliModelPools?.[eng];
    const policy = this.vault.workerPolicy || DEFAULT_WORKER_POLICY;
    const category = categoryOverride || classifyTaskCategory(instruction);

    if (!policy.autoRotateCliModels || !basePool || basePool.enabled === false) {
      return { model: '', fallbackModels: [], category, mode: 'disabled', reason: 'disabled' };
    }

    // Prefer live per-account / per-node verified models from ModelCatalog or discovered accountCliModels!
    const accKey = account?.accountEmail || account?.id || 'default';
    const accEmail = account?.accountEmail || '';
    const liveEntry = this.modelCatalog && typeof this.modelCatalog.getModelsFor === 'function'
      ? this.modelCatalog.getModelsFor({ nodeId, appType: 'cli', app: eng, accountKey: accKey, accountEmail: accEmail })
      : null;

    const accScopeExact = `${String(nodeId || 'any').trim()}::${eng}::${String(accEmail || accKey || 'default').trim().toLowerCase()}`;
    const accScopeAny = `any::${eng}::${String(accEmail || accKey || 'default').trim().toLowerCase()}`;
    const storedAcc = this.vault.accountCliModels?.[accScopeExact] || this.vault.accountCliModels?.[accScopeAny] || null;

    const liveModels = liveEntry?.models?.length
      ? liveEntry.models
      : (storedAcc?.models?.length ? storedAcc.models : null);
    const liveTiers = liveEntry?.models?.length
      ? liveEntry.tiers
      : (storedAcc?.models?.length ? storedAcc.tiers : null);

    const pool = liveModels
      ? {
          ...basePool,
          models: liveModels,
          saver: liveTiers?.saver || liveModels[liveModels.length - 1] || liveModels[0],
          fast: liveTiers?.fast || liveModels[0],
          coding: liveTiers?.coding || liveModels[0],
          reasoning: liveTiers?.reasoning || liveModels[0]
        }
      : basePool;

    const catalogDeprecated = this.modelCatalog && typeof this.modelCatalog.getDeprecatedModelsFor === 'function'
      ? this.modelCatalog.getDeprecatedModelsFor(eng)
      : [];
    const mode = VALID_CLI_MODEL_MODES.has(modeOverride)
      ? modeOverride
      : (VALID_CLI_MODEL_MODES.has(policy.cliModelMode) ? policy.cliModelMode : 'auto_smart');

    const excludeSet = new Set([
      ...(excludeModels || []),
      ...(basePool.deprecated || []),
      ...(liveEntry?.deprecated || []),
      ...(storedAcc?.deprecated || []),
      ...catalogDeprecated
    ].map((m) => String(m || '').trim()).filter(Boolean));
    // Never exclude a model that is explicitly present in fresh liveModels
    if (liveModels) {
      for (const m of liveModels) excludeSet.delete(m);
    }
    // Guard Antigravity CLI (agy): raw Google API IDs like gemini-2.5-pro are invalid for agy CLI!
    const isInvalidForEngine = (m) => {
      if (!m) return true;
      if (eng === 'agy' && /^gemini-[12]\./i.test(m)) return true;
      return false;
    };
    const allModels = [];
    const pushUnique = (m) => {
      const clean = String(m || '').trim();
      if (clean && !isInvalidForEngine(clean) && !allModels.includes(clean)) allModels.push(clean);
    };
    for (const m of (pool.models || [])) pushUnique(m);
    pushUnique(pool.saver);
    pushUnique(pool.fast);
    pushUnique(pool.coding);
    pushUnique(pool.reasoning);
    if (eng === 'agy' && allModels.length === 0) {
      for (const m of CLI_MODEL_DEFAULTS.agy.models) pushUnique(m);
    }

    const pickFirstAllowed = (ordered) => {
      for (const m of ordered) {
        const clean = String(m || '').trim();
        if (clean && !isInvalidForEngine(clean) && !excludeSet.has(clean)) return clean;
      }
      return '';
    };

    let chosen = '';
    if (mode === 'token_saver') {
      chosen = pickFirstAllowed([pool.saver, pool.fast, ...allModels]);
    } else if (mode === 'quality_first') {
      if (category === 'reasoning' || category === 'vision') {
        chosen = pickFirstAllowed([pool.reasoning, pool.coding, ...allModels]);
      } else if (category === 'coding') {
        chosen = pickFirstAllowed([pool.coding, pool.reasoning, ...allModels]);
      } else {
        chosen = pickFirstAllowed([pool.reasoning, pool.coding, pool.fast, ...allModels]);
      }
    } else if (mode === 'round_robin') {
      const rrList = (pool.models && pool.models.length > 0 ? pool.models : allModels).filter((m) => m && !excludeSet.has(m));
      if (rrList.length > 0) {
        const idx = (pool.rrCursor || 0) % rrList.length;
        pool.rrCursor = (idx + 1) % rrList.length;
        chosen = rrList[idx];
      }
    } else {
      // auto_smart (default): fast_chat -> saver/fast, coding -> coding, reasoning/vision -> reasoning
      if (category === 'fast_chat') {
        chosen = pickFirstAllowed([pool.saver, pool.fast, ...allModels]);
      } else if (category === 'coding') {
        chosen = pickFirstAllowed([pool.coding, pool.fast, ...allModels]);
      } else {
        chosen = pickFirstAllowed([pool.reasoning, pool.coding, ...allModels]);
      }
    }

    const fallbackModels = allModels.filter((m) => m !== chosen && !excludeSet.has(m));
    if (chosen) {
      pool.lastModel = chosen;
      if (mode === 'round_robin') {
        this.save();
      }
    }

    return {
      model: chosen || '',
      fallbackModels,
      category,
      mode,
      reason: `${mode}:${category}`
    };
  }

  // =========================================================
  // Smart Selector: Pick next External API Provider (Multi-Token + Worker Affinity!)
  // =========================================================
  selectNextApiProvider({ preferredId = null, preferredProvider = '', workerNodeId = '', meshOnly = false, excludeIds = [] } = {}) {
    const now = Date.now();
    const nid = String(workerNodeId || '').trim();
    const assignment =
      (nid && this.vault.nodeAssignments?.[nid]) ||
      (this.vault.activeLocalLease && (!nid || this.vault.activeLocalLease.nodeId === nid) ? this.vault.activeLocalLease : null);

    const effectivePreferredId = String(preferredId || assignment?.preferredApiId || '').trim();
    const effectivePreferredProvider = String(preferredProvider || assignment?.preferredApiProvider || '').trim().toLowerCase();

    const candidates = this.vault.apiProviders.filter((p) => {
      if (p.enabled === false) return false;
      if (meshOnly && p.shareWithMesh === false) return false;
      if (excludeIds.includes(p.id)) return false;
      if (p.provider !== 'custom' && p.provider !== 'strata' && !decryptSecret(p.apiKeyEnc)) return false;
      if (p.provider === 'strata' && effectivePreferredProvider !== 'strata' && effectivePreferredId !== p.id) return false;
      const cd = p.stats?.cooldownUntil ? new Date(p.stats.cooldownUntil).getTime() : 0;
      if (cd > now) return false;
      if (this.breakers.state(apiProviderKey(p.id), now).state === 'open') return false;
      // Strict worker isolation: tokens explicitly pinned to another worker stay reserved for that worker
      const pinnedNode = String(p.assignedNodeId || '').trim();
      if (pinnedNode && nid && pinnedNode !== nid) return false;
      return true;
    });

    if (candidates.length === 0) return null;

    if (!this.vault.rotation.rrBucketCursors || typeof this.vault.rotation.rrBucketCursors !== 'object') {
      this.vault.rotation.rrBucketCursors = {};
    }

    const strategy = this.vault.rotation.strategy || 'round-robin';
    const pickFromBucket = (bucket, bucketKey) => {
      if (!bucket || bucket.length === 0) return null;
      if (strategy === 'priority-failover') {
        const sorted = [...bucket].sort((a, b) => (a.priority ?? 10) - (b.priority ?? 10));
        return sorted[0];
      }
      if (strategy === 'least-used') {
        const sorted = [...bucket].sort((a, b) => (a.stats?.requests || 0) - (b.stats?.requests || 0));
        return sorted[0];
      }
      if (strategy === 'smart-score') {
        const sorted = [...bucket].sort((a, b) =>
          this.telemetry.score(`api:${b.id}`) - this.telemetry.score(`api:${a.id}`) ||
          (a.stats?.requests || 0) - (b.stats?.requests || 0)
        );
        return sorted[0] || null;
      }
      const cur = this.vault.rotation.rrBucketCursors[bucketKey] || 0;
      const idx = cur % bucket.length;
      this.vault.rotation.rrBucketCursors[bucketKey] = (idx + 1) % Math.max(1, bucket.length);
      this.vault.rotation.rrApiCursor = (this.vault.rotation.rrApiCursor || 0) + 1;
      return bucket[idx];
    };

    const pickFastFirst = (bucket, bucketKey) => {
      if (!bucket || bucket.length === 0) return null;
      if (effectivePreferredProvider === 'freellmapi') return pickFromBucket(bucket, bucketKey);
      const direct = bucket.filter((p) => p.provider !== 'freellmapi');
      if (direct.length > 0) {
        const healthyDirect = direct.filter((p) => !p.stats?.lastError);
        if (healthyDirect.length > 0) return pickFromBucket(healthyDirect, `${bucketKey}:healthy`);
        return pickFromBucket(direct, `${bucketKey}:direct`);
      }
      return pickFromBucket(bucket, `${bucketKey}:flm`);
    };

    // Tier 1: Exact preferredId
    if (effectivePreferredId) {
      const exact = candidates.find((p) => p.id === effectivePreferredId);
      if (exact) return exact;
    }

    const isShared = (p) => !String(p.assignedNodeId || '').trim();
    const isDedicatedForWorker = (p) => Boolean(nid && String(p.assignedNodeId || '').trim() === nid);
    const matchesPrefProvider = (p) => Boolean(effectivePreferredProvider && String(p.provider || '').toLowerCase() === effectivePreferredProvider);

    // Tier 2: Dedicated tokens assigned to this worker matching preferredProvider
    if (nid && effectivePreferredProvider) {
      const b2 = candidates.filter((p) => isDedicatedForWorker(p) && matchesPrefProvider(p));
      if (b2.length > 0) return pickFastFirst(b2, `node:${nid}:prov:${effectivePreferredProvider}`);
    }

    // Tier 3: Shared tokens matching preferredProvider (e.g. Worker prefers Kimi/Kiwi -> Kimi #1 -> Kimi #2 -> Kimi #3!)
    if (effectivePreferredProvider) {
      const b3 = candidates.filter((p) => isShared(p) && matchesPrefProvider(p));
      if (b3.length > 0) return pickFastFirst(b3, `shared:prov:${effectivePreferredProvider}`);
    }

    // Tier 4: Dedicated tokens assigned to this worker (any provider)
    if (nid) {
      const b4 = candidates.filter(isDedicatedForWorker);
      if (b4.length > 0) return pickFastFirst(b4, `node:${nid}:any`);
    }

    // Tier 5: Remaining shared tokens (failover across shared pool)
    const b5 = candidates.filter(isShared);
    if (b5.length > 0) return pickFastFirst(b5, 'shared:any');

    // Tier 6: Fallback if workerNodeId was empty and only worker-assigned tokens exist
    if (!nid) {
      return pickFastFirst(candidates, 'global:any');
    }

    return null;
  }

  // =========================================================
  // Execute Chat Completion against External API Pool (with Automatic Failover & Rotation!)
  // =========================================================
  // One provider call: bounded concurrency, safe retries, clear HTTP errors.
  async requestProviderChat({ prov, apiKey, useModel, chatMessages, imageParts = [], temperature = 0.2, timeoutMs = 90000, stallTimeoutMs = 0, signal = null }) {
    const rotation = this.vault.rotation || {};
    const attempts = Math.max(1, Math.min(4, Number(rotation.retryAttempts) || DEFAULT_API_RETRY_ATTEMPTS));
    const baseDelayMs = Math.max(50, Math.min(5000, Number(rotation.retryBaseDelayMs) || 400));
    const maxDelayMs = Math.max(baseDelayMs, Math.min(15000, Number(rotation.retryMaxDelayMs) || 4000));
    let requestTimeoutMs = Math.max(1000, Math.min(600000, Number(timeoutMs) || 90000));
    if (prov?.provider === 'freellmapi') {
      requestTimeoutMs = Math.min(requestTimeoutMs, 20000);
    }
    const rawStall = Number(stallTimeoutMs) || Number(rotation.apiStallTimeoutMs) || Number(process.env.TUNLINK_API_STALL_TIMEOUT_MS) || 28000;
    const effStallMs = Math.max(20, Math.min(requestTimeoutMs, rawStall));

    return withRetry(async () => {
      // Slot is always released in finally, including timeout / abort / parse failure.
      const release = await this.apiCallSlots.acquire({ timeoutMs: this.apiCallSlotTimeoutMs });
      const reqCtrl = new AbortController();
      const onCallerAbort = () => reqCtrl.abort(signal?.reason || new Error('ABORTED'));
      if (signal) {
        if (signal.aborted) reqCtrl.abort(signal.reason || new Error('ABORTED'));
        else signal.addEventListener('abort', onCallerAbort, { once: true });
      }
      const totalTimer = setTimeout(() => {
        const tErr = new Error(`Timeout gọi API sau ${Math.round(requestTimeoutMs / 1000)}s`);
        tErr.name = 'TimeoutError';
        tErr.code = 'API_TIMEOUT';
        reqCtrl.abort(tErr);
      }, requestTimeoutMs);
      totalTimer.unref?.();
      let firstByteTimer = null;
      const clearFirstByteTimer = () => {
        if (firstByteTimer) { clearTimeout(firstByteTimer); firstByteTimer = null; }
      };
      const firstByteMs = stallTimeoutMs > 0 ? effStallMs : Math.min(requestTimeoutMs, Math.max(effStallMs, 30000));
      firstByteTimer = setTimeout(() => {
        const sErr = new Error(`API không phản hồi (stall > ${firstByteMs}ms)`);
        sErr.code = 'API_STREAM_STALL';
        reqCtrl.abort(sErr);
      }, firstByteMs);

      try {
        let reply = '';
        let estTokens = 0;

        if (prov.protocol === 'anthropic') {
          const built = buildProviderMultimodalMessages(chatMessages, imageParts, 'anthropic');
          const sysMsgs = built.system;
          const nonSys = built.messages;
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
              messages: nonSys.length > 0 ? nonSys : [{ role: 'user', content: extractTextFromMessageContent(chatMessages[0]?.content) || 'Hello' }]
            }),
            signal: reqCtrl.signal
          });
          clearFirstByteTimer();
          const rawText = await readResponseTextWithStallTimeout(res, effStallMs, reqCtrl);
          if (!res.ok) {
            let errDetail = rawText.slice(0, 300);
            try {
              const parsed = JSON.parse(rawText);
              const first = Array.isArray(parsed) ? parsed[0] : parsed;
              const msg = first?.error?.message || (typeof first?.error === 'string' ? first.error : '') || first?.message;
              if (msg) errDetail = String(msg).slice(0, 300);
            } catch {}
            throw new HttpStatusError(res.status, `HTTP ${res.status}: ${errDetail}`, {
              retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after'))
            });
          }
          const data = parseProviderJson(rawText, res);
          reply = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
          estTokens = (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0);
        } else {
          // OpenAI-compatible (OpenAI, Gemini OpenAI endpoint, OpenRouter, Groq, DeepSeek, Kimi, Grok, Custom)
          const built = buildProviderMultimodalMessages(chatMessages, imageParts, 'openai');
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
              messages: built.messages
            }),
            signal: reqCtrl.signal
          });
          clearFirstByteTimer();
          const rawText = await readResponseTextWithStallTimeout(res, effStallMs, reqCtrl);
          if (!res.ok) {
            let errDetail = rawText.slice(0, 300);
            try {
              const parsed = JSON.parse(rawText);
              const first = Array.isArray(parsed) ? parsed[0] : parsed;
              const msg = first?.error?.message || (typeof first?.error === 'string' ? first.error : '') || first?.detail || first?.message;
              if (msg) errDetail = String(msg).slice(0, 300);
            } catch {}
            throw new HttpStatusError(res.status, `HTTP ${res.status}: ${errDetail}`, {
              retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after'))
            });
          }
          const data = parseProviderJson(rawText, res);
          const content = data.choices?.[0]?.message?.content ?? data.choices?.[0]?.message?.reasoning_content ?? data.message?.content ?? '';
          reply = Array.isArray(content) ? content.map((part) => part?.text || '').join('') : String(content || '');
          estTokens = data.usage?.total_tokens
            || Math.ceil((JSON.stringify(built.messages).length + reply.length) / 4);
        }

        return { reply: String(reply || '').trim(), estTokens };
      } catch (err) {
        if (reqCtrl.signal.aborted && reqCtrl.signal.reason?.code === 'API_STREAM_STALL') {
          throw reqCtrl.signal.reason;
        }
        throw err;
      } finally {
        clearFirstByteTimer();
        clearTimeout(totalTimer);
        if (signal) signal.removeEventListener('abort', onCallerAbort);
        release();
      }
    }, {
      attempts,
      baseDelayMs,
      maxDelayMs,
      shouldRetry: (err) => err?.status !== 429 && err?.code !== 'API_STREAM_STALL' && err?.code !== 'API_TIMEOUT' && isRetryableError(err),
      onRetry: ({ attempt, delayMs, error }) => {
        try {
          this.recordLog({
            kind: 'external-api',
            engine: prov.provider,
            target: `${prov.name} (${useModel})`,
            status: 'retry',
            message: `Thử lại lần ${attempt} sau ${delayMs}ms do: ${String(error.message || error).slice(0, 160)}`
          });
        } catch {}
      }
    });
    this.responseCache = new ResponseCache({
      maxEntries: 500,
      ttlMs: 5 * 60 * 1000,
      persistPath: this.isTest ? null : path.join(path.dirname(this.vaultPath), 'response-cache.json')
    });
    this.dynamicSlots = new DynamicSlotQueue({
      limit,
      name: 'ai-pool-dynamic',
      leaseTimeoutMs: this.apiCallSlotTimeoutMs + 120000,
      orphanSweepIntervalMs: 20000
    });
  }

  getAntiBanTelemetry({ now } = {}) {
    return this.antiBanPacer.getTelemetry({ now });
  }

  async callExternalApi({
    messages = [],
    prompt = '',
    imageParts = [],
    model = '',
    providerId = '',
    preferredProvider = '',
    workerNodeId = '',
    meshRequest = false,
    strictProviderId = false,
    temperature = 0.2,
    timeoutMs = 90000,
    stallTimeoutMs = 0,
    stallCooldownMs = 0,
    signal = null
  } = {}) {
    const chatMessages = messages.length > 0 ? messages : [{ role: 'user', content: String(prompt || '') }];
    const triedIds = [];
    const trail = [];
    let lastErr = null;
    const workerTag = workerNodeId ? ` [${workerNodeId}]` : '';

    const maxAttempts = strictProviderId && providerId ? 1 : Math.max(1, this.vault.apiProviders.length);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) {
        const abortErr = signal.reason instanceof Error ? signal.reason : new Error('Đã hủy gọi External API.');
        abortErr.name = abortErr.name || 'AbortError';
        abortErr.failoverSteps = [...trail];
        abortErr.failoverTrail = formatFailoverTrail(trail);
        throw abortErr;
      }
      let prov = null;
      if (strictProviderId && providerId) {
        prov = (this.vault.apiProviders || []).find((p) => p && p.id === providerId) || null;
        if (!prov) throw new Error('Không tìm thấy API Provider để kiểm tra.');
      } else {
        prov = this.selectNextApiProvider({
          preferredId: attempt === 0 ? providerId : '',
          preferredProvider,
          workerNodeId,
          meshOnly: meshRequest,
          excludeIds: triedIds
        });
        if (!prov) break;
      }
      triedIds.push(prov.id);

      const cbKey = apiProviderKey(prov.id);
      const provTag = String(prov.provider || prov.name || prov.id).toLowerCase();
      if (!strictProviderId && !this.breakers.allow(cbKey)) {
        trail.push(`API[${provTag}:cooldown]`);
        lastErr = new Error(`Nguồn ${prov.name} đang tạm ngắt bởi circuit breaker; chuyển nguồn khác.`);
        continue;
      }
      if (!strictProviderId && attempt < maxAttempts - 1) {
        const pace = this.antiBanPacer.canDispatch(prov.id, prov.provider);
        if (!pace.ok) {
          trail.push(`API[${provTag}:paced]`);
          lastErr = new Error(`Nguồn ${prov.name} đang được giãn nhịp chống ban (${pace.reason}, chờ ${Math.ceil(pace.waitMs / 1000)}s); chuyển nguồn khác.`);
          continue;
        }
      }

      const apiKey = decryptSecret(prov.apiKeyEnc);
      let activeModel = (attempt === 0 && model) ? model : prov.model;
      const startedAt = Date.now();
      prov.stats = prov.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 };
      prov.stats.requests += 1;
      prov.stats.lastUsedAt = new Date().toISOString();
      this.antiBanPacer.recordDispatch(prov.id, prov.provider);

      try {
        let chatOut;
        try {
          chatOut = await this.requestProviderChat({
            prov,
            apiKey,
            useModel: activeModel,
            chatMessages,
            imageParts,
            temperature,
            timeoutMs,
            stallTimeoutMs,
            signal
          });
        } catch (firstErr) {
          const msg = String(firstErr?.message || '');
          const isModelUnavailable = (prov.provider === 'gemini' || prov.provider === 'openrouter' || prov.provider === 'nvidia')
            && !model
            && /HTTP (404|410)/i.test(msg)
            && /no longer available|end of life|gone|NOT_FOUND|not found|no provider serves/i.test(msg);
          if (!isModelUnavailable) throw firstErr;
          const fallbackPool = API_PROVIDER_PRESETS[prov.provider]?.models || ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];
          const candidates = fallbackPool.filter((m) => m && m !== activeModel);
          let resolvedOut = null;
          for (const fbModel of candidates) {
            try {
              resolvedOut = await this.requestProviderChat({
                prov,
                apiKey,
                useModel: fbModel,
                chatMessages,
                imageParts,
                temperature,
                timeoutMs,
                stallTimeoutMs,
                signal
              });
              activeModel = fbModel;
              prov.model = fbModel;
              break;
            } catch (fbErr) {
              if (!/HTTP (404|410)/i.test(String(fbErr?.message || ''))) {
                throw fbErr;
              }
            }
          }
          if (!resolvedOut) throw firstErr;
          chatOut = resolvedOut;
        }
        const { reply, estTokens } = chatOut;

        const elapsedMs = Math.max(1, Date.now() - startedAt);
        prov.stats.success += 1;
        prov.stats.estTokens = (prov.stats.estTokens || 0) + estTokens;
        prov.stats.lastLatencyMs = elapsedMs;
        prov.stats.avgLatencyMs = prov.stats.avgLatencyMs
          ? Math.round(prov.stats.avgLatencyMs * 0.7 + elapsedMs * 0.3)
          : elapsedMs;
        if (estTokens > 0) {
          prov.stats.tokensPerSec = Math.round(((estTokens / elapsedMs) * 1000) * 10) / 10;
        }
        prov.stats.lastError = null;
        prov.stats.cooldownUntil = null;
        this.save();
        this.breakers.success(cbKey);
        this.antiBanPacer.recordSuccess(prov.id);
        this.telemetry.record({ key: `api:${prov.id}`, ok: true, latencyMs: elapsedMs, tokens: estTokens });
        trail.push(`API[${provTag}:ok]`);
        const failoverTrail = formatFailoverTrail(trail);

        this.recordLog({
          kind: 'external-api',
          engine: prov.provider,
          target: `${prov.name} (${activeModel})${workerTag}`,
          status: 'ok',
          durationMs: Date.now() - startedAt,
          estTokens,
          message: trail.length > 1
            ? `${failoverTrail}${workerTag}`
            : (meshRequest ? `Phục vụ máy Worker${workerTag || ' trong mạng'}` : `Gọi API thành công${workerTag}`)
        });

        return {
          ok: true,
          providerId: prov.id,
          providerName: prov.name,
          provider: prov.provider,
          model: activeModel,
          reply,
          estTokens,
          durationMs: Date.now() - startedAt,
          failoverSteps: [...trail],
          failoverTrail
        };
      } catch (err) {
        lastErr = err;
        if (signal?.aborted) {
          err.failoverSteps = [...trail];
          err.failoverTrail = formatFailoverTrail(trail);
          throw err;
        }
        const errMsg = String(err.message || err).slice(0, 220);
        prov.stats.errors = (prov.stats.errors || 0) + 1;
        prov.stats.lastError = errMsg;

        // Auto-cooldown on rate-limit / quota / 429 / auth failure / stall / timeout so pool immediately rotates!
        const rateLimited = isRateLimitError(errMsg) || /HTTP (401|402|403|429)/i.test(errMsg);
        const isStall = err?.code === 'API_STREAM_STALL' || /stall|đứng stream|không có token/i.test(errMsg);
        const isTimeout = err?.code === 'API_TIMEOUT' || err?.name === 'TimeoutError' || /timeout|timed out/i.test(errMsg);
        const errTag = rateLimited ? (/\b429\b/.test(errMsg) ? '429' : 'quota') : (isStall ? 'stall' : (isTimeout ? 'timeout' : (err?.status ? `http${err.status}` : 'err')));
        trail.push(`API[${provTag}:${errTag}]`);

        const cdMin = Math.max(5, Number(this.vault.rotation.cooldownMinutes) || 30);
        const cdMs = rateLimited
          ? cdMin * 60 * 1000
          : (isStall || isTimeout)
            ? (Number(stallCooldownMs) > 0 ? Number(stallCooldownMs) : Math.min(cdMin * 60 * 1000, 120_000))
            : 0;
        if (cdMs > 0) {
          prov.stats.cooldownUntil = new Date(Date.now() + cdMs).toISOString();
        }
        this.breakers.failure(cbKey, {
          rateLimit: rateLimited || isStall || isTimeout,
          cooldownMs: cdMs,
          error: errMsg
        });
        if (rateLimited) {
          this.antiBanPacer.recordRateLimit(prov.id, { retryAfterMs: cdMs });
        }
        this.telemetry.record({
          key: `api:${prov.id}`,
          ok: false,
          latencyMs: Date.now() - startedAt,
          error: errMsg
        });
        this.save();

        this.recordLog({
          kind: 'external-api',
          engine: prov.provider,
          target: `${prov.name} (${activeModel})${workerTag}`,
          status: 'failover',
          message: `Chuyển xoay vòng${workerTag} [${errTag}]: ${errMsg}`
        });
      }
    }

    trail.push('API[exhausted]');
    const exhaustedErr = new Error(
      lastErr
        ? `Tất cả External API đều lỗi hoặc hết hạn mức. Lỗi cuối: ${lastErr.message}`
        : 'Chưa có External API nào đang bật (hoặc tất cả đang trong thời gian chờ cooldown).'
    );
    exhaustedErr.code = 'EXTERNAL_API_EXHAUSTED';
    exhaustedErr.failoverSteps = [...trail];
    exhaustedErr.failoverTrail = formatFailoverTrail(trail);
    throw exhaustedErr;
  }

  // =========================================================
  // Smart Selector: Pick next CLI Account & CLI Engine Rotation Plan
  // =========================================================
  selectAccountForEngine(engine, excludeIds = []) {
    const now = Date.now();
    const candidates = this.vault.cliAccounts.filter((a) => {
      if ((a.engine !== engine && a.engine !== 'all' && !normalizeAccountPlatforms(a)[engine]) || a.enabled === false) return false;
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
   * - Respects per-machine dedicated CLI, exclusive Gmail lease (no two machines on same Gmail),
   *   and automatic CLI model rotation (token-saving / task-fit).
   */
  buildCliRotationPlan({ requestedEngine = 'auto-rotate', availableClis = [], nodeId = '', instruction = '', allowCrossCliFailover = true } = {}) {
    const ALL_CLI_ENGINES = [...SUPPORTED_CLI_ENGINES, 'openclaw', 'hermes'];
    const installedSet = new Set((Array.isArray(availableClis) ? availableClis : []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean));
    const plan = [];
    const now = Date.now();
    const nid = String(nodeId || '').trim();
    const policy = this.vault.workerPolicy || DEFAULT_WORKER_POLICY;
    const assignment =
      (nid && this.vault.nodeAssignments?.[nid]) ||
      (this.vault.activeLocalLease && (!nid || this.vault.activeLocalLease.nodeId === nid) ? this.vault.activeLocalLease : null);

    // Collect accounts & CLIs exclusively held by OTHER machines so we never collide!
    const otherNodeLeasedAccountIds = new Set();
    const otherNodeDedicatedClis = new Set();
    for (const [otherId, asgn] of Object.entries(this.vault.nodeAssignments || {})) {
      if (!asgn || (nid && otherId === nid)) continue;
      if (policy.enforceExclusiveGmailPerNode !== false && asgn.accountId) {
        otherNodeLeasedAccountIds.add(asgn.accountId);
      }
      if (policy.enforceExclusiveCliPerNode !== false) {
        const otherCli = (asgn.dedicatedCli && asgn.dedicatedCli !== 'auto') ? asgn.dedicatedCli : asgn.effectiveCli;
        if (otherCli && ALL_CLI_ENGINES.includes(otherCli)) {
          otherNodeDedicatedClis.add(otherCli);
        }
      }
    }

    const baseCliOrder = [...(this.vault.rotation.cliOrder || SUPPORTED_CLI_ENGINES)];
    for (const e of ALL_CLI_ENGINES) {
      if (!baseCliOrder.includes(e)) baseCliOrder.push(e);
    }

    const installedPool = [];
    for (const e of baseCliOrder) {
      if (installedSet.size === 0 ? SUPPORTED_CLI_ENGINES.includes(e) : installedSet.has(e)) {
        installedPool.push(e);
      }
    }
    for (const e of installedSet) {
      if (ALL_CLI_ENGINES.includes(e) && !installedPool.includes(e)) {
        installedPool.push(e);
      }
    }

    let engineOrder = [];
    const reqEng = String(requestedEngine || 'auto-rotate').trim().toLowerCase();
    if (reqEng === 'auto-rotate') {
      const list = installedPool;
      const workerDedicatedCli =
        assignment?.dedicatedCli && assignment.dedicatedCli !== 'auto'
          ? assignment.dedicatedCli
          : (assignment?.effectiveCli || '');

      if (list.length > 0) {
        if (workerDedicatedCli && list.includes(workerDedicatedCli)) {
          const rest = list.filter((e) => e !== workerDedicatedCli);
          const nonCollidingRest = rest.filter((e) => !otherNodeDedicatedClis.has(e));
          const collidingRest = rest.filter((e) => otherNodeDedicatedClis.has(e));
          engineOrder = [workerDedicatedCli, ...nonCollidingRest, ...collidingRest];
        } else {
          const nonColliding = list.filter((e) => !otherNodeDedicatedClis.has(e));
          const colliding = list.filter((e) => otherNodeDedicatedClis.has(e));
          const primaryList = nonColliding.length > 0 ? nonColliding : list;
          const strategy = this.vault.rotation.strategy || 'round-robin';
          let orderedPrimary = [...primaryList];
          if (strategy === 'round-robin' && primaryList.length > 1) {
            const startIdx = (this.vault.rotation.rrCliCursor || 0) % primaryList.length;
            this.vault.rotation.rrCliCursor = (startIdx + 1) % primaryList.length;
            orderedPrimary = [...primaryList.slice(startIdx), ...primaryList.slice(0, startIdx)];
          }
          engineOrder = nonColliding.length > 0 ? [...orderedPrimary, ...colliding] : orderedPrimary;
        }
      }
    } else if (ALL_CLI_ENGINES.includes(reqEng)) {
      if (allowCrossCliFailover !== false) {
        const rest = installedPool.filter((e) => e !== reqEng);
        const nonColliding = rest.filter((e) => !otherNodeDedicatedClis.has(e));
        const colliding = rest.filter((e) => otherNodeDedicatedClis.has(e));
        if (installedSet.size > 0 && !installedSet.has(reqEng)) {
          engineOrder = [...nonColliding, ...colliding];
        } else {
          engineOrder = [reqEng, ...nonColliding, ...colliding];
        }
      } else {
        engineOrder = [reqEng];
      }
    }

    const isEngineBreakerOpen = (eng) => {
      try {
        return this.breakers?.state?.(cliAccountKey(eng, ''))?.state === 'open';
      } catch {
        return false;
      }
    };
    const matchingEnabledAccountsFor = (eng) =>
      (this.vault.cliAccounts || []).filter((a) => {
        if (!a || a.enabled === false) return false;
        if (otherNodeLeasedAccountIds.has(a.id)) return false;
        return a.engine === 'all' || a.engine === eng || Boolean(normalizeAccountPlatforms(a)[eng]);
      });
    const hasConfiguredAccounts = (eng) => matchingEnabledAccountsFor(eng).length > 0;
    const allConfiguredAccountsInCooldown = (eng) => {
      const accs = matchingEnabledAccountsFor(eng);
      if (accs.length === 0) return false;
      return accs.every((a) => {
        const cd = a.stats?.cooldownUntil ? new Date(a.stats.cooldownUntil).getTime() : 0;
        if (cd > now) return true;
        return this.breakers?.state?.(cliAccountKey(eng, a.id))?.state === 'open';
      });
    };

    // Stable re-ordering: deprioritize engines whose circuit breaker is open or all configured accounts are cooling down
    if (engineOrder.length > 1) {
      const healthyOrder = [];
      const degradedOrder = [];
      for (const eng of engineOrder) {
        if (isEngineBreakerOpen(eng) || allConfiguredAccountsInCooldown(eng)) {
          degradedOrder.push(eng);
        } else {
          healthyOrder.push(eng);
        }
      }
      engineOrder = [...healthyOrder, ...degradedOrder];
    }

    const safeAntiBan = this.vault.rotation.safeAntiBan !== false;
    for (const eng of engineOrder) {
      const attachModel = (account) => {
        const modelPick = this.pickCliModelForTask({ engine: eng, instruction, nodeId: nid, account });
        const overrideModel = String(account?.modelOverride || '').trim();
        const primaryModel = overrideModel || modelPick.model || '';
        const fallbacks = [];
        if (overrideModel && modelPick.model && modelPick.model !== overrideModel) {
          fallbacks.push(modelPick.model);
        }
        for (const fm of (modelPick.fallbackModels || [])) {
          if (fm && fm !== primaryModel && !fallbacks.includes(fm)) fallbacks.push(fm);
        }
        return {
          engine: eng,
          account,
          accountId: account?.id || null,
          model: primaryModel,
          fallbackModels: fallbacks,
          modelMeta: modelPick
        };
      };

      const excludeBase = [...otherNodeLeasedAccountIds];
      let leasedAcc = null;
      if (assignment?.accountId) {
        const candidate = this.vault.cliAccounts.find((a) => a.id === assignment.accountId);
        if (candidate && candidate.enabled !== false && !otherNodeLeasedAccountIds.has(candidate.id)) {
          const cd = candidate.stats?.cooldownUntil ? new Date(candidate.stats.cooldownUntil).getTime() : 0;
          const matchesEng = candidate.engine === 'all' || candidate.engine === eng || normalizeAccountPlatforms(candidate)[eng];
          if (cd <= now && matchesEng && this.breakers?.state?.(cliAccountKey(eng, candidate.id))?.state !== 'open') {
            leasedAcc = candidate;
          }
        }
      }

      if (leasedAcc) {
        plan.push(attachModel(leasedAcc));
        if (!safeAntiBan && !(policy.stickyOneGmailPerMachine !== false && assignment?.accountId)) {
          const usedAccIds = [...excludeBase, leasedAcc.id];
          let picked = this.selectAccountForEngine(eng, usedAccIds);
          while (picked) {
            usedAccIds.push(picked.id);
            plan.push(attachModel(picked));
            picked = this.selectAccountForEngine(eng, usedAccIds);
          }
        }
      } else if (!(policy.stickyOneGmailPerMachine !== false && assignment?.accountId)) {
        const usedAccIds = [...excludeBase];
        let picked = this.selectAccountForEngine(eng, usedAccIds);
        if (picked) {
          if (safeAntiBan) {
            plan.push(attachModel(picked));
          } else {
            while (picked) {
              usedAccIds.push(picked.id);
              plan.push(attachModel(picked));
              picked = this.selectAccountForEngine(eng, usedAccIds);
            }
          }
        } else if (!allConfiguredAccountsInCooldown(eng) && !isEngineBreakerOpen(eng) && !hasConfiguredAccounts(eng)) {
          plan.push(attachModel(null));
        }
      }
    }

    this.save();
    return plan;
  }

  reportCliResult({ engine, accountId = null, ok, missingBinary = false, output = '', durationMs = 0 }) {
    const acc = accountId ? this.vault.cliAccounts.find((a) => a.id === accountId) : null;
    const isMissingBin = !ok && (Boolean(missingBinary) || isMissingCliBinaryError(output));
    const hitLimit = !ok && !isMissingBin && isRateLimitError(output);
    const cdMin = Math.max(5, Number(this.vault.rotation.cooldownMinutes) || 30);

    if (acc) {
      acc.stats = acc.stats || { runs: 0, success: 0, rateLimits: 0, errors: 0 };
      if (!isMissingBin) {
        acc.stats.runs += 1;
        acc.stats.lastUsedAt = new Date().toISOString();
      }
      if (ok) {
        acc.stats.success += 1;
        acc.stats.lastError = null;
      } else if (!isMissingBin) {
        acc.stats.errors += 1;
        acc.stats.lastError = String(output || 'CLI error').slice(0, 220);
        if (hitLimit) {
          acc.stats.rateLimits = (acc.stats.rateLimits || 0) + 1;
          acc.stats.cooldownUntil = new Date(Date.now() + cdMin * 60 * 1000).toISOString();
        }
      }
      this.save();
    }

    const cbKey = cliAccountKey(engine, acc?.id || '');
    const duration = Math.max(0, Number(durationMs) || 0);
    if (ok) {
      this.breakers.success(cbKey);
      this.breakers.success(cliAccountKey(engine, ''));
      this.telemetry.record({ key: `cli:${engine}${acc ? `:${acc.id}` : ''}`, ok: true, latencyMs: duration });
    } else if (isMissingBin) {
      this.breakers.failure(cliAccountKey(engine, ''), {
        rateLimit: false,
        cooldownMs: 0,
        error: `${engine} chưa cài trên máy này — bỏ qua`
      });
    } else {
      this.breakers.failure(cbKey, {
        rateLimit: hitLimit,
        cooldownMs: hitLimit ? cdMin * 60 * 1000 : 0,
        error: String(output || 'CLI error')
      });
      if (acc && hitLimit) {
        const now = Date.now();
        const remainingHealthy = (this.vault.cliAccounts || []).some((a) => {
          if (!a || a.enabled === false || a.id === acc.id) return false;
          const matches = a.engine === 'all' || a.engine === engine || Boolean(normalizeAccountPlatforms(a)[engine]);
          if (!matches) return false;
          const cd = a.stats?.cooldownUntil ? new Date(a.stats.cooldownUntil).getTime() : 0;
          return cd <= now && this.breakers?.state?.(cliAccountKey(engine, a.id))?.state !== 'open';
        });
        if (!remainingHealthy) {
          this.breakers.failure(cliAccountKey(engine, ''), {
            rateLimit: true,
            cooldownMs: cdMin * 60 * 1000,
            error: String(output || 'CLI quota exhausted')
          });
        }
      }
      this.telemetry.record({ key: `cli:${engine}${acc ? `:${acc.id}` : ''}`, ok: false, latencyMs: duration, error: output });
    }

    this.recordLog({
      kind: 'cli-rotate',
      engine,
      target: acc ? `${acc.label} (${engine})` : `${engine} (mặc định)`,
      status: ok ? 'ok' : (isMissingBin ? 'skipped' : (hitLimit ? 'rate-limit' : 'error')),
      durationMs,
      message: ok
        ? 'Hoàn thành bằng CLI'
        : (isMissingBin
          ? `${engine} chưa cài trên máy này — bỏ qua`
          : (hitLimit ? 'Chạm giới hạn token/quota → đưa vào cooldown & xoay vòng' : String(output || '').slice(0, 140)))
    });

    return { hitLimit, missingBinary: isMissingBin };
  }

  saveGeneratedImageBase64({ base64, mimeType = 'image/png' } = {}) {
    const clean = String(base64 || '').replace(/^data:(?:image|video)\/[a-z0-9.+-]+;base64,/i, '').trim();
    if (!clean) throw new Error('Thiếu dữ liệu base64 của ảnh/video.');
    const buf = Buffer.from(clean, 'base64');
    return saveGeneratedImageBuffer({ buffer: buf, mimeType });
  }

  listGeneratedImages(limit = 24) {
    const dir = ensureGeneratedImagesDir();
    const max = Math.max(1, Math.min(100, Number(limit) || 24));
    try {
      return fs.readdirSync(dir)
        .filter((f) => /^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i.test(f))
        .map((f) => {
          const st = fs.statSync(path.join(dir, f));
          return {
            fileName: f,
            imageUrl: `/api/ai-pool/images/${encodeURIComponent(f)}`,
            sizeBytes: st.size,
            createdAt: new Date(st.mtimeMs).toISOString(),
            _mtime: st.mtimeMs
          };
        })
        .sort((a, b) => b._mtime - a._mtime)
        .slice(0, max)
        .map(({ _mtime, ...rest }) => rest);
    } catch {
      return [];
    }
  }

  async generateImage({
    prompt = '',
    model = '',
    aspectRatio = '1:1',
    size = '1024x1024',
    providerId = '',
    preferredProvider = '',
    channel = 'auto',
    workerNodeId = '',
    meshRequest = false,
    includeBase64 = false,
    openUrlFn = null,
    setClipboardFn = null,
    fetchFn = fetch
  } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      throw new Error('Vui lòng nhập mô tả ảnh (prompt).');
    }

    const startedAt = Date.now();
    const wantChannel = String(channel || 'auto').toLowerCase();
    const workerTag = workerNodeId ? ` [${workerNodeId}]` : '';
    let lastErr = null;

    // Path A: Free Gemini/Imagen API or OpenAI-compatible / OpenRouter Image API
    if (wantChannel !== 'web') {
      const now = Date.now();
      const rankWeight = { gemini: 0, openai: 1, openrouter: 2, together: 3, fireworks: 4, huggingface: 5, custom: 6 };
      const candidates = (this.vault.apiProviders || [])
        .filter((p) => {
          if (!p || p.enabled === false) return false;
          if (meshRequest && p.shareWithMesh === false) return false;
          const cd = p.stats?.cooldownUntil ? new Date(p.stats.cooldownUntil).getTime() : 0;
          if (cd > now) return false;
          const hasKey = Boolean(decryptSecret(p.apiKeyEnc));
          if (!hasKey && p.provider !== 'custom') return false;
          if (providerId && p.id !== providerId) return false;
          if (preferredProvider && p.provider !== preferredProvider) return false;
          return true;
        })
        .sort((a, b) => {
          const ra = rankWeight[a.provider] ?? 9;
          const rb = rankWeight[b.provider] ?? 9;
          if (ra !== rb) return ra - rb;
          return (a.priority ?? 10) - (b.priority ?? 10);
        });

      for (const prov of candidates) {
        const apiKey = decryptSecret(prov.apiKeyEnc);
        prov.stats = prov.stats || { requests: 0, success: 0, errors: 0, estTokens: 0 };
        prov.stats.requests += 1;
        prov.stats.lastUsedAt = new Date().toISOString();

        try {
          let imgBuffer = null;
          let mimeType = 'image/png';
          let usedModel = String(model || '').trim();
          let revisedPrompt = '';

          if (prov.provider === 'gemini') {
            let apiRoot = String(prov.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
            apiRoot = apiRoot.replace(/\/chat\/completions$/i, '').replace(/\/openai$/i, '');
            const modelsToTry = usedModel ? [usedModel] : IMAGE_GEN_DEFAULT_MODELS.gemini;

            let gemErr = null;
            for (const m of modelsToTry) {
              try {
                if (/^imagen-/i.test(m)) {
                  const predictUrl = `${apiRoot}/models/${encodeURIComponent(m)}:predict?key=${encodeURIComponent(apiKey)}`;
                  const res = await fetchFn(predictUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      instances: [{ prompt: cleanPrompt }],
                      parameters: { sampleCount: 1, aspectRatio: aspectRatio || '1:1' }
                    }),
                    signal: AbortSignal.timeout(90000)
                  });
                  const raw = await res.text();
                  if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 260)}`);
                  const data = JSON.parse(raw);
                  const pred = data.predictions?.[0];
                  const b64 = pred?.bytesBase64Encoded || pred?.b64_json || '';
                  if (!b64) throw new Error('Imagen API không trả về dữ liệu ảnh.');
                  imgBuffer = Buffer.from(b64, 'base64');
                  mimeType = pred?.mimeType || 'image/png';
                  usedModel = m;
                  break;
                } else {
                  const genUrl = `${apiRoot}/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
                  const res = await fetchFn(genUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      contents: [{ parts: [{ text: cleanPrompt }] }],
                      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
                    }),
                    signal: AbortSignal.timeout(90000)
                  });
                  const raw = await res.text();
                  if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 260)}`);
                  const data = JSON.parse(raw);
                  const parts = data.candidates?.[0]?.content?.parts || [];
                  const imgPart = parts.find((pt) => pt?.inlineData?.data || pt?.inline_data?.data);
                  const textPart = parts.find((pt) => typeof pt?.text === 'string' && pt.text.trim());
                  const inline = imgPart?.inlineData || imgPart?.inline_data;
                  if (!inline?.data) throw new Error('Gemini API không trả về ảnh trong response.');
                  imgBuffer = Buffer.from(inline.data, 'base64');
                  mimeType = inline.mimeType || inline.mime_type || 'image/png';
                  revisedPrompt = textPart?.text?.trim() || '';
                  usedModel = m;
                  break;
                }
              } catch (mErr) {
                gemErr = mErr;
                if (isRateLimitError(mErr.message) || /HTTP (401|403|429)/i.test(mErr.message)) {
                  throw mErr;
                }
              }
            }
            if (!imgBuffer) throw gemErr || new Error('Không thể tạo ảnh qua Gemini/Imagen API.');
          } else if (prov.provider === 'openrouter') {
            usedModel = usedModel || IMAGE_GEN_DEFAULT_MODELS.openrouter[0];
            const endpoint = prov.baseUrl.endsWith('/chat/completions')
              ? prov.baseUrl
              : `${prov.baseUrl.replace(/\/+$/, '')}/chat/completions`;
            const res = await fetchFn(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
                'HTTP-Referer': 'https://tunlink.local',
                'X-Title': 'TunLink AI Swarm'
              },
              body: JSON.stringify({
                model: usedModel,
                modalities: ['image', 'text'],
                messages: [{ role: 'user', content: cleanPrompt }]
              }),
              signal: AbortSignal.timeout(90000)
            });
            const raw = await res.text();
            if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 260)}`);
            const data = JSON.parse(raw);
            const dataUrl = data.choices?.[0]?.message?.images?.[0]?.image_url?.url || '';
            const mData = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
            if (!mData) throw new Error('OpenRouter không trả về dữ liệu ảnh base64.');
            mimeType = mData[1];
            imgBuffer = Buffer.from(mData[2], 'base64');
          } else {
            usedModel = usedModel || IMAGE_GEN_DEFAULT_MODELS[prov.provider]?.[0] || prov.model || 'gpt-image-1';
            const base = String(prov.baseUrl || '').replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
            const endpoint = `${base}/images/generations`;
            const headers = { 'Content-Type': 'application/json' };
            if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
            const res = await fetchFn(endpoint, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                model: usedModel,
                prompt: cleanPrompt,
                n: 1,
                size: size || '1024x1024',
                response_format: 'b64_json'
              }),
              signal: AbortSignal.timeout(90000)
            });
            const raw = await res.text();
            if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 260)}`);
            const data = JSON.parse(raw);
            const item = data.data?.[0];
            if (item?.b64_json) {
              imgBuffer = Buffer.from(item.b64_json, 'base64');
              mimeType = 'image/png';
              revisedPrompt = item.revised_prompt || '';
            } else if (item?.url) {
              const dl = await fetchFn(item.url, { signal: AbortSignal.timeout(30000) });
              if (!dl.ok) throw new Error(`Tải ảnh kết quả thất bại (HTTP ${dl.status}).`);
              mimeType = dl.headers.get('content-type') || 'image/png';
              imgBuffer = Buffer.from(await dl.arrayBuffer());
              revisedPrompt = item.revised_prompt || '';
            } else {
              throw new Error('API không trả về b64_json hoặc url.');
            }
          }

          const saved = saveGeneratedImageBuffer({ buffer: imgBuffer, mimeType });
          prov.stats.success += 1;
          prov.stats.lastError = null;
          this.save();
          this.recordLog({
            kind: 'image-gen',
            engine: prov.provider,
            target: `${prov.name} (${usedModel})${workerTag}`,
            status: 'ok',
            durationMs: Date.now() - startedAt,
            message: `🎨 Tạo ảnh thành công (${saved.fileName})`
          });

          return {
            ok: true,
            mode: 'api',
            providerId: prov.id,
            provider: prov.provider,
            providerName: prov.name,
            model: usedModel,
            prompt: cleanPrompt,
            revisedPrompt,
            imageUrl: saved.imageUrl,
            fileName: saved.fileName,
            mimeType: saved.mimeType,
            bytes: saved.bytes,
            ...(includeBase64 ? { base64: imgBuffer.toString('base64') } : {}),
            durationMs: Date.now() - startedAt
          };
        } catch (err) {
          lastErr = err;
          prov.stats.errors = (prov.stats.errors || 0) + 1;
          prov.stats.lastError = String(err.message || err).slice(0, 220);
          if (isRateLimitError(err.message) || /HTTP (401|402|403|429)/i.test(err.message)) {
            const cdMin = Math.max(5, Number(this.vault.rotation.cooldownMinutes) || 30);
            prov.stats.cooldownUntil = new Date(Date.now() + cdMin * 60 * 1000).toISOString();
          }
          this.save();
          this.recordLog({
            kind: 'image-gen',
            engine: prov.provider,
            target: `${prov.name}${workerTag}`,
            status: 'failover',
            message: `Lỗi tạo ảnh${workerTag}: ${prov.stats.lastError}`
          });
        }
      }
      if (wantChannel === 'api') {
        throw new Error(
          lastErr
            ? `Tạo ảnh qua API thất bại: ${lastErr.message}`
            : 'Chưa có Google Gemini / Image API nào đang bật.'
        );
      }
    }

    // Path B: Web AI Channel fallback (Bridge /images/generations or Web Handoff)
    const webList = (this.vault.webAiChannels || []).filter((w) => w && w.enabled !== false);
    const preferredWeb =
      webList.find((w) => w.preset === 'gemini-web') ||
      webList.find((w) => w.preset === 'aistudio-web') ||
      webList.find((w) => w.preset === 'chatgpt-web') ||
      webList[0] ||
      null;

    if (preferredWeb) {
      if (preferredWeb.bridgeEndpoint) {
        try {
          const endpoint = `${preferredWeb.bridgeEndpoint.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')}/images/generations`;
          const headers = { 'Content-Type': 'application/json' };
          const bridgeKey = preferredWeb.bridgeApiKeyEnc ? decryptSecret(preferredWeb.bridgeApiKeyEnc) : '';
          if (bridgeKey) headers.Authorization = `Bearer ${bridgeKey}`;
          const res = await fetchFn(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: preferredWeb.bridgeModel || 'gemini-image',
              prompt: cleanPrompt,
              n: 1,
              size: size || '1024x1024',
              response_format: 'b64_json'
            }),
            signal: AbortSignal.timeout(90000)
          });
          if (res.ok) {
            const data = await res.json();
            const item = data.data?.[0];
            let buf = null;
            let mime = 'image/png';
            if (item?.b64_json) {
              buf = Buffer.from(item.b64_json, 'base64');
            } else if (item?.url) {
              const dl = await fetchFn(item.url, { signal: AbortSignal.timeout(30000) });
              if (dl.ok) {
                mime = dl.headers.get('content-type') || 'image/png';
                buf = Buffer.from(await dl.arrayBuffer());
              }
            }
            if (buf) {
              const saved = saveGeneratedImageBuffer({ buffer: buf, mimeType: mime });
              this.recordLog({
                kind: 'image-gen',
                engine: 'web-ai',
                target: preferredWeb.name,
                status: 'ok',
                durationMs: Date.now() - startedAt,
                message: `🎨 Tạo ảnh qua Bridge Web (${preferredWeb.name})`
              });
              return {
                ok: true,
                mode: 'web-bridge',
                channelId: preferredWeb.id,
                channelName: preferredWeb.name,
                model: preferredWeb.bridgeModel || preferredWeb.name,
                prompt: cleanPrompt,
                imageUrl: saved.imageUrl,
                fileName: saved.fileName,
                mimeType: saved.mimeType,
                bytes: saved.bytes,
                ...(includeBase64 ? { base64: buf.toString('base64') } : {}),
                durationMs: Date.now() - startedAt
              };
            }
          }
        } catch {}
      }

      const handoffPrompt = `Tạo ảnh: ${cleanPrompt}`;
      if (typeof setClipboardFn === 'function') {
        try { await setClipboardFn(handoffPrompt); } catch {}
      }
      if (typeof openUrlFn === 'function') {
        try { await openUrlFn(preferredWeb.url); } catch {}
      }
      this.recordLog({
        kind: 'image-gen',
        engine: 'web-ai',
        target: preferredWeb.name,
        status: 'ok',
        durationMs: Date.now() - startedAt,
        message: `🎨 Chuyển prompt tạo ảnh sang Bản Web ${preferredWeb.name}`
      });
      return {
        ok: true,
        mode: 'web-handoff',
        channelId: preferredWeb.id,
        channelName: preferredWeb.name,
        url: preferredWeb.url,
        prompt: cleanPrompt,
        reply: `🎨 Đã chuyển yêu cầu tạo ảnh sang kênh Web **${preferredWeb.name}** ([mở ngay](${preferredWeb.url})) và sao chép prompt: \`${handoffPrompt}\``,
        durationMs: Date.now() - startedAt
      };
    }

    throw new Error(
      lastErr
        ? `Không tạo được ảnh (${lastErr.message}). Hãy thêm Google Gemini API key miễn phí hoặc bật kênh Gemini Web ở tab "🔑 API & Xoay vòng AI".`
        : 'Chưa có Google Gemini API key hoặc kênh AI Bản Web nào được bật để tạo ảnh. Hãy cấu hình tại tab "🔑 API & Xoay vòng AI".'
    );
  }

  optimizePromptAndRoute({
    messages = [],
    instruction = '',
    model = 'auto',
    temperature = 0,
    noCache = false,
    availableLocalModels = [],
    cloudAvailable = false,
    localVramGb = 0,
    activeNumCtx = 0
  } = {}) {
    const resolvedCtx = Number(activeNumCtx) > 0
      ? Number(activeNumCtx)
      : (localVramGb >= 64 ? 131072 : localVramGb >= 24 ? 65536 : localVramGb >= 12 ? 32768 : localVramGb >= 8 ? 16384 : 0);
    const compressed = compressMessages(messages, { activeNumCtx: resolvedCtx });
    const cacheCheck = this.responseCache.get({
      model,
      messages: compressed.messages,
      temperature,
      noCache
    });
    const route = selectTieredRoute({
      instruction,
      messages: compressed.messages,
      availableLocalModels,
      cloudAvailable,
      localVramGb
    });
    return {
      compressed,
      cacheCheck,
      route
    };
  }

  getTokenOptimizationStats() {
    return {
      cache: this.responseCache.getStats(),
      slots: this.dynamicSlots.stats
    };
  }
}
