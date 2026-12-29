import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EphemeralArchLinkManager,
  isLocalOnlyBaseUrl,
  resolvePublicArchBaseUrl
} from '../src/arch-link.mjs';
import { generateArchMap, generateArchMapMarkdown, redactArchText } from '../scripts/gen-arch-map.mjs';

test('EphemeralArchLinkManager defaults closed (404), allows max 3 reads, enforces TTL and rate limit', () => {
  let nowMs = 1_000_000;
  const mgr = new EphemeralArchLinkManager({
    ttlMs: 10 * 60 * 1000,
    maxReads: 3,
    rateLimitPerMin: 5,
    nowFn: () => nowMs
  });

  // Default closed
  assert.equal(mgr.consumeRequest({ token: 'invalid_token_123456', clientIp: '1.1.1.1' }).status, 404);

  const link = mgr.createLink({ markdown: '# Secret Arch Map\n', baseUrl: 'https://example.com' });
  assert.ok(link.url.startsWith('https://example.com/arch/'));
  assert.ok(link.url.endsWith('.md'));

  // 3 valid reads with strict headers
  for (let i = 1; i <= 3; i++) {
    const r = mgr.consumeRequest({ token: link.token, clientIp: `2.2.2.${i}`, nowMs });
    assert.equal(r.status, 200);
    assert.equal(r.ok, true);
    assert.equal(r.markdown, '# Secret Arch Map\n');
    assert.equal(r.headers['Content-Type'], 'text/markdown; charset=utf-8');
    assert.match(r.headers['Cache-Control'], /no-store/);
    assert.match(r.headers['X-Robots-Tag'], /noindex/);
    assert.equal(r.headers['Referrer-Policy'], 'no-referrer');
  }

  // 4th read returns 404 and token is gone from RAM
  assert.equal(mgr.consumeRequest({ token: link.token, clientIp: '2.2.2.9', nowMs }).status, 404);
  assert.equal(mgr.getActiveCount(nowMs), 0);

  // TTL expiry returns 404
  const expLink = mgr.createLink({ markdown: '# Expiring\n', baseUrl: 'https://example.com' });
  nowMs += 10 * 60 * 1000 + 1;
  assert.equal(mgr.consumeRequest({ token: expLink.token, clientIp: '3.3.3.1', nowMs }).status, 404);

  // Rate limit: max 5 req/min/IP
  const rlLink = mgr.createLink({ markdown: '# RL\n', baseUrl: 'https://example.com', maxReads: 10 });
  for (let i = 0; i < 5; i++) {
    const r = mgr.consumeRequest({ token: rlLink.token, clientIp: '4.4.4.4', nowMs });
    assert.equal(r.status, 200);
  }
  const blocked = mgr.consumeRequest({ token: rlLink.token, clientIp: '4.4.4.4', nowMs });
  assert.equal(blocked.status, 429);
});

test('generateArchMap and redactArchText strip IPs, paths, usernames, and .env secrets', () => {
  const rootDir = process.cwd();
  const sampleSecret = 'SUPER_SECRET_TEST_TOKEN_987654321';
  const redacted = redactArchText(
    `host 192.168.1.100 tail 100.64.12.34 lo 127.0.0.1:48788 path ${rootDir}/src/app.mjs home /home/alice/x token ${sampleSecret} apiKey="sk-abcdefghijklmnopqrstuv" tg=123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ12345`,
    { rootDir, username: 'alice', extraSecrets: [sampleSecret] }
  );
  assert.equal(/\b(?:192\.168|100\.|127\.0\.0\.1)/.test(redacted), false);
  assert.equal(redacted.includes(sampleSecret), false);
  assert.equal(redacted.includes('sk-abcdefghijklmnopqrstuv'), false);
  assert.equal(redacted.includes(':48788'), false);
  assert.ok(redacted.includes('<REPO_ROOT>'));
  assert.ok(redacted.includes('<HOME>'));

  // Collect real .env values (if present locally) purely for negative assertion (never print them)
  const envSecrets = [];
  const envPath = path.join(rootDir, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^[A-Z0-9_]+=(.+)$/);
      if (m) {
        const v = m[1].trim().replace(/^['"]|['"]$/g, '');
        if (v.length >= 8) envSecrets.push(v);
      }
    }
  }

  const built = generateArchMap({ rootDir, writeFile: false });
  assert.ok(built.markdown.includes('# TunLink Architecture Snapshot'));
  assert.ok(built.markdown.includes('flowchart LR'));
  assert.equal(/\b100\.(?:\d{1,3}\.){2}\d{1,3}\b/.test(built.markdown), false);
  assert.equal(/\b192\.168\.\d{1,3}\.\d{1,3}\b/.test(built.markdown), false);
  assert.equal(/\b127\.0\.0\.1\b/.test(built.markdown), false);
  assert.equal(built.markdown.includes(rootDir), false);
  for (const s of envSecrets) {
    assert.equal(built.markdown.includes(s), false, 'arch-map leaked an .env value');
  }
});

