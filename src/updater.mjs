import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR } from './config.mjs';

const execFileAsync = promisify(execFile);
export const UPDATE_RESTART_CODE = 75;

let cachedGitBin = null;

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
    // Also detect portable git inside %LOCALAPPDATA%\hermes\tools\git-*\cmd\git.exe or GitHub Desktop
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

async function runGit(gitBin, args, cwd = ROOT_DIR, timeoutMs = 20000) {
  const { stdout, stderr } = await execFileAsync(gitBin, args, {
    cwd,
    timeout: timeoutMs,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never'
    }
  });
  return { stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
}

export class AutoUpdater {
  constructor({ getConfig, isBusy, onBeforeRestart, repoDir = ROOT_DIR }) {
    this.getConfig = getConfig;
    this.isBusy = isBusy;
    this.onBeforeRestart = onBeforeRestart;
    this.repoDir = repoDir;
    this.timer = null;
    this.checking = false;
    this.pendingApply = false;
    this.state = {
      available: false,
      gitFound: false,
      isGitRepo: false,
      branch: 'main',
      currentCommit: null,
      remoteCommit: null,
      behindCount: 0,
      latestMessage: null,
      status: 'idle', // idle | checking | up-to-date | update-available | updating | restarting | dirty | unsupported | error
      lastCheckedAt: null,
      lastError: null
    };
  }

  getState() {
    const cfg = this.getConfig();
    return {
      ...this.state,
      autoUpdate: cfg.autoUpdate !== false,
      intervalMin: cfg.autoUpdateIntervalMin || 10,
      supervised: process.env.TUNLINK_SUPERVISED === '1'
    };
  }

  start() {
    // Initial check shortly after startup (15s delay so startup stays fast)
    setTimeout(() => {
      if (this.getConfig().autoUpdate !== false) {
        this.checkAndMaybeUpdate({ trigger: 'startup' }).catch(() => {});
      }
    }, 15000);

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
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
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

      const branchRes = await runGit(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], this.repoDir);
      const branch = branchRes.stdout || 'main';
      this.state.branch = branch;

      const headRes = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir);
      this.state.currentCommit = headRes.stdout;

      // Fetch from origin cleanly (no interactive prompt)
      await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--quiet'], this.repoDir, 25000);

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

  async applyUpdateNow({ forceApply = false } = {}) {
    if (this.isBusy()) {
      this.pendingApply = true;
      return { ok: false, deferred: true, message: 'Máy đang chạy tác vụ, sẽ tự cập nhật ngay khi chạy xong.' };
    }

    const gitBin = await findGitBinary();
    if (!gitBin) return { ok: false, error: 'Không tìm thấy Git.' };

    this.state.status = 'updating';
    try {
      const branch = this.state.branch || 'main';
      await runGit(gitBin, ['-c', 'credential.helper=', 'fetch', 'origin', branch, '--quiet'], this.repoDir, 25000);

      // Detect whether this folder is a Pull-Only personal runtime (push locked) vs dev publish repo
      let isPullOnlyRuntime = false;
      try {
        const pushUrlRes = await runGit(gitBin, ['remote', 'get-url', '--push', 'origin'], this.repoDir);
        isPullOnlyRuntime = /PUSH_DISABLED/i.test(pushUrlRes.stdout || '');
      } catch {}

      // Check tracked files only (data/ is ALWAYS gitignored and never touched by git reset/pull!)
      const dirtyRes = await runGit(gitBin, ['status', '--porcelain', '--untracked-files=no'], this.repoDir);
      const hasDirtyTracked = Boolean(dirtyRes.stdout);

      if (hasDirtyTracked) {
        // Check if working tree already matches origin/branch (e.g. CRLF/chmod diffs or freshly pushed code)
        let matchesRemote = false;
        try {
          await runGit(gitBin, ['diff', '--ignore-cr-at-eol', '--quiet', `origin/${branch}`], this.repoDir);
          matchesRemote = true;
        } catch {}

        // Manual click ("Cập nhật" -> forceApply) OR zero-diff working tree -> sync cleanly to origin/branch
        // (data/ is gitignored and NEVER touched!). Background auto-update still protects unpushed local edits.
        if (forceApply || matchesRemote) {
          await runGit(gitBin, ['reset', '--hard', `origin/${branch}`], this.repoDir, 30000);
        } else {
          this.state.status = 'dirty';
          this.state.lastError = 'Có chỉnh sửa cục bộ chưa đồng bộ. Hãy bấm nút "🔄 Cập nhật" để đồng bộ theo bản GitHub (không mất data cá nhân).';
          return { ok: false, error: this.state.lastError };
        }
      } else {
        try {
          await runGit(gitBin, ['-c', 'credential.helper=', 'pull', '--ff-only', 'origin', branch], this.repoDir, 30000);
        } catch (pullErr) {
          if (forceApply || isPullOnlyRuntime) {
            await runGit(gitBin, ['reset', '--hard', `origin/${branch}`], this.repoDir, 30000);
          } else {
            throw pullErr;
          }
        }
      }

      // Restore +x on shell scripts on Linux/macOS
      if (process.platform !== 'win32') {
        for (const f of ['start-tunlink.sh', 'setup-ubuntu.sh', 'update-tunlink.sh']) {
          const full = path.join(this.repoDir, f);
          if (fs.existsSync(full)) {
            try { fs.chmodSync(full, 0o755); } catch {}
          }
        }
      }

      const newHead = await runGit(gitBin, ['rev-parse', '--short', 'HEAD'], this.repoDir);
      this.state.currentCommit = newHead.stdout;
      this.state.behindCount = 0;
      this.state.available = false;
      this.state.status = 'restarting';
      this.pendingApply = false;

      console.log(`[TunLink Updater] Đã cập nhật lên commit ${newHead.stdout}! Đang khởi động lại TunLink...`);

      // Give caller 800ms to receive JSON response before exiting with UPDATE_RESTART_CODE
      setTimeout(async () => {
        try {
          if (typeof this.onBeforeRestart === 'function') await this.onBeforeRestart();
        } catch {}
        process.exit(UPDATE_RESTART_CODE);
      }, 800);

      return {
        ok: true,
        restarting: true,
        commit: newHead.stdout,
        message: `Đã cập nhật lên bản mới (${newHead.stdout})! TunLink đang tự khởi động lại...`
      };
    } catch (err) {
      this.state.status = 'error';
      this.state.lastError = (err.stderr || err.message || 'Lỗi git pull').slice(0, 240);
      return { ok: false, error: this.state.lastError };
    }
  }

  async checkAndMaybeUpdate({ forceApply = false, trigger = 'manual' } = {}) {
    const info = await this.checkForUpdates();
    if (!info.available) {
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
