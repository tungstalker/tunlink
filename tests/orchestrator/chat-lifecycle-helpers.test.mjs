import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  pruneProjectsWithMissingFolders,
  dedupeAndPruneEmptyConversations,
  detectRelatedProjectForConversation,
  formatRelativeShortTime,
  normalizeLifecycleError,
  executeChatLifecycleTurn
} from '../../src/orchestrator/chat-lifecycle-helpers.mjs';

describe('pruneProjectsWithMissingFolders', () => {
  it('returns empty result for empty input', () => {
    const result = pruneProjectsWithMissingFolders([]);
    assert.deepEqual(result, { projects: [], removed: [] });
  });

  it('handles non-array input gracefully', () => {
    const result = pruneProjectsWithMissingFolders(null);
    assert.deepEqual(result, { projects: [], removed: [] });
  });

  it('keeps projects whose folders exist', () => {
    const projects = [{ id: 'p1', path: '/existing/path' }];
    const result = pruneProjectsWithMissingFolders(projects, { fsExistsSync: () => true });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });

  it('removes projects whose folders do not exist on a mounted volume', () => {
    const projects = [{ id: 'p1', path: '/media/user/vol/missing' }];
    const result = pruneProjectsWithMissingFolders(projects, {
      fsExistsSync: (p) => p === '/media/user/vol'
    });
    assert.equal(result.projects.length, 0);
    assert.equal(result.removed.length, 1);
    assert.equal(result.removed[0].id, 'p1');
  });

  it('keeps projects on unmounted external volumes', () => {
    const projects = [{ id: 'p1', path: '/media/user/vol/project' }];
    const result = pruneProjectsWithMissingFolders(projects, {
      fsExistsSync: () => false
    });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });

  it('keeps projects with empty path', () => {
    const projects = [{ id: 'p1', path: '' }];
    const result = pruneProjectsWithMissingFolders(projects, { fsExistsSync: () => false });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });

  it('skips null/undefined entries in the list', () => {
    const result = pruneProjectsWithMissingFolders([null, undefined, { id: 'p1', path: '/x' }], {
      fsExistsSync: () => true
    });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });

  it('handles fsExistsSync throwing an error', () => {
    const projects = [{ id: 'p1', path: '/some/path' }];
    const result = pruneProjectsWithMissingFolders(projects, {
      fsExistsSync: () => { throw new Error('EACCES'); }
    });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });

  it('removes project when folder missing and mount root exists', () => {
    const projects = [{ id: 'p1', path: '/mnt/external/missing-folder' }];
    const result = pruneProjectsWithMissingFolders(projects, {
      fsExistsSync: (p) => p === '/mnt/external'
    });
    assert.equal(result.projects.length, 0);
    assert.equal(result.removed.length, 1);
  });

  it('keeps project on /Volumes when volume root missing', () => {
    const projects = [{ id: 'p1', path: '/Volumes/USB/proj' }];
    const result = pruneProjectsWithMissingFolders(projects, {
      fsExistsSync: () => false
    });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });
});

describe('dedupeAndPruneEmptyConversations', () => {
  it('returns empty result for empty input', () => {
    const result = dedupeAndPruneEmptyConversations([], []);
    assert.deepEqual(result, { conversations: [], prunedIds: [] });
  });

  it('handles non-array input gracefully', () => {
    const result = dedupeAndPruneEmptyConversations(null, null);
    assert.deepEqual(result, { conversations: [], prunedIds: [] });
  });

  it('keeps conversations with messages', () => {
    const convs = [{ id: 'c1' }, { id: 'c2' }];
    const msgs = [{ conversationId: 'c1', role: 'user', text: 'hi' }];
    const result = dedupeAndPruneEmptyConversations(convs, msgs);
    assert.equal(result.conversations.length, 1);
    assert.equal(result.conversations[0].id, 'c1');
    assert.deepEqual(result.prunedIds, ['c2']);
  });

  it('keeps pinned conversations even if empty', () => {
    const convs = [{ id: 'c1', pinned: true }];
    const result = dedupeAndPruneEmptyConversations(convs, []);
    assert.equal(result.conversations.length, 1);
    assert.deepEqual(result.prunedIds, []);
  });

  it('keeps starred conversations even if empty', () => {
    const convs = [{ id: 'c1', starred: true }];
    const result = dedupeAndPruneEmptyConversations(convs, []);
    assert.equal(result.conversations.length, 1);
    assert.deepEqual(result.prunedIds, []);
  });

  it('keeps conversations in keepIds even if empty', () => {
    const convs = [{ id: 'c1' }];
    const result = dedupeAndPruneEmptyConversations(convs, [], { keepIds: ['c1'] });
    assert.equal(result.conversations.length, 1);
    assert.deepEqual(result.prunedIds, []);
  });

  it('prunes empty conversations not pinned/starred/kept', () => {
    const convs = [{ id: 'c1' }, { id: 'c2' }];
    const result = dedupeAndPruneEmptyConversations(convs, []);
    assert.equal(result.conversations.length, 0);
    assert.deepEqual(result.prunedIds, ['c1', 'c2']);
  });

  it('skips null/undefined conversations', () => {
    const result = dedupeAndPruneEmptyConversations([null, undefined], []);
    assert.equal(result.conversations.length, 0);
  });

  it('skips conversations without id', () => {
    const result = dedupeAndPruneEmptyConversations([{ id: '' }], []);
    assert.equal(result.conversations.length, 0);
  });

  it('handles non-array keepIds gracefully', () => {
    const convs = [{ id: 'c1' }];
    const result = dedupeAndPruneEmptyConversations(convs, [], { keepIds: null });
    assert.equal(result.conversations.length, 0);
  });
});

