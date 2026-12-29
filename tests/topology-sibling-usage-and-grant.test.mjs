import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  sanitizeSwarmMemberSnapshot,
  normalizeKnownPeerRecord,
  hydrateHubSiblingNode
} from '../src/topology-sync.mjs';
import { grantPeerControl, listControlPermissions } from '../src/control-acl.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('topology-sync preserves telemetry, disk, ram used, uptime & sanitized detected_engines across hub siblings', () => {
  const live = {
    nodeId: 'mac-demo-9',
    nodeName: 'Demo-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    ram: { totalGb: 32, usedGb: 14.5, freeGb: 17.5 },
    gpu: { name: 'Apple M6', vramGb: 0 },
    uptimeSec: 7200,
    telemetry: {
      cpuPercent: 28,
      cpuTempC: 54,
      cpuCores: 12,
      ramUsedGb: 14.5,
      ramTotalGb: 32,
      ramPercent: 45,
      uptimeSec: 7200,
      disk: {
        primary: { mount: '/', freeGb: 210.4, totalGb: 460.4, usedGb: 250, usedPercent: 54 },
        drives: [{ mount: '/', freeGb: 210.4, totalGb: 460.4, usedGb: 250, usedPercent: 54 }],
        totalFreeGb: 210.4,
        totalGb: 460.4
      }
    },
    detected_engines: [{
      type: 'splash',
      installed: true,
      running: true,
      managed_by_tunlink: false,
      port: 8000,
      base_url: 'http://100.64.10.20:8000/v1',
      api_format: 'openai',
      apiKey: 'must-strip-secret',
      installed_models: ['Qwen4-35B-A3B'],
      active_models: ['Qwen4-35B-A3B'],
      max_concurrency: 4
    }]
  };

  const snap = sanitizeSwarmMemberSnapshot(live, { nodeId: 'mac-demo-9' }, 9);
  assert.ok(!JSON.stringify(snap).includes('must-strip-secret'));
  const norm = normalizeKnownPeerRecord(snap, 'mac-demo-9');
  const hydrated = hydrateHubSiblingNode('mac-demo-9', norm, {
    activeSwarmId: 'swarm-hub',
    hubNodeId: 'hub-1',
    hubName: 'Hub',
    hubOnline: true,
    slot: 9
  });

  assert.equal(hydrated.telemetry.cpuPercent, 28);
  assert.equal(hydrated.telemetry.ramUsedGb, 14.5);
  assert.equal(hydrated.telemetry.ramPercent, 45);
  assert.equal(hydrated.telemetry.disk.primary.freeGb, 210.4);
  assert.equal(hydrated.ram.usedGb, 14.5);
  assert.equal(hydrated.uptimeSec, 7200);
  assert.equal(hydrated.detected_engines.length, 1);
  assert.equal(hydrated.detected_engines[0].type, 'splash');
  assert.equal(hydrated.detected_engines[0].max_concurrency, 4);
  assert.ok(!JSON.stringify(hydrated).includes('must-strip-secret'));
});

test('listControlPermissions includes granted viaHub macOS sibling when siblings are passed', () => {
  const cfg = {
    nodeId: 'ubuntu-1',
    controlAllowedPeers: {},
    trustedPeers: {
      'hub-1': { nodeId: 'hub-1', nodeName: 'Hub', swarmIds: ['swarm-hub-1'] }
    },
    swarms: {
      'swarm-hub-1': {
        swarmId: 'swarm-hub-1',
        role: 'member',
        hubNodeId: 'hub-1',
        knownPeers: {
          'mac-demo-9': { nodeId: 'mac-demo-9', nodeName: 'Demo-Mac-Mini.local', platform: 'darwin', online: true }
        }
      }
    }
  };
  const grant = grantPeerControl(cfg, {
    nodeId: 'mac-demo-9',
    nodeName: 'Demo-Mac-Mini.local',
    platform: 'darwin',
    viaHubNodeId: 'hub-1',
    swarmId: 'swarm-hub-1',
    allowSwarmSibling: true,
    grantedBy: 'owner'
  });
  assert.equal(grant.ok, true);

  const hydratedSib = hydrateHubSiblingNode('mac-demo-9', cfg.swarms['swarm-hub-1'].knownPeers['mac-demo-9'], {
    activeSwarmId: 'swarm-hub-1',
    hubNodeId: 'hub-1',
    hubName: 'Hub',
    hubOnline: true
  });
  const perms = listControlPermissions(cfg, [{ nodeId: 'hub-1', nodeName: 'Hub' }, hydratedSib]);
  const macPerm = perms.find((p) => p.nodeId === 'mac-demo-9');
  assert.ok(macPerm);
  assert.equal(macPerm.allowed, true);
});

test('Live Topology no longer truncates at 8 machines and sorts online machines first', () => {
  const topoSrc = fs.readFileSync(path.join(ROOT_DIR, 'public/topology-flow.js'), 'utf8');
  assert.ok(!topoSrc.includes('rawNodes.slice(0, 8)'));
  assert.match(topoSrc, /sortedMachineNodes\.slice\(0,\s*32\)/);
  assert.match(topoSrc, /if \(aOnline !== bOnline\) return bOnline - aOnline;/);
});

test('topology-sync preserves cpu model/cores and app.js hides GPU fan panel on fanless macOS', () => {
  const snap = sanitizeSwarmMemberSnapshot({
    nodeId: 'mac-m6-demo',
    nodeName: 'Demo-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    cpu: { model: 'Apple M6', cores: 12 },
    ram: { totalGb: 32, usedGb: 12.4 },
    gpu: { name: 'Apple M6', vramGb: 24, unifiedMemory: true }
  }, { nodeId: 'mac-m6-demo' });
  const norm = normalizeKnownPeerRecord(snap, 'mac-m6-demo');
  const hyd = hydrateHubSiblingNode('mac-m6-demo', norm, { hubNodeId: 'hub-1', hubOnline: true });
  assert.deepEqual(hyd.cpu, { model: 'Apple M6', cores: 12 });
  assert.equal(hyd.gpu.vramGb, 24);

  const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  assert.match(appSrc, /targetPlat === 'darwin' \|\| targetPlat === 'android'/);
  assert.match(appSrc, /d\.fanless \|\| d\.unsupported \|\| d\.supported === false/);
});
