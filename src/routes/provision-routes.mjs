/**
 * Modular HTTP routes for AI Capability Provisioning & Web UI HITL Cards.
 * Handles `/api/provision/*` strictly through DI (no deep-imports).
 */

export async function handleProvisionRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/provision/')) return false;

  const hook = ctx.provisionHook;
  const sendJson = ctx.sendJson;

  if (req.method === 'GET' && pathname === '/api/provision/approvals') {
    if (!hook) {
      sendJson(res, 200, { ok: true, items: [] });
      return true;
    }
    const status = String(ctx.url?.searchParams?.get('status') || '').trim();
    sendJson(res, 200, { ok: true, items: hook.listApprovals({ status }) });
    return true;
  }

  const mApprove = pathname.match(/^\/api\/provision\/approvals\/([^/]+)\/approve$/);
  if (req.method === 'POST' && mApprove) {
    if (!hook) {
      sendJson(res, 503, { ok: false, error: 'Provision hook unavailable' });
      return true;
    }
    const id = decodeURIComponent(mApprove[1]);
    const body = await ctx.readJsonBody(req).catch(() => ({}));
    const out = await hook.approveCard(id, { dryRun: Boolean(body?.dryRun) });
    sendJson(res, out.ok ? 200 : (out.statusCode || 400), out);
    return true;
  }

  const mReject = pathname.match(/^\/api\/provision\/approvals\/([^/]+)\/reject$/);
  if (req.method === 'POST' && mReject) {
    if (!hook) {
      sendJson(res, 503, { ok: false, error: 'Provision hook unavailable' });
      return true;
    }
    const id = decodeURIComponent(mReject[1]);
    const body = await ctx.readJsonBody(req).catch(() => ({}));
    const out = hook.rejectCard(id, {
      sessionId: String(body?.sessionId || body?.conversationId || '').trim(),
      reason: String(body?.reason || 'user_rejected').trim()
    });
    sendJson(res, out.ok ? 200 : (out.statusCode || 400), out);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/provision/ensure') {
    if (!hook) {
      sendJson(res, 503, { ok: false, error: 'Provision hook unavailable' });
      return true;
    }
    const body = await ctx.readJsonBody(req).catch(() => ({}));
    const out = await hook.ensureCapability({
      capability: String(body?.capability || '').trim(),
      roster: Array.isArray(body?.roster) ? body.roster : [],
      swarmFactSheets: Array.isArray(body?.swarmFactSheets) ? body.swarmFactSheets : null,
      sessionId: String(body?.sessionId || body?.conversationId || 'default'),
      dryRun: Boolean(body?.dryRun)
    });
    sendJson(res, 200, { ok: true, ...out });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/provision/model') {
    const body = await ctx.readJsonBody(req).catch(() => ({}));
    if (body?.shell || body?.cmd || body?.command_line || body?.script || body?.raw_command) {
      sendJson(res, 400, { ok: false, code: 'RAW_SHELL_FORBIDDEN', error: 'Raw shell execution is forbidden' });
      return true;
    }
    if (typeof ctx.executeSafeModelPull !== 'function') {
      sendJson(res, 503, { ok: false, error: 'Model pull executor unavailable' });
      return true;
    }
    const slotId = String(body?.target_slot_id || 'gpu0').trim();
    const ollamaBaseUrl = slotId === 'gpu1' ? 'http://127.0.0.1:11435' : 'http://127.0.0.1:11434';
    const pullRes = await ctx.executeSafeModelPull({
      engine: body?.engine,
      model_id: body?.model_id,
      target_slot_id: slotId,
      ollamaBaseUrl
    });
    sendJson(res, pullRes.ok ? 200 : 400, pullRes);
    return true;
  }

  return false;
}
