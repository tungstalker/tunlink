import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  linuxGuiEnv,
  inspectRustDeskToml,
  detectRustDesk,
  applyLocalRustDeskPassword,
  getCrossDeskDataDirs,
  inspectCrossDeskLocalData,
  detectCrossDesk,
  normalizeCrossDeskWebUrl,
  generateCrossDeskPassword,
  generateAutoRemotePassword,
  applyLocalRdpCredentials,
  ensureLocalRdpReady,
  buildLinuxRdpLaunchArgs
} from './integrations.mjs';
import { rotateGlassCredentials } from './glass-sidecar.mjs';

export { buildLinuxRdpLaunchArgs };

function checkPortOpenLocal(port = 3389, timeoutMs = 450) {
  return new Promise((resolve) => {
    const p = Number(port) || 3389;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const sock = net.createConnection({ host: '127.0.0.1', port: p });
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      done(false);
    }, Math.max(100, Number(timeoutMs) || 450));
    sock.once('connect', () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      done(true);
    });
    sock.once('error', () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      done(false);
    });
  });
}

const execFileAsync = promisify(execFile);

export const CROSSDESK_FALLBACK_DIRECT_PORT = 52088;
const NINE_DIGIT_RE = /^\d{9}$/;
const CROSSDESK_PW_KEY_RE = /^(password|passwd|fixed_password|access_password|self_password|connection_password)$/i;

function getOsUsername() {
  try {
    return String(os.userInfo().username || '').trim();
  } catch {
    return String(process.env.USER || process.env.LOGNAME || process.env.USERNAME || '').trim();
  }
}

function isValidCrossDesk9DigitId(raw) {
  return NINE_DIGIT_RE.test(String(raw || '').trim());
}

function buildDirectEndpoint(host, port = CROSSDESK_FALLBACK_DIRECT_PORT) {
  const cleanHost = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!cleanHost) return '';
  const cleanPort = Number(port) > 0 && Number(port) <= 65535 ? Number(port) : CROSSDESK_FALLBACK_DIRECT_PORT;
  return cleanHost.includes(':') ? `[${cleanHost}]:${cleanPort}` : `${cleanHost}:${cleanPort}`;
}

/**
 * Inspect local CrossDesk config files for 9-digit ID and password without mutating
 * legacy parseCrossDeskBinaryCache() semantics.
 */
export function inspectCrossDeskCredentialsLocal(binPath = '', { fsMod = fs, dataDirs = null } = {}) {
  const base = inspectCrossDeskLocalData(binPath);
  const dirs = Array.isArray(dataDirs) ? dataDirs : getCrossDeskDataDirs(binPath);
  let id = isValidCrossDesk9DigitId(base.id) ? String(base.id).trim() : '';
  let password = '';
  let configPath = base.configPath || '';

  for (const dir of dirs) {
    try {
      const iniPath = path.join(dir, 'config.ini');
      if (fsMod.existsSync(iniPath) && fsMod.statSync(iniPath).isFile()) {
        if (!configPath) configPath = iniPath;
        const raw = fsMod.readFileSync(iniPath, 'utf8');
        for (const line of raw.split(/\r?\n/)) {
          const clean = line.trim();
          if (!clean || clean.startsWith('#') || clean.startsWith(';') || clean.startsWith('[')) continue;
          const eqIdx = clean.indexOf('=');
          if (eqIdx <= 0) continue;
          const key = clean.slice(0, eqIdx).trim();
          const val = clean.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
          if (!val) continue;
          if (!id && /^(user_id|device_id|client_id|id)$/i.test(key) && isValidCrossDesk9DigitId(val)) {
            id = val;
          }
          if (!password && CROSSDESK_PW_KEY_RE.test(key)) {
            password = val;
          }
        }
      }

      for (const jsonName of ['shared-identity.json', 'config.json']) {
        const jsonPath = path.join(dir, jsonName);
        if (!fsMod.existsSync(jsonPath) || !fsMod.statSync(jsonPath).isFile()) continue;
        try {
          const parsed = JSON.parse(fsMod.readFileSync(jsonPath, 'utf8') || '{}');
          if (!id) {
            for (const k of ['user_id', 'device_id', 'client_id', 'id']) {
              const cand = String(parsed?.[k] || '').trim().split('@')[0];
              if (isValidCrossDesk9DigitId(cand)) {
                id = cand;
                break;
              }
            }
          }
          if (!password) {
            for (const k of ['password', 'passwd', 'fixed_password', 'access_password', 'self_password', 'connection_password']) {
              const cand = String(parsed?.[k] || '').trim();
              if (cand) {
                password = cand;
                break;
              }
            }
          }
        } catch {}
      }
    } catch {}
  }

  return {
    ...base,
    id: id || (isValidCrossDesk9DigitId(base.id) ? String(base.id).trim() : ''),
    password,
    configPath
  };
}

