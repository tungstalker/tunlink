import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Regression guard for issue iss-a55c95d0:
// "Harden web-login-form JSON guards and optional chaining"
// The web-login-form submit handler must never call raw Response.json()
// on auth / invite-create responses, because a non-JSON body (proxy HTML
// error page, 502 from tunnel, empty 204) would throw a SyntaxError and
// leave the login button permanently disabled with no user feedback.

const here = dirname(fileURLToPath(import.meta.url));
const appJs = readFileSync(resolve(here, '..', 'public', 'app.js'), 'utf8');

const MARKER = "document.getElementById('web-login-form')?.addEventListener('submit'";
const start = appJs.indexOf(MARKER);
const end = start >= 0 ? appJs.indexOf('\n});', start) : -1;
const handler = start >= 0 && end > start ? appJs.slice(start, end) : '';

test('web-login-form submit handler is locatable in public/app.js', () => {
  assert.ok(start >= 0, 'submit handler marker not found');
  assert.ok(end > start, 'handler terminator "\\n});" not found');
  assert.ok(handler.length > 500, 'handler body extraction produced empty/short body');
});

test('login handler never calls raw res.json() on auth responses', () => {
  const raw = handler.match(/await\s+res\.json\(\)/g) || [];
  assert.deepEqual(
    raw,
    [],
    `found ${raw.length} raw "await res.json()" call(s) in web-login-form handler`
  );
});

test('both auth branches (login-2fa and login/setup) parse via safeReadJson', () => {
  const hits = handler.match(/const data = await safeReadJson\(res\);/g) || [];
  assert.equal(
    hits.length,
    2,
    'expected exactly 2 safeReadJson(res) guards: /api/auth/login-2fa and /api/auth/login|setup'
  );
});

test('auth error branches tolerate a null/empty payload', () => {
  const guards = handler.match(/if \(!res\.ok \|\| !data\) \{/g) || [];
  assert.ok(guards.length >= 2, 'missing "!res.ok || !data" guard(s)');
  assert.match(handler, /data\?\.error/, 'data.error must use optional chaining');
  assert.match(handler, /data\?\.code/, 'data.code must use optional chaining');
});

test('2FA login-join invite-create payload is parsed via safeReadJson', () => {
  assert.match(
    handler,
    /const invData = await safeReadJson\(invRes\);/,
    'invite-create response must be parsed with safeReadJson'
  );
  assert.match(
    handler,
    /invData\?\.invite\?\.token/,
    'invData.invite.token must use optional chaining'
  );
});

test('safeReadJson helper is referenced by the login flow', () => {
  assert.match(appJs, /function\s+safeReadJson|const\s+safeReadJson|safeReadJson\s*=/);
});
