import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SWARM_CONTINUOUS_MISSION_BRIEF,
  buildSwarmResearchFanOutSubtasks,
  shouldEscalateNodeOffline
} from '../src/evolution/index.mjs';
import { DEFAULT_OVERNIGHT_CONFIG, OvernightEvolver } from '../src/overnight-evolver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Continuous Swarm evolution mission helpers', () => {
  it('defines concise mission brief covering UX, 3-OS configs, and modular code', () => {
    assert.equal(typeof SWARM_CONTINUOUS_MISSION_BRIEF, 'string');
    assert.ok(SWARM_CONTINUOUS_MISSION_BRIEF.length > 40 && SWARM_CONTINUOUS_MISSION_BRIEF.length < 400);
    assert.match(SWARM_CONTINUOUS_MISSION_BRIEF, /buttons/i);
    assert.match(SWARM_CONTINUOUS_MISSION_BRIEF, /Linux\/macOS\/Windows/i);
  });

  it('buildSwarmResearchFanOutSubtasks returns 6 independent subtasks with valid weights', () => {
    const subs = buildSwarmResearchFanOutSubtasks({ snapshot: { onlineNodes: 3, driftedNodes: 0 }, openBugs: [] });
    assert.equal(subs.length, 6);
    assert.deepEqual(subs.slice(0, 3).map((s) => s.id), ['ui-buttons', 'cross-os-config', 'swarm-code-quality']);
    assert.deepEqual(subs.slice(0, 3).map((s) => s.weight), ['light', 'heavy', 'heavy']);
    assert.ok(subs.every((s) => s.prompt.length >= 40));
  });

  it('shouldEscalateNodeOffline ignores planned updates/stops and flags unexplained drops', () => {
    assert.equal(shouldEscalateNodeOffline({ nodeId: '' }), false);
    assert.equal(shouldEscalateNodeOffline({ nodeId: '   ' }), false);
    assert.equal(shouldEscalateNodeOffline({ nodeId: 'node-1', updaterStatus: 'updating' }), false);
    assert.equal(shouldEscalateNodeOffline({ nodeId: 'node-1', updaterStatus: 'restarting' }), false);
    assert.equal(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'update-restart' }), false);
    assert.equal(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'graceful shutdown' }), false);
    assert.equal(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'WS_DISCONNECTED' }), true);
    assert.equal(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'LEASE_EXPIRED' }), true);
  });

  it('DEFAULT_OVERNIGHT_CONFIG runs continuously on 8m cadence with initial delay', () => {
    assert.equal(DEFAULT_OVERNIGHT_CONFIG.schedulerIntervalMs, 8 * 60 * 1000);
    assert.equal(DEFAULT_OVERNIGHT_CONFIG.maxCyclesPerWindow, 72);
    assert.equal(DEFAULT_OVERNIGHT_CONFIG.maxAutonomousReleasesPerWindow, 24);
    assert.equal(DEFAULT_OVERNIGHT_CONFIG.initialDelayMs, 60_000);

    const ev = new OvernightEvolver({ config: { initialDelayMs: 60_000 } });
    ev.startScheduler();
    assert.ok(ev._initialTimer && ev._timer);
    ev.stopScheduler();
    assert.equal(ev._initialTimer, null);
    assert.equal(ev._timer, null);
  });

  it('static wiring in src/server.mjs connects mission fan-out & unexplained node-down alerts', () => {
    const srv = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
    assert.ok(srv.includes('SWARM_CONTINUOUS_MISSION_BRIEF'));
    assert.ok(srv.includes('buildSwarmResearchFanOutSubtasks'));
    assert.ok(srv.includes('shouldEscalateNodeOffline'));
    assert.ok(srv.includes('runParallelFanOut'));
    assert.ok(srv.includes("source: 'node-watchdog'"));
  });
});
