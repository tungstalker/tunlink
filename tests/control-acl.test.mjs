import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureControlAclConfig,
  isPeerControlAllowed,
  checkRequestControlPermission,
  grantPeerControl,
  canGrantPeerControl,
  revokePeerControl,
  rotateControlPin,
  verifyControlPinAndGrant,
  syncSwarmKnownPeers,
  listControlPermissions,
  isControlProtectedPeerPath,
  normalizeOrigin,
  isTrustedPortalOriginValue
} from '../src/control-acl.mjs';
import { ensureSwarmState } from '../src/swarm-membership.mjs';
import { reconcileDuplicatePeerByHardware } from '../src/machine-identity.mjs';
import {
  isAllowedGatewayApiPath,
  isAllowedPortalSlotApiPath
} from '../src/slots.mjs';

function makeBaseConfig() {
  return {
    nodeId: 'node-machine-1',
    nodeName: 'Machine-1',
    pairPassword: '123-456',
    controlPin: '123-456',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    trustedPeers: {
      'node-machine-2': {
        nodeId: 'node-machine-2',
        nodeName: 'Machine-2',
        platform: 'linux',
        pairedAt: '2026-12-03T08:00:00.000Z'
      },
      'node-machine-4': {
        nodeId: 'node-machine-4',
        nodeName: 'Machine-4',
        platform: 'win32',
        pairedAt: '2026-12-03T09:00:00.000Z'
      }
    },
    blockedPeers: []
  };
}

test('ensureControlAclConfig migrates pre-existing trustedPeers once and keeps newly joined peers locked', () => {
  const legacyCfg = {
    nodeId: 'node-1',
    nodeName: 'Hub',
    pairPassword: '777-888',
    trustedPeers: {
      'node-2': { nodeId: 'node-2', nodeName: 'Ubuntu', pairedAt: '2026-12-01T00:00:00.000Z' }
    },
    blockedPeers: []
  };

  const changed = ensureControlAclConfig(legacyCfg);
  assert.equal(changed, true);
  assert.equal(legacyCfg.controlPin, '777-888');
  assert.equal(legacyCfg.controlAclInitialized, true);
  assert.equal(isPeerControlAllowed(legacyCfg, 'node-2'), true);
  assert.equal(legacyCfg.controlAllowedPeers['node-2'].grantedBy, 'migration');

  // Simulate a newly joined Machine 3 after migration
  legacyCfg.trustedPeers['node-3'] = {
    nodeId: 'node-3',
    nodeName: 'New-Laptop',
    pairedAt: '2026-12-03T10:00:00.000Z'
  };
  ensureControlAclConfig(legacyCfg);
  assert.equal(isPeerControlAllowed(legacyCfg, 'node-3'), false);
});

test('directional 1-way sovereignty: Machine 1 allowing Machine 2 does NOT grant Machine 1 control on Machine 2', () => {
  const cfg1 = makeBaseConfig();
  const cfg2 = {
    nodeId: 'node-machine-2',
    nodeName: 'Machine-2',
    controlPin: '654-321',
    pairPassword: '654-321',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    trustedPeers: {
      'node-machine-1': { nodeId: 'node-machine-1', nodeName: 'Machine-1' }
    },
    blockedPeers: []
  };

  grantPeerControl(cfg1, { nodeId: 'node-machine-2', nodeName: 'Machine-2', grantedBy: 'owner' });
  assert.equal(isPeerControlAllowed(cfg1, 'node-machine-2'), true);
  assert.equal(isPeerControlAllowed(cfg2, 'node-machine-1'), false);
});

