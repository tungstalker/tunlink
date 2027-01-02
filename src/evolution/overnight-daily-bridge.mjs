/**
 * Daily Task bridge for OvernightEvolver.
 * Gates scheduled runs by day/time window, run_condition (always_at_time or
 * only_when_swarm_idle with active_requests === 0), Web UI report_time summary
 * publishing (no Telegram), and owner_dev_mode for Source Evolution.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const OVERNIGHT_DAILY_TASK_ID = 'dt-overnight-evolver';
export const VALID_RUN_CONDITIONS = Object.freeze(['always_at_time', 'only_when_swarm_idle']);
export const DEFAULT_OVERNIGHT_DAILY_CONFIG = Object.freeze({
  enabled: false,
  schedule: Object.freeze({
    days_of_week: Object.freeze([0, 1, 2, 3, 4, 5, 6]),
    start_time: '01:00',
    end_time: '05:30'
  }),
  run_condition: 'only_when_swarm_idle',
  report_time: '07:30',
  owner_dev_mode: false,
  preferred_node_ids: Object.freeze([])
});

const HARD_BLOCK_STATES = new Set(['GAMING', 'HEAVY_GPU']);
const MAX_STORED_REPORTS = 20;

function parseHHMM(raw) {
  if (raw === null || raw === undefined) return null;
  const m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function formatHHMM(raw, fallback) {
  const mins = parseHHMM(raw);
  if (mins === null) return fallback;
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

export function formatLocalDateKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normalizeOvernightDailyConfig(raw = {}) {
  const base = DEFAULT_OVERNIGHT_DAILY_CONFIG;
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const rawSched = src.schedule && typeof src.schedule === 'object' ? src.schedule : {};
  const rawDays = Array.isArray(rawSched.days_of_week) ? rawSched.days_of_week : base.schedule.days_of_week;
  const days = [...new Set(rawDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  const runCond = VALID_RUN_CONDITIONS.includes(String(src.run_condition || '').trim())
    ? String(src.run_condition).trim()
    : base.run_condition;
  const rawPreferred = Array.isArray(src.preferred_node_ids) ? src.preferred_node_ids : base.preferred_node_ids;
  const preferred_node_ids = [...new Set(rawPreferred.map((x) => String(x || '').trim()).filter(Boolean))];
  return {
    enabled: src.enabled === true,
    schedule: {
      days_of_week: days.length > 0 ? days : [...base.schedule.days_of_week],
      start_time: formatHHMM(rawSched.start_time, base.schedule.start_time),
      end_time: formatHHMM(rawSched.end_time, base.schedule.end_time)
    },
    run_condition: runCond,
    report_time: formatHHMM(src.report_time, base.report_time),
    owner_dev_mode: src.owner_dev_mode === true,
    preferred_node_ids
  };
}

export function isWithinOvernightSchedule(schedule = DEFAULT_OVERNIGHT_DAILY_CONFIG.schedule, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const sched = schedule && typeof schedule === 'object' ? schedule : DEFAULT_OVERNIGHT_DAILY_CONFIG.schedule;
  const days = Array.isArray(sched.days_of_week) && sched.days_of_week.length > 0
    ? sched.days_of_week.map(Number)
    : [0, 1, 2, 3, 4, 5, 6];
  const startMin = parseHHMM(sched.start_time);
  const endMin = parseHHMM(sched.end_time);
  if (startMin === null || endMin === null) return false;
  const nowMin = d.getHours() * 60 + d.getMinutes();
  const dow = d.getDay();
  if (startMin === endMin) return days.includes(dow);
  if (startMin < endMin) return days.includes(dow) && nowMin >= startMin && nowMin <= endMin;
  if (nowMin >= startMin) return days.includes(dow);
  if (nowMin <= endMin) return days.includes((dow + 6) % 7);
  return false;
}

export function evaluateOvernightRunGate(options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const cfg = normalizeOvernightDailyConfig(safeOpts.config);
  const now = safeOpts.now ?? new Date();
  const hostState = safeOpts.hostState ?? 'IDLE';
  const activeRequests = safeOpts.activeRequests ?? 0;
  const force = Boolean(safeOpts.force);
  const state = String(hostState || 'IDLE').toUpperCase();
  if (HARD_BLOCK_STATES.has(state)) {
    return { allowed: false, reason: `host_state_blocked:${state}`, hostState: state };
  }
  if (!cfg.enabled && !force) {
    return { allowed: false, reason: 'disabled', hostState: state };
  }
  if (!force && !isWithinOvernightSchedule(cfg.schedule, now)) {
    return { allowed: false, reason: 'outside_schedule', hostState: state };
  }
  if (!force && cfg.run_condition === 'only_when_swarm_idle') {
    if (state !== 'IDLE') {
      return { allowed: false, reason: 'host_not_idle', hostState: state };
    }
    if (Number(activeRequests) > 0) {
      return { allowed: false, reason: 'swarm_busy', hostState: state, activeRequests: Number(activeRequests) };
    }
  }
  return { allowed: true, reason: 'ok', hostState: state };
}

export function shouldPublishOvernightReport({
  config = DEFAULT_OVERNIGHT_DAILY_CONFIG,
  now = new Date(),
  lastReportDateKey = ''
} = {}) {
  const cfg = normalizeOvernightDailyConfig(config);
  if (!cfg.enabled) return false;
  const d = now instanceof Date ? now : new Date(now);
  const dateKey = formatLocalDateKey(d);
  if (lastReportDateKey && lastReportDateKey === dateKey) return false;
  const reportMin = parseHHMM(cfg.report_time);
  if (reportMin === null) return false;
  const nowMin = d.getHours() * 60 + d.getMinutes();
  return nowMin >= reportMin;
}

function safeWriteJson(filePath, data) {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    // Silently fail write operations to prevent crash
  }
}

export class OvernightDailyController {
  constructor({
    filePath = '',
    getOvernightEvolver = () => null,
    getHostState = () => 'IDLE',
    getActiveRequests = () => 0,
    onSyncDailyTask = null,
    nowFn = () => new Date()
  } = {}) {
    this.filePath = String(filePath || '').trim();
    this.getOvernightEvolver = typeof getOvernightEvolver === 'function' ? getOvernightEvolver : () => null;
    this.getHostState = typeof getHostState === 'function' ? getHostState : () => 'IDLE';
    this.getActiveRequests = typeof getActiveRequests === 'function' ? getActiveRequests : () => 0;
    this.onSyncDailyTask = typeof onSyncDailyTask === 'function' ? onSyncDailyTask : null;
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => new Date();

    this.config = normalizeOvernightDailyConfig(DEFAULT_OVERNIGHT_DAILY_CONFIG);
    this.reports = [];
    this.lastReportDateKey = '';
    this.lastRunAt = null;
    this.lastRunResult = null;
    this._load();
  }

  _load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw || raw.trim() === '') return;
      const parsed = JSON.parse(raw);
      this.config = normalizeOvernightDailyConfig(parsed?.config || parsed);
      this.reports = Array.isArray(parsed?.reports) ? parsed.reports.slice(0, MAX_STORED_REPORTS) : [];
      this.lastReportDateKey = String(parsed?.lastReportDateKey || '');
      this.lastRunAt = parsed?.lastRunAt || null;
      this.lastRunResult = parsed?.lastRunResult || null;
    } catch {
      // Zero-byte or malformed state recovery: leave defaults intact but do not crash
    }
  }

  _save() {
    try {
      safeWriteJson(this.filePath, {
        config: this.config,
        reports: this.reports.slice(0, MAX_STORED_REPORTS),
        lastReportDateKey: this.lastReportDateKey,
        lastRunAt: this.lastRunAt,
        lastRunResult: this.lastRunResult
      });
    } catch {}
  }

  _pushReport(entry) {
    const item = {
      id: `ovr-${crypto.randomBytes(4).toString('hex')}`,
      at: this.nowFn().toISOString(),
      channel: 'webui',
      ...entry
    };
    this.reports.unshift(item);
    if (this.reports.length > MAX_STORED_REPORTS) this.reports.length = MAX_STORED_REPORTS;
    return item;
  }

  evaluateGate({ force = false, now = this.nowFn() } = {}) {
    return evaluateOvernightRunGate({
      config: this.config,
      now,
      hostState: this.getHostState(),
      activeRequests: this.getActiveRequests(),
      force
    });
  }

  getState() {
    return {
      config: {
        ...this.config,
        schedule: { ...this.config.schedule, days_of_week: [...this.config.schedule.days_of_week] },
        preferred_node_ids: [...(this.config.preferred_node_ids || [])]
      },
      reports: [...this.reports],
      lastReportDateKey: this.lastReportDateKey,
      lastRunAt: this.lastRunAt,
      lastRunResult: this.lastRunResult,
      liveGate: this.evaluateGate({ force: false })
    };
  }

  updateConfig(patch = {}) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const merged = {
      ...this.config,
      ...src,
      schedule: {
        ...this.config.schedule,
        ...(src.schedule && typeof src.schedule === 'object' ? src.schedule : {})
      }
    };
    this.config = normalizeOvernightDailyConfig(merged);
    this._save();
    if (this.onSyncDailyTask) {
      try { this.onSyncDailyTask(this.config); } catch {}
    }
    return { ok: true, config: this.config };
  }

  isOwnerDevModeEnabled() {
    return Boolean(this.config.owner_dev_mode);
  }

  async runNow({ force = true, reason = 'daily_task_manual', preferredNodeIds = null } = {}) {
    const now = this.nowFn();
    const gate = this.evaluateGate({ force, now });
    if (!gate.allowed) {
      return { ok: false, skipped: true, reason: gate.reason, hostState: gate.hostState };
    }
    const evolver = this.getOvernightEvolver();
    if (!evolver || typeof evolver.runCycle !== 'function') {
      return { ok: false, skipped: true, reason: 'overnight_evolver_unavailable' };
    }
    const effectivePreferred = (Array.isArray(preferredNodeIds) && preferredNodeIds.length > 0)
      ? [...new Set(preferredNodeIds.map((x) => String(x || '').trim()).filter(Boolean))]
      : [...(this.config.preferred_node_ids || [])];
    const result = await evolver.runCycle({ force, reason, preferredNodeIds: effectivePreferred });
    this.lastRunAt = now.toISOString();
    this.lastRunResult = {
      ok: Boolean(result?.ok),
      skipped: Boolean(result?.skipped),
      reason: result?.reason || '',
      cycleId: result?.cycle?.id || ''
    };
    const status = result?.ok ? 'PASS' : (result?.skipped ? `SKIP (${result.reason})` : 'FAIL');
    const summary = `Chạy Overnight Evolver (${reason}): ${status}`;
    const report = {
      type: 'run',
      title: `Overnight Evolver • ${status}`,
      summary,
      markdown: result?.cycle ? `Vòng \`${result.cycle.id}\` • ${status} • pass=${result.cycle.testResult?.pass ?? 0}/${result.cycle.testResult?.total ?? 0}` : summary
    };
    const stored = this._pushReport(report);
    this._save();
    return { ok: Boolean(result?.ok), skipped: Boolean(result?.skipped), reason: result?.reason || '', cycle: result?.cycle || null, report: stored };
  }

  checkScheduledReport(now = this.nowFn()) {
    if (!shouldPublishOvernightReport({ config: this.config, now, lastReportDateKey: this.lastReportDateKey })) {
      return { published: false };
    }
    const dateKey = formatLocalDateKey(now);
    const evolver = this.getOvernightEvolver();
    const built = typeof evolver?.buildMorningReport === 'function' ? evolver.buildMorningReport() : null;
    const summary = built?.summary
      ? `Vòng đạt ${built.summary.passedCycles}/${built.summary.totalCycles} • Đề xuất an toàn: ${built.summary.proposalsGenerated}`
      : 'Tổng hợp Overnight Evolver (chưa có vòng chạy mới).';
    const report = {
      type: 'morning_report',
      dateKey,
      title: `Báo cáo sáng ${dateKey} (${this.config.report_time})`,
      summary,
      markdown: built?.markdown || summary
    };
    this.lastReportDateKey = dateKey;
    const stored = this._pushReport(report);
    this._save();
    return { published: true, report: stored };
  }

  async tick({ now = this.nowFn() } = {}) {
    const rep = this.checkScheduledReport(now);
    const gate = this.evaluateGate({ force: false, now });
    if (!gate.allowed) {
      return { ok: true, triggered: false, reason: gate.reason, reportPublished: rep.published };
    }
    const run = await this.runNow({ force: false, reason: 'daily_task_scheduled' });
    return { ok: Boolean(run.ok), triggered: !run.skipped, reason: run.reason, reportPublished: rep.published, run };
  }
}
