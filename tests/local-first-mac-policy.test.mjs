import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isMacMiniM6Available,
  getAvailableMacMiniM6,
  isLocalFirstTask,
  roundRobinM6Index,
  resolveLocalFirstWorker,
  getM6Status,
} from '../src/routing/index.mjs';

const LEGACY_M6_A = { name: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 2 };
const LEGACY_M6_B = { name: 'Tungs-Mac-Mini.local', splashActive: true, slots: 1, maxSlots: 2 };
const LEGACY_M6_OFFLINE = { name: 'Quangs-Mac-Mini.local', splashActive: false, slots: 0, maxSlots: 2 };
const LEGACY_M6_FULL = { name: 'Tungs-Mac-Mini.local', splashActive: true, slots: 2, maxSlots: 2 };
const NON_M6 = { name: 'tungstalker-ubuntu24', splashActive: true, slots: 0, maxSlots: 4 };

const SIMPLE_M6_NODES = [
  { id: 'Quangs-Mac-Mini.local', status: 'online', gpu: 'Apple M6', vram: 24, ram: 32 },
  { id: 'Tungs-Mac-Mini.local', status: 'online', gpu: 'Apple M6', vram: 24, ram: 32 },
];

const ROSTER_M6_NODES = [
  {
    nodeId: 'node-mac-19eccb934e',
    nodeName: 'Quangs-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    splashAvailable: true,
    activeWorkCount: 0,
    maxConcurrency: 2,
  },
  {
    nodeId: 'node-mac-f6ad990df4',
    nodeName: 'Tungs-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    splashAvailable: true,
    activeWorkCount: 0,
    maxConcurrency: 2,
  },
];

describe('local-first-mac-policy', () => {
  it('checks Mac Mini M6 availability across legacy and live roster shapes', () => {
    assert.equal(isMacMiniM6Available(LEGACY_M6_A), true);
    assert.equal(isMacMiniM6Available(LEGACY_M6_OFFLINE), false);
    assert.equal(isMacMiniM6Available(LEGACY_M6_FULL), false);
    assert.equal(isMacMiniM6Available(NON_M6), false);
    assert.equal(isMacMiniM6Available(null), false);
    assert.equal(isMacMiniM6Available(ROSTER_M6_NODES[0]), true);
    assert.equal(isMacMiniM6Available({ ...ROSTER_M6_NODES[0], online: false }), false);
    assert.equal(isMacMiniM6Available({ ...ROSTER_M6_NODES[0], activeWorkCount: 2 }), false);
  });

  it('filters available M6 nodes and computes status summary', () => {
    const nodes = [LEGACY_M6_A, LEGACY_M6_OFFLINE, NON_M6, LEGACY_M6_B];
    const avail = getAvailableMacMiniM6(nodes);
    assert.equal(avail.length, 2);
    const st = getM6Status(nodes);
    assert.equal(st.totalM6, 3);
    assert.equal(st.availableM6, 2);
    assert.deepEqual(st.names, ['Quangs-Mac-Mini.local', 'Tungs-Mac-Mini.local']);
  });

  it('recognizes local-first task types including dynamic map-<n>', () => {
    for (const t of ['llm', 'map-1', 'map-2', 'map-3', 'map-10', 'analysis', 'coding', 'review', 'test']) {
      assert.equal(isLocalFirstTask(t), true, `Expected local-first for ${t}`);
    }
    assert.equal(isLocalFirstTask('image-gen'), false);
    assert.equal(isLocalFirstTask(''), false);
    assert.equal(roundRobinM6Index(0, 2), 0);
    assert.equal(roundRobinM6Index(1, 2), 1);
    assert.equal(roundRobinM6Index(2, 2), 0);
    assert.equal(roundRobinM6Index(0, 0), -1);
  });

  it('routes map-1, map-2, map-3 round-robin across both Mac Mini M6 nodes with splash or local-ai engine', () => {
    const r1 = resolveLocalFirstWorker('map-1', ROSTER_M6_NODES, 0);
    const r2 = resolveLocalFirstWorker('map-2', ROSTER_M6_NODES, 1);
    const r3 = resolveLocalFirstWorker('map-3', ROSTER_M6_NODES, 2);

    assert.equal(r1.strategy, 'local-first');
    assert.equal(r1.engine, 'splash');
    assert.equal(r1.nodeId, 'node-mac-19eccb934e');
    assert.equal(r2.strategy, 'local-first');
    assert.equal(r2.engine, 'splash');
    assert.equal(r2.nodeId, 'node-mac-f6ad990df4');
    assert.equal(r3.strategy, 'local-first');
    assert.equal(r3.nodeId, 'node-mac-19eccb934e');

    // Legacy descriptor without splashActive/splashAvailable resolves engine='local-ai'
    const simpleResults = [
      resolveLocalFirstWorker('map-1', SIMPLE_M6_NODES, 0),
      resolveLocalFirstWorker('map-2', SIMPLE_M6_NODES, 1),
      resolveLocalFirstWorker('map-3', SIMPLE_M6_NODES, 2),
    ];
    const uniqueIds = new Set(simpleResults.map((r) => r.nodeId));
    assert.equal(uniqueIds.size, 2);
    for (const r of simpleResults) {
      assert.equal(r.strategy, 'local-first');
      assert.equal(r.engine, 'local-ai');
      assert.notEqual(r.engine, 'external-api');
      assert.notEqual(r.engine, 'auto-rotate');
    }
  });

  it('falls back to external-api when no Mac Minis online, slots full, or forceCloud=true', () => {
    const otherOnly = [{ id: 'other-pc', status: 'online', gpu: 'NVIDIA', vram: 8, ram: 16 }];
    const r1 = resolveLocalFirstWorker('map-1', otherOnly, 0);
    assert.equal(r1.strategy, 'fallback');
    assert.equal(r1.engine, 'external-api');
    assert.equal(r1.node, null);

    const fullOnly = [LEGACY_M6_OFFLINE, LEGACY_M6_FULL];
    const r2 = resolveLocalFirstWorker('map-1', fullOnly, 0);
    assert.equal(r2.strategy, 'fallback');
    assert.equal(r2.engine, 'external-api');

    const r3 = resolveLocalFirstWorker('map-1', ROSTER_M6_NODES, 0, { forceCloud: true });
    assert.equal(r3.strategy, 'fallback');
    assert.equal(r3.engine, 'external-api');
  });

  it('wires resolveLocalFirstWorker into src/swarm.mjs map-reduce worker selection', () => {
    const src = fs.readFileSync(path.resolve('src/swarm.mjs'), 'utf8');
    assert.match(src, /resolveLocalFirstWorker\(`map-\$\{index \+ 1\}`/);
    assert.match(src, /r\.splashAvailable \|\| r\.omlxAvailable/);
  });
});
