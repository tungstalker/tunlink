import crypto from 'node:crypto';
import { interceptAndVaultSecrets } from './brain-secret-interceptor.mjs';
import { normalizeProfileSlug } from './mcp-memory-profiles.mjs';

const RULE_CORRECTION_RE = /(?:từ giờ|tu gio|lần sau|lan sau|đừng bao giờ|dung bao gio|luôn nhớ|luon nho|nhớ nhé|nho nhe|always remember|never again)\s*[:,]?\s*([^.!?\n]{8,180})/i;
const LESSON_RE = /(?:nguyên nhân gốc|root cause|đã sửa|fixed|bài học|lesson|lưu ý|note that)\s*[:,]?\s*(.{10,260})/i;
const SKILL_TRIGGER_RE = /(?:lưu thành skill|cập nhật skill|tạo skill|ghi nhớ quy trình|save as skill|update skill|create skill)\s*[:\-–]?\s*([^\n]{6,200})/i;
const HARNESS_TRIGGER_RE = /(?:cập nhật harness|lệnh test(?: là)?|test command|build command|lint command)\s*[:\-–]?\s*([^\n]{4,180})/i;
const PLUGIN_TRIGGER_RE = /(?:cập nhật plugin|thêm plugin|bật plugin|update plugin|enable plugin|add plugin)\s*[:\-–]?\s*([^\n]{4,180})/i;
const DIRECTIVE_BLOCK_RE = /<tunlink_(skill|harness|plugin|memory)_update\b([^>]*)>([\s\S]*?)<\/tunlink_\1_update>/gi;

function parseXmlAttrs(rawAttrs = '') {
  const attrs = {};
  const re = /([a-zA-Z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(rawAttrs || ''))) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] !== undefined ? m[2] : (m[3] || '')).trim();
  }
  return attrs;
}

export function extractExplicitBrainDirectives(text = '') {
  const out = [];
  const src = String(text || '');
  DIRECTIVE_BLOCK_RE.lastIndex = 0;
  let m;
  while ((m = DIRECTIVE_BLOCK_RE.exec(src)) !== null) {
    out.push({
      kind: String(m[1] || '').toLowerCase(),
      attrs: parseXmlAttrs(m[2] || ''),
      body: String(m[3] || '').trim()
    });
  }
  DIRECTIVE_BLOCK_RE.lastIndex = 0;
  return out;
}

