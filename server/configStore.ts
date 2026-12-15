import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type {
  DaemonConfig,
  ModelEntry,
  LlamaServerArgs,
  ModelCapability,
} from '../shared/types.ts';
import {
  filterProxyManagedFlags,
  formatCliArgv,
  hasExplicitFlag,
  tokenizeCliArgs,
} from '../shared/cliArgs.ts';

export const CONFIG_FILE_PATH = path.resolve(process.cwd(), 'models.yaml');

const ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
const SAFE_CORES_PATTERN = /^[0-9,-]{1,32}$/;

export function createDefaultLlamaArgs(overrides?: Partial<LlamaServerArgs>): LlamaServerArgs {
  return {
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
    ...overrides,
  };
}

export function createDefaultConfig(): DaemonConfig {
  const llamaBin = process.env.LLAMA_SERVER_BIN?.trim() || 'llama-server';
  const modelsDir = process.env.MODELS_DIR?.trim() || './models';

  return {
    version: 1,
    listenHost: '127.0.0.1',
    upstreamPort: 8081,
    llamaServerBin: llamaBin,
    modelsDir,
    defaultKeepAliveSec: 300,
    healthCheckTimeoutMs: 120000,
    healthPollIntervalMs: 250,
    gracefulStopTimeoutMs: 5000,
    executionMode: 'auto',
    models: {
      'qwen4-35b-moe': {
        alias: 'qwen4-35b-moe',
        description: 'Sparse MoE workstation preset — offloads top MoE layers via --n-cpu-moe and tensor overrides under interleaved NUMA RAM.',
        source: 'local',
        ggufPath: './models/Qwen4-35B-A3B-Q4_K_M.gguf',
        hfRepo: 'unsloth/Qwen3-30B-A3B-GGUF',
        hfFile: 'Qwen3-30B-A3B-Q4_K_M.gguf',
        hfQuant: 'Q4_K_M',
        sizeBytes: 18560000000,
        architecture: 'MoE · 35B (3B active)',
        capabilities: ['chat', 'tools', 'reasoning'],
        keepAliveSec: 300,
        wrapper: {
          type: 'numactl-interleave',
        },
        llamaArgs: createDefaultLlamaArgs({
          ngl: 99,
          ctxSize: 65536,
          batchSize: 2048,
          ubatchSize: 512,
          parallel: 2,
          threads: 16,
          flashAttn: true,
          cacheTypeK: 'q8_0',
          cacheTypeV: 'q8_0',
          jinja: true,
          overrideTensors: ['.ffn_.*_exps.=CPU'],
          extraArgs: ['--n-cpu-moe', '24'],
        }),
      },
      'qwen3-32b-spec': {
        alias: 'qwen3-32b-spec',
        description: 'Dense 32B coder paired with a 0.6B draft model for speculative decoding acceleration on single-GPU rigs.',
        source: 'local',
        ggufPath: './models/Qwen3-32B-Q4_K_M.gguf',
        hfRepo: 'bartowski/Qwen_Qwen3-32B-GGUF',
        hfFile: 'Qwen_Qwen3-32B-Q4_K_M.gguf',
        hfQuant: 'Q4_K_M',
        sizeBytes: 19820000000,
        architecture: 'Dense · 32B',
        capabilities: ['chat', 'tools', 'reasoning'],
        keepAliveSec: 300,
        wrapper: {
          type: 'none',
        },
        llamaArgs: createDefaultLlamaArgs({
          ngl: 99,
          ctxSize: 32768,
          flashAttn: true,
          cacheTypeK: 'q8_0',
          cacheTypeV: 'q8_0',
          jinja: true,
          draftModelPath: './models/Qwen3-0.6B-Q8_0.gguf',
          draftMax: 16,
          draftMin: 4,
          draftNgl: 99,
        }),
      },
      'deepseek-r1-32b-yarn': {
        alias: 'deepseek-r1-32b-yarn',
        description: 'Long-context reasoning model configured with explicit YaRN RoPE scaling to extend native 32K context to 128K.',
        source: 'local',
        ggufPath: './models/DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf',
        hfRepo: 'bartowski/DeepSeek-R1-Distill-Qwen-32B-GGUF',
        hfFile: 'DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf',
        hfQuant: 'Q4_K_M',
        sizeBytes: 19850000000,
        architecture: 'Dense · 32B',
        capabilities: ['chat', 'reasoning'],
        keepAliveSec: 180,
        wrapper: {
          type: 'none',
        },
        llamaArgs: createDefaultLlamaArgs({
          ngl: 99,
          ctxSize: 131072,
          batchSize: 1024,
          ubatchSize: 512,
          flashAttn: true,
          cacheTypeK: 'q4_0',
          cacheTypeV: 'q4_0',
          ropeScaling: 'yarn',
          ropeFreqScale: 0.25,
          yarnOrigCtx: 32768,
          extraArgs: ['--reasoning-format', 'deepseek'],
        }),
      },
      'nomic-embed-v1.5': {
        alias: 'nomic-embed-v1.5',
        description: 'Direct Hugging Face -hf cached embedding model with short 60s idle unload to keep VRAM free between indexing bursts.',
        source: 'huggingface',
        ggufPath: '',
        hfRepo: 'nomic-ai/nomic-embed-text-v1.5-GGUF',
        hfFile: 'nomic-embed-text-v1.5.Q8_0.gguf',
        hfQuant: 'Q8_0',
        sizeBytes: 146000000,
        architecture: 'Embedding · 137M',
        capabilities: ['embeddings'],
        keepAliveSec: 60,
        wrapper: {
          type: 'none',
        },
        llamaArgs: createDefaultLlamaArgs({
          ngl: 99,
          ctxSize: 8192,
          batchSize: 2048,
          ubatchSize: 2048,
          flashAttn: false,
          cacheTypeK: 'f16',
          cacheTypeV: 'f16',
          jinja: false,
          embeddings: true,
        }),
      },
    },
  };
}

