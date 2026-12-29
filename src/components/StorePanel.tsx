import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Globe,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  StoreCatalogEntry,
  StoreCatalogSnapshot,
  StoreInspectResponse,
  StorePackageKind,
  StoreRegistryConfig,
  StoreRiskLevel,
} from '../../shared/storeTypes';

interface StorePanelProps {
  onToast: (msg: string, tone?: 'info' | 'error') => void;
  onCatalogMutated?: () => Promise<void> | void;
}

type StoreFilter = 'all' | StorePackageKind | 'installed';

function riskBadgeClass(risk: StoreRiskLevel): string {
  if (risk === 'high') return 'border-status-err/60 bg-status-err/10 text-status-err';
  if (risk === 'medium') return 'border-status-warn/60 bg-status-warn/10 text-status-warn';
  return 'border-status-ok/60 bg-status-ok/10 text-status-ok';
}

function kindLabel(kind: StorePackageKind): string {
  switch (kind) {
    case 'mcp':
      return 'MCP';
    case 'plugin':
      return 'Plugin';
    case 'tool':
      return 'Tool';
    case 'persona':
      return 'Persona';
  }
}

export function StorePanel({ onToast, onCatalogMutated }: StorePanelProps) {
  const [catalog, setCatalog] = useState<StoreCatalogSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StoreFilter>('all');

  // Pre-install review modal state
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [inspection, setInspection] = useState<StoreInspectResponse | null>(null);
  const [installing, setInstalling] = useState(false);
  const [enableMcpImmediately, setEnableMcpImmediately] = useState(false);
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);

  // Custom registries manager
  const [showRegistries, setShowRegistries] = useState(false);
  const [newRegName, setNewRegName] = useState('');
  const [newRegUrl, setNewRegUrl] = useState('');
  const [savingRegistries, setSavingRegistries] = useState(false);

  const readJsonSafe = async (res: Response): Promise<Record<string, unknown>> => {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { error: text.slice(0, 200) };
    }
  };

  const loadCatalog = async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await fetch(forceRefresh ? '/api/store/refresh' : '/api/store/catalog', {
        method: forceRefresh ? 'POST' : 'GET',
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        throw new Error(
          typeof data.error === 'string' ? data.error : 'Failed to load llamero-store catalog.'
        );
      }
      setCatalog(data as unknown as StoreCatalogSnapshot);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not load store catalog', 'error');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadCatalog(false);
  }, []);

  const filteredPackages = useMemo(() => {
    if (!catalog) return [];
    const q = search.trim().toLowerCase();
    return catalog.packages.filter((pkg) => {
      if (filter === 'installed' && !pkg.installed) return false;
      if (filter !== 'all' && filter !== 'installed' && pkg.kind !== filter) return false;
      if (!q) return true;
      return (
        pkg.id.toLowerCase().includes(q) ||
        pkg.name.toLowerCase().includes(q) ||
        pkg.description.toLowerCase().includes(q) ||
        pkg.author.toLowerCase().includes(q) ||
        pkg.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [catalog, filter, search]);

  const handleInspect = async (pkg: StoreCatalogEntry) => {
    setInspectingId(pkg.id);
    setEnableMcpImmediately(false);
    try {
      const res = await fetch('/api/store/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId: pkg.id, registryId: pkg.registryId }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Could not inspect package.');
      }
      setInspection(data as unknown as StoreInspectResponse);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Package inspection failed', 'error');
    } finally {
      setInspectingId(null);
    }
  };

  const handleConfirmInstall = async () => {
    if (!inspection || inspection.audit.blocked) return;
    setInstalling(true);
    try {
      const res = await fetch('/api/store/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageId: inspection.manifest.id,
          registryId: inspection.registryId,
          stagingId: inspection.stagingId,
          enableMcpImmediately,
        }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Installation failed.');
      }
      if (data.catalog) setCatalog(data.catalog as StoreCatalogSnapshot);
      onToast(`Installed ${inspection.manifest.name} v${inspection.manifest.version}`);
      setInspection(null);
      await onCatalogMutated?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Install failed', 'error');
    } finally {
      setInstalling(false);
    }
  };

  const handleUninstall = async (pkg: StoreCatalogEntry) => {
    setUninstallingId(pkg.id);
    try {
      const res = await fetch(`/api/store/installed/${encodeURIComponent(pkg.id)}`, {
        method: 'DELETE',
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Uninstall failed.');
      }
      if (data.catalog) setCatalog(data.catalog as StoreCatalogSnapshot);
      onToast(`Uninstalled ${pkg.name}`);
      await onCatalogMutated?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Uninstall failed', 'error');
    } finally {
      setUninstallingId(null);
    }
  };

  const handleSaveRegistries = async (nextList: StoreRegistryConfig[]) => {
    setSavingRegistries(true);
    try {
      const res = await fetch('/api/store/registries', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registries: nextList }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Could not save registries.');
      }
      if (data.catalog) setCatalog(data.catalog as StoreCatalogSnapshot);
      onToast('Updated llamero-store registries');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update registries', 'error');
    } finally {
      setSavingRegistries(false);
    }
  };

  const handleAddRegistry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catalog || !newRegUrl.trim()) return;
    const name = newRegName.trim() || 'Community Registry';
    const baseId =
      name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || `registry-${catalog.registries.length + 1}`;
    const existingIds = new Set(catalog.registries.map((r) => r.id));
    let id = baseId;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    await handleSaveRegistries([
      ...catalog.registries,
      { id, name, url: newRegUrl.trim(), enabled: true },
    ]);
    setNewRegName('');
    setNewRegUrl('');
  };

  const FILTERS: Array<{ id: StoreFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'plugin', label: 'Plugins' },
    { id: 'mcp', label: 'MCPs' },
    { id: 'tool', label: 'Tools' },
    { id: 'persona', label: 'Personas' },
    { id: 'installed', label: `Installed (${catalog?.installed.length || 0})` },
  ];

  return (
    <div className="space-y-4">
      {/* Search, Filters & Registry Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="h-3.5 w-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search community plugins, MCPs, tools, personas..."
            className="w-full rounded-sm border border-border-strong bg-canvas pl-8 pr-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-2.5 py-1 rounded-sm border text-[11px] font-medium transition-colors cursor-pointer ${
                filter === f.id
                  ? 'border-accent bg-accent-soft/60 text-ink'
                  : 'border-border-subtle bg-canvas text-ink-secondary hover:border-border-strong'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowRegistries((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              showRegistries
                ? 'border-accent bg-accent-soft/60 text-ink'
                : 'border-border-strong bg-canvas text-ink-secondary hover:border-accent hover:text-ink'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            Registries ({catalog?.registries.filter((r) => r.enabled).length || 0})
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadCatalog(true)}
            className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:border-accent hover:text-ink disabled:opacity-45 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Offline / Starter Catalog Info */}
      {catalog?.offlineFallback && (
        <div className="rounded-sm border border-border-subtle bg-surface px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-ink-secondary">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-accent shrink-0" />
            <span>
              Showing built-in curated starter catalog (remote registry offline or unpublished). You can install starter packages now or add a custom community registry URL.
            </span>
          </div>
        </div>
      )}

      {/* Custom Registries Panel */}
      {showRegistries && catalog && (
        <div className="rounded-sm border border-border-strong bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold text-ink">Federated Store Registries</h3>
              <p className="text-[11px] text-ink-muted">
                Stored in <code className="font-mono">llamero.jsonc</code>. Supports HTTPS GitHub raw indexes and local <code className="font-mono">file://</code> registries.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowRegistries(false)}
              className="p-1 text-ink-muted hover:text-ink cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            {catalog.registries.map((reg) => (
              <div
                key={reg.id}
                className="flex items-center justify-between gap-3 rounded-sm border border-border-subtle bg-canvas px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink">{reg.name}</span>
                    {reg.official && (
                      <span className="font-mono text-[10px] text-accent">official</span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-ink-muted truncate">{reg.url}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reg.enabled}
                      disabled={savingRegistries}
                      onChange={() =>
                        void handleSaveRegistries(
                          catalog.registries.map((r) =>
                            r.id === reg.id ? { ...r, enabled: !r.enabled } : r
                          )
                        )
                      }
                      className="accent-accent"
                    />
                    Enabled
                  </label>
                  {!reg.official && (
                    <button
                      type="button"
                      disabled={savingRegistries}
                      onClick={() =>
                        void handleSaveRegistries(catalog.registries.filter((r) => r.id !== reg.id))
                      }
                      className="p-1 text-ink-muted hover:text-status-err cursor-pointer"
                      title="Remove registry"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddRegistry} className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1">
            <input
              type="text"
              value={newRegName}
              onChange={(e) => setNewRegName(e.target.value)}
              placeholder="Registry name (e.g. Team Plugins)"
              className="sm:col-span-4 rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              value={newRegUrl}
              onChange={(e) => setNewRegUrl(e.target.value)}
              placeholder="https://.../registry.json or file:///path/to/registry.json"
              className="sm:col-span-6 rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingRegistries || !newRegUrl.trim()}
              className="sm:col-span-2 kinetic-btn inline-flex items-center justify-center gap-1 bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </form>
        </div>
      )}

      {/* Package Grid */}
      {loading ? (
        <div className="py-12 text-center text-xs text-ink-muted">Loading llamero-store catalog...</div>
      ) : filteredPackages.length === 0 ? (
        <div className="rounded-sm border border-border-subtle bg-surface py-12 text-center space-y-1">
          <Package className="h-5 w-5 text-ink-muted mx-auto" />
          <div className="text-xs font-medium text-ink">No matching packages</div>
          <div className="text-[11px] text-ink-muted">
            Try clearing your search filter or adding a community registry.
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {filteredPackages.map((pkg) => (
            <div
              key={`${pkg.registryId}:${pkg.id}`}
              className="rounded-sm border border-border-subtle bg-surface p-4 flex flex-col justify-between gap-3 hover:border-border-strong transition-colors"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold text-ink truncate">{pkg.name}</span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-sm border border-border-subtle bg-canvas text-ink-secondary">
                        {kindLabel(pkg.kind)}
                      </span>
                      {pkg.trustTier === 'official' || pkg.verified ? (
                        <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-status-ok">
                          <ShieldCheck className="h-3 w-3" />
                          {pkg.trustTier === 'official' ? 'official' : 'verified'}
                        </span>
                      ) : (
                        <span className="font-mono text-[10px] text-ink-muted">community</span>
                      )}
                    </div>
                    <div className="font-mono text-[10px] text-ink-muted mt-0.5 tabular-nums">
                      {pkg.id} · v{pkg.version} · {pkg.license} · @{pkg.author}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-ink-secondary leading-relaxed line-clamp-3">
                  {pkg.description}
                </p>

                {pkg.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {pkg.tags.slice(0, 5).map((tag) => (
                      <span
                        key={tag}
                        className="font-mono text-[10px] text-ink-muted bg-canvas px-1.5 py-0.5 rounded-sm"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-border-subtle">
                {pkg.sourceUrl ? (
                  <a
                    href={pkg.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-ink-muted hover:text-accent"
                  >
                    Source
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ) : (
                  <span className="font-mono text-[10px] text-ink-muted">{pkg.registryName}</span>
                )}

                <div className="flex items-center gap-1.5">
                  {pkg.installed ? (
                    <>
                      {pkg.updateAvailable ? (
                        <button
                          type="button"
                          disabled={inspectingId === pkg.id}
                          onClick={() => void handleInspect(pkg)}
                          className="kinetic-btn inline-flex items-center gap-1 bg-accent px-2.5 py-1 text-[11px] font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                        >
                          <Download className="h-3 w-3" />
                          Update
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-status-ok px-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Installed
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={uninstallingId === pkg.id}
                        onClick={() => void handleUninstall(pkg)}
                        className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-canvas px-2 py-1 text-[11px] text-ink-muted hover:text-status-err hover:border-status-err/60 disabled:opacity-45 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={inspectingId === pkg.id}
                      onClick={() => void handleInspect(pkg)}
                      className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-2.5 py-1 text-[11px] font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                    >
                      <Download className="h-3 w-3" />
                      {inspectingId === pkg.id ? 'Scanning...' : 'Inspect & Install'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pre-Install Security Review Modal */}
      {inspection && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-xl rounded-sm border border-border-strong bg-surface shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-4 py-3 border-b border-border-subtle flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-accent shrink-0" />
                  <h3 className="text-sm font-semibold text-ink truncate">
                    Pre-Install Security Review — {inspection.manifest.name}
                  </h3>
                </div>
                <div className="font-mono text-[11px] text-ink-muted mt-0.5 tabular-nums">
                  {inspection.manifest.id} · v{inspection.manifest.version} · {inspection.manifest.license} · @{inspection.manifest.author}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspection(null)}
                className="p-1 text-ink-muted hover:text-ink cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* Risk + Integrity Row */}
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span
                  className={`px-2 py-0.5 rounded-sm border uppercase font-semibold ${riskBadgeClass(
                    inspection.audit.riskLevel
                  )}`}
                >
                  Risk: {inspection.audit.riskLevel}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-sm border ${
                    inspection.audit.sha256Verified
                      ? 'border-status-ok/50 text-status-ok bg-status-ok/10'
                      : 'border-status-err/50 text-status-err bg-status-err/10'
                  }`}
                >
                  {inspection.audit.sha256Verified ? 'SHA-256 Verified' : 'SHA-256 Mismatch'}
                </span>
                <span className="text-ink-muted truncate" title={inspection.audit.computedSha256}>
                  sha256:{inspection.audit.computedSha256.slice(0, 14)}…
                </span>
              </div>

              {inspection.audit.blocked && (
                <div className="rounded-sm border border-status-err bg-status-err/10 p-3 flex items-start gap-2 text-status-err">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Installation Blocked</div>
                    <div className="text-[11px] mt-0.5">
                      {inspection.audit.blockReason || 'Package failed mandatory integrity or path-safety verification.'}
                    </div>
                  </div>
                </div>
              )}

              {/* Target Path & Files */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-ink-secondary">Install Target &amp; Files</div>
                <div className="rounded-sm border border-border-subtle bg-canvas p-2.5 font-mono text-[11px] space-y-1">
                  <div className="text-ink truncate">{inspection.audit.targetPath}</div>
                  {inspection.audit.files.map((f) => (
                    <div key={f.path} className="flex items-center justify-between text-ink-muted">
                      <span>{f.path}</span>
                      <span className="tabular-nums">{f.bytes.toLocaleString()} B</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Security Findings */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-ink-secondary">
                  Static Security Audit ({inspection.audit.findings.length} finding
                  {inspection.audit.findings.length === 1 ? '' : 's'})
                </div>
                {inspection.audit.findings.length === 0 ? (
                  <div className="rounded-sm border border-status-ok/40 bg-status-ok/5 px-3 py-2 text-[11px] text-status-ok flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    No shell-spawn, outbound network, credential-path, or obfuscation patterns detected.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {inspection.audit.findings.map((f, idx) => (
                      <div
                        key={idx}
                        className="rounded-sm border border-border-subtle bg-canvas p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                          <span className="inline-flex items-center gap-1 text-ink">
                            <AlertTriangle className="h-3 w-3 text-status-warn" />
                            {f.file}
                            {f.line ? `:${f.line}` : ''} ({f.category})
                          </span>
                          <span className="uppercase text-ink-muted">{f.severity}</span>
                        </div>
                        <div className="text-[11px] text-ink-secondary">{f.message}</div>
                        {f.snippet && (
                          <pre className="font-mono text-[10px] text-ink-muted bg-surface px-2 py-1 rounded-sm overflow-x-auto">
                            {f.snippet}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* MCP Safe-Default Opt-In */}
              {inspection.manifest.kind === 'mcp' && !inspection.audit.blocked && (
                <label className="flex items-start gap-2 rounded-sm border border-border-subtle bg-canvas p-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableMcpImmediately}
                    onChange={(e) => setEnableMcpImmediately(e.target.checked)}
                    className="mt-0.5 accent-accent"
                  />
                  <span className="text-[11px] text-ink-secondary">
                    Enable MCP server immediately in <code className="font-mono">llamero.jsonc</code>
                    <span className="block text-[10px] text-ink-muted">
                      Leave unchecked to install disabled first so you can review its config under the MCP Servers tab.
                    </span>
                  </span>
                </label>
              )}
            </div>

            <div className="px-4 py-3 border-t border-border-subtle flex items-center justify-end gap-2 bg-canvas/40">
              <button
                type="button"
                onClick={() => setInspection(null)}
                className="rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={installing || inspection.audit.blocked}
                onClick={() => void handleConfirmInstall()}
                className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {installing ? 'Installing...' : 'Confirm & Install'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
