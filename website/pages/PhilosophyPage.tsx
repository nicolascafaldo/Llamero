import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { KineticSlashes } from '../../src/components/LlameroMark';
import { DOCTRINE_TENETS, OPERATIONAL_MODES, SITE_IMAGES } from '../siteData';
import { SiteMedia } from '../components/SiteMedia';
import type { SitePageId } from '../types';

interface PhilosophyPageProps {
  onNavigate: (page: SitePageId, docAnchor?: string) => void;
}

export function PhilosophyPage({ onNavigate }: PhilosophyPageProps) {
  const [selectedMode, setSelectedMode] = useState<string>(OPERATIONAL_MODES[0].id);
  const currentMode =
    OPERATIONAL_MODES.find((m) => m.id === selectedMode) || OPERATIONAL_MODES[0];

  return (
    <div className="space-y-24 pb-24">
      {/* Editorial Header */}
      <section className="pt-12 sm:pt-16 lg:pt-20">
        <div className="max-w-7xl mx-auto px-6 sm:px-8 space-y-10">
          <div className="max-w-3xl space-y-5">
            <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted">
              <span>Philosophy &amp; Doctrine</span>
              <span aria-hidden="true">/</span>
              <span>Free Intelligence</span>
              <span aria-hidden="true">/</span>
              <span>MODES.md</span>
            </div>

            <h1 className="kinetic-heading text-balance text-[clamp(2.3rem,4.2vw,3.75rem)] leading-[1.06] text-ink">
              Intelligence is infrastructure. Own the metal, read the config, hold the trigger.
            </h1>

            <p className="text-base sm:text-lg text-ink-secondary leading-relaxed">
              Modern AI tooling increasingly trades local control for opaque cloud endpoints,
              undocumented prompt pipelines, and silent telemetry. Llamero is built from the
              opposite premise: open weights compiled natively against your workstation, static GGUF
              verification before anything hits GPU memory, plain-text manifests you can audit in
              seconds, 17 focused specialist personas under explicit human approvals, and loopback
              binding with optional encrypted WireGuard or Tor tunnels when you need remote access.
            </p>
          </div>

          <SiteMedia
            src={SITE_IMAGES.philosophyArchitecture}
            alt="Minimalist brutalist concrete and brushed steel research architecture with sharp diagonal daylight"
            caption="Structural clarity over hidden magic — every layer from CMake flags to tool permissions is inspectable."
            aspectClass="aspect-[21/9] min-h-[220px]"
          />
        </div>
      </section>

      {/* Five Tenets of the Llamero Doctrine */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-10">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-border-subtle pb-6">
          <div className="space-y-2">
            <div className="text-xs font-mono text-ink-muted">Part I · Engineering Tenets</div>
            <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
              Five non-negotiable rules behind every commit.
            </h2>
          </div>
          <div className="text-xs font-mono text-ink-muted">
            Apache License 2.0 · Zero Telemetry
          </div>
        </div>

        <div className="divide-y divide-border-subtle border-t border-b border-border-subtle">
          {DOCTRINE_TENETS.map((tenet) => (
            <article
              key={tenet.index}
              className="py-8 sm:py-10 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10"
            >
              <div className="lg:col-span-5 space-y-2.5">
                <div className="font-mono text-xs text-accent tabular-nums">
                  Tenet {tenet.index}
                </div>
                <h3 className="kinetic-heading text-xl sm:text-2xl text-ink">
                  {tenet.index}. {tenet.title}
                </h3>
                <p className="text-sm font-medium text-ink-secondary leading-relaxed">
                  {tenet.summary}
                </p>
              </div>
              <div className="lg:col-span-7 flex items-center">
                <p className="text-sm sm:text-[15px] text-ink-muted leading-relaxed">
                  {tenet.detail}
                </p>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Operational Modes Doctrine (from MODES.md) */}
      <section className="max-w-7xl mx-auto px-6 sm:px-8 space-y-10">
        <div className="space-y-3 max-w-3xl">
          <div className="text-xs font-mono text-ink-muted">
            Part II · Sensitive-Space Governance (MODES.md)
          </div>
          <h2 className="kinetic-heading text-2xl sm:text-3xl text-ink text-balance">
            Three explicit modes before touching sensitive spaces.
          </h2>
          <p className="text-sm sm:text-[15px] text-ink-secondary leading-relaxed">
            Ordinary coding, writing, math, and design run in General mode without ceremony. Whenever
            a task crosses into security analysis, hardware firmware, or external git, cloud, and CAD
            mutations, Llamero’s mode-router requires declaring the exact posture before acting.
          </p>
        </div>

        {/* Interactive Mode Selector Tabs */}
        <div className="border border-border-subtle bg-surface">
          <div
            role="tablist"
            aria-label="Operational Modes"
            className="grid grid-cols-1 sm:grid-cols-3 border-b border-border-subtle divide-y sm:divide-y-0 sm:divide-x divide-border-subtle"
          >
            {OPERATIONAL_MODES.map((mode) => {
              const active = mode.id === currentMode.id;
              return (
                <button
                  key={mode.id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => setSelectedMode(mode.id)}
                  className={`text-left px-6 py-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                    active
                      ? 'bg-elevated text-ink'
                      : 'bg-surface text-ink-muted hover:text-ink hover:bg-elevated/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs tabular-nums text-accent">
                      {mode.index}
                    </span>
                    {active && <KineticSlashes size="xs" />}
                  </div>
                  <div className="mt-2 kinetic-heading text-lg text-ink">{mode.name}</div>
                  <div className="mt-1 text-xs font-mono text-ink-muted">{mode.posture}</div>
                </button>
              );
            })}
          </div>

          <div role="tabpanel" className="p-7 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-5 space-y-4">
              <div className="text-xs font-mono text-ink-muted">Scope &amp; Trigger Conditions</div>
              <h3 className="kinetic-heading text-2xl text-ink">{currentMode.name}</h3>
              <p className="text-sm text-ink-secondary leading-relaxed">{currentMode.appliesTo}</p>
            </div>

            <div className="lg:col-span-7 space-y-4">
              <div className="text-xs font-mono text-ink-muted">Mandatory Operational Rules</div>
              <ol className="space-y-4">
                {currentMode.rules.map((rule, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-4 pb-4 border-b border-border-subtle last:border-b-0 last:pb-0"
                  >
                    <span className="font-mono text-xs text-accent tabular-nums pt-0.5 shrink-0">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="text-sm text-ink-secondary leading-relaxed">{rule}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>

        {/* Routing Summary Matrix */}
        <div className="space-y-4">
          <h3 className="kinetic-heading text-lg text-ink">Mode Routing Summary</h3>
          <div className="overflow-x-auto border border-border-subtle bg-surface">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-subtle bg-elevated/60 text-xs font-mono text-ink-muted">
                  <th className="py-3.5 px-5 font-medium">Task Surface</th>
                  <th className="py-3.5 px-5 font-medium">Assigned Mode</th>
                  <th className="py-3.5 px-5 font-medium">Write / Mutation Posture</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle text-ink-secondary">
                <tr>
                  <td className="py-3.5 px-5">Auditing, scanning, code/PR review, firmware analysis</td>
                  <td className="py-3.5 px-5 font-mono text-xs text-ink">Assurance</td>
                  <td className="py-3.5 px-5 text-xs text-ink-muted">Read-only · evidence-cited findings</td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5">Firmware pulling, flashing, ECU programming, cleanroom rebuilds</td>
                  <td className="py-3.5 px-5 font-mono text-xs text-ink">Cleanroom</td>
                  <td className="py-3.5 px-5 text-xs text-ink-muted">Explicit device &amp; hash gate · backup + read-back</td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5">Git push/merge/PR, Cloud Run deploys, Onshape CAD releases</td>
                  <td className="py-3.5 px-5 font-mono text-xs text-ink">Utilities</td>
                  <td className="py-3.5 px-5 text-xs text-ink-muted">One-line scope confirmation on irreversible steps</td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5">Ordinary coding, refactoring, docs, math, UI engineering</td>
                  <td className="py-3.5 px-5 font-mono text-xs text-ink">General</td>
                  <td className="py-3.5 px-5 text-xs text-ink-muted">Governed by standard Plan / Build workspace policy</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs text-ink-muted">
            When a workflow straddles modes—for example, auditing a firmware binary and subsequently
            flashing a patched image—Llamero completes the Assurance phase in full, then re-confirms
            before entering Cleanroom.
          </p>
        </div>

        {/* Next Step Navigation */}
        <div className="pt-6 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle">
          <div className="text-sm text-ink-secondary">
            Ready to put this doctrine on your workstation?
          </div>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onNavigate('downloads')}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:text-accent-hover transition-colors cursor-pointer"
            >
              <span>Go to Downloads</span>
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('docs', 'workspace-modes')}
              className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink transition-colors cursor-pointer"
            >
              <span>Workspace Governance Docs</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
