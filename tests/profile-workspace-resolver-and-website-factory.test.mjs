import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ProfileSettingsStore,
  ensureProfileProjectScaffold,
  resolveProfileMediaOutputDir,
  isProjectResolvableTask,
  resolveTargetProjectForPrompt
} from '../src/routing/index.mjs';
import { ProfileSessionStore } from '../src/profile-session-store.mjs';
import {
  REQUIRED_WEBSITE_ROUTES,
  buildWebsiteBlueprint,
  validateWebsiteBlueprint,
  isAutonomousWebsiteFactoryPrompt,
  validateAssetManifestFiles,
  runFourWaveWebsiteFactory,
  runWebsiteHardQaGate,
  stopFactoryServer
} from '../src/orchestrator/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTmpDir(prefix = 'tunlink-pf-ws-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTinyPng() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
}

test('ProfileSettingsStore isolates identity, workspaceRoot, activeProjectSlug, and <active_profile_context> between 2 profiles', () => {
  const tmp = makeTmpDir();
  try {
    const store = new ProfileSettingsStore({
      filePath: path.join(tmp, 'profile-settings.json'),
      dataDir: tmp
    });
    store.updateSettings('alice', {
      identity: { displayName: 'Alice', role: 'Founder', preferences: 'Ngắn gọn, thực tế' }
    });
    store.updateSettings('bob', {
      identity: { displayName: 'Bob', role: 'Designer', preferences: 'Chi tiết thẩm mỹ' }
    });

    const aliceSnap0 = store.getProfileWorkspaceSnapshot('alice');
    const bobSnap0 = store.getProfileWorkspaceSnapshot('bob');
    assert.notEqual(aliceSnap0.workspace.workspaceRoot, bobSnap0.workspace.workspaceRoot);
    assert.ok(fs.existsSync(path.join(aliceSnap0.workspace.workspaceRoot, '_quick-media')));
    assert.ok(fs.existsSync(path.join(bobSnap0.workspace.workspaceRoot, '_quick-media')));

    const aliceProj = ensureProfileProjectScaffold({
      workspaceRoot: aliceSnap0.workspace.workspaceRoot,
      slug: 'cocktail-saigon',
      name: 'Cocktail Saigon',
      summary: 'Website bán nước cocktail thủ công',
      keywords: ['cocktail', 'do uong', 'saigon'],
      type: 'website',
      ownerProfileId: 'alice'
    });
    store.touchActiveProject('alice', { slug: aliceProj.slug, name: aliceProj.name, projectPath: aliceProj.projectDir });

    const bobProj = ensureProfileProjectScaffold({
      workspaceRoot: bobSnap0.workspace.workspaceRoot,
      slug: 'hotel-dalat',
      name: 'Hotel DaLat',
      summary: 'Website đặt phòng khách sạn Đà Lạt',
      keywords: ['hotel', 'dalat', 'phong'],
      type: 'website',
      ownerProfileId: 'bob'
    });
    store.touchActiveProject('bob', { slug: bobProj.slug, name: bobProj.name, projectPath: bobProj.projectDir });

    const aliceSnap = store.getProfileWorkspaceSnapshot('alice');
    const bobSnap = store.getProfileWorkspaceSnapshot('bob');

    assert.equal(aliceSnap.workspace.activeProjectSlug, 'cocktail-saigon');
    assert.equal(bobSnap.workspace.activeProjectSlug, 'hotel-dalat');
    assert.deepEqual(aliceSnap.projects.map((p) => p.slug), ['cocktail-saigon']);
    assert.deepEqual(bobSnap.projects.map((p) => p.slug), ['hotel-dalat']);

    // Context block strictly scoped to own profile
    assert.match(aliceSnap.contextBlock, /<active_profile_context>/);
    assert.match(aliceSnap.contextBlock, /Alice/);
    assert.match(aliceSnap.contextBlock, /cocktail-saigon/);
    assert.doesNotMatch(aliceSnap.contextBlock, /hotel-dalat/);
    assert.match(bobSnap.contextBlock, /hotel-dalat/);
    assert.doesNotMatch(bobSnap.contextBlock, /cocktail-saigon/);

    const quickOut = resolveProfileMediaOutputDir({ workspaceRoot: aliceSnap.workspace.workspaceRoot, quickMedia: true });
    assert.equal(quickOut, path.join(aliceSnap.workspace.workspaceRoot, '_quick-media'));
    const projImgOut = resolveProfileMediaOutputDir({ workspaceRoot: aliceSnap.workspace.workspaceRoot, projectSlug: 'cocktail-saigon', mediaKind: 'image' });
    assert.equal(projImgOut, path.join(aliceSnap.workspace.workspaceRoot, 'cocktail-saigon', 'assets', 'images'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Smart Project Resolver handles clear match, ambiguous disambiguation card, and standalone _quick-media', () => {
  const projects = [
    { slug: 'cocktail-saigon', name: 'Cocktail Saigon', summary: 'Đồ uống thủ công Sài Gòn', keywords: ['cocktail', 'ly', 'bar'] },
    { slug: 'cocktail-hanoi', name: 'Cocktail HaNoi', summary: 'Bar cocktail cổ điển Hà Nội', keywords: ['cocktail', 'ly', 'bar'] },
    { slug: 'hotel-dalat', name: 'Hotel DaLat', summary: 'Khách sạn nghỉ dưỡng Đà Lạt', keywords: ['hotel', 'phong', 'dalat'] }
  ];
  const root = '/tmp/mock-profile/projects';

  assert.equal(isProjectResolvableTask('Tạo ảnh banner cho Hotel DaLat'), true);
  assert.equal(isProjectResolvableTask('Kiểm tra df -h trên máy'), false);

  // 1. Clear match (1 dominant project)
  const clear = resolveTargetProjectForPrompt({
    prompt: 'Tạo ảnh banner phòng ngủ cho Hotel DaLat',
    projects,
    workspaceRoot: root
  });
  assert.equal(clear.status, 'matched');
  assert.equal(clear.project.slug, 'hotel-dalat');
  assert.equal(clear.badge, '📁 Dự án: Hotel DaLat');
  assert.equal(clear.targetDir, path.join(root, 'hotel-dalat', 'assets', 'images'));

  // 2. Ambiguous (2 projects share "cocktail" equally)
  const ambig = resolveTargetProjectForPrompt({
    prompt: 'Tạo ảnh ly cocktail mới',
    projects,
    workspaceRoot: root
  });
  assert.equal(ambig.status, 'ambiguous');
  assert.equal(ambig.candidates.length, 2);
  assert.ok(ambig.actions.some((a) => a.action === 'select_project' && a.projectSlug === 'cocktail-saigon'));
  assert.ok(ambig.actions.some((a) => a.action === 'select_project' && a.projectSlug === 'cocktail-hanoi'));
  assert.ok(ambig.actions.some((a) => a.action === 'quick_media'));
  assert.ok(ambig.actions.some((a) => a.action === 'new_project'));

  // 3. Standalone quick request (no project overlap)
  const quick = resolveTargetProjectForPrompt({
    prompt: 'Tạo ảnh con mèo dễ thương đang ngủ',
    projects,
    workspaceRoot: root
  });
  assert.equal(quick.status, 'quick_media');
  assert.equal(quick.targetDir, path.join(root, '_quick-media'));
});

test('4-Wave Autonomous Website Factory builds valid blueprint, runs real SQLite & HTTP QA gate, and fails on missing assets', async () => {
  const tmp = makeTmpDir('tunlink-web-factory-');
  const prompt = 'Tạo Website bán Nước Cocktail';
  assert.equal(isAutonomousWebsiteFactoryPrompt(prompt), true);
  assert.equal(isAutonomousWebsiteFactoryPrompt('Sửa màu nút trang chủ'), false);

  const bp = buildWebsiteBlueprint({ prompt, profileId: 'alice' });
  const bpCheck = validateWebsiteBlueprint(bp);
  assert.equal(bpCheck.ok, true, bpCheck.errors.join(', '));
  assert.equal(bp.pages.length, REQUIRED_WEBSITE_ROUTES.length);
  assert.ok(bp.assetManifest.some((a) => a.relPath === 'assets/images/hero.png'));

  let slug = '';
  try {
    const res = await runFourWaveWebsiteFactory({
      prompt,
      profileId: 'alice',
      workspaceRoot: tmp,
      enableTunnel: false,
      callMediaGenFn: async () => ({ buffer: makeTinyPng() })
    });
    slug = res.slug;
    assert.equal(res.ok, true, `Expected QA pass, got failedChecks=${JSON.stringify(res.qa?.failedChecks || res.error)}`);
    assert.equal(res.qaPassed, true);
    assert.equal(res.qa.routesOk, true);
    assert.equal(res.qa.sqliteOk, true);
    assert.equal(res.qa.assetsOk, true);
    assert.equal(res.qa.routeResults.length, 6);
    assert.ok(fs.existsSync(path.join(res.projectDir, 'project-blueprint.json')));
    assert.ok(fs.existsSync(path.join(res.projectDir, '.tunlink-project.json')));
    assert.ok(fs.existsSync(path.join(res.projectDir, 'data', 'app.db')));
    assert.match(res.studioUrl, /\/products\/web\?projectId=/);

    // Negative QA check: delete a required asset -> Hard QA Gate MUST fail
    fs.unlinkSync(path.join(res.projectDir, 'assets', 'images', 'hero.png'));
    const badAssetReport = validateAssetManifestFiles(res.projectDir, res.blueprint.assetManifest);
    assert.equal(badAssetReport.ok, false);
    assert.ok(badAssetReport.missing.includes('assets/images/hero.png'));
    const failedQa = await runWebsiteHardQaGate({ baseUrl: res.localUrl, projectDir: res.projectDir, blueprint: res.blueprint });
    assert.equal(failedQa.ok, false);
    assert.equal(failedQa.assetsOk, false);
  } finally {
    if (slug) await stopFactoryServer(slug);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Sticky Profile Session resolver and Chat AI disambiguation UI wire cleanly without window.prompt', () => {
  const store = new ProfileSessionStore();
  store.switchProfile({
    clientId: 'client-123',
    targetProfile: { slug: 'alice', password_hash: null }
  });
  const resolved = store.resolveActiveProfileFromRequest({
    headers: { 'x-tunlink-client-id': 'client-123' }
  });
  assert.equal(resolved, 'alice');

  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  assert.match(chatJs, /proj-disambig-card/);
  assert.match(chatJs, /resolveProjectDisambiguationChoice/);
  assert.match(chatJs, /msg-project-badge/);
  assert.match(chatCss, /\.proj-disambig-card/);
  assert.match(chatCss, /\.msg-project-badge/);
});
