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
      ctx.sendJson(res, 200, { ok: true, item: ctx.helpRequests.create(body || {}), counts: ctx.helpRequests.counts() });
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
      const out = await ctx.helpRequests.respond(hid, {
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
