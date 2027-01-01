import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRoster,
  selectWorker,
  summarizeRoster,
} from '../../src/evolution/roster-routing-policy.mjs';

test('normalizeRoster filters invalid entries and coerces fields', () => {
  const roster = [
    { id: 'a', skills: ['x'], capacity: 2 },
    { id: '', skills: ['x'] },
    null,
    { id: 'b', capacity: 1 },
  ];
  const result = normalizeRoster(roster);
  assert.equal(result.length, 2);
  assert.deepEqual(result[1], { id: 'b', skills: [], capacity: 1 });
});

test('selectWorker picks least-loaded worker with the required skill', () => {
  const roster = [
    { id: 'a', skills: ['x'], capacity: 2 },
    { id: 'b', skills: ['x'], capacity: 5 },
    { id: 'c', skills: ['y'], capacity: 9 },
  ];
  assert.equal(selectWorker(roster, 'x', { a: 3, b: 1 }), 'b');
  assert.equal(selectWorker(roster, 'z'), null);
});

test('selectWorker returns null for empty roster', () => {
  assert.equal(selectWorker([], 'x'), null);
});

test('summarizeRoster aggregates capacity and unique skills', () => {
  const roster = [
    { id: 'a', skills: ['x', 'y'], capacity: 2 },
    { id: 'b', skills: ['y'], capacity: 3 },
  ];
  const summary = summarizeRoster(roster);
  assert.equal(summary.workerCount, 2);
  assert.equal(summary.totalCapacity, 5);
  assert.deepEqual(summary.uniqueSkills, ['x', 'y']);
});
