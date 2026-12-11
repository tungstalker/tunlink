/**
 * TunLink Connect & Integration Hub — shared JSON store helpers.
 *
 * Zero dependencies. Every file is written atomically with 0600 permissions
 * because it holds API key hashes, connector secrets and outbound tool tokens.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
}

export function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, value, { mode = 0o600 } = {}) {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const body = `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode });
  try {
    fs.chmodSync(tmp, mode);
  } catch {}
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, mode);
  } catch {}
  return true;
}

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function randomId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function maskSecret(secret = '') {
  const s = String(secret || '');
  if (s.length <= 10) return s ? `${s.slice(0, 2)}...` : '';
  return `${s.slice(0, 10)}...${s.slice(-4)}`;
}

export function todayKey(now = Date.now()) {
  const d = new Date(now);
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function safeEqual(a = '', b = '') {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');
  if (left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

/**
 * Replace {{path.to.value}} placeholders inside a string.
 * Unknown paths resolve to an empty string so a bad template cannot leak
 * "[object Object]" into an outbound request.
 */
export function renderTemplate(template, vars = {}) {
  const src = String(template || '');
  return src.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, expr) => {
    let cur = vars;
    for (const part of String(expr).split('.')) {
      if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
      else return '';
    }
    if (cur === null || cur === undefined) return '';
    if (typeof cur === 'object') return JSON.stringify(cur);
    return String(cur);
  });
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function truncate(text, max = 400) {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
