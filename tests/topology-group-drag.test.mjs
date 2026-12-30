import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const code = fs.readFileSync(path.resolve('public/topology-helpers.js'), 'utf8');
const ctx = { window: {}, globalThis: {} };
vm.runInNewContext(code, ctx);
const { collectDragGroupNodes, computeClampedGroupMove } = ctx.globalThis.TunLinkTopoHelpers;

const B = { minX: 0, minY: 0, maxX: 2240, maxY: 1040 };
const node = (id, kind, extra = {}) => ({ id, kind, ...extra });
const norm = (v) => JSON.parse(JSON.stringify(v));
const ids = (arr) => Array.from(arr, (n) => n.id);

const member = (id, origX, origY, w = 216, h = 96) => ({ id, origX, origY, w, h });

describe('collectDragGroupNodes', () => {
  const parent = node('m-mac', 'machine', { nodeId: 'node-mac' });
  const c1 = node('sat-1', 'llm', { compactChild: true, parentId: 'm-mac', nodeId: 'node-mac' });
  const c2 = node('sat-2', 'cli', { compactChild: true, nodeId: 'node-mac' });
  const c3 = node('sat-3', 'api', { compactChild: true, nodeId: 'node-other' });
  const other = node('m-linux', 'machine', { nodeId: 'node-other' });
  const edges = [{ from: 'm-mac', to: 'sat-1' }];

  it('returns [] for null target and [target] for Alt or compactChild drag', () => {
    assert.deepEqual(ids(collectDragGroupNodes(null, [parent, c1], edges)), []);
    assert.deepEqual(ids(collectDragGroupNodes(parent, [parent, c1, c2], edges, { altKey: true })), ['m-mac']);
    assert.deepEqual(ids(collectDragGroupNodes(c1, [parent, c1, c2], edges)), ['sat-1']);
  });

  it('collects direct compactChild cards via parentId, edge, or nodeId and deduplicates', () => {
    const res = collectDragGroupNodes(parent, [parent, c1, c1, c2, c3, other], edges);
    assert.deepEqual(ids(res), ['m-mac', 'sat-1', 'sat-2']);
  });

  it('prevents hub from hijacking compactChild cards owned by a separate machine sharing nodeId', () => {
    const hub = node('hub-core', 'hub', { nodeId: 'node-host' });
    const hostMachine = node('m-host', 'machine', { nodeId: 'node-host' });
    const hostChild = node('sat-host', 'llm', { compactChild: true, nodeId: 'node-host' });
    const hubDirectChild = node('sat-hub', 'api', { compactChild: true, parentId: 'hub-core', nodeId: 'node-host' });

    assert.deepEqual(ids(collectDragGroupNodes(hub, [hub, hostMachine, hostChild], [])), ['hub-core']);
    assert.deepEqual(
      ids(collectDragGroupNodes(hub, [hub, hostMachine, hostChild, hubDirectChild], [{ from: 'hub-core', to: 'sat-hub' }])),
      ['hub-core', 'sat-hub']
    );
  });

  it('supports brain nodes as eligible group parents', () => {
    const brain = node('m-brain', 'machine', { isBrain: true, nodeId: 'node-brain' });
    const bChild = node('sat-b', 'llm', { compactChild: true, parentId: 'm-brain', nodeId: 'node-brain' });
    assert.deepEqual(ids(collectDragGroupNodes(brain, [brain, bChild], [])), ['m-brain', 'sat-b']);
  });
});

describe('computeClampedGroupMove', () => {
  it('moves parent and children by identical (dx, dy) preserving exact relative offsets', () => {
    const members = [member('m-mac', 400, 100, 216, 96), member('sat-1', 330, 230, 138, 56), member('sat-2', 520, 230, 138, 56)];
    const moved = computeClampedGroupMove(members, 120, 80, B);
    assert.equal(moved.dx, 120);
    assert.equal(moved.dy, 80);
    assert.equal(moved.positions[1].x - moved.positions[0].x, members[1].origX - members[0].origX);
    assert.equal(moved.positions[2].y - moved.positions[0].y, members[2].origY - members[0].origY);
  });

  it('clamps group bounding box on all 4 viewport edges so zero child cards overflow', () => {
    const members = [member('m-mac', 200, 200, 216, 96), member('sat-l', 100, 320, 138, 56), member('sat-r', 360, 320, 138, 56)];

    const left = computeClampedGroupMove(members, -500, 0, B);
    assert.equal(left.dx, -100);
    assert.equal(left.positions[1].x, 0);
    assert.equal(left.positions[0].x - left.positions[1].x, 100);

    const right = computeClampedGroupMove(members, 3000, 0, B);
    assert.equal(right.dx, 2240 - 498);
    assert.equal(right.positions[2].x + 138, 2240);
    assert.equal(right.positions[2].x - right.positions[0].x, 160);

    const top = computeClampedGroupMove(members, 0, -500, B);
    assert.equal(top.dy, -200);
    assert.equal(top.positions[0].y, 0);
    assert.equal(top.positions[1].y - top.positions[0].y, 120);

    const bot = computeClampedGroupMove(members, 0, 2000, B);
    assert.equal(bot.dy, 1040 - 376);
    assert.equal(bot.positions[1].y + 56, 1040);
    assert.equal(bot.positions[1].y - bot.positions[0].y, 120);
  });

  it('handles empty input, x/y fallback, and persistence/reset lifecycle', () => {
    assert.deepEqual(norm(computeClampedGroupMove([], 10, 10, B)), { dx: 0, dy: 0, positions: [] });
    const moved = computeClampedGroupMove([{ id: 'p', x: 100, y: 100 }, { id: 'c', x: 200, y: 220, w: 138, h: 56 }], 50, 40, B);
    let customPos = {};
    for (const p of moved.positions) customPos[p.id] = { x: p.x, y: p.y };
    assert.deepEqual(customPos, { p: { x: 150, y: 140 }, c: { x: 250, y: 260 } });
    customPos = {};
    assert.deepEqual(customPos, {});
  });
});
