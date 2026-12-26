import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './config.mjs';

const execFileAsync = promisify(execFile);

export function detectAgentApiExecutable(customPath = '') {
  const candidates = [
    String(customPath || '').trim(),
    path.join(os.homedir(), '.gemini', 'antigravity', 'bin', process.platform === 'win32' ? 'agentapi.exe' : 'agentapi'),
    String(process.env.ANTIGRAVITY_AGENTAPI_EXE || '').trim()
  ].filter(Boolean);

  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  return '';
}

export function buildAgentApiArgs(exePath = '', subArgs = []) {
  const base = path.basename(String(exePath || '')).toLowerCase();
  const list = Array.isArray(subArgs) ? subArgs : [];
  if (base.startsWith('language_server') && list[0] !== 'agentapi') {
    return ['agentapi', ...list];
  }
  return [...list];
}

export class AntigravityBridgeManager {
  constructor({
    dataDir = DATA_DIR,
    maxHistory = 60,
    execFileFn = null,
    fetchFn = null,
    onTaskSettled = null,
    retryDelayMs = 1200,
    taskTimeoutMs = 6 * 60_000
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'antigravity-bridge.json');
    this.maxHistory = Math.max(10, Number(maxHistory) || 60);
    this._execFileFn = typeof execFileFn === 'function' ? execFileFn : execFileAsync;
    this._fetchFn = typeof fetchFn === 'function' ? fetchFn : fetch;
    this._activeTaskIds = new Set();
    this._onTaskSettled = typeof onTaskSettled === 'function' ? onTaskSettled : null;
    this._retryDelayMs = Math.max(0, Number(retryDelayMs) || 0);
    this._taskTimeoutMs = Math.max(0, Number(taskTimeoutMs) || 0);
    this._watchdogTimer = null;
    this.state = this._load();
  }

  setOnTaskSettled(fn) {
    this._onTaskSettled = typeof fn === 'function' ? fn : null;
  }

  hasActiveTasks() {
    return this._activeTaskIds.size > 0;
  }

  getActiveTaskCount() {
    return this._activeTaskIds.size;
  }