test('isLocalOnlyBaseUrl & resolvePublicArchBaseUrl prioritize public Cloudflare/tunnel URLs and flag localhost', () => {
  assert.equal(isLocalOnlyBaseUrl('http://127.0.0.1:48788'), true);
  assert.equal(isLocalOnlyBaseUrl('http://localhost:48788'), true);
  assert.equal(isLocalOnlyBaseUrl('http://192.168.1.100:48788'), true);
  assert.equal(isLocalOnlyBaseUrl('http://100.64.10.5:48788'), true);
  assert.equal(isLocalOnlyBaseUrl('https://example.com'), false);

  const fromTunnel = resolvePublicArchBaseUrl({
    tunnelPublicUrl: 'https://demo.example.com/',
    reqHeaders: { host: '127.0.0.1:48788' }
  });
  assert.equal(fromTunnel.baseUrl, 'https://demo.example.com');
  assert.equal(fromTunnel.isLocalOnly, false);
  assert.equal(fromTunnel.source, 'tunnel');

  const fromCfHeaders = resolvePublicArchBaseUrl({
    reqHeaders: {
      host: '127.0.0.1:48788',
      'x-forwarded-host': 'proxy.example.com',
      'x-forwarded-proto': 'https',
      'cf-ray': 'abc123'
    }
  });
  assert.equal(fromCfHeaders.baseUrl, 'https://proxy.example.com');
  assert.equal(fromCfHeaders.isLocalOnly, false);
  assert.equal(fromCfHeaders.source, 'forwarded-host');

  const localOnly = resolvePublicArchBaseUrl({
    reqHeaders: { host: '127.0.0.1:48788' }
  });
  assert.equal(localOnly.isLocalOnly, true);
  assert.equal(localOnly.source, 'local-only');
});

test('revokeAll invalidates all tokens immediately & UI/server contracts hold', () => {
  const mgr = new EphemeralArchLinkManager({ ttlMs: 600_000, maxReads: 3 });
  const a = mgr.createLink({ markdown: '# A', baseUrl: 'https://example.com' });
  const b = mgr.createLink({ markdown: '# B', baseUrl: 'https://example.com' });
  assert.equal(mgr.getActiveCount(), 2);
  const rev = mgr.revokeAll();
  assert.equal(rev.revokedCount, 2);
  assert.equal(mgr.getActiveCount(), 0);
  assert.equal(mgr.consumeRequest({ token: a.token, clientIp: '8.8.8.8' }).status, 404);
  assert.equal(mgr.consumeRequest({ token: b.token, clientIp: '8.8.4.4' }).status, 404);

  // Server routing order: pre-auth dispatchModularRoutes (/arch/) must run BEFORE auth middleware
  const serverSrc = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  const archRoutesSrc = fs.readFileSync(path.resolve('src/routes/arch-routes.mjs'), 'utf8');
  const archPos = serverSrc.indexOf("phase: 'pre-auth'");
  const authPos = serverSrc.indexOf('getWebAuthContext(req, pathname)');
  assert.ok(archPos > 0 && authPos > archPos, 'pre-auth modular route dispatch must execute before auth middleware');
  assert.ok(archRoutesSrc.includes("prePathname.startsWith('/arch/')"));
  assert.ok(archRoutesSrc.includes("req.method === 'DELETE' && pathname === '/api/admin/arch-link'"));
  assert.ok(archRoutesSrc.includes("req.method === 'POST' && pathname === '/api/swarm/arch-link/publish'"));
  assert.ok(archRoutesSrc.includes("req.method === 'DELETE' && pathname === '/api/swarm/arch-link/revoke'"));

  // UI placement: NOT in <header>, MUST be inside #tab-security
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  const hStart = html.indexOf('<header class="site-header">');
  const hEnd = html.indexOf('</header>', hStart);
  const headerHtml = html.slice(hStart, hEnd);
  assert.equal(headerHtml.includes('btn-copy-arch-link'), false);
  assert.equal(headerHtml.includes('btn-create-arch-link'), false);

  const secStart = html.indexOf('<div id="tab-security"');
  const secEnd = html.indexOf('<div id="tab-aipool"', secStart);
  const secHtml = html.slice(secStart, secEnd);
  assert.ok(secHtml.includes('id="card-ai-arch-link"'));
  assert.ok(secHtml.includes('id="btn-create-arch-link"'));
  assert.ok(secHtml.includes('id="btn-revoke-arch-link"'));
  assert.ok(secHtml.includes('id="arch-link-auth-modal"'));
  assert.ok(secHtml.includes('id="inp-arch-swarm-password"'));
  assert.ok(secHtml.includes('id="arch-link-audit-list"'));
});

