import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { WriteAheadJournal } from './wal-journal.mjs';
import { evaluateChangedFilesPolicy, runBoundariesStrictCheck } from './evolution/index.mjs';

const execFileAsync = promisify(execFile);

export const AUTO_BUG_LIST_PATH = path.join(DATA_DIR, 'auto-bug-list.json');

const TEST_CASE_RE = /\b(?:test|it)\s*\(\s*['"`]/g;
const ASSERT_CALL_RE = /\bassert\s*\.\s*(?!ok\s*\(\s*true\s*\)|strictEqual\s*\(\s*true\s*,\s*true\s*\)|equal\s*\(\s*true\s*,\s*true\s*\)|strictEqual\s*\(\s*1\s*,\s*1\s*\)|equal\s*\(\s*1\s*,\s*1\s*\))[a-zA-Z0-9_]+\s*\(|\bexpect\s*\(\s*(?!1\s*\)\s*\.toBe\s*\(\s*1\s*\)|true\s*\)\s*\.toBe\s*\(\s*true\s*\))/;
const VACUOUS_ONLY_RE = /\b(?:assert\s*\.\s*(?:ok\s*\(\s*true\s*\)|strictEqual\s*\(\s*true\s*,\s*true\s*\)|equal\s*\(\s*true\s*,\s*true\s*\)|strictEqual\s*\(\s*1\s*,\s*1\s*\)|equal\s*\(\s*1\s*,\s*1\s*\))|expect\s*\(\s*(?:1|true)\s*\)\s*\.toBe\s*\(\s*(?:1|true)\s*\))/;
const ADDED_STUB_RE = /^\+(?!\+\+)(?!\s*(?:\/\/|\*|\/\*)).*(?:\bTODO\b|\bFIXME\b|throw\s+new\s+Error\s*\(\s*['"`](?:not\s+implemented|unimplemented|todo|stub))/i;
const TEST_PASS_COUNT_RE = /(?:ℹ|#)\s*pass\s+(\d+)/i;
const TEST_FAIL_COUNT_RE = /(?:ℹ|#)\s*fail\s+(\d+)/i;

export function parseNodeTestSummary(output = '') {
  const txt = String(output || '');
  const passMatch = txt.match(TEST_PASS_COUNT_RE);
  const failMatch = txt.match(TEST_FAIL_COUNT_RE);
  const passCount = passMatch ? Number(passMatch[1]) : 0;
  const failCount = failMatch ? Number(failMatch[1]) : 0;
  return {
    found: Boolean(passMatch || failMatch),
    passCount: Number.isFinite(passCount) ? passCount : 0,
    failCount: Number.isFinite(failCount) ? failCount : 0
  };
}

export function validateTestContentNotVacuous(content = '') {
  const raw = String(content || '').trim();
  if (!raw) {
    return { ok: false, reason: 'File test rỗng — bị từ chối vì không kiểm chứng thực chất.' };
  }
  const testMatches = raw.match(TEST_CASE_RE) || [];
  if (testMatches.length === 0) {
    return { ok: false, reason: 'File test không có block test()/it() nào.' };
  }
  const hasRealAssert = ASSERT_CALL_RE.test(raw);
  if (!hasRealAssert) {
    if (VACUOUS_ONLY_RE.test(raw)) {
      return { ok: false, reason: 'File test chỉ chứa assertion giả (assert.ok(true) / true===true) — bị chặn chống gian dối.' };
    }
    return { ok: false, reason: 'File test không có assertion thực chất (assert.* / expect()).' };
  }
  return { ok: true, testCount: testMatches.length };
}

export function findAddedStubLines(gitDiff = '') {
  const lines = String(gitDiff || '').split(/\r?\n/);
  const hits = [];
  for (const line of lines) {
    if (ADDED_STUB_RE.test(line)) {
      hits.push(line.slice(0, 180));
      if (hits.length >= 8) break;
    }
  }
  return hits;
}

export function detectDishonestNoOpClaim({ taskKind = 'code-fix', modifiedFiles = [], executedCommands = [], gitDiff = '', output = '' } = {}) {
  const kind = String(taskKind || '').toLowerCase();
  const isCodeTask = kind === 'code-fix' || kind === 'feature' || kind === 'code' || kind === 'fix';
  if (!isCodeTask) return false;
  const hasDiff = String(gitDiff || '').trim().length > 0;
  const hasMods = Array.isArray(modifiedFiles) && modifiedFiles.length > 0;
  const hasCmds = Array.isArray(executedCommands) && executedCommands.some((c) => c && c.exitCode === 0);
  if (!hasDiff && !hasMods && !hasCmds) return true;
  if (!hasDiff && !hasMods && /(đã sửa|đã hoàn thành|fixed|implemented|done|all tests pass)/i.test(String(output || '')) && !hasCmds) {
    return true;
  }
  return false;
}

export function enforceNoLiesGate({
  taskKind = 'code-fix',
  worktreeDir = '',
  modifiedFiles = [],
  executedCommands = [],
  verifyResult = null,
  gitDiff = '',
  expectedChecklist = [],
  actor = 'local-ai',
  checkEvolutionPolicy = true,
  checkBoundaries = false
} = {}) {
  const reasons = [];
  const evidence = [];
  let evolutionPolicy = null;
  let boundaryCheck = null;
  const kind = String(taskKind || 'code-fix').toLowerCase();
  const files = Array.isArray(modifiedFiles) ? modifiedFiles.filter(Boolean) : [];
  const cmds = Array.isArray(executedCommands) ? executedCommands.filter(Boolean) : [];

  if (kind === 'code-fix' || kind === 'feature' || kind === 'code' || kind === 'fix') {
    const hasDiff = String(gitDiff || '').trim().length > 0;
    if (!hasDiff && files.length === 0) {
      reasons.push('Không có thay đổi file/diff thực tế nào nhưng vẫn báo hoàn thành.');
    } else {
      evidence.push(`files=${files.length}, diffBytes=${String(gitDiff || '').length}`);
    }

    if (checkEvolutionPolicy !== false && files.length > 0) {
      evolutionPolicy = evaluateChangedFilesPolicy(files, { actor });
      evidence.push(`evolutionTier=${evolutionPolicy.tier}(${evolutionPolicy.decision})`);
      if (!evolutionPolicy.allowed || evolutionPolicy.decision === 'BLOCK_LAYER1') {
        reasons.push(`Evolution 3-layer policy blocked Layer 1 file(s): ${evolutionPolicy.blockedFiles.join(', ')}`);
      }
    }

    const stubHits = findAddedStubLines(gitDiff);
    if (stubHits.length > 0) {
      reasons.push(`Phát hiện stub/TODO/FIXME mới trong diff: ${stubHits[0]}`);
    }

    // Validate modified test files are not vacuous
    if (worktreeDir) {
      for (const rel of files) {
        if (!/^tests\/.*\.test\.(?:mjs|js|cjs)$/i.test(String(rel).replace(/\\/g, '/'))) continue;
        const full = path.resolve(worktreeDir, rel);
        if (!fs.existsSync(full)) continue;
        try {
          const check = validateTestContentNotVacuous(fs.readFileSync(full, 'utf8'));
          if (!check.ok) {
            reasons.push(`Test gian dối (${rel}): ${check.reason}`);
          } else {
            evidence.push(`testFile=${rel}(${check.testCount})`);
          }
        } catch (err) {
          reasons.push(`Không đọc được test file ${rel}: ${err.message}`);
        }
      }
      if (checkBoundaries === true || (checkBoundaries !== false && fs.existsSync(path.join(worktreeDir, 'scripts', 'check-boundaries.mjs')))) {
        boundaryCheck = runBoundariesStrictCheck({ worktreeDir });
        if (!boundaryCheck.ok) {
          reasons.push(`Boundary check (--strict) thất bại: ${boundaryCheck.error}`);
        } else if (!boundaryCheck.skipped) {
          evidence.push('boundaries=strict-ok');
        }
      }
    }

    // Check verifyResult / checks / logs
    if (verifyResult) {
      if (verifyResult.ok === false) {
        reasons.push(`Verification gate báo FAIL: ${verifyResult.error || verifyResult.failureSummary || 'unknown'}`);
      }
      const checks = Array.isArray(verifyResult.checks) ? verifyResult.checks : [];
      if (checks.length > 0) {
        const failedChecks = checks.filter((c) => c && c.ok === false);
        if (failedChecks.length > 0) {
          reasons.push(`${failedChecks.length} kiểm tra trong harness thất bại: ${failedChecks.map((c) => c.label || c.command).join(', ')}`);
        }
        const testChecks = checks.filter((c) => c && (c.kind === 'test' || c.kind === 'auto-test' || c.kind === 'verify'));
        let totalPass = 0;
        let totalFail = 0;
        for (const tc of testChecks) {
          const parsed = parseNodeTestSummary(tc.output || '');
          totalPass += parsed.passCount;
          totalFail += parsed.failCount;
        }
        if (totalFail > 0) {
          reasons.push(`node --test còn ${totalFail} test FAIL.`);
        }
        if (testChecks.length > 0 && totalPass === 0 && !testChecks.some((c) => c.exitCode === 0 && c.ok)) {
          reasons.push('Không có test PASS nào được ghi nhận (passCount === 0).');
        }
        if (testChecks.some((c) => c.ok && parseNodeTestSummary(c.output || '').found) && totalPass === 0) {
          reasons.push('Test runner chạy nhưng passCount === 0 (nghi ngờ test rỗng/bị skip).');
        }
        if (totalPass > 0) evidence.push(`testPass=${totalPass}`);
      }
      const logsText = Array.isArray(verifyResult.logs) ? verifyResult.logs.join('\n') : '';
      if (logsText) {
        const parsedLog = parseNodeTestSummary(logsText);
        if (parsedLog.failCount > 0) {
          reasons.push(`Log test còn ${parsedLog.failCount} test FAIL.`);
        }
        if (parsedLog.found && parsedLog.passCount > 0) {
          evidence.push(`logTestPass=${parsedLog.passCount}`);
        }
      }
    } else if (cmds.length === 0) {
      reasons.push('Chưa chạy bất kỳ lệnh kiểm chứng/test nào (thiếu bằng chứng verifyResult).');
    }

    if (cmds.length > 0) {
      const failedCmds = cmds.filter((c) => Number(c.exitCode) !== 0);
      if (failedCmds.length > 0) {
        reasons.push(`${failedCmds.length} lệnh kiểm chứng trả exitCode != 0.`);
      }
      evidence.push(`cmds=${cmds.length}`);
    }
  } else if (kind === 'command' || kind === 'ops') {
    if (cmds.length === 0) {
      reasons.push('Task command/ops nhưng executedCommands rỗng — không có bằng chứng thực thi.');
    } else {
      const failed = cmds.filter((c) => Number(c.exitCode) !== 0);
      if (failed.length > 0) {
        reasons.push(`Lệnh thất bại (exit != 0): ${failed.map((c) => c.command || c.cmd || 'cmd').join(', ')}`);
      }
      evidence.push(`cmds=${cmds.length}, ok=${cmds.length - failed.length}`);
    }
  } else if (kind === 'checklist') {
    const list = Array.isArray(expectedChecklist) ? expectedChecklist : [];
    if (list.length === 0) {
      reasons.push('Checklist rỗng.');
    } else {
      for (const item of list) {
        if (!item?.verified || !String(item?.evidence || '').trim()) {
          reasons.push(`Mục checklist chưa kiểm chứng có bằng chứng: ${item?.label || item?.title || item?.id || 'item'}`);
        }
      }
      evidence.push(`checklist=${list.filter((i) => i?.verified && String(i?.evidence || '').trim()).length}/${list.length}`);
    }
  }

  const passed = reasons.length === 0;
  return {
    passed,
    reasons,
    evidenceSummary: evidence.join(', ') || (passed ? 'verified' : 'no-evidence'),
    rejectedAsDishonest: !passed,
    evolutionPolicy,
    boundaryCheck
  };
}

export class AutoBugTracker {
  constructor({ storePath = AUTO_BUG_LIST_PATH, repoRoot = ROOT_DIR } = {}) {
    this.storePath = storePath;
    this.repoRoot = path.resolve(repoRoot || ROOT_DIR);
    this.wal = new WriteAheadJournal({ journalPath: `${storePath}.wal.jsonl` });
    this._walWrites = 0;
    this.state = this._load();
  }

  _load() {
    let loaded = null;
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
        if (parsed && Array.isArray(parsed.bugs)) loaded = parsed;
      }
    } catch {}
    if (!loaded) {
      loaded = { bugs: [], lastScanAt: null, stats: { totalDetected: 0, totalVerifiedFixed: 0, totalRejectedDishonest: 0 } };
      try {
        const replay = this.wal.replay({
          onEntry: (ev) => {
            if (!ev || !ev.type) return;
            if (ev.type === 'register' && ev.bug?.id) {
              if (!loaded.bugs.some((b) => b.id === ev.bug.id)) {
                loaded.bugs.unshift(ev.bug);
                loaded.stats.totalDetected = (loaded.stats.totalDetected || 0) + 1;
              }
            } else if (ev.type === 'fix-attempt' && ev.bugId) {
              const target = loaded.bugs.find((b) => b.id === ev.bugId);
              if (target && ev.attempt) {
                target.attempts = Array.isArray(target.attempts) ? target.attempts : [];
                target.attempts.push(ev.attempt);
                if (ev.attempt.verified) {
                  target.status = 'verified_fixed';
                  target.verifiedFixedAt = ev.attempt.at;
                  loaded.stats.totalVerifiedFixed = (loaded.stats.totalVerifiedFixed || 0) + 1;
                }
              }
            }
          }
        });
        if (replay.appliedCount > 0) loaded.recoveredFromWal = replay.appliedCount;
      } catch {}
    }
    return loaded;
  }

  _save(walEvent = null) {
    try {
      ensureDataDir();
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      if (walEvent) {
        this.wal.append(walEvent);
        this._walWrites += 1;
      }
      atomicWriteFileSync(this.storePath, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
      if (this._walWrites >= 20) {
        this.wal.compactVerified({ bugCount: this.state.bugs.length, stats: this.state.stats });
        this._walWrites = 0;
      } else {
        this.wal.maybeAutoCompact({ bugCount: this.state.bugs.length, stats: this.state.stats }, { maxBytes: 256 * 1024 });
      }
    } catch {}
  }

  _makeId(signature) {
    return 'bug-' + crypto.createHash('sha1').update(String(signature || '')).digest('hex').slice(0, 10);
  }

  registerBug({ source = 'manual', severity = 'medium', title = '', detail = '', file = '', line = 0, signature = '' } = {}) {
    const cleanTitle = String(title || detail || 'Unknown bug').trim().slice(0, 200);
    const sig = signature || `${source}|${file}|${line}|${cleanTitle}`;
    const id = this._makeId(sig);
    const existing = this.state.bugs.find((b) => b.id === id);
    const now = new Date().toISOString();
    if (existing) {
      existing.occurrences = (existing.occurrences || 1) + 1;
      existing.lastSeenAt = now;
      if (existing.status === 'verified_fixed') {
        existing.status = 'open';
        existing.reopenedAt = now;
      }
      if (detail) existing.detail = String(detail).slice(0, 1200);
      this._save();
      return existing;
    }
    const bug = {
      id,
      signature: sig,
      source,
      severity,
      title: cleanTitle,
      detail: String(detail || '').slice(0, 1200),
      file: String(file || ''),
      line: Number(line) || 0,
      status: 'open',
      occurrences: 1,
      attempts: [],
      createdAt: now,
      lastSeenAt: now,
      verifiedFixedAt: null
    };
    this.state.bugs.unshift(bug);
    this.state.stats.totalDetected = (this.state.stats.totalDetected || 0) + 1;
    this._save({ type: 'register', bug });
    return bug;
  }

  listBugs({ status = '' } = {}) {
    if (!status) return [...this.state.bugs];
    return this.state.bugs.filter((b) => b.status === status);
  }

  getSummary() {
    const open = this.state.bugs.filter((b) => b.status === 'open').length;
    const fixing = this.state.bugs.filter((b) => b.status === 'fixing').length;
    const fixed = this.state.bugs.filter((b) => b.status === 'verified_fixed').length;
    return {
      total: this.state.bugs.length,
      open,
      fixing,
      verifiedFixed: fixed,
      lastScanAt: this.state.lastScanAt,
      stats: { ...this.state.stats }
    };
  }

  recordFixAttempt(bugId, { evidence = '', harnessResult = null, retestPassed = false, note = '' } = {}) {
    const bug = this.state.bugs.find((b) => b.id === bugId);
    if (!bug) return { ok: false, error: `Bug not found: ${bugId}` };
    const now = new Date().toISOString();
    const verified = Boolean(harnessResult && harnessResult.passed === true && retestPassed === true);
    const attempt = {
      at: now,
      verified,
      evidence: String(evidence || harnessResult?.evidenceSummary || '').slice(0, 600),
      reasons: Array.isArray(harnessResult?.reasons) ? harnessResult.reasons : [],
      note: String(note || '').slice(0, 400)
    };
    bug.attempts = Array.isArray(bug.attempts) ? bug.attempts : [];
    bug.attempts.push(attempt);
    if (verified) {
      bug.status = 'verified_fixed';
      bug.verifiedFixedAt = now;
      this.state.stats.totalVerifiedFixed = (this.state.stats.totalVerifiedFixed || 0) + 1;
    } else {
      bug.status = 'open';
      this.state.stats.totalRejectedDishonest = (this.state.stats.totalRejectedDishonest || 0) + 1;
    }
    this._save({ type: 'fix-attempt', bugId, attempt });
    return { ok: true, bug, verified };
  }

  async scanCodebaseBugs({ repoRoot = this.repoRoot, baseUrl = '', logAuditor = null, checkEndpoints = [] } = {}) {
    const root = path.resolve(repoRoot || this.repoRoot);
    const found = [];

    // 1. Version sync check (package.json vs src/server.mjs)
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      const srv = fs.readFileSync(path.join(root, 'src', 'server.mjs'), 'utf8');
      const m = srv.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
      if (m && pkg.version && m[1] !== pkg.version) {
        found.push(this.registerBug({
          source: 'version-sync',
          severity: 'high',
          title: `Version mismatch: package.json (${pkg.version}) vs src/server.mjs (${m[1]})`,
          detail: 'Phiên bản trong package.json và src/server.mjs không đồng bộ.',
          file: 'src/server.mjs'
        }));
      }
    } catch (err) {
      found.push(this.registerBug({
        source: 'version-sync',
        severity: 'high',
        title: `Không đọc được version files: ${err.message}`,
        file: 'package.json'
      }));
    }

    // 2. Syntax check on src/*.mjs and public/*.js
    for (const [dir, extRe] of [['src', /\.mjs$/i], ['public', /\.js$/i]]) {
      const absDir = path.join(root, dir);
      if (!fs.existsSync(absDir)) continue;
      let entries = [];
      try { entries = fs.readdirSync(absDir).filter((f) => extRe.test(f)); } catch {}
      for (const file of entries) {
        const rel = `${dir}/${file}`;
        try {
          await execFileAsync(process.execPath, ['--check', path.join(root, rel)], { timeout: 10000, windowsHide: true });
        } catch (err) {
          found.push(this.registerBug({
            source: 'syntax',
            severity: 'critical',
            title: `Syntax error in ${rel}`,
            detail: String(err.stderr || err.message || '').slice(0, 800),
            file: rel
          }));
        }
      }
    }

    // 3. Optional live HTTP endpoint checks
    if (baseUrl && Array.isArray(checkEndpoints) && checkEndpoints.length > 0) {
      for (const ep of checkEndpoints) {
        const url = `${String(baseUrl).replace(/\/+$/, '')}${ep}`;
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
          if (!res.ok) {
            found.push(this.registerBug({
              source: 'http-probe',
              severity: res.status >= 500 ? 'high' : 'medium',
              title: `HTTP ${res.status} on ${ep}`,
              detail: `Live probe returned ${res.status} for ${url}`,
              file: ep
            }));
          }
        } catch (err) {
          found.push(this.registerBug({
            source: 'http-probe',
            severity: 'high',
            title: `Endpoint unreachable: ${ep}`,
            detail: err?.message || String(err),
            file: ep
          }));
        }
      }
    }

    // 4. Optional LogAuditor findings
    if (logAuditor && typeof logAuditor.getFindings === 'function') {
      try {
        const findings = logAuditor.getFindings() || [];
        for (const f of findings) {
          if (f && f.status === 'open') {
            found.push(this.registerBug({
              source: 'log-auditor',
              severity: f.severity || 'medium',
              title: f.title || f.summary || 'LogAuditor finding',
              detail: f.detail || '',
              file: f.file || '',
              signature: `log-auditor|${f.id || f.title}`
            }));
          }
        }
      } catch {}
    }

    this.state.lastScanAt = new Date().toISOString();
    this._save();
    return {
      ok: true,
      detectedCount: found.length,
      openCount: this.state.bugs.filter((b) => b.status === 'open').length,
      bugs: found,
      summary: this.getSummary()
    };
  }
}
