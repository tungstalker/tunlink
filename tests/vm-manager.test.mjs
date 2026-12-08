import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateVmName,
  validateVmImage,
  detectHostVmCapabilities,
  extractVmActionsFromReply,
  buildVmSummaryForAiPrompt
} from '../src/vm-manager.mjs';
import {
  isControlProtectedPeerPath,
  isLocalOriginRestrictedPath
} from '../src/control-acl.mjs';
import { isAllowedGatewayApiPath } from '../src/slots.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

test('validateVmName and validateVmImage accept safe identifiers and reject shell injection', () => {
  assert.equal(validateVmName('ai-sandbox-1'), 'ai-sandbox-1');
  assert.equal(validateVmName('node_dev.02'), 'node_dev.02');
  assert.throws(() => validateVmName('vm; rm -rf /'));
  assert.throws(() => validateVmName('$(whoami)'));
  assert.throws(() => validateVmName('../escape'));
  assert.throws(() => validateVmName('bad name'));

  assert.equal(validateVmImage('ubuntu:24.04'), 'ubuntu:24.04');
  assert.equal(validateVmImage('node:20-bookworm'), 'node:20-bookworm');
  assert.throws(() => validateVmImage('ubuntu:24.04 && id'));
  assert.throws(() => validateVmImage('bad image'));
});

test('detectHostVmCapabilities reports structured hardwareVirt and engines safely', async () => {
  const caps = await detectHostVmCapabilities();
  assert.equal(typeof caps.platform, 'string');
  assert.ok(caps.cpuCores >= 1);
  assert.ok(caps.ramTotalGb > 0);
  assert.equal(typeof caps.canCreateVm, 'boolean');
  assert.equal(typeof caps.canInstallEngine, 'boolean');
  assert.ok(Array.isArray(caps.engines));
  assert.ok(caps.engines.some((e) => e.id === 'docker'));
  assert.ok(caps.engines.some((e) => e.id === 'multipass'));
});

test('extractVmActionsFromReply parses single, multi-line, and JSON-array vm-action blocks', () => {
  const reply = [
    'Đang kiểm tra máy ảo:',
    '```vm-action',
    '{"op":"create","hostNodeId":"node-1","name":"ai-box","engine":"docker","template":"node-dev"}',
    '{"op":"exec","name":"ai-box","engine":"docker","command":"node -v"}',
    '```',
    'Và thêm:',
    '```vm-action',
    '[{"op":"vm_stop","name":"ai-box","engine":"docker"},{"op":"invalid_op"}]',
    '```'
  ].join('\n');

  const actions = extractVmActionsFromReply(reply, 4);
  assert.equal(actions.length, 3);
  assert.equal(actions[0].op, 'create');
  assert.equal(actions[0].name, 'ai-box');
  assert.equal(actions[0].template, 'node-dev');
  assert.equal(actions[1].op, 'exec');
  assert.equal(actions[1].command, 'node -v');
  assert.equal(actions[2].op, 'stop');
});

test('buildVmSummaryForAiPrompt builds prompt context for capable hosts and AI-allowed VMs only', () => {
  const emptySummary = buildVmSummaryForAiPrompt({
    hosts: [{ nodeId: 'n1', nodeName: 'Phone', capabilities: { canCreateVm: false, canInstallEngine: false } }],
    vms: []
  });
  assert.equal(emptySummary, '');

  const summary = buildVmSummaryForAiPrompt({
    hosts: [
      {
        nodeId: 'node-679f1574',
        nodeName: 'tun-ubun-3080',
        capabilities: { canCreateVm: true, engines: [{ id: 'docker', runnable: true }] }
      }
    ],
    vms: [
      {
        name: 'ai-box-1',
        engine: 'docker',
        hostNodeId: 'node-679f1574',
        hostNodeName: 'tun-ubun-3080',
        state: 'running',
        ip: '172.17.0.2',
        template: 'ubuntu-ai',
        allowAiUse: true
      },
      {
        name: 'private-box',
        engine: 'docker',
        hostNodeId: 'node-679f1574',
        hostNodeName: 'tun-ubun-3080',
        state: 'running',
        allowAiUse: false
      }
    ]
  });
  assert.match(summary, /tun-ubun-3080/);
  assert.match(summary, /ai-box-1/);
  assert.doesNotMatch(summary, /private-box/);
  assert.match(summary, /```vm-action/);
});

test('VM API endpoints enforce Control ACL, local-origin restriction, and gateway slot forwarding', () => {
  assert.equal(isControlProtectedPeerPath('/api/vms/status'), false);
  assert.equal(isControlProtectedPeerPath('/api/vms/create'), true);
  assert.equal(isControlProtectedPeerPath('/api/vms/action'), true);
  assert.equal(isControlProtectedPeerPath('/api/vms/exec'), true);
  assert.equal(isControlProtectedPeerPath('/api/vms/install-engine'), true);

  assert.equal(isLocalOriginRestrictedPath('/api/vms/status'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/vms/create'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/vms/action'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/vms/exec'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/vms/install-engine'), true);

  assert.equal(isAllowedGatewayApiPath('/api/vms/status'), true);
  assert.equal(isAllowedGatewayApiPath('/api/vms/exec'), true);
});

test('UI and Swarm wire Máy ảo sidebar menu, /vms SPA route, and vm-agent', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const vmsJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'vms.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const swarmMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'swarm.mjs'), 'utf8');

  assert.match(html, /data-tab="tab-vms"/);
  assert.match(html, /id="tab-vms"/);
  assert.match(html, /src="\/vms\.js"/);

  assert.match(appJs, /'tab-vms':\s*'vms'/);
  assert.match(appJs, /vms:\s*'tab-vms'/);
  assert.match(vmsJs, /\/api\/mesh\/vms\/overview/);
  assert.match(serverMjs, /'vms',\s*'vm'/);
  assert.match(swarmMjs, /eng === 'vm-agent'/);
  assert.match(swarmMjs, /extractVmActionsFromReply/);
});
