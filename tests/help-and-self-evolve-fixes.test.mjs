import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HelpRequestManager } from '../src/help-requests.mjs';
import {
  HELP_RESPONSE_MAX_CHARS,
  normalizeHelpResponseText,
  respondToHelpRequest,
  handleHelpRoutes
} from '../src/routes/index.mjs';
import {
  scanRelativeImportSpecifiers,
  precheckTestRelativeImports,
  validateNewWorktreeFile,
  classifyPatchFailureReason,
  formatZeroAppliedEditsReport,
  buildEvolutionEscalationPayload,
  findMatchingPendingEscalation,
  upsertEvolutionEscalation,
  runSmokeAndTargetedTests
} from '../src/evolution/index.mjs';
import { createWorktreeToolkit } from '../src/self-evolve.mjs';

function makeLongMarkdownPayload(targetChars = 18500) {
  const header = [
    '# Kế hoạch thực thi chi tiết',
    '',
    'Dùng `fetchWrapper` với `AbortController` và backoff:',
    '',
    '```js',
    'export async function fetchWithBackoff(url, opts = {}) {',
    '  return fetch(url, opts);',
    '}',
    '```',
    ''
  ].join('\n');
  const stepBlock = [
    '## Bước kiểm chứng',
    '- Kiểm tra `response.ok` và `status`',
    '- Giữ nguyên ký tự xuống dòng và dấu backtick ```inline```',
    ''
  ].join('\n');
  let body = header;
  let i = 1;
  while (body.length < targetChars) {
    body += `### Mục ${i}\n${stepBlock}\n`;
    i += 1;
  }
  return `${body.trimEnd()}\n\`\`\`\n// EOF marker\n\`\`\``;
}

