import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { estimateMemoryTokens } from './mcp-memory-service.mjs';
import { assertNoPlaintextSecret } from './brain-secret-interceptor.mjs';
import { normalizeProfileSlug } from './mcp-memory-profiles.mjs';

export const MAX_RULE_BYTES = 24_000;
export const MAX_ALWAYS_ON_TOKENS = 20_000;
export const VALID_ANTIGRAVITY_TRIGGERS = Object.freeze(['always_on', 'model_decision', 'glob', 'manual']);

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16);
}

function yamlStr(val) {
  const s = String(val || '').replace(/\r?\n/g, ' ').trim();
  return JSON.stringify(s);
}

/**
 * Validate Antigravity rule markdown:
 * - Must begin with YAML frontmatter containing snake_case `trigger:`
 * - `model_decision` requires `description:`
 * - `glob` requires `globs:`
 * - File must stay strictly under 24,000 bytes
 * - Must contain zero plaintext secrets
 */
export function validateRuleMarkdown(markdown, { fallbackLabel = 'rule' } = {}) {
  const text = String(markdown || '');
  const errors = [];
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_RULE_BYTES) {
    errors.push(`Rule "${fallbackLabel}" exceeds 24,000 bytes (${bytes} bytes).`);
  }
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!fmMatch) {
    errors.push(`Rule "${fallbackLabel}" missing YAML frontmatter.`);
    return { ok: false, errors, bytes, trigger: '', tokens: estimateMemoryTokens(text) };
  }
  const fm = fmMatch[1];
  const trigM = /^trigger:\s*([a-z_]+)\s*$/m.exec(fm);
  const trigger = trigM ? trigM[1] : '';
  if (!VALID_ANTIGRAVITY_TRIGGERS.includes(trigger)) {
    errors.push(`Rule "${fallbackLabel}" has invalid snake_case trigger "${trigger}". Expected one of: ${VALID_ANTIGRAVITY_TRIGGERS.join(', ')}.`);
  }
  if (trigger === 'model_decision' && !/^description:\s*.+$/m.test(fm)) {
    errors.push(`Rule "${fallbackLabel}" with trigger "model_decision" requires description.`);
  }
  if (trigger === 'glob' && !/^globs:\s*.+$/m.test(fm)) {
    errors.push(`Rule "${fallbackLabel}" with trigger "glob" requires globs.`);
  }
  try {
    assertNoPlaintextSecret(text, `rule "${fallbackLabel}"`);
  } catch (err) {
    errors.push(err.message);
  }
  return {
    ok: errors.length === 0,
    errors,
    bytes,
    trigger,
    tokens: estimateMemoryTokens(text)
  };
}

export function formatRuleMarkdown(rule) {
  const trigger = VALID_ANTIGRAVITY_TRIGGERS.includes(String(rule.trigger || '').toLowerCase())
    ? String(rule.trigger).toLowerCase()
    : 'always_on';
  const fmLines = [`---`, `trigger: ${trigger}`];
  if (trigger === 'model_decision') {
    fmLines.push(`description: ${yamlStr(rule.description || rule.title || rule.slug)}`);
  } else if (rule.description) {
    fmLines.push(`description: ${yamlStr(rule.description)}`);
  }
  if (trigger === 'glob') {
    const globs = Array.isArray(rule.globs) && rule.globs.length ? rule.globs : ['**/*'];
    fmLines.push(`globs: ${yamlStr(globs.join(', '))}`);
  }
  fmLines.push(`---`, '');
  return `${fmLines.join('\n')}${String(rule.content_md || rule.content || '').trim()}\n`;
}

export function formatSkillMarkdown(skill) {
  const slug = normalizeProfileSlug(skill.slug || skill.name) || 'skill';
  const desc = String(skill.description || skill.name || slug).trim();
  const body = String(skill.content_md || skill.content || '').trim();
  return `---\nname: ${slug}\ndescription: ${yamlStr(desc)}\n---\n\n${body}\n`;
}

function parseSimpleFrontmatter(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(raw || ''));
  if (!m) return { meta: {}, body: String(raw || '').trim() };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      try { val = JSON.parse(val); } catch { val = val.slice(1, -1); }
    }
    meta[kv[1]] = val;
  }
  return { meta, body: m[2].trim() };
}

