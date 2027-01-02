import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { validateAutoReleaseSafety, autoReleaseMergedProject, FORBIDDEN_RELEASE_PATH_RE } from '../../src/evolution/project-auto-release.mjs';

test('validateAutoReleaseSafety permits normal files and blocks forbidden or Layer 1 files', () => {
  const safeResult = validateAutoReleaseSafety(['src/routes/foo.mjs', 'public/app.js']);
  assert.equal(safeResult.ok, true);
  assert.deepEqual(safeResult.blockedFiles, []);

  const forbiddenResult = validateAutoReleaseSafety(['src/auth.mjs', 'data/users.json', '.env', 'secret.key']);
  assert.equal(forbiddenResult.ok, false);
  assert.ok(forbiddenResult.blockedFiles.includes('src/auth.mjs'));
  assert.ok(forbiddenResult.blockedFiles.includes('data/users.json'));
  assert.ok(forbiddenResult.blockedFiles.includes('.env'));
  assert.ok(forbiddenResult.blockedFiles.includes('secret.key'));
});

test('autoReleaseMergedProject handles missing project path', async () => {
  const res = await autoReleaseMergedProject({ projectPath: '' });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'PROJECT_PATH_MISSING');
});

test('autoReleaseMergedProject handles non-existent directory', async () => {
  const res = await autoReleaseMergedProject({ projectPath: '/non-existent-path-abc-123' });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'PROJECT_PATH_MISSING');
});

test('autoReleaseMergedProject blocks forbidden files in proposal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      proposal: { changedFiles: ['src/auth.mjs'] }
    });
    assert.equal(res.ok, false);
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'PROTECTED_OR_FORBIDDEN_FILE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject handles non-git repo directory', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    const res = await autoReleaseMergedProject({ projectPath: tmpDir });
    assert.equal(res.ok, false);
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'NOT_A_GIT_REPO');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject successfully runs when bump script and verification pass', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'console.log("bump");');

    const execCalls = [];
    const mockExec = (cwd, cmd, args) => {
      execCalls.push({ cmd, args });
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: '1.0.1' }));
        return '';
      }
      if (cmd === 'git' && args[0] === 'status') return 'package.json';
      return '';
    };

    const mockVerify = async () => ({ ok: true, checks: [] });

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: '',
      execFn: mockExec,
      runVerifyFn: mockVerify
    });

    assert.equal(res.ok, true);
    assert.equal(res.released, true);
    assert.equal(res.version, '1.0.1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject rolls back when post bump verification fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'console.log("bump");');

    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: '1.0.1' }));
        return '';
      }
      return '';
    };

    const mockVerify = async () => ({ ok: false, output: 'syntax error' });

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: '',
      execFn: mockExec,
      runVerifyFn: mockVerify
    });

    assert.equal(res.ok, false);
    assert.equal(res.rolledBack, true);
    assert.equal(res.reason, 'POST_BUMP_VERIFY_FAILED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject handles git push failure gracefully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'console.log("bump");');

    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: '1.0.1' }));
        return '';
      }
      if (cmd === 'git' && args[0] === 'push') {
        throw new Error('network down');
      }
      if (cmd === 'git' && args[0] === 'status') return 'package.json';
      return '';
    };

    const mockVerify = async () => ({ ok: true, checks: [] });

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: 'origin',
      execFn: mockExec,
      runVerifyFn: mockVerify
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'GIT_PUSH_FAILED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject handles bump script execution failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'throw new Error("fail");');

    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        throw new Error('bump failed script');
      }
      return '';
    };

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: '',
      execFn: mockExec
    });

    assert.equal(res.ok, false);
    assert.equal(res.rolledBack, true);
    assert.equal(res.reason, 'BUMP_VERSION_FAILED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject handles git commit failure when staging package.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'console.log("bump");');

    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: '1.0.1' }));
        return '';
      }
      if (cmd === 'git' && args[0] === 'status') return 'package.json';
      if (cmd === 'git' && args[0] === 'commit') {
        throw new Error('commit hook failure');
      }
      return '';
    };

    const mockVerify = async () => ({ ok: true, checks: [] });

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: 'origin',
      execFn: mockExec,
      runVerifyFn: mockVerify
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'GIT_COMMIT_FAILED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateAutoReleaseSafety allows normal files', () => {
  const res = validateAutoReleaseSafety(['src/index.mjs', 'public/app.js']);
  assert.equal(res.ok, true);
  assert.deepEqual(res.blockedFiles, []);
});

