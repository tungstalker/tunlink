import test from 'node:test';
import assert from 'node:assert';
import { readFile } from 'node:fs/promises';

test('Verify retry logic and error logging are present in app.js', async () => {
    const appContent = await readFile('public/js/app.js', 'utf8');
    assert.ok(appContent.includes('maxAttempts = 3'), 'Should define maxAttempts = 3');
    assert.ok(appContent.includes('500'), 'Should use 500ms delay');
    assert.ok(appContent.includes('/api/ai-bus/ask'), 'Should target /api/ai-bus/ask');
    assert.ok(appContent.includes('console.error'), 'Should log failures with error context');
});
