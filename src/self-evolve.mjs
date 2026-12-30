import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { checkDiskCapGuard, DISK_HARD_CAP_PERCENT } from './disk-watch.mjs';
import { checkPathAllowed } from './secret-guard.mjs';
import { extractJsonObject, listProjectFiles, runShell } from './executor.mjs';
import { enforceNoLiesGate } from './verification-harness.mjs';
import {
  evaluateChangedFilesPolicy,
  checkDomainFileSizeGuard,
  runBoundariesStrictCheck,
  EvolutionStrikeTracker,
  buildEvolutionEscalationPayload,
  upsertEvolutionEscalation,
  buildAutonomousResearchQuery,
  migrateLegacySelfEvolveSettings,
  pickStrongestAiNodeForEvolution,
  filterAndDedupRoadmapProposals,
  findUndefinedAddedCallsInDiff,
  validateNewModuleFilePolicy,
  precheckTestRelativeImports,
  validateNewWorktreeFile,
  classifyPatchFailureReason,
  formatZeroAppliedEditsReport
} from './evolution/index.mjs';

const execFileAsync = promisify(execFile);

// Extra hard-protected paths that autonomous self-heal must NEVER overwrite blindly
export const PROTECTED_SELF_HEAL_RE = /(^|\/)(data\/|\.git\/|\.env\b|keys\/|vault|src\/auth\.mjs|src\/secret-guard\.mjs|src\/self-evolve\.mjs|src\/owner-sovereignty\.mjs|src\/updater\.mjs|src\/antigravity-bridge\.mjs|package-lock\.json)/i;
const CANARY_WINDOW_MS = 5 * 60 * 1000;
export const SELF_EVOLVE_LOCATE_TIMEOUT_MS = 240_000;
export const SELF_EVOLVE_ROUND_TIMEOUT_MS = 600_000;
export const ROADMAP_PATH = path.join(DATA_DIR, 'evolution-roadmap.json');

export function safeRepoPath(relPath, repoRoot = ROOT_DIR) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean || clean.includes('..')) throw new Error(`Đường dẫn không hợp lệ: ${relPath}`);
  if (!checkPathAllowed(clean).allowed || PROTECTED_SELF_HEAL_RE.test(clean)) {
    throw new Error(`File được bảo vệ, AI tự sửa không được phép ghi đè: ${clean}`);
  }
  const base = path.resolve(repoRoot || ROOT_DIR);
  const full = path.resolve(base, clean);
  if (!full.startsWith(base + path.sep)) {
    throw new Error(`Đường dẫn vượt ngoài thư mục dự án: ${relPath}`);
  }
  return { clean, full };
}

function bumpPatchVersion(ver) {
  const m = String(ver || '5.1.0').trim().match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!m) return '5.1.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}${m[4] || ''}`;
}

async function execGit(args, cwd, timeoutMs = 20000) {
  const { stdout, stderr } = await execFileAsync('git', args, { cwd, timeout: timeoutMs, windowsHide: true });
  return { stdout: String(stdout || ''), stderr: String(stderr || '') };
}

function escapeRegExpStr(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveSelfEvolveAiTarget(cfg = {}) {
  const rawNode = String(cfg?.leadAi?.nodeId || '').trim();
  const targetNodeId = (!rawNode || rawNode === '__auto__' || rawNode === 'auto')
    ? String(cfg?.nodeId || '').trim()
    : rawNode;
  const rawEng = String(cfg?.leadAi?.engine || '').trim();
  const engine = (!rawEng || rawEng === 'auto-smart' || rawEng === 'auto')
    ? 'local-ai'
    : rawEng;
  const model = String(cfg?.leadAi?.model || cfg?.activeModel || '').trim();
  return { targetNodeId, engine, model };
}

export function extractContextWindows(toolkit, relPath, issue = {}, locJson = null, maxTotalLines = 240) {
  const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const baseName = path.posix.basename(cleanRel);
  const textBlob = [issue?.title, issue?.detail, issue?.stack].filter(Boolean).join('\n');
  const prioritized = []; // { start, end, score }

  const addWindow = (ln, before, after, score) => {
    if (!Number.isFinite(ln) || ln < 1) return;
    prioritized.push({ start: Math.max(1, ln - before), end: ln + after, score });
  };

  // 1) Explicit ranges returned by locate step (highest priority)
  if (Array.isArray(locJson?.readRanges)) {
    for (const r of locJson.readRanges) {
      if (!r?.path) continue;
      const rClean = String(r.path).replace(/\\/g, '/').replace(/^\.\//, '');
      if (rClean === cleanRel || path.posix.basename(rClean) === baseName) {
        const s = Math.max(1, Number(r.startLine) || 1);
        const e = Math.max(s, Number(r.endLine) || s + 90);
        prioritized.push({ start: s, end: e, score: 100 });
      }
    }
  }

  // 2) Primary error symbols (quoted identifiers, "<x> is not defined", /api/..., locate searchTerms)
  const primaryTerms = new Set();
  if (Array.isArray(locJson?.searchTerms)) {
    for (const t of locJson.searchTerms) {
      const s = String(t || '').trim();
      if (s.length >= 3) primaryTerms.add(s);
    }
  }
  for (const m of textBlob.matchAll(/['"`]([A-Za-z_$][A-Za-z0-9_$-]{2,60})['"`]/g)) {
    primaryTerms.add(m[1]);
  }
  for (const m of textBlob.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{2,50})\s+is not defined\b/g)) {
    primaryTerms.add(m[1]);
  }
  for (const m of textBlob.matchAll(/(\/api\/[A-Za-z0-9_./-]{2,80})/g)) {
    primaryTerms.add(m[1]);
  }
  // Extract camelCase / snake_case code symbols mentioned in title/detail (e.g. describeFetchFailure, aiProxyErr)
  for (const m of textBlob.matchAll(/\b([a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*|[a-z]+_[a-z0-9_]+)\b/g)) {
    if (m[1].length >= 5 && m[1].length <= 60) primaryTerms.add(m[1]);
  }
  for (const term of [...primaryTerms].slice(0, 7)) {
    try {
      const hits = toolkit.grepSearch(term, { dir: cleanRel, maxMatches: 4 });
      hits.forEach((h, idx) => addWindow(h.line, 25, 35, 95 - idx * 3));
    } catch {}
  }

  // 3) Explicit line numbers from stack trace / detail mentioning this file (top frame first)
  if (baseName) {
    const lineRe = new RegExp(`(?:^|[\\\\/\\s(:])${escapeRegExpStr(baseName)}(?:\\?[^:\\s)]*)?:(\\d{1,6})(?::\\d+)?`, 'gi');
    let m;
    let frameIdx = 0;
    while ((m = lineRe.exec(textBlob)) !== null) {
      const ln = Number(m[1]);
      if (Number.isFinite(ln) && ln >= 1) {
        addWindow(ln, 30, 45, 85 - frameIdx * 5);
        frameIdx += 1;
      }
      if (frameIdx >= 5) break;
    }
  }

  // 4) Secondary stack function names
  const secondaryTerms = new Set();
  for (const m of textBlob.matchAll(/\bat\s+([A-Za-z_$][A-Za-z0-9_$.]{2,60})\s*\(/g)) {
    const fn = m[1].split('.').pop();
    if (fn && fn.length >= 3 && !primaryTerms.has(fn)) secondaryTerms.add(fn);
  }
  for (const term of [...secondaryTerms].slice(0, 3)) {
    try {
      const hits = toolkit.grepSearch(term, { dir: cleanRel, maxMatches: 2 });
      hits.forEach((h) => addWindow(h.line, 20, 30, 55));
    } catch {}
  }

  if (prioritized.length === 0) {
    return toolkit.readLines(cleanRel, 1, 220);
  }

  // Select ranges in descending priority order within maxTotalLines budget
  prioritized.sort((a, b) => b.score - a.score || a.start - b.start);
  const selected = [];
  let budgetLeft = maxTotalLines;

  for (const win of prioritized) {
    if (budgetLeft <= 0) break;
    let s = win.start;
    let e = win.end;
    // Skip or trim if completely covered by existing selected intervals
    const overlaps = selected.filter((x) => !(e < x[0] || s > x[1]));
    let estNew = e - s + 1;
    if (overlaps.length > 0) {
      let covered = 0;
      for (const ov of overlaps) {
        covered += Math.max(0, Math.min(e, ov[1]) - Math.max(s, ov[0]) + 1);
      }
      estNew = Math.max(0, estNew - covered);
      if (estNew === 0) continue;
    }
    if (estNew > budgetLeft) {
      e = Math.max(s, s + budgetLeft - 1);
      estNew = e - s + 1;
    }
    selected.push([s, e]);
    budgetLeft -= estNew;
  }

  // Sort selected ranges top-to-bottom and merge overlapping/adjacent windows
  selected.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of selected) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1] + 6) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  const parts = [];
  let totalLines = 0;
  let firstStart = 1;
  let lastEnd = 1;
  let outPath = cleanRel;

  for (const [s, e] of merged) {
    const slice = toolkit.readLines(cleanRel, s, e);
    outPath = slice.path;
    totalLines = slice.totalLines;
    if (parts.length === 0) firstStart = slice.startLine;
    lastEnd = slice.endLine;
    parts.push(slice.content);
  }

  return {
    path: outPath,
    totalLines,
    startLine: firstStart,
    endLine: lastEnd,
    content: parts.join('\n... (omitted lines) ...\n')
  };
}

export function createWorktreeToolkit(worktreeDir) {
  const root = path.resolve(worktreeDir);

  const walkFiles = (dir, out = []) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'data') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkFiles(full, out);
      else if (ent.isFile() && /\.(mjs|js|cjs|ts|html|css|json|md)$/i.test(ent.name)) out.push(full);
    }
    return out;
  };

  const assertRelativeImportsExist = (full, text, label = 'File') => {
    const rel = path.relative(root, full).replace(/\\/g, '/');
    const pre = precheckTestRelativeImports({
      worktreeDir: root,
      testRelPath: rel,
      sourceText: text
    });
    if (!pre.ok) {
      const missingText = pre.missing.map((m) => `${m.specifier} (-> ${m.resolvedRelPath})`).join(', ');
      const err = new Error(`${label} import file không tồn tại: ${missingText} (chỉ được import module đã tồn tại trong repo)`);
      err.code = 'MISSING_IMPORT_MODULE';
      err.missing = pre.missing;
      throw err;
    }
  };

  return {
    worktreeDir: root,

    grepSearch(pattern, { dir = '', maxMatches = 30 } = {}) {
      const targetRoot = dir ? safeRepoPath(dir, root).full : root;
      if (!fs.existsSync(targetRoot)) return [];
      const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const files = fs.statSync(targetRoot).isDirectory() ? walkFiles(targetRoot) : [targetRoot];
      const matches = [];
      for (const file of files) {
        if (matches.length >= maxMatches) break;
        let lines;
        try {
          lines = fs.readFileSync(file, 'utf8').split('\n');
        } catch {
          continue;
        }
        const rel = path.relative(root, file).replace(/\\/g, '/');
        for (let i = 0; i < lines.length; i += 1) {
          if (re.test(lines[i])) {
            matches.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 220) });
            if (matches.length >= maxMatches) break;
          }
        }
      }
      return matches;
    },

    readLines(relPath, startLine = 1, endLine = 120) {
      const { clean, full } = safeRepoPath(relPath, root);
      if (!fs.existsSync(full)) throw new Error(`Không tìm thấy file: ${clean}`);
      const allLines = fs.readFileSync(full, 'utf8').split('\n');
      const s = Math.max(1, Math.min(allLines.length, Number(startLine) || 1));
      const e = Math.max(s, Math.min(allLines.length, Number(endLine) || s + 119));
      const numbered = [];
      for (let i = s; i <= e; i += 1) {
        numbered.push(`${i}: ${allLines[i - 1]}`);
      }
      return { path: clean, totalLines: allLines.length, startLine: s, endLine: e, content: numbered.join('\n') };
    },

    applyExactEdit(relPath, find, replace) {
      if (typeof find !== 'string' || !find) throw new Error('Thiếu đoạn tìm kiếm (find) hợp lệ.');
      if (typeof replace !== 'string') throw new Error('Thiếu nội dung thay thế (replace) hợp lệ.');
      const { clean, full } = safeRepoPath(relPath, root);
      if (!fs.existsSync(full)) throw new Error(`Không tìm thấy file để sửa: ${clean}`);
      const orig = fs.readFileSync(full, 'utf8');
      if (!orig.includes(find)) {
        return { ok: false, path: clean, reason: `Không tìm thấy đoạn mã gốc khớp chính xác trong ${clean}` };
      }
      const next = orig.replace(find, replace);
      fs.writeFileSync(full, next, 'utf8');
      return { ok: true, path: clean };
    },

    createNewFile(relPath, content) {
      const { clean, full } = safeRepoPath(relPath, root);
      const v = validateNewWorktreeFile({
        worktreeDir: root,
        relPath: clean,
        content,
        maxLoc: 400,
        actor: 'local-ai'
      });
      if (!v.ok) {
        const err = new Error(v.reason);
        err.code = v.code;
        throw err;
      }
      const text = String(content || '');
      assertRelativeImportsExist(full, text, 'File mới');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text, 'utf8');
      return { ok: true, path: clean, lines: v.lines, tier: v.tier, barrelPath: v.barrelPath };
    },

    createRegressionTest(relPath, content) {
      const { clean, full } = safeRepoPath(relPath, root);
      if (!/^tests\/.+\.(?:test\.)?mjs$/i.test(clean)) {
        throw new Error(`Regression test phải nằm trong tests/*.test.mjs: ${clean}`);
      }
      const text = String(content || '');
      if (!text || text.trim().length < 20) {
        throw new Error('Nội dung regression test quá ngắn hoặc trống.');
      }
      assertRelativeImportsExist(full, text, 'Regression test');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text, 'utf8');
      return { ok: true, path: clean };
    }
  };
}

