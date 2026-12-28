import crypto from 'node:crypto';
import { interceptAndVaultSecrets } from './brain-secret-interceptor.mjs';
import { normalizeProfileSlug } from './mcp-memory-profiles.mjs';

const RULE_CORRECTION_RE = /(?:từ giờ|tu gio|lần sau|lan sau|đừng bao giờ|dung bao gio|luôn nhớ|luon nho|nhớ nhé|nho nhe|always remember|never again)\s*[:,]?\s*([^.!?\n]{8,180})/i;
const LESSON_RE = /(?:nguyên nhân gốc|root cause|đã sửa|fixed|bài học|lesson|lưu ý|note that)\s*[:,]?\s*(.{10,260})/i;

/**
 * Hermes-style asynchronous Post-Turn Reflector & Self-Evolution Loop.
 * - Low-risk verified device metadata & draft facts/lessons -> auto-upserted (with Undo metadata).
 * - Rule / Skill / Harness mutations -> strictly staged as `evolution_candidates` requiring user Approve.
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
  if (!brainHub) return { autoCaptured: [], stagedCandidates: [], toastText: '' };
  const cleanTurnId = String(turnId || `turn-${Date.now()}`);
  const cleanProf = String(profileSlug || 'default').trim().toLowerCase() || 'default';

  const userScan = interceptAndVaultSecrets(String(userText || ''), { vault });
  const asstScan = interceptAndVaultSecrets(String(assistantText || ''), { vault });
  const safeUser = userScan.sanitizedText;
  const safeAsst = asstScan.sanitizedText;

  const autoCaptured = [];
  const stagedCandidates = [];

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
        autoCaptured.push({
          kind: 'device',
          id: saved.item.device_id,
          label: `thiết bị ${saved.item.alias || saved.item.hostname || saved.item.mesh_ip || saved.item.lan_ip}`,
          vaulted: Boolean(saved.vaulted || hasSecretRef)
        });
      }
    } catch {}
  }

  // 2) Auto-capture low-risk lessons learned as DRAFT memory
  const lessonMatch = LESSON_RE.exec(safeAsst);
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
      }
    } catch {}
  }

  // 3) Stage Rule/Skill corrections as approval-gated evolution_candidates (NEVER auto-mutate!)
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
      }
    } catch {}
  }

  // 4) Optional local Swarm worker reflection (fire-and-forget, zero cloud tokens)
  if (typeof localAiAskFn === 'function' && safeUser.length >= 20 && safeAsst.length >= 30 && autoCaptured.length === 0 && stagedCandidates.length === 0) {
    try {
      const prompt = [
        'Phân tích hội thoại sau. Nếu có 1 bài học kỹ thuật ngắn gọn mới HOẶC 1 đề xuất sửa Skill/Rule từ người dùng, trả về đúng JSON (không markdown):',
        '{"lesson":"","candidateRule":""}',
        'Nếu không có gì đáng nhớ, trả về {"lesson":"","candidateRule":""}.',
        `USER: ${safeUser.slice(0, 500)}`,
        `AI: ${safeAsst.slice(0, 600)}`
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
          }
        }
      }
    } catch {}
  }

  const toastParts = [];
  if (autoCaptured.length > 0) {
    toastParts.push(`Đã ghi nhớ ${autoCaptured.map((x) => x.label).join(', ')}`);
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
    redactedSecrets: userScan.redactedCount,
    toastText: toastParts.join(' • ')
  };
}

export async function runDreamingConsolidation({ profileSlug = 'default', brainHub, decayDays = 14 } = {}) {
  if (!brainHub) return { ok: false, error: 'BrainHub missing' };
  return brainHub.consolidate(profileSlug, { decayDays });
}
