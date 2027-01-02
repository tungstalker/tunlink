import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Load public/topology-router.js into globalThis environment
const topoCode = fs.readFileSync(path.join(process.cwd(), 'public/topology-router.js'), 'utf8');
const sandbox = { window: {}, globalThis: {} };
sandbox.globalThis = sandbox;

const fn = new Function('window', 'globalThis', topoCode);
fn(sandbox.window, sandbox.globalThis);

const topoRouter = sandbox.globalThis.TunLinkTopoRouter;

test('topology-router exports expected functions', () => {
  assert.ok(topoRouter, 'TunLinkTopoRouter should be defined');
  assert.strictEqual(typeof topoRouter.routeOrthogonalAvoidingObstacles, 'function');
  assert.strictEqual(typeof topoRouter.placeEdgeLabelAvoidingObstacles, 'function');
  assert.strictEqual(typeof topoRouter.rectIntersectsRect, 'function');
});

test('routeOrthogonalAvoidingObstacles handles valid topology routing', () => {
  const fromRect = { x: 0, y: 0, w: 80, h: 40 };
  const toRect = { x: 200, y: 0, w: 80, h: 40 };
  const obstacles = [{ x: 100, y: -20, w: 40, h: 80 }];
  
  const result = topoRouter.routeOrthogonalAvoidingObstacles({
    fromRect,
    toRect,
    obstacles,
    pad: 10
  });
  
  assert.ok(result, 'should return a route result object');
  assert.ok(Array.isArray(result.segments), 'result should have segments array');
  assert.ok(result.segments.length > 0, 'segments should not be empty');
});

test('routeOrthogonalAvoidingObstacles handles empty/missing obstacles gracefully', () => {
  const fromRect = { x: 10, y: 10, w: 60, h: 30 };
  const toRect = { x: 150, y: 10, w: 60, h: 30 };
  
  const result = topoRouter.routeOrthogonalAvoidingObstacles({
    fromRect,
    toRect,
    obstacles: null
  });
  
  assert.ok(result, 'should handle null obstacles without throwing');
  assert.ok(Array.isArray(result.segments));
});

test('rectIntersectsRect correctly computes intersections', () => {
  const r1 = { x: 0, y: 0, w: 50, h: 50 };
  const r2 = { x: 25, y: 25, w: 50, h: 50 };
  const r3 = { x: 100, y: 100, w: 50, h: 50 };
  
  assert.strictEqual(topoRouter.rectIntersectsRect(r1, r2), true);
  assert.strictEqual(topoRouter.rectIntersectsRect(r1, r3), false);
});

test('placeEdgeLabelAvoidingObstacles handles empty segment lists', () => {
  const res = topoRouter.placeEdgeLabelAvoidingObstacles({
    segments: [],
    labelW: 100,
    labelH: 30
  });
  
  assert.ok(res, 'should return default label placement structure');
  assert.strictEqual(typeof res.x, 'number');
  assert.strictEqual(typeof res.y, 'number');
});
