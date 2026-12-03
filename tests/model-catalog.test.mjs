import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ModelCatalogManager,
  isInvalidModelError,
  extractInvalidModelName,
  parseAvailableModelsFromOutput,
  classifyModelTiers
} from '../src/model-catalog.mjs';
import { DailyTaskManager } from '../src/daily-tasks.mjs';

function makeTempPath(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mcat-test-'));
  return path.join(dir, name);
}

test('parses exact Antigravity Ubuntu invalid model selection error & classifies tiers', () => {
  const errOutput = [
    'error: invalid model selection (--model "gemini-2.5-pro" --effort ""): model gemini-2.5-pro is not recognized as a known model or custom model in settings',
    'Available models:',
    '  Gemini 4 Neon (High)',
    '  Gemini 4 Neon (XHigh)',
    '  Gemini 4 Neon (Medium)',
    '  Gemini 4 Neon (Low)',
    '  Claude Opus 4.6 (Thinking)'
  ].join('\n');

  assert.equal(isInvalidModelError(errOutput), true);
  assert.equal(extractInvalidModelName(errOutput), 'gemini-2.5-pro');

  const models = parseAvailableModelsFromOutput(errOutput);
  assert.deepEqual(models, [
    'Gemini 4 Neon (High)',
    'Gemini 4 Neon (XHigh)',
    'Gemini 4 Neon (Medium)',
    'Gemini 4 Neon (Low)',
    'Claude Opus 4.6 (Thinking)'
  ]);

  const tiers = classifyModelTiers(models);
  assert.equal(tiers.saver, 'Gemini 4 Neon (Low)');
  assert.equal(tiers.fast, 'Gemini 4 Neon (Medium)');
  assert.equal(tiers.coding, 'Gemini 4 Neon (High)');
  assert.equal(tiers.reasoning, 'Gemini 4 Neon (XHigh)');
});

test('ModelCatalogManager tracks live & deprecated models per account/app, heals runtime errors, and exports markdown', () => {
  const storagePath = makeTempPath('model-catalog.json');
  const markdownPath = makeTempPath('live-models-catalog.md');
  const appliedCalls = [];

  const fakeAiPool = {
    applyDiscoveredCliModels: (payload) => appliedCalls.push(payload)
  };

  const mgr = new ModelCatalogManager({
    storagePath,
    markdownPath,
    getConfig: () => ({ nodeId: 'ubuntu-24', nodeName: 'tungstalker-ubuntu24' }),
    aiPool: fakeAiPool
  });

  // 1. Account A on agy hits deprecated gemini-2.5-pro error -> auto-heals!
  const heal = mgr.recordRuntimeModelError({
    nodeId: 'ubuntu-24',
    nodeName: 'tungstalker-ubuntu24',
    app: 'agy',
    accountKey: 'pro@gmail.com',
    accountLabel: 'Account Pro',
    accountEmail: 'pro@gmail.com',
    failedModel: 'gemini-2.5-pro',
    errorOutput: 'error: invalid model selection (--model "gemini-2.5-pro"): model gemini-2.5-pro is not recognized\nAvailable models:\n  Gemini 4 Neon (High)\n  Gemini 4 Neon (Medium)\n  Gemini 4 Neon (Low)'
  });

  assert.equal(heal.badModel, 'gemini-2.5-pro');
  assert.equal(heal.replacementModel, 'Gemini 4 Neon (High)');
  assert.equal(appliedCalls.length, 1);
  assert.deepEqual(appliedCalls[0].deprecated, ['gemini-2.5-pro']);

  // 2. Account B on agy has different models (e.g. free tier)
  mgr.upsertEntry({
    nodeId: 'ubuntu-24',
    nodeName: 'tungstalker-ubuntu24',
    appType: 'cli',
    app: 'agy',
    accountKey: 'free@gmail.com',
    accountLabel: 'Account Free',
    accountEmail: 'free@gmail.com',
    models: ['Gemini 4 Neon (Low)', 'Gemini 4 Neon (Medium)']
  });

  // 3. Other apps (claude, codex, openai API, ollama)
  mgr.upsertEntry({
    nodeId: 'pc-win',
    nodeName: 'Tung-PC',
    appType: 'api',
    app: 'openai',
    accountKey: 'key-1',
    accountLabel: 'OpenAI Main',
    models: ['gpt-5-mini', 'gpt-4.1'],
    deprecated: ['gpt-3.5-turbo'],
    source: 'api_models'
  });

  const proModels = mgr.getModelsFor({ nodeId: 'ubuntu-24', appType: 'cli', app: 'agy', accountEmail: 'pro@gmail.com' });
  const freeModels = mgr.getModelsFor({ nodeId: 'ubuntu-24', appType: 'cli', app: 'agy', accountEmail: 'free@gmail.com' });
  assert.ok(proModels.models.includes('Gemini 4 Neon (High)'));
  assert.ok(!freeModels.models.includes('Gemini 4 Neon (High)'));
  assert.ok(mgr.getDeprecatedModelsFor('agy').includes('gemini-2.5-pro'));

  // Markdown reference & agent prompt summary generated cleanly
  assert.equal(fs.existsSync(markdownPath), true);
  const md = fs.readFileSync(markdownPath, 'utf8');
  assert.match(md, /Gemini 4 Neon \(High\)/);
  assert.match(md, /gemini-2\.5-pro/);
  assert.match(md, /gpt-5-mini/);

  const summary = mgr.getPromptSummaryForAgents();
  assert.match(summary, /pro@gmail\.com/);
  assert.match(summary, /Cấm dùng \(khai tử\): gemini-2\.5-pro/);
});

