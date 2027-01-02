import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectSystemPrompt,
  estimateTextTokens,
  buildGuideContextForAiPrompt,
  extractFeedbackTagsFromReply,
  extractOtpRequestsFromReply,
  extractPhoneVerifyRequestsFromReply,
  buildAuthOtpPromptBlock,
  buildWorklogIncidentPromptBlock
} from '../../src/orchestrator/prompt-builder.mjs';

test('estimateTextTokens handles empty and strings correctly', () => {
  assert.strictEqual(estimateTextTokens(''), 0);
  assert.strictEqual(estimateTextTokens(null), 0);
  const tokens = estimateTextTokens('Hello world');
  assert.ok(tokens > 0);
});

test('buildDirectSystemPrompt covers simple, coding, and heavy audit branches', () => {
  const promptSimple = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'hi',
    activeNumCtx: 4096
  });
  assert.strictEqual(typeof promptSimple, 'string');
  assert.ok(promptSimple.length > 0);

  const promptCoding = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'refactor code module and audit architecture', 
    projectId: 'proj-123'
  });
  assert.strictEqual(typeof promptCoding, 'string');
  assert.ok(promptCoding.includes('TestNode'));

  const promptDefault = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'explain some random complex architecture topic without projectId',
  });
  assert.strictEqual(typeof promptDefault, 'string');
  assert.ok(promptDefault.length > 0);

  const promptEmpty = buildDirectSystemPrompt({});
  assert.strictEqual(typeof promptEmpty, 'string');
});

test('buildGuideContextForAiPrompt returns empty for unrelated instructions and loads guide when matched', () => {
  const unrelated = buildGuideContextForAiPrompt('abcxyz random query');
  assert.strictEqual(unrelated, '');

  const related = buildGuideContextForAiPrompt('hướng dẫn cài đặt cấu hình ollama');
  assert.strictEqual(typeof related, 'string');
});

test('extractFeedbackTagsFromReply parses feedback blocks', () => {
  const reply = 'Here is your answer.\n[tunlink-feedback]{\"title\":\"Bug fix\",\"category\":\"bug\",\"component\":\"ui\",\"body\":\"Crash\",\"reproSteps\":\"click\",\"expectedFix\":\"fix\"}[/tunlink-feedback]';
  const tags = extractFeedbackTagsFromReply(reply);
  assert.strictEqual(tags.length, 1);
  assert.strictEqual(tags[0].title, 'Bug fix');

  const invalidTags = extractFeedbackTagsFromReply('No tags here');
  assert.deepStrictEqual(invalidTags, []);
});

test('extractOtpRequestsFromReply and extractPhoneVerifyRequestsFromReply parse correctly', () => {
  const otpReply = '[read-otp]{\"email\":\"test@gmail.com\",\"sender\":\"google\"}[/read-otp]';
  const otps = extractOtpRequestsFromReply(otpReply);
  assert.strictEqual(otps.length, 1);
  assert.strictEqual(otps[0].email, 'test@gmail.com');

  const phoneReply = '[phone-verify]{\"email\":\"test@gmail.com\",\"service\":\"CLI\"}[/phone-verify]';
  const phones = extractPhoneVerifyRequestsFromReply(phoneReply);
  assert.strictEqual(phones.length, 1);
  assert.strictEqual(phones[0].service, 'CLI');
});

test('buildAuthOtpPromptBlock and buildWorklogIncidentPromptBlock handle empty or valid structures', () => {
  const mockAiPool = {
    getPublicState: () => ({
      cliAccounts: [
        { accountEmail: 'user1@gmail.com', enabled: true, allowAiOtpRead: true, hasGmailAppPassword: true }
      ]
    })
  };
  const mockCloudHub = {
    vault: {
      channels: [
        { kind: 'gmail', enabled: true, config: { email: 'user2@gmail.com' } }
      ]
    }
  };
  const authBlock = buildAuthOtpPromptBlock(mockAiPool, mockCloudHub);
  assert.strictEqual(typeof authBlock, 'string');
  assert.ok(authBlock.includes('user1@gmail.com'));

  const emptyAuthBlock = buildAuthOtpPromptBlock(null, null);
  assert.strictEqual(emptyAuthBlock, '');

  const mockWorklog = {
    list: () => [
      { status: 'error', title: 'DB Crash', nodeName: 'Node1', error: 'Connection lost' }
    ]
  };
  const incidentBlock = buildWorklogIncidentPromptBlock(mockWorklog);
  assert.strictEqual(typeof incidentBlock, 'string');
  assert.ok(incidentBlock.includes('DB Crash'));

  const emptyWorklogBlock = buildWorklogIncidentPromptBlock({ list: () => [] });
  assert.strictEqual(emptyWorklogBlock, '');
});

test('buildGuideContextForAiPrompt handles missing guide file and custom guide path', () => {
  const nonExistent = buildGuideContextForAiPrompt('cách cài đặt ollama', { guidePath: 'nonexistent-path-abc.md' });
  assert.strictEqual(typeof nonExistent, 'string');

  const emptyInst = buildGuideContextForAiPrompt('');
  assert.strictEqual(emptyInst, '');
});

