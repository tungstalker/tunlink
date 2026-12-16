import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_RULE_TEMPLATES,
  BUILTIN_SKILL_TEMPLATES,
  DEFAULT_COMMUNITY_SKILL_IDS,
  LocalAiSkillManager,
  parseMarkdownSkillOrRule
} from '../src/local-ai-skills.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('LocalAiSkillManager supports CRUD, toggles, persistence, and built-in template idempotency', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skills-crud-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });
    const init = mgr.getPublicState();
    assert.equal(init.ok, true);
    assert.equal(init.templates.skills.length, 11);
    assert.equal(init.templates.rules.length, 5);
    assert.equal(BUILTIN_SKILL_TEMPLATES.length, 11);
    assert.equal(BUILTIN_RULE_TEMPLATES.length, 5);
    for (const id of DEFAULT_COMMUNITY_SKILL_IDS) {
      assert.ok(BUILTIN_SKILL_TEMPLATES.some((t) => t.id === id), `includes ${id}`);
    }

    const skill = mgr.upsertSkill({
      name: 'Kiểm thử Security',
      icon: '🔐',
      description: 'Soi lỗi XSS và Path Traversal',
      triggerKeywords: 'security, xss, bug',
      content: 'Luôn kiểm tra sanitize input và đường dẫn file.'
    });
    assert.match(skill.id, /^skill-/);
    assert.equal(skill.slug, 'kiem-thu-security');
    assert.deepEqual(skill.triggerKeywords, ['security', 'xss', 'bug']);

    const rule = mgr.upsertRule({
      name: 'Không in bí mật',
      priority: 'always',
      content: 'Không bao giờ in API Key.'
    });
    assert.match(rule.id, /^rule-/);
    assert.equal(rule.priority, 'always');

    // Toggle off & back on
    const offSkill = mgr.toggleSkill(skill.id, false);
    assert.equal(offSkill.enabled, false);
    mgr.toggleSkill(skill.id, true);

    // Install same template twice => updates in place without duplicating
    const t1 = mgr.installTemplate('skill', 'skill-code-reviewer', { scope: 'global' });
    const t2 = mgr.installTemplate('skill', 'skill-code-reviewer', { scope: 'global' });
    assert.equal(t1.id, t2.id);
    assert.equal(mgr.state.skills.filter((s) => s.builtinTemplateId === 'skill-code-reviewer').length, 1);

    // Persistence across fresh instance
    const mgr2 = new LocalAiSkillManager({ dataDir: tmpDir });
    assert.equal(mgr2.state.skills.length, 2);
    assert.equal(mgr2.state.rules.length, 1);

    mgr2.deleteSkill(skill.id);
    mgr2.deleteRule(rule.id);
    assert.equal(mgr2.state.skills.length, 1);
    assert.equal(mgr2.state.rules.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseMarkdownSkillOrRule parses YAML frontmatter and headings cleanly', () => {
  const md = [
    '---',
    'name: Linux Deploy Helper',
    'icon: 🚀',
    'description: Hướng dẫn deploy systemd',
    'triggers: [systemd, nginx, deploy]',
    'priority: high',
    '---',
    '# Ignored Heading Because Frontmatter Name Exists',
    '1. Kiểm tra service active trước khi restart.',
    '2. Giữ log sạch gọn.'
  ].join('\n');

  const parsed = parseMarkdownSkillOrRule(md, { kind: 'skill', filename: 'SKILL.md' });
  assert.equal(parsed.name, 'Linux Deploy Helper');
  assert.equal(parsed.icon, '🚀');
  assert.equal(parsed.description, 'Hướng dẫn deploy systemd');
  assert.deepEqual(parsed.triggerKeywords, ['systemd', 'nginx', 'deploy']);
  assert.match(parsed.content, /Kiểm tra service active/);

  const headingOnly = parseMarkdownSkillOrRule('# Quy tắc Code Đẹp\nLuôn giữ hàm ngắn gọn.', { kind: 'rule', filename: 'clean.md' });
  assert.equal(headingOnly.name, 'Quy tắc Code Đẹp');
  assert.equal(headingOnly.content, 'Luôn giữ hàm ngắn gọn.');
});

