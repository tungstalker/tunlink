import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FACT_SHEET_SCHEMA_VERSION,
  normalizeHostState,
  parseNvidiaSmiGpus,
  parseDfOutput,
  parseWindowsDiskOutput,
  parseMacSysctl,
  buildComputeSlots,
  clearFactSheetCache,
  probeNodeFactSheet
} from '../src/runtime/index.mjs';
import { buildAiRoster } from '../src/orchestrator/index.mjs';

const KIB_PER_GIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

describe('FACT_SHEET_SCHEMA_VERSION', () => {
  it('equals 1.0.0', () => {
    assert.equal(FACT_SHEET_SCHEMA_VERSION, '1.0.0');
  });
});

describe('normalizeHostState', () => {
  const cases = [
    ['IDLE', 'IDLE'],
    ['ACTIVE_LIGHT', 'ACTIVE_LIGHT'],
    ['GAMING', 'GAMING'],
    ['HEAVY_GPU', 'HEAVY_GPU'],
    ['ready', 'IDLE'],
    ['light', 'ACTIVE_LIGHT'],
    ['drained', 'HEAVY_GPU'],
    ['cpu_only', 'GAMING'],
    ['UNKNOWN', 'IDLE'],
    ['', 'IDLE'],
    [null, 'IDLE']
  ];
  for (const [input, expected] of cases) {
    it(`maps ${String(input)} -> ${expected}`, () => {
      assert.equal(normalizeHostState(input), expected);
    });
  }
});

describe('parseNvidiaSmiGpus', () => {
  it('separates RTX 3080 and RTX 3060 into independent slots', () => {
    const stdout = [
      '0, NVIDIA GeForce RTX 3080, 12288, 10240',
      '1, NVIDIA GeForce RTX 3060, 12288, 6144'
    ].join('\n');
    const gpus = parseNvidiaSmiGpus(stdout);
    assert.equal(gpus.length, 2);
    assert.deepEqual(gpus[0], {
      slot_id: 'gpu0',
      kind: 'cuda',
      name: 'NVIDIA GeForce RTX 3080',
      cuda_visible: '0',
      vram_total_gb: 12,
      vram_free_gb: 10,
      engines: [],
      loaded_models: []
    });
    assert.deepEqual(gpus[1], {
      slot_id: 'gpu1',
      kind: 'cuda',
      name: 'NVIDIA GeForce RTX 3060',
      cuda_visible: '1',
      vram_total_gb: 12,
      vram_free_gb: 6,
      engines: [],
      loaded_models: []
    });
  });

  it('ignores blank, malformed, and [N/A] lines', () => {
    const stdout = [
      '',
      'bad line',
      '0, RTX 3080, [N/A], 4096',
      '1, NVIDIA GeForce RTX 3060, 12288, 8192'
    ].join('\n');
    const gpus = parseNvidiaSmiGpus(stdout);
    assert.equal(gpus.length, 1);
    assert.equal(gpus[0].slot_id, 'gpu1');
    assert.equal(gpus[0].cuda_visible, '1');
    assert.equal(gpus[0].vram_free_gb, 8);
  });
});

