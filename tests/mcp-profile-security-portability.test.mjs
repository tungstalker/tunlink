import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { McpMemoryStore } from '../src/mcp-memory-store.mjs';
import { McpMemoryProfileManager } from '../src/mcp-memory-profiles.mjs';
import { BrainVault } from '../src/brain-vault.mjs';
import { BrainHubService } from '../src/brain-hub.mjs';
import {
  hashProfilePassword,
  verifyProfilePassword,
  ProfileSessionManager,
  isVerifiedNonProxiedHostLocal,
  authorizeProfileAccess,
  ensureHostLocalAdminToken
} from '../src/profile-auth.mjs';
import {
  PROFILE_BUNDLE_SCHEMA_VERSION,
  sanitizePluginForExport,
  sanitizeDeviceForExport,
  exportProfileBundle,
  duplicateProfile,
  previewImportBundle,
  importProfileBundle
} from '../src/profile-portability.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

function makeTmpDir(prefix = 'tunlink-prof-sec-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('profile/<slug>/* private namespace isolation vs project/* shared', async (t) => {
  const dir = makeTmpDir();
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'shared.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  t.after(async () => {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  profiles.upsertProfile({ slug: 'alpha', name: 'Alpha' });
  profiles.upsertProfile({ slug: 'beta', name: 'Beta' });

  const alpha = profiles.getServiceForProfile('alpha');
  const beta = profiles.getServiceForProfile('beta');
  const hostActor = { isAdmin: true, role: 'host', nodeId: 'n1', agentName: 'host', scopes: ['memory:admin', 'memory:write_shared'] };

  // Alpha writes to its private namespace and to shared project namespace
  await alpha.service.upsert({ namespace: 'profile/alpha/notes', key: 'secret-note', title: 'Alpha private', content: 'Only Alpha can read this', confidence: 'verified', profile: alpha.profile }, hostActor, { profile: alpha.profile });
  await alpha.service.upsert({ namespace: 'project/my-app', key: 'shared-doc', title: 'Shared doc', content: 'Visible across profiles', confidence: 'verified', profile: alpha.profile }, hostActor, { profile: alpha.profile });

  // Alpha sees its own private note
  const aSearch = await alpha.service.search({ query: '', include_drafts: true, limit: 20, profile: alpha.profile }, hostActor, { profile: alpha.profile });
  assert.ok(aSearch.items.some((r) => r.namespace === 'profile/alpha/notes' && r.key === 'secret-note'));

  // Beta CANNOT see Alpha's private note in search results
  const bSearch = await beta.service.search({ query: '', include_drafts: true, limit: 20, profile: beta.profile }, hostActor, { profile: beta.profile });
  assert.ok(!bSearch.items.some((r) => r.namespace === 'profile/alpha/notes'));

  // Beta explicitly requesting profile/alpha/notes is DENIED with 403
  await assert.rejects(
    () => beta.service.search({ query: '', namespaces: ['profile/alpha/notes'], profile: beta.profile }, hostActor, { profile: beta.profile }),
    (err) => err.statusCode === 403 && err.code === 'MEMORY_ACL_DENIED'
  );
  await assert.rejects(
    () => beta.service.upsert({ namespace: 'profile/alpha/notes', key: 'intrusion', content: 'nope', profile: beta.profile }, hostActor, { profile: beta.profile }),
    (err) => err.statusCode === 403 && err.code === 'MEMORY_ACL_DENIED'
  );
});

test('scrypt password lock, session idle timeout, manual lock & strict Host-local bypass', async (t) => {
  const dir = makeTmpDir();
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'shared.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const hostLocalAdminToken = ensureHostLocalAdminToken(dir);
  t.after(async () => {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // scrypt hash & verify
  const h = hashProfilePassword('super-secret-123');
  assert.ok(h.startsWith('scrypt:v1:'));
  assert.equal(verifyProfilePassword('super-secret-123', h), true);
  assert.equal(verifyProfilePassword('wrong-password', h), false);

  profiles.upsertProfile({ slug: 'vaulted', name: 'Vaulted' });
  assert.equal(profiles.getProfile('vaulted').isLocked, false);

  // Set password -> public API hides password_hash and exposes isLocked: true
  const lockedPub = profiles.setProfilePassword('vaulted', 'pass-2026');
  assert.equal(lockedPub.isLocked, true);
  assert.equal('password_hash' in lockedPub, false);
  const rawProfile = profiles.getProfile('vaulted', { includePrivateHashes: true });
  assert.ok(rawProfile.password_hash);

  // Generic upsert CANNOT clear password_hash
  profiles.upsertProfile({ slug: 'vaulted', name: 'Vaulted Updated', password_hash: null });
  assert.equal(profiles.getProfile('vaulted').isLocked, true);

  // Session idle timeout & manual lock
  const mgr = new ProfileSessionManager({ idleTimeoutMs: 1000 });
  const t0 = 1000000;
  const sess = mgr.createSession('vaulted', { now: t0 });
  assert.equal(mgr.validateSession('vaulted', sess.token, { now: t0 + 500 }), true);
  assert.equal(mgr.validateSession('vaulted', sess.token, { now: t0 + 2000 }), false); // expired after idle

  const sess2 = mgr.createSession('vaulted', { now: t0 });
  assert.equal(mgr.lockProfile('vaulted'), 1);
  assert.equal(mgr.validateSession('vaulted', sess2.token, { now: t0 + 10 }), false);

  // authorizeProfileAccess blocks without token -> 401 PROFILE_LOCKED
  const unauthReq = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
  const denied = authorizeProfileAccess({ req: unauthReq, profile: rawProfile, sessionMgr: mgr, allowHostLocalBypass: true, isThisHost: true, hostLocalAdminToken });
  assert.equal(denied.ok, false);
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.code, 'PROFILE_LOCKED');

  // Strict Host-local bypass: allowed ONLY on non-proxied loopback + valid host token
  const validHostReq = { headers: { 'x-tunlink-owner-token': hostLocalAdminToken }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(isVerifiedNonProxiedHostLocal(validHostReq, { isThisHost: true, hostLocalAdminToken }).ok, true);
  assert.equal(authorizeProfileAccess({ req: validHostReq, profile: rawProfile, sessionMgr: mgr, allowHostLocalBypass: true, isThisHost: true, hostLocalAdminToken }).ok, true);

  // Cloudflare-proxied request MUST NEVER bypass even from 127.0.0.1 with valid token
  const cfReq = { headers: { 'x-tunlink-owner-token': hostLocalAdminToken, 'cf-connecting-ip': '203.0.113.10' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(isVerifiedNonProxiedHostLocal(cfReq, { isThisHost: true, hostLocalAdminToken }).ok, false);
  assert.equal(authorizeProfileAccess({ req: cfReq, profile: rawProfile, sessionMgr: mgr, allowHostLocalBypass: true, isThisHost: true, hostLocalAdminToken }).ok, false);

  // X-Forwarded-For MUST NEVER bypass
  const xffReq = { headers: { 'x-tunlink-owner-token': hostLocalAdminToken, 'x-forwarded-for': '198.51.100.5' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(isVerifiedNonProxiedHostLocal(xffReq, { isThisHost: true, hostLocalAdminToken }).ok, false);

  // Peer route (isThisHost: false) MUST NEVER bypass
  assert.equal(isVerifiedNonProxiedHostLocal(validHostReq, { isThisHost: false, hostLocalAdminToken }).ok, false);

  // MCP bound API key unlocks profile cleanly
  const mcpOk = authorizeProfileAccess({ req: unauthReq, profile: rawProfile, sessionMgr: mgr, mcpActor: { keyProfile: 'vaulted' }, allowHostLocalBypass: false });
  assert.equal(mcpOk.ok, true);
  assert.equal(mcpOk.via, 'mcp-token');
});

test('per-profile conversations + shared projects + legacy backfill', async (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Seed a legacy conversation without profile_id
  fs.writeFileSync(path.join(dir, 'chat.conversations.json'), JSON.stringify([
    { id: 'conv-legacy', title: 'Legacy thread', workspaceKey: 'node1:my-app', hostNodeId: 'node1', projectId: 'my-app', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
  ]), 'utf8');

  const swarm = new SwarmOrchestrator({ dataDir: dir, getLinkedNodes: async () => [], getConfig: () => ({ nodeId: 'node1' }) });
  const legacy = swarm.conversations.find((c) => c.id === 'conv-legacy');
  assert.equal(legacy.profile_id, 'default');
  assert.equal(legacy.is_shared_with_project, false);

  const cAlpha = swarm.createConversation({ hostNodeId: 'node1', projectId: 'my-app', title: 'Alpha Thread', profileId: 'alpha' });
  const cBeta = swarm.createConversation({ hostNodeId: 'node1', projectId: 'my-app', title: 'Beta Thread', profileId: 'beta' });
  const cShared = swarm.createConversation({ hostNodeId: 'node1', projectId: 'my-app', title: 'Shared Thread', profileId: 'alpha', isSharedWithProject: true });

  const alphaList = swarm.getConversations({ workspaceKey: 'node1:my-app', profileId: 'alpha' }).map((c) => c.id);
  assert.ok(alphaList.includes(cAlpha.id));
  assert.ok(alphaList.includes(cShared.id));
  assert.ok(!alphaList.includes(cBeta.id));

  const betaList = swarm.getConversations({ workspaceKey: 'node1:my-app', profileId: 'beta' }).map((c) => c.id);
  assert.ok(betaList.includes(cBeta.id));
  assert.ok(betaList.includes(cShared.id));
  assert.ok(!betaList.includes(cAlpha.id));

  // Locked profile conversations excluded unless shared
  const publicList = swarm.getConversations({ lockedProfiles: new Set(['alpha']) }).map((c) => c.id);
  assert.ok(!publicList.includes(cAlpha.id));
  assert.ok(publicList.includes(cShared.id));
});

test('export .tunlink-profile.json strips secrets/password_hash, duplicate & import preview/merge', async (t) => {
  const dir = makeTmpDir();
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'shared.sqlite') });
  const vault = new BrainVault({ dataDir: dir });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const brainHub = new BrainHubService({ profilesManager: profiles, vault });
  t.after(async () => {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  profiles.upsertProfile({ slug: 'src', name: 'Source Profile' });
  profiles.setProfilePassword('src', 'lock-pass-99');
  const srcBundle = profiles.getServiceForProfile('src');

  // Seed memory (verified + draft), skill, rule, harness, plugin, device with vaulted password
  await srcBundle.store.upsert({ namespace: 'project/src', key: 'verified-fact', title: 'Verified', content: 'Project runs on port 48788', confidence: 'verified', tier: 'HOT' });
  await srcBundle.store.upsert({ namespace: 'project/src', key: 'draft-fact', title: 'Draft', content: 'Unconfirmed draft note', confidence: 'draft', tier: 'WARM' });
  await brainHub.upsertSkill('src', { slug: 'demo-skill', name: 'Demo Skill', description: 'Helper', triggers: ['demo'], content_md: 'Run tests first.' });
  await brainHub.upsertRule('src', { slug: 'demo-rule', title: 'Demo Rule', trigger: 'always_on', content_md: 'Keep responses concise.' });
  await brainHub.upsertHarness('src', { stack_label: 'Node.js ESM', test_command: 'node --test', enabled: true });
  await brainHub.upsertPlugin('src', { slug: 'ext-mcp', name: 'External MCP', source: 'external', endpoint_or_cmd: 'https://example.com/mcp?token=topsecret123' });
  const devRes = await brainHub.upsertDevice('src', { device_id: 'lab-vm', hostname: 'lab-vm', lan_ip: '192.168.1.100', ssh_user: 'admin', raw_password: 'VerySecretSshPassword!', status: 'verified' });
  assert.ok(devRes.item.secret_ref.startsWith('vault://'));

  // Plugin & Device sanitizers directly
  const cleanedPlug = sanitizePluginForExport({ name: 'P', headers: { Authorization: 'Bearer abc' }, apiKey: 'sk-tl-1234567890abcdef', endpoint_or_cmd: 'https://example.com/api?api_key=secret999' });
  assert.equal('headers' in cleanedPlug, false);
  assert.equal('apiKey' in cleanedPlug, false);
  assert.ok(cleanedPlug.endpoint_or_cmd.includes('[REDACTED]'));

  const cleanedDev = sanitizeDeviceForExport({ device_id: 'd1', lan_ip: '192.168.1.100', secret_ref: 'vault://ssh/d1', password: 'leak!' });
  assert.equal('password' in cleanedDev, false);
  assert.equal(cleanedDev.secret_ref, 'vault://ssh/d1');

  // Export bundle (default: drafts OFF, devices ON to check secret_ref safety)
  const exported = await exportProfileBundle({
    profileSlug: 'src',
    options: { includeDevices: true },
    brainHub,
    profilesManager: profiles
  });
  const json = JSON.stringify(exported);
  assert.equal(exported.schema_version, PROFILE_BUNDLE_SCHEMA_VERSION);
  assert.ok(!json.includes('password_hash'));
  assert.ok(!json.includes('VerySecretSshPassword!'));
  assert.ok(!json.includes('topsecret123'));
  assert.equal(exported.memory.some((m) => m.key === 'draft-fact'), false);
  assert.equal(exported.memory.some((m) => m.key === 'verified-fact'), true);
  assert.equal(exported.devices[0].secret_ref, 'vault://ssh/lab-vm');

  // Preview validates and warns about external Rules & Harness
  const pv = previewImportBundle(exported);
  assert.equal(pv.ok, true);
  assert.equal(pv.externalRulesPreview.length, 1);
  assert.ok(pv.externalHarnessPreview);
  assert.ok(pv.warnings.length >= 2);

  // Import CREATE keeps external Rules & Harness disabled by default
  const imp = await importProfileBundle(exported, {
    mode: 'create',
    targetSlug: 'dst',
    enableExternalRules: false,
    enableExternalHarness: false,
    brainHub,
    profilesManager: profiles
  });
  assert.equal(imp.profile.isLocked, false);
  const dstRules = await brainHub.listRules('dst');
  assert.equal(dstRules[0].enabled, false);
  const dstHarness = await brainHub.getHarness('dst');
  assert.equal(dstHarness.enabled, false);

  // Import MERGE never overwrites a newer verified entry
  const dstStore = profiles.getServiceForProfile('dst').store;
  await dstStore.upsert({ namespace: 'project/dst', key: 'verified-fact', title: 'Newer Verified', content: 'Newer local fact', confidence: 'verified', tier: 'HOT' });
  const mergeRes = await importProfileBundle(
    { ...exported, memory: [{ namespace: 'project/dst', key: 'verified-fact', title: 'Old Fact', content: 'Old fact', confidence: 'verified', updated_at: '2020-01-01T00:00:00Z' }] },
    { mode: 'merge', targetSlug: 'dst', brainHub, profilesManager: profiles }
  );
  assert.equal(mergeRes.summary.skippedNewerVerified, 1);
  const kept = await dstStore.get({ namespace: 'project/dst', key: 'verified-fact' });
  assert.equal(kept.record.content, 'Newer local fact');

  // Duplicate creates unlocked auto-suffixed clones
  const dup1 = await duplicateProfile({ sourceSlug: 'src', brainHub, profilesManager: profiles });
  const dup2 = await duplicateProfile({ sourceSlug: 'src', brainHub, profilesManager: profiles });
  assert.equal(dup1.profile.slug, 'src-copy');
  assert.equal(dup1.profile.isLocked, false);
  assert.equal(dup2.profile.slug, 'src-copy-2');
});
