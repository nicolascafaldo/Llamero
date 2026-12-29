import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DaemonConfig,
  HostEnvironmentInfo,
  HostTelemetrySnapshot,
  KvCacheType,
  LlamaServerArgs,
  ModelEntry,
} from '../shared/types.ts';
import { resolveLocalModelPath } from './configStore.ts';
import {
  readGgufModelMetadata,
  type GgufModelMetadata,
} from './ggufSecurityScanner.ts';
import {
  filterPrimaryComputeGpus,
  type LlamaDeviceProbeResult,
} from './telemetry.ts';

export interface DraftModelCandidate {
  alias: string;
  ggufPath: string;
  sizeGb: number;
  familyMatch: boolean;
  estimatedSpeedup: string;
  reason: string;
  recommendedDraftMax: number;
  recommendedDraftNgl: number;
}

export interface AutoTuneRecommendation {
  detectedGpuName: string | null;
  gpuCount: number;
  totalVramGb: number;
  freeVramGb: number;
  totalRamGb: number;
  freeRamGb: number;
  estimatedModelGb: number;
  estimatedKvGb: number;
  estimatedTotalGb: number;
  estimatedVramUsageGb: number;
  estimatedRamSpillGb: number;
  totalLayers: number | null;
  offloadedLayers: number | null;
  isMoe: boolean;
  nCpuMoe: number | null;
  recommendedThreads: number | null;
  fitStatus: 'full-gpu' | 'partial-gpu' | 'cpu-only';
  llamaArgsPatch: Partial<LlamaServerArgs>;
  recommendedExtraArgs: string[];
  stripExtraFlags: string[];
  draftCandidates: DraftModelCandidate[];
  reasoning: string[];
}

export interface AutoTuneRuntimeContext {
  llamaDeviceProbe?: LlamaDeviceProbeResult | null;
  hasActiveLoadedModel?: boolean;
  physicalCoresOverride?: number;
  ggufMetadataOverride?: GgufModelMetadata | null;
}

const KNOWN_FAMILIES = [
  'qwen3.5',
  'qwen3',
  'qwen2.5',
  'qwen2',
  'qwen',
  'llama-3.3',
  'llama-3.2',
  'llama-3.1',
  'llama-3',
  'llama3',
  'deepseek-r1',
  'deepseek-coder',
  'deepseek',
  'gemma-3',
  'gemma-2',
  'gemma',
  'mistral',
  'mixtral',
  'codestral',
  'phi-4',
  'phi-3',
  'phi',
  'granite',
  'gpt-oss',
  'starcoder',
  'glm',
];

const BASE_CONFLICTING_FLAGS = [
  '-ngl',
  '--n-gpu-layers',
  '--gpu-layers',
  '-c',
  '--ctx-size',
  '-b',
  '--batch-size',
  '-ub',
  '--ubatch-size',
  '-t',
  '--threads',
  '-fa',
  '--flash-attn',
  '-ctk',
  '--cache-type-k',
  '-ctv',
  '--cache-type-v',
  '-fit',
  '--fit',
  '-fitt',
  '--fit-target',
  '-fitc',
  '--fit-ctx',
  '-cmoe',
  '--cpu-moe',
  '-ncmoe',
  '--n-cpu-moe',
  '-nkvo',
  '--no-kv-offload',
];

function detectModelFamily(text: string): string | null {
  const lower = text.toLowerCase();
  for (const fam of KNOWN_FAMILIES) {
    if (lower.includes(fam)) return fam;
  }
  return null;
}

/**
 * Detects physical CPU core count so partial-GPU / CPU-spill inference uses optimal
 * memory-bandwidth threading instead of thrashing SMT hyperthreads.
 */
export function detectPhysicalCpuCores(logicalCount: number, arch?: string): number {
  const safeLogical = Math.max(1, Math.round(logicalCount || os.cpus().length || 4));
  if (process.platform === 'linux') {
    try {
      const cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
      const cores = new Set<string>();
      let curPhys = '0';
      let curCore: string | null = null;
      for (const line of cpuinfo.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
          if (curCore !== null) {
            cores.add(`${curPhys}:${curCore}`);
            curCore = null;
          }
          continue;
        }
        const physMatch = trimmed.match(/^physical id\s*:\s*(\d+)/i);
        if (physMatch) curPhys = physMatch[1];
        const coreMatch = trimmed.match(/^core id\s*:\s*(\d+)/i);
        if (coreMatch) curCore = coreMatch[1];
      }
      if (curCore !== null) {
        cores.add(`${curPhys}:${curCore}`);
      }
      if (cores.size > 0 && cores.size <= safeLogical) {
        return cores.size;
      }
    } catch {
      // fall through to heuristic
    }
  }

  const effectiveArch = (arch || process.arch || '').toLowerCase();
  if (effectiveArch === 'arm64' || effectiveArch === 'aarch64') {
    return Math.max(2, Math.min(safeLogical, Math.round(safeLogical * 0.75)));
  }
  if (safeLogical >= 8) {
    return Math.max(4, Math.floor(safeLogical / 2));
  }
  return Math.max(1, safeLogical);
}