export async function evaluateCanaryWatchdog({
  dataDir = DATA_DIR,
  repoRoot = ROOT_DIR,
  healthOk = true,
  nowMs = Date.now(),
  revertFn = null
} = {}) {
  const canaryPath = path.join(dataDir, 'evolve-canary.json');
  if (!fs.existsSync(canaryPath)) return { active: false, status: 'none' };

  let canary;
  try {
    canary = JSON.parse(fs.readFileSync(canaryPath, 'utf8'));
  } catch {
    return { active: false, status: 'corrupt' };
  }
  if (!canary || canary.status !== 'monitoring') {
    return { active: false, status: canary?.status || 'idle', canary };
  }

  const startedAtMs = new Date(canary.startedAt).getTime() || 0;
  const elapsedMs = Math.max(0, nowMs - startedAtMs);

  if (!healthOk) {
    let reverted = false;
    let revertError = '';
    try {
      if (typeof revertFn === 'function') {
        await revertFn(canary);
        reverted = true;
      } else if (canary.mergeCommit) {
        try {
          await execGit(['revert', '-m', '1', '--no-edit', canary.mergeCommit], repoRoot);
        } catch {
          await execGit(['revert', '--no-edit', canary.mergeCommit], repoRoot);
        }
        reverted = true;
      }
    } catch (err) {
      revertError = err.message;
    }
    canary.status = reverted ? 'rolled_back' : 'rollback_failed';
    canary.finishedAt = new Date(nowMs).toISOString();
    canary.reason = 'Health/crash detected within canary watchdog window';
    canary.revertError = revertError;
    atomicWriteFileSync(canaryPath, JSON.stringify(canary, null, 2), 'utf8');
    return { active: false, rolledBack: reverted, status: canary.status, canary };
  }

  if (elapsedMs >= (canary.windowMs || CANARY_WINDOW_MS)) {
    canary.status = 'promoted';
    canary.finishedAt = new Date(nowMs).toISOString();
    atomicWriteFileSync(canaryPath, JSON.stringify(canary, null, 2), 'utf8');
    return { active: false, promoted: true, status: 'promoted', canary };
  }

  return {
    active: true,
    status: 'monitoring',
    remainingMs: Math.max(0, (canary.windowMs || CANARY_WINDOW_MS) - elapsedMs),
    canary
  };
}

export class SelfEvolveManager {
  constructor({
    getConfig,
    swarm = null,
    autoPush = null,
    cloudHub = null,
    worklog = null,
    onVersionBump = null,
    localMemory = null,
    onEscalateAntigravity = null,
    helpRequests = null,
    getArchLinkUrl = null,
    dataDir = DATA_DIR,
    repoRoot = ROOT_DIR
  } = {}) {
    this.getConfig = getConfig;
    this.swarm = swarm;
    this.autoPush = autoPush;
    this.cloudHub = cloudHub;
    this.worklog = worklog;
    this.onVersionBump = onVersionBump;
    this.localMemory = localMemory;
    this.onEscalateAntigravity = typeof onEscalateAntigravity === 'function' ? onEscalateAntigravity : null;
    this.helpRequests = helpRequests;
    this.getArchLinkUrl = typeof getArchLinkUrl === 'function' ? getArchLinkUrl : null;
    this.strikeTracker = new EvolutionStrikeTracker({ maxStrikes: 2 });
    this.dataDir = dataDir || DATA_DIR;
    this.repoRoot = repoRoot || ROOT_DIR;
    this.issuesPath = path.join(this.dataDir, 'self-evolve.state.json');
    this.canaryPath = path.join(this.dataDir, 'evolve-canary.json');
    this.fixingIssueId = null;
    this.state = this.load();
  }

