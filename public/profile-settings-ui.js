/**
 * Compact "Tối ưu Token" Header KPI Widget + Per-Profile Settings Sync.
 * Zero dependencies, XSS-safe DOM, syncs automatically on profile switch.
 */
(function () {
  if (typeof window === 'undefined' || window.__tlProfileSettingsUiLoaded) return;
  window.__tlProfileSettingsUiLoaded = true;

  let popoverEl = null;
  let lastState = null;

  function ensureStyles() {
    if (!document || typeof document.getElementById !== 'function') return;
    if (document.getElementById('tl-opt-picker-style')) return;
    const s = document.createElement('style');
    s.id = 'tl-opt-picker-style';
    s.textContent = [
      '#stat-optimizer-card{cursor:pointer;position:relative;}',
      '#stat-optimizer-card:hover{border-color:rgba(52,211,153,.65);}',
      '.tl-opt-head{display:flex;align-items:center;justify-content:space-between;gap:8px;position:relative;z-index:2;}',
      '.tl-opt-switch{position:relative;z-index:3;display:inline-flex;align-items:center;width:34px;height:19px;flex:0 0 auto;cursor:pointer;pointer-events:auto;}',
      '.tl-opt-switch input{opacity:0;width:100%;height:100%;margin:0;position:absolute;inset:0;cursor:pointer;pointer-events:auto;z-index:4;}',
      '.tl-opt-slider{position:absolute;inset:0;border-radius:999px;background:#334155;border:1px solid #475569;transition:background .15s,border-color .15s;}',
      '.tl-opt-slider::before{content:"";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#e2e8f0;transition:transform .15s;}',
      '.tl-opt-switch input:checked + .tl-opt-slider{background:#10b981;border-color:#34d399;}',
      '.tl-opt-switch input:checked + .tl-opt-slider::before{transform:translateX(14px);background:#fff;}',
      '.tl-opt-switch input:disabled + .tl-opt-slider{opacity:.45;cursor:not-allowed;}',
      '.tl-opt-pop{position:fixed;z-index:9996;min-width:280px;max-width:340px;padding:12px;border-radius:10px;background:#141a24;border:1px solid #2b3b55;color:#e8eef8;font:12.5px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 12px 28px rgba(0,0,0,.5);}',
      '.tl-opt-pop h4{margin:0 0 6px;font-size:13px;}',
      '.tl-opt-sub{font-size:11px;color:#94a3b8;margin-bottom:8px;display:block;}',
      '.tl-opt-lock-note{font-size:11px;color:#fbbf24;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);border-radius:6px;padding:6px 8px;margin-bottom:8px;}',
      '.tl-opt-field{display:block;margin-bottom:8px;font-size:11.5px;color:#cbd5e1;}',
      '.tl-opt-select{width:100%;padding:6px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:12px;margin-top:4px;}',
      '.tl-opt-check{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;cursor:pointer;}',
      '.tl-opt-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:8px;}',
      '.tl-opt-actions button{border:0;border-radius:6px;padding:5px 11px;font-size:12px;font-weight:600;cursor:pointer;}',
      '.tl-opt-save{background:#10b981;color:#052e16;}',
      '.tl-opt-close{background:#334155;color:#e2e8f0;}'
    ].join('');
    document.head.appendChild(s);
  }

  function el(tag, cls, text) {
    if (!document || typeof document.createElement !== 'function') return null;
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function getActiveProfileId() {
    try {
      if (window.TunLinkProfileSession?.getActiveProfile) {
        return String(window.TunLinkProfileSession.getActiveProfile() || 'default').trim().toLowerCase() || 'default';
      }
    } catch {}
    return 'default';
  }

  function getAuthHeaders(profileId) {
    try {
      if (window.TunLinkProfileSession?.getAuthHeaders) {
        return window.TunLinkProfileSession.getAuthHeaders(profileId || getActiveProfileId());
      }
    } catch {}
    return { 'X-TunLink-Memory-Profile': profileId || 'default' };
  }

  function render(state) {
    if (!document || typeof document.getElementById !== 'function') return;
    const valEl = document.getElementById('stat-optimizer');
    const toggleEl = document.getElementById('kpi-optimizer-toggle');
    const optState = state?.optimizer_state || null;
    const isExtInbound = Boolean(state?.is_external_inbound || state?.profile_id === 'external-inbound');
    const cfg = state?.settings?.context_optimizer || { enabled: true, provider: 'rem-graph', mode: 'token_saver' };

    if (valEl) {
      const label = optState?.label || (cfg.enabled && cfg.provider !== 'none' ? `${cfg.provider} · Bật` : 'Tắt');
      valEl.textContent = `${label} ▾`;
      valEl.style.color = optState?.active ? '#34d399' : '#94a3b8';
      valEl.title = isExtInbound
        ? 'External Inbound mặc định khóa code graph nội bộ'
        : `Profile: ${state?.profile_id || getActiveProfileId()} • Chế độ: ${cfg.mode || 'token_saver'}`;
    }
    if (toggleEl) {
      toggleEl.checked = Boolean(optState?.active);
      toggleEl.disabled = isExtInbound;
    }
  }

  function closePopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  }

  async function fetchState(profileIdOverride) {
    const pid = profileIdOverride || getActiveProfileId();
    try {
      const qs = `?profile=${encodeURIComponent(pid)}`;
      const resp = await fetch(`/api/profiles/settings${qs}`, {
        cache: 'no-store',
        headers: getAuthHeaders(pid)
      });
      if (!resp.ok) {
        renderError(`Không thể tải cấu hình (HTTP ${resp.status})`);
        return null;
      }
      const data = await resp.json().catch(() => null);
      if (data?.ok) {
        lastState = data;
        render(data);
        return data;
      }
      renderError(data?.error || 'Phản hồi cài đặt không hợp lệ');
    } catch (err) {
      renderError(`Lỗi kết nối mạng: ${err?.message || 'Không rõ'}`);
    }
    return null;
  }

  function renderError(errMsg) {
    const valEl = document.getElementById('stat-optimizer');
    if (valEl) {
      valEl.textContent = 'Lỗi kết nối ▾';
      valEl.style.color = '#f87171';
      valEl.title = String(errMsg || 'Lỗi tải trạng thái');
    }
  }

  async function patchOptimizer(optimizerPatch) {
    const pid = getActiveProfileId();
    const headers = getAuthHeaders(pid);
    headers['Content-Type'] = 'application/json';
    try {
      const resp = await fetch('/api/profiles/settings', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          profile_id: pid,
          context_optimizer: optimizerPatch
        })
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok) {
        lastState = data;
        render(data);
        return data;
      }
    } catch {}
    return null;
  }

  async function openPopover(anchor) {
    if (popoverEl) {
      closePopover();
      return;
    }
    ensureStyles();
    const data = (await fetchState()) || lastState || {
      profile_id: getActiveProfileId(),
      is_external_inbound: getActiveProfileId() === 'external-inbound',
      settings: { context_optimizer: { enabled: true, provider: 'rem-graph', mode: 'token_saver' } },
      providers: [
        { id: 'rem-graph', label: 'RemGraph' },
        { id: 'none', label: 'Tắt (None)' }
      ]
    };
    const isExtInbound = Boolean(data.is_external_inbound || data.profile_id === 'external-inbound');
    const curOpt = data.settings?.context_optimizer || { enabled: true, provider: 'rem-graph', mode: 'token_saver' };
    const providers = Array.isArray(data.providers) && data.providers.length > 0
      ? data.providers
      : [{ id: 'rem-graph', label: 'RemGraph' }, { id: 'none', label: 'Tắt (None)' }];

    const pop = el('div', 'tl-opt-pop');
    pop.appendChild(el('h4', '', '⚡ Tối ưu Token (Context Optimizer)'));
    pop.appendChild(el('span', 'tl-opt-sub', `Đang áp dụng cho Profile: ${data.profile_id || 'default'}`));

    if (isExtInbound) {
      pop.appendChild(el('div', 'tl-opt-lock-note', '🔒 Profile External Inbound mặc định khóa code graph nội bộ.'));
    }

    const chkLabel = el('label', 'tl-opt-check');
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = Boolean(curOpt.enabled && curOpt.provider !== 'none' && !isExtInbound);
    chk.disabled = isExtInbound;
    chkLabel.appendChild(chk);
    chkLabel.appendChild(el('span', '', 'Bật bộ tối ưu context cho Profile này'));
    pop.appendChild(chkLabel);

    const provField = el('label', 'tl-opt-field', 'Provider giảm token');
    const provSel = el('select', 'tl-opt-select');
    for (const p of providers) {
      const opt = el('option', '', p.label || p.id);
      opt.value = p.id;
      if (p.id === curOpt.provider) opt.selected = true;
      provSel.appendChild(opt);
    }
    if (!providers.some((p) => p.id === curOpt.provider) && curOpt.provider) {
      const opt = el('option', '', curOpt.provider);
      opt.value = curOpt.provider;
      opt.selected = true;
      provSel.appendChild(opt);
    }
    provSel.disabled = isExtInbound;
    provField.appendChild(provSel);
    pop.appendChild(provField);

    const modeField = el('label', 'tl-opt-field', 'Chế độ tối ưu');
    const modeSel = el('select', 'tl-opt-select');
    for (const [val, label] of [['token_saver', 'Tiết kiệm token (token_saver)'], ['standard', 'Tiêu chuẩn (standard)']]) {
      const opt = el('option', '', label);
      opt.value = val;
      if (val === curOpt.mode) opt.selected = true;
      modeSel.appendChild(opt);
    }
    modeSel.disabled = isExtInbound;
    modeField.appendChild(modeSel);
    pop.appendChild(modeField);

    const actions = el('div', 'tl-opt-actions');
    const closeBtn = el('button', 'tl-opt-close', 'Đóng');
    const saveBtn = el('button', 'tl-opt-save', 'Áp dụng');
    closeBtn.type = 'button';
    saveBtn.type = 'button';
    saveBtn.disabled = isExtInbound;
    closeBtn.addEventListener('click', closePopover);
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      const nextProvider = provSel.value || 'rem-graph';
      const nextEnabled = Boolean(chk.checked && nextProvider !== 'none');
      const next = await patchOptimizer({
        enabled: nextEnabled,
        provider: nextEnabled ? nextProvider : (nextProvider === 'none' ? 'none' : nextProvider),
        mode: modeSel.value || 'token_saver'
      });
      if (next) closePopover();
      else saveBtn.disabled = false;
    });
    actions.appendChild(closeBtn);
    actions.appendChild(saveBtn);
    pop.appendChild(actions);

    const rect = anchor && typeof anchor.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : { bottom: 100, left: 100 };
    const winH = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800;
    const winW = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1200;
    pop.style.top = `${Math.min(winH - 280, rect.bottom + 8)}px`;
    pop.style.left = `${Math.max(12, Math.min(winW - 330, rect.left))}px`;
    if (document && document.body) document.body.appendChild(pop);
    popoverEl = pop;
  }

  function bind() {
    ensureStyles();
    const card = document.getElementById('stat-optimizer-card');
    const toggleEl = document.getElementById('kpi-optimizer-toggle');
    if (card && !card.dataset.tlOptBound) {
      card.dataset.tlOptBound = '1';
      card.addEventListener('click', (ev) => {
        if (ev.target && ev.target.closest('.tl-opt-switch')) return;
        ev.stopPropagation();
        openPopover(card);
      });
    }
    if (toggleEl && !toggleEl.dataset.tlOptBound) {
      toggleEl.dataset.tlOptBound = '1';
      toggleEl.addEventListener('change', async (ev) => {
        ev.stopPropagation();
        const checked = Boolean(toggleEl.checked);
        const cur = lastState?.settings?.context_optimizer || { provider: 'rem-graph', mode: 'token_saver' };
        const nextProvider = checked && (!cur.provider || cur.provider === 'none') ? 'rem-graph' : (cur.provider || 'rem-graph');
        const out = await patchOptimizer({
          enabled: checked,
          provider: nextProvider,
          mode: cur.mode || 'token_saver'
        });
        if (!out) toggleEl.checked = !checked;
        else render(out);
      });
    }
    document.addEventListener('click', (ev) => {
      if (popoverEl && !popoverEl.contains(ev.target) && !ev.target.closest('#stat-optimizer-card')) {
        closePopover();
      }
    });
    const onProfileChange = (ev) => {
      closePopover();
      const nextSlug = ev?.detail?.slug || ev?.detail?.profile || getActiveProfileId();
      fetchState(nextSlug);
      try { window.TunLinkBrainPicker?.refresh?.(); } catch {}
    };
    window.addEventListener('tunlink:profile-changed', onProfileChange);
    window.addEventListener('tunlink:profile-session-changed', onProfileChange);
  }

  const api = {
    refresh: fetchState,
    getState: () => lastState,
    bind: bind
  };
  window.TunLinkProfileSettingsUI = api;
  if (typeof globalThis !== 'undefined') {
    globalThis.TunLinkProfileSettingsUI = api;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bind(); fetchState(); });
  } else {
    bind();
    fetchState();
  }
})();
