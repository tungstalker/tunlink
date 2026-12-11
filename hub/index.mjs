/**
 * TunLink Connect & Integration Hub — wiring & HTTP router.
 *
 * Mounted by src/server.mjs. Keeps all hub routes in one place:
 *   GET  /hub                      Integration Studio UI
 *   GET  /hub/v1/models            OpenAI-compatible models (hub key)
 *   POST /hub/v1/chat/completions  OpenAI-compatible chat (SSE supported)
 *   GET/POST /v1/...               Same gateway on the standard TunLink path
 *   POST /hub/webhook/:id          Inbound webhook → swarm → outbound tools
 *   /api/hub/*                     Admin API for the studio UI
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  HubKeyStore,
  HUB_KEY_PREFIX,
  APP_PRESETS,
  TIER_PRESETS
} from './auth-keys.mjs';
import { OpenAICompatGateway, buildHubSnippets } from './openai-compat.mjs';
import {
  ConnectorEngine,
  ToolRegistry,
  CONNECTOR_SAMPLES,
  TOOL_SAMPLES
} from './connectors.mjs';
import { extractBearerToken } from './auth-keys.mjs';

const MAX_BODY_BYTES = 1.5 * 1024 * 1024;

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readBody(req, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const err = new Error(`Payload quá lớn (giới hạn ${Math.round(limit / 1024)} KB).`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
  if (!raw.trim()) return { raw: '', body: {} };
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/x-www-form-urlencoded')) {
    return { raw, body: Object.fromEntries(new URLSearchParams(raw)) };
  }
  try {
    return { raw, body: JSON.parse(raw) };
  } catch {
    return { raw, body: raw };
  }
}

function detectOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1').split(',')[0].trim();
  return `${proto}://${host}`;
}

function isHubToken(req) {
  const token = extractBearerToken(req);
  return token.startsWith(HUB_KEY_PREFIX);
}

function contentTypeFor(file) {
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'text/html; charset=utf-8';
}

export function createIntegrationHub({
  dataDir,
  publicDir = path.join(process.cwd(), 'public'),
  generate,
  listModels = null,
  isAdmin = null,
  version = '',
  hubName = 'TunLink Hub',
  onSync = null,
  logger = null,
  fetchImpl = null
} = {}) {
  if (!dataDir) throw new Error('createIntegrationHub requires dataDir');
  const keyStore = new HubKeyStore({ dataDir, onSync, logger });
  const toolRegistry = new ToolRegistry({ dataDir, fetchImpl, logger, onSync });
  const connectors = new ConnectorEngine({
    dataDir,
    generate,
    tools: toolRegistry,
    logger,
    onSync,
    fetchImpl
  });
  const gateway = new OpenAICompatGateway({ keyStore, generate, listModels, logger, version, hubName });

  const adminCheck = (req) => {
    if (typeof isAdmin !== 'function') return true;
    try {
      return Boolean(isAdmin(req));
    } catch {
      return false;
    }
  };

  function endpointsFor(req) {
    const origin = detectOrigin(req);
    return {
      origin,
      hub: `${origin}/hub`,
      v1: `${origin}/v1`,
      hubV1: `${origin}/hub/v1`,
      webhookTemplate: `${origin}/hub/webhook/<connectorId>`
    };
  }

  function snippetsFor(req, { secret = '', model = 'swarm/auto', connectorId = '', connectorSecret = '' } = {}) {
    const endpoints = endpointsFor(req);
    return buildHubSnippets({
      baseUrl: endpoints.v1,
      apiKey: secret || '<YOUR_HUB_KEY>',
      model,
      webhookUrl: connectorId ? `${endpoints.origin}/hub/webhook/${connectorId}` : endpoints.webhookTemplate,
      webhookSecret: connectorSecret || ''
    });
  }

  function stateFor(req) {
    return {
      ok: true,
      version,
      hubName,
      endpoints: endpointsFor(req),
      settings: keyStore.state.settings,
      appPresets: APP_PRESETS,
      tierPresets: TIER_PRESETS,
      keys: keyStore.listKeys(),
      stats: keyStore.getStats(),
      connectors: connectors.list(),
      tools: toolRegistry.list(),
      samples: { connectors: CONNECTOR_SAMPLES, tools: TOOL_SAMPLES },
      inspector: keyStore.getInspector(60),
      events: connectors.listEvents(30)
    };
  }

  async function handleAdmin({ req, res, url, pathname }) {
    if (!adminCheck(req)) {
      sendJson(res, 401, {
        ok: false,
        code: 'AUTH_REQUIRED',
        error: 'Vui lòng đăng nhập TunLink để quản trị Integration Hub.'
      });
      return true;
    }
    const method = String(req.method || 'GET').toUpperCase();
    const restPath = pathname.replace(/^\/api\/hub/, '') || '/';

    if (method === 'GET' && restPath === '/state') {
      sendJson(res, 200, stateFor(req));
      return true;
    }

    if (method === 'GET' && restPath === '/snippets') {
      const keyId = String(url.searchParams.get('keyId') || '');
      const found = keyId ? keyStore.findById(keyId) : null;
      sendJson(res, 200, {
        ok: true,
        snippets: snippetsFor(req, { secret: '<YOUR_HUB_KEY>', model: found?.allowedModels?.[0] === '*' ? 'swarm/auto' : 'swarm/auto' })
      });
      return true;
    }

    // --- API keys ---------------------------------------------------------
    if (method === 'POST' && restPath === '/keys') {
      const { body } = await readBody(req);
      const created = keyStore.createKey(body || {});
      const snippets = snippetsFor(req, { secret: created.secret });
      sendJson(res, 200, { ok: true, key: created.key, secret: created.secret, snippets });
      return true;
    }

    const keyMatch = restPath.match(/^\/keys\/([^/]+)(?:\/(revoke|rotate))?$/);
    if (keyMatch) {
      const keyId = decodeURIComponent(keyMatch[1]);
      const action = keyMatch[2] || '';
      if (method === 'PATCH' && !action) {
        const { body } = await readBody(req);
        const out = keyStore.updateKey(keyId, body || {});
        sendJson(res, out.ok ? 200 : 404, out);
        return true;
      }
      if (method === 'DELETE' || (method === 'POST' && action === 'revoke')) {
        const out = keyStore.revokeKey(keyId);
        sendJson(res, out.ok ? 200 : 404, out);
        return true;
      }
      if (method === 'POST' && action === 'rotate') {
        const out = keyStore.rotateKey(keyId);
        if (out.ok) out.snippets = snippetsFor(req, { secret: out.secret });
        sendJson(res, out.ok ? 200 : 400, out);
        return true;
      }
    }

    // --- Connectors -------------------------------------------------------
    if (method === 'POST' && restPath === '/connectors') {
      const { body } = await readBody(req);
      const input = body && typeof body === 'object' ? body : {};
      let toolIds = Array.isArray(input.targetToolIds) ? input.targetToolIds.slice() : [];
      if (input.sampleId && input.createTools !== false) {
        const sample = CONNECTOR_SAMPLES.find((s) => s.sampleId === input.sampleId);
        const toolConfigs = input.toolConfigs && typeof input.toolConfigs === 'object' ? input.toolConfigs : {};
        for (const toolSampleId of sample?.targetSampleIds || []) {
          const createdTool = toolRegistry.upsert({
            sampleId: toolSampleId,
            name: `${input.name || sample.name} · ${TOOL_SAMPLES.find((t) => t.sampleId === toolSampleId)?.name || toolSampleId}`,
            config: toolConfigs[toolSampleId] || {}
          });
          if (createdTool.ok) toolIds.push(createdTool.tool.id);
        }
      }
      toolIds = Array.from(new Set(toolIds)).slice(0, 10);
      const out = connectors.create({ ...input, targetToolIds: toolIds });
      const endpoints = endpointsFor(req);
      out.webhookUrl = `${endpoints.origin}/hub/webhook/${out.connector.id}`;
      out.snippets = snippetsFor(req, {
        connectorId: out.connector.id,
        connectorSecret: out.secret
      });
      sendJson(res, 200, out);
      return true;
    }

    const connMatch = restPath.match(/^\/connectors\/([^/]+)(?:\/(test|events))?$/);
    if (connMatch) {
      const connId = decodeURIComponent(connMatch[1]);
      const action = connMatch[2] || '';
      if (method === 'PATCH' && !action) {
        const { body } = await readBody(req);
        const out = connectors.update(connId, body || {});
        sendJson(res, out.ok ? 200 : 404, out);
        return true;
      }
      if (method === 'DELETE') {
        const out = connectors.delete(connId);
        sendJson(res, out.ok ? 200 : 404, out);
        return true;
      }
      if (method === 'POST' && action === 'test') {
        const out = await connectors.testConnector(connId);
        sendJson(res, 200, out);
        return true;
      }
      if (method === 'GET' && action === 'events') {
        const list = connectors.listEvents(50).filter((e) => e.connectorId === connId);
        sendJson(res, 200, { ok: true, events: list });
        return true;
      }
    }

    // --- Outbound tools ---------------------------------------------------
    if (method === 'POST' && restPath === '/tools') {
      const { body } = await readBody(req);
      const out = toolRegistry.upsert(body || {});
      sendJson(res, out.ok ? 200 : 400, out);
      return true;
    }
    const toolMatch = restPath.match(/^\/tools\/([^/]+)$/);
    if (toolMatch) {
      const toolId = decodeURIComponent(toolMatch[1]);
      if (method === 'PATCH') {
        const { body } = await readBody(req);
        const out = toolRegistry.upsert({ ...(body || {}), id: toolId });
        sendJson(res, out.ok ? 200 : 400, out);
        return true;
      }
      if (method === 'DELETE') {
        const out = toolRegistry.delete(toolId);
        sendJson(res, out.ok ? 200 : 404, out);
        return true;
      }
      if (method === 'POST') {
        const { body } = await readBody(req);
        const out = await toolRegistry.invoke(toolId, {
          text: body?.text || 'Kiểm tra tool từ TunLink Integration Hub.',
          event: 'hub.test',
          payload: body?.payload || { test: true }
        }, { test: true });
        sendJson(res, 200, out);
        return true;
      }
    }

    // --- Misc -------------------------------------------------------------
    if (method === 'GET' && restPath === '/inspector') {
      const limit = Number(url.searchParams.get('limit') || 50);
      sendJson(res, 200, { ok: true, events: keyStore.getInspector(limit) });
      return true;
    }
    if (method === 'POST' && restPath === '/inspector/clear') {
      keyStore.clearInspector();
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (method === 'PATCH' && restPath === '/settings') {
      const { body } = await readBody(req);
      const settings = keyStore.updateSettings(body || {});
      sendJson(res, 200, { ok: true, settings });
      return true;
    }

    sendJson(res, 404, { ok: false, error: `Hub admin endpoint không tồn tại: ${method} ${pathname}` });
    return true;
  }

  async function handleHttp({ req, res, url, pathname, clientIp = '' }) {
    const method = String(req?.method || 'GET').toUpperCase();
    const cleanPath = String(pathname || '/');
    const pathNoSlash = cleanPath.length > 1 ? cleanPath.replace(/\/+$/, '') : cleanPath;

    // Admin API
    if (pathNoSlash === '/api/hub' || pathNoSlash.startsWith('/api/hub/')) {
      return handleAdmin({ req, res, url, pathname: pathNoSlash });
    }

    // Studio UI
    if (method === 'GET' && (pathNoSlash === '/hub' || pathNoSlash === '/hub/index.html')) {
      return serveStudioFile(res, 'hub.html', true);
    }
    if (method === 'GET' && (pathNoSlash === '/hub.css' || pathNoSlash === '/hub.js')) {
      return serveStudioFile(res, pathNoSlash.slice(1), false);
    }

    // OpenAI gateway: /hub/v1/* and /v1/* (only when the caller presents a hub key)
    if (pathNoSlash === '/hub/v1' || pathNoSlash.startsWith('/hub/v1/')) {
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-api-key',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
        });
        res.end();
        return true;
      }
      let body = null;
      if (method === 'POST') {
        const parsed = await readBody(req);
        body = parsed.body;
      }
      const inner = pathNoSlash.replace(/^\/hub/, '');
      return gateway.handle({ req, res, urlPath: inner, clientIp, body });
    }

    if ((pathNoSlash === '/v1' || pathNoSlash.startsWith('/v1/'))) {
      if (!isHubToken(req)) return false;
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-api-key',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
        });
        res.end();
        return true;
      }
      let body = null;
      if (method === 'POST') {
        const parsed = await readBody(req);
        body = parsed.body;
      }
      return gateway.handle({ req, res, urlPath: pathNoSlash, clientIp, body });
    }

    // Inbound webhooks
    const hookMatch = pathNoSlash.match(/^\/hub\/webhook\/([^/]+)$/);
    if (hookMatch) {
      const connectorId = decodeURIComponent(hookMatch[1]);
      if (!['POST', 'PUT', 'GET'].includes(method)) {
        sendJson(res, 405, { ok: false, error: 'Chỉ hỗ trợ GET/POST/PUT.' });
        return true;
      }
      let body = {};
      if (method !== 'GET') {
        const parsed = await readBody(req);
        body = parsed.body;
      }
      await connectors.handleInbound({
        connectorId,
        req,
        res,
        body,
        query: url,
        sendJson: (status, data) => sendJson(res, status, data)
      });
      return true;
    }

    return false;
  }

  function serveStudioFile(res, fileName, noStore) {
    const filePath = path.resolve(publicDir, fileName);
    if (!filePath.startsWith(path.resolve(publicDir))) {
      sendJson(res, 403, { ok: false, error: 'Forbidden' });
      return true;
    }
    try {
      const buf = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentTypeFor(filePath),
        'Content-Length': buf.length,
        'Cache-Control': noStore ? 'no-store' : 'public, max-age=300'
      });
      res.end(buf);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Integration Hub UI chưa được cài (thiếu public/hub.html).');
    }
    return true;
  }

  return {
    keyStore,
    toolRegistry,
    connectors,
    gateway,
    handleHttp,
    isHubKeyRequest: isHubToken,
    snippetsFor,
    stateFor,
    flush() {
      keyStore.flush();
    }
  };
}
