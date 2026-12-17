/* TunLink Connect & Integration Hub — Integration Studio (vanilla JS) */
(() => {
  'use strict';

  const API = '/api/hub';
  const state = {
    data: null,
    tab: 'keys',
    poll: null,
    pollTick: 0,
    snippets: null,
    snippetTab: 'curl',
    secretModal: null
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const TYPE_ICON = {
    generic: '🌐',
    telegram: '✈️',
    discord: '🎮',
    n8n: '🔁',
    custom: '🧩',
    rest: '🔗',
    homeassistant: '🏠'
  };

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) {
    const num = Number(n) || 0;
    if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
    return String(num);
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('vi-VN', { hour12: false });
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('vi-VN');
  }

  function toast(message, bad = false) {
    const wrap = $('#toast');
    const el = document.createElement('div');
    el.className = `toast-item${bad ? ' bad' : ''}`;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(8px)';
      el.style.transition = 'all .18s ease';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  async function copyText(text) {
    const value = String(text || '');
    if (!value) return false;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        return true;
      } catch {
        return false;
      }
    }
  }

  async function api(path, options = {}) {
    const opt = { credentials: 'same-origin', ...options };
    if (opt.body && typeof opt.body !== 'string') {
      opt.headers = { 'Content-Type': 'application/json', ...(opt.headers || {}) };
      opt.body = JSON.stringify(opt.body);
    }
    const res = await fetch(`${API}${path}`, opt);
    let data = {};
    try {
      // Body có thể là trang lỗi HTML (502/504) -> không được để SyntaxError thoát ra.
      const parsed = await res.json().catch(() => null);
      if (parsed && typeof parsed === 'object') data = parsed;
    } catch {}
    if (res.status === 401) {
      $('#authBanner').classList.remove('hidden');
    }
    if (!res.ok) {
      const err = new Error(data?.error || data?.message || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    if (!data || typeof data !== 'object') return {};
    return data;
  }

  /* ------------------------------------------------------------------ */
  /* Load & render                                                      */
  /* ------------------------------------------------------------------ */

  async function load({ silent = false } = {}) {
    if (!silent) {
      $('#healthPill').innerHTML = '<span class="spinner"></span> Đang tải';
    }
    try {
      const data = await api('/state');
      state.data = data;
      $('#authBanner').classList.add('hidden');
      $('#healthPill').innerHTML = '<span class="dot"></span> Hub online';
      $('#healthPill').className = 'pill ok';
      renderAll();
    } catch (err) {
      $('#healthPill').innerHTML = '<span class="dot"></span> Mất kết nối';
      $('#healthPill').className = 'pill bad';
      if (err.status === 401) {
        $('#authBanner').classList.remove('hidden');
        $('#keysList').innerHTML = `<div class="empty"><strong>Cần đăng nhập</strong>Đăng nhập TunLink để xem API key và connector.</div>`;
      } else if (!silent) {
        toast(err.message, true);
      }
    }
  }

  function renderAll() {
    renderStats();
    renderEndpoints();
    renderKeys();
    renderConnectors();
    renderTools();
    renderInspector(state.data?.inspector || []);
    renderEvents(state.data?.events || []);
  }

  function renderStats() {
    const d = state.data;
    if (!d) return;
    const s = d.stats || {};
    $('#versionPill').textContent = d.version ? `v${d.version}` : 'v—';
    $('#statKeys').textContent = fmtNum(s.activeKeys || 0);
    $('#statKeysSub').textContent = `${s.totalKeys || 0} key · ${s.revokedKeys || 0} đã thu hồi`;
    $('#statToday').textContent = fmtNum(s.todayRequests || 0);
    $('#statTodaySub').textContent = 'request qua hub';
    $('#statTotal').textContent = fmtNum(s.requests || 0);
    $('#statTotalSub').textContent = `${fmtNum(s.errors || 0)} lỗi · ${fmtNum((s.promptTokens || 0) + (s.completionTokens || 0))} token ước tính`;
    const conns = d.connectors || [];
    $('#statConnectors').textContent = fmtNum(conns.filter((c) => c.enabled).length);
    $('#statConnectorsSub').textContent = `${conns.length} connector · ${fmtNum((d.tools || []).length)} tool`;

    $('#tabKeysCount').textContent = String((d.keys || []).length);
    $('#tabConnectorsCount').textContent = String(conns.length);
    $('#tabToolsCount').textContent = String((d.tools || []).length);
    $('#tabInspectorCount').textContent = String((d.inspector || []).length);
  }

  function renderEndpoints() {
    const ep = state.data?.endpoints || {};
    $('#epV1').textContent = `${ep.v1 || '…'}`;
    $('#epModels').textContent = `${ep.v1 || ''}/models`;
    $('#epWebhook').textContent = ep.webhookTemplate || '…';
  }

  function tierBadge(tier) {
    const map = { free: 'warn', standard: '', pro: 'ok', unlimited: 'ok' };
    return `<span class="pill ${map[tier] || ''}">${esc((tier || 'standard').toUpperCase())}</span>`;
  }

  function usageMeter(current, limit) {
    if (!limit) return '<span class="mono" style="color:var(--hub-ok)">không giới hạn</span>';
    const pct = Math.min(100, Math.round((Number(current) || 0) * 100 / limit));
    return `
      <div>${fmtNum(current)} / ${fmtNum(limit)} hôm nay</div>
      <div class="meter"><span style="width:${pct}%"></span></div>`;
  }

  function renderKeys() {
    const list = state.data?.keys || [];
    const wrap = $('#keysList');
    if (!list.length) {
      wrap.innerHTML = `<div class="empty"><strong>Chưa có API key nào</strong>Tạo key đầu tiên để nối Cursor, VS Code, OpenCode hoặc n8n vào TunLink.</div>`;
      return;
    }
    wrap.innerHTML = list
      .map((k) => {
        const revoked = Boolean(k.revokedAt);
        const active = k.enabled && !revoked;
        return `
        <article class="card ${active ? '' : 'disabled'}" data-key="${esc(k.id)}">
          <div class="card-top">
            <div class="card-icon teal">🔑</div>
            <div class="card-title">
              <h4>${esc(k.name)}</h4>
              <div class="meta">
                <span>${esc(k.app)}</span>
                ${tierBadge(k.tier)}
                ${revoked ? '<span class="pill bad">ĐÃ THU HỒI</span>' : active ? '<span class="pill ok">HOẠT ĐỘNG</span>' : '<span class="pill warn">TẠM KHÓA</span>'}
              </div>
            </div>
            ${revoked ? '' : `<button type="button" class="toggle ${active ? 'on' : ''}" data-action="toggle-key" data-id="${esc(k.id)}" title="${active ? 'Tạm khóa' : 'Bật lại'}"></button>`}
          </div>
          <div class="copy-line">
            <code>${esc(k.prefix)}…</code>
            <button type="button" class="icon-btn" data-action="copy-key-prefix" data-id="${esc(k.id)}">Copy</button>
          </div>
          <div class="kv">
            <div class="k">Model</div><div class="v mono">${esc((k.allowedModels || ['*']).join(', '))}</div>
            <div class="k">Giới hạn</div><div class="v">${k.rpmLimit ? `${k.rpmLimit} req/phút` : 'không giới hạn/phút'}</div>
            <div class="k">Hôm nay</div><div class="v">${usageMeter(k.todayRequests, k.dailyRequestLimit)}</div>
            <div class="k">Tạo lúc</div><div class="v">${fmtDate(k.createdAt)} · ${esc(k.createdBy || 'portal')}</div>
            <div class="k">Dùng lần cuối</div><div class="v">${k.lastUsedAt ? `${fmtTime(k.lastUsedAt)} ${fmtDate(k.lastUsedAt)}` : 'chưa dùng'}</div>
          </div>
          <div class="card-actions">
            <button type="button" class="btn small" data-action="snippets" data-id="${esc(k.id)}">📋 Snippets</button>
            ${revoked ? '' : `<button type="button" class="btn small" data-action="rotate-key" data-id="${esc(k.id)}">↻ Tạo lại key</button>`}
            ${revoked ? '' : `<button type="button" class="btn small danger" data-action="revoke-key" data-id="${esc(k.id)}">Thu hồi</button>`}
            <button type="button" class="btn small ghost" data-action="delete-key" data-id="${esc(k.id)}">Xoá</button>
          </div>
        </article>`;
      })
      .join('');
  }

  function renderConnectors() {
    const list = state.data?.connectors || [];
    const tools = state.data?.tools || [];
    const toolName = (id) => tools.find((t) => t.id === id)?.name || id;
    const wrap = $('#connectorsList');
    if (!list.length) {
      wrap.innerHTML = `<div class="empty"><strong>Chưa có connector nào</strong>Thêm connector mẫu (Telegram, Discord, n8n, REST) để nhận sự kiện từ bên ngoài.</div>`;
      return;
    }
    wrap.innerHTML = list
      .map((c) => {
        const ep = state.data?.endpoints?.origin || '';
        const hook = `${ep}/hub/webhook/${c.id}`;
        return `
        <article class="card ${c.enabled ? '' : 'disabled'}" data-conn="${esc(c.id)}">
          <div class="card-top">
            <div class="card-icon violet">${TYPE_ICON[c.type] || '🔌'}</div>
            <div class="card-title">
              <h4>${esc(c.name)}</h4>
              <div class="meta">
                <span>${esc(c.type)}</span>
                <span class="pill">${esc(c.model || 'swarm/auto')}</span>
                ${c.enabled ? '<span class="pill ok">BẬT</span>' : '<span class="pill warn">TẮT</span>'}
              </div>
            </div>
            <button type="button" class="toggle ${c.enabled ? 'on' : ''}" data-action="toggle-conn" data-id="${esc(c.id)}" title="${c.enabled ? 'Tắt' : 'Bật'}"></button>
          </div>
          <div class="copy-line">
            <code>${esc(hook)}</code>
            <button type="button" class="icon-btn" data-action="copy-hook" data-url="${esc(hook)}">Copy</button>
          </div>
          <div class="kv">
            <div class="k">Secret</div><div class="v mono">${c.hasSecret ? esc(c.secretPreview) : 'không yêu cầu'}</div>
            <div class="k">Đích gửi ra</div><div class="v">${c.targetToolIds?.length ? c.targetToolIds.map((id) => `<span class="pill">${esc(toolName(id))}</span>`).join(' ') : '<span style="color:var(--hub-dim)">chưa gắn tool</span>'}</div>
            <div class="k">Nhận / xử lý</div><div class="v">${fmtNum(c.received)} / ${fmtNum(c.processed)} · ${fmtNum(c.errors)} lỗi</div>
            <div class="k">Sự kiện cuối</div><div class="v">${c.lastAt ? `${fmtTime(c.lastAt)} ${fmtDate(c.lastAt)}` : 'chưa có'}${c.lastError ? `<div style="color:var(--hub-danger);font-size:11.5px">${esc(c.lastError)}</div>` : ''}</div>
          </div>
          <div class="test-result hidden"></div>
          <div class="card-actions">
            <button type="button" class="btn small primary" data-action="test-conn" data-id="${esc(c.id)}">⚡ Test</button>
            <button type="button" class="btn small" data-action="edit-conn" data-id="${esc(c.id)}">Sửa</button>
            <button type="button" class="btn small ghost" data-action="rotate-conn-secret" data-id="${esc(c.id)}">Đổi secret</button>
            <button type="button" class="btn small danger" data-action="delete-conn" data-id="${esc(c.id)}">Xoá</button>
          </div>
        </article>`;
      })
      .join('');
  }

  function renderTools() {
    const list = state.data?.tools || [];
    const wrap = $('#toolsList');
    if (!list.length) {
      wrap.innerHTML = `<div class="empty"><strong>Chưa có outbound tool</strong>Tool là nơi AI gửi kết quả ra: REST, Telegram, Discord, n8n, Home Assistant.</div>`;
      return;
    }
    wrap.innerHTML = list
      .map((t) => {
        const end = t.config?.url || t.config?.webhookUrl || t.config?.baseUrl || '—';
        const last = t.lastResult;
        return `
        <article class="card ${t.enabled ? '' : 'disabled'}" data-tool="${esc(t.id)}">
          <div class="card-top">
            <div class="card-icon">${TYPE_ICON[t.type] || '🧰'}</div>
            <div class="card-title">
              <h4>${esc(t.name)}</h4>
              <div class="meta"><span>${esc(t.type)}</span>${t.enabled ? '<span class="pill ok">BẬT</span>' : '<span class="pill warn">TẮT</span>'}</div>
            </div>
            <button type="button" class="toggle ${t.enabled ? 'on' : ''}" data-action="toggle-tool" data-id="${esc(t.id)}" title="${t.enabled ? 'Tắt' : 'Bật'}"></button>
          </div>
          <div class="copy-line"><code>${esc(end)}</code><button type="button" class="icon-btn" data-action="copy-hook" data-url="${esc(end)}">Copy</button></div>
          <div class="kv">
            <div class="k">Mô tả</div><div class="v">${esc(t.description || '—')}</div>
            <div class="k">Lần gửi cuối</div><div class="v">${last ? `${last.ok ? '✅' : '❌'} ${fmtTime(last.at)} · ${last.status ? `HTTP ${last.status}` : esc(last.error || '')}` : 'chưa gửi'}</div>
          </div>
          <div class="test-result hidden"></div>
          <div class="card-actions">
            <button type="button" class="btn small primary" data-action="test-tool" data-id="${esc(t.id)}">⚡ Test</button>
            <button type="button" class="btn small" data-action="edit-tool" data-id="${esc(t.id)}">Sửa JSON</button>
            <button type="button" class="btn small danger" data-action="delete-tool" data-id="${esc(t.id)}">Xoá</button>
          </div>
        </article>`;
      })
      .join('');
  }

  function renderInspector(events) {
    const body = $('#inspectorBody');
    if (!body) return;
    if (!events.length) {
      body.innerHTML = `<tr><td colspan="7" style="color:var(--hub-muted)">Chưa có request nào. Gọi thử <code>/v1/models</code> bằng key vừa tạo để thấy log tại đây.</td></tr>`;
      return;
    }
    body.innerHTML = events
      .map((e) => {
        const statusCls = e.ok ? 'ok' : 'err';
        const title = `${e.ip || ''} · ${e.ua || ''}${e.error ? ` · ${e.error}` : ''}`;
        return `<tr title="${esc(title)}">
          <td class="mono">${fmtTime(e.at)}</td>
          <td><div>${esc(e.app || '—')}</div><div style="color:var(--hub-dim);font-size:11px">${esc(e.keyName || '')}</div></td>
          <td class="mono">${esc(e.endpoint)}${e.stream ? ' <span class="pill">SSE</span>' : ''}</td>
          <td class="mono">${esc(e.model || '—')}</td>
          <td>${esc(e.nodeName || e.node || '—')}</td>
          <td class="mono">${Number(e.ms) || 0}</td>
          <td><span class="status-code ${statusCls}">${e.status}</span></td>
        </tr>`;
      })
      .join('');
  }

  function renderEvents(events) {
    const body = $('#eventsBody');
    if (!body) return;
    if (!events.length) {
      body.innerHTML = `<tr><td colspan="7" style="color:var(--hub-muted)">Chưa có sự kiện nào.</td></tr>`;
      return;
    }
    body.innerHTML = events
      .map((e) => {
        const sent = (e.deliveries || [])
          .map((d) => `${d.ok ? '✅' : '❌'} ${esc(d.toolName || d.toolId || d.type)}`)
          .join('<br />') || '—';
        return `<tr>
          <td class="mono">${fmtTime(e.at)}</td>
          <td>${esc(e.connectorName || e.connectorId)}</td>
          <td class="mono">${esc(e.event)}</td>
          <td title="${esc(e.preview || '')}">${esc((e.preview || '').slice(0, 90))}${(e.preview || '').length > 90 ? '…' : ''}</td>
          <td>${sent}</td>
          <td class="mono">${Number(e.ms) || 0}</td>
          <td><span class="status-code ${e.ok ? 'ok' : 'err'}">${e.ok ? 'OK' : 'ERR'}</span></td>
        </tr>`;
      })
      .join('');
  }

  /* ------------------------------------------------------------------ */
  /* Modal helpers                                                      */
  /* ------------------------------------------------------------------ */

  function openModal({ title, subtitle = '', body = '', footer = '', wide = false }) {
    const root = $('#modalRoot');
    root.innerHTML = `
      <div class="modal-backdrop" data-close="1">
        <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
          <div class="modal-head">
            <div>
              <h3>${esc(title)}</h3>
              ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
            </div>
            <button type="button" class="btn ghost small x" data-close="1">✕</button>
          </div>
          <div class="modal-body">${body}</div>
          ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
        </div>
      </div>`;
    root.querySelector('.modal-backdrop').addEventListener('click', (ev) => {
      if (ev.target.dataset.close === '1') closeModal();
    });
  }

  function closeModal() {
    $('#modalRoot').innerHTML = '';
    state.snippets = null;
    state.secretModal = null;
  }

  function field({ id, label, value = '', placeholder = '', type = 'text', hint = '', full = false, rows = 0, options = null }) {
    const attr = id ? `id="${esc(id)}"` : '';
    let control;
    if (options) {
      control = `<select ${attr}>${options.map((o) => `<option value="${esc(o.value)}"${String(o.value) === String(value) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    } else if (rows > 0) {
      control = `<textarea ${attr} rows="${rows}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`;
    } else {
      control = `<input ${attr} type="${esc(type)}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" />`;
    }
    return `<div class="field ${full ? 'full' : ''}">
      <label for="${esc(id)}">${esc(label)}${hint ? ` <span class="hint">${esc(hint)}</span>` : ''}</label>
      ${control}
    </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* API keys                                                           */
  /* ------------------------------------------------------------------ */

  function openCreateKey() {
    const d = state.data || {};
    const tiers = d.tierPresets || {};
    const apps = d.appPresets || [];
    const tierOptions = Object.entries(tiers).map(([key, t]) => ({
      value: key,
      label: `${t.label} — ${t.rpmLimit ? `${t.rpmLimit} req/phút` : 'không giới hạn/phút'}, ${t.dailyRequestLimit ? `${t.dailyRequestLimit} req/ngày` : 'không giới hạn/ngày'}`
    }));
    openModal({
      title: 'Tạo API Key cho ứng dụng',
      subtitle: 'Key chỉ hiển thị một lần. TunLink lưu hash SHA-256, không lưu plaintext.',
      body: `<form id="createKeyForm" class="form-grid">
        ${field({ id: 'keyName', label: 'Tên key', placeholder: 'VD: Cursor trên MacBook', full: true })}
        ${field({ id: 'keyApp', label: 'Ứng dụng', options: apps.map((a) => ({ value: a, label: a })) })}
        ${field({ id: 'keyTier', label: 'Gói giới hạn', value: 'standard', options: tierOptions })}
        ${field({ id: 'keyModels', label: 'Model được phép', value: '*', placeholder: '* hoặc swarm/auto,swarm/coding', hint: 'Dùng * cho tất cả, swarm/* cho model swarm', full: true })}
        ${field({ id: 'keyRpm', label: 'Request / phút', value: '60', type: 'number', hint: '0 = không giới hạn' })}
        ${field({ id: 'keyDaily', label: 'Request / ngày', value: '5000', type: 'number', hint: '0 = không giới hạn' })}
        ${field({ id: 'keyExpiry', label: 'Hết hạn (tuỳ chọn)', type: 'date' })}
        ${field({ id: 'keyNote', label: 'Ghi chú', placeholder: 'Mục đích sử dụng…' })}
      </form>`,
      footer: `<button type="button" class="btn ghost" data-close="1">Huỷ</button>
        <button type="submit" form="createKeyForm" class="btn primary" id="createKeySubmit">Tạo key</button>`
    });
    $('#createKeyForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = $('#createKeySubmit');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Đang tạo';
      try {
        const out = await api('/keys', {
          method: 'POST',
          body: {
            name: $('#keyName').value,
            app: $('#keyApp').value,
            tier: $('#keyTier').value,
            allowedModels: $('#keyModels').value,
            rpmLimit: Number($('#keyRpm').value),
            dailyRequestLimit: Number($('#keyDaily').value),
            expiresAt: $('#keyExpiry').value || '',
            note: $('#keyNote').value
          }
        });
        closeModal();
        await load({ silent: true });
        openSecretModal({ key: out.key, secret: out.secret, snippets: out.snippets, mode: 'key' });
        toast('Đã tạo API key.');
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = 'Tạo key';
      }
    });
  }

  function openSecretModal({ key, secret, snippets, mode = 'key', webhookUrl = '' }) {
    state.snippets = snippets || {};
    state.snippetTab = 'curl';
    state.secretModal = { key, secret, mode, webhookUrl };
    const isKey = mode === 'key';
    openModal({
      title: isKey ? `API key: ${key.name}` : `Connector: ${key.name}`,
      subtitle: 'Copy ngay — giá trị bí mật chỉ hiển thị một lần trong cửa sổ này.',
      wide: true,
      body: `
        <div class="note warn" style="margin-bottom:12px">⚠️ Lưu secret ở nơi an toàn. Đóng cửa sổ này là không xem lại được; nếu mất, hãy tạo lại key/secret.</div>
        <div class="secret-box">
          <code id="secretValue">${esc(secret || '')}</code>
          <button type="button" class="btn small primary" data-copy-secret="1">Copy secret</button>
        </div>
        ${!isKey && webhookUrl ? `
          <div style="margin-top:12px">
            <label style="font-size:12px;color:var(--hub-muted);font-weight:600">Webhook URL</label>
            <div class="copy-line"><code id="connHook">${esc(webhookUrl)}</code><button type="button" class="icon-btn" data-copy-el="connHook">Copy</button></div>
          </div>` : ''}
        <div class="section-gap">
          <div class="code-head"><span>Đoạn mã nối nhanh</span><button type="button" class="btn small" id="copySnippetBtn">Copy đoạn đang xem</button></div>
          <div class="snippet-tabs" id="snippetTabs"></div>
          <pre class="code" id="snippetCode"></pre>
        </div>`,
      footer: `<button type="button" class="btn primary" data-close="1">Đã lưu, đóng</button>`
    });
    renderSnippetTabs();
  }

  const SNIPPET_TABS = [
    ['curl', 'cURL'],
    ['curlStream', 'cURL streaming'],
    ['openaiPython', 'Python SDK'],
    ['openaiNode', 'Node SDK'],
    ['vscodeContinue', 'VS Code / Continue'],
    ['opencode', 'OpenCode'],
    ['n8n', 'n8n']
  ];

  function renderSnippetTabs() {
    const tabs = $('#snippetTabs');
    if (!tabs) return;
    tabs.innerHTML = SNIPPET_TABS.map(
      ([id, label]) => `<button type="button" class="snippet-tab ${state.snippetTab === id ? 'active' : ''}" data-snippet="${id}">${esc(label)}</button>`
    ).join('');
    const code = state.snippets?.[state.snippetTab] || 'Chưa có snippet cho mục này.';
    $('#snippetCode').textContent = code;
  }

  async function openSnippetsForKey(keyId) {
    try {
      const out = await api(`/snippets?keyId=${encodeURIComponent(keyId)}`);
      state.snippets = out.snippets || {};
      state.snippetTab = 'curl';
      const key = (state.data?.keys || []).find((k) => k.id === keyId);
      openModal({
        title: `Snippets — ${key?.name || 'API key'}`,
        subtitle: 'Key cũ không xem lại được secret. Snippets dùng placeholder; hãy Tạo lại key nếu cần secret thật.',
        wide: true,
        body: `
          <div class="note">Thay <code class="mono">&lt;YOUR_HUB_KEY&gt;</code> bằng secret của key. Base URL đã điền sẵn.</div>
          <div class="snippet-tabs" id="snippetTabs"></div>
          <pre class="code" id="snippetCode"></pre>`,
        footer: `<button type="button" class="btn primary" data-close="1">Đóng</button>`
      });
      renderSnippetTabs();
    } catch (err) {
      toast(err.message, true);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Connectors                                                         */
  /* ------------------------------------------------------------------ */

  function openConnectorGallery() {
    const samples = state.data?.samples?.connectors || [];
    openModal({
      title: 'Thêm connector',
      subtitle: 'Chọn mẫu để có sẵn webhook, prompt và tool đích. Có thể sửa lại sau.',
      wide: true,
      body: `<div class="samples">
        ${samples
          .map(
            (s) => `<button type="button" class="sample-card" data-sample-conn="${esc(s.sampleId)}">
              <div class="ic">${TYPE_ICON[s.type] || '🔌'}</div>
              <h5>${esc(s.name)}</h5>
              <p>${esc(s.description)}</p>
            </button>`
          )
          .join('')}
        <button type="button" class="sample-card" data-sample-conn="__custom">
          <div class="ic">🛠️</div>
          <h5>Connector tùy chỉnh</h5>
          <p>Tự nhập prompt và gắn tool đích sau.</p>
        </button>
      </div>`,
      footer: `<button type="button" class="btn ghost" data-close="1">Huỷ</button>`
    });
  }

  function toolFieldsFor(sampleToolId) {
    const byType = {
      telegram: [
        { key: 'botToken', label: 'Telegram Bot Token', type: 'password', placeholder: '123456:ABC…' },
        { key: 'chatId', label: 'Chat ID', placeholder: '123456789 hoặc -100…' }
      ],
      discord: [{ key: 'webhookUrl', label: 'Discord webhook URL', placeholder: 'https://discord.com/api/webhooks/…', full: true }],
      n8n: [{ key: 'url', label: 'n8n webhook URL', placeholder: 'https://n8n.example.com/webhook/…', full: true }],
      'generic-rest': [{ key: 'url', label: 'REST endpoint URL', placeholder: 'https://example.com/api/events', full: true }],
      'home-assistant': [
        { key: 'baseUrl', label: 'Home Assistant URL', placeholder: 'http://homeassistant.local:8123', full: true },
        { key: 'token', label: 'Long-lived access token', type: 'password', full: true },
        { key: 'domain', label: 'Domain', placeholder: 'notify' },
        { key: 'service', label: 'Service', placeholder: 'notify' }
      ],
      'custom-tool': [{ key: 'url', label: 'Custom tool URL', placeholder: 'https://example.com/hook', full: true }]
    };
    return byType[sampleToolId] || [{ key: 'url', label: 'Endpoint URL', placeholder: 'https://example.com/hook', full: true }];
  }

  function openConnectorForm(sampleId) {
    const sample = (state.data?.samples?.connectors || []).find((s) => s.sampleId === sampleId);
    const custom = !sample;
    const targetToolIds = sample?.targetSampleIds || [];
    const toolFields = targetToolIds
      .flatMap((tid) =>
        toolFieldsFor(tid).map((f) => ({ ...f, id: `toolcfg_${tid}_${f.key}`, sampleToolId: tid, key: f.key }))
      )
      .map((f) => field({ id: f.id, label: `${f.label}`, type: f.type || 'text', placeholder: f.placeholder, full: f.full }))
      .join('');
    openModal({
      title: sample ? `Tạo: ${sample.name}` : 'Connector tùy chỉnh',
      subtitle: 'Điền các trường bên dưới. Có thể bỏ trống phần tool và cấu hình sau.',
      wide: true,
      body: `<form id="connectorForm" class="form-grid">
        ${field({ id: 'connName', label: 'Tên connector', value: sample?.name || 'Connector mới', full: true })}
        ${field({ id: 'connModel', label: 'Model', value: 'swarm/auto', hint: 'swarm/auto, swarm/coding hoặc tên model' })}
        ${field({ id: 'connSecret', label: 'Secret (tuỳ chọn)', placeholder: 'Để trống để tự sinh' })}
        ${field({ id: 'connPrompt', label: 'Prompt xử lý sự kiện', value: sample?.promptTemplate || '', rows: 6, full: true, hint: 'Dùng {{event}}, {{text}}, {{payload}}, {{connector.name}}' })}
        ${field({ id: 'connSystem', label: 'System prompt (tuỳ chọn)', rows: 2, full: true })}
        ${toolFields ? `<div class="field full"><label>Cấu hình tool gửi ra</label><div class="note">Điền token/URL nếu có. Có thể sửa lại trong tab Outbound Tools.</div></div>${toolFields}` : ''}
      </form>`,
      footer: `<button type="button" class="btn ghost" data-close="1">Huỷ</button>
        <button type="submit" form="connectorForm" class="btn primary" id="connSubmit">Tạo connector</button>`
    });
    $('#connectorForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = $('#connSubmit');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Đang tạo';
      const toolConfigs = {};
      for (const tid of targetToolIds) {
        const cfg = {};
        for (const f of toolFieldsFor(tid)) {
          const el = $(`#toolcfg_${tid}_${f.key}`);
          if (el && el.value.trim()) cfg[f.key] = el.value.trim();
        }
        if (Object.keys(cfg).length) toolConfigs[tid] = cfg;
      }
      try {
        const out = await api('/connectors', {
          method: 'POST',
          body: {
            sampleId: custom ? undefined : sampleId,
            name: $('#connName').value,
            type: custom ? 'generic' : sample.type,
            model: $('#connModel').value,
            promptTemplate: $('#connPrompt').value,
            systemPrompt: $('#connSystem').value,
            secret: $('#connSecret').value,
            createTools: true,
            toolConfigs
          }
        });
        closeModal();
        await load({ silent: true });
        openSecretModal({
          key: out.connector,
          secret: out.secret,
          snippets: out.snippets,
          mode: 'connector',
          webhookUrl: out.webhookUrl
        });
        toast('Đã tạo connector.');
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = 'Tạo connector';
      }
    });
  }

  function openEditConnector(connId) {
    const c = (state.data?.connectors || []).find((x) => x.id === connId);
    if (!c) return;
    const tools = state.data?.tools || [];
    openModal({
      title: `Sửa connector — ${c.name}`,
      subtitle: 'Thay đổi prompt, model hoặc tool đích. Webhook URL giữ nguyên.',
      wide: true,
      body: `<form id="editConnForm" class="form-grid">
        ${field({ id: 'editConnName', label: 'Tên', value: c.name, full: true })}
        ${field({ id: 'editConnModel', label: 'Model', value: c.model || 'swarm/auto' })}
        ${field({ id: 'editConnEnabled', label: 'Trạng thái', value: String(c.enabled), options: [{ value: 'true', label: 'Bật' }, { value: 'false', label: 'Tắt' }] })}
        ${field({ id: 'editConnPrompt', label: 'Prompt xử lý', value: c.promptTemplate || '', rows: 7, full: true })}
        ${field({ id: 'editConnSystem', label: 'System prompt', value: c.systemPrompt || '', rows: 3, full: true })}
        <div class="field full">
          <label>Tool gửi ra</label>
          <div class="note" style="display:flex;flex-direction:column;gap:6px">
            ${tools.length ? tools.map((t) => `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" value="${esc(t.id)}" ${c.targetToolIds?.includes(t.id) ? 'checked' : ''} data-tool-pick /> ${TYPE_ICON[t.type] || '🧰'} ${esc(t.name)} <span class="mono" style="color:var(--hub-dim)">${esc(t.type)}</span></label>`).join('') : '<span>Chưa có tool nào.</span>'}
          </div>
        </div>
      </form>`,
      footer: `<button type="button" class="btn ghost" data-close="1">Huỷ</button>
        <button type="submit" form="editConnForm" class="btn primary">Lưu</button>`
    });
    $('#editConnForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const picked = $$('[data-tool-pick]:checked').map((el) => el.value);
      try {
        await api(`/connectors/${encodeURIComponent(connId)}`, {
          method: 'PATCH',
          body: {
            name: $('#editConnName').value,
            model: $('#editConnModel').value,
            enabled: $('#editConnEnabled').value === 'true',
            promptTemplate: $('#editConnPrompt').value,
            systemPrompt: $('#editConnSystem').value,
            targetToolIds: picked
          }
        });
        closeModal();
        await load({ silent: true });
        toast('Đã lưu connector.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  async function testConnector(connId, cardEl) {
    const box = cardEl?.querySelector('.test-result');
    if (box) {
      box.classList.remove('hidden');
      box.innerHTML = '<div class="step"><span class="mark"><span class="spinner"></span></span> Đang test…</div>';
    }
    try {
      const out = await api(`/connectors/${encodeURIComponent(connId)}/test`, { method: 'POST' });
      if (box) {
        box.innerHTML = `<div class="steps">${(out.steps || [])
          .map((s) => `<div class="step ${s.ok ? 'ok' : 'bad'}"><span class="mark">${s.ok ? '✓' : '✕'}</span><div>${esc(s.name)}<div class="detail">${esc(s.detail || '')}</div></div></div>`)
          .join('')}</div>`;
      }
      toast(out.ok ? 'Test thành công.' : 'Test có bước lỗi.', !out.ok);
    } catch (err) {
      if (box) box.innerHTML = `<div class="step bad"><span class="mark">✕</span><div>${esc(err.message)}</div></div>`;
      toast(err.message, true);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Tools                                                              */
  /* ------------------------------------------------------------------ */

  function openToolGallery() {
    const samples = state.data?.samples?.tools || [];
    openModal({
      title: 'Thêm outbound tool',
      subtitle: 'Chọn mẫu rồi điền URL/token. Có thể sửa JSON bất cứ lúc nào.',
      wide: true,
      body: `<div class="samples">
        ${samples
          .map(
            (s) => `<button type="button" class="sample-card" data-sample-tool="${esc(s.sampleId)}">
              <div class="ic">${TYPE_ICON[s.type] || '🧰'}</div>
              <h5>${esc(s.name)}</h5>
              <p>${esc(s.description)}</p>
            </button>`
          )
          .join('')}
      </div>`,
      footer: `<button type="button" class="btn ghost" data-close="1">Huỷ</button>`
    });
  }

  function openToolForm(sampleId, toolId) {
    const existing = toolId ? (state.data?.tools || []).find((t) => t.id === toolId) : null;
    const sample = sampleId ? (state.data?.samples?.tools || []).find((s) => s.sampleId === sampleId) : null;
    const config = existing ? { ...existing.config } : sample ? { ...sample.config } : {};
    openModal({
      title: existing ? `Sửa tool — ${existing.name}` : sample ? `Tạo: ${sample.name}` : 'Tool tuỳ chỉnh',
      subtitle: 'Token có thể đặt qua ENV: TUNLINK_TG_BOT_TOKEN, TUNLINK_DISCORD_WEBHOOK, TUNLINK_N8N_WEBHOOK, TUNLINK_HA_URL, TUNLINK_HA_TOKEN.',
      wide: true,
      body: `<form id="toolForm" class="form-grid">
        ${field({ id: 'toolName', label: 'Tên tool', value: existing?.name || sample?.name || 'Custom tool', full: true })}
        ${field({
          id: 'toolType',
          label: 'Loại',
          value: existing?.type || sample?.type || 'rest',
          options: [
            { value: 'rest', label: 'REST API' },
            { value: 'telegram', label: 'Telegram' },
            { value: 'discord', label: 'Discord' },
            { value: 'n8n', label: 'n8n' },
            { value: 'homeassistant', label: 'Home Assistant' }
          ]
        })}
        ${field({ id: 'toolEnabled', label: 'Trạng thái', value: String(existing ? existing.enabled : true), options: [{ value: 'true', label: 'Bật' }, { value: 'false', label: 'Tắt' }] })}
        ${field({ id: 'toolConfig', label: 'Config JSON', value: JSON.stringify(config, null, 2), rows: 12, full: true, hint: 'Điền url/webhookUrl/botToken/chatId… theo loại tool' })}
        ${field({ id: 'toolDesc', label: 'Mô tả', value: existing?.description || sample?.description || '', full: true })}
      </form>`,
      footer: `<button type="button" class="btn ghost" data-close="1">Huỷ</button>
        <button type="submit" form="toolForm" class="btn primary">Lưu tool</button>`
    });
    $('#toolForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      let cfg;
      try {
        cfg = JSON.parse($('#toolConfig').value || '{}');
      } catch (err) {
        toast('Config JSON không hợp lệ: ' + err.message, true);
        return;
      }
      try {
        await api('/tools', {
          method: 'POST',
          body: {
            id: existing?.id,
            sampleId: existing?.sampleId || sample?.sampleId || '',
            name: $('#toolName').value,
            type: $('#toolType').value,
            enabled: $('#toolEnabled').value === 'true',
            config: cfg,
            description: $('#toolDesc').value
          }
        });
        closeModal();
        await load({ silent: true });
        toast('Đã lưu tool.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  async function testTool(toolId, cardEl) {
    const box = cardEl?.querySelector('.test-result');
    if (box) {
      box.classList.remove('hidden');
      box.innerHTML = '<div class="step"><span class="mark"><span class="spinner"></span></span> Đang gửi thử…</div>';
    }
    try {
      const out = await api(`/tools/${encodeURIComponent(toolId)}`, { method: 'POST', body: {} });
      if (box) {
        box.innerHTML = `<div class="step ${out.ok ? 'ok' : 'bad'}"><span class="mark">${out.ok ? '✓' : '✕'}</span><div>${out.ok ? `HTTP ${out.status} trong ${out.ms}ms` : esc(out.error || 'Gửi thất bại')}</div></div>`;
      }
      toast(out.ok ? 'Tool gửi thành công.' : 'Tool gửi thất bại.', !out.ok);
    } catch (err) {
      if (box) box.innerHTML = `<div class="step bad"><span class="mark">✕</span><div>${esc(err.message)}</div></div>`;
      toast(err.message, true);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Live inspector                                                     */
  /* ------------------------------------------------------------------ */

  async function refreshInspector() {
    if (state.tab !== 'inspector' || document.visibilityState !== 'visible') return;
    try {
      const out = await api('/inspector?limit=60');
      renderInspector(out.events || []);
    } catch {}
  }

  function startPoll() {
    if (state.poll) clearInterval(state.poll);
    state.poll = setInterval(() => {
      state.pollTick += 1;
      refreshInspector();
      if (state.pollTick % 5 === 0 && !document.querySelector('.modal-backdrop')) {
        load({ silent: true });
      }
    }, 3000);
  }

  /* ------------------------------------------------------------------ */
  /* Event wiring                                                       */
  /* ------------------------------------------------------------------ */

  document.addEventListener('click', async (ev) => {
    const copyBtn = ev.target.closest('[data-copy]');
    if (copyBtn) {
      const el = document.getElementById(copyBtn.dataset.copy);
      const ok = await copyText(el?.textContent || '');
      toast(ok ? 'Đã copy.' : 'Không copy được.', !ok);
      return;
    }

    const copyEl = ev.target.closest('[data-copy-el]');
    if (copyEl) {
      const ok = await copyText(document.getElementById(copyEl.dataset.copyEl)?.textContent || '');
      toast(ok ? 'Đã copy.' : 'Không copy được.', !ok);
      return;
    }

    if (ev.target.closest('[data-copy-secret]')) {
      const ok = await copyText($('#secretValue')?.textContent || '');
      toast(ok ? 'Đã copy secret.' : 'Không copy được.', !ok);
      return;
    }

    if (ev.target.closest('#copySnippetBtn')) {
      const ok = await copyText($('#snippetCode')?.textContent || '');
      toast(ok ? 'Đã copy đoạn mã.' : 'Không copy được.', !ok);
      return;
    }

    const snippetTab = ev.target.closest('[data-snippet]');
    if (snippetTab) {
      state.snippetTab = snippetTab.dataset.snippet;
      renderSnippetTabs();
      return;
    }

    const tab = ev.target.closest('.tab[data-panel]');
    if (tab) {
      state.tab = tab.dataset.panel;
      $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${state.tab}`));
      if (state.tab === 'inspector') refreshInspector();
      return;
    }

    const sampleConn = ev.target.closest('[data-sample-conn]');
    if (sampleConn) {
      openConnectorForm(sampleConn.dataset.sampleConn);
      return;
    }

    const sampleTool = ev.target.closest('[data-sample-tool]');
    if (sampleTool) {
      openToolForm(sampleTool.dataset.sampleTool);
      return;
    }

    const actionEl = ev.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const id = actionEl.dataset.id || '';
    const card = actionEl.closest('.card');

    try {
      if (action === 'toggle-key') {
        const key = (state.data?.keys || []).find((k) => k.id === id);
        if (!key) return;
        await api(`/keys/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: !key.enabled } });
        await load({ silent: true });
        return;
      }
      if (action === 'copy-key-prefix') {
        const key = (state.data?.keys || []).find((k) => k.id === id);
        const ok = await copyText(`${key?.prefix || ''}…`);
        toast(ok ? 'Đã copy phần đầu của key.' : 'Không copy được.', !ok);
        return;
      }
      if (action === 'snippets') {
        openSnippetsForKey(id);
        return;
      }
      if (action === 'rotate-key') {
        if (!confirm('Tạo lại key sẽ vô hiệu hoá secret cũ ngay lập tức. Tiếp tục?')) return;
        const out = await api(`/keys/${encodeURIComponent(id)}/rotate`, { method: 'POST' });
        await load({ silent: true });
        openSecretModal({ key: out.key, secret: out.secret, snippets: out.snippets, mode: 'key' });
        toast('Đã tạo lại key.');
        return;
      }
      if (action === 'revoke-key') {
        if (!confirm('Thu hồi key vĩnh viễn? Mọi request dùng key này sẽ nhận 401.')) return;
        await api(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await load({ silent: true });
        toast('Đã thu hồi key.');
        return;
      }
      if (action === 'delete-key') {
        if (!confirm('Xoá hẳn key khỏi danh sách? Hành động không hoàn tác.')) return;
        await api(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await load({ silent: true });
        toast('Đã xoá key.');
        return;
      }
      if (action === 'toggle-conn') {
        const conn = (state.data?.connectors || []).find((c) => c.id === id);
        if (!conn) return;
        await api(`/connectors/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: !conn.enabled } });
        await load({ silent: true });
        return;
      }
      if (action === 'copy-hook') {
        const ok = await copyText(actionEl.dataset.url || '');
        toast(ok ? 'Đã copy URL.' : 'Không copy được.', !ok);
        return;
      }
      if (action === 'test-conn') {
        await testConnector(id, card);
        return;
      }
      if (action === 'edit-conn') {
        openEditConnector(id);
        return;
      }
      if (action === 'rotate-conn-secret') {
        if (!confirm('Đổi secret connector? Đầu gửi webhook phải cập nhật secret mới.')) return;
        const out = await api(`/connectors/${encodeURIComponent(id)}`, { method: 'PATCH', body: { rotateSecret: true } });
        await load({ silent: true });
        const c = out.connector;
        const ep = state.data?.endpoints?.origin || '';
        openSecretModal({
          key: c,
          secret: out.secret,
          snippets: {},
          mode: 'connector',
          webhookUrl: `${ep}/hub/webhook/${c.id}`
        });
        return;
      }
      if (action === 'delete-conn') {
        if (!confirm('Xoá connector này? Webhook URL sẽ ngừng hoạt động.')) return;
        await api(`/connectors/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await load({ silent: true });
        toast('Đã xoá connector.');
        return;
      }
      if (action === 'toggle-tool') {
        const tool = (state.data?.tools || []).find((t) => t.id === id);
        if (!tool) return;
        const cfg = { ...tool.config };
        await api('/tools', {
          method: 'POST',
          body: {
            id,
            name: tool.name,
            type: tool.type,
            enabled: !tool.enabled,
            description: tool.description,
            sampleId: tool.sampleId,
            config: cfg
          }
        });
        await load({ silent: true });
        return;
      }
      if (action === 'test-tool') {
        await testTool(id, card);
        return;
      }
      if (action === 'edit-tool') {
        openToolForm('', id);
        return;
      }
      if (action === 'delete-tool') {
        if (!confirm('Xoá tool này? Connector đang dùng sẽ không gửi ra được nữa.')) return;
        await api(`/tools/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await load({ silent: true });
        toast('Đã xoá tool.');
        return;
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  $('#themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    const next = cur === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
    try {
      localStorage.setItem('tunlink_theme_v1', next);
    } catch {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#eef3fa' : '#070b14');
  });

  $('#createKeyBtn').addEventListener('click', openCreateKey);
  $('#heroCreateKey').addEventListener('click', openCreateKey);
  $('#addConnectorBtn').addEventListener('click', openConnectorGallery);
  $('#heroAddConnector').addEventListener('click', openConnectorGallery);
  $('#addToolBtn').addEventListener('click', openToolGallery);
  $('#heroRefresh').addEventListener('click', () => load());
  $('#keysRefreshBtn').addEventListener('click', () => load({ silent: true }));
  $('#connectorsRefreshBtn').addEventListener('click', () => load({ silent: true }));
  $('#toolsRefreshBtn').addEventListener('click', () => load({ silent: true }));
  $('#inspectorRefreshBtn').addEventListener('click', refreshInspector);
  $('#clearInspectorBtn').addEventListener('click', async () => {
    if (!confirm('Xoá toàn bộ log inspector?')) return;
    try {
      await api('/inspector/clear', { method: 'POST' });
      renderInspector([]);
      toast('Đã xoá log.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeModal();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshInspector();
  });

  load();
  startPoll();
})();
