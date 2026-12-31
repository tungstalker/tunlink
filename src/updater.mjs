import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR, DATA_DIR } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  DEFAULT_BUSY_GRACE_MS,
  shouldSyncMacDesktopBundle,
  evaluateBusyUpdateDeferral,
  isTransientGitNetworkError
} from './update-busy-guard.mjs';
import {
  stageHostUpdateBundle,
  getHostUpdateManifest,
  getHostInstallersCatalog,
  syncHostInstallersFromGitHub,
  getUpdateCacheDir,
  writeUpdateTransaction,
  recordSystemIncident,
  readSystemIncident,
  dismissSystemIncident
} from './update-mirror.mjs';
import { atomicUpdateMacAppBundle } from './macos-app-updater.mjs';
import {
  runPreRestartPreflight,
  detectRestartSupervisor,
  evaluateHostFirstRolloutGate,
  readConfiguredHttpPort
} from './update-safety.mjs';
import {
  MAX_UPDATE_ATTEMPTS,
  readRecoveryPlan,
  recordKnownGoodBoot,
  recordUpdateFailureAttempt,
  resetRecoveryPlanForRetry,
  skipBlockedTargetVersion,
  isShaBlockedByRecoveryPlan
} from './update-recovery-plan.mjs';

const execFileAsync = promisify(execFile);
export const UPDATE_RESTART_CODE = 75;
export const DEFAULT_UPDATE_REPO_URL = 'https://github.com/tungstalker/tunlink.git';
export const DEFAULT_UPDATE_BRANCH = 'main';

const SAFE_GIT_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{3,63}$/;
const AUTO_GENERATED_TRACKED_FILES = new Set(['docs/USER_GUIDE.md']);

let cachedGitBin = null;

