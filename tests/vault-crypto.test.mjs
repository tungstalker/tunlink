import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getOrCreateVaultKeyFile,
  encryptVaultSecret,
  decryptVaultSecret
} from '../src/vault-crypto.mjs';

test('vault-crypto creates key with 0600, round-trips secrets, and preserves legacy plaintext', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vault-crypto-'));
  const keyPath = path.join(tmpDir, 'test.key');
  try {
    const enc = encryptVaultSecret('s3cr3t-t0k3n-việt-nam', keyPath);
    assert.ok(enc.startsWith('enc:v1:'));
    assert.equal(decryptVaultSecret(enc, keyPath), 's3cr3t-t0k3n-việt-nam');
    assert.equal(decryptVaultSecret('legacy-plain', keyPath), 'legacy-plain');
    assert.equal(decryptVaultSecret('', keyPath), '');
    if (process.platform !== 'win32') {
      const mode = fs.statSync(keyPath).mode & 0o777;
      assert.equal(mode, 0o600);
      // Loose existing permissions are tightened on read
      fs.chmodSync(keyPath, 0o644);
      getOrCreateVaultKeyFile(keyPath);
      assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('vault-crypto refuses to overwrite corrupt key and rejects malformed payloads without creating key', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vault-crypto-err-'));
  const keyPath = path.join(tmpDir, 'corrupt.key');
  const missingKeyPath = path.join(tmpDir, 'missing.key');
  try {
    fs.writeFileSync(keyPath, 'not-a-valid-hex-key', 'utf8');
    assert.throws(() => getOrCreateVaultKeyFile(keyPath), /corrupt or invalid/i);
    assert.equal(fs.readFileSync(keyPath, 'utf8'), 'not-a-valid-hex-key');
    assert.throws(() => encryptVaultSecret('hello', keyPath), /corrupt or invalid/i);

    assert.equal(decryptVaultSecret('enc:v1:zzzz:zzzz:zzzz', missingKeyPath), '');
    assert.equal(decryptVaultSecret('enc:v1:' + '0'.repeat(24) + ':' + '0'.repeat(32) + ':abc', missingKeyPath), '');
    assert.equal(decryptVaultSecret('enc:v1:' + '0'.repeat(24) + ':' + '0'.repeat(32) + ':aa', missingKeyPath), '');
    assert.equal(fs.existsSync(missingKeyPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
