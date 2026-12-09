import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function getUpdateCacheDir(dataDir) {
  return path.join(dataDir, 'update-cache');
}

export function getHostUpdateBundlePath(dataDir) {
  const p = path.join(getUpdateCacheDir(dataDir), 'tunlink-release.bundle');
  return fs.existsSync(p) ? p : '';
}

export function getHostManifestPath(dataDir) {
  return path.join(getUpdateCacheDir(dataDir), 'manifest.json');
}

export function getHostUpdateManifest(dataDir) {
  const manifestPath = getHostManifestPath(dataDir);
  const bundlePath = getHostUpdateBundlePath(dataDir);
  if (!bundlePath || !fs.existsSync(manifestPath)) {
    return { ok: true, available: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const stat = fs.statSync(bundlePath);
    return {
      ok: true,
      available: true,
      ...parsed,
      sizeBytes: stat.size
    };
  } catch (err) {
    return { ok: false, available: false, error: err.message };
  }
}

async function runGitCmd(gitBin, args, cwd, timeoutMs = 30000) {
  const { stdout, stderr } = await execFileAsync(gitBin, args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never'
    }
  });
  return { stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export async function stageHostUpdateBundle({ repoDir, dataDir, gitBin = 'git', version = '' }) {
  if (!repoDir || !dataDir || !fs.existsSync(path.join(repoDir, '.git'))) {
    return { ok: false, available: false, error: 'Thư mục hiện tại không phải Git repository.' };
  }

  const cacheDir = getUpdateCacheDir(dataDir);
  if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

  const tmpBundle = path.join(cacheDir, `tunlink-release-${Date.now()}.bundle.tmp`);
  const finalBundle = path.join(cacheDir, 'tunlink-release.bundle');

  try {
    const commitSha = (await runGitCmd(gitBin, ['rev-parse', 'HEAD'], repoDir)).stdout;
    const shortSha = (await runGitCmd(gitBin, ['rev-parse', '--short', 'HEAD'], repoDir)).stdout;
    const message = (await runGitCmd(gitBin, ['log', '-1', '--pretty=%s', 'HEAD'], repoDir)).stdout;
    let branch = 'main';
    try {
      const b = (await runGitCmd(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], repoDir)).stdout;
      if (b && b !== 'HEAD') branch = b;
    } catch {}

    let resolvedVersion = String(version || '').trim();
    if (!resolvedVersion) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8'));
        resolvedVersion = String(pkg.version || '').trim();
      } catch {}
    }

    try {
      await runGitCmd(gitBin, ['bundle', 'create', tmpBundle, 'HEAD', '--tags'], repoDir, 45000);
    } catch {
      await runGitCmd(gitBin, ['bundle', 'create', tmpBundle, 'HEAD'], repoDir, 45000);
    }

    // Verify bundle integrity before promoting it
    await runGitCmd(gitBin, ['bundle', 'verify', tmpBundle], repoDir, 20000);

    const bundleSha256 = sha256File(tmpBundle);
    const sizeBytes = fs.statSync(tmpBundle).size;
    if (fs.existsSync(finalBundle)) {
      try { fs.unlinkSync(finalBundle); } catch {}
    }
    fs.renameSync(tmpBundle, finalBundle);

    const manifest = {
      ok: true,
      available: true,
      version: resolvedVersion || shortSha,
      commitSha,
      shortSha,
      branch,
      message,
      bundleSha256,
      sizeBytes,
      stagedAt: new Date().toISOString()
    };
    fs.writeFileSync(getHostManifestPath(dataDir), JSON.stringify(manifest, null, 2), 'utf8');
    return manifest;
  } catch (err) {
    try {
      if (fs.existsSync(tmpBundle)) fs.unlinkSync(tmpBundle);
    } catch {}
    return {
      ok: false,
      available: false,
      error: (err.stderr || err.message || 'Không tạo được gói cache cập nhật trên Host.').slice(0, 240)
    };
  }
}

export function getTransactionPath(dataDir) {
  return path.join(dataDir, 'update-transaction.json');
}

export function readUpdateTransaction(dataDir) {
  const p = getTransactionPath(dataDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function writeUpdateTransaction(dataDir, tx) {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const p = getTransactionPath(dataDir);
  fs.writeFileSync(p, JSON.stringify(tx, null, 2), 'utf8');
  return tx;
}

export function clearUpdateTransaction(dataDir) {
  const p = getTransactionPath(dataDir);
  if (fs.existsSync(p)) {
    try { fs.unlinkSync(p); } catch {}
  }
}

export function getIncidentPath(dataDir) {
  return path.join(dataDir, 'update-incident.json');
}

export function readSystemIncident(dataDir) {
  const p = getIncidentPath(dataDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function recordSystemIncident(dataDir, incident) {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const entry = {
    id: `inc-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    severity: 'error',
    dismissed: false,
    createdAt: new Date().toISOString(),
    ...incident
  };
  fs.writeFileSync(getIncidentPath(dataDir), JSON.stringify(entry, null, 2), 'utf8');
  return entry;
}

export function dismissSystemIncident(dataDir) {
  const cur = readSystemIncident(dataDir);
  if (!cur) return null;
  cur.dismissed = true;
  cur.dismissedAt = new Date().toISOString();
  fs.writeFileSync(getIncidentPath(dataDir), JSON.stringify(cur, null, 2), 'utf8');
  return cur;
}
