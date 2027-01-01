import { upsertEvolutionEscalation } from '../evolution/index.mjs';

export const HELP_RESPONSE_MAX_CHARS = 32000;
const LAYER1_RESPOND_CLIP_CHARS = 12000;
const pendingFullResponses = new WeakMap();

export function normalizeHelpResponseText(raw, { maxChars = HELP_RESPONSE_MAX_CHARS } = {}) {
  const limit = Math.max(16000, Number(maxChars) || HELP_RESPONSE_MAX_CHARS);
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  return normalized.length > limit ? normalized.slice(0, limit) : normalized;
}

function ensureExtendedResumer(helpRequests) {
  if (!helpRequests || typeof helpRequests.resumer !== 'function') return;
  if (helpRequests.resumer._tlExtendedResumer) return;
  const origResumer = helpRequests.resumer;
  const wrapped = async function extendedHelpResumer(helpItem, opts = {}) {
    const map = pendingFullResponses.get(helpRequests);
    const fullText = helpItem?.id && map ? map.get(helpItem.id) : undefined;
    if (typeof fullText === 'string' && fullText.length > LAYER1_RESPOND_CLIP_CHARS) {
      const nextItem = helpItem && typeof helpItem === 'object'
        ? { ...helpItem, responseText: fullText }
        : helpItem;
      return origResumer.call(this, nextItem, { ...opts, responseText: fullText });
    }
    return origResumer.call(this, helpItem, opts);
  };
  wrapped._tlExtendedResumer = true;
  helpRequests.resumer = wrapped;
}

export async function respondToHelpRequest(helpRequests, hid, { responseText = '', saveToMemory = true } = {}) {
  if (!helpRequests || typeof helpRequests.respond !== 'function') {
    throw new Error('HelpRequestManager chưa sẵn sàng.');
  }
  const cleanResponse = normalizeHelpResponseText(responseText, { maxChars: HELP_RESPONSE_MAX_CHARS });
  if (!cleanResponse) {
    throw new Error('Vui lòng dán câu trả lời hoặc prompt hướng dẫn trước khi gửi.');
  }
  if (cleanResponse.length <= LAYER1_RESPOND_CLIP_CHARS) {
    return await helpRequests.respond(hid, { responseText: cleanResponse, saveToMemory });
  }

  ensureExtendedResumer(helpRequests);
  let map = pendingFullResponses.get(helpRequests);
  if (!map) {
    map = new Map();
    pendingFullResponses.set(helpRequests, map);
  }
  map.set(hid, cleanResponse);
  try {
    const out = await helpRequests.respond(hid, { responseText: cleanResponse, saveToMemory });
    if (Array.isArray(helpRequests.items)) {
      const rawIt = helpRequests.items.find((x) => x && x.id === hid);
      if (rawIt) {
        rawIt.responseText = cleanResponse;
        if (typeof helpRequests._save === 'function') helpRequests._save();
      }
    }
    if (out && out.item && typeof out.item === 'object') {
      out.item = { ...out.item, responseText: cleanResponse };
    }
    return out;
  } finally {
    map.delete(hid);
  }
}

export const helpRoutesTelemetry = {
  requests_total: 0,
  rejected_total: 0,
  errors_total: 0,
  last_error_code: ''
};

function normalizeHelpItemRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError('Invalid help request payload object');
  }
  return {
    id: String(raw.id || Math.random().toString(36).slice(2)).trim(),
    status: String(raw.status || 'open').trim(),
    createdAt: raw.createdAt ? String(raw.createdAt) : new Date().toISOString(),
    responseText: String(raw.responseText || '').trim()
  };
}

