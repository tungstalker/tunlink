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
  const projectHealQueue = ctx.projectHealQueue;
  const swarmContinuousOrchestrator = ctx.swarmContinuousOrchestrator;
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
      if (out?.merged) projectHealQueue?.markProposalResolved?.(out.proposal?.id || key, 'done');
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
      projectHealQueue?.markProposalResolved?.(out.proposal?.id || key, 'skipped');
      return sendJson(res, 200, out), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code || 'BAD_REQUEST' }), true;
    }
  }

  if (method === 'GET' && pathname === '/api/evolution/heal-queue') {
    if (!projectHealQueue) return sendJson(res, 503, { ok: false, error: 'project_heal_queue_unavailable' }), true;
    const projectPath = ctx.url?.searchParams?.get('projectPath') || '';
    return sendJson(res, 200, projectHealQueue.getQueueStatus({ projectPath })), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/heal-queue/rescan') {
    if (!projectHealQueue) return sendJson(res, 503, { ok: false, error: 'project_heal_queue_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    const body = await readJsonBody(req).catch(() => ({}));
    const out = projectHealQueue.rescanProject(body?.projectPath || '', { runTests: body?.runTests !== false });
    return sendJson(res, out.ok ? 200 : 400, out), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/heal-queue/start') {
    if (!projectHealQueue) return sendJson(res, 503, { ok: false, error: 'project_heal_queue_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    const body = await readJsonBody(req).catch(() => ({}));
    const current = projectHealQueue.getQueueStatus({ projectPath: body?.projectPath || '' });
    if (current.running) {
      return sendJson(res, 409, { ok: false, code: 'ALREADY_RUNNING', error: 'Heal queue is already running', status: current }), true;
    }
    const opts = {
      projectPath: body?.projectPath || current.projectPath || '',
      preferredNodeIds: Array.isArray(body?.preferredNodeIds) ? body.preferredNodeIds : [],
      maxPendingProposals: body?.maxPendingProposals,
      cooldownMs: body?.cooldownMs,
      maxRetries: body?.maxRetries,
      infraFailLimit: body?.infraFailLimit,
      rescanFirst: body?.rescanFirst !== false,
      runTests: body?.runTests !== false,
      autoPublish: Boolean(body?.autoPublish),
      taskId: String(body?.taskId || '')
    };
    const promise = projectHealQueue.startContinuous(opts);
    if (body?.awaitCompletion === true) {
      const out = await promise;
      return sendJson(res, out.ok ? 200 : (out.code === 'ALREADY_RUNNING' ? 409 : 400), out), true;
    }
    promise.catch(() => {});
    return sendJson(res, 202, { ok: true, started: true, status: projectHealQueue.getQueueStatus({ projectPath: opts.projectPath }) }), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/heal-queue/pause') {
    if (!projectHealQueue) return sendJson(res, 503, { ok: false, error: 'project_heal_queue_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    return sendJson(res, 200, projectHealQueue.pause()), true;
  }

  if (method === 'GET' && pathname === '/api/evolution/swarm-24x7') {
    if (!swarmContinuousOrchestrator) return sendJson(res, 503, { ok: false, error: 'swarm_24x7_unavailable' }), true;
    return sendJson(res, 200, swarmContinuousOrchestrator.getStatus()), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/swarm-24x7/start') {
    if (!swarmContinuousOrchestrator) return sendJson(res, 503, { ok: false, error: 'swarm_24x7_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    const body = await readJsonBody(req).catch(() => ({}));
    const opts = {
      projectPath: body?.projectPath || '__self__',
      preferredNodeIds: Array.isArray(body?.preferredNodeIds) ? body.preferredNodeIds : [],
      autoPublish: Boolean(body?.autoPublish),
      interTaskDelayMs: body?.interTaskDelayMs,
      interCycleDelayMs: body?.interCycleDelayMs,
      infraBackoffMs: body?.infraBackoffMs,
      maxCycles: body?.maxCycles,
      maxRetries: body?.maxRetries,
      infraFailLimit: body?.infraFailLimit,
      runTests: body?.runTests !== false,
      taskId: String(body?.taskId || '')
    };
    const promise = swarmContinuousOrchestrator.start24x7(opts);
    if (body?.awaitCompletion === true) {
      const out = await promise;
      return sendJson(res, out.ok ? 200 : 400, out), true;
    }
    promise.catch(() => {});
    return sendJson(res, 202, { ok: true, started: true, status: swarmContinuousOrchestrator.getStatus() }), true;
  }

  if (method === 'POST' && pathname === '/api/evolution/swarm-24x7/pause') {
    if (!swarmContinuousOrchestrator) return sendJson(res, 503, { ok: false, error: 'swarm_24x7_unavailable' }), true;
    const ownerGate = requireOwnerIfConfigured();
    if (!ownerGate.ok) return sendJson(res, 403, ownerGate), true;
    return sendJson(res, 200, swarmContinuousOrchestrator.pause()), true;
  }

  return false;
}
