import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// ── Minimal DOM / browser shim ──
const elStore = {};
global.document = {
  getElementById: (id) => elStore[id] || null,
  querySelectorAll: () => []
};
global.window = { location: { origin: 'http://localhost:3000' } };
global.setTimeout = setTimeout;

// ── Mock fetch ──
let mockFetchImpl;
global.fetch = async (...args) => mockFetchImpl(...args);

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  };
}

// ── Import the module under test ──
// Adjust path if your test runner resolves differently
const { fetchNodeImageEngineStatus } = await import('../public/node-image-engine-status.js');

describe('fetchNodeImageEngineStatus', () => {
  afterEach(() => { mockFetchImpl = undefined; });

  it('returns ok:true with engine data on 200', async () => {
    mockFetchImpl = async () => mockResponse(200, { engine: 'sdxl', status: 'ready' });
    const result = await fetchNodeImageEngineStatus('node-9888bc6c');
    assert.equal(result.ok, true);
    assert.equal(result.engine, 'sdxl');
    assert.equal(result.status, 'ready');
    assert.equal(result.error, null);
  });

  it('returns ok:false on 4xx (client error, no retry)', async () => {
    mockFetchImpl = async () => mockResponse(404, { error: 'not found' });
    const result = await fetchNodeImageEngineStatus('node-9888bc6c');
    assert.equal(result.ok, false);
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'not found');
  });

  it('retries on 500 then succeeds on 3rd attempt', async () => {
    let call = 0;
    mockFetchImpl = async () => {
      call++;
      if (call < 3) return mockResponse(500, { error: 'internal' });
      return mockResponse(200, { engine: 'flux', status: 'ready' });
    };
    const result = await fetchNodeImageEngineStatus('node-9888bc6c');
    assert.equal(result.ok, true);
    assert.equal(result.engine, 'flux');
    assert.equal(call, 3);
  });

  it('returns unreachable after all retries exhausted on 500', async () => {
    mockFetchImpl = async () => mockResponse(500, { error: 'internal' });
    const result = await fetchNodeImageEngineStatus('node-9888bc6c');
    assert.equal(result.ok, false);
    assert.equal(result.status, 'unreachable');
    assert.ok(result.error);
  });

  it('returns unreachable on persistent network errors', async () => {
    mockFetchImpl = async () => { throw new Error('fetch failed'); };
    const result = await fetchNodeImageEngineStatus('node-9888bc6c');
    assert.equal(result.ok, false);
    assert.equal(result.status, 'unreachable');
    assert.ok(result.error.includes('fetch failed'));
  });

  it('returns invalid for missing nodeId', async () => {
    mockFetchImpl = async () => mockResponse(200, {});
    const result = await fetchNodeImageEngineStatus('');
    assert.equal(result.ok, false);
    assert.equal(result.status, 'invalid');
  });

  it('URL-encodes the nodeId in the request path', async () => {
    let capturedUrl = '';
    mockFetchImpl = async (url) => {
      capturedUrl = url;
      return mockResponse(200, { engine: 'test', status: 'ready' });
    };
    await fetchNodeImageEngineStatus('node-9888bc6c');
    assert.ok(capturedUrl.includes(encodeURIComponent('node-9888bc6c')));
  });
});
