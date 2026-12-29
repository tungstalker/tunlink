(function () {
  'use strict';

  const TCC_LABELS = {
    full_disk_access: 'Full Disk Access (Toàn quyền ổ cứng)',
    files_and_folders: 'Files & Folders / Removable Volumes (Ổ gắn ngoài)',
    accessibility: 'Accessibility (Trợ năng)',
    screen_recording: 'Screen Recording (Ghi màn hình)',
    local_network: 'Local Network (Mạng nội bộ)',
    sharing: 'Sharing (Remote Login SSH & Screen Sharing)'
  };

  let lastMesh = null;
  let lastDetailNodeId = '';
  let lastNodeId = '';
  let lastAudit = null;
  let lastVolumes = [];
  let lastStorage = null;
  let expandedOverride = null; // null = auto (collapse when 100% ready), true = forced open, false = forced collapsed
  let activeVncTunnel = null;
  let ptyWs = null;
  let bridgeTestWs = null;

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
    console.log('[TunLink macOS]', msg);
  }

  function formatGb(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 GB';
    const gb = num / (1024 ** 3);
    return gb >= 100 ? `${gb.toFixed(0)} GB` : `${gb.toFixed(1)} GB`;
  }

  function resolveCurrentTargetNode(mesh) {
    const m = mesh || lastMesh || null;
    if (!m || !Array.isArray(m.nodes)) return null;
    const targetId = lastDetailNodeId || m.selfNodeId || '';
    const node = m.nodes.find((n) => n && n.nodeId === targetId) || null;
    if (node) return node;
    return m.nodes.find((n) => n && (n.isSelf || n.nodeId === m.selfNodeId)) || null;
  }

  function isMacNode(node) {
    return Boolean(node && String(node.platform || '').toLowerCase() === 'darwin');
  }

  async function copyText(text, label = 'Đã copy') {
    const raw = String(text || '');
    if (!raw) return toast('⚠️ Không có nội dung để copy.');
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(raw);
      } else {
        const ta = document.createElement('textarea');
        ta.value = raw;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast(`📋 ${label}`);
    } catch {
      toast('⚠️ Không copy tự động được — hãy chọn văn bản thủ công.');
    }
  }

  async function safeJson(res) {
    try { return await res.json(); } catch { return null; }
  }

  function statusBadge(status) {
    if (status === 'ok') return '<span class="pill pill-ok macos-status-pill">✅ Sẵn sàng</span>';
    if (status === 'warning') return '<span class="pill pill-warn macos-status-pill">⚠️ Cần lưu ý</span>';
    return '<span class="pill pill-err macos-status-pill">❌ Thiếu</span>';
  }

  function renderCard() {
    const el = document.getElementById('macos-readiness-card');
    if (!el) return;
    if (!lastAudit || !lastAudit.supported) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    el.classList.remove('hidden');
    const sum = lastAudit.summary || { total: 6, okCount: 0, warningCount: 0, missingCount: 0, allReady: false };
    const isExpanded = expandedOverride !== null ? expandedOverride : !sum.allReady;
    const nodeName = lastAudit.nodeName || 'macOS';
    const isReadyAll = Boolean(sum.allReady);

    if (!isExpanded) {
      el.classList.add('is-collapsed');
      el.innerHTML = [
        '<div class="macos-collapsed-bar">',
        `  <span class="pill ${isReadyAll ? 'pill-ok' : 'pill-warn'}">${isReadyAll ? '✅' : '⚠️'} macOS ${isReadyAll ? 'sẵn sàng toàn quyền' : 'đang thiết lập'} (${sum.okCount}/${sum.total})</span>`,
        `  <span class="muted small-text">${esc(nodeName)}${lastAudit.username ? ` • user: ${esc(lastAudit.username)}` : ''}</span>`,
        '  <div class="macos-collapsed-actions">',
        '    <button type="button" class="btn btn-ghost btn-xs" id="btn-macos-expand">🔧 Mở Checklist &amp; Ổ đĩa</button>',
        '    <button type="button" class="btn btn-ghost btn-xs" id="btn-macos-recheck-mini">🔄 Kiểm tra lại</button>',
        '  </div>',
        '</div>'
      ].join('');
      el.querySelector('#btn-macos-expand')?.addEventListener('click', () => { expandedOverride = true; renderCard(); });
      el.querySelector('#btn-macos-recheck-mini')?.addEventListener('click', () => refresh(lastNodeId, { force: true }));
      return;
    }

    el.classList.remove('is-collapsed');
    const checksHtml = (lastAudit.checks || []).map((c) => {
      const actions = [];
      if (Array.isArray(c.actions)) {
        for (const a of c.actions) {
          if (!a) continue;
          if (a.kind === 'autofix') {
            actions.push(`<button type="button" class="btn btn-secondary btn-xs" data-macos-autofix="${esc(a.action || 'all')}">⚡ ${esc(a.label || 'Tự cài / Sửa')}</button>`);
          } else if (a.kind === 'copy') {
            actions.push(`<button type="button" class="btn btn-ghost btn-xs" data-macos-copy-key="${esc(c.id)}::${esc(a.id)}">📋 ${esc(a.label || 'Copy lệnh')}</button>`);
          } else if (a.kind === 'settings') {
            actions.push(`<button type="button" class="btn btn-ghost btn-xs" data-macos-open-tcc="${esc(a.target || '')}" title="${esc(a.url || '')}">⚙️ ${esc(a.label || TCC_LABELS[a.target] || a.target)}</button>`);
          }
        }
      }
      const itemsHtml = Array.isArray(c.items) && c.items.length > 0
        ? `<div class="iar-scope-chips" style="margin-top:4px;">${c.items.map((it) => `<span class="pill ${it.ok ? 'pill-ok' : 'pill-warn'}" title="${esc(it.detail || '')}">${it.ok ? '✓' : '✗'} ${esc(it.label || it.key)}</span>`).join('')}</div>`
        : '';
      const reqAppsHtml = Array.isArray(c.requiredApps) && c.requiredApps.length > 0
        ? `<div class="muted small-text" style="margin-top:3px;">Cấp quyền cho: <code>${esc(c.requiredApps.join(', '))}</code></div>`
        : '';
      const noteHtml = c.note ? `<div class="macos-check-note small-text">${esc(c.note)}</div>` : '';
      return [
        '<div class="macos-check-row">',
        '  <div class="macos-check-main">',
        `    <div class="macos-check-title">${statusBadge(c.status)} <strong>${esc(c.title || c.id)}</strong></div>`,
        `    <div class="muted small-text">${esc(c.detail || '')}</div>`,
        itemsHtml,
        reqAppsHtml,
        noteHtml,
        '  </div>',
        `  <div class="macos-check-actions">${actions.join('')}</div>`,
        '</div>'
      ].join('');
    }).join('');

    const volRows = (lastVolumes || []).map((v) => {
      const volName = v.volumeName || v.mountPoint;
      const fsName = v.fileSystem || 'Unknown';
      const isNtfsRo = Boolean(v.ntfsReadOnly || (/ntfs/i.test(String(fsName)) && !v.writable));
      const selected = lastStorage && lastStorage.mountPoint === v.mountPoint;
      const fsBadge = isNtfsRo
        ? '<span class="pill pill-err">NTFS (chỉ đọc)</span>'
        : `<span class="pill pill-idle">${esc(fsName)}</span>`;
      const wrBadge = v.writable
        ? '<span class="pill pill-ok">Ghi OK</span>'
        : '<span class="pill pill-warn">Không ghi được</span>';
      const warnHtml = v.warning ? `<div class="macos-check-note small-text">⚠️ ${esc(v.warning)}</div>` : '';
      const freeLabel = Number.isFinite(Number(v.freeGb)) ? `${Number(v.freeGb)} GB` : '—';
      const totalLabel = Number.isFinite(Number(v.sizeGb)) ? `${Number(v.sizeGb)} GB` : '—';
      return [
        `<div class="macos-vol-row${selected ? ' is-selected' : ''}">`,
        '  <div class="macos-vol-info">',
        `    <div><strong>${esc(volName)}</strong> ${fsBadge} ${wrBadge}${selected ? ' <span class="pill pill-ok">Đang dùng</span>' : ''}</div>`,
        `    <div class="muted small-text">${esc(v.mountPoint)} • Trống ${freeLabel} / Tổng ${totalLabel}${v.isExternal ? ' • Ổ gắn ngoài' : ''}</div>`,
        warnHtml,
        '  </div>',
        '  <div class="macos-vol-actions">',
        `    <button type="button" class="btn btn-xs btn-secondary" data-macos-set-vol="${esc(v.mountPoint)}" data-target="all" ${!v.writable ? 'disabled' : ''}>📦 Dùng cho Model/ComfyUI</button>`,
        `    <button type="button" class="btn btn-xs btn-ghost" data-macos-set-vol="${esc(v.mountPoint)}" data-target="backup" ${!v.writable ? 'disabled' : ''}>💾 Backup</button>`,
        '  </div>',
        '</div>'
      ].join('');
    }).join('');

    const storageSummary = lastStorage
      ? `<span class="muted small-text">Đang lưu tại: <strong>${esc(lastStorage.volumeName || lastStorage.mountPoint)}</strong> (${esc(lastStorage.comfyDir || lastStorage.modelsDir || '')})</span>`
      : '<span class="muted small-text">Mặc định: ~/ModelAI/comfyui &amp; ~/ModelAI/models</span>';

    const vncBanner = activeVncTunnel && activeVncTunnel.targetNodeId === lastNodeId
      ? [
          '<div class="macos-vnc-active">',
          `  <span>🖥️ VNC Tunnel (${esc(activeVncTunnel.mode)}): <strong>${esc(activeVncTunnel.vncUri || activeVncTunnel.wsPath)}</strong></span>`,
          '  <div class="btn-group">',
          activeVncTunnel.vncUri ? `    <a class="btn btn-primary btn-xs" href="${esc(activeVncTunnel.vncUri)}">Mở Screen Sharing</a>` : '',
          `    <button type="button" class="btn btn-ghost btn-xs" id="btn-macos-copy-vnc">📋 Copy URI</button>`,
          `    <button type="button" class="btn btn-danger-xs btn-xs" id="btn-macos-close-vnc">✖ Đóng Tunnel</button>`,
          '  </div>',
          '</div>'
        ].join('')
      : '';

    el.innerHTML = [
      '<div class="card-head macos-card-head">',
      '  <div>',
      `    <h2>🍎 Thiết lập &amp; Sẵn sàng macOS <span class="pill ${isReadyAll ? 'pill-ok' : 'pill-warn'}">${sum.okCount}/${sum.total}</span></h2>`,
      `    <div class="muted small-text">Node: <strong>${esc(nodeName)}</strong>${lastAudit.username ? ` • User: <code>${esc(lastAudit.username)}</code>` : ''} • Tự động bật Sudo không mật khẩu, TCC, SSH &amp; VNC 5900.</div>`,
      '  </div>',
      '  <div class="btn-group">',
      '    <button type="button" class="btn btn-primary btn-xs" id="btn-macos-autofix-all">⚡ 1-Click Cài đặt tự động</button>',
      '    <button type="button" class="btn btn-secondary btn-xs" id="btn-macos-copy-bootstrap">📋 Copy lệnh Bootstrap Full (1 lần)</button>',
      '    <button type="button" class="btn btn-ghost btn-xs" id="btn-macos-recheck">🔄 Kiểm tra lại tất cả</button>',
      '    <button type="button" class="btn btn-ghost btn-xs" id="btn-macos-collapse">Thu gọn</button>',
      '  </div>',
      '</div>',
      vncBanner,
      `<div class="macos-checks-list">${checksHtml}</div>`,
      '<div class="macos-volumes-section">',
      '  <div class="macos-vol-head">',
      '    <strong>💽 Ổ cứng &amp; Ổ gắn ngoài (/Volumes/*)</strong>',
      `    ${storageSummary}`,
      '  </div>',
      `  <div class="macos-vol-list">${volRows || '<div class="muted small-text">Không phát hiện thêm ổ đĩa nào.</div>'}</div>`,
      '</div>'
    ].join('');

    el.querySelector('#btn-macos-collapse')?.addEventListener('click', () => { expandedOverride = false; renderCard(); });
    el.querySelector('#btn-macos-recheck')?.addEventListener('click', () => refresh(lastNodeId, { force: true }));
    el.querySelector('#btn-macos-copy-bootstrap')?.addEventListener('click', () => {
      copyText(lastAudit.bootstrapCommand || '', 'Đã copy lệnh Bootstrap Full — mở Terminal trên Mac và Paste chạy 1 lần.');
    });
    el.querySelector('#btn-macos-autofix-all')?.addEventListener('click', () => runAutoFix('all'));
    el.querySelector('#btn-macos-copy-vnc')?.addEventListener('click', () => {
      if (activeVncTunnel) copyText(activeVncTunnel.vncUri || activeVncTunnel.wsPath, 'Đã copy địa chỉ VNC Tunnel');
    });
    el.querySelector('#btn-macos-close-vnc')?.addEventListener('click', () => closeMacVncTunnel());

    el.querySelectorAll('[data-macos-autofix]').forEach((btn) => {
      btn.addEventListener('click', () => runAutoFix(btn.getAttribute('data-macos-autofix') || 'all'));
    });
    el.querySelectorAll('[data-macos-copy-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [cid, aid] = String(btn.getAttribute('data-macos-copy-key') || '').split('::');
        const c = (lastAudit.checks || []).find((x) => x.id === cid);
        const a = (c?.actions || []).find((x) => x.id === aid);
        copyText(a?.command || '', `Đã copy lệnh cho ${c?.title || cid}`);
      });
    });
    el.querySelectorAll('[data-macos-open-tcc]').forEach((btn) => {
      btn.addEventListener('click', () => openTccSettings(btn.getAttribute('data-macos-open-tcc')));
    });
    el.querySelectorAll('[data-macos-set-vol]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setStorageTarget(btn.getAttribute('data-macos-set-vol'), btn.getAttribute('data-target') || 'all');
      });
    });
  }

  async function runAutoFix(action = 'all') {
    toast('⏳ Đang chạy tự sửa trên macOS (không cần sudo)...');
    try {
      const res = await fetch('/api/mesh/macos/autofix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: lastNodeId, action })
      });
      const data = await safeJson(res);
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        return toast('🔒 Cần xin cấp quyền hoặc nhập Mã PIN của máy macOS trước.');
      }
      if (!res.ok || !data?.ok) {
        return toast(`❌ Tự sửa thất bại: ${data?.error || `HTTP ${res.status}`}`);
      }
      toast('✅ Đã chạy xong các bước tự sửa không cần mật khẩu.');
      await refresh(lastNodeId, { force: true });
    } catch (err) {
      toast(`❌ Lỗi: ${err?.message || 'network'}`);
    }
  }

  async function openTccSettings(target) {
    if (!target) return;
    try {
      const res = await fetch('/api/mesh/macos/autofix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: lastNodeId, action: 'open-settings', target })
      });
      const data = await safeJson(res);
      if (!res.ok || !data?.ok) {
        return toast(`⚠️ Không mở được System Settings: ${data?.error || `HTTP ${res.status}`}`);
      }
      toast(`⚙️ Đã mở System Settings → ${TCC_LABELS[target] || target}`);
    } catch (err) {
      toast(`❌ Lỗi: ${err?.message || 'network'}`);
    }
  }

  async function setStorageTarget(mountPoint, target = 'all') {
    if (!mountPoint) return;
    try {
      const res = await fetch('/api/mesh/macos/storage-target', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: lastNodeId, mountPoint, target })
      });
      const data = await safeJson(res);
      if (!res.ok || !data?.ok) {
        if (data?.code === 'OS_PERMISSION_MISSING') {
          expandedOverride = true;
          renderCard();
        }
        return toast(`❌ ${data?.error || `HTTP ${res.status}`}`);
      }
      lastStorage = data.macosStorage || lastStorage;
      toast(`✅ Đã cấu hình lưu ${target === 'backup' ? 'Backup' : 'Model AI / ComfyUI'} tại ${mountPoint}`);
      renderCard();
    } catch (err) {
      toast(`❌ Lỗi: ${err?.message || 'network'}`);
    }
  }

  async function refresh(nodeId = '', { force = false, mesh = null } = {}) {
    if (mesh) lastMesh = mesh;
    if (nodeId) lastDetailNodeId = nodeId;
    const targetNode = nodeId
      ? (lastMesh?.nodes || []).find((n) => n && n.nodeId === nodeId)
      : resolveCurrentTargetNode(lastMesh);
    if (!isMacNode(targetNode)) {
      lastNodeId = '';
      lastAudit = null;
      lastVolumes = [];
      renderCard();
      return;
    }
    if (!force && lastNodeId === targetNode.nodeId && lastAudit) {
      renderCard();
      return;
    }
    lastNodeId = targetNode.nodeId;
    try {
      const [rRes, vRes] = await Promise.all([
        fetch(`/api/mesh/macos/readiness?nodeId=${encodeURIComponent(lastNodeId)}`),
        fetch(`/api/mesh/macos/volumes?nodeId=${encodeURIComponent(lastNodeId)}`)
      ]);
      const rData = await safeJson(rRes);
      const vData = await safeJson(vRes);
      if (rRes.ok && rData?.ok) {
        lastAudit = rData;
        lastStorage = rData.macosStorage || lastStorage;
      } else {
        lastAudit = null;
      }
      if (vRes.ok && vData?.ok && Array.isArray(vData.volumes)) {
        lastVolumes = vData.volumes;
        lastStorage = vData.macosStorage || lastStorage;
      } else if (Array.isArray(rData?.volumes)) {
        lastVolumes = rData.volumes;
      }
    } catch {
      lastAudit = null;
    }
    renderCard();
  }

  async function openMacVncTunnel(targetNodeId = '') {
    const nid = targetNodeId || lastDetailNodeId || lastNodeId;
    if (!nid) return toast('⚠️ Chưa chọn máy macOS.');
    toast('⏳ Đang mở tunnel SSH + Tailscale tới Screen Sharing (VNC :5900)...');
    try {
      const res = await fetch('/api/macos/vnc-tunnel/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: nid })
      });
      const data = await safeJson(res);
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        toast('🔒 Cần xin cấp quyền hoặc nhập Mã PIN trước khi mở VNC.');
        if (typeof window.openPairKeypadModal === 'function') {
          window.openPairKeypadModal('control-unlock', { targetNodeId: nid });
        }
        return null;
      }
      if (!res.ok || !data?.ok) {
        toast(`❌ Không mở được VNC Tunnel: ${data?.error || `HTTP ${res.status}`}`);
        return null;
      }
      activeVncTunnel = data;
      renderCard();
      if (data.vncUri) {
        await copyText(data.vncUri, `Đã mở VNC Tunnel (${data.mode}) & copy ${data.vncUri}`);
      } else {
        toast(`✅ Đã mở VNC Relay (${data.mode}): ${data.wsPath}`);
      }
      return data;
    } catch (err) {
      toast(`❌ Lỗi mở VNC Tunnel: ${err?.message || 'network'}`);
      return null;
    }
  }

  async function closeMacVncTunnel() {
    if (!activeVncTunnel?.tunnelId) return;
    const tid = activeVncTunnel.tunnelId;
    activeVncTunnel = null;
    try {
      await fetch('/api/macos/vnc-tunnel/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tunnelId: tid })
      });
    } catch {}
    renderCard();
    toast('Đã đóng VNC Tunnel.');
  }

  function closePtyModal() {
    if (ptyWs) {
      try { ptyWs.close(); } catch {}
      ptyWs = null;
    }
    document.getElementById('macos-pty-modal')?.remove();
  }

  function openInteractivePtyModal(cwd = '', targetNodeId = '') {
    closePtyModal();
    const modal = document.createElement('div');
    modal.id = 'macos-pty-modal';
    modal.className = 'editor-modal macos-pty-modal';
    modal.innerHTML = [
      '<div class="editor-card macos-pty-card">',
      '  <div class="editor-head">',
      '    <div><strong>⚡ Interactive PTY Terminal (macOS / zsh)</strong><div class="proj-path" id="macos-pty-status">Đang kết nối WebSocket...</div></div>',
      '    <button type="button" class="btn btn-danger-xs" id="btn-pty-close">✖ Đóng</button>',
      '  </div>',
      '  <pre id="macos-pty-output" class="macos-pty-output"></pre>',
      '  <div class="macos-pty-input-row">',
      '    <input id="macos-pty-input" type="text" placeholder="Nhập lệnh và nhấn Enter..." autocomplete="off" />',
      '    <button type="button" class="btn btn-primary btn-xs" id="btn-pty-send">Gửi</button>',
      '    <button type="button" class="btn btn-ghost btn-xs" id="btn-pty-ctrlc">Ctrl+C</button>',
      '  </div>',
      '</div>'
    ].join('');
    document.body.appendChild(modal);

    const outEl = modal.querySelector('#macos-pty-output');
    const stEl = modal.querySelector('#macos-pty-status');
    const inpEl = modal.querySelector('#macos-pty-input');
    const appendOut = (txt) => {
      if (!outEl) return;
      outEl.textContent += String(txt || '');
      if (outEl.textContent.length > 60_000) outEl.textContent = outEl.textContent.slice(-50_000);
      outEl.scrollTop = outEl.scrollHeight;
    };

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams();
    if (cwd) qs.set('cwd', cwd);
    if (targetNodeId) qs.set('nodeId', targetNodeId);
    const qsStr = qs.toString();
    const wsUrl = `${proto}//${location.host}/ws/terminal-pty${qsStr ? `?${qsStr}` : ''}`;
    try {
      ptyWs = new WebSocket(wsUrl);
      ptyWs.onopen = () => { if (stEl) stEl.textContent = 'Đã kết nối shell tương tác'; inpEl?.focus(); };
      ptyWs.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data || ''));
          if (msg.type === 'output') appendOut(msg.data);
          else if (msg.type === 'exit') { if (stEl) stEl.textContent = `Tiến trình đã kết thúc (exit ${msg.code ?? 0})`; }
          else appendOut(ev.data);
        } catch {
          appendOut(ev.data);
        }
      };
      ptyWs.onerror = () => { if (stEl) stEl.textContent = 'Lỗi kết nối PTY WebSocket'; };
      ptyWs.onclose = () => { if (stEl && stEl.textContent.includes('Đã kết nối')) stEl.textContent = 'Đã ngắt kết nối'; };
    } catch (err) {
      if (stEl) stEl.textContent = `Không mở được WebSocket: ${err?.message || ''}`;
    }

    const sendLine = () => {
      if (!ptyWs || ptyWs.readyState !== 1 || !inpEl) return;
      ptyWs.send(JSON.stringify({ type: 'input', data: `${inpEl.value}\n` }));
      inpEl.value = '';
    };
    modal.querySelector('#btn-pty-send')?.addEventListener('click', sendLine);
    modal.querySelector('#btn-pty-ctrlc')?.addEventListener('click', () => {
      if (ptyWs && ptyWs.readyState === 1) ptyWs.send(JSON.stringify({ type: 'input', data: '\x03' }));
    });
    modal.querySelector('#btn-pty-close')?.addEventListener('click', closePtyModal);
    inpEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendLine(); });
  }

  function expandForMissingPermission(missingList = []) {
    expandedOverride = true;
    refresh(lastNodeId, { force: true });
    if (Array.isArray(missingList) && missingList.length > 0) {
      toast(`⚠️ Thiếu quyền hệ điều hành macOS: ${missingList.join(', ')}. Đã mở Checklist khắc phục.`);
    }
  }

  function onMeshUpdated(mesh, detailNodeId = undefined) {
    if (mesh) lastMesh = mesh;
    if (detailNodeId !== undefined) lastDetailNodeId = String(detailNodeId || '');
    const targetNode = resolveCurrentTargetNode(lastMesh);
    if (!isMacNode(targetNode)) {
      if (lastAudit) {
        lastNodeId = '';
        lastAudit = null;
        lastVolumes = [];
        renderCard();
      }
      return;
    }
    if (lastNodeId !== targetNode.nodeId) {
      refresh(targetNode.nodeId, { force: true, mesh: lastMesh });
    }
  }

  function closeMacNativeRemoteModal() {
    if (bridgeTestWs) {
      try { bridgeTestWs.close(); } catch {}
      bridgeTestWs = null;
    }
    document.getElementById('macos-native-remote-modal')?.remove();
  }

  function openMacNativeRemoteModal(data = {}) {
    closeMacNativeRemoteModal();
    const nodeId = String(data.targetNodeId || data.nodeId || lastDetailNodeId || lastNodeId || '').trim();
    const nodeName = String(data.nodeName || nodeId || 'macOS').trim();
    const host = String(data.host || data.tailscaleIp || data.lanIp || '').trim();
    const vncPort = Number(data.vncPort || data.nativeRemote?.vncPort || 5900) || 5900;
    const sshPort = Number(data.sshPort || data.nativeRemote?.sshPort || 22) || 22;
    const vncAvailable = Boolean(data.vncAvailable ?? data.nativeRemote?.vncAvailable);
    const sshAvailable = Boolean(data.sshAvailable ?? data.nativeRemote?.sshAvailable);
    const vncUri = String(data.vncUri || (host ? `vnc://${host}:${vncPort}` : '')).trim();
    const wsBridgePath = String(data.wsBridgePath || `/ws/macos-vnc-bridge?targetNodeId=${encodeURIComponent(nodeId)}&port=${vncPort}`).trim();
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsBridgeUrl = `${wsProto}//${location.host}${wsBridgePath}`;
    const sshUser = String(data.sshUser || '').trim();
    const sshCommand = String(data.sshCommand || (host ? `ssh ${sshUser ? `${sshUser}@` : ''}${host}${sshPort !== 22 ? ` -p ${sshPort}` : ''}` : '')).trim();
    const cmds = data.commands || {
      enableSsh: 'sudo systemsetup -setremotelogin on',
      enableScreenSharing: 'sudo launchctl load -w /System/Library/LaunchDaemons/com.apple.screensharing.plist',
      sharingUrl: 'x-apple.systempreferences:com.apple.Sharing-Settings.extension'
    };
    const hasRustDesk = Boolean(data.rustdeskAvailable || data.rustdeskId);

    const modal = document.createElement('div');
    modal.id = 'macos-native-remote-modal';
    modal.className = 'editor-modal macos-native-remote-modal';
    modal.innerHTML = [
      '<div class="editor-card macos-nr-card">',
      '  <div class="editor-head">',
      `    <div><strong>🍎 Native macOS Remote — ${esc(nodeName)}</strong><div class="proj-path">${host ? esc(host) : 'Chưa xác định IP Tailscale/LAN'}</div></div>`,
      '    <button type="button" class="btn btn-danger-xs" id="btn-nr-close">✖ Đóng</button>',
      '  </div>',
      '  <div class="iar-scope-chips">',
      `    <span class="pill ${vncAvailable ? 'pill-ok' : 'pill-warn'}">${vncAvailable ? '✅' : '⚠️'} Screen Sharing :${vncPort}</span>`,
      `    <span class="pill ${sshAvailable ? 'pill-ok' : 'pill-warn'}">${sshAvailable ? '✅' : '⚠️'} Remote Login (SSH :${sshPort})</span>`,
      data.tailscaleIp ? `    <span class="pill pill-idle">Tailscale: ${esc(data.tailscaleIp)}</span>` : '',
      '  </div>',
      vncAvailable && vncUri
        ? [
            '  <div class="macos-nr-option">',
            '    <div class="macos-nr-option-head"><strong>1. Kết nối trực tiếp Native VNC (không cần RustDesk)</strong><span class="pill pill-ok">Khuyên dùng</span></div>',
            `    <code class="macos-nr-uri">${esc(vncUri)}</code>`,
            '    <div class="muted small-text">Mac: mở Screen Sharing gốc • Linux: Remmina / TigerVNC • Windows: TigerVNC.</div>',
            '    <div class="btn-group">',
            `      <a class="btn btn-primary btn-xs" href="${esc(vncUri)}">🍎 Mở Screen Sharing / VNC trực tiếp</a>`,
            '      <button type="button" class="btn btn-ghost btn-xs" id="btn-nr-copy-vnc">📋 Copy URI</button>',
            '    </div>',
            '  </div>',
            '  <div class="macos-nr-option">',
            '    <div class="macos-nr-option-head"><strong>2. WS-to-TCP Bridge tích hợp (ACL/PIN qua TunLink)</strong><span class="pill pill-idle">Built-in</span></div>',
            `    <code class="macos-nr-uri">${esc(wsBridgeUrl)}</code>`,
            '    <div class="btn-group">',
            '      <button type="button" class="btn btn-secondary btn-xs" id="btn-nr-test-bridge">🔌 Kết nối WS↔TCP Bridge (:5900)</button>',
            '      <button type="button" class="btn btn-ghost btn-xs" id="btn-nr-copy-ws">📋 Copy WS URL</button>',
            '      <button type="button" class="btn btn-ghost btn-xs" id="btn-nr-ssh-tunnel">🔐 SSH+Tailscale Tunnel</button>',
            '      <button type="button" class="btn btn-ghost btn-xs" id="btn-nr-open-web">🌐 Remote Web</button>',
            '    </div>',
            '    <div id="macos-nr-bridge-status" class="muted macos-nr-status">Nhấn "Kết nối WS↔TCP Bridge" để xác minh luồng RFB/VNC trực tiếp qua TunLink.</div>',
            '  </div>'
          ].join('')
        : '',
      sshAvailable && sshCommand
        ? [
            '  <div class="macos-nr-option">',
            '    <div class="macos-nr-option-head"><strong>SSH trực tiếp (cổng ' + sshPort + ')</strong></div>',
            `    <code class="macos-nr-cmd">${esc(sshCommand)}</code>`,
            '    <div class="btn-group"><button type="button" class="btn btn-ghost btn-xs" id="btn-nr-copy-ssh">📋 Copy lệnh SSH</button></div>',
            '  </div>'
          ].join('')
        : '',
      hasRustDesk
        ? [
            '  <div class="macos-nr-option">',
            '    <div class="macos-nr-option-head"><strong>Tùy chọn phụ: RustDesk</strong></div>',
            '    <div class="btn-group"><button type="button" class="btn btn-secondary btn-xs" id="btn-nr-rustdesk">🦀 Mở RustDesk</button></div>',
            '  </div>'
          ].join('')
        : '',
      `  <div class="${vncAvailable ? 'macos-nr-option' : 'macos-nr-enable-box'}">`,
      `    <div class="macos-nr-option-head"><strong>${vncAvailable ? 'Quản lý Screen Sharing &amp; Remote Login (macOS)' : '⚠️ Screen Sharing (:5900) chưa bật — Bật nhanh 1 chạm'}</strong></div>`,
      '    <div class="btn-group">',
      '      <button type="button" class="btn btn-secondary btn-xs" data-nr-enable="vnc">⚡ Bật Screen Sharing (:5900)</button>',
      '      <button type="button" class="btn btn-secondary btn-xs" data-nr-enable="ssh">⚡ Bật Remote Login (SSH :22)</button>',
      '      <button type="button" class="btn btn-ghost btn-xs" data-nr-enable="open-sharing">⚙️ Mở System Settings → Sharing</button>',
      '    </div>',
      `    <code class="macos-nr-cmd">${esc(cmds.enableSsh || '')}</code>`,
      `    <code class="macos-nr-cmd">${esc(cmds.enableScreenSharing || '')}</code>`,
      '    <div id="macos-nr-enable-status" class="muted macos-nr-status"></div>',
      '  </div>',
      '</div>'
    ].join('');

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeMacNativeRemoteModal();
    });
    document.body.appendChild(modal);

    modal.querySelector('#btn-nr-close')?.addEventListener('click', closeMacNativeRemoteModal);
    modal.querySelector('#btn-nr-copy-vnc')?.addEventListener('click', () => copyText(vncUri, 'Đã copy link vnc://'));
    modal.querySelector('#btn-nr-copy-ws')?.addEventListener('click', () => copyText(wsBridgeUrl, 'Đã copy WS Bridge URL'));
    modal.querySelector('#btn-nr-copy-ssh')?.addEventListener('click', () => copyText(sshCommand, 'Đã copy lệnh SSH'));
    modal.querySelector('#btn-nr-ssh-tunnel')?.addEventListener('click', () => openMacVncTunnel(nodeId));
    modal.querySelector('#btn-nr-open-web')?.addEventListener('click', () => {
      closeMacNativeRemoteModal();
      if (typeof window.openRemoteDesktop === 'function') {
        window.openRemoteDesktop(nodeId, nodeName, { forceWeb: true });
      }
    });
    modal.querySelector('#btn-nr-rustdesk')?.addEventListener('click', () => {
      closeMacNativeRemoteModal();
      if (typeof window.launchRustDeskPeer === 'function') {
        window.launchRustDeskPeer(nodeId, nodeName);
      }
    });

    modal.querySelector('#btn-nr-test-bridge')?.addEventListener('click', () => {
      const stEl = modal.querySelector('#macos-nr-bridge-status');
      if (bridgeTestWs) {
        try { bridgeTestWs.close(); } catch {}
        bridgeTestWs = null;
      }
      if (stEl) stEl.textContent = `⏳ Đang mở WS↔TCP Bridge tới ${nodeName}:${vncPort}...`;
      try {
        const ws = new WebSocket(wsBridgeUrl, ['binary']);
        ws.binaryType = 'arraybuffer';
        bridgeTestWs = ws;
        let gotBanner = false;
        ws.onopen = () => {
          if (stEl) stEl.textContent = `🔗 Bridge đã kết nối — chờ banner RFB từ Screen Sharing :${vncPort}...`;
        };
        ws.onmessage = (ev) => {
          if (gotBanner) return;
          gotBanner = true;
          let txt = '';
          try {
            txt = ev.data instanceof ArrayBuffer
              ? new TextDecoder().decode(new Uint8Array(ev.data))
              : String(ev.data || '');
          } catch {}
          const banner = txt.replace(/[^\x20-\x7E]/g, '').trim() || 'TCP OK';
          if (stEl) stEl.textContent = `✅ WS↔TCP Bridge hoạt động! Phản hồi từ macOS: ${banner} (sẵn sàng cho VNC client / noVNC).`;
        };
        ws.onerror = () => {
          if (stEl && !gotBanner) stEl.textContent = '❌ Không kết nối được WS↔TCP Bridge (kiểm tra quyền ACL/PIN và Screen Sharing :5900).';
        };
        ws.onclose = (ev) => {
          if (stEl && !gotBanner) stEl.textContent = `Đã đóng bridge (code ${ev.code || 1006}${ev.reason ? `: ${ev.reason}` : ''}).`;
          if (bridgeTestWs === ws) bridgeTestWs = null;
        };
      } catch (err) {
        if (stEl) stEl.textContent = `❌ Lỗi mở WebSocket: ${err?.message || err}`;
      }
    });

    modal.querySelectorAll('[data-nr-enable]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.getAttribute('data-nr-enable') || 'vnc';
        const stEl = modal.querySelector('#macos-nr-enable-status');
        if (stEl) stEl.textContent = '⏳ Đang gửi yêu cầu tới máy macOS...';
        try {
          const res = await fetch('/api/mesh/macos/native-remote/enable', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetNodeId: nodeId, target })
          });
          const out = await safeJson(res);
          if (res.status === 403 && out?.code === 'CONTROL_PERMISSION_REQUIRED') {
            if (stEl) stEl.textContent = '🔒 Cần cấp quyền điều khiển hoặc nhập PIN trước.';
            return;
          }
          if (out?.ok) {
            if (stEl) stEl.textContent = target === 'open-sharing'
              ? '⚙️ Đã mở System Settings → Sharing trên máy Mac.'
              : '✅ Đã kích hoạt! Đang làm mới trạng thái...';
            if (out.nativeRemote && target !== 'open-sharing') {
              openMacNativeRemoteModal({
                ...data,
                vncAvailable: Boolean(out.nativeRemote.vncAvailable),
                sshAvailable: Boolean(out.nativeRemote.sshAvailable),
                nativeRemote: out.nativeRemote
              });
            }
          } else {
            if (stEl) stEl.textContent = `⚠️ ${out?.error || out?.guidance || 'Cần bật thủ công trong System Settings → Sharing.'}`;
          }
        } catch (err) {
          if (stEl) stEl.textContent = `❌ Lỗi: ${err?.message || 'network'}`;
        }
      });
    });
  }

  window.TunLinkMacOsPanel = {
    refresh,
    onMeshUpdated,
    openMacVncTunnel,
    closeMacVncTunnel,
    openMacNativeRemoteModal,
    closeMacNativeRemoteModal,
    openInteractivePtyModal,
    expandForMissingPermission
  };
})();
