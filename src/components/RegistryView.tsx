import React, { useMemo, useState } from 'react';
import {
  Play,
  Square,
  SlidersHorizontal,
  Trash2,
  Copy,
  Check,
  Search,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  RefreshCw,
  CloudDownload,
  Plus,
} from 'lucide-react';
import type {
  DaemonConfig,
  LocalGgufFile,
  ModelEntry,
  RuntimeStatus,
} from '../../shared/types';
import {
  buildClientCommandPreview,
  formatBytes,
  formatCtx,
  formatKeepAlive,
  summarizeAdvancedFlags,
} from '../utils/format';

export interface LocalScanResult {
  modelsDir: string;
  resolvedDir: string;
  exists: boolean;
  files: LocalGgufFile[];
}

interface RegistryViewProps {
  config: DaemonConfig;
  status: RuntimeStatus;
  localScan: LocalScanResult | null;
  onRescanLocal: () => Promise<void>;
  onUpdateModelsDir: (dir: string) => Promise<void>;
  onRegisterLocalFile: (file: LocalGgufFile) => void;
  onEditModel: (model: ModelEntry) => void;
  onDuplicateModel: (model: ModelEntry) => void;
  onCreateModel: () => void;
  onDeleteModel: (alias: string) => Promise<void>;
  onLoadModel: (alias: string) => Promise<void>;
  onUnloadActive: () => Promise<void>;
  onOpenHuggingFace: () => void;
}

