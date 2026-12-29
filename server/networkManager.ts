import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import type {
  HostBinaryStatus,
  NetworkHostTools,
  NetworkRoutingPolicy,
  NetworkStateSnapshot,
  OutboundProxyMode,
  RemoteAccessMode,
  TorBridgeEntry,
  TorBridgeTransport,
  TorConfig,
  TorRuntime,
  VpnProfile,
  VpnProtocol,
  VpnProviderKind,
  VpnRuntime,
  WireGuardConfig,
  WireGuardDeviceType,
  WireGuardPeer,
  WireGuardPeerClientBundle,
  WireGuardRuntime,
} from '../shared/networkTypes.ts';
import { resolveAppPath } from './appRoot.ts';

const NETWORK_ROOT = resolveAppPath('.llamad', 'network');
const STATE_FILE = path.join(NETWORK_ROOT, 'network-state.json');
const WG_DIR = path.join(NETWORK_ROOT, 'wireguard');
const TOR_DIR = path.join(NETWORK_ROOT, 'tor');
const TOR_DATA_DIR = path.join(TOR_DIR, 'data');
const TOR_HIDDEN_DIR = path.join(TOR_DIR, 'hidden-service');
const VPN_DIR = path.join(NETWORK_ROOT, 'vpn');

const SAFE_IFACE_RE = /^[a-zA-Z0-9_-]{1,15}$/;
const SAFE_WG_KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const SAFE_IPV4_CIDR_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\/(?:[1-9]|[12]\d|3[0-2])$/;
const SAFE_ENDPOINT_HOST_RE = /^[a-zA-Z0-9._:\-\[\]]{1,253}$/;
const SAFE_DNS_LIST_RE = /^[a-zA-Z0-9.,:\s-]{0,200}$/;
const SAFE_COUNTRY_LIST_RE = /^(?:\{[a-zA-Z]{2}\}(?:,\s*\{[a-zA-Z]{2}\})*)?$/;
const DANGEROUS_OVPN_DIRECTIVES = new Set([
  'script-security',
  'up',
  'down',
  'route-up',
  'route-pre-down',
  'ipchange',
  'client-connect',
  'client-disconnect',
  'learn-address',
  'tls-verify',
  'auth-user-pass-verify',
  'plugin',
  'management',
]);

interface StoredWireGuardPeer extends WireGuardPeer {
  privateKey: string;
  presharedKey?: string;
}

interface StoredWireGuardConfig extends Omit<WireGuardConfig, 'peers'> {
  privateKey: string;
  peers: StoredWireGuardPeer[];
}

interface StoredVpnProfile extends VpnProfile {
  configFileName?: string;
  credentialsFileName?: string;
  proxyPassword?: string;
}

interface StoredRoutingState extends NetworkRoutingPolicy {
  remoteTokenSalt?: string;
  remoteTokenHash?: string;
}

interface PersistedNetworkState {
  wireguard: StoredWireGuardConfig;
  tor: TorConfig;
  vpnProfiles: StoredVpnProfile[];
  routing: StoredRoutingState;
}

function ensureNetworkDirs(): void {
  fs.mkdirSync(NETWORK_ROOT, { recursive: true, mode: 0o700 });
  fs.mkdirSync(WG_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(TOR_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(TOR_DATA_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(TOR_HIDDEN_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(VPN_DIR, { recursive: true, mode: 0o700 });
}

function assertConfinedPath(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error('Resolved path escapes managed network directory.');
  }
  return resolvedTarget;
}

function writeSecretFile(baseDir: string, targetPath: string, content: string): string {
  ensureNetworkDirs();
  const safePath = assertConfinedPath(baseDir, targetPath);
  fs.writeFileSync(safePath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(safePath, 0o600);
  } catch {
    // ignore on platforms without POSIX chmod
  }
  return safePath;
}

export function generateWireGuardKeypair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  const privJwk = privateKey.export({ format: 'jwk' }) as { d?: string };
  const pubJwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  if (!privJwk.d || !pubJwk.x) {
    throw new Error('Failed to export X25519 key material.');
  }
  const rawPriv = Buffer.from(privJwk.d, 'base64url');
  const rawPub = Buffer.from(pubJwk.x, 'base64url');
  if (rawPriv.length !== 32 || rawPub.length !== 32) {
    throw new Error('Unexpected X25519 key length.');
  }
  return {
    privateKey: rawPriv.toString('base64'),
    publicKey: rawPub.toString('base64'),
  };
}

export function generateWireGuardPresharedKey(): string {
  return crypto.randomBytes(32).toString('base64');
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return parts;
}

function ipv4ToInt(parts: number[]): number {
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIpv4(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join('.');
}

function getSubnetNetworkPrefix(cidr: string): string {
  const [ipPart, prefixStr] = cidr.split('/');
  const parts = parseIpv4(ipPart || '');
  const prefix = Number.parseInt(prefixStr || '24', 10);
  if (!parts || !Number.isInteger(prefix) || prefix < 8 || prefix > 30) {
    return '10.66.66.0/24';
  }
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipv4ToInt(parts) & mask) >>> 0;
  return `${intToIpv4(network)}/${prefix}`;
}

function getServerTunnelIp(cidr: string): string {
  const [ipPart] = cidr.split('/');
  return ipPart || '10.66.66.1';
}

function allocateNextPeerIp(serverCidr: string, existingPeers: WireGuardPeer[]): string {
  const [ipPart, prefixStr] = serverCidr.split('/');
  const parts = parseIpv4(ipPart || '10.66.66.1') || [10, 66, 66, 1];
  const prefix = Number.parseInt(prefixStr || '24', 10);
  const clampedPrefix = Number.isInteger(prefix) && prefix >= 16 && prefix <= 30 ? prefix : 24;
  const mask = (0xffffffff << (32 - clampedPrefix)) >>> 0;
  const hostMask = (~mask) >>> 0;
  const serverInt = ipv4ToInt(parts);
  const networkInt = (serverInt & mask) >>> 0;
  const broadcastInt = (networkInt | hostMask) >>> 0;

  const used = new Set<string>([ipPart || '10.66.66.1']);
  for (const peer of existingPeers) {
    const clean = peer.assignedIp.split('/')[0]?.trim();
    if (clean) used.add(clean);
  }

  for (let candidate = networkInt + 1; candidate < broadcastInt; candidate++) {
    const ip = intToIpv4(candidate);
    if (!used.has(ip)) {
      return `${ip}/32`;
    }
  }
  throw new Error(`No available host IP addresses left in subnet ${serverCidr}.`);
}

function detectBinary(binNames: string[], versionArgs: string[] = ['--version']): HostBinaryStatus {
  const extraSearchDirs = ['/usr/sbin', '/sbin', '/usr/local/bin', '/usr/local/sbin', '/usr/bin'];
  for (const name of binNames) {
    let foundPath: string | null = null;
    try {
      const out = execFileSync('which', [name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1500,
      }).trim();
      if (out) foundPath = out.split('\n')[0]?.trim() || null;
    } catch {
      for (const dir of extraSearchDirs) {
        const candidate = path.join(dir, name);
        if (fs.existsSync(candidate)) {
          foundPath = candidate;
          break;
        }
      }
    }
    if (foundPath) {
      let version: string | null = null;
      try {
        const verOut = execFileSync(foundPath, versionArgs, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 1500,
        }).trim();
        version = verOut.split('\n')[0]?.trim().slice(0, 120) || null;
      } catch {
        version = null;
      }
      return { found: true, path: foundPath, version };
    }
  }
  return { found: false, path: null, version: null };
}

function collectLocalIpv4Addresses(): string[] {
  const result: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        result.push(info.address);
      }
    }
  }
  return result;
}

export function probeNetworkHostTools(): NetworkHostTools {
  const isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false;
  return {
    wg: detectBinary(['wg'], ['--version']),
    wgQuick: detectBinary(['wg-quick'], ['-h']),
    tor: detectBinary(['tor'], ['--version']),
    obfs4proxy: detectBinary(['obfs4proxy', 'lyrebird'], ['--version']),
    snowflakeClient: detectBinary(['snowflake-client'], ['-h']),
    webtunnelClient: detectBinary(['webtunnel-client'], ['-h']),
    openvpn: detectBinary(['openvpn'], ['--version']),
    tailscale: detectBinary(['tailscale'], ['version']),
    mullvad: detectBinary(['mullvad'], ['--version']),
    localIps: collectLocalIpv4Addresses(),
    isRoot,
    platform: `${os.platform()} ${os.arch()}`,
    checkedAt: Date.now(),
  };
}

export function validateAndParseTorBridgeLine(rawInput: string): {
  transport: TorBridgeTransport;
  bridgeLine: string;
  endpointPreview: string;
} {
  const singleLine = rawInput.trim();
  if (!singleLine) {
    throw new Error('Bridge line cannot be empty.');
  }
  if (/[\r\n\0]/.test(singleLine)) {
    throw new Error('Bridge entry must be a single line.');
  }
  const stripped = singleLine.replace(/^Bridge\s+/i, '').trim();
  if (stripped.length > 1024) {
    throw new Error('Bridge line exceeds maximum length.');
  }

  // Block torrc control characters or shell metacharacters
  if (/[`$;|&<>\\]/.test(stripped)) {
    throw new Error('Bridge line contains disallowed control characters.');
  }

  const tokens = stripped.split(/\s+/).filter(Boolean);
  if (tokens.length < 1) {
    throw new Error('Invalid Tor bridge line.');
  }

  const firstLower = tokens[0].toLowerCase();
  const knownTransports: TorBridgeTransport[] = ['obfs4', 'snowflake', 'webtunnel', 'meek_lite'];
  let transport: TorBridgeTransport = 'vanilla';
  let addrToken = tokens[0];

  if (knownTransports.includes(firstLower as TorBridgeTransport)) {
    transport = firstLower as TorBridgeTransport;
    addrToken = tokens[1] || '';
    if (!addrToken) {
      throw new Error(`Bridge transport "${transport}" requires an address:port argument.`);
    }
  }

  // Validate address:port token (IPv4:port, [IPv6]:port, or placeholder IP like 192.0.2.3:80 for snowflake/webtunnel)
  const ipPortRe =
    /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]):(\d{1,5})$/;
  const match = addrToken.match(ipPortRe);
  if (!match) {
    throw new Error(
      `Invalid bridge endpoint "${addrToken}". Expected IPv4:port or [IPv6]:port (e.g. obfs4 198.51.100.12:443 ...).`
    );
  }
  const port = Number.parseInt(match[1], 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid bridge port "${match[1]}".`);
  }

  if (transport === 'obfs4' && !stripped.includes('cert=')) {
    throw new Error('obfs4 bridge line must include a cert=... parameter.');
  }
  if (transport === 'webtunnel' && !/\burl=https:\/\/[^\s]+/i.test(stripped)) {
    throw new Error('webtunnel bridge line must include a url=https://... parameter.');
  }

  return {
    transport,
    bridgeLine: stripped,
    endpointPreview: addrToken,
  };
}

