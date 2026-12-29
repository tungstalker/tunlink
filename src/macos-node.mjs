/**
 * Dedicated macOS Node Support Module for TunLink.
 *
 * Covers:
 * - Standard macOS PATH & non-interactive sudo execution (zero hangs, structured OS_PERMISSION_MISSING)
 * - Gatekeeper quarantine stripping (xattr -dr com.apple.quarantine)
 * - Pure-JS plist parser & rich `/Volumes/*` disk scanner (APFS/ExFAT/HFS+/NTFS + real write probe)
 * - Safe cross-volume move (`copy -> SHA-256 verify -> remove` on EXDEV)
 * - Real-time 6-item macOS Setup & Readiness Audit with TCC deep-links
 * - Single-paste Bootstrap Full command & 1-click non-sudo Auto-Fix
 * - Apple Silicon Metal/MPS vs VM CPU detection
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { buildOsPermissionError } from './control-acl.mjs';
import { probeTcpPort } from './tcp-tunnel.mjs';

const execFileAsync = promisify(execFile);

export const MACOS_STANDARD_PATH =
  '/opt/homebrew/bin:/opt/homebrew/opt/node@20/bin:/usr/local/bin:/usr/local/opt/node@20/bin:/usr/bin:/bin:/usr/sbin:/sbin';

export const MACOS_SUDOERS_PATH = '/etc/sudoers.d/tunlink';
export const MACOS_SUDOERS_LEGACY_PATH = '/etc/sudoers.d/tunlink-swarm';

export const MACOS_TCC_DEEP_LINKS = Object.freeze({
  full_disk_access: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  files_and_folders: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  local_network: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork',
  sharing: 'x-apple.systempreferences:com.apple.Sharing-Settings.extension'
});

export const MACOS_HIDDEN_VOLUME_NAMES = new Set([
  'Preboot',
  'VM',
  'Recovery',
  'Update',
  'xART',
  'iSCPreboot',
  'Hardware',
  'BaseSystem',
  'OS X Base System',
  'macOS Base System'
]);

export function resolveSafeUsername(username = '') {
  const raw = String(username || '').trim();
  const candidate = raw || (() => {
    try { return String(os.userInfo().username || '').trim(); } catch { return ''; }
  })() || String(process.env.USER || process.env.LOGNAME || '').trim();
  return /^[a-zA-Z0-9._-]+$/.test(candidate) ? candidate : 'user';
}

export function buildMacExecEnv(extra = {}, { homeDir = os.homedir() } = {}) {
  const env = { ...process.env, ...extra };
  const extras = [
    ...MACOS_STANDARD_PATH.split(':'),
    homeDir ? path.join(homeDir, '.tunlink', 'node', 'bin') : ''
  ].filter(Boolean);
  const current = String(env.PATH || '').split(':').filter(Boolean);
  const merged = [];
  for (const p of [...extras, ...current]) {
    if (p && !merged.includes(p)) merged.push(p);
  }
  env.PATH = merged.join(':');
  return env;
}

export function isSudoPasswordRequiredError(stderr = '', message = '') {
  const combined = `${String(stderr || '')}\n${String(message || '')}`;
  return /a password is required|a terminal is required|not in the sudoers|interactive authentication|no tty present/i.test(combined);
}

export async function runMacNonInteractiveSudo(
  command,
  { timeoutMs = 60_000, cwd = undefined, execFileFn = execFileAsync, homeDir = os.homedir() } = {}
) {
  const cmd = String(command || '').trim();
  if (!cmd) {
    return { ok: false, exitCode: 1, stdout: '', stderr: '', error: 'Thiếu command.' };
  }
  const safeTimeout = Math.max(1000, Math.min(180_000, Number(timeoutMs) || 60_000));
  try {
    const out = await execFileFn('sudo', ['-n', '/bin/bash', '-c', cmd], {
      cwd,
      timeout: safeTimeout,
      maxBuffer: 4 * 1024 * 1024,
      env: buildMacExecEnv({}, { homeDir })
    });
    return {
      ok: true,
      exitCode: 0,
      stdout: String(out?.stdout || ''),
      stderr: String(out?.stderr || '')
    };
  } catch (err) {
    const stdout = String(err?.stdout || '');
    const stderr = String(err?.stderr || '');
    const message = String(err?.message || '');
    if (isSudoPasswordRequiredError(stderr, message)) {
      return {
        ...buildOsPermissionError(['sudoers'], {
          fixAction: 'macos_bootstrap',
          error: 'Máy macOS chưa thiết lập /etc/sudoers.d/tunlink (NOPASSWD). Hãy chạy lệnh Bootstrap 1 lần trên máy Mac để cấp quyền sudo không hỏi mật khẩu.'
        }),
        exitCode: Number.isFinite(Number(err?.code)) ? Number(err.code) : 1,
        stdout,
        stderr
      };
    }
    return {
      ok: false,
      exitCode: Number.isFinite(Number(err?.code)) ? Number(err.code) : 1,
      stdout,
      stderr: stderr || message,
      error: (stderr || message || 'Lỗi thực thi lệnh sudo.').trim().slice(0, 400)
    };
  }
}

export async function stripMacQuarantine(
  targetPath,
  { platform = process.platform, execFileFn = execFileAsync, homeDir = os.homedir() } = {}
) {
  if (platform !== 'darwin' || !targetPath) {
    return { ok: true, skipped: true };
  }
  try {
    await execFileFn('xattr', ['-dr', 'com.apple.quarantine', String(targetPath)], {
      timeout: 15_000,
      env: buildMacExecEnv({}, { homeDir })
    });
    return { ok: true, path: String(targetPath) };
  } catch (err) {
    const msg = `${err?.stderr || ''} ${err?.message || ''}`;
    if (/no such xattr|not found/i.test(msg)) {
      return { ok: true, path: String(targetPath), hadQuarantine: false };
    }
    return { ok: false, path: String(targetPath), error: msg.trim().slice(0, 200) };
  }
}

function unescapeXml(val = '') {
  return String(val)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Pure-JS parser for flat macOS XML plists returned by `diskutil info -plist`.
 */
