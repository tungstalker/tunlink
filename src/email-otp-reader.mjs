import tls from 'node:tls';

export function decodeMimeWord(str = '') {
  return String(str || '').replace(/=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi, (_, charset, enc, payload) => {
    try {
      if (String(enc).toUpperCase() === 'B') {
        return Buffer.from(payload, 'base64').toString('utf8');
      }
      const qp = payload
        .replace(/_/g, ' ')
        .replace(/=([0-9A-Fa-f]{2})/g, (__, hex) => String.fromCharCode(parseInt(hex, 16)));
      return Buffer.from(qp, 'latin1').toString('utf8');
    } catch {
      return payload;
    }
  });
}

export function decodeTransferBody(raw = '', encoding = '') {
  const s = String(raw || '');
  const enc = String(encoding || '').trim().toLowerCase();
  try {
    if (enc === 'base64') {
      return Buffer.from(s.replace(/\s+/g, ''), 'base64').toString('utf8');
    }
    if (enc === 'quoted-printable') {
      const cleaned = s.replace(/=\r?\n/g, '');
      const bytes = [];
      for (let i = 0; i < cleaned.length; i++) {
        if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
          bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
          i += 2;
        } else {
          bytes.push(cleaned.charCodeAt(i));
        }
      }
      return Buffer.from(bytes).toString('utf8');
    }
  } catch {}
  return s;
}

function stripHtmlTags(raw = '') {
  let text = String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/&#(?:8203|8204|8205|65279);|&(?:zwj|zwnj);/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&quot;/gi, '"');
  // Collapse split single-digit inline tags (e.g. <span>4</span><span>8</span>... -> 48...)
  let prev;
  do {
    prev = text;
    text = text.replace(/>(\d+)<\/(?:span|b|strong|font|em|td|div)>\s*<(?:span|b|strong|font|em|td|div)[^>]*>(?=\d)/gi, '>$1');
  } while (text !== prev);
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractOtpFromEmailText({ subject = '', from = '', body = '', snippet = '' } = {}) {
  const rawCombined = [subject, snippet, body].filter(Boolean).join('\n');
  const plain = /<html|<body|<div|<p\b/i.test(rawCombined) ? stripHtmlTags(rawCombined) : rawCombined;

  // Extract direct verification URL if present
  let verifyUrl = '';
  const urlMatches = rawCombined.match(/https?:\/\/[^\s"'<>()]+/gi) || [];
  for (const u of urlMatches) {
    if (/(verify|confirm|auth|signin|sign-in|activate|magic|token|otp|challenge)/i.test(u)) {
      verifyUrl = u.replace(/[.,;!?]+$/, '');
      break;
    }
  }

  // Strip URLs and hex colors so numeric tokens inside query params or CSS aren't mistaken for OTPs
  const cleanText = plain
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/#[0-9a-f]{3,8}\b/gi, ' ');

  const isLikelyYear = (digits) => /^(199\d|20[0-3]\d)$/.test(digits);

  // Pass 1: Google G-XXXXXX format
  const gMatch = cleanText.match(/\bG-(\d{6})\b/i);
  if (gMatch) {
    return { code: gMatch[1], verifyUrl, confidence: 'high', from, subject };
  }

  // Pass 2: Explicit OTP keyword near 4-8 digit code (supports Vietnamese "Mã xác minh của bạn là: ...")
  const ctxPatterns = [
    /(?:mã\s*(?:xác\s*(?:minh|thực|nhận)|otp|bảo\s*mật|đăng\s*nhập)|otp(?:\s*code)?|verification\s*code|security\s*code|sign-?in\s*code|passcode|login\s*code|one-?time\s*(?:code|password)|your\s*code|verify\s*code)(?:\s+(?:của\s+bạn|tài\s+khoản|đăng\s+nhập))?\s*(?:is|là|:|-|=|\s){0,12}([0-9]{4,8})\b/i,
    /\b([0-9]{6})\b(?=\s*(?:is\s+your\s+(?:verification|security|login|otp|confirmation)|là\s+mã))/i
  ];
  for (const rx of ctxPatterns) {
    const m = cleanText.match(rx);
    if (m && m[1] && !isLikelyYear(m[1])) {
      return { code: m[1], verifyUrl, confidence: 'high', from, subject };
    }
  }

  // Pass 3: Standalone 6-digit code in emails that mention verification/login in subject/body
  if (/(otp|verify|verification|code|mã|xác\s*minh|xác\s*thực|đăng\s*nhập|sign\s*in|security)/i.test(cleanText)) {
    const sixMatches = cleanText.match(/\b(\d{6})\b/g) || [];
    for (const c of sixMatches) {
      if (!isLikelyYear(c)) {
        return { code: c, verifyUrl, confidence: 'medium', from, subject };
      }
    }
    const fourToEight = cleanText.match(/\b(\d{4,8})\b/g) || [];
    for (const c of fourToEight) {
      if (!isLikelyYear(c)) {
        return { code: c, verifyUrl, confidence: 'medium', from, subject };
      }
    }
  }

  return { code: '', verifyUrl, confidence: verifyUrl ? 'medium' : 'none', from, subject };
}

class SimpleImapClient {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.tagCounter = 0;
    this.pending = null;
    socket.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      this._process();
    });
    socket.on('error', (err) => {
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        p.reject(err);
      }
    });
    socket.on('close', () => {
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        p.reject(new Error('Kết nối IMAP đã đóng.'));
      }
    });
  }

  _process() {
    if (!this.pending) return;
    if (this.pending.waitGreeting) {
      const nl = this.buffer.indexOf('\r\n');
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 2);
        const p = this.pending;
        this.pending = null;
        p.resolve(line);
      }
      return;
    }
    const { tag } = this.pending;
    const rx = new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`, 'i');
    const m = this.buffer.match(rx);
    if (m) {
      const endIdx = m.index + m[0].length;
      const chunk = this.buffer.slice(0, endIdx);
      this.buffer = this.buffer.slice(endIdx);
      const p = this.pending;
      this.pending = null;
      if (String(m[1]).toUpperCase() !== 'OK') {
        p.reject(new Error(`IMAP ${tag} failed: ${m[0].trim()}`));
      } else {
        p.resolve(chunk);
      }
    }
  }

  waitGreeting(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new Error('Timeout chờ phản hồi IMAP.'));
      }, timeoutMs);
      this.pending = {
        waitGreeting: true,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      };
      this._process();
    });
  }

  command(cmd, timeoutMs = 12000) {
    this.tagCounter += 1;
    const tag = `T${this.tagCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new Error(`Timeout lệnh IMAP (${cmd.split(' ')[0]}).`));
      }, timeoutMs);
      this.pending = {
        tag,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      };
      this.socket.write(`${tag} ${cmd}\r\n`);
    });
  }
}

