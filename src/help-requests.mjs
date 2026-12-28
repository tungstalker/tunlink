import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { isDestructiveCommand } from './studio-products.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { redactArchText } from '../scripts/gen-arch-map.mjs';

const MAX_REQUESTS = 300;
const MAX_EXTERNAL_PROMPT_CHARS = 3000;

export const HELP_KINDS = Object.freeze({
  MANUAL_ACTION: 'manual_action',
  AI_ADVICE: 'ai_advice'
});

function nowIso() {
  return new Date().toISOString();
}

function clip(v, n) {
  return String(v ?? '').slice(0, n);
}

/**
 * Autonomous Escalation Gate:
 * Before creating an `ai_advice` request, Swarm MUST prove it already attempted:
 * 1) memory_lookup (MCP Memory + Local Memory + Project Context)
 * 2) repair_or_failover (self-heal loop / node failover / AI pool)
 * 3) web_research (browser-agent Internet lookup)
 * `manual_action` (2FA/CAPTCHA/login/secret) bypasses this gate because humans must act.
 */
export function evaluateAutonomousEscalationGate({
  kind = HELP_KINDS.MANUAL_ACTION,
  attemptedSteps = [],
  autonomousGate = {}
} = {}) {
  const normKind = String(kind || HELP_KINDS.MANUAL_ACTION).trim().toLowerCase();
  if (normKind !== HELP_KINDS.AI_ADVICE) {
    return { allowed: true, missingSteps: [] };
  }
  const g = autonomousGate && typeof autonomousGate === 'object' ? autonomousGate : {};
  const stepsText = (Array.isArray(attemptedSteps) ? attemptedSteps : []).map((s) => String(s || '')).join('\n');

  const checkedMemory = Boolean(g.checkedMemory) || /(mcp|memory|local\s*rag|project\s*context|bộ nhớ|ký ức|ngữ cảnh dự án)/i.test(stepsText);
  const triedRepairOrFailover = Boolean(g.triedRepairOrFailover) || /(repair|heal|retry|failover|khắc phục|thử lại|chuyển node|ai pool|node mạnh)/i.test(stepsText);
  const triedWebResearch = Boolean(g.triedWebResearch) || /(web|internet|browser|search|tra cứu|duckduckgo|tìm kiếm)/i.test(stepsText);

  const missingSteps = [];
  if (!checkedMemory) missingSteps.push('memory_lookup');
  if (!triedRepairOrFailover) missingSteps.push('repair_or_failover');
  if (!triedWebResearch) missingSteps.push('web_research');

  return { allowed: missingSteps.length === 0, missingSteps };
}

/**
 * Build a concise, redacted Markdown prompt (<= 3,000 chars) ready to paste into
 * Gemini / Claude / GPT. Accepts optional Ephemeral Arch Link URL at the bottom.
 */
