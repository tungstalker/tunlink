/**
 * Real-time Cross-Node Control Access Request Manager for TunLink.
 *
 * Manages pending access requests (`pending|approved|rejected|expired|resolved_by_pin`),
 * enforces max 1 pending request per (from_node_id, to_node_id) pair, tracks 60s TTL,
 * emits `access_request.created` / `access_request.updated` events, and automatically
 * transitions pending requests to `resolved_by_pin` when PIN unlock succeeds.
 */

import crypto from 'node:crypto';

export const ACCESS_REQUEST_TTL_MS = 60_000;
export const ACCESS_REQUEST_RETENTION_MS = 10 * 60_000;

export const ACCESS_REQUEST_STATUSES = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
  RESOLVED_BY_PIN: 'resolved_by_pin'
});

function cloneReq(rec) {
  return rec ? { ...rec } : null;
}

export class AccessRequestManager {
  constructor({
    ttlMs = ACCESS_REQUEST_TTL_MS,
    nowFn = () => Date.now(),
    onEvent = null,
    sweepIntervalMs = 2000
  } = {}) {
    this.ttlMs = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : ACCESS_REQUEST_TTL_MS;
    this.nowFn = nowFn;
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.sweepIntervalMs = Number.isFinite(Number(sweepIntervalMs)) && Number(sweepIntervalMs) > 0 ? Number(sweepIntervalMs) : 2000;
    this.requests = new Map(); // request_id -> record
    this._sweepTimer = null;
  }

  _emit(eventName, record) {
    if (!this.onEvent || !record) return;
    try {
      this.onEvent(eventName, cloneReq(record));
    } catch {}
  }

  startSweep() {
    if (this._sweepTimer) return;
    this._sweepTimer = setInterval(() => {
      try { this.pruneExpired(); } catch {}
    }, this.sweepIntervalMs);
    if (typeof this._sweepTimer.unref === 'function') this._sweepTimer.unref();
  }

  stopSweep() {
    if (!this._sweepTimer) return;
    clearInterval(this._sweepTimer);
    this._sweepTimer = null;
  }

  pruneExpired() {
    const nowMs = this.nowFn();
    const expired = [];
    for (const [id, rec] of this.requests.entries()) {
      if (!rec) {
        this.requests.delete(id);
        continue;
      }
      if (rec.status === ACCESS_REQUEST_STATUSES.PENDING && nowMs >= Number(rec.expires_at_ms || 0)) {
        rec.status = ACCESS_REQUEST_STATUSES.EXPIRED;
        rec.reason = rec.reason || 'Hết thời gian chờ duyệt (60s).';
        rec.updated_at = new Date(nowMs).toISOString();
        expired.push(cloneReq(rec));
        this._emit('access_request.updated', rec);
        continue;
      }
      if (rec.status !== ACCESS_REQUEST_STATUSES.PENDING) {
        const updatedMs = Date.parse(rec.updated_at || '') || 0;
        if (updatedMs > 0 && nowMs - updatedMs > ACCESS_REQUEST_RETENTION_MS) {
          this.requests.delete(id);
        }
      }
    }
    return expired;
  }

  findPendingForPair(fromNodeId, toNodeId) {
    this.pruneExpired();
    const fromId = String(fromNodeId || '').trim();
    const toId = String(toNodeId || '').trim();
    if (!fromId || !toId) return null;
    for (const rec of this.requests.values()) {
      if (rec.status === ACCESS_REQUEST_STATUSES.PENDING && rec.from_node_id === fromId && rec.to_node_id === toId) {
        return cloneReq(rec);
      }
    }
    return null;
  }

