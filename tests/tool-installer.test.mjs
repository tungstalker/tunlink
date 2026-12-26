import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadToolsManifest,
  getToolsStatus,
  streamToolInstall,
  buildInstalledToolsPromptBlock,
  invalidateToolsStatusCache
} from '../src/tool-installer.mjs';
import { getEnhancedEnv } from '../src/ai-models.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('tools_manifest.json defines all 5 required AI video/media tools with multi-OS commands', () => {
  const manifest = loadToolsManifest(path.join(ROOT_DIR, 'tools_manifest.json'));
  assert.ok(Array.isArray(manifest.tools));

  const requiredIds = ['ffmpeg', 'edge-tts', 'playwright', 'remotion', 'comfyui', 'sculta', 'typst', 'd2', 'marp-cli', 'yt-dlp', 'resvg', 'pandoc', 'duckdb', 'jq', 'sharp-img'];
  const byId = new Map(manifest.tools.map((t) => [t.id, t]));

  for (const id of requiredIds) {
    const tool = byId.get(id);
    assert.ok(tool, `Manifest must include tool "${id}"`);
    assert.ok(tool.name && tool.description, `Tool "${id}" must have name and description`);
    assert.ok(tool.check_cmd, `Tool "${id}" must define check_cmd`);
    for (const osKey of ['linux', 'darwin', 'win32']) {
      assert.equal(
        typeof tool.install_cmds?.[osKey],
        'string',
        `Tool "${id}" must define install_cmds.${osKey}`
      );
      assert.ok(tool.install_cmds[osKey].trim().length > 0);
    }
  }

  assert.equal(byId.get('playwright').verify_chromium, true);
  assert.equal(byId.get('comfyui').requires_gpu, true);
});

test('getEnhancedEnv prepends isolated TUNLINK_TOOLS_DIR paths and PLAYWRIGHT_BROWSERS_PATH', () => {
  const fakeToolsDir = path.join(os.tmpdir(), 'tunlink-test-tools-env');
  const env = getEnhancedEnv({ ...process.env, TUNLINK_TOOLS_DIR: fakeToolsDir });
  assert.equal(env.TUNLINK_TOOLS_DIR, path.resolve(fakeToolsDir));
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, path.join(path.resolve(fakeToolsDir), 'playwright-browsers'));
  assert.ok(env.PATH.includes(path.join(path.resolve(fakeToolsDir), 'bin')));
  assert.ok(env.PATH.includes(path.join(path.resolve(fakeToolsDir), 'node', 'node_modules', '.bin')));
});

test('getToolsStatus probes all 5 tools and NVIDIA GPU safely on current host', async () => {
  invalidateToolsStatusCache();
  const status = await getToolsStatus({ force: true });
  assert.equal(status.ok, true);
  assert.equal(typeof status.gpu?.available, 'boolean');
  assert.ok(Array.isArray(status.gpu?.gpus));
  assert.equal(typeof status.gpu?.summary, 'string');
  assert.ok(status.tools.length >= 5, `expected at least 5 tools, got ${status.tools.length}`);

  for (const t of status.tools) {
    assert.equal(typeof t.installed, 'boolean');
    assert.equal(typeof t.gpu_supported, 'boolean');
    assert.equal(typeof t.installable, 'boolean');
  }
  assert.equal(status.installedIds.length + status.missingIds.length, status.tools.length);
});

