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
    const res = await fetch(`/api/memory/brain/overview?${qs(state.profile)}`, { cache: 'no-store' });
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
        const d = await readJson(await fetch(`/api/memory/brain/skills?${qs(p)}`, { cache: 'no-store' }));
        state.skills = d?.items || [];
        renderSkills();
      } else if (tab === 'harness') {
        const d = await readJson(await fetch(`/api/memory/brain/harness?${qs(p)}`, { cache: 'no-store' }));
        state.harness = d?.item || {};
        renderHarness();
      } else if (tab === 'rules') {
        const d = await readJson(await fetch(`/api/memory/brain/rules?${qs(p)}`, { cache: 'no-store' }));
        state.rules = d?.items || [];
        renderRules();
      } else if (tab === 'plugins') {
        const d = await readJson(await fetch(`/api/memory/brain/plugins?${qs(p)}`, { cache: 'no-store' }));
        state.plugins = d?.items || [];
        renderPlugins();
      } else if (tab === 'devices') {
        const d = await readJson(await fetch(`/api/memory/brain/devices?${qs(p)}`, { cache: 'no-store' }));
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
      const res = await fetch('/api/memory/brain/identity', {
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
      const res = await fetch('/api/memory/brain/migrate', {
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
      const res = await fetch('/api/memory/brain/consolidate', {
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
      const res = await fetch('/api/memory/brain/sync/antigravity', {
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
      const res = await fetch(`/api/memory/brain/candidates/${encodeURIComponent(id)}/${action}`, {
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
      const res = await fetch('/api/memory/brain/skills', {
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
        const d = await readJson(await fetch('/api/memory/brain/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: currentProfile(), ...s, enabled: !s.enabled }) }));
        if (d?.ok) { state.skills = d.items || []; renderSkills(); }
      } else if (dl && confirm(`Xóa Skill "${dl.dataset.skDel}"?`)) {
        const d = await readJson(await fetch(`/api/memory/brain/skills/${encodeURIComponent(dl.dataset.skDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.skills = d.items || []; renderSkills(); loadOverview(currentProfile()); }
      }
    });

    // Harness form
    document.getElementById('brain-harness-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await fetch('/api/memory/brain/harness', {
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
      const res = await fetch('/api/memory/brain/rules', {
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
        const d = await readJson(await fetch(`/api/memory/brain/rules/${encodeURIComponent(dl.dataset.rlDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.rules = d.items || []; renderRules(); loadOverview(currentProfile()); }
      }
    });

    // Plugin CRUD
    document.getElementById('brain-plugin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await fetch('/api/memory/brain/plugins', {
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
        const d = await readJson(await fetch(`/api/memory/brain/plugins/${encodeURIComponent(dl.dataset.plDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.plugins = d.items || []; renderPlugins(); loadOverview(currentProfile()); }
      }
    });

    // Device CRUD (password/key routed strictly to AES-256-GCM Vault!)
    document.getElementById('brain-device-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawPwEl = document.getElementById('bdv-secret');
      const res = await fetch('/api/memory/brain/devices', {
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
        const d = await readJson(await fetch(`/api/memory/brain/devices/${encodeURIComponent(dl.dataset.dvDel)}?${qs()}`, { method: 'DELETE' }));
        if (d?.ok) { state.devices = d.items || []; renderDevices(); loadOverview(currentProfile()); }
      }
    });
  }

  window.TunLinkBrainHub = {
    switchTab: switchBrainTab,
    refresh(profile) {
      bindOnce();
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
