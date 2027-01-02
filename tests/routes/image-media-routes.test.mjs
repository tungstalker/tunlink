import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSourceImageBuffer } from '../../src/routes/image-media-routes.mjs';

test('resolveSourceImageBuffer handles base64 input', async () => {
  const base64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  const result = await resolveSourceImageBuffer({ imageBase64: base64 });
  assert.strictEqual(result.mimeType, 'image/png');
  assert.ok(Buffer.isBuffer(result.buffer));
});

test('resolveSourceImageBuffer throws on missing input', async () => {
  await assert.rejects(resolveSourceImageBuffer({}), /Cần truyền imageUrl hoặc imageBase64/);
});

test('resolveSourceImageBuffer handles missing local file with proxy', async () => {
  const mockPeerFetch = async () => ({ ok: false });
  const mockProxy = () => ({ target: 'http://hub' });
  
  await assert.rejects(
    resolveSourceImageBuffer({
      imageUrl: '/api/ai-pool/images/test.png',
      generatedImagesDir: '/tmp',
      peerFetch: mockPeerFetch,
      getSwarmHostProxyTarget: mockProxy
    }),
    /Không tìm thấy ảnh nguồn/
  );
});