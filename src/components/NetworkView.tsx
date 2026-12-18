import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  Network,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  RotateCw,
  Server,
  Shield,
  Smartphone,
  Square,
  Tablet,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  NetworkStateSnapshot,
  OutboundProxyMode,
  RemoteAccessMode,
  TorBridgeTransport,
  VpnProviderKind,
  WireGuardDeviceType,
  WireGuardPeerClientBundle,
} from '../../shared/networkTypes';
import { KineticSlashes } from './LlameroMark';
import { PillSwitch } from './ui/PillSwitch';
import { WireGuardPeerModal } from './WireGuardPeerModal';

export type NetworkTabId = 'wireguard' | 'tor' | 'vpn' | 'routing';

interface NetworkViewProps {
  networkState: NetworkStateSnapshot | null;
  onUpdateNetworkState: (next: NetworkStateSnapshot) => void;
  onRefreshNetwork: () => Promise<void>;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

const DEFAULT_SNOWFLAKE_BRIDGE =
  'snowflake 192.0.2.3:80 2B280B23E1107BB62ABFC40DDCC8824814F80A72 fingerprint=2B280B23E1107BB62ABFC40DDCC8824814F80A72 url=https://1098762253.rsc.cdn77.org/ fronts=www.cdn77.com,www.phpmyadmin.net ice=stun:stun.l.google.com:19302,stun:stun.antisip.com:3478,stun:stun.bluesip.net:3478,stun:stun.dus.net:3478 utls-imitate=hellorandomizedalpn';

const VPN_PROVIDER_META: Record<
  VpnProviderKind,
  { label: string; subtitle: string; defaultPort: number }
> = {
  'wireguard-client': {
    label: 'WireGuard Client',
    subtitle: 'Import .conf from Mullvad, ProtonVPN, IVPN, AzireVPN, or self-hosted WG',
    defaultPort: 51820,
  },
  openvpn: {
    label: 'OpenVPN (.ovpn)',
    subtitle: 'Standard UDP/TCP OpenVPN tunnel with automatic script-hook sanitization',
    defaultPort: 1194,
  },
  tailscale: {
    label: 'Tailscale / Headscale',
    subtitle: 'Zero-config WireGuard mesh with optional Exit Node and Tailscale Serve',
    defaultPort: 41641,
  },
  mullvad: {
    label: 'Mullvad VPN CLI',
    subtitle: 'Control local Mullvad daemon & relay country directly',
    defaultPort: 51820,
  },
  protonvpn: {
    label: 'ProtonVPN (.ovpn)',
    subtitle: 'Import ProtonVPN OpenVPN profile with credentials stored at 0600',
    defaultPort: 1194,
  },
  'socks5-proxy': {
    label: 'SOCKS5 Proxy',
    subtitle: 'Authenticated outbound SOCKS5 tunnel for downloads & remote model APIs',
    defaultPort: 1080,
  },
  'http-proxy': {
    label: 'HTTP / HTTPS Proxy',
    subtitle: 'Enterprise or VPN outbound HTTP proxy endpoint',
    defaultPort: 8080,
  },
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

function formatHandshake(ts: number | null): string {
  if (!ts) return 'No handshake yet';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

function DeviceIcon({ type }: { type: WireGuardDeviceType }) {
  switch (type) {
    case 'phone':
      return <Smartphone className="h-3.5 w-3.5 text-accent-secondary shrink-0" />;
    case 'tablet':
      return <Tablet className="h-3.5 w-3.5 text-accent-secondary shrink-0" />;
    case 'server':
      return <Server className="h-3.5 w-3.5 text-accent-secondary shrink-0" />;
    default:
      return <Laptop className="h-3.5 w-3.5 text-accent-secondary shrink-0" />;
  }
}

export function NetworkView({
  networkState,
  onUpdateNetworkState,
  onRefreshNetwork,
  onToast,
}: NetworkViewProps) {
  const [activeTab, setActiveTab] = useState<NetworkTabId>('wireguard');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [peerBundle, setPeerBundle] = useState<WireGuardPeerClientBundle | null>(null);
  const [exportPreview, setExportPreview] = useState<{ filename: string; content: string } | null>(
    null
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  // WireGuard server form drafts
  const wg = networkState?.wireguard.config;
  const wgRuntime = networkState?.wireguard.runtime;
  const [wgInterface, setWgInterface] = useState(wg?.interfaceName || 'wg0');
  const [wgPort, setWgPort] = useState(String(wg?.listenPort || 51820));
  const [wgCidr, setWgCidr] = useState(wg?.addressCidr || '10.66.66.1/24');
  const [wgEndpoint, setWgEndpoint] = useState(wg?.publicEndpoint || '');
  const [wgDns, setWgDns] = useState(wg?.dns || '1.1.1.1, 9.9.9.9');
  const [wgMtu, setWgMtu] = useState(String(wg?.mtu || 1420));
  const [wgKeepalive, setWgKeepalive] = useState(String(wg?.persistentKeepalive ?? 25));

  // Add WireGuard peer form
  const [peerName, setPeerName] = useState('');
  const [peerDevice, setPeerDevice] = useState<WireGuardDeviceType>('laptop');
  const [peerUsePsk, setPeerUsePsk] = useState(true);
  const [peerCustomPubKey, setPeerCustomPubKey] = useState('');

  // Tor form drafts
  const tor = networkState?.tor.config;
  const torRuntime = networkState?.tor.runtime;
  const [torSocksPort, setTorSocksPort] = useState(String(tor?.socksPort || 9050));
  const [torControlPort, setTorControlPort] = useState(String(tor?.controlPort || 9051));
  const [torOnionPort, setTorOnionPort] = useState(String(tor?.onionVirtualPort || 80));
  const [torObfs4Path, setTorObfs4Path] = useState(tor?.obfs4proxyPath || '/usr/bin/obfs4proxy');
  const [torSnowflakePath, setTorSnowflakePath] = useState(
    tor?.snowflakeClientPath || '/usr/bin/snowflake-client'
  );
  const [torWebtunnelPath, setTorWebtunnelPath] = useState(
    tor?.webtunnelClientPath || '/usr/bin/webtunnel-client'
  );
  const [torExitNodes, setTorExitNodes] = useState(tor?.exitNodes || '');
  const [torExcludeNodes, setTorExcludeNodes] = useState(tor?.excludeNodes || '');
  const [bridgeInput, setBridgeInput] = useState('');
  const [bridgeLabel, setBridgeLabel] = useState('');

  // Add VPN profile form
  const [vpnKind, setVpnKind] = useState<VpnProviderKind>('wireguard-client');
  const [vpnName, setVpnName] = useState('');
  const [vpnHost, setVpnHost] = useState('');
  const [vpnPort, setVpnPort] = useState('51820');
  const [vpnRegion, setVpnRegion] = useState('');
  const [vpnKillSwitch, setVpnKillSwitch] = useState(true);
  const [vpnDnsGuard, setVpnDnsGuard] = useState(true);
  const [vpnSplitTunnel, setVpnSplitTunnel] = useState(false);
  const [vpnAuthUser, setVpnAuthUser] = useState('');
  const [vpnAuthPass, setVpnAuthPass] = useState('');
  const [vpnRawConfig, setVpnRawConfig] = useState('');
  const [vpnTailscaleExit, setVpnTailscaleExit] = useState('');
  const [vpnTailscaleServe, setVpnTailscaleServe] = useState(false);
  const vpnFileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync controlled drafts when initial snapshot arrives
  useEffect(() => {
    if (!wg) return;
    setWgInterface(wg.interfaceName);
    setWgPort(String(wg.listenPort));
    setWgCidr(wg.addressCidr);
    setWgEndpoint(wg.publicEndpoint);
    setWgDns(wg.dns);
    setWgMtu(String(wg.mtu));
    setWgKeepalive(String(wg.persistentKeepalive));
  }, [
    wg?.interfaceName,
    wg?.listenPort,
    wg?.addressCidr,
    wg?.publicEndpoint,
    wg?.dns,
    wg?.mtu,
    wg?.persistentKeepalive,
  ]);

  useEffect(() => {
    if (!tor) return;
    setTorSocksPort(String(tor.socksPort));
    setTorControlPort(String(tor.controlPort));
    setTorOnionPort(String(tor.onionVirtualPort));
    setTorObfs4Path(tor.obfs4proxyPath);
    setTorSnowflakePath(tor.snowflakeClientPath);
    setTorWebtunnelPath(tor.webtunnelClientPath);
    setTorExitNodes(tor.exitNodes);
    setTorExcludeNodes(tor.excludeNodes);
  }, [
    tor?.socksPort,
    tor?.controlPort,
    tor?.onionVirtualPort,
    tor?.obfs4proxyPath,
    tor?.snowflakeClientPath,
    tor?.webtunnelClientPath,
    tor?.exitNodes,
    tor?.excludeNodes,
  ]);

  const copyText = async (id: string, value: string, label?: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(id);
      if (label) onToast(`Copied ${label}`);
      setTimeout(() => setCopiedKey((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      onToast('Clipboard unavailable', 'error');
    }
  };

  const apiCall = async <T,>(
    key: string,
    url: string,
    opts?: RequestInit,
    successToast?: string
  ): Promise<T | null> => {
    setBusyAction(key);
    try {
      const res = await fetch(url, {
        ...opts,
        headers: {
          'Content-Type': 'application/json',
          ...(opts?.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast((data as { error?: string }).error || `Request failed (${res.status})`, 'error');
        return null;
      }
      if (successToast) onToast(successToast);
      return data as T;
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Network request failed', 'error');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  if (!networkState || !wg || !wgRuntime || !tor || !torRuntime) {
    return (
      <div className="rounded-sm border border-border-subtle bg-surface p-8 text-center text-xs text-ink-muted">
        Loading network and tunnel configuration...
      </div>
    );
  }

  const { vpn, routing, hostTools } = networkState;
  const activeVpnProfile = vpn.profiles.find((p) => p.id === vpn.runtime.activeProfileId) || null;
  const detectedToolCount = [
    hostTools.wg,
    hostTools.wgQuick,
    hostTools.tor,
    hostTools.obfs4proxy,
    hostTools.snowflakeClient,
    hostTools.webtunnelClient,
    hostTools.openvpn,
    hostTools.tailscale,
    hostTools.mullvad,
  ].filter((t) => t.found).length;

  // WireGuard handlers
  const handleSaveWgConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const updated = await apiCall<NetworkStateSnapshot>(
      'wg-save',
      '/api/network/wireguard/config',
      {
        method: 'PATCH',
        body: JSON.stringify({
          interfaceName: wgInterface.trim(),
          listenPort: Number.parseInt(wgPort, 10),
          addressCidr: wgCidr.trim(),
          publicEndpoint: wgEndpoint.trim(),
          dns: wgDns.trim(),
          mtu: Number.parseInt(wgMtu, 10),
          persistentKeepalive: Number.parseInt(wgKeepalive, 10),
        }),
      },
      'Saved WireGuard server configuration'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleToggleWgField = async (patch: Record<string, unknown>) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'wg-toggle',
      '/api/network/wireguard/config',
      { method: 'PATCH', body: JSON.stringify(patch) }
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleWgTogglePower = async () => {
    const isUp = wgRuntime.status === 'active' || wgRuntime.status === 'starting';
    const updated = await apiCall<NetworkStateSnapshot>(
      'wg-power',
      isUp ? '/api/network/wireguard/down' : '/api/network/wireguard/up',
      { method: 'POST' },
      isUp ? 'WireGuard tunnel stopped' : 'WireGuard tunnel ready'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleRegenWgKeys = async () => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'wg-keys',
      '/api/network/wireguard/keys/regenerate',
      { method: 'POST' },
      'Generated new X25519 server keypair'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleAddPeer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!peerName.trim()) return;
    const res = await apiCall<{ snapshot: NetworkStateSnapshot; peerId: string }>(
      'wg-add-peer',
      '/api/network/wireguard/peers',
      {
        method: 'POST',
        body: JSON.stringify({
          name: peerName.trim(),
          deviceType: peerDevice,
          usePresharedKey: peerUsePsk,
          customPublicKey: peerCustomPubKey.trim() || undefined,
        }),
      },
      `Provisioned peer "${peerName.trim()}"`
    );
    if (res?.snapshot) {
      onUpdateNetworkState(res.snapshot);
      setPeerName('');
      setPeerCustomPubKey('');
      // Immediately open QR/config bundle for the new peer
      await handleOpenPeerBundle(res.peerId);
    }
  };

  const handleOpenPeerBundle = async (peerId: string) => {
    const bundle = await apiCall<WireGuardPeerClientBundle>(
      `wg-bundle-${peerId}`,
      `/api/network/wireguard/peers/${encodeURIComponent(peerId)}/config`,
      { method: 'GET' }
    );
    if (bundle) setPeerBundle(bundle);
  };

  const handleTogglePeer = async (peerId: string, enabled: boolean) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      `wg-peer-${peerId}`,
      `/api/network/wireguard/peers/${encodeURIComponent(peerId)}`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) }
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleDeletePeer = async (peerId: string) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      `wg-del-${peerId}`,
      `/api/network/wireguard/peers/${encodeURIComponent(peerId)}`,
      { method: 'DELETE' },
      'Revoked WireGuard peer'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleExport = async (kind: 'wg-server' | 'wg-systemd' | 'torrc') => {
    const data = await apiCall<{ filename: string; content: string }>(
      `export-${kind}`,
      `/api/network/export/${kind}`,
      { method: 'GET' }
    );
    if (data) setExportPreview(data);
  };

  // Tor handlers
  const handleSaveTorConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const updated = await apiCall<NetworkStateSnapshot>(
      'tor-save',
      '/api/network/tor/config',
      {
        method: 'PATCH',
        body: JSON.stringify({
          socksPort: Number.parseInt(torSocksPort, 10),
          controlPort: Number.parseInt(torControlPort, 10),
          onionVirtualPort: Number.parseInt(torOnionPort, 10),
          obfs4proxyPath: torObfs4Path.trim(),
          snowflakeClientPath: torSnowflakePath.trim(),
          webtunnelClientPath: torWebtunnelPath.trim(),
          exitNodes: torExitNodes.trim(),
          excludeNodes: torExcludeNodes.trim(),
        }),
      },
      'Saved Tor & bridge configuration'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleToggleTorField = async (patch: Record<string, unknown>) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'tor-toggle',
      '/api/network/tor/config',
      { method: 'PATCH', body: JSON.stringify(patch) }
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleAddBridges = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bridgeInput.trim()) return;
    const updated = await apiCall<NetworkStateSnapshot>(
      'tor-add-bridge',
      '/api/network/tor/bridges',
      {
        method: 'POST',
        body: JSON.stringify({
          rawText: bridgeInput,
          label: bridgeLabel.trim() || undefined,
        }),
      },
      'Added Tor bridge(s)'
    );
    if (updated) {
      onUpdateNetworkState(updated);
      setBridgeInput('');
      setBridgeLabel('');
    }
  };

  const handleAddDefaultSnowflake = async () => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'tor-snowflake',
      '/api/network/tor/bridges',
      {
        method: 'POST',
        body: JSON.stringify({
          rawText: DEFAULT_SNOWFLAKE_BRIDGE,
          label: 'Official Tor Snowflake',
        }),
      },
      'Added Snowflake pluggable transport bridge'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleToggleBridge = async (id: string, enabled: boolean) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      `bridge-${id}`,
      `/api/network/tor/bridges/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) }
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleDeleteBridge = async (id: string) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      `bridge-del-${id}`,
      `/api/network/tor/bridges/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      'Removed Tor bridge'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleTorPower = async () => {
    const running = torRuntime.status === 'connected' || torRuntime.status === 'bootstrapping';
    const updated = await apiCall<NetworkStateSnapshot>(
      'tor-power',
      running ? '/api/network/tor/stop' : '/api/network/tor/start',
      { method: 'POST' },
      running ? 'Stopped Tor daemon' : 'Starting Tor daemon...'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleTorNewnym = async () => {
    await apiCall<{ ok: boolean; message: string }>(
      'tor-newnym',
      '/api/network/tor/newnym',
      { method: 'POST' },
      'Requested fresh Tor circuit'
    );
  };

  // VPN handlers
  const handleVpnFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 256 * 1024) {
      onToast('Config file is too large (max 256 KB).', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setVpnRawConfig(content);
      if (!vpnName.trim()) {
        setVpnName(file.name.replace(/\.(conf|ovpn)$/i, ''));
      }
      onToast(`Loaded ${file.name}`);
    };
    reader.readAsText(file);
  };

  const handleCreateVpnProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vpnName.trim()) return;
    const updated = await apiCall<NetworkStateSnapshot>(
      'vpn-create',
      '/api/network/vpn/profiles',
      {
        method: 'POST',
        body: JSON.stringify({
          name: vpnName.trim(),
          providerKind: vpnKind,
          serverHost: vpnHost.trim(),
          serverPort: Number.parseInt(vpnPort, 10) || VPN_PROVIDER_META[vpnKind].defaultPort,
          region: vpnRegion.trim(),
          killSwitch: vpnKillSwitch,
          dnsLeakProtection: vpnDnsGuard,
          splitTunnelOnly: vpnSplitTunnel,
          authUsername: vpnAuthUser.trim() || undefined,
          authPassword: vpnAuthPass || undefined,
          rawConfig: vpnRawConfig.trim() || undefined,
          tailscaleExitNode: vpnTailscaleExit.trim() || undefined,
          tailscaleServeEnabled: vpnTailscaleServe,
        }),
      },
      `Saved VPN profile "${vpnName.trim()}"`
    );
    if (updated) {
      onUpdateNetworkState(updated);
      setVpnName('');
      setVpnHost('');
      setVpnRegion('');
      setVpnAuthUser('');
      setVpnAuthPass('');
      setVpnRawConfig('');
      setVpnTailscaleExit('');
    }
  };

  const handleConnectVpn = async (id: string) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      `vpn-conn-${id}`,
      `/api/network/vpn/profiles/${encodeURIComponent(id)}/connect`,
      { method: 'POST' },
      'VPN profile activated'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleDisconnectVpn = async () => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'vpn-disc',
      '/api/network/vpn/disconnect',
      { method: 'POST' },
      'Disconnected VPN'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleDeleteVpn = async (id: string) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      `vpn-del-${id}`,
      `/api/network/vpn/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      'Deleted VPN profile'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  // Routing & Auth handlers
  const handleUpdateRouting = async (patch: Record<string, unknown>) => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'routing-patch',
      '/api/network/routing',
      { method: 'PATCH', body: JSON.stringify(patch) },
      'Updated routing policy'
    );
    if (updated) onUpdateNetworkState(updated);
  };

  const handleGenerateToken = async () => {
    const res = await apiCall<{ token: string; snapshot: NetworkStateSnapshot }>(
      'routing-gen-token',
      '/api/network/routing/token/generate',
      { method: 'POST' },
      'Generated remote tunnel bearer token'
    );
    if (res) {
      setRevealedToken(res.token);
      onUpdateNetworkState(res.snapshot);
    }
  };

  const handleRevokeToken = async () => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'routing-del-token',
      '/api/network/routing/token',
      { method: 'DELETE' },
      'Revoked remote tunnel bearer token'
    );
    if (updated) {
      setRevealedToken(null);
      onUpdateNetworkState(updated);
    }
  };

  const handleRescanTools = async () => {
    const updated = await apiCall<NetworkStateSnapshot>(
      'rescan-tools',
      '/api/network/rescan',
      { method: 'POST' },
      'Re-scanned host networking tools'
    );
    if (updated) onUpdateNetworkState(updated);
    else await onRefreshNetwork();
  };

  const TABS: { id: NetworkTabId; label: string }[] = [
    { id: 'wireguard', label: 'WireGuard Tunnels' },
    { id: 'tor', label: 'Tor & Bridges' },
    { id: 'vpn', label: 'VPN Services' },
    { id: 'routing', label: 'Routing & Auth' },
  ];

  const wgStatusLabel =
    wgRuntime.status === 'active'
      ? wgRuntime.mode === 'kernel'
        ? 'Active · Kernel'
        : 'Staged · Config Ready'
      : wgRuntime.status === 'starting'
        ? 'Starting'
        : 'Stopped';

  const torStatusLabel =
    torRuntime.status === 'connected'
      ? 'Connected · 100%'
      : torRuntime.status === 'bootstrapping'
        ? `Bootstrapping · ${torRuntime.bootstrapPct}%`
        : torRuntime.status === 'error'
          ? 'Unavailable'
          : 'Stopped';

  const vpnStatusLabel =
    vpn.runtime.status === 'connected'
      ? activeVpnProfile?.name || 'Connected'
      : vpn.runtime.status === 'connecting'
        ? 'Connecting'
        : 'Disconnected';

  return (
    <div className="space-y-6">
      {/* Top 4-Column Instrument Summary Bar */}
      <section className="kinetic-card rounded-sm border border-border-subtle bg-surface grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border-subtle">
        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-ink-muted">
            <span>WireGuard Tunnel</span>
            <span className="font-mono tabular-nums">:{wg.listenPort}/udp</span>
          </div>
          <div
            className={`font-mono text-xs font-semibold ${
              wgRuntime.status === 'active' ? 'text-status-ok' : 'text-ink'
            }`}
          >
            {wgStatusLabel}
          </div>
          <div className="text-[11px] font-mono text-ink-muted tabular-nums">
            {wg.interfaceName} · {wg.peers.filter((p) => p.enabled).length}/{wg.peers.length} peers
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-ink-muted">
            <span>Tor &amp; Bridges</span>
            <span className="font-mono tabular-nums">:{tor.socksPort}</span>
          </div>
          <div
            className={`font-mono text-xs font-semibold ${
              torRuntime.status === 'connected'
                ? 'text-status-ok'
                : torRuntime.status === 'bootstrapping'
                  ? 'text-status-warn'
                  : torRuntime.status === 'error'
                    ? 'text-status-err'
                    : 'text-ink'
            }`}
          >
            {torStatusLabel}
          </div>
          <div className="text-[11px] font-mono text-ink-muted tabular-nums">
            {tor.useBridges
              ? `${torRuntime.activeBridgeCount} bridge${torRuntime.activeBridgeCount === 1 ? '' : 's'} · ${tor.activeTransport}`
              : 'Direct Tor entry'}
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-ink-muted">
            <span>VPN Service</span>
            <span className="font-mono tabular-nums">{vpn.profiles.length} saved</span>
          </div>
          <div
            className={`font-mono text-xs font-semibold truncate ${
              vpn.runtime.status === 'connected' ? 'text-status-ok' : 'text-ink'
            }`}
          >
            {vpnStatusLabel}
          </div>
          <div className="text-[11px] font-mono text-ink-muted truncate">
            {vpn.runtime.assignedIp || (activeVpnProfile ? activeVpnProfile.providerKind : 'No active tunnel')}
          </div>
        </div>

        <div className="p-4 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-[11px] text-ink-muted">Host Binaries</div>
            <div className="font-mono text-xs font-semibold text-ink tabular-nums">
              {detectedToolCount}/9 detected
            </div>
            <div className="text-[11px] font-mono text-ink-muted truncate">
              {hostTools.localIps[0] || '127.0.0.1'} · {hostTools.platform}
            </div>
          </div>
          <button
            type="button"
            disabled={busyAction === 'rescan-tools'}
            onClick={() => void handleRescanTools()}
            className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'rescan-tools' ? 'animate-spin' : ''}`} />
            Re-scan
          </button>
        </div>
      </section>

      {/* Clean Flat Single-Row Tab Strip */}
      <div className="flex items-center gap-1 border-b border-border-subtle overflow-x-auto">
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 text-xs transition-colors border-b-2 -mb-px whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'border-accent text-ink font-semibold'
                  : 'border-transparent text-ink-muted hover:text-ink hover:border-accent/60'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ===================================================================== */}
      {/* TAB 1: WIREGUARD REMOTE ACCESS TUNNELS                                */}
      {/* ===================================================================== */}
      {activeTab === 'wireguard' && (
        <div className="space-y-6">
          {/* Tunnel Lifecycle & Server Key Header */}
          <section className="kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <Shield className="h-4 w-4 text-accent-secondary" />
                  <span>WireGuard Remote Access Server</span>
                  <KineticSlashes size="xs" />
                </h2>
                <p className="text-xs text-ink-muted leading-relaxed">
                  Create an encrypted point-to-point WireGuard tunnel so laptops and mobile devices can securely reach Llamero (UI &amp; OpenAI API on port{' '}
                  <span className="font-mono text-ink-secondary">{wg.targetAppPort}</span>) from anywhere without exposing ports to the public internet.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleExport('wg-server')}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  Inspect {wg.interfaceName}.conf
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('wg-systemd')}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Systemd Unit
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'wg-power'}
                  onClick={() => void handleWgTogglePower()}
                  className={`kinetic-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    wgRuntime.status === 'active'
                      ? 'bg-status-err/15 text-status-err border border-status-err/50 hover:bg-status-err hover:text-white'
                      : 'bg-accent text-accent-ink hover:bg-accent-hover'
                  }`}
                >
                  {wgRuntime.status === 'active' ? (
                    <>
                      <Square className="h-3.5 w-3.5" />
                      Stop Tunnel
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      Activate Tunnel
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Server X25519 Public Key Bar */}
            <div className="pt-3 border-t border-border-subtle flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5 min-w-0">
                <KeyRound className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="text-ink-muted shrink-0">Server Public Key:</span>
                <code className="font-mono text-[11px] text-ink truncate" title={wg.publicKey}>
                  {wg.publicKey}
                </code>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void copyText('wg-pub', wg.publicKey, 'server public key')}
                  className="inline-flex items-center gap-1 text-[11px] text-ink-secondary hover:text-ink px-2 py-1 rounded-sm border border-transparent hover:border-accent hover:bg-elevated transition-colors cursor-pointer"
                >
                  {copiedKey === 'wg-pub' ? (
                    <Check className="h-3.5 w-3.5 text-status-ok" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'wg-keys'}
                  onClick={() => void handleRegenWgKeys()}
                  className="inline-flex items-center gap-1 text-[11px] text-ink-secondary hover:text-ink px-2 py-1 rounded-sm border border-transparent hover:border-accent hover:bg-elevated transition-colors cursor-pointer"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  Rotate Keys
                </button>
              </div>
            </div>

            {wgRuntime.mode === 'config-ready' && wgRuntime.status === 'active' && (
              <div className="rounded-sm border border-border-strong bg-canvas px-3.5 py-2.5 text-xs space-y-1">
                <div className="font-medium text-ink">
                  Server configuration staged at{' '}
                  <code className="font-mono text-accent">{wgRuntime.configPath}</code>
                </div>
                <p className="text-[11px] text-ink-muted leading-relaxed">
                  {hostTools.wgQuick.found
                    ? 'Kernel interface activation requires root / CAP_NET_ADMIN. Apply on your host with:'
                    : 'Install wireguard-tools on your Linux/macOS host, then activate the generated tunnel with:'}{' '}
                  <code className="font-mono text-ink-secondary">
                    sudo wg-quick up {wgRuntime.configPath}
                  </code>
                </p>
              </div>
            )}
          </section>

          {/* 2-Column Split: Interface Settings + Provision New Peer */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* Interface Configuration */}
            <form
              onSubmit={handleSaveWgConfig}
              className="lg:col-span-7 kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4 flex flex-col justify-between"
            >
              <div className="space-y-4">
                <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                  <span>Tunnel Interface Settings</span>
                  <KineticSlashes size="xs" />
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Interface</label>
                    <input
                      type="text"
                      value={wgInterface}
                      onChange={(e) => setWgInterface(e.target.value)}
                      placeholder="wg0"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Listen Port (UDP)</label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={wgPort}
                      onChange={(e) => setWgPort(e.target.value)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Subnet Address (CIDR)</label>
                    <input
                      type="text"
                      value={wgCidr}
                      onChange={(e) => setWgCidr(e.target.value)}
                      placeholder="10.66.66.1/24"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] text-ink-muted">Public Endpoint (Domain / IP)</label>
                      {hostTools.localIps[0] && wgEndpoint !== hostTools.localIps[0] && (
                        <button
                          type="button"
                          onClick={() => setWgEndpoint(hostTools.localIps[0])}
                          className="text-[10px] font-mono text-accent hover:underline cursor-pointer"
                        >
                          Use {hostTools.localIps[0]}
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={wgEndpoint}
                      onChange={(e) => setWgEndpoint(e.target.value)}
                      placeholder="home.yourdomain.com or public IP"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Client DNS Servers</label>
                    <input
                      type="text"
                      value={wgDns}
                      onChange={(e) => setWgDns(e.target.value)}
                      placeholder="1.1.1.1, 9.9.9.9"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">MTU</label>
                    <input
                      type="number"
                      min={1280}
                      max={1500}
                      value={wgMtu}
                      onChange={(e) => setWgMtu(e.target.value)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">
                      Persistent Keepalive (sec)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      value={wgKeepalive}
                      onChange={(e) => setWgKeepalive(e.target.value)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-border-subtle flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-ink">Split-Tunnel Remote Access</div>
                    <div className="text-[11px] text-ink-muted">
                      On: route only the WireGuard subnet to Llamero. Off: full-tunnel (0.0.0.0/0).
                    </div>
                  </div>
                  <PillSwitch
                    checked={wg.splitTunnelOnly}
                    ariaLabel="Split-tunnel remote access"
                    onChange={(next) => void handleToggleWgField({ splitTunnelOnly: next })}
                  />
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={busyAction === 'wg-save'}
                  className="kinetic-btn bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                >
                  Save Tunnel Settings
                </button>
              </div>
            </form>

            {/* Add Remote Access Peer */}
            <form
              onSubmit={handleAddPeer}
              className="lg:col-span-5 kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4 flex flex-col justify-between"
            >
              <div className="space-y-3.5">
                <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                  <span>Add Remote Access Device</span>
                  <KineticSlashes size="xs" />
                </h3>
                <p className="text-xs text-ink-muted leading-relaxed">
                  Automatically generates a Curve25519 keypair, assigns the next free tunnel IP, and renders a scannable QR code &amp; `.conf` bundle.
                </p>

                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">Device Name</label>
                  <input
                    type="text"
                    value={peerName}
                    onChange={(e) => setPeerName(e.target.value)}
                    placeholder="e.g. ThinkPad X1, iPhone 16 Pro"
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">Device Type</label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['laptop', 'phone', 'tablet', 'server'] as WireGuardDeviceType[]).map((dt) => (
                      <button
                        key={dt}
                        type="button"
                        onClick={() => setPeerDevice(dt)}
                        className={`rounded-sm border py-1.5 text-[11px] capitalize transition-colors cursor-pointer ${
                          peerDevice === dt
                            ? 'border-accent bg-accent-soft/45 text-ink font-semibold'
                            : 'border-border-subtle bg-canvas text-ink-muted hover:text-ink hover:border-accent'
                        }`}
                      >
                        {dt}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">
                    Custom Client Public Key (optional — leave blank to auto-generate)
                  </label>
                  <input
                    type="text"
                    value={peerCustomPubKey}
                    onChange={(e) => setPeerCustomPubKey(e.target.value)}
                    placeholder="44-char Base64 X25519 public key"
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <div>
                    <div className="text-xs font-medium text-ink">Preshared Key (PSK)</div>
                    <div className="text-[11px] text-ink-muted">
                      Adds post-quantum symmetric key layer per peer
                    </div>
                  </div>
                  <PillSwitch
                    checked={peerUsePsk}
                    ariaLabel="Use Preshared Key"
                    onChange={setPeerUsePsk}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={busyAction === 'wg-add-peer' || !peerName.trim()}
                className="kinetic-btn w-full inline-flex items-center justify-center gap-1.5 bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Provision Device &amp; Generate QR
              </button>
            </form>
          </div>

          {/* Provisioned Peers List */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                <span>Authorized Remote Peers</span>
                <KineticSlashes size="xs" />
              </h3>
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                {wg.peers.length} {wg.peers.length === 1 ? 'device' : 'devices'}
              </span>
            </div>

            {wg.peers.length === 0 ? (
              <div className="kinetic-card rounded-sm border border-border-subtle bg-surface p-8 text-center space-y-2">
                <div className="text-xs font-medium text-ink">No remote peers provisioned yet</div>
                <p className="text-xs text-ink-muted max-w-md mx-auto">
                  Add your laptop or phone above to generate an X25519 keypair, tunnel IP, and QR code for remote access to Llamero.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {wg.peers.map((peer) => (
                  <div
                    key={peer.id}
                    className="kinetic-card rounded-sm border border-border-subtle bg-surface px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs overflow-hidden"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <DeviceIcon type={peer.deviceType} />
                        <span className="font-semibold text-ink truncate">{peer.name}</span>
                        <span aria-hidden="true" className="text-border-strong">·</span>
                        <span className="font-mono text-accent tabular-nums">{peer.assignedIp}</span>
                        {peer.hasPresharedKey && (
                          <>
                            <span aria-hidden="true" className="text-border-strong">·</span>
                            <span className="font-mono text-[11px] text-status-ok">PSK</span>
                          </>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-muted tabular-nums">
                        <span title={peer.publicKey}>Key {peer.publicKey.slice(0, 14)}...</span>
                        <span aria-hidden="true">/</span>
                        <span>Allowed {peer.allowedIps}</span>
                        <span aria-hidden="true">/</span>
                        <span>{formatHandshake(peer.lastHandshakeAt)}</span>
                        {(peer.rxBytes > 0 || peer.txBytes > 0) && (
                          <>
                            <span aria-hidden="true">/</span>
                            <span>
                              RX {formatBytes(peer.rxBytes)} · TX {formatBytes(peer.txBytes)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenPeerBundle(peer.id)}
                        className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-2.5 py-1 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <QrCode className="h-3.5 w-3.5 text-accent-secondary" />
                        QR &amp; .conf
                      </button>
                      <PillSwitch
                        compact
                        checked={peer.enabled}
                        ariaLabel={`Toggle peer ${peer.name}`}
                        onChange={(next) => void handleTogglePeer(peer.id, next)}
                      />
                      <button
                        type="button"
                        onClick={() => void handleDeletePeer(peer.id)}
                        className="p-1.5 rounded-sm border border-transparent text-ink-muted hover:text-status-err hover:border-status-err hover:bg-elevated transition-colors cursor-pointer"
                        title="Revoke peer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: TOR DAEMON, PLUGGABLE TRANSPORT BRIDGES & ONION SERVICE        */}
      {/* ===================================================================== */}
      {activeTab === 'tor' && (
        <div className="space-y-6">
          {/* Tor Daemon Control Header */}
          <section className="kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <Globe className="h-4 w-4 text-accent-secondary" />
                  <span>Tor Network, Pluggable Transport Bridges &amp; Onion Service</span>
                  <KineticSlashes size="xs" />
                </h2>
                <p className="text-xs text-ink-muted leading-relaxed">
                  Bypass network censorship with obfs4, Snowflake, WebTunnel, or meek-lite bridges, route outbound traffic via local SOCKS5, and optionally expose Llamero as a zero-port-forwarding Tor v3 `.onion` service.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleExport('torrc')}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  Inspect torrc
                </button>
                {torRuntime.status === 'connected' && (
                  <button
                    type="button"
                    disabled={busyAction === 'tor-newnym'}
                    onClick={() => void handleTorNewnym()}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    New Circuit
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction === 'tor-power'}
                  onClick={() => void handleTorPower()}
                  className={`kinetic-btn inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    torRuntime.status === 'connected' || torRuntime.status === 'bootstrapping'
                      ? 'bg-status-err/15 text-status-err border border-status-err/50 hover:bg-status-err hover:text-white'
                      : 'bg-accent text-accent-ink hover:bg-accent-hover'
                  }`}
                >
                  {torRuntime.status === 'connected' || torRuntime.status === 'bootstrapping' ? (
                    <>
                      <Square className="h-3.5 w-3.5" />
                      Stop Tor
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      Start Tor
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Bootstrap Meter & Onion Service Address */}
            <div className="pt-3 border-t border-border-subtle space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-ink-muted">{torRuntime.bootstrapSummary}</span>
                <span className="text-ink tabular-nums">{torRuntime.bootstrapPct}%</span>
              </div>
              <div className="h-1.5 w-full rounded-xs bg-elevated overflow-hidden">
                <div
                  className="h-full kinetic-meter-fill transition-all duration-200"
                  style={{ width: `${torRuntime.bootstrapPct}%` }}
                />
              </div>

              {torRuntime.onionHostname && (
                <div className="flex items-center justify-between gap-2 rounded-sm border border-status-ok/40 bg-status-ok/10 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-status-ok font-medium shrink-0">Onion Address:</span>
                    <code className="font-mono text-ink truncate">
                      http://{torRuntime.onionHostname}
                      {tor.onionVirtualPort !== 80 ? `:${tor.onionVirtualPort}` : ''}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'onion',
                        `http://${torRuntime.onionHostname}${tor.onionVirtualPort !== 80 ? `:${tor.onionVirtualPort}` : ''}`,
                        'onion address'
                      )
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-ink hover:text-accent shrink-0 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </button>
                </div>
              )}

              {torRuntime.lastError && (
                <div className="rounded-sm border border-status-warn/45 bg-status-warn/10 px-3 py-2 text-xs text-status-warn">
                  {torRuntime.lastError}
                </div>
              )}
            </div>
          </section>

          {/* Pluggable Transport Bridges Section */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Add & Manage Bridges */}
            <div className="lg:col-span-7 space-y-4">
              <form
                onSubmit={handleAddBridges}
                className="kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                      <span>Tor Bridges</span>
                      <KineticSlashes size="xs" />
                    </h3>
                    <p className="text-[11px] text-ink-muted mt-0.5">
                      Paste bridge lines from bridges.torproject.org or insert the built-in Snowflake bridge.
                    </p>
                  </div>
                  <PillSwitch
                    checked={tor.useBridges}
                    label="Use Bridges"
                    ariaLabel="Enable Tor Bridges"
                    onChange={(next) => void handleToggleTorField({ useBridges: next })}
                  />
                </div>

                {/* Transport quick selector */}
                <div className="grid grid-cols-5 gap-1.5">
                  {(['obfs4', 'snowflake', 'webtunnel', 'meek_lite', 'vanilla'] as TorBridgeTransport[]).map(
                    (tr) => (
                      <button
                        key={tr}
                        type="button"
                        onClick={() => void handleToggleTorField({ activeTransport: tr })}
                        className={`rounded-sm border py-1.5 font-mono text-[11px] transition-colors cursor-pointer ${
                          tor.activeTransport === tr
                            ? 'border-accent bg-accent-soft/45 text-ink font-semibold'
                            : 'border-border-subtle bg-canvas text-ink-muted hover:text-ink hover:border-accent'
                        }`}
                      >
                        {tr}
                      </button>
                    )
                  )}
                </div>

                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">
                    Bridge Lines (one per line — obfs4, snowflake, webtunnel, meek_lite, or vanilla)
                  </label>
                  <textarea
                    rows={3}
                    value={bridgeInput}
                    onChange={(e) => setBridgeInput(e.target.value)}
                    placeholder="obfs4 198.51.100.24:443 0123456789ABCDEF... cert=... iat-mode=0"
                    className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-2 font-mono text-[11px] text-ink focus:border-accent focus:outline-none resize-y"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={bridgeLabel}
                    onChange={(e) => setBridgeLabel(e.target.value)}
                    placeholder="Optional label (e.g. Frankfurt obfs4)"
                    className="flex-1 min-w-[160px] rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busyAction === 'tor-snowflake'}
                    onClick={() => void handleAddDefaultSnowflake()}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap cursor-pointer"
                  >
                    + Default Snowflake
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === 'tor-add-bridge' || !bridgeInput.trim()}
                    className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Bridge
                  </button>
                </div>
              </form>

              {/* Configured Bridges List */}
              {tor.bridges.length === 0 ? (
                <div className="kinetic-card rounded-sm border border-border-subtle bg-surface p-6 text-center text-xs text-ink-muted overflow-hidden">
                  No Tor bridges configured. Paste an obfs4 / WebTunnel bridge line above or click{' '}
                  <span className="text-ink font-medium">+ Default Snowflake</span>.
                </div>
              ) : (
                <div className="space-y-2">
                  {tor.bridges.map((b) => (
                    <div
                      key={b.id}
                      className="kinetic-card rounded-sm border border-border-subtle bg-surface px-4 py-3 flex items-center justify-between gap-3 text-xs overflow-hidden"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <Globe className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                          <span className="font-mono font-semibold text-accent">{b.transport}</span>
                          <span aria-hidden="true" className="text-border-strong">·</span>
                          <span className="text-ink font-medium truncate">{b.label}</span>
                          <span aria-hidden="true" className="text-border-strong">·</span>
                          <span className="font-mono text-[11px] text-ink-muted">
                            {b.endpointPreview}
                          </span>
                        </div>
                        <div
                          className="font-mono text-[10px] text-ink-muted truncate pl-5.5"
                          title={b.bridgeLine}
                        >
                          {b.bridgeLine}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <PillSwitch
                          compact
                          checked={b.enabled}
                          ariaLabel={`Toggle bridge ${b.label}`}
                          onChange={(next) => void handleToggleBridge(b.id, next)}
                        />
                        <button
                          type="button"
                          onClick={() => void handleDeleteBridge(b.id)}
                          className="p-1.5 rounded-sm border border-transparent text-ink-muted hover:text-status-err hover:border-status-err hover:bg-elevated transition-colors cursor-pointer"
                          title="Remove bridge"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Tor Daemon, Onion Service & Pluggable Transport Binary Paths */}
            <form
              onSubmit={handleSaveTorConfig}
              className="lg:col-span-5 kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4"
            >
              <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                <span>Onion Service &amp; Transport Settings</span>
                <KineticSlashes size="xs" />
              </h3>

              <div className="flex items-center justify-between gap-3 pb-3 border-b border-border-subtle">
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-ink">Expose Llamero as .onion Service</div>
                  <div className="text-[11px] text-ink-muted">
                    Creates a v3 Hidden Service pointing to 127.0.0.1:{networkState.appPort}
                  </div>
                </div>
                <PillSwitch
                  checked={tor.onionServiceEnabled}
                  ariaLabel="Expose Tor Onion Service"
                  onChange={(next) => void handleToggleTorField({ onionServiceEnabled: next })}
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">SOCKS5 Port</label>
                  <input
                    type="number"
                    value={torSocksPort}
                    onChange={(e) => setTorSocksPort(e.target.value)}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">Control Port</label>
                  <input
                    type="number"
                    value={torControlPort}
                    onChange={(e) => setTorControlPort(e.target.value)}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">Onion Port</label>
                  <input
                    type="number"
                    value={torOnionPort}
                    onChange={(e) => setTorOnionPort(e.target.value)}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <label className="text-ink-muted">obfs4proxy / lyrebird Binary</label>
                    <span className={hostTools.obfs4proxy.found ? 'text-status-ok font-mono' : 'text-ink-muted font-mono'}>
                      {hostTools.obfs4proxy.found ? 'detected' : 'not found'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={torObfs4Path}
                    onChange={(e) => setTorObfs4Path(e.target.value)}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <label className="text-ink-muted">snowflake-client Binary</label>
                    <span className={hostTools.snowflakeClient.found ? 'text-status-ok font-mono' : 'text-ink-muted font-mono'}>
                      {hostTools.snowflakeClient.found ? 'detected' : 'not found'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={torSnowflakePath}
                    onChange={(e) => setTorSnowflakePath(e.target.value)}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <label className="text-ink-muted">webtunnel-client Binary</label>
                    <span className={hostTools.webtunnelClient.found ? 'text-status-ok font-mono' : 'text-ink-muted font-mono'}>
                      {hostTools.webtunnelClient.found ? 'detected' : 'not found'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={torWebtunnelPath}
                    onChange={(e) => setTorWebtunnelPath(e.target.value)}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">ExitNodes (optional)</label>
                  <input
                    type="text"
                    value={torExitNodes}
                    onChange={(e) => setTorExitNodes(e.target.value)}
                    placeholder="{de},{ch}"
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">ExcludeNodes</label>
                  <input
                    type="text"
                    value={torExcludeNodes}
                    onChange={(e) => setTorExcludeNodes(e.target.value)}
                    placeholder="{us},{gb}"
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs text-ink-secondary">Enforce StrictNodes</span>
                <PillSwitch
                  compact
                  checked={tor.strictNodes}
                  ariaLabel="Enforce StrictNodes"
                  onChange={(next) => void handleToggleTorField({ strictNodes: next })}
                />
              </div>

              <button
                type="submit"
                disabled={busyAction === 'tor-save'}
                className="kinetic-btn w-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
              >
                Save Tor Settings
              </button>
            </form>
          </div>

          {torRuntime.recentLogs.length > 0 && (
            <section className="rounded-sm border border-border-subtle bg-code-bg p-3.5 font-mono text-[11px] text-ink-secondary max-h-48 overflow-y-auto space-y-0.5">
              <div className="text-[10px] text-ink-muted pb-1.5 mb-1.5 border-b border-border-subtle">
                Tor Daemon Output
              </div>
              {torRuntime.recentLogs.map((line, i) => (
                <div key={i} className="whitespace-pre-wrap break-all">
                  {line}
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 3: VPN SERVICES                                                   */}
      {/* ===================================================================== */}
      {activeTab === 'vpn' && (
        <div className="space-y-6">
          {/* Active VPN Session Bar */}
          {vpn.runtime.status !== 'disconnected' && (
            <section className="kinetic-card rounded-sm border border-status-ok/45 bg-surface p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-ink flex items-center gap-2">
                  <Network className="h-4 w-4 text-status-ok" />
                  <span>{activeVpnProfile?.name || 'Active VPN Tunnel'}</span>
                  <span aria-hidden="true" className="text-border-strong">·</span>
                  <span className="font-mono text-status-ok">{vpn.runtime.status}</span>
                  <span aria-hidden="true" className="text-border-strong">·</span>
                  <span className="font-mono text-ink-muted">{vpn.runtime.mode}</span>
                </div>
                <div className="text-[11px] font-mono text-ink-muted">
                  {vpn.runtime.assignedIp || activeVpnProfile?.serverHost || 'Configured'}{' '}
                  {vpn.runtime.tailscaleDnsName ? `· ${vpn.runtime.tailscaleDnsName}` : ''}
                </div>
                {vpn.runtime.lastError && (
                  <div className="text-[11px] text-status-warn pt-1">{vpn.runtime.lastError}</div>
                )}
              </div>
              <button
                type="button"
                disabled={busyAction === 'vpn-disc'}
                onClick={() => void handleDisconnectVpn()}
                className="inline-flex items-center gap-1.5 rounded-sm border border-status-err/55 bg-status-err/10 px-3 py-1.5 text-xs font-medium text-status-err hover:bg-status-err hover:text-white transition-colors cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </section>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Add VPN Profile Form */}
            <form
              onSubmit={handleCreateVpnProfile}
              className="lg:col-span-6 kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4"
            >
              <div>
                <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <Network className="h-4 w-4 text-accent-secondary" />
                  <span>Add VPN Service Profile</span>
                  <KineticSlashes size="xs" />
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Connect commercial or self-hosted VPNs for remote mesh access or private outbound downloads.
                </p>
              </div>

              <div>
                <label className="block text-[11px] text-ink-muted mb-1">VPN Service Type</label>
                <select
                  value={vpnKind}
                  onChange={(e) => {
                    const next = e.target.value as VpnProviderKind;
                    setVpnKind(next);
                    setVpnPort(String(VPN_PROVIDER_META[next].defaultPort));
                  }}
                  className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  {(Object.keys(VPN_PROVIDER_META) as VpnProviderKind[]).map((k) => (
                    <option key={k} value={k}>
                      {VPN_PROVIDER_META[k].label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-ink-muted mt-1">{VPN_PROVIDER_META[vpnKind].subtitle}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">Profile Name</label>
                  <input
                    type="text"
                    value={vpnName}
                    onChange={(e) => setVpnName(e.target.value)}
                    placeholder="e.g. Mullvad Zurich, Home Tailscale"
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">
                    {vpnKind === 'mullvad' ? 'Country Code (e.g. se, ch, de)' : 'Region / Note'}
                  </label>
                  <input
                    type="text"
                    value={vpnRegion}
                    onChange={(e) => setVpnRegion(e.target.value)}
                    placeholder={vpnKind === 'mullvad' ? 'ch' : 'Zurich, CH'}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              {(vpnKind === 'socks5-proxy' ||
                vpnKind === 'http-proxy' ||
                vpnKind === 'openvpn' ||
                vpnKind === 'protonvpn') && (
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2">
                    <label className="block text-[11px] text-ink-muted mb-1">Server Host</label>
                    <input
                      type="text"
                      value={vpnHost}
                      onChange={(e) => setVpnHost(e.target.value)}
                      placeholder="vpn.provider.net or 10.64.0.1"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Port</label>
                    <input
                      type="number"
                      value={vpnPort}
                      onChange={(e) => setVpnPort(e.target.value)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {(vpnKind === 'wireguard-client' ||
                vpnKind === 'openvpn' ||
                vpnKind === 'protonvpn') && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] text-ink-muted">
                      {vpnKind === 'wireguard-client'
                        ? 'WireGuard Client Configuration (.conf)'
                        : 'OpenVPN Profile (.ovpn)'}
                    </label>
                    <input
                      ref={vpnFileInputRef}
                      type="file"
                      accept=".conf,.ovpn,.txt"
                      onChange={handleVpnFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => vpnFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline cursor-pointer"
                    >
                      <Upload className="h-3 w-3" />
                      Import file
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={vpnRawConfig}
                    onChange={(e) => setVpnRawConfig(e.target.value)}
                    placeholder={
                      vpnKind === 'wireguard-client'
                        ? '[Interface]\nPrivateKey = ...\nAddress = 10.64.x.x/32\n\n[Peer]\nPublicKey = ...\nEndpoint = host:51820\nAllowedIPs = 0.0.0.0/0'
                        : 'client\ndev tun\nproto udp\nremote vpn.example.com 1194\n...'
                    }
                    className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-2 font-mono text-[11px] text-ink focus:border-accent focus:outline-none resize-y"
                  />
                  <div className="text-[10px] text-ink-muted">
                    Stored locally with 0600 permissions. PreUp/PostUp and OpenVPN shell hooks are stripped automatically.
                  </div>
                </div>
              )}

              {(vpnKind === 'openvpn' ||
                vpnKind === 'protonvpn' ||
                vpnKind === 'socks5-proxy' ||
                vpnKind === 'http-proxy') && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Username (optional)</label>
                    <input
                      type="text"
                      value={vpnAuthUser}
                      onChange={(e) => setVpnAuthUser(e.target.value)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Password (optional)</label>
                    <input
                      type="password"
                      value={vpnAuthPass}
                      onChange={(e) => setVpnAuthPass(e.target.value)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {vpnKind === 'tailscale' && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">
                      Tailscale Exit Node IP / Hostname (optional)
                    </label>
                    <input
                      type="text"
                      value={vpnTailscaleExit}
                      onChange={(e) => setVpnTailscaleExit(e.target.value)}
                      placeholder="e.g. 100.64.0.10 or exit-eu"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-ink-secondary">
                      Expose Llamero port {networkState.appPort} via Tailscale Serve
                    </span>
                    <PillSwitch
                      compact
                      checked={vpnTailscaleServe}
                      ariaLabel="Enable Tailscale Serve"
                      onChange={setVpnTailscaleServe}
                    />
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-border-subtle flex flex-wrap items-center gap-5">
                <PillSwitch
                  compact
                  checked={vpnKillSwitch}
                  label="Kill Switch"
                  onChange={setVpnKillSwitch}
                />
                <PillSwitch
                  compact
                  checked={vpnDnsGuard}
                  label="DNS Leak Guard"
                  onChange={setVpnDnsGuard}
                />
                <PillSwitch
                  compact
                  checked={vpnSplitTunnel}
                  label="Split Tunnel"
                  onChange={setVpnSplitTunnel}
                />
              </div>

              <button
                type="submit"
                disabled={busyAction === 'vpn-create' || !vpnName.trim()}
                className="kinetic-btn w-full inline-flex items-center justify-center gap-1.5 bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Save VPN Profile
              </button>
            </form>

            {/* Saved VPN Profiles */}
            <div className="lg:col-span-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                  <span>Configured VPN Profiles</span>
                  <KineticSlashes size="xs" />
                </h3>
                <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                  {vpn.profiles.length} total
                </span>
              </div>

              {vpn.profiles.length === 0 ? (
                <div className="kinetic-card rounded-sm border border-border-subtle bg-surface p-8 text-center space-y-2">
                  <div className="text-xs font-medium text-ink">No VPN profiles added yet</div>
                  <p className="text-xs text-ink-muted">
                    Import a WireGuard `.conf` (Mullvad, ProtonVPN, IVPN), an OpenVPN `.ovpn`, a Tailscale mesh profile, or a SOCKS5/HTTP proxy.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {vpn.profiles.map((prof) => {
                    const isActive =
                      vpn.runtime.activeProfileId === prof.id &&
                      vpn.runtime.status !== 'disconnected';
                    return (
                      <div
                        key={prof.id}
                        className="kinetic-card rounded-sm border border-border-subtle bg-surface p-4 space-y-2.5 overflow-hidden"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 text-xs">
                              <Network className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                              <span className="font-semibold text-ink truncate">{prof.name}</span>
                              <span aria-hidden="true" className="text-border-strong">·</span>
                              <span className="font-mono text-[11px] text-accent">
                                {VPN_PROVIDER_META[prof.providerKind].label}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-ink-muted truncate pl-5.5">
                              {prof.serverHost
                                ? `${prof.serverHost}:${prof.serverPort}`
                                : prof.providerKind}
                              {prof.region ? ` · ${prof.region}` : ''}
                              {prof.hasConfigFile ? ' · config file stored' : ''}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isActive ? (
                              <button
                                type="button"
                                onClick={() => void handleDisconnectVpn()}
                                className="inline-flex items-center gap-1 rounded-sm border border-status-err/55 bg-status-err/10 px-2.5 py-1 text-xs font-medium text-status-err hover:bg-status-err hover:text-white transition-colors cursor-pointer"
                              >
                                <Square className="h-3 w-3" />
                                Disconnect
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyAction === `vpn-conn-${prof.id}`}
                                onClick={() => void handleConnectVpn(prof.id)}
                                className="kinetic-btn inline-flex items-center gap-1 bg-accent px-3 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover cursor-pointer"
                              >
                                <Play className="h-3 w-3" />
                                Connect
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteVpn(prof.id)}
                              className="p-1.5 rounded-sm border border-transparent text-ink-muted hover:text-status-err hover:border-status-err hover:bg-elevated transition-colors cursor-pointer"
                              title="Delete VPN profile"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-ink-muted pl-5.5">
                          <span>{prof.protocol.toUpperCase()}</span>
                          {prof.killSwitch && (
                            <>
                              <span aria-hidden="true">/</span>
                              <span className="text-status-ok">Kill Switch</span>
                            </>
                          )}
                          {prof.dnsLeakProtection && (
                            <>
                              <span aria-hidden="true">/</span>
                              <span>DNS Leak Guard</span>
                            </>
                          )}
                          {prof.splitTunnelOnly && (
                            <>
                              <span aria-hidden="true">/</span>
                              <span>Split Tunnel</span>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {vpn.runtime.recentLogs.length > 0 && (
                <div className="rounded-sm border border-border-subtle bg-code-bg p-3 font-mono text-[11px] text-ink-secondary max-h-40 overflow-y-auto space-y-0.5">
                  <div className="text-[10px] text-ink-muted pb-1 mb-1 border-b border-border-subtle">
                    VPN Activity Log
                  </div>
                  {vpn.runtime.recentLogs.map((l, i) => (
                    <div key={i} className="whitespace-pre-wrap break-all">
                      {l}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 4: ROUTING POLICY, REMOTE AUTH & HOST DIAGNOSTICS                 */}
      {/* ===================================================================== */}
      {activeTab === 'routing' && (
        <div className="space-y-6 max-w-5xl">
          {/* Remote Access Exposure Mode */}
          <section className="space-y-3">
            <div>
              <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                <Lock className="h-4 w-4 text-accent-secondary" />
                <span>Remote Access Exposure Policy</span>
                <KineticSlashes size="xs" />
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                Choose which encrypted tunnel transports are permitted to reach your Llamero instance.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {(
                [
                  {
                    id: 'localhost',
                    title: 'Localhost Only',
                    desc: 'Accept connections on 127.0.0.1 only.',
                  },
                  {
                    id: 'wireguard',
                    title: 'WireGuard Tunnel',
                    desc: 'Remote access over encrypted wg0 peers.',
                  },
                  {
                    id: 'tor-onion',
                    title: 'Tor Onion Service',
                    desc: 'Zero port-forwarding .onion remote access.',
                  },
                  {
                    id: 'tailscale',
                    title: 'Tailscale Mesh',
                    desc: 'Private tailnet access via Tailscale Serve.',
                  },
                  {
                    id: 'multi-tunnel',
                    title: 'Multi-Tunnel',
                    desc: 'Allow WireGuard, Tor .onion, and Tailscale together.',
                  },
                ] as { id: RemoteAccessMode; title: string; desc: string }[]
              ).map((opt) => {
                const selected = routing.remoteAccessMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void handleUpdateRouting({ remoteAccessMode: opt.id })}
                    className={`kinetic-card text-left rounded-sm border p-3.5 transition-colors cursor-pointer ${
                      selected
                        ? 'border-accent bg-surface'
                        : 'border-border-subtle bg-surface/60 hover:bg-surface hover:border-accent'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold text-ink">
                      <span>{opt.title}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                    </div>
                    <p className="text-[11px] text-ink-muted mt-1 leading-relaxed">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Remote Tunnel Bearer Token Guard */}
          <section className="kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                  <span>Remote Tunnel API Token Guard</span>
                  <KineticSlashes size="xs" />
                </h3>
                <p className="text-xs text-ink-muted leading-relaxed">
                  Require a server-verified <code className="font-mono">Authorization: Bearer</code> token on non-loopback <code className="font-mono">/v1/*</code>, <code className="font-mono">/api/tags</code>, and <code className="font-mono">/api/ps</code> requests arriving over WireGuard, Tor, or VPN. Only the scrypt hash is stored on disk.
                </p>
              </div>
              <PillSwitch
                checked={routing.requireRemoteToken}
                disabled={!routing.remoteTokenConfigured}
                label="Enforce Token"
                ariaLabel="Enforce remote bearer token"
                onChange={(next) => void handleUpdateRouting({ requireRemoteToken: next })}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border-subtle text-xs">
              <div className="font-mono text-ink-secondary">
                {routing.remoteTokenConfigured
                  ? `Active token: ${routing.remoteTokenPrefix}`
                  : 'No remote token generated yet'}
              </div>
              <div className="flex items-center gap-2">
                {routing.remoteTokenConfigured && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeToken()}
                    className="rounded-sm border border-status-err/50 bg-status-err/10 px-3 py-1.5 text-xs font-medium text-status-err hover:bg-status-err hover:text-white transition-colors cursor-pointer"
                  >
                    Revoke Token
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction === 'routing-gen-token'}
                  onClick={() => void handleGenerateToken()}
                  className="kinetic-btn bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover cursor-pointer"
                >
                  {routing.remoteTokenConfigured ? 'Rotate Bearer Token' : 'Generate Bearer Token'}
                </button>
              </div>
            </div>

            {revealedToken && (
              <div className="rounded-sm border border-status-ok/45 bg-status-ok/10 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-status-ok">
                    Copy this token now — it will not be shown again:
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText('bearer', revealedToken, 'remote bearer token')}
                    className="inline-flex items-center gap-1 text-ink hover:text-accent cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy Token
                  </button>
                </div>
                <code className="block font-mono text-[11px] text-ink break-all bg-canvas/80 px-2.5 py-1.5 rounded-sm">
                  {revealedToken}
                </code>
              </div>
            )}
          </section>

          {/* Outbound Traffic Routing */}
          <section className="kinetic-card rounded-sm border border-border-subtle bg-surface p-5 space-y-4">
            <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
              <span>Outbound Traffic Routing</span>
              <KineticSlashes size="xs" />
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(
                [
                  { id: 'direct', label: 'Direct Connection', desc: 'Use host default network route.' },
                  {
                    id: 'tor-socks5',
                    label: `Tor SOCKS5 (:${tor.socksPort})`,
                    desc: 'Route outbound requests through Tor & configured bridges.',
                  },
                  {
                    id: 'active-vpn',
                    label: 'Active VPN Service',
                    desc: 'Route outbound requests through the connected VPN profile.',
                  },
                ] as { id: OutboundProxyMode; label: string; desc: string }[]
              ).map((mode) => {
                const selected = routing.outboundProxyMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => void handleUpdateRouting({ outboundProxyMode: mode.id })}
                    className={`text-left rounded-sm border p-3 transition-colors cursor-pointer ${
                      selected
                        ? 'border-accent bg-elevated/60'
                        : 'border-border-subtle bg-canvas hover:border-accent'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-ink">
                      <span>{mode.label}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-accent" />}
                    </div>
                    <p className="text-[11px] text-ink-muted mt-1">{mode.desc}</p>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-border-subtle">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-ink">Route Hugging Face GGUF Pulls</div>
                  <div className="text-[11px] text-ink-muted">Apply active outbound proxy to model downloads</div>
                </div>
                <PillSwitch
                  compact
                  checked={routing.routeHfDownloadsViaProxy}
                  onChange={(next) =>
                    void handleUpdateRouting({ routeHfDownloadsViaProxy: next })
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-ink">Route Remote Provider APIs</div>
                  <div className="text-[11px] text-ink-muted">Apply active outbound proxy to OAuth/API providers</div>
                </div>
                <PillSwitch
                  compact
                  checked={routing.routeRemoteProvidersViaProxy}
                  onChange={(next) =>
                    void handleUpdateRouting({ routeRemoteProvidersViaProxy: next })
                  }
                />
              </div>
            </div>
          </section>

          {/* Host Networking Binary Matrix */}
          <section className="space-y-2.5">
            <h3 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
              <span>Host Networking Tooling</span>
              <KineticSlashes size="xs" />
            </h3>
            <div className="kinetic-card rounded-sm border border-border-subtle bg-surface overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border-subtle text-[11px] text-ink-muted">
                    <th className="py-2.5 px-4 font-medium">Binary</th>
                    <th className="py-2.5 px-4 font-medium">Role</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium">Path / Version</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle font-mono text-[11px]">
                  {[
                    { name: 'wg', role: 'WireGuard CLI & live stats', bin: hostTools.wg },
                    { name: 'wg-quick', role: 'WireGuard interface manager', bin: hostTools.wgQuick },
                    { name: 'tor', role: 'Tor daemon & Onion Service', bin: hostTools.tor },
                    { name: 'obfs4proxy', role: 'obfs4 & meek_lite bridges', bin: hostTools.obfs4proxy },
                    { name: 'snowflake-client', role: 'Snowflake WebRTC bridges', bin: hostTools.snowflakeClient },
                    { name: 'webtunnel-client', role: 'WebTunnel HTTPS bridges', bin: hostTools.webtunnelClient },
                    { name: 'openvpn', role: 'OpenVPN / ProtonVPN tunnels', bin: hostTools.openvpn },
                    { name: 'tailscale', role: 'Tailscale / Headscale mesh', bin: hostTools.tailscale },
                    { name: 'mullvad', role: 'Mullvad VPN daemon CLI', bin: hostTools.mullvad },
                  ].map((row) => (
                    <tr key={row.name} className="hover:bg-elevated/40">
                      <td className="py-2 px-4 text-ink font-semibold">{row.name}</td>
                      <td className="py-2 px-4 font-sans text-ink-secondary">{row.role}</td>
                      <td className="py-2 px-4">
                        <span className={row.bin.found ? 'text-status-ok' : 'text-ink-muted'}>
                          {row.bin.found ? 'Installed' : 'Not detected'}
                        </span>
                      </td>
                      <td className="py-2 px-4 text-ink-muted truncate max-w-[300px]">
                        {row.bin.found ? row.bin.version || row.bin.path : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Peer QR & Client Config Modal */}
      {peerBundle && (
        <WireGuardPeerModal bundle={peerBundle} onClose={() => setPeerBundle(null)} />
      )}

      {/* Export Preview Modal (wg0.conf / systemd unit / torrc) */}
      {exportPreview && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Export ${exportPreview.filename}`}
        >
          <div className="w-full max-w-2xl rounded-sm border border-border-strong bg-surface shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-border-subtle flex items-center justify-between">
              <div className="flex items-center gap-2 font-mono text-xs text-ink">
                <FileCode2 className="h-4 w-4 text-accent-secondary" />
                <span>{exportPreview.filename}</span>
              </div>
              <button
                type="button"
                onClick={() => setExportPreview(null)}
                className="p-1.5 rounded-sm border border-transparent text-ink-muted hover:text-ink hover:border-accent hover:bg-elevated transition-colors cursor-pointer"
                aria-label="Close export preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <pre className="rounded-sm border border-border-subtle bg-code-bg p-3.5 font-mono text-[11px] text-ink-secondary overflow-auto max-h-96 leading-relaxed">
                {exportPreview.content}
              </pre>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void copyText('export', exportPreview.content, exportPreview.filename)
                  }
                  className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink-secondary hover:text-ink hover:border-accent cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([exportPreview.content], {
                      type: 'text/plain;charset=utf-8',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = exportPreview.filename;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    URL.revokeObjectURL(url);
                  }}
                  className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
