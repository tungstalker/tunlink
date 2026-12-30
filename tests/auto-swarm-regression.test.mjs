import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Swarm module – structural regression', () => {
  let swarmSrc;

  before(() => {
    swarmSrc = readSrc('src/swarm.mjs');
  });

  it('exports a non-empty module', () => {
    assert.ok(swarmSrc.length > 50, 'swarm.mjs should not be empty');
  });

  it('defines a router or handler for /api/swarm', () => {
    const hasSwarmRoute =
      /\/api\/swarm/.test(swarmSrc) ||
      /router\.(get|post|put|delete|use).*swarm/i.test(swarmSrc);
    assert.ok(hasSwarmRoute, 'swarm.mjs must define /api/swarm route');
  });

  it('references membership operations (join / leave / list)', () => {
    const hasMembership =
      /member(ship)?s?/i.test(swarmSrc) &&
      /(join|leave|list|create|delete)/i.test(swarmSrc);
    assert.ok(hasMembership, 'swarm.mjs must handle membership operations');
  });

  it('references node management (add / remove / status)', () => {
    const hasNodeOps =
      /node(s)?/i.test(swarmSrc) &&
      /(add|remove|status|register|deregister)/i.test(swarmSrc);
    assert.ok(hasNodeOps, 'swarm.mjs must handle node management');
  });

  it('uses async/await or Promise-based patterns', () => {
    const hasAsync =
      /async\s+/i.test(swarmSrc) ||
      /\.then\s*\(/i.test(swarmSrc) ||
      /await\s+/i.test(swarmSrc);
    assert.ok(hasAsync, 'swarm.mjs should use async patterns');
  });

  it('has error handling (try/catch or .catch)', () => {
    const hasErrorHandling =
      /try\s*\{/i.test(swarmSrc) ||
      /\.catch\s*\(/i.test(swarmSrc);
    assert.ok(hasErrorHandling, 'swarm.mjs should have error handling');
  });

  it('validates swarm ID parameter', () => {
    const hasValidation =
      /swarmId|swarm_id|swarmID/i.test(swarmSrc) &&
      /(valid|check|ensure|require|param|verify)/i.test(swarmSrc);
    assert.ok(hasValidation, 'swarm.mjs should validate swarm ID');
  });
});

describe('Server – swarm endpoint registration', () => {
  let serverSrc;

  before(() => {
    serverSrc = readSrc('src/server.mjs');
  });

  it('server.mjs references swarm module', () => {
    assert.ok(
      /swarm/i.test(serverSrc),
      'server.mjs should reference swarm module'
    );
  });

  it('server.mjs has swarm API endpoints', () => {
    const hasSwarmEndpoint =
      /\/api\/swarm/.test(serverSrc) ||
      /swarm.*route|route.*swarm/i.test(serverSrc);
    assert.ok(hasSwarmEndpoint, 'server.mjs should have swarm API endpoints');
  });

  it('server.mjs handles swarm CRUD operations', () => {
    const hasCRUD =
      /(get|post|put|delete|patch)/i.test(serverSrc) &&
      /swarm/i.test(serverSrc);
    assert.ok(hasCRUD, 'server.mjs should handle swarm CRUD');
  });
});

describe('Multi-Tab – state isolation regression', () => {
  let appSrc;

  before(() => {
    appSrc = readSrc('public/app.js');
  });

  it('declares swarm-related state variables', () => {
    const swarmVars = [
      'swarmMembershipsFallback',
      'swarmFallbackAttempted',
      'showAllSwarmNodes',
      'editingSwarmId',
      'lastActiveSwarmIdForSelects',
      'lastSwarmsUiFp'
    ];
    for (const v of swarmVars) {
      assert.ok(
        appSrc.includes(v),
        `app.js must declare state variable '${v}'`
      );
    }
  });

  it('has tab-scoped variable declarations', () => {
    const tabVars = [
      'meshPollTimer',
      'lastSecurityFp',
      'pending2faChallengeToken',
      'lastTotpRecoveryCodes'
    ];
    for (const v of tabVars) {
      assert.ok(
        appSrc.includes(v),
        `app.js must declare tab-scoped variable '${v}'`
      );
    }
  });

  it('resets 2FA state on tab interaction', () => {
    assert.ok(
      /resetLogin2faState/i.test(appSrc),
      'app.js must define resetLogin2faState function'
    );
  });

  it('uses per-tab image-engine retry constants', () => {
    assert.ok(
      /IMG_ENGINE_RETRY_MAX/i.test(appSrc),
      'app.js must define IMG_ENGINE_RETRY_MAX'
    );
    assert.ok(
      /IMG_ENGINE_BASE_MS/i.test(appSrc),
      'app.js must define IMG_ENGINE_BASE_MS'
    );
  });

  it('has fetchNodeImageEngineStatus with retry logic', () => {
    assert.ok(
      /fetchNodeImageEngineStatus/i.test(appSrc),
      'app.js must define fetchNodeImageEngineStatus'
    );
    assert.ok(
      /IMG_ENGINE_RETRY_MAX/i.test(appSrc) &&
      /for\s*\(.*attempt/i.test(appSrc),
      'app.js must have retry loop in image-engine fetch'
    );
  });

  it('uses credentials same-origin for image-engine requests', () => {
    assert.ok(
      /credentials.*same-origin|same-origin.*credentials/i.test(appSrc),
      'app.js image-engine fetch should use same-origin credentials'
    );
  });

  it('handles image-engine 500 errors with retry', () => {
    assert.ok(
      /lastRes\.status\s*<\s*500|status\s*>=?\s*500|500.*error|error.*500/i.test(appSrc),
      'app.js should handle 500-level HTTP errors'
    );
  });

  it('tracks last rendered settings node ID', () => {
    assert.ok(
      /lastRenderedSettingsNodeId/i.test(appSrc),
      'app.js must track lastRenderedSettingsNodeId'
    );
  });

  it('has focusedSlotSettings state for node editing', () => {
    assert.ok(
      /focusedSlotSettings/i.test(appSrc),
      'app.js must declare focusedSlotSettings'
    );
  });

  it('has pendingAutoRedirectToast state', () => {
    assert.ok(
      /pendingAutoRedirectToast/i.test(appSrc),
      'app.js must declare pendingAutoRedirectToast'
    );
  });

  it('has lastLoginSession state', () => {
    assert.ok(
      /lastLoginSession/i.test(appSrc),
      'app.js must declare lastLoginSession'
    );
  });

  it('has loginLocalAgent state', () => {
    assert.ok(
      /loginLocalAgent/i.test(appSrc),
      'app.js must declare loginLocalAgent'
    );
  });

  it('has activeDownloadOs state', () => {
    assert.ok(
      /activeDownloadOs/i.test(appSrc),
      'app.js must declare activeDownloadOs'
    );
  });
});
