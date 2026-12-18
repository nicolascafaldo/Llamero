import type { ComputeBackendId } from './types.js';

export type AgentMode = 'plan' | 'build';
export type PlanReviewPolicy = 'request_review' | 'agent_decides' | 'always_proceed';
export type TerminalPolicy = 'off' | 'auto' | 'turbo';
export type PermissionAction = 'read' | 'edit' | 'shell' | 'mcp';
export type PermissionEffect = 'allow' | 'ask' | 'deny';

export interface PermissionRule {
  id: string;
  action: PermissionAction;
  resource: string;
  effect: PermissionEffect;
}

export interface McpServerTimeout {
  startup?: number;
  catalog?: number;
  execution?: number;
}

export interface McpServerConfig {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  timeout?: number | McpServerTimeout;
  oauth?:
    | boolean
    | {
        clientId?: string;
        clientSecret?: string;
        scope?: string;
        authorizationUrl?: string;
        tokenUrl?: string;
      };
}

export interface McpToolInfo {
  serverId: string;
  serverName: string;
  /** Normalized universal lowercase kebab-case display/catalog name */
  name: string;
  /** Exact upstream MCP wire tool name used for tools/call */
  rawName?: string;
  namespacedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerRuntime {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  enabled: boolean;
  status: 'disconnected' | 'connected' | 'error';
  error?: string;
  hint?: string;
  authRequired?: boolean;
  oauthConnected?: boolean;
  stderr?: string[];
  exitCode?: number | null;
  lastCheckedAt?: number;
  tools: McpToolInfo[];
}

export function normalizeUniversalName(raw: string, fallback = 'item'): string {
  const cleaned = raw
    .trim()
    .replace(/^\/+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function compareAlphaNum(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export interface BuiltinToolCatalogItem {
  name: string;
  category: 'File Editing & Shell' | 'Planning & Artifacts' | 'Workspace Read & Search';
  description: string;
  modes: ('plan' | 'build')[];
  permissionAction: PermissionAction | 'none';
}

export const BUILTIN_TOOL_CATALOG: BuiltinToolCatalogItem[] = [
  {
    name: 'ask-question',
    category: 'Planning & Artifacts',
    description: 'Prompt the user with one or more multiple-choice questions (with 3 suggested options plus a write-in answer) to clarify requirements.',
    modes: ['plan', 'build'],
    permissionAction: 'none',
  },
  {
    name: 'list-files',
    category: 'Workspace Read & Search',
    description: 'List files and directory structure in the active workspace.',
    modes: ['plan', 'build'],
    permissionAction: 'read',
  },
  {
    name: 'patch-file',
    category: 'File Editing & Shell',
    description: 'Apply an exact snippet replacement inside an existing file.',
    modes: ['build'],
    permissionAction: 'edit',
  },
  {
    name: 'read-file',
    category: 'Workspace Read & Search',
    description: 'Read contents of any non-restricted file inside the workspace.',
    modes: ['plan', 'build'],
    permissionAction: 'read',
  },
  {
    name: 'run-command',
    category: 'File Editing & Shell',
    description: 'Execute a shell command in the workspace subject to terminal & permission policies.',
    modes: ['build'],
    permissionAction: 'shell',
  },
  {
    name: 'save-implementation-plan',
    category: 'Planning & Artifacts',
    description: 'Publish or update the Implementation Plan artifact for review.',
    modes: ['plan', 'build'],
    permissionAction: 'none',
  },
  {
    name: 'save-walkthrough',
    category: 'Planning & Artifacts',
    description: 'Publish or update the Summary walkthrough after completing work.',
    modes: ['plan', 'build'],
    permissionAction: 'none',
  },
  {
    name: 'search-files',
    category: 'Workspace Read & Search',
    description: 'Search text substrings across workspace source files.',
    modes: ['plan', 'build'],
    permissionAction: 'read',
  },
  {
    name: 'update-task-list',
    category: 'Planning & Artifacts',
    description: 'Maintain the structured task checklist in the right-hand Tasks tab.',
    modes: ['plan', 'build'],
    permissionAction: 'none',
  },
  {
    name: 'use-skill',
    category: 'Workspace Read & Search',
    description: 'Load full instructions from an installed skill or plugin (SKILL.md) by name.',
    modes: ['plan', 'build'],
    permissionAction: 'read',
  },
  {
    name: 'write-file',
    category: 'File Editing & Shell',
    description: 'Create or overwrite a file in the active workspace with diff preview.',
    modes: ['build'],
    permissionAction: 'edit',
  },
];

export interface ExtensionsPaths {
  configFile: string;
  rootDir: string;
  mcpsDir: string;
  toolsDir: string;
  pluginsDir: string;
}

export interface CustomToolDefinition {
  id: string;
  name: string;
  description: string;
  filePath: string;
  absPath: string;
  runtime: 'bash' | 'python3' | 'node' | 'binary' | 'manifest';
  command: string;
  args: string[];
  source: 'file' | 'manifest';
}

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  mode: AgentMode;
  modelAlias: string | null;
  systemPrompt: string;
  builtIn?: boolean;
  allowedActions: PermissionAction[];
}

export interface CustomSlashCommand {
  id: string;
  name: string;
  description: string;
  promptTemplate: string;
}

export interface WorkspacePrefs {
  lastAgentId?: string;
  lastMode?: AgentMode;
  lastPersonaId?: string | null;
  lastModelAlias?: string;
  lastSessionId?: string;
  workbenchOpen?: boolean;
}

export interface HarnessConfig {
  activeWorkspace: string;
  recentWorkspaces: string[];
  planReviewPolicy: PlanReviewPolicy;
  terminalPolicy: TerminalPolicy;
  permissions: PermissionRule[];
  mcpServers: Record<string, McpServerConfig>;
  /** Persisted IDs of MCP servers that should reconnect automatically on startup */
  connectedMcpIds?: string[];
  /** Persisted workspace & agent preferences across restarts */
  workspacePrefs?: WorkspacePrefs;
  /** Preferred compiled llama.cpp compute backend */
  computeBackend?: ComputeBackendId;
  agents: AgentProfile[];
  slashCommands: CustomSlashCommand[];
  disabledTools: string[];
  /** Stream hidden reasoning/thinking tokens live to the UI (off by default to save CPU/RAM) */
  showReasoningStream?: boolean;
  /** Legacy field kept optional for backward-compatible config parsing (tool loop is uncapped) */
  maxStepsPerTurn?: number;
  /** Unified single-source-of-truth directory paths (extensions/{mcps,tools,plugins}) */
  extensionsPaths?: ExtensionsPaths;
  /** Custom executable tools discovered inside extensions/tools/ */
  customTools?: CustomToolDefinition[];
}

export interface WorkspaceEntry {
  name: string;
  relativePath: string;
  type: 'file' | 'dir';
  sizeBytes?: number;
  children?: WorkspaceEntry[];
}

export interface GitChangeFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  diff: string;
}

export type ArtifactType = 'task' | 'plan' | 'walkthrough';

export interface TaskChecklistItem {
  id: string;
  label: string;
  status: 'pending' | 'in_progress' | 'done';
}

export interface ReviewComment {
  id: string;
  artifactType: ArtifactType | 'diff';
  sectionRef: string;
  selectedText?: string;
  body: string;
  resolved: boolean;
  createdAt: number;
}

export interface SessionArtifacts {
  taskItems: TaskChecklistItem[];
  planMarkdown: string;
  planUpdatedAt: number | null;
  walkthroughMarkdown: string;
  walkthroughUpdatedAt: number | null;
  comments: ReviewComment[];
}

export type ToolSourceKind = 'builtin' | 'custom' | 'mcp' | 'skill';

export interface ToolCallRecord {
  id: string;
  name: string;
  /** Human-friendly display name for the picked tool, skill, or MCP method */
  displayName?: string;
  /** Category indicating whether this invocation used a built-in tool, custom tool, MCP server, or skill */
  sourceKind?: ToolSourceKind;
  /** Source badge label such as server name for MCP or skill/plugin name */
  sourceLabel?: string;
  args: Record<string, unknown>;
  status: 'pending_approval' | 'pending_question' | 'running' | 'completed' | 'denied' | 'error';
  output?: string;
  diffPreview?: string;
  durationMs?: number;
  approvalId?: string;
  approvalReason?: string;
  questionId?: string;
  matchedRule?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  source: 'exact' | 'estimated';
}

export interface SessionTokenUsage {
  totalInputTokens: number;
  totalOutputTokens: number;
  contextTokens: number;
  lastTurnInputTokens: number;
  lastTurnOutputTokens: number;
  exact: boolean;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoning?: string;
  /** Core mode/agent active when this message was produced */
  agentId?: string;
  /** Optional persona refinement active when this message was produced */
  personaId?: string | null;
  /** Model alias active when this message was produced */
  modelAlias?: string;
  attachments?: string[];
  toolCalls?: ToolCallRecord[];
  usage?: TokenUsage;
  timestamp: number;
  compacted?: boolean;
}

export type SessionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_question'
  | 'awaiting_plan_review'
  | 'error';

export interface AgentSession {
  id: string;
  title: string;
  workspacePath: string;
  agentId: string;
  mode: AgentMode;
  /** Optional orthogonal persona that refines the Build/Plan system prompt */
  personaId?: string | null;
  modelAlias: string;
  status: SessionStatus;
  messages: AgentMessage[];
  artifacts: SessionArtifacts;
  tokenEstimate: number;
  usage: SessionTokenUsage;
  touchedFiles: string[];
  error?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PendingApproval {
  id: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  action: PermissionAction;
  resource: string;
  args: Record<string, unknown>;
  reason: string;
  matchedRule: string;
}

export interface AgentQuestionItem {
  id: string;
  question: string;
  options: string[];
  isMultiSelect?: boolean;
}

export interface PendingQuestion {
  id: string;
  sessionId: string;
  toolCallId: string;
  agentId: string;
  title?: string;
  questions: AgentQuestionItem[];
  createdAt: number;
}

export interface QuestionAnswerItem {
  questionId: string;
  question: string;
  selectedOptions: string[];
  customAnswer?: string;
}

export interface QuestionAnswerPayload {
  answers: QuestionAnswerItem[];
  skipped?: boolean;
}
