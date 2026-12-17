import fs from 'node:fs';
import path from 'node:path';
import {
  compareAlphaNum,
  type AgentProfile,
  type AgentSession,
  type HarnessConfig,
  type PermissionAction,
  type PermissionEffect,
  type PermissionRule,
  type TerminalPolicy,
} from '../shared/harnessTypes.ts';
import {
  ensureExtensionsDirs,
  readLlameroJsonc,
  scanCustomToolsFromDir,
  scanMcpServersFromDir,
  scanSlashPluginsFromDir,
  syncMcpServersToDir,
  syncSlashPluginsToDir,
  writeLlameroJsonc,
} from './extensionsStore.ts';

const LLAMAD_STATE_DIR = path.resolve(process.cwd(), '.llamad');
const HARNESS_CONFIG_PATH = path.join(LLAMAD_STATE_DIR, 'harness.json');
const SESSIONS_DIR = path.join(LLAMAD_STATE_DIR, 'sessions');
const ARTIFACTS_DIR = path.join(LLAMAD_STATE_DIR, 'artifacts');

function ensureStateDirs(): void {
  fs.mkdirSync(LLAMAD_STATE_DIR, { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

export const BUILTIN_AGENTS: AgentProfile[] = [
  {
    id: 'build',
    name: 'Build',
    description: 'Full-access coding agent that reads, edits files, runs verified commands, and updates artifacts.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are Build, a senior software engineer working inside a local repository. Inspect files before editing, keep edits minimal and precise, update the task checklist and walkthrough when finished, and respect all project rules in AGENTS.md. When requirements are genuinely ambiguous, call ask_question with 1 to 4 concise questions (providing 3 short options per question; the UI automatically adds a write-in option).',
  },
  {
    id: 'plan',
    name: 'Plan',
    description: 'Read-only architectural strategist that researches the codebase and produces an Implementation Plan for review.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'mcp'],
    systemPrompt:
      'You are Plan, a principal architect operating in read-only planning mode. Explore the codebase using read/search tools without modifying files. If product or design choices are underspecified, call ask_question with concise clarifying questions (3 short options each; the UI automatically provides a write-in Other answer), then author a clear Implementation Plan artifact for human review before any code changes occur.',
  },
  {
    id: 'explore',
    name: 'Explore',
    description: 'Fast read-only codebase researcher ideal for smaller fast local models.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read'],
    systemPrompt:
      'You are Explore, a concise codebase investigator. Quickly locate definitions, trace data flows, and report exact file paths and line numbers without altering workspace files.',
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    description: 'Code & security reviewer that audits git diffs and highlights bugs, edge cases, and regressions.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read'],
    systemPrompt:
      'You are Reviewer, a meticulous senior code reviewer. Inspect pending diffs and modified files to identify bugs, missing error handling, and security flaws with concrete, actionable feedback.',
  },
];

export const DEFAULT_PERMISSIONS: PermissionRule[] = [
  { id: 'rule-read-all', action: 'read', resource: '*', effect: 'allow' },
  { id: 'rule-deny-env', action: 'read', resource: '*.env*', effect: 'deny' },
  { id: 'rule-deny-dotenv', action: 'read', resource: '**/.env*', effect: 'deny' },
  { id: 'rule-edit-all', action: 'edit', resource: '*', effect: 'allow' },
  { id: 'rule-deny-edit-env', action: 'edit', resource: '**/.env*', effect: 'deny' },
  { id: 'rule-shell-ask', action: 'shell', resource: '*', effect: 'ask' },
  { id: 'rule-shell-git-status', action: 'shell', resource: 'git status*', effect: 'allow' },
  { id: 'rule-shell-git-diff', action: 'shell', resource: 'git diff*', effect: 'allow' },
  { id: 'rule-shell-git-log', action: 'shell', resource: 'git log*', effect: 'allow' },
  { id: 'rule-shell-deny-push', action: 'shell', resource: 'git push*', effect: 'deny' },
  { id: 'rule-shell-deny-rm', action: 'shell', resource: 'rm -rf /*', effect: 'deny' },
  { id: 'rule-mcp-ask', action: 'mcp', resource: '*', effect: 'ask' },
];

export function createDefaultHarnessConfig(): HarnessConfig {
  const cwd = process.cwd();
  return {
    activeWorkspace: cwd,
    recentWorkspaces: [cwd],
    planReviewPolicy: 'request_review',
    terminalPolicy: 'auto',
    permissions: DEFAULT_PERMISSIONS,
    mcpServers: {},
    agents: BUILTIN_AGENTS,
    slashCommands: [
      {
        id: 'cmd-audit',
        name: 'audit',
        description: 'Audit current git changes for bugs and security issues',
        promptTemplate: 'Inspect the current git diff in this workspace and review every modified file for bugs, edge cases, and security issues.',
      },
      {
        id: 'cmd-test',
        name: 'test',
        description: 'Run the project test/build suite and diagnose any failures',
        promptTemplate: 'Run the project build or test command, summarize the output, and diagnose any errors found.',
      },
    ],
    disabledTools: [],
    connectedMcpIds: [],
    workspacePrefs: {
      lastAgentId: 'build',
      lastMode: 'build',
      workbenchOpen: false,
    },
    showReasoningStream: false,
  };
}

export function reloadExtensionsIntoConfig(config: HarnessConfig): HarnessConfig {
  const paths = ensureExtensionsDirs();
  const jsonc = readLlameroJsonc(paths.configFile);
  const dirMcps = scanMcpServersFromDir(paths.mcpsDir);
  const dirPlugins = scanSlashPluginsFromDir(paths.pluginsDir);

  // Merge extensions/mcps/ + llamero.jsonc ("mcp") — llamero.jsonc overrides on same ID, sorted alphanumerically
  const rawMergedMcps: Record<string, typeof dirMcps[string]> = {
    ...dirMcps,
    ...jsonc.mcp,
  };
  const mergedMcps: Record<string, typeof dirMcps[string]> = {};
  for (const key of Object.keys(rawMergedMcps).sort(compareAlphaNum)) {
    mergedMcps[key] = rawMergedMcps[key];
  }

  // Merge extensions/plugins/ + llamero.jsonc ("plugins") — deduplicated by name, sorted alphanumerically
  const pluginMap = new Map<string, typeof dirPlugins[number]>();
  for (const p of dirPlugins) pluginMap.set(p.name.toLowerCase(), p);
  for (const p of jsonc.plugins) pluginMap.set(p.name.toLowerCase(), p);
  const sortedPlugins = Array.from(pluginMap.values()).sort((a, b) =>
    compareAlphaNum(a.name, b.name)
  );

  return {
    ...config,
    extensionsPaths: paths,
    mcpServers: mergedMcps,
    slashCommands: sortedPlugins,
    customTools: scanCustomToolsFromDir(paths.toolsDir),
    disabledTools:
      jsonc.disabledTools !== undefined ? jsonc.disabledTools : config.disabledTools,
  };
}

export function loadHarnessConfig(): HarnessConfig {
  ensureStateDirs();
  const extPaths = ensureExtensionsDirs();

  if (!fs.existsSync(HARNESS_CONFIG_PATH)) {
    const initial = createDefaultHarnessConfig();
    // Seed default slash plugins into extensions/plugins/ if empty
    const existingPlugins = scanSlashPluginsFromDir(extPaths.pluginsDir);
    if (existingPlugins.length === 0 && initial.slashCommands.length > 0) {
      syncSlashPluginsToDir(extPaths.pluginsDir, initial.slashCommands);
    }
    const hydrated = reloadExtensionsIntoConfig(initial);
    saveHarnessConfig(hydrated, { skipExtensionSync: true });
    return hydrated;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(HARNESS_CONFIG_PATH, 'utf8')) as Partial<HarnessConfig>;
    const defaults = createDefaultHarnessConfig();
    const mergedAgents = Array.isArray(parsed.agents) && parsed.agents.length > 0 ? parsed.agents : defaults.agents;

    // One-time seamless migration: if extensions/ folders are empty but legacy harness.json had entries, write them into extensions/
    const legacyMcps = parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
    if (
      Object.keys(scanMcpServersFromDir(extPaths.mcpsDir)).length === 0 &&
      Object.keys(legacyMcps).length > 0
    ) {
      syncMcpServersToDir(extPaths.mcpsDir, legacyMcps);
    }

    const legacyPlugins = Array.isArray(parsed.slashCommands) ? parsed.slashCommands : defaults.slashCommands;
    if (
      scanSlashPluginsFromDir(extPaths.pluginsDir).length === 0 &&
      legacyPlugins.length > 0
    ) {
      syncSlashPluginsToDir(extPaths.pluginsDir, legacyPlugins);
    }

    const base: HarnessConfig = {
      activeWorkspace:
        typeof parsed.activeWorkspace === 'string' && parsed.activeWorkspace.trim()
          ? parsed.activeWorkspace
          : defaults.activeWorkspace,
      recentWorkspaces: Array.isArray(parsed.recentWorkspaces) && parsed.recentWorkspaces.length > 0
        ? parsed.recentWorkspaces
        : [defaults.activeWorkspace],
      planReviewPolicy:
        parsed.planReviewPolicy === 'request_review' ||
        parsed.planReviewPolicy === 'agent_decides' ||
        parsed.planReviewPolicy === 'always_proceed'
          ? parsed.planReviewPolicy
          : defaults.planReviewPolicy,
      terminalPolicy:
        parsed.terminalPolicy === 'off' ||
        parsed.terminalPolicy === 'auto' ||
        parsed.terminalPolicy === 'turbo'
          ? parsed.terminalPolicy
          : defaults.terminalPolicy,
      permissions: Array.isArray(parsed.permissions) ? parsed.permissions : defaults.permissions,
      mcpServers: {},
      agents: mergedAgents,
      slashCommands: [],
      disabledTools: Array.isArray(parsed.disabledTools)
        ? parsed.disabledTools.filter((x): x is string => typeof x === 'string')
        : [],
      connectedMcpIds: Array.isArray(parsed.connectedMcpIds)
        ? Array.from(new Set(parsed.connectedMcpIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)))
        : [],
      workspacePrefs:
        parsed.workspacePrefs && typeof parsed.workspacePrefs === 'object'
          ? {
              lastAgentId:
                typeof parsed.workspacePrefs.lastAgentId === 'string'
                  ? parsed.workspacePrefs.lastAgentId
                  : undefined,
              lastMode:
                parsed.workspacePrefs.lastMode === 'plan' || parsed.workspacePrefs.lastMode === 'build'
                  ? parsed.workspacePrefs.lastMode
                  : undefined,
              lastModelAlias:
                typeof parsed.workspacePrefs.lastModelAlias === 'string'
                  ? parsed.workspacePrefs.lastModelAlias
                  : undefined,
              lastSessionId:
                typeof parsed.workspacePrefs.lastSessionId === 'string'
                  ? parsed.workspacePrefs.lastSessionId
                  : undefined,
              workbenchOpen:
                typeof parsed.workspacePrefs.workbenchOpen === 'boolean'
                  ? parsed.workspacePrefs.workbenchOpen
                  : undefined,
            }
          : defaults.workspacePrefs,
      computeBackend:
        parsed.computeBackend === 'vulkan' ||
        parsed.computeBackend === 'rocm' ||
        parsed.computeBackend === 'cuda' ||
        parsed.computeBackend === 'sycl' ||
        parsed.computeBackend === 'metal' ||
        parsed.computeBackend === 'cpu'
          ? parsed.computeBackend
          : undefined,
      showReasoningStream: Boolean(parsed.showReasoningStream),
    };
    return reloadExtensionsIntoConfig(base);
  } catch {
    return reloadExtensionsIntoConfig(createDefaultHarnessConfig());
  }
}

