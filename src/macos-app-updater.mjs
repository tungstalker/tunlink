/**
 * Atomic macOS TunLink.app Bundle Updater (zero npm runtime deps).
 *
 * Guarantees:
 * - Pre-swap SHA-256 verification (when expectedSha256 provided)
 * - Pre-swap architecture (arm64/x86_64) & strict `codesign --verify` check
 * - Atomic swap with `.bak` backup (never touches LaunchAgent `com.tunlink.server` Core 24/7)
 * - 10-15s post-launch healthcheck (Core `/api/health` 200, GUI process alive, no new `.ips` crash reports)
 * - Automatic rollback to `.bak` + relaunch of previous working app on any failure
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function verifyArtifactSha256(filePath, expectedSha256, { fsMod = fs } = {}) {
  const expected = String(expectedSha256 || '').trim().toLowerCase();
  if (!expected) return { ok: true, skipped: true, actualSha256: '', expectedSha256: '' };
  if (!filePath || !fsMod.existsSync(filePath)) {
    return { ok: false, actualSha256: '', expectedSha256: expected, error: 'Không tìm thấy file gói cập nhật để kiểm tra SHA-256.' };
  }
  const actual = crypto.createHash('sha256').update(fsMod.readFileSync(filePath)).digest('hex').toLowerCase();
  if (actual !== expected) {
    return {
      ok: false,
      actualSha256: actual,
      expectedSha256: expected,
      error: `Sai SHA-256 gói cập nhật (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`
    };
  }
  return { ok: true, actualSha256: actual, expectedSha256: expected };
}

export async function verifyMacAppBundle(appPath, {
  expectedArch = process.arch,
  execFileFn = execFileAsync,
  fsMod = fs,
  env = process.env
} = {}) {
  const binPath = path.join(appPath, 'Contents', 'MacOS', 'TunLink');
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (!fsMod.existsSync(binPath) || !fsMod.existsSync(plistPath)) {
    return { ok: false, error: 'Gói TunLink.app thiếu Contents/MacOS/TunLink hoặc Info.plist.' };
  }

  const wantedArch = expectedArch === 'x64' ? 'x86_64' : String(expectedArch || '').trim().toLowerCase();
  if (wantedArch) {
    let archText = '';
    try {
      const r = await execFileFn('lipo', ['-archs', binPath], { timeout: 5000, env });
      archText = String(r?.stdout || r?.stderr || '').toLowerCase();
    } catch {
      try {
        const r2 = await execFileFn('file', [binPath], { timeout: 5000, env });
        archText = String(r2?.stdout || r2?.stderr || '').toLowerCase();
      } catch {}
    }
    if (!archText || !archText.includes(wantedArch)) {
      return {
        ok: false,
        error: `Kiến trúc TunLink.app không khớp (${archText.trim() || 'unknown'}, cần ${wantedArch}).`
      };
    }
  }

  try {
    await execFileFn('codesign', ['--verify', '--strict', appPath], { timeout: 10000, env });
  } catch (err) {
    return {
      ok: false,
      error: `Chữ ký số TunLink.app không hợp lệ: ${String(err?.stderr || err?.message || err).trim().slice(0, 180)}`
    };
  }

  return { ok: true, binPath, arch: wantedArch };
}

export function findNewMacCrashReports(diagDir, sinceMs, { fsMod = fs, appPrefix = 'TunLink' } = {}) {
  if (!diagDir || !fsMod.existsSync(diagDir)) return [];
  const hits = [];
  try {
    for (const name of fsMod.readdirSync(diagDir)) {
      if (!name.startsWith(appPrefix) || !/\.(ips|crash)$/i.test(name)) continue;
      const full = path.join(diagDir, name);
      try {
        const st = fsMod.statSync(full);
        if (st.mtimeMs >= sinceMs) hits.push(full);
      } catch {}
    }
  } catch {}
  return hits;
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

async function swapWithOptionalSudo({ srcApp, dstApp, stageApp, backupApp, env, execFileFn, fsMod }) {
  try {
    fsMod.rmSync(stageApp, { recursive: true, force: true });
    await execFileFn('cp', ['-R', srcApp, stageApp], { timeout: 20000, env });
    fsMod.rmSync(backupApp, { recursive: true, force: true });
    if (fsMod.existsSync(dstApp)) fsMod.renameSync(dstApp, backupApp);
    fsMod.renameSync(stageApp, dstApp);
    await execFileFn('xattr', ['-dr', 'com.apple.quarantine', dstApp], { timeout: 5000, env }).catch(() => {});
    return { ok: true, usedSudo: false };
  } catch (err) {
    try { fsMod.rmSync(stageApp, { recursive: true, force: true }); } catch {}
    const msg = `${err?.code || ''} ${err?.stderr || ''} ${err?.message || ''}`;
    if (/EACCES|EPERM|permission denied/i.test(msg)) {
      const userName = (() => {
        try { return os.userInfo().username || ''; } catch { return process.env.USER || ''; }
      })();
      const chownCmd = userName ? ` && chown -R ${shellQuote(`${userName}:staff`)} ${shellQuote(dstApp)}` : '';
      const script =
        `rm -rf ${shellQuote(stageApp)} && cp -R ${shellQuote(srcApp)} ${shellQuote(stageApp)}` +
        ` && rm -rf ${shellQuote(backupApp)}` +
        ` && ([ -e ${shellQuote(dstApp)} ] && mv ${shellQuote(dstApp)} ${shellQuote(backupApp)} || true)` +
        ` && mv ${shellQuote(stageApp)} ${shellQuote(dstApp)}` +
        ` && (xattr -dr com.apple.quarantine ${shellQuote(dstApp)} || true)${chownCmd}`;
      await execFileFn('sudo', ['-n', 'sh', '-c', script], { timeout: 30000, env });
      return { ok: true, usedSudo: true };
    }
    throw err;
  }
}

async function restoreBackup({ dstApp, backupApp, usedSudo, env, execFileFn, fsMod, skipGuiLaunch }) {
  const failedApp = `${dstApp}.failed.${process.pid}`;
  if (usedSudo) {
    const script =
      `rm -rf ${shellQuote(failedApp)}` +
      ` && ([ -e ${shellQuote(dstApp)} ] && mv ${shellQuote(dstApp)} ${shellQuote(failedApp)} || true)` +
      ` && mv ${shellQuote(backupApp)} ${shellQuote(dstApp)}` +
      ` && (xattr -dr com.apple.quarantine ${shellQuote(dstApp)} || true)` +
      ` && rm -rf ${shellQuote(failedApp)}`;
    await execFileFn('sudo', ['-n', 'sh', '-c', script], { timeout: 25000, env }).catch(() => {});
  } else {
    try {
      fsMod.rmSync(failedApp, { recursive: true, force: true });
      if (fsMod.existsSync(dstApp)) fsMod.renameSync(dstApp, failedApp);
      fsMod.renameSync(backupApp, dstApp);
      await execFileFn('xattr', ['-dr', 'com.apple.quarantine', dstApp], { timeout: 5000, env }).catch(() => {});
      fsMod.rmSync(failedApp, { recursive: true, force: true });
    } catch {}
  }
  if (!skipGuiLaunch) {
    await execFileFn('open', ['-a', dstApp], { timeout: 8000, env }).catch(() => {});
  }
}

export async function atomicUpdateMacAppBundle({
  srcApp,
  dstApp,
  zipPath = '',
  expectedSha256 = '',
  expectedArch = process.arch,
  healthUrl = 'http://127.0.0.1:48788/api/health',
  healthcheckDurationMs = 12000,
  pollIntervalMs = 2000,
  skipGuiLaunch = false,
  diagDir = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports'),
  env = process.env,
  fsMod = fs,
  execFileFn = execFileAsync,
  fetchFn = globalThis.fetch,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  // 1. Pre-swap SHA-256 verification
  if (expectedSha256 && zipPath) {
    const shaRes = verifyArtifactSha256(zipPath, expectedSha256, { fsMod });
    if (!shaRes.ok) {
      return { ok: false, rolledBack: false, stage: 'sha256', reason: shaRes.error };
    }
  }

  // 2. Pre-swap architecture & strict codesign verification
  const bundleCheck = await verifyMacAppBundle(srcApp, { expectedArch, execFileFn, fsMod, env });
  if (!bundleCheck.ok) {
    return { ok: false, rolledBack: false, stage: 'verify', reason: bundleCheck.error };
  }

  // 3. Atomic swap with `.bak` backup
  const stageApp = `${dstApp}.new.${process.pid}`;
  const backupApp = `${dstApp}.bak`;
  const hadPrevious = fsMod.existsSync(dstApp);
  let swapRes;
  try {
    swapRes = await swapWithOptionalSudo({ srcApp, dstApp, stageApp, backupApp, env, execFileFn, fsMod });
  } catch (err) {
    return { ok: false, rolledBack: false, stage: 'swap', reason: `Không hoán đổi được TunLink.app: ${err?.message || err}` };
  }

  // 4. Launch new GUI (never touch LaunchAgent com.tunlink.server Core 24/7)
  const launchStartedAt = Date.now();
  if (!skipGuiLaunch) {
    await execFileFn('pkill', ['-x', 'TunLink'], { timeout: 4000, env }).catch(() => {});
    await sleepFn(Math.min(500, pollIntervalMs));
    try {
      await execFileFn('open', ['-n', '-a', dstApp], { timeout: 8000, env });
    } catch (err) {
      if (hadPrevious && fsMod.existsSync(backupApp)) {
        await restoreBackup({ dstApp, backupApp, usedSudo: swapRes.usedSudo, env, execFileFn, fsMod, skipGuiLaunch });
        return {
          ok: false,
          rolledBack: true,
          stage: 'launch',
          reason: `Không mở được TunLink.app mới (${err?.message || err}) — đã tự rollback về .bak.`,
          crashReports: []
        };
      }
      return { ok: false, rolledBack: false, stage: 'launch', reason: `Không mở được TunLink.app mới: ${err?.message || err}` };
    }
  }

  // 5. Healthcheck window (10-15s): Core `/api/health` 200, GUI alive, zero new `.ips` crash reports
  const totalWait = Math.max(0, Number(healthcheckDurationMs) || 0);
  const stepMs = Math.max(50, Number(pollIntervalMs) || 2000);
  const deadline = Date.now() + totalWait;
  let failureReason = '';
  let crashReports = [];

  while (true) {
    if (!skipGuiLaunch) {
      crashReports = findNewMacCrashReports(diagDir, launchStartedAt, { fsMod });
      if (crashReports.length > 0) {
        failureReason = `Phát hiện crash report mới (${path.basename(crashReports[0])}).`;
        break;
      }
      let guiAlive = false;
      try {
        await execFileFn('pgrep', ['-x', 'TunLink'], { timeout: 3000, env });
        guiAlive = true;
      } catch {}
      if (!guiAlive) {
        failureReason = 'Tiến trình TunLink.app mới đã thoát/crash trong thời gian healthcheck.';
        break;
      }
    }

    if (typeof fetchFn === 'function' && healthUrl) {
      let coreOk = false;
      try {
        const res = await fetchFn(healthUrl, { signal: AbortSignal.timeout(2500) });
        coreOk = Boolean(res && res.status === 200);
      } catch {}
      if (!coreOk) {
        failureReason = `Core healthcheck thất bại tại ${healthUrl}.`;
        break;
      }
    }

    if (Date.now() >= deadline) break;
    await sleepFn(Math.min(stepMs, Math.max(50, deadline - Date.now())));
  }

  // 6. Auto-rollback on failure
  if (failureReason) {
    if (!skipGuiLaunch) {
      await execFileFn('pkill', ['-x', 'TunLink'], { timeout: 4000, env }).catch(() => {});
    }
    if (hadPrevious && fsMod.existsSync(backupApp)) {
      await restoreBackup({ dstApp, backupApp, usedSudo: swapRes.usedSudo, env, execFileFn, fsMod, skipGuiLaunch });
      return {
        ok: false,
        rolledBack: true,
        stage: 'healthcheck',
        reason: `${failureReason} Đã tự động rollback về bản cũ (.bak) và mở lại.`,
        crashReports
      };
    }
    return { ok: false, rolledBack: false, stage: 'healthcheck', reason: failureReason, crashReports };
  }

  // 7. Healthy — clean `.bak`
  if (swapRes.usedSudo) {
    await execFileFn('sudo', ['-n', 'rm', '-rf', backupApp], { timeout: 10000, env }).catch(() => {});
  } else {
    try { fsMod.rmSync(backupApp, { recursive: true, force: true }); } catch {}
  }
  return { ok: true, rolledBack: false, appPath: dstApp };
}
