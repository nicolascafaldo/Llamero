import React, { useEffect, useState } from 'react';
import {
  Search,
  Download,
  X,
  ArrowRight,
  RefreshCw,
  SlidersHorizontal,
  Play,
} from 'lucide-react';
import type {
  DaemonConfig,
  HfGgufFile,
  HfModelSummary,
  HostEnvironmentInfo,
  ModelEntry,
  PullJob,
  PullMethod,
} from '../../shared/types';
import { formatBytes, formatCount } from '../utils/format';
import { KineticSlashes } from './LlameroMark';

interface HfFileWithAlias extends HfGgufFile {
  suggestedAlias: string;
}

interface HuggingFaceViewProps {
  config: DaemonConfig;
  pulls: PullJob[];
  hostInfo: HostEnvironmentInfo;
  onStartPull: (payload: {
    repoId: string;
    filePath: string;
    quant: string;
    alias: string;
    method: PullMethod;
    sizeBytes: number;
  }) => Promise<void>;
  onCancelPull: (id: string) => Promise<void>;
  onEditModel: (model: ModelEntry) => void;
  onLoadModel: (alias: string) => Promise<void>;
  onOpenRegistry: () => void;
}

const QUICK_SEARCHES = ['Qwen3', 'DeepSeek-R1', 'Gemma 3', 'Llama 3.3', 'Mistral Small'];

