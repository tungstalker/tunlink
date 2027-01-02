import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRoster,
  selectWorker,
  summarizeRoster,
} from '../../src/evolution/roster-routing-policy.mjs';

test('normalizeRoster handles non-array inputs gracefully', () => {
  assert.deepEqual(normalizeRoster(null), []);
  assert.deepEqual(normalizeRoster(undefined), []);
  assert.deepEqual(normalizeRoster('not-an-array'), []);
  assert.deepEqual(normalizeRoster(123), []);
});

test('normalizeRoster cleans malformed roster entries', () => {
  const input = [
    null,
    undefined,
    { id: 'worker-1', skills: ['js', 123], capacity: 5 },
    { id: '', skills: ['python'], capacity: 2 },
    { skills: ['rust'] }, // missing id
    { id: 'worker-2', skills: 'not-an-array', capacity: 'invalid' },
  ];
  const normalized = normalizeRoster(input);
  assert.equal(normalized.length, 2);
  assert.deepEqual(normalized[0], {
    id: 'worker-1',
    skills: ['js', '123'],
    capacity: 5,
  });
  assert.deepEqual(normalized[1], {
    id: 'worker-2',
    skills: [],
    capacity: 0,
  });
});

test('selectWorker finds best candidate based on capability and load', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 10 },
    { id: 'w2', skills: ['node'], capacity: 5 },
    { id: 'w3', skills: ['python'], capacity: 10 },
  ];

  // w1 and w2 match 'node'. With equal load, w1 vs w2 sorts by id alphabetically -> 'w1'.
  const selected = selectWorker(roster, 'node');
  assert.equal(selected, 'w1');

  // If w1 has higher load than w2, w2 should be picked.
  const selectedWithLoad = selectWorker(roster, 'node', { w1: 5, w2: 0 });
  assert.equal(selectedWithLoad, 'w2');
});

test('selectWorker returns null when no matching worker or capacity is zero', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 0 },
    { id: 'w2', skills: ['python'], capacity: 10 },
  ];
  assert.equal(selectWorker(roster, 'node'), null);
  assert.equal(selectWorker(roster, 'ruby'), null);
});

test('selectWorker tie-breaking is deterministic by worker id when load is equal', () => {
  const roster = [
    { id: 'beta', skills: ['fullstack'], capacity: 5 },
    { id: 'alpha', skills: ['fullstack'], capacity: 5 },
    { id: 'gamma', skills: ['fullstack'], capacity: 5 },
  ];
  const selected = selectWorker(roster, 'fullstack');
  assert.equal(selected, 'alpha');
});

test('summarizeRoster aggregates worker counts, capacity and unique sorted skills', () => {
  const roster = [
    { id: 'w1', skills: ['node', 'rust'], capacity: 4 },
    { id: 'w2', skills: ['rust', 'python'], capacity: 6 },
    { id: 'w3', skills: ['node'], capacity: 2 },
  ];
  const summary = summarizeRoster(roster);
  assert.equal(summary.workerCount, 3);
  assert.equal(summary.totalCapacity, 12);
  assert.deepEqual(summary.uniqueSkills, ['node', 'python', 'rust']);
});

test('selectWorker handles null currentLoad gracefully', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 10 },
    { id: 'w2', skills: ['node'], capacity: 5 },
  ];
  const selected = selectWorker(roster, 'node', null);
  assert.equal(selected, 'w1');
});

test('selectWorker handles undefined currentLoad gracefully', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 10 },
    { id: 'w2', skills: ['node'], capacity: 5 },
  ];
  const selected = selectWorker(roster, 'node', undefined);
  assert.equal(selected, 'w1');
});

test('selectWorker handles missing worker in currentLoad gracefully', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 10 },
    { id: 'w2', skills: ['node'], capacity: 5 },
  ];
  const selected = selectWorker(roster, 'node', { w3: 5 });
  assert.equal(selected, 'w1');
});

test('summarizeRoster handles empty or malformed roster gracefully', () => {
  const summary = summarizeRoster([{ id: '', skills: null, capacity: -1 }]);
  assert.equal(summary.workerCount, 0);
  assert.equal(summary.totalCapacity, 0);
  assert.deepEqual(summary.uniqueSkills, []);
});

