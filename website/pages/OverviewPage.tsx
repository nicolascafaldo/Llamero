import React from 'react';
import { ArrowRight, ArrowUpRight, Download, Terminal } from 'lucide-react';
import { THEMES, type ThemeId } from '../../src/themes/theme';
import { KineticSlashes, LlameroIcon } from '../../src/components/LlameroMark';
import { SITE_IMAGES, BUNDLED_MCP_SERVERS } from '../siteData';
import { SiteMedia } from '../components/SiteMedia';
import { CodeBlock } from '../components/CodeBlock';
import type { PublicDownloadsPayload, SitePageId } from '../types';

interface OverviewPageProps {
  themeId: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  onNavigate: (page: SitePageId, docAnchor?: string) => void;
  onOpenStudio: () => void;
  meta: PublicDownloadsPayload | null;
}

const FEATURED_THEMES: ThemeId[] = [
  'free-intelligence',
  'llamero-light',
  'cluster-amber',
  'bedrock',
  'grand-prix',
  'acidwave-69',
  'solarized-paper',
  'tokyo-night',
];

export function OverviewPage({
  themeId,
  onSelectTheme,
  onNavigate,
  onOpenStudio,
  meta,
}: OverviewPageProps) {
  const mcpCount = meta?.stats.mcpCount ?? BUNDLED_MCP_SERVERS.length;
  const pluginCount = meta?.stats.pluginCount ?? 49;
  const builtinToolCount = meta?.stats.builtinToolCount ?? 10;

  return (
    <div className="space-y-24 pb-24">
      {/* Hero Section — Balanced 12-column split + full-width spec bar below */}
      <section className="pt-12 sm:pt-16 lg:pt-20">
        <div className="max-w-7xl mx-auto px-6 sm:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between gap-8">
              <div className="space-y-6">
                <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                  <span>Local-First Coding Harness</span>
                  <span aria-hidden="true">/</span>
                  <span>llama.cpp Model Daemon</span>
                  <span aria-hidden="true">/</span>
                  <span>Apache 2.0</span>
                </div>

                <h1 className="kinetic-heading text-balance text-[clamp(2.4rem,4.4vw,3.9rem)] leading-[1.04] text-ink">
                  Local intelligence, built on bare metal.
                </h1>

                <p className="text-base sm:text-[17px] text-ink-secondary leading-relaxed max-w-xl">
                  Llamero is a config-driven llama.cpp daemon, OpenAI and Ollama API proxy, and
                  governed Plan-and-Build coding studio. Pull GGUF weights from Hugging Face, hot-swap
                  models on demand with automatic idle VRAM unloading, and orchestrate local agents
                  with 13 MCP servers—entirely on hardware you own.
                </p>
              </div>

              <div className="space-y-6">
                <div className="flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={() => onNavigate('downloads')}
                    className="kinetic-btn inline-flex items-center gap-2 bg-accent px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="h-4 w-4" />
                    Download Llamero
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('philosophy')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-ink hover:text-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Read the Doctrine</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={onOpenStudio}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-ink-muted hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Open Live Studio</span>
                    <ArrowUpRight className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1.5" aria-hidden="true">
                  <span
                    className="h-[2.5px] w-14 -skew-x-12"
                    style={{ backgroundColor: 'var(--slash-1, var(--accent-primary))' }}
                  />
                  <span
                    className="h-[2.5px] w-5 -skew-x-12"
                    style={{ backgroundColor: 'var(--slash-2, var(--accent-primary))' }}
                  />
                  <span
                    className="h-[2.5px] w-6 -skew-x-12"
                    style={{ backgroundColor: 'var(--slash-3, var(--accent-primary))' }}
                  />
                  <span className="h-[1px] flex-1 bg-border-subtle ml-1" />
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 flex">
              <SiteMedia
                src={SITE_IMAGES.heroWorkstation}
                alt="Custom matte-charcoal bare-metal Linux workstation running Llamero locally"
                caption="Bare-metal llama.cpp supervision · Vulkan, CUDA, ROCm, SYCL, Metal, and OpenBLAS"
                aspectClass="aspect-video lg:aspect-auto lg:h-full min-h-[260px]"
                className="w-full flex flex-col justify-between"
              />
            </div>
          </div>

          {/* Full-width 4-Column Hardware & Suite Specification Strip */}
          <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 border border-border-subtle bg-surface divide-y sm:divide-y-0 sm:divide-x divide-border-subtle">
            <div className="p-5 sm:p-6">
              <div className="font-mono text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                6 Backends
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                Vulkan · CUDA · ROCm · SYCL · Metal · CPU
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="font-mono text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                {mcpCount} MCP Servers
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                Pre-wired local stdio &amp; OAuth 2.1 remote bridges
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="font-mono text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                {pluginCount} Skills
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                {builtinToolCount} built-in tools · drop-in SKILL.md plugins
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="font-mono text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                127.0.0.1
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                Loopback default · zero telemetry · plain-text configs
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Core Capabilities — Asymmetric Editorial Bento Grid */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-10">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-border-subtle pb-6">
          <div className="space-y-2">
            <div className="text-xs font-mono text-ink-muted">Core Architecture</div>
            <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
              Four engines unified in one local binary footprint.
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('architecture')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:text-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Inspect System Architecture</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Card 01 — Wide Primary */}
          <article className="kinetic-card lg:col-span-7 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                <span className="tabular-nums">01</span>
                <span aria-hidden="true">/</span>
                <span>models.yaml · llama-server supervisor</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                01. Config-Driven llama.cpp Daemon
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Define every local model alias with explicit GPU offload layers, quantized KV caches
                (q8_0, q4_0, bf16), flash attention, RoPE/YaRN context scaling, MoE tensor overrides,
                speculative draft models, and numactl or taskset CPU pinning. Idle models automatically
                receive SIGTERM after keepAliveSec, freeing VRAM cleanly without stale processes.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex flex-wrap items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>Exports to llama-swap YAML &amp; systemd units</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'models-yaml')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>models.yaml Reference</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 02 — Focused */}
          <article className="kinetic-card lg:col-span-5 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                <span className="tabular-nums">02</span>
                <span aria-hidden="true">/</span>
                <span>OpenAI v1 · Ollama shims</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                02. Auto-Swapping API Proxy
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Point any OpenAI SDK, editor extension, or CLI client at localhost:3000/v1. Requests
                transparently load or swap the requested GGUF preset, stream SSE tokens with zero
                buffering, capture live tok/s timings, and route external OAuth providers when needed.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>/v1/chat/completions · /api/tags · /api/ps</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'api-proxy')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>API Docs</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 03 — Focused */}
          <article className="kinetic-card lg:col-span-5 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                <span className="tabular-nums">03</span>
                <span aria-hidden="true">/</span>
                <span>Plan · Approve · Build</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                03. Governed Coding Workspace
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Inspect code in read-only Plan mode, comment inline on generated implementation plans
                and git diffs, then approve transition into Build mode. Fine-grained read, edit, shell,
                and MCP approval rules keep every destructive command human-verified.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>AGENTS.md · Assurance &amp; Cleanroom modes</span>
              <button
                type="button"
                onClick={() => onNavigate('philosophy')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Read Modes</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 04 — Wide Secondary */}
          <article className="kinetic-card lg:col-span-7 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                <span className="tabular-nums">04</span>
                <span aria-hidden="true">/</span>
                <span>llamero.jsonc · ./extensions</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                04. Single-Source Extensions &amp; MCP Suite
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Ships pre-wired with {mcpCount} MCP servers—including deterministic code safety
                scanning, hardware device onboarding, manufacturing compute, multi-agent swarm,
                ComfyUI, GitHub, GitLab, Firebase, and Onshape CAD—plus {pluginCount} modular
                SKILL.md plugins and drop-in shell, Python, or Node custom tools.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex flex-wrap items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>Drop scripts into ./extensions/tools &amp; rescan live</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'extensions')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Extensions Guide</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>
        </div>
      </section>

      {/* Hardware Proof & Quickstart Code Adjacency */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
          <div className="lg:col-span-6 flex">
            <SiteMedia
              src={SITE_IMAGES.computeSilicon}
              alt="Precision machined GPU heatsink and cooling manifold representing bare-metal llama.cpp compilation"
              caption="Native CMake + Ninja compilation targeting your exact GPU architecture"
              aspectClass="aspect-video lg:aspect-auto lg:h-full min-h-[260px]"
              className="w-full flex flex-col justify-between"
            />
          </div>

          <div className="lg:col-span-6 flex flex-col justify-between gap-6">
            <div className="space-y-3">
              <div className="text-xs font-mono text-ink-muted">Zero-Bloat Workstation Install</div>
              <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
                Compile llama.cpp for your silicon in one pass.
              </h2>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Llamero’s Fedora 45 installer probes active GPU drivers, removes conflicting shared
                libraries from prior builds, links custom ROCm or Vulkan paths via RPATH, and creates
                an offline desktop launcher without touching your existing ./models directory.
              </p>
            </div>

            <CodeBlock
              filename="setup-fedora45.sh"
              language="bash"
              code={`# 1. Inspect detected GPUs, drivers, and selected backend
./setup-fedora45.sh --detect-only

# 2. Build llama-server + Electron desktop GUI + desktop launcher
./setup-fedora45.sh

# 3. Launch Llamero offline desktop workstation
llamero`}
            />

            <div className="flex flex-wrap items-center gap-6 text-sm">
              <button
                type="button"
                onClick={() => onNavigate('downloads')}
                className="inline-flex items-center gap-1.5 font-medium text-accent hover:text-accent-hover transition-colors cursor-pointer"
              >
                <Terminal className="h-4 w-4" />
                <span>Open Interactive Backend Builder</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'quickstart')}
                className="inline-flex items-center gap-1.5 text-ink-muted hover:text-ink transition-colors cursor-pointer"
              >
                <span>Manual Build Instructions</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Theme & Kinetic Identity Showcase */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8">
        <div className="border border-border-subtle bg-surface p-7 sm:p-10 space-y-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <div className="text-xs font-mono text-ink-muted">
                Live Design System · {THEMES.length} Built-In Themes
              </div>
              <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
                Switch themes live—watch the surface tokens and emblem respond.
              </h2>
              <p className="text-sm text-ink-secondary leading-relaxed">
                Llamero ships with {THEMES.length} hand-tuned dark and light studio themes, including
                signature custom SVG emblems for free-intelligence, grand-prix, cluster-amber,
                bedrock, and acidwave-69. Your choice persists immediately into the live Studio app.
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <LlameroIcon className="h-10 w-10 text-accent" />
              <div className="text-xs font-mono">
                <div className="text-ink font-semibold">{themeId}</div>
                <div className="text-ink-muted">
                  {THEMES.find((t) => t.id === themeId)?.mode ?? 'dark'} palette
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {FEATURED_THEMES.map((id) => {
              const option = THEMES.find((t) => t.id === id);
              if (!option) return null;
              const active = themeId === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => onSelectTheme(option.id)}
                  className={`text-left border px-4 py-3 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    active
                      ? 'border-accent bg-elevated text-ink'
                      : 'border-border-subtle bg-canvas/60 text-ink-secondary hover:border-border-strong hover:text-ink'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium truncate">{option.name}</span>
                    <span className="font-mono text-[11px] text-ink-muted shrink-0">
                      {option.mode}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center gap-1" aria-hidden="true">
                    {option.swatches.map((hex, i) => (
                      <span
                        key={hex + i}
                        className="h-2 flex-1 border border-black/15"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Final Conversion Band */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8">
        <div className="border-t border-b border-border-subtle py-12 sm:py-16 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
          <div className="space-y-3 max-w-2xl">
            <div className="flex items-center gap-2.5">
              <KineticSlashes size="sm" />
              <span className="text-xs font-mono text-ink-muted">Ready on Your Machine</span>
            </div>
            <h2 className="kinetic-heading text-2xl sm:text-4xl text-ink text-balance">
              Keep your weights, prompts, and tooling under your roof.
            </h2>
            <p className="text-sm sm:text-base text-ink-secondary">
              Download the pre-built offline bundle, inspect the Fedora 45 installer script, or enter
              the running Llamero Studio immediately.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('downloads')}
              className="kinetic-btn inline-flex items-center gap-2 bg-accent px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              Get Llamero
            </button>
            <button
              type="button"
              onClick={() => onNavigate('docs')}
              className="border border-border-strong px-5 py-3 text-sm font-medium text-ink hover:border-accent hover:text-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Read Documentation
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
