#!/usr/bin/env node
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function fileExists(relPath) {
  return fs.existsSync(path.join(ROOT, relPath));
}

describe('Swarm & Multi-Tab Regression Suite', () => {

  describe('core file existence', () => {
    const required = [
      'src/server.mjs', 'src/swarm.mjs', 'src/verification-harness.mjs',
      'public/app.js', 'public/chat.js', 'public/detachable-tabs.js'
    ];
    for (const f of required) {
      it(`${f} exists`, () => {
        assert.ok(fileExists(f), `${f} must exist`);
      });
    }
  });

  describe('version sync', () => {
    it('package.json has version', () => {
      const pkg = JSON.parse(readSrc('package.json'));
      assert.ok(pkg.version && pkg.version.length > 0);
    });
    it('server.mjs APP_VERSION matches package.json', () => {
      const pkg = JSON.parse(readSrc('package.json'));
      const srv = readSrc('src/server.mjs');
      const m = srv.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)'/);
      assert.ok(m, 'server.mjs must declare APP_VERSION');
      assert.equal(m[1], pkg.version);
    });
  });

  describe('swarm module exports', () => {
    let swarmSrc;
    before(() => { swarmSrc = readSrc('src/swarm.mjs'); });
    it('is non-empty', () => { assert.ok(swarmSrc.length > 100); });
    it('references swarm membership', () => {
      assert.ok(/member|membership|swarm/i.test(swarmSrc));
    });
  });

  describe('swarm API endpoints in server.mjs', () => {
    let srvSrc;
    before(() => { srvSrc = readSrc('src/server.mjs'); });
    it('references /api/swarm', () => { assert.ok(/\/api\/swarm/.test(srvSrc)); });
    it('references /api/nodes', () => { assert.ok(/\/api\/nodes/.test(srvSrc)); });
  });

  describe('multi-tab module structure', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('uses strict mode', () => { assert.ok(tabSrc.includes("'use strict'")); });
    it('has init guard', () => { assert.ok(/__TUNLINK_DETACH_TABS_INIT__/.test(tabSrc)); });
    it('declares BroadcastChannel name', () => { assert.ok(/CHANNEL_NAME/.test(tabSrc)); });
    it('generates WINDOW_ID', () => { assert.ok(/WINDOW_ID/.test(tabSrc)); });
    it('defines DRAG_ACTIVATE_PX', () => { assert.ok(/DRAG_ACTIVATE_PX\s*=/.test(tabSrc)); });
    it('defines TEAROFF_THRESHOLD_PX', () => { assert.ok(/TEAROFF_THRESHOLD_PX\s*=/.test(tabSrc)); });
    it('tracks isDetachedWindow', () => { assert.ok(/isDetachedWindow/.test(tabSrc)); });
    it('defines notify helper', () => { assert.ok(/function\s+notify/.test(tabSrc)); });
    it('defines injectStyles', () => { assert.ok(/injectStyles/.test(tabSrc)); });
    it('manages ctxMenuEl', () => { assert.ok(/closeContextMenu/.test(tabSrc)); });
  });

  describe('multi-tab URL helpers', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('defines toCleanRelativeUrl', () => { assert.ok(/function\s+toCleanRelativeUrl/.test(tabSrc)); });
    it('defines toDetachedFullUrl', () => { assert.ok(/function\s+toDetachedFullUrl/.test(tabSrc)); });
    it('strips embed and detached params', () => {
      assert.ok(/searchParams\.delete\(['"]embed['"]\)/.test(tabSrc));
      assert.ok(/searchParams\.delete\(['"]detached['"]\)/.test(tabSrc));
    });
    it('sets detached=1', () => {
      assert.ok(/searchParams\.set\(['"]detached['"]/.test(tabSrc));
    });
  });

  describe('multi-tab descriptor extraction', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('defines extractTabDescriptor', () => { assert.ok(/function\s+extractTabDescriptor/.test(tabSrc)); });
    it('handles ws-top-tab kind', () => { assert.ok(/ws-top-tab/.test(tabSrc)); });
    it('handles vm-remote kind', () => { assert.ok(/vm-remote/.test(tabSrc)); });
  });

  describe('multi-tab context menu', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('declares ctxMenuEl', () => { assert.ok(/ctxMenuEl/.test(tabSrc)); });
    it('uses tl-tab-ctx-menu class', () => { assert.ok(/tl-tab-ctx-menu/.test(tabSrc)); });
    it('uses tl-tab-ctx-item class', () => { assert.ok(/tl-tab-ctx-item/.test(tabSrc)); });
    it('supports is-danger styling', () => { assert.ok(/is-danger/.test(tabSrc)); });
  });

  describe('multi-tab drag and tear-off', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('uses tl-tab-drag-ghost', () => { assert.ok(/tl-tab-drag-ghost/.test(tabSrc)); });
    it('uses tl-tab-drag-shield', () => { assert.ok(/tl-tab-drag-shield/.test(tabSrc)); });
    it('supports is-tearoff', () => { assert.ok(/is-tearoff/.test(tabSrc)); });
    it('supports is-dock-target', () => { assert.ok(/is-dock-target/.test(tabSrc)); });
    it('uses vm-tabbar-drop-active', () => { assert.ok(/vm-tabbar-drop-active/.test(tabSrc)); });
  });

  describe('BroadcastChannel messaging', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('creates BroadcastChannel', () => { assert.ok(/new\s+BroadcastChannel/.test(tabSrc)); });
    it('uses postMessage', () => { assert.ok(/postMessage/.test(tabSrc)); });
    it('listens for messages', () => { assert.ok(/addEventListener/.test(tabSrc)); });
  });

  describe('workspace tab CSS', () => {
    let tabSrc;
    before(() => { tabSrc = readSrc('public/detachable-tabs.js'); });
    it('styles .tl-ws-tab', () => { assert.ok(/\.tl-ws-tab/.test(tabSrc)); });
    it('styles .vm-ws-tab', () => { assert.ok(/\.vm-ws-tab/.test(tabSrc)); });
    it('styles .tl-tab-toast', () => { assert.ok(/\.tl-tab-toast/.test(tabSrc)); });
    it('applies user-select none', () => { assert.ok(/user-select:\s*none/.test(tabSrc)); });
    it('applies touch-action none', () => { assert.ok(/touch-action:\s*none/.test(tabSrc)); });
  });

  describe('verification harness exports', () => {
    let harnessSrc;
    before(() => { harnessSrc = readSrc('src/verification-harness.mjs'); });
    it('exports enforceNoLiesGate', () => { assert.ok(/enforceNoLiesGate/.test(harnessSrc)); });
    it('exports parseNodeTestSummary', () => { assert.ok(/parseNodeTestSummary/.test(harnessSrc)); });
  });

  describe('app.js swarm state variables', () => {
    let appSrc;
    before(() => { appSrc = readSrc('public/app.js'); });
    it('declares swarmFallbackAttempted', () => { assert.ok(/swarmFallbackAttempted/.test(appSrc)); });
    it('declares swarmMembershipsFallback', () => { assert.ok(/swarmMembershipsFallback/.test(appSrc)); });
    it('declares showAllSwarmNodes', () => { assert.ok(/showAllSwarmNodes/.test(appSrc)); });
    it('declares editingSwarmId', () => { assert.ok(/editingSwarmId/.test(appSrc)); });
    it('declares lastSwarmsUiFp', () => { assert.ok(/lastSwarmsUiFp/.test(appSrc)); });
  });

  describe('app.js swarm API endpoints', () => {
    let appSrc;
    before(() => { appSrc = readSrc('public/app.js'); });
    it('references /api/swarm', () => { assert.ok(/\/api\/swarm/.test(appSrc)); });
    it('references /api/nodes', () => { assert.ok(/\/api\/nodes/.test(appSrc)); });
    it('uses image-engine/status', () => { assert.ok(/image-engine\/status/.test(appSrc)); });
  });

  describe('app.js retry logic', () => {
    let appSrc;
    before(() => { appSrc = readSrc('public/app.js'); });
    it('defines IMG_ENGINE_RETRY_MAX', () => { assert.ok(/IMG_ENGINE_RETRY_MAX/.test(appSrc)); });
    it('defines IMG_ENGINE_BASE_MS', () => { assert.ok(/IMG_ENGINE_BASE_MS/.test(appSrc)); });
    it('defines _imgEngineSleep', () => { assert.ok(/_imgEngineSleep/.test(appSrc)); });
    it('implements retry loop', () => { assert.ok(/fetchNodeImageEngineStatus/.test(appSrc)); });
  });

  describe('app.js 2FA state', () => {
    let appSrc;
    before(() => { appSrc = readSrc('public/app.js'); });
    it('declares pending2faChallengeToken', () => { assert.ok(/pending2faChallengeToken/.test(appSrc)); });
    it('declares lastTotpRecoveryCodes', () => { assert.ok(/lastTotpRecoveryCodes/.test(appSrc)); });
    it('defines resetLogin2faState', () => { assert.ok(/resetLogin2faState/.test(appSrc)); });
  });

  describe('server.mjs structure', () => {
    let srvSrc;
    before(() => { srvSrc = readSrc('src/server.mjs'); });
    it('declares APP_VERSION', () => { assert.ok(/APP_VERSION/.test(srvSrc)); });
    it('has server startup', () => {
      assert.ok(/express|createServer|http|fastify|app\.listen|PORT/.test(srvSrc));
    });
    it('has route definitions', () => {
      assert.ok(/\.(get|post|put|delete|all|use)\s*\(/.test(srvSrc));
    });
  });

  describe('chat module', () => {
    it('public/chat.js exists and is non-empty', () => {
      const chatSrc = readSrc('public/chat.js');
      assert.ok(chatSrc.length > 50);
    });
  });
});
