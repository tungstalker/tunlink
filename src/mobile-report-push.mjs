import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, safeAtomicWriteJsonFile } from './config.mjs';

export const MOBILE_REPORTS_PATH = path.join(DATA_DIR, 'mobile-reports.json');
export const MAX_PENDING_REPORTS_PER_NODE = 25;

export const MOBILE_REPORT_CATEGORIES = Object.freeze([
  'dailyTasks',
  'overnightEvolution',
  'swarmTasks',
  'alerts'
]);

export const DEFAULT_MOBILE_REPORT_SETTINGS = Object.freeze({
  enabled: true,
  channels: Object.freeze({
    dailyTasks: true,
    overnightEvolution: true,
    swarmTasks: true,
    alerts: true
  }),
  targetNodeIds: Object.freeze([]),
  maxStoredReports: 100
});

function cloneDefaultSettings() {
  return {
    enabled: DEFAULT_MOBILE_REPORT_SETTINGS.enabled,
    channels: { ...DEFAULT_MOBILE_REPORT_SETTINGS.channels },
    targetNodeIds: [],
    maxStoredReports: DEFAULT_MOBILE_REPORT_SETTINGS.maxStoredReports
  };
}

export function isEmptyOvernightReport(report = {}) {
  if (!report || typeof report !== 'object') return false;
  const isOvernight = report.category === 'overnightEvolution' || report.source === 'overnight-evolver' || /Overnight Evolver/i.test(String(report.title || ''));
  if (!isOvernight) return false;
  const text = `${report.title || ''} ${report.summary || ''} ${report.body || ''}`;
  return /Test:\s*0\/0\b/i.test(text) && !/Đề xuất an toàn:\s*[1-9]/i.test(text);
}

function normalizeCategory(raw) {
  const s = String(raw || '').trim();
  if (MOBILE_REPORT_CATEGORIES.includes(s)) return s;
  const low = s.toLowerCase();
  if (low.includes('daily')) return 'dailyTasks';
  if (low.includes('overnight') || low.includes('evolve') || low.includes('evol')) return 'overnightEvolution';
  if (low.includes('swarm') || low.includes('job') || low.includes('matrix')) return 'swarmTasks';
  if (low.includes('alert') || low.includes('disk') || low.includes('heal') || low.includes('err') || low.includes('warn')) return 'alerts';
  return 'dailyTasks';
}

function normalizeSeverity(raw) {
  const low = String(raw || '').trim().toLowerCase();
  if (low === 'critical' || low === 'error') return 'error';
  if (low === 'warn' || low === 'warning') return 'warning';
  if (low === 'ok' || low === 'done' || low === 'success') return 'success';
  return 'info';
}

function sanitizeSettings(input = {}, base = cloneDefaultSettings()) {
  const merged = {
    enabled: typeof input?.enabled === 'boolean' ? input.enabled : Boolean(base.enabled),
    channels: {
      dailyTasks: typeof input?.channels?.dailyTasks === 'boolean' ? input.channels.dailyTasks : Boolean(base.channels.dailyTasks),
      overnightEvolution: typeof input?.channels?.overnightEvolution === 'boolean' ? input.channels.overnightEvolution : Boolean(base.channels.overnightEvolution),
      swarmTasks: typeof input?.channels?.swarmTasks === 'boolean' ? input.channels.swarmTasks : Boolean(base.channels.swarmTasks),
      alerts: typeof input?.channels?.alerts === 'boolean' ? input.channels.alerts : Boolean(base.channels.alerts)
    },
    targetNodeIds: Array.isArray(input?.targetNodeIds)
      ? Array.from(new Set(input.targetNodeIds.map((id) => String(id || '').trim()).filter(Boolean)))
      : (Array.isArray(base.targetNodeIds) ? [...base.targetNodeIds] : []),
    maxStoredReports: Math.min(500, Math.max(10, Number(input?.maxStoredReports ?? base.maxStoredReports) || 100))
  };
  return merged;
}