test('Zero-plaintext AES-256-GCM RAM store, 1-char tamper -> 404, maxReads exhaustion & buffer zeroization', () => {
  const plaintext = '# TOP_SECRET_ARCH_MARKER_999\nDetailed structure content here.\n';
  const mgr = new EphemeralArchLinkManager({ ttlMs: 10 * 60 * 1000, maxReads: 2 });
  const link = mgr.createLink({ markdown: plaintext, baseUrl: 'https://example.com', maxReads: 2 });

  // RAM entry contains ONLY encrypted envelope (no token, no encKey, no plaintext)
  assert.equal(mgr.entries.length, 1);
  const entry = mgr.entries[0];
  assert.equal('markdown' in entry, false);
  assert.equal('token' in entry, false);
  assert.equal('encKey' in entry, false);
  assert.ok(Buffer.isBuffer(entry.ciphertext));
  assert.ok(Buffer.isBuffer(entry.iv) && entry.iv.length === 12);
  assert.ok(Buffer.isBuffer(entry.authTag) && entry.authTag.length === 16);
  assert.equal(entry.ciphertext.toString('utf8').includes('TOP_SECRET_ARCH_MARKER_999'), false);

  // Flip 1 character in token -> 404
  const lastChar = link.token.slice(-1);
  const tamperedToken = `${link.token.slice(0, -1)}${lastChar === 'A' ? 'B' : 'A'}`;
  assert.equal(mgr.consumeRequest({ token: tamperedToken, clientIp: '5.5.5.1' }).status, 404);

  // Valid token decrypts exact plaintext twice, then 3rd read -> 404 & entry destroyed/zeroized
  const ctRef = entry.ciphertext;
  const r1 = mgr.consumeRequest({ token: link.token, clientIp: '5.5.5.2' });
  assert.equal(r1.status, 200);
  assert.equal(r1.markdown, plaintext);
  assert.equal(r1.remainingReads, 1);
  const r2 = mgr.consumeRequest({ token: link.token, clientIp: '5.5.5.3' });
  assert.equal(r2.status, 200);
  assert.equal(r2.markdown, plaintext);
  assert.equal(r2.remainingReads, 0);
  assert.equal(mgr.entries.length, 0);
  assert.equal(ctRef.every((b) => b === 0), true, 'ciphertext buffer must be zeroized on exhaustion');
  assert.equal(mgr.consumeRequest({ token: link.token, clientIp: '5.5.5.4' }).status, 404);

  // generateArchMapMarkdown never writes .runtime/arch-map.md to disk
  const inMem = generateArchMapMarkdown({ rootDir: process.cwd() });
  assert.ok(inMem.markdown.includes('# TunLink Architecture Snapshot'));
  assert.equal(fs.existsSync(path.join(process.cwd(), '.runtime', 'arch-map.md')), false);
});

test('Swarm password re-auth enforces 401/403, 5-fail/15m lockout & secret-free audit log', () => {
  let nowMs = 2_000_000;
  const mgr = new EphemeralArchLinkManager({ nowFn: () => nowMs });
  const verifyFn = (pw) => pw === 'CorrectSwarmPw!';

  // Missing password -> 401
  const missing = mgr.verifyAndGuardPassword({ password: '', clientIp: '9.9.9.9', verifyFn, nowMs });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 401);

  // 5 wrong attempts -> 403, then 6th attempt -> 429 locked
  for (let i = 0; i < 5; i++) {
    const bad = mgr.verifyAndGuardPassword({ password: 'WrongPassword123', clientIp: '9.9.9.9', verifyFn, nowMs });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 403);
  }
  const locked = mgr.verifyAndGuardPassword({ password: 'CorrectSwarmPw!', clientIp: '9.9.9.9', verifyFn, nowMs });
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 429);
  assert.equal(locked.code, 'ARCH_AUTH_LOCKED');

  // After 15 minutes lockout clears
  nowMs += 15 * 60 * 1000 + 10;
  const okRes = mgr.verifyAndGuardPassword({ password: 'CorrectSwarmPw!', clientIp: '9.9.9.9', verifyFn, nowMs });
  assert.equal(okRes.ok, true);

  // Audit log NEVER contains password or token
  const auditStr = JSON.stringify(mgr.getAuditLog(20));
  assert.equal(auditStr.includes('WrongPassword123'), false);
  assert.equal(auditStr.includes('CorrectSwarmPw!'), false);
});
