/**
 * Modular routes for `/api/memory/entries*|entry|upsert|approve|delete|namespaces|config|snapshot*`
 * and fallback `DELETE /api/memory/:id` for local RAG memory.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeMemoryAdminActor } from './memory-profiles-routes.mjs';

export async function handleMemoryEntriesRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/memory/')) return false;

  const {
    url, config = {}, saveConfig, sendJson, readJsonBody,
    localMemory, resolveSwarmMemoryHostTarget, maybeProxyMemoryToHost,
    centralMemoryProfiles, enforceProfileAuth, buildMcpMemoryConfigPayload
  } = ctx;

  if (req.method === 'GET' && pathname === '/api/memory/entries') {
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/entries', method: 'GET', query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const confidence = url.searchParams.get('confidence') || '';
      const nsParam = url.searchParams.get('namespace') || url.searchParams.get('namespaces') || '';
      const [resData, stats] = await Promise.all([
        bundle.service.search({
          query: url.searchParams.get('q') || url.searchParams.get('query') || '',
          namespaces: nsParam ? [nsParam] : [],
          tags: url.searchParams.get('tags') || '',
          confidence,
          tier: url.searchParams.get('tier') || '',
          include_archived: url.searchParams.get('include_archived') === '1',
          include_drafts: url.searchParams.get('include_drafts') === '1' || confidence === 'draft' || confidence === 'all' || !confidence,
          limit: Number(url.searchParams.get('limit') || 50),
          offset: Number(url.searchParams.get('offset') || 0),
          profile: bundle.profile
        }, makeMemoryAdminActor(config), { profile: bundle.profile }),
        bundle.service.stats()
      ]);
      sendJson(res, 200, { ...resData, profile: bundle.profile.slug, source: 'local', stats });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/memory/entry') {
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/entry', method: 'GET', query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.get({
        id: url.searchParams.get('id') || '',
        namespace: url.searchParams.get('namespace') || '',
        key: url.searchParams.get('key') || '',
        profile: bundle.profile
      }, makeMemoryAdminActor(config), { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug });
    } catch (err) {
      sendJson(res, err.statusCode || 404, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/memory/upsert') {
    const body = await readJsonBody(req);
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/upsert', method: 'POST', body, query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = body.profile || url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.upsert({ ...body, profile: bundle.profile }, makeMemoryAdminActor(config, body.source_agent || 'dashboard-admin'), { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/memory/approve') {
    const body = await readJsonBody(req);
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/approve', method: 'POST', body, query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = body.profile || url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.approve({ id: body.id || '', targetNamespace: body.target_namespace || body.targetNamespace || '' }, makeMemoryAdminActor(config));
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/memory/delete') {
    const body = await readJsonBody(req);
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/delete', method: 'POST', body, query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = body.profile || url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.delete({ id: body.id || '', namespace: body.namespace || '', key: body.key || '', profile: bundle.profile }, makeMemoryAdminActor(config), { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/memory/entries/')) {
    const id = decodeURIComponent(pathname.slice('/api/memory/entries/'.length));
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: `/api/peer-ai/memory/entries/${encodeURIComponent(id)}`, method: 'DELETE', query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const out = await bundle.service.delete({ id, profile: bundle.profile }, makeMemoryAdminActor(config), { profile: bundle.profile });
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
    } catch (err) {
      sendJson(res, err.statusCode || 404, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/memory/namespaces') {
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/namespaces', method: 'GET', query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const profileSlug = url.searchParams.get('profile') || 'default';
      if (!enforceProfileAuth({ req, res, profileSlug })) return true;
      const bundle = centralMemoryProfiles.getServiceForProfile(profileSlug);
      const [nsRes, stats] = await Promise.all([
        bundle.service.listNamespaces(makeMemoryAdminActor(config), { profile: bundle.profile }),
        bundle.service.stats()
      ]);
      sendJson(res, 200, { ...nsRes, profile: bundle.profile.slug, stats });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'MEMORY_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/memory/config') {
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/config', method: 'GET', query: url.search || '' });
      if (proxied !== false) return true;
    }
    try {
      const payload = await buildMcpMemoryConfigPayload(url.searchParams.get('profile') || 'default');
      sendJson(res, 200, { ...payload, source: 'local', hostNodeId: config.nodeId, hostNodeName: config.nodeName || os.hostname() });
    } catch (err) {
      sendJson(res, err.statusCode || 404, { ok: false, code: err.code || 'MEMORY_PROFILE_NOT_FOUND', error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/memory/config') {
    const body = await readJsonBody(req);
    const hostTarget = await resolveSwarmMemoryHostTarget();
    if (hostTarget.isRemoteHost) {
      const proxied = await maybeProxyMemoryToHost({ req, res, hostTarget, peerPath: '/api/peer-ai/memory/config', method: 'POST', body, query: url.search || '' });
      if (proxied !== false) return true;
    }
    if (typeof body.memoryAutoInject === 'boolean') config.memoryAutoInject = body.memoryAutoInject;
    if (body.memoryInjectMaxTokens !== undefined) config.memoryInjectMaxTokens = Math.max(100, Math.min(4000, Math.round(Number(body.memoryInjectMaxTokens) || 600)));
    saveConfig(config);
    sendJson(res, 200, { ok: true, memoryAutoInject: config.memoryAutoInject !== false, memoryInjectMaxTokens: Number(config.memoryInjectMaxTokens || 600) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/memory/snapshot') {
    try {
      const bundle = centralMemoryProfiles.getServiceForProfile(url.searchParams.get('profile') || 'default');
      const actor = makeMemoryAdminActor(config);
      const fmt = String(url.searchParams.get('format') || 'jsonl').toLowerCase();
      const suffix = bundle.profile.slug !== 'default' ? `-${bundle.profile.slug}` : '';
      if (fmt === 'sqlite') {
        const tmpSnap = path.join(os.tmpdir(), `tunlink-mcp-memory${suffix}-${Date.now()}.sqlite`);
        await bundle.service.backupSqlite(tmpSnap, actor);
        const buf = fs.readFileSync(tmpSnap);
        try { fs.unlinkSync(tmpSnap); } catch {}
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="tunlink-mcp-memory${suffix}.sqlite"`, 'Content-Length': String(buf.length) });
        res.end(buf);
        return true;
      }
      const snap = await bundle.service.exportSnapshotJsonl(actor);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Disposition': `attachment; filename="tunlink-mcp-memory${suffix}.jsonl"` });
      res.end(snap.jsonl || '');
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/memory/snapshot/import') {
    const body = await readJsonBody(req);
    try {
      const bundle = centralMemoryProfiles.getServiceForProfile(body.profile || url.searchParams.get('profile') || 'default');
      const out = await bundle.service.importSnapshotJsonl(body.jsonl || '', makeMemoryAdminActor(config));
      sendJson(res, 200, { ...out, profile: bundle.profile.slug, stats: await bundle.service.stats() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    return true;
  }

  // Fallback local RAG delete MUST stay strictly after DELETE /api/memory/entries/:id
  if (req.method === 'DELETE' && pathname.startsWith('/api/memory/')) {
    const id = decodeURIComponent(pathname.slice('/api/memory/'.length));
    try {
      sendJson(res, 200, { ...localMemory.deleteMemory(id), state: localMemory.getPublicState() });
    } catch (err) {
      sendJson(res, 404, { ok: false, error: err.message });
    }
    return true;
  }

  return false;
}
