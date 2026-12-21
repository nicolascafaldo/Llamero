import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Eye,
  GitBranch,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import type { DaemonConfig } from '../../../shared/types';
import type { ProviderModelOption } from '../../../shared/oauthTypes';
import type {
  SwarmLaunchRequest,
  SwarmMember,
  SwarmRun,
  SwarmStateSnapshot,
  SwarmTopology,
} from '../../../shared/swarmTypes';

interface SwarmBoardPanelProps {
  swarmState: SwarmStateSnapshot | null;
  daemonConfig: DaemonConfig;
  remoteModels?: ProviderModelOption[];
  defaultModelAlias: string;
  workspacePath: string;
  onLaunchSwarm: (req: SwarmLaunchRequest) => Promise<SwarmRun | null>;
  onPostBoardMessage: (swarmId: string, text: string, channel?: string) => Promise<void>;
  onStopSwarm: (swarmId: string) => Promise<void>;
  onStopMember: (swarmId: string, memberName: string) => Promise<void>;
  onWakeMember?: (swarmId: string, memberName: string) => Promise<void>;
  onAddMember?: (
    swarmId: string,
    payload: { name: string; brief: string; role?: 'coordinator' | 'worker' | 'peer' | 'verifier'; modelAlias?: string }
  ) => Promise<void>;
  onCreateChannel?: (swarmId: string, name: string, description?: string) => Promise<void>;
  onCleanupWorktrees: (swarmId: string) => Promise<void>;
  onDeleteSwarm: (swarmId: string) => Promise<void>;
  onInspectSession: (sessionId: string) => void;
  onEnableSwarmModelSlots?: (modelAlias: string, slots: number) => Promise<void>;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

function stateTextClass(state: SwarmMember['state'] | SwarmRun['status']): string {
  switch (state) {
    case 'working':
    case 'running':
      return 'text-accent font-medium';
    case 'waiting':
      return 'text-status-warn';
    case 'completed':
    case 'done':
      return 'text-status-ok';
    case 'error':
      return 'text-status-err';
    default:
      return 'text-ink-muted';
  }
}

/**
 * Safely renders board text with highlighted @mentions using React elements only (never raw HTML).
 */
function renderHighlightedText(text: string): React.ReactNode {
  const parts = text.split(/(@#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,39})/g);
  return parts.map((part, idx) =>
    part.startsWith('@') ? (
      <span key={idx} className="font-mono text-accent font-medium">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export function SwarmBoardPanel({
  swarmState,
  daemonConfig,
  remoteModels = [],
  defaultModelAlias,
  workspacePath,
  onLaunchSwarm,
  onPostBoardMessage,
  onStopSwarm,
  onStopMember,
  onWakeMember,
  onAddMember,
  onCreateChannel,
  onCleanupWorktrees,
  onDeleteSwarm,
  onInspectSession,
  onEnableSwarmModelSlots,
}: SwarmBoardPanelProps) {
  const runs = swarmState?.runs || [];
  const [selectedRunId, setSelectedRunId] = useState<string | null>(swarmState?.activeRunId || null);
  const [showLauncher, setShowLauncher] = useState<boolean>(runs.length === 0);

  // Launcher form state
  const [topology, setTopology] = useState<SwarmTopology>('smolswarm_peers');
  const [agentCount, setAgentCount] = useState<number>(3);
  const [maxTurns, setMaxTurns] = useState<number>(6);
  const [includeVerifier, setIncludeVerifier] = useState<boolean>(true);
  const [useGitWorktrees, setUseGitWorktrees] = useState<boolean>(false);
  const [modelAlias, setModelAlias] = useState<string>(defaultModelAlias);
  const [goal, setGoal] = useState<string>('');
  const [launching, setLaunching] = useState<boolean>(false);
  const [enablingSlots, setEnablingSlots] = useState<boolean>(false);

  // Live board state
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [boardDraft, setBoardDraft] = useState<string>('');
  const [posting, setPosting] = useState<boolean>(false);
  const [showAddWorker, setShowAddWorker] = useState<boolean>(false);
  const [newWorkerName, setNewWorkerName] = useState<string>('');
  const [newWorkerRole, setNewWorkerRole] = useState<'worker' | 'peer' | 'verifier'>('worker');
  const [newWorkerBrief, setNewWorkerBrief] = useState<string>('');
  const [addingWorker, setAddingWorker] = useState<boolean>(false);
  const [showAddChannel, setShowAddChannel] = useState<boolean>(false);
  const [newChannelName, setNewChannelName] = useState<string>('');
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const localAliases = useMemo(() => Object.keys(daemonConfig.models), [daemonConfig.models]);

  useEffect(() => {
    if (defaultModelAlias) {
      setModelAlias(defaultModelAlias);
    } else if (!modelAlias) {
      const first = localAliases[0] || remoteModels[0]?.id || '';
      if (first) setModelAlias(first);
    }
  }, [defaultModelAlias, localAliases, remoteModels]);

  useEffect(() => {
    if (!selectedRunId && swarmState?.activeRunId) {
      setSelectedRunId(swarmState.activeRunId);
      setShowLauncher(false);
    } else if (selectedRunId && !runs.some((r) => r.id === selectedRunId)) {
      setSelectedRunId(runs[0]?.id || null);
      if (runs.length === 0) setShowLauncher(true);
    }
  }, [runs, selectedRunId, swarmState?.activeRunId]);

  const activeRun: SwarmRun | null = useMemo(() => {
    if (!selectedRunId) return runs[0] || null;
    return runs.find((r) => r.id === selectedRunId) || runs[0] || null;
  }, [runs, selectedRunId]);

  const filteredMessages = useMemo(() => {
    if (!activeRun) return [];
    if (channelFilter === 'all') return activeRun.messages;
    return activeRun.messages.filter((m) => m.channel === channelFilter);
  }, [activeRun, channelFilter]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [filteredMessages.length, activeRun?.id]);

  const selectedLocalModel = daemonConfig.models[modelAlias];
  const selectedModelParallel = useMemo(() => {
    if (!selectedLocalModel) return 8; // remote cloud model
    const np = selectedLocalModel.llamaArgs.parallel;
    if (np === -1) return 4;
    return Math.max(1, np || 1);
  }, [selectedLocalModel]);

  const gitAvailable = swarmState?.gitAvailable ?? false;
  const hasActiveWorktrees = Boolean(
    activeRun?.members.some((m) => Boolean(m.worktreePath))
  );

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goal.trim() || !modelAlias) return;
    setLaunching(true);
    try {
      const created = await onLaunchSwarm({
        goal: goal.trim(),
        topology,
        modelAlias,
        agentCount,
        includeVerifier: topology === 'coordinator_team' ? includeVerifier : false,
        useGitWorktrees: gitAvailable && useGitWorktrees,
        maxTurnsPerAgent: maxTurns,
        workspacePath,
      });
      if (created) {
        setSelectedRunId(created.id);
        setShowLauncher(false);
        setGoal('');
        setChannelFilter('all');
      }
    } finally {
      setLaunching(false);
    }
  };

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRun || !boardDraft.trim()) return;
    setPosting(true);
    try {
      const ch = channelFilter !== 'all' ? channelFilter : 'general';
      await onPostBoardMessage(activeRun.id, boardDraft.trim(), ch);
      setBoardDraft('');
    } finally {
      setPosting(false);
    }
  };

  const handleEnableParallel = async () => {
    if (!onEnableSwarmModelSlots || !selectedLocalModel) return;
    setEnablingSlots(true);
    try {
      await onEnableSwarmModelSlots(selectedLocalModel.alias, Math.max(4, agentCount));
    } finally {
      setEnablingSlots(false);
    }
  };

  // LAUNCHER VIEW
  if (showLauncher || !activeRun) {
    return (
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="h-3.5 w-3.5 text-accent shrink-0" />
            <span className="text-xs font-semibold text-ink">Launch Multi-Agent Swarm</span>
          </div>
          {runs.length > 0 && (
            <button
              type="button"
              onClick={() => setShowLauncher(false)}
              className="text-xs text-ink-muted hover:text-ink cursor-pointer"
            >
              Back to board
            </button>
          )}
        </div>

        <form onSubmit={handleLaunch} className="space-y-3.5">
          {/* Topology Toggle */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-ink-secondary">
              Swarm topology
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setTopology('smolswarm_peers')}
                className={`px-2.5 py-2 text-left rounded-sm border transition-colors cursor-pointer ${
                  topology === 'smolswarm_peers'
                    ? 'border-accent bg-accent-soft/60 text-ink'
                    : 'border-border-subtle bg-canvas text-ink-secondary hover:border-border-strong'
                }`}
              >
                <div className="text-xs font-medium">SmolSwarm Peers</div>
                <div className="text-[10px] text-ink-muted mt-0.5">
                  Equal peers debating &amp; cross-checking on one board
                </div>
              </button>
              <button
                type="button"
                onClick={() => setTopology('coordinator_team')}
                className={`px-2.5 py-2 text-left rounded-sm border transition-colors cursor-pointer ${
                  topology === 'coordinator_team'
                    ? 'border-accent bg-accent-soft/60 text-ink'
                    : 'border-border-subtle bg-canvas text-ink-secondary hover:border-border-strong'
                }`}
              >
                <div className="text-xs font-medium">Coordinator Team</div>
                <div className="text-[10px] text-ink-muted mt-0.5">
                  Coordinator + Workers + read-only Verifier
                </div>
              </button>
            </div>
          </div>

          {/* Model Selector + -np check */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-ink-secondary">Model</label>
            <select
              value={modelAlias}
              onChange={(e) => setModelAlias(e.target.value)}
              className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            >
              {localAliases.length > 0 && (
                <optgroup label="Local GGUF (llama-server)">
                  {localAliases.map((alias) => {
                    const m = daemonConfig.models[alias];
                    const np = m.llamaArgs.parallel === -1 ? 'auto' : m.llamaArgs.parallel || 1;
                    return (
                      <option key={alias} value={alias}>
                        {alias} (-np {np})
                      </option>
                    );
                  })}
                </optgroup>
              )}
              {remoteModels.length > 0 && (
                <optgroup label="Connected Cloud Providers">
                  {remoteModels.map((rm) => (
                    <option key={rm.id} value={rm.id}>
                      {rm.label} ({rm.providerName})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            {selectedLocalModel && selectedModelParallel < 2 && (
              <div className="rounded-sm border border-status-warn/50 bg-status-warn/5 p-2.5 space-y-2 text-[11px]">
                <div className="text-ink-secondary leading-relaxed">
                  <span className="font-mono font-semibold text-status-warn">-np 1</span> is set on{' '}
                  <span className="font-mono text-ink">{selectedLocalModel.alias}</span>. Agents
                  will run sequentially unless parallel slots are enabled.
                </div>
                {onEnableSwarmModelSlots && (
                  <button
                    type="button"
                    disabled={enablingSlots}
                    onClick={() => void handleEnableParallel()}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-accent bg-canvas px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent hover:text-accent-ink transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <Zap className="h-3 w-3" />
                    {enablingSlots
                      ? 'Updating model...'
                      : `Enable -np ${Math.max(4, agentCount)} & Swarm Preset`}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Agent Count & Turn Cap */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-ink-secondary mb-1">
                Agents <span className="font-mono text-ink-muted">(2–6)</span>
              </label>
              <input
                type="number"
                min={2}
                max={6}
                value={agentCount}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setAgentCount(Math.max(2, Math.min(6, Math.round(v))));
                }}
                className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-ink-secondary mb-1">
                Max turns / agent
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={maxTurns}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setMaxTurns(Math.max(1, Math.min(20, Math.round(v))));
                }}
                className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {/* Options: Verifier & Git Worktrees */}
          <div className="space-y-2 border-t border-border-subtle pt-3">
            {topology === 'coordinator_team' && (
              <label className="flex items-start gap-2 text-xs text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeVerifier}
                  onChange={(e) => setIncludeVerifier(e.target.checked)}
                  className="mt-0.5 accent-accent"
                />
                <span>
                  Include read-only <span className="font-mono text-ink">@verifier</span> agent
                  <span className="block text-[10px] text-ink-muted">
                    Audits worker edits and runs checks without file-write tools.
                  </span>
                </span>
              </label>
            )}

            <label
              className={`flex items-start gap-2 text-xs ${
                gitAvailable ? 'text-ink-secondary cursor-pointer' : 'text-ink-muted opacity-65'
              }`}
            >
              <input
                type="checkbox"
                disabled={!gitAvailable}
                checked={gitAvailable && useGitWorktrees}
                onChange={(e) => setUseGitWorktrees(e.target.checked)}
                className="mt-0.5 accent-accent"
              />
              <span>
                Isolate coding agents in separate Git worktrees
                <span className="block text-[10px] text-ink-muted">
                  {gitAvailable
                    ? 'Each worker gets its own branch under .swarm/worktrees/.'
                    : swarmState?.gitUnavailableReason || 'Git repository with HEAD commit required.'}
                </span>
              </span>
            </label>

            {swarmState?.swarmMdDetected && (
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-status-ok pt-0.5">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>Workspace SWARM.md detected — loaded into all agent prompts.</span>
              </div>
            )}
          </div>

          {/* Goal Input */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-ink-secondary">Swarm goal</label>
            <textarea spellCheck={true}
              rows={4}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder={
                topology === 'smolswarm_peers'
                  ? 'Describe the problem or feature for peers to plan, verify, and solve collaboratively...'
                  : 'Describe the task for @coordinator to break down across workers and @verifier...'
              }
              className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-2 text-xs text-ink leading-relaxed focus:border-accent focus:outline-none resize-y"
            />
          </div>

          <button
            type="submit"
            disabled={launching || !goal.trim() || !modelAlias}
            className="w-full kinetic-btn inline-flex items-center justify-center gap-1.5 bg-accent px-3 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            {launching ? 'Launching Swarm...' : 'Launch Swarm'}
          </button>
        </form>
      </div>
    );
  }

  // LIVE SWARM MONITOR VIEW
  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Top Run Bar */}
      <div className="px-3 py-2 border-b border-border-subtle space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <select
            value={activeRun.id}
            onChange={(e) => {
              setSelectedRunId(e.target.value);
              setChannelFilter('all');
            }}
            className="min-w-0 flex-1 rounded-sm border border-border-subtle bg-canvas px-2 py-1 text-xs font-medium text-ink focus:border-accent focus:outline-none truncate"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title} ({r.status})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setShowLauncher(true)}
              title="New swarm run"
              className="p-1.5 rounded-sm border border-border-subtle text-ink-secondary hover:text-ink hover:border-accent cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            {activeRun.status === 'running' && (
              <button
                type="button"
                onClick={() => void onStopSwarm(activeRun.id)}
                title="Stop all swarm agents"
                className="p-1.5 rounded-sm border border-status-err/50 text-status-err hover:bg-status-err hover:text-white cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void onDeleteSwarm(activeRun.id)}
              title="Delete swarm run"
              className="p-1.5 rounded-sm border border-border-subtle text-ink-muted hover:text-status-err hover:border-status-err/60 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Unboxed tabular metadata line */}
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-ink-muted tabular-nums">
          <span className="truncate">
            <span className={stateTextClass(activeRun.status)}>{activeRun.status}</span>
            {' · '}
            {activeRun.topology === 'smolswarm_peers' ? 'smolswarm' : 'team'}
            {' · '}
            {activeRun.modelAlias}
            {' · '}
            {activeRun.messages.length} msgs
          </span>
          {hasActiveWorktrees && (
            <button
              type="button"
              onClick={() => void onCleanupWorktrees(activeRun.id)}
              className="inline-flex items-center gap-1 text-ink-secondary hover:text-accent cursor-pointer"
            >
              <GitBranch className="h-3 w-3" />
              Clean worktrees
            </button>
          )}
        </div>
      </div>

      {/* Roster */}
      <div className="border-b border-border-subtle px-3 py-2 space-y-1 max-h-56 overflow-y-auto shrink-0">
        <div className="flex items-center justify-between gap-2 pb-1">
          <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
            Workers ({activeRun.members.filter((m) => m.state === 'working').length} active / {activeRun.members.length})
          </span>
          {onAddMember && (
            <button
              type="button"
              onClick={() => setShowAddWorker((v) => !v)}
              className="inline-flex items-center gap-1 font-mono text-[10px] text-accent hover:underline cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              {showAddWorker ? 'Cancel' : 'Add worker'}
            </button>
          )}
        </div>

        {showAddWorker && onAddMember && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newWorkerName.trim() || !newWorkerBrief.trim()) return;
              setAddingWorker(true);
              try {
                await onAddMember(activeRun.id, {
                  name: newWorkerName.trim(),
                  brief: newWorkerBrief.trim(),
                  role: newWorkerRole,
                });
                setNewWorkerName('');
                setNewWorkerBrief('');
                setShowAddWorker(false);
              } finally {
                setAddingWorker(false);
              }
            }}
            className="rounded-xs border border-border-subtle bg-canvas/80 p-2 space-y-1.5 mb-1.5"
          >
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newWorkerName}
                onChange={(e) => setNewWorkerName(e.target.value)}
                placeholder="worker name (e.g. tests)"
                className="flex-1 min-w-0 rounded-xs border border-border-subtle bg-surface px-2 py-1 text-[11px] font-mono text-ink focus:border-accent focus:outline-none"
              />
              <select
                value={newWorkerRole}
                onChange={(e) => setNewWorkerRole(e.target.value as 'worker' | 'peer' | 'verifier')}
                className="rounded-xs border border-border-subtle bg-surface px-1.5 py-1 text-[11px] font-mono text-ink focus:border-accent focus:outline-none"
              >
                <option value="worker">worker</option>
                <option value="peer">peer</option>
                <option value="verifier">verifier</option>
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newWorkerBrief}
                onChange={(e) => setNewWorkerBrief(e.target.value)}
                placeholder="Assignment / brief for this worker..."
                className="flex-1 min-w-0 rounded-xs border border-border-subtle bg-surface px-2 py-1 text-[11px] text-ink focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={addingWorker || !newWorkerName.trim() || !newWorkerBrief.trim()}
                className="rounded-xs bg-accent px-2.5 py-1 text-[11px] font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40 cursor-pointer shrink-0"
              >
                Spawn
              </button>
            </div>
          </form>
        )}

