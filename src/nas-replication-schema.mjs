/**
 * Phase 2 Replication Hook: lightweight JSON config schema, validator,
 * rclone preview command builder, and persistent store for scheduled
 * one-way / two-way replication jobs between TunLink Virtual NAS volumes.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { shQuote } from './nas-mount-helper.mjs';

export const REPLICATION_SCHEMA_VERSION = 1;

export const DEFAULT_TUNLINK_IGNORE_GLOBS = Object.freeze([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '*.pyc',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  'target',
  '.turbo',
  '*.tmp',
  '*.swp',
  '.tunlink-replica-manifest.json',
  '.tunlink-replica-tmp-*',
  '*.db-wal',
  '*.db-shm',
  '*.sqlite-wal',
  '*.sqlite-shm',
  '*.sqlite3-wal',
  '*.sqlite3-shm'
]);

const VALID_MODES = new Set(['one-way', 'two-way']);
const VALID_CONFLICT_POLICIES = new Set(['newer', 'source_wins', 'target_wins', 'keep_both']);
const CRON_RE = /^(\S+\s+){4}\S+$/;

function normalizeSubPath(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!s) return '';
  if (s.split('/').some((seg) => seg === '..' || /[\x00-\x1f]/.test(seg))) {
    throw new Error('Replication sub_path cannot contain parent traversal (..) or control characters.');
  }
  return s;
}

function normalizeEndpoint(raw, fieldName) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Missing or invalid ${fieldName} endpoint.`);
  }
  const node_id = String(raw.node_id || raw.nodeId || '').trim();
  const volume_id = String(raw.volume_id || raw.volumeId || '').trim();
  if (!node_id) throw new Error(`${fieldName}.node_id is required.`);
  if (!volume_id) throw new Error(`${fieldName}.volume_id is required.`);
  const sub_path = normalizeSubPath(raw.sub_path ?? raw.subPath ?? '');
  return { node_id, volume_id, sub_path };
}

function normalizeSchedule(raw) {
  if (typeof raw === 'string' && raw.trim()) {
    const cron = raw.trim();
    if (!CRON_RE.test(cron)) {
      throw new Error('Invalid cron expression in schedule (expected 5 space-separated fields).');
    }
    return cron;
  }
  if (raw && typeof raw === 'object' && raw.intervalMinutes !== undefined) {
    const mins = Number(raw.intervalMinutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > 10080) {
      throw new Error('schedule.intervalMinutes must be between 1 and 10080.');
    }
    return { intervalMinutes: Math.round(mins) };
  }
  return { intervalMinutes: 60 };
}

export function validateReplicationJob(input = {}) {
  const errors = [];
  if (!input || typeof input !== 'object') {
    return { ok: false, errors: ['Job payload must be an object.'], job: null };
  }

  const name = String(input.name || '').trim().slice(0, 120);
  if (!name) errors.push('name is required.');

  const mode = String(input.mode || 'one-way').trim().toLowerCase();
  if (!VALID_MODES.has(mode)) {
    errors.push(`mode must be one of: ${[...VALID_MODES].join(', ')}.`);
  }

  const conflict_policy = String(input.conflict_policy || input.conflictPolicy || 'newer').trim().toLowerCase();
  if (!VALID_CONFLICT_POLICIES.has(conflict_policy)) {
    errors.push(`conflict_policy must be one of: ${[...VALID_CONFLICT_POLICIES].join(', ')}.`);
  }

  let source = null;
  let target = null;
  try {
    source = normalizeEndpoint(input.source, 'source');
  } catch (err) {
    errors.push(err.message);
  }
  try {
    target = normalizeEndpoint(input.target, 'target');
  } catch (err) {
    errors.push(err.message);
  }

  if (source && target && source.node_id === target.node_id && source.volume_id === target.volume_id && source.sub_path === target.sub_path) {
    errors.push('source and target cannot point to the exact same volume and sub_path.');
  }

  let schedule = { intervalMinutes: 60 };
  if (input.schedule !== undefined) {
    try {
      schedule = normalizeSchedule(input.schedule);
    } catch (err) {
      errors.push(err.message);
    }
  }

  const rawExclInput = input.exclude_globs ?? input.excludeGlobs;
  const useDefaultIgnores = Boolean(input.useDefaultIgnores);
  const excludeRaw = Array.isArray(rawExclInput)
    ? rawExclInput
    : (useDefaultIgnores ? [...DEFAULT_TUNLINK_IGNORE_GLOBS] : []);
  const exclude_globs = excludeRaw
    .map((g) => String(g || '').replace(/[\r\n\0]/g, '').trim())
    .filter(Boolean)
    .slice(0, 64);

  const bwRaw = Number(input.bandwidth_limit_mbps ?? input.bandwidthLimitMbps ?? 0);
  const bandwidth_limit_mbps = Number.isFinite(bwRaw) && bwRaw >= 0 ? Math.min(10000, bwRaw) : 0;

  if (errors.length > 0) {
    return { ok: false, errors, job: null };
  }

  const id = String(input.id || '').trim() || `repl-${crypto.randomBytes(4).toString('hex')}`;
  const job = {
    id,
    name,
    enabled: input.enabled !== false,
    mode,
    schedule,
    source,
    target,
    conflict_policy,
    exclude_globs,
    bandwidth_limit_mbps,
    dry_run: Boolean(input.dry_run ?? input.dryRun ?? true),
    last_run_at: input.last_run_at || null,
    last_status: input.last_status || 'never'
  };

  return { ok: true, errors: [], job };
}

export function buildRcloneReplicationCommand(job, { sourceUrl = '', targetUrl = '' } = {}) {
  const srcBase = String(sourceUrl || `tunlink-${job.source.node_id}-${job.source.volume_id}:`).replace(/\/+$/, '');
  const dstBase = String(targetUrl || `tunlink-${job.target.node_id}-${job.target.volume_id}:`).replace(/\/+$/, '');
  const srcFull = job.source.sub_path ? `${srcBase}/${job.source.sub_path}` : srcBase;
  const dstFull = job.target.sub_path ? `${dstBase}/${job.target.sub_path}` : dstBase;

  const args = ['rclone'];
  if (job.mode === 'two-way') {
    args.push('bisync', shQuote(srcFull), shQuote(dstFull));
    const conflictMap = {
      newer: 'newer',
      source_wins: 'path1',
      target_wins: 'path2',
      keep_both: 'none'
    };
    args.push('--conflict-resolve', conflictMap[job.conflict_policy] || 'newer');
  } else {
    args.push('sync', shQuote(srcFull), shQuote(dstFull));
  }

  if (job.dry_run) args.push('--dry-run');
  if (job.bandwidth_limit_mbps > 0) {
    args.push('--bwlimit', `${job.bandwidth_limit_mbps}M`);
  }
  for (const glob of job.exclude_globs || []) {
    args.push('--exclude', shQuote(glob));
  }

  return args.join(' ');
}

export class NasReplicationStore {
  constructor({ dataDir = '' } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.filePath = this.dataDir ? path.join(this.dataDir, 'nas-replication-jobs.json') : '';
    this.jobs = [];
    this._load();
  }

  _load() {
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8') || '{}');
      if (Array.isArray(parsed.jobs)) {
        this.jobs = parsed.jobs
          .map((raw) => validateReplicationJob(raw))
          .filter((r) => r.ok)
          .map((r) => r.job);
      }
    } catch {
      this.jobs = [];
    }
  }

  _save() {
    if (!this.filePath) return;
    atomicWriteFileSync(
      this.filePath,
      JSON.stringify({ schemaVersion: REPLICATION_SCHEMA_VERSION, updatedAt: new Date().toISOString(), jobs: this.jobs }, null, 2),
      'utf8'
    );
  }

  listJobs() {
    return this.jobs.map((job) => ({
      ...job,
      preview_command: buildRcloneReplicationCommand(job)
    }));
  }

  upsertJob(input = {}) {
    const res = validateReplicationJob(input);
    if (!res.ok) {
      const err = new Error(`Invalid replication job: ${res.errors.join(' ')}`);
      err.code = 'NAS_REPLICATION_INVALID';
      err.statusCode = 400;
      err.errors = res.errors;
      throw err;
    }
    const idx = this.jobs.findIndex((j) => j.id === res.job.id);
    if (idx >= 0) this.jobs[idx] = res.job;
    else this.jobs.push(res.job);
    this._save();
    return {
      ...res.job,
      preview_command: buildRcloneReplicationCommand(res.job)
    };
  }

  deleteJob(jobId) {
    const cleanId = String(jobId || '').trim();
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.id !== cleanId);
    if (this.jobs.length === before) return false;
    this._save();
    return true;
  }
}