test('streamToolInstall streams start/log/done events and transitions tool installed false -> true', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-tool-installer-'));
  const manifestPath = path.join(tmpDir, 'tools_manifest.json');
  const toolsDir = path.join(tmpDir, 'tools');

  const isWin = process.platform === 'win32';
  const markerCheck = isWin
    ? 'if (Test-Path (Join-Path $env:TUNLINK_TOOLS_DIR "bin\\demo-tool.txt")) { "demo-tool 1.2.3"; exit 0 } else { exit 1 }'
    : 'test -f "$TUNLINK_TOOLS_DIR/bin/demo-tool.txt" && cat "$TUNLINK_TOOLS_DIR/bin/demo-tool.txt"';
  const markerInstall = isWin
    ? 'New-Item -ItemType Directory -Force -Path (Join-Path $env:TUNLINK_TOOLS_DIR "bin") | Out-Null; Write-Host "Installing demo-tool..."; Set-Content -Path (Join-Path $env:TUNLINK_TOOLS_DIR "bin\\demo-tool.txt") -Value "demo-tool 1.2.3"'
    : 'mkdir -p "$TUNLINK_TOOLS_DIR/bin" && echo "Installing demo-tool..." && echo "demo-tool 1.2.3" > "$TUNLINK_TOOLS_DIR/bin/demo-tool.txt"';

  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      version: '1.0.0',
      tools: [
        {
          id: 'demo-tool',
          name: 'Demo Video Tool',
          icon: '🎬',
          category: 'video',
          description: 'Synthetic tool for streaming install verification.',
          role_for_ai: 'Run demo-tool',
          check_cmd: markerCheck,
          install_cmds: {
            linux: markerInstall,
            darwin: markerInstall,
            win32: markerInstall
          }
        }
      ]
    }),
    'utf8'
  );

  try {
    const unknownRes = streamToolInstall('not-in-manifest', { manifestPath, toolsDir });
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.statusCode, 404);

    invalidateToolsStatusCache();
    const before = await getToolsStatus({ force: true, manifestPath, toolsDir });
    assert.equal(before.tools[0].installed, false);

    const events = [];
    const run = streamToolInstall('demo-tool', {
      manifestPath,
      toolsDir,
      onEvent: (evt) => events.push(evt)
    });
    assert.equal(run.ok, true);
    const done = await run.promise;

    assert.equal(done.ok, true);
    assert.equal(done.installed, true);
    assert.equal(done.exitCode, 0);
    assert.equal(events[0].type, 'start');
    assert.ok(events.some((e) => e.type === 'log' && e.line.includes('Installing demo-tool')));
    assert.equal(events[events.length - 1].type, 'done');

    const after = await getToolsStatus({ force: true, manifestPath, toolsDir });
    assert.equal(after.tools[0].installed, true);
    assert.match(after.tools[0].version, /demo-tool 1\.2\.3/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    invalidateToolsStatusCache();
  }
});

test('buildInstalledToolsPromptBlock formats installed/missing tools and swarm.mjs injects it into Planner', () => {
  const block = buildInstalledToolsPromptBlock({
    gpu: { available: false, gpus: [], summary: 'Không có NVIDIA GPU' },
    tools: [
      {
        id: 'ffmpeg',
        name: 'FFmpeg',
        version: 'ffmpeg version 6.1',
        role_for_ai: 'Ghép video & phụ đề',
        description: 'Xử lý video',
        requires_gpu: false,
        installed: true
      },
      {
        id: 'comfyui',
        name: 'ComfyUI (Docker GPU)',
        description: 'Render AI GPU',
        requires_gpu: true,
        installed: false
      }
    ]
  });

  assert.match(block, /CÔNG CỤ TẠO VIDEO & MEDIA CỤC BỘ/);
  assert.match(block, /ffmpeg \(FFmpeg/);
  assert.match(block, /comfyui \(ComfyUI/);
  assert.match(block, /1-Click Tool Installer/);

  const swarmSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'swarm.mjs'), 'utf8');
  assert.match(swarmSrc, /buildInstalledToolsPromptBlock/);
  assert.match(swarmSrc, /toolsHint/);
});

test('server.mjs, slots.mjs, and frontend files expose 1-Click Tool Installer routes & UI', () => {
  assert.equal(isAllowedPortalSlotApiPath('/api/tools/status'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/tools/install/ffmpeg'), true);

  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverSrc, /\/api\/tools\/status/);
  assert.match(serverSrc, /\\?\/api\\?\/tools\\?\/install/);
  assert.match(serverSrc, /text\/event-stream/);

  const htmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(htmlSrc, /id="card-tool-installer"/);
  assert.match(htmlSrc, /\/tool-installer\.css/);
  assert.match(htmlSrc, /\/tool-installer\.js/);

  const jsSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'tool-installer.js'), 'utf8');
  assert.match(jsSrc, /\/api\/tools\/status/);
  assert.match(jsSrc, /\/api\/tools\/install\//);
  assert.match(jsSrc, /getReader\(\)/);
});
