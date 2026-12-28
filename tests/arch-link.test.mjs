import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EphemeralArchLinkManager } from '../src/arch-link.mjs';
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