test('DailyTaskManager auto-seeds enabled daily model catalog refresh task and executes refreshAll', async () => {
  const dtPath = makeTempPath('daily-tasks.json');
  let refreshedReason = '';
  const appendedChats = [];

  const fakeCatalog = {
    refreshAll: async ({ reason }) => {
      refreshedReason = reason;
      return { ok: true, summary: 'Đã cập nhật 5 nguồn (18 model sống, chặn 2 model khai tử).' };
    },
    getPromptSummaryForAgents: () => '- Ubuntu [CLI:agy]: Gemini 4 Neon (High), Gemini 4 Neon (Medium)'
  };
  const fakeSwarm = {
    getJobs: () => [],
    getJob: () => null,
    getBusMessages: () => [],
    appendChat: (m) => appendedChats.push(m),
    submitChatRequest: async () => ({ ok: true, job: { id: 'unused' } })
  };

  const mgr = new DailyTaskManager({
    storagePath: dtPath,
    getLinkedNodes: async () => [{ nodeId: 'pc-1', nodeName: 'Tung-PC', online: true }],
    swarm: fakeSwarm,
    modelCatalog: fakeCatalog
  });

  const builtIn = mgr.getPublicState().tasks.find((t) => t.id === 'dt-daily-model-catalog');
  assert.ok(builtIn);
  assert.equal(builtIn.enabled, true);
  assert.equal(builtIn.systemAction, 'refresh_model_catalog');
  assert.equal(builtIn.cooldownMin, 1440);

  const res = await mgr.runTaskNow(builtIn.id);
  assert.equal(res.ok, true);
  assert.equal(refreshedReason, 'daily-task:manual');
  assert.equal(appendedChats.length, 1);
  assert.match(appendedChats[0].text, /18 model sống/);
});

test('AutoUpdater validates refs, extracts versions, lists commits, rolls back cleanly, and returns to latest', async () => {
  const { execFileSync } = await import('node:child_process');
  const {
    AutoUpdater,
    findGitBinary,
    isValidGitRef,
    extractVersionFromCommit
  } = await import('../src/updater.mjs');

  assert.equal(isValidGitRef('a1b2c3d'), true);
  assert.equal(isValidGitRef('v5.5.0'), true);
  assert.equal(isValidGitRef('--hard'), false);
  assert.equal(isValidGitRef('abc..def'), false);
  assert.equal(extractVersionFromCommit('chore: release v5.6.1 fix menu', ''), 'v5.6.1');

  const gitBin = await findGitBinary();
  if (!gitBin) return; // skip live git integration if git absent

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-test-'));
  const originDir = path.join(tmpBase, 'origin.git');
  const workDir = path.join(tmpBase, 'work');
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@local'
  };

  execFileSync(gitBin, ['init', '--bare', originDir], { env: gitEnv });
  execFileSync(gitBin, ['init', '-b', 'main', workDir], { env: gitEnv });
  execFileSync(gitBin, ['remote', 'add', 'origin', originDir], { cwd: workDir, env: gitEnv });

  fs.writeFileSync(path.join(workDir, 'ver.txt'), '5.5.0\n');
  execFileSync(gitBin, ['add', '.'], { cwd: workDir, env: gitEnv });
  execFileSync(gitBin, ['commit', '-m', 'release v5.5.0'], { cwd: workDir, env: gitEnv });
  const shaOld = execFileSync(gitBin, ['rev-parse', 'HEAD'], { cwd: workDir, encoding: 'utf8' }).trim();

  fs.writeFileSync(path.join(workDir, 'ver.txt'), '5.6.0\n');
  execFileSync(gitBin, ['add', '.'], { cwd: workDir, env: gitEnv });
  execFileSync(gitBin, ['commit', '-m', 'release v5.6.0'], { cwd: workDir, env: gitEnv });
  execFileSync(gitBin, ['push', '-u', 'origin', 'main'], { cwd: workDir, env: gitEnv });

  const cfg = { autoUpdate: true, autoUpdateIntervalMin: 5, pinnedVersion: null };
  let savedCount = 0;
  const upd = new AutoUpdater({
    getConfig: () => cfg,
    saveConfig: () => { savedCount++; },
    isBusy: () => false,
    repoDir: workDir
  });

  const listed = await upd.listAvailableVersions({ limit: 10, refresh: true });
  assert.equal(listed.ok, true);
  assert.equal(listed.versions.length, 2);
  assert.equal(listed.versions[0].version, 'v5.6.0');
  assert.equal(listed.versions[0].isCurrent, true);
  assert.equal(listed.versions[1].version, 'v5.5.0');

  // Rollback to v5.5.0 -> file reverts, autoUpdate auto-disabled, pinnedVersion recorded!
  const rb = await upd.rollbackToVersion(shaOld, { versionLabel: 'v5.5.0', skipRestart: true });
  assert.equal(rb.ok, true);
  assert.equal(fs.readFileSync(path.join(workDir, 'ver.txt'), 'utf8').trim(), '5.5.0');
  assert.equal(cfg.autoUpdate, false);
  assert.equal(cfg.pinnedVersion?.version, 'v5.5.0');
  assert.ok(savedCount >= 1);

  // Return cleanly to latest main -> re-attaches branch & clears pinnedVersion!
  const up = await upd.applyUpdateNow({ forceApply: true, skipRestart: true });
  assert.equal(up.ok, true);
  assert.equal(fs.readFileSync(path.join(workDir, 'ver.txt'), 'utf8').trim(), '5.6.0');
  assert.equal(cfg.pinnedVersion, null);
});
