import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT_DIR = process.cwd();
const CHECK_SCRIPT = path.join(ROOT_DIR, 'scripts', 'check-boundaries.mjs');

test('check-boundaries.mjs --strict passes with 0 deep-imports and 0 circular imports', () => {
  const res = spawnSync(process.execPath, [CHECK_SCRIPT, '--strict'], {
    cwd: ROOT_DIR,
    encoding: 'utf8'
  });

  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}\n${res.stdout}`);
  assert.equal(res.stderr, '');
  assert.match(res.stdout, /TunLink Architecture Boundary Report/);
  assert.match(res.stdout, /Mode:\s+strict/);
  assert.match(res.stdout, /Total \.mjs files:\s+\d+\s+\|\s+Total LOC:\s+\d+/);
  assert.match(res.stdout, /Layer 1 Frozen Kernel:\s+\d+\/9 present/);
  assert.match(res.stdout, /God Files \(> 400 LOC\):\s+\d+/);
  assert.match(res.stdout, /Deep-Import Violations:\s+0/);
  assert.match(res.stdout, /Circular Imports:\s+0/);
  assert.match(res.stdout, /hub\/index\.mjs/);
  assert.match(res.stdout, /ledger\/index\.mjs/);
  assert.match(res.stdout, /src\/evolution\/index\.mjs/);
  assert.match(res.stdout, /src\/orchestrator\/index\.mjs/);
  assert.match(res.stdout, /src\/routes\/index\.mjs/);
  assert.match(res.stdout, /src\/routing\/index\.mjs/);
});

test('hub/index.mjs, ledger/index.mjs, src/evolution/index.mjs, src/orchestrator/index.mjs, src/routes/index.mjs, src/routing/index.mjs, and src/arch-link.mjs import cleanly with full arch snapshot', async () => {
  const [hubMod, ledgerMod, evolutionMod, orchestratorMod, routesMod, routingMod, archMod] = await Promise.all([
    import('../hub/index.mjs'),
    import('../ledger/index.mjs'),
    import('../src/evolution/index.mjs'),
    import('../src/orchestrator/index.mjs'),
    import('../src/routes/index.mjs'),
    import('../src/routing/index.mjs'),
    import('../src/arch-link.mjs')
  ]);

  assert.equal(typeof hubMod.createIntegrationHub, 'function');
  assert.ok('SurvivalLedger' in ledgerMod);
  assert.ok('PouwEscrowEngine' in ledgerMod);
  assert.equal(typeof ledgerMod.handlePouwApi, 'function');
  assert.equal(typeof evolutionMod.classifyFileTier, 'function');
  assert.equal(typeof evolutionMod.evaluateChangedFilesPolicy, 'function');
  assert.equal(typeof evolutionMod.runEvolutionAutoGate, 'function');
  assert.equal(typeof evolutionMod.EvolutionStrikeTracker, 'function');
  assert.equal(typeof evolutionMod.buildEvolutionEscalationPayload, 'function');
  assert.equal(typeof orchestratorMod.buildDirectSystemPrompt, 'function');
  assert.equal(typeof orchestratorMod.buildAiRoster, 'function');
  assert.equal(typeof orchestratorMod.buildUnifiedFileDiff, 'function');
  assert.equal(typeof routesMod.dispatchModularRoutes, 'function');
  assert.equal(typeof routingMod.selectDynamicNumCtx, 'function');
  assert.equal(typeof routingMod.parseModelContextLimit, 'function');
  assert.equal(typeof routingMod.computeCodingDynCap, 'function');
  assert.equal(typeof archMod.EphemeralArchLinkManager, 'function');
  assert.equal(typeof archMod.generateArchMapMarkdown, 'function');

  const snap = archMod.generateArchMapMarkdown({ rootDir: ROOT_DIR });
  assert.ok(snap.markdown.includes('# TunLink Architecture Snapshot'));
  assert.equal(fs.existsSync(path.join(ROOT_DIR, '.runtime', 'arch-map.md')), false);

  // Full inventory must not truncate at machine-setup.mjs
  assert.ok(snap.markdown.includes('`server.mjs ('), 'expected full src/ inventory past machine-setup.mjs');
  assert.ok(snap.markdown.includes('## 4. Top 15 Largest Files (God Files)'));
  assert.ok(snap.markdown.includes('## 5. Import & Coupling Summary'));
  assert.ok(snap.markdown.includes('Fan-in'));
  assert.ok(snap.markdown.includes('Fan-out'));
  assert.ok(snap.markdown.includes('Circular Imports'));

  // Protected security files must be labeled protected without reading internals
  assert.ok(snap.markdown.includes('`auth.mjs (protected)`'));
  assert.ok(snap.markdown.includes('`brain-vault.mjs (protected)`'));
  assert.ok(snap.markdown.includes('`control-acl.mjs (protected)`'));
});

test('check-boundaries.mjs --strict catches deep-imports and circular imports in isolated fixture', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-boundary-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src', 'sample'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'sample', 'internal.mjs'), 'export const val = 1;\n');
    fs.writeFileSync(path.join(tmpDir, 'src', 'sample', 'index.mjs'), "export { val } from './internal.mjs';\n");
    fs.writeFileSync(path.join(tmpDir, 'src', 'caller.mjs'), "import { val } from './sample/internal.mjs';\nconsole.log(val);\n");
    fs.writeFileSync(path.join(tmpDir, 'src', 'cyc-a.mjs'), "import { b } from './cyc-b.mjs';\nexport const a = b + 1;\n");
    fs.writeFileSync(path.join(tmpDir, 'src', 'cyc-b.mjs'), "import { a } from './cyc-a.mjs';\nexport const b = a + 1;\n");

    const reportRes = spawnSync(process.execPath, [CHECK_SCRIPT, '--root', tmpDir], { encoding: 'utf8' });
    assert.equal(reportRes.status, 0);
    assert.match(reportRes.stdout, /Deep-Import Violations:\s+1/);
    assert.match(reportRes.stdout, /Circular Imports:\s+1/);

    const strictFail = spawnSync(process.execPath, [CHECK_SCRIPT, '--strict', '--root', tmpDir], { encoding: 'utf8' });
    assert.equal(strictFail.status, 1);
    assert.match(strictFail.stdout, /src\/caller\.mjs -> src\/sample\/internal\.mjs/);
    assert.match(strictFail.stdout, /src\/cyc-a\.mjs -> src\/cyc-b\.mjs -> src\/cyc-a\.mjs/);

    // Fix both violations and confirm --strict exits 0
    fs.writeFileSync(path.join(tmpDir, 'src', 'caller.mjs'), "import { val } from './sample/index.mjs';\nconsole.log(val);\n");
    fs.writeFileSync(path.join(tmpDir, 'src', 'cyc-b.mjs'), 'export const b = 1;\n');

    const strictPass = spawnSync(process.execPath, [CHECK_SCRIPT, '--strict', '--root', tmpDir], { encoding: 'utf8' });
    assert.equal(strictPass.status, 0);
    assert.match(strictPass.stdout, /Deep-Import Violations:\s+0/);
    assert.match(strictPass.stdout, /Circular Imports:\s+0/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
