import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const {
  ACCESS_REQUEST_TTL_MS,
  ACCESS_REQUEST_STATUSES,
  AccessRequestManager
} = await import('../src/access-requests.mjs');
const {
  grantPeerControl,
  isPeerControlAllowed,
  ensureControlAclConfig
} = await import('../src/control-acl.mjs');
const { DEFAULT_WS_CHANNELS } = await import('../src/ws-events.mjs');

test('AccessRequestManager: lifecycle, 1-pending-per-pair rate limit, approve/reject, expiry, and resolved_by_pin', () => {
  let fakeNow = 1_700_000_000_000;
  const events = [];
  const mgr = new AccessRequestManager({
    ttlMs: ACCESS_REQUEST_TTL_MS,
    nowFn: () => fakeNow,
    onEvent: (event, req) => events.push({ event, status: req.status, request_id: req.request_id })
  });

  // Create request -> pending, 60s TTL
  const c1 = mgr.createRequest({
    from_node_id: 'node-a',
    from_node_name: 'Node A',
    to_node_id: 'node-b',
    to_node_name: 'Node B',
    scope: 'nas.host',
    remember_grant: true
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.statusCode, 201);
  assert.equal(c1.request.status, ACCESS_REQUEST_STATUSES.PENDING);
  assert.equal(c1.request.expires_at_ms, fakeNow + 60_000);
  assert.equal(events[0].event, 'access_request.created');

  // Rate limit: second pending for same pair returns 429
  const dup = mgr.createRequest({
    from_node_id: 'node-a',
    to_node_id: 'node-b',
    scope: 'explorer'
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.statusCode, 429);
  assert.equal(dup.code, 'ACCESS_REQUEST_PENDING');
  assert.equal(dup.request.request_id, c1.request.request_id);

  // Wrong target node cannot respond -> 403
  const forbidden = mgr.respond(c1.request.request_id, { decision: 'approve', expectedToNodeId: 'node-x' });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.statusCode, 403);

  // PIN unlock auto-resolves pending request to resolved_by_pin
  const resolved = mgr.resolvePendingByPin({ from_node_id: 'node-a', to_node_id: 'node-b' });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].status, ACCESS_REQUEST_STATUSES.RESOLVED_BY_PIN);
  assert.equal(events[events.length - 1].event, 'access_request.updated');
  assert.equal(events[events.length - 1].status, 'resolved_by_pin');

  // Cannot respond after resolved_by_pin -> 409
  const lateResp = mgr.respond(c1.request.request_id, { decision: 'approve', expectedToNodeId: 'node-b' });
  assert.equal(lateResp.ok, false);
  assert.equal(lateResp.statusCode, 409);

  // Reject flow with reason
  const c2 = mgr.createRequest({ from_node_id: 'node-a', to_node_id: 'node-b', scope: 'nas.host' });
  assert.equal(c2.ok, true);
  const rej = mgr.respond(c2.request.request_id, {
    decision: 'reject',
    remember_grant: false,
    reason: 'Busy right now',
    expectedToNodeId: 'node-b'
  });
  assert.equal(rej.ok, true);
  assert.equal(rej.request.status, ACCESS_REQUEST_STATUSES.REJECTED);
  assert.equal(rej.request.reason, 'Busy right now');

  // Expiration flow after 60s
  const c3 = mgr.createRequest({ from_node_id: 'node-a', to_node_id: 'node-b', scope: 'nas.host' });
  assert.equal(c3.ok, true);
  fakeNow += 61_000;
  const expiredList = mgr.pruneExpired();
  assert.equal(expiredList.length, 1);
  assert.equal(expiredList[0].status, ACCESS_REQUEST_STATUSES.EXPIRED);
  assert.equal(mgr.getById(c3.request.request_id).status, ACCESS_REQUEST_STATUSES.EXPIRED);

  // Clock-skew clamp on ingestRemoteRequest
  const skew = mgr.ingestRemoteRequest({
    request_id: 'areq-skew-1',
    from_node_id: 'node-c',
    to_node_id: 'node-b',
    expires_at_ms: fakeNow + 999_999_999
  });
  assert.equal(skew.ok, true);
  assert.ok(skew.request.expires_at_ms - fakeNow <= 65_000);
});

test('control-acl: remember=false grants expire automatically while remember=true persists', () => {
  const cfg = {
    nodeId: 'node-b',
    controlPin: '123-456',
    controlAclInitialized: true,
    trustedPeers: { 'node-a': { nodeId: 'node-a', nodeName: 'Node A' } },
    controlAllowedPeers: {}
  };

  // Temporary grant (already expired)
  const tempRes = grantPeerControl(cfg, {
    nodeId: 'node-a',
    nodeName: 'Node A',
    grantedBy: 'access-request',
    remember: false,
    ttlMs: -1000
  });
  assert.equal(tempRes.ok, true);
  assert.equal(tempRes.entry.temporary, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-a'), false);
  assert.equal(ensureControlAclConfig(cfg), true);
  assert.equal(cfg.controlAllowedPeers['node-a'], undefined);

  // Persistent grant (remember: true)
  const permRes = grantPeerControl(cfg, {
    nodeId: 'node-a',
    nodeName: 'Node A',
    grantedBy: 'access-request',
    remember: true
  });
  assert.equal(permRes.ok, true);
  assert.equal(permRes.entry.temporary, undefined);
  assert.equal(isPeerControlAllowed(cfg, 'node-a'), true);
});

test('ws-events, server.mjs, index.html, and app.js wire access_requests realtime + popup + parallel PIN', () => {
  assert.ok(DEFAULT_WS_CHANNELS.includes('access.requests'));

  const serverSrc = readFileSync(fileURLToPath(new URL('../src/server.mjs', import.meta.url)), 'utf8');
  const htmlSrc = readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
  const appSrc = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

  assert.ok(serverSrc.includes("pathname === '/request-access'"));
  assert.ok(serverSrc.includes("action === 'respond'"));
  assert.ok(serverSrc.includes("'/api/peer/access-requests/incoming'"));
  assert.ok(serverSrc.includes("'/api/peer/access-requests/update'"));
  assert.ok(serverSrc.includes("wsEventHub.broadcast('access.requests'"));
  assert.ok(serverSrc.includes('accessRequestManager.resolvePendingByPin'));

  assert.ok(htmlSrc.includes('id="incoming-access-request-modal"'));
  assert.ok(htmlSrc.includes('id="iar-remember-grant"'));
  assert.ok(htmlSrc.includes('id="iar-countdown"'));
  assert.ok(htmlSrc.includes('id="btn-iar-approve"'));
  assert.ok(htmlSrc.includes('id="btn-iar-reject"'));

  assert.ok(appSrc.includes("fetch('/request-access'"));
  assert.ok(appSrc.includes('/respond'));
  assert.ok(appSrc.includes("channel === 'access.requests'"));
  assert.ok(appSrc.includes('new Notification('));
  assert.ok(appSrc.includes('resolved_by_pin'));
  assert.ok(appSrc.includes('window.requestRemoteControlAccess'));
});
