import os from 'node:os';

function toFiniteNumber(val, fallback = 0) {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function wrapHandler(handlerName, fn) {
  return async function safeWrapped(req, res, ctx = {}) {
    try {
      return await fn(req, res, ctx);
    } catch (err) {
      if (res && typeof res.headersSent === 'boolean' && !res.headersSent && typeof ctx.sendJson === 'function') {
        ctx.sendJson(res, 500, {
          ok: false,
          data: null,
          error: {
            code: 'SIGNAL_UNAVAILABLE',
            message: 'Internal telemetry signal failure'
          }
        });
      }
      return true;
    }
  };
}

export async function handleHealthRoutes(req, res, ctx = {}) {
  if (!ctx || typeof ctx !== 'object') return false;
  if (ctx.phase && ctx.phase !== 'public') return false;
  const pathname = typeof ctx.pathname === 'string' ? ctx.pathname : '';

  if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
    let bootIdentityData = { mismatch: false, reason: '', error: '' };
    try {
      bootIdentityData = typeof ctx.readBootIdentity === 'function' ? ctx.readBootIdentity() : {};
    } catch (err) {
      bootIdentityData = { mismatch: false, reason: '', error: err?.message || String(err) };
    }

    if (bootIdentityData && bootIdentityData.mismatch) {
      ctx.sendJson(res, 500, {
        ok: false,
        data: null,
        error: {
          code: 'IDENTITY_MISMATCH',
          message: bootIdentityData.reason || 'Server boot identity mismatch detected on disk'
        }
      }, { 'Cache-Control': 'no-store' });
      return true;
    }

    const adm = await ctx.detectAdminPrivileged({ username: ctx.getOsUsername() }).catch(() => ({
      admin_privileged: false,
      method: 'none'
    }));
    const config = ctx.config || {};
    
    let diskData = { level: 'unknown', volumes: [], warnings: [], error: '' };
    try {
      diskData = typeof ctx.readDiskHealth === 'function' ? ctx.readDiskHealth() : {};
    } catch (err) {
      diskData = { level: 'unknown', volumes: [], warnings: [], error: err?.message || String(err) };
    }

    ctx.sendJson(res, 200, {
      ok: true,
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
      bootIdentity: bootIdentityData,
      disk: diskData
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