/**
 * Measures a local GGUF model's exact disk size (summing all shards if split like `-00001-of-00005.gguf`)
 * and parses its architectural metadata header when present.
 */
function measureModelSizeAndMetadata(
  model: Pick<ModelEntry, 'alias' | 'ggufPath' | 'hfRepo' | 'hfQuant'> & { sizeBytes?: number },
  modelsDir: string,
  metaOverride?: GgufModelMetadata | null
): {
  sizeGb: number;
  exact: boolean;
  shardCount: number;
  metadata: GgufModelMetadata | null;
} {
  let metadata: GgufModelMetadata | null = metaOverride ?? null;

  if (model.ggufPath) {
    try {
      const resolved = resolveLocalModelPath(model.ggufPath, modelsDir);
      if (fs.existsSync(resolved)) {
        if (!metadata) {
          metadata = readGgufModelMetadata(resolved);
        }

        // Handle multi-shard split GGUFs: foo-00001-of-00005.gguf
        const dir = path.dirname(resolved);
        const base = path.basename(resolved);
        const splitMatch = base.match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i);
        if (splitMatch) {
          const prefix = splitMatch[1];
          const totalShards = Number.parseInt(splitMatch[3], 10);
          if (totalShards > 1 && totalShards <= 256) {
            let totalBytes = 0;
            let foundShards = 0;
            for (let i = 1; i <= totalShards; i++) {
              const shardName = `${prefix}-${String(i).padStart(5, '0')}-of-${String(totalShards).padStart(5, '0')}.gguf`;
              const shardPath = path.join(dir, shardName);
              if (fs.existsSync(shardPath)) {
                const st = fs.statSync(shardPath);
                if (st.isFile() && st.size > 0) {
                  totalBytes += st.size;
                  foundShards++;
                }
              }
            }
            if (totalBytes > 0) {
              // If only some shards exist locally, extrapolate to full split size
              const effectiveBytes =
                foundShards < totalShards && foundShards > 0
                  ? Math.round((totalBytes / foundShards) * totalShards)
                  : totalBytes;
              return {
                sizeGb: Number((effectiveBytes / 1024 ** 3).toFixed(2)),
                exact: foundShards === totalShards,
                shardCount: totalShards,
                metadata,
              };
            }
          }
        }

        const stat = fs.statSync(resolved);
        if (stat.isFile() && stat.size > 0) {
          return {
            sizeGb: Number((stat.size / 1024 ** 3).toFixed(2)),
            exact: true,
            shardCount: 1,
            metadata,
          };
        }
      }
    } catch {
      // fall through to sizeBytes or heuristic
    }
  }

  if (typeof model.sizeBytes === 'number' && Number.isFinite(model.sizeBytes) && model.sizeBytes > 0) {
    return {
      sizeGb: Number((model.sizeBytes / 1024 ** 3).toFixed(2)),
      exact: true,
      shardCount: 1,
      metadata,
    };
  }

  const combined = `${model.alias || ''} ${model.ggufPath || ''} ${model.hfRepo || ''} ${model.hfQuant || ''}`.toLowerCase();
  const paramMatch = combined.match(/(\d+(?:\.\d+)?)\s*b\b/);
  const paramsB = paramMatch ? Number.parseFloat(paramMatch[1]) : 8;

  let bytesPerParam = 0.6; // Q4_K_M default
  if (/\b(f16|fp16|bf16)\b/.test(combined)) bytesPerParam = 2.05;
  else if (/\bq8_0\b/.test(combined)) bytesPerParam = 1.08;
  else if (/\bq6_k\b/.test(combined)) bytesPerParam = 0.84;
  else if (/\bq5_k/.test(combined)) bytesPerParam = 0.72;
  else if (/\b(q4_k|iq4|q4_0|mxfp4)\b/.test(combined)) bytesPerParam = 0.58;
  else if (/\b(q3_k|iq3)\b/.test(combined)) bytesPerParam = 0.46;
  else if (/\b(q2_k|iq2)\b/.test(combined)) bytesPerParam = 0.35;

  return {
    sizeGb: Number(Math.max(0.4, paramsB * bytesPerParam).toFixed(2)),
    exact: false,
    shardCount: 1,
    metadata,
  };
}

