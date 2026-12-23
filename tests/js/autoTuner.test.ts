import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DaemonConfig, HostEnvironmentInfo, HostTelemetrySnapshot } from '../../shared/types.ts';
import { computeAutoTuneRecommendation } from '../../server/autoTunerService.ts';
import { readGgufModelMetadata } from '../../server/ggufSecurityScanner.ts';
import { filterPrimaryComputeGpus } from '../../server/telemetry.ts';

function makeBaseConfig(modelsDir = './models'): DaemonConfig {
  return {
    version: 1,
    listenHost: '127.0.0.1',
    upstreamPort: 8081,
    llamaServerBin: 'llama-server',
    modelsDir,
    defaultKeepAliveSec: 300,
    healthCheckTimeoutMs: 120000,
    healthPollIntervalMs: 250,
    gracefulStopTimeoutMs: 5000,
    executionMode: 'auto',
    ggufSecurityScan: false,
    models: {},
  };
}

function makeHostInfo(overrides?: Partial<HostEnvironmentInfo>): HostEnvironmentInfo {
  return {
    llamaServerFound: true,
    llamaServerPath: '/usr/local/bin/llama-server',
    hfCliFound: false,
    hfCliPath: null,
    numactlFound: false,
    tasksetFound: false,
    totalMemGb: 64,
    freeMemGb: 48,
    cpuCount: 16,
    platform: 'linux',
    arch: 'x64',
    hfTokenConfigured: false,
    ...overrides,
  };
}

function makeTelemetry(gpus: HostTelemetrySnapshot['gpus']): HostTelemetrySnapshot {
  return {
    timestamp: Date.now(),
    ramTotalGb: 64,
    ramUsedGb: 16,
    ramFreeGb: 48,
    ramUsedPct: 25,
    cpuPct: 10,
    loadAvg1m: 0.5,
    cpuCount: 16,
    gpus,
    childRssMb: null,
    lastTokensPerSec: null,
    lastPromptTokPerSec: null,
    history: [],
    swapHistory: [],
  };
}

function writeString(chunks: Buffer[], str: string): void {
  const bytes = Buffer.from(str, 'utf8');
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(bytes.length), 0);
  chunks.push(len, bytes);
}

function writeUInt32(chunks: Buffer[], val: number): void {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(val >>> 0, 0);
  chunks.push(b);
}

function writeUInt64(chunks: Buffer[], val: number): void {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(val), 0);
  chunks.push(b);
}

/**
 * Builds a minimal valid GGUF v3 binary file containing specified metadata KV pairs and tensor headers.
 */