  _defaultState() {
    return {
      session: {
        conversationId: '',
        projectId: '',
        lsAddress: '',
        csrfToken: '',
        agentapiExe: '',
        defaultModel: 'flash',
        autoNotify: true,
        updatedAt: null
      },
      callbacks: [],
      tasks: []
    };
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return this._defaultState();
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const def = this._defaultState();
      return {
        session: { ...def.session, ...(parsed?.session || {}) },
        callbacks: Array.isArray(parsed?.callbacks) ? parsed.callbacks.slice(0, this.maxHistory) : [],
        tasks: Array.isArray(parsed?.tasks) ? parsed.tasks.slice(0, this.maxHistory) : []
      };
    } catch {
      return this._defaultState();
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.storePath);
    try { fs.chmodSync(this.storePath, 0o600); } catch {}
  }

  _resolveEffectiveSession() {
    const s = this.state.session || {};
    const conversationId = String(s.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
    const projectId = String(s.projectId || process.env.ANTIGRAVITY_PROJECT_ID || '').trim();
    const lsAddress = String(s.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
    const csrfToken = String(s.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
    const agentapiExe = detectAgentApiExecutable(s.agentapiExe);
    return {
      conversationId,
      projectId,
      lsAddress,
      csrfToken,
      agentapiExe,
      defaultModel: String(s.defaultModel || 'flash').trim() || 'flash',
      autoNotify: s.autoNotify !== false,
      updatedAt: s.updatedAt || null
    };
  }

  registerSession({
    conversationId,
    projectId,
    lsAddress,
    csrfToken,
    agentapiExe,
    defaultModel,
    autoNotify
  } = {}) {
    const cur = this.state.session || this._defaultState().session;
    if (conversationId !== undefined) cur.conversationId = String(conversationId || '').trim();
    if (projectId !== undefined) cur.projectId = String(projectId || '').trim();
    if (lsAddress !== undefined) cur.lsAddress = String(lsAddress || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (csrfToken !== undefined) cur.csrfToken = String(csrfToken || '').trim();
    if (agentapiExe !== undefined) cur.agentapiExe = String(agentapiExe || '').trim();
    if (defaultModel !== undefined) cur.defaultModel = String(defaultModel || 'flash').trim() || 'flash';
    if (autoNotify !== undefined) cur.autoNotify = Boolean(autoNotify);
    cur.updatedAt = new Date().toISOString();
    this.state.session = cur;
    this._save();
    return this.getStatus();
  }

  getStatus() {
    const eff = this._resolveEffectiveSession();
    const connected = Boolean((eff.agentapiExe && (eff.conversationId || eff.lsAddress)) || (eff.lsAddress && eff.csrfToken));
    const latestCb = this.state.callbacks[0] || null;
    return {
      ok: true,
      connected,
      conversationId: eff.conversationId,
      projectId: eff.projectId,
      lsAddress: eff.lsAddress,
      hasCsrfToken: Boolean(eff.csrfToken),
      hasLsAddress: Boolean(eff.lsAddress),
      hasAgentApi: Boolean(eff.agentapiExe),
      defaultModel: eff.defaultModel,
      autoNotify: eff.autoNotify,
      updatedAt: eff.updatedAt,
      activeTaskCount: this.getActiveTaskCount(),
      runningPersistedCount: this.state.tasks.filter((t) => t.status === 'running').length,
      watchdogActive: Boolean(this._watchdogTimer),
      lastCallbackOk: latestCb ? Boolean(latestCb.ok) : null,
      lastCallbackAt: latestCb?.at || null,
      lastCallbackTitle: latestCb?.title || '',
      callbackCount: this.state.callbacks.length,
      taskCount: this.state.tasks.length,
      recentCallbacks: this.state.callbacks.slice(0, 10),
      recentTasks: this.state.tasks.slice(0, 10)
    };
  }

  listTasks(limit = 25) {
    const cap = Math.max(1, Math.min(this.maxHistory, Number(limit) || 25));
    return this.state.tasks.slice(0, cap);
  }

  getTask(taskId) {
    return this.state.tasks.find((t) => t.id === String(taskId || '').trim()) || null;
  }

  _recordCallback(entry) {
    this.state.callbacks.unshift(entry);
    if (this.state.callbacks.length > this.maxHistory) {
      this.state.callbacks.length = this.maxHistory;
    }
    this._save();
    return entry;
  }

  async notifyAntigravity({
    title = 'TunLink Local AI Report',
    message = '',
    conversationId = '',
    mode = 'auto',
    model = '',
    metadata = {}
  } = {}) {
    const cleanMsg = String(message || '').trim();
    const cleanTitle = String(title || 'TunLink Local AI Report').trim().slice(0, 120);
    if (!cleanMsg) {
      return { ok: false, error: 'Thiếu nội dung thông báo gửi về Antigravity.' };
    }

    const eff = this._resolveEffectiveSession();
    const targetConvId = String(conversationId || eff.conversationId || '').trim();
    const targetModel = String(model || eff.defaultModel || 'flash').trim() || 'flash';
    const env = {
      ...process.env,
      ...(eff.lsAddress ? { ANTIGRAVITY_LS_ADDRESS: eff.lsAddress } : {}),
      ...(eff.csrfToken ? { ANTIGRAVITY_CSRF_TOKEN: eff.csrfToken } : {}),
      ...(eff.projectId ? { ANTIGRAVITY_PROJECT_ID: eff.projectId } : {})
    };

    const metaLine = metadata && Object.keys(metadata).length > 0
      ? `\n\nMetadata: ${JSON.stringify(metadata).slice(0, 600)}`
      : '';
    const formattedBody = `[TunLink Local AI Callback] ${cleanTitle}\n\n${cleanMsg}${metaLine}`;

    // Strategy 1: agentapi send-message into existing conversation (up to 2 attempts)
    if (targetConvId && eff.agentapiExe && mode !== 'new-conversation') {
      let lastErrMsg = '';
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const { stdout, stderr } = await this._execFileFn(
            eff.agentapiExe,
            buildAgentApiArgs(eff.agentapiExe, ['send-message', `--title=${cleanTitle}`, targetConvId, formattedBody]),
            { timeout: 20000, env }
          );
          const rec = this._recordCallback({
            id: `cb-${crypto.randomBytes(5).toString('hex')}`,
            ok: true,
            method: 'agentapi:send-message',
            title: cleanTitle,
            conversationId: targetConvId,
            attempts: attempt,
            preview: cleanMsg.slice(0, 200),
            output: `${stdout || ''}${stderr || ''}`.trim().slice(0, 300),
            at: new Date().toISOString()
          });
          console.log(`[AntigravityBridge] callback OK (${rec.id}, attempt=${attempt}) -> ${cleanTitle}`);
          return { ok: true, callback: rec };
        } catch (err) {
          lastErrMsg = String(err?.stderr || err?.message || 'agentapi send-message failed').slice(0, 300);
          console.warn(`[AntigravityBridge] agentapi send-message attempt ${attempt}/2 failed for "${cleanTitle}": ${lastErrMsg}`);
          if (attempt === 1 && this._retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this._retryDelayMs));
          }
        }
      }
      // Fall through to CreateConversation if available
      if (!(eff.lsAddress && eff.csrfToken)) {
        const rec = this._recordCallback({
          id: `cb-${crypto.randomBytes(5).toString('hex')}`,
          ok: false,
          method: 'agentapi:send-message',
          title: cleanTitle,
          conversationId: targetConvId,
          attempts: 2,
          error: lastErrMsg,
          at: new Date().toISOString()
        });
        return { ok: false, error: rec.error, callback: rec };
      }
    }

    // Strategy 2: Connect HTTP+JSON ConversationService/CreateConversation
    if (eff.lsAddress && eff.csrfToken) {
      try {
        const endpoint = `http://${eff.lsAddress}/product.v1.ConversationService/CreateConversation`;
        const payload = {
          title: cleanTitle,
          model: targetModel,
          tags: ['tunlink-local-ai-callback'],
          prompt: [{ text: formattedBody }]
        };
        if (eff.projectId) payload.projectId = eff.projectId;
        const res = await this._fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': eff.csrfToken
          },
          body: JSON.stringify(payload)
        });
        const data = res.ok ? await res.json().catch(() => null) : null;
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const newConvId = data?.conversation?.id || '';
        const rec = this._recordCallback({
          id: `cb-${crypto.randomBytes(5).toString('hex')}`,
          ok: true,
          method: 'http:CreateConversation',
          title: cleanTitle,
          conversationId: newConvId,
          preview: cleanMsg.slice(0, 200),
          at: new Date().toISOString()
        });
        return { ok: true, callback: rec };
      } catch (err) {
        const rec = this._recordCallback({
          id: `cb-${crypto.randomBytes(5).toString('hex')}`,
          ok: false,
          method: 'http:CreateConversation',
          title: cleanTitle,
          conversationId: targetConvId,
          error: String(err?.message || 'HTTP CreateConversation failed').slice(0, 300),
          at: new Date().toISOString()
        });
        return { ok: false, error: rec.error, callback: rec };
      }
    }

    // Strategy 3: agentapi new-conversation
    if (eff.agentapiExe) {
      try {
        const { stdout, stderr } = await this._execFileFn(
          eff.agentapiExe,
          buildAgentApiArgs(eff.agentapiExe, ['new-conversation', `--model=${targetModel}`, `--title=${cleanTitle}`, formattedBody]),
          { timeout: 15000, env }
        );
        const rec = this._recordCallback({
          id: `cb-${crypto.randomBytes(5).toString('hex')}`,
          ok: true,
          method: 'agentapi:new-conversation',
          title: cleanTitle,
          conversationId: '',
          preview: cleanMsg.slice(0, 200),
          output: `${stdout || ''}${stderr || ''}`.trim().slice(0, 300),
          at: new Date().toISOString()
        });
        return { ok: true, callback: rec };
      } catch (err) {
        const rec = this._recordCallback({
          id: `cb-${crypto.randomBytes(5).toString('hex')}`,
          ok: false,
          method: 'agentapi:new-conversation',
          title: cleanTitle,
          error: String(err?.stderr || err?.message || 'agentapi new-conversation failed').slice(0, 300),
          at: new Date().toISOString()
        });
        return { ok: false, error: rec.error, callback: rec };
      }
    }

    const rec = this._recordCallback({
      id: `cb-${crypto.randomBytes(5).toString('hex')}`,
      ok: false,
      method: 'unconfigured',
      title: cleanTitle,
      conversationId: targetConvId,
      error: 'Chưa cấu hình phiên Antigravity. Gọi POST /api/antigravity/register với conversationId / lsAddress / csrfToken hoặc đảm bảo agentapi tồn tại.',
      at: new Date().toISOString()
    });
    return { ok: false, error: rec.error, callback: rec };
  }

  _executeTask(task, runTaskFn, { timeoutMs = this._taskTimeoutMs } = {}) {
    this._activeTaskIds.add(task.id);
    const ms = Math.max(0, Number(timeoutMs) || 0);
    let timer = null;
    const runPromise = ms > 0
      ? Promise.race([
          Promise.resolve().then(() => runTaskFn()),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const e = new Error(`Tác vụ quá hạn sau ${Math.max(1, Math.round(ms / 1000))}s.`);
              e.code = 'AGY_TASK_TIMEOUT';
              reject(e);
            }, ms);
            if (typeof timer.unref === 'function') timer.unref();
          })
        ])
      : Promise.resolve().then(() => runTaskFn());

    runPromise
      .then(async (res) => {
        if (task.status !== 'running') return;
        const ok = res?.ok !== false;
        let replyText = '';
        if (Array.isArray(res?.results)) {
          const lines = res.results.map((r, i) => {
            const name = r?.node_name || r?.nodeName || r?.node_id || `worker-${i + 1}`;
            const mod = r?.model || '';
            const st = r?.ok !== false ? 'OK' : 'ERR';
            const dur = r?.duration_ms ? `${r.duration_ms}ms` : '';
            const fb = r?.failoverFrom ? ` 🔁fb:${r.failoverFrom}` : '';
            const body = String(r?.reply || r?.error || '').trim().slice(0, 1200);
            return `### [${st}] ${r?.title || r?.subtask_id || `part-${i + 1}`} — ${name} (${mod} ${dur}${fb})\n${body}`;
          });
          replyText = `Swarm fan-out: ${res.succeededCount ?? res.results.filter((x) => x?.ok !== false).length}/${res.subtaskCount ?? res.results.length} OK (${res.total_duration_ms || 0}ms, ${res.total_tokens || 0} local tokens)\n\n${lines.join('\n\n')}`;
        } else {
          replyText = String(res?.reply || res?.summary || res?.error || JSON.stringify(res || {})).trim();
        }
        task.status = ok ? 'done' : 'error';
        task.replyPreview = replyText.slice(0, 1200);
        task.error = ok ? '' : String(res?.error || 'Local AI task failed');
        task.finishedAt = new Date().toISOString();

        const msgParts = [
          `Task **${task.title}** (${task.id}) đã ${ok ? 'HOÀN TẤT' : 'GẶP LỖI'}.`,
          Array.isArray(res?.results)
            ? `Mode: Swarm Fan-Out (${res.results.length} subtasks)`
            : `Node: ${res?.nodeName || task.targetNodeId || 'auto'} | Model: ${res?.model || task.model || 'auto'}`,
          `Kết quả:\n${replyText.slice(0, 4200)}`
        ];
        if (task.nextActionHint) {
          msgParts.push(`Bước tiếp theo đề xuất cho Antigravity: ${task.nextActionHint}`);
        }
        const cb = await this.notifyAntigravity({
          title: `${ok ? '✅' : '⚠️'} ${task.title}`,
          message: msgParts.join('\n\n'),
          conversationId: task.conversationId,
          metadata: { taskId: task.id, status: task.status, nodeId: res?.nodeId || task.targetNodeId, model: res?.model || task.model }
        });
        task.callbackResult = cb;
        this._save();
      })
      .catch(async (err) => {
        if (task.status !== 'running') return;
        const isTimeout = err?.code === 'AGY_TASK_TIMEOUT';
        task.status = isTimeout ? 'timeout' : 'error';
        task.error = String(err?.message || 'Task execution error');
        task.finishedAt = new Date().toISOString();
        const cb = await this.notifyAntigravity({
          title: `${isTimeout ? '⏰ Timeout:' : '❌'} ${task.title}`,
          message: `Task **${task.title}** (${task.id}) ${isTimeout ? 'quá hạn' : 'gặp lỗi'}: ${task.error}${task.nextActionHint ? `\n\nGợi ý tiếp tục: ${task.nextActionHint}` : ''}`,
          conversationId: task.conversationId,
          metadata: { taskId: task.id, status: task.status }
        });
        task.callbackResult = cb;
        this._save();
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
        if (this._activeTaskIds.delete(task.id)) {
          try {
            this._onTaskSettled?.(task);
          } catch {}
        }
      });
  }

  dispatchAsyncTask({
    taskTitle = 'Local AI Task',
    prompt = '',
    targetNodeId = '',
    model = '',
    conversationId = '',
    nextActionHint = '',
    resumeSpec = null,
    timeoutMs = undefined,
    runTaskFn = null
  } = {}) {
    if (typeof runTaskFn !== 'function') {
      throw new Error('Thiếu runTaskFn để chạy tác vụ Local AI bất đồng bộ.');
    }
    const taskId = `agytask-${crypto.randomBytes(5).toString('hex')}`;
    const cleanResumeSpec = resumeSpec && typeof resumeSpec === 'object' ? { ...resumeSpec } : null;
    const task = {
      id: taskId,
      title: String(taskTitle || 'Local AI Task').trim().slice(0, 120),
      prompt: String(prompt || '').slice(0, 600),
      targetNodeId: String(targetNodeId || ''),
      model: String(model || ''),
      conversationId: String(conversationId || this._resolveEffectiveSession().conversationId || ''),
      nextActionHint: String(nextActionHint || '').slice(0, 400),
      status: 'running',
      replyPreview: '',
      error: '',
      callbackResult: null,
      resumeSpec: cleanResumeSpec,
      resumeAttempts: 0,
      createdAt: new Date().toISOString(),
      finishedAt: null
    };
    this.state.tasks.unshift(task);
    if (this.state.tasks.length > this.maxHistory) {
      this.state.tasks.length = this.maxHistory;
    }
    this._save();
    this._executeTask(task, runTaskFn, { timeoutMs: timeoutMs !== undefined ? timeoutMs : this._taskTimeoutMs });

    return { ok: true, taskId, status: 'queued', task };
  }

  async checkStalledTasks({ staleAfterMs = 8 * 60_000, nowMs = Date.now() } = {}) {
    const threshold = Math.max(1, Number(staleAfterMs) || 8 * 60_000);
    const stalled = this.state.tasks.filter((t) => {
      if (!t || t.status !== 'running') return false;
      const refMs = Date.parse(t.resumedAt || t.createdAt);
      if (!Number.isFinite(refMs)) return false;
      return (nowMs - refMs) >= threshold;
    });
    let stalledCount = 0;
    for (const task of stalled) {
      task.status = 'stalled';
      task.error = `Tác vụ treo quá ${Math.max(1, Math.round(threshold / 60000))} phút không phản hồi.`;
      task.finishedAt = new Date(nowMs).toISOString();
      this._activeTaskIds.delete(task.id);
      this._save();
      const cb = await this.notifyAntigravity({
        title: `⏰ Stalled: ${task.title}`,
        message: `Task **${task.title}** (${task.id}) ${task.error}${task.nextActionHint ? `\n\nGợi ý tiếp tục: ${task.nextActionHint}` : ''}`,
        conversationId: task.conversationId,
        metadata: { taskId: task.id, status: 'stalled' }
      });
      task.callbackResult = cb;
      this._save();
      try {
        this._onTaskSettled?.(task);
      } catch {}
      stalledCount += 1;
      console.warn(`[AntigravityBridge] Marked stalled task ${task.id} and notified Antigravity (cb.ok=${cb?.ok})`);
    }
    return { ok: true, stalledCount };
  }

  startWatchdog({ intervalMs = 60_000, staleAfterMs = 8 * 60_000 } = {}) {
    this.stopWatchdog();
    const every = Math.max(5000, Number(intervalMs) || 60_000);
    this._watchdogTimer = setInterval(() => {
      this.checkStalledTasks({ staleAfterMs }).catch(() => {});
    }, every);
    if (typeof this._watchdogTimer.unref === 'function') {
      this._watchdogTimer.unref();
    }
    return true;
  }

  stopWatchdog() {
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
  }

  async recoverInterruptedTasks({ runSwarmFn = null, runAskFn = null, maxResumeAttempts = 1 } = {}) {
    const orphans = this.state.tasks.filter((t) => t && t.status === 'running' && !this._activeTaskIds.has(t.id));
    let resumed = 0;
    let notifiedInterrupted = 0;

    for (const task of orphans) {
      const spec = task.resumeSpec && typeof task.resumeSpec === 'object' ? task.resumeSpec : null;
      const attempts = Number(task.resumeAttempts) || 0;
      if (spec?.kind === 'swarm' && typeof runSwarmFn === 'function' && attempts < maxResumeAttempts) {
        task.resumeAttempts = attempts + 1;
        task.resumedAt = new Date().toISOString();
        this._save();
        this._executeTask(task, () => runSwarmFn(spec, task));
        resumed += 1;
        console.log(`[AntigravityBridge] Auto-resuming interrupted swarm task ${task.id} (${task.title})`);
        continue;
      }
      if (spec?.kind === 'ask' && typeof runAskFn === 'function' && attempts < maxResumeAttempts) {
        task.resumeAttempts = attempts + 1;
        task.resumedAt = new Date().toISOString();
        this._save();
        this._executeTask(task, () => runAskFn(spec, task));
        resumed += 1;
        console.log(`[AntigravityBridge] Auto-resuming interrupted ask task ${task.id} (${task.title})`);
        continue;
      }
      task.status = 'interrupted';
      task.error = 'Tác vụ bị ngắt do TunLink khởi động lại giữa chừng trước khi gửi callback.';
      task.finishedAt = new Date().toISOString();
      this._save();
      let cb;
      try {
        cb = await this.notifyAntigravity({
          title: `⚠️ Interrupted: ${task.title}`,
          message: `Task **${task.title}** (${task.id}) bị ngắt do TunLink khởi động lại trước khi hoàn tất/gửi callback.${task.nextActionHint ? `\n\nGợi ý tiếp tục: ${task.nextActionHint}` : ''}`,
          conversationId: task.conversationId,
          metadata: { taskId: task.id, status: 'interrupted' }
        });
      } catch (err) {
        cb = { ok: false, error: String(err?.message || err) };
      }
      task.callbackResult = cb;
      this._save();
      notifiedInterrupted += 1;
      console.warn(`[AntigravityBridge] Marked interrupted task ${task.id} and notified Antigravity (cb.ok=${cb?.ok})`);
    }

    return { ok: true, checked: orphans.length, resumed, notifiedInterrupted };
  }
}
