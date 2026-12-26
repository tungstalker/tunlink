import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkPathAllowed, checkTextForSecrets } from './secret-guard.mjs';
import { validateTestContentNotVacuous } from './verification-harness.mjs';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export const PROTECTED_DEV_PATH_RE = /(^|\/)(\.git\/|node_modules\/|data\/|\.env(\.|$)|.*\.vault\.json$|.*\.key$|.*\.pem$)/i;

const MIRROR_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'data',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'coverage',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'venv'
]);

const CODE_DEV_RE = /(tính năng|tinh nang|phát triển|phat trien|refactor|tái cấu trúc|tai cau truc|kiến trúc|kien truc|sửa lỗi|sua loi|fix bug|viết code|viet code|tạo module|tao module|tạo api|tao api|endpoint|component|unit test|viết test|viet test|tích hợp|tich hop|nâng cấp|nang cap|tối ưu|toi uu|build|implement|migrate|upgrade|backend|frontend|database|schema|worktree|harness)/i;
const MULTI_STEP_RE = /(và|cùng với|sau đó|đồng thời|từ đầu đến cuối|end-to-end|toàn bộ|nhiều file|multi-file|song song|kiểm thử)/i;
const HARD_REASONING_RE = /(phân tích sâu|phan tich sau|thiết kế hệ thống|thiet ke he thong|kiến trúc|kien truc|debug|nguyên nhân gốc|root cause|so sánh|tối ưu|toi uu|security|bảo mật|bao mat|deploy|systemd|docker|nginx|swarm|orchestrat|chẩn đoán|chan doan)/i;

function normalizeRelPath(rel) {
  return String(rel || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^(?:\.\/)+/, '');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function unquoteGitPath(rawPath) {
  const s = String(rawPath || '').trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return s;
}

function parsePorcelainLine(line) {
  if (!line || line.length < 4) return null;
  const code = line.slice(0, 2);
  let rawPath = line.slice(3);
  if (rawPath.includes(' -> ')) {
    const parts = rawPath.split(' -> ');
    rawPath = parts[parts.length - 1];
  }
  const rel = normalizeRelPath(unquoteGitPath(rawPath));
  if (!rel) return null;
  return { code, rel };
}

function tryLinkNodeModules(srcRepo, dstDir) {
  const srcModules = path.join(srcRepo, 'node_modules');
  const dstModules = path.join(dstDir, 'node_modules');
  try {
    if (!fs.existsSync(srcModules) || fs.existsSync(dstModules)) return false;
    fs.symlinkSync(srcModules, dstModules, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

function snapshotTreeHashes(rootDir, { maxFileBytes = 2 * 1024 * 1024, maxDepth = 8 } = {}) {
  const map = new Map();
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (MIRROR_SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > maxFileBytes) continue;
          const buf = fs.readFileSync(full);
          const rel = normalizeRelPath(path.relative(rootDir, full));
          if (!rel || PROTECTED_DEV_PATH_RE.test(rel)) continue;
          map.set(rel, { hash: sha256Buffer(buf), full, buf });
        } catch {}
      }
    }
  }
  walk(rootDir, 0);
  return map;
}

/**
 * Kiểm tra thư mục có phải Git repository hợp lệ không.
 */
export async function isGitRepository(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return false;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dirPath,
      timeout: 4000,
      windowsHide: true
    });
    return String(stdout || '').trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Tạo môi trường làm việc cô lập cho AI CLI trên toàn bộ mã nguồn dự án:
 * - Nếu là Git repo có HEAD commit: dùng `git worktree add --detach` + phủ các file đang sửa dở (dirty overlay).
 * - Nếu chưa có Git / chưa có commit: sao chép đầy đủ mã nguồn dự án sang thư mục cô lập (`dir-mirror`).
 */
