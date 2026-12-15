import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  CircleOff,
  AlertTriangle,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Trash2,
  ChevronDown,
  ChevronRight,
  Pencil,
  Terminal,
  Wrench,
  Slash,
  ArrowUpRight,
  X,
  Search,
  FileJson,
  SlidersHorizontal,
  FolderOpen,
  Copy,
  Check,
  FileCode2,
  LogIn,
  LogOut,
} from 'lucide-react';
import {
  BUILTIN_TOOL_CATALOG,
  type CustomSlashCommand,
  type CustomToolDefinition,
  type HarnessConfig,
  type McpServerConfig,
  type McpServerRuntime,
} from '../../shared/harnessTypes';
import type { OAuthStateSnapshot } from '../../shared/oauthTypes';
import { formatTimestamp } from '../utils/format';
import { launchOAuthFlow } from '../utils/oauthClient';

interface ToolingViewProps {
  harnessConfig: HarnessConfig;
  mcpRuntimes: McpServerRuntime[];
  oauthState?: OAuthStateSnapshot | null;
  onRefreshOAuth?: () => Promise<void>;
  onUpdateHarnessConfig: (patch: Partial<HarnessConfig>) => Promise<void>;
  onRescanExtensions: () => Promise<void>;
  onCreateCustomTool: (payload: {
    name: string;
    description: string;
    language: 'sh' | 'py' | 'js';
    code: string;
  }) => Promise<void>;
  onDeleteCustomTool: (filePath: string) => Promise<void>;
  onConnectMcp: (id: string) => Promise<void>;
  onDisconnectMcp: (id: string) => Promise<void>;
  onOpenSettingsTab: (tab: 'policies' | 'agents' | 'providers') => void;
  onToast?: (text: string, kind?: 'info' | 'error') => void;
}

type ToolingTab = 'mcp' | 'tools' | 'plugins' | 'builtin';
type McpAddMode = 'form' | 'json';

