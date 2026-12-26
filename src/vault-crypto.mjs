import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const HEX_64_RE = /^[a-fA-F0-9]{64}$/;
const ENC_V1_RE = /^enc:v1:([a-fA-F0-9]{24}):([a-fA-F0-9]{32}):([a-fA-F0-9]*)$/;

function tryChmod600(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms/filesystems without POSIX chmod support (e.g. Windows)
  }
}

function readExistingVaultKey(keyPath) {
  const hex = fs.readFileSync(keyPath, 'utf8').trim();
  if (!HEX_64_RE.test(hex)) {
    throw new Error(`Vault key file is corrupt or invalid (refusing to overwrite): ${path.basename(keyPath)}`);
  }
  return Buffer.from(hex, 'hex');
}

export function getOrCreateVaultKeyFile(keyPath, ensureDirFn = null) {
  if (typeof ensureDirFn === 'function') ensureDirFn();
  else fs.mkdirSync(path.dirname(keyPath), { recursive: true });

  try {
    const key = readExistingVaultKey(keyPath);
    tryChmod600(keyPath);
    return key;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const key = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    tryChmod600(keyPath);
    return key;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      const existing = readExistingVaultKey(keyPath);
      tryChmod600(keyPath);
      return existing;
    }
    throw err;
  }
}

export function encryptVaultSecret(plain, keyPath, ensureDirFn = null) {
  const s = String(plain ?? '');
  if (!s) return '';
  const key = getOrCreateVaultKeyFile(keyPath, ensureDirFn);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptVaultSecret(stored, keyPath) {
  const s = String(stored || '');
  if (!s) return '';
  if (!s.startsWith('enc:v1:')) return s;
  const match = ENC_V1_RE.exec(s);
  if (!match) return '';
  const [, ivHex, tagHex, dataHex] = match;
  if (dataHex.length % 2 !== 0) return '';
  try {
    const key = readExistingVaultKey(keyPath);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}
