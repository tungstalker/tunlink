import test from 'node:test';
import assert from 'node:assert/strict';
import {
  syncNodeSlots,
  assignNodeSlot,
  adoptCanonicalNodeSlots,
  resolveClientSlotHint,
  findSameIpTunnelDesktopNodes,
  getIpv6Prefix64,
  isSameClientNetworkIp,
  isAllowedGatewayApiPath,
  isAllowedPortalSlotApiPath,
  isPrivateOrTailscaleIp
} from '../src/slots.mjs';

function makeHubConfig() {
  return {
    nodeId: 'node-win-hub',
    nodeName: 'Tung-PC',
    nodeSlots: {},
    trustedPeers: {
      'node-ubuntu-2': {
        nodeId: 'node-ubuntu-2',
        nodeName: 'tungstalker-ubuntu24',
        platform: 'linux',
        lanIp: '192.168.34.191',
        tailscaleIp: '100.88.12.2',
        pairedAt: '2026-12-02T14:52:53.401Z'
      },
      'node-mac-3': {
        nodeId: 'node-mac-3',
        nodeName: 'MacBook-Pro',
        platform: 'darwin',
        lanIp: '192.168.34.205',
        pairedAt: '2026-12-03T01:10:00.000Z'
      },
      'node-android-4': {
        nodeId: 'node-android-4',
        nodeName: 'Pixel-Phone',
        platform: 'android',
        deviceType: 'mobile',
        lanIp: '192.168.34.210',
        pairedAt: '2026-12-03T02:00:00.000Z'
      }
    }
  };
}

test('syncNodeSlots assigns /1 to Hub and /2, /3, /4 deterministically to peers', () => {
  const cfg = makeHubConfig();
  const { slotToNode, nodeToSlot } = syncNodeSlots(cfg, null);
  assert.equal(slotToNode['1'], 'node-win-hub');
  assert.equal(slotToNode['2'], 'node-ubuntu-2');
  assert.equal(slotToNode['3'], 'node-mac-3');
  assert.equal(slotToNode['4'], 'node-android-4');
  assert.equal(nodeToSlot['node-ubuntu-2'], 2);
  assert.equal(nodeToSlot['node-mac-3'], 3);
});

test('adoptCanonicalNodeSlots syncs Hub /1 /2 /3 numbering onto secondary Ubuntu machine', () => {
  const ubuntuCfg = {
    nodeId: 'node-ubuntu-2',
    nodeName: 'tungstalker-ubuntu24',
    nodeSlots: { '1': 'node-ubuntu-2', '2': 'node-win-hub' },
    trustedPeers: {
      'node-win-hub': { nodeId: 'node-win-hub', nodeName: 'Tung-PC', platform: 'win32' },
      'node-mac-3': { nodeId: 'node-mac-3', nodeName: 'MacBook-Pro', platform: 'darwin' }
    }
  };

  const hubSlots = { '1': 'node-win-hub', '2': 'node-ubuntu-2', '3': 'node-mac-3' };
  const res = adoptCanonicalNodeSlots(ubuntuCfg, hubSlots, 1700000000000, null);
  assert.equal(res.changed, true);
  assert.equal(res.nodeToSlot['node-win-hub'], 1);
  assert.equal(res.nodeToSlot['node-ubuntu-2'], 2);
  assert.equal(res.nodeToSlot['node-mac-3'], 3);

  // Secondary Ubuntu visiting its own localhost (/) now resolves to /2!
  const localHint = resolveClientSlotHint({
    config: ubuntuCfg,
    isLocal: true,
    localPlatform: 'linux'
  });
  assert.ok(localHint);
  assert.equal(localHint.slot, 2);
  assert.equal(localHint.nodeId, 'node-ubuntu-2');
  assert.equal(localHint.reason, 'self-secondary-slot');
  assert.equal(localHint.confident, true);
});