test('verifyControlPinAndGrant rejects wrong PIN and permanently grants on correct PIN', () => {
  const cfg = makeBaseConfig();
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-4'), false);

  const bad = verifyControlPinAndGrant(cfg, {
    peerNodeId: 'node-machine-4',
    peerNodeName: 'Machine-4',
    pin: '000-000'
  });
  assert.equal(bad.ok, false);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-4'), false);

  const good = verifyControlPinAndGrant(cfg, {
    peerNodeId: 'node-machine-4',
    peerNodeName: 'Machine-4',
    pin: '123456' // formatting-insensitive match
  });
  assert.equal(good.ok, true);
  assert.equal(good.granted, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-4'), true);
  assert.equal(cfg.controlAllowedPeers['node-machine-4'].grantedBy, 'pin');
});

test('rotateControlPin changes PIN without revoking any already-authorized peers', () => {
  const cfg = makeBaseConfig();
  grantPeerControl(cfg, { nodeId: 'node-machine-2', nodeName: 'Machine-2', grantedBy: 'owner' });
  verifyControlPinAndGrant(cfg, { peerNodeId: 'node-machine-4', peerNodeName: 'Machine-4', pin: '123-456' });

  const customRes = rotateControlPin(cfg, '998877');
  assert.equal(customRes.ok, true);
  assert.equal(cfg.controlPin, '998-877');
  assert.equal(cfg.pairPassword, '998-877');
  assert.equal(customRes.preservedCount, 2);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-2'), true);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-4'), true);

  const randRes = rotateControlPin(cfg, '');
  assert.equal(randRes.ok, true);
  assert.match(cfg.controlPin, /^\d{3}-\d{3}$/);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-2'), true);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-4'), true);

  const invalidRes = rotateControlPin(cfg, 'abc');
  assert.equal(invalidRes.ok, false);
});

