import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { isNodeInSwarm, getActiveSwarmId } from './swarm-membership.mjs';
import { runCliWithRotation, isCliQuotaError } from './executor.mjs';
import { redactMediaDataUrls } from './secret-guard.mjs';
import { ResponseCache, compressMessages, extractMessageText } from './token-optimizer.mjs';
import { classifyRoutingTier } from './autonomous-router.mjs';
import { extractPromptPreview } from './activity-matrix.mjs';
import { buildOpenAiLoopBreakResponse } from './swarm-loop-breaker.mjs';
import { resolveNodeNumCtx, computeEffectiveSwarmContext, EXTERNAL_INBOUND_PROFILE_SLUG } from './routing/index.mjs';
import { guardBoundaryPayload } from './runtime/index.mjs';

const INTERNAL_MEDIA_URL_RE = /(^file:\/\/|\/api\/chat\/attachments\/|\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|[^/:]+\.local)(?::\d+)?(?:\/|$))/i;

/**
 * Validate external API multimodal messages:
 * - Allows inline base64 data URLs (`data:image/...;base64,...`) in RAM only.
 * - Blocks internal/private URLs (`file://`, `/api/chat/attachments/`, loopback, LAN/SSRF targets)
 *   so external/alliance API users can NEVER probe or view internal stored media.
 */
export function sanitizeExternalMultimodalMessages(messages = []) {
  const arr = Array.isArray(messages) ? messages : [];
  let hasMedia = false;
  const sanitizedMessages = [];
  for (const m of arr) {
    if (!m || typeof m !== 'object') continue;
    if (!Array.isArray(m.content)) {
      const str = String(m.content || '');
      if (/\/api\/chat\/attachments\/att-/i.test(str) || /file:\/\/\/[^\s]+/i.test(str)) {
        return {
          ok: false,
          code: 'INTERNAL_MEDIA_URL_BLOCKED',
          error: 'Blocked internal attachment or file:// reference in External API request.'
        };
      }
      sanitizedMessages.push(m);
      continue;
    }
    const cleanParts = [];
    for (const part of m.content) {
      if (!part || typeof part !== 'object') {
        cleanParts.push(part);
        continue;
      }
      const pType = String(part.type || '').toLowerCase();
      if (pType === 'image_url' || pType === 'input_image') {
        hasMedia = true;
        const rawUrl = String(typeof part.image_url === 'string' ? part.image_url : (part.image_url?.url || part.url || '')).trim();
        if (INTERNAL_MEDIA_URL_RE.test(rawUrl)) {
          return {
            ok: false,
            code: 'INTERNAL_MEDIA_URL_BLOCKED',
            error: 'Blocked internal/private media URL in External API request.'
          };
        }
        if (rawUrl && !/^data:image\//i.test(rawUrl) && !/^https:\/\//i.test(rawUrl)) {
          return {
            ok: false,
            code: 'UNSAFE_MEDIA_URL_BLOCKED',
            error: 'Only inline base64 data:image/* or HTTPS media URLs are permitted on External API.'
          };
        }
      } else if (pType === 'image') {
        hasMedia = true;
        const srcUrl = String(part.source?.url || '');
        if (srcUrl && INTERNAL_MEDIA_URL_RE.test(srcUrl)) {
          return {
            ok: false,
            code: 'INTERNAL_MEDIA_URL_BLOCKED',
            error: 'Blocked internal/private image source URL in External API request.'
          };
        }
      }
      cleanParts.push(part);
    }
    sanitizedMessages.push({ ...m, content: cleanParts });
  }
  return { ok: true, hasMedia, sanitizedMessages };
}

const AI_UPSTREAM_TIMEOUT_MS = Math.max(60000, Number(process.env.TUNLINK_AI_UPSTREAM_TIMEOUT_MS || 900000));
const aiUpstreamSignal = () => AbortSignal.timeout(AI_UPSTREAM_TIMEOUT_MS);

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function normalizeClientType(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'nod_ai' || val === 'nodai' || val === 'nod') return 'nod_ai';
  if (val === 'hermes' || val === 'hermes_agent') return 'hermes';
  if (val === 'custom') return 'custom';
  return 'openai';
}

/**
 * Normalize OpenAI-compatible External API paths from diverse clients (Cherry Studio, Cursor, etc.).
 * Collapses repeated slashes, trailing slashes, duplicate `/v1/v1` prefixes, and maps bare
 * `/models` or `/chat/completions` to `/v1/...`.
 */
export function normalizeExternalV1Path(rawPath) {
  let clean = String(rawPath || '/').split('?')[0].replace(/\/+/g, '/');
  if (!clean.startsWith('/')) clean = `/${clean}`;
  if (clean.length > 1) clean = clean.replace(/\/+$/, '');
  while (clean === '/v1/v1' || clean.startsWith('/v1/v1/')) {
    clean = clean.slice('/v1'.length) || '/';
  }
  if (clean === '/models' || clean.startsWith('/models/') || clean === '/chat/completions') {
    clean = `/v1${clean}`;
  }
  return clean;
}

export function normalizeRoutingMode(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'round-robin' || val === 'round_robin' || val === 'rr') return 'round-robin';
  if (val === 'orchestrate' || val === 'parallel' || val === 'multi' || val === 'map-reduce') return 'orchestrate';
  return 'auto';
}

// Per-app engine preference for an External API key. Empty string means the
// key follows the swarm/auto routing as before.
export const KEY_ENGINE_PREFERENCES = Object.freeze(['', 'auto', 'ollama', 'strata', 'basalt', 'magnitude']);

export function normalizeEnginePreference(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'local-ai') return 'ollama';
  return KEY_ENGINE_PREFERENCES.includes(val) ? val : '';
}

/**
 * Split long text into balanced overlapping chunks for multi-machine Map-Reduce processing,
 * preferring newline/space boundaries to preserve sentences.
 */
export function splitTextIntoChunks(text, numChunks = 2, overlapChars = 300) {
  const src = String(text || '');
  const count = Math.max(1, Math.min(8, Number(numChunks) || 1));
  if (!src.trim() || count === 1 || src.length < 400) {
    return src.trim() ? [src] : [];
  }
  const chunkSize = Math.ceil(src.length / count);
  const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 3), Number(overlapChars) || 0));
  const out = [];
  for (let i = 0; i < count; i += 1) {
    let start = i === 0 ? 0 : Math.max(0, i * chunkSize - overlap);
    let end = i === count - 1 ? src.length : Math.min(src.length, (i + 1) * chunkSize);
    if (i > 0 && start > 0) {
      const nl = src.lastIndexOf('\n', start + 80);
      const sp = src.lastIndexOf(' ', start + 40);
      if (nl >= Math.max(0, start - 160)) start = nl + 1;
      else if (sp >= Math.max(0, start - 80)) start = sp + 1;
    }
    if (i < count - 1 && end < src.length) {
      const nl = src.indexOf('\n', Math.max(0, end - 80));
      const sp = src.indexOf(' ', Math.max(0, end - 40));
      if (nl !== -1 && nl <= end + 160) end = nl;
      else if (sp !== -1 && sp <= end + 80) end = sp;
    }
    const piece = src.slice(start, end).trim();
    if (piece) out.push(piece);
  }
  return out.length > 0 ? out : [src];
}

function normalizeContentToString(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n');
  return content == null ? '' : JSON.stringify(content);
}

function toLocalDayKey(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatDailyApiKeyName(existingKeys = [], { scopeType = 'swarm', nodeName = '', now = new Date() } = {}) {
  const d = now instanceof Date ? now : new Date(now);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = String(d.getFullYear());
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const dateDisplay = `${dd}/${mm}/${yyyy}`;
  const timeDisplay = `${hh}:${min}`;
  const todayLocalKey = `${yyyy}-${mm}-${dd}`;

  let sameDayCount = 0;
  let maxSeqToday = 0;
  const seqRe = new RegExp(`${dd}/${mm}/${yyyy}\\s+\\d{2}:\\d{2}\\s+\\(#(\\d+)\\)`);

  for (const k of Array.isArray(existingKeys) ? existingKeys : []) {
    if (!k) continue;
    if (k.createdAt && toLocalDayKey(k.createdAt) === todayLocalKey) {
      sameDayCount += 1;
    }
    const m = String(k.name || '').match(seqRe);
    if (m) {
      const seqNum = Number(m[1]) || 0;
      if (seqNum > maxSeqToday) maxSeqToday = seqNum;
    }
  }

  const seq = Math.max(sameDayCount, maxSeqToday) + 1;
  if (scopeType === 'swarm') {
    return `API Key Swarm ${dateDisplay} ${timeDisplay} (#${seq})`;
  }
  const cleanNode = String(nodeName || '').trim();
  return `API Key ${cleanNode ? `${cleanNode} ` : ''}${dateDisplay} ${timeDisplay} (#${seq})`;
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function estimateTextTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

function estimateMessagesTokens(messages) {
  if (!Array.isArray(messages)) return 0;
  let chars = 0;
  for (const m of messages) {
    if (!m) continue;
    if (typeof m.content === 'string') chars += m.content.length;
    else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (typeof part?.text === 'string') chars += part.text.length;
      }
    }
    if (Array.isArray(m.tool_calls)) chars += JSON.stringify(m.tool_calls).length;
  }
  return Math.max(1, Math.ceil(chars / 4));
}

function maskKeySecret(secret) {
  const s = String(secret || '');
  if (s.length <= 16) return `${s.slice(0, 8)}...`;
  return `${s.slice(0, 14)}...${s.slice(-4)}`;
}

export function buildOpenAiError(status, message, type = 'invalid_request_error', code = null) {
  return {
    status,
    body: {
      error: {
        message: String(message || 'Unknown error'),
        type,
        param: null,
        code
      }
    }
  };
}

export function matchesAllowedModels(allowedModels, requestedModel) {
  const list = Array.isArray(allowedModels)
    ? allowedModels.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  if (list.length === 0 || list.includes('*')) return true;
  const target = String(requestedModel || '').trim();
  if (!target) return false;
  for (const pat of list) {
    if (pat === target) return true;
    if (pat.endsWith('*')) {
      const prefix = pat.slice(0, -1);
      if (target.startsWith(prefix)) return true;
    }
  }
  return false;
}

export function writeSyntheticSse(res, { id, model, content, finishReason = 'stop', headers = {}, skipHead = false }) {
  const cid = id || `chatcmpl-${crypto.randomBytes(8).toString('hex')}`;
  const created = Math.floor(Date.now() / 1000);
  const text = String(content || '');
  if (!skipHead && !res.headersSent) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      ...headers
    });
  }

  const roleChunk = {
    id: cid,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]
  };
  res.write(`data: ${JSON.stringify(roleChunk)}\n\n`);

  if (text) {
    const step = 480;
    for (let i = 0; i < text.length; i += step) {
      const part = text.slice(i, i + step);
      const chunk = {
        id: cid,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { content: part }, finish_reason: null }]
      };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
  }

  const endChunk = {
    id: cid,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
  };
  res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