describe('detectRelatedProjectForConversation', () => {
  it('returns null when currentWorkspaceKey is set', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'hello' }],
      projects: [{ projectId: 'p1', projectName: 'Test' }],
      currentWorkspaceKey: 'ws1'
    });
    assert.equal(result, null);
  });

  it('returns null when no projects', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'hello' }],
      projects: []
    });
    assert.equal(result, null);
  });

  it('returns null when no messages', () => {
    const result = detectRelatedProjectForConversation({
      messages: [],
      projects: [{ projectId: 'p1', projectName: 'Test' }]
    });
    assert.equal(result, null);
  });

  it('detects project by name match in messages', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'I want to work on my-tunnel project today' }],
      projects: [{ projectId: 'p1', projectName: 'my-tunnel', hostNodeId: 'node1' }]
    });
    assert.ok(result !== null);
    assert.equal(result.projectId, 'p1');
    assert.ok(result.score >= 7);
  });

  it('returns null when message text is too short', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'ab' }],
      projects: [{ projectId: 'p1', projectName: 'Test' }]
    });
    assert.equal(result, null);
  });

  it('skips dismissed projects', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'I want to work on my-tunnel project today' }],
      projects: [{ projectId: 'p1', projectName: 'my-tunnel' }],
      dismissedProjectIds: ['p1']
    });
    assert.equal(result, null);
  });

  it('returns null when no messages have valid roles', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'system', text: 'hello' }],
      projects: [{ projectId: 'p1', projectName: 'Test' }]
    });
    assert.equal(result, null);
  });

  it('handles non-array messages gracefully', () => {
    const result = detectRelatedProjectForConversation({
      messages: null,
      projects: [{ projectId: 'p1', projectName: 'Test' }]
    });
    assert.equal(result, null);
  });

  it('handles non-array projects gracefully', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'hello world test' }],
      projects: null
    });
    assert.equal(result, null);
  });

  it('uses only last 6 messages for detection', () => {
    const msgs = Array.from({ length: 10 }, (_, i) => ({
      role: 'user',
      text: i < 4 ? 'completely-unrelated-text' : 'my-tunnel project discussion'
    }));
    const result = detectRelatedProjectForConversation({
      messages: msgs,
      projects: [{ projectId: 'p1', projectName: 'my-tunnel' }]
    });
    assert.ok(result !== null);
    assert.equal(result.projectId, 'p1');
  });

  it('returns workspaceKey with hostNodeId prefix', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'I want to work on my-tunnel project today' }],
      projects: [{ projectId: 'p1', projectName: 'my-tunnel', hostNodeId: 'node1' }]
    });
    assert.ok(result !== null);
    assert.equal(result.workspaceKey, 'node1:p1');
  });

  it('returns workspaceKey as projectId when no hostNodeId', () => {
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: 'I want to work on my-tunnel project today' }],
      projects: [{ projectId: 'p1', projectName: 'my-tunnel' }]
    });
    assert.ok(result !== null);
    assert.equal(result.workspaceKey, 'p1');
  });
});

