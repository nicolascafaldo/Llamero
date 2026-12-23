import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GpuDeviceInfo,
  HostTelemetrySnapshot,
  SwapHistoryEvent,
  TelemetryPoint,
} from '../shared/types.ts';
import { getEnrichedEnv } from './hostEnvironment.ts';

const MAX_HISTORY_POINTS = 60;
const MAX_SWAP_EVENTS = 30;
const NVIDIA_RETRY_COOLDOWN_MS = 60_000;
const LLAMA_DEVICES_CACHE_TTL_MS = 30_000;

export interface LlamaComputeDevice {
  id: string;
  name: string;
  vendor: GpuDeviceInfo['vendor'];
  vramTotalMb: number;
  vramFreeMb: number;
}

export interface LlamaDeviceProbeResult {
  probed: boolean;
  devices: LlamaComputeDevice[];
  rawOutput: string | null;
}

let cachedLlamaDeviceProbe: {
  bin: string;
  at: number;
  result: LlamaDeviceProbeResult;
} | null = null;

interface CpuTotals {
  idle: number;
  total: number;
}

function readCpuTotals(): CpuTotals {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

function readChildProcessRssMb(pid: number | null): number | null {
  if (!pid || pid <= 0) return null;
  try {
    if (process.platform === 'linux') {
      const statusText = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const match = statusText.match(/^VmRSS:\s+(\d+)\s+kB/m);
      if (match) {
        return Number((Number.parseInt(match[1], 10) / 1024).toFixed(1));
      }
    }
  } catch {
    // process may have exited or non-linux host
  }
  return null;
}

function inferVendorFromText(text: string): GpuDeviceInfo['vendor'] {
  const lower = text.toLowerCase();
  if (lower.includes('nvidia') || lower.includes('geforce') || lower.includes('rtx') || lower.includes('cuda')) {
    return 'nvidia';
  }
  if (lower.includes('amd') || lower.includes('radeon') || lower.includes('rocm') || lower.includes('hip') || lower.includes('radv')) {
    return 'amd';
  }
  if (lower.includes('intel') || lower.includes('arc') || lower.includes('sycl')) {
    return 'intel';
  }
  if (lower.includes('apple') || lower.includes('metal') || lower.startsWith('mtl')) {
    return 'apple';
  }
  return 'unknown';
}

function isSoftwareRasterizer(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.includes('llvmpipe') ||
    lower.includes('lavapipe') ||
    lower.includes('swiftshader') ||
    lower.includes('microsoft basic render')
  );
}

/**
 * Filters out tiny integrated GPUs (e.g., 512 MB Ryzen iGPU) when one or more
 * larger discrete GPUs are present so VRAM pools and multi-GPU split math stay accurate.
 */
export function filterPrimaryComputeGpus<T extends { vramTotalMb: number }>(devices: T[]): {
  primary: T[];
  excludedTiny: T[];
} {
  if (devices.length <= 1) {
    return { primary: devices, excludedTiny: [] };
  }
  const maxVram = Math.max(...devices.map((d) => d.vramTotalMb || 0));
  if (maxVram < 4096) {
    return { primary: devices, excludedTiny: [] };
  }
  const primary: T[] = [];
  const excludedTiny: T[] = [];
  for (const d of devices) {
    if (d.vramTotalMb <= 2048 && d.vramTotalMb < maxVram * 0.25) {
      excludedTiny.push(d);
    } else {
      primary.push(d);
    }
  }
  return primary.length > 0 ? { primary, excludedTiny } : { primary: devices, excludedTiny: [] };
}

/**
 * Probes `llama-server --list-devices` to discover the exact GPU compute devices and
 * VRAM totals/free MiB that llama.cpp itself sees across Vulkan, ROCm/HIP, CUDA, SYCL, and Metal.
 */