function sanitizeWireGuardClientConf(rawConf: string): {
  sanitized: string;
  endpoint: string;
  publicKey: string;
  address: string;
} {
  const lines = rawConf.replace(/\r\n/g, '\n').split('\n');
  const allowedInterfaceKeys = new Set(['PrivateKey', 'Address', 'DNS', 'MTU', 'Table']);
  const allowedPeerKeys = new Set([
    'PublicKey',
    'PresharedKey',
    'Endpoint',
    'AllowedIPs',
    'PersistentKeepalive',
  ]);

  let section: '' | 'Interface' | 'Peer' = '';
  const out: string[] = [];
  let endpoint = '';
  let publicKey = '';
  let address = '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    if (trimmed === '[Interface]') {
      section = 'Interface';
      out.push('[Interface]');
      continue;
    }
    if (trimmed === '[Peer]') {
      section = 'Peer';
      out.push('[Peer]');
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!val || /[\r\n\0]/.test(val)) continue;

    // Strip PreUp / PostUp / PreDown / PostDown hooks so imported configs cannot execute arbitrary commands
    if (section === 'Interface' && allowedInterfaceKeys.has(key)) {
      if (key === 'Address') address = val;
      out.push(`${key} = ${val}`);
    } else if (section === 'Peer' && allowedPeerKeys.has(key)) {
      if (key === 'Endpoint') endpoint = val;
      if (key === 'PublicKey') publicKey = val;
      out.push(`${key} = ${val}`);
    }
  }

  if (!out.includes('[Interface]') || !out.includes('[Peer]')) {
    throw new Error('Invalid WireGuard configuration: missing [Interface] or [Peer] section.');
  }
  return {
    sanitized: `${out.join('\n')}\n`,
    endpoint,
    publicKey,
    address,
  };
}

function sanitizeOpenVpnConfig(rawOvpn: string): {
  sanitized: string;
  remoteHost: string;
  remotePort: number;
  protocol: VpnProtocol;
  strippedDirectives: string[];
} {
  const lines = rawOvpn.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const strippedDirectives: string[] = [];
  let remoteHost = '';
  let remotePort = 1194;
  let protocol: VpnProtocol = 'udp';
  let insideInlineBlock = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('<') && !trimmed.startsWith('</')) {
      insideInlineBlock = true;
      out.push(trimmed);
      continue;
    }
    if (trimmed.startsWith('</')) {
      insideInlineBlock = false;
      out.push(trimmed);
      continue;
    }
    if (insideInlineBlock) {
      out.push(rawLine);
      continue;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith(';')) continue;

    const parts = trimmed.split(/\s+/);
    const directive = (parts[0] || '').toLowerCase();
    if (DANGEROUS_OVPN_DIRECTIVES.has(directive)) {
      strippedDirectives.push(directive);
      continue;
    }

    if (directive === 'remote' && parts[1]) {
      remoteHost = parts[1];
      if (parts[2]) {
        const parsedPort = Number.parseInt(parts[2], 10);
        if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
          remotePort = parsedPort;
        }
      }
      if (parts[3]?.toLowerCase().startsWith('tcp')) protocol = 'tcp';
    } else if (directive === 'proto' && parts[1]) {
      if (parts[1].toLowerCase().startsWith('tcp')) protocol = 'tcp';
      else protocol = 'udp';
    }

    out.push(trimmed);
  }

  return {
    sanitized: `${out.join('\n')}\n`,
    remoteHost,
    remotePort,
    protocol,
    strippedDirectives,
  };
}

function hashRemoteToken(token: string, salt: string): string {
  return crypto.scryptSync(token, salt, 32).toString('hex');
}

export function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/, '').trim();
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

export class NetworkManager extends EventEmitter {
  private appPort: number;
  private persisted: PersistedNetworkState;
  private hostTools: NetworkHostTools;
  private wgRuntime: WireGuardRuntime;
  private torRuntime: TorRuntime;
  private vpnRuntime: VpnRuntime;
  private torChild: ChildProcess | null = null;
  private vpnChild: ChildProcess | null = null;
  private wgPollTimer: ReturnType<typeof setInterval> | null = null;
  private logSink?: (level: 'info' | 'warn' | 'error', source: string, message: string) => void;

  constructor(
    appPort: number,
    logSink?: (level: 'info' | 'warn' | 'error', source: string, message: string) => void
  ) {
    super();
    this.appPort = appPort;
    this.logSink = logSink;
    ensureNetworkDirs();
    this.hostTools = probeNetworkHostTools();
    this.persisted = this.loadOrInitState();

    const wgConfPath = path.join(WG_DIR, `${this.persisted.wireguard.interfaceName}.conf`);
    const torrcPath = path.join(TOR_DIR, 'torrc');

    this.wgRuntime = {
      status: 'stopped',
      mode: this.hostTools.wgQuick.found && this.hostTools.isRoot ? 'kernel' : 'config-ready',
      activeSince: null,
      configPath: wgConfPath,
      lastError: null,
      rxBytesTotal: 0,
      txBytesTotal: 0,
      recentLogs: [],
    };

    this.torRuntime = {
      status: 'stopped',
      bootstrapPct: 0,
      bootstrapSummary: 'Idle',
      pid: null,
      onionHostname: this.readExistingOnionHostname(),
      socksAddress: `127.0.0.1:${this.persisted.tor.socksPort}`,
      activeBridgeCount: this.persisted.tor.bridges.filter((b) => b.enabled).length,
      startedAt: null,
      lastError: null,
      torrcPath,
      recentLogs: [],
    };

    this.vpnRuntime = {
      activeProfileId: null,
      status: 'disconnected',
      mode: 'config-ready',
      connectedSince: null,
      assignedIp: null,
      tailscaleDnsName: null,
      pid: null,
      lastError: null,
      recentLogs: [],
    };

    // Always materialize safe config files on disk so configs are ready for inspection/systemd
    this.writeWireGuardServerConfig();
    this.writeTorrcFile();
  }

  private createDefaultState(): PersistedNetworkState {
    const serverKeys = generateWireGuardKeypair();
    const firstLocalIp = this.hostTools.localIps[0] || '';
    return {
      wireguard: {
        interfaceName: 'wg0',
        listenPort: 51820,
        addressCidr: '10.66.66.1/24',
        publicEndpoint: firstLocalIp,
        dns: '1.1.1.1, 9.9.9.9',
        mtu: 1420,
        persistentKeepalive: 25,
        targetAppPort: this.appPort,
        splitTunnelOnly: true,
        autoStart: false,
        privateKey: serverKeys.privateKey,
        publicKey: serverKeys.publicKey,
        hasPrivateKey: true,
        peers: [],
      },
      tor: {
        enabled: false,
        socksPort: 9050,
        controlPort: 9051,
        useBridges: true,
        activeTransport: 'obfs4',
        bridges: [],
        obfs4proxyPath: this.hostTools.obfs4proxy.path || '/usr/bin/obfs4proxy',
        snowflakeClientPath: this.hostTools.snowflakeClient.path || '/usr/bin/snowflake-client',
        webtunnelClientPath: this.hostTools.webtunnelClient.path || '/usr/bin/webtunnel-client',
        onionServiceEnabled: true,
        onionVirtualPort: 80,
        onionClientAuthEnabled: false,
        exitNodes: '',
        excludeNodes: '',
        strictNodes: false,
      },
      vpnProfiles: [],
      routing: {
        remoteAccessMode: 'localhost',
        requireRemoteToken: false,
        remoteTokenConfigured: false,
        remoteTokenPrefix: null,
        outboundProxyMode: 'direct',
        routeHfDownloadsViaProxy: false,
        routeRemoteProvidersViaProxy: false,
      },
    };
  }

  private loadOrInitState(): PersistedNetworkState {
    if (!fs.existsSync(STATE_FILE)) {
      const initial = this.createDefaultState();
      writeSecretFile(NETWORK_ROOT, STATE_FILE, JSON.stringify(initial, null, 2));
      return initial;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Partial<PersistedNetworkState>;
      const fallback = this.createDefaultState();
      const wg: StoredWireGuardConfig = {
        ...fallback.wireguard,
        ...(raw.wireguard || {}),
        targetAppPort: raw.wireguard?.targetAppPort || this.appPort,
        peers: Array.isArray(raw.wireguard?.peers) ? raw.wireguard.peers : [],
      };
      if (!SAFE_WG_KEY_RE.test(wg.privateKey || '') || !SAFE_WG_KEY_RE.test(wg.publicKey || '')) {
        const keys = generateWireGuardKeypair();
        wg.privateKey = keys.privateKey;
        wg.publicKey = keys.publicKey;
      }
      wg.hasPrivateKey = Boolean(wg.privateKey);

      const tor: TorConfig = {
        ...fallback.tor,
        ...(raw.tor || {}),
        bridges: Array.isArray(raw.tor?.bridges) ? raw.tor.bridges : [],
      };
      const vpnProfiles: StoredVpnProfile[] = Array.isArray(raw.vpnProfiles)
        ? raw.vpnProfiles
        : [];
      const routing: StoredRoutingState = {
        ...fallback.routing,
        ...(raw.routing || {}),
      };
      routing.remoteTokenConfigured = Boolean(routing.remoteTokenHash && routing.remoteTokenSalt);

      return { wireguard: wg, tor, vpnProfiles, routing };
    } catch {
      const fresh = this.createDefaultState();
      writeSecretFile(NETWORK_ROOT, STATE_FILE, JSON.stringify(fresh, null, 2));
      return fresh;
    }
  }

