import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR } from './config.mjs';
import { findGitBinary, verifyRepoJsSyntax } from './updater.mjs';
import { checkPathAllowed, auditStagedChanges } from './secret-guard.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { assertPathWithinRealRoot } from './files.mjs';

const execFileAsync = promisify(execFile);

const MAX_MIRROR_FILE_BYTES = 2 * 1024 * 1024; // 2 MB cap per file
const WATCH_IGNORE_RE = /(^|[\\/])(\.git|data|node_modules|target|\.gradle|build|jniLibs|dist|\.cloudflared)([\\/]|$)/i;

// Directories completely excluded from mirroring from live runtime folder -> TunLink-GitHub
const SKIP_DIR_NAMES = new Set([
  '.git',
  'data',
  'node_modules',
  '.cloudflared',
  'target',
  '.gradle',
  'build',
  'jniLibs',
  'dist',
  '.idea',
  '.vscode',
  '.cxx'
]);

const PRE_COMMIT_HOOK = `#!/bin/sh
# TunLink Secret Guard — NEVER commit account data, tokens, passwords, or private keys!
node src/secret-guard.mjs
exit $?
`;

function parseSemver(ver) {
  const m = String(ver || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function bumpPatchSemver(ver) {
  const [maj, min, pat] = parseSemver(ver);
  if (maj === 0 && min === 0 && pat === 0) return '5.1.1';
  return `${maj}.${min}.${pat + 1}`;
}

function maxSemver(a, b) {
  return compareSemver(a, b) >= 0 ? a : b;
}

function readDirAppVersion(rootDir) {
  let pkgVer = '0.0.0';
  let srvVer = '0.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    if (pkg?.version) pkgVer = String(pkg.version).trim();
  } catch {}
  try {
    const srv = fs.readFileSync(path.join(rootDir, 'src', 'server.mjs'), 'utf8');
    const m = srv.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
    if (m) srvVer = m[1].trim();
  } catch {}
  return maxSemver(pkgVer, srvVer);
}

async function readGitHeadVersion(gitBin, publishDir) {
  let pkgVer = '0.0.0';
  let srvVer = '0.0.0';
  try {
    const r = await runGit(gitBin, ['show', 'HEAD:package.json'], publishDir);
    const pkg = JSON.parse(r.stdout);
    if (pkg?.version) pkgVer = String(pkg.version).trim();
  } catch {}
  try {
    const r = await runGit(gitBin, ['show', 'HEAD:src/server.mjs'], publishDir);
    const m = r.stdout.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
    if (m) srvVer = m[1].trim();
  } catch {}
  return maxSemver(pkgVer, srvVer);
}

function writeVersionToDir(rootDir, nextVer) {
  const touched = [];
  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.version !== nextVer) {
        pkg.version = nextVer;
        fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
        touched.push('package.json');
      }
    } catch {}
  }
  const srvPath = path.join(rootDir, 'src', 'server.mjs');
  if (fs.existsSync(srvPath)) {
    try {
      const raw = fs.readFileSync(srvPath, 'utf8');
      const upd = raw.replace(/(const|let)(\s+APP_VERSION\s*=\s*)'[^']+';/, `$1$2'${nextVer}';`);
      if (upd !== raw) {
        fs.writeFileSync(srvPath, upd, 'utf8');
        touched.push('src/server.mjs');
      }
    } catch {}
  }
  const htmlPath = path.join(rootDir, 'public', 'index.html');
  if (fs.existsSync(htmlPath)) {
    try {
      const raw = fs.readFileSync(htmlPath, 'utf8');
      const upd = raw
        .replace(/(<span id="login-version" class="badge-ver">)v[^<]+(<\/span>)/, `$1v${nextVer}$2`)
        .replace(/(<span id="badge-version" class="badge-ver">)v[^<]+(<\/span>)/, `$1v${nextVer}$2`);
      if (upd !== raw) {
        fs.writeFileSync(htmlPath, upd, 'utf8');
        touched.push('public/index.html');
      }
    } catch {}
  }
  for (const readmeName of ['README.md', 'README.vi.md']) {
    const readmePath = path.join(rootDir, readmeName);
    if (fs.existsSync(readmePath)) {
      try {
        const raw = fs.readFileSync(readmePath, 'utf8');
        const upd = raw.replace(/^(#\s+(?:⚡\s+)?TunLink\s+v)[0-9]+\.[0-9]+(?:\.[0-9]+)?/m, `$1${nextVer}`);
        if (upd !== raw) {
          fs.writeFileSync(readmePath, upd, 'utf8');
          touched.push(readmeName);
        }
      } catch {}
    }
  }
  return touched;
}

function findSiblingGcm(gitBin) {
  if (!gitBin || gitBin === 'git') return null;
  const gitRoot = path.resolve(path.dirname(gitBin), '..');
  const candidates = [
    path.join(gitRoot, 'mingw64', 'bin', 'git-credential-manager.exe'),
    path.join(gitRoot, 'mingw64', 'libexec', 'git-core', 'git-credential-manager.exe'),
    path.join(gitRoot, 'bin', 'git-credential-manager.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c.replace(/\\/g, '/');
  }
  return null;
}

async function runGit(gitBin, args, cwd, timeoutMs = 45000, { trim = true, network = false } = {}) {
  const gitDir = gitBin && gitBin !== 'git' ? path.dirname(gitBin) : '';
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const curPath = process.env[pathKey] || '';
  const mergedPath = gitDir && !curPath.toLowerCase().includes(gitDir.toLowerCase())
    ? `${gitDir}${path.delimiter}${curPath}`
    : curPath;

  let finalArgs = args;
  if (network) {
    const gcm = findSiblingGcm(gitBin);
    // Clear inherited system `helper-selector` which hangs non-interactively
    finalArgs = gcm
      ? ['-c', 'credential.helper=', '-c', `credential.helper=${gcm}`, ...args]
      : ['-c', 'credential.helper=', '-c', 'credential.helper=manager', ...args];
  }

  const { stdout, stderr } = await execFileAsync(gitBin, finalArgs, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      [pathKey]: mergedPath,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never'
    }
  });
  return {
    stdout: trim ? (stdout || '').trim() : (stdout || ''),
    stderr: (stderr || '').trim()
  };
}

