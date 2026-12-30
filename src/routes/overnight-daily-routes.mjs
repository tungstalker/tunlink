/**
 * HTTP routes for OvernightEvolver Daily Task config/run and isolated custom-modules/.
 */
export async function handleOvernightDailyRoutes(req, res, ctx = {}) {
  if (ctx.phase !== 'auth') return false;
  const method = String(req?.method || 'GET').toUpperCase();
  const pathname = String(ctx.pathname || '');
  const sendJson = ctx.sendJson;
  const readJsonBody = ctx.readJsonBody || (async () => ({}));
  const ctrl = ctx.overnightDailyController;
  const modMgr = ctx.customModuleManager;

  if (method === 'GET' && pathname === '/api/daily-tasks/overnight') {
    if (!ctrl) return sendJson(res, 503, { ok: false, error: 'overnight_daily_unavailable' }), true;
    return sendJson(res, 200, { ok: true, ...ctrl.getState() }), true;
  }

  if (method === 'PATCH' && pathname === '/api/daily-tasks/overnight') {
    if (!ctrl) return sendJson(res, 503, { ok: false, error: 'overnight_daily_unavailable' }), true;
    const body = await readJsonBody(req).catch(() => ({}));
    const updated = ctrl.updateConfig(body || {});
    return sendJson(res, 200, { ok: true, ...updated, state: ctrl.getState() }), true;
  }

  if (method === 'POST' && pathname === '/api/daily-tasks/overnight/run') {
    if (!ctrl) return sendJson(res, 503, { ok: false, error: 'overnight_daily_unavailable' }), true;
    const body = await readJsonBody(req).catch(() => ({}));
    const out = await ctrl.runNow({
      force: body?.force !== false,
      reason: String(body?.reason || 'daily_task_ui').slice(0, 64)
    });
    return sendJson(res, out.ok ? 200 : (out.skipped ? 409 : 500), { ...out, state: ctrl.getState() }), true;
  }

  if (method === 'GET' && pathname === '/api/custom-modules') {
    if (!modMgr) return sendJson(res, 503, { ok: false, error: 'custom_modules_unavailable' }), true;
    return sendJson(res, 200, {
      ok: true,
      ...modMgr.listModules(),
      owner_dev_mode: Boolean(ctrl?.isOwnerDevModeEnabled?.())
    }), true;
  }

  if (method === 'POST' && pathname === '/api/custom-modules') {
    if (!modMgr) return sendJson(res, 503, { ok: false, error: 'custom_modules_unavailable' }), true;
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const saved = modMgr.saveModule(body || {});
      return sendJson(res, 201, saved), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  const toggleMatch = pathname.match(/^\/api\/custom-modules\/([^/]+)\/toggle$/);
  if (method === 'PATCH' && toggleMatch) {
    if (!modMgr) return sendJson(res, 503, { ok: false, error: 'custom_modules_unavailable' }), true;
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = modMgr.toggleModule(decodeURIComponent(toggleMatch[1]), body?.enabled);
      return sendJson(res, 200, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  const delMatch = pathname.match(/^\/api\/custom-modules\/([^/]+)$/);
  if (method === 'DELETE' && delMatch) {
    if (!modMgr) return sendJson(res, 503, { ok: false, error: 'custom_modules_unavailable' }), true;
    try {
      const out = modMgr.deleteModule(decodeURIComponent(delMatch[1]));
      return sendJson(res, 200, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  return false;
}
