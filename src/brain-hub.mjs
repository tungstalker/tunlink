import { normalizeProfileSlug } from './mcp-memory-profiles.mjs';
import {
  assertNoPlaintextSecret,
  interceptAndVaultSecrets,
  resolveDeviceRuntimeSecrets
} from './brain-secret-interceptor.mjs';
import { estimateMemoryTokens } from './mcp-memory-service.mjs';

export const DEFAULT_USER_IDENTITY = Object.freeze({
  scope_key: '__global__',
  username: 'TungStalker',
  preferred_name: 'Tùng',
  salutation: 'anh Tùng',
  language: 'vi',
  tone_notes: 'Ngắn gọn, đi thẳng vào kết luận, tiếng Việt tự nhiên.'
});

const VALID_TRIGGERS = new Set(['always_on', 'model_decision', 'glob', 'manual']);
const VALID_PLUGIN_SOURCES = new Set(['tunlink', 'antigravity', 'external']);

function cleanSlug(raw, fallback = 'item') {
  return normalizeProfileSlug(raw) || fallback;
}

/**
 * Structured 6-tab Brain Hub service wrapping SQLite FTS5 store, Profile Manager & BrainVault.
 */
export class BrainHubService {
  constructor({ profilesManager, vault = null } = {}) {
    if (!profilesManager) throw new Error('BrainHubService requires profilesManager');
    this.profilesManager = profilesManager;
    this.vault = vault;
  }

  _getBundle(profileSlug = 'default') {
    const clean = String(profileSlug || 'default').trim().toLowerCase() || 'default';
    return this.profilesManager.getServiceForProfile(clean);
  }

  _store(profileSlug = 'default') {
    return this._getBundle(profileSlug).store;
  }

  _sharedStore() {
    return this.profilesManager.sharedStore;
  }

  // ==================== USER IDENTITY (HOT < 80 tokens) ====================
  async getIdentity(scopeKey = '__global__') {
    const key = String(scopeKey || '__global__').trim().toLowerCase() || '__global__';
    const res = await this._sharedStore().brainCall('brain_get_identity', { scope_key: key });
    return res?.item || null;
  }

  async getEffectiveIdentity(profileSlug = 'default') {
    const clean = String(profileSlug || 'default').trim().toLowerCase() || 'default';
    const globalRow = await this.getIdentity('__global__').catch(() => null);
    const profRow = clean !== 'default' ? await this.getIdentity(clean).catch(() => null) : null;
    const base = { ...DEFAULT_USER_IDENTITY, ...(globalRow || {}) };
    if (!profRow) return { ...base, scope_key: globalRow ? '__global__' : 'default_builtin', is_override: false };
    return {
      scope_key: clean,
      username: profRow.username || base.username,
      preferred_name: profRow.preferred_name || base.preferred_name,
      salutation: profRow.salutation || base.salutation,
      language: profRow.language || base.language,
      tone_notes: profRow.tone_notes || base.tone_notes,
      updated_at: profRow.updated_at || base.updated_at || '',
      is_override: true
    };
  }

  async saveIdentity(scopeKey = '__global__', payload = {}) {
    const key = String(scopeKey || '__global__').trim().toLowerCase() || '__global__';
    const clean = {
      scope_key: key,
      username: String(payload.username || '').trim().slice(0, 64),
      preferred_name: String(payload.preferred_name || '').trim().slice(0, 64),
      salutation: String(payload.salutation || '').trim().slice(0, 64),
      language: String(payload.language || 'vi').trim().slice(0, 16) || 'vi',
      tone_notes: String(payload.tone_notes || '').trim().slice(0, 240)
    };
    assertNoPlaintextSecret(`${clean.username}\n${clean.preferred_name}\n${clean.salutation}\n${clean.tone_notes}`, 'user_identity');
    const res = await this._sharedStore().brainCall('brain_upsert_identity', clean);
    return res?.item || clean;
  }