/**
 * Walk live runtime source dir (`TunLink`) and collect ONLY clean, allowed source files.
 * Strictly skips `data/`, `.git/`, secrets, configs, history, build artifacts, and >2MB binaries.
 */
function collectCleanSourceFiles(srcRoot) {
  const cleanFiles = new Map(); // relPosix -> fullPath
  const skippedBlocked = [];

  function walk(absDir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const name = ent.name;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const full = path.join(absDir, name);

      if (ent.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name)) continue;
        // Double-check directory path with secret guard
        if (!checkPathAllowed(`${rel}/`).allowed) continue;
        walk(full, rel);
        continue;
      }

      if (!ent.isFile()) continue;

      const check = checkPathAllowed(rel);
      if (!check.allowed) {
        skippedBlocked.push(check.reason);
        continue;
      }

      try {
        const st = fs.statSync(full);
        if (st.size > MAX_MIRROR_FILE_BYTES) {
          skippedBlocked.push(`${rel}: vượt quá giới hạn 2 MB`);
          continue;
        }
      } catch {
        continue;
      }

      cleanFiles.set(rel, full);
    }
  }

  walk(srcRoot, '');
  return { cleanFiles, skippedBlocked };
}

/**
 * Mirror clean files from `srcRoot` (live TunLink) -> `publishRoot` (clean TunLink-GitHub).
 * - Copies only new or byte-changed clean files.
 * - Deletes any stale or forbidden file inside `publishRoot` (never touches `.git/`).
 * - Guarantees `publishRoot/data/` NEVER exists.
 */
function mirrorCleanSourceToPublishRepo(srcRoot, publishRoot) {
  const { cleanFiles, skippedBlocked } = collectCleanSourceFiles(srcRoot);
  const copied = [];
  const deleted = [];

  // 1. Copy new / modified clean files into publishRoot
  for (const [rel, srcFull] of cleanFiles.entries()) {
    const dstFull = assertPathWithinRealRoot(
      publishRoot,
      path.join(publishRoot, ...rel.split('/')),
      `Publish target escapes repo root: ${rel}`
    );
    const srcBuf = fs.readFileSync(srcFull);

    let identical = false;
    if (fs.existsSync(dstFull)) {
      try {
        const dstStat = fs.statSync(dstFull);
        if (dstStat.isFile() && dstStat.size === srcBuf.length) {
          const dstBuf = fs.readFileSync(dstFull);
          if (Buffer.compare(srcBuf, dstBuf) === 0) {
            identical = true;
          }
        }
      } catch {}
    }

    if (!identical) {
      fs.mkdirSync(path.dirname(dstFull), { recursive: true });
      atomicWriteFileSync(dstFull, srcBuf);
      copied.push(rel);
    }
  }

  // 2. Remove stale or forbidden files from publishRoot (never touch .git/)
  function prunePublish(absDir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      const name = ent.name;
      if (!relPrefix && name === '.git') continue;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const full = path.join(absDir, name);

      if (ent.isDirectory()) {
        // Hard-remove any accidental `data/` or skipped dir inside publish repo
        if (SKIP_DIR_NAMES.has(name)) {
          fs.rmSync(full, { recursive: true, force: true });
          deleted.push(`${rel}/`);
          continue;
        }
        prunePublish(full, rel);
        try {
          if (fs.readdirSync(full).length === 0) {
            fs.rmdirSync(full);
          }
        } catch {}
        continue;
      }

      if (!cleanFiles.has(rel)) {
        try {
          fs.unlinkSync(full);
          deleted.push(rel);
        } catch {}
      }
    }
  }

  prunePublish(publishRoot, '');

  return {
    totalCleanFiles: cleanFiles.size,
    copied,
    deleted,
    skippedBlocked
  };
}