  private saveState(): void {
    writeSecretFile(NETWORK_ROOT, STATE_FILE, JSON.stringify(this.persisted, null, 2));
  }

  private emitUpdate(): void {
    this.emit('update', this.getSnapshot());
  }

  private pushWgLog(line: string): void {
    this.wgRuntime.recentLogs = [...this.wgRuntime.recentLogs.slice(-60), line];
  }

  private pushTorLog(line: string): void {
    this.torRuntime.recentLogs = [...this.torRuntime.recentLogs.slice(-80), line];
  }

  private pushVpnLog(line: string): void {
    this.vpnRuntime.recentLogs = [...this.vpnRuntime.recentLogs.slice(-80), line];
  }

  private readExistingOnionHostname(): string | null {
    const hostnamePath = path.join(TOR_HIDDEN_DIR, 'hostname');
    try {
      if (fs.existsSync(hostnamePath)) {
        const value = fs.readFileSync(hostnamePath, 'utf8').trim();
        if (value.endsWith('.onion')) return value;
      }
    } catch {
      // ignore
    }
    return null;
  }

  public getSnapshot(): NetworkStateSnapshot {
    // Strip all private keys, preshared keys, passwords, and hashes before exposing to API/SSE
    const sanitizedPeers: WireGuardPeer[] = this.persisted.wireguard.peers.map(
      ({ privateKey: _priv, presharedKey: _psk, ...pub }) => ({ ...pub })
    );
    const { privateKey: _serverPriv, peers: _storedPeers, ...wgPublic } = this.persisted.wireguard;
    const sanitizedProfiles: VpnProfile[] = this.persisted.vpnProfiles.map(
      ({ configFileName: _c, credentialsFileName: _cr, proxyPassword: _pw, ...pub }) => ({ ...pub })
    );
    const {
      remoteTokenHash: _h,
      remoteTokenSalt: _s,
      ...routingPublic
    } = this.persisted.routing;

    return {
      wireguard: {
        config: {
          ...wgPublic,
          hasPrivateKey: Boolean(this.persisted.wireguard.privateKey),
          peers: sanitizedPeers,
        },
        runtime: { ...this.wgRuntime, recentLogs: [...this.wgRuntime.recentLogs] },
      },
      tor: {
        config: {
          ...this.persisted.tor,
          bridges: this.persisted.tor.bridges.map((b) => ({ ...b })),
        },
        runtime: {
          ...this.torRuntime,
          socksAddress: `127.0.0.1:${this.persisted.tor.socksPort}`,
          activeBridgeCount: this.persisted.tor.bridges.filter((b) => b.enabled).length,
          recentLogs: [...this.torRuntime.recentLogs],
        },
      },
      vpn: {
        profiles: sanitizedProfiles,
        runtime: { ...this.vpnRuntime, recentLogs: [...this.vpnRuntime.recentLogs] },
      },
      routing: { ...routingPublic },
      hostTools: { ...this.hostTools },
      appPort: this.appPort,
    };
  }

  public rescanHostTools(): NetworkStateSnapshot {
    this.hostTools = probeNetworkHostTools();
    if (this.hostTools.obfs4proxy.path && !this.persisted.tor.obfs4proxyPath) {
      this.persisted.tor.obfs4proxyPath = this.hostTools.obfs4proxy.path;
    }
    if (this.hostTools.snowflakeClient.path && !this.persisted.tor.snowflakeClientPath) {
      this.persisted.tor.snowflakeClientPath = this.hostTools.snowflakeClient.path;
    }
    if (this.hostTools.webtunnelClient.path && !this.persisted.tor.webtunnelClientPath) {
      this.persisted.tor.webtunnelClientPath = this.hostTools.webtunnelClient.path;
    }
    this.saveState();
    this.emitUpdate();
    return this.getSnapshot();
  }

  // =========================================================================
  // WireGuard Tunnel Management
  // =========================================================================

  public renderWireGuardServerConfig(redactPrivateKey = false): string {
    const wg = this.persisted.wireguard;
    const lines: string[] = [
      `# Managed by Llamero — WireGuard Remote Access Tunnel`,
      `# Target local application port: ${wg.targetAppPort}`,
      `[Interface]`,
      `Address = ${wg.addressCidr}`,
      `ListenPort = ${wg.listenPort}`,
      `PrivateKey = ${redactPrivateKey ? '<REDACTED — stored with 0600 permissions in .llamad/network/>' : wg.privateKey}`,
      `MTU = ${wg.mtu}`,
      `SaveConfig = false`,
    ];

    for (const peer of wg.peers) {
      if (!peer.enabled) continue;
      lines.push('');
      lines.push(`# Peer: ${peer.name.replace(/[\r\n]/g, ' ')} (${peer.deviceType})`);
      lines.push('[Peer]');
      lines.push(`PublicKey = ${peer.publicKey}`);
      if (peer.presharedKey) {
        lines.push(
          `PresharedKey = ${redactPrivateKey ? '<REDACTED>' : peer.presharedKey}`
        );
      }
      lines.push(`AllowedIPs = ${peer.assignedIp}`);
      if (wg.persistentKeepalive > 0) {
        lines.push(`PersistentKeepalive = ${wg.persistentKeepalive}`);
      }
    }

    return `${lines.join('\n')}\n`;
  }

  private writeWireGuardServerConfig(): string {
    const iface = this.persisted.wireguard.interfaceName;
    if (!SAFE_IFACE_RE.test(iface)) {
      throw new Error('Invalid WireGuard interface name.');
    }
    const confPath = path.join(WG_DIR, `${iface}.conf`);
    const content = this.renderWireGuardServerConfig(false);
    const written = writeSecretFile(WG_DIR, confPath, content);
    this.wgRuntime.configPath = written;
    return written;
  }

  public updateWireGuardConfig(patch: Partial<WireGuardConfig>): NetworkStateSnapshot {
    const wg = this.persisted.wireguard;

    if (patch.interfaceName !== undefined) {
      const clean = String(patch.interfaceName).trim();
      if (!SAFE_IFACE_RE.test(clean)) {
        throw new Error('Interface name must be 1–15 alphanumeric, dash, or underscore characters (e.g. wg0).');
      }
      wg.interfaceName = clean;
    }

    if (patch.listenPort !== undefined) {
      const port = Number(patch.listenPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('WireGuard listen port must be between 1 and 65535.');
      }
      wg.listenPort = port;
    }

    if (patch.addressCidr !== undefined) {
      const clean = String(patch.addressCidr).trim();
      if (!SAFE_IPV4_CIDR_RE.test(clean)) {
        throw new Error('Address must be a valid IPv4 CIDR (e.g. 10.66.66.1/24).');
      }
      wg.addressCidr = clean;
    }

    if (patch.publicEndpoint !== undefined) {
      const clean = String(patch.publicEndpoint).trim();
      if (clean && !SAFE_ENDPOINT_HOST_RE.test(clean)) {
        throw new Error('Public endpoint must be a valid domain or IP address without protocol or spaces.');
      }
      wg.publicEndpoint = clean;
    }

    if (patch.dns !== undefined) {
      const clean = String(patch.dns).trim();
      if (!SAFE_DNS_LIST_RE.test(clean)) {
        throw new Error('DNS list contains invalid characters.');
      }
      wg.dns = clean;
    }

    if (patch.mtu !== undefined) {
      const mtu = Number(patch.mtu);
      if (!Number.isInteger(mtu) || mtu < 1280 || mtu > 1500) {
        throw new Error('MTU must be between 1280 and 1500.');
      }
      wg.mtu = mtu;
    }

    if (patch.persistentKeepalive !== undefined) {
      const ka = Number(patch.persistentKeepalive);
      if (!Number.isInteger(ka) || ka < 0 || ka > 300) {
        throw new Error('Persistent keepalive must be between 0 and 300 seconds.');
      }
      wg.persistentKeepalive = ka;
    }

    if (patch.targetAppPort !== undefined) {
      const p = Number(patch.targetAppPort);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new Error('Target app port must be between 1 and 65535.');
      }
      wg.targetAppPort = p;
    }

    if (typeof patch.splitTunnelOnly === 'boolean') {
      wg.splitTunnelOnly = patch.splitTunnelOnly;
    }

    if (typeof patch.autoStart === 'boolean') {
      wg.autoStart = patch.autoStart;
    }

