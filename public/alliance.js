/* =====================================================================
   TunLink Swarm Alliance UI (v5.7.0)
   Global Internet Swarm Federation, Official Gate, Resource Cutoff Policy,
   Give-to-Get Blockchain Wallet & Tamper-Proof TLT Ledger Explorer.
   Pure vanilla JS — zero external libraries.
   ===================================================================== */
(function () {
  'use strict';

  const DEFAULT_POLICY = {
    preset: 'local-only',
    blockAllPaidResources: true,
    allowLocalOllama: true,
    allowedLocalModels: [],
    excludedLocalModels: [],
    allowPaidApis: false,
    allowedApiProviderIds: [],
    allowPaidClis: false,
    allowedCliEngines: [],
    allowShellExecution: false,
    allowFileAccess: false,
    maxConcurrentJobs: 2,
    maxTokensPerJob: 8192,
    maxDailySharedTokens: 5000000,
    pauseWhenGpuTempAboveC: 82,
    pauseWhenLocalBusy: true,
    shareEntireLocalSwarm: true
  };

  const state = {
    visible: false,
    bound: false,
    shellReady: false,
    pollTimer: null,
    loadingStatus: false,
    loadingChain: false,
    busyActions: new Set(),
    status: null,
    chainData: null,
    lastChainHeightFetched: -1,
    chainTab: 'blocks', // 'blocks' | 'txs'
    policyDraft: null,
    policyDirty: false,
    expandedJobIds: new Set(),
    lastPolicyFp: '',
    lastPeerOptionsFp: '',
    meshNodes: []
  };

  // =========================================================================
  // Utilities & Safe Escaping
  // =========================================================================
  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function $(id) {
    return document.getElementById(id);
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
    } else {
      console.log('[Alliance]', msg);
    }
  }

  function num(val, fallback = 0) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtInt(val) {
    const n = Math.round(num(val, 0));
    try {
      return n.toLocaleString('en-US');
    } catch {
      return String(n);
    }
  }

  function fmtCompact(val) {
    const n = num(val, 0);
    if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
    if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return fmtInt(n);
  }

  function fmtRatio(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return `${n.toFixed(2)}x`;
  }

  function shortHash(str, head = 10, tail = 6) {
    const s = String(str || '').trim();
    if (!s) return '—';
    if (s.length <= head + tail + 3) return s;
    return `${s.slice(0, head)}…${s.slice(-tail)}`;
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '—';
      return d.toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        day: '2-digit',
        month: '2-digit'
      });
    } catch {
      return '—';
    }
  }

  function fmtDuration(ms) {
    const n = num(ms, 0);
    if (n <= 0) return '—';
    if (n < 1000) return `${Math.round(n)} ms`;
    return `${(n / 1000).toFixed(1)} s`;
  }

  function clonePolicy(p) {
    const src = p && typeof p === 'object' ? p : {};
    return {
      ...DEFAULT_POLICY,
      ...src,
      allowedLocalModels: Array.isArray(src.allowedLocalModels) ? [...src.allowedLocalModels] : [],
      excludedLocalModels: Array.isArray(src.excludedLocalModels) ? [...src.excludedLocalModels] : [],
      allowedApiProviderIds: Array.isArray(src.allowedApiProviderIds) ? [...src.allowedApiProviderIds] : [],
      allowedCliEngines: Array.isArray(src.allowedCliEngines) ? [...src.allowedCliEngines] : [],
      allowShellExecution: false,
      allowFileAccess: false
    };
  }

  async function copyToClipboard(text, okMsg) {
    const clean = String(text || '').trim();
    if (!clean) {
      toast('⚠️ Không có nội dung để copy.');
      return;
    }
    const legacyCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = clean;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
        await navigator.clipboard.writeText(clean);
      } else if (!legacyCopy()) {
        throw new Error('copy-unavailable');
      }
      toast(okMsg || '📋 Đã copy vào bộ nhớ tạm.');
    } catch {
      // Clipboard API bị chặn (quyền/iframe) hoặc chạy trên HTTP LAN → vẫn thử copy bằng execCommand
      if (legacyCopy()) toast(okMsg || '📋 Đã copy vào bộ nhớ tạm.');
      else toast('⚠️ Trình duyệt chặn copy tự động — hãy bôi đen và Ctrl+C.');
    }
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || data.message || `HTTP ${res.status}`);
      err.data = data;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function isTabVisible() {
    const tab = $('tab-alliance');
    return Boolean(tab && !tab.classList.contains('hidden'));
  }

  function isJobRunning(job) {
    const s = String(job?.status || '').toLowerCase();
    return ['running', 'pending', 'queued', 'starting', 'in_progress', 'dispatched', 'active'].includes(s);
  }

  function hasActiveJobs() {
    const st = state.status;
    if (!st) return false;
    if (num(st.stats?.activeIncomingJobs, 0) > 0) return true;
    const jobs = Array.isArray(st.jobs) ? st.jobs : [];
    return jobs.some(isJobRunning);
  }

  function setBusy(actionKey, busy) {
    if (busy) state.busyActions.add(actionKey);
    else state.busyActions.delete(actionKey);
  }

  function isBusy(actionKey) {
    return state.busyActions.has(actionKey);
  }

  // =========================================================================
  // Persistent Shell Creation (Preserves User Forms Across Polling)
  // =========================================================================
  function ensureShell() {
    const root = $('ally-root');
    if (!root) return false;
    if (state.shellReady && $('ally-sec-hero')) return true;

    root.innerHTML = `
      <section id="ally-sec-hero" class="card ally-hero"></section>

      <div class="ally-split-grid">
        <section id="ally-sec-attestation" class="card ally-attestation-card"></section>
        <section id="ally-sec-wallet" class="card ally-wallet-card"></section>
      </div>

      <section id="ally-sec-policy" class="card ally-policy-card">
        <div class="card-head">
          <h2>🛡️ Chính sách Chia sẻ Tài nguyên & Ngắt CLI / API Trả phí</h2>
          <div id="ally-policy-head-badges" class="btn-group"></div>
        </div>
        <div id="ally-policy-body">
          <div class="ally-empty">Đang tải chính sách tài nguyên cục bộ...</div>
        </div>
      </section>

      <section id="ally-sec-groups" class="card ally-groups-card">
        <div class="card-head">
          <h2>👥 Mạng Lưới Riêng Nhóm Bạn (0 Token • Chia sẻ tự do &amp; Nhật ký Nhận/Gửi)</h2>
          <div id="ally-groups-head-badges" class="btn-group"></div>
        </div>
        <p class="ally-small ally-groups-sub">
          Tạo mạng lưới riêng chỉ dành cho nhóm bạn thân bằng Mã mời bí mật (<code>HMAC-SHA256</code> + <code>Ed25519</code>). <strong>Không tính Token Blockchain (0 TLT)</strong> — ai thích dùng cứ dùng; vẫn giữ nguyên công tắc <strong>ngắt CLI/API trả phí</strong>, tự ẩn bí mật &amp; ghi rõ <strong>Nhật ký Nhận/Gửi từng thành viên</strong> để bạn dễ đánh giá và rút khỏi nhóm bất kỳ lúc nào.
        </p>

        <div class="ally-groups-forms">
          <form id="ally-group-create-form" class="ally-group-form-box" autocomplete="off">
            <h3>➕ Tạo Nhóm Bạn Riêng mới</h3>
            <input id="ally-group-name-input" type="text" maxlength="80" placeholder="Tên nhóm (vd: Team Dev Nhà Tùng)..." />
            <input id="ally-group-desc-input" type="text" maxlength="200" placeholder="Mô tả ngắn (tùy chọn)..." />
            <button type="submit" id="ally-group-create-btn" class="btn btn-accent btn-xs">✨ Tạo Nhóm &amp; Lấy Mã Mời</button>
          </form>

          <form id="ally-group-join-form" class="ally-group-form-box" autocomplete="off">
            <h3>🔗 Tham Gia Nhóm Bạn bằng Mã Mời</h3>
            <textarea id="ally-group-invite-input" rows="2" placeholder="Dán mã mời tla-group://... của bạn bè vào đây..."></textarea>
            <button type="submit" id="ally-group-join-btn" class="btn btn-primary btn-xs">🤝 Tham Gia Nhóm (0 Token)</button>
          </form>
        </div>

        <div id="ally-groups-list" class="ally-groups-list">
          <div class="ally-empty">Chưa có mạng lưới nhóm bạn riêng nào. Hãy tạo nhóm mới hoặc dán Mã mời để kết nối bạn bè!</div>
        </div>
      </section>

      <section id="ally-sec-defaults" class="card ally-defaults-card">
        <div class="card-head">
          <h2>⚙️ Mặc định Nhờ Liên minh cho Chat AI &amp; Dự án mới</h2>
          <div id="ally-defaults-head-badges" class="btn-group"></div>
        </div>
        <p class="ally-small" style="margin-top:4px;margin-bottom:10px;">
          Đặt sẵn chế độ <strong>BẬT / TẮT</strong> và <strong>Nhóm chỉ định mặc định</strong> để mọi đoạn chat mới và các dự án chưa chỉnh riêng tự động làm theo ý bạn (vẫn luôn tự ẩn API Key/Password &amp; cấm Shell/File).
        </p>
        <form id="ally-defaults-form" class="ally-dispatch-grid" autocomplete="off">
          <label class="checkbox-inline" style="padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--panel-2);">
            <input type="checkbox" id="ally-def-enabled" />
            <span><strong>Mặc định BẬT</strong> nhờ Liên minh hỗ trợ</span>
          </label>
          <label>
            Nhóm chỉ định / Phạm vi mặc định
            <select id="ally-def-scope">
              <option value="private-only">🔒 Chỉ Nhóm Bạn Riêng (0 Token • Bảo mật nhất)</option>
              <option value="auto-private-first">🌐 Nhóm Bạn ưu tiên + Liên minh Toàn cầu</option>
              <option value="public">⛓️ Liên minh Toàn cầu (Blockchain Token)</option>
            </select>
          </label>
          <label>
            Ngân sách Token mặc định (TLT)
            <input type="number" id="ally-def-budget" min="100" max="100000" step="250" value="4000" />
          </label>
          <label class="checkbox-inline" style="align-self:end;padding:6px 0;">
            <input type="checkbox" id="ally-def-apply-all" />
            <span>Áp dụng luôn cho các dự án đã chỉnh trước đó</span>
          </label>
          <div style="align-self:end;">
            <button type="submit" id="ally-def-save-btn" class="btn btn-primary btn-xs">💾 Lưu mặc định</button>
          </div>
        </form>
      </section>

      <section id="ally-sec-dispatch" class="card ally-dispatch-card">
        <div class="card-head">
          <h2>⚡ Gửi Việc lên Liên minh Swarm / Nhóm Bạn Riêng</h2>
          <div id="ally-dispatch-head-badges" class="btn-group"></div>
        </div>

        <form id="ally-dispatch-form" class="ally-dispatch-form" autocomplete="off">
          <label>
            Mạng lưới đích (Liên minh Toàn cầu tính Token hay Nhóm Bạn Riêng 0 Token)
            <select id="ally-dispatch-network">
              <option value="">🌐 Liên minh Toàn cầu (Blockchain Token TLT)</option>
            </select>
          </label>

          <label>
            Yêu cầu / Prompt cần Liên minh AI xử lý
            <textarea id="ally-dispatch-prompt" rows="3" placeholder="Nhập câu hỏi, bài toán code, phân tích dài hoặc yêu cầu chạy song song trên nhiều máy Liên minh..."></textarea>
          </label>

          <label>
            System Prompt (tùy chọn)
            <input id="ally-dispatch-system" type="text" placeholder="Ví dụ: Trả lời ngắn gọn bằng tiếng Việt, kèm ví dụ code sạch..." />
          </label>

          <div class="ally-dispatch-grid">
            <label>
              Chế độ phân phối
              <select id="ally-dispatch-mode">
                <option value="auto">🤖 Tự chọn máy tối ưu (Auto)</option>
                <option value="single">🎯 Chọn máy cụ thể (Single)</option>
                <option value="swarm">🌐 Chạy song song nhiều máy (Swarm)</option>
              </select>
            </label>

            <label id="ally-dispatch-peer-wrap" style="display:none;">
              Máy Liên minh mục tiêu
              <select id="ally-dispatch-peer">
                <option value="">-- Chọn máy online --</option>
              </select>
            </label>

            <label id="ally-dispatch-swarm-count-wrap" style="display:none;">
              Số máy chạy song song
              <input id="ally-dispatch-swarm-count" type="number" min="2" max="10" value="2" />
            </label>

            <label>
              Loại tác vụ
              <select id="ally-dispatch-task-type">
                <option value="general">💬 Tổng quát (General)</option>
                <option value="coding">💻 Lập trình (Coding)</option>
                <option value="reasoning">🧠 Suy luận sâu (Reasoning)</option>
                <option value="summary">📝 Tóm tắt (Summary)</option>
              </select>
            </label>

            <label>
              Model ưu tiên (tùy chọn)
              <input id="ally-dispatch-model" type="text" list="ally-shared-models-datalist" placeholder="Tự động chọn tốt nhất..." />
              <datalist id="ally-shared-models-datalist"></datalist>
            </label>

            <label>
              Ngân sách Token tối đa (TLT)
              <input id="ally-dispatch-budget" type="number" min="256" max="128000" step="256" value="4000" />
            </label>
          </div>

          <div class="ally-dispatch-footer">
            <div id="ally-dispatch-guard-hint" class="ally-dispatch-hint"></div>
            <button id="ally-dispatch-submit" type="submit" class="btn btn-primary">⚡ Gửi việc lên Liên minh Swarm</button>
          </div>
        </form>

        <div class="ally-jobs-section">
          <div class="sub-head">
            <h3>📋 Lịch sử Tác vụ Liên minh gần đây</h3>
            <span id="ally-jobs-count" class="ally-small">0 tác vụ</span>
          </div>
          <div id="ally-jobs-list" class="ally-jobs-list">
            <div class="ally-empty">Chưa có tác vụ Liên minh nào.</div>
          </div>
        </div>
      </section>

      <section id="ally-sec-peers" class="card ally-peers-card">
        <div class="card-head">
          <h2>🌍 Mạng lưới Peer Liên minh Swarm</h2>
          <div id="ally-peers-head-actions" class="btn-group"></div>
        </div>

        <form id="ally-peer-add-form" class="ally-peer-add-form" autocomplete="off">
          <input id="ally-peer-url-input" type="url" placeholder="Nhập địa chỉ Peer / Seed Node (vd: https://peer-node.trycloudflare.com)" />
          <button id="ally-peer-add-btn" type="submit" class="btn btn-secondary">➕ Kết nối Peer</button>
        </form>

        <div id="ally-seeds-wrap"></div>
        <div id="ally-peers-list">
          <div class="ally-empty">Đang tải danh sách máy Liên minh...</div>
        </div>
      </section>

      <section id="ally-sec-chain" class="card ally-chain-card">
        <div class="card-head">
          <h2>⛓️ Sổ cái Blockchain Chống giả mạo (TLT Explorer)</h2>
          <div id="ally-chain-head-actions" class="btn-group"></div>
        </div>
        <div id="ally-chain-summary"></div>
        <div class="ally-chain-tabs">
          <button type="button" class="ally-subtab-btn active" data-action="switch-chain-tab" data-tab="blocks">🧱 Blocks</button>
          <button type="button" class="ally-subtab-btn" data-action="switch-chain-tab" data-tab="txs">💸 Giao dịch Token</button>
        </div>
        <div id="ally-chain-body">
          <div class="ally-empty">Đang tải dữ liệu sổ cái Blockchain...</div>
        </div>
      </section>
    `;

    state.shellReady = true;
    return true;
  }

  // =========================================================================
  // Section 1: Hero Banner & KPI Tiles
  // =========================================================================
  function renderHero() {
    const el = $('ally-sec-hero');
    if (!el) return;

    const st = state.status;
    if (!st) {
      el.innerHTML = `
        <div class="ally-hero-top">
          <div class="ally-hero-title-wrap">
            <h2 class="ally-hero-title">🤝 Liên minh Swarm Toàn Cầu (Swarm Alliance)</h2>
            <p class="ally-hero-sub">Đang kết nối dữ liệu Liên minh Swarm & Sổ cái Blockchain TLT...</p>
          </div>
        </div>
      `;
      return;
    }

    const joined = Boolean(st.joined);
    const att = st.attestation || {};
    const eligible = att.eligible !== false;
    const acc = st.account || {};
    const stats = st.stats || {};
    const peers = Array.isArray(st.peers) ? st.peers : [];
    const onlinePeers = num(stats.onlinePeers, peers.filter((p) => p.online).length);
    const grantTotal = Math.max(1, num(acc.welcomeGrantTotal, 10000000));
    const grantRem = Math.max(0, num(acc.welcomeGrantRemaining, 0));
    const grantPct = Math.min(100, Math.round((grantRem / grantTotal) * 100));
    const chainValid = stats.chainValid !== false;

    el.classList.toggle('is-joined', joined);

    const joinDisabled = !eligible || isBusy('join');
    const joinTitle = !eligible
      ? `Chưa đủ điều kiện tham gia: ${(att.reasons || []).join('; ') || 'Cần bản TunLink chính thống mới nhất'}`
      : 'Tham gia mạng lưới Liên minh Swarm Toàn Cầu';

    const mainBtnHtml = joined
      ? `<button type="button" class="btn ally-btn-leave" data-action="leave" ${isBusy('leave') ? 'disabled' : ''}>${isBusy('leave') ? '⏳ Đang rời...' : '⏸️ Rời Liên minh'}</button>`
      : `<button type="button" class="btn ally-btn-join" data-action="join" ${joinDisabled ? 'disabled' : ''} title="${esc(joinTitle)}">${isBusy('join') ? '⏳ Đang tham gia...' : '🚀 Tham gia Liên minh Swarm'}</button>`;

    const warnBanner = !joined && !eligible
      ? `<div class="ally-hero-warn">⚠️ Máy chưa đạt điều kiện <strong>Bản chính thống mới nhất</strong> để tham gia Liên minh. Xem chi tiết và cập nhật 1-click ở thẻ Kiểm định bên dưới.</div>`
      : '';

    el.innerHTML = `
      <div class="ally-hero-top">
        <div class="ally-hero-title-wrap">
          <h2 class="ally-hero-title">
            <span>🤝 Liên minh Swarm Toàn Cầu (Swarm Alliance)</span>
            <span class="pill ${joined ? 'pill-ok' : 'pill-off'}">${joined ? '● Đang kết nối Liên minh' : '○ Chưa tham gia'}</span>
            ${st.nodeName ? `<span class="pill pill-blue">💻 ${esc(st.nodeName)}</span>` : ''}
          </h2>
          <p class="ally-hero-sub">
            Liên kết dàn AI Swarm qua Internet ngang hàng, chia sẻ Local AI an toàn (ngắt 100% CLI & API trả phí) và hạch toán minh bạch bằng Token Blockchain <strong>TLT</strong> theo cơ chế <strong>Cho - Nhận công bằng</strong>.
          </p>
        </div>
        <div class="ally-hero-actions">
          ${mainBtnHtml}
          <button type="button" class="btn btn-secondary" data-action="sync-all" ${isBusy('sync') ? 'disabled' : ''}>${isBusy('sync') ? '⏳ Đang đồng bộ...' : '🔄 Đồng bộ Mạng & Chuỗi'}</button>
          <button type="button" class="btn btn-ghost" data-action="check-attestation" ${isBusy('attest') ? 'disabled' : ''}>${isBusy('attest') ? '⏳ Đang kiểm tra...' : '🛡️ Kiểm tra Bản chính thống'}</button>
        </div>
      </div>

      ${warnBanner}

      <div class="ally-subnav">
        <button type="button" class="ally-jump-pill" data-action="scroll-to" data-target="ally-sec-attestation">🛡️ Cổng Chính thống</button>
        <button type="button" class="ally-jump-pill" data-action="scroll-to" data-target="ally-sec-wallet">💳 Ví Blockchain & Cho-Nhận</button>
        <button type="button" class="ally-jump-pill" data-action="scroll-to" data-target="ally-sec-policy">🔒 Chính sách Tài nguyên</button>
        <button type="button" class="ally-jump-pill" data-action="scroll-to" data-target="ally-sec-dispatch">⚡ Gửi việc Liên minh</button>
        <button type="button" class="ally-jump-pill" data-action="scroll-to" data-target="ally-sec-peers">🌍 Máy Peer (${onlinePeers})</button>
        <button type="button" class="ally-jump-pill" data-action="scroll-to" data-target="ally-sec-chain">⛓️ Sổ cái Block #${num(stats.chainHeight, 1)}</button>
      </div>

      <div class="ally-kpi-grid">
        <div class="ally-kpi">
          <span class="ally-kpi-label">Trạng thái Liên minh</span>
          <span class="ally-kpi-val ${joined ? 'ok' : ''}">${joined ? 'Đang tham gia' : 'Chưa tham gia'}</span>
          <span class="ally-kpi-sub">${joined && st.joinedAt ? `Từ ${esc(fmtTime(st.joinedAt))}` : (eligible ? 'Sẵn sàng gia nhập' : 'Cần xác thực bản gốc')}</span>
        </div>

        <div class="ally-kpi">
          <span class="ally-kpi-label">Máy Liên minh Online</span>
          <span class="ally-kpi-val ${onlinePeers > 0 ? 'primary' : ''}">${fmtInt(onlinePeers)} <span class="ally-small">/ ${fmtInt(peers.length)}</span></span>
          <span class="ally-kpi-sub">${fmtInt(stats.totalSharedModels)} model đang chia sẻ</span>
        </div>

        <div class="ally-kpi">
          <span class="ally-kpi-label">Số dư Ví (TLT)</span>
          <span class="ally-kpi-val ok">${fmtInt(acc.balance)} <span class="ally-small">TLT</span></span>
          <span class="ally-kpi-sub">Khả dụng: ${fmtCompact(acc.availableBalance)} TLT</span>
        </div>

        <div class="ally-kpi">
          <span class="ally-kpi-label">Quỹ Miễn phí 10M còn lại</span>
          <span class="ally-kpi-val ${grantPct <= 15 ? 'danger' : (grantPct <= 40 ? 'warn' : 'primary')}">${fmtCompact(grantRem)} <span class="ally-small">(${grantPct}%)</span></span>
          <span class="ally-kpi-sub">${acc.giveToGetLocked ? '🔒 Đã hết quỹ miễn phí' : 'Quỹ khởi đầu thành viên'}</span>
        </div>

        <div class="ally-kpi">
          <span class="ally-kpi-label">Chiều cao Blockchain</span>
          <span class="ally-kpi-val ${chainValid ? 'ok' : 'danger'}">Block #${fmtInt(stats.chainHeight || 1)}</span>
          <span class="ally-kpi-sub">${chainValid ? '✅ Chuỗi hợp lệ' : '⚠️ Cảnh báo toàn vẹn'}</span>
        </div>
      </div>
    `;
  }

  // =========================================================================
  // Section 2: Official & Latest Version Gate Card
  // =========================================================================
  function renderAttestation() {
    const el = $('ally-sec-attestation');
    if (!el) return;
    const st = state.status;
    if (!st) {
      el.innerHTML = `<div class="card-head"><h2>🛡️ Cổng Kiểm định Bản chính thống</h2></div><div class="ally-empty">Đang tải...</div>`;
      return;
    }

    const att = st.attestation || {};
    const checks = att.checks || {};
    const eligible = att.eligible !== false;
    const statusStr = String(att.status || (eligible ? 'verified' : 'unverified')).toLowerCase();

    el.classList.toggle('is-blocked', !eligible);

    let statusPill = `<span class="pill pill-ok">✅ Đạt chuẩn chính thống</span>`;
    if (statusStr === 'outdated') {
      statusPill = `<span class="pill pill-busy">⬆️ Cần cập nhật bản mới</span>`;
    } else if (!eligible) {
      statusPill = `<span class="pill pill-err">⛔ Chưa đạt điều kiện</span>`;
    }

    const originCheck = checks.officialOrigin || {};
    const versionCheck = checks.latestVersion || {};
    const integrityCheck = checks.codeIntegrity || {};
    const networkCheck = checks.networkCheck || {};

    const publicUrl = String(st.publicUrl || '').trim();
    const tunnelAvailable = Boolean(st.tunnelAvailable);
    const hasPublicUrl = Boolean(publicUrl);

    const reasons = Array.isArray(att.reasons) ? att.reasons.filter(Boolean) : [];
    const alertHtml = !eligible
      ? `
        <div class="ally-alert-box ${statusStr === 'outdated' ? 'is-outdated' : ''}">
          <strong>${statusStr === 'outdated' ? '⚠️ Phiên bản TunLink đã cũ — Cần cập nhật lên bản chính thống mới nhất để vào Liên minh:' : '⛔ Chưa thể tham gia Liên minh Swarm vì các lý do sau:'}</strong>
          ${reasons.length ? `<ul>${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : '<p style="margin:6px 0 0;">Vui lòng dùng mã nguồn chính thống từ GitHub tungstalker/tunlink bản mới nhất.</p>'}
          <div class="ally-alert-actions">
            ${statusStr === 'outdated' ? `<button type="button" class="btn btn-primary btn-xs" data-action="apply-update" ${isBusy('update') ? 'disabled' : ''}>${isBusy('update') ? '⏳ Đang cập nhật TunLink...' : '⬆️ Cập nhật TunLink mới nhất'}</button>` : ''}
            <button type="button" class="btn btn-ghost btn-xs" data-action="check-attestation" ${isBusy('attest') ? 'disabled' : ''}>🔄 Kiểm tra lại</button>
          </div>
        </div>
      `
      : '';

    el.innerHTML = `
      <div class="card-head">
        <h2>🛡️ Cổng Kiểm định Bản chính thống</h2>
        ${statusPill}
      </div>

      <div class="ally-check-list">
        <div class="ally-check-row ${originCheck.ok !== false ? 'is-ok' : 'is-fail'}">
          <div class="ally-check-info">
            <div class="ally-check-title">
              <span>${originCheck.ok !== false ? '✅' : '❌'} Nguồn chính thống (GitHub Official)</span>
            </div>
            <div class="ally-check-detail">
              ${esc(originCheck.detail || att.detectedOrigin || att.officialRepo || 'https://github.com/tungstalker/tunlink')}
            </div>
          </div>
          <span class="pill ${originCheck.ok !== false ? 'pill-ok' : 'pill-err'}">${originCheck.ok !== false ? 'Official' : 'Không khớp'}</span>
        </div>

        <div class="ally-check-row ${versionCheck.ok !== false ? 'is-ok' : 'is-fail'}">
          <div class="ally-check-info">
            <div class="ally-check-title">
              <span>${versionCheck.ok !== false ? '✅' : '⬆️'} Phiên bản mới nhất</span>
              <span class="pill pill-blue">v${esc(att.currentVersion || '—')}</span>
              ${att.latestOfficialVersion ? `<span class="ally-small">GitHub: v${esc(att.latestOfficialVersion)}</span>` : ''}
            </div>
            <div class="ally-check-detail">
              ${esc(versionCheck.detail || (num(att.behindCount, 0) > 0 ? `Chậm hơn ${att.behindCount} commit so với bản chính thức` : 'Đang chạy phiên bản mới nhất'))}
              ${att.currentCommit ? ` · Commit <span class="ally-mono">${esc(shortHash(att.currentCommit, 7, 0))}</span>` : ''}
            </div>
          </div>
          <span class="pill ${versionCheck.ok !== false ? 'pill-ok' : 'pill-busy'}">${versionCheck.ok !== false ? 'Mới nhất' : 'Cần update'}</span>
        </div>

        <div class="ally-check-row ${integrityCheck.ok !== false ? 'is-ok' : 'is-fail'}">
          <div class="ally-check-info">
            <div class="ally-check-title">
              <span>${integrityCheck.ok !== false ? '✅' : '❌'} Toàn vẹn mã nguồn (SHA-256)</span>
            </div>
            <div class="ally-check-detail">
              ${esc(integrityCheck.detail || 'Mã nguồn cốt lõi đã được kiểm tra hàm băm toàn vẹn')}
              ${integrityCheck.digest ? `<br><span class="ally-mono" title="${esc(integrityCheck.digest)}">SHA-256: ${esc(shortHash(integrityCheck.digest, 16, 10))}</span>` : ''}
            </div>
          </div>
          <span class="pill ${integrityCheck.ok !== false ? 'pill-ok' : 'pill-err'}">${integrityCheck.ok !== false ? 'Toàn vẹn' : 'Bị sửa đổi'}</span>
        </div>

        <div class="ally-check-row ${hasPublicUrl ? 'is-ok' : ''}">
          <div class="ally-check-info">
            <div class="ally-check-title">
              <span>${hasPublicUrl ? '🌐' : '🔌'} Địa chỉ Internet công khai (Public URL)</span>
            </div>
            <div class="ally-check-detail">
              ${hasPublicUrl
                ? `<span class="ally-mono">${esc(publicUrl)}</span>`
                : esc(networkCheck.detail || 'Chưa có địa chỉ Internet công khai — bật Quick Tunnel miễn phí để nhận việc từ Liên minh.')}
            </div>
          </div>
          <div class="ally-check-actions">
            ${hasPublicUrl
              ? `<button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" data-copy="${esc(publicUrl)}" data-copy-msg="📋 Đã copy Public URL của máy!">📋 Copy</button>`
              : (tunnelAvailable
                ? `<button type="button" class="btn btn-accent btn-xs" data-action="start-quick-tunnel" ${isBusy('tunnel') ? 'disabled' : ''}>${isBusy('tunnel') ? '⏳ Đang mở Tunnel...' : '🌐 Bật Quick Tunnel Miễn phí'}</button>`
                : `<span class="pill pill-off">Chưa có Tunnel</span>`)}
          </div>
        </div>
      </div>

      ${alertHtml}

      ${att.checkedAt ? `<div class="ally-small" style="margin-top:10px;">Kiểm định lần cuối: ${esc(fmtTime(att.checkedAt))}</div>` : ''}
    `;
  }

  // =========================================================================
  // Section 3: Blockchain Wallet & Give-to-Get Economy Card
  // =========================================================================
  function renderWallet() {
    const el = $('ally-sec-wallet');
    if (!el) return;
    const st = state.status;
    if (!st) {
      el.innerHTML = `<div class="card-head"><h2>💳 Ví Blockchain TLT & Cơ chế Cho - Nhận</h2></div><div class="ally-empty">Đang tải...</div>`;
      return;
    }

    const wallet = st.wallet || {};
    const acc = st.account || {};
    const addr = String(wallet.walletAddress || acc.walletAddress || '').trim();
    const hwFp = String(wallet.hardwareFingerprint || '').trim();

    const balance = num(acc.balance, 0);
    const available = num(acc.availableBalance, balance);
    const escrow = num(acc.pendingEscrow, 0);
    const earned = num(acc.earnedTotal, 0);
    const spent = num(acc.spentTotal, 0);
    const jobsProvided = num(acc.jobsProvided, 0);
    const jobsRequested = num(acc.jobsRequested, 0);
    const grantTotal = Math.max(1, num(acc.welcomeGrantTotal, 10000000));
    const grantRem = Math.max(0, Math.min(grantTotal, num(acc.welcomeGrantRemaining, 0)));
    const grantPct = Math.round((grantRem / grantTotal) * 100);
    const locked = Boolean(acc.giveToGetLocked);

    let barCls = '';
    if (grantPct <= 15) barCls = 'danger';
    else if (grantPct <= 40) barCls = 'warn';

    let gtgBannerHtml = '';
    if (locked) {
      gtgBannerHtml = `
        <div class="ally-gtg-banner locked">
          🔒 Đã dùng hết 10,000,000 Token miễn phí — Hãy bật chia sẻ Local AI để đóng góp cho liên minh &amp; kiếm thêm Token mới được tiếp tục nhận hỗ trợ!
        </div>
      `;
    } else if (earned > 0) {
      gtgBannerHtml = `
        <div class="ally-gtg-banner contributor">
          🌟 <strong>Thành viên đóng góp tích cực</strong> — Bạn đã chia sẻ compute kiếm được <strong>+${fmtInt(earned)} TLT</strong> (Tỷ lệ Cho / Nhận: <strong>${esc(fmtRatio(acc.giveRatio))}</strong>). Luôn mở khóa quyền nhận hỗ trợ Liên minh!
        </div>
      `;
    } else {
      gtgBannerHtml = `
        <div class="ally-gtg-banner starter">
          🎁 <strong>Quỹ khởi đầu miễn phí đang hoạt động</strong> — Mỗi máy chính thống nhận 10,000,000 TLT trải nghiệm ban đầu. Bật chia sẻ Local AI để tự động tích lũy thêm TLT theo quy tắc Cho - Nhận!
        </div>
      `;
    }

    el.innerHTML = `
      <div class="card-head">
        <h2>💳 Ví Blockchain TLT &amp; Cơ chế Cho - Nhận</h2>
        <span class="pill ${locked ? 'pill-err' : (earned > 0 ? 'pill-ok' : 'pill-blue')}">
          ${locked ? '🔒 Khóa nhận hỗ trợ' : (earned > 0 ? '🌟 Đang đóng góp' : '🎁 Quỹ khởi đầu')}
        </span>
      </div>

      <div class="ally-wallet-id-bar">
        <div class="ally-wallet-addr-wrap">
          <span class="ally-code-chip" title="${esc(addr)}">${esc(shortHash(addr, 14, 8))}</span>
          <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" data-copy="${esc(addr)}" data-copy-msg="📋 Đã copy địa chỉ ví TLT!">📋 Copy Ví</button>
        </div>
        ${hwFp ? `<span class="pill pill-ok" title="Định danh phần cứng chống tạo ví ảo (Anti-Sybil): ${esc(hwFp)}">🛡️ Anti-Sybil HW: ${esc(shortHash(hwFp, 8, 4))}</span>` : ''}
      </div>

      <div class="ally-balance-hero">
        <div>
          <span class="ally-small">Số dư ví hiện tại</span>
          <div class="ally-balance-num">${fmtInt(balance)}<span class="ally-balance-unit">TLT</span></div>
        </div>
        <div style="text-align:right;">
          <div class="ally-small">Khả dụng: <strong>${fmtInt(available)} TLT</strong></div>
          <div class="ally-small">🔒 Escrow đang giữ: <strong>${fmtInt(escrow)} TLT</strong></div>
        </div>
      </div>

      <div class="ally-wallet-metrics">
        <div class="ally-metric-tile">
          <span class="ally-metric-label">Đã cho đi (Kiếm)</span>
          <span class="ally-metric-val earned">+${fmtCompact(earned)}</span>
        </div>
        <div class="ally-metric-tile">
          <span class="ally-metric-label">Đã nhận hỗ trợ</span>
          <span class="ally-metric-val spent">-${fmtCompact(spent)}</span>
        </div>
        <div class="ally-metric-tile">
          <span class="ally-metric-label">Tác vụ Hỗ trợ / Gửi</span>
          <span class="ally-metric-val">${fmtInt(jobsProvided)} / ${fmtInt(jobsRequested)}</span>
        </div>
        <div class="ally-metric-tile">
          <span class="ally-metric-label">Tỷ lệ Cho / Nhận</span>
          <span class="ally-metric-val">${esc(fmtRatio(acc.giveRatio))}</span>
        </div>
      </div>

      <div class="ally-grant-box">
        <div class="ally-grant-head">
          <span>🎁 Quỹ 10,000,000 TLT Miễn phí đầu tiên</span>
          <strong>${fmtInt(grantRem)} / ${fmtInt(grantTotal)} TLT (${grantPct}%)</strong>
        </div>
        <div class="ally-progress">
          <div class="ally-progress-fill ${barCls}" style="width:${grantPct}%;"></div>
        </div>
      </div>

      ${gtgBannerHtml}
    `;
  }

  // =========================================================================
  // Section 4: Resource Sharing & Paid CLI/API Cutoff Policy Card
  // =========================================================================
  function isLocalModelChecked(draft, modelName) {
    const allowed = Array.isArray(draft.allowedLocalModels) ? draft.allowedLocalModels : [];
    const excluded = Array.isArray(draft.excludedLocalModels) ? draft.excludedLocalModels : [];
    if (allowed.length > 0) return allowed.includes(modelName);
    return !excluded.includes(modelName);
  }

  function renderPolicy(force = false) {
    const body = $('ally-policy-body');
    const headBadges = $('ally-policy-head-badges');
    if (!body) return;

    const st = state.status;
    if (!st) return;

    const localRes = st.localResources || {};
    const serverPolicy = st.policy || DEFAULT_POLICY;

    if (!state.policyDraft || !state.policyDirty) {
      state.policyDraft = clonePolicy(serverPolicy);
    }

    const fp = JSON.stringify({
      draft: state.policyDraft,
      dirty: state.policyDirty,
      saving: isBusy('policy'),
      localModels: localRes.localModels || [],
      cliEngines: localRes.cliEngines || [],
      apiProviders: localRes.apiProviders || [],
      swarmNodeCount: localRes.swarmNodeCount || 0,
      totalVramGb: localRes.totalVramGb || 0
    });
    if (!force && fp === state.lastPolicyFp) return;
    state.lastPolicyFp = fp;

    const d = state.policyDraft;
    const cutoff = Boolean(d.blockAllPaidResources);
    const localModels = Array.isArray(localRes.localModels) ? localRes.localModels : [];
    const cliEngines = Array.isArray(localRes.cliEngines) ? localRes.cliEngines : [];
    const apiProviders = Array.isArray(localRes.apiProviders) ? localRes.apiProviders : [];

    if (headBadges) {
      headBadges.innerHTML = `
        <span class="pill ${cutoff ? 'pill-ok' : 'pill-busy'}">${cutoff ? '🛡️ 0đ Chi phí (Chỉ Local AI)' : '⚠️ Đang mở khóa CLI/API trả phí'}</span>
        ${state.policyDirty ? '<span class="pill pill-busy">● Chưa lưu</span>' : ''}
      `;
    }

    const modelFilterStatus = d.allowedLocalModels.length > 0
      ? `Đang chọn ${d.allowedLocalModels.length} model`
      : (d.excludedLocalModels.length > 0
        ? `Tất cả trừ ${d.excludedLocalModels.length} model`
        : 'Tất cả Local Model (Mặc định)');

    const localModelsHtml = localModels.length > 0
      ? localModels.map((m) => {
          const name = String(m.name || '');
          const checked = isLocalModelChecked(d, name);
          const meta = [m.nodeName, num(m.sizeGb, 0) > 0 ? `${num(m.sizeGb).toFixed(1)} GB` : ''].filter(Boolean).join(' · ');
          return `
            <div class="ally-res-item">
              <label title="${esc(name)}">
                <input type="checkbox" data-policy-model="${esc(name)}" ${checked ? 'checked' : ''} ${!d.allowLocalOllama ? 'disabled' : ''} />
                <span class="ally-res-item-name">${esc(name)}</span>
              </label>
              ${meta ? `<span class="ally-small">${esc(meta)}</span>` : ''}
            </div>
          `;
        }).join('')
      : `<div class="ally-empty">Chưa phát hiện model Ollama cục bộ nào.</div>`;

    const cliHtml = cliEngines.length > 0
      ? cliEngines.map((c) => {
          const id = String(c.id || '');
          const checked = !cutoff && d.allowPaidClis && d.allowedCliEngines.includes(id);
          return `
            <div class="ally-res-item">
              <label title="${esc(c.label || id)}">
                <input type="checkbox" data-policy-cli="${esc(id)}" ${checked ? 'checked' : ''} ${(cutoff || !d.allowPaidClis) ? 'disabled' : ''} />
                <span class="ally-res-item-name">${esc(c.label || id)}</span>
              </label>
              <span class="pill ${c.available ? 'pill-blue' : 'pill-off'}">${c.available ? 'Có sẵn' : 'Chưa cài'}</span>
            </div>
          `;
        }).join('')
      : `<div class="ally-empty">Không phát hiện AI CLI trả phí.</div>`;

    const apiHtml = apiProviders.length > 0
      ? apiProviders.map((p) => {
          const id = String(p.id || '');
          const checked = !cutoff && d.allowPaidApis && d.allowedApiProviderIds.includes(id);
          return `
            <div class="ally-res-item">
              <label title="${esc(p.name || id)}">
                <input type="checkbox" data-policy-api="${esc(id)}" ${checked ? 'checked' : ''} ${(cutoff || !d.allowPaidApis) ? 'disabled' : ''} />
                <span class="ally-res-item-name">${esc(p.name || p.provider || id)}</span>
              </label>
              <span class="pill ${p.enabled !== false ? 'pill-blue' : 'pill-off'}">${esc(p.provider || 'API')}</span>
            </div>
          `;
        }).join('')
      : `<div class="ally-empty">Chưa cấu hình External API trong AI Pool.</div>`;

    body.innerHTML = `
      <div class="ally-killswitch-box ${cutoff ? '' : 'is-unlocked'}">
        <div>
          <label class="ally-killswitch-label">
            <input type="checkbox" data-policy-field="blockAllPaidResources" ${cutoff ? 'checked' : ''} />
            <span>🛡️ Chế độ Chỉ Local AI — Ngắt 100% CLI &amp; API trả phí (0đ chi phí)</span>
          </label>
          <div class="ally-small" style="margin-top:4px; padding-left:28px;">
            ${cutoff
              ? 'An toàn tuyệt đối: Mọi yêu cầu từ Liên minh Internet chỉ được chạy trên Ollama Local miễn phí, chặn cứng Claude/Codex/Gemini CLI và toàn bộ API key trả phí.'
              : 'Cảnh báo: Bạn đã tắt khóa an toàn 0đ — chỉ chia sẻ CLI/API trả phí nếu bạn thực sự chủ động cấp phép bên dưới.'}
          </div>
        </div>
        <span class="pill ${cutoff ? 'pill-ok' : 'pill-err'}">${cutoff ? '🔒 ĐÃ NGẮT TRẢ PHÍ' : '⚠️ ĐANG MỞ KHÓA'}</span>
      </div>

      <div class="ally-policy-grid">
        <div class="ally-res-col is-local">
          <div class="ally-res-head">
            <h3>🦙 Local AI (Ollama — MIỄN PHÍ)</h3>
            <span class="pill pill-ok">0đ Chi phí</span>
          </div>

          <label class="checkbox-inline">
            <input type="checkbox" data-policy-field="allowLocalOllama" ${d.allowLocalOllama ? 'checked' : ''} />
            <span>Cho phép chia sẻ Local AI (Ollama)</span>
          </label>

          <label class="checkbox-inline">
            <input type="checkbox" data-policy-field="shareEntireLocalSwarm" ${d.shareEntireLocalSwarm ? 'checked' : ''} ${!d.allowLocalOllama ? 'disabled' : ''} />
            <span>Gom cả dàn máy Swarm LAN (${fmtInt(localRes.swarmNodeCount || 1)} máy${num(localRes.totalVramGb, 0) > 0 ? ` · ${num(localRes.totalVramGb).toFixed(0)} GB VRAM` : ''})</span>
          </label>

          <div class="sub-head" style="margin-bottom:2px;">
            <span class="ally-small">${esc(modelFilterStatus)}</span>
            ${(d.allowedLocalModels.length > 0 || d.excludedLocalModels.length > 0)
              ? `<button type="button" class="btn btn-ghost btn-xs" data-action="reset-local-models">Chọn tất cả</button>`
              : ''}
          </div>

          <div class="ally-check-scroll">
            ${localModelsHtml}
          </div>
        </div>

        <div class="ally-res-col ${cutoff ? 'is-cutoff' : ''}">
          <div class="ally-res-head">
            <h3>⌨️ AI CLI (Claude / Codex / Gemini...)</h3>
            <span class="pill ${cutoff ? 'pill-err' : (d.allowPaidClis ? 'pill-busy' : 'pill-off')}">${cutoff ? 'ĐÃ NGẮT (0đ)' : (d.allowPaidClis ? 'Đang mở' : 'Đang tắt')}</span>
          </div>

          <label class="checkbox-inline">
            <input type="checkbox" data-policy-field="allowPaidClis" ${(!cutoff && d.allowPaidClis) ? 'checked' : ''} ${cutoff ? 'disabled' : ''} />
            <span>Cho phép chia sẻ AI CLI trả phí</span>
          </label>

          <div class="ally-check-scroll">
            ${cliHtml}
          </div>
        </div>

        <div class="ally-res-col ${cutoff ? 'is-cutoff' : ''}">
          <div class="ally-res-head">
            <h3>☁️ External API (AI Pool)</h3>
            <span class="pill ${cutoff ? 'pill-err' : (d.allowPaidApis ? 'pill-busy' : 'pill-off')}">${cutoff ? 'ĐÃ NGẮT (0đ)' : (d.allowPaidApis ? 'Đang mở' : 'Đang tắt')}</span>
          </div>

          <label class="checkbox-inline">
            <input type="checkbox" data-policy-field="allowPaidApis" ${(!cutoff && d.allowPaidApis) ? 'checked' : ''} ${cutoff ? 'disabled' : ''} />
            <span>Cho phép chia sẻ External API trả phí</span>
          </label>

          <div class="ally-check-scroll">
            ${apiHtml}
          </div>
        </div>
      </div>

      <div class="ally-guards-box">
        <div class="ally-guards-grid">
          <label>
            Việc song song tối đa
            <input type="number" min="1" max="32" data-policy-num="maxConcurrentJobs" value="${esc(d.maxConcurrentJobs)}" />
          </label>
          <label>
            Token tối đa / 1 việc
            <input type="number" min="256" max="131072" step="256" data-policy-num="maxTokensPerJob" value="${esc(d.maxTokensPerJob)}" />
          </label>
          <label>
            Hạn mức Token chia sẻ / ngày
            <input type="number" min="10000" max="500000000" step="100000" data-policy-num="maxDailySharedTokens" value="${esc(d.maxDailySharedTokens)}" />
          </label>
          <label>
            Tạm dừng khi GPU &gt; (°C)
            <input type="number" min="50" max="100" data-policy-num="pauseWhenGpuTempAboveC" value="${esc(d.pauseWhenGpuTempAboveC)}" />
          </label>
        </div>

        <div class="ally-security-bar">
          <label class="checkbox-inline">
            <input type="checkbox" data-policy-field="pauseWhenLocalBusy" ${d.pauseWhenLocalBusy ? 'checked' : ''} />
            <span>⏸️ Tự tạm dừng nhận việc Liên minh khi máy cục bộ đang bận</span>
          </label>
          <div class="btn-group">
            <span class="pill pill-ok" title="Luôn khóa cứng ở tầng Backend">🔒 Chặn Shell từ Internet</span>
            <span class="pill pill-ok" title="Luôn khóa cứng ở tầng Backend">🔒 Chặn Đọc File máy cục bộ</span>
          </div>
        </div>
      </div>

      <div class="ally-policy-footer">
        <div class="ally-small">
          Hôm nay đã chia sẻ: <strong>${fmtInt(st.stats?.dailySharedTokensUsed || 0)}</strong> / ${fmtInt(d.maxDailySharedTokens)} tokens
        </div>
        <div class="btn-group">
          ${state.policyDirty ? `<button type="button" class="btn btn-ghost" data-action="reset-policy">↩️ Hoàn tác</button>` : ''}
          <button type="button" class="btn btn-primary" data-action="save-policy" ${isBusy('policy') ? 'disabled' : ''}>
            ${isBusy('policy') ? '⏳ Đang lưu...' : '💾 Lưu chính sách chia sẻ'}
          </button>
        </div>
      </div>
    `;
  }

  // =========================================================================
  // Section 5: Dispatch Form Guards, Selectors & Recent Jobs
  // =========================================================================
  function updateDispatchModeVisibility() {
    const mode = $('ally-dispatch-mode')?.value || 'auto';
    const peerWrap = $('ally-dispatch-peer-wrap');
    const swarmWrap = $('ally-dispatch-swarm-count-wrap');
    if (peerWrap) peerWrap.style.display = mode === 'single' ? '' : 'none';
    if (swarmWrap) swarmWrap.style.display = mode === 'swarm' ? '' : 'none';
  }

  function renderDispatchDynamic() {
    const st = state.status;
    const headBadges = $('ally-dispatch-head-badges');
    const peerSelect = $('ally-dispatch-peer');
    const modelsDatalist = $('ally-shared-models-datalist');
    const guardHint = $('ally-dispatch-guard-hint');
    const submitBtn = $('ally-dispatch-submit');
    const jobsCountEl = $('ally-jobs-count');
    const jobsListEl = $('ally-jobs-list');

    updateDispatchModeVisibility();
    if (!st) return;

    const peers = Array.isArray(st.peers) ? st.peers : [];
    const onlinePeers = peers.filter((p) => p.online);
    const joined = Boolean(st.joined);
    const eligible = st.attestation?.eligible !== false;
    const locked = Boolean(st.account?.giveToGetLocked);
    const available = num(st.account?.availableBalance, 0);

    const networkSel = $('ally-dispatch-network');
    const selectedGroupId = networkSel ? String(networkSel.value || '') : '';
    const groups = Array.isArray(st.privateGroups) ? st.privateGroups : [];
    const activeGroups = groups.filter((g) => g && g.active);

    if (networkSel) {
      const netFp = JSON.stringify(activeGroups.map((g) => [g.groupId, g.name, g.onlineMembers]));
      if (netFp !== state.lastNetOptionsFp) {
        state.lastNetOptionsFp = netFp;
        const prevNet = networkSel.value;
        networkSel.innerHTML = [
          `<option value="">🌐 Liên minh Toàn cầu (Blockchain Token TLT)</option>`,
          ...activeGroups.map((g) => `<option value="${esc(g.groupId)}">👥 Nhóm Bạn Riêng: ${esc(g.name)} (0 Token • ${g.onlineMembers || 0} online)</option>`)
        ].join('');
        if (prevNet && activeGroups.some((g) => g.groupId === prevNet)) {
          networkSel.value = prevNet;
        }
      }
    }

    const activeSelectedGroup = selectedGroupId ? activeGroups.find((g) => g.groupId === selectedGroupId) : null;
    const isPrivateGroupDispatch = Boolean(activeSelectedGroup);
    const effectivePeers = isPrivateGroupDispatch
      ? (activeSelectedGroup.members || []).filter((m) => m && m.online && !m.blocked)
      : onlinePeers;

    if (headBadges) {
      headBadges.innerHTML = isPrivateGroupDispatch
        ? `
          <span class="pill pill-ok">👥 Nhóm: ${esc(activeSelectedGroup.name)}</span>
          <span class="pill ${effectivePeers.length > 0 ? 'pill-ok' : 'pill-off'}">🖥️ ${effectivePeers.length} Bạn bè Online</span>
          <span class="pill pill-blue">🎁 0 Token (Miễn phí nội bộ)</span>
        `
        : `
          <span class="pill ${onlinePeers.length > 0 ? 'pill-ok' : 'pill-off'}">🌍 ${onlinePeers.length} Peer sẵn sàng</span>
          <span class="pill pill-blue">💳 Khả dụng: ${fmtCompact(available)} TLT</span>
        `;
    }

    // Preserve selected peer while updating dropdown options
    const peerOptFp = JSON.stringify([selectedGroupId, effectivePeers.map((p) => [p.walletAddress, p.nodeName, p.gpu, (p.models || []).length, p.latencyMs])]);
    if (peerSelect && peerOptFp !== state.lastPeerOptionsFp) {
      state.lastPeerOptionsFp = peerOptFp;
      const prevVal = peerSelect.value;
      const opts = [
        `<option value="">-- Chọn máy online --</option>`,
        ...effectivePeers.map((p) => {
          const label = `${p.nodeName || shortHash(p.walletAddress, 10, 4)}${p.gpu ? ` (${p.gpu})` : ''}${p.latencyMs != null ? ` · ${p.latencyMs}ms` : ''}`;
          return `<option value="${esc(p.walletAddress || '')}">${esc(label)}</option>`;
        })
      ];
      peerSelect.innerHTML = opts.join('');
      if (prevVal && effectivePeers.some((p) => p.walletAddress === prevVal)) {
        peerSelect.value = prevVal;
      }
    }

    if (modelsDatalist) {
      const modelSet = new Set();
      effectivePeers.forEach((p) => {
        (Array.isArray(p.models) ? p.models : []).forEach((m) => {
          if (m) modelSet.add(String(m));
        });
      });
      modelsDatalist.innerHTML = Array.from(modelSet)
        .sort()
        .map((m) => `<option value="${esc(m)}"></option>`)
        .join('');
    }

    // Dispatch guard check
    const blockReasons = [];
    if (isPrivateGroupDispatch) {
      if (effectivePeers.length === 0) blockReasons.push(`chưa có thành viên nào trong nhóm "${activeSelectedGroup.name}" đang online`);
    } else {
      if (!eligible) blockReasons.push('máy chưa đạt chuẩn bản TunLink chính thống mới nhất');
      if (!joined) blockReasons.push('bạn chưa bấm Tham gia Liên minh Swarm (hoặc hãy chọn một Nhóm Bạn Riêng 0 Token ở trên)');
      if (locked) blockReasons.push('đã hết 10M TLT miễn phí (cần chia sẻ Local AI để mở khóa)');
      if (onlinePeers.length === 0) blockReasons.push('chưa có Peer Liên minh nào đang online');
    }

    const blocked = blockReasons.length > 0;
    if (guardHint) {
      guardHint.className = `ally-dispatch-hint ${blocked ? 'is-blocked' : ''}`;
      guardHint.textContent = blocked
        ? `⚠️ Tạm khóa gửi việc vì: ${blockReasons.join('; ')}.`
        : isPrivateGroupDispatch
          ? `✅ Sẵn sàng gửi miễn phí (0 Token) vào nhóm "${activeSelectedGroup.name}" • 🛡️ Tự ẩn API Key/Mật khẩu & ghi Nhật ký Nhận/Gửi.`
          : '✅ Sẵn sàng gửi việc — TLT sẽ được giữ tạm trong Escrow và chỉ thanh toán khi có kết quả xác thực chữ ký kép.';
    }

    if (submitBtn) {
      submitBtn.disabled = blocked || isBusy('dispatch');
      submitBtn.title = blocked ? `Chưa thể gửi việc: ${blockReasons.join('; ')}` : 'Gửi tác vụ AI';
      submitBtn.textContent = isBusy('dispatch')
        ? '⏳ Đang gửi & chờ xử lý...'
        : isPrivateGroupDispatch
          ? `⚡ Gửi vào Nhóm "${activeSelectedGroup.name}" (0 TLT)`
          : '⚡ Gửi việc lên Liên minh Swarm';
    }

    // Render Recent Jobs
    const jobs = Array.isArray(st.jobs) ? [...st.jobs] : [];
    jobs.sort((a, b) => num(b.createdAt || b.startedAt, 0) - num(a.createdAt || a.startedAt, 0));

    if (jobsCountEl) {
      jobsCountEl.textContent = `${jobs.length} tác vụ`;
    }

    if (!jobsListEl) return;
    if (jobs.length === 0) {
      jobsListEl.innerHTML = `<div class="ally-empty">Chưa có tác vụ Liên minh nào. Hãy kết nối ít nhất 1 Peer và gửi thử yêu cầu đầu tiên!</div>`;
      return;
    }

    jobsListEl.innerHTML = jobs.slice(0, 20).map((job, idx) => {
      const jobId = String(job.id || job.jobId || `job-${idx}`);
      const dirRaw = String(job.direction || job.role || '').toLowerCase();
      const isIncoming = dirRaw === 'incoming' || dirRaw === 'inbound' || dirRaw === 'provider' || dirRaw === 'provided';
      const isGroupFree = job.billingMode === 'group-free' || Boolean(job.groupId);
      const statusRaw = String(job.status || 'completed').toLowerCase();
      const running = isJobRunning(job);
      const failed = ['failed', 'error', 'rejected', 'cancelled', 'timeout'].includes(statusRaw);

      const statusPillCls = running ? 'pill-busy' : (failed ? 'pill-err' : 'pill-ok');
      const statusLabel = running ? '⏳ Đang chạy' : (failed ? '❌ Lỗi' : '✅ Hoàn tất');
      const peerLabel = job.peerName || job.providerName || job.requesterName || shortHash(job.peerAddress || job.targetPeerAddress, 10, 4);
      const modelLabel = job.model || job.preferredModel || 'auto';
      const tokensBilled = num(job.tokensBilled ?? job.billedTokens ?? job.tokensUsed ?? job.totalTokens, 0);
      const durationMs = num(job.durationMs ?? job.elapsedMs, 0);
      const txId = String(job.txId || job.settlementTxId || '').trim();
      const responseText = String(job.output || job.response || job.result || job.error || '').trim();
      const promptPreview = String(job.prompt || '').trim();
      const isOpen = state.expandedJobIds.has(jobId);

      return `
        <div class="ally-job-item ${running ? 'is-active' : ''}">
          <div class="ally-job-top">
            <div class="btn-group">
              <span class="pill ${isIncoming ? 'pill-ok' : 'pill-blue'}">${isIncoming ? '📥 Hỗ trợ' : '📤 Gửi đi'}</span>
              <span class="pill ${statusPillCls}">${statusLabel}</span>
              <strong>${esc(peerLabel)}</strong>
              <span class="tag tag-blue">${esc(modelLabel)}</span>
              ${job.mode ? `<span class="tag">${esc(job.mode)}</span>` : ''}
            </div>
            <div class="ally-small">${esc(fmtTime(job.completedAt || job.createdAt || job.startedAt))}</div>
          </div>

          <div class="ally-job-meta">
            <span>🪙 ${tokensBilled > 0 ? `${isIncoming ? '+' : '-'}${fmtInt(tokensBilled)} TLT` : '0 TLT'}</span>
            <span>⏱️ ${esc(fmtDuration(durationMs))}</span>
            ${txId ? `<span>⛓️ TX: <span class="ally-mono" title="${esc(txId)}">${esc(shortHash(txId, 10, 6))}</span> <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" data-copy="${esc(txId)}" data-copy-msg="📋 Đã copy TX ID!">📋</button></span>` : ''}
          </div>

          ${(promptPreview || responseText) ? `
            <details class="ally-job-details" data-job-details="${esc(jobId)}" ${isOpen ? 'open' : ''}>
              <summary>${failed ? 'Xem chi tiết lỗi' : 'Xem Prompt & Kết quả phản hồi'}</summary>
              ${promptPreview ? `<div class="ally-small" style="margin-top:6px;"><strong>Prompt:</strong> ${esc(promptPreview.slice(0, 320))}${promptPreview.length > 320 ? '…' : ''}</div>` : ''}
              ${responseText ? `<pre class="ally-job-output">${esc(responseText)}</pre>` : ''}
            </details>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  // =========================================================================
  // Section 6: Alliance Peers Network Card
  // =========================================================================
  function renderPeers() {
    const headActions = $('ally-peers-head-actions');
    const seedsWrap = $('ally-seeds-wrap');
    const listEl = $('ally-peers-list');
    if (!listEl) return;

    const st = state.status;
    if (!st) return;

    const peers = Array.isArray(st.peers) ? st.peers : [];
    const onlineCount = peers.filter((p) => p.online).length;
    const myUrl = String(st.publicUrl || '').trim();
    const seeds = Array.isArray(st.bootstrapSeeds) ? st.bootstrapSeeds.filter(Boolean) : [];

    if (headActions) {
      headActions.innerHTML = `
        <span class="pill ${onlineCount > 0 ? 'pill-ok' : 'pill-off'}">${onlineCount} / ${peers.length} Online</span>
        <button type="button" class="btn btn-accent btn-xs" data-action="copy-my-url" title="${myUrl ? esc(myUrl) : 'Cần bật Quick Tunnel để có link công khai'}">📋 Copy Link Node của tôi</button>
      `;
    }

    if (seedsWrap) {
      if (seeds.length > 0) {
        seedsWrap.innerHTML = `
          <div class="ally-seeds-row">
            <span>🌱 Seed gợi ý:</span>
            ${seeds.map((s) => {
              const seedUrl = typeof s === 'string' ? s : (s.url || '');
              if (!seedUrl) return '';
              return `<button type="button" class="btn btn-ghost btn-xs" data-action="quick-add-seed" data-url="${esc(seedUrl)}">+ ${esc(seedUrl)}</button>`;
            }).join('')}
          </div>
        `;
      } else {
        seedsWrap.innerHTML = '';
      }
    }

    if (peers.length === 0) {
      listEl.innerHTML = `
        <div class="ally-empty">
          Chưa kết nối Peer Liên minh nào. Hãy dán link TunLink công khai (<code>https://...</code>) của một máy bạn bè ở trên hoặc gửi <strong>Link Node của tôi</strong> cho họ để ghép mạng!
        </div>
      `;
      return;
    }

    listEl.innerHTML = `
      <div class="ally-peers-grid">
        ${peers.map((p) => {
          const online = Boolean(p.online);
          const verified = p.attestationVerified !== false;
          const models = Array.isArray(p.models) ? p.models : [];
          const engines = Array.isArray(p.engines) ? p.engines : [];
          const gpuText = p.gpu
            ? `${p.gpu}${num(p.vramGb, 0) > 0 ? ` (${num(p.vramGb).toFixed(0)} GB)` : ''}`
            : (num(p.vramGb, 0) > 0 ? `${num(p.vramGb).toFixed(0)} GB VRAM` : 'CPU / Auto');

          return `
            <div class="ally-peer-card ${online ? 'is-online' : 'is-offline'}">
              <div class="ally-peer-head">
                <div>
                  <div class="ally-peer-name">
                    <span class="ally-status-dot ${online ? 'online' : ''}"></span>
                    <span>${esc(p.nodeName || 'Peer Node')}</span>
                    ${p.appVersion ? `<span class="pill pill-blue">v${esc(p.appVersion)}</span>` : ''}
                  </div>
                  <div class="ally-small ally-mono" style="margin-top:3px;" title="${esc(p.walletAddress || '')}">
                    ${esc(shortHash(p.walletAddress, 12, 6))}
                  </div>
                </div>
                <span class="pill ${verified ? 'pill-ok' : 'pill-busy'}">${verified ? '✓ Chính thống' : '⚠ Chưa xác thực'}</span>
              </div>

              ${p.url ? `<div class="ally-small" style="word-break:break-all;">🔗 ${esc(p.url)}</div>` : ''}

              <div class="ally-peer-stats">
                <span>🎮 ${esc(gpuText)}</span>
                ${p.latencyMs != null ? `<span>📡 ${fmtInt(p.latencyMs)} ms</span>` : ''}
                <span>⭐ ${fmtInt(p.reputation ?? 100)}</span>
                <span>⛓️ #${fmtInt(p.chainHeight ?? 1)}</span>
              </div>

              <div class="ally-peer-models">
                ${models.length > 0
                  ? models.slice(0, 8).map((m) => `<span class="tag tag-blue">${esc(m)}</span>`).join('') + (models.length > 8 ? `<span class="tag">+${models.length - 8}</span>` : '')
                  : `<span class="ally-small">Chưa công bố model Local</span>`}
                ${engines.map((e) => `<span class="tag tag-green">${esc(e)}</span>`).join('')}
              </div>

              <div class="ally-peer-foot">
                <span>Cập nhật: ${esc(fmtTime(p.lastSeenAt))}</span>
                <button type="button" class="btn btn-danger-xs" data-action="remove-peer" data-wallet="${esc(p.walletAddress || '')}" data-url="${esc(p.url || '')}">🗑️ Gỡ</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  // =========================================================================
  // Section 7: Tamper-Proof Blockchain Explorer Card
  // =========================================================================
  function renderChain() {
    const headActions = $('ally-chain-head-actions');
    const summaryEl = $('ally-chain-summary');
    const bodyEl = $('ally-chain-body');
    if (!bodyEl) return;

    const st = state.status || {};
    const chain = state.chainData || {};
    const stats = st.stats || {};
    const myAddr = String(st.wallet?.walletAddress || st.account?.walletAddress || '').trim();

    const integrity = chain.integrity || { valid: stats.chainValid !== false };
    const isValid = integrity.valid !== false;
    const height = num(chain.height ?? stats.chainHeight, 1);
    const totalSupply = num(chain.totalSupply, 0);
    const tipHash = String(stats.tipHash || (Array.isArray(chain.blocks) && chain.blocks[0]?.hash) || '').trim();

    if (headActions) {
      headActions.innerHTML = `
        <span class="pill ${isValid ? 'pill-ok' : 'pill-err'}">${isValid ? '✅ Chuỗi hợp lệ 100%' : '⛔ Phát hiện bất thường'}</span>
        <button type="button" class="btn btn-secondary btn-xs" data-action="verify-chain" ${isBusy('verify-chain') ? 'disabled' : ''}>
          ${isBusy('verify-chain') ? '⏳ Đang xác minh...' : '🛡️ Xác minh toàn vẹn chuỗi Blockchain'}
        </button>
      `;
    }

    if (summaryEl) {
      summaryEl.innerHTML = `
        <div class="ally-chain-summary">
          <div class="ally-metric-tile">
            <span class="ally-metric-label">Chiều cao Chuỗi</span>
            <span class="ally-metric-val">Block #${fmtInt(height)}</span>
          </div>
          <div class="ally-metric-tile">
            <span class="ally-metric-label">Tổng cung TLT</span>
            <span class="ally-metric-val earned">${totalSupply > 0 ? `${fmtInt(totalSupply)} TLT` : '—'}</span>
          </div>
          <div class="ally-metric-tile">
            <span class="ally-metric-label">Tip Hash</span>
            <span class="ally-metric-val ally-mono" title="${esc(tipHash)}">${esc(shortHash(tipHash, 10, 6))}</span>
          </div>
          <div class="ally-metric-tile">
            <span class="ally-metric-label">Trạng thái Toàn vẹn</span>
            <span class="ally-metric-val ${isValid ? 'earned' : 'spent'}">${isValid ? 'SHA-256 + Ed25519 OK' : esc(integrity.error || 'Lỗi chuỗi')}</span>
          </div>
        </div>
      `;
    }

    // Update active sub-tab button styles
    const tabBtns = document.querySelectorAll('#ally-sec-chain .ally-subtab-btn');
    tabBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.chainTab);
    });

    const blocks = Array.isArray(chain.blocks) ? chain.blocks : (Array.isArray(st.recentBlocks) ? st.recentBlocks : []);
    const txs = Array.isArray(chain.transactions) ? chain.transactions : (Array.isArray(st.recentTxs) ? st.recentTxs : []);

    if (state.chainTab === 'blocks') {
      if (blocks.length === 0) {
        bodyEl.innerHTML = `<div class="ally-empty">Chưa có block nào trong sổ cái.</div>`;
        return;
      }
      bodyEl.innerHTML = `
        <div class="ally-chain-list">
          ${blocks.map((b) => {
            const txCount = Array.isArray(b.transactions) ? b.transactions.length : num(b.txCount, 0);
            const proposer = String(b.proposer || b.miner || b.proposerAddress || 'GENESIS');
            const isMine = myAddr && proposer === myAddr;
            return `
              <div class="ally-block-row">
                <div class="ally-block-top">
                  <div class="btn-group">
                    <span class="pill pill-blue">🧱 Block #${fmtInt(b.index ?? b.height ?? 0)}</span>
                    <span class="pill pill-ok">${fmtInt(txCount)} tx</span>
                    <span class="ally-small">Proposer: <strong class="ally-mono" title="${esc(proposer)}">${isMine ? 'Ví của bạn' : esc(shortHash(proposer, 10, 5))}</strong></span>
                  </div>
                  <span class="ally-small">${esc(fmtTime(b.timestamp || b.createdAt))}</span>
                </div>
                <div class="ally-block-hashes ally-mono">
                  <span title="${esc(b.hash || '')}">Hash: <strong>${esc(shortHash(b.hash, 12, 8))}</strong></span>
                  <span title="${esc(b.prevHash || '')}">Prev: ${esc(shortHash(b.prevHash, 10, 6))}</span>
                  ${b.merkleRoot ? `<span title="${esc(b.merkleRoot)}">Merkle: ${esc(shortHash(b.merkleRoot, 10, 6))}</span>` : ''}
                  ${b.nonce != null ? `<span>Nonce: ${fmtInt(b.nonce)}</span>` : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
      return;
    }

    // Transactions sub-tab
    if (txs.length === 0) {
      bodyEl.innerHTML = `<div class="ally-empty">Chưa có giao dịch Token TLT nào được ghi nhận.</div>`;
      return;
    }

    bodyEl.innerHTML = `
      <div class="ally-chain-list">
        ${txs.map((tx) => {
          const type = String(tx.type || 'TRANSFER').toUpperCase();
          const isGrant = type === 'WELCOME_GRANT';
          const isSettle = type === 'COMPUTE_SETTLE';
          const badgeCls = isGrant ? 'pill-blue' : (isSettle ? 'pill-ok' : 'pill-off');
          const badgeTxt = isGrant ? '🎁 WELCOME_GRANT' : (isSettle ? '⚡ COMPUTE_SETTLE' : esc(type));

          const fromAddr = String(tx.from || tx.sender || 'TREASURY');
          const toAddr = String(tx.to || tx.recipient || '');
          const fromLabel = myAddr && fromAddr === myAddr ? 'Ví của bạn' : shortHash(fromAddr, 10, 5);
          const toLabel = myAddr && toAddr === myAddr ? 'Ví của bạn' : shortHash(toAddr, 10, 5);
          const amount = num(tx.amount ?? tx.tokens, 0);
          const dualSig = Boolean(tx.dualSigned || tx.dualSigVerified || (tx.requesterSignature && tx.providerSignature) || (tx.signature && isGrant));
          const txId = String(tx.id || tx.txId || tx.hash || '');

          return `
            <div class="ally-tx-row">
              <div class="ally-tx-top">
                <div class="btn-group">
                  <span class="pill ${badgeCls}">${badgeTxt}</span>
                  <strong>${fmtInt(amount)} TLT</strong>
                  ${dualSig ? `<span class="pill pill-ok" title="Chữ ký mật mã Ed25519 đã xác thực">✍️ ${isSettle ? 'Dual-Sig OK' : 'Signed OK'}</span>` : ''}
                </div>
                <span class="ally-small">${esc(fmtTime(tx.timestamp || tx.createdAt))}</span>
              </div>
              <div class="ally-tx-route">
                <span>Từ: <strong class="ally-mono" title="${esc(fromAddr)}">${esc(fromLabel)}</strong></span>
                <span>→</span>
                <span>Đến: <strong class="ally-mono" title="${esc(toAddr)}">${esc(toLabel)}</strong></span>
                ${txId ? `<span class="ally-mono" title="${esc(txId)}">TX: ${esc(shortHash(txId, 10, 6))}</span>` : ''}
                ${tx.memo || tx.model ? `<span>${esc(tx.memo || tx.model)}</span>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderPrivateGroups() {
    const listEl = $('ally-groups-list');
    const headBadges = $('ally-groups-head-badges');
    if (!listEl) return;

    const groups = Array.isArray(state.status?.privateGroups) ? state.status.privateGroups : [];
    const activeCount = groups.filter((g) => g && g.active).length;
    const totalOnline = groups.filter((g) => g && g.active).reduce((s, g) => s + num(g.onlineMembers, 0), 0);

    if (headBadges) {
      headBadges.innerHTML = `
        <span class="pill ${activeCount > 0 ? 'pill-ok' : 'pill-off'}">👥 ${activeCount} Nhóm đang tham gia</span>
        <span class="pill pill-blue">🖥️ ${totalOnline} Bạn bè Online</span>
        <span class="pill pill-ok">🎁 0 TLT Miễn phí</span>
      `;
    }

    if (groups.length === 0) {
      listEl.innerHTML = `<div class="ally-empty">Chưa có mạng lưới nhóm bạn riêng nào. Hãy tạo nhóm ở khung bên trái để lấy Mã mời gửi bạn bè, hoặc dán Mã mời của bạn bè vào khung bên phải!</div>`;
      return;
    }

    listEl.innerHTML = groups.map((g) => {
      const members = Array.isArray(g.members) ? g.members : [];
      const logs = Array.isArray(g.logs) ? g.logs : [];
      const totals = g.totals || { sentJobs: 0, sentTokens: 0, receivedJobs: 0, receivedTokens: 0 };

      const membersHtml = members.length === 0
        ? `<div class="ally-small">Chưa có thành viên nào kết nối. Hãy bấm <strong>📋 Copy Mã Mời</strong> gửi cho bạn bè!</div>`
        : `
          <div class="ally-group-members-table">
            ${members.map((m) => `
              <div class="ally-group-member-row ${m.blocked ? 'is-blocked' : ''}">
                <div class="ally-group-member-info">
                  <span class="ally-status-dot ${m.online && !m.blocked ? 'online' : 'offline'}"></span>
                  <strong>${esc(m.nodeName || shortHash(m.walletAddress, 10, 4))}</strong>
                  <span class="ally-small">(${esc(m.gpu || 'CPU')}${m.vramGb ? ` · ${m.vramGb}GB` : ''})</span>
                  ${m.blocked ? `<span class="pill pill-err">🚫 Đã chặn</span>` : ''}
                </div>
                <div class="ally-group-member-stats">
                  <span class="pill pill-blue" title="Số việc bạn nhờ máy này xử lý">📤 Mình nhờ: ${num(m.sentToPeerJobs, 0)} việc (~${fmtCompact(m.sentToPeerTokens)} tok)</span>
                  <span class="pill pill-ok" title="Số việc máy bạn đã chạy giúp người này">📥 Mình giúp: ${num(m.providedToPeerJobs, 0)} việc (~${fmtCompact(m.providedToPeerTokens)} tok)</span>
                  <button type="button" class="btn btn-xs ${m.blocked ? 'btn-secondary' : 'btn-danger-xs'}"
                    data-action="group-toggle-block"
                    data-group-id="${esc(g.groupId)}"
                    data-wallet="${esc(m.walletAddress)}"
                    data-blocked="${m.blocked ? '0' : '1'}">
                    ${m.blocked ? '🔓 Mở chặn' : '🚫 Chặn'}
                  </button>
                </div>
              </div>
            `).join('')}
          </div>
        `;

      const logsHtml = logs.length === 0
        ? `<div class="ally-small">Chưa có lượt Nhận/Gửi nào trong nhóm này.</div>`
        : `
          <div class="ally-group-logs-list">
            ${logs.slice(0, 20).map((lg) => {
              const isSent = lg.direction === 'sent';
              return `
                <div class="ally-group-log-row">
                  <span class="pill ${isSent ? 'pill-blue' : 'pill-ok'}">${isSent ? '📤 Gửi nhờ' : '📥 Nhận giúp'}</span>
                  <strong>${esc(lg.peerName || shortHash(lg.peerAddress, 10, 4))}</strong>
                  <span class="ally-small">${esc(lg.modelName || lg.engineType || 'local-ai')}</span>
                  <span class="ally-small">~${fmtInt(lg.estimatedTokens || 0)} tok • <strong>0 TLT</strong></span>
                  ${lg.projectName ? `<span class="tag tag-blue">📁 ${esc(lg.projectName)}</span>` : ''}
                  ${lg.redactedCount > 0 ? `<span class="tag tag-green">🛡️ Ẩn ${lg.redactedCount} bí mật</span>` : ''}
                  <span class="ally-small" style="margin-left:auto;">${esc(fmtTime(lg.timestamp))}</span>
                </div>
              `;
            }).join('')}
          </div>
        `;

      return `
        <div class="ally-group-card ${g.active ? '' : 'is-left'}">
          <div class="ally-group-head">
            <div>
              <div class="btn-group" style="margin-bottom:4px;">
                <strong>👥 ${esc(g.name)}</strong>
                <span class="pill ${g.active ? 'pill-ok' : 'pill-off'}">${g.active ? '🟢 Đang tham gia • 0 Token' : '⚪ Đã rút khỏi nhóm'}</span>
                <span class="pill pill-blue">🖥️ ${num(g.onlineMembers, 0)}/${num(g.memberCount, 0)} Online</span>
              </div>
              ${g.description ? `<div class="ally-small">${esc(g.description)}</div>` : ''}
              <div class="ally-small" style="margin-top:4px;">
                Tổng Nhận/Gửi của bạn trong nhóm:
                <strong>📤 Nhờ bạn: ${num(totals.sentJobs, 0)} việc (~${fmtCompact(totals.sentTokens)} tok)</strong> •
                <strong>📥 Giúp bạn: ${num(totals.receivedJobs, 0)} việc (~${fmtCompact(totals.receivedTokens)} tok)</strong>
              </div>
            </div>
            <div class="btn-group">
              ${g.active && g.inviteCode ? `<button type="button" class="btn btn-xs btn-secondary" data-action="copy-text" data-copy="${esc(g.inviteCode)}" data-copy-msg="📋 Đã copy Mã Mời nhóm ${esc(g.name)}!">📋 Copy Mã Mời</button>` : ''}
              ${g.active ? `<button type="button" class="btn btn-xs btn-ghost" data-action="group-sync" data-group-id="${esc(g.groupId)}">🔄 Đồng bộ</button>` : ''}
              ${g.active ? `<button type="button" class="btn btn-xs btn-primary" data-action="group-use-dispatch" data-group-id="${esc(g.groupId)}">⚡ Gửi việc (0 TLT)</button>` : ''}
              ${g.active
                ? `<button type="button" class="btn btn-danger-xs" data-action="group-leave" data-group-id="${esc(g.groupId)}" data-group-name="${esc(g.name)}">🚪 Rời nhóm</button>`
                : `<button type="button" class="btn btn-danger-xs" data-action="group-delete" data-group-id="${esc(g.groupId)}">🗑️ Xóa hẳn</button>`}
            </div>
          </div>

          <div class="ally-group-section">
            <div class="ally-small" style="font-weight:700;margin-bottom:6px;">Thành viên &amp; Cán cân Nhận / Gửi:</div>
            ${membersHtml}
          </div>

          <details class="ally-group-logs-details">
            <summary>📜 Nhật ký chi tiết Nhận / Gửi (${logs.length} lượt gần nhất — 0 Token)</summary>
            ${logsHtml}
          </details>
        </div>
      `;
    }).join('');
  }

  function renderDefaultsCard() {
    const chk = $('ally-def-enabled');
    const sel = $('ally-def-scope');
    const bud = $('ally-def-budget');
    const badges = $('ally-defaults-head-badges');
    if (!chk || !sel) return;

    const def = state.status?.defaultChatAlliance || {};
    const groups = (Array.isArray(state.status?.privateGroups) ? state.status.privateGroups : []).filter((g) => g && g.active);

    if (badges) {
      badges.innerHTML = `
        <span class="pill ${def.defaultEnabled ? 'pill-ok' : 'pill-off'}">${def.defaultEnabled ? '🟢 Mặc định: BẬT' : '🔒 Mặc định: TẮT'}</span>
        <span class="pill pill-blue">🛡️ Tự ẩn bí mật: LUÔN BẬT</span>
      `;
    }

    const fp = JSON.stringify({ def, groups: groups.map((g) => [g.groupId, g.name, g.onlineMembers]) });
    if (fp === state.lastDefaultsFp) return;
    state.lastDefaultsFp = fp;

    const opts = [
      `<option value="private-only">🔒 Chỉ Nhóm Bạn Riêng (0 Token • Bảo mật nhất)</option>`,
      ...groups.map((g) => `<option value="${esc(`group:${g.groupId}`)}">👥 Nhóm chỉ định: ${esc(g.name)} (0 Token • ${g.onlineMembers || 0} online)</option>`),
      `<option value="auto-private-first">🌐 Nhóm Bạn ưu tiên + Liên minh Toàn cầu</option>`,
      `<option value="public">⛓️ Liên minh Toàn cầu (Blockchain Token)</option>`
    ];
    sel.innerHTML = opts.join('');
    const targetVal = def.defaultScope === 'group' && def.defaultGroupId ? `group:${def.defaultGroupId}` : (def.defaultScope || 'private-only');
    sel.value = Array.from(sel.options).some((o) => o.value === targetVal) ? targetVal : 'private-only';
    chk.checked = Boolean(def.defaultEnabled);
    if (bud) bud.value = String(def.defaultMaxTokenBudget || 4000);
  }

  function renderAll(forcePolicy = false) {
    if (!ensureShell()) return;
    renderHero();
    renderAttestation();
    renderWallet();
    renderPolicy(forcePolicy);
    renderPrivateGroups();
    renderDefaultsCard();
    renderDispatchDynamic();
    renderPeers();
    renderChain();
  }

  // =========================================================================
  // Data Fetching & Smart Adaptive Polling
  // =========================================================================
  async function fetchChain(silent = true) {
    if (state.loadingChain) return state.chainData;
    state.loadingChain = true;
    try {
      const data = await apiJson('/api/alliance/chain?limit=25');
      state.chainData = data;
      state.lastChainHeightFetched = num(data.height, state.lastChainHeightFetched);
      if (state.visible) renderChain();
      return data;
    } catch (err) {
      if (!silent) toast(`⚠️ Không tải được sổ cái Blockchain: ${err.message}`);
      return null;
    } finally {
      state.loadingChain = false;
    }
  }

  async function refreshStatus(opts = {}) {
    const { silent = true, withChain = false } = opts;
    if (state.loadingStatus) return state.status;
    state.loadingStatus = true;
    try {
      const data = await apiJson('/api/alliance/status');
      state.status = data;
      const curHeight = num(data.stats?.chainHeight, 0);
      const needChain = withChain || !state.chainData || curHeight !== state.lastChainHeightFetched;
      if (state.visible || state.shellReady) {
        renderAll(false);
      }
      if (needChain) {
        fetchChain(true);
      }
      return data;
    } catch (err) {
      if (!silent) toast(`⚠️ Không tải được trạng thái Liên minh: ${err.message}`);
      return null;
    } finally {
      state.loadingStatus = false;
    }
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function scheduleNextPoll() {
    stopPolling();
    if (!state.visible || !isTabVisible()) return;
    const intervalMs = hasActiveJobs() ? 3000 : 7000;
    state.pollTimer = setTimeout(async () => {
      if (!state.visible || !isTabVisible()) return;
      await refreshStatus({ silent: true, withChain: false });
      scheduleNextPoll();
    }, intervalMs);
  }

  // =========================================================================
  // User Actions
  // =========================================================================
  async function handleJoin() {
    if (isBusy('join')) return;
    setBusy('join', true);
    renderHero();
    try {
      const st = state.status || {};
      const body = {};
      if (st.publicUrl) body.publicUrl = st.publicUrl;
      else if (st.tunnelAvailable) body.autoStartQuickTunnel = true;

      const res = await apiJson('/api/alliance/join', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (res.status) state.status = res.status;
      toast('🚀 Đã tham gia Liên minh Swarm Toàn Cầu thành công!');
      await refreshStatus({ silent: true, withChain: true });
    } catch (err) {
      toast(`❌ Không thể tham gia Liên minh: ${err.message}`);
    } finally {
      setBusy('join', false);
      renderAll(false);
      scheduleNextPoll();
    }
  }

  async function handleLeave() {
    if (isBusy('leave')) return;
    setBusy('leave', true);
    renderHero();
    try {
      const res = await apiJson('/api/alliance/leave', { method: 'POST', body: '{}' });
      if (res.status) state.status = res.status;
      toast('⏸️ Đã rời khỏi Liên minh Swarm. Dữ liệu ví TLT vẫn được giữ nguyên.');
      await refreshStatus({ silent: true, withChain: true });
    } catch (err) {
      toast(`❌ Lỗi khi rời Liên minh: ${err.message}`);
    } finally {
      setBusy('leave', false);
      renderAll(false);
    }
  }

  async function handleCheckAttestation() {
    if (isBusy('attest')) return;
    setBusy('attest', true);
    renderHero();
    renderAttestation();
    try {
      const res = await apiJson('/api/alliance/attestation/check', { method: 'POST', body: '{}' });
      if (state.status && res.attestation) {
        state.status.attestation = res.attestation;
      }
      toast(res.attestation?.eligible
        ? '✅ Đã xác thực bản TunLink chính thống mới nhất!'
        : '⚠️ Kiểm định hoàn tất — máy cần cập nhật hoặc đồng bộ bản chính thống.');
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Lỗi kiểm định bản chính thống: ${err.message}`);
    } finally {
      setBusy('attest', false);
      renderAll(false);
    }
  }

  async function handleSyncAll() {
    if (isBusy('sync')) return;
    setBusy('sync', true);
    renderHero();
    try {
      const res = await apiJson('/api/alliance/peers/sync', { method: 'POST', body: '{}' });
      toast(`🔄 Đã đồng bộ ${fmtInt(res.syncedPeers || 0)} Peer · Chuỗi Block #${fmtInt(res.chainHeight || 1)}.`);
      await refreshStatus({ silent: true, withChain: true });
    } catch (err) {
      toast(`⚠️ Lỗi đồng bộ mạng: ${err.message}`);
    } finally {
      setBusy('sync', false);
      renderAll(false);
    }
  }

  async function handleStartQuickTunnel() {
    if (isBusy('tunnel')) return;
    setBusy('tunnel', true);
    renderAttestation();
    try {
      await apiJson('/api/remote/quick-tunnel', { method: 'POST', body: JSON.stringify({ action: 'start' }) });
      toast('🌐 Đã khởi chạy Quick Tunnel miễn phí — đang cập nhật địa chỉ Internet...');
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Không bật được Quick Tunnel: ${err.message}`);
    } finally {
      setBusy('tunnel', false);
      renderAttestation();
    }
  }

  async function handleApplyUpdate() {
    if (isBusy('update')) return;
    setBusy('update', true);
    renderAttestation();
    try {
      await apiJson('/api/update/check', { method: 'POST', body: JSON.stringify({ apply: true }) });
      toast('⬆️ Đã kích hoạt cập nhật TunLink lên phiên bản mới nhất! Server có thể tự khởi động lại.');
      setTimeout(() => {
        if (state.visible) refreshStatus({ silent: true, withChain: false });
      }, 4500);
    } catch (err) {
      toast(`❌ Cập nhật thất bại: ${err.message}`);
    } finally {
      setBusy('update', false);
      renderAttestation();
    }
  }

  async function handleSavePolicy() {
    if (isBusy('policy') || !state.policyDraft) return;
    setBusy('policy', true);
    renderPolicy(true);
    try {
      const payload = clonePolicy(state.policyDraft);
      payload.preset = payload.blockAllPaidResources ? 'local-only' : 'custom';
      if (payload.blockAllPaidResources) {
        payload.allowPaidApis = false;
        payload.allowPaidClis = false;
      }
      payload.allowShellExecution = false;
      payload.allowFileAccess = false;
      payload.maxConcurrentJobs = Math.max(1, Math.min(32, Math.round(num(payload.maxConcurrentJobs, 2))));
      payload.maxTokensPerJob = Math.max(256, Math.round(num(payload.maxTokensPerJob, 8192)));
      payload.maxDailySharedTokens = Math.max(10000, Math.round(num(payload.maxDailySharedTokens, 5000000)));
      payload.pauseWhenGpuTempAboveC = Math.max(50, Math.min(100, Math.round(num(payload.pauseWhenGpuTempAboveC, 82))));

      const res = await apiJson('/api/alliance/policy', {
        method: 'POST',
        body: JSON.stringify({ policy: payload })
      });
      if (state.status) {
        if (res.policy) state.status.policy = res.policy;
        if (res.localResources) state.status.localResources = res.localResources;
      }
      state.policyDraft = clonePolicy(res.policy || payload);
      state.policyDirty = false;
      toast('💾 Đã lưu chính sách chia sẻ tài nguyên Liên minh!');
    } catch (err) {
      toast(`❌ Lưu chính sách thất bại: ${err.message}`);
    } finally {
      setBusy('policy', false);
      renderPolicy(true);
    }
  }

  async function handleAddPeer(urlInput) {
    const url = String(urlInput || '').trim();
    if (!url) {
      toast('⚠️ Vui lòng nhập địa chỉ Peer / Seed URL (https://...).');
      $('ally-peer-url-input')?.focus();
      return;
    }
    if (isBusy('add-peer')) return;
    setBusy('add-peer', true);
    const btn = $('ally-peer-add-btn');
    if (btn) btn.disabled = true;
    try {
      const res = await apiJson('/api/alliance/peers/add', {
        method: 'POST',
        body: JSON.stringify({ url })
      });
      const inputEl = $('ally-peer-url-input');
      if (inputEl && inputEl.value.trim() === url) inputEl.value = '';
      const synced = num(res.syncedBlocks, 0);
      toast(`🌍 Đã kết nối Peer ${res.peer?.nodeName || url}${synced > 0 ? ` (+${synced} blocks)` : ''}!`);
      await refreshStatus({ silent: true, withChain: true });
    } catch (err) {
      toast(`❌ Không kết nối được Peer: ${err.message}`);
    } finally {
      setBusy('add-peer', false);
      if (btn) btn.disabled = false;
    }
  }

  async function handleRemovePeer(walletAddress, url) {
    try {
      await apiJson('/api/alliance/peers/remove', {
        method: 'POST',
        body: JSON.stringify({ walletAddress: walletAddress || undefined, url: url || undefined })
      });
      toast('🗑️ Đã gỡ Peer khỏi danh sách Liên minh.');
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Không gỡ được Peer: ${err.message}`);
    }
  }

  async function handleDispatchSubmit() {
    if (isBusy('dispatch')) return;
    const prompt = String($('ally-dispatch-prompt')?.value || '').trim();
    const systemPrompt = String($('ally-dispatch-system')?.value || '').trim();
    const mode = $('ally-dispatch-mode')?.value || 'auto';
    const taskType = $('ally-dispatch-task-type')?.value || 'general';
    const preferredModel = String($('ally-dispatch-model')?.value || '').trim();
    const targetPeerAddress = String($('ally-dispatch-peer')?.value || '').trim();
    const maxTokenBudget = Math.max(256, Math.round(num($('ally-dispatch-budget')?.value, 4000)));
    const swarmPeersCount = Math.max(2, Math.min(10, Math.round(num($('ally-dispatch-swarm-count')?.value, 2))));

    if (!prompt) {
      toast('⚠️ Vui lòng nhập Prompt cần gửi lên Liên minh Swarm.');
      $('ally-dispatch-prompt')?.focus();
      return;
    }
    if (mode === 'single' && !targetPeerAddress) {
      toast('⚠️ Chế độ Chọn máy cụ thể cần chọn 1 Peer đang online.');
      $('ally-dispatch-peer')?.focus();
      return;
    }

    const groupId = String($('ally-dispatch-network')?.value || '').trim();
    const body = {
      prompt,
      taskType,
      mode,
      maxTokenBudget: groupId ? 0 : maxTokenBudget
    };
    if (groupId) body.groupId = groupId;
    if (systemPrompt) body.systemPrompt = systemPrompt;
    if (preferredModel) body.preferredModel = preferredModel;
    if (mode === 'single') body.targetPeerAddress = targetPeerAddress;
    if (mode === 'swarm') body.swarmPeersCount = swarmPeersCount;

    setBusy('dispatch', true);
    renderDispatchDynamic();
    try {
      const res = await apiJson('/api/alliance/dispatch', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (state.status && res.account) {
        state.status.account = res.account;
      }
      if (res.job?.id || res.job?.jobId) {
        state.expandedJobIds.add(String(res.job.id || res.job.jobId));
      }
      toast('⚡ Đã gửi tác vụ lên Liên minh Swarm!');
      await refreshStatus({ silent: true, withChain: true });
    } catch (err) {
      toast(`❌ Gửi tác vụ thất bại: ${err.message}`);
    } finally {
      setBusy('dispatch', false);
      renderAll(false);
      scheduleNextPoll();
    }
  }

  async function handleSaveDefaults() {
    const chk = $('ally-def-enabled');
    const sel = $('ally-def-scope');
    const bud = $('ally-def-budget');
    const applyAll = $('ally-def-apply-all');
    const rawVal = String(sel?.value || 'private-only');
    const defaultScope = rawVal.startsWith('group:') ? 'group' : rawVal;
    const defaultGroupId = rawVal.startsWith('group:') ? rawVal.slice('group:'.length) : '';
    try {
      const res = await apiJson('/api/alliance/defaults', {
        method: 'POST',
        body: JSON.stringify({
          defaultEnabled: Boolean(chk?.checked),
          defaultScope,
          defaultGroupId,
          defaultMaxTokenBudget: Number(bud?.value) || 4000,
          applyToAllExistingProjects: Boolean(applyAll?.checked)
        })
      });
      if (applyAll) applyAll.checked = false;
      state.lastDefaultsFp = '';
      if (state.status && res.defaultChatAlliance) {
        state.status.defaultChatAlliance = res.defaultChatAlliance;
      }
      toast(
        chk?.checked
          ? `✅ Đã đặt mặc định BẬT nhờ Liên minh cho Chat mới & Dự án mới${res.clearedOverridesCount ? ` (áp dụng cho cả ${res.clearedOverridesCount} dự án cũ)` : ''}!`
          : '🔒 Đã đặt mặc định TẮT nhờ Liên minh cho Chat mới & Dự án mới!'
      );
      await refreshStatus({ silent: true, withChain: false });
      if (typeof window.loadAllianceDefaultSettings === 'function') {
        window.loadAllianceDefaultSettings();
      }
    } catch (err) {
      toast(`❌ Không lưu được cài đặt mặc định: ${err.message}`);
    }
  }

  async function handleCreateGroup() {
    const nameEl = $('ally-group-name-input');
    const descEl = $('ally-group-desc-input');
    const name = String(nameEl?.value || '').trim();
    const description = String(descEl?.value || '').trim();
    if (!name) {
      toast('⚠️ Vui lòng nhập tên Nhóm Bạn Riêng.');
      nameEl?.focus();
      return;
    }
    try {
      const res = await apiJson('/api/alliance/groups/create', {
        method: 'POST',
        body: JSON.stringify({ name, description })
      });
      if (nameEl) nameEl.value = '';
      if (descEl) descEl.value = '';
      if (res.inviteCode) {
        copyToClipboard(res.inviteCode, `✅ Đã tạo nhóm "${name}" (0 Token) & copy sẵn Mã Mời vào Clipboard!`);
      } else {
        toast(`✅ Đã tạo nhóm "${name}" (0 Token)!`);
      }
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Không tạo được nhóm: ${err.message}`);
    }
  }

  async function handleJoinGroup() {
    const invEl = $('ally-group-invite-input');
    const inviteCode = String(invEl?.value || '').trim();
    if (!inviteCode) {
      toast('⚠️ Vui lòng dán Mã mời tla-group://... của bạn bè.');
      invEl?.focus();
      return;
    }
    try {
      const res = await apiJson('/api/alliance/groups/join', {
        method: 'POST',
        body: JSON.stringify({ inviteCode })
      });
      if (invEl) invEl.value = '';
      toast(res.syncWarning
        ? `✅ Đã lưu nhóm "${res.group?.name || ''}" (lưu ý kết nối: ${res.syncWarning})`
        : `🤝 Đã tham gia nhóm "${res.group?.name || ''}" (0 Token)!`);
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Tham gia nhóm thất bại: ${err.message}`);
    }
  }

  async function handleSyncGroup(groupId) {
    if (!groupId) return;
    try {
      const res = await apiJson('/api/alliance/groups/sync', {
        method: 'POST',
        body: JSON.stringify({ groupId })
      });
      toast(`🔄 Đã đồng bộ nhóm — ${num(res.syncedMembers, 0)} thành viên đang online!`);
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Lỗi đồng bộ nhóm: ${err.message}`);
    }
  }

  async function handleLeaveGroup(groupId, groupName) {
    if (!groupId) return;
    if (!window.confirm(`Bạn chắc chắn muốn RÚT KHỎI nhóm "${groupName || groupId}"?\nMáy bạn sẽ ngừng nhận/gửi việc trong nhóm này ngay lập tức (nhật ký Nhận/Gửi vẫn được giữ lại để đối chiếu).`)) {
      return;
    }
    try {
      await apiJson('/api/alliance/groups/leave', {
        method: 'POST',
        body: JSON.stringify({ groupId })
      });
      toast(`🚪 Đã rút khỏi nhóm "${groupName || groupId}".`);
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Không rời được nhóm: ${err.message}`);
    }
  }

  async function handleDeleteGroup(groupId) {
    if (!groupId) return;
    try {
      await apiJson('/api/alliance/groups/delete', {
        method: 'POST',
        body: JSON.stringify({ groupId })
      });
      toast('🗑️ Đã xóa nhóm khỏi danh sách.');
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Lỗi xóa nhóm: ${err.message}`);
    }
  }

  async function handleToggleBlockGroupMember(groupId, walletAddress, blocked) {
    if (!groupId || !walletAddress) return;
    try {
      await apiJson('/api/alliance/groups/member-block', {
        method: 'POST',
        body: JSON.stringify({ groupId, walletAddress, blocked })
      });
      toast(blocked ? '🚫 Đã chặn thành viên này trong nhóm.' : '🔓 Đã mở chặn thành viên này.');
      await refreshStatus({ silent: true, withChain: false });
    } catch (err) {
      toast(`❌ Lỗi cập nhật thành viên: ${err.message}`);
    }
  }

  async function handleVerifyChain() {
    if (isBusy('verify-chain')) return;
    setBusy('verify-chain', true);
    renderChain();
    try {
      const res = await apiJson('/api/alliance/chain/verify', { method: 'POST', body: '{}' });
      const valid = res.integrity?.valid !== false;
      if (state.chainData) state.chainData.integrity = res.integrity;
      if (state.status?.stats) state.status.stats.chainValid = valid;
      toast(valid
        ? '✅ Toàn bộ chuỗi Blockchain TLT hợp lệ 100% (chưa bị chỉnh sửa)!'
        : `⛔ Phát hiện lỗi toàn vẹn chuỗi: ${res.integrity?.error || 'Hash không khớp'}`);
      await fetchChain(true);
    } catch (err) {
      toast(`❌ Lỗi xác minh chuỗi: ${err.message}`);
    } finally {
      setBusy('verify-chain', false);
      renderAll(false);
    }
  }

  // =========================================================================
  // Policy Draft Mutations
  // =========================================================================
  function toggleLocalModelInDraft(modelName, checked) {
    if (!state.policyDraft) return;
    const d = state.policyDraft;
    d.allowedLocalModels = Array.isArray(d.allowedLocalModels) ? [...d.allowedLocalModels] : [];
    d.excludedLocalModels = Array.isArray(d.excludedLocalModels) ? [...d.excludedLocalModels] : [];

    if (d.allowedLocalModels.length > 0) {
      if (checked) {
        if (!d.allowedLocalModels.includes(modelName)) d.allowedLocalModels.push(modelName);
      } else {
        d.allowedLocalModels = d.allowedLocalModels.filter((m) => m !== modelName);
        if (d.allowedLocalModels.length === 0) {
          // If user unchecked the last whitelisted model, exclude all known local models cleanly
          const allModels = (state.status?.localResources?.localModels || []).map((m) => String(m.name || '')).filter(Boolean);
          d.excludedLocalModels = Array.from(new Set([...d.excludedLocalModels, ...allModels]));
        }
      }
      d.excludedLocalModels = d.excludedLocalModels.filter((m) => !d.allowedLocalModels.includes(m));
    } else {
      if (checked) {
        d.excludedLocalModels = d.excludedLocalModels.filter((m) => m !== modelName);
      } else if (!d.excludedLocalModels.includes(modelName)) {
        d.excludedLocalModels.push(modelName);
      }
    }
    state.policyDirty = true;
    renderPolicy(true);
  }

  function toggleStringArrayInDraft(key, itemId, checked) {
    if (!state.policyDraft) return;
    const list = Array.isArray(state.policyDraft[key]) ? [...state.policyDraft[key]] : [];
    if (checked) {
      if (!list.includes(itemId)) list.push(itemId);
    } else {
      const idx = list.indexOf(itemId);
      if (idx !== -1) list.splice(idx, 1);
    }
    state.policyDraft[key] = list;
    state.policyDirty = true;
    renderPolicy(true);
  }

  // =========================================================================
  // Single Delegated Event Binding on #tab-alliance
  // =========================================================================
  function bindEventsOnce() {
    if (state.bound) return;
    const tab = $('tab-alliance');
    if (!tab) return;
    state.bound = true;

    // 1. Delegated click handler via data-action
    tab.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || !tab.contains(btn)) return;
      const action = btn.dataset.action;

      if (action === 'join') {
        handleJoin();
      } else if (action === 'leave') {
        handleLeave();
      } else if (action === 'sync-all') {
        handleSyncAll();
      } else if (action === 'check-attestation') {
        handleCheckAttestation();
      } else if (action === 'start-quick-tunnel') {
        handleStartQuickTunnel();
      } else if (action === 'apply-update') {
        handleApplyUpdate();
      } else if (action === 'save-policy') {
        handleSavePolicy();
      } else if (action === 'reset-policy') {
        state.policyDirty = false;
        state.policyDraft = clonePolicy(state.status?.policy || DEFAULT_POLICY);
        renderPolicy(true);
      } else if (action === 'reset-local-models') {
        if (state.policyDraft) {
          state.policyDraft.allowedLocalModels = [];
          state.policyDraft.excludedLocalModels = [];
          state.policyDirty = true;
          renderPolicy(true);
        }
      } else if (action === 'copy-text') {
        copyToClipboard(btn.dataset.copy || '', btn.dataset.copyMsg || '📋 Đã copy!');
      } else if (action === 'copy-my-url') {
        const myUrl = String(state.status?.publicUrl || '').trim();
        if (!myUrl) {
          toast('⚠️ Chưa có địa chỉ Internet công khai. Hãy bấm "Bật Quick Tunnel Miễn phí" trước.');
        } else {
          copyToClipboard(myUrl, '📋 Đã copy Link Node Liên minh của bạn!');
        }
      } else if (action === 'quick-add-seed') {
        handleAddPeer(btn.dataset.url || '');
      } else if (action === 'remove-peer') {
        handleRemovePeer(btn.dataset.wallet || '', btn.dataset.url || '');
      } else if (action === 'verify-chain') {
        handleVerifyChain();
      } else if (action === 'group-sync') {
        handleSyncGroup(btn.dataset.groupId || '');
      } else if (action === 'group-leave') {
        handleLeaveGroup(btn.dataset.groupId || '', btn.dataset.groupName || '');
      } else if (action === 'group-delete') {
        handleDeleteGroup(btn.dataset.groupId || '');
      } else if (action === 'group-toggle-block') {
        handleToggleBlockGroupMember(btn.dataset.groupId || '', btn.dataset.wallet || '', btn.dataset.blocked === '1');
      } else if (action === 'group-use-dispatch') {
        const sel = $('ally-dispatch-network');
        if (sel) {
          sel.value = btn.dataset.groupId || '';
          renderDispatchDynamic();
          $('ally-sec-dispatch')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } else if (action === 'switch-chain-tab') {
        const nextTab = btn.dataset.tab === 'txs' ? 'txs' : 'blocks';
        if (state.chainTab !== nextTab) {
          state.chainTab = nextTab;
          renderChain();
        }
      } else if (action === 'scroll-to') {
        const target = $(btn.dataset.target || '');
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });

    // 2. Delegated change handler (policy toggles, dispatch mode)
    tab.addEventListener('change', (e) => {
      const target = e.target;
      if (!target) return;

      if (target.id === 'ally-dispatch-mode') {
        updateDispatchModeVisibility();
        return;
      }
      if (target.id === 'ally-dispatch-network') {
        renderDispatchDynamic();
        return;
      }

      if (target.dataset.policyField && state.policyDraft) {
        const field = target.dataset.policyField;
        state.policyDraft[field] = Boolean(target.checked);
        if (field === 'blockAllPaidResources' && target.checked) {
          state.policyDraft.allowPaidApis = false;
          state.policyDraft.allowPaidClis = false;
        }
        state.policyDirty = true;
        renderPolicy(true);
        return;
      }

      if (target.dataset.policyModel != null && state.policyDraft) {
        toggleLocalModelInDraft(target.dataset.policyModel, Boolean(target.checked));
        return;
      }

      if (target.dataset.policyCli != null && state.policyDraft) {
        toggleStringArrayInDraft('allowedCliEngines', target.dataset.policyCli, Boolean(target.checked));
        return;
      }

      if (target.dataset.policyApi != null && state.policyDraft) {
        toggleStringArrayInDraft('allowedApiProviderIds', target.dataset.policyApi, Boolean(target.checked));
        return;
      }
    });

    // 3. Delegated input handler for numeric policy fields (mutates draft in-place without re-render)
    tab.addEventListener('input', (e) => {
      const target = e.target;
      if (!target || !target.dataset.policyNum || !state.policyDraft) return;
      const field = target.dataset.policyNum;
      const val = Number(target.value);
      if (Number.isFinite(val)) {
        state.policyDraft[field] = val;
      }
      if (!state.policyDirty) {
        state.policyDirty = true;
        const headBadges = $('ally-policy-head-badges');
        if (headBadges && !headBadges.querySelector('[data-dirty-badge]')) {
          const span = document.createElement('span');
          span.className = 'pill pill-busy';
          span.dataset.dirtyBadge = '1';
          span.textContent = '● Chưa lưu';
          headBadges.appendChild(span);
        }
      }
    });

    // 4. Delegated submit handler for persistent forms
    tab.addEventListener('submit', (e) => {
      const form = e.target;
      if (!form) return;
      if (form.id === 'ally-dispatch-form') {
        e.preventDefault();
        handleDispatchSubmit();
      } else if (form.id === 'ally-peer-add-form') {
        e.preventDefault();
        handleAddPeer($('ally-peer-url-input')?.value || '');
      } else if (form.id === 'ally-group-create-form') {
        e.preventDefault();
        handleCreateGroup();
      } else if (form.id === 'ally-group-join-form') {
        e.preventDefault();
        handleJoinGroup();
      } else if (form.id === 'ally-defaults-form') {
        e.preventDefault();
        handleSaveDefaults();
      }
    });

    // 5. Track open/closed state of job response <details> across refreshes
    tab.addEventListener('toggle', (e) => {
      const details = e.target;
      if (!details || !details.dataset || !details.dataset.jobDetails) return;
      const jobId = details.dataset.jobDetails;
      if (details.open) state.expandedJobIds.add(jobId);
      else state.expandedJobIds.delete(jobId);
    }, true);
  }

  // =========================================================================
  // Public Lifecycle Hooks (called by app.js)
  // =========================================================================
  window.onAllianceTabShown = function () {
    bindEventsOnce();
    ensureShell();
    state.visible = true;
    renderAll(false);
    refreshStatus({ silent: false, withChain: true }).finally(() => {
      scheduleNextPoll();
    });
  };

  window.onAllianceTabHidden = function () {
    state.visible = false;
    stopPolling();
  };

  window.onAllianceMeshUpdated = function (nodes) {
    if (Array.isArray(nodes)) {
      state.meshNodes = nodes;
    }
  };

  window.AllianceUI = {
    refresh: () => refreshStatus({ silent: false, withChain: true }),
    getState: () => state
  };

  // Auto-initialize if #tab-alliance is already active on load (e.g. ?tab=tab-alliance)
  function bootIfActive() {
    bindEventsOnce();
    if (isTabVisible()) {
      window.onAllianceTabShown();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootIfActive);
  } else {
    bootIfActive();
  }
})();

(function initAllianceMarketplacePanel() {
  const panel = document.getElementById('alliance-marketplace-panel');
  if (!panel) return;

  const els = {
    openCount: document.getElementById('mkt-open-count'),
    settledCount: document.getElementById('mkt-settled-count'),
    volUsdc: document.getElementById('mkt-volume-usdc'),
    healthPill: document.getElementById('mkt-health-pill'),
    statusMsg: document.getElementById('mkt-status-msg'),
    listingsBody: document.getElementById('mkt-listings-body'),
    escrowsBody: document.getElementById('mkt-escrows-body'),
    form: document.getElementById('mkt-create-form'),
    btnQuote: document.getElementById('btn-mkt-x402-quote'),
    btnRefresh: document.getElementById('btn-mkt-refresh'),
    stlViewer: document.getElementById('mkt-settlement-viewer'),
    stlCount: document.getElementById('stl-batches-count'),
    stlWallet: document.getElementById('stl-wallet-input'),
    stlWalletBtn: document.getElementById('btn-stl-wallet-summary'),
    stlBatchFromEscrowsBtn: document.getElementById('btn-stl-create-from-escrows'),
    exportCsvLink: document.getElementById('lnk-mkt-export-csv'),
    stlRefresh: document.getElementById('btn-stl-refresh'),
    stlBody: document.getElementById('stl-batches-body'),
    stlProofOut: document.getElementById('stl-proof-output'),
    filterQ: document.getElementById('mkt-filter-q'),
    filterCat: document.getElementById('mkt-filter-category'),
    filterRail: document.getElementById('mkt-filter-rail'),
    filterStatus: document.getElementById('mkt-filter-status')
  };

  let cachedListings = [];

  function renderFilteredListings() {
    if (!els.listingsBody) return;
    const q = String(els.filterQ?.value || '').trim().toLowerCase();
    const cat = String(els.filterCat?.value || '').trim().toLowerCase();
    const rail = String(els.filterRail?.value || '').trim().toLowerCase();
    const st = String(els.filterStatus?.value || '').trim().toLowerCase();

    const filtered = cachedListings.filter((l) => {
      if (cat && l.category !== cat) return false;
      if (rail && l.rail !== rail) return false;
      if (st && l.status !== st) return false;
      if (q) {
        const hay = `${l.title || ''} ${l.sellerWallet || ''} ${l.id || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    els.listingsBody.innerHTML = filtered.length === 0
      ? '<div class="mkt-empty">Không có lệnh nào khớp bộ lọc.</div>'
      : filtered.map((l) => `
        <div class="mkt-row">
          <div class="mkt-row-main">
            <strong>${escHtml(l.title)}</strong>
            <span>${escHtml(l.category.toUpperCase())} • ${escHtml(l.side.toUpperCase())} • ${escHtml(l.amountTla)} TLA • ${escHtml(l.priceUsdc)} USDC • ${escHtml(l.rail)}</span>
          </div>
          <div class="mkt-row-actions">
            <span class="mkt-pill">${escHtml(l.status)}</span>
            ${l.status === 'open' ? `<button type="button" class="btn btn-xs btn-primary" data-mkt-match="${escHtml(l.id)}">Khớp lệnh (Escrow)</button>` : ''}
          </div>
        </div>`).join('');
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setMsg(text) {
    if (els.statusMsg) els.statusMsg.textContent = String(text || '');
  }

  async function refreshMarketplace() {
    try {
      const [res, healthRes] = await Promise.all([
        fetch('/api/marketplace/status', { cache: 'no-store' }),
        fetch('/api/economy/health', { cache: 'no-store' }).catch(() => null)
      ]);
      if (els.healthPill && healthRes) {
        const h = await healthRes.json().catch(() => null);
        if (h && typeof h === 'object') {
          const isHealthy = Boolean(h.ok && h.status === 'healthy');
          const anchorH = Number(h.checks?.settlementBridge?.anchorHeight || 0);
          els.healthPill.classList.toggle('is-healthy', isHealthy);
          els.healthPill.classList.toggle('is-degraded', !isHealthy);
          els.healthPill.textContent = isHealthy
            ? `🟢 Healthy${anchorH > 0 ? ` • Anchor #${anchorH}` : ''}`
            : '🟡 Degraded';
        }
      }
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data || !data.ok) return;
      if (els.openCount) els.openCount.textContent = String(data.openListings ?? 0);
      if (els.settledCount) els.settledCount.textContent = String(data.settledTrades ?? 0);
      if (els.volUsdc) els.volUsdc.textContent = String(data.totalVolumeUsdc ?? 0);

      if (els.listingsBody) {
        cachedListings = Array.isArray(data.listings) ? data.listings : [];
        renderFilteredListings();
      }

      if (els.escrowsBody) {
        const escrows = Array.isArray(data.escrows) ? data.escrows : [];
        els.escrowsBody.innerHTML = escrows.length === 0
          ? '<div class="mkt-empty">Chưa có giao dịch Escrow nào.</div>'
          : escrows.map((e) => `
            <div class="mkt-row">
              <div class="mkt-row-main">
                <strong>${escHtml(e.id)}</strong>
                <span>${escHtml(e.amountTla)} TLA • ${escHtml(e.priceUsdc)} USDC (phí ${escHtml(e.feeUsdc)} USDC) • ${escHtml(e.rail)}</span>
              </div>
              <div class="mkt-row-actions">
                <span class="mkt-pill">${escHtml(e.status)}</span>
                ${e.status === 'locked' ? `
                  <button type="button" class="btn btn-xs btn-primary" data-mkt-settle="${escHtml(e.id)}">Xác thực PoUW &amp; Giải ngân</button>
                  <button type="button" class="btn btn-xs btn-ghost" data-mkt-refund="${escHtml(e.id)}">Hoàn tiền</button>
                ` : ''}
              </div>
            </div>`).join('');
      }
    } catch {
      setMsg('⚠️ Chưa tải được dữ liệu Marketplace P2P.');
    }
  }

  async function refreshSettlementBatches() {
    if (!els.stlBody) return;
    try {
      const res = await fetch('/api/settlement/batches?limit=12', { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data || !data.ok) return;
      const batches = Array.isArray(data.batches) ? data.batches : [];
      if (els.stlCount) els.stlCount.textContent = `${batches.length} batches`;
      els.stlBody.innerHTML = batches.length === 0
        ? '<div class="mkt-empty">Chưa có settlement batch nào.</div>'
        : batches.map((b) => `
          <div class="mkt-row">
            <div class="mkt-row-main">
              <strong>${escHtml(b.id)} • ${escHtml(b.rail)}</strong>
              <span>Root: ${escHtml(String(b.merkleRoot || '').slice(0, 16))}… • Anchor #${escHtml(b.anchor?.height || 0)} • ${escHtml(b.claimedCount)}/${escHtml(b.claimsCount)} claimed • ${escHtml(b.totalUsdc)} USDC</span>
            </div>
            <div class="mkt-row-actions">
              <span class="mkt-pill">${escHtml(b.status)}</span>
              <button type="button" class="btn btn-xs btn-ghost" data-stl-proof="${escHtml(b.id)}">Xem Proof</button>
              <button type="button" class="btn btn-xs btn-primary" data-stl-claim="${escHtml(b.id)}">Xác minh (Dry-Run)</button>
            </div>
          </div>`).join('');
    } catch {
      setMsg('⚠️ Chưa tải được danh sách settlement batch.');
    }
  }

  els.stlRefresh?.addEventListener('click', () => refreshSettlementBatches());
  els.exportCsvLink?.addEventListener('click', () => {
    const w = els.stlWallet?.value?.trim() || '';
    const base = '/api/marketplace/escrows/export.csv?status=settled';
    els.exportCsvLink.setAttribute('href', w ? `${base}&wallet=${encodeURIComponent(w)}` : base);
  });

  els.stlWalletBtn?.addEventListener('click', async () => {
    const wallet = els.stlWallet?.value?.trim() || '';
    if (!wallet) {
      setMsg('⚠️ Nhập địa chỉ ví vào ô tra cứu trước.');
      els.stlWallet?.focus();
      return;
    }
    try {
      const res = await fetch(`/api/marketplace/wallet?address=${encodeURIComponent(wallet)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (els.stlProofOut) {
        els.stlProofOut.classList.remove('hidden');
        els.stlProofOut.textContent = JSON.stringify(data, null, 2);
      }
      setMsg(`💰 Ví ${wallet}: ${data.settledTrades} lệnh settled • ${data.earnedTla} TLA • ${data.earnedUsdc} USDC.`);
    } catch (err) {
      setMsg(`❌ ${err?.message || 'Lỗi tra cứu doanh thu ví'}`);
    }
  });

  els.stlBatchFromEscrowsBtn?.addEventListener('click', async () => {
    const rail = document.getElementById('mkt-rail')?.value || 'base-sepolia';
    els.stlBatchFromEscrowsBtn.disabled = true;
    try {
      const res = await fetch('/api/settlement/batches/from-escrows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rail })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (els.stlProofOut) {
        els.stlProofOut.classList.remove('hidden');
        els.stlProofOut.textContent = JSON.stringify({ batchId: data.batch.id, merkleRoot: data.batch.merkleRoot, batchedEscrowsCount: data.batchedEscrowsCount }, null, 2);
      }
      setMsg(`📦 Đã xuất batch ${data.batch.id} từ ${data.batchedEscrowsCount} escrow (dry-run).`);
      refreshSettlementBatches();
    } catch (err) {
      setMsg(`❌ ${err?.message || 'Không xuất được batch từ escrow'}`);
    } finally {
      els.stlBatchFromEscrowsBtn.disabled = false;
    }
  });
  els.filterQ?.addEventListener('input', () => renderFilteredListings());
  els.filterCat?.addEventListener('change', () => renderFilteredListings());
  els.filterRail?.addEventListener('change', () => renderFilteredListings());
  els.filterStatus?.addEventListener('change', () => renderFilteredListings());
  els.stlViewer?.addEventListener('toggle', (ev) => {
    if (ev.target?.open) refreshSettlementBatches();
  });

  els.btnRefresh?.addEventListener('click', () => {
    refreshMarketplace();
    if (els.stlViewer?.open) refreshSettlementBatches();
  });

  els.btnQuote?.addEventListener('click', async () => {
    const rail = document.getElementById('mkt-rail')?.value || 'base-sepolia';
    const tlaEl = document.getElementById('mkt-amount-tla');
    const usdcEl = document.getElementById('mkt-price-usdc');
    els.btnQuote.disabled = true;
    try {
      const res = await fetch('/api/economy/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rail,
          deliverableType: 'code',
          hardwareTier: 'consumer_gpu',
          complexityScore: 60
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.quote) throw new Error(data?.error || `HTTP ${res.status}`);
      if (tlaEl) tlaEl.value = String(data.quote.tlaAmount);
      if (usdcEl) usdcEl.value = String(data.quote.usdcAmount);
      const nonce = data.challenge?.nonce ? ` • nonce ${data.challenge.nonce}` : '';
      setMsg(`⚡ Báo giá x402: ${data.quote.tlaAmount} TLA ≈ ${data.quote.usdcAmount} USDC (phí 1% → TLA1_TREASURY)${nonce}.`);
    } catch (err) {
      setMsg(`❌ ${err?.message || 'Không lấy được báo giá x402'}`);
    } finally {
      els.btnQuote.disabled = false;
    }
  });

  els.form?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const payload = {
      category: document.getElementById('mkt-category')?.value || 'compute',
      side: document.getElementById('mkt-side')?.value || 'sell',
      rail: document.getElementById('mkt-rail')?.value || 'base-sepolia',
      sellerWallet: document.getElementById('mkt-wallet')?.value?.trim() || '',
      amountTla: Number(document.getElementById('mkt-amount-tla')?.value || 0),
      priceUsdc: Number(document.getElementById('mkt-price-usdc')?.value || 0),
      title: document.getElementById('mkt-title')?.value?.trim() || ''
    };
    try {
      const res = await fetch('/api/marketplace/listings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setMsg(`✅ Đã đăng lệnh ${data.listing.id} (${data.listing.priceUsdc} USDC • Non-Custodial).`);
      refreshMarketplace();
    } catch (err) {
      setMsg(`❌ ${err?.message || 'Lỗi đăng lệnh'}`);
    }
  });

  panel.addEventListener('click', async (ev) => {
    const matchBtn = ev.target.closest?.('[data-mkt-match]');
    const settleBtn = ev.target.closest?.('[data-mkt-settle]');
    const refundBtn = ev.target.closest?.('[data-mkt-refund]');
    const proofBtn = ev.target.closest?.('[data-stl-proof]');
    const claimBtn = ev.target.closest?.('[data-stl-claim]');
    try {
      if (proofBtn) {
        const batchId = proofBtn.getAttribute('data-stl-proof');
        const wallet = els.stlWallet?.value?.trim() || window.prompt('Nhập địa chỉ ví cần xem Merkle Proof:', '') || '';
        if (!wallet) return;
        if (els.stlWallet) els.stlWallet.value = wallet.trim();
        const res = await fetch(`/api/settlement/proof?batchId=${encodeURIComponent(batchId)}&wallet=${encodeURIComponent(wallet.trim())}`, { cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (els.stlProofOut) {
          els.stlProofOut.classList.remove('hidden');
          els.stlProofOut.textContent = JSON.stringify(data, null, 2);
        }
        setMsg(`🌳 Đã tải Merkle Proof cho ví ${wallet.trim()} (batch ${batchId}).`);
      } else if (claimBtn) {
        const batchId = claimBtn.getAttribute('data-stl-claim');
        const wallet = els.stlWallet?.value?.trim() || window.prompt('Nhập địa chỉ ví cần xác minh Claim (Dry-Run):', '') || '';
        if (!wallet) return;
        if (els.stlWallet) els.stlWallet.value = wallet.trim();
        const res = await fetch('/api/settlement/claim/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ batchId, walletAddress: wallet.trim() })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (els.stlProofOut) {
          els.stlProofOut.classList.remove('hidden');
          els.stlProofOut.textContent = JSON.stringify(data, null, 2);
        }
        setMsg(`✅ Đã xác minh claim (dry-run) cho ${wallet.trim()}!`);
        refreshSettlementBatches();
        refreshMarketplace();
      } else if (matchBtn) {
        const listingId = matchBtn.getAttribute('data-mkt-match');
        const buyerWallet = window.prompt('Nhập địa chỉ ví người mua (tự quản, khác ví bán):', '');
        if (!buyerWallet) return;
        const res = await fetch('/api/marketplace/escrow/match', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ listingId, buyerWallet: buyerWallet.trim() })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setMsg(`🔒 Đã khóa Escrow ${data.escrow.id} (testnet dry-run).`);
        refreshMarketplace();
      } else if (settleBtn) {
        const escrowId = settleBtn.getAttribute('data-mkt-settle');
        const pouwOutputHash = window.prompt('Nhập hash bằng chứng PoUW (SHA-256 >= 8 ký tự):', '');
        if (!pouwOutputHash) return;
        const res = await fetch('/api/marketplace/escrow/settle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ escrowId, pouwOutputHash: pouwOutputHash.trim() })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setMsg(`✅ Đã giải ngân Escrow ${data.escrow.id} (phí 1% → TLA1_TREASURY).`);
        refreshMarketplace();
      } else if (refundBtn) {
        const escrowId = refundBtn.getAttribute('data-mkt-refund');
        const res = await fetch('/api/marketplace/escrow/refund', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ escrowId, reason: 'Hoàn tiền thủ công trên /alliance' })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setMsg(`↩ Đã hoàn tiền Escrow ${data.escrow.id} và mở lại lệnh.`);
        refreshMarketplace();
      }
    } catch (err) {
      setMsg(`❌ ${err?.message || 'Lỗi thao tác Escrow'}`);
    }
  });

  const origShown = window.onAllianceTabShown;
  window.onAllianceTabShown = function () {
    if (typeof origShown === 'function') origShown();
    refreshMarketplace();
  };
  if (document.getElementById('tab-alliance') && !document.getElementById('tab-alliance').classList.contains('hidden')) {
    refreshMarketplace();
  }
  if (window.location.hash === '#alliance-marketplace-panel') {
    setTimeout(() => {
      try { panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch {}
    }, 250);
  }
})();
