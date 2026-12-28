import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EphemeralArchLinkManager,
  isLocalOnlyBaseUrl,
  resolvePublicArchBaseUrl
} from '../src/arch-link.mjs';
import { generateArchMap, redactArchText } from '../scripts/gen-arch-map.mjs';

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

  // Server routing order: /arch/ must be handled BEFORE auth middleware and SPA fallback
  const serverSrc = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  const archPos = serverSrc.indexOf("if (prePathname.startsWith('/arch/'))");
  const authPos = serverSrc.indexOf('getWebAuthContext(req, pathname)');
  assert.ok(archPos > 0 && authPos > archPos, '/arch/ route must execute before auth middleware');
  assert.ok(serverSrc.includes("req.method === 'DELETE' && pathname === '/api/admin/arch-link'"));
  assert.ok(serverSrc.includes("req.method === 'POST' && pathname === '/api/swarm/arch-link/publish'"));
  assert.ok(serverSrc.includes("req.method === 'DELETE' && pathname === '/api/swarm/arch-link/revoke'"));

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
});
