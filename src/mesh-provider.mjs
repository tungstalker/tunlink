/**
 * MeshProvider abstraction for TunLink Distributed Virtual NAS.
 *
 * Isolates Tailscale/Headscale (100.64.0.0/10 CGNAT) detection, safe bind-host
 * selection, and future pre-auth enrollment (`tsnet` / Headscale) from NAS logic.
 */

import { detectTailscale } from './integrations.mjs';

/**
 * Check if an IPv4 string belongs to Tailscale / Headscale CGNAT space (100.64.0.0/10).
 * Range: 100.64.0.0 - 100.127.255.255
 */
export function isTailscaleCgnatIp(ip) {
  const clean = stripIpv6MappedPrefix(ip);
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (!m) return false;
  const octets = m.slice(1).map((n) => Number(n));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

export function stripIpv6MappedPrefix(ip) {
  const s = String(ip || '').trim();
  if (s.toLowerCase().startsWith('::ffff:')) return s.slice(7);
  return s;
}

export function isLoopbackIp(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (s === '::1' || s === '127.0.0.1' || s === 'localhost') return true;
  const clean = stripIpv6MappedPrefix(s);
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean);
}

/**
 * Allow traffic strictly from Tailscale/Headscale CGNAT (100.64.0.0/10) or loopback.
 */
export function isMeshOrLoopbackRemoteAddress(addr) {
  if (!addr) return false;
  if (isLoopbackIp(addr)) return true;
  return isTailscaleCgnatIp(addr);
}

/**
 * Compute safe listener bind hosts for the dedicated NAS/WebDAV server.
 * NEVER binds 0.0.0.0 unless `bindAllOverride === true` is explicitly set.
 */
export function resolveSafeBindHosts({ meshIp = '', bindAllOverride = false } = {}) {
  if (bindAllOverride === true) {
    return {
      hosts: ['0.0.0.0'],
      bindAll: true,
      warning: 'EXPLICIT_BIND_ALL_OVERRIDE'
    };
  }
  const hosts = [];
  const cleanMesh = stripIpv6MappedPrefix(meshIp);
  if (cleanMesh && isTailscaleCgnatIp(cleanMesh)) {
    hosts.push(cleanMesh);
  }
  if (!hosts.includes('127.0.0.1')) {
    hosts.push('127.0.0.1');
  }
  return {
    hosts,
    bindAll: false,
    warning: cleanMesh && !isTailscaleCgnatIp(cleanMesh) ? 'IGNORED_NON_MESH_IP' : ''
  };
}

/**
 * Base MeshProvider contract.
 * Future Headscale / tsnet / WireGuard providers implement these methods.
 */
export class MeshProvider {
  getName() {
    return 'base';
  }

  async getStatus({ force = false } = {}) { // eslint-disable-line no-unused-vars
    return {
      provider: this.getName(),
      installed: false,
      running: false,
      online: false,
      meshIp: '',
      dnsName: '',
      peers: [],
      controlUrl: ''
    };
  }

  async getMeshIp({ force = false } = {}) {
    const status = await this.getStatus({ force });
    return status?.online && isTailscaleCgnatIp(status.meshIp) ? status.meshIp : '';
  }

  async getBindHosts({ bindAllOverride = false, force = false } = {}) {
    const meshIp = await this.getMeshIp({ force });
    return resolveSafeBindHosts({ meshIp, bindAllOverride });
  }

  async enroll({ authKey = '', controlUrl = '' } = {}) { // eslint-disable-line no-unused-vars
    const err = new Error('Mesh provider enrollment is not implemented.');
    err.code = 'MESH_ENROLL_NOT_IMPLEMENTED';
    err.statusCode = 501;
    throw err;
  }
}

export class TailscaleMeshProvider extends MeshProvider {
  constructor({ detectTailscaleFn = detectTailscale, getConfig = () => ({}) } = {}) {
    super();
    this.detectTailscaleFn = detectTailscaleFn;
    this.getConfig = getConfig;
  }

