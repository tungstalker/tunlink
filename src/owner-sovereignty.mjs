// TunLink Owner Sovereignty Guard.
// Protects TunLink self-modification, updates, and privileged controls using:
//   - Two-factor owner credentials (normalized full name + master passphrase)
//   - Peppered scrypt (N=32768, r=8, p=1) + machine-local 0o600 key (never in git/source)
//   - AES-256-GCM sealed sovereign certificate + Ed25519 signing keypair
//   - Persistent exponential lockout (3->5m, 5->30m, 7+->24h) & constant-time compare
//   - Short-lived in-memory session tokens (never persisted or logged)
// Zero hardcoded names or passphrases anywhere in source code.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { getOrCreateVaultKeyFile } from './vault-crypto.mjs';

export const VAULT_FILENAME = 'owner-sovereignty.vault.json';
export const KEY_FILENAME = 'owner-sovereignty.key';
export const LOCK_FILENAME = 'owner-sovereignty.lock.json';
export const SCRYPT_PARAMS = Object.freeze({ N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
export const DEFAULT_SESSION_TTL_MS = 20 * 60 * 1000;

export function normalizeOwnerName(name) {
  return String(name || '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function canonicalPayloadBuffer(payload) {
  if (Buffer.isBuffer(payload)) return payload;
  if (typeof payload === 'string') return Buffer.from(payload, 'utf8');
  const sortKeys = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(sortKeys);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  };
  return Buffer.from(JSON.stringify(sortKeys(payload)), 'utf8');
}

function lockoutDurationMs(failedAttempts) {
  if (failedAttempts >= 7) return 24 * 60 * 60 * 1000;
  if (failedAttempts >= 5) return 30 * 60 * 1000;
  if (failedAttempts >= 3) return 5 * 60 * 1000;
  return 0;
}

export class OwnerSovereigntyGuard {
  constructor({ dataDir = DATA_DIR, clock = () => Date.now() } = {}) {
    this.dataDir = path.resolve(String(dataDir || DATA_DIR));
    this.vaultPath = path.join(this.dataDir, VAULT_FILENAME);
    this.keyPath = path.join(this.dataDir, KEY_FILENAME);
    this.lockPath = path.join(this.dataDir, LOCK_FILENAME);
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.sessions = new Map(); // token -> { expiresAt, ownerKeyFingerprint }
  }

  _ensureDir() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
  }

  _readVault() {
    try {
      if (!fs.existsSync(this.vaultPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  _readLockState() {
    try {
      if (!fs.existsSync(this.lockPath)) return { failedAttempts: 0, lockoutUntil: 0 };
      const parsed = JSON.parse(fs.readFileSync(this.lockPath, 'utf8'));
      const failedAttempts = Math.max(0, Math.floor(Number(parsed?.failedAttempts) || 0));
      const lockoutUntil = Math.max(0, Math.floor(Number(parsed?.lockoutUntil) || 0));
      return { failedAttempts, lockoutUntil };
    } catch {
      return { failedAttempts: 0, lockoutUntil: 0 };
    }
  }

  _writeLockState(state) {
    this._ensureDir();
    atomicWriteFileSync(
      this.lockPath,
      JSON.stringify({
        failedAttempts: Math.max(0, Math.floor(Number(state?.failedAttempts) || 0)),
        lockoutUntil: Math.max(0, Math.floor(Number(state?.lockoutUntil) || 0)),
        updatedAt: new Date(this.clock()).toISOString()
      }, null, 2),
      { encoding: 'utf8', mode: 0o600 }
    );
  }

  _deriveKeys(ownerName, masterPassphrase, saltHex, scryptCfg = SCRYPT_PARAMS) {
    const pepperKey = getOrCreateVaultKeyFile(this.keyPath, () => this._ensureDir());
    const saltBuf = Buffer.from(String(saltHex || ''), 'hex');
    const pepperedSalt = crypto.createHmac('sha256', pepperKey).update(saltBuf).digest();
    const combined = `${normalizeOwnerName(ownerName)}\x00${String(masterPassphrase ?? '')}`;
    const derived = crypto.scryptSync(combined, pepperedSalt, 64, {
      N: Number(scryptCfg?.N || SCRYPT_PARAMS.N),
      r: Number(scryptCfg?.r || SCRYPT_PARAMS.r),
      p: Number(scryptCfg?.p || SCRYPT_PARAMS.p),
      maxmem: SCRYPT_PARAMS.maxmem
    });
    return {
      verifyDigestHex: sha256Hex(derived.subarray(0, 32)),
      sealKey: derived.subarray(32, 64)
    };
  }

  _sealCert(sealKey, certObj) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', sealKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(certObj), 'utf8'),
      cipher.final()
    ]);
    const tag = cipher.getAuthTag();
    return {
      ivHex: iv.toString('hex'),
      tagHex: tag.toString('hex'),
      ciphertextHex: ciphertext.toString('hex')
    };
  }

  _openCert(sealKey, sealed) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', sealKey, Buffer.from(sealed.ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(sealed.tagHex, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertextHex, 'hex')),
      decipher.final()
    ]);
    return JSON.parse(plain.toString('utf8'));
  }

  _verifyRaw(ownerName, masterPassphrase) {
    const now = this.clock();
    const lock = this._readLockState();
    if (lock.lockoutUntil > now) {
      return {
        ok: false,
        code: 'OWNER_LOCKED_OUT',
        retryAfterMs: lock.lockoutUntil - now,
        lockoutUntil: lock.lockoutUntil,
        error: 'Xác minh chủ sở hữu đang tạm khóa do nhập sai nhiều lần.'
      };
    }

    const vault = this._readVault();
    if (!vault || !vault.saltHex || !vault.verifyDigestHex || !vault.sealedCert) {
      return { ok: false, code: 'OWNER_NOT_CONFIGURED', error: 'Chưa thiết lập danh tính chủ sở hữu.' };
    }

    let derived;
    try {
      derived = this._deriveKeys(ownerName, masterPassphrase, vault.saltHex, vault.scrypt);
    } catch {
      return { ok: false, code: 'OWNER_AUTH_FAILED', error: 'Xác minh chủ sở hữu thất bại.' };
    }

    const expected = Buffer.from(String(vault.verifyDigestHex), 'hex');
    const actual = Buffer.from(derived.verifyDigestHex, 'hex');
    const match = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

    if (!match) {
      const nextFails = lock.failedAttempts + 1;
      const dur = lockoutDurationMs(nextFails);
      const nextUntil = dur > 0 ? now + dur : 0;
      this._writeLockState({ failedAttempts: nextFails, lockoutUntil: nextUntil });
      if (nextUntil > now) {
        return {
          ok: false,
          code: 'OWNER_LOCKED_OUT',
          retryAfterMs: dur,
          lockoutUntil: nextUntil,
          error: 'Xác minh chủ sở hữu thất bại và đã kích hoạt tạm khóa bảo vệ.'
        };
      }
      return { ok: false, code: 'OWNER_AUTH_FAILED', error: 'Xác minh chủ sở hữu thất bại.' };
    }

    let cert;
    try {
      cert = this._openCert(derived.sealKey, vault.sealedCert);
    } catch {
      return { ok: false, code: 'OWNER_AUTH_FAILED', error: 'Xác minh chủ sở hữu thất bại.' };
    }

    if (lock.failedAttempts > 0 || lock.lockoutUntil > 0) {
      this._writeLockState({ failedAttempts: 0, lockoutUntil: 0 });
    }
    return { ok: true, vault, cert };
  }

  _pruneSessions(now = this.clock()) {
    for (const [token, s] of this.sessions.entries()) {
      if (!s || now >= s.expiresAt) this.sessions.delete(token);
    }
  }

  isConfigured() {
    return Boolean(this._readVault()?.verifyDigestHex);
  }

  isEnforced() {
    const v = this._readVault();
    return Boolean(v && v.enforced !== false && v.verifyDigestHex);
  }

  getStatus() {
    const now = this.clock();
    this._pruneSessions(now);
    const vault = this._readVault();
    const lock = this._readLockState();
    return {
      configured: Boolean(vault?.verifyDigestHex),
      enforced: Boolean(vault && vault.enforced !== false && vault.verifyDigestHex),
      locked: lock.lockoutUntil > now,
      failedAttempts: lock.failedAttempts,
      lockoutUntil: lock.lockoutUntil > now ? lock.lockoutUntil : 0,
      ownerKeyFingerprint: vault?.ownerKeyFingerprint || '',
      activeSessions: this.sessions.size
    };
  }

  enrollOwner({ ownerName, masterPassphrase, force = false } = {}) {
    const normName = normalizeOwnerName(ownerName);
    const pass = String(masterPassphrase ?? '');
    if (!normName || !pass) {
      return { ok: false, code: 'INVALID_CREDENTIALS', error: 'Cần nhập đầy đủ tên chủ sở hữu và mật khẩu.' };
    }
    if (this.isConfigured() && !force) {
      return { ok: false, code: 'ALREADY_CONFIGURED', error: 'Danh tính chủ sở hữu đã được thiết lập.' };
    }

    const nowIso = new Date(this.clock()).toISOString();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const ownerKeyFingerprint = sha256Hex(publicKey).slice(0, 32);
    const saltHex = crypto.randomBytes(32).toString('hex');
    const scryptCfg = { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p };
    const { verifyDigestHex, sealKey } = this._deriveKeys(normName, pass, saltHex, scryptCfg);
    const sealedCert = this._sealCert(sealKey, {
      ownerName: String(ownerName).normalize('NFC').trim(),
      ownerPrivateKeyPem: privateKey,
      createdAt: nowIso,
      role: 'SOVEREIGN_OWNER'
    });

    const vault = {
      version: 1,
      enforced: true,
      saltHex,
      scrypt: scryptCfg,
      verifyDigestHex,
      ownerKeyFingerprint,
      ownerPublicKeyPem: publicKey,
      sealedCert,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    this._ensureDir();
    atomicWriteFileSync(this.vaultPath, JSON.stringify(vault, null, 2), { encoding: 'utf8', mode: 0o600 });
    this._writeLockState({ failedAttempts: 0, lockoutUntil: 0 });
    this.sessions.clear();
    return { ok: true, ownerKeyFingerprint, enforced: true };
  }

  verifyOwner({ ownerName, masterPassphrase, ttlMs = DEFAULT_SESSION_TTL_MS } = {}) {
    const check = this._verifyRaw(ownerName, masterPassphrase);
    if (!check.ok) return check;
    const now = this.clock();
    this._pruneSessions(now);
    const safeTtl = Math.max(60_000, Math.min(24 * 60 * 60 * 1000, Math.floor(Number(ttlMs) || DEFAULT_SESSION_TTL_MS)));
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = now + safeTtl;
    this.sessions.set(token, { expiresAt, ownerKeyFingerprint: check.vault.ownerKeyFingerprint });
    return {
      ok: true,
      token,
      expiresAt,
      ownerKeyFingerprint: check.vault.ownerKeyFingerprint
    };
  }

  rotateCredentials({ currentName, currentPassphrase, newName, newPassphrase } = {}) {
    const check = this._verifyRaw(currentName, currentPassphrase);
    if (!check.ok) return check;
    const normNewName = normalizeOwnerName(newName);
    const nextPass = String(newPassphrase ?? '');
    if (!normNewName || !nextPass) {
      return { ok: false, code: 'INVALID_CREDENTIALS', error: 'Tên mới và mật khẩu mới không được để trống.' };
    }

    const nowIso = new Date(this.clock()).toISOString();
    const saltHex = crypto.randomBytes(32).toString('hex');
    const scryptCfg = { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p };
    const { verifyDigestHex, sealKey } = this._deriveKeys(normNewName, nextPass, saltHex, scryptCfg);
    const sealedCert = this._sealCert(sealKey, {
      ...check.cert,
      ownerName: String(newName).normalize('NFC').trim(),
      rotatedAt: nowIso
    });

    const nextVault = {
      ...check.vault,
      saltHex,
      scrypt: scryptCfg,
      verifyDigestHex,
      sealedCert,
      updatedAt: nowIso
    };
    atomicWriteFileSync(this.vaultPath, JSON.stringify(nextVault, null, 2), { encoding: 'utf8', mode: 0o600 });
    this._writeLockState({ failedAttempts: 0, lockoutUntil: 0 });
    this.sessions.clear();
    return { ok: true, ownerKeyFingerprint: nextVault.ownerKeyFingerprint, rotatedAt: nowIso };
  }

  validateSession(token) {
    const raw = String(token || '').trim();
    if (!raw) return { ok: false, code: 'OWNER_SESSION_REQUIRED', error: 'Thiếu token phiên chủ sở hữu.' };
    const now = this.clock();
    this._pruneSessions(now);
    const session = this.sessions.get(raw);
    if (!session || now >= session.expiresAt) {
      this.sessions.delete(raw);
      return { ok: false, code: 'OWNER_SESSION_INVALID', error: 'Phiên chủ sở hữu không hợp lệ hoặc đã hết hạn.' };
    }
    return { ok: true, expiresAt: session.expiresAt, ownerKeyFingerprint: session.ownerKeyFingerprint };
  }

  requireOwnerSession(token, { allowWhenUnconfigured = true } = {}) {
    if (!this.isEnforced() && allowWhenUnconfigured) {
      return { ok: true, unconfigured: true };
    }
    return this.validateSession(token);
  }

  lockSession(token) {
    const raw = String(token || '').trim();
    if (raw) this.sessions.delete(raw);
    return { ok: true };
  }

  revokeAllSessions() {
    this.sessions.clear();
    return { ok: true };
  }

  signUpdateManifest({ ownerName, masterPassphrase, payload } = {}) {
    const check = this._verifyRaw(ownerName, masterPassphrase);
    if (!check.ok) return check;
    const privPem = check.cert?.ownerPrivateKeyPem;
    if (!privPem) {
      return { ok: false, code: 'OWNER_KEY_MISSING', error: 'Không tìm thấy khóa ký chủ sở hữu.' };
    }
    const sig = crypto.sign(null, canonicalPayloadBuffer(payload), privPem);
    return {
      ok: true,
      signature: sig.toString('base64'),
      ownerKeyFingerprint: check.vault.ownerKeyFingerprint
    };
  }

  verifyUpdateManifest(payload, signatureB64) {
    const vault = this._readVault();
    if (!vault?.ownerPublicKeyPem) return false;
    try {
      const sig = Buffer.from(String(signatureB64 || ''), 'base64');
      if (sig.length === 0) return false;
      return crypto.verify(null, canonicalPayloadBuffer(payload), vault.ownerPublicKeyPem, sig);
    } catch {
      return false;
    }
  }
}
