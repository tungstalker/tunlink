'use strict';
(function () {
  let tab = 'pending';
  let items = [];
  let lastFp = '';
  const busy = new Set();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function toast(msg) {
    const el = $('hp-toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 3800);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error('Phiên đăng nhập đã hết hạn — hãy đăng nhập ở Trang chủ.');
    if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function fmt(iso) {
    try { return new Date(iso).toLocaleString('vi-VN'); } catch { return iso || ''; }
  }

  function cardHtml(it) {
    const done = it.status === 'done';
    const verifying = it.status === 'verifying' || busy.has(it.id);
    const needs = (it.needs || []).map((n) => `
      <div class="hp-field">
        <label for="hp-${esc(it.id)}-${esc(n.key)}">${esc(n.label)}${n.secret ? ' 🔒' : ''}</label>
        <input id="hp-${esc(it.id)}-${esc(n.key)}" data-hp-key="${esc(n.key)}" type="${n.secret ? 'password' : 'text'}" autocomplete="off"
          value="${esc(n.value)}" placeholder="${n.secret && n.provided ? '•••• đã nhập (nhập lại để đổi)' : esc(n.hint || '')}" ${done ? 'disabled' : ''} />
        ${n.hint ? `<span class="hp-hint">${esc(n.hint)}</span>` : ''}
      </div>`).join('');
    const v = it.verification;
    const verifyHtml = v ? `<div class="hp-verify ${v.ok ? 'ok' : 'fail'}">${v.ok ? '✅ AI đã xác thực' : '⚠️ AI chưa xác nhận'}: ${esc(v.reason)} <span class="hp-hint">(${esc(fmt(v.at))})</span></div>` : '';
    return `
      <article class="hp-card sev-${esc(it.severity)} ${done ? 'is-done' : ''}" data-hp-id="${esc(it.id)}">
        <h3>${done ? '✅' : '🟠'} ${esc(it.title)}</h3>
        <div class="hp-meta">Từ ${esc(it.source?.by || 'AI')}${it.source?.nodeName ? ` • ${esc(it.source.nodeName)}` : ''}${it.source?.engine ? ` • ${esc(it.source.engine)}` : ''} • ${esc(fmt(it.createdAt))}${done ? ` • xong ${esc(fmt(it.completedAt))}` : ''}</div>
        ${it.detail ? `<div class="hp-detail">${esc(it.detail)}</div>` : ''}
        ${it.steps?.length ? `<ol class="hp-steps">${it.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
        ${needs}
        ${done ? '' : `<div class="hp-field"><label>Ghi chú cho AI (tuỳ chọn)</label><textarea rows="2" data-hp-note placeholder="Bạn đã làm gì?">${esc(it.userNote)}</textarea></div>`}
        ${verifyHtml}
        <div class="hp-row">
          ${done
            ? `<button type="button" class="hp-btn" data-hp-act="reopen">↩️ Mở lại</button><button type="button" class="hp-btn hp-btn-danger" data-hp-act="delete">🗑️ Xoá</button>`
            : `<button type="button" class="hp-btn hp-btn-primary" data-hp-act="complete" ${verifying ? 'disabled' : ''}>${verifying ? '⏳ AI đang kiểm tra...' : '✅ Hoàn tất'}</button>
               <button type="button" class="hp-btn" data-hp-act="save" ${verifying ? 'disabled' : ''}>💾 Lưu thông tin</button>
               <button type="button" class="hp-btn hp-btn-danger" data-hp-act="delete">🗑️ Bỏ qua</button>`}
        </div>
      </article>`;
  }

  function render(force = false) {
    const pending = items.filter((i) => i.status !== 'done');
    const done = items.filter((i) => i.status === 'done');
    $('hp-count-pending').textContent = pending.length;
    $('hp-count-done').textContent = done.length;
    const shown = tab === 'done' ? done : pending;
    const fp = tab + JSON.stringify(shown) + [...busy].join(',');
    if (!force && fp === lastFp) return;
    if (!force && document.activeElement && document.activeElement.closest?.('.hp-card')) return; // đừng phá ô đang nhập
    lastFp = fp;
    $('hp-list').innerHTML = shown.length
      ? shown.map(cardHtml).join('')
      : `<div class="hp-empty">${tab === 'done' ? 'Chưa có việc nào hoàn thành.' : '🎉 Không có việc nào đang cần bạn hỗ trợ.'}</div>`;
  }

  async function load(force = false) {
    try {
      const data = await api('/api/help/requests');
      items = data.items || [];
      render(force);
    } catch (err) {
      $('hp-list').innerHTML = `<div class="hp-empty">⚠️ ${esc(err.message)}</div>`;
    }
  }

  function collect(card) {
    const values = {};
    card.querySelectorAll('[data-hp-key]').forEach((inp) => {
      if (inp.value !== '') values[inp.getAttribute('data-hp-key')] = inp.value;
    });
    const note = card.querySelector('[data-hp-note]')?.value || '';
    return { values, note };
  }

  document.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest?.('[data-hp-tab]');
    if (tabBtn) {
      tab = tabBtn.getAttribute('data-hp-tab');
      document.querySelectorAll('.hp-tab').forEach((b) => b.classList.toggle('active', b === tabBtn));
      render(true);
      return;
    }
    if (e.target.closest?.('#btn-hp-refresh')) { load(true); return; }
    const a = e.target.closest?.('[data-hp-act]');
    if (!a) return;
    const card = a.closest('[data-hp-id]');
    const id = card?.getAttribute('data-hp-id');
    if (!id) return;
    const act = a.getAttribute('data-hp-act');
    try {
      if (act === 'save') {
        await api(`/api/help/requests/${encodeURIComponent(id)}/provide`, { method: 'POST', body: JSON.stringify(collect(card)) });
        toast('💾 Đã lưu thông tin cho AI.');
      } else if (act === 'complete') {
        busy.add(id);
        a.disabled = true;
        a.textContent = '⏳ AI đang kiểm tra...';
        const data = await api(`/api/help/requests/${encodeURIComponent(id)}/complete`, { method: 'POST', body: JSON.stringify(collect(card)) });
        toast(data.verified ? '✅ AI đã xác thực — việc đã hoàn tất!' : `⚠️ Chưa đạt: ${data.item?.verification?.reason || 'AI chưa xác nhận.'}`);
      } else if (act === 'reopen') {
        await api(`/api/help/requests/${encodeURIComponent(id)}/reopen`, { method: 'POST', body: '{}' });
      } else if (act === 'delete') {
        if (!confirm('Xoá yêu cầu này?')) return;
        await api(`/api/help/requests/${encodeURIComponent(id)}`, { method: 'DELETE' });
      }
    } catch (err) {
      toast(`❌ ${err.message}`);
    } finally {
      busy.delete(id);
      load(true);
    }
  });

  load(true);
  setInterval(() => load(false), 5000);
})();
