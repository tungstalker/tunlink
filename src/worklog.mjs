import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

export const WORKLOG_PATH = path.join(DATA_DIR, 'worklog.json');
export const MAX_WORKLOG_ENTRIES = 500;

export function localDateKeyFromValue(val = new Date()) {
  const dt = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftLocalDateKey(daysOffset = 0, base = new Date()) {
  const dt = base instanceof Date ? new Date(base.getTime()) : new Date(base);
  if (!Number.isFinite(dt.getTime())) return '';
  dt.setDate(dt.getDate() + Number(daysOffset || 0));
  return localDateKeyFromValue(dt);
}

const ANOMALY_RULES = [
  {
    code: 'placeholder-overwrite',
    severity: 'error',
    label: 'Ghi đè nội dung mẫu / placeholder',
    re: /TOÀN BỘ nội dung file mới|Nội dung mới hoặc đã chỉnh sửa|file_bị_lỗi\.js/i
  },
  {
    code: 'path-escape',
    severity: 'error',
    label: 'Đường dẫn vượt phạm vi dự án (Path escapes)',
    re: /Path escapes project root/i
  },
  {
    code: 'missing-tool-access',
    severity: 'warning',
    label: 'AI báo thiếu quyền/công cụ đọc-ghi file',
    re: /không có công cụ đọc\/?ghi|không có quyền đọc trực tiếp|không thể truy cập thực tế|no output produced|run ended with no output|không có kết quả.*được đính kèm|không có dữ liệu kết quả kiểm tra thật/i
  },
  {
    code: 'runtime-crash',
    severity: 'error',
    label: 'Lỗi thực thi / Runtime hoặc HTTP 500',
    re: /Cannot find module|SyntaxError:|ReferenceError:|TypeError:|is not recognized as an internal or external command|Command failed:|HTTP\/1\.[01]\s+500|Internal Server Error|AI Hub error \(404\)|not found.*model|UND_ERR_HEADERS_TIMEOUT|ECONNREFUSED/i
  },
  {
    code: 'timeout-reaped',
    severity: 'warning',
    label: 'Tác vụ quá thời gian / bị ngắt giữa chừng',
    re: /Quá thời gian xử lý \(auto-reaped\)|Local AI bị ngắt giữa chừng|dừng vì hết ngữ cảnh\/num_ctx|Unknown cmd/i
  },
  {
    code: 'raw-json-output',
    severity: 'warning',
    label: 'Phản hồi JSON thô chưa được thực thi',
    re: /^\s*\{\s*"mode"\s*:\s*"delegate"/i
  }
];

export function analyzeWorklogEntryHealth(entry) {
  if (!entry || typeof entry !== 'object') {
    return { hasAnomaly: false, suggestedStatus: 'done', reasonCode: '', reasonLabel: '' };
  }
  const st = String(entry.status || 'done');
  const title = String(entry.title || '');
  const report = String(entry.report || '');
  const combined = `${title}\n${report}`;

  // Contradictory Swarm Lead report: marked error yet text starts with "✅ Hoàn thành"
  if (st === 'error' && /^✅\s*\*\*Hoàn thành điều phối/i.test(report.trim())) {
    return {
      hasAnomaly: true,
      suggestedStatus: 'error',
      reasonCode: 'contradictory-lead-summary',
      reasonLabel: 'Log lỗi nhưng tiêu đề báo cáo ghi "✅ Hoàn thành điều phối"'
    };
  }

  // Only flag hidden anomalies when status was reported as 'done' (or missing)
  if (st !== 'done') {
    return { hasAnomaly: false, suggestedStatus: st, reasonCode: '', reasonLabel: '' };
  }

  // Skip entries that are merely describing a past bugfix prompt/report cleanly without real runtime failure traces
  const hasRealFailureTrace = /(❌\s*\*\*\[W\d+\]|Lỗi khi thực thi:|Cannot find module|Command failed:|is not recognized|no output produced|Path escapes project root|không có công cụ đọc\/?ghi|Quá thời gian xử lý \(auto-reaped\)|HTTP\/1\.[01]\s+500|AI Hub error \(404\))/i.test(report);
  const isFixReport = /^(Tự sửa lỗi:|Sửa lỗi|Đã sửa|Fixed|\[T\d+\]|Wire )/i.test(title.trim()) ||
    (/^✅\s*\*\*Hoàn thành điều phối/i.test(report.trim()) && /(Sửa lỗi|fix bug|khắc phục)/i.test(report));
  if (isFixReport && !hasRealFailureTrace) {
    return { hasAnomaly: false, suggestedStatus: 'done', reasonCode: '', reasonLabel: '' };
  }

  for (const rule of ANOMALY_RULES) {
    if (rule.re.test(combined)) {
      return {
        hasAnomaly: true,
        suggestedStatus: rule.severity,
        reasonCode: rule.code,
        reasonLabel: rule.label
      };
    }
  }

  // Check Swarm Lead summary containing failed workers ("❌ **[W...") while status is 'done'
  if (entry.source === 'swarm-lead' && /❌\s*\*\*\[W\d+\]/i.test(report)) {
    return {
      hasAnomaly: true,
      suggestedStatus: 'warning',
      reasonCode: 'partial-worker-failure',
      reasonLabel: 'Swarm Lead báo hoàn thành nhưng có worker con bị ❌ lỗi'
    };
  }

  return { hasAnomaly: false, suggestedStatus: 'done', reasonCode: '', reasonLabel: '' };
}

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
  atomicWriteFileSync(WORKLOG_PATH, JSON.stringify((entries || []).slice(0, MAX_WORKLOG_ENTRIES), null, 2), 'utf8');
}

export function getFileSizeSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) return fs.statSync(filePath).size;
  } catch {}
  return 0;
}

