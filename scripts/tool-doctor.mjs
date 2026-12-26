#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  LIGHTWEIGHT_ALTERNATIVE_CATALOG,
  LIGHTWEIGHT_PIPELINES,
  runToolBenchmark,
  runLightweightPipeline
} from '../src/tool-benchmarks.mjs';

const OPTIONAL_CLI_CHECKS = [
  {
    id: 'jq',
    cmd: 'jq',
    args: ['-r', '.ok'],
    input: '{"ok":true}',
    expectStdout: 'true',
    optional: true
  },
  {
    id: 'dot',
    cmd: 'dot',
    args: ['-V'],
    input: '',
    expectStdout: '',
    optional: true
  }
];

function runOptionalCliChecks() {
  return OPTIONAL_CLI_CHECKS.map((chk) => {
    const t0 = Date.now();
    const res = spawnSync(chk.cmd, chk.args, {
      input: chk.input || undefined,
      encoding: 'utf8',
      timeout: 5000
    });
    const latencyMs = Date.now() - t0;
    if (res.error && res.error.code === 'ENOENT') {
      return { id: chk.id, ok: true, skipped: true, optional: chk.optional, latencyMs, note: 'not installed' };
    }
    const out = String(res.stdout || '').trim();
    const err = String(res.stderr || '').trim();
    const ok = res.status === 0 && (!chk.expectStdout || out === chk.expectStdout);
    return {
      id: chk.id,
      ok,
      skipped: false,
      optional: chk.optional,
      latencyMs,
      ...(ok ? {} : { error: err || out || `exit ${res.status}` })
    };
  });
}

const PIPELINE_SAMPLE_INPUTS = {
  sculta_render: 'box(2, 1.5, 1)',
  sculta_to_oxipng: 'box(2, 1.5, 1)',
  d2_to_webp: 'user -> tunlink -> swarm',
  d2_to_svgo: 'user -> tunlink -> swarm',
  typst_pdf: '= TunLink Tool Doctor\nOK',
  pandoc_html: '# TunLink Tool Doctor\n\nOK',
  duckdb_sql: 'SELECT 40+2 AS ans;'
};

export async function runToolDoctor({ skipPipelines = false, dataDir = undefined } = {}) {
  const manifestTools = LIGHTWEIGHT_ALTERNATIVE_CATALOG.filter((t) => t.installKind === 'manifest');
  const toolResults = [];
  for (const spec of manifestTools) {
    try {
      const rec = await runToolBenchmark(spec.id, dataDir ? { dataDir } : {});
      toolResults.push({
        id: spec.id,
        name: spec.name,
        ok: Boolean(rec.ok),
        score: rec.score,
        grade: rec.grade,
        latencyMs: rec.latencyMs,
        version: rec.version || ''
      });
    } catch (err) {
      toolResults.push({
        id: spec.id,
        name: spec.name,
        ok: false,
        score: 0,
        grade: 'D',
        latencyMs: 0,
        error: String(err?.message || err || 'Benchmark error')
      });
    }
  }

  const pipelineResults = [];
  if (!skipPipelines) {
    for (const pipe of LIGHTWEIGHT_PIPELINES) {
      try {
        const res = await runLightweightPipeline({
          pipeline: pipe,
          input: PIPELINE_SAMPLE_INPUTS[pipe] || '',
          cleanup: true
        });
        pipelineResults.push({
          pipeline: pipe,
          ok: Boolean(res?.ok),
          bytes: Number(res?.bytes) || 0,
          beforeBytes: res?.beforeBytes ?? null,
          afterBytes: res?.afterBytes ?? null,
          savedPct: res?.savedPct ?? null,
          latencyMs: Number(res?.latencyMs) || 0
        });
      } catch (err) {
        pipelineResults.push({
          pipeline: pipe,
          ok: false,
          bytes: 0,
          latencyMs: 0,
          error: String(err?.message || err || 'Pipeline error')
        });
      }
    }
  }

  const optionalCli = runOptionalCliChecks();
  const optionalPassed = optionalCli.every((c) => c.ok || c.optional);
  const toolsPassed = toolResults.filter((t) => t.ok).length;
  const pipesPassed = pipelineResults.filter((p) => p.ok).length;
  const ok = toolsPassed === toolResults.length && (skipPipelines || pipesPassed === pipelineResults.length) && optionalPassed;

  return {
    ok,
    checkedAt: new Date().toISOString(),
    toolsTotal: toolResults.length,
    toolsPassed,
    pipelinesTotal: pipelineResults.length,
    pipelinesPassed: pipesPassed,
    tools: toolResults,
    pipelines: pipelineResults,
    optionalCli
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const asJson = args.has('--json');
  const skipPipelines = args.has('--skip-pipelines');
  const report = await runToolDoctor({ skipPipelines });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`TunLink Tool Doctor: ${report.toolsPassed}/${report.toolsTotal} tools OK` +
      (skipPipelines ? '' : ` | ${report.pipelinesPassed}/${report.pipelinesTotal} pipelines OK`));
    for (const t of report.tools) {
      console.log(`  [${t.ok ? 'OK' : 'FAIL'}] tool:${t.id.padEnd(10)} ${t.score}/100 [${t.grade}] (${t.latencyMs}ms)${t.error ? ` — ${t.error}` : ''}`);
    }
    for (const p of report.pipelines) {
      const save = p.savedPct !== null ? ` (-${p.savedPct}%)` : '';
      console.log(`  [${p.ok ? 'OK' : 'FAIL'}] pipe:${p.pipeline.padEnd(17)} ${p.bytes}B${save} (${p.latencyMs}ms)${p.error ? ` — ${p.error}` : ''}`);
    }
    for (const c of report.optionalCli || []) {
      const tag = c.skipped ? 'SKIP' : (c.ok ? 'OK' : 'FAIL');
      const note = c.skipped ? ` (optional, ${c.note})` : (c.error ? ` — ${c.error}` : '');
      console.log(`  [${tag}] cli:${c.id.padEnd(11)} (${c.latencyMs}ms)${note}`);
    }
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
