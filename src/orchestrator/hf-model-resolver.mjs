const QUANT_PRIORITY_ORDER = [
  'UD-Q4_K_XL',
  'Q4_K_M',
  'Q4_K_S',
  'UD-IQ4_NL',
  'UD-IQ4_XS',
  'IQ4_XS',
  'MXFP4_MOE',
  'IQ2_M',
  'IQ2_S',
  'IQ2_XS',
  'IQ2_XXS',
  'Q3_K_M',
  'UD-Q3_K_XL',
  'Q3_K_S',
  'IQ1_M'
];

function extractQuantTagFromGgufPath(filePath = '') {
  return String(filePath).match(/[-.]((?:UD-)?(?:I?Q\d[A-Za-z0-9_]*|MXFP4[A-Za-z0-9_]*|BF16|F16))\.gguf$/i)?.[1] || '';
}

async function fetchWithTimeout(fetchImpl, url, opts = {}, timeoutMs = 12000, extSignal = null) {
  const ac = new AbortController();
  const onExt = () => {
    try { ac.abort(extSignal?.reason || new Error('Aborted')); } catch {}
  };
  if (extSignal) {
    if (extSignal.aborted) onExt();
    else extSignal.addEventListener('abort', onExt, { once: true });
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        try { ac.abort(new Error(`Timeout after ${timeoutMs}ms`)); } catch {}
      }, timeoutMs)
    : null;
  try {
    return await fetchImpl(url, { ...opts, signal: ac.signal });
  } finally {
    if (timer) clearTimeout(timer);
    if (extSignal) {
      try { extSignal.removeEventListener('abort', onExt); } catch {}
    }
  }
}

