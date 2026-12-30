import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUDIT_MAX_ENTRIES,
  configureShieldAudit,
  recordShieldEvent,
  getShieldAuditLog,
  clearShieldAuditLog,
  checkPathAllowed,
  redactSecrets,
  validateServiceBind,
  checkLoopBreaker,
  isTaskQuarantined,
  resetLoopBreaker,
  getLoopBreakerSnapshot,
  parseListeningServices,
  auditListeningBinds,
  clearFactSheetCache,
  probeNodeFactSheet
} from '../src/runtime/index.mjs';

beforeEach(() => {
  clearShieldAuditLog();
  configureShieldAudit({ maxEntries: DEFAULT_AUDIT_MAX_ENTRIES, onEvent: null });
  resetLoopBreaker();
});

describe('Audit ring buffer', () => {
  it('DEFAULT_AUDIT_MAX_ENTRIES is 200', () => {
    assert.equal(DEFAULT_AUDIT_MAX_ENTRIES, 200);
  });

  it('records, filters, limits, redacts, and notifies onEvent', () => {
    const seen = [];
    configureShieldAudit({ maxEntries: 5, onEvent: (e) => seen.push(e) });
    const fakeKey = 'sk-' + 'proj-' + 'a'.repeat(28);
    recordShieldEvent({ type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/tmp/.env', reason: `bad ${fakeKey}`, meta: { k: 1 } });
    recordShieldEvent({ type: 'service_bind', code: 'UNSAFE_PUBLIC_BIND', action: 'warn', target: 'svc@0.0.0.0:8080', reason: 'public' });
    const all = getShieldAuditLog();
    assert.equal(all.length, 2);
    assert.equal(typeof all[0].ts, 'string');
    assert.equal(all[0].reason.includes(fakeKey), false);
    assert.equal(all[0].reason.includes('[REDACTED]'), true);
    assert.deepEqual(all[0].meta, { k: 1 });
    assert.equal(getShieldAuditLog({ type: 'path_fence' }).length, 1);
    assert.equal(getShieldAuditLog({ limit: 1 })[0].type, 'service_bind');
    assert.equal(seen.length, 2);
    clearShieldAuditLog();
    assert.equal(getShieldAuditLog().length, 0);
  });

  it('evicts oldest entries when exceeding maxEntries', () => {
    configureShieldAudit({ maxEntries: 3 });
    for (let i = 0; i < 6; i += 1) {
      recordShieldEvent({ type: 'loop_breaker', code: `E${i}`, action: 'blocked', target: `t${i}`, reason: 'r' });
    }
    const log = getShieldAuditLog();
    assert.equal(log.length, 3);
    assert.deepEqual(log.map((e) => e.code), ['E3', 'E4', 'E5']);
  });
});

describe('checkPathAllowed', () => {
  it('allows legitimate repo paths including TunLink', () => {
    const res = checkPathAllowed('/home/tun/TunLink/src/runtime/probe-node.mjs', { allowedRoots: ['/home/tun/TunLink'] });
    assert.equal(res.allowed, true);
    assert.equal(res.code, 'OK');
    assert.equal(res.normalizedPath, '/home/tun/TunLink/src/runtime/probe-node.mjs');
  });

  it('blocks sensitive segments, files, traversal, and Windows backslashes', () => {
    const blocked = [
      '/home/tun/.tunlink/config.json',
      '/home/tun/.ssh/config',
      '/home/tun/.gnupg/secring.gpg',
      '/home/tun/.aws/credentials',
      '/app/.env',
      '/app/.env.local',
      '/certs/server.pem',
      '/certs/private.key',
      '/app/credentials.json',
      '/home/tun/id_rsa',
      '/home/tun/id_rsa.pub',
      '/home/tun/id_ed25519',
      '/app/%2e%2e/.tunlink/vault.json',
      'C:\\Users\\demo\\.ssh\\id_rsa',
      '/app/../.env'
    ];
    for (const p of blocked) {
      const res = checkPathAllowed(p);
      assert.equal(res.allowed, false, `Expected blocked: ${p}`);
      assert.equal(res.code, 'PATH_BLOCKED', `Wrong code for: ${p}`);
    }
  });

  it('enforces allowedRoots and fails closed on invalid inputs', () => {
    const out = checkPathAllowed('/etc/hosts', { allowedRoots: ['/home/tun/TunLink'] });
    assert.equal(out.allowed, false);
    assert.equal(out.code, 'PATH_OUTSIDE_ROOT');
    for (const bad of ['', '   ', null, undefined, 42, '/tmp/a\0b']) {
      const res = checkPathAllowed(bad);
      assert.equal(res.allowed, false);
      assert.equal(res.code, 'PATH_INVALID');
    }
    assert.ok(getShieldAuditLog({ type: 'path_fence' }).length >= 6);
  });
});

describe('redactSecrets', () => {
  it('redacts common secret patterns without leaking raw tokens', () => {
    const openai = 'sk-' + 'a'.repeat(28);
    const openaiProj = 'sk-' + 'proj-' + 'b'.repeat(28);
    const anthropic = 'sk-' + 'ant-' + 'c'.repeat(24);
    const gh = 'gh' + 'p_' + 'd'.repeat(24);
    const ghPat = 'github_' + 'pat_' + 'e'.repeat(24);
    const jwt = 'eyJ' + 'abc1234' + '.eyJ' + 'def5678' + '.' + 'g'.repeat(16);
    const gkey = 'AI' + 'za' + 'h'.repeat(35);
    const bearerTok = 'tok_' + 'j'.repeat(24);
    const pem = ['-----BEGIN RSA PRIVATE ' + 'KEY-----', 'MIIEowIBAAKCAQEA', '-----END RSA PRIVATE ' + 'KEY-----'].join('\n');

    const payload = [openai, openaiProj, anthropic, gh, ghPat, jwt, gkey, `Authorization: Bearer ${bearerTok}`, pem].join(' | ');
    const out = redactSecrets(payload);
    for (const raw of [openai, openaiProj, anthropic, gh, ghPat, jwt, gkey, bearerTok, 'MIIEowIBAAKCAQEA']) {
      assert.equal(out.includes(raw), false);
    }
    assert.equal(out.includes('Bearer [REDACTED]'), true);
    assert.ok(getShieldAuditLog({ type: 'secret_redaction' }).length >= 1);
  });

  it('handles null/undefined and leaves normal text untouched', () => {
    assert.equal(redactSecrets(null), '');
    assert.equal(redactSecrets(undefined), '');
    assert.equal(redactSecrets('hello TunLink world'), 'hello TunLink world');
  });
});

describe('validateServiceBind', () => {
  it('allows loopback and Tailscale CGNAT range', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]', '100.64.0.1', '100.127.255.254']) {
      const res = validateServiceBind(host, 48788, 'hub');
      assert.equal(res.allowed, true, `Expected allowed: ${host}`);
      assert.equal(res.code, 'OK');
      assert.equal(res.severity, 'info');
    }
  });

  it('warns UNSAFE_PUBLIC_BIND on wildcard, unauthenticated LAN, and out-of-range 100.x', () => {
    for (const host of ['0.0.0.0', '::', '*', '192.168.1.100', '10.0.0.5', '100.63.0.1', '100.128.0.1']) {
      const res = validateServiceBind(host, 8188, 'sidecar');
      assert.equal(res.allowed, false, `Expected rejected: ${host}`);
      assert.equal(res.code, 'UNSAFE_PUBLIC_BIND');
      assert.equal(res.severity, 'warn');
    }
    const lanAuth = validateServiceBind('192.168.1.100', 8188, 'sidecar', { hasAuth: true });
    assert.equal(lanAuth.allowed, true);
    assert.equal(lanAuth.severity, 'info');
    const wildAuth = validateServiceBind('0.0.0.0', 8188, 'sidecar', { hasAuth: true });
    assert.equal(wildAuth.allowed, false);
    assert.equal(wildAuth.code, 'UNSAFE_PUBLIC_BIND');
  });

  it('fails closed on empty host and invalid port', () => {
    assert.equal(validateServiceBind('', 8080).code, 'INVALID_BIND_HOST');
    for (const badPort of [0, 70000, 'abc']) {
      const res = validateServiceBind('127.0.0.1', badPort, 'svc');
      assert.equal(res.allowed, false);
      assert.equal(res.code, 'INVALID_PORT');
      assert.equal(res.severity, 'error');
    }
    assert.equal(validateServiceBind('127.0.0.1', 8080).serviceName, 'service');
  });
});

