import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { isDestructiveCommand } from './studio-products.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const MAX_REQUESTS = 300;

function nowIso() {
  return new Date().toISOString();
}

function clip(v, n) {
  return String(v ?? '').slice(0, n);
}

/**
 * "Cần người dùng hỗ trợ": AI/Swarm tạo yêu cầu cần làm tay hoặc cung cấp dữ liệu.
 * Người dùng làm xong bấm "Hoàn tất" -> hệ thống (AI + lệnh kiểm tra) xác thực lại.
 * status: pending (đang cần hỗ trợ) | verifying | done (đã hoàn thành)
 */
export class HelpRequestManager {
  constructor({ dataDir, verifier = null, onResolved = null } = {}) {
    this.file = path.join(dataDir || '.', 'help-requests.json');
    this.verifier = verifier; // async (request, provided) => { ok, reason }
    this.onResolved = onResolved;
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
    return { ...rest, needs };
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

  create({ title, detail = '', steps = [], needs = [], severity = 'normal', source = {}, verifyCommand = '', verifyUrl = '', dedupeKey = '' } = {}) {
    const cleanTitle = clip(title, 200).trim();
    if (!cleanTitle) throw new Error('Thiếu tiêu đề yêu cầu hỗ trợ.');
    if (dedupeKey) {
      const dup = this.items.find((i) => i.dedupeKey === dedupeKey && i.status !== 'done');
      if (dup) return this._publicView(dup);
    }
    const it = {
      id: `help-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      dedupeKey: clip(dedupeKey, 200),
      title: cleanTitle,
      detail: clip(detail, 4000),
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
      userNote: '',
      verification: null,
      attempts: 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: ''
    };
    this.items.unshift(it);
    if (this.items.length > MAX_REQUESTS) this.items.length = MAX_REQUESTS;
    this._save();
    return this._publicView(it);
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
