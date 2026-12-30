import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isSemanticallyDuplicateProposal,
  filterAndDedupRoadmapProposals,
  findUndefinedAddedCallsInDiff
} from '../src/evolution/index.mjs';
import { SelfEvolveManager, createWorktreeToolkit } from '../src/self-evolve.mjs';

describe('v5.25.316 Self-Evolve quality guards', () => {
  it('isSemanticallyDuplicateProposal & filterAndDedupRoadmapProposals catch synonym duplicates and keep distinct fixes', () => {
    const failed = 'Implement Robust Fetch Wrapper with Exponential Backoff and Circuit Breaker';
    const synonym = 'Implement Resilient Fetch Wrapper with Circuit Breaker and Exponential Backoff';
    const distinct = 'Fix accessRequestManager.list missing in VM Auth Status API';

    assert.equal(isSemanticallyDuplicateProposal(synonym, [failed]), true);
    assert.equal(isSemanticallyDuplicateProposal(distinct, [failed]), false);

    const { accepted, rejected } = filterAndDedupRoadmapProposals(
      [
        { id: 'p1', title: synonym },
        { id: 'p2', title: distinct },
        { id: 'p3', title: `Khắc phục lỗi: ${distinct}` }
      ],
      [{ id: 'old-1', status: 'failed', title: failed }]
    );

    assert.deepEqual(accepted.map((x) => x.id), ['p2']);
    assert.deepEqual(rejected.map((x) => x.id), ['p1', 'p3']);
  });

  it('findUndefinedAddedCallsInDiff catches undefined bare calls while ignoring globals, declarations, methods, strings & siblings', () => {
    const before = `
function loadSettings() {
  return existingHelper();
}
`;
    const after = `
import { importedFn } from './dep.mjs';
function declaredLater() { return 1; }
const arrowFn = (argFn) => argFn();
function loadSettings() {
  // comment mentioning fakeCommentCall()
  const msg = "string mentioning fakeStringCall()";
  const a = fetch('/api/x');
  const ctrl = new AbortController();
  setTimeout(() => {}, 10);
  const b = obj.unknownMethod();
  const c = safeReadJson(a);
  const d = importedFn();
  const e = declaredLater();
  const f = arrowFn(declaredLater);
  const g = fetchWithRetry('/api/y');
  const h = robustFetch('/api/z');
  return existingHelper(msg, ctrl, b, c, d, e, f, g, h);
}
`;
    const sibling = 'export function safeReadJson(res) { return res.json(); }';
    const undef = findUndefinedAddedCallsInDiff(before, after, { siblingSources: [sibling] });
    assert.deepEqual(undef, ['fetchWithRetry', 'robustFetch']);
  });

  it('createWorktreeToolkit.createNewFile enforces Layer 2/3 policy, LOC cap, non-overwrite & relative import checks', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-newfile-'));
    try {
      const tk = createWorktreeToolkit(tmp);

      const modRes = tk.createNewFile(
        'src/evolution/my-helper.mjs',
        'export function addOne(n) {\n  return Number(n || 0) + 1;\n}\n'
      );
      assert.equal(modRes.ok, true);
      assert.equal(modRes.path, 'src/evolution/my-helper.mjs');

      const pubRes = tk.createNewFile(
        'public/my-helper.js',
        'function myClientHelper(v) {\n  return Boolean(v);\n}\n'
      );
      assert.equal(pubRes.ok, true);

      const rtRes = tk.createRegressionTest(
        'tests/auto-my-helper.test.mjs',
        "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { addOne } from '../src/evolution/my-helper.mjs';\ntest('addOne', () => { assert.equal(addOne(1), 2); });\n"
      );
      assert.equal(rtRes.ok, true);

      assert.throws(() => tk.createNewFile('src/auth.mjs', 'export const x = 1;\n'), /bảo vệ/);
      assert.throws(() => tk.createNewFile('src/server-extra.mjs', 'export const x = 1;\n'), /Layer 2\/3/);
      assert.throws(
        () => tk.createNewFile('src/evolution/my-helper.mjs', 'export const dup = 1;\n'),
        /đã tồn tại/
      );
      assert.throws(
        () => tk.createNewFile('src/evolution/too-big.mjs', Array(405).fill('export const x = 1;').join('\n')),
        /400 LOC/
      );
      assert.throws(
        () => tk.createNewFile('src/evolution/bad-imp.mjs', "import { nope } from './does-not-exist.mjs';\nexport const x = nope;\n"),
        /import file không tồn tại/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('planEvolutionRoadmap bans failed titles in LLM prompt and drops semantic duplicates from LLM output', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-plan-sem-'));
    const roadmapPath = path.join(tmp, 'roadmap.json');
    let capturedPrompt = '';
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-self' }),
        swarm: {
          callNodeAi: async ({ prompt }) => {
            capturedPrompt = prompt;
            return {
              reply: JSON.stringify({
                proposals: [
                  {
                    id: 'prop-dup',
                    title: 'Implement Resilient Fetch Wrapper with Circuit Breaker and Exponential Backoff',
                    priority: 'high',
                    category: 'reliability',
                    files: ['public/app.js'],
                    summary: 'Should be filtered out'
                  },
                  {
                    id: 'prop-real',
                    title: 'Fix accessRequestManager.list missing in VM Auth Status API',
                    priority: 'high',
                    category: 'reliability',
                    files: ['src/routes/vm-routes.mjs'],
                    summary: 'Small concrete bug fix'
                  }
                ]
              })
            };
          }
        }
      });
      mgr.saveRoadmap({
        updatedAt: new Date().toISOString(),
        proposals: [{
          id: 'old-fail',
          title: 'Implement Robust Fetch Wrapper with Exponential Backoff and Circuit Breaker',
          priority: 'high',
          category: 'reliability',
          files: [],
          summary: 'Previously failed',
          status: 'failed'
        }]
      }, roadmapPath);

      const out = await mgr.planEvolutionRoadmap({
        bugTracker: { listBugs: () => [] },
        roadmapPath,
        enableWebResearch: false
      });

      assert.equal(out.ok, true);
      assert.match(capturedPrompt, /CẤM đề xuất lại các đề tài đã thất bại/);
      assert.match(capturedPrompt, /Robust Fetch Wrapper/);
      assert.match(capturedPrompt, /ƯU TIÊN đề xuất NHỎ, CỤ THỂ/);
      const pending = out.roadmap.proposals.filter((p) => p.status === 'pending');
      assert.deepEqual(pending.map((p) => p.id), ['prop-real']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
