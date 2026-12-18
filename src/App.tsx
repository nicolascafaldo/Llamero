import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import type {
  BackendBuildState,
  ComputeBackendId,
  DaemonConfig,
  DaemonLogEntry,
  HostTelemetrySnapshot,
  LocalGgufFile,
  ModelEntry,
  PullJob,
  PullMethod,
  RuntimeStatus,
} from '../shared/types';
import type {
  AgentMode,
  AgentSession,
  ArtifactType,
  HarnessConfig,
  McpServerRuntime,
  PendingApproval,
  PendingQuestion,
  QuestionAnswerPayload,
} from '../shared/harnessTypes';
import type { OAuthStateSnapshot } from '../shared/oauthTypes';
import type { NetworkStateSnapshot } from '../shared/networkTypes';
import { HomeView, type HomeDestination } from './components/HomeView';
import { ModelConfigView } from './components/ModelConfigView';
import type { LocalScanResult } from './components/RegistryView';
import { HuggingFaceView } from './components/HuggingFaceView';
import { ToolingView } from './components/ToolingView';
import { SettingsView, type SettingsTabId } from './components/SettingsView';
import { LogsView } from './components/LogsView';
import { ModelEditorDrawer } from './components/ModelEditorDrawer';
import { WorkspaceView } from './components/workspace/WorkspaceView';
import { KineticSlashes, LlameroIcon } from './components/LlameroMark';
import { applyTheme, loadSavedTheme, type ThemeId } from './themes/theme';

type AppSection = 'home' | 'workspace' | 'models' | 'huggingface' | 'tooling' | 'settings' | 'logs';

interface ToastMessage {
  id: number;
  kind: 'info' | 'error';
  text: string;
}

const SECTION_TITLES: Record<Exclude<AppSection, 'home' | 'workspace'>, string> = {
  models: 'Model Config',
  huggingface: 'Hugging Face',
  tooling: 'Tooling',
  settings: 'Settings',
  logs: 'Logs',
};

interface AppProps {
  onOpenPublicSite?: () => void;
}

