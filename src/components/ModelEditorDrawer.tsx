import React, { useState, useMemo } from 'react';
import { X, Plus, Trash2, Copy, Check } from 'lucide-react';
import type {
  DaemonConfig,
  KvCacheType,
  LocalGgufFile,
  ModelCapability,
  ModelEntry,
  RopeScalingMode,
  WrapperPrefixType,
} from '../../shared/types';
import { buildClientCommandPreview, formatBytes } from '../utils/format';
import { formatCliArgv, tokenizeCliArgs } from '../../shared/cliArgs';

interface ModelEditorDrawerProps {
  config: DaemonConfig;
  initialModel: ModelEntry | null;
  localFiles: LocalGgufFile[];
  isCurrentlyRunning?: boolean;
  mode?: 'create' | 'edit' | 'duplicate' | 'register-local';
  initialTab?: EditorTab;
  onClose: () => void;
  onSave: (originalAlias: string | null, entry: ModelEntry, restartAfterSave?: boolean) => Promise<void>;
}

type EditorTab = 'general' | 'hardware' | 'advanced' | 'flags';

const MOE_PRESETS = [
  { label: 'All MoE experts -> CPU', rule: '.ffn_.*_exps.=CPU' },
  { label: 'Layers 12+ experts -> CPU', rule: 'blk\\.(1[2-9]|[2-9][0-9])\\.ffn_.*_exps\\.=CPU' },
  { label: 'FFN up/down experts -> CPU', rule: '.ffn_(up|down)_exps.=CPU' },
];

const EXTRA_FLAG_PRESETS = [
  { label: '--n-cpu-moe 24', snippet: '--n-cpu-moe 24' },
  { label: '--cpu-moe', snippet: '--cpu-moe' },
  { label: '--reasoning-format deepseek', snippet: '--reasoning-format deepseek' },
  { label: '--chat-template-kwargs (no think)', snippet: `--chat-template-kwargs '{"enable_thinking":false}'` },
  { label: '--split-mode row', snippet: '--split-mode row' },
  { label: '--tensor-split 24,24', snippet: '--tensor-split 24,24' },
  { label: '--fit on', snippet: '--fit on' },
  { label: '--no-mmap', snippet: '--no-mmap' },
  { label: '--mlock', snippet: '--mlock' },
  { label: '--cache-reuse 256', snippet: '--cache-reuse 256' },
  { label: '--metrics', snippet: '--metrics' },
  { label: '--slots', snippet: '--slots' },
];

const CTX_PRESETS = [8192, 16384, 32768, 65536, 131072, 262144];

const KEEP_ALIVE_PRESETS = [
  { sec: 0, label: '0s (Immediate)' },
  { sec: 60, label: '1m' },
  { sec: 300, label: '5m' },
  { sec: 900, label: '15m' },
  { sec: 1800, label: '30m' },
  { sec: -1, label: 'Pinned (-1)' },
];

const CAPABILITIES: { key: ModelCapability; label: string }[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'tools', label: 'Tool Calling' },
  { key: 'reasoning', label: 'Reasoning' },
  { key: 'vision', label: 'Vision' },
  { key: 'embeddings', label: 'Embeddings' },
];

