import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from '../config.mjs';
import { atomicWriteFileSync } from '../atomic-fs.mjs';

export const MAX_OUTBOX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_AUTO_RETRIES = 6;
export const OUTBOX_TTL_MS = 24 * 60 * 60 * 1000;
const OS_DISK_HARD_CAP_PERCENT = 80;

const DEFAULT_META_PATH = path.join(DATA_DIR, 'bridge-file-outbox.json');
const DEFAULT_SPOOL_DIR = path.join(DATA_DIR, 'bridge-file-outbox');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function checkDiskSafeForSpool(dir) {
  try {
    if (typeof fs.statfsSync !== 'function') return true;
    const target = fs.existsSync(dir) ? dir : '/';
    const st = fs.statfsSync(target);
    if (!st || !st.blocks) return true;
    const usedPct = ((st.blocks - st.bavail) / st.blocks) * 100;
    return usedPct < OS_DISK_HARD_CAP_PERCENT;
  } catch {
    return true;
  }
}

export class FileBridgeOutbox {
  constructor({
    findLinkedTarget = null,
    peerFetch = null,
    recordFileTransfer = null,
    notifyFileTransfer = null,
    onBridgeEvent = null,
    metaPath = null,
    spoolDir = null,
    retryIntervalMs = 8000,
    maxFileBytes = MAX_OUTBOX_FILE_BYTES,
    diskCheckFn = null
  } = {}) {
    this.findLinkedTarget = typeof findLinkedTarget === 'function' ? findLinkedTarget : null;
    this.peerFetch = typeof peerFetch === 'function' ? peerFetch : null;
    this.recordFileTransfer = typeof recordFileTransfer === 'function' ? recordFileTransfer : null;
    this.notifyFileTransfer = typeof notifyFileTransfer === 'function' ? notifyFileTransfer : null;
    this.onBridgeEvent = typeof onBridgeEvent === 'function' ? onBridgeEvent : null;
    this.metaPath = metaPath || DEFAULT_META_PATH;
    this.spoolDir = spoolDir || DEFAULT_SPOOL_DIR;
    this.retryIntervalMs = Math.max(1000, Number(retryIntervalMs) || 8000);
    this.maxFileBytes = Math.max(1024, Number(maxFileBytes) || MAX_OUTBOX_FILE_BYTES);
    this.diskCheckFn = typeof diskCheckFn === 'function' ? diskCheckFn : () => checkDiskSafeForSpool(this.spoolDir);
    this.items = this._load();
    this.timer = null;
    this._flushing = false;
  }