function quoteImapString(str) {
  return `"${String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function escapeRegExp(str = '') {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function decodeMimeMultipartBody(raw = '', topCte = '') {
  const s = String(raw || '');
  // Detect MIME boundaries present in the body itself (e.g. --000000000000abcdef...)
  const boundaryMatches = s.match(/--([A-Za-z0-9'()+_,-./:=?]{4,70})\r?\nContent-/g) || [];
  if (boundaryMatches.length === 0) {
    return decodeTransferBody(s, topCte);
  }
  const boundaries = [...new Set(boundaryMatches.map((m) => m.replace(/^--/, '').replace(/\r?\nContent-$/, '').trim()))];
  const plainParts = [];
  const htmlParts = [];

  for (const boundary of boundaries) {
    const splitRx = new RegExp(`--${escapeRegExp(boundary)}(?:--)?\\r?\\n?`);
    const segments = s.split(splitRx);
    for (const seg of segments) {
      if (!seg || !/Content-Type:|Content-Transfer-Encoding:/i.test(seg)) continue;
      const headerSep = seg.match(/\r?\n\r?\n/);
      if (!headerSep) continue;
      const hdrText = seg.slice(0, headerSep.index);
      const bodyRaw = seg.slice(headerSep.index + headerSep[0].length).replace(/\r?\n--[^\r\n]*--[\s\S]*$/, '');
      const ctMatch = hdrText.match(/^Content-Type:\s*([^\r\n;]+)/im);
      const ct = ctMatch ? ctMatch[1].trim().toLowerCase() : '';
      if (ct.startsWith('multipart/')) {
        const nested = decodeMimeMultipartBody(bodyRaw, '');
        if (nested) plainParts.push(nested);
        continue;
      }
      if (ct && !ct.startsWith('text/plain') && !ct.startsWith('text/html')) {
        continue;
      }
      const dispMatch = hdrText.match(/^Content-Disposition:\s*([^\r\n;]+)/im);
      if (dispMatch && dispMatch[1].trim().toLowerCase() === 'attachment') continue;
      const cteMatch = hdrText.match(/^Content-Transfer-Encoding:\s*([^\r\n]+)/im);
      const partCte = cteMatch ? cteMatch[1].trim() : '';
      const decoded = decodeTransferBody(bodyRaw, partCte);
      if (!decoded) continue;
      if (ct.startsWith('text/html')) htmlParts.push(decoded);
      else plainParts.push(decoded);
    }
  }

  const combined = [...plainParts, ...htmlParts].filter(Boolean).join('\n\n').trim();
  return combined || decodeTransferBody(s, topCte);
}

export function parseImapFetchBlocks(rawResp = '') {
  const blocks = String(rawResp || '').split(/(?:^|\r\n)\* \d+ FETCH \(/i);
  const items = [];
  for (const b of blocks) {
    if (!/Subject:|From:|Date:|BODY\[TEXT\]/i.test(b)) continue;
    const pickHdr = (name) => {
      const m = b.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'));
      return decodeMimeWord(m ? m[1].trim() : '');
    };
    const subject = pickHdr('Subject') || '(Không có tiêu đề)';
    const from = pickHdr('From');
    const date = pickHdr('Date');
    const cte = pickHdr('Content-Transfer-Encoding');
    const textIdx = b.search(/BODY\[TEXT\](?:<\d+>)?\s*\{\d+\}\r\n/i);
    let body = '';
    if (textIdx >= 0) {
      const after = b.slice(textIdx).replace(/^BODY\[TEXT\](?:<\d+>)?\s*\{\d+\}\r\n/i, '');
      body = decodeMimeMultipartBody(after.slice(0, 32768), cte);
    } else {
      const parts = b.split(/\r\n\r\n/);
      body = parts.length > 1 ? decodeMimeMultipartBody(parts.slice(1).join('\n\n').slice(0, 32768), cte) : '';
    }
    items.push({ subject, from, date, body, snippet: body.slice(0, 260) });
  }
  return items.reverse();
}

export async function fetchRecentEmailsViaImap({
  host = 'imap.gmail.com',
  port = 993,
  email = '',
  password = '',
  maxMessages = 8,
  timeoutMs = 15000
} = {}) {
  const cleanEmail = String(email || '').trim();
  const cleanPass = String(password || '');
  if (!cleanEmail || !cleanPass) {
    throw new Error('Thiếu Email hoặc Gmail App Password để kết nối IMAP.');
  }
  const socket = tls.connect({
    host: String(host || 'imap.gmail.com').trim(),
    port: Number(port || 993),
    servername: String(host || 'imap.gmail.com').trim(),
    timeout: timeoutMs
  });

  const client = new SimpleImapClient(socket);
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        socket.removeListener('secureConnect', onConnect);
        socket.removeListener('error', onError);
      };
      const onConnect = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Không kết nối được ${host}:${port}.`));
      }, timeoutMs);
      socket.once('secureConnect', onConnect);
      socket.once('error', onError);
    });
    await client.waitGreeting(timeoutMs);
    await client.command(`LOGIN ${quoteImapString(cleanEmail)} ${quoteImapString(cleanPass)}`, timeoutMs);
    const exam = await client.command('EXAMINE INBOX', timeoutMs);
    const existsMatch = exam.match(/\* (\d+) EXISTS/i);
    const total = existsMatch ? Number(existsMatch[1]) : 0;
    if (!total || total <= 0) {
      await client.command('LOGOUT', 4000).catch(() => {});
      return [];
    }
    const count = Math.max(1, Math.min(15, Number(maxMessages) || 8));
    const startSeq = Math.max(1, total - count + 1);
    const fetchRaw = await client.command(
      `FETCH ${startSeq}:${total} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT]<0.32768>)`,
      timeoutMs
    );
    await client.command('LOGOUT', 4000).catch(() => {});
    return parseImapFetchBlocks(fetchRaw);
  } finally {
    try { socket.end(); } catch {}
    try { socket.destroy(); } catch {}
  }
}

