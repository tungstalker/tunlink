import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR } from './config.mjs';
import { findGitBinary } from './updater.mjs';
import {
  sha256Hex,
  signPayload,
  verifyPayloadSignature,
  deriveWalletAddress
} from './alliance-blockchain.mjs';

const execFileAsync = promisify(execFile);

export const OFFICIAL_REPO_OWNER = 'tungstalker';
export const OFFICIAL_REPO_NAME = 'tunlink';
export const OFFICIAL_REPO_URL = 'https://github.com/tungstalker/tunlink';
export const OFFICIAL_RAW_PACKAGE_URL = 'https://raw.githubusercontent.com/tungstalker/tunlink/main/package.json';
export const OFFICIAL_COMMIT_API_URL = 'https://api.github.com/repos/tungstalker/tunlink/commits/main';

const OFFICIAL_REPO_RE = /^(?:https?:\/\/(?:[^@\s/]+@)?|ssh:\/\/git@|git@)github\.com[:/]tungstalker\/tunlink(?:\.git)?\/?$/i;
const SKIP_DIRS = new Set(['data', 'node_modules', '.git']);

function parseSemver(version) {
  const m = String(version || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
  if (!m) return [0, 0, 0];
  return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function isOfficialRepoUrl(remoteUrl) {
  const s = String(remoteUrl || '').trim();
  if (!s) return false;
  return OFFICIAL_REPO_RE.test(s);
}

function collectFilesRecursive(baseDir, currentDir, allowedExts, out) {
  if (!fs.existsSync(currentDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(baseDir, fullPath, allowedExts, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (allowedExts.has(ext)) {
        const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
        out.push({ relPosix, fullPath });
      }
    }
  }
}

export function computeCodeIntegrityDigest(rootDir = ROOT_DIR) {
  const resolvedRoot = path.resolve(rootDir || ROOT_DIR);
  const collected = [];

  const pkgPath = path.join(resolvedRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      if (fs.statSync(pkgPath).isFile()) {
        collected.push({ relPosix: 'package.json', fullPath: pkgPath });
      }
    } catch {}
  }

  collectFilesRecursive(resolvedRoot, path.join(resolvedRoot, 'src'), new Set(['.mjs']), collected);
  collectFilesRecursive(
    resolvedRoot,
    path.join(resolvedRoot, 'public'),
    new Set(['.html', '.js', '.css']),
    collected
  );

  collected.sort((a, b) => (a.relPosix < b.relPosix ? -1 : a.relPosix > b.relPosix ? 1 : 0));

  const lines = [];
  const filesHashed = [];
  for (const item of collected) {
    try {
      const raw = fs.readFileSync(item.fullPath, 'utf8').replace(/\r\n/g, '\n');
      const fileHash = sha256Hex(raw);
      lines.push(`${item.relPosix}\0${fileHash}\n`);
      filesHashed.push(item.relPosix);
    } catch {
      // Skip unreadable file
    }
  }

  return {
    digest: sha256Hex(lines.join('')),
    fileCount: filesHashed.length,
    filesHashed
  };
}

function safeDeriveWalletAddress(publicKeyPem) {
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) return '';
  try {
    return deriveWalletAddress(publicKeyPem);
  } catch {
    return '';
  }
}

export class OfficialAttestationVerifier {
  constructor({
    rootDir = ROOT_DIR,
    getAppVersion = null,
    fetchFn = globalThis.fetch,
    execGitFn = null,
    cacheTtlMs = 5 * 60 * 1000
  } = {}) {
    this.rootDir = path.resolve(rootDir || ROOT_DIR);
    this.getAppVersion = typeof getAppVersion === 'function' ? getAppVersion : null;
    this.fetchFn = fetchFn;
    this.execGitFn = typeof execGitFn === 'function' ? execGitFn : null;
    this.cacheTtlMs = Math.max(0, Number(cacheTtlMs) || 0);
    this._cache = null;
    this._cacheAt = 0;
  }

  _readLocalPackageVersion() {
    if (this.getAppVersion) {
      const v = this.getAppVersion();
      if (v) return String(v).trim();
    }
    try {
      const pkgPath = path.join(this.rootDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg?.version) return String(pkg.version).trim();
      }
    } catch {}
    return '0.0.0';
  }

  async _runGit(args, timeoutMs = 10000) {
    if (this.execGitFn) {
      const res = await this.execGitFn(args, { cwd: this.rootDir, timeoutMs });
      if (typeof res === 'string') return res.trim();
      if (res && typeof res.stdout === 'string') return res.stdout.trim();
      return '';
    }

    const gitBin = await findGitBinary();
    if (!gitBin) {
      throw new Error('Không tìm thấy Git trên máy.');
    }
    const { stdout } = await execFileAsync(gitBin, args, {
      cwd: this.rootDir,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never'
      }
    });
    return String(stdout || '').trim();
  }

  async _fetchJson(url, timeoutMs = 8000) {
    if (typeof this.fetchFn !== 'function') {
      throw new Error('Fetch API không khả dụng.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'TunLink-Alliance-Attestation'
        }
      });
      if (!res || !res.ok) {
        throw new Error(`HTTP ${res?.status || 'error'}`);
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async verify({ force = false } = {}) {
    const now = Date.now();
    if (!force && this._cache && this.cacheTtlMs > 0 && now - this._cacheAt < this.cacheTtlMs) {
      return { ...this._cache, cached: true };
    }

    const currentVersion = this._readLocalPackageVersion();
    const reasons = [];

    // 1. Official Origin Check
    let remoteUrl = '';
    let originError = '';
    try {
      remoteUrl = await this._runGit(['remote', 'get-url', 'origin']);
    } catch (err) {
      originError = err.message || 'Không đọc được Git remote origin.';
    }
    const officialOriginOk = isOfficialRepoUrl(remoteUrl);
    const officialOrigin = {
      ok: officialOriginOk,
      remoteUrl: remoteUrl || null,
      expectedUrl: OFFICIAL_REPO_URL,
      error: officialOriginOk ? null : (originError || 'Remote origin không trỏ về kho chính chủ tungstalker/tunlink.')
    };
    if (!officialOrigin.ok) {
      reasons.push(
        `Nguồn cài đặt không phải kho TunLink chính chủ (${OFFICIAL_REPO_URL}). ${remoteUrl ? `Hiện tại: ${remoteUrl}` : 'Không tìm thấy Git origin hợp lệ.'}`
      );
    }

    // 2. Code Integrity Check
    const integrity = computeCodeIntegrityDigest(this.rootDir);
    let dirtyFiles = [];
    let gitStatusError = '';
    let gitStatusChecked = false;
    try {
      const statusOut = await this._runGit(['status', '--porcelain', '--', 'package.json', 'src', 'public']);
      gitStatusChecked = true;
      dirtyFiles = statusOut
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } catch (err) {
      gitStatusError = err.message || 'Không kiểm tra được trạng thái Git của mã nguồn.';
    }

    const codeIntegrityOk = gitStatusChecked && dirtyFiles.length === 0;
    const codeIntegrity = {
      ok: codeIntegrityOk,
      digest: integrity.digest,
      fileCount: integrity.fileCount,
      dirtyFiles,
      error: codeIntegrityOk ? null : (gitStatusError || `Phát hiện ${dirtyFiles.length} tệp mã nguồn bị sửa đổi cục bộ.`)
    };
    if (!codeIntegrity.ok) {
      if (!gitStatusChecked) {
        reasons.push(`Không thể xác minh tính toàn vẹn mã nguồn qua Git (${gitStatusError}).`);
      } else {
        reasons.push(
          `Mã nguồn TunLink có chỉnh sửa cục bộ chưa sạch (${dirtyFiles.slice(0, 5).join(', ')}). Hãy đồng bộ lại bản sạch từ GitHub chính chủ.`
        );
      }
    }

    // 3. Network Check & Latest Official Version / Commit
    let latestOfficialVersion = '';
    let latestOfficialCommit = '';
    let currentCommit = '';
    let behindCount = 0;
    let networkError = '';

    try {
      currentCommit = await this._runGit(['rev-parse', 'HEAD']);
    } catch {
      currentCommit = '';
    }

    try {
      const pkgData = await this._fetchJson(OFFICIAL_RAW_PACKAGE_URL, 8000);
      if (pkgData?.version) {
        latestOfficialVersion = String(pkgData.version).trim();
      }
    } catch (err) {
      networkError = err.message || 'Không thể kết nối GitHub để kiểm tra phiên bản chính chủ.';
    }

    try {
      const commitData = await this._fetchJson(OFFICIAL_COMMIT_API_URL, 8000);
      if (commitData?.sha) {
        latestOfficialCommit = String(commitData.sha).trim();
      }
    } catch {
      // Fallback to git ls-remote when GitHub API is rate-limited or unreachable
      if (officialOriginOk) {
        try {
          const lsOut = await this._runGit(['ls-remote', 'origin', 'refs/heads/main'], 8000);
          const firstToken = lsOut.split(/\s+/)[0] || '';
          if (/^[a-f0-9]{40}$/i.test(firstToken)) {
            latestOfficialCommit = firstToken;
          }
        } catch {
          // Leave empty
        }
      }
    }

    const networkCheckOk = Boolean(latestOfficialVersion);
    const networkCheck = {
      ok: networkCheckOk,
      latestOfficialVersion: latestOfficialVersion || null,
      latestOfficialCommit: latestOfficialCommit || null,
      error: networkCheckOk ? null : (networkError || 'Không thể tải thông tin phiên bản mới nhất từ GitHub.')
    };
    if (!networkCheck.ok) {
      reasons.push(
        `Không thể kết nối GitHub chính chủ để xác thực phiên bản mới nhất (${networkCheck.error}).`
      );
    }

    // Compute behindCount
    if (currentCommit && latestOfficialCommit) {
      if (currentCommit.toLowerCase() === latestOfficialCommit.toLowerCase()) {
        behindCount = 0;
      } else {
        try {
          const countStr = await this._runGit(['rev-list', '--count', `${currentCommit}..${latestOfficialCommit}`]);
          const parsedCount = Number.parseInt(countStr, 10);
          behindCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : 1;
        } catch {
          // Remote commit not fetched locally yet -> node is behind latest official main
          behindCount = 1;
        }
      }
    }

    const semverCmp = latestOfficialVersion ? compareSemver(currentVersion, latestOfficialVersion) : -1;
    const latestVersionOk =
      networkCheckOk &&
      Boolean(latestOfficialVersion) &&
      semverCmp >= 0 &&
      behindCount === 0;

    const latestVersion = {
      ok: latestVersionOk,
      currentVersion,
      latestOfficialVersion: latestOfficialVersion || null,
      currentCommit: currentCommit || null,
      latestOfficialCommit: latestOfficialCommit || null,
      behindCount
    };

    if (networkCheckOk && !latestVersionOk) {
      if (semverCmp < 0) {
        reasons.push(
          `Phiên bản TunLink hiện tại (v${currentVersion}) đã cũ hơn bản chính chủ mới nhất (v${latestOfficialVersion}). Vui lòng cập nhật để tham gia Swarm Alliance.`
        );
      } else if (behindCount > 0) {
        reasons.push(
          `Bản TunLink cục bộ đang chậm hơn nhánh chính chủ GitHub ${behindCount} commit. Vui lòng cập nhật bản mới nhất để xác thực.`
        );
      }
    }

    const eligible = officialOrigin.ok && codeIntegrity.ok && networkCheck.ok && latestVersion.ok;
    let status = 'verified';
    if (!eligible) {
      if (!officialOrigin.ok) {
        status = 'unofficial';
      } else if (!codeIntegrity.ok) {
        status = 'tampered';
      } else if (!networkCheck.ok) {
        status = 'offline-unverified';
      } else {
        status = 'outdated';
      }
    }

    const result = {
      eligible,
      status,
      officialRepo: OFFICIAL_REPO_URL,
      currentVersion,
      latestOfficialVersion: latestOfficialVersion || null,
      currentCommit: currentCommit || null,
      latestOfficialCommit: latestOfficialCommit || null,
      behindCount,
      reasons,
      checks: {
        officialOrigin,
        codeIntegrity,
        networkCheck,
        latestVersion
      },
      verifiedAt: now,
      cached: false
    };

    this._cache = result;
    this._cacheAt = now;
    return result;
  }

  createSignedAttestation(wallet, verification) {
    const payload = {
      walletAddress: wallet.walletAddress,
      publicKeyPem: wallet.publicKeyPem,
      appVersion: verification?.currentVersion || this._readLocalPackageVersion(),
      latestOfficialVersion: verification?.latestOfficialVersion || '',
      officialRepo: OFFICIAL_REPO_URL,
      currentCommit: verification?.currentCommit || '',
      codeIntegrityDigest: verification?.checks?.codeIntegrity?.digest || '',
      eligible: Boolean(verification?.eligible),
      status: verification?.status || 'offline-unverified',
      attestedAt: Date.now()
    };
    const signature = signPayload(wallet.privateKeyPem, payload);
    return { ...payload, signature };
  }

  verifyPeerAttestation(
    envelope,
    { minVersion = '', expectedOfficialRepo = OFFICIAL_REPO_URL, maxAgeMs = 15 * 60 * 1000 } = {}
  ) {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      return {
        ok: false,
        code: 'INVALID_ENVELOPE',
        reason: 'Chứng thư xác thực của peer không hợp lệ.'
      };
    }

    const { signature, ...payload } = envelope;
    if (
      !payload.walletAddress ||
      !payload.publicKeyPem ||
      !payload.appVersion ||
      !payload.officialRepo ||
      !signature
    ) {
      return {
        ok: false,
        code: 'MISSING_FIELDS',
        reason: 'Chứng thư xác thực của peer thiếu thông tin bắt buộc.'
      };
    }

    const derived = safeDeriveWalletAddress(payload.publicKeyPem);
    if (!derived || derived !== payload.walletAddress) {
      return {
        ok: false,
        code: 'INVALID_WALLET_KEY',
        reason: 'Địa chỉ ví trong chứng thư xác thực không khớp với khóa công khai Ed25519.'
      };
    }

    if (!verifyPayloadSignature(payload.publicKeyPem, payload, signature)) {
      return {
        ok: false,
        code: 'INVALID_SIGNATURE',
        reason: 'Chữ ký Ed25519 của chứng thư xác thực không hợp lệ.'
      };
    }

    if (payload.officialRepo !== expectedOfficialRepo) {
      return {
        ok: false,
        code: 'UNOFFICIAL_REPO',
        reason: `Peer không sử dụng kho TunLink chính chủ (${expectedOfficialRepo}).`
      };
    }

    if (payload.eligible !== true) {
      return {
        ok: false,
        code: 'PEER_NOT_ELIGIBLE',
        reason: `Peer chưa đạt chuẩn xác thực chính chủ (trạng thái: ${String(payload.status || 'unknown')}).`
      };
    }

    const attestedAt = Number(payload.attestedAt);
    if (!Number.isFinite(attestedAt) || Math.abs(Date.now() - attestedAt) > maxAgeMs) {
      return {
        ok: false,
        code: 'ATTESTATION_EXPIRED',
        reason: 'Chứng thư xác thực của peer đã hết hạn hoặc lệch thời gian quá mức cho phép.'
      };
    }

    if (minVersion && compareSemver(payload.appVersion, minVersion) < 0) {
      return {
        ok: false,
        code: 'VERSION_OUTDATED',
        reason: `Phiên bản TunLink của peer (v${payload.appVersion}) thấp hơn mức tối thiểu yêu cầu (v${minVersion}).`
      };
    }

    return { ok: true };
  }
}
