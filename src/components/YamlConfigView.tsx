import React, { useEffect, useState } from 'react';
import { Download, Copy, Check, Save } from 'lucide-react';
import type { DaemonConfig, ExecutionMode, HostEnvironmentInfo } from '../../shared/types';
import { downloadTextFile } from '../utils/format';

interface YamlConfigViewProps {
  config: DaemonConfig;
  rawYaml: string;
  hostInfo: HostEnvironmentInfo;
  onSaveRawYaml: (yaml: string) => Promise<void>;
  onUpdateSettings: (patch: Partial<DaemonConfig>) => Promise<void>;
}

type DocTab = 'models-yaml' | 'llama-swap' | 'systemd';

export function YamlConfigView({
  config,
  rawYaml,
  hostInfo,
  onSaveRawYaml,
  onUpdateSettings,
}: YamlConfigViewProps) {
  const [activeTab, setActiveTab] = useState<DocTab>('models-yaml');
  const [editorText, setEditorText] = useState(rawYaml);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [llamaSwapExport, setLlamaSwapExport] = useState('');
  const [systemdExport, setSystemdExport] = useState('');
  const [copied, setCopied] = useState(false);

  // Local settings state
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(config.executionMode);
  const [upstreamPort, setUpstreamPort] = useState(config.upstreamPort);
  const [defaultKeepAliveSec, setDefaultKeepAliveSec] = useState(config.defaultKeepAliveSec);
  const [llamaServerBin, setLlamaServerBin] = useState(config.llamaServerBin);
  const [modelsDir, setModelsDir] = useState(config.modelsDir);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    if (!dirty) {
      setEditorText(rawYaml);
    }
  }, [rawYaml, dirty]);

  useEffect(() => {
    setExecutionMode(config.executionMode);
    setUpstreamPort(config.upstreamPort);
    setDefaultKeepAliveSec(config.defaultKeepAliveSec);
    setLlamaServerBin(config.llamaServerBin);
    setModelsDir(config.modelsDir);
  }, [config]);

  useEffect(() => {
    if (activeTab === 'llama-swap') {
      void fetch('/api/config/export/llama-swap')
        .then((r) => r.text())
        .then(setLlamaSwapExport);
    } else if (activeTab === 'systemd') {
      void fetch('/api/config/export/systemd')
        .then((r) => r.text())
        .then(setSystemdExport);
    }
  }, [activeTab, rawYaml]);

  const handleSaveYaml = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await onSaveRawYaml(editorText);
      setDirty(false);
      setFeedback({ type: 'ok', text: 'Validated and reloaded models.yaml on disk.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Invalid YAML syntax.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setFeedback(null);
    try {
      await onUpdateSettings({
        executionMode,
        upstreamPort,
        defaultKeepAliveSec,
        llamaServerBin,
        modelsDir,
      });
      setFeedback({ type: 'ok', text: 'Daemon settings saved to models.yaml.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save daemon settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const activeContent =
    activeTab === 'models-yaml'
      ? editorText
      : activeTab === 'llama-swap'
        ? llamaSwapExport
        : systemdExport;

  const activeFilename =
    activeTab === 'models-yaml'
      ? 'models.yaml'
      : activeTab === 'llama-swap'
        ? 'llama-swap.yaml'
        : 'llamad.service';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-6">
      {/* Daemon Runtime Settings */}
      <form
        onSubmit={handleSaveSettings}
        className="rounded-xl border border-border-subtle bg-surface p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-4 border-b border-border-subtle pb-3">
          <h2 className="text-sm font-semibold text-ink">Daemon Settings</h2>
          <button
            type="submit"
            disabled={savingSettings}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            {savingSettings ? 'Saving...' : 'Save'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label className="block text-xs font-medium text-ink-secondary mb-1">
              Execution Mode
            </label>
            <select
              value={executionMode}
              onChange={(e) => setExecutionMode(e.target.value as ExecutionMode)}
              className="w-full rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            >
              <option value="auto">
                Auto ({hostInfo.llamaServerFound ? 'Live' : 'Harness'})
              </option>
              <option value="live">Live llama-server</option>
              <option value="harness">Test Harness</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-secondary mb-1">
              llama-server Binary
            </label>
            <input
              type="text"
              value={llamaServerBin}
              onChange={(e) => setLlamaServerBin(e.target.value)}
              className="w-full rounded-lg border border-border-strong px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-secondary mb-1">
              Models Folder
            </label>
            <input
              type="text"
              value={modelsDir}
              onChange={(e) => setModelsDir(e.target.value)}
              className="w-full rounded-lg border border-border-strong px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-secondary mb-1">
              Upstream Port
            </label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={upstreamPort}
              onChange={(e) => setUpstreamPort(Number(e.target.value) || 8081)}
              className="w-full rounded-lg border border-border-strong px-3 py-2 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-secondary mb-1">
              Default keep_alive (s)
            </label>
            <input
              type="number"
              min={-1}
              value={defaultKeepAliveSec}
              onChange={(e) => setDefaultKeepAliveSec(Number(e.target.value))}
              className="w-full rounded-lg border border-border-strong px-3 py-2 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
            />
          </div>
        </div>
      </form>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            feedback.type === 'ok'
              ? 'border-status-ok/40 bg-status-ok/10 text-status-ok'
              : 'border-status-err/40 bg-status-err/10 text-status-err'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* YAML Editor & Exporters */}
      <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border-subtle px-5 py-3">
          <div className="inline-flex rounded-lg bg-elevated p-0.5">
            {(
              [
                { id: 'models-yaml', label: 'models.yaml' },
                { id: 'llama-swap', label: 'llama-swap.yaml' },
                { id: 'systemd', label: 'systemd' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {activeTab === 'models-yaml' && (
              <button
                type="button"
                disabled={saving || !dirty}
                onClick={() => void handleSaveYaml()}
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Validating...' : 'Save & Reload YAML'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-status-ok" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile(activeFilename, activeContent, 'text/yaml')}
              className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </button>
          </div>
        </div>

        {activeTab === 'models-yaml' ? (
          <textarea
            value={editorText}
            onChange={(e) => {
              setEditorText(e.target.value);
              setDirty(true);
            }}
            spellCheck={false}
            rows={26}
            className="w-full p-5 font-mono text-xs text-ink leading-relaxed focus:outline-none resize-y"
          />
        ) : (
          <pre className="p-5 font-mono text-xs text-ink leading-relaxed overflow-x-auto whitespace-pre">
            {activeContent || 'Generating export...'}
          </pre>
        )}
      </section>
    </div>
  );
}