export function parseSimplePlistDict(xml = '') {
  const out = {};
  const text = String(xml || '');
  const dictMatch = text.match(/<dict>([\s\S]*)<\/dict>/i);
  if (!dictMatch) return out;
  const body = dictMatch[1];
  const pairRe = /<key>([\s\S]*?)<\/key>\s*(?:<string>([\s\S]*?)<\/string>|<integer>(-?\d+)<\/integer>|<real>([^<]+)<\/real>|<(true|false)\s*\/>|<data>[\s\S]*?<\/data>|<array>[\s\S]*?<\/array>|<dict>[\s\S]*?<\/dict>)/gi;
  let m;
  while ((m = pairRe.exec(body)) !== null) {
    const key = unescapeXml(m[1].trim());
    if (m[2] !== undefined) out[key] = unescapeXml(m[2]);
    else if (m[3] !== undefined) out[key] = Number(m[3]);
    else if (m[4] !== undefined) out[key] = Number(m[4]);
    else if (m[5] !== undefined) out[key] = m[5].toLowerCase() === 'true';
  }
  return out;
}

export function normalizeMacFilesystem(rawFs = '', rawType = '') {
  const combined = `${String(rawFs || '')} ${String(rawType || '')}`.toLowerCase();
  if (combined.includes('apfs')) return 'APFS';
  if (combined.includes('exfat')) return 'ExFAT';
  if (combined.includes('ntfs')) return 'NTFS';
  if (combined.includes('hfs')) return 'HFS+';
  if (combined.includes('msdos') || combined.includes('fat32')) return 'FAT32';
  if (combined.includes('fat16') || combined.includes('fat')) return 'FAT';
  if (combined.includes('smbfs')) return 'SMB';
  if (combined.includes('nfs')) return 'NFS';
  return String(rawFs || rawType || '').trim() || 'Unknown';
}

function parseDfKp(rawDf = '') {
  const byMount = new Map();
  const lines = String(rawDf || '').split(/\r?\n/).slice(1);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // df -kP format: Filesystem 1024-blocks Used Available Capacity Mounted on
    const m = trimmed.match(/^\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%?\s+(.+)$/);
    if (!m) continue;
    const totalKb = Number(m[1]) || 0;
    const usedKb = Number(m[2]) || 0;
    const freeKb = Number(m[3]) || 0;
    const mountPoint = m[4].trim();
    byMount.set(mountPoint, {
      totalGb: Number((totalKb / (1024 * 1024)).toFixed(1)),
      usedGb: Number((usedKb / (1024 * 1024)).toFixed(1)),
      freeGb: Number((freeKb / (1024 * 1024)).toFixed(1))
    });
  }
  return byMount;
}

