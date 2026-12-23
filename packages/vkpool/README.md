# vkpool — Application-Agnostic Linux Vulkan Multi-GPU Unified VRAM Pool

`vkpool` is a standalone C++20 / C-ABI library and transparent Khronos Vulkan Layer (`VK_LAYER_VKPOOL_unified_vram`) that pools multiple discrete Linux Vulkan GPUs (for example, **2× 16 GiB AMD `gfx803` / RADV cards**) into a single unified virtual VRAM space (**32 GiB**) — with **zero dependency on Llamero** or any specific inference framework.

## Why This Design Preserves AI Inference Performance

Naive multi-GPU wrappers bounce weight matrices across PCIe on every dispatch and collapse to PCIe bandwidth. `vkpool` avoids that with three architectural invariants:

1. **Locality-Preserving Sequential Watermark Placement (`PlacementPlanner`)**
   - Fills GPU 0 up to a configurable watermark (default `0.90`, e.g. 14.4 GiB of 16 GiB), then spills subsequent allocations to GPU 1.
   - Because transformer models allocate layer weights sequentially, Layers `0..N/2` stay contiguous on GPU 0 and Layers `N/2+1..N` stay contiguous on GPU 1.
   - Activations cross PCIe **once per forward pass** at the GPU 0 → GPU 1 boundary instead of bouncing on every layer.
   - If even combined VRAM (32 GiB) is exhausted, an optional 3rd tier spills cleanly into pinned host RAM (taking advantage of 256 GiB system RAM).

2. **Weight-Pinned Compute Dispatch Routing (`DispatchRouter`)**
   - Large weight buffers are pinned to their home GPU and **never migrated across PCIe**.
   - Every SPIR-V compute dispatch runs on whichever GPU owns the highest weighted byte residency (pinned weights carry a 10× gravity multiplier).
   - Only small mismatched activation / KV buffers (KiB–MiB) are staged across GPUs.

3. **Pipelined Pinned Host-RAM Staging Ring + `dma-buf` P2P (`TransferEngine`)**
   - Pre-allocates persistently mapped, host-coherent staging rings on dedicated `VK_QUEUE_TRANSFER_BIT` DMA queues (zero hot-path allocations).
   - Overlaps `GPU 0 → pinned RAM` chunk `k+1` with `pinned RAM → GPU 1` chunk `k`.
   - Probes `VK_KHR_external_memory_fd` + `VK_EXT_external_memory_dma_buf` for direct P2P where kernel/RADV supports it, and applies safe `maxMemoryAllocationSize` caps for AMD `gfx803` (Polaris).

## Components

| Artifact | Purpose |
| --- | --- |
| `libvkpool_core.so` + `include/vkpool/vkpool.h` | Standalone C99/C++20 multi-GPU pool engine (usable from C/C++, Rust, Node, GGML, PyTorch, etc.) |
| `libVkLayer_vkpool.so` + `VkLayer_vkpool.json` | Transparent Khronos Vulkan Layer exposing N× GPUs as 1 unified `VkPhysicalDevice` with summed VRAM & `VK_EXT_memory_budget` |
| `vkpool-cli` | Standalone CLI: `info`, `bench`, and `run -- <any-vulkan-app>` |

## Build & Test (Linux)

```bash
cmake -S packages/vkpool -B packages/vkpool/build -DCMAKE_BUILD_TYPE=Release
cmake --build packages/vkpool/build -j
ctest --test-dir packages/vkpool/build --output-on-failure
```

## Usage

### 1. Inspect Pooled GPUs & Benchmark Cross-GPU Staging
```bash
./packages/vkpool/build/vkpool-cli info
./packages/vkpool/build/vkpool-cli bench 64
```

### 2. Run Any Unmodified Vulkan App with Unified VRAM
```bash
./packages/vkpool/build/vkpool-cli run -- vulkaninfo --summary
./packages/vkpool/build/vkpool-cli run -- llama-server -m model-30b.gguf -ngl 99
```

### 3. Environment Controls
| Variable | Default | Description |
| --- | --- | --- |
| `VKPOOL_WATERMARK` | `0.90` | Fraction of each GPU's VRAM filled before spilling to the next GPU |
| `VKPOOL_STAGING_MB` | `32` | Pinned host-RAM staging ring chunk size in MiB |
| `VKPOOL_RING_DEPTH` | `4` | Pipelined transfer ring depth (`2..8`) |
| `VKPOOL_DMABUF_P2P` | `1` | Enable `VK_EXT_external_memory_dma_buf` fast path when supported |
| `VKPOOL_HOST_OVERFLOW` | `1` | Spill to pinned host RAM if combined VRAM is full |
| `VKPOOL_SIMULATE_MULTI_GPU` | `0` | Create `N` logical slices on single-GPU/Lavapipe hosts for CI & dev testing |