  async buildIdentityHotHeader(profileSlug = 'default', profileObj = null) {
    const id = await this.getEffectiveIdentity(profileSlug).catch(() => ({ ...DEFAULT_USER_IDENTITY }));
    const profName = profileObj?.name || profileSlug || 'default';
    const sal = id.salutation || (id.preferred_name ? `anh ${id.preferred_name}` : id.username);
    const lines = [
      `<user_identity profile="${profileSlug || 'default'}" workspace="${profName}">`,
      `Người dùng: ${id.preferred_name || id.username} (xưng hô: "${sal}", ngôn ngữ: ${id.language || 'vi'}).`,
      `Quy tắc: Luôn gọi người dùng là "${sal}". KHÔNG gọi theo tên profile "${profName}" và KHÔNG nói không biết tên người dùng.${id.tone_notes ? ` Phong cách: ${id.tone_notes}` : ''}`,
      `</user_identity>`
    ];
    let text = lines.join('\n');
    if (estimateMemoryTokens(text) > 80) {
      text = `<user_identity profile="${profileSlug || 'default'}">Người dùng: ${id.preferred_name || id.username}. Luôn gọi là "${sal}" (ngôn ngữ: ${id.language || 'vi'}). KHÔNG gọi theo tên profile "${profName}".</user_identity>`;
    }
    return text;
  }

  // ==================== 6-TAB CRUD ====================
  async listSkills(profileSlug = 'default') {
    const r = await this._store(profileSlug).brainCall('brain_list_skills', { profile_slug: profileSlug });
    return r?.items || [];
  }