function ensurePublishPreCommitHook(publishRoot) {
  try {
    const hookDir = path.join(publishRoot, '.git', 'hooks');
    if (!fs.existsSync(hookDir)) fs.mkdirSync(hookDir, { recursive: true });
    const hookPath = path.join(hookDir, 'pre-commit');
    if (!fs.existsSync(hookPath) || !fs.readFileSync(hookPath, 'utf8').includes('secret-guard.mjs')) {
      fs.writeFileSync(hookPath, PRE_COMMIT_HOOK, { encoding: 'utf8', mode: 0o755 });
    }
  } catch {}
}

export class AutoPushManager {
  constructor({ getConfig, isBusy, repoDir = ROOT_DIR, onVersionBump = null }) {
    this.getConfig = getConfig;
    this.isBusy = isBusy;
    this.onVersionBump = onVersionBump;
    this.sourceDir = path.resolve(repoDir);
    this.watchers = [];
    this.debounceTimer = null;
    this.sweepTimer = null;
    this.running = false;
    this.pendingRescan = false;
    this.suppressWatchUntil = 0;
    this.state = {
      enabled: false,
      status: 'idle', // idle | pending | pushing | pushed | up-to-date | blocked-secret | needs-auth | error | disabled
      branch: 'main',
      sourceDir: this.sourceDir,
      publishDir: null,
      publishName: null,
      needsAuth: false,
      lastPushedAt: null,
      lastSyncedAt: null,
      lastCommit: null,
      lastMessage: null,
      lastError: null,
      blockedViolations: [],
      pendingFiles: 0,
      mirroredCopied: 0,
      mirroredDeleted: 0
    };
  }

  resolvePublishDir() {
    const cfg = this.getConfig() || {};
    const candidates = [];
    if (cfg.autoPushRepoDir && String(cfg.autoPushRepoDir).trim()) {
      candidates.push(path.resolve(String(cfg.autoPushRepoDir).trim()));
    }
    const baseName = path.basename(this.sourceDir);
    candidates.push(path.resolve(this.sourceDir, '..', `${baseName}-GitHub`));
    candidates.push(path.resolve(this.sourceDir, '..', 'TunLink-GitHub'));

    for (const dir of candidates) {
      if (path.resolve(dir).toLowerCase() === this.sourceDir.toLowerCase()) continue;
      if (fs.existsSync(path.join(dir, '.git'))) {
        return dir;
      }
    }
    return null;
  }

  getState() {
    const cfg = this.getConfig() || {};
    const publishDir = this.resolvePublishDir();
    return {
      ...this.state,
      enabled: Boolean(cfg.autoPush),
      debounceSec: Math.max(5, Number(cfg.autoPushDebounceSec) || 25),
      sourceDir: this.sourceDir,
      publishDir,
      publishName: publishDir ? path.basename(publishDir) : null
    };
  }

