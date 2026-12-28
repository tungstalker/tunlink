import crypto from 'node:crypto';
import { checkTextForSecrets, redactSecrets } from './secret-guard.mjs';
import { parseVaultRef } from './brain-vault.mjs';

const PEM_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const TUNLINK_KEY_RE = /\bsk-tl-[A-Za-z0-9_-]{12,}\b/g;
const BEARER_TOKEN_RE = /\bBearer\s+([A-Za-z0-9._~+/-]{16,}=*)/gi;
const PASSWORD_KV_RE = /\b(password|passwd|pwd|mật\s*khẩu|mat\s*khau|pass|mk)\s*(?:[:=]|\blà\b|\bla\b)\s*(['"]?)([^\s'",;}{)\]]{4,})\2/gi;
const TOKEN_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|auth[_-]?token|webhook[_-]?secret)\s*[:=]\s*(['"]?)([^\s'",;}{)\]]{8,})\2/gi;

const IPV4_RE = /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/g;
const SSH_TARGET_RE = /\bssh\s+(?:-[a-zA-Z0-9]+\s+)*([a-zA-Z0-9._-]+)@([a-zA-Z0-9._-]+)(?:\s+-p\s+(\d{1,5}))?/gi;
const PORT_RE = /\b(?:port|cổng|cong)\s*[:=]?\s*(\d{2,5})\b/gi;

function isPrivateOrMeshIp(ip) {
  if (!ip) return { isMesh: false, isLan: false };
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return { isMesh: false, isLan: false };
  const [a, b] = parts;
  if (a === 100 && b >= 64 && b <= 127) return { isMesh: true, isLan: false };
  if (a === 192 && b === 168) return { isMesh: false, isLan: true };
  if (a === 10) return { isMesh: false, isLan: true };
  if (a === 172 && b >= 16 && b <= 31) return { isMesh: false, isLan: true };
  return { isMesh: false, isLan: false };
}

function makeDeviceIdFromMeta(meta = {}) {
  const base = String(meta.hostname || meta.mesh_ip || meta.lan_ip || 'device')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48);
  return base || `dev-${crypto.randomBytes(3).toString('hex')}`;
}

export function extractDeviceMetadataFromText(text = '') {
  const s = String(text || '');
  if (!s.trim()) return [];
  const devicesByKey = new Map();

  const ips = [];
  for (const m of s.matchAll(IPV4_RE)) {
    const ip = m[1];
    const kind = isPrivateOrMeshIp(ip);
    if (kind.isMesh || kind.isLan) {
      ips.push({ ip, ...kind });
    }
  }

  const osMatch = /\b(ubuntu\s*\d{2}(?:\.\d{2})?|debian\s*\d+|windows\s*\d+|macos|darwin|centos|rocky|fedora|android\s*\d+)\b/i.exec(s);
  const osHint = osMatch ? osMatch[1].trim() : '';

  const ports = new Set();
  for (const m of s.matchAll(PORT_RE)) {
    const p = Number(m[1]);
    if (p >= 1 && p <= 65535) ports.add(p);
  }
  const services = new Set();
  for (const svc of ['ssh', 'ollama', 'strata', 'basalt', 'docker', 'nginx', 'postgres', 'sqlite', 'tailscale', 'tunlink', 'rdp', 'smb', 'webdav']) {
    if (new RegExp(`\\b${svc}\\b`, 'i').test(s)) services.add(svc);
  }
  const hwMatches = [];
  const gpuM = /\b(rtx\s*\d{3,4}(?:\s*ti)?|gtx\s*\d{3,4}|rx\s*\d{3,4}|apple\s*m\d\w*|\d+\s*gb\s*vram)\b/gi;
  for (const m of s.matchAll(gpuM)) hwMatches.push(m[1].trim());
  const ramM = /\b(\d{1,3}\s*gb\s*ram)\b/i.exec(s);
  if (ramM) hwMatches.push(ramM[1].trim());

  let sshCount = 0;
  for (const m of s.matchAll(SSH_TARGET_RE)) {
    sshCount += 1;
    const sshUser = m[1];
    const host = m[2];
    const port = m[3] ? Number(m[3]) : 22;
    if (port >= 1 && port <= 65535) ports.add(port);
    const kind = isPrivateOrMeshIp(host);
    const dev = {
      device_id: makeDeviceIdFromMeta({ hostname: kind.isLan || kind.isMesh ? '' : host, mesh_ip: kind.isMesh ? host : '', lan_ip: kind.isLan ? host : '' }),
      hostname: (kind.isLan || kind.isMesh) ? '' : host,
      lan_ip: kind.isLan ? host : '',
      mesh_ip: kind.isMesh ? host : '',
      os: osHint,
      ssh_user: sshUser,
      ports: Array.from(ports),
      services: Array.from(services),
      hardware_notes: Array.from(new Set(hwMatches)).join(', ')
    };
    devicesByKey.set(host.toLowerCase(), dev);
  }

  if (sshCount === 0 && ips.length > 0) {
    const lanIp = ips.find((x) => x.isLan)?.ip || '';
    const meshIp = ips.find((x) => x.isMesh)?.ip || '';
    const userKv = /\b(?:user|ssh_user|tai\s*khoan|tài\s*khoản)\s*[:=]\s*([a-zA-Z0-9._-]{2,32})/i.exec(s);
    const hostKv = /\b(?:host|hostname|may|máy)\s*[:=]\s*([a-zA-Z0-9._-]{2,64})/i.exec(s);
    const hostname = hostKv ? hostKv[1] : '';
    const dev = {
      device_id: makeDeviceIdFromMeta({ hostname, mesh_ip: meshIp, lan_ip: lanIp }),
      hostname,
      lan_ip: lanIp,
      mesh_ip: meshIp,
      os: osHint,
      ssh_user: userKv ? userKv[1] : '',
      ports: Array.from(ports),
      services: Array.from(services),
      hardware_notes: Array.from(new Set(hwMatches)).join(', ')
    };
    devicesByKey.set(dev.device_id, dev);
  }

  return Array.from(devicesByKey.values());
}

/**
 * Intercept plaintext passwords, SSH private keys, API keys & tokens in user/tool text,
 * store them inside BrainVault (AES-256-GCM), and replace them with opaque `vault://...` handles.
 * Never modifies src/secret-guard.mjs (wraps it).
 */
export function interceptAndVaultSecrets(text = '', { vault = null, deviceHint = '' } = {}) {
  let out = String(text ?? '');
  if (!out) {
    return { sanitizedText: '', redactedCount: 0, storedRefs: [], extractedDevices: [] };
  }

  const extractedDevices = extractDeviceMetadataFromText(out);
  const devRefId = String(
    deviceHint ||
    extractedDevices[0]?.device_id ||
    extractedDevices[0]?.hostname ||
    extractedDevices[0]?.mesh_ip ||
    extractedDevices[0]?.lan_ip ||
    ''
  ).trim();

  const storedRefs = [];
  let redactedCount = 0;

  const store = (category, idHint, secret, kind, label) => {
    if (vault && typeof vault.storeSecret === 'function') {
      const ref = vault.storeSecret({ category, refId: idHint, secret, kind, label });
      storedRefs.push(ref);
      return ref;
    }
    return `[REDACTED_${category.toUpperCase()}]`;
  };

  // 1) PEM Private Keys
  out = out.replace(PEM_KEY_RE, (match) => {
    redactedCount += 1;
    const refId = devRefId ? `${devRefId}-key` : `key-${crypto.randomBytes(3).toString('hex')}`;
    const ref = store('ssh', refId, match, 'private_key', `SSH key ${devRefId || 'device'}`);
    if (extractedDevices[0] && !extractedDevices[0].secret_ref) extractedDevices[0].secret_ref = ref;
    return ref;
  });

  // 2) TunLink API keys
  out = out.replace(TUNLINK_KEY_RE, (match) => {
    redactedCount += 1;
    const refId = `tunlink-${crypto.createHash('sha256').update(match).digest('hex').slice(0, 8)}`;
    return store('token', refId, match, 'api_key', 'TunLink API key');
  });

  // 3) Bearer tokens
  out = out.replace(BEARER_TOKEN_RE, (full, tok) => {
    if (String(tok || '').includes('TUNLINK_API_KEY') || String(tok || '').startsWith('<YOUR_')) return full;
    redactedCount += 1;
    const refId = `bearer-${crypto.createHash('sha256').update(tok).digest('hex').slice(0, 8)}`;
    const ref = store('token', refId, tok, 'bearer', 'Bearer token');
    return `Bearer ${ref}`;
  });

  // 4) Key-value passwords (incl. Vietnamese "mật khẩu: ...")
  out = out.replace(PASSWORD_KV_RE, (full, label, quote, secret) => {
    if (parseVaultRef(secret) || secret.startsWith('<YOUR_') || secret.startsWith('[REDACTED')) return full;
    redactedCount += 1;
    const cat = devRefId ? 'ssh' : 'device';
    const refId = devRefId || `pwd-${crypto.createHash('sha256').update(secret).digest('hex').slice(0, 8)}`;
    const ref = store(cat, refId, secret, 'password', `Credential ${devRefId || label}`);
    if (extractedDevices[0] && !extractedDevices[0].secret_ref) extractedDevices[0].secret_ref = ref;
    return `${label}: ${quote}${ref}${quote}`;
  });

  // 5) API key / secret assignments
  out = out.replace(TOKEN_KV_RE, (full, label, quote, secret) => {
    if (parseVaultRef(secret) || secret.startsWith('<YOUR_') || secret.startsWith('[REDACTED') || secret.includes('${')) return full;
    redactedCount += 1;
    const refId = `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.createHash('sha256').update(secret).digest('hex').slice(0, 6)}`;
    const ref = store('api', refId, secret, 'token', label);
    return `${label}=${quote}${ref}${quote}`;
  });

  // 6) Final sweep via protected src/secret-guard.mjs
  const guardCheck = checkTextForSecrets(out);
  if (!guardCheck.ok) {
    const guarded = redactSecrets(out);
    if (guarded !== out) {
      redactedCount += 1;
      out = guarded;
    }
  }

  return {
    sanitizedText: out,
    redactedCount,
    storedRefs,
    extractedDevices
  };
}

export function assertNoPlaintextSecret(text = '', fieldLabel = 'record') {
  const s = String(text ?? '');
  if (!s) return true;
  const guard = checkTextForSecrets(s);
  if (!guard.ok) {
    const err = new Error(`Từ chối lưu ${fieldLabel} chứa bí mật/token (${guard.secretName}).`);
    err.code = 'MEMORY_SECRET_BLOCKED';
    err.statusCode = 400;
    throw err;
  }
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(s)) {
    const err = new Error(`Từ chối lưu ${fieldLabel} chứa SSH/Private Key thô.`);
    err.code = 'MEMORY_SECRET_BLOCKED';
    err.statusCode = 400;
    throw err;
  }
  if (/\bsk-tl-[A-Za-z0-9_-]{12,}\b/.test(s)) {
    const err = new Error(`Từ chối lưu ${fieldLabel} chứa TunLink API Key thô.`);
    err.code = 'MEMORY_SECRET_BLOCKED';
    err.statusCode = 400;
    throw err;
  }
  const pwdMatch = /\b(?:password|passwd|pwd|mật\s*khẩu)\s*[:=]\s*['"]?([^\s'",;}{)\]]{6,})/i.exec(s);
  if (pwdMatch && !parseVaultRef(pwdMatch[1]) && !pwdMatch[1].startsWith('<') && !pwdMatch[1].startsWith('[REDACTED')) {
    const err = new Error(`Từ chối lưu ${fieldLabel} chứa mật khẩu thô. Hãy dùng handle vault://...`);
    err.code = 'MEMORY_SECRET_BLOCKED';
    err.statusCode = 400;
    throw err;
  }
  return true;
}

/**
 * Runtime-only resolver for backend tool executors (SSH / HTTP / Remote).
 * Never pass the returned object to LLM prompts, logs, or UI responses.
 */
export function resolveDeviceRuntimeSecrets(device, { vault } = {}) {
  const ref = String(device?.secret_ref || '').trim();
  if (!ref || !vault) return { hasSecret: false, password: '', privateKey: '', raw: '' };
  const raw = vault.resolveSecretRef(ref);
  if (!raw) return { hasSecret: false, password: '', privateKey: '', raw: '' };
  const meta = vault.getSecretMeta?.(ref);
  const isKey = meta?.kind === 'private_key' || raw.includes('PRIVATE KEY-----');
  return {
    hasSecret: true,
    secretRef: ref,
    password: isKey ? '' : raw,
    privateKey: isKey ? raw : '',
    raw
  };
}
