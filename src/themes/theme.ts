export type ThemeId =
  | 'acidwave-69'
  | 'bedrock'
  | 'catawampus'
  | 'cluster-amber'
  | 'emerald-terminal'
  | 'free-intelligence'
  | 'grand-prix'
  | 'gruvbox-dark'
  | 'llamero-light'
  | 'nord-frost'
  | 'solarized-paper'
  | 'tokyo-night';

export interface ThemeOption {
  id: ThemeId;
  name: string;
  mode: 'light' | 'dark';
  swatches: string[];
}

export const THEMES: ThemeOption[] = [
  {
    id: 'acidwave-69',
    name: 'acidwave-69',
    mode: 'dark',
    swatches: ['#120E1F', '#FF2E97', '#00E5FF', '#FFD166'],
  },
  {
    id: 'bedrock',
    name: 'bedrock',
    mode: 'dark',
    swatches: ['#0B0F17', '#38BDF8', '#E6EDF7', '#34D399'],
  },
  {
    id: 'catawampus',
    name: 'catawampus',
    mode: 'dark',
    swatches: ['#181825', '#89B4FA', '#CBA6F7', '#F38BA8'],
  },
  {
    id: 'cluster-amber',
    name: 'cluster-amber',
    mode: 'dark',
    swatches: ['#0E0E10', '#E5A93C', '#F4F4F5', '#4ADE80'],
  },
  {
    id: 'emerald-terminal',
    name: 'emerald-terminal',
    mode: 'dark',
    swatches: ['#0A100D', '#10B981', '#ECFDF5', '#34D399'],
  },
  {
    id: 'free-intelligence',
    name: 'free-intelligence',
    mode: 'dark',
    swatches: ['#171A1F', '#E63946', '#F8FAFC', '#3B82F6'],
  },
  {
    id: 'grand-prix',
    name: 'grand-prix',
    mode: 'light',
    swatches: ['#C9CDD4', '#6CC400', '#EC4899', '#F97316'],
  },
  {
    id: 'gruvbox-dark',
    name: 'gruvbox-dark',
    mode: 'dark',
    swatches: ['#1D2021', '#FABD2F', '#FE8019', '#B8BB26'],
  },
  {
    id: 'llamero-light',
    name: 'llamero-light',
    mode: 'light',
    swatches: ['#FAFAFB', '#1D4ED8', '#0F172A', '#15803D'],
  },
  {
    id: 'nord-frost',
    name: 'nord-frost',
    mode: 'dark',
    swatches: ['#1E2430', '#88C0D0', '#ECEFF4', '#A3BE8C'],
  },
  {
    id: 'solarized-paper',
    name: 'solarized-paper',
    mode: 'light',
    swatches: ['#F4EFE3', '#0D9488', '#D97706', '#1C2B33'],
  },
  {
    id: 'tokyo-night',
    name: 'tokyo-night',
    mode: 'dark',
    swatches: ['#16161E', '#7AA2F7', '#BB9AF7', '#9ECE6A'],
  },
];

const STORAGE_KEY = 'llamero_theme_id';

const LEGACY_THEME_MAP: Record<string, ThemeId> = {
  'opencode-dark': 'cluster-amber',
  'carbon-amber': 'cluster-amber',
  'antigravity-obsidian': 'bedrock',
  'obsidian-dark': 'bedrock',
  'llamad-light': 'llamero-light',
  'synthwave-84': 'acidwave-69',
  'catppuccin-mocha': 'catawampus',
};

export function loadSavedTheme(): ThemeId {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const normalized = (LEGACY_THEME_MAP[raw] || raw) as ThemeId;
      if (THEMES.some((t) => t.id === normalized)) return normalized;
    }
  } catch {
    // ignore
  }
  return 'free-intelligence';
}

export function applyTheme(id: ThemeId): void {
  const normalized = (LEGACY_THEME_MAP[id] || id) as ThemeId;
  const theme =
    THEMES.find((t) => t.id === normalized) ||
    THEMES.find((t) => t.id === 'free-intelligence') ||
    THEMES[0];
  const root = document.documentElement;
  root.setAttribute('data-theme', theme.id);
  if (theme.mode === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme.id);
  } catch {
    // ignore
  }
}
