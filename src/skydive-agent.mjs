import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  captureScreenJpeg,
  sendRemoteInput,
  getActiveDesktopWindow,
  listDesktopWindows,
  focusDesktopWindow,
  openUrlOnMachine,
  getClipboardText,
  setClipboardText
} from './control.mjs';
import { detectSecurityChallenge } from './browser-agent.mjs';

export const SKYDIVE_VALID_ACTIONS = new Set([
  'click',
  'double_click',
  'right_click',
  'type',
  'key',
  'scroll',
  'focus_window',
  'open_url',
  'wait',
  'done',
  'ask_user'
]);

const DESTRUCTIVE_TEXT_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f?\s+\/(?:\s|$|\*)/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bformat\s+[a-z]:/i,
  /\b(?:shutdown|reboot|poweroff|halt|init\s+0)\b/i
];

const SENSITIVE_HOTKEYS = new Set([
  'alt+f4',
  'ctrl+alt+del',
  'ctrl+alt+delete',
  'super+l',
  'cmd+q',
  'ctrl+shift+q'
]);

const SENSITIVE_WINDOW_RE = /\b(?:password|passwd|payment|checkout|credit card|bank|billing|stripe|paypal|thanh toán|mật khẩu|ngân hàng|2fa|otp)\b/i;

export function parseSkyDiveAction(rawReply = '') {
  const raw = String(rawReply || '').trim();
  if (!raw) {
    return { thought: '', action: 'ask_user', summary: 'Model trả về phản hồi rỗng.' };
  }
  const fenced = raw.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const objMatch = candidate.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try {
      const parsed = JSON.parse(objMatch[0]);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { thought: '', action: 'ask_user', summary: 'Model trả về JSON không phải object hợp lệ.' };
      }
      const action = String(parsed.action || 'ask_user').trim().toLowerCase();
      if (SKYDIVE_VALID_ACTIONS.has(action)) {
        return {
          thought: String(parsed.thought || '').slice(0, 400),
          action,
          nx: parsed.nx !== undefined ? Math.max(0, Math.min(1, Number(parsed.nx) || 0)) : null,
          ny: parsed.ny !== undefined ? Math.max(0, Math.min(1, Number(parsed.ny) || 0)) : null,
          text: parsed.text !== undefined ? String(parsed.text) : '',
          key: parsed.key !== undefined ? String(parsed.key).trim().toLowerCase() : '',
          deltaY: parsed.deltaY !== undefined ? Number(parsed.deltaY) || 0 : 0,
          query: parsed.query !== undefined ? String(parsed.query).trim() : '',
          url: parsed.url !== undefined ? String(parsed.url).trim() : '',
          ms: parsed.ms !== undefined ? Math.max(100, Math.min(10000, Number(parsed.ms) || 500)) : 500,
          summary: parsed.summary !== undefined ? String(parsed.summary).slice(0, 500) : ''
        };
      }
    } catch {}
  }
  return {
    thought: raw.slice(0, 300),
    action: 'ask_user',
    summary: raw.slice(0, 400)
  };
}

export function assessSkyDiveActionRisk(spec = {}, windowInfo = null) {
  const act = String(spec.action || '').toLowerCase();
  const winTitle = String(windowInfo?.title || '');
  const winUrl = String(windowInfo?.url || '');
  const combinedWin = `${winTitle} ${winUrl}`;

  if (act === 'done' || act === 'wait' || act === 'ask_user') {
    return { risk: 'low', blocked: false, requiresApproval: false, reason: '' };
  }

  const challenge = detectSecurityChallenge(combinedWin, winUrl);
  if (challenge.blocked) {
    return {
      risk: 'high',
      blocked: true,
      requiresApproval: true,
      reason: `Phát hiện CAPTCHA/xác minh bảo mật (${challenge.reason}). Hãy tự hoàn thành xác minh trên máy.`
    };
  }

  if (act === 'type' && spec.text) {
    if (DESTRUCTIVE_TEXT_PATTERNS.some((re) => re.test(spec.text))) {
      return {
        risk: 'critical',
        blocked: true,
        requiresApproval: true,
        reason: 'Chặn nhập lệnh phá hủy hệ thống qua SkyDive.'
      };
    }
  }

  if (act === 'key' && spec.key && SENSITIVE_HOTKEYS.has(spec.key.replace(/\s+/g, ''))) {
    return {
      risk: 'high',
      blocked: false,
      requiresApproval: true,
      reason: `Phím tắt nhạy cảm "${spec.key}" cần người dùng duyệt trước khi chạy.`
    };
  }

  if ((act === 'click' || act === 'double_click' || act === 'type' || act === 'key') && SENSITIVE_WINDOW_RE.test(combinedWin)) {
    return {
      risk: 'high',
      blocked: false,
      requiresApproval: true,
      reason: `Cửa sổ hiện tại có dấu hiệu nhạy cảm (mật khẩu/thanh toán/OTP): "${winTitle.slice(0, 80)}".`
    };
  }

  if (act === 'open_url' && spec.url && !/^https?:\/\//i.test(spec.url)) {
    return {
      risk: 'high',
      blocked: true,
      requiresApproval: true,
      reason: 'Chỉ cho phép mở URL http:// hoặc https://.'
    };
  }

  return { risk: 'low', blocked: false, requiresApproval: false, reason: '' };
}

