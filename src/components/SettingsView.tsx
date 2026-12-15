import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Plus,
  Trash2,
  Terminal,
  Slash,
} from 'lucide-react';
import type {
  DaemonConfig,
  HostEnvironmentInfo,
} from '../../shared/types';
import {
  compareAlphaNum,
  normalizeUniversalName,
  type AgentMode,
  type AgentProfile,
  type CustomSlashCommand,
  type HarnessConfig,
  type PermissionAction,
  type PermissionEffect,
  type PermissionRule,
  type PlanReviewPolicy,
  type TerminalPolicy,
} from '../../shared/harnessTypes';
import { THEMES, type ThemeId } from '../themes/theme';
import { YamlConfigView } from './YamlConfigView';
import { KineticSlashes } from './LlameroMark';
import { ProvidersPanel } from './ProvidersPanel';
import type { OAuthStateSnapshot } from '../../shared/oauthTypes';

export type SettingsTabId = 'appearance' | 'providers' | 'policies' | 'agents' | 'daemon';

interface SettingsViewProps {
  initialTab?: SettingsTabId;
  themeId: ThemeId;
  onSelectTheme: (id: ThemeId) => void;
  config: DaemonConfig;
  rawYaml: string;
  hostInfo: HostEnvironmentInfo;
  harnessConfig: HarnessConfig;
  oauthState?: OAuthStateSnapshot | null;
  onRefreshOAuth?: () => Promise<void>;
  onSaveRawYaml: (yaml: string) => Promise<void>;
  onUpdateSettings: (patch: Partial<DaemonConfig>) => Promise<void>;
  onUpdateHarnessConfig: (patch: Partial<HarnessConfig>) => Promise<void>;
  onToast?: (text: string, kind?: 'info' | 'error') => void;
}

const PLAN_POLICIES: { id: PlanReviewPolicy; title: string; desc: string }[] = [
  {
    id: 'request_review',
    title: 'Request Review',
    desc: 'Pause after writing the Implementation Plan so you can review and approve before Build edits run.',
  },
  {
    id: 'agent_decides',
    title: 'Agent Decides',
    desc: 'Pause for review on multi-file changes; proceed automatically on small localized edits.',
  },
  {
    id: 'always_proceed',
    title: 'Always Proceed',
    desc: 'Move directly from planning into Build execution without pausing.',
  },
];

const TERMINAL_POLICIES: { id: TerminalPolicy; title: string; desc: string }[] = [
  {
    id: 'off',
    title: 'Off (Strict)',
    desc: 'Always ask before running any shell command unless explicitly allowed by a rule.',
  },
  {
    id: 'auto',
    title: 'Auto (Recommended)',
    desc: 'Allow read-only inspection and test commands automatically; ask before mutations.',
  },
  {
    id: 'turbo',
    title: 'Turbo',
    desc: 'Auto-approve non-denied shell commands for autonomous local builds (deny rules still apply).',
  },
];

