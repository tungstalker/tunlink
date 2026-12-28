import { normalizeProfileSlug } from './mcp-memory-profiles.mjs';
import { assertNoPlaintextSecret } from './brain-secret-interceptor.mjs';

export const PROFILE_BUNDLE_SCHEMA_VERSION = 1;
export const PROFILE_BUNDLE_FORMAT = 'tunlink-profile-bundle';

const PLUGIN_SECRET_KEYS = [
  'headers',
  'apiKey',
  'api_key',
  'token',
  'auth',
  'authorization',
  'secret',
  'password',
  'bearer',
  'clientSecret',
  'client_secret',
  'accessToken',
  'access_token'
];

const DEVICE_ALLOWED_FIELDS = [
  'device_id',
  'hostname',
  'alias',
  'lan_ip',
  'mesh_ip',
  'os',
  'role',
  'ssh_user',
  'ports',
  'services',
  'hardware_notes',
  'secret_ref',
  'status',
  'last_seen'
];

function redactEndpointSecrets(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-tl-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/([?&](?:api[_-]?key|token|auth|secret|password|key)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function sanitizePluginForExport(plugin) {
  if (!plugin || typeof plugin !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(plugin)) {
    if (PLUGIN_SECRET_KEYS.includes(k) || PLUGIN_SECRET_KEYS.includes(String(k).toLowerCase())) {
      continue;
    }
    if (k === 'endpoint_or_cmd' || k === 'endpoint' || k === 'url') {
      out[k] = redactEndpointSecrets(v);
    } else if (typeof v === 'string') {
      out[k] = redactEndpointSecrets(v);
    } else {
      out[k] = Array.isArray(v) ? [...v] : (v && typeof v === 'object' ? { ...v } : v);
    }
  }
  return out;
}

export function sanitizeDeviceForExport(device) {
  if (!device || typeof device !== 'object') return null;
  const out = {};
  for (const field of DEVICE_ALLOWED_FIELDS) {
    if (device[field] === undefined) continue;
    if (field === 'secret_ref') {
      const ref = String(device.secret_ref || '').trim();
      out.secret_ref = ref.startsWith('vault://') ? ref : '';
    } else if (field === 'ports' || field === 'services') {
      out[field] = Array.isArray(device[field]) ? [...device[field]] : [];
    } else {
      out[field] = device[field];
    }
  }
  return out;
}

function pickSourceProfileFields(profile = {}) {
  return {
    slug: String(profile.slug || 'default'),
    name: String(profile.name || profile.slug || 'default'),
    description: String(profile.description || ''),
    storageMode: String(profile.storageMode || 'shared-db'),
    readNamespaces: Array.isArray(profile.readNamespaces) ? [...profile.readNamespaces] : [],
    defaultNamespace: String(profile.defaultNamespace || ''),
    workerWritePolicy: String(profile.workerWritePolicy || 'strict'),
    autoInject: profile.autoInject !== false,
    maxTokens: Number(profile.maxTokens) || 600,
    routingMode: String(profile.routingMode || 'auto'),
    enginePreference: String(profile.enginePreference || 'auto'),
    modelPreference: String(profile.modelPreference || ''),
    preferredNodeId: String(profile.preferredNodeId || ''),
    systemInstruction: String(profile.systemInstruction || '')
  };
}

function generateUniqueSlug(baseRaw, profilesManager) {
  const base = normalizeProfileSlug(baseRaw) || 'profile-copy';
  if (!profilesManager.getProfile(base, { includePrivateHashes: true })) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base.slice(0, 42)}-${i}`;
    if (!profilesManager.getProfile(candidate, { includePrivateHashes: true })) return candidate;
  }
  return `${base.slice(0, 36)}-${Date.now().toString(36).slice(-6)}`;
}

async function listProfileMemoryEntries(bundle, { includeDrafts = false } = {}) {
  const res = await bundle.store.search({
    query: '',
    include_drafts: Boolean(includeDrafts),
    include_archived: false,
    limit: 500
  }).catch(() => ({ items: [] }));
  const items = Array.isArray(res?.items) ? res.items : [];
  return items.filter((r) => {
    if (!r) return false;
    if (!includeDrafts && String(r.confidence || '').toLowerCase() === 'draft') return false;
    if (bundle.profile?.storageMode === 'shared-db' && bundle.profile.slug !== 'default') {
      const ns = String(r.namespace || '').toLowerCase();
      const ownPrefix = `profile/${bundle.profile.slug}/`;
      const allowed = Array.isArray(bundle.profile.readNamespaces) ? bundle.profile.readNamespaces : [];
      if (ns.startsWith('profile/') && !ns.startsWith(ownPrefix)) return false;
      if (allowed.length > 0 && !allowed.some((p) => {
        const pat = String(p || '').toLowerCase();
        return pat.endsWith('/') ? ns.startsWith(pat) : (ns === pat || ns.startsWith(`${pat}/`));
      })) {
        return false;
      }
    }
    return true;
  });
}

function exportProfileConversations(swarm, profileSlug) {
  if (!swarm || typeof swarm.getConversations !== 'function') return [];
  const cleanSlug = String(profileSlug || 'default').trim().toLowerCase() || 'default';
  const convs = swarm.getConversations({ profileId: cleanSlug })
    .filter((c) => (c.profile_id || 'default') === cleanSlug);
  return convs.map((c) => ({
    ...c,
    messages: typeof swarm.getChatHistory === 'function' ? swarm.getChatHistory(500, c.id) : []
  }));
}

export async function exportProfileBundle({
  profileSlug = 'default',
  options = {},
  brainHub,
  profilesManager,
  swarm = null
} = {}) {
  const cleanSlug = String(profileSlug || 'default').trim().toLowerCase() || 'default';
  const svcBundle = profilesManager.getServiceForProfile(cleanSlug);
  const profile = profilesManager.getProfile(cleanSlug);
  if (!profile) {
    const err = new Error(`Không tìm thấy profile "${cleanSlug}".`);
    err.statusCode = 404;
    throw err;
  }

  const opts = {
    includeMemory: options.includeMemory !== false,
    includeDrafts: Boolean(options.includeDrafts),
    includeSkills: options.includeSkills !== false,
    includeHarness: options.includeHarness !== false,
    includeRules: options.includeRules !== false,
    includePlugins: options.includePlugins !== false,
    includeDevices: Boolean(options.includeDevices),
    includeConversations: Boolean(options.includeConversations)
  };

  const [identity, memory, skills, harness, rules, plugins, devices] = await Promise.all([
    brainHub.getEffectiveIdentity(cleanSlug).catch(() => null),
    opts.includeMemory ? listProfileMemoryEntries(svcBundle, { includeDrafts: opts.includeDrafts }) : Promise.resolve([]),
    opts.includeSkills ? brainHub.listSkills(cleanSlug).catch(() => []) : Promise.resolve([]),
    opts.includeHarness ? brainHub.getHarness(cleanSlug).catch(() => null) : Promise.resolve(null),
    opts.includeRules ? brainHub.listRules(cleanSlug).catch(() => []) : Promise.resolve([]),
    opts.includePlugins ? brainHub.listPlugins(cleanSlug).catch(() => []) : Promise.resolve([]),
    opts.includeDevices ? brainHub.listDevices(cleanSlug).catch(() => []) : Promise.resolve([])
  ]);

  const sanitizedPlugins = (plugins || []).map(sanitizePluginForExport).filter(Boolean);
  const sanitizedDevices = (devices || []).map(sanitizeDeviceForExport).filter(Boolean);
  const conversations = opts.includeConversations ? exportProfileConversations(swarm, cleanSlug) : [];

  const bundle = {
    schema_version: PROFILE_BUNDLE_SCHEMA_VERSION,
    format: PROFILE_BUNDLE_FORMAT,
    exported_at: new Date().toISOString(),
    source_profile: pickSourceProfileFields(profile),
    user_identity: identity ? {
      username: identity.username || '',
      preferred_name: identity.preferred_name || '',
      salutation: identity.salutation || '',
      language: identity.language || 'vi',
      tone_notes: identity.tone_notes || ''
    } : null,
    memory: (memory || []).map((m) => ({
      namespace: m.namespace,
      key: m.key,
      title: m.title,
      content: m.content,
      tags: Array.isArray(m.tags) ? m.tags : [],
      confidence: m.confidence || 'verified',
      tier: m.tier || 'WARM',
      confidence_score: Number(m.confidence_score ?? 0.8),
      source_node: m.source_node || '',
      source_agent: m.source_agent || '',
      updated_at: m.updated_at || m.created_at || ''
    })),
    skills: (skills || []).map((s) => ({
      slug: s.slug,
      name: s.name,
      description: s.description || '',
      triggers: Array.isArray(s.triggers) ? s.triggers : [],
      content_md: s.content_md || '',
      source: s.source || 'tunlink',
      enabled: s.enabled !== false,
      version: Number(s.version) || 1
    })),
    harness: harness && typeof harness === 'object' ? {
      stack_label: harness.stack_label || '',
      role_split: harness.role_split || '',
      verification_gates: harness.verification_gates || '',
      sandbox_failover: harness.sandbox_failover || '',
      token_budget_policy: harness.token_budget_policy || '',
      test_command: harness.test_command || '',
      build_command: harness.build_command || '',
      lint_command: harness.lint_command || '',
      verify_checklist: harness.verify_checklist || '',
      protected_paths: Array.isArray(harness.protected_paths) ? [...harness.protected_paths] : [],
      enabled: harness.enabled !== false
    } : null,
    rules: (rules || []).map((r) => ({
      slug: r.slug,
      title: r.title,
      trigger: r.trigger || 'always_on',
      description: r.description || '',
      globs: Array.isArray(r.globs) ? [...r.globs] : [],
      content_md: r.content_md || '',
      priority: r.priority || 'high',
      enabled: r.enabled !== false
    })),
    plugins: sanitizedPlugins,
    devices: sanitizedDevices,
    conversations
  };

  // Hard security gate: refuse export if ANY plaintext secret leaked anywhere in bundle
  assertNoPlaintextSecret(JSON.stringify(bundle), 'profile_export_bundle');
  return bundle;
}

export function previewImportBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    const err = new Error('Bundle import không hợp lệ (phải là JSON object).');
    err.code = 'INVALID_IMPORT_BUNDLE';
    err.statusCode = 400;
    throw err;
  }
  if (Number(bundle.schema_version) !== PROFILE_BUNDLE_SCHEMA_VERSION) {
    const err = new Error(`Không hỗ trợ schema_version="${bundle.schema_version}" (cần ${PROFILE_BUNDLE_SCHEMA_VERSION}).`);
    err.code = 'UNSUPPORTED_BUNDLE_VERSION';
    err.statusCode = 400;
    throw err;
  }
  if (bundle.format !== PROFILE_BUNDLE_FORMAT) {
    const err = new Error(`Định dạng bundle không hợp lệ (cần "${PROFILE_BUNDLE_FORMAT}").`);
    err.code = 'INVALID_BUNDLE_FORMAT';
    err.statusCode = 400;
    throw err;
  }

  // Scan serialized bundle for accidental plaintext secrets
  assertNoPlaintextSecret(JSON.stringify(bundle), 'profile_import_bundle');

  const rules = Array.isArray(bundle.rules) ? bundle.rules : [];
  const harness = bundle.harness && typeof bundle.harness === 'object' ? bundle.harness : null;
  const hasHarnessData = Boolean(
    harness && (harness.stack_label || harness.test_command || harness.build_command || harness.verify_checklist || harness.role_split || (Array.isArray(harness.protected_paths) && harness.protected_paths.length > 0))
  );

  const externalRulesPreview = rules.map((r) => {
    const content = String(r.content_md || '');
    return {
      slug: r.slug || '',
      title: r.title || r.slug || '',
      trigger: r.trigger || 'always_on',
      bytes: Buffer.byteLength(content, 'utf8'),
      enabledInBundle: r.enabled !== false,
      preview: content.slice(0, 200)
    };
  });

  const warnings = [];
  if (externalRulesPreview.length > 0) {
    warnings.push(`Bundle chứa ${externalRulesPreview.length} Rule từ bên ngoài — mặc định sẽ tắt cho đến khi anh xác nhận bật.`);
  }
  if (hasHarnessData) {
    warnings.push('Bundle chứa cấu hình Harness — mặc định sẽ tắt cho đến khi anh xác nhận bật.');
  }
  const oversized = externalRulesPreview.filter((r) => r.bytes > 24000);
  if (oversized.length > 0) {
    warnings.push(`Có ${oversized.length} Rule vượt giới hạn 24KB của Antigravity.`);
  }

  return {
    ok: true,
    schema_version: bundle.schema_version,
    format: bundle.format,
    exported_at: bundle.exported_at || '',
    source_profile: bundle.source_profile || {},
    counts: {
      memory: Array.isArray(bundle.memory) ? bundle.memory.length : 0,
      skills: Array.isArray(bundle.skills) ? bundle.skills.length : 0,
      harness: hasHarnessData ? 1 : 0,
      rules: rules.length,
      plugins: Array.isArray(bundle.plugins) ? bundle.plugins.length : 0,
      devices: Array.isArray(bundle.devices) ? bundle.devices.length : 0,
      conversations: Array.isArray(bundle.conversations) ? bundle.conversations.length : 0
    },
    externalRulesPreview,
    externalHarnessPreview: hasHarnessData ? harness : null,
    warnings
  };
}

function shouldSkipExistingVerified(existingRec, incomingRec) {
  if (!existingRec) return false;
  const exConf = String(existingRec.confidence || '').toLowerCase();
  if (exConf !== 'verified') return false;
  const incConf = String(incomingRec?.confidence || '').toLowerCase();
  if (incConf !== 'verified') return true;
  const exTime = Date.parse(existingRec.updated_at || existingRec.created_at || 0) || 0;
  const incTime = Date.parse(incomingRec?.updated_at || incomingRec?.created_at || 0) || 0;
  if (exTime >= incTime) return true;
  return false;
}

function cloneConversationsIntoProfile(swarm, conversations, targetSlug) {
  if (!swarm || !Array.isArray(conversations) || conversations.length === 0) return 0;
  let count = 0;
  for (const c of conversations) {
    if (!c || typeof c !== 'object') continue;
    const newConv = swarm.createConversation({
      hostNodeId: c.hostNodeId || '',
      projectId: c.projectId || '',
      projectName: c.projectName || '',
      nodeName: c.nodeName || '',
      title: c.title || 'Hội thoại (import)',
      profileId: targetSlug,
      isSharedWithProject: false
    });
    if (Array.isArray(c.messages) && typeof swarm.appendChat === 'function') {
      for (const m of c.messages) {
        if (!m || !m.text) continue;
        swarm.appendChat({
          conversationId: newConv.id,
          role: m.role === 'assistant' ? 'assistant' : 'user',
          sender: m.sender || (m.role === 'assistant' ? 'AI' : 'Bạn'),
          text: m.text
        });
      }
    }
    count += 1;
  }
  return count;
}

export async function importProfileBundle(
  bundle,
  {
    mode = 'create',
    targetSlug = '',
    targetName = '',
    enableExternalRules = false,
    enableExternalHarness = false,
    includeDrafts = false,
    includeConversations = false,
    includeDevices = false,
    brainHub,
    profilesManager,
    swarm = null,
    nodeId = ''
  } = {}
) {
  previewImportBundle(bundle);
  const src = bundle.source_profile || {};
  const cleanMode = mode === 'merge' ? 'merge' : 'create';

  let resolvedSlug;
  if (cleanMode === 'merge') {
    resolvedSlug = normalizeProfileSlug(targetSlug || src.slug || '');
    if (!resolvedSlug || !profilesManager.getProfile(resolvedSlug, { includePrivateHashes: true })) {
      const err = new Error(`Không tìm thấy profile đích "${resolvedSlug}" để merge.`);
      err.code = 'MEMORY_PROFILE_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
  } else {
    resolvedSlug = generateUniqueSlug(targetSlug || src.slug || 'imported-profile', profilesManager);
    profilesManager.upsertProfile({
      slug: resolvedSlug,
      name: String(targetName || src.name || resolvedSlug).trim().slice(0, 80),
      description: String(src.description || '').trim(),
      storageMode: src.storageMode === 'isolated-db' ? 'isolated-db' : 'shared-db',
      defaultNamespace: src.defaultNamespace && src.defaultNamespace.startsWith('project/')
        ? `project/${resolvedSlug}`
        : (src.defaultNamespace || `project/${resolvedSlug}`),
      readNamespaces: ['shared/infra', `project/${resolvedSlug}`, `profile/${resolvedSlug}/`],
      workerWritePolicy: src.workerWritePolicy || 'strict',
      autoInject: src.autoInject !== false,
      maxTokens: Number(src.maxTokens) || 600,
      routingMode: src.routingMode || 'auto',
      enginePreference: src.enginePreference || 'auto',
      modelPreference: src.modelPreference || '',
      systemInstruction: src.systemInstruction || ''
    }, { nodeId });
  }

  const svcBundle = profilesManager.getServiceForProfile(resolvedSlug);
  const summary = {
    memory: 0,
    skippedNewerVerified: 0,
    skills: 0,
    harness: 0,
    rules: 0,
    plugins: 0,
    devices: 0,
    conversations: 0,
    rulesEnabled: Boolean(enableExternalRules),
    harnessEnabled: Boolean(enableExternalHarness)
  };

  if (bundle.user_identity && cleanMode === 'create') {
    await brainHub.saveIdentity(resolvedSlug, bundle.user_identity).catch(() => {});
  }

  // Memory
  for (const m of (Array.isArray(bundle.memory) ? bundle.memory : [])) {
    if (!m || !m.key || !m.content) continue;
    const conf = String(m.confidence || 'verified').toLowerCase();
    if (!includeDrafts && conf === 'draft') continue;
    const ns = String(m.namespace || '').startsWith('profile/')
      ? `profile/${resolvedSlug}/${m.namespace.split('/').slice(2).join('/') || 'notes'}`
      : (m.namespace || `project/${resolvedSlug}`);
    if (cleanMode === 'merge') {
      const ex = await svcBundle.store.get({ namespace: ns, key: m.key }).catch(() => null);
      if (shouldSkipExistingVerified(ex?.record, m)) {
        summary.skippedNewerVerified += 1;
        continue;
      }
    }
    await svcBundle.store.upsert({
      namespace: ns,
      key: m.key,
      title: m.title || m.key,
      content: m.content,
      tags: Array.isArray(m.tags) ? m.tags : [],
      source_node: m.source_node || nodeId || 'import',
      source_agent: m.source_agent || 'profile-import',
      confidence: conf === 'draft' ? 'draft' : (conf === 'inferred' ? 'inferred' : 'verified'),
      tier: m.tier || 'WARM',
      confidence_score: Number(m.confidence_score ?? 0.8)
    });
    summary.memory += 1;
  }

  // Skills
  for (const s of (Array.isArray(bundle.skills) ? bundle.skills : [])) {
    if (!s || !s.name || !s.content_md) continue;
    await brainHub.upsertSkill(resolvedSlug, { ...s, source: s.source || 'imported' });
    summary.skills += 1;
  }

  // Harness (explicit opt-in required to enable external harness)
  if (bundle.harness && typeof bundle.harness === 'object') {
    const h = bundle.harness;
    const hasData = Boolean(h.stack_label || h.test_command || h.build_command || h.verify_checklist || h.role_split || (Array.isArray(h.protected_paths) && h.protected_paths.length > 0));
    if (hasData) {
      await brainHub.upsertHarness(resolvedSlug, {
        ...h,
        enabled: Boolean(enableExternalHarness && h.enabled !== false)
      });
      summary.harness = 1;
    }
  }

  // Rules (explicit opt-in required to enable external rules)
  for (const r of (Array.isArray(bundle.rules) ? bundle.rules : [])) {
    if (!r || !r.content_md) continue;
    await brainHub.upsertRule(resolvedSlug, {
      ...r,
      enabled: Boolean(enableExternalRules && r.enabled !== false)
    });
    summary.rules += 1;
  }

  // Plugins (sanitized)
  for (const p of (Array.isArray(bundle.plugins) ? bundle.plugins : [])) {
    const clean = sanitizePluginForExport(p);
    if (!clean || !clean.name) continue;
    await brainHub.upsertPlugin(resolvedSlug, clean);
    summary.plugins += 1;
  }

  // Devices (opt-in, metadata + vault:// secret_ref only)
  if (includeDevices && Array.isArray(bundle.devices)) {
    for (const d of bundle.devices) {
      const clean = sanitizeDeviceForExport(d);
      if (!clean) continue;
      await brainHub.upsertDevice(resolvedSlug, clean);
      summary.devices += 1;
    }
  }

  // Conversations (opt-in)
  if (includeConversations && Array.isArray(bundle.conversations)) {
    summary.conversations = cloneConversationsIntoProfile(swarm, bundle.conversations, resolvedSlug);
  }

  return {
    ok: true,
    mode: cleanMode,
    profile: profilesManager.getProfile(resolvedSlug),
    summary
  };
}

export async function duplicateProfile({
  sourceSlug = 'default',
  targetSlug = '',
  targetName = '',
  components = {},
  brainHub,
  profilesManager,
  swarm = null,
  nodeId = ''
} = {}) {
  const cleanSrc = String(sourceSlug || 'default').trim().toLowerCase() || 'default';
  const srcProfile = profilesManager.getProfile(cleanSrc);
  if (!srcProfile) {
    const err = new Error(`Không tìm thấy profile nguồn "${cleanSrc}".`);
    err.code = 'MEMORY_PROFILE_NOT_FOUND';
    err.statusCode = 404;
    throw err;
  }

  const newSlug = generateUniqueSlug(targetSlug || `${cleanSrc}-copy`, profilesManager);
  const finalName = String(targetName || `${srcProfile.name || cleanSrc} (Bản sao)`).trim().slice(0, 80);

  const bundle = await exportProfileBundle({
    profileSlug: cleanSrc,
    options: {
      includeMemory: components.memory !== false,
      includeDrafts: Boolean(components.includeDrafts),
      includeSkills: components.skills !== false,
      includeHarness: components.harness !== false,
      includeRules: components.rules !== false,
      includePlugins: components.plugins !== false,
      includeDevices: Boolean(components.devices),
      includeConversations: Boolean(components.conversations)
    },
    brainHub,
    profilesManager,
    swarm
  });

  const imported = await importProfileBundle(bundle, {
    mode: 'create',
    targetSlug: newSlug,
    targetName: finalName,
    enableExternalRules: components.rules !== false,
    enableExternalHarness: components.harness !== false,
    includeDrafts: Boolean(components.includeDrafts),
    includeDevices: Boolean(components.devices),
    includeConversations: Boolean(components.conversations),
    brainHub,
    profilesManager,
    swarm,
    nodeId
  });

  return {
    ok: true,
    sourceSlug: cleanSrc,
    profile: imported.profile,
    counts: imported.summary
  };
}
