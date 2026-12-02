import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';

const DEVICES_PATH = path.join(DATA_DIR, 'trusted.devices.json');
const INITIAL_PASS_HINT_PATH = path.join(DATA_DIR, 'initial-web-password.txt');
const COOKIE_NAME = 'tunlink_web_sess';
const ONE_YEAR_SEC = 365 * 24 * 60 * 60;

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

function generateInitialWebPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(6);
  let tail = '';
  for (let i = 0; i < 6; i++) tail += alphabet[bytes[i] % alphabet.length];
  return `tunlink-${tail}`;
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
      return;
    }

    // Only auto-set password when explicitly supplied via environment variable (headless/CI).
    // Otherwise start in First-Time Setup mode so the owner creates their own password on first visit!
    if (process.env.TUNLINK_WEB_PASSWORD && process.env.TUNLINK_WEB_PASSWORD.length >= 6) {
      const { salt, hash } = hashPasswordScrypt(process.env.TUNLINK_WEB_PASSWORD);
      cfg.webAuth = {
        salt,
        hash,
        initialized: true,
        isDefault: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.saveConfig(cfg);
      return;
    }

    if (!cfg.webAuth || typeof cfg.webAuth !== 'object') {
      cfg.webAuth = { salt: '', hash: '', initialized: false, isDefault: false, updatedAt: null };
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

  setupInitialPassword({ password, confirmPassword }) {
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
      initialized: true,
      isDefault: false,
      createdAt: now,
      updatedAt: now
    };
    this.saveConfig(cfg);
    try {
      if (fs.existsSync(INITIAL_PASS_HINT_PATH)) fs.unlinkSync(INITIAL_PASS_HINT_PATH);
    } catch {}
    return { ok: true, createdAt: now };
  }

  verifyWebPassword(password) {
    if (this.needsPasswordSetup()) return false;
    const cfg = this.getConfig();
    return verifyPasswordScrypt(String(password || ''), cfg.webAuth);
  }

  changePassword({ oldPassword, newPassword, revokeOthers = false, keepDeviceId = null }) {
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
    cfg.webAuth = {
      salt,
      hash,
      initialized: true,
      isDefault: false,
      createdAt: cfg.webAuth?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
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

    return { ok: true, revokedCount, updatedAt: cfg.webAuth.updatedAt };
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

    // Throttle lastSeenAt persistence (write at most once per 30s per device)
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
