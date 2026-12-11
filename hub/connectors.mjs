/**
 * TunLink Connect & Integration Hub — Universal Webhook & Connector Engine.
 *
 * Inbound:
 *   POST /hub/webhook/:connectorId
 *   → verify connector secret
 *   → turn the external event into a prompt
 *   → run it through the swarm (injected `generate`)
 *   → dispatch the AI answer to one or more outbound tools
 *
 * Outbound tool registry:
 *   REST, Telegram, Discord, n8n, Home Assistant, custom tool.
 *   Config lives in data/hub-tools.json (0600) with ENV fallbacks.
 */
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ensurePrivateDir,
  readJsonFile,
  writeJsonAtomic,
  randomId,
  safeEqual,
  renderTemplate,
  truncate,
  clampInt
} from './store.mjs';

export const HUB_CONNECTORS_FILE = 'hub-connectors.json';
export const HUB_TOOLS_FILE = 'hub-tools.json';

const MAX_RESPONSE_SNIPPET = 2000;

function cleanString(value, max = 300) {
  return String(value ?? '').trim().slice(0, max);
}

function parseMaybeJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (!raw.startsWith('{') && !raw.startsWith('[')) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function ensureHttpUrl(raw, field = 'url') {
  const text = String(raw || '').trim();
  if (!text) throw new Error(`Thiếu ${field}.`);
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`${field} không phải URL hợp lệ.`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`${field} chỉ hỗ trợ http/https.`);
  }
  return parsed.toString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* --------------------------------------------------------------------------
 * Outbound tool registry
 * ------------------------------------------------------------------------ */

export const TOOL_SAMPLES = [
  {
    sampleId: 'generic-rest',
    type: 'rest',
    name: 'Generic REST endpoint',
    description: 'POST JSON tới bất kỳ REST API nào (website đặt phòng, CRM, thanh toán…).',
    config: {
      url: 'https://example.com/api/tunlink-events',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      bodyTemplate: '{"text":{{text}},"event":"{{event}}","data":{{payload}}}'
    }
  },
  {
    sampleId: 'telegram',
    type: 'telegram',
    name: 'Telegram Bot',
    description: 'Gửi tin nhắn kết quả về chat/group Telegram.',
    config: { botToken: '', chatId: '', parseMode: 'HTML', silent: false }
  },
  {
    sampleId: 'discord',
    type: 'discord',
    name: 'Discord Webhook',
    description: 'Đẩy kết quả vào channel Discord qua webhook URL.',
    config: { webhookUrl: '', username: 'TunLink Hub' }
  },
  {
    sampleId: 'n8n',
    type: 'n8n',
    name: 'n8n Workflow',
    description: 'Kích hoạt workflow n8n (Webhook node) với nội dung AI trả về.',
    config: { url: 'https://n8n.example.com/webhook/tunlink', method: 'POST', headers: {} }
  },
  {
    sampleId: 'home-assistant',
    type: 'homeassistant',
    name: 'Home Assistant',
    description: 'Gọi service Home Assistant (notify, light, script…) để điều khiển IoT.',
    config: { baseUrl: 'https://homeassistant.local:8123', token: '', domain: 'notify', service: 'notify', entityId: '' }
  },
  {
    sampleId: 'custom-tool',
    type: 'rest',
    name: 'Custom Tool Action',
    description: 'Tool tùy chỉnh: URL, method, header và body template của riêng bạn.',
    config: { url: 'https://example.com/hook', method: 'POST', headers: {}, bodyTemplate: '{"message":"{{text}}"}' }
  }
];

export function buildToolFromSample(sampleId, overrides = {}) {
  const sample = TOOL_SAMPLES.find((s) => s.sampleId === sampleId);
  if (!sample) return null;
  return {
    type: sample.type,
    name: cleanString(overrides.name || sample.name, 80),
    sampleId: sample.sampleId,
    config: { ...(sample.config || {}), ...(overrides.config || {}) },
    description: sample.description
  };
}