export async function createIsolatedWorktree(
  repoPath,
  { label = 'worker', copyDirtyFiles = true, maxFileBytes = 2 * 1024 * 1024, seedPatches = [] } = {}
) {
  const resolvedRepo = path.resolve(String(repoPath || ''));
  if (!resolvedRepo || !fs.existsSync(resolvedRepo) || !fs.statSync(resolvedRepo).isDirectory()) {
    throw new Error(`Thư mục dự án không tồn tại để mở worktree: ${repoPath}`);
  }

  const safeLabel = String(label || 'worker').replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || 'worker';
  const wtDir = path.join(os.tmpdir(), `tunlink-wt-${safeLabel}-${crypto.randomBytes(4).toString('hex')}`);

  let useGitWorktree = await isGitRepository(resolvedRepo);
  let headSha = '';
  if (useGitWorktree) {
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: resolvedRepo,
        timeout: 4000,
        windowsHide: true
      });
      headSha = String(stdout || '').trim();
    } catch {
      useGitWorktree = false;
    }
  }

  if (useGitWorktree && headSha) {
    try {
      await execFileAsync('git', ['worktree', 'add', '--detach', wtDir, headSha], {
        cwd: resolvedRepo,
        timeout: 20000,
        windowsHide: true
      });

      const baseDirtyHashes = new Map();
      const baseDeletedPaths = new Set();

      if (copyDirtyFiles) {
        try {
          const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain', '-uall'], {
            cwd: resolvedRepo,
            timeout: 8000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true
          });
          for (const rawLine of String(statusOut || '').split(/\r?\n/)) {
            const parsed = parsePorcelainLine(rawLine);
            if (!parsed) continue;
            const { code, rel } = parsed;
            if (PROTECTED_DEV_PATH_RE.test(rel)) continue;
            const srcFile = path.join(resolvedRepo, rel);
            const dstFile = path.join(wtDir, rel);
            if (!dstFile.startsWith(wtDir + path.sep)) continue;

            if (code.includes('D')) {
              try {
                if (fs.existsSync(dstFile)) fs.rmSync(dstFile, { force: true });
              } catch {}
              baseDeletedPaths.add(rel);
              continue;
            }
            try {
              if (!fs.existsSync(srcFile) || !fs.statSync(srcFile).isFile()) continue;
              const stat = fs.statSync(srcFile);
              if (stat.size > maxFileBytes) continue;
              const buf = fs.readFileSync(srcFile);
              fs.mkdirSync(path.dirname(dstFile), { recursive: true });
              fs.writeFileSync(dstFile, buf);
              baseDirtyHashes.set(rel, sha256Buffer(buf));
            } catch {}
          }
        } catch {}
      }

      tryLinkNodeModules(resolvedRepo, wtDir);

      if (Array.isArray(seedPatches) && seedPatches.length > 0) {
        for (const sp of seedPatches) {
          const rel = normalizeRelPath(sp?.path || '');
          if (!rel || typeof sp?.content !== 'string' || PROTECTED_DEV_PATH_RE.test(rel)) continue;
          const dst = path.join(wtDir, rel);
          if (!dst.startsWith(wtDir + path.sep)) continue;
          try {
            const buf = Buffer.from(sp.content, 'utf8');
            if (buf.length > maxFileBytes) continue;
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.writeFileSync(dst, buf);
            baseDirtyHashes.set(rel, sha256Buffer(buf));
            baseDeletedPaths.delete(rel);
          } catch {}
        }
      }

      let cleaned = false;
      const cleanup = async () => {
        if (cleaned) return;
        cleaned = true;
        try {
          await execFileAsync('git', ['worktree', 'remove', '--force', wtDir], {
            cwd: resolvedRepo,
            timeout: 12000,
            windowsHide: true
          });
        } catch {}
        try {
          await execFileAsync('git', ['worktree', 'prune'], {
            cwd: resolvedRepo,
            timeout: 6000,
            windowsHide: true
          });
        } catch {}
        try {
          fs.rmSync(wtDir, { recursive: true, force: true });
        } catch {}
      };

      return {
        ok: true,
        mode: 'git-worktree',
        worktreeDir: wtDir,
        repoPath: resolvedRepo,
        headSha,
        baseDirtyHashes,
        baseDeletedPaths,
        baseSnapshot: new Map(),
        cleanup
      };
    } catch {
      try {
        fs.rmSync(wtDir, { recursive: true, force: true });
      } catch {}
      // Fall through cleanly to dir-mirror if worktree creation failed
    }
  }

  fs.mkdirSync(wtDir, { recursive: true });
  const srcTree = snapshotTreeHashes(resolvedRepo, { maxFileBytes });
  const baseSnapshot = new Map();
  for (const [rel, info] of srcTree.entries()) {
    const dst = path.join(wtDir, rel);
    if (!dst.startsWith(wtDir + path.sep)) continue;
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, info.buf);
      baseSnapshot.set(rel, info.hash);
    } catch {}
  }
  tryLinkNodeModules(resolvedRepo, wtDir);

  if (Array.isArray(seedPatches) && seedPatches.length > 0) {
    for (const sp of seedPatches) {
      const rel = normalizeRelPath(sp?.path || '');
      if (!rel || typeof sp?.content !== 'string' || PROTECTED_DEV_PATH_RE.test(rel)) continue;
      const dst = path.join(wtDir, rel);
      if (!dst.startsWith(wtDir + path.sep)) continue;
      try {
        const buf = Buffer.from(sp.content, 'utf8');
        if (buf.length > maxFileBytes) continue;
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, buf);
        baseSnapshot.set(rel, sha256Buffer(buf));
      } catch {}
    }
  }

  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(wtDir, { recursive: true, force: true });
    } catch {}
  };

  return {
    ok: true,
    mode: 'dir-mirror',
    worktreeDir: wtDir,
    repoPath: resolvedRepo,
    headSha: '',
    baseDirtyHashes: new Map(),
    baseDeletedPaths: new Set(),
    baseSnapshot,
    cleanup
  };
}

