import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SPLASH_TEMPERATURE,
  DEFAULT_SPLASH_TOP_P,
  DEFAULT_SPLASH_REASONING_EFFORT,
  MIN_THINKING_MAX_TOKENS,
  buildOpenAiChatPayload,
  callOpenAiEngineChat,
  redactAuthHeaders,
  EngineSlotAccountant,
  makeEngineSlotKey
} from '../src/orchestrator/index.mjs';

test('Splash payload enforces explicit temperature, top_p, reasoning_effort default "none" and thinking max_tokens >= 1024', () => {
  const def = buildOpenAiChatPayload({ model: 'Qwen4-35B-A3B', prompt: 'hello' });
  assert.equal(def.temperature, DEFAULT_SPLASH_TEMPERATURE);
  assert.equal(def.top_p, DEFAULT_SPLASH_TOP_P);
  assert.equal(def.reasoning_effort, DEFAULT_SPLASH_REASONING_EFFORT);
  assert.equal(def.reasoning_effort, 'none');

  const thinkSmall = buildOpenAiChatPayload({ model: 'Qwen4-35B-A3B', prompt: 'deep', think: true, max_tokens: 128 });
  assert.equal(thinkSmall.reasoning_effort, 'medium');
  assert.equal(thinkSmall.max_tokens, MIN_THINKING_MAX_TOKENS);
  assert.ok(thinkSmall.max_tokens >= 1024);
});

test('callOpenAiEngineChat retries once on empty finish_reason=length and never returns empty silently', async () => {
  const calls = [];
  const res = await callOpenAiEngineChat({
    baseUrl: 'http://100.64.10.20:8000',
    getApiKey: () => 'call-time-secret-abc',
    model: 'Qwen4-35B-A3B',
    prompt: 'plan',
    think: true,
    max_tokens: 512,
    fetchFn: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ auth: init.headers.Authorization, body });
      if (calls.length === 1) {
        return {
          ok: true, status: 200,
          text: async () => JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] })
        };
      }
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ model: 'Qwen4-35B-A3B', choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] })
      };
    }
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].auth, 'Bearer call-time-secret-abc');
  assert.equal(calls[0].body.max_tokens, 1024);
  assert.ok(calls[1].body.max_tokens >= 2048);
  assert.equal(res.reply, 'done');
  assert.equal(res.retriedForLength, true);

  // If retry also returns empty length -> throws explicit EMPTY_LENGTH_TRUNCATION
  await assert.rejects(
    () => callOpenAiEngineChat({
      baseUrl: 'http://100.64.10.20:8000',
      model: 'Qwen4-35B-A3B',
      prompt: 'loop',
      fetchFn: async () => ({
        ok: true, status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] })
      })
    }),
    (err) => err.code === 'EMPTY_LENGTH_TRUNCATION'
  );

  // Error path redacts Authorization/key via single choke point
  await assert.rejects(
    () => callOpenAiEngineChat({
      baseUrl: 'http://100.64.10.20:8000',
      apiKey: 'secret-token-leak-test',
      model: 'Qwen4-35B-A3B',
      prompt: 'err',
      fetchFn: async () => ({
        ok: false, status: 401,
        text: async () => 'Invalid Authorization: Bearer secret-token-leak-test'
      })
    }),
    (err) => !err.message.includes('secret-token-leak-test') && err.message.includes('[REDACTED]')
  );
  assert.ok(redactAuthHeaders('Bearer abc12345').includes('[REDACTED]'));
});

test('EngineSlotAccountant isolates quotas by (node_id, engine_type, endpoint)', async () => {
  const slots = new EngineSlotAccountant();
  assert.notEqual(
    makeEngineSlotKey('mac-1', 'splash', 'http://100.64.10.20:8000/v1'),
    makeEngineSlotKey('mac-1', 'ollama', 'http://100.64.10.20:11434')
  );

  let ollamaStartedWhileSplashBusy = false;
  let splashActivePeak = 0;

  const splashTask = slots.run(
    { nodeId: 'mac-1', engineType: 'splash', endpoint: 'http://100.64.10.20:8000/v1', limit: 2 },
    async () => {
      splashActivePeak = Math.max(splashActivePeak, slots.getActiveCount({ nodeId: 'mac-1', engineType: 'splash', endpoint: 'http://100.64.10.20:8000/v1' }));
      await new Promise((r) => setTimeout(r, 40));
      return 'splash-ok';
    }
  );
  const ollamaTask = slots.run(
    { nodeId: 'mac-1', engineType: 'ollama', endpoint: 'http://100.64.10.20:11434', limit: 1 },
    async () => {
      const spActive = slots.getActiveCount({ nodeId: 'mac-1', engineType: 'splash', endpoint: 'http://100.64.10.20:8000/v1' });
      ollamaStartedWhileSplashBusy = spActive >= 1;
      return 'ollama-ok';
    }
  );
  const [r1, r2] = await Promise.all([splashTask, ollamaTask]);
  assert.equal(r1, 'splash-ok');
  assert.equal(r2, 'ollama-ok');
  assert.equal(ollamaStartedWhileSplashBusy, true);
  assert.equal(splashActivePeak, 1);
  assert.equal(slots.getNodeActiveTotal('mac-1'), 0);
});