export function buildIntegrationSnippets({
  baseUrl = 'http://127.0.0.1:48788/v1',
  apiKey = '<YOUR_API_KEY>',
  model = 'swarm/auto',
  scopeType = 'swarm',
  nodeName = 'TunLink'
} = {}) {
  const cleanBase = String(baseUrl || 'http://127.0.0.1:48788/v1').replace(/\/+$/, '');
  const cleanKey = String(apiKey || '<YOUR_API_KEY>').trim() || '<YOUR_API_KEY>';
  const cleanModel = String(model || (scopeType === 'swarm' ? 'swarm/auto' : 'auto')).trim();

  const openaiGeneric = [
    `# Chuẩn OpenAI-Compatible (/v1) — ${scopeType === 'swarm' ? 'Toàn Swarm Đa Máy' : nodeName}`,
    `# Dùng cho Cursor, Cline, Continue, OpenWebUI, Cherry Studio hoặc mọi app hỗ trợ OpenAI API`,
    `# Lưu ý Cherry Studio: đặt API Host = ${cleanBase} (KHÔNG copy chuỗi rút gọn dạng sk-tl-...)`,
    `API Format    : OpenAI Compatible`,
    `Base URL      : ${cleanBase}`,
    `Chat Endpoint : ${cleanBase}/chat/completions`,
    `Models URL    : ${cleanBase}/models`,
    `API Key       : ${cleanKey}`,
    `Model         : ${cleanModel}`,
    ...(scopeType === 'swarm'
      ? [
          ``,
          `# Model điều phối Swarm gợi ý:`,
          `#   swarm/auto        -> Tự chọn máy mạnh / rảnh nhất trong Swarm`,
          `#   swarm/round-robin -> Luân phiên đều qua tất cả các máy trong Swarm`,
          `#   swarm/coding      -> Ưu tiên máy có model code mạnh nhất`,
          `#   swarm/fast        -> Ưu tiên máy phản hồi nhanh`,
          `#   swarm/orchestrate -> Đa máy chạy song song & Map-Reduce mở rộng ngữ cảnh`,
          `#   <tên-model>       -> Gọi trực tiếp model cụ thể (vd: qwen4:35b-a3b)`
        ]
      : [])
  ].join('\n');

  const nodAi = [
    `# NOD AI — OpenAI-Compatible Custom Provider (${scopeType === 'swarm' ? 'Toàn Swarm Đa Máy' : nodeName})`,
    `Provider Name : ${scopeType === 'swarm' ? 'TunLink Swarm' : `TunLink (${nodeName})`}`,
    `API Type      : OpenAI Compatible`,
    `Base URL      : ${cleanBase}`,
    `API Key       : ${cleanKey}`,
    `Default Model : ${cleanModel}`,
    ...(scopeType === 'swarm'
      ? [
          ``,
          `# Model điều phối Swarm gợi ý cho NOD AI:`,
          `#   swarm/auto        -> Tự cân bằng tải & chọn máy mạnh/rảnh nhất trong Swarm`,
          `#   swarm/round-robin -> Luân phiên đều lần lượt giữa tất cả các máy`,
          `#   swarm/coding      -> Ưu tiên máy có model code mạnh nhất`,
          `#   swarm/fast        -> Ưu tiên máy/model phản hồi nhanh`,
          `#   swarm/orchestrate -> Đa máy chạy song song & Map-Reduce mở rộng ngữ cảnh`,
          `#   <tên-model>       -> Gọi trực tiếp model trên bất kỳ máy nào (vd: qwen4:35b-a3b)`
        ]
      : [])
  ].join('\n');

  const hermesYaml = [
    `# ~/.hermes/config.yaml — TunLink (${scopeType === 'swarm' ? 'Swarm Gateway' : nodeName})`,
    `model:`,
    `  provider: custom`,
    `  default: ${cleanModel}`,
    `  base_url: ${cleanBase}`,
    `  api_key: "${cleanKey}"`,
    `  api_mode: "chat_completions"`
  ].join('\n');

  const curl = [
    `curl -X POST "${cleanBase}/chat/completions" \\`,
    `  -H "Authorization: Bearer ${cleanKey}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"model":"${cleanModel}","messages":[{"role":"user","content":"Xin chào từ bên ngoài!"}]}'`
  ].join('\n');

  const python = [
    `from openai import OpenAI`,
    ``,
    `client = OpenAI(base_url="${cleanBase}", api_key="${cleanKey}")`,
    `resp = client.chat.completions.create(`,
    `    model="${cleanModel}",`,
    `    messages=[{"role": "user", "content": "Hello from Python!"}]`,
    `)`,
    `print(resp.choices[0].message.content)`
  ].join('\n');

  const nodejs = [
    `const res = await fetch("${cleanBase}/chat/completions", {`,
    `  method: "POST",`,
    `  headers: {`,
    `    "Authorization": "Bearer ${cleanKey}",`,
    `    "Content-Type": "application/json"`,
    `  },`,
    `  body: JSON.stringify({`,
    `    model: "${cleanModel}",`,
    `    messages: [{ role: "user", content: "Hello from Node.js!" }]`,
    `  })`,
    `});`,
    `const data = await res.json();`,
    `console.log(data.choices?.[0]?.message?.content);`
  ].join('\n');

  return {
    baseUrl: cleanBase,
    model: cleanModel,
    openaiGeneric,
    nodAi,
    hermesYaml,
    curl,
    python,
    nodejs
  };
}

function normalizeMessagesToPrompt(messages = []) {
  return (messages || [])
    .map((m) => {
      const role = String(m?.role || 'user').toUpperCase();
      const content = typeof m?.content === 'string'
        ? m.content
        : Array.isArray(m?.content)
        ? m.content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n')
        : JSON.stringify(m?.content || '');
      return `${role}: ${content}`;
    })
    .join('\n\n');
}

export class ExternalApiManager {
  constructor({ dataDir = DATA_DIR, getConfig = null } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.vaultPath = path.join(this.dataDir, 'external-api.vault.json');
    this.vaultKeyPath = path.join(this.dataDir, 'external-api.key');
    this.getConfig = getConfig;
    this.rpmBuckets = new Map(); // keyId -> number[] timestamps within 60s
    this.inFlightByNode = new Map(); // nodeId -> active request count for load balancing
    this.inFlightByNodeEngine = new Map(); // `${nodeId}:${engine}` -> active count per engine
    this.roundRobinCursor = new Map(); // keyId -> monotonic counter for Round-Robin node rotation
    this.responseCache = new ResponseCache({
      maxEntries: 500,
      ttlMs: 5 * 60 * 1000,
      persistPath: path.join(this.dataDir, 'response-cache.json')
    });
    this.vault = this.load();
  }

