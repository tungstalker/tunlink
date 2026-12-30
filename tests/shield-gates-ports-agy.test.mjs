import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  AGY_ACTIVITY_TTL_MS,
  maskAccountEmail,
  probeAgyStatus,
  AgyActivityTracker
} from '../src/runtime/index.mjs';

function makeMockEl(tag = 'g') {
  const attrs = {};
  const children = [];
  return {
    tagName: tag,
    attrs,
    children,
    textContent: '',
    parentNode: null,
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    appendChild(child) { child.parentNode = this; children.push(child); return child; },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
    },
    querySelectorAll(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : '';
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (cls && String(c.attrs?.class || '').split(/\s+/).includes(cls)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  };
}

function loadBrowserHelper(relPath, globalName) {
  const code = fs.readFileSync(path.resolve(relPath), 'utf8');
  const pill = { textContent: '', className: '' };
  const doc = {
    createElementNS: (_ns, tag) => makeMockEl(tag),
    getElementById: (id) => (id === 'topo-shield-pill' ? pill : null)
  };
  const ctx = { window: {}, globalThis: {}, document: doc, Math, Number, String, Array, Object, Map, Set, Date, JSON };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(code, ctx);
  return { api: ctx.globalThis[globalName], doc, pill };
}

describe('Shared Shield Gates & 2-stage wire colors', () => {
  const { api: shield, pill } = loadBrowserHelper('public/topology-shield.js', 'TunLinkTopoShield');
  const rects = [
    { id: 'world-api', kind: 'external', x: 40, y: 48, w: 216, h: 96 },
    { id: 'alliance-api', kind: 'external', x: 40, y: 164, w: 216, h: 96 },
    { id: 'group-api', kind: 'external', x: 40, y: 280, w: 216, h: 96 },
    { id: 'hub-core', kind: 'hub', x: 380, y: 48, w: 216, h: 96 },
    { id: 'node-b1', kind: 'machine', isBrain: true, x: 760, y: 48, w: 216, h: 96 },
    { id: 'cloud-pool', kind: 'external', x: 1120, y: 48, w: 216, h: 96 }
  ];

  it('has NO full-map yellow frame and EXACTLY 2 shared Shield gates', () => {
    const info = shield.computeSharedShieldGates(rects);
    assert.equal(info.hasFullMapFrame, false);
    assert.equal(info.gates.length, 2);
    assert.equal(info.inboundGate.id, 'inbound-shield');
    assert.equal(info.outboundGate.id, 'outbound-shield');
    assert.ok(info.inboundGate.x + info.inboundGate.width <= 380);
    assert.ok(info.outboundGate.x > 760 + 216 && info.outboundGate.x < 1120);
    assert.equal(info.inboundGate.ports.length, 3);
    assert.ok(info.inboundGate.ports[0].y < info.inboundGate.ports[1].y);
    assert.ok(info.inboundGate.ports[1].y < info.inboundGate.ports[2].y);

    const svg = makeMockEl('svg');
    shield.renderSharedShieldGatesSvg(svg, info, { status: 'ok', redacted_count: 0, blocked_count: 0 });
    assert.equal(svg.querySelectorAll('.topo-shield-rect').length, 0);
    assert.equal(svg.querySelectorAll('.topo-shield-gate').length, 2);
    assert.equal(pill.textContent, '🛡️ Shield: OK');
  });

  it('splits wire at gate and maps untrusted outer vs verified inner colors', () => {
    const info = shield.computeSharedShieldGates(rects);
    const pts = [{ x: 256, y: 96 }, { x: 380, y: 96 }];
    const split = shield.splitWireAtShieldGate(pts, info.inboundGate);
    assert.equal(split.gateX, info.inboundGate.cx);
    assert.ok(split.outerPathD.startsWith('M 256.0 96.0'));
    assert.ok(split.innerPathD.includes('380.0 96.0'));

    const local = shield.resolveEdgeShieldColors({ from: 'world-api', to: 'hub-core' }, { redacted_count: 0, blocked_count: 0 });
    assert.equal(local.outerColor, '#7c6f9f');
    assert.equal(local.innerColor, '#22d3ee');

    const req = shield.resolveEdgeShieldColors({ from: 'node-b1', to: 'cloud-pool', isAgy: true, direction: 'outbound' }, {});
    assert.equal(req.innerColor, '#f59e0b');
    const rep = shield.resolveEdgeShieldColors({ from: 'cloud-pool', to: 'node-b1', isAgy: true, direction: 'inbound' }, {});
    assert.equal(rep.innerColor, '#10b981');

    const red = shield.resolveEdgeShieldColors({ from: 'world-api', to: 'hub-core' }, { redacted_count: 2, blocked_count: 0 });
    assert.equal(red.gateAccent, '#f59e0b');
    const blk = shield.resolveEdgeShieldColors({ from: 'world-api', to: 'hub-core' }, { redacted_count: 2, blocked_count: 1 });
    assert.equal(blk.gateAccent, '#ef4444');
  });

  it('has zero blur, drop-shadow, or SVG <filter> in shield & ports helpers', () => {
    for (const f of ['public/topology-shield.js', 'public/topology-ports.js']) {
      const code = fs.readFileSync(path.resolve(f), 'utf8');
      assert.equal(/blur\(|drop-shadow\(|<filter/i.test(code), false, `${f} must stay 60fps filter-free`);
    }
  });
});

describe('Monotonic Port Distribution & Nearest-Edge Routing', () => {
  const { api: ports } = loadBrowserHelper('public/topology-ports.js', 'TunLinkTopoPorts');

  it('spaces 3 ingress ports >= 12px apart monotonically (World < Alliance < Group)', () => {
    const map = new Map([
      ['world-api', { x: 40, y: 48, w: 216, h: 96 }],
      ['alliance-api', { x: 40, y: 164, w: 216, h: 96 }],
      ['group-api', { x: 40, y: 280, w: 216, h: 96 }],
      ['hub-core', { x: 380, y: 48, w: 216, h: 96 }]
    ]);
    const edges = [
      { id: 'e-group', from: 'group-api', to: 'hub-core' },
      { id: 'e-world', from: 'world-api', to: 'hub-core' },
      { id: 'e-alliance', from: 'alliance-api', to: 'hub-core' }
    ];
    const pm = ports.computeNonCrossingPortMap(edges, map, { minSpacing: 14, maxSpacing: 16 });
    const pW = pm.getPort('e-world', 'to');
    const pA = pm.getPort('e-alliance', 'to');
    const pG = pm.getPort('e-group', 'to');
    assert.equal(pW.side, 'left');
    assert.equal(pA.side, 'left');
    assert.equal(pG.side, 'left');
    assert.ok(pA.y - pW.y >= 12, `expected spacing >= 12, got ${pA.y - pW.y}`);
    assert.ok(pG.y - pA.y >= 12, `expected spacing >= 12, got ${pG.y - pA.y}`);
  });

  it('attaches left/bottom sources to nearest edge and never loops over roof', () => {
    const target = { x: 400, y: 100, w: 216, h: 96 };
    const fromLeft = { x: 80, y: 120, w: 216, h: 96 };
    const fromBottom = { x: 400, y: 320, w: 216, h: 96 };
    assert.equal(ports.chooseNearestEdgeSide(fromLeft, target), 'left');
    assert.equal(ports.chooseNearestEdgeSide(fromBottom, target), 'bottom');

    const pathRes = ports.buildNearestEdgeOrthogonalPath(
      { x: 508, y: 320, side: 'top' },
      { x: 508, y: 196, side: 'bottom' }
    );
    assert.ok(pathRes.points.every((p) => p.y >= target.y + target.h - 1));
  });
});

describe('Safe agy_status probe & 15s TTL AgyActivityTracker', () => {
  it('masks account emails and rejects secret-like strings', () => {
    assert.equal(maskAccountEmail('alice@example.com'), 'a***@example.com');
    assert.equal(maskAccountEmail('Bearer eyJhbGciOiJIUzI1NiJ9.a.b'), null);
    assert.equal(maskAccountEmail('sk-proj-1234567890abcdefghijklmnop'), null);
    assert.equal(maskAccountEmail('not-an-email'), null);
  });

  it('probeAgyStatus returns safe metadata with default quota label', async () => {
    const now = 100000;
    const st = await probeAgyStatus({
      platform: 'linux',
      homeDir: '/home/demo',
      env: { AGY_ACCOUNT_EMAIL: 'dev@example.com' },
      fsExistsSync: (p) => p === '/snap/bin/agy',
      fsStatSync: () => ({ mtimeMs: now - 5000 }),
      execFileFn: async () => ({ stdout: '1234 antigravity-app\n' }),
      nowFn: () => now
    });
    assert.equal(st.installed, true);
    assert.equal(st.running, true);
    assert.equal(st.active_recent, true);
    assert.equal(st.account, 'd***@example.com');
    assert.deepEqual(st.quota, { available: false, label: 'Không có API local' });
  });

  it('AgyActivityTracker redacts secrets and auto-expires after 15s TTL', () => {
    const tracker = new AgyActivityTracker({ ttlMs: AGY_ACTIVITY_TTL_MS });
    const t0 = 50000;
    tracker.record({ node_id: 'n1', peer_node_id: 'n2', phase: 'request', task_label: 'key sk-proj-1234567890abcdefghijklmnop', ts: t0 });
    const active = tracker.getActive(t0 + 1000);
    assert.equal(active.length, 1);
    assert.ok(!active[0].task_label.includes('sk-proj-'));
    assert.equal(tracker.getActive(t0 + AGY_ACTIVITY_TTL_MS + 1).length, 0);
  });
});
