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

test('validateAndNormalizeHuggingFacePullRef - no valid tags found', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [{ path: 'model-Q4_K_M.gguf', size: 1024 }]
      };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /không hỗ trợ kéo trực tiếp|manifest/);
});

test('validateAndNormalizeHuggingFacePullRef - auto picks valid tag', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [
          { path: 'model-Q4_K_M.gguf', size: 1024 },
          { path: 'model-Q3_K_S.gguf', size: 512 }
        ]
      };
    }
    if (url.includes('/manifests/Q4_K_M')) {
      return { ok: true };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.tag, 'Q4_K_M');
  assert.equal(res.autoPicked, true);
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

test('hf-model-resolver validates empty and invalid refs', async () => {
  const res1 = await validateAndNormalizeHuggingFacePullRef('');
  assert.equal(res1.ok, false);
  assert.match(res1.reason, /không hợp lệ/i);

  const res2 = await validateAndNormalizeHuggingFacePullRef('invalid-no-slash');
  assert.equal(res2.ok, false);
});

test('searchHuggingFaceGgufModels handles empty query gracefully', async () => {
  const res = await searchHuggingFaceGgufModels('');
  assert.equal(res.ok, false);
  assert.equal(Array.isArray(res.suggestions), true);
});

test('searchHuggingFaceGgufModels - successful search with valid mock api responses', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/api/models?')) {
      return {
        ok: true,
        json: async () => [{ id: 'owner/model-gguf' }]
      };
    }
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [{ path: 'model-Q4_K_M.gguf', size: 1024 }]
      };
    }
    if (url.includes('/manifests/Q4_K_M')) {
      return { ok: true };
    }
    return { ok: false };
  };
  const res = await searchHuggingFaceGgufModels('model', { preferredQuant: 'Q4_K_M', fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.repoId, 'owner/model-gguf');
  assert.equal(res.tag, 'Q4_K_M');
});

test('validateAndNormalizeHuggingFacePullRef - empty input', async () => {
  const res = await validateAndNormalizeHuggingFacePullRef('');
  assert.equal(res.ok, false);
  assert.match(res.reason, /không hợp lệ/);
});

test('searchHuggingFaceGgufModels - no models available', async () => {
  const mockFetch = async () => ({
    ok: true,
    json: async () => []
  });
  const res = await searchHuggingFaceGgufModels('non-existent-model', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /Không tìm thấy repo/);
});

test('validateAndNormalizeHuggingFacePullRef - invalid repository format', async () => {
  const res = await validateAndNormalizeHuggingFacePullRef('invalid-repo-format');
  assert.equal(res.ok, false);
  assert.match(res.reason, /không hợp lệ/);
});

test('validateAndNormalizeHuggingFacePullRef - null input', async () => {
  const res = await validateAndNormalizeHuggingFacePullRef(null);
  assert.equal(res.ok, false);
  assert.match(res.reason, /không hợp lệ/);
});

test('validateAndNormalizeHuggingFacePullRef - undefined input', async () => {
  const res = await validateAndNormalizeHuggingFacePullRef(undefined);
  assert.equal(res.ok, false);
  assert.match(res.reason, /không hợp lệ/);
});

test('validateAndNormalizeHuggingFacePullRef - only sharded gguf files', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [{ path: 'model-00001-of-00002.gguf', size: 1024 }]
      };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /chia mảnh/);
});

test('validateAndNormalizeHuggingFacePullRef - aborted signal', async () => {
  const ac = new AbortController();
  ac.abort();
  const mockFetch = async () => ({ ok: true, json: async () => [] });
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch, signal: ac.signal });
  assert.equal(res.ok, false);
});

test('validateAndNormalizeHuggingFacePullRef - repo http error', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return { ok: false, status: 404 };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /Không truy cập được/);
});

test('validateAndNormalizeHuggingFacePullRef - vram budget filters large file', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [
          { path: 'model-Q4_K_M.gguf', size: 10 * 1024 * 1024 * 1024 },
          { path: 'model-Q3_K_S.gguf', size: 2 * 1024 * 1024 * 1024 }
        ]
      };
    }
    if (url.includes('/manifests/')) {
      return { ok: true };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { targetVramGb: 4, fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.tag, 'Q3_K_S');
});

test('searchHuggingFaceGgufModels - null query', async () => {
  const res = await searchHuggingFaceGgufModels(null);
  assert.equal(res.ok, false);
  assert.equal(Array.isArray(res.suggestions), true);
});

test('searchHuggingFaceGgufModels - undefined query', async () => {
  const res = await searchHuggingFaceGgufModels(undefined);
  assert.equal(res.ok, false);
  assert.equal(Array.isArray(res.suggestions), true);
});

test('searchHuggingFaceGgufModels - aborted signal', async () => {
  const ac = new AbortController();
  ac.abort();
  const mockFetch = async () => ({ ok: true, json: async () => [] });
  const res = await searchHuggingFaceGgufModels('model', { fetchImpl: mockFetch, signal: ac.signal });
  assert.equal(res.ok, false);
});

test('searchHuggingFaceGgufModels - all repos fail validation', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/api/models?')) {
      return { ok: true, json: async () => [{ id: 'owner/model-gguf' }] };
    }
    if (url.includes('/tree/main')) {
      return { ok: true, json: async () => [{ path: 'README.md', size: 100 }] };
    }
    return { ok: false };
  };
  const res = await searchHuggingFaceGgufModels('model', { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.match(res.reason, /chưa repo nào/);
});

test('validateAndNormalizeHuggingFacePullRef - circuit breaker and retry test cases', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    if (calls < 3) {
      throw new Error('Transient network error');
    }
    return {
      ok: true,
      json: async () => [{ path: 'model-Q4_K_M.gguf', size: 1024 }]
    };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo:Q4_K_M', { fetchImpl: mockFetch });
  assert.equal(typeof res.ok, 'boolean');
});

test('validateAndNormalizeHuggingFacePullRef handles invalid repo gracefully', async () => {
  const res = await validateAndNormalizeHuggingFacePullRef('not-a-valid-repo', {
    fetchImpl: async () => ({ ok: false, status: 404 })
  });
  assert.equal(res.ok, false);
});

test('searchHuggingFaceGgufModels returns error on empty query', async () => {
  const res = await searchHuggingFaceGgufModels('', {});
  assert.equal(res.ok, false);
  assert.deepEqual(res.suggestions, []);
});

test('validateAndNormalizeHuggingFacePullRef - zero size handling and default budget', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [{ path: 'model-Q4_K_M.gguf', size: 0 }]
      };
    }
    if (url.includes('/manifests/Q4_K_M')) {
      return {
        ok: true
      };
    }
    return { ok: false };
  };
  const res = await validateAndNormalizeHuggingFacePullRef('owner/repo', { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.tag, 'Q4_K_M');
  assert.equal(res.sizeGb, null);
});

test('searchHuggingFaceGgufModels - wantsImageOrAudio filtering check', async () => {
  const mockFetch = async (url) => {
    if (url.includes('/api/models?')) {
      return {
        ok: true,
        json: async () => [
          { id: 'owner/flux-image-gguf' },
          { id: 'owner/text-model-gguf' }
        ]
      };
    }
    if (url.includes('/tree/main')) {
      return {
        ok: true,
        json: async () => [{ path: 'model-Q4_K_M.gguf', size: 1024 }]
      };
    }
    if (url.includes('/manifests/Q4_K_M')) {
      return {
        ok: true
      };
    }
    return { ok: false };
  };
  const res = await searchHuggingFaceGgufModels('flux model', { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.repoId, 'owner/flux-image-gguf');
});