export async function handleHelpRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';

  if (!(
    pathname === '/api/help/requests' ||
    pathname.startsWith('/api/help/requests/') ||
    pathname === '/api/help-requests' ||
    pathname.startsWith('/api/help-requests/')
  )) {
    return false;
  }

  helpRoutesTelemetry.requests_total++;
  if (!ctx.helpRequests || typeof ctx.helpRequests.counts !== 'function' || typeof ctx.helpRequests.list !== 'function') {
    helpRoutesTelemetry.errors_total++;
    helpRoutesTelemetry.last_error_code = 'STORE_UNAVAILABLE';
    ctx.sendJson(res, 503, { ok: false, error: { code: 'STORE_UNAVAILABLE', message: 'Help request store is missing or uninitialized.' } });
    return true;
  }

  const parts = pathname.split('/').filter(Boolean);
  const isAlias = parts[1] === 'help-requests';
  const hidIdx = isAlias ? 2 : 3;
  const hid = parts[hidIdx] ? decodeURIComponent(parts[hidIdx]) : '';
  const action = parts[hidIdx + 1] || '';

  try {
    if (!hid && req.method === 'GET') {
      ctx.sendJson(res, 200, {
        ok: true,
        counts: ctx.helpRequests.counts(),
        items: ctx.helpRequests.list({ status: ctx.url?.searchParams?.get('status') || '' })
      });
      return true;
    }
    if (!hid && req.method === 'POST') {
      const body = await ctx.readJsonBody(req);
      const isEvoEscalation = body?.kind === 'ai_advice'
        || String(body?.dedupeKey || '').startsWith('evolution-escalation:');
      if (isEvoEscalation) {
        const up = upsertEvolutionEscalation(ctx.helpRequests, body || {});
        ctx.sendJson(res, 200, {
          ok: true,
          item: up.item,
          merged: Boolean(up.merged),
          counts: ctx.helpRequests.counts()
        });
      } else {
        ctx.sendJson(res, 200, { ok: true, item: ctx.helpRequests.create(body || {}), counts: ctx.helpRequests.counts() });
      }
      return true;
    }
    if (hid && !action && req.method === 'GET') {
      const reveal = ctx.url?.searchParams?.get('reveal') === '1' && ctx.isLocalRequest(req);
      const item = ctx.helpRequests.get(hid, { reveal });
      if (item) {
        ctx.sendJson(res, 200, { ok: true, item });
      } else {
        ctx.sendJson(res, 404, { ok: false, error: 'Không tìm thấy yêu cầu.' });
      }
      return true;
    }
    if (hid && action === 'copy-prompt' && req.method === 'POST') {
      const body = await ctx.readJsonBody(req).catch(() => ({}));
      const includeArchLink = Boolean(body?.includeArchLink);
      let archMeta = null;
      if (includeArchLink) {
        const authCheck = ctx.verifyArchLinkSwarmPassword({
          swarmPassword: body?.swarmPassword,
          clientIp: ctx.clientIp
        });
        if (!authCheck.ok) {
          ctx.sendJson(res, authCheck.status, {
            ok: false,
            code: authCheck.code,
            error: authCheck.error,
            ...(authCheck.remainingAttempts !== undefined ? { remainingAttempts: authCheck.remainingAttempts } : {}),
            ...(authCheck.retryAfterSec !== undefined ? { retryAfterSec: authCheck.retryAfterSec } : {})
          }, { 'Cache-Control': 'no-store' });
          return true;
        }
        archMeta = await ctx.createOnlineOrLocalArchLink({
          customBaseUrl: String(body?.publicBaseUrl || '').trim(),
          reqHeaders: req.headers,
          ttlMin: body?.ttlMin,
          maxReads: body?.maxReads,
          clientIp: ctx.clientIp
        });
      }
      const prompt = ctx.helpRequests.getCopyPrompt(hid, {
        archLinkUrl: archMeta?.url || '',
        rootDir: ctx.rootDir
      });
      ctx.sendJson(res, 200, {
        ok: true,
        prompt,
        archLinkUrl: archMeta?.url || '',
        archLinkExpiresAt: archMeta?.expiresAt || '',
        isLocalOnly: Boolean(archMeta?.isLocalOnly)
      }, { 'Cache-Control': 'no-store' });
      return true;
    }
    if (hid && action === 'respond' && req.method === 'POST') {
      const body = await ctx.readJsonBody(req).catch(() => ({}));
      const out = await respondToHelpRequest(ctx.helpRequests, hid, {
        responseText: body?.responseText ?? body?.text ?? '',
        saveToMemory: body?.saveToMemory !== false
      });
      ctx.sendJson(res, 200, { ok: true, ...out, counts: ctx.helpRequests.counts() });
      return true;
    }
    if (hid && action === 'provide' && req.method === 'POST') {
      const body = await ctx.readJsonBody(req);
      ctx.sendJson(res, 200, { ok: true, item: ctx.helpRequests.provide(hid, { values: body?.values || {}, note: body?.note }) });
      return true;
    }
    if (hid && action === 'complete' && req.method === 'POST') {
      const body = await ctx.readJsonBody(req).catch(() => ({}));
      if (body && (body.values || body.note !== undefined)) {
        ctx.helpRequests.provide(hid, { values: body.values || {}, note: body.note });
      }
      const item = await ctx.helpRequests.complete(hid);
      ctx.sendJson(res, 200, { ok: true, verified: item.status === 'done', item, counts: ctx.helpRequests.counts() });
      return true;
    }
    if (hid && action === 'reopen' && req.method === 'POST') {
      ctx.sendJson(res, 200, { ok: true, item: ctx.helpRequests.reopen(hid), counts: ctx.helpRequests.counts() });
      return true;
    }
    if (hid && !action && req.method === 'DELETE') {
      ctx.sendJson(res, 200, { ok: ctx.helpRequests.remove(hid), counts: ctx.helpRequests.counts() });
      return true;
    }
  } catch (err) {
    ctx.sendJson(res, err?.code === 'AUTONOMOUS_GATE_UNMET' ? 409 : 400, {
      ok: false,
      error: err?.message || 'Lỗi yêu cầu hỗ trợ.',
      ...(err?.code ? { code: err.code } : {}),
      ...(err?.missingSteps ? { missingSteps: err.missingSteps } : {})
    });
    return true;
  }

  return false;
}
