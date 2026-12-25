import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const GITHUB_DESKTOP_RELEASE_BASE = 'https://github.com/tungstalker/tunlink/releases/download/desktop-latest';
export const GITHUB_MOBILE_RELEASE_BASE = 'https://github.com/tungstalker/tunlink/releases/download/mobile-latest';
export const GITHUB_RAW_MAIN_BASE = 'https://raw.githubusercontent.com/tungstalker/tunlink/main';

const DESKTOP_ARTIFACT_SPECS = [
  { key: 'linuxDeb', platform: 'linux', fileName: 'TunLink-Desktop-amd64.deb', routePath: '/download/linux-deb' },
  { key: 'linuxTar', platform: 'linux', fileName: 'TunLink-Desktop-linux-x86_64.tar.gz', routePath: '/download/linux-tar' },
  { key: 'macosDmg', platform: 'darwin', fileName: 'TunLink-Desktop-macos-universal.dmg', routePath: '/download/macos-dmg' },
  { key: 'macosZip', platform: 'darwin', fileName: 'TunLink-Desktop-macos-universal.zip', routePath: '/download/macos-zip' }
];

let activeInstallerSyncPromise = null;

function readJsonOrNull(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function getFileSizeSafe(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

export function getHostInstallersCatalog({ repoDir, mobileDistDir = null, publicOrigin = '', lanOrigin = '' } = {}) {
  const safeRepo = String(repoDir || '').trim();
  const safeMobileDir = mobileDistDir ? String(mobileDistDir).trim() : (safeRepo ? path.join(safeRepo, 'mobile', 'dist') : '');
  const desktopDistDir = safeRepo ? path.join(safeRepo, 'desktop', 'dist') : '';
  const desktopMeta = desktopDistDir ? readJsonOrNull(path.join(desktopDistDir, 'desktop-version.json')) : null;
  const mobileMeta = safeMobileDir ? readJsonOrNull(path.join(safeMobileDir, 'version.json')) : null;
  const pkgMeta = safeRepo ? readJsonOrNull(path.join(safeRepo, 'package.json')) : null;
  const appVer = String(pkgMeta?.version || '').trim();

  const pubBase = String(publicOrigin || '').replace(/\/+$/, '');
  const lanBase = String(lanOrigin || '').replace(/\/+$/, '');

  const buildItem = ({ id, platform, fileName, relPath, absPath, routePath, githubUrl, version = '', sha256 = '' }) => {
    const resolvedPath = absPath || (safeRepo && relPath ? path.join(safeRepo, relPath) : '');
    const exists = Boolean(resolvedPath && fs.existsSync(resolvedPath));
    const sizeBytes = exists ? getFileSizeSafe(resolvedPath) : 0;
    const hostAvailable = exists && sizeBytes > 0;
    return {
      id,
      platform,
      fileName,
      hostAvailable,
      sizeBytes,
      version: version || '',
      sha256: sha256 || '',
      hostPath: routePath,
      hostUrl: pubBase ? `${pubBase}${routePath}` : routePath,
      lanUrl: lanBase ? `${lanBase}${routePath}` : '',
      githubUrl
    };
  };

  const items = {
    windowsSetup: buildItem({
      id: 'windowsSetup',
      platform: 'win32',
      fileName: 'TunLink-Setup.exe',
      relPath: path.join('installer', 'windows', 'dist', 'TunLink-Setup.exe'),
      routePath: '/download/windows',
      githubUrl: `${GITHUB_RAW_MAIN_BASE}/installer/windows/dist/TunLink-Setup.exe`,
      version: appVer
    }),
    windowsDesktop: buildItem({
      id: 'windowsDesktop',
      platform: 'win32',
      fileName: 'TunLink-Desktop.exe',
      relPath: path.join('desktop', 'dist', 'TunLink-Desktop.exe'),
      routePath: '/download/desktop',
      githubUrl: `${GITHUB_RAW_MAIN_BASE}/desktop/dist/TunLink-Desktop.exe`,
      version: appVer
    }),
    linuxDeb: buildItem({
      id: 'linuxDeb',
      platform: 'linux',
      fileName: 'TunLink-Desktop-amd64.deb',
      relPath: path.join('desktop', 'dist', 'TunLink-Desktop-amd64.deb'),
      routePath: '/download/linux-deb',
      githubUrl: `${GITHUB_DESKTOP_RELEASE_BASE}/TunLink-Desktop-amd64.deb`,
      version: String(desktopMeta?.version || appVer || ''),
      sha256: String(desktopMeta?.artifacts?.linuxDeb?.sha256 || '')
    }),
    linuxTar: buildItem({
      id: 'linuxTar',
      platform: 'linux',
      fileName: 'TunLink-Desktop-linux-x86_64.tar.gz',
      relPath: path.join('desktop', 'dist', 'TunLink-Desktop-linux-x86_64.tar.gz'),
      routePath: '/download/linux-tar',
      githubUrl: `${GITHUB_DESKTOP_RELEASE_BASE}/TunLink-Desktop-linux-x86_64.tar.gz`,
      version: String(desktopMeta?.version || appVer || ''),
      sha256: String(desktopMeta?.artifacts?.linuxTar?.sha256 || '')
    }),
    macosDmg: buildItem({
      id: 'macosDmg',
      platform: 'darwin',
      fileName: 'TunLink-Desktop-macos-universal.dmg',
      relPath: path.join('desktop', 'dist', 'TunLink-Desktop-macos-universal.dmg'),
      routePath: '/download/macos-dmg',
      githubUrl: `${GITHUB_DESKTOP_RELEASE_BASE}/TunLink-Desktop-macos-universal.dmg`,
      version: String(desktopMeta?.version || appVer || ''),
      sha256: String(desktopMeta?.artifacts?.macosDmg?.sha256 || '')
    }),
    macosZip: buildItem({
      id: 'macosZip',
      platform: 'darwin',
      fileName: 'TunLink-Desktop-macos-universal.zip',
      relPath: path.join('desktop', 'dist', 'TunLink-Desktop-macos-universal.zip'),
      routePath: '/download/macos-zip',
      githubUrl: `${GITHUB_DESKTOP_RELEASE_BASE}/TunLink-Desktop-macos-universal.zip`,
      version: String(desktopMeta?.version || appVer || ''),
      sha256: String(desktopMeta?.artifacts?.macosZip?.sha256 || '')
    }),
    androidApk: buildItem({
      id: 'androidApk',
      platform: 'android',
      fileName: 'tunlink-agent.apk',
      absPath: safeMobileDir ? path.join(safeMobileDir, 'tunlink-agent.apk') : '',
      routePath: '/tunlink-agent.apk',
      githubUrl: `${GITHUB_MOBILE_RELEASE_BASE}/tunlink-agent.apk`,
      version: String(mobileMeta?.versionName || ''),
      sha256: String(mobileMeta?.sha256 || '')
    })
  };

  const allItems = Object.values(items);
  const hostReadyCount = allItems.filter((it) => it.hostAvailable).length;

  return {
    ok: true,
    desktopVersion: String(desktopMeta?.version || appVer || ''),
    desktopCommit: String(desktopMeta?.commit || ''),
    desktopSyncedAt: String(desktopMeta?.syncedAt || desktopMeta?.builtAt || ''),
    mobileVersionName: String(mobileMeta?.versionName || ''),
    mobileVersionCode: Number(mobileMeta?.versionCode) || 0,
    hostReadyCount,
    totalCount: allItems.length,
    items
  };
}

async function runHostInstallersSyncOnce({
  repoDir,
  mobileDistDir = null,
  fetchImpl = fetch,
  desktopReleaseBase = GITHUB_DESKTOP_RELEASE_BASE,
  mobileReleaseBase = GITHUB_MOBILE_RELEASE_BASE,
  force = false
} = {}) {
  const safeRepo = String(repoDir || '').trim();
  const safeMobileDir = mobileDistDir ? String(mobileDistDir).trim() : (safeRepo ? path.join(safeRepo, 'mobile', 'dist') : '');
  if (!force && process.env.TUNLINK_DISABLE_INSTALLER_SYNC === '1') {
    return {
      ok: true,
      skipped: true,
      reason: 'disabled',
      downloaded: [],
      errors: [],
      catalog: getHostInstallersCatalog({ repoDir: safeRepo, mobileDistDir: safeMobileDir })
    };
  }
  if (!safeRepo || !fs.existsSync(safeRepo)) {
    return {
      ok: false,
      downloaded: [],
      skipped: [],
      errors: ['Không tìm thấy thư mục cài đặt TunLink.'],
      catalog: getHostInstallersCatalog({ repoDir: safeRepo, mobileDistDir: safeMobileDir })
    };
  }

  const downloaded = [];
  const skipped = [];
  const errors = [];
  const desktopDistDir = path.join(safeRepo, 'desktop', 'dist');
  const localDesktopMetaPath = path.join(desktopDistDir, 'desktop-version.json');
  const localDesktopMeta = readJsonOrNull(localDesktopMetaPath);

  const dBase = String(desktopReleaseBase || GITHUB_DESKTOP_RELEASE_BASE).replace(/\/+$/, '');
  const mBase = String(mobileReleaseBase || GITHUB_MOBILE_RELEASE_BASE).replace(/\/+$/, '');
  const reqHeaders = { 'User-Agent': 'TunLink-Host-Mirror' };

  let remoteDesktopVersion = String(localDesktopMeta?.version || '');
  try {
    const metaRes = await fetchImpl(`${dBase}/desktop-version.json`, {
      signal: AbortSignal.timeout(10000),
      headers: reqHeaders
    });
    if (metaRes && metaRes.ok) {
      const remoteMeta = await metaRes.json().catch(() => null);
      if (remoteMeta && typeof remoteMeta === 'object' && remoteMeta.artifacts) {
        remoteDesktopVersion = String(remoteMeta.version || remoteDesktopVersion || '');
        if (!fs.existsSync(desktopDistDir)) fs.mkdirSync(desktopDistDir, { recursive: true });
        for (const spec of DESKTOP_ARTIFACT_SPECS) {
          const art = remoteMeta.artifacts[spec.key];
          const remoteFile = String(art?.file || spec.fileName).trim();
          const expectedSha = String(art?.sha256 || '').trim().toLowerCase();
          const destPath = path.join(desktopDistDir, spec.fileName);

          let localSha = '';
          if (fs.existsSync(destPath) && getFileSizeSafe(destPath) > 0) {
            const cachedArtSha = String(localDesktopMeta?.artifacts?.[spec.key]?.sha256 || '').trim().toLowerCase();
            if (expectedSha && cachedArtSha && cachedArtSha === expectedSha) {
              localSha = cachedArtSha;
            } else {
              try { localSha = sha256File(destPath); } catch {}
            }
          }

          if (localSha && (!expectedSha || localSha === expectedSha)) {
            skipped.push(spec.fileName);
            continue;
          }

          const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
          try {
            const fileRes = await fetchImpl(`${dBase}/${encodeURIComponent(remoteFile)}`, {
              signal: AbortSignal.timeout(90000),
              headers: reqHeaders
            });
            if (!fileRes || !fileRes.ok) {
              errors.push(`${spec.fileName}: HTTP ${fileRes?.status || 0}`);
              continue;
            }
            const buf = Buffer.from(await fileRes.arrayBuffer());
            if (buf.length < 1024) {
              errors.push(`${spec.fileName}: file quá nhỏ (${buf.length} bytes)`);
              continue;
            }
            const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
            if (/^[a-f0-9]{64}$/.test(expectedSha) && actualSha !== expectedSha) {
              errors.push(`${spec.fileName}: sai SHA-256`);
              continue;
            }
            fs.writeFileSync(tmpPath, buf);
            fs.renameSync(tmpPath, destPath);
            if (spec.fileName.endsWith('.tar.gz') || spec.fileName.endsWith('.deb')) {
              try { fs.chmodSync(destPath, 0o644); } catch {}
            }
            downloaded.push(spec.fileName);
          } catch (err) {
            errors.push(`${spec.fileName}: ${err?.message || String(err)}`);
          } finally {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
          }
        }

        const syncedDesktopMeta = {
          ...remoteMeta,
          syncedAt: new Date().toISOString()
        };
        writeJsonAtomic(localDesktopMetaPath, syncedDesktopMeta);
      } else {
        errors.push('desktop-version.json: dữ liệu không hợp lệ');
      }
    } else {
      errors.push(`desktop-version.json: HTTP ${metaRes?.status || 0}`);
    }
  } catch (err) {
    errors.push(`desktop-version.json: ${err?.message || String(err)}`);
  }

  let mobileVersionCode = Number(readJsonOrNull(path.join(safeMobileDir, 'version.json'))?.versionCode) || 0;
  if (safeMobileDir && process.env.TUNLINK_DISABLE_APK_SYNC !== '1') {
    const apkPath = path.join(safeMobileDir, 'tunlink-agent.apk');
    const mobileVerPath = path.join(safeMobileDir, 'version.json');
    const localMobileMeta = readJsonOrNull(mobileVerPath);
    try {
      const mRes = await fetchImpl(`${mBase}/mobile-version.json`, {
        signal: AbortSignal.timeout(10000),
        headers: reqHeaders
      });
      if (mRes && mRes.ok) {
        const remoteMobile = await mRes.json().catch(() => null);
        const remoteCode = Number(remoteMobile?.versionCode) || 0;
        const expectedApkSha = String(remoteMobile?.sha256 || '').trim().toLowerCase();
        const localApkExists = fs.existsSync(apkPath) && getFileSizeSafe(apkPath) > 100;
        let localApkSha = '';
        if (localApkExists) {
          const cachedSha = String(localMobileMeta?.sha256 || '').trim().toLowerCase();
          if (expectedApkSha && cachedSha === expectedApkSha) {
            localApkSha = cachedSha;
          } else {
            try { localApkSha = sha256File(apkPath); } catch {}
          }
        }
        const needApk =
          !localApkExists ||
          (remoteCode > 0 && remoteCode > (Number(localMobileMeta?.versionCode) || 0)) ||
          (/^[a-f0-9]{64}$/.test(expectedApkSha) && localApkSha !== expectedApkSha);

        if (!needApk) {
          skipped.push('tunlink-agent.apk');
          mobileVersionCode = Number(localMobileMeta?.versionCode) || remoteCode || mobileVersionCode;
        } else {
          const tmpApk = `${apkPath}.tmp.${process.pid}.${Date.now()}`;
          try {
            const apkFile = String(remoteMobile?.file || 'tunlink-agent.apk').trim();
            const apkRes = await fetchImpl(`${mBase}/${encodeURIComponent(apkFile)}`, {
              signal: AbortSignal.timeout(120000),
              headers: reqHeaders
            });
            if (!apkRes || !apkRes.ok) {
              errors.push(`tunlink-agent.apk: HTTP ${apkRes?.status || 0}`);
            } else {
              const buf = Buffer.from(await apkRes.arrayBuffer());
              if (buf.length < 100 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
                errors.push('tunlink-agent.apk: tệp APK không hợp lệ');
              } else {
                const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
                if (/^[a-f0-9]{64}$/.test(expectedApkSha) && actualSha !== expectedApkSha) {
                  errors.push('tunlink-agent.apk: sai SHA-256');
                } else {
                  if (!fs.existsSync(safeMobileDir)) fs.mkdirSync(safeMobileDir, { recursive: true });
                  fs.writeFileSync(tmpApk, buf);
                  fs.renameSync(tmpApk, apkPath);
                  const nextMobileMeta = {
                    versionCode: remoteCode || Number(localMobileMeta?.versionCode) || 20,
                    versionName: String(remoteMobile?.versionName || localMobileMeta?.versionName || '0.4.0-rust'),
                    sha256: actualSha,
                    sizeBytes: buf.length,
                    builtAt: String(remoteMobile?.builtAt || new Date().toISOString()),
                    syncedFrom: 'github'
                  };
                  writeJsonAtomic(mobileVerPath, nextMobileMeta);
                  mobileVersionCode = nextMobileMeta.versionCode;
                  downloaded.push('tunlink-agent.apk');
                }
              }
            }
          } finally {
            try { if (fs.existsSync(tmpApk)) fs.unlinkSync(tmpApk); } catch {}
          }
        }
      } else {
        errors.push(`mobile-version.json: HTTP ${mRes?.status || 0}`);
      }
    } catch (err) {
      errors.push(`mobile-version.json: ${err?.message || String(err)}`);
    }
  }

  return {
    ok: errors.length === 0,
    downloaded,
    skipped,
    errors,
    desktopVersion: remoteDesktopVersion,
    mobileVersionCode,
    catalog: getHostInstallersCatalog({ repoDir: safeRepo, mobileDistDir: safeMobileDir })
  };
}

export async function syncHostInstallersFromGitHub(opts = {}) {
  if (opts?.fetchImpl && opts.fetchImpl !== fetch) {
    return await runHostInstallersSyncOnce(opts);
  }
  if (activeInstallerSyncPromise) {
    return await activeInstallerSyncPromise;
  }
  activeInstallerSyncPromise = runHostInstallersSyncOnce(opts).finally(() => {
    activeInstallerSyncPromise = null;
  });
  return await activeInstallerSyncPromise;
}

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

function compareSemverSimple(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function readSystemIncident(dataDir, { currentVersion = '' } = {}) {
  const p = getIncidentPath(dataDir);
  if (!fs.existsSync(p)) return null;
  try {
    const entry = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (
      entry &&
      entry.type === 'update_rollback' &&
      !entry.dismissed &&
      currentVersion &&
      entry.failedVersion &&
      compareSemverSimple(currentVersion, entry.failedVersion) > 0
    ) {
      entry.dismissed = true;
      entry.dismissedAt = new Date().toISOString();
      entry.autoDismissedReason = `superseded-by-${currentVersion}`;
      try {
        fs.writeFileSync(p, JSON.stringify(entry, null, 2), 'utf8');
      } catch {}
    }
    return entry;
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
