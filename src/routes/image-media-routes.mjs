/**
 * Modular routes for `POST /api/image-engine/upscale` and `POST /api/image-engine/animate` (I2V).
 * Supports local ComfyUI execution and transparent Hub -> Worker (TunU3080) relay.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveProfileMediaOutputDir } from '../routing/index.mjs';

const SAFE_IMAGE_NAME_RE = /^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i;

function guessMimeFromExt(name = '') {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

export async function resolveSourceImageBuffer({
  imageBase64 = '',
  imageUrl = '',
  mimeType = '',
  generatedImagesDir = '',
  dataDir = '',
  peerFetch = null,
  getSwarmHostProxyTarget = null
} = {}) {
  if (imageBase64) {
    const m = String(imageBase64).match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
    const detectedMime = m ? m[1].toLowerCase() : (mimeType || 'image/png');
    const clean = (m ? m[2] : String(imageBase64)).trim();
    if (!clean) throw new Error('Dữ liệu imageBase64 rỗng.');
    return { buffer: Buffer.from(clean, 'base64'), mimeType: detectedMime };
  }

  const rawUrl = String(imageUrl || '').trim();
  if (!rawUrl) {
    throw new Error('Cần truyền imageUrl hoặc imageBase64.');
  }

  const cleanPath = rawUrl.split('?')[0];
  if (cleanPath.startsWith('/api/ai-pool/images/')) {
    const fileName = decodeURIComponent(cleanPath.slice('/api/ai-pool/images/'.length));
    if (!SAFE_IMAGE_NAME_RE.test(fileName)) {
      throw new Error('Tên file ảnh không hợp lệ.');
    }
    if (generatedImagesDir) {
      const resolved = path.resolve(generatedImagesDir, fileName);
      if (resolved.startsWith(path.resolve(generatedImagesDir) + path.sep) && fs.existsSync(resolved)) {
        return { buffer: fs.readFileSync(resolved), mimeType: mimeType || guessMimeFromExt(fileName) };
      }
    }
    const hostProxy = typeof getSwarmHostProxyTarget === 'function' ? getSwarmHostProxyTarget() : null;
    if (hostProxy?.target && typeof peerFetch === 'function') {
      try {
        const r = await peerFetch(hostProxy.target, `/api/ai-pool/images/${encodeURIComponent(fileName)}`, {
          method: 'GET',
          headers: { 'x-tunlink-chat-proxy': '1' },
          timeoutMs: 25000
        });
        if (r.ok) {
        return {
          buffer: Buffer.from(await r.arrayBuffer()),
          mimeType: String(r.headers?.get?.('content-type') || guessMimeFromExt(fileName))
        };
      }
      } catch (e) {
        throw new Error(`Lỗi fetch ảnh từ host: ${e.message}`);
      }
    }
    throw new Error(`Không tìm thấy ảnh nguồn: ${fileName}`);
  }

  if (cleanPath.startsWith('/api/chat/attachments/') && dataDir) {
    const m = cleanPath.match(/^\/api\/chat\/attachments\/([a-zA-Z0-9_-]+)/);
    if (m) {
      const attId = m[1];
      const mediaDir = path.resolve(dataDir, 'chat-media');
      if (fs.existsSync(mediaDir)) {
        const hit = fs.readdirSync(mediaDir).find((f) => f.startsWith(`${attId}`) && SAFE_IMAGE_NAME_RE.test(f));
        if (hit) {
          return { buffer: fs.readFileSync(path.join(mediaDir, hit)), mimeType: mimeType || guessMimeFromExt(hit) };
        }
      }
    }
  }

  throw new Error('Nguồn ảnh không được hỗ trợ (chỉ chấp nhận ảnh nội bộ TunLink hoặc base64).');
}

export async function handleImageMediaRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (req.method !== 'POST' || (pathname !== '/api/image-engine/upscale' && pathname !== '/api/image-engine/animate')) {
    return false;
  }

  const isAnimate = pathname === '/api/image-engine/animate';
  const {
    sendJson,
    readJsonBody,
    config = {},
    dataDir = '',
    generatedImagesDir = '',
    localImageEngine,
    aiPool,
    getLinkedNodes,
    findLinkedTarget,
    peerFetch,
    getSwarmHostProxyTarget,
    translateViPromptViaOllama,
    swarm,
    matrix,
    selectBestComfyMediaWorker,
    profileSettingsStore,
    profileSessions
  } = ctx;

  let body = {};
  try {
    body = await readJsonBody(req, 32 * 1024 * 1024);
  } catch {
    body = {};
  }

  let src;
  try {
    src = await resolveSourceImageBuffer({
      imageBase64: body.imageBase64 || '',
      imageUrl: body.imageUrl || '',
      mimeType: body.mimeType || '',
      generatedImagesDir,
      dataDir,
      peerFetch,
      getSwarmHostProxyTarget
    });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err?.message || 'Không đọc được ảnh nguồn.' });
    return true;
  }

  const localSummary = localImageEngine?.getSummary
    ? await localImageEngine.getSummary().catch(() => null)
    : null;
  const canRunLocally = Boolean(
    localSummary?.installed
    && (!isAnimate || (Array.isArray(localSummary.installedPresets) && localSummary.installedPresets.some((p) => String(p).toLowerCase() === 'wan2.2-ti2v-5b')))
  );

  let result = null;
  let servedByNodeId = config.nodeId || '';
  let servedByNodeName = config.nodeName || '';

  if (canRunLocally) {
    const flowId = matrix?.beginFlow?.({
      fromNodeId: config.nodeId,
      fromNodeName: config.nodeName,
      toNodeId: config.nodeId,
      toNodeName: `${config.nodeName} (ComfyUI)`,
      actionType: 'image-gen',
      actionLabel: isAnimate ? 'Tạo Video I2V (Wan 2.2)' : `Upscale ${body.targetResolution || '4K'}`,
      engine: 'image-gen',
      model: isAnimate ? 'wan2.2-ti2v-5b' : '4x-UltraSharp.pth'
    });
    try {
      result = isAnimate
        ? await localImageEngine.animateImage({
            imageBuffer: src.buffer,
            mimeType: src.mimeType,
            prompt: body.prompt || '',
            negativePrompt: body.negativePrompt || '',
            aspectRatio: body.aspectRatio || '',
            width: Number(body.width) || 0,
            height: Number(body.height) || 0,
            length: Number(body.length) || 49,
            fps: Number(body.fps) || 24,
            dataDir,
            translateFn: translateViPromptViaOllama
          })
        : await localImageEngine.upscaleImage({
            imageBuffer: src.buffer,
            mimeType: src.mimeType,
            targetResolution: body.targetResolution || '4K',
            targetWidth: Number(body.targetWidth) || 0,
            targetHeight: Number(body.targetHeight) || 0,
            prompt: body.prompt || '',
            negativePrompt: body.negativePrompt || '',
            enableDetailRefine: body.enableDetailRefine !== false,
            dataDir
          });
      if (flowId) matrix?.endFlow?.(flowId, { status: 'done', model: result.model });
    } catch (err) {
      if (flowId) matrix?.endFlow?.(flowId, { status: 'error', detail: err?.message || '' });
      sendJson(res, 502, { ok: false, error: err?.message || 'Lỗi xử lý ComfyUI cục bộ.' });
      return true;
    }
  } else {
    const nodes = typeof getLinkedNodes === 'function'
      ? await getLinkedNodes({ includeHubSiblings: true }).catch(() => [])
      : [];
    const pick = typeof selectBestComfyMediaWorker === 'function'
      ? selectBestComfyMediaWorker(nodes, {
          mediaKind: isAnimate ? 'video' : 'image',
          requestedPreset: isAnimate ? 'wan2.2-ti2v-5b' : '',
          excludeSelf: true
        })
      : null;
    if (!pick?.node) {
      sendJson(res, 503, {
        ok: false,
        error: isAnimate
          ? 'Không tìm thấy worker ComfyUI nào có sẵn Wan 2.2 TI2V-5B trong Swarm.'
          : 'Không tìm thấy worker ComfyUI nào sẵn sàng để upscale ảnh trong Swarm.'
      });
      return true;
    }
    const resolvedPeer = typeof findLinkedTarget === 'function' ? findLinkedTarget(pick.node.nodeId, null) : null;
    if (!resolvedPeer || resolvedPeer.isSelf || typeof peerFetch !== 'function') {
      sendJson(res, 503, { ok: false, error: 'Không thể kết nối tới worker ComfyUI.' });
      return true;
    }
    const flowId = matrix?.beginFlow?.({
      fromNodeId: config.nodeId,
      fromNodeName: config.nodeName,
      toNodeId: pick.node.nodeId,
      toNodeName: `${pick.node.nodeName} (ComfyUI)`,
      actionType: 'image-gen',
      actionLabel: isAnimate ? `I2V qua ${pick.node.nodeName}` : `Upscale ${body.targetResolution || '4K'} qua ${pick.node.nodeName}`,
      engine: 'image-gen',
      model: isAnimate ? 'wan2.2-ti2v-5b' : '4x-UltraSharp.pth'
    });
    try {
      const relayPayload = {
        ...body,
        imageUrl: '',
        imageBase64: src.buffer.toString('base64'),
        mimeType: src.mimeType,
        includeBase64: true,
        appendToChat: false
      };
      const rRes = await peerFetch(resolvedPeer, pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(relayPayload),
        timeoutMs: 360000
      });
      const rData = await rRes.json().catch(() => ({}));
      if (!rRes.ok || !rData?.ok) {
        throw new Error(rData?.error || `HTTP ${rRes.status}`);
      }
      result = rData;
      servedByNodeId = pick.node.nodeId;
      servedByNodeName = pick.node.nodeName;
      if (flowId) matrix?.endFlow?.(flowId, { status: 'done', model: result.model });
    } catch (err) {
      if (flowId) matrix?.endFlow?.(flowId, { status: 'error', detail: err?.message || '' });
      sendJson(res, 502, { ok: false, error: `Relay tới ${pick.node.nodeName} thất bại: ${err?.message || ''}` });
      return true;
    }
  }

  let saved = null;
  if (result?.base64 && aiPool?.saveGeneratedImageBase64) {
    saved = aiPool.saveGeneratedImageBase64({
      base64: result.base64,
      mimeType: result.mimeType || (isAnimate ? 'video/mp4' : 'image/png')
    });
  }
  const activeProfileId = profileSessions?.resolveActiveProfileFromRequest?.(req, { body, url: ctx.url })
    || String(body.profileSlug || body.profileId || 'default').trim().toLowerCase()
    || 'default';
  let workspaceFilePath = '';
  if (result?.base64 && profileSettingsStore?.getProfileWorkspaceSnapshot) {
    try {
      const wsSnap = profileSettingsStore.getProfileWorkspaceSnapshot(activeProfileId);
      const outDir = resolveProfileMediaOutputDir({
        workspaceRoot: wsSnap.workspace.workspaceRoot,
        projectSlug: body.projectSlug || wsSnap.workspace.activeProjectSlug || '',
        mediaKind: isAnimate ? 'video' : 'image',
        quickMedia: Boolean(body.quickMedia || (!body.projectSlug && !wsSnap.workspace.activeProjectSlug))
      });
      const targetName = saved?.fileName || `${isAnimate ? 'i2v' : 'upscale'}_${Date.now()}.${isAnimate ? 'mp4' : 'png'}`;
      workspaceFilePath = path.join(outDir, targetName);
      fs.writeFileSync(workspaceFilePath, Buffer.from(result.base64, 'base64'));
    } catch {}
  }
  let mediaUrl = saved?.imageUrl || result?.imageUrl || '';
  let fileName = saved?.fileName || result?.fileName || '';
  const targetConvId = String(body.conversationId || '').trim();
  let persistedConvId = targetConvId;
  let persistedOnHub = false;
  let appendedMsg = null;

  if (body.appendToChat !== false && (mediaUrl || result?.base64)) {
    const dimsTxt = result.width && result.height ? `${result.width}×${result.height}` : '';
    const refineNote = result.detailRefined ? ' + Img2Img Detail Refine' : '';
    const senderLabel = `🤖 ${servedByNodeName || 'ComfyUI'}`;
    const replyTemplate = isAnimate
      ? `🎬 **Đã tạo video I2V thành công** (\`wan2.2-ti2v-5b\`${dimsTxt ? ` • ${dimsTxt}` : ''}${servedByNodeName ? ` qua **${servedByNodeName}**` : ''}):\n\n[Xem/Tải video I2V](__MEDIA_URL__)`
      : `✨ **Đã upscale ảnh ${result.resolutionBadge || body.targetResolution || '4K'}** (${dimsTxt || 'HD'} • \`${result.model || '4x-UltraSharp.pth'}\`${refineNote}${servedByNodeName ? ` qua **${servedByNodeName}**` : ''}):\n\n![Upscale ${result.resolutionBadge || body.targetResolution || '4K'}](__MEDIA_URL__)`;
    const msgMeta = {
      status: 'done',
      engine: 'image-gen',
      model: result.model || '',
      resolutionBadge: result.resolutionBadge || (isAnimate ? 'VIDEO' : ''),
      width: result.width || 0,
      height: result.height || 0,
      detailRefined: Boolean(result.detailRefined)
    };

    const hostProxy = typeof getSwarmHostProxyTarget === 'function' ? getSwarmHostProxyTarget() : null;
    if (hostProxy?.target && typeof peerFetch === 'function') {
      try {
        const syncRes = await peerFetch(hostProxy.target, '/api/chat/media-result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-tunlink-chat-proxy': '1' },
          body: JSON.stringify({
            conversationId: targetConvId,
            profileSlug: activeProfileId,
            base64: result.base64 || '',
            mimeType: result.mimeType || (isAnimate ? 'video/mp4' : 'image/png'),
            fileName,
            mediaUrl,
            text: replyTemplate,
            sender: senderLabel,
            meta: msgMeta
          }),
          timeoutMs: 30000
        });
        const syncData = await syncRes.json().catch(() => ({}));
        if (syncRes.ok && syncData?.ok) {
          persistedOnHub = true;
          persistedConvId = syncData.conversationId || targetConvId;
          mediaUrl = syncData.imageUrl || mediaUrl;
          fileName = syncData.fileName || fileName;
          appendedMsg = syncData.message || null;
        }
      } catch {}
    }

    if (!persistedOnHub && typeof swarm?.appendChat === 'function') {
      const fallbackConvId = targetConvId
        || (typeof swarm?.getConversations === 'function'
          ? (swarm.getConversations({ profileSlug: activeProfileId })?.find((c) => !c.archived)?.id || swarm.getConversations({ profileSlug: activeProfileId })?.[0]?.id || '')
          : '')
        || 'conv-default';
      persistedConvId = fallbackConvId;
      const finalText = replyTemplate.replace(/__MEDIA_URL__/g, mediaUrl);
      appendedMsg = swarm.appendChat({
        conversationId: fallbackConvId,
        profileSlug: activeProfileId,
        role: 'assistant',
        sender: senderLabel,
        text: finalText,
        meta: { ...msgMeta, mediaUrl, persistedOnHub: true }
      });
      persistedOnHub = true;
    }
  }

  sendJson(res, 200, {
    ...result,
    base64: body.includeBase64 ? result.base64 : undefined,
    imageUrl: mediaUrl,
    videoUrl: isAnimate ? mediaUrl : undefined,
    fileName,
    conversationId: persistedConvId,
    persistedOnHub,
    message: appendedMsg,
    profileId: activeProfileId,
    workspaceFilePath,
    servedByNodeId,
    servedByNodeName
  });
  return true;
}
