import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';

export const WORKLOG_PATH = path.join(DATA_DIR, 'worklog.json');
const MAX_WORKLOG_ENTRIES = 500;

export function loadWorklog() {
  ensureDataDir();
  if (!fs.existsSync(WORKLOG_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(WORKLOG_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveWorklog(entries) {
  ensureDataDir();
  fs.writeFileSync(WORKLOG_PATH, JSON.stringify((entries || []).slice(0, MAX_WORKLOG_ENTRIES), null, 2), 'utf8');
}

export function getFileSizeSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) return fs.statSync(filePath).size;
  } catch {}
  return 0;
}

export class WorkLogManager {
  constructor({ getConfig, getOnlinePeers, peerAuthHeaders }) {
    this.getConfig = getConfig;
    this.getOnlinePeers = getOnlinePeers;
    this.peerAuthHeaders = peerAuthHeaders;
    this.entries = loadWorklog();
  }

  list({ limit = 80, nodeId = '', status = '' } = {}) {
    let items = this.entries;
    if (nodeId) items = items.filter((e) => e.nodeId === nodeId || e.nodeName === nodeId);
    if (status) items = items.filter((e) => e.status === status);
    return items.slice(0, Math.max(1, Math.min(200, Number(limit) || 80)));
  }

  addReport({
    nodeId = '',
    nodeName = '',
    agent = '',
    engine = '',
    model = '',
    title = '',
    report = '',
    status = 'done',
    projectName = '',
    durationMs = 0,
    modifiedFiles = [],
    source = 'ai-report',
    broadcast = true
  } = {}) {
    const cfg = this.getConfig();
    const cleanReport = String(report || '').trim();
    const cleanTitle = String(title || '').trim();
    if (!cleanReport && !cleanTitle) {
      throw new Error('Nội dung báo cáo công việc không được để trống.');
    }

    const entry = {
      id: `wlog-${crypto.randomBytes(5).toString('hex')}`,
      nodeId: String(nodeId || cfg.nodeId || ''),
      nodeName: String(nodeName || cfg.nodeName || 'Node'),
      agent: String(agent || model || engine || 'AI Agent').slice(0, 80),
      engine: String(engine || '').slice(0, 40),
      model: String(model || '').slice(0, 80),
      title: (cleanTitle || cleanReport.split('\n')[0] || 'Báo cáo hoàn thành công việc').slice(0, 140),
      report: cleanReport.slice(0, 8000),
      status: ['done', 'error', 'warning', 'info'].includes(status) ? status : 'done',
      projectName: String(projectName || '').slice(0, 100),
      durationMs: Math.max(0, Number(durationMs) || 0),
      modifiedFiles: Array.isArray(modifiedFiles) ? modifiedFiles.slice(0, 30).map((f) => String(f)) : [],
      source: String(source || 'ai-report').slice(0, 40),
      createdAt: new Date().toISOString()
    };

    this.entries.unshift(entry);
    if (this.entries.length > MAX_WORKLOG_ENTRIES) {
      this.entries = this.entries.slice(0, MAX_WORKLOG_ENTRIES);
    }
    saveWorklog(this.entries);

    if (broadcast) {
      this.broadcastReport(entry).catch(() => {});
    }
    return entry;
  }

  receiveReport(entry) {
    if (!entry || !entry.id) return null;
    if (this.entries.some((e) => e.id === entry.id)) return entry;
    const sanitized = {
      id: String(entry.id).slice(0, 64),
      nodeId: String(entry.nodeId || ''),
      nodeName: String(entry.nodeName || 'Peer'),
      agent: String(entry.agent || entry.model || entry.engine || 'AI Agent').slice(0, 80),
      engine: String(entry.engine || '').slice(0, 40),
      model: String(entry.model || '').slice(0, 80),
      title: String(entry.title || 'Báo cáo công việc').slice(0, 140),
      report: String(entry.report || '').slice(0, 8000),
      status: ['done', 'error', 'warning', 'info'].includes(entry.status) ? entry.status : 'done',
      projectName: String(entry.projectName || '').slice(0, 100),
      durationMs: Math.max(0, Number(entry.durationMs) || 0),
      modifiedFiles: Array.isArray(entry.modifiedFiles) ? entry.modifiedFiles.slice(0, 30).map((f) => String(f)) : [],
      source: String(entry.source || 'peer-sync').slice(0, 40),
      createdAt: entry.createdAt || new Date().toISOString()
    };
    this.entries.unshift(sanitized);
    this.entries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    if (this.entries.length > MAX_WORKLOG_ENTRIES) {
      this.entries = this.entries.slice(0, MAX_WORKLOG_ENTRIES);
    }
    saveWorklog(this.entries);
    return sanitized;
  }

  deleteReport(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) {
      saveWorklog(this.entries);
      return true;
    }
    return false;
  }

  clearAll() {
    const count = this.entries.length;
    this.entries = [];
    saveWorklog(this.entries);
    return count;
  }

  pruneOlderThanDays(days) {
    const d = Math.max(1, Number(days) || 14);
    const cutoff = Date.now() - d * 24 * 60 * 60 * 1000;
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => {
      const ts = new Date(e.createdAt || 0).getTime();
      return !ts || ts >= cutoff;
    });
    const removed = before - this.entries.length;
    if (removed > 0) saveWorklog(this.entries);
    return removed;
  }

  async broadcastReport(entry) {
    const peers = this.getOnlinePeers ? this.getOnlinePeers() : [];
    await Promise.all(
      peers.map(async ({ baseUrl, peer }) => {
        if (!baseUrl) return;
        try {
          const controller = new AbortController();
          const t = setTimeout(() => controller.abort(), 3500);
          await fetch(`${baseUrl}/api/worklog/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(peer) },
            body: JSON.stringify(entry),
            signal: controller.signal
          });
          clearTimeout(t);
        } catch {
          // peer unreachable or older version
        }
      })
    );
  }
}