  start() {
    this.stop();
    const cfg = this.getConfig() || {};
    this.state.enabled = Boolean(cfg.autoPush);
    const publishDir = this.resolvePublishDir();
    this.state.publishDir = publishDir;
    this.state.publishName = publishDir ? path.basename(publishDir) : null;

    // Watch live source folder (`TunLink`) for code edits, skipping `data/` and build folders
    const watchTargets = [
      { dir: this.sourceDir, recursive: false },
      { dir: path.join(this.sourceDir, 'src'), recursive: true },
      { dir: path.join(this.sourceDir, 'public'), recursive: true },
      { dir: path.join(this.sourceDir, '.github'), recursive: true },
      { dir: path.join(this.sourceDir, 'mobile'), recursive: false },
      { dir: path.join(this.sourceDir, 'mobile', 'rust', 'src'), recursive: true },
      { dir: path.join(this.sourceDir, 'mobile', 'android', 'app', 'src', 'main'), recursive: true }
    ];

    for (const target of watchTargets) {
      if (!fs.existsSync(target.dir)) continue;
      try {
        const w = fs.watch(target.dir, { recursive: target.recursive }, (_evt, filename) => {
          if (!this.getConfig().autoPush) return;
          if (Date.now() < this.suppressWatchUntil) return;
          const rel = filename ? path.relative(this.sourceDir, path.join(target.dir, String(filename))) : '';
          if (rel && WATCH_IGNORE_RE.test(rel)) return;
          if (rel && !checkPathAllowed(rel).allowed) return;
          this.schedulePush();
        });
        w.on('error', () => {});
        this.watchers.push(w);
      } catch {
        // Periodic sweep below serves as fallback
      }
    }

    // Periodic safety sweep every 3 minutes
    this.sweepTimer = setInterval(() => {
      if (this.getConfig().autoPush && !this.running) {
        this.pushNow({ trigger: 'sweep' }).catch(() => {});
      }
    }, 3 * 60 * 1000);

    // Initial sync check 20s after startup if autoPush is enabled
    if (cfg.autoPush) {
      setTimeout(() => {
        if (this.getConfig().autoPush && !this.running) {
          this.pushNow({ trigger: 'startup' }).catch(() => {});
        }
      }, 20000);
    }
  }