/**
 * Thu thập toàn bộ thay đổi AI CLI đã tạo ra trong worktree (chỉ lấy phần thay đổi mới so với baseline ban đầu),
 * tự động lọc bỏ file nhạy cảm và quét rò rỉ secret.
 */
export async function collectWorktreeChanges(wtHandle, { maxFileBytes = 2 * 1024 * 1024 } = {}) {
  const worktreeDir = wtHandle?.worktreeDir;
  if (!worktreeDir || !fs.existsSync(worktreeDir)) {
    return { patches: [], deletedFiles: [], blockedFiles: [], gitDiff: '', changedCount: 0 };
  }

  const patches = [];
  const deletedFiles = [];
  const blockedFiles = [];
  const diffPaths = [];
  const addedNoticePaths = [];

  if (wtHandle.mode === 'git-worktree') {
    const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain', '-uall'], {
      cwd: worktreeDir,
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    });

    const seen = new Set();
    for (const rawLine of String(statusOut || '').split(/\r?\n/)) {
      const parsed = parsePorcelainLine(rawLine);
      if (!parsed || seen.has(parsed.rel)) continue;
      seen.add(parsed.rel);

      const { code, rel } = parsed;
      if (PROTECTED_DEV_PATH_RE.test(rel)) continue;

      const pathRule = checkPathAllowed(rel);
      if (!pathRule.allowed) {
        blockedFiles.push({ path: rel, reason: pathRule.reason });
        continue;
      }

      const full = path.join(worktreeDir, rel);
      if (!full.startsWith(worktreeDir + path.sep)) continue;

      if (code.includes('D') || !fs.existsSync(full)) {
        if (!wtHandle.baseDeletedPaths?.has(rel)) {
          deletedFiles.push(rel);
          diffPaths.push(rel);
        }
        continue;
      }

      try {
        const stat = fs.statSync(full);
        if (!stat.isFile() || stat.size > maxFileBytes) continue;
        const buf = fs.readFileSync(full);
        if (buf.subarray(0, 2048).includes(0)) continue; // skip binary files

        const curHash = sha256Buffer(buf);
        if (wtHandle.baseDirtyHashes?.get(rel) === curHash) {
          continue; // File was already dirty before CLI ran and CLI left it untouched
        }

        const text = buf.toString('utf8');
        const secretCheck = checkTextForSecrets(text);
        if (!secretCheck.ok) {
          blockedFiles.push({ path: rel, reason: `Secret detected: ${secretCheck.secretName}` });
          continue;
        }

        patches.push({ path: rel, content: text });
        if (code.includes('?')) {
          addedNoticePaths.push(rel);
        } else {
          diffPaths.push(rel);
        }
      } catch {}
    }

    let gitDiff = '';
    if (diffPaths.length > 0) {
      try {
        const { stdout: diffOut } = await execFileAsync('git', ['diff', 'HEAD', '--', ...diffPaths.slice(0, 40)], {
          cwd: worktreeDir,
          timeout: 8000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true
        });
        gitDiff = String(diffOut || '').trim();
      } catch {}
    }
    if (addedNoticePaths.length > 0) {
      const addedBlock = addedNoticePaths.map((p) => `+++ b/${p} (file mới)`).join('\n');
      gitDiff = gitDiff ? `${gitDiff}\n${addedBlock}` : addedBlock;
    }
    if (gitDiff.length > 24000) {
      gitDiff = `${gitDiff.slice(0, 24000)}\n... (Diff đã rút gọn)`;
    }

    return { patches, deletedFiles, blockedFiles, gitDiff, changedCount: patches.length };
  }

  // dir-mirror fallback
  const afterTree = snapshotTreeHashes(worktreeDir, { maxFileBytes });
  for (const [rel, info] of afterTree.entries()) {
    const prevHash = wtHandle.baseSnapshot?.get(rel);
    if (prevHash === info.hash) continue;

    const pathRule = checkPathAllowed(rel);
    if (!pathRule.allowed) {
      blockedFiles.push({ path: rel, reason: pathRule.reason });
      continue;
    }
    if (info.buf.subarray(0, 2048).includes(0)) continue;
    const text = info.buf.toString('utf8');
    const secretCheck = checkTextForSecrets(text);
    if (!secretCheck.ok) {
      blockedFiles.push({ path: rel, reason: `Secret detected: ${secretCheck.secretName}` });
      continue;
    }
    patches.push({ path: rel, content: text });
    diffPaths.push(`${prevHash ? 'M' : 'A'} ${rel}`);
  }

  for (const oldRel of wtHandle.baseSnapshot?.keys() || []) {
    if (!afterTree.has(oldRel)) deletedFiles.push(oldRel);
  }

  return {
    patches,
    deletedFiles,
    blockedFiles,
    gitDiff: diffPaths.join('\n').slice(0, 24000),
    changedCount: patches.length
  };
}

