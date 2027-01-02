import test from 'node:test';
import assert from 'node:assert/strict';
import { isProjectResolvableTask, resolveTargetProjectForPrompt } from '../../src/routing/smart-project-resolver.mjs';

test('isProjectResolvableTask handles valid and invalid inputs', () => {
  assert.equal(isProjectResolvableTask('tạo ảnh chân dung 4k'), true);
  assert.equal(isProjectResolvableTask('sửa code trang web giùm mình'), true);
  assert.equal(isProjectResolvableTask('df -h'), false);
  assert.equal(isProjectResolvableTask(''), false);
  assert.equal(isProjectResolvableTask(null), false);
  assert.equal(isProjectResolvableTask(12345), false);
});

test('resolveTargetProjectForPrompt handles non-string and empty prompts safely', () => {
  const fixtureProjects = [
    { slug: 'shop-online', name: 'Shop Online', keywords: ['shop', 'ban hang'] },
    { slug: 'blog-tech', name: 'Blog Tech', keywords: ['blog', 'code'] }
  ];

  const res1 = resolveTargetProjectForPrompt({ prompt: null, projects: fixtureProjects, workspaceRoot: '/tmp/ws' });
  assert.equal(res1.status, 'quick_media');

  const res2 = resolveTargetProjectForPrompt({ prompt: '   ', projects: fixtureProjects, workspaceRoot: '/tmp/ws' });
  assert.equal(res2.status, 'quick_media');

  const res3 = resolveTargetProjectForPrompt({ prompt: 999, projects: [], workspaceRoot: '/tmp/ws' });
  assert.equal(res3.status, 'quick_media');
});

test('resolveTargetProjectForPrompt correctly matches happy path project', () => {
  const fixtureProjects = [
    { slug: 'shop-online', name: 'Shop Online', keywords: ['shop', 'ban hang'] },
    { slug: 'blog-tech', name: 'Blog Tech', keywords: ['blog', 'code'] }
  ];

  const res = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh sản phẩm cho shop-online',
    projects: fixtureProjects,
    workspaceRoot: '/tmp/ws',
    explicitProjectSlug: 'shop-online'
  });

  assert.equal(res.status, 'matched');
  assert.equal(res.project.slug, 'shop-online');
  assert.ok(res.targetDir.includes('shop-online'));
});

test('resolveTargetProjectForPrompt handles no-match fallback behavior', () => {
  const fixtureProjects = [
    { slug: 'shop-online', name: 'Shop Online', keywords: ['shop', 'ban hang'] }
  ];

  const res = resolveTargetProjectForPrompt({
    prompt: 'hát một bài ca dao',
    projects: fixtureProjects,
    workspaceRoot: '/tmp/ws'
  });

  assert.equal(res.status, 'quick_media');
  assert.equal(res.project, null);
});

test('resolveTargetProjectForPrompt handles explicit quick media overrides and disambiguation', () => {
  const fixtureProjects = [
    { slug: 'shop-online', name: 'Shop Online', keywords: ['shop'] },
    { slug: 'shop-offline', name: 'Shop Offline', keywords: ['shop'] }
  ];

  const qmRes = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh shop',
    projects: fixtureProjects,
    workspaceRoot: '/tmp/ws',
    quickMediaOverride: true
  });
  assert.equal(qmRes.status, 'quick_media');
  assert.equal(qmRes.reason, 'explicit_quick_media');

  const ambRes = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh cho dự án shop',
    projects: fixtureProjects,
    workspaceRoot: '/tmp/ws',
    history: ['chào bạn']
  });
  assert.equal(ambRes.status, 'ambiguous');
  assert.ok(ambRes.candidates.length >= 2);
});

test('resolveTargetProjectForPrompt handles edge cases: missing projects, path traversal, identical names', () => {
  const resEmpty = resolveTargetProjectForPrompt({ prompt: 'tạo ảnh', projects: null, workspaceRoot: '../../etc' });
  assert.equal(resEmpty.status, 'quick_media');

  const duplicateProjects = [
    { slug: 'shop', name: 'Shop', keywords: ['shop'] },
    { slug: 'shop', name: 'Shop', keywords: ['shop'] }
  ];
  const resDup = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh cho shop',
    projects: duplicateProjects,
    workspaceRoot: '/tmp/ws',
    explicitProjectSlug: 'shop'
  });
  assert.equal(resDup.status, 'matched');
});

test('smart-project-resolver handles undefined/null and malformed input gracefully', () => {
  const res1 = resolveTargetProjectForPrompt(null);
  assert.equal(res1.status, 'quick_media');
  assert.equal(res1.reason, 'no_profile_projects');

  const res2 = resolveTargetProjectForPrompt({ prompt: null, projects: 'not-an-array' });
  assert.equal(res2.status, 'quick_media');

  const res3 = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh cho dự án alpha',
    projects: [{ slug: 'alpha', name: 'Alpha Project' }],
    explicitProjectSlug: 12345
  });
  assert.equal(res3.status, 'matched');
  assert.equal(res3.project.slug, 'alpha');
});

test('smart-project-resolver handles unknown project type & scoring errors safely', () => {
  const res = resolveTargetProjectForPrompt({
    prompt: 'test prompt',
    projects: [{ slug: '', name: '' }],
    workspaceRoot: '/tmp/ws'
  });
  assert.equal(res.status, 'quick_media');
  assert.equal(Array.isArray(res.candidates) || res.status === 'quick_media', true);
});

