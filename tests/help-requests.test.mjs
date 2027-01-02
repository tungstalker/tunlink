import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HelpRequestManager,
  buildHelpVerifier,
  HELP_KINDS,
  evaluateAutonomousEscalationGate,
  buildExternalAiPrompt
} from '../src/help-requests.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'help-'));

test('help request lifecycle: pending -> missing info blocks -> verify fail -> verify ok -> done tab', async () => {
  let aiOk = false;
  const verifier = buildHelpVerifier({ callAi: async () => ({ reply: `{"ok":${aiOk},"reason":"r"}` }) });
  const m = new HelpRequestManager({ dataDir: tmp(), verifier });
  const it = m.create({ title: 'Nhập OTP Gmail', needs: [{ key: 'otp', label: 'OTP', secret: true }], dedupeKey: 'k1' });
  assert.equal(m.create({ title: 'x', dedupeKey: 'k1' }).id, it.id);
  assert.deepEqual(m.counts(), { pending: 1, done: 0, total: 1 });

  let r = await m.complete(it.id);
  assert.equal(r.status, 'pending');
  assert.match(r.verification.reason, /Chưa cung cấp/);

  m.provide(it.id, { values: { otp: '123456' }, note: 'đã nhập' });
  assert.equal(m.get(it.id).needs[0].value, '', 'secret masked in API view');
  assert.equal(m.getProvidedForAi(it.id).values.otp, '123456');

  r = await m.complete(it.id);
  assert.equal(r.status, 'pending');
  assert.equal(r.verification.ok, false);

  aiOk = true;
  r = await m.complete(it.id);
  assert.equal(r.status, 'done');
  assert.equal(m.list({ status: 'done' }).length, 1);
  assert.equal(m.list({ status: 'pending' }).length, 0);
});

test('objective verifyCommand decides without AI; destructive command blocked', async () => {
  const verifier = buildHelpVerifier({ callAi: async () => { throw new Error('should not call'); } });
  const m = new HelpRequestManager({ dataDir: tmp(), verifier });
  const bad = m.create({ title: 'a', verifyCommand: 'false' });
  assert.equal((await m.complete(bad.id)).status, 'pending');
  const good = m.create({ title: 'b', verifyCommand: 'true' });
  assert.equal((await m.complete(good.id)).status, 'done');
  const evil = m.create({ title: 'c', verifyCommand: 'rm -rf /' });
  assert.equal((await m.complete(evil.id)).status, 'pending');
});

test('help page, routes, menu links and slot proxy are wired', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('public/index.html'), /href="\/help"[^>]*>.*Cần người dùng hỗ trợ/s);
  assert.match(rd('public/chat.html'), /id="btn-menu-help"/);
  assert.match(rd('public/help.html'), /data-hp-tab="pending"/);
  assert.match(rd('public/help.html'), /data-hp-tab="done"/);
  assert.match(rd('src/routes/help-routes.mjs'), /\/api\/help\/requests/);
  assert.match(rd('src/swarm.mjs'), /_raiseHelpRequest/);
  assert.equal(isAllowedPortalSlotApiPath('/api/help/requests'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/help/requests/abc/complete'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/help-requests'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/help-requests/abc/respond'), true);
});

test('Autonomous Escalation Gate blocks premature ai_advice and allows manual_action or fully attempted ai_advice', () => {
  const m = new HelpRequestManager({ dataDir: tmp() });

  // manual_action bypasses gate
  const man = m.create({ title: 'Giải CAPTCHA', kind: HELP_KINDS.MANUAL_ACTION });
  assert.equal(man.kind, 'manual_action');

  // premature ai_advice throws AUTONOMOUS_GATE_UNMET
  assert.throws(
    () => m.create({ title: 'Bí lỗi build', kind: HELP_KINDS.AI_ADVICE, attemptedSteps: ['Thử lại 1 lần'] }),
    (err) => err.code === 'AUTONOMOUS_GATE_UNMET' && err.missingSteps.includes('memory_lookup') && err.missingSteps.includes('web_research')
  );

  // check evaluator directly
  const full = evaluateAutonomousEscalationGate({
    kind: HELP_KINDS.AI_ADVICE,
    attemptedSteps: [
      'Đã tra MCP Memory / Project Context',
      'Đã chạy repair loop & failover sang node GPU',
      'Đã tra cứu Internet (DuckDuckGo) 2 nguồn'
    ]
  });
  assert.equal(full.allowed, true);
  assert.deepEqual(full.missingSteps, []);

  // allowed once all 3 steps are recorded
  const adv = m.create({
    title: 'Bế tắc kiến trúc module',
    kind: HELP_KINDS.AI_ADVICE,
    projectId: 'my-app',
    taskGoal: 'Sửa lỗi deadlock trong worker pool',
    blockerError: 'Timeout at 192.168.1.100 and 100.64.5.9',
    attemptedSteps: [
      'Đã tra MCP Memory / Project Context',
      'Đã chạy repair loop & failover',
      'Đã tra cứu Internet (DuckDuckGo)'
    ]
  });
  assert.equal(adv.kind, 'ai_advice');
  assert.equal(adv.externalAiPrompt.includes('192.168.1.100'), false);
  assert.equal(adv.externalAiPrompt.includes('100.64.5.9'), false);
  assert.ok(adv.externalAiPrompt.length <= 3000);
});

