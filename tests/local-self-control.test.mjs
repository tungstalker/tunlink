import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isLocalOriginRestrictedPath } from '../src/control-acl.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

test('isLocalOriginRestrictedPath restricts local control, setup, fs, terminal, remote, and settings endpoints', () => {
  const restricted = [
    '/api/control/exec',
    '/api/control/processes',
    '/api/control/telemetry',
    '/api/machine/software',
    '/api/machine/autologin',
    '/api/machine/settings',
    '/api/fs/list',
    '/api/fs/upload',
    '/api/terminal/exec',
    '/api/remote/screen',
    '/api/remote/input',
    '/api/config',
    '/api/node/settings-snapshot',
    '/api/control-acl',
    '/3/api/config'
  ];
  for (const p of restricted) {
    assert.equal(isLocalOriginRestrictedPath(p), true, `Expected restricted path: ${p}`);
  }

  const publicOrDiscovery = [
    '/api/health',
    '/api/pair/info',
    '/api/pair/request',
    '/api/swarm/membership',
    '/v1/chat/completions'
  ];
  for (const p of publicOrDiscovery) {
    assert.equal(isLocalOriginRestrictedPath(p), false, `Expected unrestricted path: ${p}`);
  }
});

test('public/app.js routes active physical machine control via local agent without PIN modal', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.match(appJs, /async function meshOrLocalFetch\(/);
  assert.match(appJs, /async function ensureLocalAgentBaseUrlForNode\(/);
  assert.match(appJs, /function isConfirmedPhysicalLocalNode\(/);
  assert.match(appJs, /function isPhysicalLocalTarget\(/);

  // Homepage card CTA must never prompt for PIN on isViewerCard
  const ctaMatch = appJs.match(/<span class="hmc-cta">([^<]+)<\/span>/);
  assert.ok(ctaMatch, 'hmc-cta template should exist');
  assert.match(ctaMatch[1], /\(isViewerCard \|\| isConfirmedPhysicalLocalNode\(m\.nodeId\)\)/);

  // handleControlPermissionError must intercept physical local targets before opening PIN keypad modal
  const errHandlerStart = appJs.indexOf('function handleControlPermissionError(');
  assert.ok(errHandlerStart !== -1, 'handleControlPermissionError should exist');
  const errHandlerEnd = appJs.indexOf('\n}\n', errHandlerStart);
  const errHandlerSlice = appJs.slice(errHandlerStart, errHandlerEnd > errHandlerStart ? errHandlerEnd : errHandlerStart + 2500);
  const physicalCheckIdx = errHandlerSlice.indexOf('isPhysicalLocalTarget(resolvedId)');
  const modalOpenIdx = errHandlerSlice.indexOf("openPairKeypadModal('control-unlock'");
  assert.ok(physicalCheckIdx !== -1 && modalOpenIdx !== -1 && physicalCheckIdx < modalOpenIdx,
    'isPhysicalLocalTarget check must run before openPairKeypadModal');
});

test('src/server.mjs allows X-Target-Dir, exposes screen/file headers, and enforces trusted origin on local control paths', () => {
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

  assert.match(serverMjs, /isLocalOriginRestrictedPath/);
  assert.match(serverMjs, /Access-Control-Allow-Headers[^\n]*X-Target-Dir/);
  assert.match(serverMjs, /Access-Control-Expose-Headers[^\n]*X-Screen-Width[^\n]*X-Screen-Height[^\n]*X-File-Name/);
  assert.match(serverMjs, /if\s*\(\s*isLocalRequest\(req\)\s*&&\s*\(isPinSensitivePath\(pathname\)\s*\|\|\s*isLocalOriginRestrictedPath\(pathname\)\)\s*\)/);
  assert.match(serverMjs, /if\s*\(\s*req\.headers\.origin\s*&&\s*!isTrustedPortalOrigin\(req\)\s*\)/);
});
