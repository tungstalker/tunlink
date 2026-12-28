import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateAutoFullAgentJoinOrigin,
  collectBrowserNodesToClean,
  shouldRevokeControlOnAutoJoin
} from '../src/swarm-auto-upgrade.mjs';
import { isLocalOriginRestrictedPath } from '../src/control-acl.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

test('validateAutoFullAgentJoinOrigin enforces strict Origin-to-Hub binding while allowing loopback and exact origin', () => {
  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'https://hub.example.com',
    hubUrl: 'https://hub.example.com'
  }).ok, true);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'http://192.168.1.10:48788',
    hubUrl: 'http://192.168.1.10:48788'
  }).ok, true);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'http://127.0.0.1:48788',
    hubUrl: 'https://hub.example.com'
  }).ok, true);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: '',
    hubUrl: 'https://hub.example.com'
  }).ok, true);

  // Mismatched origins and unsafe schemes must be rejected
  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'https://evil.example.com',
    hubUrl: 'https://hub.example.com'
  }).ok, false);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'http://hub.example.com',
    hubUrl: 'https://hub.example.com'
  }).ok, false);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'null',
    hubUrl: 'https://hub.example.com'
  }).ok, false);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'javascript:alert(1)',
    hubUrl: 'https://hub.example.com'
  }).ok, false);

  assert.equal(validateAutoFullAgentJoinOrigin({
    originHeader: 'https://hub.example.com',
    hubUrl: 'ftp://hub.example.com'
  }).ok, false);
});

test('collectBrowserNodesToClean only removes stale browser peers and never touches desktop or mobile peers', () => {
  const peers = {
    'br-aaaa1111': { nodeId: 'br-aaaa1111', deviceType: 'browser', platform: 'linux' },
    'br-bbbb2222': { nodeId: 'br-bbbb2222', deviceType: 'browser', platform: 'win32' },
    'br-cccc3333': { nodeId: 'br-cccc3333', deviceType: 'browser', platform: 'web' },
    'node-desk-1': { nodeId: 'node-desk-1', deviceType: 'desktop', platform: 'linux' },
    'node-mob-1': { nodeId: 'node-mob-1', deviceType: 'mobile', platform: 'android' }
  };

  const cleaned = collectBrowserNodesToClean(peers, {
    browserNodeId: 'br-cccc3333',
    platform: 'linux',
    deviceType: 'desktop'
  });

  assert.deepEqual(cleaned.sort(), ['br-aaaa1111', 'br-cccc3333']);
  assert.equal(cleaned.includes('node-desk-1'), false);
  assert.equal(cleaned.includes('node-mob-1'), false);
  assert.equal(cleaned.includes('br-bbbb2222'), false);

  // Browser join itself must not purge anything
  assert.deepEqual(collectBrowserNodesToClean(peers, {
    browserNodeId: 'br-cccc3333',
    platform: 'linux',
    deviceType: 'browser'
  }), []);
});

test('shouldRevokeControlOnAutoJoin strictly preserves Zero-Trust remote control separation', () => {
  // Brand new Swarm join / Full Agent upgrade MUST ALWAYS lock remote control
  assert.equal(shouldRevokeControlOnAutoJoin({ wasAlreadyPaired: false, currentlyAllowed: false }), true);
  assert.equal(shouldRevokeControlOnAutoJoin({ wasAlreadyPaired: false, currentlyAllowed: true }), true);

  // Already paired peer without explicit grant stays locked
  assert.equal(shouldRevokeControlOnAutoJoin({ wasAlreadyPaired: true, currentlyAllowed: false }), true);

  // Already paired peer that user previously confirmed keeps its confirmed grant
  assert.equal(shouldRevokeControlOnAutoJoin({ wasAlreadyPaired: true, currentlyAllowed: true }), false);
});

test('/api/swarm/join-auto is allowed across pre-pair CORS while control paths remain restricted', () => {
  assert.equal(isLocalOriginRestrictedPath('/api/swarm/join-auto'), false);
  assert.equal(isLocalOriginRestrictedPath('/api/control-acl'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/control-acl/grant'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/control/exec'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/terminal/exec'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/remote/input'), true);
});

test('server.mjs and public/app.js wire direct auto Full Agent upgrade with Zero-Trust Control ACL preserved', () => {
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.match(serverMjs, /pathname === '\/api\/swarm\/join-auto'/);
  assert.match(serverMjs, /validateAutoFullAgentJoinOrigin\(/);
  assert.match(serverMjs, /shouldRevokeControlOnAutoJoin\(/);
  assert.match(serverMjs, /autoFullAgentJoin:\s*true/);
  assert.match(serverMjs, /'\/api\/swarm\/browser-cleanup'/);
  assert.match(serverMjs, /pathname === '\/api\/swarm\/browser-cleanup'/);

  assert.match(appJs, /async function autoUpgradeLocalFullAgent\(/);
  assert.match(appJs, /function ensureBrowserAutoUpgradeWatcher\(/);
  assert.match(appJs, /async function clearLocalBrowserNodeRegistration\(/);
  assert.match(appJs, /\/api\/swarm\/join-auto/);
  assert.match(appJs, /\/api\/swarm\/browser-cleanup/);
});