/**
 * Reads the latest verification OTP or confirmation link for a granted account via Gmail OAuth2, IMAP App Password, or Android Notification Bridge.
 */
export async function readLatestOtpForAccount({
  account,
  cloudHub = null,
  senderFilter = '',
  subjectFilter = '',
  withinMinutes = 25,
  requestedBy = 'user',
  imapFetcher = null,
  androidNotificationsFetcher = null
} = {}) {
  if (!account || !account.accountEmail) {
    throw new Error('Không tìm thấy tài khoản email để đọc mã OTP.');
  }
  if (requestedBy === 'ai' && account.allowAiOtpRead === false) {
    throw new Error(`Tài khoản ${account.accountEmail} đang tắt quyền cho AI tự đọc mã OTP.`);
  }

  const cleanEmail = String(account.accountEmail).trim().toLowerCase();
  const sFilter = String(senderFilter || '').trim().toLowerCase();
  const subFilter = String(subjectFilter || '').trim().toLowerCase();
  const cutoffMs = Date.now() - Math.max(1, Number(withinMinutes) || 25) * 60 * 1000;

  let messages = [];
  let source = '';
  let oauthError = '';

  // Priority 1: CloudHub Gmail OAuth2
  if (cloudHub && typeof cloudHub.listRecentGmailMessages === 'function') {
    const ch = (cloudHub.vault?.channels || []).find(
      (c) => c.kind === 'gmail' && c.enabled !== false && String(c.config?.email || '').trim().toLowerCase() === cleanEmail
    );
    if (ch) {
      try {
        const res = await cloudHub.listRecentGmailMessages(ch.id, 10, { includeBody: true });
        if (Array.isArray(res?.messages)) {
          messages = res.messages;
          source = 'gmail-oauth2';
        }
      } catch (err) {
        oauthError = err?.message || 'Lỗi đọc Gmail OAuth2';
      }
    }
  }

  // Priority 2: Encrypted IMAP / Gmail App Password
  if (messages.length === 0) {
    const imapHost = String(account.imapHost || 'imap.gmail.com').trim();
    const isGmailHost = /gmail\.com|googlemail\.com/i.test(imapHost);
    const imapPass = account.gmailAppPassword || (!isGmailHost ? account.password : '');
    if (imapPass) {
      const fetcher = typeof imapFetcher === 'function' ? imapFetcher : fetchRecentEmailsViaImap;
      messages = await fetcher({
        host: imapHost,
        port: Number(account.imapPort || 993),
        email: account.accountEmail,
        password: imapPass,
        maxMessages: 8
      });
      source = isGmailHost ? 'gmail-imap' : `imap:${imapHost}`;
    }
  }

  const scanMessages = (list, srcLabel) => {
    for (const m of list) {
      if (!m) continue;
      const ts = m.date ? Date.parse(m.date) : NaN;
      if (Number.isFinite(ts) && ts < cutoffMs) continue;
      if (sFilter && !String(m.from || '').toLowerCase().includes(sFilter)) continue;
      if (subFilter && !String(m.subject || '').toLowerCase().includes(subFilter)) continue;

      const ext = extractOtpFromEmailText(m);
      if (ext.code || ext.verifyUrl) {
        return {
          ok: true,
          email: account.accountEmail,
          source: srcLabel,
          code: ext.code || '',
          verifyUrl: ext.verifyUrl || '',
          confidence: ext.confidence,
          subject: m.subject || '',
          from: m.from || '',
          date: m.date || '',
          snippet: m.snippet || '',
          message: ext.code
            ? `📩 Đã đọc được mã OTP ${ext.code} từ ${m.from || srcLabel}`
            : `📩 Đã tìm thấy link xác minh từ ${m.from || srcLabel}`
        };
      }
    }
    return null;
  };

  if (source) {
    const hit = scanMessages(messages, source);
    if (hit) return hit;
  }

  // Priority 3: Android Notification Bridge fallback (Gmail / SMS / Google Play Services notifications)
  if (typeof androidNotificationsFetcher === 'function') {
    try {
      const notifs = await androidNotificationsFetcher({ email: account.accountEmail, withinMinutes });
      const preferredPkgs = new Set([
        'com.google.android.gm',
        'com.google.android.gms',
        'com.android.mms',
        'com.google.android.apps.messaging',
        'com.samsung.android.messaging',
        'com.microsoft.office.outlook'
      ]);
      const sortedNotifs = (Array.isArray(notifs) ? notifs : [])
        .filter((n) => n && (!Number.isFinite(Number(n.postTime)) || Number(n.postTime) >= cutoffMs))
        .sort((a, b) => {
          const ap = preferredPkgs.has(String(a.packageName || '').toLowerCase()) ? 0 : 1;
          const bp = preferredPkgs.has(String(b.packageName || '').toLowerCase()) ? 0 : 1;
          if (ap !== bp) return ap - bp;
          return Number(b.postTime || 0) - Number(a.postTime || 0);
        });
      for (const n of sortedNotifs) {
        const pkg = String(n.packageName || '');
        const title = String(n.title || '');
        const body = String(n.text || '');
        if (!preferredPkgs.has(pkg.toLowerCase()) && !/(otp|verify|verification|code|mã|xác\s*minh|google|gmail|openai|anthropic|claude|codex)/i.test(`${title} ${body}`)) {
          continue;
        }
        if (sFilter && !`${pkg} ${title}`.toLowerCase().includes(sFilter)) continue;
        if (subFilter && !`${title} ${body}`.toLowerCase().includes(subFilter)) continue;
        const ext = extractOtpFromEmailText({ subject: title, from: pkg, body });
        if (ext.code || ext.verifyUrl) {
          return {
            ok: true,
            email: account.accountEmail,
            source: 'android-notification',
            code: ext.code || '',
            verifyUrl: ext.verifyUrl || '',
            confidence: ext.confidence,
            subject: title,
            from: pkg || 'Android Notification',
            date: n.postTime ? new Date(Number(n.postTime)).toISOString() : '',
            snippet: body.slice(0, 260),
            message: ext.code
              ? `📱 Đã đọc được mã OTP ${ext.code} từ thông báo điện thoại (${pkg || 'Android'})`
              : `📱 Đã tìm thấy link xác minh từ thông báo điện thoại (${pkg || 'Android'})`
          };
        }
      }
    } catch {}
  }

  if (!source) {
    return {
      ok: false,
      needsAppPassword: true,
      email: account.accountEmail,
      ...(oauthError ? { oauthError } : {}),
      error: oauthError
        ? `Không đọc được Gmail OAuth2 cho ${account.accountEmail} (${oauthError}). Hãy kiểm tra lại quyền Gmail OAuth2 hoặc nhập Google App Password (16 ký tự).`
        : `Chưa có quyền đọc hộp thư cho ${account.accountEmail}. Hãy nhập Google App Password (16 ký tự) vào tài khoản này hoặc liên kết Gmail OAuth2 trong tab Cloud Hub.`
    };
  }

  return {
    ok: false,
    email: account.accountEmail,
    source,
    checkedCount: messages.length,
    error: `Đã quét ${messages.length} thư gần nhất của ${account.accountEmail} (${source}) nhưng chưa thấy mã OTP hoặc link xác minh mới.`
  };
}