function probeVolumeWritable(targetPath, { isRoot = false, fsMod = fs, homeDir = os.homedir() } = {}) {
  const probeDir = isRoot
    ? (fsMod.existsSync(homeDir) ? homeDir : os.tmpdir())
    : targetPath;
  const probeFile = path.join(probeDir, `.tunlink-write-probe-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  try {
    fsMod.writeFileSync(probeFile, 'ok', { encoding: 'utf8', flag: 'wx' });
    try { fsMod.unlinkSync(probeFile); } catch {}
    return { writable: true, error: '' };
  } catch (err) {
    try { if (fsMod.existsSync(probeFile)) fsMod.unlinkSync(probeFile); } catch {}
    return { writable: false, error: String(err?.code || err?.message || 'EACCES') };
  }
}

export function scanMacVolumes({
  platform = process.platform,
  includeOsRoot = true,
  fsMod = fs,
  execFileSyncFn = execFileSync,
  homeDir = os.homedir()
} = {}) {
  if (platform !== 'darwin') return [];

  let dfMap = new Map();
  try {
    const rawDf = execFileSyncFn('df', ['-kP'], {
      encoding: 'utf8',
      timeout: 3000,
      env: buildMacExecEnv({}, { homeDir })
    });
    dfMap = parseDfKp(rawDf);
  } catch {}

  const candidates = [];
  if (includeOsRoot) {
    candidates.push({ mountPath: '/', fallbackName: 'Macintosh HD', isExternal: false });
  }
  try {
    if (fsMod.existsSync('/Volumes')) {
      for (const ent of fsMod.readdirSync('/Volumes', { withFileTypes: true })) {
        const name = String(ent?.name || '').trim();
        if (!name || name.startsWith('.')) continue;
        if (MACOS_HIDDEN_VOLUME_NAMES.has(name)) continue;
        const full = path.join('/Volumes', name);
        try {
          const lst = fsMod.lstatSync(full);
          if (lst.isSymbolicLink()) {
            const target = fsMod.readlinkSync(full);
            if (target === '/' || target === '/System/Volumes/Data') continue;
          }
          const st = fsMod.statSync(full);
          if (!st.isDirectory()) continue;
          candidates.push({ mountPath: full, fallbackName: name, isExternal: true });
        } catch {
          // Volume may have just been hot-unplugged or denied by TCC — skip safely
        }
      }
    }
  } catch {}

  const results = [];
  for (const cand of candidates) {
    const { mountPath, fallbackName, isExternal } = cand;
    let info = {};
    try {
      const plist = execFileSyncFn('diskutil', ['info', '-plist', mountPath], {
        encoding: 'utf8',
        timeout: 2500,
        env: buildMacExecEnv({}, { homeDir })
      });
      info = parseSimplePlistDict(plist);
    } catch {}

    const volumeName = String(info.VolumeName || fallbackName).trim() || fallbackName;
    if (isExternal && MACOS_HIDDEN_VOLUME_NAMES.has(volumeName)) continue;

    const fileSystem = normalizeMacFilesystem(info.FilesystemName || info.FilesystemUserVisibleName || '', info.FilesystemType || '');
    const internal = info.Internal !== undefined ? Boolean(info.Internal) : !isExternal;
    const isExtFinal = mountPath === '/' ? false : !internal || isExternal;
    const dfInfo = dfMap.get(mountPath) || (mountPath === '/' ? dfMap.get('/System/Volumes/Data') : null) || {};
    const totalGb = dfInfo.totalGb || (info.TotalSize ? Number((Number(info.TotalSize) / (1024 ** 3)).toFixed(1)) : 0);
    const freeGb = dfInfo.freeGb || (info.FreeSpace ? Number((Number(info.FreeSpace) / (1024 ** 3)).toFixed(1)) : 0);

    const probe = probeVolumeWritable(mountPath, { isRoot: mountPath === '/', fsMod, homeDir });
    const writable = probe.writable;
    const ntfsReadOnly = Boolean(/ntfs/i.test(fileSystem) && !writable);
    let warning = '';
    if (ntfsReadOnly) {
      warning = 'Ổ định dạng NTFS — macOS mặc định chỉ đọc (Read-Only), cần format ExFAT/APFS hoặc cài driver NTFS để ghi.';
    } else if (!writable && isExtFinal) {
      warning = 'Không ghi được vào ổ gắn ngoài — kiểm tra quyền Files & Folders / Removable Volumes (TCC) hoặc ổ đã bị rút nóng.';
    }

    const icon = mountPath === '/' ? '💾' : (ntfsReadOnly ? '⚠️' : (isExtFinal ? '🔌' : '💾'));
    const fsTag = fileSystem && fileSystem !== 'Unknown' ? ` • ${fileSystem}` : '';
    const sizeTag = totalGb > 0 ? ` (${freeGb}/${totalGb} GB)` : '';
    const namePart = volumeName;

    results.push({
      label: `${icon} ${isExtFinal ? 'Ổ gắn ngoài: ' : ''}${namePart}${fsTag}${sizeTag}`,
      shortLabel: `${icon} ${namePart}`,
      path: mountPath,
      mountPoint: mountPath,
      deviceId: String(info.DeviceIdentifier || ''),
      category: isExtFinal ? 'external' : 'drive',
      kind: isExtFinal ? 'external' : 'fixed',
      isExternal: isExtFinal,
      busType: isExtFinal ? 'VOLUME' : 'INTERNAL',
      volumeName: namePart,
      fileSystem,
      sizeGb: totalGb,
      freeGb,
      writable,
      writeProbeError: probe.error,
      ntfsReadOnly,
      warning
    });
  }

  return results;
}

function hashFileSha256(filePath, fsMod = fs) {
  const hash = crypto.createHash('sha256');
  const data = fsMod.readFileSync(filePath);
  hash.update(data);
  return { size: data.length, sha256: hash.digest('hex') };
}

function buildManifest(targetPath, baseDir = '', fsMod = fs) {
  const st = fsMod.statSync(targetPath);
  if (st.isFile()) {
    const h = hashFileSha256(targetPath, fsMod);
    return [{ rel: baseDir || path.basename(targetPath), size: h.size, sha256: h.sha256 }];
  }
  const list = [];
  for (const ent of fsMod.readdirSync(targetPath, { withFileTypes: true })) {
    const rel = baseDir ? path.join(baseDir, ent.name) : ent.name;
    const full = path.join(targetPath, ent.name);
    if (ent.isDirectory()) {
      list.push(...buildManifest(full, rel, fsMod));
    } else if (ent.isFile()) {
      const h = hashFileSha256(full, fsMod);
      list.push({ rel, size: h.size, sha256: h.sha256 });
    }
  }
  return list;
}

function copyPathRecursive(src, dst, fsMod = fs) {
  const st = fsMod.statSync(src);
  if (st.isFile()) {
    fsMod.mkdirSync(path.dirname(dst), { recursive: true });
    fsMod.copyFileSync(src, dst);
    return;
  }
  fsMod.mkdirSync(dst, { recursive: true });
  for (const ent of fsMod.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyPathRecursive(s, d, fsMod);
    } else if (ent.isFile()) {
      fsMod.copyFileSync(s, d);
    }
  }
}

/**
 * Safe move across same or different filesystems/volumes.
 * On EXDEV (cross-volume), performs copy -> SHA-256 verify -> atomic promote -> remove source.
 */
export async function safeMovePath(srcPath, dstPath, { fsMod = fs } = {}) {
  const src = path.resolve(String(srcPath || '').trim());
  const dst = path.resolve(String(dstPath || '').trim());
  if (!src || !dst) {
    throw new Error('Thiếu srcPath hoặc dstPath.');
  }
  if (!fsMod.existsSync(src)) {
    throw new Error(`Không tìm thấy đường dẫn nguồn: ${src}`);
  }
  if (src === dst) {
    return { ok: true, method: 'noop', srcPath: src, dstPath: dst, verified: true, fileCount: 0, totalBytes: 0 };
  }
  if (dst.startsWith(src + path.sep)) {
    throw new Error('Không thể di chuyển thư mục vào chính thư mục con của nó.');
  }

  fsMod.mkdirSync(path.dirname(dst), { recursive: true });

  try {
    fsMod.renameSync(src, dst);
    return { ok: true, method: 'rename', srcPath: src, dstPath: dst, verified: true };
  } catch (err) {
    if (err?.code !== 'EXDEV') throw err;
  }

  const srcStat = fsMod.statSync(src);
  const srcManifest = buildManifest(src, '', fsMod);
  const totalBytes = srcManifest.reduce((acc, f) => acc + f.size, 0);
  const tmpDst = `${dst}.tunlink-mv-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

  try {
    copyPathRecursive(src, tmpDst, fsMod);
    for (const item of srcManifest) {
      const targetFile = srcStat.isFile() ? tmpDst : path.join(tmpDst, item.rel);
      if (!fsMod.existsSync(targetFile)) {
        throw new Error(`Thiếu file sau khi sao chép: ${item.rel}`);
      }
      const check = hashFileSha256(targetFile, fsMod);
      if (check.size !== item.size || check.sha256 !== item.sha256) {
        throw new Error(`Sai checksum SHA-256 khi kiểm tra sau sao chép: ${item.rel}`);
      }
    }
    if (fsMod.existsSync(dst)) {
      fsMod.rmSync(dst, { recursive: true, force: true });
    }
    fsMod.renameSync(tmpDst, dst);
    fsMod.rmSync(src, { recursive: true, force: true });
    return {
      ok: true,
      method: 'copy-verify-remove',
      srcPath: src,
      dstPath: dst,
      fileCount: srcManifest.length,
      totalBytes,
      verified: true
    };
  } catch (err) {
    try { if (fsMod.existsSync(tmpDst)) fsMod.rmSync(tmpDst, { recursive: true, force: true }); } catch {}
    throw err;
  }
}

export function buildMacBootstrapFullCommand({
  username = '',
  appDir = '~/TunLink'
} = {}) {
  const user = resolveSafeUsername(username);
  const dir = String(appDir || '~/TunLink').trim();
  return [
    `# TunLink macOS Full Bootstrap (Chạy 1 lần duy nhất trong Terminal — nhập mật khẩu 1 lần)`,
    `TARGET_USER="${user}"`,
    `APP_DIR="${dir}"`,
    `TMP_SUDO="$(mktemp)" && printf '%s ALL=(ALL) NOPASSWD: ALL\\n' "$TARGET_USER" > "$TMP_SUDO" && sudo visudo -cf "$TMP_SUDO" && sudo install -o root -g wheel -m 0440 "$TMP_SUDO" /etc/sudoers.d/tunlink && rm -f "$TMP_SUDO"`,
    `sudo pmset -a sleep 0 displaysleep 10 disksleep 0 autorestart 1 womp 1`,
    `command -v brew >/dev/null 2>&1 || /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"`,
    `eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv 2>/dev/null || true)"`,
    `brew install git python@3.12 aria2 || true`,
    `NODE_SRC="$(command -v node || ls /opt/homebrew/bin/node /opt/homebrew/opt/node@20/bin/node "$HOME/.tunlink/node/bin/node" 2>/dev/null | head -n 1 || true)"`,
    `[ -n "$NODE_SRC" ] && [ ! -e /usr/local/bin/node ] && sudo mkdir -p /usr/local/bin && sudo ln -sf "$NODE_SRC" /usr/local/bin/node || true`,
    `mkdir -p "$HOME/ModelAI/comfyui"`,
    `[ -d /Applications/TunLink.app ] && sudo xattr -dr com.apple.quarantine /Applications/TunLink.app 2>/dev/null || true`,
    `[ -f "$APP_DIR/setup-macos.sh" ] && bash "$APP_DIR/setup-macos.sh" --full-control || true`
  ].join('\n');
}

export async function detectMacMetalCapability({
  platform = process.platform,
  arch = process.arch,
  execFileFn = execFileAsync,
  homeDir = os.homedir()
} = {}) {
  if (platform !== 'darwin') {
    return { supported: false, hasMetal: false, useCpuFallback: true, backend: 'cpu', reason: 'not_darwin' };
  }
  const env = buildMacExecEnv({}, { homeDir });
  let isVm = false;
  try {
    const hv = await execFileFn('sysctl', ['-n', 'kern.hv_vmm_present'], { timeout: 2000, env });
    isVm = String(hv?.stdout || '').trim() === '1';
  } catch {}
  if (isVm) {
    return {
      supported: true,
      isVm: true,
      hasMetal: false,
      useCpuFallback: true,
      backend: 'cpu',
      reason: 'macos_vm_no_metal'
    };
  }
  let displaysText = '';
  try {
    const sp = await execFileFn('system_profiler', ['SPDisplaysDataType'], { timeout: 4000, env });
    displaysText = String(sp?.stdout || '');
  } catch {}
  const hasMetal = arch === 'arm64' || /Metal\s*(Support)?\s*:\s*(Metal|Supported)/i.test(displaysText);
  return {
    supported: true,
    isVm: false,
    hasMetal,
    useCpuFallback: !hasMetal,
    backend: hasMetal ? 'mps' : 'cpu',
    reason: hasMetal ? 'apple_metal_mps' : 'no_metal_gpu'
  };
}

async function probeCmd(execFileFn, bin, args = ['--version'], env = undefined, timeout = 3000) {
  try {
    const out = await execFileFn(bin, args, { timeout, env });
    return { ok: true, output: String(out?.stdout || out?.stderr || '').trim().split(/\r?\n/)[0] || '' };
  } catch {
    return { ok: false, output: '' };
  }
}

export function buildMacNativeRemoteCommands() {
  return {
    enableSsh: 'sudo systemsetup -setremotelogin on',
    enableScreenSharing: 'sudo launchctl load -w /System/Library/LaunchDaemons/com.apple.screensharing.plist',
    enableBoth: 'sudo systemsetup -setremotelogin on && sudo launchctl load -w /System/Library/LaunchDaemons/com.apple.screensharing.plist',
    openSharingSettings: `open "${MACOS_TCC_DEEP_LINKS.sharing}"`,
    sharingUrl: MACOS_TCC_DEEP_LINKS.sharing
  };
}

export async function detectMacNativeRemote({
  platform = process.platform,
  probeTcpFn = probeTcpPort,
  execFileFn = execFileAsync,
  homeDir = os.homedir(),
  vncPort = 5900,
  sshPort = 22
} = {}) {
  const cleanVncPort = Math.max(1, Math.min(65535, Number(vncPort) || 5900));
  const cleanSshPort = Math.max(1, Math.min(65535, Number(sshPort) || 22));
  if (platform !== 'darwin') {
    return {
      supported: false,
      vncAvailable: false,
      vncPort: cleanVncPort,
      sshAvailable: false,
      sshPort: cleanSshPort,
      ardRunning: false,
      tccSharingUrl: MACOS_TCC_DEEP_LINKS.sharing,
      commands: null
    };
  }
  const env = buildMacExecEnv({}, { homeDir });
  const [vncOpen, sshOpen, ardRes] = await Promise.all([
    probeTcpFn('127.0.0.1', cleanVncPort, 1000).catch(() => false),
    probeTcpFn('127.0.0.1', cleanSshPort, 1000).catch(() => false),
    probeCmd(execFileFn, 'pgrep', ['-x', 'ARDAgent'], env, 2000)
  ]);
  return {
    supported: true,
    vncAvailable: Boolean(vncOpen),
    vncPort: cleanVncPort,
    sshAvailable: Boolean(sshOpen),
    sshPort: cleanSshPort,
    ardRunning: Boolean(ardRes.ok),
    tccSharingUrl: MACOS_TCC_DEEP_LINKS.sharing,
    commands: buildMacNativeRemoteCommands()
  };
}

export async function enableMacNativeRemote({
  target = 'all',
  platform = process.platform,
  execFileFn = execFileAsync,
  probeTcpFn = probeTcpPort,
  homeDir = os.homedir()
} = {}) {
  if (platform !== 'darwin') {
    return { ok: false, error: 'Chức năng này chỉ áp dụng trên máy macOS.' };
  }
  const cleanTarget = String(target || 'all').trim().toLowerCase();
  const validTargets = new Set(['ssh', 'vnc', 'screen-sharing', 'all', 'open-sharing']);
  if (!validTargets.has(cleanTarget)) {
    return { ok: false, error: `Mục tiêu không hợp lệ: ${cleanTarget}` };
  }
  const env = buildMacExecEnv({}, { homeDir });
  const commands = buildMacNativeRemoteCommands();

  if (cleanTarget === 'open-sharing') {
    let opened = false;
    let openErr = '';
    try {
      await execFileFn('open', [MACOS_TCC_DEEP_LINKS.sharing], { timeout: 5000, env });
      opened = true;
    } catch (err) {
      openErr = err?.message || 'Không mở được System Settings → Sharing.';
    }
    const nativeRemote = await detectMacNativeRemote({ platform, probeTcpFn, execFileFn, homeDir });
    return {
      ok: opened,
      target: cleanTarget,
      opened: opened ? MACOS_TCC_DEEP_LINKS.sharing : '',
      ...(openErr ? { error: openErr } : {}),
      commands,
      nativeRemote
    };
  }

  const steps = [];
  let missingPerm = false;

  if (cleanTarget === 'ssh' || cleanTarget === 'all') {
    const r = await runMacNonInteractiveSudo('systemsetup -setremotelogin on', { execFileFn, homeDir });
    if (r.code === 'OS_PERMISSION_MISSING') missingPerm = true;
    steps.push({
      step: 'ssh',
      ok: Boolean(r.ok),
      detail: r.ok ? 'Đã bật Remote Login (SSH :22).' : (r.error || 'Không bật được Remote Login (SSH).')
    });
  }

  if (cleanTarget === 'vnc' || cleanTarget === 'screen-sharing' || cleanTarget === 'all') {
    const r = await runMacNonInteractiveSudo(
      'launchctl load -w /System/Library/LaunchDaemons/com.apple.screensharing.plist',
      { execFileFn, homeDir }
    );
    if (r.code === 'OS_PERMISSION_MISSING') missingPerm = true;
    steps.push({
      step: 'screen_sharing',
      ok: Boolean(r.ok),
      detail: r.ok
        ? 'Đã nạp com.apple.screensharing.plist (Screen Sharing :5900).'
        : (r.error || 'Không bật tự động được Screen Sharing — hãy bật trong System Settings → Sharing.')
    });
    if (!r.ok) {
      try {
        await execFileFn('open', [MACOS_TCC_DEEP_LINKS.sharing], { timeout: 5000, env });
        steps.push({ step: 'open_sharing', ok: true, detail: 'Đã mở System Settings → Sharing để bạn bật Screen Sharing thủ công.' });
      } catch {}
    }
  }

  const nativeRemote = await detectMacNativeRemote({ platform, probeTcpFn, execFileFn, homeDir });
  const primaryOk = steps.filter((s) => s.step !== 'open_sharing').every((s) => s.ok);
  return {
    ok: primaryOk,
    target: cleanTarget,
    steps,
    commands,
    nativeRemote,
    ...(missingPerm
      ? {
          code: 'OS_PERMISSION_MISSING',
          os_permission_missing: ['sudoers'],
          error: 'Chưa có quyền sudo NOPASSWD để bật tự động. Đã mở hướng dẫn lệnh & System Settings → Sharing.'
        }
      : (!primaryOk
        ? { guidance: 'Trên macOS Sonoma/Sequoia, hãy mở System Settings → General → Sharing → bật Screen Sharing (đặt mật khẩu VNC ở biểu tượng i).' }
        : {}))
  };
}

export async function auditMacOsReadiness({
  platform = process.platform,
  username = '',
  homeDir = os.homedir(),
  appDir = process.cwd(),
  execFileFn = execFileAsync,
  fsMod = fs,
  probeTcpFn = probeTcpPort,
  volumes = null
} = {}) {
  const user = resolveSafeUsername(username);
  const bootstrapCommand = buildMacBootstrapFullCommand({ username: user, appDir });
  if (platform !== 'darwin') {
    return {
      supported: false,
      platform,
      username: user,
      summary: { total: 6, okCount: 0, warningCount: 0, missingCount: 0, readyPercent: 0, allReady: false },
      os_permission_missing: [],
      tccLinks: MACOS_TCC_DEEP_LINKS,
      bootstrapCommand,
      volumes: [],
      checks: []
    };
  }

  const env = buildMacExecEnv({}, { homeDir });
  const scannedVolumes = Array.isArray(volumes)
    ? volumes
    : scanMacVolumes({ platform, includeOsRoot: true, fsMod, homeDir });

  // Run independent probes in parallel
  const [
    nodeLocalOk,
    nodePathRes,
    brewRes,
    xcodeRes,
    pyRes,
    ariaRes,
    sudoRes,
    tailscaleRes,
    sshOpen,
    vncOpen,
    ardRes,
    pmsetRes,
    filevaultRes
  ] = await Promise.all([
    probeCmd(execFileFn, '/usr/local/bin/node', ['-v'], env),
    probeCmd(execFileFn, 'node', ['-v'], env),
    probeCmd(execFileFn, 'brew', ['--version'], env),
    probeCmd(execFileFn, 'xcode-select', ['-p'], env),
    probeCmd(execFileFn, 'python3', ['--version'], env),
    probeCmd(execFileFn, 'aria2c', ['--version'], env),
    probeCmd(execFileFn, 'sudo', ['-n', 'true'], env, 2000),
    probeCmd(execFileFn, 'tailscale', ['status', '--json'], env, 3000),
    probeTcpFn('127.0.0.1', 22, 1000).catch(() => false),
    probeTcpFn('127.0.0.1', 5900, 1000).catch(() => false),
    probeCmd(execFileFn, 'pgrep', ['-x', 'ARDAgent'], env, 2000),
    probeCmd(execFileFn, 'pmset', ['-g'], env, 2500),
    probeCmd(execFileFn, 'fdesetup', ['status'], env, 2500)
  ]);

  let gitOk = false;
  let gitVer = '';
  for (const g of ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/Library/Developer/CommandLineTools/usr/bin/git']) {
    if (fsMod.existsSync(g)) {
      const r = await probeCmd(execFileFn, g, ['--version'], env);
      if (r.ok) { gitOk = true; gitVer = r.output; break; }
    }
  }
  if (!gitOk && xcodeRes.ok) {
    const r = await probeCmd(execFileFn, 'git', ['--version'], env);
    if (r.ok) { gitOk = true; gitVer = r.output; }
  }

  const pyVer = pyRes.output || '';
  const py312Plus = /Python\s+3\.(1[2-9]|[2-9]\d)/i.test(pyVer);
  const envItems = [
    { key: 'node', label: 'Node.js (/usr/local/bin/node)', ok: nodeLocalOk.ok || nodePathRes.ok, detail: nodeLocalOk.ok ? nodeLocalOk.output : (nodePathRes.ok ? `${nodePathRes.output} (chưa symlink /usr/local/bin/node)` : 'Thiếu') },
    { key: 'brew', label: 'Homebrew', ok: brewRes.ok, detail: brewRes.output || 'Thiếu' },
    { key: 'git', label: 'Git', ok: gitOk, detail: gitVer || 'Thiếu' },
    { key: 'python312', label: 'Python 3.12+', ok: py312Plus, detail: pyVer || 'Thiếu' },
    { key: 'xcode_clt', label: 'Xcode CLT', ok: xcodeRes.ok, detail: xcodeRes.output || 'Thiếu' },
    { key: 'aria2c', label: 'aria2c', ok: ariaRes.ok, detail: ariaRes.output ? 'Đã cài' : 'Thiếu' }
  ];
  const envOkCount = envItems.filter((i) => i.ok).length;
  const envStatus = envOkCount === envItems.length ? 'ok' : (nodeLocalOk.ok || nodePathRes.ok ? 'warning' : 'missing');

  // 2. Sudoers NOPASSWD
  const sudoersFileExists = Boolean(fsMod.existsSync(MACOS_SUDOERS_PATH) || fsMod.existsSync(MACOS_SUDOERS_LEGACY_PATH));
  const sudoOk = Boolean(sudoRes.ok);
  const sudoSetupCmd = `TMP_SUDO="$(mktemp)" && printf '%s ALL=(ALL) NOPASSWD: ALL\\n' '${user}' > "$TMP_SUDO" && sudo visudo -cf "$TMP_SUDO" && sudo install -o root -g wheel -m 0440 "$TMP_SUDO" ${MACOS_SUDOERS_PATH} && rm -f "$TMP_SUDO"`;

  // 3. TCC & Storage (/Volumes/*)
  let safariReadable = false;
  try {
    fsMod.readdirSync(path.join(homeDir, 'Library', 'Safari'));
    safariReadable = true;
  } catch {}
  const extWarnings = scannedVolumes.filter((v) => v.isExternal && (!v.writable || v.ntfsReadOnly));
  const modelDir = path.join(homeDir, 'ModelAI');
  const tccStatus = safariReadable && extWarnings.length === 0 ? 'ok' : 'warning';

  // 4. Tailscale & SSH (port 22)
  let tailscaleIp = '';
  let tailscaleRunning = false;
  if (tailscaleRes.ok && tailscaleRes.output) {
    try {
      const tsJson = JSON.parse(tailscaleRes.output);
      tailscaleRunning = String(tsJson?.BackendState || '').toLowerCase() === 'running';
      const ips = Array.isArray(tsJson?.Self?.TailscaleIPs) ? tsJson.Self.TailscaleIPs : [];
      tailscaleIp = ips.find((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip))) || ips[0] || '';
    } catch {}
  }
  const tsSshStatus = sshOpen && tailscaleRunning ? 'ok' : (sshOpen || tailscaleRunning ? 'warning' : 'missing');

  // 5. Screen Sharing (VNC port 5900) vs Remote Management (ARDAgent)
  const ardRunning = Boolean(ardRes.ok);
  const vncStatus = vncOpen && !ardRunning ? 'ok' : (vncOpen ? 'warning' : 'missing');

  // 6. Power (pmset), LaunchAgent & FileVault
  const pmsetText = String(pmsetRes.output || '');
  const sleepZero = /\bsleep\s+0\b/i.test(pmsetText);
  const autoRestartOn = /\bautorestart\s+1\b/i.test(pmsetText);
  const plistServer = path.join(homeDir, 'Library', 'LaunchAgents', 'com.tunlink.server.plist');
  const plistLegacy = path.join(homeDir, 'Library', 'LaunchAgents', 'com.tunlink.agent.plist');
  let hasKeepAlive = false;
  let plistPath = '';
  for (const p of [plistServer, plistLegacy]) {
    if (fsMod.existsSync(p)) {
      plistPath = p;
      try {
        const raw = fsMod.readFileSync(p, 'utf8');
        hasKeepAlive = /<key>KeepAlive<\/key>\s*<true\s*\/>/i.test(raw);
      } catch {}
      break;
    }
  }
  const fileVaultOn = /FileVault is On/i.test(String(filevaultRes.output || ''));
  const powerStatus = hasKeepAlive && sleepZero && autoRestartOn && !fileVaultOn
    ? 'ok'
    : (hasKeepAlive ? 'warning' : 'missing');

  const checks = [
    {
      id: 'base_env',
      title: 'Môi trường nền (Node, Homebrew, Git, Python 3.12, Xcode CLT, aria2c)',
      status: envStatus,
      detail: `${envOkCount}/${envItems.length} thành phần sẵn sàng`,
      items: envItems,
      actions: [
        { id: 'autofix_brew', label: '1-Click Cài đặt (không sudo)', kind: 'autofix', action: 'brew' },
        { id: 'copy_env', label: 'Copy lệnh', kind: 'copy', command: 'brew install git python@3.12 aria2' }
      ]
    },
    {
      id: 'sudoers',
      title: 'Toàn quyền Sudo không hỏi mật khẩu (/etc/sudoers.d/tunlink)',
      status: sudoOk ? 'ok' : 'missing',
      detail: sudoOk
        ? `NOPASSWD đang hoạt động (${sudoersFileExists ? MACOS_SUDOERS_PATH : 'sudoers'})`
        : 'Chưa bật sudo NOPASSWD — cần chạy 1 lần lệnh đã kiểm tra visudo -cf.',
      actions: [
        { id: 'copy_sudo', label: 'Copy lệnh thiết lập', kind: 'copy', command: sudoSetupCmd }
      ]
    },
    {
      id: 'tcc_storage',
      title: 'Toàn quyền Ổ cứng & Quyền bảo mật macOS (TCC)',
      status: tccStatus,
      detail: [
        safariReadable ? 'Full Disk Access: OK' : 'Cần bật Full Disk Access cho TunLink, node, Terminal, sshd-keygen-wrapper',
        extWarnings.length > 0 ? `${extWarnings.length} ổ gắn ngoài có cảnh báo` : `${scannedVolumes.length} ổ đã quét OK`,
        `Thư mục mặc định: ${modelDir}`
      ].join(' • '),
      requiredApps: ['TunLink.app', '/usr/local/bin/node', 'Terminal.app', '/usr/libexec/sshd-keygen-wrapper'],
      actions: [
        { id: 'open_fda', label: 'Full Disk Access', kind: 'settings', target: 'full_disk_access', url: MACOS_TCC_DEEP_LINKS.full_disk_access },
        { id: 'open_files', label: 'Files & Folders / Volumes', kind: 'settings', target: 'files_and_folders', url: MACOS_TCC_DEEP_LINKS.files_and_folders },
        { id: 'open_acc', label: 'Accessibility', kind: 'settings', target: 'accessibility', url: MACOS_TCC_DEEP_LINKS.accessibility },
        { id: 'open_scr', label: 'Screen Recording', kind: 'settings', target: 'screen_recording', url: MACOS_TCC_DEEP_LINKS.screen_recording },
        { id: 'open_ln', label: 'Local Network', kind: 'settings', target: 'local_network', url: MACOS_TCC_DEEP_LINKS.local_network }
      ]
    },
    {
      id: 'tailscale_ssh',
      title: 'Tailscale & Remote Login (SSH - port 22)',
      status: tsSshStatus,
      detail: `Tailscale: ${tailscaleRunning ? `Online (${tailscaleIp || 'OK'})` : 'Chưa chạy'} • SSH :22: ${sshOpen ? 'Đang mở' : 'Đang tắt'}`,
      tailscaleIp,
      tailscaleRunning,
      sshOpen,
      actions: [
        { id: 'autofix_enable_ssh', label: 'Bật Remote Login (SSH)', kind: 'autofix', action: 'enable-ssh' },
        { id: 'copy_enable_ssh', label: 'Copy lệnh bật SSH', kind: 'copy', command: 'sudo systemsetup -setremotelogin on' },
        { id: 'open_sharing_ssh', label: 'Mở System Settings → Sharing', kind: 'settings', target: 'sharing', url: MACOS_TCC_DEEP_LINKS.sharing }
      ]
    },
    {
      id: 'screen_sharing',
      title: 'Screen Sharing (VNC gốc - port 5900)',
      status: vncStatus,
      detail: vncOpen
        ? (ardRunning
          ? 'Port 5900 đang mở nhưng Remote Management đang bật — hãy tắt Remote Management và chỉ bật Screen Sharing (đặt VNC password ở biểu tượng i).'
          : 'Screen Sharing :5900 sẵn sàng cho SSH + Tailscale VNC Tunnel.')
        : 'Port 5900 chưa mở — bật Screen Sharing (đặt VNC password ở nút i). KHÔNG bật Remote Management.',
      vncOpen,
      remoteManagementActive: ardRunning,
      actions: [
        { id: 'autofix_enable_vnc', label: 'Bật Screen Sharing (:5900)', kind: 'autofix', action: 'enable-vnc' },
        { id: 'copy_enable_vnc', label: 'Copy lệnh bật VNC', kind: 'copy', command: 'sudo launchctl load -w /System/Library/LaunchDaemons/com.apple.screensharing.plist' },
        { id: 'open_sharing_vnc', label: 'Mở System Settings → Sharing', kind: 'settings', target: 'sharing', url: MACOS_TCC_DEEP_LINKS.sharing }
      ]
    },
    {
      id: 'power_autostart',
      title: 'Chống Sleep 24/7 (pmset), LaunchAgent & Auto-login',
      status: powerStatus,
      detail: [
        `LaunchAgent: ${plistPath ? (hasKeepAlive ? 'KeepAlive OK' : 'Thiếu KeepAlive') : 'Chưa cài'}`,
        `pmset sleep 0: ${sleepZero ? 'OK' : 'Chưa đặt'}`,
        `autorestart 1: ${autoRestartOn ? 'OK' : 'Chưa đặt'}`,
        fileVaultOn ? '⚠️ FileVault đang BẬT (sẽ chặn Auto-login khi reboot)' : 'FileVault: Tắt'
      ].join(' • '),
      fileVaultOn,
      actions: [
        { id: 'autofix_launchagent', label: '1-Click Cài/Cập nhật LaunchAgent', kind: 'autofix', action: 'launchagent' },
        { id: 'copy_pmset', label: 'Copy lệnh pmset 24/7', kind: 'copy', command: 'sudo pmset -a sleep 0 displaysleep 10 disksleep 0 autorestart 1 womp 1' }
      ]
    }
  ];

  const osPermissionMissing = [];
  if (!sudoOk) osPermissionMissing.push('sudoers');
  if (!safariReadable) osPermissionMissing.push('full_disk_access');
  if (!sshOpen) osPermissionMissing.push('remote_login_ssh');
  if (!vncOpen) osPermissionMissing.push('screen_sharing');

  const okCount = checks.filter((c) => c.status === 'ok').length;
  const warningCount = checks.filter((c) => c.status === 'warning').length;
  const missingCount = checks.filter((c) => c.status === 'missing').length;
  const total = checks.length;
  return {
    supported: true,
    platform,
    username: user,
    summary: {
      total,
      okCount,
      warningCount,
      missingCount,
      readyPercent: Math.round((okCount / total) * 100),
      allReady: okCount === total
    },
    os_permission_missing: osPermissionMissing,
    tccLinks: MACOS_TCC_DEEP_LINKS,
    bootstrapCommand,
    nativeRemote: {
      vncAvailable: Boolean(vncOpen),
      vncPort: 5900,
      sshAvailable: Boolean(sshOpen),
      sshPort: 22,
      ardRunning
    },
    checklist: {
      screen_sharing_5900: Boolean(vncOpen && !ardRunning),
      remote_login_ssh_22: Boolean(sshOpen),
      sudoers_tunlink: Boolean(sudoOk),
      tcc: {
        accessibility: 'manual_verify',
        screen_recording: 'manual_verify',
        full_disk_access: Boolean(safariReadable)
      }
    },
    volumes: scannedVolumes,
    checks
  };
}

