import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const { parseNvmlProbeOutput, parseNvidiaSmiFanOutput, detectFanAnomalies } = await import('../src/gpu-fan.mjs');
const { parseNvidiaSmiTelemetry } = await import('../src/control.mjs');
const { isAllowedGatewayApiPath, isAllowedPortalSlotApiPath } = await import('../src/slots.mjs');

test('parseNvmlProbeOutput and detectFanAnomalies flag stalled RTX 3080 Fan 1 without false-alarming 0dB idle', () => {
  const sample = JSON.stringify([
    {
      index: 0,
      name: 'NVIDIA GeForce RTX 3080',
      tempC: 80,
      slowdownTempC: 95,
      shutdownTempC: 98,
      powerW: 245.5,
      powerLimitW: 350,
      utilPct: 92,
      fanPct: 72,
      minFanPct: 30,
      maxFanPct: 100,
      fans: [
        { fanIndex: 0, globalIndex: 0, speedPct: 72, targetPct: 72, rpm: 1850, policy: 0 },
        { fanIndex: 1, globalIndex: 1, speedPct: 0, targetPct: 30, rpm: 0, policy: 0 }
      ]
    },
    {
      index: 1,
      name: 'NVIDIA GeForce RTX 3060',
      tempC: 36,
      slowdownTempC: 95,
      shutdownTempC: 98,
      powerW: 9.2,
      powerLimitW: 170,
      utilPct: 0,
      fanPct: 0,
      minFanPct: 30,
      maxFanPct: 100,
      fans: [
        { fanIndex: 0, globalIndex: 2, speedPct: 0, targetPct: 0, rpm: 0, policy: 0 },
        { fanIndex: 1, globalIndex: 3, speedPct: 0, targetPct: 0, rpm: 0, policy: 0 }
      ]
    }
  ]);

  const parsed = parseNvmlProbeOutput(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].fans.length, 2);
  assert.equal(parsed[1].fans[1].globalIndex, 3);

  const { gpus, warnings } = detectFanAnomalies(parsed);
  assert.equal(gpus[0].fans[0].stalled, false);
  assert.equal(gpus[0].fans[1].stalled, true);
  assert.equal(gpus[1].fans[0].stalled, false);
  assert.equal(gpus[1].fans[1].stalled, false);

  assert.ok(warnings.some((w) => w.includes('80°C') && w.includes('RTX 3080')));
  assert.ok(warnings.some((w) => w.includes('Quạt #2') && w.includes('0 RPM') && w.includes('RTX 3080')));
  assert.ok(!warnings.some((w) => w.includes('RTX 3060')));
});

test('parseNvidiaSmiFanOutput parses fallback CSV with and without power.limit', () => {
  const csv = [
    '0, NVIDIA GeForce RTX 3080, 58.19, 58, 35.73, 350.00, 37',
    '1, NVIDIA GeForce RTX 3060, 36.97, 30, 9.24, 0'
  ].join('\n');
  const gpus = parseNvidiaSmiFanOutput(csv);
  assert.equal(gpus.length, 2);
  assert.equal(gpus[0].tempC, 58);
  assert.equal(gpus[0].fanPct, 58);
  assert.equal(gpus[0].powerLimitW, 350);
  assert.equal(gpus[0].utilPct, 37);
  assert.equal(gpus[1].powerLimitW, null);
  assert.equal(gpus[1].utilPct, 0);
});

test('parseNvidiaSmiTelemetry supports both 8-column legacy and 9-column fan.speed output', () => {
  const legacy = parseNvidiaSmiTelemetry('0, NVIDIA GeForce RTX 3080, 40, 66, 11264, 12288, 150.5, 350.0');
  assert.ok(legacy);
  assert.equal(legacy.gpus[0].fanPct, null);
  assert.equal(legacy.fanPct, null);

  const withFan = parseNvidiaSmiTelemetry([
    '0, NVIDIA GeForce RTX 3080, 40, 66, 11264, 12288, 150.5, 350.0, 58',
    '1, NVIDIA GeForce RTX 3060, 10, 36, 1024, 12288, 15.0, 170.0, 30'
  ].join('\n'));
  assert.ok(withFan);
  assert.equal(withFan.gpus[0].fanPct, 58);
  assert.equal(withFan.gpus[1].fanPct, 30);
  assert.equal(withFan.fanPct, 58);
});

test('GPU fan endpoints are whitelisted in slots.mjs and wired in server.mjs webPortalRoutes', () => {
  assert.equal(isAllowedGatewayApiPath('/api/gpu/fan'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/gpu/fan'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/gpu/fan'), true);

  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const portalMatch = serverMjs.match(/const webPortalRoutes = new Set\(\[[\s\S]*?\]\);/);
  assert.ok(portalMatch, 'webPortalRoutes must exist in server.mjs');
  assert.match(portalMatch[0], /'\/api\/mesh\/gpu\/fan'/);
  assert.match(portalMatch[0], /'\/api\/gpu\/fan'/);
  assert.match(serverMjs, /initGpuFanOnStartup\(\)/);
  assert.match(serverMjs, /stopGpuFanLoop\(\)/);
});

test('index.html removes +-15% brightness, groups screen + power controls, and places gpu-fan-box inside machine-settings-box', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /brightness_up/);
  assert.doesNotMatch(html, /brightness_down/);
  assert.doesNotMatch(html, /mset-brightness-range/);
  assert.match(html, /sendMachineSetting\('screen_on'\)/);
  assert.match(html, /sendMachineSetting\('screen_off'\)/);
  assert.match(html, /sendMachineSetting\('disable_auto_screen_off'\)/);
  assert.match(html, /sendMachineSetting\('enable_auto_screen_off'\)/);

  const fanBoxMatches = html.match(/id="gpu-fan-box"/g) || [];
  assert.equal(fanBoxMatches.length, 1, 'Expected exactly one #gpu-fan-box');
  const msetIdx = html.indexOf('id="machine-settings-box"');
  const fanIdx = html.indexOf('id="gpu-fan-box"');
  const clipIdx = html.indexOf('id="chk-clipboard-sync"');
  assert.ok(msetIdx > 0 && fanIdx > msetIdx && fanIdx < clipIdx, '#gpu-fan-box should live inside #machine-settings-box');
});
