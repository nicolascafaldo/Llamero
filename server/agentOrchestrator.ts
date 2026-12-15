import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  compareAlphaNum,
  normalizeUniversalName,
  type AgentMessage,
  type AgentMode,
  type AgentSession,
  type ArtifactType,
  type HarnessConfig,
  type PendingApproval,
  type PermissionAction,
  type ReviewComment,
  type TaskChecklistItem,
  type ToolCallRecord,
} from '../shared/harnessTypes.ts';
import type { LlamaLifecycleManager } from './lifecycle.ts';
import {
  deleteSessionFromDisk,
  evaluatePermission,
  listSessionsFromDisk,
  loadHarnessConfig,
  reloadExtensionsIntoConfig,
  saveHarnessConfig,
  saveSessionToDisk,
} from './harnessStore.ts';
import {
  createCustomToolScript,
  deleteCustomToolFile,
  runCustomTool,
} from './extensionsStore.ts';
import { parseProviderModelAlias } from './providerRouter.ts';
import type { McpManager } from './mcpManager.ts';
import {
  flattenWorkspaceFiles,
  generateAgentsMdDraft,
  listWorkspaceTree,
  patchWorkspaceFile,
  readAgentsMd,
  readWorkspaceFile,
  resolveWorkspaceRoot,
  searchWorkspaceText,
  writeWorkspaceFile,
} from './workspaceService.ts';

interface ApprovalResolver {
  approval: PendingApproval;
  resolve: (decision: 'once' | 'session' | 'deny', note?: string) => void;
}

interface BuiltinToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 3.8));
}

function estimateTokens(messages: AgentMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content || '').length;
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        chars += JSON.stringify(tc.args || {}).length + (tc.output || '').length;
      }
    }
  }
  return chars === 0 ? 0 : Math.max(1, Math.round(chars / 3.8));
}

function estimatePayloadTokens(payload: unknown): number {
  try {
    return estimateTextTokens(JSON.stringify(payload));
  } catch {
    return 0;
  }
}

function runWorkspaceShellCommand(
  workspacePath: string,
  command: string,
  timeoutMs = 30000
): Promise<{ exitCode: number; output: string }> {
  const cwd = resolveWorkspaceRoot(workspacePath);
  return new Promise((resolve) => {
    const child = spawn('/bin/bash', ['-lc', command], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    let combined = '';
    const cap = 24000;
    const append = (chunk: Buffer) => {
      if (combined.length < cap) {
        combined += chunk.toString('utf8');
        if (combined.length > cap) {
          combined = `${combined.slice(0, cap)}\n... (output truncated)`;
        }
      }
    };

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve({ exitCode: 124, output: `${combined}\n[Timed out after ${timeoutMs / 1000}s]` });
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 0, output: combined.trim() || '(no output)' });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 1, output: err.message });
    });
  });
}

export class AgentOrchestrator extends EventEmitter {
  private config: HarnessConfig;
  private sessions = new Map<string, AgentSession>();
  private sessionAllowedPermissions = new Map<string, Set<string>>();
  private pendingApprovals = new Map<string, ApprovalResolver>();
  private abortControllers = new Map<string, AbortController>();
  private lifecycle: LlamaLifecycleManager;
  private mcp: McpManager;
  private localPort: number;

  // VRAM-safe local GPU inference serialization queue
  private gpuBusy = false;
  private gpuQueue: Array<() => void> = [];

  constructor(lifecycle: LlamaLifecycleManager, mcp: McpManager, localPort: number) {
    super();
    this.lifecycle = lifecycle;
    this.mcp = mcp;
    this.localPort = localPort;
    this.config = loadHarnessConfig();
    for (const s of listSessionsFromDisk()) {
      this.sessions.set(s.id, s);
    }
  }

  public getConfig(): HarnessConfig {
    return this.config;
  }

  public updateConfig(patch: Partial<HarnessConfig>): HarnessConfig {
    const next: HarnessConfig = {
      ...this.config,
      ...patch,
    };
    if (patch.maxStepsPerTurn !== undefined) {
      next.maxStepsPerTurn = Math.max(4, Math.min(64, Math.round(Number(patch.maxStepsPerTurn) || 24)));
    }
    if (patch.showReasoningStream !== undefined) {
      next.showReasoningStream = Boolean(patch.showReasoningStream);
    }
    if (patch.activeWorkspace) {
      const resolved = resolveWorkspaceRoot(patch.activeWorkspace);
      next.activeWorkspace = resolved;
      next.recentWorkspaces = [
        resolved,
        ...next.recentWorkspaces.filter((w) => w !== resolved),
      ].slice(0, 8);
    }
    this.config = saveHarnessConfig(next, {
      syncMcps: patch.mcpServers !== undefined,
      syncPlugins: patch.slashCommands !== undefined,
      syncDisabledTools: patch.disabledTools !== undefined,
    });
    if (patch.mcpServers) {
      void this.mcp.syncServers(this.config.mcpServers);
    }
    this.emit('harness-config', this.config);
    return this.config;
  }

  public rescanExtensions(): HarnessConfig {
    this.config = reloadExtensionsIntoConfig(this.config);
    void this.mcp.syncServers(this.config.mcpServers);
    this.emit('harness-config', this.config);
    return this.config;
  }

