import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractPromptPreview } from '../src/activity-matrix.mjs';

test('extractPromptPreview extracts last user prompt, redacts secrets, handles multimodal, and truncates', () => {
  assert.equal(extractPromptPreview('   #   Hello\n  world   '), 'Hello world');
  assert.equal(
    extractPromptPreview({
      messages: [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'First prompt' },
        { role: 'assistant', content: 'Reply' },
        { role: 'user', content: [{ type: 'text', text: 'Analyze this image with sk-1234567890abcdef' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aaa' } }] }
      ]
    }),
    'Analyze this image with [REDACTED]'
  );
  const long = extractPromptPreview({ prompt: 'a'.repeat(200) }, 40);
  assert.equal(long.length, 40);
  assert.ok(long.endsWith('…'));
});

test('server.mjs and external-api.mjs pass extractPromptPreview to matrix.beginFlow', () => {
  const srv = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.match(srv, /extractPromptPreview\(parsedBody/);
  const ext = fs.readFileSync(new URL('../src/external-api.mjs', import.meta.url), 'utf8');
  assert.match(ext, /extractPromptPreview\(\{\s*messages\s*\}/);
});

test('topology-flow.js shows running task detail, recent tasks, loopWarning, and refreshes tooltip live', () => {
  const js = fs.readFileSync(new URL('../public/topology-flow.js', import.meta.url), 'utf8');
  assert.match(js, /loopWarning/);
  assert.match(js, /Nghi bị loop/);
  assert.match(js, /topo-tip-task-box/);
  assert.match(js, /state\.hoverTip/);
  assert.match(js, /showHoverTip\(state\.hoverTip\.nodeId/);
  const css = fs.readFileSync(new URL('../public/topology-flow.css', import.meta.url), 'utf8');
  assert.match(css, /\.topo-tip-loop/);
  assert.match(css, /\.topo-tip-task-box/);
});
