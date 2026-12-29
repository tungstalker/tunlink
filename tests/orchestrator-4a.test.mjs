import test from 'node:test';
import assert from 'node:assert/strict';
import * as orchestrator from '../src/orchestrator/index.mjs';
import * as swarm from '../src/swarm.mjs';

const REEXPORTED_SYMBOLS = [
  'buildDirectSystemPrompt',
  'estimateTextTokens',
  'inferContextWindowForLead',
  'buildGuideContextForAiPrompt',
  'makeWorkspaceKey',
  'isGenericConversationTitle',
  'isLowInfoTitle',
  'buildCleanHeuristicTitle',
  'sanitizeGeneratedTitle',
  'filterFallbackRoster',
  'buildAiRoster',
  'normalizePlannedEngine',
  'buildInterAiHandoffBlock',
  'isThirdPartyAuthError',
  'isLocalCapableRosterNode',
  'isCliOrShellFailoverEligible',
  'extractPreferredQuantFromText',
  'MAX_AUTO_CONTINUATIONS',
  'detectTruncatedReply',
  'stitchContinuationText',
  'parseDirectOllamaPullIntent',
  'validateAndNormalizeHuggingFacePullRef',
  'searchHuggingFaceGgufModels',
  'getHostProjectTree',
  'readHostProjectFiles',
  'buildUnifiedFileDiff',
  'applyHostProjectPatches',
  'getHostProjectFileDiff',
  'verifyHostProject',
  'buildAuthOtpPromptBlock'
];

test('src/swarm.mjs re-exports all 30 extracted symbols with strict === parity', () => {
  assert.equal(REEXPORTED_SYMBOLS.length, 30);
  for (const name of REEXPORTED_SYMBOLS) {
    assert.ok(name in orchestrator, `missing ${name} in src/orchestrator/index.mjs`);
    assert.ok(name in swarm, `missing ${name} re-export in src/swarm.mjs`);
    assert.equal(swarm[name], orchestrator[name], `parity mismatch for ${name}`);
  }
});

test('prompt-builder helpers format prompts and extract tags cleanly', () => {
  assert.equal(orchestrator.estimateTextTokens(''), 0);
  assert.equal(orchestrator.estimateTextTokens('Hello, world!'), Math.ceil(13 / 3.2));

  const fastPrompt = orchestrator.buildDirectSystemPrompt({
    nodeName: 'test-node',
    instruction: 'xin chào',
    memoryHint: 'memo',
    cloudHint: 'cloud-secret'
  });
  assert.match(fastPrompt, /test-node/);
  assert.ok(!fastPrompt.includes('cloud-secret'));

  const tags = orchestrator.extractFeedbackTagsFromReply(
    'Done [tunlink-feedback]{"title":"T1","body":"B1"}[/tunlink-feedback]'
  );
  assert.equal(tags.length, 1);
  assert.equal(tags[0].title, 'T1');
});

test('context-and-titles helpers handle context inference, workspace keys, and title sanitation', () => {
  assert.equal(orchestrator.makeWorkspaceKey('host-1', 'proj-a'), 'host-1:proj-a');
  assert.equal(orchestrator.makeWorkspaceKey('', 'proj-a'), '');

  assert.equal(orchestrator.isGenericConversationTitle('Hội thoại mới'), true);
  assert.equal(orchestrator.isGenericConversationTitle('Refactor router'), false);
  assert.equal(orchestrator.isLowInfoTitle('hello!'), true);
  assert.equal(orchestrator.isLowInfoTitle('Tối ưu bộ nhớ GPU'), false);

  assert.equal(orchestrator.sanitizeGeneratedTitle('Title: "Fix build error."'), 'Fix build error');
  assert.equal(orchestrator.sanitizeGeneratedTitle('{"bad": true}'), '');
  assert.match(orchestrator.buildCleanHeuristicTitle('Chào bạn, hãy sửa lỗi build'), /sửa lỗi build/i);

  assert.equal(
    orchestrator.inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gemini-2.5-pro' } }),
    1048576
  );
  assert.equal(
    orchestrator.inferContextWindowForLead({ leadAi: { engine: 'local-ai', model: 'qwen3:8b' } }),
    65536
  );
});

test('roster, handoff, and failover helpers preserve engine normalization and guards', () => {
  assert.equal(orchestrator.normalizePlannedEngine('ollama'), 'local-ai');
  assert.equal(orchestrator.normalizePlannedEngine('bash'), 'shell');
  assert.equal(orchestrator.normalizePlannedEngine('qwen2.5:7b', { models: ['qwen2.5:7b'] }), 'local-ai');

  assert.equal(orchestrator.isThirdPartyAuthError('HTTP 401 unauthorized'), true);
  assert.equal(orchestrator.isThirdPartyAuthError('build passed'), false);

  assert.equal(orchestrator.isCliOrShellFailoverEligible('local-ai', { ok: false }), false);
  assert.equal(orchestrator.isCliOrShellFailoverEligible('claude', { ok: false, output: 'quota exceeded' }), true);

  assert.equal(
    orchestrator.isLocalCapableRosterNode({ online: true, ollamaAvailable: true, models: ['qwen2.5:7b'] }),
    true
  );
  assert.equal(
    orchestrator.isLocalCapableRosterNode({ online: true, deviceType: 'mobile', ollamaAvailable: true, models: ['x'] }),
    false
  );
});

test('hf-pull-intent and host-project-ops helpers behave accurately', () => {
  assert.equal(orchestrator.MAX_AUTO_CONTINUATIONS, 3);
  assert.equal(orchestrator.extractPreferredQuantFromText('tải bản UD-Q4_K_XL nhé'), 'UD-Q4_K_XL');
  assert.equal(orchestrator.detectTruncatedReply('```js\nconst a = 1;'), true);
  assert.equal(orchestrator.detectTruncatedReply('Hoàn tất.'), false);
  assert.equal(
    orchestrator.stitchContinuationText('Hello world, this is a test', 'world, this is a test continuation'),
    'Hello world, this is a test continuation'
  );

  const intent = orchestrator.parseDirectOllamaPullIntent('ollama pull qwen2.5-coder:7b');
  assert.equal(intent?.matched, true);
  assert.equal(intent?.rawRef, 'qwen2.5-coder:7b');

  const diff = orchestrator.buildUnifiedFileDiff('demo.mjs', 'a\nb\n', 'a\nc\n');
  assert.equal(diff.status, 'modified');
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  assert.match(diff.diffText, /-b/);
  assert.match(diff.diffText, /\+c/);
});
