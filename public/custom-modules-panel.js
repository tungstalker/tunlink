/**
 * Web UI panel for isolated `custom-modules/` user extensions.
 * Never overwrites TunLink core source files.
 */
(function () {
  'use strict';

  const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(s) : String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
  let state = { dir: 'custom-modules', modules: [], invalid: [], owner_dev_mode: false };
  let circuitState = { failures: 0, openUntil: 0 };
  const CIRCUIT_THRESHOLD = 3;
  const CIRCUIT_COOLDOWN_MS = 10000;

  function isCircuitOpen() {
    return Date.now() < circuitState.openUntil;
  }

  async function robustFetch(url, options, retries = 3) {
    if (isCircuitOpen()) {
      throw new Error('Circuit breaker open');
    }
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const resp = await fetch(url, options);
        if (!resp.ok) {
          circuitState.failures += 1;
          if (circuitState.failures >= CIRCUIT_THRESHOLD) {
            circuitState.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
          }
          if (attempt < retries) {
            await new Promise((r) => setTimeout(r, Math.pow(2, attempt) * 100));
            continue;
          }
          return resp;
        }
        circuitState.failures = 0;
        return resp;
      } catch (err) {
        lastErr = err;
        circuitState.failures += 1;
        if (circuitState.failures >= CIRCUIT_THRESHOLD) {
          circuitState.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
        }
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, Math.pow(2, attempt) * 100));
          continue;
        }
      }
    }
    throw lastErr || new Error('Fetch failed');
  }

  function render() {
    const root = document.getElementById('card-custom-modules');
    if (!root) return;
    const mods = state.modules || [];
    const invalid = state.invalid || [];
    root.innerHTML = `
      <div class="card-head">
        <div>
          <h2>🧩 Custom Modules (Vùng mở rộng cách ly <code>custom-modules/</code>)</h2>
          <span class="muted small-text">Mọi prompt/task/skill/tối ưu riêng chỉ lưu trong <code>custom-modules/</code>, tuyệt đối không ghi đè source gốc TunLink.</span>
        </div>
        <span class="pill ${state.owner_dev_mode ? 'pill-busy' : 'pill-ok'}">${state.owner_dev_mode ? '🛡️ Source Evolution: BẬT' : '🔒 Core được bảo vệ'}</span>
      </div>
      <div class="mt-10" style="display:grid;gap:6px;">
        ${mods.length === 0 ? '<p class="muted small-text">Chưa có module tùy biến nào.</p>' : mods.map((m) => `
          <div style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;">
            <input type="checkbox" data-cm-toggle="${esc(m.id)}" ${m.enabled ? 'checked' : ''} />
            <div style="flex:1;min-width:0;">
              <strong>${esc(m.name)}</strong> <span class="muted small-text">(${esc(m.id)} • ${esc(m.kind)} • v${esc(m.version)})</span>
              <div class="muted small-text">${esc(m.description || '')}</div>
            </div>
            <button type="button" class="btn btn-danger btn-xs" data-cm-del="${esc(m.id)}">Xóa</button>
          </div>`).join('')}
        ${invalid.map((inv) => `<div class="small-text" style="color:#f87171;">⚠️ Module lỗi <code>${esc(inv.id)}</code>: ${esc((inv.errors || []).join('; '))}</div>`).join('')}
      </div>
      <form id="cm-create-form" class="mt-12" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;align-items:end;">
        <label class="cfg-field"><span>ID (a-z, 0-9, -, _)</span><input id="cm-id" placeholder="my-prompt-pack" required /></label>
        <label class="cfg-field"><span>Tên module</span><input id="cm-name" placeholder="Tên dễ nhớ" required /></label>
        <label class="cfg-field"><span>Loại</span>
          <select id="cm-kind">
            <option value="prompt">prompt</option>
            <option value="task">task</option>
            <option value="skill">skill</option>
            <option value="optimization">optimization</option>
          </select>
        </label>
        <label class="cfg-field" style="grid-column:1 / -1;"><span>Mô tả</span><input id="cm-desc" placeholder="Mô tả ngắn mục đích module..." /></label>
        <label class="cfg-field" style="grid-column:1 / -1;"><span>Nội dung / Prompt (tùy chọn)</span><textarea id="cm-prompt" rows="2" placeholder="Nhập prompt hoặc ghi chú tối ưu riêng..."></textarea></label>
        <div><button type="submit" class="btn btn-primary btn-xs">➕ Thêm Custom Module</button></div>
      </form>
      <div id="cm-status" class="small-text muted mt-8"></div>`;

    root.querySelectorAll('[data-cm-toggle]').forEach((el) => {
      el.addEventListener('change', () => toggleModule(el.getAttribute('data-cm-toggle'), el.checked));
    });
    root.querySelectorAll('[data-cm-del]').forEach((el) => {
      el.addEventListener('click', () => deleteModule(el.getAttribute('data-cm-del')));
    });
    root.querySelector('#cm-create-form')?.addEventListener('submit', createModule);
  }

  async function load() {
    try {
      const resp = await robustFetch('/api/custom-modules');
      const data = await resp.json();
      if (resp.ok && data.ok) { state = data; render(); }
    } catch {}
  }

  function setPanelState(statusText, isBusy = false, isError = false) {
    const st = document.getElementById('cm-status');
    if (st) {
      st.textContent = statusText;
      st.style.color = isError ? '#f87171' : '';
    }
    const root = document.getElementById('card-custom-modules');
    if (root) {
      root.setAttribute('aria-busy', isBusy ? 'true' : 'false');
      root.dataset.state = isError ? 'error' : (isBusy ? 'loading' : 'idle');
    }
  }

  async function createModule(ev) {
    ev.preventDefault();
    const form = document.getElementById('cm-create-form');
    const submitBtn = form?.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
    }
    setPanelState('Đang tạo custom module...', true, false);

    const payload = {
      id: document.getElementById('cm-id')?.value.trim(),
      name: document.getElementById('cm-name')?.value.trim(),
      kind: document.getElementById('cm-kind')?.value || 'prompt',
      description: document.getElementById('cm-desc')?.value.trim() || '',
      prompt: document.getElementById('cm-prompt')?.value || '',
      enabled: false
    };
    try {
      const resp = await robustFetch('/api/custom-modules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (resp.ok && data.ok) {
        form?.reset();
        setPanelState('✅ Đã tạo module thành công', false, false);
        await load();
      } else {
        setPanelState(`❌ ${data.error || 'Không lưu được module'}`, false, true);
      }
    } catch (err) {
      setPanelState(`❌ ${err.message}`, false, true);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
      }
    }
  }

  async function toggleModule(id, enabled) {
    setPanelState('Đang cập nhật trạng thái...', true, false);
    try {
      const resp = await robustFetch(`/api/custom-modules/${encodeURIComponent(id)}/toggle`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: Boolean(enabled) })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setPanelState(`❌ ${data.error || 'Không đổi được trạng thái'}`, false, true);
      } else {
        setPanelState('', false, false);
      }
    } catch (err) {
      setPanelState(`❌ ${err.message}`, false, true);
    } finally {
      await load();
    }
  }

  async function deleteModule(id) {
    if (!window.confirm(`Bạn có chắc muốn xóa custom module [${id}] không?`)) return;
    setPanelState('Đang xóa module...', true, false);
    try {
      const resp = await robustFetch(`/api/custom-modules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setPanelState(`❌ ${data.error || 'Không xóa được module'}`, false, true);
      } else {
        setPanelState('✅ Đã xóa module thành công', false, false);
      }
    } catch (err) {
      setPanelState(`❌ ${err.message}`, false, true);
    } finally {
      await load();
    }
  }

  window.loadCustomModulesPanel = load;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