  getOrCreateVaultKey() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.vaultKeyPath)) {
      try {
        const hex = fs.readFileSync(this.vaultKeyPath, 'utf8').trim();
        if (/^[a-fA-F0-9]{64}$/.test(hex)) {
          return Buffer.from(hex, 'hex');
        }
      } catch {}
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.vaultKeyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    return key;
  }

  encryptSecret(plain) {
    const text = String(plain || '');
    if (!text) return '';
    const key = this.getOrCreateVaultKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
  }

  decryptSecret(stored) {
    const s = String(stored || '');
    if (!s || !s.startsWith('enc:v1:')) return '';
    try {
      const [, , ivHex, tagHex, dataHex] = s.split(':');
      const key = this.getOrCreateVaultKey();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
      return dec.toString('utf8');
    } catch {
      return '';
    }
  }

  defaultVault() {
    return {
      version: 1,
      settings: {
        enabled: true,
        defaultRpm: 60,
        defaultDailyReq: 1000,
        defaultDailyTokens: 0
      },
      keys: [],
      recentLogs: []
    };
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.vaultPath)) {
      const init = this.defaultVault();
      atomicWriteFileSync(this.vaultPath, JSON.stringify(init, null, 2), { encoding: 'utf8', mode: 0o600 });
      return init;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
      const def = this.defaultVault();
      return {
        version: 1,
        settings: { ...def.settings, ...(parsed.settings || {}) },
        keys: Array.isArray(parsed.keys) ? parsed.keys : [],
        recentLogs: Array.isArray(parsed.recentLogs) ? parsed.recentLogs : []
      };
    } catch {
      return this.defaultVault();
    }
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.vault.recentLogs = (this.vault.recentLogs || []).slice(0, 80);
    atomicWriteFileSync(this.vaultPath, JSON.stringify(this.vault, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  generateKeySecret(scopeType = 'machine') {
    const prefix = scopeType === 'swarm' ? 'sk-tl-swarm-' : 'sk-tl-node-';
    return `${prefix}${crypto.randomBytes(24).toString('base64url')}`;
  }

  extractBearerKey(req) {
    const cleanToken = (raw) => {
      let s = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
      while (/^Bearer\s+/i.test(s)) {
        s = s.replace(/^Bearer\s+/i, '').trim();
      }
      if (
        (s.startsWith('"') && s.endsWith('"')) ||
        (s.startsWith("'") && s.endsWith("'")) ||
        (s.startsWith('`') && s.endsWith('`'))
      ) {
        s = s.slice(1, -1).trim();
      }
      return s;
    };

    const auth = String(req?.headers?.authorization || '').trim();
    if (/^Bearer\s+/i.test(auth) || /^sk-tl-/i.test(auth)) {
      const parsed = cleanToken(auth);
      if (parsed) return parsed;
    }
    const xApiKey = cleanToken(req?.headers?.['x-api-key']);
    if (xApiKey) return xApiKey;
    const apiKeyHeader = cleanToken(req?.headers?.['api-key']);
    if (apiKeyHeader) return apiKeyHeader;

    const rawUrl = String(req?.url || '').trim();
    if (rawUrl.includes('?')) {
      try {
        const parsedUrl = new URL(rawUrl, 'http://localhost');
        const queryKey = cleanToken(
          parsedUrl.searchParams.get('api_key') || parsedUrl.searchParams.get('key')
        );
        if (queryKey) return queryKey;
      } catch {
        // Ignore malformed URL query
      }
    }
    return '';
  }

  ensureTodayCounters(key) {
    key.stats = key.stats || {
      requests: 0,
      success: 0,
      errors: 0,
      estPromptTokens: 0,
      estCompletionTokens: 0,
      todayDate: todayIsoDate(),
      todayRequests: 0,
      todayTokens: 0,
      lastUsedAt: null,
      lastIp: '',
      lastUserAgent: '',
      lastModel: '',
      lastError: ''
    };
    const today = todayIsoDate();
    if (key.stats.todayDate !== today) {
      key.stats.todayDate = today;
      key.stats.todayRequests = 0;
      key.stats.todayTokens = 0;
    }
  }

  sanitizeKeyForUi(key, extra = {}) {
    this.ensureTodayCounters(key);
    return {
      id: key.id,
      name: key.name,
      scopeType: key.scopeType,
      clientType: normalizeClientType(key.clientType),
      targetNodeId: key.targetNodeId || '',
      targetNodeName: key.targetNodeName || '',
      swarmId: key.swarmId || '',
      routingMode: normalizeRoutingMode(key.routingMode),
      enginePreference: normalizeEnginePreference(key.enginePreference),
      modelPreference: String(key.modelPreference || '').slice(0, 120),
      preferredNodeId: String(key.preferredNodeId || '').slice(0, 80),
      hostedOn: key.hostedOn || 'local',
      memoryProfile: String(key.memoryProfile || '').trim().toLowerCase().slice(0, 48),
      lockMemoryProfile: Boolean(key.lockMemoryProfile),
      keyPrefix: key.keyPrefix,
      hasStoredSecret: Boolean(key.secretEnc),
      enabled: key.enabled !== false,
      createdAt: key.createdAt,
      expiresAt: key.expiresAt || null,
      note: key.note || '',
      allowLocalAi: key.allowLocalAi !== false,
      allowApiPool: Boolean(key.allowApiPool),
      allowCliPool: Boolean(key.allowCliPool),
      allowSwarmOrchestrate: Boolean(key.allowSwarmOrchestrate),
      allowedModels: Array.isArray(key.allowedModels) ? key.allowedModels : [],
      rpmLimit: Number(key.rpmLimit) || 0,
      dailyReqLimit: Number(key.dailyReqLimit) || 0,
      dailyTokenLimit: Number(key.dailyTokenLimit) || 0,
      stats: { ...key.stats },
      ...extra
    };
  }

  getSettings() {
    return { ...this.vault.settings };
  }

  updateSettings(patch = {}) {
    if (typeof patch.enabled === 'boolean') this.vault.settings.enabled = patch.enabled;
    if (patch.defaultRpm !== undefined) {
      this.vault.settings.defaultRpm = Math.max(0, Math.min(6000, Number(patch.defaultRpm) || 0));
    }
    if (patch.defaultDailyReq !== undefined) {
      this.vault.settings.defaultDailyReq = Math.max(0, Math.min(1000000, Number(patch.defaultDailyReq) || 0));
    }
    if (patch.defaultDailyTokens !== undefined) {
      this.vault.settings.defaultDailyTokens = Math.max(0, Math.min(100000000, Number(patch.defaultDailyTokens) || 0));
    }
    this.save();
    return this.getSettings();
  }

  createKey(opts = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const scopeType = opts.scopeType === 'swarm' ? 'swarm' : 'machine';
    const clientType = normalizeClientType(opts.clientType);
    const resolvedNodeName = scopeType === 'machine' ? String(opts.targetNodeName || cfg.nodeName || '').trim() : '';
    const explicitName = !opts.autoName ? String(opts.name || '').trim() : '';
    const name = explicitName || formatDailyApiKeyName(this.vault.keys, {
      scopeType,
      nodeName: resolvedNodeName
    });
    const secret = this.generateKeySecret(scopeType);
    const keyHash = sha256Hex(secret);
    const keyPrefix = maskKeySecret(secret);
    const secretEnc = this.encryptSecret(secret);

    let expiresAt = null;
    if (opts.expiresAt) {
      const ts = Date.parse(opts.expiresAt);
      if (Number.isFinite(ts) && ts > Date.now()) {
        expiresAt = new Date(ts).toISOString();
      }
    } else if (Number(opts.expiresInDays) > 0) {
      expiresAt = new Date(Date.now() + Number(opts.expiresInDays) * 86400000).toISOString();
    }

    const allowedModels = Array.isArray(opts.allowedModels)
      ? opts.allowedModels.map((m) => String(m || '').trim()).filter(Boolean)
      : typeof opts.allowedModels === 'string'
      ? opts.allowedModels.split(/[\n,]+/).map((m) => m.trim()).filter(Boolean)
      : [];

    const item = {
      id: `extk-${crypto.randomBytes(5).toString('hex')}`,
      name: name.slice(0, 80),
      scopeType,
      clientType,
      targetNodeId: scopeType === 'machine' ? String(opts.targetNodeId || cfg.nodeId || '').trim() : '',
      targetNodeName: resolvedNodeName,
      swarmId: String(opts.swarmId || getActiveSwarmId(cfg) || '').trim(),
      routingMode: scopeType === 'swarm' ? normalizeRoutingMode(opts.routingMode) : 'auto',
      enginePreference: normalizeEnginePreference(opts.enginePreference || opts.engine),
      modelPreference: String(opts.modelPreference || opts.model || '').trim().slice(0, 120),
      preferredNodeId: String(opts.preferredNodeId || '').trim().slice(0, 80),
      hostedOn: opts.hostedOn === 'hub-proxy' ? 'hub-proxy' : 'local',
      memoryProfile: String(opts.memoryProfile || '').trim().toLowerCase().slice(0, 48),
      lockMemoryProfile: Boolean(opts.lockMemoryProfile),
      keyHash,
      keyPrefix,
      secretEnc,
      enabled: opts.enabled !== false,
      createdAt: new Date().toISOString(),
      expiresAt,
      note: String(opts.note || '').trim().slice(0, 200),
      allowLocalAi: opts.allowLocalAi !== false,
      allowApiPool: Boolean(opts.allowApiPool),
      allowCliPool: Boolean(opts.allowCliPool),
      allowSwarmOrchestrate: scopeType === 'swarm' ? Boolean(opts.allowSwarmOrchestrate) : Boolean(opts.allowSwarmOrchestrate),
      allowedModels,
      rpmLimit: opts.rpmLimit !== undefined ? Math.max(0, Number(opts.rpmLimit) || 0) : Number(this.vault.settings.defaultRpm || 60),
      dailyReqLimit: opts.dailyReqLimit !== undefined ? Math.max(0, Number(opts.dailyReqLimit) || 0) : Number(this.vault.settings.defaultDailyReq || 1000),
      dailyTokenLimit: opts.dailyTokenLimit !== undefined ? Math.max(0, Number(opts.dailyTokenLimit) || 0) : Number(this.vault.settings.defaultDailyTokens || 0),
      stats: {
        requests: 0,
        success: 0,
        errors: 0,
        estPromptTokens: 0,
        estCompletionTokens: 0,
        todayDate: todayIsoDate(),
        todayRequests: 0,
        todayTokens: 0,
        lastUsedAt: null,
        lastIp: '',
        lastUserAgent: '',
        lastModel: '',
        lastError: ''
      }
    };

    this.vault.keys.unshift(item);
    this.save();
    return {
      key: this.sanitizeKeyForUi(item),
      secret
    };
  }

  getInFlightCount(nodeId, engine = '') {
    const id = String(nodeId || '');
    if (engine) {
      return Math.max(0, Number(this.inFlightByNodeEngine.get(`${id}:${engine}`) || 0));
    }
    return Math.max(0, Number(this.inFlightByNode.get(id) || 0));
  }

  getNodeParallelCapacity(node) {
    if (!node) return 1;
    const explicit = Number(node.ollama?.numParallel || node.ollamaNumParallel || node.localAiConfig?.ollama?.numParallel || 0);
    if (explicit > 0) return Math.min(8, Math.round(explicit));
    const vram = Number(node.gpu?.vramGb || 0);
    if (vram >= 16) return 4;
    if (vram >= 8) return 2;
    return 1;
  }

  trackNodeInFlight(nodeId, delta, engine = '') {
    const id = String(nodeId || '').trim();
    if (!id) return 0;
    const d = Number(delta) || 0;
    const next = Math.max(0, this.getInFlightCount(id) + d);
    if (next === 0) this.inFlightByNode.delete(id);
    else this.inFlightByNode.set(id, next);
    if (engine) {
      const ek = `${id}:${String(engine).trim()}`;
      const nextEng = Math.max(0, this.getInFlightCount(id, engine) + d);
      if (nextEng === 0) this.inFlightByNodeEngine.delete(ek);
      else this.inFlightByNodeEngine.set(ek, nextEng);
    }
    return next;
  }

  exportKeyRecordForSync(id) {
    const item = this.getKeyById(id);
    if (!item || item.scopeType !== 'swarm') return null;
    return {
      id: item.id,
      name: item.name,
      scopeType: 'swarm',
      clientType: normalizeClientType(item.clientType),
      targetNodeId: '',
      targetNodeName: '',
      swarmId: item.swarmId || '',
      routingMode: normalizeRoutingMode(item.routingMode),
      enginePreference: normalizeEnginePreference(item.enginePreference),
      modelPreference: String(item.modelPreference || '').slice(0, 120),
      preferredNodeId: String(item.preferredNodeId || '').slice(0, 80),
      hostedOn: item.hostedOn || 'local',
      keyHash: item.keyHash,
      keyPrefix: item.keyPrefix,
      enabled: item.enabled !== false,
      createdAt: item.createdAt,
      rotatedAt: item.rotatedAt || null,
      expiresAt: item.expiresAt || null,
      note: item.note || '',
      allowLocalAi: item.allowLocalAi !== false,
      allowApiPool: Boolean(item.allowApiPool),
      allowCliPool: Boolean(item.allowCliPool),
      allowSwarmOrchestrate: Boolean(item.allowSwarmOrchestrate),
      allowedModels: Array.isArray(item.allowedModels) ? [...item.allowedModels] : [],
      rpmLimit: Number(item.rpmLimit) || 0,
      dailyReqLimit: Number(item.dailyReqLimit) || 0,
      dailyTokenLimit: Number(item.dailyTokenLimit) || 0
    };
  }

  upsertSyncedKey(record) {
    if (!record || typeof record !== 'object') {
      throw new Error('Synced key record must be an object.');
    }
    const id = String(record.id || '').trim();
    const keyHash = String(record.keyHash || '').trim().toLowerCase();
    if (!id || record.scopeType !== 'swarm' || !/^[a-f0-9]{64}$/.test(keyHash)) {
      throw new Error('Invalid Swarm key record for sync.');
    }
    const existing = this.getKeyById(id);
    const normalized = {
      id,
      name: String(record.name || 'Swarm API Key').trim().slice(0, 80),
      scopeType: 'swarm',
      clientType: normalizeClientType(record.clientType),
      targetNodeId: '',
      targetNodeName: '',
      swarmId: String(record.swarmId || '').trim(),
      routingMode: normalizeRoutingMode(record.routingMode),
      enginePreference: normalizeEnginePreference(record.enginePreference),
      modelPreference: String(record.modelPreference || '').slice(0, 120),
      preferredNodeId: String(record.preferredNodeId || '').slice(0, 80),
      hostedOn: record.hostedOn === 'hub-proxy' ? 'hub-proxy' : 'local',
      keyHash,
      keyPrefix: String(record.keyPrefix || 'sk-tl-swarm-***').trim(),
      enabled: record.enabled !== false,
      createdAt: record.createdAt || new Date().toISOString(),
      rotatedAt: record.rotatedAt || null,
      expiresAt: record.expiresAt || null,
      note: String(record.note || '').trim().slice(0, 200),
      allowLocalAi: record.allowLocalAi !== false,
      allowApiPool: Boolean(record.allowApiPool),
      allowCliPool: Boolean(record.allowCliPool),
      allowSwarmOrchestrate: Boolean(record.allowSwarmOrchestrate),
      allowedModels: Array.isArray(record.allowedModels)
        ? record.allowedModels.map((m) => String(m || '').trim()).filter(Boolean)
        : [],
      rpmLimit: Math.max(0, Number(record.rpmLimit) || 0),
      dailyReqLimit: Math.max(0, Number(record.dailyReqLimit) || 0),
      dailyTokenLimit: Math.max(0, Number(record.dailyTokenLimit) || 0),
      syncedFromPeer: true
    };
    if (existing) {
      const hashChanged = existing.keyHash !== normalized.keyHash;
      Object.assign(existing, normalized);
      this.ensureTodayCounters(existing);
      if (hashChanged) this.rpmBuckets.delete(id);
    } else {
      normalized.stats = {
        requests: 0,
        success: 0,
        errors: 0,
        estPromptTokens: 0,
        estCompletionTokens: 0,
        todayDate: todayIsoDate(),
        todayRequests: 0,
        todayTokens: 0,
        lastUsedAt: null,
        lastIp: '',
        lastUserAgent: '',
        lastModel: '',
        lastError: ''
      };
      this.vault.keys.unshift(normalized);
    }
    this.save();
    return this.sanitizeKeyForUi(existing || normalized);
  }

  deleteSyncedKey(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: true, deleted: false };
    const before = this.vault.keys.length;
    this.vault.keys = this.vault.keys.filter((k) => k.id !== cleanId);
    this.rpmBuckets.delete(cleanId);
    if (this.vault.keys.length !== before) {
      this.save();
      return { ok: true, deleted: true, deletedId: cleanId };
    }
    return { ok: true, deleted: false, deletedId: cleanId };
  }

  getKeyById(id) {
    return this.vault.keys.find((k) => k.id === id) || null;
  }

  /**
   * Timing-safe lookup by SHA-256 hex digest of an External API key.
   */
  findKeyByHash(keyHash) {
    const clean = String(keyHash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) return null;
    const incomingBuf = Buffer.from(clean, 'hex');
    for (const k of this.vault.keys) {
      if (!k?.keyHash || k.keyHash.length !== 64) continue;
      const storedBuf = Buffer.from(k.keyHash, 'hex');
      if (storedBuf.length === incomingBuf.length && crypto.timingSafeEqual(storedBuf, incomingBuf)) {
        return k;
      }
    }
    return null;
  }

  toggleKey(id, enabled) {
    const item = this.getKeyById(id);
    if (!item) throw new Error('Không tìm thấy API Key.');
    item.enabled = typeof enabled === 'boolean' ? enabled : !(item.enabled !== false);
    this.save();
    return this.sanitizeKeyForUi(item);
  }

  renameKey(id, newName) {
    const cleanName = String(newName || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Tên API Key không được để trống.');
    const item = this.getKeyById(id);
    if (!item) throw new Error('Không tìm thấy API Key.');
    item.name = cleanName;
    this.save();
    return this.sanitizeKeyForUi(item);
  }

  updateRoutingMode(id, routingMode) {
    const item = this.getKeyById(id);
    if (!item) throw new Error('Không tìm thấy API Key.');
    item.routingMode = item.scopeType === 'swarm' ? normalizeRoutingMode(routingMode) : 'auto';
    if (item.routingMode === 'orchestrate') {
      item.allowSwarmOrchestrate = true;
    }
    this.save();
    return this.sanitizeKeyForUi(item);
  }

  // Pin one engine + model (+ optional machine) to a single External API key so
  // each third-party app (Hermes, Cherry Studio, Nod...) gets its own AI route.
  updateKeyTarget(id, { engine, model, nodeId } = {}) {
    const item = this.getKeyById(id);
    if (!item) throw new Error('Không tìm thấy API Key.');
    if (engine !== undefined) item.enginePreference = normalizeEnginePreference(engine);
    if (model !== undefined) item.modelPreference = String(model || '').trim().slice(0, 120);
    if (nodeId !== undefined) item.preferredNodeId = String(nodeId || '').trim().slice(0, 80);
    this.save();
    return this.sanitizeKeyForUi(item);
  }

  rotateKey(id) {
    const item = this.getKeyById(id);
    if (!item) throw new Error('Không tìm thấy API Key.');
    const secret = this.generateKeySecret(item.scopeType);
    item.keyHash = sha256Hex(secret);
    item.keyPrefix = maskKeySecret(secret);
    item.secretEnc = this.encryptSecret(secret);
    item.rotatedAt = new Date().toISOString();
    this.rpmBuckets.delete(item.id);
    this.save();
    return {
      key: this.sanitizeKeyForUi(item),
      secret
    };
  }

  revealKeySecret(id) {
    const item = this.getKeyById(id);
    if (!item) throw new Error('Không tìm thấy API Key.');
    const secret = item.secretEnc ? this.decryptSecret(item.secretEnc) : '';
    return {
      key: this.sanitizeKeyForUi(item),
      secret,
      hasStoredSecret: Boolean(secret)
    };
  }

  deleteKey(id) {
    const before = this.vault.keys.length;
    this.vault.keys = this.vault.keys.filter((k) => k.id !== id);
    this.rpmBuckets.delete(id);
    if (this.vault.keys.length === before) throw new Error('Không tìm thấy API Key.');
    this.save();
    return { ok: true, deletedId: id };
  }

  getPublicState(endpoints = {}) {
    return {
      settings: this.getSettings(),
      endpoints,
      keys: this.vault.keys.map((k) => this.sanitizeKeyForUi(k)),
      recentLogs: this.vault.recentLogs.slice(0, 40)
    };
  }

  authenticateRequest(req, clientIp = '') {
    if (!this.vault.settings.enabled) {
      return {
        ok: false,
        status: 503,
        type: 'service_unavailable',
        code: 'GATEWAY_DISABLED',
        error: 'TunLink External API Gateway đang tạm tắt trên máy này.'
      };
    }

    const token = this.extractBearerKey(req);
    if (!token) {
      return {
        ok: false,
        status: 401,
        type: 'authentication_error',
        code: 'MISSING_API_KEY',
        error: 'Thiếu API Key (Authorization: Bearer sk-tl-... hoặc x-api-key).'
      };
    }

    if (/^sk-tl-.*\.\.\./i.test(token) || token.includes('YOUR_API_KEY')) {
      return {
        ok: false,
        status: 401,
        type: 'authentication_error',
        code: 'MASKED_API_KEY',
        error: 'Bạn đang dán chuỗi API Key rút gọn/mẫu (sk-tl-... hoặc <YOUR_API_KEY>). Hãy bấm nút Copy Key đầy đủ trong TunLink.'
      };
    }

    const tokenHash = sha256Hex(token);
    const matched = this.findKeyByHash(tokenHash);

    if (!matched) {
      return {
        ok: false,
        status: 401,
        type: 'authentication_error',
        code: 'INVALID_API_KEY',
        keyHash: tokenHash,
        error: 'API Key không hợp lệ, chưa được đồng bộ lên máy Hub, hoặc đã bị thu hồi.'
      };
    }

    if (matched.enabled === false) {
      return {
        ok: false,
        status: 403,
        type: 'permission_error',
        code: 'API_KEY_DISABLED',
        error: 'API Key này đang bị tạm khóa.'
      };
    }

    if (matched.expiresAt && Date.parse(matched.expiresAt) <= Date.now()) {
      return {
        ok: false,
        status: 403,
        type: 'permission_error',
        code: 'API_KEY_EXPIRED',
        error: 'API Key đã hết hạn sử dụng.'
      };
    }

    this.ensureTodayCounters(matched);

    // Sliding 60s RPM check
    const now = Date.now();
    const rpmLimit = Number(matched.rpmLimit) || 0;
    let bucket = (this.rpmBuckets.get(matched.id) || []).filter((ts) => now - ts < 60000);
    if (rpmLimit > 0 && bucket.length >= rpmLimit) {
      const oldest = bucket[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((60000 - (now - oldest)) / 1000));
      return {
        ok: false,
        status: 429,
        type: 'rate_limit_error',
        code: 'RPM_LIMIT_EXCEEDED',
        retryAfterSec,
        error: `Vượt giới hạn ${rpmLimit} request/phút. Thử lại sau ${retryAfterSec}s.`
      };
    }
    bucket.push(now);
    this.rpmBuckets.set(matched.id, bucket);

    // Daily request quota
    const dailyReqLimit = Number(matched.dailyReqLimit) || 0;
    if (dailyReqLimit > 0 && matched.stats.todayRequests >= dailyReqLimit) {
      return {
        ok: false,
        status: 429,
        type: 'rate_limit_error',
        code: 'DAILY_REQUEST_LIMIT_EXCEEDED',
        retryAfterSec: 60,
        error: `Đã đạt hạn mức ${dailyReqLimit} lượt gọi trong ngày.`
      };
    }

    // Daily token quota
    const dailyTokenLimit = Number(matched.dailyTokenLimit) || 0;
    if (dailyTokenLimit > 0 && matched.stats.todayTokens >= dailyTokenLimit) {
      return {
        ok: false,
        status: 429,
        type: 'rate_limit_error',
        code: 'DAILY_TOKEN_LIMIT_EXCEEDED',
        retryAfterSec: 60,
        error: `Đã đạt hạn mức ${dailyTokenLimit} token trong ngày.`
      };
    }

    return {
      ok: true,
      key: matched,
      quota: {
        rpmRemaining: rpmLimit > 0 ? Math.max(0, rpmLimit - bucket.length) : null,
        dailyReqRemaining: dailyReqLimit > 0 ? Math.max(0, dailyReqLimit - matched.stats.todayRequests) : null,
        dailyTokenRemaining: dailyTokenLimit > 0 ? Math.max(0, dailyTokenLimit - matched.stats.todayTokens) : null
      }
    };
  }

  recordUsage(key, { model = '', promptTokens = 0, completionTokens = 0, status = 200, ok = true, clientIp = '', userAgent = '', servedBy = '', latencyMs = 0, error = '' }) {
    this.ensureTodayCounters(key);
    const totalTok = Math.max(0, Number(promptTokens) || 0) + Math.max(0, Number(completionTokens) || 0);
    key.stats.requests += 1;
    key.stats.todayRequests += 1;
    if (ok) key.stats.success += 1;
    else key.stats.errors += 1;
    key.stats.estPromptTokens += Math.max(0, Number(promptTokens) || 0);
    key.stats.estCompletionTokens += Math.max(0, Number(completionTokens) || 0);
    key.stats.todayTokens += totalTok;
    key.stats.lastUsedAt = new Date().toISOString();
    key.stats.lastIp = String(clientIp || '');
    key.stats.lastUserAgent = String(userAgent || '').slice(0, 80);
    if (model) key.stats.lastModel = String(model);
    const safeError = ok ? '' : redactMediaDataUrls(String(error || '')).slice(0, 180);
    key.stats.lastError = safeError;

    this.vault.recentLogs.unshift({
      id: `extlog-${crypto.randomBytes(4).toString('hex')}`,
      at: key.stats.lastUsedAt,
      keyId: key.id,
      keyName: key.name,
      scopeType: key.scopeType,
      model: String(model || ''),
      servedBy: String(servedBy || ''),
      status,
      ok,
      tokens: totalTok,
      latencyMs: Math.round(Number(latencyMs) || 0),
      ip: String(clientIp || ''),
      error: safeError.slice(0, 140)
    });
    this.save();
  }

  /**
   * Record failed External API authentication or endpoint errors without storing plaintext keys.
   */
  recordAuthFailure({
    status = 401,
    code = 'INVALID_API_KEY',
    error = '',
    endpoint = '',
    clientIp = '',
    userAgent = '',
    keyId = '',
    keyName = '',
    servedBy = ''
  } = {}) {
    this.vault.recentLogs.unshift({
      id: `extlog-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      keyId: String(keyId || 'auth'),
      keyName: String(keyName || code || 'AUTH_ERROR'),
      scopeType: 'gateway',
      model: String(endpoint || ''),
      servedBy: String(servedBy || ''),
      status: Number(status) || 401,
      ok: false,
      tokens: 0,
      latencyMs: 0,
      ip: String(clientIp || ''),
      userAgent: String(userAgent || '').slice(0, 80),
      error: String(error || code || 'Authentication failed').slice(0, 140)
    });
    this.save();
  }

  getEligibleNodesForKey(key, { config, linkedNodes = [] }) {
    const pinned = String(key.preferredNodeId || '').trim();
    if (key.scopeType === 'machine') {
      const targetId = key.targetNodeId || config.nodeId;
      return linkedNodes.filter((n) => n && n.nodeId === targetId && n.online);
    }
    const targetSwarmId = key.swarmId || getActiveSwarmId(config);
    const eligible = linkedNodes.filter((n) => n && n.online && (!targetSwarmId || isNodeInSwarm(config, n.nodeId, targetSwarmId)));
    if (pinned) {
      const preferred = eligible.filter((n) => n.nodeId === pinned);
      if (preferred.length > 0) {
        return [...preferred, ...eligible.filter((n) => n.nodeId !== pinned)];
      }
    }
    return eligible;
  }

  listModelsForKey(key, { config, linkedNodes = [], nodeToSlot = {}, aiPoolState = null }) {
    const eligibleNodes = this.getEligibleNodesForKey(key, { config, linkedNodes });
    const models = [];
    const seen = new Set();
    const pushModel = (id, ownedBy, extra = {}) => {
      if (!id || seen.has(id)) return;
      if (!matchesAllowedModels(key.allowedModels, id)) return;
      seen.add(id);
      models.push({
        id,
        object: 'model',
        created: Math.floor(Date.parse(key.createdAt || Date.now()) / 1000) || Math.floor(Date.now() / 1000),
        owned_by: ownedBy,
        ...extra
      });
    };

    if (key.scopeType === 'swarm') {
      if (key.allowLocalAi !== false || key.allowApiPool) {
        pushModel('swarm/auto', 'tunlink-swarm');
        pushModel('swarm/round-robin', 'tunlink-swarm');
        pushModel('swarm/fast', 'tunlink-swarm');
        pushModel('swarm/coding', 'tunlink-swarm');
      }
      if (key.allowSwarmOrchestrate) {
        pushModel('swarm/orchestrate', 'tunlink-swarm');
      }
    } else {
      pushModel('auto', key.targetNodeName || 'tunlink-node');
      pushModel('machine/auto', key.targetNodeName || 'tunlink-node');
    }

    if (key.allowLocalAi !== false) {
      for (const node of eligibleNodes) {
        if (!node.ollama?.available) continue;
        const slotNum = nodeToSlot[node.nodeId] || (node.isSelf ? 1 : '');
        for (const m of node.ollama.models || []) {
          if (!m?.name) continue;
          pushModel(m.name, node.nodeName || node.nodeId);
          if (key.scopeType === 'swarm' && slotNum) {
            pushModel(`node/${slotNum}/${m.name}`, node.nodeName || node.nodeId);
          }
        }
      }
      for (const engine of ['magnitude', 'strata', 'basalt']) {
        for (const node of eligibleNodes) {
          if (!node?.[engine]?.available) continue;
          for (const m of node[engine].models || []) {
            const mName = typeof m === 'string' ? m : (m?.name || m?.id);
            if (!mName) continue;
            pushModel(mName, node.nodeName || node.nodeId, { engine });
          }
        }
      }
    }

    if (key.allowApiPool) {
      pushModel('api/auto', 'tunlink-api-pool');
      const providers = Array.isArray(aiPoolState?.apiProviders) ? aiPoolState.apiProviders : [];
      for (const p of providers) {
        if (p?.enabled !== false && p?.model) {
          pushModel(`api/${p.provider}/${p.model}`, `api-pool:${p.provider}`);
        }
      }
    }

    if (key.allowCliPool) {
      pushModel('cli/auto', 'tunlink-cli-pool');
    }

    return {
      object: 'list',
      data: models
    };
  }

  getNodeLocalEngines(node) {
    if (!node) return [];
    const engines = [];
    if (node.ollama?.available && Array.isArray(node.ollama.models) && node.ollama.models.length > 0) {
      const models = node.ollama.models.map((m) => m?.name).filter(Boolean);
      if (models.length > 0) {
        engines.push({
          engine: 'ollama',
          models,
          defaultModel: node.activeModel || node.ollama.loadedModels?.[0]?.name || models[0]
        });
      }
    }
    for (const eng of ['magnitude', 'strata', 'basalt']) {
      if (!node[eng]?.available) continue;
      const models = (Array.isArray(node[eng].models) ? node[eng].models : [])
        .map((m) => (typeof m === 'string' ? m : (m?.name || m?.id)))
        .filter(Boolean);
      const active = String(node[eng].activeModel || '').trim();
      const effectiveModels = models.length > 0 ? models : [active || 'auto'];
      engines.push({
        engine: eng,
        models: effectiveModels,
        defaultModel: active || effectiveModels[0] || 'auto'
      });
    }
    return engines;
  }

  resolveLocalModelCandidates({ key, requestedModel, config, linkedNodes = [], nodeToSlot = {}, modelLab = null }) {
    const eligible = this.getEligibleNodesForKey(key, { config, linkedNodes })
      .filter((n) => this.getNodeLocalEngines(n).length > 0);
    if (eligible.length === 0) return [];

    const req = String(requestedModel || '').trim();
    const preferredNodeId = String(key.preferredNodeId || '').trim();
    const pinnedEngine = normalizeEnginePreference(key.enginePreference);
    const engineOrder = (n) => {
      const available = this.getNodeLocalEngines(n);
      const nodePref = normalizeEnginePreference(n.preferredLocalEngine);
      const rank = (eng) => {
        if (pinnedEngine && pinnedEngine !== 'auto' && eng === pinnedEngine) return 0;
        if (nodePref && nodePref !== 'auto' && eng === nodePref) return 1;
        if (eng === 'ollama') return 2;
        if (eng === 'magnitude') return 3;
        if (eng === 'strata') return 4;
        return 5;
      };
      return [...available].sort((a, b) => rank(a.engine) - rank(b.engine));
    };

    const scoreNode = (n) => {
      const vram = Number(n.gpu?.vramGb || 0);
      const aiScore = Number(n.aiScore || 0);
      const busyPenalty = n.busy ? -500 : 0;
      const inFlight = this.getInFlightCount(n.nodeId);
      const parallelCap = this.getNodeParallelCapacity(n);
      const inFlightPenalty = inFlight * 450;
      const loadedBonus = (n.ollama?.loadedModels?.length || 0) > 0 ? 120 : 0;
      const preferredBonus = preferredNodeId && n.nodeId === preferredNodeId && !n.busy && inFlight < parallelCap ? 2500 : 0;
      return preferredBonus + aiScore + vram * 40 + loadedBonus + busyPenalty - inFlightPenalty;
    };

    // Explicit node/<slot>/<model> route
    const nodeSlotMatch = /^node\/(\d+)\/(.+)$/i.exec(req);
    if (nodeSlotMatch) {
      const slotStr = nodeSlotMatch[1];
      const exactModel = nodeSlotMatch[2].trim();
      const targetNode = eligible.find((n) => String(nodeToSlot[n.nodeId] || (n.isSelf ? '1' : '')) === slotStr);
      if (!targetNode) return [];
      for (const entry of engineOrder(targetNode)) {
        const foundModel = entry.models.find((m) => m === exactModel) || entry.models.find((m) => m.startsWith(exactModel));
        if (foundModel) return [{ node: targetNode, model: foundModel, engine: entry.engine }];
      }
      return [];
    }

    const sortedNodes = [...eligible].sort((a, b) => scoreNode(b) - scoreNode(a));

    // Concrete model name (e.g. qwen2.5:14b, qwen4:35b-a3b, local:...) -> return all matching node+engine pairs sorted by load/score
    const isVirtual = !req || req === 'auto' || req === 'machine/auto' || req === 'swarm/auto' || req === 'swarm/round-robin' || req === 'swarm/fast' || req === 'swarm/coding';
    if (!isVirtual) {
      const candidates = [];
      const seen = new Set();
      const reqLower = req.toLowerCase();
      const addMatch = (n, entry, mName) => {
        const k = `${n.nodeId}:${entry.engine}:${mName}`;
        if (seen.has(k)) return;
        seen.add(k);
        candidates.push({ node: n, model: mName, engine: entry.engine });
      };
      for (const n of sortedNodes) {
        for (const entry of engineOrder(n)) {
          const exact = entry.models.find((m) => m === req || m.toLowerCase() === reqLower);
          if (exact) addMatch(n, entry, exact);
        }
      }
      for (const n of sortedNodes) {
        for (const entry of engineOrder(n)) {
          const pref = entry.models.find((m) => m.toLowerCase().startsWith(reqLower) || m.toLowerCase().includes(reqLower));
          if (pref) addMatch(n, entry, pref);
        }
      }
      return candidates;
    }

    const pickModelForEntry = (entry) => {
      const allModels = entry.models;
      let chosenModel = entry.defaultModel || allModels[0];
      if (req === 'swarm/coding') {
        chosenModel = allModels.find((m) => /coder|codellama|deepseek-coder|qwen2\.5-coder|qwen3|qwen4/i.test(m)) || chosenModel;
      } else if (req === 'swarm/fast') {
        chosenModel = allModels.find((m) => /:([1-8]b|mini|flash|small|0\.5b|1\.5b|3b|7b|8b)/i.test(m)) || allModels[allModels.length - 1] || chosenModel;
      }
      return chosenModel;
    };

    const buildCandidatesForNodes = (nodeList) => {
      const primary = [];
      const secondary = [];
      for (const n of nodeList) {
        const entries = engineOrder(n);
        if (entries.length === 0) continue;
        primary.push({ node: n, model: pickModelForEntry(entries[0]), engine: entries[0].engine });
        for (let idx = 1; idx < entries.length; idx += 1) {
          secondary.push({ node: n, model: pickModelForEntry(entries[idx]), engine: entries[idx].engine });
        }
      }
      if (pinnedEngine && pinnedEngine !== 'auto') {
        const all = [...primary, ...secondary];
        if (preferredNodeId) {
          const prefMatching = all.filter((c) => c.node.nodeId === preferredNodeId && c.engine === pinnedEngine);
          const prefFallback = all.filter((c) => c.node.nodeId === preferredNodeId && c.engine !== pinnedEngine);
          const otherMatching = all.filter((c) => c.node.nodeId !== preferredNodeId && c.engine === pinnedEngine);
          const otherFallback = all.filter((c) => c.node.nodeId !== preferredNodeId && c.engine !== pinnedEngine);
          return [...prefMatching, ...prefFallback, ...otherMatching, ...otherFallback];
        }
        const matching = all.filter((c) => c.engine === pinnedEngine);
        const others = all.filter((c) => c.engine !== pinnedEngine);
        return [...matching, ...others];
      }
      return [...primary, ...secondary];
    };

    const candidates = buildCandidatesForNodes(sortedNodes);

    const useRoundRobin =
      key.scopeType === 'swarm' &&
      (req === 'swarm/round-robin' || ((req === 'swarm/auto' || !req) && normalizeRoutingMode(key.routingMode) === 'round-robin'));

    if (useRoundRobin && eligible.length > 0) {
      const ordered = [...eligible].sort((a, b) => {
        const sa = Number(nodeToSlot[a.nodeId] || (a.isSelf ? 1 : 999));
        const sb = Number(nodeToSlot[b.nodeId] || (b.isSelf ? 1 : 999));
        if (sa !== sb) return sa - sb;
        return String(a.nodeId || '').localeCompare(String(b.nodeId || ''));
      });
      const cursor = this.roundRobinCursor.get(key.id) || 0;
      const offset = cursor % ordered.length;
      this.roundRobinCursor.set(key.id, cursor + 1);
      const rotated = [...ordered.slice(offset), ...ordered.slice(0, offset)];
      return buildCandidatesForNodes(rotated);
    }

    // Prioritize Model Lab pick only when that node is currently idle (0 in-flight and not busy) and no explicit engine/node pin overrides it
    if (!preferredNodeId && (!pinnedEngine || pinnedEngine === 'auto' || pinnedEngine === 'ollama') && modelLab && typeof modelLab.selectOptimalLocalModelForTask === 'function') {
      try {
        const instruction = req === 'swarm/coding' ? 'coding' : req === 'swarm/fast' ? 'fast chat' : 'analyze';
        const pseudoRoster = eligible
          .filter((n) => n.ollama?.available)
          .map((n) => ({
            nodeId: n.nodeId,
            nodeName: n.nodeName,
            isSelf: n.isSelf,
            busy: n.busy,
            vramGb: Number(n.gpu?.vramGb || 0),
            ollamaAvailable: true,
            activeModel: n.activeModel || '',
            models: (n.ollama?.models || []).map((m) => m?.name || m).filter(Boolean)
          }));
        const picked = modelLab.selectOptimalLocalModelForTask({
          instruction,
          roster: pseudoRoster
        });
        const rec = picked?.recommended;
        if (rec?.nodeId && rec?.model) {
          const pickedNode = eligible.find((n) => n.nodeId === rec.nodeId);
          if (pickedNode && !pickedNode.busy && this.getInFlightCount(pickedNode.nodeId) === 0) {
            return [
              { node: pickedNode, model: rec.model, engine: 'ollama' },
              ...candidates.filter((c) => !(c.node.nodeId === pickedNode.nodeId && c.engine === 'ollama'))
            ];
          }
        }
      } catch {}
    }

    return candidates;
  }

  resolveLocalModelTarget(opts) {
    return this.resolveLocalModelCandidates(opts)[0] || null;
  }

  async handleStatusForKey(key, context) {
    const models = this.listModelsForKey(key, context);
    const eligible = this.getEligibleNodesForKey(key, context);
    const nodes = eligible.map((n) => {
      const numCtx = resolveNodeNumCtx(n, context.config?.ollamaNumCtx || 8192);
      const engines = this.getNodeLocalEngines(n);
      const modelsCount = engines.reduce((acc, e) => acc + e.models.length, 0);
      return {
        nodeId: n.nodeId,
        nodeName: n.nodeName || n.nodeId,
        vramGb: Number(n.gpu?.vramGb || 0),
        ramGb: Number(n.ram?.totalGb || 0),
        numCtx,
        modelsCount,
        engines: engines.map((e) => e.engine)
      };
    });
    const effectiveSwarmContext = computeEffectiveSwarmContext(nodes);
    const effectiveSwarmVramGb = Math.round(nodes.reduce((acc, n) => acc + n.vramGb, 0) * 10) / 10;
    const effectiveSwarmRamGb = Math.round(nodes.reduce((acc, n) => acc + n.ramGb, 0) * 10) / 10;
    return {
      ok: true,
      gateway: 'TunLink External API',
      scopeType: key.scopeType,
      routingMode: normalizeRoutingMode(key.routingMode),
      effectiveSwarmContext,
      effectiveSwarmVramGb,
      effectiveSwarmRamGb,
      nodes,
      keyId: key.id,
      keyName: key.name,
      targetNodeName: key.scopeType === 'machine' ? (key.targetNodeName || context.config.nodeName) : null,
      permissions: {
        localAi: key.allowLocalAi !== false,
        apiPool: Boolean(key.allowApiPool),
        cliPool: Boolean(key.allowCliPool),
        swarmOrchestrate: Boolean(key.allowSwarmOrchestrate)
      },
      quota: {
        rpmLimit: key.rpmLimit,
        dailyReqLimit: key.dailyReqLimit,
        dailyTokenLimit: key.dailyTokenLimit,
        todayRequests: key.stats?.todayRequests || 0,
        todayTokens: key.stats?.todayTokens || 0
      },
      onlineNodesCount: eligible.length,
      modelsCount: models.data.length,
      models: models.data.map((m) => m.id)
    };
  }

  /**
   * Multi-machine parallel orchestration (`swarm/orchestrate` or `routingMode === 'orchestrate'`).
   * - Long contexts (>= 10,000 chars): Map-Reduce chunks in parallel across up to 4 online machines,
   *   then synthesize on the lead node — expanding effective context across the cluster.
   * - Standard prompts: Dispatch parallel complementary/verification passes across online machines,
   *   then synthesize into one unified answer.
   */
  async runMultiNodeOrchestration({ key, messages, config, linkedNodes = [], nodeToSlot = {}, modelLab = null, matrix = null, swarm, profileSettingsStore = null }) {
    if (!swarm || typeof swarm.callNodeAi !== 'function') {
      throw new Error('Bộ điều phối Swarm chưa sẵn sàng.');
    }
    const inbound = profileSettingsStore
      ? profileSettingsStore.resolveExternalInboundProfile({
          source: 'world-api',
          keyProfile: key?.memoryProfile || '',
          lockKeyProfile: Boolean(key?.lockMemoryProfile)
        })
      : {
          profileId: key?.memoryProfile || EXTERNAL_INBOUND_PROFILE_SLUG,
          isExternalInbound: !key?.memoryProfile,
          lockMemoryProfile: !key?.memoryProfile || Boolean(key?.lockMemoryProfile),
          policy: { swarm_shield_strict: !key?.memoryProfile, owner_dev_mode: false, allow_internal_code_graph: false }
        };
    const inboundCallOpts = {
      memoryProfile: inbound.profileId,
      lockMemoryProfile: inbound.lockMemoryProfile,
      swarmShieldStrict: inbound.policy.swarm_shield_strict,
      ownerDevMode: inbound.policy.owner_dev_mode,
      allowInternalCodeGraph: inbound.policy.allow_internal_code_graph
    };
    const candidates = this.resolveLocalModelCandidates({
      key,
      requestedModel: 'swarm/auto',
      config,
      linkedNodes,
      nodeToSlot,
      modelLab
    });
    if (candidates.length === 0) {
      throw new Error('Không có máy Swarm nào đang sẵn sàng để điều phối.');
    }

    if (candidates.length === 1) {
      const target = candidates[0];
      const nodeName = target.node.nodeName || target.node.nodeId;
      this.trackNodeInFlight(target.node.nodeId, 1);
      try {
        const out = await swarm.callNodeAi({
          targetNodeId: target.node.nodeId,
          engine: (target.engine && target.engine !== 'ollama') ? target.engine : 'local-ai',
          model: target.model,
          messages,
          ...inboundCallOpts
        });
        return {
          reply: out?.reply || '',
          servedBy: out?.nodeName || nodeName,
          model: `swarm/orchestrate (${out?.model || target.model})`,
          nodesUsed: 1,
          mode: 'single-node'
        };
      } finally {
        this.trackNodeInFlight(target.node.nodeId, -1);
      }
    }

    const workers = candidates.slice(0, Math.min(candidates.length, 4));
    const lead = workers[0];
    const systemText = messages
      .filter((m) => m?.role === 'system')
      .map((m) => normalizeContentToString(m.content).trim())
      .filter(Boolean)
      .join('\n\n');
    const nonSystemMsgs = messages.filter((m) => m?.role !== 'system');
    const lastUserMsg = [...nonSystemMsgs].reverse().find((m) => m?.role === 'user') || nonSystemMsgs[nonSystemMsgs.length - 1];
    const lastUserText = normalizeContentToString(lastUserMsg?.content || '');
    const compactTaskText = lastUserText.length > 1200
      ? `${lastUserText.slice(0, 320)}\n... [nội dung dài đã chia đều cho các máy] ...\n${lastUserText.slice(-600)}`
      : lastUserText;
    const totalChars = nonSystemMsgs.reduce((acc, m) => acc + normalizeContentToString(m?.content).length, 0);
    const isLongContext = totalChars >= 10000;

    let chunks = [];
    if (isLongContext) {
      const contextBody = nonSystemMsgs
        .map((m) => `${String(m?.role || 'user').toUpperCase()}: ${normalizeContentToString(m?.content)}`)
        .join('\n\n');
      chunks = splitTextIntoChunks(contextBody, workers.length, 400);
    }

    const activeWorkers = isLongContext ? workers.slice(0, chunks.length) : workers;

    const settled = await Promise.allSettled(
      activeWorkers.map(async (w, idx) => {
        const nodeId = w.node.nodeId;
        const nodeName = w.node.nodeName || nodeId;
        const actionLabel = isLongContext
          ? `Swarm Map-Reduce (Phần ${idx + 1}/${activeWorkers.length})`
          : `Swarm Song song (Máy ${idx + 1}/${activeWorkers.length})`;
        const flowId = matrix?.beginFlow?.({
          fromNodeId: '__external_client__',
          fromNodeName: `API: ${key.name}`,
          toNodeId: nodeId,
          toNodeName: nodeName,
          actionType: 'ext-api',
          actionLabel,
          engine: 'local-ai',
          model: w.model,
          detail: (() => {
            const p = extractPromptPreview({ messages }, 95);
            const meta = isLongContext ? `${chunks[idx].length} chars` : `${messages.length} msgs`;
            return p ? `${p} (${meta})` : meta;
          })()
        });
        this.trackNodeInFlight(nodeId, 1);
        try {
          let workerMessages;
          if (isLongContext) {
            workerMessages = [
              ...(systemText ? [{ role: 'system', content: systemText }] : []),
              {
                role: 'user',
                content: `[Đoạn dữ liệu ${idx + 1}/${chunks.length}]\n${chunks[idx]}\n\n---\nYêu cầu người dùng:\n${compactTaskText}\n\nHãy trích xuất đầy đủ các thông tin, bằng chứng hoặc phần trả lời liên quan trực tiếp đến yêu cầu từ đoạn dữ liệu trên.`
              }
            ];
          } else if (idx === 0) {
            workerMessages = messages;
          } else {
            const extraSys = [
              systemText,
              `Bạn là Máy #${idx + 1} (${nodeName}) chạy song song cùng Máy chính trong TunLink Swarm. Hãy tự kiểm tra độc lập, bổ sung góc nhìn còn thiếu hoặc chỉ ra edge case quan trọng cho câu hỏi dưới đây.`
            ]
              .filter(Boolean)
              .join('\n\n');
            workerMessages = [{ role: 'system', content: extraSys }, ...nonSystemMsgs];
          }

          const out = await swarm.callNodeAi({
            targetNodeId: nodeId,
            engine: (w.engine && w.engine !== 'ollama') ? w.engine : 'local-ai',
            model: w.model,
            messages: workerMessages,
            ...inboundCallOpts
          });
          if (flowId) matrix?.endFlow?.(flowId, { status: 'done', model: out?.model || w.model });
          return {
            nodeId,
            nodeName: out?.nodeName || nodeName,
            model: out?.model || w.model,
            reply: String(out?.reply || '').trim()
          };
        } catch (err) {
          if (flowId) matrix?.endFlow?.(flowId, { status: 'error', detail: err.message });
          throw err;
        } finally {
          this.trackNodeInFlight(nodeId, -1);
        }
      })
    );

    const succeeded = settled
      .filter((r) => r.status === 'fulfilled' && r.value?.reply)
      .map((r) => r.value);

    if (succeeded.length === 0) {
      const firstErr = settled.find((r) => r.status === 'rejected')?.reason;
      throw firstErr || new Error('Tất cả máy Swarm tham gia điều phối đều gặp lỗi.');
    }

    if (succeeded.length === 1) {
      return {
        reply: succeeded[0].reply,
        servedBy: succeeded[0].nodeName,
        model: `swarm/orchestrate (${succeeded[0].model})`,
        nodesUsed: 1,
        mode: isLongContext ? 'map-reduce-single' : 'parallel-single'
      };
    }

    const partsText = succeeded
      .map((s, idx) => `### Kết quả từ Máy ${idx + 1} (${s.nodeName} • ${s.model}):\n${s.reply}`)
      .join('\n\n');

    const synthPrompt = isLongContext
      ? `Dưới đây là các phần trích xuất song song từ ${succeeded.length} máy trong TunLink Swarm cho cùng một ngữ cảnh dài:\n\n${partsText}\n\n---\nYêu cầu gốc của người dùng:\n${compactTaskText}\n\nHãy tổng hợp thành MỘT câu trả lời thống nhất, đầy đủ, không lặp lại và dùng đúng ngôn ngữ của người dùng.`
      : `Dưới đây là kết quả suy luận song song từ ${succeeded.length} máy trong TunLink Swarm:\n\n${partsText}\n\n---\nYêu cầu gốc của người dùng:\n${compactTaskText}\n\nHãy tổng hợp, đối chiếu và chắt lọc thành MỘT câu trả lời hoàn chỉnh, chính xác nhất (dùng đúng ngôn ngữ của người dùng, không cần liệt kê tên máy trừ khi hữu ích).`;

    let finalReply = '';
    try {
      this.trackNodeInFlight(lead.node.nodeId, 1);
      const synthOut = await swarm.callNodeAi({
        targetNodeId: lead.node.nodeId,
        engine: (lead.engine && lead.engine !== 'ollama') ? lead.engine : 'local-ai',
        model: lead.model,
        messages: [
          ...(systemText ? [{ role: 'system', content: systemText }] : []),
          { role: 'user', content: synthPrompt }
        ],
        ...inboundCallOpts
      });
      finalReply = String(synthOut?.reply || '').trim();
    } catch {
      finalReply = succeeded[0].reply;
    } finally {
      this.trackNodeInFlight(lead.node.nodeId, -1);
    }

    return {
      reply: finalReply || succeeded[0].reply,
      servedBy: succeeded.map((s) => s.nodeName).join(' + '),
      model: `swarm/orchestrate (${succeeded.length} máy)`,
      nodesUsed: succeeded.length,
      mode: isLongContext ? 'map-reduce' : 'parallel-collab'
    };
  }

  async handleChatCompletions({ key, body, req, res, clientIp = '', deps }) {
    const startedAt = Date.now();
    const userAgent = String(req?.headers?.['user-agent'] || '');
    const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
    if (rawMessages.length === 0) {
      const err = buildOpenAiError(400, 'Field "messages" must be a non-empty array.');
      res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(err.body));
    }
    const MAX_EXTERNAL_MESSAGES = 200;
    if (rawMessages.length > MAX_EXTERNAL_MESSAGES) {
      const err = buildOpenAiError(400, `Field "messages" exceeds maximum of ${MAX_EXTERNAL_MESSAGES} items.`);
      res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(err.body));
    }

    const mediaCheck = sanitizeExternalMultimodalMessages(rawMessages);
    if (!mediaCheck.ok) {
      const err = buildOpenAiError(403, mediaCheck.error, 'permission_error', mediaCheck.code || 'INTERNAL_MEDIA_URL_BLOCKED');
      this.recordUsage(key, { model: String(body?.model || 'auto'), promptTokens: 0, status: 403, ok: false, clientIp, userAgent, error: err.body.error.message });
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(err.body));
    }
    const sanitizedMessages = mediaCheck.sanitizedMessages;

    const defaultModel = key.scopeType === 'swarm' ? 'swarm/auto' : 'auto';
    const requestedModel = String(body?.model || defaultModel).trim() || defaultModel;
    const isStream = Boolean(body?.stream);
    const shieldRes = guardBoundaryPayload({
      boundary: 'world-api',
      messages: sanitizedMessages,
      taskId: `world-api:${key?.id || 'anon'}:${requestedModel}`,
      maxRunsPerHour: Math.max(120, Number(key?.rateLimitPerMin || 60) * 60),
      checkLoop: true
    });
    if (!shieldRes.ok) {
      const status = shieldRes.guard === 'loop' ? 429 : 403;
      const errType = shieldRes.guard === 'loop' ? 'rate_limit_error' : 'permission_error';
      const err = buildOpenAiError(status, `[Swarm Shield] ${shieldRes.reason}`, errType, shieldRes.code || 'SHIELD_BLOCKED');
      this.recordUsage(key, { model: requestedModel, promptTokens: 0, status, ok: false, clientIp, userAgent, error: err.body.error.message });
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(err.body));
    }
    const guardedMessages = Array.isArray(shieldRes.messages) ? shieldRes.messages : sanitizedMessages;
    const activeNumCtx = (() => {
      const nodeList = Array.isArray(deps?.linkedNodes) ? deps.linkedNodes : [];
      const maxNodeCtx = nodeList.reduce((max, n) => Math.max(
        max,
        Number(
          n?.hostSensor?.max_ctx ||
          n?.max_ctx ||
          n?.ollama?.loadedModels?.[0]?.contextLength ||
          n?.localAiConfig?.ollama?.ollamaNumCtx ||
          n?.ollamaNumCtx ||
          n?.ollama?.numCtx ||
          0
        )
      ), 0);
      return maxNodeCtx || Number(deps?.config?.ollamaNumCtx) || 0;
    })();
    const compressed = body?.skipCompression === true
      ? { messages: guardedMessages, originalTokens: estimateMessagesTokens(guardedMessages), compressedTokens: estimateMessagesTokens(guardedMessages), tokensSaved: 0 }
      : compressMessages(guardedMessages, { activeNumCtx });
    const messages = compressed.messages.length > 0 ? compressed.messages : guardedMessages;
    const promptTokensEst = estimateMessagesTokens(messages);

    const lastUserMsg = [...messages].reverse().find((m) => String(m?.role || '').toLowerCase() === 'user');
    const lastUserText = extractMessageText(lastUserMsg?.content || '').trim();
    const tierInfo = classifyRoutingTier(lastUserText, { messages });

    const routingMode = normalizeRoutingMode(key.routingMode);
    const cacheEligible = Boolean(
      !body?.noCache &&
      !body?.tools &&
      lastUserText.length >= 8 &&
      routingMode !== 'round-robin' &&
      requestedModel !== 'swarm/round-robin' &&
      (body?.temperature === undefined || Number(body.temperature) <= 0.4)
    );

    if (!matchesAllowedModels(key.allowedModels, requestedModel)) {
      const err = buildOpenAiError(403, `Model "${requestedModel}" is not in this API key's allowedModels whitelist.`, 'permission_error', 'MODEL_NOT_ALLOWED');
      this.recordUsage(key, { model: requestedModel, promptTokens: promptTokensEst, status: 403, ok: false, clientIp, userAgent, error: err.body.error.message });
      res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify(err.body));
    }

    const { config, linkedNodes, nodeToSlot, modelLab, matrix, callMeshExternalApi, peerFetch, findLinkedTarget, peerAuthHeaders, aiPool, aiPoolState, swarm, getStrataLocalApiKey, loopBreaker, profileSettingsStore = null } = deps;

    if (loopBreaker && body?.bypassLoopBreaker !== true) {
      const callerKey = `${key?.id || 'ext'}::${clientIp || 'local'}::${requestedModel}`;
      const lb = loopBreaker.check({ callerKey, messages, model: requestedModel });
      if (!lb.allow) {
        this.recordUsage(key, {
          model: requestedModel,
          promptTokens: promptTokensEst,
          status: lb.action === 'hard_block' ? 429 : 200,
          ok: false,
          clientIp,
          userAgent,
          servedBy: 'loop-breaker',
          error: lb.error
        });
        if (lb.action === 'hard_block') {
          const err = buildOpenAiError(429, `[TunLink Loop-Breaker] ${lb.error}`, 'rate_limit_error', lb.code);
          res.writeHead(429, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
            'Retry-After': String(lb.retryAfterSec || 60),
            'X-TunLink-Loop-Breaker': 'cooldown'
          });
          return res.end(JSON.stringify(err.body));
        }
        const stopPayload = buildOpenAiLoopBreakResponse({
          model: requestedModel,
          reason: lb.reason,
          detail: lb.error,
          stream: isStream
        });
        if (isStream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
            'X-TunLink-Served-By': 'loop-breaker',
            'X-TunLink-Loop-Breaker': 'tripped'
          });
          return res.end(stopPayload);
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
          'X-TunLink-Served-By': 'loop-breaker',
          'X-TunLink-Loop-Breaker': 'tripped'
        });
        return res.end(JSON.stringify(stopPayload));
      }
    }

    const sendOpenAiJsonReply = (replyText, usedModel, servedBy, extraUsage = null, extraHeaders = {}, skipStreamHead = false) => {
      const completionTokens = extraUsage?.completion_tokens ?? estimateTextTokens(replyText);
      const promptTokens = extraUsage?.prompt_tokens ?? promptTokensEst;
      this.recordUsage(key, {
        model: usedModel,
        promptTokens,
        completionTokens,
        status: 200,
        ok: true,
        clientIp,
        userAgent,
        servedBy,
        latencyMs: Date.now() - startedAt
      });
      if (isStream) {
        return writeSyntheticSse(res, {
          model: usedModel,
          content: replyText,
          skipHead: skipStreamHead,
          headers: {
            'Cache-Control': 'no-store',
            'X-TunLink-Served-By': servedBy,
            'X-TunLink-Scope': key.scopeType,
            'X-TunLink-Media-Privacy': 'ram-only-zero-disk',
            ...extraHeaders
          }
        });
      }
      const payload = {
        id: `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: usedModel,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: String(replyText || '') },
            finish_reason: 'stop'
          }
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens
        }
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'X-TunLink-Served-By': servedBy,
        'X-TunLink-Scope': key.scopeType,
        'X-TunLink-Media-Privacy': 'ram-only-zero-disk',
        ...extraHeaders
      });
      return res.end(JSON.stringify(payload));
    };

    let cliFailoverFrom = '';
    let effectiveModelRoute = requestedModel;

    try {
      // 1. Multi-machine Swarm Orchestration (`swarm/orchestrate` or Swarm key configured with routingMode === 'orchestrate')
      const wantsOrchestrate =
        !key.enginePreference &&
        (requestedModel === 'swarm/orchestrate' ||
          (key.scopeType === 'swarm' &&
            (requestedModel === 'swarm/auto' || requestedModel === 'auto') &&
            normalizeRoutingMode(key.routingMode) === 'orchestrate' &&
            key.allowSwarmOrchestrate !== false));

      if (wantsOrchestrate) {
        if (requestedModel === 'swarm/orchestrate' && !key.allowSwarmOrchestrate) {
          const err = buildOpenAiError(403, 'API key does not have permission for swarm/orchestrate.', 'permission_error', 'ORCHESTRATE_FORBIDDEN');
          this.recordUsage(key, { model: requestedModel, promptTokens: promptTokensEst, status: 403, ok: false, clientIp, userAgent, error: err.body.error.message });
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }

        let heartbeatTimer = null;
        let streamHeadOpened = false;
        if (isStream && !res.headersSent) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*',
            'X-TunLink-Scope': key.scopeType
          });
          streamHeadOpened = true;
          res.write(': tunlink-swarm-orchestrating\n\n');
          heartbeatTimer = setInterval(() => {
            if (!res.writableEnded) {
              try { res.write(': tunlink-swarm-working\n\n'); } catch {}
            }
          }, 5000);
        }

        try {
          let out;
          if (typeof deps.runSwarmOrchestrate === 'function') {
            const promptText = normalizeMessagesToPrompt(messages);
            out = await deps.runSwarmOrchestrate({ prompt: promptText, key, messages });
            out = {
              reply: out?.reply || '',
              model: 'swarm/orchestrate',
              servedBy: out?.servedBy || 'Swarm',
              nodesUsed: out?.nodesUsed || 1
            };
          } else {
            out = await this.runMultiNodeOrchestration({
              key,
              messages,
              config,
              linkedNodes,
              nodeToSlot,
              modelLab,
              matrix,
              swarm,
              profileSettingsStore
            });
          }
          return sendOpenAiJsonReply(
            out.reply || '',
            out.model || 'swarm/orchestrate',
            out.servedBy || 'Swarm',
            null,
            { 'X-TunLink-Swarm-Nodes': String(out.nodesUsed || 1) },
            streamHeadOpened
          );
        } finally {
          if (heartbeatTimer) clearInterval(heartbeatTimer);
        }
      }

      // 2. CLI Pool route (`cli/...`) with automatic Swarm Local AI / API Pool failover when quota-exhausted
      if (effectiveModelRoute.startsWith('cli/')) {
        if (!key.allowCliPool) {
          const err = buildOpenAiError(403, 'API key does not have permission for cli/* models.', 'permission_error', 'CLI_POOL_FORBIDDEN');
          this.recordUsage(key, { model: requestedModel, promptTokens: promptTokensEst, status: 403, ok: false, clientIp, userAgent, error: err.body.error.message });
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        const reqEng = effectiveModelRoute.slice('cli/'.length).trim() || 'auto-rotate';
        const localProf = linkedNodes.find((n) => n.isSelf);
        const availableClis = Object.values(localProf?.agents || {}).filter((a) => a && a.available).map((a) => a.id);
        const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-extapi-'));
        let cliOut = null;
        try {
          const promptText = normalizeMessagesToPrompt(messages);
          cliOut = await runCliWithRotation({
            requestedEngine: reqEng === 'auto' ? 'auto-rotate' : reqEng,
            instruction: promptText,
            cwd: sandboxDir,
            timeoutMs: 180000,
            aiPool,
            availableClis,
            nodeId: config.nodeId,
            allowCrossCliFailover: true
          });
        } finally {
          try { fs.rmSync(sandboxDir, { recursive: true, force: true }); } catch {}
        }
        const cliFailed =
          !cliOut ||
          cliOut.exitCode !== 0 ||
          !String(cliOut.output || '').trim() ||
          Boolean(cliOut.quotaExhausted) ||
          (String(cliOut.output || '').length < 900 && isCliQuotaError(cliOut.output));
        if (!cliFailed) {
          return sendOpenAiJsonReply(cliOut.output || '', `cli/${cliOut.usedEngine || reqEng}`, config.nodeName);
        }
        if (key.allowLocalAi !== false) {
          cliFailoverFrom = requestedModel;
          effectiveModelRoute = 'swarm/auto';
        } else {
          const hasPool = Number(aiPoolState?.activeApiCount || 0) > 0 || linkedNodes.some((n) => !n.isSelf && n.online && Number(n.aiPoolSummary?.sharedApiCount || 0) > 0);
          const blockCloudForMedia = mediaCheck.hasMedia && config?.mediaStorage?.blockMediaToCloudApi !== false;
          if (key.allowApiPool && hasPool && !blockCloudForMedia) {
            const out = await callMeshExternalApi({ messages, model: '', preferredProvider: '', targetNodeId: key.scopeType === 'machine' ? (key.targetNodeId || config.nodeId) : '' });
            return sendOpenAiJsonReply(out.reply || '', out.model || 'api/auto', out.servedByNodeName || 'API Pool', null, { 'X-TunLink-Failover-From': requestedModel });
          }
          throw Object.assign(new Error(cliOut?.output || 'All CLI engines exhausted or failed.'), { statusCode: 503, code: 'CLI_QUOTA_EXHAUSTED' });
        }
      }

      // 3. External API Pool route (`api/...`) or fallback when local AI unavailable
      const hasMeshApiPool =
        Number(aiPoolState?.activeApiCount || 0) > 0 ||
        linkedNodes.some((n) => !n.isSelf && n.online && Number(n.aiPoolSummary?.sharedApiCount || 0) > 0);

      const callViaApiPool = async (modelSpec) => {
        if (!key.allowApiPool) {
          throw Object.assign(new Error('API key does not have permission for External API Pool.'), { statusCode: 403, code: 'API_POOL_FORBIDDEN' });
        }
        let preferredProvider = '';
        let explicitModel = '';
        if (modelSpec && modelSpec !== 'api/auto' && modelSpec.startsWith('api/')) {
          const rest = modelSpec.slice('api/'.length);
          const slash = rest.indexOf('/');
          if (slash > 0) {
            preferredProvider = rest.slice(0, slash);
            explicitModel = rest.slice(slash + 1);
          } else {
            explicitModel = rest;
          }
        }
        let out;
        try {
          out = await callMeshExternalApi({
            messages,
            model: explicitModel,
            preferredProvider,
            targetNodeId: key.scopeType === 'machine' ? (key.targetNodeId || config.nodeId) : ''
          });
        } catch (poolErr) {
          if (!poolErr.statusCode) {
            poolErr.statusCode = 503;
            poolErr.code = poolErr.code || 'API_POOL_UNAVAILABLE';
          }
          throw poolErr;
        }
        return sendOpenAiJsonReply(out.reply || '', out.model || modelSpec, out.servedByNodeName || 'API Pool', {
          prompt_tokens: promptTokensEst,
          completion_tokens: out.estTokens ? Math.max(1, out.estTokens - promptTokensEst) : estimateTextTokens(out.reply || '')
        });
      };

      if (requestedModel.startsWith('api/')) {
        return await callViaApiPool(requestedModel);
      }

      // 4. Unified Local AI / Swarm Node OpenAI-Compatible Routing (Ollama, Magnitude, Strata, Basalt)
      //    Supports tools, native SSE streaming, Cloudflare keepalive, and multi-node/multi-engine failover!
      if (key.allowLocalAi === false) {
        if (key.allowApiPool && hasMeshApiPool) return await callViaApiPool('api/auto');
        const err = buildOpenAiError(403, 'Local AI access is disabled on this API key.', 'permission_error', 'LOCAL_AI_FORBIDDEN');
        this.recordUsage(key, { model: requestedModel, promptTokens: promptTokensEst, status: 403, ok: false, clientIp, userAgent, error: err.body.error.message });
        res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(err.body));
      }

      const pinnedEngine = normalizeEnginePreference(key.enginePreference);
      const isVirtualRoute = ['auto', 'machine/auto', 'swarm/auto', 'swarm/fast', 'swarm/coding', 'swarm/round-robin'].includes(effectiveModelRoute);
      const pinnedModelPref = String(key.modelPreference || '').trim();
      const effectiveRequestedModel = pinnedModelPref && isVirtualRoute ? pinnedModelPref : effectiveModelRoute;

      let candidates = this.resolveLocalModelCandidates({ key, requestedModel: effectiveRequestedModel, config, linkedNodes, nodeToSlot, modelLab });
      // If a stale pinned modelPreference (e.g. removed model or switched engine) matched nothing on a virtual route like swarm/auto,
      // fall back to resolving the virtual route across all available Swarm nodes and local engines!
      if (candidates.length === 0 && pinnedModelPref && isVirtualRoute) {
        candidates = this.resolveLocalModelCandidates({ key, requestedModel: effectiveModelRoute, config, linkedNodes, nodeToSlot, modelLab });
      }
      if (candidates.length === 0) {
        if (key.allowApiPool && isVirtualRoute && hasMeshApiPool) {
          return await callViaApiPool('api/auto');
        }
        const status = isVirtualRoute ? 503 : 404;
        const msg = isVirtualRoute
          ? 'No local AI engine (Ollama, Magnitude, Strata, Basalt) is currently ready on any online eligible machine.'
          : `Model "${requestedModel}" is not available on any online eligible machine.`;
        const code = isVirtualRoute ? 'LOCAL_AI_UNAVAILABLE' : 'MODEL_NOT_FOUND';
        const err = buildOpenAiError(status, msg, 'invalid_request_error', code);
        this.recordUsage(key, { model: requestedModel, promptTokens: promptTokensEst, status, ok: false, clientIp, userAgent, error: err.body.error.message });
        res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(err.body));
      }

      if (cacheEligible) {
        const hit = this.responseCache.get({
          model: requestedModel,
          messages,
          temperature: body?.temperature,
          noCache: Boolean(body?.noCache)
        });
        if (hit.hit) {
          const totalSaved = (hit.tokensSaved || 0) + (compressed.tokensSaved || 0);
          const cacheHeader = hit.matchType === 'exact' ? 'HIT-EXACT' : 'HIT-SEMANTIC';
          return sendOpenAiJsonReply(
            hit.value.content,
            hit.cachedModel || requestedModel,
            'tunlink-cache',
            { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            {
              'X-TunLink-Cache': cacheHeader,
              'X-TunLink-Tokens-Saved': String(totalSaved),
              'X-TunLink-Tier': tierInfo.tier
            }
          );
        }
      }

      let lastErr = null;
      for (let i = 0; i < candidates.length; i += 1) {
        const targetNode = candidates[i].node;
        const targetModel = candidates[i].model;
        const targetEngine = candidates[i].engine || 'ollama';
        const forwardPayload = {
          ...body,
          model: targetModel,
          messages,
          stream: isStream
        };

        const flowId = matrix?.beginFlow?.({
          fromNodeId: '__external_client__',
          fromNodeName: `API: ${key.name}`,
          toNodeId: targetNode.nodeId,
          toNodeName: targetNode.nodeName || targetNode.nodeId,
          actionType: 'ext-api',
          actionLabel: i > 0 ? `External API failover (${key.scopeType})` : `External API (${key.scopeType})`,
          engine: targetEngine === 'ollama' ? 'local-ai' : targetEngine,
          model: targetModel,
          detail: (() => {
            const p = extractPromptPreview({ messages }, 95);
            const meta = `${messages.length} msgs${isStream ? ' • stream' : ''}`;
            return p ? `${p} (${meta})` : meta;
          })()
        });

        this.trackNodeInFlight(targetNode.nodeId, 1, targetEngine);
        let inFlightReleased = false;
        const releaseInFlight = () => {
          if (!inFlightReleased) {
            inFlightReleased = true;
            this.trackNodeInFlight(targetNode.nodeId, -1, targetEngine);
          }
        };

        // Keep Cloudflare / HTTP proxies alive when slow 20-35B models take >25s before first token
        let streamKeepaliveArmTimer = null;
        let streamKeepaliveTickTimer = null;
        const clearStreamKeepalive = () => {
          if (streamKeepaliveArmTimer) { clearTimeout(streamKeepaliveArmTimer); streamKeepaliveArmTimer = null; }
          if (streamKeepaliveTickTimer) { clearInterval(streamKeepaliveTickTimer); streamKeepaliveTickTimer = null; }
        };
        if (isStream && !res.headersSent) {
          streamKeepaliveArmTimer = setTimeout(() => {
            if (!res.headersSent && !res.writableEnded) {
              try {
                res.writeHead(200, {
                  'Content-Type': 'text/event-stream; charset=utf-8',
                  'Cache-Control': 'no-cache, no-transform',
                  'Connection': 'keep-alive',
                  'Access-Control-Allow-Origin': '*',
                  'X-TunLink-Served-By': targetNode.nodeName || targetNode.nodeId,
                  'X-TunLink-Model': targetModel,
                  'X-TunLink-Engine': targetEngine,
                  'X-TunLink-Scope': key.scopeType
                });
                res.write(': tunlink-keepalive\n\n');
                streamKeepaliveTickTimer = setInterval(() => {
                  if (!res.writableEnded) {
                    try { res.write(': tunlink-keepalive\n\n'); } catch {}
                  }
                }, 15000);
              } catch {}
            }
          }, 25000);
        }

        const handleUpstreamResponse = async (upstream) => {
          clearStreamKeepalive();
          if (!upstream.ok) {
            const errTxt = await upstream.text().catch(() => '');
            let parsedErr = errTxt;
            try { parsedErr = JSON.parse(errTxt)?.error?.message || errTxt; } catch {}
            throw Object.assign(new Error(parsedErr || `Upstream ${targetEngine} HTTP ${upstream.status}`), { statusCode: upstream.status >= 400 ? upstream.status : 502 });
          }

          if (isStream) {
            const ct = String(upstream.headers?.get?.('content-type') || '');
            if (ct.includes('text/event-stream') && upstream.body) {
              if (!res.headersSent) {
                res.writeHead(200, {
                  'Content-Type': 'text/event-stream; charset=utf-8',
                  'Cache-Control': 'no-cache, no-transform',
                  'Connection': 'keep-alive',
                  'Access-Control-Allow-Origin': '*',
                  'X-TunLink-Served-By': targetNode.nodeName || targetNode.nodeId,
                  'X-TunLink-Model': targetModel,
                  'X-TunLink-Engine': targetEngine,
                  'X-TunLink-Scope': key.scopeType
                });
              }

              let streamedChars = 0;
              const nodeStream = Readable.fromWeb(upstream.body);
              nodeStream.on('data', (chunk) => {
                streamedChars += chunk.length;
                if (!res.writableEnded) res.write(chunk);
              });
              nodeStream.on('end', () => {
                releaseInFlight();
                if (!res.writableEnded) res.end();
                const compTok = Math.max(1, Math.ceil(streamedChars / 14));
                this.recordUsage(key, {
                  model: targetModel,
                  promptTokens: promptTokensEst,
                  completionTokens: compTok,
                  status: 200,
                  ok: true,
                  clientIp,
                  userAgent,
                  servedBy: targetNode.nodeName || targetNode.nodeId,
                  latencyMs: Date.now() - startedAt
                });
                if (flowId) matrix.endFlow(flowId, { status: 'done', model: targetModel, detail: `SSE ~${compTok} tok` });
              });
              nodeStream.on('error', (streamErr) => {
                releaseInFlight();
                if (!res.writableEnded) res.end();
                if (flowId) matrix.endFlow(flowId, { status: 'error', detail: streamErr.message });
              });
              req?.on?.('close', () => {
                clearStreamKeepalive();
                releaseInFlight();
                try { nodeStream.destroy(); } catch {}
              });
              return 'streamed';
            }

            // Buffered fallback (e.g. over WebSocket tunnel) -> convert to SSE chunks
            const jsonText = await upstream.text();
            let data = {};
            try { data = JSON.parse(jsonText); } catch {}
            const msg = data?.choices?.[0]?.message?.content || '';
            if (flowId) matrix.endFlow(flowId, { status: 'done', model: targetModel, detail: 'SSE via WS tunnel' });
            releaseInFlight();
            return sendOpenAiJsonReply(msg, data?.model || targetModel, targetNode.nodeName || targetNode.nodeId, data?.usage || null, { 'X-TunLink-Engine': targetEngine }, res.headersSent);
          }

          // Non-streaming JSON pass-through (preserves tool_calls, usage, finish_reason)
          const rawText = await upstream.text();
          let data = {};
          try { data = JSON.parse(rawText); } catch {
            throw new Error(`Invalid JSON from upstream ${targetEngine}: ${rawText.slice(0, 120)}`);
          }
          const compTok = Number(data?.usage?.completion_tokens || estimateTextTokens(data?.choices?.[0]?.message?.content || ''));
          const promptTok = Number(data?.usage?.prompt_tokens || promptTokensEst);
          const replyContent = String(data?.choices?.[0]?.message?.content || '');
          const hasToolCalls = Array.isArray(data?.choices?.[0]?.message?.tool_calls) && data.choices[0].message.tool_calls.length > 0;
          if (cacheEligible && replyContent.trim() && !hasToolCalls) {
            this.responseCache.set({
              model: requestedModel,
              messages,
              value: { content: replyContent, cachedModel: data?.model || targetModel },
              tokensUsed: promptTok + compTok
            });
          }
          this.recordUsage(key, {
            model: data?.model || targetModel,
            promptTokens: promptTok,
            completionTokens: compTok,
            status: 200,
            ok: true,
            clientIp,
            userAgent,
            servedBy: targetNode.nodeName || targetNode.nodeId,
            latencyMs: Date.now() - startedAt
          });
          if (flowId) matrix.endFlow(flowId, { status: 'done', model: targetModel, detail: `${promptTok + compTok} tok` });
          releaseInFlight();

          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'X-TunLink-Served-By': targetNode.nodeName || targetNode.nodeId,
            'X-TunLink-Model': data?.model || targetModel,
            'X-TunLink-Engine': targetEngine,
            'X-TunLink-Scope': key.scopeType,
            'X-TunLink-Media-Privacy': 'ram-only-zero-disk',
            'X-TunLink-Cache': 'MISS',
            'X-TunLink-Tier': tierInfo.tier,
            'X-TunLink-Tokens-Saved': String(compressed.tokensSaved || 0),
            ...(cliFailoverFrom ? { 'X-TunLink-Failover-From': cliFailoverFrom } : {})
          });
          return res.end(JSON.stringify(data));
        };

        try {
          if (targetNode.isSelf) {
            let endpoint = `${String(config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '')}/v1/chat/completions`;
            const headers = { 'Content-Type': 'application/json' };
            if (targetEngine === 'magnitude') {
              endpoint = `${String(config.magnitudeUrl || 'http://127.0.0.1:10100').replace(/\/+$/, '')}/inference/v1/chat/completions`;
            } else if (targetEngine === 'strata') {
              endpoint = `${String(config.strataUrl || 'http://127.0.0.1:11435').replace(/\/+$/, '')}/v1/chat/completions`;
              if (typeof getStrataLocalApiKey === 'function') {
                const strataKey = await getStrataLocalApiKey().catch(() => '');
                if (strataKey) headers.Authorization = `Bearer ${strataKey}`;
              }
            } else if (targetEngine === 'basalt') {
              endpoint = `${String(config.basaltUrl || 'http://127.0.0.1:11436').replace(/\/+$/, '')}/v1/chat/completions`;
            }
            const upstream = await fetch(endpoint, {
              method: 'POST',
              headers,
              body: JSON.stringify(forwardPayload),
              signal: aiUpstreamSignal()
            });
            return await handleUpstreamResponse(upstream);
          }

          const resolved = findLinkedTarget(targetNode.nodeId, null);
          if (!resolved || resolved.isSelf) {
            throw new Error(`Máy ${targetNode.nodeName || targetNode.nodeId} không khả dụng.`);
          }

          // Prefer direct HTTP fetch for streaming SSE; fall back to peerFetch (agent-ws) when needed
          if (resolved.baseUrl && !resolved.baseUrl.startsWith('agent-ws://') && targetNode.routeType !== 'agent-ws') {
            try {
              const upstream = await fetch(`${resolved.baseUrl}/api/ai/v1/chat/completions`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-TunLink-Engine': targetEngine,
                  ...peerAuthHeaders(resolved.peer)
                },
                body: JSON.stringify(forwardPayload),
                signal: aiUpstreamSignal()
              });
              return await handleUpstreamResponse(upstream);
            } catch (httpErr) {
              if (!peerFetch || res.headersSent) throw httpErr;
            }
          }

          // Buffered WS tunnel fallback (disable stream on upstream so WS JSON transport succeeds cleanly)
          const wsUpstream = await peerFetch(resolved, '/api/ai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-TunLink-Engine': targetEngine
            },
            body: JSON.stringify({ ...forwardPayload, stream: false }),
            signal: aiUpstreamSignal()
          });
          return await handleUpstreamResponse(wsUpstream);
        } catch (innerErr) {
          clearStreamKeepalive();
          releaseInFlight();
          lastErr = innerErr;
          if (flowId) matrix?.endFlow?.(flowId, { status: 'error', detail: innerErr.message });
          if (!res.headersSent && i + 1 < candidates.length) {
            continue;
          }
          throw innerErr;
        }
      }

      if (key.allowApiPool && isVirtualRoute && hasMeshApiPool) {
        return await callViaApiPool('api/auto');
      }
      if (lastErr && Number(lastErr.statusCode) === 409 && /gpu memory|vram|memory_shortage/i.test(String(lastErr.message || ''))) {
        const eligibleAll = this.getEligibleNodesForKey(key, { config, linkedNodes });
        const pooledVram = Math.round(eligibleAll.reduce((acc, n) => acc + Number(n.gpu?.vramGb || 0), 0) * 10) / 10;
        lastErr.message = `${lastErr.message} (TunLink Swarm pooled VRAM: ${pooledVram} GB across ${eligibleAll.length} node(s). Gợi ý: hạ context model Magnitude từ 1M xuống 64K-128K hoặc bật Ollama để tự chia 2 GPU + RAM.)`;
      }
      throw lastErr || new Error('Không có máy Swarm nào khả dụng.');
    } catch (err) {
      const code = err.statusCode || 502;
      this.recordUsage(key, {
        model: requestedModel,
        promptTokens: promptTokensEst,
        status: code,
        ok: false,
        clientIp,
        userAgent,
        error: err.message
      });
      const apiErr = buildOpenAiError(code, err.message || 'External API execution failed.', code === 403 ? 'permission_error' : 'api_error', err.code || 'UPSTREAM_ERROR');
      if (!res.headersSent) {
        res.writeHead(apiErr.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(apiErr.body));
      }
      if (!res.writableEnded) {
        try {
          res.write(`data: ${JSON.stringify({ error: apiErr.body.error })}\n\ndata: [DONE]\n\n`);
        } catch {}
        res.end();
      }
    }
  }
}
