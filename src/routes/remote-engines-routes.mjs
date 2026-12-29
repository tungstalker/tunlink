/**
 * Host control-plane routes for Agentless / Remote Engines over Tailscale
 * and copyable macOS Worker bootstrap info.
 * Never exposes raw API keys — returns api_key_state: "SET" | "UNSET" only.
 */
import { isTailscaleIp } from '../engines/index.mjs';

const REMOTE_ITEM_PROBE_RE = /^\/api\/engines\/remote\/([^/]+)\/probe$/;
const REMOTE_ITEM_RE = /^\/api\/engines\/remote\/([^/]+)$/;

export async function handleRemoteEnginesRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  const {
    config = {},
    sendJson,
    readJsonBody,
    remoteEngineRegistry,
    getPrimaryLanIp,
    getLocalTailscaleIpBestEffort,
    invalidateSystemProfileCache,
    desktopTunnelClient,
    discovery
  } = ctx;

  // 1. Copyable macOS Worker bootstrap info
  if (req.method === 'GET' && pathname === '/api/macos/bootstrap-info') {
    const tsIp = typeof getLocalTailscaleIpBestEffort === 'function'
      ? await getLocalTailscaleIpBestEffort().catch(() => '')
      : '';
    const lanIp = typeof getPrimaryLanIp === 'function' ? (getPrimaryLanIp() || '') : '';
    const port = Number(config.httpPort) || 48788;
    const rawReqHost = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
    const safeHost = /^[a-zA-Z0-9._:-]+$/.test(rawReqHost) ? rawReqHost : '';
    const origin = (tsIp && isTailscaleIp(tsIp))
      ? `http://${tsIp}:${port}`
      : (safeHost ? `http://${safeHost}` : `http://${lanIp || '192.168.1.100'}:${port}`);
    const bootstrapUrl = `${origin}/download/macos-worker-bootstrap.sh`;
    const oneLiner = `curl -fsSL ${bootstrapUrl} | bash -s -- --host ${origin}`;
    const agentlessCurlExample = [
      `curl -X POST ${origin}/api/engines/remote`,
      `  -H "Content-Type: application/json"`,
      `  -d '{"node_name":"demo-mac-mini","engine":"splash","host":"100.64.10.20","port":8000,"max_concurrency":4}'`
    ].join(' \\\n');
    sendJson(res, 200, {
      ok: true,
      origin,
      bootstrapUrl,
      oneLiner,
      agentlessCurlExample
    });
    return true;
  }

  // 2. List agentless remote engines
  if (req.method === 'GET' && pathname === '/api/engines/remote') {
    if (!remoteEngineRegistry) {
      sendJson(res, 200, { ok: true, engines: [] });
      return true;
    }
    sendJson(res, 200, { ok: true, engines: remoteEngineRegistry.listPublic() });
    return true;
  }

  // 3. Register / update agentless remote engine
  if (req.method === 'POST' && pathname === '/api/engines/remote') {
    if (!remoteEngineRegistry) {
      sendJson(res, 501, { ok: false, error: 'Remote engine registry chưa được khởi tạo.' });
      return true;
    }
    const body = await readJsonBody(req).catch(() => ({}));
    const out = await remoteEngineRegistry.register(body || {});
    if (!out.ok) {
      sendJson(res, Number(out.statusCode) || 400, out);
      return true;
    }
    if (typeof invalidateSystemProfileCache === 'function') invalidateSystemProfileCache();
    desktopTunnelClient?.pushProfilesNow?.().catch?.(() => {});
    discovery?.pollTrustedPeers?.().catch?.(() => {});
    sendJson(res, 201, { ok: true, engine: out.entry });
    return true;
  }

  // 4. Probe specific agentless remote engine
  const probeMatch = req.method === 'POST' ? pathname.match(REMOTE_ITEM_PROBE_RE) : null;
  if (probeMatch) {
    if (!remoteEngineRegistry) {
      sendJson(res, 501, { ok: false, error: 'Remote engine registry chưa được khởi tạo.' });
      return true;
    }
    const nodeId = decodeURIComponent(probeMatch[1]);
    const out = await remoteEngineRegistry.probe(nodeId);
    if (!out.ok) {
      sendJson(res, Number(out.statusCode) || 404, out);
      return true;
    }
    if (typeof invalidateSystemProfileCache === 'function') invalidateSystemProfileCache();
    sendJson(res, 200, { ok: true, engine: out.entry });
    return true;
  }

  // 5. Delete agentless remote engine
  const delMatch = req.method === 'DELETE' ? pathname.match(REMOTE_ITEM_RE) : null;
  if (delMatch) {
    if (!remoteEngineRegistry) {
      sendJson(res, 501, { ok: false, error: 'Remote engine registry chưa được khởi tạo.' });
      return true;
    }
    const nodeId = decodeURIComponent(delMatch[1]);
    const out = remoteEngineRegistry.remove(nodeId);
    if (!out.ok) {
      sendJson(res, Number(out.statusCode) || 404, out);
      return true;
    }
    if (typeof invalidateSystemProfileCache === 'function') invalidateSystemProfileCache();
    desktopTunnelClient?.pushProfilesNow?.().catch?.(() => {});
    sendJson(res, 200, out);
    return true;
  }

  return false;
}
