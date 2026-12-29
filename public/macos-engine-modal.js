(function () {
  'use strict';

  let activeNodeId = '';
  let activeNodeName = '';
  let activeEngines = [];
  let activeNodeState = 'IDLE';
  let activeAgentless = false;
  let pollTimer = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') return window.showToast(msg);
    console.log('[TunLink Engines]', msg);
  }

  function engineIcon(type) {
    return type === 'splash' ? '🌊' : (type === 'omlx' ? '🍏' : (type === 'ollama' ? '🦙' : (type === 'lmstudio' ? '🧪' : '🧠')));
  }

  function close() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    document.getElementById('engine-ctl-modal')?.remove();
  }

  function statusBadge(eng) {
    if (eng.port_squatted_by) return `<span class="pill pill-warn">SQUATTED (${esc(eng.port_squatted_by)})</span>`;
    const st = String(eng.status || '').toUpperCase();
    if (st === 'STALE') return '<span class="pill pill-warn">STALE</span>';
    if (st === 'BUSY' || activeNodeState === 'BUSY') return '<span class="pill pill-warn">BUSY</span>';
    if (!eng.installed && !eng.running) return '<span class="pill pill-off">NOT INSTALLED</span>';
    if (!eng.running) return '<span class="pill pill-idle">STOPPED</span>';
    if (st === 'RUNNING' || (Array.isArray(eng.active_models) && eng.active_models.length > 0)) return '<span class="pill pill-ok">RUNNING</span>';
    return '<span class="pill pill-ok">IDLE</span>';
  }

  function ensureModal() {
    let modal = document.getElementById('engine-ctl-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'engine-ctl-modal';
      modal.className = 'editor-modal engine-ctl-modal';
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      document.body.appendChild(modal);
    }
    return modal;
  }

  async function pollEngineOp(pollUrl, label) {
    const start = Date.now();
    const tick = async () => {
      try {
        const res = await fetch(pollUrl);
        const data = await res.json().catch(() => ({}));
        const op = data?.op;
        if (!res.ok || !op) { renderModal(`⚠️ Không đọc được trạng thái tác vụ (${res.status}).`, true); return; }
        if (op.status === 'succeeded') {
          if (Array.isArray(op.result?.detected_engines)) activeEngines = op.result.detected_engines;
          toast(`✅ ${label} thành công.`);
          renderModal(`✅ ${label} thành công (${op.op_id}).`, false);
          window.refreshMesh?.();
          return;
        }
        if (op.status === 'failed') {
          const hint = op.code === 'EADDRINUSE_FOREIGN' ? ' (Tiến trình ngoài TunLink — không tự kill.)' : '';
          renderModal(`⚠️ ${op.error || 'Tác vụ thất bại'}${hint}`, true);
          return;
        }
        if (Date.now() - start > 140000) {
          renderModal(`⚠️ Hết thời gian chờ tác vụ ${op.op_id}.`, true);
          return;
        }
        renderModal(`⏳ ${label}: đang ${op.status} (${op.op_id})...`, false);
        pollTimer = setTimeout(tick, 1000);
      } catch (err) {
        renderModal(`❌ Lỗi poll: ${err?.message || 'network'}`, true);
      }
    };
    tick();
  }

  function renderModal(statusMsg = '', isWarn = false) {
    const modal = ensureModal();
    const rowsHtml = (activeEngines || []).length === 0
      ? '<div class="muted small-text">Chưa có dữ liệu engine. Bấm <strong>🔄 Inspect</strong> để quét lại node này.</div>'
      : activeEngines.map((eng) => {
          const models = Array.isArray(eng.installed_models) ? eng.installed_models : [];
          const active = Array.isArray(eng.active_models) ? eng.active_models : [];
          const isAgentless = Boolean(activeAgentless || eng.agentless);
          const manageable = !isAgentless && (eng.type === 'splash' || eng.type === 'omlx' || eng.type === 'ollama');
          const options = models.map((m) => `<option value="${esc(m)}" ${active.includes(m) ? 'selected' : ''}>${esc(m)}</option>`).join('');
          const keyBadge = `<span class="pill pill-idle">Key: ${esc(eng.api_key_state || 'UNSET')}</span>`;
          const modeBadge = isAgentless ? '<span class="pill pill-idle">Agentless</span>' : (eng.managed_by_tunlink ? '<span class="pill pill-idle">Managed</span>' : (eng.running ? '<span class="pill pill-idle">Attached</span>' : ''));
          return [
            `<div class="engine-ctl-row" data-eng-row="${esc(eng.type)}">`,
            '  <div class="engine-ctl-head">',
            `    <div><strong>${engineIcon(eng.type)} ${esc(eng.type.toUpperCase())}</strong> ${statusBadge(eng)} <span class="engine-ctl-badge">${Number(eng.active_slots) || 0}/${Number(eng.max_concurrency) || 1} slots</span> ${modeBadge} ${keyBadge}</div>`,
            `    <div class="muted small-text">:${Number(eng.port) || 0}${eng.version ? ` • ${esc(eng.version)}` : ''}${eng.base_url ? ` • ${esc(eng.base_url)}` : ''}</div>`,
            '  </div>',
            `  <div class="small-text muted">Active: <strong>${active.length ? esc(active.join(', ')) : '—'}</strong> • Installed: ${models.length}</div>`,
            eng.last_error ? `<div class="small-text engine-ctl-warn">${esc(eng.last_error)}</div>` : '',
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
              : (isAgentless ? '<div class="muted small-text">Chế độ agentless qua Tailscale — nâng cấp lên macOS Worker (:48788) để điều khiển start/stop/đổi model từ xa.</div>' : ''),
            '</div>'
          ].join('');
        }).join('');

    modal.innerHTML = [
      '<div class="editor-card engine-ctl-card">',
      '  <div class="editor-head">',
      `    <div><strong>🧠 Engines &amp; Model — ${esc(activeNodeName || activeNodeId)}</strong><div class="proj-path">${activeAgentless ? 'Agentless Tailscale endpoint (read/dispatch only)' : 'Quản lý an toàn Splash / oMLX / Ollama / LM Studio (chỉ dừng tiến trình Managed)'}</div></div>`,
      '    <button type="button" class="btn btn-danger-xs" id="btn-eng-close">✖ Đóng</button>',
      '  </div>',
      '  <div class="engine-ctl-controls">',
      '    <button type="button" class="btn btn-secondary btn-xs" id="btn-eng-inspect">🔄 Inspect / Probe ngay</button>',
      '    <button type="button" class="btn btn-ghost btn-xs" id="btn-eng-manage-remote">➕ Remote / Bootstrap</button>',
      '  </div>',
      statusMsg ? `<div class="${isWarn ? 'engine-ctl-warn' : 'muted small-text'}">${esc(statusMsg)}</div>` : '',
      `  <div class="engine-ctl-list">${rowsHtml}</div>`,
      '</div>'
    ].join('');

    modal.querySelector('#btn-eng-close')?.addEventListener('click', close);
    modal.querySelector('#btn-eng-inspect')?.addEventListener('click', () => inspect(activeNodeId));
    modal.querySelector('#btn-eng-manage-remote')?.addEventListener('click', () => openAddRemoteModal());

    const dispatchAsyncOp = async (url, payload, label) => {
      renderModal(`⏳ Đang xếp hàng ${label}...`, false);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `${label}-${Date.now()}` },
          body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 202 && data.poll_url) {
          await pollEngineOp(data.poll_url, label);
          return;
        }
        if (Array.isArray(data.detected_engines)) activeEngines = data.detected_engines;
        if (!res.ok || !data.ok) { renderModal(`⚠️ ${data.error || `HTTP ${res.status}`}`, true); return; }
        renderModal(`✅ ${label} thành công.`, false);
        window.refreshMesh?.();
      } catch (err) {
        renderModal(`❌ Lỗi: ${err?.message || 'network'}`, true);
      }
    };

    modal.querySelectorAll('[data-eng-assign]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eng = btn.getAttribute('data-eng-assign') || 'splash';
        const modelId = String(modal.querySelector(`[data-eng-model="${eng}"]`)?.value || '').trim();
        if (!modelId) return toast('⚠️ Chưa chọn model.');
        dispatchAsyncOp(`/api/nodes/${encodeURIComponent(activeNodeId)}/engines/assign-model`, { engine: eng, model_id: modelId }, `gán ${modelId}`);
      });
    });

    modal.querySelectorAll('[data-eng-setup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-eng-setup') || 'restart';
        const eng = btn.getAttribute('data-eng-type') || 'splash';
        dispatchAsyncOp(`/api/nodes/${encodeURIComponent(activeNodeId)}/engines/setup`, { engine: eng, action }, `${action} ${eng}`);
      });
    });
  }

  async function inspect(nodeId) {
    const nid = String(nodeId || activeNodeId || '').trim();
    if (!nid) return;
    renderModal('⏳ Đang quét engines & models trên node...', false);
    try {
      const res = await fetch(`/api/nodes/${encodeURIComponent(nid)}/engines/inspect`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { renderModal(`⚠️ ${data.error || `HTTP ${res.status}`}`, true); return; }
      activeEngines = Array.isArray(data.detected_engines) ? data.detected_engines : [];
      renderModal(`✅ Đã quét xong (${activeEngines.length} engine).`, false);
      window.refreshMesh?.();
    } catch (err) {
      renderModal(`❌ Lỗi Inspect: ${err?.message || 'network'}`, true);
    }
  }

  async function openAddRemoteModal(statusMsg = '', isWarn = false) {
    const modal = ensureModal();
    let list = [];
    let boot = { oneLiner: 'curl -fsSL http://<HOST_TAILSCALE_IP>:48788/download/macos-worker-bootstrap.sh | bash -s -- --host http://<HOST_TAILSCALE_IP>:48788' };
    try {
      const [lr, br] = await Promise.all([fetch('/api/engines/remote'), fetch('/api/macos/bootstrap-info')]);
      const ld = await lr.json().catch(() => ({}));
      const bd = await br.json().catch(() => ({}));
      if (Array.isArray(ld.engines)) list = ld.engines;
      if (bd?.oneLiner) boot = bd;
    } catch {}

    const listHtml = list.length === 0
      ? '<div class="muted small-text">Chưa có remote/agentless engine nào được đăng ký.</div>'
      : list.map((e) => [
          `<div class="engine-ctl-row">`,
          `  <div class="engine-ctl-head"><div><strong>${engineIcon(e.engine)} ${esc(e.node_name)}</strong> <span class="pill ${e.running ? 'pill-ok' : 'pill-warn'}">${esc(e.status || 'STOPPED')}</span> <span class="pill pill-idle">Key: ${esc(e.api_key_state || 'UNSET')}</span></div>`,
          `  <div class="muted small-text">${esc(e.base_url)} • ${Number(e.max_concurrency) || 1} slots</div></div>`,
          `  <div class="small-text muted">Models: ${e.active_models?.length ? esc(e.active_models.join(', ')) : '—'}${e.port_squatted_by ? ` • ⚠️ Squatted by ${esc(e.port_squatted_by)}` : ''}</div>`,
          `  <div class="engine-ctl-controls"><button type="button" class="btn btn-secondary btn-xs" data-rem-probe="${esc(e.node_id)}">🔄 Probe</button><button type="button" class="btn btn-danger-xs" data-rem-del="${esc(e.node_id)}">🗑 Xóa</button></div>`,
          '</div>'
        ].join('')).join('');

    modal.innerHTML = [
      '<div class="editor-card engine-ctl-card">',
      '  <div class="editor-head">',
      '    <div><strong>➕ Thêm Remote Engine (Agentless qua Tailscale)</strong><div class="proj-path">Kết nối trực tiếp Splash / oMLX / Ollama / LM Studio mà không cần cài :48788 trên máy Mac</div></div>',
      '    <button type="button" class="btn btn-danger-xs" id="btn-eng-close">✖ Đóng</button>',
      '  </div>',
      statusMsg ? `<div class="${isWarn ? 'engine-ctl-warn' : 'muted small-text'}">${esc(statusMsg)}</div>` : '',
      '  <form id="frm-add-remote-eng" class="engine-ctl-list" style="gap:8px;margin-bottom:12px;">',
      '    <div class="engine-ctl-controls">',
      '      <input class="macos-novnc-select" name="node_name" placeholder="Tên hiển thị (vd: demo-mac-mini)" required />',
      '      <select class="macos-novnc-select" name="engine"><option value="splash">Splash (:8000)</option><option value="omlx">oMLX (:8001)</option><option value="ollama">Ollama (:11434)</option><option value="lmstudio">LM Studio (:1234)</option></select>',
      '    </div>',
      '    <div class="engine-ctl-controls">',
      '      <input class="macos-novnc-select" name="host" placeholder="IP Tailscale (vd: 100.64.10.20)" required />',
      '      <input class="macos-novnc-select" name="port" type="number" min="1024" max="65535" value="8000" style="max-width:110px;" />',
      '      <input class="macos-novnc-select" name="max_concurrency" type="number" min="1" max="16" value="4" style="max-width:90px;" title="Số slot song song" />',
      '    </div>',
      '    <div class="engine-ctl-controls">',
      '      <input class="macos-novnc-select" name="api_key" type="password" placeholder="API Key (tùy chọn — lưu riêng trên Host)" />',
      '      <button type="submit" class="btn btn-primary btn-xs">✅ Lưu &amp; Probe ngay</button>',
      '    </div>',
      '  </form>',
      `  <div class="engine-ctl-list">${listHtml}</div>`,
      '  <details style="margin-top:12px;">',
      '    <summary class="small-text" style="cursor:pointer;"><strong>🍎 Nâng cấp thành macOS Worker (:48788)</strong> — tùy chọn</summary>',
      '    <div class="muted small-text" style="margin:6px 0;">Chạy 1 lệnh trên Terminal macOS (attach-first vào Splash :8000, không tự sửa sudoers):</div>',
      `    <div style="display:flex;gap:6px;align-items:center;"><code style="flex:1;overflow-x:auto;white-space:nowrap;line-height:1.5;padding:6px 8px;background:rgba(0,0,0,.35);border-radius:6px;">${esc(boot.oneLiner)}</code><button type="button" class="btn btn-secondary btn-xs" id="btn-copy-mac-boot">📋 Copy</button></div>`,
      '  </details>',
      '</div>'
    ].join('');

    modal.querySelector('#btn-eng-close')?.addEventListener('click', close);
    modal.querySelector('#btn-copy-mac-boot')?.addEventListener('click', async () => {
      const ok = await (window.tunlinkCopyText ? window.tunlinkCopyText(boot.oneLiner) : navigator.clipboard?.writeText(boot.oneLiner).then(() => true).catch(() => false));
      toast(ok ? '📋 Đã copy lệnh bootstrap macOS Worker.' : '⚠️ Không copy được.');
    });
    const frm = modal.querySelector('#frm-add-remote-eng');
    const engSel = frm?.querySelector('[name="engine"]');
    const portInp = frm?.querySelector('[name="port"]');
    engSel?.addEventListener('change', () => {
      const map = { splash: 8000, omlx: 8001, ollama: 11434, lmstudio: 1234 };
      if (portInp && map[engSel.value]) portInp.value = String(map[engSel.value]);
    });
    frm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(frm);
      const body = {
        node_name: String(fd.get('node_name') || '').trim(),
        engine: String(fd.get('engine') || 'splash'),
        host: String(fd.get('host') || '').trim(),
        port: Number(fd.get('port')) || 8000,
        max_concurrency: Number(fd.get('max_concurrency')) || 4,
        api_key: String(fd.get('api_key') || '').trim()
      };
      const res = await fetch('/api/engines/remote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { openAddRemoteModal(`⚠️ ${data.error || `HTTP ${res.status}`}`, true); return; }
      window.refreshMesh?.();
      openAddRemoteModal(`✅ Đã thêm ${data.engine?.node_name} (${data.engine?.status}).`, false);
    });
    modal.querySelectorAll('[data-rem-probe]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nid = btn.getAttribute('data-rem-probe');
        const res = await fetch(`/api/engines/remote/${encodeURIComponent(nid)}/probe`, { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        window.refreshMesh?.();
        openAddRemoteModal(data.ok ? `✅ Probe ${nid}: ${data.engine?.status}` : `⚠️ ${data.error || 'Probe lỗi'}`, !data.ok);
      });
    });
    modal.querySelectorAll('[data-rem-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nid = btn.getAttribute('data-rem-del');
        await fetch(`/api/engines/remote/${encodeURIComponent(nid)}`, { method: 'DELETE' });
        window.refreshMesh?.();
        openAddRemoteModal(`🗑 Đã xóa ${nid}.`, false);
      });
    });
  }

  function open(node = {}) {
    activeNodeId = String(node?.nodeId || '').trim();
    activeNodeName = String(node?.nodeName || activeNodeId || 'Node').trim();
    activeEngines = Array.isArray(node?.detected_engines) ? node.detected_engines : [];
    activeAgentless = Boolean(node?.agentless);
    activeNodeState = node?.active_work?.busy ? 'BUSY' : (node?.busy ? 'BUSY' : 'IDLE');
    renderModal('');
    if (activeNodeId && activeEngines.length === 0) inspect(activeNodeId);
  }

  window.TunLinkEngineModal = { open, inspect, openAddRemoteModal, close };
})();
