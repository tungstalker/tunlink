import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { URL } from 'node:url';

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export function makeNasError(message, code = 'NAS_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

// =========================================================
// URL, Path & Isolation Slug Helpers
// =========================================================
export function normalizeWebdavUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) throw makeNasError('Thiếu địa chỉ WebDAV URL.', 'NAS_INVALID_URL', 400);

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw makeNasError(`Địa chỉ WebDAV không hợp lệ: ${input}`, 'NAS_INVALID_URL', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeNasError('WebDAV chỉ hỗ trợ giao thức http:// hoặc https://.', 'NAS_INVALID_URL', 400);
  }

  // Strip embedded userinfo from URL; credentials are stored encrypted separately
  parsed.username = '';
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;
}

export function normalizeWebdavBasePath(rawPath) {
  const s = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!s || s === '/') return '';
  const segments = [];
  for (const rawSeg of s.split('/')) {
    const seg = rawSeg.trim();
    if (!seg || seg === '.') continue;
    if (seg === '..' || /[\x00-\x1f]/.test(seg)) {
      throw makeNasError('Đường dẫn gốc WebDAV không được chứa ".." hoặc ký tự điều khiển.', 'NAS_INVALID_PATH', 400);
    }
    segments.push(seg);
  }
  return segments.join('/');
}

export function sanitizeNasRelPath(relRaw, { rejectTraversal = true } = {}) {
  let raw = String(relRaw ?? '').trim();
  if (!raw) return '';

  // Decode percent-encoding up to 2 passes to catch %2e%2e or %2f traversal
  for (let i = 0; i < 2; i++) {
    try {
      const dec = decodeURIComponent(raw);
      if (dec === raw) break;
      raw = dec;
    } catch {
      break;
    }
  }

  if (/[\x00-\x1f]/.test(raw)) {
    throw makeNasError('Đường dẫn chứa ký tự điều khiển không hợp lệ.', 'NAS_SANDBOX_VIOLATION', 403);
  }
  if (rejectTraversal) {
    if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
      throw makeNasError('Từ chối đường dẫn tuyệt đối hoặc ổ đĩa ngoài vùng sandbox NAS.', 'NAS_SANDBOX_VIOLATION', 403);
    }
  }

  const normalized = raw.replace(/\\/g, '/');
  const parts = normalized.split('/');
  const out = [];
  for (const part of parts) {
    const seg = part.trim();
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (rejectTraversal) {
        throw makeNasError('Từ chối truy cập vượt cấp ("..") ra ngoài kho lưu trữ riêng của Local AI.', 'NAS_SANDBOX_VIOLATION', 403);
      }
      continue;
    }
    if (/[<>:"|?*]/.test(seg)) {
      throw makeNasError(`Tên file/thư mục chứa ký tự không hợp lệ: ${seg}`, 'NAS_INVALID_PATH', 400);
    }
    out.push(seg);
  }
  return out.join('/');
}

export function sanitizeNasSlug(raw, fallback = 'default') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[:/\\]+/g, '_')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 80);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function deriveAgentKey({ engine = 'local-ai', model = '', agentKey = '' } = {}) {
  if (agentKey && String(agentKey).trim()) {
    return sanitizeNasSlug(agentKey, 'local-ai');
  }
  const eng = String(engine || 'local-ai').trim().toLowerCase();
  const mod = String(model || '').trim();
  if (eng.startsWith('ecosystem:')) {
    const ecoId = eng.slice('ecosystem:'.length);
    return `ecosystem__${sanitizeNasSlug(ecoId, 'agent')}`;
  }
  if (eng === 'local-ai' || !eng) {
    return mod ? `ollama__${sanitizeNasSlug(mod, 'default')}` : 'ollama__default';
  }
  return mod ? `${sanitizeNasSlug(eng, 'ai')}__${sanitizeNasSlug(mod, 'default')}` : sanitizeNasSlug(eng, 'ai');
}

export function buildIsolatedSpaceRoot({ aiFolder = 'TunLink-AI-Space', nodeId = '', nodeName = '', agentKey = '' } = {}) {
  const safeAiFolder = sanitizeNasRelPath(aiFolder || 'TunLink-AI-Space') || 'TunLink-AI-Space';
  const nodeSlug = sanitizeNasSlug(nodeName || 'node', 'node');
  const shortId = sanitizeNasSlug(String(nodeId || 'local').replace(/^node-/i, ''), 'local').slice(0, 16);
  const nodeFolder = `${nodeSlug}__${shortId}`;
  const agentFolder = sanitizeNasSlug(agentKey || 'default', 'default');
  return `${safeAiFolder}/nodes/${nodeFolder}/agents/${agentFolder}`;
}

export function normalizeSpaceScope(rawScope) {
  const s = String(rawScope || 'private').trim().toLowerCase();
  if (s === 'private+shared-rw' || s === 'shared-rw') return 'private+shared-rw';
  if (s === 'private+shared-ro' || s === 'shared-ro') return 'private+shared-ro';
  return 'private';
}