export function RegistryView({
  config,
  status,
  localScan,
  onRescanLocal,
  onUpdateModelsDir,
  onRegisterLocalFile,
  onEditModel,
  onDuplicateModel,
  onCreateModel,
  onDeleteModel,
  onLoadModel,
  onUnloadActive,
  onOpenHuggingFace,
}: RegistryViewProps) {
  const [viewTab, setViewTab] = useState<'configured' | 'local'>('configured');
  const [search, setSearch] = useState('');
  const [copiedAlias, setCopiedAlias] = useState<string | null>(null);
  const [expandedAlias, setExpandedAlias] = useState<string | null>(null);
  const [pendingAlias, setPendingAlias] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const [dirInput, setDirInput] = useState(config.modelsDir);
  const [scanning, setScanning] = useState(false);

  const models = useMemo(() => Object.values(config.models), [config.models]);
  const localFiles = localScan?.files || [];

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.alias.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        (m.hfRepo && m.hfRepo.toLowerCase().includes(q)) ||
        m.ggufPath.toLowerCase().includes(q) ||
        (m.architecture && m.architecture.toLowerCase().includes(q))
    );
  }, [models, search]);

  const handleLoad = async (alias: string) => {
    setPendingAlias(alias);
    try {
      await onLoadModel(alias);
    } finally {
      setPendingAlias(null);
    }
  };

  const handleCopyCmd = async (model: ModelEntry) => {
    const cmd = buildClientCommandPreview(config, model);
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedAlias(model.alias);
      setTimeout(() => setCopiedAlias(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleSaveAndScanDir = async (e: React.FormEvent) => {
    e.preventDefault();
    setScanning(true);
    try {
      if (dirInput.trim() && dirInput.trim() !== config.modelsDir) {
        await onUpdateModelsDir(dirInput.trim());
      }
      await onRescanLocal();
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Focused View Switcher + Search / Directory Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-elevated p-0.5 self-start">
          <button
            type="button"
            onClick={() => setViewTab('configured')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              viewTab === 'configured'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Configured ({models.length})
          </button>
          <button
            type="button"
            onClick={() => setViewTab('local')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              viewTab === 'local'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Local .gguf Folder ({localFiles.length})
          </button>
        </div>

        {viewTab === 'configured' ? (
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter models..."
              className="w-full rounded-lg border border-border-strong bg-surface pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
          </div>
        ) : (
          <form onSubmit={handleSaveAndScanDir} className="flex items-center gap-2">
            <input
              type="text"
              value={dirInput}
              onChange={(e) => setDirInput(e.target.value)}
              placeholder="./models or /path/to/gguf"
              className="w-56 sm:w-64 rounded-lg border border-border-strong bg-surface px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
            {window.llamadDesktop?.isDesktop && (
              <button
                type="button"
                onClick={async () => {
                  const picked = await window.llamadDesktop?.pickDirectory(dirInput);
                  if (picked) {
                    setDirInput(picked);
                    setScanning(true);
                    try {
                      await onUpdateModelsDir(picked);
                      await onRescanLocal();
                    } finally {
                      setScanning(false);
                    }
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap"
              >
                Browse
              </button>
            )}
            <button
              type="submit"
              disabled={scanning}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              {dirInput.trim() !== config.modelsDir ? 'Set & Scan' : 'Scan'}
            </button>
          </form>
        )}
      </div>

      {/* Configured Models Table */}
      {viewTab === 'configured' ? (
        <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
          {filteredModels.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-ink">No models found</p>
              <p className="mt-1 text-xs text-ink-muted">
                Add a model preset or pull a quantized GGUF from Hugging Face.
              </p>
              <button
                type="button"
                onClick={onCreateModel}
                className="mt-4 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover transition-colors"
              >
                Add Model
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border-subtle text-xs font-medium text-ink-muted">
                    <th className="py-3 pl-5 pr-3">Model</th>
                    <th className="py-3 px-3">Offload & Context</th>
                    <th className="py-3 px-3">Custom Flags</th>
                    <th className="py-3 px-3 text-right">Keep-Alive</th>
                    <th className="py-3 pl-3 pr-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle text-sm">
                  {filteredModels.map((model) => {
                    const isRunning = status.activeAlias === model.alias && status.state === 'running';
                    const isStarting =
                      (status.targetAlias === model.alias && status.state === 'starting') ||
                      pendingAlias === model.alias;
                    const advFlags = summarizeAdvancedFlags(model);
                    const isExpanded = expandedAlias === model.alias;

                    return (
                      <React.Fragment key={model.alias}>
                        <tr className={`transition-colors ${isRunning ? 'bg-accent-soft/40' : 'hover:bg-elevated/50'}`}>
                          <td className="py-3.5 pl-5 pr-3 align-middle">
                            <div className="flex items-start gap-2">
                              <button
                                type="button"
                                onClick={() => setExpandedAlias(isExpanded ? null : model.alias)}
                                className="mt-0.5 text-ink-muted hover:text-ink-secondary transition-colors"
                                aria-label="Toggle command preview"
                                title="View full llama-server command"
                              >
                                {isExpanded ? (
                                  <ChevronUp className="h-4 w-4" />
                                ) : (
                                  <ChevronDown className="h-4 w-4" />
                                )}
                              </button>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-sm font-semibold text-ink">
                                    {model.alias}
                                  </span>
                                  {isRunning && (
                                    <span className="text-xs font-medium text-status-ok">Active</span>
                                  )}
                                  {isStarting && (
                                    <span className="text-xs font-medium text-status-warn">Starting...</span>
                                  )}
                                </div>
                                <div className="mt-0.5 font-mono text-xs text-ink-muted truncate max-w-[260px]">
                                  {model.source === 'huggingface'
                                    ? `${model.hfRepo}${model.hfQuant ? `:${model.hfQuant}` : ''}`
                                    : model.ggufPath}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-3.5 px-3 align-middle font-mono text-xs text-ink-secondary tabular-nums whitespace-nowrap">
                            <div>-ngl {model.llamaArgs.ngl} · {formatCtx(model.llamaArgs.ctxSize)} ctx</div>
                            <div className="mt-0.5 text-ink-muted">
                              {formatBytes(model.sizeBytes)} · KV {model.llamaArgs.cacheTypeK}
                            </div>
                          </td>

                          <td className="py-3.5 px-3 align-middle text-xs max-w-xs">
                            {advFlags.length > 0 ? (
                              <span className="font-mono text-ink-secondary">
                                {advFlags.join(' · ')}
                              </span>
                            ) : (
                              <span className="text-ink-muted">—</span>
                            )}
                          </td>

                          <td className="py-3.5 px-3 align-middle text-right font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap">
                            {formatKeepAlive(model.keepAliveSec)}
                          </td>

                          <td className="py-3.5 pl-3 pr-5 align-middle text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {isRunning ? (
                                <button
                                  type="button"
                                  onClick={() => void onUnloadActive()}
                                  className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:border-status-err hover:text-status-err transition-colors"
                                >
                                  <Square className="h-3 w-3" />
                                  Unload
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isStarting}
                                  onClick={() => void handleLoad(model.alias)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-50 transition-colors"
                                >
                                  <Play className="h-3 w-3" />
                                  {status.activeAlias && status.activeAlias !== model.alias ? 'Switch' : 'Load'}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => onEditModel(model)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors"
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                Flags
                              </button>

                              {confirmDelete === model.alias ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDelete(null);
                                    void onDeleteModel(model.alias);
                                  }}
                                  className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-700 transition-colors"
                                >
                                  Remove
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDelete(model.alias)}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-status-err/10 hover:text-status-err transition-colors"
                                  title="Delete preset"
                                  aria-label={`Delete ${model.alias}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-elevated/60">
                            <td colSpan={5} className="px-5 py-3.5 border-t border-border-subtle">
                              <div className="flex items-center justify-between gap-4 mb-2">
                                <span className="text-xs text-ink-muted">
                                  {model.description || 'Resolved llama-server command'}
                                </span>
                                <div className="flex items-center gap-3 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => onDuplicateModel(model)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary hover:text-ink"
                                  >
                                    <CopyPlus className="h-3.5 w-3.5" />
                                    Duplicate
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyCmd(model)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary hover:text-ink"
                                  >
                                    {copiedAlias === model.alias ? (
                                      <Check className="h-3.5 w-3.5 text-status-ok" />
                                    ) : (
                                      <Copy className="h-3.5 w-3.5" />
                                    )}
                                    {copiedAlias === model.alias ? 'Copied' : 'Copy command'}
                                  </button>
                                </div>
                              </div>
                              <div className="font-mono text-xs text-ink bg-code-bg rounded-lg px-3.5 py-2.5 overflow-x-auto whitespace-pre-wrap break-all">
                                {buildClientCommandPreview(config, model)}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        /* Local .gguf Folder Scanner Tab */
        <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
          {localFiles.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-3">
              <div className="text-sm font-medium text-ink">
                No <code className="font-mono">.gguf</code> files in{' '}
                <code className="font-mono text-ink-secondary">{localScan?.resolvedDir || config.modelsDir}</code>
              </div>
              <p className="text-xs text-ink-muted max-w-md mx-auto">
                Point the folder path above to where your weights live and click Scan, or pull a model from Hugging Face.
              </p>
              <button
                type="button"
                onClick={onOpenHuggingFace}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover"
              >
                <CloudDownload className="h-3.5 w-3.5" />
                Browse Hugging Face
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border-subtle text-ink-muted">
                    <th className="py-3 pl-5 pr-3 font-medium">File</th>
                    <th className="py-3 px-3 font-medium">Quant</th>
                    <th className="py-3 px-3 text-right font-medium">Size</th>
                    <th className="py-3 px-3 text-right font-medium">Est. VRAM</th>
                    <th className="py-3 px-3 font-medium">Status</th>
                    <th className="py-3 pl-3 pr-5 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {localFiles.map((file) => {
                    const firstRegistered = file.registeredAliases[0]
                      ? config.models[file.registeredAliases[0]]
                      : null;
                    return (
                      <tr key={file.absolutePath} className="hover:bg-elevated/50">
                        <td className="py-3 pl-5 pr-3">
                          <div className="font-mono font-medium text-ink">{file.filename}</div>
                          <div className="font-mono text-[11px] text-ink-muted">{file.relativePath}</div>
                        </td>
                        <td className="py-3 px-3 font-mono text-ink-secondary whitespace-nowrap">
                          {file.quant}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-ink-secondary tabular-nums whitespace-nowrap">
                          {formatBytes(file.sizeBytes)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-ink-secondary tabular-nums whitespace-nowrap">
                          ~{file.estimatedVramGb} GB
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {file.registeredAliases.length > 0 ? (
                            <span className="text-status-ok font-medium font-mono">
                              {file.registeredAliases.join(', ')}
                            </span>
                          ) : (
                            <span className="text-ink-muted">Unregistered</span>
                          )}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                          {firstRegistered ? (
                            <button
                              type="button"
                              onClick={() => onEditModel(firstRegistered)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated"
                            >
                              <SlidersHorizontal className="h-3 w-3" />
                              Flags
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onRegisterLocalFile(file)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover"
                            >
                              <Plus className="h-3 w-3" />
                              Register
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
