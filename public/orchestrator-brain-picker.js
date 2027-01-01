/**
 * Interactive "Não điều phối AI" Header KPI Dropdown (3 modes: auto | by_task | manual).
 * Zero dependencies, XSS-safe DOM, never alters physical Hub/Host node.
 */
(function () {
  if (typeof window === 'undefined' || window.__tlBrainPickerLoaded) return;
  window.__tlBrainPickerLoaded = true;

  let popoverEl = null;
  let lastState = null;

  function ensureStyles() {
    if (document.getElementById('tl-brain-picker-style')) return;
    const s = document.createElement('style');
    s.id = 'tl-brain-picker-style';
    s.textContent = [
      '#stat-aihub-card{cursor:pointer;position:relative;}',
      '#stat-aihub-card:hover{border-color:rgba(56,189,248,.65);}',
      '.tl-brain-warn{font-size:11px;color:#fbbf24;margin-top:2px;display:block;}',
      '.tl-brain-pop{position:fixed;z-index:9995;min-width:290px;max-width:340px;padding:12px;border-radius:10px;background:#141a24;border:1px solid #2b3b55;color:#e8eef8;font:12.5px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 12px 28px rgba(0,0,0,.5);}',
      '.tl-brain-pop h4{margin:0 0 8px;font-size:13px;}',
      '.tl-brain-opt{display:flex;flex-direction:column;gap:2px;padding:7px 9px;border-radius:7px;border:1px solid #25334a;background:#0f172a;color:#e2e8f0;width:100%;text-align:left;cursor:pointer;margin-bottom:6px;}',
      '.tl-brain-opt.is-active{border-color:#38bdf8;background:#12253a;}',
      '.tl-brain-opt small{color:#94a3b8;font-size:11px;}',
      '.tl-brain-select{width:100%;padding:6px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:12px;margin:4px 0 8px;}',
      '.tl-brain-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:6px;}',
      '.tl-brain-actions button{border:0;border-radius:6px;padding:5px 11px;font-size:12px;font-weight:600;cursor:pointer;}',
      '.tl-brain-save{background:#2563eb;color:#fff;}',
      '.tl-brain-close{background:#334155;color:#e2e8f0;}'
    ].join('');
    document.head.appendChild(s);
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function byId(id) {
    try {
      return document.getElementById(id);
    } catch {
      return null;
    }
  }

  function setTextSafe(elNode, text) {
    if (elNode) elNode.textContent = text;
  }

  function renderLabel(state) {
    const valEl = byId('stat-aihub');
if (!valEl) {
  console.error('Missing DOM element with ID: stat-aihub');
  return;
}
    const warnEl = byId('stat-aihub-warn');
if (!warnEl) {
  console.error('Missing DOM element with ID: stat-aihub-warn');
  return;
}
    if (!valEl) return;
    const resolved = state?.resolved || null;
    if (resolved?.summary_label) {
      setTextSafe(valEl, `${resolved.summary_label} ▾`);
      valEl.title = resolved.warning || `${resolved.display_name} • ${resolved.engine} / ${resolved.model}`;
    } else if (state?.fallbackText) {
      setTextSafe(valEl, `${state.fallbackText} ▾`);
    }
    if (warnEl) {
      if (resolved?.warning) {
        setTextSafe(warnEl, `⚠️ ${resolved.warning}`);
        warnEl.style.display = 'block';
      } else {
        setTextSafe(warnEl, '');
        warnEl.style.display = 'none';
      }
    }
  }

  function closePopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  }

  function getProfileHeaders(profileId) {
    try {
      if (window.TunLinkProfileSession?.getAuthHeaders) {
        return window.TunLinkProfileSession.getAuthHeaders(profileId);
      }
    } catch {}
    return {};
  }

  function getActiveProfileId() {
    try {
      if (window.TunLinkProfileSession?.getActiveProfile) {
        return String(window.TunLinkProfileSession.getActiveProfile() || 'default').trim().toLowerCase() || 'default';
      }
    } catch {}
    return 'default';
  }

  let activeFetchRequestId = 0;
  let activeFetchPromise = null;
  let currentAbortController = null;

  async function fetchState() {
    const currentRequestId = ++activeFetchRequestId;
    const pid = getActiveProfileId();
    if (activeFetchPromise && currentRequestId === activeFetchRequestId) {
      return activeFetchPromise;
    }
    if (currentAbortController) {
      try { currentAbortController.abort(); } catch {}
    }
    currentAbortController = new AbortController();
    const signal = currentAbortController.signal;

    activeFetchPromise = (async () => {
      try {
        const resp = await fetch(`/api/routing/orchestrator?profile=${encodeURIComponent(pid)}`, {
          cache: 'no-store',
          headers: getProfileHeaders(pid),
          signal
        });
        if (currentRequestId !== activeFetchRequestId) return null;
        if (!resp.ok) {
          renderLabel({ fallbackText: 'Lỗi tải trạng thái não (HTTP ' + resp.status + ')' });
          return null;
        }
        const data = await resp.json().catch(() => null);
        if (currentRequestId !== activeFetchRequestId) return null;
        if (data && typeof data === 'object') {
          if (data.ok) {
            lastState = data;
            renderLabel(data);
            return data;
          } else {
            renderLabel({ fallbackText: data.error || 'Trạng thái não không hợp lệ' });
          }
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
        if (currentRequestId === activeFetchRequestId) {
          renderLabel({ fallbackText: 'Mất kết nối định tuyến' });
        }
      } finally {
        if (currentRequestId === activeFetchRequestId) {
          activeFetchPromise = null;
          currentAbortController = null;
        }
      }
      return null;
    })();
    return activeFetchPromise;
  }

  async function openPopover(anchor) {
    if (popoverEl) { closePopover(); return; }
    ensureStyles();
    const data = (await fetchState()) || lastState || { config: { mode: 'auto' }, resolved: null, candidates: [] };
    let selectedMode = data.config?.mode || 'auto';
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];

    const pop = el('div', 'tl-brain-pop');
    pop.appendChild(el('h4', '', '🧠 Chọn Não điều phối AI'));
    if (!data || !data.ok) {
      const errBanner = el('div', 'tl-brain-warn', '⚠️ Không thể tải danh sách não. Vui lòng thử lại.');
      pop.appendChild(errBanner);
    }

    const modeDefs = [
      ['auto', 'Tự động (Auto)', 'Xếp theo tier model + tok/s thực tế (không theo raw VRAM)'],
      ['by_task', 'Theo task (By Task)', 'Reasoning/Coding: tier cao • Media: CUDA • Triage: node nhẹ'],
      ['manual', 'Thủ công (Manual)', 'Ghim 1 node/model cụ thể (có fallback nếu offline)']
    ];

    const manualWrap = el('div', '');
    const select = el('select', 'tl-brain-select');
    for (const c of candidates) {
      const disabled = c.disabled === true || c.locked === true || c.status === 'offline';
      const optLabel = `${c.display_name || c.node_id || 'Node'} — ${c.model || 'model'} (${c.engine || 'engine'})${disabled ? ' [Locked/Offline]' : ''}`;
      const opt = el('option', '', optLabel);
      opt.value = `${c.node_id || ''}|||${c.engine || ''}|||${c.model || ''}`;
      if (disabled) {
        opt.disabled = true;
      }
      const isMatch = (data.config?.manual_node_id && data.config.manual_node_id === c.node_id) &&
        (!data.config?.manual_model_id || data.config.manual_model_id === c.model);
      if (isMatch) {
        opt.selected = true;
      }
      select.appendChild(opt);
    }
    if (candidates.length === 0) {
      const opt = el('option', '', 'Chưa có node online');
      opt.value = '';
      select.appendChild(opt);
    }
    manualWrap.appendChild(select);

    const optButtons = [];
    const syncManualVisibility = () => {
      manualWrap.style.display = selectedMode === 'manual' ? 'block' : 'none';
      for (const { mode, btn } of optButtons) btn.classList.toggle('is-active', mode === selectedMode);
    };

    for (const [mode, title, desc] of modeDefs) {
      const btn = el('button', 'tl-brain-opt');
      btn.type = 'button';
      btn.dataset.brainMode = mode;
      if (mode === selectedMode) {
        btn.classList.add('is-active');
        btn.setAttribute('aria-pressed', 'true');
      } else {
        btn.setAttribute('aria-pressed', 'false');
      }
      btn.appendChild(el('strong', '', title));
      btn.appendChild(el('small', '', desc));
      pop.appendChild(btn);
      optButtons.push({ mode, btn });
    }
    pop.addEventListener('click', (ev) => {
      const optBtn = ev.target.closest('.tl-brain-opt');
      if (!optBtn) return;
      const m = optBtn.dataset.brainMode;
      if (!m) return;
      selectedMode = m;
      syncManualVisibility();
    });
    pop.appendChild(manualWrap);
    syncManualVisibility();

    const actions = el('div', 'tl-brain-actions');
    const closeBtn = el('button', 'tl-brain-close', 'Đóng');
    const saveBtn = el('button', 'tl-brain-save', 'Áp dụng');
    closeBtn.type = 'button';
    saveBtn.type = 'button';
    if (candidates.length === 0) {
      saveBtn.disabled = true;
      saveBtn.title = 'Không có node AI nào khả dụng';
    }
    closeBtn.addEventListener('click', closePopover);
    saveBtn.addEventListener('click', async () => {
      if (saveBtn.disabled) return;
      saveBtn.disabled = true;
      saveBtn.setAttribute('aria-busy', 'true');
      const origText = saveBtn.textContent;
      saveBtn.textContent = 'Đang lưu...';
      const rawVal = String(select.value || '').trim();
      if (selectedMode === 'manual' && (!rawVal || rawVal === '|||')) {
        saveBtn.disabled = false;
        saveBtn.textContent = origText;
        saveBtn.removeAttribute('aria-busy');
        return;
      }
      const [manual_node_id, manual_engine, manual_model_id] = rawVal.split('|||');
      try {
        const pid = getActiveProfileId();
        const hdrs = Object.assign({ 'Content-Type': 'application/json' }, getProfileHeaders(pid));
        const resp = await fetch('/api/routing/orchestrator', {
          method: 'PATCH',
          headers: hdrs,
          body: JSON.stringify({
            profile_id: pid,
            mode: selectedMode,
            manual_node_id: selectedMode === 'manual' ? (manual_node_id || '') : (data.config?.manual_node_id || ''),
            manual_engine: selectedMode === 'manual' ? (manual_engine || '') : (data.config?.manual_engine || ''),
            manual_model_id: selectedMode === 'manual' ? (manual_model_id || '') : (data.config?.manual_model_id || '')
          })
        });
        const next = await resp.json().catch(() => null);
        if (next?.ok) {
          lastState = next;
          renderLabel(next);
          closePopover();
        } else {
          saveBtn.disabled = false;
        }
      } catch {
        saveBtn.disabled = false;
      } finally {
        saveBtn.removeAttribute('aria-busy');
        if (saveBtn.isConnected) {
          saveBtn.textContent = origText;
        }
      }
    });
    actions.appendChild(closeBtn);
    actions.appendChild(saveBtn);
    pop.appendChild(actions);

    const rect = anchor.getBoundingClientRect();
    pop.style.top = `${Math.min(window.innerHeight - 280, rect.bottom + 8)}px`;
    pop.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
    document.body.appendChild(pop);
    popoverEl = pop;
  }

  function bind() {
    ensureStyles();
    const card = document.getElementById('stat-aihub-card');
if (!card) {
  console.error('Missing DOM element with ID: stat-aihub-card');
  return;
}
    if (card && !card.dataset.tlBrainBound) {
      card.dataset.tlBrainBound = '1';
      card.addEventListener('click', (ev) => { ev.stopPropagation(); openPopover(card); });
    }
    document.addEventListener('click', (ev) => {
      if (popoverEl && !popoverEl.contains(ev.target) && !ev.target.closest('#stat-aihub-card')) closePopover();
    });
    window.addEventListener('tunlink:profile-changed', () => { closePopover(); fetchState(); });
    window.addEventListener('tunlink:profile-session-changed', () => { closePopover(); fetchState(); });
  }

  function init() {
    ensureStyles();
    bind();
    fetchState();
  }

  window.TunLinkBrainPicker = {
    updateFromMesh(meshData) {
      if (meshData?.orchestratorBrain?.resolved) {
        lastState = meshData.orchestratorBrain;
        renderLabel(lastState);
      } else if (meshData?.aiHub) {
        const hit = (meshData.nodes || []).find((n) => n.nodeId === meshData.aiHub.nodeId);
        const name = hit?.display_name || meshData.aiHub.nodeName;
        renderLabel({ fallbackText: `${name} (${meshData.aiHub.model})` });
      }
    },
    refresh: fetchState,
    _getState: () => lastState,
    _renderLabel: renderLabel,
    _byId: byId,
    _setTextSafe: setTextSafe,
    _init: init
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else { init(); }
})();