export function sanitizeAlias(raw: string): string {
  const trimmed = raw.trim();
  if (!ALIAS_PATTERN.test(trimmed)) {
    throw new Error(
      'Model alias must start with an alphanumeric character and use only letters, numbers, dots, hyphens, underscores, or colons (max 80 chars).'
    );
  }
  return trimmed;
}

export function validateExtraArg(arg: string): string {
  const cleaned = arg.trim();
  if (!cleaned) return '';
  if (cleaned.includes('\0')) {
    throw new Error('CLI arguments cannot contain null bytes.');
  }
  if (cleaned.length > 4096) {
    throw new Error('Individual CLI argument exceeds 4096 character limit.');
  }
  return cleaned;
}

export function normalizeModelEntry(aliasKey: string, raw: Partial<ModelEntry>): ModelEntry {
  const alias = sanitizeAlias(raw.alias || aliasKey);
  const validCapabilities: ModelCapability[] = ['chat', 'tools', 'embeddings', 'vision', 'reasoning'];
  const capabilities: ModelCapability[] = Array.isArray(raw.capabilities)
    ? raw.capabilities.filter((c): c is ModelCapability => validCapabilities.includes(c as ModelCapability))
    : ['chat'];

  const source = raw.source === 'huggingface' ? 'huggingface' : 'local';
  const wrapperType =
    raw.wrapper?.type === 'numactl-interleave' || raw.wrapper?.type === 'taskset'
      ? raw.wrapper.type
      : 'none';

  const tasksetCores =
    wrapperType === 'taskset' && raw.wrapper?.tasksetCores && SAFE_CORES_PATTERN.test(raw.wrapper.tasksetCores.trim())
      ? raw.wrapper.tasksetCores.trim()
      : wrapperType === 'taskset'
        ? '0-15'
        : undefined;

  const rawArgs: Partial<LlamaServerArgs> = raw.llamaArgs || {};
  const overrideTensors = Array.isArray(rawArgs.overrideTensors)
    ? rawArgs.overrideTensors.map((t) => validateExtraArg(String(t))).filter(Boolean)
    : [];
  const extraArgs = Array.isArray(rawArgs.extraArgs)
    ? rawArgs.extraArgs.map((a) => validateExtraArg(String(a))).filter(Boolean)
    : typeof (rawArgs.extraArgs as unknown) === 'string'
      ? tokenizeCliArgs(String(rawArgs.extraArgs)).map((a) => validateExtraArg(a)).filter(Boolean)
      : [];

  return {
    alias,
    description: typeof raw.description === 'string' ? raw.description.slice(0, 500) : '',
    source,
    ggufPath: typeof raw.ggufPath === 'string' ? raw.ggufPath.trim() : '',
    hfRepo: typeof raw.hfRepo === 'string' && raw.hfRepo.trim() ? raw.hfRepo.trim() : undefined,
    hfFile: typeof raw.hfFile === 'string' && raw.hfFile.trim() ? raw.hfFile.trim() : undefined,
    hfQuant: typeof raw.hfQuant === 'string' && raw.hfQuant.trim() ? raw.hfQuant.trim() : undefined,
    sizeBytes: typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0
      ? Math.round(raw.sizeBytes)
      : undefined,
    architecture: typeof raw.architecture === 'string' && raw.architecture.trim()
      ? raw.architecture.trim().slice(0, 80)
      : undefined,
    capabilities: capabilities.length > 0 ? capabilities : (['chat'] as ModelCapability[]),
    keepAliveSec:
      typeof raw.keepAliveSec === 'number' && Number.isFinite(raw.keepAliveSec)
        ? Math.max(-1, Math.min(86400, Math.round(raw.keepAliveSec)))
        : 300,
    wrapper: tasksetCores ? { type: wrapperType, tasksetCores } : { type: wrapperType },
    llamaArgs: createDefaultLlamaArgs({
      ngl: typeof rawArgs.ngl === 'number' && Number.isFinite(rawArgs.ngl) ? Math.max(0, Math.min(999, Math.round(rawArgs.ngl))) : 99,
      ctxSize: typeof rawArgs.ctxSize === 'number' && Number.isFinite(rawArgs.ctxSize) ? Math.max(512, Math.min(2097152, Math.round(rawArgs.ctxSize))) : 32768,
      batchSize: typeof rawArgs.batchSize === 'number' && Number.isFinite(rawArgs.batchSize) ? Math.max(32, Math.min(65536, Math.round(rawArgs.batchSize))) : 2048,
      ubatchSize: typeof rawArgs.ubatchSize === 'number' && Number.isFinite(rawArgs.ubatchSize) ? Math.max(32, Math.min(65536, Math.round(rawArgs.ubatchSize))) : 512,
      parallel: typeof rawArgs.parallel === 'number' && Number.isFinite(rawArgs.parallel) ? Math.max(1, Math.min(64, Math.round(rawArgs.parallel))) : 1,
      threads: typeof rawArgs.threads === 'number' && Number.isFinite(rawArgs.threads) && rawArgs.threads > 0 ? Math.min(512, Math.round(rawArgs.threads)) : null,
      flashAttn: Boolean(rawArgs.flashAttn),
      cacheTypeK: rawArgs.cacheTypeK === 'f16' || rawArgs.cacheTypeK === 'q4_0' ? rawArgs.cacheTypeK : 'q8_0',
      cacheTypeV: rawArgs.cacheTypeV === 'f16' || rawArgs.cacheTypeV === 'q4_0' ? rawArgs.cacheTypeV : 'q8_0',
      jinja: rawArgs.jinja !== undefined ? Boolean(rawArgs.jinja) : true,
      embeddings: Boolean(rawArgs.embeddings),
      overrideTensors,
      ropeScaling: rawArgs.ropeScaling === 'linear' || rawArgs.ropeScaling === 'yarn' ? rawArgs.ropeScaling : 'none',
      ropeFreqBase: typeof rawArgs.ropeFreqBase === 'number' && Number.isFinite(rawArgs.ropeFreqBase) && rawArgs.ropeFreqBase > 0 ? rawArgs.ropeFreqBase : null,
      ropeFreqScale: typeof rawArgs.ropeFreqScale === 'number' && Number.isFinite(rawArgs.ropeFreqScale) && rawArgs.ropeFreqScale > 0 ? rawArgs.ropeFreqScale : null,
      yarnOrigCtx: typeof rawArgs.yarnOrigCtx === 'number' && Number.isFinite(rawArgs.yarnOrigCtx) && rawArgs.yarnOrigCtx > 0 ? Math.round(rawArgs.yarnOrigCtx) : null,
      draftModelPath: typeof rawArgs.draftModelPath === 'string' ? rawArgs.draftModelPath.trim() : '',
      draftMax: typeof rawArgs.draftMax === 'number' && Number.isFinite(rawArgs.draftMax) && rawArgs.draftMax > 0 ? Math.round(rawArgs.draftMax) : null,
      draftMin: typeof rawArgs.draftMin === 'number' && Number.isFinite(rawArgs.draftMin) && rawArgs.draftMin >= 0 ? Math.round(rawArgs.draftMin) : null,
      draftNgl: typeof rawArgs.draftNgl === 'number' && Number.isFinite(rawArgs.draftNgl) && rawArgs.draftNgl >= 0 ? Math.round(rawArgs.draftNgl) : null,
      extraArgs,
    }),
  };
}

