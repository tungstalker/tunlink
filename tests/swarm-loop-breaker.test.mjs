// Tests for SwarmLoopBreaker & External API /v1/chat/completions loop protection.
// Run: node --test tests/swarm-loop-breaker.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import {
  normalizeTurnSignature,
  classifyTurnSignal,
  buildOpenAiLoopBreakResponse,
  SwarmLoopBreaker
} from '../src/swarm-loop-breaker.mjs';
import { ExternalApiManager } from '../src/external-api.mjs';

function makeMockRes() {
  const res = new EventEmitter();
  res.statusCode = 0;
  res.headers = {};
  res.body = '';
  res.writeHead = (code, headers = {}) => {
    res.statusCode = code;
    res.headers = { ...res.headers, ...headers };
  };
  res.write = (chunk) => { res.body += String(chunk); };
  res.end = (chunk = '') => { res.body += String(chunk); res.ended = true; };
  return res;
}

test('loop-breaker: normalizes volatile timestamps/durations/hex and classifies signals', () => {
  const a = '2026-12-27T12:03:40.123Z pid=556377 duration 42.1s abcdef1234567890 git log';
  const b = '2026-12-27T12:09:32.999Z pid=999999 duration 58.9s fedcba0987654321 git log';
  assert.equal(normalizeTurnSignature(a), normalizeTurnSignature(b));
  assert.equal(classifyTurnSignal('Successfully wrote to src/app.mjs and tests pass').isProgress, true);
  assert.equal(classifyTurnSignal('/bin/bash: line 1: gh: command not found').isReadOnlyOrError, true);
});

test('loop-breaker: stops real-world NIGHT-PLAN/git log cycle and escalates to hard_block (429)', () => {
  let now = 1_770_000_000_000;
  const lb = new SwarmLoopBreaker({ maxSameTurn: 3, maxCycleLen: 4, minCycleRepeats: 2, maxSyntheticStops: 2, clock: () => now });
  const caller = 'key1::192.168.34.191::qwen4:35b-a3b';

  const nightPlan = [{ role: 'tool', content: 'NIGHT-PLAN — TunLink 26->27/12/2026 (hoàn tất 07:45) QA đêm XANH' }];
  const gitLog = [{ role: 'tool', content: '89cb9d2 v5.25.147: sync login page version badge with package.json' }];

  // A, B, A, B triggers CYCLE_LOOP on 4th turn.
  assert.equal(lb.check({ callerKey: caller, messages: nightPlan }).allow, true);
  assert.equal(lb.check({ callerKey: caller, messages: gitLog }).allow, true);
  assert.equal(lb.check({ callerKey: caller, messages: nightPlan }).allow, true);
  const tripped = lb.check({ callerKey: caller, messages: gitLog });
  assert.equal(tripped.allow, false);
  assert.equal(tripped.action, 'synthetic_stop');
  assert.equal(tripped.code, 'CYCLE_LOOP');

  // 2nd ignored call in cooldown still gets synthetic_stop; 3rd escalates to hard_block.
  assert.equal(lb.check({ callerKey: caller, messages: nightPlan }).action, 'synthetic_stop');
  assert.equal(lb.check({ callerKey: caller, messages: gitLog }).action, 'hard_block');

  // Cooldown expiry restores normal operation.
  now += 6 * 60_000;
  assert.equal(lb.check({ callerKey: caller, messages: [{ role: 'user', content: 'Run unit tests for auth module now' }] }).allow, true);
});

