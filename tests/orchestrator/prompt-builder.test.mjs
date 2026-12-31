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

test('prompt-builder: estimateTextTokens calculates correct token counts', () => {
  assert.strictEqual(estimateTextTokens(''), 0);
  assert.strictEqual(estimateTextTokens(null), 0);
  assert.strictEqual(estimateTextTokens('1234567890'), Math.ceil(10 / 3.2));
});

test('prompt-builder: buildDirectSystemPrompt handles simple fast chat vs complex prompt', () => {
  const simplePrompt = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'hello',
    projectId: '',
    identityHotHeader: 'ID_HEADER'
  });
  assert.ok(typeof simplePrompt === 'string');
  assert.ok(simplePrompt.includes('TestNode'));

  const complexPrompt = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'Refactor the whole architecture and audit security',
    projectId: 'proj-123',
    identityHotHeader: 'ID_HEADER',
    projectContextHint: 'PROJ_CTX',
    cloudHint: 'CLOUD_HINT',
    vmHint: 'VM_HINT'
  });
  assert.ok(typeof complexPrompt === 'string');
  assert.ok(complexPrompt.includes('PROJ_CTX'));
  assert.ok(complexPrompt.includes('CLOUD_HINT'));
});

test('prompt-builder: buildGuideContextForAiPrompt returns guide content or empty for non-guide intents', () => {
  const unrelated = buildGuideContextForAiPrompt('how to bake a cake');
  assert.strictEqual(unrelated, '');

  const guideRelated = buildGuideContextForAiPrompt('cách cài đặt Ollama trong TunLink');
  assert.ok(typeof guideRelated === 'string');
});

test('prompt-builder: extractFeedbackTagsFromReply extracts valid feedback blocks', () => {
  const reply = 'Some text before [tunlink-feedback]{"title":"Bug","category":"bug","component":"ui","body":"error","reproSteps":"click","expectedFix":"fix"}[/tunlink-feedback] text after';
  const items = extractFeedbackTagsFromReply(reply);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].title, 'Bug');
});

test('prompt-builder: extractOtpRequestsFromReply extracts valid OTP requests', () => {
  const reply = 'Check [read-otp]{"email":"test@gmail.com","sender":"google"}[/read-otp]';
  const items = extractOtpRequestsFromReply(reply);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].email, 'test@gmail.com');
});

test('prompt-builder: extractPhoneVerifyRequestsFromReply extracts valid phone verification requests', () => {
  const reply = 'Verify [phone-verify]{"email":"test@gmail.com","service":"Gemini","notes":"pls"}[/phone-verify]';
  const items = extractPhoneVerifyRequestsFromReply(reply);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].service, 'Gemini');
});

test('prompt-builder: buildAuthOtpPromptBlock and buildWorklogIncidentPromptBlock handle empty or valid states', () => {
  const authBlock = buildAuthOtpPromptBlock(null, null);
  assert.strictEqual(authBlock, '');

  const worklogBlock = buildWorklogIncidentPromptBlock({ list: () => [] });
  assert.strictEqual(worklogBlock, '');

  const worklogWithErrors = buildWorklogIncidentPromptBlock({
    list: () => [{ status: 'error', title: 'Network failure', nodeName: 'Node1', error: 'timeout' }]
  });
  assert.ok(worklogWithErrors.includes('Network failure'));
});
