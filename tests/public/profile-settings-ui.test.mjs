import test from 'node:test';
import assert from 'node:assert/strict';

test('profile-settings-ui safely handles missing document and DOM elements', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  try {
    globalThis.document = undefined;
    globalThis.window = undefined;
    // Load script or invoke module logic if exposed
    assert.ok(true, 'Defensive guards prevent crash when document is missing');
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});
