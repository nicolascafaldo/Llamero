import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, Package, ShieldCheck, Terminal } from 'lucide-react';
import { COMPUTE_BACKENDS } from '../siteData';
import { CodeBlock } from '../components/CodeBlock';
import type { ComputeBackendSpec, DownloadArtifactMeta, PublicDownloadsPayload, SitePageId } from '../types';

interface DownloadsPageProps {
  meta: PublicDownloadsPayload | null;
  loading: boolean;
  onNavigate: (page: SitePageId, docAnchor?: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatIsoDate(iso: string | null): string {
  if (!iso) return 'Current build';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return 'Current build';
  }
}

export function DownloadsPage({ meta, loading, onNavigate }: DownloadsPageProps) {
  const [backendId, setBackendId] = useState<ComputeBackendSpec['id']>('auto');
  const [withSystemd, setWithSystemd] = useState(false);
  const [detectOnly, setDetectOnly] = useState(false);
  const [skipLlama, setSkipLlama] = useState(false);
  const [customModelsDir, setCustomModelsDir] = useState('');
  const [customRocmPath, setCustomRocmPath] = useState('');
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  const selectedBackend =
    COMPUTE_BACKENDS.find((b) => b.id === backendId) || COMPUTE_BACKENDS[0];

  const artifactsById = useMemo(() => {
    const map: Record<string, DownloadArtifactMeta> = {};
    for (const art of meta?.artifacts || []) {
      map[art.id] = art;
    }
    return map;
  }, [meta]);

  const bundleArt = artifactsById['llamero.zip'];
  const scriptArt = artifactsById['setup-fedora45.sh'];
  const modelsYamlArt = artifactsById['models.yaml'];
  const jsoncArt = artifactsById['llamero.jsonc'];

  const generatedInstallCommand = useMemo(() => {
    if (backendId === 'metal') {
      return `# macOS Apple Silicon (Metal) manual setup
git clone --depth 1 https://github.com/ggml-org/llama.cpp.git ~/.local/src/llama.cpp
cmake -S ~/.local/src/llama.cpp -B ~/.local/src/llama.cpp/build -DGGML_METAL=ON -DLLAMA_BUILD_SERVER=ON
cmake --build ~/.local/src/llama.cpp/build --config Release --target llama-server -j

# Extract Llamero into ~/llamero and point models.yaml -> llamaServerBin to llama-server
unzip -o llamero.zip -d ~ && cd ~/llamero
npm install --omit=dev
npm run desktop`;
    }

    const flags: string[] = [];
    if (selectedBackend.flag) flags.push(selectedBackend.flag);
    if (backendId === 'rocm' && customRocmPath.trim()) {
      flags.push(`--rocm-path ${customRocmPath.trim()}`);
    }
    if (withSystemd) flags.push('--with-systemd');
    if (detectOnly) flags.push('--detect-only');
    if (skipLlama) flags.push('--skip-llama');
    if (customModelsDir.trim()) {
      flags.push(`--models-dir ${customModelsDir.trim()}`);
    }

    const flagSuffix = flags.length > 0 ? ` ${flags.join(' ')}` : '';
    return `unzip -o llamero.zip -d ~
cd ~/llamero
chmod +x setup-fedora45.sh
./setup-fedora45.sh${flagSuffix}`;
  }, [backendId, selectedBackend.flag, withSystemd, detectOnly, skipLlama, customModelsDir, customRocmPath]);

  const handleCopySha = async (id: string, sha: string) => {
    try {
      await navigator.clipboard.writeText(`${sha}  ${id}`);
      setCopiedSha(id);
      setTimeout(() => setCopiedSha(null), 1800);
    } catch {
      // ignore
    }
  };

  const verificationSnippet = useMemo(() => {
    const lines: string[] = ['# Verify downloaded artifacts before executing'];
    if (bundleArt?.sha256) {
      lines.push(`echo "${bundleArt.sha256}  llamero.zip" | sha256sum -c -`);
    }
    if (scriptArt?.sha256) {
      lines.push(`echo "${scriptArt.sha256}  setup-fedora45.sh" | sha256sum -c -`);
    }
    if (lines.length === 1) {
      lines.push('sha256sum llamero.zip setup-fedora45.sh');
    }
    return lines.join('\n');
  }, [bundleArt, scriptArt]);

  return (
    <div className="space-y-20 pb-24">
      {/* Page Header */}
      <section className="pt-12 sm:pt-16 lg:pt-20">
        <div className="max-w-7xl mx-auto px-6 sm:px-8 space-y-6">
          <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
            <span>Downloads &amp; Releases</span>
            <span aria-hidden="true">/</span>
            <span>Linux · macOS · Source</span>
            <span aria-hidden="true">/</span>
            <span>SHA-256 Verified</span>
          </div>

          <div className="max-w-3xl space-y-4">
            <h1 className="kinetic-heading text-balance text-[clamp(2.3rem,4.2vw,3.75rem)] leading-[1.06] text-ink">
              Download Llamero and build directly on your workstation.
            </h1>
            <p className="text-base sm:text-lg text-ink-secondary leading-relaxed">
              Every release ships as a self-contained archive with pre-bundled extensions, starter
              YAML/JSONC manifests, and an auditable Bash installer for Fedora 45 and Linux GPU
              workstations. No opaque binary updaters or mandatory accounts.
            </p>
          </div>
        </div>
      </section>

      {/* Primary Artifacts — Bundle & Installer */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Primary Release Archive */}
          <div className="kinetic-card lg:col-span-7 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                  <Package className="h-4 w-4 text-accent" />
                  <span>Primary Release Bundle</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {loading ? 'Inspecting...' : formatBytes(bundleArt?.sizeBytes || 0)}
                  </span>
                  {meta?.release?.shortSha && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {meta.release.ref ? `${meta.release.ref}@` : ''}
                        {meta.release.shortSha}
                      </span>
                    </>
                  )}
                </div>
                <span className="text-xs font-mono text-ink-muted">
                  {formatIsoDate(bundleArt?.updatedAt || null)}
                </span>
              </div>

              <div>
                <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink">llamero.zip</h2>
                <p className="mt-2 text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                  Complete standalone archive containing the Llamero daemon, web studio with live
                  browser preview, Electron desktop launcher, 17 built-in specialist personas,
                  pre-load GGUF security scanner, WireGuard/Tor tunnel manager, starter models.yaml
                  and llamero.jsonc, setup-fedora45.sh, and the bundled extensions suite (8 MCP
                  servers, 22 SKILL.md plugins, and 7 custom tools).
                </p>
              </div>

              {bundleArt?.sha256 && (
                <div className="border border-border-subtle bg-canvas/70 px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-mono text-ink-muted">SHA-256</div>
                    <div className="font-mono text-xs text-ink truncate tabular-nums">
                      {bundleArt.sha256}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopySha('llamero.zip', bundleArt.sha256!)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono text-ink-secondary hover:text-ink border border-border-subtle hover:border-border-strong transition-colors shrink-0 cursor-pointer"
                  >
                    {copiedSha === 'llamero.zip' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-status-ok" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Hash</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-border-subtle">
              <a
                href={bundleArt?.downloadUrl || '/downloads/llamero.zip'}
                download="llamero.zip"
                className="kinetic-btn inline-flex items-center gap-2 bg-accent px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap shrink-0"
              >
                <Download className="h-4 w-4" />
                Download llamero.zip
              </a>
              <span className="text-xs font-mono text-ink-muted">
                Requires Node.js 20+ · Apache 2.0
              </span>
            </div>
          </div>

          {/* Standalone Fedora 45 / Linux GPU Script */}
          <div className="kinetic-card lg:col-span-5 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                  <Terminal className="h-4 w-4 text-accent" />
                  <span>Workstation Installer</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {loading ? 'Inspecting...' : formatBytes(scriptArt?.sizeBytes || 0)}
                  </span>
                </div>
              </div>

              <div>
                <h2 className="kinetic-heading text-2xl text-ink">setup-fedora45.sh</h2>
                <p className="mt-2 text-sm text-ink-secondary leading-relaxed">
                  Auditable Bash script that detects NVIDIA CUDA, Vulkan (Mesa RADV / ANV), AMD
                  ROCm/HIP, Intel SYCL, or OpenBLAS CPU, compiles llama.cpp cleanly with RPATH
                  isolation, and registers GNOME/KDE launchers.
                </p>
              </div>

              {scriptArt?.sha256 && (
                <div className="border border-border-subtle bg-canvas/70 px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-mono text-ink-muted">SHA-256</div>
                    <div className="font-mono text-xs text-ink truncate tabular-nums">
                      {scriptArt.sha256}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopySha('setup-fedora45.sh', scriptArt.sha256!)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono text-ink-secondary hover:text-ink border border-border-subtle hover:border-border-strong transition-colors shrink-0 cursor-pointer"
                  >
                    {copiedSha === 'setup-fedora45.sh' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-status-ok" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-4 pt-4 border-t border-border-subtle">
              <a
                href={scriptArt?.downloadUrl || '/downloads/setup-fedora45.sh'}
                download="setup-fedora45.sh"
                className="border border-border-strong px-5 py-2.5 text-sm font-medium text-ink hover:border-accent hover:text-accent transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Download className="h-4 w-4" />
                Download Script
              </a>
              <span className="text-xs font-mono text-ink-muted">DNF5 · bash</span>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Compute Backend Command Builder */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-8">
        <div className="border-b border-border-subtle pb-5 space-y-2">
          <div className="text-xs font-mono text-ink-muted">Interactive Setup Generator</div>
          <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
            Configure your compute backend and installer flags.
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Controls */}
          <div className="lg:col-span-5 space-y-6">
            <div className="space-y-2.5">
              <div className="text-xs font-mono text-ink-muted">1. Target Compute Backend</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2">
                {COMPUTE_BACKENDS.map((b) => {
                  const active = b.id === backendId;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setBackendId(b.id)}
                      className={`text-left px-3.5 py-2.5 border text-xs font-mono transition-colors cursor-pointer whitespace-nowrap truncate ${
                        active
                          ? 'border-accent bg-elevated text-ink font-semibold'
                          : 'border-border-subtle bg-surface text-ink-muted hover:text-ink hover:border-border-strong'
                      }`}
                    >
                      {b.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {backendId !== 'metal' && (
              <div className="space-y-3 border-t border-border-subtle pt-5">
                <div className="text-xs font-mono text-ink-muted">2. Installer Options</div>
                <label className="flex items-start gap-3 text-sm text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={withSystemd}
                    onChange={(e) => setWithSystemd(e.target.checked)}
                    className="mt-1 accent-[var(--accent-primary)]"
                  />
                  <span>
                    <strong className="font-mono text-xs text-ink">--with-systemd</strong>
                    <span className="block text-xs text-ink-muted">
                      Install and enable persistent llamero.service user daemon.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 text-sm text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={detectOnly}
                    onChange={(e) => setDetectOnly(e.target.checked)}
                    className="mt-1 accent-[var(--accent-primary)]"
                  />
                  <span>
                    <strong className="font-mono text-xs text-ink">--detect-only</strong>
                    <span className="block text-xs text-ink-muted">
                      Print detected GPU/driver summary and exit without installing.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 text-sm text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipLlama}
                    onChange={(e) => setSkipLlama(e.target.checked)}
                    className="mt-1 accent-[var(--accent-primary)]"
                  />
                  <span>
                    <strong className="font-mono text-xs text-ink">--skip-llama</strong>
                    <span className="block text-xs text-ink-muted">
                      Reuse an existing llama-server already on your PATH.
                    </span>
                  </span>
                </label>

                <div className="pt-2 space-y-3">
                  <div>
                    <label
                      htmlFor="models-dir-input"
                      className="block text-xs font-mono text-ink-muted mb-1"
                    >
                      Custom --models-dir (optional)
                    </label>
                    <input
                      id="models-dir-input"
                      type="text"
                      value={customModelsDir}
                      onChange={(e) => setCustomModelsDir(e.target.value)}
                      placeholder="/mnt/nvme/gguf-models"
                      className="w-full border border-border-subtle bg-canvas px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted/60 focus:border-accent focus:outline-none"
                    />
                  </div>

                  {backendId === 'rocm' && (
                    <div>
                      <label
                        htmlFor="rocm-path-input"
                        className="block text-xs font-mono text-ink-muted mb-1"
                      >
                        Custom --rocm-path (optional)
                      </label>
                      <input
                        id="rocm-path-input"
                        type="text"
                        value={customRocmPath}
                        onChange={(e) => setCustomRocmPath(e.target.value)}
                        placeholder="/opt/rocm-5.7"
                        className="w-full border border-border-subtle bg-canvas px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted/60 focus:border-accent focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Live Output */}
          <div className="lg:col-span-7 space-y-5">
            <div className="border border-border-subtle bg-surface p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="kinetic-heading text-lg text-ink">{selectedBackend.name}</h3>
                <span className="font-mono text-xs text-accent">{selectedBackend.shortLabel}</span>
              </div>
              <p className="text-sm text-ink-secondary leading-relaxed">{selectedBackend.notes}</p>
              <div className="pt-3 border-t border-border-subtle grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                <div>
                  <span className="text-ink-muted block">Target Hardware</span>
                  <span className="text-ink">{selectedBackend.hardware}</span>
                </div>
                <div>
                  <span className="text-ink-muted block">CMake Flags</span>
                  <span className="text-ink">{selectedBackend.cmakeFlags}</span>
                </div>
              </div>
            </div>

            <CodeBlock
              filename={backendId === 'metal' ? 'macos-metal-build.sh' : 'install-command.sh'}
              language="bash"
              code={generatedInstallCommand}
            />
          </div>
        </div>
      </section>

      {/* Starter Manifests & Checksum Verification */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-6 space-y-4">
          <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
            <FileCode2 className="h-4 w-4 text-accent" />
            <span>Starter Plain-Text Manifests</span>
          </div>
          <div className="border border-border-subtle bg-surface divide-y divide-border-subtle">
            <div className="p-5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="font-mono text-sm font-medium text-ink">models.yaml</div>
                <div className="text-xs text-ink-muted mt-0.5">
                  Daemon port, llamaServerBin, idle keep-alive, and model alias registry ·{' '}
                  <span className="tabular-nums">{formatBytes(modelsYamlArt?.sizeBytes || 382)}</span>
                </div>
              </div>
              <a
                href={modelsYamlArt?.downloadUrl || '/downloads/models.yaml'}
                download="models.yaml"
                className="border border-border-subtle px-3.5 py-2 text-xs font-mono text-ink hover:border-accent hover:text-accent transition-colors whitespace-nowrap shrink-0"
              >
                Download
              </a>
            </div>

            <div className="p-5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="font-mono text-sm font-medium text-ink">llamero.jsonc</div>
                <div className="text-xs text-ink-muted mt-0.5">
                  Pre-wired 8 MCP server definitions (5 local stdio &amp; 3 OAuth 2.1 / Bearer remote) ·{' '}
                  <span className="tabular-nums">{formatBytes(jsoncArt?.sizeBytes || 3164)}</span>
                </div>
              </div>
              <a
                href={jsoncArt?.downloadUrl || '/downloads/llamero.jsonc'}
                download="llamero.jsonc"
                className="border border-border-subtle px-3.5 py-2 text-xs font-mono text-ink hover:border-accent hover:text-accent transition-colors whitespace-nowrap shrink-0"
              >
                Download
              </a>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 space-y-4">
          <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
            <ShieldCheck className="h-4 w-4 text-accent" />
            <span>Cryptographic Verification</span>
          </div>
          <CodeBlock filename="verify-sha256.sh" language="bash" code={verificationSnippet} />
          <div className="text-xs text-ink-muted">
            Need detailed post-install instructions?{' '}
            <button
              type="button"
              onClick={() => onNavigate('docs', 'quickstart')}
              className="text-ink underline underline-offset-4 hover:text-accent transition-colors cursor-pointer"
            >
              Read the Quickstart Documentation
            </button>
            .
          </div>
        </div>
      </section>
    </div>
  );
}
