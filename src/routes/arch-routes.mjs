export async function handleArchRoutes(req, res, ctx = {}) {
  if (!req || !res || !ctx || typeof ctx !== 'object') {
    return false;
  }
  const phase = ctx.phase || '';

  // Phase: pre-auth (must execute BEFORE auth, cookies, host checks, slot gateway, hub & SPA fallback)
  if (!phase || phase === 'pre-auth') {
    const prePathname = ctx.prePathname ?? '';
    const preSearch = ctx.preSearch ?? '';
    if (prePathname.startsWith('/arch/')) {
      const m = req.method === 'GET' ? prePathname.match(/^\/arch\/([A-Za-z0-9_-]{16,128})\.md$/) : null;
      const out = ctx.archLinkManager.consumeRequest({ token: m ? m[1] : '', clientIp: ctx.getClientIp(req) });
      res.writeHead(out.status, out.headers);
      res.end(out.ok ? out.markdown : (out.status === 429 ? 'Too Many Requests' : 'Not Found'));
      return true;
    }
    const preArchSlot = typeof ctx.parseSlotRoute === 'function' ? ctx.parseSlotRoute(prePathname) : null;
    if (preArchSlot && preArchSlot.restPath.startsWith('/arch/')) {
      const { slotToNode } = ctx.syncNodeSlots(ctx.config, ctx.saveConfig);
      const targetNodeId = slotToNode[preArchSlot.slotStr];
      if (!targetNodeId) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' });
        res.end('Not Found');
        return true;
      }
      if (targetNodeId === ctx.config.nodeId) {
        const m = req.method === 'GET' ? preArchSlot.restPath.match(/^\/arch\/([A-Za-z0-9_-]{16,128})\.md$/) : null;
        const out = ctx.archLinkManager.consumeRequest({ token: m ? m[1] : '', clientIp: ctx.getClientIp(req) });
        res.writeHead(out.status, out.headers);
        res.end(out.ok ? out.markdown : (out.status === 429 ? 'Too Many Requests' : 'Not Found'));
        return true;
      }
      const resolved = ctx.findLinkedTarget(targetNodeId, null);
      const hasWs = Boolean(ctx.agentTunnel.hasSession(targetNodeId));
      if (!resolved || resolved.isSelf || !resolved.node?.online || (!resolved.baseUrl && !hasWs)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' });
        res.end('Not Found');
        return true;
      }
      if ((!resolved.baseUrl || resolved.baseUrl.startsWith('agent-ws://') || resolved.node?.routeType === 'agent-ws') && hasWs) {
        const wsRes = await ctx.agentTunnel.fetchLike(targetNodeId, `${preArchSlot.restPath}${preSearch}`, {
          method: req.method,
          headers: {}
        });
        const outHdrs = { 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' };
        if (wsRes.headers && typeof wsRes.headers.forEach === 'function') {
          wsRes.headers.forEach((v, k) => { outHdrs[k] = v; });
        }
        res.writeHead(wsRes.status || 404, outHdrs);
        res.end(Buffer.from(await wsRes.arrayBuffer()));
        return true;
      }
      await ctx.proxyPeerSlotRequest({
        req,
        res,
        targetBaseUrl: resolved.baseUrl,
        targetApiPath: preArchSlot.restPath,
        search: preSearch,
        clientIp: ctx.getClientIp(req)
      });
      return true;
    }
    if (phase === 'pre-auth') return false;
  }

  // Phase: auth (web-authenticated admin endpoints)
  if (!phase || phase === 'auth') {
    const pathname = ctx.pathname ?? '';
    if (req.method === 'GET' && pathname === '/api/admin/arch-link/audit') {
      ctx.sendJson(res, 200, {
        ok: true,
        activeCount: ctx.archLinkManager.getActiveCount(),
        auditLog: ctx.archLinkManager.getAuditLog(10)
      }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/admin/arch-link') {
      const body = await ctx.readJsonBody(req).catch(() => ({}));
      const authCheck = ctx.verifyArchLinkSwarmPassword({
        swarmPassword: body?.swarmPassword,
        clientIp: ctx.clientIp
      });
      if (!authCheck.ok) {
        ctx.sendJson(res, authCheck.status, {
          ok: false,
          code: authCheck.code,
          error: authCheck.error,
          ...(authCheck.remainingAttempts !== undefined ? { remainingAttempts: authCheck.remainingAttempts } : {}),
          ...(authCheck.retryAfterSec !== undefined ? { retryAfterSec: authCheck.retryAfterSec } : {}),
          auditLog: ctx.archLinkManager.getAuditLog(5)
        }, { 'Cache-Control': 'no-store' });
        return true;
      }
      const out = await ctx.createOnlineOrLocalArchLink({
        customBaseUrl: String(body?.publicBaseUrl || '').trim(),
        reqHeaders: req.headers,
        ttlMin: body?.ttlMin,
        maxReads: body?.maxReads,
        clientIp: ctx.clientIp
      });
      ctx.sendJson(res, 200, out, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (req.method === 'DELETE' && pathname === '/api/admin/arch-link') {
      const localRevoked = ctx.archLinkManager.revokeAll();
      let hubRevokedCount = 0;
      try {
        const linkedNodes = await ctx.getLinkedNodes().catch(() => []);
        const activeSwarmId = ctx.getActiveSwarmId(ctx.config);
        const hubId = ctx.resolveSwarmHostNodeId(ctx.config, activeSwarmId, linkedNodes);
        if (hubId && hubId !== ctx.config.nodeId) {
          const hubTarget = ctx.findLinkedTarget(hubId, linkedNodes);
          if (hubTarget && !hubTarget.isSelf && hubTarget.node?.online) {
            const hubRes = await ctx.peerFetch(hubTarget, '/api/swarm/arch-link/revoke', {
              method: 'DELETE',
              timeoutMs: 5000
            });
            const hubData = await hubRes.json().catch(() => ({}));
            if (hubRes.ok && hubData?.ok) hubRevokedCount = Number(hubData.revokedCount) || 0;
          }
        }
      } catch {}
      ctx.sendJson(res, 200, {
        ok: true,
        revokedCount: localRevoked.revokedCount,
        hubRevokedCount,
        auditLog: ctx.archLinkManager.getAuditLog(5)
      }, { 'Cache-Control': 'no-store' });
      return true;
    }
    if (phase === 'auth') return false;
  }

  // Phase: peer (peer-authenticated swarm relay endpoints)
  if (!phase || phase === 'peer') {
    const pathname = ctx.pathname ?? '';
    if (req.method === 'POST' && pathname === '/api/swarm/arch-link/publish') {
      const body = await ctx.readJsonBody(req).catch(() => ({}));
      const markdown = typeof body?.markdown === 'string' ? body.markdown : '';
      if (!markdown || markdown.length > 512 * 1024) {
        ctx.sendJson(res, 400, { ok: false, error: 'Nội dung arch-map không hợp lệ hoặc vượt quá 512KB.' });
        return true;
      }
      const resolved = ctx.resolvePublicArchBaseUrl({
        customBaseUrl: String(body?.publicBaseUrl || '').trim(),
        tunnelPublicUrl: ctx.tunnel.getActivePublicUrl(),
        configPublicUrl: ctx.config.publicUrl,
        reqHeaders: req.headers
      });
      const link = ctx.archLinkManager.createLink({
        markdown,
        baseUrl: resolved.baseUrl,
        ttlMs: body?.ttlMs,
        maxReads: body?.maxReads
      });
      ctx.sendJson(res, 200, {
        ok: true,
        url: link.url,
        path: link.path,
        expiresAt: link.expiresAt,
        maxReads: link.maxReads,
        isLocalOnly: resolved.isLocalOnly,
        source: resolved.source,
        hostedOnNodeId: ctx.config.nodeId,
        hostedOnNodeName: ctx.config.nodeName
      }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (req.method === 'DELETE' && pathname === '/api/swarm/arch-link/revoke') {
      const revoked = ctx.archLinkManager.revokeAll();
      ctx.sendJson(res, 200, {
        ok: true,
        revokedCount: revoked.revokedCount,
        nodeId: ctx.config.nodeId
      }, { 'Cache-Control': 'no-store' });
      return true;
    }
  }

  return false;
}