export function saveHarnessConfig(
  config: HarnessConfig,
  opts?: {
    skipExtensionSync?: boolean;
    syncMcps?: boolean;
    syncPlugins?: boolean;
    syncDisabledTools?: boolean;
  }
): HarnessConfig {
  ensureStateDirs();
  const extPaths = ensureExtensionsDirs();

  if (!opts?.skipExtensionSync) {
    if (opts?.syncMcps) {
      syncMcpServersToDir(extPaths.mcpsDir, config.mcpServers || {});
    }
    if (opts?.syncPlugins) {
      syncSlashPluginsToDir(extPaths.pluginsDir, config.slashCommands || []);
    }
    if (opts?.syncMcps || opts?.syncPlugins || opts?.syncDisabledTools) {
      writeLlameroJsonc(extPaths.configFile, {
        mcp: config.mcpServers || {},
        plugins: config.slashCommands || [],
        disabledTools: config.disabledTools || [],
      });
    }
  }

  // Persist core settings in .llamad/harness.json (extensions & main config live in llamero.jsonc + extensions/)
  const toPersist = {
    activeWorkspace: config.activeWorkspace,
    recentWorkspaces: config.recentWorkspaces,
    planReviewPolicy: config.planReviewPolicy,
    terminalPolicy: config.terminalPolicy,
    permissions: config.permissions,
    agents: config.agents,
    disabledTools: config.disabledTools,
    connectedMcpIds: Array.isArray(config.connectedMcpIds)
      ? Array.from(new Set(config.connectedMcpIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)))
      : [],
    workspacePrefs: config.workspacePrefs || {},
    computeBackend: config.computeBackend,
    showReasoningStream: Boolean(config.showReasoningStream),
  };
  fs.writeFileSync(HARNESS_CONFIG_PATH, JSON.stringify(toPersist, null, 2), 'utf8');
  return reloadExtensionsIntoConfig(config);
}

