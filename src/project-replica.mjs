/**
 * Project SSD Primary + HDD Failover Replica Engine for TunLink Virtual NAS.
 *
 * Features:
 * - Storage role tagging: `primary` (local SSD) and `replica` (secondary HDD volume)
 * - Epoch & sync state machine: IN_SYNC | SYNCING | STALE | CONFLICT
 * - Three-way manifest diff + tombstone deletion propagation
 * - Conflict safety: never silently overwrites dual-modified or edit-vs-delete files;
 *   emits `.conflict-<node>-<timestamp>` preserving both versions and flags CONFLICT
 * - Safe sync filters: `.tunlinkignore` + DEFAULT_TUNLINK_IGNORE_GLOBS
 * - Active SQLite safe snapshot: online backup via sqlite3 CLI or python3 sqlite3.backup()
 *   (fail-closed if active WAL detected and no online backup tool is available)
 * - Failover & pre-resume gate: returning primary MUST pull newer changes from replica
 *   before resuming worker tasks.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { DEFAULT_TUNLINK_IGNORE_GLOBS } from './nas-replication-schema.mjs';

const execFileAsync = promisify(execFile);

export const SYNC_STATES = Object.freeze({
  IN_SYNC: 'IN_SYNC',
  SYNCING: 'SYNCING',
  STALE: 'STALE',
  CONFLICT: 'CONFLICT'
});

export const MANIFEST_FILENAME = '.tunlink-replica-manifest.json';
export const IGNORE_FILENAME = '.tunlinkignore';
export const DEFAULT_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const SQLITE_EXTS = new Set(['.db', '.sqlite', '.sqlite3']);

function toPosixRel(relPath) {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+|\/+$/g, '');
}

function sanitizeNodeToken(nodeId) {
  const s = String(nodeId || 'node').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return (s || 'node').slice(0, 32);
}

function formatCompactTimestamp(tsMs = Date.now()) {
  const d = new Date(tsMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sanitizeSubPath(raw, fallback = '') {
  const cleaned = toPosixRel(raw);
  if (!cleaned) return fallback;
  const segs = cleaned.split('/').filter(Boolean);
  for (const seg of segs) {
    if (seg === '..' || /[\x00-\x1f]/.test(seg)) {
      const err = new Error('Replica sub_path cannot contain parent traversal (..) or control characters.');
      err.code = 'PROJECT_REPLICA_INVALID_PATH';
      err.statusCode = 400;
      throw err;
    }
  }
  return segs.join('/');
}

/**
 * Normalize project.storage into canonical primary (SSD) + optional replica (HDD) structure.
 */
export function normalizeProjectStorage(project = {}, { selfNodeId = '' } = {}) {
  const existing = project?.storage && typeof project.storage === 'object' ? project.storage : {};
  const rawPrimary = existing.primary && typeof existing.primary === 'object' ? existing.primary : {};
  const rawReplica = existing.replica && typeof existing.replica === 'object' ? existing.replica : null;

  const primary = {
    role: 'primary',
    tier: String(rawPrimary.tier || 'ssd'),
    node_id: String(rawPrimary.node_id || rawPrimary.nodeId || selfNodeId || '').trim(),
    path: String(rawPrimary.path || project?.path || '').trim(),
    volume_id: String(rawPrimary.volume_id || rawPrimary.volumeId || '').trim()
  };

  let replica = null;
  if (rawReplica && (rawReplica.node_id || rawReplica.nodeId) && (rawReplica.volume_id || rawReplica.volumeId)) {
    const defaultSub = project?.id ? `projects/${project.id}` : 'projects/default';
    replica = {
      role: 'replica',
      tier: String(rawReplica.tier || 'hdd'),
      node_id: String(rawReplica.node_id || rawReplica.nodeId).trim(),
      volume_id: String(rawReplica.volume_id || rawReplica.volumeId).trim(),
      sub_path: sanitizeSubPath(rawReplica.sub_path ?? rawReplica.subPath ?? defaultSub, defaultSub)
    };
  }

  const rawState = String(existing.sync_state || SYNC_STATES.IN_SYNC).toUpperCase();
  const sync_state = Object.values(SYNC_STATES).includes(rawState) ? rawState : SYNC_STATES.IN_SYNC;
  const active_role = existing.active_role === 'replica' && replica ? 'replica' : 'primary';
  const epochRaw = Number(existing.project_epoch ?? 0);
  const project_epoch = Number.isInteger(epochRaw) && epochRaw >= 0 ? epochRaw : 0;
  const conflicts = Array.isArray(existing.conflicts) ? existing.conflicts.filter((c) => c && c.rel_path) : [];

  return {
    primary,
    replica,
    project_epoch,
    last_writer_node: String(existing.last_writer_node || primary.node_id || '').trim(),
    sync_state,
    active_role,
    last_sync_at: existing.last_sync_at || null,
    conflicts
  };
}

/**
 * Attach or update a secondary HDD replica volume on a project record without losing epoch/conflict state.
 */
export function ensureProjectReplicaConfig(project, { selfNodeId = '', replicaInput = null } = {}) {
  const storage = normalizeProjectStorage(project, { selfNodeId });
  if (replicaInput && typeof replicaInput === 'object') {
    const rNode = String(replicaInput.node_id || replicaInput.nodeId || '').trim();
    const rVol = String(replicaInput.volume_id || replicaInput.volumeId || '').trim();
    if (!rNode || !rVol) {
      const err = new Error('replica requires both node_id and volume_id.');
      err.code = 'PROJECT_REPLICA_INVALID';
      err.statusCode = 400;
      throw err;
    }
    const defaultSub = project?.id ? `projects/${project.id}` : 'projects/default';
    storage.replica = {
      role: 'replica',
      tier: String(replicaInput.tier || 'hdd'),
      node_id: rNode,
      volume_id: rVol,
      sub_path: sanitizeSubPath(replicaInput.sub_path ?? replicaInput.subPath ?? defaultSub, defaultSub)
    };
  } else if (replicaInput === false) {
    storage.replica = null;
    storage.active_role = 'primary';
  }
  project.storage = storage;
  return storage;
}

