/**
 * TunLink Android Real-Device Testbed, Swarm Multi-Hop Relay & MCP Server
 * Allows Local AI, Swarm Orchestrator, and external AI/automation platforms
 * to discover, inspect, control, test, and install APKs on real Android nodes.
 */

export const ANDROID_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'android_list_devices',
      description: 'List all Android devices reachable directly or via Swarm multi-hop relay, including model, OS version, battery, capabilities, and online status.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_get_state',
      description: 'Read the live Android UI accessibility tree (elements with id, text, desc, hint, res, clickable/editable flags, normalized cx/cy coordinates) and active packageName, optionally with a screenshot.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name (auto-selects if omitted).' },
          screenshot: { type: 'boolean', description: 'Include base64 JPEG screenshot when true.' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_act',
      description: 'Execute one UI action or a batch of actions[] on Android: open_app, open_intent, open_url, tap_id, tap_xy, long_press, swipe, input_text, clear_text, scroll_to_text, wait_for, assert_ui, press_key, clipboard_set, get_clipboard, wake, wait, toast.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' },
          action: { type: 'string', description: 'Single action name (ignored if actions[] is provided).' },
          actions: { type: 'array', description: 'Optional batch of action objects.', items: { type: 'object' } },
          returnState: { type: 'boolean', description: 'Return updated UI tree after executing.' },
          stopOnError: { type: 'boolean', description: 'Stop batch on first failed step.' },
          packageName: { type: 'string' },
          query: { type: 'string' },
          url: { type: 'string' },
          uri: { type: 'string' },
          intentAction: { type: 'string' },
          component: { type: 'string' },
          extras: { type: 'object' },
          id: { type: 'integer' },
          nx: { type: 'number' },
          ny: { type: 'number' },
          nx1: { type: 'number' },
          ny1: { type: 'number' },
          nx2: { type: 'number' },
          ny2: { type: 'number' },
          durationMs: { type: 'integer' },
          text: { type: 'string' },
          desc: { type: 'string' },
          res: { type: 'string' },
          key: { type: 'string' },
          timeoutMs: { type: 'integer' },
          absent: { type: 'boolean' },
          maxSwipes: { type: 'integer' },
          direction: { type: 'string' },
          ms: { type: 'integer' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_screenshot',
      description: 'Capture a live JPEG screenshot from the Android screen.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' },
          quality: { type: 'integer', description: 'JPEG quality 20..92 (default 60).' },
          maxWidth: { type: 'integer', description: 'Max image width 320..1440 (default 720).' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_apps',
      description: 'List launchable applications installed on the Android device (label and packageName).',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_notifications',
      description: 'Read recent notifications posted on the Android device.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_shell',
      description: 'Run a shell command (/system/bin/sh -c) inside the Android agent sandbox and return exitCode, stdout, and stderr.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' },
          command: { type: 'string', description: 'Shell command to execute.' },
          timeoutSec: { type: 'integer', description: 'Timeout in seconds (1..60, default 30).' }
        },
        required: ['command'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_logcat',
      description: 'Fetch recent Android logcat lines with optional case-insensitive substring filter.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' },
          lines: { type: 'integer', description: 'Number of logcat lines 10..300 (default 80).' },
          filter: { type: 'string', description: 'Optional case-insensitive filter string.' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_install_apk',
      description: 'Upload or download an APK onto the Android device and launch the Android Package Installer for testing.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' },
          path: { type: 'string', description: 'Existing APK path on the Android filesystem.' },
          apkBase64: { type: 'string', description: 'Base64-encoded APK bytes to write and install.' },
          filename: { type: 'string', description: 'Optional filename when using apkBase64.' },
          url: { type: 'string', description: 'HTTP/HTTPS URL for the Android device to download and install.' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'android_run_task',
      description: 'Run an autonomous multi-step AI task on the Android device using natural language instructions or structured actions.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: 'Optional target Android nodeId or name.' },
          instruction: { type: 'string', description: 'Natural-language goal or task to perform on Android.' },
          actions: { type: 'array', description: 'Optional deterministic action steps.', items: { type: 'object' } },
          maxSteps: { type: 'integer', description: 'Max autonomous Observe-Think-Act steps (1..20, default 12).' },
          includeScreenshot: { type: 'boolean', description: 'Pass screenshot context when supported.' }
        },
        required: ['instruction'],
        additionalProperties: false
      }
    }
  }
];

export const ALLOWED_MOBILE_PROXY_PREFIXES = [
  '/api/mobile/',
  '/api/remote/screen',
  '/api/fs/',
  '/api/control/telemetry'
];