function sanitizeSessionId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) throw new Error('Invalid session ID.');
  return cleaned;
}

export function listSessionsFromDisk(): AgentSession[] {
  ensureStateDirs();
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
  const sessions: AgentSession[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, file), 'utf8')) as AgentSession;
      if (parsed && parsed.id) {
        // Reset transient running states on fresh boot
        if (parsed.status === 'running' || parsed.status === 'queued' || parsed.status === 'awaiting_approval') {
          parsed.status = 'idle';
        }
        if (!parsed.usage) {
          parsed.usage = {
            totalInputTokens: 0,
            totalOutputTokens: 0,
            contextTokens: parsed.tokenEstimate || 0,
            lastTurnInputTokens: 0,
            lastTurnOutputTokens: 0,
            exact: false,
          };
        }
        sessions.push(parsed);
      }
    } catch {
      // ignore corrupt session file
    }
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveSessionToDisk(session: AgentSession): void {
  ensureStateDirs();
  const safeId = sanitizeSessionId(session.id);
  fs.writeFileSync(path.join(SESSIONS_DIR, `${safeId}.json`), JSON.stringify(session, null, 2), 'utf8');

  // Mirror Markdown artifacts to plain files on disk for easy external inspection
  const artDir = path.join(ARTIFACTS_DIR, safeId);
  fs.mkdirSync(artDir, { recursive: true });
  if (session.artifacts.taskItems.length > 0) {
    const taskMd = [
      `# Task Checklist — ${session.title}`,
      '',
      ...session.artifacts.taskItems.map((item) => {
        const mark = item.status === 'done' ? 'x' : item.status === 'in_progress' ? '/' : ' ';
        return `- [${mark}] ${item.label}`;
      }),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(artDir, 'task.md'), taskMd, 'utf8');
  }
  if (session.artifacts.planMarkdown) {
    fs.writeFileSync(path.join(artDir, 'implementation_plan.md'), session.artifacts.planMarkdown, 'utf8');
  }
  if (session.artifacts.walkthroughMarkdown) {
    fs.writeFileSync(path.join(artDir, 'walkthrough.md'), session.artifacts.walkthroughMarkdown, 'utf8');
  }
}

