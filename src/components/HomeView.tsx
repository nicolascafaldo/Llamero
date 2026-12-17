import React from 'react';
import {
  Code2,
  Layers,
  CloudDownload,
  Wrench,
  Settings,
  ScrollText,
  ArrowUpRight,
} from 'lucide-react';
import type {
  DaemonConfig,
  DaemonLogEntry,
  PullJob,
  RuntimeStatus,
} from '../../shared/types';
import {
  BUILTIN_TOOL_CATALOG,
  type AgentSession,
  type HarnessConfig,
  type McpServerRuntime,
  type PendingApproval,
} from '../../shared/harnessTypes';
import { THEMES, type ThemeId } from '../themes/theme';
import { LlameroBrandMark } from './LlameroMark';

export type HomeDestination =
  | 'workspace'
  | 'models'
  | 'huggingface'
  | 'tooling'
  | 'settings'
  | 'logs';

interface HomeViewProps {
  config: DaemonConfig;
  status: RuntimeStatus;
  harnessConfig: HarnessConfig;
  sessions: AgentSession[];
  mcpRuntimes: McpServerRuntime[];
  pendingApprovals: PendingApproval[];
  pulls: PullJob[];
  logs: DaemonLogEntry[];
  themeId: ThemeId;
  onNavigate: (dest: HomeDestination) => void;
  onOpenPublicSite?: () => void;
}

function workspaceBasename(fullPath: string): string {
  const trimmed = fullPath.replace(/\/+$/, '');
  const parts = trimmed.split('/');
  return parts[parts.length - 1] || trimmed || 'workspace';
}

