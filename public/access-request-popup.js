(function () {
  'use strict';

  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (document.getElementById('incoming-access-request-modal')) return;

  const SCOPE_LABELS = {
    'full_control': 'Toàn quyền vận hành (Terminal + Sudo + Ổ cứng + Remote)',
    'remote_terminal_sudo': 'Terminal & Sudo không hỏi mật khẩu',
    'storage_full_access': 'Toàn quyền ổ cứng & /Volumes/*',
    'remote_desktop_power': 'Màn hình từ xa (VNC/RustDesk) & Nguồn điện',
    'remote.rustdesk': 'Điều khiển từ xa qua RustDesk',
    'remote.crossdesk': 'Điều khiển từ xa qua CrossDesk',
    'remote.rdp': 'Điều khiển từ xa qua RDP (60 FPS)',
    'remote.web': 'Điều khiển màn hình từ xa',
    'nas.host': 'Quản lý ổ đĩa & chia sẻ NAS',
    'explorer': 'Duyệt tệp từ xa',
    'machine-setup': 'Xem / cài đặt phần mềm',
    'control.all': 'Điều khiển máy từ xa'
  };

  let activeReq = null;
  let countdownTimer = null;
  let ws = null;
  let wsReconnectTimer = null;
  let selfNodeId = '';

  function ensureModal() {
    let el = document.getElementById('tunlink-global-iar-modal');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'tunlink-global-iar-modal';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'tg-iar-title');
    el.style.cssText = 'position:fixed;inset:0;z-index:2147483200;display:none;align-items:center;justify-content:center;background:rgba(2,6,23,0.72);padding:16px;';
    el.innerHTML = [
      '<div style="width:min(420px,96vw);background:#111827;color:#f8fafc;border:1px solid rgba(96,165,250,0.55);border-radius:14px;padding:18px;box-shadow:0 22px 60px rgba(0,0,0,0.6);font-family:inherit;">',
      '  <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">',
      '    <strong id="tg-iar-title" style="font-size:1rem;">🔐 Yêu cầu cấp quyền điều khiển</strong>',
      '    <span id="tg-iar-countdown" style="font-size:0.75rem;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(245,158,11,0.22);color:#fcd34d;">60s</span>',
      '  </div>',
      '  <p id="tg-iar-desc" style="margin:0 0 8px;font-size:0.86rem;line-height:1.45;"></p>',
      '  <div id="tg-iar-scope" style="margin:0 0 10px;padding:8px 10px;border-radius:8px;background:rgba(30,58,138,0.25);border:1px solid rgba(96,165,250,0.3);font-size:0.8rem;"></div>',
      '  <label style="display:flex;align-items:center;gap:8px;font-size:0.82rem;cursor:pointer;margin-bottom:12px;">',
      '    <input type="checkbox" id="tg-iar-remember" checked />',
      '    <span>Nhớ quyền cho máy này</span>',
      '  </label>',
      '  <div id="tg-iar-error" style="display:none;color:#fca5a5;font-size:0.8rem;margin-bottom:10px;"></div>',
      '  <div style="display:flex;justify-content:flex-end;gap:8px;">',
      '    <button type="button" id="tg-iar-reject" style="padding:7px 14px;border-radius:8px;border:1px solid rgba(148,163,184,0.4);background:transparent;color:#e2e8f0;font-weight:600;cursor:pointer;">❌ Từ chối</button>',
      '    <button type="button" id="tg-iar-approve" style="padding:7px 14px;border-radius:8px;border:none;background:#2563eb;color:#ffffff;font-weight:700;cursor:pointer;">✅ Cho phép</button>',
      '  </div>',
      '</div>'
    ].join('');
    document.body.appendChild(el);
    el.querySelector('#tg-iar-approve')?.addEventListener('click', () => respond('approve'));
    el.querySelector('#tg-iar-reject')?.addEventListener('click', () => respond('reject'));
    return el;
  }

  function closeModal() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    activeReq = null;
    const el = document.getElementById('tunlink-global-iar-modal');
    if (el) el.style.display = 'none';
  }

  function showModal(reqObj) {
    if (!reqObj || reqObj.status !== 'pending') return;
    if (selfNodeId && reqObj.to_node_id && reqObj.to_node_id !== selfNodeId) return;
    if (activeReq && activeReq.request_id === reqObj.request_id) return;
    activeReq = reqObj;
    const modal = ensureModal();
    const fromName = String(reqObj.from_node_name || reqObj.from_node_id || 'Máy khác');
    const scopeText = SCOPE_LABELS[reqObj.scope] || reqObj.scope || 'Điều khiển máy từ xa';
    const descEl = modal.querySelector('#tg-iar-desc');
    const scopeEl = modal.querySelector('#tg-iar-scope');
    const cdEl = modal.querySelector('#tg-iar-countdown');
    const rememberEl = modal.querySelector('#tg-iar-remember');
    const errEl = modal.querySelector('#tg-iar-error');
    const approveBtn = modal.querySelector('#tg-iar-approve');
    const rejectBtn = modal.querySelector('#tg-iar-reject');
    if (descEl) {
      descEl.textContent = '';
      descEl.appendChild(document.createTextNode('Máy '));
      const strong = document.createElement('strong');
      strong.textContent = `"${fromName}"`;
      descEl.appendChild(strong);
      descEl.appendChild(document.createTextNode(' đang xin quyền truy cập máy này.'));
    }
    if (scopeEl) {
      const ipNote = reqObj.from_tailscale_ip ? ` • Tailscale: ${reqObj.from_tailscale_ip}` : '';
      scopeEl.textContent = `Phạm vi: ${scopeText} (${reqObj.scope || 'full_control'})${ipNote}`;
    }
    if (rememberEl) rememberEl.checked = reqObj.remember_grant !== false;
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
    if (approveBtn) approveBtn.disabled = false;
    if (rejectBtn) rejectBtn.disabled = false;

    const expiresAtMs = Number(reqObj.expires_at_ms) || Date.parse(reqObj.expires_at || '') || (Date.now() + 60000);
    const updateCd = () => {
      const rem = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
      if (cdEl) cdEl.textContent = `${rem}s`;
      if (rem <= 0) closeModal();
    };
    updateCd();
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(updateCd, 1000);
    modal.style.display = 'flex';
  }

  async function respond(decision) {
    const reqObj = activeReq;
    if (!reqObj) return;
    const modal = ensureModal();
    const approveBtn = modal.querySelector('#tg-iar-approve');
    const rejectBtn = modal.querySelector('#tg-iar-reject');
    const rememberEl = modal.querySelector('#tg-iar-remember');
    const errEl = modal.querySelector('#tg-iar-error');
    if (approveBtn) approveBtn.disabled = true;
    if (rejectBtn) rejectBtn.disabled = true;
    try {
      const res = await fetch(`/access-requests/${encodeURIComponent(reqObj.request_id)}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          remember_grant: Boolean(rememberEl && rememberEl.checked)
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) {
        if (errEl) {
          errEl.textContent = `❌ ${(data && data.error) || `HTTP ${res.status}`}`;
          errEl.style.display = 'block';
        }
        if (approveBtn) approveBtn.disabled = false;
        if (rejectBtn) rejectBtn.disabled = false;
        return;
      }
      closeModal();
    } catch (err) {
      if (errEl) {
        errEl.textContent = `❌ ${(err && err.message) || 'Lỗi mạng'}`;
        errEl.style.display = 'block';
      }
      if (approveBtn) approveBtn.disabled = false;
      if (rejectBtn) rejectBtn.disabled = false;
    }
  }

  async function pollOnce() {
    if (document.hidden) return;
    try {
      const res = await fetch('/access-requests');
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data || !data.ok) return;
      if (data.nodeId) selfNodeId = data.nodeId;
      const pending = (data.incoming || []).find((r) => r && r.status === 'pending');
      if (pending) {
        showModal(pending);
      } else if (activeReq) {
        const match = (data.incoming || []).find((r) => r && r.request_id === activeReq.request_id);
        if (!match || match.status !== 'pending') closeModal();
      }
    } catch {}
  }

  function connectWs() {
    if (typeof WebSocket === 'undefined') return;
    try {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${location.host}/ws/events`);
      ws = sock;
      sock.onopen = () => {
        try { sock.send(JSON.stringify({ type: 'subscribe', channels: ['access.requests'] })); } catch {}
        pollOnce();
      };
      sock.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data || '{}');
          if (msg && msg.type === 'event' && msg.channel === 'access.requests' && msg.payload && msg.payload.request) {
            const req = msg.payload.request;
            if (msg.payload.event === 'access_request.created' && req.status === 'pending') showModal(req);
            else if (msg.payload.event === 'access_request.updated' && activeReq && activeReq.request_id === req.request_id && req.status !== 'pending') closeModal();
          }
        } catch {}
      };
      sock.onclose = () => {
        ws = null;
        if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
        wsReconnectTimer = setTimeout(connectWs, 3500);
      };
      sock.onerror = () => { try { sock.close(); } catch {} };
    } catch {}
  }

  setTimeout(() => {
    connectWs();
    setInterval(pollOnce, 3000);
  }, 1000);
})();