export function normalizeConfig(parsed: Partial<DaemonConfig>): DaemonConfig {
  const defaults = createDefaultConfig();
  const models: Record<string, ModelEntry> = {};

  if (parsed.models && typeof parsed.models === 'object') {
    for (const [key, value] of Object.entries(parsed.models)) {
      if (value && typeof value === 'object') {
        const entry = normalizeModelEntry(key, value);
        models[entry.alias] = entry;
      }
    }
  }

  const upstreamPort =
    typeof parsed.upstreamPort === 'number' && parsed.upstreamPort >= 1024 && parsed.upstreamPort <= 65535
      ? Math.round(parsed.upstreamPort)
      : defaults.upstreamPort;

  const executionMode =
    parsed.executionMode === 'live' || parsed.executionMode === 'harness' || parsed.executionMode === 'auto'
      ? parsed.executionMode
      : defaults.executionMode;

  return {
    version: 1,
    listenHost: '127.0.0.1',
    upstreamPort,
    llamaServerBin:
      typeof parsed.llamaServerBin === 'string' && parsed.llamaServerBin.trim()
        ? validateLlamaBinaryName(parsed.llamaServerBin.trim())
        : defaults.llamaServerBin,
    modelsDir:
      typeof parsed.modelsDir === 'string' && parsed.modelsDir.trim()
        ? parsed.modelsDir.trim()
        : defaults.modelsDir,
    defaultKeepAliveSec:
      typeof parsed.defaultKeepAliveSec === 'number' && Number.isFinite(parsed.defaultKeepAliveSec)
        ? Math.max(-1, Math.min(86400, Math.round(parsed.defaultKeepAliveSec)))
        : defaults.defaultKeepAliveSec,
    healthCheckTimeoutMs:
      typeof parsed.healthCheckTimeoutMs === 'number' && Number.isFinite(parsed.healthCheckTimeoutMs)
        ? Math.max(5000, Math.min(600000, Math.round(parsed.healthCheckTimeoutMs)))
        : defaults.healthCheckTimeoutMs,
    healthPollIntervalMs:
      typeof parsed.healthPollIntervalMs === 'number' && Number.isFinite(parsed.healthPollIntervalMs)
        ? Math.max(100, Math.min(5000, Math.round(parsed.healthPollIntervalMs)))
        : defaults.healthPollIntervalMs,
    gracefulStopTimeoutMs:
      typeof parsed.gracefulStopTimeoutMs === 'number' && Number.isFinite(parsed.gracefulStopTimeoutMs)
        ? Math.max(1000, Math.min(60000, Math.round(parsed.gracefulStopTimeoutMs)))
        : defaults.gracefulStopTimeoutMs,
    executionMode,
    models,
  };
}

