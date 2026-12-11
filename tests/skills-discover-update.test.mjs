import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMUNITY_SKILL_CATALOG,
  DEFAULT_COMMUNITY_SKILL_IDS,
  LocalAiSkillManager,
  computeContentHash,
  normalizeRemoteSkillUrl
} from '../src/local-ai-skills.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('ensureDefaultCommunitySkills seeds the 6 requested skills once and respects user deletion', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skill-seed-'));
  try {
    assert.deepEqual(DEFAULT_COMMUNITY_SKILL_IDS, [
      'skill-auto-skill',
      'skill-caveman',
      'skill-playwright',
      'skill-taste-skill',
      'skill-gsap-skills',
      'skill-superpowers'
    ]);

    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });
    const seed1 = mgr.ensureDefaultCommunitySkills();
    assert.equal(seed1.ok, true);
    assert.equal(seed1.alreadySeeded, false);
    assert.equal(seed1.installedCount, 6);
    assert.equal(mgr.state.skills.length, 6);

    for (const id of DEFAULT_COMMUNITY_SKILL_IDS) {
      const s = mgr.state.skills.find((x) => x.builtinTemplateId === id);
      assert.ok(s, `seeded ${id}`);
      assert.ok(s.sourceRepo, `${id} has sourceRepo`);
      assert.ok(s.sourceRawUrl, `${id} has sourceRawUrl`);
    }

    // Delete one skill and verify subsequent seed does NOT resurrect it
    const caveman = mgr.state.skills.find((x) => x.builtinTemplateId === 'skill-caveman');
    mgr.deleteSkill(caveman.id);
    assert.equal(mgr.state.skills.length, 5);

    const mgr2 = new LocalAiSkillManager({ dataDir: tmpDir });
    const seed2 = mgr2.ensureDefaultCommunitySkills();
    assert.equal(seed2.alreadySeeded, true);
    assert.equal(seed2.installedCount, 0);
    assert.equal(mgr2.state.skills.length, 5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('normalizeRemoteSkillUrl accepts GitHub repos/URLs and blocks unsafe SSRF targets', () => {
  const shorthand = normalizeRemoteSkillUrl('JuliusBrussee/caveman');
  assert.equal(shorthand.repo, 'JuliusBrussee/caveman');
  assert.equal(shorthand.rawUrl, 'https://raw.githubusercontent.com/JuliusBrussee/caveman/main/SKILL.md');

  const blob = normalizeRemoteSkillUrl('https://github.com/Leonxlnx/taste-skill/blob/main/skills/taste-skill/SKILL.md');
  assert.equal(blob.repo, 'Leonxlnx/taste-skill');
  assert.equal(blob.rawUrl, 'https://raw.githubusercontent.com/Leonxlnx/taste-skill/main/skills/taste-skill/SKILL.md');

  const raw = normalizeRemoteSkillUrl('https://raw.githubusercontent.com/obra/superpowers/main/skills/using-superpowers/SKILL.md');
  assert.equal(raw.repo, 'obra/superpowers');
  assert.match(raw.rawUrl, /^https:\/\/raw\.githubusercontent\.com\//);

  for (const unsafe of [
    'http://raw.githubusercontent.com/a/b/main/SKILL.md',
    'https://localhost:3000/SKILL.md',
    'https://127.0.0.1/SKILL.md',
    'https://evil.example.com/SKILL.md'
  ]) {
    assert.throws(() => normalizeRemoteSkillUrl(unsafe), /HTTPS|GitHub/i);
  }
});

test('discoverSkills filters curated catalog, tags installed items, and merges GitHub results gracefully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skill-discover-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });
    mgr.installTemplate('skill', 'skill-gsap-skills');

    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        items: [
          {
            full_name: 'demo/gsap-motion-pro',
            description: 'Extra GSAP motion skill',
            default_branch: 'main',
            stargazers_count: 420,
            topics: ['gsap', 'motion']
          },
          {
            full_name: 'greensock/gsap-skills',
            description: 'Duplicate already in curated catalog',
            default_branch: 'main',
            stargazers_count: 19800,
            topics: ['gsap']
          }
        ]
      })
    });

    const res = await mgr.discoverSkills({ query: 'gsap', category: 'all', includeGithub: true, fetchFn: mockFetch });
    assert.equal(res.ok, true);
    const coreGsap = res.items.find((i) => i.id === 'skill-gsap-skills');
    assert.ok(coreGsap);
    assert.equal(coreGsap.installed, true);

    const ghItem = res.items.find((i) => i.sourceRepo === 'demo/gsap-motion-pro');
    assert.ok(ghItem);
    assert.equal(ghItem.source, 'github');
    assert.equal(res.items.filter((i) => i.sourceRepo === 'greensock/gsap-skills' && i.source === 'github').length, 0);

    // Offline graceful degradation
    const failingFetch = async () => { throw new Error('offline'); };
    const resOffline = await mgr.discoverSkills({ query: 'playwright', includeGithub: true, fetchFn: failingFetch });
    assert.equal(resOffline.ok, true);
    assert.ok(resOffline.items.some((i) => i.id === 'skill-playwright'));
    assert.match(resOffline.githubError, /offline/);

    // Verify category filtering
    const animOnly = await mgr.discoverSkills({ category: 'animation', includeGithub: false });
    assert.ok(animOnly.items.length >= 2);
    assert.ok(animOnly.items.every((i) => i.category === 'animation'));
    assert.ok(COMMUNITY_SKILL_CATALOG.length >= 14);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installRemoteSkill, checkSkillUpdates, updateSkill and updateAllSkills sync upstream SKILL.md while preserving enabled & scope', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skill-update-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpDir });

    let remoteVersion = 1;
    const mockFetch = async () => {
      const content = remoteVersion === 1
        ? '---\nname: Custom Caveman Skill\nicon: 🦴\ndescription: v1 description\ntriggers: [caveman, terse]\n---\nSpeak short v1.'
        : '---\nname: Custom Caveman Skill\nicon: 🦴\ndescription: v2 updated description\ntriggers: [caveman, terse, ultra]\n---\nSpeak even shorter v2!';
      return {
        ok: true,
        text: async () => content
      };
    };

    const inst = await mgr.installRemoteSkill(
      { url: 'https://github.com/JuliusBrussee/caveman/blob/main/plugins/caveman/skills/caveman/SKILL.md', scope: 'global' },
      { fetchFn: mockFetch }
    );
    assert.equal(inst.ok, true);
    assert.equal(inst.fetchedLive, true);
    assert.equal(inst.item.sourceType, 'github');
    assert.equal(inst.item.sourceRepo, 'JuliusBrussee/caveman');
    assert.equal(inst.item.content, 'Speak short v1.');

    // Disable skill locally and verify update preserves enabled=false
    mgr.toggleSkill(inst.item.id, false);
    assert.equal(mgr.state.skills[0].enabled, false);

    // Check while remote is still v1 => up_to_date
    const chk1 = await mgr.checkSkillUpdates({ fetchFn: mockFetch });
    assert.equal(chk1.updatesAvailable, 0);
    assert.equal(chk1.checkedCount, 1);
    assert.equal(mgr.state.skills[0].updateAvailable, false);

    // Upstream bumps to v2 => checkSkillUpdates flags updateAvailable=true
    remoteVersion = 2;
    const chk2 = await mgr.checkSkillUpdates({ fetchFn: mockFetch });
    assert.equal(chk2.updatesAvailable, 1);
    assert.equal(mgr.state.skills[0].updateAvailable, true);

    // updateAllSkills pulls v2 and clears updateAvailable while keeping enabled=false
    const updAll = await mgr.updateAllSkills({ fetchFn: mockFetch });
    assert.equal(updAll.updatedCount, 1);
    assert.equal(updAll.upToDateCount, 0);
    assert.equal(mgr.state.skills[0].content, 'Speak even shorter v2!');
    assert.equal(mgr.state.skills[0].contentHash, computeContentHash('Speak even shorter v2!'));
    assert.equal(mgr.state.skills[0].updateAvailable, false);
    assert.equal(mgr.state.skills[0].enabled, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Server routes, Chat modal UI, and Dashboard expose Find Skill & Update Skills buttons', () => {
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');

  assert.match(serverMjs, /ensureDefaultCommunitySkills/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/discover/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/install-remote/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/install-pack/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/check-updates/);
  assert.match(serverMjs, /\/api\/chat\/skills-rules\/update/);

  assert.match(chatHtml, /data-sr-tab="discover"/);
  assert.match(chatHtml, /id="btn-sr-open-discover"/);
  assert.match(chatHtml, /id="btn-sr-check-updates"/);
  assert.match(chatHtml, /id="btn-sr-update-all"/);
  assert.match(chatHtml, /id="sr-pane-discover"/);
  assert.match(chatHtml, /id="btn-sr-install-community-pack"/);

  assert.match(chatJs, /fetchDiscoverSkills/);
  assert.match(chatJs, /checkAllLocalSkillUpdates/);
  assert.match(chatJs, /updateAllLocalSkills/);
  assert.match(chatJs, /updateSingleLocalSkill/);

  assert.match(indexHtml, /\/chat\?openSkills=discover/);
  assert.match(indexHtml, /\/chat\?openSkills=skills&amp;action=update/);
});