export function isAllowedMobileProxyPath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s.startsWith('/')) return false;
  const pathname = s.split('?')[0];
  return ALLOWED_MOBILE_PROXY_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix
  );
}

export function isAndroidNode(node) {
  return Boolean(node && (node.platform === 'android' || node.deviceType === 'mobile'));
}

function formatAndroidDeviceDescriptor(node, relayHub = null) {
  return {
    nodeId: node.nodeId,
    nodeName: node.nodeName || node.nodeId,
    platform: node.platform || 'android',
    deviceType: node.deviceType || 'mobile',
    online: Boolean(node.online),
    lanIp: node.lanIp || '',
    capabilities: Array.isArray(node.capabilities) ? node.capabilities : [],
    android: node.android || null,
    battery: node.telemetry?.battery || node.android?.battery || null,
    routeMode: relayHub ? 'relay' : 'direct',
    relayHubNodeId: relayHub ? relayHub.nodeId : null,
    relayHubNodeName: relayHub ? relayHub.nodeName || relayHub.nodeId : ''
  };
}

/**
 * Discover all directly linked and Swarm-relayed Android devices.
 */
export async function discoverSwarmAndroidDevices({ linkedNodes = [], findLinkedTarget, peerFetch }) {
  const devices = [];
  const seen = new Set();

  for (const node of linkedNodes) {
    if (!node || node.isSelf || !isAndroidNode(node)) continue;
    if (seen.has(node.nodeId)) continue;
    seen.add(node.nodeId);
    devices.push(formatAndroidDeviceDescriptor(node, null));
  }

  if (typeof findLinkedTarget === 'function' && typeof peerFetch === 'function') {
    const pcPeers = linkedNodes.filter(
      (n) => n && !n.isSelf && n.online && !isAndroidNode(n)
    );
    await Promise.all(
      pcPeers.map(async (peer) => {
        try {
          const resolved = findLinkedTarget(peer.nodeId, null);
          if (!resolved || resolved.isSelf) return;
          const res = await peerFetch(resolved, '/api/peer/mobile/devices', {
            method: 'GET',
            signal: AbortSignal.timeout(2500)
          });
          if (!res || !res.ok) return;
          const payload = await res.json().catch(() => null);
          const list = Array.isArray(payload?.devices) ? payload.devices : [];
          for (const d of list) {
            if (!d || !d.nodeId || seen.has(d.nodeId)) continue;
            seen.add(d.nodeId);
            devices.push(formatAndroidDeviceDescriptor(d, peer));
          }
        } catch {
          // Older peers or transient timeouts are ignored silently
        }
      })
    );
  }

  return devices;
}

/**
 * Resolve an online Android device target (direct link first, then Swarm multi-hop relay).
 */
export async function resolveAndroidTarget({ targetNodeId = '', linkedNodes = [], findLinkedTarget, peerFetch }) {
  const wanted = String(targetNodeId || '').trim();
  const directNodes = (linkedNodes || []).filter((n) => n && !n.isSelf && isAndroidNode(n));

  if (wanted) {
    const directMatch = directNodes.find(
      (n) => n.nodeId === wanted || String(n.nodeName || '').toLowerCase() === wanted.toLowerCase()
    );
    if (directMatch && typeof findLinkedTarget === 'function') {
      const resolved = findLinkedTarget(directMatch.nodeId, null);
      if (resolved && !resolved.isSelf && resolved.node?.online) {
        return {
          mode: 'direct',
          device: formatAndroidDeviceDescriptor(resolved.node, null),
          resolved
        };
      }
    }
  } else {
    const firstDirect = directNodes.find((n) => n.online);
    if (firstDirect && typeof findLinkedTarget === 'function') {
      const resolved = findLinkedTarget(firstDirect.nodeId, null);
      if (resolved && !resolved.isSelf && resolved.node?.online) {
        return {
          mode: 'direct',
          device: formatAndroidDeviceDescriptor(resolved.node, null),
          resolved
        };
      }
    }
  }

  const allDevices = await discoverSwarmAndroidDevices({ linkedNodes, findLinkedTarget, peerFetch });
  const onlineRelayed = allDevices.filter((d) => d.relayHubNodeId && d.online);

  let chosen = null;
  if (wanted) {
    chosen = onlineRelayed.find(
      (d) => d.nodeId === wanted || String(d.nodeName || '').toLowerCase() === wanted.toLowerCase()
    );
  } else if (onlineRelayed.length === 1) {
    chosen = onlineRelayed[0];
  }

  if (!chosen || typeof findLinkedTarget !== 'function') return null;
  const hubResolved = findLinkedTarget(chosen.relayHubNodeId, null);
  if (!hubResolved || hubResolved.isSelf || !hubResolved.node?.online) return null;

  return {
    mode: 'relay',
    device: chosen,
    hubResolved
  };
}