function kvBytesPerElement(t: KvCacheType): number {
  if (t === 'f32') return 4.0;
  if (t === 'f16' || t === 'bf16') return 2.0;
  if (t === 'q8_0') return 1.0625; // 34 bytes / 32 elements
  if (t === 'q5_1') return 0.75;
  if (t === 'q5_0') return 0.6875;
  if (t === 'q4_1') return 0.625;
  return 0.5625; // q4_0 / iq4_nl
}

/**
 * Computes exact KV cache footprint in GB when GGUF architectural dimensions are known,
 * falling back to a realistic GQA size-based heuristic otherwise.
 */
export function estimateKvGb(
  modelSizeGb: number,
  ctxSize: number,
  parallel: number,
  cacheTypeK: KvCacheType,
  cacheTypeV: KvCacheType,
  metadata?: GgufModelMetadata | null
): number {
  // `ctxSize` is the TOTAL llama-server `-c` (shared across `-np` slots), so KV scales with it directly.
  void parallel;

  if (metadata && (metadata.kvLayerCount || metadata.blockCount) && metadata.headCountKv) {
    const kvLayers = metadata.kvLayerCount ?? metadata.blockCount ?? 32;
    const defaultHeadDim =
      metadata.embeddingLength && metadata.headCount
        ? Math.max(32, Math.round(metadata.embeddingLength / metadata.headCount))
        : 128;
    const keyDim = metadata.keyLength ?? defaultHeadDim;
    const valDim = metadata.valueLength ?? defaultHeadDim;
    const bytesPerToken =
      kvLayers *
      metadata.headCountKv *
      (keyDim * kvBytesPerElement(cacheTypeK) + valDim * kvBytesPerElement(cacheTypeV));
    const totalBytes = ctxSize * bytesPerToken;
    return Number((totalBytes / 1024 ** 3).toFixed(2));
  }

  const avgRatioToF16 = (kvBytesPerElement(cacheTypeK) + kvBytesPerElement(cacheTypeV)) / 4.0;
  // Rough GQA KV footprint at f16: ~0.045 GB per 1K tokens for a ~20GB (32B Q4) model
  const baseGbPer1k = Math.max(0.014, Math.min(0.14, 0.016 + modelSizeGb * 0.002));
  return Number(((ctxSize / 1024) * baseGbPer1k * avgRatioToF16).toFixed(2));
}

function clampContextCandidates(candidates: number[], nativeContextLength: number | null): number[] {
  if (!nativeContextLength || nativeContextLength < 2048) {
    return candidates;
  }
  const filtered = candidates.filter((c) => c <= nativeContextLength);
  if (filtered.length === 0) {
    return [Math.max(2048, Math.floor(nativeContextLength / 1024) * 1024)];
  }
  return filtered;
}

