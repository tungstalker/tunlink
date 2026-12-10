import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const {
  computePhysicalHostId,
  areMultiBootSiblingNodes,
  annotateMultiBootSiblings,
  findDuplicateHardwarePeerId
} = await import('../src/machine-identity.mjs');
const { syncNodeSlots, resolveClientSlotHint } = await import('../src/slots.mjs');

test('computePhysicalHostId, areMultiBootSiblingNodes & annotateMultiBootSiblings detect Ubuntu + Win #1/#2/#3 without merging nodeIds', () => {
  const phys1 = computePhysicalHostId(['08:BF:B8:84:3E:0A', 'AA-BB-CC-11-22-33']);
  const phys2 = computePhysicalHostId(['aa:bb:cc:11:22:33', '08:bf:b8:84:3e:0a']);
  assert.match(phys1, /^phys-[0-9a-f]{16}$/);
  assert.equal(phys1, phys2);
  assert.equal(computePhysicalHostId([]), '');

  const nodes = [
    { nodeId: 'node-hub', nodeName: 'tungstalker-ubuntu24', platform: 'linux', online: true, slot: 1, lanIp: '192.168.34.191', macAddresses: ['98:29:a6:38:1f:b4'] },
    { nodeId: 'node-win1', nodeName: 'Tung-PC', platform: 'win32', online: false, slot: 2, lanIp: '192.168.34.161', macAddresses: ['08:bf:b8:84:3e:0a'] },
    { nodeId: 'node-ubun', nodeName: 'tun-ubun-3080', platform: 'linux', online: true, slot: 3, lanIp: '192.168.34.161', macAddresses: ['08:bf:b8:84:3e:0a'] },
    { nodeId: 'node-win2', nodeName: 'Tung-Win2', platform: 'win32', online: false, slot: 5, lanIp: '192.168.34.161', macAddresses: ['08:bf:b8:84:3e:0a'] },
    { nodeId: 'node-win3', nodeName: 'Tung-Win3', platform: 'win32', online: false, slot: 7, lanIp: '192.168.34.161', macAddresses: ['08:bf:b8:84:3e:0a'] },
    { nodeId: 'node-mob', nodeName: 'Phone', platform: 'android', deviceType: 'mobile', online: true, slot: 6, lanIp: '192.168.1.5' }
  ];

  annotateMultiBootSiblings(nodes);
  assert.equal(nodes[0].multiBootSiblings.length, 0);

  const win1 = nodes.find((n) => n.nodeId === 'node-win1');
  const ubun = nodes.find((n) => n.nodeId === 'node-ubun');
  assert.equal(win1.multiBootSiblings.length, 3);
  assert.equal(win1.activeMultiBootSibling?.nodeId, 'node-ubun');
  assert.equal(ubun.multiBootSiblings.length, 3);
  assert.equal(ubun.activeMultiBootSibling, null);
  assert.equal(areMultiBootSiblingNodes(nodes[0], ubun), false);
  assert.equal(areMultiBootSiblingNodes(win1, ubun), true);
  assert.equal(areMultiBootSiblingNodes(win1, nodes[5]), false);
});

test('findDuplicateHardwarePeerId keeps multi-boot OS installs separate by distinct machineId or distinct legacy nodeName', () => {
  const cfg = {
    nodeId: 'node-hub',
    trustedPeers: {
      'node-win1': {
        nodeId: 'node-win1',
        nodeName: 'Tung-PC',
        platform: 'win32',
        machineId: 'hw-win1111111111111',
        macAddresses: ['08:bf:b8:84:3e:0a']
      }
    }
  };

  // Different Windows install on same physical PC -> MUST NOT merge
  const secondWin = findDuplicateHardwarePeerId(cfg, {
    nodeId: 'node-win2',
    nodeName: 'Tung-Win2',
    platform: 'win32',
    machineId: 'hw-win2222222222222',
    macAddresses: ['08:bf:b8:84:3e:0a']
  });
  assert.equal(secondWin, null);

  // Legacy mode (incoming missing machineId) with distinct computer name -> MUST NOT merge
  const legacyDifferentName = findDuplicateHardwarePeerId(cfg, {
    nodeId: 'node-win3',
    nodeName: 'Tung-Win3',
    platform: 'win32',
    macAddresses: ['08:bf:b8:84:3e:0a']
  });
  assert.equal(legacyDifferentName, null);
});