export function HuggingFaceView({
  config,
  pulls,
  hostInfo,
  onStartPull,
  onCancelPull,
  onEditModel,
  onLoadModel,
  onOpenRegistry,
}: HuggingFaceViewProps) {
  const [query, setQuery] = useState('Qwen3');
  const [sort, setSort] = useState<'downloads' | 'likes' | 'lastModified'>('downloads');
  const [results, setResults] = useState<HfModelSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [directRepoInput, setDirectRepoInput] = useState('');
  const [files, setFiles] = useState<HfFileWithAlias[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  const [pullMethod, setPullMethod] = useState<PullMethod>('hf-flag');
  const [aliasOverrides, setAliasOverrides] = useState<Record<string, string>>({});
  const [submittingPath, setSubmittingPath] = useState<string | null>(null);

  const runSearch = async (q: string, s: 'downloads' | 'likes' | 'lastModified') => {
    setSearching(true);
    setSearchError(null);
    try {
      const params = new URLSearchParams({ q, sort: s });
      const res = await fetch(`/api/hf/search?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Search failed');
      setResults(data.models || []);
      if (data.models?.length > 0 && !selectedRepo) {
        void inspectRepo(data.models[0].id);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Failed to query Hugging Face Hub.');
    } finally {
      setSearching(false);
    }
  };

  const inspectRepo = async (repoId: string) => {
    const cleaned = repoId.trim();
    if (!cleaned) return;
    setSelectedRepo(cleaned);
    setLoadingFiles(true);
    setFilesError(null);
    setFiles([]);
    try {
      const res = await fetch(`/api/hf/files?repo=${encodeURIComponent(cleaned)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not inspect repo files');
      const nextFiles = (data.files || []) as HfFileWithAlias[];
      setFiles(nextFiles);
      const nextAliases: Record<string, string> = {};
      for (const f of nextFiles) {
        nextAliases[f.path] = f.suggestedAlias;
      }
      setAliasOverrides(nextAliases);
    } catch (err) {
      setFilesError(err instanceof Error ? err.message : 'Could not load GGUF files.');
    } finally {
      setLoadingFiles(false);
    }
  };

  useEffect(() => {
    void runSearch('Qwen3', 'downloads');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePull = async (file: HfFileWithAlias) => {
    if (!selectedRepo) return;
    setSubmittingPath(file.path);
    try {
      await onStartPull({
        repoId: selectedRepo,
        filePath: file.path,
        quant: file.quant,
        alias: aliasOverrides[file.path] || file.suggestedAlias,
        method: pullMethod,
        sizeBytes: file.sizeBytes,
      });
    } finally {
      setSubmittingPath(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Clean Search & Strategy Bar */}
      <section className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query, sort);
            }}
            className="flex flex-1 gap-2 max-w-2xl"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search GGUF models on Hugging Face..."
                className="w-full rounded-sm border border-border-subtle bg-surface pl-9 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>

            <select
              value={sort}
              onChange={(e) => {
                const next = e.target.value as 'downloads' | 'likes' | 'lastModified';
                setSort(next);
                void runSearch(query, next);
              }}
              className="rounded-sm border border-border-subtle bg-surface px-2.5 py-1.5 text-xs text-ink-secondary focus:border-accent focus:outline-none"
            >
              <option value="downloads">Downloads</option>
              <option value="likes">Likes</option>
              <option value="lastModified">Updated</option>
            </select>

            <button
              type="submit"
              disabled={searching}
              className="kinetic-btn bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {searching ? 'Searching...' : 'Search'}
            </button>
          </form>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (directRepoInput.trim()) void inspectRepo(directRepoInput);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={directRepoInput}
              onChange={(e) => setDirectRepoInput(e.target.value)}
              placeholder="owner/repo"
              className="w-44 rounded-sm border border-border-subtle bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-sm border border-border-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors whitespace-nowrap"
            >
              Inspect
            </button>
          </form>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5 flex-wrap">
            {QUICK_SEARCHES.map((term, idx) => (
              <React.Fragment key={term}>
                {idx > 0 && <span aria-hidden="true" className="text-accent/45 font-mono text-[10px]">/</span>}
                <button
                  type="button"
                  onClick={() => {
                    setQuery(term);
                    void runSearch(term, sort);
                  }}
                  className="text-ink-muted hover:text-accent transition-colors whitespace-nowrap"
                >
                  {term}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-ink-muted whitespace-nowrap">Method</span>
            <div className="inline-flex rounded-sm border border-border-subtle bg-surface p-0.5">
              <button
                type="button"
                onClick={() => setPullMethod('hf-flag')}
                title="Registers immediately; llama-server downloads on first run"
                className={`px-2.5 py-0.5 rounded-xs text-[11px] transition-colors whitespace-nowrap ${
                  pullMethod === 'hf-flag'
                    ? 'bg-accent text-accent-ink font-semibold'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                -hf Instant
              </button>
              <button
                type="button"
                onClick={() => setPullMethod('direct-http')}
                title={`Downloads .gguf straight into ${config.modelsDir}`}
                className={`px-2.5 py-0.5 rounded-xs text-[11px] transition-colors whitespace-nowrap ${
                  pullMethod === 'direct-http'
                    ? 'bg-accent text-accent-ink font-semibold'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Download GGUF
              </button>
              <button
                type="button"
                disabled={!hostInfo.hfCliFound}
                onClick={() => setPullMethod('huggingface-cli')}
                title={
                  hostInfo.hfCliFound
                    ? `Uses ${hostInfo.hfCliPath}`
                    : 'Install huggingface-cli on host to enable'
                }
                className={`px-2.5 py-0.5 rounded-xs text-[11px] transition-colors whitespace-nowrap disabled:opacity-35 ${
                  pullMethod === 'huggingface-cli'
                    ? 'bg-accent text-accent-ink font-semibold'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                hf-cli
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Active & Recent Downloads (Hidden when empty) */}
      {pulls.length > 0 && (
        <section className="kinetic-card rounded-sm border border-border-subtle bg-surface overflow-hidden">
          <div className="flex items-center justify-between border-b border-border-subtle px-4 py-2.5">
            <span className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
              <span>Downloads</span>
              <KineticSlashes size="xs" />
            </span>
            <button
              type="button"
              onClick={onOpenRegistry}
              className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink"
            >
              Model Config
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="divide-y divide-border-subtle">
            {pulls.slice(0, 6).map((job) => {
              const pct =
                job.totalBytes > 0
                  ? Math.min(100, Math.round((job.bytesDownloaded / job.totalBytes) * 100))
                  : job.status === 'completed'
                    ? 100
                    : 0;
              return (
                <div
                  key={job.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-ink">{job.alias}</span>
                      <span aria-hidden="true" className="text-border-strong">·</span>
                      <span
                        className={`font-medium ${
                          job.status === 'completed'
                            ? 'text-status-ok'
                            : job.status === 'downloading'
                              ? 'text-status-warn'
                              : job.status === 'failed'
                                ? 'text-status-err'
                                : 'text-ink-muted'
                        }`}
                      >
                        {job.status === 'completed'
                          ? 'Ready'
                          : job.status === 'downloading'
                            ? `Downloading ${pct}%`
                            : job.status === 'cancelled'
                              ? 'Cancelled'
                              : 'Failed'}
                      </span>
                      <span aria-hidden="true" className="text-border-strong">·</span>
                      <span className="font-mono text-[11px] text-ink-muted">{job.method}</span>
                    </div>

                    <div className="mt-0.5 font-mono text-[11px] text-ink-muted truncate">
                      {job.repoId} / {job.filename}
                    </div>

                    {job.status === 'downloading' && (
                      <div className="mt-2 flex items-center gap-3">
                        <div className="h-1.5 flex-1 max-w-md bg-elevated overflow-hidden">
                          <div className="h-full kinetic-meter-fill transition-all" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="font-mono text-[11px] text-ink-secondary tabular-nums">
                          {formatBytes(job.bytesDownloaded)} / {formatBytes(job.totalBytes)}
                          {job.speedBytesPerSec > 0 ? ` / ${formatBytes(job.speedBytesPerSec)}/s` : ''}
                        </span>
                      </div>
                    )}

                    {job.error && (
                      <div className="mt-1 text-xs text-status-err">{job.error}</div>
                    )}
                  </div>

                  {job.status === 'downloading' && (
                    <button
                      type="button"
                      onClick={() => void onCancelPull(job.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-canvas px-2.5 py-1 text-xs text-ink-secondary hover:border-status-err hover:text-status-err whitespace-nowrap"
                    >
                      <X className="h-3 w-3" />
                      Cancel
                    </button>
                  )}

                  {job.status === 'completed' && config.models[job.alias] && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onEditModel(config.models[job.alias])}
                        className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink whitespace-nowrap"
                      >
                        <SlidersHorizontal className="h-3 w-3" />
                        Configure
                      </button>
                      <button
                        type="button"
                        onClick={() => void onLoadModel(job.alias)}
                        className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-ink hover:bg-accent-hover whitespace-nowrap"
                      >
                        <Play className="h-3 w-3" />
                        Load
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Clean 2-Pane Split: Repositories + Quantizations */}
      <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-border-subtle">
        {/* Left: Repositories */}
        <div className="lg:col-span-5 flex flex-col">
          <div className="px-4 py-2.5 border-b border-border-subtle flex items-center justify-between text-xs">
            <span className="font-medium text-ink">Repositories</span>
            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
              {results.length}
            </span>
          </div>

          {searchError ? (
            <div className="p-5 text-xs text-status-err">{searchError}</div>
          ) : searching && results.length === 0 ? (
            <div className="divide-y divide-border-subtle">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="p-4 animate-pulse space-y-2">
                  <div className="h-3.5 w-3/4 rounded bg-elevated" />
                  <div className="h-3 w-1/2 rounded bg-elevated" />
                </div>
              ))}
            </div>
          ) : results.length === 0 ? (
            <div className="p-8 text-center text-xs text-ink-muted">
              No matching GGUF repositories found.
            </div>
          ) : (
            <div className="divide-y divide-border-subtle max-h-[580px] overflow-y-auto">
              {results.map((repo) => {
                const active = selectedRepo === repo.id;
                return (
                  <button
                    key={repo.id}
                    type="button"
                    onClick={() => void inspectRepo(repo.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      active ? 'bg-accent-soft/60' : 'hover:bg-elevated/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-mono text-xs font-medium truncate ${
                          active ? 'text-accent' : 'text-ink'
                        }`}
                      >
                        {repo.id}
                      </span>
                      {repo.gated && (
                        <span className="text-[11px] text-status-warn shrink-0">Gated</span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-ink-muted font-mono tabular-nums">
                      <span>{formatCount(repo.downloads)} pulls</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatCount(repo.likes)} likes</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Quantizations */}
        <div className="lg:col-span-7 flex flex-col">
          <div className="px-4 py-2.5 border-b border-border-subtle flex items-center justify-between gap-3 text-xs">
            <span className="font-mono font-medium text-ink truncate">
              {selectedRepo || 'Select a repository'}
            </span>
            {selectedRepo && (
              <button
                type="button"
                onClick={() => void inspectRepo(selectedRepo)}
                className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink shrink-0"
              >
                <RefreshCw className={`h-3 w-3 ${loadingFiles ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
          </div>

          {!selectedRepo ? (
            <div className="p-10 text-center text-xs text-ink-muted">
              Select a repository to inspect GGUF quantizations and estimated VRAM.
            </div>
          ) : loadingFiles ? (
            <div className="p-10 text-center text-xs text-ink-muted">
              Loading GGUF files from Hugging Face...
            </div>
          ) : filesError ? (
            <div className="p-5 text-xs text-status-err">{filesError}</div>
          ) : files.length === 0 ? (
            <div className="p-10 text-center text-xs text-ink-muted">
              No <code className="font-mono">.gguf</code> files found in this repository.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[580px] overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border-subtle text-[11px] font-medium text-ink-muted bg-surface sticky top-0">
                    <th className="py-2.5 pl-4 pr-3">Quant & File</th>
                    <th className="py-2.5 px-3 text-right">Size</th>
                    <th className="py-2.5 px-3 text-right">Est. VRAM</th>
                    <th className="py-2.5 px-3">Alias</th>
                    <th className="py-2.5 pl-3 pr-4 text-right">Pull</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle text-xs">
                  {files.map((file) => {
                    const isBusy = submittingPath === file.path;
                    return (
                      <tr key={file.path} className="hover:bg-elevated/40">
                        <td className="py-2.5 pl-4 pr-3">
                          <div className="font-mono font-medium text-ink">
                            {file.quant}
                            {file.isSplit && file.splitPart && file.splitTotal ? (
                              <span className="ml-1.5 font-normal text-ink-muted">
                                {file.splitPart}/{file.splitTotal}
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="font-mono text-[11px] text-ink-muted truncate max-w-[190px]"
                            title={file.path}
                          >
                            {file.filename}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
                          {formatBytes(file.sizeBytes)}
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
                          {file.estimatedVramGb > 0 ? `~${file.estimatedVramGb} GB` : '—'}
                        </td>

                        <td className="py-2.5 px-3">
                          <input
                            type="text"
                            value={aliasOverrides[file.path] ?? file.suggestedAlias}
                            onChange={(e) =>
                              setAliasOverrides((prev) => ({ ...prev, [file.path]: e.target.value }))
                            }
                            className="w-36 rounded border border-border-subtle bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                          />
                        </td>

                        <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePull(file)}
                            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-45 transition-colors"
                          >
                            <Download className="h-3 w-3" />
                            {isBusy
                              ? 'Starting...'
                              : pullMethod === 'hf-flag'
                                ? 'Register'
                                : 'Download'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