    this.saveState();
    this.writeWireGuardServerConfig();
    this.logSink?.('info', 'network:wireguard', `Updated WireGuard server config (${wg.interfaceName} :${wg.listenPort})`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  public regenerateWireGuardServerKeys(): NetworkStateSnapshot {
    const keys = generateWireGuardKeypair();
    this.persisted.wireguard.privateKey = keys.privateKey;
    this.persisted.wireguard.publicKey = keys.publicKey;
    this.persisted.wireguard.hasPrivateKey = true;
    this.saveState();
    this.writeWireGuardServerConfig();
    this.pushWgLog(`[${new Date().toLocaleTimeString()}] Rotated server X25519 keypair.`);
    this.logSink?.('info', 'network:wireguard', 'Rotated WireGuard server X25519 keypair');
    this.emitUpdate();
    return this.getSnapshot();
  }

  public addWireGuardPeer(input: {
    name: string;
    deviceType?: WireGuardDeviceType;
    usePresharedKey?: boolean;
    allowedIps?: string;
    customPublicKey?: string;
  }): { snapshot: NetworkStateSnapshot; peerId: string } {
    const name = String(input.name || '').trim().slice(0, 64);
    if (!name) {
      throw new Error('Peer name is required (e.g. "MacBook Pro" or "Pixel 9").');
    }

    const deviceType: WireGuardDeviceType =
      input.deviceType === 'phone' ||
      input.deviceType === 'tablet' ||
      input.deviceType === 'server'
        ? input.deviceType
        : 'laptop';

    let privateKey = '';
    let publicKey = '';
    if (input.customPublicKey && input.customPublicKey.trim()) {
      const candidate = input.customPublicKey.trim();
      if (!SAFE_WG_KEY_RE.test(candidate)) {
        throw new Error('Custom public key must be a valid 44-character Base64 WireGuard public key.');
      }
      publicKey = candidate;
    } else {
      const generated = generateWireGuardKeypair();
      privateKey = generated.privateKey;
      publicKey = generated.publicKey;
    }

    const assignedIp = allocateNextPeerIp(
      this.persisted.wireguard.addressCidr,
      this.persisted.wireguard.peers
    );

    const defaultAllowed = this.persisted.wireguard.splitTunnelOnly
      ? getSubnetNetworkPrefix(this.persisted.wireguard.addressCidr)
      : '0.0.0.0/0, ::/0';

    const allowedIps = (input.allowedIps || '').trim() || defaultAllowed;
    if (/[\r\n\0]/.test(allowedIps) || allowedIps.length > 120) {
      throw new Error('AllowedIPs value is invalid.');
    }

    const presharedKey = input.usePresharedKey !== false ? generateWireGuardPresharedKey() : undefined;
    const id = `peer-${crypto.randomBytes(6).toString('hex')}`;

    const peer: StoredWireGuardPeer = {
      id,
      name,
      deviceType,
      privateKey,
      publicKey,
      presharedKey,
      hasPresharedKey: Boolean(presharedKey),
      assignedIp,
      allowedIps,
      enabled: true,
      createdAt: Date.now(),
      lastHandshakeAt: null,
      rxBytes: 0,
      txBytes: 0,
      endpoint: null,
    };

    this.persisted.wireguard.peers.push(peer);
    this.saveState();
    this.writeWireGuardServerConfig();
    this.pushWgLog(`[${new Date().toLocaleTimeString()}] Provisioned peer "${name}" (${assignedIp}).`);
    this.logSink?.('info', 'network:wireguard', `Added WireGuard peer "${name}" (${assignedIp})`);
    this.emitUpdate();
    return { snapshot: this.getSnapshot(), peerId: id };
  }

  public updateWireGuardPeer(
    peerId: string,
    patch: { name?: string; enabled?: boolean; allowedIps?: string }
  ): NetworkStateSnapshot {
    const peer = this.persisted.wireguard.peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new Error('WireGuard peer not found.');
    }
    if (patch.name !== undefined) {
      const clean = String(patch.name).trim().slice(0, 64);
      if (!clean) throw new Error('Peer name cannot be empty.');
      peer.name = clean;
    }
    if (typeof patch.enabled === 'boolean') {
      peer.enabled = patch.enabled;
    }
    if (patch.allowedIps !== undefined) {
      const clean = String(patch.allowedIps).trim();
      if (!clean || /[\r\n\0]/.test(clean) || clean.length > 120) {
        throw new Error('Invalid AllowedIPs.');
      }
      peer.allowedIps = clean;
    }
    this.saveState();
    this.writeWireGuardServerConfig();
    this.emitUpdate();
    return this.getSnapshot();
  }

  public deleteWireGuardPeer(peerId: string): NetworkStateSnapshot {
    const idx = this.persisted.wireguard.peers.findIndex((p) => p.id === peerId);
    if (idx === -1) {
      throw new Error('WireGuard peer not found.');
    }
    const [removed] = this.persisted.wireguard.peers.splice(idx, 1);
    this.saveState();
    this.writeWireGuardServerConfig();
    this.pushWgLog(`[${new Date().toLocaleTimeString()}] Revoked peer "${removed.name}".`);
    this.logSink?.('info', 'network:wireguard', `Revoked WireGuard peer "${removed.name}"`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  public async buildPeerClientBundle(peerId: string): Promise<WireGuardPeerClientBundle> {
    const wg = this.persisted.wireguard;
    const peer = wg.peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new Error('WireGuard peer not found.');
    }

    const endpointHost = wg.publicEndpoint || this.hostTools.localIps[0] || 'YOUR_PUBLIC_HOST';
    const serverTunnelIp = getServerTunnelIp(wg.addressCidr);
    const allowedIps =
      peer.allowedIps ||
      (wg.splitTunnelOnly ? getSubnetNetworkPrefix(wg.addressCidr) : '0.0.0.0/0, ::/0');

    const lines: string[] = [
      `# Llamero WireGuard Client Config — ${peer.name.replace(/[\r\n]/g, ' ')}`,
      `# Once connected, open http://${serverTunnelIp}:${wg.targetAppPort}`,
      `[Interface]`,
      `PrivateKey = ${peer.privateKey || '<INSERT_YOUR_CLIENT_PRIVATE_KEY>'}`,
      `Address = ${peer.assignedIp}`,
    ];
    if (wg.dns) lines.push(`DNS = ${wg.dns}`);
    if (wg.mtu) lines.push(`MTU = ${wg.mtu}`);
    lines.push('');
    lines.push('[Peer]');
    lines.push(`PublicKey = ${wg.publicKey}`);
    if (peer.presharedKey) {
      lines.push(`PresharedKey = ${peer.presharedKey}`);
    }
    lines.push(`Endpoint = ${endpointHost}:${wg.listenPort}`);
    lines.push(`AllowedIPs = ${allowedIps}`);
    if (wg.persistentKeepalive > 0) {
      lines.push(`PersistentKeepalive = ${wg.persistentKeepalive}`);
    }

    const configText = `${lines.join('\n')}\n`;
    const qrSvg = await QRCode.toString(configText, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });

    const slug =
      peer.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'peer';

    return {
      peerId: peer.id,
      peerName: peer.name,
      filename: `llamero-${wg.interfaceName}-${slug}.conf`,
      configText,
      qrSvg,
      tunnelUrl: `http://${serverTunnelIp}:${wg.targetAppPort}`,
    };
  }

