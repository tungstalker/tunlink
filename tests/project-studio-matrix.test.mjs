import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeProjectDependencyMatrix } from '../src/project-matrix.mjs';
import { LocalAiSkillManager } from '../src/local-ai-skills.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('analyzeProjectDependencyMatrix scans JS/HTML/CSS/Python file links, N×N grid, hubs, and promptSummary', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-matrix-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'public'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'src', 'app.mjs'),
      "import express from 'express';\nimport { helper } from './helper.mjs';\nexport default () => helper();\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'helper.mjs'),
      "import { util } from './util.js';\nexport function helper() { return util(); }\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'util.js'),
      "export function util() { return 42; }\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, 'public', 'index.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><script src="/ui.js"></script></body></html>'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'public', 'ui.js'),
      "import './extra.js';\nconsole.log('ui');\n"
    );
    fs.writeFileSync(path.join(tmpDir, 'public', 'extra.js'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(tmpDir, 'public', 'app.css'), '@import "./tokens.css";\nbody{}\n');
    fs.writeFileSync(path.join(tmpDir, 'public', 'tokens.css'), ':root{}\n');
    fs.writeFileSync(path.join(tmpDir, 'orphan.py'), 'import os\nprint("hi")\n');

    const mx = analyzeProjectDependencyMatrix(tmpDir);
    assert.equal(mx.summary.totalFiles, 9);
    assert.ok(mx.summary.totalEdges >= 5);
    assert.ok(mx.edges.some((e) => e.from === 'src/app.mjs' && e.to === 'src/helper.mjs'));
    assert.ok(mx.edges.some((e) => e.from === 'src/helper.mjs' && e.to === 'src/util.js'));
    assert.ok(mx.edges.some((e) => e.from === 'public/index.html' && e.to === 'public/ui.js'));
    assert.ok(mx.edges.some((e) => e.from === 'public/index.html' && e.to === 'public/app.css'));
    assert.ok(mx.edges.some((e) => e.from === 'public/ui.js' && e.to === 'public/extra.js'));
    assert.ok(mx.edges.some((e) => e.from === 'public/app.css' && e.to === 'public/tokens.css'));

    const helperRec = mx.files.find((f) => f.path === 'src/helper.mjs');
    assert.deepEqual(helperRec.imports, ['src/util.js']);
    assert.deepEqual(helperRec.importedBy, ['src/app.mjs']);

    const appRec = mx.files.find((f) => f.path === 'src/app.mjs');
    assert.ok(appRec.externalDeps.includes('express'));

    const orphanRec = mx.files.find((f) => f.path === 'orphan.py');
    assert.equal(orphanRec.linkCount, 0);

    assert.ok(mx.matrixTop.labels.length >= 2);
    assert.equal(mx.matrixTop.cells.length, mx.matrixTop.labels.length);
    assert.match(mx.promptSummary, /src\/helper\.mjs/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LocalAiSkillManager stores per-project Harness + User Notes + Matrix summary and injects into universal prompt context', () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skills-'));
  try {
    const mgr = new LocalAiSkillManager({ dataDir: tmpData });
    mgr.upsertRule({
      name: 'Bắt buộc check file liên quan',
      priority: 'always',
      content: 'Luôn kiểm tra file caller trước khi sửa API.',
      scope: 'project',
      projectKey: 'node-1:proj-a'
    });
    mgr.upsertSkill({
      name: 'Backend Architect',
      content: 'Ưu tiên viết module ESM tách bạch.',
      scope: 'project',
      projectKey: 'node-1:proj-a'
    });
    mgr.upsertProjectProfile('node-1:proj-a', {
      userNotes: 'Không sửa thư mục data/. Mọi API route đặt trong src/server.mjs.',
      includeMatrixInPrompt: true,
      harness: {
        testCommand: 'node --test tests/*.test.mjs',
        buildCommand: 'node --check src/server.mjs',
        lintCommand: 'npm run lint',
        verifyChecklist: '1. Chạy node --check\n2. Chạy unit test pass 100%',
        autoVerify: true
      }
    });
    mgr.updateCachedMatrixSummary('node-1:proj-a', '- src/server.mjs (5 link): -> gọi [src/swarm.mjs]');

    const pub = mgr.getPublicState({ workspaceKey: 'node-1:proj-a' });
    assert.equal(pub.activeCounts.hasHarness, true);
    assert.equal(pub.activeCounts.hasUserNotes, true);
    assert.equal(pub.profile.harness.testCommand, 'node --test tests/*.test.mjs');

    const promptCtx = mgr.buildPromptContext({ instruction: 'Sửa API', workspaceKey: 'node-1:proj-a' });
    assert.match(promptCtx, /LƯU Ý QUAN TRỌNG TỪ NGƯỜI DÙNG/);
    assert.match(promptCtx, /Không sửa thư mục data/);
    assert.match(promptCtx, /HARNESS & QUY TRÌNH KIỂM CHỨNG/);
    assert.match(promptCtx, /node --test tests\/\*\.test\.mjs/);
    assert.match(promptCtx, /MA TRẬN LIÊN KẾT FILE DỰ ÁN/);
    assert.match(promptCtx, /src\/server\.mjs/);

    // Re-load from disk to confirm persistence
    const mgrReloaded = new LocalAiSkillManager({ dataDir: tmpData });
    assert.equal(mgrReloaded.getProjectProfile('node-1:proj-a').userNotes, 'Không sửa thư mục data/. Mọi API route đặt trong src/server.mjs.');
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Easy Mode exposes Project & Skill/Rule/Harness Studio, and Backend + CLI + API wires Harness & Matrix end-to-end', () => {
  const easyCss = fs.readFileSync(path.join(ROOT_DIR, 'public/easy-mode.css'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const swarmJs = fs.readFileSync(path.join(ROOT_DIR, 'src/swarm.mjs'), 'utf8');

  // Easy mode no longer hides #btn-open-skills-rules or #active-workspace-pill
  assert.doesNotMatch(easyCss, /html\[data-ui-mode="easy"\] #btn-open-skills-rules/);
  assert.doesNotMatch(easyCss, /html\[data-ui-mode="easy"\] #active-workspace-pill/);

  // Chat UI tabs & controls
  assert.match(chatHtml, /data-sr-tab="harness"/);
  assert.match(chatHtml, /data-sr-tab="matrix"/);
  assert.match(chatHtml, /id="sr-harness-form"/);
  assert.match(chatHtml, /id="sr-user-notes"/);
  assert.match(chatHtml, /id="sr-pane-matrix"/);
  assert.match(chatJs, /\/api\/chat\/skills-rules\/profile/);
  assert.match(chatJs, /\/api\/chat\/project-matrix/);
  assert.match(chatJs, /renderProjectMatrixPane/);

  // Server endpoints & Swarm CLI system prompt injection
  assert.match(serverJs, /'\/api\/chat\/skills-rules\/profile'/);
  assert.match(serverJs, /'\/api\/chat\/project-matrix'/);
  assert.match(serverJs, /'\/api\/swarm\/project-matrix'/);
  assert.match(swarmJs, /const sysMsg = \(messages \|\| \[\]\)\.find/);
});
