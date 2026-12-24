/* =====================================================================
   TunLink Dedicated Model Discovery & Filter Page (/models/discover)
   ===================================================================== */
(function () {
  'use strict';

  const RUNTIME_LABELS = {
    ollama: '🦙 Ollama',
    strata: '⚡ Strata',
    basalt: '🪨 Basalt',
    llama_cpp: '🧩 llama.cpp',
    vllm: '🚀 vLLM',
    mlx: '🍎 MLX'
  };

  const state = {
    q: '',
    category: 'all',
    sort: 'recent',
    runtime: 'all',
    vram: 'all',
    source: 'all',
    nodeId: '',
    nodes: [],
    targetNode: null,
    results: [],
    onlineSources: {},
    loading: false,
    pollTimer: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('disc-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 4500);
  }

  function getSlotPrefix() {
    const m = /^(\/\d+)(?:\/|$)/.exec(window.location.pathname || '');
    return m ? m[1] : '';
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    if (res.status === 401) {
      window.location.href = `${getSlotPrefix()}/`;
      throw new Error('Phiên đăng nhập đã hết hạn');
    }
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  function readUrlParams() {
    const sp = new URLSearchParams(window.location.search || '');
    state.q = (sp.get('q') || '').trim();
    state.category = sp.get('category') || 'all';
    state.sort = sp.get('sort') || 'recent';
    state.runtime = sp.get('runtime') || 'all';
    state.vram = sp.get('vram') || 'all';
    state.source = sp.get('source') || 'all';
    state.nodeId = sp.get('nodeId') || '';
  }

  function syncUrlAndControls() {
    const input = $('disc-search-input');
    if (input) input.value = state.q;
    if ($('disc-filter-sort')) $('disc-filter-sort').value = state.sort;
    if ($('disc-filter-runtime')) $('disc-filter-runtime').value = state.runtime;
    if ($('disc-filter-vram')) $('disc-filter-vram').value = state.vram;
    if ($('disc-filter-source')) $('disc-filter-source').value = state.source;

    document.querySelectorAll('#disc-quick-chips .disc-chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.cat === state.category);
    });

    const sp = new URLSearchParams();
    if (state.q) sp.set('q', state.q);
    if (state.category !== 'all') sp.set('category', state.category);
    if (state.sort !== 'recent') sp.set('sort', state.sort);
    if (state.runtime !== 'all') sp.set('runtime', state.runtime);
    if (state.vram !== 'all') sp.set('vram', state.vram);
    if (state.source !== 'all') sp.set('source', state.source);
    if (state.nodeId) sp.set('nodeId', state.nodeId);
    const qs = sp.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    try {
      window.history.replaceState(null, '', nextUrl);
    } catch { /* ignore */ }
  }

  function renderNodeSelector() {
    const sel = $('disc-target-node');
    const hw = $('disc-target-hw');
    if (!sel) return;

    const nodes = Array.isArray(state.nodes) ? state.nodes : [];
    const onlineNodes = nodes.filter((n) => n.online);
    const offlineNodes = nodes.filter((n) => !n.online);

    const fmtOpt = (n) => {
      const vramGb = Number(n.vramGb ?? n.gpu?.vramGb ?? 0);
      const hwLabel = vramGb > 0 ? `${vramGb.toFixed(0)}GB VRAM` : `${Math.round(n.ramGb || 0)}GB RAM`;
      return `<option value="${esc(n.nodeId)}">${esc(n.nodeName)} (${hwLabel})${n.online ? '' : ' [Offline]'}</option>`;
    };

    let html = '';
    if (onlineNodes.length > 0) {
      html += `<optgroup label="🟢 Đang Online (${onlineNodes.length})">${onlineNodes.map(fmtOpt).join('')}</optgroup>`;
    }
    if (offlineNodes.length > 0) {
      html += `<optgroup label="📦 Đang Offline (${offlineNodes.length})">${offlineNodes.map(fmtOpt).join('')}</optgroup>`;
    }
    if (!html) {
      html = '<option value="">(Chưa phát hiện máy)</option>';
    }

    if (sel.dataset.fp !== html) {
      sel.dataset.fp = html;
      sel.innerHTML = html;
    }

    if (state.nodeId && nodes.some((n) => n.nodeId === state.nodeId)) {
      sel.value = state.nodeId;
    } else if (state.targetNode?.nodeId && nodes.some((n) => n.nodeId === state.targetNode.nodeId)) {
      state.nodeId = state.targetNode.nodeId;
      sel.value = state.nodeId;
    } else if (onlineNodes.length > 0) {
      state.nodeId = onlineNodes[0].nodeId;
      sel.value = state.nodeId;
    }

    const activeNode = nodes.find((n) => n.nodeId === sel.value) || state.targetNode;
    if (hw && activeNode) {
      const gpuName = activeNode.gpuName || activeNode.gpu?.name || 'CPU';
      const vramGb = Number(activeNode.vramGb ?? activeNode.gpu?.vramGb ?? 0);
      hw.textContent = `${gpuName} • ${vramGb > 0 ? `${vramGb.toFixed(0)}GB VRAM` : `${Math.round(activeNode.ramGb || 0)}GB RAM`}`;
    }
  }

  function fmtCount(n) {
    const val = Number(n) || 0;
    if (val >= 1000000) return `${(val / 1000000).toFixed(1)}M`;
    if (val >= 1000) return `${(val / 1000).toFixed(1)}K`;
    return val > 0 ? String(val) : '';
  }

  function fmtDate(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleDateString('vi-VN', { month: 'short', year: 'numeric' });
    } catch {
      return '';
    }
  }

  function renderResults() {
    const grid = $('disc-results-grid');
    const summary = $('disc-result-summary');
    const srcStatus = $('disc-source-status');
    if (!grid) return;

    const targetName = state.targetNode?.nodeName || 'máy đích';
    if (summary) {
      summary.innerHTML = `Tìm thấy <strong>${state.results.length}</strong> model phù hợp • Đang đo độ khớp cho <strong>${esc(targetName)}</strong>`;
    }
    if (srcStatus) {
      const ollState = state.onlineSources?.ollama ? '🟢 Online' : '⚪ Cache';
      const hfState = state.onlineSources?.huggingface ? '🟢 Online' : '⚪ Cache';
      srcStatus.textContent = `Ollama: ${ollState} • Hugging Face: ${hfState}`;
    }

    if (!state.results || state.results.length === 0) {
      grid.innerHTML = '<div class="disc-empty">Không tìm thấy model phù hợp với bộ lọc hiện tại. Bạn có thể nới bộ lọc VRAM/Môi trường hoặc nhập trực tiếp tên model ở ô Tải ngay phía trên.</div>';
      return;
    }

    grid.innerHTML = state.results.map((item) => {
      const name = String(item.name || '');
      const fit = item.compatibility || 'unknown';
      const fitCls = (fit === 'optimal' || fit === 'fits_vram')
        ? 'fit-vram'
        : (fit === 'partial' || fit === 'fits_ram')
        ? 'fit-hybrid'
        : (fit === 'heavy' || fit === 'too_large')
        ? 'fit-heavy'
        : 'fit-unknown';
      const fitLabel = item.compatibilityLabel || ((fit === 'optimal' || fit === 'fits_vram') ? '✅ Vừa VRAM' : ((fit === 'partial' || fit === 'fits_ram') ? '⚠️ Chạy RAM' : ((fit === 'heavy' || fit === 'too_large') ? '❌ Quá nặng' : 'ℹ️ Chưa rõ')));
      const runtimes = Array.isArray(item.supportedRuntimes) ? item.supportedRuntimes : ['ollama'];
      const rec = item.recommendedConfig || null;
      const srcNorm = String(item.source || '').toLowerCase();
      const srcTag = srcNorm === 'huggingface'
        ? '🤗 Hugging Face'
        : (srcNorm === 'ollama.com' || srcNorm === 'ollama')
        ? '🦙 Ollama Library'
        : '⭐ Tuyển chọn';
      const dlTxt = fmtCount(item.downloads);
      const dateTxt = fmtDate(item.releasedAt);
      const installed = Boolean(item.installedOnTarget);

      return `
        <article class="disc-card">
          <div>
            <div class="disc-card-top">
              <div>
                <div class="disc-model-title">${esc(name)}</div>
                <div class="disc-tags">
                  ${item.isNew ? '<span class="disc-tag is-new">🆕 Mới</span>' : ''}
                  <span class="disc-tag is-src">${esc(srcTag)}</span>
                  ${item.parameterSize ? `<span class="disc-tag">${esc(item.parameterSize)}</span>` : ''}
                  ${item.sizeGb > 0 ? `<span class="disc-tag">💾 ~${Number(item.sizeGb).toFixed(item.sizeGb >= 10 ? 0 : 1)} GB</span>` : ''}
                  ${item.minVramGb > 0 ? `<span class="disc-tag">🎮 VRAM ≥ ${item.minVramGb}GB</span>` : ''}
                  ${dlTxt ? `<span class="disc-tag">⬇ ${esc(dlTxt)}</span>` : ''}
                  ${dateTxt ? `<span class="disc-tag">📅 ${esc(dateTxt)}</span>` : ''}
                </div>
              </div>
              <span class="disc-fit-pill ${fitCls}">${esc(fitLabel)}</span>
            </div>

            ${item.description ? `<p class="disc-desc" style="margin-top:8px;">${esc(item.description)}</p>` : ''}

            <div class="disc-tags" style="margin-top:8px;">
              ${runtimes.map((rt) => `<span class="disc-tag is-rt">${esc(RUNTIME_LABELS[rt] || rt)}</span>`).join('')}
            </div>

            ${rec?.summary ? `
              <div class="disc-config-box" style="margin-top:8px;">
                <div><strong>⚙️ Config tối ưu:</strong> ${esc(rec.summary)}</div>
              </div>` : ''}
          </div>

          <div class="disc-card-footer">
            <span class="muted" style="font-size:0.75rem;">Đích: <strong>${esc(targetName)}</strong></span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${rec ? `<button type="button" class="btn btn-ghost btn-xs" data-disc-action="apply-config" data-model="${esc(name)}" data-runtime="${esc(rec.recommendedRuntime || 'ollama')}" ${!state.targetNode?.online ? 'disabled' : ''}>⚡ Config tối ưu</button>` : ''}
              <button type="button" class="btn ${installed ? 'btn-ghost' : 'btn-primary'} btn-xs" data-disc-action="pull-model" data-model="${esc(name)}" ${installed || !state.nodeId ? 'disabled' : ''}>
                ${installed ? '✅ Đã cài sẵn' : '⬇️ Tải & Khóa'}
              </button>
            </div>
          </div>
        </article>`;
    }).join('');
  }

  async function fetchDiscover(force = false) {
    if (state.loading) return;
    state.loading = true;
    syncUrlAndControls();

    const grid = $('disc-results-grid');
    if (grid && state.results.length === 0) {
      grid.innerHTML = '<div class="disc-empty">🔍 Đang tìm &amp; tổng hợp Model Local AI mới nhất...</div>';
    }

    try {
      const qs = new URLSearchParams({
        q: state.q,
        category: state.category,
        sort: state.sort,
        runtime: state.runtime,
        vram: state.vram,
        source: state.source
      });
      if (state.nodeId) qs.set('nodeId', state.nodeId);
      if (force) qs.set('force', '1');

      const data = await apiJson(`/api/model-lab/discover?${qs.toString()}`);
      state.nodes = Array.isArray(data.nodes) ? data.nodes : [];
      state.targetNode = data.targetNode || state.targetNode;
      if (!state.nodeId && state.targetNode?.nodeId) {
        state.nodeId = state.targetNode.nodeId;
      }
      state.onlineSources = data.onlineSources || {};
      state.results = Array.isArray(data.results) ? data.results : [];

      renderNodeSelector();
      renderResults();
    } catch (err) {
      if (grid) {
        grid.innerHTML = `<div class="disc-empty">⚠️ Lỗi tìm kiếm model: ${esc(err.message)}</div>`;
      }
    } finally {
      state.loading = false;
    }
  }

  async function pullModel(modelName) {
    const clean = String(modelName || '').trim();
    if (!clean) {
      toast('⚠️ Vui lòng nhập tên hoặc link model cần tải.');
      return;
    }
    if (!state.nodeId) {
      toast('⚠️ Vui lòng chọn máy đích ở phía trên.');
      return;
    }
    const lock = Boolean($('disc-opt-lock')?.checked ?? true);
    const autoBenchmark = Boolean($('disc-opt-bench')?.checked);
    const targetName = state.targetNode?.nodeName || state.nodeId;
    toast(`⬇️ Đang chuẩn bị tải "${clean}" cho ${targetName}...`);
    try {
      const out = await apiJson('/api/model-lab/pull', {
        method: 'POST',
        body: JSON.stringify({
          nodeId: state.nodeId,
          targetNodeId: state.nodeId,
          model: clean,
          lock,
          autoLock: lock,
          lockOnDownload: lock,
          autoBenchmark,
          benchmarkAfter: autoBenchmark
        })
      });
      if (!out || out.ok === false || out.pull?.status === 'error') {
        throw new Error(out?.error || out?.pull?.error || 'Ollama từ chối tải model.');
      }
      toast(`✅ Ollama đã nhận lệnh tải "${clean}" về ${targetName}${lock ? ' (🔒 Tự khóa Top-3)' : ''}!`);
      await refreshLiveJobs();
      scheduleJobPoll();
    } catch (err) {
      toast(`❌ Lỗi tải model: ${err.message}`);
    }
  }

  async function applyOptimalConfig(modelName, runtime) {
    if (!state.nodeId || !modelName) return;
    const item = state.results.find((r) => r.name === modelName);
    const rec = item?.recommendedConfig;
    if (!rec) {
      toast('⚠️ Không có thông số config tối ưu cho model này.');
      return;
    }
    const effRt = runtime || rec.recommendedRuntime || 'ollama';
    const targetName = state.targetNode?.nodeName || state.nodeId;
    toast(`⚡ Đang áp dụng Config tối ưu (${effRt}) lên ${targetName}...`);
    try {
      const payload = {
        targetNodeId: state.nodeId,
        section: effRt
      };
      if (rec.ollama) {
        payload.ollamaNumCtx = rec.ollama.numCtx;
        payload.ollama = {
          numCtx: rec.ollama.numCtx,
          kvCacheType: rec.ollama.kvCacheType,
          flashAttention: rec.ollama.flashAttention,
          maxLoadedModels: rec.ollama.maxLoadedModels,
          keepAlive: rec.ollama.keepAlive
        };
        if (rec.ollama.cudaVisibleDevices != null) {
          payload.ollama.cudaVisibleDevices = rec.ollama.cudaVisibleDevices;
        }
      }
      if (effRt === 'strata' && rec.strata) payload.strata = { ...rec.strata };
      if (effRt === 'basalt' && rec.basalt) payload.basalt = { ...rec.basalt };
      await apiJson('/api/ai-control/local-ai-config', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      toast(`✅ Đã áp dụng Config tối ưu (${rec.summary || effRt}) lên ${targetName}!`);
    } catch (err) {
      toast(`❌ Không thể áp dụng Config tối ưu: ${err.message}`);
    }
  }

  function isJobActive(status) {
    const s = String(status || '').toLowerCase();
    return ['running', 'pending', 'queued', 'starting', 'transferring', 'pulling', 'benchmarking', 'in_progress', 'active'].includes(s);
  }

  function renderLiveJobs(data) {
    const box = $('disc-live-jobs');
    if (!box) return;
    const all = [
      ...(Array.isArray(data?.pulls) ? data.pulls.map((j) => ({ ...j, _kind: 'pull' })) : []),
      ...(Array.isArray(data?.transfers) ? data.transfers.map((j) => ({ ...j, _kind: 'transfer' })) : []),
      ...(Array.isArray(data?.benchmarks) ? data.benchmarks.map((j) => ({ ...j, _kind: 'benchmark' })) : [])
    ];
    const recent = all.filter((j) => isJobActive(j.status) || (j.completedAt && Date.now() - Date.parse(j.completedAt) < 25000));
    if (recent.length === 0) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = recent.slice(0, 4).map((j) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(j.progress ?? j.percent ?? 0))));
      const target = j.targetNodeName || j.nodeName || j.targetNodeId || j.nodeId || '';
      const active = isJobActive(j.status);
      return `
        <div class="disc-job-card">
          <div class="disc-job-head">
            <span>${active ? '⏳' : (j.status === 'failed' ? '❌' : '✅')} <strong>${esc(j.model || 'Model')}</strong> → ${esc(target)}</span>
            <span><strong>${pct}%</strong> • ${esc(j.message || j.status || '')}</span>
          </div>
          <div class="disc-progress-bar"><span style="width:${pct}%"></span></div>
        </div>`;
    }).join('');
  }

  async function refreshLiveJobs() {
    try {
      const data = await apiJson('/api/model-lab/jobs');
      renderLiveJobs(data);
      const hasActive = [
        ...(data.pulls || []),
        ...(data.transfers || []),
        ...(data.benchmarks || [])
      ].some((j) => isJobActive(j.status));
      return hasActive;
    } catch {
      return false;
    }
  }

  function scheduleJobPoll() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(async () => {
      const active = await refreshLiveJobs();
      if (active) {
        scheduleJobPoll();
      } else {
        await fetchDiscover(false);
      }
    }, 2500);
  }

  function bindEvents() {
    const slotPrefix = getSlotPrefix();
    const backLink = $('disc-back-lab');
    if (backLink) backLink.href = `${slotPrefix}/models`;

    $('disc-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      state.q = ($('disc-search-input')?.value || '').trim();
      fetchDiscover(false);
    });

    $('disc-quick-chips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.disc-chip[data-cat]');
      if (!btn) return;
      state.category = btn.dataset.cat || 'all';
      fetchDiscover(false);
    });

    $('disc-target-node')?.addEventListener('change', (e) => {
      state.nodeId = e.target.value || '';
      fetchDiscover(false);
    });
    $('disc-filter-sort')?.addEventListener('change', (e) => {
      state.sort = e.target.value || 'recent';
      fetchDiscover(false);
    });
    $('disc-filter-runtime')?.addEventListener('change', (e) => {
      state.runtime = e.target.value || 'all';
      fetchDiscover(false);
    });
    $('disc-filter-vram')?.addEventListener('change', (e) => {
      state.vram = e.target.value || 'all';
      fetchDiscover(false);
    });
    $('disc-filter-source')?.addEventListener('change', (e) => {
      state.source = e.target.value || 'all';
      fetchDiscover(false);
    });
    $('disc-btn-refresh-online')?.addEventListener('click', () => {
      toast('🔄 Đang quét model mới nhất từ Ollama Library & Hugging Face...');
      fetchDiscover(true);
    });

    $('disc-direct-pull-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const modelName = ($('disc-direct-model')?.value || '').trim();
      pullModel(modelName);
    });

    $('disc-results-grid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-disc-action]');
      if (!btn) return;
      const action = btn.dataset.discAction;
      const model = btn.dataset.model || '';
      if (action === 'pull-model') {
        pullModel(model);
      } else if (action === 'apply-config') {
        applyOptimalConfig(model, btn.dataset.runtime || 'ollama');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    readUrlParams();
    syncUrlAndControls();
    bindEvents();
    await fetchDiscover(false);
    const active = await refreshLiveJobs();
    if (active) scheduleJobPoll();
  });
})();