export function SettingsView({
  initialTab = 'appearance',
  themeId,
  onSelectTheme,
  config,
  rawYaml,
  hostInfo,
  harnessConfig,
  oauthState,
  onRefreshOAuth,
  onSaveRawYaml,
  onUpdateSettings,
  onUpdateHarnessConfig,
  onToast,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const modelAliases = useMemo(() => Object.keys(config.models), [config.models]);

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
    const id =
      agentName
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
      systemPrompt:
        agentPrompt.trim() ||
        `You are ${agentName.trim()}, a focused local engineering sub-agent.`,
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

  const TABS: { id: SettingsTabId; label: string }[] = [
    { id: 'appearance', label: 'Appearance' },
    { id: 'providers', label: 'Providers & Auth' },
    { id: 'policies', label: 'Policies & Rules' },
    { id: 'agents', label: 'Agents & Commands' },
    { id: 'daemon', label: 'Daemon & YAML' },
  ];

  return (
    <div className="space-y-6">
      {/* Clean Flat Single-Row Tab Strip */}
      <div className="flex items-center gap-1 border-b border-border-subtle overflow-x-auto">
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 text-xs transition-colors border-b-2 -mb-px whitespace-nowrap shrink-0 ${
                active
                  ? 'border-accent text-ink font-medium'
                  : 'border-transparent text-ink-muted hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* 0. PROVIDERS & OAUTH */}
      {activeTab === 'providers' && (
        <ProvidersPanel
          oauthState={oauthState || null}
          onRefreshOAuth={onRefreshOAuth || (async () => {})}
          onToast={onToast}
        />
      )}

      {/* 1. APPEARANCE & THEMES */}
      {activeTab === 'appearance' && (
        <div className="space-y-6 max-w-3xl">
          <section className="space-y-3">
            <div>
              <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                <span>Color Theme</span>
                <KineticSlashes size="xs" />
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                All themes and fonts are bundled locally for 100% offline desktop use.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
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
                        : 'border-border-subtle bg-surface/60 hover:bg-surface'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="kinetic-heading text-xs text-ink">
                        {t.name}
                      </span>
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
                    <div className="mt-2.5 flex items-center justify-between text-[11px] font-mono text-ink-muted">
                      <span>{t.mode === 'dark' ? 'Dark' : 'Light'}</span>
                      {active && <Check className="h-3.5 w-3.5 text-accent" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-sm border border-border-subtle bg-surface p-4 space-y-2 text-xs">
            <div className="kinetic-heading text-xs text-ink flex items-center gap-1.5">
              <span>Runtime Environment</span>
              <KineticSlashes size="xs" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 font-mono text-[11px]">
              <div>
                <div className="text-ink-muted">llama-server</div>
                <div className="text-ink mt-0.5 truncate">
                  {hostInfo.llamaServerFound ? hostInfo.llamaServerPath : 'Not detected (Harness mode)'}
                </div>
              </div>
              <div>
                <div className="text-ink-muted">Models directory</div>
                <div className="text-ink mt-0.5 truncate">{config.modelsDir}</div>
              </div>
              <div>
                <div className="text-ink-muted">Active workspace</div>
                <div className="text-ink mt-0.5 truncate">{harnessConfig.activeWorkspace}</div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* 2. POLICIES & PERMISSION RULES */}
      {activeTab === 'policies' && (
        <div className="space-y-8 max-w-4xl">
          <section className="space-y-2.5">
            <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
              <span>Plan Review Policy</span>
              <KineticSlashes size="xs" />
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {PLAN_POLICIES.map((p) => {
                const selected = harnessConfig.planReviewPolicy === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void onUpdateHarnessConfig({ planReviewPolicy: p.id })}
                    className={`kinetic-card text-left rounded-sm border p-4 hover:border-accent ${
                      selected
                        ? 'border-border-strong bg-surface'
                        : 'border-border-subtle bg-surface/60 hover:bg-surface'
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

          <section className="space-y-2.5">
            <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
              <Terminal className="h-3.5 w-3.5 text-accent" />
              <span>Terminal Execution Policy</span>
              <KineticSlashes size="xs" />
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {TERMINAL_POLICIES.map((p) => {
                const selected = harnessConfig.terminalPolicy === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void onUpdateHarnessConfig({ terminalPolicy: p.id })}
                    className={`kinetic-card text-left rounded-sm border p-4 hover:border-accent ${
                      selected
                        ? 'border-border-strong bg-surface'
                        : 'border-border-subtle bg-surface/60 hover:bg-surface'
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

          <section className="space-y-3">
            <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
              <span>Agent Loop &amp; Streaming</span>
              <KineticSlashes size="xs" />
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Stream Model Thoughts toggle (Off by default to keep CPU/RAM lean) */}
              <div className="rounded-sm border border-border-subtle bg-surface p-4 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-ink">Stream Model Thoughts</div>
                  <p className="text-[11px] text-ink-muted leading-relaxed">
                    Off by default so thinking tokens stay hidden under &ldquo;Generating...&rdquo; and avoid extra CPU/RAM overhead. Enable to stream reasoning live.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(harnessConfig.showReasoningStream)}
                  onClick={() =>
                    void onUpdateHarnessConfig({
                      showReasoningStream: !harnessConfig.showReasoningStream,
                    })
                  }
                  className={`shrink-0 rounded-sm border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                    harnessConfig.showReasoningStream
                      ? 'border-accent bg-accent text-accent-ink'
                      : 'border-border-strong bg-canvas text-ink-muted hover:text-ink'
                  }`}
                >
                  {harnessConfig.showReasoningStream ? 'On' : 'Off'}
                </button>
              </div>

              {/* Max Tool Steps per Turn */}
              <div className="rounded-sm border border-border-subtle bg-surface p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-ink">Max Tool Steps per Turn</div>
                    <p className="text-[11px] text-ink-muted mt-0.5">
                      Maximum consecutive tool calls before pausing back to idle.
                    </p>
                  </div>
                  <input
                    type="number"
                    min={4}
                    max={64}
                    value={harnessConfig.maxStepsPerTurn ?? 24}
                    onChange={(e) => {
                      const val = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) {
                        void onUpdateHarnessConfig({
                          maxStepsPerTurn: Math.max(4, Math.min(64, val)),
                        });
                      }
                    }}
                    className="w-16 rounded-sm border border-border-strong bg-canvas px-2 py-1 font-mono text-xs text-ink text-right tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  {[8, 16, 24, 40, 64].map((preset) => {
                    const active = (harnessConfig.maxStepsPerTurn ?? 24) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => void onUpdateHarnessConfig({ maxStepsPerTurn: preset })}
                        className={`rounded-sm border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                          active
                            ? 'border-accent bg-accent-soft text-accent font-medium'
                            : 'border-border-subtle bg-canvas text-ink-muted hover:text-ink hover:border-border-strong'
                        }`}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <div>
              <h2 className="kinetic-heading text-sm text-ink flex items-center gap-2">
                <span>Permission Rules</span>
                <KineticSlashes size="xs" />
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                Evaluated top-to-bottom (last matching rule wins). Secret files like{' '}
                <code className="font-mono">*.env*</code> are denied by default.
              </p>
            </div>

            <div className="rounded-sm border border-border-subtle bg-surface divide-y divide-border-subtle">
              {harnessConfig.permissions.map((rule) => (
                <div
                  key={rule.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0 font-mono">
                    <span className="text-ink-muted w-12 shrink-0">{rule.action}</span>
                    <span className="text-ink truncate">{rule.resource}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`font-mono text-[11px] font-medium ${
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
                      className="text-ink-muted hover:text-status-err"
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
                  className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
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
                  className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-ink-muted mb-1">Effect</label>
                <select
                  value={ruleEffect}
                  onChange={(e) => setRuleEffect(e.target.value as PermissionEffect)}
                  className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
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
                  className="w-full rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                >
                  Add Rule
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* 4. AGENTS & CUSTOM SLASH COMMANDS */}
      {activeTab === 'agents' && (
        <div className="space-y-8 max-w-4xl">
          <section className="space-y-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-ink">
                Agents & Model Routing
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                Assign a specific local model preset to any built-in or custom sub-agent.
              </p>
            </div>

            <div className="rounded-xl border border-border-subtle bg-surface divide-y divide-border-subtle">
              {harnessConfig.agents.map((agent) => (
                <div
                  key={agent.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-ink">{agent.name}</span>
                      <span aria-hidden="true" className="text-border-strong">·</span>
                      <span className="font-mono text-ink-muted">{agent.mode}</span>
                      {agent.builtIn && (
                        <>
                          <span aria-hidden="true" className="text-border-strong">·</span>
                          <span className="text-[11px] text-ink-muted">built-in</span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-ink-muted mt-0.5">{agent.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <select
                      value={agent.modelAlias || ''}
                      onChange={(e) => void handleUpdateAgentModel(agent.id, e.target.value)}
                      className="rounded-md border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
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
                        className="p-1.5 text-ink-muted hover:text-status-err"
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
              className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3"
            >
              <h3 className="font-display text-xs font-semibold text-ink">Create Custom Sub-Agent</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  placeholder="Agent name (e.g. Security Auditor)"
                  className="rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                />
                <select
                  value={agentMode}
                  onChange={(e) => setAgentMode(e.target.value as AgentMode)}
                  className="rounded-md border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  <option value="plan">Mode: plan (read-only)</option>
                  <option value="build">Mode: build (full tools)</option>
                </select>
                <select
                  value={agentModel}
                  onChange={(e) => setAgentModel(e.target.value)}
                  className="rounded-md border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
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
                className="w-full rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <textarea
                rows={2}
                value={agentPrompt}
                onChange={(e) => setAgentPrompt(e.target.value)}
                placeholder="System prompt instructions for this sub-agent..."
                className="w-full rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none resize-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving || !agentName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Sub-Agent
                </button>
              </div>
            </form>
          </section>

          <section className="space-y-3">
            <h2 className="font-display text-sm font-semibold text-ink flex items-center gap-1.5">
              <Slash className="h-3.5 w-3.5 text-accent" />
              Custom Slash Commands
            </h2>

            {harnessConfig.slashCommands.length > 0 && (
              <div className="rounded-xl border border-border-subtle bg-surface divide-y divide-border-subtle">
                {[...harnessConfig.slashCommands]
                  .sort((a, b) => compareAlphaNum(a.name, b.name))
                  .map((cmd) => (
                  <div
                    key={cmd.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-accent">/{cmd.name}</span>
                      <span className="ml-2 text-ink-muted">{cmd.description}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSlashCommand(cmd.id)}
                      className="text-ink-muted hover:text-status-err shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={handleAddSlashCommand}
              className="rounded-xl border border-border-subtle bg-surface p-4 space-y-2.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={cmdName}
                  onChange={(e) => setCmdName(e.target.value)}
                  placeholder="Command name (e.g. test-fix)"
                  className="rounded-md border border-border-strong bg-canvas px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
                <input
                  type="text"
                  value={cmdDesc}
                  onChange={(e) => setCmdDesc(e.target.value)}
                  placeholder="Short description"
                  className="rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <textarea
                rows={2}
                value={cmdTemplate}
                onChange={(e) => setCmdTemplate(e.target.value)}
                placeholder="Prompt template sent when user runs /name..."
                className="w-full rounded-md border border-border-strong bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none resize-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving || !cmdName.trim() || !cmdTemplate.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Save Command
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* 5. DAEMON & YAML */}
      {activeTab === 'daemon' && (
        <YamlConfigView
          config={config}
          rawYaml={rawYaml}
          hostInfo={hostInfo}
          onSaveRawYaml={onSaveRawYaml}
          onUpdateSettings={onUpdateSettings}
        />
      )}
    </div>
  );
}
