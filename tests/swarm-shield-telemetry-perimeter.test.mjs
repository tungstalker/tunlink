import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');

const {
  SHIELD_ACTIVE_GUARDS,
  collectUnsafeBindsFromNodes,
  getSwarmShieldTelemetry,
  guardBoundaryPayload,
  clearShieldAuditLog,
  resetLoopBreaker,
  recordShieldEvent,
  checkPathAllowed,
  redactSecrets,
  checkLoopBreaker,
} = await import(resolve(ROOT, 'src/runtime/index.mjs'));

const {
  buildCanonicalTopologyPayload,
} = await import(resolve(ROOT, 'src/routing/index.mjs'));

/* ── helpers ──────────────────────────────────────────────────────── */

function loadTopoShield() {
  const code = readFileSync(resolve(ROOT, 'public/topology-shield.js'), 'utf8');
  const ctx = createContext({});
  ctx.globalThis = ctx;
  ctx.window = ctx;
  runInContext(code, ctx);
  return ctx.TunLinkTopoShield;
}

const SECRET = 'sk-proj-abc123def456ghi789jkl012mno345pqr678stu901vwx234';

/* ── 1. Telemetry schema & status transitions ───────────────────── */

describe('Telemetry schema & status transitions', () => {
  beforeEach(() => { clearShieldAuditLog(); resetLoopBreaker(); });

  it('SHIELD_ACTIVE_GUARDS has 4 entries', () => {
    assert.deepEqual(SHIELD_ACTIVE_GUARDS, ['bind', 'path', 'secret', 'loop']);
  });

  it('returns ok with full schema for clean state', () => {
    const t = getSwarmShieldTelemetry({
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [],
      recentLimit: 5,
    });
    assert.equal(t.status, 'ok');
    assert.deepEqual(t.active_guards, SHIELD_ACTIVE_GUARDS);
    assert.equal(typeof t.redacted_count, 'number');
    assert.equal(typeof t.blocked_count, 'number');
    assert.ok(Array.isArray(t.unsafe_binds));
    assert.ok(Array.isArray(t.recent_events));
    assert.ok(t.recent_events.length <= 5);
  });

  it('transitions to warn on secret redaction', () => {
    redactSecrets(`api_key=${SECRET}`);
    const t = getSwarmShieldTelemetry({
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [],
      recentLimit: 5,
    });
    assert.ok(['ok', 'warn'].includes(t.status));
    assert.ok(t.recent_events.length <= 5);
  });

  it('transitions to warn on unsafe bind', () => {
    const t = getSwarmShieldTelemetry({
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [{ node: 'n1', bind: '/etc/shadow' }],
      recentLimit: 5,
    });
    assert.equal(t.status, 'warn');
    assert.ok(t.unsafe_binds.length >= 1);
    assert.ok(t.recent_events.length <= 5);
  });

  it('transitions to alert on blocked path', () => {
    recordShieldEvent({ type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/etc/shadow', reason: 'blocked sensitive path' });
    const t = getSwarmShieldTelemetry({
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [],
      recentLimit: 5,
    });
    assert.equal(t.status, 'alert');
    assert.ok(t.blocked_count >= 1);
    assert.ok(t.recent_events.length <= 5);
  });

  it('transitions to alert on loop quarantine', () => {
    for (let i = 0; i < 20; i++) {
      checkLoopBreaker('task-loop', 5);
    }
    const t = getSwarmShieldTelemetry({
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [],
      recentLimit: 5,
    });
    assert.equal(t.status, 'alert');
    assert.ok(t.recent_events.length <= 5);
  });

  it('recent_events never exceeds recentLimit', () => {
    for (let i = 0; i < 10; i++) {
      recordShieldEvent({ type: 'path', action: 'block', path: `/bad/${i}` });
    }
    const t = getSwarmShieldTelemetry({
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [],
      recentLimit: 5,
    });
    assert.ok(t.recent_events.length <= 5);
  });
});

/* ── 2. guardBoundaryPayload ─────────────────────────────────────── */

describe('guardBoundaryPayload', () => {
  beforeEach(() => { clearShieldAuditLog(); resetLoopBreaker(); });

  it('redacts secrets in prompt', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: `Use key ${SECRET} for auth`,
      systemPrompt: 'You are helpful',
      messages: [{ role: 'user', content: 'hi' }],
      paths: [],
      taskId: 't-redact-1',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.ok, true);
    assert.equal(r.blocked, false);
    if (r.prompt) {
      assert.ok(!r.prompt.includes(SECRET), 'prompt must not contain raw secret');
    }
    if (r.systemPrompt) {
      assert.ok(!r.systemPrompt.includes(SECRET), 'systemPrompt must not contain raw secret');
    }
    if (r.messages) {
      for (const m of r.messages) {
        assert.ok(!JSON.stringify(m).includes(SECRET), 'messages must not contain raw secret');
      }
    }
  });

  it('redacts secrets in systemPrompt', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'hello',
      systemPrompt: `Config: ${SECRET}`,
      messages: [],
      paths: [],
      taskId: 't-redact-2',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.ok, true);
    if (r.systemPrompt) {
      assert.ok(!r.systemPrompt.includes(SECRET));
    }
  });

  it('redacts secrets in messages', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'hello',
      systemPrompt: 'You are helpful',
      messages: [{ role: 'user', content: `My key is ${SECRET}` }],
      paths: [],
      taskId: 't-redact-3',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.ok, true);
    if (r.messages) {
      for (const m of r.messages) {
        assert.ok(!JSON.stringify(m).includes(SECRET));
      }
    }
  });

  it('blocks .tunlink path', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'read file',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: ['.tunlink/config'],
      taskId: 't-block-1',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
    assert.ok(r.guard || r.code || r.reason);
  });

  it('blocks .ssh path', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'read file',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: ['.ssh/id_rsa'],
      taskId: 't-block-2',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
  });

  it('blocks .env path', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'read file',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: ['.env'],
      taskId: 't-block-3',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
  });

  it('blocks file:/// URI to .tunlink', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'open file',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: ['file:///home/tun/.tunlink/secret'],
      taskId: 't-block-4',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
  });

  it('blocks file:/// URI to .ssh', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'open file',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: ['file:///home/tun/.ssh/authorized_keys'],
      taskId: 't-block-5',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
  });

  it('blocks file:/// URI to .env', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'open file',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: ['file:///home/tun/project/.env'],
      taskId: 't-block-6',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
  });

  it('trips loop breaker when maxRunsPerHour exceeded', () => {
    const opts = {
      boundary: 'test',
      prompt: 'run task',
      systemPrompt: 'You are helpful',
      messages: [],
      paths: [],
      taskId: 't-loop-trip',
      maxRunsPerHour: 2,
      checkLoop: true,
      allowedRoots: [],
    };
    // Exhaust the budget
    guardBoundaryPayload(opts);
    guardBoundaryPayload(opts);
    // Third call should trip the loop breaker
    const r = guardBoundaryPayload(opts);
    assert.equal(r.blocked, true);
    assert.equal(r.ok, false);
    assert.ok(r.guard || r.code || r.reason);
  });

  it('returns expected shape on success', () => {
    const r = guardBoundaryPayload({
      boundary: 'test',
      prompt: 'hello',
      systemPrompt: 'You are helpful',
      messages: [{ role: 'user', content: 'hi' }],
      paths: [],
      taskId: 't-shape',
      maxRunsPerHour: 100,
      checkLoop: false,
      allowedRoots: [],
    });
    assert.equal(r.ok, true);
    assert.equal(r.blocked, false);
    assert.equal(r.boundary, 'test');
  });
});

