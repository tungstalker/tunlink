import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

test('all public/*.js files pass node --check syntax validation', () => {
  const jsFiles = fs.readdirSync(PUBLIC_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort();
  assert.ok(jsFiles.length >= 3, 'Expected multiple public JS files');

  const errors = [];
  for (const file of jsFiles) {
    const fullPath = path.join(PUBLIC_DIR, file);
    try {
      execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' });
    } catch (err) {
      errors.push(`${file}: ${err?.stderr?.toString()?.trim() || err.message}`);
    }
  }
  assert.deepEqual(errors, [], `Syntax errors found:\n${errors.join('\n')}`);
});

test('key public HTML pages (index, chat, products) have zero duplicate DOM IDs', () => {
  const htmlFiles = ['index.html', 'chat.html', 'products.html'].filter((f) =>
    fs.existsSync(path.join(PUBLIC_DIR, f))
  );
  assert.ok(htmlFiles.length >= 3);

  const dupReport = [];
  for (const file of htmlFiles) {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8');
    // Strip HTML comments & <script> / <style> blocks to avoid false positives from JS template strings
    const stripped = raw
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '');
    const seen = new Map();
    const dups = new Set();
    for (const m of stripped.matchAll(/\bid\s*=\s*"([^"]+)"/g)) {
      const id = m[1];
      const count = (seen.get(id) || 0) + 1;
      seen.set(id, count);
      if (count > 1) dups.add(id);
    }
    if (dups.size > 0) {
      dupReport.push(`${file}: ${[...dups].join(', ')}`);
    }
  }
  assert.deepEqual(dupReport, [], `Duplicate DOM IDs found:\n${dupReport.join('\n')}`);
});
