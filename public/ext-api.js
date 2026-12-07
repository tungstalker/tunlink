(function () {
  'use strict';

  const state = {
    loading: false,
    cluster: null,
    scopeFilter: 'all', // all | swarm | machine
    formScope: 'swarm', // machine | swarm
    selectedMachineId: '',
    activeReveal: null, // { secret, key, snippets, activeTab: 'nodAi' }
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
    const ok = window.tunlinkCopyText
      ? await window.tunlinkCopyText(String(text || ''))
      : false;
    if (ok) {
      toast(`📋 Đã copy ${label}!`);
    } else {
      window.prompt(`Copy ${label}:`, String(text || ''));
    }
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
          <span class="extapi-ep-title">🐝 Toàn Swarm Gateway (NOD AI / Multi-Machine / Hermes)</span>
          <span class="pill pill-ok">${machines.filter((m) => m.online).length}/${machines.length} máy online</span>
        </div>
        <div class="extapi-url-row">
          <code class="extapi-url-code" title="${esc(eps.swarmV1Url || '')}">${esc(eps.swarmV1Url || '')}</code>
          <button type="button" class="btn btn-xs btn-secondary" data-extapi-copy="${esc(eps.swarmV1Url || '')}" data-extapi-copy-label="Swarm Base URL">📋</button>
          <button type="button" class="btn btn-xs btn-primary" id="btn-extapi-quick-nodai">⚡ Tạo nhanh Key NOD AI</button>
          <button type="button" class="btn btn-xs btn-accent" data-extapi-preset-scope="swarm">🔑 Tạo Key Swarm</button>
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
            <button type="button" class="btn btn-xs btn-primary" data-extapi-preset-machine="${esc(m.nodeId)}">🔑 Cấp Key</button>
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
    const tab = rev.activeTab || (snips.nodAi ? 'nodAi' : 'hermesYaml');
    const tabLabels = [
      ['nodAi', '🚀 NOD AI (Đa máy)'],
      ['hermesYaml', '🐢 Hermes Agent (config.yaml)'],
      ['curl', '⚡ cURL'],
      ['python', '🐍 Python OpenAI SDK'],
      ['nodejs', '🟢 Node.js / JS']
    ];
    const codeText = snips[tab] || '';
    return `
      <div class="extapi-reveal-box" id="extapi-reveal-box">
        <div class="extapi-reveal-head">
          <div>
            <strong>🎉 Đã tạo API Key thành công: ${esc(rev.key?.name || '')}</strong>
            <div class="muted small-text">⚠️ Hãy copy khóa bí mật bên dưới ngay — vì bảo mật SHA-256, khóa này chỉ hiện <strong>1 lần duy nhất</strong>!</div>
          </div>
          <button type="button" class="btn btn-xs btn-ghost" id="btn-extapi-close-reveal">✖ Ẩn</button>
        </div>
        ${rev.secret ? `
          <div class="extapi-secret-row">
            <code class="extapi-secret-code">${esc(rev.secret)}</code>
            <button type="button" class="btn btn-xs btn-accent" data-extapi-copy="${esc(rev.secret)}" data-extapi-copy-label="API Key">📋 Copy API Key</button>
          </div>` : ''}
        <div class="extapi-snip-tabs">
          ${tabLabels.map(([id, lbl]) => `
            <button type="button" class="extapi-snip-tab ${tab === id ? 'active' : ''}" data-extapi-sniptab="${id}">${lbl}</button>
          `).join('')}
        </div>
        <pre class="extapi-snip-pre">${esc(codeText)}</pre>
        <div class="btn-group">
          <button type="button" class="btn btn-xs btn-primary" data-extapi-copy="${esc(codeText)}" data-extapi-copy-label="Cấu hình ${tab}">📋 Copy đoạn cấu hình này</button>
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

    return `
      <form id="extapi-create-form" class="extapi-form-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong>➕ Cấp API Key Mới (OpenAI-Compatible /v1 + Hermes Agent)</strong>
          <div class="extapi-scope-tabs" role="group" aria-label="Phạm vi cấp API">
            <button type="button" class="extapi-scope-btn ${!isSwarm ? 'active' : ''}" data-extapi-form-scope="machine">🖥️ Cấp cho Từng Máy</button>
            <button type="button" class="extapi-scope-btn ${isSwarm ? 'active' : ''}" data-extapi-form-scope="swarm">🐝 Cấp cho Toàn Swarm</button>
          </div>
        </div>

        <div class="form-row">
          <label>
            <span>Tên gợi nhớ (App / Agent / Đối tác)</span>
            <input id="extapi-f-name" type="text" placeholder="${isSwarm ? 'VD: NOD AI Swarm / Hermes Toàn Swarm' : 'VD: Hermes trên PC GPU / Cursor'}" required />
          </label>
          ${!isSwarm ? `
            <label>
              <span>Máy cấp API (Endpoint riêng)</span>
              <select id="extapi-f-node">${machineOpts}</select>
            </label>` : `
            <label>
              <span>Chế độ định tuyến Swarm</span>
              <input type="text" value="Tự động chọn máy mạnh / rảnh nhất trong Swarm" disabled />
            </label>`}
          <label>
            <span>Giới hạn RPM (lượt/phút)</span>
            <input id="extapi-f-rpm" type="number" min="0" max="6000" value="${Number(cluster?.settings?.defaultRpm ?? 60)}" />
          </label>
          <label>
            <span>Hạn mức ngày (0 = không giới hạn)</span>
            <input id="extapi-f-daily" type="number" min="0" max="1000000" value="${Number(cluster?.settings?.defaultDailyReq ?? 1000)}" />
          </label>
        </div>

        <div class="form-row">
          <label>
            <span>Giới hạn Model được phép gọi (tùy chọn, cách nhau dấu phẩy)</span>
            <input id="extapi-f-models" type="text" placeholder="Để trống = tất cả model (hoặc vd: swarm/auto, qwen2.5*)" />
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
              <span class="extapi-perm-desc">0 tốn tiền API ngoài, hỗ trợ Streaming + Tool Calling cho Hermes.</span>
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
          <span class="muted small-text">🔒 Khóa lưu bằng mã băm SHA-256 (không lưu thô), hoàn toàn tách biệt với quyền quản trị hệ thống.</span>
          <button type="submit" class="btn btn-primary">🔑 Tạo API Key &amp; Lấy cấu hình Hermes</button>
        </div>
      </form>`;
  }

  function renderKeysList(cluster) {
    const allKeys = Array.isArray(cluster?.keys) ? cluster.keys : [];
    const filtered = allKeys.filter((k) => {
      if (state.scopeFilter === 'swarm') return k.scopeType === 'swarm';
      if (state.scopeFilter === 'machine') return k.scopeType === 'machine';
      return true;
    });

    const listHtml = filtered.length === 0
      ? `<p class="muted small-text">Chưa có External API Key nào${state.scopeFilter !== 'all' ? ' trong bộ lọc này' : ''}. Tạo key ở biểu mẫu phía trên để cấp cho Hermes Agent hoặc bên thứ 3!</p>`
      : filtered.map((k) => {
          const isSwarm = k.scopeType === 'swarm';
          const perms = [
            k.allowLocalAi !== false ? '🧠 Local AI' : '',
            k.allowApiPool ? '☁️ API Pool' : '',
            k.allowCliPool ? '⚡ CLI' : '',
            k.allowSwarmOrchestrate ? '🐝 Swarm Tasks' : ''
          ].filter(Boolean).join(' • ');
          const reqs = k.stats?.requests || 0;
          const todayReqs = k.stats?.todayRequests || 0;
          const totalTok = (k.stats?.estPromptTokens || 0) + (k.stats?.estCompletionTokens || 0);
          return `
            <div class="extapi-key-card ${k.enabled === false ? 'is-disabled' : ''}">
              <div class="extapi-key-info">
                <div class="extapi-key-top">
                  <strong>${isSwarm ? '🐝' : '🖥️'} ${esc(k.name)}</strong>
                  <span class="pill ${isSwarm ? 'pill-ok' : 'pill-blue'}">${isSwarm ? 'Toàn Swarm' : `Máy: ${esc(k.targetNodeName || k.ownerNodeName)}`}</span>
                  ${k.syncedNodesCount > 1 ? `<span class="pill pill-blue" title="Key đã đồng bộ hash SHA-256 trên ${k.syncedNodesCount} máy">🔄 Đồng bộ ${k.syncedNodesCount} máy</span>` : ''}
                  <span class="pill ${k.enabled === false ? 'pill-off' : 'pill-idle'}">${k.enabled === false ? '⏸ Đang khóa' : '🟢 Hoạt động'}</span>
                  ${k.hostedOn === 'hub-proxy' ? '<span class="pill pill-busy" title="Key được quản lý qua Hub Proxy">Hub Proxy</span>' : ''}
                  <code>${esc(k.keyPrefix)}</code>
                </div>
                <div class="extapi-key-stats">
                  <span>Quyền: ${esc(perms || 'Chỉ xem')}</span>
                  <span>RPM: ${k.rpmLimit || '∞'}</span>
                  <span>Hôm nay: ${todayReqs}${k.dailyReqLimit ? `/${k.dailyReqLimit}` : ''} lượt</span>
                  <span>Tổng: ${reqs} lượt (~${totalTok} tok)</span>
                  ${k.stats?.lastModel ? `<span>Model cuối: <code>${esc(k.stats.lastModel)}</code></span>` : ''}
                  ${k.stats?.lastError ? `<span style="color:var(--danger-ink);">⚠️ ${esc(k.stats.lastError)}</span>` : ''}
                </div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-xs btn-accent" data-extapi-snippets="${esc(k.id)}" data-extapi-owner="${esc(k.ownerNodeId || '')}">📋 Hermes / Code</button>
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

  function bindEvents() {
    document.addEventListener('click', async (e) => {
      const subBtn = e.target.closest('[data-aipool-subview]');
      if (subBtn) {
        const view = subBtn.getAttribute('data-aipool-subview');
        document.querySelectorAll('[data-aipool-subview]').forEach((b) => b.classList.toggle('active', b === subBtn));
        const map = {
          gateway: ['ext-api-gateway-section'],
          pool: ['aipool-in-providers-card', 'aipool-quota-card'],
          workers: ['aipool-worker-card', 'aipool-cli-card', 'aipool-log-card'],
          all: ['ext-api-gateway-section', 'aipool-in-providers-card', 'aipool-quota-card', 'aipool-worker-card', 'aipool-cli-card', 'aipool-log-card']
        };
        const showIds = new Set(map[view] || map.all);
        for (const id of map.all) {
          const el = document.getElementById(id);
          if (el) el.classList.toggle('hidden', !showIds.has(id));
        }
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

      const copyBtn = e.target.closest('[data-extapi-copy]');
      if (copyBtn) {
        await copyText(copyBtn.getAttribute('data-extapi-copy'), copyBtn.getAttribute('data-extapi-copy-label') || 'URL');
        return;
      }

      if (e.target.closest('#btn-extapi-quick-nodai')) {
        const quickBtn = e.target.closest('#btn-extapi-quick-nodai');
        if (quickBtn) quickBtn.disabled = true;
        try {
          const out = await apiJson('/api/ext-api/keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scopeType: 'swarm',
              name: 'NOD AI Swarm',
              rpmLimit: 120,
              dailyReqLimit: 0,
              allowLocalAi: true,
              allowApiPool: true,
              allowCliPool: false,
              allowSwarmOrchestrate: true
            })
          });
          state.activeReveal = {
            key: out.key,
            secret: out.secret,
            snippets: out.snippets,
            activeTab: 'nodAi'
          };
          await loadCluster();
          document.getElementById('extapi-reveal-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          toast(`✅ Đã tạo Swarm API Key cho NOD AI${out.syncedPeersCount ? ` (đã đồng bộ ${out.syncedPeersCount} máy)` : ''}!`);
        } catch (err) {
          toast(`❌ ${err.message}`);
        } finally {
          if (quickBtn) quickBtn.disabled = false;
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

      const snipBtn = e.target.closest('[data-extapi-snippets]');
      if (snipBtn) {
        const keyId = snipBtn.getAttribute('data-extapi-snippets');
        const k = (state.cluster?.keys || []).find((x) => x.id === keyId);
        if (!k) return;
        const res = await apiJson('/api/ext-api/snippets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scopeType: k.scopeType,
            targetNodeId: k.targetNodeId,
            apiKey: '<YOUR_API_KEY>'
          })
        });
        state.activeReveal = {
          key: k,
          secret: '',
          snippets: res.snippets,
          activeTab: k.scopeType === 'swarm' ? 'nodAi' : 'hermesYaml'
        };
        render();
        document.getElementById('extapi-reveal-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
        state.activeReveal = {
          key: out.key,
          secret: out.secret,
          snippets: out.snippets,
          activeTab: out.key?.scopeType === 'swarm' ? 'nodAi' : 'hermesYaml'
        };
        await loadCluster();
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
        if (state.activeReveal?.key?.id === keyId) state.activeReveal = null;
        await loadCluster();
        toast('🗑️ Đã thu hồi API Key.');
      }
    });

    document.addEventListener('submit', async (e) => {
      const form = e.target.closest('#extapi-create-form');
      if (!form) return;
      e.preventDefault();
      const scopeType = state.formScope === 'swarm' ? 'swarm' : 'machine';
      const payload = {
        scopeType,
        name: document.getElementById('extapi-f-name')?.value?.trim() || '',
        targetNodeId: scopeType === 'machine' ? (document.getElementById('extapi-f-node')?.value || state.selectedMachineId) : '',
        rpmLimit: Number(document.getElementById('extapi-f-rpm')?.value || 60),
        dailyReqLimit: Number(document.getElementById('extapi-f-daily')?.value || 1000),
        allowedModels: document.getElementById('extapi-f-models')?.value?.trim() || '',
        expiresInDays: Number(document.getElementById('extapi-f-expdays')?.value || 0),
        allowLocalAi: Boolean(document.getElementById('extapi-f-local')?.checked),
        allowApiPool: Boolean(document.getElementById('extapi-f-apipool')?.checked),
        allowCliPool: Boolean(document.getElementById('extapi-f-clipool')?.checked),
        allowSwarmOrchestrate: Boolean(document.getElementById('extapi-f-orchestrate')?.checked)
      };

      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const out = await apiJson('/api/ext-api/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        state.activeReveal = {
          key: out.key,
          secret: out.secret,
          snippets: out.snippets,
          activeTab: out.key?.scopeType === 'swarm' ? 'nodAi' : 'hermesYaml'
        };
        await loadCluster();
        toast(`✅ Đã tạo API Key mới${out.syncedPeersCount ? ` (đã đồng bộ ${out.syncedPeersCount} máy Swarm)` : ''}! Hãy copy key và cấu hình ở bên trên.`);
      } catch (err) {
        toast(`❌ ${err.message}`);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.addEventListener('change', (e) => {
      if (e.target.id === 'extapi-f-node') {
        state.selectedMachineId = e.target.value;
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
    openForSwarm
  };

  bindEvents();
})();