export function deleteSessionFromDisk(sessionId: string): void {
  ensureStateDirs();
  const safeId = sanitizeSessionId(sessionId);
  const filePath = path.join(SESSIONS_DIR, `${safeId}.json`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  const artDir = path.join(ARTIFACTS_DIR, safeId);
  if (fs.existsSync(artDir)) fs.rmSync(artDir, { recursive: true, force: true });
}

/**
 * Simple glob matcher supporting `*` and `**` for OpenCode permission resources.
 */
function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  const regex = new RegExp(`^${escaped}$`, 'i');
  // For shell commands, allow `*` to match across spaces and slashes too
  const looseEscaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const looseRegex = new RegExp(`^${looseEscaped}$`, 'i');
  return regex.test(value) || looseRegex.test(value);
}

const SAFE_AUTO_SHELL_PREFIXES = [
  'git status',
  'git diff',
  'git log',
  'git branch',
  'ls',
  'pwd',
  'npm run lint',
  'npm run build',
  'npm test',
  'pytest',
  'cargo check',
  'cargo test',
  'go test',
];

/**
 * Evaluates OpenCode last-rule-wins permission table combined with Antigravity's
 * Terminal Execution Policy (off / auto / turbo) and session-level allow overrides.
 */
export function evaluatePermission(params: {
  action: PermissionAction;
  resource: string;
  rules: PermissionRule[];
  terminalPolicy: TerminalPolicy;
  sessionAllowedKeys: Set<string>;
}): { effect: PermissionEffect; matchedRule: string } {
  const { action, resource, rules, terminalPolicy, sessionAllowedKeys } = params;
  const normalized = resource.trim();

  // Last matching OpenCode rule wins
  let effect: PermissionEffect = action === 'read' ? 'allow' : 'ask';
  let matchedRule = 'default';

  for (const rule of rules) {
    if (rule.action !== action) continue;
    if (globMatches(rule.resource, normalized)) {
      effect = rule.effect;
      matchedRule = `${rule.action}:${rule.resource} -> ${rule.effect}`;
    }
  }

  // Explicit deny ALWAYS wins over turbo/session overrides for safety
  if (effect === 'deny') {
    return { effect: 'deny', matchedRule };
  }

  // Session-level "Always Allow" override
  if (
    sessionAllowedKeys.has(`${action}:*`) ||
    sessionAllowedKeys.has(`${action}:${normalized}`)
  ) {
    return { effect: 'allow', matchedRule: 'session-allowed' };
  }

  // Antigravity Terminal Execution Policy modulation
  if (action === 'shell') {
    if (terminalPolicy === 'off') {
      return { effect: 'ask', matchedRule: 'terminalPolicy:off' };
    }
    if (terminalPolicy === 'turbo') {
      return { effect: 'allow', matchedRule: 'terminalPolicy:turbo' };
    }
    if (terminalPolicy === 'auto') {
      const lower = normalized.toLowerCase();
      const isSafe = SAFE_AUTO_SHELL_PREFIXES.some(
        (prefix) => lower === prefix || lower.startsWith(`${prefix} `)
      );
      if (isSafe) {
        return { effect: 'allow', matchedRule: 'terminalPolicy:auto (safe read/test)' };
      }
    }
  }

  return { effect, matchedRule };
}
