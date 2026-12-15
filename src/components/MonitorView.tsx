import React, { useMemo, useState } from 'react';
import {
  Play,
  Square,
  Copy,
  Check,
  ArrowRight,
  Cpu,
  HardDrive,
  Activity,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  DaemonConfig,
  DaemonLogEntry,
  HostTelemetrySnapshot,
  ModelEntry,
  RuntimeStatus,
} from '../../shared/types';
import {
  formatCountdown,
  formatKeepAlive,
  formatTimestamp,
} from '../utils/format';
import { formatCliArgv } from '../../shared/cliArgs';

interface MonitorViewProps {
  config: DaemonConfig;
  status: RuntimeStatus;
  telemetry: HostTelemetrySnapshot | null;
  logs: DaemonLogEntry[];
  onLoadModel: (alias: string) => Promise<void>;
  onUnloadActive: () => Promise<void>;
  onEditModel: (model: ModelEntry) => void;
  onUpdateSettings: (patch: Partial<DaemonConfig>) => Promise<void>;
  onNavigate: (section: 'registry' | 'huggingface' | 'proxy' | 'yaml' | 'logs') => void;
}

function Sparkline({
  values,
  stroke = '#1D4ED8',
  fill = 'rgba(29, 78, 216, 0.06)',
}: {
  values: number[];
  stroke?: string;
  fill?: string;
}) {
  const width = 220;
  const height = 40;
  const padded = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
  const stepX = width / Math.max(1, padded.length - 1);

  const coords = padded.map((v, i) => {
    const clamped = Math.max(0, Math.min(100, v));
    const x = Number((i * stepX).toFixed(1));
    const y = Number((height - (clamped / 100) * (height - 6) - 3).toFixed(1));
    return { x, y };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x},${c.y}`).join(' ');
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-10 overflow-visible"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={areaPath} fill={fill} />
      <path d={linePath} fill="none" stroke={stroke} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export function MonitorView({
  config,
  status,
  telemetry,
  logs,
  onLoadModel,
  onUnloadActive,
  onEditModel,
  onNavigate,
}: MonitorViewProps) {
  const aliases = useMemo(() => Object.keys(config.models), [config.models]);
  const [selectedSwapAlias, setSelectedSwapAlias] = useState<string>(aliases[0] || '');
  const [swapping, setSwapping] = useState(false);
  const [showCommand, setShowCommand] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [activityTab, setActivityTab] = useState<'swaps' | 'logs'>('swaps');

  const swapAlias = aliases.includes(selectedSwapAlias) ? selectedSwapAlias : aliases[0] || '';
  const activeModel = status.activeAlias ? config.models[status.activeAlias] : null;
  const commandText = status.lastCommand ? formatCliArgv(status.lastCommand) : null;

  const ramHistory = useMemo(
    () => (telemetry?.history || []).map((p) => p.ramUsedPct),
    [telemetry?.history]
  );
  const cpuHistory = useMemo(
    () => (telemetry?.history || []).map((p) => p.cpuPct),
    [telemetry?.history]
  );

  const keepAlivePct = useMemo(() => {
    if (status.state !== 'running') return 0;
    if (status.keepAliveSec === null || status.keepAliveSec < 0) return 100;
    if (status.keepAliveSec === 0) return 0;
    if (status.inFlightRequests > 0) return 100;
    if (status.idleRemainingSec === null) return 100;
    return Math.max(0, Math.min(100, Math.round((status.idleRemainingSec / status.keepAliveSec) * 100)));
  }, [status]);

  const handleQuickSwap = async () => {
    if (!swapAlias) return;
    setSwapping(true);
    try {
      await onLoadModel(swapAlias);
    } finally {
      setSwapping(false);
    }
  };

  const handleCopyCommand = async () => {
    if (!commandText) return;
    try {
      await navigator.clipboard.writeText(commandText);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      // ignore
    }
  };

  const recentLogs = useMemo(() => logs.slice(-12), [logs]);

  const stateLabel =
    status.state === 'running'
      ? 'Running'
      : status.state === 'starting'
        ? 'Starting'
        : status.state === 'stopping'
          ? 'Stopping'
          : status.state === 'error'
            ? 'Error'
            : 'Idle';

  const stateColor =
    status.state === 'running'
      ? 'text-status-ok'
      : status.state === 'starting' || status.state === 'stopping'
        ? 'text-status-warn'
        : status.state === 'error'
          ? 'text-status-err'
          : 'text-ink-muted';

  return (
    <div className="space-y-6">
      {/* Active Runtime Card */}
      <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
        <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <span className={`font-semibold ${stateColor}`}>{stateLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">127.0.0.1:{status.upstreamPort}</span>
              {status.pid && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">PID {status.pid}</span>
                </>
              )}
            </div>

            <div className="font-display text-2xl font-bold tracking-tight text-ink truncate">
              {status.activeAlias || status.targetAlias || 'No model loaded'}
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted font-mono tabular-nums">
              {activeModel ? (
                <>
                  <span>-ngl {activeModel.llamaArgs.ngl}</span>
                  <span aria-hidden="true">·</span>
                  <span>-c {activeModel.llamaArgs.ctxSize.toLocaleString()}</span>
                  {telemetry?.childRssMb !== null && telemetry?.childRssMb !== undefined && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{telemetry.childRssMb} MB RSS</span>
                    </>
                  )}
                </>
              ) : (
                <span className="font-sans">VRAM free — select a model to load or send a request to /v1</span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={swapAlias}
              onChange={(e) => setSelectedSwapAlias(e.target.value)}
              aria-label="Choose model to load or switch to"
              className="rounded-lg border border-border-strong bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none min-w-[190px]"
            >
              {aliases.map((a) => (
                <option key={a} value={a}>
                  {a} {status.activeAlias === a ? '(active)' : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={swapping || !swapAlias || status.activeAlias === swapAlias}
              onClick={() => void handleQuickSwap()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-40 transition-colors whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              {swapping
                ? 'Switching...'
                : status.activeAlias && status.activeAlias !== swapAlias
                  ? 'Switch'
                  : 'Load'}
            </button>

            {activeModel && (
              <button
                type="button"
                onClick={() => onEditModel(activeModel)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-elevated transition-colors whitespace-nowrap"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Flags
              </button>
            )}

            {status.state !== 'idle' && (
              <button
                type="button"
                onClick={() => void onUnloadActive()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:border-status-err hover:text-status-err transition-colors whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                Unload
              </button>
            )}
          </div>
        </div>

        {/* Quiet Auto-Unload Footer Bar */}
        <div className="border-t border-border-subtle bg-elevated/50 px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-1 max-w-md">
            <span className="text-xs text-ink-muted whitespace-nowrap">Idle unload</span>
            <div className="h-1.5 flex-1 rounded-full bg-elevated overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  status.state === 'running'
                    ? keepAlivePct < 20
                      ? 'bg-status-warn'
                      : 'bg-accent'
                    : 'bg-border-strong'
                }`}
                style={{ width: `${keepAlivePct}%` }}
              />
            </div>
            <span className="font-mono text-xs text-ink-secondary tabular-nums whitespace-nowrap">
              {status.state === 'running'
                ? status.keepAliveSec !== null && status.keepAliveSec < 0
                  ? 'Pinned'
                  : status.inFlightRequests > 0
                    ? `${status.inFlightRequests} active`
                    : formatCountdown(status.idleRemainingSec)
                : formatKeepAlive(config.defaultKeepAliveSec)}
            </span>
          </div>

          {commandText && (
            <button
              type="button"
              onClick={() => setShowCommand((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink transition-colors self-start sm:self-auto"
            >
              {showCommand ? 'Hide command' : 'View command'}
              {showCommand ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>

        {showCommand && commandText && (
          <div className="border-t border-border-subtle bg-code-bg px-6 py-3.5 text-ink">
            <div className="flex items-center justify-between gap-4 mb-1.5">
              <span className="text-[11px] font-medium text-ink-muted">llama-server argv</span>
              <button
                type="button"
                onClick={() => void handleCopyCommand()}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink transition-colors"
              >
                {copiedCmd ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copiedCmd ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="font-mono text-xs text-ink whitespace-pre-wrap break-all leading-relaxed">
              {commandText}
            </pre>
          </div>
        )}
      </section>

      {/* Hardware Telemetry Strip */}
      <section className="rounded-xl border border-border-subtle bg-surface grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-border-subtle">
        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs text-ink-muted">
              <HardDrive className="h-3.5 w-3.5 text-ink-muted" />
              System RAM
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold text-ink tabular-nums">
              {telemetry ? `${telemetry.ramUsedGb} / ${telemetry.ramTotalGb} GB` : '—'}
            </div>
            <div className="mt-0.5 text-xs text-ink-muted font-mono tabular-nums">
              {telemetry ? `${telemetry.ramFreeGb} GB free` : 'Sampling...'}
            </div>
          </div>
          <Sparkline values={ramHistory} stroke="#1D4ED8" fill="rgba(29, 78, 216, 0.06)" />
        </div>

        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs text-ink-muted">
              <Cpu className="h-3.5 w-3.5 text-ink-muted" />
              CPU & Throughput
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold text-ink tabular-nums">
              {telemetry ? `${telemetry.cpuPct}%` : '—'}
              {telemetry?.lastTokensPerSec ? (
                <span className="ml-2.5 text-sm font-medium text-accent">
                  {telemetry.lastTokensPerSec} tok/s
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 text-xs text-ink-muted font-mono tabular-nums">
              {telemetry ? `${telemetry.cpuCount} cores · load ${telemetry.loadAvg1m}` : 'Sampling...'}
            </div>
          </div>
          <Sparkline values={cpuHistory} stroke="#0F766E" fill="rgba(15, 118, 110, 0.06)" />
        </div>

        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs text-ink-muted">
              <Activity className="h-3.5 w-3.5 text-ink-muted" />
              GPU & VRAM
            </div>

            {telemetry && telemetry.gpus.length > 0 ? (
              <div className="mt-2.5 space-y-2.5">
                {telemetry.gpus.map((gpu) => {
                  const pct =
                    gpu.vramTotalMb > 0 ? Math.round((gpu.vramUsedMb / gpu.vramTotalMb) * 100) : 0;
                  return (
                    <div key={gpu.index} className="space-y-1">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="font-medium text-ink truncate">{gpu.name}</span>
                        <span className="font-mono text-ink-secondary tabular-nums shrink-0">
                          {(gpu.vramUsedMb / 1024).toFixed(1)} / {(gpu.vramTotalMb / 1024).toFixed(1)} GB
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-elevated overflow-hidden">
                        <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-2">
                <div className="font-mono text-sm font-medium text-ink-secondary">No discrete GPU</div>
                <p className="mt-1 text-xs text-ink-muted">
                  Detects NVIDIA and AMD VRAM automatically on local GPU hosts.
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Single Tabbed Activity Card */}
      <section className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3">
          <div className="inline-flex rounded-lg bg-elevated p-0.5">
            <button
              type="button"
              onClick={() => setActivityTab('swaps')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                activityTab === 'swaps'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Recent Swaps
            </button>
            <button
              type="button"
              onClick={() => setActivityTab('logs')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                activityTab === 'logs'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Recent Output
            </button>
          </div>

          <button
            type="button"
            onClick={() => onNavigate(activityTab === 'swaps' ? 'proxy' : 'logs')}
            className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink transition-colors"
          >
            {activityTab === 'swaps' ? 'Test API' : 'All logs'}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {activityTab === 'swaps' ? (
          !telemetry || telemetry.swapHistory.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-ink-muted">
              No model switches recorded yet. Load a model above or send a request to <code className="font-mono">/v1</code>.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border-subtle text-ink-muted">
                    <th className="py-2.5 pl-5 pr-3 font-medium">Time</th>
                    <th className="py-2.5 px-3 font-medium">Transition</th>
                    <th className="py-2.5 px-3 font-medium">Trigger</th>
                    <th className="py-2.5 pl-3 pr-5 text-right font-medium">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle font-mono">
                  {telemetry.swapHistory.slice(0, 8).map((evt) => (
                    <tr key={evt.id} className="hover:bg-elevated/60">
                      <td className="py-2.5 pl-5 pr-3 text-ink-muted tabular-nums whitespace-nowrap">
                        {formatTimestamp(evt.timestamp)}
                      </td>
                      <td className="py-2.5 px-3 text-ink whitespace-nowrap">
                        <span className="text-ink-muted">{evt.fromAlias || 'idle'}</span>
                        <span className="mx-2 text-ink-muted">{'->'}</span>
                        <span className={evt.toAlias ? 'font-medium text-ink' : 'text-ink-muted'}>
                          {evt.toAlias || 'idle'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-sans text-ink-secondary whitespace-nowrap">
                        {evt.reason.replace(/_/g, ' ')}
                      </td>
                      <td className="py-2.5 pl-3 pr-5 text-right text-ink-secondary tabular-nums whitespace-nowrap">
                        {evt.durationMs} ms
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="divide-y divide-border-subtle font-mono text-xs max-h-72 overflow-y-auto">
            {recentLogs.length === 0 ? (
              <div className="px-6 py-10 text-center font-sans text-xs text-ink-muted">
                No process output yet.
              </div>
            ) : (
              recentLogs.map((line) => (
                <div key={line.id} className="px-5 py-2 flex items-start gap-3 hover:bg-elevated/60">
                  <span className="text-ink-muted tabular-nums shrink-0">
                    {formatTimestamp(line.timestamp)}
                  </span>
                  <span className="text-ink-muted shrink-0 w-24 truncate">{line.source}</span>
                  <span className="text-ink break-all">{line.message}</span>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