export function serializeConfigYaml(config: DaemonConfig): string {
  const header = [
    '# Llamad — Config-driven llama.cpp model registry',
    '# Maps model aliases to exact llama-server flags, wrappers, and idle keep_alive timeouts.',
    '',
  ].join('\n');
  return header + YAML.stringify(config, { lineWidth: 110 });
}

export function loadConfigFromDisk(): DaemonConfig {
  if (!fs.existsSync(CONFIG_FILE_PATH)) {
    const initial = createDefaultConfig();
    saveConfigToDisk(initial);
    return initial;
  }
  const raw = fs.readFileSync(CONFIG_FILE_PATH, 'utf8');
  const parsed = YAML.parse(raw) as Partial<DaemonConfig>;
  return normalizeConfig(parsed || {});
}

export function saveConfigToDisk(config: DaemonConfig): string {
  const normalized = normalizeConfig(config);
  const yamlText = serializeConfigYaml(normalized);
  fs.writeFileSync(CONFIG_FILE_PATH, yamlText, 'utf8');
  return yamlText;
}

export function loadRawYamlFromDisk(): string {
  if (!fs.existsSync(CONFIG_FILE_PATH)) {
    const initial = createDefaultConfig();
    return saveConfigToDisk(initial);
  }
  return fs.readFileSync(CONFIG_FILE_PATH, 'utf8');
}

export function parseAndSaveRawYaml(rawYaml: string): { config: DaemonConfig; yaml: string } {
  const parsed = YAML.parse(rawYaml);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('YAML document must parse to an object.');
  }
  const normalized = normalizeConfig(parsed as Partial<DaemonConfig>);
  const canonicalYaml = saveConfigToDisk(normalized);
  return { config: normalized, yaml: canonicalYaml };
}

/**
 * Resolves a local GGUF path cleanly: supports ~/ expansion, paths relative to cwd,
 * paths relative to $HOME (e.g. `.llm/Base_Models/model.gguf`), and paths relative to modelsDir.
 */
