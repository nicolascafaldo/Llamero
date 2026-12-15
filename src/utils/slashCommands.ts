import {
  BUILTIN_TOOL_CATALOG,
  type CustomSlashCommand,
  type CustomToolDefinition,
  type McpServerRuntime,
} from '../../shared/harnessTypes';

export type SlashItemKind = 'command' | 'custom' | 'mcp' | 'tool';

export interface SlashCommandItem {
  name: string;
  description: string;
  kind: SlashItemKind;
  /** Exact tool name exposed to the agent runtime (for 'tool' and 'mcp') */
  toolName?: string;
  /** Prompt template for custom slash commands */
  promptTemplate?: string;
  /** Short aliases to help partial/natural matching */
  aliases?: string[];
}

export const BUILTIN_SLASH_COMMANDS: SlashCommandItem[] = [
  { name: 'compact', description: 'Compact conversation context', kind: 'command', aliases: ['compress', 'summarize'] },
  { name: 'plan', description: 'Switch to Plan agent', kind: 'command' },
  { name: 'build', description: 'Switch to Build agent', kind: 'command' },
  { name: 'init', description: 'Generate AGENTS.md in workspace root', kind: 'command' },
  { name: 'mcps', description: 'Configure MCP plugins', kind: 'command', aliases: ['mcp'] },
  { name: 'agents', description: 'Configure sub-agents & commands', kind: 'command', aliases: ['agent'] },
  { name: 'policies', description: 'Configure permissions & policies', kind: 'command', aliases: ['policy', 'permissions'] },
  { name: 'themes', description: 'Switch color theme', kind: 'command', aliases: ['theme'] },
  { name: 'mission', description: 'Open Mission Control inbox', kind: 'command' },
];

const TOOL_ALIASES: Record<string, string[]> = {
  list_files: ['ls', 'files', 'list'],
  read_file: ['read', 'cat', 'open'],
  search_files: ['search', 'grep', 'find'],
  write_file: ['write', 'create'],
  patch_file: ['patch', 'edit'],
  run_command: ['run', 'shell', 'exec', 'cmd', 'bash'],
  update_task_list: ['tasks', 'todo'],
  save_implementation_plan: ['save_plan'],
  save_walkthrough: ['walkthrough', 'summary'],
};

const KIND_PRIORITY: Record<SlashItemKind, number> = {
  command: 40,
  custom: 30,
  mcp: 20,
  tool: 10,
};

export function buildSlashCatalog(
  customCommands: CustomSlashCommand[],
  mcpRuntimes: McpServerRuntime[],
  disabledTools: string[] = [],
  customTools: CustomToolDefinition[] = []
): SlashCommandItem[] {
  const disabled = new Set(disabledTools);
  const items: SlashCommandItem[] = [...BUILTIN_SLASH_COMMANDS];

  for (const c of customCommands) {
    items.push({
      name: c.name,
      description: c.description,
      kind: 'custom',
      promptTemplate: c.promptTemplate,
    });
  }

  for (const rt of mcpRuntimes) {
    if (rt.status !== 'connected') continue;
    for (const t of rt.tools) {
      if (disabled.has(t.namespacedName)) continue;
      items.push({
        name: `${rt.id}:${t.name}`,
        description: `[${rt.name}] ${t.description}`,
        kind: 'mcp',
        toolName: t.namespacedName,
        aliases: [t.name, t.namespacedName],
      });
    }
  }

  for (const ct of customTools) {
    if (disabled.has(ct.name)) continue;
    items.push({
      name: ct.name,
      description: `[${ct.filePath}] ${ct.description}`,
      kind: 'tool',
      toolName: ct.name,
    });
  }

  for (const tool of BUILTIN_TOOL_CATALOG) {
    if (disabled.has(tool.name)) continue;
    items.push({
      name: tool.name,
      description: tool.description,
      kind: 'tool',
      toolName: tool.name,
      aliases: TOOL_ALIASES[tool.name],
    });
  }

  return items;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function scoreStringMatch(query: string, candidate: string): number {
  const c = candidate.toLowerCase();
  if (c === query) return 1000;
  if (c.startsWith(query)) {
    return 800 - Math.min(150, (c.length - query.length) * 4);
  }
  const idx = c.indexOf(query);
  if (idx !== -1) {
    return 550 - Math.min(150, idx * 8 + (c.length - query.length) * 2);
  }

  // Ordered subsequence match (e.g. "cmp" -> "compact", "rf" -> "read_file")
  let qi = 0;
  let gaps = 0;
  let lastMatch = -1;
  for (let ci = 0; ci < c.length && qi < query.length; ci++) {
    if (c[ci] === query[qi]) {
      if (lastMatch !== -1 && ci > lastMatch + 1) {
        gaps += ci - lastMatch - 1;
      }
      lastMatch = ci;
      qi++;
    }
  }
  if (qi === query.length) {
    return Math.max(200, 380 - gaps * 10 - (c.length - query.length) * 2);
  }

  // Small typo tolerance (e.g. "comapct" -> "compact", "biuld" -> "build")
  if (query.length >= 3 && Math.abs(c.length - query.length) <= 3) {
    const maxDist = query.length >= 5 ? 2 : 1;
    const dist = levenshtein(query, c);
    if (dist <= maxDist) {
      return 180 - dist * 50;
    }
  }

  return 0;
}

function scoreItem(query: string, item: SlashCommandItem): number {
  let best = scoreStringMatch(query, item.name);
  if (item.aliases) {
    for (const alias of item.aliases) {
      const aliasScore = scoreStringMatch(query, alias);
      if (aliasScore > 0) {
        // Slightly prefer direct name match over alias on exact tie
        best = Math.max(best, aliasScore - 15);
      }
    }
  }
  if (best === 0) return 0;
  return best + KIND_PRIORITY[item.kind];
}

export function rankSlashItems(
  query: string,
  catalog: SlashCommandItem[],
  limit = 10
): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return catalog.slice(0, limit);
  }
  // Ignore filesystem-like paths (e.g. "/home/user/file.ts")
  if (q.includes('/')) {
    return [];
  }

  return catalog
    .map((item) => ({ item, score: scoreItem(q, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.length - b.item.name.length)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function resolveClosestSlashItem(
  token: string,
  catalog: SlashCommandItem[]
): SlashCommandItem | null {
  const q = token.trim().toLowerCase();
  if (!q || q.includes('/')) return null;
  const ranked = rankSlashItems(q, catalog, 1);
  return ranked[0] || null;
}
