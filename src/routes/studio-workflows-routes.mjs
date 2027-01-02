/**
 * Modular routes for `/api/studio/{easy-autopilot,web-sites*,deliverables*,workflows*,gemini-web*,web-ai*,skydive*}`.
 */
import fs from 'node:fs';
import path from 'node:path';

export async function handleStudioWorkflowsRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/studio/')) return false;

  const {
    url, config = {}, sendJson, readJsonBody, dataDir,
    studioWorkflows, studioStorage, buildTunLinkMcpCtx, planWorkflowFromPrompt,
    cloudHub, nasHost, antigravityBridge, geminiWebBridge, unifiedWebAiBridge,
    skyDiveAgent
  } = ctx;

  if (req.method === 'POST' && pathname === '/api/studio/easy-autopilot') {
    try {
      if (!globalThis.__tunlinkStudioEasyAutopilot) {
        sendJson(res, 503, { ok: false, error: 'Studio Easy Autopilot đang khởi động.' });
        return true;
      }
      const body = await readJsonBody(req).catch(() => ({}));
      const out = await globalThis.__tunlinkStudioEasyAutopilot.run({
        productId: body?.productId || 'design', prompt: body?.prompt || body?.message || '',
        preset: body?.preset || '', mode: body?.mode === 'advance' ? 'advance' : 'easy',
        enableFreeDomain: body?.enableFreeDomain !== false, autoInstallTools: body?.autoInstallTools !== false,
        nodeId: String(body?.nodeId || ''), model: String(body?.model || '')
      });
      sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Lỗi Easy Autopilot.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/web-sites') {
    sendJson(res, 200, { ok: true, sites: globalThis.__tunlinkStudioWebHost?.listSites?.() || [] });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/web-sites/stop') {
    const body = await readJsonBody(req).catch(() => ({}));
    const out = await globalThis.__tunlinkStudioWebHost?.stopSite?.(body?.siteId) || { ok: false, reason: 'HOST_NOT_READY' };
    sendJson(res, out.ok ? 200 : 404, out);
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/studio/deliverables/')) {
    const relRaw = decodeURIComponent(pathname.slice('/api/studio/deliverables/'.length)).replace(/^\/+/, '');
    const outputsRoot = path.resolve(globalThis.__tunlinkStudioEasyAutopilot?.outputsDir || path.join(dataDir, 'studio-outputs'));
    const fullTarget = path.resolve(outputsRoot, relRaw);
    if (!fullTarget.startsWith(outputsRoot + path.sep) || !fs.existsSync(fullTarget) || !fs.statSync(fullTarget).isFile()) {
      sendJson(res, 404, { ok: false, error: 'Deliverable not found' });
      return true;
    }
    const ext = path.extname(fullTarget).toLowerCase();
    const mimes = {
      '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
      '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
      '.json': 'application/json; charset=utf-8'
    };
    res.writeHead(200, { 'Content-Type': mimes[ext] || 'application/octet-stream' });
    fs.createReadStream(fullTarget).pipe(res);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/workflows/templates') {
    const productId = url.searchParams.get('productId') || '';
    sendJson(res, 200, { ok: true, templates: studioWorkflows.listTemplates(productId), saved: studioWorkflows.listSavedAutomations(productId) });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/workflows/saved') {
    sendJson(res, 200, { ok: true, saved: studioWorkflows.listSavedAutomations(url.searchParams.get('productId') || '') });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/workflows/saved') {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, { ok: true, automation: studioWorkflows.saveAutomation(body || {}), saved: studioWorkflows.listSavedAutomations(body?.productId || '') });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Không lưu được automation.' });
    }
    return true;
  }
  if (req.method === 'DELETE' && pathname.startsWith('/api/studio/workflows/saved/')) {
    const id = decodeURIComponent(pathname.slice('/api/studio/workflows/saved/'.length));
    sendJson(res, 200, { ok: true, deleted: studioWorkflows.deleteAutomation(id) });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/workflows/runs') {
    sendJson(res, 200, {
      ok: true,
      runs: studioWorkflows.listRuns({
        projectId: url.searchParams.get('projectId') || '',
        productId: url.searchParams.get('productId') || '',
        limit: Number(url.searchParams.get('limit') || 20)
      })
    });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/workflows/plan') {
    try {
      const body = await readJsonBody(req);
      const productId = String(body?.productId || 'video');
      const projectId = String(body?.projectId || 'default');
      const routing = studioStorage.getRouting({ projectId, productId });
      const mcpCtx = body?.useAiPlanner ? await buildTunLinkMcpCtx() : null;
      const plan = await planWorkflowFromPrompt({
        productId, prompt: body?.prompt || '', templateId: body?.templateId || '',
        attachments: Array.isArray(body?.attachments) ? body.attachments : [], routing,
        askLocalAiFn: mcpCtx ? async (p) => mcpCtx.callAi({ product: productId, prompt: p, nodeId: body?.nodeId || '' }) : null
      });
      sendJson(res, 200, { ok: true, plan });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi lập kế hoạch workflow.' });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/workflows/run') {
    try {
      const body = await readJsonBody(req);
      const productId = String(body?.productId || 'video').trim().toLowerCase() || 'video';
      const projectId = String(body?.projectId || 'default').trim() || 'default';
      const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
      const routing = studioStorage.getRouting({ projectId, productId });
      const mcpCtx = await buildTunLinkMcpCtx();
      const plan = (body?.plan && Array.isArray(body.plan.steps) && body.plan.steps.length > 0)
        ? body.plan
        : await planWorkflowFromPrompt({
            productId, prompt: body?.prompt || '', templateId: body?.templateId || '', attachments, routing,
            askLocalAiFn: body?.useAiPlanner ? async (p) => mcpCtx.callAi({ product: productId, prompt: p, nodeId: body?.nodeId || '' }) : null
          });
      const run = await studioWorkflows.executeWorkflow({
        plan, projectId, productId, attachments, nodeId: String(body?.nodeId || ''),
        projects: config.projects || [], cloudHub, nasHost, storageManager: studioStorage, mcpCtx
      });
      if (body?.notifyAntigravity || body?.callbackConversationId) {
        const exportedList = (run.exportedFiles || []).map((f) => f.savedLocation || f.filename).join(', ');
        antigravityBridge.notifyAntigravity({
          title: `Workflow ${run.status === 'done' ? 'Done' : 'Error'}: ${run.title}`,
          message: `Workflow 1-Prompt "${run.prompt}" kết thúc với trạng thái **${run.status}** (${run.stepResults.length} bước).${exportedList ? `\nFile xuất: ${exportedList}` : ''}${run.error ? `\nLỗi: ${run.error}` : ''}`,
          conversationId: String(body?.callbackConversationId || ''),
          metadata: { runId: run.id, productId, projectId, status: run.status }
        }).catch(() => {});
      }
      sendJson(res, 200, { ok: run.status !== 'error', run });
    } catch (err) {
      sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Lỗi chạy workflow 1-prompt.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/gemini-web/status') {
    sendJson(res, 200, geminiWebBridge.getStatus());
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/gemini-web/open-login') {
    try { sendJson(res, 200, await geminiWebBridge.openLoginWindow()); }
    catch (err) { sendJson(res, 500, { ok: false, error: err?.message || 'Không mở được cửa sổ Gemini Web.' }); }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/gemini-web/ask') {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, await geminiWebBridge.askGeminiWebChat({ prompt: body?.prompt || body?.message || '', timeoutMs: Number(body?.timeoutMs) || 45000, skipCache: Boolean(body?.skipCache) }));
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Lỗi gọi Gemini Web Chat Bridge.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/web-ai/status') {
    if (!unifiedWebAiBridge || typeof unifiedWebAiBridge.getStatus !== 'function') {
      sendJson(res, 503, { ok: false, error: 'Web AI bridge not available' });
      return true;
    }
    sendJson(res, 200, unifiedWebAiBridge.getStatus(url.searchParams.get('provider') || ''));
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/web-ai/open-login') {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, await unifiedWebAiBridge.openLoginWindow(body?.provider || 'gemini-web'));
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Không mở được cửa sổ Web AI.' });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/web-ai/ask') {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, await unifiedWebAiBridge.ask({ provider: body?.provider || 'gemini-web', prompt: body?.prompt || body?.message || '', timeoutMs: Number(body?.timeoutMs) || 45000, skipCache: Boolean(body?.skipCache) }));
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Lỗi gọi Web AI Bridge.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/skydive/status') {
    sendJson(res, 200, skyDiveAgent.getStatus());
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/skydive/sessions') {
    sendJson(res, 200, { ok: true, sessions: skyDiveAgent.listSessions(Number(url.searchParams.get('limit') || 20)) });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/skydive/frame') {
    const frame = skyDiveAgent.getLatestFrame(url.searchParams.get('sessionId') || '');
    if (!frame || !frame.base64) { sendJson(res, 404, { ok: false, error: 'Chưa có frame màn hình SkyDive.' }); return true; }
    const buf = Buffer.from(frame.base64, 'base64');
    res.writeHead(200, { 'Content-Type': frame.mimeType || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
    res.end(buf);
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/skydive/start') {
    try {
      const body = await readJsonBody(req);
      const mcpCtx = await buildTunLinkMcpCtx();
      const session = skyDiveAgent.startSession({
        goal: body?.goal || body?.prompt || '', nodeId: String(body?.nodeId || ''), model: String(body?.model || ''),
        maxSteps: Number(body?.maxSteps) || 8, dryRun: body?.dryRun !== false, requireApproval: Boolean(body?.requireApproval),
        callAiFn: async (opts) => mcpCtx.callAi(opts)
      });
      sendJson(res, 200, { ok: true, session });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Không thể khởi chạy SkyDive.' });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/skydive/interrupt') {
    const body = await readJsonBody(req);
    const session = skyDiveAgent.interruptSession(body?.sessionId || '', body?.instruction || '');
    if (!session) sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên SkyDive.' });
    else sendJson(res, 200, { ok: true, session });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/skydive/approve') {
    const body = await readJsonBody(req);
    const session = skyDiveAgent.approveStep(body?.sessionId || '', body?.approved !== false);
    if (!session) sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên SkyDive.' });
    else sendJson(res, 200, { ok: true, session });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/skydive/stop') {
    const session = skyDiveAgent.stopSession((await readJsonBody(req))?.sessionId || '');
    if (!session) sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên SkyDive.' });
    else sendJson(res, 200, { ok: true, session });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/skydive/emergency-stop') {
    sendJson(res, 200, skyDiveAgent.emergencyStopAll());
    return true;
  }

  return false;
}
