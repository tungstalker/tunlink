#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { enforceNoLiesGate, parseNodeTestSummary } from '../src/verification-harness.mjs';

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const testArgIdx = args.indexOf('--tests');
const customTests = testArgIdx >= 0 && args[testArgIdx + 1]
  ? args[testArgIdx + 1].split(',').map((s) => s.trim()).filter(Boolean)
  : [];
const filesArgIdx = args.indexOf('--files');
const customFiles = filesArgIdx >= 0 && args[filesArgIdx + 1]
  ? args[filesArgIdx + 1].split(',').map((s) => s.trim()).filter(Boolean)
  : [];

const CORE_FILES = [
  'src/server.mjs',
  'src/swarm.mjs',
  'src/self-evolve.mjs',
  'src/dev-worktree.mjs',
  'src/verification-harness.mjs',
  'public/app.js',
  'public/chat.js',
  'public/index.html'
];

async function run() {
  const startedAt = Date.now();
  const checks = [];

  // 1. Version sync check
  let versionOk = true;
  let versionDetail = '';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const srv = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
    const m = srv.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
    const srvVer = m ? m[1] : '';
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const hm = html.match(/<span id="login-version"[^>]*>v([^<]+)<\/span>/);
    const bm = html.match(/<span id="badge-version"[^>]*>v([^<]+)<\/span>/);
    const htmlVer = hm ? hm[1] : '';
    const badgeVer = bm ? bm[1] : '';
    if (!pkg.version || pkg.version !== srvVer || (htmlVer && htmlVer !== pkg.version) || (badgeVer && badgeVer !== pkg.version)) {
      versionOk = false;
      versionDetail = `mismatch: package.json=${pkg.version} vs server=${srvVer} vs login=${htmlVer} vs badge=${badgeVer}`;
    } else {
      versionDetail = `synced at v${pkg.version}`;
    }
  } catch (err) {
    versionOk = false;
    versionDetail = err.message;
  }
  checks.push({ label: 'version-sync', kind: 'syntax', command: 'version-sync', ok: versionOk, exitCode: versionOk ? 0 : 1, output: versionDetail });

  // 2. Syntax check
  const syntaxTargets = Array.from(new Set([...CORE_FILES, ...customFiles])).filter((rel) => fs.existsSync(path.join(ROOT, rel)));
  for (const rel of syntaxTargets) {
    if (/\.json$/i.test(rel)) {
      try {
        JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
        checks.push({ label: `json:${rel}`, kind: 'syntax', command: `JSON.parse(${rel})`, ok: true, exitCode: 0, output: 'valid' });
      } catch (err) {
        checks.push({ label: `json:${rel}`, kind: 'syntax', command: `JSON.parse(${rel})`, ok: false, exitCode: 1, output: err.message });
      }
      continue;
    }
    if (!/\.(?:mjs|js|cjs)$/i.test(rel)) continue;
    try {
      await execFileAsync(process.execPath, ['--check', path.join(ROOT, rel)], { timeout: 15000 });
      checks.push({ label: `syntax:${rel}`, kind: 'syntax', command: `node --check ${rel}`, ok: true, exitCode: 0, output: 'ok' });
    } catch (err) {
      checks.push({ label: `syntax:${rel}`, kind: 'syntax', command: `node --check ${rel}`, ok: false, exitCode: 1, output: String(err.stderr || err.message).slice(0, 600) });
    }
  }

  // 3. Test suite execution
  const testsToRun = customTests.length > 0
    ? customTests
    : ['tests/verification-harness.test.mjs', 'tests/dev-worktree-harness.test.mjs', 'tests/self-evolve-v2.test.mjs']
      .filter((t) => fs.existsSync(path.join(ROOT, t)));

  let totalPass = 0;
  let totalFail = 0;
  if (testsToRun.length > 0) {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, ['--test', ...testsToRun], {
        cwd: ROOT,
        timeout: 120000,
        maxBuffer: 8 * 1024 * 1024
      });
      const out = `${stdout}\n${stderr}`.trim();
      const summary = parseNodeTestSummary(out);
      totalPass = summary.passCount;
      totalFail = summary.failCount;
      checks.push({
        label: `tests(${testsToRun.length})`,
        kind: 'test',
        command: `node --test ${testsToRun.join(' ')}`,
        ok: summary.failCount === 0 && summary.passCount > 0,
        exitCode: summary.failCount === 0 && summary.passCount > 0 ? 0 : 1,
        output: out.slice(-2000)
      });
    } catch (err) {
      const out = `${err.stdout || ''}\n${err.stderr || err.message || ''}`.trim();
      const summary = parseNodeTestSummary(out);
      totalPass = summary.passCount;
      totalFail = summary.failCount || 1;
      checks.push({
        label: `tests(${testsToRun.length})`,
        kind: 'test',
        command: `node --test ${testsToRun.join(' ')}`,
        ok: false,
        exitCode: typeof err.code === 'number' ? err.code : 1,
        output: out.slice(-2000)
      });
    }
  }

  const allOk = checks.every((c) => c.ok);
  const gate = enforceNoLiesGate({
    taskKind: 'code-fix',
    worktreeDir: ROOT,
    modifiedFiles: syntaxTargets,
    executedCommands: checks.map((c) => ({ command: c.command, exitCode: c.exitCode })),
    verifyResult: { ok: allOk, checks, error: allOk ? '' : checks.filter((c) => !c.ok).map((c) => c.label).join(', ') },
    gitDiff: 'harness-cli-check'
  });

  const receipt = {
    ok: allOk && gate.passed,
    versionDetail,
    passCount: totalPass,
    failCount: totalFail,
    checksCount: checks.length,
    failedChecks: checks.filter((c) => !c.ok).map((c) => ({ label: c.label, output: c.output })),
    gate,
    durationMs: Date.now() - startedAt,
    timestamp: new Date().toISOString()
  };

  if (jsonMode) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    console.log(`[verify-harness] ${receipt.ok ? 'PASS' : 'FAIL'} | ${versionDetail} | tests=${totalPass} pass, ${totalFail} fail | checks=${checks.length} | ${receipt.durationMs}ms`);
    if (!receipt.ok) {
      for (const f of receipt.failedChecks) {
        console.error(`  FAIL ${f.label}: ${f.output}`);
      }
      for (const r of gate.reasons) {
        console.error(`  GATE ${r}`);
      }
    }
  }
  process.exit(receipt.ok ? 0 : 1);
}

run().catch((err) => {
  console.error('[verify-harness] ERROR:', err);
  process.exit(1);
});