test('buildPromptContext filters by scope, priority, keywords & /slug trigger, and caps maxChars', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skills-ctx-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });
    mgr.upsertRule({ name: 'Rule Normal', priority: 'normal', content: 'Thứ tự cuối', scope: 'global' });
    mgr.upsertRule({ name: 'Rule Always', priority: 'always', content: 'Thứ tự đầu', scope: 'global' });
    mgr.upsertRule({ name: 'Rule Other Proj', priority: 'always', content: 'Không lộ sang dự án khác', scope: 'project', projectKey: 'n1:p2' });
    mgr.upsertRule({ name: 'Rule Disabled', priority: 'always', content: 'Đã tắt', scope: 'global', enabled: false });

    mgr.upsertSkill({ name: 'Always Active Skill', triggerKeywords: '', content: 'Luôn dùng cho mọi chat', scope: 'global' });
    mgr.upsertSkill({ name: 'Docker Expert', triggerKeywords: 'docker, container', content: 'Kiểm tra Dockerfile và compose', scope: 'global' });
    mgr.upsertSkill({ name: 'Project Special', triggerKeywords: '', content: 'Chỉ cho p1', scope: 'project', projectKey: 'n1:p1' });

    const ctx1 = mgr.buildPromptContext({
      instruction: 'Hãy kiểm tra docker cho tôi',
      workspaceKey: 'n1:p1'
    });
    assert.match(ctx1, /\[ALWAYS\] Rule Always/);
    assert.match(ctx1, /\[NORMAL\] Rule Normal/);
    assert.ok(ctx1.indexOf('Rule Always') < ctx1.indexOf('Rule Normal'));
    assert.match(ctx1, /Always Active Skill/);
    assert.match(ctx1, /Docker Expert/);
    assert.match(ctx1, /Project Special/);
    assert.equal(ctx1.includes('Rule Other Proj'), false);
    assert.equal(ctx1.includes('Rule Disabled'), false);

    // /slug activation works even without keyword
    const ctxSlug = mgr.buildPromptContext({
      instruction: '/docker-expert xem giúp cấu hình',
      workspaceKey: 'n1:p1'
    });
    assert.match(ctxSlug, /Docker Expert/);

    // No keyword + no slug skips triggered skill
    const ctxPlain = mgr.buildPromptContext({
      instruction: 'Chào buổi sáng',
      workspaceKey: 'n1:p2'
    });
    assert.equal(ctxPlain.includes('Docker Expert'), false);
    assert.equal(ctxPlain.includes('Project Special'), false);
    assert.match(ctxPlain, /Rule Other Proj/);

    const capped = mgr.buildPromptContext({
      instruction: 'docker',
      workspaceKey: 'n1:p1',
      maxChars: 420
    });
    assert.ok(capped.length <= 425);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SwarmOrchestrator injects active Local AI Skills & Rules into Direct Chat system prompt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skills-swarm-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });
    mgr.installTemplate('rule', 'rule-vietnamese-concise', { scope: 'global' });
    mgr.installTemplate('skill', 'skill-code-reviewer', { scope: 'global' });

    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      localAiSkills: mgr,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'Ubuntu-Main', activeModel: 'qwen3:8b' }),
      getLinkedNodes: async () => [
        { nodeId: 'n1', nodeName: 'Ubuntu-Main', isSelf: true, online: true, ollama: { available: true, models: [{ name: 'qwen3:8b' }] }, agents: {} }
      ],
      resolveTarget: () => ({ isSelf: true }),
      peerAuthHeaders: () => ({})
    });

    let capturedSystemPrompt = '';
    orch.callNodeAi = async ({ messages }) => {
      capturedSystemPrompt = messages[0]?.content || '';
      return { ok: true, engine: 'local-ai', model: 'qwen3:8b', nodeName: 'Ubuntu-Main', reply: 'Đã review xong.' };
    };

    const conv = orch.createConversation({ title: 'Test Skills' });
    await orch.executeJobAsync({
      id: 'job-skill-1',
      mode: 'direct',
      conversationId: conv.id,
      instruction: 'Hãy review đoạn code này giúp tôi',
      hostNodeId: '',
      projectId: '',
      projectName: '',
      leadAi: { nodeId: 'n1', nodeName: 'Ubuntu-Main', engine: 'local-ai', model: 'qwen3:8b' },
      status: 'running',
      startedAt: new Date().toISOString(),
      subtasks: []
    }, [{ nodeId: 'n1', nodeName: 'Ubuntu-Main', online: true }]);

    assert.match(capturedSystemPrompt, /QUY TẮC BẮT BUỘC \(RULES\)/);
    assert.match(capturedSystemPrompt, /Luôn trả lời tiếng Việt ngắn gọn, rõ ràng/);
    assert.match(capturedSystemPrompt, /KỸ NĂNG ĐANG KÍCH HOẠT \(SKILLS\)/);
    assert.match(capturedSystemPrompt, /Code Reviewer Chuyên sâu/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Advanced Chat wires Skill & Rule button, modal, Skill Studio styles, and /api/chat/skills-rules routes', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

  assert.match(chatHtml, /id="btn-open-skills-rules"/);
  assert.match(chatHtml, /id="btn-menu-skills-rules"/);
  assert.match(chatHtml, /id="skills-rules-modal"/);
  assert.match(chatHtml, /id="sr-skill-form"/);
  assert.match(chatHtml, /id="sr-rule-form"/);
  assert.match(chatHtml, /id="btn-sr-import-skill-md"/);

  assert.match(chatCss, /\.sr-item-card/);
  assert.match(chatCss, /\.sr-tpl-grid/);
  assert.match(chatCss, /\.sr-skills-toolbar/);

  assert.match(chatJs, /function initSkillsRulesControls\(/);
  assert.match(chatJs, /\/api\/chat\/skills-rules/);
  assert.match(chatJs, /installBuiltinSkillOrRule/);

  assert.match(serverMjs, /LocalAiSkillManager/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/install-template/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/import-md/);
  assert.match(serverMjs, /ensureDefaultExecutionSkillsAndRules/);
});