export function resolveLocalModelPath(rawPath: string, modelsDir?: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';

  const expanded =
    trimmed === '~'
      ? os.homedir()
      : trimmed.startsWith('~/')
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;

  if (path.isAbsolute(expanded)) {
    return expanded;
  }

  const candidates = [
    path.resolve(process.cwd(), expanded),
    path.resolve(os.homedir(), expanded),
  ];
  if (modelsDir) {
    const resolvedModelsDir = modelsDir.startsWith('~/')
      ? path.join(os.homedir(), modelsDir.slice(2))
      : path.resolve(process.cwd(), modelsDir);
    candidates.push(path.resolve(resolvedModelsDir, expanded));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return expanded;
}

/**
 * Builds an exact, shell-free argv array for spawning llama-server (with optional numactl/taskset wrapper).
 */
export function buildLlamaServerCommand(
  config: DaemonConfig,
  model: ModelEntry,
  portOverride?: number
): { bin: string; args: string[]; fullArgv: string[] } {
  const port = portOverride ?? config.upstreamPort;
  const a = model.llamaArgs;
  const passthrough = filterProxyManagedFlags(a.extraArgs);
  const llamaArgs: string[] = [];

  if (!hasExplicitFlag(passthrough, ['-m', '--model', '-hf', '--hf-repo', '-hfr'])) {
    if (model.source === 'huggingface' && model.hfRepo) {
      const hfSpec = model.hfQuant ? `${model.hfRepo}:${model.hfQuant}` : model.hfRepo;
      llamaArgs.push('-hf', hfSpec);
    } else if (model.ggufPath) {
      llamaArgs.push('-m', resolveLocalModelPath(model.ggufPath, config.modelsDir));
    }
  }

  if (!hasExplicitFlag(passthrough, ['-a', '--alias'])) {
    llamaArgs.push('--alias', model.alias);
  }

  // Always controlled by proxy so /health and forwarding target the right loopback socket
  llamaArgs.push('--host', '127.0.0.1', '--port', String(port));

  if (!hasExplicitFlag(passthrough, ['-ngl', '--n-gpu-layers', '--gpu-layers'])) {
    llamaArgs.push('-ngl', String(a.ngl));
  }
  if (!hasExplicitFlag(passthrough, ['-c', '--ctx-size'])) {
    llamaArgs.push('-c', String(a.ctxSize));
  }
  if (!hasExplicitFlag(passthrough, ['-b', '--batch-size'])) {
    llamaArgs.push('-b', String(a.batchSize));
  }
  if (!hasExplicitFlag(passthrough, ['-ub', '--ubatch-size'])) {
    llamaArgs.push('-ub', String(a.ubatchSize));
  }
  if (!hasExplicitFlag(passthrough, ['-np', '--parallel'])) {
    llamaArgs.push('-np', String(a.parallel));
  }

  if (a.threads !== null && !hasExplicitFlag(passthrough, ['-t', '--threads'])) {
    llamaArgs.push('-t', String(a.threads));
  }

  if (a.flashAttn && !hasExplicitFlag(passthrough, ['-fa', '--flash-attn'])) {
    llamaArgs.push('-fa', 'on');
  }

  if (a.cacheTypeK !== 'f16' && !hasExplicitFlag(passthrough, ['-ctk', '--cache-type-k'])) {
    llamaArgs.push('-ctk', a.cacheTypeK);
  }
  if (a.cacheTypeV !== 'f16' && !hasExplicitFlag(passthrough, ['-ctv', '--cache-type-v'])) {
    llamaArgs.push('-ctv', a.cacheTypeV);
  }

  if (a.jinja && !hasExplicitFlag(passthrough, ['--jinja', '--no-jinja'])) {
    llamaArgs.push('--jinja');
  }

  if (a.embeddings && !hasExplicitFlag(passthrough, ['--embedding', '--embeddings'])) {
    llamaArgs.push('--embedding');
  }

  for (const rule of a.overrideTensors) {
    if (rule.trim()) {
      llamaArgs.push('--override-tensor', rule.trim());
    }
  }

  if (a.ropeScaling !== 'none' && !hasExplicitFlag(passthrough, ['--rope-scaling'])) {
    llamaArgs.push('--rope-scaling', a.ropeScaling);
  }
  if (a.ropeFreqBase !== null && !hasExplicitFlag(passthrough, ['--rope-freq-base'])) {
    llamaArgs.push('--rope-freq-base', String(a.ropeFreqBase));
  }
  if (a.ropeFreqScale !== null && !hasExplicitFlag(passthrough, ['--rope-freq-scale'])) {
    llamaArgs.push('--rope-freq-scale', String(a.ropeFreqScale));
  }
  if (a.ropeScaling === 'yarn' && a.yarnOrigCtx !== null && !hasExplicitFlag(passthrough, ['--yarn-orig-ctx'])) {
    llamaArgs.push('--yarn-orig-ctx', String(a.yarnOrigCtx));
  }

  if (a.draftModelPath && !hasExplicitFlag(passthrough, ['-md', '--model-draft'])) {
    llamaArgs.push('--model-draft', resolveLocalModelPath(a.draftModelPath, config.modelsDir));
    if (a.draftMax !== null && !hasExplicitFlag(passthrough, ['--draft-max'])) {
      llamaArgs.push('--draft-max', String(a.draftMax));
    }
    if (a.draftMin !== null && !hasExplicitFlag(passthrough, ['--draft-min'])) {
      llamaArgs.push('--draft-min', String(a.draftMin));
    }
    if (a.draftNgl !== null && !hasExplicitFlag(passthrough, ['-ngld', '--n-gpu-layers-draft'])) {
      llamaArgs.push('-ngld', String(a.draftNgl));
    }
  }

  // Pass through every arbitrary llama.cpp flag verbatim (e.g. --n-cpu-moe, --cpu-moe, --fit, --reasoning-format, etc.)
  for (const extra of passthrough) {
    llamaArgs.push(extra);
  }

  // Always enforce allowlisted executable name (no arbitrary shell execution)
  const llamaBin = validateLlamaBinaryName(config.llamaServerBin);

  if (model.wrapper.type === 'numactl-interleave') {
    const args = ['--interleave=all', llamaBin, ...llamaArgs];
    return { bin: 'numactl', args, fullArgv: ['numactl', ...args] };
  }

  if (model.wrapper.type === 'taskset') {
    const cores =
      model.wrapper.tasksetCores && SAFE_CORES_PATTERN.test(model.wrapper.tasksetCores)
        ? model.wrapper.tasksetCores
        : '0-15';
    const args = ['-c', cores, llamaBin, ...llamaArgs];
    return { bin: 'taskset', args, fullArgv: ['taskset', ...args] };
  }

  return { bin: llamaBin, args: llamaArgs, fullArgv: [llamaBin, ...llamaArgs] };
}

export function validateLlamaBinaryName(bin: string): string {
  const cleaned = bin.trim();
  const base = path.basename(cleaned);
  if (base !== 'llama-server' && base !== 'llama-server.exe') {
    throw new Error('Configured binary must point to llama-server or llama-server.exe.');
  }
  return cleaned;
}

export function formatShellPreview(argv: string[]): string {
  return formatCliArgv(argv);
}

/**
 * Exports the registry in llama-swap compatible YAML format for drop-in Go proxy usage.
 */
export function exportLlamaSwapYaml(config: DaemonConfig): string {
  const modelsSection: Record<string, { cmd: string; ttl: number; proxy?: string }> = {};

  for (const model of Object.values(config.models)) {
    const built = buildLlamaServerCommand(config, model, config.upstreamPort);
    const cmdTokens = built.fullArgv.map((tok, i) =>
      i > 0 && built.fullArgv[i - 1] === '--port' ? '${PORT}' : tok
    );
    modelsSection[model.alias] = {
      cmd: formatShellPreview(cmdTokens),
      ttl: model.keepAliveSec > 0 ? model.keepAliveSec : 0,
    };
  }

  const doc = {
    healthCheckTimeout: Math.round(config.healthCheckTimeoutMs / 1000),
    logLevel: 'info',
    models: modelsSection,
  };

  return (
    '# Exported from Llamad — drop-in llama-swap configuration\n' +
    '# Run with: llama-swap -config llama-swap.yaml -listen 127.0.0.1:8080\n\n' +
    YAML.stringify(doc, { lineWidth: 120 })
  );
}

export function exportSystemdUnit(config: DaemonConfig): string {
  return `[Unit]
Description=Llamad llama.cpp Model Wrapper & OpenAI Proxy
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/llamad
Environment=PORT=3000
Environment=LLAMA_SERVER_BIN=${config.llamaServerBin}
Environment=MODELS_DIR=${config.modelsDir}
ExecStart=/usr/bin/env node /opt/llamad/server.ts
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
`;
}