  createRequest({
    request_id = '',
    from_node_id = '',
    from_node_name = '',
    from_tailscale_ip = '',
    to_node_id = '',
    to_node_name = '',
    scope = 'control.all',
    scopes = null,
    remember_grant = true,
    ttlMs = 0
  } = {}) {
    this.pruneExpired();
    const fromId = String(from_node_id || '').trim();
    const toId = String(to_node_id || '').trim();
    if (!fromId || !toId) {
      return { ok: false, statusCode: 400, code: 'ACCESS_REQUEST_INVALID', error: 'Thiếu from_node_id hoặc to_node_id.' };
    }
    if (fromId === toId) {
      return { ok: false, statusCode: 400, code: 'ACCESS_REQUEST_INVALID', error: 'Không thể gửi yêu cầu cấp quyền cho chính máy này.' };
    }

    const existing = this.findPendingForPair(fromId, toId);
    if (existing) {
      return {
        ok: false,
        statusCode: 429,
        code: 'ACCESS_REQUEST_PENDING',
        error: 'Đang có 1 yêu cầu cấp quyền chờ duyệt cho máy này.',
        request: existing
      };
    }

    const nowMs = this.nowFn();
    const effectiveTtl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : this.ttlMs;
    const expiresAtMs = nowMs + effectiveTtl;
    const cleanId = String(request_id || '').trim() || `areq-${crypto.randomBytes(6).toString('hex')}`;
    const cleanScope = String(scope || 'control.all').trim().slice(0, 64) || 'control.all';
    const defaultBundleScopes = (cleanScope === 'full_control' || cleanScope === 'control.all')
      ? ['remote_terminal_sudo', 'storage_full_access', 'remote_desktop_power']
      : [cleanScope];
    const cleanScopes = Array.isArray(scopes) && scopes.length > 0
      ? [...new Set(scopes.map((s) => String(s || '').trim().slice(0, 64)).filter(Boolean))]
      : defaultBundleScopes;
    const record = {
      request_id: cleanId,
      from_node_id: fromId,
      from_node_name: String(from_node_name || fromId).trim().slice(0, 120),
      from_tailscale_ip: String(from_tailscale_ip || '').trim().slice(0, 64),
      to_node_id: toId,
      to_node_name: String(to_node_name || toId).trim().slice(0, 120),
      scope: cleanScope,
      scopes: cleanScopes,
      remember_grant: Boolean(remember_grant),
      status: ACCESS_REQUEST_STATUSES.PENDING,
      reason: '',
      created_at: new Date(nowMs).toISOString(),
      expires_at: new Date(expiresAtMs).toISOString(),
      expires_at_ms: expiresAtMs,
      updated_at: new Date(nowMs).toISOString()
    };

    this.requests.set(cleanId, record);
    this._emit('access_request.created', record);
    return { ok: true, statusCode: 201, request: cloneReq(record) };
  }

  ingestRemoteRequest(remoteReq = {}) {
    this.pruneExpired();
    const fromId = String(remoteReq.from_node_id || '').trim();
    const toId = String(remoteReq.to_node_id || '').trim();
    const reqId = String(remoteReq.request_id || '').trim();
    if (!fromId || !toId || fromId === toId) {
      return { ok: false, statusCode: 400, code: 'ACCESS_REQUEST_INVALID', error: 'Yêu cầu cấp quyền từ xa không hợp lệ.' };
    }

    if (reqId && this.requests.has(reqId)) {
      const same = this.requests.get(reqId);
      return { ok: true, statusCode: 200, request: cloneReq(same), duplicate: true };
    }

    const existing = this.findPendingForPair(fromId, toId);
    if (existing) {
      return {
        ok: false,
        statusCode: 429,
        code: 'ACCESS_REQUEST_PENDING',
        error: 'Đang có 1 yêu cầu cấp quyền chờ duyệt từ máy này.',
        request: existing
      };
    }

    // Clamp TTL against local clock so cross-machine clock skew never breaks the 60s countdown
    const nowMs = this.nowFn();
    const remoteExp = Number(remoteReq.expires_at_ms) || Date.parse(remoteReq.expires_at || '') || 0;
    const rawRemaining = remoteExp > 0 ? remoteExp - nowMs : this.ttlMs;
    const clampedTtl = Math.min(Math.max(rawRemaining, 5000), 65_000);

    return this.createRequest({
      request_id: reqId,
      from_node_id: fromId,
      from_node_name: remoteReq.from_node_name || fromId,
      from_tailscale_ip: remoteReq.from_tailscale_ip || '',
      to_node_id: toId,
      to_node_name: remoteReq.to_node_name || toId,
      scope: remoteReq.scope || 'control.all',
      scopes: Array.isArray(remoteReq.scopes) ? remoteReq.scopes : null,
      remember_grant: remoteReq.remember_grant !== false,
      ttlMs: clampedTtl
    });
  }

  respond(requestId, { decision, remember_grant, reason = '', expectedToNodeId = '' } = {}) {
    this.pruneExpired();
    const cleanId = String(requestId || '').trim();
    const rec = this.requests.get(cleanId);
    if (!rec) {
      return { ok: false, statusCode: 404, code: 'ACCESS_REQUEST_NOT_FOUND', error: 'Không tìm thấy yêu cầu cấp quyền.' };
    }
    if (expectedToNodeId && rec.to_node_id !== expectedToNodeId) {
      return { ok: false, statusCode: 403, code: 'ACCESS_REQUEST_FORBIDDEN', error: 'Chỉ máy đích mới có quyền phản hồi yêu cầu này.' };
    }
    if (rec.status !== ACCESS_REQUEST_STATUSES.PENDING) {
      return {
        ok: false,
        statusCode: 409,
        code: 'ACCESS_REQUEST_CLOSED',
        error: `Yêu cầu không còn ở trạng thái chờ duyệt (${rec.status}).`,
        request: cloneReq(rec)
      };
    }

    const decRaw = typeof decision === 'boolean' ? (decision ? 'approved' : 'rejected') : String(decision || '').trim().toLowerCase();
    let nextStatus = '';
    if (decRaw === 'approve' || decRaw === 'approved' || decRaw === 'allow') {
      nextStatus = ACCESS_REQUEST_STATUSES.APPROVED;
    } else if (decRaw === 'reject' || decRaw === 'rejected' || decRaw === 'deny') {
      nextStatus = ACCESS_REQUEST_STATUSES.REJECTED;
    } else {
      return { ok: false, statusCode: 400, code: 'ACCESS_REQUEST_INVALID_DECISION', error: 'decision phải là approve hoặc reject.' };
    }

    const nowMs = this.nowFn();
    rec.status = nextStatus;
    if (typeof remember_grant === 'boolean') rec.remember_grant = remember_grant;
    rec.reason = nextStatus === ACCESS_REQUEST_STATUSES.REJECTED
      ? String(reason || 'Chủ máy đích đã từ chối yêu cầu.').trim().slice(0, 240)
      : String(reason || '').trim().slice(0, 240);
    rec.updated_at = new Date(nowMs).toISOString();

    this._emit('access_request.updated', rec);
    return { ok: true, statusCode: 200, request: cloneReq(rec) };
  }