  getName() {
    return 'tailscale';
  }

  async getStatus({ force = false } = {}) {
    const cfg = this.getConfig ? (this.getConfig() || {}) : {};
    let ts = null;
    try {
      ts = await this.detectTailscaleFn(force);
    } catch (err) {
      return {
        provider: this.getName(),
        installed: false,
        running: false,
        online: false,
        meshIp: '',
        dnsName: '',
        peers: [],
        controlUrl: String(cfg.meshControlUrl || '').trim(),
        error: err?.message || 'detectTailscale failed'
      };
    }
    const selfIp = stripIpv6MappedPrefix(ts?.selfIp || '');
    const validMeshIp = isTailscaleCgnatIp(selfIp) ? selfIp : '';
    const running = Boolean(ts?.running && validMeshIp);
    return {
      provider: this.getName(),
      installed: Boolean(ts?.installed),
      running,
      online: running,
      backendState: ts?.backendState || 'Unknown',
      meshIp: validMeshIp,
      dnsName: String(ts?.dnsName || '').replace(/\.$/, ''),
      peers: Array.isArray(ts?.peers) ? ts.peers : [],
      controlUrl: String(cfg.meshControlUrl || '').trim(),
      installCmd: ts?.installCmd || ''
    };
  }

  /**
   * Enrollment hook for future Tailscale / Headscale pre-auth key / tsnet integration.
   * Validates inputs and returns a command hint without performing unapproved privileged OS changes.
   */
  async enroll({ authKey = '', controlUrl = '', hostname = '' } = {}) {
    const cleanKey = String(authKey || '').trim();
    const cleanControl = String(controlUrl || '').trim();
    const cleanHost = String(hostname || '').trim().replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 48);

    if (!cleanKey) {
      const err = new Error('Missing pre-auth key for Tailscale/Headscale enrollment.');
      err.code = 'MESH_INVALID_AUTH_KEY';
      err.statusCode = 400;
      throw err;
    }
    if (cleanControl) {
      let parsed;
      try {
        parsed = new URL(cleanControl);
      } catch {
        const err = new Error('Invalid controlUrl for Headscale/Tailscale.');
        err.code = 'MESH_INVALID_CONTROL_URL';
        err.statusCode = 400;
        throw err;
      }
      if (!/^https?:$/.test(parsed.protocol)) {
        const err = new Error('controlUrl must use http:// or https://');
        err.code = 'MESH_INVALID_CONTROL_URL';
        err.statusCode = 400;
        throw err;
      }
    }

    const args = ['tailscale', 'up', `--authkey=${'<AUTH_KEY>'}`];
    if (cleanControl) args.push(`--login-server=${cleanControl}`);
    if (cleanHost) args.push(`--hostname=${cleanHost}`);

    return {
      ok: true,
      mode: 'hook-ready',
      provider: cleanControl ? 'headscale' : 'tailscale',
      controlUrl: cleanControl,
      commandHint: args.join(' '),
      note: 'Auto-enrollment via tsnet/pre-auth key is stubbed behind MeshProvider.enroll(). Run commandHint manually or plug in a tsnet worker.'
    };
  }
}

export class FallbackMeshProvider extends MeshProvider {
  getName() {
    return 'relay-loopback';
  }

  async getStatus() {
    return {
      provider: this.getName(),
      installed: false,
      running: false,
      online: false,
      meshIp: '',
      dnsName: '',
      peers: [],
      controlUrl: ''
    };
  }
}

export function createMeshProvider({ kind = 'tailscale', detectTailscaleFn = detectTailscale, getConfig = () => ({}) } = {}) {
  const clean = String(kind || 'tailscale').trim().toLowerCase();
  if (clean === 'relay' || clean === 'loopback' || clean === 'relay-loopback' || clean === 'none') {
    return new FallbackMeshProvider();
  }
  return new TailscaleMeshProvider({ detectTailscaleFn, getConfig });
}
