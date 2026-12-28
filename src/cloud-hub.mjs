import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, CONFIG_PATH, ensureDataDir } from './config.mjs';
import { getOrCreateVaultKeyFile, encryptVaultSecret, decryptVaultSecret } from './vault-crypto.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { assertPathWithinRealRoot } from './files.mjs';
import {
  normalizeWebdavUrl,
  normalizeWebdavBasePath,
  sanitizeNasRelPath,
  sanitizeNasSlug,
  deriveAgentKey,
  buildIsolatedSpaceRoot,
  normalizeSpaceScope,
  resolveScopedNasPath,
  testWebdavConnection,
  webdavEnsureDir,
  webdavList,
  webdavReadFile,
  webdavWriteFile,
  webdavWriteStream,
  webdavDownloadToFile,
  webdavListRecursive,
  webdavDelete,
  extractNasFolderCandidatesFromText,
  encryptForPeer,
  decryptFromPeer,
  makeNasError
} from './nas-webdav.mjs';

const execFileAsync = promisify(execFile);

const VAULT_PATH = path.join(DATA_DIR, 'cloud-hub.vault.json');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'cloud-hub.key');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const NAS_UPLOADS_DIR = path.join(DATA_DIR, 'nas-uploads');
export const NAS_WORK_DIR = path.join(DATA_DIR, 'nas-work');

const DEFAULT_AI_FOLDER = 'TunLink-AI-Space';
const DEFAULT_BACKUP_FOLDER = 'TunLink-Backups';
const MAX_CLOUD_READ_BYTES = 1024 * 1024; // 1 MB text read cap
const MAX_CLOUD_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB upload cap
const DEFAULT_NAS_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB chunks (safe under Cloudflare 100 MB cap)
const TEXT_EXT_RE = /\.(txt|md|markdown|json|jsonl|yaml|yml|toml|ini|conf|cfg|env|csv|tsv|xml|html|htm|css|scss|js|mjs|cjs|ts|tsx|jsx|py|sh|bash|ps1|bat|cmd|sql|log|rst|tex|go|rs|java|kt|c|h|cpp|hpp|cs|rb|php|vue|svelte)$/i;

// =========================================================
// Encryption Helpers (AES-256-GCM local vault + passphrase)
// =========================================================
function getOrCreateCloudVaultKey() {
  return getOrCreateVaultKeyFile(VAULT_KEY_PATH, ensureDataDir);
}

function encryptSecret(plain) {
  return encryptVaultSecret(String(plain || ''), VAULT_KEY_PATH, ensureDataDir);
}

function decryptSecret(stored) {
  return decryptVaultSecret(stored, VAULT_KEY_PATH);
}