test('loop-breaker: detects exact repeats and 8-turn read-only/error stagnation, never blocks productive turns', () => {
  const lb = new SwarmLoopBreaker({ maxSameTurn: 3, maxStagnantTurns: 8 });

  // Exact repeat (3x).
  const sameMsg = [{ role: 'tool', content: '/bin/bash: line 1: gh: command not found' }];
  assert.equal(lb.check({ callerKey: 'c-exact', messages: sameMsg }).allow, true);
  assert.equal(lb.check({ callerKey: 'c-exact', messages: sameMsg }).allow, true);
  assert.equal(lb.check({ callerKey: 'c-exact', messages: sameMsg }).code, 'EXACT_TURN_LOOP');

  // 8 distinct read-only/error turns trigger STAGNATION_LOOP.
  for (let i = 1; i <= 7; i++) {
    const r = lb.check({ callerKey: 'c-stag', messages: [{ role: 'tool', content: `error: missing target module part ${i}` }] });
    assert.equal(r.allow, true);
  }
  const stag = lb.check({ callerKey: 'c-stag', messages: [{ role: 'tool', content: 'error: missing target module part 8' }] });
  assert.equal(stag.allow, false);
  assert.equal(stag.code, 'STAGNATION_LOOP');

  // Productive coding turns pass cleanly.
  for (let i = 1; i <= 10; i++) {
    const r = lb.check({ callerKey: 'c-good', messages: [{ role: 'tool', content: `Successfully wrote file module-${i}.mjs and tests pass` }] });
    assert.equal(r.allow, true);
  }

  // Short generic messages do not trip exact loop.
  for (let i = 1; i <= 5; i++) {
    assert.equal(lb.check({ callerKey: 'c-short', messages: [{ role: 'user', content: 'ok' }] }).allow, true);
  }
});

test('loop-breaker: builds valid OpenAI JSON and SSE stop responses with no tool_calls', () => {
  const jsonRes = buildOpenAiLoopBreakResponse({ model: 'qwen4:35b-a3b', reason: 'CYCLE_LOOP', detail: 'stop loop', stream: false });
  assert.equal(jsonRes.choices[0].finish_reason, 'stop');
  assert.equal(jsonRes.choices[0].message.tool_calls, undefined);
  assert.match(jsonRes.choices[0].message.content, /^\[TunLink Loop-Breaker\]/);

  const sseRes = buildOpenAiLoopBreakResponse({ model: 'qwen4:35b-a3b', reason: 'CYCLE_LOOP', detail: 'stop loop', stream: true });
  assert.match(sseRes, /^data: \{/);
  assert.match(sseRes, /"finish_reason":"stop"/);
  assert.match(sseRes, /data: \[DONE\]\n\n$/);
});

test('loop-breaker: ExternalApiManager.handleChatCompletions short-circuits stream & non-stream loops without calling AI', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-lb-'));
  try {
    const mgr = new ExternalApiManager({ dataDir: dir });
    const lb = new SwarmLoopBreaker({ maxSameTurn: 2, maxSyntheticStops: 1 });
    const key = { id: 'k-test', name: 'Test', scopeType: 'node', routingMode: 'auto', allowedModels: ['*'] };
    const repeatedBody = {
      model: 'qwen4:35b-a3b',
      stream: false,
      messages: [{ role: 'user', content: 'NIGHT-PLAN read and check git log again please' }]
    };

    // Prime 1st turn directly in breaker so 2nd request through gateway trips immediately.
    lb.check({ callerKey: 'k-test::192.168.34.191::qwen4:35b-a3b', messages: repeatedBody.messages });

    const resJson = makeMockRes();
    await mgr.handleChatCompletions({
      key,
      body: repeatedBody,
      req: { headers: {} },
      res: resJson,
      clientIp: '192.168.34.191',
      deps: { config: { nodeName: 'test' }, loopBreaker: lb }
    });
    assert.equal(resJson.statusCode, 200);
    assert.equal(resJson.headers['X-TunLink-Loop-Breaker'], 'tripped');
    const parsed = JSON.parse(resJson.body);
    assert.equal(parsed.choices[0].finish_reason, 'stop');
    assert.match(parsed.choices[0].message.content, /TunLink Loop-Breaker/);

    // Next ignored request escalates to HTTP 429 hard_block.
    const res429 = makeMockRes();
    await mgr.handleChatCompletions({
      key,
      body: { ...repeatedBody, stream: true },
      req: { headers: {} },
      res: res429,
      clientIp: '192.168.34.191',
      deps: { config: { nodeName: 'test' }, loopBreaker: lb }
    });
    assert.equal(res429.statusCode, 429);
    assert.equal(res429.headers['X-TunLink-Loop-Breaker'], 'cooldown');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});
