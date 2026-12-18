import React, { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { LlameroIcon } from '../src/components/LlameroMark';
import type { ThemeId } from '../src/themes/theme';
import type { PublicDownloadsPayload, SitePageId } from './types';
import { OverviewPage } from './pages/OverviewPage';
import { PhilosophyPage } from './pages/PhilosophyPage';
import { DownloadsPage } from './pages/DownloadsPage';
import { DocsPage } from './pages/DocsPage';
import { ArchitecturePage } from './pages/ArchitecturePage';

interface PublicSiteProps {
  page: SitePageId;
  docChapterId?: string;
  themeId: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  onNavigate: (page: SitePageId, docAnchor?: string) => void;
  onOpenStudio: () => void;
}

const NAV_ITEMS: { id: SitePageId; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'philosophy', label: 'Philosophy' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'docs', label: 'Docs' },
  { id: 'architecture', label: 'Architecture' },
];

export function PublicSite({
  page,
  docChapterId,
  themeId,
  onSelectTheme,
  onNavigate,
  onOpenStudio,
}: PublicSiteProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [downloadsMeta, setDownloadsMeta] = useState<PublicDownloadsPayload | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch('/api/public/downloads-meta', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PublicDownloadsPayload | null) => {
        if (active && data) {
          setDownloadsMeta(data);
        }
      })
      .catch(() => {
        // gracefully fall back to static defaults when served offline
      })
      .finally(() => {
        if (active) setMetaLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page]);

  useEffect(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    setMobileMenuOpen(false);
  }, [page, docChapterId]);

  const handleNavClick = (nextPage: SitePageId, anchor?: string) => {
    onNavigate(nextPage, anchor);
    setMobileMenuOpen(false);
  };

  return (
    <div
      ref={scrollContainerRef}
      className="h-screen w-full overflow-y-auto scroll-smooth bg-canvas kinetic-canvas-bg text-ink flex flex-col"
    >
      {/* Top Bar Contract: Single Row, 3 Zones separated by gap-8 */}
      <header className="sticky top-0 z-40 border-b border-border-subtle bg-canvas/92 backdrop-blur-sm shrink-0">
        <div className="max-w-7xl mx-auto px-6 sm:px-8 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => handleNavClick('overview')}
            className="inline-flex items-center gap-2 text-ink hover:text-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <LlameroIcon className="h-5 w-5 text-accent shrink-0" />
            <span className="font-display italic text-base font-bold tracking-[-0.03em] uppercase leading-none">
              Llamero
            </span>
          </button>

          {/* Zone 2: 5 Clean Single-Line Text Navigation Links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium"
          >
            {NAV_ITEMS.map((item) => {
              const active = page === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item.id)}
                  className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-accent text-ink'
                      : 'border-transparent text-ink-muted hover:text-ink hover:border-border-strong'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action (+ Mobile Menu Button on narrow screens) */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenStudio}
              className="kinetic-btn bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Studio
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              className="md:hidden inline-flex items-center justify-center h-9 w-9 border border-border-subtle text-ink hover:border-accent transition-colors cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="md:hidden border-t border-border-subtle bg-surface px-6 py-4 flex flex-col gap-1"
          >
            {NAV_ITEMS.map((item) => {
              const active = page === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item.id)}
                  className={`text-left px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-elevated text-ink'
                      : 'text-ink-muted hover:text-ink hover:bg-elevated/50'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        )}
      </header>

      {/* Main Routed Page Content */}
      <main className="flex-1 w-full">
        {page === 'overview' && (
          <OverviewPage
            themeId={themeId}
            onSelectTheme={onSelectTheme}
            onNavigate={handleNavClick}
            onOpenStudio={onOpenStudio}
            meta={downloadsMeta}
          />
        )}
        {page === 'philosophy' && <PhilosophyPage onNavigate={handleNavClick} />}
        {page === 'downloads' && (
          <DownloadsPage
            meta={downloadsMeta}
            loading={metaLoading}
            onNavigate={handleNavClick}
          />
        )}
        {page === 'docs' && <DocsPage initialChapterId={docChapterId} />}
        {page === 'architecture' && (
          <ArchitecturePage onNavigate={handleNavClick} onOpenStudio={onOpenStudio} />
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="border-t border-border-subtle bg-surface/80 shrink-0">
        <div className="max-w-7xl mx-auto px-6 sm:px-8 py-12 grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
          <div className="md:col-span-5 space-y-3">
            <div className="inline-flex items-center gap-2 text-ink">
              <LlameroIcon className="h-5 w-5 text-accent shrink-0" />
              <span className="font-display italic text-base font-bold tracking-[-0.03em] uppercase">
                Llamero
              </span>
            </div>
            <p className="text-xs text-ink-muted leading-relaxed max-w-sm">
              Sovereign local AI workstation: bare-metal llama.cpp runtime, pre-load GGUF security
              scanner, governed Plan/Build agent studio with 17 specialist personas, and
              WireGuard/Tor private tunnels. Released under the Apache License 2.0.
            </p>
          </div>

          <div className="md:col-span-4 grid grid-cols-2 gap-6 text-xs">
            <div className="space-y-2.5">
              <div className="font-mono text-ink">Site</div>
              <ul className="space-y-2 text-ink-muted">
                {NAV_ITEMS.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => handleNavClick(item.id)}
                      className="hover:text-ink transition-colors cursor-pointer"
                    >
                      {item.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5">
              <div className="font-mono text-ink">Manual</div>
              <ul className="space-y-2 text-ink-muted">
                <li>
                  <button
                    type="button"
                    onClick={() => handleNavClick('docs', 'quickstart')}
                    className="hover:text-ink transition-colors cursor-pointer"
                  >
                    Quickstart
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => handleNavClick('docs', 'huggingface')}
                    className="hover:text-ink transition-colors cursor-pointer"
                  >
                    GGUF Security
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => handleNavClick('docs', 'workspace-modes')}
                    className="hover:text-ink transition-colors cursor-pointer"
                  >
                    Workspace &amp; Personas
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => handleNavClick('docs', 'extensions')}
                    className="hover:text-ink transition-colors cursor-pointer"
                  >
                    MCP &amp; Extensions
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => handleNavClick('docs', 'private-networking')}
                    className="hover:text-ink transition-colors cursor-pointer"
                  >
                    Private Tunnels
                  </button>
                </li>
              </ul>
            </div>
          </div>

          <div className="md:col-span-3 space-y-3 md:text-right">
            <div className="font-mono text-xs text-ink">Workstation</div>
            <div className="flex md:justify-end">
              <button
                type="button"
                onClick={onOpenStudio}
                className="border border-border-strong px-4 py-2 text-xs font-mono text-ink hover:border-accent hover:text-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Launch Live Studio
              </button>
            </div>
            <div className="text-[11px] font-mono text-ink-muted">
              Free Intelligence · Local-First
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
