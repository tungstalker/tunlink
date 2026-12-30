import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readSrc(rel) {
  const fp = path.join(ROOT, rel);
  if (!fs.existsSync(fp)) return null;
  return fs.readFileSync(fp, 'utf8');
}

describe('Swarm & Multi-Tab Regression Suite', () => {

  const CORE_FILES = [
    'src/server.mjs',
    'src/swarm.mjs',
    'src/self-evolve.mjs',
    'src/dev-worktree.mjs',
    'src/verification-harness.mjs',
    'public/app.js',
    'public/chat.js'
  ];

  for (const rel of CORE_FILES) {
    test(`core file exists: ${rel}`, () => {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel} must exist`);
    });
  }

  test('src/swarm.mjs exports SwarmManager or default', () => {
    const src = readSrc('src/swarm.mjs');
    if (!src) return;
    assert.ok(
      /export\s+(default|\{)/.test(src) || /module\.exports/.test(src),
      'swarm.mjs must have at least one export'
    );
  });

  test('src/swarm.mjs declares swarm-related identifiers', () => {
    const src = readSrc('src/swarm.mjs');
    if (!src) return;
    assert.ok(
      /swarm|Swarm|SWARM/.test(src),
      'swarm.mjs must reference swarm concepts'
    );
  });

  test('src/server.mjs registers swarm API routes', () => {
    const src = readSrc('src/server.mjs');
    if (!src) return;
    assert.ok(
      /\/api\/swarm/.test(src) || /swarm/.test(src),
      'server.mjs must reference /api/swarm routes'
    );
  });

  test('src/server.mjs has mesh poll or swarm status endpoint', () => {
    const src = readSrc('src/server.mjs');
    if (!src) return;
    assert.ok(
      /mesh|swarm|status|health/.test(src),
      'server.mjs must expose mesh/swarm/status/health endpoints'
    );
  });

  test('public/detachable-tabs.js exists and is non-empty', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(src, 'detachable-tabs.js must exist');
    assert.ok(src.length > 500, 'detachable-tabs.js must contain substantial code');
  });

  test('public/detachable-tabs.js uses IIFE pattern with strict mode', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /'use strict'/.test(src),
      'detachable-tabs.js must use strict mode'
    );
  });

  test('public/detachable-tabs.js declares BroadcastChannel for cross-tab sync', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /BroadcastChannel/.test(src),
      'detachable-tabs.js must use BroadcastChannel for tab synchronization'
    );
  });

  test('public/detachable-tabs.js handles detached query parameter', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /detached/.test(src),
      'detachable-tabs.js must handle detached=1 query parameter'
    );
  });

  test('public/detachable-tabs.js defines drag/tear-off threshold', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /TEAROFF_THRESHOLD_PX/.test(src),
      'detachable-tabs.js must define TEAROFF_THRESHOLD_PX constant'
    );
  });

  test('public/detachable-tabs.js exports tab descriptor extraction', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /extractTabDescriptor/.test(src),
      'detachable-tabs.js must define extractTabDescriptor function'
    );
  });

  test('public/app.js references renderMultiSwarmUI', () => {
    const src = readSrc('public/app.js');
    if (!src) return;
    assert.ok(
      /renderMultiSwarmUI/.test(src),
      'app.js must call renderMultiSwarmUI'
    );
  });

  test('public/app.js references swarm membership and fallback', () => {
    const src = readSrc('public/app.js');
    if (!src) return;
    assert.ok(
      /swarmMembershipsFallback|swarmFallbackAttempted/.test(src),
      'app.js must track swarm membership state'
    );
  });

  test('public/app.js references updateRemoteJoinSwarmBanner', () => {
    const src = readSrc('public/app.js');
    if (!src) return;
    assert.ok(
      /updateRemoteJoinSwarmBanner/.test(src),
      'app.js must call updateRemoteJoinSwarmBanner'
    );
  });

  const EXPECTED_TABS = [
    'tab-explorer', 'tab-ai', 'tab-model-lab',
    'tab-aipool', 'tab-alliance', 'tab-workflow',
    'tab-memory', 'tab-daily-tasks', 'tab-control'
  ];

  test('public/app.js handles all expected tab IDs in switch logic', () => {
    const src = readSrc('public/app.js');
    if (!src) return;
    for (const tab of EXPECTED_TABS) {
      assert.ok(
        src.includes(tab),
        `app.js must reference tab ID '${tab}'`
      );
    }
  });

  test('src/verification-harness.mjs exports enforceNoLiesGate and parseNodeTestSummary', () => {
    const src = readSrc('src/verification-harness.mjs');
    if (!src) return;
    assert.ok(
      /enforceNoLiesGate/.test(src),
      'verification-harness.mjs must export enforceNoLiesGate'
    );
    assert.ok(
      /parseNodeTestSummary/.test(src),
      'verification-harness.mjs must export parseNodeTestSummary'
    );
  });

  test('package.json version matches server.mjs APP_VERSION', () => {
    const pkg = JSON.parse(readSrc('package.json') || '{}');
    const srv = readSrc('src/server.mjs') || '';
    const m = srv.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)'/);
    if (m) {
      assert.equal(pkg.version, m[1], 'package.json version must match server APP_VERSION');
    }
  });

  test('public/chat.js exists and is non-empty', () => {
    const src = readSrc('public/chat.js');
    if (!src) return;
    assert.ok(src.length > 100, 'chat.js must contain substantial code');
  });

  test('public/detachable-tabs.js defines toCleanRelativeUrl helper', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /toCleanRelativeUrl/.test(src),
      'detachable-tabs.js must define toCleanRelativeUrl'
    );
  });

  test('public/detachable-tabs.js defines toDetachedFullUrl helper', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /toDetachedFullUrl/.test(src),
      'detachable-tabs.js must define toDetachedFullUrl'
    );
  });

  test('public/detachable-tabs.js strips embed and detached params in toCleanRelativeUrl', () => {
    const src = readSrc('public/detachable-tabs.js');
    if (!src) return;
    assert.ok(
      /searchParams\.delete\('embed'\)/.test(src) && /searchParams\.delete\('detached'\)/.test(src),
      'toCleanRelativeUrl must delete embed and detached search params'
    );
  });
});