function loadSyncState(statePath) {
  try {
    if (fs.existsSync(statePath)) {
      return JSON.parse(fs.readFileSync(statePath, 'utf8') || '{}');
    }
  } catch {}
  return { lastSyncedAt: '', skills: {}, rules: {}, mcpHash: '' };
}

function saveSyncState(statePath, state) {
  atomicWriteFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
}

function mergeStreamableMcpConfig(configPath, { serverKey, endpoint }) {
  let obj = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8').trim();
    if (raw) {
      try { obj = JSON.parse(raw); } catch { obj = {}; }
    }
  }
  if (!obj || typeof obj !== 'object') obj = {};
  if (!obj.mcpServers || typeof obj.mcpServers !== 'object') obj.mcpServers = {};
  obj.mcpServers[serverKey] = {
    serverUrl: endpoint,
    headers: {
      Authorization: 'Bearer ${TUNLINK_API_KEY}'
    }
  };
  const json = JSON.stringify(obj, null, 2) + '\n';
  assertNoPlaintextSecret(json, 'mcp_config.json');
  return json;
}

export async function getAntigravitySyncStatus({
  profileSlug = 'default',
  brainHub,
  baseUrl = 'http://127.0.0.1:48788',
  globalDir = path.join(os.homedir(), '.gemini', 'config'),
  workspaceDir = '',
  syncStatePath = ''
} = {}) {
  const clean = String(profileSlug || 'default').trim().toLowerCase() || 'default';
  const statePath = syncStatePath || path.join(brainHub.profilesManager.dataDir, 'antigravity-sync-state.json');
  const st = loadSyncState(statePath);
  const [skills, rules, harness] = await Promise.all([
    brainHub.listSkills(clean),
    brainHub.listRules(clean),
    brainHub.getHarness(clean)
  ]);

  let pendingCount = 0;
  const conflictFiles = [];
  let alwaysOnTokens = 0;

  for (const s of skills.filter((x) => x.enabled !== false)) {
    const md = formatSkillMarkdown(s);
    const curHash = sha256(md);
    const skillFile = path.join(globalDir, 'skills', s.slug, 'SKILL.md');
    const diskExists = fs.existsSync(skillFile);
    const diskHash = diskExists ? sha256(fs.readFileSync(skillFile, 'utf8')) : '';
    const lastHash = st.skills?.[s.slug] || '';
    if (!diskExists || diskHash !== curHash) {
      if (lastHash && diskExists && diskHash !== lastHash && curHash !== lastHash) {
        conflictFiles.push(`skills/${s.slug}/SKILL.md`);
      } else {
        pendingCount += 1;
      }
    }
  }

  const ruleEntries = buildExportedRules(rules, harness);
  for (const r of ruleEntries) {
    const md = formatRuleMarkdown(r);
    const curHash = sha256(md);
    if (r.trigger === 'always_on') alwaysOnTokens += estimateMemoryTokens(md);
    const ruleFile = path.join(globalDir, 'rules', `${r.slug}.md`);
    if (!fs.existsSync(ruleFile) || sha256(fs.readFileSync(ruleFile, 'utf8')) !== curHash) {
      pendingCount += 1;
    }
  }

  const serverKey = clean !== 'default' ? `tunlink-memory-${clean}` : 'tunlink-memory';
  const endpoint = `${String(baseUrl || 'http://127.0.0.1:48788').replace(/\/+$/, '')}/mcp/memory${clean !== 'default' ? `?profile=${encodeURIComponent(clean)}` : ''}`;
  const mcpPath = path.join(globalDir, 'mcp_config.json');
  const desiredMcp = mergeStreamableMcpConfig(mcpPath, { serverKey, endpoint });
  if (!fs.existsSync(mcpPath) || sha256(fs.readFileSync(mcpPath, 'utf8')) !== sha256(desiredMcp)) {
    pendingCount += 1;
  }

  const status = conflictFiles.length > 0 ? 'conflict' : (pendingCount > 0 ? 'pending_changes' : 'in_sync');
  return {
    status,
    pendingCount,
    conflictFiles,
    alwaysOnTokens,
    maxAlwaysOnTokens: MAX_ALWAYS_ON_TOKENS,
    lastSyncedAt: st.lastSyncedAt || '',
    globalDir,
    workspaceDir: workspaceDir || ''
  };
}

