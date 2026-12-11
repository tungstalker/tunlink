// TunLink PoUW Ledger - Ed25519 wallet, signer and encrypted keystore.
// Zero external dependencies: only node:crypto, node:fs, node:path.
//
// Design notes:
// - Addresses keep the legacy `TLA1_` prefix and derivation (sha256 of the SPKI DER
//   public key, first 32 hex chars) so existing wallets / UI keep working unchanged.
// - Private keys are never serialized by JSON.stringify(wallet) and never included in
//   public info. API layers must use walletPublicInfo()/redactPrivateMaterial().
// - Keystores are encrypted with scrypt (N=16384, r=8, p=1) + AES-256-GCM.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const WALLET_ADDRESS_PREFIX = 'TLA1_';
export const KEYSTORE_TYPE = 'tunlink-pouw-keystore';
export const KEYSTORE_VERSION = 1;
export const DEFAULT_SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
export const MIN_PASSWORD_LENGTH = 8;

const HEX_RE = /^[a-f0-9]+$/i;

function serializeCanonical(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') return JSON.stringify(value.toString());
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;

  if (typeof value.toJSON === 'function') {
    return serializeCanonical(value.toJSON());
  }

  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) {
      const serialized = serializeCanonical(value[i]);
      items.push(serialized === undefined ? 'null' : serialized);
    }
    return `[${items.join(',')}]`;
  }

  const keys = Object.keys(value).sort();
  const pairs = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const serialized = serializeCanonical(value[key]);
    if (serialized !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${serialized}`);
    }
  }
  return `{${pairs.join(',')}}`;
}

export function canonicalJson(value) {
  const result = serializeCanonical(value);
  return result === undefined ? 'null' : result;
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input)
      : Buffer.from(String(input ?? ''), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function spkiDerFromPublicKey(publicKeyPem) {
  const keyObj = typeof publicKeyPem === 'object' && publicKeyPem !== null
    ? publicKeyPem
    : crypto.createPublicKey(publicKeyPem);
  return keyObj.export({ type: 'spki', format: 'der' });
}

export function deriveWalletAddress(publicKeyPem) {
  const der = spkiDerFromPublicKey(publicKeyPem);
  return `${WALLET_ADDRESS_PREFIX}${sha256Hex(der).slice(0, 32)}`;
}

export function isValidWalletAddress(address) {
  return typeof address === 'string'
    && address.startsWith(WALLET_ADDRESS_PREFIX)
    && address.length === WALLET_ADDRESS_PREFIX.length + 32
    && HEX_RE.test(address.slice(WALLET_ADDRESS_PREFIX.length));
}

export function generateWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const der = spkiDerFromPublicKey(publicKey);
  const walletAddress = deriveWalletAddress(publicKey);

  const wallet = {
    scheme: 'ed25519',
    walletAddress,
    publicKeyPem: publicKey,
    publicKeyHex: der.toString('hex'),
    privateKeyPem: privateKey,
    createdAt: Date.now()
  };

  // Private key must never leak through JSON serialization.
  Object.defineProperty(wallet, 'toJSON', {
    value() { return walletPublicInfo(this); },
    enumerable: false
  });
  return wallet;
}

export function walletPublicInfo(wallet) {
  if (!wallet || typeof wallet !== 'object') return null;
  return {
    scheme: wallet.scheme || 'ed25519',
    walletAddress: wallet.walletAddress,
    publicKeyPem: wallet.publicKeyPem,
    publicKeyHex: wallet.publicKeyHex,
    createdAt: wallet.createdAt || 0
  };
}

const PRIVATE_KEY_FIELD_RE = /(private|secret|seed|mnemonic|passphrase)(key)?/i;

export function redactPrivateMaterial(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Redact PEM private key blocks that may be embedded in a message/log line.
    return value.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]');
  }
  if (typeof value === 'function') return '[function]';
  if (typeof value !== 'object') return value;
  if (depth > 8) return '[depth-limit]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);

  if (Array.isArray(value)) return value.map((v) => redactPrivateMaterial(v, depth + 1, seen));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (PRIVATE_KEY_FIELD_RE.test(key) && typeof val === 'string' && val.length > 0) {
      out[key] = '[REDACTED]';
    } else if (PRIVATE_KEY_FIELD_RE.test(key) && val !== null && typeof val === 'object') {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactPrivateMaterial(val, depth + 1, seen);
    }
  }
  return out;
}

export function assertNoPrivateMaterial(obj, context = 'payload') {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj === undefined ? null : obj);
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) || /"privateKeyPem"\s*:\s*"[^"]+"/i.test(text)) {
    throw new Error(`Từ chối trả về dữ liệu chứa private key (${context}).`);
  }
  return obj;
}

// Transaction signing body: everything except the signature itself and the derived PoW hash.
export function txSigningBody(tx) {
  if (!tx || typeof tx !== 'object') return null;
  const body = {};
  for (const [key, value] of Object.entries(tx)) {
    if (key === 'signature' || key === 'signingBody' || key === 'txHash') continue;
    if (key === 'pow' && value && typeof value === 'object') {
      body.pow = { nonce: value.nonce };
      continue;
    }
    body[key] = value;
  }
  return body;
}

export function signPayload(privateKeyPem, payloadObj) {
  const buf = Buffer.from(canonicalJson(payloadObj), 'utf8');
  return crypto.sign(null, buf, privateKeyPem).toString('base64');
}

export function verifyPayloadSignature(publicKeyPem, payloadObj, signatureB64) {
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) return false;
  if (typeof signatureB64 !== 'string' || !signatureB64.trim()) return false;
  try {
    const buf = Buffer.from(canonicalJson(payloadObj), 'utf8');
    const sigBuf = Buffer.from(signatureB64, 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, buf, publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

export function signTransaction(wallet, tx) {
  if (!wallet || !wallet.privateKeyPem) {
    throw new Error('Không có private key trong bộ nhớ để ký giao dịch.');
  }
  const body = txSigningBody(tx);
  const signature = signPayload(wallet.privateKeyPem, body);
  const output = { ...body, signature };
  if (tx.pow && tx.pow.hash) output.pow = { ...tx.pow };
  return output;
}

export function verifyTransactionSignature(tx) {
  if (!tx || typeof tx !== 'object') return false;
  if (typeof tx.publicKey !== 'string' && typeof tx.publicKeyPem !== 'string') return false;
  const publicKey = tx.publicKey || tx.publicKeyPem;
  const declared = tx.from && tx.from !== 'TLA1_SYSTEM' ? tx.from : tx.to;
  try {
    const derived = deriveWalletAddress(publicKey);
    if (declared && derived !== declared) return false;
  } catch {
    return false;
  }
  return verifyPayloadSignature(publicKey, txSigningBody(tx), tx.signature);
}

// ---------------------------------------------------------------------------
// Encrypted keystore (scrypt + AES-256-GCM)
// ---------------------------------------------------------------------------

function keystoreAad(meta) {
  return Buffer.from(canonicalJson({
    type: KEYSTORE_TYPE,
    version: meta.version,
    address: meta.address,
    kdf: { name: 'scrypt', N: meta.kdf.N, r: meta.kdf.r, p: meta.kdf.p, salt: meta.kdf.salt }
  }), 'utf8');
}

export function createKeystore(wallet, password, { scrypt: scryptParams = DEFAULT_SCRYPT } = {}) {
  if (!wallet || !wallet.privateKeyPem) throw new Error('Ví không hợp lệ để tạo keystore.');
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Mật khẩu keystore phải có ít nhất ${MIN_PASSWORD_LENGTH} ký tự.`);
  }
  const salt = crypto.randomBytes(16);
  const N = Math.max(1024, Math.floor(Number(scryptParams.N) || DEFAULT_SCRYPT.N));
  const r = Math.max(1, Math.floor(Number(scryptParams.r) || DEFAULT_SCRYPT.r));
  const p = Math.max(1, Math.floor(Number(scryptParams.p) || DEFAULT_SCRYPT.p));
  const dk = crypto.scryptSync(password, salt, 32, { N, r, p, maxmem: scryptParams.maxmem || DEFAULT_SCRYPT.maxmem });
  const iv = crypto.randomBytes(12);

  const meta = {
    type: KEYSTORE_TYPE,
    version: KEYSTORE_VERSION,
    address: wallet.walletAddress,
    publicKeyPem: wallet.publicKeyPem,
    publicKeyHex: wallet.publicKeyHex,
    scheme: 'ed25519',
    createdAt: Date.now(),
    kdf: { name: 'scrypt', N, r, p, salt: salt.toString('hex') }
  };

  const cipher = crypto.createCipheriv('aes-256-gcm', dk, iv);
  cipher.setAAD(keystoreAad(meta));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(wallet.privateKeyPem, 'utf8')),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();

  return {
    ...meta,
    cipher: {
      name: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64')
    }
  };
}

