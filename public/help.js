'use strict';
(function () {
  let tab = 'pending';
  let items = [];
  let lastFp = '';
  const MAX_HELP_RESPONSE_CHARS = 32000;
  const draftResponses = new Map();
  const draftNotes = new Map();
  const busy = new Set();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function autoSizeTextarea(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    const nextH = Math.max(140, Math.min(520, ta.scrollHeight || 140));
    ta.style.height = `${nextH}px`;
  }

  function updateResponseCounter(card, ta) {
    const counter = card?.querySelector?.('[data-hp-counter]');
    if (!counter || !ta) return;
    const val = String(ta.value ?? '');
    const len = val.length;
    const lines = val ? val.replace(/\r\n?/g, '\n').split('\n').length : 0;
    counter.textContent = `${len.toLocaleString('vi-VN')} ký tự • ${lines.toLocaleString('vi-VN')} dòng (tối đa ${MAX_HELP_RESPONSE_CHARS.toLocaleString('vi-VN')} ký tự)`;
    counter.style.color = len > MAX_HELP_RESPONSE_CHARS ? '#fca5a5' : '';
  }

  function toast(msg) {
    const el = $('hp-toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 4200);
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

  function shouldDefaultArchLink(it) {
    if (it.projectId) return true;
    const text = `${it.title || ''} ${it.detail || ''} ${it.taskGoal || ''}`;
    return /(tunlink|code|src\/|public\/|module|api|swarm|server\.mjs|bug|refactor)/i.test(text);
  }

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
    return ok;
  }

  function cardHtml(it) {
    const done = it.status === 'done';
    const verifying = it.status === 'verifying' || busy.has(it.id);
    const isAdvice = String(it.kind || 'manual_action') === 'ai_advice';
    const kindBadge = isAdvice
      ? '<span class="hp-kind-badge is-advice">🧠 Swarm cần phương án</span>'
      : '<span class="hp-kind-badge is-manual">✋ Cần thao tác tay</span>';
    const attempted = Array.isArray(it.attemptedSteps) ? it.attemptedSteps.filter(Boolean) : [];
    const defaultArch = shouldDefaultArchLink(it);

    const needs = (it.needs || []).map((n) => `
      <div class="hp-field">
        <label for="hp-${esc(it.id)}-${esc(n.key)}">${esc(n.label)}${n.secret ? ' 🔒' : ''}</label>
        <input id="hp-${esc(it.id)}-${esc(n.key)}" data-hp-key="${esc(n.key)}" type="${n.secret ? 'password' : 'text'}" autocomplete="off"
          value="${esc(n.value)}" placeholder="${n.secret && n.provided ? '•••• đã nhập (nhập lại để đổi)' : esc(n.hint || '')}" ${done ? 'disabled' : ''} />
        ${n.hint ? `<span class="hp-hint">${esc(n.hint)}</span>` : ''}
      </div>`).join('');

    const summaryHtml = `
      <div class="hp-summary-grid">
        <div><strong>Đang làm gì:</strong> ${esc(it.taskGoal || it.title)}</div>
        ${attempted.length > 0
          ? `<div><strong>Swarm đã tự thử (${attempted.length}):</strong><ol class="hp-attempted">${attempted.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`
          : ''}
        <div><strong>Đang vướng ở đâu:</strong> ${esc(it.blockerError || it.detail || 'Chưa có chi tiết lỗi.')}</div>
      </div>`;

    const aiBridgeHtml = done
      ? (it.responseText ? `<div class="hp-verify ok"><strong>📩 Phản hồi đã gửi cho Swarm:</strong><div class="hp-detail">${esc(it.responseText)}</div>${it.resumedJobId ? `<div class="hp-hint">🚀 Job Swarm tiếp nối: <code>${esc(it.resumedJobId)}</code>${it.memorySaved ? ' • 🧠 Đã lưu MCP Memory' : ''}</div>` : ''}</div>` : '')
      : `
        <div class="hp-ai-bridge">
          <div class="hp-ai-bridge-head">
            <button type="button" class="hp-btn hp-btn-accent" data-hp-act="copy-prompt" ${verifying ? 'disabled' : ''}>📋 Copy câu hỏi gửi AI ngoài (Gemini / Claude / GPT)</button>
            <label class="hp-check">
              <input type="checkbox" data-hp-include-arch ${defaultArch ? 'checked' : ''} />
              <span>Đính kèm Arch Link Online (10p)</span>
            </label>
          </div>
          <div class="hp-field" style="margin:6px 0;">
            <textarea rows="6" class="hp-response-textarea" data-hp-response wrap="soft" spellcheck="false" placeholder="Dán câu trả lời thuần hoặc Prompt hướng dẫn vào đây (hỗ trợ tối đa 32.000 ký tự, giữ nguyên Markdown &amp; xuống dòng)...">${esc(draftResponses.get(it.id) || '')}</textarea>
            <div class="hp-hint hp-response-counter" data-hp-counter></div>
          </div>
          <div class="hp-row" style="margin-top:6px;align-items:center;justify-content:space-between;">
            <label class="hp-check">
              <input type="checkbox" data-hp-save-mem checked />
              <span>Tự động lưu kinh nghiệm vào MCP Memory</span>
            </label>
            <button type="button" class="hp-btn hp-btn-primary" data-hp-act="respond" ${verifying ? 'disabled' : ''}>🚀 Gửi &amp; để Swarm tự chạy tiếp</button>
          </div>
        </div>`;

    const v = it.verification;
    const verifyHtml = v ? `<div class="hp-verify ${v.ok ? 'ok' : 'fail'}">${v.ok ? '✅ Đã xác nhận' : '⚠️ Chưa xác nhận'}: ${esc(v.reason)} <span class="hp-hint">(${esc(fmt(v.at))})</span></div>` : '';

    return `
      <article class="hp-card sev-${esc(it.severity)} kind-${esc(it.kind || 'manual_action')} ${done ? 'is-done' : ''}" data-hp-id="${esc(it.id)}">
        <div class="hp-card-head">
          <h3>${done ? '✅' : (isAdvice ? '🧠' : '🟠')} ${esc(it.title)}</h3>
          ${kindBadge}
        </div>
        <div class="hp-meta">Từ ${esc(it.source?.by || 'AI')}${it.source?.nodeName ? ` • ${esc(it.source.nodeName)}` : ''}${it.source?.engine ? ` • ${esc(it.source.engine)}` : ''} • ${esc(fmt(it.createdAt))}${done ? ` • xong ${esc(fmt(it.completedAt))}` : ''}</div>
        ${summaryHtml}
        ${it.steps?.length && !isAdvice ? `<ol class="hp-steps">${it.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
        ${needs}
        ${done ? '' : `<div class="hp-field"><label>Ghi chú thao tác tay (tuỳ chọn)</label><textarea rows="2" data-hp-note placeholder="Bạn đã làm gì?">${esc(draftNotes.has(it.id) ? draftNotes.get(it.id) : (it.userNote || ''))}</textarea></div>`}
        ${aiBridgeHtml}
        ${verifyHtml}
        <div class="hp-row">
          ${done
            ? `<button type="button" class="hp-btn" data-hp-act="reopen">↩️ Mở lại</button><button type="button" class="hp-btn hp-btn-danger" data-hp-act="delete">🗑️ Xoá</button>`
            : `<button type="button" class="hp-btn" data-hp-act="complete" ${verifying ? 'disabled' : ''}>${verifying ? '⏳ Đang xử lý...' : '✅ Hoàn tất'}</button>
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
    if (!force && document.activeElement && document.activeElement.closest?.('.hp-card')) return;
    lastFp = fp;
    $('hp-list').innerHTML = shown.length
      ? shown.map(cardHtml).join('')
      : `<div class="hp-empty">${tab === 'done' ? 'Chưa có việc nào hoàn thành.' : '🎉 Không có việc nào đang cần bạn hỗ trợ.'}</div>`;
    $('hp-list').querySelectorAll('.hp-card').forEach((card) => {
      const ta = card.querySelector('[data-hp-response]');
      if (ta) {
        autoSizeTextarea(ta);
        updateResponseCounter(card, ta);
      }
    });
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

  document.addEventListener('input', (e) => {
    const respTa = e.target.closest?.('[data-hp-response]');
    if (respTa) {
      const card = respTa.closest('[data-hp-id]');
      const id = card?.getAttribute('data-hp-id');
      if (id) draftResponses.set(id, respTa.value);
      autoSizeTextarea(respTa);
      updateResponseCounter(card, respTa);
      return;
    }
    const noteTa = e.target.closest?.('[data-hp-note]');
    if (noteTa) {
      const card = noteTa.closest('[data-hp-id]');
      const id = card?.getAttribute('data-hp-id');
      if (id) draftNotes.set(id, noteTa.value);
    }
  });

  document.addEventListener('paste', (e) => {
    const respTa = e.target.closest?.('[data-hp-response]');
    if (!respTa) return;
    const card = respTa.closest('[data-hp-id]');
    const id = card?.getAttribute('data-hp-id');
    setTimeout(() => {
      if (id) draftResponses.set(id, respTa.value);
      autoSizeTextarea(respTa);
      updateResponseCounter(card, respTa);
    }, 0);
  });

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
      if (act === 'copy-prompt') {
        const includeArchLink = Boolean(card.querySelector('[data-hp-include-arch]')?.checked);
        if (includeArchLink) {
          const modal = $('hp-arch-auth-modal');
          const pwInp = $('hp-inp-swarm-password');
          const errEl = $('hp-arch-auth-err');
          if (modal) {
            modal.dataset.helpId = id;
            if (pwInp) pwInp.value = '';
            errEl?.classList.add('hidden');
            modal.classList.remove('hidden');
            setTimeout(() => pwInp?.focus(), 30);
            return;
          }
        }
        a.disabled = true;
        const data = await api(`/api/help-requests/${encodeURIComponent(id)}/copy-prompt`, {
          method: 'POST',
          body: JSON.stringify({ includeArchLink: false })
        });
        const copied = await copyToClipboard(data.prompt || '');
        toast(copied ? '📋 Đã copy câu hỏi gửi AI ngoài (Gemini / Claude / GPT)!' : '⚠️ Không tự copy được — vui lòng thử lại.');
        return;
      } else if (act === 'respond') {
        const rawResponse = String(card.querySelector('[data-hp-response]')?.value ?? '');
        const responseText = rawResponse.replace(/\r\n?/g, '\n').trim();
        if (!responseText) {
          toast('⚠️ Vui lòng dán câu trả lời hoặc prompt hướng dẫn trước khi gửi.');
          return;
        }
        if (responseText.length > MAX_HELP_RESPONSE_CHARS) {
          toast(`⚠️ Nội dung quá dài (${responseText.length.toLocaleString('vi-VN')} / ${MAX_HELP_RESPONSE_CHARS.toLocaleString('vi-VN')} ký tự). Hãy rút gọn rồi gửi lại.`);
          return;
        }
        const saveToMemory = Boolean(card.querySelector('[data-hp-save-mem]')?.checked);
        busy.add(id);
        a.disabled = true;
        a.textContent = '⏳ Đang gửi & đánh thức Swarm...';
        const data = await api(`/api/help-requests/${encodeURIComponent(id)}/respond`, {
          method: 'POST',
          body: JSON.stringify({ responseText, saveToMemory })
        });
        draftResponses.delete(id);
        draftNotes.delete(id);
        const jobHint = data.resumedJobId ? ` (Job ${data.resumedJobId})` : '';
        const memHint = data.memorySaved ? ' • đã lưu MCP Memory' : '';
        toast(`🚀 Đã gửi & kích hoạt Swarm tự chạy tiếp${jobHint}${memHint}!`);
      } else if (act === 'save') {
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
      a.disabled = false;
      load(true);
    }
  });

  const closeHpAuthModal = () => {
    const pwInp = $('hp-inp-swarm-password');
    if (pwInp) pwInp.value = '';
    $('hp-arch-auth-err')?.classList.add('hidden');
    $('hp-arch-auth-modal')?.classList.add('hidden');
  };
  $('hp-btn-cancel-auth')?.addEventListener('click', closeHpAuthModal);
  $('hp-arch-auth-modal')?.addEventListener('click', (e) => {
    if (e.target === $('hp-arch-auth-modal')) closeHpAuthModal();
  });
  $('hp-arch-auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const modal = $('hp-arch-auth-modal');
    const id = modal?.dataset?.helpId || '';
    const pwInp = $('hp-inp-swarm-password');
    const errEl = $('hp-arch-auth-err');
    const confirmBtn = $('hp-btn-confirm-auth');
    const swarmPassword = String(pwInp?.value || '');
    if (!id || !swarmPassword) return;
    if (confirmBtn) confirmBtn.disabled = true;
    errEl?.classList.add('hidden');
    try {
      const ttlMin = Number($('hp-sel-ttl')?.value) === 5 ? 5 : 10;
      const maxReads = Number($('hp-sel-reads')?.value) === 1 ? 1 : 2;
      const data = await api(`/api/help-requests/${encodeURIComponent(id)}/copy-prompt`, {
        method: 'POST',
        body: JSON.stringify({ includeArchLink: true, swarmPassword, ttlMin, maxReads })
      });
      if (pwInp) pwInp.value = '';
      closeHpAuthModal();
      const copied = await copyToClipboard(data.prompt || '');
      if (data.isLocalOnly) {
        toast('📋 Đã copy prompt (⚠️ chưa có Tunnel Online nên Arch Link là link nội bộ).');
      } else {
        toast(copied ? '📋 Đã copy prompt kèm Arch Link AES-256-GCM (10p)!' : '⚠️ Không tự copy được — vui lòng thử lại.');
      }
    } catch (err) {
      if (pwInp) pwInp.value = '';
      if (errEl) {
        errEl.textContent = err?.message || 'Xác thực thất bại.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (confirmBtn) confirmBtn.disabled = false;
    }
  });

  load(true);
  setInterval(() => load(false), 5000);
})();