  _load() {
    if (this.metaPath === DEFAULT_META_PATH) ensureDataDir();
    if (!fs.existsSync(this.metaPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.metaPath, 'utf8'));
      return Array.isArray(parsed) ? parsed.filter((x) => x && x.id && x.spoolPath) : [];
    } catch {
      return [];
    }
  }

  _save() {
    if (this.metaPath === DEFAULT_META_PATH) ensureDataDir();
    else ensureDir(path.dirname(this.metaPath));
    atomicWriteFileSync(this.metaPath, JSON.stringify(this.items, null, 2), 'utf8');
  }

  _emit(event, payload = {}) {
    try { this.onBridgeEvent?.(event, payload); } catch {}
  }

  _removeSpoolFile(spoolPath) {
    try {
      if (spoolPath && fs.existsSync(spoolPath)) fs.unlinkSync(spoolPath);
    } catch {}
  }

  _toTransferEntry(item) {
    return {
      id: item.id,
      direction: 'sent',
      fromNodeId: item.fromNodeId || '',
      fromNodeName: item.fromNodeName || 'Local',
      toNodeId: item.targetNodeId,
      toNodeName: item.targetNodeName || item.targetNodeId,
      targetNodeId: item.targetNodeId,
      projectId: item.projectId || '__inbox__',
      subDir: item.subDir || '',
      fileName: item.fileName,
      size: item.size,
      destinationName: item.projectId && item.projectId !== '__inbox__' ? item.projectId : 'Inbox',
      syncStatus: item.syncStatus || 'pending_sync',
      lastSyncError: item.lastSyncError || '',
      retryCount: item.retryCount || 0,
      queuedAt: item.createdAt,
      createdAt: item.createdAt,
      syncedAt: item.syncedAt || null
    };
  }

  start() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.flushPending().catch(() => {}), this.retryIntervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  list() {
    return this.items.slice();
  }

  enqueue({
    id = '',
    targetNodeId,
    targetNodeName = '',
    fileName,
    projectId = '__inbox__',
    subDir = '',
    buffer,
    fromNodeId = '',
    fromNodeName = '',
    error = ''
  }) {
    if (!targetNodeId || !fileName || !Buffer.isBuffer(buffer)) {
      throw new Error('Thiếu dữ liệu file outbox (targetNodeId/fileName/buffer).');
    }
    if (buffer.length > this.maxFileBytes) {
      const mb = Math.round(this.maxFileBytes / (1024 * 1024));
      throw new Error(`File vượt giới hạn ${mb} MB cho hàng đợi gửi lại.`);
    }
    if (!this.diskCheckFn()) {
      throw new Error('Ổ đĩa hệ điều hành vượt ngưỡng an toàn 80%, không thể lưu hàng đợi file.');
    }
    ensureDir(this.spoolDir);
    const itemId = String(id || `file-${crypto.randomBytes(4).toString('hex')}`).trim();
    const spoolPath = path.join(this.spoolDir, `${itemId.replace(/[^a-zA-Z0-9_-]/g, '_')}.bin`);
    atomicWriteFileSync(spoolPath, buffer);
    const now = new Date().toISOString();
    const item = {
      id: itemId,
      targetNodeId: String(targetNodeId),
      targetNodeName: String(targetNodeName || targetNodeId),
      fromNodeId: String(fromNodeId || ''),
      fromNodeName: String(fromNodeName || 'Local'),
      fileName: String(fileName),
      projectId: String(projectId || '__inbox__'),
      subDir: String(subDir || ''),
      size: buffer.length,
      spoolPath,
      syncStatus: 'pending_sync',
      lastSyncError: String(error || 'Máy đích đang offline'),
      retryCount: 1,
      nextRetryAt: Date.now() + 5000,
      createdAt: now,
      syncedAt: null
    };
    const idx = this.items.findIndex((x) => x.id === item.id);
    if (idx >= 0) this.items[idx] = item;
    else this.items.unshift(item);
    this._save();
    const transfer = this._toTransferEntry(item);
    this.recordFileTransfer?.(transfer);
    this._emit('file.updated', { transfer });
    return transfer;
  }

  async deliverSpoolItem(item) {
    if (!item || !item.id) return { ok: false, error: 'Mục hàng đợi không hợp lệ.' };
    if (!item.spoolPath || !fs.existsSync(item.spoolPath)) {
      this.items = this.items.filter((x) => x.id !== item.id);
      this._save();
      const missingTransfer = {
        ...this._toTransferEntry(item),
        syncStatus: 'failed',
        lastSyncError: 'File tạm trong hàng đợi không còn tồn tại.'
      };
      this.recordFileTransfer?.(missingTransfer);
      return { ok: false, error: missingTransfer.lastSyncError, transfer: missingTransfer };
    }
    const resolved = this.findLinkedTarget?.(item.targetNodeId, null);
    if (!resolved || !resolved.node?.online) {
      return this._markRetryFailure(item, `Máy "${item.targetNodeName || item.targetNodeId}" đang offline.`);
    }
    try {
      const fileBuf = fs.readFileSync(item.spoolPath);
      const remoteRes = await this.peerFetch(resolved, '/api/files/receive', {
        method: 'POST',
        timeoutMs: 60000,
        headers: {
          'X-File-Name': encodeURIComponent(item.fileName),
          'X-Project-Id': encodeURIComponent(item.projectId || '__inbox__'),
          'X-Sub-Dir': encodeURIComponent(item.subDir || '')
        },
        body: fileBuf
      });
      let data = null;
      try { data = await remoteRes.json(); } catch {}
      if (!remoteRes || !remoteRes.ok || !data?.transfer) {
        return this._markRetryFailure(item, data?.error || `HTTP ${remoteRes?.status || 'ERR'}`);
      }
      this._removeSpoolFile(item.spoolPath);
      this.items = this.items.filter((x) => x.id !== item.id);
      this._save();
      const nowIso = new Date().toISOString();
      const updated = {
        ...this._toTransferEntry(item),
        fileName: data.transfer.fileName || item.fileName,
        savedPath: data.transfer.savedPath,
        size: data.transfer.size ?? item.size,
        sha256: data.transfer.sha256,
        destinationName: data.transfer.destinationName || item.projectId || 'Inbox',
        syncStatus: 'synced',
        lastSyncError: '',
        syncedAt: nowIso
      };
      this.recordFileTransfer?.(updated);
      try { await this.notifyFileTransfer?.(updated); } catch {}
      this._emit('file.updated', { transfer: updated });
      return { ok: true, status: 'synced', transfer: updated };
    } catch (err) {
      return this._markRetryFailure(item, String(err?.message || 'Lỗi kết nối khi gửi file'));
    }
  }

  _markRetryFailure(item, errMsg) {
    item.retryCount = (Number(item.retryCount) || 0) + 1;
    item.syncStatus = item.retryCount >= MAX_AUTO_RETRIES ? 'failed' : 'pending_sync';
    item.lastSyncError = String(errMsg || 'Lỗi gửi file');
    const delay = Math.min(30000, 4000 * (2 ** Math.max(0, item.retryCount - 1)));
    item.nextRetryAt = Date.now() + delay;
    this._save();
    const transfer = this._toTransferEntry(item);
    this.recordFileTransfer?.(transfer);
    this._emit('file.updated', { transfer });
    return { ok: false, status: item.syncStatus, error: item.lastSyncError, transfer };
  }

  async flushPending({ force = false, targetNodeId = '' } = {}) {
    if (this._flushing) return { flushed: 0 };
    this._flushing = true;
    let flushed = 0;
    try {
      const now = Date.now();
      const expired = this.items.filter((it) => now - new Date(it.createdAt || 0).getTime() > OUTBOX_TTL_MS);
      if (expired.length > 0) {
        for (const it of expired) this._removeSpoolFile(it.spoolPath);
        const expiredIds = new Set(expired.map((x) => x.id));
        this.items = this.items.filter((x) => !expiredIds.has(x.id));
        this._save();
      }
      const due = this.items.filter((it) => {
        if (targetNodeId && it.targetNodeId !== targetNodeId) return false;
        const statusOk = it.syncStatus === 'pending_sync' || (force && it.syncStatus === 'failed');
        const timeOk = force || Boolean(targetNodeId) || !it.nextRetryAt || it.nextRetryAt <= now;
        return statusOk && timeOk;
      });
      for (const item of due) {
        const res = await this.deliverSpoolItem(item);
        if (res.ok) flushed += 1;
      }
      return { flushed };
    } finally {
      this._flushing = false;
    }
  }

  async retryById(id) {
    const item = this.items.find((x) => x.id === id);
    if (!item) return { ok: false, notFound: true, error: 'Không tìm thấy file trong hàng đợi gửi lại.' };
    item.retryCount = 0;
    item.nextRetryAt = null;
    item.lastSyncError = '';
    item.syncStatus = 'syncing';
    this._save();
    this.recordFileTransfer?.(this._toTransferEntry(item));
    return this.deliverSpoolItem(item);
  }
}