describe('v5.25.330 Help Request paste limit (>16k chars), markdown preservation & UI rules', () => {
  it('HELP_RESPONSE_MAX_CHARS >= 16000 and normalizeHelpResponseText preserves newlines and backticks', () => {
    assert.ok(HELP_RESPONSE_MAX_CHARS >= 16000);
    const sample = 'Dòng 1\r\n```js\r\nconst x = `hello`;\r\n```\r\nDòng cuối';
    const norm = normalizeHelpResponseText(sample);
    assert.equal(norm, 'Dòng 1\n```js\nconst x = `hello`;\n```\nDòng cuối');
  });

  it('respondToHelpRequest & POST /api/help-requests/:id/respond preserve >2000 and >16000 char markdown verbatim', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-help-long-'));
    try {
      const resumedTexts = [];
      const mgr = new HelpRequestManager({
        dataDir: tmp,
        resumer: async (item, opts) => {
          resumedTexts.push({ itemText: item.responseText, optText: opts.responseText });
          return { ok: true, resumedJobId: 'job-resume-1' };
        }
      });

      const created = mgr.create({
        title: 'Need long implementation plan',
        kind: 'ai_advice',
        attemptedSteps: [
          'Checked MCP memory and project context',
          'Attempted repair and node failover retry',
          'Performed web research lookup'
        ],
        autonomousGate: { checkedMemory: true, triedRepairOrFailover: true, triedWebResearch: true }
      });

      const payload2500 = makeLongMarkdownPayload(2600);
      assert.ok(payload2500.length > 2000);
      const out1 = await respondToHelpRequest(mgr, created.id, { responseText: payload2500, saveToMemory: false });
      assert.equal(out1.item.responseText, payload2500);
      assert.equal(resumedTexts[0].optText, payload2500);
      assert.equal(resumedTexts[0].itemText, payload2500);

      // Now test > 16,000 chars through handleHelpRoutes HTTP handler
      const created2 = mgr.create({
        title: 'Need very long architecture plan',
        kind: 'ai_advice',
        attemptedSteps: [
          'Checked MCP memory and project context',
          'Attempted repair and node failover retry',
          'Performed web research lookup'
        ],
        autonomousGate: { checkedMemory: true, triedRepairOrFailover: true, triedWebResearch: true }
      });
      const payload18k = makeLongMarkdownPayload(18500);
      assert.ok(payload18k.length > 16000);

      let sentStatus = 0;
      let sentBody = null;
      const handled = await handleHelpRoutes(
        { method: 'POST', headers: {} },
        {},
        {
          phase: 'auth',
          pathname: `/api/help-requests/${created2.id}/respond`,
          helpRequests: mgr,
          readJsonBody: async () => ({ responseText: payload18k, saveToMemory: false }),
          sendJson: (_res, status, data) => {
            sentStatus = status;
            sentBody = data;
          }
        }
      );

      assert.equal(handled, true);
      assert.equal(sentStatus, 200);
      assert.equal(sentBody.ok, true);
      assert.equal(sentBody.item.responseText.length, payload18k.length);
      assert.equal(sentBody.item.responseText, payload18k);
      assert.equal(mgr.get(created2.id).responseText, payload18k);
      assert.equal(resumedTexts[1].optText, payload18k);
      assert.equal(resumedTexts[1].itemText, payload18k);

      // Verify persistence on disk
      const reloaded = new HelpRequestManager({ dataDir: tmp });
      assert.equal(reloaded.get(created2.id).responseText, payload18k);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('v5.25.330 Self-Evolve import pre-check, new-file patcher & zero-edit diagnostics', () => {
  it('scanRelativeImportSpecifiers ignores comments and extracts static/dynamic/require relative imports', () => {
    const src = [
      "// import { ignored } from '../public/ignored.js';",
      "/* export * from './also-ignored.mjs'; */",
      "import test from 'node:test';",
      "import { a } from '../public/fetch-wrapper.js';",
      "export { b } from '../src/utils/fetchWrapper.mjs?v=1';",
      "const c = await import('./dynamic-mod.mjs#hash');",
      "const d = require('../legacy/helper.cjs');"
    ].join('\n');
    const specs = scanRelativeImportSpecifiers(src);
    assert.deepEqual(specs.sort(), [
      '../legacy/helper.cjs',
      '../public/fetch-wrapper.js',
      '../src/utils/fetchWrapper.mjs',
      './dynamic-mod.mjs'
    ]);
  });

  it('precheckTestRelativeImports detects missing modules before running node --test', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-precheck-'));
    try {
      fs.mkdirSync(path.join(tmp, 'tests'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src', 'evolution'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'evolution', 'real.mjs'), 'export const ok = 1;\n', 'utf8');
      const testRel = 'tests/auto-fetch.test.mjs';
      fs.writeFileSync(
        path.join(tmp, testRel),
        [
          "// import { commented } from '../public/non-existent.js';",
          "import { ok } from '../src/evolution/real.mjs';",
          "import { wrap } from '../public/fetch-wrapper.js';",
          "import { fw } from '../src/utils/fetchWrapper.mjs';"
        ].join('\n'),
        'utf8'
      );

      const pre = precheckTestRelativeImports({ worktreeDir: tmp, testRelPath: testRel });
      assert.equal(pre.ok, false);
      assert.equal(pre.checkedCount, 3);
      assert.deepEqual(
        pre.missing.map((m) => m.specifier).sort(),
        ['../public/fetch-wrapper.js', '../src/utils/fetchWrapper.mjs']
      );
      assert.match(pre.error, /public\/fetch-wrapper\.js/);
      assert.match(pre.error, /src\/utils\/fetchWrapper\.mjs/);

      // runSmokeAndTargetedTests must fail fast on pre-check without crashing on node --test
      const gateRun = runSmokeAndTargetedTests({ worktreeDir: tmp, testFiles: [testRel] });
      assert.equal(gateRun.ok, false);
      assert.match(gateRun.error, /Pre-check import FAIL/);

      // createWorktreeToolkit.createRegressionTest rejects missing imports
      const tk = createWorktreeToolkit(tmp);
      assert.throws(
        () => tk.createRegressionTest('tests/auto-missing.test.mjs', "import { x } from '../src/utils/nope.mjs';\nexport const y = x;\n"),
        /import file không tồn tại/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validateNewWorktreeFile allows Layer 2/3 <=400 LOC and blocks Layer 1, protected, >400 LOC, barrel/deep-import', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-newmod-'));
    try {
      fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'scripts', 'check-boundaries.mjs'), '// stub\n', 'utf8');
      fs.mkdirSync(path.join(tmp, 'src', 'evolution'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'evolution', 'index.mjs'), 'export {};\n', 'utf8');
      fs.mkdirSync(path.join(tmp, 'src', 'routing'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'routing', 'index.mjs'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(tmp, 'src', 'routing', 'internal.mjs'), 'export const x = 1;\n', 'utf8');

      // Valid Layer 2 domain helper
      const okDomain = validateNewWorktreeFile({
        worktreeDir: tmp,
        relPath: 'src/evolution/fetch-helper.mjs',
        content: "import {} from '../routing/index.mjs';\nexport function helper() { return true; }\n"
      });
      assert.equal(okDomain.ok, true);
      assert.equal(okDomain.barrelPath, 'src/evolution/index.mjs');

      // Valid Layer 3 public JS file
      const okPublic = validateNewWorktreeFile({
        worktreeDir: tmp,
        relPath: 'public/fetch-wrapper.js',
        content: 'window.fetchWrapper = function (u, o) { return fetch(u, o); };\n'
      });
      assert.equal(okPublic.ok, true);

      // Blocked Layer 1 frozen kernel
      const blkL1 = validateNewWorktreeFile({
        worktreeDir: tmp,
        relPath: 'src/auth.mjs',
        content: 'export const hack = true;\n'
      });
      assert.equal(blkL1.ok, false);
      assert.equal(blkL1.code, 'BLOCKED_LAYER1');

      // Blocked protected path
      const blkEnv = validateNewWorktreeFile({
        worktreeDir: tmp,
        relPath: '.env.local',
        content: 'SECRET=1\n'
      });
      assert.equal(blkEnv.ok, false);
      assert.equal(blkEnv.code, 'BLOCKED_LAYER1');

      // Blocked > 400 LOC
      const blkLoc = validateNewWorktreeFile({
        worktreeDir: tmp,
        relPath: 'src/evolution/huge.mjs',
        content: Array.from({ length: 405 }, (_, i) => `export const v${i} = ${i};`).join('\n')
      });
      assert.equal(blkLoc.ok, false);
      assert.equal(blkLoc.code, 'LOC_LIMIT');

      // Blocked deep import across domains
      const blkDeep = validateNewWorktreeFile({
        worktreeDir: tmp,
        relPath: 'src/evolution/bad-deep.mjs',
        content: "import { x } from '../routing/internal.mjs';\nexport const y = x;\n"
      });
      assert.equal(blkDeep.ok, false);
      assert.equal(blkDeep.code, 'BARREL_OR_DEEP_IMPORT');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('formatZeroAppliedEditsReport distinguishes anchor mismatch vs guard/tier block vs missing import', () => {
    const f1 = classifyPatchFailureReason({
      stage: 'edit',
      path: 'public/app.js',
      reason: 'Không tìm thấy đoạn mã gốc khớp chính xác trong public/app.js'
    });
    const f2 = classifyPatchFailureReason({
      stage: 'newFile',
      path: 'src/auth.mjs',
      error: 'File được bảo vệ (Layer 1), AI tự sửa không được phép tạo/ghi đè: src/auth.mjs',
      code: 'BLOCKED_LAYER1'
    });
    const f3 = classifyPatchFailureReason({
      stage: 'regressionTest',
      path: 'tests/auto-fetch.test.mjs',
      error: 'Regression test import file không tồn tại: ../public/fetch-wrapper.js',
      code: 'MISSING_IMPORT_MODULE'
    });

    assert.equal(f1.category, 'ANCHOR_MISMATCH');
    assert.equal(f2.category, 'LAYER1_OR_GUARD_BLOCKED');
    assert.equal(f3.category, 'MISSING_IMPORT_MODULE');

    const report = formatZeroAppliedEditsReport([f1, f2, f3]);
    assert.equal(report.summaryByCategory.ANCHOR_MISMATCH, 1);
    assert.equal(report.summaryByCategory.LAYER1_OR_GUARD_BLOCKED, 1);
    assert.equal(report.summaryByCategory.MISSING_IMPORT_MODULE, 1);
    assert.match(report.error, /lệch anchor: 1/);
    assert.match(report.error, /bị guard\/tier chặn: 1/);
    assert.match(report.error, /thiếu module import: 1/);
    assert.equal(report.logs.length, 3);
  });
});

describe('v5.25.330 Escalation deduplication bridge', () => {
  it('merges duplicate pending escalation cards for the same goal with different issue IDs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-esc-dedup-'));
    try {
      const mgr = new HelpRequestManager({ dataDir: tmp });
      const goal = 'Implement robust fetch wrapper with exponential backoff and circuit breaker';

      const payload1 = buildEvolutionEscalationPayload({
        taskKey: 'iss-a3a0c0e2',
        title: `Self-Evolve Escalation: ${goal}`,
        taskGoal: goal,
        changedFiles: ['public/app.js'],
        gateResult: { decision: 'TEST_FAIL', tier: 2, summary: 'ERR_MODULE_NOT_FOUND ../public/fetch-wrapper.js' },
        attemptedSteps: ['Round 1 attempted creating test for iss-a3a0c0e2']
      });
      const r1 = upsertEvolutionEscalation(mgr, payload1, { issueId: 'iss-a3a0c0e2' });
      assert.equal(r1.created, true);
      assert.equal(r1.merged, false);
      assert.equal(mgr.counts().pending, 1);

      const payload2 = buildEvolutionEscalationPayload({
        taskKey: 'iss-e3dc4d8a',
        title: 'Self-Evolve Policy Escalation: Implement resilient fetch wrapper with circuit breaker and exponential backoff',
        taskGoal: goal,
        changedFiles: ['src/utils/fetchWrapper.mjs'],
        gateResult: { decision: 'TEST_FAIL', tier: 2, summary: 'Không áp dụng được đoạn edit nào — lệch anchor: 1' },
        attemptedSteps: ['Round 2 attempted patch for iss-e3dc4d8a']
      });
      assert.ok(findMatchingPendingEscalation(mgr, payload2));

      const r2 = upsertEvolutionEscalation(mgr, payload2, { issueId: 'iss-e3dc4d8a' });
      assert.equal(r2.created, false);
      assert.equal(r2.merged, true);
      assert.equal(r2.item.id, r1.item.id);
      assert.equal(mgr.counts().pending, 1);

      const updated = mgr.get(r1.item.id);
      assert.match(updated.detail, /iss-a3a0c0e2/);
      assert.match(updated.detail, /iss-e3dc4d8a/);
      assert.match(updated.blockerError, /lệch anchor/);
      assert.ok(updated.attemptedSteps.some((s) => s.includes('iss-a3a0c0e2')));
      assert.ok(updated.attemptedSteps.some((s) => s.includes('iss-e3dc4d8a')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