function buildSyntheticGguf(opts: {
  architecture: string;
  blockCount: number;
  contextLength: number;
  embeddingLength: number;
  headCount: number;
  headCountKv: number | number[];
  expertCount?: number;
  expertUsedCount?: number;
  tensors?: Array<{ name: string; dims: number[]; ggmlType: number }>;
}): Buffer {
  const chunks: Buffer[] = [];
  chunks.push(Buffer.from('GGUF', 'ascii'));
  writeUInt32(chunks, 3); // version 3
  const tensors = opts.tensors || [];
  writeUInt64(chunks, tensors.length);

  const kvs: Array<() => void> = [
    () => {
      writeString(chunks, 'general.architecture');
      writeUInt32(chunks, 8); // STRING
      writeString(chunks, opts.architecture);
    },
    () => {
      writeString(chunks, `${opts.architecture}.block_count`);
      writeUInt32(chunks, 4); // UINT32
      writeUInt32(chunks, opts.blockCount);
    },
    () => {
      writeString(chunks, `${opts.architecture}.context_length`);
      writeUInt32(chunks, 4);
      writeUInt32(chunks, opts.contextLength);
    },
    () => {
      writeString(chunks, `${opts.architecture}.embedding_length`);
      writeUInt32(chunks, 4);
      writeUInt32(chunks, opts.embeddingLength);
    },
    () => {
      writeString(chunks, `${opts.architecture}.attention.head_count`);
      writeUInt32(chunks, 4);
      writeUInt32(chunks, opts.headCount);
    },
    () => {
      writeString(chunks, `${opts.architecture}.attention.head_count_kv`);
      if (Array.isArray(opts.headCountKv)) {
        writeUInt32(chunks, 9); // ARRAY
        writeUInt32(chunks, 4); // UINT32 elements
        writeUInt64(chunks, opts.headCountKv.length);
        for (const v of opts.headCountKv) writeUInt32(chunks, v);
      } else {
        writeUInt32(chunks, 4);
        writeUInt32(chunks, opts.headCountKv);
      }
    },
  ];

  if (opts.expertCount) {
    kvs.push(() => {
      writeString(chunks, `${opts.architecture}.expert_count`);
      writeUInt32(chunks, 4);
      writeUInt32(chunks, opts.expertCount!);
    });
  }
  if (opts.expertUsedCount) {
    kvs.push(() => {
      writeString(chunks, `${opts.architecture}.expert_used_count`);
      writeUInt32(chunks, 4);
      writeUInt32(chunks, opts.expertUsedCount!);
    });
  }

  writeUInt64(chunks, kvs.length);
  for (const emit of kvs) emit();

  let offset = 0;
  for (const t of tensors) {
    writeString(chunks, t.name);
    writeUInt32(chunks, t.dims.length);
    for (const d of t.dims) writeUInt64(chunks, d);
    writeUInt32(chunks, t.ggmlType);
    writeUInt64(chunks, offset);
    offset += 64;
  }

  // Pad a bit for tensor data
  chunks.push(Buffer.alloc(256));
  return Buffer.concat(chunks);
}

test('25 GB dense 64-layer model on 16 GB GPU fills ~14.5-15.5 GB VRAM instead of starving VRAM', () => {
  const rec = computeAutoTuneRecommendation(
    {
      alias: 'thinking-2-dense',
      ggufPath: '',
      hfRepo: '',
      hfQuant: '',
      parallel: 1,
      sizeBytes: 25 * 1024 ** 3,
    },
    makeBaseConfig(),
    makeTelemetry([
      {
        index: 0,
        name: 'AMD Radeon RX 9070 XT',
        vendor: 'amd',
        vramTotalMb: 16384,
        vramUsedMb: 400,
        utilizationPct: 2,
        temperatureC: 45,
      },
    ]),
    makeHostInfo(),
    {
      physicalCoresOverride: 8,
      ggufMetadataOverride: {
        architecture: 'qwen3',
        modelName: 'Thinking-2',
        contextLength: 131072,
        blockCount: 64,
        embeddingLength: 5120,
        headCount: 40,
        headCountKv: 8,
        kvLayerCount: 64,
        keyLength: 128,
        valueLength: 128,
        expertCount: null,
        expertUsedCount: null,
        leadingDenseBlockCount: null,
        splitCount: null,
        splitNo: null,
        fileType: null,
        expertWeightFraction: null,
        nonLayerWeightFraction: 0.06,
      },
    }
  );

  assert.equal(rec.fitStatus, 'partial-gpu');
  assert.equal(typeof rec.llamaArgsPatch.ngl, 'number');
  assert.ok(
    (rec.llamaArgsPatch.ngl as number) >= 34 && (rec.llamaArgsPatch.ngl as number) <= 42,
    `Expected ngl between 34 and 42 of 64 layers, got ${rec.llamaArgsPatch.ngl}`
  );
  assert.ok(
    rec.estimatedVramUsageGb >= 14.2 && rec.estimatedVramUsageGb <= 15.6,
    `Expected VRAM usage ~14.5-15.5 GB on 16 GB GPU, got ${rec.estimatedVramUsageGb} GB`
  );
  assert.ok(rec.estimatedRamSpillGb > 8, `Expected RAM spill > 8 GB, got ${rec.estimatedRamSpillGb}`);
  assert.equal(rec.llamaArgsPatch.threads, 8);
  assert.ok(rec.recommendedExtraArgs.includes('--fit') && rec.recommendedExtraArgs.includes('off'));
});

