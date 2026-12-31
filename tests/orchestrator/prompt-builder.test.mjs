import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

test('buildDirectSystemPrompt returns valid prompt for simple and coding modes', () => {
  const promptSimple = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'hi',
    activeNumCtx: 4096
  });
  assert.strictEqual(typeof promptSimple, 'string');
  assert.ok(promptSimple.length > 0);

  const promptCoding = buildDirectSystemPrompt({
    nodeName: 'TestNode',
    instruction: 'refactor code',
    projectId: 'proj-123'
  });
  assert.strictEqual(typeof promptCoding, 'string');
  assert.ok(promptCoding.includes('TestNode'));
});

test('buildGuideContextForAiPrompt returns empty for unrelated instructions and loads guide when matched', () => {
  const unrelated = buildGuideContextForAiPrompt('abcxyz random query');
  assert.strictEqual(unrelated, '');

  const related = buildGuideContextForAiPrompt('hướng dẫn cài đặt cấu hình ollama');
  assert.strictEqual(typeof related, 'string');
});

extractFeedbackTagsFromReply
test('extractFeedbackTagsFromReply parses feedback blocks', () => {
  const reply = 'Here is your answer.\n[tunlink-feedback]{"title":"Bug fix","category":"bug","component":"ui","body":"Crash","reproSteps":"click","expectedFix":"fix"}[/tunlink-feedback]';
  const tags = extractFeedbackTagsFromReply(reply);
  assert.strictEqual(tags.length, 1);
  assert.strictEqual(tags[0].title, 'Bug fix');
});

test('extractOtpRequestsFromReply and extractPhoneVerifyRequestsFromReply parse correctly', () => {
  const otpReply = '[read-otp]{"email":"test@gmail.com","sender":"google"}[/read-otp]';
  const otps = extractOtpRequestsFromReply(otpReply);
  assert.strictEqual(otps.length, 1);
  assert.strictEqual(otps[0].email, 'test@gmail.com');

  const phoneReply = '[phone-verify]{"email":"test@gmail.com","service":"CLI"}[/phone-verify]';
  const phones = extractPhoneVerifyRequestsFromReply(phoneReply);
  assert.strictEqual(phones.length, 1);
  assert.strictEqual(phones[0].service, 'CLI');
});

test('buildAuthOtpPromptBlock and buildWorklogIncidentPromptBlock handle empty or valid structures', () => {
  const authBlock = buildAuthOtpPromptBlock(null, null);
  assert.strictEqual(typeof authBlock, 'string');

  const mockWorklog = {
    list: () => [
      { status: 'error', title: 'DB Crash', nodeName: 'Node1', error: 'Connection lost' }
    ]
  };
  const incidentBlock = buildWorklogIncidentPromptBlock(mockWorklog);
  assert.strictEqual(typeof incidentBlock, 'string');
  assert.ok(incidentBlock.includes('DB Crash'));
});
