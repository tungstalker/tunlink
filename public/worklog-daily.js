/* =====================================================================
   TunLink Dedicated Pages:
   1. 📋 Log công việc AI (/worklog -> #tab-worklog)
   2. 📅 Daily Task & Báo cáo tình trạng hàng ngày (/daily -> #tab-daily-tasks)
   ===================================================================== */
(function () {
  const CONDITION_LABELS = {
    machines_idle: '💤 Máy rảnh',
    worker_request: '🤖 Yêu cầu Worker',
    external_fix: '🔧 Yêu cầu sửa lỗi',
    schedule_interval: '⏱️ Định kỳ'
  };

  const STATUS_META = {
    done: { icon: '✅', label: 'Hoàn thành', pill: 'pill-ok' },
    running: { icon: '⚡', label: 'Đang chạy', pill: 'pill-busy' },
    warning: { icon: '⚠️', label: 'Cảnh báo', pill: 'pill-warn' },
    error: { icon: '❌', label: 'Lỗi', pill: 'pill-off' },
    info: { icon: 'ℹ️', label: 'Ghi chú', pill: 'pill-blue' }
  };

  const state = {
    activeTabId: '',
    pollTimer: null,
    worklogEntries: [],
    dailyState: null,
    dailyLogsState: null,
    activeLogModalTaskId: '',
    worklogLoaded: false,
    dailyLoaded: false
  };

  function esc(val) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(val);
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escAttr(val) {
    if (typeof window.escapeJsAttr === 'function') return window.escapeJsAttr(val);
    return String(val ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/"/g, '&quot;')
      .replace(/\r?\n/g, ' ');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return String(iso);
    }
  }

  function fmtDuration(ms) {
    const n = Number(ms) || 0;
    if (n <= 0) return '';
    if (n < 1000) return `${n}ms`;
    const sec = n / 1000;
    if (sec < 60) return `${sec.toFixed(1)}s`;
    const min = Math.floor(sec / 60);
    const remSec = Math.round(sec % 60);
    return `${min}p${remSec ? ` ${remSec}s` : ''}`;
  }

  function localDateKey(d = new Date()) {
    const dt = d instanceof Date ? d : new Date(d);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      cache: 'no-store',
      ...opts,
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function getMeshNodes() {
    const m = typeof window.getTunLinkMeshData === 'function' ? window.getTunLinkMeshData() : null;
    return Array.isArray(m?.nodes) ? m.nodes : [];
  }

  // =========================================================================
  // 1. DEDICATED WORKLOG PAGE (/worklog)
  // =========================================================================
  function updateWorklogNavBadge(count) {
    const badge = document.getElementById('nav-worklog-badge');
    if (!badge) return;
    const n = Number(count) || 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.toggle('hidden', n <= 0);
  }

  function renderWorklogKpis(entries) {
    const grid = document.getElementById('wlp-kpi-grid');
    if (!grid) return;
    const today = localDateKey();
    let todayCount = 0;
    let doneCount = 0;
    let issueCount = 0;

    for (const e of entries) {
      if (e.createdAt && localDateKey(e.createdAt) === today) todayCount += 1;
      if (e.status === 'done' || !e.status) doneCount += 1;
      if (e.status === 'error' || e.status === 'warning') issueCount += 1;
    }

    grid.innerHTML = `
      <div class="wld-kpi-card is-primary">
        <span class="wld-kpi-label">📋 Tổng báo cáo</span>
        <span class="wld-kpi-val">${entries.length}</span>
        <span class="wld-kpi-sub">Đã đồng bộ toàn cụm</span>
      </div>
      <div class="wld-kpi-card">
        <span class="wld-kpi-label">📌 Ghi nhận hôm nay</span>
        <span class="wld-kpi-val">${todayCount}</span>
        <span class="wld-kpi-sub">${esc(today)}</span>
      </div>
      <div class="wld-kpi-card is-ok">
        <span class="wld-kpi-label">✅ Hoàn thành</span>
        <span class="wld-kpi-val">${doneCount}</span>
        <span class="wld-kpi-sub">Tác vụ kết thúc tốt</span>
      </div>
      <div class="wld-kpi-card ${issueCount > 0 ? 'is-warn' : ''}">
        <span class="wld-kpi-label">⚠️ Lỗi / Cảnh báo</span>
        <span class="wld-kpi-val">${issueCount}</span>
        <span class="wld-kpi-sub">${issueCount > 0 ? 'Cần kiểm tra lại' : 'Không có lỗi'}</span>
      </div>
    `;
  }

  function populateWorklogNodeSelect(entries) {
    const sel = document.getElementById('wlp-filter-node');
    if (!sel || document.activeElement === sel) return;
    const prev = sel.value;
    const names = Array.from(new Set(entries.map((e) => e.nodeName).filter(Boolean)));
    sel.innerHTML = [
      '<option value="">Tất cả máy &amp; AI</option>',
      ...names.map((n) => `<option value="${esc(n)}">🖥️ ${esc(n)}</option>`)
    ].join('');
    if (prev && names.includes(prev)) sel.value = prev;
  }

  function renderWorklogPage() {
    const listEl = document.getElementById('wlp-list');
    if (!listEl) return;

    const entries = state.worklogEntries || [];
    updateWorklogNavBadge(entries.length);
    renderWorklogKpis(entries);
    populateWorklogNodeSelect(entries);

    const search = String(document.getElementById('wlp-search')?.value || '').trim().toLowerCase();
    const nodeVal = document.getElementById('wlp-filter-node')?.value || '';
    const statusVal = document.getElementById('wlp-filter-status')?.value || '';
    const rangeVal = document.getElementById('wlp-filter-range')?.value || 'all';

    const todayKey = localDateKey();
    const nowMs = Date.now();
    const filtered = entries.filter((e) => {
      if (nodeVal && e.nodeName !== nodeVal) return false;
      if (statusVal && e.status !== statusVal) return false;
      if (rangeVal === 'today') {
        if (!e.createdAt || localDateKey(e.createdAt) !== todayKey) return false;
      } else if (rangeVal === '7d') {
        const ts = e.createdAt ? new Date(e.createdAt).getTime() : 0;
        if (!ts || nowMs - ts > 7 * 86400000) return false;
      } else if (rangeVal === '30d') {
        const ts = e.createdAt ? new Date(e.createdAt).getTime() : 0;
        if (!ts || nowMs - ts > 30 * 86400000) return false;
      }
      if (search) {
        const hay = [
          e.title,
          e.report,
          e.nodeName,
          e.agent,
          e.model,
          e.engine,
          e.projectName,
          ...(Array.isArray(e.modifiedFiles) ? e.modifiedFiles : [])
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      listEl.innerHTML = '<p class="muted small-text">Chưa có bản ghi Log công việc nào phù hợp bộ lọc. Khi AI hoàn tất công việc (hoặc gửi báo cáo qua <code>POST /api/worklog/report</code>), báo cáo sẽ xuất hiện tại đây.</p>';
      return;
    }

    listEl.innerHTML = filtered.map((e) => {
      const st = STATUS_META[e.status || 'done'] || STATUS_META.done;
      const when = fmtDateTime(e.createdAt);
      const dur = fmtDuration(e.durationMs);
      const filesHtml = Array.isArray(e.modifiedFiles) && e.modifiedFiles.length > 0
        ? `<div class="wld-entry-files">${e.modifiedFiles.map((f) => `<code>${esc(f)}</code>`).join('')}</div>`
        : '';
      return `
        <article class="wld-entry status-${esc(e.status || 'done')}">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill ${st.pill}">${st.icon} ${esc(st.label)}</span>
              <span class="wld-entry-title">${esc(e.title)}</span>
            </div>
            <button type="button" class="btn btn-ghost btn-xs" title="Xóa log này" onclick="TunLinkWorklogDaily.deleteWorklogEntry('${escAttr(e.id)}')">🗑️</button>
          </div>
          <div class="wld-entry-meta">
            <span>🖥️ <strong>${esc(e.nodeName || 'Node')}</strong></span>
            <span>🤖 ${esc(e.agent || e.model || e.engine || 'AI Agent')}</span>
            ${e.projectName ? `<span>📁 ${esc(e.projectName)}</span>` : ''}
            <span>🕒 ${esc(when)}${dur ? ` • ⏱️ ${esc(dur)}` : ''}</span>
            ${e.source ? `<span>📌 ${esc(e.source)}</span>` : ''}
          </div>
          ${e.report ? `<div class="wld-entry-body">${esc(e.report)}</div>` : ''}
          ${filesHtml}
        </article>`;
    }).join('');
  }

  async function loadWorklogPage() {
    try {
      const data = await apiJson('/api/worklog?limit=200');
      state.worklogEntries = Array.isArray(data.entries) ? data.entries : [];
      state.worklogLoaded = true;
      renderWorklogPage();
    } catch (err) {
      const listEl = document.getElementById('wlp-list');
      if (listEl) listEl.innerHTML = `<p class="muted small-text">❌ Không tải được Log công việc: ${esc(err.message)}</p>`;
    }
  }

  async function deleteWorklogEntry(id) {
    try {
      await apiJson(`/api/worklog/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('🗑️ Đã xóa báo cáo khỏi Log công việc.');
      await loadWorklogPage();
      if (typeof window.fetchMesh === 'function') window.fetchMesh();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  // =========================================================================
  // 2. DEDICATED DAILY TASK PAGE & DEDICATED DAILY REPORT LOG (/daily)
  // =========================================================================
  function updateDailyNavBadge(dt) {
    const badge = document.getElementById('nav-daily-badge');
    if (!badge || !dt) return;
    const running = Number(dt.status?.runningDailyCount) || 0;
    const enabled = Number(dt.status?.enabledCount) || 0;
    const count = running > 0 ? running : enabled;
    badge.textContent = running > 0 ? `⚡${running}` : String(count);
    badge.classList.toggle('hidden', count <= 0);
  }

  function renderDailyKpis(dt, logsState) {
    const grid = document.getElementById('dtp-kpi-grid');
    if (!grid) return;
    const tasks = dt?.tasks || [];
    const enabledCount = tasks.filter((t) => t.enabled).length;
    const runningCount = Number(dt?.status?.runningDailyCount) || 0;
    const ts = logsState?.todaySummary || { total: 0, done: 0, error: 0, warning: 0 };
    const issueToday = (Number(ts.error) || 0) + (Number(ts.warning) || 0);
    const st = dt?.status || {};
    const clusterText = st.isClusterIdle
      ? `💤 Rảnh ${st.idleForMin || 0}p (${st.idleNodeCount || 0}/${st.onlineNodeCount || 0} máy)`
      : `⚙️ Đang bận / Hoạt động (${st.idleNodeCount || 0}/${st.onlineNodeCount || 0} rảnh)`;

    grid.innerHTML = `
      <div class="wld-kpi-card is-primary">
        <span class="wld-kpi-label">📅 Daily Task đang bật</span>
        <span class="wld-kpi-val">${enabledCount} / ${tasks.length}</span>
        <span class="wld-kpi-sub">${runningCount > 0 ? `⚡ ${runningCount} tác vụ đang chạy` : 'Sẵn sàng theo lịch'}</span>
      </div>
      <div class="wld-kpi-card">
        <span class="wld-kpi-label">📊 Báo cáo / Lượt hôm nay</span>
        <span class="wld-kpi-val">${ts.total || 0}</span>
        <span class="wld-kpi-sub">${esc(logsState?.todayKey || localDateKey())}</span>
      </div>
      <div class="wld-kpi-card is-ok">
        <span class="wld-kpi-label">✅ Hoàn thành hôm nay</span>
        <span class="wld-kpi-val">${ts.done || 0}</span>
        <span class="wld-kpi-sub">Tình trạng đạt</span>
      </div>
      <div class="wld-kpi-card ${issueToday > 0 ? 'is-danger' : ''}">
        <span class="wld-kpi-label">❌ Lỗi / Cảnh báo hôm nay</span>
        <span class="wld-kpi-val">${issueToday}</span>
        <span class="wld-kpi-sub">${issueToday > 0 ? 'Xem chi tiết trong Log bên dưới' : 'Không ghi nhận lỗi'}</span>
      </div>
      <div class="wld-kpi-card">
        <span class="wld-kpi-label">🖥️ Cụm máy hiện tại</span>
        <span class="wld-kpi-val" style="font-size:0.96rem;padding-top:4px;">${esc(clusterText)}</span>
        <span class="wld-kpi-sub">Giờ máy chủ: ${esc(st.nowTime || '—')}</span>
      </div>
    `;
  }

  function renderDailyTasksOverview() {
    const dt = state.dailyState;
    const grid = document.getElementById('dtp-tasks-grid');
    const countLabel = document.getElementById('dtp-tasks-count-label');
    const masterChk = document.getElementById('dtp-scheduler-toggle');
    if (!grid || !dt) return;

    if (masterChk) masterChk.checked = Boolean(dt.settings?.schedulerEnabled);

    const tasks = dt.tasks || [];
    const search = String(document.getElementById('dtp-search')?.value || '').trim().toLowerCase();
    const scopeVal = document.getElementById('dtp-filter-scope')?.value || '';
    const stateVal = document.getElementById('dtp-filter-state')?.value || '';

    const nodesMap = new Map(getMeshNodes().map((n) => [n.nodeId, n.nodeName || n.nodeId]));

    const filtered = tasks.filter((t) => {
      const scope = t.projectId ? 'project' : 'machines';
      if (scopeVal && scope !== scopeVal) return false;
      if (stateVal === 'enabled' && !t.enabled) return false;
      if (stateVal === 'disabled' && t.enabled) return false;
      if (stateVal === 'running' && t.lastStatus !== 'running') return false;
      if (search) {
        const hay = [t.title, t.prompt, t.projectName, t.hostNodeName, ...(t.targetNodeIds || []).map((id) => nodesMap.get(id) || id)].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    if (countLabel) {
      countLabel.textContent = `Hiển thị ${filtered.length}/${tasks.length} Daily Tasks • Bấm "📊 Xem Log" trên từng task để lọc báo cáo riêng của task đó.`;
    }

    if (filtered.length === 0) {
      grid.innerHTML = '<p class="muted small-text">Chưa có Daily Task nào phù hợp bộ lọc. Bấm <strong>➕ Tạo Daily Task</strong> để thêm công việc tự động hàng ngày.</p>';
      return;
    }

    grid.innerHTML = filtered.map((t) => {
      const isRunning = t.lastStatus === 'running';
      const isProject = Boolean(t.projectId);
      const targetNames = (t.targetNodeIds || []).map((id) => nodesMap.get(id) || id);
      const scopeChip = isProject
        ? `<span class="dtp-chip is-active">📁 ${esc(t.projectName || t.projectId)}${t.hostNodeName ? ` (${esc(t.hostNodeName)})` : ''}</span>`
        : `<span class="dtp-chip">🖥️ ${targetNames.length > 0 ? esc(targetNames.join(', ')) : 'Tự chọn máy phù hợp'}</span>`;
      const condChips = (t.conditions || []).map((c) => `<span class="dtp-chip">${esc(CONDITION_LABELS[c] || c)}</span>`).join('');
      const lastSt = STATUS_META[t.lastStatus || 'info'] || STATUS_META.info;
      const lastWhen = t.lastRunAt ? fmtDateTime(t.lastRunAt) : 'Chưa chạy';
      const limitStr = t.maxRunsPerDay > 0 ? `${t.runsToday || 0}/${t.maxRunsPerDay}` : `${t.runsToday || 0}/∞`;

      return `
        <article class="dtp-task-card ${t.enabled ? 'is-enabled' : 'is-disabled'} ${isRunning ? 'is-running' : ''}">
          <div class="dtp-task-head">
            <div class="dtp-task-title-row">
              <input type="checkbox" class="dtp-task-toggle" ${t.enabled ? 'checked' : ''} title="${t.enabled ? 'Tắt Daily Task' : 'Bật Daily Task'}" onchange="TunLinkWorklogDaily.toggleTask('${escAttr(t.id)}', this.checked)" />
              <div style="min-width:0;">
                <div class="dtp-task-title">${esc(t.title)}</div>
                <div class="muted small-text" style="margin-top:2px;">
                  🕒 ${esc(t.startTime)}–${esc(t.endTime)} • 🔁 Hôm nay: <strong>${esc(limitStr)}</strong> lượt (Tổng ${Number(t.totalRuns) || 0})
                </div>
              </div>
            </div>
            <span class="pill ${t.enabled ? (isRunning ? 'pill-busy' : 'pill-ok') : 'pill-off'}">
              ${isRunning ? '⚡ Đang chạy' : (t.enabled ? '🟢 Đang bật' : '⏸️ Tạm ngưng')}
            </span>
          </div>

          <div class="dtp-task-prompt" title="${esc(t.prompt)}">${esc(t.prompt)}</div>

          <div class="dtp-chip-row">
            ${scopeChip}
            ${condChips}
          </div>

          <div class="dtp-readiness-line">
            <span>📡 ${esc(t.diagnosticReason || t.readinessText || 'Sẵn sàng')}</span>
            <span class="muted">Lần cuối: ${t.lastRunAt ? `${lastSt.icon} ${esc(lastWhen)}` : 'Chưa chạy'}</span>
          </div>

          ${t.lastOutputPreview ? `<div class="dtp-last-preview">${esc(t.lastOutputPreview)}</div>` : ''}

          <div class="dtp-task-foot">
            <div class="btn-group">
              <button type="button" class="btn btn-accent btn-xs" ${isRunning ? 'disabled' : ''} onclick="TunLinkWorklogDaily.runTask('${escAttr(t.id)}')">▶ Chạy ngay</button>
              <button type="button" class="btn btn-secondary btn-xs" onclick="TunLinkWorklogDaily.openTaskLogsModal('${escAttr(t.id)}')">📊 Xem Log</button>
              ${t.enabled
                ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="TunLinkWorklogDaily.toggleTask('${escAttr(t.id)}', false)">⏸️ Tạm ngưng</button>`
                : `<button type="button" class="btn btn-primary btn-xs" onclick="TunLinkWorklogDaily.toggleTask('${escAttr(t.id)}', true)">▶️ Tiếp tục</button>`}
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-ghost btn-xs" onclick="TunLinkWorklogDaily.editTask('${escAttr(t.id)}')">✏️ Sửa</button>
              <button type="button" class="btn btn-ghost btn-xs" title="Chuyển vào Thùng rác (giữ 7 ngày)" onclick="TunLinkWorklogDaily.deleteTask('${escAttr(t.id)}')">🗑️ Xóa</button>
            </div>
          </div>
        </article>`;
    }).join('');
  }

  function populateDailyTaskSelectors(tasks) {
    const filterSel = document.getElementById('dtp-log-filter-task');
    const reportSel = document.getElementById('dtp-lr-task');
    const list = Array.isArray(tasks) ? tasks : [];

    if (filterSel && document.activeElement !== filterSel) {
      const prev = filterSel.value;
      filterSel.innerHTML = [
        '<option value="">Tất cả Daily Tasks</option>',
        ...list.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`)
      ].join('');
      if (prev && list.some((t) => t.id === prev)) filterSel.value = prev;
    }

    if (reportSel && document.activeElement !== reportSel) {
      const prev = reportSel.value;
      reportSel.innerHTML = [
        '<option value="">— Báo cáo tổng hợp / Chung —</option>',
        ...list.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`)
      ].join('');
      if (prev && list.some((t) => t.id === prev)) reportSel.value = prev;
    }
  }

  function updateDailyLogActiveTaskChip(tasks) {
    const chip = document.getElementById('dtp-log-active-task-chip');
    const taskId = document.getElementById('dtp-log-filter-task')?.value || '';
    if (!chip) return;
    if (!taskId) {
      chip.classList.add('hidden');
      chip.innerHTML = '';
      return;
    }
    const found = (tasks || []).find((t) => t.id === taskId);
    const label = found ? found.title : taskId;
    chip.classList.remove('hidden');
    chip.innerHTML = `🔍 Đang lọc: <span>${esc(label.slice(0, 42))}</span> <button type="button" class="btn btn-ghost btn-xs" style="padding:0 5px;" onclick="TunLinkWorklogDaily.filterDailyLogsByTask('')">✕</button>`;
  }

  function renderDailyLogsSection() {
    const listEl = document.getElementById('dtp-logs-list');
    const summaryBar = document.getElementById('dtp-log-day-summary');
    const ls = state.dailyLogsState;
    const tasks = state.dailyState?.tasks || [];
    if (!listEl) return;

    populateDailyTaskSelectors(tasks);
    updateDailyLogActiveTaskChip(tasks);

    const dateMode = document.getElementById('dtp-log-filter-date-mode')?.value || 'all';
    const customDateEl = document.getElementById('dtp-log-filter-date');
    if (customDateEl) {
      customDateEl.classList.toggle('hidden', dateMode !== 'custom');
      if (dateMode === 'custom' && !customDateEl.value) {
        customDateEl.value = ls?.todayKey || localDateKey();
      }
    }

    const wantedDate = dateMode === 'today'
      ? (ls?.todayKey || localDateKey())
      : (dateMode === 'custom' ? (customDateEl?.value || '') : '');
    const wantedTask = document.getElementById('dtp-log-filter-task')?.value || '';
    const wantedStatus = document.getElementById('dtp-log-filter-status')?.value || '';
    const search = String(document.getElementById('dtp-log-search')?.value || '').trim().toLowerCase();

    const allLogs = ls?.logs || [];
    const filtered = allLogs.filter((r) => {
      if (wantedDate && r.dateKey !== wantedDate) return false;
      if (wantedTask && r.taskId !== wantedTask) return false;
      if (wantedStatus && r.status !== wantedStatus) return false;
      if (search) {
        const hay = [r.taskTitle, r.summary, r.report, r.targetNodeName, r.projectName, r.triggerLabel, r.triggerDetail].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    if (summaryBar) {
      let cDone = 0; let cRun = 0; let cWarn = 0; let cErr = 0; let cInfo = 0;
      for (const r of filtered) {
        if (r.status === 'done') cDone += 1;
        else if (r.status === 'running') cRun += 1;
        else if (r.status === 'warning') cWarn += 1;
        else if (r.status === 'error') cErr += 1;
        else cInfo += 1;
      }
      const dateLabel = wantedDate ? `Ngày ${wantedDate}` : 'Tất cả các ngày';
      summaryBar.innerHTML = `
        <div><strong>📅 ${esc(dateLabel)}:</strong> ${filtered.length} bản ghi báo cáo</div>
        <div class="dtp-log-summary-pills">
          <span class="pill pill-ok">✅ ${cDone}</span>
          ${cRun > 0 ? `<span class="pill pill-busy">⚡ ${cRun}</span>` : ''}
          ${cWarn > 0 ? `<span class="pill pill-warn">⚠️ ${cWarn}</span>` : ''}
          <span class="pill ${cErr > 0 ? 'pill-off' : 'pill-idle'}">❌ ${cErr}</span>
          ${cInfo > 0 ? `<span class="pill pill-blue">ℹ️ ${cInfo}</span>` : ''}
        </div>
      `;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = '<p class="muted small-text">Chưa có log báo cáo nào cho bộ lọc hiện tại. Khi Daily Task tự động chạy hoặc bạn bấm <strong>📝 Ghi báo cáo ngày</strong>, báo cáo tình trạng công việc hàng ngày sẽ lưu riêng tại đây.</p>';
      return;
    }

    listEl.innerHTML = filtered.map((r) => {
      const st = STATUS_META[r.status || 'done'] || STATUS_META.done;
      const dur = fmtDuration(r.durationMs);
      const bodyText = (r.report && r.report !== r.summary)
        ? r.report
        : (r.summary || r.report || '');
      return `
        <article class="wld-entry status-${esc(r.status || 'done')}">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill ${st.pill}">${st.icon} ${esc(st.label)}</span>
              <span class="wld-entry-title">${esc(r.taskTitle || 'Daily Task')}</span>
              ${r.dateKey ? `<span class="dtp-chip">📅 ${esc(r.dateKey)}</span>` : ''}
            </div>
            <button type="button" class="btn btn-ghost btn-xs" title="Xóa log Daily Task này" onclick="TunLinkWorklogDaily.deleteDailyLog('${escAttr(r.id)}')">🗑️</button>
          </div>
          <div class="wld-entry-meta">
            <span>${esc(r.triggerLabel || '📅 Daily Task')}</span>
            ${r.targetNodeName ? `<span>🖥️ ${esc(r.targetNodeName)}</span>` : ''}
            ${r.projectName ? `<span>📁 ${esc(r.projectName)}</span>` : ''}
            <span>🕒 Bắt đầu: ${esc(fmtDateTime(r.startedAt))}${r.finishedAt ? ` • Xong: ${esc(fmtDateTime(r.finishedAt))}` : ''}${dur ? ` • ⏱️ ${esc(dur)}` : ''}</span>
          </div>
          ${r.triggerDetail ? `<div class="muted small-text">↳ Ngữ cảnh kích hoạt: ${esc(r.triggerDetail)}</div>` : ''}
          ${bodyText ? `<div class="wld-entry-body">${esc(bodyText)}</div>` : ''}
        </article>`;
    }).join('');
  }

  function renderDailyTrash() {
    const trash = Array.isArray(state.dailyState?.trash) ? state.dailyState.trash : [];
    const btn = document.getElementById('btn-dtp-toggle-trash');
    const listEl = document.getElementById('dtp-trash-list');
    if (btn) {
      btn.textContent = `🗑️ Thùng rác (${trash.length})`;
    }
    if (!listEl) return;
    if (trash.length === 0) {
      listEl.innerHTML = '<p class="muted small-text">Thùng rác đang trống. Khi bạn xóa một Daily Task, tác vụ đó sẽ được lưu tại đây 7 ngày để khôi phục nếu cần.</p>';
      return;
    }
    listEl.innerHTML = trash.map((t) => {
      const remDays = Number(t.remainingDays) || 0;
      const remLabel = remDays > 0 ? `⏳ Còn ${remDays} ngày` : '⏳ Sắp tự xóa';
      return `
        <article class="wld-entry dtp-trash-item">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill pill-off">🗑️ Đã xóa</span>
              <span class="wld-entry-title">${esc(t.title)}</span>
              <span class="dtp-chip">${esc(remLabel)}</span>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-accent btn-xs" onclick="TunLinkWorklogDaily.restoreTask('${escAttr(t.id)}')">♻️ Khôi phục</button>
              <button type="button" class="btn btn-danger btn-xs" onclick="TunLinkWorklogDaily.purgeTrashTask('${escAttr(t.id)}')">🗑️ Xóa vĩnh viễn</button>
            </div>
          </div>
          <div class="wld-entry-meta">
            <span>🕒 Đã xóa lúc: ${esc(fmtDateTime(t.deletedAt))}</span>
            <span>⏰ Tự xóa vĩnh viễn: ${esc(fmtDateTime(t.expiresAt))}</span>
            <span>🕒 Khung giờ: ${esc(t.startTime)}–${esc(t.endTime)}</span>
          </div>
          ${t.prompt ? `<div class="dtp-task-prompt">${esc(t.prompt)}</div>` : ''}
        </article>`;
    }).join('');
  }

  function renderTaskLogsModalBody(taskId) {
    const titleEl = document.getElementById('dtp-tlm-title');
    const subEl = document.getElementById('dtp-tlm-sub');
    const bodyEl = document.getElementById('dtp-tlm-body');
    if (!bodyEl) return;

    const tasks = state.dailyState?.tasks || [];
    const task = tasks.find((t) => t.id === taskId) || (state.dailyState?.trash || []).find((t) => t.id === taskId);
    const logs = (state.dailyLogsState?.logs || []).filter((r) => r.taskId === taskId);
    const todayKey = state.dailyLogsState?.todayKey || localDateKey();
    const todayLogs = logs.filter((r) => r.dateKey === todayKey);
    const doneCnt = logs.filter((r) => r.status === 'done').length;
    const errCnt = logs.filter((r) => r.status === 'error' || r.status === 'warning').length;

    if (titleEl) titleEl.textContent = `📊 Log: ${task?.title || taskId}`;
    if (subEl) subEl.textContent = `Tổng ${logs.length} bản ghi • Hôm nay: ${todayLogs.length} • ✅ ${doneCnt} hoàn thành • ⚠️/❌ ${errCnt} lỗi/cảnh báo`;

    if (logs.length === 0) {
      bodyEl.innerHTML = `
        <p class="muted small-text">Chưa có log báo cáo nào cho Daily Task <strong>${esc(task?.title || taskId)}</strong>.</p>
        <p class="muted small-text">Bạn có thể bấm <strong>📝 Ghi báo cáo</strong> ở góc trên hoặc chạy thử tác vụ này để bắt đầu ghi nhận log hàng ngày.</p>
      `;
      return;
    }

    bodyEl.innerHTML = logs.map((r) => {
      const st = STATUS_META[r.status || 'done'] || STATUS_META.done;
      const dur = fmtDuration(r.durationMs);
      const bodyText = (r.report && r.report !== r.summary) ? r.report : (r.summary || r.report || '');
      return `
        <article class="wld-entry status-${esc(r.status || 'done')}">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill ${st.pill}">${st.icon} ${esc(st.label)}</span>
              ${r.dateKey ? `<span class="dtp-chip">📅 ${esc(r.dateKey)}</span>` : ''}
              <span class="muted small-text">${esc(r.triggerLabel || '📅 Daily Task')}</span>
            </div>
            <button type="button" class="btn btn-ghost btn-xs" title="Xóa log này" onclick="TunLinkWorklogDaily.deleteDailyLog('${escAttr(r.id)}')">🗑️</button>
          </div>
          <div class="wld-entry-meta">
            ${r.targetNodeName ? `<span>🖥️ ${esc(r.targetNodeName)}</span>` : ''}
            ${r.projectName ? `<span>📁 ${esc(r.projectName)}</span>` : ''}
            <span>🕒 ${esc(fmtDateTime(r.startedAt))}${r.finishedAt ? ` → ${esc(fmtDateTime(r.finishedAt))}` : ''}${dur ? ` • ⏱️ ${esc(dur)}` : ''}</span>
          </div>
          ${r.triggerDetail ? `<div class="muted small-text">↳ ${esc(r.triggerDetail)}</div>` : ''}
          ${bodyText ? `<div class="wld-entry-body">${esc(bodyText)}</div>` : ''}
        </article>`;
    }).join('');
  }

  async function openTaskLogsModal(taskId) {
    state.activeLogModalTaskId = String(taskId || '').trim();
    const filterSel = document.getElementById('dtp-log-filter-task');
    if (filterSel && state.activeLogModalTaskId) {
      filterSel.value = state.activeLogModalTaskId;
      renderDailyLogsSection();
    }
    if (!state.dailyLogsState) {
      await loadDailyTasksPage();
    }
    renderTaskLogsModalBody(state.activeLogModalTaskId);
    document.getElementById('dtp-task-logs-modal')?.classList.remove('hidden');
  }

  function closeTaskLogsModal() {
    state.activeLogModalTaskId = '';
    document.getElementById('dtp-task-logs-modal')?.classList.add('hidden');
  }

  async function loadDailyTasksPage() {
    try {
      const [dt, logsState] = await Promise.all([
        apiJson('/api/chat/daily-tasks'),
        apiJson('/api/chat/daily-tasks/logs?limit=200')
      ]);
      state.dailyState = dt;
      state.dailyLogsState = logsState;
      state.dailyLoaded = true;
      updateDailyNavBadge(dt);
      renderDailyKpis(dt, logsState);
      renderDailyTasksOverview();
      renderDailyTrash();
      renderDailyLogsSection();
      if (state.activeLogModalTaskId) {
        renderTaskLogsModalBody(state.activeLogModalTaskId);
      }
    } catch (err) {
      const grid = document.getElementById('dtp-tasks-grid');
      if (grid) grid.innerHTML = `<p class="muted small-text">❌ Không tải được Daily Tasks: ${esc(err.message)}</p>`;
    }
  }

  // Daily Task CRUD & Log actions
  async function toggleTask(id, enabled) {
    try {
      const data = await apiJson('/api/chat/daily-tasks/toggle', {
        method: 'POST',
        body: JSON.stringify({ id, enabled })
      });
      state.dailyState = data.dailyTasks || state.dailyState;
      updateDailyNavBadge(state.dailyState);
      renderDailyKpis(state.dailyState, state.dailyLogsState);
      renderDailyTasksOverview();
      toast(enabled ? '▶️ Đã tiếp tục Daily Task.' : '⏸️ Đã tạm ngưng Daily Task.');
    } catch (err) {
      toast(`❌ ${err.message}`);
      loadDailyTasksPage();
    }
  }

  async function runTask(id) {
    try {
      toast('⚡ Đang kích hoạt Daily Task...');
      const data = await apiJson('/api/chat/daily-tasks/run', {
        method: 'POST',
        body: JSON.stringify({ id, triggerDetail: 'Chạy thủ công từ trang Daily Task' })
      });
      state.dailyState = data.dailyTasks || state.dailyState;
      toast('✅ Đã gửi Daily Task vào hàng đợi xử lý.');
      await loadDailyTasksPage();
    } catch (err) {
      toast(`❌ ${err.message}`);
      await loadDailyTasksPage();
    }
  }

  async function deleteTask(id) {
    const task = (state.dailyState?.tasks || []).find((t) => t.id === id);
    if (!confirm(`Chuyển Daily Task "${task?.title || id}" vào Thùng rác?\n(Có thể khôi phục trong 7 ngày trước khi tự động xóa vĩnh viễn.)`)) return;
    try {
      const data = await apiJson('/api/chat/daily-tasks/delete', {
        method: 'POST',
        body: JSON.stringify({ id })
      });
      state.dailyState = data.dailyTasks || state.dailyState;
      toast('🗑️ Đã chuyển Daily Task vào Thùng rác (tự xóa sau 7 ngày).');
      await loadDailyTasksPage();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function restoreTask(id) {
    try {
      const data = await apiJson('/api/chat/daily-tasks/trash/restore', {
        method: 'POST',
        body: JSON.stringify({ id })
      });
      state.dailyState = data.dailyTasks || state.dailyState;
      toast('♻️ Đã khôi phục Daily Task từ Thùng rác!');
      await loadDailyTasksPage();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function purgeTrashTask(id = '') {
    const msg = id
      ? 'Xóa vĩnh viễn Daily Task này khỏi Thùng rác? Hành động này không thể hoàn tác.'
      : 'Dọn sạch toàn bộ Thùng rác Daily Task? Hành động này không thể hoàn tác.';
    if (!confirm(msg)) return;
    try {
      const data = await apiJson('/api/chat/daily-tasks/trash/purge', {
        method: 'POST',
        body: JSON.stringify({ id })
      });
      state.dailyState = data.dailyTasks || state.dailyState;
      toast(id ? '🗑️ Đã xóa vĩnh viễn Daily Task.' : `🧹 Đã dọn sạch ${Number(data.removedCount) || 0} mục trong Thùng rác.`);
      await loadDailyTasksPage();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function deleteDailyLog(runId) {
    try {
      const data = await apiJson(`/api/chat/daily-tasks/logs/${encodeURIComponent(runId)}`, {
        method: 'DELETE'
      });
      state.dailyLogsState = data.logsState || state.dailyLogsState;
      renderDailyKpis(state.dailyState, state.dailyLogsState);
      renderDailyLogsSection();
      if (state.activeLogModalTaskId) {
        renderTaskLogsModalBody(state.activeLogModalTaskId);
      }
      toast('🗑️ Đã xóa log Daily Task.');
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  function filterDailyLogsByTask(taskId) {
    const sel = document.getElementById('dtp-log-filter-task');
    if (sel) sel.value = taskId || '';
    renderDailyLogsSection();
    if (taskId) {
      document.getElementById('dtp-logs-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // Create / Edit Modal
  function syncFormCheckStates() {
    const form = document.getElementById('dtp-task-form');
    if (!form) return;
    form.querySelectorAll('.dtp-cond-card, .dtp-day-chip, .dtp-mach-tick').forEach((lbl) => {
      const inp = lbl.querySelector('input[type="checkbox"], input[type="radio"]');
      if (inp) lbl.classList.toggle('is-checked', Boolean(inp.checked));
    });
  }

  function updateModalScopeUi() {
    const isProj = Boolean(document.getElementById('dtp-scope-project')?.checked);
    document.getElementById('dtp-scope-project-box')?.classList.toggle('hidden', !isProj);
    document.getElementById('dtp-scope-machines-box')?.classList.toggle('hidden', isProj);
    syncFormCheckStates();
  }

  function populateModalSelectors(selectedNodeIds = [], selectedHostNodeId = '', selectedProjectId = '', nodesOverride = null) {
    const nodes = Array.isArray(nodesOverride) && nodesOverride.length > 0 ? nodesOverride : getMeshNodes();
    const computers = nodes.filter((n) => n.deviceType !== 'browser' && n.platform !== 'android');
    const machList = computers.length > 0 ? computers : nodes;

    const machBox = document.getElementById('dtp-f-machines-list');
    if (machBox) {
      const picked = new Set(Array.isArray(selectedNodeIds) ? selectedNodeIds : []);
      machBox.innerHTML = machList.length === 0
        ? '<span class="muted small-text">Chưa có máy nào kết nối.</span>'
        : machList.map((n) => {
            const ic = n.platform === 'linux' ? '🐧' : (n.platform === 'darwin' ? '🍎' : '💻');
            return `
              <label class="dtp-mach-tick">
                <input type="checkbox" name="dtp-target-node" value="${esc(n.nodeId)}" ${picked.has(n.nodeId) ? 'checked' : ''} />
                <span>${ic} ${esc(n.nodeName || n.nodeId)}</span>
              </label>`;
          }).join('');
    }

    const projSel = document.getElementById('dtp-f-project');
    if (projSel) {
      const opts = ['<option value="">— Chọn dự án cần gán —</option>'];
      for (const n of nodes) {
        for (const p of (n.projects || [])) {
          const val = JSON.stringify({
            hostNodeId: n.nodeId,
            hostNodeName: n.nodeName || n.nodeId,
            projectId: p.id,
            projectName: p.name,
            projectPath: p.path
          });
          opts.push(`<option value="${esc(val)}">📁 ${esc(n.nodeName || n.nodeId)} / ${esc(p.name)} (${esc(p.path)})</option>`);
        }
      }
      projSel.innerHTML = opts.join('');
      if (selectedHostNodeId && selectedProjectId) {
        const match = Array.from(projSel.options).find((o) => {
          if (!o.value) return false;
          try {
            const parsed = JSON.parse(o.value);
            return parsed.hostNodeId === selectedHostNodeId && parsed.projectId === selectedProjectId;
          } catch {
            return false;
          }
        });
        projSel.value = match ? match.value : '';
      } else {
        projSel.value = '';
      }
    }
  }

  async function openDailyTaskModal(task = null) {
    const normTime = (v, fb) => (window.TunLinkTimePicker24h ? window.TunLinkTimePicker24h.normalize(v, fb) : (v || fb));
    document.getElementById('dtp-modal-title').textContent = task ? `✏️ Sửa Daily Task: ${task.title}` : '📅 Tạo Daily Task mới';
    document.getElementById('dtp-f-id').value = task?.id || '';
    document.getElementById('dtp-f-title').value = task?.title || '';
    document.getElementById('dtp-f-priority').value = task?.priority || 'normal';
    document.getElementById('dtp-f-prompt').value = task?.prompt || '';
    document.getElementById('dtp-f-start').value = normTime(task?.startTime, '08:00');
    document.getElementById('dtp-f-end').value = normTime(task?.endTime, '22:00');
    document.getElementById('dtp-f-idle-min').value = String(task?.idleMinutes ?? 5);
    document.getElementById('dtp-f-cooldown').value = String(task?.cooldownMin ?? 60);
    document.getElementById('dtp-f-max-day').value = String(task?.maxRunsPerDay ?? 6);
    document.getElementById('dtp-f-mode').value = task?.mode || 'auto';
    document.getElementById('dtp-f-enabled').checked = task ? Boolean(task.enabled) : true;

    const days = Array.isArray(task?.daysOfWeek) ? task.daysOfWeek : [0, 1, 2, 3, 4, 5, 6];
    document.querySelectorAll('#dtp-f-days input[type="checkbox"]').forEach((chk) => {
      chk.checked = days.includes(Number(chk.value));
    });

    const conds = Array.isArray(task?.conditions) ? task.conditions : ['machines_idle'];
    document.querySelectorAll('input[name="dtp-cond"]').forEach((chk) => {
      chk.checked = conds.includes(chk.value);
    });

    const isProj = Boolean(task?.projectId);
    const rProj = document.getElementById('dtp-scope-project');
    const rMach = document.getElementById('dtp-scope-machines');
    if (rProj) rProj.checked = isProj;
    if (rMach) rMach.checked = !isProj;

    const ticked = Array.isArray(task?.targetNodeIds)
      ? task.targetNodeIds
      : (task?.targetNodeId ? [task.targetNodeId] : []);

    let nodes = getMeshNodes();
    if (nodes.length === 0) {
      try {
        const res = await apiJson('/api/mesh/nodes');
        if (Array.isArray(res?.nodes)) nodes = res.nodes;
      } catch {}
    }

    populateModalSelectors(ticked, task?.hostNodeId || '', task?.projectId || '', nodes);
    updateModalScopeUi();
    syncFormCheckStates();
    if (window.TunLinkTimePicker24h) {
      window.TunLinkTimePicker24h.enhance(document.getElementById('dtp-task-modal'));
    }
    document.getElementById('dtp-task-modal')?.classList.remove('hidden');
  }

  function closeDailyTaskModal() {
    document.getElementById('dtp-task-modal')?.classList.add('hidden');
  }

  function editTask(id) {
    const task = (state.dailyState?.tasks || []).find((t) => t.id === id);
    if (!task) return;
    openDailyTaskModal(task);
  }

  // =========================================================================
  // 3. EVENT WIRING & TAB LIFECYCLE
  // =========================================================================
  function startPoll() {
    stopPoll();
    state.pollTimer = setInterval(() => {
      if (state.activeTabId === 'tab-daily-tasks') loadDailyTasksPage();
      else if (state.activeTabId === 'tab-worklog') loadWorklogPage();
    }, 12000);
  }

  function stopPoll() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function onTabShown(tabId) {
    state.activeTabId = tabId;
    if (tabId === 'tab-worklog') {
      loadWorklogPage();
      startPoll();
    } else if (tabId === 'tab-daily-tasks') {
      loadDailyTasksPage();
      startPoll();
    } else {
      stopPoll();
    }
  }

  function onMeshUpdated(mesh) {
    if (Array.isArray(mesh?.worklog)) {
      updateWorklogNavBadge(mesh.worklog.length);
      if (state.activeTabId === 'tab-worklog') {
        loadWorklogPage();
      }
    }
    if (state.activeTabId === 'tab-daily-tasks' && state.dailyState) {
      renderDailyTasksOverview();
    }
  }

  function bindEvents() {
    // Worklog page events
    document.getElementById('btn-wlp-refresh')?.addEventListener('click', loadWorklogPage);
    document.getElementById('btn-wlp-toggle-form')?.addEventListener('click', () => {
      document.getElementById('wlp-add-card')?.classList.toggle('hidden');
    });
    document.getElementById('btn-wlp-close-form')?.addEventListener('click', () => {
      document.getElementById('wlp-add-card')?.classList.add('hidden');
    });
    document.getElementById('btn-wlp-settings')?.addEventListener('click', () => {
      if (typeof window.switchWorkspaceTab === 'function') window.switchWorkspaceTab('tab-security');
      setTimeout(() => {
        document.getElementById('storage-settings-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    });
    document.getElementById('btn-wlp-clear')?.addEventListener('click', async () => {
      if (!confirm('Xóa toàn bộ Log công việc AI?')) return;
      try {
        await apiJson('/api/worklog/clear', { method: 'POST' });
        toast('🧹 Đã xóa toàn bộ Log công việc AI.');
        await loadWorklogPage();
        if (typeof window.fetchMesh === 'function') window.fetchMesh();
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });
    ['wlp-search', 'wlp-filter-node', 'wlp-filter-status', 'wlp-filter-range'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener(id === 'wlp-search' ? 'input' : 'change', renderWorklogPage);
    });
    document.getElementById('wlp-add-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const titleEl = document.getElementById('wlp-add-title');
      const statusEl = document.getElementById('wlp-add-status');
      const projEl = document.getElementById('wlp-add-project');
      const reportEl = document.getElementById('wlp-add-report');
      const title = String(titleEl?.value || '').trim();
      const report = String(reportEl?.value || '').trim();
      if (!title || !report) return;
      try {
        await apiJson('/api/worklog/report', {
          method: 'POST',
          body: JSON.stringify({
            agent: 'Báo cáo thủ công',
            title,
            status: statusEl?.value || 'done',
            projectName: String(projEl?.value || '').trim(),
            report,
            source: 'manual'
          })
        });
        if (titleEl) titleEl.value = '';
        if (projEl) projEl.value = '';
        if (reportEl) reportEl.value = '';
        document.getElementById('wlp-add-card')?.classList.add('hidden');
        toast('✅ Đã lưu báo cáo vào Log công việc.');
        await loadWorklogPage();
        if (typeof window.fetchMesh === 'function') window.fetchMesh();
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });

    // Daily Task page events
    document.getElementById('btn-dtp-refresh')?.addEventListener('click', loadDailyTasksPage);
    document.getElementById('btn-dtp-create')?.addEventListener('click', () => openDailyTaskModal(null));
    document.getElementById('btn-dtp-tick')?.addEventListener('click', async () => {
      try {
        toast('⚡ Đang quét điều kiện kích hoạt Daily Task...');
        const data = await apiJson('/api/chat/daily-tasks/tick', { method: 'POST' });
        const count = data?.tickResult?.triggered?.length || 0;
        toast(count > 0 ? `⚡ Đã kích hoạt ${count} Daily Task!` : 'ℹ️ Hiện chưa có Daily Task nào thỏa điều kiện chạy ngay.');
        await loadDailyTasksPage();
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });
    document.getElementById('dtp-scheduler-toggle')?.addEventListener('change', async (e) => {
      try {
        const enabled = Boolean(e.target.checked);
        const data = await apiJson('/api/chat/daily-tasks/settings', {
          method: 'POST',
          body: JSON.stringify({ schedulerEnabled: enabled })
        });
        state.dailyState = data.dailyTasks || state.dailyState;
        toast(enabled ? '🟢 Đã bật lập lịch Daily Task tự động.' : '⏸️ Đã tạm tắt lập lịch Daily Task.');
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });

    ['dtp-search', 'dtp-filter-scope', 'dtp-filter-state'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener(id === 'dtp-search' ? 'input' : 'change', renderDailyTasksOverview);
    });

    // Daily Task dedicated log filters & report composer
    ['dtp-log-filter-date-mode', 'dtp-log-filter-date', 'dtp-log-filter-task', 'dtp-log-filter-status', 'dtp-log-search'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener(id === 'dtp-log-search' ? 'input' : 'change', renderDailyLogsSection);
    });

    document.getElementById('btn-dtp-toggle-report-form')?.addEventListener('click', () => {
      const form = document.getElementById('dtp-log-report-form');
      if (!form) return;
      form.classList.toggle('hidden');
      const filterTaskId = document.getElementById('dtp-log-filter-task')?.value || '';
      const formTaskSel = document.getElementById('dtp-lr-task');
      if (formTaskSel && filterTaskId) formTaskSel.value = filterTaskId;
    });
    document.getElementById('btn-dtp-cancel-report-form')?.addEventListener('click', () => {
      document.getElementById('dtp-log-report-form')?.classList.add('hidden');
    });

    document.getElementById('dtp-log-report-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const taskId = document.getElementById('dtp-lr-task')?.value || '';
      const status = document.getElementById('dtp-lr-status')?.value || 'done';
      const summaryEl = document.getElementById('dtp-lr-summary');
      const reportEl = document.getElementById('dtp-lr-report');
      const summary = String(summaryEl?.value || '').trim();
      const report = String(reportEl?.value || '').trim();
      if (!summary && !report) return;
      try {
        const data = await apiJson('/api/chat/daily-tasks/logs/report', {
          method: 'POST',
          body: JSON.stringify({ taskId, status, summary, report })
        });
        state.dailyLogsState = data.logsState || state.dailyLogsState;
        state.dailyState = data.dailyTasks || state.dailyState;
        if (summaryEl) summaryEl.value = '';
        if (reportEl) reportEl.value = '';
        document.getElementById('dtp-log-report-form')?.classList.add('hidden');
        renderDailyKpis(state.dailyState, state.dailyLogsState);
        renderDailyTasksOverview();
        renderDailyLogsSection();
        toast('✅ Đã lưu báo cáo vào Log riêng của Daily Task.');
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });

    document.getElementById('btn-dtp-clear-logs')?.addEventListener('click', async () => {
      const taskId = document.getElementById('dtp-log-filter-task')?.value || '';
      const dateMode = document.getElementById('dtp-log-filter-date-mode')?.value || 'all';
      const dateVal = dateMode === 'today' ? 'today' : (dateMode === 'custom' ? (document.getElementById('dtp-log-filter-date')?.value || '') : '');
      const scopeMsg = taskId || dateVal
        ? 'Xóa các log Daily Task đang được lọc?'
        : 'Xóa toàn bộ Log báo cáo Daily Task?';
      if (!confirm(scopeMsg)) return;
      try {
        const data = await apiJson('/api/chat/daily-tasks/logs/clear', {
          method: 'POST',
          body: JSON.stringify({ taskId, date: dateVal })
        });
        state.dailyLogsState = data.logsState || state.dailyLogsState;
        state.dailyState = data.dailyTasks || state.dailyState;
        renderDailyKpis(state.dailyState, state.dailyLogsState);
        renderDailyTasksOverview();
        renderDailyLogsSection();
        toast(`🧹 Đã xóa ${Number(data.removed) || 0} bản ghi log Daily Task.`);
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });

    // Modal events
    document.getElementById('btn-close-dtp-modal')?.addEventListener('click', closeDailyTaskModal);
    document.getElementById('btn-cancel-dtp-modal')?.addEventListener('click', closeDailyTaskModal);
    document.getElementById('dtp-task-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'dtp-task-modal') closeDailyTaskModal();
    });
    document.getElementById('dtp-scope-project')?.addEventListener('change', updateModalScopeUi);
    document.getElementById('dtp-scope-machines')?.addEventListener('change', updateModalScopeUi);
    document.getElementById('dtp-task-form')?.addEventListener('change', (e) => {
      if (e.target && (e.target.type === 'checkbox' || e.target.type === 'radio')) {
        if (e.target.name === 'dtp-scope') updateModalScopeUi();
        else syncFormCheckStates();
      }
    });
    document.getElementById('btn-dtp-tick-all')?.addEventListener('click', () => {
      document.querySelectorAll('input[name="dtp-target-node"]').forEach((c) => { c.checked = true; });
      syncFormCheckStates();
    });
    document.getElementById('btn-dtp-tick-none')?.addEventListener('click', () => {
      document.querySelectorAll('input[name="dtp-target-node"]').forEach((c) => { c.checked = false; });
      syncFormCheckStates();
    });
    document.querySelectorAll('.dtp-time-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = document.getElementById('dtp-f-start');
        const e = document.getElementById('dtp-f-end');
        if (s) s.value = btn.dataset.start || '08:00';
        if (e) e.value = btn.dataset.end || '22:00';
      });
    });

    document.getElementById('dtp-task-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('dtp-f-id')?.value || '';
      const title = String(document.getElementById('dtp-f-title')?.value || '').trim();
      const prompt = String(document.getElementById('dtp-f-prompt')?.value || '').trim();
      if (!title || !prompt) return;

      const isProj = Boolean(document.getElementById('dtp-scope-project')?.checked);
      let projectInfo = null;
      if (isProj) {
        const rawProj = document.getElementById('dtp-f-project')?.value || '';
        if (!rawProj) {
          toast('⚠️ Vui lòng chọn một Dự án hoặc chuyển sang phạm vi Theo Máy.');
          return;
        }
        try {
          projectInfo = JSON.parse(rawProj);
        } catch {
          toast('⚠️ Dữ liệu dự án không hợp lệ.');
          return;
        }
      }

      const targetNodeIds = isProj
        ? []
        : Array.from(document.querySelectorAll('input[name="dtp-target-node"]:checked')).map((c) => c.value);
      const conditions = Array.from(document.querySelectorAll('input[name="dtp-cond"]:checked')).map((c) => c.value);
      const daysOfWeek = Array.from(document.querySelectorAll('#dtp-f-days input[type="checkbox"]:checked')).map((c) => Number(c.value));

      const payload = {
        id: id || undefined,
        title,
        prompt,
        priority: document.getElementById('dtp-f-priority')?.value || 'normal',
        scope: isProj ? 'project' : 'machines',
        projectId: isProj ? (projectInfo?.projectId || '') : '',
        projectName: isProj ? (projectInfo?.projectName || '') : '',
        projectPath: isProj ? (projectInfo?.projectPath || '') : '',
        hostNodeId: isProj ? (projectInfo?.hostNodeId || '') : '',
        hostNodeName: isProj ? (projectInfo?.hostNodeName || '') : '',
        targetNodeIds,
        startTime: window.TunLinkTimePicker24h
          ? window.TunLinkTimePicker24h.normalize(document.getElementById('dtp-f-start')?.value, '08:00')
          : (document.getElementById('dtp-f-start')?.value || '08:00'),
        endTime: window.TunLinkTimePicker24h
          ? window.TunLinkTimePicker24h.normalize(document.getElementById('dtp-f-end')?.value, '22:00')
          : (document.getElementById('dtp-f-end')?.value || '22:00'),
        daysOfWeek: daysOfWeek.length > 0 ? daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
        conditions: conditions.length > 0 ? conditions : ['machines_idle'],
        idleMinutes: Number(document.getElementById('dtp-f-idle-min')?.value) || 5,
        cooldownMin: Number(document.getElementById('dtp-f-cooldown')?.value) || 60,
        maxRunsPerDay: Math.max(0, Number(document.getElementById('dtp-f-max-day')?.value) || 0),
        mode: document.getElementById('dtp-f-mode')?.value || 'auto',
        enabled: Boolean(document.getElementById('dtp-f-enabled')?.checked)
      };

      try {
        const data = await apiJson('/api/chat/daily-tasks/save', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        state.dailyState = data.dailyTasks || state.dailyState;
        closeDailyTaskModal();
        toast(id ? '✅ Đã cập nhật Daily Task.' : '✅ Đã tạo Daily Task mới.');
        await loadDailyTasksPage();
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    });

    // Trash section controls
    document.getElementById('btn-dtp-toggle-trash')?.addEventListener('click', () => {
      const sec = document.getElementById('dtp-trash-section');
      if (!sec) return;
      const willShow = sec.classList.contains('hidden');
      sec.classList.toggle('hidden', !willShow);
      renderDailyTrash();
      if (willShow) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('btn-dtp-close-trash')?.addEventListener('click', () => {
      document.getElementById('dtp-trash-section')?.classList.add('hidden');
    });
    document.getElementById('btn-dtp-empty-trash')?.addEventListener('click', () => purgeTrashTask(''));

    // Per-Task Log modal controls
    document.getElementById('btn-close-dtp-tlm')?.addEventListener('click', closeTaskLogsModal);
    document.getElementById('dtp-task-logs-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'dtp-task-logs-modal') closeTaskLogsModal();
    });
    document.getElementById('btn-dtp-tlm-jump')?.addEventListener('click', () => {
      const id = state.activeLogModalTaskId;
      closeTaskLogsModal();
      filterDailyLogsByTask(id);
    });
    document.getElementById('btn-dtp-tlm-add')?.addEventListener('click', () => {
      const id = state.activeLogModalTaskId;
      closeTaskLogsModal();
      const form = document.getElementById('dtp-log-report-form');
      if (form) form.classList.remove('hidden');
      const sel = document.getElementById('dtp-lr-task');
      if (sel && id) sel.value = id;
      document.getElementById('dtp-logs-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      document.getElementById('dtp-lr-summary')?.focus();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const tlm = document.getElementById('dtp-task-logs-modal');
      if (tlm && !tlm.classList.contains('hidden')) {
        closeTaskLogsModal();
        return;
      }
      const tm = document.getElementById('dtp-task-modal');
      if (tm && !tm.classList.contains('hidden')) {
        closeDailyTaskModal();
      }
    });
  }

  bindEvents();

  window.TunLinkWorklogDaily = {
    onTabShown,
    onMeshUpdated,
    loadWorklogPage,
    loadDailyTasksPage,
    openDailyTaskModal,
    openTaskLogsModal,
    closeTaskLogsModal,
    filterDailyLogsByTask,
    toggleTask,
    runTask,
    editTask,
    deleteTask,
    restoreTask,
    purgeTrashTask,
    deleteDailyLog,
    deleteWorklogEntry
  };

  // Auto-initialize immediately if user opened /daily or /worklog directly (before this script loaded)
  const dailyPane = document.getElementById('tab-daily-tasks');
  const worklogPane = document.getElementById('tab-worklog');
  if (dailyPane && !dailyPane.classList.contains('hidden')) {
    onTabShown('tab-daily-tasks');
  } else if (worklogPane && !worklogPane.classList.contains('hidden')) {
    onTabShown('tab-worklog');
  }
})();
