import http from 'node:http';
import https from 'node:https';

const ALLOWED_GATEWAY_PREFIXES = [
  '/api/health',
  '/api/pair/request',
  '/api/pair/complete',
  '/api/pair/claim',
  '/api/pair/claim-error',
  '/api/pair/finalize',
  '/api/pair/reject-notify',
  '/api/pair/unpair',
  '/api/node/profile',
  '/api/files/receive',
  '/api/files/list',
  '/api/files/raw',
  '/api/task',
  '/api/wol/relay',
  '/api/control/',
  '/api/remote/',
  '/api/fs/',
  '/api/terminal/',
  '/api/bridge/',
  '/api/integrations/peer-',
  '/api/peer-ai/',
  '/api/swarm/',
  '/api/ai/'
];

// Authenticated Hub Web Portal -> Peer settings & management endpoints (NEVER auth/password/localhost-reset!)
const ALLOWED_PORTAL_SLOT_EXACT = new Set([
  '/api/node/settings-snapshot',
  '/api/config',
  '/api/pair/regenerate',
  '/api/update/check',
  '/api/autopush/now',
  '/api/projects',
  '/api/remote/config',
  '/api/remote/quick-tunnel',
  '/api/remote/test',
  '/api/storage/stats',
  '/api/storage/cleanup',
  '/api/storage/retention',
  '/api/watchdog/status',
  '/api/watchdog/settings',
  '/api/watchdog/scan',
  '/api/watchdog/apps',
  '/api/integrations/rdp-creds',
  '/api/integrations/rustdesk',
  '/api/integrations/tailscale'
]);

const ALLOWED_PORTAL_SLOT_PREFIXES = [
  '/api/projects/',
  '/api/ecosystem/'
];

export function isAllowedGatewayApiPath(apiPath) {
  return ALLOWED_GATEWAY_PREFIXES.some((p) => apiPath === p || apiPath.startsWith(p));
}

export function isAllowedPortalSlotApiPath(apiPath) {
  const clean = String(apiPath || '');
  if (ALLOWED_PORTAL_SLOT_EXACT.has(clean)) return true;
  return ALLOWED_PORTAL_SLOT_PREFIXES.some((p) => clean.startsWith(p));
}

export function syncNodeSlots(config, saveConfig) {
  if (!config.nodeSlots || typeof config.nodeSlots !== 'object' || Array.isArray(config.nodeSlots)) {
    config.nodeSlots = {};
  }
  const validNodeIds = new Set([config.nodeId, ...Object.keys(config.trustedPeers || {})]);
  let changed = false;

  // Remove stale or invalid slots
  const seenNodes = new Set();
  for (const [k, nodeId] of Object.entries(config.nodeSlots)) {
    const num = Number(k);
    if (!Number.isInteger(num) || num < 1 || !validNodeIds.has(nodeId) || seenNodes.has(nodeId)) {
      delete config.nodeSlots[k];
      changed = true;
    } else {
      seenNodes.add(nodeId);
    }
  }

  const nextFreeSlot = () => {
    let n = 1;
    while (config.nodeSlots[String(n)]) n++;
    return String(n);
  };

  // Ensure self Hub node has a slot (prefers /1!)
  if (!seenNodes.has(config.nodeId)) {
    const slot = !config.nodeSlots['1'] ? '1' : nextFreeSlot();
    config.nodeSlots[slot] = config.nodeId;
    seenNodes.add(config.nodeId);
    changed = true;
  }

  // Ensure every trusted peer has a deterministic slot (/2, /3, ...)
  const peersSorted = Object.values(config.trustedPeers || {}).sort((a, b) => {
    const ta = a.pairedAt ? Date.parse(a.pairedAt) : 0;
    const tb = b.pairedAt ? Date.parse(b.pairedAt) : 0;
    return ta - tb || String(a.nodeId).localeCompare(String(b.nodeId));
  });

  for (const peer of peersSorted) {
    if (!seenNodes.has(peer.nodeId)) {
      const slot = nextFreeSlot();
      config.nodeSlots[slot] = peer.nodeId;
      seenNodes.add(peer.nodeId);
      changed = true;
    }
  }

  if (changed && typeof saveConfig === 'function') {
    saveConfig(config);
  }

  const nodeToSlot = {};
  for (const [slotStr, nodeId] of Object.entries(config.nodeSlots)) {
    nodeToSlot[nodeId] = Number(slotStr);
  }
  return { slotToNode: { ...config.nodeSlots }, nodeToSlot };
}