/**
 * Ensure Ubuntu GNOME Remote Desktop (RDP) has TLS cert, is enabled, non-view-only,
 * and configured with credentials. Supports user mode and Ubuntu 24.04 --system mode when sudo is available.
 */
export async function ensureUbuntuGnomeRdp({
  username,
  password,
  port = 3389,
  sudoPassword = '',
  platform = process.platform,
  execFileFn = execFileAsync,
  checkPortFn = checkPortOpenLocal,
  fsMod = fs,
  homeDir = os.homedir(),
  uid = typeof process.getuid === 'function' ? process.getuid() : 1000
} = {}) {
  const user = String(username || getOsUsername() || '').trim();
  const pass = String(password || '');
  const rdpPort = Number(port) || 3389;

  if (platform !== 'linux') {
    const delegated = await applyLocalRdpCredentials({ username: user, password: pass, port: rdpPort });
    return {
      ...delegated,
      mode: 'non-linux',
      tlsCertReady: false,
      tlsCertPath: '',
      serviceActive: false,
      portListening: false
    };
  }

  const env = linuxGuiEnv();
  const userCertDir = path.join(homeDir, '.local', 'share', 'gnome-remote-desktop');
  const userCrt = path.join(userCertDir, 'rdp-tls.crt');
  const userKey = path.join(userCertDir, 'rdp-tls.key');
  let tlsCertReady = false;
  let tlsCertPath = '';
  let userApplied = false;
  let systemApplied = false;
  let serviceActive = false;
  let portListening = false;
  const commandsRun = [];

  const runExec = async (cmd, args, opts = {}) => {
    commandsRun.push([cmd, ...args].join(' '));
    return execFileFn(cmd, args, { timeout: 6000, env, ...opts });
  };

  // 1. Ensure user TLS certificate exists (prefer winpr-makecert, fallback openssl)
  try {
    if (fsMod.existsSync(userCrt) && fsMod.existsSync(userKey)) {
      tlsCertReady = true;
      tlsCertPath = userCrt;
    } else {
      fsMod.mkdirSync(userCertDir, { recursive: true, mode: 0o700 });
      try {
        await runExec('winpr-makecert', ['-silent', '-rdp', '-path', userCertDir, 'rdp-tls']);
        tlsCertReady = true;
        tlsCertPath = userCrt;
      } catch {
        try {
          await runExec('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', userKey,
            '-out', userCrt,
            '-days', '3650',
            '-subj', '/CN=tunlink-rdp'
          ]);
          tlsCertReady = true;
          tlsCertPath = userCrt;
        } catch {}
      }
    }
  } catch {}

  // 2. Configure GNOME Remote Desktop in user mode
  try {
    await runExec('grdctl', ['status']);
    if (tlsCertReady) {
      await runExec('grdctl', ['rdp', 'set-tls-cert', userCrt]).catch(() => {});
      await runExec('grdctl', ['rdp', 'set-tls-key', userKey]).catch(() => {});
    }
    await runExec('grdctl', ['rdp', 'enable']);
    await runExec('grdctl', ['rdp', 'disable-view-only']).catch(() => {});
    if (user && pass) {
      await runExec('grdctl', ['rdp', 'set-credentials', user, pass]);
    }
    userApplied = true;
  } catch {}

  // 2b. Ensure user systemd gnome-remote-desktop.service is active and port is listening
  try {
    await runExec('systemctl', ['--user', 'enable', '--now', 'gnome-remote-desktop.service']).catch(() => {});
    const st1 = await runExec('systemctl', ['--user', 'is-active', 'gnome-remote-desktop.service']).catch(() => ({ stdout: '' }));
    serviceActive = String(st1?.stdout || '').trim() === 'active';
    if (!serviceActive) {
      await runExec('systemctl', ['--user', 'restart', 'gnome-remote-desktop.service']).catch(() => {});
      const st2 = await runExec('systemctl', ['--user', 'is-active', 'gnome-remote-desktop.service']).catch(() => ({ stdout: '' }));
      serviceActive = String(st2?.stdout || '').trim() === 'active';
    }
  } catch {}
  try {
    portListening = Boolean(await checkPortFn(rdpPort, 500));
  } catch {}

  // 3. Ubuntu 24.04 --system mode support (when root, passwordless sudo, or sudoPassword provided)
  const isRoot = uid === 0;
  let canSudo = isRoot;
  if (!canSudo && sudoPassword) {
    canSudo = true;
  } else if (!canSudo) {
    try {
      await runExec('sudo', ['-n', 'true'], { timeout: 2500 });
      canSudo = true;
    } catch {
      canSudo = false;
    }
  }

  if (canSudo) {
    const runSys = async (cmd, args, opts = {}) => {
      if (isRoot) return runExec(cmd, args, opts);
      if (sudoPassword) {
        return runExec('sudo', ['-S', '-p', '', cmd, ...args], {
          ...opts,
          input: `${sudoPassword}\n`
        });
      }
      return runExec('sudo', ['-n', cmd, ...args], opts);
    };

    try {
      await runSys('grdctl', ['--system', 'status']);
      const sysCertDir = '/var/lib/gnome-remote-desktop/.local/share/gnome-remote-desktop';
      const sysCrt = `${sysCertDir}/rdp-tls.crt`;
      const sysKey = `${sysCertDir}/rdp-tls.key`;
      let sysCertOk = false;
      try {
        await runSys('mkdir', ['-p', sysCertDir]);
        await runSys('winpr-makecert', ['-silent', '-rdp', '-path', sysCertDir, 'rdp-tls']);
        sysCertOk = true;
      } catch {
        try {
          await runSys('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', sysKey,
            '-out', sysCrt,
            '-days', '3650',
            '-subj', '/CN=tunlink-rdp'
          ]);
          sysCertOk = true;
        } catch {}
      }
      if (sysCertOk) {
        await runSys('grdctl', ['--system', 'rdp', 'set-tls-cert', sysCrt]).catch(() => {});
        await runSys('grdctl', ['--system', 'rdp', 'set-tls-key', sysKey]).catch(() => {});
        if (!tlsCertReady) {
          tlsCertReady = true;
          tlsCertPath = sysCrt;
        }
      }
      await runSys('grdctl', ['--system', 'rdp', 'enable']);
      await runSys('grdctl', ['--system', 'rdp', 'disable-view-only']).catch(() => {});
      if (user && pass) {
        await runSys('grdctl', ['--system', 'rdp', 'set-credentials', user, pass]);
      }
      systemApplied = true;
    } catch {}
  }

  if (!portListening && (userApplied || systemApplied)) {
    try {
      portListening = Boolean(await checkPortFn(rdpPort, 500));
    } catch {}
  }

  const appliedToOs = userApplied || systemApplied;
  const mode = userApplied && systemApplied ? 'both' : (systemApplied ? 'system' : (userApplied ? 'user' : 'none'));
  return {
    ok: true,
    appliedToOs,
    mode,
    tlsCertReady,
    tlsCertPath,
    serviceActive,
    portListening,
    username: user,
    port: rdpPort,
    commandsRun,
    message: appliedToOs
      ? `Đã bật GNOME Remote Desktop (mode=${mode}, TLS=${tlsCertReady ? 'ok' : 'missing'}, service=${serviceActive ? 'active' : 'inactive'}, port=${portListening ? 'open' : 'closed'}) và cấp tài khoản "${user}" trên cổng ${rdpPort}.`
      : `Đã lưu tài khoản RDP "${user}" trong TunLink (không gọi được grdctl trên máy này).`
  };
}