export async function handleBridgeSyncRoutes(req, res, ctx = {}) {
  const {
    phase,
    pathname,
    url,
    sendJson,
    readJsonBody,
    bridge,
    fileBridgeOutbox,
    listInboxFiles,
    getFilesLog,
    config
  } = ctx;
  if (phase !== 'auth') return false;

  if (req.method === 'GET' && pathname === '/api/mesh/bridge/sync') {
    const localOnly = url?.searchParams?.get('localOnly') === '1';
    if (!localOnly && bridge && typeof bridge.pullSyncFromHub === 'function') {
      await Promise.race([
        bridge.pullSyncFromHub().catch(() => {}),
        new Promise((r) => setTimeout(r, 3500))
      ]);
    }
    if (!localOnly && fileBridgeOutbox && typeof fileBridgeOutbox.flushPending === 'function') {
      fileBridgeOutbox.flushPending().catch(() => {});
    }
    const filesHistory = typeof getFilesLog === 'function' ? getFilesLog().slice(0, 40) : [];
    const inboxFiles = typeof listInboxFiles === 'function' && config ? listInboxFiles(config) : [];
    sendJson(res, 200, {
      ok: true,
      bridge: bridge ? bridge.getState() : { notes: [] },
      inboxFiles,
      filesHistory,
      pendingFiles: fileBridgeOutbox ? fileBridgeOutbox.list().length : 0,
      serverTime: new Date().toISOString()
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mesh/bridge/retry') {
    const body = await readJsonBody(req);
    const kind = String(body?.kind || '').trim().toLowerCase();
    const id = String(body?.id || '').trim();
    if (!kind || !id) {
      sendJson(res, 400, { ok: false, error: 'Thiếu kind (note|file) hoặc id.' });
      return true;
    }
    if (kind === 'note') {
      if (!bridge || typeof bridge.retryNote !== 'function') {
        sendJson(res, 503, { ok: false, error: 'BridgeManager chưa sẵn sàng.' });
        return true;
      }
      const result = await bridge.retryNote(id);
      sendJson(res, result.notFound ? 404 : 200, {
        ok: Boolean(result.ok),
        note: result.note || null,
        error: result.error || ''
      });
      return true;
    }
    if (kind === 'file') {
      if (!fileBridgeOutbox || typeof fileBridgeOutbox.retryById !== 'function') {
        sendJson(res, 503, { ok: false, error: 'FileBridgeOutbox chưa sẵn sàng.' });
        return true;
      }
      const result = await fileBridgeOutbox.retryById(id);
      sendJson(res, result.notFound ? 404 : 200, {
        ok: Boolean(result.ok),
        transfer: result.transfer || null,
        error: result.error || ''
      });
      return true;
    }
    sendJson(res, 400, { ok: false, error: `Loại đồng bộ không hợp lệ: ${kind}` });
    return true;
  }

  return false;
}
