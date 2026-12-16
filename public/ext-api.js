(function () {
  'use strict';

  const CLIENT_TYPES = {
    openai: { label: 'OpenAI /v1 (Chung)', badge: '🌐 OpenAI /v1', defaultTab: 'openaiGeneric' },
    nod_ai: { label: 'NOD AI (Đa máy)', badge: '🚀 NOD AI', defaultTab: 'nodAi' },
    hermes: { label: 'Hermes Agent', badge: '🐢 Hermes Agent', defaultTab: 'hermesYaml' },
    custom: { label: 'Ứng dụng khác', badge: '⚙️ Custom App', defaultTab: 'openaiGeneric' }
  };

  function getClientTypeMeta(raw) {
    const key = String(raw || '').trim().toLowerCase();
    return CLIENT_TYPES[key] || CLIENT_TYPES.openai;
  }

  function defaultTabForClientType(raw) {
    return getClientTypeMeta(raw).defaultTab || 'openaiGeneric';
  }

  const state = {
    loading: false,
    cluster: null,
    scopeFilter: 'all', // all | swarm | machine
    formScope: 'swarm', // machine | swarm
    formClientType: 'openai',
    formRoutingMode: 'auto', // auto | round-robin | orchestrate
    selectedMachineId: '',
    editingKeyId: '',
    activeReveal: null, // { secret, key, snippets, activeTab }
    sessionSecrets: new Map(), // keyId -> secret
    loadedOnce: false
  };

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  async function copyText(text, label = 'Nội dung') {
    const clean = String(text || '');
    if (!clean) return false;
    const ok = window.tunlinkCopyText
      ? await window.tunlinkCopyText(clean)
      : false;
    if (ok) {
      toast(`📋 Đã copy ${label}!`);
      return true;
    }
    window.prompt(`Copy ${label}:`, clean);
    return false;
  }

  function formatQuickKeyName(scopeType, nodeName = '') {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = String(now.getFullYear());
    const hh = String(now.getHours()).padStart(2, '0');
    const min = String(now.getMinutes()).padStart(2, '0');
    const dateDisplay = `${dd}/${mm}/${yyyy}`;
    const timeDisplay = `${hh}:${min}`;
    const todayLocalKey = `${yyyy}-${mm}-${dd}`;

    const keys = Array.isArray(state.cluster?.keys) ? state.cluster.keys : [];
    let sameDayCount = 0;
    let maxSeqToday = 0;
    const seqRe = new RegExp(`${dd}/${mm}/${yyyy}\\s+\\d{2}:\\d{2}\\s+\\(#(\\d+)\\)`);
    for (const k of keys) {
      if (!k) continue;
      if (k.createdAt) {
        const kd = new Date(k.createdAt);
        if (!Number.isNaN(kd.getTime())) {
          const kKey = `${kd.getFullYear()}-${String(kd.getMonth() + 1).padStart(2, '0')}-${String(kd.getDate()).padStart(2, '0')}`;
          if (kKey === todayLocalKey) sameDayCount += 1;
        }
      }
      const m = String(k.name || '').match(seqRe);
      if (m) {
        const n = Number(m[1]) || 0;
        if (n > maxSeqToday) maxSeqToday = n;
      }
    }
    const seq = Math.max(sameDayCount, maxSeqToday) + 1;
    if (scopeType === 'swarm') {
      return `API Key Swarm ${dateDisplay} ${timeDisplay} (#${seq})`;
    }
    const cleanNode = String(nodeName || '').trim();
    return `API Key ${cleanNode ? `${cleanNode} ` : ''}${dateDisplay} ${timeDisplay} (#${seq})`;
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function loadCluster() {
    if (state.loading) return;
    state.loading = true;
    try {
      const data = await apiJson('/api/ext-api/cluster');
      state.cluster = data;
      state.loadedOnce = true;
      if (!state.selectedMachineId && data.hubNodeId) {
        state.selectedMachineId = data.hubNodeId;
      }
      render();
    } catch (err) {
      const root = document.getElementById('extapi-root');
      if (root && !state.cluster) {
        root.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">⚠️ Không tải được External API Gateway: ${esc(err.message)}</p>`;
      }
    } finally {
      state.loading = false;
    }
  }

  function renderEndpoints(cluster) {
    const eps = cluster?.endpoints || {};
    const machines = Array.isArray(eps.machines) ? eps.machines : [];

    const swarmCard = `
      <div class="extapi-endpoint-card is-swarm">
        <div class="extapi-ep-top">
          <span class="extapi-ep-title">🐝 Toàn Swarm Gateway (OpenAI /v1 • Đa máy)</span>
          <span class="pill pill-ok">${machines.filter((m) => m.online).length}/${machines.length} máy online</span>
          ${Number(eps.totalSwarmVramGb || 0) > 0 ? `<span class="pill">🎮 Gộp GPU Swarm: ${Number(eps.totalSwarmVramGb)} GB VRAM</span>` : ''}
        </div>
        <div class="extapi-url-row">
          <code class="extapi-url-code" title="${esc(eps.swarmV1Url || '')}">${esc(eps.swarmV1Url || '')}</code>
          <button type="button" class="btn btn-xs btn-secondary" data-extapi-copy="${esc(eps.swarmV1Url || '')}" data-extapi-copy-label="Swarm Base URL">📋</button>
          <button type="button" class="btn btn-xs btn-primary" id="btn-extapi-quick-nodai">⚡ Tạo nhanh Key</button>
          <button type="button" class="btn btn-xs btn-accent" data-extapi-preset-scope="swarm">🔑 Tùy chỉnh Key</button>
        </div>
        <div class="extapi-ep-meta">
          <span>Model gợi ý: <code>swarm/auto</code>, <code>swarm/fast</code>, <code>swarm/coding</code></span>
          ${eps.lanV1Url && eps.lanV1Url !== eps.swarmV1Url ? `<span>LAN: <code>${esc(eps.lanV1Url)}</code></span>` : ''}
        </div>
      </div>`;

    const machineCards = machines.map((m) => {
      const ms = cluster?.machineStates?.[m.nodeId];
      const epUrl = m.preferredV1Url || m.hubSlotV1Url || m.directV1Url || eps.swarmV1Url || '';
      const keysCnt = ms?.keysCount ?? (cluster?.keys || []).filter((k) => k.scopeType === 'machine' && k.targetNodeId === m.nodeId).length;
      const modelHint = m.models?.[0] || 'auto';
      return `
        <div class="extapi-endpoint-card">
          <div class="extapi-ep-top">
            <span class="extapi-ep-title">${m.isSelf ? '🖥️' : '💻'} ${esc(m.nodeName)} ${m.slot ? `<span class="node-slot-tag">/${m.slot}</span>` : ''}</span>
            <span class="pill ${m.online ? 'pill-ok' : 'pill-off'}">${m.online ? 'Online' : 'Offline'} • ${keysCnt} key</span>
          </div>
          <div class="extapi-url-row">
            <code class="extapi-url-code" title="${esc(epUrl)}">${esc(epUrl)}</code>
            <button type="button" class="btn btn-xs btn-ghost" data-extapi-copy="${esc(epUrl)}" data-extapi-copy-label="URL ${esc(m.nodeName)}">📋</button>
            <button type="button" class="btn btn-xs btn-primary" data-extapi-quick-machine="${esc(m.nodeId)}">⚡ Tạo nhanh</button>
            <button type="button" class="btn btn-xs btn-secondary" data-extapi-preset-machine="${esc(m.nodeId)}">🔑 Cấp Key</button>
          </div>
          <div class="extapi-ep-meta">
            <span>${esc(m.gpu || 'CPU')}${m.vramGb ? ` (${m.vramGb}GB)` : ''}</span>
            <span>${m.modelsCount || 0} model${m.models?.[0] ? ` • vd: <code>${esc(modelHint)}</code>` : ''}</span>
            ${m.directV1Url && m.directV1Url !== epUrl ? `<span>LAN: <code>${esc(m.directV1Url)}</code></span>` : ''}
          </div>
        </div>`;
    }).join('');

    return `<div class="extapi-endpoints-grid">${swarmCard}${machineCards}</div>`;
  }

  function renderRevealBanner() {
    const rev = state.activeReveal;
    if (!rev) return '';
    const snips = rev.snippets || {};
    const tab = rev.activeTab || defaultTabForClientType(rev.key?.clientType);
    const tabLabels = [
      ['openaiGeneric', '🌐 OpenAI /v1 (Chung)'],
      ['curl', '⚡ cURL'],
      ['python', '🐍 Python SDK'],
      ['nodejs', '🟢 Node.js'],
      ['nodAi', '🚀 NOD AI'],
      ['hermesYaml', '🐢 Hermes Agent']
    ];
    const codeText = snips[tab] || snips.openaiGeneric || snips.nodAi || '';
    const keyId = rev.key?.id || '';
    const ownerNodeId = rev.key?.ownerNodeId || '';
    const clientBadge = getClientTypeMeta(rev.key?.clientType).badge;

    const secretBlock = rev.secret
      ? `
        <div class="extapi-secret-row">
          <input type="text" readonly id="extapi-secret-input" class="extapi-secret-code" value="${esc(rev.secret)}" aria-label="API Key Secret" />
          <button type="button" class="btn btn-xs btn-accent" data-extapi-copy-active-secret="1">📋 Copy API Key</button>
        </div>`
      : `
        <div class="extapi-secret-row">
          <span class="muted small-text" style="flex:1;">⚠️ Key cũ này tạo trước bản nâng cấp nên chỉ lưu mã băm <code>SHA-256</code> (không khôi phục lại chuỗi gốc được). Bấm <strong>🔄 Đổi Key ngay</strong> để cấp chuỗi mới có thể copy bất cứ lúc nào.</span>
          ${keyId ? `<button type="button" class="btn btn-xs btn-warn-xs" data-extapi-rotate="${esc(keyId)}" data-extapi-owner="${esc(ownerNodeId)}">🔄 Đổi Key ngay</button>` : ''}
        </div>`;

    return `
      <div class="extapi-reveal-box" id="extapi-reveal-box">
        <div class="extapi-reveal-head">
          <div>
            <strong>🔑 ${esc(rev.key?.name || 'API Key')} <span class="pill pill-blue" style="margin-left:4px;">${esc(clientBadge)}</span></strong>
            <div class="muted small-text">${rev.secret ? '🔒 Khóa gốc được mã hóa AES-256-GCM tại máy chủ cấp key — bạn có thể bấm Copy Key hoặc </> Code bất cứ lúc nào.' : 'Bạn có thể xem cấu hình mẫu hoặc đổi sang khóa bí mật mới bên dưới.'}</div>
          </div>
          <button type="button" class="btn btn-xs btn-ghost" id="btn-extapi-close-reveal">✖ Ẩn</button>
        </div>
        ${secretBlock}
        <div class="extapi-snip-tabs">
          ${tabLabels.map(([id, lbl]) => `
            <button type="button" class="extapi-snip-tab ${tab === id ? 'active' : ''}" data-extapi-sniptab="${id}">${lbl}</button>
          `).join('')}
        </div>
        <pre class="extapi-snip-pre">${esc(codeText)}</pre>
        <div class="btn-group">
          <button type="button" class="btn btn-xs btn-primary" data-extapi-copy-active-snippet="1">📋 Copy đoạn cấu hình này</button>
        </div>
      </div>`;
  }

  function renderCreateForm(cluster) {
    const machines = cluster?.endpoints?.machines || [];
    const isSwarm = state.formScope === 'swarm';
    const selectedMachine = machines.find((m) => m.nodeId === state.selectedMachineId) || machines[0];
    const machineOpts = machines.map((m) => `
      <option value="${esc(m.nodeId)}" ${m.nodeId === (selectedMachine?.nodeId || '') ? 'selected' : ''}>
        ${m.isSelf ? '🖥️' : '💻'} ${esc(m.nodeName)} ${m.slot ? `(/${m.slot})` : ''} ${m.online ? '🟢' : '⚪'}
      </option>`).join('');

    const clientOpts = Object.entries(CLIENT_TYPES).map(([val, meta]) => `
      <option value="${val}" ${val === state.formClientType ? 'selected' : ''}>${esc(meta.badge)}</option>`).join('');

    const sampleName = formatQuickKeyName(isSwarm ? 'swarm' : 'machine', selectedMachine?.nodeName || '');

    return `
      <form id="extapi-create-form" class="extapi-form-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong>➕ Cấp API Key Mới (Chuẩn OpenAI /v1)</strong>
          <div class="extapi-scope-tabs" role="group" aria-label="Phạm vi cấp API">
            <button type="button" class="extapi-scope-btn ${!isSwarm ? 'active' : ''}" data-extapi-form-scope="machine">🖥️ Cấp cho Từng Máy</button>
            <button type="button" class="extapi-scope-btn ${isSwarm ? 'active' : ''}" data-extapi-form-scope="swarm">🐝 Cấp cho Toàn Swarm</button>
          </div>
        </div>

        <div class="form-row">
          <label>
            <span>Tên gợi nhớ (bỏ trống = tự đặt ngày giờ &amp; thứ tự)</span>
            <input id="extapi-f-name" type="text" placeholder="Để trống = ${esc(sampleName)}" />
          </label>
          <label>
            <span>Mục đích / Ứng dụng dùng Key</span>
            <select id="extapi-f-client">${clientOpts}</select>
          </label>
          ${!isSwarm ? `
            <label>
              <span>Máy cấp API (Endpoint riêng)</span>
              <select id="extapi-f-node">${machineOpts}</select>
            </label>` : `
            <label>
              <span>Chế độ định tuyến Swarm</span>
              <select id="extapi-f-routing">
                <option value="auto" ${state.formRoutingMode === 'auto' ? 'selected' : ''}>⚖️ Tự động chọn máy mạnh / rảnh nhất (Load Balance)</option>
                <option value="round-robin" ${state.formRoutingMode === 'round-robin' ? 'selected' : ''}>🔄 Luân phiên đều giữa các máy (Round-Robin)</option>
                <option value="orchestrate" ${state.formRoutingMode === 'orchestrate' ? 'selected' : ''}>🧠 Đa máy song song &amp; Mở rộng Ngữ cảnh (Map-Reduce)</option>
              </select>
            </label>`}
        </div>

        <div class="form-row">
          <label>
            <span>Giới hạn RPM (lượt/phút)</span>
            <input id="extapi-f-rpm" type="number" min="0" max="6000" value="${Number(cluster?.settings?.defaultRpm ?? 60)}" />
          </label>
          <label>
            <span>Hạn mức ngày (0 = không giới hạn)</span>
            <input id="extapi-f-daily" type="number" min="0" max="1000000" value="${Number(cluster?.settings?.defaultDailyReq ?? 1000)}" />
          </label>
          <label>
            <span>Giới hạn Model được phép gọi (tùy chọn, dấu phẩy)</span>
            <input id="extapi-f-models" type="text" placeholder="Để trống = tất cả model (vd: swarm/auto, qwen4*)" />
          </label>
          <label>
            <span>Hết hạn sau (ngày, 0 = vĩnh viễn)</span>
            <input id="extapi-f-expdays" type="number" min="0" max="3650" value="0" />
          </label>
        </div>

        <div class="extapi-perm-grid">
          <label class="extapi-perm-item">
            <input type="checkbox" id="extapi-f-local" checked />
            <div>
              <strong>🧠 Cho phép Local AI (Ollama / GPU)</strong>
              <span class="extapi-perm-desc">0 tốn tiền API ngoài, hỗ trợ Streaming + Tool Calling chuẩn OpenAI.</span>
            </div>
          </label>
          <label class="extapi-perm-item">
            <input type="checkbox" id="extapi-f-apipool" />
            <div>
              <strong>☁️ Cho phép Kho API Pool</strong>
              <span class="extapi-perm-desc">Dùng dự phòng/xoay vòng khi gọi <code>api/auto</code> hoặc model cloud.</span>
            </div>
          </label>
          <label class="extapi-perm-item">
            <input type="checkbox" id="extapi-f-clipool" />
            <div>
              <strong>⚡ Cho phép CLI Pool (Sandbox)</strong>
              <span class="extapi-perm-desc">Chạy qua CLI đã đăng nhập trong thư mục rỗng an toàn (<code>cli/auto</code>).</span>
            </div>
          </label>
          <label class="extapi-perm-item">
            <input type="checkbox" id="extapi-f-orchestrate" ${isSwarm ? 'checked' : ''} />
            <div>
              <strong>🐝 Điều phối Đa máy (/v1/swarm/tasks)</strong>
              <span class="extapi-perm-desc">Cho phép gọi <code>swarm/orchestrate</code> &amp; giao task đa máy.</span>
            </div>
          </label>
        </div>

        <div class="form-footer">
          <span class="muted small-text">🔒 Xác thực bằng SHA-256 + lưu bản sao mã hóa AES-256-GCM cục bộ để bạn copy lại dễ dàng, tách biệt hoàn toàn với quyền quản trị.</span>
          <button type="submit" class="btn btn-primary">🔑 Tạo API Key</button>
        </div>
      </form>`;
  }

  const ENGINE_LABELS = {
    '': '⚙️ Tự động (mọi engine)',
    ollama: '🦙 Ollama',
    magnitude: '🧲 Magnitude',
    strata: '⚡ Strata',
    basalt: '🪨 Basalt'
  };

  function machineHasEngine(m, engine) {
    if (!engine) return true;
    if (engine === 'ollama') return (m.models || []).length > 0;
    if (engine === 'magnitude') return Array.isArray(m.magnitudeModels) && m.magnitudeModels.length > 0;
    return Boolean(m.engines && m.engines[engine]);
  }

  function buildModelOptions(cluster, engine) {
    const out = [];
    const seen = new Set();
    const add = (v, label) => { if (v && !seen.has(v)) { seen.add(v); out.push({ v, label }); } };
    for (const m of cluster?.endpoints?.machines || []) {
      if (!machineHasEngine(m, engine)) continue;
      if (!engine || engine === 'ollama') {
        for (const name of m.models || []) add(name, `${name} · ${m.nodeName}`);
      }
      if (!engine || engine === 'magnitude') {
        for (const name of m.magnitudeModels || []) add(name, `${name} · ${m.nodeName} (Magnitude)`);
      }
    }
    return out;
  }

  // Mỗi phần mềm ngoại vi (Hermes, Cherry Studio, Nod...) có thể ghim engine +
  // model + máy riêng ngay trên thẻ API key của nó.
  function renderTargetSelects(k, cluster) {
    const engine = String(k.enginePreference || '');
    const model = String(k.modelPreference || '');
    const nodeId = String(k.preferredNodeId || '');
    const modelOptions = buildModelOptions(cluster, engine);
    const machineOptions = (cluster?.endpoints?.machines || [])
      .filter((m) => m.online)
      .map((m) => `<option value="${esc(m.nodeId)}" ${nodeId === m.nodeId ? 'selected' : ''}>${esc(m.nodeName)}</option>`)
      .join('');
    const modelOpts = modelOptions
      .map((o) => `<option value="${esc(o.v)}" ${model === o.v ? 'selected' : ''}>${esc(o.label)}</option>`)
      .join('');
    const staleModel = model && !modelOptions.some((o) => o.v === model)
      ? `<option value="${esc(model)}" selected>${esc(model)} (không còn trên máy)</option>`
      : '';
    return `
      <div class="extapi-target-row" data-extapi-target-row="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px;width:100%;">
        <span class="muted small-text">AI cho app này:</span>
        <select class="extapi-target-select" data-extapi-target-engine="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}" title="Chọn engine AI riêng cho phần mềm dùng API key này">
          ${Object.entries(ENGINE_LABELS).map(([val, label]) => `<option value="${val}" ${engine === val ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <select class="extapi-target-select" data-extapi-target-model="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}" title="Model AI riêng cho phần mềm này (Tự động = dùng model app gửi lên)">
          <option value="" ${model === '' ? 'selected' : ''}>Model: Tự động</option>
          ${modelOpts}
          ${staleModel}
        </select>
        <select class="extapi-target-select" data-extapi-target-node="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}" title="Ghim máy chạy cho phần mềm này">
          <option value="" ${nodeId === '' ? 'selected' : ''}>Máy: Tự động</option>
          ${machineOptions}
        </select>
      </div>`;
  }

  function renderKeysList(cluster) {
    const allKeys = Array.isArray(cluster?.keys) ? cluster.keys : [];
    const filtered = allKeys.filter((k) => {
      if (state.scopeFilter === 'swarm') return k.scopeType === 'swarm';
      if (state.scopeFilter === 'machine') return k.scopeType === 'machine';
      return true;
    });

    const listHtml = filtered.length === 0
      ? `<p class="muted small-text">Chưa có External API Key nào${state.scopeFilter !== 'all' ? ' trong bộ lọc này' : ''}. Tạo key ở biểu mẫu phía trên hoặc bấm "⚡ Tạo nhanh Key"!</p>`
      : filtered.map((k) => {
          const isSwarm = k.scopeType === 'swarm';
          const clientMeta = getClientTypeMeta(k.clientType);
          const secretOwner = k.secretOwnerNodeId || k.ownerNodeId || '';
          const isEditing = state.editingKeyId === k.id;
          const perms = [
            k.allowLocalAi !== false ? '🧠 Local AI' : '',
            k.allowApiPool ? '☁️ API Pool' : '',
            k.allowCliPool ? '⚡ CLI' : '',
            k.allowSwarmOrchestrate ? '🐝 Swarm Tasks' : ''
          ].filter(Boolean).join(' • ');
          const reqs = k.stats?.requests || 0;
          const todayReqs = k.stats?.todayRequests || 0;
          const totalTok = (k.stats?.estPromptTokens || 0) + (k.stats?.estCompletionTokens || 0);
          const nameHtml = isEditing
            ? `
              <form class="extapi-rename-form" data-extapi-rename-form="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}">
                <input type="text" class="extapi-rename-input" id="extapi-rename-input-${esc(k.id)}" value="${esc(k.name)}" maxlength="80" aria-label="Tên API Key mới" required />
                <button type="submit" class="btn btn-xs btn-primary" title="Lưu tên mới">💾</button>
                <button type="button" class="btn btn-xs btn-ghost" title="Hủy" data-extapi-cancel-rename="1">✖</button>
              </form>`
            : `
              <span class="extapi-key-name-wrap">
                <strong>${isSwarm ? '🐝' : '🖥️'} ${esc(k.name)}</strong>
                <button type="button" class="btn btn-xs btn-ghost extapi-rename-btn" title="Đổi tên API Key" aria-label="Đổi tên API Key" data-extapi-edit-name="${esc(k.id)}">✏️</button>
              </span>`;
          return `
            <div class="extapi-key-card ${k.enabled === false ? 'is-disabled' : ''}">
              <div class="extapi-key-info">
                <div class="extapi-key-top">
                  ${nameHtml}
                  <span class="pill ${isSwarm ? 'pill-ok' : 'pill-blue'}">${isSwarm ? 'Toàn Swarm' : `Máy: ${esc(k.targetNodeName || k.ownerNodeName)}`}</span>
                  <span class="pill pill-blue">${esc(clientMeta.badge)}</span>
                  ${isSwarm ? `
                    <select class="extapi-routing-select" data-extapi-routing-select="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}" title="Đổi chế độ định tuyến Swarm cho Key này">
                      <option value="auto" ${(!k.routingMode || k.routingMode === 'auto') ? 'selected' : ''}>⚖️ Auto (Mạnh/Rảnh)</option>
                      <option value="round-robin" ${k.routingMode === 'round-robin' ? 'selected' : ''}>🔄 Round-Robin (Chia đều)</option>
                      <option value="orchestrate" ${k.routingMode === 'orchestrate' ? 'selected' : ''}>🧠 Đa máy + Mở rộng Context</option>
                    </select>` : ''}
                  ${renderTargetSelects(k, cluster)}
                  ${k.syncedNodesCount > 1 ? `<span class="pill pill-blue" title="Key đã đồng bộ hash SHA-256 trên ${k.syncedNodesCount} máy">🔄 Đồng bộ ${k.syncedNodesCount} máy</span>` : ''}
                  <span class="pill ${k.enabled === false ? 'pill-off' : 'pill-idle'}">${k.enabled === false ? '⏸ Đang khóa' : '🟢 Hoạt động'}</span>
                  ${k.hostedOn === 'hub-proxy' ? '<span class="pill pill-busy" title="Key được quản lý qua Hub Proxy">Hub Proxy</span>' : ''}
                  <code>${esc(k.keyPrefix)}</code>
                  <button type="button" class="btn btn-xs btn-ghost" title="Copy nhanh API Key" data-extapi-copy-key="${esc(k.id)}" data-extapi-owner="${esc(secretOwner)}">📋</button>
                </div>
                <div class="extapi-key-stats">
                  <span>Quyền: ${esc(perms || 'Chỉ xem')}</span>
                  <span>RPM: ${k.rpmLimit || '∞'}</span>
                  <span>Hôm nay: ${todayReqs}${k.dailyReqLimit ? `/${k.dailyReqLimit}` : ''} lượt</span>
                  <span>Tổng: ${reqs} lượt (~${totalTok} tok)</span>
                  ${k.stats?.lastModel ? `<span>Model cuối: <code>${esc(k.stats.lastModel)}</code></span>` : ''}
                  ${k.stats?.lastError ? (() => {
                    const info = typeof window.formatCompactAiError === 'function'
                      ? window.formatCompactAiError(k.stats.lastError, k.name || k.keyPrefix || 'API Key')
                      : { kind: 'error', short: String(k.stats.lastError).slice(0, 48), full: String(k.stats.lastError) };
                    return `<span class="ap-err-chip is-${esc(info.kind)}" title="${esc(info.full)}">${info.kind === 'quota' ? '⏳' : '⚠️'} ${esc(info.short)}</span>`;
                  })() : ''}
                </div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-xs btn-primary" data-extapi-copy-key="${esc(k.id)}" data-extapi-owner="${esc(secretOwner)}">📋 Copy Key</button>
                <button type="button" class="btn btn-xs btn-accent" data-extapi-snippets="${esc(k.id)}" data-extapi-owner="${esc(secretOwner)}">&lt;/&gt; Code</button>
                <button type="button" class="btn btn-xs btn-secondary" data-extapi-test="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}">🧪 Test</button>
                <button type="button" class="btn btn-xs btn-ghost" data-extapi-toggle="${esc(k.id)}" data-extapi-next="${k.enabled === false ? '1' : '0'}" data-extapi-owner="${esc(k.ownerNodeId || '')}">${k.enabled === false ? '▶ Mở' : '⏸ Khóa'}</button>
                <button type="button" class="btn btn-xs btn-warn-xs" data-extapi-rotate="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}">🔄 Đổi Key</button>
                <button type="button" class="btn btn-danger-xs" data-extapi-delete="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}">Thu hồi</button>
              </div>
            </div>`;
        }).join('');

    return `
      <div class="extapi-keys-toolbar">
        <strong>🔑 Danh sách API Key đã cấp (${filtered.length})</strong>
        <div class="extapi-scope-tabs">
          <button type="button" class="extapi-scope-btn ${state.scopeFilter === 'all' ? 'active' : ''}" data-extapi-filter="all">Tất cả (${allKeys.length})</button>
          <button type="button" class="extapi-scope-btn ${state.scopeFilter === 'machine' ? 'active' : ''}" data-extapi-filter="machine">🖥️ Từng máy</button>
          <button type="button" class="extapi-scope-btn ${state.scopeFilter === 'swarm' ? 'active' : ''}" data-extapi-filter="swarm">🐝 Toàn Swarm</button>
        </div>
      </div>
      <div class="extapi-keys-list">${listHtml}</div>`;
  }

  function renderLogs(cluster) {
    const logs = Array.isArray(cluster?.recentLogs) ? cluster.recentLogs : [];
    if (logs.length === 0) return '';
    return `
      <details class="mt-6">
        <summary class="clickable muted small-text">📜 Nhật ký gọi External API gần đây (${logs.length} lượt)</summary>
        <div class="extapi-logs-list mt-8">
          ${logs.slice(0, 20).map((l) => `
            <div class="extapi-log-row">
              <span>${l.ok ? '✅' : '❌'} <strong>${esc(l.keyName)}</strong> → <code>${esc(l.model || 'auto')}</code>${l.servedBy ? ` @ ${esc(l.servedBy)}` : ''}</span>
              <span class="muted">HTTP ${l.status} • ${l.tokens || 0} tok • ${l.latencyMs || 0}ms • ${new Date(l.at).toLocaleTimeString('vi-VN')}</span>
            </div>`).join('')}
        </div>
      </details>`;
  }

  function render() {
    const root = document.getElementById('extapi-root');
    const pill = document.getElementById('extapi-status-pill');
    const toggleBtn = document.getElementById('btn-extapi-master-toggle');
    if (!root || !state.cluster) return;

    const cluster = state.cluster;
    const enabled = cluster.settings?.enabled !== false;
    const totalKeys = (cluster.keys || []).length;
    const activeKeys = (cluster.keys || []).filter((k) => k.enabled !== false).length;

    if (pill) {
      pill.textContent = enabled ? `🟢 Đang mở • ${activeKeys}/${totalKeys} Key` : '⏸ Gateway Đang Tắt';
      pill.className = `pill ${enabled ? 'pill-ok' : 'pill-off'}`;
    }
    if (toggleBtn) {
      toggleBtn.textContent = enabled ? '⏸ Tạm tắt Gateway' : '▶ Bật Gateway';
      toggleBtn.className = `btn btn-xs ${enabled ? 'btn-warn-xs' : 'btn-accent'}`;
    }

    root.innerHTML = [
      renderEndpoints(cluster),
      renderRevealBanner(),
      renderCreateForm(cluster),
      renderKeysList(cluster),
      renderLogs(cluster)
    ].join('');
  }

  function scrollToReveal() {
    document.getElementById('extapi-reveal-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  const AIPOOL_SUBVIEW_MAP = {
    pool: ['aipool-freellmapi-card', 'aipool-in-providers-card'],
    gateway: ['ext-api-gateway-section'],
    accounts: ['aipool-cli-card'],
    workers: ['aipool-quota-card', 'aipool-worker-card'],
    tools: ['aipool-webai-card', 'aipool-imagegen-card', 'aipool-android-gemini-card', 'aipool-log-card'],
    all: [
      'aipool-freellmapi-card',
      'aipool-in-providers-card',
      'ext-api-gateway-section',
      'aipool-cli-card',
      'aipool-quota-card',
      'aipool-worker-card',
      'aipool-webai-card',
      'aipool-imagegen-card',
      'aipool-android-gemini-card',
      'aipool-log-card'
    ]
  };

  function applyAipoolSubview(view = 'pool') {
    const cleanView = Object.prototype.hasOwnProperty.call(AIPOOL_SUBVIEW_MAP, view) ? view : 'pool';
    document.querySelectorAll('[data-aipool-subview]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-aipool-subview') === cleanView);
    });
    const showIds = new Set(AIPOOL_SUBVIEW_MAP[cleanView]);
    for (const id of AIPOOL_SUBVIEW_MAP.all) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', !showIds.has(id));
    }
    if (window.TunLinkQuickHelp && typeof window.TunLinkQuickHelp.refresh === 'function') {
      window.TunLinkQuickHelp.refresh();
    }
  }

  function bindEvents() {
    document.addEventListener('click', async (e) => {
      const subBtn = e.target.closest('[data-aipool-subview]');
      if (subBtn) {
        applyAipoolSubview(subBtn.getAttribute('data-aipool-subview') || 'all');
        return;
      }

      if (e.target.closest('#btn-extapi-refresh')) {
        await loadCluster();
        toast('🔄 Đã làm mới danh sách External API!');
        return;
      }

      if (e.target.closest('#btn-extapi-master-toggle')) {
        const cur = state.cluster?.settings?.enabled !== false;
        await apiJson('/api/ext-api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: !cur })
        });
        await loadCluster();
        toast(!cur ? '🟢 Đã bật External API Gateway!' : '⏸ Đã tạm tắt External API Gateway.');
        return;
      }

      if (e.target.id === 'extapi-secret-input') {
        e.target.focus();
        e.target.select();
        return;
      }

      if (e.target.closest('[data-extapi-copy-active-secret]')) {
        const secret = state.activeReveal?.secret || '';
        if (!secret) return toast('⚠️ Không có khóa gốc để copy.');
        const copied = await copyText(secret, 'API Key');
        if (!copied) {
          const inp = document.getElementById('extapi-secret-input');
          if (inp) { inp.focus(); inp.select(); }
        }
        return;
      }

      if (e.target.closest('[data-extapi-copy-active-snippet]')) {
        const rev = state.activeReveal;
        if (!rev) return;
        const tab = rev.activeTab || defaultTabForClientType(rev.key?.clientType);
        const codeText = rev.snippets?.[tab] || rev.snippets?.openaiGeneric || '';
        await copyText(codeText, `Cấu hình ${tab}`);
        return;
      }

      const copyBtn = e.target.closest('[data-extapi-copy]');
      if (copyBtn) {
        await copyText(copyBtn.getAttribute('data-extapi-copy'), copyBtn.getAttribute('data-extapi-copy-label') || 'URL');
        return;
      }

      if (e.target.closest('#btn-extapi-quick-nodai')) {
        const quickBtn = e.target.closest('#btn-extapi-quick-nodai');
        if (quickBtn) quickBtn.disabled = true;
        try {
          const autoName = formatQuickKeyName('swarm');
          const out = await apiJson('/api/ext-api/keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scopeType: 'swarm',
              clientType: 'openai',
              name: autoName,
              rpmLimit: 120,
              dailyReqLimit: 0,
              allowLocalAi: true,
              allowApiPool: true,
              allowCliPool: false,
              allowSwarmOrchestrate: true
            })
          });
          if (out.key?.id && out.secret) {
            state.sessionSecrets.set(out.key.id, out.secret);
          }
          state.activeReveal = {
            key: out.key,
            secret: out.secret,
            snippets: out.snippets,
            activeTab: 'openaiGeneric'
          };
          await loadCluster();
          scrollToReveal();
          toast(`✅ Đã tạo nhanh ${out.key?.name || autoName}${out.syncedPeersCount ? ` (đã đồng bộ ${out.syncedPeersCount} máy)` : ''}!`);
        } catch (err) {
          toast(`❌ ${err.message}`);
        } finally {
          if (quickBtn) quickBtn.disabled = false;
        }
        return;
      }

      const quickMachBtn = e.target.closest('[data-extapi-quick-machine]');
      if (quickMachBtn) {
        const nodeId = quickMachBtn.getAttribute('data-extapi-quick-machine') || '';
        const machine = (state.cluster?.endpoints?.machines || []).find((m) => m.nodeId === nodeId);
        quickMachBtn.disabled = true;
        try {
          const autoName = formatQuickKeyName('machine', machine?.nodeName || '');
          const out = await apiJson('/api/ext-api/keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scopeType: 'machine',
              clientType: 'openai',
              targetNodeId: nodeId,
              targetNodeName: machine?.nodeName || '',
              name: autoName,
              rpmLimit: Number(state.cluster?.settings?.defaultRpm ?? 60),
              dailyReqLimit: Number(state.cluster?.settings?.defaultDailyReq ?? 1000),
              allowLocalAi: true,
              allowApiPool: false,
              allowCliPool: false,
              allowSwarmOrchestrate: false
            })
          });
          if (out.key?.id && out.secret) {
            state.sessionSecrets.set(out.key.id, out.secret);
          }
          state.activeReveal = {
            key: out.key,
            secret: out.secret,
            snippets: out.snippets,
            activeTab: 'openaiGeneric'
          };
          await loadCluster();
          scrollToReveal();
          toast(`✅ Đã tạo nhanh ${out.key?.name || autoName}!`);
        } catch (err) {
          toast(`❌ ${err.message}`);
        } finally {
          quickMachBtn.disabled = false;
        }
        return;
      }

      const presetScope = e.target.closest('[data-extapi-preset-scope]');
      if (presetScope) {
        state.formScope = presetScope.getAttribute('data-extapi-preset-scope') === 'swarm' ? 'swarm' : 'machine';
        render();
        document.getElementById('extapi-f-name')?.focus();
        return;
      }

      const presetMach = e.target.closest('[data-extapi-preset-machine]');
      if (presetMach) {
        state.formScope = 'machine';
        state.selectedMachineId = presetMach.getAttribute('data-extapi-preset-machine') || '';
        render();
        document.getElementById('extapi-f-name')?.focus();
        return;
      }

      const formScopeBtn = e.target.closest('[data-extapi-form-scope]');
      if (formScopeBtn) {
        state.formScope = formScopeBtn.getAttribute('data-extapi-form-scope') === 'swarm' ? 'swarm' : 'machine';
        render();
        return;
      }

      const filterBtn = e.target.closest('[data-extapi-filter]');
      if (filterBtn) {
        state.scopeFilter = filterBtn.getAttribute('data-extapi-filter') || 'all';
        render();
        return;
      }

      const snipTabBtn = e.target.closest('[data-extapi-sniptab]');
      if (snipTabBtn && state.activeReveal) {
        state.activeReveal.activeTab = snipTabBtn.getAttribute('data-extapi-sniptab');
        render();
        return;
      }

      if (e.target.closest('#btn-extapi-close-reveal')) {
        state.activeReveal = null;
        render();
        return;
      }

      const copyKeyBtn = e.target.closest('[data-extapi-copy-key]');
      if (copyKeyBtn) {
        const keyId = copyKeyBtn.getAttribute('data-extapi-copy-key') || '';
        const ownerNodeId = copyKeyBtn.getAttribute('data-extapi-owner') || '';
        const k = (state.cluster?.keys || []).find((x) => x.id === keyId);
        const cached = state.sessionSecrets.get(keyId);
        if (cached) {
          await copyText(cached, 'API Key');
          return;
        }
        copyKeyBtn.disabled = true;
        try {
          const out = await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/reveal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ownerNodeId })
          });
          if (out.secret) {
            state.sessionSecrets.set(keyId, out.secret);
            state.activeReveal = {
              key: { ...(k || {}), ...(out.key || {}), ownerNodeId },
              secret: out.secret,
              snippets: out.snippets || {},
              activeTab: defaultTabForClientType(out.key?.clientType || k?.clientType)
            };
            render();
            scrollToReveal();
            await copyText(out.secret, 'API Key');
          } else {
            state.activeReveal = {
              key: { ...(k || {}), ...(out.key || {}), ownerNodeId },
              secret: '',
              snippets: out.snippets || {},
              activeTab: defaultTabForClientType(out.key?.clientType || k?.clientType)
            };
            render();
            scrollToReveal();
            toast('⚠️ Key cũ không lưu chuỗi gốc. Hãy bấm "🔄 Đổi Key ngay" để tạo khóa mới.');
          }
        } catch (err) {
          toast(`❌ Không lấy được API Key: ${err.message}`);
        } finally {
          copyKeyBtn.disabled = false;
        }
        return;
      }

      const snipBtn = e.target.closest('[data-extapi-snippets]');
      if (snipBtn) {
        const keyId = snipBtn.getAttribute('data-extapi-snippets');
        const ownerNodeId = snipBtn.getAttribute('data-extapi-owner') || '';
        const k = (state.cluster?.keys || []).find((x) => x.id === keyId);
        if (!k) return;
        snipBtn.disabled = true;
        try {
          const res = await apiJson('/api/ext-api/snippets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              keyId: k.id,
              ownerNodeId,
              scopeType: k.scopeType,
              targetNodeId: k.targetNodeId,
              apiKey: state.sessionSecrets.get(k.id) || ''
            })
          });
          const resolvedSecret = res.secret || state.sessionSecrets.get(k.id) || '';
          if (resolvedSecret) {
            state.sessionSecrets.set(k.id, resolvedSecret);
          }
          state.activeReveal = {
            key: { ...k, ownerNodeId },
            secret: resolvedSecret,
            snippets: res.snippets,
            activeTab: defaultTabForClientType(k.clientType)
          };
          render();
          scrollToReveal();
        } catch (err) {
          toast(`❌ Không tải được đoạn mã cấu hình: ${err.message}`);
        } finally {
          snipBtn.disabled = false;
        }
        return;
      }

      const testBtn = e.target.closest('[data-extapi-test]');
      if (testBtn) {
        const keyId = testBtn.getAttribute('data-extapi-test');
        const ownerNodeId = testBtn.getAttribute('data-extapi-owner') || '';
        testBtn.disabled = true;
        try {
          const out = await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ownerNodeId })
          });
          toast(`✅ Key OK (${out.latencyMs}ms): ${out.modelsCount} model sẵn sàng (${(out.sampleModels || []).slice(0, 3).join(', ')})`);
        } catch (err) {
          toast(`❌ Test thất bại: ${err.message}`);
        } finally {
          testBtn.disabled = false;
        }
        return;
      }

      const editNameBtn = e.target.closest('[data-extapi-edit-name]');
      if (editNameBtn) {
        const keyId = editNameBtn.getAttribute('data-extapi-edit-name') || '';
        state.editingKeyId = keyId;
        render();
        const inp = document.getElementById(`extapi-rename-input-${keyId}`);
        if (inp) {
          inp.focus();
          inp.select();
        }
        return;
      }

      if (e.target.closest('[data-extapi-cancel-rename]')) {
        state.editingKeyId = '';
        render();
        return;
      }

      const togBtn = e.target.closest('[data-extapi-toggle]');
      if (togBtn) {
        const keyId = togBtn.getAttribute('data-extapi-toggle');
        const nextEnabled = togBtn.getAttribute('data-extapi-next') === '1';
        const ownerNodeId = togBtn.getAttribute('data-extapi-owner') || '';
        await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: nextEnabled, ownerNodeId })
        });
        await loadCluster();
        toast(nextEnabled ? '🟢 Đã mở khóa API Key!' : '⏸ Đã tạm khóa API Key.');
        return;
      }

      const rotBtn = e.target.closest('[data-extapi-rotate]');
      if (rotBtn) {
        if (!window.confirm('Đổi sang khóa bí mật mới? Khóa cũ sẽ ngừng hoạt động ngay lập tức.')) return;
        const keyId = rotBtn.getAttribute('data-extapi-rotate');
        const ownerNodeId = rotBtn.getAttribute('data-extapi-owner') || '';
        const out = await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/rotate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ownerNodeId })
        });
        if (out.key?.id && out.secret) {
          state.sessionSecrets.set(out.key.id, out.secret);
        }
        state.activeReveal = {
          key: { ...(out.key || {}), ownerNodeId },
          secret: out.secret,
          snippets: out.snippets,
          activeTab: defaultTabForClientType(out.key?.clientType)
        };
        await loadCluster();
        scrollToReveal();
        toast('🔄 Đã cấp khóa mới thành công!');
        return;
      }

      const delBtn = e.target.closest('[data-extapi-delete]');
      if (delBtn) {
        if (!window.confirm('Thu hồi và xóa vĩnh viễn API Key này?')) return;
        const keyId = delBtn.getAttribute('data-extapi-delete');
        const ownerNodeId = delBtn.getAttribute('data-extapi-owner') || '';
        const qs = ownerNodeId ? `?ownerNodeId=${encodeURIComponent(ownerNodeId)}` : '';
        await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}${qs}`, { method: 'DELETE' });
        state.sessionSecrets.delete(keyId);
        if (state.activeReveal?.key?.id === keyId) state.activeReveal = null;
        await loadCluster();
        toast('🗑️ Đã thu hồi API Key.');
      }
    });

    document.addEventListener('submit', async (e) => {
      const renameForm = e.target.closest('[data-extapi-rename-form]');
      if (renameForm) {
        e.preventDefault();
        const keyId = renameForm.getAttribute('data-extapi-rename-form') || '';
        const ownerNodeId = renameForm.getAttribute('data-extapi-owner') || '';
        const inp = renameForm.querySelector('.extapi-rename-input');
        const newName = String(inp?.value || '').trim();
        if (!newName) {
          toast('⚠️ Tên API Key không được để trống.');
          inp?.focus();
          return;
        }
        const saveBtn = renameForm.querySelector('button[type="submit"]');
        if (saveBtn) saveBtn.disabled = true;
        try {
          const out = await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: newName, ownerNodeId })
          });
          state.editingKeyId = '';
          if (state.activeReveal?.key?.id === keyId && out.key?.name) {
            state.activeReveal.key.name = out.key.name;
          }
          await loadCluster();
          toast(`✏️ Đã đổi tên API Key thành "${out.key?.name || newName}"!`);
        } catch (err) {
          toast(`❌ Không đổi được tên: ${err.message}`);
        } finally {
          if (saveBtn) saveBtn.disabled = false;
        }
        return;
      }

      const form = e.target.closest('#extapi-create-form');
      if (!form) return;
      e.preventDefault();
      const scopeType = state.formScope === 'swarm' ? 'swarm' : 'machine';
      const clientType = document.getElementById('extapi-f-client')?.value || state.formClientType || 'openai';
      state.formClientType = clientType;
      const targetNodeId = scopeType === 'machine'
        ? (document.getElementById('extapi-f-node')?.value || state.selectedMachineId)
        : '';
      const targetMachine = scopeType === 'machine'
        ? (state.cluster?.endpoints?.machines || []).find((m) => m.nodeId === targetNodeId)
        : null;
      const rawName = document.getElementById('extapi-f-name')?.value?.trim() || '';
      const resolvedName = rawName || formatQuickKeyName(scopeType, targetMachine?.nodeName || '');
      const routingMode = scopeType === 'swarm'
        ? (document.getElementById('extapi-f-routing')?.value || state.formRoutingMode || 'auto')
        : 'auto';
      state.formRoutingMode = routingMode;

      const payload = {
        scopeType,
        clientType,
        routingMode,
        name: resolvedName,
        targetNodeId,
        targetNodeName: targetMachine?.nodeName || '',
        rpmLimit: Number(document.getElementById('extapi-f-rpm')?.value || 60),
        dailyReqLimit: Number(document.getElementById('extapi-f-daily')?.value || 1000),
        allowedModels: document.getElementById('extapi-f-models')?.value?.trim() || '',
        expiresInDays: Number(document.getElementById('extapi-f-expdays')?.value || 0),
        allowLocalAi: Boolean(document.getElementById('extapi-f-local')?.checked),
        allowApiPool: Boolean(document.getElementById('extapi-f-apipool')?.checked),
        allowCliPool: Boolean(document.getElementById('extapi-f-clipool')?.checked),
        allowSwarmOrchestrate: Boolean(document.getElementById('extapi-f-orchestrate')?.checked) || routingMode === 'orchestrate'
      };

      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const out = await apiJson('/api/ext-api/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (out.key?.id && out.secret) {
          state.sessionSecrets.set(out.key.id, out.secret);
        }
        state.activeReveal = {
          key: out.key,
          secret: out.secret,
          snippets: out.snippets,
          activeTab: defaultTabForClientType(out.key?.clientType || clientType)
        };
        await loadCluster();
        scrollToReveal();
        toast(`✅ Đã tạo ${out.key?.name || 'API Key mới'}${out.syncedPeersCount ? ` (đã đồng bộ ${out.syncedPeersCount} máy Swarm)` : ''}! Hãy copy key ở phía trên.`);
      } catch (err) {
        toast(`❌ ${err.message}`);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && e.target.classList?.contains('extapi-rename-input')) {
        state.editingKeyId = '';
        render();
      }
    });

    document.addEventListener('change', async (e) => {
      if (e.target.id === 'extapi-f-node') {
        state.selectedMachineId = e.target.value;
      } else if (e.target.id === 'extapi-f-client') {
        state.formClientType = e.target.value || 'openai';
      } else if (e.target.id === 'extapi-f-routing') {
        state.formRoutingMode = e.target.value || 'auto';
      } else if (e.target.matches('[data-extapi-target-engine], [data-extapi-target-model], [data-extapi-target-node]')) {
        const sel = e.target;
        const keyId = sel.getAttribute('data-extapi-target-engine') || sel.getAttribute('data-extapi-target-model') || sel.getAttribute('data-extapi-target-node') || '';
        const ownerNodeId = sel.getAttribute('data-extapi-owner') || '';
        const row = sel.closest('[data-extapi-target-row]');
        const engine = row?.querySelector('[data-extapi-target-engine]')?.value || '';
        const engineChanged = sel.hasAttribute('data-extapi-target-engine');
        const model = engineChanged ? '' : (row?.querySelector('[data-extapi-target-model]')?.value || '');
        const nodeId = row?.querySelector('[data-extapi-target-node]')?.value || '';
        sel.disabled = true;
        try {
          await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/target`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ engine, model, nodeId, ownerNodeId })
          });
          await loadCluster();
          toast(`✅ Đã ghim ${ENGINE_LABELS[engine] || 'Tự động'}${model ? ` • ${model}` : ''} cho key này`);
        } catch (err) {
          toast(`❌ Không lưu được engine/model: ${err.message}`);
          await loadCluster();
        } finally {
          sel.disabled = false;
        }
      } else if (e.target.matches('[data-extapi-routing-select]')) {
        const sel = e.target;
        const keyId = sel.getAttribute('data-extapi-routing-select') || '';
        const ownerNodeId = sel.getAttribute('data-extapi-owner') || '';
        const routingMode = sel.value || 'auto';
        sel.disabled = true;
        try {
          await apiJson(`/api/ext-api/keys/${encodeURIComponent(keyId)}/routing`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ routingMode, ownerNodeId })
          });
          await loadCluster();
          const labelMap = {
            auto: '⚖️ Tự động (Mạnh/Rảnh nhất)',
            'round-robin': '🔄 Luân phiên đều (Round-Robin)',
            orchestrate: '🧠 Đa máy song song & Mở rộng Context'
          };
          toast(`✅ Đã đổi định tuyến Key thành: ${labelMap[routingMode] || routingMode}`);
        } catch (err) {
          toast(`❌ Không đổi được chế độ định tuyến: ${err.message}`);
          await loadCluster();
        } finally {
          sel.disabled = false;
        }
      }
    });
  }

  function openForMachine(nodeId) {
    state.formScope = 'machine';
    if (nodeId) state.selectedMachineId = nodeId;
    if (typeof window.switchWorkspaceTab === 'function') {
      window.switchWorkspaceTab('tab-aipool');
    }
    const gwBtn = document.querySelector('[data-aipool-subview="gateway"]');
    if (gwBtn) gwBtn.click();
    loadCluster().then(() => {
      document.getElementById('ext-api-gateway-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function openForSwarm() {
    state.formScope = 'swarm';
    if (typeof window.switchWorkspaceTab === 'function') {
      window.switchWorkspaceTab('tab-aipool');
    }
    const gwBtn = document.querySelector('[data-aipool-subview="gateway"]');
    if (gwBtn) gwBtn.click();
    loadCluster().then(() => {
      document.getElementById('ext-api-gateway-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  window.TunLinkExtApi = {
    loadCluster,
    openForMachine,
    openForSwarm,
    setSubview: applyAipoolSubview
  };

  bindEvents();

  // app.js runs before this file and switches to tab-aipool on direct URL loads,
  // so its loadCluster() call could not see TunLinkExtApi yet and the gateway panel
  // stayed on "Đang tải..." until the user clicked a sub-tab. Self-init here instead.
  function autoInitIfAipoolVisible() {
    const pane = document.getElementById('tab-aipool');
    const visible = pane && !pane.classList.contains('hidden');
    if (visible || /^\/aipool\/?$/i.test(window.location.pathname || '')) {
      loadCluster();
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoInitIfAipoolVisible, { once: true });
  } else {
    autoInitIfAipoolVisible();
  }
})();