// =========================================================
// .tunlinkignore & Safe Sync Filter Matcher (Zero Dep)
// =========================================================
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`^${re}$`);
}

function compileIgnoreRule(rawLine) {
  let line = String(rawLine || '').trim();
  if (!line || line.startsWith('#')) return null;
  let negate = false;
  if (line.startsWith('!')) {
    negate = true;
    line = line.slice(1).trim();
    if (!line) return null;
  }
  const dirOnly = line.endsWith('/');
  if (dirOnly) line = line.slice(0, -1);
  const anchored = line.startsWith('/');
  if (anchored) line = line.slice(1);
  line = line.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!line) return null;

  const hasSlash = line.includes('/');
  const regex = globToRegExp(line);
  return { negate, dirOnly, anchored, hasSlash, pattern: line, regex };
}

export function createIgnoreMatcher(rules = DEFAULT_TUNLINK_IGNORE_GLOBS) {
  const compiled = (Array.isArray(rules) ? rules : [])
    .map(compileIgnoreRule)
    .filter(Boolean);

  return function isIgnored(relPathRaw, { isDir = false } = {}) {
    const rel = toPosixRel(relPathRaw);
    if (!rel) return false;
    const segments = rel.split('/');
    let ignored = false;

    for (const rule of compiled) {
      let matched = false;
      if (rule.anchored || rule.hasSlash) {
        if (rule.regex.test(rel)) {
          matched = true;
        } else if (!isDir) {
          // Check if any ancestor directory matched the rule
          let acc = '';
          for (let i = 0; i < segments.length - 1; i++) {
            acc = acc ? `${acc}/${segments[i]}` : segments[i];
            if (rule.regex.test(acc)) {
              matched = true;
              break;
            }
          }
        }
      } else {
        // Unanchored basename/segment pattern (e.g. node_modules, *.pyc, .venv)
        for (let i = 0; i < segments.length; i++) {
          const isLast = i === segments.length - 1;
          if (rule.dirOnly && isLast && !isDir) continue;
          if (rule.regex.test(segments[i])) {
            matched = true;
            break;
          }
        }
      }
      if (matched) ignored = !rule.negate;
    }
    return ignored;
  };
}

export function loadIgnoreRules(projectRoot, extraGlobs = []) {
  const rules = [...DEFAULT_TUNLINK_IGNORE_GLOBS];
  if (projectRoot) {
    const ignoreFile = path.join(projectRoot, IGNORE_FILENAME);
    try {
      if (fs.existsSync(ignoreFile)) {
        const lines = fs.readFileSync(ignoreFile, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) rules.push(trimmed);
        }
      }
    } catch {}
  }
  if (Array.isArray(extraGlobs)) {
    for (const g of extraGlobs) {
      const trimmed = String(g || '').trim();
      if (trimmed) rules.push(trimmed);
    }
  }
  return rules;
}

export function ensureDefaultTunlinkIgnore(projectRoot) {
  if (!projectRoot || !fs.existsSync(projectRoot)) return false;
  const ignorePath = path.join(projectRoot, IGNORE_FILENAME);
  if (fs.existsSync(ignorePath)) return false;
  const content = [
    '# TunLink replica sync ignore rules (safe defaults)',
    ...DEFAULT_TUNLINK_IGNORE_GLOBS,
    ''
  ].join('\n');
  atomicWriteFileSync(ignorePath, content, 'utf8');
  return true;
}