  public createCustomTool(params: {
    name: string;
    description: string;
    language: 'sh' | 'py' | 'js';
    code: string;
  }): HarnessConfig {
    createCustomToolScript(params);
    return this.rescanExtensions();
  }

  public deleteCustomTool(filePath: string): HarnessConfig {
    deleteCustomToolFile(filePath);
    return this.rescanExtensions();
  }

  public listSessions(): AgentSession[] {
    return Array.from(this.sessions.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public getSession(id: string): AgentSession | null {
    return this.sessions.get(id) || null;
  }

  public listPendingApprovals(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values()).map((r) => r.approval);
  }

  public createSession(options?: {
    title?: string;
    workspacePath?: string;
    agentId?: string;
    mode?: AgentMode;
    modelAlias?: string;
  }): AgentSession {
    const daemonCfg = this.lifecycle.getConfig();
    const defaultModel =
      this.lifecycle.getStatus().activeAlias || Object.keys(daemonCfg.models)[0] || '';
    const agent =
      this.config.agents.find((a) => a.id === (options?.agentId || 'build')) ||
      this.config.agents[0];
    const workspacePath = resolveWorkspaceRoot(options?.workspacePath || this.config.activeWorkspace);

    const now = Date.now();
    const session: AgentSession = {
      id: makeId('ses'),
      title: options?.title?.trim() || 'New Session',
      workspacePath,
      agentId: agent?.id || 'build',
      mode: options?.mode || agent?.mode || 'build',
      modelAlias: options?.modelAlias || agent?.modelAlias || defaultModel,
      status: 'idle',
      messages: [],
      artifacts: {
        taskItems: [],
        planMarkdown: '',
        planUpdatedAt: null,
        walkthroughMarkdown: '',
        walkthroughUpdatedAt: null,
        comments: [],
      },
      tokenEstimate: 0,
      usage: {
        totalInputTokens: 0,
        totalOutputTokens: 0,
        contextTokens: 0,
        lastTurnInputTokens: 0,
        lastTurnOutputTokens: 0,
        exact: false,
      },
      touchedFiles: [],
      error: null,
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(session.id, session);
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  public updateSessionMeta(
    sessionId: string,
    patch: Partial<Pick<AgentSession, 'title' | 'agentId' | 'mode' | 'modelAlias'>>
  ): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');

    if (patch.title !== undefined) session.title = patch.title.trim() || session.title;
    if (patch.agentId !== undefined) {
      session.agentId = patch.agentId;
      const profile = this.config.agents.find((a) => a.id === patch.agentId);
      if (profile) {
        session.mode = profile.mode;
        if (profile.modelAlias && this.lifecycle.getConfig().models[profile.modelAlias]) {
          session.modelAlias = profile.modelAlias;
        }
      }
    }
    if (patch.mode !== undefined) session.mode = patch.mode;
    if (patch.modelAlias !== undefined) session.modelAlias = patch.modelAlias;

    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  public deleteSession(sessionId: string): void {
    this.stopSession(sessionId);
    this.sessions.delete(sessionId);
    this.sessionAllowedPermissions.delete(sessionId);
    deleteSessionFromDisk(sessionId);
    this.emit('session-deleted', { id: sessionId });
  }

  public stopSession(sessionId: string): void {
    const controller = this.abortControllers.get(sessionId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(sessionId);
    }
    for (const [approvalId, entry] of Array.from(this.pendingApprovals.entries())) {
      if (entry.approval.sessionId === sessionId) {
        this.pendingApprovals.delete(approvalId);
        entry.resolve('deny', 'Session cancelled by user.');
      }
    }
    const session = this.sessions.get(sessionId);
    if (session && (session.status === 'running' || session.status === 'queued' || session.status === 'awaiting_approval')) {
      session.status = 'idle';
      session.updatedAt = Date.now();
      saveSessionToDisk(session);
      this.emit('session-update', session);
    }
  }

  public resolveApproval(
    approvalId: string,
    decision: 'once' | 'session' | 'deny',
    note?: string
  ): boolean {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return false;
    this.pendingApprovals.delete(approvalId);
    if (decision === 'session') {
      const set = this.sessionAllowedPermissions.get(entry.approval.sessionId) || new Set<string>();
      set.add(`${entry.approval.action}:${entry.approval.resource}`);
      this.sessionAllowedPermissions.set(entry.approval.sessionId, set);
    }
    entry.resolve(decision, note);
    this.emit('approvals-update', this.listPendingApprovals());
    return true;
  }

  public addReviewComment(
    sessionId: string,
    input: { artifactType: ArtifactType | 'diff'; sectionRef: string; selectedText?: string; body: string }
  ): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const comment: ReviewComment = {
      id: makeId('cmt'),
      artifactType: input.artifactType,
      sectionRef: input.sectionRef,
      selectedText: input.selectedText,
      body: input.body.trim(),
      resolved: false,
      createdAt: Date.now(),
    };
    session.artifacts.comments.push(comment);
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  public toggleCommentResolved(sessionId: string, commentId: string): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const c = session.artifacts.comments.find((x) => x.id === commentId);
    if (c) c.resolved = !c.resolved;
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  public compactSession(sessionId: string): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    if (session.messages.length <= 3) return session;

    const keptTail = session.messages.slice(-2);
    const archived = session.messages.slice(0, -2);
    const summaryLines = archived
      .filter((m) => m.role !== 'system')
      .map((m) => {
        const prefix = m.role === 'user' ? 'User' : 'Assistant';
        const snippet = m.content.replace(/\s+/g, ' ').trim().slice(0, 140);
        return `- ${prefix}: ${snippet || '(tool execution)'}`;
      })
      .slice(-12);

    const compactedMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'system',
      compacted: true,
      timestamp: Date.now(),
      content: [
        `Compacted ${archived.length} earlier messages to preserve local context window:`,
        ...summaryLines,
        session.touchedFiles.length > 0 ? `Touched files: ${session.touchedFiles.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };

    session.messages = [compactedMsg, ...keptTail];
    const nextCtx = estimateTokens(session.messages);
    session.tokenEstimate = nextCtx;
    session.usage = {
      ...session.usage,
      contextTokens: nextCtx,
    };
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    return session;
  }

  public initAgentsMd(sessionId: string): { path: string; content: string } {
    const session = this.sessions.get(sessionId);
    const workspace = session ? session.workspacePath : this.config.activeWorkspace;
    const draft = generateAgentsMdDraft(workspace);
    const written = writeWorkspaceFile(workspace, 'AGENTS.md', draft);
    if (session) {
      if (!session.touchedFiles.includes('AGENTS.md')) {
        session.touchedFiles.push('AGENTS.md');
      }
      session.messages.push({
        id: makeId('msg'),
        role: 'assistant',
        timestamp: Date.now(),
        content: `Generated \`AGENTS.md\` in \`${workspace}\` with project layout, scripts, and safety guidelines.`,
      });
      session.updatedAt = Date.now();
      saveSessionToDisk(session);
      this.emit('session-update', session);
    }
    return { path: written.relativePath, content: draft };
  }

