import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SUDOERS_DROPIN_PATH = '/etc/sudoers.d/tunlink-swarm';
export const MACOS_SUDOERS_DROPIN_PATH = '/etc/sudoers.d/tunlink';
export const MACOS_LAUNCH_DAEMON_PATH = '/Library/LaunchDaemons/com.tunlink.agent.plist';
export const DEFAULT_ADMIN_AUDIT_LOG_PATH = path.join(os.homedir(), '.tunlink', 'admin-audit.log');

const SAFE_USERNAME_RE = /^[a-zA-Z0-9._-]+$/;

let cachedAdminStatus = { at: 0, key: '', data: null };

export function invalidateAdminPrivilegeCache() {
  cachedAdminStatus = { at: 0, key: '', data: null };
}

function resolveUsername() {
  try {
    return String(os.userInfo().username || '').trim();
  } catch {
    return String(process.env.USER || process.env.LOGNAME || process.env.USERNAME || '').trim();
  }
}

export function buildLinuxSudoersContent(username) {
  const cleanUser = String(username || resolveUsername() || '').trim();
  if (!cleanUser || !SAFE_USERNAME_RE.test(cleanUser)) {
    throw new Error(`Invalid Linux username for sudoers rule: "${cleanUser}"`);
  }
  return `${cleanUser} ALL=(ALL) NOPASSWD: ALL\n`;
}

export function buildLinuxSudoersBootstrapCommand(username) {
  const cleanUser = String(username || resolveUsername() || '').trim();
  if (!cleanUser || !SAFE_USERNAME_RE.test(cleanUser)) {
    throw new Error(`Invalid Linux username for sudoers command: "${cleanUser}"`);
  }
  return `TMP=$(mktemp) && printf '%s ALL=(ALL) NOPASSWD: ALL\\n' '${cleanUser}' > "$TMP" && sudo visudo -cf "$TMP" && sudo install -m 0440 "$TMP" ${SUDOERS_DROPIN_PATH} && rm -f "$TMP"`;
}

export function buildAdminBootstrapCommand({
  platform = process.platform,
  username = resolveUsername(),
  appDir = process.cwd()
} = {}) {
  if (platform === 'darwin') {
    return `TUNLINK_FULL_CONTROL=1 bash "${appDir}/setup-macos.sh"`;
  }
  if (platform === 'win32') {
    return `powershell -ExecutionPolicy Bypass -File "${appDir}\\setup-windows.ps1"`;
  }
  return buildLinuxSudoersBootstrapCommand(username);
}

export async function detectAdminPrivileged({
  platform = process.platform,
  username = resolveUsername(),
  appDir = process.cwd(),
  execFileFn = execFileAsync,
  fsMod = fs,
  uid = typeof process.getuid === 'function' ? process.getuid() : 1000,
  force = false
} = {}) {
  const cacheKey = `${platform}|${username}|${uid}`;
  if (!force && cachedAdminStatus.data && cachedAdminStatus.key === cacheKey && Date.now() - cachedAdminStatus.at < 15_000) {
    return cachedAdminStatus.data;
  }

  let adminPrivileged = false;
  let method = 'none';
  let sudoersInstalled = false;
  let launchDaemonInstalled = false;
  const bootstrapCommand = buildAdminBootstrapCommand({ platform, username, appDir });

  if (platform === 'linux') {
    try { sudoersInstalled = Boolean(fsMod.existsSync(SUDOERS_DROPIN_PATH)); } catch {}
    if (uid === 0) {
      adminPrivileged = true;
      method = 'root';
    } else {
      try {
        await execFileFn('sudo', ['-n', 'true'], { timeout: 1500 });
        adminPrivileged = true;
        method = sudoersInstalled ? 'sudoers-nopasswd' : 'sudo-nopasswd';
      } catch {}
    }
  } else if (platform === 'darwin') {
    try {
      sudoersInstalled = Boolean(
        fsMod.existsSync(SUDOERS_DROPIN_PATH) || fsMod.existsSync(MACOS_SUDOERS_DROPIN_PATH)
      );
    } catch {}
    try { launchDaemonInstalled = Boolean(fsMod.existsSync(MACOS_LAUNCH_DAEMON_PATH)); } catch {}
    if (uid === 0) {
      adminPrivileged = true;
      method = launchDaemonInstalled ? 'launchdaemon-root' : 'root';
    } else {
      try {
        await execFileFn('sudo', ['-n', 'true'], { timeout: 1500 });
        adminPrivileged = true;
        method = sudoersInstalled ? 'sudoers-nopasswd' : 'sudo-nopasswd';
      } catch {}
    }
  } else if (platform === 'win32') {
    try {
      await execFileFn('net', ['session'], { timeout: 2000, windowsHide: true });
      adminPrivileged = true;
      method = 'windows-admin';
    } catch {}
  }

  const result = {
    admin_privileged: adminPrivileged,
    method,
    sudoersInstalled,
    launchDaemonInstalled,
    bootstrapCommand
  };
  cachedAdminStatus = { at: Date.now(), key: cacheKey, data: result };
  return result;
}