export function decryptKeystore(keystore, password) {
  if (!keystore || keystore.type !== KEYSTORE_TYPE) {
    throw new Error('Tệp keystore không đúng định dạng TunLink PoUW.');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Cần mật khẩu để mở keystore.');
  }
  const kdf = keystore.kdf || {};
  const salt = Buffer.from(String(kdf.salt || ''), 'hex');
  const iv = Buffer.from(String(keystore.cipher?.iv || ''), 'base64');
  const tag = Buffer.from(String(keystore.cipher?.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(keystore.cipher?.ciphertext || ''), 'base64');
  if (!salt.length || !iv.length || tag.length !== 16 || !ciphertext.length) {
    throw new Error('Keystore bị hỏng hoặc thiếu trường bắt buộc.');
  }

  const dk = crypto.scryptSync(password, salt, 32, {
    N: Math.max(1024, Math.floor(Number(kdf.N) || DEFAULT_SCRYPT.N)),
    r: Math.max(1, Math.floor(Number(kdf.r) || DEFAULT_SCRYPT.r)),
    p: Math.max(1, Math.floor(Number(kdf.p) || DEFAULT_SCRYPT.p)),
    maxmem: DEFAULT_SCRYPT.maxmem
  });

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', dk, iv);
    decipher.setAAD(keystoreAad(keystore));
    decipher.setAuthTag(tag);
    const privateKeyPem = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const derived = deriveWalletAddress(keystore.publicKeyPem);
    if (derived !== keystore.address) {
      throw new Error('Địa chỉ ví trong keystore không khớp public key.');
    }
    const wallet = {
      scheme: 'ed25519',
      walletAddress: keystore.address,
      publicKeyPem: keystore.publicKeyPem,
      publicKeyHex: keystore.publicKeyHex || spkiDerFromPublicKey(keystore.publicKeyPem).toString('hex'),
      privateKeyPem,
      createdAt: keystore.createdAt || Date.now(),
      keystore: true
    };
    Object.defineProperty(wallet, 'toJSON', {
      value() { return walletPublicInfo(this); },
      enumerable: false
    });
    return wallet;
  } catch (err) {
    if (String(err.message || '').includes('keystore không khớp')) throw err;
    const error = new Error('Sai mật khẩu hoặc keystore đã bị sửa đổi (AES-GCM authentication failed).');
    error.code = 'KEYSTORE_AUTH_FAILED';
    throw error;
  }
}

