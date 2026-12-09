import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR, DATA_DIR } from './config.mjs';
import {
  stageHostUpdateBundle,
  getHostUpdateManifest,
  getUpdateCacheDir,
  writeUpdateTransaction,
  readSystemIncident
} from './update-mirror.mjs';

const execFileAsync = promisify(execFile);
export const UPDATE_RESTART_CODE = 75;

const SAFE_GIT_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{3,63}$/;

let cachedGitBin = null;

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

  const candidates = ['git'];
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

async function runGit(gitBin, args, cwd = ROOT_DIR, timeoutMs = 25000) {
  const { stdout, stderr } = await execFileAsync(gitBin, args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never'
    }
  });
  return { stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
}

function parseGitHubOwnerRepo(remoteUrl) {
  const s = String(remoteUrl || '').trim();
  const m = s.match(/github\.com[:/]([^/\s]+)\/([^/\s.]+?)(?:\.git)?$/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

export class AutoUpdater {
  constructor({
    getConfig,
    saveConfig = null,
    isBusy,
    onBeforeRestart,
    repoDir = ROOT_DIR,
    dataDir = DATA_DIR,
    getHostUpdateSource = null,
    getTunnelSnapshot = null,
    getAppVersion = null
  }) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.isBusy = isBusy;
    this.onBeforeRestart = onBeforeRestart;
    this.repoDir = repoDir;
    this.dataDir = dataDir;
    this.getHostUpdateSource = getHostUpdateSource;
    this.getTunnelSnapshot = getTunnelSnapshot;
    this.getAppVersion = getAppVersion;
    this.timer = null;
    this.checking = false;
    this.pendingApply = false;
    this._pendingHostManifest = null;
    this.state = {
      available: false,
      gitFound: false,
      isGitRepo: false,
      branch: 'main',
      detached: false,
      currentCommit: null,
      remoteCommit: null,
      behindCount: 0,
      latestMessage: null,
      remoteUrl: null,
      updateSource: 'github',
      hostSourceName: null,
      hostMirror: getHostUpdateManifest(this.dataDir),
      status: 'idle', // idle | checking | up-to-date | update-available | updating | rolling-back | restarting | dirty | unsupported | error
      lastCheckedAt: null,
      lastError: null
    };
  }

  getState() {
    const cfg = this.getConfig() || {};
    return {
      ...this.state,
      hostMirror: this.state.hostMirror || getHostUpdateManifest(this.dataDir),
      lastIncident: readSystemIncident(this.dataDir),
      autoUpdate: cfg.autoUpdate !== false,
      intervalMin: Number(cfg.autoUpdateIntervalMin) || 10,
      pinnedVersion: cfg.pinnedVersion || null,
      supervised: process.env.TUNLINK_SUPERVISED === '1'
    };
  }

  async stageLocalCache() {
    const gitBin = await findGitBinary();
    if (!gitBin) {
      return { ok: false, available: false, error: 'Không tìm thấy Git.' };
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
    return res;
  }

  start() {
    // Initial check shortly after startup (12s delay so startup stays fast)
    setTimeout(() => {
      if (this.getConfig().autoUpdate !== false) {
        this.checkAndMaybeUpdate({ trigger: 'startup' }).catch(() => {});
      } else {
        this.checkForUpdates().catch(() => {});
      }
    }, 12000);

    this.scheduleLoop();
  }

  scheduleLoop() {
    if (this.timer) clearInterval(this.timer);
    const intervalMin = Math.max(1, Number(this.getConfig().autoUpdateIntervalMin) || 10);
    this.timer = setInterval(() => {
      if (this.getConfig().autoUpdate !== false) {
        this.checkAndMaybeUpdate({ trigger: 'scheduled' }).catch(() => {});
      }
    }, intervalMin * 60 * 1000);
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
    let branch = 'main';
    try {
      const bRes = await runGit(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], this.repoDir);
      if (bRes.stdout && bRes.stdout !== 'HEAD') {
        branch = bRes.stdout;
      } else {
        detached = true;
        // Resolve default branch from origin/HEAD when detached (e.g. after rollback)
        try {
          const sym = await runGit(gitBin, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], this.repoDir);
          if (sym.stdout) branch = sym.stdout.replace(/^origin\//, '');
        } catch {
          branch = this.state.branch && this.state.branch !== 'HEAD' ? this.state.branch : 'main';
        }
      }
    } catch {
      branch = 'main';
    }
    return { branch, detached };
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
    for (const f of ['start-tunlink.sh', 'setup-ubuntu.sh', 'update-tunlink.sh']) {
      const full = path.join(this.repoDir, f);
      if (fs.existsSync(full)) {
        try { fs.chmodSync(full, 0o755); } catch {}
      }
    }
  }

  _scheduleRestart() {
    setTimeout(async () => {
      try {
        if (typeof this.onBeforeRestart === 'function') await this.onBeforeRestart();
      } catch {}
      process.exit(UPDATE_RESTART_CODE);
    }, 800);
  }

  async checkForUpdates() {
    if (this.checking) return this.getState();
    this.checking = true;
    this.state.status = 'checking';
    this.state.lastError = null;

    try {
      const gitBin = await findGitBinary();
      if (!gitBin) {
        this.state.gitFound = false;
        this.state.status = 'unsupported';
        this.state.lastError = 'Không tìm thấy Git trên máy.';
        return this.getState();
      }
      this.state.gitFound = true;

      if (!fs.existsSync(path.join(this.repoDir, '.git'))) {
        this.state.isGitRepo = false;
        this.state.status = 'unsupported';
        this.state.lastError = 'Thư mục không phải Git repository.';
        return this.getState();
      }
      this.state.isGitRepo = true;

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

      // 1. Check Host's pre-staged local update cache first (faster LAN / survives offline GitHub for Clients!)
      if (typeof this.getHostUpdateSource === 'function') {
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

      // 2. Fetch from GitHub origin cleanly (no interactive prompt)
      await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--tags', '--quiet'], this.repoDir, 25000);

      const remoteRes = await runGit(gitBin, ['rev-parse', '--short', `origin/${branch}`], this.repoDir);
      this.state.remoteCommit = remoteRes.stdout;

      const countRes = await runGit(gitBin, ['rev-list', '--count', `HEAD..origin/${branch}`], this.repoDir);
      const behind = Number(countRes.stdout) || 0;
      this.state.behindCount = behind;
      this.state.available = behind > 0;

      if (behind > 0) {
        const msgRes = await runGit(gitBin, ['log', '-1', '--pretty=%s', `origin/${branch}`], this.repoDir);
        this.state.latestMessage = msgRes.stdout;
        this.state.status = 'update-available';
      } else {
        this.state.latestMessage = null;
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
    const gitBin = await findGitBinary();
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

    const gitBin = await findGitBinary();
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
      const detectedVer = versionLabel || extractVersionFromCommit(msg, '') || shortSha;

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
      this.pendingApply = true;
      return { ok: false, deferred: true, message: 'Máy đang chạy tác vụ, sẽ tự cập nhật ngay khi chạy xong.' };
    }

    const gitBin = await findGitBinary();
    if (!gitBin) return { ok: false, error: 'Không tìm thấy Git.' };

    this.state.status = 'updating';
    try {
      const { branch, detached } = await this._resolveBranch(gitBin);
      this.state.branch = branch;
      const prevHeadFull = (await runGit(gitBin, ['rev-parse', 'HEAD'], this.repoDir)).stdout;
      const prevVer = typeof this.getAppVersion === 'function' ? (this.getAppVersion() || '') : '';
      const incident = readSystemIncident(this.dataDir);
      const blockedFailedSha = incident?.blockedFailedSha || '';

      let appliedFromHost = false;
      const pendingHost = this._pendingHostManifest;
      if (pendingHost?.manifest?.commitSha && pendingHost?.hostSrc?.fetch) {
        if (!forceApply && blockedFailedSha && pendingHost.manifest.commitSha === blockedFailedSha) {
          this.state.status = 'error';
          this.state.lastError = `Bỏ qua bản ${pendingHost.manifest.shortSha || ''} vì từng gây lỗi rollback trước đó.`;
          return { ok: false, skippedBlockedSha: true, error: this.state.lastError };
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
            await runGit(gitBin, ['reset', '--hard', 'refs/remotes/tunlink-host/main'], this.repoDir, 30000);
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
        await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--tags', '--quiet'], this.repoDir, 25000);
        const targetRemoteSha = (await runGit(gitBin, ['rev-parse', `origin/${branch}`], this.repoDir)).stdout;
        if (!forceApply && blockedFailedSha && targetRemoteSha === blockedFailedSha) {
          this.state.status = 'error';
          this.state.lastError = `Bỏ qua bản ${targetRemoteSha.slice(0, 7)} vì từng gây lỗi rollback trước đó.`;
          return { ok: false, skippedBlockedSha: true, error: this.state.lastError };
        }

        const isPullOnlyRuntime = await this._isPullOnlyRuntime(gitBin);
        const dirtyRes = await runGit(gitBin, ['status', '--porcelain', '--untracked-files=no'], this.repoDir);
        const hasDirtyTracked = Boolean(dirtyRes.stdout);

        if (detached) {
          // Re-attach cleanly from rolled-back detached HEAD back onto origin/<branch>
          await runGit(gitBin, ['checkout', '-B', branch, `origin/${branch}`], this.repoDir, 30000);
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

          // Pull-Only runtime (Ubuntu/User PC), manual click, or metadata-only/zero-diff working tree -> sync cleanly (data/ is gitignored!)
          if (forceApply || matchesRemote || isPullOnlyRuntime || onlyMetadataDirty) {
            await runGit(gitBin, ['reset', '--hard', `origin/${branch}`], this.repoDir, 30000);
          } else {
            this.state.status = 'dirty';
            this.state.lastError = 'Có chỉnh sửa cục bộ chưa đồng bộ. Hãy bấm nút "🔄 Cập nhật" để đồng bộ theo bản GitHub (không mất data cá nhân).';
            return { ok: false, error: this.state.lastError };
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

      // SYNTAX GUARD: Never restart into a broken/corrupted JS/MJS commit!
      const syn = await verifyRepoJsSyntax(this.repoDir);
      if (!syn.ok) {
        await runGit(gitBin, ['reset', '--hard', prevHeadFull], this.repoDir, 30000).catch(() => {});
        this._restoreExecPermissions();
        this.state.status = 'error';
        this.state.lastError = `🛡️ Đã chặn bản cập nhật lỗi cú pháp (${syn.file}) và tự hoàn tác về bản ổn định!`;
        console.error('[TunLink Updater]', this.state.lastError, syn.error);
        return { ok: false, blockedSyntax: true, error: this.state.lastError };
      }

      // Clear pinned rollback state once back on latest main
      const cfg = this.getConfig();
      if (cfg && cfg.pinnedVersion) {
        cfg.pinnedVersion = null;
        if (typeof this.saveConfig === 'function') this.saveConfig(cfg);
      }

      const newHeadFull = (await runGit(gitBin, ['rev-parse', 'HEAD'], this.repoDir)).stdout;
      const newHead = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir);
      let newPkgVer = prevVer;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(this.repoDir, 'package.json'), 'utf8'));
        if (pkg?.version) newPkgVer = String(pkg.version);
      } catch {}

      if (!skipRestart && prevHeadFull !== newHeadFull) {
        const tunnelSnap = typeof this.getTunnelSnapshot === 'function' ? this.getTunnelSnapshot() : null;
        writeUpdateTransaction(this.dataDir, {
          id: `upd-${Date.now()}`,
          status: 'verifying',
          fromSha: prevHeadFull,
          fromVersion: prevVer,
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
      if (!skipRestart) {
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
      this.state.lastError = (err.stderr || err.message || 'Lỗi git pull').slice(0, 240);
      return { ok: false, error: this.state.lastError };
    }
  }

  async checkAndMaybeUpdate({ forceApply = false, trigger = 'manual' } = {}) {
    const info = await this.checkForUpdates();
    if (!forceApply && this._isPublisherSourceMachine()) {
      return { ok: true, updated: false, skippedPublisher: true, state: info };
    }
    if (!info.available && !info.detached) {
      return { ok: true, updated: false, state: info };
    }
    const shouldApply = forceApply || this.getConfig().autoUpdate !== false;
    if (!shouldApply) {
      return { ok: true, updated: false, state: info };
    }
    console.log(`[TunLink Updater] Phát hiện bản mới từ GitHub (+${info.behindCount} commit, trigger=${trigger}): ${info.latestMessage || ''}`);
    const applyRes = await this.applyUpdateNow({ forceApply });
    return { ...applyRes, updated: Boolean(applyRes.ok), state: this.getState() };
  }

  onTaskFinished() {
    if (this.pendingApply && !this.isBusy()) {
      this.applyUpdateNow().catch(() => {});
    }
  }
}
