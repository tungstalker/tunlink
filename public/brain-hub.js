// Structured 6-Tab MCP Brain Hub UI (Memory / Skills / Harness / Rules / Plugins / Devices)
(function initTunLinkBrainHub() {
  const state = {
    profile: 'default',
    activeTab: 'memory',
    overview: null,
    skills: [],
    harness: {},
    rules: [],
    plugins: [],
    devices: [],
    candidates: [],
    bound: false
  };

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };
  const readJson = async (res) => { try { return await res.json(); } catch { return null; } };
  const currentProfile = () => (typeof window.getActiveMcpMemoryProfile === 'function' ? window.getActiveMcpMemoryProfile() : state.profile) || 'default';
  const qs = (p = '') => `profile=${encodeURIComponent(p || currentProfile())}`;

  // ==================== PROFILE TOKEN STORE & UNLOCK MODAL ====================
  const getSessionStore = () => window.TunLinkProfileSession || null;
  const ProfileAuth = {
    getClientId() {
      return getSessionStore()?.getClientId?.() || '';
    },
    getToken(slug) {
      const target = String(slug || currentProfile() || 'default').trim().toLowerCase() || 'default';
      const s = getSessionStore();
      if (s?.getToken) return s.getToken(target);
      try { return sessionStorage.getItem(`tunlink_profile_token:${target}`) || ''; } catch { return ''; }
    },
    setToken(slug, token, meta = {}) {
      const target = String(slug || currentProfile() || 'default').trim().toLowerCase() || 'default';
      const s = getSessionStore();
      if (s?.setSession) {
        s.setSession({
          profile: target,
          token: token || '',
          isLocked: meta.isLocked !== undefined ? Boolean(meta.isLocked) : Boolean(token),
          expiresAt: Number(meta.expiresAt) || 0,
          silent: Boolean(meta.silent)
        });
        return;
      }
      const k = `tunlink_profile_token:${target}`;
      try {
        if (token) sessionStorage.setItem(k, token);
        else sessionStorage.removeItem(k);
      } catch {}
    },
    clearToken(slug) {
      const target = String(slug || currentProfile() || 'default').trim().toLowerCase() || 'default';
      const s = getSessionStore();
      if (s?.clearToken) {
        s.clearToken(target);
        return;
      }
      this.setToken(target, '');
    },
    getHeaders(slug) {
      const target = String(slug || currentProfile() || 'default').trim().toLowerCase() || 'default';
      const s = getSessionStore();
      if (s?.getAuthHeaders) return s.getAuthHeaders(target);
      const tok = this.getToken(target);
      return tok ? { 'X-TunLink-Profile-Token': tok } : {};
    },
    promptUnlock(slug) {
      const target = String(slug || currentProfile()).trim().toLowerCase() || 'default';
      return new Promise((resolve) => {
        const modal = document.getElementById('modal-profile-unlock');
        const form = document.getElementById('form-profile-unlock');
        const slugEl = document.getElementById('mpu-profile-slug');
        const pwEl = document.getElementById('mpu-password');
        const errEl = document.getElementById('mpu-error');
        if (!modal || !form) return resolve(false);
        if (slugEl) slugEl.textContent = target;
        if (pwEl) pwEl.value = '';
        if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
        modal.classList.remove('hidden');
        setTimeout(() => pwEl?.focus(), 40);

        const cleanup = (ok) => {
          modal.classList.add('hidden');
          form.removeEventListener('submit', onSubmit);
          modal.querySelectorAll('[data-close-modal="modal-profile-unlock"]').forEach((b) => b.removeEventListener('click', onCancel));
          document.getElementById('btn-mpu-reset-by-swarm')?.removeEventListener('click', onResetBySwarm);
          resolve(ok);
        };
        const onCancel = () => cleanup(false);
        const onResetBySwarm = () => {
          cleanup(false);
          if (typeof window.openProfilePasswordModal === 'function') {
            window.openProfilePasswordModal(target, { swarmReset: true });
          }
        };
        const onSubmit = async (ev) => {
          ev.preventDefault();
          const password = pwEl?.value || '';
          const res = await fetch(`/api/memory/profiles/${encodeURIComponent(target)}/unlock`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(getSessionStore()?.getClientId ? { 'X-TunLink-Client-Id': getSessionStore().getClientId() } : {})
            },
            body: JSON.stringify({
              password,
              clientId: getSessionStore()?.getClientId?.() || ''
            })
          });
          const data = await readJson(res);
          if (!res.ok || !data?.ok || !data.token) {
            if (errEl) { errEl.textContent = data?.error || 'Mật khẩu không đúng.'; errEl.classList.remove('hidden'); }
            return;
          }
          ProfileAuth.setToken(target, data.token, { isLocked: true, expiresAt: data.expiresAt || 0 });
          toast(`🔓 Đã mở khóa profile "${target}".`);
          cleanup(true);
        };
        form.addEventListener('submit', onSubmit);
        modal.querySelectorAll('[data-close-modal="modal-profile-unlock"]').forEach((b) => b.addEventListener('click', onCancel));
        document.getElementById('btn-mpu-reset-by-swarm')?.addEventListener('click', onResetBySwarm);
      });
    },
    promptPasswordValue({ profile, error = '' } = {}) {
      const target = String(profile || currentProfile()).trim().toLowerCase() || 'default';
      return new Promise((resolve) => {
        const modal = document.getElementById('modal-profile-unlock');
        const form = document.getElementById('form-profile-unlock');
        const slugEl = document.getElementById('mpu-profile-slug');
        const pwEl = document.getElementById('mpu-password');
        const errEl = document.getElementById('mpu-error');
        if (!modal || !form) {
          const val = window.prompt(`${error ? error + '\n' : ''}Profile "${target}" đang khóa mật khẩu. Nhập mật khẩu để mở khóa:`);
          return resolve(val || '');
        }
        if (slugEl) slugEl.textContent = target;
        if (pwEl) pwEl.value = '';
        if (errEl) {
          errEl.textContent = error || '';
          errEl.classList.toggle('hidden', !error);
        }
        modal.classList.remove('hidden');
        setTimeout(() => pwEl?.focus(), 40);
        const cleanup = (val) => {
          modal.classList.add('hidden');
          form.removeEventListener('submit', onSubmit);
          modal.querySelectorAll('[data-close-modal="modal-profile-unlock"]').forEach((b) => b.removeEventListener('click', onCancel));
          document.getElementById('btn-mpu-reset-by-swarm')?.removeEventListener('click', onResetBySwarm);
          resolve(val);
        };
        const onCancel = () => cleanup(null);
        const onResetBySwarm = () => {
          cleanup(null);
          if (typeof window.openProfilePasswordModal === 'function') {
            window.openProfilePasswordModal(target, { swarmReset: true });
          }
        };
        const onSubmit = (ev) => {
          ev.preventDefault();
          cleanup(pwEl?.value || '');
        };
        form.addEventListener('submit', onSubmit);
        modal.querySelectorAll('[data-close-modal="modal-profile-unlock"]').forEach((b) => b.addEventListener('click', onCancel));
        document.getElementById('btn-mpu-reset-by-swarm')?.addEventListener('click', onResetBySwarm);
      });
    }
  };
  window.TunLinkProfileAuth = ProfileAuth;

  async function bFetch(url, opts = {}, retry = true, _retryCount = 0) {
    const MAX_5XX_RETRIES = 3;
    const prof = currentProfile();
    const headers = { ...ProfileAuth.getHeaders(prof), ...(opts.headers || {}) };
    let res;
    try {
      res = await fetch(url, { ...opts, headers, cache: 'no-store' });
    } catch (netErr) {
      // Network-level failure – retry with exponential backoff
      if (_retryCount < MAX_5XX_RETRIES) {
        await new Promise((r) => setTimeout(r, 800 * Math.pow(2, _retryCount)));
        return bFetch(url, opts, retry, _retryCount + 1);
      }
      throw netErr;
    }
    if (res.status === 401 && retry) {
      const clone = res.clone();
      const data = await readJson(clone);
      if (data?.code === 'PROFILE_LOCKED') {
        const unlocked = await ProfileAuth.promptUnlock(data.profile || prof);
        if (unlocked) return bFetch(url, opts, false);
      }
    }
    // 500+ → node temporarily down after consecutive errors; retry with backoff
    if (res.status >= 500 && _retryCount < MAX_5XX_RETRIES) {
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, _retryCount)));
      return bFetch(url, opts, retry, _retryCount + 1);
    }
    return res;
  }

  function updateLockControls() {
    const p = currentProfile();
    const profObj = (window.getMcpProfileObj ? window.getMcpProfileObj(p) : null);
    const isLocked = Boolean(profObj?.isLocked);
    const hasTok = Boolean(ProfileAuth.getToken(p));
    const pill = document.getElementById('mcp-prof-lock-pill');
    const lockBtn = document.getElementById('btn-mcp-prof-lock-now');
    if (pill) {
      if (!isLocked) { pill.textContent = '🔓 Mở'; pill.className = 'pill pill-ok'; }
      else if (hasTok) { pill.textContent = '🔓 Đã mở phiên'; pill.className = 'pill pill-blue'; }
      else { pill.textContent = '🔒 Đã khóa'; pill.className = 'pill pill-warn'; }
    }
    if (lockBtn) lockBtn.classList.toggle('hidden', !(isLocked && hasTok));
  }

  function switchBrainTab(tabName) {
    const valid = ['memory', 'skills', 'harness', 'rules', 'plugins', 'devices'];
    const next = valid.includes(tabName) ? tabName : 'memory';
    state.activeTab = next;
    document.querySelectorAll('#brain-hub-tabs .brain-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.brainTab === next);
    });
    valid.forEach((t) => {
      const pane = document.getElementById(`brain-pane-${t}`);
      if (pane) pane.classList.toggle('hidden', t !== next);
    });
    if (next !== 'memory') loadTabData(next);
  }

  async function loadOverview(profile) {
    state.profile = profile || currentProfile();
    updateLockControls();
    const res = await bFetch(`/api/memory/brain/overview?${qs(state.profile)}`, { cache: 'no-store' });
    const data = await readJson(res);
    if (!res.ok || !data?.ok) return;
    state.overview = data;
    state.candidates = data.pendingCandidates || [];
    renderOverview();
  }

  function renderOverview() {
    const ov = state.overview;
    if (!ov) return;
    const c = ov.counts || {};
    const setCnt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v ?? 0); };
    setCnt('btab-cnt-memory', c.memory);
    setCnt('btab-cnt-skills', c.skills);
    setCnt('btab-cnt-harness', c.harness);
    setCnt('btab-cnt-rules', c.rules);
    setCnt('btab-cnt-plugins', c.plugins);
    setCnt('btab-cnt-devices', c.devices);

    // User Identity bar
    const id = ov.identity || {};
    const idLabel = document.getElementById('mcp-identity-summary');
    if (idLabel) {
      idLabel.innerHTML = `👤 Xưng hô: <strong>${esc(id.salutation || id.preferred_name || id.username || 'bạn')}</strong> <span class="muted">(${esc(id.preferred_name || id.username || '')} • ${esc(id.language || 'vi')} • Profile workspace: <code>${esc(state.profile)}</code>)</span>`;
    }

    // Antigravity Sync status pill
    const syncPill = document.getElementById('mcp-sync-status-pill');
    const st = ov.syncStatus || {};
    if (syncPill) {
      if (st.status === 'conflict') {
        syncPill.textContent = `⚠️ Conflict (${(st.conflictFiles || []).length})`;
        syncPill.className = 'pill pill-warn';
      } else if (st.status === 'pending_changes') {
        syncPill.textContent = `🟡 Pending Changes (${st.pendingCount || 0})`;
        syncPill.className = 'pill pill-blue';
      } else {
        syncPill.textContent = '🟢 In Sync';
        syncPill.className = 'pill pill-ok';
      }
      syncPill.title = `always_on: ${st.alwaysOnTokens || 0}/${st.maxAlwaysOnTokens || 20000} tok${st.lastSyncedAt ? ` • Lần cuối: ${new Date(st.lastSyncedAt).toLocaleString('vi-VN')}` : ''}`;
    }

    // Pending Evolution Candidates banner
    const evoBox = document.getElementById('mcp-evo-candidates-box');
    const evoList = document.getElementById('mcp-evo-candidates-list');
    if (evoBox && evoList) {
      const pending = state.candidates || [];
      evoBox.classList.toggle('hidden', pending.length === 0);
      if (pending.length > 0) {
        evoList.innerHTML = pending.map((cand) => `
          <div class="brain-card is-pending">
            <div class="mcp-mem-card-head">
              <div>
                <strong>🧬 ${esc(cand.title)}</strong>
                <span class="pill pill-warn">${esc(cand.target_kind)}</span>
                ${cand.correction_count ? `<span class="pill pill-idle">corr: ${cand.correction_count}</span>` : ''}
                ${cand.source_turn_id ? `<code class="small-text">${esc(cand.source_turn_id)}</code>` : ''}
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-xs btn-accent" data-cand-approve="${esc(cand.id)}">✅ Approve</button>
                <button type="button" class="btn btn-danger-xs" data-cand-reject="${esc(cand.id)}">✖ Reject</button>
              </div>
            </div>
            ${cand.diff_text ? `<pre class="mcp-mem-code">${esc(cand.diff_text)}</pre>` : ''}
            ${cand.evidence ? `<div class="muted small-text">Bằng chứng: ${esc(cand.evidence)}</div>` : ''}
          </div>
        `).join('');
      }
    }
  }

  async function loadTabData(tab) {
    const p = currentProfile();
    state.profile = p;
    try {
      if (tab === 'skills') {
        const d = await readJson(await bFetch(`/api/memory/brain/skills?${qs(p)}`, { cache: 'no-store' }));
        state.skills = d?.items || [];
        renderSkills();
      } else if (tab === 'harness') {
        const d = await readJson(await bFetch(`/api/memory/brain/harness?${qs(p)}`, { cache: 'no-store' }));
        state.harness = d?.item || {};
        renderHarness();
      } else if (tab === 'rules') {
        const d = await readJson(await bFetch(`/api/memory/brain/rules?${qs(p)}`, { cache: 'no-store' }));
        state.rules = d?.items || [];
        renderRules();
      } else if (tab === 'plugins') {
        const d = await readJson(await bFetch(`/api/memory/brain/plugins?${qs(p)}`, { cache: 'no-store' }));
        state.plugins = d?.items || [];
        renderPlugins();
      } else if (tab === 'devices') {
        const d = await readJson(await bFetch(`/api/memory/brain/devices?${qs(p)}`, { cache: 'no-store' }));
        state.devices = d?.items || [];
        renderDevices();
      }
    } catch {}
  }

  function renderSkills() {
    const el = document.getElementById('brain-skills-list');
    if (!el) return;
    if (!state.skills.length) {
      el.innerHTML = '<p class="muted small-text">Chưa có Skill nào trong bảng riêng. Bấm "📦 Migrate Manifest" hoặc "➕ Thêm Skill".</p>';
      return;
    }
    el.innerHTML = state.skills.map((s) => `
      <div class="brain-card ${s.enabled ? '' : 'is-disabled'}">
        <div class="mcp-mem-card-head">
          <div>
            <strong>⚡ ${esc(s.name)}</strong> <code>${esc(s.slug)}</code>
            <span class="pill ${s.enabled ? 'pill-ok' : 'pill-off'}">${s.enabled ? 'ON' : 'OFF'}</span>
            <span class="pill pill-idle">v${s.version || 1}</span>
            <span class="pill pill-blue">${esc(s.source || 'tunlink')}</span>
            <span class="pill pill-idle">use:${s.usage_count || 0} / corr:${s.correction_count || 0}</span>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-ghost" data-sk-toggle="${esc(s.slug)}">${s.enabled ? '⏸ Tắt' : '▶ Bật'}</button>
            <button type="button" class="btn btn-xs btn-ghost" data-sk-edit="${esc(s.slug)}">✏️ Sửa</button>
            <button type="button" class="btn btn-danger-xs" data-sk-del="${esc(s.slug)}">🗑️</button>
          </div>
        </div>
        ${s.description ? `<div class="muted small-text">${esc(s.description)}</div>` : ''}
        <div class="mcp-mem-body">${esc(String(s.content_md || '').slice(0, 420))}${String(s.content_md || '').length > 420 ? '…' : ''}</div>
      </div>
    `).join('');
  }

  function renderHarness() {
    const h = state.harness || {};
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
    set('bh-stack', h.stack_label);
    set('bh-role-split', h.role_split);
    set('bh-test-cmd', h.test_command);
    set('bh-build-cmd', h.build_command);
    set('bh-lint-cmd', h.lint_command);
    set('bh-verify-gates', h.verification_gates);
    set('bh-sandbox', h.sandbox_failover);
    set('bh-token-budget', h.token_budget_policy);
    set('bh-protected', Array.isArray(h.protected_paths) ? h.protected_paths.join(', ') : '');
    set('bh-checklist', h.verify_checklist);
    const en = document.getElementById('bh-enabled');
    if (en) en.checked = h.enabled !== false;
  }

  function renderRules() {
    const el = document.getElementById('brain-rules-list');
    if (!el) return;
    if (!state.rules.length) {
      el.innerHTML = '<p class="muted small-text">Chưa có Rule nào. Bấm "➕ Thêm Rule" hoặc "📦 Migrate Manifest".</p>';
      return;
    }
    el.innerHTML = state.rules.map((r) => {
      const bytes = new TextEncoder().encode(r.content_md || '').length;
      return `
      <div class="brain-card ${r.enabled ? '' : 'is-disabled'}">
        <div class="mcp-mem-card-head">
          <div>
            <strong>🛡️ ${esc(r.title)}</strong> <code>${esc(r.slug)}</code>
            <span class="pill ${r.trigger === 'always_on' ? 'pill-warn' : 'pill-blue'}">trigger: ${esc(r.trigger)}</span>
            <span class="pill pill-idle">${esc(r.priority || 'high')}</span>
            <span class="pill ${bytes > 22000 ? 'pill-warn' : 'pill-idle'}">${bytes} B / 24KB</span>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-ghost" data-rl-edit="${esc(r.slug)}">✏️ Sửa</button>
            <button type="button" class="btn btn-danger-xs" data-rl-del="${esc(r.slug)}">🗑️</button>
          </div>
        </div>
        ${r.description ? `<div class="muted small-text">${esc(r.description)}</div>` : ''}
        <div class="mcp-mem-body">${esc(String(r.content_md || '').slice(0, 360))}${String(r.content_md || '').length > 360 ? '…' : ''}</div>
      </div>`;
    }).join('');
  }

  function renderPlugins() {
    const el = document.getElementById('brain-plugins-list');
    if (!el) return;
    if (!state.plugins.length) {
      el.innerHTML = '<p class="muted small-text">Chưa có Plugin nào. Bấm "➕ Thêm Plugin" hoặc "📦 Migrate Manifest".</p>';
      return;
    }
    el.innerHTML = state.plugins.map((p) => `
      <div class="brain-card ${p.enabled ? '' : 'is-disabled'}">
        <div class="mcp-mem-card-head">
          <div>
            <strong>🔌 ${esc(p.name)}</strong> <code>${esc(p.slug)}</code>
            <span class="pill pill-blue">${esc(p.source || 'tunlink')}</span>
            <span class="pill pill-idle">${esc(p.transport || 'streamable-http')}</span>
            <span class="pill ${p.health_status === 'ok' ? 'pill-ok' : 'pill-idle'}">${esc(p.health_status || 'unknown')}</span>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-ghost" data-pl-edit="${esc(p.slug)}">✏️ Sửa</button>
            <button type="button" class="btn btn-danger-xs" data-pl-del="${esc(p.slug)}">🗑️</button>
          </div>
        </div>
        ${p.endpoint_or_cmd ? `<div class="proj-path">Endpoint/Cmd: <code>${esc(p.endpoint_or_cmd)}</code></div>` : ''}
        ${p.description ? `<div class="muted small-text">${esc(p.description)}</div>` : ''}
      </div>
    `).join('');
  }

  function renderDevices() {
    const el = document.getElementById('brain-devices-list');
    if (!el) return;
    if (!state.devices.length) {
      el.innerHTML = '<p class="muted small-text">Chưa có thiết bị nào. Thiết bị sẽ tự động được ghi nhớ khi chat/lệnh phát hiện IP hoặc thêm thủ công bên trên.</p>';
      return;
    }
    el.innerHTML = state.devices.map((d) => `
      <div class="brain-card">
        <div class="mcp-mem-card-head">
          <div>
            <strong>🖥️ ${esc(d.alias || d.hostname || d.device_id)}</strong>
            <span class="pill ${d.status === 'verified' ? 'pill-ok' : 'pill-warn'}">${esc(d.status || 'draft')}</span>
            ${d.lan_ip ? `<span class="pill pill-idle">LAN: ${esc(d.lan_ip)}</span>` : ''}
            ${d.mesh_ip ? `<span class="pill pill-blue">Mesh: ${esc(d.mesh_ip)}</span>` : ''}
            ${d.secret_ref ? `<span class="pill pill-ok" title="Mật khẩu/key được mã hóa AES-256-GCM trong Vault">🔒 ${esc(d.secret_ref)}</span>` : ''}
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-ghost" data-dv-edit="${esc(d.device_id)}">✏️ Sửa</button>
            <button type="button" class="btn btn-danger-xs" data-dv-del="${esc(d.device_id)}">🗑️</button>
          </div>
        </div>
        <div class="proj-path">
          ${d.os ? `OS: ${esc(d.os)} • ` : ''}${d.ssh_user ? `SSH: <code>${esc(d.ssh_user)}</code> • ` : ''}${(d.ports || []).length ? `Ports: ${esc(d.ports.join(', '))} • ` : ''}${(d.services || []).length ? `Services: ${esc(d.services.join(', '))}` : ''}
        </div>
        ${d.hardware_notes ? `<div class="muted small-text">${esc(d.hardware_notes)}</div>` : ''}
      </div>
    `).join('');
  }

  function bindOnce() {
    if (state.bound) return;
    state.bound = true;

    document.querySelectorAll('#brain-hub-tabs .brain-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchBrainTab(btn.dataset.brainTab));
    });
    document.getElementById('mcp-prof-summary')?.addEventListener('click', (e) => {
      const target = e.target?.closest?.('[data-brain-tab]');
      if (target) switchBrainTab(target.dataset.brainTab);
    });

    // Identity editor
    document.getElementById('btn-mcp-identity-edit')?.addEventListener('click', () => {
      const form = document.getElementById('mcp-identity-form');
      if (!form) return;
      const id = state.overview?.identity || {};
      form.classList.toggle('hidden');
      document.getElementById('bi-username').value = id.username || '';
      document.getElementById('bi-preferred-name').value = id.preferred_name || '';
      document.getElementById('bi-salutation').value = id.salutation || '';
      document.getElementById('bi-language').value = id.language || 'vi';
      document.getElementById('bi-tone-notes').value = id.tone_notes || '';
    });
    document.getElementById('mcp-identity-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const scope = document.getElementById('bi-scope')?.value || '__global__';
      const res = await bFetch('/api/memory/brain/identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope_key: scope === 'profile' ? currentProfile() : '__global__',
          username: document.getElementById('bi-username')?.value.trim() || '',
          preferred_name: document.getElementById('bi-preferred-name')?.value.trim() || '',
          salutation: document.getElementById('bi-salutation')?.value.trim() || '',
          language: document.getElementById('bi-language')?.value.trim() || 'vi',
          tone_notes: document.getElementById('bi-tone-notes')?.value.trim() || ''
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      document.getElementById('mcp-identity-form')?.classList.add('hidden');
      toast('✅ Đã lưu User Identity (luôn nạp HOT <80 token)!');
      loadOverview(currentProfile());
    });

    // Migrate / Dreaming / Antigravity Sync
    document.getElementById('btn-mcp-migrate')?.addEventListener('click', async () => {
      const res = await bFetch('/api/memory/brain/migrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: currentProfile() })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      const m = d.migrated || {};
      toast(`📦 Đã migrate: ${m.skills || 0} Skill, ${m.rules || 0} Rule, ${m.plugins || 0} Plugin, ${m.harness || 0} Harness (lưu trữ ${m.archivedManifests || 0} manifest gốc).`);
      loadOverview(currentProfile());
      if (state.activeTab !== 'memory') loadTabData(state.activeTab);
    });
    document.getElementById('btn-mcp-consolidate')?.addEventListener('click', async () => {
      const res = await bFetch('/api/memory/brain/consolidate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: currentProfile() })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      toast(`🌙 Dreaming xong: gộp ${d.merged_duplicates || 0} trùng, hạ HOT→WARM ${d.decayed_hot_to_warm || 0}, WARM→COLD ${d.decayed_warm_to_cold || 0}.`);
      loadOverview(currentProfile());
    });
    document.getElementById('btn-mcp-sync-agy')?.addEventListener('click', async () => {
      const syncWs = Boolean(document.getElementById('mcp-sync-workspace-cb')?.checked);
      const res = await bFetch('/api/memory/brain/sync/antigravity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: currentProfile(), syncWorkspace: syncWs })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      toast(`🔄 Sync Antigravity xong: xuất ${(d.exportedSkills || []).length} Skill, ${(d.exportedRules || []).length} Rule, nhập ${(d.importedSkills || []).length} Skill${(d.conflicts || []).length ? ` (${d.conflicts.length} conflict)` : ''}.`);
      loadOverview(currentProfile());
    });

    // Evolution candidates approve/reject
    document.getElementById('mcp-evo-candidates-list')?.addEventListener('click', async (e) => {
      const appBtn = e.target?.closest?.('[data-cand-approve]');
      const rejBtn = e.target?.closest?.('[data-cand-reject]');
      const id = appBtn?.dataset?.candApprove || rejBtn?.dataset?.candReject;
      if (!id) return;
      const action = appBtn ? 'approve' : 'reject';
      const res = await bFetch(`/api/memory/brain/candidates/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: currentProfile() })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      toast(action === 'approve' ? '✅ Đã duyệt và áp dụng evolution candidate!' : '✖ Đã từ chối evolution candidate.');
      loadOverview(currentProfile());
      if (state.activeTab !== 'memory') loadTabData(state.activeTab);
    });

    // Skill CRUD
    document.getElementById('brain-skill-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await bFetch('/api/memory/brain/skills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: currentProfile(),
          slug: document.getElementById('bsk-slug')?.value.trim(),
          name: document.getElementById('bsk-name')?.value.trim(),
          description: document.getElementById('bsk-desc')?.value.trim(),
          triggers: (document.getElementById('bsk-triggers')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
          content_md: document.getElementById('bsk-content')?.value.trim(),
          enabled: document.getElementById('bsk-enabled')?.checked !== false
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      e.target.reset();
      state.skills = d.items || [];
      renderSkills();
      loadOverview(currentProfile());
      toast('✅ Đã lưu Skill!');
    });
    document.getElementById('brain-skills-list')?.addEventListener('click', async (e) => {
      const ed = e.target?.closest?.('[data-sk-edit]');
      const tg = e.target?.closest?.('[data-sk-toggle]');
      const dl = e.target?.closest?.('[data-sk-del]');
      if (ed) {
        const s = state.skills.find((x) => x.slug === ed.dataset.skEdit);
        if (!s) return;
        document.getElementById('bsk-slug').value = s.slug;
        document.getElementById('bsk-name').value = s.name;
        document.getElementById('bsk-desc').value = s.description || '';
        document.getElementById('bsk-triggers').value = (s.triggers || []).join(', ');
        document.getElementById('bsk-content').value = s.content_md || '';
        document.getElementById('bsk-enabled').checked = s.enabled !== false;
      } else if (tg) {
        const s = state.skills.find((x) => x.slug === tg.dataset.skToggle);
        if (!s) return;
        const d = await readJson(await bFetch('/api/memory/brain/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: currentProfile(), ...s, enabled: !s.enabled }) }));
        if (d?.ok) { state.skills = d.items || []; renderSkills(); }
      } else if (dl && confirm(`Xóa Skill "${dl.dataset.skDel}"?`)) {
        const d = await readJson(await bFetch(`/api/memory/brain/skills/${encodeURIComponent(dl.dataset.skDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.skills = d.items || []; renderSkills(); loadOverview(currentProfile()); }
      }
    });

    // Harness form
    document.getElementById('brain-harness-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await bFetch('/api/memory/brain/harness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: currentProfile(),
          stack_label: document.getElementById('bh-stack')?.value.trim(),
          role_split: document.getElementById('bh-role-split')?.value.trim(),
          test_command: document.getElementById('bh-test-cmd')?.value.trim(),
          build_command: document.getElementById('bh-build-cmd')?.value.trim(),
          lint_command: document.getElementById('bh-lint-cmd')?.value.trim(),
          verification_gates: document.getElementById('bh-verify-gates')?.value.trim(),
          sandbox_failover: document.getElementById('bh-sandbox')?.value.trim(),
          token_budget_policy: document.getElementById('bh-token-budget')?.value.trim(),
          protected_paths: (document.getElementById('bh-protected')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
          verify_checklist: document.getElementById('bh-checklist')?.value.trim(),
          enabled: document.getElementById('bh-enabled')?.checked !== false
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      toast('✅ Đã lưu Harness!');
      loadOverview(currentProfile());
    });

    // Rule CRUD
    document.getElementById('brain-rule-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await bFetch('/api/memory/brain/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: currentProfile(),
          slug: document.getElementById('brl-slug')?.value.trim(),
          title: document.getElementById('brl-title')?.value.trim(),
          trigger: document.getElementById('brl-trigger')?.value || 'always_on',
          description: document.getElementById('brl-desc')?.value.trim(),
          globs: (document.getElementById('brl-globs')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
          priority: document.getElementById('brl-priority')?.value || 'high',
          content_md: document.getElementById('brl-content')?.value.trim(),
          enabled: document.getElementById('brl-enabled')?.checked !== false
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      e.target.reset();
      state.rules = d.items || [];
      renderRules();
      loadOverview(currentProfile());
      toast('✅ Đã lưu Rule!');
    });
    document.getElementById('brain-rules-list')?.addEventListener('click', async (e) => {
      const ed = e.target?.closest?.('[data-rl-edit]');
      const dl = e.target?.closest?.('[data-rl-del]');
      if (ed) {
        const r = state.rules.find((x) => x.slug === ed.dataset.rlEdit);
        if (!r) return;
        document.getElementById('brl-slug').value = r.slug;
        document.getElementById('brl-title').value = r.title;
        document.getElementById('brl-trigger').value = r.trigger || 'always_on';
        document.getElementById('brl-desc').value = r.description || '';
        document.getElementById('brl-globs').value = (r.globs || []).join(', ');
        document.getElementById('brl-priority').value = r.priority || 'high';
        document.getElementById('brl-content').value = r.content_md || '';
        document.getElementById('brl-enabled').checked = r.enabled !== false;
      } else if (dl && confirm(`Xóa Rule "${dl.dataset.rlDel}"?`)) {
        const d = await readJson(await bFetch(`/api/memory/brain/rules/${encodeURIComponent(dl.dataset.rlDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.rules = d.items || []; renderRules(); loadOverview(currentProfile()); }
      }
    });

    // Plugin CRUD
    document.getElementById('brain-plugin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await bFetch('/api/memory/brain/plugins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: currentProfile(),
          slug: document.getElementById('bpl-slug')?.value.trim(),
          name: document.getElementById('bpl-name')?.value.trim(),
          source: document.getElementById('bpl-source')?.value || 'tunlink',
          transport: document.getElementById('bpl-transport')?.value || 'streamable-http',
          endpoint_or_cmd: document.getElementById('bpl-endpoint')?.value.trim(),
          description: document.getElementById('bpl-desc')?.value.trim(),
          enabled: document.getElementById('bpl-enabled')?.checked !== false
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      e.target.reset();
      state.plugins = d.items || [];
      renderPlugins();
      loadOverview(currentProfile());
      toast('✅ Đã lưu Plugin!');
    });
    document.getElementById('brain-plugins-list')?.addEventListener('click', async (e) => {
      const ed = e.target?.closest?.('[data-pl-edit]');
      const dl = e.target?.closest?.('[data-pl-del]');
      if (ed) {
        const p = state.plugins.find((x) => x.slug === ed.dataset.plEdit);
        if (!p) return;
        document.getElementById('bpl-slug').value = p.slug;
        document.getElementById('bpl-name').value = p.name;
        document.getElementById('bpl-source').value = p.source || 'tunlink';
        document.getElementById('bpl-transport').value = p.transport || 'streamable-http';
        document.getElementById('bpl-endpoint').value = p.endpoint_or_cmd || '';
        document.getElementById('bpl-desc').value = p.description || '';
        document.getElementById('bpl-enabled').checked = p.enabled !== false;
      } else if (dl && confirm(`Xóa Plugin "${dl.dataset.plDel}"?`)) {
        const d = await readJson(await bFetch(`/api/memory/brain/plugins/${encodeURIComponent(dl.dataset.plDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.plugins = d.items || []; renderPlugins(); loadOverview(currentProfile()); }
      }
    });

    // Device CRUD (password/key routed strictly to AES-256-GCM Vault!)
    document.getElementById('brain-device-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawPwEl = document.getElementById('bdv-secret');
      const res = await bFetch('/api/memory/brain/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: currentProfile(),
          device_id: document.getElementById('bdv-id')?.value.trim(),
          hostname: document.getElementById('bdv-hostname')?.value.trim(),
          alias: document.getElementById('bdv-alias')?.value.trim(),
          lan_ip: document.getElementById('bdv-lan-ip')?.value.trim(),
          mesh_ip: document.getElementById('bdv-mesh-ip')?.value.trim(),
          os: document.getElementById('bdv-os')?.value.trim(),
          ssh_user: document.getElementById('bdv-ssh-user')?.value.trim(),
          ports: (document.getElementById('bdv-ports')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
          services: (document.getElementById('bdv-services')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
          hardware_notes: document.getElementById('bdv-hw')?.value.trim(),
          raw_password: rawPwEl?.value || '',
          status: 'verified'
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return toast(`❌ ${d?.error || res.status}`);
      if (rawPwEl) rawPwEl.value = '';
      e.target.reset();
      state.devices = d.items || [];
      renderDevices();
      loadOverview(currentProfile());
      toast(d.vaulted ? '🔒 Đã lưu thiết bị & mã hóa secret vào Vault!' : '✅ Đã lưu thiết bị!');
    });
    document.getElementById('brain-devices-list')?.addEventListener('click', async (e) => {
      const ed = e.target?.closest?.('[data-dv-edit]');
      const dl = e.target?.closest?.('[data-dv-del]');
      if (ed) {
        const d = state.devices.find((x) => x.device_id === ed.dataset.dvEdit);
        if (!d) return;
        document.getElementById('bdv-id').value = d.device_id;
        document.getElementById('bdv-hostname').value = d.hostname || '';
        document.getElementById('bdv-alias').value = d.alias || '';
        document.getElementById('bdv-lan-ip').value = d.lan_ip || '';
        document.getElementById('bdv-mesh-ip').value = d.mesh_ip || '';
        document.getElementById('bdv-os').value = d.os || '';
        document.getElementById('bdv-ssh-user').value = d.ssh_user || '';
        document.getElementById('bdv-ports').value = (d.ports || []).join(', ');
        document.getElementById('bdv-services').value = (d.services || []).join(', ');
        document.getElementById('bdv-hw').value = d.hardware_notes || '';
        document.getElementById('bdv-secret').value = '';
      } else if (dl && confirm(`Xóa thiết bị "${dl.dataset.dvDel}"?`)) {
        const d = await readJson(await bFetch(`/api/memory/brain/devices/${encodeURIComponent(dl.dataset.dvDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.devices = d.items || []; renderDevices(); loadOverview(currentProfile()); }
      }
    });

    // ==================== SECURITY & PORTABILITY MODALS ====================
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close-modal');
        if (id) document.getElementById(id)?.classList.add('hidden');
      });
    });

    const showErr = (id, msg) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = msg || '';
      el.classList.toggle('hidden', !msg);
    };

    // Lock now
    document.getElementById('btn-mcp-prof-lock-now')?.addEventListener('click', async () => {
      const p = currentProfile();
      await bFetch(`/api/memory/profiles/${encodeURIComponent(p)}/lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      }, false);
      ProfileAuth.clearToken(p);
      updateLockControls();
      toast(`🔒 Đã khóa phiên profile "${p}".`);
    });

    // Password modal (supports unlocked-session direct edit + Swarm password reset)
    let pwModalTargetSlug = '';
    let pwModalSwarmMode = false;
    const syncPasswordModalMode = (isLocked, hasTok) => {
      document.getElementById('mpp-session-ok-hint')?.classList.toggle('hidden', !(isLocked && hasTok && !pwModalSwarmMode));
      document.getElementById('mpp-current-wrap')?.classList.toggle('hidden', !(isLocked && !hasTok && !pwModalSwarmMode));
      document.getElementById('mpp-swarm-toggle-row')?.classList.toggle('hidden', !(isLocked && !pwModalSwarmMode));
      document.getElementById('mpp-swarm-wrap')?.classList.toggle('hidden', !(isLocked && pwModalSwarmMode));
      document.getElementById('btn-mpp-clear')?.classList.toggle('hidden', !isLocked);
    };
    const openProfilePasswordModal = (slugOverride = '', { swarmReset = false } = {}) => {
      const p = String(slugOverride || currentProfile()).trim().toLowerCase() || 'default';
      pwModalTargetSlug = p;
      const profObj = window.getMcpProfileObj ? window.getMcpProfileObj(p) : null;
      const isLocked = Boolean(profObj?.isLocked || swarmReset);
      const hasTok = Boolean(ProfileAuth.getToken(p));
      pwModalSwarmMode = Boolean(swarmReset);
      document.getElementById('mpp-profile-slug').textContent = p;
      const curEl = document.getElementById('mpp-current');
      const swEl = document.getElementById('mpp-swarm-password');
      const newEl = document.getElementById('mpp-new');
      if (curEl) curEl.value = '';
      if (swEl) swEl.value = '';
      if (newEl) newEl.value = '';
      syncPasswordModalMode(isLocked, hasTok);
      showErr('mpp-error', '');
      document.getElementById('modal-profile-password')?.classList.remove('hidden');
      setTimeout(() => (pwModalSwarmMode ? swEl : (isLocked && !hasTok ? curEl : newEl))?.focus(), 40);
    };
    window.openProfilePasswordModal = openProfilePasswordModal;
    document.getElementById('btn-mcp-prof-password')?.addEventListener('click', () => openProfilePasswordModal());
    document.getElementById('btn-mpp-toggle-swarm-reset')?.addEventListener('click', () => {
      pwModalSwarmMode = true;
      const p = pwModalTargetSlug || currentProfile();
      const profObj = window.getMcpProfileObj ? window.getMcpProfileObj(p) : null;
      syncPasswordModalMode(Boolean(profObj?.isLocked || true), Boolean(ProfileAuth.getToken(p)));
      document.getElementById('mpp-swarm-password')?.focus();
    });
    const submitProfilePassword = async (clear = false) => {
      const p = pwModalTargetSlug || currentProfile();
      const currentPassword = document.getElementById('mpp-current')?.value || '';
      const swarmPassword = pwModalSwarmMode ? (document.getElementById('mpp-swarm-password')?.value || '') : '';
      const newPassword = clear ? '' : (document.getElementById('mpp-new')?.value || '');
      const res = await bFetch(`/api/memory/profiles/${encodeURIComponent(p)}/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword,
          swarmPassword,
          newPassword,
          clientId: ProfileAuth.getClientId()
        })
      }, !swarmPassword);
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return showErr('mpp-error', d?.error || `HTTP ${res.status}`);
      if (d.token) ProfileAuth.setToken(p, d.token, { isLocked: true, expiresAt: d.expiresAt || 0 });
      else ProfileAuth.clearToken(p);
      document.getElementById('modal-profile-password')?.classList.add('hidden');
      toast(newPassword ? `🔑 Đã cập nhật mật khẩu cho "${p}"${d.resetViaSwarmPassword ? ' (qua mật khẩu Swarm)' : ''}.` : `🔓 Đã gỡ mật khẩu khóa khỏi "${p}".`);
      if (typeof window.loadMcpMemoryTab === 'function') window.loadMcpMemoryTab();
      updateLockControls();
    };
    document.getElementById('form-profile-password')?.addEventListener('submit', (e) => { e.preventDefault(); submitProfilePassword(false); });
    document.getElementById('btn-mpp-clear')?.addEventListener('click', () => submitProfilePassword(true));

    // Duplicate modal
    document.getElementById('btn-mcp-prof-duplicate')?.addEventListener('click', () => {
      const p = currentProfile();
      document.getElementById('mpd-profile-slug').textContent = p;
      document.getElementById('mpd-target-name').value = '';
      document.getElementById('mpd-target-slug').value = `${p}-copy`;
      showErr('mpd-error', '');
      document.getElementById('modal-profile-duplicate')?.classList.remove('hidden');
    });
    document.getElementById('form-profile-duplicate')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const p = currentProfile();
      const res = await bFetch(`/api/memory/profiles/${encodeURIComponent(p)}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetName: document.getElementById('mpd-target-name')?.value.trim() || '',
          targetSlug: document.getElementById('mpd-target-slug')?.value.trim() || '',
          components: {
            memory: Boolean(document.getElementById('mpd-c-memory')?.checked),
            includeDrafts: Boolean(document.getElementById('mpd-c-drafts')?.checked),
            skills: Boolean(document.getElementById('mpd-c-skills')?.checked),
            harness: Boolean(document.getElementById('mpd-c-harness')?.checked),
            rules: Boolean(document.getElementById('mpd-c-rules')?.checked),
            plugins: Boolean(document.getElementById('mpd-c-plugins')?.checked),
            devices: Boolean(document.getElementById('mpd-c-devices')?.checked),
            conversations: Boolean(document.getElementById('mpd-c-convs')?.checked)
          }
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return showErr('mpd-error', d?.error || `HTTP ${res.status}`);
      document.getElementById('modal-profile-duplicate')?.classList.add('hidden');
      toast(`📋 Đã nhân bản thành "${d.profile?.slug}"!`);
      if (typeof window.loadMcpMemoryTab === 'function') window.loadMcpMemoryTab();
    });

    // Export modal
    document.getElementById('btn-mcp-prof-export')?.addEventListener('click', () => {
      document.getElementById('mpe-profile-slug').textContent = currentProfile();
      showErr('mpe-error', '');
      document.getElementById('modal-profile-export')?.classList.remove('hidden');
    });
    document.getElementById('form-profile-export')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const p = currentProfile();
      const res = await bFetch(`/api/memory/profiles/${encodeURIComponent(p)}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          options: {
            includeMemory: Boolean(document.getElementById('mpe-c-memory')?.checked),
            includeDrafts: Boolean(document.getElementById('mpe-c-drafts')?.checked),
            includeSkills: Boolean(document.getElementById('mpe-c-skills')?.checked),
            includeHarness: Boolean(document.getElementById('mpe-c-harness')?.checked),
            includeRules: Boolean(document.getElementById('mpe-c-rules')?.checked),
            includePlugins: Boolean(document.getElementById('mpe-c-plugins')?.checked),
            includeDevices: Boolean(document.getElementById('mpe-c-devices')?.checked),
            includeConversations: Boolean(document.getElementById('mpe-c-convs')?.checked)
          }
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok || !d.bundle) return showErr('mpe-error', d?.error || `HTTP ${res.status}`);
      const blob = new Blob([JSON.stringify(d.bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${p}.tunlink-profile.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      document.getElementById('modal-profile-export')?.classList.add('hidden');
      toast(`⬇️ Đã tải ${p}.tunlink-profile.json (không chứa secret/mật khẩu).`);
    });

    // Import modal
    let stagedImportBundle = null;
    document.getElementById('btn-mcp-prof-import')?.addEventListener('click', () => {
      stagedImportBundle = null;
      document.getElementById('mpi-file').value = '';
      document.getElementById('mpi-target-slug').value = '';
      document.getElementById('mpi-preview')?.classList.add('hidden');
      document.getElementById('mpi-opt-in')?.classList.add('hidden');
      document.getElementById('btn-mpi-submit').disabled = true;
      showErr('mpi-error', '');
      document.getElementById('modal-profile-import')?.classList.remove('hidden');
    });
    document.getElementById('mpi-file')?.addEventListener('change', async (e) => {
      const f = e.target?.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const res = await bFetch('/api/memory/profiles/import/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bundle: parsed })
        });
        const pv = await readJson(res);
        if (!res.ok || !pv?.ok) {
          stagedImportBundle = null;
          document.getElementById('btn-mpi-submit').disabled = true;
          return showErr('mpi-error', pv?.error || 'Bundle không hợp lệ.');
        }
        stagedImportBundle = parsed;
        showErr('mpi-error', '');
        const c = pv.counts || {};
        const rulesHtml = (pv.externalRulesPreview || []).map((r) => `<li><code>${esc(r.trigger)}</code> <strong>${esc(r.title)}</strong> (${r.bytes}B)</li>`).join('');
        const warnHtml = (pv.warnings || []).map((w) => `<div style="color:var(--warn-ink,#b45309);">⚠️ ${esc(w)}</div>`).join('');
        const prevBox = document.getElementById('mpi-preview');
        if (prevBox) {
          prevBox.innerHTML = `
            <div class="small-text"><strong>${esc(pv.source_profile?.name || pv.source_profile?.slug || 'Bundle')}</strong> • Memory: ${c.memory || 0} • Skill: ${c.skills || 0} • Harness: ${c.harness || 0} • Rule: ${c.rules || 0} • Plugin: ${c.plugins || 0} • Device: ${c.devices || 0}</div>
            ${warnHtml ? `<div class="small-text mt-8">${warnHtml}</div>` : ''}
            ${rulesHtml ? `<ul class="small-text mt-8" style="padding-left:18px;">${rulesHtml}</ul>` : ''}
          `;
          prevBox.classList.remove('hidden');
        }
        document.getElementById('mpi-opt-in')?.classList.remove('hidden');
        document.getElementById('btn-mpi-submit').disabled = false;
      } catch (err) {
        stagedImportBundle = null;
        document.getElementById('btn-mpi-submit').disabled = true;
        showErr('mpi-error', err?.message || 'Không đọc được file JSON.');
      }
    });
    document.getElementById('form-profile-import')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!stagedImportBundle) return;
      const mode = document.getElementById('mpi-mode')?.value === 'merge' ? 'merge' : 'create';
      const slugInput = document.getElementById('mpi-target-slug')?.value.trim() || '';
      const res = await bFetch('/api/memory/profiles/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bundle: stagedImportBundle,
          mode,
          targetSlug: mode === 'merge' ? (slugInput || currentProfile()) : slugInput,
          enableExternalRules: Boolean(document.getElementById('mpi-enable-rules')?.checked),
          enableExternalHarness: Boolean(document.getElementById('mpi-enable-harness')?.checked),
          includeDrafts: Boolean(document.getElementById('mpi-inc-drafts')?.checked),
          includeDevices: Boolean(document.getElementById('mpi-inc-devices')?.checked),
          includeConversations: Boolean(document.getElementById('mpi-inc-convs')?.checked)
        })
      });
      const d = await readJson(res);
      if (!res.ok || !d?.ok) return showErr('mpi-error', d?.error || `HTTP ${res.status}`);
      document.getElementById('modal-profile-import')?.classList.add('hidden');
      toast(`✅ Import xong (${mode}) → "${d.profile?.slug}"! (Bỏ qua ${d.summary?.skippedNewerVerified || 0} bản ghi verified mới hơn)`);
      if (typeof window.loadMcpMemoryTab === 'function') window.loadMcpMemoryTab();
    });
  }

  window.TunLinkBrainHub = {
    switchTab: switchBrainTab,
    updateLockControls,
    refresh(profile) {
      bindOnce();
      updateLockControls();
      loadOverview(profile || currentProfile());
      if (state.activeTab !== 'memory') loadTabData(state.activeTab);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bindOnce(); }, { once: true });
  } else {
    bindOnce();
  }
})();