function createBlankModel(defaultKeepAliveSec: number): ModelEntry {
  return {
    alias: '',
    description: '',
    source: 'local',
    ggufPath: './models/model-Q4_K_M.gguf',
    hfRepo: '',
    hfQuant: 'Q4_K_M',
    architecture: '',
    capabilities: ['chat', 'tools'],
    keepAliveSec: defaultKeepAliveSec,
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
}

export function ModelEditorDrawer({
  config,
  initialModel,
  localFiles,
  isCurrentlyRunning = false,
  mode = 'create',
  initialTab = 'general',
  onClose,
  onSave,
}: ModelEditorDrawerProps) {
  const isEditing = Boolean(initialModel && mode === 'edit');
  const [activeTab, setActiveTab] = useState<EditorTab>(initialTab);
  const [draft, setDraft] = useState<ModelEntry>(() => {
    if (!initialModel) return createBlankModel(config.defaultKeepAliveSec);
    const cloned = JSON.parse(JSON.stringify(initialModel)) as ModelEntry;
    if (mode === 'duplicate') {
      cloned.alias = `${cloned.alias}-copy`;
    }
    return cloned;
  });
  const [newTensorRule, setNewTensorRule] = useState('');
  const [extraArgsInput, setExtraArgsInput] = useState(
    initialModel ? formatCliArgv(initialModel.llamaArgs.extraArgs) : ''
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const parsedExtraArgs = useMemo(() => tokenizeCliArgs(extraArgsInput), [extraArgsInput]);

  // Quick sync helpers for --n-cpu-moe and --cpu-moe inside extraArgsInput
  const nCpuMoeValue = useMemo(() => {
    const idx = parsedExtraArgs.findIndex((t) => t === '--n-cpu-moe' || t === '-ncmoe');
    if (idx !== -1 && parsedExtraArgs[idx + 1]) return parsedExtraArgs[idx + 1];
    const eq = parsedExtraArgs.find((t) => t.startsWith('--n-cpu-moe='));
    return eq ? eq.split('=')[1] : '';
  }, [parsedExtraArgs]);

  const cpuMoeEnabled = useMemo(
    () => parsedExtraArgs.includes('--cpu-moe') || parsedExtraArgs.includes('-cmoe'),
    [parsedExtraArgs]
  );

  const setNCpuMoe = (val: string) => {
    const cleaned = val.trim();
    const filtered: string[] = [];
    for (let i = 0; i < parsedExtraArgs.length; i++) {
      const tok = parsedExtraArgs[i];
      if (tok === '--n-cpu-moe' || tok === '-ncmoe') {
        i += 1;
        continue;
      }
      if (tok.startsWith('--n-cpu-moe=')) continue;
      filtered.push(tok);
    }
    if (cleaned) {
      filtered.push('--n-cpu-moe', cleaned);
    }
    setExtraArgsInput(formatCliArgv(filtered));
  };

  const toggleCpuMoe = (enabled: boolean) => {
    const filtered = parsedExtraArgs.filter((t) => t !== '--cpu-moe' && t !== '-cmoe');
    if (enabled) filtered.push('--cpu-moe');
    setExtraArgsInput(formatCliArgv(filtered));
  };

  const appendFlagPreset = (snippet: string) => {
    setExtraArgsInput((prev) => {
      const trimmed = prev.trim();
      return trimmed ? `${trimmed} ${snippet}` : snippet;
    });
  };

  const previewModel = useMemo<ModelEntry>(
    () => ({
      ...draft,
      llamaArgs: {
        ...draft.llamaArgs,
        extraArgs: parsedExtraArgs,
      },
    }),
    [draft, parsedExtraArgs]
  );

  const commandPreview = useMemo(
    () => buildClientCommandPreview(config, previewModel),
    [config, previewModel]
  );

  const updateArgs = <K extends keyof ModelEntry['llamaArgs']>(
    key: K,
    value: ModelEntry['llamaArgs'][K]
  ) => {
    setDraft((prev) => ({
      ...prev,
      llamaArgs: {
        ...prev.llamaArgs,
        [key]: value,
      },
    }));
  };

  const toggleCapability = (cap: ModelCapability) => {
    setDraft((prev) => {
      const exists = prev.capabilities.includes(cap);
      const next = exists
        ? prev.capabilities.filter((c) => c !== cap)
        : [...prev.capabilities, cap];
      return {
        ...prev,
        capabilities: next.length > 0 ? next : ['chat'],
      };
    });
  };

  const addTensorRule = (rule: string) => {
    const cleaned = rule.trim();
    if (!cleaned || draft.llamaArgs.overrideTensors.includes(cleaned)) return;
    updateArgs('overrideTensors', [...draft.llamaArgs.overrideTensors, cleaned]);
    setNewTensorRule('');
  };

  const removeTensorRule = (rule: string) => {
    updateArgs(
      'overrideTensors',
      draft.llamaArgs.overrideTensors.filter((r) => r !== rule)
    );
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(commandPreview);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // ignore
    }
  };

  const submitWithRestart = async (restartAfterSave: boolean) => {
    setError(null);
    if (!draft.alias.trim()) {
      setError('Model alias is required (e.g. qwen4-35b).');
      setActiveTab('general');
      return;
    }
    if (draft.source === 'local' && !draft.ggufPath.trim()) {
      setError('GGUF file path is required for local models.');
      setActiveTab('general');
      return;
    }
    if (draft.source === 'huggingface' && !draft.hfRepo?.trim()) {
      setError('Hugging Face repository (owner/repo) is required for -hf models.');
      setActiveTab('general');
      return;
    }

    setSaving(true);
    try {
      await onSave(isEditing ? initialModel?.alias ?? null : null, previewModel, restartAfterSave);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save model entry.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitWithRestart(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? `Configure ${initialModel?.alias}` : 'Register model preset'}
    >
      <div className="flex h-full w-full max-w-3xl flex-col bg-surface border-l border-border-subtle">
        {/* Top Header */}
        <div className="flex items-center justify-between border-b border-border-subtle px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-ink">
              {mode === 'duplicate'
                ? `Duplicate ${initialModel?.alias}`
                : mode === 'register-local'
                  ? 'Register Downloaded .gguf & Set Flags'
                  : isEditing
                    ? `Configure ${initialModel?.alias}`
                    : 'Register Model Preset'}
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Saved directly to models.yaml and mapped to exact llama-server argv tokens.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink transition-colors"
            aria-label="Close editor"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sticky Live Resolved Command Preview */}
        <div className="bg-code-bg px-6 py-3.5 text-ink border-b border-border-subtle">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-medium text-ink-muted">
              Exact command llama.cpp will run when you start this model
            </span>
            <button
              type="button"
              onClick={() => void handleCopyCommand()}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-muted hover:text-ink transition-colors"
            >
              {copiedCmd ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              {copiedCmd ? 'Copied' : 'Copy Command'}
            </button>
          </div>
          <pre className="font-mono text-xs text-ink whitespace-pre-wrap break-all leading-relaxed max-h-24 overflow-y-auto">
            {commandPreview}
          </pre>
        </div>

        {/* Section Tabs */}
        <div className="border-b border-border-subtle bg-elevated px-6 py-2.5 flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'general', label: 'General & Weights' },
              { id: 'hardware', label: 'GPU, CPU & MoE' },
              { id: 'advanced', label: 'RoPE & Speculative' },
              { id: 'flags', label: `All CLI Flags (${parsedExtraArgs.length})` },
            ] as { id: EditorTab; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {error && (
            <div className="rounded-md border border-status-err/40 bg-status-err/10 px-3.5 py-2.5 text-sm text-status-err">
              {error}
            </div>
          )}

          {/* TAB 1: GENERAL & WEIGHTS */}
          {activeTab === 'general' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                    Model Alias (API &quot;model&quot; ID)
                  </label>
                  <input
                    type="text"
                    value={draft.alias}
                    onChange={(e) => setDraft((p) => ({ ...p, alias: e.target.value }))}
                    placeholder="qwen4-35b-moe"
                    className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                    Architecture Label
                  </label>
                  <input
                    type="text"
                    value={draft.architecture || ''}
                    onChange={(e) => setDraft((p) => ({ ...p, architecture: e.target.value }))}
                    placeholder="MoE · 35B (3B active)"
                    className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                  Weight Source
                </label>
                <div className="inline-flex rounded-md bg-elevated p-1">
                  <button
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, source: 'local' }))}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      draft.source === 'local'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Local GGUF File (-m)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, source: 'huggingface' }))}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      draft.source === 'huggingface'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Hugging Face Native (-hf)
                  </button>
                </div>
              </div>

              {draft.source === 'local' ? (
                <div className="space-y-2.5">
                  {localFiles.length > 0 && (
                    <div>
                      <label className="block text-xs font-medium text-ink-secondary mb-1">
                        Pick from Downloaded .gguf Files ({config.modelsDir})
                      </label>
                      <select
                        value={
                          localFiles.some((f) => f.relativePath === draft.ggufPath || f.absolutePath === draft.ggufPath)
                            ? draft.ggufPath
                            : ''
                        }
                        onChange={(e) => {
                          const chosen = localFiles.find(
                            (f) => f.relativePath === e.target.value || f.absolutePath === e.target.value
                          );
                          if (!chosen) return;
                          setDraft((p) => ({
                            ...p,
                            ggufPath: chosen.relativePath,
                            alias: p.alias.trim() ? p.alias : chosen.suggestedAlias,
                            sizeBytes: chosen.sizeBytes,
                            architecture: p.architecture || `${chosen.quant} · Local GGUF`,
                          }));
                        }}
                        className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                      >
                        <option value="">-- Select a .gguf found on disk --</option>
                        {localFiles.map((f) => (
                          <option key={f.absolutePath} value={f.relativePath}>
                            {f.filename} ({f.quant} · {formatBytes(f.sizeBytes)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                      GGUF File Path (-m)
                    </label>
                    <input
                      type="text"
                      value={draft.ggufPath}
                      onChange={(e) => setDraft((p) => ({ ...p, ggufPath: e.target.value }))}
                      placeholder="./models/Qwen4-35B-A3B-Q4_K_M.gguf"
                      className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                      Hugging Face Repo
                    </label>
                    <input
                      type="text"
                      value={draft.hfRepo || ''}
                      onChange={(e) => setDraft((p) => ({ ...p, hfRepo: e.target.value }))}
                      placeholder="unsloth/Qwen3-30B-A3B-GGUF"
                      className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                      Quant Tag
                    </label>
                    <input
                      type="text"
                      value={draft.hfQuant || ''}
                      onChange={(e) => setDraft((p) => ({ ...p, hfQuant: e.target.value }))}
                      placeholder="Q4_K_M"
                      className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                  Notes / Tuning Summary
                </label>
                <textarea
                  rows={2}
                  value={draft.description}
                  onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Workstation tuning notes, VRAM fit notes, or ideal client use-cases..."
                  className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-ink-secondary mb-1.5">Capabilities</span>
                <div className="flex flex-wrap gap-2">
                  {CAPABILITIES.map((cap) => {
                    const active = draft.capabilities.includes(cap.key);
                    return (
                      <button
                        key={cap.key}
                        type="button"
                        onClick={() => toggleCapability(cap.key)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                          active
                            ? 'border-accent bg-accent-soft text-accent'
                            : 'border-border-subtle bg-surface text-ink-secondary hover:border-border-strong'
                        }`}
                      >
                        {cap.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2 border-t border-border-subtle space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-ink-secondary">
                    Idle Unload Timeout (keep_alive seconds)
                  </label>
                  <input
                    type="number"
                    min={-1}
                    value={draft.keepAliveSec}
                    onChange={(e) => setDraft((p) => ({ ...p, keepAliveSec: Number(e.target.value) }))}
                    className="w-28 rounded-md border border-border-strong px-2.5 py-1.5 font-mono text-xs text-right tabular-nums focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {KEEP_ALIVE_PRESETS.map((p) => (
                    <button
                      key={p.sec}
                      type="button"
                      onClick={() => setDraft((prev) => ({ ...prev, keepAliveSec: p.sec }))}
                      className={`px-2.5 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap ${
                        draft.keepAliveSec === p.sec
                          ? 'bg-accent text-accent-ink'
                          : 'bg-elevated text-ink-secondary hover:bg-elevated'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-md border border-border-subtle bg-elevated px-4 py-3 text-xs text-ink-secondary flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span>
                  Looking for <code className="font-mono text-ink">--n-cpu-moe</code>, <code className="font-mono text-ink">-ngl</code>, <code className="font-mono text-ink">--override-tensor</code>, or custom CLI flags?
                </span>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveTab('hardware')}
                    className="font-medium text-accent hover:text-accent whitespace-nowrap"
                  >
                    GPU & MoE tab
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('flags')}
                    className="font-medium text-accent hover:text-accent whitespace-nowrap"
                  >
                    All CLI Flags tab
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: GPU, CPU & MoE */}
          {activeTab === 'hardware' && (
            <div className="space-y-6">
              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-ink border-b border-border-subtle pb-2">
                  Offload, Context & KV Cache
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      GPU Layers (-ngl)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={999}
                      value={draft.llamaArgs.ngl}
                      onChange={(e) => updateArgs('ngl', Number(e.target.value) || 0)}
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      Context (-c)
                    </label>
                    <input
                      type="number"
                      min={512}
                      step={1024}
                      value={draft.llamaArgs.ctxSize}
                      onChange={(e) => updateArgs('ctxSize', Number(e.target.value) || 4096)}
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      Batch (-b)
                    </label>
                    <input
                      type="number"
                      min={32}
                      step={256}
                      value={draft.llamaArgs.batchSize}
                      onChange={(e) => updateArgs('batchSize', Number(e.target.value) || 2048)}
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      Micro-batch (-ub)
                    </label>
                    <input
                      type="number"
                      min={32}
                      step={128}
                      value={draft.llamaArgs.ubatchSize}
                      onChange={(e) => updateArgs('ubatchSize', Number(e.target.value) || 512)}
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                {/* Quick Context Buttons */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs text-ink-muted mr-1">Context presets:</span>
                  {CTX_PRESETS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => updateArgs('ctxSize', c)}
                      className={`px-2 py-1 text-xs font-mono rounded transition-colors ${
                        draft.llamaArgs.ctxSize === c
                          ? 'bg-accent text-accent-ink'
                          : 'bg-elevated text-ink-secondary hover:bg-elevated'
                      }`}
                    >
                      {c / 1024}K
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      KV Cache K (-ctk)
                    </label>
                    <select
                      value={draft.llamaArgs.cacheTypeK}
                      onChange={(e) => updateArgs('cacheTypeK', e.target.value as KvCacheType)}
                      className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-2 font-mono text-sm focus:border-accent focus:outline-none"
                    >
                      <option value="f16">f16</option>
                      <option value="q8_0">q8_0</option>
                      <option value="q4_0">q4_0</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      KV Cache V (-ctv)
                    </label>
                    <select
                      value={draft.llamaArgs.cacheTypeV}
                      onChange={(e) => updateArgs('cacheTypeV', e.target.value as KvCacheType)}
                      className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-2 font-mono text-sm focus:border-accent focus:outline-none"
                    >
                      <option value="f16">f16</option>
                      <option value="q8_0">q8_0</option>
                      <option value="q4_0">q4_0</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      CPU Threads (-t)
                    </label>
                    <input
                      type="number"
                      min={1}
                      placeholder="auto"
                      value={draft.llamaArgs.threads ?? ''}
                      onChange={(e) =>
                        updateArgs('threads', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      Parallel Slots (-np)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={draft.llamaArgs.parallel}
                      onChange={(e) => updateArgs('parallel', Math.max(1, Number(e.target.value) || 1))}
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <label className="inline-flex items-center gap-2 text-sm text-ink-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.llamaArgs.flashAttn}
                      onChange={(e) => updateArgs('flashAttn', e.target.checked)}
                      className="h-4 w-4 rounded border-border-strong text-blue-600"
                    />
                    Flash Attention (-fa on)
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.llamaArgs.jinja}
                      onChange={(e) => updateArgs('jinja', e.target.checked)}
                      className="h-4 w-4 rounded border-border-strong text-blue-600"
                    />
                    Jinja Tool Templates (--jinja)
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.llamaArgs.embeddings}
                      onChange={(e) => updateArgs('embeddings', e.target.checked)}
                      className="h-4 w-4 rounded border-border-strong text-blue-600"
                    />
                    Embeddings (--embedding)
                  </label>
                </div>
              </div>

              {/* NUMA / Affinity Wrapper */}
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-ink border-b border-border-subtle pb-2">
                  Process Spawn Wrapper
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                      NUMA / Affinity Prefix
                    </label>
                    <select
                      value={draft.wrapper.type}
                      onChange={(e) => {
                        const type = e.target.value as WrapperPrefixType;
                        setDraft((p) => ({
                          ...p,
                          wrapper:
                            type === 'taskset'
                              ? { type, tasksetCores: p.wrapper.tasksetCores || '0-15' }
                              : { type },
                        }));
                      }}
                      className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none"
                    >
                      <option value="none">Direct llama-server spawn</option>
                      <option value="numactl-interleave">numactl --interleave=all (multi-socket MoE)</option>
                      <option value="taskset">taskset -c (pin CPU cores)</option>
                    </select>
                  </div>
                  {draft.wrapper.type === 'taskset' && (
                    <div>
                      <label className="block text-xs font-medium text-ink-secondary mb-1.5">
                        CPU Core List (-c)
                      </label>
                      <input
                        type="text"
                        value={draft.wrapper.tasksetCores || '0-15'}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            wrapper: { type: 'taskset', tasksetCores: e.target.value },
                          }))
                        }
                        placeholder="0-15"
                        className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm focus:border-accent focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* MoE Expert Offload */}
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-ink border-b border-border-subtle pb-2">
                  MoE Expert Offloading (--n-cpu-moe & --override-tensor)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      First N MoE Layers on CPU (--n-cpu-moe)
                    </label>
                    <input
                      type="number"
                      min={0}
                      placeholder="e.g. 24 (leave empty to unset)"
                      value={nCpuMoeValue}
                      onChange={(e) => setNCpuMoe(e.target.value)}
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-sm text-ink-secondary cursor-pointer pb-2">
                    <input
                      type="checkbox"
                      checked={cpuMoeEnabled}
                      onChange={(e) => toggleCpuMoe(e.target.checked)}
                      className="h-4 w-4 rounded border-border-strong text-blue-600"
                    />
                    Keep all MoE experts on CPU (--cpu-moe)
                  </label>
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  {MOE_PRESETS.map((preset) => (
                    <button
                      key={preset.rule}
                      type="button"
                      onClick={() => addTensorRule(preset.rule)}
                      className="px-2.5 py-1 text-xs font-medium text-ink-secondary bg-elevated hover:bg-elevated rounded transition-colors whitespace-nowrap"
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newTensorRule}
                    onChange={(e) => setNewTensorRule(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addTensorRule(newTensorRule);
                      }
                    }}
                    placeholder=".ffn_.*_exps.=CPU"
                    className="flex-1 rounded-md border border-border-strong px-3 py-2 font-mono text-sm focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => addTensorRule(newTensorRule)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Override
                  </button>
                </div>
                {draft.llamaArgs.overrideTensors.length > 0 && (
                  <div className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                    {draft.llamaArgs.overrideTensors.map((rule) => (
                      <div key={rule} className="flex items-center justify-between px-3 py-2 text-xs">
                        <span className="font-mono text-ink">--override-tensor {rule}</span>
                        <button
                          type="button"
                          onClick={() => removeTensorRule(rule)}
                          className="text-ink-muted hover:text-red-600 transition-colors"
                          aria-label={`Remove rule ${rule}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: ROPE & SPECULATIVE */}
          {activeTab === 'advanced' && (
            <div className="space-y-6">
              <section className="space-y-3">
                <h3 className="text-sm font-semibold text-ink border-b border-border-subtle pb-2">
                  Custom RoPE Context Scaling
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">Mode</label>
                    <select
                      value={draft.llamaArgs.ropeScaling}
                      onChange={(e) => updateArgs('ropeScaling', e.target.value as RopeScalingMode)}
                      className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-2 text-sm focus:border-accent focus:outline-none"
                    >
                      <option value="none">None</option>
                      <option value="linear">Linear</option>
                      <option value="yarn">YaRN</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">Freq Base</label>
                    <input
                      type="number"
                      placeholder="default"
                      value={draft.llamaArgs.ropeFreqBase ?? ''}
                      onChange={(e) =>
                        updateArgs('ropeFreqBase', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">Freq Scale</label>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="e.g. 0.25"
                      value={draft.llamaArgs.ropeFreqScale ?? ''}
                      onChange={(e) =>
                        updateArgs('ropeFreqScale', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">YaRN Orig Ctx</label>
                    <input
                      type="number"
                      step="1024"
                      placeholder="32768"
                      disabled={draft.llamaArgs.ropeScaling !== 'yarn'}
                      value={draft.llamaArgs.yarnOrigCtx ?? ''}
                      onChange={(e) =>
                        updateArgs('yarnOrigCtx', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums disabled:bg-elevated disabled:text-ink-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              </section>

              <section className="space-y-3">
                <h3 className="text-sm font-semibold text-ink border-b border-border-subtle pb-2">
                  Speculative Decoding Draft Model
                </h3>
                <div>
                  <label className="block text-xs font-medium text-ink-secondary mb-1">
                    Draft Model GGUF (--model-draft)
                  </label>
                  <input
                    type="text"
                    value={draft.llamaArgs.draftModelPath}
                    onChange={(e) => updateArgs('draftModelPath', e.target.value)}
                    placeholder="./models/Qwen3-0.6B-Q8_0.gguf (leave empty to disable)"
                    className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">--draft-max</label>
                    <input
                      type="number"
                      min={1}
                      placeholder="16"
                      value={draft.llamaArgs.draftMax ?? ''}
                      onChange={(e) =>
                        updateArgs('draftMax', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">--draft-min</label>
                    <input
                      type="number"
                      min={0}
                      placeholder="4"
                      value={draft.llamaArgs.draftMin ?? ''}
                      onChange={(e) =>
                        updateArgs('draftMin', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink-secondary mb-1">
                      Draft GPU Layers (-ngld)
                    </label>
                    <input
                      type="number"
                      min={0}
                      placeholder="99"
                      value={draft.llamaArgs.draftNgl ?? ''}
                      onChange={(e) =>
                        updateArgs('draftNgl', e.target.value ? Number(e.target.value) : null)
                      }
                      className="w-full rounded-md border border-border-strong px-3 py-2 font-mono text-sm tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: ALL PASS-THROUGH CLI FLAGS */}
          {activeTab === 'flags' && (
            <div className="space-y-4">
              <p className="text-xs text-ink-secondary leading-relaxed">
                Pass any upstream <code className="font-mono text-ink">llama-server</code> CLI flag verbatim. Any flag listed here automatically overrides matching structured fields above (only <code className="font-mono">--host</code> and <code className="font-mono">--port</code> remain managed by the proxy).
              </p>

              <div className="flex flex-wrap gap-1.5">
                {EXTRA_FLAG_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => appendFlagPreset(preset.snippet)}
                    className="px-2.5 py-1 text-xs font-mono text-ink-secondary bg-elevated hover:bg-elevated rounded transition-colors whitespace-nowrap"
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>

              <textarea
                rows={5}
                value={extraArgsInput}
                onChange={(e) => setExtraArgsInput(e.target.value)}
                spellCheck={false}
                placeholder={`--n-cpu-moe 24\n--reasoning-format deepseek\n--chat-template-kwargs '{"enable_thinking":false}'\n--no-mmap`}
                className="w-full rounded-md border border-border-strong px-3.5 py-2.5 font-mono text-xs text-ink leading-relaxed focus:border-accent focus:outline-none focus:ring-2 focus:ring-blue-600/15"
              />

              {/* Parsed argv Token Inspector */}
              <div className="rounded-md border border-border-subtle bg-elevated p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink-secondary">Parsed Pass-Through argv Tokens</span>
                  <span className="font-mono text-ink-muted tabular-nums">
                    {parsedExtraArgs.length} token{parsedExtraArgs.length === 1 ? '' : 's'}
                  </span>
                </div>
                {parsedExtraArgs.length === 0 ? (
                  <div className="text-xs text-ink-muted">
                    No pass-through flags added yet.
                  </div>
                ) : (
                  <div className="divide-y divide-border-subtle rounded border border-border-subtle bg-surface font-mono text-xs max-h-48 overflow-y-auto">
                    {parsedExtraArgs.map((tok, i) => (
                      <div key={`${i}-${tok}`} className="px-3 py-1.5 flex items-center gap-3">
                        <span className="text-ink-muted tabular-nums w-7 shrink-0">[{i}]</span>
                        <span className="text-ink break-all">{tok}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </form>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-border-subtle bg-elevated px-6 py-4">
          <span className="text-xs text-ink-muted hidden sm:inline">
            {isCurrentlyRunning
              ? 'This model is currently loaded — restart to apply flag changes right away.'
              : 'Saved to models.yaml and applied next time this model starts.'}
          </span>
          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap"
            >
              Cancel
            </button>
            {isCurrentlyRunning ? (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void submitWithRestart(false)}
                  className="rounded-md border border-border-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary hover:bg-elevated disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  Save Only
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void submitWithRestart(true)}
                  className="rounded-md bg-accent px-4 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {saving ? 'Restarting...' : 'Save & Restart Model'}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitWithRestart(false)}
                className="rounded-md bg-accent px-4 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {saving ? 'Saving...' : isEditing ? 'Save Flags' : 'Register Model'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
