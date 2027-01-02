/**
 * Modular routes for `/api/studio/chat/*` and `/api/studio/tasks*`.
 */
import fs from 'node:fs';
import path from 'node:path';

async function saveStudioArtifacts(ctx, { artifacts, projectId, productId, message }) {
  const { studioStorage, dataDir, config = {}, cloudHub } = ctx;
  if (!Array.isArray(artifacts) || artifacts.length === 0 || !studioStorage?.saveFile) return;
  const outputsRoot = path.resolve(globalThis.__tunlinkStudioEasyAutopilot?.outputsDir || path.join(dataDir, 'studio-outputs'));
  for (const art of artifacts.slice(0, 6)) {
    try {
      const fp = path.resolve(outputsRoot, String(art.relPath || '').replace(/^\/+/, ''));
      if (fp.startsWith(outputsRoot + path.sep) && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        await studioStorage.saveFile({
          projectId, productId, role: 'export',
          filename: art.name || path.basename(fp),
          mimeType: art.mime || 'application/octet-stream',
          buffer: fs.readFileSync(fp), prompt: message,
          configProjects: config.projects || [], cloudHub
        });
      }
    } catch {}
  }
}

export async function handleStudioTasksChatRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/studio/chat/') && pathname !== '/api/studio/tasks' && !pathname.startsWith('/api/studio/tasks/')) {
    return false;
  }

  const {
    url, config = {}, sendJson, readJsonBody, studioStorage,
    buildStudioSystemPrompt, buildTunLinkMcpCtx, swarmEscalation,
    unifiedWebAiBridge, geminiWebBridge
  } = ctx;
  const studioChat = ctx.studioChat || {
    listConversations: () => [],
    getConversation: () => null,
    ensureConversation: (opts) => ({ id: opts?.conversationId || 'default' }),
    appendMessage: (id, msg) => ({ id: 'msg-' + Date.now(), ...msg }),
    createConversation: (opts) => ({ id: 'conv-' + Date.now(), ...opts, messages: [] }),
    deleteConversation: () => true,
    clearConversation: () => null,
    formatPromptWithHistory: (_, prompt) => prompt
  };

  if (req.method === 'GET' && pathname === '/api/studio/chat/state') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const productId = url.searchParams.get('productId') || 'video';
    const scope = url.searchParams.get('scope') || 'project';
    const conversationId = url.searchParams.get('conversationId') || '';
    const conversations = studioChat.listConversations({ projectId, productId, scope });
    let activeConversation = conversationId ? studioChat.getConversation(conversationId) : null;
    if (!activeConversation && conversations.length > 0) {
      const sameProd = conversations.find((c) => c.productId === productId);
      activeConversation = studioChat.getConversation((sameProd || conversations[0]).id);
    }
    const activeTasks = globalThis.__tunlinkStudioTasks?.listTasks?.({ projectId, limit: 15 }) || [];
    sendJson(res, 200, {
      ok: true, projectId, productId, scope,
      conversations: conversations.map(({ messages: _m, ...summary }) => summary),
      activeConversation, activeTasks
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/studio/chat/append') {
    try {
      const body = (await readJsonBody(req)) || {};
      if (!body || typeof body !== 'object') {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON request body.' });
        return true;
      }
      const conv = studioChat.ensureConversation({
        conversationId: String(body?.conversationId || '').trim(),
        projectId: String(body?.projectId || 'default').trim() || 'default',
        productId: String(body?.productId || 'video').trim().toLowerCase() || 'video'
      });
      const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
      const userMessage = (body?.userMessage !== undefined && body?.userMessage !== null && String(body.userMessage).trim())
        ? studioChat.appendMessage(conv.id, { role: 'user', content: String(body.userMessage), attachments })
        : null;
      const assistantMessage = (body?.assistantMessage !== undefined && body?.assistantMessage !== null && String(body.assistantMessage).trim())
        ? studioChat.appendMessage(conv.id, { role: 'assistant', content: String(body.assistantMessage), meta: body?.meta && typeof body.meta === 'object' ? body.meta : null })
        : null;
      sendJson(res, 200, { ok: true, conversation: studioChat.getConversation(conv.id), userMessage, assistantMessage });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Không lưu được tin nhắn Studio.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/tasks') {
    const tasks = globalThis.__tunlinkStudioTasks?.listTasks?.({
      projectId: url.searchParams.get('projectId') || '',
      productId: url.searchParams.get('productId') || '',
      conversationId: url.searchParams.get('conversationId') || '',
      status: url.searchParams.get('status') || '',
      limit: Number(url.searchParams.get('limit') || 20)
    }) || [];
    sendJson(res, 200, { ok: true, tasks });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/studio/tasks/')) {
    const tid = decodeURIComponent(pathname.slice('/api/studio/tasks/'.length));
    const task = globalThis.__tunlinkStudioTasks?.getTask?.(tid);
    if (!task) sendJson(res, 404, { ok: false, error: 'Không tìm thấy tác vụ Studio.' });
    else sendJson(res, 200, { ok: true, task });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/studio/tasks/start') {
    try {
      if (!globalThis.__tunlinkStudioTasks) {
        sendJson(res, 503, { ok: false, error: 'Studio Task Manager đang khởi động.' });
        return true;
      }
      const body = await readJsonBody(req).catch(() => ({}));
      const projectId = String(body?.projectId || 'default').trim() || 'default';
      const productId = String(body?.productId || 'design').trim().toLowerCase() || 'design';
      const mode = body?.mode === 'advance' ? 'advance' : 'easy';
      const message = String(body?.message || body?.prompt || '').trim();
      const preset = String(body?.preset || '');
      const nodeId = String(body?.nodeId || '');
      const model = String(body?.model || '');
      const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
      if (!message && attachments.length === 0) {
        sendJson(res, 400, { ok: false, error: 'Vui lòng nhập nội dung hoặc đính kèm file/hình ảnh.' });
        return true;
      }
      const conv = body?.newConversation
        ? studioChat.createConversation({ projectId, productId })
        : studioChat.ensureConversation({ conversationId: body?.conversationId || '', projectId, productId });
      const promptWithHistory = studioChat.formatPromptWithHistory(conv, message || 'Phân tích các tệp đính kèm.', attachments);
      const userMsg = studioChat.appendMessage(conv.id, { role: 'user', content: message || '(Đã gửi tệp đính kèm)', attachments });
      const taskMgr = globalThis.__tunlinkStudioTasks;
      const task = taskMgr.createTask({ projectId, productId, conversationId: conv.id, prompt: message || '(Tệp đính kèm)', preset, mode, nodeId, model });
      const enableFreeDomain = body?.enableFreeDomain !== false;
      const autoInstallTools = body?.autoInstallTools !== false;
      const t0 = Date.now();

      setImmediate(async () => {
        try {
          const project = (config.projects || []).find((p) => p.id === projectId) || null;
          const routing = studioStorage.getRouting({ projectId, productId });
          const systemPrompt = buildStudioSystemPrompt({ productId, project, routing });
          const useGeminiWeb = body?.engine === 'gemini-web' || nodeId === '__gemini_web__';
          const useChatGptWeb = body?.engine === 'chatgpt-web' || nodeId === '__chatgpt_web__';
          const useEscalate = nodeId === '__auto_escalate__' || nodeId === '__antigravity__';
          let aiOut = null;
          let autopilotData = null;

          if (useEscalate) {
            taskMgr.updateProgress(task.id, { stage: 'ai_generate', pct: 40, label: nodeId === '__antigravity__' ? 'Đang chuyển giao Antigravity...' : 'Đang chạy Auto-Escalate Swarm...' });
            const mcpCtx = await buildTunLinkMcpCtx();
            const escMode = nodeId === '__antigravity__' ? 'antigravity' : 'auto';
            const rec = await swarmEscalation.runEscalatedTask({
              prompt: message || promptWithHistory, systemPrompt, projectId, productId, mode: escMode, filesCount: attachments.length,
              callLocalAiFn: ({ prompt: p, systemPrompt: sp }) => mcpCtx.callAi({ product: productId, prompt: p, systemPrompt: sp }),
              callHeavyLocalAiFn: async ({ prompt: p, systemPrompt: sp }) => mcpCtx.callAi({ product: productId, prompt: p, systemPrompt: sp })
            });
            aiOut = { ok: Boolean(rec?.ok !== false), reply: rec?.reply || rec?.error || 'Không nhận được phản hồi từ Auto-Escalate.', engine: 'swarm-escalate', model: rec?.distilled ? 'Đã chưng cất' : (rec?.resolvedTier || escMode), nodeName: escMode === 'antigravity' ? 'Antigravity Bridge' : `Auto-Escalate (${rec?.resolvedTier || 'auto'})` };
          } else if (useGeminiWeb || useChatGptWeb) {
            const provider = useChatGptWeb ? 'chatgpt-web' : 'gemini-web';
            taskMgr.updateProgress(task.id, { stage: 'ai_generate', pct: 45, label: `Đang hỏi ${useChatGptWeb ? 'ChatGPT Web' : 'Gemini Web'}...` });
            const webOut = await unifiedWebAiBridge.ask({ provider, prompt: `${systemPrompt}\n\n${promptWithHistory}`, timeoutMs: Number(body?.timeoutMs) || 60000 });
            aiOut = { ok: Boolean(webOut?.ok), reply: webOut?.reply || webOut?.error || `Không nhận được phản hồi từ ${provider}.`, engine: provider, model: useChatGptWeb ? 'ChatGPT Web' : 'Gemini Web', nodeName: 'Browser Bridge' };
          } else if (mode === 'easy' && ['design', 'web', 'video', 'game', 'admin'].includes(productId) && globalThis.__tunlinkStudioEasyAutopilot) {
            const autoOut = await globalThis.__tunlinkStudioEasyAutopilot.run({
              productId, prompt: message || promptWithHistory, preset, mode: 'easy',
              enableFreeDomain, autoInstallTools, nodeId, model,
              onProgress: (p) => taskMgr.updateProgress(task.id, p)
            });
            autopilotData = autoOut;
            aiOut = { ok: autoOut?.ok !== false, reply: autoOut?.reply || autoOut?.error || 'Không nhận được phản hồi.', engine: autoOut?.aiMeta?.engine || 'local-ai', model: autoOut?.aiMeta?.model || '', nodeId: autoOut?.aiMeta?.nodeId || '', nodeName: autoOut?.aiMeta?.nodeName || '' };
          } else {
            taskMgr.updateProgress(task.id, { stage: 'ai_generate', pct: 45, label: 'AI Swarm đang xử lý yêu cầu...' });
            const mcpCtx = await buildTunLinkMcpCtx();
            aiOut = await mcpCtx.callAi({ product: productId, systemPrompt, prompt: promptWithHistory, nodeId, model });
          }

          const artifacts = Array.isArray(autopilotData?.artifacts) ? autopilotData.artifacts : [];
          await saveStudioArtifacts(ctx, { artifacts, projectId, productId, message });

          const elapsedMs = Math.max(1, Date.now() - t0);
          const replyText = aiOut?.reply || aiOut?.error || 'Không nhận được phản hồi từ AI.';
          const meta = {
            engine: aiOut?.engine || 'local-ai', model: aiOut?.model || '',
            nodeId: aiOut?.nodeId || '', nodeName: aiOut?.nodeName || '',
            ok: aiOut?.ok !== false, taskId: task.id, elapsedMs, artifacts, site: autopilotData?.site || null
          };
          const astMsg = studioChat.appendMessage(conv.id, { role: 'assistant', content: replyText, meta });
          taskMgr.completeTask(task.id, {
            ok: aiOut?.ok !== false, reply: replyText, artifacts,
            site: autopilotData?.site || null, installedTools: autopilotData?.installedTools || [],
            aiMeta: { engine: meta.engine, model: meta.model, nodeName: meta.nodeName },
            error: aiOut?.ok === false ? replyText : '', assistantMessageId: astMsg?.id || ''
          });
        } catch (err) {
          const errMsg = err?.message || 'Lỗi không xác định khi chạy tác vụ Studio.';
          let astId = '';
          try {
            const astMsg = studioChat.appendMessage(conv.id, { role: 'assistant', content: `❌ Tác vụ thất bại: ${errMsg}`, meta: { ok: false, taskId: task.id, elapsedMs: Math.max(1, Date.now() - t0), engine: 'studio-task' } });
            astId = astMsg?.id || '';
          } catch {}
          taskMgr.completeTask(task.id, { ok: false, error: errMsg, assistantMessageId: astId });
        }
      });

      sendJson(res, 200, { ok: true, async: true, task, conversation: studioChat.getConversation(conv.id), userMessage: userMsg });
    } catch (err) {
      sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Lỗi khởi chạy tác vụ Studio.' });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/studio/chat/conversations') {
    const body = (await readJsonBody(req)) || {};
    const projectId = String(body?.projectId || 'default').trim() || 'default';
    const productId = String(body?.productId || 'video').trim().toLowerCase() || 'video';
    const title = String(body?.title || '').trim();
    const conv = studioChat.createConversation({ projectId, productId, title });
    sendJson(res, 200, { ok: true, conversation: conv });
    return true;
  }
  if (req.method === 'DELETE' && pathname.startsWith('/api/studio/chat/conversations/')) {
    const cid = decodeURIComponent(pathname.slice('/api/studio/chat/conversations/'.length));
    sendJson(res, 200, { ok: true, deleted: studioChat.deleteConversation(cid) });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/chat/clear') {
    const conv = studioChat.clearConversation((await readJsonBody(req))?.conversationId || '');
    if (!conv) sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên chat.' });
    else sendJson(res, 200, { ok: true, conversation: conv });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/studio/chat/send') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body?.projectId || 'default').trim() || 'default';
      const productId = String(body?.productId || 'video').trim().toLowerCase() || 'video';
      const message = String(body?.message || body?.prompt || '').trim();
      const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
      if (!message && attachments.length === 0) {
        sendJson(res, 400, { ok: false, error: 'Vui lòng nhập nội dung hoặc đính kèm file/hình ảnh.' });
        return true;
      }
      const conv = studioChat.ensureConversation({ conversationId: body?.conversationId || '', projectId, productId });
      const promptWithHistory = studioChat.formatPromptWithHistory(conv, message || 'Phân tích các tệp đính kèm.', attachments);
      const userMsg = studioChat.appendMessage(conv.id, { role: 'user', content: message || '(Đã gửi tệp đính kèm)', attachments });
      const project = (config.projects || []).find((p) => p.id === projectId) || null;
      const routing = studioStorage.getRouting({ projectId, productId });
      const systemPrompt = buildStudioSystemPrompt({ productId, project, routing });
      const useGeminiWeb = body?.engine === 'gemini-web' || body?.nodeId === '__gemini_web__';
      let aiOut;
      let autopilotData = null;
      if (!useGeminiWeb && body?.mode === 'easy' && ['design', 'web', 'video', 'game', 'admin'].includes(productId) && globalThis.__tunlinkStudioEasyAutopilot) {
        const autoOut = await globalThis.__tunlinkStudioEasyAutopilot.run({
          productId, prompt: message || promptWithHistory, preset: body?.preset || '', mode: 'easy',
          enableFreeDomain: body?.enableFreeDomain !== false, autoInstallTools: body?.autoInstallTools !== false,
          nodeId: String(body?.nodeId || ''), model: String(body?.model || '')
        });
        autopilotData = autoOut;
        aiOut = { ok: autoOut.ok, reply: autoOut.reply || autoOut.error, engine: autoOut.aiMeta?.engine || 'local-ai', model: autoOut.aiMeta?.model || '', nodeId: autoOut.aiMeta?.nodeId || '', nodeName: autoOut.aiMeta?.nodeName || '' };
      } else if (useGeminiWeb) {
        const gw = await geminiWebBridge.askGeminiWebChat({ prompt: `${systemPrompt}\n\n${promptWithHistory}`, timeoutMs: Number(body?.timeoutMs) || 45000 });
        aiOut = gw.ok
          ? { ok: true, engine: 'gemini-web', model: 'Gemini Web Chat', nodeName: 'Browser Bridge', reply: gw.reply }
          : { ok: false, engine: 'gemini-web', model: 'Gemini Web Chat', nodeName: 'Browser Bridge', error: gw.error, status: gw.status };
      } else {
        const mcpCtx = await buildTunLinkMcpCtx();
        aiOut = await mcpCtx.callAi({ product: productId, systemPrompt, prompt: promptWithHistory, nodeId: String(body?.nodeId || ''), model: String(body?.model || '') });
      }
      const replyText = aiOut?.reply || aiOut?.error || 'Không nhận được phản hồi từ AI.';
      const assistantMsg = studioChat.appendMessage(conv.id, {
        role: 'assistant', content: replyText,
        meta: { engine: aiOut?.engine || 'local-ai', model: aiOut?.model || '', nodeId: aiOut?.nodeId || '', nodeName: aiOut?.nodeName || '', ok: aiOut?.ok !== false, artifacts: autopilotData?.artifacts || [], site: autopilotData?.site || null }
      });
      sendJson(res, 200, {
        ok: aiOut?.ok !== false, conversation: studioChat.getConversation(conv.id),
        userMessage: userMsg, assistantMessage: assistantMsg, reply: replyText,
        artifacts: autopilotData?.artifacts || [], site: autopilotData?.site || null,
        installedTools: autopilotData?.installedTools || [], steps: autopilotData?.steps || [], meta: assistantMsg.meta
      });
    } catch (err) {
      sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Lỗi gửi tin nhắn Studio.' });
    }
    return true;
  }

  return false;
}
