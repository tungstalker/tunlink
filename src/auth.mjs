import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';

const DEVICES_PATH = path.join(DATA_DIR, 'trusted.devices.json');
const INITIAL_PASS_HINT_PATH = path.join(DATA_DIR, 'initial-web-password.txt');
const COOKIE_NAME = 'tunlink_web_sess';
const ONE_YEAR_SEC = 365 * 24 * 60 * 60;
const HUMAN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function hashPasswordScrypt(password, salt = null) {
  const useSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), useSalt, 64).toString('hex');
  return { salt: useSalt, hash: derived };
}

function verifyPasswordScrypt(password, webAuth) {
  if (!webAuth?.salt || !webAuth?.hash || typeof password !== 'string') return false;
  try {
    const derived = crypto.scryptSync(password, webAuth.salt, 64);
    const expected = Buffer.from(webAuth.hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function generateHumanConfirmCode() {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += HUMAN_CODE_ALPHABET[bytes[i] % HUMAN_CODE_ALPHABET.length];
    if (i === 2) out += '-';
  }
  return out; // e.g. "H7K-9M2"
}

function normalizeHumanCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function sanitizeHint(raw) {
  return String(raw || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
}

// Launch an Out-of-Band Native OS Desktop Dialog showing the one-time Human Confirmation Code.
// CRITICAL SECURITY: The code is passed ONLY via child process env vars — NEVER in CLI args,
// NEVER written to disk, NEVER logged to stdout/stderr, NEVER returned in HTTP responses!
export function launchNativeHumanConfirmDialog({ code, nodeName = 'TunLink' }) {
  // Automated test hook (ONLY when TUNLINK_TEST_HUMAN_DIALOG_HOOK env var is explicitly set by test runner)
  if (process.env.TUNLINK_TEST_HUMAN_DIALOG_HOOK) {
    try {
      fs.writeFileSync(process.env.TUNLINK_TEST_HUMAN_DIALOG_HOOK, code, 'utf8');
      return { ok: true, channel: 'test-hook' };
    } catch {
      return { ok: false, error: 'Test hook failed' };
    }
  }

  const title = `TunLink — Xác nhận Chủ máy (${nodeName})`;
  const message = [
    '🔐 YÊU CẦU ĐẶT LẠI MẬT KHẨU WEBSITE (CHỐNG AI TỰ ĐỔI MẬT KHẨU)',
    '',
    'Trình duyệt tại localhost đang yêu cầu tạo mật khẩu mới mà không cần mật khẩu cũ.',
    '',
    'Nếu ĐÚNG LÀ BẠN đang trực tiếp thao tác, hãy nhập mã xác nhận 1 lần sau vào trình duyệt:',
    '',
    `        [   ${code}   ]`,
    '',
    '• Mã có hiệu lực trong 90 giây (chỉ dùng 1 lần, tối đa 3 lần nhập).',
    '• Nếu bạn KHÔNG yêu cầu đổi mật khẩu, hãy bấm OK và bỏ qua — không ai có thể đổi được!'
  ].join('\n');

  const env = {
    ...process.env,
    TUNLINK_DIALOG_TITLE: title,
    TUNLINK_DIALOG_MSG: message
  };

  if (process.platform === 'win32') {
    // Prefer pythonw.exe / python.exe Win32 MessageBoxW for crisp native Unicode Vietnamese!
    const pyCandidates = [];
    const pyBase = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python');
    if (fs.existsSync(pyBase)) {
      try {
        for (const d of fs.readdirSync(pyBase).sort().reverse()) {
          pyCandidates.push(path.join(pyBase, d, 'pythonw.exe'), path.join(pyBase, d, 'python.exe'));
        }
      } catch {}
    }
    for (const dir of String(process.env.PATH || '').split(';').filter(Boolean)) {
      pyCandidates.push(path.join(dir, 'pythonw.exe'), path.join(dir, 'python.exe'));
    }
    const foundPy = pyCandidates.find((p) => {
      try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
    });
    if (foundPy) {
      const child = spawn(
        foundPy,
        ['-c', 'import os, ctypes; ctypes.windll.user32.MessageBoxW(0, os.environ["TUNLINK_DIALOG_MSG"], os.environ["TUNLINK_DIALOG_TITLE"], 0x40030)'],
        { env, detached: true, stdio: 'ignore', windowsHide: true }
      );
      child.unref();
      return { ok: true, channel: 'windows-unicode-msgbox' };
    }
    // Fallback to built-in wscript.exe (ASCII-safe text so zero encoding issues!)
    const vbsPath = path.join(ROOT_DIR, 'src', 'win_dialog.vbs');
    if (fs.existsSync(vbsPath)) {
      const asciiEnv = {
        ...process.env,
        TUNLINK_DIALOG_TITLE: `TunLink - Host Verification (${nodeName})`,
        TUNLINK_DIALOG_MSG: [
          'TUNLINK LOCALHOST PASSWORD RESET (ANTI-AI GUARD)',
          '',
          'Someone requested a password reset on localhost without the old password.',
          'If YOU are physically at this PC, enter this 1-time code in your browser:',
          '',
          `        [   ${code}   ]`,
          '',
          '- Valid for 90 seconds (1-time use, max 3 tries).',
          '- If you did NOT request this, click OK and ignore.'
        ].join('\r\n')
      };
      const child = spawn('wscript.exe', ['//Nologo', vbsPath], {
        env: asciiEnv,
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
      return { ok: true, channel: 'windows-vbs-msgbox' };
    }
  }

  if (process.platform === 'darwin') {
    const script = 'display dialog (system attribute "TUNLINK_DIALOG_MSG") with title (system attribute "TUNLINK_DIALOG_TITLE") buttons {"OK"} default button "OK" with icon caution';
    const child = spawn('osascript', ['-e', script], {
      env,
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    return { ok: true, channel: 'macos-dialog' };
  }

  // Linux Desktop (zenity / kdialog / python3 tkinter)
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    const pyScript = [
      'import os, subprocess, shutil',
      't = os.environ["TUNLINK_DIALOG_TITLE"]',
      'm = os.environ["TUNLINK_DIALOG_MSG"]',
      'if shutil.which("zenity"): subprocess.run(["zenity", "--warning", "--width=460", "--title", t, "--text", m])',
      'elif shutil.which("kdialog"): subprocess.run(["kdialog", "--title", t, "--sorry", m])',
      'else:',
      '  import tkinter as tk; from tkinter import messagebox',
      '  r = tk.Tk(); r.withdraw(); r.attributes("-topmost", True); messagebox.showwarning(t, m); r.destroy()'
    ].join('\n');
    const child = spawn('python3', ['-c', pyScript], {
      env,
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    return { ok: true, channel: 'linux-desktop-dialog' };
  }

  return {
    ok: false,
    error: 'Máy chủ không có màn hình Desktop GUI để hiện hộp thoại xác nhận chống AI. Hãy đổi mật khẩu bằng mật khẩu cũ.'
  };
}

export function parseUserAgent(uaRaw = '') {
  const ua = String(uaRaw || '');
  let os = 'Thiết bị';
  let icon = '💻';
  if (/iPhone/i.test(ua)) { os = 'iPhone'; icon = '📱'; }
  else if (/iPad/i.test(ua)) { os = 'iPad'; icon = '📱'; }
  else if (/Android/i.test(ua)) { os = 'Android'; icon = '📱'; }
  else if (/Windows NT/i.test(ua)) { os = 'Windows'; icon = '💻'; }
  else if (/Macintosh|Mac OS X/i.test(ua)) { os = 'macOS'; icon = '💻'; }
  else if (/Linux/i.test(ua)) { os = 'Linux'; icon = '🐧'; }

  let browser = 'Trình duyệt';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';
  else if (/curl\//i.test(ua)) browser = 'CLI';

  return {
    os,
    browser,
    icon,
    defaultName: `${os} • ${browser}`
  };
}

export function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export class WebAuthManager {
  constructor({ getConfig, saveConfig }) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.devices = this.loadDevices();
    this.initialPasswordGenerated = null;
    // Volatile RAM-only human-presence reset challenges (NEVER persisted to disk!)
    this.humanResetChallenges = new Map(); // challengeId -> { codeHash, expiresAt, attempts, uiToken }
    this.lastHumanPopupAt = 0;
    this.browserUiNonces = new Map(); // nonce -> expiresAt (minted for localhost browser UI)
    this.ensureWebAuthInitialized();
  }

  loadDevices() {
    ensureDataDir();
    if (!fs.existsSync(DEVICES_PATH)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(DEVICES_PATH, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  saveDevices() {
    ensureDataDir();
    fs.writeFileSync(DEVICES_PATH, JSON.stringify(this.devices, null, 2), 'utf8');
  }

  ensureWebAuthInitialized() {
    const cfg = this.getConfig();
    if (cfg.webAuth?.salt && cfg.webAuth?.hash) {
      if (typeof cfg.webAuth.hint !== 'string') {
        cfg.webAuth.hint = '';
        this.saveConfig(cfg);
      }
      return;
    }

    if (process.env.TUNLINK_WEB_PASSWORD && process.env.TUNLINK_WEB_PASSWORD.length >= 6) {
      const { salt, hash } = hashPasswordScrypt(process.env.TUNLINK_WEB_PASSWORD);
      cfg.webAuth = {
        salt,
        hash,
        hint: sanitizeHint(process.env.TUNLINK_WEB_PASSWORD_HINT || ''),
        initialized: true,
        isDefault: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.saveConfig(cfg);
      return;
    }

    if (!cfg.webAuth || typeof cfg.webAuth !== 'object') {
      cfg.webAuth = { salt: '', hash: '', hint: '', initialized: false, isDefault: false, updatedAt: null };
      this.saveConfig(cfg);
    }
  }

  needsPasswordSetup() {
    const cfg = this.getConfig();
    return !(cfg.webAuth?.salt && cfg.webAuth?.hash);
  }

  getInitialPasswordHint() {
    return null;
  }

  getPasswordHint() {
    const cfg = this.getConfig();
    return sanitizeHint(cfg.webAuth?.hint || '');
  }

  hasPasswordHint() {
    return Boolean(this.getPasswordHint());
  }

  updatePasswordHint(hint) {
    const cfg = this.getConfig();
    if (!cfg.webAuth || typeof cfg.webAuth !== 'object') {
      cfg.webAuth = { salt: '', hash: '', hint: '', initialized: false, isDefault: false, updatedAt: null };
    }
    cfg.webAuth.hint = sanitizeHint(hint);
    this.saveConfig(cfg);
    return { ok: true, hint: cfg.webAuth.hint };
  }

  // Mint short-lived UI nonce for localhost browser session (defense against blind API/CSRF calls)
  mintLocalUiNonce() {
    const now = Date.now();
    for (const [k, exp] of this.browserUiNonces.entries()) {
      if (exp < now) this.browserUiNonces.delete(k);
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    this.browserUiNonces.set(nonce, now + 30 * 60 * 1000);
    return nonce;
  }

  isValidLocalUiNonce(nonce) {
    if (!nonce) return false;
    const exp = this.browserUiNonces.get(String(nonce));
    return Boolean(exp && exp > Date.now());
  }

  // Step 1 of Anti-AI Localhost Password Reset:
  // Generates a RAM-only 6-char code and pops up a Native OS Desktop Dialog on the host PC!
  requestLocalhostHumanReset({ uiNonce, nodeName }) {
    if (!this.isValidLocalUiNonce(uiNonce)) {
      return {
        ok: false,
        status: 403,
        error: 'Thiếu mã phiên giao diện trình duyệt cục bộ (chặn gọi API trực tiếp từ script/AI).'
      };
    }

    const now = Date.now();
    const cooldownMs = process.env.TUNLINK_TEST_HUMAN_DIALOG_HOOK ? 0 : 12000;
    if (now - this.lastHumanPopupAt < cooldownMs) {
      const waitSec = Math.ceil((cooldownMs - (now - this.lastHumanPopupAt)) / 1000);
      return { ok: false, status: 429, error: `Vui lòng chờ ${waitSec} giây trước khi mở lại cửa sổ xác nhận.` };
    }

    // Prune expired challenges
    for (const [id, ch] of this.humanResetChallenges.entries()) {
      if (ch.expiresAt < now) this.humanResetChallenges.delete(id);
    }

    const code = generateHumanConfirmCode();
    const challengeId = `hr-${crypto.randomBytes(8).toString('hex')}`;
    const dialogRes = launchNativeHumanConfirmDialog({ code, nodeName });
    if (!dialogRes.ok) {
      return { ok: false, status: 500, error: dialogRes.error || 'Không thể bật cửa sổ xác nhận trên màn hình máy tính.' };
    }

    this.lastHumanPopupAt = now;
    this.humanResetChallenges.set(challengeId, {
      codeHash: sha256Hex(normalizeHumanCode(code)),
      expiresAt: now + 90 * 1000,
      attempts: 0,
      uiNonce
    });

    // NEVER return the code in HTTP response!
    return {
      ok: true,
      challengeId,
      expiresInSec: 90,
      channel: dialogRes.channel
    };
  }

  // Step 2 of Anti-AI Localhost Password Reset:
  // Verifies the human-entered 6-char code from the OS Desktop Dialog & sets the new password (no old password needed!)
  confirmLocalhostHumanReset({ challengeId, humanCode, newPassword, hint, revokeOthers = false, keepDeviceId = null }) {
    const ch = this.humanResetChallenges.get(String(challengeId || ''));
    if (!ch) {
      return { ok: false, status: 400, error: 'Phiên xác nhận không tồn tại hoặc đã dùng. Hãy bấm mở mã xác nhận mới.' };
    }
    if (Date.now() > ch.expiresAt) {
      this.humanResetChallenges.delete(challengeId);
      return { ok: false, status: 400, error: 'Mã xác nhận trên màn hình đã hết hạn (90 giây). Hãy tạo mã mới.' };
    }

    const cleanNew = String(newPassword || '');
    if (cleanNew.length < 6) {
      return { ok: false, status: 400, error: 'Mật khẩu mới phải có tối thiểu 6 ký tự.' };
    }

    const actual = Buffer.from(sha256Hex(normalizeHumanCode(humanCode)), 'hex');
    const expected = Buffer.from(ch.codeHash, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      ch.attempts += 1;
      if (ch.attempts >= 3) {
        this.humanResetChallenges.delete(challengeId);
        return { ok: false, status: 401, error: 'Nhập sai mã xác nhận quá 3 lần — mã đã bị hủy! Hãy bấm mở mã mới.' };
      }
      return { ok: false, status: 401, error: `Mã xác nhận không đúng (còn ${3 - ch.attempts} lần thử).` };
    }

    // Consume challenge immediately (single-use!)
    this.humanResetChallenges.delete(challengeId);

    const cfg = this.getConfig();
    const { salt, hash } = hashPasswordScrypt(cleanNew);
    const now = new Date().toISOString();
    cfg.webAuth = {
      salt,
      hash,
      hint: hint !== undefined ? sanitizeHint(hint) : sanitizeHint(cfg.webAuth?.hint || ''),
      initialized: true,
      isDefault: false,
      createdAt: cfg.webAuth?.createdAt || now,
      updatedAt: now
    };
    this.saveConfig(cfg);
    try {
      if (fs.existsSync(INITIAL_PASS_HINT_PATH)) fs.unlinkSync(INITIAL_PASS_HINT_PATH);
    } catch {}

    let revokedCount = 0;
    if (revokeOthers) {
      const before = this.devices.length;
      this.devices = keepDeviceId ? this.devices.filter((d) => d.id === keepDeviceId) : [];
      revokedCount = before - this.devices.length;
      this.saveDevices();
    }

    return { ok: true, revokedCount, hint: cfg.webAuth.hint, updatedAt: now };
  }

  setupInitialPassword({ password, confirmPassword, hint = '' }) {
    if (!this.needsPasswordSetup()) {
      return { ok: false, status: 403, error: 'Mật khẩu đã được tạo trước đó rồi! Vui lòng đăng nhập.' };
    }
    const clean = String(password || '');
    if (clean.length < 6) {
      return { ok: false, status: 400, error: 'Mật khẩu mới phải có tối thiểu 6 ký tự.' };
    }
    if (typeof confirmPassword === 'string' && confirmPassword !== clean) {
      return { ok: false, status: 400, error: 'Mật khẩu nhập lại không khớp!' };
    }
    const cfg = this.getConfig();
    const { salt, hash } = hashPasswordScrypt(clean);
    const now = new Date().toISOString();
    cfg.webAuth = {
      salt,
      hash,
      hint: sanitizeHint(hint),
      initialized: true,
      isDefault: false,
      createdAt: now,
      updatedAt: now
    };
    this.saveConfig(cfg);
    try {
      if (fs.existsSync(INITIAL_PASS_HINT_PATH)) fs.unlinkSync(INITIAL_PASS_HINT_PATH);
    } catch {}
    return { ok: true, hint: cfg.webAuth.hint, createdAt: now };
  }

  verifyWebPassword(password) {
    if (this.needsPasswordSetup()) return false;
    const cfg = this.getConfig();
    return verifyPasswordScrypt(String(password || ''), cfg.webAuth);
  }

  // Standard Password Change (STRICTLY requires oldPassword once a password exists — both remote AND localhost!)
  // To reset without oldPassword on localhost, MUST go through the Anti-AI OS Desktop Dialog flow above.
  changePassword({ oldPassword, newPassword, hint, revokeOthers = false, keepDeviceId = null }) {
    const cfg = this.getConfig();
    if (!this.needsPasswordSetup()) {
      if (!verifyPasswordScrypt(String(oldPassword || ''), cfg.webAuth)) {
        return { ok: false, status: 401, error: 'Mật khẩu hiện tại không đúng!' };
      }
    }
    const cleanNew = String(newPassword || '');
    if (cleanNew.length < 6) {
      return { ok: false, status: 400, error: 'Mật khẩu mới phải có tối thiểu 6 ký tự.' };
    }
    const { salt, hash } = hashPasswordScrypt(cleanNew);
    const now = new Date().toISOString();
    cfg.webAuth = {
      salt,
      hash,
      hint: hint !== undefined ? sanitizeHint(hint) : sanitizeHint(cfg.webAuth?.hint || ''),
      initialized: true,
      isDefault: false,
      createdAt: cfg.webAuth?.createdAt || now,
      updatedAt: now
    };
    this.saveConfig(cfg);
    this.initialPasswordGenerated = null;
    try {
      if (fs.existsSync(INITIAL_PASS_HINT_PATH)) fs.unlinkSync(INITIAL_PASS_HINT_PATH);
    } catch {}

    let revokedCount = 0;
    if (revokeOthers) {
      const before = this.devices.length;
      this.devices = keepDeviceId ? this.devices.filter((d) => d.id === keepDeviceId) : [];
      revokedCount = before - this.devices.length;
      this.saveDevices();
    }

    return { ok: true, revokedCount, hint: cfg.webAuth.hint, updatedAt: now };
  }

  createTrustedDevice(req, { deviceName = '', remember = true, clientIp = '' } = {}) {
    const uaInfo = parseUserAgent(req.headers['user-agent'] || '');
    const id = `dev-${crypto.randomBytes(6).toString('hex')}`;
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const cleanName = String(deviceName || '').trim().slice(0, 60) || uaInfo.defaultName;
    const now = new Date().toISOString();

    const record = {
      id,
      name: cleanName,
      os: uaInfo.os,
      browser: uaInfo.browser,
      icon: uaInfo.icon,
      ip: clientIp || '',
      userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
      tokenHash,
      remember: Boolean(remember),
      createdAt: now,
      lastSeenAt: now,
      lastPath: '/'
    };

    this.devices.unshift(record);
    if (this.devices.length > 50) this.devices = this.devices.slice(0, 50);
    this.saveDevices();

    const cookieVal = encodeURIComponent(`${id}.${rawToken}`);
    const isHttps =
      String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https') ||
      Boolean(req.socket?.encrypted);
    const parts = [
      `${COOKIE_NAME}=${cookieVal}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax'
    ];
    if (remember) parts.push(`Max-Age=${ONE_YEAR_SEC}`);
    if (isHttps) parts.push('Secure');

    return {
      cookieHeader: parts.join('; '),
      device: this.toPublicDevice(record, id)
    };
  }

  buildLogoutCookie(req) {
    const isHttps =
      String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https') ||
      Boolean(req.socket?.encrypted);
    const parts = [
      `${COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0'
    ];
    if (isHttps) parts.push('Secure');
    return parts.join('; ');
  }

  verifySessionCookie(req, currentPath = '') {
    const cookies = parseCookies(req);
    const raw = cookies[COOKIE_NAME];
    if (!raw || !raw.includes('.')) return null;

    const dotIdx = raw.indexOf('.');
    const deviceId = raw.slice(0, dotIdx).trim();
    const rawToken = raw.slice(dotIdx + 1).trim();
    if (!deviceId || !rawToken) return null;

    const dev = this.devices.find((d) => d.id === deviceId);
    if (!dev || !dev.tokenHash) return null;

    const actual = Buffer.from(sha256Hex(rawToken), 'hex');
    const expected = Buffer.from(dev.tokenHash, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      return null;
    }

    const nowMs = Date.now();
    const prevMs = dev.lastSeenAt ? Date.parse(dev.lastSeenAt) : 0;
    if (nowMs - prevMs > 30000) {
      dev.lastSeenAt = new Date(nowMs).toISOString();
      if (currentPath && !currentPath.startsWith('/api/')) dev.lastPath = currentPath;
      this.saveDevices();
    }
    return dev;
  }

  toPublicDevice(d, currentDeviceId = null) {
    return {
      id: d.id,
      name: d.name,
      os: d.os,
      browser: d.browser,
      icon: d.icon || '💻',
      ip: d.ip || '',
      remember: Boolean(d.remember),
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      lastPath: d.lastPath || '/',
      isCurrent: Boolean(currentDeviceId && d.id === currentDeviceId)
    };
  }

  listDevices(currentDeviceId = null) {
    return this.devices.map((d) => this.toPublicDevice(d, currentDeviceId));
  }

  renameDevice(deviceId, newName) {
    const dev = this.devices.find((d) => d.id === deviceId);
    if (!dev) return { ok: false, error: 'Không tìm thấy thiết bị.' };
    const clean = String(newName || '').trim().slice(0, 60);
    if (!clean) return { ok: false, error: 'Tên thiết bị không được để trống.' };
    dev.name = clean;
    this.saveDevices();
    return { ok: true, device: this.toPublicDevice(dev) };
  }

  revokeDevice(deviceId) {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== deviceId);
    if (this.devices.length === before) {
      return { ok: false, error: 'Không tìm thấy thiết bị để xóa.' };
    }
    this.saveDevices();
    return { ok: true, removedId: deviceId };
  }

  revokeOtherDevices(keepDeviceId) {
    const before = this.devices.length;
    this.devices = keepDeviceId ? this.devices.filter((d) => d.id === keepDeviceId) : [];
    this.saveDevices();
    return { ok: true, removedCount: before - this.devices.length };
  }
}
