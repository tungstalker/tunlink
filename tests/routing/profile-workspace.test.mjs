import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosePeerHealerHealth, sanitizeProfileIdForPath, normalizeProfileWorkspace, defaultWorkspaceRootForProfile } from '../../src/routing/profile-workspace.mjs';

test('diagnosePeerHealerHealth handles HEALTH_MONITOR_FAIL scenarios robustly', () => {
  const resFail = diagnosePeerHealerHealth({ status: 'HEALTH_MONITOR_FAIL', latencyMs: 6000, error: 'Timeout' });
  assert.equal(resFail.healthy, false);
  assert.equal(resFail.code, 'HEALTH_MONITOR_FAIL');
  assert.match(resFail.message, /Timeout/);

  const resOk = diagnosePeerHealerHealth({ status: 'ok', latencyMs: 120, error: null });
  assert.equal(resOk.healthy, true);
  assert.equal(resOk.code, 'OK');
});

test('sanitizeProfileIdForPath handles edge cases', () => {
  assert.equal(sanitizeProfileIdForPath('default'), 'default');
  assert.equal(sanitizeProfileIdForPath('my-profile_123'), 'my-profile_123');
});

test('diagnosePeerHealerHealth handles extreme latency and explicit errors without crashing', () => {
  const res = diagnosePeerHealerHealth({ status: 'HEALTH_MONITOR_FAIL', latencyMs: 9999, error: 'Network socket timeout' });
  assert.equal(res.healthy, false);
  assert.equal(res.code, 'HEALTH_MONITOR_FAIL');
  assert.match(res.message, /Network socket timeout/);
});

test('diagnosePeerHealerHealth handles peer_not_found error gracefully', () => {
  const res = diagnosePeerHealerHealth({ status: 'HEALTH_MONITOR_FAIL', latencyMs: 0, error: 'peer_not_found' });
  assert.equal(res.healthy, true);
  assert.equal(res.code, 'OK');
  assert.match(res.message, /Peer not found/);
});

test('diagnosePeerHealerHealth handles concurrent access errors', () => {
  const res = diagnosePeerHealerHealth({ status: 'HEALTH_MONITOR_FAIL', latencyMs: 0, error: 'ConcurrentAccessError' });
  assert.equal(res.healthy, false);
  assert.equal(res.code, 'HEALTH_MONITOR_FAIL');
  assert.match(res.message, /ConcurrentAccessError/);
});

test('diagnosePeerHealerHealth handles null error object gracefully', () => {
  const res = diagnosePeerHealerHealth({ status: 'HEALTH_MONITOR_FAIL', latencyMs: 100, error: null });
  assert.equal(res.healthy, false);
  assert.equal(res.code, 'HEALTH_MONITOR_FAIL');
});

test('normalizeProfileWorkspace handles null and missing profileId safely', () => {
  const res = normalizeProfileWorkspace({}, { profileId: '', dataDir: '' });
  assert.equal(res.error, 'Invalid or missing profile ID');
  assert.equal(res.workspaceRoot, null);
});

test('defaultWorkspaceRootForProfile handles path traversal in profileId', () => {
  assert.throws(() => {
    defaultWorkspaceRootForProfile('../etc');
  }, /Path traversal detected in profileId/);
});

test('normalizeProfileWorkspace handles large memory profiles and recent projects edge cases', () => {
  const largeProjects = Array.from({ length: 30 }, (_, i) => ({
    slug: `project-${i}`,
    name: `Project ${i}`,
    path: `/data/profiles/default/projects/project-${i}`,
    updatedAt: new Date(Date.now() - i * 1000).toISOString()
  }));
  const res = normalizeProfileWorkspace({ activeProjectSlug: 'project-0', recentProjects: largeProjects }, { profileId: 'default' });
  assert.equal(res.activeProjectSlug, 'project-0');
  assert.equal(res.recentProjects.length, 20);
});

test('normalizeProfileWorkspace handles null profileId', () => {
  const result = normalizeProfileWorkspace({}, { profileId: null });
  assert.strictEqual(result.error, 'Invalid or missing profile ID');
});

test('sanitizeProfileIdForPath handles non-string inputs', () => {
  assert.strictEqual(sanitizeProfileIdForPath(null), 'default');
  assert.strictEqual(sanitizeProfileIdForPath(123), '123');
});