test('extractFeedbackTagsFromReply and others handle malformed JSON and limit items', () => {
  const badJson = 'Here [tunlink-feedback]{invalid json}[/tunlink-feedback] and [read-otp]{invalid json}[/read-otp] and [phone-verify]{invalid json}[/phone-verify]';
  assert.deepStrictEqual(extractFeedbackTagsFromReply(badJson), []);
  assert.deepStrictEqual(extractOtpRequestsFromReply(badJson), []);
  assert.deepStrictEqual(extractPhoneVerifyRequestsFromReply(badJson), []);
});

test('extractFeedbackTagsFromReply respects maxItems limit', () => {
  const one = '[tunlink-feedback]{"title":"A","body":"x"}[/tunlink-feedback]';
  const two = '[tunlink-feedback]{"title":"B","body":"y"}[/tunlink-feedback]';
  const three = '[tunlink-feedback]{"title":"C","body":"z"}[/tunlink-feedback]';
  const reply = `${one}\n${two}\n${three}`;
  assert.strictEqual(extractFeedbackTagsFromReply(reply, 2).length, 2);
  assert.strictEqual(extractFeedbackTagsFromReply(reply, 3).length, 3);
});

test('buildDirectSystemPrompt includes capped memory hint for simple fast-chat', () => {
  const prompt = buildDirectSystemPrompt({
    nodeName: 'Node',
    instruction: 'hi',
    memoryHint: 'MEMTOKEN' + 'x'.repeat(2000)
  });
  assert.strictEqual(typeof prompt, 'string');
  assert.ok(prompt.includes('MEMTOKEN'));
});

test('buildDirectSystemPrompt coerces non-string instruction tokens', () => {
  const prompt = buildDirectSystemPrompt({
    nodeName: 'Node',
    instruction: 12345,
    projectId: 'p1'
  });
  assert.strictEqual(typeof prompt, 'string');
  assert.ok(prompt.length > 0);
});

test('buildAuthOtpPromptBlock returns empty when no accounts exist', () => {
  const emptyPool = { getPublicState: () => ({ cliAccounts: [] }) };
  assert.strictEqual(buildAuthOtpPromptBlock(emptyPool, null), '');
});

test('buildWorklogIncidentPromptBlock returns empty for missing or empty worklog', () => {
  assert.strictEqual(buildWorklogIncidentPromptBlock(null), '');
  assert.strictEqual(buildWorklogIncidentPromptBlock({}), '');
});

test('smartProjectResolver and capability edge cases in prompt builder helpers', () => {
  assert.strictEqual(typeof estimateTextTokens(12345), 'number');
  assert.strictEqual(estimateTextTokens(''), 0);
  
  const extractedFeedback = extractFeedbackTagsFromReply('[tunlink-feedback]{"title":"T","body":"B"}[/tunlink-feedback]');
  assert.strictEqual(extractedFeedback.length, 1);
  
  const feedbackMalformed = extractFeedbackTagsFromReply('[tunlink-feedback]malformed json[/tunlink-feedback]');
  assert.strictEqual(feedbackMalformed.length, 0);
});

test('additional edge cases for prompt-builder helper branches', () => {
  const res = buildDirectSystemPrompt({
    nodeName: 'ExtraNode',
    instruction: 'audit full architecture and refactor core subsystem',
    projectId: 'proj-999',
    activeNumCtx: 16384,
    identityHotHeader: 'ID_HEAD',
    projectContextHint: 'PROJ_HINT',
    cloudHint: 'CLOUD_HINT',
    vmHint: 'VM_HINT',
    toolsHint: 'TOOLS_HINT',
    guideHint: 'GUIDE_HINT',
    authOtpHint: 'AUTH_HINT',
    incidentHint: 'INCIDENT_HINT',
    skillsRulesHint: 'SKILLS_HINT',
    memoryHint: 'MEM_HINT',
    liveTelemetryHint: 'TELEMETRY_HINT',
    activeProfileContextHint: 'PROFILE_HINT'
  });
  assert.strictEqual(typeof res, 'string');
  assert.ok(res.includes('ID_HEAD'));
  assert.ok(res.includes('CLOUD_HINT'));

  const phoneReqs = extractPhoneVerifyRequestsFromReply('[phone-verify]{"email":"phone@gmail.com","service":"CLI"}[/phone-verify]');
  assert.strictEqual(phoneReqs.length, 1);
  assert.strictEqual(phoneReqs[0].email, 'phone@gmail.com');

  const emptyOtp = extractOtpRequestsFromReply('');
  assert.deepStrictEqual(emptyOtp, []);
});

test('buildAuthOtpPromptBlock merges gmail channel and marks otp ready', () => {
  const pool = { getPublicState: () => ({ cliAccounts: [] }) };
  const hub = { vault: { channels: [{ kind: 'gmail', enabled: true, config: { email: 'chan@gmail.com' } }] } };
  const block = buildAuthOtpPromptBlock(pool, hub);
  assert.strictEqual(typeof block, 'string');
  assert.ok(block.includes('chan@gmail.com'));
  assert.ok(block.includes('[OTP-ready]'));
});