export default function App({ onOpenPublicSite }: AppProps = {}) {
  const [section, setSection] = useState<AppSection>('home');
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('appearance');
  const [themeId, setThemeId] = useState<ThemeId>(() => loadSavedTheme());

  const [config, setConfig] = useState<DaemonConfig | null>(null);
  const [rawYaml, setRawYaml] = useState('');
  const [status, setStatus] = useState<RuntimeStatus | null>(null);
  const [telemetry, setTelemetry] = useState<HostTelemetrySnapshot | null>(null);
  const [localScan, setLocalScan] = useState<LocalScanResult | null>(null);
  const [logs, setLogs] = useState<DaemonLogEntry[]>([]);
  const [pulls, setPulls] = useState<PullJob[]>([]);

  // Harness / IDE state
  const [harnessConfig, setHarnessConfig] = useState<HarnessConfig | null>(null);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [mcpRuntimes, setMcpRuntimes] = useState<McpServerRuntime[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [pendingQuestions, setPendingQuestions] = useState<PendingQuestion[]>([]);
  const [oauthState, setOauthState] = useState<OAuthStateSnapshot | null>(null);
  const [backendBuild, setBackendBuild] = useState<BackendBuildState | null>(null);
  const [networkState, setNetworkState] = useState<NetworkStateSnapshot | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<ModelEntry | null>(null);
  const [drawerMode, setDrawerMode] = useState<'create' | 'edit' | 'duplicate' | 'register-local'>('create');

  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    applyTheme(themeId);
  }, [themeId]);

  const handleSelectTheme = useCallback((next: ThemeId) => {
    setThemeId(next);
    applyTheme(next);
  }, []);

  const pushToast = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const refreshLocalScan = useCallback(async () => {
    try {
      const res = await fetch('/api/local-ggufs');
      if (res.ok) {
        const data = (await res.json()) as LocalScanResult;
        setLocalScan(data);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshOAuthState = useCallback(async () => {
    try {
      const res = await fetch('/api/oauth/state', { credentials: 'include' });
      if (res.ok) {
        setOauthState((await res.json()) as OAuthStateSnapshot);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshBackendState = useCallback(async () => {
    try {
      const res = await fetch('/api/runtime/backend');
      if (res.ok) {
        setBackendBuild((await res.json()) as BackendBuildState);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshNetworkState = useCallback(async () => {
    try {
      const res = await fetch('/api/network/state');
      if (res.ok) {
        setNetworkState((await res.json()) as NetworkStateSnapshot);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchInitialState = async () => {
    try {
      const [daemonRes, harnessRes, backendRes, networkRes] = await Promise.all([
        fetch('/api/state'),
        fetch('/api/harness/state'),
        fetch('/api/runtime/backend').catch(() => null),
        fetch('/api/network/state').catch(() => null),
      ]);
      if (!daemonRes.ok) throw new Error(`HTTP ${daemonRes.status}`);
      const data = await daemonRes.json();
      setConfig(data.config);
      setRawYaml(data.rawYaml);
      setStatus(data.status);
      setTelemetry(data.telemetry || null);
      setLocalScan(data.localScan || null);
      setLogs(data.logs || []);
      setPulls(data.pulls || []);

      if (harnessRes.ok) {
        const hData = await harnessRes.json();
        setHarnessConfig(hData.config || null);
        setSessions(hData.sessions || []);
        setMcpRuntimes(hData.mcpRuntimes || []);
        setPendingApprovals(hData.pendingApprovals || []);
        setPendingQuestions(hData.pendingQuestions || []);
        if (hData.oauth) setOauthState(hData.oauth);
      }

      if (backendRes && backendRes.ok) {
        setBackendBuild((await backendRes.json()) as BackendBuildState);
      }

      if (networkRes && networkRes.ok) {
        setNetworkState((await networkRes.json()) as NetworkStateSnapshot);
      }

      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to connect to Llamad daemon.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchInitialState();

    const es = new EventSource('/api/events');
    es.addEventListener('status', (evt) => {
      try {
        setStatus(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('telemetry', (evt) => {
      try {
        setTelemetry(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('log', (evt) => {
      try {
        const entry = JSON.parse((evt as MessageEvent).data) as DaemonLogEntry;
        setLogs((prev) => [...prev.slice(-399), entry]);
      } catch {
        // ignore
      }
    });
    es.addEventListener('logs-cleared', () => {
      setLogs([]);
    });
    es.addEventListener('config', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          config: DaemonConfig;
          rawYaml: string;
        };
        setConfig(payload.config);
        setRawYaml(payload.rawYaml);
        void refreshLocalScan();
      } catch {
        // ignore
      }
    });
    es.addEventListener('pull', (evt) => {
      try {
        const job = JSON.parse((evt as MessageEvent).data) as PullJob;
        setPulls((prev) => {
          const idx = prev.findIndex((j) => j.id === job.id);
          if (idx === -1) return [job, ...prev];
          const copy = [...prev];
          copy[idx] = job;
          return copy;
        });
        if (job.status === 'completed') {
          void refreshLocalScan();
        }
      } catch {
        // ignore
      }
    });

    // Harness live SSE events
    es.addEventListener('session-update', (evt) => {
      try {
        const updated = JSON.parse((evt as MessageEvent).data) as AgentSession;
        setSessions((prev) => {
          const idx = prev.findIndex((s) => s.id === updated.id);
          if (idx === -1) return [updated, ...prev];
          const copy = [...prev];
          copy[idx] = updated;
          return copy.sort((a, b) => b.updatedAt - a.updatedAt);
        });
      } catch {
        // ignore
      }
    });
    es.addEventListener('session-delta', (evt) => {
      try {
        const { sessionId, messageId, delta, reasoningDelta } = JSON.parse(
          (evt as MessageEvent).data
        ) as {
          sessionId: string;
          messageId: string;
          delta?: string;
          reasoningDelta?: string;
        };
        setSessions((prev) =>
          prev.map((s) => {
            if (s.id !== sessionId) return s;
            return {
              ...s,
              messages: s.messages.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      content: delta ? m.content + delta : m.content,
                      ...(reasoningDelta
                        ? { reasoning: (m.reasoning || '') + reasoningDelta }
                        : {}),
                    }
                  : m
              ),
            };
          })
        );
      } catch {
        // ignore
      }
    });
    es.addEventListener('session-deleted', (evt) => {
      try {
        const { id } = JSON.parse((evt as MessageEvent).data) as { id: string };
        setSessions((prev) => prev.filter((s) => s.id !== id));
      } catch {
        // ignore
      }
    });
    es.addEventListener('harness-config', (evt) => {
      try {
        setHarnessConfig(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('approvals-update', (evt) => {
      try {
        setPendingApprovals(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('questions-update', (evt) => {
      try {
        setPendingQuestions(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('mcp-update', (evt) => {
      try {
        setMcpRuntimes(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('oauth-update', (evt) => {
      try {
        setOauthState(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('backend-build', (evt) => {
      try {
        setBackendBuild(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('network-update', (evt) => {
      try {
        setNetworkState(JSON.parse((evt as MessageEvent).data));
      } catch {
        // ignore
      }
    });

    return () => {
      es.close();
    };
  }, [refreshLocalScan]);

  const handleHomeNavigate = (dest: HomeDestination) => {
    if (dest === 'settings') {
      setSettingsTab('appearance');
    }
    if (dest === 'tooling') {
      void handleRescanExtensions(true);
    }
    setSection(dest);
  };

  // Daemon handlers
  const handleLoadModel = async (alias: string) => {
    const res = await fetch('/api/lifecycle/load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias }),
    });
    const data = await res.json();
    if (data.status) setStatus(data.status);
    if (res.ok) {
      pushToast(`Loaded "${alias}"`);
    } else {
      pushToast(data.error || `Failed to load "${alias}"`, 'error');
    }
  };

  const handleUnloadActive = async () => {
    const res = await fetch('/api/lifecycle/unload', { method: 'POST' });
    const data = await res.json();
    if (data.status) setStatus(data.status);
    pushToast('Model unloaded');
  };

  const handleSaveModel = async (
    originalAlias: string | null,
    entry: ModelEntry,
    restartAfterSave = false
  ) => {
    const url = originalAlias
      ? `/api/models/${encodeURIComponent(originalAlias)}`
      : '/api/models';
    const method = originalAlias ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not save model preset.');
    }
    setConfig(data.config);
    setRawYaml(data.rawYaml);
    void refreshLocalScan();

    if (restartAfterSave) {
      pushToast(`Saved "${entry.alias}" — restarting llama-server...`);
      await fetch('/api/lifecycle/unload', { method: 'POST' });
      await handleLoadModel(entry.alias);
    } else {
      pushToast(originalAlias ? `Saved "${entry.alias}"` : `Added "${entry.alias}"`);
    }
  };

  const handleDeleteModel = async (alias: string) => {
    const res = await fetch(`/api/models/${encodeURIComponent(alias)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (res.ok) {
      setConfig(data.config);
      setRawYaml(data.rawYaml);
      void refreshLocalScan();
      pushToast(`Removed "${alias}"`);
    } else {
      pushToast(data.error || 'Delete failed', 'error');
    }
  };

  const handleSaveRawYaml = async (yamlText: string) => {
    const res = await fetch('/api/config/yaml', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ yaml: yamlText }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'YAML validation failed.');
    setConfig(data.config);
    setRawYaml(data.rawYaml);
    void refreshLocalScan();
    pushToast('Saved and reloaded models.yaml');
  };

  const handleUpdateSettings = async (patch: Partial<DaemonConfig>) => {
    const res = await fetch('/api/config/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      pushToast(data.error || 'Failed to update settings.', 'error');
      throw new Error(data.error || 'Failed to update settings.');
    }
    setConfig(data.config);
    setRawYaml(data.rawYaml);
    if (data.status) setStatus(data.status);
    if (patch.modelsDir !== undefined || patch.ggufSecurityScan !== undefined) {
      await refreshLocalScan();
    }
    pushToast(
      patch.ggufSecurityScan !== undefined
        ? patch.ggufSecurityScan
          ? 'GGUF security scanning enabled'
          : 'GGUF security scanning turned off (on-demand only)'
        : 'Settings saved'
    );
  };

  const handleStartPull = async (payload: {
    repoId: string;
    filePath: string;
    quant: string;
    alias: string;
    method: PullMethod;
    sizeBytes: number;
    scanAfterPull?: boolean;
  }) => {
    const res = await fetch('/api/hf/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      pushToast(data.error || 'Failed to start pull.', 'error');
      throw new Error(data.error || 'Failed to start pull.');
    }
    if (data.job) {
      setPulls((prev) => {
        const exists = prev.some((j) => j.id === data.job.id);
        return exists ? prev : [data.job, ...prev];
      });
      pushToast(
        payload.method === 'hf-flag'
          ? `Registered "${data.job.alias}" via -hf`
          : `Started downloading "${data.job.alias}"`
      );
    }
  };

  const handleCancelPull = async (id: string) => {
    await fetch(`/api/hf/pull/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
    pushToast('Cancelled download');
  };

  const handleClearLogs = async () => {
    await fetch('/api/logs', { method: 'DELETE' });
    setLogs([]);
    pushToast('Cleared log buffer');
  };

  const handleRebuildBackend = async (backend: ComputeBackendId, sourceDir?: string) => {
    const res = await fetch('/api/runtime/backend/rebuild', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backend, sourceDir }),
    });
    const data = await res.json();
    if (!res.ok) {
      pushToast(data.error || 'Could not start backend rebuild', 'error');
      return;
    }
    if (data.state) setBackendBuild(data.state);
    pushToast(`Rebuilding llama-server for ${backend.toUpperCase()}...`);
  };

  const handleCancelBackendBuild = async () => {
    const res = await fetch('/api/runtime/backend/cancel', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (data.state) setBackendBuild(data.state);
    pushToast('Cancelled backend build');
  };

  const handleRestartApp = async () => {
    pushToast('Restarting Llamero...');
    if (window.llamadDesktop?.relaunchApp) {
      await window.llamadDesktop.relaunchApp();
      return;
    }
    await fetch('/api/runtime/restart', { method: 'POST' }).catch(() => null);
    const poll = setInterval(async () => {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (res.ok) {
          clearInterval(poll);
          window.location.reload();
        }
      } catch {
        // waiting for restarted server
      }
    }, 600);
  };

  // Harness / IDE handlers
  const handleUpdateHarnessConfig = async (patch: Partial<HarnessConfig>) => {
    const res = await fetch('/api/harness/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      pushToast(data.error || 'Failed to save configuration', 'error');
      throw new Error(data.error || 'Failed to save configuration');
    }
    if (data.config) setHarnessConfig(data.config);
    if (data.mcpRuntimes) setMcpRuntimes(data.mcpRuntimes);
  };

  const handleRescanExtensions = async (silent = false) => {
    try {
      const res = await fetch('/api/extensions/rescan', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        if (!silent) pushToast(data.error || 'Failed to rescan extensions', 'error');
        return;
      }
      if (data.config) setHarnessConfig(data.config);
      if (data.mcpRuntimes) setMcpRuntimes(data.mcpRuntimes);
      if (!silent) {
        const mcps = Object.keys(data.config?.mcpServers || {}).length;
        const tools = (data.config?.customTools || []).length;
        const plugins = (data.config?.slashCommands || []).length;
        pushToast(`Rescanned extensions: ${mcps} MCP, ${tools} tools, ${plugins} skills + plugins`);
      }
    } catch {
      if (!silent) pushToast('Failed to rescan extensions folder', 'error');
    }
  };

  const handleCreateCustomTool = async (payload: {
    name: string;
    description: string;
    language: 'sh' | 'py' | 'js';
    code: string;
  }) => {
    const res = await fetch('/api/extensions/tools', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      pushToast(data.error || 'Failed to create tool script', 'error');
      throw new Error(data.error || 'Failed to create tool script');
    }
    if (data.config) setHarnessConfig(data.config);
    if (data.mcpRuntimes) setMcpRuntimes(data.mcpRuntimes);
  };

  const handleDeleteCustomTool = async (filePath: string) => {
    const res = await fetch(`/api/extensions/tools/${encodeURIComponent(filePath)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (!res.ok) {
      pushToast(data.error || 'Failed to remove tool file', 'error');
      throw new Error(data.error || 'Failed to remove tool file');
    }
    if (data.config) setHarnessConfig(data.config);
    if (data.mcpRuntimes) setMcpRuntimes(data.mcpRuntimes);
  };

  const handleCreateSession = async (opts?: {
    title?: string;
    workspacePath?: string;
    agentId?: string;
    mode?: AgentMode;
    personaId?: string | null;
    modelAlias?: string;
  }): Promise<AgentSession> => {
    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts || {}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create session');
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== data.session.id);
      return [data.session, ...filtered];
    });
    return data.session as AgentSession;
  };

  const handleUpdateSessionMeta = async (
    sessionId: string,
    patch: {
      title?: string;
      agentId?: string;
      mode?: AgentMode;
      personaId?: string | null;
      modelAlias?: string;
    }
  ) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (res.ok && data.session) {
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? data.session : s)));
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
  };

  const handleSendPrompt = async (sessionId: string, content: string, attachments: string[]) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, attachments }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Failed to send prompt', 'error');
    }
  };

  const handleStopSession = async (sessionId: string) => {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST' });
    pushToast('Stopped active agent run');
  };

  const handleCompactSession = async (sessionId: string) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/compact`, {
      method: 'POST',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Compact failed', 'error');
    }
  };

  const handleInitAgentsMd = async (sessionId: string) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/init-agents`, {
      method: 'POST',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Could not create AGENTS.md', 'error');
    }
  };

  const handleAddComment = async (
    sessionId: string,
    payload: { artifactType: ArtifactType | 'diff'; sectionRef: string; selectedText?: string; body: string }
  ) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Could not add comment', 'error');
    }
  };

  const handleToggleComment = async (sessionId: string, commentId: string) => {
    await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/comments/${encodeURIComponent(commentId)}/toggle`,
      { method: 'POST' }
    );
  };

  const handleApprovePlan = async (sessionId: string) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/plan/approve`, {
      method: 'POST',
    });
    if (res.ok) {
      pushToast('Plan approved — starting Build execution');
    } else {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Could not approve plan', 'error');
    }
  };

  const handleRevisePlan = async (sessionId: string) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/plan/revise`, {
      method: 'POST',
    });
    if (res.ok) {
      pushToast('Sent review comments for plan revision');
    } else {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Could not request revision', 'error');
    }
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'once' | 'session' | 'deny'
  ) => {
    await fetch(`/api/approvals/${encodeURIComponent(approvalId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
  };

  const handleResolveQuestion = async (
    questionId: string,
    payload: QuestionAnswerPayload
  ) => {
    const res = await fetch(`/api/questions/${encodeURIComponent(questionId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      pushToast(data.error || 'Could not submit answers', 'error');
    }
  };

  const handleConnectMcp = async (id: string) => {
    const res = await fetch(`/api/mcp/${encodeURIComponent(id)}/connect`, { method: 'POST' });
    const data = await res.json();
    if (data.runtimes) setMcpRuntimes(data.runtimes);
    const rt = data.runtime as McpServerRuntime | undefined;
    if (!res.ok || rt?.status === 'error') {
      pushToast(rt?.error || data.error || `MCP "${id}" connection failed`, 'error');
    } else {
      pushToast(`Connected MCP "${id}" (${rt?.tools.length || 0} tools)`);
    }
  };

  const handleDisconnectMcp = async (id: string) => {
    const res = await fetch(`/api/mcp/${encodeURIComponent(id)}/disconnect`, { method: 'POST' });
    const data = await res.json();
    if (data.runtimes) setMcpRuntimes(data.runtimes);
  };

  const openCreateModal = () => {
    setEditingModel(null);
    setDrawerMode('create');
    setDrawerOpen(true);
  };

  const openEditModal = (model: ModelEntry) => {
    setEditingModel(model);
    setDrawerMode('edit');
    setDrawerOpen(true);
  };

  const openDuplicateModal = (model: ModelEntry) => {
    setEditingModel(model);
    setDrawerMode('duplicate');
    setDrawerOpen(true);
  };

  const openRegisterFromLocalFile = (file: LocalGgufFile) => {
    if (!config) return;
    const prefilled: ModelEntry = {
      alias: file.suggestedAlias,
      description: `Local GGUF weight discovered in ${config.modelsDir}.`,
      source: 'local',
      ggufPath: file.relativePath,
      sizeBytes: file.sizeBytes,
      architecture: `${file.quant} · Local GGUF`,
      capabilities: ['chat', 'tools'],
      keepAliveSec: config.defaultKeepAliveSec,
      wrapper: { type: 'none' },
      llamaArgs: {
        ngl: 99,
        ctxSize: 32768,
        batchSize: 2048,
        ubatchSize: 512,
        parallel: 1,
        threads: null,
        flashAttn: true,
        cacheTypeK: 'q8_0',
        cacheTypeV: 'q8_0',
        jinja: true,
        embeddings: false,
        overrideTensors: [],
        ropeScaling: 'none',
        ropeFreqBase: null,
        ropeFreqScale: null,
        yarnOrigCtx: null,
        draftModelPath: '',
        draftMax: null,
        draftMin: null,
        draftNgl: null,
        extraArgs: [],
      },
    };
    setEditingModel(prefilled);
    setDrawerMode('register-local');
    setDrawerOpen(true);
  };

  const toastPortal = toasts.length > 0 && (
    <div
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto rounded-sm border px-4 py-2.5 text-xs font-medium shadow-md flex items-center gap-2.5 ${
            t.kind === 'error'
              ? 'border-status-err/60 bg-surface text-status-err'
              : 'border-border-strong bg-surface text-ink'
          }`}
        >
          <KineticSlashes size="xs" />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );

  // Loading / Fatal Error State
  if (loading) {
    return (
      <div className="h-screen bg-canvas kinetic-canvas-bg text-ink flex items-center justify-center gap-3 text-xs font-mono text-ink-muted">
        <LlameroIcon className="h-6 w-6 text-accent" />
        <span>Connecting to Llamero...</span>
      </div>
    );
  }

  if (loadError || !config || !status || !harnessConfig) {
    return (
      <div className="min-h-screen bg-canvas text-ink p-8 flex items-center justify-center">
        <div className="max-w-md w-full rounded-sm border border-status-err/50 bg-status-err/10 p-6 text-sm text-status-err">
          {loadError || 'Unable to load Llamero state.'}
        </div>
      </div>
    );
  }

  // 1. HOME PAGE (Launch Screen)
  if (section === 'home') {
    return (
      <>
        <HomeView
          config={config}
          status={status}
          harnessConfig={harnessConfig}
          sessions={sessions}
          mcpRuntimes={mcpRuntimes}
          pendingApprovals={pendingApprovals}
          pulls={pulls}
          logs={logs}
          themeId={themeId}
          onNavigate={handleHomeNavigate}
          onOpenPublicSite={onOpenPublicSite}
        />
        {toastPortal}
      </>
    );
  }

  const connectedRemoteModels = (oauthState?.providers || [])
    .filter((p) => p.connected)
    .flatMap((p) => p.models);

  // 2. WORKSPACE (Full-Viewport Clean OpenCode UI)
  if (section === 'workspace') {
    return (
      <div className="h-screen w-full overflow-hidden bg-canvas text-ink">
        <WorkspaceView
          daemonConfig={config}
          daemonStatus={status}
          harnessConfig={harnessConfig}
          sessions={sessions}
          mcpRuntimes={mcpRuntimes}
          pendingApprovals={pendingApprovals}
          pendingQuestions={pendingQuestions}
          remoteModels={connectedRemoteModels}
          themeId={themeId}
          onSelectTheme={handleSelectTheme}
          onExitWorkspace={() => setSection('home')}
          onLoadModel={handleLoadModel}
          onUnloadActive={handleUnloadActive}
          onUpdateHarnessConfig={handleUpdateHarnessConfig}
          onCreateSession={handleCreateSession}
          onUpdateSessionMeta={handleUpdateSessionMeta}
          onDeleteSession={handleDeleteSession}
          onSendPrompt={handleSendPrompt}
          onStopSession={handleStopSession}
          onCompactSession={handleCompactSession}
          onInitAgentsMd={handleInitAgentsMd}
          onAddComment={handleAddComment}
          onToggleComment={handleToggleComment}
          onApprovePlan={handleApprovePlan}
          onRevisePlan={handleRevisePlan}
          onResolveApproval={handleResolveApproval}
          onResolveQuestion={handleResolveQuestion}
          onConnectMcp={handleConnectMcp}
          onDisconnectMcp={handleDisconnectMcp}
          onToast={pushToast}
        />
        {toastPortal}
      </div>
    );
  }

  // 3. SUB-PAGES (Model Config, Hugging Face, Tooling, Settings, Logs) — Clean 44px Header, Flush-Right Viewport Scrollbar
  const sectionTitle = SECTION_TITLES[section];

  return (
    <div className="h-screen w-full overflow-hidden bg-canvas kinetic-canvas-bg text-ink flex flex-col">
      {/* Kinetic Slash Minimal 44px Sub-Page Header */}
      <header className="z-30 h-11 px-5 sm:px-6 border-b border-border-subtle bg-canvas/90 backdrop-blur-xs flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setSection('home')}
            className="inline-flex items-center gap-1.5 rounded-sm border border-transparent px-2 py-1 text-xs text-ink-muted hover:text-ink hover:bg-surface hover:border-accent transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <LlameroIcon className="h-4 w-4 text-accent" />
            <span className="font-display italic font-bold tracking-[-0.02em] uppercase text-ink">
              Llamero
            </span>
          </button>
          <span aria-hidden="true" className="text-accent/60 font-mono text-xs">/</span>
          <h1 className="kinetic-heading text-sm text-ink truncate flex items-center gap-2">
            <span>{sectionTitle}</span>
            <KineticSlashes size="xs" />
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {section === 'models' && (
            <button
              type="button"
              onClick={openCreateModal}
              className="kinetic-btn inline-flex items-center gap-1.5 bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Model
            </button>
          )}
        </div>
      </header>

      {/* Main Content Canvas — Full-Width Flush-Right Scroll Container */}
      <div className="flex-1 overflow-y-auto w-full">
        <main className="w-full max-w-6xl mx-auto px-5 sm:px-8 py-7">
          {section === 'models' && (
            <ModelConfigView
              config={config}
              status={status}
              telemetry={telemetry}
              localScan={localScan}
              onRescanLocal={refreshLocalScan}
              onUpdateModelsDir={(dir) => handleUpdateSettings({ modelsDir: dir })}
              onToggleGgufScan={(enabled) => handleUpdateSettings({ ggufSecurityScan: enabled })}
              onRegisterLocalFile={openRegisterFromLocalFile}
              onEditModel={openEditModal}
              onDuplicateModel={openDuplicateModal}
              onCreateModel={openCreateModal}
              onDeleteModel={handleDeleteModel}
              onLoadModel={handleLoadModel}
              onUnloadActive={handleUnloadActive}
              onOpenHuggingFace={() => setSection('huggingface')}
            />
          )}

          {section === 'huggingface' && (
            <HuggingFaceView
              config={config}
              pulls={pulls}
              hostInfo={status.hostInfo}
              onStartPull={handleStartPull}
              onCancelPull={handleCancelPull}
              onToggleGgufScan={(enabled) => handleUpdateSettings({ ggufSecurityScan: enabled })}
              onEditModel={openEditModal}
              onLoadModel={handleLoadModel}
              onOpenRegistry={() => setSection('models')}
            />
          )}

          {section === 'tooling' && (
            <ToolingView
              harnessConfig={harnessConfig}
              mcpRuntimes={mcpRuntimes}
              modelAliases={Object.keys(config.models)}
              oauthState={oauthState}
              onRefreshOAuth={refreshOAuthState}
              onUpdateHarnessConfig={handleUpdateHarnessConfig}
              onRescanExtensions={() => handleRescanExtensions(false)}
              onCreateCustomTool={handleCreateCustomTool}
              onDeleteCustomTool={handleDeleteCustomTool}
              onConnectMcp={handleConnectMcp}
              onDisconnectMcp={handleDisconnectMcp}
              onOpenSettingsTab={(tab) => {
                setSettingsTab(tab);
                setSection('settings');
              }}
              onToast={pushToast}
            />
          )}

          {section === 'settings' && (
            <SettingsView
              initialTab={settingsTab}
              themeId={themeId}
              onSelectTheme={handleSelectTheme}
              config={config}
              rawYaml={rawYaml}
              hostInfo={status.hostInfo}
              harnessConfig={harnessConfig}
              oauthState={oauthState}
              backendBuild={backendBuild}
              networkState={networkState}
              onUpdateNetworkState={setNetworkState}
              onRefreshNetwork={refreshNetworkState}
              onRefreshOAuth={refreshOAuthState}
              onRefreshBackend={refreshBackendState}
              onRebuildBackend={handleRebuildBackend}
              onCancelBackendBuild={handleCancelBackendBuild}
              onRestartApp={handleRestartApp}
              onSaveRawYaml={handleSaveRawYaml}
              onUpdateSettings={handleUpdateSettings}
              onUpdateHarnessConfig={handleUpdateHarnessConfig}
              onToast={pushToast}
            />
          )}

          {section === 'logs' && (
            <LogsView logs={logs} onClearLogs={handleClearLogs} />
          )}
        </main>
      </div>

      {/* Model Configuration Slide-Over Drawer */}
      {drawerOpen && (
        <ModelEditorDrawer
          config={config}
          initialModel={editingModel}
          localFiles={localScan?.files || []}
          isCurrentlyRunning={Boolean(
            editingModel &&
              drawerMode === 'edit' &&
              status.activeAlias === editingModel.alias &&
              status.state === 'running'
          )}
          mode={drawerMode}
          onClose={() => setDrawerOpen(false)}
          onSave={handleSaveModel}
        />
      )}

      {toastPortal}
    </div>
  );
}
