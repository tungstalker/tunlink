import os from 'node:os';

export async function handleHealthRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'public') return false;
  const pathname = ctx.pathname ?? '';

  if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
    const adm = await ctx.detectAdminPrivileged({ username: ctx.getOsUsername() }).catch(() => ({
      admin_privileged: false,
      method: 'none'
    }));
    const config = ctx.config || {};
    ctx.sendJson(res, 200, {
      app: 'TunLink',
      version: ctx.appVersion,
      status: 'ok',
      bootId: ctx.serverBootId,
      startedAt: ctx.serverStartedAt,
      updaterStatus: ctx.updater?.state?.status || 'idle',
      homepageOk: typeof ctx.isHomepageHealthy === 'function' ? Boolean(ctx.isHomepageHealthy()) : true,
      nodeId: config.nodeId,
      nodeName: config.nodeName,
      machineId: config.machineId || ctx.getMachineHardwareId(),
      physicalHostId: ctx.computePhysicalHostId([...(config.selfMacAddresses || []), config.selfMacAddress].filter(Boolean)),
      platform: os.platform(),
      autoFullAgentJoin: true,
      admin_privileged: Boolean(adm?.admin_privileged),
      adminPrivilegeMethod: adm?.method || 'none',
      remoteReady: Boolean(ctx.tunnel.getActivePublicUrl()),
      bootIdentity: (() => {
        try {
          return ctx.readBootIdentity();
        } catch (err) {
          return { mismatch: false, reason: '', error: err?.message || String(err) };
        }
      })(),
      disk: (() => {
        try {
          return ctx.readDiskHealth();
        } catch (err) {
          return { level: 'unknown', volumes: [], warnings: [], error: err?.message || String(err) };
        }
      })()
    }, { 'Cache-Control': 'no-store' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/.well-known/ai-node.json') {
    try {
      const profile = await ctx.getLocalProfile().catch(() => null);
      const manifest = await ctx.buildAiNodeManifest({
        config: ctx.config,
        appVersion: ctx.appVersion,
        powerManager: ctx.powerManager,
        aiPool: ctx.aiPool,
        externalApi: ctx.externalApi,
        swarmLedger: ctx.swarmLedger,
        ollamaModels: profile?.ollama?.models || []
      });
      ctx.sendJson(res, 200, manifest, {
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*'
      });
    } catch (err) {
      ctx.sendJson(res, 500, { ok: false, error: err?.message || 'Failed to build ai-node manifest' });
    }
    return true;
  }

  return false;
}
