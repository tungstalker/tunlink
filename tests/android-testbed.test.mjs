import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANDROID_TOOL_DEFINITIONS,
  isAllowedMobileProxyPath,
  discoverSwarmAndroidDevices,
  resolveAndroidTarget,
  executeAndroidTool,
  handleMcpJsonRpc
} from '../src/android-testbed.mjs';
import { runAndroidAutonomousTask } from '../src/autonomous-router.mjs';

test('ANDROID_TOOL_DEFINITIONS defines all 10 OpenAI function tools cleanly', () => {
  assert.equal(ANDROID_TOOL_DEFINITIONS.length, 10);
  const expectedNames = [
    'android_list_devices',
    'android_get_state',
    'android_act',
    'android_screenshot',
    'android_apps',
    'android_notifications',
    'android_shell',
    'android_logcat',
    'android_install_apk',
    'android_run_task'
  ];
  const actualNames = ANDROID_TOOL_DEFINITIONS.map((t) => {
    assert.equal(t.type, 'function');
    assert.ok(t.function?.name);
    assert.ok(t.function?.description);
    assert.equal(t.function?.parameters?.type, 'object');
    return t.function.name;
  });
  assert.deepEqual(actualNames, expectedNames);
});

test('isAllowedMobileProxyPath restricts proxy to safe Android paths', () => {
  assert.equal(isAllowedMobileProxyPath('/api/mobile/state?screenshot=0'), true);
  assert.equal(isAllowedMobileProxyPath('/api/mobile/act'), true);
  assert.equal(isAllowedMobileProxyPath('/api/remote/screen?quality=60'), true);
  assert.equal(isAllowedMobileProxyPath('/api/fs/upload'), true);
  assert.equal(isAllowedMobileProxyPath('/api/control/telemetry'), true);
  assert.equal(isAllowedMobileProxyPath('/api/config'), false);
  assert.equal(isAllowedMobileProxyPath('/api/swarm/worker-run'), false);
  assert.equal(isAllowedMobileProxyPath('http://evil/api/mobile/state'), false);
});

test('discoverSwarmAndroidDevices & resolveAndroidTarget handle direct, auto-select, and multi-hop relay', async () => {
  const pcSelf = { nodeId: 'node-pc1', nodeName: 'pc-1', platform: 'linux', online: true, isSelf: true };
  const pcPeer = { nodeId: 'node-pc2', nodeName: 'pc-2', platform: 'linux', online: true, isSelf: false };
  const phoneDirect = {
    nodeId: 'node-mob-1',
    nodeName: 'Samsung SM-M307F',
    platform: 'android',
    deviceType: 'mobile',
    online: true,
    isSelf: false,
    capabilities: ['android-testbed']
  };
  const phoneRelayed = {
    nodeId: 'node-mob-relay',
    nodeName: 'Galaxy M30 Relay',
    platform: 'android',
    deviceType: 'mobile',
    online: true,
    lanIp: '192.168.34.88',
    capabilities: ['android-ui', 'android-testbed']
  };

  // Case 1: Direct device present + auto-select
  const linkedDirect = [pcSelf, pcPeer, phoneDirect];
  const findDirect = (id) => {
    const found = linkedDirect.find((n) => n.nodeId === id);
    return found ? { isSelf: found.isSelf, node: found } : null;
  };
  const mockPeerFetchNoRelay = async () => ({ ok: false, status: 404 });

  const list1 = await discoverSwarmAndroidDevices({
    linkedNodes: linkedDirect,
    findLinkedTarget: findDirect,
    peerFetch: mockPeerFetchNoRelay
  });
  assert.equal(list1.length, 1);
  assert.equal(list1[0].routeMode, 'direct');
  assert.equal(list1[0].relayHubNodeId, null);

  const resolvedAuto = await resolveAndroidTarget({
    targetNodeId: '',
    linkedNodes: linkedDirect,
    findLinkedTarget: findDirect,
    peerFetch: mockPeerFetchNoRelay
  });
  assert.equal(resolvedAuto?.mode, 'direct');
  assert.equal(resolvedAuto?.device.nodeId, 'node-mob-1');

  // Case 2: Relayed device discovered via pc-2
  const linkedRelay = [pcSelf, pcPeer];
  const findRelayHub = (id) => (id === 'node-pc2' ? { isSelf: false, node: pcPeer } : null);
  const mockPeerFetchRelay = async (resolved, path) => {
    if (resolved.node.nodeId === 'node-pc2' && path === '/api/peer/mobile/devices') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, devices: [phoneRelayed] };
        }
      };
    }
    return { ok: false, status: 404 };
  };

  const list2 = await discoverSwarmAndroidDevices({
    linkedNodes: linkedRelay,
    findLinkedTarget: findRelayHub,
    peerFetch: mockPeerFetchRelay
  });
  assert.equal(list2.length, 1);
  assert.equal(list2[0].nodeId, 'node-mob-relay');
  assert.equal(list2[0].routeMode, 'relay');
  assert.equal(list2[0].relayHubNodeId, 'node-pc2');

  const resolvedRelay = await resolveAndroidTarget({
    targetNodeId: '',
    linkedNodes: linkedRelay,
    findLinkedTarget: findRelayHub,
    peerFetch: mockPeerFetchRelay
  });
  assert.equal(resolvedRelay?.mode, 'relay');
  assert.equal(resolvedRelay?.device.nodeId, 'node-mob-relay');
  assert.equal(resolvedRelay?.hubResolved?.node?.nodeId, 'node-pc2');
});

