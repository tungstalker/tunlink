import test from 'node:test';
import assert from 'node:assert/strict';

import '../../public/topology-ports.js';

const api = globalThis.TunLinkTopoPorts;

test('topology-ports: module exposes expected API', () => {
  assert.ok(api);
  assert.equal(typeof api.computeNonCrossingPortMap, 'function');
  assert.equal(typeof api.distributeSidePorts, 'function');
  assert.equal(typeof api.buildNearestEdgeOrthogonalPath, 'function');
  assert.equal(typeof api.formatSafeNumber, 'function');
  assert.equal(typeof api.normalizeNodeState, 'function');
});

test('topology-ports: normal topology data processing returns ports', () => {
  const edges = [{ id: 'e1', from: 'a', to: 'b' }];
  const rects = new Map([
    ['a', { x: 0, y: 0, w: 100, h: 80 }],
    ['b', { x: 200, y: 0, w: 100, h: 80 }]
  ]);
  const result = api.computeNonCrossingPortMap(edges, rects);
  assert.ok(result.portsByEdge instanceof Map);
  assert.equal(result.portsByEdge.size, 1);
  const fromPort = result.getPort('e1', 'from');
  const toPort = result.getPort('e1', 'to');
  assert.ok(fromPort);
  assert.ok(toPort);
  assert.equal(typeof fromPort.x, 'number');
  assert.equal(typeof toPort.y, 'number');
});

test('topology-ports: null/undefined peer list handling does not throw', () => {
  const result = api.computeNonCrossingPortMap(null, null);
  assert.ok(result.portsByEdge instanceof Map);
  assert.equal(result.portsByEdge.size, 0);
  assert.equal(result.getPort('missing', 'from'), null);

  const result2 = api.computeNonCrossingPortMap(undefined, undefined);
  assert.ok(result2.portsByEdge instanceof Map);
  assert.equal(result2.portsByEdge.size, 0);
});

test('topology-ports: malformed port configuration falls back safely', () => {
  const path = api.buildNearestEdgeOrthogonalPath(null, null, { radius: 'bad', laneOffset: 'bad' });
  assert.equal(typeof path.d, 'string');
  assert.ok(Array.isArray(path.segments));
  assert.ok(Array.isArray(path.points));
  assert.equal(path.midX, 0);
  assert.equal(path.midY, 0);

  assert.equal(api.formatSafeNumber('not-a-number', 2, 7), '7');
  assert.equal(api.formatSafeNumber(3.14159, 2), '3.14');
  assert.equal(api.normalizeNodeState('ONLINE'), 'ok');
  assert.equal(api.normalizeNodeState(null), 'unknown');
});

test('topology-ports: empty topology state edge case', () => {
  const result = api.computeNonCrossingPortMap([], new Map());
  assert.ok(result.portsByEdge instanceof Map);
  assert.equal(result.portsByEdge.size, 0);

  const sidePorts = api.distributeSidePorts({ x: 0, y: 0, w: 100, h: 100 }, 'left', [], {});
  assert.ok(sidePorts instanceof Map);
  assert.equal(sidePorts.size, 0);
});