describe('checkLoopBreaker', () => {
  const baseMs = 1_700_000_000_000;

  it('allows up to maxRunsPerHour, trips on next, then returns TASK_QUARANTINED', () => {
    let last;
    for (let i = 0; i < 6; i += 1) {
      last = checkLoopBreaker('spam-task', 6, { nowMs: baseMs + i * 1000 });
      assert.equal(last.allowed, true);
      assert.equal(last.quarantined, false);
    }
    const tripped = checkLoopBreaker('spam-task', 6, { nowMs: baseMs + 7000 });
    assert.equal(tripped.allowed, false);
    assert.equal(tripped.quarantined, true);
    assert.equal(tripped.code, 'LOOP_BREAKER_TRIPPED');
    assert.equal(isTaskQuarantined('spam-task'), true);

    const again = checkLoopBreaker('spam-task', 6, { nowMs: baseMs + 8000 });
    assert.equal(again.allowed, false);
    assert.equal(again.code, 'TASK_QUARANTINED');
    assert.equal(getLoopBreakerSnapshot()['spam-task'].quarantined, true);

    resetLoopBreaker('spam-task');
    assert.equal(isTaskQuarantined('spam-task'), false);
  });

  it('prunes runs outside sliding window and rejects invalid input', () => {
    for (let i = 0; i < 6; i += 1) {
      checkLoopBreaker('normal-task', 6, { nowMs: baseMs + i * 1000 });
    }
    const later = checkLoopBreaker('normal-task', 6, { nowMs: baseMs + 3600000 + 6000 });
    assert.equal(later.allowed, true);
    assert.equal(later.count, 1);

    const bad = checkLoopBreaker('', 6, { nowMs: baseMs });
    assert.equal(bad.allowed, false);
    assert.equal(bad.quarantined, true);
    assert.equal(bad.code, 'INVALID_LOOP_BREAKER_INPUT');
  });
});