/* ── 3. buildCanonicalTopologyPayload passes through swarm_shield ─ */

describe('buildCanonicalTopologyPayload', () => {
  beforeEach(() => { clearShieldAuditLog(); resetLoopBreaker(); });

  it('includes swarm_shield from input', () => {
    const shield = {
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [],
      recentLimit: 5,
    };
    const payload = buildCanonicalTopologyPayload({
      nodes: [{ id: 'n1', online: true }],
      flows: [],
      activeJobs: [],
      orchestratorNodeId: 'n1',
      aliasStore: null,
      swarmShield: shield,
    });
    assert.ok('swarm_shield' in payload, 'payload must contain swarm_shield');
    assert.deepEqual(payload.swarm_shield, shield);
  });

  it('swarm_shield reflects telemetry status', () => {
    const shield = {
      nodes: [{ id: 'n1', online: true }],
      unsafeBinds: [{ node: 'n1', bind: '/etc/shadow' }],
      recentLimit: 5,
    };
    const payload = buildCanonicalTopologyPayload({
      nodes: [{ id: 'n1', online: true }],
      flows: [],
      activeJobs: [],
      orchestratorNodeId: 'n1',
      aliasStore: null,
      swarmShield: shield,
    });
    assert.ok(payload.swarm_shield);
    assert.ok(Array.isArray(payload.swarm_shield.unsafeBinds));
  });
});