test('grantPeerControl, revokePeerControl, and listControlPermissions track status cleanly', () => {
  const cfg = makeBaseConfig();
  grantPeerControl(cfg, { nodeId: 'node-machine-2', nodeName: 'Machine-2', grantedBy: 'owner' });
  let list = listControlPermissions(cfg, [{ nodeId: 'node-machine-2', online: true, platform: 'linux', isSelf: false }]);
  const m2 = list.find((p) => p.nodeId === 'node-machine-2');
  const m4 = list.find((p) => p.nodeId === 'node-machine-4');
  assert.equal(m2.allowed, true);
  assert.equal(m2.online, true);
  assert.equal(m4.allowed, false);

  const rev = revokePeerControl(cfg, 'node-machine-2');
  assert.equal(rev.removed, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-machine-2'), false);
});

test('isControlProtectedPeerPath separates membership routes from sensitive control routes', () => {
  // Membership routes allowed without control permission
  assert.equal(isControlProtectedPeerPath('/api/node/profile'), false);
  assert.equal(isControlProtectedPeerPath('/api/control/telemetry'), false);
  assert.equal(isControlProtectedPeerPath('/api/control-acl/unlock'), false);
  assert.equal(isControlProtectedPeerPath('/api/control-acl/status'), false);
  assert.equal(isControlProtectedPeerPath('/api/files/receive'), false);
  assert.equal(isControlProtectedPeerPath('/api/files/list'), false);
  assert.equal(isControlProtectedPeerPath('/api/files/raw', 'GET', new URLSearchParams('projectId=__inbox__')), false);
  assert.equal(isControlProtectedPeerPath('/api/ai/api/chat'), false);
  assert.equal(isControlProtectedPeerPath('/api/ai-pool/chat'), false);
  assert.equal(isControlProtectedPeerPath('/api/bridge/note'), false);

  // Sensitive control routes protected
  assert.equal(isControlProtectedPeerPath('/api/control/exec'), true);
  assert.equal(isControlProtectedPeerPath('/api/control/processes'), true);
  assert.equal(isControlProtectedPeerPath('/api/remote/screen'), true);
  assert.equal(isControlProtectedPeerPath('/api/remote/input'), true);
  assert.equal(isControlProtectedPeerPath('/api/fs/list'), true);
  assert.equal(isControlProtectedPeerPath('/api/terminal/exec'), true);
  assert.equal(isControlProtectedPeerPath('/api/machine/software'), true);
  assert.equal(isControlProtectedPeerPath('/api/machine/autologin'), true);
  assert.equal(isControlProtectedPeerPath('/api/integrations/peer-creds'), true);
  assert.equal(isControlProtectedPeerPath('/api/bridge/clipboard'), true);
  assert.equal(isControlProtectedPeerPath('/api/task'), true);
  assert.equal(isControlProtectedPeerPath('/api/files/raw', 'GET', new URLSearchParams('projectId=proj-1')), true);
});

test('checkRequestControlPermission blocks unprivileged origin relay via X-TunLink-Origin-Node', () => {
  const cfg = makeBaseConfig();
  grantPeerControl(cfg, { nodeId: 'node-machine-2', nodeName: 'Machine-2', grantedBy: 'owner' });

  // Direct call from Machine 2 is allowed
  const direct = checkRequestControlPermission(
    cfg,
    { headers: {} },
    { isLocal: false, peerNodeId: 'node-machine-2' }
  );
  assert.equal(direct.allowed, true);

  // Relayed call from Machine 2 on behalf of unauthorized Machine 4 is blocked!
  const relayed = checkRequestControlPermission(
    cfg,
    { headers: { 'x-tunlink-origin-node': 'node-machine-4' } },
    { isLocal: false, peerNodeId: 'node-machine-2' }
  );
  assert.equal(relayed.allowed, false);
  assert.equal(relayed.reason, 'origin_not_allowed');
});

test('PairingManager manages Swarm Join outgoing/incoming lifecycle and clearNodeRequests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pairing-test-'));
  const prevDataDir = process.env.TUNLINK_DATA_DIR;
  process.env.TUNLINK_DATA_DIR = tmpDir;
  try {
    const { PairingManager } = await import(`../src/pairing.mjs?t=${Date.now()}`);
    const pm = new PairingManager();

    const out = pm.createJoinOutgoing({
      hubNodeId: 'node-hub-1',
      hubNodeName: 'Hub-1',
      hubUrl: 'https://hub.example.com'
    });
    assert.ok(out.reqId.startsWith('join-'));
    assert.match(out.verificationCode, /^\d{3}-\d{3}$/);

    const inc = pm.addJoinIncoming({
      reqId: 'join-abc123',
      fromNodeId: 'node-joiner-3',
      fromNodeName: 'Joiner-3',
      fromPlatform: 'win32',
      fromUrl: 'http://192.168.1.55:48788',
      halfSecretA: 'deadbeef',
      verificationCode: '445-667'
    });
    assert.equal(inc.verificationCode, '445-667');

    const pub = pm.getPublicPending();
    assert.equal(pub.joinOutgoing.length, 1);
    assert.equal(pub.joinIncoming.length, 1);
    assert.equal(pub.joinIncoming[0].verificationCode, '445-667');

    pm.clearNodeRequests('node-joiner-3');
    assert.equal(pm.getJoinIncoming('join-abc123'), null);
    pm.clearNodeRequests('node-hub-1');
    assert.equal(pm.getJoinOutgoing(out.reqId), null);
  } finally {
    if (prevDataDir === undefined) delete process.env.TUNLINK_DATA_DIR;
    else process.env.TUNLINK_DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('slots.mjs permits Control ACL grant/revoke/status and blocks remote PIN viewing/rotation', () => {
  assert.equal(isAllowedGatewayApiPath('/api/control-acl/unlock'), true);
  assert.equal(isAllowedGatewayApiPath('/api/control-acl/relinquish'), true);
  assert.equal(isAllowedGatewayApiPath('/api/swarm/membership'), true);
  assert.equal(isAllowedGatewayApiPath('/api/swarm/join-request'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/control-acl'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/control-acl/grant'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/control-acl/revoke'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/control-acl/pin'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/control-acl/pin/rotate'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/chat/pin'), false);
});

test('isTrustedPortalOriginValue allows loopback and configured portal origins while rejecting untrusted origins', () => {
  assert.equal(normalizeOrigin('https://Portal.Example.COM:443/1?foo=bar'), 'https://portal.example.com');
  assert.equal(normalizeOrigin('javascript:alert(1)'), '');
  assert.equal(normalizeOrigin(''), '');

  const allowed = [
    'https://portal.example.com/1',
    'http://192.0.2.10:48788'
  ];

  // Same-origin / CLI (empty Origin header) and localhost origins allowed
  assert.equal(isTrustedPortalOriginValue('', allowed), true);
  assert.equal(isTrustedPortalOriginValue('http://localhost:48788', allowed), true);
  assert.equal(isTrustedPortalOriginValue('http://127.0.0.1:48788', allowed), true);
  assert.equal(isTrustedPortalOriginValue('https://localhost', allowed), true);

  // Configured public/peer portal origins allowed
  assert.equal(isTrustedPortalOriginValue('https://portal.example.com', allowed), true);
  assert.equal(isTrustedPortalOriginValue('http://192.0.2.10:48788', allowed), true);

  // Untrusted third-party / lookalike / null origins rejected
  assert.equal(isTrustedPortalOriginValue('https://evil.com', allowed), false);
  assert.equal(isTrustedPortalOriginValue('https://portal.example.com.evil.com', allowed), false);
  assert.equal(isTrustedPortalOriginValue('http://portal.example.com', allowed), false);
  assert.equal(isTrustedPortalOriginValue('null', allowed), false);
  assert.equal(isTrustedPortalOriginValue('javascript:alert(1)', allowed), false);
});

function makeMemberSwarmConfig() {
  return {
    nodeId: 'node-thinkpad-2',
    nodeName: 'Un-Thinkpad-X1-Carbon',
    controlPin: '222-333',
    pairPassword: '222-333',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    activeSwarmId: 'swarm-node-hub-1',
    trustedPeers: {
      'node-hub-1': {
        nodeId: 'node-hub-1',
        nodeName: 'tungstalker-ubuntu24',
        platform: 'linux',
        pairedAt: '2026-12-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub-1']
      }
    },
    swarms: {
      'swarm-node-hub-1': {
        swarmId: 'swarm-node-hub-1',
        hubNodeId: 'node-hub-1',
        hubNodeName: 'tungstalker-ubuntu24',
        role: 'member',
        knownPeers: {},
        nodeSlots: { '1': 'node-hub-1', '2': 'node-thinkpad-2' }
      }
    },
    blockedPeers: []
  };
}

