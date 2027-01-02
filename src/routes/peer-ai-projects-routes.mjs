/**
 * Modular routes for `/api/peer-ai/{projects/*,model-catalog/*,worker-lease/apply,accounts/sync,providers/*,login-assist}` (`phase: 'peer-control'`).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openFolderInOs } from '../project-archive.mjs';

const _CTRL_CHAR_RE = /[\x00-\x1f\x7f]/;
const _ABS_TAR_PATH_RE = /^(?:[\\/]|[A-Za-z]:[\\/])/;
const _FORBIDDEN_SYSTEM_ROOTS = new Set([
  '/', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64',
  '/boot', '/proc', '/sys', '/dev', '/root'
]);

export function validateTarEntriesSafe(entries = []) {
  if (!Array.isArray(entries)) return { ok: false, badEntry: null, reason: 'invalid entries list' };
  for (const entry of entries) {
    const raw = typeof entry === 'string' ? entry : entry?.name;
    if (typeof raw !== 'string') {
      return { ok: false, badEntry: entry, reason: 'entry name is missing' };
    }
    const name = raw.trim();
    if (!name) continue;
    if (name.includes('\0') || _CTRL_CHAR_RE.test(name)) {
      return { ok: false, badEntry: name, reason: 'control or null character in path' };
    }
    if (_ABS_TAR_PATH_RE.test(name)) {
      return { ok: false, badEntry: name, reason: 'absolute path' };
    }
    if (name.split(/[/\\]/).includes('..')) {
      return { ok: false, badEntry: name, reason: 'path traversal (..)' };
    }
  }
  return { ok: true };
}

export function isForbiddenTransferTarget(absDst, { dataDir = '' } = {}) {
  const resolved = path.resolve(String(absDst || '')).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  if (resolved === '/' || _FORBIDDEN_SYSTEM_ROOTS.has(resolved)) return true;
  const firstSeg = `/${resolved.split('/').filter(Boolean)[0] || ''}`;
  if (['/etc', '/proc', '/sys', '/dev', '/boot', '/root', '/bin', '/sbin'].includes(firstSeg)) return true;
  if (/^\/usr(?:\/|$)/.test(resolved) || /^\/lib(?:64)?(?:\/|$)/.test(resolved)) return true;
  if (/(?:^|\/)\.ssh(?:\/|$)/i.test(resolved)) return true;
  if (dataDir) {
    const normData = path.resolve(String(dataDir)).replace(/\\/g, '/').replace(/\/+$/, '');
    if (normData && (resolved === normData || resolved.startsWith(`${normData}/`))) return true;
  }
  return false;
}

export async function handlePeerAiProjectsRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'peer-control') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/peer-ai/')) return false;

  const {
    url, auth = {}, config = {}, saveConfig, sendJson, readJsonBody,
    projectContextManager, projectArchiveManager, modelCatalog, aiPool,
    getPeerSyncSecret
  } = ctx;

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/save') {
    const body = await readJsonBody(req).catch(() => ({}));
    const name = String(body.name || '').trim();
    const projPath = String(body.path || '').trim();
    if (!name || !projPath) {
      sendJson(res, 400, { ok: false, code: 'PROJECT_FOLDER_REQUIRED', error: 'Dự án bắt buộc phải có thư mục trên máy.' });
      return true;
    }
    let absPath = '';
    if (projPath) {
      absPath = path.resolve(projPath);
      if (!fs.existsSync(absPath)) {
        if (body.createIfMissing) fs.mkdirSync(absPath, { recursive: true });
        else { sendJson(res, 400, { error: `Thư mục không tồn tại trên máy ${config.nodeName}: ${absPath}` }); return true; }
      }
      if (!fs.statSync(absPath).isDirectory()) {
        sendJson(res, 400, { error: `Đường dẫn không phải thư mục: ${absPath}` });
        return true;
      }
    }
    const id = body.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `proj-${Date.now()}`;
    const item = { id, name, path: absPath, description: String(body.description || '').trim() };
    if (!Array.isArray(config.projects)) config.projects = [];
    const existingIdx = config.projects.findIndex((p) => p.id === id);
    if (existingIdx >= 0) config.projects[existingIdx] = item;
    else config.projects.push(item);
    saveConfig(config);
    try { projectContextManager.getContext(id, { hostNodeId: config.nodeId, project: item, autoScan: true }); } catch {}
    sendJson(res, 200, { ok: true, project: item, projects: config.projects });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/delete') {
    const body = await readJsonBody(req).catch(() => ({}));
    const projectId = String(body.projectId || '').trim();
    const deleteMode = String(body.deleteMode || 'archive_keep_folder').trim();
    const proj = (config.projects || []).find((p) => p.id === projectId);
    let archive = null;
    if (proj && proj.path && fs.existsSync(proj.path)) {
      try {
        const shouldDeleteOrig = deleteMode === 'archive_and_delete';
        const out = await projectArchiveManager.createProjectArchive({
          projectId: proj.id, projectName: proj.name, projectPath: proj.path,
          hostNodeId: config.nodeId,
          remoteRetentionDays: body.remoteRetentionDays !== undefined ? Number(body.remoteRetentionDays) : undefined,
          deleteOriginal: shouldDeleteOrig,
          confirmProjectName: String(body.confirmProjectName || '').trim()
        });
        archive = out.archive;
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'PROJECT_ARCHIVE_ERROR', error: err.message });
        return true;
      }
    }
    config.projects = (config.projects || []).filter((p) => p.id !== projectId);
    saveConfig(config);
    sendJson(res, 200, { ok: true, deleteMode, archive, projects: config.projects });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/open-folder') {
    const body = await readJsonBody(req).catch(() => ({}));
    const requestedPath = String(body.path || '').trim();
    const archiveId = String(body.archiveId || '').trim();
    const projectId = String(body.projectId || '').trim();
    let allowedPath = '';
    if (archiveId) {
      const arch = projectArchiveManager.listArchives().find((a) => a.id === archiveId);
      allowedPath = arch?.originalPath || '';
    } else if (projectId) {
      const proj = (config.projects || []).find((p) => p.id === projectId);
      allowedPath = proj?.path || '';
    } else if (requestedPath) {
      const absReq = path.resolve(requestedPath);
      const validPaths = new Set([
        ...(config.projects || []).map((p) => p.path ? path.resolve(p.path) : '').filter(Boolean),
        ...projectArchiveManager.listArchives().map((a) => a.originalPath ? path.resolve(a.originalPath) : '').filter(Boolean),
        path.resolve(projectArchiveManager.resolveHostArchiveDir())
      ]);
      if (validPaths.has(absReq)) allowedPath = absReq;
    }
    if (!allowedPath) {
      sendJson(res, 403, { ok: false, code: 'FOLDER_NOT_ALLOWED', error: 'Đường dẫn không thuộc dự án hoặc kho lưu trữ TunLink.' });
      return true;
    }
    try {
      const out = openFolderInOs(allowedPath);
      sendJson(res, 200, out);
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'OPEN_FOLDER_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/transfer-pack') {
    const body = await readJsonBody(req).catch(() => ({}));
    const proj = (config.projects || []).find((p) => p.id === String(body.projectId || '').trim());
    if (!proj) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy dự án trên máy nguồn.' }); return true; }
    try {
      const out = await projectArchiveManager.createProjectArchive({ projectId: proj.id, projectName: proj.name, projectPath: proj.path, hostNodeId: config.nodeId, deleteOriginal: false });
      const buf = fs.readFileSync(out.archive.archivePath);
      try { fs.rmSync(out.archive.archivePath, { force: true }); } catch {}
      sendJson(res, 200, { ok: true, sha256: out.archive.sha256, format: out.archive.format, sizeBytes: out.archive.sizeBytes, base64: buf.toString('base64') });
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/transfer-unpack') {
    const body = await readJsonBody(req).catch(() => ({}));
    const targetPath = String(body.targetPath || '').trim();
    if (!targetPath || !body.base64 || typeof body.base64 !== 'string') { sendJson(res, 400, { ok: false, error: 'Thiếu targetPath hoặc dữ liệu nén hợp lệ.' }); return true; }
    const fmt = body.format === 'tar.zst' ? 'tar.zst' : 'tar.gz';
    const tmpZip = path.join(projectArchiveManager.resolveHostArchiveDir(), `.xfer-${Date.now()}-${crypto.randomBytes(2).toString('hex')}.${fmt}`);
    try {
      fs.mkdirSync(path.dirname(tmpZip), { recursive: true });
      fs.writeFileSync(tmpZip, Buffer.from(body.base64, 'base64'));
      const { computeFileSha256 } = await import('../project-archive.mjs');
      const gotSha = await computeFileSha256(tmpZip);
      if (body.sha256 && gotSha !== body.sha256) {
        sendJson(res, 500, { ok: false, error: 'Lệch SHA-256 khi nhận dự án.' });
        return true;
      }
      const absDst = path.resolve(targetPath);
      if (isForbiddenTransferTarget(absDst, { dataDir: ctx.dataDir || '' })) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_TRANSFER_TARGET', error: `Từ chối giải nén vào thư mục hệ thống hoặc dữ liệu nhạy cảm: ${absDst}` });
        return true;
      }
      if (fs.existsSync(absDst) && fs.readdirSync(absDst).length > 0 && !body.allowMerge) {
        sendJson(res, 409, { ok: false, error: `Thư mục đích không rỗng: ${absDst}` });
        return true;
      }
      const { execFile: ef } = await import('node:child_process');
      const { promisify: pr } = await import('node:util');
      const execTar = pr(ef);
      const listArgs = fmt === 'tar.zst' ? ['--zstd', '-tf', tmpZip] : ['-tzf', tmpZip];
      const { stdout: listing } = await execTar('tar', listArgs, { timeout: 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
      const check = validateTarEntriesSafe(String(listing || '').split(/\r?\n/));
      if (!check.ok) {
        sendJson(res, 400, { ok: false, code: 'UNSAFE_ARCHIVE_ENTRIES', badEntry: check.badEntry, error: `Từ chối gói nén chứa đường dẫn không an toàn (${check.reason}): ${check.badEntry}` });
        return true;
      }
      fs.mkdirSync(absDst, { recursive: true });
      const exArgs = fmt === 'tar.zst' ? ['--zstd', '-xf', tmpZip, '-C', absDst] : ['-xzf', tmpZip, '-C', absDst];
      await execTar('tar', exArgs, { timeout: 10 * 60 * 1000 });
      const nextProj = { id: String(body.projectId || `proj-${Date.now()}`), name: String(body.projectName || body.projectId || 'Project'), path: absDst, description: String(body.description || '') };
      if (!Array.isArray(config.projects)) config.projects = [];
      const idx = config.projects.findIndex((p) => p.id === nextProj.id);
      if (idx >= 0) config.projects[idx] = nextProj;
      else config.projects.push(nextProj);
      saveConfig(config);
      sendJson(res, 200, { ok: true, newPath: absDst, project: nextProj, projects: config.projects, hostNodeId: config.nodeId });
    } catch (err) {
      sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
    } finally {
      try { if (fs.existsSync(tmpZip)) fs.rmSync(tmpZip, { force: true }); } catch {}
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/peer-ai/projects/context') {
    const projectId = String(url.searchParams.get('projectId') || '').trim();
    if (!projectId) { sendJson(res, 400, { ok: false, error: 'Missing projectId' }); return true; }
    sendJson(res, 200, { ok: true, context: projectContextManager.getContext(projectId, { hostNodeId: config.nodeId, autoScan: true }) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/context') {
    const body = await readJsonBody(req).catch(() => ({}));
    const projectId = String(body.projectId || body.id || '').trim();
    if (!projectId) { sendJson(res, 400, { ok: false, error: 'Missing projectId' }); return true; }
    sendJson(res, 200, { ok: true, context: projectContextManager.updateContext(projectId, body, { hostNodeId: config.nodeId }) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/projects/folder') {
    const body = await readJsonBody(req).catch(() => ({}));
    const projectId = String(body.projectId || body.id || '').trim();
    if (!projectId) { sendJson(res, 400, { ok: false, error: 'Missing projectId' }); return true; }
    try {
      const out = await projectContextManager.bindOrRelocateFolderAsync(projectId, {
        targetPath: body.targetPath || body.path || '', mode: body.mode || 'bind',
        createIfMissing: body.createIfMissing !== false, allowMerge: Boolean(body.allowMerge),
        hostNodeId: config.nodeId
      });
      sendJson(res, 200, { ...out, projects: config.projects });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'PROJECT_FOLDER_ERROR', error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/model-catalog/refresh') {
    sendJson(res, 200, await modelCatalog.probeLocalMachine());
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/peer-ai/model-catalog/sync') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { ok: true, merged: modelCatalog.mergeRemoteEntries(body.entries || []) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/peer-ai/worker-lease/apply') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { ok: true, lease: aiPool.applyRemoteWorkerLease({ ...body, nodeId: body.nodeId || config.nodeId, nodeName: body.nodeName || config.nodeName }) });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/peer-ai/accounts/sync') {
    const body = await readJsonBody(req);
    const peerRec = config.trustedPeers?.[auth.peerNodeId];
    sendJson(res, 200, aiPool.importSwarmAccountsSyncPayload(getPeerSyncSecret(peerRec) || config.pairPassword || '', body));
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/peer-ai/providers/sync') {
    const body = await readJsonBody(req);
    const peerRec = config.trustedPeers?.[auth.peerNodeId];
    sendJson(res, 200, aiPool.importSwarmProvidersSyncPayload(getPeerSyncSecret(peerRec) || config.pairPassword || '', body, {
      fallbackSourceNodeId: auth.peerNodeId || '',
      fallbackSourceNodeName: peerRec?.nodeName || auth.peerNodeId || ''
    }));
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/peer-ai/providers/pull') {
    const peerRec = config.trustedPeers?.[auth.peerNodeId];
    const payload = aiPool.exportSwarmProvidersSyncPayload(getPeerSyncSecret(peerRec) || config.pairPassword || '', {
      defaultSourceNodeId: config.nodeId, defaultSourceNodeName: config.nodeName
    });
    sendJson(res, 200, { ok: true, nodeId: config.nodeId, nodeName: config.nodeName, ...payload });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/peer-ai/login-assist') {
    const body = await readJsonBody(req).catch(() => ({}));
    const acc = aiPool.getAccountCredentialsForTrustedUse(body.accountId || body.email || '');
    if (!acc) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản đồng bộ trên máy này.' }); return true; }
    sendJson(res, 200, aiPool.autoSetupCliAccount(acc.id, { targetEngine: body.targetEngine || '' }));
    return true;
  }

  return false;
}
