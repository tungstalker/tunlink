/**
 * Interactive Homepage KPI "Workflow đang chạy" Preset Picker (per Profile).
 * Based on Tungs-Mac-Mini.local retry draft (6 review fixes applied by Agy).
 * Zero dependencies, XSS-safe DOM, syncs automatically on profile switch.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__tlWorkflowKpiPickerLoaded) return;
  window.__tlWorkflowKpiPickerLoaded = true;

  const PRESETS = [
    { mode: 'auto', presetId: 'hardware-optimal', label: '⚡ Tối ưu phần cứng tự động', shortLabel: 'Tối ưu phần cứng', desc: 'Cân bằng tải VRAM / Unified RAM' },
    { mode: 'gpu-vram-first', presetId: 'parallel-gpu-swarm', label: '🚀 Song song tối đa GPU/Splash', shortLabel: 'Song song GPU/Splash', desc: 'Đa luồng theo max_concurrency thật' },
    { mode: 'resource-saver', presetId: 'low-vram-sequential', label: '🧊 Tiết kiệm VRAM / Máy yếu', shortLabel: 'Tiết kiệm VRAM', desc: 'Chạy tuần tự 1 việc/lượt' },
    { mode: 'quality-first', presetId: 'code-review-verify', label: '🛡️ Code → Review chéo → Test', shortLabel: 'Code → Review → Test', desc: 'Cross-review + swarm-shield + verify' },
    { mode: 'cloud-first', presetId: 'hybrid-local-cloud', label: '☁️ Hybrid Local + Cloud API', shortLabel: 'Hybrid Local+Cloud', desc: 'Plan/Review cloud, code/test local' },
    { mode: 'speed-first', presetId: 'research-synthesis', label: '🔎 Nghiên cứu song song', shortLabel: 'Nghiên cứu song song', desc: 'Khảo sát nhanh, bỏ khóa file/build' }
  ];

  let popoverEl = null;
  let lastState = null;
  let runningCount = 0;

  function ensureStyles() {
    if (document.getElementById('tl-wf-picker-style')) return;
    const s = document.createElement('style');
    s.id = 'tl-wf-picker-style';
    s.textContent = [
      '#stat-workflow-card{cursor:pointer;position:relative;}',
      '#stat-workflow-card:hover{border-color:rgba(52,211,153,.65);}',
      '.tl-wf-pop{position:fixed;z-index:9996;min-width:290px;max-width:350px;border-radius:10px;background:#141a24;border:1px solid #2b3b55;color:#e8eef8;font:12.5px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 12px 28px rgba(0,0,0,.55);overflow:hidden;}',
      '.tl-wf-hdr{padding:11px 13px 8px;border-bottom:1px solid #2b3b55;}',
      '.tl-wf-hdr strong{display:block;font-size:13px;}',
      '.tl-wf-sub{display:block;font-size:11px;color:#94a3b8;margin-top:2px;}',
      '.tl-wf-lock{margin:8px 12px 0;font-size:11px;color:#fbbf24;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);border-radius:6px;padding:6px 8px;}',
      '.tl-wf-list{padding:4px 0;max-height:290px;overflow-y:auto;}',
      '.tl-wf-item{display:flex;flex-direction:column;width:100%;text-align:left;background:none;border:0;border-left:3px solid transparent;padding:8px 13px;cursor:pointer;color:#e2e8f0;font:inherit;}',
      '.tl-wf-item:hover:not(:disabled){background:rgba(52,211,153,.08);}',
      '.tl-wf-item.active{background:rgba(52,211,153,.13);border-left-color:#34d399;}',
      '.tl-wf-item:disabled{opacity:.5;cursor:not-allowed;}',
      '.tl-wf-item-lbl{font-weight:600;font-size:12.5px;}',
      '.tl-wf-item-desc{font-size:11px;color:#94a3b8;}',
      '.tl-wf-footer{display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid #2b3b55;}',
      '.tl-wf-btn{border:1px solid #2b3b55;border-radius:6px;padding:4px 10px;font-size:11.5px;font-weight:600;cursor:pointer;background:#0f172a;color:#34d399;}',
      '.tl-wf-btn-close{color:#cbd5e1;background:#334155;border-color:#334155;}'
    ].join('');
    document.head.appendChild(s);
  }

  function el(tag, cls, text) {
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

  function getPresetMeta(modeOrPreset) {
    return PRESETS.find((p) => p.mode === modeOrPreset || p.presetId === modeOrPreset) || PRESETS[0];
  }

  function render(state) {
    const valEl = document.getElementById('stat-workflows');
    if (!valEl) return;
    const mode = state?.settings?.workflow_mode || state?.workflow_mode || 'auto';
    const meta = getPresetMeta(mode);
    const shortTxt = state?.workflow_preset_short_label || meta.shortLabel;
    valEl.textContent = runningCount > 0
      ? `${runningCount} đang chạy · ${shortTxt} ▾`
      : `${shortTxt} ▾`;
    valEl.title = `Profile: ${state?.profile_id || getActiveProfileId()} • Workflow: ${meta.label}`;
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
      const resp = await fetch(`/api/profiles/settings?profile=${encodeURIComponent(pid)}`, {
        cache: 'no-store',
        headers: getAuthHeaders(pid)
      });
      if (!resp.ok) return null;
      const data = await resp.json().catch(() => null);
      if (data?.ok) {
        lastState = data;
        render(data);
        return data;
      }
    } catch {}
    return null;
  }

  async function patchWorkflowMode(mode) {
    const pid = getActiveProfileId();
    const headers = getAuthHeaders(pid);
    headers['Content-Type'] = 'application/json';
    try {
      const resp = await fetch('/api/profiles/settings', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ profile_id: pid, workflow_mode: mode })
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok) {
        lastState = data;
        render(data);
        try { window.loadWorkflowOverview?.(true); } catch {}
        return data;
      }
    } catch {}
    return null;
  }

  function openWorkflowTab() {
    closePopover();
    try {
      if (typeof window.switchTab === 'function') {
        window.switchTab('tab-workflow');
        return;
      }
      const btn = document.querySelector('.nav-btn[data-tab="tab-workflow"], [data-tab="tab-workflow"]');
      if (btn) btn.click();
    } catch {}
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
      settings: { workflow_mode: 'auto' }
    };
    const isExtInbound = Boolean(data.is_external_inbound || data.profile_id === 'external-inbound');
    const currentMode = data.settings?.workflow_mode || data.workflow_mode || 'auto';

    const pop = el('div', 'tl-wf-pop');
    const hdr = el('div', 'tl-wf-hdr');
    hdr.appendChild(el('strong', '', '⚡ Chế độ Workflow'));
    hdr.appendChild(el('span', 'tl-wf-sub', `Đang áp dụng cho Profile: ${data.profile_id || 'default'}`));
    pop.appendChild(hdr);

    if (isExtInbound) {
      pop.appendChild(el('div', 'tl-wf-lock', '🔒 Profile External Inbound mặc định giữ chế độ an toàn.'));
    }

    const list = el('div', 'tl-wf-list');
    for (const p of PRESETS) {
      const btn = el('button', `tl-wf-item${p.mode === currentMode ? ' active' : ''}`);
      btn.type = 'button';
      btn.disabled = isExtInbound;
      btn.appendChild(el('span', 'tl-wf-item-lbl', p.label));
      btn.appendChild(el('span', 'tl-wf-item-desc', p.desc));
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        btn.disabled = true;
        const ok = await patchWorkflowMode(p.mode);
        if (ok) closePopover();
        else btn.disabled = false;
      });
      list.appendChild(btn);
    }
    pop.appendChild(list);

    const footer = el('div', 'tl-wf-footer');
    const customBtn = el('button', 'tl-wf-btn', 'Tùy chỉnh...');
    customBtn.type = 'button';
    customBtn.addEventListener('click', openWorkflowTab);
    const closeBtn = el('button', 'tl-wf-btn tl-wf-btn-close', 'Đóng');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', closePopover);
    footer.appendChild(customBtn);
    footer.appendChild(closeBtn);
    pop.appendChild(footer);

    const rect = anchor.getBoundingClientRect();
    pop.style.top = `${Math.min(window.innerHeight - 360, rect.bottom + 8)}px`;
    pop.style.left = `${Math.max(12, Math.min(window.innerWidth - 350, rect.left))}px`;
    document.body.appendChild(pop);
    popoverEl = pop;
  }

  function bind() {
    ensureStyles();
    const card = document.getElementById('stat-workflow-card');
    if (card && !card.dataset.tlWfBound) {
      card.dataset.tlWfBound = '1';
      card.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openPopover(card);
      });
    }
    document.addEventListener('click', (ev) => {
      if (popoverEl && !popoverEl.contains(ev.target) && !ev.target.closest('#stat-workflow-card')) {
        closePopover();
      }
    });
    const onProfileChange = (ev) => {
      closePopover();
      const nextSlug = ev?.detail?.slug || ev?.detail?.profile || getActiveProfileId();
      fetchState(nextSlug);
    };
    window.addEventListener('tunlink:profile-changed', onProfileChange);
    window.addEventListener('tunlink:profile-session-changed', onProfileChange);
  }

  window.TunLinkWorkflowPicker = {
    refresh: fetchState,
    getState: () => lastState,
    setRunningCount: (n) => {
      runningCount = Math.max(0, Number(n) || 0);
      render(lastState);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bind(); fetchState(); });
  } else {
    bind();
    fetchState();
  }
})();
