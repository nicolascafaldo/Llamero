import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  compareAlphaNum,
  normalizeUniversalName,
  type AgentMessage,
  type AgentMode,
  type AgentProfile,
  type AgentQuestionItem,
  type AgentSession,
  type ArtifactType,
  type HarnessConfig,
  type PendingApproval,
  type PendingQuestion,
  type PermissionAction,
  type QuestionAnswerPayload,
  type ReviewComment,
  type TaskChecklistItem,
  type ToolCallRecord,
  type ToolSourceKind,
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

interface QuestionResolver {
  question: PendingQuestion;
  resolve: (result: { payload?: QuestionAnswerPayload; interrupted?: boolean }) => void;
}

function normalizeQuestionItems(args: Record<string, unknown>): AgentQuestionItem[] {
  const rawList: Array<Record<string, unknown>> = Array.isArray(args.questions)
    ? args.questions.filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
    : typeof args.question === 'string'
      ? [args]
      : [];

  const normalized: AgentQuestionItem[] = [];
  for (let i = 0; i < Math.min(rawList.length, 6); i += 1) {
    const raw = rawList[i];
    const qText = String(raw.question || raw.prompt || raw.text || '')
      .trim()
      .slice(0, 400);
    if (!qText) continue;

    const rawOptions = Array.isArray(raw.options)
      ? raw.options
      : Array.isArray(raw.choices)
        ? raw.choices
        : [];
    const seen = new Set<string>();
    const options: string[] = [];
    for (const opt of rawOptions) {
      const label = (
        typeof opt === 'string'
          ? opt
          : opt && typeof opt === 'object' && 'label' in opt
            ? String((opt as { label?: unknown }).label || '')
            : ''
      )
        .trim()
        .slice(0, 160);
      if (!label) continue;
      // Strip redundant "Other" options since the modal always provides a dedicated write-in field
      if (/^(other|custom|write[- ]?in|something else)$/i.test(label)) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      options.push(label);
      if (options.length >= 6) break;
    }

    if (options.length < 2) {
      options.push(...['Proceed with recommended default', 'Keep scope minimal', 'Prioritize full feature set'].slice(0, 3 - options.length));
    }

    normalized.push({
      id: `q_${i + 1}`,
      question: qText,
      options,
      isMultiSelect: Boolean(raw.is_multi_select ?? raw.isMultiSelect ?? raw.multiSelect),
    });
  }

  return normalized;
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

function toSnakeToolName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'tool';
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
  private pendingQuestions = new Map<string, QuestionResolver>();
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
      workspacePrefs: patch.workspacePrefs
        ? { ...(this.config.workspacePrefs || {}), ...patch.workspacePrefs }
        : this.config.workspacePrefs,
    };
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
    if (this.config.terminalPolicy === 'turbo' && this.pendingQuestions.size > 0) {
      for (const questionId of Array.from(this.pendingQuestions.keys())) {
        this.resolveQuestion(questionId, { answers: [], skipped: true });
      }
    }
    this.emit('harness-config', this.config);
    return this.config;
  }

  public setMcpConnectedPersisted(serverId: string, connected: boolean): void {
    const current = new Set(this.config.connectedMcpIds || []);
    if (connected) {
      current.add(serverId);
    } else {
      current.delete(serverId);
    }
    this.updateConfig({ connectedMcpIds: Array.from(current) });
  }

  public syncActiveModelAlias(alias: string): void {
    const trimmed = alias.trim();
    if (!trimmed) return;
    const prevLast = this.config.workspacePrefs?.lastModelAlias;
    if (prevLast !== trimmed) {
      this.updateConfig({
        workspacePrefs: {
          ...(this.config.workspacePrefs || {}),
          lastModelAlias: trimmed,
        },
      });
    }
    // Sync the currently selected (or most recent) idle local session so switching models
    // immediately registers in Workspaces and allows seamless continuation.
    const preferredId = this.config.workspacePrefs?.lastSessionId;
    const candidate =
      (preferredId ? this.sessions.get(preferredId) : null) ||
      this.listSessions().find((s) => s.status !== 'running' && s.status !== 'queued');
    if (
      candidate &&
      candidate.status !== 'running' &&
      candidate.status !== 'queued' &&
      !parseProviderModelAlias(candidate.modelAlias || '') &&
      candidate.modelAlias !== trimmed
    ) {
      candidate.modelAlias = trimmed;
      candidate.error = null;
      candidate.updatedAt = Date.now();
      saveSessionToDisk(candidate);
      this.emit('session-update', candidate);
    }
  }

  public handleModelUnloaded(): void {
    // Gracefully pause any active local-model session before unloading so switching models never errors out
    for (const session of this.sessions.values()) {
      const isLocal = !parseProviderModelAlias(session.modelAlias || '');
      if (
        isLocal &&
        (session.status === 'running' ||
          session.status === 'queued' ||
          session.status === 'awaiting_approval' ||
          session.status === 'awaiting_question')
      ) {
        this.stopSession(session.id);
      }
    }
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

  public listPendingQuestions(): PendingQuestion[] {
    return Array.from(this.pendingQuestions.values()).map((r) => r.question);
  }

  private resolvePersonaProfile(personaId: string | null | undefined): AgentProfile | null {
    if (!personaId) return null;
    const trimmed = personaId.trim();
    if (!trimmed || trimmed === 'build' || trimmed === 'plan') return null;
    return this.config.agents.find((a) => a.id === trimmed) || null;
  }

  public createSession(options?: {
    title?: string;
    workspacePath?: string;
    agentId?: string;
    mode?: AgentMode;
    personaId?: string | null;
    modelAlias?: string;
  }): AgentSession {
    const daemonCfg = this.lifecycle.getConfig();
    const prefs = this.config.workspacePrefs || {};
    const defaultModel =
      this.lifecycle.getStatus().activeAlias ||
      (prefs.lastModelAlias && (daemonCfg.models[prefs.lastModelAlias] || parseProviderModelAlias(prefs.lastModelAlias))
        ? prefs.lastModelAlias
        : '') ||
      Object.keys(daemonCfg.models)[0] ||
      '';

    const resolvedMode: AgentMode =
      options?.mode ||
      (options?.agentId === 'plan'
        ? 'plan'
        : options?.agentId === 'build'
          ? 'build'
          : prefs.lastMode || 'build');
    const coreAgentId: AgentMode = resolvedMode === 'plan' ? 'plan' : 'build';
    const modeAgent =
      this.config.agents.find((a) => a.id === coreAgentId) || this.config.agents[0];

    const rawPersonaId =
      options?.personaId !== undefined
        ? options.personaId
        : options?.agentId && options.agentId !== 'build' && options.agentId !== 'plan'
          ? options.agentId
          : prefs.lastPersonaId ?? null;
    const persona = this.resolvePersonaProfile(rawPersonaId);
    const workspacePath = resolveWorkspaceRoot(options?.workspacePath || this.config.activeWorkspace);

    const now = Date.now();
    const session: AgentSession = {
      id: makeId('ses'),
      title: options?.title?.trim() || 'New Session',
      workspacePath,
      agentId: coreAgentId,
      mode: resolvedMode,
      personaId: persona?.id ?? null,
      modelAlias: options?.modelAlias || persona?.modelAlias || modeAgent?.modelAlias || defaultModel,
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
    this.updateConfig({
      workspacePrefs: {
        ...prefs,
        lastSessionId: session.id,
        lastAgentId: session.agentId,
        lastMode: session.mode,
        lastPersonaId: session.personaId ?? null,
        lastModelAlias: session.modelAlias || prefs.lastModelAlias,
      },
    });
    this.emit('session-update', session);
    return session;
  }

  public updateSessionMeta(
    sessionId: string,
    patch: Partial<Pick<AgentSession, 'title' | 'agentId' | 'personaId' | 'mode' | 'modelAlias'>>
  ): AgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Session not found.');

    if (patch.title !== undefined) session.title = patch.title.trim() || session.title;

    // 1. Build / Plan mode updates ONLY affect mode & core agentId — never personaId
    if (patch.mode === 'build' || patch.mode === 'plan') {
      session.mode = patch.mode;
      session.agentId = patch.mode;
      const modeProfile = this.config.agents.find((a) => a.id === patch.mode);
      if (
        patch.modelAlias === undefined &&
        modeProfile?.modelAlias &&
        this.lifecycle.getConfig().models[modeProfile.modelAlias]
      ) {
        session.modelAlias = modeProfile.modelAlias;
      }
    } else if (patch.agentId === 'build' || patch.agentId === 'plan') {
      session.agentId = patch.agentId;
      session.mode = patch.agentId;
      const modeProfile = this.config.agents.find((a) => a.id === patch.agentId);
      if (
        patch.modelAlias === undefined &&
        modeProfile?.modelAlias &&
        this.lifecycle.getConfig().models[modeProfile.modelAlias]
      ) {
        session.modelAlias = modeProfile.modelAlias;
      }
    } else if (patch.agentId !== undefined && patch.personaId === undefined) {
      // Legacy fallback: non-core agentId selects a persona without overriding Build/Plan mode
      const legacyPersona = this.resolvePersonaProfile(patch.agentId);
      session.personaId = legacyPersona?.id ?? null;
    }

    // 2. Persona updates ONLY affect personaId (system-prompt refinement) — never Build/Plan mode
    if (patch.personaId !== undefined) {
      const persona = this.resolvePersonaProfile(patch.personaId);
      session.personaId = persona?.id ?? null;
      if (
        patch.modelAlias === undefined &&
        persona?.modelAlias &&
        this.lifecycle.getConfig().models[persona.modelAlias]
      ) {
        session.modelAlias = persona.modelAlias;
      }
    }

    if (patch.modelAlias !== undefined) {
      session.modelAlias = patch.modelAlias;
      session.error = null;
    }

    session.updatedAt = Date.now();
    saveSessionToDisk(session);
    this.updateConfig({
      workspacePrefs: {
        ...(this.config.workspacePrefs || {}),
        lastSessionId: session.id,
        lastAgentId: session.agentId,
        lastMode: session.mode,
        lastPersonaId: session.personaId ?? null,
        lastModelAlias: session.modelAlias || this.config.workspacePrefs?.lastModelAlias,
      },
    });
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
        entry.resolve('deny', 'Session paused by user.');
      }
    }
    let clearedQuestions = false;
    for (const [questionId, entry] of Array.from(this.pendingQuestions.entries())) {
      if (entry.question.sessionId === sessionId) {
        this.pendingQuestions.delete(questionId);
        clearedQuestions = true;
        entry.resolve({ interrupted: true });
      }
    }
    if (clearedQuestions) {
      this.emit('questions-update', this.listPendingQuestions());
    }
    const session = this.sessions.get(sessionId);
    if (session) {
      // Mark any in-flight tool calls cleanly and drop completely empty trailing assistant stubs
      const lastMsg = session.messages[session.messages.length - 1];
      if (lastMsg && lastMsg.role === 'assistant') {
        if (lastMsg.toolCalls && lastMsg.toolCalls.length > 0) {
          for (const tc of lastMsg.toolCalls) {
            if (
              tc.status === 'running' ||
              tc.status === 'pending_approval' ||
              tc.status === 'pending_question'
            ) {
              tc.status = 'error';
              tc.output = tc.output || 'Interrupted by user.';
            }
          }
        }
        const isEmptyStub =
          !lastMsg.content.trim() &&
          !lastMsg.reasoning?.trim() &&
          (!lastMsg.toolCalls || lastMsg.toolCalls.length === 0);
        if (isEmptyStub) {
          session.messages.pop();
        }
      }
      if (
        session.status === 'running' ||
        session.status === 'queued' ||
        session.status === 'awaiting_approval' ||
        session.status === 'awaiting_question' ||
        session.status === 'error'
      ) {
        session.status = 'idle';
        session.error = null;
        session.updatedAt = Date.now();
        saveSessionToDisk(session);
        this.emit('session-update', session);
      }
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

  public resolveQuestion(questionId: string, payload: QuestionAnswerPayload): boolean {
    const entry = this.pendingQuestions.get(questionId);
    if (!entry) return false;
    this.pendingQuestions.delete(questionId);
    entry.resolve({ payload });
    this.emit('questions-update', this.listPendingQuestions());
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
    const isTurbo = this.config.terminalPolicy === 'turbo';
    const skills = this.config.slashCommands || [];
    const skillNamesHint =
      skills.length > 0
        ? ` Installed skills: ${skills.map((s) => s.name).join(', ')}.`
        : '';

    const tools: BuiltinToolSpec[] = [
      ...(!isTurbo
        ? [
            {
              type: 'function' as const,
              function: {
                name: 'ask_question',
                description:
                  'Ask the user one or more clarifying multiple-choice questions via an interactive popup. Provide 3 short options per question; the UI automatically includes a write-in Other option.',
                parameters: {
                  type: 'object',
                  properties: {
                    title: {
                      type: 'string',
                      description: 'Optional short heading summarizing what needs clarification',
                    },
                    questions: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 6,
                      items: {
                        type: 'object',
                        properties: {
                          question: {
                            type: 'string',
                            description: 'Short, clear plain-text question (1-2 sentences max)',
                          },
                          options: {
                            type: 'array',
                            minItems: 2,
                            maxItems: 6,
                            items: { type: 'string' },
                            description:
                              'Provide 3 concise suggested choices (do not include an Other option; a write-in input is added automatically)',
                          },
                          is_multi_select: {
                            type: 'boolean',
                            description:
                              'Set true to let the user check multiple options; defaults to false (single choice)',
                          },
                        },
                        required: ['question', 'options'],
                      },
                    },
                  },
                  required: ['questions'],
                },
              },
            },
          ]
        : []),
      {
        type: 'function',
        function: {
          name: 'list_files',
          description: 'List files and directories in the active workspace repository.',
          parameters: { type: 'object', properties: {} },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Read the contents of a file inside the active workspace.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path inside the workspace' },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'search_files',
          description: 'Search text substrings across workspace files (returns file:line matches).',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Text substring to search for across workspace files' },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'use_skill',
          description: `Load the full workflow instructions for an installed skill or plugin by name.${skillNamesHint}`,
          parameters: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Skill or plugin name (for example "audit" or "test")',
              },
            },
            required: ['name'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'update_task_list',
          description: 'Update the structured task checklist artifact shown in the Tasks panel.',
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
      {
        type: 'function',
        function: {
          name: 'save_implementation_plan',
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
          name: 'save_walkthrough',
          description: 'Publish or update the walkthrough.md artifact summarizing completed edits and verification.',
          parameters: {
            type: 'object',
            properties: { markdown: { type: 'string' } },
            required: ['markdown'],
          },
        },
      },
    ];

    if (isBuild) {
      tools.push(
        {
          type: 'function',
          function: {
            name: 'write_file',
            description: 'Create or overwrite a file inside the active workspace.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Relative path inside the workspace' },
                content: { type: 'string', description: 'Full file contents to write' },
              },
              required: ['path', 'content'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'patch_file',
            description: 'Replace an exact text snippet inside an existing workspace file.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Relative path inside the workspace' },
                oldText: { type: 'string', description: 'Exact existing snippet to match' },
                newText: { type: 'string', description: 'Replacement text' },
              },
              required: ['path', 'oldText', 'newText'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'run_command',
            description: 'Run a shell command inside the active workspace directory (subject to workspace permissions & terminal policy).',
            parameters: {
              type: 'object',
              properties: {
                command: { type: 'string', description: 'Shell command to execute in workspace root' },
              },
              required: ['command'],
            },
          },
        }
      );
    }

    // Append all connected MCP tools using standard `mcp__<server>__<tool>` convention
    for (const mcpTool of this.mcp.listAllTools()) {
      tools.push({
        type: 'function',
        function: {
          name: mcpTool.namespacedName,
          description: `[MCP Server: ${mcpTool.serverName}] ${mcpTool.description}`,
          parameters: mcpTool.inputSchema,
        },
      });
    }

    // Append custom executable tools dropped into extensions/tools/ in snake_case
    for (const customTool of this.config.customTools || []) {
      tools.push({
        type: 'function',
        function: {
          name: toSnakeToolName(customTool.name),
          description: `[Custom Tool: ${customTool.name}] ${customTool.description}`,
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

  private buildToolingManifestPrompt(tools: BuiltinToolSpec[]): string {
    const lines: string[] = [
      '## Tooling, Skills & MCP Reference',
      'Always invoke tools via standard structured tool_calls using the exact function names below. Do not invent fake tool outputs.',
    ];

    const builtins = tools
      .filter((t) => !t.function.name.startsWith('mcp__'))
      .map((t) => `- \`${t.function.name}\`: ${t.function.description}`);
    if (builtins.length > 0) {
      lines.push('', '### Workspace & Custom Tools', ...builtins);
    }

    const skills = this.config.slashCommands || [];
    if (skills.length > 0) {
      lines.push(
        '',
        '### Installed Skills & Plugins (call `use_skill` with `{ "name": "<skill>" }` when relevant)',
        ...skills.map((s) => `- \`${s.name}\`: ${s.description || 'Workspace skill instructions'}`)
      );
    }

    const mcpTools = this.mcp.listAllTools();
    if (mcpTools.length > 0) {
      lines.push(
        '',
        '### Connected MCP Server Tools (call using exact `mcp__<server>__<tool>` function name)',
        ...mcpTools.map((t) => `- \`${t.namespacedName}\` (${t.serverName}): ${t.description}`)
      );
    }

    return lines.join('\n');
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
      const modeAgent =
        this.config.agents.find((a) => a.id === session.mode) ||
        this.config.agents.find((a) => a.id === session.agentId) ||
        this.config.agents[0];
      const persona = this.resolvePersonaProfile(session.personaId);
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

      const tools = this.buildToolsForSession(session);
      const toolingManifest = this.buildToolingManifestPrompt(tools);
      const personaBlock = persona
        ? [
            '',
            `## Active Persona: ${persona.name}`,
            persona.systemPrompt,
            `Apply the "${persona.name}" persona's domain expertise, framing, and priorities to refine your work while strictly obeying the active ${session.mode.toUpperCase()} mode and its tool permissions.`,
          ].join('\n')
        : '';
      const systemPrompt = [
        modeAgent?.systemPrompt || 'You are a helpful local coding agent.',
        personaBlock,
        `Active Workspace: ${session.workspacePath}`,
        `Current Mode: ${session.mode.toUpperCase()}`,
        persona ? `Active Persona: ${persona.name}` : '',
        this.config.terminalPolicy === 'turbo'
          ? 'Turbo Mode: Active — do not pause to ask clarifying questions; make reasonable decisions and execute autonomously.'
          : '',
        toolingManifest,
        agentsMd.exists ? `\n## Workspace AGENTS.md\n${agentsMd.content}` : '',
        attachmentBlocks.length > 0 ? `\n## Referenced Files\n${attachmentBlocks.join('\n\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      // Preserve prior tool-call context across model/agent switches so a newly loaded model can continue seamlessly
      const conversation: Array<Record<string, unknown>> = [
        { role: 'system', content: systemPrompt },
        ...session.messages
          .filter((m) => m.content.trim() || (m.toolCalls && m.toolCalls.length > 0))
          .map((m) => {
            if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
              const tcSummary = m.toolCalls
                .map(
                  (tc) =>
                    `[Used ${tc.sourceKind || 'tool'}:${tc.displayName || tc.name} (${tc.status})]` +
                    (tc.output ? ` -> ${tc.output.slice(0, 400)}` : '')
                )
                .join('\n');
              return {
                role: 'assistant',
                content: [m.content, tcSummary].filter(Boolean).join('\n\n'),
              };
            }
            return {
              role: m.role,
              content: m.content,
            };
          }),
      ];

      // Unlimited tool/skill/MCP calling loop — human Stop/Interrupt controls termination
      while (!controller.signal.aborted) {
        await this.acquireGpuSlot(session);
        session.status = 'running';
        this.emit('session-update', session);

        const assistantMsg: AgentMessage = {
          id: makeId('msg'),
          role: 'assistant',
          content: '',
          agentId: session.mode,
          personaId: persona?.id ?? null,
          modelAlias,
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
          session.status = 'awaiting_plan_review';
          saveSessionToDisk(session);
          this.emit('session-update', session);
          break;
        }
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
    const activePersona = this.resolvePersonaProfile(session.personaId);
    const assistantMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'assistant',
      content: '',
      agentId: session.mode,
      personaId: activePersona?.id ?? null,
      modelAlias: session.modelAlias,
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

      // If running in Plan mode on an initial request or when the prompt asks for clarifying questions,
      // exercise the real multi-question interactive popup (3 options + write-in per question) before drafting the plan.
      const lower = prompt.toLowerCase();
      const userTurnCount = session.messages.filter((m) => m.role === 'user').length;
      const shouldAskClarifying =
        this.config.terminalPolicy !== 'turbo' &&
        ((session.mode === 'plan' && userTurnCount === 1 && !lower.includes('approved')) ||
          lower.includes('ask me') ||
          lower.includes('clarify') ||
          lower.includes('multi-question') ||
          lower.includes('multiple choice')) &&
        !signal.aborted;

      let clarifiedNotes = '';
      if (shouldAskClarifying) {
        // Release GPU slot while awaiting human input so other sessions are never blocked
        this.releaseGpuSlot();
        try {
          const qRec = await this.executeToolWithPolicy(session, assistantMsg, makeId('tc'), 'ask-question', {
            title: 'Clarify Scope Before Planning',
            questions: [
              {
                question: 'Which delivery approach should we prioritize for this task?',
                options: [
                  '(Recommended) Balanced minimal diff with tests',
                  'Fast prototype first, refine later',
                  'Comprehensive refactor with full documentation',
                ],
                is_multi_select: false,
              },
              {
                question: 'Which areas should be included in verification?',
                options: [
                  'Typecheck & production build',
                  'UI layout & responsive polish',
                  'Security & edge-case checks',
                ],
                is_multi_select: true,
              },
            ],
          });
          if (signal.aborted || qRec.status === 'error') {
            return;
          }
          if (qRec.output) {
            clarifiedNotes = qRec.output;
          }
        } finally {
          if (!signal.aborted) {
            await this.acquireGpuSlot(session);
            session.status = 'running';
            this.emit('session-update', session);
          }
        }
      }

      // Check if user asked to run a shell command (exercises real workspace approval gate)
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
          ...(activePersona ? ['', `**Persona Refinement:** ${activePersona.name}`] : []),
          '',
          '## Request Summary',
          prompt,
          ...(clarifiedNotes ? ['', '## User Preferences & Answers', clarifiedNotes] : []),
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
          `Completed turn in **Build** mode${activePersona ? ` with the **${activePersona.name}** persona` : ''} against \`${session.workspacePath}\` using model \`${session.modelAlias}\`.`,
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

      const modeAgent =
        this.config.agents.find((a) => a.id === session.mode) || this.config.agents[0];
      const harnessSystemPrompt = [
        modeAgent?.systemPrompt || '',
        activePersona ? `\n## Active Persona: ${activePersona.name}\n${activePersona.systemPrompt}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const res = await fetch(`http://127.0.0.1:${this.localPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: session.modelAlias,
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            ...(harnessSystemPrompt ? [{ role: 'system', content: harnessSystemPrompt }] : []),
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

  private resolveToolTarget(
    toolName: string,
    args: Record<string, unknown>
  ): {
    canonicalKey: string;
    sourceKind: ToolSourceKind;
    sourceLabel: string;
    displayName: string;
    mcpTool?: ReturnType<McpManager['findTool']>;
    customTool?: NonNullable<HarnessConfig['customTools']>[number];
  } {
    const rawTrimmed = toolName.trim();
    const normKebab = normalizeUniversalName(rawTrimmed, rawTrimmed);
    const normSnake = toSnakeToolName(rawTrimmed);

    // 1. Built-in tool canonicalization + standard cross-harness aliases (OpenCode, Claude Code, LM Studio, llama.cpp)
    const builtinAliasMap: Record<string, { key: string; label: string }> = {
      list_files: { key: 'list-files', label: 'list_files' },
      list_dir: { key: 'list-files', label: 'list_files' },
      ls: { key: 'list-files', label: 'list_files' },
      glob: { key: 'list-files', label: 'list_files' },
      read_file: { key: 'read-file', label: 'read_file' },
      read: { key: 'read-file', label: 'read_file' },
      view_file: { key: 'read-file', label: 'read_file' },
      cat: { key: 'read-file', label: 'read_file' },
      search_files: { key: 'search-files', label: 'search_files' },
      grep: { key: 'search-files', label: 'search_files' },
      grep_search: { key: 'search-files', label: 'search_files' },
      find_in_files: { key: 'search-files', label: 'search_files' },
      write_file: { key: 'write-file', label: 'write_file' },
      write: { key: 'write-file', label: 'write_file' },
      create_file: { key: 'write-file', label: 'write_file' },
      patch_file: { key: 'patch-file', label: 'patch_file' },
      edit_file: { key: 'patch-file', label: 'patch_file' },
      edit: { key: 'patch-file', label: 'patch_file' },
      str_replace: { key: 'patch-file', label: 'patch_file' },
      replace_file_content: { key: 'patch-file', label: 'patch_file' },
      run_command: { key: 'run-command', label: 'run_command' },
      bash: { key: 'run-command', label: 'run_command' },
      shell: { key: 'run-command', label: 'run_command' },
      execute_command: { key: 'run-command', label: 'run_command' },
      terminal: { key: 'run-command', label: 'run_command' },
      use_skill: { key: 'use-skill', label: 'use_skill' },
      load_skill: { key: 'use-skill', label: 'use_skill' },
      invoke_skill: { key: 'use-skill', label: 'use_skill' },
      skill: { key: 'use-skill', label: 'use_skill' },
      update_task_list: { key: 'update-task-list', label: 'update_task_list' },
      save_implementation_plan: { key: 'save-implementation-plan', label: 'save_implementation_plan' },
      save_walkthrough: { key: 'save-walkthrough', label: 'save_walkthrough' },
      ask_question: { key: 'ask-question', label: 'ask_question' },
      ask_questions: { key: 'ask-question', label: 'ask_question' },
      ask_user: { key: 'ask-question', label: 'ask_question' },
      ask_user_question: { key: 'ask-question', label: 'ask_question' },
      request_user_input: { key: 'ask-question', label: 'ask_question' },
      clarify_with_user: { key: 'ask-question', label: 'ask_question' },
    };

    const builtinHit = builtinAliasMap[normSnake];
    if (builtinHit) {
      if (builtinHit.key === 'use-skill') {
        const pickedSkill = String(args.name || args.skill || '').trim();
        return {
          canonicalKey: 'use-skill',
          sourceKind: 'skill',
          sourceLabel: 'Skill',
          displayName: pickedSkill || 'use_skill',
        };
      }
      return {
        canonicalKey: builtinHit.key,
        sourceKind: 'builtin',
        sourceLabel: 'Tool',
        displayName: builtinHit.label,
      };
    }

    // 2. Connected MCP server tools (`mcp__server__tool`, `mcp-server-tool`, `server:tool`, or bare name)
    const mcpTool = this.mcp.findTool(rawTrimmed);
    if (mcpTool) {
      return {
        canonicalKey: mcpTool.namespacedName,
        sourceKind: 'mcp',
        sourceLabel: `MCP · ${mcpTool.serverName}`,
        displayName: mcpTool.rawName || mcpTool.name,
        mcpTool,
      };
    }

    // 3. Custom executable tools in extensions/tools/
    const customTool = (this.config.customTools || []).find(
      (t) =>
        t.name === rawTrimmed ||
        t.name === normKebab ||
        toSnakeToolName(t.name) === normSnake
    );
    if (customTool) {
      return {
        canonicalKey: customTool.name,
        sourceKind: 'custom',
        sourceLabel: 'Custom Tool',
        displayName: customTool.name,
        customTool,
      };
    }

    // 4. Direct skill name call fallback (if a model calls a skill name directly as a tool)
    const directSkill = (this.config.slashCommands || []).find(
      (s) =>
        s.name.toLowerCase() === rawTrimmed.toLowerCase() ||
        normalizeUniversalName(s.name, s.name) === normKebab ||
        toSnakeToolName(s.name) === normSnake
    );
    if (directSkill) {
      return {
        canonicalKey: 'use-skill',
        sourceKind: 'skill',
        sourceLabel: 'Skill',
        displayName: directSkill.name,
      };
    }

    return {
      canonicalKey: normKebab,
      sourceKind: normKebab.startsWith('mcp-') ? 'mcp' : 'builtin',
      sourceLabel: normKebab.startsWith('mcp-') ? 'MCP' : 'Tool',
      displayName: rawTrimmed,
    };
  }

  private mapToolToPermission(
    resolved: ReturnType<AgentOrchestrator['resolveToolTarget']>,
    args: Record<string, unknown>
  ): { action: PermissionAction; resource: string } | null {
    const key = resolved.canonicalKey;
    if (key === 'read-file') {
      return { action: 'read', resource: String(args.path || args.file_path || '*') };
    }
    if (key === 'list-files' || key === 'search-files' || key === 'use-skill') {
      return { action: 'read', resource: '*' };
    }
    if (key === 'write-file' || key === 'patch-file') {
      return { action: 'edit', resource: String(args.path || args.file_path || '*') };
    }
    if (key === 'run-command') {
      return { action: 'shell', resource: String(args.command || args.cmd || '*') };
    }
    if (resolved.sourceKind === 'mcp') {
      return { action: 'mcp', resource: resolved.mcpTool?.namespacedName || key };
    }
    if (resolved.customTool) {
      return { action: 'shell', resource: `tool:${resolved.customTool.name}` };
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
    const resolved = this.resolveToolTarget(toolName, args);
    const rec: ToolCallRecord = {
      id: toolCallId,
      name: resolved.canonicalKey === 'use-skill' ? `skill:${resolved.displayName}` : toolName,
      displayName: resolved.displayName,
      sourceKind: resolved.sourceKind,
      sourceLabel: resolved.sourceLabel,
      args,
      status: 'running',
    };
    assistantMsg.toolCalls = assistantMsg.toolCalls || [];
    assistantMsg.toolCalls.push(rec);

    const permTarget = this.mapToolToPermission(resolved, args);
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
          toolName: `${resolved.sourceLabel}: ${resolved.displayName}`,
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
      const key = resolved.canonicalKey;
      const filePathArg = String(args.path || args.file_path || args.filename || '');

      if (key === 'list-files') {
        const files = flattenWorkspaceFiles(listWorkspaceTree(session.workspacePath));
        rec.output = files.slice(0, 120).join('\n') || '(empty workspace)';
      } else if (key === 'read-file') {
        const read = readWorkspaceFile(session.workspacePath, filePathArg);
        rec.output = `${read.relativePath} (${read.lineCount} lines)\n${read.content.slice(0, 12000)}`;
      } else if (key === 'search-files') {
        const q = String(args.query || args.pattern || args.text || '');
        const hits = searchWorkspaceText(session.workspacePath, q);
        rec.output =
          hits.length > 0
            ? hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')
            : 'No matches found.';
      } else if (key === 'write-file') {
        const res = writeWorkspaceFile(
          session.workspacePath,
          filePathArg,
          String(args.content ?? args.text ?? '')
        );
        if (!session.touchedFiles.includes(res.relativePath)) {
          session.touchedFiles.push(res.relativePath);
        }
        rec.diffPreview = res.diffPreview;
        rec.output = `${res.created ? 'Created' : 'Updated'} ${res.relativePath}`;
      } else if (key === 'patch-file') {
        const oldStr = String(args.oldText ?? args.old_text ?? args.old_string ?? '');
        const newStr = String(args.newText ?? args.new_text ?? args.new_string ?? '');
        const res = patchWorkspaceFile(session.workspacePath, filePathArg, oldStr, newStr);
        if (!session.touchedFiles.includes(res.relativePath)) {
          session.touchedFiles.push(res.relativePath);
        }
        rec.diffPreview = res.diffPreview;
        rec.output = `Patched ${res.relativePath}`;
      } else if (key === 'run-command') {
        const cmd = String(args.command || args.cmd || '');
        const res = await runWorkspaceShellCommand(session.workspacePath, cmd);
        rec.output = `exit ${res.exitCode}\n${res.output}`;
      } else if (key === 'use-skill') {
        const requested = String(args.name || args.skill || resolved.displayName || '').trim();
        const normReq = normalizeUniversalName(requested, requested);
        const match = (this.config.slashCommands || []).find(
          (s) =>
            s.name.toLowerCase() === requested.toLowerCase() ||
            normalizeUniversalName(s.name, s.name) === normReq ||
            toSnakeToolName(s.name) === toSnakeToolName(requested)
        );
        if (!match) {
          const avail = (this.config.slashCommands || []).map((s) => s.name).join(', ') || '(none)';
          throw new Error(`Skill "${requested}" not found. Available skills: ${avail}`);
        }
        rec.displayName = match.name;
        rec.sourceKind = 'skill';
        rec.sourceLabel = 'Skill';
        rec.output = `# Skill: ${match.name}\n${match.description ? `${match.description}\n\n` : ''}${match.promptTemplate}`;
      } else if (key === 'update-task-list') {
        const rawItems = Array.isArray(args.items) ? args.items : [];
        session.artifacts.taskItems = rawItems.map((item: Record<string, unknown>, i: number) => ({
          id: `task-${i + 1}`,
          label: String(item.label || ''),
          status:
            item.status === 'done' || item.status === 'in_progress' ? item.status : 'pending',
        }));
        rec.output = `Updated task.md (${session.artifacts.taskItems.length} items)`;
      } else if (key === 'save-implementation-plan') {
        session.artifacts.planMarkdown = String(args.markdown || '');
        session.artifacts.planUpdatedAt = Date.now();
        rec.output = 'Published implementation_plan.md artifact.';
      } else if (key === 'save-walkthrough') {
        session.artifacts.walkthroughMarkdown = String(args.markdown || '');
        session.artifacts.walkthroughUpdatedAt = Date.now();
        rec.output = 'Published walkthrough.md artifact.';
      } else if (key === 'ask-question') {
        if (this.config.terminalPolicy === 'turbo') {
          rec.output =
            'Turbo mode is active: clarifying question popups are disabled. Proceed autonomously using reasonable defaults.';
        } else {
        const questions = normalizeQuestionItems(args);
        if (questions.length === 0) {
          throw new Error('ask_question requires at least one question with options.');
        }
        const questionId = makeId('qst');
        const title =
          typeof args.title === 'string' && args.title.trim()
            ? args.title.trim().slice(0, 120)
            : undefined;
        const pending: PendingQuestion = {
          id: questionId,
          sessionId: session.id,
          toolCallId,
          agentId: session.agentId,
          title,
          questions,
          createdAt: Date.now(),
        };

        rec.status = 'pending_question';
        rec.questionId = questionId;
        session.status = 'awaiting_question';
        saveSessionToDisk(session);
        this.emit('session-update', session);

        const outcome = await new Promise<{
          payload?: QuestionAnswerPayload;
          interrupted?: boolean;
        }>((resolve) => {
          this.pendingQuestions.set(questionId, {
            question: pending,
            resolve,
          });
          this.emit('questions-update', this.listPendingQuestions());
        });

        if (outcome.interrupted) {
          rec.status = 'error';
          rec.output = 'Questions cancelled because the session was paused.';
          return rec;
        }

        const payload = outcome.payload;
        session.status = 'running';
        if (!payload || payload.skipped) {
          rec.output =
            'User skipped the clarifying questions. Proceed with reasonable defaults and state any assumptions clearly.';
        } else {
          const lines = pending.questions.map((q, idx) => {
            const ans = payload.answers.find((a) => a.questionId === q.id);
            const parts: string[] = [];
            if (ans && Array.isArray(ans.selectedOptions) && ans.selectedOptions.length > 0) {
              parts.push(...ans.selectedOptions);
            }
            if (ans?.customAnswer && ans.customAnswer.trim()) {
              parts.push(`Write-in: ${ans.customAnswer.trim()}`);
            }
            const formatted = parts.length > 0 ? parts.join('; ') : '(no answer selected)';
            return `${idx + 1}. ${q.question}\n   Answer: ${formatted}`;
          });
          rec.output = lines.join('\n');
        }
        }
      } else if (resolved.mcpTool || resolved.sourceKind === 'mcp') {
        rec.output = await this.mcp.callTool(resolved.mcpTool?.namespacedName || toolName, args);
      } else if (resolved.customTool) {
        const res = await runCustomTool(resolved.customTool, session.workspacePath, args);
        rec.output = `exit ${res.exitCode}\n${res.output}`;
      } else {
        throw new Error(
          `Unknown tool "${toolName}". Check the Tooling Reference in the system prompt for exact tool, skill, or MCP names.`
        );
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
