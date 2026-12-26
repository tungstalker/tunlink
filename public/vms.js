(function () {
  'use strict';

  let vmOverview = null;
  let selectedHostNodeId = '';
  let vmFilter = 'all'; // 'all' | 'running' | 'stopped' | 'ai' | 'host'
  let pollTimer = null;
  let isLoading = false;
  let activeExecVm = null; // { hostNodeId, hostNodeName, name, engine }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escAttr(str) {
    return esc(String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' '));
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  async function callVmApi(targetNodeId, localPath, meshPath, bodyObj = null, method = 'POST') {
    const reqOpts = {
      localPath,
      meshPath,
      method,
      headers: { 'Content-Type': 'application/json' },
      localBody: bodyObj ? JSON.stringify(bodyObj) : undefined,
      meshBody: bodyObj ? JSON.stringify({ targetNodeId, ...bodyObj }) : undefined
    };
    if (typeof window.meshOrLocalFetch === 'function') {
      return window.meshOrLocalFetch(targetNodeId, reqOpts);
    }
    return fetch(meshPath, {
      method,
      headers: reqOpts.headers,
      body: reqOpts.meshBody
    });
  }

  function ensureShellHtml() {
    const root = document.getElementById('vms-root');
    if (!root) return null;
    if (root.dataset.initialized === '1') return root;
    root.dataset.initialized = '1';
    root.innerHTML = `
      <div class="vms-shell">
        <section class="card">
          <div class="vms-header-card">
            <div>
              <h2 style="margin:0;">🖥️ Quản lý Máy ảo &amp; AI Sandbox</h2>
              <p class="muted small-text" style="margin:4px 0 0;">
                Kiểm tra máy nào trong cụm hỗ trợ tạo máy ảo, bật/tắt/tạo mới 1-click, kết nối vào mạng TunLink và cấp quyền cho AI Local / Swarm sử dụng.
              </p>
            </div>
            <div class="vms-summary-pills">
              <span id="vms-sum-health" class="pill pill-idle" title="Trạng thái Engine &amp; Test Sandbox cục bộ">🩺 Health: ...</span>
              <span id="vms-sum-hosts" class="pill pill-blue">0 máy sẵn sàng VM</span>
              <span id="vms-sum-running" class="pill pill-ok">0 đang chạy</span>
              <span id="vms-sum-ai" class="pill pill-idle">0 AI được dùng</span>
              <button type="button" id="btn-vms-cleanup-tests" class="btn btn-ghost btn-xs hidden" title="Quét &amp; dọn container *-tunlink-test (mặc định dry-run an toàn)">🧹 Dọn test</button>
              <button type="button" id="btn-vms-refresh" class="btn btn-secondary btn-xs">🔄 Làm mới</button>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-head" style="margin-bottom:10px;">
            <div>
              <h3 style="margin:0;">1. Máy chủ có thể tạo Máy ảo</h3>
              <p class="muted small-text" style="margin:2px 0 0;">Bấm chọn một máy chủ bên dưới để xem chi tiết hoặc tạo máy ảo trên máy đó.</p>
            </div>
          </div>
          <div id="vms-hosts-grid" class="vms-hosts-grid">
            <p class="muted small-text">Đang quét khả năng ảo hóa trên các máy...</p>
          </div>
        </section>

        <section class="card">
          <div class="card-head" style="margin-bottom:10px;">
            <div>
              <h3 style="margin:0;">2. Tạo Máy ảo / AI Sandbox mới</h3>
              <p id="vms-create-hint" class="muted small-text" style="margin:2px 0 0;">Chọn máy chủ, mẫu hệ điều hành và cấu hình tài nguyên.</p>
            </div>
          </div>
          <form id="vms-create-form">
            <div class="vms-create-grid">
              <label>
                <span>Máy chủ tạo VM</span>
                <select id="vm-create-host"></select>
              </label>
              <label>
                <span>Tên máy ảo</span>
                <input id="vm-create-name" type="text" placeholder="vd: ai-sandbox-1" required maxlength="48" />
              </label>
              <label>
                <span>Engine</span>
                <select id="vm-create-engine">
                  <option value="docker">🐳 Docker Sandbox (2s)</option>
                  <option value="multipass">🐧 Multipass Ubuntu VM</option>
                </select>
              </label>
              <label>
                <span>Mẫu hệ điều hành</span>
                <select id="vm-create-template"></select>
              </label>
              <label>
                <span>CPU (luồng)</span>
                <input id="vm-create-cpus" type="number" min="1" max="16" value="2" />
              </label>
              <label>
                <span>RAM (GB)</span>
                <input id="vm-create-ram" type="number" min="0.5" max="32" step="0.5" value="4" />
              </label>
              <label>
                <span>Ổ đĩa (GB - Multipass)</span>
                <input id="vm-create-disk" type="number" min="5" max="200" value="20" />
              </label>
              <label>
                <span>Mục đích sử dụng (tùy chọn)</span>
                <input id="vm-create-purpose" type="text" placeholder="vd: AI test code, chạy web..." maxlength="120" />
              </label>
            </div>
            <div class="vms-create-options">
              <label class="checkbox-inline">
                <input id="vm-create-allow-ai" type="checkbox" checked />
                <span>🤖 Cho phép AI Local &amp; Swarm sử dụng máy ảo này</span>
              </label>
              <label class="checkbox-inline">
                <input id="vm-create-autoconnect" type="checkbox" />
                <span>🔗 Tự cài &amp; kết nối vào mạng TunLink sau khi tạo</span>
              </label>
              <button type="submit" id="btn-vm-create-submit" class="btn btn-primary btn-sm" style="margin-left:auto;">🚀 Tạo &amp; Bật Máy ảo</button>
            </div>
            <div id="vms-create-status" class="muted small-text mt-8 hidden"></div>
          </form>
        </section>

        <section class="card">
          <div class="vms-filter-bar">
            <div>
              <h3 style="margin:0;">3. Danh sách Máy ảo đang quản lý</h3>
            </div>
            <div class="vms-filter-tabs" id="vms-filter-tabs">
              <button type="button" class="btn btn-primary btn-xs" data-vm-filter="all">Tất cả</button>
              <button type="button" class="btn btn-ghost btn-xs" data-vm-filter="running">🟢 Đang hoạt động</button>
              <button type="button" class="btn btn-ghost btn-xs" data-vm-filter="stopped">⚫ Đã tắt</button>
              <button type="button" class="btn btn-ghost btn-xs" data-vm-filter="ai">🤖 AI được dùng</button>
              <button type="button" class="btn btn-ghost btn-xs" data-vm-filter="host">📌 Theo máy đang chọn</button>
            </div>
          </div>
          <div id="vms-list-grid" class="vms-list-grid">
            <p class="muted small-text">Đang tải danh sách máy ảo...</p>
          </div>
        </section>

        <section class="card">
          <h3 style="margin:0 0 6px;">4. Cách AI Local (Ollama) &amp; AI Swarm dùng Máy ảo</h3>
          <p class="muted small-text" style="margin:0;">
            Khi một máy ảo được bật quyền <strong>🤖 AI được dùng</strong>, cả AI Local trong chế độ Trực tiếp (1-1) và AI Điều phối Swarm đều tự nhìn thấy danh sách máy ảo và có thể tạo mới, bật/tắt hoặc chạy lệnh kiểm thử bên trong máy ảo an toàn. Bấm vào gợi ý để copy:
          </p>
          <div class="vm-ai-guide-prompts" id="vm-ai-guide-prompts">
            <button type="button" class="vm-prompt-chip" data-copy-prompt="Kiểm tra các máy ảo hiện có và bật một máy ảo Ubuntu sandbox để test lệnh python3 --version">📋 "Kiểm tra các máy ảo hiện có và bật một máy ảo Ubuntu sandbox để test lệnh python3 --version"</button>
            <button type="button" class="vm-prompt-chip" data-copy-prompt="Tạo máy ảo mới tên ai-test-1 từ mẫu node-dev rồi kiểm tra node -v trong máy ảo đó">📋 "Tạo máy ảo mới tên ai-test-1 từ mẫu node-dev rồi kiểm tra node -v trong máy ảo đó"</button>
            <button type="button" class="vm-prompt-chip" data-copy-prompt="Tắt máy ảo ai-test-1 sau khi hoàn tất kiểm thử">📋 "Tắt máy ảo ai-test-1 sau khi hoàn tất kiểm thử"</button>
          </div>
        </section>
      </div>

      <div id="vm-exec-modal" class="editor-modal hidden" style="z-index:2780;" role="dialog" aria-modal="true" aria-label="Chạy lệnh trong Máy ảo">
        <div class="rdp-dialog" style="max-width:720px;width:94vw;">
          <div class="editor-head">
            <div>
              <strong id="vm-exec-title">💻 Terminal Máy ảo</strong>
              <div id="vm-exec-sub" class="proj-path">Chạy lệnh trực tiếp bên trong môi trường cô lập</div>
            </div>
            <button type="button" id="btn-vm-exec-close" class="btn btn-xs btn-ghost">✕</button>
          </div>
          <form id="vm-exec-form" style="display:flex;gap:8px;margin:10px 0;">
            <input id="vm-exec-cmd" type="text" placeholder="Nhập lệnh shell (vd: uname -a && free -h)..." style="flex:1;" required />
            <button type="submit" id="btn-vm-exec-run" class="btn btn-primary btn-xs">▶️ Chạy</button>
          </form>
          <pre id="vm-exec-output" class="vm-exec-output">Sẵn sàng chạy lệnh trong máy ảo...</pre>
        </div>
      </div>
    `;

    bindEvents();
    return root;
  }

  function bindEvents() {
    document.getElementById('btn-vms-refresh')?.addEventListener('click', () => {
      refresh(true);
      notify('🔄 Đã làm mới danh sách máy ảo!');
    });

    async function fetchJsonWithTimeout(url, opts = {}, ms = 15000) {
      const ctrl = new AbortController();
      const tId = setTimeout(() => ctrl.abort(), ms);
      try {
        const res = await fetch(url, { ...opts, signal: ctrl.signal });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, timedOut: false, error: '', data };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          timedOut: err?.name === 'AbortError',
          error: err?.message || String(err),
          data: null
        };
      } finally {
        clearTimeout(tId);
      }
    }

    const cleanupBtn = document.getElementById('btn-vms-cleanup-tests');
    if (cleanupBtn) {
      cleanupBtn.addEventListener('click', async () => {
        if (cleanupBtn.disabled) return;
        const origLabel = cleanupBtn.textContent || '🧹 Dọn test';
        cleanupBtn.disabled = true;
        cleanupBtn.textContent = '⏳ Đang quét...';
        try {
          const dryRes = await fetchJsonWithTimeout('/api/vms/cleanup-tests', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dryRun: true, maxAgeHours: 24 })
          }, 15000);
          const dryData = dryRes.data || {};
          if (!dryRes.ok || !dryData?.ok) {
            const msg = dryRes.timedOut ? 'Quá thời gian chờ (15s)' : (dryData?.error || dryRes.error || dryRes.status);
            notify(`⚠️ Lỗi quét container test: ${msg}`);
            return;
          }
          const targets = Array.isArray(dryData.wouldRemove) ? dryData.wouldRemove : [];
          const skippedCount = Array.isArray(dryData.skipped) ? dryData.skipped.length : 0;
          if (targets.length === 0) {
            notify(`ℹ️ Không có container test cũ (>24h) cần dọn (bỏ qua ${skippedCount}).`);
            return;
          }
          const names = targets.map((t) => String(t?.name || t?.id || '')).filter(Boolean).join(', ');
          if (!window.confirm(`Xác nhận xóa ${targets.length} container test cũ (>24h)?\n${names}`)) {
            notify('↩️ Đã hủy dọn container test.');
            return;
          }
          cleanupBtn.textContent = '⏳ Đang dọn...';
          const rmRes = await fetchJsonWithTimeout('/api/vms/cleanup-tests', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dryRun: false, maxAgeHours: 24 })
          }, 20000);
          const rmData = rmRes.data || {};
          if (!rmRes.ok || !rmData?.ok) {
            const msg = rmRes.timedOut ? 'Quá thời gian chờ (20s)' : (rmData?.error || rmRes.error || rmRes.status);
            notify(`⚠️ Lỗi dọn container test: ${msg}`);
            return;
          }
          const removedCount = Array.isArray(rmData.removed) ? rmData.removed.length : 0;
          notify(`✅ Đã dọn ${removedCount} container test.`);
          if (typeof refreshLocalVmHealth === 'function') await refreshLocalVmHealth();
          await refresh(true);
        } catch (err) {
          notify(`⚠️ Lỗi kết nối khi dọn container test: ${err?.message || err}`);
        } finally {
          cleanupBtn.disabled = false;
          cleanupBtn.textContent = origLabel;
        }
      });
    }

    document.getElementById('vms-filter-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-vm-filter]');
      if (!btn) return;
      vmFilter = btn.dataset.vmFilter || 'all';
      document.querySelectorAll('#vms-filter-tabs [data-vm-filter]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('btn-primary', active);
        b.classList.toggle('btn-ghost', !active);
      });
      renderVmList();
    });

    document.getElementById('vm-create-host')?.addEventListener('change', (e) => {
      selectedHostNodeId = e.target.value;
      renderHosts();
      syncCreateFormDefaults();
      if (vmFilter === 'host') renderVmList();
    });

    document.getElementById('vm-create-template')?.addEventListener('change', (e) => {
      const tpl = (vmOverview?.templates || []).find((t) => t.id === e.target.value);
      if (!tpl) return;
      const cpuInp = document.getElementById('vm-create-cpus');
      const ramInp = document.getElementById('vm-create-ram');
      const diskInp = document.getElementById('vm-create-disk');
      if (cpuInp) cpuInp.value = String(tpl.defaultCpus || 2);
      if (ramInp) ramInp.value = String(tpl.defaultRamGb || 4);
      if (diskInp) diskInp.value = String(tpl.defaultDiskGb || 20);
    });

    document.getElementById('vms-create-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const targetNodeId = document.getElementById('vm-create-host')?.value;
      const name = document.getElementById('vm-create-name')?.value.trim();
      const engine = document.getElementById('vm-create-engine')?.value || 'docker';
      const template = document.getElementById('vm-create-template')?.value || 'ubuntu-ai';
      const cpus = Number(document.getElementById('vm-create-cpus')?.value) || 2;
      const ramGb = Number(document.getElementById('vm-create-ram')?.value) || 4;
      const diskGb = Number(document.getElementById('vm-create-disk')?.value) || 20;
      const purpose = document.getElementById('vm-create-purpose')?.value.trim() || '';
      const allowAiUse = document.getElementById('vm-create-allow-ai')?.checked !== false;
      const autoConnectTunLink = Boolean(document.getElementById('vm-create-autoconnect')?.checked);
      const btn = document.getElementById('btn-vm-create-submit');
      const statusEl = document.getElementById('vms-create-status');

      if (!targetNodeId || !name) return notify('⚠️ Chọn máy chủ và nhập tên máy ảo.');

      const orig = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tạo máy ảo...'; }
      if (statusEl) {
        statusEl.textContent = autoConnectTunLink
          ? '⏳ Đang tạo máy ảo & tự cài TunLink Agent bên trong (có thể mất 20-90 giây)...'
          : '⏳ Đang tải image (nếu lần đầu) & khởi tạo máy ảo...';
        statusEl.classList.remove('hidden');
      }

      try {
        const res = await callVmApi(targetNodeId, '/api/vms/create', '/api/mesh/vms/create', {
          name,
          engine,
          template,
          cpus,
          ramGb,
          diskGb,
          purpose,
          allowAiUse,
          autoConnectTunLink
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          if (typeof window.handleControlPermissionError === 'function' &&
            window.handleControlPermissionError(res, data, targetNodeId, '', () => refresh(true))) {
            return;
          }
          const errMsg = data.error || 'Không tạo được máy ảo.';
          if (statusEl) statusEl.textContent = `❌ ${errMsg}`;
          return notify(`❌ ${errMsg}`);
        }
        const okMsg = data.message || `✅ Đã tạo máy ảo "${name}"!`;
        if (statusEl) statusEl.textContent = okMsg;
        notify(okMsg);
        const nameInp = document.getElementById('vm-create-name');
        if (nameInp) nameInp.value = '';
        await refresh(true);
      } catch (err) {
        if (statusEl) statusEl.textContent = `❌ ${err.message}`;
        notify(`❌ ${err.message}`);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = orig; }
      }
    });

    document.getElementById('vm-ai-guide-prompts')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-copy-prompt]');
      if (!btn) return;
      const text = btn.dataset.copyPrompt || '';
      if (typeof window.tunlinkCopyText === 'function') {
        await window.tunlinkCopyText(text);
        notify('📋 Đã copy câu lệnh mẫu để dán vào Chat AI!');
      }
    });

    document.getElementById('btn-vm-exec-close')?.addEventListener('click', () => {
      document.getElementById('vm-exec-modal')?.classList.add('hidden');
      activeExecVm = null;
    });

    document.getElementById('vm-exec-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeExecVm) return;
      const cmdInp = document.getElementById('vm-exec-cmd');
      const outEl = document.getElementById('vm-exec-output');
      const runBtn = document.getElementById('btn-vm-exec-run');
      const command = String(cmdInp?.value || '').trim();
      if (!command) return;

      if (runBtn) { runBtn.disabled = true; runBtn.textContent = '⏳...'; }
      if (outEl) outEl.textContent = `$ ${command}\n⏳ Đang thực thi trong ${activeExecVm.name}...`;

      try {
        const res = await callVmApi(activeExecVm.hostNodeId, '/api/vms/exec', '/api/mesh/vms/exec', {
          name: activeExecVm.name,
          engine: activeExecVm.engine,
          command
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (typeof window.handleControlPermissionError === 'function' &&
            window.handleControlPermissionError(res, data, activeExecVm.hostNodeId, activeExecVm.hostNodeName, () => {})) {
            return;
          }
          if (outEl) outEl.textContent = `❌ ${data.error || 'Chạy lệnh thất bại.'}`;
          return;
        }
        const combined = [data.stdout, data.stderr].filter(Boolean).join('\n') || '(Không có output)';
        if (outEl) {
          outEl.textContent = `$ ${command}\n[exit ${data.exitCode} • ${data.durationMs || 0}ms]\n\n${combined}`;
        }
      } catch (err) {
        if (outEl) outEl.textContent = `❌ Lỗi: ${err.message}`;
      } finally {
        if (runBtn) { runBtn.disabled = false; runBtn.textContent = '▶️ Chạy'; }
      }
    });
  }

  function syncCreateFormDefaults() {
    const hosts = vmOverview?.hosts || [];
    const hostSel = document.getElementById('vm-create-host');
    const engSel = document.getElementById('vm-create-engine');
    const tplSel = document.getElementById('vm-create-template');
    const hintEl = document.getElementById('vms-create-hint');
    const submitBtn = document.getElementById('btn-vm-create-submit');

    if (hostSel) {
      hostSel.innerHTML = hosts
        .map((h) => {
          const badge = !h.online
            ? '(Offline)'
            : h.capabilities?.canCreateVm
            ? '✅ Sẵn sàng'
            : h.capabilities?.canInstallEngine
            ? '🛠️ Cần cài Engine'
            : '⚠️ Chưa hỗ trợ';
          return `<option value="${esc(h.nodeId)}" ${h.nodeId === selectedHostNodeId ? 'selected' : ''}>${esc(h.nodeName)} ${badge}</option>`;
        })
        .join('');
      if (selectedHostNodeId) hostSel.value = selectedHostNodeId;
    }

    if (tplSel && tplSel.options.length === 0) {
      const templates = vmOverview?.templates || [];
      tplSel.innerHTML = templates
        .map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`)
        .join('');
    }

    const host = hosts.find((h) => h.nodeId === (hostSel?.value || selectedHostNodeId));
    const runnableCreators = (host?.capabilities?.engines || []).filter((e) => e.runnable && e.canCreate);
    if (engSel) {
      if (runnableCreators.length > 0) {
        engSel.innerHTML = runnableCreators
          .map((e) => `<option value="${esc(e.id)}">${e.id === 'docker' ? '🐳' : '🐧'} ${esc(e.name)}</option>`)
          .join('');
        engSel.disabled = false;
      } else {
        engSel.innerHTML = `
          <option value="docker">🐳 Docker Sandbox (cần cài trên máy chủ)</option>
          <option value="multipass">🐧 Multipass Ubuntu VM (cần cài trên máy chủ)</option>`;
      }
    }

    if (hintEl && host) {
      if (!host.online) {
        hintEl.textContent = `⚫ Máy ${host.nodeName} đang Offline.`;
      } else if (host.capabilities?.canCreateVm) {
        hintEl.textContent = `✅ Máy ${host.nodeName} sẵn sàng tạo Máy ảo (${runnableCreators.map((e) => e.id).join(', ')}).`;
      } else if (host.capabilities?.canInstallEngine) {
        hintEl.textContent = `🛠️ Máy ${host.nodeName} có phần cứng hỗ trợ (${host.capabilities?.hardwareVirt?.detail || 'OK'}) — hãy bấm nút Cài Docker / Multipass ở mục 1 phía trên.`;
      } else {
        hintEl.textContent = `⚠️ Máy ${host.nodeName} hiện chưa sẵn sàng tạo máy ảo.`;
      }
    }
    if (submitBtn) {
      submitBtn.disabled = Boolean(host && (!host.online || !host.capabilities?.canCreateVm));
    }
  }

  function renderHosts() {
    const grid = document.getElementById('vms-hosts-grid');
    if (!grid) return;
    const hosts = vmOverview?.hosts || [];
    if (hosts.length === 0) {
      grid.innerHTML = '<p class="muted small-text">Chưa có máy tính nào trong cụm.</p>';
      return;
    }

    grid.innerHTML = hosts.map((h) => {
      const selected = h.nodeId === selectedHostNodeId;
      const caps = h.capabilities;
      const hostVms = h.vms || [];
      const runningCnt = hostVms.filter((v) => v.state === 'running').length;
      const osIcon = h.platform === 'linux' ? '🐧' : h.platform === 'darwin' ? '🍎' : '🪟';
      let statusPill = '<span class="pill pill-off">⚫ Offline</span>';
      if (h.online) {
        if (h.peerNeedsUpdate) statusPill = '<span class="pill pill-busy">⬆️ Cần cập nhật TunLink</span>';
        else if (caps?.canCreateVm) statusPill = '<span class="pill pill-ok">✅ Tạo được Máy ảo</span>';
        else if (caps?.canInstallEngine) statusPill = '<span class="pill pill-blue">🛠️ Hỗ trợ • Chưa cài Engine</span>';
        else statusPill = '<span class="pill pill-off">⚪ Chưa sẵn sàng</span>';
      }

      const specs = h.online && caps
        ? `${caps.cpuCores} luồng CPU • ${caps.ramTotalGb} GB RAM${caps.diskFreeGb != null ? ` • ${caps.diskFreeGb} GB trống` : ''}<br/>${esc(caps.hardwareVirt?.detail || '')}`
        : (h.online ? (h.peerNeedsUpdate ? 'Cập nhật máy này lên v5.18.0 để quản lý VM' : (h.error || 'Không đọc được thông tin VM')) : 'Máy đang tắt');

      const enginesHtml = (caps?.engines || []).map((e) => {
        const cls = e.runnable ? 'tag tag-ok' : (e.installed ? 'tag tag-lock' : 'tag');
        return `<span class="${cls}" title="${esc(e.detail || '')}">${e.runnable ? '✅' : '⚪'} ${esc(e.id)}${e.version ? ` (${esc(e.version)})` : ''}</span>`;
      }).join('');

      const installBtns = h.online && caps
        ? (caps.engines || [])
            .filter((e) => !e.runnable && e.installable)
            .map((e) => `<button type="button" class="btn btn-accent btn-xs" onclick="event.stopPropagation(); window.TunLinkVms.installEngine('${escAttr(h.nodeId)}', '${escAttr(e.id)}')">⬇️ Cài ${esc(e.id)}</button>`)
            .join('')
        : '';

      return `
        <div class="vm-host-card ${selected ? 'is-selected' : ''} ${h.online ? '' : 'is-offline'}" onclick="window.TunLinkVms.selectHost('${escAttr(h.nodeId)}')">
          <div class="vm-host-top">
            <div class="vm-host-name">${osIcon} ${esc(h.nodeName)} ${h.isSelf ? '<span class="tag">Hub</span>' : ''}</div>
            ${statusPill}
          </div>
          <div class="vm-host-specs">${specs}</div>
          <div class="vm-host-engines">
            <span class="tag tag-blue">🖥️ ${runningCnt}/${hostVms.length} VM chạy</span>
            ${enginesHtml}
          </div>
          ${installBtns ? `<div class="vm-host-actions">${installBtns}</div>` : ''}
        </div>`;
    }).join('');
  }

  function renderVmList() {
    const grid = document.getElementById('vms-list-grid');
    if (!grid) return;
    let list = Array.isArray(vmOverview?.vms) ? vmOverview.vms : [];

    if (vmFilter === 'running') list = list.filter((v) => v.state === 'running');
    else if (vmFilter === 'stopped') list = list.filter((v) => v.state !== 'running');
    else if (vmFilter === 'ai') list = list.filter((v) => v.allowAiUse !== false);
    else if (vmFilter === 'host' && selectedHostNodeId) list = list.filter((v) => v.hostNodeId === selectedHostNodeId);

    if (list.length === 0) {
      grid.innerHTML = '<p class="muted small-text">Chưa có máy ảo nào khớp bộ lọc. Hãy chọn máy chủ hỗ trợ VM và bấm "🚀 Tạo & Bật Máy ảo" ở mục 2.</p>';
      return;
    }

    grid.innerHTML = list.map((vm) => {
      const isRun = vm.state === 'running';
      const statusPill = isRun
        ? '<span class="pill pill-ok">🟢 Đang hoạt động</span>'
        : vm.state === 'starting'
        ? '<span class="pill pill-busy">🟡 Đang khởi động</span>'
        : '<span class="pill pill-off">⚫ Đã tắt</span>';

      const aiTag = vm.allowAiUse !== false
        ? '<span class="tag tag-ok">🤖 AI được dùng</span>'
        : '<span class="tag">🔒 AI không được dùng</span>';

      const tlTag = vm.tunlinkConnected
        ? `<span class="tag tag-blue">🔗 TunLink (${esc(vm.tunlinkNodeId || 'OK')})</span>`
        : '<span class="tag">⚪ Chưa gắn TunLink</span>';

      const safeHost = escAttr(vm.hostNodeId);
      const safeName = escAttr(vm.name);
      const safeEngine = escAttr(vm.engine);

      const powerBtn = isRun
        ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'stop')">⏹️ Tắt</button>`
        : `<button type="button" class="btn btn-primary btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'start')">▶️ Bật</button>`;

      const execBtn = vm.canExec && isRun
        ? `<button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.openExec('${safeHost}', '${escAttr(vm.hostNodeName)}', '${safeName}', '${safeEngine}')">💻 Chạy lệnh</button>`
        : '';

      const connectBtn = vm.canConnectTunLink && !vm.tunlinkConnected
        ? `<button type="button" class="btn btn-accent btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'connect-tunlink')">🔗 Kết nối TunLink</button>`
        : '';

      const aiToggleBtn = `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'toggle-ai', ${vm.allowAiUse === false})">${vm.allowAiUse !== false ? '🔒 Tắt AI' : '🤖 Bật AI'}</button>`;

      return `
        <div class="vm-card ${isRun ? 'is-running' : ''}">
          <div class="vm-card-top">
            <div>
              <div class="vm-card-title">${vm.engine === 'docker' ? '🐳' : '🖥️'} ${esc(vm.name)}</div>
              <div class="proj-path">Máy chủ: <strong>${esc(vm.hostNodeName)}</strong> • Engine: <code>${esc(vm.engine)}</code></div>
            </div>
            ${statusPill}
          </div>
          <div class="vm-card-meta">
            Image/OS: <code>${esc(vm.image || vm.template || 'Linux')}</code>${vm.ip ? ` • IP: <code>${esc(vm.ip)}</code>` : ''}<br/>
            Tài nguyên: ${vm.cpus ? `${vm.cpus} vCPU` : '—'}${vm.ramGb ? ` • ${vm.ramGb} GB RAM` : ''}${vm.purpose ? `<br/>Mục đích: ${esc(vm.purpose)}` : ''}
          </div>
          <div class="vm-card-tags">
            ${aiTag}
            ${tlTag}
          </div>
          <div class="vm-card-actions">
            ${powerBtn}
            <button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'restart')">🔄 Restart</button>
            ${execBtn}
            ${connectBtn}
            ${aiToggleBtn}
            <button type="button" class="btn btn-danger-xs btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'delete')">🗑️ Xóa</button>
          </div>
        </div>`;
    }).join('');
  }

  function renderAll() {
    ensureShellHtml();
    const sum = vmOverview?.summary || {};
    const hosts = vmOverview?.hosts || [];

    if (!selectedHostNodeId || !hosts.some((h) => h.nodeId === selectedHostNodeId)) {
      const ready = hosts.find((h) => h.online && h.capabilities?.canCreateVm);
      const installable = hosts.find((h) => h.online && h.capabilities?.canInstallEngine);
      selectedHostNodeId = (ready || installable || hosts[0])?.nodeId || '';
    }

    const hPill = document.getElementById('vms-sum-hosts');
    const rPill = document.getElementById('vms-sum-running');
    const aPill = document.getElementById('vms-sum-ai');
    const navBadge = document.getElementById('nav-vms-badge');

    if (hPill) hPill.textContent = `${sum.readyHosts || 0}/${sum.totalHosts || 0} máy sẵn sàng VM`;
    if (rPill) rPill.textContent = `${sum.runningVms || 0}/${sum.totalVms || 0} VM đang chạy`;
    if (aPill) aPill.textContent = `${sum.aiEnabledVms || 0} AI được dùng`;
    if (navBadge) {
      const running = Number(sum.runningVms) || 0;
      navBadge.textContent = String(running);
      navBadge.classList.toggle('hidden', running <= 0);
    }

    renderHosts();
    syncCreateFormDefaults();
    renderVmList();
  }

  async function refreshLocalVmHealth() {
    const el = document.getElementById('vms-sum-health');
    if (!el) return;
    try {
      const res = await fetch('/api/vms/health', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) return;
      const upEngines = Object.entries(data.engines || {})
        .filter(([, info]) => info?.up)
        .map(([id, info]) => `${id}${info?.version ? ` ${info.version}` : ''}`);
      const testCount = Array.isArray(data.testContainers) ? data.testContainers.length : 0;
      const parts = upEngines.length > 0 ? [`🩺 ${upEngines.join(', ')}`] : ['🩺 Chưa bật engine'];
      if (testCount > 0) parts.push(`🧪 ${testCount} test`);
      el.className = `pill ${upEngines.length > 0 ? 'pill-ok' : 'pill-idle'}`;
      el.textContent = parts.join(' • ');
      const cleanupBtn = document.getElementById('btn-vms-cleanup-tests');
      if (cleanupBtn) cleanupBtn.classList.toggle('hidden', testCount <= 0);
    } catch {}
  }

  async function refresh(force = false) {
    if (isLoading && !force) return;
    isLoading = true;
    if (typeof refreshLocalVmHealth === 'function') refreshLocalVmHealth().catch(() => {});
    try {
      const res = await fetch('/api/mesh/vms/overview');
      if (!res.ok) return;
      // Proxy/gateway có thể trả HTML 502/504 -> res.json() ném SyntaxError.
      const data = await res.json().catch(() => null);
      if (data && typeof data === 'object' && data.ok) {
        vmOverview = data;
        renderAll();
      }
    } catch {} finally {
      isLoading = false;
    }
  }

  async function installEngine(hostNodeId, engine) {
    if (!confirm(`Cài đặt "${engine}" lên máy chủ này để tạo máy ảo?`)) return;
    notify(`⏳ Đang cài đặt ${engine}... (có thể mất 30-90 giây)`);
    const doPost = async (sudoPassword = '') => {
      const res = await callVmApi(hostNodeId, '/api/vms/install-engine', '/api/mesh/vms/install-engine', {
        engine,
        sudoPassword
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };
    try {
      let { res, data } = await doPost('');
      if (data?.needsSudoPassword) {
        const pw = prompt(`Máy Ubuntu cần mật khẩu sudo để cài ${engine} (lần sau hãy lưu mật khẩu trên TunLink để không hỏi lại):`);
        if (!pw) return;
        ({ res, data } = await doPost(pw));
      }
      if (!res.ok || data.ok === false) {
        if (typeof window.handleControlPermissionError === 'function' &&
          window.handleControlPermissionError(res, data, hostNodeId, '', () => installEngine(hostNodeId, engine))) {
          return;
        }
        return notify(`❌ ${data.error || `Không cài được ${engine}.`}`);
      }
      notify(data.message || `✅ Đã cài xong ${engine}!`);
      await refresh(true);
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  async function vmAction(hostNodeId, name, engine, action, allowAiUse = undefined) {
    if (action === 'delete' && !confirm(`Xóa vĩnh viễn máy ảo "${name}"?`)) return;
    if (action === 'connect-tunlink') {
      notify(`⏳ Đang cài & kết nối TunLink vào máy ảo "${name}"...`);
    }
    try {
      const payload = { name, engine, action };
      if (typeof allowAiUse === 'boolean') payload.allowAiUse = allowAiUse;
      const res = await callVmApi(hostNodeId, '/api/vms/action', '/api/mesh/vms/action', payload);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        if (typeof window.handleControlPermissionError === 'function' &&
          window.handleControlPermissionError(res, data, hostNodeId, '', () => vmAction(hostNodeId, name, engine, action, allowAiUse))) {
          return;
        }
        return notify(`❌ ${data.error || 'Thao tác máy ảo thất bại.'}`);
      }
      notify(data.message || '✅ Đã cập nhật máy ảo!');
      await refresh(true);
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  function openExec(hostNodeId, hostNodeName, name, engine) {
    activeExecVm = { hostNodeId, hostNodeName, name, engine };
    const titleEl = document.getElementById('vm-exec-title');
    const subEl = document.getElementById('vm-exec-sub');
    const outEl = document.getElementById('vm-exec-output');
    const cmdEl = document.getElementById('vm-exec-cmd');
    if (titleEl) titleEl.textContent = `💻 Terminal Máy ảo: ${name}`;
    if (subEl) subEl.textContent = `Máy chủ: ${hostNodeName} • Engine: ${engine}`;
    if (outEl) outEl.textContent = `Sẵn sàng chạy lệnh trong ${name}...`;
    if (cmdEl) cmdEl.value = '';
    document.getElementById('vm-exec-modal')?.classList.remove('hidden');
    cmdEl?.focus();
  }

  function selectHost(nodeId) {
    selectedHostNodeId = nodeId;
    renderHosts();
    syncCreateFormDefaults();
    if (vmFilter === 'host') renderVmList();
  }

  function onTabShown() {
    ensureShellHtml();
    refresh(true);
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      const pane = document.getElementById('tab-vms');
      if (pane && !pane.classList.contains('hidden')) {
        refresh(false);
      }
    }, 6000);
  }

  function onTabHidden() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  window.TunLinkVms = {
    onTabShown,
    onTabHidden,
    refresh,
    selectHost,
    installEngine,
    vmAction,
    openExec
  };

  function autoBootIfVisible() {
    const pane = document.getElementById('tab-vms');
    const isVmsUrl = /\/vms(?:\/|$)/i.test(String(window.location?.pathname || ''));
    if (pane && (!pane.classList.contains('hidden') || isVmsUrl)) {
      pane.classList.remove('hidden');
      onTabShown();
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(autoBootIfVisible, 0), { once: true });
  } else {
    setTimeout(autoBootIfVisible, 0);
  }
})();