export function compareSemver(a, b) {
  const parse = (v) => String(v || '').trim().replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

const PROTECTED_ROOT_DIRS = new Set([
  'data',
  '.git',
  'node_modules',
  '.cloudflared',
  'backups',
  'cli-profiles'
]);

const PROTECTED_EXACT_NAMES = new Set([
  'tunlink.config.json',
  'tunlink.mobile.json',
  'trusted.devices.json',
  'pairing.pending.json',
  'initial-web-password.txt',
  'ai-pool.key',
  'cloud-hub.key',
  'ecosystem.key',
  'chat-bridge.key',
  'machine-admin.key',
  'vms.json',
  'watchdog.state.json',
  'self-evolve.state.json',
  'chat.messages.json',
  'swarm.jobs.json',
  'aibus.messages.json'
]);

export function isProtectedUserEntry(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return false;
  const parts = norm.split('/').filter(Boolean);
  if (parts.some((seg) => PROTECTED_ROOT_DIRS.has(seg))) return true;
  const base = parts[parts.length - 1] || '';
  if (PROTECTED_EXACT_NAMES.has(base)) return true;
  if (
    base === '.env' ||
    base.startsWith('.env.') ||
    base.endsWith('.log') ||
    base.endsWith('.bak') ||
    base.includes('.corrupt') ||
    base.endsWith('.jks') ||
    base.endsWith('.keystore') ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.secret') ||
    base.endsWith('.p12') ||
    base.endsWith('.pfx') ||
    base.endsWith('.vault.json') ||
    base.endsWith('.history.json') ||
    base.endsWith('.tlbak')
  ) {
    return true;
  }
  return false;
}

export function copyTreePreservingUserData(srcDir, dstDir, baseRel = '') {
  if (!fs.existsSync(dstDir)) {
    fs.mkdirSync(dstDir, { recursive: true });
  }
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (isProtectedUserEntry(rel)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreePreservingUserData(srcPath, dstPath, rel);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export async function extractZipArchive(zipPath, outDir) {
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  if (process.platform === 'win32') {
    const qZip = String(zipPath).replace(/'/g, "''");
    const qOut = String(outDir).replace(/'/g, "''");
    await execFileAsync(
      'powershell',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${qZip}' -DestinationPath '${qOut}' -Force`],
      { timeout: 60000, windowsHide: true }
    );
    return;
  }
  const attempts = [
    ['unzip', ['-q', '-o', zipPath, '-d', outDir]],
    ['python3', ['-m', 'zipfile', '-e', zipPath, outDir]],
    ['tar', ['-xf', zipPath, '-C', outDir]]
  ];
  let lastErr = null;
  for (const [cmd, args] of attempts) {
    try {
      await execFileAsync(cmd, args, { timeout: 60000, windowsHide: true });
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Không giải nén được gói ZIP cập nhật.');
}

export function extractVersionFromCommit(message = '', refs = '') {
  const combined = `${refs || ''} ${message || ''}`;
  const m = combined.match(/\bv?(\d+\.\d+\.\d+(?:-[a-z0-9.]+)?)\b/i);
  return m ? `v${m[1]}` : '';
}

export function isValidGitRef(ref) {
  const s = String(ref || '').trim();
  if (!SAFE_GIT_REF_RE.test(s)) return false;
  if (s.includes('..') || s.startsWith('-')) return false;
  return true;
}

export async function verifyRepoJsSyntax(repoDir) {
  const filesToCheck = [];
  const srcDir = path.join(repoDir, 'src');
  if (fs.existsSync(srcDir)) {
    try {
      for (const name of fs.readdirSync(srcDir)) {
        if (name.endsWith('.mjs') || name.endsWith('.js')) {
          filesToCheck.push({ rel: `src/${name}`, full: path.join(srcDir, name) });
        }
      }
    } catch {}
  }
  const appJs = path.join(repoDir, 'public', 'app.js');
  if (fs.existsSync(appJs)) {
    filesToCheck.push({ rel: 'public/app.js', full: appJs });
  }
  for (const item of filesToCheck) {
    try {
      await execFileAsync(process.execPath, ['--check', item.full], {
        windowsHide: true,
        timeout: 15000
      });
    } catch (err) {
      return {
        ok: false,
        file: item.rel,
        error: String(err.stderr || err.message || 'SyntaxError').trim().slice(0, 240)
      };
    }
  }
  return { ok: true, checkedCount: filesToCheck.length };
}

export async function findGitBinary() {
  if (cachedGitBin) return cachedGitBin;

  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/opt/homebrew/bin/git',
      '/usr/local/bin/git',
      '/Library/Developer/CommandLineTools/usr/bin/git',
      '/Applications/Xcode.app/Contents/Developer/usr/bin/git'
    );
    let hasCltOrXcode = false;
    try {
      await execFileAsync('xcode-select', ['-p'], { timeout: 2000, windowsHide: true });
      hasCltOrXcode = true;
    } catch {
      hasCltOrXcode = fs.existsSync('/Library/Developer/CommandLineTools/usr/bin/git')
        || fs.existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/git');
    }
    if (hasCltOrXcode) {
      candidates.push('git');
    }
  } else {
    candidates.push('git');
  }
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
      path.join(localApp, 'Programs', 'Git', 'cmd', 'git.exe')
    );
    const hermesTools = path.join(localApp, 'hermes', 'tools');
    if (fs.existsSync(hermesTools)) {
      try {
        for (const entry of fs.readdirSync(hermesTools)) {
          if (entry.toLowerCase().startsWith('git')) {
            candidates.push(path.join(hermesTools, entry, 'cmd', 'git.exe'));
          }
        }
      } catch {}
    }
    const ghDesktop = path.join(localApp, 'GitHubDesktop');
    if (fs.existsSync(ghDesktop)) {
      try {
        for (const entry of fs.readdirSync(ghDesktop)) {
          if (entry.toLowerCase().startsWith('app-')) {
            candidates.push(path.join(ghDesktop, entry, 'resources', 'app', 'git', 'cmd', 'git.exe'));
          }
        }
      } catch {}
    }
  }

  for (const bin of candidates) {
    if (bin !== 'git' && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['--version'], { timeout: 4000, windowsHide: true });
      cachedGitBin = bin;
      return bin;
    } catch {
      // try next
    }
  }
  return null;
}

function buildPlatformExecEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (process.platform === 'darwin') {
    const home = os.homedir() || '';
    const extraPaths = [
      '/opt/homebrew/bin',
      '/opt/homebrew/opt/node@20/bin',
      '/usr/local/bin',
      '/usr/local/opt/node@20/bin',
      home ? path.join(home, '.tunlink', 'node', 'bin') : '',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ].filter(Boolean);
    const curParts = String(env.PATH || '').split(':').filter(Boolean);
    for (const p of extraPaths) {
      if (!curParts.includes(p)) curParts.push(p);
    }
    env.PATH = curParts.join(':');
  }
  return env;
}

async function runGit(gitBin, args, cwd = ROOT_DIR, timeoutMs = 25000) {
  const { stdout, stderr } = await execFileAsync(gitBin, args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: buildPlatformExecEnv({
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never'
    })
  });
  return { stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
}

function parseGitHubOwnerRepo(remoteUrl) {
  const s = String(remoteUrl || '').trim();
  const m = s.match(/github\.com[:/]([^/\s]+)\/([^/\s.]+?)(?:\.git)?$/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

function resolveGitMetadataDir(repoDir) {
  const dotGit = path.join(repoDir, '.git');
  let st;
  try {
    st = fs.statSync(dotGit);
  } catch {
    return '';
  }
  if (st.isDirectory()) return dotGit;
  if (st.isFile()) {
    try {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = content.match(/^gitdir:\s*(.+)$/im);
      if (!m) return '';
      const target = path.resolve(repoDir, m[1].trim());
      if (fs.statSync(target).isDirectory()) return target;
    } catch {}
  }
  return '';
}

export function inspectGitRepoLockState(repoDir, { nowMs = Date.now(), staleLockMs = 5 * 60_000 } = {}) {
  const gitDir = resolveGitMetadataDir(repoDir);
  if (!gitDir) {
    return { blocked: false, reason: '', marker: '', staleIndexLock: false, indexLockAgeMs: 0 };
  }
  const effectiveStaleMs = Math.max(1000, Number.isFinite(Number(staleLockMs)) ? Number(staleLockMs) : 5 * 60_000);
  const inProgressMarkers = [
    'MERGE_HEAD',
    'REBASE_HEAD',
    'rebase-merge',
    'rebase-apply',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_LOG',
    'sequencer'
  ];
  for (const m of inProgressMarkers) {
    if (fs.existsSync(path.join(gitDir, m))) {
      return {
        blocked: true,
        marker: m,
        staleIndexLock: false,
        indexLockAgeMs: 0,
        reason: `Repo Git đang kẹt trạng thái "${m}" — dừng auto-update để tránh hỏng code.`
      };
    }
  }
  for (const lockName of ['index.lock', 'HEAD.lock']) {
    const lockPath = path.join(gitDir, lockName);
    let lst;
    try {
      lst = fs.statSync(lockPath);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      continue;
    }
    const rawAge = nowMs - lst.mtimeMs;
    const isFutureSkew = rawAge < -60_000;
    const ageMs = isFutureSkew ? effectiveStaleMs : Math.max(0, rawAge);
    if (isFutureSkew || ageMs >= effectiveStaleMs) {
      return {
        blocked: false,
        marker: lockName,
        lockPath,
        staleIndexLock: true,
        indexLockAgeMs: ageMs,
        reason: isFutureSkew
          ? `Phát hiện .git/${lockName} có mtime lệch tương lai (${Math.round(Math.abs(rawAge) / 1000)}s) — xem như lock cũ.`
          : `Phát hiện .git/${lockName} cũ (${Math.round(ageMs / 1000)}s) từ tiến trình Git bị ngắt.`
      };
    }
    return {
      blocked: true,
      marker: lockName,
      lockPath,
      staleIndexLock: false,
      indexLockAgeMs: ageMs,
      reason: `Repo đang có tiến trình Git chạy (.git/${lockName} mới ${Math.round(ageMs / 1000)}s).`
    };
  }
  return { blocked: false, reason: '', marker: '', staleIndexLock: false, indexLockAgeMs: 0 };
}

export class AutoUpdater {
  constructor({
    getConfig,
    saveConfig = null,
    isBusy,
    onBeforeRestart,
    repoDir = ROOT_DIR,
    dataDir = null,
    getHostUpdateSource = null,
    getTunnelSnapshot = null,
    getAppVersion = null,
    getPeerVersions = null,
    isSwarmHost = null,
    onAfterHostUpdateReady = null,
    busyGraceMs = DEFAULT_BUSY_GRACE_MS,
    isTaskStuck = null,
    onCheckpointTasksBeforeUpdate = null,
    onNotifyPeersBeforeRestart = null,
    defaultRemoteUrl = DEFAULT_UPDATE_REPO_URL,
    defaultBranch = DEFAULT_UPDATE_BRANCH,
    zipDownloadUrl = '',
    findGit = null,
    getHostRolloutStatus = null,
    isLocalDevRepo = null,
    preflightFn = null,
    detectSupervisorFn = null,
    spawnHandoffFn = null,
    exitFn = null,
    onRecoveryPlanBlocked = null
  }) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.isBusy = isBusy;
    this.onBeforeRestart = onBeforeRestart;
    this.repoDir = repoDir;
    const isCustomRepoDir = Boolean(repoDir && path.resolve(repoDir) !== path.resolve(ROOT_DIR));
    this.dataDir = dataDir || (isCustomRepoDir ? path.join(repoDir, 'data') : DATA_DIR);
    this.getHostUpdateSource = getHostUpdateSource;
    this.getTunnelSnapshot = getTunnelSnapshot;
    this.getAppVersion = getAppVersion;
    this.getPeerVersions = typeof getPeerVersions === 'function' ? getPeerVersions : null;
    this.isSwarmHost = typeof isSwarmHost === 'function' ? isSwarmHost : null;
    this.onAfterHostUpdateReady = typeof onAfterHostUpdateReady === 'function' ? onAfterHostUpdateReady : null;
    this.busyGraceMs = Math.max(50, Number(busyGraceMs) || DEFAULT_BUSY_GRACE_MS);
    this.isTaskStuck = typeof isTaskStuck === 'function' ? isTaskStuck : null;
    this.onCheckpointTasksBeforeUpdate = typeof onCheckpointTasksBeforeUpdate === 'function' ? onCheckpointTasksBeforeUpdate : null;
    this.onNotifyPeersBeforeRestart = typeof onNotifyPeersBeforeRestart === 'function' ? onNotifyPeersBeforeRestart : null;
    this.defaultRemoteUrl = String(defaultRemoteUrl || DEFAULT_UPDATE_REPO_URL).trim();
    this.defaultBranch = String(defaultBranch || DEFAULT_UPDATE_BRANCH).trim() || 'main';
    this.zipDownloadUrl = String(zipDownloadUrl || '').trim();
    this.findGit = typeof findGit === 'function' ? findGit : null;
    this.getHostRolloutStatus = typeof getHostRolloutStatus === 'function' ? getHostRolloutStatus : null;
    this.isLocalDevRepo = typeof isLocalDevRepo === 'function' ? isLocalDevRepo : null;
    this.preflightFn = typeof preflightFn === 'function' ? preflightFn : null;
    this.detectSupervisorFn = typeof detectSupervisorFn === 'function' ? detectSupervisorFn : null;
    this.spawnHandoffFn = typeof spawnHandoffFn === 'function' ? spawnHandoffFn : null;
    this.exitFn = typeof exitFn === 'function' ? exitFn : null;
    this.onRecoveryPlanBlocked = typeof onRecoveryPlanBlocked === 'function' ? onRecoveryPlanBlocked : null;
    this.timer = null;
    this.checking = false;
    this.pendingApply = false;
    this._pendingApplySince = 0;
    this._pendingStaleRestart = false;
    this._pendingHostManifest = null;
    this._pendingPeerUpdate = null;
    this._lastScheduledCheckAt = Date.now();
    this._lastPeerVersionTriggerAt = 0;
    this._peerVersionMissBackoff = { version: '', misses: 0, nextAllowedAt: 0 };
    this._retryAtMs = 0;
    this.state = {
      available: false,
      gitFound: false,
      isGitRepo: false,
      branch: this.defaultBranch,
      detached: false,
      currentCommit: null,
      remoteCommit: null,
      remoteVersion: null,
      behindCount: 0,
      latestMessage: null,
      remoteUrl: null,
      updateSource: 'github',
      hostSourceName: null,
      hostMirror: getHostUpdateManifest(this.dataDir),
      hostAheadUnpushed: null,
      hostGateBlocked: null,
      consecutiveFailures: 0,
      cooldownUntil: null,
      status: 'idle', // idle | checking | up-to-date | update-available | updating | rolling-back | restarting | dirty | unsupported | error
      lastCheckedAt: null,
      lastError: null
    };
    this._consecutiveApplyFailures = 0;
    this._applyCooldownUntilMs = 0;
    this._lastFailureReason = '';
  }

  _recordApplyFailure(reason = '', { baseCooldownMs = 120_000, maxCooldownMs = 30 * 60 * 1000 } = {}) {
    const cleanReason = String(reason || 'Lỗi cập nhật không xác định').slice(0, 220);
    this._consecutiveApplyFailures = (this._consecutiveApplyFailures || 0) + 1;
    const delayMs = Math.min(maxCooldownMs, baseCooldownMs * Math.pow(2, Math.min(this._consecutiveApplyFailures - 1, 4)));
    this._applyCooldownUntilMs = Date.now() + delayMs;
    this._lastFailureReason = cleanReason;
    this.state.consecutiveFailures = this._consecutiveApplyFailures;
    this.state.cooldownUntil = new Date(this._applyCooldownUntilMs).toISOString();
    const waitMin = Math.max(1, Math.round(delayMs / 60_000));
    this.state.lastError = `${cleanReason} (tạm lùi thử lại sau ~${waitMin} phút, lần lỗi #${this._consecutiveApplyFailures})`;
    console.warn(`[TunLink Updater] ⏳ Dừng lặp cập nhật: ${this.state.lastError}`);
    return { delayMs, cooldownUntil: this._applyCooldownUntilMs };
  }

  _resetApplyFailures() {
    this._consecutiveApplyFailures = 0;
    this._applyCooldownUntilMs = 0;
    this._lastFailureReason = '';
    this.state.consecutiveFailures = 0;
    this.state.cooldownUntil = null;
  }

  async _findGit() {
    if (this.findGit) return await this.findGit();
    return await findGitBinary();
  }

  _readLocalPackageVersion() {
    try {
      const pkgPath = path.join(this.repoDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg?.version) return String(pkg.version).trim();
      }
    } catch {}
    return typeof this.getAppVersion === 'function' ? String(this.getAppVersion() || '').trim() : '';
  }

  _getNonGitStatePath() {
    return path.join(this.dataDir || DATA_DIR, 'non-git-update-state.json');
  }

  _readNonGitState() {
    try {
      const p = this._getNonGitStatePath();
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8')) || {};
      }
    } catch {}
    return {};
  }

  _writeNonGitState(stateObj) {
    try {
      atomicWriteFileSync(this._getNonGitStatePath(), JSON.stringify(stateObj, null, 2), 'utf8');
    } catch {}
  }

  _getZipDownloadUrl(branch = this.defaultBranch) {
    if (this.zipDownloadUrl) return this.zipDownloadUrl;
    const gh = parseGitHubOwnerRepo(this.defaultRemoteUrl || DEFAULT_UPDATE_REPO_URL);
    if (!gh) return '';
    return `https://github.com/${gh.owner}/${gh.repo}/archive/refs/heads/${encodeURIComponent(branch)}.zip`;
  }

  async _fetchRemoteNonGitMeta(branch = this.defaultBranch) {
    const gh = parseGitHubOwnerRepo(this.defaultRemoteUrl || DEFAULT_UPDATE_REPO_URL);
    if (!gh) return { remoteVersion: '', remoteSha: '' };
    let remoteVersion = '';
    let remoteSha = '';
    try {
      const rPkg = await fetch(
        `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${encodeURIComponent(branch)}/package.json`,
        { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'TunLink-Updater' } }
      );
      if (rPkg.ok) {
        const pkg = await rPkg.json().catch(() => null);
        if (pkg?.version) remoteVersion = String(pkg.version).trim();
      }
    } catch {}
    try {
      const rSha = await fetch(
        `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits/${encodeURIComponent(branch)}`,
        {
          signal: AbortSignal.timeout(5000),
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-Updater' }
        }
      );
      if (rSha.ok) {
        const commit = await rSha.json().catch(() => null);
        if (commit?.sha) remoteSha = String(commit.sha).trim();
      }
    } catch {}
    return { remoteVersion, remoteSha };
  }

  _getUpdateSourcePreference() {
    const raw = String(this.getConfig()?.updateSourcePreference || 'auto').trim().toLowerCase();
    return raw === 'host' || raw === 'github' ? raw : 'auto';
  }

  getState() {
    const cfg = this.getConfig() || {};
    // A pin only means something while we still run the pinned commit. After an
    // out-of-band update (git pull + restart) the old pin stays in config and made
    // the UI claim "running rollback v5.21.2" while actually on v5.23.1.
    const headCommit = String(this.state.currentCommit || '').trim();
    const rawPin = cfg.pinnedVersion || null;
    const pinSha = String(rawPin?.sha || rawPin?.commit || '').trim();
    const pinMatchesHead = !rawPin || !headCommit || !pinSha
      || headCommit.startsWith(pinSha) || pinSha.startsWith(headCommit);
    return {
      ...this.state,
      hostMirror: this.state.hostMirror || getHostUpdateManifest(this.dataDir),
      hostInstallers: this.state.hostInstallers || getHostInstallersCatalog({ repoDir: this.repoDir }),
      lastIncident: readSystemIncident(this.dataDir),
      recoveryPlan: readRecoveryPlan(this.dataDir),
      autoUpdate: cfg.autoUpdate !== false,
      updateSourcePreference: this._getUpdateSourcePreference(),
      intervalMin: Number(cfg.autoUpdateIntervalMin) || 10,
      pinnedVersion: pinMatchesHead ? rawPin : null,
      stalePinnedVersion: pinMatchesHead ? null : rawPin,
      supervised: process.env.TUNLINK_SUPERVISED === '1'
    };
  }

  async stageLocalCache({ syncInstallers = true } = {}) {
    const gitBin = await this._findGit();
    if (!gitBin) {
      return { ok: false, available: false, error: 'Không tìm thấy Git.' };
    }
    const branch = this.defaultBranch || 'main';
    let hasOriginRef = false;
    try {
      await runGit(gitBin, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], this.repoDir, 5000);
      hasOriginRef = true;
    } catch {}
    if (hasOriginRef) {
      try {
        await runGit(gitBin, ['merge-base', '--is-ancestor', 'HEAD', `origin/${branch}`], this.repoDir, 5000);
      } catch {
        return {
          ok: false,
          skippedUnpushedHead: true,
          reason: `HEAD chưa được đẩy lên origin/${branch} — bỏ qua stage host-manifest để tránh lệch commit cụm Swarm.`
        };
      }
    }
    const ver = typeof this.getAppVersion === 'function' ? (this.getAppVersion() || '') : '';
    const res = await stageHostUpdateBundle({
      repoDir: this.repoDir,
      dataDir: this.dataDir,
      gitBin,
      version: ver
    });
    if (res?.ok && res?.available) {
      this.state.hostMirror = res;
    }
    if (syncInstallers !== false && process.env.TUNLINK_DISABLE_INSTALLER_SYNC !== '1') {
      const installers = await syncHostInstallersFromGitHub({ repoDir: this.repoDir }).catch((err) => ({
        ok: false,
        errors: [err?.message || 'Sync error'],
        catalog: getHostInstallersCatalog({ repoDir: this.repoDir })
      }));
      if (installers?.catalog) {
        this.state.hostInstallers = installers.catalog;
      }
      if (res && typeof res === 'object') {
        res.installers = installers;
      }
    }
    return res;
  }

  _isHostMandatoryAutoUpdate() {
    if (process.env.TUNLINK_DISABLE_AUTOUPDATE === '1') return false;
    if (this._isPublisherSourceMachine()) return false;
    const cfg = typeof this.getConfig === 'function' ? (this.getConfig() || {}) : {};
    // Do NOT force-bypass autoUpdate pause when Host is explicitly pinned after a rollback incident
    if (cfg.pinnedVersion?.sha) return false;
    const incident = readSystemIncident(this.dataDir);
    if (incident && !incident.dismissed && incident.blockedFailedSha) return false;
    const recoveryPlan = readRecoveryPlan(this.dataDir);
    if (recoveryPlan?.activeFailure?.blocked) return false;
    try {
      return Boolean(this.isSwarmHost?.());
    } catch {
      return false;
    }
  }

  start() {
    // Initial check shortly after startup (12s delay so startup stays fast)
    setTimeout(() => {
      const hostMandatory = this._isHostMandatoryAutoUpdate();
      if (this.getConfig().autoUpdate !== false || hostMandatory) {
        this.checkAndMaybeUpdate({
          trigger: hostMandatory ? 'host-startup' : 'startup',
          allowWhenAutoUpdateDisabled: hostMandatory
        }).catch(() => {});
      } else {
        this.checkForUpdates().catch(() => {});
      }
    }, 12000);

    this.scheduleLoop();
  }

  scheduleLoop() {
    if (this.timer) clearInterval(this.timer);
    // 60s wall-clock heartbeat so Linux/macOS sleep/suspend drift or transient errors self-heal promptly
    this.timer = setInterval(() => {
      if (!this.checking && (this.pendingApply || this._pendingStaleRestart || this._pendingPeerUpdate)) {
        const busy = Boolean(this.isBusy?.());
        const deferral = evaluateBusyUpdateDeferral({
          isBusy: busy,
          pendingSinceMs: this._pendingApplySince,
          graceMs: this.busyGraceMs,
          taskStuckOrLooping: busy && Boolean(this.isTaskStuck?.())
        });
        if (deferral.action === 'apply_now' || deferral.action === 'checkpoint_and_apply') {
          if (this.pendingApply) {
            this.applyUpdateNow().catch(() => {});
            return;
          }
          if (this._pendingStaleRestart) {
            this._pendingStaleRestart = false;
            this.checkAndMaybeUpdate({
              trigger: 'deferred-stale-restart',
              allowWhenAutoUpdateDisabled: true
            }).catch(() => {});
            return;
          }
          if (this._pendingPeerUpdate) {
            const pending = this._pendingPeerUpdate;
            this._pendingPeerUpdate = null;
            this.checkAndMaybeUpdate({
              trigger: pending.fromHost ? 'host-work-sync' : 'peer-version',
              allowWhenAutoUpdateDisabled: Boolean(pending.fromHost)
            }).catch(() => {});
            return;
          }
        }
      }
      const hostMandatory = this._isHostMandatoryAutoUpdate();
      if (this.getConfig().autoUpdate === false && !hostMandatory) return;
      if (this.getPeerVersions) {
        try {
          const peers = this.getPeerVersions() || [];
          for (const p of peers) {
            if (p?.version) {
              const out = this.notifyPeerVersion(p.version, {
                peerName: p.nodeName || p.nodeId || '',
                fromHost: Boolean(p?.isHost)
              });
              if (out?.triggered) return;
            }
          }
        } catch {}
      }
      const now = Date.now();
      const configuredIntervalMs = Math.max(1, Number(this.getConfig().autoUpdateIntervalMin) || 10) * 60 * 1000;
      const intervalMs = hostMandatory ? Math.min(configuredIntervalMs, 2 * 60 * 1000) : configuredIntervalMs;
      const dueScheduled = (now - (this._lastScheduledCheckAt || 0)) >= intervalMs;
      const dueRetry = this._retryAtMs > 0 && now >= this._retryAtMs;
      if (!dueScheduled && !dueRetry) return;
      this._lastScheduledCheckAt = now;
      this._retryAtMs = 0;
      this.checkAndMaybeUpdate({
        trigger: dueRetry ? 'retry' : (hostMandatory ? 'host-scheduled' : 'scheduled'),
        allowWhenAutoUpdateDisabled: hostMandatory
      })
        .then((res) => {
          if (res?.skippedCooldown) return;
          if (res?.state?.status === 'error' || res?.ok === false) {
            this._retryAtMs = Math.max(this._applyCooldownUntilMs || 0, Date.now() + 90_000);
          }
        })
        .catch(() => {
          this._retryAtMs = Math.max(this._applyCooldownUntilMs || 0, Date.now() + 90_000);
        });
    }, 60 * 1000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async _resolveBranch(gitBin) {
    let detached = false;
    let branch = this.defaultBranch || 'main';
    let ephemeralBranch = '';
    try {
      const bRes = await runGit(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], this.repoDir);
      const rawBranch = String(bRes.stdout || '').trim();
      const isEphemeralAiBranch = /^(?:ai-nightly|evolve|auto)\//i.test(rawBranch);
      if (rawBranch && rawBranch !== 'HEAD' && !isEphemeralAiBranch) {
        branch = rawBranch;
      } else {
        detached = true;
        if (isEphemeralAiBranch) ephemeralBranch = rawBranch;
        // Resolve default branch from origin/HEAD when detached or left on ephemeral AI branch
        try {
          const sym = await runGit(gitBin, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], this.repoDir);
          if (sym.stdout) branch = sym.stdout.replace(/^origin\//, '');
        } catch {
          const saved = String(this.state.branch || '').trim();
          branch = (saved && saved !== 'HEAD' && !/^(?:ai-nightly|evolve|auto)\//i.test(saved)) ? saved : (this.defaultBranch || 'main');
        }
      }
    } catch {
      branch = this.defaultBranch || 'main';
    }
    return { branch, detached, ephemeralBranch };
  }

  _isPublisherSourceMachine() {
    const cfg = typeof this.getConfig === 'function' ? (this.getConfig() || {}) : {};
    if (cfg.autoPush !== true) return false;
    const parentDir = path.dirname(this.repoDir);
    const repoName = path.basename(this.repoDir);
    const candidates = [
      cfg.autoPushDir,
      path.join(parentDir, 'TunLink-GitHub'),
      path.join(parentDir, `${repoName}-GitHub`)
    ].filter(Boolean);
    for (const dir of candidates) {
      try {
        if (path.resolve(dir).toLowerCase() === path.resolve(this.repoDir).toLowerCase()) continue;
        if (fs.existsSync(path.join(dir, '.git'))) return true;
      } catch {}
    }
    return false;
  }

  _isLocalDevMachine() {
    if (this._isPublisherSourceMachine()) return true;
    if (process.env.TUNLINK_LOCAL_DEV_REPO === '1') return true;
    const cfg = typeof this.getConfig === 'function' ? (this.getConfig() || {}) : {};
    if (cfg.ownerDevMode === true || cfg.owner_dev_mode === true || cfg.localDevRepo === true) return true;
    try {
      return Boolean(this.isLocalDevRepo?.());
    } catch {
      return false;
    }
  }

  async _readGitRefPackageVersion(gitBin, ref) {
    try {
      const res = await runGit(gitBin, ['show', `${ref}:package.json`], this.repoDir, 6000);
      const parsed = JSON.parse(res.stdout || '{}');
      return String(parsed?.version || '').trim().replace(/^v/i, '');
    } catch {
      return '';
    }
  }

  async _checkHostFirstGate({ targetVersion = '', trigger = 'auto' } = {}) {
    const isHost = (() => {
      try { return Boolean(this.isSwarmHost?.()); } catch { return false; }
    })();
    const isDev = this._isLocalDevMachine();
    if (isHost || isDev || !this.getHostRolloutStatus) {
      this.state.hostGateBlocked = null;
      return { allow: true, reason: isHost ? 'self_is_host' : (isDev ? 'local_dev_repo' : 'no_host_probe') };
    }
    let hostInfo = null;
    try {
      hostInfo = await this.getHostRolloutStatus();
    } catch (err) {
      hostInfo = { hasConfiguredHost: true, health: { ok: false, error: err?.message || 'probe_failed' } };
    }
    const currentVer = String(
      (typeof this.getAppVersion === 'function' ? this.getAppVersion() : '') ||
      this._readLocalPackageVersion() ||
      ''
    ).trim();
    const gate = evaluateHostFirstRolloutGate({
      isSwarmHost: isHost,
      isLocalDevRepo: isDev,
      hasConfiguredHost: Boolean(hostInfo?.hasConfiguredHost),
      hostHealth: hostInfo?.health || null,
      targetVersion,
      currentVersion: currentVer
    });
    if (!gate.allow) {
      this.state.hostGateBlocked = {
        ...gate,
        trigger,
        hostNodeId: hostInfo?.hostNodeId || '',
        hostName: hostInfo?.hostName || '',
        checkedAt: new Date().toISOString()
      };
    } else {
      this.state.hostGateBlocked = null;
    }
    return {
      ...gate,
      hostNodeId: hostInfo?.hostNodeId || '',
      hostName: hostInfo?.hostName || ''
    };
  }

  async _isPullOnlyRuntime(gitBin) {
    if (this._isPublisherSourceMachine()) return false;
    try {
      const pushUrlRes = await runGit(gitBin, ['remote', 'get-url', '--push', 'origin'], this.repoDir);
      return /PUSH_DISABLED/i.test(pushUrlRes.stdout || '');
    } catch {
      return false;
    }
  }

  _restoreExecPermissions() {
    if (process.platform === 'win32') return;
    const relFiles = [
      'start-tunlink.sh',
      'setup-ubuntu.sh',
      'update-tunlink.sh',
      'uninstall-tunlink.sh',
      'setup-macos.sh',
      'install-macos.sh',
      'uninstall-macos.sh',
      path.join('desktop', 'linux', 'tunlink-desktop'),
      path.join('desktop', 'linux', 'tunlink-desktop-gtk.py'),
      path.join('desktop', 'linux', 'install-ubuntu-app.sh'),
      path.join('desktop', 'build-linux.sh'),
      path.join('desktop', 'build-macos.sh')
    ];
    for (const f of relFiles) {
      const full = path.join(this.repoDir, f);
      if (fs.existsSync(full)) {
        try { fs.chmodSync(full, 0o755); } catch {}
      }
    }
  }

  async _syncDesktopAppAfterUpdate(targetVersion = '', { changedFiles = [], forceSync = false } = {}) {
    if (process.platform === 'win32') return { synced: false };
    const homeDir = os.homedir();
    if (!homeDir) return { synced: false };

    if (process.platform === 'linux') {
      try {
        const desktopEntry = path.join(homeDir, '.local', 'share', 'applications', 'tunlink.desktop');
        const debInstalled = fs.existsSync('/usr/share/applications/tunlink.desktop') || fs.existsSync('/usr/bin/tunlink-desktop');
        const installScript = path.join(this.repoDir, 'desktop', 'linux', 'install-ubuntu-app.sh');
        let shouldSyncLauncher = fs.existsSync(desktopEntry);
        if (!shouldSyncLauncher && debInstalled && fs.existsSync(installScript)) {
          try {
            await execFileAsync('python3', [
              '-c',
              'import gi; gi.require_version("Gtk","3.0"); gi.require_version("WebKit2","4.1"); from gi.repository import Gtk, WebKit2'
            ], { timeout: 5000, windowsHide: true });
            shouldSyncLauncher = true;
          } catch {}
        }
        if (shouldSyncLauncher && fs.existsSync(installScript)) {
          await execFileAsync('bash', [installScript, '--no-desktop'], {
            cwd: this.repoDir,
            timeout: 12000,
            windowsHide: true
          }).catch(() => {});
        }
      } catch {}

      try {
        const rustBin = path.join(this.repoDir, 'desktop', 'dist', 'tunlink-desktop-linux');
        if (fs.existsSync(rustBin)) {
          const pref = this._getUpdateSourcePreference();
          const hostSrc = (pref !== 'github' && typeof this.getHostUpdateSource === 'function')
            ? await this.getHostUpdateSource().catch(() => null)
            : null;
          const fetchDesktopJson = async () => {
            if (hostSrc && typeof hostSrc.fetch === 'function') {
              const hr = await hostSrc.fetch('/download/desktop-version.json', { timeoutMs: 5000 }).catch(() => null);
              if (hr && hr.ok) return { meta: await hr.json().catch(() => null), fromHost: true };
            }
            const gr = await fetch(
              'https://github.com/tungstalker/tunlink/releases/download/desktop-latest/desktop-version.json',
              { signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'TunLink-Updater' } }
            ).catch(() => null);
            if (gr && gr.ok) return { meta: await gr.json().catch(() => null), fromHost: false };
            return null;
          };
          const fetchedMeta = await fetchDesktopJson();
          if (fetchedMeta?.meta) {
            const relVer = String(fetchedMeta.meta?.version || '').trim();
            const curVer = targetVersion || this._readLocalPackageVersion();
            if (relVer && (!curVer || compareSemver(relVer, curVer) >= 0)) {
              let tarRes = null;
              if (fetchedMeta.fromHost && hostSrc && typeof hostSrc.fetch === 'function') {
                tarRes = await hostSrc.fetch('/download/TunLink-Desktop-linux-x86_64.tar.gz', { timeoutMs: 30000 }).catch(() => null);
              }
              if (!tarRes || !tarRes.ok) {
                tarRes = await fetch(
                  'https://github.com/tungstalker/tunlink/releases/download/desktop-latest/TunLink-Desktop-linux-x86_64.tar.gz',
                  { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'TunLink-Updater' } }
                ).catch(() => null);
              }
              if (tarRes && tarRes.ok) {
                const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-desk-upd-'));
                try {
                  const tarPath = path.join(tmpDir, 'desktop.tar.gz');
                  fs.writeFileSync(tarPath, Buffer.from(await tarRes.arrayBuffer()));
                  await execFileAsync('tar', ['-xzf', tarPath, '-C', tmpDir], { timeout: 15000 });
                  const newBin = path.join(tmpDir, 'tunlink-desktop', 'tunlink-desktop');
                  if (fs.existsSync(newBin) && fs.statSync(newBin).size > 100000) {
                    const tmpDst = `${rustBin}.tmp.${process.pid}`;
                    fs.copyFileSync(newBin, tmpDst);
                    fs.chmodSync(tmpDst, 0o755);
                    fs.renameSync(tmpDst, rustBin);
                    return { synced: true, platform: 'linux-bin', version: relVer };
                  }
                } finally {
                  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
                }
              }
            }
          }
        }
      } catch {}
      return { synced: true, platform: 'linux-gtk' };
    }

        if (process.platform === 'darwin') {
          try {
            const macEnv = buildPlatformExecEnv();
            const appSupportDir = path.join(homeDir, 'Library', 'Application Support', 'TunLink');
            fs.mkdirSync(appSupportDir, { recursive: true });
            fs.writeFileSync(
              path.join(appSupportDir, 'instance.json'),
              JSON.stringify({ appDir: this.repoDir }, null, 2),
              'utf8'
            );

            const candidates = ['/Applications/TunLink.app', path.join(homeDir, 'Applications', 'TunLink.app')];
            const installedApp = candidates.find((p) => fs.existsSync(path.join(p, 'Contents', 'Info.plist')));
            const bundleGate = shouldSyncMacDesktopBundle({
              changedFiles,
              appExists: Boolean(installedApp),
              forceSync
            });
            if (!bundleGate.shouldSync) {
              console.log(`[TunLink Updater] ⚡ Bỏ qua rebuild/tải TunLink.app macOS (${bundleGate.reason}) — update nhanh chỉ restart node.`);
              return { synced: false, skipped: true, reason: bundleGate.reason, platform: 'darwin' };
            }
            if (!installedApp) return { synced: false };

            let installedVer = '';
            try {
              const plist = fs.readFileSync(path.join(installedApp, 'Contents', 'Info.plist'), 'utf8');
              const m = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
              if (m) installedVer = m[1].trim();
            } catch {}

            const desiredVer = targetVersion || this._readLocalPackageVersion();
            if (installedVer && desiredVer && compareSemver(desiredVer, installedVer) <= 0) {
              return { synced: false, upToDate: true };
            }

            const reportMacRollback = (reason, stage = 'macos-app-update') => {
              this.state.lastError = reason;
              console.error(`[TunLink Updater] ↩️ macOS TunLink.app rollback (${stage}): ${reason}`);
              try {
                recordSystemIncident(this.dataDir, {
                  code: 'MACOS_APP_UPDATE_ROLLBACK',
                  severity: 'error',
                  stage,
                  message: reason,
                  targetVersion: desiredVer || installedVer
                });
              } catch {}
            };

            const skipGuiLaunch = Boolean(process.env.SSH_CONNECTION);
            let updatedBundle = null;
            let rollbackResult = null;
            const pref = this._getUpdateSourcePreference();
            const hostSrc = (pref !== 'github' && typeof this.getHostUpdateSource === 'function')
              ? await this.getHostUpdateSource().catch(() => null)
              : null;
            let fetchedMeta = null;
            if (hostSrc && typeof hostSrc.fetch === 'function') {
              const hr = await hostSrc.fetch('/download/desktop-version.json', { timeoutMs: 5000 }).catch(() => null);
              if (hr && hr.ok) fetchedMeta = { meta: await hr.json().catch(() => null), fromHost: true };
            }
            if (!fetchedMeta?.meta) {
              const metaRes = await fetch(
                'https://github.com/tungstalker/tunlink/releases/download/desktop-latest/desktop-version.json',
                { signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'TunLink-Updater' } }
              ).catch(() => null);
              if (metaRes && metaRes.ok) {
                fetchedMeta = { meta: await metaRes.json().catch(() => null), fromHost: false };
              }
            }
            if (fetchedMeta?.meta) {
              const relVer = String(fetchedMeta.meta?.version || '').trim();
              const expectedSha256 = String(fetchedMeta.meta?.artifacts?.macosZip?.sha256 || '').trim();
              if (relVer && (!installedVer || compareSemver(relVer, installedVer) > 0)) {
                let zipRes = null;
                if (fetchedMeta.fromHost && hostSrc && typeof hostSrc.fetch === 'function') {
                  zipRes = await hostSrc.fetch('/download/TunLink-Desktop-macos-universal.zip', { timeoutMs: 45000 }).catch(() => null);
                }
                if (!zipRes || !zipRes.ok) {
                  zipRes = await fetch(
                    'https://github.com/tungstalker/tunlink/releases/download/desktop-latest/TunLink-Desktop-macos-universal.zip',
                    { signal: AbortSignal.timeout(45000), headers: { 'User-Agent': 'TunLink-Updater' } }
                  ).catch(() => null);
                }
                if (zipRes && zipRes.ok) {
                  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mac-upd-'));
                  try {
                    const zipPath = path.join(tmpDir, 'TunLink-mac.zip');
                    fs.writeFileSync(zipPath, Buffer.from(await zipRes.arrayBuffer()));
                    await execFileAsync('ditto', ['-x', '-k', zipPath, tmpDir], { timeout: 20000, env: macEnv });
                    const extApp = path.join(tmpDir, 'TunLink.app');
                    if (fs.existsSync(path.join(extApp, 'Contents', 'MacOS', 'TunLink'))) {
                      const updRes = await atomicUpdateMacAppBundle({
                        srcApp: extApp,
                        dstApp: installedApp,
                        zipPath,
                        expectedSha256,
                        expectedArch: process.arch,
                        skipGuiLaunch,
                        env: macEnv
                      });
                      if (updRes.ok) {
                        updatedBundle = installedApp;
                      } else {
                        rollbackResult = updRes;
                        reportMacRollback(updRes.reason || 'Lỗi atomic update TunLink.app', updRes.stage || 'release-zip');
                      }
                    }
                  } finally {
                    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
                  }
                }
              }
            }

            if (!updatedBundle && !rollbackResult?.rolledBack) {
              const buildScript = path.join(this.repoDir, 'desktop', 'build-macos.sh');
              const builtApp = path.join(this.repoDir, 'desktop', 'dist', 'TunLink.app');
              if (fs.existsSync(buildScript)) {
                await execFileAsync('bash', [buildScript], { cwd: this.repoDir, timeout: 120000, env: macEnv }).catch(() => {});
                if (fs.existsSync(path.join(builtApp, 'Contents', 'MacOS', 'TunLink'))) {
                  const updRes = await atomicUpdateMacAppBundle({
                    srcApp: builtApp,
                    dstApp: installedApp,
                    expectedArch: process.arch,
                    skipGuiLaunch,
                    env: macEnv
                  });
                  if (updRes.ok) {
                    updatedBundle = installedApp;
                  } else {
                    rollbackResult = updRes;
                    reportMacRollback(updRes.reason || 'Lỗi atomic update TunLink.app (local build)', updRes.stage || 'local-build');
                  }
                }
              }
            }
            return {
              synced: Boolean(updatedBundle),
              platform: 'darwin',
              appPath: updatedBundle,
              ...(rollbackResult ? { rolledBack: Boolean(rollbackResult.rolledBack), error: rollbackResult.reason } : {})
            };
          } catch {}
        }
    return { synced: false };
  }

  async requestSafeRestart(reason = 'update') {
    const exit = this.exitFn || ((code) => process.exit(code));
    try {
      if (typeof this.onNotifyPeersBeforeRestart === 'function') {
        await Promise.race([
          Promise.resolve(this.onNotifyPeersBeforeRestart(this._readLocalPackageVersion())).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 2500))
        ]);
      }
    } catch {}

    let sup = { supervised: false, kind: 'none' };
    try {
      sup = await (this.detectSupervisorFn || detectRestartSupervisor)();
    } catch {
      sup = { supervised: false, kind: 'none' };
    }

    if (sup?.supervised) {
      try {
        if (typeof this.onBeforeRestart === 'function') await this.onBeforeRestart();
      } catch {}
      exit(UPDATE_RESTART_CODE);
      return { ok: true, restarted: true, mode: sup.kind || 'supervised', reason };
    }

    const launcherPath = path.join(this.repoDir, 'src', 'launcher.mjs');
    if (!fs.existsSync(launcherPath) && !this.spawnHandoffFn) {
      const msg = 'Không có supervisor (launcher/systemd) và thiếu src/launcher.mjs — hủy restart để tránh sập cổng :48788.';
      this.state.status = 'error';
      this.state.lastError = msg;
      console.error(`[TunLink Updater] 🛡️ ${msg}`);
      return { ok: false, restarted: false, refusedUnsupervised: true, error: msg };
    }

    try {
      if (typeof this.onBeforeRestart === 'function') await this.onBeforeRestart();
    } catch {}

    const httpPort = readConfiguredHttpPort(this.dataDir);
    const spawnEnv = {
      ...process.env,
      TUNLINK_HANDOFF_WAIT_PID: String(process.pid),
      TUNLINK_HANDOFF_PORT: String(httpPort)
    };
    try {
      const handoffChild = this.spawnHandoffFn
        ? await this.spawnHandoffFn({ launcherPath, repoDir: this.repoDir, env: spawnEnv, httpPort, reason })
        : spawn(process.execPath, [launcherPath], {
          cwd: this.repoDir,
          detached: true,
          stdio: 'ignore',
          env: spawnEnv,
          windowsHide: true
        });
      if (!handoffChild || !(Number(handoffChild.pid) > 0)) {
        throw new Error('Không nhận được PID từ tiến trình launcher handoff.');
      }
      if (typeof handoffChild.unref === 'function') handoffChild.unref();
      console.log(`[TunLink Updater] 🔁 Đã bàn giao restart an toàn qua launcher detached (PID=${handoffChild.pid}, port=${httpPort}).`);
      exit(0);
      return { ok: true, restarted: true, mode: 'detached-launcher-handoff', pid: handoffChild.pid, reason };
    } catch (err) {
      const msg = `Không spawn được launcher handoff để restart an toàn (${err?.message || err}) — giữ nguyên tiến trình hiện tại.`;
      this.state.status = 'error';
      this.state.lastError = msg;
      console.error(`[TunLink Updater] 🚨 ${msg}`);
      return { ok: false, restarted: false, error: msg };
    }
  }

  _scheduleRestart() {
    setTimeout(() => {
      this.requestSafeRestart('update').catch(() => {});
    }, 800);
  }

  async checkForUpdates() {
    if (this.checking) return this.getState();
    this.checking = true;
    this.state.status = 'checking';
    this.state.lastError = null;

    try {
      const gitBin = await this._findGit();
      const hasGitDir = fs.existsSync(path.join(this.repoDir, '.git'));
      this.state.gitFound = Boolean(gitBin);
      this.state.isGitRepo = Boolean(gitBin && hasGitDir);

      // Non-Git installation or missing Git binary: check updates safely without mutating repoDir
      if (!gitBin || !hasGitDir) {
        if (!fs.existsSync(this.repoDir)) {
          this.state.status = 'unsupported';
          this.state.lastError = 'Không tìm thấy thư mục cài đặt TunLink.';
          return this.getState();
        }
        const branch = this.defaultBranch || 'main';
        const remoteUrl = this.defaultRemoteUrl || DEFAULT_UPDATE_REPO_URL;
        const localVer = this._readLocalPackageVersion();
        const nonGitState = this._readNonGitState();

        this.state.branch = branch;
        this.state.detached = false;
        this.state.remoteUrl = remoteUrl;
        this.state.currentCommit = nonGitState?.commitSha ? String(nonGitState.commitSha).slice(0, 7) : null;
        this._pendingHostManifest = null;
        this.state.hostSourceName = null;

        // 1. Check Host Mirror first if available (unless user explicitly chose GitHub)
        if (this._getUpdateSourcePreference() !== 'github' && typeof this.getHostUpdateSource === 'function') {
          try {
            const hostSrc = await this.getHostUpdateSource();
            if (hostSrc && typeof hostSrc.fetch === 'function') {
              const mRes = await hostSrc.fetch('/api/update/host-manifest', { timeoutMs: 4500 });
              if (mRes?.ok) {
                const manifest = await mRes.json().catch(() => null);
                if (manifest?.available && manifest?.commitSha) {
                  const hostNewerByVer = Boolean(manifest.version && localVer && compareSemver(manifest.version, localVer) > 0);
                  const hostSameOrOlderVer = Boolean(manifest.version && localVer && compareSemver(manifest.version, localVer) <= 0);
                  const hostNewerBySha = !hostSameOrOlderVer && (hostNewerByVer || manifest.commitSha !== nonGitState?.commitSha);
                  if (hostNewerByVer || hostNewerBySha || (!localVer && !nonGitState?.commitSha)) {
                    this._pendingHostManifest = { manifest, hostSrc };
                    this.state.updateSource = 'host';
                    this.state.hostSourceName = hostSrc.nodeName || hostSrc.nodeId || 'Host';
                    this.state.remoteCommit = manifest.shortSha || manifest.commitSha.slice(0, 7);
                    this.state.latestMessage = manifest.message || `Bản cache từ Host ${this.state.hostSourceName}`;
                    this.state.behindCount = 1;
                    this.state.available = true;
                    this.state.status = 'update-available';
                    this.state.lastCheckedAt = new Date().toISOString();
                    return this.getState();
                  }
                }
              }
            }
          } catch {}
        }

        // 2. If Git binary exists, query remote HEAD read-only via ls-remote (no repo mutation in checkForUpdates)
        if (gitBin) {
          let remoteSha = '';
          const lsRes = await runGit(
            gitBin,
            ['-c', 'credential.helper=', 'ls-remote', remoteUrl, `refs/heads/${branch}`],
            this.repoDir,
            15000
          );
          const firstLine = String(lsRes.stdout || '').split(/\r?\n/)[0] || '';
          remoteSha = firstLine.split(/\s+/)[0] || '';
          if (!remoteSha) {
            throw new Error(`Không lấy được thông tin nhánh ${branch} từ GitHub.`);
          }
          const { remoteVersion } = await this._fetchRemoteNonGitMeta(branch);
          let isNewer = true;
          if (remoteVersion && localVer) {
            isNewer = compareSemver(remoteVersion, localVer) > 0;
          } else if (nonGitState?.commitSha && remoteSha) {
            isNewer = remoteSha !== nonGitState.commitSha;
          }
          this.state.updateSource = 'github-bootstrap';
          this.state.remoteCommit = remoteSha.slice(0, 7);
          this.state.latestMessage = remoteVersion
            ? `Chuyển sang Git & cập nhật lên v${remoteVersion}`
            : 'Chuyển bản cài rời sang Git & cập nhật từ GitHub';
          this.state.behindCount = isNewer ? 1 : 0;
          this.state.available = isNewer;
          this.state.status = isNewer ? 'update-available' : 'up-to-date';
          this.state.lastCheckedAt = new Date().toISOString();
          return this.getState();
        }

        // 3. No Git binary at all -> ZIP fallback check
        const zipUrl = this._getZipDownloadUrl(branch);
        if (!zipUrl) {
          this.state.status = 'unsupported';
          this.state.lastError = 'Không tìm thấy Git và không có URL gói ZIP cập nhật.';
          return this.getState();
        }
        const { remoteVersion, remoteSha } = await this._fetchRemoteNonGitMeta(branch);
        let isNewer = false;
        if (remoteVersion && localVer) {
          isNewer = compareSemver(remoteVersion, localVer) > 0;
        } else if (remoteSha) {
          isNewer = remoteSha !== nonGitState?.commitSha;
        } else if (this.zipDownloadUrl) {
          isNewer = !(nonGitState?.zipUrl === this.zipDownloadUrl && nonGitState?.version === localVer && localVer);
        } else {
          throw new Error('Không kiểm tra được phiên bản mới từ GitHub.');
        }

        this.state.updateSource = 'github-zip';
        this.state.remoteCommit = remoteSha ? remoteSha.slice(0, 7) : null;
        this.state.latestMessage = remoteVersion
          ? `Tải gói ZIP v${remoteVersion} từ GitHub`
          : 'Tải bản cập nhật ZIP từ GitHub';
        this.state.behindCount = isNewer ? 1 : 0;
        this.state.available = isNewer;
        this.state.status = isNewer ? 'update-available' : 'up-to-date';
        this.state.lastCheckedAt = new Date().toISOString();
        return this.getState();
      }

      const { branch, detached } = await this._resolveBranch(gitBin);
      this.state.branch = branch;
      this.state.detached = detached;

      try {
        const remUrl = await runGit(gitBin, ['remote', 'get-url', 'origin'], this.repoDir);
        this.state.remoteUrl = remUrl.stdout || null;
      } catch {}

      const headRes = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir);
      const headFullRes = await runGit(gitBin, ['rev-parse', 'HEAD'], this.repoDir);
      this.state.currentCommit = headRes.stdout;
      const headFull = headFullRes.stdout;
      this._pendingHostManifest = null;
      this.state.updateSource = 'github';
      this.state.hostSourceName = null;

      // 1. Check Host's pre-staged local update cache first (faster LAN / survives offline GitHub for Clients, unless user explicitly chose GitHub)
      if (this._getUpdateSourcePreference() !== 'github' && typeof this.getHostUpdateSource === 'function') {
        try {
          const hostSrc = await this.getHostUpdateSource();
          if (hostSrc && typeof hostSrc.fetch === 'function') {
            const mRes = await hostSrc.fetch('/api/update/host-manifest', { timeoutMs: 4500 });
            if (mRes?.ok) {
              const manifest = await mRes.json().catch(() => null);
              if (manifest?.available && manifest?.commitSha && manifest.commitSha !== headFull) {
                let isAlreadyAncestor = false;
                try {
                  await runGit(gitBin, ['merge-base', '--is-ancestor', manifest.commitSha, 'HEAD'], this.repoDir, 5000);
                  isAlreadyAncestor = true;
                } catch {}
                if (!isAlreadyAncestor) {
                  this._pendingHostManifest = { manifest, hostSrc };
                  this.state.updateSource = 'host';
                  this.state.hostSourceName = hostSrc.nodeName || hostSrc.nodeId || 'Host';
                  this.state.remoteCommit = manifest.shortSha || manifest.commitSha.slice(0, 7);
                  this.state.remoteVersion = String(manifest.version || '').trim().replace(/^v/i, '') || null;
                  this.state.latestMessage = manifest.message || `Bản cache từ Host ${this.state.hostSourceName}`;
                  this.state.behindCount = 1;
                  this.state.available = true;
                  this.state.status = 'update-available';
                  this.state.lastCheckedAt = new Date().toISOString();
                  return this.getState();
                }
              }
            }
          }
        } catch {}
      }

      // 2. Fetch from GitHub origin cleanly with explicit refspec (--no-tags avoids pulling 100+ release tags on every check)
      const fetchArgs = ['-c', 'credential.helper=', 'fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`, '--no-tags', '--quiet'];
      try {
        await runGit(gitBin, fetchArgs, this.repoDir, 25000);
      } catch (fetchErr) {
        if (!isTransientGitNetworkError(fetchErr)) throw fetchErr;
        await new Promise((r) => setTimeout(r, 800));
        await runGit(gitBin, fetchArgs, this.repoDir, 25000);
      }

      const remoteRes = await runGit(gitBin, ['rev-parse', '--short', `origin/${branch}`], this.repoDir);
      this.state.remoteCommit = remoteRes.stdout;

      const countRes = await runGit(gitBin, ['rev-list', '--count', `HEAD..origin/${branch}`], this.repoDir);
      const behind = Number(countRes.stdout) || 0;
      this.state.behindCount = behind;
      this.state.available = behind > 0;

      if (behind > 0) {
        const msgRes = await runGit(gitBin, ['log', '-1', '--pretty=%s', `origin/${branch}`], this.repoDir);
        this.state.latestMessage = msgRes.stdout;
        const pkgVer = await this._readGitRefPackageVersion(gitBin, `origin/${branch}`);
        this.state.remoteVersion = pkgVer || extractVersionFromCommit(msgRes.stdout, '').replace(/^v/i, '') || null;
        this.state.status = 'update-available';
      } else {
        this.state.latestMessage = null;
        this.state.remoteVersion = null;
        this.state.status = 'up-to-date';
      }

      this.state.lastCheckedAt = new Date().toISOString();
      return this.getState();
    } catch (err) {
      this.state.status = 'error';
      this.state.lastError = (err.stderr || err.message || 'Lỗi kiểm tra cập nhật').slice(0, 240);
      this.state.lastCheckedAt = new Date().toISOString();
      return this.getState();
    } finally {
      this.checking = false;
    }
  }

  async listAvailableVersions({ limit = 50, refresh = true } = {}) {
    const cap = Math.max(5, Math.min(100, Number(limit) || 50));
    const gitBin = await this._findGit();
    if (!gitBin || !fs.existsSync(path.join(this.repoDir, '.git'))) {
      return {
        ok: false,
        error: 'Thư mục TunLink hiện không phải Git repository nên chưa liệt kê được lịch sử GitHub.',
        versions: [],
        state: this.getState()
      };
    }

    try {
      const { branch, detached } = await this._resolveBranch(gitBin);
      this.state.branch = branch;
      this.state.detached = detached;

      if (refresh) {
        // Unshallow automatically if cloned with --depth 1 so full GitHub history is available for rollback!
        const shallowFile = path.join(this.repoDir, '.git', 'shallow');
        if (fs.existsSync(shallowFile)) {
          try {
            await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', '--unshallow', 'origin', '--tags', '--quiet'], this.repoDir, 40000);
          } catch {}
        } else {
          await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--tags', '--quiet'], this.repoDir, 25000).catch(() => {});
        }
      }

      const headFull = (await runGit(gitBin, ['rev-parse', 'HEAD'], this.repoDir)).stdout;
      const headShort = (await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir)).stdout;
      this.state.currentCommit = headShort;

      let remoteFull = '';
      try {
        remoteFull = (await runGit(gitBin, ['rev-parse', `origin/${branch}`], this.repoDir)).stdout;
        this.state.remoteCommit = remoteFull.slice(0, 7);
      } catch {
        remoteFull = headFull;
      }

      const logTarget = remoteFull ? `origin/${branch}` : 'HEAD';
      const logRes = await runGit(
        gitBin,
        ['log', logTarget, `-n`, String(cap), '--pretty=format:%H%x1f%h%x1f%cI%x1f%s%x1f%D'],
        this.repoDir,
        20000
      );

      const versions = [];
      for (const line of (logRes.stdout || '').split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [sha, shortSha, date, message, refs] = line.split('\x1f');
        if (!sha) continue;
        versions.push({
          sha,
          shortSha: shortSha || sha.slice(0, 7),
          version: extractVersionFromCommit(message, refs),
          date: date || '',
          message: (message || '').trim(),
          refs: (refs || '').trim(),
          isCurrent: sha === headFull,
          isLatest: sha === remoteFull
        });
      }

      // Optional GitHub API fallback if local git only has 1 commit
      if (versions.length <= 1 && this.state.remoteUrl) {
        const gh = parseGitHubOwnerRepo(this.state.remoteUrl);
        if (gh) {
          try {
            const r = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${cap}`, {
              headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-Updater' }
            });
            if (r.ok) {
              const items = await r.json();
              if (Array.isArray(items) && items.length > versions.length) {
                versions.length = 0;
                for (let i = 0; i < items.length; i++) {
                  const it = items[i];
                  const msg = String(it?.commit?.message || '').split(/\r?\n/)[0];
                  versions.push({
                    sha: it.sha,
                    shortSha: String(it.sha || '').slice(0, 7),
                    version: extractVersionFromCommit(msg, ''),
                    date: it?.commit?.committer?.date || '',
                    message: msg,
                    refs: '',
                    isCurrent: it.sha === headFull,
                    isLatest: i === 0
                  });
                }
              }
            }
          } catch {}
        }
      }

      return {
        ok: true,
        branch,
        currentCommit: headShort,
        currentSha: headFull,
        remoteSha: remoteFull,
        versions,
        state: this.getState()
      };
    } catch (err) {
      return {
        ok: false,
        error: (err.stderr || err.message || 'Không tải được danh sách phiên bản GitHub.').slice(0, 240),
        versions: [],
        state: this.getState()
      };
    }
  }

  async rollbackToVersion(targetRef, { versionLabel = '', skipRestart = false } = {}) {
    const cleanRef = String(targetRef || '').trim();
    if (!isValidGitRef(cleanRef)) {
      return { ok: false, error: 'Mã commit hoặc tag phiên bản không hợp lệ.' };
    }
    if (this.isBusy()) {
      return { ok: false, deferred: true, error: 'Máy đang bận xử lý tác vụ AI, vui lòng đợi xong rồi rollback.' };
    }

    const gitBin = await this._findGit();
    if (!gitBin || !fs.existsSync(path.join(this.repoDir, '.git'))) {
      return { ok: false, error: 'Không tìm thấy Git repository trên máy này.' };
    }

    this.state.status = 'rolling-back';
    this.state.lastError = null;
    try {
      const { branch } = await this._resolveBranch(gitBin);
      this.state.branch = branch;

      // Ensure commit is fetched from GitHub if shallow or missing locally
      const shallowFile = path.join(this.repoDir, '.git', 'shallow');
      if (fs.existsSync(shallowFile)) {
        try {
          await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', '--unshallow', 'origin', '--tags', '--quiet'], this.repoDir, 40000);
        } catch {}
      } else {
        await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--tags', '--quiet'], this.repoDir, 25000).catch(() => {});
      }

      // Verify targetRef exists on GitHub / local git object DB
      let verifiedSha = '';
      try {
        verifiedSha = (await runGit(gitBin, ['rev-parse', '--verify', `${cleanRef}^{commit}`], this.repoDir)).stdout;
      } catch {
        // Attempt fetching the specific commit directly from origin
        try {
          await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', cleanRef, '--quiet'], this.repoDir, 25000);
          verifiedSha = (await runGit(gitBin, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], this.repoDir)).stdout;
        } catch {
          throw new Error(`Không tìm thấy phiên bản "${cleanRef}" trên GitHub.`);
        }
      }

      // Checkout exact historical commit cleanly (data/ is gitignored and untouched!)
      await runGit(gitBin, ['checkout', '--force', verifiedSha], this.repoDir, 30000);
      this._restoreExecPermissions();

      const shortSha = (await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir)).stdout;
      const msg = (await runGit(gitBin, ['log', '-1', '--pretty=%s', 'HEAD'], this.repoDir)).stdout;
      // Prefer the version actually inside the checked-out tree. Commit messages and
      // caller-supplied labels have drifted before and produced a pin saying v5.21.2
      // while the tree was already v5.23.1.
      let detectedVer = versionLabel || extractVersionFromCommit(msg, '') || shortSha;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(this.repoDir, 'package.json'), 'utf8'));
        if (pkg?.version) detectedVer = `v${pkg.version}`;
      } catch {}

      // Automatically pause autoUpdate so TunLink stays on the user's chosen rolled-back version!
      const cfg = this.getConfig();
      if (cfg) {
        cfg.autoUpdate = false;
        cfg.pinnedVersion = {
          sha: verifiedSha,
          commit: shortSha,
          version: detectedVer,
          message: msg,
          pinnedAt: new Date().toISOString()
        };
        if (typeof this.saveConfig === 'function') {
          this.saveConfig(cfg);
        }
      }

      this.state.currentCommit = shortSha;
      this.state.detached = true;
      this.state.status = skipRestart ? 'up-to-date' : 'restarting';
      this.pendingApply = false;

      console.log(`[TunLink Updater] ↩️ Đã rollback về phiên bản ${detectedVer} (${shortSha}) và tự tạm tắt Auto-Update.`);
      if (!skipRestart) {
        this._scheduleRestart();
      }

      return {
        ok: true,
        restarting: !skipRestart,
        commit: shortSha,
        sha: verifiedSha,
        version: detectedVer,
        message: `Đã quay về phiên bản ${detectedVer} (${shortSha}) và tự tắt Auto-Update để giữ nguyên bản này. TunLink đang khởi động lại...`
      };
    } catch (err) {
      this.state.status = 'error';
      this.state.lastError = (err.stderr || err.message || 'Lỗi rollback phiên bản').slice(0, 240);
      return { ok: false, error: this.state.lastError };
    }
  }

  async _applyUpdateFromZip({ skipRestart = false } = {}) {
    const branch = this.defaultBranch || 'main';
    const zipUrl = this._getZipDownloadUrl(branch);
    if (!zipUrl) {
      this.state.status = 'error';
      this.state.lastError = 'Không tìm thấy Git và không có URL gói ZIP cập nhật.';
      return { ok: false, error: this.state.lastError };
    }

    const prevVer = this._readLocalPackageVersion();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-zip-upd-'));
    try {
      const zRes = await fetch(zipUrl, {
        signal: AbortSignal.timeout(45000),
        headers: { 'User-Agent': 'TunLink-Updater' }
      });
      if (!zRes.ok) {
        throw new Error(`Tải gói ZIP thất bại (HTTP ${zRes.status}).`);
      }
      const buf = Buffer.from(await zRes.arrayBuffer());
      const zipPath = path.join(tmpRoot, 'update.zip');
      const extractDir = path.join(tmpRoot, 'extracted');
      fs.writeFileSync(zipPath, buf);
      await extractZipArchive(zipPath, extractDir);

      let extractedRoot = extractDir;
      if (!fs.existsSync(path.join(extractDir, 'package.json')) && !fs.existsSync(path.join(extractDir, 'src'))) {
        const subEntries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((e) => e.isDirectory());
        for (const sub of subEntries) {
          const cand = path.join(extractDir, sub.name);
          if (fs.existsSync(path.join(cand, 'package.json')) || fs.existsSync(path.join(cand, 'src'))) {
            extractedRoot = cand;
            break;
          }
        }
      }

      if (!fs.existsSync(path.join(extractedRoot, 'package.json')) && !fs.existsSync(path.join(extractedRoot, 'src'))) {
        throw new Error('Gói ZIP tải về không chứa cấu trúc mã nguồn TunLink hợp lệ.');
      }

      const syn = await (this.preflightFn || runPreRestartPreflight)(extractedRoot);
      if (!syn.ok) {
        this.state.status = 'error';
        const isSyntax = !syn.stage || syn.stage === 'syntax';
        this.state.lastError = `🛡️ Đã chặn bản ZIP lỗi ${isSyntax ? 'cú pháp' : `preflight (${syn.stage})`} (${syn.file}) và giữ nguyên bản ổn định!`;
        return { ok: false, blockedPreflight: true, blockedSyntax: isSyntax, stage: syn.stage || 'syntax', file: syn.file || '', error: this.state.lastError };
      }

      copyTreePreservingUserData(extractedRoot, this.repoDir);
      this._restoreExecPermissions();

      const cfg = this.getConfig();
      if (cfg && cfg.pinnedVersion) {
        cfg.pinnedVersion = null;
        if (typeof this.saveConfig === 'function') this.saveConfig(cfg);
      }

      const newPkgVer = this._readLocalPackageVersion() || prevVer;
      const { remoteSha } = await this._fetchRemoteNonGitMeta(branch);
      const commitTag = remoteSha ? remoteSha.slice(0, 7) : (this.state.remoteCommit || '');
      this._writeNonGitState({
        version: newPkgVer,
        commitSha: remoteSha || '',
        zipUrl,
        appliedAt: new Date().toISOString()
      });

      this._pendingHostManifest = null;
      this.state.gitFound = false;
      this.state.isGitRepo = false;
      this.state.updateSource = 'github-zip';
      this.state.currentCommit = commitTag || (newPkgVer ? `v${newPkgVer}` : null);
      this.state.detached = false;
      this.state.behindCount = 0;
      this.state.available = false;
      this.state.status = skipRestart ? 'up-to-date' : 'restarting';
      this.pendingApply = false;

      if (!skipRestart) {
        await this._syncDesktopAppAfterUpdate(newPkgVer).catch(() => {});
        this._scheduleRestart();
      }

      return {
        ok: true,
        restarting: !skipRestart,
        version: newPkgVer,
        commit: this.state.currentCommit,
        source: 'github-zip',
        message: `Đã cập nhật bản v${newPkgVer || 'mới'} từ gói ZIP GitHub (giữ nguyên toàn bộ data/)! TunLink đang khởi động lại...`
      };
    } catch (err) {
      this.state.status = 'error';
      this.state.lastError = (err.stderr || err.message || 'Lỗi cập nhật ZIP').slice(0, 240);
      return { ok: false, error: this.state.lastError };
    } finally {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
    }
  }

  async _applyNonGitBootstrapUpdate(gitBin, { forceApply = false, skipRestart = false } = {}) {
    if (!fs.existsSync(path.join(this.repoDir, 'package.json')) && !fs.existsSync(path.join(this.repoDir, 'src'))) {
      this.state.status = 'error';
      this.state.lastError = 'Thư mục đích không chứa mã nguồn TunLink hợp lệ.';
      return { ok: false, error: this.state.lastError };
    }

    const branch = this.defaultBranch || 'main';
    const remoteUrl = this.defaultRemoteUrl || DEFAULT_UPDATE_REPO_URL;
    const prevVer = this._readLocalPackageVersion();
    const incident = readSystemIncident(this.dataDir);
    const blockedFailedSha = incident?.blockedFailedSha || '';
    const gitDir = path.join(this.repoDir, '.git');
    let createdGitDir = false;

    const cleanupPartialGit = () => {
      if (!createdGitDir) return;
      try { fs.rmSync(gitDir, { recursive: true, force: true }); } catch {}
      this.state.isGitRepo = false;
    };

    try {
      await runGit(gitBin, ['init'], this.repoDir, 15000);
      createdGitDir = true;
      await runGit(gitBin, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], this.repoDir, 10000).catch(() => {});
      await runGit(gitBin, ['config', 'core.fileMode', 'false'], this.repoDir, 10000).catch(() => {});
      try {
        await runGit(gitBin, ['remote', 'set-url', 'origin', remoteUrl], this.repoDir, 10000);
      } catch {
        await runGit(gitBin, ['remote', 'add', 'origin', remoteUrl], this.repoDir, 10000);
      }

      let targetRef = '';
      let appliedFromHost = false;
      const pendingHost = this._pendingHostManifest;
      if (pendingHost?.manifest?.commitSha && pendingHost?.hostSrc?.fetch) {
        if (!forceApply && blockedFailedSha && pendingHost.manifest.commitSha === blockedFailedSha) {
          cleanupPartialGit();
          this.state.status = 'error';
          this.state.lastError = `Bỏ qua bản ${pendingHost.manifest.shortSha || ''} vì từng gây lỗi rollback trước đó.`;
          return { ok: false, skippedBlockedSha: true, error: this.state.lastError };
        }
        try {
          const bRes = await pendingHost.hostSrc.fetch('/api/update/host-bundle', { timeoutMs: 45000 });
          if (bRes?.ok) {
            const buf = Buffer.from(await bRes.arrayBuffer());
            const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
            if (pendingHost.manifest.bundleSha256 && actualSha.toLowerCase() !== pendingHost.manifest.bundleSha256.toLowerCase()) {
              throw new Error('Bundle SHA-256 từ Host không khớp.');
            }
            const cacheDir = getUpdateCacheDir(this.dataDir);
            if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
            const incomingBundle = path.join(cacheDir, 'incoming-from-host.bundle');
            fs.writeFileSync(incomingBundle, buf);
            await runGit(gitBin, ['bundle', 'verify', incomingBundle], this.repoDir, 15000);
            await runGit(gitBin, ['fetch', incomingBundle, `HEAD:refs/remotes/tunlink-host/${branch}`, '--tags', '--force'], this.repoDir, 30000);
            try { fs.unlinkSync(incomingBundle); } catch {}
            targetRef = `refs/remotes/tunlink-host/${branch}`;
            appliedFromHost = true;
            this.state.updateSource = 'host';
          }
        } catch {
          appliedFromHost = false;
        }
      }

      if (!appliedFromHost) {
        this.state.updateSource = 'github-bootstrap';
        try {
          await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--tags', '--quiet'], this.repoDir, 30000);
        } catch {
          await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', '--depth', '1', 'origin', branch, '--quiet'], this.repoDir, 30000);
        }
        targetRef = `origin/${branch}`;
      }

      const targetSha = (await runGit(gitBin, ['rev-parse', targetRef], this.repoDir)).stdout;
      if (!forceApply && blockedFailedSha && targetSha === blockedFailedSha) {
        cleanupPartialGit();
        this.state.status = 'error';
        this.state.lastError = `Bỏ qua bản ${targetSha.slice(0, 7)} vì từng gây lỗi rollback trước đó.`;
        return { ok: false, skippedBlockedSha: true, error: this.state.lastError };
      }

      // SYNTAX GUARD BEFORE modifying working tree in repoDir
      const verifyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-verify-'));
      const verifyWork = path.join(verifyRoot, 'work');
      const verifyIdx = path.join(verifyRoot, 'index');
      fs.mkdirSync(verifyWork, { recursive: true });
      let syn;
      try {
        await execFileAsync(
          gitBin,
          ['--git-dir', gitDir, '--work-tree', verifyWork, 'checkout', '--force', targetSha, '--', '.'],
          {
            cwd: this.repoDir,
            timeout: 30000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
            env: {
              ...process.env,
              GIT_TERMINAL_PROMPT: '0',
              GCM_INTERACTIVE: 'never',
              GIT_INDEX_FILE: verifyIdx
            }
          }
        );
        syn = await (this.preflightFn || runPreRestartPreflight)(verifyWork);
      } finally {
        try { fs.rmSync(verifyRoot, { recursive: true, force: true }); } catch {}
      }

      if (!syn.ok) {
        cleanupPartialGit();
        this.state.status = 'error';
        const isSyntax = !syn.stage || syn.stage === 'syntax';
        this.state.lastError = `🛡️ Đã chặn bản cập nhật lỗi ${isSyntax ? 'cú pháp' : `preflight (${syn.stage})`} (${syn.file}) và giữ nguyên thư mục hiện tại!`;
        console.error('[TunLink Updater]', this.state.lastError, syn.error);
        return { ok: false, blockedPreflight: true, blockedSyntax: isSyntax, stage: syn.stage || 'syntax', file: syn.file || '', error: this.state.lastError };
      }

      // Sync tracked files while keeping untracked data/, node_modules/, .env* intact
      await runGit(gitBin, ['reset', '--hard', targetSha], this.repoDir, 30000);
      createdGitDir = false; // Successfully bootstrapped into a real git repo
      this._restoreExecPermissions();

      const cfg = this.getConfig();
      if (cfg && cfg.pinnedVersion) {
        cfg.pinnedVersion = null;
        if (typeof this.saveConfig === 'function') this.saveConfig(cfg);
      }

      const shortSha = (await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir)).stdout;
      const newPkgVer = this._readLocalPackageVersion() || prevVer;
      this._writeNonGitState({
        version: newPkgVer,
        commitSha: targetSha,
        bootstrappedGit: true,
        appliedAt: new Date().toISOString()
      });

      if (!skipRestart) {
        const tunnelSnap = typeof this.getTunnelSnapshot === 'function' ? this.getTunnelSnapshot() : null;
        writeUpdateTransaction(this.dataDir, {
          id: `upd-${Date.now()}`,
          status: 'verifying',
          fromSha: '',
          fromVersion: prevVer,
          toSha: targetSha,
          toVersion: newPkgVer,
          source: this.state.updateSource || 'github-bootstrap',
          hadActiveTunnel: Boolean(tunnelSnap?.hadActiveTunnel),
          tunnelMode: tunnelSnap?.tunnelMode || 'manual',
          publicUrl: tunnelSnap?.publicUrl || '',
          startedAt: new Date().toISOString(),
          bootAttempts: 0
        });
      }

      this._pendingHostManifest = null;
      this.state.gitFound = true;
      this.state.isGitRepo = true;
      this.state.branch = branch;
      this.state.remoteUrl = remoteUrl;
      this.state.currentCommit = shortSha;
      this.state.remoteCommit = shortSha;
      this.state.detached = false;
      this.state.behindCount = 0;
      this.state.available = false;
      this.state.status = skipRestart ? 'up-to-date' : 'restarting';
      this.pendingApply = false;

      console.log(`[TunLink Updater] Đã liên kết Git & cập nhật lên ${shortSha} (v${newPkgVer || '?'}, giữ nguyên data/)!`);
      if (!skipRestart) {
        await this._syncDesktopAppAfterUpdate(newPkgVer).catch(() => {});
        this._scheduleRestart();
      }

      return {
        ok: true,
        bootstrappedGit: true,
        restarting: !skipRestart,
        commit: shortSha,
        version: newPkgVer,
        source: this.state.updateSource,
        message: `Đã liên kết Git & cập nhật lên ${shortSha} (giữ nguyên toàn bộ data/)! TunLink đang khởi động lại...`
      };
    } catch (err) {
      cleanupPartialGit();
      this.state.status = 'error';
      this.state.lastError = (err.stderr || err.message || 'Lỗi liên kết Git & cập nhật').slice(0, 240);
      return { ok: false, error: this.state.lastError };
    }
  }

  async applyUpdateNow({ forceApply = false, skipRestart = false } = {}) {
    if (!forceApply && this._isPublisherSourceMachine()) {
      this.state.status = 'up-to-date';
      return {
        ok: true,
        skippedPublisher: true,
        message: 'Máy đang bật Auto-Push nguồn (TunLink-GitHub) — bỏ qua tự ghi đè cục bộ.'
      };
    }
    if (this.isBusy()) {
      const nowMs = Date.now();
      const deferral = evaluateBusyUpdateDeferral({
        isBusy: true,
        pendingSinceMs: this._pendingApplySince,
        nowMs,
        graceMs: this.busyGraceMs,
        taskStuckOrLooping: Boolean(this.isTaskStuck?.())
      });
      if (deferral.action === 'defer') {
        this.pendingApply = true;
        if (!this._pendingApplySince) this._pendingApplySince = nowMs;
        return {
          ok: false,
          deferred: true,
          waitingSince: this._pendingApplySince,
          reason: deferral.reason,
          message: 'Máy đang chạy tác vụ, sẽ tự cập nhật ngay khi chạy xong (hoặc lưu checkpoint & tiếp tục sau grace period).'
        };
      }
      console.warn(`[TunLink Updater] Lưu checkpoint tác vụ để áp dụng bản cập nhật (${deferral.reason}, waited=${deferral.waitedMs}ms)...`);
      if (this.onCheckpointTasksBeforeUpdate) {
        try {
          await this.onCheckpointTasksBeforeUpdate({ reason: deferral.reason, waitedMs: deferral.waitedMs });
        } catch (err) {
          console.warn(`[TunLink Updater] Checkpoint warning: ${err?.message || err}`);
        }
      }
      this._pendingApplySince = 0;
    } else {
      this._pendingApplySince = 0;
    }

    this.state.status = 'updating';
    this.state.lastError = null;
    const gitBin = await this._findGit();
    const hasGitDir = fs.existsSync(path.join(this.repoDir, '.git'));

    if (!gitBin) {
      return await this._applyUpdateFromZip({ skipRestart });
    }
    if (!hasGitDir) {
      return await this._applyNonGitBootstrapUpdate(gitBin, { forceApply, skipRestart });
    }

    try {
      const lockState = inspectGitRepoLockState(this.repoDir);
      if (lockState.blocked) {
        this.state.status = 'error';
        this.state.lastError = lockState.reason;
        const attemptRec = recordUpdateFailureAttempt(this.dataDir, {
          targetVersion: this.state.remoteVersion || '',
          stage: 'git_lock',
          reason: lockState.reason,
          repoDir: this.repoDir,
          port: readConfiguredHttpPort(this.dataDir)
        });
        if (attemptRec.blocked) this.onRecoveryPlanBlocked?.(attemptRec.state);
        return { ok: false, blockedGitState: lockState.marker, errorCode: attemptRec.errorCode, attempts: attemptRec.attempts, maxAttempts: attemptRec.maxAttempts, blockedByMaxAttempts: attemptRec.blocked, recoveryPlan: attemptRec.state, error: lockState.reason };
      }
      if (lockState.staleIndexLock && lockState.lockPath) {
        try {
          fs.unlinkSync(lockState.lockPath);
          console.warn(`[TunLink Updater] Đã dọn ${lockState.reason}`);
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            console.warn(`[TunLink Updater] Không thể dọn lock ${lockState.lockPath}: ${err?.message || err}`);
          }
        }
      }
      const { branch, detached } = await this._resolveBranch(gitBin);
      this.state.branch = branch;
      const prevHeadFull = (await runGit(gitBin, ['rev-parse', 'HEAD'], this.repoDir)).stdout;
      const prevVer = typeof this.getAppVersion === 'function' ? (this.getAppVersion() || '') : '';
      const incident = readSystemIncident(this.dataDir);
      const blockedFailedSha = incident?.blockedFailedSha || '';

      let appliedFromHost = false;
      const pendingHost = this._pendingHostManifest;
      if (pendingHost?.manifest?.commitSha && pendingHost?.hostSrc?.fetch) {
        const hostShaBlocked = Boolean((blockedFailedSha && pendingHost.manifest.commitSha === blockedFailedSha) || isShaBlockedByRecoveryPlan(this.dataDir, pendingHost.manifest.commitSha));
        if (!forceApply && hostShaBlocked) {
          this.state.status = 'error';
          this.state.lastError = `Bỏ qua bản ${pendingHost.manifest.shortSha || ''} vì từng gây lỗi rollback/chặn ${MAX_UPDATE_ATTEMPTS} lần.`;
          return { ok: false, skippedBlockedSha: true, blockedByMaxAttempts: isShaBlockedByRecoveryPlan(this.dataDir, pendingHost.manifest.commitSha), error: this.state.lastError };
        }
        if (!forceApply) {
          const gate = await this._checkHostFirstGate({
            targetVersion: String(pendingHost.manifest.version || this.state.remoteVersion || ''),
            trigger: 'apply-host-bundle'
          });
          if (!gate.allow) {
            this.state.status = 'update-available';
            return {
              ok: true,
              updated: false,
              deferred: true,
              deferredForHost: true,
              blockedByHostFirst: true,
              reason: gate.reason,
              hostVersion: gate.hostVersion || '',
              targetVersion: gate.targetVersion || '',
              message: `Host-First Gate: hoãn cập nhật vì Host chưa khỏe ở bản mới (${gate.reason}).`
            };
          }
        }
        try {
          const bRes = await pendingHost.hostSrc.fetch('/api/update/host-bundle', { timeoutMs: 45000 });
          if (bRes?.ok) {
            const arrBuf = await bRes.arrayBuffer();
            const buf = Buffer.from(arrBuf);
            const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
            if (pendingHost.manifest.bundleSha256 && actualSha.toLowerCase() !== pendingHost.manifest.bundleSha256.toLowerCase()) {
              throw new Error('Bundle SHA-256 từ Host không khớp.');
            }
            const cacheDir = getUpdateCacheDir(this.dataDir);
            if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
            const incomingBundle = path.join(cacheDir, 'incoming-from-host.bundle');
            fs.writeFileSync(incomingBundle, buf);
            await runGit(gitBin, ['bundle', 'verify', incomingBundle], this.repoDir, 15000);
            await runGit(gitBin, ['fetch', incomingBundle, 'HEAD:refs/remotes/tunlink-host/main', '--tags', '--force'], this.repoDir, 30000);
            if (detached) {
              await runGit(gitBin, ['checkout', '-f', '-B', branch, 'refs/remotes/tunlink-host/main'], this.repoDir, 30000);
            } else {
              await runGit(gitBin, ['reset', '--hard', 'refs/remotes/tunlink-host/main'], this.repoDir, 30000);
            }
            try { fs.unlinkSync(incomingBundle); } catch {}
            appliedFromHost = true;
            this.state.updateSource = 'host';
          }
        } catch {
          appliedFromHost = false;
        }
      }

      if (!appliedFromHost) {
        this.state.updateSource = 'github';
        await runGit(
          gitBin,
          ['-c', 'credential.helper=', 'fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`, '--tags', '--quiet'],
          this.repoDir,
          25000
        );
        const targetRemoteSha = (await runGit(gitBin, ['rev-parse', `origin/${branch}`], this.repoDir)).stdout;
        const remoteShaBlocked = Boolean((blockedFailedSha && targetRemoteSha === blockedFailedSha) || isShaBlockedByRecoveryPlan(this.dataDir, targetRemoteSha));
        if (!forceApply && remoteShaBlocked) {
          this.state.status = 'error';
          this.state.lastError = `Bỏ qua bản ${targetRemoteSha.slice(0, 7)} vì từng gây lỗi rollback/chặn ${MAX_UPDATE_ATTEMPTS} lần.`;
          return { ok: false, skippedBlockedSha: true, blockedByMaxAttempts: isShaBlockedByRecoveryPlan(this.dataDir, targetRemoteSha), error: this.state.lastError };
        }
        if (!forceApply) {
          const remotePkgVer = await this._readGitRefPackageVersion(gitBin, `origin/${branch}`);
          const fallbackTargetVer = remotePkgVer || this.state.remoteVersion || extractVersionFromCommit(this.state.latestMessage || '', '');
          const gate = await this._checkHostFirstGate({
            targetVersion: fallbackTargetVer,
            trigger: 'apply-github'
          });
          if (!gate.allow) {
            this.state.status = 'update-available';
            return {
              ok: true,
              updated: false,
              deferred: true,
              deferredForHost: true,
              blockedByHostFirst: true,
              reason: gate.reason,
              hostVersion: gate.hostVersion || '',
              targetVersion: gate.targetVersion || fallbackTargetVer || '',
              message: `Host-First Gate: không kéo bản ${fallbackTargetVer || targetRemoteSha.slice(0, 7)} trước Host (${gate.reason}).`
            };
          }
        }

        const isPullOnlyRuntime = await this._isPullOnlyRuntime(gitBin);
        const dirtyRes = await runGit(gitBin, ['status', '--porcelain', '--untracked-files=no'], this.repoDir);
        const dirtyPaths = String(dirtyRes.stdout || '')
          .split(/\r?\n/)
          .map((line) => line.trim().replace(/^[MADRCU?!]+\s+/, '').replace(/^.*->\s+/, '').trim().replace(/^"|"$/g, '').replace(/\\/g, '/'))
          .filter(Boolean);
        const hasDirtyTracked = dirtyPaths.length > 0;
        const onlyAutoGeneratedDirty = hasDirtyTracked && dirtyPaths.every((p) => AUTO_GENERATED_TRACKED_FILES.has(p));

        if (detached) {
          // Re-attach cleanly from rolled-back detached HEAD or ephemeral AI branch back onto origin/<branch>
          await runGit(gitBin, ['checkout', '-f', '-B', branch, `origin/${branch}`], this.repoDir, 30000);
        } else if (hasDirtyTracked) {
          let matchesRemote = false;
          try {
            await runGit(gitBin, ['-c', 'core.fileMode=false', 'diff', '--ignore-cr-at-eol', '--quiet', `origin/${branch}`], this.repoDir);
            matchesRemote = true;
          } catch {}

          let onlyMetadataDirty = false;
          if (!matchesRemote) {
            try {
              await runGit(gitBin, ['-c', 'core.fileMode=false', 'diff', '--ignore-cr-at-eol', '--quiet', 'HEAD'], this.repoDir);
              await runGit(gitBin, ['-c', 'core.fileMode=false', 'diff', '--cached', '--ignore-cr-at-eol', '--quiet', 'HEAD'], this.repoDir);
              onlyMetadataDirty = true;
            } catch {}
          }

          // Pull-Only runtime (Ubuntu/User PC), auto-generated doc drift (docs/USER_GUIDE.md), manual click, or metadata-only/zero-diff working tree -> sync cleanly (data/ is gitignored!)
          if (forceApply || matchesRemote || isPullOnlyRuntime || onlyMetadataDirty || onlyAutoGeneratedDirty) {
            await runGit(gitBin, ['reset', '--hard', `origin/${branch}`], this.repoDir, 30000);
          } else {
            this.state.status = 'dirty';
            this.state.lastError = 'Có chỉnh sửa cục bộ chưa đồng bộ. Hãy bấm nút "🔄 Cập nhật" để đồng bộ theo bản GitHub (không mất data cá nhân).';
            const attemptRec = recordUpdateFailureAttempt(this.dataDir, {
              targetSha: targetRemoteSha,
              targetVersion: this.state.remoteVersion || '',
              fromSha: prevHeadFull,
              fromVersion: prevVer,
              stage: 'dirty',
              reason: `status=dirty: ${dirtyPaths.slice(0, 4).join(', ')}`,
              repoDir: this.repoDir,
              port: readConfiguredHttpPort(this.dataDir)
            });
            if (attemptRec.blocked) this.onRecoveryPlanBlocked?.(attemptRec.state);
            return { ok: false, error: this.state.lastError, errorCode: attemptRec.errorCode, attempts: attemptRec.attempts, maxAttempts: attemptRec.maxAttempts, blockedByMaxAttempts: attemptRec.blocked, recoveryPlan: attemptRec.state };
          }
        } else {
          try {
            await runGit(gitBin, ['-c', 'credential.helper=', '-c', 'core.fileMode=false', 'pull', '--ff-only', 'origin', branch], this.repoDir, 30000);
          } catch (pullErr) {
            if (forceApply || isPullOnlyRuntime) {
              await runGit(gitBin, ['reset', '--hard', `origin/${branch}`], this.repoDir, 30000);
            } else {
              throw pullErr;
            }
          }
        }
      }

      this._restoreExecPermissions();

      const candidateHeadFull = (await runGit(gitBin, ['rev-parse', 'HEAD'], this.repoDir)).stdout;
      let changedFilesForPreflight = [];
      try {
        if (prevHeadFull && candidateHeadFull && prevHeadFull !== candidateHeadFull) {
          const diffOut = (await runGit(gitBin, ['diff', '--name-only', prevHeadFull, candidateHeadFull], this.repoDir, 8000)).stdout || '';
          changedFilesForPreflight = diffOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        }
      } catch {}
      let candidatePkgVer = prevVer;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(this.repoDir, 'package.json'), 'utf8'));
        if (pkg?.version) candidatePkgVer = String(pkg.version);
      } catch {}

      // PRE-RESTART PREFLIGHT GUARD: syntax + ESM import/named-export/TDZ verification before restarting!
      const preflight = await (this.preflightFn || runPreRestartPreflight)(this.repoDir, {
        changedFiles: changedFilesForPreflight
      });
      if (!preflight.ok) {
        const rollbackSha = prevHeadFull || readRecoveryPlan(this.dataDir).lastKnownGoodSha;
        try {
          await runGit(gitBin, ['reset', '--hard', rollbackSha], this.repoDir, 30000);
        } catch {
          await runGit(gitBin, ['checkout', '--force', rollbackSha], this.repoDir, 30000).catch(() => {});
        }
        this._restoreExecPermissions();
        const prevShort = rollbackSha.slice(0, 7);
        this.state.currentCommit = prevShort;
        this.state.status = 'error';
        const stage = preflight.stage || 'syntax';
        const file = preflight.file || 'unknown';
        const rawReason = `Preflight thất bại [${stage}] tại ${file}: ${String(preflight.error || '').slice(0, 140)}`;
        const attemptRec = recordUpdateFailureAttempt(this.dataDir, {
          targetSha: candidateHeadFull,
          targetVersion: candidatePkgVer,
          fromSha: rollbackSha,
          fromVersion: prevVer,
          stage,
          reason: rawReason,
          error: preflight.error,
          file,
          repoDir: this.repoDir,
          port: readConfiguredHttpPort(this.dataDir)
        });
        try {
          recordSystemIncident(this.dataDir, {
            type: 'update_preflight_failed',
            title: attemptRec.blocked
              ? `🛡️ Đã chặn bản cập nhật lỗi sau ${attemptRec.attempts}/${attemptRec.maxAttempts} lần thử`
              : `🛡️ Đã hoàn tác bản cập nhật lỗi Pre-Restart Preflight (${attemptRec.attempts}/${attemptRec.maxAttempts})`,
            reason: rawReason,
            fromVersion: prevVer,
            failedVersion: candidatePkgVer,
            failedSha: candidateHeadFull,
            restoredSha: rollbackSha,
            blockedFailedSha: attemptRec.blocked ? candidateHeadFull : '',
            stage,
            file,
            attempts: attemptRec.attempts,
            maxAttempts: attemptRec.maxAttempts,
            errorCode: attemptRec.errorCode
          });
        } catch {}
        if (attemptRec.blocked) {
          this.onRecoveryPlanBlocked?.(attemptRec.state);
        }
        this._recordApplyFailure(rawReason);
        console.error(`[TunLink Updater] 🛡️ ${rawReason} (${attemptRec.attempts}/${attemptRec.maxAttempts}) — Đã hoàn tác về ${prevShort} và hủy restart!`);
        return {
          ok: false,
          restarting: false,
          blockedPreflight: true,
          blockedSyntax: stage === 'syntax',
          rolledBack: true,
          failedSha: candidateHeadFull,
          restoredSha: rollbackSha,
          stage,
          file,
          attempts: attemptRec.attempts,
          maxAttempts: attemptRec.maxAttempts,
          blockedByMaxAttempts: attemptRec.blocked,
          errorCode: attemptRec.errorCode,
          recoveryPlan: attemptRec.state,
          error: this.state.lastError
        };
      }

      // Clear pinned rollback state once back on latest main
      const cfg = this.getConfig();
      if (cfg && cfg.pinnedVersion) {
        cfg.pinnedVersion = null;
        if (typeof this.saveConfig === 'function') this.saveConfig(cfg);
      }

      const newHeadFull = candidateHeadFull;
      const newHead = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir);
      const newPkgVer = candidatePkgVer;

      if (!skipRestart && prevHeadFull !== newHeadFull) {
        const tunnelSnap = typeof this.getTunnelSnapshot === 'function' ? this.getTunnelSnapshot() : null;
        const planSnap = readRecoveryPlan(this.dataDir);
        writeUpdateTransaction(this.dataDir, {
          id: `upd-${Date.now()}`,
          status: 'verifying',
          fromSha: prevHeadFull,
          fromVersion: prevVer,
          lastKnownGoodSha: planSnap.lastKnownGoodSha || prevHeadFull,
          toSha: newHeadFull,
          toVersion: newPkgVer,
          source: this.state.updateSource || 'github',
          hadActiveTunnel: Boolean(tunnelSnap?.hadActiveTunnel),
          tunnelMode: tunnelSnap?.tunnelMode || 'manual',
          publicUrl: tunnelSnap?.publicUrl || '',
          startedAt: new Date().toISOString(),
          bootAttempts: 0
        });
      }

      this._pendingHostManifest = null;
      this.state.currentCommit = newHead.stdout;
      this.state.detached = false;
      this.state.behindCount = 0;
      this.state.available = false;
      this.state.status = skipRestart ? 'up-to-date' : 'restarting';
      this.pendingApply = false;

      console.log(`[TunLink Updater] Đã cập nhật lên commit ${newHead.stdout} (nguồn: ${this.state.updateSource})! Đang khởi động lại TunLink...`);
      this._resetApplyFailures();
      if (!skipRestart) {
        let changedFiles = [];
        try {
          if (prevHeadFull && newHeadFull && prevHeadFull !== newHeadFull) {
            const diffOut = (await runGit(gitBin, ['diff', '--name-only', prevHeadFull, newHeadFull], this.repoDir, 8000)).stdout || '';
            changedFiles = diffOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          }
        } catch {}
        await this._syncDesktopAppAfterUpdate(newPkgVer, { changedFiles }).catch(() => {});
        this._scheduleRestart();
      }

      return {
        ok: true,
        restarting: !skipRestart,
        commit: newHead.stdout,
        source: this.state.updateSource,
        message: `Đã cập nhật lên bản mới (${newHead.stdout} từ ${this.state.updateSource === 'host' ? 'Host Cache' : 'GitHub'})! TunLink đang tự khởi động lại & kiểm tra ổn định...`
      };
    } catch (err) {
      this.state.status = 'error';
      const rawErr = (err.stderr || err.message || 'Lỗi git pull').slice(0, 240);
      const attemptRec = recordUpdateFailureAttempt(this.dataDir, {
        targetVersion: this.state.remoteVersion || '',
        reason: rawErr,
        error: rawErr,
        repoDir: this.repoDir,
        port: readConfiguredHttpPort(this.dataDir)
      });
      if (attemptRec.blocked) this.onRecoveryPlanBlocked?.(attemptRec.state);
      this._recordApplyFailure(rawErr);
      return { ok: false, error: this.state.lastError, errorCode: attemptRec.errorCode, attempts: attemptRec.attempts, maxAttempts: attemptRec.maxAttempts, blockedByMaxAttempts: attemptRec.blocked, recoveryPlan: attemptRec.state };
    }
  }

  async checkAndMaybeUpdate({ forceApply = false, trigger = 'manual', skipRestart = false, allowWhenAutoUpdateDisabled = false } = {}) {
    if (!forceApply && this._applyCooldownUntilMs > Date.now()) {
      return {
        ok: false,
        updated: false,
        skippedCooldown: true,
        cooldownUntil: new Date(this._applyCooldownUntilMs).toISOString(),
        error: this.state.lastError || 'Đang trong thời gian cooldown chống lặp cập nhật.',
        state: this.getState()
      };
    }
    const info = await this.checkForUpdates();
    if (!forceApply && this._isPublisherSourceMachine()) {
      return { ok: true, updated: false, skippedPublisher: true, state: info };
    }
    const allowAuto = Boolean(
      forceApply ||
      allowWhenAutoUpdateDisabled ||
      this.getConfig().autoUpdate !== false ||
      this._isHostMandatoryAutoUpdate()
    );
    const shouldBootstrapNonGit = Boolean(forceApply && !info.isGitRepo && info.gitFound && info.status !== 'error');
    if (!info.available && !info.detached && !shouldBootstrapNonGit) {
      const diskVer = this._readLocalPackageVersion();
      const runningVer = typeof this.getAppVersion === 'function' ? String(this.getAppVersion() || '').trim() : '';
      const gitIndexLocked = fs.existsSync(path.join(this.repoDir, '.git', 'index.lock'));
      if (diskVer && runningVer && compareSemver(diskVer, runningVer) > 0 && allowAuto && !skipRestart && !gitIndexLocked) {
        if (!forceApply) {
          const gate = await this._checkHostFirstGate({ targetVersion: diskVer, trigger: 'disk-newer-restart' });
          if (!gate.allow) {
            return {
              ok: true,
              updated: false,
              deferred: true,
              deferredForHost: true,
              blockedByHostFirst: true,
              reason: gate.reason,
              hostVersion: gate.hostVersion || '',
              targetVersion: gate.targetVersion || diskVer,
              state: this.getState(),
              message: `Host-First Gate: hoãn restart lên v${diskVer} vì Host chưa khỏe ở bản này (${gate.reason}).`
            };
          }
        }
        if (this.isBusy()) {
          if (!this._pendingApplySince) this._pendingApplySince = Date.now();
          const deferral = evaluateBusyUpdateDeferral({
            isBusy: true,
            pendingSinceMs: this._pendingApplySince,
            graceMs: this.busyGraceMs,
            taskStuckOrLooping: Boolean(this.isTaskStuck?.())
          });
          if (deferral.action === 'defer') {
            this._pendingStaleRestart = true;
            return {
              ok: true,
              updated: false,
              deferred: true,
              version: diskVer,
              state: info,
              message: 'Phát hiện bản mới trên đĩa — đang đợi tác vụ AI/callback hoàn tất rồi khởi động lại.'
            };
          }
          if (this.onCheckpointTasksBeforeUpdate) {
            try { await this.onCheckpointTasksBeforeUpdate({ reason: deferral.reason, waitedMs: deferral.waitedMs }); } catch {}
          }
          this._pendingApplySince = 0;
        }
        this._pendingStaleRestart = false;
        this._restoreExecPermissions();
        await this._syncDesktopAppAfterUpdate(diskVer, { changedFiles: [] }).catch(() => {});
        this.state.status = 'restarting';
        console.log(`[TunLink Updater] Phát hiện phiên bản trên đĩa (v${diskVer}) mới hơn tiến trình đang chạy (v${runningVer}). Tự động khởi động lại...`);
        this._scheduleRestart();
        return {
          ok: true,
          updated: true,
          restarting: true,
          version: diskVer,
          state: this.getState(),
          message: `Phát hiện bản v${diskVer} trên đĩa (đang chạy v${runningVer}) — đang khởi động lại TunLink...`
        };
      }
      return { ok: true, updated: false, state: info };
    }
    if (!allowAuto) {
      return { ok: true, updated: false, state: info };
    }
    if (!forceApply) {
      const targetVersion = String(info.remoteVersion || extractVersionFromCommit(info.latestMessage || '', '') || '').trim();
      const gate = await this._checkHostFirstGate({ targetVersion, trigger });
      if (!gate.allow) {
        return {
          ok: true,
          updated: false,
          deferred: true,
          deferredForHost: true,
          blockedByHostFirst: true,
          reason: gate.reason,
          hostVersion: gate.hostVersion || '',
          targetVersion: gate.targetVersion || targetVersion,
          state: this.getState(),
          message: `Host-First Gate: Worker tạm chờ Host lên bản mới & /api/health 200 OK (${gate.reason}).`
        };
      }
    }
    console.log(`[TunLink Updater] Phát hiện bản mới từ GitHub (+${info.behindCount} commit, trigger=${trigger}): ${info.latestMessage || ''}`);
    const applyRes = await this.applyUpdateNow({ forceApply, skipRestart });
    if (!forceApply && !applyRes.ok && (applyRes.skippedBlockedSha || applyRes.blockedGitState || applyRes.blockedSyntax || applyRes.blockedPreflight || this.state.status === 'dirty')) {
      if (!applyRes.blockedPreflight) {
        this._recordApplyFailure(applyRes.error || this.state.lastError || 'Update bị chặn lặp');
      }
    }
    return { ...applyRes, updated: Boolean(applyRes.ok), state: this.getState() };
  }

  /**
   * Immediately kick off an auto-update when a Swarm peer reports a newer semver
   * so Host and workers stay in sync without waiting for the polling interval.
   * When `fromHost` is true, workers interacting with the Swarm Host bypass
   * `config.autoUpdate === false` and defer cleanly if busy until `onTaskFinished()`.
   */
  notifyPeerVersion(peerVersion, { peerName = '', cooldownMs = 45_000, fromHost = false } = {}) {
    const cleanPeerVer = String(peerVersion || '').trim().replace(/^v/i, '');
    if (!/^\d+\.\d+\.\d+/.test(cleanPeerVer)) {
      return { triggered: false, reason: 'invalid_version' };
    }
    if (process.env.TUNLINK_DISABLE_AUTOUPDATE === '1') {
      return { triggered: false, reason: 'auto_update_env_disabled' };
    }
    if (!fromHost && this.getConfig()?.autoUpdate === false) {
      return { triggered: false, reason: 'auto_update_disabled' };
    }
    if (this._isPublisherSourceMachine()) {
      return { triggered: false, reason: 'publisher_source_machine' };
    }
    const runningVer = String(
      (typeof this.getAppVersion === 'function' ? this.getAppVersion() : '') ||
      this._readLocalPackageVersion() ||
      ''
    ).trim().replace(/^v/i, '');
    if (!runningVer || compareSemver(cleanPeerVer, runningVer) <= 0) {
      if (this._peerVersionMissBackoff?.version === cleanPeerVer || (this.state.hostAheadUnpushed && compareSemver(this.state.hostAheadUnpushed.version || '0.0.0', runningVer || '0.0.0') <= 0)) {
        this._peerVersionMissBackoff = { version: '', misses: 0, nextAllowedAt: 0 };
        this.state.hostAheadUnpushed = null;
      }
      return { triggered: false, reason: 'not_newer', peerVersion: cleanPeerVer, runningVer };
    }
    if (this.checking || this.isBusy?.()) {
      this._pendingPeerUpdate = {
        version: cleanPeerVer,
        peerName,
        fromHost: Boolean(fromHost || this._pendingPeerUpdate?.fromHost)
      };
      return { triggered: false, deferred: true, reason: 'busy', peerVersion: cleanPeerVer, runningVer };
    }
    const now = Date.now();
    // Reset backoff immediately if peer/Host moved to a newer version
    if (this._peerVersionMissBackoff?.version && this._peerVersionMissBackoff.version !== cleanPeerVer) {
      this._peerVersionMissBackoff = { version: '', misses: 0, nextAllowedAt: 0 };
      this.state.hostAheadUnpushed = null;
    }
    if (this._peerVersionMissBackoff?.version === cleanPeerVer && now < (this._peerVersionMissBackoff.nextAllowedAt || 0)) {
      return {
        triggered: false,
        reason: 'unpushed_backoff',
        peerVersion: cleanPeerVer,
        runningVer,
        nextAllowedAt: this._peerVersionMissBackoff.nextAllowedAt
      };
    }
    if (this._lastPeerVersionTriggerAt && (now - this._lastPeerVersionTriggerAt) < cooldownMs) {
      return { triggered: false, reason: 'cooldown' };
    }
    this._lastPeerVersionTriggerAt = now;
    const prevMisses = this._peerVersionMissBackoff?.version === cleanPeerVer ? (this._peerVersionMissBackoff.misses || 0) : 0;
    if (prevMisses === 0) {
      console.log(`[TunLink Updater] ${fromHost ? 'Host' : 'Peer'} ${peerName || 'Swarm'} đang chạy v${cleanPeerVer} (> v${runningVer}) — kích hoạt tự cập nhật ngay...`);
    }
    Promise.resolve(this.checkAndMaybeUpdate({
      trigger: fromHost ? 'host-work-sync' : 'peer-version',
      allowWhenAutoUpdateDisabled: Boolean(fromHost)
    }))
      .then((res) => {
        if (res?.updated || res?.restarting || res?.state?.available) {
          this._peerVersionMissBackoff = { version: '', misses: 0, nextAllowedAt: 0 };
          this.state.hostAheadUnpushed = null;
          return;
        }
        const misses = prevMisses + 1;
        const baseDelayMs = Math.min(300_000, 60_000 * Math.pow(2, Math.min(misses - 1, 3)));
        const jitterFactor = 0.85 + Math.random() * 0.30; // ±15% jitter avoids LAN fetch storms
        const nextAllowedAt = Date.now() + Math.round(baseDelayMs * jitterFactor);
        this._peerVersionMissBackoff = { version: cleanPeerVer, misses, nextAllowedAt };
        this.state.hostAheadUnpushed = {
          version: cleanPeerVer,
          peerName: peerName || (fromHost ? 'Host' : 'Swarm'),
          misses,
          checkedAt: new Date().toISOString(),
          nextCheckAt: new Date(nextAllowedAt).toISOString()
        };
        if (misses === 1) {
          console.log(`[TunLink Updater] ⏳ ${peerName || 'Host'} v${cleanPeerVer} chưa có trên GitHub/Host Cache — tạm lùi lịch kiểm tra (${Math.round(baseDelayMs / 1000)}s, tối đa 5 phút) để tránh spam fetch.`);
        }
      })
      .catch(() => {});
    return { triggered: true, fromHost: Boolean(fromHost), peerVersion: cleanPeerVer, runningVer };
  }

  notifyHostWorkVersion(hostVersion, opts = {}) {
    return this.notifyPeerVersion(hostVersion, { ...opts, fromHost: true });
  }

  getRecoveryPlan() {
    return readRecoveryPlan(this.dataDir);
  }

  async resetRecoveryPlanAndRetry({ trigger = 'manual-recovery-retry', forceApply = false } = {}) {
    resetRecoveryPlanForRetry(this.dataDir);
    this._resetApplyFailures();
    try { dismissSystemIncident(this.dataDir); } catch {}
    return await this.checkAndMaybeUpdate({
      trigger,
      forceApply,
      allowWhenAutoUpdateDisabled: true
    });
  }

  skipFailedUpdateVersion(targetSha = '') {
    const plan = skipBlockedTargetVersion(this.dataDir, targetSha);
    try { dismissSystemIncident(this.dataDir); } catch {}
    return plan;
  }

  onTaskFinished() {
    if (this.pendingApply && !this.isBusy()) {
      this.applyUpdateNow().catch(() => {});
      return;
    }
    if (this._pendingStaleRestart && !this.isBusy() && !this.checking) {
      this._pendingStaleRestart = false;
      Promise.resolve(this.checkAndMaybeUpdate({
        trigger: 'deferred-stale-restart',
        allowWhenAutoUpdateDisabled: true
      })).catch(() => {});
      return;
    }
    if (this._pendingPeerUpdate && !this.isBusy() && !this.checking) {
      const pending = this._pendingPeerUpdate;
      this._pendingPeerUpdate = null;
      Promise.resolve(this.checkAndMaybeUpdate({
        trigger: pending.fromHost ? 'host-work-sync' : 'peer-version',
        allowWhenAutoUpdateDisabled: Boolean(pending.fromHost)
      })).catch(() => {});
    }
  }
}