  public async approvePlanAndBuild(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    for (const c of session.artifacts.comments) {
      if (c.artifactType === 'plan') c.resolved = true;
    }
    session.mode = 'build';
    session.agentId = 'build';
    session.status = 'idle';
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);
    await this.sendUserPrompt(
      sessionId,
      'The implementation plan is approved. Proceed to implement the planned steps in Build mode, update the task checklist as you work, and produce a Walkthrough summary when done.',
      []
    );
  }

  public async requestPlanRevision(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const openComments = session.artifacts.comments.filter((c) => !c.resolved);
    if (openComments.length === 0) {
      throw new Error('Add at least one inline review comment before requesting revisions.');
    }
    const feedback = openComments
      .map((c, idx) => `${idx + 1}. [${c.artifactType} — ${c.sectionRef}]: ${c.body}`)
      .join('\n');
    await this.sendUserPrompt(
      sessionId,
      `Please revise the plan/work to address these inline review comments:\n${feedback}`,
      []
    );
  }

  public async sendUserPrompt(
    sessionId: string,
    content: string,
    attachments: string[] = []
  ): Promise<AgentSession> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');
    const text = content.trim();
    if (!text) throw new Error('Prompt cannot be empty.');

    if (session.messages.length === 0 && session.title === 'New Session') {
      session.title = text.replace(/\s+/g, ' ').slice(0, 48);
    }

    const userTokens = estimateTextTokens(text);
    const userMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'user',
      content: text,
      attachments: attachments.length > 0 ? attachments : undefined,
      usage: {
        inputTokens: userTokens,
        outputTokens: 0,
        totalTokens: userTokens,
        source: 'estimated',
      },
      timestamp: Date.now(),
    };
    session.messages.push(userMsg);
    session.error = null;
    const estCtx = estimateTokens(session.messages);
    session.tokenEstimate = estCtx;
    session.usage = {
      ...session.usage,
      contextTokens: Math.max(estCtx, (session.usage?.contextTokens || 0) + userTokens),
    };
    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.emit('session-update', session);

    // Run turn asynchronously so POST returns immediately while SSE streams live progress
    void this.runAgentTurn(session, attachments);
    return session;
  }

  private acquireGpuSlot(session: AgentSession): Promise<void> {
    if (!this.gpuBusy) {
      this.gpuBusy = true;
      return Promise.resolve();
    }
    session.status = 'queued';
    this.emit('session-update', session);
    return new Promise((resolve) => {
      this.gpuQueue.push(() => {
        this.gpuBusy = true;
        resolve();
      });
    });
  }

  private releaseGpuSlot(): void {
    const next = this.gpuQueue.shift();
    if (next) {
      next();
    } else {
      this.gpuBusy = false;
    }
  }

  private buildToolsForSession(session: AgentSession): BuiltinToolSpec[] {
    const isBuild = session.mode === 'build';
    const tools: BuiltinToolSpec[] = [
      {
        type: 'function',
        function: {
          name: 'list-files',
          description: 'List files in the active workspace repository.',
          parameters: { type: 'object', properties: {} },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read-file',
          description: 'Read a file inside the active workspace.',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string', description: 'Relative path inside workspace' } },
            required: ['path'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'save-implementation-plan',
          description: 'Publish or update the structured implementation_plan.md artifact for human review.',
          parameters: {
            type: 'object',
            properties: { markdown: { type: 'string' } },
            required: ['markdown'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'save-walkthrough',
          description: 'Publish or update the walkthrough.md artifact summarizing completed edits and verification.',
          parameters: {
            type: 'object',
            properties: { markdown: { type: 'string' } },
            required: ['markdown'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'search-files',
          description: 'Search text across workspace files.',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Text substring to find' } },
            required: ['query'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'update-task-list',
          description: 'Update the structured task checklist artifact.',
          parameters: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
                  },
                  required: ['label', 'status'],
                },
              },
            },
            required: ['items'],
          },
        },
      },
    ];

    if (isBuild) {
      tools.push(
        {
          type: 'function',
          function: {
            name: 'patch-file',
            description: 'Replace an exact text snippet inside an existing workspace file.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                oldText: { type: 'string' },
                newText: { type: 'string' },
              },
              required: ['path', 'oldText', 'newText'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'run-command',
            description: 'Run a shell command inside the active workspace directory (subject to workspace permissions & terminal policy).',
            parameters: {
              type: 'object',
              properties: { command: { type: 'string' } },
              required: ['command'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'write-file',
            description: 'Create or overwrite a file in the active workspace.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
              },
              required: ['path', 'content'],
            },
          },
        }
      );
    }

    // Append all connected MCP tools
    for (const mcpTool of this.mcp.listAllTools()) {
      tools.push({
        type: 'function',
        function: {
          name: mcpTool.namespacedName,
          description: `[MCP:${mcpTool.serverName}] ${mcpTool.description}`,
          parameters: mcpTool.inputSchema,
        },
      });
    }

    // Append custom executable tools dropped into extensions/tools/
    for (const customTool of this.config.customTools || []) {
      tools.push({
        type: 'function',
        function: {
          name: customTool.name,
          description: `[Tool:${customTool.filePath}] ${customTool.description}`,
          parameters: {
            type: 'object',
            properties: {
              args: {
                type: 'string',
                description: 'Optional space-separated CLI arguments to pass to the tool.',
              },
              input: {
                type: 'string',
                description: 'Optional stdin text or JSON input for the tool.',
              },
            },
          },
        },
      });
    }

    const disabled = new Set(
      (this.config.disabledTools || []).map((t) => normalizeUniversalName(t, t))
    );
    const active =
      disabled.size > 0
        ? tools.filter((t) => !disabled.has(normalizeUniversalName(t.function.name, t.function.name)))
        : tools;
    return active.sort((a, b) => compareAlphaNum(a.function.name, b.function.name));
  }

  private async runAgentTurn(session: AgentSession, attachments: string[]): Promise<void> {
    const controller = new AbortController();
    this.abortControllers.set(session.id, controller);

    try {
      const runtimeStatus = this.lifecycle.getStatus();
      const daemonCfg = this.lifecycle.getConfig();
      const isRemoteModel = Boolean(
        session.modelAlias && parseProviderModelAlias(session.modelAlias)
      );
      const modelAlias = isRemoteModel
        ? session.modelAlias
        : (session.modelAlias && daemonCfg.models[session.modelAlias] ? session.modelAlias : null) ||
          Object.keys(daemonCfg.models)[0];

      if (!modelAlias) {
        throw new Error('No model configured. Add a local GGUF in Model Config or sign in to a cloud provider in Settings.');
      }
      session.modelAlias = modelAlias;

      // If running on the local test harness (no physical llama-server binary yet) AND using a local model,
      // execute the local tool-driven harness; remote signed-in providers always execute live!
      if (!isRemoteModel && runtimeStatus.effectiveMode === 'harness') {
        await this.runLocalHarnessTurn(session, attachments, controller.signal);
        return;
      }

      // Live llama-server multi-turn OpenAI tool-calling loop
      const agent =
        this.config.agents.find((a) => a.id === session.agentId) || this.config.agents[0];
      const agentsMd = readAgentsMd(session.workspacePath);
      const attachmentBlocks: string[] = [];
      for (const rel of attachments.slice(0, 6)) {
        try {
          const file = readWorkspaceFile(session.workspacePath, rel);
          attachmentBlocks.push(`### Attached File: ${file.relativePath}\n\`\`\`\n${file.content.slice(0, 8000)}\n\`\`\``);
        } catch {
          // skip unreadable attachment
        }
      }

      const systemPrompt = [
        agent?.systemPrompt || 'You are a helpful local coding agent.',
        `Active Workspace: ${session.workspacePath}`,
        `Current Mode: ${session.mode.toUpperCase()}`,
        agentsMd.exists ? `\n## Workspace AGENTS.md\n${agentsMd.content}` : '',
        attachmentBlocks.length > 0 ? `\n## Referenced Files\n${attachmentBlocks.join('\n\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const tools = this.buildToolsForSession(session);
      const conversation: Array<Record<string, unknown>> = [
        { role: 'system', content: systemPrompt },
        ...session.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
      ];

      const maxSteps = Math.max(4, Math.min(64, Math.round(this.config.maxStepsPerTurn ?? 24)));
      let completedNormally = false;

      for (let step = 0; step < maxSteps; step++) {
        if (controller.signal.aborted) break;

        await this.acquireGpuSlot(session);
        session.status = 'running';
        this.emit('session-update', session);

        const assistantMsg: AgentMessage = {
          id: makeId('msg'),
          role: 'assistant',
          content: '',
          toolCalls: [],
          timestamp: Date.now(),
        };
        session.messages.push(assistantMsg);
        this.emit('session-update', session);

        let rawToolCalls: Array<{ id: string; name: string; argsText: string }> = [];
        let exactInputTokens: number | null = null;
        let exactOutputTokens: number | null = null;

        try {
          const res = await fetch(`http://127.0.0.1:${this.localPort}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: modelAlias,
              stream: true,
              stream_options: { include_usage: true },
              messages: conversation,
              tools,
              tool_choice: 'auto',
            }),
            signal: controller.signal,
          });

          if (!res.ok || !res.body) {
            const errTxt = await res.text().catch(() => `HTTP ${res.status}`);
            throw new Error(`llama-server proxy error: ${errTxt}`);
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          const tcAccum = new Map<number, { id: string; name: string; argsText: string }>();

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const dataStr = trimmed.slice(5).trim();
              if (dataStr === '[DONE]') continue;
              try {
                const parsed = JSON.parse(dataStr) as {
                  usage?: {
                    prompt_tokens?: number;
                    completion_tokens?: number;
                    total_tokens?: number;
                  };
                  timings?: {
                    prompt_n?: number;
                    predicted_n?: number;
                  };
                  choices?: Array<{
                    delta?: {
                      content?: string;
                      reasoning_content?: string;
                      reasoning?: string;
                      tool_calls?: Array<{
                        index?: number;
                        id?: string;
                        function?: { name?: string; arguments?: string };
                      }>;
                    };
                  }>;
                };
                if (typeof parsed.usage?.prompt_tokens === 'number') {
                  exactInputTokens = parsed.usage.prompt_tokens;
                } else if (typeof parsed.timings?.prompt_n === 'number') {
                  exactInputTokens = parsed.timings.prompt_n;
                }
                if (typeof parsed.usage?.completion_tokens === 'number') {
                  exactOutputTokens = parsed.usage.completion_tokens;
                } else if (typeof parsed.timings?.predicted_n === 'number') {
                  exactOutputTokens = parsed.timings.predicted_n;
                }
                const delta = parsed.choices?.[0]?.delta;
                if (this.config.showReasoningStream) {
                  const rChunk =
                    typeof delta?.reasoning_content === 'string'
                      ? delta.reasoning_content
                      : typeof delta?.reasoning === 'string'
                        ? delta.reasoning
                        : '';
                  if (rChunk) {
                    assistantMsg.reasoning = (assistantMsg.reasoning || '') + rChunk;
                    this.emit('session-delta', {
                      sessionId: session.id,
                      messageId: assistantMsg.id,
                      delta: '',
                      reasoningDelta: rChunk,
                    });
                  }
                }
                if (typeof delta?.content === 'string') {
                  assistantMsg.content += delta.content;
                  this.emit('session-delta', {
                    sessionId: session.id,
                    messageId: assistantMsg.id,
                    delta: delta.content,
                  });
                }
                if (Array.isArray(delta?.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    const idx = tc.index ?? 0;
                    const curr = tcAccum.get(idx) || {
                      id: tc.id || makeId('tc'),
                      name: '',
                      argsText: '',
                    };
                    if (tc.id) curr.id = tc.id;
                    if (tc.function?.name) curr.name += tc.function.name;
                    if (tc.function?.arguments) curr.argsText += tc.function.arguments;
                    tcAccum.set(idx, curr);
                  }
                }
              } catch {
                // ignore malformed SSE chunk
              }
            }
          }
          rawToolCalls = Array.from(tcAccum.values()).filter((t) => t.name.length > 0);
        } finally {
          this.releaseGpuSlot();
        }

        const isExact = exactInputTokens !== null && exactOutputTokens !== null;
        const turnInput =
          exactInputTokens !== null ? exactInputTokens : estimatePayloadTokens(conversation);
        const turnOutput =
          exactOutputTokens !== null
            ? exactOutputTokens
            : estimateTextTokens(assistantMsg.content) +
              estimatePayloadTokens(rawToolCalls);
        assistantMsg.usage = {
          inputTokens: turnInput,
          outputTokens: turnOutput,
          totalTokens: turnInput + turnOutput,
          source: isExact ? 'exact' : 'estimated',
        };
        session.usage = {
          totalInputTokens: (session.usage?.totalInputTokens || 0) + turnInput,
          totalOutputTokens: (session.usage?.totalOutputTokens || 0) + turnOutput,
          contextTokens: turnInput + turnOutput,
          lastTurnInputTokens: turnInput,
          lastTurnOutputTokens: turnOutput,
          exact: isExact,
        };
        session.tokenEstimate = session.usage.contextTokens;

        if (rawToolCalls.length === 0) {
          completedNormally = true;
          session.status = 'idle';
          session.updatedAt = Date.now();
          saveSessionToDisk(session);
          this.emit('session-update', session);
          break;
        }

        // Execute requested tool calls with permission checks
        conversation.push({
          role: 'assistant',
          content: assistantMsg.content || null,
          tool_calls: rawToolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.argsText || '{}' },
          })),
        });

        let pausedForPlanReview = false;
        for (const tc of rawToolCalls) {
          if (controller.signal.aborted) break;
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = JSON.parse(tc.argsText || '{}') as Record<string, unknown>;
          } catch {
            parsedArgs = {};
          }
          const rec = await this.executeToolWithPolicy(session, assistantMsg, tc.id, tc.name, parsedArgs);
          conversation.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: rec.output || '',
          });
          const normalizedCallName = normalizeUniversalName(tc.name, tc.name);
          if (
            normalizedCallName === 'save-implementation-plan' &&
            (session.mode === 'plan' || this.config.planReviewPolicy === 'request_review')
          ) {
            pausedForPlanReview = true;
          }
        }

        const updatedCtx = Math.max(session.usage.contextTokens, estimateTokens(session.messages));
        session.tokenEstimate = updatedCtx;
        session.usage.contextTokens = updatedCtx;
        session.updatedAt = Date.now();
        if (pausedForPlanReview) {
          completedNormally = true;
          session.status = 'awaiting_plan_review';
          saveSessionToDisk(session);
          this.emit('session-update', session);
          break;
        }
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }

      // If the turn hit the max tool-step limit without a final text-only turn, cleanly return to idle
      if (!controller.signal.aborted && !completedNormally) {
        session.messages.push({
          id: makeId('msg'),
          role: 'system',
          content: `Paused after reaching the ${maxSteps}-step tool limit for this turn. Send "continue" to keep going, or adjust Max Tool Steps in Settings → Policies & Rules.`,
          timestamp: Date.now(),
        });
        session.status = 'idle';
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        session.status = 'error';
        session.error = err instanceof Error ? err.message : 'Agent execution error.';
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
    } finally {
      this.abortControllers.delete(session.id);
      // Defensive guardrail: never leave a session stuck in running/queued once the turn exits
      if (session.status === 'running' || session.status === 'queued') {
        session.status = 'idle';
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
    }
  }

  /**
   * Deterministic real-workspace workflow when llama-server binary is not installed yet
   * (local subprocess harness mode). Actually reads real workspace files, exercises
   * OpenCode permission rules, updates Antigravity artifacts, and streams via the
   * local harness /v1/chat/completions endpoint.
   */
  private async runLocalHarnessTurn(
    session: AgentSession,
    attachments: string[],
    signal: AbortSignal
  ): Promise<void> {
    await this.acquireGpuSlot(session);
    session.status = 'running';
    this.emit('session-update', session);

    const lastUser = [...session.messages].reverse().find((m) => m.role === 'user');
    const prompt = lastUser?.content || '';
    const assistantMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'assistant',
      content: '',
      toolCalls: [],
      timestamp: Date.now(),
    };
    session.messages.push(assistantMsg);
    this.emit('session-update', session);

    try {
      // 1. Always inspect the real local workspace first
      await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'list-files', {});

      // If user attached files, read the first attached file via real read-file tool
      if (attachments.length > 0) {
        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'read-file', {
          path: attachments[0],
        });
      }

      // Check if user asked to run a shell command (exercises real workspace approval gate)
      const lower = prompt.toLowerCase();
      if (
        session.mode === 'build' &&
        (lower.includes('git status') || lower.includes('test') || lower.includes('build') || lower.includes('run '))
      ) {
        const cmd = lower.includes('git status') ? 'git status -s' : 'npm run lint';
        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'run-command', {
          command: cmd,
        });
      }

      // Update live Task Checklist artifact
      const isPlanFlow =
        session.mode === 'plan' ||
        (this.config.planReviewPolicy === 'request_review' && !lower.includes('approved'));

      const tasks: TaskChecklistItem[] = isPlanFlow
        ? [
            { id: 't1', label: 'Inspect workspace layout and referenced files', status: 'done' },
            { id: 't2', label: 'Draft implementation plan artifact for review', status: 'done' },
            { id: 't3', label: 'Await human review comments or Build approval', status: 'in_progress' },
          ]
        : [
            { id: 't1', label: 'Inspect workspace layout and active context', status: 'done' },
            { id: 't2', label: 'Execute requested build & verification checks', status: 'done' },
            { id: 't3', label: 'Publish Walkthrough artifact summary', status: 'done' },
          ];

      await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'update-task-list', {
        items: tasks,
      });

      if (isPlanFlow) {
        const tree = flattenWorkspaceFiles(listWorkspaceTree(session.workspacePath)).slice(0, 10);
        const planMd = [
          `# Implementation Plan — ${session.title}`,
          '',
          '## Request Summary',
          prompt,
          '',
          '## Inspected Workspace Context',
          ...tree.map((f) => `- \`${f}\``),
          '',
          '## Proposed Execution Steps',
          '1. Review target files and verify existing interfaces before editing.',
          '2. Apply focused, minimal diffs confined strictly to the active workspace.',
          '3. Run build/typecheck verification and publish a Walkthrough artifact.',
          '',
          '## Verification Strategy',
          '- Inspect pending changes in the Changes diff tab and run project verification commands.',
        ].join('\n');

        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'save-implementation-plan', {
          markdown: planMd,
        });
      } else {
        const walkMd = [
          `# Walkthrough — ${session.title}`,
          '',
          '## Summary',
          `Completed turn in **Build** mode against \`${session.workspacePath}\` using model \`${session.modelAlias}\`.`,
          '',
          '## Actions Executed',
          ...(assistantMsg.toolCalls || []).map(
            (tc) => `- \`${tc.name}\` — ${tc.status}${tc.durationMs !== undefined ? ` (${tc.durationMs} ms)` : ''}`
          ),
          '',
          '## Next Steps',
          '- Connect your local `llama-server` binary on Fedora 45 (or switch Execution Mode to Live) for full GGUF inference.',
        ].join('\n');

        await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'save-walkthrough', {
          markdown: walkMd,
        });
      }

      // Stream response through Llamad's local /v1/chat/completions proxy so lifecycle + tok/s telemetry stay active
      let exactInputTokens: number | null = null;
      let exactOutputTokens: number | null = null;

      const res = await fetch(`http://127.0.0.1:${this.localPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: session.modelAlias,
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            { role: 'user', content: prompt },
          ],
        }),
        signal,
      });

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as {
                usage?: { prompt_tokens?: number; completion_tokens?: number };
                timings?: { prompt_n?: number; predicted_n?: number };
                choices?: Array<{ delta?: { content?: string } }>;
              };
              if (typeof parsed.usage?.prompt_tokens === 'number') {
                exactInputTokens = parsed.usage.prompt_tokens;
              } else if (typeof parsed.timings?.prompt_n === 'number') {
                exactInputTokens = parsed.timings.prompt_n;
              }
              if (typeof parsed.usage?.completion_tokens === 'number') {
                exactOutputTokens = parsed.usage.completion_tokens;
              } else if (typeof parsed.timings?.predicted_n === 'number') {
                exactOutputTokens = parsed.timings.predicted_n;
              }
              const delta = parsed.choices?.[0]?.delta?.content;
              if (typeof delta === 'string') {
                assistantMsg.content += delta;
                this.emit('session-delta', {
                  sessionId: session.id,
                  messageId: assistantMsg.id,
                  delta,
                });
              }
            } catch {
              // ignore
            }
          }
        }
      }

      if (isPlanFlow) {
        assistantMsg.content +=
          '\n\nI have published an **Implementation Plan** in the Artifacts panel. Click any section to leave inline review comments, or click **Approve & Build** to proceed.';
        session.status = 'awaiting_plan_review';
      } else {
        session.status = 'idle';
      }

      const toolContextTokens = (assistantMsg.toolCalls || []).reduce(
        (sum, tc) => sum + estimateTextTokens(tc.output || ''),
        0
      );
      const priorCtx = estimateTokens(session.messages.slice(0, -1));
      const isExact = exactInputTokens !== null && exactOutputTokens !== null;
      const turnInput = exactInputTokens !== null ? exactInputTokens : priorCtx + toolContextTokens;
      const turnOutput =
        exactOutputTokens !== null ? exactOutputTokens : estimateTextTokens(assistantMsg.content);

      assistantMsg.usage = {
        inputTokens: turnInput,
        outputTokens: turnOutput,
        totalTokens: turnInput + turnOutput,
        source: isExact ? 'exact' : 'estimated',
      };
      session.usage = {
        totalInputTokens: (session.usage?.totalInputTokens || 0) + turnInput,
        totalOutputTokens: (session.usage?.totalOutputTokens || 0) + turnOutput,
        contextTokens: turnInput + turnOutput,
        lastTurnInputTokens: turnInput,
        lastTurnOutputTokens: turnOutput,
        exact: isExact,
      };
      session.tokenEstimate = session.usage.contextTokens;
      session.updatedAt = Date.now();
      saveSessionToDisk(session);
      this.emit('session-update', session);
    } finally {
      this.releaseGpuSlot();
    }
  }

  private mapToolToPermission(
    toolName: string,
    args: Record<string, unknown>
  ): { action: PermissionAction; resource: string } | null {
    const normalized = normalizeUniversalName(toolName, toolName);
    if (normalized === 'read-file') {
      return { action: 'read', resource: String(args.path || '*') };
    }
    if (normalized === 'list-files' || normalized === 'search-files') {
      return { action: 'read', resource: '*' };
    }
    if (normalized === 'write-file' || normalized === 'patch-file') {
      return { action: 'edit', resource: String(args.path || '*') };
    }
    if (normalized === 'run-command') {
      return { action: 'shell', resource: String(args.command || '*') };
    }
    if (normalized.startsWith('mcp-')) {
      return { action: 'mcp', resource: normalized };
    }
    if ((this.config.customTools || []).some((t) => t.name === normalized || t.name === toolName)) {
      return { action: 'shell', resource: `tool:${normalized}` };
    }
    // Artifact updates (update-task-list, save-implementation-plan, save-walkthrough) are internal state updates
    return null;
  }

  private async executeToolWithPolicy(
    session: AgentSession,
    assistantMsg: AgentMessage,
    toolCallId: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<ToolCallRecord> {
    const rec: ToolCallRecord = {
      id: toolCallId,
      name: toolName,
      args,
      status: 'running',
    };
    assistantMsg.toolCalls = assistantMsg.toolCalls || [];
    assistantMsg.toolCalls.push(rec);

    const permTarget = this.mapToolToPermission(toolName, args);
    if (permTarget) {
      const sessionAllowed = this.sessionAllowedPermissions.get(session.id) || new Set<string>();
      const verdict = evaluatePermission({
        action: permTarget.action,
        resource: permTarget.resource,
        rules: this.config.permissions,
        terminalPolicy: this.config.terminalPolicy,
        sessionAllowedKeys: sessionAllowed,
      });

      rec.matchedRule = verdict.matchedRule;

      if (verdict.effect === 'deny') {
        rec.status = 'denied';
        rec.output = `Blocked by permission rule (${verdict.matchedRule}).`;
        this.emit('session-update', session);
        return rec;
      }

      if (verdict.effect === 'ask') {
        const approvalId = makeId('apr');
        rec.status = 'pending_approval';
        rec.approvalId = approvalId;
        rec.approvalReason = `Requires confirmation (${verdict.matchedRule})`;
        session.status = 'awaiting_approval';

        const approval: PendingApproval = {
          id: approvalId,
          sessionId: session.id,
          toolCallId,
          toolName,
          action: permTarget.action,
          resource: permTarget.resource,
          args,
          reason: rec.approvalReason,
          matchedRule: verdict.matchedRule,
        };

        this.emit('session-update', session);

        const decisionResult = await new Promise<{ decision: 'once' | 'session' | 'deny'; note?: string }>((resolve) => {
          this.pendingApprovals.set(approvalId, {
            approval,
            resolve: (decision, note) => resolve({ decision, note }),
          });
          this.emit('approvals-update', this.listPendingApprovals());
        });

        if (decisionResult.decision === 'deny') {
          rec.status = 'denied';
          rec.output = decisionResult.note ? `Denied by user: ${decisionResult.note}` : 'Denied by user.';
          session.status = 'running';
          this.emit('session-update', session);
          return rec;
        }

        rec.status = 'running';
        session.status = 'running';
        this.emit('session-update', session);
      }
    }

    const started = Date.now();
    this.emit('session-update', session);

    try {
      const normalized = normalizeUniversalName(toolName, toolName);
      if (normalized === 'list-files') {
        const files = flattenWorkspaceFiles(listWorkspaceTree(session.workspacePath));
        rec.output = files.slice(0, 120).join('\n') || '(empty workspace)';
      } else if (normalized === 'read-file') {
        const read = readWorkspaceFile(session.workspacePath, String(args.path || ''));
        rec.output = `${read.relativePath} (${read.lineCount} lines)\n${read.content.slice(0, 12000)}`;
      } else if (normalized === 'search-files') {
        const hits = searchWorkspaceText(session.workspacePath, String(args.query || ''));
        rec.output =
          hits.length > 0
            ? hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')
            : 'No matches found.';
      } else if (normalized === 'write-file') {
        const res = writeWorkspaceFile(
          session.workspacePath,
          String(args.path || ''),
          String(args.content || '')
        );
        if (!session.touchedFiles.includes(res.relativePath)) {
          session.touchedFiles.push(res.relativePath);
        }
        rec.diffPreview = res.diffPreview;
        rec.output = `${res.created ? 'Created' : 'Updated'} ${res.relativePath}`;
      } else if (normalized === 'patch-file') {
        const res = patchWorkspaceFile(
          session.workspacePath,
          String(args.path || ''),
          String(args.oldText || ''),
          String(args.newText || '')
        );
        if (!session.touchedFiles.includes(res.relativePath)) {
          session.touchedFiles.push(res.relativePath);
        }
        rec.diffPreview = res.diffPreview;
        rec.output = `Patched ${res.relativePath}`;
      } else if (normalized === 'run-command') {
        const res = await runWorkspaceShellCommand(session.workspacePath, String(args.command || ''));
        rec.output = `exit ${res.exitCode}\n${res.output}`;
      } else if (normalized === 'update-task-list') {
        const rawItems = Array.isArray(args.items) ? args.items : [];
        session.artifacts.taskItems = rawItems.map((item: Record<string, unknown>, i: number) => ({
          id: `task-${i + 1}`,
          label: String(item.label || ''),
          status:
            item.status === 'done' || item.status === 'in_progress' ? item.status : 'pending',
        }));
        rec.output = `Updated task.md (${session.artifacts.taskItems.length} items)`;
      } else if (normalized === 'save-implementation-plan') {
        session.artifacts.planMarkdown = String(args.markdown || '');
        session.artifacts.planUpdatedAt = Date.now();
        rec.output = 'Published implementation_plan.md artifact.';
      } else if (normalized === 'save-walkthrough') {
        session.artifacts.walkthroughMarkdown = String(args.markdown || '');
        session.artifacts.walkthroughUpdatedAt = Date.now();
        rec.output = 'Published walkthrough.md artifact.';
      } else if (normalized.startsWith('mcp-')) {
        rec.output = await this.mcp.callTool(toolName, args);
      } else {
        const customTool = (this.config.customTools || []).find(
          (t) => t.name === normalized || t.name === toolName
        );
        if (customTool) {
          const res = await runCustomTool(customTool, session.workspacePath, args);
          rec.output = `exit ${res.exitCode}\n${res.output}`;
        } else {
          throw new Error(`Unknown tool "${toolName}".`);
        }
      }

      rec.status = 'completed';
    } catch (err) {
      rec.status = 'error';
      rec.output = err instanceof Error ? err.message : 'Tool execution failed.';
    } finally {
      rec.durationMs = Date.now() - started;
      saveSessionToDisk(session);
      this.emit('session-update', session);
    }

    return rec;
  }
}