/**
 * Invoke an endpoint on a resolved direct or Swarm-relayed Android target.
 */
export async function invokeAndroidDevice({
  target,
  method = 'GET',
  path,
  body = undefined,
  peerFetch,
  rawBinary = false
}) {
  if (!target || typeof peerFetch !== 'function') {
    throw new Error('Android target or peerFetch is unavailable.');
  }

  if (target.mode === 'direct') {
    const opts = { method };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await peerFetch(target.resolved, path, opts);
    if (rawBinary) {
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      const contentType = res.headers?.get?.('content-type') || 'application/octet-stream';
      const headers = {};
      if (res.headers?.get?.('x-screen-width')) headers['x-screen-width'] = res.headers.get('x-screen-width');
      if (res.headers?.get?.('x-screen-height')) headers['x-screen-height'] = res.headers.get('x-screen-height');
      return { ok: res.ok, status: res.status, buffer: buf, contentType, headers };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  // Relay via Hub's /api/peer/mobile/proxy
  const proxyRes = await peerFetch(target.hubResolved, '/api/peer/mobile/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetNodeId: target.device.nodeId,
      method,
      path,
      body,
      rawBinary
    })
  });

  if (rawBinary) {
    const ctype = proxyRes.headers?.get?.('content-type') || '';
    if (ctype.includes('application/json')) {
      const payload = await proxyRes.json().catch(() => ({}));
      const buf = payload.bodyBase64 ? Buffer.from(payload.bodyBase64, 'base64') : Buffer.alloc(0);
      return {
        ok: Boolean(payload.ok && proxyRes.ok),
        status: payload.status || proxyRes.status,
        buffer: buf,
        contentType: payload.contentType || 'image/jpeg',
        headers: payload.headers || {},
        data: payload.ok ? undefined : payload
      };
    }
    const ab = await proxyRes.arrayBuffer();
    return {
      ok: proxyRes.ok,
      status: proxyRes.status,
      buffer: Buffer.from(ab),
      contentType: ctype || 'application/octet-stream',
      headers: {}
    };
  }

  const data = await proxyRes.json().catch(() => ({}));
  return { ok: proxyRes.ok, status: proxyRes.status, data };
}

/**
 * Create a peerFetch-compatible adapter bound to a resolved Android target
 * (for runAndroidAutonomousTask across both direct and multi-hop relay targets).
 */
export function makeAndroidPeerFetcher(target, basePeerFetch) {
  return async (_ignoredResolved, path, opts = {}) => {
    const method = opts.method || 'GET';
    let parsedBody;
    if (opts.body !== undefined) {
      if (typeof opts.body === 'string') {
        try {
          parsedBody = JSON.parse(opts.body);
        } catch {
          parsedBody = opts.body;
        }
      } else {
        parsedBody = opts.body;
      }
    }
    const out = await invokeAndroidDevice({
      target,
      method,
      path,
      body: parsedBody,
      peerFetch: basePeerFetch,
      rawBinary: false
    });
    return {
      ok: out.ok,
      status: out.status,
      async json() {
        return out.data;
      }
    };
  };
}

/**
 * Execute one of the ANDROID_TOOL_DEFINITIONS tools.
 */