test('Execution Guard pack installs 4 anti-laziness skills & 3 always rules and injects them on generic tasks', async () => {
  const { isLocalAiFailureOrInadequate } = await import('../src/executor.mjs');
  const { shouldEscalateDirectTask } = await import('../src/dev-worktree.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-exec-guard-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });
    const seed1 = mgr.ensureDefaultExecutionSkillsAndRules();
    assert.equal(seed1.ok, true);
    assert.equal(seed1.alreadySeeded, false);
    assert.equal(seed1.installedSkills, 4);
    assert.equal(seed1.installedRules, 3);

    const seed2 = mgr.ensureDefaultExecutionSkillsAndRules();
    assert.equal(seed2.alreadySeeded, true);

    const ctx = mgr.buildPromptContext({ instruction: 'viết hàm tính tổng hai số' });
    assert.match(ctx, /Không Lười & Hoàn Thành Trọn Vẹn 100%/);
    assert.match(ctx, /Kiểm Chứng Thật Trước Khi Báo Xong/);
    assert.match(ctx, /Phối Hợp Local AI ↔ Swarm FreeLLMAPI/);
    assert.match(ctx, /Cấm lười, cắt bớt nội dung hoặc bỏ sót câu hỏi/);
    assert.match(ctx, /Cấm giả vờ xong việc khi chưa có kết quả thật/);

    // Lazy / fake-done detection
    assert.equal(isLocalAiFailureOrInadequate('function a() {\n  // ... phần còn lại giữ nguyên\n}').inadequate, true);
    assert.equal(isLocalAiFailureOrInadequate('```js\nconst x = 1;').inadequate, true);
    assert.equal(
      isLocalAiFailureOrInadequate('Đã hoàn thành xong tất cả yêu cầu!', null, {
        instruction: 'Hãy viết cho tôi module Express xác thực JWT đầy đủ kèm unit test.'
      }).inadequate,
      true
    );
    assert.equal(
      isLocalAiFailureOrInadequate('```js\nexport function sum(a, b) { return a + b; }\n```\nĐã viết đầy đủ hàm `sum`.', null, {
        instruction: 'Viết hàm sum(a, b) bằng JavaScript.'
      }).inadequate,
      false
    );

    // Direct hard-task proactive escalation
    assert.equal(
      shouldEscalateDirectTask({
        instruction: 'Chào bạn, 2+2 bằng mấy?',
        leadAi: { engine: 'local-ai', model: 'qwen3:8b' },
        hasOnlineApi: true
      }).escalate,
      false
    );
    assert.equal(
      shouldEscalateDirectTask({
        instruction: 'Hãy phân tích sâu kiến trúc backend, thiết kế module auth OAuth2 nhiều file và viết unit test đầy đủ.',
        leadAi: { engine: 'local-ai', model: 'qwen3:8b' },
        hasOnlineApi: true
      }).escalate,
      true
    );
    assert.equal(
      shouldEscalateDirectTask({
        instruction: 'Hãy phân tích sâu kiến trúc backend và viết unit test đầy đủ.',
        wantsLocalPrivacy: true,
        leadAi: { engine: 'local-ai', model: 'qwen3:8b' },
        hasOnlineApi: true
      }).escalate,
      false
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
