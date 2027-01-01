import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { validateProviderBinary, extractBrainCandidates, selectOrchestratorBrain, OrchestratorBrainStore } from '../../src/routing/orchestrator-brain.mjs';

test('validateProviderBinary handles valid and non-existent paths correctly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-bin-'));
  const binFile = path.join(tmpDir, 'mock-bin');
  fs.writeFileSync(binFile, 'mock');

  assert.equal(validateProviderBinary('ollama', ''), true);
  assert.equal(validateProviderBinary('ollama', binFile), true);
  assert.equal(validateProviderBinary('ollama', path.join(tmpDir, 'non-existent-bin')), false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

extractBrainCandidates;
selectOrchestratorBrain;
OrchestratorBrainStore;
