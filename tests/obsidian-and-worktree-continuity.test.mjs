import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-obs-cont-'));
process.env.TUNLINK_DATA_DIR = tempDataDir;

const {
  createIsolatedWorktree,
  collectWorktreeChanges,
  sanitizeVerifyCommand,
  detectProjectHarnessRecommendation
} = await import('../src/dev-worktree.mjs');
const { LocalAiSkillManager } = await import('../src/local-ai-skills.mjs');
const { ObsidianVaultManager } = await import('../src/obsidian-vault.mjs');
const { getEssentialSoftwareCatalog } = await import('../src/machine-setup.mjs');

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const extraDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  extraDirs.push(dir);
  return dir;
}

after(() => {
  for (const d of [tempDataDir, ...extraDirs]) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe('Obsidian Knowledge Vault, Project Harness & Multi-Wave Worktree Continuity', () => {
  it('1. sanitizeVerifyCommand defers missing downstream test/check files inside worktreeDir', () => {
    const wt = makeTempDir('tunlink-wt-san-');
    fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'src', 'learning-signals.mjs'), 'export const ok = true;\n', 'utf8');

    // Downstream test file does not exist yet in this subtask worktree -> defer that command cleanly
    const deferred = sanitizeVerifyCommand(
      'node --check src/learning-signals.mjs && node --test tests/learning-signals.test.mjs',
      wt
    );
    assert.equal(deferred, 'node --check src/learning-signals.mjs');

    // Once the test file exists in worktree, it stays enabled
    fs.mkdirSync(path.join(wt, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'tests', 'learning-signals.test.mjs'), 'import assert from "node:assert";\n', 'utf8');
    const full = sanitizeVerifyCommand(
      'node --check src/learning-signals.mjs && node --test tests/learning-signals.test.mjs',
      wt
    );
    assert.equal(full, 'node --check src/learning-signals.mjs && node --test tests/learning-signals.test.mjs');
  });

  it('2. createIsolatedWorktree seeds upstream patches & collectWorktreeChanges only extracts new edits', async () => {
    const repoDir = makeTempDir('tunlink-repo-seed-');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'base.mjs'), 'export const v = 1;\n', 'utf8');

    const wt = await createIsolatedWorktree(repoDir, {
      label: 'wave2',
      seedPatches: [
        { path: 'src/learning-signals.mjs', content: 'export function logSignal() { return true; }\n' }
      ]
    });
    try {
      assert.equal(
        fs.existsSync(path.join(wt.worktreeDir, 'src', 'learning-signals.mjs')),
        true,
        'Downstream worktree must see seeded upstream file'
      );

      // Write a downstream file using the seeded module
      fs.mkdirSync(path.join(wt.worktreeDir, 'tests'), { recursive: true });
      fs.writeFileSync(path.join(wt.worktreeDir, 'tests', 'learning-signals.test.mjs'), 'import { logSignal } from "../src/learning-signals.mjs";\n', 'utf8');

      const collected = await collectWorktreeChanges(wt);
      const paths = collected.patches.map((p) => p.path);
      assert.ok(paths.includes('tests/learning-signals.test.mjs'), 'Newly created downstream file should be collected');
      assert.ok(!paths.includes('src/learning-signals.mjs'), 'Untouched seeded upstream file should NOT be re-emitted as a duplicate edit');
    } finally {
      await wt.cleanup();
    }
  });

  it('3. detectProjectHarnessRecommendation & LocalAiSkillManager.autoAllocateProjectHarness tailor TunLink & stacks', () => {
    const rec = detectProjectHarnessRecommendation(ROOT_DIR);
    assert.equal(rec.stackLabel, 'Node.js ESM • TunLink Mesh AI');
    assert.equal(rec.worktreeIsolation, true);
    assert.equal(rec.seedUpstreamPatches, true);
    assert.equal(rec.preferredEngine, 'local-ai');
    assert.ok(rec.protectedPaths.includes('src/auth.mjs'));
    assert.ok(rec.verifyChecklist.includes('AGENTS.md'));

    const pyDir = makeTempDir('tunlink-py-repo-');
    fs.writeFileSync(path.join(pyDir, 'pyproject.toml'), '[project]\nname="demo"\n', 'utf8');
    const pyRec = detectProjectHarnessRecommendation(pyDir);
    assert.equal(pyRec.stackLabel, 'Python');
    assert.equal(pyRec.testCommand, 'pytest -q');

    const skills = new LocalAiSkillManager({ dataDir: tempDataDir });
    const alloc = skills.autoAllocateProjectHarness('node-1:tunlink', ROOT_DIR, { force: true });
    assert.equal(alloc.ok, true);
    const eff = skills.getEffectiveHarness('node-1:tunlink');
    assert.equal(eff.stackLabel, 'Node.js ESM • TunLink Mesh AI');
    assert.equal(eff.seedUpstreamPatches, true);
    assert.equal(eff.preferredModel, 'qwen2.5-coder:14b');
  });

  it('4. ObsidianVaultManager handles Vault init, Secret Redaction, Sync, Links/Backlinks & AI Memory Injection', () => {
    const vaultDataDir = makeTempDir('tunlink-obsidian-');
    const obs = new ObsidianVaultManager({ dataDir: vaultDataDir });
    const st = obs.getStatus();
    assert.equal(st.ok, true);
    assert.ok(st.noteCount >= 2);
    assert.ok(fs.existsSync(path.join(st.vaultPath, '.obsidian', 'app.json')));

    const saved = obs.saveNote('01-Projects/DemoNote.md', '# Demo Note\n\nSecret ghp_1234567890abcdefghij123456 should never persist.\nLink to [[TunLink]] and [[Home]].');
    assert.ok(!saved.content.includes('ghp_1234567890'), 'Secret token must be redacted before saving to Obsidian vault');
    assert.ok(saved.links.includes('TunLink'));

    obs.syncFromTunLink({
      projects: [
        { workspaceKey: 'node-1:tunlink', hostNodeId: 'node-1', nodeName: 'tun-ubun', projectId: 'tunlink', projectName: 'TunLink', projectPath: ROOT_DIR }
      ],
      harnesses: {
        'node-1:tunlink': { stackLabel: 'Node.js ESM • TunLink Mesh AI', testCommand: '', autoVerify: true, worktreeIsolation: true, seedUpstreamPatches: true }
      },
      jobs: [
        { id: 'swarm-test-obs', status: 'done', projectName: 'TunLink', planSummary: 'Add Obsidian Vault', instruction: 'Integrate Obsidian', appliedFiles: ['src/obsidian-vault.mjs'], finishedAt: '2026-12-11T03:00:00Z' }
      ],
      skills: [{ icon: '🔍', name: 'Reviewer', description: 'Check security' }],
      rules: [{ priority: 'always', name: 'Verify', content: 'Run node --test' }]
    });

    const tunNote = obs.getNote('01-Projects/TunLink.md');
    assert.ok(tunNote.content.includes('Node.js ESM'));
    assert.ok(tunNote.backlinks.length >= 1, 'TunLink.md must compute backlinks from Home / DemoNote / Swarm Memory');

    const memCtx = obs.buildAiMemoryContext('Integrate Obsidian swarm memory for TunLink', { projectName: 'TunLink' });
    assert.ok(memCtx.includes('OBSIDIAN VAULT'));

    assert.throws(() => obs.getNote('../../etc/passwd'), /không hợp lệ|vượt ngoài/i);
  });

  it('5. Machine Setup catalog & Server/UI wire Obsidian and Project Harness', () => {
    for (const plat of ['win32', 'linux', 'darwin']) {
      const cat = getEssentialSoftwareCatalog(plat);
      assert.ok(cat.some((i) => i.id === 'obsidian'), `Catalog missing obsidian on ${plat}`);
    }

    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
    assert.ok(serverSrc.includes("pathname.startsWith('/api/obsidian/')"));
    assert.ok(serverSrc.includes("pathname.startsWith('/api/harness/')"));
    assert.ok(serverSrc.includes("(pathname.startsWith('/api/chat/') ||"));
    assert.ok(serverSrc.includes("'/api/obsidian/status'"));
    assert.ok(serverSrc.includes("'/api/obsidian/sync'"));
    assert.ok(serverSrc.includes("'/api/harness/auto-allocate'"));
    assert.ok(serverSrc.includes('seedPatches'));

    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="project-harness-card"'));
    assert.ok(indexHtml.includes('id="obsidian-vault-card"'));
    assert.ok(indexHtml.includes('id="harness-btn-auto-alloc"'));
    assert.ok(indexHtml.includes('id="obs-btn-sync"'));
  });
});
