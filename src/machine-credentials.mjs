import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir, getOsUsername } from './config.mjs';
import { getOrCreateVaultKeyFile, encryptVaultSecret, decryptVaultSecret } from './vault-crypto.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const execFileAsync = promisify(execFile);

/**
 * Resolve vault and encryption key file paths for a given TunLink data directory.
 */
export function getVaultPaths(dataDir = DATA_DIR) {
  const dir = path.resolve(String(dataDir || DATA_DIR));
  return {
    dir,
    vaultPath: path.join(dir, 'machine-admin.vault.json'),
    keyPath: path.join(dir, 'machine-admin.key')
  };
}

function ensureTargetDataDir(dir) {
  if (path.resolve(dir) === path.resolve(DATA_DIR)) {
    ensureDataDir();
    return;
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function getOrCreateVaultKey(dataDir = DATA_DIR) {
  const { dir, keyPath } = getVaultPaths(dataDir);
  return getOrCreateVaultKeyFile(keyPath, () => ensureTargetDataDir(dir));
}

function encryptSecret(plain, dataDir = DATA_DIR) {
  const { dir, keyPath } = getVaultPaths(dataDir);
  return encryptVaultSecret(String(plain ?? ''), keyPath, () => ensureTargetDataDir(dir));
}

function decryptSecret(stored, dataDir = DATA_DIR) {
  const { keyPath } = getVaultPaths(dataDir);
  return decryptVaultSecret(stored, keyPath);
}

/**
 * Read and decrypt the saved OS/Admin credentials on this machine, or return null if unset.
 */
export function getSavedOsCredentials({ dataDir = DATA_DIR } = {}) {
  const { vaultPath } = getVaultPaths(dataDir);
  if (!fs.existsSync(vaultPath)) return null;
  try {
    const raw = fs.readFileSync(vaultPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const password = decryptSecret(parsed?.passwordEnc || '', dataDir);
    if (!password) return null;
    return {
      username: String(parsed?.username || '').trim(),
      password,
      domain: String(parsed?.domain || '').trim(),
      savedAt: parsed?.savedAt || null
    };
  } catch {
    return null;
  }
}

/**
 * Return non-secret metadata describing whether OS/Admin credentials are stored on this machine.
 */
export function getSavedOsCredentialsStatus({ dataDir = DATA_DIR } = {}) {
  const creds = getSavedOsCredentials({ dataDir });
  return {
    hasSavedPassword: Boolean(creds?.password),
    username: creds?.username || '',
    domain: creds?.domain || '',
    savedAt: creds?.savedAt || null
  };
}

/**
 * Encrypt and persist OS/Admin credentials with AES-256-GCM and mode 0600.
 */
export function saveOsCredentials({ username = '', password = '', domain = '', dataDir = DATA_DIR } = {}) {
  const cleanPass = String(password ?? '');
  if (!cleanPass) {
    throw new Error('Mật khẩu hệ điều hành không được để trống.');
  }
  const cleanUser = String(username || getOsUsername() || '').trim();
  const cleanDomain = String(domain || '').trim().replace(/[\r\n\0]/g, '');
  const { dir, vaultPath } = getVaultPaths(dataDir);
  ensureTargetDataDir(dir);

  const payload = {
    version: 1,
    username: cleanUser,
    domain: cleanDomain,
    passwordEnc: encryptSecret(cleanPass, dataDir),
    savedAt: new Date().toISOString()
  };
  atomicWriteFileSync(vaultPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  return getSavedOsCredentialsStatus({ dataDir });
}

/**
 * Delete the encrypted OS/Admin credential vault from this machine.
 */
export function clearSavedOsCredentials({ dataDir = DATA_DIR } = {}) {
  const { vaultPath } = getVaultPaths(dataDir);
  try {
    if (fs.existsSync(vaultPath)) {
      fs.unlinkSync(vaultPath);
    }
  } catch {}
  return {
    ok: true,
    cleared: true,
    hasSavedPassword: false
  };
}

/**
 * Resolve the effective OS/sudo password, preferring an explicit caller password then the vault.
 */
export function getEffectiveSudoPassword(explicitPassword = '', { dataDir = DATA_DIR } = {}) {
  const explicit = String(explicitPassword ?? '');
  if (explicit) {
    return { password: explicit, source: 'explicit' };
  }
  const saved = getSavedOsCredentials({ dataDir });
  if (saved?.password) {
    return { password: saved.password, source: 'vault' };
  }
  return { password: '', source: 'none' };
}

/**
 * Verify a Linux sudo password non-interactively via `sudo -S -k -p '' true`.
 */
export async function verifyLinuxSudoPassword(password, timeoutMs = 15000) {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    return { ok: true };
  }
  const pass = String(password ?? '');
  if (!pass) {
    return { ok: false, needsSudoPassword: true, error: 'Thiếu mật khẩu sudo.' };
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const child = spawn('sudo', ['-S', '-k', '-p', '', 'true'], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, needsSudoPassword: true, error: 'Quá thời gian kiểm tra mật khẩu sudo.' });
    }, timeoutMs);

    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-2000); });
    child.on('error', (err) => {
      finish({ ok: false, needsSudoPassword: true, error: err.message });
    });
    child.on('exit', (code) => {
      if (code === 0) {
        finish({ ok: true });
      } else {
        finish({
          ok: false,
          needsSudoPassword: true,
          error: 'Mật khẩu sudo không đúng. Vui lòng kiểm tra lại mật khẩu đăng nhập Ubuntu.'
        });
      }
    });
    try {
      child.stdin.write(`${pass}\n`, 'utf8');
      child.stdin.end();
    } catch {}
  });
}

