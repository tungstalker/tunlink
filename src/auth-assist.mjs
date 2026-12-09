import crypto from 'node:crypto';

const DEFAULT_TTL_MS = 15 * 60 * 1000;

export class AuthAssistManager {
  constructor({ ttlMs = DEFAULT_TTL_MS } = {}) {
    this.ttlMs = Math.max(60000, Number(ttlMs) || DEFAULT_TTL_MS);
    this.sessions = [];
  }

  _pruneExpired() {
    const now = Date.now();
    this.sessions = this.sessions.filter((s) => {
      if (!s) return false;
      const age = now - Date.parse(s.updatedAt || s.createdAt || 0);
      return Number.isFinite(age) ? age < this.ttlMs : true;
    });
  }

  createSession({
    accountId = '',
    accountEmail = '',
    targetNodeId = '',
    targetNodeName = '',
    service = 'Local AI / CLI',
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
      service: String(service || 'Local AI / CLI').trim().slice(0, 80),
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

  confirmSession(id, { approved = true, confirmedByNodeId = '', confirmedByNodeName = '', note = '' } = {}) {
    const s = this.getSession(id);
    if (!s) throw new Error('Không tìm thấy phiên xác minh đăng nhập.');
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
    s.otpCode = String(code || '').trim();
    s.otpVerifyUrl = String(verifyUrl || '').trim();
    if (!s.verifyUrl && s.otpVerifyUrl) s.verifyUrl = s.otpVerifyUrl;
    s.otpSubject = String(subject || '').trim().slice(0, 200);
    s.otpFrom = String(from || '').trim().slice(0, 140);
    s.otpSource = String(source || '').trim();
    s.otpReceivedAt = new Date().toISOString();
    if (s.status === 'waiting-phone-confirm' && (s.otpCode || s.otpVerifyUrl)) {
      s.status = 'otp-received';
    }
    s.updatedAt = new Date().toISOString();
    return { ...s };
  }

  cancelSession(id) {
    const s = this.getSession(id);
    if (!s) throw new Error('Không tìm thấy phiên xác minh đăng nhập.');
    s.status = 'cancelled';
    s.updatedAt = new Date().toISOString();
    return { ...s };
  }
}
