import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { BUNDLED_MCP_SERVERS, CONTROL_PLANE_ENDPOINTS } from '../siteData';
import type { SitePageId } from '../types';

interface ArchitecturePageProps {
  onNavigate: (page: SitePageId, docAnchor?: string) => void;
  onOpenStudio: () => void;
}

export function ArchitecturePage({ onNavigate, onOpenStudio }: ArchitecturePageProps) {
  const [mcpFilter, setMcpFilter] = useState<'all' | 'local' | 'remote'>('all');

  const filteredMcps = BUNDLED_MCP_SERVERS.filter((server) => {
    if (mcpFilter === 'all') return true;
    return server.transport.startsWith(mcpFilter);
  });

  return (
    <div className="space-y-20 pb-24">
      {/* Header */}
      <section className="pt-12 sm:pt-16 lg:pt-20">
        <div className="max-w-7xl mx-auto px-6 sm:px-8 space-y-6">
          <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
            <span>System Architecture</span>
            <span aria-hidden="true">/</span>
            <span>Control Plane · Proxy · Orchestrator · Security · Tunnels</span>
          </div>

          <div className="max-w-3xl space-y-4">
            <h1 className="kinetic-heading text-balance text-[clamp(2.3rem,4.2vw,3.75rem)] leading-[1.06] text-ink">
              One Express server coordinating bare-metal inference, governed agents, and private tunnels.
            </h1>
            <p className="text-base sm:text-lg text-ink-secondary leading-relaxed">
              Llamero eliminates sidecar sprawl. A single Node.js control plane binds loopback port
              3000, supervises one active llama-server child process on upstreamPort 8081, inspects
              GGUF weights before load, orchestrates Plan/Build sessions across 17 specialist
              personas with live browser preview, manages local and remote MCP servers, and exposes
              optional WireGuard and Tor private tunnels.
            </p>
          </div>
        </div>
      </section>

      {/* Theme-Aware Inline SVG Architecture Diagram */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="text-xs font-mono text-ink-muted">
            Runtime Topology · Loopback Control Plane
          </div>
          <div className="text-xs font-mono text-ink-muted tabular-nums">
            HTTP :3000 → Upstream :8081
          </div>
        </div>

        <div className="border border-border-subtle bg-surface p-4 sm:p-8 overflow-x-auto">
          <svg
            viewBox="0 0 1040 370"
            className="w-full min-w-[740px] h-auto"
            role="img"
            aria-label="Llamero system architecture diagram showing Studio, OpenAI/IDE clients, Ollama tools, and WireGuard or Tor remote clients connecting to the Express control plane, which supervises llama-server, GGUF security scanning, 17 specialist personas, MCP bridges, and plain-text config manifests."
          >
            {/* Column 1: Clients */}
            <rect x="16" y="24" width="230" height="84" fill="var(--bg-elevated)" stroke="var(--border-strong)" strokeWidth="1" />
            <text x="32" y="52" fill="var(--text-primary)" fontSize="13" fontWeight="600" fontFamily="var(--font-sans)">Llamero Studio / Electron</text>
            <text x="32" y="74" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">Workspace · Browser · Telemetry</text>
            <text x="32" y="92" fill="var(--accent-primary)" fontSize="10" fontFamily="var(--font-mono)">SSE /api/events + REST</text>

            <rect x="16" y="142" width="230" height="84" fill="var(--bg-elevated)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="32" y="170" fill="var(--text-primary)" fontSize="13" fontWeight="600" fontFamily="var(--font-sans)">OpenAI &amp; IDE Clients</text>
            <text x="32" y="192" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">curl · SDKs · Llamero CLI</text>
            <text x="32" y="210" fill="var(--accent-secondary)" fontSize="10" fontFamily="var(--font-mono)">POST /v1/chat/completions</text>

            <rect x="16" y="260" width="230" height="84" fill="var(--bg-elevated)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="32" y="288" fill="var(--text-primary)" fontSize="13" fontWeight="600" fontFamily="var(--font-sans)">Ollama &amp; Private Tunnels</text>
            <text x="32" y="310" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">WireGuard QR · Tor .onion</text>
            <text x="32" y="328" fill="var(--text-muted)" fontSize="10" fontFamily="var(--font-mono)">GET /api/tags · /api/network</text>

            {/* Arrows from Clients -> Control Plane */}
            <line x1="246" y1="66" x2="328" y2="120" stroke="var(--border-strong)" strokeWidth="1.25" />
            <line x1="246" y1="184" x2="328" y2="184" stroke="var(--accent-primary)" strokeWidth="1.5" />
            <line x1="246" y1="302" x2="328" y2="248" stroke="var(--border-strong)" strokeWidth="1.25" />

            {/* Column 2: Llamero Control Plane */}
            <rect x="328" y="24" width="320" height="320" fill="var(--bg-canvas)" stroke="var(--accent-primary)" strokeWidth="1.5" />
            <text x="348" y="54" fill="var(--text-primary)" fontSize="14" fontWeight="700" fontFamily="var(--font-display)">LLAMERO DAEMON (:3000)</text>
            <text x="348" y="72" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">server.ts · 127.0.0.1 loopback default</text>

            <rect x="348" y="92" width="280" height="52" fill="var(--bg-surface)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="362" y="114" fill="var(--text-primary)" fontSize="12" fontWeight="600" fontFamily="var(--font-sans)">LlamaLifecycleManager</text>
            <text x="362" y="132" fill="var(--text-muted)" fontSize="10.5" fontFamily="var(--font-mono)">Auto-swap · /health poll · idle SIGTERM</text>

            <rect x="348" y="156" width="280" height="52" fill="var(--bg-surface)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="362" y="178" fill="var(--text-primary)" fontSize="12" fontWeight="600" fontFamily="var(--font-sans)">AgentOrchestrator &amp; 17 Personas</text>
            <text x="362" y="196" fill="var(--text-muted)" fontSize="10.5" fontFamily="var(--font-mono)">Plan/Build · 10 tools · Browser · diffs</text>

            <rect x="348" y="220" width="280" height="52" fill="var(--bg-surface)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="362" y="242" fill="var(--text-primary)" fontSize="12" fontWeight="600" fontFamily="var(--font-sans)">McpManager &amp; OAuth 2.1 PKCE</text>
            <text x="362" y="260" fill="var(--text-muted)" fontSize="10.5" fontFamily="var(--font-mono)">13 MCPs · 49 skills · remote router</text>

            <rect x="348" y="284" width="280" height="44" fill="var(--bg-surface)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="362" y="310" fill="var(--text-muted)" fontSize="10.5" fontFamily="var(--font-mono)">HfPull · GGUF Scanner · Tunnels · Builder</text>

            {/* Arrows Control Plane -> Execution Targets */}
            <line x1="648" y1="118" x2="734" y2="70" stroke="var(--accent-primary)" strokeWidth="1.5" />
            <line x1="648" y1="184" x2="734" y2="184" stroke="var(--border-strong)" strokeWidth="1.25" />
            <line x1="648" y1="246" x2="734" y2="298" stroke="var(--accent-secondary)" strokeWidth="1.25" />

            {/* Column 3: Execution & Storage Targets */}
            <rect x="734" y="24" width="290" height="96" fill="var(--bg-elevated)" stroke="var(--border-strong)" strokeWidth="1" />
            <text x="752" y="52" fill="var(--text-primary)" fontSize="13" fontWeight="600" fontFamily="var(--font-sans)">llama-server (:8081)</text>
            <text x="752" y="72" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">Vulkan · CUDA · ROCm · SYCL · Metal</text>
            <text x="752" y="92" fill="var(--accent-primary)" fontSize="10.5" fontFamily="var(--font-mono)">./models/*.gguf (GGUF-verified)</text>

            <rect x="734" y="138" width="290" height="92" fill="var(--bg-elevated)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="752" y="166" fill="var(--text-primary)" fontSize="13" fontWeight="600" fontFamily="var(--font-sans)">Plain-Text Manifests</text>
            <text x="752" y="186" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">models.yaml · llamero.jsonc · .env</text>
            <text x="752" y="206" fill="var(--text-muted)" fontSize="10.5" fontFamily="var(--font-mono)">./extensions/&#123;mcps,tools,plugins&#125;</text>

            <rect x="734" y="248" width="290" height="96" fill="var(--bg-elevated)" stroke="var(--border-subtle)" strokeWidth="1" />
            <text x="752" y="276" fill="var(--text-primary)" fontSize="13" fontWeight="600" fontFamily="var(--font-sans)">13 MCPs, Remotes &amp; Tunnels</text>
            <text x="752" y="296" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">code-safety-scan · swarm · comfyui</text>
            <text x="752" y="316" fill="var(--accent-secondary)" fontSize="10.5" fontFamily="var(--font-mono)">GitHub · WireGuard · Tor · VPN</text>
          </svg>
        </div>
      </section>

      {/* Bundled MCP Ecosystem Filterable Directory */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-border-subtle pb-5">
          <div className="space-y-1.5">
            <div className="text-xs font-mono text-ink-muted">llamero.jsonc · Pre-Wired Suite</div>
            <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink">
              13 Bundled MCP Servers
            </h2>
          </div>

          {/* Interactive segmented filter buttons */}
          <div className="inline-flex items-center border border-border-subtle bg-surface p-1 gap-1 self-start">
            {(['all', 'local', 'remote'] as const).map((key) => {
              const active = mcpFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMcpFilter(key)}
                  className={`px-3.5 py-1.5 text-xs font-mono transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-elevated text-ink font-semibold'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {key === 'all' ? 'All (13)' : key === 'local' ? 'Local Stdio (10)' : 'Remote HTTP (3)'}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredMcps.map((server) => (
            <div
              key={server.id}
              className="kinetic-card border border-border-subtle bg-surface p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs font-mono">
                  <span className="text-ink font-semibold">{server.id}</span>
                  <span className="text-accent">{server.scope}</span>
                </div>
                <p className="text-xs sm:text-sm text-ink-secondary leading-relaxed">
                  {server.summary}
                </p>
              </div>
              <div className="pt-3 border-t border-border-subtle text-[11px] font-mono text-ink-muted">
                {server.transport}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Control Plane HTTP Surface */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="text-xs font-mono text-ink-muted">server.ts · REST &amp; SSE Reference</div>
            <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink">
              Control Plane &amp; Proxy Endpoints
            </h2>
          </div>
          <button
            type="button"
            onClick={onOpenStudio}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:text-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Inspect Live in Studio</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-x-auto border border-border-subtle bg-surface">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-border-subtle bg-elevated/60 text-xs font-mono text-ink-muted">
                <th className="py-3.5 px-5 font-medium">Method</th>
                <th className="py-3.5 px-5 font-medium">Route</th>
                <th className="py-3.5 px-5 font-medium">Subsystem</th>
                <th className="py-3.5 px-5 font-medium">Responsibility</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {CONTROL_PLANE_ENDPOINTS.map((ep) => (
                <tr key={ep.path} className="align-top">
                  <td className="py-3.5 px-5 font-mono text-xs text-accent whitespace-nowrap">
                    {ep.method}
                  </td>
                  <td className="py-3.5 px-5 font-mono text-xs text-ink whitespace-nowrap">
                    {ep.path}
                  </td>
                  <td className="py-3.5 px-5 font-mono text-xs text-ink-muted whitespace-nowrap">
                    {ep.area}
                  </td>
                  <td className="py-3.5 px-5 text-xs sm:text-sm text-ink-secondary">
                    {ep.description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="pt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle text-sm">
          <span className="text-ink-muted">
            Want exact request schemas and curl examples?
          </span>
          <button
            type="button"
            onClick={() => onNavigate('docs', 'api-proxy')}
            className="inline-flex items-center gap-1.5 font-medium text-ink hover:text-accent transition-colors cursor-pointer"
          >
            <span>Open API Proxy Documentation</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </section>
    </div>
  );
}