function maskSecret(plain) {
  const s = String(plain || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}...${s.slice(-4)}`;
}

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function base64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function sanitizeSegment(name) {
  const clean = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '_')
    .trim()
    .slice(0, 120);
  if (!clean || clean === '.' || clean === '..') {
    throw new Error('Tên file/thư mục không hợp lệ.');
  }
  return clean;
}

function sanitizeRelPath(relRaw) {
  const norm = String(relRaw || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..');
  return norm.join('/');
}

function safeJoinInside(rootDir, relPath = '') {
  const absRoot = path.resolve(rootDir);
  const cleanRel = sanitizeRelPath(relPath);
  const full = cleanRel ? path.resolve(absRoot, ...cleanRel.split('/')) : absRoot;
  return assertPathWithinRealRoot(absRoot, full, 'Đường dẫn vượt ra ngoài ổ Cloud được cấp phép.');
}

function encodeRfc2047(text) {
  return `=?UTF-8?B?${Buffer.from(String(text || ''), 'utf8').toString('base64')}?=`;
}

// =========================================================
// Auto-detect Local Synced Cloud Drives & rclone
// =========================================================
export function detectLocalCloudFolders() {
  const home = os.homedir();
  const found = [];
  const seen = new Set();

  const addCandidate = (provider, name, dirPath, icon) => {
    if (!dirPath) return;
    const abs = path.resolve(dirPath);
    const key = abs.toLowerCase();
    if (seen.has(key)) return;
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        seen.add(key);
        found.push({ provider, name, rootPath: abs, icon });
      }
    } catch {}
  };

  // 1. OneDrive
  addCandidate('onedrive', 'OneDrive (Đồng bộ máy)', process.env.OneDrive, '☁️');
  addCandidate('onedrive', 'OneDrive Business', process.env.OneDriveCommercial, '☁️');
  addCandidate('onedrive', 'OneDrive (Home)', path.join(home, 'OneDrive'), '☁️');
  try {
    for (const ent of fs.readdirSync(home, { withFileTypes: true })) {
      if (ent.isDirectory() && /^OneDrive\s*-/i.test(ent.name)) {
        addCandidate('onedrive', ent.name, path.join(home, ent.name), '☁️');
      }
    }
  } catch {}

  // 2. Google Drive for Desktop (Windows virtual drives & macOS/Linux folders)
  if (process.platform === 'win32') {
    for (const letter of ['G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P']) {
      addCandidate('google-drive', `Google Drive (${letter}:\\My Drive)`, `${letter}:\\My Drive`, '🟢');
      addCandidate('google-drive', `Google Drive (${letter}:\\Drive của tôi)`, `${letter}:\\Drive của tôi`, '🟢');
    }
  }
  addCandidate('google-drive', 'Google Drive (Home)', path.join(home, 'Google Drive'), '🟢');
  addCandidate('google-drive', 'Google Drive (My Drive)', path.join(home, 'My Drive'), '🟢');
  if (process.platform === 'darwin') {
    const cloudStorage = path.join(home, 'Library', 'CloudStorage');
    try {
      if (fs.existsSync(cloudStorage)) {
        for (const ent of fs.readdirSync(cloudStorage, { withFileTypes: true })) {
          if (ent.isDirectory() && /^GoogleDrive-/i.test(ent.name)) {
            const myDrive = path.join(cloudStorage, ent.name, 'My Drive');
            addCandidate('google-drive', ent.name, fs.existsSync(myDrive) ? myDrive : path.join(cloudStorage, ent.name), '🟢');
          } else if (ent.isDirectory() && /^OneDrive-/i.test(ent.name)) {
            addCandidate('onedrive', ent.name, path.join(cloudStorage, ent.name), '☁️');
          }
        }
      }
    } catch {}
  }

  // 3. Dropbox & iCloud
  addCandidate('dropbox', 'Dropbox (Đồng bộ máy)', path.join(home, 'Dropbox'), '📦');
  addCandidate('icloud', 'iCloud Drive', path.join(home, 'iCloudDrive'), '🍎');
  if (process.platform === 'darwin') {
    addCandidate('icloud', 'iCloud Drive', path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), '🍎');
  }

  return found;
}

let cachedRclone = { at: 0, bin: null, remotes: [] };

export async function detectRclone(force = false) {
  const now = Date.now();
  if (!force && now - cachedRclone.at < 30000) return cachedRclone;

  const candidates = ['rclone'];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files\\rclone\\rclone.exe',
      path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'rclone.exe'),
      path.join(localApp, 'rclone', 'rclone.exe')
    );
  } else {
    candidates.push('/usr/bin/rclone', '/usr/local/bin/rclone', '/opt/homebrew/bin/rclone');
  }

  let foundBin = null;
  for (const bin of candidates) {
    if (bin !== 'rclone' && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(bin, ['version'], { timeout: 3000, windowsHide: true });
      foundBin = bin;
      break;
    } catch {}
  }

  let remotes = [];
  if (foundBin) {
    try {
      const { stdout } = await execFileAsync(foundBin, ['listremotes'], { timeout: 4000, windowsHide: true });
      remotes = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.endsWith(':'));
    } catch {}
  }

  cachedRclone = { at: now, bin: foundBin, remotes };
  return cachedRclone;
}

// =========================================================
// CloudHubManager
// =========================================================
export class CloudHubManager {
  constructor({ getConfig, saveConfig, getAiPool = null, getNodeProfile = null } = {}) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.getAiPool = getAiPool;
    this.getNodeProfile = getNodeProfile;
    this.vault = this.load();
    this.pendingOAuth = new Map(); // state -> { provider, verifier, redirectUri, driveName, emailHint, linkedAccountId, scopesMode, expiresAt }
    this.nasUploadSessions = new Map(); // uploadId -> { ... }
    this._nasDropsCache = new Map(); // driveId -> { at, data }
    this.backupTimer = null;
    this.syncDetectedLocalDrives();
  }

  defaultVault() {
    return {
      version: 1,
      oauthApps: {
        google: { clientId: '', clientSecretEnc: '' },
        onedrive: { clientId: '', clientSecretEnc: '', tenant: 'common' }
      },
      drives: [],
      nasSpaces: [],
      nasDropFolders: [],
      nasHostShares: [],
      channels: [],
      backupPolicy: {
        enabled: false,
        intervalHours: 24,
        maxKeep: 10,
        includeConfig: true,
        includeAiVault: true,
        includeCloudVault: true,
        includeWatchdog: true,
        includeNotes: true,
        passphraseEnc: '',
        lastBackupAt: null,
        lastBackupId: null,
        lastBackupStatus: ''
      },
      backups: [],
      activityLog: []
    };
  }

  load() {
    ensureDataDir();
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    let raw = '';
    try {
      raw = fs.readFileSync(VAULT_PATH, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        const init = this.defaultVault();
        atomicWriteFileSync(VAULT_PATH, JSON.stringify(init, null, 2), { encoding: 'utf8', mode: 0o600 });
        return init;
      }
      console.warn('[CloudHub] Failed to read vault:', err?.code || err?.message || 'unknown');
      return this.defaultVault();
    }
    try {
      const parsed = JSON.parse(raw);
      const def = this.defaultVault();
      return {
        version: 1,
        oauthApps: {
          google: { ...def.oauthApps.google, ...(parsed?.oauthApps?.google || {}) },
          onedrive: { ...def.oauthApps.onedrive, ...(parsed?.oauthApps?.onedrive || {}) }
        },
        drives: Array.isArray(parsed?.drives) ? parsed.drives : [],
        nasSpaces: Array.isArray(parsed?.nasSpaces) ? parsed.nasSpaces : [],
        nasDropFolders: Array.isArray(parsed?.nasDropFolders) ? parsed.nasDropFolders : [],
        nasHostShares: Array.isArray(parsed?.nasHostShares) ? parsed.nasHostShares : [],
        channels: Array.isArray(parsed?.channels) ? parsed.channels : [],
        backupPolicy: { ...def.backupPolicy, ...(parsed?.backupPolicy || {}) },
        backups: Array.isArray(parsed?.backups) ? parsed.backups : [],
        activityLog: Array.isArray(parsed?.activityLog) ? parsed.activityLog : []
      };
    } catch (err) {
      console.warn('[CloudHub] Failed to parse vault JSON:', err?.message || 'invalid JSON');
      return this.defaultVault();
    }
  }

  save() {
    ensureDataDir();
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    this.vault.activityLog = (this.vault.activityLog || []).slice(0, 80);
    this.vault.backups = (this.vault.backups || []).slice(0, 60);
    atomicWriteFileSync(VAULT_PATH, JSON.stringify(this.vault, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  encryptVaultSecret(plain) {
    return encryptSecret(plain);
  }

  decryptVaultSecret(stored) {
    return decryptSecret(stored);
  }

  recordActivity(entry) {
    this.vault.activityLog.unshift({
      id: `cl-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      ...entry
    });
    this.vault.activityLog = this.vault.activityLog.slice(0, 80);
    this.save();
  }

  syncDetectedLocalDrives() {
    const detected = detectLocalCloudFolders();
    let changed = false;
    for (const det of detected) {
      const exists = this.vault.drives.find(
        (d) => d.kind === 'local-cloud' && d.rootPath && path.resolve(d.rootPath).toLowerCase() === det.rootPath.toLowerCase()
      );
      if (!exists) {
        this.vault.drives.push({
          id: `drv-auto-${crypto.createHash('sha1').update(det.rootPath.toLowerCase()).digest('hex').slice(0, 8)}`,
          kind: 'local-cloud',
          provider: det.provider,
          name: det.name,
          icon: det.icon,
          email: '',
          linkedAccountId: '',
          rootPath: det.rootPath,
          aiFolder: DEFAULT_AI_FOLDER,
          backupFolder: DEFAULT_BACKUP_FOLDER,
          allowAiReadWrite: true,
          useForBackup: true,
          enabled: true,
          autoDetected: true,
          createdAt: new Date().toISOString(),
          stats: { reads: 0, writes: 0, backups: 0, lastSyncAt: null, lastError: null }
        });
        changed = true;
      }
    }
    if (changed) this.save();
  }

  startScheduler() {
    if (this.backupTimer) return;
    this.backupTimer = setInterval(() => {
      this.checkScheduledBackup().catch(() => {});
    }, 10 * 60 * 1000); // check every 10 minutes
    if (typeof this.backupTimer.unref === 'function') this.backupTimer.unref();
  }

  stopScheduler() {
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
  }

  async checkScheduledBackup() {
    const pol = this.vault.backupPolicy;
    if (!pol?.enabled) return;
    const intervalMs = Math.max(1, Number(pol.intervalHours) || 24) * 3600 * 1000;
    const lastMs = pol.lastBackupAt ? Date.parse(pol.lastBackupAt) : 0;
    if (Date.now() - lastMs >= intervalMs) {
      await this.createDeviceBackup({ trigger: 'scheduled' });
    }
  }

  // =========================================================
  // Public State (Safe for UI — NEVER returns raw tokens/secrets!)
  // =========================================================
  async getPublicState({ includeRclone = false } = {}) {
    this.syncDetectedLocalDrives();
    const rclone = includeRclone ? await detectRclone() : cachedRclone;
    const aiPoolState = this.getAiPool ? this.getAiPool().getPublicState() : null;
    const gmailAccounts = (aiPoolState?.cliAccounts || [])
      .filter((a) => a.accountEmail)
      .map((a) => {
        const linkedDrive = this.vault.drives.find(
          (d) =>
            (d.linkedAccountId && d.linkedAccountId === a.id) ||
            (d.email && a.accountEmail && d.email.toLowerCase() === a.accountEmail.toLowerCase())
        );
        return {
          id: a.id,
          label: a.label,
          email: a.accountEmail,
          engine: a.engine,
          driveConnected: Boolean(linkedDrive && linkedDrive.enabled),
          driveId: linkedDrive?.id || null,
          driveKind: linkedDrive?.kind || null
        };
      });

    return {
      oauthApps: {
        google: {
          configured: Boolean(this.vault.oauthApps.google?.clientId && this.vault.oauthApps.google?.clientSecretEnc),
          clientIdPreview: maskSecret(this.vault.oauthApps.google?.clientId || '')
        },
        onedrive: {
          configured: Boolean(this.vault.oauthApps.onedrive?.clientId),
          clientIdPreview: maskSecret(this.vault.oauthApps.onedrive?.clientId || ''),
          tenant: this.vault.oauthApps.onedrive?.tenant || 'common'
        }
      },
      drives: this.vault.drives.map((d) => {
        const base = {
          id: d.id,
          kind: d.kind,
          provider: d.provider || d.kind,
          name: d.name,
          icon:
            d.icon ||
            (d.kind === 'google-drive'
              ? '🟢'
              : d.kind === 'onedrive'
              ? '☁️'
              : d.kind === 'rclone'
              ? '🔗'
              : d.kind === 'nas-webdav'
              ? '🗄️'
              : '📁'),
          email: d.email || '',
          linkedAccountId: d.linkedAccountId || '',
          rootPath: d.rootPath || '',
          rcloneRemote: d.rcloneRemote || '',
          aiFolder: d.aiFolder || DEFAULT_AI_FOLDER,
          backupFolder: d.backupFolder || DEFAULT_BACKUP_FOLDER,
          scopes: d.scopes || [],
          allowAiReadWrite: d.allowAiReadWrite !== false,
          useForBackup: d.useForBackup !== false,
          enabled: d.enabled !== false,
          autoDetected: Boolean(d.autoDetected),
          connected:
            d.kind === 'local-cloud'
              ? Boolean(d.rootPath && fs.existsSync(d.rootPath))
              : d.kind === 'rclone'
              ? Boolean(d.rcloneRemote)
              : d.kind === 'nas-webdav'
              ? Boolean(d.webdavUrl && d.lastTestOk !== false)
              : Boolean(d.refreshTokenEnc || d.accessTokenEnc),
          hasGmailScope: Array.isArray(d.scopes) && d.scopes.some((s) => /gmail/i.test(s)),
          stats: d.stats || {}
        };
        if (d.kind === 'nas-webdav') {
          Object.assign(base, {
            syncId: d.syncId || d.id,
            webdavUrl: d.webdavUrl || '',
            webdavBasePath: d.webdavBasePath || '',
            username: d.username || '',
            hasPassword: Boolean(d.passwordEnc),
            allowInsecureTls: Boolean(d.allowInsecureTls),
            nasIsolationMode: d.nasIsolationMode || 'per-ai',
            defaultSpaceScope: normalizeSpaceScope(d.defaultSpaceScope || 'private'),
            autoProvisionSpaces: d.autoProvisionSpaces !== false,
            syncToSwarm: d.syncToSwarm !== false,
            localHostShareId: d.localHostShareId || '',
            hostNodeName: d.hostNodeName || '',
            syncedFromNodeId: d.syncedFromNodeId || '',
            syncedFromNodeName: d.syncedFromNodeName || '',
            syncedAt: d.syncedAt || null,
            lastTestAt: d.lastTestAt || null,
            lastTestOk: d.lastTestOk !== undefined ? Boolean(d.lastTestOk) : null,
            lastTestLatencyMs: d.lastTestLatencyMs || null,
            lastTestError: d.lastTestError || ''
          });
        }
        return base;
      }),
      nasSpaces: (this.vault.nasSpaces || []).map((sp) => {
        const drv = this.vault.drives.find((d) => d.id === sp.driveId);
        return {
          id: sp.id,
          driveId: sp.driveId,
          driveName: drv?.name || sp.driveName || 'NAS WebDAV',
          driveEnabled: Boolean(drv && drv.enabled !== false),
          nodeId: sp.nodeId || '',
          nodeName: sp.nodeName || '',
          agentKey: sp.agentKey || '',
          agentLabel: sp.agentLabel || sp.model || sp.agentKey || '',
          engine: sp.engine || 'local-ai',
          model: sp.model || '',
          rootRelPath: sp.rootRelPath || '',
          scope: normalizeSpaceScope(sp.scope || 'private'),
          quotaMb: Number(sp.quotaMb) || 0,
          enabled: sp.enabled !== false,
          tokenPreview: sp.accessTokenEnc ? maskSecret(decryptSecret(sp.accessTokenEnc)) : '',
          createdAt: sp.createdAt || null,
          stats: sp.stats || { reads: 0, writes: 0, bytesWritten: 0, lastAccessAt: null, lastError: null }
        };
      }),
      nasDropFolders: Array.isArray(this.vault.nasDropFolders) ? this.vault.nasDropFolders.slice(0, 60) : [],
      nasHostSharesCount: Array.isArray(this.vault.nasHostShares) ? this.vault.nasHostShares.length : 0,
      nasHostShares: (this.vault.nasHostShares || []).map((sh) => ({
        id: sh.id,
        slug: sh.slug,
        name: sh.name,
        rootPath: sh.rootPath,
        enabled: sh.enabled !== false,
        readOnly: Boolean(sh.readOnly),
        linkedDriveId: sh.linkedDriveId || ''
      })),
      channels: this.vault.channels.map((c) => ({
        id: c.id,
        kind: c.kind,
        name: c.name,
        enabled: c.enabled !== false,
        allowAiUse: c.allowAiUse !== false,
        notifyBackup: Boolean(c.notifyBackup),
        notifyWatchdog: Boolean(c.notifyWatchdog),
        linkedDriveId: c.linkedDriveId || '',
        config: c.config || {},
        hasSecret: Boolean(c.secretEnc || c.linkedDriveId),
        secretPreview: c.secretEnc ? maskSecret(decryptSecret(c.secretEnc)) : '',
        stats: c.stats || {}
      })),
      backupPolicy: {
        enabled: Boolean(this.vault.backupPolicy.enabled),
        intervalHours: this.vault.backupPolicy.intervalHours || 24,
        maxKeep: this.vault.backupPolicy.maxKeep || 10,
        includeConfig: this.vault.backupPolicy.includeConfig !== false,
        includeAiVault: this.vault.backupPolicy.includeAiVault !== false,
        includeCloudVault: this.vault.backupPolicy.includeCloudVault !== false,
        includeWatchdog: this.vault.backupPolicy.includeWatchdog !== false,
        includeNotes: this.vault.backupPolicy.includeNotes !== false,
        hasCustomPassphrase: Boolean(this.vault.backupPolicy.passphraseEnc),
        lastBackupAt: this.vault.backupPolicy.lastBackupAt || null,
        lastBackupId: this.vault.backupPolicy.lastBackupId || null,
        lastBackupStatus: this.vault.backupPolicy.lastBackupStatus || ''
      },
      backups: this.vault.backups.slice(0, 30),
      gmailAccounts,
      rclone: {
        installed: Boolean(rclone.bin),
        binPath: rclone.bin || null,
        remotes: rclone.remotes || [],
        installCmd:
          process.platform === 'win32'
            ? 'winget install -e --id Rclone.Rclone'
            : process.platform === 'darwin'
            ? 'brew install rclone'
            : 'curl -fsSL https://rclone.org/install.sh | sudo bash'
      },
      activityLog: this.vault.activityLog.slice(0, 25)
    };
  }

  getNasPromptHint(context = null) {
    const activeNas = this.vault.drives.filter(
      (d) => d.kind === 'nas-webdav' && d.enabled !== false && d.allowAiReadWrite !== false && d.webdavUrl
    );
    if (activeNas.length === 0) return '';

    const cfg = this.getConfig ? this.getConfig() : {};
    const nodeId = context?.nodeId || cfg.nodeId || '';
    const nodeName = context?.nodeName || cfg.nodeName || os.hostname();
    const engine = context?.engine || 'local-ai';
    const model = context?.model || cfg.activeModel || cfg.defaultModel || '';
    const primaryNas = activeNas[0];

    let space = this.findLocalAiSpace({ driveId: primaryNas.id, nodeId, engine, model });
    if (!space && primaryNas.autoProvisionSpaces !== false && nodeId) {
      try {
        const res = this.ensureLocalAiSpace({
          driveId: primaryNas.id,
          nodeId,
          nodeName,
          engine,
          model,
          createFoldersOnNas: false
        });
        space = res.space;
      } catch {}
    }
    if (!space || space.enabled === false) return '';

    const port = cfg.httpPort || 48788;
    const scope = normalizeSpaceScope(space.scope);
    const lines = [
      `## Kho lưu trữ NAS riêng biệt của bạn (${space.agentLabel} trên ${space.nodeName}):`,
      `- Phân vùng cách ly (Sandbox): \`${space.rootRelPath}\` trên NAS "${primaryNas.name}".`,
      '- Cấu trúc thư mục riêng: `workspace/` (tệp làm việc), `memory/` (ghi nhớ dài hạn), `outputs/` (kết quả xuất ra).',
      scope === 'private'
        ? '- Quyền truy cập: CHỈ kho riêng của bạn (cách ly hoàn toàn với các AI khác).'
        : scope === 'private+shared-ro'
        ? '- Quyền truy cập: Kho riêng (đọc/ghi) + thư mục `shared/` (CHỈ ĐỌC).'
        : '- Quyền truy cập: Kho riêng (đọc/ghi) + thư mục `shared/` (đọc/ghi chung Swarm).',
      `- API NAS riêng (nếu chạy script/shell): http://127.0.0.1:${port}/api/nas-ai/{info,browse,read,write,append,mkdir,delete} (dùng header \`Authorization: Bearer $TUNLINK_NAS_TOKEN\`).`,
      '- Hoặc khi trả lời trực tiếp, bạn có thể đính kèm block lệnh để TunLink tự thực thi vào đúng kho NAS riêng của bạn:',
      '```nas-action',
      '{"op":"write","area":"private","path":"memory/notes.md","content":"Nội dung cần lưu"}',
      '```',
      '  (`op` hợp lệ: `list`, `read`, `write`, `append`, `mkdir`, `delete`; `area`: `"private"` hoặc `"shared"`).'
    ];
    return lines.join('\n');
  }

  getSummaryForAiPrompt(context = null) {
    const activeDrives = this.vault.drives.filter((d) => d.enabled !== false && d.allowAiReadWrite !== false);
    const activeChannels = this.vault.channels.filter((c) => c.enabled !== false && c.allowAiUse !== false);
    const nasHint = this.getNasPromptHint(context);
    if (activeDrives.length === 0 && activeChannels.length === 0 && !nasHint) return '';

    const port = this.getConfig ? (this.getConfig().httpPort || 48788) : 48788;
    const lines = [
      '## TunLink Cloud Hub, NAS & Channels (Available for AI Data, Backups & Workflows):',
      `- Local Cloud Hub API: http://127.0.0.1:${port}/api/cloud (browse/read/write/mkdir/sync-file/backup/channels)`
    ];
    if (activeDrives.length > 0) {
      lines.push('- Connected Cloud / NAS Drives (AI Read/Write enabled):');
      for (const d of activeDrives.slice(0, 6)) {
        const loc =
          d.kind === 'local-cloud'
            ? `localPath="${path.join(d.rootPath, d.aiFolder || DEFAULT_AI_FOLDER)}"`
            : d.kind === 'nas-webdav'
            ? `nasDriveId="${d.id}" (WebDAV NAS: ${d.webdavUrl})`
            : `driveId="${d.id}" (${d.kind}${d.email ? `, ${d.email}` : ''})`;
        lines.push(`  • ${d.name}: ${loc}`);
      }
    }
    if (activeChannels.length > 0) {
      lines.push('- Connected Channels (AI usable):');
      for (const c of activeChannels.slice(0, 6)) {
        lines.push(`  • ${c.name} [${c.kind}] (channelId="${c.id}"${c.config?.defaultRepo ? `, repo="${c.config.defaultRepo}"` : ''})`);
      }
    }
    if (nasHint) {
      lines.push('', nasHint);
    }
    return lines.join('\n');
  }

  buildAiCloudEnv(context = null) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const port = cfg.httpPort || 48788;
    const activeDrives = this.vault.drives.filter((d) => d.enabled !== false && d.allowAiReadWrite !== false);
    const localCloud = activeDrives.find((d) => d.kind === 'local-cloud' && d.rootPath && fs.existsSync(d.rootPath));
    const gdriveLocal = activeDrives.find((d) => d.kind === 'local-cloud' && d.provider === 'google-drive' && d.rootPath && fs.existsSync(d.rootPath));
    const onedriveLocal = activeDrives.find((d) => d.kind === 'local-cloud' && d.provider === 'onedrive' && d.rootPath && fs.existsSync(d.rootPath));

    const env = {
      TUNLINK_CLOUD_API: `http://127.0.0.1:${port}/api/cloud`,
      TUNLINK_BACKUP_DIR: BACKUPS_DIR,
      TUNLINK_CLOUD_DRIVES: JSON.stringify(
        activeDrives.map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          provider: d.provider,
          email: d.email || '',
          localAiDir: d.kind === 'local-cloud' && d.rootPath ? path.join(d.rootPath, d.aiFolder || DEFAULT_AI_FOLDER) : ''
        }))
      )
    };

    const primaryNas = activeDrives.find((d) => d.kind === 'nas-webdav' && d.webdavUrl);
    if (primaryNas) {
      const nodeId = context?.nodeId || cfg.nodeId || '';
      const nodeName = context?.nodeName || cfg.nodeName || os.hostname();
      const engine = context?.engine || 'local-ai';
      const model = context?.model || cfg.activeModel || cfg.defaultModel || '';
      let space = this.findLocalAiSpace({ driveId: primaryNas.id, nodeId, engine, model });
      if (!space && primaryNas.autoProvisionSpaces !== false && nodeId) {
        try {
          space = this.ensureLocalAiSpace({
            driveId: primaryNas.id,
            nodeId,
            nodeName,
            engine,
            model,
            createFoldersOnNas: false
          }).space;
        } catch {}
      }
      if (space && space.enabled !== false) {
        const tok = decryptSecret(space.accessTokenEnc);
        env.TUNLINK_NAS_API = `http://127.0.0.1:${port}/api/nas-ai`;
        if (tok) env.TUNLINK_NAS_TOKEN = tok;
        env.TUNLINK_NAS_SPACE_ID = space.id;
        env.TUNLINK_NAS_SPACE_ROOT = space.rootRelPath;
        env.TUNLINK_NAS_SCOPE = normalizeSpaceScope(space.scope);
      }
    }

    if (localCloud) {
      env.TUNLINK_AI_CLOUD_DIR = path.join(localCloud.rootPath, localCloud.aiFolder || DEFAULT_AI_FOLDER);
    }
    if (gdriveLocal) {
      env.TUNLINK_GDRIVE_DIR = path.join(gdriveLocal.rootPath, gdriveLocal.aiFolder || DEFAULT_AI_FOLDER);
    }
    if (onedriveLocal) {
      env.TUNLINK_ONEDRIVE_DIR = path.join(onedriveLocal.rootPath, onedriveLocal.aiFolder || DEFAULT_AI_FOLDER);
    }

    const gh = this.vault.channels.find((c) => c.kind === 'github' && c.enabled !== false && c.allowAiUse !== false && c.secretEnc);
    if (gh) {
      const tok = decryptSecret(gh.secretEnc);
      if (tok) {
        env.TUNLINK_GITHUB_TOKEN = tok;
        if (gh.config?.defaultRepo) env.TUNLINK_GITHUB_REPO = gh.config.defaultRepo;
      }
    }
    return env;
  }

  // =========================================================
  // OAuth2 App Credentials & Native Google / OneDrive Flows
  // =========================================================
  saveOAuthApp(provider, payload = {}) {
    const p = String(provider || '').toLowerCase();
    if (p !== 'google' && p !== 'onedrive') throw new Error(`OAuth provider không hỗ trợ: ${provider}`);
    const cur = this.vault.oauthApps[p] || {};
    const clientId = typeof payload.clientId === 'string' && payload.clientId.trim() ? payload.clientId.trim() : cur.clientId || '';
    const rawSecret = typeof payload.clientSecret === 'string' ? payload.clientSecret.trim() : '';
    const clientSecretEnc = rawSecret ? encryptSecret(rawSecret) : cur.clientSecretEnc || '';
    this.vault.oauthApps[p] = {
      ...cur,
      clientId,
      clientSecretEnc,
      ...(p === 'onedrive' ? { tenant: String(payload.tenant || cur.tenant || 'common').trim() || 'common' } : {})
    };
    this.save();
    return { ok: true, provider: p };
  }

  startGoogleOAuth({ baseUrl, emailHint = '', scopesMode = 'drive-and-gmail', driveName = '', linkedAccountId = '' }) {
    const app = this.vault.oauthApps.google;
    if (!app?.clientId || !app?.clientSecretEnc) {
      throw new Error('Chưa cấu hình Google OAuth Client ID & Client Secret. Nhập 1 lần ở mục "Cấu hình Google OAuth App" ngay bên trên (miễn phí trên Google Cloud Console) hoặc dùng ổ Google Drive Desktop / rclone.');
    }
    const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
    const redirectUri = `${cleanBase}/api/cloud/oauth/google/callback`;
    const state = crypto.randomBytes(18).toString('hex');
    const verifier = base64Url(crypto.randomBytes(32));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());

    const scopes = ['openid', 'email', 'profile'];
    if (scopesMode === 'drive-app') {
      scopes.push('https://www.googleapis.com/auth/drive.file');
    } else {
      scopes.push('https://www.googleapis.com/auth/drive');
    }
    if (scopesMode === 'drive-and-gmail') {
      scopes.push('https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly');
    }

    this.prunePendingOAuth();
    this.pendingOAuth.set(state, {
      provider: 'google',
      verifier,
      redirectUri,
      scopes,
      driveName: String(driveName || '').trim(),
      emailHint: String(emailHint || '').trim(),
      linkedAccountId: String(linkedAccountId || '').trim(),
      expiresAt: Date.now() + 10 * 60 * 1000
    });

    const params = new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    });
    if (emailHint) params.set('login_hint', String(emailHint).trim());

    return {
      ok: true,
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      redirectUri
    };
  }

  startOneDriveOAuth({ baseUrl, emailHint = '', driveName = '' }) {
    const app = this.vault.oauthApps.onedrive;
    if (!app?.clientId) {
      throw new Error('Chưa cấu hình Microsoft Azure App Client ID cho OneDrive API (hoặc bạn có thể dùng luôn ổ OneDrive đồng bộ sẵn trên máy ở phía trên mà không cần OAuth!).');
    }
    const tenant = app.tenant || 'common';
    const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
    const redirectUri = `${cleanBase}/api/cloud/oauth/onedrive/callback`;
    const state = crypto.randomBytes(18).toString('hex');
    const verifier = base64Url(crypto.randomBytes(32));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const scopes = ['offline_access', 'User.Read', 'Files.ReadWrite.All'];

    this.prunePendingOAuth();
    this.pendingOAuth.set(state, {
      provider: 'onedrive',
      verifier,
      redirectUri,
      scopes,
      tenant,
      driveName: String(driveName || '').trim(),
      emailHint: String(emailHint || '').trim(),
      expiresAt: Date.now() + 10 * 60 * 1000
    });

    const params = new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    });
    if (emailHint) params.set('login_hint', String(emailHint).trim());

    return {
      ok: true,
      authUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${params.toString()}`,
      redirectUri
    };
  }

  prunePendingOAuth() {
    const now = Date.now();
    for (const [k, v] of this.pendingOAuth.entries()) {
      if (v.expiresAt < now) this.pendingOAuth.delete(k);
    }
  }

  async handleOAuthCallback(provider, { code, state, error }) {
    if (error) throw new Error(`OAuth bị từ chối hoặc lỗi: ${error}`);
    const pending = this.pendingOAuth.get(String(state || ''));
    if (!pending || pending.provider !== provider || pending.expiresAt < Date.now()) {
      throw new Error('Phiên đăng nhập OAuth đã hết hạn hoặc state không hợp lệ. Vui lòng thử kết nối lại.');
    }
    this.pendingOAuth.delete(state);

    if (provider === 'google') {
      const app = this.vault.oauthApps.google;
      const clientSecret = decryptSecret(app.clientSecretEnc);
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(code || ''),
          client_id: app.clientId,
          client_secret: clientSecret,
          redirect_uri: pending.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: pending.verifier
        })
      });
      const tok = await tokenRes.json();
      if (!tokenRes.ok || !tok.access_token) {
        throw new Error(`Google Token Error: ${tok.error_description || tok.error || tokenRes.status}`);
      }

      let email = pending.emailHint || '';
      let displayName = '';
      try {
        const uiRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${tok.access_token}` }
        });
        if (uiRes.ok) {
          const ui = await uiRes.json();
          email = ui.email || email;
          displayName = ui.name || '';
        }
      } catch {}

      const existing = this.vault.drives.find(
        (d) => d.kind === 'google-drive' && email && d.email?.toLowerCase() === email.toLowerCase()
      );
      const id = existing?.id || `drv-gd-${crypto.randomBytes(4).toString('hex')}`;
      const grantedScopes = String(tok.scope || '').split(/\s+/).filter(Boolean);
      const scopes = grantedScopes.length > 0 ? grantedScopes : pending.scopes;

      const record = {
        id,
        kind: 'google-drive',
        provider: 'google-drive',
        name: pending.driveName || existing?.name || `Google Drive (${email || displayName || 'Gmail'})`,
        icon: '🟢',
        email,
        linkedAccountId: pending.linkedAccountId || existing?.linkedAccountId || '',
        aiFolder: existing?.aiFolder || DEFAULT_AI_FOLDER,
        backupFolder: existing?.backupFolder || DEFAULT_BACKUP_FOLDER,
        scopes,
        allowAiReadWrite: existing ? existing.allowAiReadWrite !== false : true,
        useForBackup: existing ? existing.useForBackup !== false : true,
        enabled: true,
        autoDetected: false,
        accessTokenEnc: encryptSecret(tok.access_token),
        refreshTokenEnc: tok.refresh_token ? encryptSecret(tok.refresh_token) : (existing?.refreshTokenEnc || ''),
        tokenExpiresAt: new Date(Date.now() + (Number(tok.expires_in) || 3500) * 1000).toISOString(),
        createdAt: existing?.createdAt || new Date().toISOString(),
        stats: existing?.stats || { reads: 0, writes: 0, backups: 0, lastSyncAt: new Date().toISOString(), lastError: null }
      };

      if (existing) Object.assign(existing, record);
      else this.vault.drives.unshift(record);

      // Auto-register Gmail channel if Gmail scope was granted!
      if (scopes.some((s) => /gmail/i.test(s))) {
        const existingCh = this.vault.channels.find(
          (c) => c.kind === 'gmail' && (c.linkedDriveId === id || (email && c.config?.email?.toLowerCase() === email.toLowerCase()))
        );
        const chRec = {
          id: existingCh?.id || `ch-gmail-${crypto.randomBytes(4).toString('hex')}`,
          kind: 'gmail',
          name: existingCh?.name || `Gmail (${email || 'Google'})`,
          enabled: true,
          allowAiUse: true,
          notifyBackup: existingCh ? Boolean(existingCh.notifyBackup) : true,
          notifyWatchdog: existingCh ? Boolean(existingCh.notifyWatchdog) : true,
          linkedDriveId: id,
          config: { email, defaultTo: existingCh?.config?.defaultTo || email },
          secretEnc: '',
          stats: existingCh?.stats || { calls: 0, lastUsedAt: null, lastError: null }
        };
        if (existingCh) Object.assign(existingCh, chRec);
        else this.vault.channels.unshift(chRec);
      }

      this.save();
      this.recordActivity({
        kind: 'oauth-connect',
        target: record.name,
        status: 'ok',
        message: `Đã kết nối Google Drive${scopes.some((s) => /gmail/i.test(s)) ? ' + Gmail' : ''} cho ${email || 'tài khoản Google'}`
      });
      return { ok: true, drive: record, email };
    }

    if (provider === 'onedrive') {
      const app = this.vault.oauthApps.onedrive;
      const clientSecret = decryptSecret(app.clientSecretEnc);
      const bodyParams = {
        code: String(code || ''),
        client_id: app.clientId,
        redirect_uri: pending.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: pending.verifier,
        scope: pending.scopes.join(' ')
      };
      if (clientSecret) bodyParams.client_secret = clientSecret;

      const tokenRes = await fetch(
        `https://login.microsoftonline.com/${encodeURIComponent(pending.tenant || 'common')}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(bodyParams)
        }
      );
      const tok = await tokenRes.json();
      if (!tokenRes.ok || !tok.access_token) {
        throw new Error(`OneDrive Token Error: ${tok.error_description || tok.error || tokenRes.status}`);
      }

      let email = pending.emailHint || '';
      try {
        const meRes = await fetch('https://graph.microsoft.com/v1.0/me', {
          headers: { Authorization: `Bearer ${tok.access_token}` }
        });
        if (meRes.ok) {
          const me = await meRes.json();
          email = me.mail || me.userPrincipalName || email;
        }
      } catch {}

      const existing = this.vault.drives.find(
        (d) => d.kind === 'onedrive' && email && d.email?.toLowerCase() === email.toLowerCase()
      );
      const id = existing?.id || `drv-od-${crypto.randomBytes(4).toString('hex')}`;
      const record = {
        id,
        kind: 'onedrive',
        provider: 'onedrive',
        name: pending.driveName || existing?.name || `OneDrive API (${email || 'Microsoft'})`,
        icon: '☁️',
        email,
        linkedAccountId: '',
        aiFolder: existing?.aiFolder || DEFAULT_AI_FOLDER,
        backupFolder: existing?.backupFolder || DEFAULT_BACKUP_FOLDER,
        scopes: pending.scopes,
        allowAiReadWrite: existing ? existing.allowAiReadWrite !== false : true,
        useForBackup: existing ? existing.useForBackup !== false : true,
        enabled: true,
        autoDetected: false,
        accessTokenEnc: encryptSecret(tok.access_token),
        refreshTokenEnc: tok.refresh_token ? encryptSecret(tok.refresh_token) : (existing?.refreshTokenEnc || ''),
        tokenExpiresAt: new Date(Date.now() + (Number(tok.expires_in) || 3500) * 1000).toISOString(),
        createdAt: existing?.createdAt || new Date().toISOString(),
        stats: existing?.stats || { reads: 0, writes: 0, backups: 0, lastSyncAt: new Date().toISOString(), lastError: null }
      };
      if (existing) Object.assign(existing, record);
      else this.vault.drives.unshift(record);
      this.save();
      this.recordActivity({
        kind: 'oauth-connect',
        target: record.name,
        status: 'ok',
        message: `Đã kết nối Microsoft OneDrive API cho ${email || 'tài khoản Microsoft'}`
      });
      return { ok: true, drive: record, email };
    }

    throw new Error(`Provider không hỗ trợ: ${provider}`);
  }

  async getValidAccessToken(drive) {
    const curToken = decryptSecret(drive.accessTokenEnc);
    const expMs = drive.tokenExpiresAt ? Date.parse(drive.tokenExpiresAt) : 0;
    if (curToken && expMs > Date.now() + 90 * 1000) return curToken;

    const refresh = decryptSecret(drive.refreshTokenEnc);
    if (!refresh) {
      if (curToken) return curToken;
      throw new Error(`Ổ "${drive.name}" hết phiên đăng nhập (thiếu refresh token). Hãy bấm Kết nối lại.`);
    }

    if (drive.kind === 'google-drive') {
      const app = this.vault.oauthApps.google;
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: app.clientId,
          client_secret: decryptSecret(app.clientSecretEnc),
          refresh_token: refresh,
          grant_type: 'refresh_token'
        })
      });
      const tok = await res.json();
      if (!res.ok || !tok.access_token) {
        throw new Error(`Làm mới Google Token thất bại: ${tok.error_description || tok.error || res.status}`);
      }
      drive.accessTokenEnc = encryptSecret(tok.access_token);
      if (tok.refresh_token) drive.refreshTokenEnc = encryptSecret(tok.refresh_token);
      drive.tokenExpiresAt = new Date(Date.now() + (Number(tok.expires_in) || 3500) * 1000).toISOString();
      this.save();
      return tok.access_token;
    }

    if (drive.kind === 'onedrive') {
      const app = this.vault.oauthApps.onedrive;
      const tenant = app.tenant || 'common';
      const bodyParams = {
        client_id: app.clientId,
        refresh_token: refresh,
        grant_type: 'refresh_token',
        scope: 'offline_access User.Read Files.ReadWrite.All'
      };
      const secret = decryptSecret(app.clientSecretEnc);
      if (secret) bodyParams.client_secret = secret;
      const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(bodyParams)
      });
      const tok = await res.json();
      if (!res.ok || !tok.access_token) {
        throw new Error(`Làm mới OneDrive Token thất bại: ${tok.error_description || tok.error || res.status}`);
      }
      drive.accessTokenEnc = encryptSecret(tok.access_token);
      if (tok.refresh_token) drive.refreshTokenEnc = encryptSecret(tok.refresh_token);
      drive.tokenExpiresAt = new Date(Date.now() + (Number(tok.expires_in) || 3500) * 1000).toISOString();
      this.save();
      return tok.access_token;
    }

    throw new Error(`Không hỗ trợ OAuth refresh cho loại ổ: ${drive.kind}`);
  }

  // =========================================================
  // CRUD: Cloud Drives (Local Cloud / rclone / Update toggles)
  // =========================================================
  upsertDrive(payload = {}) {
    const existing = payload.id ? this.vault.drives.find((d) => d.id === payload.id) : null;
    if (existing) {
      if (typeof payload.name === 'string' && payload.name.trim()) existing.name = payload.name.trim();
      if (typeof payload.email === 'string') existing.email = payload.email.trim();
      if (typeof payload.aiFolder === 'string' && payload.aiFolder.trim()) existing.aiFolder = sanitizeSegment(payload.aiFolder);
      if (typeof payload.backupFolder === 'string' && payload.backupFolder.trim()) existing.backupFolder = sanitizeSegment(payload.backupFolder);
      if (typeof payload.allowAiReadWrite === 'boolean') existing.allowAiReadWrite = payload.allowAiReadWrite;
      if (typeof payload.useForBackup === 'boolean') existing.useForBackup = payload.useForBackup;
      if (typeof payload.enabled === 'boolean') existing.enabled = payload.enabled;
      if (existing.kind === 'local-cloud' && typeof payload.rootPath === 'string' && payload.rootPath.trim()) {
        existing.rootPath = path.resolve(payload.rootPath.trim());
      }
      if (existing.kind === 'rclone' && typeof payload.rcloneRemote === 'string' && payload.rcloneRemote.trim()) {
        existing.rcloneRemote = payload.rcloneRemote.trim().endsWith(':') ? payload.rcloneRemote.trim() : `${payload.rcloneRemote.trim()}:`;
      }
      this.save();
      return existing;
    }

    const kind = String(payload.kind || 'local-cloud').toLowerCase();
    if (!['local-cloud', 'rclone'].includes(kind)) {
      throw new Error('Dùng nút OAuth2 để thêm Google Drive API / OneDrive API, hoặc chọn Local Cloud / rclone.');
    }

    const id = `drv-${crypto.randomBytes(4).toString('hex')}`;
    if (kind === 'local-cloud') {
      const rootPath = path.resolve(String(payload.rootPath || '').trim());
      if (!rootPath || !fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
        throw new Error(`Thư mục ổ Cloud không tồn tại: ${payload.rootPath || '(trống)'}`);
      }
      const provider = String(payload.provider || 'custom').toLowerCase();
      const iconMap = { 'google-drive': '🟢', onedrive: '☁️', dropbox: '📦', icloud: '🍎', custom: '📁' };
      const rec = {
        id,
        kind: 'local-cloud',
        provider,
        name: String(payload.name || `Cloud Folder (${path.basename(rootPath)})`).trim(),
        icon: iconMap[provider] || '📁',
        email: String(payload.email || '').trim(),
        linkedAccountId: String(payload.linkedAccountId || '').trim(),
        rootPath,
        aiFolder: payload.aiFolder ? sanitizeSegment(payload.aiFolder) : DEFAULT_AI_FOLDER,
        backupFolder: payload.backupFolder ? sanitizeSegment(payload.backupFolder) : DEFAULT_BACKUP_FOLDER,
        allowAiReadWrite: payload.allowAiReadWrite !== false,
        useForBackup: payload.useForBackup !== false,
        enabled: true,
        autoDetected: false,
        createdAt: new Date().toISOString(),
        stats: { reads: 0, writes: 0, backups: 0, lastSyncAt: null, lastError: null }
      };
      this.vault.drives.push(rec);
      this.save();
      this.recordActivity({ kind: 'drive-add', target: rec.name, status: 'ok', message: `Đã gắn ổ Cloud cục bộ: ${rootPath}` });
      return rec;
    }

    const remoteRaw = String(payload.rcloneRemote || '').trim();
    if (!remoteRaw) throw new Error('Thiếu tên rclone remote (vd: gdrive: hoặc onedrive:).');
    const rcloneRemote = remoteRaw.endsWith(':') ? remoteRaw : `${remoteRaw}:`;
    const rec = {
      id,
      kind: 'rclone',
      provider: String(payload.provider || 'rclone').toLowerCase(),
      name: String(payload.name || `rclone (${rcloneRemote})`).trim(),
      icon: '🔗',
      email: String(payload.email || '').trim(),
      linkedAccountId: String(payload.linkedAccountId || '').trim(),
      rcloneRemote,
      aiFolder: payload.aiFolder ? sanitizeSegment(payload.aiFolder) : DEFAULT_AI_FOLDER,
      backupFolder: payload.backupFolder ? sanitizeSegment(payload.backupFolder) : DEFAULT_BACKUP_FOLDER,
      allowAiReadWrite: payload.allowAiReadWrite !== false,
      useForBackup: payload.useForBackup !== false,
      enabled: true,
      autoDetected: false,
      createdAt: new Date().toISOString(),
      stats: { reads: 0, writes: 0, backups: 0, lastSyncAt: null, lastError: null }
    };
    this.vault.drives.push(rec);
    this.save();
    this.recordActivity({ kind: 'drive-add', target: rec.name, status: 'ok', message: `Đã gắn rclone remote: ${rcloneRemote}` });
    return rec;
  }

  deleteDrive(id) {
    this.vault.drives = this.vault.drives.filter((d) => d.id !== id);
    this.vault.nasSpaces = (this.vault.nasSpaces || []).filter((sp) => sp.driveId !== id);
    this.save();
  }

  launchRcloneAction(action = 'config', remoteName = 'gdrive', remoteType = 'drive') {
    if (action === 'install') {
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', 'cmd', '/k', 'winget install -e --id Rclone.Rclone --accept-package-agreements --accept-source-agreements'], {
          detached: true,
          stdio: 'ignore'
        }).unref();
        return { ok: true, message: 'Đã mở cửa sổ cài rclone (winget). Cài xong bấm làm mới để kết nối Google Drive / OneDrive / 40+ Cloud!' };
      }
      return { ok: false, error: 'Chạy trong Terminal: curl -fsSL https://rclone.org/install.sh | sudo bash (hoặc brew install rclone)' };
    }

    const safeName = String(remoteName || 'gdrive').replace(/[^a-zA-Z0-9_-]/g, '') || 'gdrive';
    const safeType = String(remoteType || 'drive').replace(/[^a-zA-Z0-9_-]/g, '') || 'drive';
    if (process.platform === 'win32') {
      const cmdLine =
        action === 'quick-create'
          ? `echo [TunLink] Dang mo trinh duyet dang nhap Cloud (${safeName} -> ${safeType})... && rclone config create ${safeName} ${safeType}`
          : 'rclone config';
      spawn('cmd.exe', ['/c', 'start', 'TunLink rclone Cloud Setup', 'cmd.exe', '/k', cmdLine], {
        detached: true,
        stdio: 'ignore'
      }).unref();
      return { ok: true, message: `Đã mở cửa sổ rclone để đăng nhập Cloud "${safeName}" trên trình duyệt!` };
    }
    return { ok: false, error: `Chạy trong Terminal: rclone config create ${safeName} ${safeType}` };
  }

  // =========================================================
  // Unified Cloud Storage Operations (Local / Google Drive v3 / OneDrive / rclone)
  // =========================================================
  getDriveOrThrow(driveId, { requireAiPermission = false } = {}) {
    const drive = this.vault.drives.find((d) => d.id === driveId);
    if (!drive) throw new Error(`Không tìm thấy ổ Cloud: ${driveId}`);
    if (drive.enabled === false) throw new Error(`Ổ Cloud "${drive.name}" đang tạm ngưng.`);
    if (requireAiPermission && drive.allowAiReadWrite === false) {
      throw new Error(`Ổ Cloud "${drive.name}" hiện không bật quyền cho AI đọc/ghi.`);
    }
    return drive;
  }

  async ensureGoogleDriveFolderPath(drive, relFolderPath = '') {
    const token = await this.getValidAccessToken(drive);
    const segments = sanitizeRelPath(relFolderPath).split('/').filter(Boolean);
    let parentId = 'root';

    for (const seg of segments) {
      const escaped = seg.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const q = `'${parentId}' in parents and name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
      const listRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const listData = await listRes.json();
      if (!listRes.ok) throw new Error(`Google Drive query error: ${listData.error?.message || listRes.status}`);
      if (listData.files && listData.files.length > 0) {
        parentId = listData.files[0].id;
      } else {
        const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: seg,
            mimeType: 'application/vnd.google-apps.folder',
            parents: [parentId]
          })
        });
        const created = await createRes.json();
        if (!createRes.ok) throw new Error(`Không tạo được thư mục Google Drive: ${created.error?.message || createRes.status}`);
        parentId = created.id;
      }
    }
    return parentId;
  }

  async browseDrive(driveId, relPath = '', { caller = 'user' } = {}) {
    const drive = this.getDriveOrThrow(driveId, { requireAiPermission: caller === 'ai' });
    const cleanRel = sanitizeRelPath(relPath);
    drive.stats = drive.stats || { reads: 0, writes: 0, backups: 0 };

    if (drive.kind === 'local-cloud') {
      const targetDir = safeJoinInside(drive.rootPath, cleanRel);
      if (!fs.existsSync(targetDir)) {
        if (cleanRel === drive.aiFolder || cleanRel === drive.backupFolder) {
          fs.mkdirSync(targetDir, { recursive: true });
        } else {
          throw new Error(`Thư mục không tồn tại trên ổ Cloud: ${cleanRel || '/'}`);
        }
      }
      const entries = [];
      for (const ent of fs.readdirSync(targetDir, { withFileTypes: true })) {
        const full = path.join(targetDir, ent.name);
        try {
          const st = fs.statSync(full);
          const isDirectory = st.isDirectory();
          entries.push({
            id: cleanRel ? `${cleanRel}/${ent.name}` : ent.name,
            name: ent.name,
            path: cleanRel ? `${cleanRel}/${ent.name}` : ent.name,
            fullPath: full,
            isDirectory,
            size: isDirectory ? 0 : st.size,
            modifiedAt: st.mtime.toISOString()
          });
        } catch {}
      }
      entries.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)));
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return {
        ok: true,
        driveId: drive.id,
        driveName: drive.name,
        kind: drive.kind,
        currentPath: cleanRel,
        entries: entries.slice(0, 300)
      };
    }

    if (drive.kind === 'google-drive') {
      const token = await this.getValidAccessToken(drive);
      const folderId = cleanRel ? await this.ensureGoogleDriveFolderPath(drive, cleanRel) : 'root';
      const q = `'${folderId}' in parents and trashed = false`;
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=folder,name&pageSize=200`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(`Google Drive error: ${data.error?.message || res.status}`);
      const entries = (data.files || []).map((f) => ({
        id: f.id,
        name: f.name,
        path: cleanRel ? `${cleanRel}/${f.name}` : f.name,
        isDirectory: f.mimeType === 'application/vnd.google-apps.folder',
        mimeType: f.mimeType,
        size: Number(f.size || 0),
        modifiedAt: f.modifiedTime || '',
        webViewLink: f.webViewLink || ''
      }));
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, driveName: drive.name, kind: drive.kind, currentPath: cleanRel, entries };
    }

    if (drive.kind === 'onedrive') {
      const token = await this.getValidAccessToken(drive);
      const endpoint = cleanRel
        ? `https://graph.microsoft.com/v1.0/me/drive/root:/${cleanRel.split('/').map(encodeURIComponent).join('/')}:/children?$top=200`
        : 'https://graph.microsoft.com/v1.0/me/drive/root/children?$top=200';
      const res = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 404 && (cleanRel === drive.aiFolder || cleanRel === drive.backupFolder)) {
        await this.mkdirDrive(driveId, cleanRel, { caller });
        return { ok: true, driveId: drive.id, driveName: drive.name, kind: drive.kind, currentPath: cleanRel, entries: [] };
      }
      const data = await res.json();
      if (!res.ok) throw new Error(`OneDrive error: ${data.error?.message || res.status}`);
      const entries = (data.value || []).map((f) => ({
        id: f.id,
        name: f.name,
        path: cleanRel ? `${cleanRel}/${f.name}` : f.name,
        isDirectory: Boolean(f.folder),
        size: Number(f.size || 0),
        modifiedAt: f.lastModifiedDateTime || '',
        webViewLink: f.webUrl || ''
      }));
      entries.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)));
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, driveName: drive.name, kind: drive.kind, currentPath: cleanRel, entries };
    }

    if (drive.kind === 'rclone') {
      const rc = await detectRclone();
      if (!rc.bin) throw new Error('Chưa cài đặt rclone trên máy.');
      const target = `${drive.rcloneRemote}${cleanRel}`;
      const { stdout } = await execFileAsync(rc.bin, ['lsjson', target], { timeout: 20000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
      const raw = JSON.parse(stdout || '[]');
      const entries = raw.map((f) => ({
        id: cleanRel ? `${cleanRel}/${f.Name}` : f.Name,
        name: f.Name,
        path: cleanRel ? `${cleanRel}/${f.Name}` : f.Name,
        isDirectory: Boolean(f.IsDir),
        size: Number(f.Size || 0),
        modifiedAt: f.ModTime || ''
      }));
      entries.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)));
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, driveName: drive.name, kind: drive.kind, currentPath: cleanRel, entries };
    }

    if (drive.kind === 'nas-webdav') {
      const cfg = this.getNasDriveConfig(drive);
      let entries;
      try {
        entries = await webdavList(cfg, cleanRel);
      } catch (err) {
        if (err.code === 'NAS_NOT_FOUND' && (cleanRel === drive.aiFolder || cleanRel === drive.backupFolder)) {
          await webdavEnsureDir(cfg, cleanRel);
          entries = [];
        } else {
          throw err;
        }
      }
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      drive.lastTestOk = true;
      drive.lastTestError = '';
      this.save();
      return { ok: true, driveId: drive.id, driveName: drive.name, kind: drive.kind, currentPath: cleanRel, entries: entries.slice(0, 300) };
    }

    throw new Error(`Không hỗ trợ loại ổ: ${drive.kind}`);
  }

  async mkdirDrive(driveId, relPath, { caller = 'user' } = {}) {
    const drive = this.getDriveOrThrow(driveId, { requireAiPermission: caller === 'ai' });
    const cleanRel = sanitizeRelPath(relPath);
    if (!cleanRel) throw new Error('Thiếu đường dẫn thư mục cần tạo.');

    if (drive.kind === 'local-cloud') {
      const target = safeJoinInside(drive.rootPath, cleanRel);
      fs.mkdirSync(target, { recursive: true });
      return { ok: true, path: cleanRel };
    }
    if (drive.kind === 'google-drive') {
      const folderId = await this.ensureGoogleDriveFolderPath(drive, cleanRel);
      return { ok: true, path: cleanRel, id: folderId };
    }
    if (drive.kind === 'onedrive') {
      const token = await this.getValidAccessToken(drive);
      const parts = cleanRel.split('/').filter(Boolean);
      let acc = '';
      for (const seg of parts) {
        const parentEndpoint = acc
          ? `https://graph.microsoft.com/v1.0/me/drive/root:/${acc.split('/').map(encodeURIComponent).join('/')}:/children`
          : 'https://graph.microsoft.com/v1.0/me/drive/root/children';
        await fetch(parentEndpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: seg, folder: {}, '@microsoft.graph.conflictBehavior': 'replace' })
        }).catch(() => {});
        acc = acc ? `${acc}/${seg}` : seg;
      }
      return { ok: true, path: cleanRel };
    }
    if (drive.kind === 'rclone') {
      const rc = await detectRclone();
      if (!rc.bin) throw new Error('Chưa cài rclone.');
      await execFileAsync(rc.bin, ['mkdir', `${drive.rcloneRemote}${cleanRel}`], { timeout: 15000, windowsHide: true });
      return { ok: true, path: cleanRel };
    }
    if (drive.kind === 'nas-webdav') {
      await webdavEnsureDir(this.getNasDriveConfig(drive), cleanRel);
      return { ok: true, path: cleanRel };
    }
    throw new Error(`Không hỗ trợ loại ổ: ${drive.kind}`);
  }

  async readDriveFile(driveId, { relPath = '', fileId = '' } = {}, { caller = 'user', asBuffer = false } = {}) {
    const drive = this.getDriveOrThrow(driveId, { requireAiPermission: caller === 'ai' });
    const cleanRel = sanitizeRelPath(relPath);
    drive.stats = drive.stats || { reads: 0, writes: 0, backups: 0 };

    if (drive.kind === 'local-cloud') {
      const full = safeJoinInside(drive.rootPath, cleanRel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error(`Không tìm thấy file: ${cleanRel}`);
      const st = fs.statSync(full);
      if (!asBuffer && st.size > MAX_CLOUD_READ_BYTES) throw new Error('File lớn hơn 1 MB — dùng tải về thay vì đọc text trực tiếp.');
      const buf = fs.readFileSync(full);
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      if (asBuffer) return { ok: true, name: path.basename(full), size: buf.length, buffer: buf };
      return { ok: true, path: cleanRel, name: path.basename(full), size: buf.length, content: buf.toString('utf8') };
    }

    if (drive.kind === 'google-drive') {
      const token = await this.getValidAccessToken(drive);
      let targetId = String(fileId || '').trim();
      let fileName = path.basename(cleanRel || 'file');
      if (!targetId && cleanRel) {
        const parts = cleanRel.split('/');
        fileName = parts.pop();
        const folderId = parts.length > 0 ? await this.ensureGoogleDriveFolderPath(drive, parts.join('/')) : 'root';
        const esc = fileName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const q = `'${folderId}' in parents and name = '${esc}' and trashed = false`;
        const findRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType)&pageSize=5`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        const findData = await findRes.json();
        targetId = findData.files?.[0]?.id || '';
      }
      if (!targetId) throw new Error(`Không tìm thấy file trên Google Drive: ${cleanRel || fileId}`);

      const dlRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(targetId)}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!dlRes.ok) throw new Error(`Không đọc được file Google Drive (${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      if (asBuffer) return { ok: true, id: targetId, name: fileName, size: buf.length, buffer: buf };
      return { ok: true, id: targetId, path: cleanRel, name: fileName, size: buf.length, content: buf.toString('utf8') };
    }

    if (drive.kind === 'onedrive') {
      const token = await this.getValidAccessToken(drive);
      const endpoint = fileId
        ? `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(fileId)}/content`
        : `https://graph.microsoft.com/v1.0/me/drive/root:/${cleanRel.split('/').map(encodeURIComponent).join('/')}:/content`;
      const dlRes = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
      if (!dlRes.ok) throw new Error(`Không đọc được file OneDrive (${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      const name = path.basename(cleanRel || fileId || 'file');
      if (asBuffer) return { ok: true, name, size: buf.length, buffer: buf };
      return { ok: true, path: cleanRel, name, size: buf.length, content: buf.toString('utf8') };
    }

    if (drive.kind === 'rclone') {
      const rc = await detectRclone();
      if (!rc.bin) throw new Error('Chưa cài rclone.');
      const { stdout } = await execFileAsync(rc.bin, ['cat', `${drive.rcloneRemote}${cleanRel}`], {
        timeout: 30000,
        maxBuffer: MAX_CLOUD_UPLOAD_BYTES,
        encoding: 'buffer',
        windowsHide: true
      });
      const buf = Buffer.from(stdout);
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      if (asBuffer) return { ok: true, name: path.basename(cleanRel), size: buf.length, buffer: buf };
      return { ok: true, path: cleanRel, name: path.basename(cleanRel), size: buf.length, content: buf.toString('utf8') };
    }

    if (drive.kind === 'nas-webdav') {
      const maxBytes = asBuffer ? MAX_CLOUD_UPLOAD_BYTES : MAX_CLOUD_READ_BYTES;
      const out = await webdavReadFile(this.getNasDriveConfig(drive), cleanRel, { asBuffer, maxBytes });
      drive.stats.reads = (drive.stats.reads || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ...out, path: cleanRel };
    }

    throw new Error(`Không hỗ trợ loại ổ: ${drive.kind}`);
  }

  async writeDriveFile(driveId, { relPath, content = '', contentBase64 = '', mimeType = 'application/octet-stream' }, { caller = 'user' } = {}) {
    const drive = this.getDriveOrThrow(driveId, { requireAiPermission: caller === 'ai' });
    const cleanRel = sanitizeRelPath(relPath);
    if (!cleanRel) throw new Error('Thiếu đường dẫn file đích trên Cloud.');
    const buf = contentBase64 ? Buffer.from(String(contentBase64), 'base64') : Buffer.from(String(content ?? ''), 'utf8');
    if (buf.length > MAX_CLOUD_UPLOAD_BYTES) {
      throw new Error(`File vượt quá giới hạn ${Math.round(MAX_CLOUD_UPLOAD_BYTES / 1024 / 1024)} MB.`);
    }
    drive.stats = drive.stats || { reads: 0, writes: 0, backups: 0 };

    if (drive.kind === 'local-cloud') {
      const full = safeJoinInside(drive.rootPath, cleanRel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      atomicWriteFileSync(full, buf);
      drive.stats.writes = (drive.stats.writes || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, path: cleanRel, fullPath: full, size: buf.length };
    }

    if (drive.kind === 'google-drive') {
      const token = await this.getValidAccessToken(drive);
      const parts = cleanRel.split('/');
      const fileName = parts.pop();
      const folderId = parts.length > 0 ? await this.ensureGoogleDriveFolderPath(drive, parts.join('/')) : 'root';

      // Check if file already exists in folder -> update in place
      const esc = fileName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const q = `'${folderId}' in parents and name = '${esc}' and trashed = false`;
      const findRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=2`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const findData = await findRes.json();
      const existingId = findData.files?.[0]?.id || '';

      let outFile;
      if (existingId) {
        const upRes = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=media&fields=id,name,size,webViewLink`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': mimeType },
          body: buf
        });
        outFile = await upRes.json();
        if (!upRes.ok) throw new Error(`Google Drive update error: ${outFile.error?.message || upRes.status}`);
      } else {
        const boundary = `tunlink_${crypto.randomBytes(8).toString('hex')}`;
        const metaPart = Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: fileName, parents: [folderId] })}\r\n` +
          `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
          'utf8'
        );
        const endPart = Buffer.from(`\r\n--${boundary}--`, 'utf8');
        const multipart = Buffer.concat([metaPart, buf, endPart]);
        const upRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,webViewLink', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`
          },
          body: multipart
        });
        outFile = await upRes.json();
        if (!upRes.ok) throw new Error(`Google Drive upload error: ${outFile.error?.message || upRes.status}`);
      }

      drive.stats.writes = (drive.stats.writes || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, id: outFile.id, path: cleanRel, size: buf.length, webViewLink: outFile.webViewLink || '' };
    }

    if (drive.kind === 'onedrive') {
      const token = await this.getValidAccessToken(drive);
      const endpoint = `https://graph.microsoft.com/v1.0/me/drive/root:/${cleanRel.split('/').map(encodeURIComponent).join('/')}:/content`;
      const upRes = await fetch(endpoint, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': mimeType },
        body: buf
      });
      const outFile = await upRes.json();
      if (!upRes.ok) throw new Error(`OneDrive upload error: ${outFile.error?.message || upRes.status}`);
      drive.stats.writes = (drive.stats.writes || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, id: outFile.id, path: cleanRel, size: buf.length, webViewLink: outFile.webUrl || '' };
    }

    if (drive.kind === 'rclone') {
      const rc = await detectRclone();
      if (!rc.bin) throw new Error('Chưa cài rclone.');
      const tmp = path.join(os.tmpdir(), `tunlink-rc-${crypto.randomBytes(6).toString('hex')}`);
      fs.writeFileSync(tmp, buf);
      try {
        await execFileAsync(rc.bin, ['copyto', tmp, `${drive.rcloneRemote}${cleanRel}`], { timeout: 60000, windowsHide: true });
      } finally {
        try { fs.unlinkSync(tmp); } catch {}
      }
      drive.stats.writes = (drive.stats.writes || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, path: cleanRel, size: buf.length };
    }

    if (drive.kind === 'nas-webdav') {
      await webdavWriteFile(this.getNasDriveConfig(drive), cleanRel, buf, { mimeType });
      drive.stats.writes = (drive.stats.writes || 0) + 1;
      drive.stats.lastSyncAt = new Date().toISOString();
      this.save();
      return { ok: true, driveId: drive.id, path: cleanRel, size: buf.length };
    }

    throw new Error(`Không hỗ trợ loại ổ: ${drive.kind}`);
  }

  async deleteDriveEntry(driveId, { relPath = '', fileId = '' } = {}, { caller = 'user' } = {}) {
    const drive = this.getDriveOrThrow(driveId, { requireAiPermission: caller === 'ai' });
    const cleanRel = sanitizeRelPath(relPath);

    if (drive.kind === 'local-cloud') {
      if (!cleanRel) throw new Error('Không thể xóa thư mục gốc ổ Cloud.');
      const full = safeJoinInside(drive.rootPath, cleanRel);
      if (fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true });
      return { ok: true, deleted: cleanRel };
    }
    if (drive.kind === 'google-drive') {
      if (!fileId) throw new Error('Thiếu fileId Google Drive cần xóa.');
      const token = await this.getValidAccessToken(drive);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok && res.status !== 204) throw new Error(`Xóa Google Drive lỗi (${res.status})`);
      return { ok: true, deleted: fileId };
    }
    if (drive.kind === 'onedrive') {
      const token = await this.getValidAccessToken(drive);
      const endpoint = fileId
        ? `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(fileId)}`
        : `https://graph.microsoft.com/v1.0/me/drive/root:/${cleanRel.split('/').map(encodeURIComponent).join('/')}`;
      const res = await fetch(endpoint, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok && res.status !== 204) throw new Error(`Xóa OneDrive lỗi (${res.status})`);
      return { ok: true, deleted: fileId || cleanRel };
    }
    if (drive.kind === 'rclone') {
      const rc = await detectRclone();
      if (!rc.bin) throw new Error('Chưa cài rclone.');
      await execFileAsync(rc.bin, ['deletefile', `${drive.rcloneRemote}${cleanRel}`], { timeout: 20000, windowsHide: true });
      return { ok: true, deleted: cleanRel };
    }
    if (drive.kind === 'nas-webdav') {
      return webdavDelete(this.getNasDriveConfig(drive), cleanRel);
    }
    throw new Error(`Không hỗ trợ loại ổ: ${drive.kind}`);
  }

  // =========================================================
  // WebDAV NAS Drives, Isolated Per-Local-AI Spaces & Swarm Sync
  // =========================================================
  getNasDriveConfig(drive) {
    if (drive?.localHostShareId) {
      const share = (this.vault.nasHostShares || []).find((s) => s.id === drive.localHostShareId);
      if (share) {
        const port = this.getConfig ? (Number(this.getConfig().httpPort) || 48788) : 48788;
        return {
          url: `http://127.0.0.1:${port}/dav/${encodeURIComponent(share.slug)}`,
          basePath: '',
          username: share.username || drive.username || '',
          password: decryptSecret(share.passwordEnc || drive.passwordEnc || ''),
          allowInsecureTls: false
        };
      }
    }
    return {
      url: drive.webdavUrl,
      basePath: drive.webdavBasePath || '',
      username: drive.username || '',
      password: decryptSecret(drive.passwordEnc || ''),
      allowInsecureTls: Boolean(drive.allowInsecureTls)
    };
  }

  upsertNasDrive(payload = {}) {
    const existing = payload.id
      ? this.vault.drives.find((d) => d.id === payload.id && d.kind === 'nas-webdav')
      : null;

    const webdavUrl = normalizeWebdavUrl(payload.webdavUrl !== undefined ? payload.webdavUrl : existing?.webdavUrl);
    const webdavBasePath = normalizeWebdavBasePath(
      payload.webdavBasePath !== undefined ? payload.webdavBasePath : existing?.webdavBasePath || ''
    );
    const username = payload.username !== undefined ? String(payload.username || '').trim() : (existing?.username || '');
    const rawPassword = typeof payload.password === 'string' ? payload.password : '';
    const passwordEnc = rawPassword ? encryptSecret(rawPassword) : (existing?.passwordEnc || '');

    const id = existing?.id || `drv-nas-${crypto.randomBytes(4).toString('hex')}`;
    const syncId = String(payload.syncId || existing?.syncId || id).trim();
    const rec = {
      id,
      syncId,
      kind: 'nas-webdav',
      provider: String(payload.provider || existing?.provider || 'webdav').toLowerCase(),
      name: String(payload.name || existing?.name || `NAS WebDAV (${new URL(webdavUrl).hostname})`).trim(),
      icon: '🗄️',
      email: '',
      linkedAccountId: '',
      webdavUrl,
      webdavBasePath,
      username,
      passwordEnc,
      allowInsecureTls:
        payload.allowInsecureTls !== undefined ? Boolean(payload.allowInsecureTls) : Boolean(existing?.allowInsecureTls),
      aiFolder: payload.aiFolder
        ? sanitizeSegment(payload.aiFolder)
        : (existing?.aiFolder || DEFAULT_AI_FOLDER),
      backupFolder: payload.backupFolder
        ? sanitizeSegment(payload.backupFolder)
        : (existing?.backupFolder || DEFAULT_BACKUP_FOLDER),
      nasIsolationMode: 'per-ai',
      defaultSpaceScope: normalizeSpaceScope(payload.defaultSpaceScope || existing?.defaultSpaceScope || 'private'),
      autoProvisionSpaces:
        payload.autoProvisionSpaces !== undefined
          ? Boolean(payload.autoProvisionSpaces)
          : existing
          ? existing.autoProvisionSpaces !== false
          : true,
      syncToSwarm:
        payload.syncToSwarm !== undefined
          ? Boolean(payload.syncToSwarm)
          : existing
          ? existing.syncToSwarm !== false
          : true,
      allowAiReadWrite:
        payload.allowAiReadWrite !== undefined
          ? Boolean(payload.allowAiReadWrite)
          : existing
          ? existing.allowAiReadWrite !== false
          : true,
      useForBackup:
        payload.useForBackup !== undefined
          ? Boolean(payload.useForBackup)
          : existing
          ? existing.useForBackup !== false
          : true,
      enabled:
        payload.enabled !== undefined ? Boolean(payload.enabled) : existing ? existing.enabled !== false : true,
      autoDetected: false,
      localHostShareId: payload.localHostShareId !== undefined ? String(payload.localHostShareId || '') : (existing?.localHostShareId || ''),
      hostNodeName: payload.hostNodeName !== undefined ? String(payload.hostNodeName || '') : (existing?.hostNodeName || ''),
      syncedFromNodeId: payload.syncedFromNodeId || existing?.syncedFromNodeId || '',
      syncedFromNodeName: payload.syncedFromNodeName || existing?.syncedFromNodeName || '',
      syncedAt: payload.syncedAt || existing?.syncedAt || null,
      lastTestAt: existing?.lastTestAt || null,
      lastTestOk: existing?.lastTestOk !== undefined ? existing.lastTestOk : null,
      lastTestLatencyMs: existing?.lastTestLatencyMs || null,
      lastTestError: existing?.lastTestError || '',
      createdAt: existing?.createdAt || new Date().toISOString(),
      stats: existing?.stats || { reads: 0, writes: 0, backups: 0, lastSyncAt: null, lastError: null }
    };

    if (existing) Object.assign(existing, rec);
    else this.vault.drives.unshift(rec);
    this.save();
    this.recordActivity({
      kind: 'nas-save',
      target: rec.name,
      status: 'ok',
      message: `Đã lưu kho NAS WebDAV: ${rec.webdavUrl}${rec.webdavBasePath ? `/${rec.webdavBasePath}` : ''}`
    });
    return rec;
  }

  async testNasDrive(payloadOrId = {}) {
    let drive = null;
    let cfg = null;

    if (typeof payloadOrId === 'string') {
      drive = this.vault.drives.find((d) => d.id === payloadOrId && d.kind === 'nas-webdav');
      if (!drive) throw makeNasError(`Không tìm thấy ổ NAS: ${payloadOrId}`, 'NAS_NOT_FOUND', 404);
      cfg = this.getNasDriveConfig(drive);
    } else if (payloadOrId && payloadOrId.driveId && !payloadOrId.webdavUrl) {
      drive = this.vault.drives.find((d) => d.id === payloadOrId.driveId && d.kind === 'nas-webdav');
      if (!drive) throw makeNasError(`Không tìm thấy ổ NAS: ${payloadOrId.driveId}`, 'NAS_NOT_FOUND', 404);
      cfg = this.getNasDriveConfig(drive);
    } else {
      drive = payloadOrId?.id
        ? this.vault.drives.find((d) => d.id === payloadOrId.id && d.kind === 'nas-webdav')
        : null;
      const existingPass = drive ? decryptSecret(drive.passwordEnc || '') : '';
      cfg = {
        url: normalizeWebdavUrl(payloadOrId?.webdavUrl || drive?.webdavUrl),
        basePath: normalizeWebdavBasePath(
          payloadOrId?.webdavBasePath !== undefined ? payloadOrId.webdavBasePath : drive?.webdavBasePath || ''
        ),
        username: String(payloadOrId?.username ?? drive?.username ?? '').trim(),
        password: payloadOrId?.password ? String(payloadOrId.password) : existingPass,
        allowInsecureTls:
          payloadOrId?.allowInsecureTls !== undefined
            ? Boolean(payloadOrId.allowInsecureTls)
            : Boolean(drive?.allowInsecureTls)
      };
    }

    try {
      const res = await testWebdavConnection(cfg);
      if (drive) {
        drive.lastTestAt = new Date().toISOString();
        drive.lastTestOk = true;
        drive.lastTestLatencyMs = res.latencyMs;
        drive.lastTestError = '';
        this.save();
      }
      return res;
    } catch (err) {
      if (drive) {
        drive.lastTestAt = new Date().toISOString();
        drive.lastTestOk = false;
        drive.lastTestError = err.message;
        this.save();
      }
      throw err;
    }
  }

  findLocalAiSpace({ driveId = '', nodeId = '', engine = 'local-ai', model = '', agentKey = '' } = {}) {
    const spaces = this.vault.nasSpaces || [];
    const resolvedAgentKey = deriveAgentKey({ engine, model, agentKey });
    return (
      spaces.find(
        (sp) =>
          (!driveId || sp.driveId === driveId) &&
          (!nodeId || sp.nodeId === nodeId) &&
          sp.agentKey === resolvedAgentKey
      ) || null
    );
  }

  async ensureLocalAiSpaceFoldersOnNas(space, drive) {
    const cfg = this.getNasDriveConfig(drive);
    await webdavEnsureDir(cfg, `${space.rootRelPath}/memory`);
    await webdavEnsureDir(cfg, `${space.rootRelPath}/workspace`);
    await webdavEnsureDir(cfg, `${space.rootRelPath}/outputs`);
    const scope = normalizeSpaceScope(space.scope);
    if (scope !== 'private') {
      const aiFolder = sanitizeNasRelPath(drive.aiFolder || DEFAULT_AI_FOLDER) || DEFAULT_AI_FOLDER;
      await webdavEnsureDir(cfg, `${aiFolder}/shared`);
    }
  }

  ensureLocalAiSpace({
    driveId = '',
    nodeId = '',
    nodeName = '',
    agentKey = '',
    agentLabel = '',
    engine = 'local-ai',
    model = '',
    scope = '',
    quotaMb = 0,
    createFoldersOnNas = false
  } = {}) {
    if (!Array.isArray(this.vault.nasSpaces)) this.vault.nasSpaces = [];

    const drive = driveId
      ? this.vault.drives.find((d) => d.id === driveId && d.kind === 'nas-webdav')
      : this.vault.drives.find((d) => d.kind === 'nas-webdav' && d.enabled !== false && d.allowAiReadWrite !== false);
    if (!drive) {
      throw makeNasError('Chưa có ổ NAS WebDAV nào đang bật cho AI.', 'NAS_NOT_FOUND', 404);
    }

    const cfg = this.getConfig ? this.getConfig() : {};
    const finalNodeId = String(nodeId || cfg.nodeId || 'local').trim();
    const finalNodeName = String(nodeName || cfg.nodeName || os.hostname()).trim();
    const finalEngine = String(engine || 'local-ai').trim();
    const finalModel = String(model || '').trim();
    const finalAgentKey = deriveAgentKey({ engine: finalEngine, model: finalModel, agentKey });
    const finalLabel = String(agentLabel || finalModel || finalAgentKey).trim();
    const rootRelPath = buildIsolatedSpaceRoot({
      aiFolder: drive.aiFolder || DEFAULT_AI_FOLDER,
      nodeId: finalNodeId,
      nodeName: finalNodeName,
      agentKey: finalAgentKey
    });

    let space = this.vault.nasSpaces.find(
      (sp) => sp.driveId === drive.id && sp.nodeId === finalNodeId && sp.agentKey === finalAgentKey
    );

    let created = false;
    let rawToken = '';
    if (!space) {
      created = true;
      rawToken = `tlnas_${crypto.randomBytes(32).toString('hex')}`;
      space = {
        id: `nassp-${crypto.randomBytes(4).toString('hex')}`,
        driveId: drive.id,
        driveName: drive.name,
        nodeId: finalNodeId,
        nodeName: finalNodeName,
        agentKey: finalAgentKey,
        agentLabel: finalLabel,
        engine: finalEngine,
        model: finalModel,
        rootRelPath,
        scope: normalizeSpaceScope(scope || drive.defaultSpaceScope || 'private'),
        quotaMb: Math.max(0, Number(quotaMb) || 0),
        enabled: true,
        accessTokenEnc: encryptSecret(rawToken),
        createdAt: new Date().toISOString(),
        stats: { reads: 0, writes: 0, bytesWritten: 0, lastAccessAt: null, lastError: null }
      };
      this.vault.nasSpaces.unshift(space);
      this.save();
      this.recordActivity({
        kind: 'nas-space-create',
        target: `${finalNodeName} / ${finalLabel}`,
        status: 'ok',
        message: `Cấp kho NAS riêng (${space.scope}): ${rootRelPath}`
      });
    } else if (scope || quotaMb !== undefined) {
      let updated = false;
      if (scope) {
        const nextScope = normalizeSpaceScope(scope);
        if (space.scope !== nextScope) {
          space.scope = nextScope;
          updated = true;
        }
      }
      if (agentLabel && space.agentLabel !== finalLabel) {
        space.agentLabel = finalLabel;
        updated = true;
      }
      if (updated) this.save();
    }

    if (createFoldersOnNas) {
      // Returns a promise callers can await when explicit provisioning is requested
      return this.ensureLocalAiSpaceFoldersOnNas(space, drive).then(() => ({
        ok: true,
        created,
        space,
        drive,
        rawToken: created ? rawToken : ''
      }));
    }

    return {
      ok: true,
      created,
      space,
      drive,
      rawToken: created ? rawToken : ''
    };
  }

  updateLocalAiSpace(spaceId, patch = {}) {
    const space = (this.vault.nasSpaces || []).find((sp) => sp.id === spaceId);
    if (!space) throw makeNasError(`Không tìm thấy phân vùng NAS: ${spaceId}`, 'NAS_SPACE_NOT_FOUND', 404);

    if (typeof patch.scope === 'string') space.scope = normalizeSpaceScope(patch.scope);
    if (typeof patch.enabled === 'boolean') space.enabled = patch.enabled;
    if (patch.quotaMb !== undefined) space.quotaMb = Math.max(0, Number(patch.quotaMb) || 0);
    if (typeof patch.agentLabel === 'string' && patch.agentLabel.trim()) {
      space.agentLabel = patch.agentLabel.trim().slice(0, 100);
    }

    let rotatedToken = '';
    if (patch.rotateToken) {
      rotatedToken = `tlnas_${crypto.randomBytes(32).toString('hex')}`;
      space.accessTokenEnc = encryptSecret(rotatedToken);
      this.recordActivity({
        kind: 'nas-token-rotate',
        target: `${space.nodeName} / ${space.agentLabel}`,
        status: 'ok',
        message: 'Đã xoay vòng token truy cập kho NAS riêng của Local AI.'
      });
    }
    this.save();
    return { ok: true, space, rotatedToken };
  }

  revealLocalAiSpaceToken(spaceId) {
    const space = (this.vault.nasSpaces || []).find((sp) => sp.id === spaceId);
    if (!space) throw makeNasError(`Không tìm thấy phân vùng NAS: ${spaceId}`, 'NAS_SPACE_NOT_FOUND', 404);
    const token = decryptSecret(space.accessTokenEnc);
    const port = this.getConfig ? (this.getConfig().httpPort || 48788) : 48788;
    return {
      ok: true,
      spaceId: space.id,
      token,
      apiBaseUrl: `http://127.0.0.1:${port}/api/nas-ai`,
      rootRelPath: space.rootRelPath,
      scope: normalizeSpaceScope(space.scope)
    };
  }

  async deleteLocalAiSpace(spaceId, { deleteRemote = false } = {}) {
    const space = (this.vault.nasSpaces || []).find((sp) => sp.id === spaceId);
    if (!space) throw makeNasError(`Không tìm thấy phân vùng NAS: ${spaceId}`, 'NAS_SPACE_NOT_FOUND', 404);
    if (deleteRemote) {
      const drive = this.vault.drives.find((d) => d.id === space.driveId && d.kind === 'nas-webdav');
      if (drive && space.rootRelPath) {
        await webdavDelete(this.getNasDriveConfig(drive), space.rootRelPath).catch(() => {});
      }
    }
    this.vault.nasSpaces = (this.vault.nasSpaces || []).filter((sp) => sp.id !== spaceId);
    this.save();
    return { ok: true, deletedId: spaceId };
  }

  resolveSpaceByToken(rawToken) {
    const candidate = String(rawToken || '').trim();
    if (!candidate) return null;
    const candBuf = Buffer.from(candidate, 'utf8');

    for (const space of this.vault.nasSpaces || []) {
      if (!space.accessTokenEnc) continue;
      const actual = decryptSecret(space.accessTokenEnc);
      if (!actual) continue;
      const actualBuf = Buffer.from(actual, 'utf8');
      if (candBuf.length !== actualBuf.length) continue;
      if (!crypto.timingSafeEqual(candBuf, actualBuf)) continue;

      if (space.enabled === false) return null;
      const drive = this.vault.drives.find((d) => d.id === space.driveId && d.kind === 'nas-webdav');
      if (!drive || drive.enabled === false || drive.allowAiReadWrite === false) return null;
      return { space, drive };
    }
    return null;
  }

  async executeScopedAiNasOp(spaceOrToken, op, params = {}) {
    let ctx = null;
    if (typeof spaceOrToken === 'string') {
      ctx = this.resolveSpaceByToken(spaceOrToken);
      if (!ctx) throw makeNasError('Token NAS không hợp lệ hoặc đã bị thu hồi.', 'NAS_UNAUTHORIZED', 401);
    } else if (spaceOrToken && spaceOrToken.space) {
      const drive =
        spaceOrToken.drive ||
        this.vault.drives.find((d) => d.id === spaceOrToken.space.driveId && d.kind === 'nas-webdav');
      ctx = { space: spaceOrToken.space, drive };
    } else if (spaceOrToken && spaceOrToken.id && spaceOrToken.rootRelPath) {
      const drive = this.vault.drives.find((d) => d.id === spaceOrToken.driveId && d.kind === 'nas-webdav');
      ctx = { space: spaceOrToken, drive };
    }
    if (!ctx || !ctx.space || !ctx.drive) {
      throw makeNasError('Không xác định được phân vùng NAS hợp lệ.', 'NAS_UNAUTHORIZED', 401);
    }

    const { space, drive } = ctx;
    const operation = String(op || 'info').toLowerCase();
    const area = String(params.area || 'private').toLowerCase() === 'shared' ? 'shared' : 'private';
    const rawRel = params.path !== undefined ? params.path : params.relPath || '';
    const isWriteOp = ['write', 'append', 'mkdir', 'delete'].includes(operation);

    if (operation === 'info') {
      return {
        ok: true,
        spaceId: space.id,
        nodeId: space.nodeId,
        nodeName: space.nodeName,
        agentKey: space.agentKey,
        agentLabel: space.agentLabel,
        rootRelPath: space.rootRelPath,
        scope: normalizeSpaceScope(space.scope),
        quotaMb: Number(space.quotaMb) || 0,
        stats: space.stats || {}
      };
    }

    const resolved = resolveScopedNasPath({
      space,
      drive,
      area,
      relPath: rawRel,
      write: isWriteOp
    });
    const nasCfg = this.getNasDriveConfig(drive);
    space.stats = space.stats || { reads: 0, writes: 0, bytesWritten: 0, lastAccessAt: null, lastError: null };
    drive.stats = drive.stats || { reads: 0, writes: 0, backups: 0 };

    try {
      if (operation === 'browse' || operation === 'list') {
        let entries;
        try {
          entries = await webdavList(nasCfg, resolved.fullRelPath, { baseRelPrefix: resolved.rootPrefix });
        } catch (err) {
          if (err.code === 'NAS_NOT_FOUND' && !resolved.relPath) {
            if (resolved.area === 'private') {
              await this.ensureLocalAiSpaceFoldersOnNas(space, drive);
            } else {
              await webdavEnsureDir(nasCfg, resolved.rootPrefix);
            }
            entries = await webdavList(nasCfg, resolved.fullRelPath, { baseRelPrefix: resolved.rootPrefix }).catch(() => []);
          } else {
            throw err;
          }
        }
        space.stats.reads = (space.stats.reads || 0) + 1;
        space.stats.lastAccessAt = new Date().toISOString();
        space.stats.lastError = null;
        drive.stats.reads = (drive.stats.reads || 0) + 1;
        drive.stats.lastSyncAt = space.stats.lastAccessAt;
        this.save();
        return {
          ok: true,
          spaceId: space.id,
          area: resolved.area,
          currentPath: resolved.relPath,
          entries: entries.slice(0, 300)
        };
      }

      if (operation === 'mkdir') {
        if (!resolved.relPath) throw makeNasError('Thiếu tên thư mục cần tạo.', 'NAS_INVALID_PATH', 400);
        await webdavEnsureDir(nasCfg, resolved.fullRelPath);
        space.stats.writes = (space.stats.writes || 0) + 1;
        space.stats.lastAccessAt = new Date().toISOString();
        space.stats.lastError = null;
        this.save();
        return { ok: true, spaceId: space.id, area: resolved.area, path: resolved.relPath };
      }

      if (operation === 'read') {
        if (!resolved.relPath) throw makeNasError('Thiếu đường dẫn file cần đọc.', 'NAS_INVALID_PATH', 400);
        const maxBytes = params.asBuffer ? MAX_CLOUD_UPLOAD_BYTES : MAX_CLOUD_READ_BYTES;
        const out = await webdavReadFile(nasCfg, resolved.fullRelPath, { asBuffer: Boolean(params.asBuffer), maxBytes });
        space.stats.reads = (space.stats.reads || 0) + 1;
        space.stats.lastAccessAt = new Date().toISOString();
        space.stats.lastError = null;
        drive.stats.reads = (drive.stats.reads || 0) + 1;
        drive.stats.lastSyncAt = space.stats.lastAccessAt;
        this.save();
        return { ...out, spaceId: space.id, area: resolved.area, path: resolved.relPath };
      }

      if (operation === 'write' || operation === 'append') {
        if (!resolved.relPath) throw makeNasError('Thiếu đường dẫn file cần ghi.', 'NAS_INVALID_PATH', 400);
        let buf = params.contentBase64
          ? Buffer.from(String(params.contentBase64), 'base64')
          : Buffer.from(String(params.content ?? ''), 'utf8');

        if (operation === 'append') {
          let prev = '';
          try {
            const cur = await webdavReadFile(nasCfg, resolved.fullRelPath, { asBuffer: false, maxBytes: MAX_CLOUD_READ_BYTES });
            prev = cur.content || '';
          } catch (err) {
            if (err.code !== 'NAS_NOT_FOUND') throw err;
          }
          const added = buf.toString('utf8');
          const joined = prev ? `${prev.replace(/\n$/, '')}\n${added}` : added;
          buf = Buffer.from(joined, 'utf8');
        }

        if (buf.length > MAX_CLOUD_UPLOAD_BYTES) {
          throw makeNasError(`File vượt quá giới hạn ${Math.round(MAX_CLOUD_UPLOAD_BYTES / 1024 / 1024)} MB.`, 'NAS_SIZE_LIMIT', 413);
        }
        const quotaBytes = (Number(space.quotaMb) || 0) * 1024 * 1024;
        if (quotaBytes > 0 && (space.stats.bytesWritten || 0) + buf.length > quotaBytes) {
          throw makeNasError(`Phân vùng NAS đã vượt hạn mức ${space.quotaMb} MB.`, 'NAS_QUOTA_EXCEEDED', 413);
        }

        await webdavWriteFile(nasCfg, resolved.fullRelPath, buf, {
          mimeType: params.mimeType || 'text/plain; charset=utf-8'
        });
        space.stats.writes = (space.stats.writes || 0) + 1;
        space.stats.bytesWritten = (space.stats.bytesWritten || 0) + buf.length;
        space.stats.lastAccessAt = new Date().toISOString();
        space.stats.lastError = null;
        drive.stats.writes = (drive.stats.writes || 0) + 1;
        drive.stats.lastSyncAt = space.stats.lastAccessAt;
        this.save();
        return {
          ok: true,
          spaceId: space.id,
          area: resolved.area,
          path: resolved.relPath,
          size: buf.length,
          op: operation
        };
      }

      if (operation === 'delete') {
        if (!resolved.relPath) {
          throw makeNasError('Không thể xóa thư mục gốc phân vùng của Local AI.', 'NAS_SANDBOX_VIOLATION', 403);
        }
        const out = await webdavDelete(nasCfg, resolved.fullRelPath);
        space.stats.writes = (space.stats.writes || 0) + 1;
        space.stats.lastAccessAt = new Date().toISOString();
        space.stats.lastError = null;
        this.save();
        return { ...out, spaceId: space.id, area: resolved.area, path: resolved.relPath };
      }

      throw makeNasError(`Không hỗ trợ thao tác NAS: ${operation}`, 'NAS_INVALID_OP', 400);
    } catch (err) {
      space.stats.lastError = err.message;
      this.save();
      throw err;
    }
  }

  exportSwarmNasSyncPayload(peerToken, { lanIp = '', publicUrl = '' } = {}) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const port = Number(cfg.httpPort) || 48788;
    const nasDrives = this.vault.drives
      .filter((d) => {
        if (d.kind !== 'nas-webdav' || d.enabled === false || d.syncToSwarm === false || !d.webdavUrl) return false;
        if (d.localHostShareId) {
          const share = (this.vault.nasHostShares || []).find((s) => s.id === d.localHostShareId);
          if (share && share.enabled === false) return false;
        }
        return true;
      })
      .map((d) => {
        const hostShare = d.localHostShareId
          ? (this.vault.nasHostShares || []).find((s) => s.id === d.localHostShareId)
          : null;
        let webdavUrl = d.webdavUrl;
        if (hostShare && lanIp) {
          webdavUrl = `http://${lanIp}:${port}/dav/${encodeURIComponent(hostShare.slug)}`;
        } else if (hostShare && publicUrl) {
          webdavUrl = `${String(publicUrl).replace(/\/+$/, '')}/dav/${encodeURIComponent(hostShare.slug)}`;
        }
        const plainPass = decryptSecret(hostShare?.passwordEnc || d.passwordEnc || '');
        return {
          syncId: d.syncId || d.id,
          provider: d.provider || 'webdav',
          name: d.name,
          webdavUrl,
          webdavBasePath: d.webdavBasePath || '',
          username: hostShare?.username || d.username || '',
          passwordPeerEnc: plainPass ? encryptForPeer(plainPass, peerToken) : '',
          allowInsecureTls: Boolean(d.allowInsecureTls),
          aiFolder: d.aiFolder || DEFAULT_AI_FOLDER,
          backupFolder: d.backupFolder || DEFAULT_BACKUP_FOLDER,
          defaultSpaceScope: normalizeSpaceScope(d.defaultSpaceScope || 'private'),
          autoProvisionSpaces: d.autoProvisionSpaces !== false,
          allowAiReadWrite: d.allowAiReadWrite !== false,
          useForBackup: d.useForBackup !== false,
          enabled: d.enabled !== false
        };
      });

    return {
      version: 1,
      fromNodeId: cfg.nodeId || '',
      fromNodeName: cfg.nodeName || os.hostname(),
      syncedAt: new Date().toISOString(),
      drives: nasDrives
    };
  }

  applySwarmNasSyncPayload(payload = {}, { peerToken = '', fromNodeId = '', fromNodeName = '' } = {}) {
    const incoming = Array.isArray(payload.drives) ? payload.drives : [];
    const applied = [];
    const sourceNodeId = String(fromNodeId || payload.fromNodeId || '').trim();
    const incomingSyncIds = new Set();

    for (const item of incoming) {
      if (!item?.webdavUrl) continue;
      let cleanUrl;
      let cleanBase;
      try {
        cleanUrl = normalizeWebdavUrl(item.webdavUrl);
        cleanBase = normalizeWebdavBasePath(item.webdavBasePath || '');
      } catch {
        continue;
      }
      if (item.syncId) incomingSyncIds.add(String(item.syncId));

      const plainPass = item.passwordPeerEnc && peerToken ? decryptFromPeer(item.passwordPeerEnc, peerToken) : '';
      const existing = this.vault.drives.find(
        (d) =>
          d.kind === 'nas-webdav' &&
          ((item.syncId && d.syncId === item.syncId) ||
            (d.webdavUrl === cleanUrl && (d.webdavBasePath || '') === cleanBase))
      );

      const saved = this.upsertNasDrive({
        id: existing?.id,
        syncId: item.syncId || existing?.syncId,
        provider: item.provider || 'webdav',
        name: item.name,
        webdavUrl: cleanUrl,
        webdavBasePath: cleanBase,
        username: item.username || '',
        password: plainPass || undefined,
        allowInsecureTls: Boolean(item.allowInsecureTls),
        aiFolder: item.aiFolder || DEFAULT_AI_FOLDER,
        backupFolder: item.backupFolder || DEFAULT_BACKUP_FOLDER,
        defaultSpaceScope: item.defaultSpaceScope || 'private',
        autoProvisionSpaces: item.autoProvisionSpaces !== false,
        syncToSwarm: true,
        allowAiReadWrite: item.allowAiReadWrite !== false,
        useForBackup: item.useForBackup !== false,
        enabled: item.enabled !== false,
        syncedFromNodeId: sourceNodeId,
        syncedFromNodeName: fromNodeName || payload.fromNodeName || '',
        syncedAt: payload.syncedAt || new Date().toISOString()
      });
      if (saved?.syncId) incomingSyncIds.add(String(saved.syncId));
      applied.push(saved);
    }

    let prunedCount = 0;
    if (sourceNodeId && payload.pruneMissing !== false) {
      const before = this.vault.drives.length;
      this.vault.drives = this.vault.drives.filter((d) => {
        if (d.kind === 'nas-webdav' && d.syncedFromNodeId === sourceNodeId && !d.localHostShareId) {
          return incomingSyncIds.has(String(d.syncId || ''));
        }
        return true;
      });
      prunedCount = before - this.vault.drives.length;
      if (prunedCount > 0) this.save();
    }

    return { ok: true, appliedCount: applied.length, prunedCount, drives: applied };
  }

  // =========================================================
  // Resumable Internet Chunked Upload & Folder Auto-Hydration for AI
  // =========================================================
  _getActiveNasDrive(driveId = '') {
    const drives = this.vault.drives || [];
    if (driveId) {
      const d = drives.find((x) => x.id === driveId && x.kind === 'nas-webdav');
      if (!d) throw makeNasError(`Không tìm thấy ổ NAS: ${driveId}`, 'NAS_NOT_FOUND', 404);
      if (d.enabled === false) throw makeNasError(`Ổ NAS "${d.name}" đang tạm tắt.`, 'NAS_DRIVE_DISABLED', 403);
      return d;
    }
    const d = drives.find((x) => x.kind === 'nas-webdav' && x.enabled !== false && x.webdavUrl);
    if (!d) throw makeNasError('Chưa có ổ NAS WebDAV nào đang hoạt động.', 'NAS_NOT_FOUND', 404);
    return d;
  }

  _pruneStaleNasUploadSessions() {
    const cutoff = Date.now() - 12 * 3600 * 1000;
    for (const [id, sess] of this.nasUploadSessions.entries()) {
      if ((sess.updatedAt || sess.createdAt || 0) < cutoff) {
        this.nasUploadSessions.delete(id);
        if (sess.stageDir) {
          try { fs.rmSync(sess.stageDir, { recursive: true, force: true }); } catch {}
        }
      }
    }
  }

  initNasChunkUpload({
    driveId = '',
    folderName = '',
    relFilePath = '',
    fileName = 'file.bin',
    totalSize = 0,
    totalChunks = 1,
    chunkSize = DEFAULT_NAS_CHUNK_SIZE,
    mimeType = 'application/octet-stream'
  } = {}) {
    this._pruneStaleNasUploadSessions();
    const drive = this._getActiveNasDrive(driveId);
    const cleanFolder = sanitizeNasSlug(folderName || `drop-${Date.now()}`, `drop-${Date.now()}`);
    const cleanRelFile = sanitizeNasRelPath(relFilePath || fileName, { rejectTraversal: true });
    if (!cleanRelFile) throw makeNasError('Thiếu tên file hoặc đường dẫn tương đối.', 'NAS_INVALID_PATH', 400);

    const aiFolder = sanitizeNasRelPath(drive.aiFolder || DEFAULT_AI_FOLDER) || DEFAULT_AI_FOLDER;
    const targetNasPath = `${aiFolder}/drops/${cleanFolder}/${cleanRelFile}`;
    const safeChunkSize = Math.max(256 * 1024, Math.min(32 * 1024 * 1024, Number(chunkSize) || DEFAULT_NAS_CHUNK_SIZE));
    const safeTotalSize = Math.max(0, Number(totalSize) || 0);
    const safeTotalChunks = safeTotalSize === 0 ? 1 : Math.max(1, Number(totalChunks) || Math.ceil(safeTotalSize / safeChunkSize));

    const uploadId = `nup-${crypto.randomBytes(6).toString('hex')}`;
    const stageDir = path.join(NAS_UPLOADS_DIR, uploadId);
    const partPath = path.join(stageDir, 'part.bin');
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(partPath, Buffer.alloc(0));

    const session = {
      uploadId,
      driveId: drive.id,
      driveName: drive.name,
      folderName: cleanFolder,
      relFilePath: cleanRelFile,
      targetNasPath,
      mimeType: String(mimeType || 'application/octet-stream'),
      totalSize: safeTotalSize,
      totalChunks: safeTotalChunks,
      chunkSize: safeChunkSize,
      receivedChunks: new Set(),
      receivedBytes: 0,
      stageDir,
      partPath,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    this.nasUploadSessions.set(uploadId, session);

    return {
      ok: true,
      uploadId,
      driveId: drive.id,
      folderName: cleanFolder,
      relFilePath: cleanRelFile,
      targetNasPath,
      chunkSize: safeChunkSize,
      totalChunks: safeTotalChunks
    };
  }

  async writeNasUploadChunk(uploadId, chunkIndexRaw, readableStream, { maxChunkBytes = 40 * 1024 * 1024 } = {}) {
    const session = this.nasUploadSessions.get(String(uploadId || '').trim());
    if (!session) throw makeNasError('Phiên upload NAS không tồn tại hoặc đã hết hạn.', 'NAS_UPLOAD_NOT_FOUND', 404);

    const chunkIndex = Number(chunkIndexRaw);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      throw makeNasError(`Chỉ số chunk không hợp lệ: ${chunkIndexRaw}`, 'NAS_INVALID_CHUNK', 400);
    }

    const baseOffset = chunkIndex * session.chunkSize;
    let writtenInChunk = 0;
    const fh = await fs.promises.open(session.partPath, 'r+');
    try {
      for await (const rawChunk of readableStream) {
        const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        if (writtenInChunk + buf.length > maxChunkBytes) {
          throw makeNasError(`Chunk vượt quá giới hạn ${Math.round(maxChunkBytes / 1024 / 1024)} MB.`, 'NAS_SIZE_LIMIT', 413);
        }
        if (buf.length > 0) {
          await fh.write(buf, 0, buf.length, baseOffset + writtenInChunk);
          writtenInChunk += buf.length;
        }
      }
    } finally {
      await fh.close();
    }

    if (!session.receivedChunks.has(chunkIndex)) {
      session.receivedChunks.add(chunkIndex);
      session.receivedBytes += writtenInChunk;
    }
    session.updatedAt = Date.now();

    return {
      ok: true,
      uploadId: session.uploadId,
      chunkIndex,
      chunkBytes: writtenInChunk,
      receivedChunksCount: session.receivedChunks.size,
      totalChunks: session.totalChunks,
      receivedBytes: session.receivedBytes
    };
  }

  async completeNasChunkUpload(uploadId) {
    const id = String(uploadId || '').trim();
    const session = this.nasUploadSessions.get(id);
    if (!session) throw makeNasError('Phiên upload NAS không tồn tại hoặc đã hoàn tất.', 'NAS_UPLOAD_NOT_FOUND', 404);

    const drive = this._getActiveNasDrive(session.driveId);
    const nasCfg = this.getNasDriveConfig(drive);

    if (!fs.existsSync(session.partPath)) {
      throw makeNasError('Không tìm thấy file staging trên máy chủ.', 'NAS_IO_ERROR', 500);
    }

    const statSize = fs.statSync(session.partPath).size;
    await webdavWriteStream(nasCfg, session.targetNasPath, session.partPath, {
      mimeType: session.mimeType
    });

    this.nasUploadSessions.delete(id);
    try { fs.rmSync(session.stageDir, { recursive: true, force: true }); } catch {}

    // Record / update Drop Folder metadata
    if (!Array.isArray(this.vault.nasDropFolders)) this.vault.nasDropFolders = [];
    const aiFolder = sanitizeNasRelPath(drive.aiFolder || DEFAULT_AI_FOLDER) || DEFAULT_AI_FOLDER;
    const folderNasPath = `${aiFolder}/drops/${session.folderName}`;
    let meta = this.vault.nasDropFolders.find((f) => f.driveId === drive.id && f.folderName === session.folderName);
    if (!meta) {
      meta = {
        folderName: session.folderName,
        driveId: drive.id,
        driveName: drive.name,
        nasPath: folderNasPath,
        fileCount: 0,
        totalBytes: 0,
        lastUploadAt: new Date().toISOString()
      };
      this.vault.nasDropFolders.unshift(meta);
    }
    meta.fileCount = (meta.fileCount || 0) + 1;
    meta.totalBytes = (meta.totalBytes || 0) + statSize;
    meta.lastUploadAt = new Date().toISOString();
    this.vault.nasDropFolders = this.vault.nasDropFolders.slice(0, 60);

    drive.stats = drive.stats || { reads: 0, writes: 0, backups: 0 };
    drive.stats.writes = (drive.stats.writes || 0) + 1;
    drive.stats.lastSyncAt = new Date().toISOString();
    this._nasDropsCache.delete(drive.id);
    this.save();

    this.recordActivity({
      kind: 'nas-drop-upload',
      target: `${session.folderName}/${session.relFilePath}`,
      status: 'ok',
      message: `Đã đẩy file (${(statSize / (1024 * 1024)).toFixed(2)} MB) lên NAS: ${session.targetNasPath}`
    });

    return {
      ok: true,
      driveId: drive.id,
      folderName: session.folderName,
      relFilePath: session.relFilePath,
      nasPath: session.targetNasPath,
      folderNasPath,
      size: statSize,
      promptExample: `Làm việc với folder ${session.folderName} trên NAS: `
    };
  }

  abortNasChunkUpload(uploadId) {
    const id = String(uploadId || '').trim();
    const session = this.nasUploadSessions.get(id);
    if (session) {
      this.nasUploadSessions.delete(id);
      try { fs.rmSync(session.stageDir, { recursive: true, force: true }); } catch {}
    }
    return { ok: true, aborted: Boolean(session) };
  }

  async listNasDropFolders({ driveId = '', force = false } = {}) {
    const activeDrives = (this.vault.drives || []).filter(
      (d) => d.kind === 'nas-webdav' && d.enabled !== false && d.webdavUrl && (!driveId || d.id === driveId)
    );
    if (activeDrives.length === 0) {
      return { ok: true, hasNas: false, folders: [] };
    }
    const drive = activeDrives[0];
    const cached = this._nasDropsCache.get(drive.id);
    if (!force && cached && Date.now() - cached.at < 20000) {
      return cached.data;
    }

    const aiFolder = sanitizeNasRelPath(drive.aiFolder || DEFAULT_AI_FOLDER) || DEFAULT_AI_FOLDER;
    const dropsRoot = `${aiFolder}/drops`;
    const cfg = this.getNasDriveConfig(drive);
    let remoteDirs = [];
    try {
      const entries = await webdavList(cfg, dropsRoot, { baseRelPrefix: dropsRoot });
      remoteDirs = entries.filter((e) => e.isDirectory);
    } catch (err) {
      if (err.code !== 'NAS_NOT_FOUND') {
        // Return cached/vault metadata even if NAS is momentarily unreachable
        const fallback = (this.vault.nasDropFolders || [])
          .filter((f) => f.driveId === drive.id)
          .map((f) => ({
            name: f.folderName,
            nasPath: f.nasPath,
            driveId: drive.id,
            driveName: drive.name,
            fileCount: f.fileCount || 0,
            totalBytes: f.totalBytes || 0,
            lastUploadAt: f.lastUploadAt || '',
            offlineFallback: true
          }));
        return { ok: true, hasNas: true, driveId: drive.id, driveName: drive.name, dropsRoot, folders: fallback, warning: err.message };
      }
    }

    const vaultMetaByName = new Map(
      (this.vault.nasDropFolders || [])
        .filter((f) => f.driveId === drive.id)
        .map((f) => [f.folderName.toLowerCase(), f])
    );

    const folders = remoteDirs.map((dir) => {
      const meta = vaultMetaByName.get(dir.name.toLowerCase());
      return {
        name: dir.name,
        nasPath: `${dropsRoot}/${dir.name}`,
        driveId: drive.id,
        driveName: drive.name,
        modifiedAt: dir.modifiedAt || meta?.lastUploadAt || '',
        fileCount: meta?.fileCount || 0,
        totalBytes: meta?.totalBytes || 0,
        lastUploadAt: meta?.lastUploadAt || dir.modifiedAt || ''
      };
    });

    const out = { ok: true, hasNas: true, driveId: drive.id, driveName: drive.name, dropsRoot, folders };
    this._nasDropsCache.set(drive.id, { at: Date.now(), data: out });
    return out;
  }

  async deleteNasDropFolder(folderName, { driveId = '' } = {}) {
    const drive = this._getActiveNasDrive(driveId);
    const cleanName = sanitizeNasRelPath(folderName, { rejectTraversal: true });
    if (!cleanName || cleanName.includes('/')) {
      throw makeNasError('Tên Drop Folder không hợp lệ.', 'NAS_INVALID_PATH', 400);
    }
    const aiFolder = sanitizeNasRelPath(drive.aiFolder || DEFAULT_AI_FOLDER) || DEFAULT_AI_FOLDER;
    const fullPath = `${aiFolder}/drops/${cleanName}`;
    await webdavDelete(this.getNasDriveConfig(drive), fullPath);
    this.vault.nasDropFolders = (this.vault.nasDropFolders || []).filter(
      (f) => !(f.driveId === drive.id && f.folderName.toLowerCase() === cleanName.toLowerCase())
    );
    this._nasDropsCache.delete(drive.id);
    this.save();
    return { ok: true, deleted: fullPath };
  }

  async resolveNasFolderFromPrompt(instruction = '', { explicitFolder = '', driveId = '' } = {}) {
    const activeDrives = (this.vault.drives || []).filter(
      (d) => d.kind === 'nas-webdav' && d.enabled !== false && d.allowAiReadWrite !== false && d.webdavUrl && (!driveId || d.id === driveId)
    );
    if (activeDrives.length === 0) return null;

    const drive = activeDrives[0];
    const cfg = this.getNasDriveConfig(drive);
    const aiFolder = sanitizeNasRelPath(drive.aiFolder || DEFAULT_AI_FOLDER) || DEFAULT_AI_FOLDER;

    const candidates = [];
    const seen = new Set();
    const addCand = (raw) => {
      const c = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
      if (!c) return;
      try {
        const clean = sanitizeNasRelPath(c, { rejectTraversal: true });
        if (!clean || seen.has(clean.toLowerCase())) return;
        seen.add(clean.toLowerCase());
        candidates.push(clean);
      } catch {}
    };

    if (explicitFolder) addCand(explicitFolder);
    for (const c of extractNasFolderCandidatesFromText(instruction)) addCand(c);

    // Also match against known drop folder names if mentioned anywhere in prompt
    const dropsInfo = await this.listNasDropFolders({ driveId: drive.id }).catch(() => ({ folders: [] }));
    const dropFolders = dropsInfo?.folders || [];
    const lowerInstr = String(instruction || '').toLowerCase();
    for (const df of dropFolders) {
      if (df.name && df.name.length >= 3 && lowerInstr.includes(df.name.toLowerCase())) {
        addCand(df.name);
      }
    }

    if (candidates.length === 0) return null;

    for (const cand of candidates) {
      const exactDropMatch = dropFolders.find((df) => df.name.toLowerCase() === cand.toLowerCase());
      const probePaths = [];
      if (exactDropMatch) probePaths.push(exactDropMatch.nasPath);
      probePaths.push(`${aiFolder}/drops/${cand}`);
      probePaths.push(`${aiFolder}/shared/${cand}`);
      probePaths.push(`${aiFolder}/${cand}`);
      probePaths.push(cand);

      const tried = new Set();
      for (const nasPath of probePaths) {
        if (tried.has(nasPath)) continue;
        tried.add(nasPath);
        try {
          const entries = await webdavList(cfg, nasPath, { baseRelPrefix: nasPath });
          return {
            ok: true,
            drive,
            folderName: cand.split('/').pop() || cand,
            nasFolderPath: nasPath,
            entries
          };
        } catch {
          // continue probing next candidate path
        }
      }
    }

    return null;
  }

  async hydrateNasFolderForAiTask({
    drive,
    folderName,
    nasFolderPath,
    jobId = '',
    maxTextFiles = 24,
    maxTextTotalBytes = 180 * 1024,
    maxSingleTextBytes = 512 * 1024,
    maxBinaryDownloadBytes = 512 * 1024 * 1024
  } = {}) {
    const nasDrive = typeof drive === 'string' ? this._getActiveNasDrive(drive) : drive;
    const cfg = this.getNasDriveConfig(nasDrive);
    const items = await webdavListRecursive(cfg, nasFolderPath, { maxDepth: 4, maxFiles: 150 });

    const safeJob = sanitizeNasSlug(jobId || `task-${Date.now()}`, 'task');
    const safeFolder = sanitizeNasSlug(folderName || 'nas-folder', 'nas-folder');
    const localDir = path.join(NAS_WORK_DIR, safeJob, safeFolder);
    fs.mkdirSync(localDir, { recursive: true });

    const tree = [];
    const filesContext = [];
    const manifest = [];
    const skippedLargeFiles = [];
    let totalBytes = 0;
    let totalTextBytes = 0;
    let downloadedCount = 0;

    for (const item of items) {
      if (item.isDirectory) {
        tree.push(`${item.relPath}/`);
        fs.mkdirSync(path.join(localDir, ...item.relPath.split('/')), { recursive: true });
        continue;
      }
      tree.push(item.relPath);
      totalBytes += item.size;
      const localPath = path.join(localDir, ...item.relPath.split('/'));

      if (item.size > maxBinaryDownloadBytes) {
        skippedLargeFiles.push({ relPath: item.relPath, size: item.size });
        manifest.push({
          relPath: item.relPath,
          size: item.size,
          downloaded: false,
          reason: `File > ${Math.round(maxBinaryDownloadBytes / 1024 / 1024)} MB (truy cập trực tiếp trên NAS: ${item.fullRelPath})`
        });
        continue;
      }

      try {
        await webdavDownloadToFile(cfg, item.fullRelPath, localPath, { maxBytes: maxBinaryDownloadBytes });
        downloadedCount += 1;
        let loadedAsText = false;
        if (
          TEXT_EXT_RE.test(item.name) &&
          item.size <= maxSingleTextBytes &&
          filesContext.length < maxTextFiles &&
          totalTextBytes < maxTextTotalBytes
        ) {
          const buf = fs.readFileSync(localPath);
          if (!buf.subarray(0, 2048).includes(0)) {
            const sliceMax = Math.min(buf.length, maxTextTotalBytes - totalTextBytes);
            const content = buf.subarray(0, sliceMax).toString('utf8');
            filesContext.push({ path: item.relPath, content });
            totalTextBytes += sliceMax;
            loadedAsText = true;
          }
        }
        manifest.push({
          relPath: item.relPath,
          size: item.size,
          downloaded: true,
          localPath,
          loadedAsText
        });
      } catch (err) {
        manifest.push({
          relPath: item.relPath,
          size: item.size,
          downloaded: false,
          reason: err.message
        });
      }
    }

    nasDrive.stats = nasDrive.stats || { reads: 0, writes: 0, backups: 0 };
    nasDrive.stats.reads = (nasDrive.stats.reads || 0) + 1;
    nasDrive.stats.lastSyncAt = new Date().toISOString();
    this.save();

    return {
      ok: true,
      driveId: nasDrive.id,
      driveName: nasDrive.name,
      folderName,
      nasFolderPath,
      localDir,
      tree,
      filesContext,
      manifest,
      totalFiles: manifest.length,
      totalBytes,
      downloadedCount,
      skippedLargeFiles
    };
  }

  async uploadNasTaskOutputs({ driveId = '', nasFolderPath = '', patches = [], localOutputDir = '', space = null } = {}) {
    const drive = this._getActiveNasDrive(driveId);
    const cfg = this.getNasDriveConfig(drive);
    const cleanRoot = sanitizeNasRelPath(nasFolderPath, { rejectTraversal: true });
    if (!cleanRoot) throw makeNasError('Thiếu đường dẫn nasFolderPath.', 'NAS_INVALID_PATH', 400);

    const nasOutputRoot = `${cleanRoot}/_ai-output`;
    const uploadedFiles = [];

    for (const p of patches || []) {
      if (!p?.path || typeof p.content !== 'string') continue;
      let cleanRel;
      try {
        cleanRel = sanitizeNasRelPath(p.path, { rejectTraversal: true });
      } catch {
        continue;
      }
      if (!cleanRel) continue;
      const targetPath = `${nasOutputRoot}/${cleanRel}`;
      await webdavWriteFile(cfg, targetPath, p.content, { mimeType: 'text/plain; charset=utf-8' });
      uploadedFiles.push(cleanRel);
    }

    if (localOutputDir && fs.existsSync(localOutputDir)) {
      const walkLocal = async (dir, relBase = '') => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            await walkLocal(full, rel);
          } else if (!uploadedFiles.includes(rel)) {
            await webdavWriteStream(cfg, `${nasOutputRoot}/${rel}`, full);
            uploadedFiles.push(rel);
          }
        }
      };
      await walkLocal(localOutputDir);
    }

    if (space && space.enabled !== false && patches?.length > 0) {
      const folderSlug = sanitizeNasSlug(cleanRoot.split('/').pop() || 'task', 'task');
      for (const p of patches.slice(0, 10)) {
        if (!p?.path || typeof p.content !== 'string') continue;
        try {
          await this.executeScopedAiNasOp({ space, drive }, 'write', {
            area: 'private',
            path: `outputs/${folderSlug}/${p.path}`,
            content: p.content
          });
        } catch {}
      }
    }

    return { ok: true, nasOutputPath: nasOutputRoot, uploadedFiles };
  }

  async syncLocalFileWithDrive({ direction = 'upload', driveId, localPath, remotePath, caller = 'user' }) {
    const absLocal = path.resolve(String(localPath || '').trim());
    const cleanRemote = sanitizeRelPath(remotePath || path.basename(absLocal));
    if (!cleanRemote) throw new Error('Thiếu đường dẫn file trên Cloud.');

    if (direction === 'download') {
      const dl = await this.readDriveFile(driveId, { relPath: cleanRemote }, { caller, asBuffer: true });
      fs.mkdirSync(path.dirname(absLocal), { recursive: true });
      fs.writeFileSync(absLocal, dl.buffer);
      this.recordActivity({ kind: 'cloud-sync', target: cleanRemote, status: 'ok', message: `Tải từ Cloud về ${absLocal} (${dl.size} bytes)` });
      return { ok: true, direction: 'download', localPath: absLocal, remotePath: cleanRemote, size: dl.size };
    }

    if (!fs.existsSync(absLocal) || !fs.statSync(absLocal).isFile()) {
      throw new Error(`File cục bộ không tồn tại: ${absLocal}`);
    }
    const buf = fs.readFileSync(absLocal);
    const up = await this.writeDriveFile(
      driveId,
      { relPath: cleanRemote, contentBase64: buf.toString('base64') },
      { caller }
    );
    this.recordActivity({ kind: 'cloud-sync', target: cleanRemote, status: 'ok', message: `Đẩy ${path.basename(absLocal)} lên Cloud (${buf.length} bytes)` });
    return { ok: true, direction: 'upload', localPath: absLocal, remotePath: cleanRemote, ...up };
  }

  // =========================================================
  // Encrypted Device Backup & 1-Click Disaster Recovery
  // =========================================================
  updateBackupPolicy(patch = {}) {
    const p = this.vault.backupPolicy;
    if (typeof patch.enabled === 'boolean') p.enabled = patch.enabled;
    if (patch.intervalHours) p.intervalHours = Math.max(1, Math.min(720, Number(patch.intervalHours) || 24));
    if (patch.maxKeep) p.maxKeep = Math.max(2, Math.min(50, Number(patch.maxKeep) || 10));
    if (typeof patch.includeConfig === 'boolean') p.includeConfig = patch.includeConfig;
    if (typeof patch.includeAiVault === 'boolean') p.includeAiVault = patch.includeAiVault;
    if (typeof patch.includeCloudVault === 'boolean') p.includeCloudVault = patch.includeCloudVault;
    if (typeof patch.includeWatchdog === 'boolean') p.includeWatchdog = patch.includeWatchdog;
    if (typeof patch.includeNotes === 'boolean') p.includeNotes = patch.includeNotes;
    if (typeof patch.passphrase === 'string') {
      p.passphraseEnc = patch.passphrase.trim() ? encryptSecret(patch.passphrase.trim()) : '';
    }
    this.save();
    return this.vault.backupPolicy;
  }

  async createDeviceBackup({
    note = '',
    trigger = 'manual',
    driveIds = null,
    passphrase = '',
    includeConfig = null,
    includeAiVault = null,
    includeCloudVault = null,
    includeWatchdog = null,
    includeNotes = null
  } = {}) {
    ensureDataDir();
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    const cfg = this.getConfig ? this.getConfig() : {};
    const pol = this.vault.backupPolicy;

    const opts = {
      config: includeConfig !== null ? Boolean(includeConfig) : pol.includeConfig !== false,
      aiVault: includeAiVault !== null ? Boolean(includeAiVault) : pol.includeAiVault !== false,
      cloudVault: includeCloudVault !== null ? Boolean(includeCloudVault) : pol.includeCloudVault !== false,
      watchdog: includeWatchdog !== null ? Boolean(includeWatchdog) : pol.includeWatchdog !== false,
      notes: includeNotes !== null ? Boolean(includeNotes) : pol.includeNotes !== false
    };

    const filesMap = {};
    const components = [];
    const readIfExists = (key, filePath, label) => {
      if (fs.existsSync(filePath)) {
        try {
          filesMap[key] = fs.readFileSync(filePath, 'utf8');
          components.push(label);
        } catch {}
      }
    };

    if (opts.config) {
      readIfExists('tunlink.config.json', CONFIG_PATH, 'config');
      readIfExists('trusted.devices.json', path.join(DATA_DIR, 'trusted.devices.json'), 'trusted-devices');
    }
    if (opts.aiVault) {
      readIfExists('ai-pool.vault.json', path.join(DATA_DIR, 'ai-pool.vault.json'), 'ai-pool');
      readIfExists('ai-pool.key', path.join(DATA_DIR, 'ai-pool.key'), 'ai-pool-key');
    }
    if (opts.cloudVault) {
      readIfExists('cloud-hub.vault.json', VAULT_PATH, 'cloud-hub');
      readIfExists('cloud-hub.key', VAULT_KEY_PATH, 'cloud-hub-key');
    }
    if (opts.watchdog) {
      readIfExists('watchdog.state.json', path.join(DATA_DIR, 'watchdog.state.json'), 'watchdog');
    }
    if (opts.notes) {
      readIfExists('notes.history.json', path.join(DATA_DIR, 'notes.history.json'), 'notes');
      readIfExists('worklog.entries.json', path.join(DATA_DIR, 'worklog.entries.json'), 'worklog');
    }

    const nodeProfile = this.getNodeProfile ? await this.getNodeProfile().catch(() => null) : null;
    const createdAt = new Date().toISOString();
    const safeNode = String(cfg.nodeName || os.hostname() || 'node').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40);
    const stamp = createdAt.replace(/[:.]/g, '-').slice(0, 19);
    const id = `bak-${crypto.randomBytes(4).toString('hex')}`;
    const fileName = `tunlink-backup-${safeNode}-${stamp}.tlbak`;

    const payloadObj = {
      createdAt,
      trigger,
      note: String(note || '').trim().slice(0, 200),
      device: {
        nodeId: cfg.nodeId || '',
        nodeName: cfg.nodeName || os.hostname(),
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        projectsCount: (cfg.projects || []).length,
        peersCount: Object.keys(cfg.trustedPeers || {}).length,
        macs: nodeProfile?.macs || [],
        tailscaleIp: nodeProfile?.tailscale?.selfIp || '',
        rustdeskId: cfg.rustdesk?.id || '',
        crossdeskId: cfg.crossdesk?.id || ''
      },
      files: filesMap
    };

    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payloadObj), 'utf8'));
    const usePass = String(passphrase || '').trim() || decryptSecret(pol.passphraseEnc);
    let envelope;

    if (usePass) {
      const salt = crypto.randomBytes(16);
      const key = crypto.scryptSync(usePass, salt, 32);
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(compressed), cipher.final()]);
      const tag = cipher.getAuthTag();
      envelope = {
        format: 'tunlink-backup-v1',
        id,
        fileName,
        createdAt,
        trigger,
        note: payloadObj.note,
        nodeId: payloadObj.device.nodeId,
        nodeName: payloadObj.device.nodeName,
        platform: process.platform,
        components,
        encryption: 'passphrase-scrypt-aes256gcm',
        salt: salt.toString('hex'),
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        sha256: sha256Hex(compressed),
        payloadBase64: enc.toString('base64')
      };
    } else {
      const key = getOrCreateCloudVaultKey();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(compressed), cipher.final()]);
      const tag = cipher.getAuthTag();
      envelope = {
        format: 'tunlink-backup-v1',
        id,
        fileName,
        createdAt,
        trigger,
        note: payloadObj.note,
        nodeId: payloadObj.device.nodeId,
        nodeName: payloadObj.device.nodeName,
        platform: process.platform,
        components,
        encryption: 'local-vault-aes256gcm',
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        sha256: sha256Hex(compressed),
        payloadBase64: enc.toString('base64')
      };
    }

    const outJson = JSON.stringify(envelope, null, 2);
    const localPath = path.join(BACKUPS_DIR, fileName);
    fs.writeFileSync(localPath, outJson, { encoding: 'utf8', mode: 0o600 });

    // Upload to all enabled backup Cloud Drives!
    const targetDrives = this.vault.drives.filter((d) => {
      if (d.enabled === false) return false;
      if (Array.isArray(driveIds)) return driveIds.includes(d.id);
      return d.useForBackup !== false;
    });

    const cloudCopies = [];
    for (const d of targetDrives) {
      const remotePath = `${d.backupFolder || DEFAULT_BACKUP_FOLDER}/${safeNode}/${fileName}`;
      try {
        const up = await this.writeDriveFile(
          d.id,
          { relPath: remotePath, content: outJson, mimeType: 'application/json' },
          { caller: 'system' }
        );
        d.stats = d.stats || {};
        d.stats.backups = (d.stats.backups || 0) + 1;
        cloudCopies.push({
          driveId: d.id,
          driveName: d.name,
          kind: d.kind,
          remoteId: up.id || '',
          remotePath,
          webViewLink: up.webViewLink || '',
          ok: true,
          uploadedAt: new Date().toISOString()
        });
      } catch (err) {
        cloudCopies.push({
          driveId: d.id,
          driveName: d.name,
          kind: d.kind,
          remotePath,
          ok: false,
          error: err.message
        });
      }
    }

    const record = {
      id,
      fileName,
      createdAt,
      trigger,
      note: payloadObj.note,
      nodeId: payloadObj.device.nodeId,
      nodeName: payloadObj.device.nodeName,
      platform: process.platform,
      sizeBytes: Buffer.byteLength(outJson, 'utf8'),
      sha256: envelope.sha256,
      encryption: envelope.encryption,
      components,
      localPath,
      cloudCopies
    };

    this.vault.backups.unshift(record);
    // Prune oldest local backups beyond maxKeep
    const maxKeep = Math.max(2, Number(pol.maxKeep) || 10);
    if (this.vault.backups.length > maxKeep) {
      const removed = this.vault.backups.splice(maxKeep);
      for (const old of removed) {
        if (old.localPath && fs.existsSync(old.localPath)) {
          try { fs.unlinkSync(old.localPath); } catch {}
        }
      }
    }

    pol.lastBackupAt = createdAt;
    pol.lastBackupId = id;
    const okClouds = cloudCopies.filter((c) => c.ok).length;
    pol.lastBackupStatus = `OK (${components.length} mục, đẩy lên ${okClouds}/${cloudCopies.length} ổ Cloud)`;
    this.save();

    this.recordActivity({
      kind: 'backup-create',
      target: fileName,
      status: 'ok',
      message: `Sao lưu thiết bị ${payloadObj.device.nodeName} (${(record.sizeBytes / 1024).toFixed(1)} KB) — Cloud: ${okClouds}/${cloudCopies.length}`
    });

    // Notify channels subscribed to backup events
    await this.notifyEvent('backup', {
      title: `🛡️ TunLink Backup thành công — ${payloadObj.device.nodeName}`,
      message: `File: ${fileName} (${(record.sizeBytes / 1024).toFixed(1)} KB)\nThành phần: ${components.join(', ')}\nĐã đẩy lên ${okClouds}/${cloudCopies.length} ổ Cloud.`
    }).catch(() => {});

    return { ok: true, backup: record };
  }

  decryptBackupEnvelope(envelope, passphrase = '') {
    if (!envelope || envelope.format !== 'tunlink-backup-v1' || !envelope.payloadBase64) {
      throw new Error('File backup không đúng định dạng TunLink (.tlbak).');
    }
    const encBuf = Buffer.from(envelope.payloadBase64, 'base64');
    const iv = Buffer.from(envelope.iv, 'hex');
    const tag = Buffer.from(envelope.tag, 'hex');

    let key;
    if (envelope.encryption === 'passphrase-scrypt-aes256gcm') {
      const pass = String(passphrase || '').trim() || decryptSecret(this.vault.backupPolicy.passphraseEnc);
      if (!pass) throw new Error('Bản backup này được mã hóa bằng Mật khẩu khôi phục (Passphrase). Vui lòng nhập mật khẩu khôi phục!');
      key = crypto.scryptSync(pass, Buffer.from(envelope.salt, 'hex'), 32);
    } else {
      key = getOrCreateCloudVaultKey();
    }

    let compressed;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      compressed = Buffer.concat([decipher.update(encBuf), decipher.final()]);
    } catch {
      throw new Error('Giải mã bản backup thất bại — sai mật khẩu khôi phục hoặc khóa máy khác!');
    }

    if (envelope.sha256 && sha256Hex(compressed) !== envelope.sha256) {
      throw new Error('Kiểm tra toàn vẹn SHA-256 thất bại — file backup có thể đã bị hỏng!');
    }
    const jsonStr = zlib.gunzipSync(compressed).toString('utf8');
    return JSON.parse(jsonStr);
  }

  async loadBackupEnvelope({ backupId = '', driveId = '', remotePath = '', rawEnvelope = null }) {
    if (rawEnvelope && typeof rawEnvelope === 'object') return rawEnvelope;
    if (driveId && remotePath) {
      const dl = await this.readDriveFile(driveId, { relPath: remotePath }, { caller: 'user', asBuffer: false });
      return JSON.parse(dl.content);
    }
    const rec = this.vault.backups.find((b) => b.id === backupId);
    if (!rec) throw new Error('Không tìm thấy bản backup cần khôi phục.');
    if (rec.localPath && fs.existsSync(rec.localPath)) {
      return JSON.parse(fs.readFileSync(rec.localPath, 'utf8'));
    }
    // Fallback: pull from the first working cloud copy!
    const cloudCopy = (rec.cloudCopies || []).find((c) => c.ok && c.driveId && c.remotePath);
    if (cloudCopy) {
      const dl = await this.readDriveFile(cloudCopy.driveId, { relPath: cloudCopy.remotePath }, { caller: 'user', asBuffer: false });
      return JSON.parse(dl.content);
    }
    throw new Error('Không tìm thấy file backup cục bộ lẫn trên Cloud.');
  }

  async restoreDeviceBackup({
    backupId = '',
    driveId = '',
    remotePath = '',
    rawEnvelope = null,
    passphrase = '',
    restoreConfig = true,
    restoreAiVault = true,
    restoreCloudVault = false,
    restoreWatchdog = true,
    restoreNotes = true,
    dryRun = false
  } = {}) {
    const envelope = await this.loadBackupEnvelope({ backupId, driveId, remotePath, rawEnvelope });
    const payload = this.decryptBackupEnvelope(envelope, passphrase);
    const availableFiles = Object.keys(payload.files || {});

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        device: payload.device,
        createdAt: payload.createdAt,
        note: payload.note || '',
        availableFiles
      };
    }

    // Create a quick local safety snapshot before overwriting anything!
    const safetyDir = path.join(BACKUPS_DIR, `pre-restore-${Date.now()}`);
    fs.mkdirSync(safetyDir, { recursive: true });
    for (const f of availableFiles) {
      const dst = path.join(DATA_DIR, f);
      if (fs.existsSync(dst)) {
        try { fs.copyFileSync(dst, path.join(safetyDir, f)); } catch {}
      }
    }

    const restored = [];
    const writeFileIfSelected = (key, enabled) => {
      if (!enabled || typeof payload.files?.[key] !== 'string') return;
      const dst = path.join(DATA_DIR, key);
      atomicWriteFileSync(dst, payload.files[key], { encoding: 'utf8', mode: 0o600 });
      restored.push(key);
    };

    writeFileIfSelected('tunlink.config.json', restoreConfig);
    writeFileIfSelected('trusted.devices.json', restoreConfig);
    writeFileIfSelected('ai-pool.vault.json', restoreAiVault);
    writeFileIfSelected('ai-pool.key', restoreAiVault);
    writeFileIfSelected('cloud-hub.vault.json', restoreCloudVault);
    writeFileIfSelected('cloud-hub.key', restoreCloudVault);
    writeFileIfSelected('watchdog.state.json', restoreWatchdog);
    writeFileIfSelected('notes.history.json', restoreNotes);
    writeFileIfSelected('worklog.entries.json', restoreNotes);

    this.recordActivity({
      kind: 'backup-restore',
      target: envelope.fileName || backupId || remotePath,
      status: 'ok',
      message: `Đã khôi phục ${restored.length} file (${restored.join(', ')}). Bản dự phòng trước khi sửa: ${safetyDir}`
    });

    return {
      ok: true,
      restored,
      safetyDir,
      device: payload.device,
      requiresRestart: restored.includes('tunlink.config.json') || restored.includes('ai-pool.vault.json'),
      message: `Khôi phục thành công ${restored.length} tệp cấu hình! Đã lưu bản an toàn cũ tại ${safetyDir}.`
    };
  }

  // =========================================================
  // Connected Work Channels (GitHub, Gmail, Telegram, Discord, Webhook)
  // =========================================================
  upsertChannel(payload = {}) {
    const kind = String(payload.kind || '').toLowerCase();
    const existing = payload.id ? this.vault.channels.find((c) => c.id === payload.id) : null;
    const useKind = existing ? existing.kind : kind;
    if (!['github', 'gmail', 'telegram', 'discord', 'webhook'].includes(useKind)) {
      throw new Error(`Loại kênh không hỗ trợ: ${useKind}`);
    }

    const id = existing?.id || `ch-${useKind}-${crypto.randomBytes(4).toString('hex')}`;
    const rawSecret = typeof payload.secret === 'string' ? payload.secret.trim() : '';
    const secretEnc = rawSecret ? encryptSecret(rawSecret) : (existing?.secretEnc || '');

    const cleanConfig = { ...(existing?.config || {}) };
    if (useKind === 'github') {
      if (typeof payload.defaultRepo === 'string') cleanConfig.defaultRepo = payload.defaultRepo.trim();
      if (typeof payload.username === 'string') cleanConfig.username = payload.username.trim();
    } else if (useKind === 'gmail') {
      if (typeof payload.email === 'string') cleanConfig.email = payload.email.trim();
      if (typeof payload.defaultTo === 'string') cleanConfig.defaultTo = payload.defaultTo.trim();
    } else if (useKind === 'telegram') {
      if (typeof payload.chatId === 'string') cleanConfig.chatId = payload.chatId.trim();
    } else if (useKind === 'discord' || useKind === 'webhook') {
      if (typeof payload.webhookUrl === 'string' && payload.webhookUrl.trim()) {
        // Store webhook URL encrypted in secretEnc and keep only masked host preview in config
        cleanConfig.hostPreview = (() => {
          try { return new URL(payload.webhookUrl.trim()).hostname; } catch { return 'webhook'; }
        })();
      }
      if (typeof payload.method === 'string') cleanConfig.method = payload.method.toUpperCase();
    }

    const finalSecretEnc =
      (useKind === 'discord' || useKind === 'webhook') && typeof payload.webhookUrl === 'string' && payload.webhookUrl.trim()
        ? encryptSecret(payload.webhookUrl.trim())
        : secretEnc;

    const rec = {
      id,
      kind: useKind,
      name: String(payload.name || existing?.name || `${useKind.toUpperCase()} Channel`).trim(),
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled !== false : true),
      allowAiUse: payload.allowAiUse !== undefined ? Boolean(payload.allowAiUse) : (existing ? existing.allowAiUse !== false : true),
      notifyBackup: payload.notifyBackup !== undefined ? Boolean(payload.notifyBackup) : Boolean(existing?.notifyBackup),
      notifyWatchdog: payload.notifyWatchdog !== undefined ? Boolean(payload.notifyWatchdog) : Boolean(existing?.notifyWatchdog),
      linkedDriveId: payload.linkedDriveId !== undefined ? String(payload.linkedDriveId || '') : (existing?.linkedDriveId || ''),
      config: cleanConfig,
      secretEnc: finalSecretEnc,
      stats: existing?.stats || { calls: 0, lastUsedAt: null, lastError: null }
    };

    if (existing) Object.assign(existing, rec);
    else this.vault.channels.unshift(rec);
    this.save();
    this.recordActivity({ kind: 'channel-save', target: rec.name, status: 'ok', message: `Đã lưu kênh ${useKind.toUpperCase()}: ${rec.name}` });
    return rec;
  }

  deleteChannel(id) {
    this.vault.channels = this.vault.channels.filter((c) => c.id !== id);
    this.save();
  }

  getChannelOrThrow(channelId, { requireAiPermission = false } = {}) {
    const ch = this.vault.channels.find((c) => c.id === channelId);
    if (!ch) throw new Error(`Không tìm thấy kênh: ${channelId}`);
    if (ch.enabled === false) throw new Error(`Kênh "${ch.name}" đang tạm ngưng.`);
    if (requireAiPermission && ch.allowAiUse === false) throw new Error(`Kênh "${ch.name}" không bật quyền cho AI.`);
    return ch;
  }

  async sendChannelMessage(channelId, { title = 'TunLink', message = '', to = '', data = null } = {}, { caller = 'user' } = {}) {
    const ch = this.getChannelOrThrow(channelId, { requireAiPermission: caller === 'ai' });
    const cfg = this.getConfig ? this.getConfig() : {};
    ch.stats = ch.stats || { calls: 0 };
    ch.stats.calls = (ch.stats.calls || 0) + 1;
    ch.stats.lastUsedAt = new Date().toISOString();

    try {
      if (ch.kind === 'github') {
        const token = decryptSecret(ch.secretEnc);
        if (!token) throw new Error('Thiếu GitHub Personal Access Token.');
        const res = await fetch('https://api.github.com/user', {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-CloudHub' }
        });
        const user = await res.json();
        if (!res.ok) throw new Error(`GitHub API lỗi: ${user.message || res.status}`);
        ch.config.username = user.login || ch.config.username || '';
        ch.stats.lastError = null;
        this.save();
        return { ok: true, kind: 'github', login: user.login, publicRepos: user.public_repos, totalPrivateRepos: user.total_private_repos || 0 };
      }

      if (ch.kind === 'gmail') {
        const drive = this.vault.drives.find((d) => d.id === ch.linkedDriveId && d.kind === 'google-drive');
        if (!drive) throw new Error('Kênh Gmail cần liên kết với 1 ổ Google Drive đã cấp quyền Gmail OAuth2.');
        const token = await this.getValidAccessToken(drive);
        const recipient = String(to || ch.config?.defaultTo || ch.config?.email || drive.email || '').trim();
        if (!recipient) throw new Error('Thiếu địa chỉ email người nhận.');

        const rawLines = [
          `To: ${recipient}`,
          `Subject: ${encodeRfc2047(title)}`,
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset="UTF-8"',
          '',
          String(message || 'Thông báo từ TunLink Cloud Hub.')
        ];
        const raw = base64Url(Buffer.from(rawLines.join('\r\n'), 'utf8'));
        const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ raw })
        });
        const out = await res.json();
        if (!res.ok) throw new Error(`Gmail API lỗi: ${out.error?.message || res.status}`);
        ch.stats.lastError = null;
        this.save();
        return { ok: true, kind: 'gmail', messageId: out.id, to: recipient };
      }

      if (ch.kind === 'telegram') {
        const botToken = decryptSecret(ch.secretEnc);
        const chatId = String(to || ch.config?.chatId || '').trim();
        if (!botToken || !chatId) throw new Error('Thiếu Telegram Bot Token hoặc Chat ID.');
        const text = `${title}\n\n${message}`;
        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3900) })
        });
        const out = await res.json();
        if (!res.ok || !out.ok) throw new Error(`Telegram lỗi: ${out.description || res.status}`);
        ch.stats.lastError = null;
        this.save();
        return { ok: true, kind: 'telegram', messageId: out.result?.message_id };
      }

      if (ch.kind === 'discord') {
        const url = decryptSecret(ch.secretEnc);
        if (!url) throw new Error('Thiếu Discord Webhook URL.');
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: `TunLink (${cfg.nodeName || os.hostname()})`,
            content: `**${title}**\n${String(message || '').slice(0, 1800)}`
          })
        });
        if (!res.ok) throw new Error(`Discord Webhook lỗi (${res.status})`);
        ch.stats.lastError = null;
        this.save();
        return { ok: true, kind: 'discord' };
      }

      if (ch.kind === 'webhook') {
        const url = decryptSecret(ch.secretEnc);
        if (!url) throw new Error('Thiếu Custom Webhook URL.');
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'TunLink',
            nodeName: cfg.nodeName || os.hostname(),
            title,
            message,
            data,
            timestamp: new Date().toISOString()
          })
        });
        if (!res.ok) throw new Error(`Webhook trả về lỗi (${res.status})`);
        ch.stats.lastError = null;
        this.save();
        return { ok: true, kind: 'webhook', status: res.status };
      }

      throw new Error(`Không hỗ trợ gửi tin cho kênh ${ch.kind}`);
    } catch (err) {
      ch.stats.lastError = err.message;
      this.save();
      throw err;
    }
  }

  async notifyEvent(eventKind, { title, message, data = null }) {
    const targets = this.vault.channels.filter((c) => {
      if (c.enabled === false) return false;
      if (c.kind === 'github') return false;
      if (eventKind === 'backup') return Boolean(c.notifyBackup);
      if (eventKind === 'watchdog') return Boolean(c.notifyWatchdog);
      return false;
    });
    const results = [];
    for (const ch of targets) {
      try {
        const r = await this.sendChannelMessage(ch.id, { title, message, data }, { caller: 'system' });
        results.push({ id: ch.id, name: ch.name, ok: true, ...r });
      } catch (err) {
        results.push({ id: ch.id, name: ch.name, ok: false, error: err.message });
      }
    }
    return results;
  }

  // =========================================================
  // GitHub API Helpers (Repos, Issues, Gists for AI & User)
  // =========================================================
  getGitHubToken(channelId = '') {
    const ch = channelId
      ? this.getChannelOrThrow(channelId)
      : this.vault.channels.find((c) => c.kind === 'github' && c.enabled !== false && c.secretEnc);
    if (!ch) throw new Error('Chưa kết nối kênh GitHub (thêm GitHub Token ở mục Kênh liên kết).');
    const token = decryptSecret(ch.secretEnc);
    if (!token) throw new Error('Kênh GitHub chưa có Personal Access Token.');
    return { ch, token };
  }

  async listGitHubRepos(channelId = '') {
    const { ch, token } = this.getGitHubToken(channelId);
    const res = await fetch('https://api.github.com/user/repos?sort=updated&per_page=30', {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-CloudHub' }
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`GitHub repos error: ${data.message || res.status}`);
    return {
      ok: true,
      channelId: ch.id,
      repos: (Array.isArray(data) ? data : []).map((r) => ({
        fullName: r.full_name,
        private: Boolean(r.private),
        defaultBranch: r.default_branch,
        url: r.html_url,
        updatedAt: r.updated_at,
        description: r.description || ''
      }))
    };
  }

  async createGitHubIssue(channelId = '', { repo = '', title = '', body = '', labels = [] } = {}) {
    const { ch, token } = this.getGitHubToken(channelId);
    const targetRepo = String(repo || ch.config?.defaultRepo || '').trim();
    if (!targetRepo || !targetRepo.includes('/')) throw new Error('Thiếu tên repo dạng owner/repo.');
    if (!title.trim()) throw new Error('Thiếu tiêu đề Issue.');

    const res = await fetch(`https://api.github.com/repos/${targetRepo}/issues`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'TunLink-CloudHub'
      },
      body: JSON.stringify({ title: title.trim(), body: String(body || ''), labels: Array.isArray(labels) ? labels : [] })
    });
    const out = await res.json();
    if (!res.ok) throw new Error(`Tạo GitHub Issue lỗi: ${out.message || res.status}`);
    this.recordActivity({ kind: 'github-issue', target: targetRepo, status: 'ok', message: `Tạo Issue #${out.number}: ${title}` });
    return { ok: true, number: out.number, url: out.html_url, title: out.title };
  }

  async createGitHubGist(channelId = '', { description = 'TunLink AI Note', fileName = 'tunlink-note.md', content = '', isPublic = false } = {}) {
    const { token } = this.getGitHubToken(channelId);
    const cleanName = sanitizeSegment(fileName);
    const res = await fetch('https://api.github.com/gists', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'TunLink-CloudHub'
      },
      body: JSON.stringify({
        description: String(description || 'TunLink AI Gist'),
        public: Boolean(isPublic),
        files: { [cleanName]: { content: String(content || '(empty)') } }
      })
    });
    const out = await res.json();
    if (!res.ok) throw new Error(`Tạo GitHub Gist lỗi: ${out.message || res.status}`);
    this.recordActivity({ kind: 'github-gist', target: cleanName, status: 'ok', message: `Tạo Gist: ${out.html_url}` });
    return { ok: true, id: out.id, url: out.html_url };
  }

  async listRecentGmailMessages(channelId = '', maxResults = 10, { includeBody = false } = {}) {
    const ch = channelId
      ? this.getChannelOrThrow(channelId)
      : this.vault.channels.find((c) => c.kind === 'gmail' && c.enabled !== false);
    if (!ch) throw new Error('Chưa kết nối kênh Gmail.');
    const drive = this.vault.drives.find((d) => d.id === ch.linkedDriveId && d.kind === 'google-drive');
    if (!drive) throw new Error('Kênh Gmail chưa liên kết Google OAuth2.');
    const token = await this.getValidAccessToken(drive);
    const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${Math.min(20, Math.max(1, Number(maxResults) || 10))}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const listData = await listRes.json();
    if (!listRes.ok) throw new Error(`Gmail list error: ${listData.error?.message || listRes.status}`);

    const decodeGmailPayloadText = (part) => {
      if (!part) return '';
      if (part.body?.data && (!part.mimeType || /text\/plain/i.test(part.mimeType))) {
        try {
          return Buffer.from(String(part.body.data).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        } catch {
          return '';
        }
      }
      if (Array.isArray(part.parts)) {
        for (const sub of part.parts) {
          const txt = decodeGmailPayloadText(sub);
          if (txt) return txt;
        }
      }
      if (part.body?.data) {
        try {
          return Buffer.from(String(part.body.data).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        } catch {
          return '';
        }
      }
      return '';
    };

    const messages = [];
    for (const m of (listData.messages || []).slice(0, 10)) {
      const fmt = includeBody ? 'format=full' : 'format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date';
      const mRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?${fmt}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!mRes.ok) continue;
      const md = await mRes.json();
      const hdr = (name) => (md.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
      const body = includeBody ? String(decodeGmailPayloadText(md.payload) || md.snippet || '').slice(0, 4096) : '';
      messages.push({
        id: m.id,
        subject: hdr('Subject') || '(Không có tiêu đề)',
        from: hdr('From'),
        date: hdr('Date'),
        snippet: md.snippet || '',
        ...(includeBody ? { body } : {})
      });
    }
    return { ok: true, email: drive.email || ch.config?.email || '', messages };
  }
}
