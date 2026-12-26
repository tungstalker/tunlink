import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { getClipboardText, setClipboardText } from './control.mjs';

const NOTES_PATH = path.join(DATA_DIR, 'notes.history.json');

function hashText(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

export function loadNotes() {
  ensureDataDir();
  if (!fs.existsSync(NOTES_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(NOTES_PATH, 'utf8'));
  } catch {
    return [];
  }
}

export function saveNotes(items) {
  ensureDataDir();
  atomicWriteFileSync(NOTES_PATH, JSON.stringify(items.slice(0, 100), null, 2), 'utf8');
}

export class BridgeManager {
  constructor({ getConfig, getOnlinePeers, peerAuthHeaders }) {
    this.getConfig = getConfig;
    this.getOnlinePeers = getOnlinePeers;
    this.peerAuthHeaders = peerAuthHeaders;
    this.notes = loadNotes();
    this.timer = null;
    this.lastLocalClipHash = '';
    this.lastRemoteClipHash = '';
    this.lastSyncedText = '';
    this.lastSyncedFrom = '';
    this.lastSyncedAt = null;
    this.polling = false;
  }

  start() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.tickClipboardSync(), 2400);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  getState() {
    const cfg = this.getConfig();
    return {
      clipboardSync: Boolean(cfg.clipboardSync),
      lastSyncedFrom: this.lastSyncedFrom,
      lastSyncedAt: this.lastSyncedAt,
      lastSyncedPreview: this.lastSyncedText ? this.lastSyncedText.slice(0, 120) : '',
      notes: this.notes.slice(0, 40)
    };
  }

  addLocalNote(text, fromNodeId, fromNodeName) {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('Nội dung ghi chú không được để trống.');
    const entry = {
      id: `note-${crypto.randomBytes(5).toString('hex')}`,
      fromNodeId,
      fromNodeName,
      text: clean.slice(0, 20000),
      isUrl: /^https?:\/\/\S+$/i.test(clean),
      createdAt: new Date().toISOString()
    };
    this.notes.unshift(entry);
    if (this.notes.length > 100) this.notes = this.notes.slice(0, 100);
    saveNotes(this.notes);
    return entry;
  }

  receiveNote(entry) {
    if (!entry?.id || !entry?.text) return null;
    if (this.notes.some((n) => n.id === entry.id)) return entry;
    this.notes.unshift(entry);
    if (this.notes.length > 100) this.notes = this.notes.slice(0, 100);
    saveNotes(this.notes);
    return entry;
  }

  deleteNote(id) {
    this.notes = this.notes.filter((n) => n.id !== id);
    saveNotes(this.notes);
  }

  clearNotes() {
    const count = this.notes.length;
    this.notes = [];
    saveNotes(this.notes);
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
    if (removed > 0) saveNotes(this.notes);
    return removed;
  }

  async broadcastNote(entry) {
    const peers = this.getOnlinePeers();
    await Promise.all(
      peers.map(async ({ baseUrl, peer }) => {
        if (!baseUrl) return;
        try {
          const controller = new AbortController();
          const t = setTimeout(() => controller.abort(), 3500);
          await fetch(`${baseUrl}/api/bridge/note`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(peer) },
            body: JSON.stringify(entry),
            signal: controller.signal
          });
          clearTimeout(t);
        } catch {
          // peer unreachable
        }
      })
    );
  }

  async receiveClipboard(text, fromNodeName) {
    const cfg = this.getConfig();
    if (!cfg.clipboardSync) return { ok: true, applied: false };
    const clean = String(text || '');
    if (!clean || clean.length > 200000) return { ok: true, applied: false };

    const h = hashText(clean);
    if (h === this.lastLocalClipHash || h === this.lastRemoteClipHash) {
      return { ok: true, applied: false };
    }
    this.lastRemoteClipHash = h;
    this.lastLocalClipHash = h;
    this.lastSyncedText = clean;
    this.lastSyncedFrom = fromNodeName;
    this.lastSyncedAt = new Date().toISOString();

    try {
      await setClipboardText(clean);
      return { ok: true, applied: true };
    } catch {
      return { ok: false, applied: false };
    }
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
      if (!this.lastLocalClipHash) {
        // Initialize baseline without broadcasting stale clipboard on startup
        this.lastLocalClipHash = h;
        return;
      }
      if (h === this.lastLocalClipHash || h === this.lastRemoteClipHash) return;

      this.lastLocalClipHash = h;
      this.lastSyncedText = text;
      this.lastSyncedFrom = cfg.nodeName;
      this.lastSyncedAt = new Date().toISOString();

      await Promise.all(
        peers.map(async ({ baseUrl, peer }) => {
          if (!baseUrl) return;
          try {
            const controller = new AbortController();
            const t = setTimeout(() => controller.abort(), 3000);
            await fetch(`${baseUrl}/api/bridge/clipboard`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(peer) },
              body: JSON.stringify({ text }),
              signal: controller.signal
            });
            clearTimeout(t);
          } catch {}
        })
      );
    } catch {
      // clipboard temporarily unavailable
    } finally {
      this.polling = false;
    }
  }
}