describe('parseDfOutput', () => {
  it('separates Linux OS disk from model disks and filters pseudo filesystems', () => {
    const stdout = [
      'Filesystem 1024-blocks Used Available Capacity Mounted on',
      `/dev/nvme0n1p2 ${200 * KIB_PER_GIB} ${100 * KIB_PER_GIB} ${100 * KIB_PER_GIB} 50% /`,
      `/dev/sda1 ${2000 * KIB_PER_GIB} ${500 * KIB_PER_GIB} ${1500 * KIB_PER_GIB} 25% /mnt/hdd2tb`,
      `/dev/sdb1 ${120 * KIB_PER_GIB} ${20 * KIB_PER_GIB} ${100 * KIB_PER_GIB} 17% /mnt/ssd120`,
      'tmpfs 102400 1024 101376 1% /run',
      'overlay 100000 50000 50000 50% /var/lib/docker',
      'squashfs 65536 65536 0 100% /snap/core22',
      '/dev/nvme0n1p1 524288 10240 514048 2% /boot/efi'
    ].join('\n');
    const storage = parseDfOutput(stdout, { platform: 'linux', modelPaths: ['/mnt/ssd120/models'] });
    assert.equal(storage.length, 3);
    assert.deepEqual(storage[0], {
      id: 'os',
      mount: '/',
      filesystem: '/dev/nvme0n1p2',
      role: 'os',
      allow_models: false,
      total_gb: 200,
      free_gb: 100,
      used_percent: 50
    });
    assert.equal(storage[1].id, 'model0');
    assert.equal(storage[1].mount, '/mnt/hdd2tb');
    assert.equal(storage[1].role, 'model');
    assert.equal(storage[1].allow_models, true);
    assert.equal(storage[1].free_gb, 1500);
    assert.equal(storage[2].id, 'model1');
    assert.equal(storage[2].mount, '/mnt/ssd120');
    assert.equal(storage[2].free_gb, 100);
  });

  it('deduplicates macOS / and /System/Volumes/Data and keeps /Volumes/Models', () => {
    const stdout = [
      'Filesystem 1024-blocks Used Available Capacity Mounted on',
      `/dev/disk3s1s1 ${460 * KIB_PER_GIB} ${10 * KIB_PER_GIB} ${300 * KIB_PER_GIB} 4% /`,
      `/dev/disk3s5 ${460 * KIB_PER_GIB} ${160 * KIB_PER_GIB} ${300 * KIB_PER_GIB} 35% /System/Volumes/Data`,
      `/dev/disk3s6 ${460 * KIB_PER_GIB} ${2 * KIB_PER_GIB} ${300 * KIB_PER_GIB} 1% /System/Volumes/VM`,
      `/dev/disk5s1 ${1000 * KIB_PER_GIB} ${200 * KIB_PER_GIB} ${800 * KIB_PER_GIB} 20% /Volumes/Models`
    ].join('\n');
    const storage = parseDfOutput(stdout, { platform: 'darwin' });
    assert.equal(storage.length, 2);
    assert.equal(storage[0].id, 'os');
    assert.equal(storage[0].mount, '/');
    assert.equal(storage[0].allow_models, false);
    assert.equal(storage[0].used_percent, 34.8);
    assert.equal(storage[1].id, 'model0');
    assert.equal(storage[1].mount, '/Volumes/Models');
    assert.equal(storage[1].allow_models, true);
    assert.equal(storage[1].free_gb, 800);
  });
});

describe('parseWindowsDiskOutput', () => {
  it('parses PowerShell JSON array', () => {
    const stdout = JSON.stringify([
      { DeviceID: 'C:', FreeSpace: 100 * BYTES_PER_GIB, Size: 250 * BYTES_PER_GIB },
      { DeviceID: 'D:', FreeSpace: 800 * BYTES_PER_GIB, Size: 1000 * BYTES_PER_GIB }
    ]);
    const storage = parseWindowsDiskOutput(stdout, { systemDrive: 'C:' });
    assert.equal(storage.length, 2);
    assert.equal(storage[0].id, 'os');
    assert.equal(storage[0].mount, 'C:');
    assert.equal(storage[0].allow_models, false);
    assert.equal(storage[0].free_gb, 100);
    assert.equal(storage[1].id, 'model0');
    assert.equal(storage[1].mount, 'D:');
    assert.equal(storage[1].allow_models, true);
    assert.equal(storage[1].total_gb, 1000);
    assert.equal(storage[1].free_gb, 800);
  });

  it('parses single JSON object and CSV fallback', () => {
    const single = parseWindowsDiskOutput(
      JSON.stringify({ DeviceID: 'C:', FreeSpace: 50 * BYTES_PER_GIB, Size: 100 * BYTES_PER_GIB }),
      { systemDrive: 'C:' }
    );
    assert.equal(single.length, 1);
    assert.equal(single[0].role, 'os');
    assert.equal(single[0].allow_models, false);

    const csv = [
      'DeviceID,FreeSpace,Size',
      `C:,${50 * BYTES_PER_GIB},${100 * BYTES_PER_GIB}`,
      `E:,${300 * BYTES_PER_GIB},${500 * BYTES_PER_GIB}`
    ].join('\n');
    const parsedCsv = parseWindowsDiskOutput(csv, { systemDrive: 'C:' });
    assert.equal(parsedCsv.length, 2);
    assert.equal(parsedCsv[1].mount, 'E:');
    assert.equal(parsedCsv[1].allow_models, true);
    assert.equal(parsedCsv[1].free_gb, 300);
  });
});