test('handleMcpJsonRpc supports initialize, tools/list, tools/call (including screenshot image block & errors)', async () => {
  const pcSelf = { nodeId: 'node-pc1', nodeName: 'pc-1', platform: 'linux', online: true, isSelf: true };
  const phone = {
    nodeId: 'node-mob-m30',
    nodeName: 'Samsung SM-M307F',
    platform: 'android',
    deviceType: 'mobile',
    online: true,
    isSelf: false
  };
  const linkedNodes = [pcSelf, phone];
  const findLinkedTarget = (id) => {
    const found = linkedNodes.find((n) => n.nodeId === id);
    return found ? { isSelf: found.isSelf, node: found } : null;
  };
  const peerFetch = async (_resolved, path, opts = {}) => {
    if (path.startsWith('/api/mobile/state')) {
      return { ok: true, status: 200, async json() { return { ok: true, packageName: 'com.example.app', nodes: [{ id: 1, text: 'Login' }] }; } };
    }
    if (path === '/api/mobile/act') {
      const body = JSON.parse(opts.body || '{}');
      return { ok: true, status: 200, async json() { return { ok: true, action: body.action || 'batch' }; } };
    }
    if (path.startsWith('/api/remote/screen')) {
      const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      return {
        ok: true,
        status: 200,
        headers: new Map([
          ['content-type', 'image/jpeg'],
          ['x-screen-width', '720'],
          ['x-screen-height', '1560']
        ]),
        async arrayBuffer() { return jpg; }
      };
    }
    if (path === '/api/mobile/shell') {
      return { ok: true, status: 200, async json() { return { ok: true, exitCode: 0, stdout: 'SM-M307F', stderr: '', output: 'SM-M307F' }; } };
    }
    if (path.startsWith('/api/mobile/logcat')) {
      return { ok: true, status: 200, async json() { return { ok: true, count: 2, text: 'I/TunLink: ready\nI/Activity: resumed' }; } };
    }
    if (path === '/api/mobile/install-apk') {
      return { ok: true, status: 200, async json() { return { ok: true, packageName: 'com.demo.test', message: 'Installer launched' }; } };
    }
    return { ok: false, status: 404, async json() { return { error: 'Not found' }; } };
  };

  const ctx = { linkedNodes, findLinkedTarget, peerFetch };

  const initRes = await handleMcpJsonRpc({ body: { jsonrpc: '2.0', id: 1, method: 'initialize' }, ctx });
  assert.equal(initRes.result.protocolVersion, '2024-11-05');
  assert.equal(initRes.result.serverInfo.name, 'tunlink-android-testbed');

  const listRes = await handleMcpJsonRpc({ body: { jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx });
  assert.equal(listRes.result.tools.length, 10);

  const devicesCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'android_list_devices', arguments: {} } },
    ctx
  });
  assert.equal(devicesCall.result.isError, false);
  const parsedDevices = JSON.parse(devicesCall.result.content[0].text);
  assert.equal(parsedDevices.count, 1);

  const stateCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'android_get_state', arguments: {} } },
    ctx
  });
  assert.equal(stateCall.result.isError, false);
  assert.match(stateCall.result.content[0].text, /com\.example\.app/);

  const actCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'android_act', arguments: { action: 'tap_id', id: 1 } } },
    ctx
  });
  assert.equal(actCall.result.isError, false);

  const ssCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'android_screenshot', arguments: { quality: 65 } } },
    ctx
  });
  assert.equal(ssCall.result.isError, false);
  assert.equal(ssCall.result.content[1].type, 'image');
  assert.equal(ssCall.result.content[1].mimeType, 'image/jpeg');

  const shellCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'android_shell', arguments: { command: 'getprop ro.product.model' } } },
    ctx
  });
  assert.match(shellCall.result.content[0].text, /SM-M307F/);

  const logcatCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'android_logcat', arguments: { lines: 50, filter: 'TunLink' } } },
    ctx
  });
  assert.match(logcatCall.result.content[0].text, /TunLink: ready/);

  const apkCall = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'android_install_apk', arguments: { path: '/sdcard/demo.apk' } } },
    ctx
  });
  assert.match(apkCall.result.content[0].text, /com\.demo\.test/);

  const badTool = await handleMcpJsonRpc({
    body: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'non_existent_tool', arguments: {} } },
    ctx
  });
  assert.equal(badTool.error.code, -32602);

  // Error handling when no device online
  const noDeviceOut = await executeAndroidTool({
    name: 'android_get_state',
    args: {},
    ctx: { linkedNodes: [pcSelf], findLinkedTarget: () => null, peerFetch }
  });
  assert.equal(noDeviceOut.ok, false);
});

