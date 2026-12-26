import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LIGHTWEIGHT_ALTERNATIVE_CATALOG,
  TOOL_CATEGORIES,
  deepFreeze,
  assertCatalogValid,
  computeToolScore,
  scoreToGrade,
  loadToolBenchmarks,
  saveToolBenchmarks,
  runToolBenchmark,
  runAllInstalledBenchmarks,
  rateTool,
  getBestToolByCategory,
  buildToolRecommendationsPromptBlock,
  LIGHTWEIGHT_PIPELINES,
  runLightweightPipeline
} from '../src/tool-benchmarks.mjs';

test('catalog includes sculta, typst, d2, marp-cli, resvg, yt-dlp, sox, and cli-anything', () => {
  const ids = new Set(LIGHTWEIGHT_ALTERNATIVE_CATALOG.map((t) => t.id));
  for (const required of ['sculta', 'typst', 'd2', 'marp-cli', 'resvg', 'yt-dlp', 'ffmpeg', 'edge-tts', 'sox', 'cli-anything', 'pandoc', 'duckdb', 'jq', 'sharp-img', 'oxipng', 'svgo']) {
    assert.ok(ids.has(required), `Missing lightweight alternative: ${required}`);
  }
  const resvgSpec = LIGHTWEIGHT_ALTERNATIVE_CATALOG.find((t) => t.id === 'resvg');
  assert.equal(resvgSpec.installKind, 'manifest');
  assert.equal(resvgSpec.realSmoke, 'resvg');
  assert.ok(TOOL_CATEGORIES.length >= 6);
});

test('computeToolScore and scoreToGrade return deterministic 0-100 grades', () => {
  const top = computeToolScore({
    installed: true,
    passRate: 1,
    latencyMs: 80,
    footprintMb: 3,
    mcpNative: true,
    cliFriendly: true
  });
  assert.equal(top.score, 100);
  assert.equal(top.grade, 'S');

  const slowNotInstalled = computeToolScore({
    installed: false,
    passRate: 0,
    latencyMs: 0,
    footprintMb: 200,
    mcpNative: false,
    cliFriendly: true
  });
  assert.ok(slowNotInstalled.score < 35);
  assert.equal(slowNotInstalled.grade, 'D');
  assert.equal(scoreToGrade(90), 'S');
  assert.equal(scoreToGrade(80), 'A');
  assert.equal(scoreToGrade(68), 'B');
  assert.equal(scoreToGrade(55), 'C');
});