  _ensureDir() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    else fs.mkdirSync(this.dataDir, { recursive: true });
  }

  defaultState() {
    return {
      settings: {
        autoCaptureErrors: true,
        autoFixEnabled: true,
        autoPublishOnPass: true,
        autoBumpVersion: true,
        verifyCommand: '',
        mode: 'canary' // review | canary
      },
      issues: [],
      runs: []
    };
  }

  load() {
    this._ensureDir();
    if (!fs.existsSync(this.issuesPath)) return this.defaultState();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.issuesPath, 'utf8'));
      const def = this.defaultState();
      return {
        settings: migrateLegacySelfEvolveSettings(parsed.settings || {}, def.settings),
        issues: Array.isArray(parsed.issues) ? parsed.issues.slice(0, 120) : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs.slice(0, 60) : []
      };
    } catch {
      return this.defaultState();
    }
  }

  save() {
    this._ensureDir();
    this.state.issues = (this.state.issues || []).slice(0, 120);
    this.state.runs = (this.state.runs || []).slice(0, 60);
    atomicWriteFileSync(this.issuesPath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  _checkDiskCap() {
    return checkDiskCapGuard({
      paths: [this.dataDir, this.repoRoot].filter(Boolean),
      maxUsedPercent: DISK_HARD_CAP_PERCENT
    });
  }

  _readCanary() {
    try {
      if (!fs.existsSync(this.canaryPath)) return null;
      return JSON.parse(fs.readFileSync(this.canaryPath, 'utf8'));
    } catch {
      return null;
    }
  }

  getPublicState() {
    const openCount = this.state.issues.filter((i) => i.status === 'open' || i.status === 'failed').length;
    const publishedCount = this.state.issues.filter((i) => i.status === 'published' || i.status === 'verified').length;
    const reviewCount = this.state.issues.filter((i) => i.status === 'awaiting_review').length;
    return {
      settings: this.state.settings,
      fixingIssueId: this.fixingIssueId,
      canary: this._readCanary(),
      counts: {
        total: this.state.issues.length,
        open: openCount,
        awaitingReview: reviewCount,
        fixed: publishedCount
      },
      issues: this.state.issues.slice(0, 40),
      runs: this.state.runs.slice(0, 20)
    };
  }

  updateSettings(patch = {}) {
    const s = this.state.settings;
    if (typeof patch.autoCaptureErrors === 'boolean') s.autoCaptureErrors = patch.autoCaptureErrors;
    if (typeof patch.autoFixEnabled === 'boolean') s.autoFixEnabled = patch.autoFixEnabled;
    if (typeof patch.autoPublishOnPass === 'boolean') s.autoPublishOnPass = patch.autoPublishOnPass;
    if (typeof patch.autoBumpVersion === 'boolean') s.autoBumpVersion = patch.autoBumpVersion;
    if (typeof patch.verifyCommand === 'string') s.verifyCommand = patch.verifyCommand.trim().slice(0, 240);
    if (patch.mode === 'review' || patch.mode === 'canary') s.mode = patch.mode;
    s.userConfigured = true;
    this.save();
    return this.getPublicState();
  }

  // =========================================================
  // 1. Log any Runtime Error or User Annoyance / Friction
  // =========================================================
  reportIssue({
    kind = 'error',
    severity = 'medium',
    source = 'user',
    title = '',
    detail = '',
    stack = '',
    fileHint = '',
    autoTrigger = false,
    priorityScore = 0
  } = {}) {
    if (!this.state.settings.autoCaptureErrors && !['user', 'telegram', 'discord', 'backlog', 'learning_signals', 'feedback_forum', 'log_auditor'].includes(source)) {
      return null;
    }
    const cleanTitle = String(title || detail || 'Lỗi chưa rõ nguyên nhân').replace(/\s+/g, ' ').trim().slice(0, 180);
    const cleanDetail = String(detail || '').trim().slice(0, 3000);
    const cleanStack = String(stack || '').trim().slice(0, 2500);
    const fingerprint = crypto
      .createHash('sha1')
      .update(`${kind}:${source}:${cleanTitle.toLowerCase().slice(0, 100)}`)
      .digest('hex')
      .slice(0, 12);

    const now = new Date().toISOString();
    const existing = this.state.issues.find((i) => i.fingerprint === fingerprint && (i.status === 'open' || i.status === 'failed'));
    if (existing) {
      existing.count = (existing.count || 1) + 1;
      existing.lastSeenAt = now;
      if (priorityScore > (existing.priorityScore || 0)) existing.priorityScore = priorityScore;
      if (cleanDetail && cleanDetail.length > (existing.detail || '').length) existing.detail = cleanDetail;
      if (cleanStack && !existing.stack) existing.stack = cleanStack;
      this.save();
      return existing;
    }

    const basePriority = Number(priorityScore) || (severity === 'high' ? 80 : severity === 'medium' ? 50 : 20);
    const issue = {
      id: `iss-${crypto.randomBytes(4).toString('hex')}`,
      fingerprint,
      kind,
      severity,
      source,
      title: cleanTitle,
      detail: cleanDetail,
      stack: cleanStack,
      fileHint: String(fileHint || '').trim().slice(0, 160),
      priorityScore: basePriority,
      status: 'open', // open | fixing | testing | awaiting_review | verified | published | failed
      count: 1,
      createdAt: now,
      lastSeenAt: now,
      fixSummary: '',
      modifiedFiles: [],
      testOutput: '',
      worktreeBranch: '',
      worktreeDir: '',
      reviewDiff: '',
      publishedCommit: '',
      publishedVersion: '',
      lastError: ''
    };

    this.state.issues.unshift(issue);
    this.save();

    if ((autoTrigger || (this.state.settings.autoFixEnabled && severity === 'high')) && !this.fixingIssueId) {
      setTimeout(() => {
        this.runSelfHealPipeline(issue.id, { autoPublish: this.state.settings.autoPublishOnPass }).catch(() => {});
      }, 1500);
    }

    return issue;
  }

  deleteIssue(issueId) {
    const target = this.state.issues.find((i) => i.id === issueId);
    if (target?.worktreeDir && target?.worktreeBranch) {
      this._cleanupWorktree(target.worktreeDir, target.worktreeBranch).catch(() => {});
    }
    this.state.issues = this.state.issues.filter((i) => i.id !== issueId);
    this.save();
  }

  // =========================================================
  // 1b. Priority Backlog Collector (Log Auditor + Feedback Forum + Learning Signals)
  // =========================================================
  collectPriorityBacklog({
    logAuditor = null,
    feedbackForum = null,
    learningSignals = null,
    minNegativeCount = 2
  } = {}) {
    const collected = [];

    // 1. Log Auditor anomalies
    try {
      const incidents = logAuditor?.listIncidents?.({ limit: 30 }) || logAuditor?.getPublicState?.()?.incidents || [];
      for (const inc of incidents) {
        if (!inc || inc.status === 'resolved') continue;
        const issue = this.reportIssue({
          kind: 'error',
          severity: inc.severity === 'critical' || inc.severity === 'high' ? 'high' : 'medium',
          source: 'log_auditor',
          title: inc.title || inc.pattern || 'Lỗi Log Auditor phát hiện',
          detail: inc.sample || inc.detail || '',
          fileHint: inc.fileHint || '',
          priorityScore: inc.severity === 'critical' ? 95 : 75
        });
        if (issue) collected.push(issue);
      }
    } catch {}

    // 2. Feedback Forum posts sorted by upvotes
    try {
      const posts = feedbackForum?.listPosts?.() || feedbackForum?.getPublicState?.()?.posts || [];
      for (const p of posts) {
        if (!p || p.status === 'done' || p.status === 'closed') continue;
        const votes = Number(p.upvotes || p.votes || 0);
        const issue = this.reportIssue({
          kind: p.category === 'bug' ? 'error' : 'friction',
          severity: votes >= 3 ? 'high' : 'medium',
          source: 'feedback_forum',
          title: p.title || 'Góp ý từ Forum nội bộ',
          detail: p.description || p.content || '',
          priorityScore: 55 + votes * 10
        });
        if (issue) collected.push(issue);
      }
    } catch {}

    // 3. Learning Signals negative clusters
    try {
      const negatives = learningSignals?.listSignals?.({ vote: 'down', limit: 120 }) || [];
      const clusters = new Map();
      for (const sig of negatives) {
        const key = String(sig.userNote || sig.taskCategory || 'general').trim() || 'general';
        if (!clusters.has(key)) clusters.set(key, []);
        clusters.get(key).push(sig);
      }
      for (const [reason, items] of clusters.entries()) {
        if (items.length < minNegativeCount) continue;
        const issue = this.reportIssue({
          kind: 'friction',
          severity: items.length >= 4 ? 'high' : 'medium',
          source: 'learning_signals',
          title: `Tối ưu trải nghiệm: ${reason} (${items.length}× 👎)`,
          detail: items.slice(0, 3).map((x) => `- [${x.taskCategory}/${x.model}] ${x.promptExcerpt || ''}`).join('\n'),
          priorityScore: 60 + items.length * 12
        });
        if (issue) collected.push(issue);
      }
    } catch {}

    // Sort open backlog by priorityScore desc
    const backlog = this.state.issues
      .filter((i) => i.status === 'open' || i.status === 'failed')
      .sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));

    return { ok: true, imported: collected.length, backlog };
  }

  // =========================================================
  // 2. Git Worktree Isolation + 3-Round Verification Gate
  // =========================================================
  async _createWorktree(issueId) {
    const branch = `evolve/${issueId}`;
    const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tunlink-${issueId}-`));
    const wtDir = path.join(wtRoot, 'repo');
    // Remove pre-existing branch if re-running same issue
    try { await execGit(['worktree', 'prune'], this.repoRoot); } catch {}
    try { await execGit(['branch', '-D', branch], this.repoRoot); } catch {}
    await execGit(['worktree', 'add', '-b', branch, wtDir, 'HEAD'], this.repoRoot);
    return { wtRoot, wtDir, branch };
  }

  async _cleanupWorktree(wtDir, branch) {
    try {
      if (wtDir) await execGit(['worktree', 'remove', '--force', wtDir], this.repoRoot);
    } catch {}
    try {
      if (branch) await execGit(['branch', '-D', branch], this.repoRoot);
    } catch {}
    try {
      if (wtDir) {
        const parent = path.dirname(wtDir);
        if (parent.includes('tunlink-')) fs.rmSync(parent, { recursive: true, force: true });
      }
    } catch {}
  }

  async _getWorktreeDiff(wtDir) {
    try {
      await execGit(['add', '-N', '.'], wtDir);
      const { stdout } = await execGit(['diff', '--no-color'], wtDir);
      return stdout.slice(0, 40000);
    } catch {
      return '';
    }
  }

  async verifyCodebase(modifiedFiles = [], targetRoot = this.repoRoot) {
    const root = path.resolve(targetRoot || this.repoRoot);
    const logs = [];
    const jsTargets = new Set();
    for (const baseline of ['src/server.mjs', 'public/app.js', 'public/chat.js']) {
      if (fs.existsSync(path.join(root, baseline))) jsTargets.add(baseline);
    }
    const testTargets = new Set();
    for (const rel of modifiedFiles) {
      const cleanRel = String(rel || '').replace(/\\/g, '/');
      if (/\.(mjs|js|cjs)$/i.test(cleanRel)) jsTargets.add(cleanRel);
      if (/^tests\/.+\.test\.mjs$/i.test(cleanRel)) {
        testTargets.add(cleanRel);
      } else {
        const mSrc = cleanRel.match(/^src\/(.+?)\.(mjs|js|cjs)$/i);
        if (mSrc) {
          const autoTestRel = `tests/${mSrc[1]}.test.mjs`;
          if (fs.existsSync(path.join(root, autoTestRel))) testTargets.add(autoTestRel);
        }
      }
    }

    for (const rel of jsTargets) {
      const full = path.resolve(root, rel);
      if (!fs.existsSync(full)) continue;
      try {
        await execFileAsync(process.execPath, ['--check', full], { timeout: 10000, windowsHide: true });
        logs.push(`✅ Syntax OK: ${rel}`);
      } catch (err) {
        const msg = (err.stderr || err.message || 'Syntax error').trim().slice(0, 400);
        logs.push(`❌ Syntax FAIL (${rel}): ${msg}`);
        return { ok: false, logs, error: `Lỗi cú pháp trong ${rel}: ${msg}` };
      }
    }

    const pkgFull = path.join(root, 'package.json');
    if (fs.existsSync(pkgFull)) {
      try {
        JSON.parse(fs.readFileSync(pkgFull, 'utf8'));
        logs.push('✅ package.json hợp lệ');
      } catch (err) {
        return { ok: false, logs, error: `package.json lỗi JSON: ${err.message}` };
      }
    }

    if (fs.existsSync(path.join(root, 'scripts', 'check-boundaries.mjs'))) {
      const bRes = runBoundariesStrictCheck({ worktreeDir: root });
      if (!bRes.ok) {
        logs.push(`❌ Boundaries FAIL: ${bRes.error}`);
        return { ok: false, logs, error: `Kiểm tra ranh giới kiến trúc (--strict) thất bại: ${bRes.error}` };
      }
      logs.push('✅ Boundaries --strict OK');
    }

    for (const tRel of testTargets) {
      const tFull = path.resolve(root, tRel);
      if (!fs.existsSync(tFull)) continue;
      const pre = precheckTestRelativeImports({ worktreeDir: root, testRelPath: tRel });
      if (!pre.ok) {
        logs.push(`❌ Pre-check import FAIL (${tRel}): ${pre.error}`);
        return { ok: false, logs, error: pre.error };
      }
      try {
        const childEnv = { ...process.env };
        delete childEnv.NODE_TEST_CONTEXT;
        const { stdout } = await execFileAsync(process.execPath, ['--test', tFull], {
          cwd: root,
          env: childEnv,
          timeout: 45000,
          windowsHide: true
        });
        logs.push(`✅ Test PASS (${tRel})`);
        if (stdout) logs.push(stdout.slice(0, 400));
      } catch (err) {
        const msg = (err.stderr || err.stdout || err.message || 'Test fail').trim().slice(0, 500);
        logs.push(`❌ Test FAIL (${tRel}): ${msg}`);
        return { ok: false, logs, error: `Regression test ${tRel} thất bại: ${msg}` };
      }
    }

    const customCmd = this.state.settings.verifyCommand;
    if (customCmd) {
      const res = await runShell(customCmd, root, 60000);
      logs.push(`${res.exitCode === 0 ? '✅' : '❌'} Test (${customCmd}): exit=${res.exitCode}`);
      if (res.stdout) logs.push(res.stdout.slice(0, 500));
      if (res.exitCode !== 0) {
        return { ok: false, logs, error: `Lệnh test thất bại (exit ${res.exitCode}): ${(res.stderr || res.stdout).slice(0, 300)}` };
      }
    }

    return { ok: true, logs };
  }

  bumpProjectVersionFiles(targetRoot = this.repoRoot) {
    const root = path.resolve(targetRoot || this.repoRoot);
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const srvPath = path.join(root, 'src', 'server.mjs');
    const srvRaw = fs.existsSync(srvPath) ? fs.readFileSync(srvPath, 'utf8') : '';
    const srvVerMatch = srvRaw.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
    const srvVer = srvVerMatch ? srvVerMatch[1] : '5.1.0';
    const pkgVer = pkg.version || '5.1.0';
    const parseV = (v) => String(v || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    const [a1, a2, a3] = parseV(pkgVer);
    const [b1, b2, b3] = parseV(srvVer);
    const baseVer = (b1 > a1 || (b1 === a1 && (b2 > a2 || (b2 === a2 && b3 > a3)))) ? srvVer : pkgVer;
    const nextVer = bumpPatchVersion(baseVer);
    pkg.version = nextVer;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

    if (srvRaw) {
      const updated = srvRaw.replace(/(const|let)(\s+APP_VERSION\s*=\s*)'[^']+';/, `$1$2'${nextVer}';`);
      if (updated !== srvRaw) fs.writeFileSync(srvPath, updated, 'utf8');
    }
    try { this.onVersionBump?.(nextVer); } catch {}
    return { oldVer: baseVer, nextVer };
  }

  // =========================================================
  // 3. Self-Evolve v2 Pipeline (Worktree + 3-Round Repair + Review/Canary)
  // =========================================================
  async _resolveBestAiTarget(cfg = {}) {
    const rawNode = String(cfg?.leadAi?.nodeId || '').trim();
    const isAuto = !rawNode || rawNode === '__auto__' || rawNode === 'auto';
    if (isAuto && typeof this.swarm?.getLinkedNodes === 'function') {
      try {
        const nodes = await this.swarm.getLinkedNodes({ includeHubSiblings: true });
        const best = pickStrongestAiNodeForEvolution(nodes, cfg?.nodeId, {
          activeWorkByNode: this.swarm?.activeWorkByNode,
          roundRobinState: this.swarm?.roundRobinState
        });
        if (best?.targetNodeId) return best;
      } catch {}
    }
    return resolveSelfEvolveAiTarget(cfg);
  }

  async _callAiWithFallback(aiTarget, prompt, { timeoutMs = 0 } = {}) {
    const makeSignal = () => (timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);
    try {
      const resp = await this.swarm.callNodeAi({
        targetNodeId: aiTarget.targetNodeId,
        engine: aiTarget.engine,
        model: aiTarget.model,
        prompt,
        ...(timeoutMs > 0 ? { signal: makeSignal() } : {})
      });
      if (resp && resp.ok !== false && resp.reply) return resp;
      throw new Error(resp?.error || 'AI returned empty response');
    } catch (primaryErr) {
      if (aiTarget.engine === 'auto' && !aiTarget.targetNodeId) throw primaryErr;
      return this.swarm.callNodeAi({
        targetNodeId: '',
        engine: 'auto',
        model: '',
        prompt,
        ...(timeoutMs > 0 ? { signal: makeSignal() } : {})
      });
    }
  }

  async runSelfHealV2(issueId, { mode = null, maxRounds = 3, autoPublish = null } = {}) {
    const diskGuard = this._checkDiskCap();
    if (!diskGuard.allowed) {
      return { ok: false, blockedByDiskGuard: true, reason: diskGuard.reason, diskGuard };
    }
    if (this.fixingIssueId) {
      throw new Error(`AI đang bận tự sửa sự cố ${this.fixingIssueId}. Vui lòng đợi hoàn tất.`);
    }
    const issue = this.state.issues.find((i) => i.id === issueId);
    if (!issue) throw new Error(`Không tìm thấy log sự cố: ${issueId}`);
    if (!this.swarm) throw new Error('AI Swarm chưa sẵn sàng để tự sửa mã nguồn.');

    const effectiveMode = mode === 'canary' || mode === 'review' ? mode : (this.state.settings.mode || 'review');
    const shouldPublish = autoPublish !== null ? Boolean(autoPublish) : Boolean(this.state.settings.autoPublishOnPass);
    const roundsLimit = Math.max(1, Math.min(3, Number(maxRounds) || 3));
    const runId = `heal-${crypto.randomBytes(4).toString('hex')}`;
    const startedAt = Date.now();

    this.fixingIssueId = issue.id;
    issue.status = 'fixing';
    issue.lastError = '';
    this.save();

    const runRec = {
      id: runId,
      issueId: issue.id,
      issueTitle: issue.title,
      mode: effectiveMode,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      steps: [],
      modifiedFiles: [],
      publishedCommit: '',
      publishedVersion: ''
    };
    this.state.runs.unshift(runRec);
    this.save();

    let wt = null;
    try {
      wt = await this._createWorktree(issue.id);
      issue.worktreeBranch = wt.branch;
      issue.worktreeDir = wt.wtDir;
      runRec.steps.push(`🌿 Tạo Git Worktree cô lập trên nhánh ${wt.branch}`);
      const toolkit = createWorktreeToolkit(wt.wtDir);
      const cfg = this.getConfig ? this.getConfig() : {};

      // Step 1: Locate candidate files using grepSearch + repo tree
      const files = listProjectFiles(wt.wtDir, 150).filter((f) => /^(src|public|tests|scripts)\//.test(f));
      const hintHits = issue.title
        ? toolkit.grepSearch(issue.title.split(/\s+/).slice(0, 3).join('|'), { maxMatches: 8 })
        : [];
      const locatePrompt = [
        'Bạn là kỹ sư Self-Evolve v2 của dự án TunLink (Node.js ESM).',
        `Sự cố [${issue.kind}/${issue.severity}] (${issue.source}): ${issue.title}`,
        `Chi tiết: ${issue.detail || '(không có)'}`,
        issue.stack ? `Stack:\n${issue.stack}` : '',
        issue.fileHint ? `Gợi ý file: ${issue.fileHint}` : '',
        hintHits.length ? `Grep hits:\n${hintHits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')}` : '',
        `\nDanh sách file:\n${files.join('\n')}`,
        '\nTrả về JSON: {"readFiles":["tối đa 3 đường dẫn"], "searchTerms":["tên hàm/biến/route cần tìm nếu file dài"], "hypothesis":"..."}'
      ].filter(Boolean).join('\n');

      const aiTarget = await this._resolveBestAiTarget(cfg);
      let locJson = null;
      try {
        const locResp = await this._callAiWithFallback(aiTarget, locatePrompt, { timeoutMs: SELF_EVOLVE_LOCATE_TIMEOUT_MS });
        locJson = extractJsonObject(locResp.reply || '');
      } catch (locErr) {
        runRec.steps.push(`⚠️ Locate timeout/lỗi (${locErr?.message || locErr}), fallback theo fileHint.`);
      }
      const candidateFiles = Array.isArray(locJson?.readFiles) && locJson.readFiles.length > 0
        ? locJson.readFiles.slice(0, 3)
        : (issue.fileHint ? [issue.fileHint] : []);

      // Step 2: Up to 3 repair rounds inside isolated worktree!
      const modifiedSet = new Set();
      let lastVerify = { ok: false, logs: [], error: 'Chưa kiểm tra' };
      let fixSummary = '';
      let webResearchHint = '';

      for (let round = 1; round <= roundsLimit; round += 1) {
        if (round === 2 && !webResearchHint && typeof this.swarm?._runAutonomousWebResearch === 'function') {
          try {
            const rq = buildAutonomousResearchQuery({
              openBugs: [{ title: `${issue.title} ${String(lastVerify.error || '').slice(0, 120)}`, file: issue.fileHint || candidateFiles[0] || '' }]
            });
            const wr = await Promise.race([
              this.swarm._runAutonomousWebResearch(rq, { maxSources: 3 }),
              new Promise((resolve) => setTimeout(() => resolve({ ok: false }), 6500))
            ]);
            if (wr?.ok) {
              webResearchHint = [wr.note || '', ...(Array.isArray(wr.sources) ? wr.sources : [])].filter(Boolean).join('\n').slice(0, 900);
              runRec.steps.push(`🌐 Đã tự tra cứu Internet trước vòng ${round}: ${rq.slice(0, 90)}`);
            }
          } catch {}
        }
        const roundFiles = round > 1
          ? [...new Set([...candidateFiles, ...modifiedSet])].slice(0, 5)
          : candidateFiles;
        const contextBlocks = [];
        for (const rel of roundFiles) {
          try {
            const cleanRel = String(rel || '').replace(/\\/g, '/');
            const slice = (round > 1 && /^tests\//.test(cleanRel) && modifiedSet.has(cleanRel))
              ? toolkit.readLines(cleanRel, 1, 180)
              : extractContextWindows(toolkit, rel, issue, locJson);
            contextBlocks.push(`=== FILE: ${slice.path} (${slice.startLine}-${slice.endLine}/${slice.totalLines}) ===\n${slice.content}`);
          } catch {}
        }

        runRec.steps.push(`🛠️ Vòng sửa ${round}/${roundsLimit} trong Worktree...`);
        const patchPrompt = [
          `Bạn đang ở vòng sửa ${round}/${roundsLimit} trong Git Worktree cô lập (${wt.branch}).`,
          `Sự cố: ${issue.title}`,
          issue.detail ? `Chi tiết: ${issue.detail}` : '',
          round > 1 ? `Lỗi kiểm thử vòng trước cần khắc phục:\n${lastVerify.error}\nLogs:\n${(lastVerify.logs || []).join('\n')}` : '',
          webResearchHint ? `Gợi ý tra cứu Internet:\n${webResearchHint}` : '',
          contextBlocks.join('\n\n'),
          'Trả về DUY NHẤT 1 JSON:',
          '{',
          '  "canFix": true,',
          '  "summary": "Mô tả ngắn đã sửa gì",',
          '  "newFiles": [{ "path": "src/routing/...mjs hoặc public/...js", "content": "tùy chọn: chỉ tạo file module mới <= 400 LOC thuộc Layer 2/3" }],',
          '  "edits": [{ "path": "src/...", "find": "đoạn code chính xác", "replace": "đoạn code mới" }],',
          '  "regressionTest": { "path": "tests/auto-....test.mjs", "content": "tùy chọn: nội dung node:test kiểm chứng lỗi" }',
          '}',
          'QUY TẮC: Chỉ import các file ĐÃ TỒN TẠI trong repo hoặc được tạo trong "newFiles" cùng lượt (tái sử dụng module sẵn có như src/concurrency-guard.mjs, src/circuit-breaker.mjs). Cấm tạo regressionTest import file src/ hoặc public/ chưa tồn tại, cấm gọi hàm helper chưa định nghĩa (vd: robustFetch, fetchWithRetry), và cấm viết placeholder test (vd: assert.ok(true), typeof fetch === function).'
        ].filter(Boolean).join('\n');

        let patchResp;
        try {
          patchResp = await this._callAiWithFallback(aiTarget, patchPrompt, { timeoutMs: SELF_EVOLVE_ROUND_TIMEOUT_MS });
        } catch (aiErr) {
          const msg = aiErr?.message || String(aiErr || 'AI timeout');
          lastVerify = { ok: false, logs: [], error: `AI timeout/lỗi ở vòng ${round}: ${msg}` };
          runRec.steps.push(`⏱️ Vòng ${round}: ${lastVerify.error}`);
          continue;
        }
        const plan = extractJsonObject(patchResp.reply || '');
        const hasEdits = Array.isArray(plan?.edits) && plan.edits.length > 0;
        const hasNewFiles = Array.isArray(plan?.newFiles) && plan.newFiles.length > 0;
        const canTestOnlyRepair = round > 1 && modifiedSet.size > 0
          && Boolean(plan?.regressionTest?.path && plan?.regressionTest?.content);
        if (!plan || !plan.canFix || (!hasEdits && !hasNewFiles && !canTestOnlyRepair)) {
          if (round === 1) {
            const reason = plan?.summary || 'AI chưa tạo được bản vá an toàn.';
            await this._cleanupWorktree(wt.wtDir, wt.branch);
            issue.worktreeBranch = '';
            issue.worktreeDir = '';
            issue.status = 'open';
            issue.fixSummary = reason;
            runRec.status = 'skipped';
            runRec.steps.push(`ℹ️ ${reason}`);
            runRec.finishedAt = new Date().toISOString();
            this.save();
            return { ok: false, skipped: true, message: reason, issue, run: runRec };
          }
          continue;
        }

        fixSummary = plan.summary || fixSummary;
        const beforeSources = new Map();
        for (const ed of (plan.edits || []).slice(0, 6)) {
          const cleanEdPath = String(ed?.path || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
          if (!cleanEdPath || !/\.(mjs|js|cjs)$/i.test(cleanEdPath) || beforeSources.has(cleanEdPath)) continue;
          try {
            const fullEd = path.resolve(wt.wtDir, cleanEdPath);
            if (fs.existsSync(fullEd) && fs.statSync(fullEd).isFile()) {
              beforeSources.set(cleanEdPath, fs.readFileSync(fullEd, 'utf8'));
            }
          } catch {}
        }
        const roundFailures = [];
        let roundAppliedCount = 0;

        for (const nf of (plan.newFiles || []).slice(0, 3)) {
          if (!nf?.path || typeof nf.content !== 'string') continue;
          try {
            const nfRes = toolkit.createNewFile(nf.path, nf.content);
            if (nfRes.ok) {
              modifiedSet.add(nfRes.path);
              roundAppliedCount += 1;
            }
          } catch (nfErr) {
            const f = classifyPatchFailureReason({ stage: 'newFile', path: nf.path, error: nfErr.message, code: nfErr.code });
            roundFailures.push(f);
            runRec.steps.push(`⚠️ Bỏ qua newFile (${nf.path}) [${f.category}]: ${nfErr.message}`);
          }
        }
        for (const ed of (plan.edits || []).slice(0, 6)) {
          const edContent = typeof ed?.replace === 'string'
            ? ed.replace
            : (typeof ed?.content === 'string' ? ed.content : null);
          if (!ed?.path || edContent === null) {
            const f = classifyPatchFailureReason({
              stage: 'edit',
              path: ed?.path || '',
              reason: 'Thiếu trường path hoặc replace/content hợp lệ.',
              code: 'INVALID_EDIT_SCHEMA'
            });
            roundFailures.push(f);
            continue;
          }
          const edCleanRel = String(ed.path).replace(/\\/g, '/').replace(/^\.\//, '').trim();
          const isExplicitCreate = ed.action === 'create' || ed.mode === 'create' || !ed.find;
          try {
            if (isExplicitCreate) {
              if (/^tests\/.+\.(?:test\.)?mjs$/i.test(edCleanRel) && edContent) {
                const tRes = toolkit.createRegressionTest(ed.path, edContent);
                if (tRes.ok) {
                  modifiedSet.add(tRes.path);
                  roundAppliedCount += 1;
                }
              } else if (edContent && !fs.existsSync(path.resolve(wt.wtDir, edCleanRel))) {
                const nfRes = toolkit.createNewFile(ed.path, edContent);
                if (nfRes.ok) {
                  modifiedSet.add(nfRes.path);
                  roundAppliedCount += 1;
                }
              } else {
                const f = classifyPatchFailureReason({
                  stage: 'edit',
                  path: ed.path,
                  reason: `Thiếu trường find cho file đã tồn tại ${edCleanRel}`,
                  code: 'INVALID_EDIT_SCHEMA'
                });
                roundFailures.push(f);
                runRec.steps.push(`⚠️ [${f.category}] ${f.detail}`);
              }
              continue;
            }
            const res = toolkit.applyExactEdit(ed.path, ed.find, edContent);
            if (res.ok) {
              modifiedSet.add(res.path);
              roundAppliedCount += 1;
            } else {
              const f = classifyPatchFailureReason({ stage: 'edit', path: ed.path, reason: res.reason });
              roundFailures.push(f);
              runRec.steps.push(`⚠️ [${f.category}] ${res.reason}`);
            }
          } catch (edErr) {
            const f = classifyPatchFailureReason({ stage: 'edit', path: ed.path, error: edErr.message, code: edErr.code });
            roundFailures.push(f);
            runRec.steps.push(`⚠️ Bỏ qua edit (${ed.path}) [${f.category}]: ${edErr.message}`);
          }
        }
        if (plan.regressionTest?.path && plan.regressionTest?.content) {
          try {
            const tRes = toolkit.createRegressionTest(plan.regressionTest.path, plan.regressionTest.content);
            if (tRes.ok) {
              modifiedSet.add(tRes.path);
              roundAppliedCount += 1;
            }
          } catch (tErr) {
            const f = classifyPatchFailureReason({ stage: 'regressionTest', path: plan.regressionTest.path, error: tErr.message, code: tErr.code });
            roundFailures.push(f);
            runRec.steps.push(`⚠️ Bỏ qua regressionTest (${plan.regressionTest.path}) [${f.category}]: ${tErr.message}`);
          }
        }

        if (modifiedSet.size === 0 || (round > 1 && roundAppliedCount === 0 && roundFailures.length > 0)) {
          const report = formatZeroAppliedEditsReport(roundFailures);
          lastVerify = { ok: false, logs: report.logs, error: report.error };
          runRec.steps.push(`❌ Vòng ${round}: ${report.error}`);
          continue;
        }

        // Reject newly added bare calls to undefined helpers (e.g. fetchWithRetry/robustFetch) before verify/merge.
        let publicSources = null;
        let undefinedCallError = null;
        for (const [relPath, beforeSrc] of beforeSources.entries()) {
          if (!modifiedSet.has(relPath)) continue;
          try {
            const afterSrc = fs.readFileSync(path.resolve(wt.wtDir, relPath), 'utf8');
            let siblingSources = [];
            if (relPath.startsWith('public/')) {
              if (publicSources === null) {
                publicSources = [];
                const pubDir = path.join(wt.wtDir, 'public');
                if (fs.existsSync(pubDir)) {
                  for (const ent of fs.readdirSync(pubDir)) {
                    if (!ent.endsWith('.js')) continue;
                    const sibRel = `public/${ent}`;
                    if (sibRel === relPath) continue;
                    try { publicSources.push(fs.readFileSync(path.join(pubDir, ent), 'utf8')); } catch {}
                  }
                }
              }
              siblingSources = publicSources;
            }
            const undef = findUndefinedAddedCallsInDiff(beforeSrc, afterSrc, { siblingSources });
            if (undef.length > 0) {
              undefinedCallError = {
                ok: false,
                logs: [`❌ Undefined call in ${relPath}: ${undef.join(', ')}`],
                error: `Phát hiện lời gọi hàm chưa định nghĩa trong ${relPath}: ${undef.join(', ')}`
              };
              break;
            }
          } catch {}
        }
        if (undefinedCallError) {
          lastVerify = undefinedCallError;
          runRec.steps.push(`❌ Vòng ${round}: ${undefinedCallError.error}`);
          continue;
        }

        issue.status = 'testing';
        this.save();
        lastVerify = await this.verifyCodebase([...modifiedSet], wt.wtDir);
        issue.testOutput = (lastVerify.logs || []).join('\n');
        if (lastVerify.ok) {
          runRec.steps.push(`✅ Vòng ${round}: Test Gate ĐẠT!`);
          break;
        }
        runRec.steps.push(`❌ Vòng ${round} Test FAIL: ${lastVerify.error}`);
      }

      const modifiedFiles = [...modifiedSet];
      if (!lastVerify.ok || modifiedFiles.length === 0) {
        await this._cleanupWorktree(wt.wtDir, wt.branch);
        issue.worktreeBranch = '';
        issue.worktreeDir = '';
        issue.status = 'failed';
        issue.lastError = `Thất bại sau ${roundsLimit} vòng sửa (Worktree đã dọn sạch, code chính không bị ảnh hưởng): ${lastVerify.error}`;
        runRec.status = 'rolled-back';
        runRec.finishedAt = new Date().toISOString();
        this.save();
        const strike = this.strikeTracker.recordFailure(issue.id, { reason: issue.lastError, decision: 'TEST_FAIL' });
        if (strike.shouldEscalate && this.helpRequests?.create) {
          try {
            const archUrl = this.getArchLinkUrl ? this.getArchLinkUrl() : '';
            upsertEvolutionEscalation(
              this.helpRequests,
              buildEvolutionEscalationPayload({
                taskKey: issue.id,
                title: `Self-Evolve Escalation: ${issue.title.slice(0, 100)}`,
                taskGoal: issue.title,
                changedFiles: modifiedFiles,
                gateResult: { decision: 'TEST_FAIL', tier: 2, summary: issue.lastError },
                archLinkUrl: archUrl,
                strikes: strike.strikes,
                maxStrikes: strike.maxStrikes,
                source: { nodeName: this.getConfig?.()?.nodeName || 'Hub', engine: 'self-evolve', by: 'SelfEvolveManager' }
              }),
              { issueId: issue.id }
            );
          } catch {}
        }
        try { this.onEscalateAntigravity?.({ issue, run: runRec, reason: issue.lastError, strike }); } catch {}
        return { ok: false, rolledBack: true, escalateToAntigravity: true, error: issue.lastError, issue, run: runRec };
      }

      const policy = evaluateChangedFilesPolicy(modifiedFiles, { actor: 'local-ai' });
      const sizeGuard = checkDomainFileSizeGuard({ worktreeDir: wt.wtDir, changedFiles: modifiedFiles });
      runRec.evolutionPolicy = policy;
      if (!policy.allowed || policy.decision === 'BLOCK_LAYER1' || !sizeGuard.ok) {
        await this._cleanupWorktree(wt.wtDir, wt.branch);
        issue.worktreeBranch = '';
        issue.worktreeDir = '';
        issue.status = 'failed';
        issue.lastError = !policy.allowed
          ? `Evolution Policy chặn Layer 1: ${policy.reason}`
          : `Evolution Size Guard chặn: ${sizeGuard.reason}`;
        runRec.status = 'rolled-back';
        runRec.steps.push(`🚫 ${issue.lastError}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        const strike = this.strikeTracker.recordFailure(issue.id, { reason: issue.lastError, decision: policy.decision, tier: policy.tier });
        if (strike.shouldEscalate && this.helpRequests?.create) {
          try {
            const archUrl = this.getArchLinkUrl ? this.getArchLinkUrl() : '';
            upsertEvolutionEscalation(
              this.helpRequests,
              buildEvolutionEscalationPayload({
                taskKey: issue.id,
                title: `Self-Evolve Policy Escalation: ${issue.title.slice(0, 100)}`,
                taskGoal: issue.title,
                changedFiles: modifiedFiles,
                gateResult: { decision: !policy.allowed ? policy.decision : 'SIZE_GUARD_FAIL', tier: policy.tier, checks: { policy, sizeGuard }, summary: issue.lastError },
                archLinkUrl: archUrl,
                strikes: strike.strikes,
                maxStrikes: strike.maxStrikes,
                source: { nodeName: this.getConfig?.()?.nodeName || 'Hub', engine: 'self-evolve', by: 'SelfEvolveManager' }
              }),
              { issueId: issue.id }
            );
          } catch {}
        }
        return { ok: false, rolledBack: true, blockedByPolicy: true, policy, sizeGuard, error: issue.lastError, issue, run: runRec };
      }

      issue.fixSummary = fixSummary || `Đã sửa ${modifiedFiles.length} file trong Worktree.`;
      issue.modifiedFiles = modifiedFiles;
      issue.reviewDiff = await this._getWorktreeDiff(wt.wtDir);
      const antiLieGate = enforceNoLiesGate({
        taskKind: 'code-fix',
        worktreeDir: wt.wtDir,
        modifiedFiles,
        verifyResult: lastVerify,
        gitDiff: issue.reviewDiff,
        actor: 'local-ai',
        checkBoundaries: false
      });
      if (!antiLieGate.passed) {
        await this._cleanupWorktree(wt.wtDir, wt.branch);
        issue.worktreeBranch = '';
        issue.worktreeDir = '';
        issue.status = 'failed';
        issue.lastError = `Anti-Lie Harness chặn hoàn thành: ${antiLieGate.reasons.join(' | ')}`;
        runRec.status = 'rolled-back';
        runRec.steps.push(`🚫 ${issue.lastError}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, rolledBack: true, rejectedAsDishonest: true, error: issue.lastError, issue, run: runRec };
      }
      runRec.modifiedFiles = modifiedFiles;
      runRec.harnessEvidence = antiLieGate.evidenceSummary;

      this.strikeTracker.recordSuccess(issue.id);

      if (effectiveMode === 'review' || (effectiveMode === 'auto' && policy.decision === 'REQUIRE_APPROVAL')) {
        issue.status = 'awaiting_review';
        runRec.status = 'awaiting_review';
        runRec.steps.push(`👀 Sẵn sàng duyệt Diff trong Worktree ${wt.branch} trước khi merge vào main (tier=${policy.tier}, ${policy.decision}).`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: true, awaitingReview: true, policy, issue, run: runRec };
      }

      // Canary auto-merge mode
      return await this._finalizeMergeFromWorktree(issue, runRec, {
        wtDir: wt.wtDir,
        branch: wt.branch,
        canary: true,
        shouldPublish,
        startedAt
      });
    } catch (err) {
      if (wt) await this._cleanupWorktree(wt.wtDir, wt.branch);
      issue.worktreeBranch = '';
      issue.worktreeDir = '';
      issue.status = 'failed';
      issue.lastError = err.message;
      runRec.status = 'error';
      runRec.steps.push(`❌ Lỗi (Worktree đã dọn an toàn): ${err.message}`);
      runRec.finishedAt = new Date().toISOString();
      this.save();
      return { ok: false, error: err.message, issue, run: runRec };
    } finally {
      this.fixingIssueId = null;
    }
  }

  async _finalizeMergeFromWorktree(issue, runRec, { wtDir, branch, canary = false, shouldPublish = false, startedAt = Date.now() }) {
    const commitMsg = `fix(evolve): ${issue.title.slice(0, 72)}`;
    await execGit(['add', '-A'], wtDir);
    await execGit(['commit', '-m', commitMsg], wtDir);
    await execGit(['merge', '--no-ff', branch, '-m', `merge(evolve): ${issue.id}`], this.repoRoot);
    const { stdout: headHash } = await execGit(['rev-parse', '--short', 'HEAD'], this.repoRoot);
    const mergeCommit = headHash.trim();

    await this._cleanupWorktree(wtDir, branch);
    issue.worktreeBranch = '';
    issue.worktreeDir = '';
    issue.status = 'verified';

    if (canary) {
      this._ensureDir();
      const canaryState = {
        issueId: issue.id,
        mergeCommit,
        startedAt: new Date().toISOString(),
        windowMs: CANARY_WINDOW_MS,
        status: 'monitoring'
      };
      atomicWriteFileSync(this.canaryPath, JSON.stringify(canaryState, null, 2), 'utf8');
      runRec.steps.push(`🐤 Canary Auto-Merge (${mergeCommit}) — Watchdog giám sát 5 phút.`);
    }

    if (shouldPublish && this.autoPush) {
      let nextVer = '';
      if (this.state.settings.autoBumpVersion) {
        const bumped = this.bumpProjectVersionFiles(this.repoRoot);
        nextVer = bumped.nextVer;
        runRec.steps.push(`🏷️ Nâng phiên bản: v${bumped.oldVer} → v${nextVer}`);
      }
      const pubRes = await this.autoPush.pushNow({ trigger: 'self-evolve', customMessage: `${commitMsg}${nextVer ? ` (v${nextVer})` : ''}` });
      if (pubRes.ok && pubRes.pushed) {
        issue.status = 'published';
        issue.publishedCommit = pubRes.commit || mergeCommit;
        issue.publishedVersion = nextVer;
        runRec.publishedCommit = issue.publishedCommit;
        runRec.publishedVersion = nextVer;
      }
    }

    runRec.status = issue.status;
    runRec.finishedAt = new Date().toISOString();
    this.save();

    if (this.localMemory && typeof this.localMemory.addMemory === 'function') {
      await this.localMemory.addMemory({
        title: `Self-Evolve Fix: ${issue.title.slice(0, 80)}`,
        content: `${issue.fixSummary}\nFiles: ${(issue.modifiedFiles || []).join(', ')}`,
        source: 'self_evolve',
        sourceRef: issue.id,
        tags: ['fix', 'evolve']
      }).catch(() => {});
    }

    try {
      this.worklog?.addReport({
        nodeId: this.getConfig?.()?.nodeId || '',
        nodeName: this.getConfig?.()?.nodeName || 'Hub',
        agent: 'Self-Evolve v2',
        engine: 'self-evolve',
        title: `Tự sửa (${canary ? 'Canary' : 'Review'}): ${issue.title.slice(0, 80)}`,
        report: `${issue.fixSummary}\nFiles: ${(issue.modifiedFiles || []).join(', ')}`,
        status: 'done',
        durationMs: Date.now() - startedAt,
        modifiedFiles: issue.modifiedFiles,
        source: 'self-evolve'
      });
    } catch {}

    return { ok: true, mergeCommit, issue, run: runRec };
  }

  getReviewDiff(issueId) {
    const issue = this.state.issues.find((i) => i.id === issueId);
    if (!issue) throw new Error(`Không tìm thấy sự cố: ${issueId}`);
    return {
      ok: true,
      issueId: issue.id,
      status: issue.status,
      branch: issue.worktreeBranch,
      modifiedFiles: issue.modifiedFiles || [],
      diff: issue.reviewDiff || ''
    };
  }

  async approveReviewAndMerge(issueId, { autoPublish = null, canary = false } = {}) {
    const issue = this.state.issues.find((i) => i.id === issueId);
    if (!issue) throw new Error(`Không tìm thấy sự cố: ${issueId}`);
    if (issue.status !== 'awaiting_review' || !issue.worktreeDir || !issue.worktreeBranch) {
      throw new Error('Sự cố không ở trạng thái chờ duyệt Worktree.');
    }
    const shouldPublish = autoPublish !== null ? Boolean(autoPublish) : Boolean(this.state.settings.autoPublishOnPass);
    const runRec = this.state.runs.find((r) => r.issueId === issueId) || { id: `merge-${Date.now()}`, issueId, issueTitle: issue.title, steps: [] };
    return await this._finalizeMergeFromWorktree(issue, runRec, {
      wtDir: issue.worktreeDir,
      branch: issue.worktreeBranch,
      canary,
      shouldPublish
    });
  }

  async discardReview(issueId) {
    const issue = this.state.issues.find((i) => i.id === issueId);
    if (!issue) throw new Error(`Không tìm thấy sự cố: ${issueId}`);
    if (issue.worktreeDir || issue.worktreeBranch) {
      await this._cleanupWorktree(issue.worktreeDir, issue.worktreeBranch);
    }
    issue.worktreeDir = '';
    issue.worktreeBranch = '';
    issue.reviewDiff = '';
    issue.status = 'open';
    issue.lastError = 'Người dùng đã hủy bản vá chờ duyệt.';
    this.save();
    return { ok: true, issue };
  }

  async checkCanaryWatchdog({ healthOk = true, nowMs = Date.now(), revertFn = null } = {}) {
    return await evaluateCanaryWatchdog({
      dataDir: this.dataDir,
      repoRoot: this.repoRoot,
      healthOk,
      nowMs,
      revertFn
    });
  }

  // Backward-compatible entrypoint; uses legacy in-place flow when repo has no git HEAD, or worktree v2 when git repo + mode specified
  async runSelfHealPipeline(issueId, { autoPublish = null, mode = null } = {}) {
    const diskGuard = this._checkDiskCap();
    if (!diskGuard.allowed) {
      return { ok: false, blockedByDiskGuard: true, reason: diskGuard.reason, diskGuard };
    }
    if (mode === 'review' || mode === 'canary') {
      return await this.runSelfHealV2(issueId, { mode, autoPublish });
    }
    if (this.fixingIssueId) {
      throw new Error(`AI đang bận tự sửa sự cố ${this.fixingIssueId}. Vui lòng đợi hoàn tất.`);
    }
    const issue = this.state.issues.find((i) => i.id === issueId);
    if (!issue) throw new Error(`Không tìm thấy log sự cố: ${issueId}`);
    if (!this.swarm) throw new Error('AI Swarm chưa sẵn sàng để tự sửa mã nguồn.');

    const shouldPublish = autoPublish !== null ? Boolean(autoPublish) : Boolean(this.state.settings.autoPublishOnPass);
    const runId = `heal-${crypto.randomBytes(4).toString('hex')}`;
    const startedAt = Date.now();
    this.fixingIssueId = issue.id;
    issue.status = 'fixing';
    issue.lastError = '';
    this.save();

    const rollbackMap = new Map();
    const runRec = {
      id: runId,
      issueId: issue.id,
      issueTitle: issue.title,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      steps: [],
      modifiedFiles: [],
      publishedCommit: '',
      publishedVersion: ''
    };
    this.state.runs.unshift(runRec);
    this.save();

    const rollbackAll = () => {
      for (const [abs, prevBuf] of rollbackMap.entries()) {
        try {
          if (prevBuf === null) {
            if (fs.existsSync(abs)) fs.unlinkSync(abs);
          } else {
            fs.writeFileSync(abs, prevBuf);
          }
        } catch {}
      }
    };

    try {
      const files = listProjectFiles(this.repoRoot, 140).filter((f) => /^(src|public)\//.test(f));
      const cfg = this.getConfig ? this.getConfig() : {};

      runRec.steps.push('🔍 AI đang phân tích log lỗi & định vị file nguồn...');
      const locatePrompt = [
        'Bạn là kỹ sư tự sửa lỗi (Self-Healing Engineer) của dự án Node.js ESM TunLink.',
        `Sự cố cần xử lý [${issue.kind}/${issue.severity}] từ ${issue.source}:`,
        `Tiêu đề: ${issue.title}`,
        `Chi tiết: ${issue.detail || '(không có)'}`,
        issue.stack ? `Stack trace:\n${issue.stack}` : '',
        issue.fileHint ? `Gợi ý file: ${issue.fileHint}` : '',
        `\nDanh sách file mã nguồn:\n${files.join('\n')}`,
        '\nTrả về DUY NHẤT JSON: {"readFiles":["tối đa 3 đường dẫn file liên quan nhất"],"hypothesis":"nguyên nhân dự đoán"}'
      ].filter(Boolean).join('\n');

      const aiTarget = await this._resolveBestAiTarget(cfg);
      const locResp = await this._callAiWithFallback(aiTarget, locatePrompt);
      const locJson = extractJsonObject(locResp.reply || '');
      const candidateFiles = Array.isArray(locJson?.readFiles)
        ? locJson.readFiles.slice(0, 3)
        : (issue.fileHint ? [issue.fileHint] : []);

      const contextBlocks = [];
      for (const rel of candidateFiles) {
        try {
          const { clean, full } = safeRepoPath(rel, this.repoRoot);
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            const raw = fs.readFileSync(full, 'utf8');
            contextBlocks.push(raw.length <= 45000 ? `=== FILE: ${clean} ===\n${raw}` : `=== FILE: ${clean} (first 25KB) ===\n${raw.slice(0, 25000)}`);
          }
        } catch {}
      }

      runRec.steps.push(`🧠 AI đang đề xuất bản vá cho ${candidateFiles.length} file (${candidateFiles.join(', ') || 'tự chọn'})...`);
      const patchPrompt = [
        'Bạn là kỹ sư tự sửa lỗi (Self-Healing Engineer) của dự án TunLink.',
        'Hãy sửa triệt để sự cố sau bằng các bản vá TỐI THIỂU, CHÍNH XÁC (search/replace từng đoạn nhỏ để không làm hỏng phần khác).',
        `Tiêu đề: ${issue.title}`,
        `Chi tiết: ${issue.detail || ''}`,
        issue.stack ? `Stack:\n${issue.stack}` : '',
        locJson?.hypothesis ? `Giả thuyết: ${locJson.hypothesis}` : '',
        contextBlocks.length > 0 ? `\nNội dung file liên quan:\n${contextBlocks.join('\n\n')}` : '',
        '',
        'Trả về DUY NHẤT 1 JSON hợp lệ:',
        '{',
        '  "canFix": true,',
        '  "summary": "Giải thích ngắn gọn đã sửa gì bằng tiếng Việt",',
        '  "edits": [',
        '    { "path": "src/...", "find": "đoạn code gốc chính xác", "replace": "đoạn code mới đã sửa" }',
        '  ]',
        '}',
        'Nếu không đủ ngữ cảnh để sửa an toàn, đặt "canFix": false và giải thích trong "summary".'
      ].filter(Boolean).join('\n');

      const patchResp = await this._callAiWithFallback(aiTarget, patchPrompt);
      const patchPlan = extractJsonObject(patchResp.reply || '');

      if (!patchPlan || !patchPlan.canFix || !Array.isArray(patchPlan.edits) || patchPlan.edits.length === 0) {
        const reason = patchPlan?.summary || 'AI chưa tạo được bản vá tự động an toàn cho lỗi này.';
        issue.status = 'open';
        issue.fixSummary = reason;
        runRec.status = 'skipped';
        runRec.steps.push(`ℹ️ ${reason}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, skipped: true, message: reason, issue, run: runRec };
      }

      const modifiedFiles = [];
      const legacyFailures = [];
      for (const ed of patchPlan.edits.slice(0, 6)) {
        if (!ed?.path || typeof ed.find !== 'string' || typeof ed.replace !== 'string' || !ed.find) {
          legacyFailures.push(classifyPatchFailureReason({
            stage: 'edit',
            path: ed?.path || '',
            reason: 'Thiếu trường path/find/replace hợp lệ.',
            code: 'INVALID_EDIT_SCHEMA'
          }));
          continue;
        }
        let resolved;
        try {
          resolved = safeRepoPath(ed.path, this.repoRoot);
        } catch (err) {
          const f = classifyPatchFailureReason({ stage: 'edit', path: ed.path, error: err.message });
          legacyFailures.push(f);
          runRec.steps.push(`⚠️ [${f.category}] ${f.detail}`);
          continue;
        }
        const { clean, full } = resolved;
        if (!fs.existsSync(full)) {
          const f = classifyPatchFailureReason({ stage: 'edit', path: clean, reason: `Không tìm thấy file: ${clean}` });
          legacyFailures.push(f);
          runRec.steps.push(`⚠️ [${f.category}] ${f.detail}`);
          continue;
        }
        const orig = fs.readFileSync(full, 'utf8');
        if (!orig.includes(ed.find)) {
          const f = classifyPatchFailureReason({ stage: 'edit', path: clean, reason: `Không tìm thấy đoạn mã gốc khớp chính xác trong ${clean}` });
          legacyFailures.push(f);
          runRec.steps.push(`⚠️ [${f.category}] Không khớp đoạn find trong ${clean} — bỏ qua edit này`);
          continue;
        }
        if (!rollbackMap.has(full)) rollbackMap.set(full, Buffer.from(orig, 'utf8'));
        fs.writeFileSync(full, orig.replace(ed.find, ed.replace), 'utf8');
        if (!modifiedFiles.includes(clean)) modifiedFiles.push(clean);
      }

      if (modifiedFiles.length === 0) {
        const report = formatZeroAppliedEditsReport(legacyFailures);
        issue.status = 'open';
        issue.lastError = report.error;
        runRec.status = 'failed';
        runRec.steps.push(`❌ ${issue.lastError}`, ...report.logs);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, error: issue.lastError, issue, run: runRec };
      }

      issue.status = 'testing';
      this.save();
      runRec.steps.push(`🧪 Đang chạy kiểm tra cú pháp & test cho: ${modifiedFiles.join(', ')}...`);
      const ver = await this.verifyCodebase(modifiedFiles, this.repoRoot);
      issue.testOutput = (ver.logs || []).join('\n');

      if (!ver.ok) {
        rollbackAll();
        issue.status = 'failed';
        issue.lastError = `Test thất bại — đã tự động hoàn tác (Rollback) toàn bộ file! ${ver.error}`;
        runRec.status = 'rolled-back';
        runRec.steps.push(`↩️ ${issue.lastError}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, rolledBack: true, error: issue.lastError, issue, run: runRec };
      }

      runRec.steps.push('✅ Tất cả bài kiểm tra cú pháp & chạy thử ĐẠT!');
      issue.fixSummary = patchPlan.summary || `Đã sửa ${modifiedFiles.length} file và vượt qua kiểm tra.`;
      issue.modifiedFiles = modifiedFiles;
      issue.status = 'verified';
      runRec.modifiedFiles = modifiedFiles;

      if (shouldPublish && this.autoPush) {
        let nextVer = '';
        if (this.state.settings.autoBumpVersion) {
          const pkgFull = path.join(this.repoRoot, 'package.json');
          const srvFull = path.join(this.repoRoot, 'src', 'server.mjs');
          if (!rollbackMap.has(pkgFull) && fs.existsSync(pkgFull)) rollbackMap.set(pkgFull, fs.readFileSync(pkgFull));
          if (!rollbackMap.has(srvFull) && fs.existsSync(srvFull)) rollbackMap.set(srvFull, fs.readFileSync(srvFull));
          const bumped = this.bumpProjectVersionFiles(this.repoRoot);
          nextVer = bumped.nextVer;
          runRec.steps.push(`🏷️ Đã nâng phiên bản: v${bumped.oldVer} → v${nextVer}`);
        }
        const commitMsg = `fix(auto-heal): ${issue.title.slice(0, 72)}${nextVer ? ` (v${nextVer})` : ''}`;
        runRec.steps.push('🚀 Đang kiểm tra bảo mật Secret Guard & Publish bản mới lên GitHub...');
        const pubRes = await this.autoPush.pushNow({ trigger: 'self-evolve', customMessage: commitMsg });
        if (pubRes.ok && pubRes.pushed) {
          issue.status = 'published';
          issue.publishedCommit = pubRes.commit || '';
          issue.publishedVersion = nextVer;
          runRec.publishedCommit = pubRes.commit || '';
          runRec.publishedVersion = nextVer;
          runRec.steps.push(`🚀 Publish GitHub thành công (${pubRes.commit})! Các máy khác sẽ tự cập nhật phiên bản mới.`);
        } else {
          runRec.steps.push(`⚠️ Đã sửa & test OK tại máy, nhưng chưa push GitHub được: ${pubRes.error || pubRes.message}`);
        }
      }

      runRec.status = issue.status === 'published' ? 'published' : 'verified';
      runRec.finishedAt = new Date().toISOString();
      this.save();

      if (this.localMemory && typeof this.localMemory.addMemory === 'function') {
        await this.localMemory.addMemory({
          title: `Self-Evolve Fix: ${issue.title.slice(0, 80)}`,
          content: `${issue.fixSummary}\nFiles: ${modifiedFiles.join(', ')}`,
          source: 'self_evolve',
          sourceRef: issue.id,
          tags: ['fix', 'evolve']
        }).catch(() => {});
      }

      try {
        this.worklog?.addReport({
          nodeId: cfg.nodeId || '',
          nodeName: cfg.nodeName || 'Hub',
          agent: 'Self-Evolve AI',
          engine: 'self-evolve',
          title: `Tự sửa lỗi: ${issue.title.slice(0, 80)}`,
          report: `${issue.fixSummary}\nFiles: ${modifiedFiles.join(', ')}\n${issue.publishedCommit ? `GitHub Commit: ${issue.publishedCommit} (v${issue.publishedVersion})` : ''}`,
          status: 'done',
          durationMs: Date.now() - startedAt,
          modifiedFiles,
          source: 'self-evolve'
        });
      } catch {}

      await this.cloudHub?.notifyEvent('watchdog', {
        title: `🛠️ TunLink AI Tự Sửa & ${issue.status === 'published' ? `Publish v${issue.publishedVersion}` : 'Test OK'}`,
        message: `Sự cố: ${issue.title}\nSửa: ${issue.fixSummary}\nFiles: ${modifiedFiles.join(', ')}${issue.publishedCommit ? `\nGitHub Commit: ${issue.publishedCommit}` : ''}`
      }).catch(() => {});

      return { ok: true, issue, run: runRec };
    } catch (err) {
      rollbackAll();
      issue.status = 'failed';
      issue.lastError = err.message;
      runRec.status = 'error';
      runRec.steps.push(`❌ Lỗi (đã hoàn tác an toàn): ${err.message}`);
      runRec.finishedAt = new Date().toISOString();
      this.save();
      return { ok: false, error: err.message, issue, run: runRec };
    } finally {
      this.fixingIssueId = null;
    }
  }

  getRoadmap(roadmapPath = ROADMAP_PATH) {
    try {
      if (fs.existsSync(roadmapPath)) {
        const parsed = JSON.parse(fs.readFileSync(roadmapPath, 'utf8'));
        if (parsed && Array.isArray(parsed.proposals)) return parsed;
      }
    } catch {}
    return { updatedAt: null, proposals: [], lastPlanSource: 'none' };
  }

  saveRoadmap(roadmap, roadmapPath = ROADMAP_PATH) {
    try {
      ensureDataDir();
      fs.mkdirSync(path.dirname(roadmapPath), { recursive: true });
      fs.writeFileSync(roadmapPath, JSON.stringify(roadmap, null, 2) + '\n', 'utf8');
    } catch {}
    return roadmap;
  }

  async planEvolutionRoadmap({ bugTracker = null, notes = '', roadmapPath = ROADMAP_PATH, enableWebResearch = true } = {}) {
    const openBugs = bugTracker && typeof bugTracker.listBugs === 'function'
      ? bugTracker.listBugs({ status: 'open' }).slice(0, 8)
      : this.state.issues.filter((i) => i.status === 'open').slice(0, 8);
    const existing = this.getRoadmap(roadmapPath);
    let proposals = [];
    let source = 'deterministic-fallback';
    let webResearchSources = [];
    let webResearchNote = '';

    if (enableWebResearch !== false && typeof this.swarm?._runAutonomousWebResearch === 'function') {
      try {
        const query = buildAutonomousResearchQuery({ openBugs, notes });
        const wr = await Promise.race([
          this.swarm._runAutonomousWebResearch(query, { maxSources: 3 }),
          new Promise((resolve) => setTimeout(() => resolve({ ok: false }), 6500))
        ]);
        if (wr?.ok) {
          webResearchSources = Array.isArray(wr.sources) ? wr.sources.slice(0, 3) : [];
          webResearchNote = String(wr.note || '').slice(0, 500);
        }
      } catch {}
    }

    const settledProposals = (existing.proposals || []).filter((e) => e.status === 'done' || e.status === 'failed');
    const failedTitles = settledProposals
      .filter((e) => e.status === 'failed')
      .map((e) => e.title)
      .slice(0, 8);

    if (this.swarm && typeof this.swarm.callNodeAi === 'function') {
      const cfg = this.getConfig ? this.getConfig() : {};
      const aiTarget = await this._resolveBestAiTarget(cfg);
      const prompt = [
        'Bạn là kiến trúc sư tiến hóa tự động của TunLink (Node.js ESM).',
        `Số lỗi đang mở: ${openBugs.length}`,
        openBugs.length ? `Lỗi ưu tiên:\n${openBugs.map((b) => `- [${b.severity || 'medium'}] ${b.title} (${b.file || 'unknown'})`).join('\n')}` : '',
        failedTitles.length ? `CẤM đề xuất lại các đề tài đã thất bại sau (kể cả đổi từ đồng nghĩa):\n${failedTitles.map((t) => `- ${t}`).join('\n')}` : '',
        webResearchNote ? `Kết quả tự nghiên cứu Internet:\n${webResearchNote}` : '',
        webResearchSources.length ? `Nguồn tham khảo:\n${webResearchSources.join('\n')}` : '',
        notes ? `Ghi chú người dùng: ${notes}` : '',
        'ƯU TIÊN đề xuất NHỎ, CỤ THỂ, BÁM LỖI THẬT (vá bug trong openBugs, thêm null-check/safeReadJson, sửa API/UI cụ thể trong 1-2 file, thêm unit test hồi quy thật). KHÔNG đề xuất tính năng lớn chung chung.',
        'Đề xuất tối đa 4 cải tiến cụ thể, an toàn, có kiểm thử. Trả về JSON:',
        '{"proposals":[{"id":"prop-1","title":"...","priority":"high","category":"reliability|ux|swarm|perf","files":["src/..."],"acceptanceTest":"tests/...","summary":"..."}]}'
      ].filter(Boolean).join('\n');
      try {
        const resp = await this._callAiWithFallback(aiTarget, prompt, { timeoutMs: 45000 });
        const parsed = extractJsonObject(resp?.reply || '');
        if (Array.isArray(parsed?.proposals) && parsed.proposals.length > 0) {
          const rawProposals = parsed.proposals.slice(0, 6).map((p, idx) => ({
            id: String(p.id || `prop-${Date.now()}-${idx + 1}`),
            title: String(p.title || 'Cải tiến TunLink').slice(0, 140),
            priority: ['critical', 'high', 'medium', 'low'].includes(p.priority) ? p.priority : 'medium',
            category: String(p.category || 'reliability'),
            files: Array.isArray(p.files) ? p.files.slice(0, 5) : [],
            acceptanceTest: String(p.acceptanceTest || ''),
            summary: String(p.summary || '').slice(0, 400),
            status: 'pending',
            createdAt: new Date().toISOString()
          }));
          proposals = filterAndDedupRoadmapProposals(rawProposals, settledProposals).accepted;
          source = `swarm:${aiTarget.engine}:${aiTarget.model || 'auto'}`;
        }
      } catch {}
    }

    if (proposals.length === 0) {
      const bugCandidates = openBugs.map((b, idx) => {
        const cleanBugTitle = String(b.title || '').replace(/^(?:Khắc phục lỗi:\s*)+/i, '').trim() || 'Sự cố TunLink';
        return {
          id: `bugprop-${b.id || idx + 1}`,
          title: `Khắc phục lỗi: ${cleanBugTitle}`,
          priority: b.severity || 'high',
          category: 'reliability',
          files: b.file ? [b.file] : [],
          acceptanceTest: 'node scripts/verify-harness.mjs',
          summary: b.detail || cleanBugTitle,
          status: 'pending',
          createdAt: new Date().toISOString()
        };
      });
      const dedupedBugProps = filterAndDedupRoadmapProposals(bugCandidates, settledProposals).accepted;
      proposals = dedupedBugProps.length > 0
        ? dedupedBugProps.slice(0, 4)
        : [{
            id: `prop-health-${Date.now()}`,
            title: 'Mở rộng kiểm thử hồi quy cho các endpoint Swarm & Multi-Tab',
            priority: 'medium',
            category: 'reliability',
            files: ['scripts/verify-harness.mjs'],
            acceptanceTest: 'node scripts/verify-harness.mjs',
            summary: 'Đảm bảo toàn bộ endpoint trọng yếu và giao diện đa tab không có lỗi hồi quy.',
            status: 'pending',
            createdAt: new Date().toISOString()
          }];
    }

    const roadmap = {
      updatedAt: new Date().toISOString(),
      lastPlanSource: source,
      openBugsCount: openBugs.length,
      webResearchSources,
      proposals: [...proposals, ...settledProposals].slice(0, 20)
    };
    this.saveRoadmap(roadmap, roadmapPath);
    return { ok: true, roadmap };
  }

  async runAutonomousEvolutionCycle({ proposalId = '', bugTracker = null, mode = 'review', roadmapPath = ROADMAP_PATH } = {}) {
    const diskGuard = this._checkDiskCap();
    if (!diskGuard.allowed) {
      return { ok: false, blockedByDiskGuard: true, reason: diskGuard.reason, diskGuard };
    }
    const roadmap = this.getRoadmap(roadmapPath);
    const openBugs = bugTracker && typeof bugTracker.listBugs === 'function'
      ? bugTracker.listBugs({ status: 'open' })
      : [];
    let targetProp = proposalId
      ? (roadmap.proposals || []).find((p) => p.id === proposalId)
      : (roadmap.proposals || []).find((p) => p.status === 'pending');

    let issue = null;
    if (openBugs.length > 0 && !proposalId) {
      const topBug = openBugs[0];
      issue = this.reportIssue({
        kind: 'bug',
        severity: topBug.severity || 'high',
        source: `auto-bug:${topBug.source || 'scan'}`,
        title: topBug.title,
        detail: topBug.detail || '',
        fileHint: topBug.file || ''
      });
    } else if (targetProp) {
      issue = this.reportIssue({
        kind: 'evolution',
        severity: targetProp.priority || 'medium',
        source: 'evolution-roadmap',
        title: targetProp.title,
        detail: targetProp.summary || '',
        fileHint: (targetProp.files || [])[0] || ''
      });
    } else {
      return { ok: true, idle: true, message: 'Không có lỗi mở hay đề xuất tiến hóa nào đang chờ.' };
    }

    const res = await this.runSelfHealV2(issue.id, { mode });
    if (targetProp && res.ok) {
      targetProp.status = res.awaitingReview ? 'awaiting_review' : 'done';
      targetProp.lastRunAt = new Date().toISOString();
      this.saveRoadmap(roadmap, roadmapPath);
    } else if (targetProp && !res.ok && !res.skipped && !res.blockedByDiskGuard) {
      targetProp.attempts = (Number(targetProp.attempts) || 0) + 1;
      targetProp.lastRunAt = new Date().toISOString();
      targetProp.lastError = String(res.error || '').slice(0, 300);
      if (res.escalateToAntigravity || targetProp.attempts >= 2) {
        targetProp.status = 'failed';
      }
      this.saveRoadmap(roadmap, roadmapPath);
    }
    return { ok: Boolean(res.ok), issueId: issue.id, proposalId: targetProp?.id || '', result: res };
  }
}
