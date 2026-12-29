import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTransientGitNetworkError } from '../src/update-busy-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('isTransientGitNetworkError', () => {
  it('returns true for transient network and proxy errors', () => {
    for (const msg of [
      'timed out',
      'ETIMEDOUT',
      'ECONNRESET',
      'ECONNREFUSED',
      'ENOTFOUND',
      'EAI_AGAIN',
      'Could not resolve host: github.com',
      'RPC failed; curl 56 Connection reset',
      'The requested URL returned error: HTTP 502',
      'HTTP 503 Service Unavailable',
      'HTTP 504 Gateway Timeout',
      'SSL connection timeout',
      'fatal: early EOF',
      'The remote end hung up unexpectedly'
    ]) {
      assert.equal(isTransientGitNetworkError(msg), true, `Expected transient: ${msg}`);
    }
    const errWithStderr = new Error('Command failed: git fetch');
    errWithStderr.stderr = 'fatal: Could not resolve host: github.com';
    assert.equal(isTransientGitNetworkError(errWithStderr), true);
  });

  it('returns false for permanent/local git errors and mixed 403 errors', () => {
    for (const msg of [
      'fatal: not a git repository',
      'Permission denied (publickey)',
      'Authentication failed',
      'merge conflict in src/app.mjs',
      'corrupt object',
      'bad revision HEAD',
      'fatal: unable to access https://example.com/repo.git/: The requested URL returned error: 403',
      'HTTP 401 Unauthorized',
      'repository not found (404)'
    ]) {
      assert.equal(isTransientGitNetworkError(msg), false, `Expected permanent: ${msg}`);
    }
  });

  it('returns false for null, undefined, and empty inputs', () => {
    assert.equal(isTransientGitNetworkError(null), false);
    assert.equal(isTransientGitNetworkError(undefined), false);
    assert.equal(isTransientGitNetworkError(''), false);
    assert.equal(isTransientGitNetworkError({}), false);
  });

  it('src/updater.mjs imports and calls isTransientGitNetworkError', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'updater.mjs'), 'utf8');
    assert.ok(src.includes('isTransientGitNetworkError'));
    assert.ok(src.includes('if (!isTransientGitNetworkError(fetchErr)) throw fetchErr;'));
  });
});