describe('formatRelativeShortTime', () => {
  const NOW = 1700000000000;

  it('returns now for current time', () => {
    assert.equal(formatRelativeShortTime(NOW, NOW), 'now');
  });

  it('returns minutes for recent past', () => {
    assert.equal(formatRelativeShortTime(NOW - 120000, NOW), '2m');
  });

  it('returns hours for past hours', () => {
    assert.equal(formatRelativeShortTime(NOW - 7200000, NOW), '2h');
  });

  it('returns days for past days', () => {
    assert.equal(formatRelativeShortTime(NOW - 172800000, NOW), '2d');
  });

  it('returns weeks for past weeks', () => {
    assert.equal(formatRelativeShortTime(NOW - 14 * 86400000, NOW), '2w');
  });

  it('returns empty string for invalid input', () => {
    assert.equal(formatRelativeShortTime('not-a-date', NOW), '');
  });

  it('returns empty string for zero', () => {
    assert.equal(formatRelativeShortTime(0, NOW), '');
  });

  it('returns empty string for negative timestamp', () => {
    assert.equal(formatRelativeShortTime(-1000, NOW), '');
  });

  it('returns empty string for NaN', () => {
    assert.equal(formatRelativeShortTime(NaN, NOW), '');
  });

  it('handles ISO string input', () => {
    const iso = new Date(NOW - 300000).toISOString();
    assert.equal(formatRelativeShortTime(iso, NOW), '5m');
  });

  it('handles 59 seconds as now', () => {
    assert.equal(formatRelativeShortTime(NOW - 59000, NOW), 'now');
  });

  it('handles 60 seconds as 1m', () => {
    assert.equal(formatRelativeShortTime(NOW - 60000, NOW), '1m');
  });

  it('handles 59 minutes', () => {
    assert.equal(formatRelativeShortTime(NOW - 3540000, NOW), '59m');
  });

  it('handles 60 minutes as 1h', () => {
    assert.equal(formatRelativeShortTime(NOW - 3600000, NOW), '1h');
  });

  it('handles 23 hours', () => {
    assert.equal(formatRelativeShortTime(NOW - 82800000, NOW), '23h');
  });

  it('handles 24 hours as 1d', () => {
    assert.equal(formatRelativeShortTime(NOW - 86400000, NOW), '1d');
  });

  it('handles 13 days', () => {
    assert.equal(formatRelativeShortTime(NOW - 13 * 86400000, NOW), '13d');
  });

  it('handles 14 days as 2w', () => {
    assert.equal(formatRelativeShortTime(NOW - 14 * 86400000, NOW), '2w');
  });

  it('handles 21 days as 3w', () => {
    assert.equal(formatRelativeShortTime(NOW - 21 * 86400000, NOW), '3w');
  });

  it('returns empty string for empty string', () => {
    assert.equal(formatRelativeShortTime('', NOW), '');
  });

  it('returns empty string for null', () => {
    assert.equal(formatRelativeShortTime(null, NOW), '');
  });

  it('returns empty string for undefined', () => {
    assert.equal(formatRelativeShortTime(undefined, NOW), '');
  });

  it('handles future timestamps as now', () => {
    assert.equal(formatRelativeShortTime(NOW + 60000, NOW), 'now');
  });
});