export function computeAutoTuneRecommendation(
  target: Pick<ModelEntry, 'alias' | 'ggufPath' | 'hfRepo' | 'hfQuant'> & {
    parallel?: number;
    sizeBytes?: number;
    source?: ModelEntry['source'];
  },
  config: DaemonConfig,
  telemetry: HostTelemetrySnapshot,
  hostInfo: HostEnvironmentInfo,
  runtimeContext?: AutoTuneRuntimeContext
): AutoTuneRecommendation {
  const reasoning: string[] = [];
  const parallel = Math.max(1, target.parallel || 1);
  const {
    sizeGb: estimatedModelGb,
    exact,
    shardCount,
    metadata,
  } = measureModelSizeAndMetadata(target, config.modelsDir, runtimeContext?.ggufMetadataOverride);

  reasoning.push(
    exact
      ? `Measured GGUF weight size on disk: ${estimatedModelGb} GB${shardCount > 1 ? ` (${shardCount} shards)` : ''}.`
      : `Estimated weight size from model name/quant: ~${estimatedModelGb} GB${shardCount > 1 ? ` (${shardCount} shards)` : ''}.`
  );

  const totalLayers = metadata?.blockCount ?? null;
  const isMoe = Boolean(metadata?.expertCount && metadata.expertCount > 1);
  if (metadata && totalLayers) {
    const archLabel = metadata.architecture || 'transformer';
    const kvNote =
      metadata.kvLayerCount && metadata.kvLayerCount < totalLayers
        ? `, ${metadata.kvLayerCount} KV attention layers (hybrid)`
        : metadata.headCountKv
          ? `, ${metadata.headCountKv} KV heads`
          : '';
    const moeNote = isMoe
      ? `, MoE (${metadata.expertCount} experts${metadata.expertUsedCount ? `, ${metadata.expertUsedCount} active` : ''})`
      : ', dense';
    reasoning.push(
      `GGUF architecture: ${archLabel} (${totalLayers} layers${moeNote}${kvNote}${metadata.contextLength ? `, native ctx ${metadata.contextLength.toLocaleString()}` : ''}).`
    );
  }

  // Prefer live `llama-server --list-devices` probe (exact devices & VRAM visible to llama.cpp),
  // falling back cleanly to OS telemetry GPUs. Filter out tiny iGPUs when discrete GPUs exist.
  const llamaProbe = runtimeContext?.llamaDeviceProbe ?? null;
  const recommendedExtraArgs: string[] = [];
  const stripExtraFlags = [...BASE_CONFLICTING_FLAGS];

  interface NormalizedGpu {
    id?: string;
    name: string;
    vramTotalMb: number;
    vramFreeMb: number;
  }

  let effectiveGpus: NormalizedGpu[] = [];
  let pinDeviceIds: string[] | null = null;

  if (llamaProbe && llamaProbe.probed && llamaProbe.devices.length > 0) {
    const { primary, excludedTiny } = filterPrimaryComputeGpus(llamaProbe.devices);
    effectiveGpus = primary.map((d) => ({
      id: d.id,
      name: d.name,
      vramTotalMb: d.vramTotalMb,
      vramFreeMb: d.vramFreeMb,
    }));
    if (excludedTiny.length > 0 && primary.length > 0) {
      pinDeviceIds = primary.map((d) => d.id);
      recommendedExtraArgs.push('--device', pinDeviceIds.join(','));
      stripExtraFlags.push('-dev', '--device');
      reasoning.push(
        `Ignored low-VRAM integrated GPU (${excludedTiny.map((d) => `${d.name} ${(d.vramTotalMb / 1024).toFixed(1)} GB`).join(', ')}) and pinned --device ${pinDeviceIds.join(',')} so llama-server uses dedicated VRAM.`
      );
    }
  } else {
    const rawTelemetryGpus = telemetry.gpus || [];
    const { primary } = filterPrimaryComputeGpus(rawTelemetryGpus);
    effectiveGpus = primary.map((g) => ({
      name: g.name,
      vramTotalMb: g.vramTotalMb || 0,
      vramFreeMb: Math.max(0, (g.vramTotalMb || 0) - (g.vramUsedMb || 0)),
    }));

    if (llamaProbe && llamaProbe.probed && llamaProbe.devices.length === 0 && effectiveGpus.length > 0) {
      reasoning.push(
        `Warning: OS detected ${effectiveGpus.map((g) => g.name).join(' + ')}, but \`llama-server --list-devices\` reported no GPU compute backend. Check Settings → Compute Backend to build Vulkan/ROCm/CUDA support.`
      );
    }
  }

  const gpuCount = effectiveGpus.length;
  const totalVramGb = Number(
    (effectiveGpus.reduce((sum, g) => sum + g.vramTotalMb, 0) / 1024).toFixed(1)
  );
  const freeVramGb = Number(
    (effectiveGpus.reduce((sum, g) => sum + g.vramFreeMb, 0) / 1024).toFixed(1)
  );
  const detectedGpuName =
    gpuCount > 0 ? effectiveGpus.map((g) => g.name).join(' + ') : null;

  // Compute real VRAM budget available for llama-server (weights + KV + compute graph).
  // Reserve ~5.5% (0.65–1.25 GB) for display compositor & driver overhead, targeting ~90–94% VRAM utilization.
  const safetyMarginGb =
    gpuCount > 0 ? Number(Math.max(0.65, Math.min(1.25, totalVramGb * 0.055)).toFixed(2)) : 0;
  const idealUsableVramGb = gpuCount > 0 ? Math.max(0, totalVramGb - safetyMarginGb) : 0;
  const hasActiveLoadedModel = Boolean(runtimeContext?.hasActiveLoadedModel);
  const usableForLlamaGb =
    gpuCount > 0
      ? Number(
          (
            !hasActiveLoadedModel && freeVramGb > totalVramGb * 0.55
              ? Math.min(idealUsableVramGb, Math.max(0, freeVramGb - 0.35))
              : idealUsableVramGb
          ).toFixed(2)
        )
      : 0;

  const computeGraphGb = Number(
    Math.min(0.85, Math.max(0.35, 0.3 + estimatedModelGb * 0.014)).toFixed(2)
  );
  const vramForWeightsAndKvGb = Number(Math.max(0, usableForLlamaGb - computeGraphGb).toFixed(2));
  const usableRamGb = Math.max(hostInfo.freeMemGb, Number((hostInfo.totalMemGb * 0.78).toFixed(1)));
  const physicalCores =
    runtimeContext?.physicalCoresOverride ??
    detectPhysicalCpuCores(hostInfo.cpuCount, hostInfo.arch);

  let fitStatus: AutoTuneRecommendation['fitStatus'] = 'cpu-only';
  let ngl: LlamaServerArgs['ngl'] = 0;
  let offloadedLayers: number | null = 0;
  let nCpuMoe: number | null = null;
  let recommendedThreads: number | null = null;
  let cacheTypeK: KvCacheType = 'q8_0';
  let cacheTypeV: KvCacheType = 'q8_0';
  let ctxSize = 8192 * parallel;
  let flashAttn: 'on' | 'auto' = 'auto';
  let batchSize = 512;
  let ubatchSize = 256;
  let estimatedVramUsageGb = 0;
  let estimatedRamSpillGb = estimatedModelGb;

  const nativeCtx = metadata?.contextLength ?? null;
  const fullGpuCtxCandidates = clampContextCandidates(
    [131072, 65536, 32768, 16384, 8192, 4096],
    nativeCtx
  );
  const partialGpuCtxCandidates = clampContextCandidates(
    [32768, 16384, 8192, 4096],
    nativeCtx
  );

  if (gpuCount > 0 && usableForLlamaGb >= 2.0) {
    flashAttn = 'on';
    cacheTypeK = 'q8_0';
    cacheTypeV = 'q8_0';

    const minSlotCtx = fullGpuCtxCandidates[fullGpuCtxCandidates.length - 1] || 4096;
    const minKvGb = estimateKvGb(
      estimatedModelGb,
      minSlotCtx * parallel,
      parallel,
      cacheTypeK,
      cacheTypeV,
      metadata
    );
    const vramAfterWeights = vramForWeightsAndKvGb - estimatedModelGb;

    if (vramAfterWeights >= Math.max(0.45, minKvGb)) {
      // =========================================================================
      // 1. FULL GPU OFFLOAD
      // =========================================================================
      fitStatus = 'full-gpu';
      ngl = 999;
      offloadedLayers = totalLayers;
      batchSize = usableForLlamaGb >= 12 ? 2048 : 1024;
      ubatchSize = usableForLlamaGb >= 12 ? 512 : 256;
      recommendedThreads = null;

      ctxSize = minSlotCtx * parallel;
      for (const perSlot of fullGpuCtxCandidates) {
        const kv = estimateKvGb(
          estimatedModelGb,
          perSlot * parallel,
          parallel,
          cacheTypeK,
          cacheTypeV,
          metadata
        );
        if (kv <= vramAfterWeights * 0.9) {
          ctxSize = perSlot * parallel;
          break;
        }
      }

      const chosenKvGb = estimateKvGb(
        estimatedModelGb,
        ctxSize,
        parallel,
        cacheTypeK,
        cacheTypeV,
        metadata
      );
      estimatedVramUsageGb = Number(
        Math.min(totalVramGb, estimatedModelGb + chosenKvGb + computeGraphGb).toFixed(2)
      );
      estimatedRamSpillGb = 0;

      reasoning.push(
        `Detected ${detectedGpuName} (${totalVramGb} GB VRAM, ~${usableForLlamaGb} GB usable). Full GPU offload (-ngl 999) fits cleanly (~${estimatedVramUsageGb} GB VRAM used).`
      );
      reasoning.push(
        `Selected ctx-size=${ctxSize.toLocaleString()}${parallel > 1 ? ` (${(ctxSize / parallel).toLocaleString()} per slot)` : ''} with Flash Attention + ${cacheTypeK}/${cacheTypeV} KV quantization (parallel=${parallel}).`
      );
    } else {
      // =========================================================================
      // 2. PARTIAL GPU OFFLOAD (Maximize VRAM to ~90–94%, spill excess to RAM)
      // =========================================================================
      fitStatus = 'partial-gpu';
      batchSize = 1024;
      ubatchSize = usableForLlamaGb >= 10 ? 512 : 256;
      recommendedThreads = Math.max(2, Math.min(physicalCores, 32));

      if (isMoe && totalLayers) {
        // --- 2A. MoE Partial Offload: Keep 100% attention/KV + as many MoE layers as fit on GPU ---
        const denseLayers = metadata?.leadingDenseBlockCount ?? 0;
        const moeLayers = Math.max(1, totalLayers - denseLayers);
        const expertFraction =
          metadata?.expertWeightFraction ??
          ((metadata?.expertCount ?? 8) >= 32
            ? 0.88
            : (metadata?.expertCount ?? 8) >= 8
              ? 0.8
              : 0.7);
        const nonExpertGb = estimatedModelGb * (1 - expertFraction);
        const totalExpertGb = estimatedModelGb * expertFraction;
        const perMoeLayerExpertGb = totalExpertGb / moeLayers;

        // Choose context size so KV cache stays <= ~22% of VRAM budget (max ~2.6 GB)
        const kvBudgetGb = Math.min(2.6, Math.max(0.5, vramForWeightsAndKvGb * 0.22));
        ctxSize = (partialGpuCtxCandidates[partialGpuCtxCandidates.length - 1] || 4096) * parallel;
        for (const perSlot of partialGpuCtxCandidates) {
          const kv = estimateKvGb(
            estimatedModelGb,
            perSlot * parallel,
            parallel,
            cacheTypeK,
            cacheTypeV,
            metadata
          );
          if (kv <= kvBudgetGb) {
            ctxSize = perSlot * parallel;
            break;
          }
        }
        const chosenKvGb = estimateKvGb(
          estimatedModelGb,
          ctxSize,
          parallel,
          cacheTypeK,
          cacheTypeV,
          metadata
        );

        const vramForMoeExpertsGb = vramForWeightsAndKvGb - nonExpertGb - chosenKvGb;

        if (moeLayers > 1 && vramForMoeExpertsGb >= perMoeLayerExpertGb) {
          const gpuMoeLayers = Math.min(
            moeLayers - 1,
            Math.max(1, Math.floor(vramForMoeExpertsGb / perMoeLayerExpertGb))
          );
          nCpuMoe = Math.max(1, moeLayers - gpuMoeLayers);
          ngl = 999;
          offloadedLayers = totalLayers;
          recommendedExtraArgs.push('--n-cpu-moe', String(nCpuMoe), '--fit', 'off');

          const weightsOnGpuGb = nonExpertGb + gpuMoeLayers * perMoeLayerExpertGb;
          estimatedVramUsageGb = Number(
            Math.min(totalVramGb, weightsOnGpuGb + chosenKvGb + computeGraphGb).toFixed(2)
          );
          estimatedRamSpillGb = Number(Math.max(0, estimatedModelGb - weightsOnGpuGb).toFixed(2));

          reasoning.push(
            `MoE partial offload on ${detectedGpuName} (${totalVramGb} GB VRAM): keeps 100% of attention, norms, KV cache, and ${gpuMoeLayers}/${moeLayers} MoE expert layers in VRAM (~${estimatedVramUsageGb} GB VRAM) while spilling only ${nCpuMoe} MoE layers (~${estimatedRamSpillGb} GB) to system RAM via --n-cpu-moe ${nCpuMoe}.`
          );
        } else if (vramForWeightsAndKvGb >= nonExpertGb + chosenKvGb) {
          // Attention + embeddings + KV fit in VRAM; spill all routed MoE experts to CPU
          nCpuMoe = moeLayers;
          ngl = 999;
          offloadedLayers = totalLayers;
          recommendedExtraArgs.push('--cpu-moe', '--fit', 'off');

          estimatedVramUsageGb = Number(
            Math.min(totalVramGb, nonExpertGb + chosenKvGb + computeGraphGb).toFixed(2)
          );
          estimatedRamSpillGb = Number(Math.max(0, totalExpertGb).toFixed(2));

          reasoning.push(
            `MoE offload on ${detectedGpuName} (${totalVramGb} GB VRAM): keeps all attention/shared tensors + KV cache in VRAM (~${estimatedVramUsageGb} GB) and moves routed experts (~${estimatedRamSpillGb} GB) to CPU RAM via --cpu-moe.`
          );
        } else {
          // Very large MoE on small GPU: spill experts to CPU and offload as many attention layers as fit
          nCpuMoe = moeLayers;
          const perAttnLayerGb = (nonExpertGb + chosenKvGb) / totalLayers;
          const attnLayers = Math.max(
            1,
            Math.min(totalLayers, Math.floor(vramForWeightsAndKvGb / Math.max(0.05, perAttnLayerGb)))
          );
          ngl = attnLayers;
          offloadedLayers = attnLayers;
          recommendedExtraArgs.push('--cpu-moe', '--fit', 'off');

          const usedFraction = attnLayers / totalLayers;
          estimatedVramUsageGb = Number(
            Math.min(totalVramGb, (nonExpertGb + chosenKvGb) * usedFraction + computeGraphGb).toFixed(2)
          );
          estimatedRamSpillGb = Number(
            Math.max(0, estimatedModelGb - nonExpertGb * usedFraction).toFixed(2)
          );

          reasoning.push(
            `Large MoE model exceeds ${totalVramGb} GB VRAM: offloading ${attnLayers}/${totalLayers} attention layers to GPU (~${estimatedVramUsageGb} GB VRAM) with --cpu-moe (~${estimatedRamSpillGb} GB in RAM).`
          );
        }

        reasoning.push(
          `Set --fit off so llama-server preserves this exact VRAM budget, ctx-size=${ctxSize.toLocaleString()} with ${cacheTypeK}/${cacheTypeV} KV, and -t ${recommendedThreads} physical CPU threads for fast RAM-resident expert compute.`
        );
      } else if (totalLayers) {
        // --- 2B. Dense Model with Known Exact Layer Count from GGUF Header ---
        const nonLayerFraction =
          metadata?.nonLayerWeightFraction ??
          Math.min(0.12, Math.max(0.04, 2.0 / (totalLayers + 2)));
        const layersWeightGb = estimatedModelGb * (1 - nonLayerFraction);
        const perLayerWeightGb = layersWeightGb / totalLayers;

        // Keep KV cache <= ~18% of usable VRAM so weight layers dominate GPU memory
        const kvBudgetGb = Math.min(2.4, Math.max(0.45, vramForWeightsAndKvGb * 0.18));
        ctxSize = (partialGpuCtxCandidates[partialGpuCtxCandidates.length - 1] || 4096) * parallel;
        for (const perSlot of partialGpuCtxCandidates) {
          const kv = estimateKvGb(
            estimatedModelGb,
            perSlot * parallel,
            parallel,
            cacheTypeK,
            cacheTypeV,
            metadata
          );
          if (kv <= kvBudgetGb) {
            ctxSize = perSlot * parallel;
            break;
          }
        }
        const totalKvGb = estimateKvGb(
          estimatedModelGb,
          ctxSize,
          parallel,
          cacheTypeK,
          cacheTypeV,
          metadata
        );
        // In llama.cpp, each layer's KV buffer lives on the same device as that layer.
        const avgKvPerLayerGb = totalKvGb / totalLayers;
        const perLayerVramGb = perLayerWeightGb + avgKvPerLayerGb;

        const computedNgl = Math.max(
          1,
          Math.min(
            totalLayers,
            Math.floor(vramForWeightsAndKvGb / Math.max(0.05, perLayerVramGb))
          )
        );
        ngl = computedNgl;
        offloadedLayers = computedNgl;
        recommendedExtraArgs.push('--fit', 'off');

        const gpuWeightsGb = computedNgl * perLayerWeightGb;
        const gpuKvGb = computedNgl * avgKvPerLayerGb;
        estimatedVramUsageGb = Number(
          Math.min(totalVramGb, gpuWeightsGb + gpuKvGb + computeGraphGb).toFixed(2)
        );
        estimatedRamSpillGb = Number(
          Math.max(0, estimatedModelGb - gpuWeightsGb + (totalKvGb - gpuKvGb)).toFixed(2)
        );

        reasoning.push(
          `Model (${estimatedModelGb} GB, ${totalLayers} layers) exceeds ${totalVramGb} GB VRAM on ${detectedGpuName}. Calculated exact partial offload: -ngl ${computedNgl}/${totalLayers} layers (~${estimatedVramUsageGb} GB VRAM, ~${estimatedRamSpillGb} GB spilled to ${hostInfo.totalMemGb} GB RAM).`
        );
        reasoning.push(
          `Set --fit off to lock full VRAM utilization, ctx-size=${ctxSize.toLocaleString()} (${cacheTypeK}/${cacheTypeV} KV), and -t ${recommendedThreads} physical CPU threads for the ${totalLayers - computedNgl} RAM layers.`
        );
      } else {
        // --- 2C. Remote / Uninspected Model (no GGUF layer count on disk) ---
        // Let llama-server's native --fit inspect exact tensor sizes at load time instead of guessing 48 layers.
        ngl = 'auto';
        offloadedLayers = null;
        const fitTargetMib = Math.max(512, Math.min(1280, Math.round(safetyMarginGb * 1024)));
        recommendedExtraArgs.push('--fit-target', String(fitTargetMib));

        const targetPerSlot = usableForLlamaGb >= 12 ? 16384 : 8192;
        ctxSize = targetPerSlot * parallel;
        const chosenKvGb = estimateKvGb(
          estimatedModelGb,
          ctxSize,
          parallel,
          cacheTypeK,
          cacheTypeV,
          metadata
        );

        estimatedVramUsageGb = Number(
          Math.min(totalVramGb, usableForLlamaGb).toFixed(2)
        );
        estimatedRamSpillGb = Number(
          Math.max(0, estimatedModelGb + chosenKvGb + computeGraphGb - usableForLlamaGb).toFixed(2)
        );

        reasoning.push(
          `Model (~${estimatedModelGb} GB) exceeds ${totalVramGb} GB VRAM and local GGUF layer count is unavailable. Using -ngl auto with --fit on and --fit-target ${fitTargetMib} MiB so llama-server packs ~${estimatedVramUsageGb} GB into VRAM and spills ~${estimatedRamSpillGb} GB to RAM automatically.`
        );
        reasoning.push(
          `Configured ctx-size=${ctxSize.toLocaleString()} (${cacheTypeK}/${cacheTypeV} KV) and -t ${recommendedThreads} physical CPU threads.`
        );
      }
    }
  } else {
    // =========================================================================
    // 3. CPU-ONLY FALLBACK
    // =========================================================================
    fitStatus = 'cpu-only';
    ngl = 0;
    offloadedLayers = 0;
    cacheTypeK = 'q8_0';
    cacheTypeV = 'q8_0';
    batchSize = 512;
    ubatchSize = 256;
    recommendedThreads = Math.max(2, Math.min(physicalCores, 32));
    ctxSize =
      (usableRamGb - estimatedModelGb >= 12
        ? 32768
        : usableRamGb - estimatedModelGb >= 6
          ? 16384
          : 8192) * parallel;
    estimatedVramUsageGb = 0;
    const cpuKv = estimateKvGb(
      estimatedModelGb,
      ctxSize,
      parallel,
      cacheTypeK,
      cacheTypeV,
      metadata
    );
    estimatedRamSpillGb = Number((estimatedModelGb + cpuKv).toFixed(2));
    reasoning.push(
      `No dedicated GPU VRAM detected; tuned for CPU execution (-t ${recommendedThreads} physical cores out of ${hostInfo.cpuCount} threads, ${hostInfo.totalMemGb} GB RAM).`
    );
  }

  const estimatedKvGb = estimateKvGb(
    estimatedModelGb,
    ctxSize,
    parallel,
    cacheTypeK,
    cacheTypeV,
    metadata
  );
  const estimatedTotalGb = Number((estimatedModelGb + estimatedKvGb + computeGraphGb).toFixed(2));

  // Scan configured models for compatible speculative decoding draft models
  const targetFamily = detectModelFamily(
    `${target.alias || ''} ${target.ggufPath || ''} ${target.hfRepo || ''}`
  );
  const draftCandidates: DraftModelCandidate[] = [];
  for (const [otherAlias, entry] of Object.entries(config.models)) {
    if (otherAlias === target.alias) continue;
    if (!entry.ggufPath) continue;
    if (
      entry.capabilities?.includes('embeddings') ||
      entry.capabilities?.includes('image') ||
      entry.llamaArgs?.embeddings ||
      /(?:^|[-_./\\])mmproj(?:$|[-_./\\])/i.test(`${otherAlias} ${entry.ggufPath}`)
    ) {
      continue;
    }
    const { sizeGb: otherSizeGb } = measureModelSizeAndMetadata(entry, config.modelsDir);
    // Draft model must be meaningfully smaller (<= 35% of target size and <= 4.5 GB)
    if (otherSizeGb >= estimatedModelGb * 0.35 || otherSizeGb > 4.5) continue;
    const otherFamily = detectModelFamily(
      `${otherAlias} ${entry.ggufPath} ${entry.hfRepo || ''}`
    );
    const familyMatch = Boolean(
      targetFamily &&
        otherFamily &&
        (targetFamily === otherFamily ||
          targetFamily.startsWith(otherFamily) ||
          otherFamily.startsWith(targetFamily))
    );
    if (!familyMatch && targetFamily) continue;
    draftCandidates.push({
      alias: otherAlias,
      ggufPath: entry.ggufPath,
      sizeGb: otherSizeGb,
      familyMatch,
      estimatedSpeedup: familyMatch ? '1.8x–2.4x' : '1.4x–1.8x',
      reason: familyMatch
        ? `Same tokenizer family (${targetFamily}) and ${otherSizeGb} GB (${Math.round((otherSizeGb / estimatedModelGb) * 100)}% of main model size).`
        : `Compact ${otherSizeGb} GB local GGUF candidate.`,
      recommendedDraftMax: 8,
      recommendedDraftNgl: gpuCount > 0 ? 999 : 0,
    });
  }
  draftCandidates.sort(
    (a, b) => Number(b.familyMatch) - Number(a.familyMatch) || a.sizeGb - b.sizeGb
  );

  if (draftCandidates.length > 0) {
    reasoning.push(
      `Found ${draftCandidates.length} speculative decoding draft candidate(s) (best: "${draftCandidates[0].alias}", ${draftCandidates[0].estimatedSpeedup} est. speedup).`
    );
  }

  return {
    detectedGpuName,
    gpuCount,
    totalVramGb,
    freeVramGb,
    totalRamGb: hostInfo.totalMemGb,
    freeRamGb: hostInfo.freeMemGb,
    estimatedModelGb,
    estimatedKvGb,
    estimatedTotalGb,
    estimatedVramUsageGb,
    estimatedRamSpillGb,
    totalLayers,
    offloadedLayers,
    isMoe,
    nCpuMoe,
    recommendedThreads,
    fitStatus,
    llamaArgsPatch: {
      ngl,
      ctxSize,
      batchSize,
      ubatchSize,
      threads: recommendedThreads,
      flashAttn,
      cacheTypeK,
      cacheTypeV,
    },
    recommendedExtraArgs,
    stripExtraFlags,
    draftCandidates,
    reasoning,
  };
}