test('selectWorker handles empty, whitespace, and non-string requiredSkill gracefully', () => {
  const roster = [{ id: 'w1', skills: ['node'], capacity: 10 }];
  assert.equal(selectWorker(roster, ''), null);
  assert.equal(selectWorker(roster, '   '), null);
  assert.equal(selectWorker(roster, null), null);
  assert.equal(selectWorker(roster, undefined), null);
  assert.equal(selectWorker(roster, 123), null);
});

test('selectWorker handles malformed non-object currentLoad gracefully', () => {
  const roster = [{ id: 'w1', skills: ['node'], capacity: 10 }];
  const selected = selectWorker(roster, 'node', 'invalid-load-string');
  assert.equal(selected, 'w1');
});

test('selectWorker handles candidate with non-numeric currentLoad value gracefully', () => {
  const roster = [{ id: 'w1', skills: ['node'], capacity: 10 }];
  const selected = selectWorker(roster, 'node', { w1: 'nan-load' });
  assert.equal(selected, 'w1');
});

test('normalizeRoster filters out non-object roster items and invalid capacity', () => {
  const roster = [null, undefined, 'string-item', { id: 'w1', skills: ['node'], capacity: NaN }, { id: 'w2', skills: 'not-array', capacity: Infinity }];
  const normalized = normalizeRoster(roster);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].capacity, 0);
  assert.equal(normalized[1].capacity, 0);
  assert.deepEqual(normalized[1].skills, []);
});

test('selectWorker handles non-finite capacity by treating as zero', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 10 },
    { id: 'w2', skills: ['node'], capacity: Infinity },
  ];
  const selected = selectWorker(roster, 'node');
  assert.strictEqual(selected, 'w1');
});

test('normalizeRoster returns empty array for empty input', () => {
  assert.deepEqual(normalizeRoster([]), []);
});

test('selectWorker returns null for empty roster', () => {
  assert.equal(selectWorker([], 'node'), null);
});

test('summarizeRoster handles empty roster gracefully', () => {
  const summary = summarizeRoster([]);
  assert.equal(summary.workerCount, 0);
  assert.equal(summary.totalCapacity, 0);
  assert.deepEqual(summary.uniqueSkills, []);
});

test('normalizeRoster filters invalid entries and formats fields', () => {
  const raw = [
    null,
    { id: 'w1', skills: ['js', 123], capacity: 5 },
    { id: '', skills: ['python'], capacity: 2 },
    { skills: ['c++'], capacity: 3 },
    { id: 'w2', skills: 'not-an-array', capacity: 'invalid' },
  ];
  const normalized = normalizeRoster(raw);
  assert.equal(normalized.length, 2);
  assert.deepEqual(normalized[0], { id: 'w1', skills: ['js', '123'], capacity: 5 });
  assert.deepEqual(normalized[1], { id: 'w2', skills: [], capacity: 0 });
});

test('normalizeRoster handles non-array input gracefully', () => {
  assert.deepEqual(normalizeRoster(null), []);
  assert.deepEqual(normalizeRoster(undefined), []);
  assert.deepEqual(normalizeRoster('not-array'), []);
});

test('selectWorker picks worker matching skill and positive capacity with lowest load', () => {
  const roster = [
    { id: 'w1', skills: ['coding'], capacity: 5 },
    { id: 'w2', skills: ['coding'], capacity: 3 },
    { id: 'w3', skills: ['testing'], capacity: 10 },
  ];
  const load = { w1: 4, w2: 1 };
  // w2 has lower load (1 vs 4) and matching skill 'coding'
  const selected = selectWorker(roster, 'coding', load);
  assert.equal(selected, 'w2');
});

test('selectWorker falls back to lexicographical id sorting on equal load', () => {
  const roster = [
    { id: 'b_worker', skills: ['coding'], capacity: 5 },
    { id: 'a_worker', skills: ['coding'], capacity: 3 },
  ];
  const selected = selectWorker(roster, 'coding', {});
  assert.equal(selected, 'a_worker');
});

