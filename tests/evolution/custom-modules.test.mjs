import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CustomModuleManager, validateCustomModuleManifest } from '../../src/evolution/custom-modules.mjs';

test('validateCustomModuleManifest handles edge cases', () => {
  const res = validateCustomModuleManifest(null);
  assert.strictEqual(res.ok, false);
  assert.ok(res.errors.length > 0);
});

test('CustomModuleManager guards toggleModule inputs', () => {
  const manager = new CustomModuleManager({ customModulesDir: './tmp-test-modules' });
  assert.throws(() => manager.toggleModule('test-id', 'not-a-boolean'), {
    code: 'INVALID_INPUT'
  });
  if (fs.existsSync('./tmp-test-modules')) fs.rmSync('./tmp-test-modules', { recursive: true, force: true });
});

test('CustomModuleManager guards deleteModule inputs', () => {
  const manager = new CustomModuleManager({ customModulesDir: './tmp-test-modules' });
  assert.throws(() => manager.deleteModule(''), {
    code: 'INVALID_MODULE_ID'
  });
});