export function saveKeystore(filePath, keystore, { mode = 0o600 } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(keystore, null, 2), { mode });
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, mode); } catch {}
  return filePath;
}

export function loadKeystore(filePath, password) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return decryptKeystore(JSON.parse(raw), password);
}

// Import the legacy clear-text wallet file (swarm-alliance.wallet.json) and upgrade
// it to an encrypted keystore without changing the address or the token balances.
export function fromLegacyWallet(legacy) {
  if (!legacy || typeof legacy !== 'object') throw new Error('Ví cũ không hợp lệ.');
  if (typeof legacy.privateKeyPem !== 'string' || !legacy.privateKeyPem.includes('PRIVATE KEY')) {
    throw new Error('Ví cũ không chứa private key PEM hợp lệ.');
  }
  const derived = deriveWalletAddress(legacy.publicKeyPem);
  if (legacy.walletAddress && derived !== legacy.walletAddress) {
    throw new Error('Địa chỉ ví cũ không khớp public key (ví có thể đã bị sửa).');
  }
  const wallet = {
    scheme: 'ed25519',
    walletAddress: derived,
    publicKeyPem: legacy.publicKeyPem,
    publicKeyHex: legacy.publicKeyHex || spkiDerFromPublicKey(legacy.publicKeyPem).toString('hex'),
    privateKeyPem: legacy.privateKeyPem,
    hardwareFingerprint: legacy.hardwareFingerprint || '',
    createdAt: Number(legacy.createdAt) || Date.now(),
    legacy: true
  };
  Object.defineProperty(wallet, 'toJSON', {
    value() { return walletPublicInfo(this); },
    enumerable: false
  });
  return wallet;
}

export function readLegacyWalletFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return fromLegacyWallet(JSON.parse(raw));
}
