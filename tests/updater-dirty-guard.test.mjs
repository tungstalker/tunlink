import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AutoUpdater, findGitBinary, inspectGitRepoLockState } from '../src/updater.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  const gitBin = await findGitBinary();
  assert.ok(gitBin, 'Git binary must be available for updater tests');
  const { stdout } = await execFileAsync(gitBin, args, {
    cwd,
    windowsHide: true,
    timeout: 15000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  });
  return String(stdout || '').trim();
}

async function setupTempRepos() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-updater-test-'));
  const bareDir = path.join(root, 'origin.git');
  const authorDir = path.join(root, 'author');
  const cloneDir = path.join(root, 'runtime');
  fs.mkdirSync(bareDir, { recursive: true });
  await git(bareDir, ['init', '--bare']);
  await git(bareDir, ['symbolic-ref', 'HEAD', 'refs/heads/main']).catch(() => {});

  await git(root, ['clone', bareDir, authorDir]);
  await git(authorDir, ['checkout', '-B', 'main']);
  await git(authorDir, ['config', 'user.name', 'Test User']);
  await git(authorDir, ['config', 'user.email', 'test@example.com']);
  await git(authorDir, ['config', 'core.autocrlf', 'false']);

  fs.mkdirSync(path.join(authorDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(authorDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.5' }, null, 2), 'utf8');
  fs.writeFileSync(path.join(authorDir, 'start-tunlink.sh'), '#!/usr/bin/env bash\necho ok\n', 'utf8');
  fs.writeFileSync(path.join(authorDir, 'src', 'app.mjs'), 'export const VERSION = 1;\n', 'utf8');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'init v5.18.5']);
  await git(authorDir, ['push', '-u', 'origin', 'main']);

  await git(root, ['clone', '--branch', 'main', bareDir, cloneDir]);
  await git(cloneDir, ['config', 'user.name', 'Runtime']);
  await git(cloneDir, ['config', 'user.email', 'runtime@example.com']);
  await git(cloneDir, ['config', 'core.autocrlf', 'false']);

  // Advance origin/main by one commit
  fs.writeFileSync(path.join(authorDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.33' }, null, 2), 'utf8');
  fs.writeFileSync(path.join(authorDir, 'src', 'app.mjs'), 'export const VERSION = 2;\n', 'utf8');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'bump v5.18.33']);
  await git(authorDir, ['push', 'origin', 'main']);
  const latestOriginSha = await git(authorDir, ['rev-parse', '--short', 'HEAD']);

  const updater = new AutoUpdater({
    getConfig: () => ({ autoUpdate: true, autoPush: false }),
    saveConfig: () => {},
    isBusy: () => false,
    onBeforeRestart: async () => {},
    repoDir: cloneDir
  });

  return { root, bareDir, authorDir, cloneDir, latestOriginSha, updater };
}

