import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SelfEvolveManager } from '../src/self-evolve.mjs';
import { AutoUpdater } from '../src/updater.mjs';

describe('v5.25.307 autonomous Self-Evolve stability guards', () => {
  it('planEvolutionRoadmap strips repeated "Khắc phục lỗi:" prefixes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-title-dedup-'));
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: null
      });
      const out = await mgr.planEvolutionRoadmap({
        bugTracker: {
          listBugs: () => [{ id: 'b1', title: 'Khắc phục lỗi: Khắc phục lỗi: Timeout fetch', detail: 'Retry cleanly', severity: 'high' }]
        },
        roadmapPath: path.join(tmp, 'roadmap.json'),
        enableWebResearch: false
      });
      assert.equal(out.ok, true);
      assert.equal(out.roadmap.proposals[0].title, 'Khắc phục lỗi: Timeout fetch');
      assert.equal(out.roadmap.proposals[0].title.includes('Khắc phục lỗi: Khắc phục lỗi:'), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('AutoUpdater.stageLocalCache skips staging unpushed local HEAD ahead of origin/main', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-stage-guard-'));
    try {
      const repoDir = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      const git = (...args) => execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' });

      git('init', '-b', 'main');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test Bot');
      fs.writeFileSync(path.join(repoDir, 'a.txt'), 'base\n');
      git('add', 'a.txt');
      git('commit', '-m', 'base');
      const baseSha = git('rev-parse', 'HEAD').toString().trim();
      git('update-ref', 'refs/remotes/origin/main', baseSha);

      // Local unpushed commit (simulates Hub local self-evolve commit)
      fs.writeFileSync(path.join(repoDir, 'a.txt'), 'local-evolve\n');
      git('add', 'a.txt');
      git('commit', '-m', 'local-evolve');

      const updater = new AutoUpdater({ repoDir, dataDir, defaultBranch: 'main' });
      const res = await updater.stageLocalCache({ syncInstallers: false });
      assert.equal(res.ok, false);
      assert.equal(res.skippedUnpushedHead, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('src/self-evolve.mjs forbids phantom imports in regressionTest', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src', 'self-evolve.mjs'), 'utf8');
    assert.ok(src.includes('Chỉ import các file ĐÃ TỒN TẠI trong repo'));
  });
});