describe('executeChatLifecycleTurn', () => {
  it('should execute task function successfully', async () => {
    const res = await executeChatLifecycleTurn(async () => 'ok');
    assert.equal(res.success, true);
    assert.equal(res.result, 'ok');
    assert.equal(res.error, null);
  });

  it('should reject invalid task function', async () => {
    await assert.rejects(
      () => executeChatLifecycleTurn('not-a-func'),
      { code: 'ERR_INVALID_TASK' }
    );
  });

  it('should handle task timeout', async () => {
    const res = await executeChatLifecycleTurn(
      () => new Promise((resolve) => setTimeout(resolve, 200)),
      { timeoutMs: 50 }
    );
    assert.equal(res.success, false);
    assert.equal(res.error.code, 'ERR_CHAT_TIMEOUT');
  });

  it('should handle already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => executeChatLifecycleTurn(async () => 'ok', { signal: controller.signal }),
      { code: 'ERR_CHAT_ABORTED' }
    );
  });

  it('invokes onError when the task throws', async () => {
    let captured = null;
    const res = await executeChatLifecycleTurn(
      async () => { throw new Error('boom'); },
      { onError: (e) => { captured = e; } }
    );
    assert.equal(res.success, false);
    assert.equal(res.error.message, 'boom');
    assert.ok(captured instanceof Error);
    assert.equal(captured.message, 'boom');
  });

  it('does not invoke onError on success', async () => {
    let called = false;
    const res = await executeChatLifecycleTurn(
      async () => 'ok',
      { onError: () => { called = true; } }
    );
    assert.equal(res.success, true);
    assert.equal(called, false);
  });

  it('passes an AbortSignal and isAborted helper to the task', async () => {
    let seen = null;
    await executeChatLifecycleTurn(async (ctx) => { seen = ctx; return 'ok'; });
    assert.ok(seen.signal instanceof AbortSignal);
    assert.equal(seen.isAborted(), false);
  });

  it('invokes onAbort when the signal aborts mid-turn', async () => {
    const controller = new AbortController();
    let onAbortCalled = false;
    const taskPromise = executeChatLifecycleTurn(
      ({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
        setTimeout(() => resolve('late'), 500);
      }),
      { signal: controller.signal, onAbort: () => { onAbortCalled = true; } }
    );
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    const res = await taskPromise;
    assert.equal(res.success, false);
    assert.equal(onAbortCalled, true);
  });

  it('invokes onError on timeout', async () => {
    let captured = null;
    const res = await executeChatLifecycleTurn(
      () => new Promise((resolve) => setTimeout(resolve, 200)),
      { timeoutMs: 100, onError: (e) => { captured = e; } }
    );
    assert.equal(res.success, false);
    assert.equal(res.error.code, 'ERR_CHAT_TIMEOUT');
    assert.ok(captured instanceof Error);
  });
});

describe('normalizeLifecycleError', () => {
  it('preserves an existing error code', () => {
    const err = new Error('boom');
    err.code = 'ERR_CUSTOM';
    const res = normalizeLifecycleError(err);
    assert.equal(res.code, 'ERR_CUSTOM');
    assert.equal(res.message, 'boom');
  });

  it('assigns default lifecycle code for non-Error input', () => {
    const res = normalizeLifecycleError('plain string');
    assert.equal(res.code, 'ERR_CHAT_LIFECYCLE_FAILURE');
    assert.equal(res.message, 'plain string');
  });

  it('assigns abort code when aborted flag is set', () => {
    const res = normalizeLifecycleError(new Error('x'), { aborted: true });
    assert.equal(res.code, 'ERR_CHAT_ABORTED');
  });

  it('marks timeout errors retryable', () => {
    const err = new Error('timeout');
    err.code = 'ERR_CHAT_TIMEOUT';
    const res = normalizeLifecycleError(err);
    assert.equal(res.retryable, true);
  });

  it('marks abort errors retryable', () => {
    const err = new Error('aborted');
    err.code = 'ERR_CHAT_ABORTED';
    const res = normalizeLifecycleError(err);
    assert.equal(res.retryable, true);
  });

  it('marks network-message errors retryable', () => {
    const res = normalizeLifecycleError(new Error('network failure'));
    assert.equal(res.retryable, true);
  });

  it('preserves an explicit retryable=false', () => {
    const err = new Error('boom');
    err.code = 'ERR_CUSTOM';
    err.retryable = false;
    const res = normalizeLifecycleError(err);
    assert.equal(res.retryable, false);
  });

  it('returns a numeric timestamp', () => {
    const res = normalizeLifecycleError(new Error('x'));
    assert.equal(typeof res.timestamp, 'number');
  });
});

describe('normalizeLifecycleError HEALTH_MONITOR_FAIL handling', () => {
  it('normalizes health monitor fail errors correctly', () => {
    const err = new Error('Peer health check failure detected');
    const res = normalizeLifecycleError(err, { healthMonitorFail: true });
    assert.equal(res.code, 'ERR_HEALTH_MONITOR_FAIL');
    assert.equal(res.retryable, true);
    assert.equal(res.healthMonitorFail, true);
    assert.equal(typeof res.timestamp, 'number');
  });
});