test('25 GB MoE 48-layer model on 16 GB GPU uses -ngl 999 + --n-cpu-moe to pack ~14.5-15.5 GB VRAM', () => {
  const rec = computeAutoTuneRecommendation(
    {
      alias: 'thinking-2-moe',
      ggufPath: '',
      hfRepo: '',
      hfQuant: '',
      parallel: 1,
      sizeBytes: 25 * 1024 ** 3,
    },
    makeBaseConfig(),
    makeTelemetry([
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 5070 Ti',
        vendor: 'nvidia',
        vramTotalMb: 16384,
        vramUsedMb: 500,
        utilizationPct: 0,
        temperatureC: 40,
      },
    ]),
    makeHostInfo(),
    {
      physicalCoresOverride: 8,
      ggufMetadataOverride: {
        architecture: 'qwen3moe',
        modelName: 'Thinking-2-MoE',
        contextLength: 131072,
        blockCount: 48,
        embeddingLength: 2048,
        headCount: 32,
        headCountKv: 4,
        kvLayerCount: 48,
        keyLength: 128,
        valueLength: 128,
        expertCount: 128,
        expertUsedCount: 8,
        leadingDenseBlockCount: 0,
        splitCount: null,
        splitNo: null,
        fileType: null,
        expertWeightFraction: 0.88,
        nonLayerWeightFraction: 0.04,
      },
    }
  );

  assert.equal(rec.fitStatus, 'partial-gpu');
  assert.equal(rec.isMoe, true);
  assert.equal(rec.llamaArgsPatch.ngl, 999);
  assert.ok(
    rec.nCpuMoe !== null && rec.nCpuMoe >= 20 && rec.nCpuMoe <= 32,
    `Expected nCpuMoe in 20..32 for 25 GB MoE on 16 GB GPU, got ${rec.nCpuMoe}`
  );
  assert.ok(
    rec.estimatedVramUsageGb >= 14.2 && rec.estimatedVramUsageGb <= 15.6,
    `Expected MoE VRAM usage ~14.5-15.5 GB, got ${rec.estimatedVramUsageGb} GB`
  );
  assert.ok(rec.recommendedExtraArgs.includes('--n-cpu-moe'));
  assert.equal(rec.llamaArgsPatch.threads, 8);
});

test('iGPU (512 MB) alongside 16 GB dGPU is excluded and --device pins the dGPU', () => {
  const filtered = filterPrimaryComputeGpus([
    { id: 'Vulkan0', name: 'AMD Radeon Graphics (iGPU)', vramTotalMb: 512, vramFreeMb: 480 },
    { id: 'Vulkan1', name: 'AMD Radeon RX 9070 XT', vramTotalMb: 16304, vramFreeMb: 15800 },
  ]);
  assert.equal(filtered.primary.length, 1);
  assert.equal(filtered.primary[0].id, 'Vulkan1');
  assert.equal(filtered.excludedTiny.length, 1);

  const rec = computeAutoTuneRecommendation(
    {
      alias: 'model-25g',
      ggufPath: '',
      hfRepo: '',
      hfQuant: '',
      sizeBytes: 25 * 1024 ** 3,
    },
    makeBaseConfig(),
    makeTelemetry([]),
    makeHostInfo(),
    {
      physicalCoresOverride: 8,
      llamaDeviceProbe: {
        probed: true,
        rawOutput: null,
        devices: [
          {
            id: 'Vulkan0',
            name: 'AMD Radeon Graphics (RADV RAPHAEL)',
            vendor: 'amd',
            vramTotalMb: 512,
            vramFreeMb: 480,
          },
          {
            id: 'Vulkan1',
            name: 'AMD Radeon RX 9070 XT',
            vendor: 'amd',
            vramTotalMb: 16304,
            vramFreeMb: 15800,
          },
        ],
      },
    }
  );

  assert.equal(rec.fitStatus, 'partial-gpu');
  assert.equal(rec.gpuCount, 1);
  assert.equal(rec.totalVramGb, 15.9);
  assert.ok(rec.recommendedExtraArgs.includes('--device'));
  assert.ok(rec.recommendedExtraArgs.includes('Vulkan1'));
  // Without local GGUF header, falls back to -ngl auto + --fit-target instead of guessing 48 layers
  assert.equal(rec.llamaArgsPatch.ngl, 'auto');
  assert.ok(rec.recommendedExtraArgs.includes('--fit-target'));
});