export class SkyDiveAgentManager {
  constructor({
    dataDir = DATA_DIR,
    maxSessions = 40,
    osOps = null
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'skydive-sessions.json');
    this.maxSessions = Math.max(10, Number(maxSessions) || 40);
    this.sessions = new Map();
    this.frames = new Map(); // sessionId -> { base64, mimeType, at }
    this.approvalWaiters = new Map(); // sessionId -> resolve(bool)
    this.runningLoops = new Map();
    this.os = {
      captureScreenJpeg: osOps?.captureScreenJpeg || captureScreenJpeg,
      sendRemoteInput: osOps?.sendRemoteInput || sendRemoteInput,
      getActiveDesktopWindow: osOps?.getActiveDesktopWindow || getActiveDesktopWindow,
      listDesktopWindows: osOps?.listDesktopWindows || listDesktopWindows,
      focusDesktopWindow: osOps?.focusDesktopWindow || focusDesktopWindow,
      openUrlOnMachine: osOps?.openUrlOnMachine || openUrlOnMachine,
      getClipboardText: osOps?.getClipboardText || getClipboardText,
      setClipboardText: osOps?.setClipboardText || setClipboardText
    };
    this._loadHistory();
  }

  _loadHistory() {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      for (const s of Array.isArray(parsed?.sessions) ? parsed.sessions.slice(0, this.maxSessions) : []) {
        if (s && s.id) {
          if (s.status === 'running' || s.status === 'awaiting_approval') s.status = 'stopped';
          this.sessions.set(s.id, s);
        }
      }
    } catch {}
  }

  _saveHistory() {
    try {
      const list = Array.from(this.sessions.values()).slice(0, this.maxSessions);
      atomicWriteFileSync(this.storePath, JSON.stringify({ sessions: list }, null, 2), 'utf8');
    } catch {}
  }

  getStatus() {
    const all = Array.from(this.sessions.values());
    const active = all.filter((s) => s.status === 'running' || s.status === 'awaiting_approval');
    return {
      ok: true,
      engine: 'tunlink-skydive',
      activeCount: active.length,
      activeSessionId: active[0]?.id || '',
      totalSessions: all.length,
      sessions: all.slice(0, 15).map((s) => this._summarizeSession(s))
    };
  }

  _summarizeSession(s) {
    return {
      id: s.id,
      goal: s.goal,
      status: s.status,
      dryRun: s.dryRun,
      requireApproval: s.requireApproval,
      maxSteps: s.maxSteps,
      currentStep: s.steps?.length || 0,
      pendingAction: s.pendingAction || null,
      interruptQueue: s.interruptQueue || [],
      summary: s.summary || '',
      error: s.error || '',
      startedAt: s.startedAt,
      finishedAt: s.finishedAt || null,
      steps: s.steps || []
    };
  }

  getSession(sessionId) {
    const s = this.sessions.get(String(sessionId || '').trim());
    return s ? this._summarizeSession(s) : null;
  }

  listSessions(limit = 20) {
    const cap = Math.max(1, Math.min(50, Number(limit) || 20));
    return Array.from(this.sessions.values())
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      .slice(0, cap)
      .map((s) => this._summarizeSession(s));
  }

  getLatestFrame(sessionId = '') {
    const id = String(sessionId || '').trim();
    if (id && this.frames.has(id)) return this.frames.get(id);
    const first = Array.from(this.frames.values()).pop();
    return first || null;
  }

  async _perceive(sessionId) {
    const [activeWin, windows, frame] = await Promise.all([
      this.os.getActiveDesktopWindow().catch(() => null),
      this.os.listDesktopWindows(12).catch(() => []),
      this.os.captureScreenJpeg({ quality: 55, maxWidth: 1024 }).catch(() => null)
    ]);
    if (frame?.buffer && Buffer.isBuffer(frame.buffer)) {
      this.frames.set(sessionId, {
        base64: frame.buffer.toString('base64'),
        mimeType: 'image/jpeg',
        width: frame.width || 0,
        height: frame.height || 0,
        at: new Date().toISOString()
      });
    }
    return {
      activeWindow: activeWin || { title: '', app: '' },
      windows: Array.isArray(windows) ? windows : [],
      hasFrame: Boolean(frame?.buffer)
    };
  }

  async _executeOsAction(spec) {
    const act = spec.action;
    if (act === 'click' || act === 'double_click' || act === 'right_click') {
      const btn = act === 'right_click' ? 'right' : 'left';
      const clickCount = act === 'double_click' ? 2 : 1;
      await this.os.sendRemoteInput({
        cmd: 'click',
        nx: spec.nx ?? 0.5,
        ny: spec.ny ?? 0.5,
        button: btn,
        clickCount
      });
      return `${act} (${(spec.nx ?? 0.5).toFixed(3)}, ${(spec.ny ?? 0.5).toFixed(3)})`;
    }
    if (act === 'type') {
      await this.os.sendRemoteInput({ cmd: 'text', text: spec.text || '' });
      return `typed ${String(spec.text || '').length} chars`;
    }
    if (act === 'key') {
      await this.os.sendRemoteInput({ cmd: 'key', key: spec.key || 'enter' });
      return `key ${spec.key}`;
    }
    if (act === 'scroll') {
      await this.os.sendRemoteInput({ cmd: 'scroll', deltaY: spec.deltaY || 300 });
      return `scroll ${spec.deltaY || 300}`;
    }
    if (act === 'focus_window') {
      await this.os.focusDesktopWindow(spec.query || '');
      return `focus_window "${spec.query}"`;
    }
    if (act === 'open_url') {
      await this.os.openUrlOnMachine(spec.url || '');
      return `open_url ${spec.url}`;
    }
    if (act === 'wait') {
      await new Promise((r) => setTimeout(r, Math.min(2000, spec.ms || 500)));
      return `wait ${spec.ms || 500}ms`;
    }
    return act;
  }

  _buildPlannerPrompt(session, perception) {
    const history = (session.steps || []).slice(-6).map((st, idx) =>
      `#${idx + 1}: ${st.action?.action} -> ${st.result || st.status}`
    ).join('\n') || '(chưa có bước nào)';
    const interrupts = (session.interruptQueue || []).length > 0
      ? `\nCHỈ DẪN BỔ SUNG MỚI TỪ NGƯỜI DÙNG (ƯU TIÊN CAO): ${session.interruptQueue.join(' | ')}`
      : '';
    const winList = (perception.windows || []).slice(0, 8).map((w) => w.title || w.name || JSON.stringify(w)).join(' | ');
    return [
      `Mục tiêu SkyDive: ${session.goal}${interrupts}`,
      `Cửa sổ đang active: ${perception.activeWindow?.title || '(unknown)'}`,
      `Các cửa sổ đang mở: ${winList || '(none)'}`,
      `Lịch sử gần nhất:\n${history}`,
      'Trả về DUY NHẤT 1 JSON object hợp lệ với cấu trúc:',
      '{"thought":"...","action":"click|double_click|right_click|type|key|scroll|focus_window|open_url|wait|done|ask_user","nx":0.5,"ny":0.5,"text":"","key":"","deltaY":0,"query":"","url":"","summary":""}'
    ].join('\n');
  }

  startSession({
    goal = '',
    nodeId = '',
    model = '',
    maxSteps = 8,
    dryRun = true,
    requireApproval = false,
    callAiFn = null,
    awaitCompletion = false
  } = {}) {
    const cleanGoal = String(goal || '').trim();
    if (!cleanGoal) throw new Error('Thiếu mục tiêu (goal) cho SkyDive.');
    if (typeof callAiFn !== 'function') throw new Error('Thiếu callAiFn để lập kế hoạch hành động SkyDive.');

    const id = `sky-${crypto.randomBytes(5).toString('hex')}`;
    const session = {
      id,
      goal: cleanGoal.slice(0, 600),
      nodeId: String(nodeId || ''),
      model: String(model || ''),
      maxSteps: Math.max(1, Math.min(25, Number(maxSteps) || 8)),
      dryRun: Boolean(dryRun),
      requireApproval: Boolean(requireApproval),
      status: 'running',
      pendingAction: null,
      interruptQueue: [],
      steps: [],
      summary: '',
      error: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      stopRequested: false
    };

    this.sessions.set(id, session);
    if (this.sessions.size > this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }

    const loopPromise = this._runLoop(session, callAiFn);
    this.runningLoops.set(id, loopPromise);
    loopPromise.finally(() => {
      this.runningLoops.delete(id);
      this._saveHistory();
    });

    if (awaitCompletion) {
      return loopPromise.then(() => this._summarizeSession(session));
    }
    return this._summarizeSession(session);
  }

  async _waitForApproval(sessionId) {
    return await new Promise((resolve) => {
      this.approvalWaiters.set(sessionId, resolve);
    });
  }

  async _runLoop(session, callAiFn) {
    try {
      for (let i = 0; i < session.maxSteps; i += 1) {
        if (session.stopRequested) {
          session.status = 'stopped';
          session.summary = session.summary || 'Đã dừng theo yêu cầu người dùng.';
          break;
        }

        const perception = await this._perceive(session.id);
        const prompt = this._buildPlannerPrompt(session, perception);
        const aiRes = await callAiFn({
          product: 'admin',
          nodeId: session.nodeId,
          model: session.model,
          systemPrompt: 'Bạn là SkyDive — trợ lý điều khiển máy tính real-time của TunLink. Luôn trả về duy nhất 1 JSON object hành động an toàn.',
          prompt
        });

        if (session.stopRequested) {
          session.status = 'stopped';
          break;
        }

        const spec = parseSkyDiveAction(aiRes?.reply || aiRes || '');
        const risk = assessSkyDiveActionRisk(spec, perception.activeWindow);

        const stepRecord = {
          index: i + 1,
          action: spec,
          risk,
          windowTitle: perception.activeWindow?.title || '',
          status: 'planned',
          result: '',
          at: new Date().toISOString()
        };

        if (spec.action === 'done') {
          stepRecord.status = 'done';
          stepRecord.result = spec.summary || 'Hoàn thành mục tiêu.';
          session.steps.push(stepRecord);
          session.status = 'done';
          session.summary = stepRecord.result;
          break;
        }

        if (spec.action === 'ask_user') {
          stepRecord.status = 'awaiting_user';
          stepRecord.result = spec.summary || 'Cần người dùng làm rõ bước tiếp theo.';
          session.steps.push(stepRecord);
          session.status = 'done';
          session.summary = stepRecord.result;
          break;
        }

        if (risk.blocked) {
          stepRecord.status = 'blocked';
          stepRecord.result = risk.reason;
          session.steps.push(stepRecord);
          session.status = 'blocked';
          session.summary = risk.reason;
          break;
        }

        if (session.dryRun) {
          stepRecord.status = 'dry-run';
          stepRecord.result = `[DRY-RUN] Dự định: ${spec.action} ${spec.text || spec.key || spec.query || spec.url || ''}`.trim();
          session.steps.push(stepRecord);
          continue;
        }

        if (session.requireApproval || risk.requiresApproval) {
          session.status = 'awaiting_approval';
          session.pendingAction = { index: i + 1, spec, risk };
          session.steps.push(stepRecord);
          const approved = await this._waitForApproval(session.id);
          session.pendingAction = null;
          if (session.stopRequested) {
            session.status = 'stopped';
            stepRecord.status = 'stopped';
            break;
          }
          if (!approved) {
            stepRecord.status = 'rejected';
            stepRecord.result = 'Người dùng đã từ chối hành động này.';
            session.status = 'running';
            continue;
          }
          session.status = 'running';
        } else {
          session.steps.push(stepRecord);
        }

        const resultStr = await this._executeOsAction(spec);
        stepRecord.status = 'executed';
        stepRecord.result = resultStr;
      }

      if (session.status === 'running') {
        session.status = 'done';
        session.summary = session.summary || `Đã hoàn tất ${session.steps.length} bước (${session.dryRun ? 'Dry-Run' : 'Live'}).`;
      }
    } catch (err) {
      session.status = 'error';
      session.error = err?.message || 'SkyDive loop error';
    } finally {
      session.pendingAction = null;
      session.finishedAt = new Date().toISOString();
    }
  }

  interruptSession(sessionId, instruction = '') {
    const s = this.sessions.get(String(sessionId || '').trim());
    if (!s) return null;
    const clean = String(instruction || '').trim();
    if (clean) {
      s.interruptQueue.push(clean.slice(0, 400));
    }
    return this._summarizeSession(s);
  }

  approveStep(sessionId, approved = true) {
    const id = String(sessionId || '').trim();
    const s = this.sessions.get(id);
    if (!s) return null;
    const waiter = this.approvalWaiters.get(id);
    if (waiter) {
      this.approvalWaiters.delete(id);
      waiter(Boolean(approved));
    }
    return this._summarizeSession(s);
  }

  stopSession(sessionId) {
    const id = String(sessionId || '').trim();
    const s = this.sessions.get(id);
    if (!s) return null;
    s.stopRequested = true;
    const waiter = this.approvalWaiters.get(id);
    if (waiter) {
      this.approvalWaiters.delete(id);
      waiter(false);
    }
    if (s.status === 'running' || s.status === 'awaiting_approval') {
      s.status = 'stopped';
      s.finishedAt = new Date().toISOString();
    }
    return this._summarizeSession(s);
  }

  emergencyStopAll() {
    let stopped = 0;
    for (const s of this.sessions.values()) {
      if (s.status === 'running' || s.status === 'awaiting_approval') {
        this.stopSession(s.id);
        stopped += 1;
      }
    }
    return { ok: true, stopped };
  }
}
