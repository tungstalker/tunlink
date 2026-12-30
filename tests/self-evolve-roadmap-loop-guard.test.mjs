import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SelfEvolveManager, createWorktreeToolkit } from '../src/self-evolve.mjs';

describe('v5.25.312 Self-Evolve phantom import & roadmap loop guards', () => {
  it('createRegressionTest rejects missing relative imports and accepts existing files & built-ins', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-regtest-guard-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'real-helper.mjs'), 'export const answer = 42;\n', 'utf8');
      const tk = createWorktreeToolkit(tmp);

      assert.throws(
        () => tk.createRegressionTest(
          'tests/auto-phantom-public.test.mjs',
          "import test from 'node:test';\nimport { robustFetch } from '../public/fetch-wrapper.js';\ntest('x', () => { void robustFetch; });\n"
        ),
        /import file không tồn tại: \.\.\/public\/fetch-wrapper\.js/
      );

      assert.throws(
        () => tk.createRegressionTest(
          'tests/auto-phantom-src.test.mjs',
          "import test from 'node:test';\nimport { x } from '../src/utils/fetchWrapper.mjs';\ntest('x', () => { void x; });\n"
        ),
        /import file không tồn tại: \.\.\/src\/utils\/fetchWrapper\.mjs/
      );

      const okRes = tk.createRegressionTest(
        'tests/auto-valid.test.mjs',
        "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { answer } from '../src/real-helper.mjs';\ntest('ok', () => { assert.equal(answer, 42); });\n"
      );
      assert.equal(okRes.ok, true);
      assert.equal(okRes.path, 'tests/auto-valid.test.mjs');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('runAutonomousEvolutionCycle marks proposal failed immediately on escalateToAntigravity', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-cycle-escalate-'));
    const roadmapPath = path.join(tmp, 'roadmap.json');
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: null
      });
      mgr._checkDiskCap = () => ({ allowed: true });
      mgr.saveRoadmap({
        updatedAt: new Date().toISOString(),
        proposals: [{
          id: 'prop-esc-1',
          title: 'Dead Fetch Wrapper',
          priority: 'high',
          category: 'reliability',
          files: [],
          summary: 'Should stop retrying after escalation',
          status: 'pending'
        }]
      }, roadmapPath);
      mgr.runSelfHealV2 = async () => ({
        ok: false,
        escalateToAntigravity: true,
        error: 'ERR_MODULE_NOT_FOUND'
      });

      const res = await mgr.runAutonomousEvolutionCycle({ roadmapPath });
      assert.equal(res.ok, false);
      const saved = mgr.getRoadmap(roadmapPath);
      const prop = saved.proposals.find((p) => p.id === 'prop-esc-1');
      assert.equal(prop.status, 'failed');
      assert.equal(prop.attempts, 1);
      assert.match(prop.lastError, /ERR_MODULE_NOT_FOUND/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('runAutonomousEvolutionCycle marks proposal failed after 2 transient failures', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-cycle-retries-'));
    const roadmapPath = path.join(tmp, 'roadmap.json');
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: null
      });
      mgr._checkDiskCap = () => ({ allowed: true });
      mgr.saveRoadmap({
        updatedAt: new Date().toISOString(),
        proposals: [{
          id: 'prop-retry-1',
          title: 'Transient Flake',
          priority: 'medium',
          category: 'reliability',
          files: [],
          summary: 'Retries once then fails',
          status: 'pending'
        }]
      }, roadmapPath);
      mgr.runSelfHealV2 = async () => ({ ok: false, error: 'transient' });

      await mgr.runAutonomousEvolutionCycle({ roadmapPath });
      let prop = mgr.getRoadmap(roadmapPath).proposals.find((p) => p.id === 'prop-retry-1');
      assert.equal(prop.status, 'pending');
      assert.equal(prop.attempts, 1);

      await mgr.runAutonomousEvolutionCycle({ roadmapPath });
      prop = mgr.getRoadmap(roadmapPath).proposals.find((p) => p.id === 'prop-retry-1');
      assert.equal(prop.status, 'failed');
      assert.equal(prop.attempts, 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('planEvolutionRoadmap skips bugs matching failed proposals and deduplicates normalized titles', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-plan-dedup-'));
    const roadmapPath = path.join(tmp, 'roadmap.json');
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: null
      });
      mgr.saveRoadmap({
        updatedAt: new Date().toISOString(),
        proposals: [{
          id: 'prop-dead',
          title: 'Khắc phục lỗi: Dead Fetch Wrapper',
          priority: 'high',
          category: 'reliability',
          files: [],
          summary: 'Already failed',
          status: 'failed'
        }]
      }, roadmapPath);

      const out = await mgr.planEvolutionRoadmap({
        bugTracker: {
          listBugs: () => [
            { id: 'b1', title: 'Dead Fetch Wrapper', severity: 'high' },
            { id: 'b2', title: 'Khắc phục lỗi: Foo', severity: 'high' },
            { id: 'b3', title: 'Foo', severity: 'medium' }
          ]
        },
        roadmapPath,
        enableWebResearch: false
      });

      assert.equal(out.ok, true);
      const pending = out.roadmap.proposals.filter((p) => p.status === 'pending');
      const failed = out.roadmap.proposals.filter((p) => p.status === 'failed');
      assert.equal(pending.length, 1);
      assert.equal(pending[0].title, 'Khắc phục lỗi: Foo');
      assert.equal(failed.length, 1);
      assert.equal(failed[0].id, 'prop-dead');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
