import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';

const {
  isLongRunningServerCommand,
  runShellWithProgress
} = await import('../src/executor.mjs');

const {
  sanitizeVerifyCommand
} = await import('../src/dev-worktree.mjs');

describe('Dev Worktree & Executor Hang Guards', () => {
  it('sanitizeVerifyCommand strips bare node --check and foreground server start commands', () => {
    assert.equal(sanitizeVerifyCommand('node --check && node --test'), 'node --test');
    assert.equal(sanitizeVerifyCommand('node --check'), '');
    assert.equal(sanitizeVerifyCommand('npm start && node --test tests/a.test.mjs'), 'node --test tests/a.test.mjs');
    assert.equal(sanitizeVerifyCommand('node src/launcher.mjs ; node --check src/server.mjs'), 'node --check src/server.mjs');
  });

  it('isLongRunningServerCommand detects server daemons but allows tests and syntax checks', () => {
    assert.equal(isLongRunningServerCommand('npm start'), true);
    assert.equal(isLongRunningServerCommand('npm run dev'), true);
    assert.equal(isLongRunningServerCommand('node src/launcher.mjs'), true);
    assert.equal(isLongRunningServerCommand('node src/server.mjs'), true);
    assert.equal(isLongRunningServerCommand('node --test tests/a.test.mjs'), false);
    assert.equal(isLongRunningServerCommand('node --check src/server.mjs'), false);
  });

  it('runShellWithProgress kills backgrounded child process groups cleanly on timeout without hanging', async () => {
    const startedAt = Date.now();
    const res = await runShellWithProgress('sh -c "sleep 60 & wait"', os.tmpdir(), 1000);
    const elapsedMs = Date.now() - startedAt;
    assert.notEqual(res.exitCode, 0);
    assert.ok(elapsedMs < 8000, `Expected timeout kill < 8s, got ${elapsedMs}ms`);
  });
});
