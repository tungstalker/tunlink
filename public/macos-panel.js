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
  let activeRfb = null;
  let activeRfbCleanup = null;
  let activeModalTransport = 'tailscale';
  let activeRemoteClipboard = '';
  let cmdSticky = false;

  const NOVNC_PRESETS = {
    smooth: { quality: 5, compression: 5, label: 'Mượt (Tailscale)' },
    balanced: { quality: 7, compression: 3, label: 'Cân bằng' },
    crisp: { quality: 9, compression: 1, label: 'Sắc nét' },
    lowbw: { quality: 3, compression: 8, label: 'Tiết kiệm băng thông' }
  };

  function disconnectActiveNoVnc() {
    if (typeof activeRfbCleanup === 'function') {
      try { activeRfbCleanup(); } catch {}
      activeRfbCleanup = null;
    }
    if (activeRfb) {
      try { activeRfb.disconnect(); } catch {}
      activeRfb = null;
    }
    cmdSticky = false;
    activeRemoteClipboard = '';
  }

  window.addEventListener('pagehide', disconnectActiveNoVnc);
  window.addEventListener('beforeunload', disconnectActiveNoVnc);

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
    disconnectActiveNoVnc();
    if (document.fullscreenElement && document.fullscreenElement.closest?.('#macos-native-remote-modal')) {
      try { document.exitFullscreen?.(); } catch {}
    }
    document.getElementById('macos-native-remote-modal')?.remove();
  }

  function openMacNativeRemoteModal(data = {}) {
    closeMacNativeRemoteModal();
    const nodeId = String(data.targetNodeId || data.nodeId || lastDetailNodeId || lastNodeId || '').trim();
    const nodeName = String(data.nodeName || nodeId || 'macOS').trim();
    const tailscaleIp = String(data.tailscaleIp || '').trim();
    const lanIp = String(data.lanIp || '').trim();
    const fallbackHost = String(data.host || '').trim();
    const tailscaleOnline = Boolean(data.tailscaleOnline ?? tailscaleIp);
    const vncPort = Number(data.vncPort || data.nativeRemote?.vncPort || 5900) || 5900;
    const sshPort = Number(data.sshPort || data.nativeRemote?.sshPort || 22) || 22;
    const vncAvailable = Boolean(data.vncAvailable ?? data.nativeRemote?.vncAvailable);
    const sshAvailable = Boolean(data.sshAvailable ?? data.nativeRemote?.sshAvailable);
    const sshUser = String(data.sshUser || '').trim();
    const rustdeskId = String(data.rustdeskId || '').trim();
    const hasRustDesk = Boolean(data.rustdeskAvailable || rustdeskId);
    const cmds = data.commands || {
      enableSsh: 'sudo systemsetup -setremotelogin on',
      enableScreenSharing: 'sudo launchctl load -w /System/Library/LaunchDaemons/com.apple.screensharing.plist',
      sharingUrl: 'x-apple.systempreferences:com.apple.Sharing-Settings.extension'
    };

    const hasBothTransports = Boolean(tailscaleIp && lanIp && tailscaleIp !== lanIp);
    activeModalTransport = tailscaleIp ? 'tailscale' : (lanIp ? 'lan' : 'fallback');

    const computeEndpoints = (transport) => {
      const pick = (transport === 'lan' && lanIp)
        ? { host: lanIp, mode: 'lan', label: 'LAN' }
        : (tailscaleIp
          ? { host: tailscaleIp, mode: 'tailscale', label: 'Tailscale' }
          : (lanIp
            ? { host: lanIp, mode: 'lan', label: 'LAN' }
            : { host: fallbackHost, mode: 'fallback', label: 'Direct' }));
      const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const preferQs = pick.mode === 'lan' && hasBothTransports ? '&prefer=lan' : '';
      const wsBridgePath = `/ws/macos-vnc-bridge?targetNodeId=${encodeURIComponent(nodeId)}&port=${vncPort}${preferQs}`;
      const wsBridgeUrl = `${wsProto}//${location.host}${wsBridgePath}`;
      const vncUri = pick.host ? `vnc://${pick.host}:${vncPort}` : '';
      const sshCommand = pick.host
        ? `ssh ${sshUser ? `${sshUser}@` : ''}${pick.host}${sshPort !== 22 ? ` -p ${sshPort}` : ''}`
        : '';
      const moonlightUri = pick.host ? `moonlight://${pick.host}` : '';
      const rustdeskUri = rustdeskId ? `rustdesk://connection/new/${encodeURIComponent(rustdeskId)}` : '';
      return { ...pick, wsBridgePath, wsBridgeUrl, vncUri, sshCommand, moonlightUri, rustdeskUri };
    };

    let ep = computeEndpoints(activeModalTransport);
    const modal = document.createElement('div');
    modal.id = 'macos-native-remote-modal';
    modal.className = 'editor-modal macos-native-remote-modal';

    const transportHtml = hasBothTransports
      ? [
          '<div class="macos-nr-transport-toggle" role="group" aria-label="Chọn mạng kết nối">',
          `  <button type="button" class="macos-nr-tp-btn ${activeModalTransport === 'tailscale' ? 'is-active' : ''}" data-nr-transport="tailscale">🌐 Tailscale (${esc(tailscaleIp)})</button>`,
          `  <button type="button" class="macos-nr-tp-btn ${activeModalTransport === 'lan' ? 'is-active' : ''}" data-nr-transport="lan">🏠 LAN (${esc(lanIp)})</button>`,
          '</div>'
        ].join('')
      : (tailscaleIp
        ? `<span class="pill ${tailscaleOnline ? 'pill-ok' : 'pill-idle'}">🌐 Tailscale: ${esc(tailscaleIp)}</span>`
        : (lanIp ? `<span class="pill pill-idle">🏠 LAN: ${esc(lanIp)}</span>` : ''));

    modal.innerHTML = [
      '<div class="editor-card macos-nr-card" id="macos-nr-card">',
      '  <div class="editor-head">',
      `    <div><strong>🍎 Native macOS Remote — ${esc(nodeName)}</strong><div class="proj-path" id="macos-nr-subtitle">${ep.host ? `${esc(ep.host)} • ${esc(ep.label)}` : 'Chưa xác định IP Tailscale/LAN'}</div></div>`,
      '    <button type="button" class="btn btn-danger-xs" id="btn-nr-close">✖ Đóng</button>',
      '  </div>',
      '  <div class="iar-scope-chips macos-nr-chips">',
      `    <span class="pill ${vncAvailable ? 'pill-ok' : 'pill-warn'}">${vncAvailable ? '✅' : '⚠️'} Screen Sharing :${vncPort}</span>`,
      `    <span class="pill ${sshAvailable ? 'pill-ok' : 'pill-warn'}">${sshAvailable ? '✅' : '⚠️'} Remote Login (SSH :${sshPort})</span>`,
      transportHtml,
      '  </div>',
      vncAvailable && ep.host
        ? [
            '  <div class="macos-nr-option macos-nr-novnc-box" id="macos-nr-novnc-box">',
            '    <div class="macos-nr-option-head"><strong>1. Điều khiển trực tiếp trong TunLink (noVNC)</strong><span class="pill pill-ok">Khuyên dùng • Không cần RustDesk</span></div>',
            '    <div class="macos-nr-url-row">',
            `      <input type="text" readonly class="macos-nr-url-input" id="macos-nr-ws-input" value="${esc(ep.wsBridgeUrl)}" aria-label="WebSocket Bridge URL" />`,
            '      <button type="button" class="btn btn-ghost btn-xs macos-nr-copy-btn" id="btn-nr-copy-ws">📋 Copy</button>',
            '    </div>',
            '    <div class="btn-group macos-nr-novnc-actions" id="macos-nr-novnc-actions">',
            '      <button type="button" class="btn btn-primary btn-xs" id="btn-nr-connect-novnc">🖥️ Mở điều khiển trực tiếp (noVNC)</button>',
            '      <button type="button" class="btn btn-ghost btn-xs" id="btn-nr-ssh-tunnel">🔐 SSH+Tailscale Tunnel</button>',
            '    </div>',
            '    <div id="macos-nr-bridge-status" class="muted macos-nr-status">Mở noVNC nhúng thẳng qua WS↔TCP Bridge (xác thực ACL/PIN). Mặc định tối ưu mượt qua Tailscale.</div>',
            '    <div class="macos-novnc-stage hidden" id="macos-novnc-stage">',
            '      <div class="macos-novnc-toolbar">',
            '        <span class="pill pill-idle" id="macos-novnc-conn-pill">Đang kết nối...</span>',
            '        <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-fullscreen" title="Toàn màn hình">⛶ Fullscreen</button>',
            '        <button type="button" class="btn btn-secondary btn-xs" id="btn-novnc-scale" title="Co giãn vừa khung">📐 Scale: ON</button>',
            '        <select id="macos-novnc-quality" class="macos-novnc-select" aria-label="Chất lượng / nén">',
            '          <option value="smooth" selected>Mượt (Tailscale • Q5/C5)</option>',
            '          <option value="balanced">Cân bằng (Q7/C3)</option>',
            '          <option value="crisp">Sắc nét (Q9/C1)</option>',
            '          <option value="lowbw">Băng thông thấp (Q3/C8)</option>',
            '        </select>',
            '        <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-clip-toggle" title="Đồng bộ Clipboard">📋 Clipboard</button>',
            '        <div class="macos-novnc-keys">',
            '          <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-cmd" title="Gửi phím Command">⌘ Cmd</button>',
            '          <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-spotlight" title="Spotlight (Cmd+Space)">⌘+Space</button>',
            '          <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-cmdtab" title="Chuyển ứng dụng (Cmd+Tab)">⌘+Tab</button>',
            '          <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-cad" title="Gửi Ctrl+Alt+Del">Ctrl+Alt+Del</button>',
            '        </div>',
            '        <button type="button" class="btn btn-danger-xs btn-xs" id="btn-novnc-disconnect">🔌 Ngắt kết nối</button>',
            '      </div>',
            '      <div class="macos-novnc-clipboard hidden" id="macos-novnc-clipboard">',
            '        <input type="text" id="macos-novnc-clip-input" class="macos-nr-url-input" placeholder="Dán văn bản cần gửi sang máy Mac..." />',
            '        <button type="button" class="btn btn-primary btn-xs" id="btn-novnc-clip-send">Gửi sang Mac</button>',
            '        <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-clip-copy">Copy từ Mac</button>',
            '      </div>',
            '      <div class="macos-novnc-screen" id="macos-novnc-screen">',
            '        <div class="macos-novnc-auth hidden" id="macos-novnc-auth">',
            '          <div class="macos-novnc-auth-card">',
            `            <strong>🔐 Xác thực Screen Sharing (${esc(nodeName)})</strong>`,
            '            <div class="muted small-text" id="macos-novnc-auth-msg">Nhập tài khoản macOS hoặc mật khẩu VNC để điều khiển.</div>',
            '            <label class="macos-novnc-auth-field" id="macos-novnc-auth-user-wrap">Username',
            `              <input type="text" id="macos-novnc-auth-user" value="${esc(sshUser)}" autocomplete="username" />`,
            '            </label>',
            '            <label class="macos-novnc-auth-field">Password',
            '              <input type="password" id="macos-novnc-auth-pass" autocomplete="current-password" />',
            '            </label>',
            '            <div class="btn-group">',
            '              <button type="button" class="btn btn-primary btn-xs" id="btn-novnc-auth-submit">Kết nối</button>',
            '              <button type="button" class="btn btn-ghost btn-xs" id="btn-novnc-auth-cancel">Hủy</button>',
            '            </div>',
            '          </div>',
            '        </div>',
            '      </div>',
            '    </div>',
            '  </div>',
            '  <div class="macos-nr-option">',
            '    <div class="macos-nr-option-head"><strong>2. Native VNC (mở bằng app hệ thống)</strong><span class="pill pill-ok">Nhẹ &amp; Ổn định</span></div>',
            '    <div class="macos-nr-url-row">',
            `      <input type="text" readonly class="macos-nr-url-input" id="macos-nr-vnc-input" value="${esc(ep.vncUri)}" aria-label="VNC URI" />`,
            '      <button type="button" class="btn btn-ghost btn-xs macos-nr-copy-btn" id="btn-nr-copy-vnc">📋 Copy</button>',
            '    </div>',
            '    <div class="muted small-text">Mac: Apple Screen Sharing • Linux: Remmina / TigerVNC • Windows: TigerVNC.</div>',
            '    <div class="btn-group">',
            `      <a class="btn btn-secondary btn-xs" id="macos-nr-vnc-link" href="${esc(ep.vncUri)}">🍎 Mở Screen Sharing / VNC gốc</a>`,
            '    </div>',
            '  </div>'
          ].join('')
        : '',
      sshAvailable && ep.sshCommand
        ? [
            '  <div class="macos-nr-option">',
            `    <div class="macos-nr-option-head"><strong>SSH trực tiếp (cổng ${sshPort})</strong></div>`,
            '    <div class="macos-nr-cmd-row">',
            `      <code class="macos-nr-cmd" id="macos-nr-ssh-code">${esc(ep.sshCommand)}</code>`,
            '      <button type="button" class="btn btn-ghost btn-xs macos-nr-copy-btn" id="btn-nr-copy-ssh">📋 Copy</button>',
            '    </div>',
            '  </div>'
          ].join('')
        : '',
      '  <details class="macos-nr-fallback">',
      '    <summary>Dự phòng: RustDesk / Sunshine-Moonlight (nếu cần 60 FPS)</summary>',
      '    <div class="macos-nr-fallback-body">',
      ep.moonlightUri
        ? [
            '      <div class="macos-nr-url-row">',
            `        <input type="text" readonly class="macos-nr-url-input" id="macos-nr-moonlight-input" value="${esc(ep.moonlightUri)}" aria-label="Moonlight URI" />`,
            `        <a class="btn btn-ghost btn-xs macos-nr-copy-btn" id="macos-nr-moonlight-link" href="${esc(ep.moonlightUri)}">🌙 Moonlight</a>`,
            '      </div>'
          ].join('')
        : '',
      hasRustDesk
        ? [
            '      <div class="macos-nr-fallback-actions">',
            ep.rustdeskUri ? `        <a class="btn btn-ghost btn-xs" href="${esc(ep.rustdeskUri)}">rustdesk://</a>` : '',
            '        <button type="button" class="btn btn-secondary btn-xs" id="btn-nr-rustdesk">🦀 Mở RustDesk</button>',
            '      </div>'
          ].join('')
        : '      <div class="muted small-text">RustDesk chưa cấu hình trên máy Mac này — không bắt buộc khi đã có noVNC &amp; Native VNC.</div>',
      '    </div>',
      '  </details>',
      `  <div class="${vncAvailable ? 'macos-nr-option' : 'macos-nr-enable-box'}">`,
      `    <div class="macos-nr-option-head"><strong>${vncAvailable ? 'Quản lý Screen Sharing &amp; Remote Login (macOS)' : `⚠️ Screen Sharing (:${vncPort}) chưa bật — Bật nhanh 1 chạm`}</strong></div>`,
      '    <div class="btn-group">',
      `      <button type="button" class="btn btn-secondary btn-xs" data-nr-enable="vnc">⚡ Bật Screen Sharing (:${vncPort})</button>`,
      `      <button type="button" class="btn btn-secondary btn-xs" data-nr-enable="ssh">⚡ Bật Remote Login (SSH :${sshPort})</button>`,
      '      <button type="button" class="btn btn-ghost btn-xs" data-nr-enable="open-sharing">⚙️ Mở System Settings → Sharing</button>',
      '    </div>',
      '    <div class="macos-nr-cmd-row">',
      `      <code class="macos-nr-cmd">${esc(cmds.enableSsh || '')}</code>`,
      `      <button type="button" class="btn btn-ghost btn-xs macos-nr-copy-btn" data-nr-copy-cmd="${esc(cmds.enableSsh || '')}">📋 Copy</button>`,
      '    </div>',
      '    <div class="macos-nr-fda-tip">💡 Nếu macOS báo cần <strong>Full Disk Access</strong> khi chạy lệnh trên, chỉ cần bấm <strong>"Mở System Settings → Sharing"</strong> và gạt tay <strong>Remote Login → ON</strong>.</div>',
      '    <div class="macos-nr-cmd-row">',
      `      <code class="macos-nr-cmd">${esc(cmds.enableScreenSharing || '')}</code>`,
      `      <button type="button" class="btn btn-ghost btn-xs macos-nr-copy-btn" data-nr-copy-cmd="${esc(cmds.enableScreenSharing || '')}">📋 Copy</button>`,
      '    </div>',
      '    <div id="macos-nr-enable-status" class="muted macos-nr-status"></div>',
      '  </div>',
      '</div>'
    ].join('');

    modal.addEventListener('click', (e) => {
      if (e.target === modal && !activeRfb) closeMacNativeRemoteModal();
    });
    document.body.appendChild(modal);

    const cardEl = modal.querySelector('#macos-nr-card');
    const stEl = modal.querySelector('#macos-nr-bridge-status');
    const stageEl = modal.querySelector('#macos-novnc-stage');
    const screenEl = modal.querySelector('#macos-novnc-screen');
    const connPill = modal.querySelector('#macos-novnc-conn-pill');
    const authEl = modal.querySelector('#macos-novnc-auth');
    const authMsgEl = modal.querySelector('#macos-novnc-auth-msg');
    const authUserWrap = modal.querySelector('#macos-novnc-auth-user-wrap');
    const authUserInp = modal.querySelector('#macos-novnc-auth-user');
    const authPassInp = modal.querySelector('#macos-novnc-auth-pass');
    const clipBar = modal.querySelector('#macos-novnc-clipboard');
    const clipInp = modal.querySelector('#macos-novnc-clip-input');
    const scaleBtn = modal.querySelector('#btn-novnc-scale');
    const qualitySel = modal.querySelector('#macos-novnc-quality');

    const applyTransport = (transport) => {
      activeModalTransport = transport;
      ep = computeEndpoints(transport);
      const sub = modal.querySelector('#macos-nr-subtitle');
      if (sub) sub.textContent = ep.host ? `${ep.host} • ${ep.label}` : 'Chưa xác định IP Tailscale/LAN';
      const wsInp = modal.querySelector('#macos-nr-ws-input');
      if (wsInp) wsInp.value = ep.wsBridgeUrl;
      const vncInp = modal.querySelector('#macos-nr-vnc-input');
      if (vncInp) vncInp.value = ep.vncUri;
      const vncLink = modal.querySelector('#macos-nr-vnc-link');
      if (vncLink && ep.vncUri) vncLink.setAttribute('href', ep.vncUri);
      const sshCode = modal.querySelector('#macos-nr-ssh-code');
      if (sshCode && ep.sshCommand) sshCode.textContent = ep.sshCommand;
      const mlInp = modal.querySelector('#macos-nr-moonlight-input');
      if (mlInp) mlInp.value = ep.moonlightUri;
      const mlLink = modal.querySelector('#macos-nr-moonlight-link');
      if (mlLink && ep.moonlightUri) mlLink.setAttribute('href', ep.moonlightUri);
      modal.querySelectorAll('[data-nr-transport]').forEach((b) => {
        b.classList.toggle('is-active', b.getAttribute('data-nr-transport') === transport);
      });
    };

    modal.querySelectorAll('[data-nr-transport]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-nr-transport') || 'tailscale';
        if (activeRfb) {
          toast('🔌 Ngắt phiên noVNC hiện tại rồi bấm Mở điều khiển để chuyển mạng.');
        }
        applyTransport(next);
      });
    });

    const resetStageUi = (msg = '') => {
      stageEl?.classList.add('hidden');
      cardEl?.classList.remove('is-novnc-active');
      authEl?.classList.add('hidden');
      clipBar?.classList.add('hidden');
      if (document.fullscreenElement === screenEl || document.fullscreenElement === stageEl) {
        try { document.exitFullscreen?.(); } catch {}
      }
      if (stEl && msg) stEl.textContent = msg;
    };

    const startNoVnc = async () => {
      if (bridgeTestWs) {
        try { bridgeTestWs.close(); } catch {}
        bridgeTestWs = null;
      }
      disconnectActiveNoVnc();
      if (!screenEl) return;
      screenEl.querySelectorAll('canvas, div:not(#macos-novnc-auth):not(.macos-novnc-auth-card):not(.macos-novnc-auth-field):not(.btn-group):not(.muted)').forEach((el) => {
        if (!el.closest('#macos-novnc-auth')) el.remove();
      });

      cardEl?.classList.add('is-novnc-active');
      stageEl?.classList.remove('hidden');
      if (connPill) { connPill.className = 'pill pill-warn'; connPill.textContent = `⏳ Kết nối (${ep.label})...`; }
      if (stEl) stEl.textContent = `⏳ Đang tải noVNC và mở WS↔TCP Bridge (${ep.label}: ${ep.host}:${vncPort})...`;

      let RFB;
      try {
        const mod = await import('/vendor/novnc/core/rfb.js');
        RFB = mod?.default;
        if (typeof RFB !== 'function') throw new Error('Không tìm thấy RFB class');
      } catch (err) {
        resetStageUi(`❌ Không tải được noVNC: ${err?.message || err}`);
        return;
      }

      const mountDiv = document.createElement('div');
      mountDiv.className = 'macos-novnc-canvas-mount';
      screenEl.insertBefore(mountDiv, authEl || null);

      let rfb;
      try {
        rfb = new RFB(mountDiv, ep.wsBridgeUrl, { wsProtocols: ['binary'] });
      } catch (err) {
        mountDiv.remove();
        resetStageUi(`❌ Lỗi mở noVNC WebSocket: ${err?.message || err}`);
        return;
      }

      activeRfb = rfb;
      const preset = NOVNC_PRESETS[qualitySel?.value || 'smooth'] || NOVNC_PRESETS.smooth;
      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.qualityLevel = preset.quality;
      rfb.compressionLevel = preset.compression;
      rfb.showDotCursor = true;
      if (scaleBtn) scaleBtn.textContent = '📐 Scale: ON';

      const onConnect = () => {
        if (connPill) { connPill.className = 'pill pill-ok'; connPill.textContent = `✅ Đang điều khiển (${ep.label})`; }
        if (stEl) stEl.textContent = `✅ Đã kết nối noVNC tới ${nodeName} (${ep.host}:${vncPort}) — ${preset.label}.`;
        authEl?.classList.add('hidden');
        try { rfb.focus(); } catch {}
      };
      const onDisconnect = (ev) => {
        const clean = Boolean(ev?.detail?.clean);
        if (connPill) { connPill.className = 'pill pill-idle'; connPill.textContent = 'Đã ngắt kết nối'; }
        disconnectActiveNoVnc();
        mountDiv.remove();
        resetStageUi(clean
          ? '🔌 Đã ngắt kết nối noVNC và dọn sạch socket TCP/WS.'
          : '⚠️ Phiên noVNC bị ngắt (kiểm tra quyền ACL/PIN, mạng Tailscale/LAN và Screen Sharing :5900).');
      };
      const onCreds = (ev) => {
        const types = Array.isArray(ev?.detail?.types) ? ev.detail.types : [];
        const needUser = types.includes('username');
        if (authUserWrap) authUserWrap.style.display = needUser ? 'flex' : 'none';
        if (authMsgEl) authMsgEl.textContent = needUser
          ? 'Screen Sharing macOS yêu cầu tài khoản đăng nhập (Username + Password).'
          : 'Nhập mật khẩu Screen Sharing / VNC.';
        authEl?.classList.remove('hidden');
        setTimeout(() => (needUser && !authUserInp?.value ? authUserInp : authPassInp)?.focus(), 50);
      };
      const onSecFail = (ev) => {
        const reason = String(ev?.detail?.reason || 'Sai thông tin xác thực hoặc kiểu bảo mật VNC không tương thích.');
        if (authMsgEl) authMsgEl.textContent = `❌ ${reason}`;
        authEl?.classList.remove('hidden');
        if (stEl) stEl.textContent = `❌ Xác thực VNC thất bại: ${reason}`;
      };
      const onClipboard = (ev) => {
        activeRemoteClipboard = String(ev?.detail?.text || '');
        if (clipInp && activeRemoteClipboard) clipInp.value = activeRemoteClipboard;
      };
      const onDesktopName = (ev) => {
        const title = String(ev?.detail?.name || '').trim();
        if (title && stEl && activeRfb) stEl.textContent = `✅ Đang điều khiển: ${title} (${ep.host}:${vncPort})`;
      };

      rfb.addEventListener('connect', onConnect);
      rfb.addEventListener('disconnect', onDisconnect);
      rfb.addEventListener('credentialsrequired', onCreds);
      rfb.addEventListener('securityfailure', onSecFail);
      rfb.addEventListener('clipboard', onClipboard);
      rfb.addEventListener('desktopname', onDesktopName);

      activeRfbCleanup = () => {
        rfb.removeEventListener('connect', onConnect);
        rfb.removeEventListener('disconnect', onDisconnect);
        rfb.removeEventListener('credentialsrequired', onCreds);
        rfb.removeEventListener('securityfailure', onSecFail);
        rfb.removeEventListener('clipboard', onClipboard);
        rfb.removeEventListener('desktopname', onDesktopName);
        mountDiv.remove();
      };
    };

    const submitAuth = () => {
      if (!activeRfb) return;
      const creds = { password: authPassInp?.value || '' };
      if (authUserWrap && authUserWrap.style.display !== 'none') {
        creds.username = authUserInp?.value || '';
      }
      authEl?.classList.add('hidden');
      try { activeRfb.sendCredentials(creds); } catch {}
    };

    modal.querySelector('#btn-nr-close')?.addEventListener('click', closeMacNativeRemoteModal);
    modal.querySelector('#btn-nr-copy-vnc')?.addEventListener('click', () => copyText(ep.vncUri, 'Đã copy link vnc://'));
    modal.querySelector('#btn-nr-copy-ws')?.addEventListener('click', () => copyText(ep.wsBridgeUrl, 'Đã copy WS Bridge URL'));
    modal.querySelector('#btn-nr-copy-ssh')?.addEventListener('click', () => copyText(ep.sshCommand, 'Đã copy lệnh SSH'));
    modal.querySelectorAll('[data-nr-copy-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.getAttribute('data-nr-copy-cmd') || '', 'Đã copy lệnh macOS'));
    });
    modal.querySelector('#btn-nr-ssh-tunnel')?.addEventListener('click', () => openMacVncTunnel(nodeId));
    modal.querySelector('#btn-nr-connect-novnc')?.addEventListener('click', startNoVnc);
    modal.querySelector('#btn-novnc-disconnect')?.addEventListener('click', () => {
      disconnectActiveNoVnc();
      resetStageUi('🔌 Đã ngắt kết nối noVNC.');
    });
    modal.querySelector('#btn-novnc-auth-submit')?.addEventListener('click', submitAuth);
    modal.querySelector('#btn-novnc-auth-cancel')?.addEventListener('click', () => {
      disconnectActiveNoVnc();
      resetStageUi('Đã hủy xác thực noVNC.');
    });
    authPassInp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
    authUserInp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') authPassInp?.focus(); });

    modal.querySelector('#btn-novnc-fullscreen')?.addEventListener('click', () => {
      const target = stageEl || screenEl;
      if (!target) return;
      if (document.fullscreenElement) document.exitFullscreen?.();
      else target.requestFullscreen?.().catch(() => {});
    });
    scaleBtn?.addEventListener('click', () => {
      if (!activeRfb) return;
      activeRfb.scaleViewport = !activeRfb.scaleViewport;
      scaleBtn.textContent = `📐 Scale: ${activeRfb.scaleViewport ? 'ON' : 'OFF'}`;
    });
    qualitySel?.addEventListener('change', () => {
      const p = NOVNC_PRESETS[qualitySel.value] || NOVNC_PRESETS.smooth;
      if (activeRfb) {
        activeRfb.qualityLevel = p.quality;
        activeRfb.compressionLevel = p.compression;
      }
      if (stEl && activeRfb) stEl.textContent = `🎚️ Chế độ hình ảnh: ${p.label} (Q${p.quality}/C${p.compression}).`;
    });
    modal.querySelector('#btn-novnc-clip-toggle')?.addEventListener('click', () => {
      clipBar?.classList.toggle('hidden');
      if (!clipBar?.classList.contains('hidden')) clipInp?.focus();
    });
    modal.querySelector('#btn-novnc-clip-send')?.addEventListener('click', () => {
      if (!activeRfb || !clipInp) return;
      activeRfb.clipboardPasteFrom(clipInp.value || '');
      toast('📋 Đã gửi Clipboard sang máy Mac.');
      try { activeRfb.focus(); } catch {}
    });
    modal.querySelector('#btn-novnc-clip-copy')?.addEventListener('click', () => {
      copyText(activeRemoteClipboard || clipInp?.value || '', 'Đã copy Clipboard từ máy Mac');
    });
    modal.querySelector('#btn-novnc-cmd')?.addEventListener('click', (e) => {
      if (!activeRfb) return;
      cmdSticky = !cmdSticky;
      e.currentTarget.classList.toggle('is-active', cmdSticky);
      activeRfb.sendKey(0xFFEB, 'MetaLeft', cmdSticky);
      if (!cmdSticky) try { activeRfb.focus(); } catch {}
    });
    modal.querySelector('#btn-novnc-spotlight')?.addEventListener('click', () => {
      if (!activeRfb) return;
      activeRfb.sendKey(0xFFEB, 'MetaLeft', true);
      activeRfb.sendKey(0x0020, 'Space', true);
      activeRfb.sendKey(0x0020, 'Space', false);
      activeRfb.sendKey(0xFFEB, 'MetaLeft', false);
      try { activeRfb.focus(); } catch {}
    });
    modal.querySelector('#btn-novnc-cmdtab')?.addEventListener('click', () => {
      if (!activeRfb) return;
      activeRfb.sendKey(0xFFEB, 'MetaLeft', true);
      activeRfb.sendKey(0xFF09, 'Tab', true);
      activeRfb.sendKey(0xFF09, 'Tab', false);
      activeRfb.sendKey(0xFFEB, 'MetaLeft', false);
      try { activeRfb.focus(); } catch {}
    });
    modal.querySelector('#btn-novnc-cad')?.addEventListener('click', () => {
      if (!activeRfb) return;
      activeRfb.sendCtrlAltDel();
      try { activeRfb.focus(); } catch {}
    });
    modal.querySelector('#btn-nr-rustdesk')?.addEventListener('click', () => {
      closeMacNativeRemoteModal();
      if (typeof window.launchRustDeskPeer === 'function') {
        window.launchRustDeskPeer(nodeId, nodeName);
      }
    });

    modal.querySelectorAll('[data-nr-enable]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.getAttribute('data-nr-enable') || 'vnc';
        const enSt = modal.querySelector('#macos-nr-enable-status');
        if (enSt) enSt.textContent = '⏳ Đang gửi yêu cầu tới máy macOS...';
        try {
          const res = await fetch('/api/mesh/macos/native-remote/enable', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetNodeId: nodeId, target })
          });
          const out = await safeJson(res);
          if (res.status === 403 && out?.code === 'CONTROL_PERMISSION_REQUIRED') {
            if (enSt) enSt.textContent = '🔒 Cần cấp quyền điều khiển hoặc nhập PIN trước.';
            return;
          }
          if (out?.ok) {
            if (enSt) enSt.textContent = target === 'open-sharing'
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
            if (enSt) enSt.textContent = `⚠️ ${out?.error || out?.guidance || 'Cần bật thủ công trong System Settings → Sharing.'}`;
          }
        } catch (err) {
          if (enSt) enSt.textContent = `❌ Lỗi: ${err?.message || 'network'}`;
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