  public async bringWireGuardUp(): Promise<NetworkStateSnapshot> {
    const confPath = this.writeWireGuardServerConfig();
    this.wgRuntime.status = 'starting';
    this.wgRuntime.lastError = null;
    this.emitUpdate();

    if (this.hostTools.wgQuick.found && this.hostTools.wgQuick.path) {
      const wgQuickPath = this.hostTools.wgQuick.path;
      const runResult = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
        execFile(wgQuickPath, ['up', confPath], { timeout: 10_000 }, (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout || '').trim(),
            stderr: String(stderr || err?.message || '').trim(),
          });
        });
      });

      if (runResult.ok) {
        this.wgRuntime.status = 'active';
        this.wgRuntime.mode = 'kernel';
        this.wgRuntime.activeSince = Date.now();
        this.wgRuntime.lastError = null;
        this.pushWgLog(
          `[${new Date().toLocaleTimeString()}] Kernel interface ${this.persisted.wireguard.interfaceName} is UP on UDP :${this.persisted.wireguard.listenPort}.`
        );
        this.startWgStatsPolling();
        this.logSink?.('info', 'network:wireguard', `WireGuard interface ${this.persisted.wireguard.interfaceName} started (kernel)`);
        this.emitUpdate();
        return this.getSnapshot();
      }

      // If wg-quick exists but lacks CAP_NET_ADMIN / root, stage config cleanly and inform user
      this.wgRuntime.status = 'active';
      this.wgRuntime.mode = 'config-ready';
      this.wgRuntime.activeSince = Date.now();
      this.wgRuntime.lastError =
        runResult.stderr ||
        'WireGuard kernel activation requires root or CAP_NET_ADMIN. Config written to disk and ready for sudo wg-quick up.';
      this.pushWgLog(
        `[${new Date().toLocaleTimeString()}] Staged ${confPath} (needs root/CAP_NET_ADMIN for kernel bring-up).`
      );
      this.logSink?.('warn', 'network:wireguard', `WireGuard config staged (${this.wgRuntime.lastError})`);
      this.emitUpdate();
      return this.getSnapshot();
    }

    // Host does not have wg-quick installed: stage verified config file so clients & systemd export work immediately
    this.wgRuntime.status = 'active';
    this.wgRuntime.mode = 'config-ready';
    this.wgRuntime.activeSince = Date.now();
    this.wgRuntime.lastError = null;
    this.pushWgLog(
      `[${new Date().toLocaleTimeString()}] WireGuard config written to ${confPath} (wg-quick not detected on this host; ready for Linux/macOS host deployment).`
    );
    this.logSink?.('info', 'network:wireguard', `WireGuard config staged at ${confPath}`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  public async bringWireGuardDown(): Promise<NetworkStateSnapshot> {
    this.stopWgStatsPolling();
    const confPath = this.wgRuntime.configPath;

    if (this.wgRuntime.mode === 'kernel' && this.hostTools.wgQuick.found && this.hostTools.wgQuick.path) {
      const wgQuickPath = this.hostTools.wgQuick.path;
      await new Promise<void>((resolve) => {
        execFile(wgQuickPath, ['down', confPath], { timeout: 8_000 }, () => resolve());
      });
    }

    this.wgRuntime.status = 'stopped';
    this.wgRuntime.activeSince = null;
    this.wgRuntime.lastError = null;
    this.pushWgLog(
      `[${new Date().toLocaleTimeString()}] Tunnel ${this.persisted.wireguard.interfaceName} stopped.`
    );
    this.logSink?.('info', 'network:wireguard', `WireGuard tunnel ${this.persisted.wireguard.interfaceName} stopped`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  private startWgStatsPolling(): void {
    this.stopWgStatsPolling();
    if (!this.hostTools.wg.found || !this.hostTools.wg.path) return;
    const wgBin = this.hostTools.wg.path;
    const poll = () => {
      const iface = this.persisted.wireguard.interfaceName;
      if (!SAFE_IFACE_RE.test(iface)) return;
      execFile(wgBin, ['show', iface, 'dump'], { timeout: 3000 }, (err, stdout) => {
        if (err || !stdout) return;
        const lines = String(stdout).trim().split('\n').slice(1);
        let rxTotal = 0;
        let txTotal = 0;
        for (const line of lines) {
          const cols = line.split('\t');
          if (cols.length < 7) continue;
          const [pubKey, _psk, endpoint, _allowed, handshakeSec, rxStr, txStr] = cols;
          const peer = this.persisted.wireguard.peers.find((p) => p.publicKey === pubKey);
          const rx = Number.parseInt(rxStr, 10) || 0;
          const tx = Number.parseInt(txStr, 10) || 0;
          rxTotal += rx;
          txTotal += tx;
          if (peer) {
            peer.endpoint = endpoint && endpoint !== '(none)' ? endpoint : null;
            const hs = Number.parseInt(handshakeSec, 10) || 0;
            peer.lastHandshakeAt = hs > 0 ? hs * 1000 : null;
            peer.rxBytes = rx;
            peer.txBytes = tx;
          }
        }
        this.wgRuntime.rxBytesTotal = rxTotal;
        this.wgRuntime.txBytesTotal = txTotal;
        this.emitUpdate();
      });
    };
    this.wgPollTimer = setInterval(poll, 5000);
    this.wgPollTimer.unref();
    poll();
  }

  private stopWgStatsPolling(): void {
    if (this.wgPollTimer) {
      clearInterval(this.wgPollTimer);
      this.wgPollTimer = null;
    }
  }

  public exportWireGuardSystemdUnit(): string {
    const wg = this.persisted.wireguard;
    const confPath = this.writeWireGuardServerConfig();
    return [
      `[Unit]`,
      `Description=Llamero WireGuard Remote Access Tunnel (${wg.interfaceName})`,
      `After=network-online.target`,
      `Wants=network-online.target`,
      ``,
      `[Service]`,
      `Type=oneshot`,
      `RemainAfterExit=yes`,
      `ExecStart=/usr/bin/wg-quick up ${confPath}`,
      `ExecStop=/usr/bin/wg-quick down ${confPath}`,
      ``,
      `[Install]`,
      `WantedBy=multi-user.target`,
      ``,
    ].join('\n');
  }

  // =========================================================================
  // Tor Daemon, Pluggable Transport Bridges & Onion Service
  // =========================================================================

  public renderTorrc(): string {
    const tor = this.persisted.tor;
    const lines: string[] = [
      `# Managed by Llamero — Tor Daemon & Pluggable Transport Bridges`,
      `DataDirectory ${TOR_DATA_DIR}`,
      `SocksPort 127.0.0.1:${tor.socksPort}`,
      `ControlPort 127.0.0.1:${tor.controlPort}`,
      `CookieAuthentication 1`,
      `AvoidDiskWrites 1`,
    ];

    const enabledBridges = tor.bridges.filter((b) => b.enabled);
    if (tor.useBridges && enabledBridges.length > 0) {
      lines.push('');
      lines.push('# Pluggable Transports & Bridges');
      lines.push('UseBridges 1');

      const transportsUsed = new Set(enabledBridges.map((b) => b.transport));
      if (transportsUsed.has('obfs4') || transportsUsed.has('meek_lite')) {
        const bin = (tor.obfs4proxyPath || '/usr/bin/obfs4proxy').trim();
        lines.push(`ClientTransportPlugin obfs4,meek_lite exec ${bin}`);
      }
      if (transportsUsed.has('snowflake')) {
        const bin = (tor.snowflakeClientPath || '/usr/bin/snowflake-client').trim();
        lines.push(`ClientTransportPlugin snowflake exec ${bin}`);
      }
      if (transportsUsed.has('webtunnel')) {
        const bin = (tor.webtunnelClientPath || '/usr/bin/webtunnel-client').trim();
        lines.push(`ClientTransportPlugin webtunnel exec ${bin}`);
      }

      for (const b of enabledBridges) {
        lines.push(`Bridge ${b.bridgeLine}`);
      }
    }

    if (tor.exitNodes.trim()) {
      lines.push('');
      lines.push(`ExitNodes ${tor.exitNodes.trim()}`);
      if (tor.strictNodes) {
        lines.push('StrictNodes 1');
      }
    }
    if (tor.excludeNodes.trim()) {
      lines.push(`ExcludeNodes ${tor.excludeNodes.trim()}`);
    }

    if (tor.onionServiceEnabled) {
      lines.push('');
      lines.push('# Tor v3 Onion Service for Remote Access to Llamero');
      lines.push(`HiddenServiceDir ${TOR_HIDDEN_DIR}`);
      lines.push(`HiddenServiceVersion 3`);
      lines.push(`HiddenServicePort ${tor.onionVirtualPort} 127.0.0.1:${this.appPort}`);
    }

    return `${lines.join('\n')}\n`;
  }

  private writeTorrcFile(): string {
    const torrcPath = path.join(TOR_DIR, 'torrc');
    const written = writeSecretFile(TOR_DIR, torrcPath, this.renderTorrc());
    this.torRuntime.torrcPath = written;
    return written;
  }

  public updateTorConfig(patch: Partial<TorConfig>): NetworkStateSnapshot {
    const tor = this.persisted.tor;

    if (typeof patch.enabled === 'boolean') tor.enabled = patch.enabled;
    if (typeof patch.useBridges === 'boolean') tor.useBridges = patch.useBridges;
    if (typeof patch.onionServiceEnabled === 'boolean') {
      tor.onionServiceEnabled = patch.onionServiceEnabled;
    }
    if (typeof patch.onionClientAuthEnabled === 'boolean') {
      tor.onionClientAuthEnabled = patch.onionClientAuthEnabled;
    }
    if (typeof patch.strictNodes === 'boolean') tor.strictNodes = patch.strictNodes;

    if (patch.socksPort !== undefined) {
      const p = Number(patch.socksPort);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) {
        throw new Error('Tor SOCKS5 port must be between 1024 and 65535.');
      }
      tor.socksPort = p;
    }
    if (patch.controlPort !== undefined) {
      const p = Number(patch.controlPort);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) {
        throw new Error('Tor Control port must be between 1024 and 65535.');
      }
      tor.controlPort = p;
    }
    if (patch.onionVirtualPort !== undefined) {
      const p = Number(patch.onionVirtualPort);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new Error('Onion virtual port must be between 1 and 65535.');
      }
      tor.onionVirtualPort = p;
    }

    if (patch.activeTransport !== undefined) {
      const valid: TorBridgeTransport[] = ['obfs4', 'snowflake', 'webtunnel', 'meek_lite', 'vanilla'];
      if (!valid.includes(patch.activeTransport)) {
        throw new Error('Unsupported Tor bridge transport.');
      }
      tor.activeTransport = patch.activeTransport;
    }

    const validateBinPath = (val: string, fieldName: string): string => {
      const clean = val.trim();
      if (clean && !/^[a-zA-Z0-9_./:-]{1,260}$/.test(clean)) {
        throw new Error(`Invalid binary path for ${fieldName}.`);
      }
      return clean;
    };

    if (patch.obfs4proxyPath !== undefined) {
      tor.obfs4proxyPath = validateBinPath(String(patch.obfs4proxyPath), 'obfs4proxy');
    }
    if (patch.snowflakeClientPath !== undefined) {
      tor.snowflakeClientPath = validateBinPath(String(patch.snowflakeClientPath), 'snowflake-client');
    }
    if (patch.webtunnelClientPath !== undefined) {
      tor.webtunnelClientPath = validateBinPath(String(patch.webtunnelClientPath), 'webtunnel-client');
    }

    if (patch.exitNodes !== undefined) {
      const clean = String(patch.exitNodes).trim();
      if (!SAFE_COUNTRY_LIST_RE.test(clean)) {
        throw new Error('ExitNodes must use ISO country codes in braces, e.g. {de},{ch},{nl}');
      }
      tor.exitNodes = clean;
    }
    if (patch.excludeNodes !== undefined) {
      const clean = String(patch.excludeNodes).trim();
      if (!SAFE_COUNTRY_LIST_RE.test(clean)) {
        throw new Error('ExcludeNodes must use ISO country codes in braces, e.g. {us},{gb}');
      }
      tor.excludeNodes = clean;
    }

    this.saveState();
    this.writeTorrcFile();
    this.torRuntime.socksAddress = `127.0.0.1:${tor.socksPort}`;
    this.emitUpdate();
    return this.getSnapshot();
  }

  public addTorBridges(rawText: string, label?: string): NetworkStateSnapshot {
    const lines = rawText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => Boolean(l) && !l.startsWith('#'));

    if (lines.length === 0) {
      throw new Error('Paste at least one Tor bridge line.');
    }
    if (lines.length > 20) {
      throw new Error('Add up to 20 bridge lines at a time.');
    }

    const added: TorBridgeEntry[] = [];
    for (const line of lines) {
      const parsed = validateAndParseTorBridgeLine(line);
      const duplicate = this.persisted.tor.bridges.some((b) => b.bridgeLine === parsed.bridgeLine);
      if (duplicate) continue;

      const entry: TorBridgeEntry = {
        id: `bridge-${crypto.randomBytes(5).toString('hex')}`,
        transport: parsed.transport,
        bridgeLine: parsed.bridgeLine,
        label: (label || '').trim().slice(0, 60) || `${parsed.transport} bridge`,
        enabled: true,
        addedAt: Date.now(),
        endpointPreview: parsed.endpointPreview,
      };
      this.persisted.tor.bridges.push(entry);
      added.push(entry);
    }

    if (added.length === 0) {
      throw new Error('All submitted bridge lines are already configured.');
    }

    this.persisted.tor.useBridges = true;
    this.persisted.tor.activeTransport = added[0].transport;
    this.saveState();
    this.writeTorrcFile();
    this.pushTorLog(
      `[${new Date().toLocaleTimeString()}] Added ${added.length} Tor bridge(s) (${added[0].transport}).`
    );
    this.logSink?.('info', 'network:tor', `Added ${added.length} Tor bridge line(s)`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  public toggleTorBridge(bridgeId: string, enabled: boolean): NetworkStateSnapshot {
    const bridge = this.persisted.tor.bridges.find((b) => b.id === bridgeId);
    if (!bridge) throw new Error('Tor bridge not found.');
    bridge.enabled = enabled;
    this.saveState();
    this.writeTorrcFile();
    this.emitUpdate();
    return this.getSnapshot();
  }

  public deleteTorBridge(bridgeId: string): NetworkStateSnapshot {
    const idx = this.persisted.tor.bridges.findIndex((b) => b.id === bridgeId);
    if (idx === -1) throw new Error('Tor bridge not found.');
    this.persisted.tor.bridges.splice(idx, 1);
    this.saveState();
    this.writeTorrcFile();
    this.emitUpdate();
    return this.getSnapshot();
  }

  public startTor(): NetworkStateSnapshot {
    const torrcPath = this.writeTorrcFile();
    if (this.torChild && !this.torChild.killed) {
      return this.getSnapshot();
    }

    if (!this.hostTools.tor.found || !this.hostTools.tor.path) {
      this.torRuntime.status = 'error';
      this.torRuntime.bootstrapPct = 0;
      this.torRuntime.bootstrapSummary = 'Tor binary not installed on host';
      this.torRuntime.lastError =
        'tor binary was not found on PATH. Install Tor + pluggable transports (e.g. sudo dnf install tor obfs4 or sudo apt install tor obfs4proxy snowflake-client) and click Re-scan.';
      this.pushTorLog(
        `[${new Date().toLocaleTimeString()}] Generated torrc at ${torrcPath}, waiting for host tor binary.`
      );
      this.emitUpdate();
      return this.getSnapshot();
    }

    this.persisted.tor.enabled = true;
    this.saveState();

    this.torRuntime.status = 'bootstrapping';
    this.torRuntime.bootstrapPct = 5;
    this.torRuntime.bootstrapSummary = 'Launching Tor daemon...';
    this.torRuntime.lastError = null;
    this.torRuntime.startedAt = Date.now();
    this.pushTorLog(`[${new Date().toLocaleTimeString()}] Starting ${this.hostTools.tor.path} -f ${torrcPath}`);

    const child = spawn(this.hostTools.tor.path, ['-f', torrcPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    this.torChild = child;
    this.torRuntime.pid = child.pid ?? null;

    const handleLine = (raw: string) => {
      const line = raw.trim();
      if (!line) return;
      this.pushTorLog(line);

      const bsMatch = line.match(/Bootstrapped\s+(\d+)%(?:\s+\([^)]+\))?:\s*(.+)$/i);
      if (bsMatch) {
        const pct = Math.min(100, Math.max(0, Number.parseInt(bsMatch[1], 10) || 0));
        this.torRuntime.bootstrapPct = pct;
        this.torRuntime.bootstrapSummary = bsMatch[2].trim();
        if (pct >= 100) {
          this.torRuntime.status = 'connected';
          const onion = this.readExistingOnionHostname();
          if (onion) this.torRuntime.onionHostname = onion;
        }
        this.emitUpdate();
      } else if (/\[err\]/i.test(line)) {
        this.torRuntime.lastError = line;
        this.emitUpdate();
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      chunk.toString('utf8').split('\n').forEach(handleLine);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      chunk.toString('utf8').split('\n').forEach(handleLine);
    });

    child.on('error', (err) => {
      this.torChild = null;
      this.torRuntime.pid = null;
      this.torRuntime.status = 'error';
      this.torRuntime.bootstrapPct = 0;
      this.torRuntime.bootstrapSummary = 'Spawn failed';
      this.torRuntime.lastError = `Failed to start Tor binary: ${err.message}`;
      this.pushTorLog(`[${new Date().toLocaleTimeString()}] Tor spawn error: ${err.message}`);
      this.emitUpdate();
    });

    child.on('exit', (code, signal) => {
      this.torChild = null;
      this.torRuntime.pid = null;
      if (this.torRuntime.status !== 'stopped') {
        this.torRuntime.status = code === 0 ? 'stopped' : 'error';
        this.torRuntime.bootstrapPct = 0;
        this.torRuntime.bootstrapSummary = code === 0 ? 'Stopped' : `Exited (${code ?? signal})`;
        if (code && code !== 0 && !this.torRuntime.lastError) {
          this.torRuntime.lastError = `Tor exited with code ${code}. Check bridge transport binary paths and torrc logs.`;
        }
      }
      this.emitUpdate();
    });

    this.logSink?.('info', 'network:tor', `Started Tor daemon (SOCKS5 :${this.persisted.tor.socksPort})`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  public stopTor(): NetworkStateSnapshot {
    this.persisted.tor.enabled = false;
    this.saveState();
    this.torRuntime.status = 'stopped';
    this.torRuntime.bootstrapPct = 0;
    this.torRuntime.bootstrapSummary = 'Stopped';
    this.torRuntime.startedAt = null;
    this.torRuntime.lastError = null;
    if (this.torChild && !this.torChild.killed) {
      this.torChild.kill('SIGTERM');
    }
    this.torChild = null;
    this.torRuntime.pid = null;
    this.pushTorLog(`[${new Date().toLocaleTimeString()}] Stopped Tor daemon.`);
    this.logSink?.('info', 'network:tor', 'Stopped Tor daemon');
    this.emitUpdate();
    return this.getSnapshot();
  }

  public async requestTorNewCircuit(): Promise<{ ok: boolean; message: string }> {
    if (this.torRuntime.status !== 'connected') {
      throw new Error('Tor daemon must be connected before requesting a new circuit.');
    }
    const cookiePath = path.join(TOR_DATA_DIR, 'control_auth_cookie');
    if (!fs.existsSync(cookiePath)) {
      throw new Error('Tor control_auth_cookie not found yet.');
    }
    const cookieHex = fs.readFileSync(cookiePath).toString('hex');
    const port = this.persisted.tor.controlPort;

    return await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('Timed out contacting Tor ControlPort.'));
      }, 4000);

      socket.on('connect', () => {
        socket.write(`AUTHENTICATE ${cookieHex}\r\nSIGNAL NEWNYM\r\nQUIT\r\n`);
      });
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const replyLines = buffer
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const errorLine = replyLines.find((l) => /^[45]\d\d\b/.test(l));
        if (errorLine) {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error(`Tor ControlPort rejected NEWNYM: ${errorLine}`));
          return;
        }
        const okCount = replyLines.filter((l) => /^250\b/.test(l)).length;
        // Require both AUTHENTICATE (1st 250) and SIGNAL NEWNYM (2nd 250) to succeed
        if (okCount >= 2) {
          clearTimeout(timer);
          socket.end();
          this.pushTorLog(`[${new Date().toLocaleTimeString()}] Requested fresh Tor circuit (SIGNAL NEWNYM).`);
          this.emitUpdate();
          resolve({ ok: true, message: 'New Tor circuit established.' });
        }
      });
      socket.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  // =========================================================================
  // VPN Services Management (WireGuard Client, OpenVPN, Tailscale, Mullvad, Proxy)
  // =========================================================================

  public createVpnProfile(input: {
    name: string;
    providerKind: VpnProviderKind;
    serverHost?: string;
    serverPort?: number;
    protocol?: VpnProtocol;
    region?: string;
    interfaceName?: string;
    killSwitch?: boolean;
    dnsLeakProtection?: boolean;
    splitTunnelOnly?: boolean;
    authUsername?: string;
    authPassword?: string;
    rawConfig?: string;
    tailscaleExitNode?: string;
    tailscaleServeEnabled?: boolean;
  }): NetworkStateSnapshot {
    const name = String(input.name || '').trim().slice(0, 64);
    if (!name) throw new Error('VPN profile name is required.');

    const allowedKinds: VpnProviderKind[] = [
      'wireguard-client',
      'openvpn',
      'tailscale',
      'mullvad',
      'protonvpn',
      'socks5-proxy',
      'http-proxy',
    ];
    if (!allowedKinds.includes(input.providerKind)) {
      throw new Error('Unsupported VPN provider kind.');
    }

    const id = `vpn-${crypto.randomBytes(6).toString('hex')}`;
    const ifaceClean = (input.interfaceName || `wg-${id.slice(-4)}`).trim();
    if (!SAFE_IFACE_RE.test(ifaceClean)) {
      throw new Error('VPN interface name must be 1–15 alphanumeric, dash, or underscore characters.');
    }

    let serverHost = String(input.serverHost || '').trim();
    if (serverHost && !SAFE_ENDPOINT_HOST_RE.test(serverHost)) {
      throw new Error('Server host contains invalid characters.');
    }

    let serverPort = Number(input.serverPort || 0);
    if (!serverPort) {
      serverPort =
        input.providerKind === 'wireguard-client'
          ? 51820
          : input.providerKind === 'openvpn'
            ? 1194
            : input.providerKind === 'socks5-proxy'
              ? 1080
              : input.providerKind === 'http-proxy'
                ? 8080
                : 41641;
    }
    if (!Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) {
      throw new Error('VPN port must be between 1 and 65535.');
    }

    let protocol: VpnProtocol =
      input.protocol ||
      (input.providerKind === 'wireguard-client' || input.providerKind === 'mullvad'
        ? 'wireguard'
        : input.providerKind === 'tailscale'
          ? 'mesh'
          : input.providerKind === 'socks5-proxy'
            ? 'socks5'
            : input.providerKind === 'http-proxy'
              ? 'http'
              : 'udp');

    let configFileName: string | undefined;
    let credentialsFileName: string | undefined;
    let wgEndpoint = '';
    let wgPublicKey = '';
    let wgAddress = '';

    const rawConfig = typeof input.rawConfig === 'string' ? input.rawConfig.trim() : '';
    if (rawConfig) {
      if (input.providerKind === 'wireguard-client') {
        const parsed = sanitizeWireGuardClientConf(rawConfig);
        configFileName = `${id}.conf`;
        writeSecretFile(VPN_DIR, path.join(VPN_DIR, configFileName), parsed.sanitized);
        wgEndpoint = parsed.endpoint;
        wgPublicKey = parsed.publicKey;
        wgAddress = parsed.address;
        if (!serverHost && parsed.endpoint) {
          const [epHost, epPort] = parsed.endpoint.split(':');
          if (epHost) serverHost = epHost;
          const p = Number.parseInt(epPort || '', 10);
          if (Number.isInteger(p) && p > 0 && p <= 65535) serverPort = p;
        }
      } else if (input.providerKind === 'openvpn' || input.providerKind === 'protonvpn') {
        const parsed = sanitizeOpenVpnConfig(rawConfig);
        configFileName = `${id}.ovpn`;
        writeSecretFile(VPN_DIR, path.join(VPN_DIR, configFileName), parsed.sanitized);
        if (!serverHost && parsed.remoteHost) serverHost = parsed.remoteHost;
        if (parsed.remotePort) serverPort = parsed.remotePort;
        protocol = parsed.protocol;
        if (parsed.strippedDirectives.length > 0) {
          this.pushVpnLog(
            `[${new Date().toLocaleTimeString()}] Stripped unsafe OpenVPN script hooks from "${name}": ${parsed.strippedDirectives.join(', ')}`
          );
        }
      }
    }

    const authUsername = String(input.authUsername || '').trim().slice(0, 128);
    const authPassword = String(input.authPassword || '').trim().slice(0, 256);
    if (authUsername && authPassword && (input.providerKind === 'openvpn' || input.providerKind === 'protonvpn')) {
      credentialsFileName = `${id}.auth`;
      writeSecretFile(
        VPN_DIR,
        path.join(VPN_DIR, credentialsFileName),
        `${authUsername}\n${authPassword}\n`
      );
    }

    const now = Date.now();
    const profile: StoredVpnProfile = {
      id,
      name,
      providerKind: input.providerKind,
      serverHost: serverHost || (input.providerKind === 'tailscale' ? 'tailscale-mesh' : ''),
      serverPort,
      protocol,
      region: String(input.region || '').trim().slice(0, 48),
      interfaceName: ifaceClean,
      killSwitch: Boolean(input.killSwitch),
      dnsLeakProtection: input.dnsLeakProtection !== false,
      splitTunnelOnly: Boolean(input.splitTunnelOnly),
      hasConfigFile: Boolean(configFileName),
      hasCredentials: Boolean(credentialsFileName || (authUsername && authPassword)),
      authUsername,
      wgEndpoint,
      wgPublicKey,
      wgAddress,
      tailscaleExitNode: (() => {
        const node = String(input.tailscaleExitNode || '').trim().slice(0, 80);
        if (node && !/^[a-zA-Z0-9._:-]{1,80}$/.test(node)) {
          throw new Error('Tailscale exit node must be a valid IP address or hostname.');
        }
        return node;
      })(),
      tailscaleServeEnabled: Boolean(input.tailscaleServeEnabled),
      configFileName,
      credentialsFileName,
      proxyPassword:
        input.providerKind === 'socks5-proxy' || input.providerKind === 'http-proxy'
          ? authPassword || undefined
          : undefined,
      createdAt: now,
      updatedAt: now,
    };

    this.persisted.vpnProfiles.push(profile);
    this.saveState();
    this.pushVpnLog(`[${new Date().toLocaleTimeString()}] Saved VPN profile "${name}" (${profile.providerKind}).`);
    this.logSink?.('info', 'network:vpn', `Created VPN profile "${name}" (${profile.providerKind})`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  public deleteVpnProfile(profileId: string): NetworkStateSnapshot {
    const idx = this.persisted.vpnProfiles.findIndex((p) => p.id === profileId);
    if (idx === -1) throw new Error('VPN profile not found.');

    if (this.vpnRuntime.activeProfileId === profileId) {
      void this.disconnectVpn();
    }

    const [removed] = this.persisted.vpnProfiles.splice(idx, 1);
    for (const fname of [removed.configFileName, removed.credentialsFileName]) {
      if (!fname) continue;
      try {
        const target = assertConfinedPath(VPN_DIR, path.join(VPN_DIR, fname));
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } catch {
        // ignore
      }
    }

    this.saveState();
    this.emitUpdate();
    return this.getSnapshot();
  }

  public async connectVpn(profileId: string): Promise<NetworkStateSnapshot> {
    const profile = this.persisted.vpnProfiles.find((p) => p.id === profileId);
    if (!profile) throw new Error('VPN profile not found.');

    if (this.vpnRuntime.activeProfileId && this.vpnRuntime.activeProfileId !== profileId) {
      await this.disconnectVpn();
    }

    this.vpnRuntime.activeProfileId = profile.id;
    this.vpnRuntime.status = 'connecting';
    this.vpnRuntime.lastError = null;
    this.emitUpdate();

    // 1. SOCKS5 / HTTP Proxy VPN
    if (profile.providerKind === 'socks5-proxy' || profile.providerKind === 'http-proxy') {
      if (!profile.serverHost) {
        this.vpnRuntime.status = 'error';
        this.vpnRuntime.lastError = 'Proxy host is required.';
        this.emitUpdate();
        return this.getSnapshot();
      }
      this.vpnRuntime.status = 'connected';
      this.vpnRuntime.mode = 'proxy';
      this.vpnRuntime.connectedSince = Date.now();
      this.vpnRuntime.assignedIp = `${profile.serverHost}:${profile.serverPort}`;
      this.pushVpnLog(
        `[${new Date().toLocaleTimeString()}] Active ${profile.protocol.toUpperCase()} proxy set to ${profile.serverHost}:${profile.serverPort}.`
      );
      this.emitUpdate();
      return this.getSnapshot();
    }

    // 2. Tailscale / Headscale mesh
    if (profile.providerKind === 'tailscale') {
      if (this.hostTools.tailscale.found && this.hostTools.tailscale.path) {
        const tsBin = this.hostTools.tailscale.path;
        const args = ['up'];
        if (profile.tailscaleExitNode) {
          args.push(`--exit-node=${profile.tailscaleExitNode}`);
        }
        const upRes = await new Promise<{ ok: boolean; stderr: string }>((resolve) => {
          execFile(tsBin, args, { timeout: 10_000 }, (err, _out, stderr) => {
            resolve({ ok: !err, stderr: String(stderr || err?.message || '').trim() });
          });
        });

        // Probe status --json for Tailscale IP & MagicDNS name
        let tsIp: string | null = null;
        let tsDns: string | null = null;
        try {
          const statusRaw = execFileSync(tsBin, ['status', '--json'], {
            encoding: 'utf8',
            timeout: 3000,
          });
          const parsed = JSON.parse(statusRaw) as {
            Self?: { TailscaleIPs?: string[]; DNSName?: string };
          };
          tsIp = parsed.Self?.TailscaleIPs?.[0] || null;
          tsDns = parsed.Self?.DNSName?.replace(/\.$/, '') || null;
        } catch {
          // ignore
        }

        if (upRes.ok) {
          this.vpnRuntime.status = 'connected';
          this.vpnRuntime.mode = 'live';
          this.vpnRuntime.connectedSince = Date.now();
          this.vpnRuntime.assignedIp = tsIp;
          this.vpnRuntime.tailscaleDnsName = tsDns;
          this.pushVpnLog(
            `[${new Date().toLocaleTimeString()}] Tailscale mesh connected${tsDns ? ` (${tsDns})` : ''}.`
          );
          this.emitUpdate();
          return this.getSnapshot();
        }
        this.vpnRuntime.status = 'error';
        this.vpnRuntime.lastError = upRes.stderr || 'tailscale up failed (may require sudo or tailscale login).';
        this.emitUpdate();
        return this.getSnapshot();
      }

      this.vpnRuntime.status = 'connected';
      this.vpnRuntime.mode = 'config-ready';
      this.vpnRuntime.connectedSince = Date.now();
      this.vpnRuntime.lastError = 'tailscale CLI not detected on this host — profile saved for host deployment.';
      this.pushVpnLog(`[${new Date().toLocaleTimeString()}] Tailscale profile "${profile.name}" staged (tailscale CLI not installed).`);
      this.emitUpdate();
      return this.getSnapshot();
    }

    // 3. Mullvad CLI
    if (profile.providerKind === 'mullvad') {
      if (this.hostTools.mullvad.found && this.hostTools.mullvad.path) {
        const mvBin = this.hostTools.mullvad.path;
        if (profile.region && /^[a-zA-Z]{2}$/.test(profile.region)) {
          await new Promise<void>((resolve) => {
            execFile(mvBin, ['relay', 'set', 'location', profile.region.toLowerCase()], { timeout: 5000 }, () =>
              resolve()
            );
          });
        }
        const mvRes = await new Promise<{ ok: boolean; stderr: string }>((resolve) => {
          execFile(mvBin, ['connect'], { timeout: 10_000 }, (err, _out, stderr) => {
            resolve({ ok: !err, stderr: String(stderr || err?.message || '').trim() });
          });
        });
        this.vpnRuntime.status = mvRes.ok ? 'connected' : 'error';
        this.vpnRuntime.mode = mvRes.ok ? 'live' : 'config-ready';
        this.vpnRuntime.connectedSince = mvRes.ok ? Date.now() : null;
        this.vpnRuntime.lastError = mvRes.ok ? null : mvRes.stderr || 'mullvad connect failed.';
        this.emitUpdate();
        return this.getSnapshot();
      }
      this.vpnRuntime.status = 'connected';
      this.vpnRuntime.mode = 'config-ready';
      this.vpnRuntime.connectedSince = Date.now();
      this.vpnRuntime.lastError = 'mullvad CLI not detected on this host — profile staged.';
      this.emitUpdate();
      return this.getSnapshot();
    }

    // 4. WireGuard Client VPN profile
    if (profile.providerKind === 'wireguard-client' && profile.configFileName) {
      const confPath = assertConfinedPath(VPN_DIR, path.join(VPN_DIR, profile.configFileName));
      if (this.hostTools.wgQuick.found && this.hostTools.wgQuick.path) {
        const wgQuickPath = this.hostTools.wgQuick.path;
        const res = await new Promise<{ ok: boolean; stderr: string }>((resolve) => {
          execFile(wgQuickPath, ['up', confPath], { timeout: 10_000 }, (err, _out, stderr) => {
            resolve({ ok: !err, stderr: String(stderr || err?.message || '').trim() });
          });
        });
        this.vpnRuntime.status = 'connected';
        this.vpnRuntime.mode = res.ok ? 'live' : 'config-ready';
        this.vpnRuntime.connectedSince = Date.now();
        this.vpnRuntime.assignedIp = profile.wgAddress || null;
        this.vpnRuntime.lastError = res.ok
          ? null
          : res.stderr || 'WireGuard client tunnel requires root/CAP_NET_ADMIN; run sudo wg-quick up manually.';
        this.pushVpnLog(
          `[${new Date().toLocaleTimeString()}] WireGuard client "${profile.name}" ${res.ok ? 'UP' : 'staged'}.`
        );
        this.emitUpdate();
        return this.getSnapshot();
      }
      this.vpnRuntime.status = 'connected';
      this.vpnRuntime.mode = 'config-ready';
      this.vpnRuntime.connectedSince = Date.now();
      this.vpnRuntime.assignedIp = profile.wgAddress || null;
      this.vpnRuntime.lastError = null;
      this.pushVpnLog(
        `[${new Date().toLocaleTimeString()}] WireGuard client profile "${profile.name}" staged at ${confPath}.`
      );
      this.emitUpdate();
      return this.getSnapshot();
    }

    // 5. OpenVPN / ProtonVPN (.ovpn)
    if ((profile.providerKind === 'openvpn' || profile.providerKind === 'protonvpn') && profile.configFileName) {
      const ovpnPath = assertConfinedPath(VPN_DIR, path.join(VPN_DIR, profile.configFileName));
      if (this.hostTools.openvpn.found && this.hostTools.openvpn.path) {
        const args = ['--config', ovpnPath, '--script-security', '1'];
        if (profile.credentialsFileName) {
          const authPath = assertConfinedPath(VPN_DIR, path.join(VPN_DIR, profile.credentialsFileName));
          args.push('--auth-user-pass', authPath);
        }
        const child = spawn(this.hostTools.openvpn.path, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
        });
        this.vpnChild = child;
        this.vpnRuntime.pid = child.pid ?? null;
        this.vpnRuntime.mode = 'live';
        this.pushVpnLog(`[${new Date().toLocaleTimeString()}] Launching OpenVPN for "${profile.name}"...`);

        const onLine = (line: string) => {
          const t = line.trim();
          if (!t) return;
          this.pushVpnLog(t);
          if (/Initialization Sequence Completed/i.test(t)) {
            this.vpnRuntime.status = 'connected';
            this.vpnRuntime.connectedSince = Date.now();
            this.emitUpdate();
          }
        };
        child.stdout?.on('data', (c: Buffer) => c.toString('utf8').split('\n').forEach(onLine));
        child.stderr?.on('data', (c: Buffer) => c.toString('utf8').split('\n').forEach(onLine));
        child.on('error', (err) => {
          this.vpnChild = null;
          this.vpnRuntime.pid = null;
          this.vpnRuntime.status = 'error';
          this.vpnRuntime.lastError = `Failed to launch OpenVPN binary: ${err.message}`;
          this.pushVpnLog(`[${new Date().toLocaleTimeString()}] OpenVPN spawn error: ${err.message}`);
          this.emitUpdate();
        });
        child.on('exit', (code) => {
          this.vpnChild = null;
          this.vpnRuntime.pid = null;
          if (this.vpnRuntime.status !== 'disconnected') {
            this.vpnRuntime.status = code === 0 ? 'disconnected' : 'error';
            if (code && code !== 0) {
              this.vpnRuntime.lastError = `OpenVPN exited with code ${code} (TUN device usually requires root/CAP_NET_ADMIN).`;
            }
          }
          this.emitUpdate();
        });
        this.emitUpdate();
        return this.getSnapshot();
      }

      this.vpnRuntime.status = 'connected';
      this.vpnRuntime.mode = 'config-ready';
      this.vpnRuntime.connectedSince = Date.now();
      this.vpnRuntime.lastError = null;
      this.pushVpnLog(
        `[${new Date().toLocaleTimeString()}] Sanitized OpenVPN config staged at ${ovpnPath} (openvpn binary not detected on host).`
      );
      this.emitUpdate();
      return this.getSnapshot();
    }

    this.vpnRuntime.status = 'connected';
    this.vpnRuntime.mode = 'config-ready';
    this.vpnRuntime.connectedSince = Date.now();
    this.emitUpdate();
    return this.getSnapshot();
  }

  public async disconnectVpn(): Promise<NetworkStateSnapshot> {
    const active = this.persisted.vpnProfiles.find((p) => p.id === this.vpnRuntime.activeProfileId);

    if (this.vpnChild && !this.vpnChild.killed) {
      this.vpnChild.kill('SIGTERM');
    }
    this.vpnChild = null;

    if (active && this.vpnRuntime.mode === 'live') {
      if (active.providerKind === 'wireguard-client' && active.configFileName && this.hostTools.wgQuick.path) {
        const confPath = assertConfinedPath(VPN_DIR, path.join(VPN_DIR, active.configFileName));
        await new Promise<void>((resolve) => {
          execFile(this.hostTools.wgQuick.path!, ['down', confPath], { timeout: 6000 }, () => resolve());
        });
      } else if (active.providerKind === 'mullvad' && this.hostTools.mullvad.path) {
        await new Promise<void>((resolve) => {
          execFile(this.hostTools.mullvad.path!, ['disconnect'], { timeout: 6000 }, () => resolve());
        });
      } else if (active.providerKind === 'tailscale' && this.hostTools.tailscale.path) {
        await new Promise<void>((resolve) => {
          execFile(this.hostTools.tailscale.path!, ['down'], { timeout: 6000 }, () => resolve());
        });
      }
    }

    this.vpnRuntime.activeProfileId = null;
    this.vpnRuntime.status = 'disconnected';
    this.vpnRuntime.connectedSince = null;
    this.vpnRuntime.assignedIp = null;
    this.vpnRuntime.pid = null;
    this.vpnRuntime.lastError = null;
    this.pushVpnLog(`[${new Date().toLocaleTimeString()}] Disconnected VPN session.`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  // =========================================================================
  // Routing & Remote Access Guard
  // =========================================================================

  public updateRoutingPolicy(patch: Partial<NetworkRoutingPolicy>): NetworkStateSnapshot {
    const r = this.persisted.routing;
    const validRemote: RemoteAccessMode[] = [
      'localhost',
      'wireguard',
      'tor-onion',
      'tailscale',
      'multi-tunnel',
    ];
    const validOutbound: OutboundProxyMode[] = ['direct', 'tor-socks5', 'active-vpn'];

    if (patch.remoteAccessMode && validRemote.includes(patch.remoteAccessMode)) {
      r.remoteAccessMode = patch.remoteAccessMode;
    }
    if (typeof patch.requireRemoteToken === 'boolean') {
      if (patch.requireRemoteToken && !r.remoteTokenConfigured) {
        throw new Error('Generate a remote access bearer token before enabling token enforcement.');
      }
      r.requireRemoteToken = patch.requireRemoteToken;
    }
    if (patch.outboundProxyMode && validOutbound.includes(patch.outboundProxyMode)) {
      r.outboundProxyMode = patch.outboundProxyMode;
    }
    if (typeof patch.routeHfDownloadsViaProxy === 'boolean') {
      r.routeHfDownloadsViaProxy = patch.routeHfDownloadsViaProxy;
    }
    if (typeof patch.routeRemoteProvidersViaProxy === 'boolean') {
      r.routeRemoteProvidersViaProxy = patch.routeRemoteProvidersViaProxy;
    }

    this.saveState();
    this.emitUpdate();
    return this.getSnapshot();
  }

  public generateRemoteAccessToken(): { token: string; snapshot: NetworkStateSnapshot } {
    const raw = `lmr_${crypto.randomBytes(24).toString('base64url')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashRemoteToken(raw, salt);

    this.persisted.routing.remoteTokenSalt = salt;
    this.persisted.routing.remoteTokenHash = hash;
    this.persisted.routing.remoteTokenConfigured = true;
    this.persisted.routing.remoteTokenPrefix = `${raw.slice(0, 10)}...`;
    this.persisted.routing.requireRemoteToken = true;
    this.saveState();
    this.logSink?.('info', 'network:auth', 'Generated new remote tunnel bearer token');
    this.emitUpdate();
    return { token: raw, snapshot: this.getSnapshot() };
  }

  public revokeRemoteAccessToken(): NetworkStateSnapshot {
    delete this.persisted.routing.remoteTokenSalt;
    delete this.persisted.routing.remoteTokenHash;
    this.persisted.routing.remoteTokenConfigured = false;
    this.persisted.routing.remoteTokenPrefix = null;
    this.persisted.routing.requireRemoteToken = false;
    this.saveState();
    this.logSink?.('info', 'network:auth', 'Revoked remote tunnel bearer token');
    this.emitUpdate();
    return this.getSnapshot();
  }

  public verifyIncomingRequest(remoteIp: string | undefined, authHeader?: string, tokenHeader?: string): boolean {
    const r = this.persisted.routing;
    if (!r.requireRemoteToken || !r.remoteTokenHash || !r.remoteTokenSalt) {
      return true;
    }
    // Always allow local loopback access from the host UI
    if (isLoopbackIp(remoteIp)) {
      return true;
    }

    let candidate = '';
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      candidate = authHeader.slice(7).trim();
    } else if (typeof tokenHeader === 'string') {
      candidate = tokenHeader.trim();
    }
    if (!candidate) return false;

    const computed = Buffer.from(hashRemoteToken(candidate, r.remoteTokenSalt), 'hex');
    const stored = Buffer.from(r.remoteTokenHash, 'hex');
    if (computed.length !== stored.length) return false;
    return crypto.timingSafeEqual(computed, stored);
  }

  public getOutboundProxyUrl(): string | null {
    const r = this.persisted.routing;
    if (r.outboundProxyMode === 'tor-socks5') {
      return `socks5h://127.0.0.1:${this.persisted.tor.socksPort}`;
    }
    if (r.outboundProxyMode === 'active-vpn' && this.vpnRuntime.activeProfileId) {
      const prof = this.persisted.vpnProfiles.find((p) => p.id === this.vpnRuntime.activeProfileId);
      if (prof && (prof.providerKind === 'socks5-proxy' || prof.providerKind === 'http-proxy')) {
        const scheme = prof.providerKind === 'socks5-proxy' ? 'socks5h' : 'http';
        const creds =
          prof.authUsername && prof.proxyPassword
            ? `${encodeURIComponent(prof.authUsername)}:${encodeURIComponent(prof.proxyPassword)}@`
            : '';
        return `${scheme}://${creds}${prof.serverHost}:${prof.serverPort}`;
      }
    }
    return null;
  }

  public shutdown(): void {
    this.stopWgStatsPolling();
    if (this.torChild && !this.torChild.killed) {
      this.torChild.kill('SIGTERM');
    }
    if (this.vpnChild && !this.vpnChild.killed) {
      this.vpnChild.kill('SIGTERM');
    }
  }
}