test('resolveClientSlotHint redirects LAN & Tailscale secondary machines to /2 or /3 by ID order', () => {
  const cfg = makeHubConfig();
  syncNodeSlots(cfg, null);

  // Hub localhost stays on /
  assert.equal(
    resolveClientSlotHint({ config: cfg, isLocal: true, localPlatform: 'win32' }),
    null
  );

  // Ubuntu via LAN IP -> /2 (confident)
  const lanUbuntu = resolveClientSlotHint({
    config: cfg,
    clientIp: '192.168.34.191',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.ok(lanUbuntu);
  assert.equal(lanUbuntu.slot, 2);
  assert.equal(lanUbuntu.nodeId, 'node-ubuntu-2');
  assert.equal(lanUbuntu.reason, 'peer-ip');
  assert.equal(lanUbuntu.confident, true);

  // Ubuntu via Tailscale IP -> /2 (confident)
  const tsUbuntu = resolveClientSlotHint({
    config: cfg,
    clientIp: '100.88.12.2',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.equal(tsUbuntu?.slot, 2);
  assert.equal(tsUbuntu?.confident, true);

  // MacBook via LAN IP -> /3 (confident)
  const lanMac = resolveClientSlotHint({
    config: cfg,
    clientIp: '192.168.34.205',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.equal(lanMac?.slot, 3);
  assert.equal(lanMac?.nodeId, 'node-mac-3');

  // After swapping Ubuntu to slot /3, redirect dynamically follows /3!
  assignNodeSlot(cfg, null, { slot: 3, nodeId: 'node-ubuntu-2' });
  const movedUbuntu = resolveClientSlotHint({
    config: cfg,
    clientIp: '192.168.34.191',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.equal(movedUbuntu?.slot, 3);
  assert.equal(movedUbuntu?.nodeId, 'node-ubuntu-2');
});

test('resolveClientSlotHint handles Cloudflare Tunnel WAN IP safely without hijacking phones or ambiguous multi-Linux peers', () => {
  const cfg = makeHubConfig();
  syncNodeSlots(cfg, null);

  // Android phone on LAN is NOT hijacked to its own mobile agent slot
  const androidLan = resolveClientSlotHint({
    config: cfg,
    clientIp: '192.168.34.210',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.equal(androidLan, null);

  // Single Linux desktop peer over Cloudflare WAN IP -> non-confident fallback hint /2
  const cfUbuntu = resolveClientSlotHint({
    config: cfg,
    clientIp: '203.0.113.50',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    secChUaPlatform: '"Linux"',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.ok(cfUbuntu);
  assert.equal(cfUbuntu.slot, 2);
  assert.equal(cfUbuntu.reason, 'unique-desktop-os');
  assert.equal(cfUbuntu.confident, false);

  // Add a SECOND Linux peer -> OS fallback refuses to guess (defers to exact localhost nodeId probe!)
  cfg.trustedPeers['node-ubuntu-5'] = {
    nodeId: 'node-ubuntu-5',
    nodeName: 'ubuntu-server-2',
    platform: 'linux',
    lanIp: '192.168.34.199',
    pairedAt: '2026-12-03T05:00:00.000Z'
  };
  syncNodeSlots(cfg, null);
  const ambiguousLinux = resolveClientSlotHint({
    config: cfg,
    clientIp: '203.0.113.50',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    secChUaPlatform: '"Linux"',
    isLocal: false,
    localPlatform: 'win32'
  });
  assert.equal(ambiguousLinux, null);
});

test('isAllowedPortalSlotApiPath permits per-machine settings and blocks sensitive auth endpoints', () => {
  assert.equal(isAllowedPortalSlotApiPath('/api/node/settings-snapshot'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/config'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/storage/retention'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/watchdog/settings'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/projects/my-proj'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/integrations/rustdesk'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/integrations/crossdesk'), true);

  // Strictly blocked from peer-portal proxy
  assert.equal(isAllowedPortalSlotApiPath('/api/auth/localhost-reset/request'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/auth/change-password'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/auth/devices'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/slots/assign'), false);
  assert.equal(isAllowedGatewayApiPath('/api/config'), false);

  // IP classification sanity
  assert.equal(isPrivateOrTailscaleIp('192.168.34.191'), true);
  assert.equal(isPrivateOrTailscaleIp('100.88.12.2'), true);
  assert.equal(isPrivateOrTailscaleIp('127.0.0.1'), false);
  assert.equal(isPrivateOrTailscaleIp('203.0.113.50'), false);
});

test('findSameIpTunnelDesktopNodes and resolveClientSlotHint detect same-OS peers via live Agent Tunnel IP (confident:false)', () => {
  const cfg = {
    nodeId: 'node-hub-linux',
    nodeName: 'Hub-Ubuntu',
    nodeSlots: {},
    trustedPeers: {
      'node-thinkpad': {
        nodeId: 'node-thinkpad',
        nodeName: 'ThinkPad-X1',
        platform: 'linux',
        deviceType: 'desktop',
        pairedAt: '2026-12-08T17:56:33.000Z'
      },
      'node-phone': {
        nodeId: 'node-phone',
        nodeName: 'Pixel-Phone',
        platform: 'android',
        deviceType: 'mobile',
        pairedAt: '2026-12-08T18:00:00.000Z'
      }
    }
  };
  syncNodeSlots(cfg, null);

  const sessions = [
    { nodeId: 'node-thinkpad', remoteIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c' },
    { nodeId: 'node-phone', remoteIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c' }
  ];
  const linuxUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  const androidUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36';

  // Same-OS Linux Hub + Linux ThinkPad over IPv6 WAN matches live tunnel IP (confident: false)
  const matches = findSameIpTunnelDesktopNodes({
    config: cfg,
    agentTunnelSessions: sessions,
    clientIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c',
    userAgent: linuxUa
  });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].nodeId, 'node-thinkpad');

  const hint = resolveClientSlotHint({
    config: cfg,
    agentTunnelSessions: sessions,
    clientIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c',
    userAgent: linuxUa,
    localPlatform: 'linux'
  });
  assert.ok(hint);
  assert.equal(hint.nodeId, 'node-thinkpad');
  assert.equal(hint.reason, 'tunnel-ip');
  assert.equal(hint.confident, false);

  // Mobile UA is strictly excluded
  assert.deepEqual(
    findSameIpTunnelDesktopNodes({
      config: cfg,
      agentTunnelSessions: sessions,
      clientIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c',
      userAgent: androidUa
    }),
    []
  );

  // Multi-Linux peers behind same NAT IP: resolveClientSlotHint returns null,
  // while findSameIpTunnelDesktopNodes returns both IDs for desktop UI suppression.
  cfg.trustedPeers['node-linux-2'] = {
    nodeId: 'node-linux-2',
    nodeName: 'Ubuntu-2',
    platform: 'linux',
    deviceType: 'desktop',
    pairedAt: '2026-12-08T19:00:00.000Z'
  };
  syncNodeSlots(cfg, null);
  const twoSessions = [
    ...sessions,
    { nodeId: 'node-linux-2', remoteIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c' }
  ];
  const multiMatches = findSameIpTunnelDesktopNodes({
    config: cfg,
    agentTunnelSessions: twoSessions,
    clientIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c',
    userAgent: linuxUa
  });
  assert.deepEqual(
    multiMatches.map((m) => m.nodeId).sort(),
    ['node-linux-2', 'node-thinkpad']
  );
  assert.equal(
    resolveClientSlotHint({
      config: cfg,
      agentTunnelSessions: twoSessions,
      clientIp: '2402:800:63b6:c1ce:f9f2:24e3:9351:169c',
      userAgent: linuxUa,
      localPlatform: 'linux'
    }),
    null
  );

  // Loopback clientIp never matches tunnel sessions
  assert.deepEqual(
    findSameIpTunnelDesktopNodes({
      config: cfg,
      agentTunnelSessions: [{ nodeId: 'node-thinkpad', remoteIp: '127.0.0.1' }],
      clientIp: '127.0.0.1',
      userAgent: linuxUa
    }),
    []
  );
});

test('getIpv6Prefix64 and isSameClientNetworkIp match same /64 IPv6 privacy addresses and reject other subnets', () => {
  assert.equal(getIpv6Prefix64('2402:800:63b6:c1ce:e077:9b46:24a7:d164'), '2402:0800:63b6:c1ce');
  assert.equal(getIpv6Prefix64('2402:800:63b6:c1ce::1'), '2402:0800:63b6:c1ce');
  assert.equal(getIpv6Prefix64('fe80::1'), '');
  assert.equal(getIpv6Prefix64('::1'), '');
  assert.equal(getIpv6Prefix64('171.247.168.117'), '');

  assert.equal(
    isSameClientNetworkIp('2402:800:63b6:c1ce:e077:9b46:24a7:d164', '2402:800:63b6:c1ce:f70c:d448:dcec:cf67'),
    true
  );
  assert.equal(
    isSameClientNetworkIp('2402:800:63b6:c1ce:e077:9b46:24a7:d164', '2402:800:63b6:c1cf:f70c:d448:dcec:cf67'),
    false
  );
  assert.equal(isSameClientNetworkIp('171.247.168.117', '171.247.168.117'), true);
  assert.equal(isSameClientNetworkIp('171.247.168.117', '171.247.168.118'), false);
  assert.equal(isSameClientNetworkIp('127.0.0.1', '127.0.0.1'), false);
});

test('findSameIpTunnelDesktopNodes matches IPv6 /64 peers and HTTP-observed peerRemoteIps', () => {
  const cfg = {
    nodeId: 'node-hub-linux',
    nodeName: 'Hub-Ubuntu',
    nodeSlots: {},
    trustedPeers: {
      'node-x1': {
        nodeId: 'node-x1',
        nodeName: 'ThinkPad-X1',
        platform: 'linux',
        deviceType: 'desktop',
        pairedAt: '2026-12-28T17:56:33.000Z'
      }
    }
  };
  syncNodeSlots(cfg, null);
  const linuxUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

  // Live WS tunnel on temporary IPv6 address matches browser on stable IPv6 in same /64
  const wsMatches = findSameIpTunnelDesktopNodes({
    config: cfg,
    agentTunnelSessions: [{ nodeId: 'node-x1', remoteIp: '2402:800:63b6:c1ce:e077:9b46:24a7:d164' }],
    clientIp: '2402:800:63b6:c1ce:f70c:d448:dcec:cf67',
    userAgent: linuxUa
  });
  assert.equal(wsMatches.length, 1);
  assert.equal(wsMatches[0].nodeId, 'node-x1');

  // Observed HTTP remote IPs match IPv4 browser even when WS session is on IPv6 (or absent)
  const obsMatches = findSameIpTunnelDesktopNodes({
    config: cfg,
    trustedNodes: [{ nodeId: 'node-x1', online: true, platform: 'linux', deviceType: 'desktop' }],
    agentTunnelSessions: [],
    peerRemoteIps: { 'node-x1': ['171.247.168.117', '2402:800:63b6:c1ce:e077:9b46:24a7:d164'] },
    clientIp: '171.247.168.117',
    userAgent: linuxUa
  });
  assert.equal(obsMatches.length, 1);
  assert.equal(obsMatches[0].nodeId, 'node-x1');

  // Different IPv6 /64 does NOT match
  assert.deepEqual(
    findSameIpTunnelDesktopNodes({
      config: cfg,
      agentTunnelSessions: [{ nodeId: 'node-x1', remoteIp: '2402:800:63b6:c1ce:e077:9b46:24a7:d164' }],
      clientIp: '2402:800:9999:0001::5',
      userAgent: linuxUa
    }),
    []
  );
});