test('validateAutoReleaseSafety blocks layer 1 and sensitive paths', () => {
  const res = validateAutoReleaseSafety(['src/auth.mjs', 'data/users.json', '.env', 'secret.key']);
  assert.equal(res.ok, false);
  assert.ok(res.blockedFiles.includes('src/auth.mjs'));
  assert.ok(res.blockedFiles.includes('data/users.json'));
  assert.ok(res.blockedFiles.includes('.env'));
  assert.ok(res.blockedFiles.includes('secret.key'));
});

test('autoReleaseMergedProject skips when projectPath is missing or invalid', async () => {
  const res1 = await autoReleaseMergedProject({ projectPath: '' });
  assert.equal(res1.ok, false);
  assert.equal(res1.skipped, true);
  assert.equal(res1.reason, 'PROJECT_PATH_MISSING');

  const res2 = await autoReleaseMergedProject({ projectPath: '/non/existent/path/xyz' });
  assert.equal(res2.ok, false);
  assert.equal(res2.skipped, true);
  assert.equal(res2.reason, 'PROJECT_PATH_MISSING');
});

test('autoReleaseMergedProject blocks on unsafe changedFiles in proposal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'tests', 'tmp-autorelease-'));
  try {
    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      proposal: { changedFiles: ['src/auth.mjs'] }
    });
    assert.equal(res.ok, false);
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'PROTECTED_OR_FORBIDDEN_FILE');
    assert.deepEqual(res.blockedFiles, ['src/auth.mjs']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateAutoReleaseSafety allows safe relative files and blocks layer 1 / secret files', () => {
  const safe = validateAutoReleaseSafety(['src/routes/foo.mjs', 'public/app.js']);
  assert.equal(safe.ok, true);
  assert.deepEqual(safe.blockedFiles, []);

  const blocked = validateAutoReleaseSafety(['src/auth.mjs', 'data/users.json', 'config.key']);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.blockedFiles.includes('src/auth.mjs'));
  assert.ok(blocked.blockedFiles.includes('data/users.json'));
  assert.ok(blocked.blockedFiles.includes('config.key'));
});

test('autoReleaseMergedProject handles missing or invalid projectPath safely', async () => {
  const res1 = await autoReleaseMergedProject();
  assert.equal(res1.ok, false);
  assert.equal(res1.skipped, true);
  assert.equal(res1.reason, 'PROJECT_PATH_MISSING');

  const res2 = await autoReleaseMergedProject({ projectPath: '' });
  assert.equal(res2.ok, false);
  assert.equal(res2.skipped, true);
  assert.equal(res2.reason, 'PROJECT_PATH_MISSING');

  const res3 = await autoReleaseMergedProject({ projectPath: '/non/existent/path/xyz-abc-123' });
  assert.equal(res3.ok, false);
  assert.equal(res3.skipped, true);
  assert.equal(res3.reason, 'PROJECT_PATH_MISSING');
});

test('autoReleaseMergedProject blocks protected or forbidden files in proposal', async () => {
  const res = await autoReleaseMergedProject({
    projectPath: process.cwd(),
    proposal: { changedFiles: ['src/secret-guard.mjs'] }
  });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'PROTECTED_OR_FORBIDDEN_FILE');
  assert.ok(res.blockedFiles.includes('src/secret-guard.mjs'));
});

test('validateAutoReleaseSafety allows normal source and test files', () => {
  const res = validateAutoReleaseSafety(['src/evolution/project-heal-queue.mjs', 'tests/evolution/project-heal-queue.test.mjs']);
  assert.equal(res.ok, true);
  assert.deepEqual(res.blockedFiles, []);
});