describe('AutoUpdater dirty working-tree guard', () => {
  it('syncs cleanly when tracked files only have metadata/EOL drift and origin/main is ahead', async () => {
    const { root, cloneDir, latestOriginSha, updater } = await setupTempRepos();
    try {
      // Simulate tracked script LF -> CRLF drift so git status sees `M start-tunlink.sh`
      fs.writeFileSync(path.join(cloneDir, 'start-tunlink.sh'), '#!/usr/bin/env bash\r\necho ok\r\n', 'utf8');
      const statusOut = await git(cloneDir, ['status', '--porcelain', '--untracked-files=no']);
      assert.match(statusOut, /start-tunlink\.sh/);

      const res = await updater.applyUpdateNow({ forceApply: false, skipRestart: true });
      assert.equal(res.ok, true);
      assert.equal(res.commit, latestOriginSha);
      const headShort = await git(cloneDir, ['rev-parse', '--short', 'HEAD']);
      assert.equal(headShort, latestOriginSha);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('blocks auto-update with status=dirty when tracked file has real local content edits', async () => {
    const { root, cloneDir, updater } = await setupTempRepos();
    try {
      const target = path.join(cloneDir, 'src', 'app.mjs');
      fs.writeFileSync(target, 'export const VERSION = 999;\n', 'utf8');

      const res = await updater.applyUpdateNow({ forceApply: false, skipRestart: true });
      assert.equal(res.ok, false);
      assert.equal(updater.getState().status, 'dirty');
      assert.equal(fs.readFileSync(target, 'utf8'), 'export const VERSION = 999;\n');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('auto-updates cleanly when ONLY auto-generated docs/USER_GUIDE.md differs locally', async () => {
    const { root, authorDir, cloneDir, updater } = await setupTempRepos();
    try {
      fs.mkdirSync(path.join(authorDir, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(authorDir, 'docs', 'USER_GUIDE.md'), '# Guide v1\n', 'utf8');
      await git(authorDir, ['add', 'docs/USER_GUIDE.md']);
      await git(authorDir, ['commit', '-m', 'add guide']);
      await git(authorDir, ['push', 'origin', 'main']);

      await git(cloneDir, ['pull', '--ff-only', 'origin', 'main']);

      // Simulate advance on origin/main + startup syncGuideDocWithLibrary drift locally
      fs.writeFileSync(path.join(authorDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.75' }, null, 2), 'utf8');
      await git(authorDir, ['add', 'package.json']);
      await git(authorDir, ['commit', '-m', 'v5.18.75']);
      await git(authorDir, ['push', 'origin', 'main']);
      const nextSha = await git(authorDir, ['rev-parse', '--short', 'HEAD']);

      fs.writeFileSync(path.join(cloneDir, 'docs', 'USER_GUIDE.md'), '# Guide auto-synced on boot\n', 'utf8');
      const res = await updater.applyUpdateNow({ forceApply: false, skipRestart: true });
      assert.equal(res.ok, true);
      assert.equal(res.commit, nextSha);
      assert.equal(fs.readFileSync(path.join(cloneDir, 'docs', 'USER_GUIDE.md'), 'utf8'), '# Guide v1\n');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('overrides real local content edits and syncs to origin/main when forceApply=true', async () => {
    const { root, cloneDir, latestOriginSha, updater } = await setupTempRepos();
    try {
      const target = path.join(cloneDir, 'src', 'app.mjs');
      fs.writeFileSync(target, 'export const VERSION = 999;\n', 'utf8');

      const res = await updater.applyUpdateNow({ forceApply: true, skipRestart: true });
      assert.equal(res.ok, true);
      assert.equal(res.commit, latestOriginSha);
      assert.equal(fs.readFileSync(target, 'utf8'), 'export const VERSION = 2;\n');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('AutoUpdater non-Git & ZIP fallback support', () => {
  it('bootstraps non-Git installation into a Git repo without mutating data/ and without looping after update', async () => {
    const { root, bareDir, latestOriginSha } = await setupTempRepos();
    try {
      const nonGitDir = path.join(root, 'non-git-install');
      const dataDir = path.join(nonGitDir, 'data');
      fs.mkdirSync(path.join(nonGitDir, 'src'), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(nonGitDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.5' }, null, 2), 'utf8');
      fs.writeFileSync(path.join(nonGitDir, 'src', 'app.mjs'), 'export const VERSION = 1;\n', 'utf8');
      const cfgContent = JSON.stringify({ nodeId: 'node-thinkpad', pairPassword: 'secret-keep' }, null, 2);
      const vaultContent = '{"key":"keep-me"}';
      fs.writeFileSync(path.join(dataDir, 'tunlink.config.json'), cfgContent, 'utf8');
      fs.writeFileSync(path.join(dataDir, 'secret.vault.json'), vaultContent, 'utf8');
      fs.writeFileSync(path.join(nonGitDir, '.env'), 'SECRET_TOKEN=keep123\n', 'utf8');

      const updater = new AutoUpdater({
        getConfig: () => ({ autoUpdate: true, autoPush: false }),
        saveConfig: () => {},
        isBusy: () => false,
        onBeforeRestart: async () => {},
        repoDir: nonGitDir,
        dataDir,
        defaultRemoteUrl: bareDir,
        defaultBranch: 'main',
        getAppVersion: () => '5.18.5'
      });

      const chk1 = await updater.checkForUpdates();
      assert.equal(chk1.available, true);
      assert.equal(chk1.status, 'update-available');
      assert.equal(chk1.isGitRepo, false);
      assert.equal(fs.existsSync(path.join(nonGitDir, '.git')), false, 'checkForUpdates() must not create .git');

      const upd = await updater.applyUpdateNow({ forceApply: true, skipRestart: true });
      assert.equal(upd.ok, true);
      assert.equal(upd.bootstrappedGit, true);
      assert.equal(upd.commit, latestOriginSha);
      assert.equal(fs.existsSync(path.join(nonGitDir, '.git')), true);
      assert.equal(fs.readFileSync(path.join(nonGitDir, 'src', 'app.mjs'), 'utf8'), 'export const VERSION = 2;\n');
      assert.equal(JSON.parse(fs.readFileSync(path.join(nonGitDir, 'package.json'), 'utf8')).version, '5.18.33');
      assert.equal(fs.readFileSync(path.join(dataDir, 'tunlink.config.json'), 'utf8'), cfgContent);
      assert.equal(fs.readFileSync(path.join(dataDir, 'secret.vault.json'), 'utf8'), vaultContent);
      assert.equal(fs.readFileSync(path.join(nonGitDir, '.env'), 'utf8'), 'SECRET_TOKEN=keep123\n');

      const chk2 = await updater.checkForUpdates();
      assert.equal(chk2.available, false);
      assert.equal(chk2.status, 'up-to-date');
      assert.equal(chk2.isGitRepo, true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('blocks broken JS syntax during non-Git bootstrap and removes partial .git cleanly', async () => {
    const { root, bareDir, authorDir } = await setupTempRepos();
    try {
      fs.writeFileSync(path.join(authorDir, 'src', 'app.mjs'), 'export const BROKEN = (;\n', 'utf8');
      await git(authorDir, ['add', '.']);
      await git(authorDir, ['commit', '-m', 'broken syntax commit']);
      await git(authorDir, ['push', 'origin', 'main']);

      const nonGitDir = path.join(root, 'non-git-broken');
      const dataDir = path.join(nonGitDir, 'data');
      fs.mkdirSync(path.join(nonGitDir, 'src'), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(nonGitDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.5' }, null, 2), 'utf8');
      fs.writeFileSync(path.join(nonGitDir, 'src', 'app.mjs'), 'export const VERSION = 1;\n', 'utf8');
      fs.writeFileSync(path.join(dataDir, 'tunlink.config.json'), '{"nodeId":"safe"}', 'utf8');

      const updater = new AutoUpdater({
        getConfig: () => ({ autoUpdate: true, autoPush: false }),
        saveConfig: () => {},
        isBusy: () => false,
        onBeforeRestart: async () => {},
        repoDir: nonGitDir,
        dataDir,
        defaultRemoteUrl: bareDir,
        defaultBranch: 'main'
      });

      const res = await updater.applyUpdateNow({ forceApply: true, skipRestart: true });
      assert.equal(res.ok, false);
      assert.equal(res.blockedSyntax, true);
      assert.equal(fs.existsSync(path.join(nonGitDir, '.git')), false);
      assert.equal(fs.readFileSync(path.join(nonGitDir, 'src', 'app.mjs'), 'utf8'), 'export const VERSION = 1;\n');
      assert.equal(fs.readFileSync(path.join(dataDir, 'tunlink.config.json'), 'utf8'), '{"nodeId":"safe"}');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('updates non-Git installation via ZIP fallback when git binary is absent and preserves data/', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-zip-test-'));
    let server = null;
    try {
      const zipStage = path.join(root, 'stage', 'tunlink-main');
      fs.mkdirSync(path.join(zipStage, 'src'), { recursive: true });
      fs.mkdirSync(path.join(zipStage, 'data'), { recursive: true });
      fs.writeFileSync(path.join(zipStage, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.33' }, null, 2), 'utf8');
      fs.writeFileSync(path.join(zipStage, 'src', 'app.mjs'), 'export const VERSION = 33;\n', 'utf8');
      fs.writeFileSync(path.join(zipStage, 'data', 'tunlink.config.json'), '{"nodeId":"should-never-overwrite"}', 'utf8');

      const zipFile = path.join(root, 'main.zip');
      await execFileAsync('python3', [
        '-c',
        `import zipfile, os\nzf=zipfile.ZipFile(${JSON.stringify(zipFile)},'w')\nbase=${JSON.stringify(path.join(root, 'stage'))}\nfor dp,_,fns in os.walk(base):\n for fn in fns:\n  fp=os.path.join(dp,fn)\n  zf.write(fp, os.path.relpath(fp, base))\nzf.close()`
      ], { timeout: 15000 });

      const zipBytes = fs.readFileSync(zipFile);
      server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(zipBytes);
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();

      const installDir = path.join(root, 'install');
      const dataDir = path.join(installDir, 'data');
      fs.mkdirSync(path.join(installDir, 'src'), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(installDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.5' }, null, 2), 'utf8');
      fs.writeFileSync(path.join(installDir, 'src', 'app.mjs'), 'export const VERSION = 5;\n', 'utf8');
      fs.writeFileSync(path.join(dataDir, 'tunlink.config.json'), '{"nodeId":"preserve-me"}', 'utf8');

      const updater = new AutoUpdater({
        getConfig: () => ({ autoUpdate: true, autoPush: false }),
        saveConfig: () => {},
        isBusy: () => false,
        onBeforeRestart: async () => {},
        repoDir: installDir,
        dataDir,
        findGit: async () => null,
        zipDownloadUrl: `http://127.0.0.1:${port}/main.zip`,
        getAppVersion: () => '5.18.5'
      });

      const chk = await updater.checkForUpdates();
      assert.equal(chk.available, true);
      assert.equal(chk.updateSource, 'github-zip');

      const res = await updater.applyUpdateNow({ forceApply: true, skipRestart: true });
      assert.equal(res.ok, true);
      assert.equal(res.source, 'github-zip');
      assert.equal(res.version, '5.18.33');
      assert.equal(fs.readFileSync(path.join(installDir, 'src', 'app.mjs'), 'utf8'), 'export const VERSION = 33;\n');
      assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version, '5.18.33');
      assert.equal(fs.readFileSync(path.join(dataDir, 'tunlink.config.json'), 'utf8'), '{"nodeId":"preserve-me"}');
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('inspectGitRepoLockState blocks mid-merge and fresh index.lock while flagging stale index.lock', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-git-lock-'));
    try {
      const gitDir = path.join(root, '.git');
      fs.mkdirSync(gitDir, { recursive: true });
      assert.equal(inspectGitRepoLockState(root).blocked, false);

      const mergeHead = path.join(gitDir, 'MERGE_HEAD');
      fs.writeFileSync(mergeHead, 'deadbeef\n');
      const mergeRes = inspectGitRepoLockState(root);
      assert.equal(mergeRes.blocked, true);
      assert.equal(mergeRes.marker, 'MERGE_HEAD');
      fs.unlinkSync(mergeHead);

      const lockFile = path.join(gitDir, 'index.lock');
      fs.writeFileSync(lockFile, '');
      const freshRes = inspectGitRepoLockState(root, { staleLockMs: 5 * 60_000 });
      assert.equal(freshRes.blocked, true);
      assert.equal(freshRes.staleIndexLock, false);

      const staleRes = inspectGitRepoLockState(root, { nowMs: Date.now() + 6 * 60_000, staleLockMs: 5 * 60_000 });
      assert.equal(staleRes.blocked, false);
      assert.equal(staleRes.staleIndexLock, true);

      // Future clock-skew mtime (>60s ahead) is treated as stale rather than locking forever
      const futureRes = inspectGitRepoLockState(root, { nowMs: Date.now() - 120_000, staleLockMs: 5 * 60_000 });
      assert.equal(futureRes.blocked, false);
      assert.equal(futureRes.staleIndexLock, true);
      fs.unlinkSync(lockFile);

      // Git worktree/submodule .git pointer file support + REVERT_HEAD & HEAD.lock
      const wtDir = path.join(root, 'wt');
      const actualGitDir = path.join(root, 'real-gitdir');
      fs.mkdirSync(wtDir, { recursive: true });
      fs.mkdirSync(actualGitDir, { recursive: true });
      fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${actualGitDir}\n`, 'utf8');
      fs.writeFileSync(path.join(actualGitDir, 'REVERT_HEAD'), 'cafebabe\n');
      const revRes = inspectGitRepoLockState(wtDir);
      assert.equal(revRes.blocked, true);
      assert.equal(revRes.marker, 'REVERT_HEAD');
      fs.unlinkSync(path.join(actualGitDir, 'REVERT_HEAD'));

      fs.writeFileSync(path.join(actualGitDir, 'HEAD.lock'), '');
      const headLockRes = inspectGitRepoLockState(wtDir, { staleLockMs: 5 * 60_000 });
      assert.equal(headLockRes.blocked, true);
      assert.equal(headLockRes.marker, 'HEAD.lock');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('treats ephemeral ai-nightly/* branch as detached main and recovers cleanly on update', async () => {
    const { root, cloneDir, latestOriginSha, updater } = await setupTempRepos();
    try {
      await git(cloneDir, ['checkout', '-b', 'ai-nightly/20261231-090000-test']);
      // Simulate uncommitted edits left by an interrupted self-heal run
      fs.writeFileSync(path.join(cloneDir, 'src', 'app.mjs'), 'export const VERSION = 999;\n', 'utf8');

      const gitBin = await updater._findGit();
      const resolved = await updater._resolveBranch(gitBin);
      assert.equal(resolved.branch, 'main');
      assert.equal(resolved.detached, true);
      assert.equal(resolved.ephemeralBranch, 'ai-nightly/20261231-090000-test');

      const res = await updater.applyUpdateNow({ forceApply: false, skipRestart: true });
      assert.equal(res.ok, true);
      assert.equal(res.commit, latestOriginSha);
      assert.equal(await git(cloneDir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
      assert.equal(await git(cloneDir, ['rev-parse', '--short', 'HEAD']), latestOriginSha);
      assert.equal(updater.dataDir, path.join(cloneDir, 'data'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
