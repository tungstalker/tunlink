import crypto from 'node:crypto';

const DEFAULT_TTL_MS = 15 * 60 * 1000;

export class AuthAssistManager {
  constructor({ ttlMs = DEFAULT_TTL_MS } = {}) {
    this.ttlMs = Math.max(60000, Number(ttlMs) || DEFAULT_TTL_MS);
    this.sessions = [];
    this._pollTimers = new Map();
  }

  _pruneExpired() {
    const now = Date.now();
    const kept = [];
    for (const s of this.sessions) {
      if (!s) continue;
      const age = now - Date.parse(s.updatedAt || s.createdAt || '');
      const alive = Number.isFinite(age) && age >= -60_000 && age < this.ttlMs;
      if (alive) {
        kept.push(s);
      } else {
        this.stopAutoOtpPolling(s.id, 'stopped');
      }
    }
    this.sessions = kept;
  }

  createSession({
    accountId = '',
    accountEmail = '',
    targetNodeId = '',
    targetNodeName = '',
    service = 'AI CLI / Account',
    verifyUrl = '',
    phoneNodeId = '',
    phoneNodeName = '',
    requestedBy = 'user',
    notes = ''
  } = {}) {
    this._pruneExpired();
    const now = new Date().toISOString();
    const session = {
      id: `auth-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      status: 'waiting-phone-confirm', // waiting-phone-confirm | otp-received | verified | rejected | cancelled
      accountId: String(accountId || '').trim(),
      accountEmail: String(accountEmail || '').trim(),
      targetNodeId: String(targetNodeId || '').trim(),
      targetNodeName: String(targetNodeName || '').trim(),
      service: String(service || 'AI CLI / Account').trim().slice(0, 80),
      verifyUrl: String(verifyUrl || '').trim().slice(0, 1000),
      phoneNodeId: String(phoneNodeId || '').trim(),
      phoneNodeName: String(phoneNodeName || '').trim(),
      requestedBy: requestedBy === 'ai' ? 'ai' : 'user',
      notes: String(notes || '').trim().slice(0, 500),
      otpCode: '',
      otpVerifyUrl: '',
      otpSubject: '',
      otpFrom: '',
      otpSource: '',
      otpReceivedAt: null,
      autoPollStatus: 'idle', // idle | polling | found | timeout | stopped
      autoPollAttempts: 0,
      autoPollLastError: '',
      confirmedByNodeId: '',
      confirmedByNodeName: '',
      confirmNote: '',
      createdAt: now,
      updatedAt: now
    };
    this.sessions.unshift(session);
    if (this.sessions.length > 30) this.sessions = this.sessions.slice(0, 30);
    return { ...session };
  }

  listSessions({ includeFinished = false } = {}) {
    this._pruneExpired();
    return this.sessions
      .filter((s) => {
        if (includeFinished) return true;
        return s.status === 'waiting-phone-confirm' || s.status === 'otp-received' || (Date.now() - Date.parse(s.updatedAt || 0) < 90000);
      })
      .map((s) => ({ ...s }));
  }

  getSession(id) {
    this._pruneExpired();
    const cleanId = String(id || '').trim();
    return this.sessions.find((s) => s.id === cleanId) || null;
  }

  findActiveSessionByEmail(email = '') {
    this._pruneExpired();
    const clean = String(email || '').trim().toLowerCase();
    const active = this.sessions.filter((s) => s && (s.status === 'waiting-phone-confirm' || s.status === 'otp-received'));
    if (!clean) return active[0] || null;
    return active.find((s) => String(s.accountEmail || '').trim().toLowerCase() === clean) || null;
  }

  stopAutoOtpPolling(id, status = '') {
    const cleanId = String(id || '').trim();
    const timer = this._pollTimers.get(cleanId);
    if (timer) {
      clearTimeout(timer);
      this._pollTimers.delete(cleanId);
    }
    const s = this.sessions.find((x) => x && x.id === cleanId);
    if (s && status && s.autoPollStatus === 'polling') {
      s.autoPollStatus = status;
      s.updatedAt = new Date().toISOString();
    }
  }

  startAutoOtpPolling(id, readOtpFn, { intervalMs = 5000, maxDurationMs = 180000, maxAttempts = 36 } = {}) {
    const s = this.getSession(id);
    if (!s || s.status !== 'waiting-phone-confirm' || typeof readOtpFn !== 'function') {
      return false;
    }
    this.stopAutoOtpPolling(s.id);
    const delay = Math.max(50, Number(intervalMs) || 5000);
    const maxMs = Math.max(delay, Number(maxDurationMs) || 180000);
    const maxTries = Math.max(1, Number(maxAttempts) || 36);
    const startedAt = Date.now();

    s.autoPollStatus = 'polling';
    s.autoPollAttempts = 0;
    s.autoPollLastError = '';
    s.updatedAt = new Date().toISOString();

    const scheduleNext = () => {
      const t = setTimeout(async () => {
        this._pollTimers.delete(s.id);
        const cur = this.getSession(s.id);
        if (!cur || cur.status !== 'waiting-phone-confirm' || cur.autoPollStatus !== 'polling') {
          return;
        }
        cur.autoPollAttempts = (Number(cur.autoPollAttempts) || 0) + 1;
        try {
          const out = await readOtpFn(cur);
          const fresh = this.getSession(s.id);
          if (!fresh || fresh.status !== 'waiting-phone-confirm') return;
          if (out?.ok && (out.code || out.verifyUrl)) {
            this.attachOtp(fresh.id, out);
            fresh.autoPollStatus = 'found';
            fresh.autoPollLastError = '';
            fresh.updatedAt = new Date().toISOString();
            return;
          }
          if (out?.needsAppPassword) {
            fresh.autoPollLastError = String(out.error || '').slice(0, 300);
            fresh.autoPollStatus = 'stopped';
            fresh.updatedAt = new Date().toISOString();
            return;
          }
          fresh.autoPollLastError = String(out?.error || '').slice(0, 300);
        } catch (err) {
          const fresh = this.getSession(s.id);
          if (!fresh || fresh.status !== 'waiting-phone-confirm') return;
          fresh.autoPollLastError = String(err?.message || 'Lỗi quét OTP tự động').slice(0, 300);
        }

        const latest = this.getSession(s.id);
        if (!latest || latest.status !== 'waiting-phone-confirm' || latest.autoPollStatus !== 'polling') return;
        if (latest.autoPollAttempts >= maxTries || Date.now() - startedAt >= maxMs) {
          latest.autoPollStatus = 'timeout';
          latest.updatedAt = new Date().toISOString();
          return;
        }
        scheduleNext();
      }, delay);
      t.unref?.();
      this._pollTimers.set(s.id, t);
    };

    scheduleNext();
    return true;
  }

  confirmSession(id, { approved = true, confirmedByNodeId = '', confirmedByNodeName = '', note = '' } = {}) {
    const s = this.getSession(id);
    if (!s) throw new Error('Không tìm thấy phiên xác minh đăng nhập.');
    this.stopAutoOtpPolling(s.id, 'stopped');
    s.status = approved !== false ? 'verified' : 'rejected';
    s.confirmedByNodeId = String(confirmedByNodeId || '').trim();
    s.confirmedByNodeName = String(confirmedByNodeName || '').trim();
    s.confirmNote = String(note || '').trim().slice(0, 300);
    s.updatedAt = new Date().toISOString();
    return { ...s };
  }

  attachOtp(id, { code = '', verifyUrl = '', subject = '', from = '', source = '' } = {}) {
    const s = this.getSession(id);
    if (!s) throw new Error('Không tìm thấy phiên xác minh đăng nhập.');
    this.stopAutoOtpPolling(s.id, 'found');
    s.otpCode = String(code || '').trim();
    s.otpVerifyUrl = String(verifyUrl || '').trim();
    if (!s.verifyUrl && s.otpVerifyUrl) s.verifyUrl = s.otpVerifyUrl;
    s.otpSubject = String(subject || '').trim().slice(0, 200);
    s.otpFrom = String(from || '').trim().slice(0, 140);
    s.otpSource = String(source || '').trim();
    s.otpReceivedAt = new Date().toISOString();
    if (s.status === 'waiting-phone-confirm' && (s.otpCode || s.otpVerifyUrl)) {
      s.status = 'otp-received';
      s.autoPollStatus = 'found';
    }
    s.updatedAt = new Date().toISOString();
    return { ...s };
  }

  cancelSession(id) {
    const s = this.getSession(id);
    if (!s) throw new Error('Không tìm thấy phiên xác minh đăng nhập.');
    this.stopAutoOtpPolling(s.id, 'stopped');
    s.status = 'cancelled';
    s.updatedAt = new Date().toISOString();
    return { ...s };
  }
}
