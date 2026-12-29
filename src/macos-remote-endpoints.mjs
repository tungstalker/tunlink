/**
 * Pure zero-dependency helpers for resolving Native macOS Remote endpoints
 * (Tailscale-first priority, LAN fallback/override, safe peer matching).
 */
import os from 'node:os';

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isTailscaleIpv4(ip) {
  const m = IPV4_RE.exec(String(ip || '').trim());
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  // RFC 6598 CGNAT range 100.64.0.0/10 used by Tailscale
  return a === 100 && b >= 64 && b <= 127;
}

export function normalizeHostKey(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return { slug: '', compact: '' };
  s = s.replace(/\.+$/, '');
  if (s.endsWith('.local')) {
    s = s.slice(0, -6);
  } else if (s.endsWith('.ts.net')) {
    s = s.split('.')[0] || '';
  }
  s = s.replace(/['’`]/g, '');
  const slug = s
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const compact = s.replace(/[^a-z0-9]/g, '');
  return { slug, compact };
}

function keysMatchExact(a, b) {
  if (!a?.compact || !b?.compact) return false;
  if (a.compact.length < 4 || b.compact.length < 4) return false;
  return a.slug === b.slug || a.compact === b.compact;
}

export function findTailscalePeerIp(targetName, tailscalePeers = []) {
  const empty = { ip: '', online: false, dnsName: '' };
  const targetKey = normalizeHostKey(targetName);
  if (!targetKey.compact || targetKey.compact.length < 4) return empty;
  if (!Array.isArray(tailscalePeers) || tailscalePeers.length === 0) return empty;

  let offlineFallback = null;
  for (const peer of tailscalePeers) {
    if (!peer) continue;
    const rawIp = String(peer.ip || '').trim()
      || (Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs.find((x) => isTailscaleIpv4(x)) : '')
      || '';
    const ip = String(rawIp || '').trim();
    if (!IPV4_RE.test(ip)) continue;

    const nameKey = normalizeHostKey(peer.name || peer.HostName || '');
    const dnsRaw = String(peer.dnsName || peer.DNSName || '').replace(/\.$/, '');
    const dnsLabel = dnsRaw ? dnsRaw.split('.')[0] : '';
    const dnsKey = normalizeHostKey(dnsLabel);

    if (!keysMatchExact(targetKey, nameKey) && !keysMatchExact(targetKey, dnsKey)) {
      continue;
    }

    const match = {
      ip,
      online: Boolean(peer.online ?? peer.Online),
      dnsName: dnsRaw
    };
    if (match.online) return match;
    if (!offlineFallback) offlineFallback = match;
  }

  return offlineFallback || empty;
}

export function detectLocalTailscaleIfaceIp(networkInterfaces = os.networkInterfaces()) {
  if (!networkInterfaces || typeof networkInterfaces !== 'object') return '';
  for (const list of Object.values(networkInterfaces)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (!iface || iface.internal) continue;
      const isV4 = iface.family === 'IPv4' || iface.family === 4;
      if (!isV4) continue;
      const addr = String(iface.address || '').trim();
      if (isTailscaleIpv4(addr)) return addr;
    }
  }
  return '';
}

export function selectMacRemoteHost({ tailscaleIp = '', lanIp = '', fallbackHost = '', prefer = 'tailscale' } = {}) {
  const ts = String(tailscaleIp || '').trim();
  const lan = String(lanIp || '').trim();
  const fb = String(fallbackHost || '').trim();
  const pref = String(prefer || 'tailscale').trim().toLowerCase();

  if (pref === 'lan' && lan) {
    return { host: lan, transport: 'lan', tailscaleIp: ts, lanIp: lan };
  }
  if (ts) {
    return { host: ts, transport: 'tailscale', tailscaleIp: ts, lanIp: lan };
  }
  if (lan) {
    return { host: lan, transport: 'lan', tailscaleIp: ts, lanIp: lan };
  }
  return { host: fb, transport: fb ? 'fallback' : 'none', tailscaleIp: ts, lanIp: lan };
}

export function buildMacRemoteUris({
  nodeId = '',
  host = '',
  vncPort = 5900,
  sshPort = 22,
  sshUser = '',
  transport = 'tailscale'
} = {}) {
  const cleanHost = String(host || '').trim();
  const cleanNodeId = String(nodeId || '').trim();
  const cleanVncPort = Math.max(1, Math.min(65535, Number(vncPort) || 5900));
  const cleanSshPort = Math.max(1, Math.min(65535, Number(sshPort) || 22));
  const cleanUser = String(sshUser || '').trim().replace(/[^a-zA-Z0-9._-]/g, '');
  const preferSuffix = String(transport || '').trim().toLowerCase() === 'lan' ? '&prefer=lan' : '';

  return {
    vncUri: cleanHost ? `vnc://${cleanHost}:${cleanVncPort}` : '',
    wsBridgePath: `/ws/macos-vnc-bridge?targetNodeId=${encodeURIComponent(cleanNodeId)}&port=${cleanVncPort}${preferSuffix}`,
    sshCommand: cleanHost
      ? `ssh ${cleanUser ? `${cleanUser}@` : ''}${cleanHost}${cleanSshPort !== 22 ? ` -p ${cleanSshPort}` : ''}`
      : '',
    moonlightUri: cleanHost ? `moonlight://${cleanHost}` : ''
  };
}

export function resolveMacRemoteEndpoints({
  nodeId = '',
  nodeName = '',
  tailscaleIp = '',
  lanIp = '',
  fallbackHost = '',
  tailscalePeers = [],
  vncPort = 5900,
  sshPort = 22,
  sshUser = '',
  prefer = 'tailscale'
} = {}) {
  let resolvedTs = String(tailscaleIp || '').trim();
  let tailscaleOnline = false;
  let tailscaleDns = '';

  const peerMatch = findTailscalePeerIp(nodeName, tailscalePeers);
  if (!resolvedTs && peerMatch.ip) {
    resolvedTs = peerMatch.ip;
    tailscaleOnline = peerMatch.online;
    tailscaleDns = peerMatch.dnsName;
  } else if (resolvedTs && peerMatch.ip === resolvedTs) {
    tailscaleOnline = peerMatch.online;
    tailscaleDns = peerMatch.dnsName;
  } else if (resolvedTs && Array.isArray(tailscalePeers)) {
    const directPeer = tailscalePeers.find((p) => String(p?.ip || '').trim() === resolvedTs);
    if (directPeer) {
      tailscaleOnline = Boolean(directPeer.online ?? directPeer.Online);
      tailscaleDns = String(directPeer.dnsName || directPeer.DNSName || '').replace(/\.$/, '');
    }
  }

  const selected = selectMacRemoteHost({
    tailscaleIp: resolvedTs,
    lanIp,
    fallbackHost,
    prefer
  });
  const uris = buildMacRemoteUris({
    nodeId,
    host: selected.host,
    vncPort,
    sshPort,
    sshUser,
    transport: selected.transport
  });

  return {
    ...selected,
    tailscaleOnline,
    tailscaleDns,
    preferredTransport: selected.transport,
    ...uris
  };
}