test('runToolBenchmark, rateTool, getBestToolByCategory, and prompt block persist cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-tool-bench-'));
  try {
    const rec = await runToolBenchmark('sculta', {
      dataDir: tmpDir,
      execOverride: async () => ({ ok: true, exitCode: 0, latencyMs: 65, output: 'sculta-3d 0.1.0' })
    });
    assert.equal(rec.ok, true);
    assert.equal(rec.installed, true);
    assert.ok(rec.score >= 90);
    assert.equal(rec.grade, 'S');

    const rated = rateTool({ toolId: 'sculta', rating: 5, note: 'Fast Rust 3D engine', dataDir: tmpDir });
    assert.equal(rated.userRating, 5);
    assert.ok(rated.score >= 90);

    const all = await runAllInstalledBenchmarks({
      dataDir: tmpDir,
      execOverride: async (_cmd, _env, spec) => ({
        ok: spec.id === 'typst' || spec.id === 'sculta',
        exitCode: spec.id === 'typst' || spec.id === 'sculta' ? 0 : 127,
        latencyMs: 110,
        output: `${spec.id} ok`
      })
    });
    assert.ok(all.passedCount >= 2);

    const lb = getBestToolByCategory(tmpDir);
    assert.equal(lb.best['3d'].id, 'sculta');
    assert.equal(lb.best['docs'].id, 'typst');

    const block = buildToolRecommendationsPromptBlock(tmpDir);
    assert.match(block, /sculta/);
    assert.match(block, /typst/);
    assert.match(block, /\[CÔNG CỤ GỌN NHẸ/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runLightweightPipeline validates pipeline names, PolicyGate confinement/size, and blocks unsafe DuckDB SQL', async () => {
  assert.ok(LIGHTWEIGHT_PIPELINES.includes('d2_to_webp'));
  assert.ok(LIGHTWEIGHT_PIPELINES.includes('sculta_render'));
  assert.ok(LIGHTWEIGHT_PIPELINES.includes('sculta_to_oxipng'));
  assert.ok(LIGHTWEIGHT_PIPELINES.includes('d2_to_svgo'));
  await assert.rejects(() => runLightweightPipeline({ pipeline: 'unknown_pipe' }), /không hợp lệ/);
  await assert.rejects(() => runLightweightPipeline({ pipeline: 'sculta_render', input: 'x'.repeat(65_000) }), /64KB/);
  await assert.rejects(() => runLightweightPipeline({ pipeline: 'sculta_render', outputPath: '/etc/passwd' }), /sandbox/);
  await assert.rejects(
    () => runLightweightPipeline({ pipeline: 'duckdb_sql', input: "COPY (SELECT 1) TO '/tmp/x.csv';" }),
    /bị chặn/
  );
  await assert.rejects(() => runLightweightPipeline({ pipeline: 'duckdb_sql', input: '' }), /Thiếu câu lệnh SQL/);
});

test('products UI exposes 1-click pipeline try bar and benchmark comparison table, and swarm honors 120-msg context cap', () => {
  const html = fs.readFileSync(new URL('../public/products.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/products.js', import.meta.url), 'utf8');
  const studio = fs.readFileSync(new URL('../src/studio-products.mjs', import.meta.url), 'utf8');
  const swarm = fs.readFileSync(new URL('../src/swarm.mjs', import.meta.url), 'utf8');
  assert.match(html, /data-run-pipeline="sculta_render"/);
  assert.match(html, /data-run-pipeline="sculta_to_oxipng"/);
  assert.match(html, /data-run-pipeline="d2_to_svgo"/);
  assert.match(studio, /'sculta_to_oxipng'/);
  assert.match(studio, /'d2_to_svgo'/);
  assert.match(html, /id="tool-comparison-table-wrap"/);
  assert.match(js, /runLightweightPipelineFromUi/);
  assert.match(js, /tool-comparison-table/);
  assert.doesNotMatch(swarm, /Math\.min\(60,\s*Number\(cfg\.chatContextMessages\)/);
  assert.match(swarm, /Math\.min\(120,\s*Number\(cfg\.chatContextMessages\)\s*\|\|\s*32\)/);
});

test('tool-doctor CLI script and /vms compact health chip are wired', async () => {
  const doctorPath = new URL('../scripts/tool-doctor.mjs', import.meta.url);
  assert.equal(fs.existsSync(doctorPath), true);
  const { runToolDoctor } = await import('../scripts/tool-doctor.mjs');
  assert.equal(typeof runToolDoctor, 'function');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['doctor:tools'], 'node scripts/tool-doctor.mjs');
  const vmsJs = fs.readFileSync(new URL('../public/vms.js', import.meta.url), 'utf8');
  assert.match(vmsJs, /vms-sum-health/);
  assert.match(vmsJs, /\/api\/vms\/health/);
  assert.match(vmsJs, /autoBootIfVisible/);
  const vmsCss = fs.readFileSync(new URL('../public/vms.css', import.meta.url), 'utf8');
  assert.match(vmsCss, /\.vms-create-grid input/);
  assert.match(vmsCss, /color-scheme:\s*dark/);
});

test('deepFreeze and assertCatalogValid protect LIGHTWEIGHT_ALTERNATIVE_CATALOG integrity', () => {
  const sample = assertCatalogValid([
    { id: 't1', category: '3d', approxMb: 5, manifestId: 't1', products: ['mesh'] }
  ]);
  assert.equal(Object.isFrozen(sample), true);
  assert.equal(Object.isFrozen(sample[0]), true);
  assert.equal(Object.isFrozen(sample[0].products), true);
  assert.throws(() => { sample[0].products.push('x'); }, TypeError);

  const firstWithArray = LIGHTWEIGHT_ALTERNATIVE_CATALOG.find((t) => Array.isArray(t.products));
  if (firstWithArray) {
    assert.throws(() => { firstWithArray.products.push('tamper'); }, TypeError);
  }
  assert.throws(() => assertCatalogValid([{ category: '3d', approxMb: 1, installKind: 'external' }]), /bad id/);
  assert.throws(() => assertCatalogValid([
    { id: 'dup', category: '3d', approxMb: 1, installKind: 'external' },
    { id: 'dup', category: '3d', approxMb: 1, installKind: 'external' }
  ]), /duplicate id/);
  assert.throws(() => assertCatalogValid([{ id: 'x', category: 'nope', approxMb: 1, installKind: 'external' }]), /unknown category/);
  assert.throws(() => assertCatalogValid([{ id: 'x', category: '3d', approxMb: -2, installKind: 'external' }]), /bad approxMb/);
});

test('computeToolScore does not reward failed smoke tests with speedPts and save/load handles atomicity & corruption', () => {
  const failed = computeToolScore({ installed: true, passRate: 0, latencyMs: 0 });
  assert.equal(failed.breakdown.speed, 0);
  assert.equal(failed.breakdown.reliability, 0);

  const fallbackOk = computeToolScore({ installed: true, passRate: 1, latencyMs: 0 });
  assert.equal(fallbackOk.breakdown.speed, 15);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-tb-atomic-'));
  try {
    saveToolBenchmarks({ tools: { jq: { score: 95 } } }, tmpDir);
    const files = fs.readdirSync(tmpDir);
    assert.deepEqual(files, ['tool-benchmarks.json']);
    assert.equal(loadToolBenchmarks(tmpDir).tools.jq.score, 95);

    fs.writeFileSync(path.join(tmpDir, 'tool-benchmarks.json'), '{not-json', 'utf8');
    const corrupt = loadToolBenchmarks(tmpDir);
    assert.deepEqual(corrupt, { updatedAt: null, tools: {} });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