  stop() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.debounceTimer = null;
    this.sweepTimer = null;
    for (const w of this.watchers) {
      try { w.close(); } catch {}
    }
    this.watchers = [];
  }

  schedulePush() {
    if (!this.getConfig().autoPush) return;
    const delayMs = Math.max(5, Number(this.getConfig().autoPushDebounceSec) || 25) * 1000;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.state.status = 'pending';
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.pushNow({ trigger: 'watch' }).catch(() => {});
    }, delayMs);
  }

  async pushNow({ trigger = 'manual', customMessage = '' } = {}) {
    if (this.running) {
      this.pendingRescan = true;
      return { ok: true, queued: true, state: this.getState() };
    }
    if (trigger !== 'manual' && this.isBusy && this.isBusy()) {
      this.schedulePush();
      return { ok: true, deferred: true, state: this.getState() };
    }

    this.running = true;
    this.pendingRescan = false;
    this.state.lastError = null;
    this.state.blockedViolations = [];
    this.state.needsAuth = false;

    try {
      const gitBin = await findGitBinary();
      if (!gitBin) {
        this.state.status = 'error';
        this.state.lastError = 'Không tìm thấy Git trên máy.';
        return { ok: false, error: this.state.lastError, state: this.getState() };
      }

      // STRICT 2-FOLDER SEPARATION: Always publish from clean mirror repo (`TunLink-GitHub`), NEVER from live `TunLink`!
      const publishDir = this.resolvePublishDir();
      this.state.publishDir = publishDir;
      this.state.publishName = publishDir ? path.basename(publishDir) : null;

      if (!publishDir) {
        this.state.status = 'disabled';
        this.state.lastError = 'Không tìm thấy thư mục publish sạch (TunLink-GitHub). Không bao giờ push trực tiếp từ thư mục đang chạy!';
        return { ok: false, error: this.state.lastError, state: this.getState() };
      }

      if (path.resolve(publishDir).toLowerCase() === this.sourceDir.toLowerCase()) {
        this.state.status = 'disabled';
        this.state.lastError = 'Bị chặn: Thư mục publish trùng với thư mục runtime đang chạy!';
        return { ok: false, error: this.state.lastError, state: this.getState() };
      }

      // Verify publishDir isn't push-disabled
      try {
        const pushUrl = await runGit(gitBin, ['remote', 'get-url', '--push', 'origin'], publishDir);
        if (/PUSH_DISABLED/i.test(pushUrl.stdout || '')) {
          this.state.status = 'disabled';
          this.state.lastError = `Thư mục ${path.basename(publishDir)} đang khóa pushurl.`;
          return { ok: false, error: this.state.lastError, state: this.getState() };
        }
      } catch {}

      this.state.status = 'pushing';

      // STEP 1: Mirror ONLY clean source files from `TunLink` -> `TunLink-GitHub`
      const mirror = mirrorCleanSourceToPublishRepo(this.sourceDir, publishDir);
      this.state.mirroredCopied = mirror.copied.length;
      this.state.mirroredDeleted = mirror.deleted.length;
      this.state.lastSyncedAt = new Date().toISOString();

      // Ensure pre-commit secret guard hook is installed inside `TunLink-GitHub`
      ensurePublishPreCommitHook(publishDir);

      const branchRes = await runGit(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], publishDir);
      const branch = branchRes.stdout || 'main';
      this.state.branch = branch;

      // STEP 2: Inspect git status inside clean `TunLink-GitHub` (preserve leading space!)
      const statusRes = await runGit(gitBin, ['status', '--porcelain', '-uall'], publishDir, 45000, { trim: false });
      const changedLines = statusRes.stdout
        .split(/\r?\n/)
        .map((l) => l.replace(/\r$/, ''))
        .filter((l) => l.length > 3);

      const safePathsToStage = [];
      const skippedBlocked = [...mirror.skippedBlocked];

      for (const line of changedLines) {
        let rawPath = line.slice(3).trim();
        if (rawPath.includes(' -> ')) rawPath = rawPath.split(' -> ').pop().trim();
        if (rawPath.startsWith('"') && rawPath.endsWith('"')) {
          rawPath = rawPath.slice(1, -1);
        }
        const check = checkPathAllowed(rawPath);
        if (!check.allowed) {
          skippedBlocked.push(check.reason);
          continue;
        }
        safePathsToStage.push(rawPath);
      }

      // Check if TunLink-GitHub HEAD is already ahead of origin/main
      let aheadCount = 0;
      try {
        const aheadRes = await runGit(gitBin, ['rev-list', '--count', `origin/${branch}..HEAD`], publishDir);
        aheadCount = Number(aheadRes.stdout) || 0;
      } catch {}

      if (safePathsToStage.length === 0 && aheadCount === 0) {
        this.state.status = 'up-to-date';
        this.state.pendingFiles = 0;
        const headRes = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], publishDir).catch(() => ({ stdout: '' }));
        if (headRes.stdout) this.state.lastCommit = headRes.stdout;
        return {
          ok: true,
          pushed: false,
          publishDir,
          message: `Không có thay đổi mã nguồn mới (${path.basename(publishDir)} đã khớp GitHub).`,
          state: this.getState()
        };
      }

      this.state.pendingFiles = safePathsToStage.length;

      // STEP 2.5: Auto-bump patch version (e.g. 5.1.0 -> 5.1.1) whenever new updates are pushed without a manual version bump!
      let releaseVersion = readDirAppVersion(this.sourceDir);
      if (safePathsToStage.length > 0) {
        const headVersion = await readGitHeadVersion(gitBin, publishDir);
        if (compareSemver(releaseVersion, headVersion) <= 0) {
          releaseVersion = bumpPatchSemver(maxSemver(releaseVersion, headVersion));
          this.suppressWatchUntil = Date.now() + 4000;
          const bumpedFiles = writeVersionToDir(this.sourceDir, releaseVersion);
          writeVersionToDir(publishDir, releaseVersion);
          for (const bf of bumpedFiles) {
            if (!safePathsToStage.includes(bf) && checkPathAllowed(bf).allowed) {
              safePathsToStage.push(bf);
            }
          }
          try { this.onVersionBump?.(releaseVersion); } catch {}
          console.log(`[TunLink Auto-Push] 🏷️ Tự tăng phiên bản lên v${releaseVersion} trước khi push GitHub.`);
        }
      }

      // STEP 3: Stage ONLY verified safe paths inside `TunLink-GitHub`
      if (safePathsToStage.length > 0) {
        await runGit(gitBin, ['reset', 'HEAD', '--quiet'], publishDir).catch(() => {});
        const batchSize = 40;
        for (let i = 0; i < safePathsToStage.length; i += batchSize) {
          const chunk = safePathsToStage.slice(i, i + batchSize);
          await runGit(gitBin, ['add', '--', ...chunk], publishDir);
        }

        // LAYER 2 SECURITY AUDIT: Full path + size + content secret scan on staged diff inside `TunLink-GitHub`!
        const audit = await auditStagedChanges(publishDir, gitBin);
        if (!audit.ok) {
          await runGit(gitBin, ['reset', 'HEAD', '--quiet'], publishDir).catch(() => {});
          this.state.status = 'blocked-secret';
          this.state.blockedViolations = audit.violations;
          this.state.lastError = `🛡️ ĐÃ CHẶN AUTO-PUSH vì phát hiện dữ liệu nhạy cảm: ${audit.violations[0]}`;
          console.error('[TunLink Auto-Push]', this.state.lastError);
          return {
            ok: false,
            blocked: true,
            violations: audit.violations,
            error: this.state.lastError,
            state: this.getState()
          };
        }

        // LAYER 3 SYNTAX GUARD: Never push broken JS/MJS syntax to GitHub!
        const syn = await verifyRepoJsSyntax(publishDir);
        if (!syn.ok) {
          await runGit(gitBin, ['reset', 'HEAD', '--quiet'], publishDir).catch(() => {});
          this.state.status = 'blocked-syntax';
          this.state.lastError = `🛡️ ĐÃ CHẶN AUTO-PUSH vì phát hiện lỗi cú pháp JS/MJS trong ${syn.file}: ${syn.error}`;
          console.error('[TunLink Auto-Push]', this.state.lastError);
          return {
            ok: false,
            blocked: true,
            error: this.state.lastError,
            state: this.getState()
          };
        }

        // Also check deletions staged (diff --cached --name-only without filter)
        const anyStagedRes = await runGit(gitBin, ['diff', '--cached', '--name-only'], publishDir);
        const allStaged = anyStagedRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

        if (allStaged.length > 0) {
          const preview = allStaged.slice(0, 3).join(', ');
          const extra = allStaged.length > 3 ? ` (+${allStaged.length - 3} files)` : '';
          const verTag = releaseVersion && releaseVersion !== '0.0.0' ? `v${releaseVersion}` : 'auto-sync';
          const msg = (customMessage && customMessage.trim()) || `release(${verTag}): update ${preview}${extra}`;
          await runGit(gitBin, ['commit', '-m', msg], publishDir, 30000);
          this.state.lastMessage = msg;
        }
      }

      // STEP 4: Fetch & rebase cleanly if remote moved ahead, then PUSH from `TunLink-GitHub`!
      await runGit(gitBin, ['fetch', 'origin', branch, '--quiet'], publishDir, 30000, { network: true });
      const behindRes = await runGit(gitBin, ['rev-list', '--count', `HEAD..origin/${branch}`], publishDir);
      if ((Number(behindRes.stdout) || 0) > 0) {
        await runGit(gitBin, ['pull', '--rebase', '--autostash', 'origin', branch], publishDir, 45000, { network: true });
      }

      await runGit(gitBin, ['push', 'origin', branch], publishDir, 60000, { network: true });

      const headRes = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], publishDir);
      this.state.lastCommit = headRes.stdout;
      this.state.lastPushedAt = new Date().toISOString();
      this.state.pendingFiles = 0;
      this.state.status = 'pushed';
      this.state.needsAuth = false;
      this.state.lastError = null;

      const summary = `🚀 Đã copy sang ${path.basename(publishDir)} & push lên GitHub (${headRes.stdout})`;
      console.log(`[TunLink Auto-Push] ${summary} (trigger=${trigger}, copied=${mirror.copied.length}, deleted=${mirror.deleted.length})`);
      return {
        ok: true,
        pushed: true,
        commit: headRes.stdout,
        publishDir,
        copied: mirror.copied.length,
        deleted: mirror.deleted.length,
        message: summary,
        skippedBlocked,
        state: this.getState()
      };
    } catch (err) {
      const rawErr = (err.stderr || err.message || 'Lỗi tự động push GitHub').trim();
      const isAuthErr = /Cannot prompt|interactivity has been disabled|could not read Username|Authentication failed|Permission denied|403/i.test(rawErr);
      if (isAuthErr) {
        this.state.status = 'needs-auth';
        this.state.needsAuth = true;
        this.state.lastError = 'Đã copy & commit sạch sang TunLink-GitHub, cần chạy Setup-GitHub-Login.bat 1 lần để đăng nhập GitHub.';
      } else {
        this.state.status = 'error';
        this.state.lastError = rawErr.slice(0, 280);
      }
      console.error('[TunLink Auto-Push] Error:', this.state.lastError);
      return {
        ok: false,
        needsAuth: isAuthErr,
        error: this.state.lastError,
        state: this.getState()
      };
    } finally {
      this.running = false;
      if (this.pendingRescan && this.getConfig().autoPush) {
        this.pendingRescan = false;
        this.schedulePush();
      }
    }
  }
}