// =========================================================
// Active SQLite Safe Snapshot (Online Backup)
// =========================================================
export function isSqliteFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (SQLITE_EXTS.has(ext)) return true;
  try {
    if (!fs.existsSync(filePath)) return false;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 16) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(16);
      const read = fs.readSync(fd, buf, 0, 16, 0);
      return read === 16 && buf.equals(SQLITE_HEADER);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export async function snapshotSqliteFile(srcPath, dstPath, { execFileFn = execFileAsync } = {}) {
  const absSrc = path.resolve(String(srcPath || ''));
  const absDst = path.resolve(String(dstPath || ''));
  fs.mkdirSync(path.dirname(absDst), { recursive: true });

  // Tier 1: sqlite3 CLI online .backup
  try {
    const escapedDst = absDst.replace(/'/g, "''");
    await execFileFn('sqlite3', [absSrc, '.timeout 5000', `.backup '${escapedDst}'`], { timeout: 15000 });
    if (fs.existsSync(absDst) && fs.statSync(absDst).size >= 0) {
      return { ok: true, method: 'sqlite3-cli', path: absDst };
    }
  } catch {}

  // Tier 2: python3 / python built-in sqlite3 online backup API (argv-safe, no shell)
  const pyScript = 'import sqlite3,sys; s=sqlite3.connect(sys.argv[1],timeout=5); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()';
  for (const pyBin of ['python3', 'python']) {
    try {
      await execFileFn(pyBin, ['-c', pyScript, absSrc, absDst], { timeout: 15000 });
      if (fs.existsSync(absDst) && fs.statSync(absDst).size >= 0) {
        return { ok: true, method: `${pyBin}-backup`, path: absDst };
      }
    } catch {}
  }

  // Tier 3: fail-closed if active WAL/SHM detected; otherwise copy cleanly
  const walPath = `${absSrc}-wal`;
  const shmPath = `${absSrc}-shm`;
  const hasActiveWal = fs.existsSync(walPath) && fs.statSync(walPath).size > 0;
  const hasShm = fs.existsSync(shmPath);
  if (hasActiveWal || hasShm) {
    const err = new Error(`Refusing raw copy of active WAL SQLite DB "${absSrc}" without sqlite3 or python3 backup tool.`);
    err.code = 'SQLITE_UNSAFE_RAW_COPY';
    err.statusCode = 500;
    throw err;
  }

  fs.copyFileSync(absSrc, absDst);
  return { ok: true, method: 'clean-copy', path: absDst };
}

// =========================================================
// Manifest, Tombstones & Three-Way Conflict-Safe Planner
// =========================================================
export function buildConflictRelPath(relPath, nodeId, timestampMs = Date.now()) {
  const posix = toPosixRel(relPath);
  const slashIdx = posix.lastIndexOf('/');
  const dir = slashIdx >= 0 ? posix.slice(0, slashIdx) : '';
  const base = slashIdx >= 0 ? posix.slice(slashIdx + 1) : posix;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  const tag = `.conflict-${sanitizeNodeToken(nodeId)}-${formatCompactTimestamp(timestampMs)}`;
  const conflictName = `${stem}${tag}${ext}`;
  return dir ? `${dir}/${conflictName}` : conflictName;
}

export function createEmptyManifest({ epoch = 0, writerNode = '' } = {}) {
  return {
    version: 1,
    epoch,
    writer_node: writerNode,
    updated_at: new Date().toISOString(),
    files: {},      // relPath -> { hash, size, mtimeMs, isSqlite? }
    tombstones: {}  // relPath -> { deleted_at, epoch, writer_node }
  };
}

function pruneTombstones(tombstones = {}, nowMs = Date.now(), ttlMs = DEFAULT_TOMBSTONE_TTL_MS) {
  const out = {};
  for (const [k, v] of Object.entries(tombstones || {})) {
    if (!v) continue;
    const ts = Date.parse(v.deleted_at || '');
    if (Number.isFinite(ts) && nowMs - ts > ttlMs) continue;
    out[k] = v;
  }
  return out;
}

export function scanDirectoryToManifest(
  rootDir,
  {
    ignoreMatcher = createIgnoreMatcher(),
    prevManifest = null,
    epoch = 0,
    writerNode = '',
    nowMs = Date.now()
  } = {}
) {
  const absRoot = path.resolve(String(rootDir || ''));
  const realRoot = fs.existsSync(absRoot) ? fs.realpathSync(absRoot) : absRoot;
  const files = {};
  const seen = new Set();

  function walk(dirFs, relPrefix) {
    let entries = [];
    try {
      entries = fs.readdirSync(dirFs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === MANIFEST_FILENAME) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const fullFs = path.join(dirFs, ent.name);
      if (ent.isSymbolicLink()) {
        // Never follow symlinks escaping the project root
        try {
          const realChild = fs.realpathSync(fullFs);
          const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
          if (realChild !== realRoot && !realChild.startsWith(rootWithSep)) continue;
        } catch {
          continue;
        }
      }
      const isDir = ent.isDirectory();
      if (ignoreMatcher(rel, { isDir })) continue;
      if (isDir) {
        walk(fullFs, rel);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(fullFs);
          const buf = fs.readFileSync(fullFs);
          files[rel] = {
            hash: sha256Buffer(buf),
            size: st.size,
            mtimeMs: Math.trunc(st.mtimeMs),
            isSqlite: isSqliteFile(fullFs)
          };
          seen.add(rel);
        } catch {}
      }
    }
  }

  if (fs.existsSync(absRoot)) {
    walk(absRoot, '');
  }

  const tombstones = pruneTombstones(prevManifest?.tombstones || {}, nowMs);
  // Clear tombstone if a file was recreated
  for (const rel of seen) {
    if (tombstones[rel]) delete tombstones[rel];
  }
  // Record tombstones for files previously tracked that vanished
  const prevFiles = prevManifest?.files && typeof prevManifest.files === 'object' ? prevManifest.files : {};
  for (const prevRel of Object.keys(prevFiles)) {
    if (ignoreMatcher(prevRel, { isDir: false })) continue;
    if (!seen.has(prevRel)) {
      tombstones[prevRel] = {
        deleted_at: new Date(nowMs).toISOString(),
        epoch,
        writer_node: writerNode
      };
    }
  }

  return {
    version: 1,
    epoch,
    writer_node: writerNode,
    updated_at: new Date(nowMs).toISOString(),
    files,
    tombstones
  };
}

/**
 * Pure three-way sync planner.
 * Guarantees NO silent overwrite of dual-modified or modify-vs-delete files.
 */
