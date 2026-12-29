(function () {
  'use strict';

  let activeNodeId = '';
  let activeNodeName = '';
  let activeEngines = [];
  let activeNodeState = 'READY';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') return window.showToast(msg);
    console.log('[TunLink Engines]', msg);
  }

  function engineIcon(type) {
    if (type === 'splash') return '🌊';
    if (type === 'omlx') return '🍏';
    if (type === 'ollama') return '🦙';
    if (type === 'lmstudio') return '🧪';
    return '🧠';
  }

  function close() {
    document.getElementById('engine-ctl-modal')?.remove();
  }

  function statusBadge(eng) {
    if (!eng.installed) return '<span class="pill pill-off">NOT INSTALLED</span>';
    if (!eng.running) return '<span class="pill pill-idle">STOPPED</span>';
    if (activeNodeState === 'BUSY') return '<span class="pill pill-warn">BUSY</span>';
    if (Array.isArray(eng.active_models) && eng.active_models.length > 0) return '<span class="pill pill-ok">RUNNING</span>';
    return '<span class="pill pill-ok">IDLE</span>';
  }

  function renderModal(statusMsg = '', warnForceTakeover = false) {
    let modal = document.getElementById('engine-ctl-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'engine-ctl-modal';
      modal.className = 'editor-modal engine-ctl-modal';
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      document.body.appendChild(modal);
    }

    const rowsHtml = (activeEngines || []).length === 0
      ? '<div class="muted small-text">Chưa có dữ liệu engine. Bấm <strong>🔄 Inspect</strong> để quét lại node này.</div>'
      : activeEngines.map((eng) => {
          const models = Array.isArray(eng.installed_models) ? eng.installed_models : [];
          const active = Array.isArray(eng.active_models) ? eng.active_models : [];
          const manageable = eng.type === 'splash' || eng.type === 'omlx' || eng.type === 'ollama';
          const options = models.map((m) => `<option value="${esc(m)}" ${active.includes(m) ? 'selected' : ''}>${esc(m)}</option>`).join('');
          return [
            `<div class="engine-ctl-row" data-eng-row="${esc(eng.type)}">`,
            '  <div class="engine-ctl-head">',
            `    <div><strong>${engineIcon(eng.type)} ${esc(eng.type.toUpperCase())}</strong> ${statusBadge(eng)} <span class="engine-ctl-badge">${Number(eng.max_concurrency) || 1} slots</span>${eng.managed_by_tunlink ? ' <span class="pill pill-idle">Managed</span>' : (eng.running ? ' <span class="pill pill-idle">Attached</span>' : '')}</div>`,
            `    <div class="muted small-text">:${Number(eng.port) || 0}${eng.version ? ` • ${esc(eng.version)}` : ''}${eng.base_url ? ` • ${esc(eng.base_url)}` : ''}</div>`,
            '  </div>',
            `  <div class="small-text muted">Active: <strong>${active.length ? esc(active.join(', ')) : '—'}</strong> • Installed: ${models.length}</div>`,
            manageable && eng.installed
              ? [
                  '  <div class="engine-ctl-controls">',
                  `    <select class="macos-novnc-select" data-eng-model="${esc(eng.type)}" ${models.length ? '' : 'disabled'}>${options || '<option value="">Chưa có model</option>'}</select>`,
                  `    <button type="button" class="btn btn-primary btn-xs" data-eng-assign="${esc(eng.type)}" ${models.length ? '' : 'disabled'}>🎯 Assign Model</button>`,
                  `    <button type="button" class="btn btn-secondary btn-xs" data-eng-setup="restart" data-eng-type="${esc(eng.type)}">🔄 Restart</button>`,
                  eng.running
                    ? `    <button type="button" class="btn btn-ghost btn-xs" data-eng-setup="stop" data-eng-type="${esc(eng.type)}">⏹ Stop</button>`
                    : `    <button type="button" class="btn btn-secondary btn-xs" data-eng-setup="start" data-eng-type="${esc(eng.type)}">▶ Start</button>`,
                  '  </div>'
                ].join('')
              : ''
          , '</div>'].join('');
        }).join('');

    modal.innerHTML = [
      '<div class="editor-card engine-ctl-card">',
      '  <div class="editor-head">',
      `    <div><strong>🧠 Engines &amp; Model — ${esc(activeNodeName || activeNodeId)}</strong><div class="proj-path">Quản lý từ xa Splash / oMLX / Ollama / LM Studio qua Tailscale</div></div>`,
      '    <button type="button" class="btn btn-danger-xs" id="btn-eng-close">✖ Đóng</button>',
      '  </div>',
      '  <div class="engine-ctl-controls">',
      '    <button type="button" class="btn btn-secondary btn-xs" id="btn-eng-inspect">🔄 Inspect ngay</button>',
      '    <label class="small-text" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">',
      `      <input type="checkbox" id="chk-eng-force" ${warnForceTakeover ? 'checked' : ''} /> force_takeover (nếu đang chạy ngoài luồng)`,
      '    </label>',
      '  </div>',
      statusMsg ? `<div class="${warnForceTakeover ? 'engine-ctl-warn' : 'muted small-text'}">${esc(statusMsg)}</div>` : '',
      `  <div class="engine-ctl-list">${rowsHtml}</div>`,
      '</div>'
    ].join('');

    modal.querySelector('#btn-eng-close')?.addEventListener('click', close);
    modal.querySelector('#btn-eng-inspect')?.addEventListener('click', () => inspect(activeNodeId));

    modal.querySelectorAll('[data-eng-assign]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const eng = btn.getAttribute('data-eng-assign') || 'splash';
        const sel = modal.querySelector(`[data-eng-model="${eng}"]`);
        const modelId = String(sel?.value || '').trim();
        const force = Boolean(modal.querySelector('#chk-eng-force')?.checked);
        if (!modelId) return toast('⚠️ Chưa chọn model.');
        renderModal(`⏳ Đang gán ${modelId} cho ${eng}...`, false);
        try {
          const res = await fetch(`/api/nodes/${encodeURIComponent(activeNodeId)}/engines/assign-model`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine: eng, model_id: modelId, force_takeover: force })
          });
          const data = await res.json().catch(() => ({}));
          if (Array.isArray(data.detected_engines)) activeEngines = data.detected_engines;
          if (!res.ok || !data.ok) {
            renderModal(`⚠️ ${data.error || `HTTP ${res.status}`}`, data.code === 'ENGINE_UNMANAGED_RUNNING');
            return;
          }
          toast(`✅ Đã gán ${modelId} cho ${eng} trên ${activeNodeName}.`);
          renderModal(`✅ Đã gán ${modelId} cho ${eng} thành công.`, false);
          window.refreshMesh?.();
        } catch (err) {
          renderModal(`❌ Lỗi: ${err?.message || 'network'}`, false);
        }
      });
    });

    modal.querySelectorAll('[data-eng-setup]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-eng-setup') || 'restart';
        const eng = btn.getAttribute('data-eng-type') || 'splash';
        const force = Boolean(modal.querySelector('#chk-eng-force')?.checked);
        renderModal(`⏳ Đang gửi lệnh ${action} tới ${eng}...`, false);
        try {
          const res = await fetch(`/api/nodes/${encodeURIComponent(activeNodeId)}/engines/setup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine: eng, action, force_takeover: force })
          });
          const data = await res.json().catch(() => ({}));
          if (Array.isArray(data.detected_engines)) activeEngines = data.detected_engines;
          if (!res.ok || !data.ok) {
            renderModal(`⚠️ ${data.error || `HTTP ${res.status}`}`, data.code === 'ENGINE_UNMANAGED_RUNNING');
            return;
          }
          renderModal(`✅ Đã thực hiện ${action} cho ${eng}.`, false);
          window.refreshMesh?.();
        } catch (err) {
          renderModal(`❌ Lỗi: ${err?.message || 'network'}`, false);
        }
      });
    });
  }

  async function inspect(nodeId) {
    const nid = String(nodeId || activeNodeId || '').trim();
    if (!nid) return;
    renderModal('⏳ Đang quét engines & models trên node...', false);
    try {
      const res = await fetch(`/api/nodes/${encodeURIComponent(nid)}/engines/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        renderModal(`⚠️ ${data.error || `HTTP ${res.status}`}`, false);
        return;
      }
      activeEngines = Array.isArray(data.detected_engines) ? data.detected_engines : [];
      renderModal(`✅ Đã quét xong (${activeEngines.length} engine).`, false);
      window.refreshMesh?.();
    } catch (err) {
      renderModal(`❌ Lỗi Inspect: ${err?.message || 'network'}`, false);
    }
  }

  function open(node = {}) {
    activeNodeId = String(node?.nodeId || '').trim();
    activeNodeName = String(node?.nodeName || activeNodeId || 'Node').trim();
    activeEngines = Array.isArray(node?.detected_engines) ? node.detected_engines : [];
    activeNodeState = node?.active_work?.busy ? 'BUSY' : (node?.busy ? 'BUSY' : 'IDLE');
    renderModal('');
    if (activeNodeId && activeEngines.length === 0) {
      inspect(activeNodeId);
    }
  }

  window.TunLinkEngineModal = { open, inspect, close };
})();