test('readGgufModelMetadata parses hybrid per-layer KV heads and MoE tensor byte fractions, and split GGUF sums shards', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-autotune-test-'));
  try {
    // 1. Hybrid MoE GGUF header parsing
    const headCountKvArray = Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? 2 : 0)); // 10 attention layers
    const ggufPath = path.join(tmpDir, 'hybrid-moe.gguf');
    const ggufBuf = buildSyntheticGguf({
      architecture: 'qwen3next',
      blockCount: 40,
      contextLength: 262144,
      embeddingLength: 2048,
      headCount: 16,
      headCountKv: headCountKvArray,
      expertCount: 64,
      expertUsedCount: 8,
      tensors: [
        { name: 'token_embd.weight', dims: [2048, 4096], ggmlType: 12 },
        { name: 'blk.0.attn_q.weight', dims: [2048, 2048], ggmlType: 12 },
        { name: 'blk.0.ffn_gate_exps.weight', dims: [2048, 1024, 64], ggmlType: 12 },
      ],
    });
    fs.writeFileSync(ggufPath, ggufBuf);

    const meta = readGgufModelMetadata(ggufPath);
    assert.ok(meta, 'Expected GGUF metadata to parse');
    assert.equal(meta.architecture, 'qwen3next');
    assert.equal(meta.blockCount, 40);
    assert.equal(meta.kvLayerCount, 10);
    assert.equal(meta.headCountKv, 2);
    assert.equal(meta.expertCount, 64);
    assert.equal(meta.expertUsedCount, 8);
    assert.equal(meta.contextLength, 262144);
    assert.ok(
      meta.expertWeightFraction !== null && meta.expertWeightFraction > 0.85,
      `Expected expertWeightFraction > 0.85, got ${meta.expertWeightFraction}`
    );

    // 2. Split GGUF shard size aggregation
    const shard1 = path.join(tmpDir, 'bigmodel-Q4_K_M-00001-of-00003.gguf');
    const shard2 = path.join(tmpDir, 'bigmodel-Q4_K_M-00002-of-00003.gguf');
    const shard3 = path.join(tmpDir, 'bigmodel-Q4_K_M-00003-of-00003.gguf');
    const shardPayload = Buffer.alloc(1024 * 1024 * 2); // 2 MiB each = 6 MiB total
    fs.writeFileSync(shard1, Buffer.concat([ggufBuf, shardPayload]));
    fs.writeFileSync(shard2, shardPayload);
    fs.writeFileSync(shard3, shardPayload);

    const rec = computeAutoTuneRecommendation(
      {
        alias: 'split-test',
        ggufPath: shard1,
        hfRepo: '',
        hfQuant: '',
      },
      makeBaseConfig(tmpDir),
      makeTelemetry([
        {
          index: 0,
          name: 'RTX 4080',
          vendor: 'nvidia',
          vramTotalMb: 16384,
          vramUsedMb: 400,
          utilizationPct: 0,
          temperatureC: 40,
        },
      ]),
      makeHostInfo()
    );
    assert.ok(
      rec.reasoning.some((r) => r.includes('(3 shards)')),
      `Expected reasoning to note 3 shards, got: ${rec.reasoning.join(' | ')}`
    );
    assert.equal(rec.fitStatus, 'full-gpu');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
