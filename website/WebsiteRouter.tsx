import React, { useCallback, useEffect, useState } from 'react';
import App from '../src/App';
import { PublicSite } from './PublicSite';
import type { SitePageId } from './types';
import { applyTheme, loadSavedTheme, type ThemeId } from '../src/themes/theme';

type RootMode =
  | { kind: 'site'; page: SitePageId; docChapterId?: string }
  | { kind: 'studio' };

function parseLocation(): RootMode {
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';

  if (pathname === '/studio' || pathname === '/app') {
    return { kind: 'studio' };
  }

  // Inside the offline Electron desktop shell, default '/' directly to Studio
  if (pathname === '/' && typeof window !== 'undefined' && window.llamadDesktop) {
    return { kind: 'studio' };
  }

  if (pathname === '/philosophy') {
    return { kind: 'site', page: 'philosophy' };
  }
  if (pathname === '/downloads') {
    return { kind: 'site', page: 'downloads' };
  }
  if (pathname === '/architecture') {
    return { kind: 'site', page: 'architecture' };
  }
  if (pathname === '/docs' || pathname.startsWith('/docs/')) {
    const chapter = pathname.startsWith('/docs/') ? pathname.slice('/docs/'.length) : undefined;
    return { kind: 'site', page: 'docs', docChapterId: chapter || undefined };
  }

  return { kind: 'site', page: 'overview' };
}

function buildPath(mode: RootMode): string {
  if (mode.kind === 'studio') return '/studio';
  if (mode.page === 'overview') return '/';
  if (mode.page === 'docs' && mode.docChapterId) {
    return `/docs/${encodeURIComponent(mode.docChapterId)}`;
  }
  return `/${mode.page}`;
}

export function RootRouter() {
  const [route, setRoute] = useState<RootMode>(() => parseLocation());
  const [themeId, setThemeId] = useState<ThemeId>(() => loadSavedTheme());

  useEffect(() => {
    applyTheme(themeId);
  }, [themeId]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseLocation());
      setThemeId(loadSavedTheme());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const pushRoute = useCallback((next: RootMode) => {
    const nextPath = buildPath(next);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setRoute(next);
    setThemeId(loadSavedTheme());
  }, []);

  const handleNavigateSite = useCallback(
    (page: SitePageId, docAnchor?: string) => {
      pushRoute({ kind: 'site', page, docChapterId: docAnchor });
    },
    [pushRoute]
  );

  const handleOpenStudio = useCallback(() => {
    pushRoute({ kind: 'studio' });
  }, [pushRoute]);

  const handleSelectTheme = useCallback((next: ThemeId) => {
    setThemeId(next);
    applyTheme(next);
  }, []);

  if (route.kind === 'studio') {
    return <App onOpenPublicSite={() => handleNavigateSite('overview')} />;
  }

  return (
    <PublicSite
      page={route.page}
      docChapterId={route.docChapterId}
      themeId={themeId}
      onSelectTheme={handleSelectTheme}
      onNavigate={handleNavigateSite}
      onOpenStudio={handleOpenStudio}
    />
  );
}
