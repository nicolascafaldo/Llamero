export type WireGuardDeviceType = 'laptop' | 'phone' | 'tablet' | 'server';

export interface WireGuardPeer {
  id: string;
  name: string;
  deviceType: WireGuardDeviceType;
  publicKey: string;
  hasPresharedKey: boolean;
  assignedIp: string;
  allowedIps: string;
  enabled: boolean;
  createdAt: number;
  lastHandshakeAt: number | null;
  rxBytes: number;
  txBytes: number;
  endpoint: string | null;
}

export interface WireGuardConfig {
  interfaceName: string;
  listenPort: number;
  addressCidr: string;
  publicEndpoint: string;
  dns: string;
  mtu: number;
  persistentKeepalive: number;
  targetAppPort: number;
  splitTunnelOnly: boolean;
  autoStart: boolean;
  publicKey: string;
  hasPrivateKey: boolean;
  peers: WireGuardPeer[];
}

export type WireGuardStatus = 'stopped' | 'starting' | 'active' | 'error';

export interface WireGuardRuntime {
  status: WireGuardStatus;
  mode: 'kernel' | 'config-ready';
  activeSince: number | null;
  configPath: string;
  lastError: string | null;
  rxBytesTotal: number;
  txBytesTotal: number;
  recentLogs: string[];
}

export interface WireGuardPeerClientBundle {
  peerId: string;
  peerName: string;
  filename: string;
  configText: string;
  qrSvg: string;
  tunnelUrl: string;
}

export type TorBridgeTransport =
  | 'obfs4'
  | 'snowflake'
  | 'webtunnel'
  | 'meek_lite'
  | 'vanilla';

export interface TorBridgeEntry {
  id: string;
  transport: TorBridgeTransport;
  bridgeLine: string;
  label: string;
  enabled: boolean;
  addedAt: number;
  endpointPreview: string;
}

export interface TorConfig {
  enabled: boolean;
  socksPort: number;
  controlPort: number;
  useBridges: boolean;
  activeTransport: TorBridgeTransport;
  bridges: TorBridgeEntry[];
  obfs4proxyPath: string;
  snowflakeClientPath: string;
  webtunnelClientPath: string;
  onionServiceEnabled: boolean;
  onionVirtualPort: number;
  onionClientAuthEnabled: boolean;
  exitNodes: string;
  excludeNodes: string;
  strictNodes: boolean;
}

export type TorStatus = 'stopped' | 'bootstrapping' | 'connected' | 'error';

export interface TorRuntime {
  status: TorStatus;
  bootstrapPct: number;
  bootstrapSummary: string;
  pid: number | null;
  onionHostname: string | null;
  socksAddress: string;
  activeBridgeCount: number;
  startedAt: number | null;
  lastError: string | null;
  torrcPath: string;
  recentLogs: string[];
}

export type VpnProviderKind =
  | 'wireguard-client'
  | 'openvpn'
  | 'tailscale'
  | 'mullvad'
  | 'protonvpn'
  | 'socks5-proxy'
  | 'http-proxy';

export type VpnProtocol = 'wireguard' | 'udp' | 'tcp' | 'mesh' | 'socks5' | 'http';

export interface VpnProfile {
  id: string;
  name: string;
  providerKind: VpnProviderKind;
  serverHost: string;
  serverPort: number;
  protocol: VpnProtocol;
  region: string;
  interfaceName: string;
  killSwitch: boolean;
  dnsLeakProtection: boolean;
  splitTunnelOnly: boolean;
  hasConfigFile: boolean;
  hasCredentials: boolean;
  authUsername: string;
  wgEndpoint: string;
  wgPublicKey: string;
  wgAddress: string;
  tailscaleExitNode: string;
  tailscaleServeEnabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type VpnStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface VpnRuntime {
  activeProfileId: string | null;
  status: VpnStatus;
  mode: 'live' | 'proxy' | 'config-ready';
  connectedSince: number | null;
  assignedIp: string | null;
  tailscaleDnsName: string | null;
  pid: number | null;
  lastError: string | null;
  recentLogs: string[];
}

export type RemoteAccessMode =
  | 'localhost'
  | 'wireguard'
  | 'tor-onion'
  | 'tailscale'
  | 'multi-tunnel';

export type OutboundProxyMode = 'direct' | 'tor-socks5' | 'active-vpn';

export interface NetworkRoutingPolicy {
  remoteAccessMode: RemoteAccessMode;
  requireRemoteToken: boolean;
  remoteTokenConfigured: boolean;
  remoteTokenPrefix: string | null;
  outboundProxyMode: OutboundProxyMode;
  routeHfDownloadsViaProxy: boolean;
  routeRemoteProvidersViaProxy: boolean;
}

export interface HostBinaryStatus {
  found: boolean;
  path: string | null;
  version: string | null;
}

export interface NetworkHostTools {
  wg: HostBinaryStatus;
  wgQuick: HostBinaryStatus;
  tor: HostBinaryStatus;
  obfs4proxy: HostBinaryStatus;
  snowflakeClient: HostBinaryStatus;
  webtunnelClient: HostBinaryStatus;
  openvpn: HostBinaryStatus;
  tailscale: HostBinaryStatus;
  mullvad: HostBinaryStatus;
  localIps: string[];
  isRoot: boolean;
  platform: string;
  checkedAt: number;
}

export interface NetworkStateSnapshot {
  wireguard: {
    config: WireGuardConfig;
    runtime: WireGuardRuntime;
  };
  tor: {
    config: TorConfig;
    runtime: TorRuntime;
  };
  vpn: {
    profiles: VpnProfile[];
    runtime: VpnRuntime;
  };
  routing: NetworkRoutingPolicy;
  hostTools: NetworkHostTools;
  appPort: number;
}