test('runAndroidAutonomousTask uses new testbed actions (open_intent, wait_for, done)', async () => {
  const sentActions = [];
  let aiTurn = 0;
  const mockPeerFetch = async (_resolved, path, opts = {}) => {
    if (path.startsWith('/api/mobile/state')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, packageName: aiTurn === 0 ? 'com.sec.android.app.launcher' : 'com.demo.app', nodes: [{ id: 1, text: 'Ready' }] };
        }
      };
    }
    if (path === '/api/mobile/act') {
      sentActions.push(JSON.parse(opts.body));
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    return { ok: false, status: 404, async json() { return {}; } };
  };

  const callAiBrain = async () => {
    aiTurn += 1;
    if (aiTurn === 1) {
      return { reply: '{"action":"open_intent","intentAction":"android.intent.action.VIEW","uri":"demo://home","packageName":"com.demo.app"}' };
    }
    if (aiTurn === 2) {
      return { reply: '{"action":"wait_for","text":"Ready","timeoutMs":3000}' };
    }
    return { reply: '{"action":"done","summary":"Đã mở app và xác nhận Ready"}' };
  };

  const res = await runAndroidAutonomousTask({
    resolved: { isSelf: false, node: { nodeId: 'node-mob-1', nodeName: 'Samsung SM-M307F', online: true } },
    peerFetch: mockPeerFetch,
    instruction: 'Mở app demo và chờ chữ Ready',
    callAiBrain,
    maxSteps: 6
  });

  assert.equal(res.ok, true);
  assert.equal(sentActions.length, 2);
  assert.equal(sentActions[0].action, 'open_intent');
  assert.equal(sentActions[1].action, 'wait_for');
  assert.equal(res.finalPackage, 'com.demo.app');
  assert.match(res.output, /Đã mở app và xác nhận Ready/);
});