/**
 * remote_credentials provisioner: runs once on setup (or on demand / rotation)
 * when allow_remote_sync is enabled, then encrypts & syncs to Host/Gateway SQLite vault.
 */
export async function provisionRemoteCredentials({
  config,
  saveConfig = null,
  dataDir = '',
  lanIp = '',
  tailscaleIp = '',
  osCredentials = null,
  kind = 'all',
  rotate = false,
  force = false,
  sudoPassword = '',
  ignoreSyncFlag = false,
  syncToHostFn = null,
  localVault = null,
  deps = {}
} = {}) {
  if (!config || typeof config !== 'object') {
    return { ok: false, changed: false, error: 'Missing config' };
  }
  if (config.allow_remote_sync === false && !ignoreSyncFlag) {
    return { ok: true, skipped: true, reason: 'allow_remote_sync_disabled' };
  }

  const rawKind = String(kind || 'all').trim().toLowerCase();
  const kinds = rawKind === 'all'
    ? ['rustdesk', 'crossdesk', 'rdp']
    : rawKind === 'remote-tools'
      ? ['rdp']
      : [rawKind];

  const detectRdFn = deps.detectRustDesk || detectRustDesk;
  const inspectRdTomlFn = deps.inspectRustDeskToml || inspectRustDeskToml;
  const applyRdPwFn = deps.applyLocalRustDeskPassword || applyLocalRustDeskPassword;
  const detectCdFn = deps.detectCrossDesk || detectCrossDesk;
  const inspectCdLocalFn = deps.inspectCrossDeskCredentialsLocal || inspectCrossDeskCredentialsLocal;
  const ensureRdpOsFn = deps.ensureUbuntuGnomeRdp || ensureUbuntuGnomeRdp;
  const ensureRdpReadyFn = deps.ensureLocalRdpReady || ensureLocalRdpReady;
  const genPwFn = deps.generateAutoRemotePassword || generateAutoRemotePassword;
  const genCdPwFn = deps.generateCrossDeskPassword || generateCrossDeskPassword;
  const platform = deps.platform || process.platform;

  const alreadyProvisioned = Boolean(config.remoteProvisionState?.provisionedAt);
  const needsRun = Boolean(force || rotate || !alreadyProvisioned);
  let changed = false;

  const primaryIp = String(tailscaleIp || lanIp || '').trim();
  const defaultRdpPort = platform === 'darwin' ? 5900 : 3389;

  config.rdpCredentials = config.rdpCredentials && typeof config.rdpCredentials === 'object'
    ? config.rdpCredentials
    : { username: getOsUsername(), password: '', port: defaultRdpPort };
  config.rustdesk = config.rustdesk && typeof config.rustdesk === 'object'
    ? config.rustdesk
    : { id: '', password: '' };
  config.crossdesk = config.crossdesk && typeof config.crossdesk === 'object'
    ? config.crossdesk
    : {
        id: '',
        password: '',
        directPort: 52888,
        direct_endpoint: '',
        serverHost: '',
        serverPort: 9099,
        webUrl: 'https://web.crossdesk.cn/'
      };

  let rdInfo = { installed: false, id: config.rustdesk.id || '' };
  let rdpOsResult = { appliedToOs: false, mode: 'none', tlsCertReady: false };
  let rdpReadyInfo = null;
  let cdInfo = { installed: false, id: config.crossdesk.id || '' };

  // 1. RustDesk: read ID via --get-id (fallback RustDesk.toml), set permanent password
  if (kinds.includes('rustdesk')) {
    rdInfo = await detectRdFn(config, needsRun).catch(() => ({ installed: false, id: '' }));
    let rdId = String(config.rustdesk.id || rdInfo?.id || '').replace(/\s+/g, '').trim();
    if (!rdId) {
      const tomlInfo = inspectRdTomlFn();
      if (tomlInfo?.id) rdId = String(tomlInfo.id).replace(/\s+/g, '').trim();
    }
    if (rdId && config.rustdesk.id !== rdId) {
      config.rustdesk.id = rdId;
      changed = true;
    }
    if (rdInfo?.installed && (rotate || force || !config.rustdesk.password)) {
      const pw = (rotate || !config.rustdesk.password) ? genPwFn() : config.rustdesk.password;
      const rdRes = await applyRdPwFn(pw).catch(() => null);
      if (config.rustdesk.password !== pw) {
        config.rustdesk.password = pw;
        changed = true;
      }
      if (rdRes?.id && config.rustdesk.id !== rdRes.id) {
        config.rustdesk.id = String(rdRes.id).replace(/\s+/g, '').trim();
        changed = true;
      }
      if (!config.rustdesk.id) {
        const rdAfter = await detectRdFn(config, true).catch(() => rdInfo);
        const afterId = String(rdAfter?.id || inspectRdTomlFn()?.id || '').replace(/\s+/g, '').trim();
        if (afterId) {
          config.rustdesk.id = afterId;
          changed = true;
        }
      }
    }
  }

  // 2. RDP (Ubuntu GNOME RDP w/ TLS + --system support, Windows/macOS creds + .rdp file)
  if (kinds.includes('rdp')) {
    if (!config.rdpCredentials.username) {
      const resolvedUser = String(osCredentials?.username || getOsUsername() || '').trim();
      if (resolvedUser) {
        config.rdpCredentials.username = resolvedUser;
        changed = true;
      }
    }
    if (!Number.isFinite(Number(config.rdpCredentials.port)) || Number(config.rdpCredentials.port) <= 0) {
      config.rdpCredentials.port = defaultRdpPort;
      changed = true;
    }

    if (platform === 'linux') {
      const nextPw = (rotate || !config.rdpCredentials.password) ? genPwFn() : config.rdpCredentials.password;
      rdpOsResult = await ensureRdpOsFn({
        username: config.rdpCredentials.username,
        password: nextPw,
        port: Number(config.rdpCredentials.port) || 3389,
        sudoPassword
      }).catch(() => ({ appliedToOs: false, mode: 'none', tlsCertReady: false, serviceActive: false, portListening: false }));
      if (config.rdpCredentials.password !== nextPw) {
        config.rdpCredentials.password = nextPw;
        changed = true;
      }
    } else if (platform === 'win32') {
      if (rotate) {
        config.rdpCredentials.password = osCredentials?.password ? String(osCredentials.password) : config.rdpCredentials.password;
      } else if (!config.rdpCredentials.password && osCredentials?.password) {
        config.rdpCredentials.password = String(osCredentials.password);
        changed = true;
      }
    }

    if (dataDir) {
      rdpReadyInfo = await ensureRdpReadyFn({
        config,
        dataDir,
        host: primaryIp || lanIp || '127.0.0.1',
        saveConfig,
        osCredentials
      }).catch(() => null);
      if (rdpReadyInfo?.changed) changed = true;
    }
  }

  // 3. CrossDesk: auto-detect 9-digit ID & password; fallback direct_endpoint "<ip>:52088"
  if (kinds.includes('crossdesk')) {
    cdInfo = await detectCdFn(config, needsRun).catch(() => ({ installed: false, id: '', directPort: 52888 }));
    const cdLocal = inspectCdLocalFn(cdInfo?.binPath || '');
    const candidateId = String(config.crossdesk.id || cdLocal?.id || cdInfo?.id || '').trim();
    if (isValidCrossDesk9DigitId(candidateId)) {
      if (config.crossdesk.id !== candidateId) {
        config.crossdesk.id = candidateId;
        changed = true;
      }
    } else {
      // Missing 9-digit ID -> ensure direct_endpoint fallback "<tailscale_or_lan_ip>:52088"
      const fallbackEndpoint = buildDirectEndpoint(primaryIp, CROSSDESK_FALLBACK_DIRECT_PORT);
      if (fallbackEndpoint && config.crossdesk.direct_endpoint !== fallbackEndpoint) {
        config.crossdesk.direct_endpoint = fallbackEndpoint;
        changed = true;
      }
    }
    if (primaryIp && !config.crossdesk.direct_endpoint) {
      config.crossdesk.direct_endpoint = buildDirectEndpoint(primaryIp, CROSSDESK_FALLBACK_DIRECT_PORT);
      changed = true;
    }
    if (cdLocal?.password && !rotate && !config.crossdesk.password) {
      config.crossdesk.password = cdLocal.password;
      changed = true;
    } else if ((cdInfo?.installed || rotate) && (rotate || !config.crossdesk.password)) {
      config.crossdesk.password = genCdPwFn();
      changed = true;
    }
  }

  const nowIso = new Date().toISOString();
  const prevState = config.remoteProvisionState && typeof config.remoteProvisionState === 'object'
    ? config.remoteProvisionState
    : { provisionedAt: null, lastRotatedAt: null };
  if (!prevState.provisionedAt || rotate || changed) {
    config.remoteProvisionState = {
      provisionedAt: prevState.provisionedAt || nowIso,
      lastRotatedAt: rotate ? nowIso : (prevState.lastRotatedAt || null)
    };
    changed = true;
  }

  if (changed && typeof saveConfig === 'function') {
    try { saveConfig(config); } catch {}
  }

  const validCdId = isValidCrossDesk9DigitId(config.crossdesk?.id) ? String(config.crossdesk.id).trim() : '';
  const rdpPortVal = Number(config.rdpCredentials?.port) || defaultRdpPort;
  const rdpUserVal = config.rdpCredentials?.username || getOsUsername() || '';
  const rdpPassVal = config.rdpCredentials?.password || '';
  const bundle = {
    rdp: {
      host: primaryIp || lanIp || '',
      lanIp: lanIp || '',
      lan_ip: lanIp || '',
      tailscaleIp: tailscaleIp || '',
      tailscale_ip: tailscaleIp || '',
      port: rdpPortVal,
      rdp_port: rdpPortVal,
      username: rdpUserVal,
      rdp_user: rdpUserVal,
      password: rdpPassVal,
      swarm_rdp_pass: rdpPassVal
    },
    rustdesk: {
      installed: Boolean(rdInfo?.installed || config.rustdesk?.id || config.rustdesk?.password),
      id: String(config.rustdesk?.id || '').replace(/\s+/g, '').trim(),
      password: String(config.rustdesk?.password || '').trim(),
      pass: String(config.rustdesk?.password || '').trim(),
      directHost: primaryIp || lanIp || '',
      direct_ip: primaryIp || lanIp || ''
    },
    crossdesk: {
      installed: Boolean(cdInfo?.installed || validCdId || config.crossdesk?.password),
      id: validCdId,
      password: String(config.crossdesk?.password || '').trim(),
      direct_endpoint: String(config.crossdesk?.direct_endpoint || (primaryIp ? buildDirectEndpoint(primaryIp, CROSSDESK_FALLBACK_DIRECT_PORT) : '')).trim(),
      directPort: Number(config.crossdesk?.directPort) || 52888,
      webUrl: normalizeCrossDeskWebUrl(config.crossdesk?.webUrl)
    }
  };

  let syncedToVault = false;
  if (localVault && typeof localVault.upsertCredentials === 'function' && config.nodeId) {
    try {
      await localVault.upsertCredentials({
        nodeId: config.nodeId,
        nodeName: config.nodeName || '',
        platform,
        sessionType: deps.sessionType || (platform === 'linux' ? (process.env.XDG_SESSION_TYPE || (process.env.WAYLAND_DISPLAY ? 'wayland' : 'x11')) : platform),
        credentials: bundle,
        rotatedAt: rotate ? nowIso : ''
      });
      syncedToVault = true;
    } catch {}
  }

  let hostSynced = false;
  if (typeof syncToHostFn === 'function') {
    try {
      const sRes = await syncToHostFn(bundle, { rotatedAt: rotate ? nowIso : '' });
      hostSynced = Boolean(sRes?.ok || sRes?.syncedToHost || sRes === true);
      if (hostSynced) syncedToVault = true;
    } catch {}
  }

  return {
    ok: true,
    changed,
    rotated: Boolean(rotate),
    syncedToVault,
    hostSynced,
    provisionedAt: config.remoteProvisionState?.provisionedAt || nowIso,
    lastRotatedAt: config.remoteProvisionState?.lastRotatedAt || null,
    rdp: {
      username: bundle.rdp.username,
      port: bundle.rdp.port,
      hasPassword: Boolean(bundle.rdp.password),
      appliedToOs: Boolean(rdpOsResult?.appliedToOs),
      mode: rdpOsResult?.mode || 'none',
      tlsCertReady: Boolean(rdpOsResult?.tlsCertReady),
      serviceActive: Boolean(rdpOsResult?.serviceActive),
      portListening: Boolean(rdpOsResult?.portListening),
      rdpFileReady: Boolean(rdpReadyInfo?.rdpFileReady),
      rdpFileName: rdpReadyInfo?.rdpFileName || ''
    },
    rustdesk: {
      installed: Boolean(bundle.rustdesk.installed),
      id: bundle.rustdesk.id,
      hasPassword: Boolean(bundle.rustdesk.password)
    },
    crossdesk: {
      installed: Boolean(bundle.crossdesk.installed),
      id: bundle.crossdesk.id,
      hasPassword: Boolean(bundle.crossdesk.password),
      direct_endpoint: bundle.crossdesk.direct_endpoint,
      directPort: bundle.crossdesk.directPort
    }
  };
}

export async function rotateLocalRemoteCredentials(opts = {}) {
  const glassRotated = await rotateGlassCredentials().catch(() => ({ ok: false, rotated: false }));
  const res = await provisionRemoteCredentials({
    ...opts,
    kind: opts.kind || 'all',
    rotate: true,
    force: true,
    ignoreSyncFlag: true
  });
  return { ...res, glassRotated };
}