export function probeLlamaServerDevices(
  llamaServerBin: string,
  options?: { force?: boolean }
): LlamaDeviceProbeResult {
  const bin = llamaServerBin.trim();
  if (!bin) {
    return { probed: false, devices: [], rawOutput: null };
  }
  const now = Date.now();
  if (
    !options?.force &&
    cachedLlamaDeviceProbe &&
    cachedLlamaDeviceProbe.bin === bin &&
    now - cachedLlamaDeviceProbe.at < LLAMA_DEVICES_CACHE_TTL_MS
  ) {
    return cachedLlamaDeviceProbe.result;
  }

  try {
    const res = spawnSync(bin, ['--list-devices'], {
      encoding: 'utf8',
      timeout: 3500,
      shell: false,
      env: getEnrichedEnv(),
    });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    const probed = !res.error && (res.status === 0 || /available devices/i.test(combined));
    if (!probed || !combined) {
      const result: LlamaDeviceProbeResult = { probed: false, devices: [], rawOutput: combined || null };
      cachedLlamaDeviceProbe = { bin, at: now, result };
      return result;
    }

    const devices: LlamaComputeDevice[] = [];
    for (const rawLine of combined.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      // Format 1: "Vulkan0: AMD Radeon RX 9070 XT (RADV GFX1201) (16304 MiB, 15812 MiB free)"
      let m = line.match(
        /^([A-Za-z0-9_.-]+):\s+(.+?)\s+\((\d+)\s*MiB,\s*(\d+)\s*MiB\s+free\)\s*$/i
      );
      let id = '';
      let name = '';
      let totalMb = 0;
      let freeMb = 0;

      if (m) {
        id = m[1].trim();
        name = m[2].trim();
        totalMb = Number.parseInt(m[3], 10) || 0;
        freeMb = Number.parseInt(m[4], 10) || 0;
      } else {
        // Format 2: "CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB)"
        m = line.match(/^([A-Za-z0-9_.-]+):\s+(.+?)\s+\((\d+)\s*MiB\)\s*$/i);
        if (m) {
          id = m[1].trim();
          name = m[2].trim();
          totalMb = Number.parseInt(m[3], 10) || 0;
          freeMb = totalMb;
        }
      }

      if (!id || totalMb <= 0) continue;
      const upperId = id.toUpperCase();
      if (upperId === 'CPU' || upperId.startsWith('RPC')) continue;
      if (isSoftwareRasterizer(name)) continue;

      devices.push({
        id,
        name,
        vendor: inferVendorFromText(`${id} ${name}`),
        vramTotalMb: totalMb,
        vramFreeMb: Math.min(totalMb, Math.max(0, freeMb)),
      });
    }

    const result: LlamaDeviceProbeResult = { probed: true, devices, rawOutput: combined };
    cachedLlamaDeviceProbe = { bin, at: now, result };
    return result;
  } catch {
    return { probed: false, devices: [], rawOutput: null };
  }
}

function probeNvidiaGpus(): GpuDeviceInfo[] {
  try {
    const res = spawnSync(
      'nvidia-smi',
      [
        '--query-gpu=index,name,memory.used,memory.total,utilization.gpu,temperature.gpu',
        '--format=csv,noheader,nounits',
      ],
      {
        encoding: 'utf8',
        timeout: 2500,
        shell: false,
        env: getEnrichedEnv(),
      }
    );
    if (res.status !== 0 || !res.stdout) return [];

    const gpus: GpuDeviceInfo[] = [];
    for (const line of res.stdout.trim().split(/\r?\n/)) {
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length < 4) continue;
      const index = Number.parseInt(parts[0], 10) || gpus.length;
      const name = parts[1] || `GPU ${index}`;
      const vramUsedMb = Number.parseFloat(parts[2]) || 0;
      const vramTotalMb = Number.parseFloat(parts[3]) || 0;
      const utilizationPct = parts[4] !== undefined && parts[4] !== '[N/A]' ? Number.parseFloat(parts[4]) : null;
      const temperatureC = parts[5] !== undefined && parts[5] !== '[N/A]' ? Number.parseFloat(parts[5]) : null;
      gpus.push({
        index,
        name,
        vendor: 'nvidia',
        vramUsedMb: Math.round(vramUsedMb),
        vramTotalMb: Math.round(vramTotalMb),
        utilizationPct: Number.isFinite(utilizationPct) ? Math.round(utilizationPct!) : null,
        temperatureC: Number.isFinite(temperatureC) ? Math.round(temperatureC!) : null,
      });
    }
    return gpus;
  } catch {
    return [];
  }
}

function readAmdCardName(devDir: string, card: string): string {
  try {
    const prodPath = path.join(devDir, 'product_name');
    if (fs.existsSync(prodPath)) {
      const prod = fs.readFileSync(prodPath, 'utf8').trim();
      if (prod && prod.length >= 3) return prod;
    }
  } catch {
    // ignore
  }
  return `AMD GPU (${card})`;
}

