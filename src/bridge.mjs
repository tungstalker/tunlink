import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { getClipboardText, setClipboardText } from './control.mjs';

const DEFAULT_NOTES_PATH = path.join(DATA_DIR, 'notes.history.json');
const DEFAULT_TOMBSTONES_PATH = path.join(DATA_DIR, 'notes.tombstones.json');
const MAX_NOTES = 100;
const MAX_TOMBSTONES = 200;
const MAX_AUTO_RETRIES = 6;

function hashText(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function safeEnsureParent(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function normalizeNote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const text = String(raw.text || '').trim();
  if (!id || !text) return null;
  const createdAt = raw.createdAt || new Date().toISOString();
  const syncStatus = ['synced', 'pending_sync', 'syncing', 'failed'].includes(raw.syncStatus)
    ? raw.syncStatus
    : 'synced';
  return {
    id,
    fromNodeId: String(raw.fromNodeId || ''),
    fromNodeName: String(raw.fromNodeName || 'Peer'),
    text: text.slice(0, 20000),
    isUrl: typeof raw.isUrl === 'boolean' ? raw.isUrl : /^https?:\/\/\S+$/i.test(text),
    createdAt,
    updatedAt: raw.updatedAt || createdAt,
    syncStatus,
    lastSyncError: String(raw.lastSyncError || ''),
    retryCount: Math.max(0, Number(raw.retryCount) || 0),
    nextRetryAt: raw.nextRetryAt ? Number(raw.nextRetryAt) : null,
    syncedAt: raw.syncedAt || (syncStatus === 'synced' ? createdAt : null)
  };
}

export function loadNotes(filePath = DEFAULT_NOTES_PATH) {
  if (filePath === DEFAULT_NOTES_PATH) ensureDataDir();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed.map(normalizeNote).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function saveNotes(items, filePath = DEFAULT_NOTES_PATH) {
  if (filePath === DEFAULT_NOTES_PATH) ensureDataDir();
  else safeEnsureParent(filePath);
  atomicWriteFileSync(filePath, JSON.stringify((Array.isArray(items) ? items : []).slice(0, MAX_NOTES), null, 2), 'utf8');
}

function loadTombstones(filePath = DEFAULT_TOMBSTONES_PATH) {
  if (filePath === DEFAULT_TOMBSTONES_PATH) ensureDataDir();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter((t) => t && t.id) : [];
  } catch {
    return [];
  }
}

function saveTombstones(items, filePath = DEFAULT_TOMBSTONES_PATH) {
  if (filePath === DEFAULT_TOMBSTONES_PATH) ensureDataDir();
  else safeEnsureParent(filePath);
  atomicWriteFileSync(filePath, JSON.stringify((Array.isArray(items) ? items : []).slice(0, MAX_TOMBSTONES), null, 2), 'utf8');
}

export class BridgeManager {
  constructor({
    getConfig,
    getOnlinePeers,
    peerAuthHeaders,
    peerFetch = null,
    getSwarmHostProxyTarget = null,
    onBridgeEvent = null,
    getFilesHistory = null,
    onRemoteFileEvent = null,
    notesPath = null,
    tombstonesPath = null,
    retryIntervalMs = 5000
  }) {
    this.getConfig = getConfig;
    this.getOnlinePeers = getOnlinePeers;
    this.peerAuthHeaders = peerAuthHeaders;
    this.peerFetch = typeof peerFetch === 'function' ? peerFetch : null;
    this.getSwarmHostProxyTarget = typeof getSwarmHostProxyTarget === 'function' ? getSwarmHostProxyTarget : null;
    this.onBridgeEvent = typeof onBridgeEvent === 'function' ? onBridgeEvent : null;
    this.getFilesHistory = typeof getFilesHistory === 'function' ? getFilesHistory : null;
    this.onRemoteFileEvent = typeof onRemoteFileEvent === 'function' ? onRemoteFileEvent : null;
    this.notesPath = notesPath || DEFAULT_NOTES_PATH;
    this.tombstonesPath = tombstonesPath || DEFAULT_TOMBSTONES_PATH;
    this.retryIntervalMs = Math.max(1000, Number(retryIntervalMs) || 5000);
    this.notes = loadNotes(this.notesPath);
    this.deletedNotes = loadTombstones(this.tombstonesPath);
    this.timer = null;
    this.outboxTimer = null;
    this._flushing = false;
    this._pulling = false;
    this._peerSyncDebounce = new Map();
    this.lastLocalClipHash = '';
    this.lastRemoteClipHash = '';
    this.lastSyncedText = '';
    this.lastSyncedFrom = '';
    this.lastSyncedAt = null;
    this.polling = false;
  }

  start() {
    if (this.timer) clearInterval(this.timer);
    if (this.outboxTimer) clearInterval(this.outboxTimer);
    this.timer = setInterval(() => this.tickClipboardSync(), 2400);
    this.outboxTimer = setInterval(() => this.flushPendingNotes().catch(() => {}), this.retryIntervalMs);
    this.outboxTimer.unref?.();
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.outboxTimer) { clearInterval(this.outboxTimer); this.outboxTimer = null; }
  }

  _emit(event, payload = {}) {
    try { this.onBridgeEvent?.(event, payload); } catch {}
  }

  _saveNotes() {
    saveNotes(this.notes, this.notesPath);
  }

  _saveTombstones() {
    saveTombstones(this.deletedNotes, this.tombstonesPath);
  }

  _getHostInfo() {
    const info = this.getSwarmHostProxyTarget?.();
    return info && info.hostNodeId ? info : null;
  }

  _recordTombstone(id, { deletedAt = new Date().toISOString(), syncStatus = 'synced', lastSyncError = '' } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const existingIdx = this.deletedNotes.findIndex((t) => t.id === cleanId);
    const entry = { id: cleanId, deletedAt, syncStatus, retryCount: 0, lastSyncError };
    if (existingIdx >= 0) this.deletedNotes[existingIdx] = { ...this.deletedNotes[existingIdx], ...entry };
    else this.deletedNotes.unshift(entry);
    if (this.deletedNotes.length > MAX_TOMBSTONES) this.deletedNotes = this.deletedNotes.slice(0, MAX_TOMBSTONES);
    this._saveTombstones();
    return entry;
  }

  _findTombstone(id) {
    return this.deletedNotes.find((t) => t.id === id) || null;
  }

  _sortNotes() {
    this.notes.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    if (this.notes.length > MAX_NOTES) this.notes = this.notes.slice(0, MAX_NOTES);
  }

  async _sendToPeer(resolvedPeer, apiPath, options = {}) {
    if (!resolvedPeer) throw new Error('Không tìm thấy kết nối máy đích.');
    if (this.peerFetch) {
      return this.peerFetch(resolvedPeer, apiPath, options);
    }
    const baseUrl = String(resolvedPeer.baseUrl || '').trim().replace(/\/+$/, '');
    if (!baseUrl || baseUrl.startsWith('agent-ws://')) {
      throw new Error('Máy đích chưa có kết nối HTTP trực tiếp.');
    }
    const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 5000);
    const headers = {
      ...(this.peerAuthHeaders?.(resolvedPeer.peer) || {}),
      ...(options.headers || {})
    };
    return fetch(`${baseUrl}${apiPath}`, {
      ...options,
      headers,
      signal: options.signal || AbortSignal.timeout(timeoutMs)
    });
  }

  async _fanOutToPeers(payload, { excludeNodeId = '' } = {}) {
    const peers = (this.getOnlinePeers?.() || []).filter((p) => {
      const pid = p?.node?.nodeId || p?.peer?.nodeId || '';
      return !excludeNodeId || pid !== excludeNodeId;
    });
    if (peers.length === 0) return { delivered: 0, total: 0 };
    const results = await Promise.allSettled(
      peers.map(async (peerTarget) => {
        const res = await this._sendToPeer(peerTarget, '/api/bridge/note', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 5000
        });
        if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 'ERR'}`);
        return true;
      })
    );
    return {
      delivered: results.filter((r) => r.status === 'fulfilled').length,
      total: peers.length
    };
  }

  getState() {
    const cfg = this.getConfig();
    const pendingNotes = this.notes.filter((n) => n.syncStatus === 'pending_sync' || n.syncStatus === 'syncing').length;
    const failedNotes = this.notes.filter((n) => n.syncStatus === 'failed').length;
    return {
      clipboardSync: Boolean(cfg.clipboardSync),
      lastSyncedFrom: this.lastSyncedFrom,
      lastSyncedAt: this.lastSyncedAt,
      lastSyncedPreview: this.lastSyncedText ? this.lastSyncedText.slice(0, 120) : '',
      pendingNotes,
      failedNotes,
      notes: this.notes.slice(0, 40)
    };
  }

  addLocalNote(text, fromNodeId, fromNodeName, opts = {}) {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('Nội dung ghi chú không được để trống.');
    const now = new Date().toISOString();
    const isWorker = Boolean(this._getHostInfo());
    const entry = normalizeNote({
      id: opts.id ? String(opts.id).trim() : `note-${crypto.randomBytes(5).toString('hex')}`,
      fromNodeId,
      fromNodeName,
      text: clean.slice(0, 20000),
      isUrl: /^https?:\/\/\S+$/i.test(clean),
      createdAt: now,
      updatedAt: now,
      syncStatus: isWorker ? 'syncing' : 'synced',
      lastSyncError: '',
      retryCount: 0,
      nextRetryAt: null,
      syncedAt: isWorker ? null : now
    });
    const idx = this.notes.findIndex((n) => n.id === entry.id);
    if (idx >= 0) this.notes[idx] = entry;
    else this.notes.unshift(entry);
    this._sortNotes();
    this._saveNotes();
    this._emit('note.upsert', { note: entry });
    return entry;
  }

  async syncNote(entry, opts = {}) {
    const target = this.notes.find((n) => n.id === entry?.id) || normalizeNote(entry);
    if (!target) return { ok: false, status: 'failed', error: 'Không tìm thấy ghi chú.', note: null };
    const hostInfo = this._getHostInfo();
    const nowIso = new Date().toISOString();

    if (!hostInfo) {
      target.syncStatus = 'synced';
      target.lastSyncError = '';
      target.retryCount = 0;
      target.nextRetryAt = null;
      target.syncedAt = target.syncedAt || nowIso;
      target.updatedAt = nowIso;
      this._saveNotes();
      this._emit('note.upsert', { note: target });
      const fanout = await this._fanOutToPeers(
        { action: 'upsert', note: target, relay: false },
        { excludeNodeId: opts.excludeNodeId || '' }
      );
      return { ok: true, status: 'synced', note: target, fanout };
    }

    try {
      if (!hostInfo.target) throw new Error(`Hub "${hostInfo.hostName || hostInfo.hostNodeId}" đang offline.`);
      const res = await this._sendToPeer(hostInfo.target, '/api/bridge/note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'upsert', note: { ...target, syncStatus: 'synced' }, relay: true }),
        timeoutMs: 8000
      });
      if (!res || !res.ok) throw new Error(`Hub trả về lỗi HTTP ${res?.status || 'UNKNOWN'}`);
      target.syncStatus = 'synced';
      target.lastSyncError = '';
      target.retryCount = 0;
      target.nextRetryAt = null;
      target.syncedAt = nowIso;
      target.updatedAt = nowIso;
      this._saveNotes();
      this._emit('note.updated', { note: target });
      return { ok: true, status: 'synced', note: target };
    } catch (err) {
      const errMsg = String(err?.message || 'Không thể kết nối Hub');
      target.retryCount = (Number(target.retryCount) || 0) + 1;
      target.syncStatus = target.retryCount >= MAX_AUTO_RETRIES ? 'failed' : 'pending_sync';
      target.lastSyncError = errMsg;
      const delay = Math.min(30000, 3000 * (2 ** Math.max(0, target.retryCount - 1)));
      target.nextRetryAt = Date.now() + delay;
      target.updatedAt = nowIso;
      this._saveNotes();
      this._emit('note.updated', { note: target });
      return { ok: false, status: target.syncStatus, error: errMsg, note: target };
    }
  }

  async broadcastNote(entry, opts = {}) {
    return this.syncNote(entry, opts);
  }

  receiveNote(entry) {
    const normalized = normalizeNote(entry);
    if (!normalized) return null;
    const tomb = this._findTombstone(normalized.id);
    if (tomb && new Date(tomb.deletedAt || 0).getTime() >= new Date(normalized.updatedAt || normalized.createdAt || 0).getTime()) {
      return null;
    }
    normalized.syncStatus = 'synced';
    normalized.lastSyncError = '';
    normalized.retryCount = 0;
    normalized.nextRetryAt = null;
    normalized.syncedAt = normalized.syncedAt || new Date().toISOString();
    const idx = this.notes.findIndex((n) => n.id === normalized.id);
    if (idx >= 0) {
      this.notes[idx] = normalized;
    } else {
      this.notes.unshift(normalized);
      this._sortNotes();
    }
    this._saveNotes();
    this._emit('note.upsert', { note: normalized });
    return normalized;
  }

  async receiveBridgeMessage(body, { fromNodeId = '', isHub = false } = {}) {
    if (!body || typeof body !== 'object') return { action: 'ignored' };
    const action = String(body.action || 'upsert');
    if (action === 'delete') {
      const id = String(body.id || '').trim();
      if (!id) return { action: 'ignored' };
      const deletedAt = body.deletedAt || new Date().toISOString();
      this.notes = this.notes.filter((n) => n.id !== id);
      this._saveNotes();
      this._recordTombstone(id, { deletedAt, syncStatus: 'synced' });
      this._emit('note.delete', { id });
      if (isHub && body.relay !== false) {
        await this._fanOutToPeers({ action: 'delete', id, deletedAt, relay: false }, { excludeNodeId: fromNodeId });
      }
      return { action: 'delete', id };
    }
    if (action === 'file-event') {
      if (body.transfer && typeof body.transfer === 'object') {
        try { this.onRemoteFileEvent?.(body.transfer, { fromNodeId }); } catch {}
        this._emit('file.event', { transfer: body.transfer });
        if (isHub && body.relay !== false) {
          await this._fanOutToPeers({ action: 'file-event', transfer: body.transfer, relay: false }, { excludeNodeId: fromNodeId });
        }
      }
      return { action: 'file-event' };
    }
    const rawNote = body.note && typeof body.note === 'object' ? body.note : body;
    const stored = this.receiveNote(rawNote);
    if (stored && isHub && body.relay !== false) {
      await this._fanOutToPeers({ action: 'upsert', note: stored, relay: false }, { excludeNodeId: fromNodeId });
    }
    return { action: 'upsert', note: stored };
  }

  deleteNote(id) {
    this.notes = this.notes.filter((n) => n.id !== id);
    this._saveNotes();
    this._recordTombstone(id, { deletedAt: new Date().toISOString(), syncStatus: this._getHostInfo() ? 'pending_sync' : 'synced' });
    this._emit('note.delete', { id });
  }

  async deleteNoteAndSync(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: false, error: 'Thiếu mã ghi chú.' };
    const hostInfo = this._getHostInfo();
    const deletedAt = new Date().toISOString();
    this.notes = this.notes.filter((n) => n.id !== cleanId);
    this._saveNotes();
    const tomb = this._recordTombstone(cleanId, { deletedAt, syncStatus: hostInfo ? 'pending_sync' : 'synced' });
    this._emit('note.delete', { id: cleanId });
    if (!hostInfo) {
      await this._fanOutToPeers({ action: 'delete', id: cleanId, deletedAt, relay: false });
      return { ok: true, id: cleanId, syncStatus: 'synced' };
    }
    try {
      if (!hostInfo.target) throw new Error('Hub đang offline.');
      const res = await this._sendToPeer(hostInfo.target, '/api/bridge/note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id: cleanId, deletedAt, relay: true }),
        timeoutMs: 6000
      });
      if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 'ERR'}`);
      if (tomb) { tomb.syncStatus = 'synced'; tomb.lastSyncError = ''; this._saveTombstones(); }
      return { ok: true, id: cleanId, syncStatus: 'synced' };
    } catch (err) {
      if (tomb) { tomb.retryCount = (tomb.retryCount || 0) + 1; tomb.lastSyncError = String(err?.message || ''); this._saveTombstones(); }
      return { ok: true, id: cleanId, syncStatus: 'pending_sync' };
    }
  }

  async retryNote(id) {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return { ok: false, notFound: true, error: 'Không tìm thấy ghi chú.' };
    note.retryCount = 0;
    note.nextRetryAt = null;
    note.lastSyncError = '';
    note.syncStatus = 'syncing';
    this._saveNotes();
    this._emit('note.updated', { note });
    return this.syncNote(note);
  }

  async notifyFileTransfer(transfer) {
    if (!transfer || typeof transfer !== 'object') return;
    this._emit('file.updated', { transfer });
    const hostInfo = this._getHostInfo();
    if (!hostInfo) {
      await this._fanOutToPeers({ action: 'file-event', transfer, relay: false });
      return;
    }
    if (!hostInfo.target) return;
    try {
      await this._sendToPeer(hostInfo.target, '/api/bridge/note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'file-event', transfer, relay: true }),
        timeoutMs: 5000
      });
    } catch {}
  }

  getSyncSnapshot() {
    const cfg = this.getConfig();
    return {
      ok: true,
      nodeId: cfg.nodeId,
      nodeName: cfg.nodeName,
      notes: this.notes.slice(0, 60),
      deletedNoteIds: this.deletedNotes.slice(0, 120),
      filesHistory: (this.getFilesHistory?.() || []).slice(0, 40),
      serverTime: new Date().toISOString()
    };
  }

  async flushPendingNotes({ force = false } = {}) {
    if (this._flushing) return { flushed: 0 };
    const hostInfo = this._getHostInfo();
    if (!hostInfo || !hostInfo.target) return { flushed: 0 };
    this._flushing = true;
    let flushed = 0;
    try {
      const now = Date.now();
      const dueNotes = this.notes
        .filter((n) => (n.syncStatus === 'pending_sync' || (force && n.syncStatus === 'failed')) && (force || !n.nextRetryAt || n.nextRetryAt <= now))
        .slice()
        .reverse();
      for (const note of dueNotes) {
        const res = await this.syncNote(note);
        if (res.ok) flushed += 1;
      }
      const dueTombs = this.deletedNotes.filter((t) => t.syncStatus === 'pending_sync' && (force || (t.retryCount || 0) < MAX_AUTO_RETRIES));
      for (const tomb of dueTombs) {
        try {
          const r = await this._sendToPeer(hostInfo.target, '/api/bridge/note', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'delete', id: tomb.id, deletedAt: tomb.deletedAt, relay: true }),
            timeoutMs: 6000
          });
          if (r && r.ok) { tomb.syncStatus = 'synced'; tomb.lastSyncError = ''; flushed += 1; }
          else { tomb.retryCount = (tomb.retryCount || 0) + 1; tomb.lastSyncError = `HTTP ${r?.status || 'ERR'}`; }
        } catch (err) {
          tomb.retryCount = (tomb.retryCount || 0) + 1;
          tomb.lastSyncError = String(err?.message || 'Offline');
        }
      }
      if (dueTombs.length > 0) this._saveTombstones();
      return { flushed };
    } finally {
      this._flushing = false;
    }
  }

  async pullSyncFromHub() {
    if (this._pulling) return { ok: false, skipped: true };
    const hostInfo = this._getHostInfo();
    if (!hostInfo || !hostInfo.target) return { ok: true, isHub: !hostInfo };
    this._pulling = true;
    try {
      await this.flushPendingNotes({ force: true });
      const res = await this._sendToPeer(hostInfo.target, '/api/bridge/note?sync=1', {
        method: 'GET',
        timeoutMs: 8000
      });
      if (!res || !res.ok) return { ok: false, error: `HTTP ${res?.status || 'ERR'}` };
      const snap = await res.json();
      let changed = false;
      const hubTombs = Array.isArray(snap?.deletedNoteIds) ? snap.deletedNoteIds : [];
      for (const ht of hubTombs) {
        const tid = typeof ht === 'string' ? ht : ht?.id;
        if (!tid) continue;
        const before = this.notes.length;
        this.notes = this.notes.filter((n) => !(n.id === tid && n.syncStatus === 'synced'));
        if (this.notes.length !== before) changed = true;
        if (!this._findTombstone(tid)) {
          this._recordTombstone(tid, { deletedAt: ht?.deletedAt || new Date().toISOString(), syncStatus: 'synced' });
        }
      }
      const hubNotes = Array.isArray(snap?.notes) ? snap.notes : [];
      for (const hn of hubNotes) {
        const norm = normalizeNote({ ...hn, syncStatus: 'synced', lastSyncError: '' });
        if (!norm) continue;
        const tomb = this._findTombstone(norm.id);
        if (tomb && tomb.syncStatus === 'pending_sync') continue;
        const idx = this.notes.findIndex((n) => n.id === norm.id);
        if (idx < 0) {
          this.notes.push(norm);
          changed = true;
        } else if (this.notes[idx].syncStatus !== 'synced' || this.notes[idx].text !== norm.text) {
          this.notes[idx] = norm;
          changed = true;
        }
      }
      if (changed) {
        this._sortNotes();
        this._saveNotes();
      }
      if (Array.isArray(snap?.filesHistory) && this.onRemoteFileEvent) {
        for (const fh of snap.filesHistory) {
          try { this.onRemoteFileEvent(fh, { fromNodeId: hostInfo.hostNodeId }); } catch {}
        }
      }
      if (changed) this._emit('sync.catchup', { notesCount: this.notes.length });
      return { ok: true, changed, notesCount: this.notes.length };
    } catch (err) {
      return { ok: false, error: String(err?.message || 'Hub offline') };
    } finally {
      this._pulling = false;
    }
  }

  onPeerConnected(peerId) {
    const now = Date.now();
    const last = this._peerSyncDebounce.get(peerId) || 0;
    if (now - last < 1200) return;
    this._peerSyncDebounce.set(peerId, now);
    if (this._getHostInfo()) {
      this.pullSyncFromHub().catch(() => {});
    } else {
      this.flushPendingNotes().catch(() => {});
    }
  }

  clearNotes() {
    const count = this.notes.length;
    this.notes = [];
    this._saveNotes();
    return count;
  }

  pruneOlderThanDays(days) {
    const d = Math.max(1, Number(days) || 14);
    const cutoff = Date.now() - d * 24 * 60 * 60 * 1000;
    const before = this.notes.length;
    this.notes = this.notes.filter((n) => {
      const ts = new Date(n.createdAt || 0).getTime();
      return !ts || ts >= cutoff;
    });
    const removed = before - this.notes.length;
    if (removed > 0) this._saveNotes();
    return removed;
  }

  async receiveClipboard(text, fromNodeName) {
    const cfg = this.getConfig();
    if (!cfg.clipboardSync) return { ok: true, applied: false };
    const clean = String(text || '');
    if (!clean || clean.length > 200000) return { ok: true, applied: false };
    const h = hashText(clean);
    if (h === this.lastLocalClipHash || h === this.lastRemoteClipHash) return { ok: true, applied: false };
    this.lastRemoteClipHash = h;
    this.lastLocalClipHash = h;
    this.lastSyncedText = clean;
    this.lastSyncedFrom = fromNodeName;
    this.lastSyncedAt = new Date().toISOString();
    try { await setClipboardText(clean); return { ok: true, applied: true }; } catch { return { ok: false, applied: false }; }
  }

  async tickClipboardSync() {
    if (this.polling) return;
    const cfg = this.getConfig();
    if (!cfg.clipboardSync) return;
    const peers = this.getOnlinePeers();
    if (peers.length === 0) return;
    this.polling = true;
    try {
      const res = await getClipboardText();
      const text = String(res?.text || '');
      if (!text || text.length > 200000) return;
      const h = hashText(text);
      if (!this.lastLocalClipHash) { this.lastLocalClipHash = h; return; }
      if (h === this.lastLocalClipHash || h === this.lastRemoteClipHash) return;
      this.lastLocalClipHash = h;
      this.lastSyncedText = text;
      this.lastSyncedFrom = cfg.nodeName;
      this.lastSyncedAt = new Date().toISOString();
      await Promise.all(peers.map(async (peerTarget) => {
        try {
          await this._sendToPeer(peerTarget, '/api/bridge/clipboard', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            timeoutMs: 3000
          });
        } catch {}
      }));
    } catch {} finally {
      this.polling = false;
    }
  }
}