export class WorkLogManager {
  constructor({ getConfig, getOnlinePeers, peerAuthHeaders, nowProvider = null }) {
    this.getConfig = getConfig;
    this.getOnlinePeers = getOnlinePeers;
    this.peerAuthHeaders = peerAuthHeaders;
    this.nowProvider = typeof nowProvider === 'function' ? nowProvider : () => new Date();
    this.entries = loadWorklog();
  }

  _now() {
    return this.nowProvider();
  }

  _matchesFilters(entry, { nodeId = '', status = '', range = '', date = '', q = '' } = {}, now = this._now()) {
    if (nodeId) {
      const nLower = String(nodeId).trim().toLowerCase();
      const matchId = String(entry.nodeId || '').toLowerCase() === nLower;
      const matchName = String(entry.nodeName || '').toLowerCase() === nLower;
      if (!matchId && !matchName) return false;
    }

    const st = String(entry.status || 'done');
    const health = analyzeWorklogEntryHealth(entry);

    if (status === 'issues') {
      if (st !== 'error' && st !== 'warning' && !health.hasAnomaly) return false;
    } else if (status === 'anomaly') {
      if (!health.hasAnomaly) return false;
    } else if (status) {
      if (st !== status) return false;
    }

    const todayKey = localDateKeyFromValue(now);
    const yesterdayKey = shiftLocalDateKey(-1, now);
    const effectiveRange = String(range || '').trim().toLowerCase();
    const effectiveDate = String(date || '').trim();
    const entryDayKey = localDateKeyFromValue(entry.createdAt);

    if (effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
      if (entryDayKey !== effectiveDate) return false;
    } else if (effectiveRange === 'today') {
      if (entryDayKey !== todayKey) return false;
    } else if (effectiveRange === 'yesterday') {
      if (entryDayKey !== yesterdayKey) return false;
    } else if (effectiveRange === '7d') {
      const ts = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
      if (!ts || now.getTime() - ts > 7 * 86400000) return false;
    } else if (effectiveRange === '30d') {
      const ts = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
      if (!ts || now.getTime() - ts > 30 * 86400000) return false;
    }

    const query = String(q || '').trim().toLowerCase();
    if (query) {
      const hay = [
        entry.title,
        entry.report,
        entry.nodeName,
        entry.agent,
        entry.model,
        entry.engine,
        entry.projectName,
        entry.source,
        health.reasonLabel,
        ...(Array.isArray(entry.modifiedFiles) ? entry.modifiedFiles : [])
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }

    return true;
  }

  getSummary(now = this._now()) {
    const todayKey = localDateKeyFromValue(now);
    const yesterdayKey = shiftLocalDateKey(-1, now);
    const summary = {
      totalAll: this.entries.length,
      todayKey,
      yesterdayKey,
      todayCount: 0,
      yesterdayCount: 0,
      done: 0,
      warning: 0,
      error: 0,
      info: 0,
      issuesCount: 0,
      anomalyCount: 0,
      nodes: [],
      availableDates: []
    };
    const nodeSet = new Set();
    const dateSet = new Set();
    for (const e of this.entries) {
      if (e.nodeName) nodeSet.add(e.nodeName);
      const dayKey = localDateKeyFromValue(e.createdAt);
      if (dayKey) {
        dateSet.add(dayKey);
        if (dayKey === todayKey) summary.todayCount += 1;
        else if (dayKey === yesterdayKey) summary.yesterdayCount += 1;
      }
      const st = String(e.status || 'done');
      if (st === 'done') summary.done += 1;
      else if (st === 'warning') summary.warning += 1;
      else if (st === 'error') summary.error += 1;
      else if (st === 'info') summary.info += 1;

      const health = analyzeWorklogEntryHealth(e);
      if (health.hasAnomaly) summary.anomalyCount += 1;
      if (st === 'error' || st === 'warning' || health.hasAnomaly) summary.issuesCount += 1;
    }
    summary.nodes = Array.from(nodeSet);
    summary.availableDates = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
    return summary;
  }

  list({ limit = 80, nodeId = '', status = '', range = '', date = '', q = '', includeHealth = false } = {}) {
    const now = this._now();
    const hasFilter = Boolean(nodeId || status || (range && range !== 'all') || date || q);
    let items = hasFilter
      ? this.entries.filter((e) => this._matchesFilters(e, { nodeId, status, range, date, q }, now))
      : this.entries;
    const cappedLimit = Math.max(1, Math.min(MAX_WORKLOG_ENTRIES, Number(limit) || 80));
    const sliced = items.slice(0, cappedLimit);
    if (!includeHealth) return sliced;
    return sliced.map((e) => ({
      ...e,
      health: analyzeWorklogEntryHealth(e)
    }));
  }

  listWithMeta(filters = {}) {
    const now = this._now();
    const matched = this.entries.filter((e) => this._matchesFilters(e, filters, now));
    const cappedLimit = Math.max(1, Math.min(MAX_WORKLOG_ENTRIES, Number(filters.limit) || MAX_WORKLOG_ENTRIES));
    const entries = matched.slice(0, cappedLimit).map((e) => ({
      ...e,
      health: analyzeWorklogEntryHealth(e)
    }));
    return {
      entries,
      totalMatched: matched.length,
      summary: this.getSummary(now)
    };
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

    let resolvedStatus = ['done', 'error', 'warning', 'info'].includes(status) ? status : 'done';
    const cleanSource = String(source || 'ai-report').slice(0, 40);

    // Auto-detect hidden failure/warning for automated non-manual reports so warnings are never buried as 'done'
    if (cleanSource !== 'manual' && resolvedStatus === 'done') {
      const check = analyzeWorklogEntryHealth({
        status: resolvedStatus,
        title: cleanTitle,
        report: cleanReport,
        source: cleanSource
      });
      if (check.hasAnomaly && (check.suggestedStatus === 'warning' || check.suggestedStatus === 'error')) {
        resolvedStatus = check.suggestedStatus;
      }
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
      status: resolvedStatus,
      projectName: String(projectName || '').slice(0, 100),
      durationMs: Math.max(0, Number(durationMs) || 0),
      modifiedFiles: Array.isArray(modifiedFiles) ? modifiedFiles.slice(0, 30).map((f) => String(f)) : [],
      source: cleanSource,
      createdAt: this._now().toISOString()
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
