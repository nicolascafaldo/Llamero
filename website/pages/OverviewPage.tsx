import React, { useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Code2,
  Cpu,
  Download,
  FileCode2,
  Network,
  ShieldCheck,
  Terminal,
  UserCog,
  Wrench,
} from 'lucide-react';
import { THEMES, type ThemeId } from '../../src/themes/theme';
import { KineticSlashes, LlameroIcon } from '../../src/components/LlameroMark';
import { BUILT_IN_PERSONAS, BUNDLED_MCP_SERVERS, SITE_IMAGES } from '../siteData';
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
  'local-light',
  'cluster-amber',
  'bedrock',
  'grand-prix',
  'acidwave-69',
  'solarized-paper',
  'tokyo-night',
];

type PersonaGroupFilter = 'all' | 'systems-hardware' | 'engineering-reasoning' | 'creative-strategy';

export function OverviewPage({
  themeId,
  onSelectTheme,
  onNavigate,
  onOpenStudio,
  meta,
}: OverviewPageProps) {
  const [personaFilter, setPersonaFilter] = useState<PersonaGroupFilter>('all');

  const mcpCount = meta?.stats.mcpCount ?? BUNDLED_MCP_SERVERS.length;
  const pluginCount = meta?.stats.pluginCount ?? 49;
  const builtinToolCount = meta?.stats.builtinToolCount ?? 10;

  const filteredPersonas = BUILT_IN_PERSONAS.filter((p) => {
    if (personaFilter === 'all') return true;
    if (personaFilter === 'systems-hardware') {
      return p.domain === 'Systems' || p.domain === 'Hardware' || p.domain === 'Sciences';
    }
    if (personaFilter === 'engineering-reasoning') {
      return p.domain === 'Engineering' || p.domain === 'Reasoning';
    }
    return p.domain === 'Creative' || p.domain === 'Strategy';
  });

  return (
    <div className="space-y-24 pb-24">
      {/* Hero Section — Clear Product Purpose & Immediate Context */}
      <section className="pt-12 sm:pt-16 lg:pt-20">
        <div className="max-w-7xl mx-auto px-6 sm:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between gap-8">
              <div className="space-y-6">
                <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
                  <span>Sovereign AI Workstation</span>
                  <span aria-hidden="true">/</span>
                  <span>llama.cpp Studio &amp; Proxy</span>
                  <span aria-hidden="true">/</span>
                  <span>Apache 2.0</span>
                </div>

                <h1 className="kinetic-heading text-balance text-[clamp(2.4rem,4.4vw,3.85rem)] leading-[1.04] text-ink">
                  Your entire local AI workstation—on hardware you own.
                </h1>

                <p className="text-base sm:text-[17px] text-ink-secondary leading-relaxed max-w-xl">
                  Llamero turns a Linux or macOS machine into a complete self-hosted AI studio and
                  model server. Pull and security-scan GGUF weights from Hugging Face, hot-swap
                  local models with automatic idle VRAM unloading, work alongside 17 specialist
                  coding and engineering personas with human-gated approvals, and reach your GPU box
                  privately over WireGuard or Tor—with zero cloud lock-in or telemetry.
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
                    onClick={onOpenStudio}
                    className="inline-flex items-center gap-1.5 border border-border-strong bg-surface px-5 py-3 text-sm font-medium text-ink hover:border-accent hover:text-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Open Live Studio</span>
                    <ArrowUpRight className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate('philosophy')}
                    className="inline-flex items-center gap-1.5 px-2 py-2 text-sm font-medium text-ink-muted hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Read the Doctrine</span>
                    <ArrowRight className="h-4 w-4" />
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
                caption="Bare-metal llama.cpp runtime · Vulkan, CUDA, ROCm, SYCL, Metal, and OpenBLAS"
                aspectClass="aspect-video lg:aspect-auto lg:h-full min-h-[260px]"
                className="w-full flex flex-col justify-between"
              />
            </div>
          </div>

          {/* Full-width 4-Column Capability & Architecture Specification Strip */}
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
                {BUILT_IN_PERSONAS.length} Personas
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                Systems, CAD/Fab, RF, Security, Creative &amp; custom
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="font-mono text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                {mcpCount} MCPs · {pluginCount} Skills
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                {builtinToolCount} built-in tools · drop-in scripts &amp; OAuth 2.1
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="font-mono text-2xl sm:text-3xl font-semibold text-ink tabular-nums">
                127.0.0.1
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                GGUF security scan · WireGuard &amp; Tor tunnels
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Inside the Studio — Six Integrated Capabilities Reflecting the Real App */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-10">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-border-subtle pb-6">
          <div className="space-y-2 max-w-2xl">
            <div className="text-xs font-mono text-ink-muted">Inside the Application</div>
            <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
              Everything you need to run local models and govern real agent work.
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

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Card 01 — Governed Workspace & Mission Control */}
          <article className="kinetic-card lg:col-span-7 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
                <Code2 className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="tabular-nums">01</span>
                <span aria-hidden="true">/</span>
                <span>Plan · Approve · Build · Mission Control</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                01. Governed Coding Workspace &amp; Live Browser Preview
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Start in read-only Plan mode to inspect codebases and draft reviewable
                implementation plans, attach inline comments to plans or git diffs, and approve
                Build mode when you are ready to mutate files. Run parallel sessions in Mission
                Control, inspect rendered UI inside the built-in browser preview, and gate every
                read, edit, shell command, and MCP call through explicit rules.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex flex-wrap items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>AGENTS.md memory · context compaction · Assurance &amp; Cleanroom modes</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'workspace-modes')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Workspace Guide</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 02 — Hugging Face Hub & GGUF Security */}
          <article className="kinetic-card lg:col-span-5 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
                <ShieldCheck className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="tabular-nums">02</span>
                <span aria-hidden="true">/</span>
                <span>Hugging Face Hub · Static Weight Inspection</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                02. GGUF Pulling &amp; Pre-Load Security Scanning
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Search Hugging Face GGUF repositories, check quantization sizes and estimated VRAM
                against your hardware, and pull weights directly to disk or register instant{' '}
                <code className="font-mono text-xs text-ink">-hf</code> entries. Before weights load,
                Llamero’s static GGUF scanner checks headers, metadata bounds, Jinja chat templates,
                and file tails for tampering.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>Verified · Warning · Blocked verdicts</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'huggingface')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>GGUF Security Docs</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 03 — Config-Driven llama.cpp Daemon & Proxy */}
          <article className="kinetic-card lg:col-span-5 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
                <Cpu className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="tabular-nums">03</span>
                <span aria-hidden="true">/</span>
                <span>models.yaml · OpenAI v1 · Ollama Shim</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                03. Auto-Swapping llama.cpp Engine &amp; API Proxy
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Configure GPU layer offload, KV-cache quantization, flash attention, RoPE/YaRN
                scaling, MoE tensor overrides, and NUMA/CPU pinning in plain-text{' '}
                <code className="font-mono text-xs text-ink">models.yaml</code>. Point any IDE,
                CLI, or SDK at <code className="font-mono text-xs text-ink">localhost:3000/v1</code>{' '}
                for transparent model swapping, idle VRAM unloading, and optional OAuth remote
                provider routing.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>/v1/chat/completions · /api/tags · /api/ps</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'api-proxy')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Proxy &amp; YAML Docs</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 04 — Extensible Tooling Suite */}
          <article className="kinetic-card lg:col-span-7 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
                <Wrench className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="tabular-nums">04</span>
                <span aria-hidden="true">/</span>
                <span>llamero.jsonc · MCPs · Tools · Skills · Personas</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                04. Unified Tooling Suite &amp; Drop-In Extensions
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Manage every capability from one Tooling console backed by{' '}
                <code className="font-mono text-xs text-ink">llamero.jsonc</code> and local folders.
                Ships pre-wired with {mcpCount} MCP servers—including deterministic code safety
                scanning, hardware device onboarding, CAD/manufacturing compute, multi-agent swarm,
                ComfyUI, GitHub, GitLab, Firebase, and Onshape—plus {pluginCount} modular{' '}
                <code className="font-mono text-xs text-ink">SKILL.md</code> plugins and drop-in
                shell, Python, or Node custom tools.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex flex-wrap items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>Drop scripts into ./extensions/tools &amp; reload live</span>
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

          {/* Card 05 — Private Networking & Tunnels */}
          <article className="kinetic-card lg:col-span-6 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
                <Network className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="tabular-nums">05</span>
                <span aria-hidden="true">/</span>
                <span>WireGuard · Tor Bridges · VPN Profiles</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                05. Private Remote Access Without Opening Ports
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                Llamero stays bound to loopback by default. When you want to use your home GPU
                workstation from a laptop or phone, provision authorized WireGuard peers with
                scannable QR codes, configure Tor hidden services and bridges, or route outbound
                Hugging Face pulls through a dedicated VPN profile—directly inside Settings.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>Encrypted peer provisioning · zero public exposure</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'private-networking')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Networking Docs</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>

          {/* Card 06 — Plain-Text Truth & Portable Exports */}
          <article className="kinetic-card lg:col-span-6 border border-border-subtle bg-surface p-7 sm:p-8 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
                <FileCode2 className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                <span className="tabular-nums">06</span>
                <span aria-hidden="true">/</span>
                <span>Zero Lock-In · Native Desktop &amp; systemd</span>
              </div>
              <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                06. Plain-Text Manifests &amp; Portable Exports
              </h3>
              <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
                No hidden databases or cloud-synced config blobs. Every model preset, MCP server,
                permission rule, and persona lives in readable files you can commit to git or copy
                between rigs. Run Llamero as a web studio, an offline Electron desktop app, or a
                persistent <code className="font-mono text-xs text-ink">systemd --user</code>{' '}
                daemon—and export directly to <code className="font-mono text-xs text-ink">llama-swap</code>{' '}
                YAML anytime.
              </p>
            </div>
            <div className="pt-4 border-t border-border-subtle flex items-center justify-between gap-4 text-xs font-mono text-ink-muted">
              <span>models.yaml · llamero.jsonc · llama-swap export</span>
              <button
                type="button"
                onClick={() => onNavigate('docs', 'desktop-systemd')}
                className="text-ink hover:text-accent transition-colors inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Deployment Docs</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </article>
        </div>
      </section>

      {/* Specialist Personas Showcase — Real Multi-Disciplinary Purpose */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-8">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-border-subtle pb-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
              <UserCog className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
              <span>Built for Real Engineering &amp; Creative Work · Shift+Tab in Workspace</span>
            </div>
            <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
              {BUILT_IN_PERSONAS.length} built-in specialist personas—plus your own.
            </h2>
            <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
              Llamero goes beyond generic web-app chat. Refine Plan or Build sessions instantly with
              domain-hardened system prompts tailored for UNIX/BSD networking, low-level silicon,
              CNC/CAD fabrication, RF engineering, physics, adversarial security, and creative
              direction—or pin custom personas to specific local models.
            </p>
          </div>

          <div className="inline-flex flex-wrap items-center border border-border-subtle bg-surface p-1 gap-1 self-start">
            {(
              [
                { id: 'all', label: `All (${BUILT_IN_PERSONAS.length})` },
                { id: 'systems-hardware', label: 'Systems & Hardware' },
                { id: 'engineering-reasoning', label: 'Code & Reasoning' },
                { id: 'creative-strategy', label: 'Creative & Strategy' },
              ] as const
            ).map((tab) => {
              const active = personaFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPersonaFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-mono transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-elevated text-ink font-semibold'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredPersonas.map((persona) => (
            <div
              key={persona.name}
              className="kinetic-card border border-border-subtle bg-surface px-4 py-3.5 flex flex-col justify-between gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-ink">
                  <UserCog className="h-3.5 w-3.5 text-accent-secondary shrink-0" />
                  <span>{persona.name}</span>
                </span>
                <span className="font-mono text-[11px] text-ink-muted">{persona.domain}</span>
              </div>
              <p className="text-xs text-ink-secondary leading-relaxed">{persona.focus}</p>
            </div>
          ))}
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
                custom SVG emblems for free-intelligence, grand-prix, cluster-amber, bedrock,
                acidwave-69, and tokyo-night. Your choice persists immediately into the live Studio
                app.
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
                  className={`kinetic-card text-left border px-4 py-3 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    active
                      ? 'border-accent bg-elevated text-ink'
                      : 'border-border-subtle bg-canvas/60 text-ink-secondary hover:border-accent hover:text-ink'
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
              Download the standalone offline bundle, inspect the Fedora 45 GPU installer script, or
              step directly into the live Llamero Studio.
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