/**
 * Tests IMAP App Password, Gmail OAuth2, CLI session readiness, and Browser CDP capability for an account.
 */
export async function runAccountConnectionTest({
  creds = null,
  accountPublic = null,
  cloudHub = null,
  browserAgent = null,
  imapFetcher = null,
  companionResult = null
} = {}) {
  const checkedAt = new Date().toISOString();
  const cleanEmail = String(creds?.accountEmail || accountPublic?.accountEmail || '').trim();
  const lowEmail = cleanEmail.toLowerCase();
  const checks = [];

  // 1. IMAP / Gmail App Password live check
  const imapHost = String(creds?.imapHost || accountPublic?.imapHost || 'imap.gmail.com').trim() || 'imap.gmail.com';
  const imapPort = Number(creds?.imapPort || accountPublic?.imapPort || 993) || 993;
  const isGmailHost = /gmail\.com|googlemail\.com/i.test(imapHost);
  const imapPass = creds?.gmailAppPassword || (!isGmailHost ? creds?.password : '');

  if (!cleanEmail) {
    checks.push({
      id: 'imap',
      name: 'Hộp thư IMAP / App Password',
      status: 'warn',
      detail: 'Tài khoản chưa có địa chỉ Email.',
      actionHint: 'app-password'
    });
  } else if (!imapPass) {
    checks.push({
      id: 'imap',
      name: 'Hộp thư IMAP / App Password',
      status: 'warn',
      detail: isGmailHost
        ? 'Chưa cấp Gmail App Password 16 ký tự để tự đọc mã OTP qua IMAP.'
        : `Chưa có mật khẩu IMAP cho ${imapHost}.`,
      actionHint: 'app-password'
    });
  } else {
    try {
      const fetcher = typeof imapFetcher === 'function' ? imapFetcher : fetchRecentEmailsViaImap;
      const msgs = await fetcher({
        host: imapHost,
        port: imapPort,
        email: cleanEmail,
        password: imapPass,
        maxMessages: 3,
        timeoutMs: 10000
      });
      checks.push({
        id: 'imap',
        name: 'Hộp thư IMAP / App Password',
        status: 'ok',
        detail: `Kết nối ${imapHost}:${imapPort} thành công (${Array.isArray(msgs) ? msgs.length : 0} thư gần nhất sẵn sàng đọc OTP).`,
        actionHint: ''
      });
    } catch (err) {
      const msg = String(err?.message || 'Lỗi kết nối IMAP');
      const isAuthFail = /AUTHENTICATIONFAILED|Application-specific|Invalid credentials|WebLoginRequired/i.test(msg);
      checks.push({
        id: 'imap',
        name: 'Hộp thư IMAP / App Password',
        status: 'error',
        detail: isAuthFail && isGmailHost
          ? `Google từ chối mật khẩu IMAP — hãy bật Xác minh 2 bước và tạo Gmail App Password 16 ký tự (không dùng mật khẩu đăng nhập thường). (${msg})`
          : `Kết nối IMAP thất bại: ${msg}`,
        actionHint: 'app-password'
      });
    }
  }

  // 2. Gmail OAuth2 (Cloud Hub) live check
  const gmailChannels = (cloudHub?.vault?.channels || []).filter((c) => c && c.kind === 'gmail' && c.enabled !== false);
  const matchedGmailCh = lowEmail
    ? gmailChannels.find((c) => String(c.config?.email || '').trim().toLowerCase() === lowEmail)
    : gmailChannels[0];
  const driveChannels = (cloudHub?.vault?.drives || []).filter((d) => d && d.kind === 'google-drive');
  const matchedDrive = lowEmail
    ? driveChannels.find((d) => String(d.email || '').trim().toLowerCase() === lowEmail)
    : null;

  if (matchedGmailCh && cloudHub && typeof cloudHub.listRecentGmailMessages === 'function') {
    try {
      const res = await cloudHub.listRecentGmailMessages(matchedGmailCh.id, 3, { includeBody: false });
      const count = Array.isArray(res?.messages) ? res.messages.length : 0;
      checks.push({
        id: 'gmail-oauth2',
        name: 'Gmail OAuth2 (Cloud Hub)',
        status: 'ok',
        detail: `Token Gmail OAuth2 hoạt động tốt (${count} thư gần nhất).`,
        actionHint: ''
      });
    } catch (err) {
      checks.push({
        id: 'gmail-oauth2',
        name: 'Gmail OAuth2 (Cloud Hub)',
        status: 'error',
        detail: `Gmail OAuth2 lỗi hoặc hết hạn: ${err?.message || 'Không đọc được Gmail'}`,
        actionHint: 'oauth'
      });
    }
  } else if (matchedDrive) {
    checks.push({
      id: 'gmail-oauth2',
      name: 'Gmail OAuth2 (Cloud Hub)',
      status: 'warn',
      detail: 'Đã gắn Google Drive nhưng chưa bật kênh Gmail OAuth2 (có thể kết nối lại kèm quyền Gmail hoặc dùng App Password).',
      actionHint: 'oauth'
    });
  } else {
    checks.push({
      id: 'gmail-oauth2',
      name: 'Gmail OAuth2 (Cloud Hub)',
      status: 'info',
      detail: 'Chưa liên kết kênh Gmail OAuth2 trong Cloud Hub (tùy chọn nếu đã dùng IMAP App Password).',
      actionHint: 'oauth'
    });
  }

  // 3. CLI Session & Companion Integrations check
  const cliItem = Array.isArray(companionResult?.items) ? companionResult.items.find((x) => x.id === 'cli') : null;
  const hasCliSession = Boolean(accountPublic?.hasSessionFiles || accountPublic?.hasApiKey || cliItem?.status === 'ok' || (companionResult?.okCount || 0) > 0);
  checks.push({
    id: 'cli-session',
    name: 'Phiên đăng nhập CLI / API',
    status: hasCliSession ? 'ok' : 'warn',
    detail: hasCliSession
      ? (cliItem?.detail || 'Đã có thư mục phiên đăng nhập hoặc API Key sẵn sàng chạy CLI.')
      : 'Chưa có phiên đăng nhập CLI — bấm "🖥️ Mở cửa sổ Login tay" hoặc "🤖 Chạy Auto-Pilot" để đăng nhập 1 lần.',
    actionHint: hasCliSession ? '' : 'manual-login'
  });

  // 4. Browser Agent CDP capability check
  const browserStatus = browserAgent && typeof browserAgent.getStatus === 'function' ? browserAgent.getStatus() : null;
  const hasCdp = Boolean(browserStatus?.backends?.cdpChromium?.available);
  checks.push({
    id: 'browser-agent',
    name: 'Trình duyệt tự động (DOM / CDP)',
    status: hasCdp ? 'ok' : 'info',
    detail: hasCdp
      ? `Sẵn sàng điều khiển DOM trình duyệt qua CDP (${browserStatus.backends.cdpChromium.executablePath}).`
      : `Đang dùng chế độ dự phòng (${browserStatus?.preferredBackend || 'desktop-browser'}). Cài Chromium/Playwright nếu muốn AI tự đọc & bấm DOM web đầy đủ.`,
    actionHint: hasCdp ? '' : 'browser'
  });

  const imapCheck = checks.find((c) => c.id === 'imap');
  const oauthCheck = checks.find((c) => c.id === 'gmail-oauth2');
  const cliCheck = checks.find((c) => c.id === 'cli-session');

  const mailReady = imapCheck?.status === 'ok' || oauthCheck?.status === 'ok';
  const cliReady = cliCheck?.status === 'ok';
  const hasError = checks.some((c) => c.status === 'error');

  let overallStatus = 'needs-setup';
  if (hasError && !mailReady) {
    overallStatus = 'error';
  } else if (mailReady && cliReady) {
    overallStatus = 'ok';
  } else if (mailReady || cliReady) {
    overallStatus = 'partial';
  } else if (hasError) {
    overallStatus = 'error';
  }

  const summary =
    overallStatus === 'ok'
      ? `✅ Tài khoản ${cleanEmail || 'này'} đã kết nối ổn (đọc OTP Mail & phiên CLI đều sẵn sàng).`
      : overallStatus === 'error'
        ? `❌ Có lỗi kết nối (${checks.find((c) => c.status === 'error')?.detail || 'kiểm tra lại thông tin'}).`
        : overallStatus === 'partial'
          ? `⚠️ Đã kết nối một phần (${mailReady ? 'Mail OTP ✅' : 'Mail OTP chưa sẵn sàng'} • ${cliReady ? 'CLI ✅' : 'CLI chưa login'}).`
          : `⚙️ Chưa cấu hình App Password 2 bước hoặc chưa login CLI.`;

  return {
    ok: true,
    checkedAt,
    email: cleanEmail,
    mailReady,
    cliReady,
    overallStatus,
    summary,
    checks
  };
}