  async upsertSkill(profileSlug = 'default', payload = {}) {
    const name = String(payload.name || payload.slug || '').trim().slice(0, 100);
    const slug = cleanSlug(payload.slug || name, 'skill');
    const content_md = String(payload.content_md ?? payload.content ?? '').trim().slice(0, 16000);
    assertNoPlaintextSecret(`${name}\n${payload.description || ''}\n${content_md}`, `skill "${name}"`);
    const triggers = Array.isArray(payload.triggers ?? payload.triggerKeywords)
      ? (payload.triggers ?? payload.triggerKeywords).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean)
      : typeof (payload.triggers ?? payload.triggerKeywords) === 'string'
        ? String(payload.triggers ?? payload.triggerKeywords).split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
        : [];
    const r = await this._store(profileSlug).brainCall('brain_upsert_skill', {
      profile_slug: profileSlug,
      slug,
      name,
      description: String(payload.description || '').trim().slice(0, 300),
      triggers,
      content_md,
      source: String(payload.source || 'tunlink').trim().slice(0, 100),
      enabled: payload.enabled !== false,
      version: Number(payload.version) || 1
    });
    return r?.item || null;
  }

  async deleteSkill(profileSlug = 'default', slug = '') {
    return this._store(profileSlug).brainCall('brain_delete_skill', { profile_slug: profileSlug, slug: String(slug || '').trim().toLowerCase() });
  }

  async bumpSkillMetric(profileSlug = 'default', slug = '', metric = 'usage') {
    return this._store(profileSlug).brainCall('brain_bump_skill_metric', { profile_slug: profileSlug, slug, metric });
  }

  async getHarness(profileSlug = 'default') {
    const r = await this._store(profileSlug).brainCall('brain_get_harness', { profile_slug: profileSlug });
    return r?.item || { profile_slug: profileSlug, enabled: true, protected_paths: [] };
  }

  async upsertHarness(profileSlug = 'default', payload = {}) {
    const fields = ['stack_label', 'role_split', 'verification_gates', 'sandbox_failover', 'token_budget_policy', 'test_command', 'build_command', 'lint_command', 'verify_checklist'];
    const joined = fields.map((k) => String(payload[k] ?? '')).join('\n');
    assertNoPlaintextSecret(joined, 'harness');
    const pp = Array.isArray(payload.protected_paths ?? payload.protectedPaths)
      ? (payload.protected_paths ?? payload.protectedPaths)
      : typeof (payload.protected_paths ?? payload.protectedPaths) === 'string'
        ? String(payload.protected_paths ?? payload.protectedPaths).split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
        : undefined;
    const body = { profile_slug: profileSlug };
    for (const k of fields) {
      if (payload[k] !== undefined) body[k] = String(payload[k] ?? '');
    }
    if (pp !== undefined) body.protected_paths = pp;
    if (payload.enabled !== undefined) body.enabled = Boolean(payload.enabled);
    const r = await this._store(profileSlug).brainCall('brain_upsert_harness', body);
    return r?.item || null;
  }

  async listRules(profileSlug = 'default') {
    const r = await this._store(profileSlug).brainCall('brain_list_rules', { profile_slug: profileSlug });
    return r?.items || [];
  }

  async upsertRule(profileSlug = 'default', payload = {}) {
    const title = String(payload.title || payload.name || payload.slug || '').trim().slice(0, 120);
    const slug = cleanSlug(payload.slug || title, 'rule');
    const content_md = String(payload.content_md ?? payload.content ?? '').trim().slice(0, 20000);
    assertNoPlaintextSecret(`${title}\n${payload.description || ''}\n${content_md}`, `rule "${title}"`);
    const rawTrig = String(payload.trigger || 'always_on').trim().toLowerCase();
    const trigger = VALID_TRIGGERS.has(rawTrig) ? rawTrig : 'always_on';
    const globs = Array.isArray(payload.globs)
      ? payload.globs.map((g) => String(g || '').trim()).filter(Boolean)
      : typeof payload.globs === 'string'
        ? payload.globs.split(',').map((g) => g.trim()).filter(Boolean)
        : [];
    const r = await this._store(profileSlug).brainCall('brain_upsert_rule', {
      profile_slug: profileSlug,
      slug,
      title,
      trigger,
      description: String(payload.description || '').trim().slice(0, 300),
      globs,
      content_md,
      priority: String(payload.priority || (trigger === 'always_on' ? 'always' : 'high')).trim().toLowerCase(),
      enabled: payload.enabled !== false
    });
    return r?.item || null;
  }

  async deleteRule(profileSlug = 'default', slug = '') {
    return this._store(profileSlug).brainCall('brain_delete_rule', { profile_slug: profileSlug, slug: String(slug || '').trim().toLowerCase() });
  }

  async listPlugins(profileSlug = 'default') {
    const r = await this._store(profileSlug).brainCall('brain_list_plugins', { profile_slug: profileSlug });
    return r?.items || [];
  }

  async upsertPlugin(profileSlug = 'default', payload = {}) {
    const name = String(payload.name || payload.slug || '').trim().slice(0, 100);
    const slug = cleanSlug(payload.slug || name, 'plugin');
    const desc = String(payload.description || '').trim().slice(0, 300);
    const endpoint = String(payload.endpoint_or_cmd || '').trim().slice(0, 400);
    assertNoPlaintextSecret(`${name}\n${desc}\n${endpoint}`, `plugin "${name}"`);
    const srcRaw = String(payload.source || 'tunlink').trim().toLowerCase();
    const source = VALID_PLUGIN_SOURCES.has(srcRaw) ? srcRaw : 'external';
    const toList = (v) => Array.isArray(v)
      ? v.map((x) => String(x || '').trim()).filter(Boolean)
      : typeof v === 'string'
        ? v.split(',').map((x) => x.trim()).filter(Boolean)
        : [];
    const r = await this._store(profileSlug).brainCall('brain_upsert_plugin', {
      profile_slug: profileSlug,
      slug,
      name,
      source,
      transport: String(payload.transport || 'streamable-http').trim().slice(0, 40),
      endpoint_or_cmd: endpoint,
      enabled_tools: toList(payload.enabled_tools),
      description: desc,
      capabilities: toList(payload.capabilities),
      enabled: payload.enabled !== false,
      health_status: String(payload.health_status || 'unknown').trim().slice(0, 32)
    });
    return r?.item || null;
  }

  async deletePlugin(profileSlug = 'default', slug = '') {
    return this._store(profileSlug).brainCall('brain_delete_plugin', { profile_slug: profileSlug, slug: String(slug || '').trim().toLowerCase() });
  }

  async listDevices(profileSlug = 'default') {
    const r = await this._store(profileSlug).brainCall('brain_list_devices', { profile_slug: profileSlug });
    return r?.items || [];
  }

  async upsertDevice(profileSlug = 'default', payload = {}) {
    let secretRef = String(payload.secret_ref || '').trim();
    const devHint = String(payload.device_id || payload.hostname || payload.mesh_ip || payload.lan_ip || '').trim();

    // Route plaintext password/privateKey directly to encrypted BrainVault — never SQLite!
    const rawCred = String(payload.raw_password || payload.password || payload.private_key || '').trim();
    if (rawCred && this.vault) {
      const kind = (payload.private_key || rawCred.includes('PRIVATE KEY-----')) ? 'private_key' : 'password';
      secretRef = this.vault.storeSecret({
        category: 'ssh',
        refId: devHint || `dev-${Date.now()}`,
        secret: rawCred,
        kind,
        label: `Device ${devHint || 'unknown'}`
      });
    }

    // Intercept accidental secrets inside notes
    const hwSafe = interceptAndVaultSecrets(String(payload.hardware_notes || ''), {
      vault: this.vault,
      deviceHint: devHint
    });
    if (!secretRef && hwSafe.storedRefs[0]) secretRef = hwSafe.storedRefs[0];

    const toList = (v) => Array.isArray(v)
      ? v.map((x) => (typeof x === 'number' ? x : String(x || '').trim())).filter((x) => x !== '')
      : typeof v === 'string'
        ? v.split(',').map((x) => x.trim()).filter(Boolean)
        : [];
    const r = await this._store(profileSlug).brainCall('brain_upsert_device', {
      profile_slug: profileSlug,
      device_id: String(payload.device_id || '').trim().toLowerCase(),
      hostname: String(payload.hostname || '').trim().slice(0, 120),
      alias: String(payload.alias || '').trim().slice(0, 100),
      lan_ip: String(payload.lan_ip || '').trim().slice(0, 64),
      mesh_ip: String(payload.mesh_ip || '').trim().slice(0, 64),
      os: String(payload.os || '').trim().slice(0, 80),
      role: String(payload.role || '').trim().slice(0, 80),
      ssh_user: String(payload.ssh_user || '').trim().slice(0, 64),
      ports: toList(payload.ports),
      services: toList(payload.services),
      hardware_notes: hwSafe.sanitizedText.slice(0, 500),
      secret_ref: secretRef,
      status: String(payload.status || 'draft').trim().toLowerCase()
    });
    return { item: r?.item || null, created: Boolean(r?.created), vaulted: Boolean(rawCred || hwSafe.redactedCount > 0) };
  }

  async deleteDevice(profileSlug = 'default', deviceId = '') {
    return this._store(profileSlug).brainCall('brain_delete_device', { device_id: String(deviceId || '').trim().toLowerCase() });
  }

  getDeviceRuntimeSecrets(device) {
    return resolveDeviceRuntimeSecrets(device, { vault: this.vault });
  }

  // ==================== EVOLUTION CANDIDATES ====================
  async listCandidates(profileSlug = 'default', status = '') {
    const r = await this._store(profileSlug).brainCall('brain_list_candidates', { profile_slug: profileSlug, status });
    return r?.items || [];
  }

  async stageCandidate(profileSlug = 'default', payload = {}) {
    assertNoPlaintextSecret(
      `${payload.title || ''}\n${payload.diff_text || ''}\n${payload.evidence || ''}\n${JSON.stringify(payload.proposed || {})}`,
      'evolution_candidate'
    );
    const r = await this._store(profileSlug).brainCall('brain_upsert_candidate', {
      profile_slug: profileSlug,
      ...payload
    });
    return r?.item || null;
  }

  async resolveCandidate(profileSlug = 'default', candidateId = '', decision = 'approved') {
    const list = await this.listCandidates(profileSlug);
    const cand = list.find((c) => c.id === candidateId);
    if (!cand) {
      const err = new Error(`Không tìm thấy evolution candidate "${candidateId}".`);
      err.statusCode = 404;
      throw err;
    }
    if (decision === 'approved') {
      const p = cand.proposed || {};
      if (cand.target_kind === 'rule') {
        await this.upsertRule(profileSlug, {
          slug: cand.target_slug || cleanSlug(cand.title, 'rule'),
          title: p.title || cand.title,
          trigger: p.trigger || 'always_on',
          description: p.description || '',
          globs: p.globs || [],
          content_md: p.content_md || p.content || cand.diff_text,
          priority: p.priority || 'high',
          enabled: true
        });
      } else if (cand.target_kind === 'skill') {
        await this.upsertSkill(profileSlug, {
          slug: cand.target_slug || cleanSlug(cand.title, 'skill'),
          name: p.name || cand.title,
          description: p.description || '',
          triggers: p.triggers || [],
          content_md: p.content_md || p.content || cand.diff_text,
          source: p.source || 'self-evolved',
          enabled: true
        });
      } else if (cand.target_kind === 'harness') {
        await this.upsertHarness(profileSlug, p);
      }
    }
    const r = await this._store(profileSlug).brainCall('brain_resolve_candidate', { id: candidateId, status: decision });
    return r?.item || null;
  }

  async getCounts(profileSlug = 'default') {
    return this._store(profileSlug).brainCall('brain_counts', { profile_slug: profileSlug });
  }

  async consolidate(profileSlug = 'default', { decayDays = 14 } = {}) {
    return this._store(profileSlug).brainCall('brain_consolidate', { profile_slug: profileSlug, decay_days: decayDays });
  }

  // ==================== NON-DESTRUCTIVE MIGRATION ====================
  async migrateProfilePackToTables(profileSlug = 'default') {
    const clean = String(profileSlug || 'default').trim().toLowerCase() || 'default';
    const profile = this.profilesManager.getProfile(clean);
    if (!profile) {
      const err = new Error(`Không tìm thấy profile "${clean}".`);
      err.statusCode = 404;
      throw err;
    }
    const store = this._store(clean);
    const result = { skills: 0, harness: 0, rules: 0, plugins: 0, archivedManifests: 0 };

    // 1) Migrate Harness from profile JSON
    const ph = profile.harness && typeof profile.harness === 'object' ? profile.harness : {};
    if (ph.stackLabel || ph.testCommand || ph.buildCommand || ph.verifyChecklist || (Array.isArray(ph.protectedPaths) && ph.protectedPaths.length > 0)) {
      await this.upsertHarness(clean, {
        stack_label: ph.stackLabel || '',
        test_command: ph.testCommand || '',
        build_command: ph.buildCommand || '',
        lint_command: ph.lintCommand || '',
        verify_checklist: ph.verifyChecklist || '',
        protected_paths: ph.protectedPaths || [],
        role_split: ph.roleSplit || 'Architect (review/design/security) ↔ Local Swarm Workers (UI/CRUD/tests)',
        sandbox_failover: ph.sandboxFailover || 'worktreeIsolation=true • autoVerify=true • failover Local AI → Cloud khi offline',
        token_budget_policy: ph.tokenBudgetPolicy || 'HOT Identity <80 tok • Memory ≤600 tok • Rules ≤20,000 tok (≤24KB/file)',
        enabled: true
      });
      result.harness = 1;
    }

    // 2) Migrate Skills
    for (const s of (Array.isArray(profile.skills) ? profile.skills : [])) {
      if (!s || !s.name || !s.content) continue;
      await this.upsertSkill(clean, {
        slug: cleanSlug(s.id || s.name, 'skill'),
        name: s.name,
        description: s.description || '',
        triggers: s.triggerKeywords || s.triggers || [],
        content_md: s.content,
        source: s.source || 'tunlink',
        enabled: s.enabled !== false,
        version: 1
      });
      result.skills += 1;
    }

    // 3) Migrate Rules
    for (const rl of (Array.isArray(profile.rules) ? profile.rules : [])) {
      if (!rl || !rl.name || !rl.content) continue;
      const pri = String(rl.priority || 'high').toLowerCase();
      await this.upsertRule(clean, {
        slug: cleanSlug(rl.id || rl.name, 'rule'),
        title: rl.name,
        trigger: pri === 'always' ? 'always_on' : 'model_decision',
        description: rl.description || rl.name,
        globs: rl.globs || [],
        content_md: rl.content,
        priority: pri,
        enabled: rl.enabled !== false
      });
      result.rules += 1;
    }

    // 4) Migrate Plugins
    for (const pl of (Array.isArray(profile.plugins) ? profile.plugins : [])) {
      if (!pl || !pl.name) continue;
      const src = String(pl.source || 'tunlink').toLowerCase();
      await this.upsertPlugin(clean, {
        slug: cleanSlug(pl.id || pl.name, 'plugin'),
        name: pl.name,
        source: VALID_PLUGIN_SOURCES.has(src) ? src : 'external',
        transport: pl.transport || 'streamable-http',
        endpoint_or_cmd: pl.endpoint_or_cmd || (src === 'tunlink' ? '/mcp/memory' : ''),
        description: pl.description || '',
        capabilities: pl.capabilities || [],
        enabled: pl.enabled !== false,
        health_status: 'ok'
      });
      result.plugins += 1;
    }

    // 5) Archive original profile_*_pack_manifest entries in memories (non-destructive!)
    const searchRes = await store.search({ query: 'pack_manifest', limit: 20, include_drafts: true, include_archived: false });
    for (const rec of (searchRes?.items || [])) {
      if (/^profile_.*_pack_manifest$/i.test(String(rec.key || ''))) {
        await store.upsert({
          id: rec.id,
          namespace: rec.namespace,
          key: rec.key,
          title: rec.title,
          content: rec.content,
          tags: Array.from(new Set([...(rec.tags || []), 'archived-manifest'])),
          source_node: rec.source_node,
          source_agent: rec.source_agent,
          confidence: rec.confidence,
          tier: 'COLD',
          archived: true
        });
        result.archivedManifests += 1;
      }
    }

    return { ok: true, profile_slug: clean, migrated: result };
  }

  // ==================== PROMPT BUNDLE BUILDER ====================
  async buildBrainPromptBundle(profileSlug = 'default', { instruction = '', maxChars = 4200 } = {}) {
    const clean = String(profileSlug || 'default').trim().toLowerCase() || 'default';
    const profileObj = this.profilesManager.getProfile(clean);
    const identityHeader = await this.buildIdentityHotHeader(clean, profileObj);
    const sections = [];

    const store = this._store(clean);
    const [hotMemRes, harness, rules, skills, plugins, devices] = await Promise.all([
      store.search({ query: '', tier: 'HOT', include_drafts: false, include_archived: false, limit: 8 }).catch(() => ({ items: [] })),
      this.getHarness(clean).catch(() => null),
      this.listRules(clean).catch(() => []),
      this.listSkills(clean).catch(() => []),
      this.listPlugins(clean).catch(() => []),
      this.listDevices(clean).catch(() => [])
    ]);

    if (hotMemRes?.items?.length) {
      sections.push(`### 🔥 HOT Memory\n${hotMemRes.items.map((m) => `- **${m.title}**: ${String(m.content || '').slice(0, 260)}`).join('\n')}`);
    }

    if (harness && harness.enabled !== false && (harness.stack_label || harness.test_command || harness.verify_checklist)) {
      const hLines = [
        harness.stack_label ? `- Stack: ${harness.stack_label}` : '',
        harness.test_command ? `- Test: \`${harness.test_command}\`` : '',
        harness.build_command ? `- Check/Build: \`${harness.build_command}\`` : '',
        harness.role_split ? `- Role split: ${harness.role_split}` : '',
        harness.verify_checklist ? `- Checklist: ${harness.verify_checklist.split('\n').slice(0, 4).join(' | ')}` : ''
      ].filter(Boolean);
      if (hLines.length) sections.push(`### 🧪 Harness\n${hLines.join('\n')}`);
    }

    const activeRules = (rules || []).filter((r) => r.enabled !== false && r.trigger === 'always_on');
    if (activeRules.length) {
      sections.push(`### 🛡️ Always-On Rules\n${activeRules.map((r) => `- ${r.title}: ${String(r.content_md || '').slice(0, 260)}`).join('\n')}`);
    }

    const lowInst = String(instruction || '').toLowerCase();
    const activeSkills = (skills || []).filter((s) => {
      if (s.enabled === false) return false;
      const trigs = Array.isArray(s.triggers) ? s.triggers : [];
      if (trigs.length === 0) return true;
      return trigs.some((t) => t && lowInst.includes(String(t).toLowerCase()));
    }).slice(0, 5);
    if (activeSkills.length) {
      sections.push(`### ⚡ Active Skills\n${activeSkills.map((s) => `- **${s.name}**: ${String(s.content_md || '').slice(0, 320)}`).join('\n')}`);
    }

    const activePlugins = (plugins || []).filter((p) => p.enabled !== false);
    if (activePlugins.length) {
      sections.push(`### 🔌 Plugins\n${activePlugins.map((p) => `- ${p.name} [${p.source}]${p.endpoint_or_cmd ? ` (${p.endpoint_or_cmd})` : ''}`).join('\n')}`);
    }

    if (devices?.length) {
      const devLines = devices.slice(0, 10).map((d) => {
        const ip = d.mesh_ip || d.lan_ip || '';
        const cred = d.secret_ref ? ' [vault_cred=ready]' : '';
        return `- ${d.alias || d.hostname || d.device_id}${ip ? ` (${ip})` : ''}${d.os ? ` • ${d.os}` : ''}${d.ssh_user ? ` • ssh:${d.ssh_user}` : ''}${cred}`;
      });
      sections.push(`### 🖥️ Known Devices\n${devLines.join('\n')}`);
    }

    let body = sections.join('\n\n');
    if (body.length > maxChars) {
      body = `${body.slice(0, maxChars - 24).trimEnd()}\n... (truncated)`;
    }
    return {
      identityHeader,
      capabilitiesText: body,
      fullText: [identityHeader, body].filter(Boolean).join('\n\n')
    };
  }
}