export function resolveScopedNasPath({ space, drive, area = 'private', relPath = '', write = false } = {}) {
  if (!drive || drive.enabled === false) {
    throw makeNasError('Ổ NAS WebDAV hiện đang tắt.', 'NAS_DRIVE_DISABLED', 403);
  }
  if (drive.allowAiReadWrite === false) {
    throw makeNasError(`Ổ NAS "${drive.name || drive.id}" đang tắt quyền AI đọc/ghi.`, 'NAS_SANDBOX_VIOLATION', 403);
  }
  if (!space || space.enabled === false) {
    throw makeNasError('Phân vùng NAS của Local AI này đang bị khóa hoặc tạm ngưng.', 'NAS_SPACE_DISABLED', 403);
  }

  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  const targetArea = String(area || 'private').toLowerCase() === 'shared' ? 'shared' : 'private';
  const scope = normalizeSpaceScope(space.scope);
  const aiFolder = sanitizeNasRelPath(drive.aiFolder || 'TunLink-AI-Space') || 'TunLink-AI-Space';

  let rootPrefix = '';
  if (targetArea === 'shared') {
    if (scope === 'private') {
      throw makeNasError('Kho AI này ở chế độ riêng tư tuyệt đối (private), không được truy cập thư mục shared/.', 'NAS_SANDBOX_VIOLATION', 403);
    }
    if (write && scope !== 'private+shared-rw') {
      throw makeNasError('Kho AI này chỉ có quyền ĐỌC (read-only) trên thư mục shared/.', 'NAS_SANDBOX_VIOLATION', 403);
    }
    rootPrefix = `${aiFolder}/shared`;
  } else {
    rootPrefix = sanitizeNasRelPath(space.rootRelPath || '', { rejectTraversal: true });
    if (!rootPrefix) {
      throw makeNasError('Phân vùng NAS thiếu đường dẫn rootRelPath hợp lệ.', 'NAS_SANDBOX_VIOLATION', 403);
    }
  }

  const fullRelPath = cleanRel ? `${rootPrefix}/${cleanRel}` : rootPrefix;
  if (fullRelPath !== rootPrefix && !fullRelPath.startsWith(`${rootPrefix}/`)) {
    throw makeNasError('Đường dẫn giải mã vượt ra ngoài phân vùng NAS được cấp phép.', 'NAS_SANDBOX_VIOLATION', 403);
  }

  return {
    area: targetArea,
    scope,
    rootPrefix,
    relPath: cleanRel,
    fullRelPath
  };
}

// =========================================================
// HTTP / HTTPS WebDAV Transport (Basic + RFC Digest Auth)
// =========================================================
function buildTargetUrl(cfg, relPath = '') {
  const rootUrl = normalizeWebdavUrl(cfg.url || cfg.webdavUrl);
  const basePath = normalizeWebdavBasePath(cfg.basePath ?? cfg.webdavBasePath ?? '');
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  const combined = [basePath, cleanRel].filter(Boolean).join('/');
  if (!combined) return `${rootUrl}/`;
  const encoded = combined.split('/').map((s) => encodeURIComponent(s)).join('/');
  return `${rootUrl}/${encoded}`;
}

function parseDigestChallenge(headerVal) {
  const raw = String(headerVal || '').trim();
  if (!/^Digest\s+/i.test(raw)) return null;
  const body = raw.replace(/^Digest\s+/i, '');
  const params = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    params[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
  }
  return params.realm && params.nonce ? params : null;
}

function digestHash(algo, text) {
  const a = String(algo || 'MD5').toUpperCase();
  if (a.startsWith('SHA-256')) return crypto.createHash('sha256').update(text).digest('hex');
  return crypto.createHash('md5').update(text).digest('hex');
}