export function sanitizeVerifyCommand(cmd = '', worktreeDir = '') {
  const raw = String(cmd || '').trim();
  if (!raw) return '';
  const hasWt = Boolean(worktreeDir && fs.existsSync(worktreeDir));
  const segments = raw
    .split(/(?:&&|;)+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept = segments.filter((seg) => {
    if (/^node\s+--check\s*$/i.test(seg)) return false;
    if (/^(?:npm\s+(?:run\s+)?(?:start|dev|serve)|yarn\s+(?:run\s+)?(?:start|dev|serve)|pnpm\s+(?:run\s+)?(?:start|dev|serve)|node\s+src\/(?:launcher|server)\.mjs)\b/i.test(seg)) {
      return false;
    }
    if (hasWt && /^node\s+(?:--check|--test)\s+/i.test(seg)) {
      const tokens = seg.replace(/^node\s+(?:--check|--test)\s+/i, '').trim().split(/\s+/);
      const fileArgs = tokens
        .map((t) => t.replace(/^["']|["']$/g, ''))
        .filter((t) => t && !t.startsWith('-') && /\.(?:mjs|cjs|js)$/i.test(t) && !/[*?]/.test(t));
      if (fileArgs.length > 0) {
        const missing = fileArgs.some((rel) => {
          const clean = normalizeRelPath(rel);
          if (!clean) return false;
          const target = path.resolve(worktreeDir, clean);
          return !target.startsWith(path.resolve(worktreeDir) + path.sep) || !fs.existsSync(target);
        });
        if (missing) return false;
      }
    }
    return true;
  });
  return kept.join(' && ');
}

/**
 * Tự động phát hiện các bước kiểm tra cú pháp (JSON/JS/Python) + Harness (lint/build/test/verify) cho worktree.
 */
export function detectAutoHarnessCommands(worktreeDir, { changedFiles = [], configuredHarness = null, explicitVerifyCmd = '' } = {}) {
  const commands = [];
  const jsonErrors = [];
  const cleanChanged = Array.from(new Set((changedFiles || []).map(normalizeRelPath).filter(Boolean)));

  const jsFiles = [];
  const pyFiles = [];

  for (const rel of cleanChanged) {
    const full = path.join(worktreeDir, rel);
    if (!fs.existsSync(full)) continue;
    if (/\.json$/i.test(rel)) {
      try {
        JSON.parse(fs.readFileSync(full, 'utf8'));
      } catch (err) {
        jsonErrors.push({ path: rel, error: err?.message || 'Invalid JSON' });
      }
    } else if (/\.(mjs|cjs|js)$/i.test(rel)) {
      jsFiles.push(rel);
    } else if (/\.py$/i.test(rel)) {
      pyFiles.push(rel);
    }
  }

  for (const rel of jsFiles.slice(0, 20)) {
    commands.push({
      label: `Syntax check: ${rel}`,
      kind: 'syntax',
      exec: process.execPath,
      args: ['--check', rel],
      displayCmd: `node --check ${rel}`
    });
  }

  for (const rel of pyFiles.slice(0, 15)) {
    commands.push({
      label: `Python check: ${rel}`,
      kind: 'syntax',
      exec: process.platform === 'win32' ? 'python' : 'python3',
      args: ['-m', 'py_compile', rel],
      displayCmd: `python3 -m py_compile ${rel}`,
      optionalBinary: true
    });
  }

  const seenCmds = new Set();
  const pushShellCmd = (label, kind, cmd) => {
    const cleanCmd = String(cmd || '').trim();
    if (!cleanCmd || seenCmds.has(cleanCmd)) return;
    seenCmds.add(cleanCmd);
    commands.push({ label, kind, shellCmd: cleanCmd, displayCmd: cleanCmd });
  };

  pushShellCmd('Harness Lint', 'lint', configuredHarness?.lintCommand);
  pushShellCmd('Harness Build', 'build', configuredHarness?.buildCommand);
  const cleanHarnessTest = sanitizeVerifyCommand(configuredHarness?.testCommand, worktreeDir);
  const cleanExplicitVerify = sanitizeVerifyCommand(explicitVerifyCmd, worktreeDir);
  pushShellCmd('Harness Test', 'test', cleanHarnessTest);
  pushShellCmd('Verify Command', 'verify', cleanExplicitVerify);

  // Smart Default Test Detection when project didn't configure testCommand or verifyCommand explicitly
  if (!cleanHarnessTest && !cleanExplicitVerify && cleanChanged.length > 0) {
    const candidateTests = [];
    for (const rel of cleanChanged) {
      if (/^tests\/.*\.test\.(mjs|js|cjs)$/i.test(rel) && fs.existsSync(path.join(worktreeDir, rel))) {
        candidateTests.push(rel);
        continue;
      }
      const mSrc = rel.match(/^src\/(.+?)\.(mjs|js|cjs)$/i);
      if (mSrc) {
        for (const ext of ['.test.mjs', '.test.js']) {
          const testRel = `tests/${mSrc[1]}${ext}`;
          if (fs.existsSync(path.join(worktreeDir, testRel))) {
            candidateTests.push(testRel);
          }
        }
      }
    }
    const uniqueTests = Array.from(new Set(candidateTests)).slice(0, 6);
    if (uniqueTests.length > 0) {
      pushShellCmd(
        `Auto-Test (${uniqueTests.length} file)`,
        'auto-test',
        `node --test ${uniqueTests.map((t) => `"${t}"`).join(' ')}`
      );
    } else {
      const pkgPath = path.join(worktreeDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          const scriptTest = String(pkg?.scripts?.test || '').trim();
          if (scriptTest && !/no test specified/i.test(scriptTest)) {
            pushShellCmd('Auto package.json test', 'auto-test', 'npm test');
          }
        } catch {}
      }
    }
  }

  return { commands, jsonErrors };
}

function buildVerifyEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_UNIQUE_ID;
  return env;
}

async function execVerifyCommand(worktreeDir, cmdObj, timeoutMs) {
  const startedAt = Date.now();
  const verifyEnv = buildVerifyEnv();
  if (cmdObj.exec) {
    try {
      const { stdout, stderr } = await execFileAsync(cmdObj.exec, cmdObj.args || [], {
        cwd: worktreeDir,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: verifyEnv
      });
      return {
        label: cmdObj.label,
        kind: cmdObj.kind,
        command: cmdObj.displayCmd,
        exitCode: 0,
        ok: true,
        output: [stdout, stderr].filter(Boolean).join('\n').trim().slice(0, 1500),
        durationMs: Date.now() - startedAt
      };
    } catch (err) {
      if (cmdObj.optionalBinary && err?.code === 'ENOENT') {
        return {
          label: cmdObj.label,
          kind: cmdObj.kind,
          command: cmdObj.displayCmd,
          exitCode: 0,
          ok: true,
          skipped: true,
          output: `Bỏ qua (${cmdObj.exec} chưa cài đặt)`,
          durationMs: Date.now() - startedAt
        };
      }
      const combined = [err?.stdout, err?.stderr, err?.message].filter(Boolean).join('\n').trim();
      return {
        label: cmdObj.label,
        kind: cmdObj.kind,
        command: cmdObj.displayCmd,
        exitCode: typeof err?.code === 'number' ? err.code : 1,
        ok: false,
        output: combined.slice(0, 2000),
        durationMs: Date.now() - startedAt
      };
    }
  }

  try {
    const shellOpt = process.platform === 'win32' ? undefined : '/bin/bash';
    const { stdout, stderr } = await execAsync(cmdObj.shellCmd, {
      cwd: worktreeDir,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: verifyEnv,
      ...(shellOpt ? { shell: shellOpt } : {})
    });
    return {
      label: cmdObj.label,
      kind: cmdObj.kind,
      command: cmdObj.displayCmd,
      exitCode: 0,
      ok: true,
      output: [stdout, stderr].filter(Boolean).join('\n').trim().slice(0, 1800),
      durationMs: Date.now() - startedAt
    };
  } catch (err) {
    const combined = [err?.stdout, err?.stderr, err?.message].filter(Boolean).join('\n').trim();
    return {
      label: cmdObj.label,
      kind: cmdObj.kind,
      command: cmdObj.displayCmd,
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      ok: false,
      output: combined.slice(0, 2400),
      durationMs: Date.now() - startedAt
    };
  }
}

/**
 * Chạy toàn bộ vòng kiểm chứng Harness (JSON + Syntax + Lint/Build/Test) bên trong worktree cô lập.
 */
export async function runHarnessVerification(
  worktreeDir,
  { changedFiles = [], configuredHarness = null, explicitVerifyCmd = '', timeoutMs = 120000 } = {}
) {
  const { commands, jsonErrors } = detectAutoHarnessCommands(worktreeDir, {
    changedFiles,
    configuredHarness,
    explicitVerifyCmd
  });

  const checks = [];
  for (const jErr of jsonErrors) {
    checks.push({
      label: `JSON syntax: ${jErr.path}`,
      kind: 'syntax',
      command: `JSON.parse(${jErr.path})`,
      exitCode: 1,
      ok: false,
      output: jErr.error,
      durationMs: 0
    });
  }

  if (jsonErrors.length === 0) {
    for (const rel of (changedFiles || [])) {
      const cleanRel = normalizeRelPath(rel);
      if (!/^tests\/.*\.test\.(?:mjs|js|cjs)$/i.test(cleanRel)) continue;
      const fullTest = path.join(worktreeDir, cleanRel);
      if (!fs.existsSync(fullTest)) continue;
      try {
        const vCheck = validateTestContentNotVacuous(fs.readFileSync(fullTest, 'utf8'));
        if (!vCheck.ok) {
          checks.push({
            label: `Anti-Lie Test Guard: ${cleanRel}`,
            kind: 'syntax',
            command: `validateTestContentNotVacuous(${cleanRel})`,
            exitCode: 1,
            ok: false,
            output: vCheck.reason,
            durationMs: 0
          });
        }
      } catch {}
    }
  }

  if (jsonErrors.length === 0 && checks.every((c) => c.ok)) {
    for (const cmdObj of commands) {
      const res = await execVerifyCommand(worktreeDir, cmdObj, timeoutMs);
      checks.push(res);
      if (!res.ok && res.kind === 'syntax') {
        break; // Fail fast on syntax errors before running larger test suites
      }
    }
  }

  if (checks.length === 0) {
    return { ok: true, skipped: true, checks: [], failureSummary: '' };
  }

  const failed = checks.filter((c) => !c.ok);
  const ok = failed.length === 0;
  const failureSummary = failed
    .map((c) => `❌ [${c.label}] \`${c.command}\` (exit ${c.exitCode}):\n${c.output || '(Không có chi tiết lỗi)'}`)
    .join('\n\n')
    .slice(0, 4000);

  return { ok, skipped: false, checks, failureSummary };
}

/**
 * Tạo prompt tự sửa lỗi gửi lại trực tiếp cho AI CLI trong cùng worktree khi Harness báo FAIL.
 */
export function buildRepairInstruction({
  originalInstruction = '',
  round = 1,
  maxRounds = 2,
  changedFiles = [],
  failureSummary = ''
} = {}) {
  const filesList = (changedFiles || []).slice(0, 25).join(', ');
  return [
    `[VÒNG TỰ KIỂM CHỨNG & SỬA LỖI HARNESS ${round}/${maxRounds}]`,
    'Bạn đang làm việc ngay trong thư mục Git Worktree cô lập của dự án. Các thay đổi vừa rồi chưa vượt qua vòng kiểm tra tự động bắt buộc.',
    '',
    '1) Yêu cầu gốc của người dùng:',
    String(originalInstruction || '').trim().slice(0, 1200),
    filesList ? `\n2) Các file bạn đã tạo/sửa:\n${filesList}` : '',
    '\n3) Lỗi kiểm chứng thực tế cần sửa ngay:',
    String(failureSummary || 'Kiểm tra thất bại').trim().slice(0, 3200),
    '',
    'QUY TẮC BẮT BUỘC:',
    '- Sửa đúng nguyên nhân gốc trực tiếp trên các file trong thư mục hiện tại (cwd).',
    '- TUYỆT ĐỐI KHÔNG xóa test, không bỏ qua assertion hay chèn code giả/placeholder để lách test.',
    '- Sau khi sửa xong, tự chạy lại lệnh kiểm tra tương ứng nếu cần và đảm bảo toàn bộ cú pháp + test PASS 100%.'
  ].filter(Boolean).join('\n');
}

/**
 * Quyết định khi nào Local AI nên nhường khâu Lập kế hoạch (Plan) cho External API / CLI mạnh hơn
 * sau khi Local AI đã gom đủ Ma trận dự án, Skill, Rule, Harness & Lưu ý người dùng.
 */
export function shouldEscalatePlanner({
  instruction = '',
  projectTree = [],
  projectPath = '',
  wantsLocalPrivacy = false,
  explicitPin = false,
  leadAi = null,
  hasOnlineApi = false,
  hasCli = false
} = {}) {
  const noEsc = { escalate: false, reason: '', preferredEngine: '' };
  if (wantsLocalPrivacy) return noEsc;

  const curEngine = String(leadAi?.engine || 'local-ai').toLowerCase();
  if (curEngine !== 'local-ai' && curEngine !== 'strata') {
    return noEsc; // Already planned by online API / CLI
  }
  if (explicitPin && curEngine === 'local-ai') {
    return noEsc; // User explicitly pinned a Local AI model/node
  }
  if (!hasOnlineApi && !hasCli) return noEsc;

  const cleanInst = String(instruction || '').trim();
  if (!cleanInst) return noEsc;

  const isSmallLocalModel = /(^|[:\-_])(0\.5b|1b|1\.5b|2b|3b|4b|7b|8b|9b|12b|14b)\b/i.test(String(leadAi?.model || ''));
  const hasProject = Boolean(projectPath || (Array.isArray(projectTree) && projectTree.length > 0));
  if (!hasProject) {
    const isHardStandalone = hasOnlineApi && (
      cleanInst.length >= 160 ||
      (MULTI_STEP_RE.test(cleanInst) && (CODE_DEV_RE.test(cleanInst) || HARD_REASONING_RE.test(cleanInst)))
    );
    if (!isHardStandalone) return noEsc;
    return {
      escalate: true,
      preferredEngine: 'external-api',
      reason: 'Tác vụ phân tích/kỹ thuật nhiều bước → Local AI gom ngữ cảnh & đẩy khâu Lập kế hoạch lên Swarm External API'
    };
  }

  const isCodeTask = CODE_DEV_RE.test(cleanInst);
  if (!isCodeTask) return noEsc;

  const treeCount = Array.isArray(projectTree) ? projectTree.length : 0;
  const needsUpgrade = cleanInst.length >= 60 || MULTI_STEP_RE.test(cleanInst) || treeCount >= 20 || isSmallLocalModel;
  if (!needsUpgrade) return noEsc;

  return {
    escalate: true,
    preferredEngine: hasOnlineApi ? 'external-api' : 'auto-rotate',
    reason: 'Tác vụ phát triển code trên dự án → Local AI gom ngữ cảnh & nâng cấp khâu Lập kế hoạch lên mô hình mạnh'
  };
}

/**
 * Quyết định đẩy thẳng tác vụ Direct Chat phức tạp từ Local AI sang Swarm External API
 * thay vì để model Local nhỏ trả lời qua loa hoặc bị timeout.
 */
export function shouldEscalateDirectTask({
  instruction = '',
  wantsLocalPrivacy = false,
  explicitPin = false,
  leadAi = null,
  hasOnlineApi = false
} = {}) {
  const noEsc = { escalate: false, reason: '', preferredEngine: '' };
  if (wantsLocalPrivacy || explicitPin || !hasOnlineApi) return noEsc;

  const curEngine = String(leadAi?.engine || 'local-ai').toLowerCase();
  if (!['local-ai', 'strata', 'basalt', 'magnitude'].includes(curEngine)) {
    return noEsc;
  }

  const cleanInst = String(instruction || '').trim();
  if (!cleanInst) return noEsc;

  const isSmallLocalModel = /(^|[:\-_])(0\.5b|1b|1\.5b|2b|3b|4b|7b|8b|9b|12b|14b)\b/i.test(String(leadAi?.model || ''));
  const isCodeOrHard = CODE_DEV_RE.test(cleanInst) || HARD_REASONING_RE.test(cleanInst);
  const isComplex = cleanInst.length >= 260
    || (isCodeOrHard && (MULTI_STEP_RE.test(cleanInst) || isSmallLocalModel || cleanInst.length >= 120));

  if (!isComplex) return noEsc;
  return {
    escalate: true,
    preferredEngine: 'external-api',
    reason: 'Tác vụ khó / đa bước → Local AI gom ngữ cảnh & đẩy thẳng sang Swarm External API'
  };
}

/**
 * Tự động phân tích thư mục dự án (Node/TunLink, Python, Rust, Android/Gradle, Go...)
 * để đề xuất & phân bổ cấu hình Harness sát với cấu trúc thực tế của dự án đó.
 */
export function detectProjectHarnessRecommendation(projectPath = '') {
  const resolved = projectPath ? path.resolve(String(projectPath)) : '';
  const exists = Boolean(resolved && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory());
  const hasFile = (rel) => Boolean(exists && fs.existsSync(path.join(resolved, rel)));

  const base = {
    stackLabel: 'Chung (Generic)',
    testCommand: '',
    buildCommand: '',
    lintCommand: '',
    autoVerify: true,
    worktreeIsolation: true,
    seedUpstreamPatches: true,
    maxRepairRounds: 2,
    preferredEngine: 'local-ai',
    preferredModel: '',
    preferredNumCtx: 32768,
    protectedPaths: ['data/', '.env', '.git/'],
    verifyChecklist: '',
    obsidianSync: true,
    reason: 'Cấu hình mặc định cô lập Worktree + tự kiểm tra cú pháp file thay đổi.'
  };
  if (!exists) return base;

  const isTunLinkRepo = (() => {
    if (hasFile('src/server.mjs') && hasFile('src/swarm.mjs') && hasFile('package.json')) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf8'));
        return String(pkg?.name || '').toLowerCase() === 'tunlink';
      } catch {}
    }
    return false;
  })();

  if (isTunLinkRepo) {
    let agentsChecklist = [
      'Luôn bump version (package.json, src/server.mjs, desktop/linux/tunlink-desktop-gtk.py) trước khi phát hành.',
      'Chạy `node --check <file>` và `node --test tests/*.test.mjs` tương ứng sau khi sửa code.',
      'KHÔNG chạy `npm start` hoặc `node src/server.mjs` trong worker; KHÔNG commit thư mục `data/`, `.env`, key hoặc token.'
    ].join('\n');
    if (hasFile('AGENTS.md')) {
      try {
        const rawAgents = fs.readFileSync(path.join(resolved, 'AGENTS.md'), 'utf8').trim();
        if (rawAgents) {
          agentsChecklist = `${agentsChecklist}\n\nTrích AGENTS.md:\n${rawAgents.slice(0, 1200)}`;
        }
      } catch {}
    }
    return {
      ...base,
      stackLabel: 'Node.js ESM • TunLink Mesh AI',
      testCommand: '',
      buildCommand: '',
      lintCommand: '',
      maxRepairRounds: 2,
      worktreeIsolation: true,
      seedUpstreamPatches: true,
      preferredEngine: 'local-ai',
      preferredModel: 'qwen2.5-coder:14b',
      preferredNumCtx: 32768,
      protectedPaths: ['data/', '.env', 'src/auth.mjs', 'src/secret-guard.mjs', 'src/control-acl.mjs'],
      verifyChecklist: agentsChecklist,
      reason: 'Nhận diện TunLink ESM + bộ tests/*.test.mjs + AGENTS.md → ưu tiên Worktree cô lập, tự seed patch giữa các wave, chạy auto-test node --test theo từng module và bảo vệ auth/secret/data.'
    };
  }

  if (hasFile('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf8'));
      const scripts = pkg?.scripts || {};
      const lintCmd = scripts.lint ? 'npm run lint' : '';
      const buildCmd = scripts.build ? 'npm run build' : '';
      const rawTest = String(scripts.test || '').trim();
      const testCmd = rawTest && !/no test specified/i.test(rawTest) ? sanitizeVerifyCommand('npm test') : '';
      return {
        ...base,
        stackLabel: hasFile('tsconfig.json') ? 'Node.js / TypeScript' : 'Node.js',
        lintCommand: lintCmd,
        buildCommand: buildCmd,
        testCommand: testCmd,
        protectedPaths: ['data/', '.env', 'node_modules/'],
        verifyChecklist: [
          lintCmd ? `Chạy \`${lintCmd}\` đạt chuẩn` : '',
          buildCmd ? `Chạy \`${buildCmd}\` không lỗi build` : '',
          testCmd ? `Chạy \`${testCmd}\` pass 100%` : 'Kiểm tra cú pháp JS/TS trước khi hoàn tất'
        ].filter(Boolean).join('\n'),
        reason: `Phát hiện package.json (${pkg.name || 'Node app'}) — ánh xạ tự động scripts lint/build/test an toàn.`
      };
    } catch {}
  }

  if (hasFile('Cargo.toml')) {
    return {
      ...base,
      stackLabel: 'Rust (Cargo)',
      buildCommand: 'cargo check',
      testCommand: 'cargo test',
      protectedPaths: ['target/', '.env'],
      verifyChecklist: 'Đảm bảo `cargo check` và `cargo test` vượt qua trước khi gộp code.',
      reason: 'Phát hiện Cargo.toml → phân bổ cargo check + cargo test.'
    };
  }

  if (hasFile('pyproject.toml') || hasFile('pytest.ini') || hasFile('requirements.txt')) {
    return {
      ...base,
      stackLabel: 'Python',
      testCommand: 'pytest -q',
      protectedPaths: ['.venv/', 'venv/', '.env'],
      verifyChecklist: 'Kiểm tra `python3 -m py_compile` và `pytest -q` trên các file vừa sửa.',
      reason: 'Phát hiện dự án Python → phân bổ pytest -q và py_compile.'
    };
  }

  if (hasFile('build.gradle') || hasFile('build.gradle.kts') || hasFile('gradlew')) {
    return {
      ...base,
      stackLabel: 'Android / Gradle',
      buildCommand: hasFile('gradlew') ? './gradlew assembleDebug' : 'gradle build',
      testCommand: hasFile('gradlew') ? './gradlew testDebugUnitTest' : 'gradle test',
      protectedPaths: ['.gradle/', 'keystore.properties', '.env'],
      verifyChecklist: 'Kiểm tra AndroidManifest, compile Kotlin/Java và chạy unit test Gradle.',
      reason: 'Phát hiện dự án Gradle/Android → phân bổ unit test & debug build.'
    };
  }

  if (hasFile('go.mod')) {
    return {
      ...base,
      stackLabel: 'Go (Golang)',
      buildCommand: 'go vet ./...',
      testCommand: 'go test ./...',
      protectedPaths: ['.env'],
      verifyChecklist: 'Chạy `go vet ./...` và `go test ./...` trước khi gộp nhánh.',
      reason: 'Phát hiện go.mod → phân bổ go vet & go test.'
    };
  }

  return base;
}