test('validateAutoReleaseSafety blocks Layer 1 frozen kernel and forbidden data/env paths', () => {
  const res = validateAutoReleaseSafety(['src/auth.mjs', 'data/users.json', '.env', 'server.key']);
  assert.equal(res.ok, false);
  assert.ok(res.blockedFiles.includes('src/auth.mjs'));
  assert.ok(res.blockedFiles.includes('data/users.json'));
  assert.ok(res.blockedFiles.includes('.env'));
  assert.ok(res.blockedFiles.includes('server.key'));
});

test('autoReleaseMergedProject handles null or missing options defensively', async () => {
  const res1 = await autoReleaseMergedProject(null);
  assert.equal(res1.ok, false);
  assert.equal(res1.reason, 'PROJECT_PATH_MISSING');

  const res2 = await autoReleaseMergedProject({ projectPath: '' });
  assert.equal(res2.ok, false);
  assert.equal(res2.reason, 'PROJECT_PATH_MISSING');
});

test('autoReleaseMergedProject skips on non-existent directory path', async () => {
  const res = await autoReleaseMergedProject({ projectPath: '/non/existent/path/xyz-12345' });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'PROJECT_PATH_MISSING');
});

test('validateAutoReleaseSafety treats non-array input as empty and returns ok', () => {
  const res = validateAutoReleaseSafety(null);
  assert.equal(res.ok, true);
  assert.deepEqual(res.blockedFiles, []);

  const res2 = validateAutoReleaseSafety('src/auth.mjs');
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.blockedFiles, []);
});

test('FORBIDDEN_RELEASE_PATH_RE matches forbidden data/env/key/pem/vault paths', () => {
  assert.equal(FORBIDDEN_RELEASE_PATH_RE.test('data/users.json'), true);
  assert.equal(FORBIDDEN_RELEASE_PATH_RE.test('.env'), true);
  assert.equal(FORBIDDEN_RELEASE_PATH_RE.test('foo/bar.pem'), true);
  assert.equal(FORBIDDEN_RELEASE_PATH_RE.test('secret.key'), true);
  assert.equal(FORBIDDEN_RELEASE_PATH_RE.test('my.vault.json'), true);
  assert.equal(FORBIDDEN_RELEASE_PATH_RE.test('src/routes/foo.mjs'), false);
});

test('autoReleaseMergedProject succeeds without bump script and without push', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '2.0.0' }));
    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'deadbeef';
      if (cmd === 'git' && args[0] === 'status') return '';
      return '';
    };
    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: '',
      execFn: mockExec
    });
    assert.equal(res.ok, true);
    assert.equal(res.released, true);
    assert.equal(res.bumped, false);
    assert.equal(res.version, '2.0.0');
    assert.equal(res.pushed, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject handles proposal with missing changedFiles', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '3.0.0' }));
    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'cafebabe';
      return '';
    };
    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      proposal: {},
      pushRemote: '',
      execFn: mockExec
    });
    assert.equal(res.ok, true);
    assert.equal(res.released, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject pushes to the provided baseBranch and records commit message', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'console.log("bump");');

    const calls = [];
    const mockExec = (cwd, cmd, args) => {
      calls.push([cmd, [...args]]);
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: '1.0.1' }));
        return '';
      }
      if (cmd === 'git' && args[0] === 'status') return 'package.json';
      return '';
    };

    const mockVerify = async () => ({ ok: true, checks: [] });

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      baseBranch: 'develop',
      pushRemote: 'origin',
      proposal: { summary: 'fix login' },
      execFn: mockExec,
      runVerifyFn: mockVerify
    });

    assert.equal(res.ok, true);
    assert.equal(res.pushed, true);
    const pushCall = calls.find(([cmd, args]) => cmd === 'git' && args[0] === 'push');
    assert.ok(pushCall);
    assert.deepEqual(pushCall[1], ['push', 'origin', 'develop']);
    const commitCall = calls.find(([cmd, args]) => cmd === 'git' && args[0] === 'commit');
    assert.ok(commitCall);
    assert.equal(commitCall[1][2], 'v1.0.1: auto-heal fix login');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoReleaseMergedProject handles non-semver or empty version formats gracefully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.2.3-beta.1+build' }));
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir);
    fs.writeFileSync(path.join(scriptsDir, 'bump-version.mjs'), 'console.log("bump");');

    const mockExec = (cwd, cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return 'abc1234';
      if (cmd === 'node' && args[0] === 'scripts/bump-version.mjs') {
        fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version: '' }));
        return '';
      }
      if (cmd === 'git' && args[0] === 'status') return 'package.json';
      return '';
    };

    const mockVerify = async () => ({ ok: true, checks: [] });

    const res = await autoReleaseMergedProject({
      projectPath: tmpDir,
      pushRemote: '',
      execFn: mockExec,
      runVerifyFn: mockVerify
    });

    assert.equal(res.ok, true);
    assert.equal(res.released, true);
    assert.strictEqual(res.version, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateAutoReleaseSafety handles empty or null input gracefully', () => {
  const resNull = validateAutoReleaseSafety(null);
  assert.strictEqual(resNull.ok, true);
  assert.deepStrictEqual(resNull.blockedFiles, []);

  const resEmpty = validateAutoReleaseSafety([]);
  assert.strictEqual(resEmpty.ok, true);
  assert.deepStrictEqual(resEmpty.blockedFiles, []);
});

