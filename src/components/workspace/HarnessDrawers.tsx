import React, { useMemo, useState } from 'react';
import {
  X,
  Plug,
  Shield,
  Bot,
  Palette,
  Plus,
  Trash2,
  Power,
  PowerOff,
  Check,
  Terminal,
  Slash,
} from 'lucide-react';
import type { DaemonConfig } from '../../../shared/types';
import {
  compareAlphaNum,
  normalizeUniversalName,
  type AgentMode,
  type AgentProfile,
  type CustomSlashCommand,
  type HarnessConfig,
  type McpServerConfig,
  type McpServerRuntime,
  type PermissionAction,
  type PermissionEffect,
  type PermissionRule,
  type PlanReviewPolicy,
  type TerminalPolicy,
} from '../../../shared/harnessTypes';
import { THEMES, type ThemeId } from '../../themes/theme';
import { KineticSlashes } from '../LlameroMark';

export type HarnessDrawerTab = 'mcp' | 'policies' | 'agents' | 'themes';

interface HarnessDrawersProps {
  openTab: HarnessDrawerTab | null;
  onSelectTab: (tab: HarnessDrawerTab) => void;
  onClose: () => void;
  daemonConfig: DaemonConfig;
  harnessConfig: HarnessConfig;
  mcpRuntimes: McpServerRuntime[];
  themeId: ThemeId;
  onSelectTheme: (id: ThemeId) => void;
  onUpdateHarnessConfig: (patch: Partial<HarnessConfig>) => Promise<void>;
  onConnectMcp: (id: string) => Promise<void>;
  onDisconnectMcp: (id: string) => Promise<void>;
}

const PLAN_POLICIES: { id: PlanReviewPolicy; title: string; desc: string }[] = [
  {
    id: 'request_review',
    title: 'Request Review',
    desc: 'Pause after writing the Implementation Plan so you can add inline comments and click Approve & Build.',
  },
  {
    id: 'agent_decides',
    title: 'Agent Decides',
    desc: 'Pause for plan review on multi-file changes; proceed automatically on small, localized tasks.',
  },
  {
    id: 'always_proceed',
    title: 'Always Proceed',
    desc: 'Stream straight from planning into Build execution without pausing for manual plan approval.',
  },
];

const TERMINAL_POLICIES: { id: TerminalPolicy; title: string; desc: string }[] = [
  {
    id: 'off',
    title: 'Off (Strict)',
    desc: 'Always prompt for approval before running any shell command except explicitly allowed rules.',
  },
  {
    id: 'auto',
    title: 'Auto (Recommended)',
    desc: 'Allow read-only inspection commands (git status/diff, ls, rg) automatically; ask before mutations.',
  },
  {
    id: 'turbo',
    title: 'Turbo',
    desc: 'Auto-approve non-denied shell commands and skip clarifying question popups for autonomous builds (deny rules still enforced).',
  },
];