export function HomeView({
  config,
  status,
  harnessConfig,
  sessions,
  mcpRuntimes,
  pendingApprovals,
  pulls,
  logs,
  themeId,
  onNavigate,
  onOpenPublicSite,
}: HomeViewProps) {
  const modelCount = Object.keys(config.models).length;
  const activePullCount = pulls.filter((p) => p.status === 'downloading').length;
  const attentionCount =
    sessions.filter(
      (s) => s.status === 'awaiting_approval' || s.status === 'awaiting_plan_review'
    ).length + pendingApprovals.length;

  const disabledSet = new Set(harnessConfig.disabledTools || []);
  const totalBuiltin = BUILTIN_TOOL_CATALOG.length;
  const activeBuiltin = BUILTIN_TOOL_CATALOG.filter((t) => !disabledSet.has(t.name)).length;
  const totalMcp = Object.keys(harnessConfig.mcpServers || {}).length;
  const connectedMcp = mcpRuntimes.filter((r) => r.status === 'connected').length;
  const erroredMcp = mcpRuntimes.filter((r) => r.status === 'error').length;

  const errorLogCount = logs.filter((l) => l.level === 'error' || l.level === 'warn').length;
  const themeName = THEMES.find((t) => t.id === themeId)?.name || 'free-intelligence';

  const cards: {
    id: HomeDestination;
    index: string;
    title: string;
    description: string;
    icon: React.ComponentType<{ className?: string }>;
    meta: React.ReactNode;
    primary?: boolean;
  }[] = [
    {
      id: 'workspace',
      index: '01',
      title: 'Workspace',
      description:
        'Code with local agents, inline diffs, plans, tasks, and live context tracking.',
      icon: Code2,
      primary: true,
      meta: (
        <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-ink-muted truncate max-w-[140px]">
            {workspaceBasename(harnessConfig.activeWorkspace)}
          </span>
          <span aria-hidden="true" className="text-accent-blue/80">/</span>
          {attentionCount > 0 ? (
            <span className="text-status-warn font-medium">{attentionCount} awaiting review</span>
          ) : (
            <span className="text-ink-muted">
              {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'models',
      index: '02',
      title: 'Model Config',
      description:
        'Configure llama.cpp flags, GPU offload, context windows, local GGUFs, and resources.',
      icon: Layers,
      meta: (
        <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-ink-muted">{modelCount} configured</span>
          <span aria-hidden="true" className="text-accent-blue/80">/</span>
          <span
            className={
              status.state === 'running'
                ? 'text-status-ok truncate max-w-[130px]'
                : status.state === 'starting'
                  ? 'text-status-warn'
                  : 'text-ink-muted'
            }
          >
            {status.state === 'running'
              ? status.activeAlias
              : status.state === 'starting'
                ? 'starting'
                : 'idle'}
          </span>
        </span>
      ),
    },
    {
      id: 'huggingface',
      index: '03',
      title: 'Hugging Face',
      description:
        'Search Hugging Face Hub and pull quantized GGUF weights directly to disk.',
      icon: CloudDownload,
      meta: (
        <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          {activePullCount > 0 ? (
            <span className="text-status-warn font-medium">{activePullCount} downloading</span>
          ) : (
            <span className="text-ink-muted">GGUF model browser</span>
          )}
          <span aria-hidden="true" className="text-accent-blue/80">/</span>
          <span className="text-ink-muted truncate max-w-[120px]">{config.modelsDir}</span>
        </span>
      ),
    },
    {
      id: 'tooling',
      index: '04',
      title: 'Tooling',
      description:
        'Inspect active and inactive agent tools, MCP servers, plugins, and error diagnostics.',
      icon: Wrench,
      meta: (
        <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-ink-muted">
            {activeBuiltin}/{totalBuiltin} built-in
          </span>
          <span aria-hidden="true" className="text-accent-blue/80">/</span>
          {erroredMcp > 0 ? (
            <span className="text-status-err font-medium">
              {erroredMcp} MCP {erroredMcp === 1 ? 'error' : 'errors'}
            </span>
          ) : (
            <span className={connectedMcp > 0 ? 'text-status-ok' : 'text-ink-muted'}>
              {connectedMcp}/{totalMcp} MCP active
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'settings',
      index: '05',
      title: 'Settings',
      description:
        'Themes, WireGuard/Tor/VPN tunnels, approval policies, sub-agents, and runtime YAML.',
      icon: Settings,
      meta: (
        <span className="flex items-center gap-2 font-mono text-[11px]">
          <span className="text-ink-muted">{themeName}</span>
          <span aria-hidden="true" className="text-accent-blue/80">/</span>
          <span className="text-ink-muted">{harnessConfig.terminalPolicy} shell</span>
        </span>
      ),
    },
    {
      id: 'logs',
      index: '06',
      title: 'Logs',
      description:
        'Live llama-server stdout, model lifecycle events, and daemon diagnostics.',
      icon: ScrollText,
      meta: (
        <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-ink-muted">{logs.length} entries</span>
          {errorLogCount > 0 && (
            <>
              <span aria-hidden="true" className="text-accent-blue/80">/</span>
              <span className="text-status-warn">{errorLogCount} warnings/errors</span>
            </>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="h-screen w-full overflow-y-auto bg-canvas kinetic-canvas-bg text-ink flex flex-col">
      <main className="flex-1 flex flex-col justify-center max-w-5xl w-full mx-auto px-6 py-12 sm:py-16">
        {/* Kinetic Slash Brand Anchor + Speed Rule */}
        <div className="mb-8 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <h1>
              <LlameroBrandMark size="lg" />
            </h1>
            {onOpenPublicSite && (
              <button
                type="button"
                onClick={onOpenPublicSite}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:border-accent hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Website &amp; Docs</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-accent" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span className="h-[2.5px] w-14 -skew-x-12" style={{ backgroundColor: 'var(--slash-1, var(--accent-primary))' }} />
            <span className="h-[2.5px] w-5 -skew-x-12" style={{ backgroundColor: 'var(--slash-2, var(--accent-primary))' }} />
            <span className="h-[2.5px] w-6 -skew-x-12" style={{ backgroundColor: 'var(--slash-3, var(--accent-primary))' }} />
            <span className="h-[1px] flex-1 bg-border-subtle ml-1" />
          </div>
        </div>

        {/* 3x2 Kinetic Instrument Launcher Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {cards.map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onNavigate(card.id)}
                className="kinetic-card group text-left rounded-sm border border-border-subtle bg-surface/90 p-5 flex flex-col justify-between gap-6 hover:bg-surface hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-[10px] font-medium text-ink-muted tabular-nums">
                        {card.index}
                      </span>
                      <span aria-hidden="true" className="h-3 w-[1px] -skew-x-12 bg-border-strong" />
                      <Icon className="h-4 w-4 text-accent" />
                    </div>
                    <ArrowUpRight className="h-3.5 w-3.5 text-accent opacity-0 group-hover:opacity-100 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
                  </div>

                  <div>
                    <div className="kinetic-heading text-[15px] text-ink group-hover:text-accent transition-colors">
                      {card.title}
                    </div>
                    <p className="mt-1.5 text-xs text-ink-muted leading-relaxed">
                      {card.description}
                    </p>
                  </div>
                </div>

                <div className="pt-3 border-t border-border-subtle/80">{card.meta}</div>
              </button>
            );
          })}
        </div>
      </main>
    </div>
  );
}