function probeAmdSysfsGpus(): GpuDeviceInfo[] {
  if (process.platform !== 'linux') return [];
  const rawGpus: Array<GpuDeviceInfo & { gttTotalMb: number; gttUsedMb: number }> = [];
  try {
    const drmDir = '/sys/class/drm';
    if (!fs.existsSync(drmDir)) return [];
    const cards = fs
      .readdirSync(drmDir)
      .filter((name) => /^card\d+$/.test(name))
      .sort();

    for (const card of cards) {
      const devDir = `${drmDir}/${card}/device`;
      const usedPath = `${devDir}/mem_info_vram_used`;
      const totalPath = `${devDir}/mem_info_vram_total`;
      if (!fs.existsSync(usedPath) || !fs.existsSync(totalPath)) continue;

      const usedBytes = Number.parseInt(fs.readFileSync(usedPath, 'utf8').trim(), 10);
      const totalBytes = Number.parseInt(fs.readFileSync(totalPath, 'utf8').trim(), 10);
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;

      let gttTotalMb = 0;
      let gttUsedMb = 0;
      try {
        const gttTotalPath = `${devDir}/mem_info_gtt_total`;
        const gttUsedPath = `${devDir}/mem_info_gtt_used`;
        if (fs.existsSync(gttTotalPath)) {
          const gTotal = Number.parseInt(fs.readFileSync(gttTotalPath, 'utf8').trim(), 10);
          if (Number.isFinite(gTotal) && gTotal > 0) gttTotalMb = Math.round(gTotal / (1024 * 1024));
        }
        if (fs.existsSync(gttUsedPath)) {
          const gUsed = Number.parseInt(fs.readFileSync(gttUsedPath, 'utf8').trim(), 10);
          if (Number.isFinite(gUsed) && gUsed >= 0) gttUsedMb = Math.round(gUsed / (1024 * 1024));
        }
      } catch {
        // ignore GTT read errors
      }

      let utilPct: number | null = null;
      const busyPath = `${devDir}/gpu_busy_percent`;
      if (fs.existsSync(busyPath)) {
        const parsed = Number.parseInt(fs.readFileSync(busyPath, 'utf8').trim(), 10);
        if (Number.isFinite(parsed)) utilPct = parsed;
      }

      rawGpus.push({
        index: rawGpus.length,
        name: readAmdCardName(devDir, card),
        vendor: 'amd',
        vramUsedMb: Math.round(usedBytes / (1024 * 1024)),
        vramTotalMb: Math.round(totalBytes / (1024 * 1024)),
        utilizationPct: utilPct,
        temperatureC: null,
        gttTotalMb,
        gttUsedMb,
      });
    }
  } catch {
    // ignore sysfs read errors
  }

  if (rawGpus.length === 0) return [];

  // If a discrete GPU (>= 4 GiB VRAM) is present alongside a tiny iGPU (<= 2 GiB), exclude the tiny iGPU
  const { primary } = filterPrimaryComputeGpus(rawGpus);

  // If the ONLY AMD GPU is a unified-memory APU (e.g. Strix Halo / Ryzen AI with 512 MB VRAM + >= 8 GB GTT),
  // expose its effective GTT pool so auto-tuning doesn't misclassify it as CPU-only.
  return primary.map((g, idx) => {
    const isUnifiedApu =
      primary.length === 1 && g.vramTotalMb <= 2048 && g.gttTotalMb >= 8192;
    const effectiveTotalMb = isUnifiedApu ? g.gttTotalMb : g.vramTotalMb;
    const effectiveUsedMb = isUnifiedApu ? g.gttUsedMb : g.vramUsedMb;
    return {
      index: idx,
      name: isUnifiedApu ? `${g.name} (APU Unified)` : g.name,
      vendor: g.vendor,
      vramUsedMb: Math.min(effectiveTotalMb, Math.max(0, effectiveUsedMb)),
      vramTotalMb: effectiveTotalMb,
      utilizationPct: g.utilizationPct,
      temperatureC: g.temperatureC,
    };
  });
}

export class TelemetryCollector {
  private prevCpu: CpuTotals = readCpuTotals();
  private history: TelemetryPoint[] = [];
  private swapHistory: SwapHistoryEvent[] = [];
  private lastTokensPerSec: number | null = null;
  private lastPromptTokPerSec: number | null = null;
  private nvidiaLastFailedAt: number | null = null;
  private llamaServerBin: string | null = null;
  private swapSeq = 0;

  public setLlamaServerBin(bin: string | null): void {
    this.llamaServerBin = bin && bin.trim() ? bin.trim() : null;
  }

  public recordThroughput(predictedPerSec: number | null, promptPerSec: number | null): void {
    if (predictedPerSec !== null && Number.isFinite(predictedPerSec) && predictedPerSec > 0) {
      this.lastTokensPerSec = Number(predictedPerSec.toFixed(1));
    }
    if (promptPerSec !== null && Number.isFinite(promptPerSec) && promptPerSec > 0) {
      this.lastPromptTokPerSec = Number(promptPerSec.toFixed(1));
    }
  }