function buildExportedRules(rules = [], harness = null) {
  const out = rules
    .filter((r) => r && r.enabled !== false && r.content_md)
    .map((r) => ({
      slug: normalizeProfileSlug(r.slug || r.title) || 'rule',
      title: r.title,
      trigger: r.trigger || 'always_on',
      description: r.description || r.title,
      globs: r.globs || [],
      content_md: r.content_md,
      priority: r.priority || 'high'
    }));

  if (harness && harness.enabled !== false && (harness.stack_label || harness.test_command || harness.verify_checklist)) {
    const lines = [
      `# Execution Harness${harness.stack_label ? ` — ${harness.stack_label}` : ''}`,
      harness.role_split ? `\n## Role Split\n${harness.role_split}` : '',
      harness.test_command ? `\n## Commands\n- Test: \`${harness.test_command}\`${harness.build_command ? `\n- Check/Build: \`${harness.build_command}\`` : ''}` : '',
      harness.verify_checklist ? `\n## Verification Checklist\n${harness.verify_checklist}` : '',
      harness.sandbox_failover ? `\n## Sandbox & Failover\n${harness.sandbox_failover}` : '',
      harness.token_budget_policy ? `\n## Token Budget Policy\n${harness.token_budget_policy}` : '',
      Array.isArray(harness.protected_paths) && harness.protected_paths.length
        ? `\n## Protected Paths\n${harness.protected_paths.map((p) => `- \`${p}\``).join('\n')}`
        : ''
    ].filter(Boolean).join('\n');
    out.push({
      slug: 'tunlink-harness',
      title: 'TunLink Execution Harness',
      trigger: 'model_decision',
      description: 'Execution harness, verification gates, protected paths & token budget policy synced from TunLink Host.',
      globs: [],
      content_md: lines
    });
  }
  return out;
}

/**
 * Bi-directional Antigravity Sync Adapter (TunLink Host = Single Source of Truth).
 */
export async function syncToAntigravity({
  profileSlug = 'default',
  brainHub,
  baseUrl = 'http://127.0.0.1:48788',
  globalDir = path.join(os.homedir(), '.gemini', 'config'),
  workspaceDir = '',
  syncWorkspace = false,
  importLocalSkills = true,
  dryRun = false,
  syncStatePath = ''
} = {}) {
  const clean = String(profileSlug || 'default').trim().toLowerCase() || 'default';
  const statePath = syncStatePath || path.join(brainHub.profilesManager.dataDir, 'antigravity-sync-state.json');
  const st = loadSyncState(statePath);
  const report = {
    ok: true,
    profile: clean,
    dryRun,
    exportedSkills: [],
    importedSkills: [],
    exportedRules: [],
    demotedRules: [],
    conflicts: [],
    mcpFiles: [],
    warnings: [],
    alwaysOnTokens: 0
  };

  const [skills, rules, harness] = await Promise.all([
    brainHub.listSkills(clean),
    brainHub.listRules(clean),
    brainHub.getHarness(clean)
  ]);

  const targets = [globalDir];
  if (syncWorkspace && workspaceDir) targets.push(path.join(workspaceDir, '.agents'));

  // 1) MCP Config (Streamable HTTP `serverUrl`, NO deprecated SSE, NO plaintext secrets)
  const serverKey = clean !== 'default' ? `tunlink-memory-${clean}` : 'tunlink-memory';
  const endpoint = `${String(baseUrl || 'http://127.0.0.1:48788').replace(/\/+$/, '')}/mcp/memory${clean !== 'default' ? `?profile=${encodeURIComponent(clean)}` : ''}`;
  for (const dir of targets) {
    const mcpPath = path.join(dir, 'mcp_config.json');
    const json = mergeStreamableMcpConfig(mcpPath, { serverKey, endpoint });
    if (!dryRun) {
      fs.mkdirSync(dir, { recursive: true });
      atomicWriteFileSync(mcpPath, json, 'utf8');
    }
    report.mcpFiles.push(mcpPath);
  }

  // 2) Skills Bi-Directional Sync (`skills/<slug>/SKILL.md`)
  const tlSkillSlugs = new Set();
  for (const s of skills.filter((x) => x.enabled !== false)) {
    const slug = normalizeProfileSlug(s.slug || s.name) || 'skill';
    tlSkillSlugs.add(slug);
    const md = formatSkillMarkdown(s);
    assertNoPlaintextSecret(md, `SKILL.md (${slug})`);
    const curHash = sha256(md);
    const skillPath = path.join(globalDir, 'skills', slug, 'SKILL.md');
    const diskExists = fs.existsSync(skillPath);
    const diskHash = diskExists ? sha256(fs.readFileSync(skillPath, 'utf8')) : '';
    const lastHash = st.skills?.[slug] || '';

    if (lastHash && diskExists && diskHash !== lastHash && curHash !== lastHash) {
      report.conflicts.push(`skills/${slug}/SKILL.md`);
      continue;
    }

    for (const dir of targets) {
      const dest = path.join(dir, 'skills', slug, 'SKILL.md');
      if (!dryRun) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        atomicWriteFileSync(dest, md, 'utf8');
      }
    }
    st.skills[slug] = curHash;
    report.exportedSkills.push(slug);
  }

  // Import local Antigravity skills not yet in TunLink
  if (importLocalSkills) {
    const localSkillsRoot = path.join(globalDir, 'skills');
    if (fs.existsSync(localSkillsRoot)) {
      for (const entry of fs.readdirSync(localSkillsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const slug = normalizeProfileSlug(entry.name);
        if (!slug || tlSkillSlugs.has(slug)) continue;
        const file = path.join(localSkillsRoot, entry.name, 'SKILL.md');
        if (!fs.existsSync(file)) continue;
        const raw = fs.readFileSync(file, 'utf8');
        try { assertNoPlaintextSecret(raw, `local SKILL.md (${slug})`); } catch { continue; }
        const parsed = parseSimpleFrontmatter(raw);
        if (!parsed.body) continue;
        if (!dryRun) {
          await brainHub.upsertSkill(clean, {
            slug,
            name: parsed.meta.name || slug,
            description: parsed.meta.description || '',
            content_md: parsed.body,
            source: 'antigravity',
            enabled: true
          });
        }
        st.skills[slug] = sha256(raw);
        report.importedSkills.push(slug);
      }
    }
  }

  // 3) Rules & Harness Export (`rules/<slug>.md`, valid snake_case `trigger:`, <24KB, <=20k tokens)
  const exportedRules = buildExportedRules(rules, harness);
  for (const r of exportedRules) {
    let md = formatRuleMarkdown(r);
    let check = validateRuleMarkdown(md, { fallbackLabel: r.slug });
    if (!check.ok && check.bytes > MAX_RULE_BYTES) {
      // Safely trim to line boundary strictly under 24,000 bytes
      const lines = md.split('\n');
      while (Buffer.byteLength(lines.join('\n'), 'utf8') > MAX_RULE_BYTES - 120 && lines.length > 5) {
        lines.pop();
      }
      lines.push('\n... (trimmed to stay under Antigravity 24KB limit)\n');
      md = lines.join('\n');
      check = validateRuleMarkdown(md, { fallbackLabel: r.slug });
      report.warnings.push(`Rule "${r.slug}" truncated to stay under 24,000 bytes.`);
    }
    if (!check.ok) {
      report.warnings.push(...check.errors);
      continue;
    }

    // Demote always_on overflow to model_decision to stay inside 20,000-token global budget
    let finalRule = r;
    if (check.trigger === 'always_on' && (report.alwaysOnTokens + check.tokens) > MAX_ALWAYS_ON_TOKENS) {
      finalRule = { ...r, trigger: 'model_decision', description: r.description || r.title };
      md = formatRuleMarkdown(finalRule);
      check = validateRuleMarkdown(md, { fallbackLabel: r.slug });
      report.demotedRules.push(r.slug);
    }
    if (check.trigger === 'always_on') report.alwaysOnTokens += check.tokens;

    for (const dir of targets) {
      const dest = path.join(dir, 'rules', `${finalRule.slug}.md`);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        atomicWriteFileSync(dest, md, 'utf8');
      }
    }
    st.rules[finalRule.slug] = sha256(md);
    report.exportedRules.push({ slug: finalRule.slug, trigger: check.trigger, bytes: check.bytes, tokens: check.tokens });
  }

  st.lastSyncedAt = new Date().toISOString();
  if (!dryRun) saveSyncState(statePath, st);
  return report;
}