export function stripBrainUpdateDirectives(text = '') {
  const cleaned = String(text || '')
    .replace(DIRECTIVE_BLOCK_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  DIRECTIVE_BLOCK_RE.lastIndex = 0;
  return cleaned;
}

/**
 * Hermes-style asynchronous Post-Turn Reflector & Live Brain Self-Evolution Loop.
 * - Low-risk verified device metadata, draft facts/lessons, AND explicit/triggered
 *   Skill / Harness / Plugin updates -> upserted with secret scrubbing + Undo metadata.
 * - Implicit Rule corrections -> staged as `evolution_candidates` requiring user Approve.
 */
export async function runPostTurnReflection({
  userText = '',
  assistantText = '',
  profileSlug = 'default',
  turnId = '',
  brainHub,
  vault = null,
  localAiAskFn = null
} = {}) {
  if (!brainHub) return { autoCaptured: [], stagedCandidates: [], brainUpdates: [], toastText: '' };
  const cleanTurnId = String(turnId || `turn-${Date.now()}`);
  const cleanProf = String(profileSlug || 'default').trim().toLowerCase() || 'default';

  const userScan = interceptAndVaultSecrets(String(userText || ''), { vault });
  const asstScan = interceptAndVaultSecrets(String(assistantText || ''), { vault });
  const safeUser = userScan.sanitizedText;
  const safeAsst = asstScan.sanitizedText;

  const autoCaptured = [];
  const stagedCandidates = [];
  const brainUpdates = [];

  // 0) Apply structured explicit directives emitted by the AI (Hermes-Agent style live updates)
  const directives = extractExplicitBrainDirectives(safeAsst);
  const touchedKinds = new Set();
  for (const dir of directives.slice(0, 6)) {
    try {
      if (dir.kind === 'skill' && typeof brainHub.upsertSkill === 'function') {
        const name = dir.attrs.name || dir.body.split('\n')[0]?.slice(0, 64) || 'Auto Skill';
        const slug = normalizeProfileSlug(dir.attrs.slug || name) || `skill-${Date.now()}`;
        const triggers = dir.attrs.triggers
          ? dir.attrs.triggers.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
        const up = await brainHub.upsertSkill(cleanProf, {
          slug,
          name,
          description: dir.attrs.description || `Skill tự cập nhật từ hội thoại`,
          triggers,
          content_md: dir.body || name,
          enabled: true
        });
        touchedKinds.add('skill');
        const id = up?.item?.slug || slug;
        autoCaptured.push({ kind: 'skill', id, label: `Skill "${name}"` });
        brainUpdates.push({ kind: 'skill', action: up?.created ? 'created' : 'updated', id, name, summary: dir.attrs.description || name, profile: cleanProf });
      } else if (dir.kind === 'harness' && typeof brainHub.upsertHarness === 'function') {
        const patch = {
          stack_label: dir.attrs.stack || '',
          test_command: dir.attrs.test || '',
          build_command: dir.attrs.build || '',
          lint_command: dir.attrs.lint || '',
          verify_checklist: dir.body || ''
        };
        const up = await brainHub.upsertHarness(cleanProf, patch);
        touchedKinds.add('harness');
        const label = patch.stack_label || patch.test_command || 'Harness';
        autoCaptured.push({ kind: 'harness', id: cleanProf, label: `Harness (${label.slice(0, 40)})` });
        brainUpdates.push({ kind: 'harness', action: up?.created ? 'created' : 'updated', id: cleanProf, name: label, summary: dir.body || patch.test_command || patch.build_command || label, profile: cleanProf });
      } else if (dir.kind === 'plugin' && typeof brainHub.upsertPlugin === 'function') {
        const name = dir.attrs.name || dir.body.split('\n')[0]?.slice(0, 48) || 'Auto Plugin';
        const slug = normalizeProfileSlug(dir.attrs.slug || name) || `plugin-${Date.now()}`;
        let configJson = {};
        if (dir.body) {
          try { configJson = JSON.parse(dir.body); } catch { configJson = { note: dir.body.slice(0, 300) }; }
        }
        const up = await brainHub.upsertPlugin(cleanProf, {
          slug,
          name,
          kind: dir.attrs.kind || 'custom',
          description: dir.attrs.description || `Plugin tự cập nhật từ hội thoại`,
          config_json: configJson,
          enabled: true
        });
        touchedKinds.add('plugin');
        const id = up?.item?.slug || slug;
        autoCaptured.push({ kind: 'plugin', id, label: `Plugin "${name}"` });
        brainUpdates.push({ kind: 'plugin', action: up?.created ? 'created' : 'updated', id, name, summary: dir.attrs.description || name, profile: cleanProf });
      } else if (dir.kind === 'memory' && typeof brainHub._store === 'function') {
        const title = dir.attrs.title || dir.body.slice(0, 64) || 'Ghi nhớ hội thoại';
        const ns = dir.attrs.namespace || (cleanProf === 'default' ? 'shared/lessons' : `project/${cleanProf}`);
        const h = crypto.createHash('sha256').update(title.toLowerCase()).digest('hex').slice(0, 8);
        const up = await brainHub._store(cleanProf).upsert({
          namespace: ns,
          key: `auto_dir_${h}`,
          title,
          content: dir.body || title,
          tags: ['auto-captured', 'hermes-update'],
          source_agent: 'post-turn-reflector',
          confidence: 'verified',
          tier: 'HOT',
          confidence_score: 0.85,
          source_turn_id: cleanTurnId
        });
        if (up?.record?.id) {
          autoCaptured.push({ kind: 'memory', id: up.record.id, label: `Memory "${title}"` });
          brainUpdates.push({ kind: 'memory', action: up.created ? 'created' : 'updated', id: up.record.id, name: title, summary: (dir.body || title).slice(0, 140), profile: cleanProf });
        }
      }
    } catch {}
  }

  // 0b) Natural-language Vietnamese/English triggers when no explicit directive was emitted for that kind
  if (!touchedKinds.has('skill') && typeof brainHub.upsertSkill === 'function') {
    const skMatch = SKILL_TRIGGER_RE.exec(safeUser);
    if (skMatch && skMatch[1]) {
      const rawSkill = skMatch[1].trim();
      const shortName = rawSkill.slice(0, 56);
      const slug = normalizeProfileSlug(shortName) || `skill-${Date.now()}`;
      try {
        const up = await brainHub.upsertSkill(cleanProf, {
          slug,
          name: shortName,
          description: 'Tự tạo/cập nhật từ yêu cầu trực tiếp trong hội thoại',
          content_md: `${rawSkill}\n\nNgữ cảnh AI:\n${stripBrainUpdateDirectives(safeAsst).slice(0, 400)}`,
          enabled: true
        });
        const id = up?.item?.slug || slug;
        autoCaptured.push({ kind: 'skill', id, label: `Skill "${shortName}"` });
        brainUpdates.push({ kind: 'skill', action: up?.created ? 'created' : 'updated', id, name: shortName, summary: rawSkill, profile: cleanProf });
      } catch {}
    }
  }
  if (!touchedKinds.has('harness') && typeof brainHub.upsertHarness === 'function') {
    const hrMatch = HARNESS_TRIGGER_RE.exec(safeUser);
    if (hrMatch && hrMatch[1]) {
      const val = hrMatch[1].trim();
      const isBuild = /build/i.test(hrMatch[0]);
      const isLint = /lint/i.test(hrMatch[0]);
      try {
        const patch = isBuild
          ? { build_command: val }
          : (isLint ? { lint_command: val } : { test_command: val });
        const up = await brainHub.upsertHarness(cleanProf, patch);
        const label = val.slice(0, 48);
        autoCaptured.push({ kind: 'harness', id: cleanProf, label: `Harness (${label})` });
        brainUpdates.push({ kind: 'harness', action: up?.created ? 'created' : 'updated', id: cleanProf, name: label, summary: `${hrMatch[0].slice(0, 120)}`, profile: cleanProf });
      } catch {}
    }
  }
  if (!touchedKinds.has('plugin') && typeof brainHub.upsertPlugin === 'function') {
    const plMatch = PLUGIN_TRIGGER_RE.exec(safeUser);
    if (plMatch && plMatch[1]) {
      const rawPlug = plMatch[1].trim();
      const shortName = rawPlug.slice(0, 48);
      const slug = normalizeProfileSlug(shortName) || `plugin-${Date.now()}`;
      try {
        const up = await brainHub.upsertPlugin(cleanProf, {
          slug,
          name: shortName,
          kind: 'custom',
          description: 'Tự tạo/cập nhật từ yêu cầu trực tiếp trong hội thoại',
          config_json: { instruction: rawPlug },
          enabled: true
        });
        const id = up?.item?.slug || slug;
        autoCaptured.push({ kind: 'plugin', id, label: `Plugin "${shortName}"` });
        brainUpdates.push({ kind: 'plugin', action: up?.created ? 'created' : 'updated', id, name: shortName, summary: rawPlug, profile: cleanProf });
      } catch {}
    }
  }

  // 1) Auto-capture discovered devices (deduplicated; Vault handles secret_ref!)
  const allDevices = [...userScan.extractedDevices, ...asstScan.extractedDevices];
  const seenDev = new Set();
  for (const dev of allDevices) {
    const key = (dev.hostname || dev.mesh_ip || dev.lan_ip || dev.device_id || '').toLowerCase();
    if (!key || seenDev.has(key)) continue;
    seenDev.add(key);
    try {
      const hasSecretRef = Boolean(dev.secret_ref);
      const saved = await brainHub.upsertDevice(cleanProf, {
        ...dev,
        status: hasSecretRef || (dev.ssh_user && (dev.mesh_ip || dev.lan_ip)) ? 'verified' : 'draft'
      });
      if (saved?.item) {
        const lbl = `thiết bị ${saved.item.alias || saved.item.hostname || saved.item.mesh_ip || saved.item.lan_ip}`;
        autoCaptured.push({
          kind: 'device',
          id: saved.item.device_id,
          label: lbl,
          vaulted: Boolean(saved.vaulted || hasSecretRef)
        });
        brainUpdates.push({ kind: 'device', action: 'updated', id: saved.item.device_id, name: lbl, summary: 'Cập nhật metadata thiết bị', profile: cleanProf });
      }
    } catch {}
  }

  // 2) Auto-capture low-risk lessons learned as DRAFT memory
  const cleanAsstForLesson = stripBrainUpdateDirectives(safeAsst);
  const lessonMatch = LESSON_RE.exec(cleanAsstForLesson);
  if (lessonMatch && lessonMatch[1]) {
    const lessonText = lessonMatch[1].trim();
    const keyHash = crypto.createHash('sha256').update(lessonText.toLowerCase().slice(0, 80)).digest('hex').slice(0, 8);
    try {
      const store = brainHub._store(cleanProf);
      const up = await store.upsert({
        namespace: cleanProf === 'default' ? 'shared/lessons' : `project/${cleanProf}`,
        key: `auto_lesson_${keyHash}`,
        title: `Bài học: ${lessonText.slice(0, 64)}`,
        content: lessonText,
        tags: ['auto-captured', 'lesson'],
        source_agent: 'post-turn-reflector',
        confidence: 'draft',
        tier: 'WARM',
        confidence_score: 0.65,
        source_turn_id: cleanTurnId
      });
      if (up?.record?.id) {
        autoCaptured.push({
          kind: 'memory',
          id: up.record.id,
          label: '1 bài học mới (draft)'
        });
        brainUpdates.push({ kind: 'memory', action: up.created ? 'created' : 'updated', id: up.record.id, name: lessonText.slice(0, 60), summary: lessonText.slice(0, 140), profile: cleanProf });
      }
    } catch {}
  }

  // 3) Stage Rule corrections as approval-gated evolution_candidates (NEVER auto-mutate!)
  const corrMatch = RULE_CORRECTION_RE.exec(safeUser);
  if (corrMatch && corrMatch[1]) {
    const ruleText = corrMatch[1].trim();
    const slug = normalizeProfileSlug(`auto-rule-${ruleText.slice(0, 32)}`) || `auto-rule-${Date.now()}`;
    try {
      const cand = await brainHub.stageCandidate(cleanProf, {
        target_kind: 'rule',
        target_slug: slug,
        title: `Đề xuất Rule: ${ruleText.slice(0, 60)}`,
        proposed: {
          title: ruleText.slice(0, 80),
          trigger: 'always_on',
          description: 'Đề xuất từ phản hồi của người dùng trong chat.',
          content_md: ruleText,
          priority: 'high'
        },
        diff_text: `+ [always_on] ${ruleText}`,
        evidence: `User turn: "${safeUser.slice(0, 180)}"`,
        source_turn_id: cleanTurnId,
        correction_count: 1
      });
      if (cand) {
        stagedCandidates.push({
          kind: 'candidate',
          id: cand.id,
          label: '1 đề xuất Rule mới (chờ duyệt)'
        });
        brainUpdates.push({ kind: 'rule', action: 'staged', id: cand.id, name: ruleText.slice(0, 60), summary: 'Chờ duyệt trong Brain Hub', profile: cleanProf });
      }
    } catch {}
  }

  // 4) Optional local Swarm worker reflection (fire-and-forget, zero cloud tokens)
  if (typeof localAiAskFn === 'function' && safeUser.length >= 20 && cleanAsstForLesson.length >= 30 && autoCaptured.length === 0 && stagedCandidates.length === 0) {
    try {
      const prompt = [
        'Phân tích hội thoại sau. Nếu có 1 bài học kỹ thuật ngắn gọn mới HOẶC 1 đề xuất sửa Skill/Rule từ người dùng, trả về đúng JSON (không markdown):',
        '{"lesson":"","candidateRule":""}',
        'Nếu không có gì đáng nhớ, trả về {"lesson":"","candidateRule":""}.',
        `USER: ${safeUser.slice(0, 500)}`,
        `AI: ${cleanAsstForLesson.slice(0, 600)}`
      ].join('\n');
      const reply = await Promise.race([
        localAiAskFn(prompt),
        new Promise((r) => setTimeout(() => r(''), 6000))
      ]);
      const m = /\{[\s\S]*?\}/.exec(String(reply || ''));
      if (m) {
        const parsed = JSON.parse(m[0]);
        const lesson = String(parsed.lesson || '').trim().slice(0, 260);
        if (lesson.length >= 12) {
          const safeLesson = interceptAndVaultSecrets(lesson, { vault }).sanitizedText;
          const h = crypto.createHash('sha256').update(safeLesson.toLowerCase()).digest('hex').slice(0, 8);
          const up = await brainHub._store(cleanProf).upsert({
            namespace: cleanProf === 'default' ? 'shared/lessons' : `project/${cleanProf}`,
            key: `auto_ai_${h}`,
            title: `Ghi nhớ: ${safeLesson.slice(0, 64)}`,
            content: safeLesson,
            tags: ['auto-captured', 'reflector'],
            source_agent: 'local-reflector',
            confidence: 'draft',
            tier: 'WARM',
            confidence_score: 0.6,
            source_turn_id: cleanTurnId
          });
          if (up?.record?.id) {
            autoCaptured.push({ kind: 'memory', id: up.record.id, label: '1 ghi nhớ mới (draft)' });
            brainUpdates.push({ kind: 'memory', action: up.created ? 'created' : 'updated', id: up.record.id, name: safeLesson.slice(0, 60), summary: safeLesson.slice(0, 140), profile: cleanProf });
          }
        }
      }
    } catch {}
  }

  const toastParts = [];
  if (autoCaptured.length > 0) {
    toastParts.push(`Đã cập nhật ${autoCaptured.map((x) => x.label).join(', ')}`);
  }
  if (stagedCandidates.length > 0) {
    toastParts.push(`Chờ duyệt ${stagedCandidates.map((x) => x.label).join(', ')}`);
  }
  if (userScan.redactedCount > 0) {
    toastParts.push(`Đã mã hóa ${userScan.redactedCount} secret vào Vault`);
  }

  return {
    autoCaptured,
    stagedCandidates,
    brainUpdates,
    redactedSecrets: userScan.redactedCount,
    toastText: toastParts.join(' • ')
  };
}

export async function runDreamingConsolidation({ profileSlug = 'default', brainHub, decayDays = 14 } = {}) {
  if (!brainHub) return { ok: false, error: 'BrainHub missing' };
  return brainHub.consolidate(profileSlug, { decayDays });
}
