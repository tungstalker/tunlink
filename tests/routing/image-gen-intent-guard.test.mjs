import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPromptIntent,
  isTechnicalSystemTaskPrompt,
  isExplicitDesignStudioPrompt,
  shouldSkipOllamaPullFastPath,
  shouldTriggerImageGenIntent,
  shouldRouteImageGenBeforeStudio,
  shouldRouteVideoGenComfyBeforeStudio,
  selectBestComfyMediaWorker
} from '../../src/routing/image-gen-intent-guard.mjs';

test('classifyPromptIntent handles null and empty inputs gracefully', () => {
  const resNull = classifyPromptIntent(null);
  assert.strictEqual(resNull.allow, false);
  assert.strictEqual(resNull.reason, 'empty_prompt');

  const resEmpty = classifyPromptIntent('');
  assert.strictEqual(resEmpty.allow, false);

  const resObj = classifyPromptIntent({ toString: () => 'tạo ảnh mèo' });
  assert.strictEqual(resObj.allow, true);
});

test('isTechnicalSystemTaskPrompt and isExplicitDesignStudioPrompt safety checks', () => {
  assert.strictEqual(isTechnicalSystemTaskPrompt(null), false);
  assert.strictEqual(isTechnicalSystemTaskPrompt('npm install express'), true);
  assert.strictEqual(isExplicitDesignStudioPrompt(null), false);
  assert.strictEqual(isExplicitDesignStudioPrompt('tao layout figma'), true);
});

test('shouldSkipOllamaPullFastPath and prompt routers', () => {
  assert.strictEqual(shouldSkipOllamaPullFastPath(null), false);
  assert.strictEqual(shouldSkipOllamaPullFastPath('model.safetensors'), true);
  assert.strictEqual(shouldTriggerImageGenIntent('tạo ảnh anime'), true);
  assert.strictEqual(shouldRouteImageGenBeforeStudio('tạo ảnh'), true);
  assert.strictEqual(shouldRouteVideoGenComfyBeforeStudio('tạo video wan2.2'), true);
});

test('selectBestComfyMediaWorker handles null nodes and options robustly', () => {
  const best = selectBestComfyMediaWorker(null, null);
  assert.strictEqual(best, null);

  const nodes = [
    {
      nodeId: 'node-1',
      online: true,
      imageEngine: {
        installed: true,
        installedPresets: ['z-image-turbo-int8'],
        activePreset: 'z-image-turbo-int8',
        running: false
      },
      vramGb: 16
    }
  ];

  const res = selectBestComfyMediaWorker(nodes, { mediaKind: 'image' });
  assert.ok(res);
  assert.strictEqual(res.node.nodeId, 'node-1');
  assert.strictEqual(res.presetId, 'z-image-turbo-int8');
});
