import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const {
  PROJECT_CONTEXT_DIR_NAME,
  PROJECT_CONTEXT_MD_NAME,
  PROJECT_CONTEXT_JSON_NAME,
  scanFolderContextHints,
  validateRelocatePaths,
  ProjectContextManager
} = await import('../src/project-context.mjs');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('scanFolderContextHints auto-detects Node/React/Vite stack, key files, and README', () => {
  const dir = mkTmp('tunlink-pctx-scan-');
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules', 'ignored'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: 'demo-shop',
      scripts: { dev: 'vite', test: 'node --test' },
      dependencies: { react: '^19.0.0', express: '^5.0.0' },
      devDependencies: { vite: '^6.0.0', typescript: '^5.0.0' }
    }));
    fs.writeFileSync(path.join(dir, 'README.md'), '# Demo Shop\nOnline storefront for TunLink.');
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const x = 1;');

    const scan = scanFolderContextHints(dir);
    assert.equal(scan.exists, true);
    assert.equal(scan.isDir, true);
    assert.ok(scan.stack.includes('Node.js'));
    assert.ok(scan.stack.includes('React'));
    assert.ok(scan.stack.includes('Express'));
    assert.ok(scan.stack.includes('Vite'));
    assert.ok(scan.stack.includes('TypeScript'));
    assert.ok(scan.key_files.includes('src/'));
    assert.ok(scan.key_files.includes('package.json'));
    assert.equal(scan.key_files.includes('node_modules/'), false);
    assert.ok(scan.readmeSnippet.includes('Demo Shop'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ProjectContextManager persists context, mirrors .tunlink/CONTEXT.md, records runs, and builds anti-nag prompt', () => {
  const dataDir = mkTmp('tunlink-pctx-data-');
  const projDir = mkTmp('tunlink-pctx-proj-');
  try {
    fs.writeFileSync(path.join(projDir, 'package.json'), JSON.stringify({ name: 'alpha', dependencies: { express: '4' } }));
    const cfg = {
      nodeId: 'node-host',
      projects: [{ id: 'alpha', name: 'Alpha App', path: projDir, description: 'Build invoice SaaS' }]
    };
    const mgr = new ProjectContextManager({ dataDir, getConfig: () => cfg, saveConfig: () => {} });

    const ctx = mgr.getContext('alpha', { hostNodeId: 'node-host', autoScan: true });
    assert.equal(ctx.goal, 'Build invoice SaaS');
    assert.ok(ctx.stack.includes('Express'));
    assert.equal(ctx.folder_health.hasContextFile, true);
    assert.equal(fs.existsSync(path.join(projDir, PROJECT_CONTEXT_DIR_NAME, PROJECT_CONTEXT_MD_NAME)), true);
    assert.equal(fs.existsSync(path.join(projDir, PROJECT_CONTEXT_DIR_NAME, PROJECT_CONTEXT_JSON_NAME)), true);

    mgr.updateContext('alpha', {
      rules: 'Luôn trả lời tiếng Việt và chạy test trước khi báo xong.',
      addDecision: 'Dùng Tailscale nội bộ, không mở port public.',
      addTask: { title: 'Hoàn thiện API thanh toán', status: 'in_progress' }
    }, { hostNodeId: 'node-host' });

    mgr.recordRunOutcome({
      projectId: 'alpha',
      hostNodeId: 'node-host',
      jobId: 'job-1',
      instruction: 'Tạo endpoint /invoices',
      status: 'done',
      summary: 'Đã thêm GET/POST /invoices và test pass.',
      files: ['src/invoices.mjs'],
      engine: 'local-ai',
      model: 'qwen2.5-coder:7b',
      nodeName: 'node-host'
    });

    const promptBlock = mgr.buildPromptBlock('alpha', { hostNodeId: 'node-host' });
    assert.ok(promptBlock.includes('Alpha App'));
    assert.ok(promptBlock.includes('Build invoice SaaS'));
    assert.ok(promptBlock.includes('Express'));
    assert.ok(promptBlock.includes('Tailscale nội bộ'));
    assert.ok(promptBlock.includes('Hoàn thiện API thanh toán'));
    assert.ok(promptBlock.includes('/invoices'));
    assert.ok(promptBlock.includes('KHÔNG hỏi lại'));

    // Fresh instance reloads durable context from disk
    const mgr2 = new ProjectContextManager({ dataDir, getConfig: () => cfg, saveConfig: () => {} });
    const reloaded = mgr2.getContext('alpha', { hostNodeId: 'node-host' });
    assert.equal(reloaded.decisions.length, 1);
    assert.equal(reloaded.recent_runs.length, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('bindOrRelocateFolder supports bind, move, copy, replica primary path sync, and safety guards', () => {
  const dataDir = mkTmp('tunlink-pctx-rel-data-');
  const srcDir = mkTmp('tunlink-pctx-src-');
  const moveDst = path.join(os.tmpdir(), `tunlink-pctx-moved-${Date.now()}`);
  const copyDst = path.join(os.tmpdir(), `tunlink-pctx-copied-${Date.now()}`);
  const nonEmptyDst = mkTmp('tunlink-pctx-nonempty-');
  const bindDst = mkTmp('tunlink-pctx-bind-');

  try {
    fs.writeFileSync(path.join(srcDir, 'app.js'), 'console.log("hi");', 'utf8');
    fs.writeFileSync(path.join(nonEmptyDst, 'existing.txt'), 'keep', 'utf8');
    const cfg = {
      nodeId: 'node-a',
      projects: [{
        id: 'relproj',
        name: 'RelProj',
        path: srcDir,
        storage: { primary: { role: 'primary', tier: 'ssd', node_id: 'node-a', path: srcDir } }
      }]
    };
    const mgr = new ProjectContextManager({ dataDir, getConfig: () => cfg, saveConfig: () => {} });
    mgr.updateContext('relproj', { goal: 'Keep context across moves' }, { hostNodeId: 'node-a' });

    // Safety guards
    if (process.platform !== 'win32') {
      assert.throws(() => validateRelocatePaths({ oldPath: srcDir, targetPath: '/', mode: 'bind' }), (e) => e.code === 'PROJECT_FOLDER_INVALID_TARGET');
    }
    assert.throws(() => validateRelocatePaths({ oldPath: srcDir, targetPath: path.join(srcDir, 'sub'), mode: 'move' }), (e) => e.code === 'PROJECT_FOLDER_INVALID_TARGET');
    assert.throws(() => validateRelocatePaths({ oldPath: srcDir, targetPath: nonEmptyDst, mode: 'move' }), (e) => e.code === 'PROJECT_FOLDER_TARGET_NOT_EMPTY');

    // MOVE: physically moves files, removes old dir, updates primary path & preserves context
    const moved = mgr.bindOrRelocateFolder('relproj', { targetPath: moveDst, mode: 'move' });
    assert.equal(moved.ok, true);
    assert.equal(fs.existsSync(srcDir), false);
    assert.equal(fs.readFileSync(path.join(moveDst, 'app.js'), 'utf8'), 'console.log("hi");');
    assert.equal(cfg.projects[0].path, moveDst);
    assert.equal(cfg.projects[0].storage.primary.path, moveDst);
    assert.equal(moved.context.goal, 'Keep context across moves');
    assert.equal(moved.context.folder_history[0].mode, 'move');

    // COPY: copies to copyDst, keeps moveDst intact
    const copied = mgr.bindOrRelocateFolder('relproj', { targetPath: copyDst, mode: 'copy' });
    assert.equal(copied.ok, true);
    assert.equal(fs.existsSync(path.join(moveDst, 'app.js')), true);
    assert.equal(fs.existsSync(path.join(copyDst, 'app.js')), true);
    assert.equal(cfg.projects[0].path, copyDst);

    // BIND: re-points path without moving files
    const bound = mgr.bindOrRelocateFolder('relproj', { targetPath: bindDst, mode: 'bind' });
    assert.equal(bound.ok, true);
    assert.equal(cfg.projects[0].path, bindDst);
    assert.equal(bound.context.folder_history.length, 3);
  } finally {
    for (const d of [dataDir, srcDir, moveDst, copyDst, bindDst, nonEmptyDst]) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }
});

test('swarm.mjs, server.mjs, chat.html, chat.js, and app.js wire project context & folder relocate', () => {
  const swarmSrc = readFileSync(fileURLToPath(new URL('../src/swarm.mjs', import.meta.url)), 'utf8');
  const serverSrc = readFileSync(fileURLToPath(new URL('../src/server.mjs', import.meta.url)), 'utf8');
  const chatHtml = readFileSync(fileURLToPath(new URL('../public/chat.html', import.meta.url)), 'utf8');
  const chatJs = readFileSync(fileURLToPath(new URL('../public/chat.js', import.meta.url)), 'utf8');
  const appJs = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

  assert.ok(swarmSrc.includes('_getProjectContextBlock'));
  assert.ok(swarmSrc.includes('_recordProjectContextAfterJob'));
  assert.ok(swarmSrc.includes('plannerProjectContextHint'));
  assert.ok(swarmSrc.includes('workerProjectCtx'));

  const peerProjSrc = readFileSync(fileURLToPath(new URL('../src/routes/peer-ai-projects-routes.mjs', import.meta.url)), 'utf8');
  assert.ok(serverSrc.includes("'/api/chat/projects/context'"));
  assert.ok(serverSrc.includes("'/api/chat/projects/folder'"));
  assert.ok(peerProjSrc.includes("'/api/peer-ai/projects/context'"));
  assert.ok(peerProjSrc.includes("'/api/peer-ai/projects/folder'"));

  assert.ok(chatHtml.includes('id="project-context-bar"'));
  assert.ok(chatHtml.includes('id="project-context-modal"'));
  assert.ok(chatHtml.includes('id="proj-folder-mode-box"'));
  assert.ok(chatJs.includes('/api/chat/projects/context'));
  assert.ok(chatJs.includes('/api/chat/projects/folder'));
  assert.ok(appJs.includes('editDashboardProjectContext'));
  assert.ok(appJs.includes('relocateDashboardProjectFolder'));
});
