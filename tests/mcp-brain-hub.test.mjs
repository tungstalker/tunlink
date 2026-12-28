import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { McpMemoryStore } from '../src/mcp-memory-store.mjs';
import { McpMemoryProfileManager } from '../src/mcp-memory-profiles.mjs';
import { BrainVault } from '../src/brain-vault.mjs';
import {
  interceptAndVaultSecrets,
  assertNoPlaintextSecret,
  resolveDeviceRuntimeSecrets
} from '../src/brain-secret-interceptor.mjs';
import { BrainHubService } from '../src/brain-hub.mjs';
import { runPostTurnReflection, runDreamingConsolidation } from '../src/brain-evolver.mjs';
import {
  validateRuleMarkdown,
  formatRuleMarkdown,
  syncToAntigravity,
  getAntigravitySyncStatus,
  MAX_RULE_BYTES
} from '../src/antigravity-sync.mjs';
import { estimateMemoryTokens } from '../src/mcp-memory-service.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('1. User Identity HOT header separates Profile name vs salutation (<80 tokens)', async () => {
  const dir = makeTempDir('tunlink-brain-id-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const vault = new BrainVault({ dataDir: dir });
  const hub = new BrainHubService({ profilesManager: profiles, vault });
  try {
    profiles.upsertProfile({ slug: 'tungstalker', name: 'TungStalker' });
    await hub.saveIdentity('__global__', {
      username: 'TungStalker',
      preferred_name: 'Tùng',
      salutation: 'anh Tùng',
      language: 'vi',
      tone_notes: 'Ngắn gọn.'
    });
    const header = await hub.buildIdentityHotHeader('tungstalker', profiles.getProfile('tungstalker'));
    assert.ok(header.includes('anh Tùng'));
    assert.ok(header.includes('TungStalker'));
    assert.ok(header.includes('KHÔNG gọi theo tên profile'));
    assert.ok(estimateMemoryTokens(header) <= 80, `Expected <=80 tokens, got ${estimateMemoryTokens(header)}`);
  } finally {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2. Secret interceptor + AES-256-GCM BrainVault store opaque handles & redact plaintext secrets', async () => {
  const dir = makeTempDir('tunlink-brain-vault-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const vault = new BrainVault({ dataDir: dir });
  const hub = new BrainHubService({ profilesManager: profiles, vault });
  try {
    const rawMsg = 'ssh tun@192.168.1.50 Ubuntu 24.04 mật khẩu: SuperSecretPass123!';
    const scan = interceptAndVaultSecrets(rawMsg, { vault });
    assert.equal(scan.redactedCount, 1);
    assert.equal(scan.sanitizedText.includes('SuperSecretPass123!'), false);
    assert.ok(scan.storedRefs[0].startsWith('vault://ssh/'));
    assert.equal(scan.extractedDevices.length, 1);
    assert.equal(scan.extractedDevices[0].lan_ip, '192.168.1.50');
    assert.equal(scan.extractedDevices[0].ssh_user, 'tun');

    // Vault file on disk must NOT contain plaintext secret
    const vaultRaw = fs.readFileSync(vault.vaultPath, 'utf8');
    assert.equal(vaultRaw.includes('SuperSecretPass123!'), false);

    // Device record in SQLite stores ONLY secret_ref handle
    const savedDev = await hub.upsertDevice('default', {
      ...scan.extractedDevices[0],
      status: 'verified'
    });
    assert.ok(savedDev.item.secret_ref.startsWith('vault://ssh/'));
    assert.equal(JSON.stringify(savedDev.item).includes('SuperSecretPass123!'), false);

    // Runtime resolver retrieves plaintext strictly for backend executor
    const resolved = resolveDeviceRuntimeSecrets(savedDev.item, { vault });
    assert.equal(resolved.hasSecret, true);
    assert.equal(resolved.password, 'SuperSecretPass123!');

    // assertNoPlaintextSecret blocks raw passwords & keys
    assert.throws(() => assertNoPlaintextSecret('password=MyRawPassword99'), (e) => e.code === 'MEMORY_SECRET_BLOCKED');
  } finally {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3. Non-destructive migration of profile_*_pack_manifest into 6 structured tables & COLD archive', async () => {
  const dir = makeTempDir('tunlink-brain-mig-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const vault = new BrainVault({ dataDir: dir });
  const hub = new BrainHubService({ profilesManager: profiles, vault });
  try {
    profiles.upsertProfile({
      slug: 'demo',
      name: 'Demo',
      harness: { stackLabel: 'Node ESM', testCommand: 'node --test', verifyChecklist: 'Always test.' },
      skills: [{ id: 'sk-debug', name: 'Debug Skill', description: 'Find root cause', triggerKeywords: ['bug'], content: 'Step 1: reproduce.' }],
      rules: [{ id: 'rl-safe', name: 'No Secrets', priority: 'always', content: 'Never leak secrets.' }],
      plugins: [{ id: 'pl-mem', name: 'MCP Memory', source: 'tunlink', description: 'SQLite FTS5', capabilities: ['search'] }]
    });
    await sharedStore.upsert({
      namespace: 'project/demo',
      key: 'profile_demo_pack_manifest',
      title: 'Pack Manifest',
      content: 'Original flat manifest content kept safely.',
      confidence: 'verified',
      tier: 'WARM'
    });

    const mig = await hub.migrateProfilePackToTables('demo');
    assert.equal(mig.migrated.harness, 1);
    assert.equal(mig.migrated.skills, 1);
    assert.equal(mig.migrated.rules, 1);
    assert.equal(mig.migrated.plugins, 1);
    assert.equal(mig.migrated.archivedManifests, 1);

    const counts = await hub.getCounts('demo');
    assert.equal(counts.harness, 1);
    assert.equal(counts.skills, 1);
    assert.equal(counts.rules, 1);
    assert.equal(counts.plugins, 1);

    // Manifest is preserved in DB as archived + COLD (never deleted)
    const arch = await sharedStore.get({ namespace: 'project/demo', key: 'profile_demo_pack_manifest' });
    assert.ok(arch.record);
    assert.equal(arch.record.archived, true);
    assert.equal(arch.record.tier, 'COLD');
  } finally {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4. Hermes Post-Turn Reflector auto-captures draft lesson/device & gates Rule candidates + Dreaming consolidation', async () => {
  const dir = makeTempDir('tunlink-brain-evo-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const vault = new BrainVault({ dataDir: dir });
  const hub = new BrainHubService({ profilesManager: profiles, vault });
  try {
    const refl = await runPostTurnReflection({
      userText: 'Từ giờ luôn chạy test trước khi push nhé. Kết nối ssh dev@10.0.0.15 mật khẩu: HiddenPw9876',
      assistantText: 'Nguyên nhân gốc: thiếu kiểm tra null khi khởi tạo session nên bị crash 500.',
      profileSlug: 'default',
      turnId: 'turn-42',
      brainHub: hub,
      vault
    });
    assert.ok(refl.autoCaptured.some((x) => x.kind === 'device'));
    assert.ok(refl.autoCaptured.some((x) => x.kind === 'memory'));
    assert.equal(refl.stagedCandidates.length, 1);
    assert.equal(refl.redactedSecrets, 1);

    // Active rules must NOT be mutated before approval
    assert.equal((await hub.listRules('default')).length, 0);
    const pending = await hub.listCandidates('default', 'pending');
    assert.equal(pending.length, 1);

    // Approve candidate -> becomes active rule
    await hub.resolveCandidate('default', pending[0].id, 'approved');
    assert.equal((await hub.listRules('default')).length, 1);

    // Dreaming merges duplicate titles cleanly
    await sharedStore.upsert({ namespace: 'shared/test', key: 'dup1', title: 'Same Title', content: 'v1', confidence: 'verified', tier: 'WARM' });
    await sharedStore.upsert({ namespace: 'shared/test', key: 'dup2', title: 'Same Title', content: 'v2', confidence: 'verified', tier: 'WARM' });
    const dream = await runDreamingConsolidation({ profileSlug: 'default', brainHub: hub });
    assert.equal(dream.merged_duplicates, 1);
  } finally {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5. Antigravity Sync writes Streamable HTTP serverUrl, SKILL.md, valid snake_case trigger rules (<24KB) & detects conflicts', async () => {
  const dir = makeTempDir('tunlink-brain-agy-');
  const globalDir = path.join(dir, 'gemini-global');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'mcp-memory.sqlite') });
  const profiles = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  const vault = new BrainVault({ dataDir: dir });
  const hub = new BrainHubService({ profilesManager: profiles, vault });
  try {
    profiles.upsertProfile({ slug: 'syncprof', name: 'Sync Prof' });
    await hub.upsertSkill('syncprof', { slug: 'my-debug', name: 'My Debug', description: 'Debug guide', content_md: 'Find root cause.' });
    await hub.upsertRule('syncprof', { slug: 'always-safe', title: 'Always Safe', trigger: 'always_on', content_md: 'Never leak secrets.' });
    await hub.upsertRule('syncprof', { slug: 'glob-rule', title: 'JS Glob', trigger: 'glob', globs: ['src/**/*.mjs'], content_md: 'Use ESM imports.' });
    await hub.upsertHarness('syncprof', { stack_label: 'Node ESM', test_command: 'node --test', enabled: true });

    // Oversized rule validation fails cleanly
    const huge = formatRuleMarkdown({ slug: 'big', trigger: 'always_on', content_md: 'a'.repeat(MAX_RULE_BYTES + 100) });
    assert.equal(validateRuleMarkdown(huge, { fallbackLabel: 'big' }).ok, false);

    // Invalid trigger rejected
    assert.equal(validateRuleMarkdown('---\ntrigger: alwaysOn\n---\nHello', { fallbackLabel: 'bad' }).ok, false);

    const rep = await syncToAntigravity({
      profileSlug: 'syncprof',
      brainHub: hub,
      baseUrl: 'http://127.0.0.1:48788',
      globalDir
    });
    assert.equal(rep.ok, true);
    assert.ok(rep.exportedSkills.includes('my-debug'));
    assert.ok(rep.exportedRules.some((r) => r.slug === 'always-safe' && r.trigger === 'always_on'));
    assert.ok(rep.exportedRules.some((r) => r.slug === 'glob-rule' && r.trigger === 'glob'));
    assert.ok(rep.exportedRules.some((r) => r.slug === 'tunlink-harness' && r.trigger === 'model_decision'));

    // Check mcp_config.json uses Streamable HTTP serverUrl & NO plaintext secret
    const mcpCfg = JSON.parse(fs.readFileSync(path.join(globalDir, 'mcp_config.json'), 'utf8'));
    const entry = mcpCfg.mcpServers['tunlink-memory-syncprof'];
    assert.equal(entry.serverUrl, 'http://127.0.0.1:48788/mcp/memory?profile=syncprof');
    assert.equal(entry.headers.Authorization, 'Bearer ${TUNLINK_API_KEY}');

    // Check rules pass validator
    for (const r of rep.exportedRules) {
      const md = fs.readFileSync(path.join(globalDir, 'rules', `${r.slug}.md`), 'utf8');
      assert.equal(validateRuleMarkdown(md, { fallbackLabel: r.slug }).ok, true);
    }

    // Status is in_sync right after export
    const st1 = await getAntigravitySyncStatus({ profileSlug: 'syncprof', brainHub: hub, baseUrl: 'http://127.0.0.1:48788', globalDir });
    assert.equal(st1.status, 'in_sync');

    // Editing both sides triggers conflict detection
    await hub.upsertSkill('syncprof', { slug: 'my-debug', name: 'My Debug', description: 'Debug guide', content_md: 'Remote edit.' });
    fs.writeFileSync(path.join(globalDir, 'skills', 'my-debug', 'SKILL.md'), '---\nname: my-debug\ndescription: "Debug guide"\n---\n\nLocal edit.\n');
    const st2 = await getAntigravitySyncStatus({ profileSlug: 'syncprof', brainHub: hub, baseUrl: 'http://127.0.0.1:48788', globalDir });
    assert.equal(st2.status, 'conflict');
    assert.ok(st2.conflictFiles.includes('skills/my-debug/SKILL.md'));
  } finally {
    await profiles.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