function buildDigestAuthHeader({ challenge, method, uri, username, password, ncCount = 1 }) {
  const realm = challenge.realm || '';
  const nonce = challenge.nonce || '';
  const algo = String(challenge.algorithm || 'MD5').toUpperCase();
  const qopRaw = String(challenge.qop || '');
  const qopList = qopRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const qop = qopList.includes('auth') ? 'auth' : (qopList[0] || '');
  const nc = String(ncCount).padStart(8, '0');
  const cnonce = crypto.randomBytes(8).toString('hex');

  let ha1 = digestHash(algo, `${username}:${realm}:${password}`);
  if (algo.endsWith('-SESS')) {
    ha1 = digestHash(algo, `${ha1}:${nonce}:${cnonce}`);
  }
  const ha2 = digestHash(algo, `${method.toUpperCase()}:${uri}`);
  const response = qop
    ? digestHash(algo, `${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : digestHash(algo, `${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${username.replace(/"/g, '\\"')}"`,
    `realm="${realm.replace(/"/g, '\\"')}"`,
    `nonce="${nonce.replace(/"/g, '\\"')}"`,
    `uri="${uri}"`,
    `response="${response}"`
  ];
  if (challenge.opaque) parts.push(`opaque="${challenge.opaque}"`);
  if (challenge.algorithm) parts.push(`algorithm=${challenge.algorithm}`);
  if (qop) {
    parts.push(`qop=${qop}`);
    parts.push(`nc=${nc}`);
    parts.push(`cnonce="${cnonce}"`);
  }
  return `Digest ${parts.join(', ')}`;
}

function sendSingleHttpRequest({
  urlStr,
  method = 'GET',
  headers = {},
  body = null,
  allowInsecureTls = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES
}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const isHttps = u.protocol === 'https:';
    const mod = isHttps ? https : http;
    const reqHeaders = { ...headers };
    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      if (!reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
        reqHeaders['Content-Length'] = String(payloadBuf.length);
      }
    }

    const opts = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: method.toUpperCase(),
      headers: reqHeaders,
      timeout: timeoutMs
    };
    if (isHttps && allowInsecureTls) {
      opts.agent = new https.Agent({ rejectUnauthorized: false });
    }

    const req = mod.request(opts, (res) => {
      const chunks = [];
      let total = 0;
      let aborted = false;
      res.on('data', (chunk) => {
        if (aborted) return;
        total += chunk.length;
        if (total > maxResponseBytes) {
          aborted = true;
          req.destroy();
          reject(makeNasError(`Phản hồi từ NAS vượt quá giới hạn ${Math.round(maxResponseBytes / 1024 / 1024)} MB.`, 'NAS_SIZE_LIMIT', 413));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (aborted) return;
        resolve({
          status: res.statusCode || 0,
          headers: res.headers || {},
          body: Buffer.concat(chunks)
        });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(makeNasError(`Kết nối WebDAV NAS quá thời gian (${Math.round(timeoutMs / 1000)}s).`, 'NAS_TIMEOUT', 504));
    });
    req.on('error', (err) => {
      reject(makeNasError(`Lỗi kết nối WebDAV NAS: ${err.message}`, 'NAS_NETWORK_ERROR', 502));
    });

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

export async function webdavRequest(cfg, {
  method = 'GET',
  relPath = '',
  trailingSlash = false,
  headers = {},
  body = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES
} = {}) {
  let targetUrl = buildTargetUrl(cfg, relPath);
  if (trailingSlash && !targetUrl.endsWith('/')) targetUrl += '/';
  const allowInsecureTls = Boolean(cfg.allowInsecureTls);
  const username = String(cfg.username || '');
  const password = String(cfg.password || '');

  const baseHeaders = {
    'User-Agent': 'TunLink-WebDAV/1.0',
    ...headers
  };
  if (username || password) {
    baseHeaders.Authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  }

  let currentUrl = targetUrl;
  let res = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await sendSingleHttpRequest({
      urlStr: currentUrl,
      method,
      headers: baseHeaders,
      body,
      allowInsecureTls,
      timeoutMs,
      maxResponseBytes
    });

    if ([301, 302, 307, 308].includes(res.status) && res.headers.location && hop < MAX_REDIRECTS) {
      const nextUrl = new URL(res.headers.location, currentUrl);
      const curOrigin = new URL(currentUrl).origin;
      if (nextUrl.origin !== curOrigin) break;
      currentUrl = nextUrl.toString();
      continue;
    }
    break;
  }

  // Automatic RFC Digest Auth fallback when Basic returns 401 with Digest challenge
  if (res && res.status === 401 && (username || password)) {
    const wwwAuth = Array.isArray(res.headers['www-authenticate'])
      ? res.headers['www-authenticate'].find((h) => /digest/i.test(h))
      : res.headers['www-authenticate'];
    const challenge = parseDigestChallenge(wwwAuth);
    if (challenge) {
      const u = new URL(currentUrl);
      const digestHeaders = {
        ...baseHeaders,
        Authorization: buildDigestAuthHeader({
          challenge,
          method,
          uri: `${u.pathname}${u.search}`,
          username,
          password
        })
      };
      res = await sendSingleHttpRequest({
        urlStr: currentUrl,
        method,
        headers: digestHeaders,
        body,
        allowInsecureTls,
        timeoutMs,
        maxResponseBytes
      });
    }
  }

  return { ...res, url: currentUrl };
}

// =========================================================
// WebDAV PROPFIND XML Parser (Namespace-agnostic)
// =========================================================
function decodeXmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x')) return String.fromCodePoint(parseInt(ent.slice(2), 16));
    if (ent.startsWith('#')) return String.fromCodePoint(parseInt(ent.slice(1), 10));
    return _;
  });
}

function extractXmlTag(block, localName) {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`, 'i');
  const m = block.match(re);
  return m ? decodeXmlEntities(m[1].trim()) : '';
}

function normalizePathnameForCompare(rawHrefOrUrl) {
  let pathname = String(rawHrefOrUrl || '').trim();
  if (/^https?:\/\//i.test(pathname)) {
    try { pathname = new URL(pathname).pathname; } catch {}
  }
  try { pathname = decodeURIComponent(pathname); } catch {}
  return pathname.replace(/\/+$/, '') || '/';
}

export function parseWebdavPropfindXml(xmlText, requestUrl = '') {
  const xml = String(xmlText || '');
  const reqNorm = requestUrl ? normalizePathnameForCompare(requestUrl) : '';
  const responseRe = /<(?:[a-zA-Z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;

  const entries = [];
  let match;
  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1];
    const hrefRaw = extractXmlTag(block, 'href');
    if (!hrefRaw) continue;
    const normHref = normalizePathnameForCompare(hrefRaw);
    if (reqNorm && normHref === reqNorm) continue; // skip self directory entry

    const propstatMatch = block.match(/<(?:[a-zA-Z0-9_-]+:)?propstat(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?propstat>/i);
    const propBlock = propstatMatch ? propstatMatch[1] : block;
    const statusText = extractXmlTag(propBlock, 'status');
    if (statusText && /\s404\s/.test(statusText)) continue;

    const resourceType = extractXmlTag(propBlock, 'resourcetype');
    const isDirectory = /<(?:[a-zA-Z0-9_-]+:)?collection(?:\s*\/?>|\s)/i.test(resourceType) || hrefRaw.endsWith('/');
    const displayName = extractXmlTag(propBlock, 'displayname');
    const lastSeg = normHref.split('/').filter(Boolean).pop() || '';
    const name = displayName || lastSeg;
    if (!name) continue;

    const sizeRaw = extractXmlTag(propBlock, 'getcontentlength');
    const size = isDirectory ? 0 : (Number(sizeRaw) || 0);
    const lastModRaw = extractXmlTag(propBlock, 'getlastmodified');
    let modifiedAt = '';
    if (lastModRaw) {
      const ts = Date.parse(lastModRaw);
      if (!Number.isNaN(ts)) modifiedAt = new Date(ts).toISOString();
    }
    const mimeType = extractXmlTag(propBlock, 'getcontenttype');

    entries.push({
      name,
      href: hrefRaw,
      isDirectory,
      size,
      modifiedAt,
      mimeType
    });
  }

  entries.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)));
  return entries;
}

// =========================================================
// High-Level WebDAV Operations
// =========================================================
const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:resourcetype/>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:getcontenttype/>
  </D:prop>
</D:propfind>`;

export async function testWebdavConnection(cfg) {
  const startedAt = Date.now();
  const baseUrl = buildTargetUrl(cfg, '');

  const optRes = await webdavRequest(cfg, {
    method: 'OPTIONS',
    relPath: '',
    trailingSlash: true,
    timeoutMs: 12000
  });

  if (optRes.status === 401 || optRes.status === 403) {
    throw makeNasError(`Xác thực NAS WebDAV thất bại (HTTP ${optRes.status}) — kiểm tra lại tài khoản/mật khẩu.`, 'NAS_AUTH_FAILED', 401);
  }

  const propRes = await webdavRequest(cfg, {
    method: 'PROPFIND',
    relPath: '',
    trailingSlash: true,
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8'
    },
    body: PROPFIND_BODY,
    timeoutMs: 15000
  });

  if (propRes.status === 401 || propRes.status === 403) {
    throw makeNasError(`NAS từ chối truy cập WebDAV (HTTP ${propRes.status}).`, 'NAS_AUTH_FAILED', 401);
  }
  if (propRes.status === 404) {
    throw makeNasError('Đường dẫn gốc (Base Path) trên WebDAV NAS không tồn tại (404).', 'NAS_NOT_FOUND', 404);
  }
  if (propRes.status < 200 || propRes.status >= 400) {
    throw makeNasError(`NAS WebDAV trả về lỗi HTTP ${propRes.status}.`, 'NAS_HTTP_ERROR', 502);
  }

  return {
    ok: true,
    status: propRes.status,
    latencyMs: Date.now() - startedAt,
    baseUrl,
    davHeader: String(optRes.headers?.dav || propRes.headers?.dav || ''),
    serverHeader: String(optRes.headers?.server || propRes.headers?.server || '')
  };
}

export async function webdavEnsureDir(cfg, relPath) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  if (!cleanRel) return { ok: true, path: '' };

  const segments = cleanRel.split('/').filter(Boolean);
  let acc = '';
  for (const seg of segments) {
    acc = acc ? `${acc}/${seg}` : seg;
    const res = await webdavRequest(cfg, {
      method: 'MKCOL',
      relPath: acc,
      trailingSlash: true
    });
    // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (exists on some servers)
    if (res.status === 201 || res.status === 200 || res.status === 204 || res.status === 405) {
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw makeNasError(`Không đủ quyền tạo thư mục "${acc}" trên NAS (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
    }
    if (res.status >= 400) {
      // Check via PROPFIND Depth 0 whether folder already exists
      const check = await webdavRequest(cfg, {
        method: 'PROPFIND',
        relPath: acc,
        trailingSlash: true,
        headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
        body: PROPFIND_BODY
      }).catch(() => null);
      if (check && (check.status === 207 || check.status === 200)) continue;
      throw makeNasError(`Không tạo được thư mục "${acc}" trên NAS (HTTP ${res.status}).`, 'NAS_MKCOL_FAILED', 502);
    }
  }
  return { ok: true, path: cleanRel };
}

export async function webdavList(cfg, relPath = '', { baseRelPrefix = '' } = {}) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  const res = await webdavRequest(cfg, {
    method: 'PROPFIND',
    relPath: cleanRel,
    trailingSlash: true,
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8'
    },
    body: PROPFIND_BODY
  });

  if (res.status === 401 || res.status === 403) {
    throw makeNasError(`NAS từ chối duyệt thư mục (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
  }
  if (res.status === 404) {
    throw makeNasError(`Thư mục không tồn tại trên NAS: ${cleanRel || '/'}`, 'NAS_NOT_FOUND', 404);
  }
  if (res.status < 200 || res.status >= 400) {
    throw makeNasError(`Lỗi duyệt thư mục NAS (HTTP ${res.status}).`, 'NAS_HTTP_ERROR', 502);
  }

  const rawEntries = parseWebdavPropfindXml(res.body.toString('utf8'), res.url);
  const normPrefix = sanitizeNasRelPath(baseRelPrefix, { rejectTraversal: false });
  return rawEntries.map((e) => {
    const fullPath = cleanRel ? `${cleanRel}/${e.name}` : e.name;
    let displayRel = fullPath;
    if (normPrefix && fullPath.startsWith(`${normPrefix}/`)) {
      displayRel = fullPath.slice(normPrefix.length + 1);
    } else if (normPrefix && fullPath === normPrefix) {
      displayRel = '';
    }
    return {
      id: displayRel || e.name,
      name: e.name,
      path: displayRel || e.name,
      isDirectory: e.isDirectory,
      size: e.size,
      modifiedAt: e.modifiedAt,
      mimeType: e.mimeType
    };
  });
}

export async function webdavReadFile(cfg, relPath, { asBuffer = false, maxBytes = DEFAULT_MAX_RESPONSE_BYTES } = {}) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  if (!cleanRel) throw makeNasError('Thiếu đường dẫn file cần đọc trên NAS.', 'NAS_INVALID_PATH', 400);

  const res = await webdavRequest(cfg, {
    method: 'GET',
    relPath: cleanRel,
    maxResponseBytes: maxBytes
  });
  if (res.status === 401 || res.status === 403) {
    throw makeNasError(`NAS từ chối đọc file "${cleanRel}" (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
  }
  if (res.status === 404) {
    throw makeNasError(`Không tìm thấy file trên NAS: ${cleanRel}`, 'NAS_NOT_FOUND', 404);
  }
  if (res.status < 200 || res.status >= 300) {
    throw makeNasError(`Lỗi đọc file NAS "${cleanRel}" (HTTP ${res.status}).`, 'NAS_HTTP_ERROR', 502);
  }
  const name = cleanRel.split('/').pop() || 'file';
  if (asBuffer) return { ok: true, name, size: res.body.length, buffer: res.body };
  return { ok: true, name, size: res.body.length, content: res.body.toString('utf8') };
}

export async function webdavWriteFile(cfg, relPath, contentOrBuf, { mimeType = 'application/octet-stream' } = {}) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  if (!cleanRel) throw makeNasError('Thiếu đường dẫn file đích trên NAS.', 'NAS_INVALID_PATH', 400);

  const parts = cleanRel.split('/');
  parts.pop();
  if (parts.length > 0) {
    await webdavEnsureDir(cfg, parts.join('/'));
  }

  const buf = Buffer.isBuffer(contentOrBuf) ? contentOrBuf : Buffer.from(String(contentOrBuf ?? ''), 'utf8');
  const res = await webdavRequest(cfg, {
    method: 'PUT',
    relPath: cleanRel,
    headers: { 'Content-Type': mimeType },
    body: buf
  });
  if (res.status === 401 || res.status === 403) {
    throw makeNasError(`NAS từ chối ghi file "${cleanRel}" (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
  }
  if (res.status < 200 || res.status >= 300) {
    throw makeNasError(`Lỗi ghi file lên NAS "${cleanRel}" (HTTP ${res.status}).`, 'NAS_HTTP_ERROR', 502);
  }
  return { ok: true, path: cleanRel, size: buf.length };
}

export async function webdavDelete(cfg, relPath) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  if (!cleanRel) throw makeNasError('Không thể xóa thư mục gốc NAS.', 'NAS_SANDBOX_VIOLATION', 403);

  let res = await webdavRequest(cfg, { method: 'DELETE', relPath: cleanRel });
  if (res.status === 409 || res.status === 405) {
    res = await webdavRequest(cfg, { method: 'DELETE', relPath: cleanRel, trailingSlash: true });
  }
  if (res.status === 404) return { ok: true, deleted: cleanRel, alreadyMissing: true };
  if (res.status === 401 || res.status === 403) {
    throw makeNasError(`NAS từ chối xóa "${cleanRel}" (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
  }
  if (res.status < 200 || res.status >= 300) {
    throw makeNasError(`Lỗi xóa mục trên NAS "${cleanRel}" (HTTP ${res.status}).`, 'NAS_HTTP_ERROR', 502);
  }
  return { ok: true, deleted: cleanRel };
}

function streamPutFromFile({ urlStr, localFilePath, size, headers, allowInsecureTls, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const isHttps = u.protocol === 'https:';
    const mod = isHttps ? https : http;
    const reqHeaders = {
      ...headers,
      'Content-Length': String(size)
    };
    const opts = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: 'PUT',
      headers: reqHeaders,
      timeout: timeoutMs
    };
    if (isHttps && allowInsecureTls) {
      opts.agent = new https.Agent({ rejectUnauthorized: false });
    }

    const req = mod.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          headers: res.headers || {},
          body: Buffer.concat(chunks)
        });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(makeNasError(`Upload stream tới WebDAV NAS quá thời gian (${Math.round(timeoutMs / 1000)}s).`, 'NAS_TIMEOUT', 504));
    });
    req.on('error', (err) => {
      reject(makeNasError(`Lỗi upload stream tới WebDAV NAS: ${err.message}`, 'NAS_NETWORK_ERROR', 502));
    });

    const rs = fs.createReadStream(localFilePath);
    rs.on('error', (err) => {
      req.destroy();
      reject(makeNasError(`Lỗi đọc file tạm khi upload lên NAS: ${err.message}`, 'NAS_IO_ERROR', 500));
    });
    rs.pipe(req);
  });
}

export async function webdavWriteStream(
  cfg,
  relPath,
  localFilePath,
  { mimeType = 'application/octet-stream', timeoutMs = 600000 } = {}
) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  if (!cleanRel) throw makeNasError('Thiếu đường dẫn file đích trên NAS.', 'NAS_INVALID_PATH', 400);
  if (!localFilePath || !fs.existsSync(localFilePath)) {
    throw makeNasError(`File nguồn không tồn tại để đẩy lên NAS: ${localFilePath}`, 'NAS_IO_ERROR', 404);
  }
  const size = fs.statSync(localFilePath).size;

  const parts = cleanRel.split('/');
  parts.pop();
  if (parts.length > 0) {
    await webdavEnsureDir(cfg, parts.join('/'));
  }

  const targetUrl = buildTargetUrl(cfg, cleanRel);
  const allowInsecureTls = Boolean(cfg.allowInsecureTls);
  const username = String(cfg.username || '');
  const password = String(cfg.password || '');
  const baseHeaders = {
    'User-Agent': 'TunLink-WebDAV/1.0',
    'Content-Type': mimeType
  };
  if (username || password) {
    baseHeaders.Authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  }

  let res = await streamPutFromFile({
    urlStr: targetUrl,
    localFilePath,
    size,
    headers: baseHeaders,
    allowInsecureTls,
    timeoutMs
  });

  if (res.status === 401 && (username || password)) {
    const wwwAuth = Array.isArray(res.headers['www-authenticate'])
      ? res.headers['www-authenticate'].find((h) => /digest/i.test(h))
      : res.headers['www-authenticate'];
    const challenge = parseDigestChallenge(wwwAuth);
    if (challenge) {
      const u = new URL(targetUrl);
      res = await streamPutFromFile({
        urlStr: targetUrl,
        localFilePath,
        size,
        headers: {
          ...baseHeaders,
          Authorization: buildDigestAuthHeader({
            challenge,
            method: 'PUT',
            uri: `${u.pathname}${u.search}`,
            username,
            password
          })
        },
        allowInsecureTls,
        timeoutMs
      });
    }
  }

  if (res.status === 401 || res.status === 403) {
    throw makeNasError(`NAS từ chối ghi stream "${cleanRel}" (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
  }
  if (res.status < 200 || res.status >= 300) {
    throw makeNasError(`Lỗi ghi file stream lên NAS "${cleanRel}" (HTTP ${res.status}).`, 'NAS_HTTP_ERROR', 502);
  }
  return { ok: true, path: cleanRel, size };
}

function streamGetToFile({ urlStr, localFilePath, headers, allowInsecureTls, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const isHttps = u.protocol === 'https:';
    const mod = isHttps ? https : http;
    const opts = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      headers,
      timeout: timeoutMs
    };
    if (isHttps && allowInsecureTls) {
      opts.agent = new https.Agent({ rejectUnauthorized: false });
    }

    const req = mod.request(opts, (res) => {
      const status = res.statusCode || 0;
      if (status < 200 || status >= 300) {
        res.resume();
        resolve({ status, headers: res.headers || {}, size: 0 });
        return;
      }

      fs.mkdirSync(path.dirname(localFilePath), { recursive: true });
      const ws = fs.createWriteStream(localFilePath);
      let written = 0;
      let failed = false;

      const failCleanup = (err) => {
        if (failed) return;
        failed = true;
        res.destroy();
        ws.destroy();
        try { if (fs.existsSync(localFilePath)) fs.unlinkSync(localFilePath); } catch {}
        reject(err);
      };

      res.on('data', (chunk) => {
        if (failed) return;
        written += chunk.length;
        if (maxBytes > 0 && written > maxBytes) {
          failCleanup(makeNasError(`File từ NAS vượt quá giới hạn ${Math.round(maxBytes / 1024 / 1024)} MB.`, 'NAS_SIZE_LIMIT', 413));
          return;
        }
        if (!ws.write(chunk)) {
          res.pause();
          ws.once('drain', () => res.resume());
        }
      });

      res.on('end', () => {
        if (failed) return;
        ws.end(() => {
          resolve({ status, headers: res.headers || {}, size: written });
        });
      });

      res.on('error', (err) => failCleanup(makeNasError(`Lỗi tải stream từ NAS: ${err.message}`, 'NAS_NETWORK_ERROR', 502)));
      ws.on('error', (err) => failCleanup(makeNasError(`Lỗi ghi file cục bộ từ NAS: ${err.message}`, 'NAS_IO_ERROR', 500)));
    });

    req.on('timeout', () => {
      req.destroy();
      reject(makeNasError(`Tải file từ WebDAV NAS quá thời gian (${Math.round(timeoutMs / 1000)}s).`, 'NAS_TIMEOUT', 504));
    });
    req.on('error', (err) => {
      reject(makeNasError(`Lỗi kết nối tải file từ WebDAV NAS: ${err.message}`, 'NAS_NETWORK_ERROR', 502));
    });
    req.end();
  });
}

export async function webdavDownloadToFile(
  cfg,
  relPath,
  localFilePath,
  { timeoutMs = 300000, maxBytes = 2 * 1024 * 1024 * 1024 } = {}
) {
  const cleanRel = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  if (!cleanRel) throw makeNasError('Thiếu đường dẫn file cần tải trên NAS.', 'NAS_INVALID_PATH', 400);

  let currentUrl = buildTargetUrl(cfg, cleanRel);
  const allowInsecureTls = Boolean(cfg.allowInsecureTls);
  const username = String(cfg.username || '');
  const password = String(cfg.password || '');
  const baseHeaders = { 'User-Agent': 'TunLink-WebDAV/1.0' };
  if (username || password) {
    baseHeaders.Authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  }

  let res = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await streamGetToFile({
      urlStr: currentUrl,
      localFilePath,
      headers: baseHeaders,
      allowInsecureTls,
      timeoutMs,
      maxBytes
    });
    if ([301, 302, 307, 308].includes(res.status) && res.headers.location && hop < MAX_REDIRECTS) {
      const nextUrl = new URL(res.headers.location, currentUrl);
      if (nextUrl.origin !== new URL(currentUrl).origin) break;
      currentUrl = nextUrl.toString();
      continue;
    }
    break;
  }

  if (res && res.status === 401 && (username || password)) {
    const wwwAuth = Array.isArray(res.headers['www-authenticate'])
      ? res.headers['www-authenticate'].find((h) => /digest/i.test(h))
      : res.headers['www-authenticate'];
    const challenge = parseDigestChallenge(wwwAuth);
    if (challenge) {
      const u = new URL(currentUrl);
      res = await streamGetToFile({
        urlStr: currentUrl,
        localFilePath,
        headers: {
          ...baseHeaders,
          Authorization: buildDigestAuthHeader({
            challenge,
            method: 'GET',
            uri: `${u.pathname}${u.search}`,
            username,
            password
          })
        },
        allowInsecureTls,
        timeoutMs,
        maxBytes
      });
    }
  }

  if (res.status === 401 || res.status === 403) {
    throw makeNasError(`NAS từ chối tải file "${cleanRel}" (HTTP ${res.status}).`, 'NAS_AUTH_FAILED', res.status);
  }
  if (res.status === 404) {
    throw makeNasError(`Không tìm thấy file trên NAS: ${cleanRel}`, 'NAS_NOT_FOUND', 404);
  }
  if (res.status < 200 || res.status >= 300) {
    throw makeNasError(`Lỗi tải file NAS "${cleanRel}" (HTTP ${res.status}).`, 'NAS_HTTP_ERROR', 502);
  }
  return { ok: true, path: cleanRel, localPath: localFilePath, size: res.size };
}

export async function webdavListRecursive(cfg, relPath = '', { maxDepth = 4, maxFiles = 200 } = {}) {
  const rootClean = sanitizeNasRelPath(relPath, { rejectTraversal: true });
  const results = [];

  async function walk(curFullPath, depth) {
    if (depth > maxDepth || results.length >= maxFiles) return;
    const entries = await webdavList(cfg, curFullPath, { baseRelPrefix: rootClean });
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      const childFull = curFullPath ? `${curFullPath}/${ent.name}` : ent.name;
      const rel = rootClean && childFull.startsWith(`${rootClean}/`)
        ? childFull.slice(rootClean.length + 1)
        : ent.path;
      if (ent.isDirectory) {
        if (ent.name === '_ai-output') continue; // skip previous AI output mirror when hydrating inputs
        results.push({
          relPath: rel,
          fullRelPath: childFull,
          name: ent.name,
          isDirectory: true,
          size: 0,
          modifiedAt: ent.modifiedAt || ''
        });
        await walk(childFull, depth + 1);
      } else {
        results.push({
          relPath: rel,
          fullRelPath: childFull,
          name: ent.name,
          isDirectory: false,
          size: Number(ent.size || 0),
          modifiedAt: ent.modifiedAt || ''
        });
      }
    }
  }

  await walk(rootClean, 0);
  return results;
}

// =========================================================
// Swarm Peer Encrypted Envelope Helpers
// =========================================================
function derivePeerNasKey(peerToken) {
  const tok = String(peerToken || '').trim();
  if (!tok) throw makeNasError('Thiếu peerToken để mã hóa cấu hình NAS.', 'NAS_SYNC_NO_KEY', 400);
  return crypto.createHash('sha256').update(`${tok}:tunlink-nas-sync-v1`).digest();
}

export function encryptForPeer(plainText, peerToken) {
  const text = String(plainText ?? '');
  if (!text) return '';
  const key = derivePeerNasKey(peerToken);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `peer-enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptFromPeer(stored, peerToken) {
  const s = String(stored || '');
  if (!s) return '';
  if (!s.startsWith('peer-enc:v1:')) return '';
  const parts = s.split(':');
  if (parts.length !== 5) return '';
  try {
    const key = derivePeerNasKey(peerToken);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[2], 'hex'));
    decipher.setAuthTag(Buffer.from(parts[3], 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(parts[4], 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

// =========================================================
// Local AI Reply NAS Action Directive Extractor
// =========================================================
const VALID_NAS_OPS = new Set(['list', 'browse', 'read', 'write', 'append', 'mkdir', 'delete']);

export function extractNasActionsFromReply(replyText, maxActions = 5) {
  const text = String(replyText || '');
  if (!text) return [];
  const actions = [];

  const pushParsed = (rawJson) => {
    if (actions.length >= maxActions) return;
    try {
      const parsed = JSON.parse(rawJson.trim());
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        if (actions.length >= maxActions) break;
        if (!item || typeof item !== 'object') continue;
        const opRaw = String(item.op || item.action || '').trim().toLowerCase();
        const op = opRaw === 'browse' ? 'list' : opRaw;
        if (!VALID_NAS_OPS.has(op)) continue;
        actions.push({
          op,
          area: String(item.area || 'private').toLowerCase() === 'shared' ? 'shared' : 'private',
          path: String(item.path ?? '').trim(),
          content: item.content !== undefined ? String(item.content) : ''
        });
      }
    } catch {
      // ignore malformed directive block
    }
  };

  const fenceRe = /```nas-action\s*\r?\n([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(text)) !== null) {
    pushParsed(m[1]);
  }

  const tagRe = /\[NAS_ACTION\]([\s\S]*?)\[\/NAS_ACTION\]/gi;
  while ((m = tagRe.exec(text)) !== null) {
    pushParsed(m[1]);
  }

  return actions;
}

const FOLDER_NOISE_WORDS = new Set([
  'nas', 'ai', 'file', 'files', 'folder', 'dir', 'directory', 'thu', 'muc', 'cua', 'tren', 'trong',
  'cho', 'anh', 'giup', 'nay', 'do', 'kia', 'moi', 'tat', 'ca', 'the', 'this', 'that', 'my', 'your'
]);

export function extractNasFolderCandidatesFromText(text = '') {
  const src = String(text || '').trim();
  if (!src) return [];
  const candidates = [];
  const seen = new Set();

  const pushCand = (raw) => {
    const clean = String(raw || '')
      .trim()
      .replace(/^["'`«(\[]+|["'`»)\],.!?;:]+$/g, '')
      .replace(/^\/+|\/+$/g, '');
    if (!clean || clean.length < 2 || clean.length > 120) return;
    if (/^[a-zA-Z]:/.test(clean) || clean.includes('..') || /^https?:/i.test(clean)) return;
    const lower = clean.toLowerCase();
    if (FOLDER_NOISE_WORDS.has(lower)) return;
    if (!seen.has(lower)) {
      seen.add(lower);
      candidates.push(clean);
    }
  };

  // 1. Explicit nas:<folder> or nas://<folder>
  const explicitRe = /nas:\/\/?([a-zA-Z0-9._\-\/]+)/gi;
  let m;
  while ((m = explicitRe.exec(src)) !== null) {
    pushCand(m[1]);
  }

  // 2. Keyword phrases: folder / thư mục / directory [trên NAS] [:|=] <name>
  const phraseRe = /(?:folder|thư\s*mục|thu\s*muc|directory|dir)\s*(?:trên\s*nas|trên|on\s*nas|nas)?\s*(?:tên\s*là|tên|là|named|=|:)?\s*["'`«]?([a-zA-Z0-9._\-\/]{2,100})["'`»]?/gi;
  while ((m = phraseRe.exec(src)) !== null) {
    pushCand(m[1]);
  }

  // 3. Backtick or quoted identifiers when prompt mentions NAS or folder
  if (/\b(nas|webdav|folder|thư\s*mục|thu\s*muc|drops?)\b/i.test(src)) {
    const quotedRe = /[`"']([a-zA-Z0-9._\-\/]{2,100})[`"']/g;
    while ((m = quotedRe.exec(src)) !== null) {
      pushCand(m[1]);
    }
  }

  return candidates;
}