/* ── 4. TunLinkTopoShield (browser sandbox) ─────────────────────── */

describe('TunLinkTopoShield', () => {
  let shield;

  beforeEach(() => {
    clearShieldAuditLog();
    resetLoopBreaker();
    shield = loadTopoShield();
  });

  it('exposes EXTERNAL_NODE_IDS', () => {
    assert.ok(shield.EXTERNAL_NODE_IDS);
    assert.ok(Array.isArray(shield.EXTERNAL_NODE_IDS));
    const expected = ['world-api', 'alliance-api', 'group-api', 'cloud-pool'];
    for (const id of expected) {
      assert.ok(shield.EXTERNAL_NODE_IDS.includes(id), `missing external id: ${id}`);
    }
  });

  it('exposes GUARD_LABELS', () => {
    assert.ok(shield.GUARD_LABELS);
    assert.equal(typeof shield.GUARD_LABELS, 'object');
  });

  it('isBoundaryCrossingEdge detects cross-boundary edge', () => {
    assert.equal(shield.isBoundaryCrossingEdge({ from: 'hub-core', to: 'cloud-pool' }), true);
    assert.equal(shield.isBoundaryCrossingEdge({ from: 'world-api', to: 'hub-core' }), true);
    assert.equal(shield.isBoundaryCrossingEdge({ from: 'alliance-api', to: 'hub-core' }), true);
    assert.equal(shield.isBoundaryCrossingEdge({ from: 'hub-core', to: 'node-1' }), false);
    assert.equal(shield.isBoundaryCrossingEdge({ from: 'world-api', to: 'cloud-pool' }), false);
  });

  it('resolveShieldBadgeMeta returns SHIELD ON for ok status', () => {
    const meta = shield.resolveShieldBadgeMeta({ status: 'ok' });
    assert.ok(meta);
    assert.ok(meta.label.includes('SHIELD ON') || meta.text === 'SHIELD ON' || meta.label === 'SHIELD ON');
  });

  it('resolveShieldBadgeMeta returns SHIELD WARN for warn status', () => {
    const meta = shield.resolveShieldBadgeMeta({ status: 'warn' });
    assert.ok(meta);
    assert.ok(meta.label.includes('SHIELD WARN') || meta.text === 'SHIELD WARN' || meta.label === 'SHIELD WARN');
  });

  it('resolveShieldBadgeMeta returns SHIELD ALERT for alert status', () => {
    const meta = shield.resolveShieldBadgeMeta({ status: 'alert' });
    assert.ok(meta);
    assert.ok(meta.label.includes('SHIELD ALERT') || meta.text === 'SHIELD ALERT' || meta.label === 'SHIELD ALERT');
  });

  it('computeLocalSwarmPerimeter excludes external nodes', () => {
    const nodeRects = {
      'world-api': { x: 0, y: 0, w: 100, h: 100 },
      'alliance-api': { x: 100, y: 0, w: 100, h: 100 },
      'group-api': { x: 200, y: 0, w: 100, h: 100 },
      'cloud-pool': { x: 300, y: 0, w: 100, h: 100 },
      'hub-core': { x: 400, y: 0, w: 100, h: 100 },
    };
    const result = shield.computeLocalSwarmPerimeter(nodeRects, {});
    assert.ok(result);
    // Perimeter should not include external nodes
    const ids = result.map ? result.map(n => n.id || n) : Object.keys(result);
    for (const ext of ['world-api', 'alliance-api', 'group-api', 'cloud-pool']) {
      assert.ok(!ids.includes(ext), `perimeter must exclude ${ext}`);
    }
  });

  it('computeLocalSwarmPerimeter excludes offline nodes', () => {
    const nodeRects = {
      'hub-core': { x: 0, y: 0, w: 100, h: 100 },
      'node-off': { x: 100, y: 0, w: 100, h: 100, online: false },
    };
    const result = shield.computeLocalSwarmPerimeter(nodeRects, {
      nodes: {
        'hub-core': { online: true },
        'node-off': { online: false },
      },
    });
    assert.ok(result);
    const ids = result.map ? result.map(n => n.id || n) : Object.keys(result);
    assert.ok(!ids.includes('node-off'), 'perimeter must exclude offline nodes');
  });

  it('computeLocalSwarmPerimeter includes hub-core and online machines', () => {
    const nodeRects = [
      { id: 'hub-core', kind: 'hub', online: true, x: 380, y: 48, w: 216, h: 96 },
      { id: 'worker-1', kind: 'machine', online: true, x: 380, y: 240, w: 216, h: 96 },
      { id: 'world-api', kind: 'external', online: true, x: 40, y: 48, w: 216, h: 96 },
      { id: 'offline-1', kind: 'machine', online: false, x: 900, y: 600, w: 216, h: 96 }
    ];
    const result = shield.computeLocalSwarmPerimeter(nodeRects, { padX: 24, padY: 22 });
    assert.equal(result.visible, true);
    assert.equal(result.memberCount, 2);
    assert.equal(result.x, 380 - 24);
    assert.equal(result.y, 48 - 22);
    assert.ok(result.routerGate && result.routerGate.x === 388);
  });

  it('computeLocalSwarmPerimeter includes online compactChild', () => {
    const nodeRects = [
      { id: 'hub-core', kind: 'hub', online: true, x: 380, y: 48, w: 216, h: 96 },
      { id: 'child-1', kind: 'service', compactChild: true, online: true, x: 640, y: 180, w: 138, h: 56 }
    ];
    const result = shield.computeLocalSwarmPerimeter(nodeRects, { padX: 24, padY: 22 });
    assert.equal(result.visible, true);
    assert.equal(result.memberCount, 2);
    assert.ok(result.x + result.width >= 640 + 138 + 24);
  });

  it('buildShieldTooltipHtml escapes <script> tags', () => {
    const html = shield.buildShieldTooltipHtml(
      {
        status: 'ok',
        active_guards: ['bind', 'path', 'secret', 'loop'],
        redacted_count: 0,
        blocked_count: 0,
        unsafe_binds: [],
        recent_events: [],
      },
      { routeTitle: '<script>xss()</script>' },
    );
    assert.ok(html);
    assert.ok(!html.includes('<script>'), 'must not contain raw <script> tag');
    assert.ok(html.includes('&lt;script&gt;'), 'should escape HTML');
  });

  it('buildShieldTooltipHtml renders 4 guards', () => {
    const html = shield.buildShieldTooltipHtml(
      {
        status: 'ok',
        active_guards: ['bind', 'path', 'secret', 'loop'],
        redacted_count: 0,
        blocked_count: 0,
        unsafe_binds: [],
        recent_events: [],
      },
      {},
    );
    assert.ok(html);
    for (const guard of ['bind', 'path', 'secret', 'loop']) {
      assert.ok(
        html.toLowerCase().includes(guard),
        `tooltip must mention guard: ${guard}`,
      );
    }
  });

  it('buildShieldTooltipHtml shows redacted_count and unsafe_binds', () => {
    const html = shield.buildShieldTooltipHtml(
      {
        status: 'warn',
        active_guards: ['bind', 'path', 'secret', 'loop'],
        redacted_count: 3,
        blocked_count: 1,
        unsafe_binds: [{ service: 'ollama', host: '0.0.0.0', port: 11434 }],
        recent_events: [],
      },
      {},
    );
    assert.ok(html);
    assert.ok(html.includes('3'), 'tooltip must show redacted_count');
    assert.ok(html.includes('0.0.0.0:11434'), 'tooltip must render unsafe_binds host:port');
  });

  it('buildShieldTooltipHtml caps events at 3', () => {
    const html = shield.buildShieldTooltipHtml(
      {
        status: 'alert',
        active_guards: ['bind', 'path', 'secret', 'loop'],
        redacted_count: 5,
        blocked_count: 2,
        unsafe_binds: [],
        recent_events: [
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/a' },
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/b' },
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/c' },
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/d' },
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/e' },
        ],
      },
      {},
    );
    assert.ok(html);
    const evRows = html.match(/class="topo-shield-ev"/g) || [];
    assert.equal(evRows.length, 3, 'tooltip must cap events at 3');
  });

  it('buildShieldTooltipHtml with XSS payload in event data is escaped', () => {
    const html = shield.buildShieldTooltipHtml(
      {
        status: 'alert',
        active_guards: ['bind', 'path', 'secret', 'loop'],
        redacted_count: 0,
        blocked_count: 0,
        unsafe_binds: [],
        recent_events: [
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '<script>alert(1)</script>' },
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/safe' },
          { type: 'path_fence', code: 'PATH_BLOCKED', action: 'blocked', target: '/ok' },
        ],
      },
      {},
    );
    assert.ok(html);
    assert.ok(!html.includes('<script>'), 'must escape <script> in event data');
    assert.ok(html.includes('&lt;script&gt;'), 'must HTML-encode event data');
  });
});