export async function executeAndroidTool({ name, args = {}, ctx }) {
  const {
    linkedNodes = [],
    findLinkedTarget,
    peerFetch,
    runAndroidAutonomousTask,
    callAiBrain = null
  } = ctx || {};

  if (name === 'android_list_devices') {
    const devices = await discoverSwarmAndroidDevices({ linkedNodes, findLinkedTarget, peerFetch });
    return { ok: true, count: devices.length, devices };
  }

  const target = await resolveAndroidTarget({
    targetNodeId: args.nodeId || args.targetNodeId || '',
    linkedNodes,
    findLinkedTarget,
    peerFetch
  });
  if (!target) {
    return {
      ok: false,
      error: 'Không tìm thấy thiết bị Android nào đang online trong Swarm.'
    };
  }

  switch (name) {
    case 'android_get_state': {
      const ss = args.screenshot ? '1' : '0';
      const out = await invokeAndroidDevice({
        target,
        method: 'GET',
        path: `/api/mobile/state?screenshot=${ss}`,
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_act': {
      const payload = { ...args };
      delete payload.nodeId;
      delete payload.targetNodeId;
      const out = await invokeAndroidDevice({
        target,
        method: 'POST',
        path: '/api/mobile/act',
        body: payload,
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_screenshot': {
      const q = Math.min(92, Math.max(20, Number(args.quality) || 60));
      const mw = Math.min(1440, Math.max(320, Number(args.maxWidth) || 720));
      const out = await invokeAndroidDevice({
        target,
        method: 'GET',
        path: `/api/remote/screen?quality=${q}&maxWidth=${mw}`,
        peerFetch,
        rawBinary: true
      });
      if (!out.ok || !out.buffer || out.buffer.length === 0) {
        return {
          ok: false,
          error: out.data?.error || `Chụp màn hình thất bại (HTTP ${out.status}).`
        };
      }
      return {
        ok: true,
        nodeId: target.device.nodeId,
        nodeName: target.device.nodeName,
        mimeType: out.contentType || 'image/jpeg',
        width: Number(out.headers?.['x-screen-width'] || 0) || undefined,
        height: Number(out.headers?.['x-screen-height'] || 0) || undefined,
        sizeBytes: out.buffer.length,
        base64: out.buffer.toString('base64')
      };
    }
    case 'android_apps': {
      const out = await invokeAndroidDevice({
        target,
        method: 'GET',
        path: '/api/mobile/apps',
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_notifications': {
      const out = await invokeAndroidDevice({
        target,
        method: 'GET',
        path: '/api/mobile/notifications',
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_shell': {
      const out = await invokeAndroidDevice({
        target,
        method: 'POST',
        path: '/api/mobile/shell',
        body: {
          command: args.command || '',
          timeoutSec: args.timeoutSec || 30
        },
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_logcat': {
      const lines = Math.min(300, Math.max(10, Number(args.lines) || 80));
      const filter = encodeURIComponent(String(args.filter || ''));
      const out = await invokeAndroidDevice({
        target,
        method: 'GET',
        path: `/api/mobile/logcat?lines=${lines}&filter=${filter}`,
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_install_apk': {
      const out = await invokeAndroidDevice({
        target,
        method: 'POST',
        path: '/api/mobile/install-apk',
        body: {
          path: args.path || '',
          apkBase64: args.apkBase64 || '',
          filename: args.filename || '',
          url: args.url || ''
        },
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    case 'android_run_task': {
      if (typeof runAndroidAutonomousTask === 'function') {
        const adaptedFetch = makeAndroidPeerFetcher(target, peerFetch);
        const out = await runAndroidAutonomousTask({
          resolved: target.mode === 'direct' ? target.resolved : { isSelf: false, node: target.device },
          peerFetch: adaptedFetch,
          instruction: args.instruction || '',
          actions: Array.isArray(args.actions) ? args.actions : null,
          callAiBrain,
          maxSteps: args.maxSteps || 12,
          includeScreenshot: Boolean(args.includeScreenshot)
        });
        return { nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out };
      }
      const out = await invokeAndroidDevice({
        target,
        method: 'POST',
        path: '/api/task',
        body: {
          instruction: args.instruction || '',
          engine: 'android-agent',
          maxSteps: args.maxSteps || 12
        },
        peerFetch
      });
      return { ok: out.ok, nodeId: target.device.nodeId, nodeName: target.device.nodeName, ...out.data };
    }
    default:
      return { ok: false, error: `Unknown Android tool: ${name}` };
  }
}

/**
 * Handle JSON-RPC 2.0 MCP requests (initialize, tools/list, tools/call).
 */
export async function handleMcpJsonRpc({ body = {}, ctx }) {
  const id = body?.id ?? null;
  const method = String(body?.method || '');
  const params = body?.params || {};

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: {
          name: 'tunlink-android-testbed',
          version: '1.0.0'
        },
        capabilities: {
          tools: {}
        }
      }
    };
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: ANDROID_TOOL_DEFINITIONS.map((t) => ({
          name: t.function.name,
          description: t.function.description,
          inputSchema: t.function.parameters
        }))
      }
    };
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const exists = ANDROID_TOOL_DEFINITIONS.some((t) => t.function.name === toolName);
    if (!exists) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown tool: ${toolName}` }
      };
    }
    try {
      const result = await executeAndroidTool({ name: toolName, args: toolArgs, ctx });
      const content = [];
      if (toolName === 'android_screenshot' && result.ok && result.base64) {
        const meta = { ...result };
        delete meta.base64;
        content.push({ type: 'text', text: JSON.stringify(meta, null, 2) });
        content.push({
          type: 'image',
          mimeType: result.mimeType || 'image/jpeg',
          data: result.base64
        });
      } else {
        content.push({ type: 'text', text: JSON.stringify(result, null, 2) });
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content,
          isError: !result.ok
        }
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message }) }],
          isError: true
        }
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}
