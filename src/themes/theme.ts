export type ThemeId =
  | 'free-intelligence'
  | 'opencode-dark'
  | 'antigravity-obsidian'
  | 'catppuccin-mocha'
  | 'tokyo-night'
  | 'gruvbox-dark'
  | 'llamad-light';

export interface ThemeOption {
  id: ThemeId;
  name: string;
  mode: 'light' | 'dark';
  swatches: string[];
}

export const THEMES: ThemeOption[] = [
  {
    id: 'free-intelligence',
    name: 'free-intelligence',
    mode: 'dark',
    swatches: ['#171A1F', '#E63946', '#F8FAFC', '#3B82F6'],
  },
  {
    id: 'opencode-dark',
    name: 'OpenCode Dark',
    mode: 'dark',
    swatches: ['#0E0E10', '#16161A', '#E5A93C'],
  },
  {
    id: 'antigravity-obsidian',
    name: 'Antigravity Obsidian',
    mode: 'dark',
    swatches: ['#0B0F17', '#111824', '#38BDF8'],
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    mode: 'dark',
    swatches: ['#181825', '#1E1E2E', '#89B4FA'],
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    mode: 'dark',
    swatches: ['#16161E', '#1A1B26', '#7AA2F7'],
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    mode: 'dark',
    swatches: ['#1D2021', '#282828', '#FABD2F'],
  },
  {
    id: 'llamad-light',
    name: 'Llamero Light',
    mode: 'light',
    swatches: ['#FAFAFB', '#FFFFFF', '#1D4ED8'],
  },
];

const STORAGE_KEY = 'llamero_theme_id';

export function loadSavedTheme(): ThemeId {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) as ThemeId | null;
    if (raw && THEMES.some((t) => t.id === raw)) return raw;
  } catch {
    // ignore
  }
  return 'free-intelligence';
}

export function applyTheme(id: ThemeId): void {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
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
