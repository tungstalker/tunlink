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
    error: { icon: '❌', label: 'Lỗi', pill: 'pill-danger' },
    info: { icon: 'ℹ️', label: 'Ghi chú', pill: 'pill-blue' }
  };

  const state = {
    activeTabId: '',
    pollTimer: null,
    worklogEntries: [],
    worklogSummary: null,
    worklogLastSyncKey: '',
    dailyState: null,
    dailyLogsState: null,
    activeLogModalTaskId: '',
    auditData: null,
    auditLoaded: false,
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
    if (!Number.isFinite(dt.getTime())) return '';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shiftDateKey(offsetDays = 0, base = new Date()) {
    const dt = base instanceof Date ? new Date(base.getTime()) : new Date(base);
    if (!Number.isFinite(dt.getTime())) return '';
    dt.setDate(dt.getDate() + Number(offsetDays || 0));
    return localDateKey(dt);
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
    const raw = await res.text().catch(() => '');
    let data = {};
    if (raw && raw.trim()) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = { error: `Phản hồi không hợp lệ (HTTP ${res.status})` };
      }
    }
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

  function updateAuditNavBadge(count) {
    const badge = document.getElementById('nav-audit-badge');
    if (!badge) return;
    const n = Number(count) || 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.toggle('hidden', n <= 0);
  }

  function setWorklogQuickFilter({ status = '', range = '', date = '' } = {}) {
    const statusEl = document.getElementById('wlp-filter-status');
    const rangeEl = document.getElementById('wlp-filter-range');
    const dateEl = document.getElementById('wlp-filter-date');
    if (statusEl && status !== undefined) statusEl.value = status;
    if (rangeEl && range !== undefined) rangeEl.value = range;
    if (dateEl && date !== undefined) dateEl.value = date;
    renderWorklogPage();
  }

  function renderWorklogKpis(entries, summary = null) {
    const grid = document.getElementById('wlp-kpi-grid');
    const banner = document.getElementById('wlp-anomaly-banner');
    if (!grid) return;

    const today = summary?.todayKey || localDateKey();
    const yesterday = summary?.yesterdayKey || shiftDateKey(-1);
    let todayCount = 0;
    let yesterdayCount = 0;
    let doneCount = 0;
    let errorCount = 0;
    let warningCount = 0;
    let anomalyCount = 0;

    for (const e of entries) {
      const dk = e.createdAt ? localDateKey(e.createdAt) : '';
      if (dk === today) todayCount += 1;
      else if (dk === yesterday) yesterdayCount += 1;
      if (e.status === 'done' || !e.status) doneCount += 1;
      if (e.status === 'error') errorCount += 1;
      if (e.status === 'warning') warningCount += 1;
      if (e.health?.hasAnomaly) anomalyCount += 1;
    }

    const totalAll = summary?.totalAll ?? entries.length;
    if (summary) {
      todayCount = summary.todayCount ?? todayCount;
      yesterdayCount = summary.yesterdayCount ?? yesterdayCount;
      doneCount = summary.done ?? doneCount;
      errorCount = summary.error ?? errorCount;
      warningCount = summary.warning ?? warningCount;
      anomalyCount = summary.anomalyCount ?? anomalyCount;
    }
    const issueCount = summary?.issuesCount ?? (errorCount + warningCount + anomalyCount);
    const activeStatus = document.getElementById('wlp-filter-status')?.value || '';
    const activeRange = document.getElementById('wlp-filter-range')?.value || 'all';

    updateAuditNavBadge(issueCount);

    grid.innerHTML = `
      <div class="wld-kpi-card is-primary is-clickable ${!activeStatus && activeRange === 'all' ? 'is-selected' : ''}" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({status:'', range:'all'})" title="Bấm để xem tất cả báo cáo">
        <span class="wld-kpi-label">📋 Tổng báo cáo</span>
        <span class="wld-kpi-val">${totalAll}</span>
        <span class="wld-kpi-sub">Đã đồng bộ toàn cụm</span>
      </div>
      <div class="wld-kpi-card is-clickable ${activeRange === 'today' ? 'is-selected' : ''}" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({range:'today'})" title="Bấm để lọc hôm nay">
        <span class="wld-kpi-label">📌 Hôm nay</span>
        <span class="wld-kpi-val">${todayCount}</span>
        <span class="wld-kpi-sub">${esc(today)}</span>
      </div>
      <div class="wld-kpi-card is-clickable ${activeRange === 'yesterday' ? 'is-selected' : ''}" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({range:'yesterday'})" title="Bấm để lọc hôm qua">
        <span class="wld-kpi-label">⏪ Hôm qua</span>
        <span class="wld-kpi-val">${yesterdayCount}</span>
        <span class="wld-kpi-sub">${esc(yesterday)}</span>
      </div>
      <div class="wld-kpi-card is-ok is-clickable ${activeStatus === 'done' ? 'is-selected' : ''}" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({status:'done'})" title="Bấm để lọc mục Hoàn thành">
        <span class="wld-kpi-label">✅ Hoàn thành</span>
        <span class="wld-kpi-val">${doneCount}</span>
        <span class="wld-kpi-sub">Tác vụ kết thúc tốt</span>
      </div>
      <div class="wld-kpi-card ${issueCount > 0 ? 'is-warn' : ''} is-clickable ${activeStatus === 'issues' || activeStatus === 'error' || activeStatus === 'warning' || activeStatus === 'anomaly' ? 'is-selected' : ''}" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({status:'issues'})" title="Bấm để lọc mọi Lỗi, Cảnh báo & Bất thường ẩn">
        <span class="wld-kpi-label">⚠️ Lỗi / Cảnh báo</span>
        <span class="wld-kpi-val">${issueCount}</span>
        <span class="wld-kpi-sub">${errorCount} lỗi • ${warningCount} cảnh báo${anomalyCount > 0 ? ` • ${anomalyCount} ẩn` : ''}</span>
      </div>
    `;

    if (banner) {
      if (issueCount > 0 || anomalyCount > 0) {
        banner.classList.remove('hidden');
        banner.innerHTML = `
          <div>
            <strong>🩺 Phát hiện ${issueCount} mục bất thường trong Log</strong>
            <span class="muted"> (${errorCount} lỗi rõ, ${warningCount} cảnh báo${anomalyCount > 0 ? `, ${anomalyCount} bất thường ẩn trong log Đã xong` : ''}). Bấm để lọc ngay hoặc mở trang AI kiểm chứng &amp; retest.</span>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-secondary btn-xs" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({status:'issues'})">🔍 Lọc Lỗi &amp; Cảnh báo</button>
            <button type="button" class="btn btn-primary btn-xs" onclick="TunLinkWorklogDaily.openAuditTab()">🩺 Mở trang Kiểm chứng AI</button>
          </div>
        `;
      } else {
        banner.classList.add('hidden');
        banner.innerHTML = '';
      }
    }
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
    const summaryBar = document.getElementById('wlp-filter-summary');
    if (!listEl) return;

    const entries = state.worklogEntries || [];
    const summary = state.worklogSummary || null;
    updateWorklogNavBadge(summary?.totalAll ?? entries.length);
    renderWorklogKpis(entries, summary);
    populateWorklogNodeSelect(entries);

    const search = String(document.getElementById('wlp-search')?.value || '').trim().toLowerCase();
    const nodeVal = document.getElementById('wlp-filter-node')?.value || '';
    const statusVal = document.getElementById('wlp-filter-status')?.value || '';
    const rangeVal = document.getElementById('wlp-filter-range')?.value || 'all';
    const customDateEl = document.getElementById('wlp-filter-date');
    if (customDateEl) {
      customDateEl.classList.toggle('hidden', rangeVal !== 'custom');
      if (rangeVal === 'custom' && !customDateEl.value) {
        customDateEl.value = summary?.yesterdayKey || shiftDateKey(-1);
      }
    }
    const customDateVal = rangeVal === 'custom' ? (customDateEl?.value || '') : '';

    const todayKey = summary?.todayKey || localDateKey();
    const yesterdayKey = summary?.yesterdayKey || shiftDateKey(-1);
    const nowMs = Date.now();

    const matchesTimeAndNode = (e) => {
      if (nodeVal && e.nodeName !== nodeVal) return false;
      const dk = e.createdAt ? localDateKey(e.createdAt) : '';
      if (rangeVal === 'today' && dk !== todayKey) return false;
      if (rangeVal === 'yesterday' && dk !== yesterdayKey) return false;
      if (rangeVal === 'custom' && customDateVal && dk !== customDateVal) return false;
      if (rangeVal === '7d') {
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
          e.source,
          e.health?.reasonLabel,
          ...(Array.isArray(e.modifiedFiles) ? e.modifiedFiles : [])
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    };

    const inScope = entries.filter(matchesTimeAndNode);
    const filtered = inScope.filter((e) => {
      const st = e.status || 'done';
      if (statusVal === 'issues') return st === 'error' || st === 'warning' || Boolean(e.health?.hasAnomaly);
      if (statusVal === 'anomaly') return Boolean(e.health?.hasAnomaly);
      if (statusVal) return st === statusVal;
      return true;
    });

    if (summaryBar) {
      let cDone = 0; let cWarn = 0; let cErr = 0; let cInfo = 0; let cAnom = 0;
      for (const e of filtered) {
        const st = e.status || 'done';
        if (st === 'error') cErr += 1;
        else if (st === 'warning') cWarn += 1;
        else if (st === 'info') cInfo += 1;
        else cDone += 1;
        if (e.health?.hasAnomaly) cAnom += 1;
      }
      const rangeLabel = rangeVal === 'today'
        ? `Hôm nay (${todayKey})`
        : (rangeVal === 'yesterday'
          ? `Hôm qua (${yesterdayKey})`
          : (rangeVal === 'custom' && customDateVal ? `Ngày ${customDateVal}` : 'Phạm vi đang chọn'));
      const isFiltered = Boolean(search || nodeVal || statusVal || rangeVal !== 'all');
      summaryBar.innerHTML = `
        <div><strong>📊 ${esc(rangeLabel)}:</strong> Hiển thị ${filtered.length}/${entries.length} bản ghi</div>
        <div class="dtp-log-summary-pills">
          <span class="pill pill-ok">✅ ${cDone}</span>
          <span class="pill pill-warn">⚠️ ${cWarn}</span>
          <span class="pill pill-danger">❌ ${cErr}</span>
          ${cAnom > 0 ? `<span class="pill pill-warn">🩺 ${cAnom} ẩn</span>` : ''}
          ${cInfo > 0 ? `<span class="pill pill-blue">ℹ️ ${cInfo}</span>` : ''}
          ${isFiltered ? `<button type="button" class="btn btn-ghost btn-xs" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({status:'', range:'all'})">🔄 Đặt lại</button>` : ''}
        </div>
      `;
    }

    if (filtered.length === 0) {
      const scopeIssuesCount = inScope.filter((e) => e.status === 'error' || e.status === 'warning' || e.health?.hasAnomaly).length;
      const scopeErrCount = inScope.filter((e) => e.status === 'error').length;
      const scopeWarnCount = inScope.filter((e) => e.status === 'warning').length;
      if (statusVal === 'warning' && scopeIssuesCount > 0) {
        listEl.innerHTML = `
          <div class="wld-audit-banner">
            <div>
              <strong>ℹ️ Không có mục gắn nhãn riêng <code>warning</code> trong khoảng thời gian này</strong>, nhưng có <strong>${scopeIssuesCount} mục lỗi / bất thường</strong> (${scopeErrCount} lỗi ❌, ${scopeIssuesCount - scopeErrCount - scopeWarnCount} bất thường ẩn 🩺).
            </div>
            <button type="button" class="btn btn-primary btn-xs" onclick="TunLinkWorklogDaily.setWorklogQuickFilter({status:'issues'})">🔍 Hiện tất cả Lỗi &amp; Cảnh báo</button>
          </div>
        `;
      } else {
        listEl.innerHTML = '<p class="muted small-text">Chưa có bản ghi Log công việc nào phù hợp bộ lọc. Khi AI hoàn tất công việc (hoặc gửi báo cáo qua <code>POST /api/worklog/report</code>), báo cáo sẽ xuất hiện tại đây.</p>';
      }
      return;
    }

    listEl.innerHTML = filtered.map((e) => {
      const st = STATUS_META[e.status || 'done'] || STATUS_META.done;
      const when = fmtDateTime(e.createdAt);
      const dur = fmtDuration(e.durationMs);
      const hasAnom = Boolean(e.health?.hasAnomaly);
      const filesHtml = Array.isArray(e.modifiedFiles) && e.modifiedFiles.length > 0
        ? `<div class="wld-entry-files">${e.modifiedFiles.map((f) => `<code>${esc(f)}</code>`).join('')}</div>`
        : '';
      const anomHtml = hasAnom
        ? `<div class="wld-anomaly-note">🩺 Bất thường phát hiện: ${esc(e.health.reasonLabel || 'Cần kiểm chứng lại')}</div>`
        : '';
      const showVerifyBtn = hasAnom || e.status === 'error' || e.status === 'warning';
      return `
        <article class="wld-entry status-${esc(e.status || 'done')} ${hasAnom ? 'has-anomaly' : ''}">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill ${st.pill}">${st.icon} ${esc(st.label)}</span>
              ${hasAnom ? '<span class="pill pill-warn">🩺 Bất thường ẩn</span>' : ''}
              <span class="wld-entry-title">${esc(e.title)}</span>
            </div>
            <div class="btn-group">
              ${showVerifyBtn ? `<button type="button" class="btn btn-secondary btn-xs" title="Mở trang AI Kiểm chứng" onclick="TunLinkWorklogDaily.openAuditTab()">🩺 Kiểm chứng</button>` : ''}
              <button type="button" class="btn btn-ghost btn-xs" title="Xóa log này" onclick="TunLinkWorklogDaily.deleteWorklogEntry('${escAttr(e.id)}')">🗑️</button>
            </div>
          </div>
          <div class="wld-entry-meta">
            <span>🖥️ <strong>${esc(e.nodeName || 'Node')}</strong></span>
            <span>🤖 ${esc(e.agent || e.model || e.engine || 'AI Agent')}</span>
            ${e.projectName ? `<span>📁 ${esc(e.projectName)}</span>` : ''}
            <span>🕒 ${esc(when)}${dur ? ` • ⏱️ ${esc(dur)}` : ''}</span>
            ${e.source ? `<span>📌 ${esc(e.source)}</span>` : ''}
          </div>
          ${anomHtml}
          ${e.report ? `<div class="wld-entry-body">${esc(e.report)}</div>` : ''}
          ${filesHtml}
        </article>`;
    }).join('');
  }

  async function loadWorklogPage() {
    try {
      const data = await apiJson('/api/worklog?limit=500');
      state.worklogEntries = Array.isArray(data.entries) ? data.entries : [];
      state.worklogSummary = data.summary || null;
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
        const hay = [
          t.title,
          t.prompt,
          t.projectName,
          t.hostNodeName,
          ...(t.targetNodeIds || []).map((id) => nodesMap.get(id) || id),
          ...(t.preferredNodeIds || []).map((id) => nodesMap.get(id) || id)
        ].filter(Boolean).join(' ').toLowerCase();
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
      const prefNames = (t.preferredNodeIds || []).map((id, idx) => `#${idx + 1} ${nodesMap.get(id) || id}`);
      const scopeChip = isProject
        ? `<span class="dtp-chip is-active">📁 ${esc(t.projectName || t.projectId)}${t.hostNodeName ? ` (${esc(t.hostNodeName)})` : ''}</span>`
        : `<span class="dtp-chip">🖥️ ${targetNames.length > 0 ? esc(targetNames.join(', ')) : 'Tự chọn máy phù hợp'}</span>`;
      const prefChip = prefNames.length > 0
        ? `<span class="dtp-chip is-active">⭐ Ưu tiên: ${esc(prefNames.join(' → '))}</span>`
        : '';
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
            ${prefChip}
            ${condChips}
          </div>

          <div class="dtp-readiness-line">
            <span>📡 ${esc(String(t.diagnosticReason || t.readinessText || 'Sẵn sàng').replace(/Chờ giãn cách\s*\([^)]*(?:-\d+|~?0)\s*phút[^)]*\)/gi, 'Sẵn sàng chạy (Đến hạn)'))}</span>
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
      : (dateMode === 'yesterday'
        ? (ls?.yesterdayKey || shiftDateKey(-1))
        : (dateMode === 'custom' ? (customDateEl?.value || '') : ''));
    const wantedTask = document.getElementById('dtp-log-filter-task')?.value || '';
    const wantedStatus = document.getElementById('dtp-log-filter-status')?.value || '';
    const search = String(document.getElementById('dtp-log-search')?.value || '').trim().toLowerCase();

    const allLogs = ls?.logs || [];
    const filtered = allLogs.filter((r) => {
      if (wantedDate && r.dateKey !== wantedDate) return false;
      if (wantedTask && r.taskId !== wantedTask) return false;
      if (wantedStatus === 'issues') {
        if (r.status !== 'error' && r.status !== 'warning' && !r.health?.hasAnomaly) return false;
      } else if (wantedStatus === 'anomaly') {
        if (!r.health?.hasAnomaly) return false;
      } else if (wantedStatus && r.status !== wantedStatus) {
        return false;
      }
      if (search) {
        const hay = [r.taskTitle, r.summary, r.report, r.targetNodeName, r.projectName, r.triggerLabel, r.triggerDetail, r.health?.reasonLabel].filter(Boolean).join(' ').toLowerCase();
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
          <span class="pill pill-warn">⚠️ ${cWarn}</span>
          <span class="pill ${cErr > 0 ? 'pill-danger' : 'pill-idle'}">❌ ${cErr}</span>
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
      const hasAnom = Boolean(r.health?.hasAnomaly);
      const bodyText = (r.report && r.report !== r.summary)
        ? r.report
        : (r.summary || r.report || '');
      return `
        <article class="wld-entry status-${esc(r.status || 'done')} ${hasAnom ? 'has-anomaly' : ''}">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill ${st.pill}">${st.icon} ${esc(st.label)}</span>
              ${hasAnom ? '<span class="pill pill-warn">🩺 Bất thường ẩn</span>' : ''}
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
          ${hasAnom ? `<div class="wld-anomaly-note">🩺 ${esc(r.health.reasonLabel)}</div>` : ''}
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
      loadBranchApprovals().catch(() => {});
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

  let modalPreferredNodeIds = [];
  let modalAvailableNodes = [];

  function _getSelectablePreferredNodes() {
    const nodes = modalAvailableNodes.length > 0 ? modalAvailableNodes : getMeshNodes();
    const computers = nodes.filter((n) => n && n.deviceType !== 'browser' && n.platform !== 'android');
    return computers.length > 0 ? computers : nodes;
  }

  function _nodeLabelIcon(node) {
    if (!node) return '💻';
    return node.platform === 'linux' ? '🐧' : (node.platform === 'darwin' ? '🍎' : '💻');
  }

  function renderPreferredNodesPicker() {
    const selBox = document.getElementById('dtp-f-preferred-selected');
    const poolBox = document.getElementById('dtp-f-preferred-pool');
    if (!selBox || !poolBox) return;

    const nodes = _getSelectablePreferredNodes();
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const selectedSet = new Set(modalPreferredNodeIds);

    if (modalPreferredNodeIds.length === 0) {
      selBox.innerHTML = '<span class="dtp-pref-empty">Chưa đặt thứ tự ưu tiên — Swarm sẽ tự chọn máy phù hợp nhất.</span>';
    } else {
      selBox.innerHTML = modalPreferredNodeIds.map((nid, idx) => {
        const node = byId.get(nid);
        const label = node ? (node.nodeName || nid) : nid;
        const ic = _nodeLabelIcon(node);
        const isFirst = idx === 0;
        const isLast = idx === modalPreferredNodeIds.length - 1;
        return `<span class="dtp-pref-item" data-node-id="${escAttr(nid)}">
          <span class="dtp-pref-rank">#${idx + 1}</span>
          <span class="dtp-pref-label">${ic} ${esc(label)}</span>
          <button type="button" class="dtp-pref-move-btn" data-action="up" data-nid="${escAttr(nid)}" ${isFirst ? 'disabled' : ''} title="Tăng ưu tiên">↑</button>
          <button type="button" class="dtp-pref-move-btn" data-action="down" data-nid="${escAttr(nid)}" ${isLast ? 'disabled' : ''} title="Giảm ưu tiên">↓</button>
          <button type="button" class="dtp-pref-move-btn is-remove" data-action="remove" data-nid="${escAttr(nid)}" title="Bỏ ưu tiên">✕</button>
        </span>`;
      }).join('');
    }

    const remaining = nodes.filter((n) => n && n.nodeId && !selectedSet.has(n.nodeId));
    if (remaining.length === 0) {
      poolBox.innerHTML = nodes.length === 0
        ? '<span class="muted small-text">Chưa có máy nào kết nối.</span>'
        : '<span class="muted small-text">Tất cả máy đã có trong danh sách ưu tiên.</span>';
    } else {
      poolBox.innerHTML = remaining.map((n) => {
        const ic = _nodeLabelIcon(n);
        const onlineTag = n.online === false ? ' (offline)' : '';
        return `<button type="button" class="dtp-pref-pool-btn" data-action="add" data-nid="${escAttr(n.nodeId)}">+ ${ic} ${esc((n.nodeName || n.nodeId) + onlineTag)}</button>`;
      }).join('');
    }
  }

  function addPreferredNode(nodeId) {
    const id = String(nodeId || '').trim();
    if (!id || modalPreferredNodeIds.includes(id)) return;
    modalPreferredNodeIds.push(id);
    renderPreferredNodesPicker();
  }

  function removePreferredNode(nodeId) {
    const id = String(nodeId || '').trim();
    modalPreferredNodeIds = modalPreferredNodeIds.filter((x) => x !== id);
    renderPreferredNodesPicker();
  }

  function movePreferredNode(nodeId, dir) {
    const idx = modalPreferredNodeIds.indexOf(String(nodeId || '').trim());
    if (idx < 0) return;
    const target = idx + dir;
    if (target < 0 || target >= modalPreferredNodeIds.length) return;
    const next = modalPreferredNodeIds.slice();
    [next[idx], next[target]] = [next[target], next[idx]];
    modalPreferredNodeIds = next;
    renderPreferredNodesPicker();
  }

  function selectPreferredMacMinis() {
    const nodes = _getSelectablePreferredNodes();
    const macIds = nodes
      .filter((n) => n && (n.platform === 'darwin' || /mac[\s-]*mini/i.test(String(n.nodeName || ''))))
      .sort((a, b) => Number(b.online !== false) - Number(a.online !== false))
      .map((n) => n.nodeId)
      .filter(Boolean);
    if (macIds.length === 0) {
      toast('⚠️ Chưa tìm thấy máy Mac Mini nào trong danh sách.');
      return;
    }
    modalPreferredNodeIds = [...new Set([...macIds, ...modalPreferredNodeIds])];
    renderPreferredNodesPicker();
  }

  function clearPreferredNodes() {
    modalPreferredNodeIds = [];
    renderPreferredNodesPicker();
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
    const shChk = document.getElementById('dtp-f-project-self-heal');
    if (shChk) shChk.checked = isProj && task?.systemAction === 'project_self_heal';
    const c247Chk = document.getElementById('dtp-f-continuous-24x7');
    if (c247Chk) c247Chk.checked = Boolean(task?.continuous24x7 || task?.systemAction === 'swarm_continuous_evolve');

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

    modalAvailableNodes = Array.isArray(nodes) ? nodes.slice() : [];
    modalPreferredNodeIds = Array.isArray(task?.preferredNodeIds)
      ? [...new Set(task.preferredNodeIds.map((x) => String(x || '').trim()).filter(Boolean))]
      : [];
    populateModalSelectors(ticked, task?.hostNodeId || '', task?.projectId || '', nodes);
    renderPreferredNodesPicker();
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
  // 2B. AI LOG ANOMALY AUDIT & VERIFICATION PAGE (/audit)
  // =========================================================================
  const AUDIT_STATUS_META = {
    unverified: { label: '🔍 Chưa kiểm chứng', pill: 'pill-warn' },
    verified_bug: { label: '🐞 Lỗi thật (đã xác nhận)', pill: 'pill-danger' },
    fixed_retested: { label: '✅ Đã sửa & Retest đạt', pill: 'pill-ok' },
    env_issue: { label: '⚙️ Môi trường / Quota', pill: 'pill-blue' },
    false_positive: { label: '↩️ Bỏ qua', pill: 'pill-off' }
  };

  const AUDIT_CATEGORY_LABELS = {
    'code-bug': '🐞 Lỗi mã nguồn',
    'misclassified-log': '🏷️ Gắn nhầm trạng thái',
    'env-config': '⚙️ Cấu hình môi trường',
    'model-quota': '⏳ Quota / Model'
  };

  function openAuditTab() {
    if (typeof window.switchWorkspaceTab === 'function') {
      window.switchWorkspaceTab('tab-audit', { pushHistory: true });
    }
  }

  function renderAuditPage() {
    const data = state.auditData;
    const kpiGrid = document.getElementById('audit-kpi-grid');
    const retestCard = document.getElementById('audit-retest-card');
    const retestPill = document.getElementById('audit-retest-pill');
    const retestBody = document.getElementById('audit-retest-body');
    const listEl = document.getElementById('audit-findings-list');
    const mdPre = document.getElementById('audit-markdown-preview');
    if (!data || !kpiGrid || !listEl) return;

    const s = data.summary || {};
    const openCount = Number(s.unverifiedCount) || 0;
    updateAuditNavBadge(openCount);

    kpiGrid.innerHTML = `
      <div class="wld-kpi-card is-primary">
        <span class="wld-kpi-label">🔎 Bản ghi đã quét</span>
        <span class="wld-kpi-val">${s.totalRecordsScanned || 0}</span>
        <span class="wld-kpi-sub">Worklog + Daily + Swarm + Evolve</span>
      </div>
      <div class="wld-kpi-card ${(s.totalAbnormalRecords || 0) > 0 ? 'is-warn' : ''}">
        <span class="wld-kpi-label">⚠️ Bất thường phát hiện</span>
        <span class="wld-kpi-val">${s.totalAbnormalRecords || 0}</span>
        <span class="wld-kpi-sub">${s.explicitErrorWarningCount || 0} lỗi rõ • ${s.hiddenInDoneCount || 0} ẩn trong done</span>
      </div>
      <div class="wld-kpi-card">
        <span class="wld-kpi-label">⏪ Hôm qua / 📌 Hôm nay</span>
        <span class="wld-kpi-val">${s.yesterdayAbnormalCount || 0} / ${s.todayAbnormalCount || 0}</span>
        <span class="wld-kpi-sub">${esc(s.yesterdayKey || '')} • ${esc(s.todayKey || '')}</span>
      </div>
      <div class="wld-kpi-card is-ok">
        <span class="wld-kpi-label">✅ Đã sửa &amp; Retest đạt</span>
        <span class="wld-kpi-val">${s.fixedRetestedCount || 0} / ${s.codeBugsCount || 0}</span>
        <span class="wld-kpi-sub">Nhóm lỗi mã nguồn</span>
      </div>
    `;

    if (retestCard && retestBody) {
      const rt = data.lastRetestResult;
      if (rt && Array.isArray(rt.checks)) {
        retestCard.classList.remove('hidden');
        if (retestPill) {
          retestPill.className = `pill ${rt.ok ? 'pill-ok' : 'pill-danger'}`;
          retestPill.textContent = rt.ok
            ? `✅ Đạt ${rt.passedCount}/${rt.totalChecks} (${fmtDateTime(rt.checkedAt)})`
            : `❌ Lỗi ${rt.passedCount}/${rt.totalChecks}`;
        }
        retestBody.innerHTML = `<div class="audit-retest-grid">${rt.checks.map((c) => `
          <div class="audit-retest-row">
            <div><strong>${c.ok ? '✅' : '❌'} ${esc(c.name)}</strong></div>
            <div class="muted small-text">${esc(c.detail)}</div>
          </div>
        `).join('')}</div>`;
      } else {
        retestCard.classList.add('hidden');
      }
    }

    if (mdPre) {
      mdPre.textContent = data.markdown || '';
    }

    const q = String(document.getElementById('audit-search')?.value || '').trim().toLowerCase();
    const catVal = document.getElementById('audit-filter-category')?.value || '';
    const stVal = document.getElementById('audit-filter-status')?.value || '';

    const findings = (data.findings || []).filter((f) => {
      if (catVal && f.category !== catVal) return false;
      if (stVal && f.verificationStatus !== stVal) return false;
      if (q) {
        const hay = [
          f.title,
          f.suspectedCause,
          f.recommendedFix,
          ...(f.sourceFiles || []),
          ...(f.nodes || []),
          ...(f.samples || []).map((sm) => `${sm.title} ${sm.snippet}`)
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (findings.length === 0) {
      listEl.innerHTML = '<p class="muted small-text">✅ Không có nhóm bất thường nào phù hợp bộ lọc hiện tại.</p>';
      return;
    }

    listEl.innerHTML = findings.map((f) => {
      const stMeta = AUDIT_STATUS_META[f.verificationStatus] || AUDIT_STATUS_META.unverified;
      const sevPill = f.severity === 'critical' || f.severity === 'high' ? 'pill-danger' : (f.severity === 'medium' ? 'pill-warn' : 'pill-blue');
      const catLabel = AUDIT_CATEGORY_LABELS[f.category] || f.category;
      const filesHtml = (f.sourceFiles || []).length > 0
        ? `<div class="wld-entry-files">${f.sourceFiles.map((sf) => `<code>${esc(sf)}</code>`).join('')}</div>`
        : '';
      const probe = f.codeProbe;
      const probeHtml = probe && f.category === 'code-bug'
        ? `<div class="audit-probe-line ${probe.verifiedInCode ? 'is-ok' : ''}">${probe.verifiedInCode ? '🛡️ Kiểm tra mã nguồn:' : '⚠️ Kiểm tra mã nguồn:'} ${esc(probe.detail)}</div>`
        : '';
      const samplesHtml = (f.samples || []).length > 0
        ? `<details class="mt-4">
            <summary class="muted clickable small-text">🔎 Xem ${f.samples.length} mẫu log bằng chứng (gần nhất: ${esc(fmtDateTime(f.lastSeenAt))})</summary>
            <div class="audit-samples-list">
              ${f.samples.map((sm) => `
                <div class="audit-sample-item">
                  <strong>[${esc(sm.sourceType)} • ${esc(sm.status)}]</strong> ${esc(fmtDateTime(sm.createdAt))} • 🖥️ ${esc(sm.nodeName || 'Node')} — <em>${esc(sm.title)}</em>
                  ${sm.anomalyReason ? `<div class="muted">↳ ${esc(sm.anomalyReason)}</div>` : ''}
                  <div class="muted">${esc(sm.snippet)}</div>
                </div>
              `).join('')}
            </div>
          </details>`
        : '';

      return `
        <article class="audit-finding-card sev-${esc(f.severity)} ${f.verificationStatus === 'fixed_retested' ? 'is-fixed' : ''}">
          <div class="wld-entry-head">
            <div class="wld-entry-title-wrap">
              <span class="pill ${sevPill}">${esc(String(f.severity).toUpperCase())}</span>
              <span class="pill ${stMeta.pill}">${esc(stMeta.label)}</span>
              <span class="dtp-chip">${esc(catLabel)}</span>
              <span class="wld-entry-title">${esc(f.title)}</span>
            </div>
            <span class="dtp-chip">📊 ${f.occurrences} lượt (Hôm qua: ${f.yesterdayCount} • Hôm nay: ${f.todayCount})</span>
          </div>
          <div class="wld-entry-meta">
            <span>🖥️ Máy: <strong>${esc((f.nodes || []).join(', ') || 'Hub')}</strong></span>
            <span>📂 Nguồn: ${esc((f.sources || []).join(', '))}</span>
            <span>🕒 Gần nhất: ${esc(fmtDateTime(f.lastSeenAt))}</span>
          </div>
          <div class="audit-detail-grid">
            <div><strong>🔍 Nguyên nhân nghi ngờ:</strong><br/>${esc(f.suspectedCause)}</div>
            <div><strong>🛠️ Hướng xử lý dứt điểm:</strong><br/>${esc(f.recommendedFix)}</div>
          </div>
          ${probeHtml}
          ${filesHtml}
          ${f.verificationNote ? `<div class="muted small-text">📝 Ghi chú xác minh (${esc(f.verifiedBy || 'AI')}): ${esc(f.verificationNote)}</div>` : ''}
          ${samplesHtml}
          <div class="dtp-task-foot">
            <div class="btn-group">
              <button type="button" class="btn btn-accent btn-xs" onclick="TunLinkWorklogDaily.runAuditRetest('${escAttr(f.id)}')">🧪 Retest mục này</button>
              <button type="button" class="btn btn-primary btn-xs" onclick="TunLinkWorklogDaily.dispatchAuditFinding('${escAttr(f.id)}')">🤖 Giao AI kiểm chứng &amp; sửa</button>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-secondary btn-xs" onclick="TunLinkWorklogDaily.verifyAuditFinding('${escAttr(f.id)}', 'fixed_retested')">✅ Đã sửa &amp; OK</button>
              <button type="button" class="btn btn-ghost btn-xs" onclick="TunLinkWorklogDaily.verifyAuditFinding('${escAttr(f.id)}', 'verified_bug')">🐞 Lỗi thật</button>
              <button type="button" class="btn btn-ghost btn-xs" onclick="TunLinkWorklogDaily.verifyAuditFinding('${escAttr(f.id)}', 'env_issue')">⚙️ Môi trường</button>
              <button type="button" class="btn btn-ghost btn-xs" onclick="TunLinkWorklogDaily.verifyAuditFinding('${escAttr(f.id)}', 'false_positive')">↩️ Bỏ qua</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  async function loadAuditPage(forceScan = false) {
    try {
      const data = await apiJson(forceScan ? '/api/worklog/audit/scan' : '/api/worklog/audit', forceScan ? { method: 'POST', body: '{}' } : {});
      state.auditData = data;
      state.auditLoaded = true;
      renderAuditPage();
    } catch (err) {
      const listEl = document.getElementById('audit-findings-list');
      if (listEl) listEl.innerHTML = `<p class="muted small-text">❌ Không tải được trang Kiểm chứng AI: ${esc(err.message)}</p>`;
    }
  }

  async function runAuditRetest(findingId = '') {
    try {
      toast('🧪 Đang chạy kiểm tra cú pháp, JSON & xác minh bản vá...');
      const data = await apiJson('/api/worklog/audit/retest', {
        method: 'POST',
        body: JSON.stringify({ findingId })
      });
      state.auditData = data;
      renderAuditPage();
      const rt = data.retest;
      toast(rt?.ok
        ? `✅ Retest ĐẠT (${rt.passedCount}/${rt.totalChecks} bài kiểm tra)!`
        : `⚠️ Retest hoàn tất: ${rt?.passedCount || 0}/${rt?.totalChecks || 0} đạt.`);
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function verifyAuditFinding(findingId, status) {
    try {
      const data = await apiJson('/api/worklog/audit/verify', {
        method: 'POST',
        body: JSON.stringify({ findingId, status })
      });
      state.auditData = data;
      renderAuditPage();
      toast('✅ Đã cập nhật trạng thái kiểm chứng.');
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function dispatchAuditFinding(findingId) {
    try {
      toast('🤖 Đang gửi yêu cầu AI Swarm kiểm chứng & sửa...');
      const data = await apiJson('/api/worklog/audit/dispatch', {
        method: 'POST',
        body: JSON.stringify({ findingId })
      });
      toast(`🚀 Đã tạo job kiểm chứng AI (${data.job?.id || 'swarm'})! Theo dõi kết quả trong Chat / Workflow.`);
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function copyAuditMarkdown() {
    const md = state.auditData?.markdown || '';
    if (!md) return;
    const ok = window.tunlinkCopyText ? await window.tunlinkCopyText(md) : false;
    if (ok) {
      toast('📋 Đã copy báo cáo chuẩn Markdown để dán cho AI kiểm chứng!');
    } else {
      const pre = document.getElementById('audit-markdown-preview');
      if (pre) pre.classList.remove('hidden');
      toast('ℹ️ Hãy copy trực tiếp trong khung Markdown bên dưới.');
    }
  }

  // =========================================================================
  // 3. EVENT WIRING & TAB LIFECYCLE
  // =========================================================================
  function startPoll() {
    stopPoll();
    state.pollTimer = setInterval(() => {
      if (document.hidden) return;
      if (state.activeTabId === 'tab-daily-tasks') loadDailyTasksPage();
      else if (state.activeTabId === 'tab-worklog') loadWorklogPage();
      else if (state.activeTabId === 'tab-audit') loadAuditPage(false);
    }, 15000);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ['tab-worklog', 'tab-daily-tasks', 'tab-audit'].includes(state.activeTabId)) {
      onTabShown(state.activeTabId);
    }
  });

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
    } else if (tabId === 'tab-audit') {
      loadAuditPage(true);
      startPoll();
    } else {
      stopPoll();
    }
  }

  function onMeshUpdated(mesh) {
    const totalAll = mesh?.worklogSummary?.totalAll ?? (Array.isArray(mesh?.worklog) ? mesh.worklog.length : null);
    if (totalAll !== null) {
      updateWorklogNavBadge(totalAll);
      const topId = Array.isArray(mesh?.worklog) && mesh.worklog[0] ? mesh.worklog[0].id : '';
      const syncKey = `${totalAll}:${topId}`;
      if (state.activeTabId === 'tab-worklog' && syncKey !== state.worklogLastSyncKey) {
        state.worklogLastSyncKey = syncKey;
        loadWorklogPage();
      }
    }
    if (mesh?.worklogSummary && typeof mesh.worklogSummary.issuesCount === 'number' && !state.auditLoaded) {
      updateAuditNavBadge(mesh.worklogSummary.issuesCount);
    }
    if (state.activeTabId === 'tab-daily-tasks' && state.dailyState) {
      renderDailyTasksOverview();
    }
  }

  function bindEvents() {
    // Worklog page events
    document.getElementById('btn-wlp-open-audit')?.addEventListener('click', openAuditTab);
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
    ['wlp-search', 'wlp-filter-node', 'wlp-filter-status', 'wlp-filter-range', 'wlp-filter-date'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener(id === 'wlp-search' ? 'input' : 'change', renderWorklogPage);
    });

    // Audit page events
    document.getElementById('btn-audit-rescan')?.addEventListener('click', () => loadAuditPage(true));
    document.getElementById('btn-audit-retest')?.addEventListener('click', () => runAuditRetest(''));
    document.getElementById('btn-audit-copy-md')?.addEventListener('click', copyAuditMarkdown);
    document.getElementById('btn-audit-back-worklog')?.addEventListener('click', () => {
      if (typeof window.switchWorkspaceTab === 'function') window.switchWorkspaceTab('tab-worklog', { pushHistory: true });
    });
    document.getElementById('btn-audit-toggle-md')?.addEventListener('click', () => {
      document.getElementById('audit-markdown-preview')?.classList.toggle('hidden');
    });
    ['audit-search', 'audit-filter-category', 'audit-filter-status'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener(id === 'audit-search' ? 'input' : 'change', renderAuditPage);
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
    document.getElementById('btn-dtp-pref-mac')?.addEventListener('click', selectPreferredMacMinis);
    document.getElementById('btn-dtp-pref-clear')?.addEventListener('click', clearPreferredNodes);
    document.getElementById('dtp-f-preferred-selected')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.dtp-pref-move-btn');
      if (!btn || btn.disabled) return;
      const { action, nid } = btn.dataset;
      if (action === 'up') movePreferredNode(nid, -1);
      else if (action === 'down') movePreferredNode(nid, 1);
      else if (action === 'remove') removePreferredNode(nid);
    });
    document.getElementById('dtp-f-preferred-pool')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.dtp-pref-pool-btn');
      if (!btn) return;
      addPreferredNode(btn.dataset.nid);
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

      const selfHealChecked = Boolean(isProj && document.getElementById('dtp-f-project-self-heal')?.checked);
      const cont247Checked = Boolean(document.getElementById('dtp-f-continuous-24x7')?.checked);
      const existingTask = id ? (state.dailyState?.tasks || []).find((t) => t.id === id) : null;
      const systemAction = cont247Checked
        ? 'swarm_continuous_evolve'
        : (selfHealChecked
          ? 'project_self_heal'
          : (existingTask?.systemAction && !['project_self_heal', 'swarm_continuous_evolve'].includes(existingTask.systemAction) ? existingTask.systemAction : ''));
      const payload = {
        id: id || undefined,
        title,
        prompt,
        systemAction,
        continuous: Boolean(existingTask?.continuous || cont247Checked),
        continuous24x7: cont247Checked,
        autoPublish: Boolean(existingTask?.autoPublish),
        priority: document.getElementById('dtp-f-priority')?.value || 'normal',
        scope: isProj ? 'project' : 'machines',
        projectId: isProj ? (projectInfo?.projectId || '') : '',
        projectName: isProj ? (projectInfo?.projectName || '') : '',
        projectPath: isProj ? (projectInfo?.projectPath || '') : '',
        hostNodeId: isProj ? (projectInfo?.hostNodeId || '') : '',
        hostNodeName: isProj ? (projectInfo?.hostNodeName || '') : '',
        targetNodeIds,
        preferredNodeIds: modalPreferredNodeIds.slice(),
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

  function getActiveSelfHealTask() {
    const tasks = Array.isArray(state.dailyState?.tasks) ? state.dailyState.tasks : [];
    return tasks.find((t) => t && (t.systemAction === 'swarm_continuous_evolve' || t.continuous24x7))
      || tasks.find((t) => t && t.systemAction === 'project_self_heal' && t.projectPath)
      || null;
  }

  function renderHealQueueBar(queue, swarm247) {
    const bar = document.getElementById('dtp-heal-queue-bar');
    const prog = document.getElementById('dtp-heal-queue-progress');
    const statePill = document.getElementById('dtp-heal-queue-state');
    const badge247 = document.getElementById('dtp-swarm24x7-badge');
    const fill = document.getElementById('dtp-heal-queue-bar-fill');
    const btnStart = document.getElementById('btn-dtp-heal-start');
    const btnPause = document.getElementById('btn-dtp-heal-pause');
    const btn247Start = document.getElementById('btn-dtp-swarm24x7-start');
    const btn247Pause = document.getElementById('btn-dtp-swarm24x7-pause');
    const chkAutoPub = document.getElementById('chk-dtp-heal-autopublish');
    if (!bar || !prog) return;
    const shTask = getActiveSelfHealTask();
    if (chkAutoPub && shTask && !chkAutoPub.dataset.dirty) {
      chkAutoPub.checked = Boolean(shTask.autoPublish);
    }
    const c = swarm247?.queueCounts || queue?.counts || { pending: 0, in_progress: 0, proposed: 0, skipped: 0, done: 0, total: 0 };
    const running = Boolean(queue?.running);
    const run247 = Boolean(swarm247?.running);
    const doneCount = (c.proposed || 0) + (c.skipped || 0) + (c.done || 0);
    const pct = c.total > 0 ? Math.min(100, Math.round((doneCount / c.total) * 100)) : 0;
    bar.classList.toggle('hidden', c.total === 0 && !running && !run247 && !shTask);
    prog.textContent = `Pending: ${c.pending || 0} • Proposed: ${c.proposed || 0} • Skipped: ${c.skipped || 0}${c.done ? ` • Done: ${c.done}` : ''} (${pct}%)`;
    if (fill) fill.style.width = `${pct}%`;
    if (badge247) {
      const brainsTxt = Array.isArray(swarm247?.activeBrains) && swarm247.activeBrains.length > 0
        ? ` • ${swarm247.activeBrains.map((b) => b.nodeName).join(' + ')}`
        : '';
      badge247.textContent = run247
        ? `🧬 24/7 C#${swarm247.cycleCount || 1} (${swarm247.currentPhase || 'work'})${brainsTxt}`
        : (swarm247?.paused ? '⏸ 24/7 Đã tạm dừng' : `🧬 24/7 C#${swarm247?.cycleCount || 0} • Đã sửa: ${swarm247?.stats?.fixed || 0}`);
      badge247.className = `pill ${run247 ? 'pill-ok' : 'pill-info'}`;
      badge247.classList.toggle('hidden', !swarm247);
    }
    if (statePill) {
      const label = running
        ? `🔁 Đang chạy ${queue.runner?.currentIndex || 0}/${queue.runner?.totalInBatch || c.total || 0}`
        : (queue?.runner?.stopReason ? `Dừng: ${queue.runner.stopReason}` : 'Sẵn sàng');
      statePill.textContent = label;
      statePill.className = `pill ${running ? 'pill-ok' : 'pill-info'}`;
      statePill.classList.remove('hidden');
    }
    btnStart?.classList.toggle('hidden', running || run247);
    btnPause?.classList.toggle('hidden', !running);
    btn247Start?.classList.toggle('hidden', run247);
    btn247Pause?.classList.toggle('hidden', !run247);
  }

  async function loadBranchApprovals() {
    const sec = document.getElementById('dtp-branch-approvals-section');
    const listEl = document.getElementById('dtp-branch-approvals-list');
    if (!sec || !listEl) return;
    try {
      const shTask = getActiveSelfHealTask();
      const qParam = shTask?.projectPath ? `?projectPath=${encodeURIComponent(shTask.projectPath)}` : '';
      const [data, queue, swarm247] = await Promise.all([
        apiJson('/api/evolution/branch-proposals?status=pending'),
        apiJson(`/api/evolution/heal-queue${qParam}`).catch(() => null),
        apiJson('/api/evolution/swarm-24x7').catch(() => null)
      ]);
      const proposals = Array.isArray(data?.proposals) ? data.proposals : [];
      const hasQueue = Boolean((queue && (queue.running || (queue.counts?.total || 0) > 0)) || swarm247?.running || (swarm247?.cycleCount || 0) > 0);
      if (proposals.length === 0 && !hasQueue && !shTask) {
        sec.classList.add('hidden');
        listEl.innerHTML = '';
        return;
      }
      sec.classList.remove('hidden');
      renderHealQueueBar(queue, swarm247);
      listEl.innerHTML = proposals.map((p) => {
        const prio = String(p.issue?.priority || 'P1');
        const prioClass = prio === 'P0' ? 'pill-danger' : 'pill-warn';
        const statText = p.diffStat ? `${p.diffStat.filesChanged || 0} file (+${p.diffStat.insertions || 0} / -${p.diffStat.deletions || 0})` : '';
        const verifyPill = p.verifySummary?.passed ? '<span class="pill pill-ok">✅ Verify PASS</span>' : '<span class="pill pill-danger">❌ Verify FAIL</span>';
        return `
          <article class="dtp-task-card is-enabled" style="margin-bottom:8px;">
            <div class="dtp-task-head">
              <div>
                <div class="dtp-task-title">🌿 <code>${esc(p.branch)}</code></div>
                <div class="muted small-text">📁 ${esc(p.projectPath || '')} ${statText ? `• ${esc(statText)}` : ''}</div>
              </div>
              <div class="btn-group">
                <span class="pill ${prioClass}">${esc(prio)}</span>
                ${verifyPill}
              </div>
            </div>
            <div class="dtp-task-prompt">${esc(p.issue?.message || p.summary || '')}${p.issue?.file ? ` (${esc(p.issue.file)}:${Number(p.issue.line) || 1})` : ''}</div>
            ${p.diffPreview ? `<details style="margin:6px 0;"><summary class="small-text" style="cursor:pointer;">Xem diff</summary><pre style="max-height:220px;overflow:auto;font-size:11px;padding:8px;border-radius:6px;background:rgba(15,23,42,0.5);">${esc(p.diffPreview)}</pre></details>` : ''}
            <div class="dtp-task-foot">
              <div class="btn-group">
                <button type="button" class="btn btn-primary btn-xs" onclick="TunLinkWorklogDaily.approveBranchProposal('${escAttr(p.id)}')">✅ Duyệt &amp; Merge</button>
                <button type="button" class="btn btn-danger btn-xs" onclick="TunLinkWorklogDaily.rejectBranchProposal('${escAttr(p.id)}')">🗑️ Hủy nhánh</button>
              </div>
              <span class="muted small-text">${esc(p.workerNodeId || '')}</span>
            </div>
          </article>`;
      }).join('');
    } catch {
      sec.classList.add('hidden');
    }
  }

  async function approveBranchProposal(id) {
    try {
      const res = await apiJson('/api/evolution/approve-branch', { method: 'POST', body: JSON.stringify({ id }) });
      toast(res?.merged ? `✅ Đã merge nhánh ${res.proposal?.branch || id} vào nhánh chính.` : `⚠️ Không merge được: ${res?.reason || 'VERIFY_FAILED'}`);
      await loadBranchApprovals();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function rejectBranchProposal(id) {
    try {
      const res = await apiJson('/api/evolution/reject-branch', { method: 'POST', body: JSON.stringify({ id, reason: 'rejected_by_owner_ui' }) });
      toast(`🗑️ Đã hủy & xóa nhánh ${res.proposal?.branch || id}.`);
      await loadBranchApprovals();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  async function triggerHealQueueAction(action) {
    const shTask = getActiveSelfHealTask();
    if (!shTask?.projectPath && !['pause', 'swarm247-start', 'swarm247-pause'].includes(action)) {
      toast('⚠️ Chưa có Daily Task nào gắn Project Self-Heal.');
      return;
    }
    try {
      if (action === 'pause') {
        await apiJson('/api/evolution/heal-queue/pause', { method: 'POST', body: '{}' });
        toast('⏸ Đã gửi lệnh tạm dừng hàng đợi Self-Heal.');
      } else if (action === 'rescan') {
        const res = await apiJson('/api/evolution/heal-queue/rescan', {
          method: 'POST',
          body: JSON.stringify({ projectPath: shTask.projectPath })
        });
        toast(`🔍 Đã quét xong: thêm ${res.added || 0} lỗi mới (Pending: ${res.counts?.pending || 0}).`);
      } else if (action === 'start') {
        await apiJson('/api/evolution/heal-queue/start', {
          method: 'POST',
          body: JSON.stringify({
            projectPath: shTask.projectPath,
            preferredNodeIds: Array.isArray(shTask.preferredNodeIds) ? shTask.preferredNodeIds : [],
            taskId: shTask.id || '',
            rescanFirst: true,
            autoPublish: Boolean(document.getElementById('chk-dtp-heal-autopublish')?.checked)
          })
        });
        toast('🔁 Đã bật vòng lặp tự sửa liên tục trên cụm Swarm.');
      } else if (action === 'swarm247-start') {
        await apiJson('/api/evolution/swarm-24x7/start', {
          method: 'POST',
          body: JSON.stringify({
            projectPath: shTask?.projectPath || '__self__',
            preferredNodeIds: Array.isArray(shTask?.preferredNodeIds) && shTask.preferredNodeIds.length > 0
              ? shTask.preferredNodeIds
              : (Array.isArray(shTask?.targetNodeIds) ? shTask.targetNodeIds : []),
            taskId: shTask?.id || '',
            autoPublish: Boolean(document.getElementById('chk-dtp-heal-autopublish')?.checked)
          })
        });
        toast('🧬 Đã bật Swarm Dual-Brain 24/7 liên tục — theo dõi tiến độ trên Live Topology.');
      } else if (action === 'swarm247-pause') {
        await apiJson('/api/evolution/swarm-24x7/pause', { method: 'POST', body: '{}' });
        toast('⏸ Đã tạm dừng vòng lặp Swarm 24/7.');
      }
      await loadBranchApprovals();
    } catch (err) {
      toast(`❌ ${err.message}`);
    }
  }

  bindEvents();
  document.getElementById('btn-dtp-refresh-branches')?.addEventListener('click', () => loadBranchApprovals());
  document.getElementById('btn-dtp-swarm24x7-start')?.addEventListener('click', () => triggerHealQueueAction('swarm247-start'));
  document.getElementById('btn-dtp-swarm24x7-pause')?.addEventListener('click', () => triggerHealQueueAction('swarm247-pause'));
  document.getElementById('btn-dtp-heal-rescan')?.addEventListener('click', () => triggerHealQueueAction('rescan'));
  document.getElementById('btn-dtp-heal-start')?.addEventListener('click', () => triggerHealQueueAction('start'));
  document.getElementById('btn-dtp-heal-pause')?.addEventListener('click', () => triggerHealQueueAction('pause'));
  document.getElementById('chk-dtp-heal-autopublish')?.addEventListener('change', (ev) => { ev.currentTarget.dataset.dirty = '1'; });

  window.TunLinkWorklogDaily = {
    onTabShown,
    onMeshUpdated,
    loadWorklogPage,
    loadDailyTasksPage,
    loadBranchApprovals,
    approveBranchProposal,
    rejectBranchProposal,
    loadAuditPage,
    openAuditTab,
    setWorklogQuickFilter,
    runAuditRetest,
    verifyAuditFinding,
    dispatchAuditFinding,
    copyAuditMarkdown,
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

  // Auto-initialize immediately if user opened /daily, /worklog, or /audit directly (before this script loaded)
  const dailyPane = document.getElementById('tab-daily-tasks');
  const worklogPane = document.getElementById('tab-worklog');
  const auditPane = document.getElementById('tab-audit');
  if (dailyPane && !dailyPane.classList.contains('hidden')) {
    onTabShown('tab-daily-tasks');
  } else if (worklogPane && !worklogPane.classList.contains('hidden')) {
    onTabShown('tab-worklog');
  } else if (auditPane && !auditPane.classList.contains('hidden')) {
    onTabShown('tab-audit');
  }
})();