test('Swarm member grants, persists, relays, lists, and revokes sibling peer permissions (Un-Thinkpad-X1-Carbon -> tun-ubun-3080)', () => {
  const cfg = makeMemberSwarmConfig();

  // Granting Hub itself first
  const hubGrant = grantPeerControl(cfg, { nodeId: 'node-hub-1', nodeName: 'tungstalker-ubuntu24', grantedBy: 'owner' });
  assert.equal(hubGrant.ok, true);

  // Granting a sibling machine not yet in trustedPeers succeeds with viaHubNodeId / swarmId
  assert.equal(canGrantPeerControl(cfg, {
    nodeId: 'node-679f1574',
    viaHubNodeId: 'node-hub-1',
    swarmId: 'swarm-node-hub-1',
    allowSwarmSibling: true
  }), true);

  const sibGrant = grantPeerControl(cfg, {
    nodeId: 'node-679f1574',
    nodeName: 'tun-ubun-3080',
    platform: 'linux',
    viaHubNodeId: 'node-hub-1',
    swarmId: 'swarm-node-hub-1',
    allowSwarmSibling: true,
    grantedBy: 'owner'
  });
  assert.equal(sibGrant.ok, true);
  assert.equal(sibGrant.entry.viaSwarm, true);
  assert.equal(sibGrant.entry.viaHubNodeId, 'node-hub-1');
  assert.equal(sibGrant.entry.swarmId, 'swarm-node-hub-1');

  // Persists across ensureControlAclConfig (simulating restart/config reload)
  const changedAfterRestart = ensureControlAclConfig(cfg);
  assert.equal(changedAfterRestart, false);
  assert.equal(isPeerControlAllowed(cfg, 'node-679f1574'), true);

  // Appears in listControlPermissions with viaSwarm metadata
  const perms = listControlPermissions(cfg, []);
  const sibPerm = perms.find((p) => p.nodeId === 'node-679f1574');
  assert.ok(sibPerm);
  assert.equal(sibPerm.allowed, true);
  assert.equal(sibPerm.viaSwarm, true);
  assert.equal(sibPerm.nodeName, 'tun-ubun-3080');

  // Relayed control via Hub is allowed when both Hub and sibling are permitted
  const relayedAllowed = checkRequestControlPermission(
    cfg,
    { headers: { 'x-tunlink-origin-node': 'node-679f1574' } },
    { isLocal: false, peerNodeId: 'node-hub-1' }
  );
  assert.equal(relayedAllowed.allowed, true);

  // If Hub control is revoked, sibling relay is still blocked at the Hub check
  revokePeerControl(cfg, 'node-hub-1');
  const blockedAtHub = checkRequestControlPermission(
    cfg,
    { headers: { 'x-tunlink-origin-node': 'node-679f1574' } },
    { isLocal: false, peerNodeId: 'node-hub-1' }
  );
  assert.equal(blockedAtHub.allowed, false);
  assert.equal(blockedAtHub.reason, 'peer_not_allowed');

  // Re-grant Hub, revoke sibling -> sibling blocked while still listed in knownPeers
  grantPeerControl(cfg, { nodeId: 'node-hub-1', nodeName: 'tungstalker-ubuntu24', grantedBy: 'owner' });
  const revSib = revokePeerControl(cfg, 'node-679f1574');
  assert.equal(revSib.removed, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-679f1574'), false);
  const blockedAtOrigin = checkRequestControlPermission(
    cfg,
    { headers: { 'x-tunlink-origin-node': 'node-679f1574' } },
    { isLocal: false, peerNodeId: 'node-hub-1' }
  );
  assert.equal(blockedAtOrigin.allowed, false);
  assert.equal(blockedAtOrigin.reason, 'origin_not_allowed');
  const afterRevokePerm = listControlPermissions(cfg, []).find((p) => p.nodeId === 'node-679f1574');
  assert.ok(afterRevokePerm);
  assert.equal(afterRevokePerm.allowed, false);
});

test('Newly added Swarm siblings in knownPeers are listed and can be granted/revoked independently', () => {
  const cfg = makeMemberSwarmConfig();
  cfg.swarms['swarm-node-hub-1'].knownPeers = {
    'node-new-4': { nodeId: 'node-new-4', nodeName: 'New-Win-4', platform: 'win32', online: true },
    'node-new-5': { nodeId: 'node-new-5', nodeName: 'New-Mac-5', platform: 'darwin', online: false }
  };

  let perms = listControlPermissions(cfg, []);
  const m4 = perms.find((p) => p.nodeId === 'node-new-4');
  const m5 = perms.find((p) => p.nodeId === 'node-new-5');
  assert.equal(m4?.allowed, false);
  assert.equal(m4?.online, true);
  assert.equal(m5?.allowed, false);
  assert.equal(m5?.online, false);

  // Can grant without allowSwarmSibling once present in knownPeers
  const g4 = grantPeerControl(cfg, { nodeId: 'node-new-4', nodeName: 'New-Win-4', grantedBy: 'owner' });
  assert.equal(g4.ok, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-new-4'), true);
  assert.equal(isPeerControlAllowed(cfg, 'node-new-5'), false);

  perms = listControlPermissions(cfg, []);
  assert.equal(perms.find((p) => p.nodeId === 'node-new-4')?.allowed, true);
  assert.equal(perms.find((p) => p.nodeId === 'node-new-5')?.allowed, false);
});

test('Swarm sibling security: unpaired host, self ID, blocked peers are rejected and orphaned entries prune on Hub removal', () => {
  const unpaired = {
    nodeId: 'node-lonely',
    nodeName: 'Lonely',
    controlPin: '111-222',
    pairPassword: '111-222',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    trustedPeers: {},
    blockedPeers: []
  };
  assert.equal(canGrantPeerControl(unpaired, { nodeId: 'node-stranger', allowSwarmSibling: true }), false);
  const resUnpaired = grantPeerControl(unpaired, { nodeId: 'node-stranger', allowSwarmSibling: true });
  assert.equal(resUnpaired.ok, false);

  const cfg = makeMemberSwarmConfig();
  assert.equal(grantPeerControl(cfg, { nodeId: 'node-thinkpad-2', allowSwarmSibling: true }).ok, false);

  cfg.blockedPeers.push({ nodeId: 'node-bad-9', nodeName: 'Bad' });
  assert.equal(grantPeerControl(cfg, { nodeId: 'node-bad-9', allowSwarmSibling: true }).ok, false);

  // Grant sibling then remove Hub -> ensureControlAclConfig prunes orphaned sibling permission
  const g = grantPeerControl(cfg, {
    nodeId: 'node-679f1574',
    nodeName: 'tun-ubun-3080',
    viaHubNodeId: 'node-hub-1',
    swarmId: 'swarm-node-hub-1',
    allowSwarmSibling: true
  });
  assert.equal(g.ok, true);
  delete cfg.trustedPeers['node-hub-1'];
  delete cfg.swarms['swarm-node-hub-1'];

  const pruned = ensureControlAclConfig(cfg);
  assert.equal(pruned, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-679f1574'), false);
  assert.equal(cfg.controlAllowedPeers['node-679f1574'], undefined);
});

test('2-way paired Hub (no member swarm) syncs swarmMembers via syncSwarmKnownPeers, grants/revokes siblings, survives reload, and prunes on Hub removal', () => {
  const cfg = {
    nodeId: 'node-laptop-2',
    nodeName: 'Thinkpad',
    controlPin: '333-444',
    pairPassword: '333-444',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    trustedPeers: {
      'node-hub-main': {
        nodeId: 'node-hub-main',
        nodeName: 'Main-Hub',
        platform: 'linux',
        pairedAt: '2026-12-05T00:00:00.000Z'
      }
    },
    blockedPeers: []
  };
  ensureSwarmState(cfg);
  ensureControlAclConfig(cfg);

  // Sync swarmMembers from Hub (including a browser node that must be excluded)
  const synced = syncSwarmKnownPeers(cfg, 'node-hub-main', {
    swarmMembers: [
      { nodeId: 'node-laptop-2', nodeName: 'Thinkpad', platform: 'win32', online: true },
      { nodeId: 'node-hub-main', nodeName: 'Main-Hub', platform: 'linux', online: true },
      { nodeId: 'node-ubuntu-3080', nodeName: 'Tun Ubuntu-3080', platform: 'linux', online: true },
      { nodeId: 'br-web-1', nodeName: 'Chrome Browser', platform: 'web', deviceType: 'browser', online: true }
    ]
  });
  assert.equal(synced, true);
  assert.ok(cfg.trustedPeers['node-hub-main'].knownPeers['node-ubuntu-3080']);
  assert.equal(cfg.trustedPeers['node-hub-main'].knownPeers['br-web-1'], undefined);

  // Idempotent on second sync with identical data
  const syncedAgain = syncSwarmKnownPeers(cfg, 'node-hub-main', {
    swarmMembers: [
      { nodeId: 'node-ubuntu-3080', nodeName: 'Tun Ubuntu-3080', platform: 'linux', online: true },
      { nodeId: 'br-web-1', nodeName: 'Chrome Browser', platform: 'web', deviceType: 'browser', online: true }
    ]
  });
  assert.equal(syncedAgain, false);

  // Listed in listControlPermissions as viaSwarm sibling
  let perms = listControlPermissions(cfg, []);
  const sibBefore = perms.find((p) => p.nodeId === 'node-ubuntu-3080');
  assert.ok(sibBefore);
  assert.equal(sibBefore.allowed, false);
  assert.equal(sibBefore.viaSwarm, true);
  assert.equal(sibBefore.viaHubNodeId, 'node-hub-main');
  assert.equal(perms.find((p) => p.nodeId === 'br-web-1'), undefined);

  // Grant sibling permission without member swarm
  const g = grantPeerControl(cfg, {
    nodeId: 'node-ubuntu-3080',
    nodeName: 'Tun Ubuntu-3080',
    platform: 'linux',
    grantedBy: 'owner'
  });
  assert.equal(g.ok, true);
  assert.equal(g.entry.viaSwarm, true);
  assert.equal(g.entry.viaHubNodeId, 'node-hub-main');
  assert.equal(isPeerControlAllowed(cfg, 'node-ubuntu-3080'), true);

  // Survives ensureSwarmState + ensureControlAclConfig reload sequence
  assert.equal(ensureSwarmState(cfg), false);
  assert.equal(ensureControlAclConfig(cfg), false);
  assert.equal(isPeerControlAllowed(cfg, 'node-ubuntu-3080'), true);

  // Revoke keeps sibling in list with allowed=false
  const rev = revokePeerControl(cfg, 'node-ubuntu-3080');
  assert.equal(rev.removed, true);
  assert.equal(isPeerControlAllowed(cfg, 'node-ubuntu-3080'), false);
  perms = listControlPermissions(cfg, []);
  assert.equal(perms.find((p) => p.nodeId === 'node-ubuntu-3080')?.allowed, false);

  // Re-grant then remove Hub -> ensureControlAclConfig prunes orphaned entry
  assert.equal(grantPeerControl(cfg, { nodeId: 'node-ubuntu-3080', grantedBy: 'owner' }).ok, true);
  delete cfg.trustedPeers['node-hub-main'];
  ensureSwarmState(cfg);
  assert.equal(ensureControlAclConfig(cfg), true);
  assert.equal(isPeerControlAllowed(cfg, 'node-ubuntu-3080'), false);
  assert.equal(cfg.controlAllowedPeers['node-ubuntu-3080'], undefined);
});

test('reconcileDuplicatePeerByHardware migrates peer.knownPeers entries when merging hardware duplicates', () => {
  const cfg = {
    nodeId: 'node-self',
    trustedPeers: {
      'node-hub-1': {
        nodeId: 'node-hub-1',
        nodeName: 'Hub',
        platform: 'linux',
        knownPeers: {
          'node-old-3080': {
            nodeId: 'node-old-3080',
            nodeName: 'Tun Ubuntu-3080',
            platform: 'linux',
            online: true
          }
        }
      },
      'node-old-3080': {
        nodeId: 'node-old-3080',
        nodeName: 'Tun Ubuntu-3080',
        platform: 'linux',
        machineId: 'hw-3080-uuid',
        macAddresses: ['aa:bb:cc:dd:ee:01']
      },
      'node-new-3080': {
        nodeId: 'node-new-3080',
        nodeName: 'Tun Ubuntu-3080',
        platform: 'linux',
        machineId: 'hw-3080-uuid',
        macAddresses: ['aa:bb:cc:dd:ee:01']
      }
    },
    controlAllowedPeers: {
      'node-old-3080': { nodeId: 'node-old-3080', nodeName: 'Tun Ubuntu-3080', viaSwarm: true, viaHubNodeId: 'node-hub-1' }
    },
    swarms: {},
    nodeSlots: {}
  };

  const res = reconcileDuplicatePeerByHardware(cfg, 'node-new-3080', {
    machineId: 'hw-3080-uuid',
    macAddresses: ['aa:bb:cc:dd:ee:01'],
    platform: 'linux'
  });
  assert.equal(res.merged, true);
  assert.equal(cfg.trustedPeers['node-hub-1'].knownPeers['node-old-3080'], undefined);
  assert.equal(cfg.trustedPeers['node-hub-1'].knownPeers['node-new-3080']?.nodeId, 'node-new-3080');
  assert.equal(cfg.controlAllowedPeers['node-new-3080']?.nodeId, 'node-new-3080');
});

test('Structural wiring: config load order, peer-portal PIN grant, and frontend local auto-update fallback', () => {
  const ROOT_DIR = path.resolve(import.meta.dirname, '..');
  const configMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'config.mjs'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const discoveryMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'discovery.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  const swarmIdx = configMjs.indexOf('ensureSwarmState(parsed)');
  const aclIdx = configMjs.indexOf('ensureControlAclConfig(parsed)');
  assert.ok(swarmIdx !== -1 && aclIdx !== -1 && swarmIdx < aclIdx, 'ensureSwarmState must run before ensureControlAclConfig in src/config.mjs');

  assert.match(serverMjs, /req\.method === 'POST' && currentPath === '\/api\/control-acl\/grant'/);
  assert.match(serverMjs, /buildOwnSwarmMembersForPeer/);

  const localProfSlice = serverMjs.slice(serverMjs.indexOf('async function getLocalProfile()'), serverMjs.indexOf('const agentTunnel = new AgentTunnelManager'));
  assert.match(localProfSlice, /version:\s*APP_VERSION/);
  assert.match(discoveryMjs, /version:\s*prof\.version\s*\|\|\s*peer\.version/);

  assert.match(appJs, /function buildLegacyNonGitRepairNodeScript\(/);
  assert.match(appJs, /async function repairAndUpdateLegacyNonGitLocalAgent\(/);
  assert.match(appJs, /async function updateLocalAgentWithAutoRepair\(/);
  assert.match(appJs, /function updateVersionBadgeDisplay\(/);
  assert.match(appJs, /window\.updateLocalViewerMachineNow\s*=\s*async/);
  assert.match(appJs, /async function grantControlOnLocalBaseWithAutoUpdate\(/);
  const grantAutoSlice = appJs.slice(appJs.indexOf('async function grantControlOnLocalBaseWithAutoUpdate('), appJs.indexOf('window.updateLocalViewerMachineNow = async'));
  assert.ok(grantAutoSlice.length > 0, 'grantAutoSlice must be non-empty');
  assert.match(grantAutoSlice, /updateLocalAgentWithAutoRepair\(/);
  const checkUpdateSlice = appJs.slice(appJs.indexOf("document.getElementById('btn-check-update').addEventListener("), appJs.indexOf('async function setAutoUpdateEnabled('));
  assert.ok(checkUpdateSlice.length > 0, 'checkUpdateSlice must be non-empty');
  assert.match(checkUpdateSlice, /updateLocalAgentWithAutoRepair\(/);
  const postGrantSlice = appJs.slice(appJs.indexOf('async function postGrantControlAcl('), appJs.indexOf('window.grantControlAccess ='));
  assert.match(postGrantSlice, /grantControlOnLocalBaseWithAutoUpdate\(/);
  const grantHubSlice = appJs.slice(appJs.indexOf('window.grantHubControlOnLocalAgent ='), appJs.indexOf('window.revokeHubControlOnLocalAgent ='));
  assert.match(grantHubSlice, /grantControlOnLocalBaseWithAutoUpdate\(/);

  // Verify buildLegacyNonGitRepairNodeScript only emits pure ASCII and valid JS syntax so btoa() & node -e work cleanly
  const repairFnSlice = appJs.slice(appJs.indexOf('function buildLegacyNonGitRepairNodeScript('), appJs.indexOf('async function repairAndUpdateLegacyNonGitLocalAgent('));
  assert.equal(/[^\x00-\x7F]/.test(repairFnSlice), false, 'buildLegacyNonGitRepairNodeScript must stay pure ASCII for btoa()');
  const generatedScript = new Function(`${repairFnSlice}\nreturn buildLegacyNonGitRepairNodeScript("node-test");`)();
  assert.equal(/[^\x00-\x7F]/.test(generatedScript), false, 'generated repair script must be pure ASCII');
  assert.doesNotThrow(() => new Function(generatedScript), 'generated repair script must have valid JS syntax');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const appVerMatch = serverMjs.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
  assert.ok(appVerMatch, 'APP_VERSION literal must exist in src/server.mjs');
  assert.equal(appVerMatch[1], pkg.version, 'src/server.mjs APP_VERSION must match package.json version');
  assert.match(indexHtml, new RegExp(`<span id="login-version"[^>]*>v${pkg.version.replace(/\./g, '\\.')}</span>`));
  assert.match(indexHtml, new RegExp(`<span id="badge-version"[^>]*>v${pkg.version.replace(/\./g, '\\.')}</span>`));
});

test('ACL lookups reject Object.prototype keys (__proto__, constructor, prototype, toString, valueOf)', () => {
  const cfg = makeMemberSwarmConfig();
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal(isPeerControlAllowed(cfg, key), false, `isPeerControlAllowed must reject ${key}`);
    assert.equal(canGrantPeerControl(cfg, { nodeId: key, allowSwarmSibling: true }), false, `canGrantPeerControl must reject ${key}`);
  }
});

