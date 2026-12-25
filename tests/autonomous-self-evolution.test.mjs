import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SelfControlEngine, ALLOWED_SELF_CONTROL_ACTIONS } from '../src/self-control.mjs';
import { SelfEvolveManager } from '../src/self-evolve.mjs';
import { AutoBugTracker } from '../src/verification-harness.mjs';

test('SelfControlEngine executes allowed actions, blocks unsafe actions, and writes JSONL audit log', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-sc-'));
  try {
    const auditPath = path.join(tmp, 'audit.jsonl');
    const engine = new SelfControlEngine({
      auditPath,
      repoRoot: tmp,
      getHealth: async () => ({ ok: true, version: '5.25.48' }),
      getRoster: async () => ({ roster: [{ nodeId: 'n1' }] })
    });
    assert.ok(ALLOWED_SELF_CONTROL_ACTIONS.includes('monitoring_rollout'));
    const h = await engine.execute('get_health');
    assert.equal(h.ok, true);
    assert.equal(h.data.version, '5.25.48');

    const blocked = await engine.execute('rm_rf_everything');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blocked, true);

    const lines = fs.readFileSync(auditPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].action, 'get_health');
    assert.equal(lines[1].blocked, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SelfEvolveManager.planEvolutionRoadmap saves prioritized proposals from bugs and falls back cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-evo-'));
  try {
    const roadmapPath = path.join(tmp, 'roadmap.json');
    const bugTracker = new AutoBugTracker({ storePath: path.join(tmp, 'bugs.json'), repoRoot: tmp });
    bugTracker.registerBug({ source: 'syntax', severity: 'critical', title: 'Crash in foo.mjs', file: 'src/foo.mjs' });

    const se = new SelfEvolveManager({
      repoRoot: tmp,
      storePath: path.join(tmp, 'evolve.json'),
      getConfig: () => ({ nodeId: 'n1' }),
      swarm: null
    });
    const out = await se.planEvolutionRoadmap({ bugTracker, roadmapPath });
    assert.equal(out.ok, true);
    assert.equal(out.roadmap.openBugsCount, 1);
    assert.ok(out.roadmap.proposals.length >= 1);
    assert.match(out.roadmap.proposals[0].title, /foo\.mjs/);
    assert.equal(se.getRoadmap(roadmapPath).proposals.length, out.roadmap.proposals.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