export class MobileReportPushManager {
  constructor({
    storagePath = MOBILE_REPORTS_PATH,
    getConfig = () => ({}),
    agentTunnel = null,
    nowProvider = () => Date.now(),
    fsImpl = fs
  } = {}) {
    this.storagePath = storagePath;
    this.getConfig = getConfig;
    this.agentTunnel = agentTunnel;
    this.nowProvider = nowProvider;
    this.fsImpl = fsImpl;

    this.state = {
      settings: cloneDefaultSettings(),
      reports: [],
      pendingByNode: {}
    };
    this._load();
  }

  _load() {
    if (!this.storagePath) return;
    try {
      if (!this.fsImpl.existsSync(this.storagePath)) return;
      const raw = JSON.parse(this.fsImpl.readFileSync(this.storagePath, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.state.settings = sanitizeSettings(raw.settings || {}, cloneDefaultSettings());
        const rawReports = Array.isArray(raw.reports) ? raw.reports.slice(0, this.state.settings.maxStoredReports) : [];
        const cleanedReports = rawReports.filter((r) => !isEmptyOvernightReport(r));
        this.state.reports = cleanedReports;
        const shouldResave = cleanedReports.length !== rawReports.length;
        const pending = {};
        if (raw.pendingByNode && typeof raw.pendingByNode === 'object' && !Array.isArray(raw.pendingByNode)) {
          for (const [nodeId, list] of Object.entries(raw.pendingByNode)) {
            if (!nodeId || !Array.isArray(list)) continue;
            pending[nodeId] = list.slice(-MAX_PENDING_REPORTS_PER_NODE);
          }
        }
        this.state.pendingByNode = pending;
        if (shouldResave) this._save();
      }
    } catch {
      this.state = {
        settings: cloneDefaultSettings(),
        reports: [],
        pendingByNode: {}
      };
    }
  }

  _save() {
    if (!this.storagePath) return;
    try {
      safeAtomicWriteJsonFile(this.storagePath, JSON.stringify(this.state, null, 2), {
        fsImpl: this.fsImpl
      });
    } catch (err) {
      console.warn(`[mobile-report-push] Lưu dữ liệu báo cáo thất bại: ${err?.message || err}`);
    }
  }

  _isMobilePeer(nodeId, peer = null, profile = null) {
    const cfg = this.getConfig() || {};
    const p = peer || cfg.trustedPeers?.[nodeId] || null;
    const prof = profile || this.agentTunnel?.getProfile?.(nodeId) || null;

    const platform = String(prof?.platform || p?.platform || '').trim().toLowerCase();
    const deviceType = String(prof?.deviceType || p?.deviceType || '').trim().toLowerCase();
    if (platform === 'android' || platform === 'ios') return true;
    if (deviceType === 'mobile' || deviceType === 'phone' || deviceType === 'tablet') return true;

    const caps = [
      ...(Array.isArray(p?.capabilities) ? p.capabilities : []),
      ...(Array.isArray(prof?.capabilities) ? prof.capabilities : [])
    ].map((c) => String(c || '').trim().toLowerCase());
    return caps.includes('android') || caps.includes('mobile');
  }

  _listMobileDevices() {
    const cfg = this.getConfig() || {};
    const trusted = cfg.trustedPeers || {};
    const candidateIds = new Set(Object.keys(trusted));

    if (typeof this.agentTunnel?.getAllSessions === 'function') {
      for (const s of this.agentTunnel.getAllSessions() || []) {
        if (s?.nodeId) candidateIds.add(s.nodeId);
      }
    }

    const out = [];
    for (const nodeId of candidateIds) {
      const peer = trusted[nodeId] || null;
      const profile = this.agentTunnel?.getProfile?.(nodeId) || null;
      if (!this._isMobilePeer(nodeId, peer, profile)) continue;
      const connected = Boolean(this.agentTunnel?.hasSession?.(nodeId));
      const pendingCount = Array.isArray(this.state.pendingByNode[nodeId])
        ? this.state.pendingByNode[nodeId].length
        : 0;
      out.push({
        nodeId,
        nodeName: profile?.nodeName || peer?.nodeName || nodeId,
        platform: profile?.platform || peer?.platform || 'android',
        deviceType: profile?.deviceType || peer?.deviceType || 'mobile',
        connected,
        pendingCount
      });
    }
    return out;
  }

  _resolveTargetMobileNodeIds(explicitTargets = null) {
    const allMobile = this._listMobileDevices().map((d) => d.nodeId);
    const hasExplicit = Array.isArray(explicitTargets) && explicitTargets.length > 0;
    const filterList = hasExplicit
      ? explicitTargets.map((id) => String(id || '').trim()).filter(Boolean)
      : (Array.isArray(this.state.settings.targetNodeIds) ? this.state.settings.targetNodeIds : []);
    if (!filterList.length) return allMobile;
    const allowed = new Set(filterList);
    return allMobile.filter((id) => allowed.has(id));
  }

  pushReport({
    category = 'dailyTasks',
    title = '',
    summary = '',
    body = '',
    severity = 'info',
    source = 'tunlink',
    meta = {},
    targetNodeIds = null,
    bypassChannelCheck = false
  } = {}) {
    const cat = normalizeCategory(category);
    if (isEmptyOvernightReport({ category: cat, title, summary, body, source })) {
      return { ok: true, skipped: 'empty_overnight_report', category: cat, report: null, pushedNodes: [], queuedNodes: [] };
    }
    if (!bypassChannelCheck) {
      if (!this.state.settings.enabled) {
        return { ok: true, skipped: 'disabled', category: cat, report: null, pushedNodes: [], queuedNodes: [] };
      }
      if (!this.state.settings.channels[cat]) {
        return { ok: true, skipped: 'channel_disabled', category: cat, report: null, pushedNodes: [], queuedNodes: [] };
      }
    }

    const nowMs = Number(this.nowProvider()) || Date.now();
    const rawBody = String(body || summary || '').trim();
    const cleanBody = rawBody.slice(0, 4000);
    const cleanSummary = String(summary || rawBody.replace(/\s+/g, ' ')).trim().slice(0, 360);
    const cleanTitle = String(title || 'Báo cáo AI TunLink').trim().slice(0, 140);

    const report = {
      id: `mrp-${nowMs}-${crypto.randomBytes(3).toString('hex')}`,
      category: cat,
      title: cleanTitle,
      summary: cleanSummary,
      body: cleanBody,
      severity: normalizeSeverity(severity),
      source: String(source || 'tunlink').slice(0, 64),
      meta: (meta && typeof meta === 'object' && !Array.isArray(meta)) ? meta : {},
      createdAt: new Date(nowMs).toISOString(),
      read: false,
      deliveredTo: [],
      queuedFor: []
    };

    const targets = this._resolveTargetMobileNodeIds(targetNodeIds);
    const pushedNodes = [];
    const queuedNodes = [];

    for (const nodeId of targets) {
      const online = Boolean(this.agentTunnel?.hasSession?.(nodeId));
      const delivered = online && typeof this.agentTunnel?.pushAiReport === 'function'
        ? Boolean(this.agentTunnel.pushAiReport(nodeId, report))
        : false;
      if (delivered) {
        pushedNodes.push(nodeId);
        report.deliveredTo.push(nodeId);
      } else {
        const list = Array.isArray(this.state.pendingByNode[nodeId])
          ? this.state.pendingByNode[nodeId]
          : [];
        list.push(report);
        this.state.pendingByNode[nodeId] = list.slice(-MAX_PENDING_REPORTS_PER_NODE);
        queuedNodes.push(nodeId);
        report.queuedFor.push(nodeId);
      }
    }

    this.state.reports.unshift(report);
    const maxStored = Math.min(500, Math.max(10, Number(this.state.settings.maxStoredReports) || 100));
    if (this.state.reports.length > maxStored) {
      this.state.reports = this.state.reports.slice(0, maxStored);
    }

    this._save();
    return {
      ok: true,
      category: cat,
      report,
      pushedNodes,
      queuedNodes
    };
  }

  flushPendingForNode(nodeId) {
    const id = String(nodeId || '').trim();
    if (!id) return { ok: false, flushed: 0, remaining: 0 };
    const queue = Array.isArray(this.state.pendingByNode[id]) ? this.state.pendingByNode[id] : [];
    if (!queue.length) return { ok: true, flushed: 0, remaining: 0 };
    if (!this.agentTunnel?.hasSession?.(id) || typeof this.agentTunnel?.pushAiReport !== 'function') {
      return { ok: false, flushed: 0, remaining: queue.length };
    }

    let flushed = 0;
    const remaining = [];
    let failed = false;
    for (const report of queue) {
      if (failed) {
        remaining.push(report);
        continue;
      }
      const sent = Boolean(this.agentTunnel.pushAiReport(id, report));
      if (sent) {
        flushed += 1;
        const stored = this.state.reports.find((r) => r.id === report.id);
        if (stored) {
          if (!Array.isArray(stored.deliveredTo)) stored.deliveredTo = [];
          if (!stored.deliveredTo.includes(id)) stored.deliveredTo.push(id);
          if (Array.isArray(stored.queuedFor)) {
            stored.queuedFor = stored.queuedFor.filter((x) => x !== id);
          }
        }
      } else {
        failed = true;
        remaining.push(report);
      }
    }

    if (remaining.length) {
      this.state.pendingByNode[id] = remaining.slice(-MAX_PENDING_REPORTS_PER_NODE);
    } else {
      delete this.state.pendingByNode[id];
    }

    if (flushed > 0) this._save();
    return { ok: true, flushed, remaining: remaining.length };
  }

  updateSettings(patch = {}) {
    this.state.settings = sanitizeSettings(patch, this.state.settings);
    const maxStored = Math.min(500, Math.max(10, Number(this.state.settings.maxStoredReports) || 100));
    if (this.state.reports.length > maxStored) {
      this.state.reports = this.state.reports.slice(0, maxStored);
    }
    this._save();
    return this.getStatus();
  }

  markRead({ id = '', all = false } = {}) {
    let changed = 0;
    if (all) {
      for (const r of this.state.reports) {
        if (!r.read) {
          r.read = true;
          changed += 1;
        }
      }
    } else if (id) {
      const target = this.state.reports.find((r) => r.id === id);
      if (target && !target.read) {
        target.read = true;
        changed = 1;
      }
    }
    if (changed > 0) this._save();
    return {
      ok: true,
      changed,
      unreadCount: this.state.reports.filter((r) => !r.read).length
    };
  }

  clearReports({ keepLatest = 0, clearPending = false } = {}) {
    const keep = Math.max(0, Math.floor(Number(keepLatest) || 0));
    const prev = this.state.reports.length;
    this.state.reports = keep > 0 ? this.state.reports.slice(0, keep) : [];
    const removed = Math.max(0, prev - this.state.reports.length);
    if (clearPending) this.state.pendingByNode = {};
    this._save();
    return { ok: true, removed, totalReports: this.state.reports.length };
  }

  getStatus() {
    const mobileDevices = this._listMobileDevices();
    const connectedMobileNodes = mobileDevices.filter((d) => d.connected).map((d) => d.nodeId);
    const pendingCounts = {};
    for (const [nodeId, list] of Object.entries(this.state.pendingByNode)) {
      if (Array.isArray(list) && list.length > 0) pendingCounts[nodeId] = list.length;
    }
    return {
      ok: true,
      enabled: this.state.settings.enabled,
      settings: {
        ...this.state.settings,
        channels: { ...this.state.settings.channels },
        targetNodeIds: [...this.state.settings.targetNodeIds]
      },
      unreadCount: this.state.reports.filter((r) => !r.read).length,
      totalReports: this.state.reports.length,
      connectedMobileNodes,
      mobileDevices,
      pendingCounts,
      reports: this.state.reports
    };
  }
}