export function HarnessDrawers({
  openTab,
  onSelectTab,
  onClose,
  daemonConfig,
  harnessConfig,
  mcpRuntimes,
  themeId,
  onSelectTheme,
  onUpdateHarnessConfig,
  onConnectMcp,
  onDisconnectMcp,
}: HarnessDrawersProps) {
  const modelAliases = useMemo(() => Object.keys(daemonConfig.models), [daemonConfig.models]);

  // MCP Form state
  const [mcpName, setMcpName] = useState('');
  const [mcpType, setMcpType] = useState<'stdio' | 'http'>('stdio');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgs, setMcpArgs] = useState('-y @modelcontextprotocol/server-filesystem .');
  const [mcpUrl, setMcpUrl] = useState('http://127.0.0.1:8787/mcp');
  const [mcpBusyId, setMcpBusyId] = useState<string | null>(null);

  // Permission rule form state
  const [ruleAction, setRuleAction] = useState<PermissionAction>('shell');
  const [ruleResource, setRuleResource] = useState('');
  const [ruleEffect, setRuleEffect] = useState<PermissionEffect>('ask');

  // Custom sub-agent form state
  const [agentName, setAgentName] = useState('');
  const [agentDesc, setAgentDesc] = useState('');
  const [agentMode, setAgentMode] = useState<AgentMode>('build');
  const [agentModel, setAgentModel] = useState('');
  const [agentPrompt, setAgentPrompt] = useState('');

  // Custom slash command form state
  const [cmdName, setCmdName] = useState('');
  const [cmdDesc, setCmdDesc] = useState('');
  const [cmdTemplate, setCmdTemplate] = useState('');

  const [saving, setSaving] = useState(false);

  if (!openTab) return null;

  const runtimeMap = new Map(mcpRuntimes.map((r) => [r.id, r]));
  const mcpList = Object.values(harnessConfig.mcpServers || {}).sort((a, b) =>
    compareAlphaNum(a.name || a.id, b.name || b.id)
  );

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = normalizeUniversalName(mcpName, '');
    if (!cleanName) return;
    const id = cleanName;

    const entry: McpServerConfig =
      mcpType === 'stdio'
        ? {
            id,
            name: cleanName,
            type: 'stdio',
            enabled: true,
            command: mcpCommand.trim(),
            args: mcpArgs
              .trim()
              .split(/\s+/)
              .filter(Boolean),
          }
        : {
            id,
            name: cleanName,
            type: 'http',
            enabled: true,
            url: mcpUrl.trim(),
          };

    setSaving(true);
    try {
      await onUpdateHarnessConfig({
        mcpServers: {
          ...harnessConfig.mcpServers,
          [id]: entry,
        },
      });
      setMcpName('');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMcp = async (id: string) => {
    setMcpBusyId(id);
    try {
      await onDisconnectMcp(id);
      const next = { ...harnessConfig.mcpServers };
      delete next[id];
      await onUpdateHarnessConfig({ mcpServers: next });
    } finally {
      setMcpBusyId(null);
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleResource.trim()) return;
    const nextRule: PermissionRule = {
      id: `rule-${Date.now()}`,
      action: ruleAction,
      resource: ruleResource.trim(),
      effect: ruleEffect,
    };
    setSaving(true);
    try {
      await onUpdateHarnessConfig({
        permissions: [...harnessConfig.permissions, nextRule],
      });
      setRuleResource('');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRule = async (id: string) => {
    await onUpdateHarnessConfig({
      permissions: harnessConfig.permissions.filter((r) => r.id !== id),
    });
  };

  const handleUpdateAgentModel = async (agentId: string, modelAlias: string) => {
    const nextAgents = harnessConfig.agents.map((a) =>
      a.id === agentId ? { ...a, modelAlias: modelAlias || null } : a
    );
    await onUpdateHarnessConfig({ agents: nextAgents });
  };

  const handleAddAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentName.trim()) return;
    const id = agentName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-|-$/g, '') || `agent-${Date.now()}`;
    const nextAgent: AgentProfile = {
      id,
      name: agentName.trim(),
      description: agentDesc.trim() || 'Custom local sub-agent',
      mode: agentMode,
      modelAlias: agentModel || null,
      systemPrompt: agentPrompt.trim() || `You are ${agentName.trim()}, a focused local engineering sub-agent.`,
      builtIn: false,
      allowedActions: agentMode === 'plan' ? ['read', 'mcp'] : ['read', 'edit', 'shell', 'mcp'],
    };
    setSaving(true);
    try {
      await onUpdateHarnessConfig({
        agents: [...harnessConfig.agents, nextAgent],
      });
      setAgentName('');
      setAgentDesc('');
      setAgentPrompt('');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAgent = async (id: string) => {
    await onUpdateHarnessConfig({
      agents: harnessConfig.agents.filter((a) => a.id !== id),
    });
  };

  const handleAddSlashCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeUniversalName(cmdName, '');
    if (!clean || !cmdTemplate.trim()) return;
    const nextCmd: CustomSlashCommand = {
      id: `plugin-${clean}`,
      name: clean,
      description: cmdDesc.trim() || 'Custom slash command',
      promptTemplate: cmdTemplate.trim(),
    };
    setSaving(true);
    try {
      await onUpdateHarnessConfig({
        slashCommands: [...harnessConfig.slashCommands, nextCmd],
      });
      setCmdName('');
      setCmdDesc('');
      setCmdTemplate('');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSlashCommand = async (id: string) => {
    await onUpdateHarnessConfig({
      slashCommands: harnessConfig.slashCommands.filter((c) => c.id !== id),
    });
  };

  const TABS: { id: HarnessDrawerTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'mcp', label: 'MCP Plugins', icon: Plug },
    { id: 'policies', label: 'Policies & Rules', icon: Shield },
    { id: 'agents', label: 'Agents & Commands', icon: Bot },
    { id: 'themes', label: 'Themes', icon: Palette },
  ];

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/50 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl bg-surface border-l border-border-subtle flex flex-col h-full shadow-2xl">
        {/* Drawer Header */}
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between gap-4">
          <div>
            <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
              <KineticSlashes size="xs" />
              Harness Configuration
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Local MCP tools, OpenCode permission rules, Antigravity policies, sub-agents, and themes.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-sm text-ink-muted hover:text-ink hover:bg-elevated transition-colors cursor-pointer"
            aria-label="Close drawer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Drawer Tab Navigation */}
        <div className="px-6 border-b border-border-subtle flex items-center gap-1 overflow-x-auto">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = openTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs border-b-2 -mb-px transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-accent text-ink font-semibold'
                    : 'border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* 1. MCP PLUGINS TAB */}
          {openTab === 'mcp' && (
            <>
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                    <KineticSlashes size="xs" />
                    Configured MCP Servers ({mcpList.length})
                  </h3>
                  <span className="text-xs text-ink-muted">Local stdio or HTTP JSON-RPC 2.0</span>
                </div>

                {mcpList.length === 0 ? (
                  <div className="kinetic-card rounded-sm border border-border-subtle bg-canvas/50 p-6 text-center text-xs text-ink-muted overflow-hidden">
                    No MCP servers configured yet. Add a local stdio binary or local HTTP endpoint below.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {mcpList.map((srv) => {
                      const rt = runtimeMap.get(srv.id);
                      const connected = rt?.status === 'connected';
                      const busy = mcpBusyId === srv.id;
                      return (
                        <div
                          key={srv.id}
                          className="kinetic-card rounded-sm border border-border-subtle bg-canvas/50 p-4 space-y-2.5 overflow-hidden"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 text-xs">
                                <span className="font-semibold text-ink">{srv.name}</span>
                                <span className="font-mono text-ink-muted">{srv.type}</span>
                                <span aria-hidden="true" className="text-ink-muted">·</span>
                                <span
                                  className={`font-medium ${
                                    connected
                                      ? 'text-status-ok'
                                      : rt?.status === 'error'
                                        ? 'text-status-err'
                                        : 'text-ink-muted'
                                  }`}
                                >
                                  {connected
                                    ? `Connected (${rt?.tools.length || 0} tools)`
                                    : rt?.status === 'error'
                                      ? 'Error'
                                      : 'Disconnected'}
                                </span>
                              </div>
                              <div className="font-mono text-[11px] text-ink-muted mt-1 truncate">
                                {srv.type === 'stdio'
                                  ? `${srv.command || ''} ${(srv.args || []).join(' ')}`
                                  : srv.url}
                              </div>
                              {rt?.error && (
                                <div className="text-xs text-status-err mt-1">{rt.error}</div>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  setMcpBusyId(srv.id);
                                  try {
                                    if (connected) {
                                      await onDisconnectMcp(srv.id);
                                    } else {
                                      await onConnectMcp(srv.id);
                                    }
                                  } finally {
                                    setMcpBusyId(null);
                                  }
                                }}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs transition-colors whitespace-nowrap disabled:opacity-45 cursor-pointer ${
                                  connected
                                    ? 'rounded-sm border border-border-strong bg-canvas font-medium text-ink-secondary hover:border-status-warn hover:text-status-warn'
                                    : 'kinetic-btn bg-accent font-semibold text-accent-ink hover:bg-accent-hover'
                                }`}
                              >
                                {connected ? (
                                  <>
                                    <PowerOff className="h-3 w-3" />
                                    Disconnect
                                  </>
                                ) : (
                                  <>
                                    <Power className="h-3 w-3" />
                                    {busy ? 'Connecting...' : 'Connect'}
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDeleteMcp(srv.id)}
                                className="p-1.5 rounded-sm text-ink-muted hover:text-status-err hover:bg-elevated transition-colors cursor-pointer"
                                title="Remove MCP server"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {connected && rt && rt.tools.length > 0 && (
                            <div className="pt-2 border-t border-border-subtle space-y-1">
                              <div className="text-[11px] text-ink-muted">Discovered tools</div>
                              <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-ink-secondary">
                                {rt.tools.map((tool) => (
                                  <span key={tool.namespacedName} title={tool.description}>
                                    {tool.namespacedName}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Add MCP Server Form */}
              <form
                onSubmit={handleAddMcp}
                className="kinetic-card rounded-sm border border-border-subtle bg-canvas/40 p-4 space-y-3 overflow-hidden"
              >
                <div className="flex items-center justify-between">
                  <h4 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                    <KineticSlashes size="xs" />
                    Add MCP Server
                  </h4>
                  <div className="inline-flex rounded-sm border border-border-subtle bg-canvas p-0.5 text-xs">
                    {(['stdio', 'http'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setMcpType(t)}
                        className={`px-2.5 py-0.5 rounded-sm font-mono transition-colors cursor-pointer ${
                          mcpType === t
                            ? 'bg-accent text-accent-ink font-semibold'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Server Name</label>
                    <input
                      type="text"
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder="e.g. git-tools, postgres-local"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                    />
                  </div>
                  {mcpType === 'stdio' ? (
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-1">Executable Command</label>
                      <input
                        type="text"
                        value={mcpCommand}
                        onChange={(e) => setMcpCommand(e.target.value)}
                        placeholder="npx / uvx / python3 / node"
                        className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-1">Local HTTP Endpoint URL</label>
                      <input
                        type="url"
                        value={mcpUrl}
                        onChange={(e) => setMcpUrl(e.target.value)}
                        placeholder="http://127.0.0.1:8787/mcp"
                        className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                      />
                    </div>
                  )}
                </div>

                {mcpType === 'stdio' && (
                  <div>
                    <label className="block text-[11px] text-ink-muted mb-1">Arguments (space-separated)</label>
                    <input
                      type="text"
                      value={mcpArgs}
                      onChange={(e) => setMcpArgs(e.target.value)}
                      placeholder="-y @modelcontextprotocol/server-filesystem ."
                      className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                    />
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving || !mcpName.trim()}
                    className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Register MCP Server
                  </button>
                </div>
              </form>
            </>
          )}

          {/* 2. POLICIES & PERMISSION RULES TAB */}
          {openTab === 'policies' && (
            <>
              {/* Antigravity Plan Review Policy */}
              <section className="space-y-2.5">
                <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <KineticSlashes size="xs" />
                  Plan Review Policy
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {PLAN_POLICIES.map((p) => {
                    const selected = harnessConfig.planReviewPolicy === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void onUpdateHarnessConfig({ planReviewPolicy: p.id })}
                        className={`kinetic-card text-left rounded-sm border p-3.5 transition-colors cursor-pointer ${
                          selected
                            ? 'border-accent bg-accent-soft/60'
                            : 'border-border-subtle bg-canvas/40 hover:border-accent'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-ink">
                          <span>{p.title}</span>
                          {selected && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                        </div>
                        <p className="text-[11px] text-ink-muted mt-1 leading-relaxed">{p.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Antigravity Terminal Execution Policy */}
              <section className="space-y-2.5">
                <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <KineticSlashes size="xs" />
                  <Terminal className="h-3.5 w-3.5 text-accent" />
                  Terminal Execution Policy
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {TERMINAL_POLICIES.map((p) => {
                    const selected = harnessConfig.terminalPolicy === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void onUpdateHarnessConfig({ terminalPolicy: p.id })}
                        className={`kinetic-card text-left rounded-sm border p-3.5 transition-colors cursor-pointer ${
                          selected
                            ? 'border-accent bg-accent-soft/60'
                            : 'border-border-subtle bg-canvas/40 hover:border-accent'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-ink">
                          <span>{p.title}</span>
                          {selected && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                        </div>
                        <p className="text-[11px] text-ink-muted mt-1 leading-relaxed">{p.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* OpenCode Granular Permission Rules (Last-Rule-Wins) */}
              <section className="space-y-3">
                <div>
                  <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                    <KineticSlashes size="xs" />
                    OpenCode Permission Rules
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Evaluated top-to-bottom (last matching rule wins). Secret files like <code className="font-mono">*.env*</code> are denied by default.
                  </p>
                </div>

                <div className="kinetic-card rounded-sm border border-border-subtle bg-canvas/40 divide-y divide-border-subtle overflow-hidden">
                  {harnessConfig.permissions.map((rule) => (
                    <div
                      key={rule.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0 font-mono">
                        <span className="text-ink-muted w-12 shrink-0">{rule.action}</span>
                        <span className="text-ink truncate">{rule.resource}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className={`font-mono text-[11px] font-semibold uppercase ${
                            rule.effect === 'allow'
                              ? 'text-status-ok'
                              : rule.effect === 'deny'
                                ? 'text-status-err'
                                : 'text-status-warn'
                          }`}
                        >
                          {rule.effect}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(rule.id)}
                          className="text-ink-muted hover:text-status-err cursor-pointer"
                          title="Delete rule"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={handleAddRule}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                >
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] text-ink-muted mb-1">Action</label>
                    <select
                      value={ruleAction}
                      onChange={(e) => setRuleAction(e.target.value as PermissionAction)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none transition-colors"
                    >
                      <option value="read">read</option>
                      <option value="edit">edit</option>
                      <option value="shell">shell</option>
                      <option value="mcp">mcp</option>
                    </select>
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block text-[11px] text-ink-muted mb-1">Pattern (glob)</label>
                    <input
                      type="text"
                      value={ruleResource}
                      onChange={(e) => setRuleResource(e.target.value)}
                      placeholder="e.g. npm test* or src/**"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-ink-muted mb-1">Effect</label>
                    <select
                      value={ruleEffect}
                      onChange={(e) => setRuleEffect(e.target.value as PermissionEffect)}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none transition-colors"
                    >
                      <option value="allow">allow</option>
                      <option value="ask">ask</option>
                      <option value="deny">deny</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={saving || !ruleResource.trim()}
                      className="kinetic-btn w-full bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                </form>
              </section>
            </>
          )}

          {/* 3. AGENTS & CUSTOM SLASH COMMANDS TAB */}
          {openTab === 'agents' && (
            <>
              <section className="space-y-3">
                <div>
                  <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                    <KineticSlashes size="xs" />
                    Agents &amp; Per-Agent Local Model Routing
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Bind any agent profile to a specific model preset from <code className="font-mono">models.yaml</code>.
                  </p>
                </div>

                <div className="space-y-2">
                  {harnessConfig.agents.map((agent) => (
                    <div
                      key={agent.id}
                      className="kinetic-card rounded-sm border border-border-subtle bg-canvas/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 overflow-hidden"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-semibold text-ink">{agent.name}</span>
                          <span className="font-mono text-ink-muted">{agent.mode}</span>
                          {agent.builtIn && (
                            <span className="text-[11px] text-ink-muted">· built-in</span>
                          )}
                        </div>
                        <p className="text-xs text-ink-muted mt-0.5">{agent.description}</p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          value={agent.modelAlias || ''}
                          onChange={(e) => void handleUpdateAgentModel(agent.id, e.target.value)}
                          className="rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none transition-colors"
                        >
                          <option value="">Use active model</option>
                          {modelAliases.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        {!agent.builtIn && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteAgent(agent.id)}
                            className="p-1.5 text-ink-muted hover:text-status-err cursor-pointer"
                            title="Delete sub-agent"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={handleAddAgent}
                  className="kinetic-card rounded-sm border border-border-subtle bg-canvas/40 p-4 space-y-3 overflow-hidden"
                >
                  <h4 className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
                    <KineticSlashes size="xs" />
                    Create Custom Sub-Agent
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <input
                      type="text"
                      value={agentName}
                      onChange={(e) => setAgentName(e.target.value)}
                      placeholder="Agent name (e.g. Security Auditor)"
                      className="rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                    />
                    <select
                      value={agentMode}
                      onChange={(e) => setAgentMode(e.target.value as AgentMode)}
                      className="rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none transition-colors"
                    >
                      <option value="plan">Mode: plan (read-only)</option>
                      <option value="build">Mode: build (full tools)</option>
                    </select>
                    <select
                      value={agentModel}
                      onChange={(e) => setAgentModel(e.target.value)}
                      className="rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none transition-colors"
                    >
                      <option value="">Default active model</option>
                      {modelAliases.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    type="text"
                    value={agentDesc}
                    onChange={(e) => setAgentDesc(e.target.value)}
                    placeholder="Short description..."
                    className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                  />
                  <textarea
                    rows={2}
                    value={agentPrompt}
                    onChange={(e) => setAgentPrompt(e.target.value)}
                    placeholder="System prompt instructions for this sub-agent..."
                    className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors resize-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving || !agentName.trim()}
                      className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Sub-Agent
                    </button>
                  </div>
                </form>
              </section>

              {/* Custom Slash Commands */}
              <section className="space-y-3 pt-2 border-t border-border-subtle">
                <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <KineticSlashes size="xs" />
                  <Slash className="h-3.5 w-3.5 text-accent" />
                  Custom Slash Commands
                </h3>

                {harnessConfig.slashCommands.length > 0 && (
                  <div className="kinetic-card rounded-sm border border-border-subtle bg-canvas/40 divide-y divide-border-subtle overflow-hidden">
                    {[...harnessConfig.slashCommands]
                      .sort((a, b) => compareAlphaNum(a.name, b.name))
                      .map((cmd) => (
                      <div key={cmd.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-mono font-semibold text-accent">/{cmd.name}</div>
                          <div className="text-ink-muted truncate">{cmd.description}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSlashCommand(cmd.id)}
                          className="text-ink-muted hover:text-status-err shrink-0 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form
                  onSubmit={handleAddSlashCommand}
                  className="kinetic-card rounded-sm border border-border-subtle bg-canvas/40 p-4 space-y-2.5 overflow-hidden"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={cmdName}
                      onChange={(e) => setCmdName(e.target.value)}
                      placeholder="Command name (e.g. test-fix)"
                      className="rounded-sm border border-border-strong bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                    />
                    <input
                      type="text"
                      value={cmdDesc}
                      onChange={(e) => setCmdDesc(e.target.value)}
                      placeholder="Short description"
                      className="rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors"
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={cmdTemplate}
                    onChange={(e) => setCmdTemplate(e.target.value)}
                    placeholder="Prompt template sent when user types /name..."
                    className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none transition-colors resize-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving || !cmdName.trim() || !cmdTemplate.trim()}
                      className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Save Command
                    </button>
                  </div>
                </form>
              </section>
            </>
          )}

          {/* 4. OFFLINE MULTI-THEME PICKER TAB */}
          {openTab === 'themes' && (
            <section className="space-y-4">
              <div>
                <h3 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                  <KineticSlashes size="xs" />
                  Color Themes (100% Local Offline Palettes)
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  Switch instantly across curated OpenCode and Antigravity themes with bundled local fonts.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {THEMES.map((t) => {
                  const active = themeId === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onSelectTheme(t.id)}
                      className={`kinetic-card text-left rounded-sm border p-4 hover:border-accent ${
                        active
                          ? 'border-border-strong bg-surface'
                          : 'border-border-subtle bg-canvas/40 hover:bg-surface'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="kinetic-heading text-xs text-ink">
                          {t.name}
                        </div>
                        <div className="flex items-center gap-1 -skew-x-12">
                          {t.swatches.map((color, idx) => (
                            <span
                              key={idx}
                              className="h-3 w-2 border border-border-strong/80"
                              style={{ backgroundColor: color }}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-ink-muted">
                        <span>{t.mode === 'dark' ? 'Dark' : 'Light'}</span>
                        {active && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
