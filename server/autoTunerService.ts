import fs from 'node:fs';
import type {
  DaemonConfig,
  HostEnvironmentInfo,
  HostTelemetrySnapshot,
  KvCacheType,
  LlamaServerArgs,
  ModelEntry,
} from '../shared/types.ts';
import { resolveLocalModelPath } from './configStore.ts';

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
  fitStatus: 'full-gpu' | 'partial-gpu' | 'cpu-only';
  llamaArgsPatch: Partial<LlamaServerArgs>;
  draftCandidates: DraftModelCandidate[];
  reasoning: string[];
}

const KNOWN_FAMILIES = [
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
];

function detectModelFamily(text: string): string | null {
  const lower = text.toLowerCase();
  for (const fam of KNOWN_FAMILIES) {
    if (lower.includes(fam)) return fam;
  }
  return null;
}

function estimateModelSizeGb(
  model: Pick<ModelEntry, 'alias' | 'ggufPath' | 'hfRepo' | 'hfQuant'>,
  modelsDir: string
): { sizeGb: number; exact: boolean } {
  if (model.ggufPath) {
    try {
      const resolved = resolveLocalModelPath(model.ggufPath, modelsDir);
      if (fs.existsSync(resolved)) {
        const stat = fs.statSync(resolved);
        if (stat.size > 0) {
          return { sizeGb: Number((stat.size / 1024 ** 3).toFixed(2)), exact: true };
        }
      }
    } catch {
      // fall through to heuristic
    }
  }

  const combined = `${model.alias || ''} ${model.ggufPath || ''} ${model.hfRepo || ''} ${model.hfQuant || ''}`.toLowerCase();
  const paramMatch = combined.match(/(\d+(?:\.\d+)?)\s*b\b/);
  const paramsB = paramMatch ? Number.parseFloat(paramMatch[1]) : 8;

  let bytesPerParam = 0.6; // Q4_K_M default
  if (/\b(f16|fp16|bf16)\b/.test(combined)) bytesPerParam = 2.05;
  else if (/\bq8_0\b/.test(combined)) bytesPerParam = 1.08;
  else if (/\bq6_k\b/.test(combined)) bytesPerParam = 0.84;
  else if (/\bq5_k/.test(combined)) bytesPerParam = 0.72;
  else if (/\b(q4_k|iq4|q4_0)\b/.test(combined)) bytesPerParam = 0.58;
  else if (/\b(q3_k|iq3)\b/.test(combined)) bytesPerParam = 0.46;
  else if (/\b(q2_k|iq2)\b/.test(combined)) bytesPerParam = 0.35;

  return { sizeGb: Number(Math.max(0.4, paramsB * bytesPerParam).toFixed(2)), exact: false };
}

function estimateKvGb(
  modelSizeGb: number,
  ctxSize: number,
  parallel: number,
  cacheTypeK: KvCacheType,
  cacheTypeV: KvCacheType
): number {
  const quantFactor = (t: KvCacheType) =>
    t === 'f16' || t === 'bf16' ? 1.0 : t === 'q8_0' ? 0.55 : t.startsWith('q5') ? 0.4 : 0.3;
  const avgFactor = (quantFactor(cacheTypeK) + quantFactor(cacheTypeV)) / 2;
  // Rough GQA KV footprint: ~0.045 GB per 1K tokens for a ~20GB (32B Q4) model, scaling sub-linearly with size
  const baseGbPer1k = Math.max(0.012, Math.min(0.12, 0.015 + modelSizeGb * 0.0018));
  // `ctxSize` is the TOTAL llama-server `-c` (shared across `-np` slots), so KV memory scales with it directly;
  // `parallel` is intentionally NOT a multiplier here (callers pass total = perSlot * parallel).
  void parallel;
  return Number(((ctxSize / 1024) * baseGbPer1k * avgFactor).toFixed(2));
}