  public recordSwapEvent(params: {
    fromAlias: string | null;
    toAlias: string | null;
    reason: string;
    durationMs: number;
  }): void {
    const evt: SwapHistoryEvent = {
      id: `swap-${Date.now()}-${++this.swapSeq}`,
      timestamp: Date.now(),
      fromAlias: params.fromAlias,
      toAlias: params.toAlias,
      reason: params.reason,
      durationMs: Math.max(0, Math.round(params.durationMs)),
    };
    this.swapHistory.unshift(evt);
    if (this.swapHistory.length > MAX_SWAP_EVENTS) {
      this.swapHistory.length = MAX_SWAP_EVENTS;
    }
  }

  private probeGpus(forceGpuRetry = false): GpuDeviceInfo[] {
    const now = Date.now();
    const shouldTryNvidia =
      forceGpuRetry ||
      this.nvidiaLastFailedAt === null ||
      now - this.nvidiaLastFailedAt >= NVIDIA_RETRY_COOLDOWN_MS;

    if (shouldTryNvidia) {
      const nv = probeNvidiaGpus();
      if (nv.length > 0) {
        this.nvidiaLastFailedAt = null;
        return nv;
      }
      this.nvidiaLastFailedAt = now;
    }

    const amd = probeAmdSysfsGpus();
    if (amd.length > 0) {
      return amd;
    }

    // Fallback to llama-server --list-devices (covers Intel Arc, Apple Silicon Metal, Vulkan/ROCm without sysfs)
    if (this.llamaServerBin) {
      const probed = probeLlamaServerDevices(this.llamaServerBin, { force: forceGpuRetry });
      if (probed.devices.length > 0) {
        const { primary } = filterPrimaryComputeGpus(probed.devices);
        return primary.map((d, idx) => ({
          index: idx,
          name: d.name,
          vendor: d.vendor,
          vramTotalMb: d.vramTotalMb,
          vramUsedMb: Math.max(0, d.vramTotalMb - d.vramFreeMb),
          utilizationPct: null,
          temperatureC: null,
        }));
      }
    }

    return [];
  }

  public sample(
    activePid: number | null,
    options?: { forceGpuRetry?: boolean }
  ): HostTelemetrySnapshot {
    const now = Date.now();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);

    const ramTotalGb = Number((totalMem / 1024 ** 3).toFixed(1));
    const ramUsedGb = Number((usedMem / 1024 ** 3).toFixed(1));
    const ramFreeGb = Number((freeMem / 1024 ** 3).toFixed(1));
    const ramUsedPct = totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0;

    const currentCpu = readCpuTotals();
    const deltaIdle = Math.max(0, currentCpu.idle - this.prevCpu.idle);
    const deltaTotal = Math.max(1, currentCpu.total - this.prevCpu.total);
    this.prevCpu = currentCpu;
    const cpuPct = Math.min(100, Math.max(0, Math.round(((deltaTotal - deltaIdle) / deltaTotal) * 100)));

    const gpus = this.probeGpus(Boolean(options?.forceGpuRetry));
    let vramUsedPct: number | null = null;
    if (gpus.length > 0) {
      const sumUsed = gpus.reduce((acc, g) => acc + g.vramUsedMb, 0);
      const sumTotal = gpus.reduce((acc, g) => acc + g.vramTotalMb, 0);
      if (sumTotal > 0) {
        vramUsedPct = Math.round((sumUsed / sumTotal) * 100);
      }
    }

    const point: TelemetryPoint = {
      timestamp: now,
      ramUsedPct,
      cpuPct,
      vramUsedPct,
    };
    this.history.push(point);
    if (this.history.length > MAX_HISTORY_POINTS) {
      this.history.splice(0, this.history.length - MAX_HISTORY_POINTS);
    }

    const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));
    const childRssMb = readChildProcessRssMb(activePid);

    return {
      timestamp: now,
      ramTotalGb,
      ramUsedGb,
      ramFreeGb,
      ramUsedPct,
      cpuPct,
      loadAvg1m,
      cpuCount: os.cpus().length,
      gpus,
      childRssMb,
      lastTokensPerSec: this.lastTokensPerSec,
      lastPromptTokPerSec: this.lastPromptTokPerSec,
      history: [...this.history],
      swapHistory: [...this.swapHistory],
    };
  }
}