test('validateAutoReleaseSafety blocks forbidden release paths like .env or vault files', () => {
  const res = validateAutoReleaseSafety(['src/index.mjs', '.env', 'data/secrets.vault.json', 'cert.key']);
  assert.strictEqual(res.ok, false);
  assert.ok(res.blockedFiles.includes('.env'));
  assert.ok(res.blockedFiles.includes('data/secrets.vault.json'));
  assert.ok(res.blockedFiles.includes('cert.key'));
});

test('autoReleaseMergedProject rejects missing or non-existent projectPath', async () => {
  const r1 = await autoReleaseMergedProject(null);
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.skipped, true);
  assert.strictEqual(r1.reason, 'PROJECT_PATH_MISSING');

  const r2 = await autoReleaseMergedProject({ projectPath: '' });
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.skipped, true);
  assert.strictEqual(r2.reason, 'PROJECT_PATH_MISSING');

  const r3 = await autoReleaseMergedProject({ projectPath: '/non/existent/path/xyz-12345' });
  assert.strictEqual(r3.ok, false);
  assert.strictEqual(r3.skipped, true);
  assert.strictEqual(r3.reason, 'PROJECT_PATH_MISSING');
});

test('autoReleaseMergedProject skips when proposal has forbidden files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rel-'));
  try {
    const r = await autoReleaseMergedProject({
      projectPath: tmpDir,
      proposal: { changedFiles: ['.env'] }
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.skipped, true);
    assert.strictEqual(r.reason, 'PROTECTED_OR_FORBIDDEN_FILE');
    assert.ok(r.blockedFiles.includes('.env'));
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('validateAutoReleaseSafety allows safe files and blocks frozen/forbidden files', () => {
  const safeRes = validateAutoReleaseSafety(['src/evolution/custom-modules.mjs', 'public/app.js']);
  assert.equal(safeRes.ok, true);
  assert.deepEqual(safeRes.blockedFiles, []);

  const blockedRes = validateAutoReleaseSafety(['src/auth.mjs', 'data/users.json', '.env']);
  assert.equal(blockedRes.ok, false);
  assert.ok(blockedRes.blockedFiles.length > 0);
});

test('autoReleaseMergedProject handles empty or invalid project path gracefully', async () => {
  const resNull = await autoReleaseMergedProject(null);
  assert.equal(resNull.ok, false);
  assert.equal(resNull.skipped, true);

  const resEmpty = await autoReleaseMergedProject({ projectPath: '' });
  assert.equal(resEmpty.ok, false);
  assert.equal(resEmpty.skipped, true);
  assert.equal(resEmpty.reason, 'PROJECT_PATH_MISSING');
});
