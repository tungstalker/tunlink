import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isTechnicalSystemTaskPrompt,
  isExplicitDesignStudioPrompt,
  shouldSkipOllamaPullFastPath,
  shouldTriggerImageGenIntent,
  shouldRouteImageGenBeforeStudio,
  shouldRouteVideoGenComfyBeforeStudio,
  selectBestComfyMediaWorker
} from '../src/routing/image-gen-intent-guard.mjs';

test('isTechnicalSystemTaskPrompt handles strings and edge inputs', () => {
  assert.equal(isTechnicalSystemTaskPrompt('run bash script'), true);
  assert.equal(isTechnicalSystemTaskPrompt('hello world'), false);
  assert.equal(isTechnicalSystemTaskPrompt(''), false);
  assert.equal(isTechnicalSystemTaskPrompt(null), false);
  assert.equal(isTechnicalSystemTaskPrompt(undefined), false);
  assert.equal(isTechnicalSystemTaskPrompt(12345), false);
});

test('isExplicitDesignStudioPrompt detects design keywords', () => {
  assert.equal(isExplicitDesignStudioPrompt('create a landing page with svg'), true);
  assert.equal(isExplicitDesignStudioPrompt('simple chat message'), false);
  assert.equal(isExplicitDesignStudioPrompt(''), false);
  assert.equal(isExplicitDesignStudioPrompt(null), false);
});

test('shouldSkipOllamaPullFastPath detects comfyui or safetensors blocks', () => {
  assert.equal(shouldSkipOllamaPullFastPath('please use comfyui'), true);
  assert.equal(shouldSkipOllamaPullFastPath('model.safetensors'), true);
  assert.equal(shouldSkipOllamaPullFastPath('normal text prompt'), false);
  assert.equal(shouldSkipOllamaPullFastPath(''), false);
  assert.equal(shouldSkipOllamaPullFastPath(null), false);
});

test('shouldTriggerImageGenIntent positive and negative cases', () => {
  assert.equal(shouldTriggerImageGenIntent('tạo ảnh mèo dễ thương'), true);
  assert.equal(shouldTriggerImageGenIntent('generate an image of a sunset'), true);
  assert.equal(shouldTriggerImageGenIntent('đọc ảnh này hộ tôi'), false);
  assert.equal(shouldTriggerImageGenIntent('chạy lệnh shell cài model'), false);
  assert.equal(shouldTriggerImageGenIntent(''), false);
  assert.equal(shouldTriggerImageGenIntent(null), false);
});

test('shouldRouteImageGenBeforeStudio respects studio conflict', () => {
  assert.equal(shouldRouteImageGenBeforeStudio('tạo ảnh logo svg'), false);
  assert.equal(shouldTriggerImageGenIntent('tạo ảnh phong cảnh'), true);
});

test('shouldRouteVideoGenComfyBeforeStudio detects video gen intent', () => {
  assert.equal(shouldRouteVideoGenComfyBeforeStudio('tạo 1 video phong cảnh'), true);
  assert.equal(shouldRouteVideoGenComfyBeforeStudio('chạy lệnh shell'), false);
  assert.equal(shouldRouteVideoGenComfyBeforeStudio(''), false);
  assert.equal(shouldRouteVideoGenComfyBeforeStudio(null), false);
});

test('selectBestComfyMediaWorker selects correct node and preset', () => {
  const nodes = [
    {
      nodeId: 'node-1',
      online: true,
      imageEngine: {
        installed: true,
        installedPresets: ['z-image-turbo-int8', 'sdxl'],
        activePreset: 'sdxl',
        running: false
      },
      vramGb: 16
    },
    {
      nodeId: 'node-2',
      online: true,
      imageEngine: {
        installed: true,
        installedPresets: ['wan2.2-ti2v-5b'],
        activePreset: 'wan2.2-ti2v-5b',
        running: true
      },
      vramGb: 24
    }
  ];

  const bestImage = selectBestComfyMediaWorker(nodes, { mediaKind: 'image' });
  assert.equal(bestImage.node.nodeId, 'node-1');

  const bestVideo = selectBestComfyMediaWorker(nodes, { mediaKind: 'video' });
  assert.equal(bestVideo.node.nodeId, 'node-2');
  assert.equal(bestVideo.presetId, 'wan2.2-ti2v-5b');

  const emptyResult = selectBestComfyMediaWorker([], { mediaKind: 'image' });
  assert.equal(emptyResult, null);
});
