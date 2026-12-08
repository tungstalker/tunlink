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
  revokePeerControl,
  rotateControlPin,
  verifyControlPinAndGrant,
  listControlPermissions,
  isControlProtectedPeerPath,
  normalizeOrigin,
  isTrustedPortalOriginValue
} from '../src/control-acl.mjs';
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
