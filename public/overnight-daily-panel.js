/**
 * Daily Task panel for OvernightEvolver scheduling, idle gate,
 * Web UI report_time summaries (no Telegram), and owner_dev_mode.
 */
(function () {
  'use strict';

  const DAY_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));

  let curState = null;

  function render() {
    const root = document.getElementById('card-overnight-daily-task');
    if (!root || !curState) return;
    const cfg = curState.config || {};
    const sched = cfg.schedule || {};
    const days = new Set(Array.isArray(sched.days_of_week) ? sched.days_of_week : [0, 1, 2, 3, 4, 5, 6]);
    const gate = curState.liveGate || {};
    const reports = Array.isArray(curState.reports) ? curState.reports.slice(0, 6) : [];
    const gateBadge = gate.allowed
      ? '<span class="pill pill-ok">🟢 Đủ điều kiện chạy</span>'
      : `<span class="pill pill-muted">⏸️ ${esc(gate.reason || 'disabled')}</span>`;

    root.innerHTML = `
      <div class="card-head">
        <div>
          <h2>🌙 Overnight Evolver (trong Daily Task)</h2>
          <span class="muted small-text">Chỉ chạy theo lịch bên dưới — mặc định <strong>tắt</strong> cho bản cài thường. Báo cáo sáng đẩy lên Web UI (không dùng Telegram).</span>
        </div>
        <div class="wld-head-actions">
          ${gateBadge}
          <button type="button" id="ovd-run-now" class="btn btn-accent btn-xs">▶️ Chạy thử ngay</button>
          <button type="button" id="ovd-save" class="btn btn-primary btn-xs">💾 Lưu lịch</button>
        </div>
      </div>
      <div class="mt-10" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
        <label class="dtp-master-switch"><input type="checkbox" id="ovd-enabled" ${cfg.enabled ? 'checked' : ''} /><span>Bật Overnight Evolver</span></label>
        <label style="font-size:12px;display:inline-flex;gap:6px;align-items:center;">
          Khung giờ: <input type="time" id="ovd-start" value="${esc(sched.start_time || '01:00')}" /> – <input type="time" id="ovd-end" value="${esc(sched.end_time || '05:30')}" />
        </label>
        <label style="font-size:12px;display:inline-flex;gap:6px;align-items:center;">
          Điều kiện:
          <select id="ovd-condition">
            <option value="only_when_swarm_idle" ${cfg.run_condition !== 'always_at_time' ? 'selected' : ''}>Chỉ chạy khi Swarm IDLE (active=0)</option>
            <option value="always_at_time" ${cfg.run_condition === 'always_at_time' ? 'selected' : ''}>Luôn chạy đúng giờ</option>
          </select>
        </label>
        <label style="font-size:12px;display:inline-flex;gap:6px;align-items:center;">
          Giờ báo cáo Web UI: <input type="time" id="ovd-report-time" value="${esc(cfg.report_time || '07:30')}" />
        </label>
      </div>
      <div class="mt-10" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
        <span class="small-text muted">Ngày chạy:</span>
        ${DAY_LABELS.map((lbl, idx) => `<label style="font-size:12px;display:inline-flex;gap:4px;align-items:center;"><input type="checkbox" class="ovd-day" value="${idx}" ${days.has(idx) ? 'checked' : ''} />${lbl}</label>`).join('')}
        <label style="margin-left:auto;font-size:12px;display:inline-flex;gap:6px;align-items:center;padding:3px 8px;border:1px solid rgba(251,191,36,.45);border-radius:8px;">
          <input type="checkbox" id="ovd-owner-dev" ${cfg.owner_dev_mode ? 'checked' : ''} />
          <span>🛡️ Source Evolution (<code>owner_dev_mode</code>)</span>
        </label>
      </div>
      <div id="ovd-status" class="small-text muted mt-8"></div>
      <div class="mt-10">
        <strong class="small-text">📊 Báo cáo gần đây trên Web UI</strong>
        ${reports.length === 0 ? '<p class="muted small-text">Chưa có báo cáo Overnight Evolver nào.</p>' : `<div style="display:grid;gap:6px;margin-top:6px;">${reports.map((r) => `<div style="padding:7px 10px;border:1px solid var(--border);border-radius:8px;font-size:12px;"><strong>${esc(r.title || 'Báo cáo')}</strong> <span class="muted">(${esc(new Date(r.at || Date.now()).toLocaleString('vi-VN'))})</span><div class="muted">${esc(r.summary || '')}</div></div>`).join('')}</div>`}
      </div>`;

    root.querySelector('#ovd-save')?.addEventListener('click', saveConfig);
    root.querySelector('#ovd-run-now')?.addEventListener('click', runNow);
  }

  async function robustFetch(url, options = {}, retries = 3) {
    for (let i = 0; i < retries; i++) {
      try {
        const resp = await fetch(url, options);
        if (resp.ok) return await resp.json();
        if (resp.status >= 500) throw new Error('Server Error');
        return { error: 'Client Error', status: resp.status };
      } catch (e) {
        if (i === retries - 1) throw e;
        await new Promise(r => setTimeout(r, Math.pow(2, i) * 100));
      }
    }
  }

  async function load() {
    try {
      const data = await robustFetch('/api/daily-tasks/overnight');
      if (data && data.ok) { curState = data; render(); }
    } catch {}
  }

  async function saveConfig() {
    const root = document.getElementById('card-overnight-daily-task');
    if (!root) return;
    const days = [...root.querySelectorAll('.ovd-day:checked')].map((el) => Number(el.value));
    const payload = {
      enabled: Boolean(root.querySelector('#ovd-enabled')?.checked),
      schedule: {
        days_of_week: days.length ? days : [0, 1, 2, 3, 4, 5, 6],
        start_time: root.querySelector('#ovd-start')?.value || '01:00',
        end_time: root.querySelector('#ovd-end')?.value || '05:30'
      },
      run_condition: root.querySelector('#ovd-condition')?.value || 'only_when_swarm_idle',
      report_time: root.querySelector('#ovd-report-time')?.value || '07:30',
      owner_dev_mode: Boolean(root.querySelector('#ovd-owner-dev')?.checked)
    };
    const st = root.querySelector('#ovd-status');
    try {
      const resp = await fetch('/api/daily-tasks/overnight', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (resp.ok && data.ok) {
        curState = data.state || curState;
        render();
        const st2 = document.getElementById('ovd-status');
        if (st2) st2.textContent = '✅ Đã lưu cấu hình Overnight Evolver.';
      } else if (st) st.textContent = `❌ Lỗi: ${data.error || resp.status}`;
    } catch (err) {
      if (st) st.textContent = `❌ Lỗi mạng: ${err.message}`;
    }
  }

  async function runNow() {
    const btn = document.getElementById('ovd-run-now');
    const st = document.getElementById('ovd-status');
    if (btn) btn.disabled = true;
    if (st) st.textContent = '⏳ Đang chạy thử Overnight Evolver...';
    try {
      const resp = await fetch('/api/daily-tasks/overnight/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true, reason: 'daily_task_ui_manual' })
      });
      const data = await resp.json();
      if (data.state) { curState = data.state; render(); }
      const st2 = document.getElementById('ovd-status');
      if (st2) st2.textContent = data.ok ? '✅ Chạy thử hoàn tất.' : `⚠️ ${data.reason || data.error || 'Bị bỏ qua'}`;
    } catch (err) {
      if (st) st.textContent = `❌ Lỗi: ${err.message}`;
    } finally {
      const b2 = document.getElementById('ovd-run-now');
      if (b2) b2.disabled = false;
    }
  }

  window.loadOvernightDailyPanel = load;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