test('buildExternalAiPrompt redacts secrets/IPs/paths and attaches Ephemeral Arch Link', () => {
  const secret = 'SUPER_SECRET_TOKEN_XYZ_12345';
  const prompt = buildExternalAiPrompt(
    {
      taskGoal: `Debug ${process.cwd()}/src/app.mjs`,
      blockerError: `401 at 192.168.1.100 tail 100.64.12.34 token=${secret}`,
      attemptedSteps: ['Checked MCP Memory', 'Tried failover', 'Searched web']
    },
    { archLinkUrl: 'https://example.com/arch/abc123.md', extraSecrets: [secret] }
  );
  assert.ok(prompt.length <= 3000);
  assert.ok(prompt.includes('https://example.com/arch/abc123.md'));
  assert.equal(prompt.includes('192.168.1.100'), false);
  assert.equal(prompt.includes('100.64.12.34'), false);
  assert.equal(prompt.includes(secret), false);
  assert.equal(prompt.includes(process.cwd()), false);
});

test('respond() marks RESOLVED, saves to MCP Memory, and triggers Swarm resume callback for plain text & prompts', async () => {
  const savedMemories = [];
  const resumed = [];
  const m = new HelpRequestManager({
    dataDir: tmp(),
    memorySaver: async (entry) => { savedMemories.push(entry); },
    resumer: async (item, opts) => {
      resumed.push({ id: item.id, responseText: opts.responseText });
      return { ok: true, resumedJobId: 'job-resumed-99' };
    }
  });

  const it = m.create({
    title: 'Fix flaky worker',
    kind: HELP_KINDS.AI_ADVICE,
    projectId: 'demo-proj',
    autonomousGate: { checkedMemory: true, triedRepairOrFailover: true, triedWebResearch: true }
  });

  const out = await m.respond(it.id, {
    responseText: 'Bước 1: tăng retry backoff lên 500ms. Bước 2: chạy lại node --test.',
    saveToMemory: true
  });
  assert.equal(out.item.status, 'done');
  assert.equal(out.item.resolutionStatus, 'RESOLVED');
  assert.equal(out.memorySaved, true);
  assert.equal(out.resumedJobId, 'job-resumed-99');
  assert.equal(savedMemories.length, 1);
  assert.equal(savedMemories[0].namespace, 'project/demo-proj');
  assert.equal(resumed.length, 1);
  assert.match(resumed[0].responseText, /backoff/);
});

test('all standalone subpages in public/ embed shared Global Header', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  for (const page of ['public/help.html', 'public/hub.html', 'public/products.html', 'public/discover-models.html']) {
    const html = rd(page);
    assert.ok(html.includes('/global-header.css'), `${page} missing /global-header.css`);
    assert.ok(html.includes('/global-header.js'), `${page} missing /global-header.js`);
  }
  assert.ok(rd('public/mobile-ai.html').includes('/mobile-ai.js'), 'public/mobile-ai.html missing /mobile-ai.js');
  assert.ok(rd('public/chat.html').includes('/chat-global-header.js'));
  assert.ok(rd('public/help.js').includes('/api/help-requests/'));
  assert.ok(rd('public/help.js').includes('Copy câu hỏi gửi AI ngoài'));
  assert.ok(rd('public/help.js').includes('Gửi &amp; để Swarm tự chạy tiếp'));
});