const SAMPLE_MCP_JSON = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    }
  }
}`;

function parseArgsString(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) args.push(current);
  return args;
}

function formatArgsString(args?: string[]): string {
  if (!args || args.length === 0) return '';
  return args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
}

function parseKeyValueLines(raw: string, separator: '=' | ':'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(separator);
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function formatKeyValueLines(rec: Record<string, string> | undefined, separator: '=' | ':'): string {
  if (!rec) return '';
  return Object.entries(rec)
    .map(([k, v]) => (separator === '=' ? `${k}=${v}` : `${k}: ${v}`))
    .join('\n');
}

function slugifyId(name: string, prefix: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-|-$/g, '') || `${prefix}-${Date.now()}`
  );
}

function parseMcpJsonInput(raw: string): { entries: McpServerConfig[]; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { entries: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      entries: [],
      error: err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON syntax.',
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { entries: [], error: 'Expected a JSON object.' };
  }

  const root = parsed as Record<string, unknown>;
  const mapSource =
    root.mcp && typeof root.mcp === 'object' && !Array.isArray(root.mcp)
      ? (root.mcp as Record<string, unknown>)
      : root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
        ? (root.mcpServers as Record<string, unknown>)
        : typeof root.command === 'string' || typeof root.url === 'string'
          ? { [typeof root.name === 'string' && root.name.trim() ? root.name.trim() : 'imported-mcp']: root }
          : root;

  const entries: McpServerConfig[] = [];
  for (const [key, val] of Object.entries(mapSource)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as Record<string, unknown>;
    const hasUrl = typeof obj.url === 'string' && obj.url.trim().length > 0;
    const hasCmd = typeof obj.command === 'string' && obj.command.trim().length > 0;
    if (!hasUrl && !hasCmd) continue;

    const id = slugifyId(key, 'mcp');
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : key;
    if (hasUrl && !hasCmd) {
      const headers =
        obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)
          ? Object.fromEntries(
              Object.entries(obj.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)])
            )
          : undefined;
      entries.push({
        id,
        name,
        type: 'http',
        enabled: true,
        url: String(obj.url).trim(),
        ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      });
    } else {
      const args = Array.isArray(obj.args) ? obj.args.map(String) : [];
      const env =
        obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)
          ? Object.fromEntries(
              Object.entries(obj.env as Record<string, unknown>).map(([k, v]) => [k, String(v)])
            )
          : undefined;
      entries.push({
        id,
        name,
        type: 'stdio',
        enabled: true,
        command: String(obj.command).trim(),
        args,
        ...(env && Object.keys(env).length > 0 ? { env } : {}),
      });
    }
  }

  if (entries.length === 0) {
    return { entries: [], error: 'No server entries with "command" or "url" found.' };
  }
  return { entries };
}

function PathLine({
  label,
  value,
  onCopy,
  onOpen,
  copied,
  extraAction,
}: {
  label: string;
  value?: string;
  onCopy: () => void;
  onOpen?: () => void;
  copied: boolean;
  extraAction?: React.ReactNode;
}) {
  if (!value) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-ink-muted shrink-0">{label}</span>
        <code className="font-mono text-ink-secondary truncate" title={value}>
          {value}
        </code>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-1 text-[11px] text-ink-secondary hover:border-accent hover:text-ink transition-colors whitespace-nowrap"
        >
          {copied ? <Check className="h-3 w-3 text-status-ok" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
        {onOpen && (
          <button
            type="button"
            onClick={onOpen}
            className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-1 text-[11px] text-ink-secondary hover:border-accent hover:text-ink transition-colors whitespace-nowrap"
          >
            <FolderOpen className="h-3 w-3 text-accent" />
            Open
          </button>
        )}
        {extraAction}
      </div>
    </div>
  );
}

export function ToolingView({
  harnessConfig,
  mcpRuntimes,
  oauthState,
  onRefreshOAuth,
  onUpdateHarnessConfig,
  onRescanExtensions,
  onCreateCustomTool,
  onDeleteCustomTool,
  onConnectMcp,
  onDisconnectMcp,
  onOpenSettingsTab,
  onToast,
}: ToolingViewProps) {
  const [oauthBusyId, setOauthBusyId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ToolingTab>('mcp');
  const [builtinSearch, setBuiltinSearch] = useState('');
  const [expandedServerIds, setExpandedServerIds] = useState<Record<string, boolean>>({});
  const [mcpBusyId, setMcpBusyId] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [localErrorBanner, setLocalErrorBanner] = useState<string | null>(null);

  // Add / Edit MCP server form
  const [mcpFormOpen, setMcpFormOpen] = useState(false);
  const [mcpAddMode, setMcpAddMode] = useState<McpAddMode>('form');
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [mcpName, setMcpName] = useState('');
  const [mcpType, setMcpType] = useState<'stdio' | 'http'>('stdio');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('http://127.0.0.1:8787/mcp');
  const [mcpHeadersText, setMcpHeadersText] = useState('');
  const [mcpJsonDraft, setMcpJsonDraft] = useState(SAMPLE_MCP_JSON);
  const [savingMcp, setSavingMcp] = useState(false);

  // New Custom Tool form
  const [toolFormOpen, setToolFormOpen] = useState(false);
  const [toolName, setToolName] = useState('');
  const [toolDesc, setToolDesc] = useState('');
  const [toolLang, setToolLang] = useState<'sh' | 'py' | 'js'>('sh');
  const [toolCode, setToolCode] = useState('');
  const [savingTool, setSavingTool] = useState(false);

  // Add / Edit Slash Plugin form
  const [pluginFormOpen, setPluginFormOpen] = useState(false);
  const [editingPluginId, setEditingPluginId] = useState<string | null>(null);
  const [pluginName, setPluginName] = useState('');
  const [pluginDesc, setPluginDesc] = useState('');
  const [pluginTemplate, setPluginTemplate] = useState('');
  const [savingPlugin, setSavingPlugin] = useState(false);

  const extPaths = harnessConfig.extensionsPaths;

  const runtimeMap = useMemo(
    () => new Map(mcpRuntimes.map((r) => [r.id, r])),
    [mcpRuntimes]
  );
  const mcpList = useMemo(
    () => Object.values(harnessConfig.mcpServers || {}),
    [harnessConfig.mcpServers]
  );
  const customTools = useMemo(
    () => harnessConfig.customTools || [],
    [harnessConfig.customTools]
  );
  const disabledSet = useMemo(
    () => new Set(harnessConfig.disabledTools || []),
    [harnessConfig.disabledTools]
  );

  const activeBuiltinCount = BUILTIN_TOOL_CATALOG.filter((t) => !disabledSet.has(t.name)).length;
  const activeCustomToolCount = customTools.filter((t) => !disabledSet.has(t.name)).length;
  const connectedMcpCount = mcpList.filter(
    (s) => runtimeMap.get(s.id)?.status === 'connected'
  ).length;

  const jsonPreview = useMemo(() => parseMcpJsonInput(mcpJsonDraft), [mcpJsonDraft]);

  const groupedBuiltins = useMemo(() => {
    const q = builtinSearch.trim().toLowerCase();
    const filtered = BUILTIN_TOOL_CATALOG.filter(
      (tool) =>
        !q ||
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q)
    );
    const groups: Record<string, typeof BUILTIN_TOOL_CATALOG> = {};
    for (const item of filtered) {
      if (!groups[item.category]) groups[item.category] = [];
      groups[item.category].push(item);
    }
    return Object.entries(groups);
  }, [builtinSearch]);

  const actionBlockNote = (action: string): string | null => {
    if (action === 'none') return null;
    const matching = harnessConfig.permissions.filter(
      (r) => r.action === action && (r.resource === '*' || r.resource === '**')
    );
    const last = matching[matching.length - 1];
    if (last && last.effect === 'deny') {
      return `Blocked by rule (${last.action}:${last.resource} → deny)`;
    }
    if (action === 'shell' && harnessConfig.terminalPolicy === 'off') {
      return 'Requires approval (Terminal policy: Off)';
    }
    return null;
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await onRescanExtensions();
    } finally {
      setRescanning(false);
    }
  };

  const handleCopy = async (key: string, value?: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
    } catch {
      // ignore
    }
  };

  const handleOpenPath = async (targetPath?: string) => {
    if (!targetPath || !window.llamadDesktop?.openPath) return;
    await window.llamadDesktop.openPath(targetPath);
  };

  // --- MCP handlers ---
  const openNewMcpForm = (mode: McpAddMode = 'form') => {
    setEditingMcpId(null);
    setMcpName('');
    setMcpType('stdio');
    setMcpCommand('npx');
    setMcpArgs('');
    setMcpEnvText('');
    setMcpUrl('http://127.0.0.1:8787/mcp');
    setMcpHeadersText('');
    setMcpAddMode(mode);
    setMcpFormOpen(true);
  };

  const openEditMcpForm = (srv: McpServerConfig) => {
    setEditingMcpId(srv.id);
    setMcpName(srv.name);
    setMcpType(srv.type);
    setMcpCommand(srv.command || 'npx');
    setMcpArgs(formatArgsString(srv.args));
    setMcpEnvText(formatKeyValueLines(srv.env, '='));
    setMcpUrl(srv.url || 'http://127.0.0.1:8787/mcp');
    setMcpHeadersText(formatKeyValueLines(srv.headers, ':'));
    setMcpAddMode('form');
    setMcpFormOpen(true);
  };

  const closeMcpForm = () => {
    setMcpFormOpen(false);
    setEditingMcpId(null);
  };

  const handleSaveMcp = async (e: React.FormEvent, connectImmediately: boolean) => {
    e.preventDefault();
    setLocalErrorBanner(null);
    const cleanName = mcpName.trim();
    if (!cleanName) return;

    const id = editingMcpId || slugifyId(cleanName, 'mcp');
    const envObj = parseKeyValueLines(mcpEnvText, '=');
    const headersObj = parseKeyValueLines(mcpHeadersText, ':');

    const entry: McpServerConfig =
      mcpType === 'stdio'
        ? {
            id,
            name: cleanName,
            type: 'stdio',
            enabled: true,
            command: mcpCommand.trim(),
            args: parseArgsString(mcpArgs.trim()),
            ...(Object.keys(envObj).length > 0 ? { env: envObj } : {}),
          }
        : {
            id,
            name: cleanName,
            type: 'http',
            enabled: true,
            url: mcpUrl.trim(),
            ...(Object.keys(headersObj).length > 0 ? { headers: headersObj } : {}),
          };

    setSavingMcp(true);
    try {
      await onUpdateHarnessConfig({
        mcpServers: {
          ...harnessConfig.mcpServers,
          [id]: entry,
        },
      });
      closeMcpForm();
      if (connectImmediately) {
        setMcpBusyId(id);
        try {
          await onConnectMcp(id);
        } finally {
          setMcpBusyId(null);
        }
      } else {
        onToast?.(`Saved "${cleanName}"`);
      }
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to save MCP server.');
    } finally {
      setSavingMcp(false);
    }
  };

  const handleImportMcpJson = async (connectImmediately: boolean) => {
    setLocalErrorBanner(null);
    if (jsonPreview.error || jsonPreview.entries.length === 0) return;
    setSavingMcp(true);
    try {
      const merged: Record<string, McpServerConfig> = { ...harnessConfig.mcpServers };
      for (const entry of jsonPreview.entries) {
        merged[entry.id] = entry;
      }
      await onUpdateHarnessConfig({ mcpServers: merged });
      closeMcpForm();

      if (connectImmediately) {
        for (const entry of jsonPreview.entries) {
          setMcpBusyId(entry.id);
          try {
            await onConnectMcp(entry.id);
          } finally {
            setMcpBusyId(null);
          }
        }
      } else {
        onToast?.(`Imported ${jsonPreview.entries.length} MCP server(s)`);
      }
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to import JSON.');
    } finally {
      setSavingMcp(false);
    }
  };

  const handleToggleMcpConnect = async (srv: McpServerConfig, isConnected: boolean) => {
    setLocalErrorBanner(null);
    setMcpBusyId(srv.id);
    try {
      if (isConnected) {
        await onDisconnectMcp(srv.id);
      } else {
        if (!srv.enabled) {
          await onUpdateHarnessConfig({
            mcpServers: {
              ...harnessConfig.mcpServers,
              [srv.id]: { ...srv, enabled: true },
            },
          });
        }
        await onConnectMcp(srv.id);
      }
    } finally {
      setMcpBusyId(null);
    }
  };

  const handleDeleteMcp = async (srv: McpServerConfig) => {
    setMcpBusyId(srv.id);
    try {
      await onDisconnectMcp(srv.id);
      const next = { ...harnessConfig.mcpServers };
      delete next[srv.id];
      await onUpdateHarnessConfig({ mcpServers: next });
      onToast?.(`Removed "${srv.name}"`);
    } finally {
      setMcpBusyId(null);
    }
  };

  // --- Custom Tool handlers ---
  const handleSaveCustomTool = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalErrorBanner(null);
    if (!toolName.trim() || !toolCode.trim()) return;
    setSavingTool(true);
    try {
      await onCreateCustomTool({
        name: toolName.trim(),
        description: toolDesc.trim(),
        language: toolLang,
        code: toolCode,
      });
      setToolFormOpen(false);
      setToolName('');
      setToolDesc('');
      setToolCode('');
      onToast?.('Saved tool script');
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to create tool.');
    } finally {
      setSavingTool(false);
    }
  };

  const handleDeleteCustomTool = async (tool: CustomToolDefinition) => {
    setLocalErrorBanner(null);
    try {
      await onDeleteCustomTool(tool.filePath);
      onToast?.(`Removed ${tool.filePath}`);
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to remove tool.');
    }
  };

  // --- Slash Plugin handlers ---
  const openNewPluginForm = () => {
    setEditingPluginId(null);
    setPluginName('');
    setPluginDesc('');
    setPluginTemplate('');
    setPluginFormOpen(true);
  };

  const openEditPluginForm = (cmd: CustomSlashCommand) => {
    setEditingPluginId(cmd.id);
    setPluginName(cmd.name);
    setPluginDesc(cmd.description);
    setPluginTemplate(cmd.promptTemplate);
    setPluginFormOpen(true);
  };

  const handleSavePlugin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalErrorBanner(null);
    const cleanName = pluginName.trim().replace(/^\/+/, '').replace(/\s+/g, '-');
    const cleanTemplate = pluginTemplate.trim();
    if (!cleanName || !cleanTemplate) return;

    setSavingPlugin(true);
    try {
      const nextItem: CustomSlashCommand = {
        id: editingPluginId || `plugin-${cleanName}`,
        name: cleanName,
        description: pluginDesc.trim() || `Run /${cleanName}`,
        promptTemplate: cleanTemplate,
      };
      const nextList = editingPluginId
        ? harnessConfig.slashCommands.map((c) => (c.id === editingPluginId ? nextItem : c))
        : [...harnessConfig.slashCommands, nextItem];
      await onUpdateHarnessConfig({ slashCommands: nextList });
      setPluginFormOpen(false);
      setEditingPluginId(null);
      setPluginName('');
      setPluginDesc('');
      setPluginTemplate('');
      onToast?.(`Saved /${cleanName}`);
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to save plugin.');
    } finally {
      setSavingPlugin(false);
    }
  };

  const handleDeletePlugin = async (cmd: CustomSlashCommand) => {
    setLocalErrorBanner(null);
    try {
      await onUpdateHarnessConfig({
        slashCommands: harnessConfig.slashCommands.filter((c) => c.id !== cmd.id),
      });
      onToast?.(`Removed /${cmd.name}`);
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to remove plugin.');
    }
  };

  const handleToggleToolEnabled = async (name: string) => {
    setLocalErrorBanner(null);
    const next = new Set(harnessConfig.disabledTools || []);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    try {
      await onUpdateHarnessConfig({ disabledTools: Array.from(next) });
    } catch (err) {
      setLocalErrorBanner(err instanceof Error ? err.message : 'Failed to update tool.');
    }
  };

  const TABS: { id: ToolingTab; label: string; count: string }[] = [
    { id: 'mcp', label: 'MCP Servers', count: `${connectedMcpCount}/${mcpList.length}` },
    { id: 'tools', label: 'Custom Tools', count: `${activeCustomToolCount}/${customTools.length}` },
    { id: 'plugins', label: 'Slash Plugins', count: String(harnessConfig.slashCommands.length) },
    { id: 'builtin', label: 'Built-in Tools', count: `${activeBuiltinCount}/${BUILTIN_TOOL_CATALOG.length}` },
  ];

  const desktopCanOpen = Boolean(window.llamadDesktop?.openPath);

  return (
    <div className="space-y-5">
      {/* Main Config Pointer (like opencode.jsonc) */}
      {extPaths?.configFile && (
        <div className="rounded-sm border border-border-subtle bg-surface px-4 py-2.5">
          <PathLine
            label="Main config:"
            value={extPaths.configFile}
            copied={copiedKey === 'config'}
            onCopy={() => void handleCopy('config', extPaths.configFile)}
            onOpen={desktopCanOpen ? () => void handleOpenPath(extPaths.configFile) : undefined}
            extraAction={
              <button
                type="button"
                disabled={rescanning}
                onClick={() => void handleRescan()}
                className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-1 text-[11px] text-ink-secondary hover:border-accent hover:text-ink transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${rescanning ? 'animate-spin' : ''}`} />
                Reload
              </button>
            }
          />
        </div>
      )}

      {/* Tab Strip + Single Contextual Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border-subtle">
        <div className="flex items-center gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 text-xs transition-colors border-b-2 -mb-px whitespace-nowrap shrink-0 flex items-center gap-2 ${
                  active
                    ? 'border-accent text-ink font-semibold'
                    : 'border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 pb-2 sm:pb-1.5 shrink-0">
          {activeTab === 'mcp' && !mcpFormOpen && (
            <>
              <button
                type="button"
                onClick={() => openNewMcpForm('json')}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border-subtle bg-surface px-2.5 py-1 text-xs text-ink-secondary hover:border-accent hover:text-ink transition-colors whitespace-nowrap"
              >
                <FileJson className="h-3.5 w-3.5" />
                Paste JSON
              </button>
              <button
                type="button"
                onClick={() => openNewMcpForm('form')}
                className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add MCP
              </button>
            </>
          )}

          {activeTab === 'tools' && !toolFormOpen && (
            <button
              type="button"
              onClick={() => setToolFormOpen(true)}
              className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              New Tool
            </button>
          )}

          {activeTab === 'plugins' && !pluginFormOpen && (
            <button
              type="button"
              onClick={openNewPluginForm}
              className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              New Plugin
            </button>
          )}

          {activeTab === 'builtin' && (
            <button
              type="button"
              onClick={() => onOpenSettingsTab('policies')}
              className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Permissions
              <ArrowUpRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Error Banner */}
      {localErrorBanner && (
        <div className="rounded-sm border border-status-err/50 bg-status-err/10 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-status-err">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {localErrorBanner}
          </span>
          <button type="button" onClick={() => setLocalErrorBanner(null)} aria-label="Dismiss error">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 1: MCP SERVERS                                                  */}
      {/* =================================================================== */}
      {activeTab === 'mcp' && (
        <div className="space-y-4">
          <PathLine
            label="MCP directory:"
            value={extPaths?.mcpsDir}
            copied={copiedKey === 'mcps'}
            onCopy={() => void handleCopy('mcps', extPaths?.mcpsDir)}
            onOpen={desktopCanOpen ? () => void handleOpenPath(extPaths?.mcpsDir) : undefined}
          />

          {mcpFormOpen && (
            <section className="rounded-sm border border-border-strong bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold text-ink">
                    {editingMcpId ? `Edit ${mcpName}` : 'Add MCP Server'}
                  </span>
                  {!editingMcpId && (
                    <div className="inline-flex rounded-sm border border-border-subtle bg-canvas p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setMcpAddMode('form')}
                        className={`px-2 py-0.5 rounded-sm ${
                          mcpAddMode === 'form' ? 'bg-elevated text-ink font-medium' : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        Form
                      </button>
                      <button
                        type="button"
                        onClick={() => setMcpAddMode('json')}
                        className={`px-2 py-0.5 rounded-sm ${
                          mcpAddMode === 'json' ? 'bg-elevated text-ink font-medium' : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        JSON
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={closeMcpForm}
                  className="p-1 text-ink-muted hover:text-ink"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {mcpAddMode === 'json' && !editingMcpId ? (
                <div className="space-y-2.5">
                  <textarea
                    rows={8}
                    value={mcpJsonDraft}
                    onChange={(e) => setMcpJsonDraft(e.target.value)}
                    spellCheck={false}
                    className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none resize-y"
                  />
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono text-[11px]">
                      {jsonPreview.error ? (
                        <span className="text-status-err">{jsonPreview.error}</span>
                      ) : (
                        <span className="text-ink-muted">
                          {jsonPreview.entries.length} server(s) detected
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={savingMcp || Boolean(jsonPreview.error) || jsonPreview.entries.length === 0}
                        onClick={() => void handleImportMcpJson(false)}
                        className="rounded-sm border border-border-strong bg-canvas px-3 py-1 text-xs text-ink-secondary hover:text-ink disabled:opacity-40"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        disabled={savingMcp || Boolean(jsonPreview.error) || jsonPreview.entries.length === 0}
                        onClick={() => void handleImportMcpJson(true)}
                        className="kinetic-btn bg-accent px-3.5 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                      >
                        Save &amp; Connect
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <form onSubmit={(e) => void handleSaveMcp(e, true)} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-4">
                      <label className="block text-[11px] text-ink-muted mb-1">Name</label>
                      <input
                        type="text"
                        value={mcpName}
                        onChange={(e) => setMcpName(e.target.value)}
                        placeholder="filesystem"
                        className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-ink-muted mb-1">Type</label>
                      <select
                        value={mcpType}
                        onChange={(e) => setMcpType(e.target.value as 'stdio' | 'http')}
                        className="w-full rounded-sm border border-border-strong bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                      >
                        <option value="stdio">stdio</option>
                        <option value="http">http</option>
                      </select>
                    </div>
                    {mcpType === 'stdio' ? (
                      <div className="sm:col-span-6">
                        <label className="block text-[11px] text-ink-muted mb-1">Command</label>
                        <input
                          type="text"
                          value={mcpCommand}
                          onChange={(e) => setMcpCommand(e.target.value)}
                          placeholder="npx / uvx / python3 / node"
                          className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </div>
                    ) : (
                      <div className="sm:col-span-6">
                        <label className="block text-[11px] text-ink-muted mb-1">URL</label>
                        <input
                          type="url"
                          value={mcpUrl}
                          onChange={(e) => setMcpUrl(e.target.value)}
                          placeholder="http://127.0.0.1:8787/mcp"
                          className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </div>
                    )}
                  </div>

                  {mcpType === 'stdio' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                      <div className="sm:col-span-7">
                        <label className="block text-[11px] text-ink-muted mb-1">Arguments</label>
                        <input
                          type="text"
                          value={mcpArgs}
                          onChange={(e) => setMcpArgs(e.target.value)}
                          placeholder="-y @modelcontextprotocol/server-filesystem ."
                          className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] text-ink-muted mb-1">Env (KEY=VALUE)</label>
                        <textarea
                          rows={1}
                          value={mcpEnvText}
                          onChange={(e) => setMcpEnvText(e.target.value)}
                          placeholder="TOKEN=..."
                          className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none resize-y"
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-1">Headers (Key: Value)</label>
                      <textarea
                        rows={1}
                        value={mcpHeadersText}
                        onChange={(e) => setMcpHeadersText(e.target.value)}
                        placeholder="Authorization: Bearer ..."
                        className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none resize-y"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={savingMcp || !mcpName.trim()}
                      onClick={(e) => void handleSaveMcp(e, false)}
                      className="rounded-sm border border-border-strong bg-canvas px-3 py-1 text-xs text-ink-secondary hover:text-ink disabled:opacity-40"
                    >
                      Save
                    </button>
                    <button
                      type="submit"
                      disabled={savingMcp || !mcpName.trim()}
                      className="kinetic-btn bg-accent px-3.5 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                    >
                      Save &amp; Connect
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}

          {mcpList.length === 0 ? (
            <div className="rounded-sm border border-border-subtle bg-surface px-4 py-8 text-center text-xs text-ink-muted">
              No MCP servers configured.
            </div>
          ) : (
            <div className="space-y-2">
              {mcpList.map((srv) => {
                const rt = runtimeMap.get(srv.id);
                const isConnected = rt?.status === 'connected';
                const isError = rt?.status === 'error';
                const isBusy = mcpBusyId === srv.id;
                const expanded = Boolean(expandedServerIds[srv.id]) || isError;

                return (
                  <div
                    key={srv.id}
                    className={`rounded-sm border overflow-hidden transition-colors hover:border-accent ${
                      isError
                        ? 'border-status-err/55 bg-surface'
                        : 'border-border-subtle bg-surface'
                    }`}
                  >
                    <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedServerIds((prev) => ({ ...prev, [srv.id]: !expanded }))
                          }
                          className="mt-0.5 text-ink-muted hover:text-ink shrink-0"
                          aria-label="Toggle server details"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span className="font-semibold text-ink">{srv.name}</span>
                            <span aria-hidden="true" className="text-border-strong">·</span>
                            {isConnected ? (
                              <span className="inline-flex items-center gap-1 font-medium text-status-ok">
                                <CheckCircle2 className="h-3 w-3" />
                                Connected ({rt?.tools.length || 0})
                              </span>
                            ) : isError ? (
                              <span className="inline-flex items-center gap-1 font-medium text-status-err">
                                <AlertTriangle className="h-3 w-3" />
                                Error
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-ink-muted">
                                <CircleOff className="h-3 w-3" />
                                Inactive
                              </span>
                            )}
                            <span aria-hidden="true" className="text-border-strong">·</span>
                            <span className="font-mono text-[11px] text-ink-muted">{srv.type}</span>
                            {rt?.lastCheckedAt && (
                              <>
                                <span aria-hidden="true" className="text-border-strong">·</span>
                                <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                                  {formatTimestamp(rt.lastCheckedAt)}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-ink-muted truncate">
                            {srv.type === 'stdio'
                              ? `${srv.command || ''} ${formatArgsString(srv.args)}`
                              : srv.url || ''}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {srv.type === 'http' && srv.oauth !== false && (
                          oauthState?.mcpAuth[srv.id]?.connected || rt?.oauthConnected ? (
                            <button
                              type="button"
                              disabled={oauthBusyId === srv.id}
                              onClick={async () => {
                                setOauthBusyId(srv.id);
                                try {
                                  await fetch(`/api/oauth/mcp/${encodeURIComponent(srv.id)}/logout`, {
                                    method: 'POST',
                                    credentials: 'include',
                                  });
                                  if (onRefreshOAuth) await onRefreshOAuth();
                                  onToast?.(`Signed out of ${srv.name}.`);
                                } finally {
                                  setOauthBusyId(null);
                                }
                              }}
                              title="Signed in via OAuth — click to sign out"
                              className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-canvas px-2 py-1 text-xs text-status-ok hover:border-status-err hover:text-status-err transition-colors whitespace-nowrap"
                            >
                              <LogOut className="h-3 w-3" />
                              Sign out
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={oauthBusyId === srv.id}
                              onClick={async () => {
                                setOauthBusyId(srv.id);
                                setLocalErrorBanner(null);
                                try {
                                  const res = await launchOAuthFlow(
                                    `/api/oauth/mcp/${encodeURIComponent(srv.id)}/start`,
                                    onRefreshOAuth
                                  );
                                  if (!res.ok) {
                                    setLocalErrorBanner(res.error || `OAuth sign-in failed for ${srv.name}.`);
                                  } else if (window.llamadDesktop?.isDesktop) {
                                    onToast?.(`Opened ${srv.name} OAuth sign-in in your browser.`);
                                  } else if (!res.cancelled) {
                                    onToast?.(`Signed in to ${srv.name}.`);
                                  }
                                } catch (err) {
                                  setLocalErrorBanner(
                                    err instanceof Error ? err.message : 'OAuth sign-in failed.'
                                  );
                                } finally {
                                  setOauthBusyId(null);
                                }
                              }}
                              title="Authenticate with OAuth 2.1 (PKCE + Dynamic Client Registration)"
                              className={`inline-flex items-center gap-1 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-45 ${
                                rt?.authRequired
                                  ? 'bg-accent text-accent-ink hover:bg-accent-hover'
                                  : 'border border-border-subtle bg-canvas text-ink-secondary hover:border-accent hover:text-ink'
                              }`}
                            >
                              {oauthBusyId === srv.id ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <LogIn className="h-3 w-3" />
                              )}
                              Sign in
                            </button>
                          )
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleMcpConnect(srv, isConnected)}
                          className={`inline-flex items-center gap-1 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-45 ${
                            isConnected
                              ? 'border border-border-strong bg-canvas text-ink-secondary hover:text-status-warn'
                              : isError
                                ? 'bg-status-err text-white'
                                : 'bg-accent text-accent-ink hover:bg-accent-hover'
                          }`}
                        >
                          {isBusy ? (
                            <RefreshCw className="h-3 w-3 animate-spin" />
                          ) : isConnected ? (
                            <PowerOff className="h-3 w-3" />
                          ) : (
                            <Power className="h-3 w-3" />
                          )}
                          {isBusy ? 'Connecting' : isConnected ? 'Disconnect' : isError ? 'Retry' : 'Connect'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditMcpForm(srv)}
                          className="p-1.5 rounded-sm text-ink-muted hover:text-ink hover:bg-elevated"
                          title="Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteMcp(srv)}
                          className="p-1.5 rounded-sm text-ink-muted hover:text-status-err hover:bg-elevated"
                          title="Remove"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {isError && rt && (
                      <div className="border-t border-status-err/30 bg-status-err/5 px-4 py-3 space-y-2 text-xs">
                        <pre className="font-mono text-[11px] text-status-err bg-code-bg rounded-sm px-3 py-2 whitespace-pre-wrap break-words">
                          {rt.error || 'Connection error'}
                          {rt.exitCode !== undefined && rt.exitCode !== null ? ` (exit ${rt.exitCode})` : ''}
                        </pre>
                        {rt.hint && <p className="text-ink-secondary">{rt.hint}</p>}
                        {rt.stderr && rt.stderr.length > 0 && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1 text-[11px] text-ink-muted">
                              <Terminal className="h-3 w-3" />
                              stderr
                            </div>
                            <pre className="font-mono text-[11px] text-ink-muted bg-code-bg rounded-sm px-3 py-2 max-h-32 overflow-y-auto whitespace-pre-wrap break-words">
                              {rt.stderr.join('\n')}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}

                    {isConnected && expanded && rt && (
                      <div className="border-t border-border-subtle bg-canvas/50 px-4 py-2.5">
                        {rt.tools.length === 0 ? (
                          <span className="text-xs text-ink-muted">0 tools exposed.</span>
                        ) : (
                          <div className="divide-y divide-border-subtle/70">
                            {rt.tools.map((tool) => (
                              <div
                                key={tool.namespacedName}
                                className="py-1.5 first:pt-0 last:pb-0 flex items-baseline justify-between gap-3 text-xs"
                              >
                                <span className="font-mono font-medium text-ink shrink-0">
                                  /{srv.id}:{tool.name}
                                </span>
                                <span className="text-ink-muted truncate">{tool.description}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: CUSTOM TOOLS                                                 */}
      {/* =================================================================== */}
      {activeTab === 'tools' && (
        <div className="space-y-4">
          <PathLine
            label="Tools directory:"
            value={extPaths?.toolsDir}
            copied={copiedKey === 'tools'}
            onCopy={() => void handleCopy('tools', extPaths?.toolsDir)}
            onOpen={desktopCanOpen ? () => void handleOpenPath(extPaths?.toolsDir) : undefined}
          />

          {toolFormOpen && (
            <section className="rounded-sm border border-border-strong bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">New Tool Script</span>
                <button
                  type="button"
                  onClick={() => setToolFormOpen(false)}
                  className="p-1 text-ink-muted hover:text-ink"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={(e) => void handleSaveCustomTool(e)} className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] text-ink-muted mb-1">Name</label>
                    <input
                      type="text"
                      value={toolName}
                      onChange={(e) => setToolName(e.target.value)}
                      placeholder="my_tool"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-ink-muted mb-1">Type</label>
                    <select
                      value={toolLang}
                      onChange={(e) => setToolLang(e.target.value as 'sh' | 'py' | 'js')}
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                    >
                      <option value="sh">.sh</option>
                      <option value="py">.py</option>
                      <option value="js">.js</option>
                    </select>
                  </div>
                  <div className="sm:col-span-6">
                    <label className="block text-[11px] text-ink-muted mb-1">Description</label>
                    <input
                      type="text"
                      value={toolDesc}
                      onChange={(e) => setToolDesc(e.target.value)}
                      placeholder="Short description"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <textarea
                  rows={6}
                  value={toolCode}
                  onChange={(e) => setToolCode(e.target.value)}
                  spellCheck={false}
                  placeholder="Script body..."
                  className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none resize-y"
                />

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setToolFormOpen(false)}
                    className="rounded-sm border border-border-strong bg-canvas px-3 py-1 text-xs text-ink-secondary hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingTool || !toolName.trim() || !toolCode.trim()}
                    className="kinetic-btn bg-accent px-3.5 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                  >
                    Save
                  </button>
                </div>
              </form>
            </section>
          )}

          {customTools.length === 0 ? (
            <div className="rounded-sm border border-border-subtle bg-surface px-4 py-8 text-center text-xs text-ink-muted">
              No custom tools found.
            </div>
          ) : (
            <div className="rounded-sm border border-border-subtle bg-surface divide-y divide-border-subtle">
              {customTools.map((tool) => {
                const isActive = !disabledSet.has(tool.name);
                return (
                  <div
                    key={tool.id}
                    className={`px-4 py-3 flex items-center justify-between gap-4 ${
                      isActive ? '' : 'opacity-55 bg-canvas/30'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 text-xs">
                        <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-accent' : 'text-ink-muted'}`} />
                        <span className={`font-mono font-semibold ${isActive ? 'text-ink' : 'text-ink-muted line-through'}`}>
                          /{tool.name}
                        </span>
                        <span aria-hidden="true" className="text-border-strong">·</span>
                        <span className="font-mono text-[11px] text-ink-muted">{tool.filePath}</span>
                        <span aria-hidden="true" className="text-border-strong">·</span>
                        <span className="font-mono text-[11px] text-ink-muted">{tool.runtime}</span>
                      </div>
                      <p className="text-xs text-ink-muted pl-5.5">{tool.description}</p>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isActive}
                        aria-label={`Toggle ${tool.name}`}
                        onClick={() => void handleToggleToolEnabled(tool.name)}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                          isActive ? 'bg-accent' : 'bg-elevated border border-border-strong'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                            isActive ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCustomTool(tool)}
                        className="p-1.5 rounded-sm text-ink-muted hover:text-status-err hover:bg-elevated"
                        title="Delete"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: SLASH PLUGINS                                                */}
      {/* =================================================================== */}
      {activeTab === 'plugins' && (
        <div className="space-y-4">
          <PathLine
            label="Plugins directory:"
            value={extPaths?.pluginsDir}
            copied={copiedKey === 'plugins'}
            onCopy={() => void handleCopy('plugins', extPaths?.pluginsDir)}
            onOpen={desktopCanOpen ? () => void handleOpenPath(extPaths?.pluginsDir) : undefined}
          />

          {pluginFormOpen && (
            <section className="rounded-sm border border-border-strong bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">
                  {editingPluginId ? `Edit /${pluginName}` : 'New Slash Plugin'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPluginFormOpen(false);
                    setEditingPluginId(null);
                  }}
                  className="p-1 text-ink-muted hover:text-ink"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={(e) => void handleSavePlugin(e)} className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] text-ink-muted mb-1">Command</label>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-accent">
                        /
                      </span>
                      <input
                        type="text"
                        value={pluginName}
                        onChange={(e) => setPluginName(e.target.value)}
                        placeholder="review"
                        className="w-full rounded-sm border border-border-strong bg-canvas pl-6 pr-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="sm:col-span-8">
                    <label className="block text-[11px] text-ink-muted mb-1">Description</label>
                    <input
                      type="text"
                      value={pluginDesc}
                      onChange={(e) => setPluginDesc(e.target.value)}
                      placeholder="Short description"
                      className="w-full rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <textarea
                  rows={4}
                  value={pluginTemplate}
                  onChange={(e) => setPluginTemplate(e.target.value)}
                  placeholder="Prompt template..."
                  className="w-full rounded-sm border border-border-strong bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none resize-y"
                />

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPluginFormOpen(false);
                      setEditingPluginId(null);
                    }}
                    className="rounded-sm border border-border-strong bg-canvas px-3 py-1 text-xs text-ink-secondary hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingPlugin || !pluginName.trim() || !pluginTemplate.trim()}
                    className="kinetic-btn bg-accent px-3.5 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
                  >
                    Save
                  </button>
                </div>
              </form>
            </section>
          )}

          {harnessConfig.slashCommands.length === 0 ? (
            <div className="rounded-sm border border-border-subtle bg-surface px-4 py-8 text-center text-xs text-ink-muted">
              No slash plugins configured.
            </div>
          ) : (
            <div className="rounded-sm border border-border-subtle bg-surface divide-y divide-border-subtle">
              {harnessConfig.slashCommands.map((cmd) => (
                <div
                  key={cmd.id}
                  className="px-4 py-3 flex items-start justify-between gap-4 hover:bg-elevated/40 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 text-xs">
                      <Slash className="h-3.5 w-3.5 text-accent shrink-0" />
                      <span className="font-mono font-semibold text-ink">/{cmd.name}</span>
                      <span aria-hidden="true" className="text-border-strong">·</span>
                      <span className="text-ink-secondary">{cmd.description}</span>
                    </div>
                    <p className="text-xs text-ink-muted font-mono line-clamp-1 pl-5.5">
                      {cmd.promptTemplate}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditPluginForm(cmd)}
                      className="p-1.5 rounded-sm text-ink-muted hover:text-ink hover:bg-elevated"
                      title="Edit"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeletePlugin(cmd)}
                      className="p-1.5 rounded-sm text-ink-muted hover:text-status-err hover:bg-elevated"
                      title="Remove"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: BUILT-IN TOOLS                                               */}
      {/* =================================================================== */}
      {activeTab === 'builtin' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
              <input
                type="text"
                value={builtinSearch}
                onChange={(e) => setBuiltinSearch(e.target.value)}
                placeholder="Filter built-in tools..."
                className="w-full rounded-sm border border-border-subtle bg-surface pl-8 pr-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-3">
            {groupedBuiltins.map(([category, items]) => (
              <div
                key={category}
                className="rounded-sm border border-border-subtle bg-surface overflow-hidden"
              >
                <div className="px-4 py-2 border-b border-border-subtle bg-canvas/40 flex items-center justify-between text-[11px] font-medium text-ink-muted">
                  <span>{category}</span>
                  <span className="font-mono tabular-nums">{items.length}</span>
                </div>

                <div className="divide-y divide-border-subtle">
                  {items.map((tool) => {
                    const isActive = !disabledSet.has(tool.name);
                    const blockNote = actionBlockNote(tool.permissionAction);

                    return (
                      <div
                        key={tool.name}
                        className={`px-4 py-2.5 flex items-center justify-between gap-4 ${
                          isActive ? '' : 'opacity-55 bg-canvas/30'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 text-xs">
                            <Wrench className={`h-3 w-3 shrink-0 ${isActive ? 'text-accent' : 'text-ink-muted'}`} />
                            <span className={`font-mono font-medium ${isActive ? 'text-ink' : 'text-ink-muted line-through'}`}>
                              /{tool.name}
                            </span>
                            <span aria-hidden="true" className="text-border-strong">·</span>
                            <span className="font-mono text-[11px] text-ink-muted">
                              {tool.modes.join(' + ')}
                            </span>
                          </div>
                          <p className="text-xs text-ink-muted">{tool.description}</p>
                          {isActive && blockNote && (
                            <div className="text-[11px] text-status-warn flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{blockNote}</span>
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={isActive}
                          aria-label={`Toggle ${tool.name}`}
                          onClick={() => void handleToggleToolEnabled(tool.name)}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                            isActive ? 'bg-accent' : 'bg-elevated border border-border-strong'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                              isActive ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
