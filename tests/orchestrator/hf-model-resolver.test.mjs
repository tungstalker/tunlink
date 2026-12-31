import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAndNormalizeHuggingFacePullRef, searchHuggingFaceGgufModels } from '../../src/orchestrator/hf-model-resolver.mjs';

test('validateAndNormalizeHuggingFacePullRef - invalid ref', async () => {
  const res = await validateAndNormalizeHuggingFacePullRef('invalid-repo-format');
  assert.equal(res.ok, false);
  assert.match(res.reason, /không hợp lệ/);
});

test('validateAndNormalizeHuggingFacePullRef - fetch tree network error', async () => {
  const mockFetch = async () => {
    throw new Error('Network failure');
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /Lỗi\/quá thời gian/);
});

test('validateAndNormalizeHuggingFacePullRef - no gguf files found', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [{ path: 'README.md', size: 100 }]
      };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /không chứa file \.gguf chính/);
});

test('validateAndNormalizeHuggingFacePullRef - successful tag validation', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/manifests/Q4_K_M')) {
      return { ok: true };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo:Q4_K_M', { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.tag, 'Q4_K_M');
  assert.equal(res.repoId, 'owner/repo');
});

test('searchHuggingFaceGgufModels - empty query', async () => {
  const res = await searchHuggingFaceGgufModels('');
  assert.equal(res.ok, false);
  assert.equal(res.suggestions.length, 0);
  assert.match(res.reason, /Thiếu tên model/);
});

test('searchHuggingFaceGgufModels - no repos found', async () => {
  const mockFetch = async () => {
    return {
      ok: true,
      json: async () => []
    };
  };
  const res = await searchHuggingFaceGgufModels('some-model-query', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /Không tìm thấy repo/);
});
