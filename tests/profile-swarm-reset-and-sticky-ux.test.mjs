import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { authorizeProfilePasswordChange } from '../src/profile-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadProfileSessionInVm() {
  const lsData = new Map();
  const ssData = new Map();
  const mkStorage = (map) => ({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null
  });
  const events = [];
  const win = {
    addEventListener: () => {},
    dispatchEvent: (ev) => events.push(ev),
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  };
  const ctx = vm.createContext({
    window: win,
    localStorage: mkStorage(lsData),
    sessionStorage: mkStorage(ssData),
    CustomEvent: win.CustomEvent,
    crypto: { randomUUID: () => 'cid-test-1234' },
    Date,
    JSON,
    Math
  });
  const code = fs.readFileSync(path.join(ROOT, 'public', 'profile-session.js'), 'utf8');
  vm.runInContext(code, ctx);
  return { api: win.TunLinkProfileSession, lsData, ssData, events };
}

describe('v5.25.322 sticky profile session, Swarm password reset & header Profile Manager', () => {
  it('TunLinkProfileSession keeps token sticky across swarmKeys (Home swarm-abc -> Brain Hub local -> Chat AI local)', () => {
    const { api, lsData } = loadProfileSessionInVm();
    const futureExp = Date.now() + 60 * 60 * 1000;

    api.setSession({
      swarmKey: 'swarm-node-9888bc6c',
      profile: 'tungstalker',
      token: 'tok-sticky-abc',
      isLocked: true,
      expiresAt: futureExp
    });

    assert.equal(lsData.has('tunlink_profile_session_v1::swarm-node-9888bc6c'), true);
    assert.equal(lsData.has('tunlink_profile_session_v1::local'), true);
    assert.equal(lsData.has('tunlink_profile_session_v1'), true);

    const brainHeaders = api.getAuthHeaders('tungstalker');
    const chatHeaders = api.getAuthHeaders('tungstalker', 'local');
    const homeHeaders = api.getAuthHeaders('tungstalker', 'swarm-node-9888bc6c');

    assert.equal(brainHeaders['X-TunLink-Profile-Token'], 'tok-sticky-abc');
    assert.equal(chatHeaders['X-TunLink-Profile-Token'], 'tok-sticky-abc');
    assert.equal(homeHeaders['X-TunLink-Profile-Token'], 'tok-sticky-abc');
    assert.equal(brainHeaders['X-TunLink-Client-Id'], 'cid-test-1234');
    assert.equal(api.getActiveProfile('local'), 'tungstalker');

    // Simulate stale 'local' entry written earlier than global session
    lsData.set('tunlink_profile_session_v1::local', JSON.stringify({
      clientId: 'cid-test-1234',
      activeProfile: 'default',
      token: '',
      isLocked: false,
      expiresAt: 0,
      updatedAt: Date.now() - 5000
    }));
    assert.equal(api.getActiveProfile('local'), 'tungstalker');
    assert.equal(api.getToken('tungstalker', 'local'), 'tok-sticky-abc');

    api.clearToken('tungstalker', 'local');
    assert.equal(api.getToken('tungstalker', 'local'), '');
    assert.equal(api.getToken('tungstalker', 'swarm-node-9888bc6c'), '');

    api.setSession({ swarmKey: 'swarm-node-9888bc6c', profile: 'tungstalker', token: 'tok-2', isLocked: true, expiresAt: futureExp });
    api.clearSession('swarm-node-9888bc6c');
    assert.equal(api.getToken('tungstalker', 'local'), '');
    assert.equal(api.getActiveProfile('local'), 'default');
  });

  it('authorizeProfilePasswordChange handles open profile, valid/invalid/unset Swarm password & unlocked session fallback', () => {
    const locked = { slug: 'alice', password_hash: 'scrypt:salt:hash' };

    // Open profile (no password_hash)
    assert.deepEqual(
      authorizeProfilePasswordChange({ rawProfile: { slug: 'open' }, body: {} }),
      { ok: true, resetViaSwarmPassword: false }
    );

    // Valid Swarm password reset
    const okReset = authorizeProfilePasswordChange({
      rawProfile: locked,
      body: { swarmPassword: 'swarm-secret' },
      webAuth: {
        needsPasswordSetup: () => false,
        verifyWebPassword: (pw) => pw === 'swarm-secret'
      }
    });
    assert.deepEqual(okReset, { ok: true, resetViaSwarmPassword: true });

    // Wrong Swarm password -> 401 INVALID_SWARM_PASSWORD
    const badReset = authorizeProfilePasswordChange({
      rawProfile: locked,
      body: { swarmPassword: 'wrong' },
      webAuth: {
        needsPasswordSetup: () => false,
        verifyWebPassword: () => false
      }
    });
    assert.equal(badReset.ok, false);
    assert.equal(badReset.statusCode, 401);
    assert.equal(badReset.code, 'INVALID_SWARM_PASSWORD');

    // Unset Swarm password -> 400 SWARM_PASSWORD_NOT_SET
    const unsetReset = authorizeProfilePasswordChange({
      rawProfile: locked,
      body: { swarmPassword: 'anything' },
      webAuth: {
        needsPasswordSetup: () => true,
        verifyWebPassword: () => true
      }
    });
    assert.equal(unsetReset.ok, false);
    assert.equal(unsetReset.statusCode, 400);
    assert.equal(unsetReset.code, 'SWARM_PASSWORD_NOT_SET');

    // Already-authenticated session token passes via fallbackEnforce without currentPassword
    let fallbackCalled = false;
    const sessOk = authorizeProfilePasswordChange({
      rawProfile: locked,
      body: { newPassword: 'new-pass-123' },
      fallbackEnforce: () => { fallbackCalled = true; return true; }
    });
    assert.equal(fallbackCalled, true);
    assert.deepEqual(sessOk, { ok: true, handledByFallback: true, resetViaSwarmPassword: false });
  });

  it('Header Profile Manager, Swarm-reset modal & Desktop GTK fallbacks are wired', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const brainHubJs = fs.readFileSync(path.join(ROOT, 'public', 'brain-hub.js'), 'utf8');
    const chatHtml = fs.readFileSync(path.join(ROOT, 'public', 'chat.html'), 'utf8');
    const chatHdrJs = fs.readFileSync(path.join(ROOT, 'public', 'chat-global-header.js'), 'utf8');
    const gtkPy = fs.readFileSync(path.join(ROOT, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');

    assert.ok(indexHtml.includes('id="btn-header-profile-manage"'));
    assert.ok(indexHtml.includes('Quản lý hồ sơ'));
    assert.ok(indexHtml.includes('id="btn-mpu-reset-by-swarm"'));
    assert.ok(indexHtml.includes('id="mpp-session-ok-hint"'));
    assert.ok(indexHtml.includes('id="btn-mpp-toggle-swarm-reset"'));
    assert.ok(indexHtml.includes('id="mpp-swarm-password"'));

    assert.ok(appJs.includes('window.openMcpMemoryProfileManager = openProfileManager'));
    assert.ok(appJs.includes("getElementById('header-profile-menu')?.addEventListener('click'"));
    assert.ok(appJs.includes("get('create') === '1'"));
    assert.ok(appJs.includes('...getMemAuthHeaders(state.activeProfile)'));

    assert.ok(brainHubJs.includes('window.openProfilePasswordModal = openProfilePasswordModal'));
    assert.ok(brainHubJs.includes('swarmPassword,'));

    assert.ok(chatHtml.includes('id="btn-chat-header-profile-new"'));
    assert.ok(chatHtml.includes('id="btn-chat-header-profile-manage"'));
    assert.ok(chatHdrJs.includes("window.location.assign('/memory?create=1')"));
    assert.ok(chatHdrJs.includes("window.location.assign('/memory')"));

    assert.ok(gtkPy.includes("window.location.assign('/memory?create=1')"));
    assert.ok(gtkPy.includes("window.location.assign('/memory')"));
    assert.ok(gtkPy.includes('window.openMcpMemoryProfileManager'));
  });
});
