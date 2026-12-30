import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isMacMiniM6Available,
  getAvailableMacMiniM6,
  isLocalFirstTask,
  roundRobinM6Index,
  resolveLocalFirstWorker,
  getM6Status,
} from '../src/routing/local-first-policy.mjs';

const MOCK_M6_ONLINE = {
  name: 'Quangs-Mac-Mini.local',
  splashActive: true,
  slots: 0,
  maxSlots: 2,
};

const MOCK_M6_ONLINE_2 = {
  name: 'Tungs-Mac-Mini.local',
  splashActive: true,
  slots: 1,
  maxSlots: 2,
};

const MOCK_M6_OFFLINE = {
  name: 'Quangs-Mac-Mini.local',
  splashActive: false,
  slots: 0,
  maxSlots: 2,
};

const MOCK_M6_FULL = {
  name: 'Tungs-Mac-Mini.local',
  splashActive: true,
  slots: 2,
  maxSlots: 2,
};

const MOCK_CLOUD_NODE = {
  name: 'tungstalker-ubuntu24',
  splashActive: true,
  slots: 0,
  maxSlots: 4,
};

describe('local-first-policy', () => {
  describe('isMacMiniM6Available', () => {
    it('returns true for online M6 with free slots', () => {
      assert.equal(isMacMiniM6Available(MOCK_M6_ONLINE), true);
    });

    it('returns false for offline M6', () => {
      assert.equal(isMacMiniM6Available(MOCK_M6_OFFLINE), false);
    });

    it('returns false for M6 with no free slots', () => {
      assert.equal(isMacMiniM6Available(MOCK_M6_FULL), false);
    });

    it('returns false for non-M6 node', () => {
      assert.equal(isMacMiniM6Available(MOCK_CLOUD_NODE), false);
    });

    it('returns false for null/undefined', () => {
      assert.equal(isMacMiniM6Available(null), false);
      assert.equal(isMacMiniM6Available(undefined), false);
    });
  });

  describe('getAvailableMacMiniM6', () => {
    it('filters only available M6 nodes', () => {
      const nodes = [MOCK_M6_ONLINE, MOCK_M6_OFFLINE, MOCK_CLOUD_NODE, MOCK_M6_ONLINE_2];
      const result = getAvailableMacMiniM6(nodes);
      assert.equal(result.length, 2);
      assert.ok(result.every(n => n.name.includes('Mac-Mini')));
    });

    it('returns empty array for empty input', () => {
      assert.deepEqual(getAvailableMacMiniM6([]), []);
    });

    it('returns empty array for non-array input', () => {
      assert.deepEqual(getAvailableMacMiniM6(null), []);
    });
  });

  describe('isLocalFirstTask', () => {
    it('returns true for llm task type', () => {
      assert.equal(isLocalFirstTask('llm'), true);
    });

    it('returns true for map-* task types', () => {
      assert.equal(isLocalFirstTask('map-1'), true);
      assert.equal(isLocalFirstTask('map-2'), true);
      assert.equal(isLocalFirstTask('map-3'), true);
    });

    it('returns true for analysis/writing/coding/review/test', () => {
      assert.equal(isLocalFirstTask('analysis'), true);
      assert.equal(isLocalFirstTask('writing'), true);
      assert.equal(isLocalFirstTask('coding'), true);
      assert.equal(isLocalFirstTask('review'), true);
      assert.equal(isLocalFirstTask('test'), true);
    });

    it('returns false for non-local-first types', () => {
      assert.equal(isLocalFirstTask('deploy'), false);
      assert.equal(isLocalFirstTask('search'), false);
    });

    it('returns false for empty/null', () => {
      assert.equal(isLocalFirstTask(''), false);
      assert.equal(isLocalFirstTask(null), false);
    });
  });

  describe('roundRobinM6Index', () => {
    it('distributes evenly across 2 nodes', () => {
      assert.equal(roundRobinM6Index(0, 2), 0);
      assert.equal(roundRobinM6Index(1, 2), 1);
      assert.equal(roundRobinM6Index(2, 2), 0);
      assert.equal(roundRobinM6Index(3, 2), 1);
    });

    it('returns -1 when no nodes', () => {
      assert.equal(roundRobinM6Index(0, 0), -1);
    });
  });

  describe('resolveLocalFirstWorker', () => {
    it('returns M6 node when available', () => {
      const nodes = [MOCK_M6_ONLINE, MOCK_CLOUD_NODE];
      const result = resolveLocalFirstWorker('llm', nodes, 0);
      assert.equal(result.strategy, 'local-first');
      assert.equal(result.node.name, 'Quangs-Mac-Mini.local');
    });

    it('falls back when no M6 available', () => {
      const nodes = [MOCK_M6_OFFLINE, MOCK_CLOUD_NODE];
      const result = resolveLocalFirstWorker('llm', nodes, 0);
      assert.equal(result.strategy, 'fallback');
      assert.equal(result.node, null);
    });

    it('falls back for non-local-first task', () => {
      const nodes = [MOCK_M6_ONLINE];
      const result = resolveLocalFirstWorker('deploy', nodes, 0);
      assert.equal(result.strategy, 'fallback');
    });

    it('respects forceCloud option', () => {
      const nodes = [MOCK_M6_ONLINE];
      const result = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
      assert.equal(result.strategy, 'fallback');
      assert.equal(result.node, null);
    });

    it('round-robins between 2 M6 nodes', () => {
      const nodes = [MOCK_M6_ONLINE, MOCK_M6_ONLINE_2];
      const r0 = resolveLocalFirstWorker('llm', nodes, 0);
      const r1 = resolveLocalFirstWorker('llm', nodes, 1);
      assert.notEqual(r0.node.name, r1.node.name);
    });
  });

  describe('getM6Status', () => {
    it('returns correct status', () => {
      const nodes = [MOCK_M6_ONLINE, MOCK_M6_OFFLINE, MOCK_CLOUD_NODE];
      const status = getM6Status(nodes);
      assert.equal(status.totalM6, 2);
      assert.equal(status.availableM6, 1);
      assert.ok(status.names.includes('Quangs-Mac-Mini.local'));
    });
  });
});
