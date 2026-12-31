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
  const reviewQueue = ctx.contributorReviewQueue;
  const projectSelfHealer = ctx.projectSelfHealer;
  const ownerSovereignty = ctx.ownerSovereignty;

  const requireOwnerIfConfigured = () => {
    if (!ownerSovereignty || typeof ownerSovereignty.requireOwnerSession !== 'function') return { ok: true };
    return ownerSovereignty.requireOwnerSession(req.headers?.['x-tunlink-owner-token'], { allowWhenUnconfigured: true });
  };

  if (method === 'GET' && pathname === '/api/daily-tasks/overnight') {
    if (!ctrl) return sendJson(res, 503, { ok: false, error: 'overnight_daily_unavailable' }), true;
    return sendJson(res, 200, { ok: true, ...ctrl.getState() }), true;
  }

  if (method === 'PATCH' && pathname === '/api/daily-tasks/overnight') {
    if (!ctrl) return sendJson(res, 503, { ok: false, error: 'overnight_daily_unavailable' }), true;
    const body = await readJsonBody(req).catch(() => ({}));
    if (body?.owner_dev_mode !== undefined) {
      const ownerGate = requireOwnerIfConfigured();
      if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    }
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

  if (method === 'GET' && pathname === '/api/evolution/contributor-proposals') {
    if (!reviewQueue) return sendJson(res, 503, { ok: false, error: 'contributor_review_unavailable' }), true;
    const status = ctx.url?.searchParams?.get('status') || '';
    return sendJson(res, 200, reviewQueue.listProposals({ status })), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/contributor-proposals') {
    if (!reviewQueue) return sendJson(res, 503, { ok: false, error: 'contributor_review_unavailable' }), true;
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = reviewQueue.submitProposal(body || {});
      return sendJson(res, 201, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  const propReviewMatch = pathname.match(/^\/api\/evolution\/contributor-proposals\/([^/]+)\/review$/);
  if (method === 'POST' && propReviewMatch) {
    if (!reviewQueue) return sendJson(res, 503, { ok: false, error: 'contributor_review_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = reviewQueue.reviewProposal(decodeURIComponent(propReviewMatch[1]), {
        decision: body?.decision,
        ownerNote: body?.ownerNote,
        reviewedBy: body?.reviewedBy || 'TungStalker'
      });
      return sendJson(res, 200, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  if (method === 'GET' && pathname === '/api/evolution/branch-proposals') {
    if (!projectSelfHealer) return sendJson(res, 503, { ok: false, error: 'project_self_healer_unavailable' }), true;
    const status = ctx.url?.searchParams?.get('status') || '';
    return sendJson(res, 200, projectSelfHealer.listProposals({ status })), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/approve-branch') {
    if (!projectSelfHealer) return sendJson(res, 503, { ok: false, error: 'project_self_healer_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const key = String(body?.id || body?.branch || '').trim();
      const out = await projectSelfHealer.approveBranch(key);
      return sendJson(res, out.ok ? 200 : 409, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  if (method === 'POST' && pathname === '/api/evolution/reject-branch') {
    if (!projectSelfHealer) return sendJson(res, 503, { ok: false, error: 'project_self_healer_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const key = String(body?.id || body?.branch || '').trim();
      const out = await projectSelfHealer.rejectBranch(key, { reason: body?.reason || '' });
      return sendJson(res, 200, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  return false;
}