  resolvePendingByPin({ from_node_id = '', to_node_id = '' } = {}) {
    this.pruneExpired();
    const fromId = String(from_node_id || '').trim();
    const toId = String(to_node_id || '').trim();
    if (!fromId) return [];

    const nowMs = this.nowFn();
    const resolved = [];
    for (const rec of this.requests.values()) {
      if (rec.status !== ACCESS_REQUEST_STATUSES.PENDING) continue;
      if (rec.from_node_id !== fromId) continue;
      if (toId && rec.to_node_id !== toId) continue;
      rec.status = ACCESS_REQUEST_STATUSES.RESOLVED_BY_PIN;
      rec.reason = 'Đã xác thực thành công bằng Mã PIN.';
      rec.updated_at = new Date(nowMs).toISOString();
      resolved.push(cloneReq(rec));
      this._emit('access_request.updated', rec);
    }
    return resolved;
  }

  syncRemoteUpdate(remoteReq = {}) {
    this.pruneExpired();
    const reqId = String(remoteReq.request_id || '').trim();
    if (!reqId) return null;
    const validStatuses = new Set(Object.values(ACCESS_REQUEST_STATUSES));
    const status = String(remoteReq.status || '').trim().toLowerCase();
    if (!validStatuses.has(status)) return null;

    const nowMs = this.nowFn();
    const existing = this.requests.get(reqId);
    if (existing) {
      existing.status = status;
      if (typeof remoteReq.remember_grant === 'boolean') existing.remember_grant = remoteReq.remember_grant;
      if (remoteReq.reason !== undefined) existing.reason = String(remoteReq.reason || '').slice(0, 240);
      existing.updated_at = new Date(nowMs).toISOString();
      this._emit('access_request.updated', existing);
      return cloneReq(existing);
    }

    const fromId = String(remoteReq.from_node_id || '').trim();
    const toId = String(remoteReq.to_node_id || '').trim();
    if (!fromId || !toId) return null;
    const record = {
      request_id: reqId,
      from_node_id: fromId,
      from_node_name: String(remoteReq.from_node_name || fromId),
      from_tailscale_ip: String(remoteReq.from_tailscale_ip || '').trim().slice(0, 64),
      to_node_id: toId,
      to_node_name: String(remoteReq.to_node_name || toId),
      scope: String(remoteReq.scope || 'control.all'),
      scopes: Array.isArray(remoteReq.scopes) ? [...new Set(remoteReq.scopes.map((s) => String(s || '').trim()).filter(Boolean))] : [],
      remember_grant: Boolean(remoteReq.remember_grant),
      status,
      reason: String(remoteReq.reason || '').slice(0, 240),
      created_at: remoteReq.created_at || new Date(nowMs).toISOString(),
      expires_at: remoteReq.expires_at || new Date(nowMs).toISOString(),
      expires_at_ms: Number(remoteReq.expires_at_ms) || nowMs,
      updated_at: new Date(nowMs).toISOString()
    };
    this.requests.set(reqId, record);
    this._emit('access_request.updated', record);
    return cloneReq(record);
  }

  removeRequest(requestId) {
    return this.requests.delete(String(requestId || '').trim());
  }

  getById(requestId) {
    this.pruneExpired();
    return cloneReq(this.requests.get(String(requestId || '').trim()) || null);
  }

  listForNode(nodeId) {
    this.pruneExpired();
    const cleanId = String(nodeId || '').trim();
    const incoming = [];
    const outgoing = [];
    for (const rec of this.requests.values()) {
      if (rec.to_node_id === cleanId) incoming.push(cloneReq(rec));
      if (rec.from_node_id === cleanId) outgoing.push(cloneReq(rec));
    }
    const sortByCreated = (a, b) => Date.parse(b.created_at || '') - Date.parse(a.created_at || '');
    incoming.sort(sortByCreated);
    outgoing.sort(sortByCreated);
    return { incoming, outgoing };
  }
}