export class ToolRegistry {
  constructor({ dataDir = '', fetchImpl = null, logger = null, onSync = null, timeoutMs = 15000 } = {}) {
    if (!dataDir) throw new Error('ToolRegistry requires dataDir');
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, HUB_TOOLS_FILE);
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args);
    this.logger = logger;
    this.onSync = typeof onSync === 'function' ? onSync : null;
    this.timeoutMs = timeoutMs;
    this.state = this.load();
  }

  defaultState() {
    return { version: 1, tools: [] };
  }

  load() {
    ensurePrivateDir(this.dataDir);
    const parsed = readJsonFile(this.filePath, null);
    if (!parsed || typeof parsed !== 'object') {
      const init = this.defaultState();
      writeJsonAtomic(this.filePath, init);
      return init;
    }
    return { version: 1, tools: Array.isArray(parsed.tools) ? parsed.tools : [] };
  }

  saveNow() {
    writeJsonAtomic(this.filePath, this.state);
    if (this.onSync) {
      Promise.resolve()
        .then(() => this.onSync(HUB_TOOLS_FILE, this.state))
        .catch((err) => this.logger?.warn?.(`[hub] NAS sync tools lỗi: ${err.message}`));
    }
  }

  list() {
    return this.state.tools.map((t) => this.sanitize(t));
  }

  find(id) {
    return this.state.tools.find((t) => t.id === id) || null;
  }

  sanitize(tool) {
    if (!tool) return null;
    const config = { ...(tool.config || {}) };
    // Never expose secrets to the browser; the UI only needs to know they exist.
    for (const secretField of ['botToken', 'token', 'apiKey', 'authorization']) {
      if (config[secretField]) config[secretField] = '***';
    }
    return {
      id: tool.id,
      name: tool.name,
      type: tool.type,
      description: tool.description || '',
      sampleId: tool.sampleId || '',
      enabled: tool.enabled !== false,
      config,
      createdAt: tool.createdAt,
      updatedAt: tool.updatedAt,
      lastResult: tool.lastResult || null,
      secretFields: ['botToken', 'token', 'apiKey', 'authorization'].filter((f) => Boolean(tool.config?.[f]))
    };
  }

  upsert(input = {}) {
    const sample = input.sampleId ? TOOL_SAMPLES.find((s) => s.sampleId === input.sampleId) : null;
    const base = sample ? buildToolFromSample(sample.sampleId, input) : null;
    const incoming = {
      type: input.type || base?.type || 'rest',
      name: cleanString(input.name || base?.name || 'Custom tool', 80),
      description: cleanString(input.description || base?.description || '', 300),
      sampleId: input.sampleId || base?.sampleId || '',
      enabled: input.enabled !== false,
      config: { ...(base?.config || {}), ...(input.config || {}) }
    };
    if (!['rest', 'telegram', 'discord', 'n8n', 'homeassistant'].includes(incoming.type)) {
      return { ok: false, error: `Loại tool "${incoming.type}" không hỗ trợ.` };
    }
    if (incoming.type === 'rest' || incoming.type === 'n8n') {
      try {
        incoming.config.url = ensureHttpUrl(incoming.config.url, 'URL');
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    if (incoming.type === 'discord') {
      try {
        incoming.config.webhookUrl = ensureHttpUrl(incoming.config.webhookUrl, 'Webhook URL');
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    if (incoming.type === 'homeassistant') {
      try {
        incoming.config.baseUrl = ensureHttpUrl(incoming.config.baseUrl, 'Home Assistant URL');
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    incoming.config.method = String(incoming.config.method || 'POST').toUpperCase();

    const existing = input.id ? this.find(input.id) : null;
    if (existing) {
      // The UI receives masked secrets ("***"). Keep the stored token when the
      // form is saved without re-typing it.
      for (const secretField of ['botToken', 'token', 'apiKey', 'authorization']) {
        if (incoming.config[secretField] === '***' && existing.config?.[secretField]) {
          incoming.config[secretField] = existing.config[secretField];
        }
      }
      Object.assign(existing, incoming, { updatedAt: new Date().toISOString() });
      this.saveNow();
      return { ok: true, tool: this.sanitize(existing) };
    }
    const rec = {
      id: randomId('tool'),
      ...incoming,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastResult: null
    };
    this.state.tools.unshift(rec);
    this.saveNow();
    return { ok: true, tool: this.sanitize(rec) };
  }

  delete(id) {
    const before = this.state.tools.length;
    this.state.tools = this.state.tools.filter((t) => t.id !== id);
    if (this.state.tools.length === before) return { ok: false, error: 'Không tìm thấy tool.' };
    this.saveNow();
    return { ok: true };
  }

  buildRequest(tool, vars = {}, { test = false } = {}) {
    const cfg = tool.config || {};
    const type = tool.type;
    const text = String(vars.text || '');
    const prefix = test ? '[TunLink Test] ' : '';
    const headers = { 'Content-Type': 'application/json', ...(cfg.headers || {}) };
    const payloadVars = { ...vars, text: `${prefix}${text}` };

    if (type === 'telegram') {
      const token = cfg.botToken || process.env.TUNLINK_TG_BOT_TOKEN || '';
      const chatId = cfg.chatId || process.env.TUNLINK_TG_CHAT_ID || '';
      if (!token || !chatId) throw new Error('Telegram tool thiếu botToken hoặc chatId (JSON hoặc ENV TUNLINK_TG_BOT_TOKEN / TUNLINK_TG_CHAT_ID).');
      const body = {
        chat_id: chatId,
        text: truncate(`${prefix}${text}`, 3800),
        disable_notification: Boolean(cfg.silent)
      };
      if (cfg.parseMode && cfg.parseMode !== 'none') body.parse_mode = cfg.parseMode;
      return {
        url: `https://api.telegram.org/bot${token}/sendMessage`,
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      };
    }

    if (type === 'discord') {
      const url = cfg.webhookUrl || process.env.TUNLINK_DISCORD_WEBHOOK || '';
      if (!url) throw new Error('Discord tool thiếu webhookUrl (JSON hoặc ENV TUNLINK_DISCORD_WEBHOOK).');
      return {
        url,
        method: 'POST',
        headers,
        body: JSON.stringify({
          content: truncate(`${prefix}${text}`, 1900),
          username: cfg.username || 'TunLink Hub'
        })
      };
    }

    if (type === 'n8n') {
      const url = cfg.url || process.env.TUNLINK_N8N_WEBHOOK || '';
      if (!url) throw new Error('n8n tool thiếu URL webhook (JSON hoặc ENV TUNLINK_N8N_WEBHOOK).');
      return {
        url,
        method: cfg.method || 'POST',
        headers,
        body: JSON.stringify({
          event: vars.event || 'tunlink.hub',
          text: `${prefix}${text}`,
          payload: vars.payload ?? null,
          connector: vars.connector || null,
          sentAt: new Date().toISOString()
        })
      };
    }

    if (type === 'homeassistant') {
      const baseUrl = String(cfg.baseUrl || process.env.TUNLINK_HA_URL || '').replace(/\/+$/, '');
      const token = cfg.token || process.env.TUNLINK_HA_TOKEN || '';
      if (!baseUrl || !token) throw new Error('Home Assistant tool thiếu baseUrl hoặc token (JSON hoặc ENV TUNLINK_HA_URL / TUNLINK_HA_TOKEN).');
      const domain = cleanString(cfg.domain || 'notify', 40);
      const service = cleanString(cfg.service || 'notify', 40);
      const body = {
        message: truncate(`${prefix}${text}`, 2000),
        ...(cfg.entityId ? { entity_id: cfg.entityId } : {}),
        data: { event: vars.event || '', payload: vars.payload ?? null }
      };
      return {
        url: `${baseUrl}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body: JSON.stringify(body)
      };
    }

    // Generic REST
    const url = cfg.url;
    if (!url) throw new Error('REST tool thiếu URL.');
    let body;
    if (cfg.bodyTemplate) {
      // JSON-safe substitution: {{text}} becomes a quoted, escaped JSON string
      // so a booking note with quotes cannot break the outbound request.
      const jsonSafeVars = {};
      for (const [k, v] of Object.entries(payloadVars)) jsonSafeVars[k] = v;
      const lookup = (expr) => {
        let cur = jsonSafeVars;
        for (const part of String(expr).split('.')) {
          if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
          else return null;
        }
        return cur === undefined ? null : cur;
      };
      // Handle placeholders already wrapped in quotes ("{{event}}") first, then
      // bare placeholders ({{payload}}) which get a JSON value inserted.
      const rendered = String(cfg.bodyTemplate)
        .replace(/"\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}"/g, (_, expr) => JSON.stringify(String(lookup(expr) ?? '')))
        .replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, expr) => JSON.stringify(lookup(expr)));
      const parsed = parseMaybeJson(rendered);
      body = parsed ? JSON.stringify(parsed) : rendered;
    } else {
      body = JSON.stringify({
        event: vars.event || 'tunlink.hub',
        text: `${prefix}${text}`,
        payload: vars.payload ?? null,
        connector: vars.connector || null,
        sentAt: new Date().toISOString()
      });
    }
    return {
      url,
      method: cfg.method || 'POST',
      headers,
      body: ['GET', 'HEAD'].includes(cfg.method || 'POST') ? undefined : body
    };
  }

  async invoke(toolInput, vars = {}, { test = false } = {}) {
    const tool = typeof toolInput === 'string' ? this.find(toolInput) : toolInput;
    if (!tool) return { ok: false, toolId: '', error: 'Không tìm thấy tool.' };
    if (tool.enabled === false) return { ok: false, toolId: tool.id, error: 'Tool đang tắt.' };
    const startedAt = Date.now();
    let request;
    try {
      request = this.buildRequest(tool, vars, { test });
    } catch (err) {
      tool.lastResult = { at: new Date().toISOString(), ok: false, error: err.message };
      this.saveNow();
      return { ok: false, toolId: tool.id, toolName: tool.name, type: tool.type, error: err.message, ms: Date.now() - startedAt };
    }

    try {
      const resp = await this.fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'follow',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      const rawText = await resp.text().catch(() => '');
      const ok = resp.ok;
      tool.lastResult = {
        at: new Date().toISOString(),
        ok,
        status: resp.status,
        ms: Date.now() - startedAt,
        snippet: truncate(rawText, 300)
      };
      this.saveNow();
      return {
        ok,
        toolId: tool.id,
        toolName: tool.name,
        type: tool.type,
        status: resp.status,
        ms: Date.now() - startedAt,
        snippet: truncate(rawText, MAX_RESPONSE_SNIPPET),
        error: ok ? '' : `HTTP ${resp.status}: ${truncate(rawText, 300)}`
      };
    } catch (err) {
      const message = String(err?.message || err || 'Outbound request failed');
      tool.lastResult = { at: new Date().toISOString(), ok: false, error: message, ms: Date.now() - startedAt };
      this.saveNow();
      return {
        ok: false,
        toolId: tool.id,
        toolName: tool.name,
        type: tool.type,
        status: 0,
        ms: Date.now() - startedAt,
        error: message
      };
    }
  }
}

/* --------------------------------------------------------------------------
 * Inbound connector engine
 * ------------------------------------------------------------------------ */

export const CONNECTOR_SAMPLES = [
  {
    sampleId: 'generic-rest',
    name: 'Generic REST / Booking webhook',
    type: 'generic',
    description: 'Nhận webhook từ website đặt phòng, form liên hệ hoặc thanh toán, AI tóm tắt rồi đẩy về REST/Telegram.',
    promptTemplate:
      'Bạn là trợ lý vận hành. Một sự kiện mới vừa đến từ {{connector.name}}.\nSự kiện: {{event}}\nNội dung: {{text}}\nDữ liệu: {{payload}}\nHãy tóm tắt ngắn gọn, nêu việc cần làm và mức ưu tiên.',
    targetSampleIds: ['generic-rest']
  },
  {
    sampleId: 'telegram',
    name: 'Telegram Bot Bridge',
    type: 'telegram',
    description: 'Nhận tin nhắn/sự kiện và trả kết quả AI về Telegram.',
    promptTemplate:
      'Tin nhắn từ {{connector.name}} (Telegram):\n{{text}}\nDữ liệu: {{payload}}\nTrả lời ngắn gọn, đúng trọng tâm.',
    targetSampleIds: ['telegram']
  },
  {
    sampleId: 'discord',
    name: 'Discord Bridge',
    type: 'discord',
    description: 'Nhận sự kiện và gửi câu trả lời vào channel Discord.',
    promptTemplate:
      'Sự kiện Discord từ {{connector.name}}:\n{{text}}\nDữ liệu: {{payload}}\nTrả lời ngắn gọn để gửi vào channel.',
    targetSampleIds: ['discord']
  },
  {
    sampleId: 'n8n',
    name: 'n8n Automation Bridge',
    type: 'n8n',
    description: 'Webhook kích hoạt workflow n8n, AI xử lý và trả kết quả về n8n.',
    promptTemplate:
      'Workflow n8n "{{connector.name}}" gửi sự kiện:\n{{text}}\nDữ liệu: {{payload}}\nHãy trả về nội dung để workflow tiếp tục xử lý.',
    targetSampleIds: ['n8n']
  },
  {
    sampleId: 'custom-tool',
    name: 'Custom Tool Action',
    type: 'custom',
    description: 'Nhận sự kiện, AI quyết định nội dung rồi gọi một API tùy chỉnh.',
    promptTemplate:
      'Sự kiện từ {{connector.name}}:\n{{text}}\nDữ liệu: {{payload}}\nSoạn nội dung hành động ngắn gọn để gửi tới hệ thống đích.',
    targetSampleIds: ['custom-tool']
  }
];

export function buildConnectorFromSample(sampleId, overrides = {}) {
  const sample = CONNECTOR_SAMPLES.find((s) => s.sampleId === sampleId);
  if (!sample) return null;
  return {
    ...sample,
    name: cleanString(overrides.name || sample.name, 80),
    type: overrides.type || sample.type,
    promptTemplate: overrides.promptTemplate || sample.promptTemplate
  };
}

export class ConnectorEngine {
  constructor({
    dataDir = '',
    generate = null,
    tools = null,
    logger = null,
    onSync = null,
    fetchImpl = null
  } = {}) {
    if (!dataDir) throw new Error('ConnectorEngine requires dataDir');
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, HUB_CONNECTORS_FILE);
    this.generate = generate;
    this.tools = tools || new ToolRegistry({ dataDir, logger, fetchImpl, onSync });
    this.logger = logger;
    this.onSync = typeof onSync === 'function' ? onSync : null;
    this.state = this.load();
  }

  defaultState() {
    return { version: 1, connectors: [], events: [] };
  }

  load() {
    ensurePrivateDir(this.dataDir);
    const parsed = readJsonFile(this.filePath, null);
    if (!parsed || typeof parsed !== 'object') {
      const init = this.defaultState();
      writeJsonAtomic(this.filePath, init);
      return init;
    }
    return {
      version: 1,
      connectors: Array.isArray(parsed.connectors) ? parsed.connectors : [],
      events: Array.isArray(parsed.events) ? parsed.events.slice(0, 100) : []
    };
  }

  saveNow() {
    this.state.events = (this.state.events || []).slice(0, 100);
    writeJsonAtomic(this.filePath, this.state);
    if (this.onSync) {
      Promise.resolve()
        .then(() => this.onSync(HUB_CONNECTORS_FILE, this.state))
        .catch((err) => this.logger?.warn?.(`[hub] NAS sync connectors lỗi: ${err.message}`));
    }
  }

  sanitize(conn) {
    if (!conn) return null;
    const stats = conn.stats || {};
    return {
      id: conn.id,
      name: conn.name,
      type: conn.type,
      enabled: conn.enabled !== false,
      promptTemplate: conn.promptTemplate,
      systemPrompt: conn.systemPrompt || '',
      model: conn.model || 'swarm/auto',
      targetToolIds: Array.isArray(conn.targetToolIds) ? conn.targetToolIds : [],
      secretPreview: conn.secret ? `${conn.secret.slice(0, 12)}…` : '',
      hasSecret: Boolean(conn.secret),
      requireSecret: conn.requireSecret !== false,
      createdAt: conn.createdAt,
      updatedAt: conn.updatedAt,
      received: Number(stats.received) || 0,
      processed: Number(stats.processed) || 0,
      errors: Number(stats.errors) || 0,
      lastAt: stats.lastAt || '',
      lastError: stats.lastError || ''
    };
  }

  list() {
    return this.state.connectors.map((c) => this.sanitize(c));
  }

  find(id) {
    return this.state.connectors.find((c) => c.id === id) || null;
  }

  create(input = {}) {
    const sample = input.sampleId ? CONNECTOR_SAMPLES.find((s) => s.sampleId === input.sampleId) : null;
    const name = cleanString(input.name || sample?.name || 'New connector', 80);
    const type = cleanString(input.type || sample?.type || 'generic', 30);
    const conn = {
      id: randomId('conn'),
      name,
      type,
      description: cleanString(input.description || sample?.description || '', 300),
      enabled: input.enabled !== false,
      secret: input.secret ? String(input.secret).slice(0, 120) : `whsec_${crypto.randomBytes(18).toString('base64url')}`,
      requireSecret: input.requireSecret !== false,
      promptTemplate:
        cleanString(input.promptTemplate || sample?.promptTemplate || '', 4000) ||
        'Sự kiện mới từ {{connector.name}}:\nSự kiện: {{event}}\nNội dung: {{text}}\nDữ liệu: {{payload}}\nHãy xử lý và trả lời ngắn gọn.',
      systemPrompt: cleanString(input.systemPrompt || '', 2000),
      model: cleanString(input.model || 'swarm/auto', 120),
      targetToolIds: Array.isArray(input.targetToolIds) ? input.targetToolIds.slice(0, 10) : [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stats: { received: 0, processed: 0, errors: 0, lastAt: '', lastError: '' }
    };
    this.state.connectors.unshift(conn);
    this.saveNow();
    return { ok: true, connector: this.sanitize(conn), secret: conn.secret };
  }

  update(id, patch = {}) {
    const conn = this.find(id);
    if (!conn) return { ok: false, error: 'Không tìm thấy connector.' };
    for (const field of ['name', 'type', 'description', 'promptTemplate', 'systemPrompt', 'model']) {
      if (patch[field] !== undefined) {
        const max = field === 'promptTemplate' ? 8000 : field === 'systemPrompt' ? 4000 : 300;
        conn[field] = cleanString(patch[field], max);
      }
    }
    if (patch.enabled !== undefined) conn.enabled = patch.enabled !== false;
    if (patch.requireSecret !== undefined) conn.requireSecret = patch.requireSecret !== false;
    if (patch.targetToolIds !== undefined) {
      conn.targetToolIds = Array.isArray(patch.targetToolIds) ? patch.targetToolIds.slice(0, 10).map(String) : [];
    }
    if (patch.secret) conn.secret = String(patch.secret).slice(0, 120);
    if (patch.rotateSecret) conn.secret = `whsec_${crypto.randomBytes(18).toString('base64url')}`;
    conn.updatedAt = new Date().toISOString();
    this.saveNow();
    return { ok: true, connector: this.sanitize(conn), secret: patch.rotateSecret ? conn.secret : undefined };
  }

  delete(id) {
    const before = this.state.connectors.length;
    this.state.connectors = this.state.connectors.filter((c) => c.id !== id);
    if (this.state.connectors.length === before) return { ok: false, error: 'Không tìm thấy connector.' };
    this.saveNow();
    return { ok: true };
  }

  extractSecret(req, query) {
    const headers = req?.headers || {};
    const candidates = [
      headers['x-hub-secret'],
      headers['x-webhook-secret'],
      headers['x-tunlink-secret'],
      query?.get?.('secret'),
      query?.get?.('token')
    ];
    const auth = String(headers.authorization || '');
    if (/^Bearer\s+/i.test(auth)) candidates.push(auth.replace(/^Bearer\s+/i, '').trim());
    return String(candidates.find((v) => v) || '').trim();
  }

  normalizeEvent({ body, headers = {}, query = null, connector }) {
    let payload = body;
    if (typeof body === 'string') {
      payload = parseMaybeJson(body) ?? { raw: body };
    }
    if (!payload || typeof payload !== 'object') payload = {};
    const event = cleanString(
      payload.event || payload.type || payload.action || headers['x-github-event'] || headers['x-event-type'] || 'inbound',
      120
    );
    let text = '';
    for (const field of ['text', 'message', 'content', 'prompt', 'question', 'body']) {
      const value = payload[field];
      if (typeof value === 'string' && value.trim()) {
        text = value.trim();
        break;
      }
      if (value && typeof value === 'object' && typeof value.text === 'string') {
        text = value.text.trim();
        break;
      }
    }
    if (!text) {
      const qText = query?.get?.('text') || query?.get?.('message');
      if (qText) text = String(qText).trim();
    }
    if (!text) text = JSON.stringify(payload).slice(0, 4000);
    return {
      event,
      text: truncate(text, 8000),
      payload,
      connector: { id: connector.id, name: connector.name, type: connector.type }
    };
  }

  async handleInbound({ connectorId, req, res, body = null, query = null, sendJson = null } = {}) {
    const startedAt = Date.now();
    const reply = sendJson || ((status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    });
    const conn = this.find(connectorId);
    if (!conn) {
      return reply(404, { ok: false, error: 'Connector không tồn tại.', connectorId });
    }
    if (conn.enabled === false) {
      return reply(403, { ok: false, error: 'Connector đang tắt.', connectorId });
    }
    if (conn.requireSecret !== false) {
      const provided = this.extractSecret(req, query);
      if (!safeEqual(provided, conn.secret)) {
        conn.stats.errors = (Number(conn.stats.errors) || 0) + 1;
        conn.stats.lastError = 'Sai hoặc thiếu connector secret';
        this.saveNow();
        return reply(401, { ok: false, error: 'Sai hoặc thiếu connector secret (header x-hub-secret).', connectorId });
      }
    }

    const vars = this.normalizeEvent({ body, headers: req?.headers || {}, query, connector: conn });
    conn.stats.received = (Number(conn.stats.received) || 0) + 1;
    conn.stats.lastAt = new Date().toISOString();

    const prompt = renderTemplate(conn.promptTemplate, vars);
    let aiResult = null;
    let aiError = '';
    try {
      if (typeof this.generate !== 'function') throw new Error('Hub chưa cấu hình bộ sinh AI.');
      aiResult = await this.generate({
        messages: [
          ...(conn.systemPrompt ? [{ role: 'system', content: conn.systemPrompt }] : []),
          { role: 'user', content: prompt }
        ],
        route: { requestedModel: conn.model || 'swarm/auto', model: conn.model && conn.model !== 'swarm/auto' ? conn.model : '' },
        source: `connector:${conn.id}`,
        signal: AbortSignal.timeout(180000)
      });
    } catch (err) {
      aiError = String(err?.message || err || 'AI processing failed');
    }

    const replyText = aiResult?.reply || (aiError ? `Không xử lý được sự kiện: ${aiError}` : '');
    const deliveries = [];
    if (replyText) {
      for (const toolId of conn.targetToolIds || []) {
        const out = await this.tools.invoke(toolId, {
          text: replyText,
          event: vars.event,
          payload: vars.payload,
          connector: vars.connector
        });
        deliveries.push(out);
      }
    }

    const result = {
      ok: !aiError,
      connectorId: conn.id,
      connectorName: conn.name,
      event: vars.event,
      reply: replyText,
      model: aiResult?.model || '',
      servedBy: aiResult?.servedBy || aiResult?.nodeName || '',
      ms: Date.now() - startedAt,
      deliveries: deliveries.map((d) => ({
        toolId: d.toolId,
        toolName: d.toolName,
        type: d.type,
        ok: d.ok,
        status: d.status || 0,
        ms: d.ms || 0,
        error: d.error || ''
      })),
      error: aiError || ''
    };

    conn.stats.processed = (Number(conn.stats.processed) || 0) + 1;
    if (aiError) {
      conn.stats.errors = (Number(conn.stats.errors) || 0) + 1;
      conn.stats.lastError = aiError.slice(0, 300);
    } else {
      conn.stats.lastError = '';
    }
    this.state.events.unshift({
      id: randomId('cevt'),
      at: new Date().toISOString(),
      connectorId: conn.id,
      connectorName: conn.name,
      event: vars.event,
      ok: !aiError,
      ms: result.ms,
      preview: truncate(replyText, 300),
      deliveries: result.deliveries,
      error: aiError.slice(0, 300)
    });
    this.saveNow();
    return reply(aiError ? 502 : 200, result);
  }

  async testConnector(id) {
    const conn = this.find(id);
    if (!conn) return { ok: false, error: 'Không tìm thấy connector.' };
    const steps = [];
    steps.push({ name: 'Cấu hình', ok: true, detail: `Connector "${conn.name}" (${conn.type})` });
    steps.push({
      name: 'Secret',
      ok: conn.requireSecret !== false ? Boolean(conn.secret) : true,
      detail: conn.requireSecret !== false ? 'Đã đặt secret, webhook yêu cầu x-hub-secret.' : 'Connector công khai, không yêu cầu secret.'
    });
    if (Array.isArray(conn.targetToolIds) && conn.targetToolIds.length > 0) {
      for (const toolId of conn.targetToolIds) {
        const out = await this.tools.invoke(toolId, {
          text: `Kiểm tra kết nối connector "${conn.name}" từ TunLink Integration Hub.`,
          event: 'hub.test',
          payload: { test: true },
          connector: { id: conn.id, name: conn.name, type: conn.type }
        }, { test: true });
        steps.push({
          name: `Gửi thử → ${out.toolName || toolId}`,
          ok: out.ok,
          detail: out.ok ? `HTTP ${out.status} trong ${out.ms}ms` : out.error || 'Gửi thất bại'
        });
      }
    } else {
      steps.push({ name: 'Đích gửi ra', ok: true, detail: 'Chưa gắn tool đích; webhook chỉ trả kết quả AI trong response.' });
    }
    return { ok: steps.every((s) => s.ok), steps };
  }

  listEvents(limit = 30) {
    return this.state.events.slice(0, Math.max(1, Math.min(100, Number(limit) || 30)));
  }
}