export function computeThreeWaySyncPlan({
  baseManifest = null,
  sourceManifest = createEmptyManifest(),
  targetManifest = createEmptyManifest(),
  sourceNodeId = 'primary',
  targetNodeId = 'replica',
  direction = 'auto', // 'auto' | 'push_to_replica' | 'pull_from_replica'
  nowMs = Date.now()
} = {}) {
  const baseFiles = baseManifest?.files || {};
  const srcFiles = sourceManifest?.files || {};
  const dstFiles = targetManifest?.files || {};
  const srcTombs = sourceManifest?.tombstones || {};
  const dstTombs = targetManifest?.tombstones || {};

  const allPaths = new Set([
    ...Object.keys(baseFiles),
    ...Object.keys(srcFiles),
    ...Object.keys(dstFiles),
    ...Object.keys(srcTombs),
    ...Object.keys(dstTombs)
  ]);

  const actions = [];

  for (const relPath of [...allPaths].sort()) {
    const bHash = baseFiles[relPath]?.hash || null;
    const sHash = srcFiles[relPath]?.hash || null;
    const dHash = dstFiles[relPath]?.hash || null;
    const sTomb = srcTombs[relPath] || null;
    const dTomb = dstTombs[relPath] || null;

    // 1. Exact hash match (or both absent)
    if (sHash && dHash && sHash === dHash) continue;
    if (!sHash && !dHash) continue;

    const srcChanged = sHash !== bHash;
    const dstChanged = dHash !== bHash;

    // 2. Both sides present & differ
    if (sHash && dHash) {
      if (srcChanged && !dstChanged) {
        if (direction !== 'pull_from_replica') actions.push({ type: 'copy_to_target', relPath });
        else actions.push({ type: 'copy_to_target', relPath });
        continue;
      }
      if (!srcChanged && dstChanged) {
        actions.push({ type: 'copy_to_source', relPath });
        continue;
      }
      // Dual-modified to different contents -> CONFLICT! Never silently overwrite.
      actions.push({
        type: 'conflict',
        relPath,
        reason: 'dual-modified',
        sourceConflictPath: buildConflictRelPath(relPath, targetNodeId, nowMs),
        targetConflictPath: buildConflictRelPath(relPath, sourceNodeId, nowMs)
      });
      continue;
    }

    // 3. Present on source, absent on target
    if (sHash && !dHash) {
      if (dTomb && bHash) {
        if (srcChanged) {
          // Source modified while target deleted -> CONFLICT!
          actions.push({
            type: 'conflict',
            relPath,
            reason: 'source-modified-target-deleted',
            sourceConflictPath: buildConflictRelPath(relPath, targetNodeId, nowMs),
            targetConflictPath: buildConflictRelPath(relPath, sourceNodeId, nowMs)
          });
        } else {
          // Target deleted cleanly -> propagate deletion to source
          actions.push({ type: 'delete_source', relPath, tombstone: dTomb });
        }
      } else {
        actions.push({ type: 'copy_to_target', relPath });
      }
      continue;
    }

    // 4. Absent on source, present on target
    if (!sHash && dHash) {
      if (sTomb && bHash) {
        if (dstChanged) {
          // Target modified while source deleted -> CONFLICT!
          actions.push({
            type: 'conflict',
            relPath,
            reason: 'target-modified-source-deleted',
            sourceConflictPath: buildConflictRelPath(relPath, targetNodeId, nowMs),
            targetConflictPath: buildConflictRelPath(relPath, sourceNodeId, nowMs)
          });
        } else {
          // Source deleted cleanly -> propagate deletion to target
          actions.push({ type: 'delete_target', relPath, tombstone: sTomb });
        }
      } else {
        actions.push({ type: 'copy_to_source', relPath });
      }
    }
  }

  return actions;
}

// =========================================================
// Transport Adapters (Local Dir & Virtual NAS HTTP FS)
// =========================================================
export function createLocalDirAdapter(rootDir, { ignoreMatcher = createIgnoreMatcher() } = {}) {
  const absRoot = path.resolve(String(rootDir || ''));

  const safeJoin = (rel) => {
    const clean = toPosixRel(rel);
    const full = path.resolve(absRoot, ...clean.split('/').filter(Boolean));
    const rootWithSep = absRoot.endsWith(path.sep) ? absRoot : absRoot + path.sep;
    if (full !== absRoot && !full.startsWith(rootWithSep)) {
      throw new Error(`Path escapes adapter root: ${rel}`);
    }
    return full;
  };

  return {
    isAvailable: async () => fs.existsSync(absRoot),
    readManifest: async () => {
      try {
        const mf = path.join(absRoot, MANIFEST_FILENAME);
        if (!fs.existsSync(mf)) return null;
        return JSON.parse(fs.readFileSync(mf, 'utf8'));
      } catch {
        return null;
      }
    },
    writeManifest: async (manifest) => {
      fs.mkdirSync(absRoot, { recursive: true });
      atomicWriteFileSync(path.join(absRoot, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2), 'utf8');
    },
    scanManifest: async ({ prevManifest, epoch, writerNode, nowMs }) => {
      return scanDirectoryToManifest(absRoot, { ignoreMatcher, prevManifest, epoch, writerNode, nowMs });
    },
    readFileBuffer: async (relPath) => {
      const full = safeJoin(relPath);
      if (isSqliteFile(full)) {
        const snapPath = path.join(os.tmpdir(), `.tunlink-sqlite-snap-${crypto.randomBytes(6).toString('hex')}.sqlite`);
        try {
          const snap = await snapshotSqliteFile(full, snapPath);
          const buf = fs.readFileSync(snapPath);
          return { buffer: buf, sqliteSnapMethod: snap.method };
        } finally {
          try { if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath); } catch {}
        }
      }
      return { buffer: fs.readFileSync(full), sqliteSnapMethod: '' };
    },
    writeFileBuffer: async (relPath, buffer) => {
      const full = safeJoin(relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      atomicWriteFileSync(full, buffer);
    },
    deleteFile: async (relPath) => {
      const full = safeJoin(relPath);
      if (fs.existsSync(full)) fs.rmSync(full, { force: true });
    }
  };
}