export async function bootstrapLinuxAdminPrivilege({
  username = resolveUsername(),
  sudoPassword = '',
  platform = process.platform,
  uid = typeof process.getuid === 'function' ? process.getuid() : 1000,
  execFileFn = execFileAsync,
  spawnFn = spawn,
  fsMod = fs
} = {}) {
  if (platform !== 'linux') {
    return {
      ok: false,
      admin_privileged: false,
      needsManualBootstrap: true,
      bootstrapCommand: buildAdminBootstrapCommand({ platform, username }),
      error: `Bootstrap sudoers chỉ áp dụng trên Linux (OS hiện tại: ${platform}).`
    };
  }

  const cleanUser = String(username || resolveUsername() || '').trim();
  const bootstrapCommand = buildLinuxSudoersBootstrapCommand(cleanUser);
  const current = await detectAdminPrivileged({ platform, username: cleanUser, execFileFn, fsMod, uid, force: true });
  if (current.admin_privileged) {
    return {
      ok: true,
      alreadyEnabled: true,
      admin_privileged: true,
      method: current.method,
      sudoersPath: SUDOERS_DROPIN_PATH,
      bootstrapCommand
    };
  }

  if (uid !== 0 && !sudoPassword) {
    return {
      ok: false,
      needsManualBootstrap: true,
      admin_privileged: false,
      bootstrapCommand,
      message: 'Chạy 1 lần lệnh bootstrap dưới đây trong Terminal để bật sudo NOPASSWD đã kiểm tra qua visudo -cf.'
    };
  }

  const content = buildLinuxSudoersContent(cleanUser);
  const tmpFile = path.join(os.tmpdir(), `tunlink-sudoers-${process.pid}-${Date.now()}`);
  try {
    fsMod.writeFileSync(tmpFile, content, { encoding: 'utf8', mode: 0o600 });
    if (uid === 0) {
      await execFileFn('visudo', ['-cf', tmpFile], { timeout: 4000 });
      await execFileFn('install', ['-m', '0440', tmpFile, SUDOERS_DROPIN_PATH], { timeout: 4000 });
    } else {
      const cmd = `visudo -cf "${tmpFile}" && install -m 0440 "${tmpFile}" "${SUDOERS_DROPIN_PATH}"`;
      const runRes = await new Promise((resolve) => {
        const child = spawnFn('sudo', ['-S', '-p', '', '/bin/bash', '-c', cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
        let stderr = '';
        child.stdin?.on?.('error', () => {});
        child.stderr?.on?.('data', (d) => { stderr = (stderr + String(d)).slice(-1500); });
        child.on('error', (err) => resolve({ ok: false, error: err.message }));
        child.on('exit', (code) => resolve({ ok: code === 0, error: stderr.trim() || `exit ${code}` }));
        child.stdin?.write?.(`${sudoPassword}\n`);
        child.stdin?.end?.();
      });
      if (!runRes.ok) {
        return {
          ok: false,
          admin_privileged: false,
          needsManualBootstrap: true,
          bootstrapCommand,
          error: runRes.error || 'Không thể cài /etc/sudoers.d/tunlink-swarm.'
        };
      }
    }
    invalidateAdminPrivilegeCache();
    return {
      ok: true,
      admin_privileged: true,
      method: 'sudoers-nopasswd',
      sudoersPath: SUDOERS_DROPIN_PATH,
      bootstrapCommand
    };
  } finally {
    try {
      if (fsMod.existsSync(tmpFile)) fsMod.unlinkSync(tmpFile);
    } catch {}
  }
}

export function redactAuditText(input) {
  let out = String(input || '');
  out = out.replace(/(--password\s+)(\S+)/gi, '$1<redacted>');
  out = out.replace(/(\/pass:\s*)(\S+)/gi, '$1<redacted>');
  out = out.replace(/(\/p:\s*)(\S+)/gi, '$1<redacted>');
  out = out.replace(/\b(password|passwd|pass|swarm_rd_pass|swarm_rdp_pass|token|secret)\s*([=:])\s*([^\s,;]+)/gi, '$1$2<redacted>');
  out = out.replace(/(Bearer\s+)([A-Za-z0-9._~+/=-]+)/gi, '$1<redacted>');
  out = out.replace(/enc:v1:[a-fA-F0-9]+:[a-fA-F0-9]+:[a-fA-F0-9]*/g, '<redacted-enc>');
  return out.slice(0, 600);
}

export function appendAdminAuditLog({
  action,
  callerNodeId = '',
  callerNodeName = '',
  targetNodeId = '',
  detail = '',
  exitCode = 0,
  ok = true,
  logPath = DEFAULT_ADMIN_AUDIT_LOG_PATH,
  fsMod = fs
} = {}) {
  try {
    const dir = path.dirname(logPath);
    fsMod.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const entry = {
      ts: new Date().toISOString(),
      callerNodeId: String(callerNodeId || ''),
      callerNodeName: String(callerNodeName || ''),
      targetNodeId: String(targetNodeId || ''),
      action: String(action || 'unknown'),
      detail: redactAuditText(detail),
      exitCode: Number.isFinite(Number(exitCode)) ? Number(exitCode) : 0,
      ok: Boolean(ok)
    };
    fsMod.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    return entry;
  } catch {
    return null;
  }
}

export function readAdminAuditLog({
  limit = 50,
  logPath = DEFAULT_ADMIN_AUDIT_LOG_PATH,
  fsMod = fs
} = {}) {
  try {
    if (!fsMod.existsSync(logPath)) return [];
    const max = Math.max(1, Math.min(500, Number(limit) || 50));
    const lines = String(fsMod.readFileSync(logPath, 'utf8') || '')
      .split(/\r?\n/)
      .filter(Boolean);
    return lines.slice(-max).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean).reverse();
  } catch {
    return [];
  }
}
