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
    fetchFn = null
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'antigravity-bridge.json');
    this.maxHistory = Math.max(10, Number(maxHistory) || 60);
    this._execFileFn = typeof execFileFn === 'function' ? execFileFn : execFileAsync;
    this._fetchFn = typeof fetchFn === 'function' ? fetchFn : fetch;
    this.state = this._load();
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

    // Strategy 1: agentapi send-message into existing conversation
    if (targetConvId && eff.agentapiExe && mode !== 'new-conversation') {
      try {
        const { stdout, stderr } = await this._execFileFn(
          eff.agentapiExe,
          buildAgentApiArgs(eff.agentapiExe, ['send-message', `--title=${cleanTitle}`, targetConvId, formattedBody]),
          { timeout: 15000, env }
        );
        const rec = this._recordCallback({
          id: `cb-${crypto.randomBytes(5).toString('hex')}`,
          ok: true,
          method: 'agentapi:send-message',
          title: cleanTitle,
          conversationId: targetConvId,
          preview: cleanMsg.slice(0, 200),
          output: `${stdout || ''}${stderr || ''}`.trim().slice(0, 300),
          at: new Date().toISOString()
        });
        return { ok: true, callback: rec };
      } catch (err) {
        const errMsg = err?.stderr || err?.message || 'agentapi send-message failed';
        // Fall through to CreateConversation if available
        if (!(eff.lsAddress && eff.csrfToken)) {
          const rec = this._recordCallback({
            id: `cb-${crypto.randomBytes(5).toString('hex')}`,
            ok: false,
            method: 'agentapi:send-message',
            title: cleanTitle,
            conversationId: targetConvId,
            error: String(errMsg).slice(0, 300),
            at: new Date().toISOString()
          });
          return { ok: false, error: rec.error, callback: rec };
        }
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

  dispatchAsyncTask({
    taskTitle = 'Local AI Task',
    prompt = '',
    targetNodeId = '',
    model = '',
    conversationId = '',
    nextActionHint = '',
    runTaskFn = null
  } = {}) {
    if (typeof runTaskFn !== 'function') {
      throw new Error('Thiếu runTaskFn để chạy tác vụ Local AI bất đồng bộ.');
    }
    const taskId = `agytask-${crypto.randomBytes(5).toString('hex')}`;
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
      createdAt: new Date().toISOString(),
      finishedAt: null
    };
    this.state.tasks.unshift(task);
    if (this.state.tasks.length > this.maxHistory) {
      this.state.tasks.length = this.maxHistory;
    }
    this._save();

    Promise.resolve()
      .then(() => runTaskFn())
      .then(async (res) => {
        const ok = res?.ok !== false;
        let replyText = '';
        if (Array.isArray(res?.results)) {
          const lines = res.results.map((r, i) => {
            const name = r?.node_name || r?.nodeName || r?.node_id || `worker-${i + 1}`;
            const mod = r?.model || '';
            const st = r?.ok !== false ? 'OK' : 'ERR';
            const ms = r?.duration_ms ? `${r.duration_ms}ms` : '';
            const body = String(r?.reply || r?.error || '').trim().slice(0, 700);
            return `### [${st}] ${r?.title || r?.subtask_id || `part-${i + 1}`} — ${name} (${mod} ${ms})\n${body}`;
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
          `Kết quả:\n${replyText.slice(0, 2600)}`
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
        task.status = 'error';
        task.error = String(err?.message || 'Task execution error');
        task.finishedAt = new Date().toISOString();
        const cb = await this.notifyAntigravity({
          title: `❌ ${task.title}`,
          message: `Task **${task.title}** (${task.id}) gặp lỗi: ${task.error}${task.nextActionHint ? `\n\nGợi ý tiếp tục: ${task.nextActionHint}` : ''}`,
          conversationId: task.conversationId,
          metadata: { taskId: task.id, status: 'error' }
        });
        task.callbackResult = cb;
        this._save();
      });

    return { ok: true, taskId, status: 'queued', task };
  }
}
