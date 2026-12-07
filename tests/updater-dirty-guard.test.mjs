import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AutoUpdater, findGitBinary } from '../src/updater.mjs';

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
  fs.writeFileSync(path.join(authorDir, 'start-tunlink.sh'), '#!/usr/bin/env bash\necho ok\n', 'utf8');
  fs.writeFileSync(path.join(authorDir, 'src', 'app.mjs'), 'export const VERSION = 1;\n', 'utf8');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'init']);
  await git(authorDir, ['push', '-u', 'origin', 'main']);

  await git(root, ['clone', '--branch', 'main', bareDir, cloneDir]);
  await git(cloneDir, ['config', 'user.name', 'Runtime']);
  await git(cloneDir, ['config', 'user.email', 'runtime@example.com']);
  await git(cloneDir, ['config', 'core.autocrlf', 'false']);

  // Advance origin/main by one commit
  fs.writeFileSync(path.join(authorDir, 'src', 'app.mjs'), 'export const VERSION = 2;\n', 'utf8');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'bump v2']);
  await git(authorDir, ['push', 'origin', 'main']);
  const latestOriginSha = await git(authorDir, ['rev-parse', '--short', 'HEAD']);

  const updater = new AutoUpdater({
    getConfig: () => ({ autoUpdate: true, autoPush: false }),
    saveConfig: () => {},
    isBusy: () => false,
    onBeforeRestart: async () => {},
    repoDir: cloneDir
  });

  return { root, cloneDir, latestOriginSha, updater };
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