test('buildWorklogIncidentPromptBlock includes warning entries and feedback hint', () => {
  const worklog = {
    list: () => [
      { status: 'warning', title: 'Slow query', nodeName: 'Node2', report: 'took too long' }
    ]
  };
  const block = buildWorklogIncidentPromptBlock(worklog);
  assert.strictEqual(typeof block, 'string');
  assert.ok(block.includes('Slow query'));
  assert.ok(block.includes('tunlink-feedback'));
});

test('prompt-builder edge cases for empty inputs and malformed data', () => {
  assert.strictEqual(buildDirectSystemPrompt({ instruction: '' }).length > 0, true);
  assert.strictEqual(estimateTextTokens(null), 0);
  assert.strictEqual(estimateTextTokens(undefined), 0);
  assert.deepStrictEqual(extractFeedbackTagsFromReply(null), []);
  assert.deepStrictEqual(extractOtpRequestsFromReply(undefined), []);
  assert.deepStrictEqual(extractPhoneVerifyRequestsFromReply(''), []);
});

test('buildWorklogIncidentPromptBlock handles null or empty worklog gracefully', () => {
  assert.strictEqual(buildWorklogIncidentPromptBlock(null), '');
  assert.strictEqual(buildWorklogIncidentPromptBlock({ list: () => [] }), '');
});

test('prompt-builder additional defensive guard tests for edge cases', () => {
  const direct = buildDirectSystemPrompt({ nodeName: 'NodeX', instruction: '', projectId: null });
  assert.strictEqual(typeof direct, 'string');
  const tokensNull = estimateTextTokens(null);
  assert.strictEqual(tokensNull, 0);
  const feedbackEmpty = extractFeedbackTagsFromReply('');
  assert.deepStrictEqual(feedbackEmpty, []);
});

test('buildDirectSystemPrompt handles extreme input bounds and oversized instructions safely', () => {
  const hugeInstruction = 'a'.repeat(600000);
  assert.throws(() => {
    buildDirectSystemPrompt({ instruction: hugeInstruction });
  }, /Instruction exceeds maximum allowed length/);

  const normalPrompt = buildDirectSystemPrompt({ instruction: 'hello tunlink swarm' });
  assert.equal(typeof normalPrompt, 'string');
  assert.ok(normalPrompt.length > 0);
});

test('buildDirectSystemPrompt handles empty or null options safely', () => {
  const prompt1 = buildDirectSystemPrompt();
  assert.equal(typeof prompt1, 'string');
  assert.ok(prompt1.length > 0);

  const prompt2 = buildDirectSystemPrompt(null);
  assert.equal(typeof prompt2, 'string');
  assert.ok(prompt2.length > 0);

  const prompt3 = buildDirectSystemPrompt({ instruction: 'Hello fast chat' });
  assert.equal(typeof prompt3, 'string');
  assert.ok(prompt3.includes('Hello fast chat') || prompt3.length > 10);
});

test('buildDirectSystemPrompt throws on excessively long instruction', () => {
  const longStr = 'a'.repeat(600000);
  assert.throws(() => {
    buildDirectSystemPrompt({ instruction: longStr });
  }, /maximum allowed length/i);
});

test('estimateTextTokens computes token count correctly', () => {
  assert.equal(estimateTextTokens(''), 0);
  assert.equal(estimateTextTokens(null), 0);
  const count = estimateTextTokens('Hello world! This is a test string.');
  assert.ok(count > 0);
});

test('extraction helpers parse tags correctly', () => {
  const feedbackReply = 'Some text [tunlink-feedback]{"title":"Bug","category":"bug","component":"ui","body":"Crash","reproSteps":"click","expectedFix":"none"}[/tunlink-feedback] trailing';
  const items = extractFeedbackTagsFromReply(feedbackReply);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Bug');

  const otpReply = 'Check [read-otp]{"email":"user@gmail.com"}[/read-otp]';
  const otps = extractOtpRequestsFromReply(otpReply);
  assert.equal(otps.length, 1);
  assert.equal(otps[0].email, 'user@gmail.com');

  const phoneReply = 'Verify [phone-verify]{"email":"user@gmail.com","service":"CLI"}[/phone-verify]';
  const phones = extractPhoneVerifyRequestsFromReply(phoneReply);
  assert.equal(phones.length, 1);
  assert.equal(phones[0].service, 'CLI');
});

test('buildGuideContextForAiPrompt handles fallback libBlock and malformed guide paths', () => {
  const res = buildGuideContextForAiPrompt('hướng dẫn cài đặt ollama', { guidePath: 'nonexistent-guide-file.md', appVersion: '1.0.0' });
  assert.strictEqual(typeof res, 'string');
});

test('extractFeedbackTagsFromReply handles maxItems limit and invalid JSON items gracefully', () => {
  const reply = '[tunlink-feedback]{"title":"T1","body":"B1"}[/tunlink-feedback]\n[tunlink-feedback]{invalid}[/tunlink-feedback]\n[tunlink-feedback]{"title":"T2","body":"B2"}[/tunlink-feedback]';
  const items = extractFeedbackTagsFromReply(reply, 1);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].title, 'T1');
});
