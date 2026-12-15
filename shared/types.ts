export type ModelSourceType = 'local' | 'huggingface';
export type WrapperPrefixType = 'none' | 'numactl-interleave' | 'taskset';
export type RopeScalingMode = 'none' | 'linear' | 'yarn';
export type KvCacheType = 'f16' | 'q8_0' | 'q4_0';
export type ModelCapability = 'chat' | 'tools' | 'embeddings' | 'vision' | 'reasoning';
export type ExecutionMode = 'auto' | 'live' | 'harness';
export type ProcessState = 'idle' | 'starting' | 'running' | 'stopping' | 'error';

export interface ModelWrapperConfig {
  type: WrapperPrefixType;
  tasksetCores?: string;
}

export interface LlamaServerArgs {
  ngl: number;
  ctxSize: number;
  batchSize: number;
  ubatchSize: number;
  parallel: number;
  threads: number | null;
  flashAttn: boolean;
  cacheTypeK: KvCacheType;
  cacheTypeV: KvCacheType;
  jinja: boolean;
  embeddings: boolean;
  overrideTensors: string[];
  ropeScaling: RopeScalingMode;
  ropeFreqBase: number | null;
  ropeFreqScale: number | null;
  yarnOrigCtx: number | null;
  draftModelPath: string;
  draftMax: number | null;
  draftMin: number | null;
  draftNgl: number | null;
  extraArgs: string[];
}

export interface ModelEntry {
  alias: string;
  description: string;
  source: ModelSourceType;
  ggufPath: string;
  hfRepo?: string;
  hfFile?: string;
  hfQuant?: string;
  sizeBytes?: number;
  architecture?: string;
  capabilities: ModelCapability[];
  keepAliveSec: number;
  wrapper: ModelWrapperConfig;
  llamaArgs: LlamaServerArgs;
}

export interface DaemonConfig {
  version: number;
  listenHost: string;
  upstreamPort: number;
  llamaServerBin: string;
  modelsDir: string;
  defaultKeepAliveSec: number;
  healthCheckTimeoutMs: number;
  healthPollIntervalMs: number;
  gracefulStopTimeoutMs: number;
  executionMode: ExecutionMode;
  models: Record<string, ModelEntry>;
}

export interface HostEnvironmentInfo {
  llamaServerFound: boolean;
  llamaServerPath: string | null;
  hfCliFound: boolean;
  hfCliPath: string | null;
  numactlFound: boolean;
  tasksetFound: boolean;
  totalMemGb: number;
  freeMemGb: number;
  cpuCount: number;
  platform: string;
  arch: string;
  hfTokenConfigured: boolean;
}

export interface RuntimeStatus {
  state: ProcessState;
  activeAlias: string | null;
  targetAlias: string | null;
  pid: number | null;
  upstreamPort: number;
  startedAt: number | null;
  readyAt: number | null;
  lastRequestCompletedAt: number | null;
  inFlightRequests: number;
  keepAliveSec: number | null;
  idleRemainingSec: number | null;
  totalSwaps: number;
  totalRequests: number;
  lastSwapDurationMs: number | null;
  effectiveMode: 'live' | 'harness';
  lastCommand: string[] | null;
  lastError: string | null;
  hostInfo: HostEnvironmentInfo;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'stdout' | 'stderr' | 'lifecycle' | 'proxy';

export interface DaemonLogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  source: string;
  message: string;
}

export interface HfModelSummary {
  id: string;
  author: string;
  name: string;
  downloads: number;
  likes: number;
  lastModified: string;
  tags: string[];
  gated: boolean;
  pipelineTag: string | null;
}

export interface HfGgufFile {
  filename: string;
  path: string;
  sizeBytes: number;
  quant: string;
  isSplit: boolean;
  splitPart: number | null;
  splitTotal: number | null;
  estimatedVramGb: number;
  downloadUrl: string;
}

export type PullMethod = 'hf-flag' | 'direct-http' | 'huggingface-cli';
export type PullStatus = 'queued' | 'downloading' | 'completed' | 'failed' | 'cancelled';

export interface PullJob {
  id: string;
  repoId: string;
  filename: string;
  quant: string;
  alias: string;
  method: PullMethod;
  status: PullStatus;
  bytesDownloaded: number;
  totalBytes: number;
  speedBytesPerSec: number;
  targetPath: string;
  startedAt: number;
  completedAt: number | null;
  error: string | null;
}

export interface GpuDeviceInfo {
  index: number;
  name: string;
  vendor: 'nvidia' | 'amd' | 'unknown';
  vramUsedMb: number;
  vramTotalMb: number;
  utilizationPct: number | null;
  temperatureC: number | null;
}

export interface TelemetryPoint {
  timestamp: number;
  ramUsedPct: number;
  cpuPct: number;
  vramUsedPct: number | null;
}

export interface SwapHistoryEvent {
  id: string;
  timestamp: number;
  fromAlias: string | null;
  toAlias: string | null;
  reason: string;
  durationMs: number;
}

export interface HostTelemetrySnapshot {
  timestamp: number;
  ramTotalGb: number;
  ramUsedGb: number;
  ramFreeGb: number;
  ramUsedPct: number;
  cpuPct: number;
  loadAvg1m: number;
  cpuCount: number;
  gpus: GpuDeviceInfo[];
  childRssMb: number | null;
  lastTokensPerSec: number | null;
  lastPromptTokPerSec: number | null;
  history: TelemetryPoint[];
  swapHistory: SwapHistoryEvent[];
}

export interface LocalGgufFile {
  filename: string;
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  quant: string;
  estimatedVramGb: number;
  suggestedAlias: string;
  registeredAliases: string[];
  modifiedAt: number;
}
