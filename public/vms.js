(function () {
  'use strict';

  let vmOverview = null;
  let vmCatalog = null;
  let mobileRunnerStatus = null;
  let selectedHostNodeId = '';
  let selectedCatalogEngine = '';
  let vmFilter = 'all'; // 'all' | 'running' | 'stopped' | 'ai' | 'host'
  let pollTimer = null;
  let fastPollTimer = null;
  let shutdownTicker = null;
  let isLoading = false;
  const stoppingTracker = new Map(); // key -> { hostNodeId, name, engine, startedAtMs, graceTimeoutSec, phase, progressPct }

  function makeVmTrackKey(hostNodeId, engine, name) {
    return `${hostNodeId || 'local'}::${String(engine || '').toLowerCase()}::${String(name || '')}`;
  }

  function computeLocalShutdownView(entry) {
    const grace = Math.max(10, Number(entry?.graceTimeoutSec) || 30);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - (Number(entry?.startedAtMs) || Date.now())) / 1000));
    const ratio = Math.min(1, elapsedSec / grace);
    const pct = entry?.finishing ? 100 : Math.max(Number(entry?.progressPct) || 5, Math.min(95, Math.round(5 + ratio * 90)));
    const phase = entry?.finishing
      ? 'Đã tắt hoàn toàn'
      : (entry?.phase || (ratio < 0.2
        ? 'Gửi tín hiệu tắt an toàn (ACPI)...'
        : ratio < 0.7
        ? 'Đang chờ hệ điều hành đóng tiến trình...'
        : 'Đang lưu trạng thái đĩa...'));
    return { elapsedSec, graceTimeoutSec: grace, progressPct: pct, phase };
  }

  function renderShutdownBoxHtml(hostNodeId, engine, name, sd) {
    const safeHost = escAttr(hostNodeId);
    const safeName = escAttr(name);
    const safeEngine = escAttr(engine);
    const view = sd?.progressPct >= 100
      ? { elapsedSec: sd.elapsedSec || 0, graceTimeoutSec: sd.graceTimeoutSec || 30, progressPct: 100, phase: sd.phase || 'Đã tắt hoàn toàn' }
      : computeLocalShutdownView(sd);
    const isDone = view.progressPct >= 100;
    const isMobile = String(engine) === 'mobile-runner';
    const forceCall = isMobile
      ? `window.TunLinkVms.mobileRunnerAction('force-stop')`
      : `window.TunLinkVms.forceStopVm('${safeHost}', '${safeName}', '${safeEngine}')`;
    return `
      <div class="vm-shutdown-box" data-shutdown-key="${escAttr(makeVmTrackKey(hostNodeId, engine, name))}">
        <div class="vm-shutdown-head">
          <span>${isDone ? '✅' : '⏳'} ${esc(view.phase)}</span>
          <span class="vm-shutdown-timer">${view.elapsedSec}s / ${view.graceTimeoutSec}s</span>
        </div>
        <div class="vm-shutdown-bar"><div class="vm-shutdown-fill ${isDone ? 'is-done' : ''}" style="width:${view.progressPct}%"></div></div>
        ${isDone ? '' : `<div style="display:flex;justify-content:flex-end;"><button type="button" class="btn btn-danger-xs btn-xs" onclick="${forceCall}">⚡ Tắt cưỡng bức</button></div>`}
      </div>`;
  }

  function syncShutdownTimers() {
    const hasStopping = stoppingTracker.size > 0 || mobileRunnerStatus?.state === 'stopping';
    if (hasStopping && !shutdownTicker) {
      shutdownTicker = setInterval(() => {
        if (stoppingTracker.size === 0 && mobileRunnerStatus?.state !== 'stopping') {
          clearInterval(shutdownTicker);
          shutdownTicker = null;
          return;
        }
        renderVmList();
      }, 1000);
    } else if (!hasStopping && shutdownTicker) {
      clearInterval(shutdownTicker);
      shutdownTicker = null;
    }

    if (hasStopping && !fastPollTimer) {
      fastPollTimer = setInterval(() => {
        const pane = document.getElementById('tab-vms');
        if (pane && !pane.classList.contains('hidden')) refresh(true);
      }, 1800);
    } else if (!hasStopping && fastPollTimer) {
      clearInterval(fastPollTimer);
      fastPollTimer = null;
    }
  }
  let activeExecVm = null; // { hostNodeId, hostNodeName, name, engine }
  let activeDeleteVm = null;
  let activeCloneVm = null;
  let activeWorkspaceTab = 'manage'; // 'manage' | tabId
  const openRemoteTabs = []; // [{ tabId, hostNodeId, name, engine, scaleMode, remote, containerState, loading, error }]
  const authPendingMsg = {};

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
        <div id="vms-workspace-tabs" class="vm-workspace-tabs"></div>
        <div id="vms-manage-view" style="display:flex;flex-direction:column;gap:14px;">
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
              <h3 style="margin:0;">1. Máy chủ &amp; Multi-Engine Registry</h3>
              <p class="muted small-text" style="margin:2px 0 0;">Bấm chọn một máy chủ bên dưới để xem bảng Engine, cài đặt 1-click hoặc mở khóa quyền bằng PIN/Popup 60s.</p>
            </div>
          </div>
          <div id="vms-hosts-grid" class="vms-hosts-grid">
            <p class="muted small-text">Đang quét khả năng ảo hóa trên các máy...</p>
          </div>
          <div id="vms-engine-registry" style="margin-top:12px;"></div>
        </section>

        <section class="card">
          <div class="card-head" style="margin-bottom:8px;">
            <div>
              <h3 style="margin:0;">1B. OS Image Hub (NAS / Swarm) &amp; Vị trí lưu trữ</h3>
              <p class="muted small-text" style="margin:2px 0 0;">Chọn Engine để lọc mẫu hệ điều hành tương thích, tải 1 lần lên kho chung NAS để cả Swarm dùng chung.</p>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <select id="vm-catalog-engine-filter" style="background:#0b1220;color:#f8fafc;border:1px solid var(--border);border-radius:8px;padding:5px 8px;font-size:0.8rem;">
                <option value="">Tất cả Engine</option>
                <option value="docker">🐳 Docker / dockurr KVM</option>
                <option value="kvm">⚡ KVM / QEMU</option>
                <option value="quickemu">🚀 Quickemu</option>
                <option value="multipass">🐧 Multipass</option>
                <option value="vmware">🧱 VMware</option>
                <option value="virtualbox">📦 VirtualBox</option>
                <option value="hyperv">🏢 Hyper-V</option>
                <option value="utm">🍎 UTM</option>
                <option value="orbstack">🌀 OrbStack</option>
              </select>
            </div>
          </div>
          <div id="vms-os-catalog-grid" class="vm-os-grid">
            <p class="muted small-text">Đang tải danh mục OS Image...</p>
          </div>
          <div id="vms-location-panel" class="vm-location-panel">
            <div>
              <label>
                <span><strong>OS Installers / Golden Images Location</strong> (Kho chung NAS / Swarm)</span>
                <select id="vm-loc-nas-select"></select>
              </label>
              <div style="display:flex;gap:6px;margin-top:6px;">
                <input id="vm-loc-nas-sub" type="text" placeholder="Thư mục con (tùy chọn, vd: vm-shared)" style="flex:1;" />
                <button type="button" id="btn-vm-loc-save" class="btn btn-secondary btn-xs">💾 Lưu Location</button>
              </div>
              <div id="vm-loc-nas-hint" class="muted small-text" style="margin-top:4px;"></div>
            </div>
            <div>
              <label>
                <span><strong>VM Storage / Runtime Location</strong> (Nơi lưu ổ đĩa ảo máy hiện tại)</span>
                <select id="vm-loc-disk-select"></select>
              </label>
              <input id="vm-loc-runtime-input" type="text" placeholder="/path/to/TunLink-VMs" style="width:100%;margin-top:6px;" />
              <div id="vm-loc-runtime-hint" class="muted small-text" style="margin-top:4px;"></div>
            </div>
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
                  <option value="docker">🐳 Docker Sandbox / dockurr</option>
                  <option value="multipass">🐧 Multipass Ubuntu VM</option>
                </select>
              </label>
              <label>
                <span>Mẫu hệ điều hành</span>
                <select id="vm-create-template"></select>
              </label>
              <label>
                <span>Golden Image (tùy chọn &lt;1 phút)</span>
                <select id="vm-create-golden">
                  <option value="">— Tạo sạch từ OS Template —</option>
                </select>
              </label>
              <label>
                <span>CPU (luồng)</span>
                <div class="vm-num-field">
                  <input id="vm-create-cpus" type="number" inputmode="numeric" autocomplete="off" min="1" max="64" step="1" value="2" data-last-valid="2" />
                  <span class="vm-num-unit">vCPU</span>
                </div>
              </label>
              <label>
                <span>RAM</span>
                <div class="vm-num-field">
                  <input id="vm-create-ram" type="number" inputmode="decimal" autocomplete="off" min="0.5" max="256" step="0.5" value="4" data-last-valid="4" />
                  <span class="vm-num-unit">GB</span>
                </div>
              </label>
              <label>
                <span>Ổ đĩa</span>
                <div class="vm-num-field">
                  <input id="vm-create-disk" type="number" inputmode="numeric" autocomplete="off" min="5" max="2000" step="1" value="20" data-last-valid="20" />
                  <span class="vm-num-unit">GB</span>
                </div>
                <span id="vm-create-disk-hint" class="vm-warn-text hidden"></span>
              </label>
              <label>
                <span>Độ phân giải (macOS / Win)</span>
                <select id="vm-create-resolution">
                  <option value="1920x1080" selected>1920×1080 (Full HD — Khuyên dùng)</option>
                  <option value="1600x900">1600×900 (HD+)</option>
                  <option value="1280x720">1280×720 (HD nhẹ)</option>
                  <option value="2560x1440">2560×1440 (2K)</option>
                </select>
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
        <div id="vms-remote-workspace" class="vm-remote-workspace hidden"></div>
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

      <div id="vm-clone-modal" class="editor-modal hidden" style="z-index:2785;" role="dialog" aria-modal="true" aria-label="Clone Máy ảo">
        <div class="rdp-dialog" style="max-width:460px;width:92vw;">
          <div class="editor-head">
            <strong id="vm-clone-title">📋 Clone Máy ảo</strong>
            <button type="button" id="btn-vm-clone-close" class="btn btn-xs btn-ghost">✕</button>
          </div>
          <form id="vm-clone-form" style="display:flex;flex-direction:column;gap:10px;margin-top:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;font-size:0.84rem;">
              <span>Tên máy ảo mới</span>
              <input id="vm-clone-new-name" type="text" placeholder="vd: my-app-clone-1" required maxlength="48" />
            </label>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button type="button" id="btn-vm-clone-cancel" class="btn btn-ghost btn-xs">Hủy</button>
              <button type="submit" class="btn btn-primary btn-xs">📋 Clone ngay</button>
            </div>
          </form>
        </div>
      </div>

      <div id="vm-delete-modal" class="editor-modal hidden" style="z-index:2790;" role="dialog" aria-modal="true" aria-label="Xác nhận xóa Máy ảo">
        <div class="rdp-dialog" style="max-width:460px;width:92vw;">
          <div class="editor-head">
            <strong id="vm-delete-title">🗑️ Xóa Máy ảo</strong>
            <button type="button" id="btn-vm-delete-close" class="btn btn-xs btn-ghost">✕</button>
          </div>
          <p id="vm-delete-desc" class="muted small-text" style="margin:10px 0;"></p>
          <label class="checkbox-inline" style="margin-bottom:12px;">
            <input id="vm-delete-purge-disk" type="checkbox" checked />
            <span>Dọn sạch ổ ảo để giải phóng dung lượng</span>
          </label>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="btn-vm-delete-cancel" class="btn btn-ghost btn-xs">Hủy</button>
            <button type="button" id="btn-vm-delete-confirm" class="btn btn-danger-xs btn-xs">🗑️ Xác nhận xóa</button>
          </div>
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

    document.getElementById('vm-catalog-engine-filter')?.addEventListener('change', (e) => {
      selectedCatalogEngine = e.target.value || '';
      refreshCatalog().catch(() => {});
    });

    document.getElementById('vm-loc-disk-select')?.addEventListener('change', (e) => {
      const mount = e.target.value || '';
      const inp = document.getElementById('vm-loc-runtime-input');
      if (inp && mount) {
        inp.value = mount.endsWith('/') || mount.endsWith('\\')
          ? `${mount}TunLink-VMs`
          : `${mount}/TunLink-VMs`;
      }
    });

    document.getElementById('btn-vm-loc-save')?.addEventListener('click', saveLocationsFromUi);

    document.getElementById('btn-vm-clone-close')?.addEventListener('click', () => document.getElementById('vm-clone-modal')?.classList.add('hidden'));
    document.getElementById('btn-vm-clone-cancel')?.addEventListener('click', () => document.getElementById('vm-clone-modal')?.classList.add('hidden'));
    document.getElementById('vm-clone-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeCloneVm) return;
      const newName = (document.getElementById('vm-clone-new-name')?.value || '').trim();
      if (!newName) return;
      document.getElementById('vm-clone-modal')?.classList.add('hidden');
      notify(`⏳ Đang clone "${activeCloneVm.name}" → "${newName}"...`);
      try {
        const res = await fetch('/api/vm/clone', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetNodeId: activeCloneVm.hostNodeId,
            sourceName: activeCloneVm.name,
            sourceEngine: activeCloneVm.engine,
            newName
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) return notify(`❌ ${data.error || 'Clone thất bại.'}`);
        notify(data.message || `✅ Đã clone thành công "${newName}"!`);
        await refresh(true);
      } catch (err) {
        notify(`❌ ${err.message}`);
      }
    });

    document.getElementById('btn-vm-delete-close')?.addEventListener('click', () => document.getElementById('vm-delete-modal')?.classList.add('hidden'));
    document.getElementById('btn-vm-delete-cancel')?.addEventListener('click', () => document.getElementById('vm-delete-modal')?.classList.add('hidden'));
    document.getElementById('btn-vm-delete-confirm')?.addEventListener('click', async () => {
      if (!activeDeleteVm) return;
      const purgeDisk = Boolean(document.getElementById('vm-delete-purge-disk')?.checked);
      const target = activeDeleteVm;
      activeDeleteVm = null;
      document.getElementById('vm-delete-modal')?.classList.add('hidden');
      await executeVmAction(target.hostNodeId, target.name, target.engine, 'delete', undefined, purgeDisk);
    });

    // Guard numeric inputs against clearing on blur or pasting values like "8GB"
    ['vm-create-cpus', 'vm-create-ram', 'vm-create-disk'].forEach((id) => {
      const inp = document.getElementById(id);
      if (!inp) return;
      inp.addEventListener('input', () => {
        const raw = String(inp.value || '').trim();
        const num = Number(raw);
        if (raw !== '' && Number.isFinite(num) && num > 0) {
          inp.dataset.lastValid = raw;
        }
      });
      inp.addEventListener('paste', (e) => {
        const text = e.clipboardData?.getData('text') || '';
        const cleaned = text.trim().replace(/\s*(gb|g|vcpu|cpu)\s*$/i, '').trim();
        if (cleaned !== text.trim() && /^\d+(\.\d+)?$/.test(cleaned)) {
          e.preventDefault();
          inp.value = cleaned;
          inp.dataset.lastValid = cleaned;
        }
      });
      inp.addEventListener('blur', () => {
        const raw = String(inp.value || '').trim();
        const num = Number(raw);
        if (raw === '' || !Number.isFinite(num) || num <= 0) {
          inp.value = inp.dataset.lastValid || (id === 'vm-create-cpus' ? '2' : id === 'vm-create-ram' ? '4' : '20');
        }
      });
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
      applyTemplateDefaults(e.target.value);
    });

    document.getElementById('vms-create-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const targetNodeId = document.getElementById('vm-create-host')?.value;
      const name = document.getElementById('vm-create-name')?.value.trim();
      const engine = document.getElementById('vm-create-engine')?.value || 'docker';
      const template = document.getElementById('vm-create-template')?.value || 'ubuntu-24.04-ai';
      const cpuInp = document.getElementById('vm-create-cpus');
      const ramInp = document.getElementById('vm-create-ram');
      const diskInp = document.getElementById('vm-create-disk');
      const cpus = Number(cpuInp?.value || cpuInp?.dataset.lastValid) || 2;
      const ramGb = Number(ramInp?.value || ramInp?.dataset.lastValid) || 4;
      const diskGb = Number(diskInp?.value || diskInp?.dataset.lastValid) || 20;
      const resolution = document.getElementById('vm-create-resolution')?.value || '1920x1080';
      const purpose = document.getElementById('vm-create-purpose')?.value.trim() || '';
      const allowAiUse = document.getElementById('vm-create-allow-ai')?.checked !== false;
      const autoConnectTunLink = Boolean(document.getElementById('vm-create-autoconnect')?.checked);
      const btn = document.getElementById('btn-vm-create-submit');
      const statusEl = document.getElementById('vms-create-status');

      if (!targetNodeId || !name) return notify('⚠️ Chọn máy chủ và nhập tên máy ảo.');
      const tplObj = findTemplateById(template);
      const isMacOrWin = tplObj?.family === 'macos' || tplObj?.family === 'windows' || /macos|windows/i.test(template);
      if (isMacOrWin && diskGb < 32) {
        return notify(`⚠️ Ổ đĩa cho ${tplObj?.family === 'macos' ? 'macOS' : 'Windows'} tối thiểu 32 GB (khuyên dùng 64 GB).`);
      }

      const orig = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tạo máy ảo...'; }
      if (statusEl) {
        statusEl.textContent = autoConnectTunLink
          ? '⏳ Đang tạo máy ảo & tự cài TunLink Agent bên trong (có thể mất 20-90 giây)...'
          : '⏳ Đang tải image (nếu lần đầu) & khởi tạo máy ảo...';
        statusEl.classList.remove('hidden');
      }

      try {
        const goldenImageId = document.getElementById('vm-create-golden')?.value || '';
        const res = await callVmApi(targetNodeId, '/api/vms/create', '/api/mesh/vms/create', {
          name,
          engine,
          template,
          goldenImageId,
          cpus,
          ramGb,
          diskGb,
          resolution,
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

  function findTemplateById(templateId) {
    const id = String(templateId || '').trim();
    const listA = Array.isArray(vmCatalog?.osTemplates) ? vmCatalog.osTemplates : [];
    const listB = Array.isArray(vmOverview?.templates) ? vmOverview.templates : [];
    return listA.find((t) => t.id === id) || listB.find((t) => t.id === id) || null;
  }

  function applyTemplateDefaults(templateId) {
    const tpl = findTemplateById(templateId);
    const isMacOrWin = tpl?.family === 'macos' || tpl?.family === 'windows' || /macos|windows/i.test(String(templateId || ''));
    const cpuInp = document.getElementById('vm-create-cpus');
    const ramInp = document.getElementById('vm-create-ram');
    const diskInp = document.getElementById('vm-create-disk');
    const diskHint = document.getElementById('vm-create-disk-hint');

    const cpus = isMacOrWin ? (tpl?.defaults?.cpus || tpl?.defaultCpus || 4) : (tpl?.defaults?.cpus || tpl?.defaultCpus || 2);
    const ram = isMacOrWin ? (tpl?.defaults?.ramGb || tpl?.defaultRamGb || 8) : (tpl?.defaults?.ramGb || tpl?.defaultRamGb || 4);
    const disk = isMacOrWin ? Math.max(32, tpl?.defaults?.diskGb || tpl?.defaultDiskGb || 64) : (tpl?.defaults?.diskGb || tpl?.defaultDiskGb || 20);

    if (cpuInp) { cpuInp.value = String(cpus); cpuInp.dataset.lastValid = String(cpus); }
    if (ramInp) { ramInp.value = String(ram); ramInp.dataset.lastValid = String(ram); }
    if (diskInp) {
      diskInp.min = isMacOrWin ? '32' : '5';
      diskInp.value = String(disk);
      diskInp.dataset.lastValid = String(disk);
    }
    if (diskHint) {
      if (isMacOrWin) {
        diskHint.textContent = 'Tối thiểu 32 GB (khuyên dùng 64 GB)';
        diskHint.classList.remove('hidden');
      } else {
        diskHint.textContent = '';
        diskHint.classList.add('hidden');
      }
    }
  }

  function updateSelectIfChanged(sel, optionsHtml, sig, desiredValue) {
    if (!sel) return;
    const form = document.getElementById('vms-create-form');
    if (form && form.contains(document.activeElement)) return;
    if (sel.dataset.optSig === sig) {
      if (desiredValue && sel.value !== desiredValue) sel.value = desiredValue;
      return;
    }
    const prevVal = sel.value;
    sel.innerHTML = optionsHtml;
    sel.dataset.optSig = sig;
    if (desiredValue && [...sel.options].some((o) => o.value === desiredValue)) {
      sel.value = desiredValue;
    } else if (prevVal && [...sel.options].some((o) => o.value === prevVal)) {
      sel.value = prevVal;
    }
  }

  function syncCreateFormDefaults() {
    const hosts = vmOverview?.hosts || [];
    const hostSel = document.getElementById('vm-create-host');
    const engSel = document.getElementById('vm-create-engine');
    const tplSel = document.getElementById('vm-create-template');
    const hintEl = document.getElementById('vms-create-hint');
    const submitBtn = document.getElementById('btn-vm-create-submit');

    if (hostSel) {
      const hostSig = hosts.map((h) => `${h.nodeId}:${h.online ? 1 : 0}:${h.capabilities?.canCreateVm ? 1 : 0}`).join('|');
      const hostOpts = hosts
        .map((h) => {
          const badge = !h.online
            ? '(Offline)'
            : h.capabilities?.canCreateVm
            ? '✅ Sẵn sàng'
            : h.capabilities?.canInstallEngine
            ? '🛠️ Cần cài Engine'
            : '⚠️ Chưa hỗ trợ';
          return `<option value="${esc(h.nodeId)}">${esc(h.nodeName)} ${badge}</option>`;
        })
        .join('');
      updateSelectIfChanged(hostSel, hostOpts, hostSig, selectedHostNodeId);
    }

    if (tplSel) {
      const templates = vmCatalog?.osTemplates || vmOverview?.templates || [];
      const tplSig = templates.map((t) => t.id).join('|');
      const tplOpts = templates
        .map((t) => `<option value="${esc(t.id)}">${esc(t.label || t.name)}${t.badge ? ` (${esc(t.badge)})` : ''}</option>`)
        .join('');
      const hadNone = tplSel.options.length === 0;
      updateSelectIfChanged(tplSel, tplOpts, tplSig, tplSel.value);
      if (hadNone && tplSel.value) applyTemplateDefaults(tplSel.value);
    }

    const goldenSel = document.getElementById('vm-create-golden');
    if (goldenSel) {
      const gList = (vmOverview?.goldenImages || vmCatalog?.goldenImages || []).filter((g) => g.exists !== false);
      const gSig = gList.map((g) => g.id).join('|');
      const gOpts = '<option value="">— Tạo sạch từ OS Template —</option>' + gList
        .map((g) => `<option value="${esc(g.id)}">⭐ ${esc(g.name || g.id)} (${esc(g.templateId || g.engine)})</option>`)
        .join('');
      updateSelectIfChanged(goldenSel, gOpts, gSig, goldenSel.value);
    }

    const host = hosts.find((h) => h.nodeId === (hostSel?.value || selectedHostNodeId));
    const runnableCreators = (host?.capabilities?.engines || []).filter((e) => e.runnable && e.canCreate);
    if (engSel) {
      if (runnableCreators.length > 0) {
        const eSig = runnableCreators.map((e) => e.id).join('|');
        const eOpts = runnableCreators
          .map((e) => `<option value="${esc(e.id)}">${e.id === 'docker' ? '🐳' : '🐧'} ${esc(e.name)}</option>`)
          .join('');
        updateSelectIfChanged(engSel, eOpts, eSig, engSel.value);
        engSel.disabled = false;
      } else {
        updateSelectIfChanged(
          engSel,
          `<option value="docker">🐳 Docker Sandbox (cần cài trên máy chủ)</option><option value="multipass">🐧 Multipass Ubuntu VM (cần cài trên máy chủ)</option>`,
          'fallback',
          engSel.value
        );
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
        if (h.accessRequired) statusPill = '<span class="pill pill-busy">🔐 Cần cấp quyền</span>';
        else if (h.peerNeedsUpdate) statusPill = '<span class="pill pill-busy">⬆️ Cần cập nhật TunLink</span>';
        else if (caps?.canCreateVm) statusPill = '<span class="pill pill-ok">✅ Tạo được Máy ảo</span>';
        else if (caps?.canInstallEngine) statusPill = '<span class="pill pill-blue">🛠️ Hỗ trợ • Chưa cài Engine</span>';
        else statusPill = '<span class="pill pill-off">⚪ Chưa sẵn sàng</span>';
      }

      const osArchLabel = caps ? `${(caps.os || h.platform || '').toUpperCase()} • ${caps.arch || ''}` : '';
      const virtType = caps?.hwVirt?.type || caps?.hardwareVirt?.type || '';
      const specs = h.online && caps
        ? `${osArchLabel ? `<strong>${esc(osArchLabel)}</strong> • ` : ''}${caps.cpuCores} luồng • ${caps.ramTotalGb} GB RAM${caps.diskFreeGb != null ? ` • ${caps.diskFreeGb} GB trống` : ''}<br/>${virtType ? `<span class="tag">${esc(virtType.toUpperCase())}</span> ` : ''}${esc(caps.hardwareVirt?.detail || '')}`
        : (h.online ? (h.accessRequired ? esc(h.authHint || 'Chưa có quyền truy cập VM trên máy này.') : (h.peerNeedsUpdate ? 'Cập nhật máy này lên bản mới để quản lý VM' : (h.error || 'Không đọc được thông tin VM'))) : 'Máy đang tắt');

      const lockBanner = h.online && h.accessRequired
        ? `<div class="vm-lock-banner" onclick="event.stopPropagation()">
            <div class="small-text"><strong>🔐 Máy "${esc(h.nodeName)}" cần cấp quyền VM</strong></div>
            <div class="vm-lock-banner-row">
              <select id="vm-auth-scope-${esc(h.nodeId)}">
                <option value="vm:view">vm:view</option>
                <option value="vm:control" selected>vm:control</option>
                <option value="vm:admin">vm:admin</option>
              </select>
              <button type="button" class="btn btn-primary btn-xs" onclick="window.TunLinkVms.requestVmAccess('${escAttr(h.nodeId)}')">🔐 Yêu cầu cấp quyền (Popup 60s)</button>
            </div>
            <div class="vm-lock-banner-row">
              <input id="vm-auth-pin-${esc(h.nodeId)}" type="password" inputmode="numeric" placeholder="Mã PIN máy ${esc(h.nodeName)}" style="flex:1;min-width:120px;" />
              <button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.unlockVmPin('${escAttr(h.nodeId)}')">🔑 Mở khóa bằng PIN</button>
            </div>
            ${authPendingMsg[h.nodeId] ? `<div class="small-text" style="color:#fde68a;">${esc(authPendingMsg[h.nodeId])}</div>` : ''}
          </div>`
        : '';

      const enginesHtml = (caps?.engines || []).map((e) => {
        const cls = e.runnable ? 'tag tag-ok' : (e.installed ? 'tag tag-lock' : 'tag');
        return `<span class="${cls}" title="${esc(e.detail || '')}">${e.recommended ? '⭐ ' : ''}${e.runnable ? '✅' : '⚪'} ${esc(e.id)}${e.version ? ` (${esc(e.version)})` : ''}</span>`;
      }).join('');

      const installBtns = h.online && caps
        ? (caps.engines || [])
            .filter((e) => !e.runnable && e.installable)
            .slice(0, 4)
            .map((e) => `<button type="button" class="btn btn-accent btn-xs" onclick="event.stopPropagation(); window.TunLinkVms.installEngine('${escAttr(h.nodeId)}', '${escAttr(e.id)}')">⬇️ Tải / Cài ${esc(e.id)}</button>`)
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
          ${lockBanner}
          ${installBtns ? `<div class="vm-host-actions">${installBtns}</div>` : ''}
        </div>`;
    }).join('');
    renderEngineRegistry();
  }

  function renderEngineRegistry() {
    const box = document.getElementById('vms-engine-registry');
    if (!box) return;
    const host = (vmOverview?.hosts || []).find((h) => h.nodeId === selectedHostNodeId);
    const engines = host?.capabilities?.engines || [];
    if (!host || !host.online || engines.length === 0) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `
      <div class="small-text muted" style="margin-bottom:4px;">Bảng Engine trên <strong>${esc(host.nodeName)}</strong> (${esc((host.capabilities?.os || host.platform || '').toUpperCase())} / ${esc(host.capabilities?.arch || '')}):</div>
      <table class="vm-engine-table">
        <thead>
          <tr><th>Engine</th><th>Trạng thái</th><th>Ghi chú</th><th>Thao tác</th></tr>
        </thead>
        <tbody>
          ${engines.map((e) => `
            <tr>
              <td>${esc(e.icon || '🖥️')} <strong>${esc(e.label || e.name || e.id)}</strong> ${e.recommended ? '<span class="vm-badge-rec">Khuyên dùng</span>' : ''}</td>
              <td>${e.runnable ? `<span class="tag tag-ok">Đã cài ${esc(e.version || '')}</span>` : (e.installed ? `<span class="tag tag-lock">Đã cài ${esc(e.version || '')} (chưa chạy)</span>` : '<span class="tag">Chưa cài</span>')}</td>
              <td class="muted small-text">${esc(e.detail || '')}</td>
              <td>${!e.runnable ? `<button type="button" class="btn btn-accent btn-xs" onclick="window.TunLinkVms.installEngine('${escAttr(host.nodeId)}', '${escAttr(e.id)}')">⬇️ Tải / Cài đặt</button>` : '<span class="small-text muted">Sẵn sàng</span>'}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }

  function renderOsCatalogAndLocations() {
    const grid = document.getElementById('vms-os-catalog-grid');
    if (grid) {
      const templates = vmCatalog?.osTemplates || [];
      if (templates.length === 0) {
        grid.innerHTML = '<p class="muted small-text">Không có mẫu OS tương thích với engine đã chọn.</p>';
      } else {
        grid.innerHTML = templates.map((t) => {
          const isReady = t.nasStatus === 'ready';
          const isDl = t.nasStatus === 'downloading';
          const statusTag = isReady
            ? '<span class="tag tag-ok">✅ Sẵn sàng trên NAS/Swarm</span>'
            : isDl
            ? `<span class="tag tag-blue">⏳ Đang tải ${t.progressPct || 0}%</span>`
            : '<span class="tag">Chưa tải về kho chung</span>';
          const actionBtn = isReady
            ? `<button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.pickTemplateForCreate('${escAttr(t.id)}')">✅ Dùng mẫu này</button>`
            : isDl
            ? `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.cancelHubDownload('${escAttr(t.activeJobId)}')">✕ Hủy tải</button>`
            : `<button type="button" class="btn btn-primary btn-xs" onclick="window.TunLinkVms.downloadOsImage('${escAttr(t.id)}')">⬇️ Tải về kho chung</button>`;
          return `
            <div class="vm-os-card ${isReady ? 'is-ready' : ''}">
              <div style="display:flex;justify-content:space-between;gap:6px;align-items:flex-start;">
                <strong>${t.family === 'macos' ? '🍎' : t.family === 'windows' ? '🪟' : '🐧'} ${esc(t.label || t.name)}</strong>
                ${t.badge ? `<span class="vm-badge-rec">${esc(t.badge)}</span>` : ''}
              </div>
              <div class="small-text muted">${esc(t.desc || '')}</div>
              ${t.warning ? `<div class="vm-warn-text">⚠️ ${esc(t.warning)}</div>` : ''}
              <div class="small-text">${statusTag}</div>
              ${isDl ? `<div class="vm-os-progress"><div style="width:${Math.max(2, Number(t.progressPct) || 0)}%"></div></div>` : ''}
              <div style="display:flex;gap:6px;margin-top:auto;padding-top:4px;">${actionBtn}</div>
            </div>`;
        }).join('');
      }
    }

    const loc = vmCatalog?.locations || vmOverview?.locations;
    if (!loc) return;
    const nasSel = document.getElementById('vm-loc-nas-select');
    const nasSub = document.getElementById('vm-loc-nas-sub');
    const nasHint = document.getElementById('vm-loc-nas-hint');
    if (nasSel) {
      const vols = loc.availableNasVolumes || [];
      nasSel.innerHTML = (vols.length === 0
        ? '<option value="">Local VM Hub Fallback (chưa gắn NAS)</option>'
        : vols.map((v) => `<option value="${esc(v.volume_id)}" ${v.volume_id === loc.nasHubLocation?.nasVolumeId ? 'selected' : ''}>${esc(v.label)} (${esc(v.node_name)} • ${v.freeGb} GB trống)${v.os_disk_warning ? ' ⚠️OS' : ''}</option>`).join(''));
    }
    if (nasSub && !nasSub.matches(':focus')) {
      nasSub.value = loc.nasHubLocation?.nasSubPath || '';
    }
    if (nasHint) {
      const h = loc.nasHubLocation || {};
      nasHint.className = h.blockedBy80Cap ? 'vm-danger-text' : (h.osDiskWarning ? 'vm-warn-text' : 'muted small-text');
      nasHint.textContent = h.capReason || `Đường dẫn: ${h.rootPath || '—'}`;
    }

    const diskSel = document.getElementById('vm-loc-disk-select');
    const rtInp = document.getElementById('vm-loc-runtime-input');
    const rtHint = document.getElementById('vm-loc-runtime-hint');
    if (diskSel) {
      const disks = loc.availableDisks || [];
      diskSel.innerHTML = disks.map((d) => `<option value="${esc(d.mount)}">${esc(d.mount)} (${d.freeGb}/${d.totalGb} GB trống • ${d.usedPct}%)${d.blockedBy80Cap ? ' ⛔ >=80%' : (d.isOsDisk ? ' (OS)' : '')}</option>`).join('');
    }
    if (rtInp && !rtInp.matches(':focus')) {
      rtInp.value = loc.runtimeStorageLocation?.path || '';
    }
    if (rtHint) {
      const r = loc.runtimeStorageLocation || {};
      rtHint.className = r.blockedBy80Cap ? 'vm-danger-text' : (r.isOsDisk ? 'vm-warn-text' : 'muted small-text');
      rtHint.textContent = r.capReason || (r.isOsDisk ? `⚠️ Đang chọn ổ OS (trần an toàn ${r.maxOsDiskCapPercent || 80}%). Nên chọn ổ phụ.` : `✅ Ổ lưu dữ liệu riêng: ${r.path || '—'}`);
    }
  }

  function renderVmList() {
    const grid = document.getElementById('vms-list-grid');
    if (!grid) return;
    let list = Array.isArray(vmOverview?.vms) ? vmOverview.vms : [];

    if (vmFilter === 'running') list = list.filter((v) => v.state === 'running' || v.state === 'stopping');
    else if (vmFilter === 'stopped') list = list.filter((v) => v.state !== 'running' && v.state !== 'stopping');
    else if (vmFilter === 'ai') list = list.filter((v) => v.allowAiUse !== false);
    else if (vmFilter === 'host' && selectedHostNodeId) list = list.filter((v) => v.hostNodeId === selectedHostNodeId);

    const mrCardHtml = buildMobileRunnerCardHtml();
    if (list.length === 0 && !mrCardHtml) {
      grid.innerHTML = '<p class="muted small-text">Chưa có máy ảo nào khớp bộ lọc. Hãy chọn máy chủ hỗ trợ VM và bấm "🚀 Tạo & Bật Máy ảo" ở mục 2.</p>';
      return;
    }

    grid.innerHTML = mrCardHtml + list.map((vm) => {
      const trackKey = makeVmTrackKey(vm.hostNodeId, vm.engine, vm.name);
      const localSd = stoppingTracker.get(trackKey) || null;
      const isStopping = vm.state === 'stopping' || Boolean(localSd);
      const isRun = vm.state === 'running' && !isStopping;
      const activeSd = localSd || (vm.shutdown ? {
        hostNodeId: vm.hostNodeId,
        name: vm.name,
        engine: vm.engine,
        startedAtMs: vm.shutdown.startedAt ? new Date(vm.shutdown.startedAt).getTime() : Date.now(),
        graceTimeoutSec: Number(vm.shutdown.graceTimeoutSec) || 30,
        phase: vm.shutdown.phase || '',
        progressPct: Number(vm.shutdown.progressPct) || 5
      } : null);
      const statusPill = isStopping
        ? '<span class="pill pill-busy">⏳ Đang tắt máy an toàn...</span>'
        : isRun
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

      const powerBtn = isStopping
        ? `<button type="button" class="btn btn-warn-xs btn-xs" disabled>⏹️ Tắt</button>`
        : isRun
        ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'stop')">⏹️ Tắt</button>`
        : `<button type="button" class="btn btn-primary btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'start')">▶️ Bật</button>`;

      const execBtn = vm.canExec && isRun
        ? `<button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.openExec('${safeHost}', '${escAttr(vm.hostNodeName)}', '${safeName}', '${safeEngine}')">💻 Chạy lệnh</button>`
        : '';

      const connectBtn = vm.canConnectTunLink && !vm.tunlinkConnected
        ? `<button type="button" class="btn btn-accent btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'connect-tunlink')">🔗 Kết nối TunLink</button>`
        : '';

      const aiToggleBtn = `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'toggle-ai', ${vm.allowAiUse === false})">${vm.allowAiUse !== false ? '🔒 Tắt AI' : '🤖 Bật AI'}</button>`;
      const remoteBadges = [];
      if (vm.remote?.novncPort) remoteBadges.push(`<span class="tag tag-blue">noVNC :${vm.remote.novncPort}</span>`);
      if (vm.remote?.sshPort) remoteBadges.push(`<span class="tag">SSH :${vm.remote.sshPort}</span>`);
      if (vm.remote?.rdpPort) remoteBadges.push(`<span class="tag">RDP :${vm.remote.rdpPort}</span>`);
      if (vm.remote?.tailscaleIp) remoteBadges.push(`<span class="tag">${esc(vm.remote.tailscaleIp)}</span>`);

      const remoteBtn = `<button type="button" class="btn btn-secondary btn-xs" ${isStopping ? 'disabled' : ''} onclick="window.TunLinkVms.openRemote('${safeHost}', '${safeName}', '${safeEngine}')">🖥️ Remote ngay</button>`;
      const cloneBtn = `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.openClone('${safeHost}', '${safeName}', '${safeEngine}')">📋 Clone</button>`;
      const goldenBtn = vm.storagePath
        ? `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.saveGoldenImage('${safeHost}', '${safeName}', '${safeEngine}', '${escAttr(vm.template || '')}', '${escAttr(vm.storagePath)}')">⭐ Golden</button>`
        : '';

      const shutdownBoxHtml = isStopping && activeSd
        ? renderShutdownBoxHtml(vm.hostNodeId, vm.engine, vm.name, activeSd)
        : '';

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
            Tài nguyên: ${vm.cpus ? `${vm.cpus} vCPU` : '—'}${vm.ramGb ? ` • ${vm.ramGb} GB RAM` : ''}${vm.diskGb ? ` • ${vm.diskGb} GB` : ''}${vm.purpose ? `<br/>Mục đích: ${esc(vm.purpose)}` : ''}
          </div>
          ${shutdownBoxHtml}
          <div class="vm-card-tags">
            ${aiTag}
            ${tlTag}
            ${remoteBadges.join('')}
          </div>
          <div class="vm-card-actions">
            ${powerBtn}
            <button type="button" class="btn btn-ghost btn-xs" ${isStopping ? 'disabled' : ''} onclick="window.TunLinkVms.vmAction('${safeHost}', '${safeName}', '${safeEngine}', 'restart')">🔄 Restart</button>
            ${remoteBtn}
            ${execBtn}
            ${cloneBtn}
            ${goldenBtn}
            ${connectBtn}
            ${aiToggleBtn}
            <button type="button" class="btn btn-danger-xs btn-xs" ${isStopping ? 'disabled' : ''} onclick="window.TunLinkVms.openDelete('${safeHost}', '${safeName}', '${safeEngine}')">🗑️ Xóa</button>
          </div>
        </div>`;
    }).join('');
  }

  function buildMobileRunnerCardHtml() {
    const mr = mobileRunnerStatus;
    if (!mr || (!mr.installed && mr.state === 'stopped' && !mr.running)) return '';
    if (vmFilter === 'running' && !mr.running && mr.state !== 'stopping') return '';
    if (vmFilter === 'stopped' && (mr.running || mr.state === 'stopping')) return '';
    const isStopping = mr.state === 'stopping';
    const isRun = Boolean(mr.running) && !isStopping;
    const counts = mr.counts || { android: 0, ios: 0, x86Sim: 0, total: 0 };
    const statusPill = isStopping
      ? '<span class="pill pill-busy">⏳ Đang tắt máy an toàn...</span>'
      : isRun
      ? '<span class="pill pill-ok">🟢 Đang hoạt động</span>'
      : '<span class="pill pill-off">⚫ Đã tắt</span>';
    const mcpBadge = mr.mcp?.ready || isRun
      ? '<span class="vm-mcp-ready-badge">🧠 MCP sẵn sàng cho Swarm</span>'
      : '<span class="vm-mcp-ready-badge is-idle">🧠 MCP chờ bật</span>';
    const sdBox = isStopping && mr.shutdown
      ? renderShutdownBoxHtml('local', 'mobile-runner', 'mobile-runner', {
        startedAtMs: mr.shutdown.startedAt ? new Date(mr.shutdown.startedAt).getTime() : Date.now(),
        graceTimeoutSec: Number(mr.shutdown.graceTimeoutSec) || 30,
        phase: mr.shutdown.phase || '',
        progressPct: Number(mr.shutdown.progressPct) || 5
      })
      : '';
    return `
      <div class="vm-card vm-mobile-card ${isRun ? 'is-running' : ''}">
        <div class="vm-card-top">
          <div>
            <div class="vm-card-title">📱 Mobile Runner Studio</div>
            <div class="proj-path">Engine: <code>mobile-runner</code> • ${esc(mr.osRole?.note || 'Android & iOS Simulator')}</div>
          </div>
          ${statusPill}
        </div>
        <div class="vm-card-meta">
          Thiết bị: <strong>${counts.total}</strong> (🤖 Android: ${counts.android} • 🍎 iOS: ${counts.ios} • 🧪 x86Sim: ${counts.x86Sim})<br/>
          Port Studio: <code>:${esc(mr.studioPort || 48990)}</code> (Proxy bảo mật: <code>${esc(mr.studioProxyPath || '/api/mobile-runner/studio/')}</code>)
        </div>
        ${sdBox}
        <div class="vm-card-tags">
          ${mcpBadge}
          <span class="tag ${mr.installed ? 'tag-ok' : ''}">${mr.installed ? '✅ Đã cài binary' : '⚪ Chưa cài'}</span>
        </div>
        <div class="vm-card-actions">
          ${isStopping
            ? `<button type="button" class="btn btn-warn-xs btn-xs" disabled>⏹️ Tắt</button>`
            : isRun
            ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="window.TunLinkVms.mobileRunnerAction('stop')">⏹️ Tắt</button>`
            : `<button type="button" class="btn btn-primary btn-xs" onclick="window.TunLinkVms.mobileRunnerAction('start')">▶️ Bật</button>`}
          <button type="button" class="btn btn-secondary btn-xs" ${!isRun ? 'disabled' : ''} onclick="window.TunLinkVms.openMobileRunnerStudio()">⚡ Mở Studio</button>
          <button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.mobileRunnerAction('doctor')">🩺 Doctor</button>
        </div>
      </div>`;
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

    renderWorkspaceTabs();
    renderHosts();
    renderOsCatalogAndLocations();
    syncCreateFormDefaults();
    renderVmList();
  }

  async function refreshCatalog() {
    try {
      const q = selectedCatalogEngine ? `?engine=${encodeURIComponent(selectedCatalogEngine)}` : '';
      const res = await fetch(`/api/vm/catalog${q}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        vmCatalog = data;
        renderOsCatalogAndLocations();
      }
    } catch {}
  }

  async function saveLocationsFromUi() {
    const nasVolumeId = document.getElementById('vm-loc-nas-select')?.value || '';
    const nasSubPath = (document.getElementById('vm-loc-nas-sub')?.value || '').trim();
    const runtimeStorageDir = (document.getElementById('vm-loc-runtime-input')?.value || '').trim();
    try {
      const res = await fetch('/api/vm/locations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nasVolumeId, nasSubPath, runtimeStorageDir })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) return notify(`❌ ${data.error || 'Không lưu được Location.'}`);
      notify('✅ Đã lưu vị trí lưu trữ NAS & VM Runtime!');
      await refreshCatalog();
      await refresh(true);
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  async function downloadOsImage(templateId) {
    notify(`⏳ Bắt đầu tải "${templateId}" về kho chung NAS/Swarm...`);
    try {
      const res = await fetch('/api/vm/images/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'os-image', templateId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) return notify(`❌ ${data.error || 'Không bắt đầu tải được.'}`);
      await refreshCatalog();
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  async function cancelHubDownload(jobId) {
    if (!jobId) return;
    try {
      await fetch('/api/vm/images/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId })
      });
      await refreshCatalog();
    } catch {}
  }

  function pickTemplateForCreate(templateId) {
    const sel = document.getElementById('vm-create-template');
    if (sel) sel.value = templateId;
    applyTemplateDefaults(templateId);
    document.getElementById('vm-create-name')?.focus();
    notify(`✅ Đã chọn mẫu "${templateId}" và tự nâng cấu hình mặc định.`);
  }

  async function requestVmAccess(nodeId) {
    const scope = document.getElementById(`vm-auth-scope-${nodeId}`)?.value || 'vm:control';
    authPendingMsg[nodeId] = '⏳ Đang gửi popup xin quyền (60s)...';
    renderHosts();
    try {
      const res = await fetch('/api/vm/auth/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId, scope, remember_grant: true })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        authPendingMsg[nodeId] = `❌ ${data.error || 'Gửi yêu cầu thất bại.'}`;
      } else {
        authPendingMsg[nodeId] = data.message || `⏳ Đã gửi yêu cầu ${scope}. Chờ chủ máy chấp nhận trong 60s...`;
      }
      renderHosts();
    } catch (err) {
      authPendingMsg[nodeId] = `❌ ${err.message}`;
      renderHosts();
    }
  }

  async function unlockVmPin(nodeId) {
    const pin = (document.getElementById(`vm-auth-pin-${nodeId}`)?.value || '').trim();
    const scope = document.getElementById(`vm-auth-scope-${nodeId}`)?.value || 'vm:control';
    if (!pin) return notify('⚠️ Hãy nhập Mã PIN của máy đích.');
    try {
      const res = await fetch('/api/vm/auth/unlock-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId, pin, scope })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        authPendingMsg[nodeId] = `❌ ${data.error || 'PIN không đúng.'}`;
        renderHosts();
        return;
      }
      delete authPendingMsg[nodeId];
      notify(data.message || '🔓 Đã mở khóa quyền VM thành công!');
      await refresh(true);
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  function openClone(hostNodeId, name, engine) {
    activeCloneVm = { hostNodeId, name, engine };
    const title = document.getElementById('vm-clone-title');
    const inp = document.getElementById('vm-clone-new-name');
    if (title) title.textContent = `📋 Clone Máy ảo: ${name}`;
    if (inp) inp.value = `${name}-clone`.slice(0, 48);
    document.getElementById('vm-clone-modal')?.classList.remove('hidden');
    inp?.focus();
  }

  function openDelete(hostNodeId, name, engine) {
    activeDeleteVm = { hostNodeId, name, engine };
    const desc = document.getElementById('vm-delete-desc');
    if (desc) desc.textContent = `Bạn có chắc muốn xóa máy ảo "${name}" (${engine})?`;
    document.getElementById('vm-delete-modal')?.classList.remove('hidden');
  }

  async function saveGoldenImage(hostNodeId, name, engine, templateId, sourceDir) {
    const goldenId = prompt(`Đặt tên Golden Image cho "${name}" (chỉ gồm chữ, số, -, _):`, `${name}-golden`);
    if (!goldenId) return;
    notify(`⏳ Đang lưu Golden Image "${goldenId}" lên kho chung NAS...`);
    try {
      const res = await fetch('/api/vm/golden-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goldenId, name: goldenId, templateId, engine, sourceDir })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) return notify(`❌ ${data.error || 'Lưu Golden Image thất bại.'}`);
      notify(`⭐ Đã lưu Golden Image "${goldenId}" trên NAS!`);
      await refresh(true);
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  function buildNoVncUrl(baseUrl, scaleMode = 'scale') {
    const raw = String(baseUrl || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(raw);
      u.searchParams.set('autoconnect', '1');
      u.searchParams.set('resize', scaleMode === 'off' ? 'off' : 'scale');
      return u.toString();
    } catch {
      const sep = raw.includes('?') ? '&' : '?';
      return `${raw}${sep}autoconnect=1&resize=${scaleMode === 'off' ? 'off' : 'scale'}`;
    }
  }

  async function copyRemoteText(text, label = 'lệnh') {
    if (!text) return;
    try {
      if (typeof window.tunlinkCopyText === 'function') {
        await window.tunlinkCopyText(text);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      notify(`📋 Đã copy ${label}: ${text}`);
    } catch {
      notify(`⚠️ Không copy được tự động: ${text}`);
    }
  }

  function renderWorkspaceTabs() {
    const bar = document.getElementById('vms-workspace-tabs');
    const manageView = document.getElementById('vms-manage-view');
    const remoteWs = document.getElementById('vms-remote-workspace');
    if (!bar || !manageView || !remoteWs) return;

    const paneVisible = !document.getElementById('tab-vms')?.classList.contains('hidden');
    const manageActive = activeWorkspaceTab === 'manage';
    bar.innerHTML = [
      `<button type="button" class="vm-ws-tab ${manageActive ? 'is-active' : ''}" draggable="true" data-detach-kind="vm-manage" data-detach-title="Quản lý Máy ảo" onclick="window.TunLinkVms.switchWorkspaceTab('manage')">📋 Quản lý Máy ảo</button>`,
      ...openRemoteTabs.map((t) => {
        const isAct = activeWorkspaceTab === t.tabId;
        const dot = t.containerState?.unhealthy ? '🔴' : (t.loading ? '🟡' : '🖥️');
        return `<span class="vm-ws-tab ${isAct ? 'is-active' : ''}" draggable="true" data-detach-kind="vm-remote" data-detach-id="${esc(t.tabId)}" data-detach-host="${esc(t.hostNodeId)}" data-detach-name="${esc(t.name)}" data-detach-engine="${esc(t.engine)}" data-detach-scale="${esc(t.scaleMode || 'scale')}" onclick="window.TunLinkVms.switchWorkspaceTab('${escAttr(t.tabId)}')">
          <span>${dot} ${esc(t.name)}</span>
          <button type="button" class="vm-ws-tab-close" title="Đóng tab" onclick="event.stopPropagation(); window.TunLinkVms.closeRemoteTab('${escAttr(t.tabId)}')">×</button>
        </span>`;
      })
    ].join('');

    manageView.classList.toggle('hidden', !manageActive);
    remoteWs.classList.toggle('hidden', manageActive);
    document.body.classList.toggle('tl-vm-remote-active', Boolean(paneVisible && !manageActive));
    if (paneVisible && !manageActive) {
      window.scrollTo(0, 0);
    }

    // Keep live panes mounted when switching tabs so noVNC sessions persist
    openRemoteTabs.forEach((t) => {
      const paneEl = remoteWs.querySelector(`[data-remote-pane="${t.tabId}"]`);
      if (paneEl) paneEl.style.display = activeWorkspaceTab === t.tabId ? 'flex' : 'none';
    });

    if (window.TunLinkDetachTabs && typeof window.TunLinkDetachTabs.bindContainer === 'function') {
      window.TunLinkDetachTabs.bindContainer(bar);
    }
  }

  function renderRemotePane(tab) {
    const remoteWs = document.getElementById('vms-remote-workspace');
    if (!remoteWs || !tab) return;
    let paneEl = remoteWs.querySelector(`[data-remote-pane="${tab.tabId}"]`);
    if (!paneEl) {
      paneEl = document.createElement('div');
      paneEl.className = 'vm-remote-pane';
      paneEl.dataset.remotePane = tab.tabId;
      remoteWs.appendChild(paneEl);
    }
    paneEl.style.display = activeWorkspaceTab === tab.tabId ? 'flex' : 'none';

    const r = tab.remote || {};
    const cs = tab.containerState;
    const unhealthy = Boolean(cs?.unhealthy);
    const dot = unhealthy ? '🔴' : (tab.loading ? '🟡' : '🟢');
    const safeTab = escAttr(tab.tabId);
    const safeHost = escAttr(tab.hostNodeId);
    const safeName = escAttr(tab.name);
    const safeEngine = escAttr(tab.engine);
    const novncSrc = r.novncUrl ? buildNoVncUrl(r.novncUrl, tab.scaleMode) : '';

    let bodyHtml = '';
    if (tab.loading) {
      bodyHtml = `<div class="vm-remote-info-empty"><div>⏳ Đang kiểm tra trạng thái container &amp; kết nối noVNC cho <strong>${esc(tab.name)}</strong>...</div></div>`;
    } else if (tab.error) {
      bodyHtml = `<div class="vm-remote-error-box">
        <div class="vm-remote-error-title">⛔ Không lấy được thông tin Remote của "${esc(tab.name)}"</div>
        <div>${esc(tab.error)}</div>
        <div><button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.reloadRemoteTab('${safeTab}')">🔄 Thử lại</button></div>
      </div>`;
    } else if (unhealthy) {
      bodyHtml = `<div class="vm-remote-error-box">
        <div class="vm-remote-error-title">⛔ Container "${esc(tab.name)}" đang ở trạng thái: ${esc((cs.status || 'unhealthy').toUpperCase())}${cs.exitCode ? ` (exit ${cs.exitCode})` : ''}</div>
        ${cs.error ? `<div>${esc(cs.error)}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-xs" onclick="window.TunLinkVms.startAndReloadRemoteTab('${safeTab}')">▶️ Bật lại VM</button>
          <button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.reloadRemoteTab('${safeTab}')">🔄 Kiểm tra lại</button>
        </div>
        <div class="small-text"><strong>15 dòng log cuối (<code>docker logs --tail 15 ${esc(tab.name)}</code>):</strong></div>
        <pre class="vm-remote-logs">${esc(cs.recentLogs || '(Chưa có log từ Docker)')}</pre>
      </div>`;
    } else if (novncSrc) {
      bodyHtml = `<iframe class="vm-remote-iframe" data-remote-iframe="${esc(tab.tabId)}" src="${esc(novncSrc)}" allow="clipboard-read; clipboard-write; fullscreen" allowfullscreen title="Remote ${esc(tab.name)}"></iframe>`;
    } else {
      bodyHtml = `<div class="vm-remote-info-empty">
        <div><strong>VM "${esc(tab.name)}" chưa có port đồ họa noVNC.</strong></div>
        ${r.sshCmd ? `<div>SSH: <code>${esc(r.sshCmd)}</code></div>` : ''}
        <button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.openExec('${safeHost}', '${safeHost}', '${safeName}', '${safeEngine}')">💻 Chạy lệnh terminal</button>
      </div>`;
    }

    paneEl.innerHTML = `
      <div class="vm-remote-toolbar">
        <div class="vm-remote-toolbar-left">
          <span>${dot}</span>
          <strong>${esc(tab.name)}</strong>
          <span class="tag">${esc(tab.engine)}</span>
          ${r.resolution ? `<span class="tag">${esc(r.resolution)}</span>` : ''}
          ${r.sshCmd ? `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.copyRemoteTabInfo('${safeTab}', 'ssh')">📋 SSH</button>` : ''}
          ${r.vncAddr ? `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.copyRemoteTabInfo('${safeTab}', 'vnc')">📋 VNC</button>` : ''}
          ${r.rdpAddr ? `<button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.copyRemoteTabInfo('${safeTab}', 'rdp')">📋 RDP</button>` : ''}
        </div>
        <div class="vm-remote-toolbar-right">
          <select aria-label="Chế độ scale" onchange="window.TunLinkVms.setRemoteScale('${safeTab}', this.value)">
            <option value="scale" ${tab.scaleMode !== 'off' ? 'selected' : ''}>Fit (Scale)</option>
            <option value="off" ${tab.scaleMode === 'off' ? 'selected' : ''}>1:1 (Gốc)</option>
          </select>
          <button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.reloadRemoteTab('${safeTab}')">🔄 Tải lại</button>
          <button type="button" class="btn btn-ghost btn-xs" onclick="window.TunLinkVms.toggleRemoteFullscreen('${safeTab}')">⛶ Fullscreen</button>
          <button type="button" class="btn btn-secondary btn-xs" onclick="window.TunLinkVms.popoutRemoteTab('${safeTab}')">↗️ Cửa sổ riêng</button>
          <button type="button" class="btn btn-danger-xs btn-xs" onclick="window.TunLinkVms.closeRemoteTab('${safeTab}')">✕ Đóng</button>
        </div>
      </div>
      <div class="vm-remote-viewport">${bodyHtml}</div>
    `;
  }

  async function reloadRemoteTab(tabId) {
    const tab = openRemoteTabs.find((t) => t.tabId === tabId);
    if (!tab) return;
    tab.loading = true;
    tab.error = '';
    renderWorkspaceTabs();
    renderRemotePane(tab);
    try {
      const res = await fetch('/api/vm/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId: tab.hostNodeId,
          name: tab.name,
          engine: tab.engine,
          action: 'remote-info'
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        tab.error = data.error || `HTTP ${res.status}`;
      } else {
        tab.remote = data.remote || {};
        tab.containerState = data.containerState || null;
      }
    } catch (err) {
      tab.error = err.message;
    } finally {
      tab.loading = false;
      renderWorkspaceTabs();
      renderRemotePane(tab);
    }
  }

  async function openRemote(hostNodeId, name, engine, initialScale = 'scale') {
    const tabId = `${hostNodeId}__${engine}__${name}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const scaleMode = initialScale === 'off' ? 'off' : 'scale';
    let tab = openRemoteTabs.find((t) => t.tabId === tabId);
    if (!tab) {
      tab = { tabId, hostNodeId, name, engine, scaleMode, remote: null, containerState: null, loading: true, error: '' };
      openRemoteTabs.push(tab);
    } else if (initialScale === 'off' || initialScale === 'scale') {
      tab.scaleMode = scaleMode;
    }
    activeWorkspaceTab = tabId;
    renderWorkspaceTabs();
    await reloadRemoteTab(tabId);
  }

  let _autoOpenedFromUrl = false;
  function maybeAutoOpenRemoteFromUrl() {
    if (_autoOpenedFromUrl) return;
    try {
      const params = new URLSearchParams(window.location.search || '');
      const host = params.get('openRemoteHost') || '';
      const vm = params.get('openRemoteVm') || '';
      const eng = params.get('openRemoteEngine') || 'docker';
      const scale = params.get('scale') || 'scale';
      if (host && vm) {
        _autoOpenedFromUrl = true;
        openRemote(host, vm, eng, scale);
      }
    } catch {}
  }

  function switchWorkspaceTab(tabId) {
    activeWorkspaceTab = tabId || 'manage';
    renderWorkspaceTabs();
  }

  function closeRemoteTab(tabId) {
    const idx = openRemoteTabs.findIndex((t) => t.tabId === tabId);
    if (idx === -1) return;
    openRemoteTabs.splice(idx, 1);
    const paneEl = document.querySelector(`[data-remote-pane="${tabId}"]`);
    if (paneEl) {
      const iframe = paneEl.querySelector('iframe');
      if (iframe) iframe.src = 'about:blank';
      paneEl.remove();
    }
    if (activeWorkspaceTab === tabId) {
      activeWorkspaceTab = openRemoteTabs[openRemoteTabs.length - 1]?.tabId || 'manage';
    }
    renderWorkspaceTabs();
  }

  function setRemoteScale(tabId, scaleMode) {
    const tab = openRemoteTabs.find((t) => t.tabId === tabId);
    if (!tab) return;
    tab.scaleMode = scaleMode === 'off' ? 'off' : 'scale';
    const iframe = document.querySelector(`[data-remote-iframe="${tabId}"]`);
    if (iframe && tab.remote?.novncUrl) {
      iframe.src = buildNoVncUrl(tab.remote.novncUrl, tab.scaleMode);
    }
  }

  function toggleRemoteFullscreen(tabId) {
    const paneEl = document.querySelector(`[data-remote-pane="${tabId}"]`);
    if (!paneEl) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      paneEl.requestFullscreen?.().catch(() => notify('⚠️ Trình duyệt chặn chế độ toàn màn hình.'));
    }
  }

  function popoutRemoteTab(tabId) {
    const tab = openRemoteTabs.find((t) => t.tabId === tabId);
    const url = tab?.remote?.novncUrl ? buildNoVncUrl(tab.remote.novncUrl, tab.scaleMode) : '';
    if (!url) return notify('⚠️ VM này chưa có đường dẫn noVNC để mở cửa sổ riêng.');
    const winName = `tunlink-vm-${String(tab.name || 'remote').replace(/[^a-zA-Z0-9_]/g, '_')}`;
    window.open(url, winName, 'noopener,width=1440,height=900,menubar=no,toolbar=no,location=no');
  }

  function copyRemoteTabInfo(tabId, kind) {
    const tab = openRemoteTabs.find((t) => t.tabId === tabId);
    const r = tab?.remote || {};
    if (kind === 'ssh') copyRemoteText(r.sshCmd, 'SSH');
    else if (kind === 'vnc') copyRemoteText(r.vncAddr, 'VNC');
    else if (kind === 'rdp') copyRemoteText(r.rdpAddr, 'RDP');
  }

  async function startAndReloadRemoteTab(tabId) {
    const tab = openRemoteTabs.find((t) => t.tabId === tabId);
    if (!tab) return;
    await executeVmAction(tab.hostNodeId, tab.name, tab.engine, 'start');
    setTimeout(() => reloadRemoteTab(tabId), 1200);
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

  async function refreshMobileRunner() {
    try {
      const prevState = mobileRunnerStatus?.state;
      const res = await fetch('/api/mobile-runner/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (data && data.ok) {
        mobileRunnerStatus = data;
        if (prevState === 'stopping' && data.state === 'stopped') {
          notify('✅ Đã tắt Mobile Runner Studio thành công!');
        }
        syncShutdownTimers();
      }
    } catch {}
  }

  async function refresh(force = false) {
    if (isLoading && !force) return;
    isLoading = true;
    if (typeof refreshLocalVmHealth === 'function') refreshLocalVmHealth().catch(() => {});
    if (typeof refreshCatalog === 'function') refreshCatalog().catch(() => {});
    refreshMobileRunner().catch(() => {});
    try {
      const res = await fetch('/api/mesh/vms/overview');
      if (!res.ok) return;
      // Proxy/gateway có thể trả HTML 502/504 -> res.json() ném SyntaxError.
      const data = await res.json().catch(() => null);
      if (data && typeof data === 'object' && data.ok) {
        const list = Array.isArray(data.vms) ? data.vms : [];
        const liveMap = new Map(list.map((v) => [makeVmTrackKey(v.hostNodeId, v.engine, v.name), v]));
        for (const [k, entry] of stoppingTracker.entries()) {
          const cur = liveMap.get(k);
          if (!cur || cur.state === 'stopped' || cur.state === 'exited') {
            stoppingTracker.delete(k);
            notify(`✅ Đã tắt ${entry.name} thành công!`);
          } else if (cur.state === 'stopping' && cur.shutdown) {
            stoppingTracker.set(k, {
              ...entry,
              startedAtMs: cur.shutdown.startedAt ? new Date(cur.shutdown.startedAt).getTime() : entry.startedAtMs,
              graceTimeoutSec: Number(cur.shutdown.graceTimeoutSec) || entry.graceTimeoutSec,
              phase: cur.shutdown.phase || entry.phase,
              progressPct: Number(cur.shutdown.progressPct) || entry.progressPct
            });
          }
        }
        for (const v of list) {
          if (v.state === 'stopping') {
            const k = makeVmTrackKey(v.hostNodeId, v.engine, v.name);
            const sd = v.shutdown || {};
            stoppingTracker.set(k, {
              hostNodeId: v.hostNodeId,
              name: v.name,
              engine: v.engine,
              startedAtMs: sd.startedAt ? new Date(sd.startedAt).getTime() : Date.now(),
              graceTimeoutSec: Number(sd.graceTimeoutSec) || 30,
              phase: sd.phase || 'Đang tắt máy an toàn...',
              progressPct: Number(sd.progressPct) || 5
            });
          }
        }
        vmOverview = data;
        syncShutdownTimers();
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

  async function executeVmAction(hostNodeId, name, engine, action, allowAiUse = undefined, purgeDisk = false) {
    const trackKey = makeVmTrackKey(hostNodeId, engine, name);
    if (action === 'connect-tunlink') {
      notify(`⏳ Đang cài & kết nối TunLink vào máy ảo "${name}"...`);
    }
    if (action === 'stop') {
      const vmRec = (vmOverview?.vms || []).find((v) => v.hostNodeId === hostNodeId && v.name === name && v.engine === engine);
      const isHeavy = /(macos|sequoia|tahoe|windows|win11|dockurr|kvm|multipass|quickemu|virtualbox)/i.test(`${engine} ${vmRec?.image || ''} ${vmRec?.template || ''}`);
      stoppingTracker.set(trackKey, {
        hostNodeId,
        name,
        engine,
        startedAtMs: Date.now(),
        graceTimeoutSec: isHeavy ? 120 : 30,
        phase: 'Gửi tín hiệu tắt an toàn (ACPI)...',
        progressPct: 5
      });
      syncShutdownTimers();
      renderVmList();
    }
    try {
      const payload = { name, engine, action, purgeDisk: Boolean(purgeDisk) };
      if (typeof allowAiUse === 'boolean') payload.allowAiUse = allowAiUse;
      const res = await callVmApi(hostNodeId, '/api/vms/action', '/api/mesh/vms/action', payload);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        if (action === 'stop') {
          stoppingTracker.delete(trackKey);
          syncShutdownTimers();
          renderVmList();
        }
        if (typeof window.handleControlPermissionError === 'function' &&
          window.handleControlPermissionError(res, data, hostNodeId, '', () => executeVmAction(hostNodeId, name, engine, action, allowAiUse, purgeDisk))) {
          return;
        }
        return notify(`❌ ${data.error || 'Thao tác máy ảo thất bại.'}`);
      }
      if (action === 'stop' && data.status === 'stopping' && data.shutdown) {
        stoppingTracker.set(trackKey, {
          hostNodeId,
          name,
          engine,
          startedAtMs: data.shutdown.startedAt ? new Date(data.shutdown.startedAt).getTime() : Date.now(),
          graceTimeoutSec: Number(data.shutdown.graceTimeoutSec) || 30,
          phase: data.shutdown.phase || 'Gửi tín hiệu tắt an toàn (ACPI)...',
          progressPct: Number(data.shutdown.progressPct) || 5
        });
        syncShutdownTimers();
        renderVmList();
        notify(data.message || `⏳ Đang tắt máy ảo "${name}" an toàn...`);
        return;
      }
      if (action === 'force-stop' || action === 'forcestop') {
        stoppingTracker.delete(trackKey);
        syncShutdownTimers();
      }
      notify(data.message || '✅ Đã cập nhật máy ảo!');
      await refresh(true);
    } catch (err) {
      if (action === 'stop') {
        stoppingTracker.delete(trackKey);
        syncShutdownTimers();
        renderVmList();
      }
      notify(`❌ ${err.message}`);
    }
  }

  async function forceStopVm(hostNodeId, name, engine) {
    if (!confirm(`Tắt cưỡng bức "${name}"? Hành động này tương đương rút nguồn và có thể làm hỏng dữ liệu chưa lưu.`)) return;
    return executeVmAction(hostNodeId, name, engine, 'force-stop', undefined, false);
  }

  async function mobileRunnerAction(action) {
    if (action === 'force-stop' && !confirm('Tắt cưỡng bức Mobile Runner Studio?')) return;
    try {
      const endpoint = action === 'doctor'
        ? '/api/mobile-runner/doctor'
        : action === 'start'
        ? '/api/mobile-runner/start'
        : '/api/mobile-runner/stop';
      const opts = action === 'doctor'
        ? { method: 'GET', cache: 'no-store' }
        : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force: action === 'force-stop' })
        };
      const res = await fetch(endpoint, opts);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        notify(`❌ ${data.error || `Mobile Runner (${action}) thất bại.`}`);
      } else if (action === 'doctor') {
        notify(data.runnable ? '✅ Mobile Runner doctor: Sẵn sàng!' : `ℹ️ ${data.osRole?.note || 'Chưa sẵn sàng đầy đủ SDK.'}`);
      } else {
        notify(data.message || `✅ Mobile Runner: ${action}`);
      }
      await refreshMobileRunner();
      renderVmList();
    } catch (err) {
      notify(`❌ ${err.message}`);
    }
  }

  function openMobileRunnerStudio() {
    const url = mobileRunnerStatus?.studioProxyPath || '/api/mobile-runner/studio/';
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async function vmAction(hostNodeId, name, engine, action, allowAiUse = undefined) {
    if (action === 'delete') return openDelete(hostNodeId, name, engine);
    return executeVmAction(hostNodeId, name, engine, action, allowAiUse, false);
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
    maybeAutoOpenRemoteFromUrl();
    renderWorkspaceTabs();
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
    clearInterval(fastPollTimer);
    fastPollTimer = null;
    clearInterval(shutdownTicker);
    shutdownTicker = null;
    document.body.classList.remove('tl-vm-remote-active');
  }

  window.TunLinkVms = {
    onTabShown,
    onTabHidden,
    refresh,
    refreshCatalog,
    selectHost,
    installEngine,
    vmAction,
    forceStopVm,
    mobileRunnerAction,
    openMobileRunnerStudio,
    openExec,
    openClone,
    openDelete,
    openRemote,
    switchWorkspaceTab,
    closeRemoteTab,
    reloadRemoteTab,
    startAndReloadRemoteTab,
    setRemoteScale,
    toggleRemoteFullscreen,
    popoutRemoteTab,
    copyRemoteTabInfo,
    saveGoldenImage,
    downloadOsImage,
    cancelHubDownload,
    pickTemplateForCreate,
    requestVmAccess,
    unlockVmPin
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
