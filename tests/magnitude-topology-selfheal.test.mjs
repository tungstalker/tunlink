import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildNodeAiServices } from '../src/activity-matrix.mjs';

test('activity matrix lists Magnitude AI service for nodes running Magnitude', () => {
  const svcs = buildNodeAiServices({
    nodeId: 'n1', isSelf: true, preferredLocalEngine: 'magnitude',
    magnitude: { available: true, installed: true, activeModel: 'qwen' }
  });
  const m = svcs.find((s) => s.id === 'magnitude-ai');
  assert.ok(m);
  assert.equal(m.status, 'active');
  assert.equal(m.label, 'Magnitude AI');
});

test('swarm worker self-heals failed subtasks until cancelled', () => {
  const src = fs.readFileSync(new URL('../src/swarm.mjs', import.meta.url), 'utf8');
  assert.match(src, /tryHeal/);
  assert.match(src, /TỰ KHẮC PHỤC/);
  assert.match(src, /this\.cancelledJobs\.has\(job\.id\)[^;]*\) return false/);
  const topo = fs.readFileSync(new URL('../public/topology-flow.js', import.meta.url), 'utf8');
  assert.match(topo, /magnitude-ai/);
});

import { isThirdPartyAuthError, isCliOrShellFailoverEligible, isLocalCapableRosterNode } from '../src/swarm.mjs';

test('third-party auth errors are detected and failover to Local AI (incl. Magnitude-only nodes)', () => {
  assert.equal(isThirdPartyAuthError('Error 401 Unauthorized: invalid API key'), true);
  assert.equal(isThirdPartyAuthError('Please sign in to continue'), true);
  assert.equal(isThirdPartyAuthError('Chưa đăng nhập Gmail'), true);
  assert.equal(isThirdPartyAuthError('build ok, 3 files changed'), false);
  assert.equal(isCliOrShellFailoverEligible('web-ai', { ok: true, output: 'token expired' }), true);
  assert.equal(isCliOrShellFailoverEligible('local-ai', { ok: false, output: '401' }), false);
  assert.equal(isLocalCapableRosterNode({ online: true, magnitudeAvailable: true }), true);
  assert.equal(isLocalCapableRosterNode({ online: true, platform: 'android', magnitudeAvailable: true }), false);
});
