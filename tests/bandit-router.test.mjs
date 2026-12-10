import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BanditRouter } from '../src/bandit-router.mjs';
import { selectBestLocalModelAcrossMesh } from '../src/autonomous-router.mjs';

function makeDeterministicRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('BanditRouter converges over 100 simulated turns toward higher-win model while exploring', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-bandit-test-'));
  try {
    const rng = makeDeterministicRng(1337);
    const router = new BanditRouter({ dataDir: tmpDir });

    const candidates = [
      { nodeId: 'node-1', nodeName: 'GPU-Box', runtime: 'ollama', model: 'strong-coder:14b', score: 60 },
      { nodeId: 'node-1', nodeName: 'GPU-Box', runtime: 'ollama', model: 'weak-coder:7b', score: 60 }
    ];

    const counts = { 'strong-coder:14b': 0, 'weak-coder:7b': 0 };
    let explorationCount = 0;

    for (let i = 0; i < 100; i++) {
      const pick = router.selectCandidate({
        taskCategory: 'coding',
        candidates,
        rng
      });
      assert.ok(pick.chosen);
      assert.match(pick.reason, /Thompson Sampling|Tự học/);
      if (pick.explorationUsed) explorationCount += 1;

      const model = pick.chosen.model;
      counts[model] += 1;
      const winProb = model === 'strong-coder:14b' ? 0.9 : 0.25;
      const won = rng() < winProb;

      router.observeSignal({
        taskCategory: 'coding',
        nodeId: 'node-1',
        runtime: 'ollama',
        model,
        userVote: won ? 'up' : 'down',
        error: won ? null : (i % 5 === 0 ? 'context length exceeded' : null)
      });
    }

    assert.ok(counts['strong-coder:14b'] > counts['weak-coder:7b'] * 2, `Expected convergence on strong-coder, got ${JSON.stringify(counts)}`);
    assert.ok(explorationCount > 0, 'Thompson Sampling should still explore at least once during uncertainty');

    // Dynamic context adjustment increases numCtx after context errors
    const ctxRec = router.recommendDynamicContext({
      model: 'strong-coder:14b',
      nodeId: 'node-1',
      taskCategory: 'coding',
      requestedCtx: 8192,
      vramGb: 16
    });
    assert.ok(ctxRec.numCtx >= 8192);

    // Integration with selectBestLocalModelAcrossMesh
    const meshPick = selectBestLocalModelAcrossMesh({
      instruction: 'Fix Node.js unit test bug',
      roster: [
        {
          nodeId: 'node-1',
          nodeName: 'GPU-Box',
          isSelf: true,
          online: true,
          ollamaAvailable: true,
          activeModel: 'weak-coder:7b',
          vramGb: 16,
          models: ['strong-coder:14b', 'weak-coder:7b']
        }
      ],
      rotation: { enabled: true, mode: 'bandit_adaptive', allowCrossNode: true },
      banditRouter: router
    });
    assert.equal(meshPick.category, 'coding');
    assert.equal(meshPick.recommended?.model, 'strong-coder:14b');

    // Reset clears learned observations
    const resetRes = router.resetState();
    assert.equal(resetRes.totalObservations, 0);
    assert.deepEqual(resetRes.byCategory, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
