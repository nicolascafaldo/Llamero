import React, { useMemo, useState } from 'react';
import {
  Play,
  Square,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  ArrowRight,
  Plus,
} from 'lucide-react';
import type { DaemonConfig } from '../../../shared/types';
import type {
  AgentMode,
  AgentSession,
  HarnessConfig,
  PendingApproval,
} from '../../../shared/harnessTypes';
import { formatTimestamp } from '../../utils/format';

interface MissionControlViewProps {
  daemonConfig: DaemonConfig;
  harnessConfig: HarnessConfig;
  sessions: AgentSession[];
  pendingApprovals: PendingApproval[];
  onOpenSession: (sessionId: string) => void;
  onSpawnMission: (opts: {
    prompt: string;
    agentId: string;
    mode: AgentMode;
    modelAlias: string;
  }) => Promise<void>;
  onStopSession: (sessionId: string) => Promise<void>;
  onApprovePlan: (sessionId: string) => Promise<void>;
  onResolveApproval: (approvalId: string, decision: 'once' | 'session' | 'deny') => Promise<void>;
}

export function MissionControlView({
  daemonConfig,
  harnessConfig,
  sessions,
  pendingApprovals,
  onOpenSession,
  onSpawnMission,
  onStopSession,
  onApprovePlan,
  onResolveApproval,
}: MissionControlViewProps) {
  const modelAliases = useMemo(() => Object.keys(daemonConfig.models), [daemonConfig.models]);
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState(harnessConfig.agents[0]?.id || 'plan');
  const [modelAlias, setModelAlias] = useState(modelAliases[0] || '');
  const [launching, setLaunching] = useState(false);
  const [filter, setFilter] = useState<'all' | 'attention' | 'active'>('all');

  const selectedAgent = useMemo(
    () => harnessConfig.agents.find((a) => a.id === agentId) || harnessConfig.agents[0],
    [harnessConfig.agents, agentId]
  );

  // Detect file-write overlap across sessions (Antigravity conflict guardrail)
  const overlappingFiles = useMemo(() => {
    const fileToSessions = new Map<string, string[]>();
    for (const s of sessions) {
      for (const f of s.touchedFiles) {
        const list = fileToSessions.get(f) || [];
        list.push(s.title);
        fileToSessions.set(f, list);
      }
    }
    return Array.from(fileToSessions.entries()).filter(([, list]) => list.length > 1);
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (filter === 'attention') {
        return s.status === 'awaiting_approval' || s.status === 'awaiting_plan_review';
      }
      if (filter === 'active') {
        return s.status === 'running' || s.status === 'queued';
      }
      return true;
    });
  }, [sessions, filter]);

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setLaunching(true);
    try {
      await onSpawnMission({
        prompt: prompt.trim(),
        agentId,
        mode: selectedAgent?.mode || 'plan',
        modelAlias: modelAlias || selectedAgent?.modelAlias || modelAliases[0] || '',
      });
      setPrompt('');
    } finally {
      setLaunching(false);
    }
  };

  const statusMeta = (status: AgentSession['status']) => {
    switch (status) {
      case 'running':
        return { label: 'Running on GPU', cls: 'text-accent' };
      case 'queued':
        return { label: 'Queued for GPU', cls: 'text-status-warn' };
      case 'awaiting_approval':
        return { label: 'Needs Approval', cls: 'text-status-warn' };
      case 'awaiting_plan_review':
        return { label: 'Plan Ready for Review', cls: 'text-accent' };
      case 'error':
        return { label: 'Error', cls: 'text-status-err' };
      default:
        return { label: 'Idle', cls: 'text-ink-muted' };
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6">
      {/* Launch New Parallel Agent Mission */}
      <form
        onSubmit={handleLaunch}
        className="rounded-xl border border-border-subtle bg-surface p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-ink">
              Launch Parallel Agent Task
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Tool calls run concurrently across sessions while local GPU generation turns queue safely.
            </p>
          </div>
          <span className="font-mono text-xs text-ink-muted truncate max-w-xs">
            {harnessConfig.activeWorkspace}
          </span>
        </div>

        <textarea
          rows={2}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Assign a background coding, planning, or review task to a local model..."
          className="w-full rounded-lg border border-border-strong bg-canvas px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none resize-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={agentId}
              onChange={(e) => {
                setAgentId(e.target.value);
                const prof = harnessConfig.agents.find((a) => a.id === e.target.value);
                if (prof?.modelAlias) setModelAlias(prof.modelAlias);
              }}
              className="rounded-lg border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
            >
              {harnessConfig.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  Agent: {a.name}
                </option>
              ))}
            </select>

            <select
              value={modelAlias || modelAliases[0] || ''}
              onChange={(e) => setModelAlias(e.target.value)}
              className="rounded-lg border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            >
              {modelAliases.length === 0 ? (
                <option value="">No models configured</option>
              ) : (
                modelAliases.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))
              )}
            </select>
          </div>

          <button
            type="submit"
            disabled={launching || !prompt.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            {launching ? 'Spawning...' : 'Spawn Agent'}
          </button>
        </div>
      </form>

      {/* File Overlap Warning */}
      {overlappingFiles.length > 0 && (
        <div className="rounded-xl border border-status-warn/40 bg-status-warn/10 px-4 py-3 flex items-start gap-3 text-xs">
          <AlertTriangle className="h-4 w-4 text-status-warn shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-ink">Concurrent file touch overlap detected</div>
            <div className="text-ink-secondary mt-0.5 space-y-0.5">
              {overlappingFiles.map(([file, titles]) => (
                <div key={file} className="font-mono">
                  {file} — touched by {titles.join(', ')}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Pending Approvals Queue */}
      {pendingApprovals.length > 0 && (
        <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
          <div className="px-5 py-3 border-b border-border-subtle flex items-center gap-2 text-xs font-semibold text-ink">
            <ShieldAlert className="h-4 w-4 text-status-warn" />
            Pending Tool Approvals ({pendingApprovals.length})
          </div>
          <div className="divide-y divide-border-subtle">
            {pendingApprovals.map((apr) => (
              <div
                key={apr.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-ink">
                    {apr.toolName} · {apr.resource}
                  </div>
                  <div className="text-ink-muted mt-0.5">{apr.reason}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onResolveApproval(apr.id, 'once')}
                    className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover"
                  >
                    Approve Once
                  </button>
                  <button
                    type="button"
                    onClick={() => void onResolveApproval(apr.id, 'session')}
                    className="rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink hover:bg-elevated"
                  >
                    Allow Session
                  </button>
                  <button
                    type="button"
                    onClick={() => void onResolveApproval(apr.id, 'deny')}
                    className="rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-status-err hover:bg-elevated"
                  >
                    Deny
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Multi-Agent Sessions Inbox */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h3 className="font-display text-sm font-semibold text-ink">
            Agent Sessions Inbox ({sessions.length})
          </h3>
          <div className="inline-flex rounded-lg bg-elevated p-0.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'attention', label: 'Needs Review' },
                { id: 'active', label: 'Active' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                  filter === f.id ? 'bg-surface text-ink shadow-xs' : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {filteredSessions.length === 0 ? (
          <div className="rounded-xl border border-border-subtle bg-surface p-10 text-center text-xs text-ink-muted">
            No agent sessions match this filter. Launch a task above to start orchestrating local agents.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredSessions.map((s) => {
              const meta = statusMeta(s.status);
              const doneTasks = s.artifacts.taskItems.filter((t) => t.status === 'done').length;
              const totalTasks = s.artifacts.taskItems.length;
              return (
                <div
                  key={s.id}
                  className="rounded-xl border border-border-subtle bg-surface p-4 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className={`font-semibold ${meta.cls}`}>{meta.label}</span>
                      <span className="font-mono text-ink-muted tabular-nums">
                        {formatTimestamp(s.updatedAt)}
                      </span>
                    </div>
                    <div className="font-display text-sm font-semibold text-ink truncate">
                      {s.title}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-ink-muted tabular-nums">
                      <span>{s.agentId}</span>
                      <span aria-hidden="true">·</span>
                      <span>{s.modelAlias}</span>
                      <span aria-hidden="true">·</span>
                      <span>{s.messages.length} msgs</span>
                      {s.usage && (s.usage.totalInputTokens > 0 || s.usage.totalOutputTokens > 0) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            in {s.usage.totalInputTokens.toLocaleString()} / out {s.usage.totalOutputTokens.toLocaleString()}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            ctx{' '}
                            {Math.min(
                              100,
                              Math.round(
                                (s.usage.contextTokens /
                                  Math.max(1, daemonConfig.models[s.modelAlias]?.llamaArgs.ctxSize || 32768)) *
                                  100
                              )
                            )}
                            %
                          </span>
                        </>
                      )}
                      {totalTasks > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            {doneTasks === totalTasks ? (
                              <CheckCircle2 className="h-3 w-3 text-status-ok" />
                            ) : (
                              <Clock className="h-3 w-3 text-status-warn" />
                            )}
                            {doneTasks}/{totalTasks} tasks
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-border-subtle">
                    <div className="flex items-center gap-2">
                      {s.status === 'awaiting_plan_review' && (
                        <button
                          type="button"
                          onClick={() => void onApprovePlan(s.id)}
                          className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-ink hover:bg-accent-hover"
                        >
                          <Play className="h-3 w-3" />
                          Approve & Build
                        </button>
                      )}
                      {(s.status === 'running' || s.status === 'queued') && (
                        <button
                          type="button"
                          onClick={() => void onStopSession(s.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-canvas px-2.5 py-1 text-xs font-medium text-status-err hover:bg-elevated"
                        >
                          <Square className="h-3 w-3" />
                          Stop
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenSession(s.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                    >
                      Open Session
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