export function assignNodeSlot(config, saveConfig, { slot, nodeId }) {
  const num = Number(slot);
  if (!Number.isInteger(num) || num < 1 || num > 99) {
    throw new Error('Số thứ tự máy phải là số nguyên từ 1 đến 99.');
  }
  const validNodeIds = new Set([config.nodeId, ...Object.keys(config.trustedPeers || {})]);
  if (!validNodeIds.has(nodeId)) {
    throw new Error('Máy không tồn tại trong danh sách đã liên kết.');
  }

  syncNodeSlots(config, null);
  const slotKey = String(num);
  const oldSlotKey = Object.keys(config.nodeSlots).find((k) => config.nodeSlots[k] === nodeId);
  const displacedNodeId = config.nodeSlots[slotKey];

  config.nodeSlots[slotKey] = nodeId;
  if (oldSlotKey && oldSlotKey !== slotKey) {
    if (displacedNodeId && displacedNodeId !== nodeId) {
      config.nodeSlots[oldSlotKey] = displacedNodeId;
    } else {
      delete config.nodeSlots[oldSlotKey];
    }
  }
  if (typeof saveConfig === 'function') saveConfig(config);
  return syncNodeSlots(config, saveConfig);
}

export function parseSlotRoute(pathname) {
  const m = /^\/(\d+)(\/.*)?$/.exec(pathname || '');
  if (!m) return null;
  const slot = Number(m[1]);
  if (!Number.isInteger(slot) || slot < 1) return null;
  const restPath = m[2] || '/';
  return { slot, slotStr: String(slot), restPath };
}

// Stream HTTP/HTTPS proxy from Hub /<slot>/api/... -> Peer baseUrl/api/...
export function proxyPeerSlotRequest({ req, res, targetBaseUrl, targetApiPath, search = '', clientIp = '' }) {
  return new Promise((resolve) => {
    try {
      const cleanBase = String(targetBaseUrl || '').replace(/\/+$/, '');
      const fullTarget = new URL(`${cleanBase}${targetApiPath}${search}`);
      const isHttps = fullTarget.protocol === 'https:';
      const client = isHttps ? https : http;

      const headers = { ...req.headers };
      delete headers.host;
      delete headers.connection;
      delete headers.cookie; // Never leak Hub browser cookies to downstream peer
      headers.host = fullTarget.host;
      const prevXff = req.headers['x-forwarded-for'];
      headers['x-forwarded-for'] = prevXff ? `${prevXff}, ${clientIp || 'gateway'}` : (clientIp || 'gateway');
      headers['x-tunlink-gateway'] = '1';

      const proxyReq = client.request(
        {
          protocol: fullTarget.protocol,
          hostname: fullTarget.hostname,
          port: fullTarget.port || (isHttps ? 443 : 80),
          path: fullTarget.pathname + fullTarget.search,
          method: req.method,
          headers
        },
        (proxyRes) => {
          const respHeaders = { ...proxyRes.headers };
          res.writeHead(proxyRes.statusCode || 502, respHeaders);
          proxyRes.pipe(res);
          proxyRes.on('end', resolve);
          proxyRes.on('error', resolve);
        }
      );

      const proxyTimeoutMs = String(targetApiPath || '').includes('/model-lab/') ? 1800000 : 180000;
      proxyReq.setTimeout(proxyTimeoutMs, () => {
        proxyReq.destroy(new Error('Gateway timeout'));
      });

      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: `Không thể chuyển tiếp sang máy đích: ${err.message}` }));
        }
        resolve();
      });

      req.pipe(proxyReq);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: `Lỗi Gateway Proxy: ${err.message}` }));
      }
      resolve();
    }
  });
}