test('resolveClientSlotHint handles multi-boot IP collision safely without redirecting to offline sibling', () => {
  const cfg = {
    nodeId: 'node-hub',
    nodeName: 'tungstalker-ubuntu24',
    nodeSlots: { '1': 'node-hub', '2': 'node-win1', '3': 'node-ubun', '5': 'node-win2' },
    trustedPeers: {
      'node-win1': {
        nodeId: 'node-win1',
        nodeName: 'Tung-PC',
        platform: 'win32',
        lanIp: '192.168.34.161',
        pairedAt: '2026-12-01T00:00:00.000Z'
      },
      'node-ubun': {
        nodeId: 'node-ubun',
        nodeName: 'tun-ubun-3080',
        platform: 'linux',
        lanIp: '192.168.34.161',
        pairedAt: '2026-12-02T00:00:00.000Z'
      },
      'node-win2': {
        nodeId: 'node-win2',
        nodeName: 'Tung-Win2',
        platform: 'win32',
        lanIp: '192.168.34.161',
        pairedAt: '2026-12-03T00:00:00.000Z'
      }
    }
  };
  syncNodeSlots(cfg, null);

  // Scenario A: Ubuntu /3 is online, Windows /2 & /5 are offline
  const liveUbun = [
    { nodeId: 'node-win1', online: false },
    { nodeId: 'node-ubun', online: true },
    { nodeId: 'node-win2', online: false }
  ];
  const linuxHint = resolveClientSlotHint({
    config: cfg,
    trustedNodes: liveUbun,
    clientIp: '192.168.34.161',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    secChUaPlatform: '"Linux"',
    isLocal: false,
    localPlatform: 'linux'
  });
  assert.ok(linuxHint);
  assert.equal(linuxHint.slot, 3);
  assert.equal(linuxHint.nodeId, 'node-ubun');

  // Scenario B: Windows #2 (/5) is online, Windows #1 (/2) & Ubuntu (/3) are offline
  const liveWin2 = [
    { nodeId: 'node-win1', online: false },
    { nodeId: 'node-ubun', online: false },
    { nodeId: 'node-win2', online: true }
  ];
  const winLanHint = resolveClientSlotHint({
    config: cfg,
    trustedNodes: liveWin2,
    clientIp: '192.168.34.161',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
    secChUaPlatform: '"Windows"',
    isLocal: false,
    localPlatform: 'linux'
  });
  assert.ok(winLanHint);
  assert.equal(winLanHint.slot, 5);
  assert.equal(winLanHint.nodeId, 'node-win2');

  // Over Cloudflare WAN IP with Win #1 offline & Win #2 online -> chooses online /5, never offline /2
  const winWanHint = resolveClientSlotHint({
    config: cfg,
    trustedNodes: liveWin2,
    clientIp: '203.0.113.50',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
    secChUaPlatform: '"Windows"',
    isLocal: false,
    localPlatform: 'linux'
  });
  assert.ok(winWanHint);
  assert.equal(winWanHint.slot, 5);
  assert.equal(winWanHint.reason, 'unique-desktop-os');

  // When only offline peer matches -> returns null instead of redirecting to offline slot
  const offlineOnly = resolveClientSlotHint({
    config: cfg,
    trustedNodes: [
      { nodeId: 'node-win1', online: false },
      { nodeId: 'node-ubun', online: false },
      { nodeId: 'node-win2', online: false }
    ],
    clientIp: '192.168.34.161',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    secChUaPlatform: '"Linux"',
    isLocal: false,
    localPlatform: 'linux'
  });
  assert.equal(offlineOnly, null);
});

test('public/app.js prioritizes probeLocalTunLinkAgent before peer-ip and wires Multi-Boot auto-heal & toast throttle', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  assert.match(appJs, /tryAutoHealMultiBootSlot/);
  assert.match(appJs, /showThrottledOfflineSlotToast/);
  assert.match(appJs, /areMultiBootSiblingsClient/);

  const fnStart = appJs.indexOf('async function maybeAutoRedirectSecondaryMachine');
  const fnEnd = appJs.indexOf('function safeReloadAfterUpdate', fnStart);
  const fnBody = appJs.slice(fnStart, fnEnd);
  const selfSecondaryIdx = fnBody.indexOf("detectedReason === 'self-secondary-slot'");
  const localProbeIdx = fnBody.indexOf('probeLocalTunLinkAgent(');
  const peerIpFallbackIdx = fnBody.indexOf('if (sess?.detectedSlot && sess.detectedSlot > 1)');
  assert.ok(selfSecondaryIdx > 0 && localProbeIdx > selfSecondaryIdx && peerIpFallbackIdx > localProbeIdx);
});