test('selectWorker returns null for invalid skills or zero capacity candidates', () => {
  const roster = [
    { id: 'w1', skills: ['coding'], capacity: 0 },
    { id: 'w2', skills: ['testing'], capacity: 5 },
  ];
  assert.equal(selectWorker(roster, 'coding'), null);
  assert.equal(selectWorker(roster, ''), null);
  assert.equal(selectWorker(roster, null), null);
});

test('summarizeRoster aggregates count, capacity, and unique sorted skills', () => {
  const roster = [
    { id: 'w1', skills: ['js', 'git'], capacity: 4 },
    { id: 'w2', skills: ['git', 'node'], capacity: 6 },
  ];
  const summary = summarizeRoster(roster);
  assert.equal(summary.workerCount, 2);
  assert.equal(summary.totalCapacity, 10);
  assert.deepEqual(summary.uniqueSkills, ['git', 'js', 'node']);
});

test('normalizeRoster normalizes valid roster entries', () => {
  const input = [
    { id: 'w1', skills: ['js', 'node'], capacity: 5 },
    { id: '  ', skills: ['bad'], capacity: 1 },
    null,
    { id: 'w2', skills: 'not-an-array', capacity: 'invalid' }
  ];
  const result = normalizeRoster(input);
  assert.equal(result.length, 2);
  assert.equal(result[0].id, 'w1');
  assert.deepEqual(result[0].skills, ['js', 'node']);
  assert.equal(result[0].capacity, 5);
  assert.deepEqual(result[1].skills, []);
  assert.equal(result[1].capacity, 0);
});

test('selectWorker picks worker with required skill and lowest load', () => {
  const roster = [
    { id: 'w1', skills: ['js'], capacity: 2 },
    { id: 'w2', skills: ['js'], capacity: 3 }
  ];
  const selected = selectWorker(roster, 'js', { w1: 5, w2: 1 });
  assert.equal(selected, 'w2');
});

test('selectWorker returns null when no worker has skill', () => {
  const roster = [{ id: 'w1', skills: ['python'], capacity: 2 }];
  const selected = selectWorker(roster, 'js');
  assert.equal(selected, null);
});

test('summarizeRoster aggregates worker count, total capacity, and unique skills', () => {
  const roster = [
    { id: 'w1', skills: ['js', 'node'], capacity: 4 },
    { id: 'w2', skills: ['node', 'react'], capacity: 6 }
  ];
  const summary = summarizeRoster(roster);
  assert.equal(summary.workerCount, 2);
  assert.equal(summary.totalCapacity, 10);
  assert.deepEqual(summary.uniqueSkills, ['js', 'node', 'react']);
});

test('selectWorker handles negative or non-finite load values', () => {
  const roster = [
    { id: 'w1', skills: ['node'], capacity: 5 },
    { id: 'w2', skills: ['node'], capacity: 5 }
  ];
  const selected = selectWorker(roster, 'node', { w1: -10, w2: NaN });
  assert.equal(selected, 'w1');
});

test('normalizeRoster handles invalid inputs', () => {
  assert.deepEqual(normalizeRoster(null), []);
  assert.deepEqual(normalizeRoster('string'), []);
  assert.deepEqual(normalizeRoster([{ id: '1', skills: ['js'] }]), [{ id: '1', skills: ['js'], capacity: 0 }]);
});

test('selectWorker handles edge cases', () => {
  assert.strictEqual(selectWorker(null, 'js'), null);
  assert.strictEqual(selectWorker([], ''), null);
  const roster = [{ id: 'w1', skills: ['js'], capacity: 10 }];
  assert.strictEqual(selectWorker(roster, 'python'), null);
  assert.strictEqual(selectWorker(roster, 'js'), 'w1');
});

test('summarizeRoster calculates metrics', () => {
  const roster = [{ id: 'w1', skills: ['js'], capacity: 10 }, { id: 'w2', skills: ['js', 'rust'], capacity: 20 }];
  const summary = summarizeRoster(roster);
  assert.strictEqual(summary.workerCount, 2);
  assert.strictEqual(summary.totalCapacity, 30);
  assert.deepEqual(summary.uniqueSkills, ['js', 'rust']);
});
