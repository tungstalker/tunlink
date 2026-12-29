import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAutonomousResearchQuery,
  shouldTriggerAutonomousDevelop
} from '../src/evolution/index.mjs';
import { OvernightEvolver } from '../src/overnight-evolver.mjs';
import { SelfEvolveManager } from '../src/self-evolve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('buildAutonomousResearchQuery', () => {
  it('anonymizes IPv4, local paths, secret tokens, and emails', () => {
    const q = buildAutonomousResearchQuery({
      openBugs: [{
        title: 'Timeout connecting 192.168.1.100 using sk-1234567890abcdef and user@example.com in /home/alice/my-app/src/a.mjs',
        file: 'src/a.mjs'
      }]
    });
    assert.ok(q.length > 0 && q.length <= 160);
    assert.equal(q.includes('192.168.1.100'), false);
    assert.equal(q.includes('sk-1234567890abcdef'), false);
    assert.equal(q.includes('user@example.com'), false);
    assert.equal(q.includes('/home/alice'), false);
    assert.ok(q.includes('a.mjs'));
    assert.ok(q.includes('Node.js ESM fix'));
  });

  it('uses snapshot hints and safe fallback on empty input', () => {
    assert.ok(buildAutonomousResearchQuery({ snapshot: { driftedNodes: 1 } }).includes('git reconnect'));
    assert.ok(buildAutonomousResearchQuery({ snapshot: { activeIncidents: 2 } }).includes('health recovery'));
    assert.ok(buildAutonomousResearchQuery().includes('Node.js'));
  });
});

describe('shouldTriggerAutonomousDevelop', () => {
  const okBase = {
    enabled: true,
    hostState: 'IDLE',
    peerHealingActive: false,
    diskOk: true,
    testsOk: true,
    recentAutoReleases: 0,
    maxReleasesPerWindow: 4
  };

  it('enforces all safety gates in order', () => {
    assert.deepEqual(shouldTriggerAutonomousDevelop({ ...okBase, enabled: false }), { allow: false, reason: 'DISABLED' });
    assert.deepEqual(shouldTriggerAutonomousDevelop({ ...okBase, hostState: 'gaming' }), { allow: false, reason: 'HOST_STATE_GAMING' });
    assert.deepEqual(shouldTriggerAutonomousDevelop({ ...okBase, peerHealingActive: true }), { allow: false, reason: 'PEER_HEALING_ACTIVE' });
    assert.deepEqual(shouldTriggerAutonomousDevelop({ ...okBase, diskOk: false }), { allow: false, reason: 'DISK_CAP_EXCEEDED' });
    assert.deepEqual(shouldTriggerAutonomousDevelop({ ...okBase, testsOk: false }), { allow: false, reason: 'TESTS_FAILED' });
    assert.deepEqual(shouldTriggerAutonomousDevelop({ ...okBase, recentAutoReleases: 4, maxReleasesPerWindow: 4 }), { allow: false, reason: 'RELEASE_CAP_REACHED' });
    assert.deepEqual(shouldTriggerAutonomousDevelop(okBase), { allow: true, reason: 'OK' });
  });
});

describe('SelfEvolveManager & OvernightEvolver autonomous R&D wiring', () => {
  it('planEvolutionRoadmap calls _runAutonomousWebResearch and stores webResearchSources', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rnd-map-'));
    try {
      let researchedQuery = '';
      const mgr = new SelfEvolveManager({
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: {
          _runAutonomousWebResearch: async (q) => {
            researchedQuery = q;
            return { ok: true, note: 'Found reconnect pattern', sources: ['https://example.com/guide'] };
          },
          callNodeAi: async () => ({
            reply: JSON.stringify({
              proposals: [{ id: 'p-1', title: 'Add backoff guard', priority: 'high', category: 'reliability', files: ['src/agent-tunnel.mjs'], summary: 'Safe patch' }]
            })
          })
        }
      });
      const out = await mgr.planEvolutionRoadmap({
        bugTracker: { listBugs: () => [] },
        notes: 'Optimize reconnect stability',
        roadmapPath: path.join(tmp, 'roadmap.json')
      });
      assert.equal(out.ok, true);
      assert.ok(researchedQuery.includes('Optimize reconnect stability'));
      assert.deepEqual(out.roadmap.webResearchSources, ['https://example.com/guide']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('OvernightEvolver calls autonomousDevelopFn when healthy IDLE and skips when tests fail', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rnd-ov-'));
    try {
      let devCalls = 0;
      const ev = new OvernightEvolver({
        dataDir: tmp,
        runRegressionTestsFn: async () => ({ ok: true, total: 10, pass: 10, fail: 0, durationMs: 5 }),
        autonomousDevelopFn: async () => {
          devCalls += 1;
          return { ok: true, published: false };
        }
      });
      const r1 = await ev.runCycle({ force: true, reason: 'test-pass' });
      assert.equal(r1.ok, true);
      assert.equal(devCalls, 1);

      const evFail = new OvernightEvolver({
        dataDir: tmp,
        runRegressionTestsFn: async () => ({ ok: false, total: 10, pass: 9, fail: 1, durationMs: 5, excerpt: 'boom' }),
        autonomousDevelopFn: async () => {
          devCalls += 1;
          return { ok: true };
        }
      });
      const r2 = await evFail.runCycle({ force: true, reason: 'test-fail' });
      assert.equal(r2.cycle.autonomousDevelop.reason, 'TESTS_FAILED');
      assert.equal(devCalls, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('static source wiring checks', () => {
    const selfSrc = fs.readFileSync(path.join(ROOT, 'src', 'self-evolve.mjs'), 'utf8');
    const ovSrc = fs.readFileSync(path.join(ROOT, 'src', 'overnight-evolver.mjs'), 'utf8');
    const srvSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
    assert.ok(selfSrc.includes('_runAutonomousWebResearch'));
    assert.ok(ovSrc.includes('autonomousDevelopFn'));
    assert.ok(srvSrc.includes('swarm.callNodeAi'));
    assert.ok(srvSrc.includes('autonomousDevelopFn'));
  });
});