        {activeRun.members.map((member) => {
          const dotClass =
            member.state === 'working'
              ? 'bg-status-ok animate-pulse'
              : member.state === 'waiting'
                ? 'bg-status-warn'
                : member.state === 'error'
                  ? 'bg-status-err'
                  : 'bg-ink-muted/50';
          return (
            <div
              key={member.name}
              className="flex items-center justify-between gap-2 py-1 border-b border-border-subtle/50 last:border-0 text-[11px]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-mono truncate">
                  <span className={`inline-block h-1.5 w-1.5 rounded-full shrink-0 ${dotClass}`} />
                  <span className="font-semibold text-ink">@{member.name}</span>
                  <span className="text-ink-muted">·</span>
                  <span className="text-ink-secondary">{member.role}</span>
                  <span className="text-ink-muted">·</span>
                  <span className={stateTextClass(member.state)}>{member.state}</span>
                </div>
                <div className="font-mono text-[10px] text-ink-muted tabular-nums truncate pl-3">
                  turns {member.turnCount}/{activeRun.maxTurnsPerAgent} ·{' '}
                  {formatCompactTokens(member.tokensUsed)} tok
                  {member.worktreeBranch ? ` · ${member.worktreeBranch}` : ''}
                  {member.lastError ? ` · ${member.lastError}` : ''}
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onInspectSession(member.sessionId)}
                  title={`Inspect @${member.name} conversation`}
                  className="p-1 rounded-sm text-ink-muted hover:text-accent cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5" />
                </button>
                {onWakeMember &&
                  (member.state === 'idle' ||
                    member.state === 'stopped' ||
                    member.state === 'done' ||
                    member.state === 'error') && (
                    <button
                      type="button"
                      onClick={() => void onWakeMember(activeRun.id, member.name)}
                      title={`Wake / restart @${member.name}`}
                      className="p-1 rounded-sm text-ink-muted hover:text-status-ok cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                    </button>
                  )}
                {(member.state === 'working' || member.state === 'waiting') && (
                  <button
                    type="button"
                    onClick={() => void onStopMember(activeRun.id, member.name)}
                    title={`Stop @${member.name}`}
                    className="p-1 rounded-sm text-ink-muted hover:text-status-err cursor-pointer"
                  >
                    <Square className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Channel Filter + Quick Channel Creator */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border-subtle font-mono text-[10px] shrink-0">
        <div className="flex items-center gap-2 overflow-x-auto min-w-0">
          <button
            type="button"
            onClick={() => setChannelFilter('all')}
            className={`cursor-pointer shrink-0 ${
              channelFilter === 'all' ? 'text-accent font-semibold' : 'text-ink-muted hover:text-ink'
            }`}
          >
            all
          </button>
          {activeRun.channels.map((ch) => (
            <button
              key={ch.name}
              type="button"
              onClick={() => setChannelFilter(ch.name)}
              className={`cursor-pointer shrink-0 ${
                channelFilter === ch.name
                  ? 'text-accent font-semibold'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              #{ch.name}
            </button>
          ))}
        </div>
        {onCreateChannel &&
          (showAddChannel ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newChannelName.trim()) return;
                await onCreateChannel(activeRun.id, newChannelName.trim());
                setNewChannelName('');
                setShowAddChannel(false);
              }}
              className="flex items-center gap-1 shrink-0"
            >
              <input
                type="text"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder="channel"
                className="w-20 rounded-xs border border-border-subtle bg-canvas px-1.5 py-0.5 text-[10px] text-ink focus:border-accent focus:outline-none"
                autoFocus
              />
              <button type="submit" className="text-accent hover:underline cursor-pointer">
                Add
              </button>
              <button
                type="button"
                onClick={() => setShowAddChannel(false)}
                className="text-ink-muted hover:text-ink cursor-pointer"
              >
                ×
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setShowAddChannel(true)}
              title="Create new channel"
              className="text-ink-muted hover:text-accent cursor-pointer shrink-0"
            >
              + #
            </button>
          ))}
      </div>

      {/* Live Shared Board Feed */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 min-h-0">
        {filteredMessages.length === 0 ? (
          <div className="py-10 text-center text-xs text-ink-muted">
            Waiting for agents to post to the swarm board...
          </div>
        ) : (
          filteredMessages.map((msg) => (
            <div
              key={msg.id}
              className="pb-2.5 border-b border-border-subtle/60 last:border-0 space-y-1"
            >
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
                <span className="truncate">
                  <span
                    className={
                      msg.agent === 'user'
                        ? 'text-accent font-semibold'
                        : 'text-ink font-semibold'
                    }
                  >
                    @{msg.agent}
                  </span>
                  <span className="text-ink-muted"> · #{msg.channel}</span>
                </span>
                <span className="text-ink-muted shrink-0">{formatClock(msg.timestamp)}</span>
              </div>
              <div className="text-xs text-ink-secondary whitespace-pre-wrap break-words leading-relaxed">
                {renderHighlightedText(msg.text)}
              </div>
            </div>
          ))
        )}
        <div ref={feedEndRef} />
      </div>

      {/* Inline Human-in-the-Loop Board Composer */}
      <form
        onSubmit={handlePost}
        className="border-t border-border-subtle p-2.5 flex items-end gap-2 shrink-0 bg-canvas/40"
      >
        <textarea spellCheck={true}
          rows={2}
          value={boardDraft}
          onChange={(e) => setBoardDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handlePost(e);
            }
          }}
          placeholder="Post to board (@all, @peer-1, @coordinator, @verifier)..."
          className="flex-1 rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none resize-none"
        />
        <button
          type="submit"
          disabled={posting || !boardDraft.trim()}
          title="Post to swarm board"
          className="kinetic-btn inline-flex items-center justify-center h-8 w-8 bg-accent text-accent-ink hover:bg-accent-hover disabled:opacity-40 shrink-0 cursor-pointer"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