export function buildExternalAiPrompt(item = {}, { archLinkUrl = '', rootDir = process.cwd(), extraSecrets = [] } = {}) {
  const goal = String(item.taskGoal || item.title || '').trim();
  const blocker = String(item.blockerError || item.detail || '').trim();
  const attempted = (Array.isArray(item.attemptedSteps) ? item.attemptedSteps : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .slice(0, 12);

  const cleanArchUrl = String(archLinkUrl || '').trim();
  const archSection = cleanArchUrl
    ? `\n\n## Sơ đồ kiến trúc TunLink (link tạm 10 phút)\n${cleanArchUrl}`
    : '';
  const directive = '\n\n## Cách phản hồi\nBạn có thể trả lời bằng **văn bản thuần** hoặc **prompt/kế hoạch thực thi từng bước**. TunLink Swarm sẽ đọc phản hồi của bạn và tự động thực hiện tiếp cho đến khi hoàn tất.';
  const tail = `${archSection}${directive}`;

  const bodyBudget = Math.max(400, MAX_EXTERNAL_PROMPT_CHARS - tail.length);
  const parts = [
    '# Yêu cầu hỗ trợ kỹ thuật từ TunLink Swarm',
    `## Mục tiêu gốc\n${clip(goal, 700)}`,
    attempted.length > 0
      ? `## Các bước Swarm đã tự thử\n${attempted.map((s, i) => `${i + 1}. ${clip(s, 220)}`).join('\n')}`
      : '## Các bước Swarm đã tự thử\n- (Chưa ghi nhận chi tiết)',
    `## Điểm nghẽn / Lỗi chính xác\n${clip(blocker, 1100)}`
  ];

  let redactedBody = redactArchText(parts.join('\n\n'), { rootDir, extraSecrets });
  if (redactedBody.length > bodyBudget) {
    redactedBody = `${redactedBody.slice(0, Math.max(100, bodyBudget - 3))}...`;
  }
  const combined = `${redactedBody}${tail}`;
  return combined.length <= MAX_EXTERNAL_PROMPT_CHARS
    ? combined
    : `${combined.slice(0, MAX_EXTERNAL_PROMPT_CHARS - tail.length - 3)}...${tail}`.slice(0, MAX_EXTERNAL_PROMPT_CHARS);
}

/**
 * "Cần người dùng hỗ trợ": AI/Swarm tạo yêu cầu cần làm tay (`manual_action`)
 * hoặc cần phương án kỹ thuật sau khi đã tự lực tối đa (`ai_advice`).
 * status: pending (đang cần hỗ trợ) | verifying | done (đã hoàn thành)
 */
export class HelpRequestManager {
  constructor({ dataDir, verifier = null, onResolved = null, memorySaver = null, resumer = null } = {}) {
    this.file = path.join(dataDir || '.', 'help-requests.json');
    this.verifier = verifier; // async (request, provided) => { ok, reason }
    this.onResolved = onResolved;
    this.memorySaver = memorySaver; // async ({ namespace, key, title, content, tags }) => any
    this.resumer = resumer; // async (request, { responseText }) => { resumedJobId, ... }
    this.items = [];
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.items = Array.isArray(raw?.items) ? raw.items : [];
    } catch {
      this.items = [];
    }
  }

  _save() {
    try {
      atomicWriteFileSync(this.file, JSON.stringify({ items: this.items.slice(0, MAX_REQUESTS) }, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {}
  }

  _publicView(it, { reveal = false } = {}) {
    const needs = (it.needs || []).map((n) => ({
      key: n.key,
      label: n.label,
      secret: Boolean(n.secret),
      hint: n.hint || '',
      provided: n.value !== undefined && n.value !== '',
      value: n.secret && !reveal ? '' : (n.value ?? '')
    }));
    const { needs: _n, ...rest } = it;
    return {
      ...rest,
      kind: it.kind || HELP_KINDS.MANUAL_ACTION,
      attemptedSteps: Array.isArray(it.attemptedSteps) ? it.attemptedSteps : [],
      externalAiPrompt: it.externalAiPrompt || buildExternalAiPrompt(it),
      needs
    };
  }

  counts() {
    const pending = this.items.filter((i) => i.status !== 'done').length;
    return { pending, done: this.items.length - pending, total: this.items.length };
  }

  list({ status = '', reveal = false } = {}) {
    const st = String(status || '').toLowerCase();
    return this.items
      .filter((i) => !st || (st === 'done' ? i.status === 'done' : i.status !== 'done'))
      .map((i) => this._publicView(i, { reveal }));
  }

  get(id, { reveal = false } = {}) {
    const it = this.items.find((x) => x.id === id);
    return it ? this._publicView(it, { reveal }) : null;
  }

  create({
    title,
    detail = '',
    kind = HELP_KINDS.MANUAL_ACTION,
    steps = [],
    attemptedSteps = [],
    autonomousGate = null,
    projectId = '',
    taskGoal = '',
    blockerError = '',
    needs = [],
    severity = 'normal',
    source = {},
    verifyCommand = '',
    verifyUrl = '',
    dedupeKey = ''
  } = {}) {
    const cleanTitle = clip(title, 200).trim();
    if (!cleanTitle) throw new Error('Thiếu tiêu đề yêu cầu hỗ trợ.');
    const normKind = String(kind || HELP_KINDS.MANUAL_ACTION).trim().toLowerCase() === HELP_KINDS.AI_ADVICE
      ? HELP_KINDS.AI_ADVICE
      : HELP_KINDS.MANUAL_ACTION;

    const cleanAttempted = (Array.isArray(attemptedSteps) ? attemptedSteps : [])
      .map((s) => clip(s, 400).trim())
      .filter(Boolean)
      .slice(0, 16);

    const gate = evaluateAutonomousEscalationGate({
      kind: normKind,
      attemptedSteps: cleanAttempted,
      autonomousGate
    });
    if (!gate.allowed) {
      const err = new Error(`Chưa đủ điều kiện leo thang ai_advice — thiếu bước tự lực: ${gate.missingSteps.join(', ')}`);
      err.code = 'AUTONOMOUS_GATE_UNMET';
      err.missingSteps = gate.missingSteps;
      throw err;
    }

    if (dedupeKey) {
      const dup = this.items.find((i) => i.dedupeKey === dedupeKey && i.status !== 'done');
      if (dup) return this._publicView(dup);
    }

    const it = {
      id: `help-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      dedupeKey: clip(dedupeKey, 200),
      kind: normKind,
      projectId: clip(projectId, 100),
      title: cleanTitle,
      taskGoal: clip(taskGoal || cleanTitle, 1500),
      blockerError: clip(blockerError || detail, 2000),
      detail: clip(detail, 4000),
      attemptedSteps: cleanAttempted,
      steps: (Array.isArray(steps) ? steps : []).map((s) => clip(s, 500)).filter(Boolean).slice(0, 20),
      needs: (Array.isArray(needs) ? needs : []).slice(0, 12).map((n, i) => ({
        key: clip(n?.key || `field${i + 1}`, 60),
        label: clip(n?.label || n?.key || `Thông tin ${i + 1}`, 160),
        secret: Boolean(n?.secret),
        hint: clip(n?.hint, 200),
        value: ''
      })),
      severity: ['low', 'normal', 'high'].includes(severity) ? severity : 'normal',
      source: {
        jobId: clip(source?.jobId, 80),
        subtaskId: clip(source?.subtaskId, 80),
        nodeName: clip(source?.nodeName, 80),
        engine: clip(source?.engine, 60),
        by: clip(source?.by || 'AI', 60)
      },
      verifyCommand: clip(verifyCommand, 500),
      verifyUrl: clip(verifyUrl, 500),
      status: 'pending',
      resolutionStatus: 'PENDING',
      userNote: '',
      responseText: '',
      respondedAt: '',
      resumedJobId: '',
      memorySaved: false,
      verification: null,
      attempts: 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: ''
    };
    it.externalAiPrompt = buildExternalAiPrompt(it);
    this.items.unshift(it);
    if (this.items.length > MAX_REQUESTS) this.items.length = MAX_REQUESTS;
    this._save();
    return this._publicView(it);
  }

  getCopyPrompt(id, { archLinkUrl = '', rootDir = process.cwd() } = {}) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error('Không tìm thấy yêu cầu.');
    return buildExternalAiPrompt(it, { archLinkUrl, rootDir });
  }

  provide(id, { values = {}, note = '' } = {}) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error('Không tìm thấy yêu cầu.');
    for (const n of it.needs) {
      if (Object.prototype.hasOwnProperty.call(values || {}, n.key)) {
        n.value = clip(values[n.key], 4000);
      }
    }
    if (note !== undefined) it.userNote = clip(note, 2000);
    it.updatedAt = nowIso();
    this._save();
    return this._publicView(it);
  }

  /** Internal (AI side): get provided values incl. secrets. */
  getProvidedForAi(id) {
    const it = this.items.find((x) => x.id === id);
    if (!it) return null;
    const values = {};
    for (const n of it.needs) values[n.key] = n.value || '';
    return { values, note: it.userNote };
  }

  async respond(id, { responseText = '', saveToMemory = true } = {}) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error('Không tìm thấy yêu cầu.');
    const cleanResponse = clip(String(responseText || '').trim(), 12000);
    if (!cleanResponse) throw new Error('Vui lòng dán câu trả lời hoặc prompt hướng dẫn trước khi gửi.');

    const ts = nowIso();
    it.responseText = cleanResponse;
    it.userNote = clip(cleanResponse, 2000);
    it.respondedAt = ts;
    it.status = 'done';
    it.resolutionStatus = 'RESOLVED';
    it.completedAt = ts;
    it.updatedAt = ts;
    it.verification = {
      ok: true,
      at: ts,
      reason: 'Đã nhận phản hồi từ người dùng / AI ngoài — đã kích hoạt Swarm chạy tiếp.'
    };

    let memorySaved = false;
    if (saveToMemory !== false && typeof this.memorySaver === 'function') {
      try {
        const ns = it.projectId ? `project/${it.projectId}` : 'shared/human-guidance';
        const key = `help-${it.id.replace(/[^a-z0-9_-]/gi, '-').toLowerCase()}`.slice(0, 60);
        const safeContent = redactArchText(
          `Yêu cầu: ${it.title}\nĐiểm nghẽn: ${clip(it.blockerError || it.detail, 400)}\nHướng dẫn giải quyết:\n${clip(cleanResponse, 2400)}`
        );
        await this.memorySaver({
          namespace: ns,
          key,
          title: clip(`Guidance: ${it.title}`, 140),
          content: safeContent,
          tags: ['human-guidance', 'help-response', it.kind || HELP_KINDS.MANUAL_ACTION]
        });
        memorySaved = true;
        it.memorySaved = true;
      } catch {
        memorySaved = false;
      }
    }

    let resumeResult = null;
    if (typeof this.resumer === 'function') {
      try {
        resumeResult = await this.resumer(this._publicView(it), { responseText: cleanResponse });
        if (resumeResult?.resumedJobId) {
          it.resumedJobId = clip(resumeResult.resumedJobId, 80);
        }
      } catch (err) {
        resumeResult = { ok: false, error: err?.message || String(err) };
      }
    }

    this._save();
    if (typeof this.onResolved === 'function') {
      try { this.onResolved(this._publicView(it)); } catch {}
    }

    return {
      item: this._publicView(it),
      memorySaved,
      resumedJobId: it.resumedJobId || '',
      resumeResult
    };
  }

  async complete(id) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error('Không tìm thấy yêu cầu.');
    if (it.status === 'done') return this._publicView(it);
    const missing = it.needs.filter((n) => !n.value);
    if (missing.length > 0) {
      it.verification = { ok: false, at: nowIso(), reason: `Chưa cung cấp: ${missing.map((m) => m.label).join(', ')}` };
      it.updatedAt = nowIso();
      this._save();
      return this._publicView(it);
    }
    it.status = 'verifying';
    it.attempts += 1;
    it.updatedAt = nowIso();
    this._save();
    let result;
    try {
      result = this.verifier
        ? await this.verifier(this._publicView(it, { reveal: false }), this.getProvidedForAi(id))
        : { ok: true, reason: 'Không có bộ kiểm tra — chấp nhận xác nhận của người dùng.' };
    } catch (err) {
      result = { ok: false, reason: `Lỗi khi xác thực: ${err?.message || err}` };
    }
    it.verification = { ok: Boolean(result?.ok), reason: clip(result?.reason, 1500), at: nowIso(), details: clip(result?.details, 1500) };
    if (result?.ok) {
      it.status = 'done';
      it.resolutionStatus = 'RESOLVED';
      it.completedAt = nowIso();
    } else {
      it.status = 'pending';
    }
    it.updatedAt = nowIso();
    this._save();
    if (result?.ok && typeof this.onResolved === 'function') {
      try { this.onResolved(this._publicView(it)); } catch {}
    }
    return this._publicView(it);
  }

  reopen(id) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error('Không tìm thấy yêu cầu.');
    it.status = 'pending';
    it.resolutionStatus = 'PENDING';
    it.completedAt = '';
    it.updatedAt = nowIso();
    this._save();
    return this._publicView(it);
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length !== before) this._save();
    return this.items.length !== before;
  }
}

function runShell(command, timeoutMs = 20000) {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', command], { timeout: timeoutMs, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: clip(`${stdout || ''}${stderr || ''}`.trim(), 1200) });
    });
  });
}

/**
 * Verifier: (1) lệnh kiểm tra / URL kiểm tra khách quan nếu có, (2) Local AI đối chiếu lại
 * yêu cầu + dữ liệu người dùng cung cấp để xác nhận đã thực sự hoàn tất.
 */
export function buildHelpVerifier({ callAi, fetchFn = globalThis.fetch } = {}) {
  return async (request, provided) => {
    const checks = [];
    if (request.verifyCommand) {
      if (isDestructiveCommand(request.verifyCommand)) {
        return { ok: false, reason: 'Lệnh kiểm tra bị chặn vì nguy hiểm.' };
      }
      const r = await runShell(request.verifyCommand);
      checks.push(`Lệnh "${request.verifyCommand}" → exit ${r.code}${r.out ? `: ${r.out}` : ''}`);
      if (r.code !== 0) return { ok: false, reason: `Lệnh kiểm tra chưa đạt (exit ${r.code}).`, details: r.out };
    }
    if (request.verifyUrl && typeof fetchFn === 'function') {
      try {
        const res = await fetchFn(request.verifyUrl, { signal: AbortSignal.timeout(8000) });
        checks.push(`GET ${request.verifyUrl} → HTTP ${res.status}`);
        if (!res.ok) return { ok: false, reason: `URL kiểm tra trả HTTP ${res.status}.` };
      } catch (err) {
        return { ok: false, reason: `Không truy cập được URL kiểm tra: ${err.message}` };
      }
    }
    if (checks.length > 0) {
      return { ok: true, reason: `Đã xác thực khách quan: ${checks.join(' | ')}`, details: checks.join('\n') };
    }
    if (typeof callAi !== 'function') return { ok: false, reason: 'Chưa có Local AI để xác thực.' };
    const maskedValues = (request.needs || [])
      .map((n) => `- ${n.label}: ${n.secret ? (provided?.values?.[n.key] ? '(đã nhập, ẩn)' : '(trống)') : (provided?.values?.[n.key] || '(trống)')}`)
      .join('\n');
    const prompt = [
      'Bạn là bộ xác thực của TunLink. Người dùng vừa bấm "Hoàn tất" cho một việc AI nhờ làm tay.',
      `Việc: ${request.title}`,
      request.detail ? `Chi tiết: ${request.detail}` : '',
      request.steps?.length ? `Các bước yêu cầu:\n${request.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '',
      maskedValues ? `Dữ liệu người dùng cung cấp:\n${maskedValues}` : '',
      provided?.note ? `Ghi chú người dùng: ${provided.note}` : '',
      'Hãy đánh giá nghiêm khắc: dữ liệu và ghi chú đã đủ chứng minh việc đã hoàn tất thật chưa?',
      'Chỉ trả lời đúng 1 dòng JSON: {"ok":true|false,"reason":"lý do ngắn bằng tiếng Việt"}'
    ].filter(Boolean).join('\n\n');
    let ai;
    let timer;
    try {
      ai = await Promise.race([
        callAi({ prompt, systemPrompt: 'Chỉ xuất JSON hợp lệ, không giải thích thêm.' }),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Local AI chưa phản hồi sau 75 giây (đang nạp model?)')), 75000); })
      ]);
      clearTimeout(timer);
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, reason: `${err.message} — việc vẫn ở "Đang cần hỗ trợ", bấm Hoàn tất lại sau.` };
    }
    const text = String(ai?.reply || '');
    const m = text.match(/\{[\s\S]*?\}/);
    if (!m) return { ok: false, reason: 'Local AI không trả kết quả xác thực hợp lệ — thử bấm Hoàn tất lại.' };
    try {
      const j = JSON.parse(m[0]);
      return { ok: j.ok === true, reason: clip(j.reason || (j.ok ? 'Đã xác thực.' : 'Chưa đạt.'), 500), details: `AI: ${ai?.engine || ''} ${ai?.model || ''}` };
    } catch {
      return { ok: false, reason: 'Không đọc được kết quả xác thực từ Local AI.' };
    }
  };
}
