import dgram from 'node:dgram';
import { getLanAddresses } from './system.mjs';

export function normalizeMac(rawMac) {
  const hex = String(rawMac || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12) return '';
  return hex.match(/.{2}/g).join(':');
}

export function buildMagicPacket(macAddress) {
  const norm = normalizeMac(macAddress);
  if (!norm) throw new Error(`Địa chỉ MAC không hợp lệ: "${macAddress}" (vd đúng: AA:BB:CC:DD:EE:FF)`);
  const macBytes = Buffer.from(norm.replace(/:/g, ''), 'hex');
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return { packet, mac: norm };
}

export async function sendWakeOnLan(macAddress, broadcastIp = '') {
  const { packet, mac } = buildMagicPacket(macAddress);

  // Collect all target broadcast addresses (specific subnet + all local LAN subnets + 255.255.255.255)
  const targets = new Set(['255.255.255.255']);
  if (broadcastIp && /^\d{1,3}(\.\d{1,3}){3}$/.test(broadcastIp)) {
    targets.add(broadcastIp);
  }
  for (const nic of getLanAddresses()) {
    if (!nic.isVirtual && nic.broadcast) {
      targets.add(nic.broadcast);
    }
  }

  const ports = [9, 7];
  const socket = dgram.createSocket('udp4');

  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {}
      resolve();
    });
  });

  const sendOne = (addr, port) =>
    new Promise((resolve) => {
      socket.send(packet, 0, packet.length, port, addr, () => resolve());
    });

  try {
    // Send 3 bursts for maximum reliability across switches/Wi-Fi bridges
    for (let burst = 0; burst < 3; burst++) {
      const jobs = [];
      for (const addr of targets) {
        for (const port of ports) {
          jobs.push(sendOne(addr, port));
        }
      }
      await Promise.all(jobs);
      if (burst < 2) await new Promise((r) => setTimeout(r, 80));
    }
  } finally {
    try { socket.close(); } catch {}
  }

  return {
    ok: true,
    mac,
    targets: Array.from(targets),
    ports,
    bursts: 3
  };
}

export async function sendWakeOnLanMany(macList, broadcastIp = '') {
  const uniqueMacs = Array.from(
    new Set(
      (Array.isArray(macList) ? macList : [macList])
        .map((m) => normalizeMac(m))
        .filter(Boolean)
    )
  );
  if (uniqueMacs.length === 0) {
    throw new Error('Không có địa chỉ MAC hợp lệ để gửi Wake-on-LAN.');
  }
  const results = [];
  for (const mac of uniqueMacs) {
    results.push(await sendWakeOnLan(mac, broadcastIp));
  }
  return {
    ok: true,
    mac: uniqueMacs[0],
    macs: uniqueMacs,
    targets: results[0]?.targets || ['255.255.255.255'],
    ports: results[0]?.ports || [9, 7],
    bursts: 3
  };
}