describe('parseMacSysctl', () => {
  it('parses Apple Silicon unified memory and vm_stat', () => {
    const sysctl = [
      'hw.memsize: 34359738368',
      'machdep.cpu.brand_string: Apple M4 Pro',
      'hw.optional.arm64: 1'
    ].join('\n');
    const vmStat = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                               131072.',
      'Pages inactive:                           262144.',
      'Pages speculative:                         65536.'
    ].join('\n');
    const res = parseMacSysctl(sysctl, vmStat);
    assert.deepEqual(res, {
      chip: 'Apple M4 Pro',
      unified_memory_total_gb: 32,
      unified_memory_free_gb: 7,
      is_apple_silicon: true
    });
  });

  it('falls back to 75% free when vm_stat is empty and returns null on missing memsize', () => {
    const res = parseMacSysctl('hw.memsize: 17179869184\nhw.optional.arm64: 1', '');
    assert.equal(res.unified_memory_total_gb, 16);
    assert.equal(res.unified_memory_free_gb, 12);
    assert.equal(parseMacSysctl('', ''), null);
  });
});

describe('buildComputeSlots', () => {
  it('routes tagged models to matching GPU and untagged strings to gpu0', () => {
    const gpus = parseNvidiaSmiGpus('0, RTX 3080, 12288, 10240\n1, RTX 3060, 12288, 8192');
    const slots = buildComputeSlots({
      platform: 'linux',
      gpus,
      engines: ['ollama'],
      loadedModels: ['qwen2.5-coder:7b', { name: 'llama3.2:3b', cuda_visible: '1' }]
    });
    assert.deepEqual(slots[0].engines, ['ollama']);
    assert.deepEqual(slots[0].loaded_models, ['qwen2.5-coder:7b']);
    assert.deepEqual(slots[1].loaded_models, ['llama3.2:3b']);
  });

  it('builds unified0 slot with Splash active models on darwin', () => {
    const slots = buildComputeSlots({
      platform: 'darwin',
      macSysctl: { chip: 'Apple M4', unified_memory_total_gb: 24, unified_memory_free_gb: 18, is_apple_silicon: true },
      detectedEngines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
    });
    assert.equal(slots.length, 1);
    assert.equal(slots[0].slot_id, 'unified0');
    assert.equal(slots[0].kind, 'unified_ram');
    assert.equal(slots[0].cuda_visible, null);
    assert.equal(slots[0].vram_total_gb, 24);
    assert.deepEqual(slots[0].engines, ['splash']);
    assert.deepEqual(slots[0].loaded_models, ['mlx-community/Qwen4-35B-A3B-4bit']);
  });

  it('falls back to cpu0 when no GPU or Apple Silicon is present', () => {
    const slots = buildComputeSlots({ platform: 'linux', gpus: [], macSysctl: null });
    assert.equal(slots.length, 1);
    assert.equal(slots[0].slot_id, 'cpu0');
    assert.equal(slots[0].kind, 'cpu');
  });

  it('merges per-slot engines and loaded_models from slotEnginesMap', () => {
    const gpus = parseNvidiaSmiGpus('0, RTX 3080, 12288, 11000\n1, RTX 3060, 12288, 8000');
    const slots = buildComputeSlots({
      platform: 'linux',
      gpus,
      slotEnginesMap: {
        gpu0: { engines: ['ollama', 'comfyui'], loaded_models: ['qwen2.5-coder:7b'] },
        gpu1: { engines: ['ollama', 'faster-whisper', 'tts'], loaded_models: ['qwen2.5:3b'] }
      }
    });
    assert.deepEqual(slots[0].engines, ['ollama', 'comfyui']);
    assert.deepEqual(slots[0].loaded_models, ['qwen2.5-coder:7b']);
    assert.deepEqual(slots[1].engines, ['ollama', 'faster-whisper', 'tts']);
    assert.deepEqual(slots[1].loaded_models, ['qwen2.5:3b']);
  });
});