export function createNasFsHttpAdapter({
  baseUrl,
  nodeId,
  volumeId,
  subPath = '',
  headers = {},
  fetchFn = fetch,
  ignoreMatcher = createIgnoreMatcher()
} = {}) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const cleanSub = toPosixRel(subPath);

  const buildUrl = (relPath = '', query = '') => {
    const combined = [cleanSub, toPosixRel(relPath)].filter(Boolean).join('/');
    const encoded = combined ? combined.split('/').map((s) => encodeURIComponent(s)).join('/') : '';
    return `${cleanBase}/api/nas/fs/${encodeURIComponent(volumeId)}${encoded ? `/${encoded}` : ''}${query}`;
  };

  async function walkRemote(relPrefix, filesOut) {
    const res = await fetchFn(buildUrl(relPrefix), { headers });
    if (res.status === 404) return;
    if (!res.ok) throw new Error(`Remote NAS list failed (HTTP ${res.status})`);
    const data = await res.json();
    for (const ent of data?.entries || []) {
      if (ent.name === MANIFEST_FILENAME) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const isDir = ent.type === 'dir';
      if (ignoreMatcher(rel, { isDir })) continue;
      if (isDir) {
        await walkRemote(rel, filesOut);
      } else {
        const fileRes = await fetchFn(buildUrl(rel), { headers });
        if (!fileRes.ok) continue;
        const buf = Buffer.from(await fileRes.arrayBuffer());
        filesOut[rel] = {
          hash: sha256Buffer(buf),
          size: buf.length,
          mtimeMs: ent.mtime ? Math.trunc(Date.parse(ent.mtime)) : 0,
          isSqlite: SQLITE_EXTS.has(path.extname(ent.name).toLowerCase())
        };
      }
    }
  }

  return {
    nodeId,
    volumeId,
    subPath: cleanSub,
    isAvailable: async () => {
      try {
        const res = await fetchFn(buildUrl(''), { headers });
        return res.status === 200 || res.status === 404;
      } catch {
        return false;
      }
    },
    readManifest: async () => {
      try {
        const res = await fetchFn(buildUrl(MANIFEST_FILENAME), { headers });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    },
    writeManifest: async (manifest) => {
      await fetchFn(buildUrl('', '?action=mkdir'), { method: 'POST', headers }).catch(() => {});
      const res = await fetchFn(buildUrl(MANIFEST_FILENAME), {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(manifest, null, 2)
      });
      if (!res.ok) throw new Error(`Failed to write remote manifest (HTTP ${res.status})`);
    },
    scanManifest: async ({ prevManifest, epoch, writerNode, nowMs }) => {
      const files = {};
      await walkRemote('', files);
      const tombstones = pruneTombstones(prevManifest?.tombstones || {}, nowMs);
      for (const rel of Object.keys(files)) {
        if (tombstones[rel]) delete tombstones[rel];
      }
      for (const prevRel of Object.keys(prevManifest?.files || {})) {
        if (!ignoreMatcher(prevRel, { isDir: false }) && !files[prevRel]) {
          tombstones[prevRel] = {
            deleted_at: new Date(nowMs).toISOString(),
            epoch,
            writer_node: writerNode
          };
        }
      }
      return {
        version: 1,
        epoch,
        writer_node: writerNode,
        updated_at: new Date(nowMs).toISOString(),
        files,
        tombstones
      };
    },
    readFileBuffer: async (relPath) => {
      const res = await fetchFn(buildUrl(relPath), { headers });
      if (!res.ok) throw new Error(`Remote NAS read failed for ${relPath} (HTTP ${res.status})`);
      return { buffer: Buffer.from(await res.arrayBuffer()), sqliteSnapMethod: '' };
    },
    writeFileBuffer: async (relPath, buffer) => {
      const res = await fetchFn(buildUrl(relPath), {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: buffer
      });
      if (!res.ok) throw new Error(`Remote NAS write failed for ${relPath} (HTTP ${res.status})`);
    },
    deleteFile: async (relPath) => {
      const res = await fetchFn(buildUrl(relPath), { method: 'DELETE', headers });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Remote NAS delete failed for ${relPath} (HTTP ${res.status})`);
      }
    }
  };
}

// =========================================================
// ProjectReplicaManager
// =========================================================
export class ProjectReplicaManager {
  constructor({
    getConfig,
    saveConfig,
    nasMeshRegistry = null,
    nasHost = null,
    getLinkedNodes = async () => [],
    peerAuthHeaders = null,
    dataDir = '',
    nowFn = () => Date.now()
  } = {}) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.nasMeshRegistry = nasMeshRegistry;
    this.nasHost = nasHost;
    this.getLinkedNodes = getLinkedNodes;
    this.peerAuthHeaders = peerAuthHeaders;
    this.dataDir = String(dataDir || '').trim();
    this.basesDir = this.dataDir ? path.join(this.dataDir, 'project-replica-bases') : '';
    this.nowFn = nowFn;
  }

  _findProject(projectId) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const list = Array.isArray(cfg.projects) ? cfg.projects : [];
    return list.find((p) => p && (p.id === projectId || p.name === projectId)) || null;
  }

  _baseManifestPath(projectId) {
    if (!this.basesDir) return '';
    const safeId = String(projectId || 'proj').replace(/[^a-zA-Z0-9._-]+/g, '_');
    return path.join(this.basesDir, `${safeId}.json`);
  }

  _loadBaseManifest(projectId) {
    const p = this._baseManifestPath(projectId);
    if (!p || !fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null;
    }
  }

  _saveBaseManifest(projectId, manifest) {
    const p = this._baseManifestPath(projectId);
    if (!p) return;
    atomicWriteFileSync(p, JSON.stringify(manifest, null, 2), 'utf8');
  }

  _buildReplicaAdapter(storage, { nodes = [], ignoreMatcher }) {
    const replica = storage.replica;
    if (!replica) return null;
    const cfg = this.getConfig ? this.getConfig() : {};
    if (replica.node_id === cfg.nodeId && this.nasHost) {
      const share = this.nasHost.findShareByVolumeId?.(replica.volume_id);
      if (share?.rootPath) {
        const replicaDir = path.join(share.rootPath, ...replica.sub_path.split('/').filter(Boolean));
        return createLocalDirAdapter(replicaDir, { ignoreMatcher });
      }
    }
    const vol = this.nasMeshRegistry?.findVolume?.(replica.node_id, replica.volume_id, { nodes });
    const baseUrl = vol?.mesh_ip && vol?.port
      ? `http://${vol.mesh_ip}:${vol.port}`
      : '';
    if (!baseUrl) return null;
    const peer = cfg.trustedPeers?.[replica.node_id];
    const headers = peer && this.peerAuthHeaders ? this.peerAuthHeaders(peer) : {};
    return createNasFsHttpAdapter({
      baseUrl,
      nodeId: replica.node_id,
      volumeId: replica.volume_id,
      subPath: replica.sub_path,
      headers,
      ignoreMatcher
    });
  }

  _checkPrimaryOnline(storage, nodes = []) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const primary = storage.primary;
    if (!primary) return false;
    if (primary.node_id === cfg.nodeId) {
      return Boolean(primary.path && fs.existsSync(primary.path));
    }
    return this.nasMeshRegistry
      ? this.nasMeshRegistry.isNodeOnline(primary.node_id, { nodes })
      : Boolean(nodes.find((n) => n.nodeId === primary.node_id)?.online);
  }

  _checkReplicaOnline(storage, nodes = []) {
    const replica = storage.replica;
    if (!replica) return false;
    const cfg = this.getConfig ? this.getConfig() : {};
    if (replica.node_id === cfg.nodeId && this.nasHost) {
      const share = this.nasHost.findShareByVolumeId?.(replica.volume_id);
      if (share?.rootPath && fs.existsSync(share.rootPath)) return true;
    }
    return this.nasMeshRegistry
      ? this.nasMeshRegistry.isVolumeOnline(replica.node_id, replica.volume_id, { nodes })
      : false;
  }

  attachReplica(projectId, replicaInput) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const project = this._findProject(projectId);
    if (!project) {
      const err = new Error(`Project "${projectId}" not found.`);
      err.code = 'PROJECT_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const storage = ensureProjectReplicaConfig(project, { selfNodeId: cfg.nodeId, replicaInput });
    if (storage.primary.node_id === cfg.nodeId && storage.primary.path && fs.existsSync(storage.primary.path)) {
      ensureDefaultTunlinkIgnore(storage.primary.path);
    }
    if (this.saveConfig) this.saveConfig(cfg);
    return { ok: true, project_id: project.id, storage };
  }

  getProjectReplicaStatus(projectId, { nodes = [] } = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const project = this._findProject(projectId);
    if (!project) {
      return { ok: false, code: 'PROJECT_NOT_FOUND', error: `Project "${projectId}" not found.` };
    }
    const storage = normalizeProjectStorage(project, { selfNodeId: cfg.nodeId });
    project.storage = storage;
    const primaryOnline = this._checkPrimaryOnline(storage, nodes);
    const replicaOnline = this._checkReplicaOnline(storage, nodes);
    const requiresPrimaryResync = Boolean(
      storage.replica && (
        storage.sync_state === SYNC_STATES.STALE ||
        storage.active_role === 'replica' ||
        (storage.last_writer_node && storage.last_writer_node !== storage.primary.node_id)
      )
    );
    return {
      ok: true,
      project_id: project.id,
      name: project.name,
      storage,
      primary_online: primaryOnline,
      replica_online: replicaOnline,
      requires_primary_resync: requiresPrimaryResync
    };
  }

  recordFailoverWrite(projectId, { writerNodeId = '' } = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const project = this._findProject(projectId);
    if (!project) return null;
    const storage = normalizeProjectStorage(project, { selfNodeId: cfg.nodeId });
    storage.project_epoch += 1;
    storage.last_writer_node = String(writerNodeId || storage.replica?.node_id || cfg.nodeId).trim();
    storage.active_role = 'replica';
    storage.sync_state = SYNC_STATES.STALE;
    project.storage = storage;
    if (this.saveConfig) this.saveConfig(cfg);
    return storage;
  }

  async syncProject(projectId, {
    direction = 'auto',
    nodes = [],
    primaryAdapter = null,
    replicaAdapter = null
  } = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const project = this._findProject(projectId);
    if (!project) {
      const err = new Error(`Project "${projectId}" not found.`);
      err.code = 'PROJECT_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const storage = normalizeProjectStorage(project, { selfNodeId: cfg.nodeId });
    project.storage = storage;
    if (!storage.replica) {
      const err = new Error(`Project "${project.id}" has no replica volume attached.`);
      err.code = 'PROJECT_NO_REPLICA';
      err.statusCode = 400;
      throw err;
    }

    const nowMs = this.nowFn();
    const ignoreMatcher = createIgnoreMatcher(loadIgnoreRules(storage.primary.path));
    const pAdapter = primaryAdapter || createLocalDirAdapter(storage.primary.path, { ignoreMatcher });
    const rAdapter = replicaAdapter || this._buildReplicaAdapter(storage, { nodes, ignoreMatcher });

    if (!rAdapter) {
      storage.sync_state = SYNC_STATES.STALE;
      if (this.saveConfig) this.saveConfig(cfg);
      const err = new Error(`Replica volume "${storage.replica.node_id}/${storage.replica.volume_id}" is unreachable.`);
      err.code = 'PROJECT_REPLICA_UNREACHABLE';
      err.statusCode = 503;
      throw err;
    }

    const [pAvail, rAvail] = await Promise.all([pAdapter.isAvailable(), rAdapter.isAvailable()]);
    if (!pAvail || !rAvail) {
      storage.sync_state = SYNC_STATES.STALE;
      if (this.saveConfig) this.saveConfig(cfg);
      const err = new Error(!pAvail ? 'Primary storage is offline.' : 'Replica storage is offline.');
      err.code = !pAvail ? 'PROJECT_PRIMARY_OFFLINE' : 'PROJECT_REPLICA_OFFLINE';
      err.statusCode = 503;
      throw err;
    }

    storage.sync_state = SYNC_STATES.SYNCING;
    if (this.saveConfig) this.saveConfig(cfg);

    try {
      const prevPrimaryManifest = await pAdapter.readManifest();
      const prevReplicaManifest = await rAdapter.readManifest();
      const baseManifest = this._loadBaseManifest(project.id) || prevPrimaryManifest || prevReplicaManifest || createEmptyManifest();

      const nextEpoch = storage.project_epoch + 1;
      const sourceManifest = await pAdapter.scanManifest({
        prevManifest: prevPrimaryManifest || baseManifest,
        epoch: nextEpoch,
        writerNode: storage.primary.node_id,
        nowMs
      });
      const targetManifest = await rAdapter.scanManifest({
        prevManifest: prevReplicaManifest || baseManifest,
        epoch: nextEpoch,
        writerNode: storage.replica.node_id,
        nowMs
      });

      const plan = computeThreeWaySyncPlan({
        baseManifest,
        sourceManifest,
        targetManifest,
        sourceNodeId: storage.primary.node_id,
        targetNodeId: storage.replica.node_id,
        direction,
        nowMs
      });

      const pushed = [];
      const pulled = [];
      const deletedLocal = [];
      const deletedRemote = [];
      const conflicts = [];
      const sqliteSnapshotted = [];

      for (const act of plan) {
        if (act.type === 'copy_to_target') {
          const { buffer, sqliteSnapMethod } = await pAdapter.readFileBuffer(act.relPath);
          if (sqliteSnapMethod) sqliteSnapshotted.push({ path: act.relPath, method: sqliteSnapMethod, direction: 'push' });
          await rAdapter.writeFileBuffer(act.relPath, buffer);
          pushed.push(act.relPath);
        } else if (act.type === 'copy_to_source') {
          const { buffer, sqliteSnapMethod } = await rAdapter.readFileBuffer(act.relPath);
          if (sqliteSnapMethod) sqliteSnapshotted.push({ path: act.relPath, method: sqliteSnapMethod, direction: 'pull' });
          await pAdapter.writeFileBuffer(act.relPath, buffer);
          pulled.push(act.relPath);
        } else if (act.type === 'delete_target') {
          await rAdapter.deleteFile(act.relPath);
          deletedRemote.push(act.relPath);
        } else if (act.type === 'delete_source') {
          await pAdapter.deleteFile(act.relPath);
          deletedLocal.push(act.relPath);
        } else if (act.type === 'conflict') {
          // Preserve BOTH versions safely — never overwrite either modified file!
          const srcExists = Boolean(sourceManifest.files[act.relPath]);
          const dstExists = Boolean(targetManifest.files[act.relPath]);
          if (dstExists) {
            const { buffer: dstBuf } = await rAdapter.readFileBuffer(act.relPath);
            await pAdapter.writeFileBuffer(act.sourceConflictPath, dstBuf);
          }
          if (srcExists) {
            const { buffer: srcBuf } = await pAdapter.readFileBuffer(act.relPath);
            await rAdapter.writeFileBuffer(act.targetConflictPath, srcBuf);
          }
          const conflictRec = {
            rel_path: act.relPath,
            reason: act.reason,
            source_conflict_path: dstExists ? act.sourceConflictPath : null,
            target_conflict_path: srcExists ? act.targetConflictPath : null,
            detected_at: new Date(nowMs).toISOString(),
            node_id: storage.replica.node_id
          };
          conflicts.push(conflictRec);
          storage.conflicts.push(conflictRec);
        }
      }

      const changedCount = pushed.length + pulled.length + deletedLocal.length + deletedRemote.length;
      if (changedCount > 0 || conflicts.length > 0) {
        storage.project_epoch = nextEpoch;
      }

      if (conflicts.length > 0) {
        storage.sync_state = SYNC_STATES.CONFLICT;
      } else {
        const finalManifest = await pAdapter.scanManifest({
          prevManifest: {
            ...sourceManifest,
            tombstones: { ...(sourceManifest.tombstones || {}), ...(targetManifest.tombstones || {}) }
          },
          epoch: storage.project_epoch,
          writerNode: storage.primary.node_id,
          nowMs: this.nowFn()
        });
        // Ensure tombstones for intentionally deleted files stay recorded
        const mergedTombs = pruneTombstones({
          ...(sourceManifest.tombstones || {}),
          ...(targetManifest.tombstones || {})
        }, nowMs);
        for (const rel of Object.keys(finalManifest.files)) {
          delete mergedTombs[rel];
        }
        finalManifest.tombstones = mergedTombs;

        await pAdapter.writeManifest(finalManifest);
        await rAdapter.writeManifest(finalManifest);
        this._saveBaseManifest(project.id, finalManifest);

        storage.last_writer_node = storage.primary.node_id;
        storage.active_role = 'primary';
        storage.sync_state = SYNC_STATES.IN_SYNC;
        storage.last_sync_at = new Date(this.nowFn()).toISOString();
      }

      project.storage = storage;
      if (this.saveConfig) this.saveConfig(cfg);

      return {
        ok: true,
        sync_state: storage.sync_state,
        project_epoch: storage.project_epoch,
        last_writer_node: storage.last_writer_node,
        pushed,
        pulled,
        deleted_local: deletedLocal,
        deleted_remote: deletedRemote,
        conflicts,
        sqlite_snapshotted: sqliteSnapshotted
      };
    } catch (err) {
      storage.sync_state = SYNC_STATES.STALE;
      project.storage = storage;
      if (this.saveConfig) this.saveConfig(cfg);
      throw err;
    }
  }

  async resolveExecutionTarget(projectId, {
    nodes = [],
    autoReconcile = true,
    primaryOnlineOverride = null,
    replicaOnlineOverride = null,
    primaryAdapter = null,
    replicaAdapter = null
  } = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const project = this._findProject(projectId);
    if (!project) {
      return { ok: false, blocked: true, code: 'PROJECT_NOT_FOUND', error: `Project "${projectId}" not found.` };
    }
    const storage = normalizeProjectStorage(project, { selfNodeId: cfg.nodeId });
    project.storage = storage;

    if (!storage.replica) {
      return { ok: true, role: 'primary', failover: false, path: storage.primary.path || project.path };
    }

    const primaryOnline = primaryOnlineOverride !== null
      ? Boolean(primaryOnlineOverride)
      : this._checkPrimaryOnline(storage, nodes);
    const replicaOnline = replicaOnlineOverride !== null
      ? Boolean(replicaOnlineOverride)
      : this._checkReplicaOnline(storage, nodes);

    // Case 1: Primary offline -> fail over to replica
    if (!primaryOnline) {
      if (!replicaOnline) {
        return {
          ok: false,
          blocked: true,
          code: 'PROJECT_STORAGE_UNAVAILABLE',
          sync_state: storage.sync_state,
          error: 'Both primary SSD and replica HDD volumes are offline.'
        };
      }
      this.recordFailoverWrite(project.id, { writerNodeId: storage.replica.node_id });
      const updated = normalizeProjectStorage(project, { selfNodeId: cfg.nodeId });
      let replicaPath = '';
      if (storage.replica.node_id === cfg.nodeId && this.nasHost) {
        const share = this.nasHost.findShareByVolumeId?.(storage.replica.volume_id);
        if (share?.rootPath) {
          replicaPath = path.join(share.rootPath, ...storage.replica.sub_path.split('/').filter(Boolean));
        }
      }
      return {
        ok: true,
        role: 'replica',
        failover: true,
        project_epoch: updated.project_epoch,
        last_writer_node: updated.last_writer_node,
        sync_state: updated.sync_state,
        replica: updated.replica,
        path: replicaPath
      };
    }

    // Case 2: Unresolved conflict blocks resume
    if (storage.sync_state === SYNC_STATES.CONFLICT) {
      return {
        ok: false,
        blocked: true,
        code: 'PROJECT_REPLICA_CONFLICT',
        sync_state: SYNC_STATES.CONFLICT,
        conflicts: storage.conflicts,
        error: `Project "${project.name}" has ${storage.conflicts.length} unresolved replica conflict(s). Resolve before resuming tasks.`
      };
    }

    // Case 3: Returning primary MUST pull newer changes from replica BEFORE resuming tasks
    const needsResync = (
      storage.sync_state === SYNC_STATES.STALE ||
      storage.active_role === 'replica' ||
      (storage.last_writer_node && storage.last_writer_node !== storage.primary.node_id)
    );
    if (needsResync) {
      if (!autoReconcile) {
        return {
          ok: false,
          blocked: true,
          code: 'PROJECT_PRIMARY_STALE',
          sync_state: storage.sync_state,
          last_writer_node: storage.last_writer_node,
          error: 'Primary returned online with stale state; pull newer changes from replica before resuming tasks.'
        };
      }
      try {
        const syncResult = await this.syncProject(project.id, {
          direction: 'pull_from_replica',
          nodes,
          primaryAdapter,
          replicaAdapter
        });
        if (syncResult.sync_state === SYNC_STATES.CONFLICT) {
          return {
            ok: false,
            blocked: true,
            code: 'PROJECT_REPLICA_CONFLICT',
            sync_state: SYNC_STATES.CONFLICT,
            conflicts: syncResult.conflicts,
            syncResult,
            error: `Replica re-sync produced ${syncResult.conflicts.length} conflict(s); resolve before resuming tasks.`
          };
        }
        return {
          ok: true,
          role: 'primary',
          failover: false,
          reconciled: true,
          sync_state: SYNC_STATES.IN_SYNC,
          project_epoch: syncResult.project_epoch,
          last_writer_node: syncResult.last_writer_node,
          path: storage.primary.path,
          syncResult
        };
      } catch (err) {
        return {
          ok: false,
          blocked: true,
          code: 'PROJECT_PRIMARY_RESYNC_FAILED',
          sync_state: SYNC_STATES.STALE,
          error: `Failed to pull newer changes from replica before resuming primary: ${err.message}`
        };
      }
    }

    // Case 4: Primary online & IN_SYNC
    return {
      ok: true,
      role: 'primary',
      failover: false,
      reconciled: false,
      sync_state: storage.sync_state,
      project_epoch: storage.project_epoch,
      last_writer_node: storage.last_writer_node,
      path: storage.primary.path
    };
  }

  resolveConflict(projectId, { relPath = '', resolveAll = false } = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const project = this._findProject(projectId);
    if (!project) {
      const err = new Error(`Project "${projectId}" not found.`);
      err.code = 'PROJECT_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const storage = normalizeProjectStorage(project, { selfNodeId: cfg.nodeId });
    if (resolveAll) {
      storage.conflicts = [];
    } else if (relPath) {
      const clean = toPosixRel(relPath);
      storage.conflicts = storage.conflicts.filter((c) => toPosixRel(c.rel_path) !== clean);
    }
    if (storage.conflicts.length === 0 && storage.sync_state === SYNC_STATES.CONFLICT) {
      storage.sync_state = SYNC_STATES.IN_SYNC;
    }
    project.storage = storage;
    if (this.saveConfig) this.saveConfig(cfg);
    return { ok: true, project_id: project.id, storage };
  }
}