test('resolveTargetProjectForPrompt handles peer_not_found gracefully', () => {
  const res = resolveTargetProjectForPrompt({
    prompt: 'sinh ảnh cho dự án thiếu peer',
    explicitProjectSlug: 'peer_not_found',
    projects: [{ slug: 'alpha', name: 'Alpha Project' }],
    workspaceRoot: '/tmp/workspace'
  });
  assert.strictEqual(res.status, 'quick_media');
  assert.strictEqual(res.reason, 'peer_not_found_fallback');
});

test('should handle peer_not_found gracefully', () => {
  const opts = {
    prompt: 'Create an image',
    history: [],
    projects: [],
    activeProjectSlug: '',
    explicitProjectSlug: 'peer_not_found',
    quickMediaOverride: false,
    workspaceRoot: '/path/to/workspace',
    mediaKind: 'image'
  };

  const result = resolveTargetProjectForPrompt(opts);

  assert.strictEqual(result.status, 'quick_media');
  assert.strictEqual(result.confidence, 0.9);
  assert.strictEqual(result.project, null);
  assert.strictEqual(result.targetDir, '/path/to/workspace/_quick-media');
  assert.strictEqual(result.badge, '⚡ _quick-media');
  assert.strictEqual(result.reason, 'peer_not_found_fallback');
});

test('resolveTargetProjectForPrompt handles HEALTH_MONITOR_FAIL and peer_not_found signals', () => {
  const result = resolveTargetProjectForPrompt({
    explicitProjectSlug: 'health_monitor_fail',
    workspaceRoot: '/tmp'
  });
  assert.strictEqual(result.status, 'quick_media');
  assert.strictEqual(result.reason, 'peer_not_found_fallback');

  const result2 = resolveTargetProjectForPrompt({
    explicitProjectSlug: 'peer_123_timeout',
    workspaceRoot: '/tmp'
  });
  assert.strictEqual(result2.status, 'quick_media');
  assert.strictEqual(result2.reason, 'peer_not_found_fallback');
});

test('resolveTargetProjectForPrompt handles additional edge cases robustly', () => {
  const resEmpty = resolveTargetProjectForPrompt({ prompt: '', projects: [], workspaceRoot: '' });
  assert.strictEqual(resEmpty.status, 'quick_media');
  
  const resNull = resolveTargetProjectForPrompt(undefined);
  assert.strictEqual(resNull.status, 'quick_media');
  assert.strictEqual(resNull.reason, 'no_profile_projects');
});

test('resolveTargetProjectForPrompt handles empty options and empty identifiers', () => {
  const empty = resolveTargetProjectForPrompt({});
  assert.equal(empty.status, 'quick_media');
  assert.equal(empty.reason, 'no_profile_projects');
  assert.equal(empty.project, null);

  const emptyExplicit = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh cho dự án alpha',
    projects: [],
    workspaceRoot: '/tmp/ws',
    explicitProjectSlug: ''
  });
  assert.equal(emptyExplicit.status, 'quick_media');
  assert.equal(emptyExplicit.reason, 'no_profile_projects');

  const blankExplicit = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh cho dự án alpha',
    projects: [],
    workspaceRoot: '/tmp/ws',
    explicitProjectSlug: '   '
  });
  assert.equal(blankExplicit.status, 'quick_media');
  assert.equal(blankExplicit.reason, 'no_profile_projects');
});

test('resolveTargetProjectForPrompt ignores malformed and empty project candidates', () => {
  const result = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh cho dự án alpha',
    projects: [
      null,
      { slug: '', name: '' },
      { slug: '   ', name: '' },
      { slug: 'alpha', name: 'Alpha Project', keywords: ['alpha'] }
    ],
    workspaceRoot: '/tmp/ws'
  });

  assert.equal(result.status, 'matched');
  assert.equal(result.project.slug, 'alpha');
  assert.equal(result.targetDir.includes('alpha'), true);
});

test('isProjectResolvableTask handles null and undefined inputs safely', () => {
  assert.strictEqual(isProjectResolvableTask(null), false);
  assert.strictEqual(isProjectResolvableTask(undefined), false);
  assert.strictEqual(isProjectResolvableTask(''), false);
  assert.strictEqual(isProjectResolvableTask('tạo ảnh anime cho shop'), true);
});

test('resolveTargetProjectForPrompt handles empty and invalid inputs gracefully', () => {
  const resNull = resolveTargetProjectForPrompt(null);
  assert.strictEqual(resNull.status, 'quick_media');
  
  const resEmpty = resolveTargetProjectForPrompt({});
  assert.strictEqual(resEmpty.status, 'quick_media');
  
  const resPrimitive = resolveTargetProjectForPrompt('tạo ảnh');
  assert.strictEqual(resPrimitive.status, 'quick_media');
});

test('resolveTargetProjectForPrompt matches explicit project or quick media correctly', () => {
  const projects = [
    { slug: 'shop-thoi-trang', name: 'Shop Thời Trang', keywords: ['ao', 'quan'] }
  ];
  const res = resolveTargetProjectForPrompt({
    prompt: 'tạo áo mới cho shop thời trang',
    projects,
    workspaceRoot: '/tmp/workspace'
  });
  assert.strictEqual(res.status, 'matched');
  assert.strictEqual(res.project.slug, 'shop-thoi-trang');
});

test('smart-project-resolver handles additional deep edge cases for robust coverage', () => {
  const res = resolveTargetProjectForPrompt({
    prompt: 'tạo ảnh sản phẩm',
    projects: [{ slug: 'shop-online', name: 'Shop Online', keywords: ['shop'] }],
    explicitProjectSlug: 'non-existent',
    workspaceRoot: '/tmp/ws'
  });
  assert.equal(res.status, 'quick_media');
});