export async function runMacAutoFix({
  action = 'all',
  target = '',
  platform = process.platform,
  homeDir = os.homedir(),
  appDir = process.cwd(),
  execFileFn = execFileAsync,
  fsMod = fs
} = {}) {
  if (platform !== 'darwin') {
    return { ok: false, error: 'Chức năng này chỉ áp dụng trên máy macOS.' };
  }
  const env = buildMacExecEnv({}, { homeDir });
  const steps = [];

  if (action === 'open-settings') {
    const url = MACOS_TCC_DEEP_LINKS[String(target || '').trim()];
    if (!url) {
      return { ok: false, error: `Mục System Settings không hợp lệ: ${target}` };
    }
    try {
      await execFileFn('open', [url], { timeout: 5000, env });
      return { ok: true, opened: url };
    } catch (err) {
      return { ok: false, error: err?.message || 'Không mở được System Settings.' };
    }
  }

  const runDirs = () => {
    const modelDir = path.join(homeDir, 'ModelAI');
    const comfyDir = path.join(modelDir, 'comfyui');
    try {
      fsMod.mkdirSync(comfyDir, { recursive: true });
      steps.push({ step: 'dirs', ok: true, detail: `Đã sẵn sàng ${comfyDir}` });
    } catch (err) {
      steps.push({ step: 'dirs', ok: false, detail: err?.message || String(err) });
    }
  };

  const runQuarantine = async () => {
    const targets = ['/Applications/TunLink.app', path.join(homeDir, 'Applications', 'TunLink.app')].filter((p) => fsMod.existsSync(p));
    for (const t of targets) {
      const r = await stripMacQuarantine(t, { platform, execFileFn, homeDir });
      steps.push({ step: 'quarantine', ok: Boolean(r.ok), detail: `${t}: ${r.ok ? 'OK' : r.error}` });
    }
    if (targets.length === 0) steps.push({ step: 'quarantine', ok: true, detail: 'Chưa có TunLink.app trong /Applications' });
  };

  const runLaunchAgent = async () => {
    const agentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
    const logsDir = path.join(homeDir, 'Library', 'Logs', 'TunLink');
    const plistPath = path.join(agentsDir, 'com.tunlink.server.plist');
    const nodeBin = fsMod.existsSync('/usr/local/bin/node') ? '/usr/local/bin/node' : process.execPath;
    const launcherPath = path.join(appDir, 'src', 'launcher.mjs');
    const launchPath = buildMacExecEnv({}, { homeDir }).PATH;
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.tunlink.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${launcherPath}</string>
  </array>
  <key>WorkingDirectory</key><string>${appDir}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${launchPath}</string>
    <key>HOME</key><string>${homeDir}</string>
    <key>TUNLINK_NODE_BIN</key><string>${nodeBin}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>${path.join(logsDir, 'server.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(logsDir, 'server.err.log')}</string>
</dict>
</plist>
`;
    try {
      fsMod.mkdirSync(agentsDir, { recursive: true });
      fsMod.mkdirSync(logsDir, { recursive: true });
      fsMod.writeFileSync(plistPath, plist, 'utf8');
      const uid = typeof process.getuid === 'function' ? process.getuid() : '';
      if (uid !== '') {
        await execFileFn('launchctl', ['bootout', `gui/${uid}/com.tunlink.server`], { timeout: 5000, env }).catch(() => {});
        await execFileFn('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { timeout: 5000, env })
          .catch(() => execFileFn('launchctl', ['load', '-w', plistPath], { timeout: 5000, env }));
      }
      steps.push({ step: 'launchagent', ok: true, detail: `Đã cài & nạp ${plistPath}` });
    } catch (err) {
      steps.push({ step: 'launchagent', ok: false, detail: err?.message || String(err) });
    }
  };

  const runBrew = async () => {
    const hasBrew = (await probeCmd(execFileFn, 'brew', ['--version'], env)).ok;
    if (!hasBrew) {
      steps.push({ step: 'brew', ok: false, detail: 'Chưa có Homebrew — hãy dùng lệnh Bootstrap Full.' });
      return;
    }
    try {
      await execFileFn('brew', ['install', 'git', 'python@3.12', 'aria2'], { timeout: 180_000, env });
      steps.push({ step: 'brew', ok: true, detail: 'Đã cài/cập nhật git, python@3.12, aria2 qua Homebrew.' });
    } catch (err) {
      steps.push({ step: 'brew', ok: false, detail: String(err?.stderr || err?.message || err).slice(0, 220) });
    }
  };

  if (action === 'enable-ssh' || action === 'enable-vnc' || action === 'enable-native-remote') {
    const enableTarget = action === 'enable-ssh' ? 'ssh' : (action === 'enable-vnc' ? 'vnc' : 'all');
    const enableRes = await enableMacNativeRemote({ target: enableTarget, platform, execFileFn, homeDir });
    const readiness = await auditMacOsReadiness({ platform, homeDir, appDir, execFileFn, fsMod });
    return { ...enableRes, action, readiness };
  }

  if (action === 'dirs') runDirs();
  else if (action === 'quarantine') await runQuarantine();
  else if (action === 'launchagent') await runLaunchAgent();
  else if (action === 'brew') await runBrew();
  else {
    runDirs();
    await runQuarantine();
    await runLaunchAgent();
    await runBrew();
  }

  const readiness = await auditMacOsReadiness({ platform, homeDir, appDir, execFileFn, fsMod });
  return { ok: steps.every((s) => s.ok), action, steps, readiness };
}
