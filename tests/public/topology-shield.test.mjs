import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const shieldPath = join(__dirname, '../../public/topology-shield.js');
const shieldCode = readFileSync(shieldPath, 'utf8');

// Mock environment for browser-based logic
globalThis.window = {};
// Evaluate the IIFE to populate globalThis.TunLinkTopoShield
eval(shieldCode);
const shield = globalThis.TunLinkTopoShield;

test('topology-shield: resolveShieldBadgeMeta handles null/invalid input', () => {
  assert.strictEqual(shield.resolveShieldBadgeMeta(null).status, 'ok');
  assert.strictEqual(shield.resolveShieldBadgeMeta({}).status, 'ok');
  assert.strictEqual(shield.resolveShieldBadgeMeta({ blocked_count: 1 }).status, 'alert');
});

test('topology-shield: buildShieldTooltipHtml handles missing data gracefully', () => {
  const html = shield.buildShieldTooltipHtml(null, null);
  assert.ok(html.includes('Swarm Shield'));
  assert.ok(html.includes('OK'));
});

test('topology-shield: computeSharedShieldGates handles empty node list', () => {
  const result = shield.computeSharedShieldGates([]);
  assert.strictEqual(result.gates.length, 0);
  assert.strictEqual(result.hasFullMapFrame, false);
});

test('topology-shield: splitWireAtShieldGate handles invalid points', () => {
  const result = shield.splitWireAtShieldGate(null, { cx: 10 });
  assert.strictEqual(result.outerPathD, '');
});