/**
 * Execute a Linux admin command via root, passwordless sudo, or explicit/vault sudo password.
 */
export async function runLinuxAdminCommand(command, sudoPassword = '', timeoutMs = 180000, { dataDir = DATA_DIR } = {}) {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    const { stdout, stderr } = await execFileAsync('/bin/bash', ['-c', command], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024
    });
    return { ok: true, stdout, stderr };
  }

  // Always prefer passwordless sudo -n first when no explicit fresh sudoPassword override was passed
  if (!String(sudoPassword || '').trim()) {
    try {
      const { stdout, stderr } = await execFileAsync('sudo', ['-n', '/bin/bash', '-c', command], {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024
      });
      return { ok: true, stdout, stderr, method: 'sudo-nopasswd' };
    } catch (err) {
      const msg = `${err.stderr || ''}\n${err.message || ''}`;
      if (!/password is required|a password is required|terminal is required|sudo:/i.test(msg)) {
        throw err;
      }
    }
  }

  const { password: effPass, source } = getEffectiveSudoPassword(sudoPassword, { dataDir });

  if (!effPass) {
    return {
      ok: false,
      needsSudoPassword: true,
      error: 'Máy Ubuntu/Linux cần mật khẩu sudo hoặc kích hoạt bootstrap 1 lần (/etc/sudoers.d/tunlink-swarm) để cài phần mềm hoặc cấu hình hệ thống.'
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const child = spawn('sudo', ['-S', '-p', '', '/bin/bash', '-c', command], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, error: 'Quá thời gian cài đặt trên Linux.' });
    }, timeoutMs);

    child.stdin.on('error', () => {});
    child.stdout.on('data', (d) => { stdout = (stdout + d.toString('utf8')).slice(-8000); });
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-4000); });
    child.on('error', (err) => {
      finish({ ok: false, error: err.message });
    });
    child.on('exit', (code) => {
      if (code === 0) {
        finish({ ok: true, stdout, stderr });
      } else {
        const wrongPass = /incorrect password|try again|authentication failure/i.test(stderr);
        if (wrongPass && source === 'vault') {
          finish({
            ok: false,
            needsSudoPassword: true,
            savedPasswordInvalid: true,
            error: 'Mật khẩu hệ điều hành đã lưu trên TunLink không đúng hoặc đã thay đổi. Vui lòng cập nhật lại trong mục Tự động đăng nhập / Mật khẩu điều khiển.'
          });
          return;
        }
        finish({
          ok: false,
          needsSudoPassword: wrongPass,
          error: wrongPass
            ? 'Mật khẩu sudo không đúng. Vui lòng kiểm tra lại mật khẩu đăng nhập Ubuntu.'
            : (stderr || stdout || `Lệnh kết thúc với mã lỗi ${code}`).trim().slice(0, 400)
        });
      }
    });
    try {
      child.stdin.write(`${effPass}\n`, 'utf8');
      child.stdin.end();
    } catch {}
  });
}