describe('Listening bind parsing, auditing, and probe integration', () => {
  it('parses linux ss, darwin lsof, and win32 netstat outputs', () => {
    const linux = parseListeningServices(
      'LISTEN 0 128 127.0.0.1:8080 0.0.0.0:* users:(("node",pid=1,fd=5))\nLISTEN 0 128 0.0.0.0:3000 0.0.0.0:* users:(("python3",pid=2,fd=6))\n',
      { platform: 'linux' }
    );
    assert.deepEqual(linux, [
      { host: '127.0.0.1', port: 8080, serviceName: 'node' },
      { host: '0.0.0.0', port: 3000, serviceName: 'python3' }
    ]);
    const mac = parseListeningServices('node 123 tun 23u IPv4 0x1 0t0 TCP 127.0.0.1:8080 (LISTEN)\n', { platform: 'darwin' });
    assert.deepEqual(mac, [{ host: '127.0.0.1', port: 8080, serviceName: 'node' }]);
    const win = parseListeningServices('  TCP    0.0.0.0:3000    0.0.0.0:0    LISTENING    5678\n', { platform: 'win32' });
    assert.deepEqual(win, [{ host: '0.0.0.0', port: 3000, serviceName: 'pid:5678' }]);
    assert.deepEqual(parseListeningServices(''), []);
  });

  it('audits binds with deduplication and maxWarnings cap', () => {
    const warnings = auditListeningBinds([
      { host: '0.0.0.0', port: 8080, serviceName: 's1' },
      { host: '0.0.0.0', port: 8080, serviceName: 's1' },
      { host: '127.0.0.1', port: 3000, serviceName: 'ok' },
      { host: '0.0.0.0', port: 9090, serviceName: 's2' },
      { host: '0.0.0.0', port: 9091, serviceName: 's3' }
    ], { maxWarnings: 2 });
    assert.equal(warnings.length, 2);
    assert.equal(warnings[0].code, 'UNSAFE_PUBLIC_BIND');
    assert.equal(warnings[0].severity, 'warn');
  });

  it('probeNodeFactSheet returns security_warnings array', async () => {
    clearFactSheetCache();
    const sheet = await probeNodeFactSheet({
      platform: 'linux',
      execFileFn: async (cmd) => cmd === 'ss'
        ? { stdout: 'LISTEN 0 128 0.0.0.0:8188 0.0.0.0:* users:(("comfyui",pid=9,fd=3))\n' }
        : { stdout: '' }
    });
    assert.ok(Array.isArray(sheet.security_warnings));
    assert.equal(sheet.security_warnings.length, 1);
    assert.equal(sheet.security_warnings[0].code, 'UNSAFE_PUBLIC_BIND');
  });
});