export async function validateAndNormalizeHuggingFacePullRef(
  rawRef = '',
  { targetVramGb = 0, fetchImpl = fetch, timeoutMs = 12000, signal = null } = {}
) {
  let cleaned = String(rawRef || '').trim();
  cleaned = cleaned.replace(/^https?:\/\/(?:www\.)?huggingface\.co\//i, '').replace(/^hf\.co\//i, '').replace(/\.git$/i, '');
  const [repoPart, tagPart = ''] = cleaned.split(':');
  const [owner, repo] = String(repoPart || '').split('/');
  if (!owner || !repo) {
    return { ok: false, reason: `Tên repo Hugging Face không hợp lệ: ${rawRef}` };
  }
  const repoId = `${owner}/${repo}`;
  const reqHeaders = { Accept: 'application/vnd.docker.distribution.manifest.v2+json' };

  if (tagPart) {
    try {
      const mRes = await fetchWithTimeout(
        fetchImpl,
        `https://huggingface.co/v2/${repoId}/manifests/${encodeURIComponent(tagPart)}`,
        { headers: reqHeaders },
        timeoutMs,
        signal
      );
      if (mRes && mRes.ok) {
        return {
          ok: true,
          pullRef: `hf.co/${repoId}:${tagPart}`,
          repoId,
          tag: tagPart,
          sizeGb: null,
          autoPicked: false
        };
      }
    } catch (err) {
      if (signal?.aborted) {
        return { ok: false, reason: 'Đã hủy kiểm tra Hugging Face.' };
      }
    }
  }

  let treeJson = null;
  try {
    const tRes = await fetchWithTimeout(
      fetchImpl,
      `https://huggingface.co/api/models/${repoId}/tree/main?recursive=true`,
      {},
      timeoutMs,
      signal
    );
    if (!tRes || !tRes.ok) {
      return {
        ok: false,
        reason: `Không truy cập được repo Hugging Face "${repoId}" (HTTP ${tRes?.status || 'network'}).`
      };
    }
    treeJson = await tRes.json();
  } catch (err) {
    return { ok: false, reason: `Lỗi/quá thời gian kiểm tra repo "${repoId}": ${err?.message || 'timeout'}` };
  }

  const AUX_GGUF_RE = /(?:^|\/)(?:mmproj|ngram|engram|draft|mtp)\b|(?:[-_.](?:mmproj|ngram|engram|ple|mtp|draft)(?:[-_.]|\.gguf))/i;
  const files = Array.isArray(treeJson) ? treeJson : [];
  const allGgufs = files.filter((f) => f && typeof f.path === 'string' && /\.gguf$/i.test(f.path) && !AUX_GGUF_RE.test(f.path));
  if (allGgufs.length === 0) {
    return {
      ok: false,
      reason: `Repo "${repoId}" không chứa file .gguf chính có thể chạy độc lập (chỉ có safetensors/Quark hoặc file phụ trợ ngram/engram/mmproj).`
    };
  }

  const singleGgufs = allGgufs.filter((f) => !/-0000\d-of-0000\d\.gguf$/i.test(f.path));
  if (singleGgufs.length === 0) {
    return {
      ok: false,
      reason: `Repo "${repoId}" chỉ có file GGUF chia mảnh (-00001-of-00002.gguf), hiện Ollama hf.co chỉ hỗ trợ tải trực tiếp file GGUF đơn.`
    };
  }

  const vramGb = Number(targetVramGb) || 0;
  const budgetBytes = vramGb > 0 ? Math.max(4, vramGb - 1.5) * 1024 * 1024 * 1024 : Infinity;
  const annotated = singleGgufs
    .map((f) => {
      const tag = extractQuantTagFromGgufPath(f.path);
      const sizeBytes = Number(f.size) || 0;
      const rank = tag ? QUANT_PRIORITY_ORDER.findIndex((q) => q.toLowerCase() === tag.toLowerCase()) : -1;
      return { path: f.path, tag, sizeBytes, rank };
    })
    .filter((item) => Boolean(item.tag));

  const withinBudget = annotated.filter((item) => item.sizeBytes <= 0 || item.sizeBytes <= budgetBytes);
  const pool = withinBudget.length > 0 ? withinBudget : [...annotated].sort((a, b) => a.sizeBytes - b.sizeBytes);
  pool.sort((a, b) => {
    const ra = a.rank >= 0 ? a.rank : 999;
    const rb = b.rank >= 0 ? b.rank : 999;
    if (ra !== rb) return ra - rb;
    return b.sizeBytes - a.sizeBytes;
  });

  for (const cand of pool.slice(0, 6)) {
    if (signal?.aborted) return { ok: false, reason: 'Đã hủy kiểm tra Hugging Face.' };
    try {
      const mRes = await fetchWithTimeout(
        fetchImpl,
        `https://huggingface.co/v2/${repoId}/manifests/${encodeURIComponent(cand.tag)}`,
        { headers: reqHeaders },
        timeoutMs,
        signal
      );
      if (mRes && mRes.ok) {
        const sizeGb = cand.sizeBytes > 0 ? Number((cand.sizeBytes / (1024 ** 3)).toFixed(2)) : null;
        return {
          ok: true,
          pullRef: `hf.co/${repoId}:${cand.tag}`,
          repoId,
          tag: cand.tag,
          sizeGb,
          fitsVram: cand.sizeBytes <= budgetBytes,
          autoPicked: cand.tag.toLowerCase() !== String(tagPart || '').toLowerCase()
        };
      }
    } catch {}
  }

  return {
    ok: false,
    reason: `Repo "${repoId}" có file GGUF nhưng không hỗ trợ kéo trực tiếp qua Ollama (hf.co registry manifest 400).`
  };
}

export async function searchHuggingFaceGgufModels(
  searchQuery = '',
  { preferredQuant = '', targetVramGb = 0, fetchImpl = fetch, timeoutMs = 12000, signal = null } = {}
) {
  const cleanQuery = String(searchQuery || '').trim();
  if (!cleanQuery) {
    return { ok: false, reason: 'Thiếu tên model cần tìm trên Hugging Face.', suggestions: [] };
  }
  const quantTag = String(preferredQuant || '').trim();
  const wantsImageOrAudio = /\b(?:image|flux|sdxl|whisper|tts|audio|embed)\b/i.test(cleanQuery);
  const searchTerm = /\bgguf\b/i.test(cleanQuery) ? cleanQuery : `${cleanQuery} GGUF`;
  const searchUrls = [];
  if (/^UD-/i.test(quantTag)) {
    searchUrls.push(`https://huggingface.co/api/models?search=${encodeURIComponent(searchTerm)}&author=unsloth&sort=downloads&direction=-1&limit=10`);
  }
  searchUrls.push(`https://huggingface.co/api/models?search=${encodeURIComponent(searchTerm)}&filter=gguf&sort=downloads&direction=-1&limit=10`);

  const repoIds = [];
  const seenRepos = new Set();
  for (const sUrl of searchUrls) {
    if (signal?.aborted) return { ok: false, reason: 'Đã hủy tìm model trên Hugging Face.', suggestions: [] };
    try {
      const sRes = await fetchWithTimeout(fetchImpl, sUrl, {}, timeoutMs, signal);
      if (!sRes || !sRes.ok) continue;
      const list = await sRes.json().catch(() => []);
      for (const item of Array.isArray(list) ? list : []) {
        const id = String(item?.id || '').trim();
        if (!id || !id.includes('/') || seenRepos.has(id)) continue;
        if (!wantsImageOrAudio && /(?:^|[-_/])(?:image|flux|sdxl|whisper|tts|kokoro|embed)(?:[-_/]|$)/i.test(id)) continue;
        seenRepos.add(id);
        repoIds.push(id);
      }
    } catch {}
    if (repoIds.length >= 6) break;
  }

  if (repoIds.length === 0) {
    return {
      ok: false,
      reason: `Không tìm thấy repo Hugging Face GGUF phù hợp cho "${cleanQuery}" (hoặc mạng Hugging Face đang gián đoạn).`,
      suggestions: []
    };
  }

  const skippedNotes = [];
  let bestExactAlt = null;
  let bestFallback = null;
  for (const repoId of repoIds.slice(0, 4)) {
    if (signal?.aborted) return { ok: false, reason: 'Đã hủy tìm model trên Hugging Face.', suggestions: [] };
    const candidateRef = quantTag ? `${repoId}:${quantTag}` : repoId;
    const val = await validateAndNormalizeHuggingFacePullRef(candidateRef, {
      targetVramGb,
      fetchImpl,
      timeoutMs,
      signal
    });
    if (!val.ok) {
      skippedNotes.push(`${repoId}: ${val.reason}`);
      continue;
    }
    const exactQuant = quantTag && String(val.tag || '').toLowerCase() === quantTag.toLowerCase();
    if (exactQuant && val.fitsVram !== false) {
      return { ...val, skippedNotes, suggestions: repoIds.slice(0, 4) };
    }
    if (exactQuant && !bestExactAlt) {
      bestExactAlt = { ...val, skippedNotes: [...skippedNotes], suggestions: repoIds.slice(0, 4) };
    } else if (!bestFallback) {
      if (quantTag) {
        skippedNotes.push(`${repoId} không có file đơn ${quantTag} vừa VRAM — có bản ${val.tag}`);
      }
      bestFallback = { ...val, skippedNotes: [...skippedNotes], suggestions: repoIds.slice(0, 4) };
    }
  }

  if (bestExactAlt) return bestExactAlt;
  if (bestFallback) return bestFallback;

  return {
    ok: false,
    reason: `Đã kiểm tra ${Math.min(4, repoIds.length)} repo "${cleanQuery}" nhưng chưa repo nào hỗ trợ kéo đơn file qua Ollama (${skippedNotes[0] || 'manifest không tương thích'}).`,
    suggestions: repoIds.slice(0, 4)
  };
}