describe('chat-lifecycle-helpers large message edge cases', () => {
  it('detectRelatedProjectForConversation handles very large message text', () => {
    const bigText = 'my-tunnel project discussion '.repeat(5000);
    const result = detectRelatedProjectForConversation({
      messages: [{ role: 'user', text: bigText }],
      projects: [{ projectId: 'p1', projectName: 'my-tunnel' }]
    });
    assert.ok(result !== null);
    assert.equal(result.projectId, 'p1');
  });

  it('executeChatLifecycleTurn handles task returning a large string', async () => {
    const big = 'x'.repeat(100000);
    const res = await executeChatLifecycleTurn(async () => big);
    assert.equal(res.success, true);
    assert.equal(res.result.length, 100000);
    assert.equal(res.error, null);
  });

  it('formatRelativeShortTime handles very large timestamp diff', () => {
    const NOW = 1700000000000;
    const result = formatRelativeShortTime(NOW - 10 * 365 * 86400000, NOW);
    assert.equal(typeof result, 'string');
    assert.ok(result.endsWith('w'));
  });
});

describe('chat-lifecycle-helpers edge case assertions', () => {
  it('pruneProjectsWithMissingFolders handles null and empty inputs', () => {
    const res = pruneProjectsWithMissingFolders(null);
    assert.deepEqual(res, { projects: [], removed: [] });
  });

  it('detectRelatedProjectForConversation handles null project parameters', () => {
    const res = detectRelatedProjectForConversation({ messages: [], projects: null });
    assert.equal(res, null);
  });

  it('formatRelativeShortTime handles invalid inputs cleanly', () => {
    assert.equal(formatRelativeShortTime(null), '');
    assert.equal(formatRelativeShortTime(undefined), '');
    assert.equal(formatRelativeShortTime('invalid'), '');
  });
});

describe('chat-lifecycle-helpers concurrent execution', () => {
  it('runs multiple turns concurrently and returns independent results', async () => {
    const [a, b, c] = await Promise.all([
      executeChatLifecycleTurn(async () => 'first'),
      executeChatLifecycleTurn(async () => 42),
      executeChatLifecycleTurn(async () => ({ ok: true }))
    ]);
    assert.equal(a.success, true);
    assert.equal(a.result, 'first');
    assert.equal(b.success, true);
    assert.equal(b.result, 42);
    assert.equal(c.success, true);
    assert.deepEqual(c.result, { ok: true });
  });

  it('isolates failures between concurrent turns', async () => {
    const [ok, fail] = await Promise.all([
      executeChatLifecycleTurn(async () => 'fine'),
      executeChatLifecycleTurn(async () => { throw new Error('boom'); })
    ]);
    assert.equal(ok.success, true);
    assert.equal(ok.result, 'fine');
    assert.equal(fail.success, false);
    assert.equal(fail.error.message, 'boom');
  });

  it('handles concurrent aborts independently', async () => {
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = executeChatLifecycleTurn(
      ({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted-1')));
        setTimeout(() => resolve('late-1'), 500);
      }),
      { signal: c1.signal }
    );
    const p2 = executeChatLifecycleTurn(
      ({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted-2')));
        setTimeout(() => resolve('late-2'), 500);
      }),
      { signal: c2.signal }
    );
    await new Promise((r) => setTimeout(r, 10));
    c1.abort();
    const [r1, r2] = await Promise.all([p1, (async () => { await new Promise((r) => setTimeout(r, 20)); c2.abort(); return p2; })()]);
    assert.equal(r1.success, false);
    assert.equal(r2.success, false);
  });
});

describe('normalizeLifecycleError health monitor edge cases', () => {
  it('marks healthMonitorFail true when error code already ERR_HEALTH_MONITOR_FAIL', () => {
    const err = new Error('peer health');
    err.code = 'ERR_HEALTH_MONITOR_FAIL';
    const res = normalizeLifecycleError(err);
    assert.equal(res.code, 'ERR_HEALTH_MONITOR_FAIL');
    assert.equal(res.healthMonitorFail, true);
    assert.equal(res.retryable, true);
  });

  it('does not override an existing code when healthMonitorFail option is true', () => {
    const err = new Error('x');
    err.code = 'ERR_CUSTOM_CODE';
    const res = normalizeLifecycleError(err, { healthMonitorFail: true });
    assert.equal(res.code, 'ERR_CUSTOM_CODE');
    assert.equal(res.healthMonitorFail, true);
  });

  it('returns retryable true for health-related message without option', () => {
    const res = normalizeLifecycleError(new Error('health check degraded'));
    assert.equal(res.retryable, true);
  });
});

it('pruneProjectsWithMissingFolders handles non-object entries in the list', () => {
    const result = pruneProjectsWithMissingFolders([123, 'string', { id: 'p1', path: '/x' }], {
      fsExistsSync: () => true
    });
    assert.equal(result.projects.length, 1);
    assert.equal(result.removed.length, 0);
  });