describe('probeNodeFactSheet and roster compatibility', () => {
  it('probes linux, darwin, and win32 cleanly and handles nvidia-smi failure', async () => {
    clearFactSheetCache();
    const linuxSheet = await probeNodeFactSheet({
      platform: 'linux',
      arch: 'x64',
      hostSensor: { getHeartbeatPayload: () => ({ host_state: 'GAMING' }) },
      baseProfile: { ollama: { available: true, loadedModels: ['qwen2.5:7b'] } },
      execFileFn: async (cmd) => {
        if (cmd === 'nvidia-smi') throw new Error('not found');
        if (cmd === 'df') {
          return { stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 ${100 * KIB_PER_GIB} ${40 * KIB_PER_GIB} ${60 * KIB_PER_GIB} 40% /\n` };
        }
        return { stdout: '' };
      }
    });
    assert.equal(linuxSheet.os, 'linux');
    assert.equal(linuxSheet.host_state, 'GAMING');
    assert.equal(linuxSheet.compute_slots[0].kind, 'cpu');
    assert.equal(linuxSheet.storage[0].allow_models, false);

    const macSheet = await probeNodeFactSheet({
      platform: 'darwin',
      arch: 'arm64',
      detectedEngines: [{ type: 'splash', running: true, active_models: ['Qwen4-35B'] }],
      execFileFn: async (cmd) => {
        if (cmd === 'sysctl') return { stdout: 'hw.memsize: 25769803776\nmachdep.cpu.brand_string: Apple M4\nhw.optional.arm64: 1' };
        if (cmd === 'vm_stat') return { stdout: '' };
        if (cmd === 'df') return { stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 ${460 * KIB_PER_GIB} ${100 * KIB_PER_GIB} ${360 * KIB_PER_GIB} 22% /System/Volumes/Data\n` };
        return { stdout: '' };
      }
    });
    assert.equal(macSheet.compute_slots[0].slot_id, 'unified0');
    assert.deepEqual(macSheet.compute_slots[0].engines, ['splash']);

    const winSheet = await probeNodeFactSheet({
      platform: 'win32',
      arch: 'x64',
      execFileFn: async (cmd) => {
        if (cmd === 'nvidia-smi') return { stdout: '0, RTX 3080, 12288, 10240\n' };
        if (cmd === 'powershell') return { stdout: JSON.stringify([{ DeviceID: 'C:', FreeSpace: 50 * BYTES_PER_GIB, Size: 200 * BYTES_PER_GIB }, { DeviceID: 'D:', FreeSpace: 500 * BYTES_PER_GIB, Size: 1000 * BYTES_PER_GIB }]) };
        return { stdout: '' };
      }
    });
    assert.equal(winSheet.os, 'win32');
    assert.equal(winSheet.compute_slots[0].slot_id, 'gpu0');
    assert.equal(winSheet.storage[1].allow_models, true);

    const roster = buildAiRoster([{
      nodeId: 'node-test',
      nodeName: 'test-win',
      online: true,
      platform: 'win32',
      hostSensor: { node_state: 'READY', vram_free: 10 },
      fact_sheet: winSheet,
      detected_engines: []
    }]);
    assert.equal(roster.length, 1);
    assert.equal(roster[0].node_state, 'READY');
    assert.equal(roster[0].vram_free, 10);
    assert.deepEqual(roster[0].fact_sheet, winSheet);
  });

  it('emits UNSAFE_PUBLIC_BIND warnings for 0.0.0.0 listeners and none for loopback/Tailscale', async () => {
    clearFactSheetCache();
    const unsafeSheet = await probeNodeFactSheet({
      platform: 'linux',
      arch: 'x64',
      execFileFn: async (cmd) => {
        if (cmd === 'ss') {
          return {
            stdout: [
              'LISTEN 0 128 0.0.0.0:8188 0.0.0.0:* users:(("comfyui",pid=42,fd=3))',
              'LISTEN 0 128 127.0.0.1:11434 0.0.0.0:* users:(("ollama",pid=43,fd=3))',
              'LISTEN 0 128 100.64.0.1:48788 0.0.0.0:* users:(("node",pid=44,fd=3))'
            ].join('\n')
          };
        }
        return { stdout: '' };
      }
    });
    assert.equal(unsafeSheet.security_warnings.length, 1);
    assert.equal(unsafeSheet.security_warnings[0].code, 'UNSAFE_PUBLIC_BIND');
    assert.equal(unsafeSheet.security_warnings[0].service, 'comfyui');
    assert.equal(unsafeSheet.security_warnings[0].port, 8188);

    const safeSheet = await probeNodeFactSheet({
      platform: 'linux',
      arch: 'x64',
      execFileFn: async (cmd) => {
        if (cmd === 'ss') {
          return {
            stdout: [
              'LISTEN 0 128 127.0.0.1:11434 0.0.0.0:* users:(("ollama",pid=43,fd=3))',
              'LISTEN 0 128 100.64.0.1:48788 0.0.0.0:* users:(("node",pid=44,fd=3))'
            ].join('\n')
          };
        }
        return { stdout: '' };
      }
    });
    assert.deepEqual(safeSheet.security_warnings, []);
  });
});