export function computeAutoTuneRecommendation(
  target: Pick<ModelEntry, 'alias' | 'ggufPath' | 'hfRepo' | 'hfQuant'> & {
    parallel?: number;
  },
  config: DaemonConfig,
  telemetry: HostTelemetrySnapshot,
  hostInfo: HostEnvironmentInfo
): AutoTuneRecommendation {
  const reasoning: string[] = [];
  const parallel = Math.max(1, target.parallel || 1);
  const { sizeGb: estimatedModelGb, exact } = estimateModelSizeGb(target, config.modelsDir);
  reasoning.push(
    exact
      ? `Measured GGUF weight size on disk: ${estimatedModelGb} GB.`
      : `Estimated weight size from model name/quant: ~${estimatedModelGb} GB.`
  );

  const gpus = telemetry.gpus || [];
  const gpuCount = gpus.length;
  const totalVramGb = Number(
    (gpus.reduce((sum, g) => sum + (g.vramTotalMb || 0), 0) / 1024).toFixed(1)
  );
  const freeVramGb = Number(
    (
      gpus.reduce((sum, g) => sum + Math.max(0, (g.vramTotalMb || 0) - (g.vramUsedMb || 0)), 0) /
      1024
    ).toFixed(1)
  );
  const detectedGpuName =
    gpuCount > 0 ? gpus.map((g) => g.name).join(' + ') : null;

  // Use the larger of free VRAM or 88% of total VRAM (since llama-server may currently hold another model that gets unloaded on swap)
  const usableVramGb = gpuCount > 0 ? Math.max(freeVramGb, Number((totalVramGb * 0.88).toFixed(1))) : 0;
  const usableRamGb = Math.max(hostInfo.freeMemGb, Number((hostInfo.totalMemGb * 0.75).toFixed(1)));

  let fitStatus: AutoTuneRecommendation['fitStatus'] = 'cpu-only';
  let ngl = 0;
  let cacheTypeK: KvCacheType = 'f16';
  let cacheTypeV: KvCacheType = 'f16';
  let ctxSize = 8192;
  let flashAttn: 'on' | 'auto' = 'auto';
  let batchSize = 512;
  let ubatchSize = 128;

  if (gpuCount > 0 && usableVramGb >= 3.5) {
    flashAttn = 'on';
    const overheadGb = 0.8;
    const vramAfterWeights = usableVramGb - estimatedModelGb - overheadGb;

    if (vramAfterWeights >= 0.8) {
      fitStatus = 'full-gpu';
      ngl = 999;
      batchSize = usableVramGb >= 12 ? 2048 : 1024;
      ubatchSize = usableVramGb >= 12 ? 512 : 256;

      // Always use q8_0 (paired with Flash Attention) rather than q4_0, since q4_0 KV cache
      // crashes models whose attention head_dim is not a multiple of 32 and breaks MLA when mismatched.
      cacheTypeK = 'q8_0';
      cacheTypeV = 'q8_0';

      const candidates = [131072, 65536, 32768, 16384, 8192, 4096];
      ctxSize = 4096;
      // Candidates are PER-SLOT contexts (what the agent actually gets to work with); `-c` is per-slot * parallel
      for (const c of candidates) {
        const kv = estimateKvGb(estimatedModelGb, c * parallel, parallel, cacheTypeK, cacheTypeV);
        if (kv <= vramAfterWeights * 0.85) {
          ctxSize = c * parallel;
          break;
        }
      }
      reasoning.push(
        `Detected ${detectedGpuName} (${totalVramGb} GB VRAM). Full GPU offload (-ngl 999) fits with ${vramAfterWeights.toFixed(1)} GB headroom for KV cache.`
      );
      reasoning.push(
        `Selected ctx-size=${ctxSize.toLocaleString()}${parallel > 1 ? ` (${(ctxSize / parallel).toLocaleString()} per slot)` : ''} with Flash Attention + ${cacheTypeK}/${cacheTypeV} KV quantization (parallel=${parallel}).`
      );
    } else {
      fitStatus = 'partial-gpu';
      const ratio = Math.max(0.15, Math.min(0.85, (usableVramGb - 1.2) / Math.max(1, estimatedModelGb)));
      ngl = Math.max(4, Math.round(ratio * 48));
      cacheTypeK = 'q8_0';
      cacheTypeV = 'q8_0';
      batchSize = 1024;
      ubatchSize = 256;
      ctxSize = (usableRamGb >= 24 ? 32768 : usableRamGb >= 12 ? 16384 : 8192) * parallel;
      reasoning.push(
        `Model (~${estimatedModelGb} GB) exceeds ${totalVramGb} GB VRAM. Recommended partial GPU offload (-ngl ${ngl}) spilling remaining layers to ${hostInfo.totalMemGb} GB system RAM.`
      );
    }
  } else {
    fitStatus = 'cpu-only';
    ngl = 0;
    cacheTypeK = 'q8_0';
    cacheTypeV = 'q8_0';
    ctxSize = (usableRamGb - estimatedModelGb >= 12 ? 32768 : usableRamGb - estimatedModelGb >= 6 ? 16384 : 8192) * parallel;
    reasoning.push(
      `No dedicated GPU VRAM detected; tuned for CPU execution (${hostInfo.cpuCount} threads, ${hostInfo.totalMemGb} GB RAM).`
    );
  }

  const estimatedKvGb = estimateKvGb(estimatedModelGb, ctxSize, parallel, cacheTypeK, cacheTypeV);
  const estimatedTotalGb = Number((estimatedModelGb + estimatedKvGb + 0.8).toFixed(2));

  // Scan configured models for compatible speculative decoding draft models
  const targetFamily = detectModelFamily(`${target.alias || ''} ${target.ggufPath || ''} ${target.hfRepo || ''}`);
  const draftCandidates: DraftModelCandidate[] = [];
  for (const [otherAlias, entry] of Object.entries(config.models)) {
    if (otherAlias === target.alias) continue;
    if (!entry.ggufPath) continue;
    const { sizeGb: otherSizeGb } = estimateModelSizeGb(entry, config.modelsDir);
    // Draft model must be meaningfully smaller (<= 35% of target size and <= 4.5 GB)
    if (otherSizeGb >= estimatedModelGb * 0.35 || otherSizeGb > 4.5) continue;
    const otherFamily = detectModelFamily(`${otherAlias} ${entry.ggufPath} ${entry.hfRepo || ''}`);
    const familyMatch = Boolean(targetFamily && otherFamily && (targetFamily === otherFamily || targetFamily.startsWith(otherFamily) || otherFamily.startsWith(targetFamily)));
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
  draftCandidates.sort((a, b) => Number(b.familyMatch) - Number(a.familyMatch) || a.sizeGb - b.sizeGb);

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
    fitStatus,
    llamaArgsPatch: {
      ngl,
      ctxSize,
      batchSize,
      ubatchSize,
      flashAttn,
      cacheTypeK,
      cacheTypeV,
    },
    draftCandidates,
    reasoning,
  };
}
