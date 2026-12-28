import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { calculateFairTaskPrice } from './ledger.mjs';

const execFileAsync = promisify(execFile);

let cachedHardware = { at: 0, value: null };
const HARDWARE_CACHE_TTL_MS = 2000;

export async function probeHardwareSnapshot() {
  const now = Date.now();
  if (cachedHardware.value && now - cachedHardware.at < HARDWARE_CACHE_TTL_MS) {
    return cachedHardware.value;
  }

  const cpuCores = os.cpus().length;
  const ramTotalMb = Math.round(os.totalmem() / (1024 * 1024));
  const ramFreeMb = Math.round(os.freemem() / (1024 * 1024));
  let gpuName = 'CPU';
  let vramTotalMb = 0;
  let vramFreeMb = 0;

  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'],
      { timeout: 1500 }
    );
    const firstLine = String(stdout || '').trim().split('\n')[0];
    if (firstLine) {
      const [name, total, free] = firstLine.split(',').map((s) => s.trim());
      if (name) gpuName = name;
      vramTotalMb = Math.max(0, Math.round(Number(total) || 0));
      vramFreeMb = Math.max(0, Math.round(Number(free) || 0));
    }
  } catch {}

  let hardwareTier = 'edge';
  if (vramTotalMb >= 20000) hardwareTier = 'datacenter';
  else if (vramTotalMb >= 10000) hardwareTier = 'workstation_gpu';
  else if (vramTotalMb >= 3000) hardwareTier = 'consumer_gpu';

  const snap = {
    cpuCores,
    ramTotalMb,
    ramFreeMb,
    gpuName,
    vramTotalMb,
    vramFreeMb,
    hardwareTier
  };
  cachedHardware = { at: now, value: snap };
  return snap;
}

function classifyModelTier(name = '') {
  const m = String(name || '').toLowerCase().match(/(\d+(?:\.\d+)?)b\b/);
  const b = m ? Number(m[1]) : 0;
  if (b > 0 && b <= 4) return 'light';
  if (b > 14) return 'heavy';
  return 'standard';
}

/**
 * Build the `/.well-known/ai-node.json` capability discovery manifest.
 */
export async function buildAiNodeManifest({
  config = {},
  appVersion = '5.24.99',
  powerManager = null,
  aiPool = null,
  externalApi = null,
  swarmLedger = null,
  hardwareProbe = null,
  ollamaModels = [],
  browserCapabilities = [],
  uptimeSec = Math.round(process.uptime())
} = {}) {
  const hw = typeof hardwareProbe === 'function'
    ? await hardwareProbe()
    : await probeHardwareSnapshot();

  const powerStatus = powerManager && typeof powerManager.getStatus === 'function'
    ? powerManager.getStatus()
    : { keepAwake: false, screenOffSeconds: 300, inhibitorActive: false, sessionType: 'unknown', backend: 'none' };

  const cacheStats = externalApi?.responseCache?.getStats?.()
    || aiPool?.responseCache?.getStats?.()
    || { hitRate: 0, tokensSaved: 0, size: 0 };

  const quoteFloor = calculateFairTaskPrice({
    deliverableType: 'classification',
    complexityScore: 10,
    hardwareTier: hw.hardwareTier || 'edge',
    estimatedDurationSec: 2
  });

  const models = (Array.isArray(ollamaModels) ? ollamaModels : [])
    .map((m) => {
      const id = typeof m === 'string' ? m : String(m?.name || m?.id || '');
      if (!id) return null;
      return {
        id,
        tier: classifyModelTier(id),
        sizeBytes: Number(m?.size) || 0
      };
    })
    .filter(Boolean);

  const ledgerSummary = swarmLedger && typeof swarmLedger.getSummary === 'function'
    ? swarmLedger.getSummary()
    : null;

  return {
    schemaVersion: '1.0.0',
    nodeId: String(config.nodeId || 'local-node'),
    nodeName: String(config.nodeName || os.hostname()),
    version: String(appVersion),
    protocols: {
      openai: '/v1/chat/completions',
      models: '/v1/models',
      mcp: '/v1/mcp',
      mcpManifest: '/v1/mcp/manifest',
      mcpBrowser: '/mcp/browser',
      websocket: '/ws/events',
      power: '/api/v1/system/power',
      ledger: '/api/v1/ledger/status'
    },
    hardware: hw,
    browserCapabilities: Array.isArray(browserCapabilities) ? browserCapabilities : [],
    models,
    economics: {
      hardwareTier: hw.hardwareTier,
      costFloorTokens: quoteFloor.physicalCostFloor,
      minTaskTokens: quoteFloor.totalTokens,
      kwhRateUsd: 0.12,
      ledgerSchema: 'ed25519-crdt-v1',
      ledgerStateHash: ledgerSummary?.stateHash || null
    },
    reliability: {
      score: 1.0,
      uptimeSeconds: uptimeSec,
      cacheHitRate: cacheStats.hitRate || 0,
      tokensSaved: cacheStats.tokensSaved || 0,
      cacheEntries: cacheStats.size || 0
    },
    power: {
      keepAwake: Boolean(powerStatus.keepAwake),
      inhibitorActive: Boolean(powerStatus.inhibitorActive),
      screenOffSeconds: Number(powerStatus.screenOffSeconds ?? 300),
      sessionType: powerStatus.sessionType || 'unknown',
      backend: powerStatus.backend || 'none'
    },
    generatedAt: new Date().toISOString()
  };
}
