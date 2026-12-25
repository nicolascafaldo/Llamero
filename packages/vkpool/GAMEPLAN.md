# vkpool Gameplan — Linux Vulkan Multi-GPU Unified VRAM Pool

> Goal: Pool 2× 16 GiB Linux Vulkan GPUs (e.g. AMD `gfx803` / RADV + 256 GiB system RAM) into one unified 32 GiB virtual GPU for AI inference and general Vulkan compute — **without cutting performance** and **without coupling to Llamero**.

---

## Core Performance Invariants

1. **Never migrate model weights across PCIe**: Weight tensors stay pinned on their home GPU; compute dispatches follow the weights (`DispatchRouter` 10× weight gravity).
2. **Minimize PCIe crossings to once per forward pass**: Sequential watermark placement (`PlacementPlanner`, default `0.90`) fills GPU 0 with layers `0..N/2` and GPU 1 with layers `N/2+1..N`, so only small activation tensors (KiB–MiB) cross PCIe at the GPU 0 → GPU 1 boundary.
3. **Overlap PCIe transfers when crossing GPUs**: Use `dma-buf` P2P (`VK_KHR_external_memory_fd` + `VK_EXT_external_memory_dma_buf`) when hardware/RADV supports it, and automatically fall back to a pre-allocated, persistently mapped, pipelined host-RAM staging ring on dedicated `VK_QUEUE_TRANSFER_BIT` DMA queues.
4. **Application-agnostic isolation**: `packages/vkpool/` has zero imports from Llamero and can be split into its own Git repository at any time.

---

## Milestone Checklist

### Phase 1 — Core Engine & Foundation *(Completed)*
- [x] Standalone CMake C++20 project (`packages/vkpool/CMakeLists.txt`) with C99 ABI (`include/vkpool/vkpool.h`)
- [x] `DeviceManager`: discrete Linux GPU discovery, AMD `gfx803` safe allocation caps, dedicated compute + transfer queues, `VKPOOL_SIMULATE_MULTI_GPU` mode
- [x] `PlacementPlanner`: sequential watermark placement (2×16 GiB → 32 GiB) + pinned host-RAM overflow tier
- [x] `DispatchRouter`: weight-pinned residency scoring (10× weight gravity)
- [x] `TransferEngine`: pipelined persistently-mapped host-RAM staging ring + bandwidth telemetry
- [x] `PoolEngine` + `vkpool-cli` (`info`, `bench`, `run -- <cmd>`)
- [x] Transparent Khronos Vulkan Layer (`libVkLayer_vkpool.so`) synthesizing 1 unified `VkPhysicalDevice`, summed `DEVICE_LOCAL` VRAM & `VK_EXT_memory_budget`, and multi-GPU `vkAllocateMemory` / `vkBindBufferMemory`

### Phase 2 — `dma-buf` P2P Zero-Copy Fast Path in `TransferEngine` *(Completed)*
- [x] Resolve `vkGetMemoryFdKHR` dynamically per device when `VK_KHR_external_memory_fd` + `VK_EXT_external_memory_dma_buf` are enabled
- [x] Implement `try_copy_dmabuf_p2p(src_device, src_buffer, dst_device, dst_buffer, size)`:
  - Export peer-accessible `dma-buf` fd from `src_device` staging/source buffer
  - Import `dma-buf` fd directly into `dst_device` via `VkImportMemoryFdInfoKHR`
  - Execute single-hop GPU DMA copy into `dst_buffer` and increment `dmabuf_p2p_transfers`
- [x] Automatically detect unsupported P2P topologies (e.g. non-ACS PCIe root complex, `gfx803` BAR limits, software Vulkan) and cache fallback to the pipelined pinned host-RAM staging ring without failing or retrying per transfer
- [x] Verify both P2P-enabled (`VKPOOL_DMABUF_P2P=1`) and host-staged (`VKPOOL_DMABUF_P2P=0`) paths in unit/integration tests

### Phase 3 — Transparent Command-Buffer Compute & Copy Interception in `libVkLayer_vkpool.so` *(Completed)*
- [x] Intercept shader/pipeline/descriptor lifecycle:
  - `vkCreateShaderModule` / `vkDestroyShaderModule` (retain SPIR-V words for secondary GPU mirroring)
  - `vkCreateDescriptorSetLayout` / `vkDestroyDescriptorSetLayout`
  - `vkCreatePipelineLayout` / `vkDestroyPipelineLayout`
  - `vkCreateComputePipelines` / `vkDestroyPipeline`
  - `vkAllocateDescriptorSets` / `vkUpdateDescriptorSets` (track buffer bindings per descriptor set)
- [x] Intercept command buffer recording & submission:
  - `vkAllocateCommandBuffers`, `vkFreeCommandBuffers`, `vkBeginCommandBuffer`, `vkResetCommandBuffer`, `vkEndCommandBuffer`
  - `vkCmdBindPipeline`, `vkCmdBindDescriptorSets`, `vkCmdPushConstants`, `vkCmdDispatch`, `vkCmdCopyBuffer`
  - `vkQueueSubmit` (zero-overhead passthrough when purely local to GPU 0; automatic `DispatchRouter` + `TransferEngine` replay when touching GPU 1..N-1 buffers!)
- [x] Upgrade `test_layer_e2e` to execute a real 2-layer SPIR-V compute workload using **only standard unmodified Vulkan API calls** across GPU 0 and GPU 1 and verify exact floating-point output

### Phase 4 — Opt-In Llamero Integration Toggle (Zero Coupling) *(Completed)*
- [x] Inspect Llamero's backend/server launch path (`server/lifecycle.ts`, `shared/types.ts`, `server/configStore.ts`)
- [x] Add optional `vulkanGpuPool` toggle (`models.yaml` / Settings UI / `LLAMERO_USE_VKPOOL=1`) that injects `VK_LAYER_PATH` + `VK_INSTANCE_LAYERS=VK_LAYER_VKPOOL_unified_vram` when launching `llama-server` if `packages/vkpool/build/VkLayer_vkpool.json` is built
- [x] Keep `packages/vkpool/` 100% independent of Llamero (zero references or imports back to Llamero)

### Phase 5 — Real Hardware Validation Checklist (Dual `gfx803` Linux Box)
- [ ] Run `./packages/vkpool/build/vkpool-cli info` on the dual 16 GiB `gfx803` host and confirm both cards + 32 GiB combined VRAM
- [ ] Run `./packages/vkpool/build/vkpool-cli bench 64` to measure PCIe cross-GPU staging vs `dma-buf` P2P bandwidth
- [ ] Run `./packages/vkpool/build/vkpool-cli run -- llama-server -m <24B-32B-Q4.gguf> -ngl 99` and verify full-layer offload across both 16 GiB cards without OOM

### Phase 6 — High-Performance Fast Path Optimizations *(Completed)*
- [x] **Opt 1 — Lazy Write-Back Residency Cache + Persistent Shadow Buffers**: cache shadow `VkBuffer`/`VkDeviceMemory` per `(buffer, device)` and track `latest_valid_device` so consecutive layers on GPU 1 stay hot in GPU 1 VRAM (cuts ~30 PCIe round-trips/token down to 1)
- [x] **Opt 2 — Secondary-GPU Pipeline & Shader Cache**: cache mirrored `(VkShaderModule, VkDescriptorSetLayout, VkPipelineLayout, VkPipeline)` per `(pipeline/spirv_hash, device)` + reusable descriptor pool & fence (eliminates 1–15 ms per-dispatch shader recompilation)
- [x] **Opt 3 — Command-Buffer Batching per GPU Segment**: group consecutive dispatches targeting the same GPU into a single `VkCommandBuffer` with `vkCmdPipelineBarrier` (`SHADER_WRITE -> SHADER_READ`), submitting once at GPU boundaries
- [x] **Opt 4 — Pre-Allocated Persistently Mapped Staging Buffer on GPU 0**: replace per-copy heap bounce `std::vector` + temp `VkBuffer` in the Vulkan layer with a persistent pinned host-visible staging buffer on GPU 0
- [x] **Opt 5 — Persistent Pre-Exported `dma-buf` P2P Ring**: pre-export/import peer `dma-buf` ring buffers once at `TransferEngine::initialize()` so P2P transfers execute with zero per-transfer GEM allocations or `ioctl` fd imports
- [x] **Verification — Multi-Layer Residency & Cache Regression Test**: prove 8+ consecutive layers on GPU 1 trigger only 1 PCIe crossing and hit the cached pipeline

### Phase 7 — Tier 2A: Async Micro-Batch Pipeline Parallelism (`PipelineScheduler`) *(Completed)*
- [x] Implement `PipelineScheduler` (`include/vkpool/pipeline_scheduler.hpp`, `src/core/pipeline_scheduler.cpp`) executing overlapped micro-batches across GPU 0 and GPU 1 concurrently (GPU 0 computes micro-batch `m+1` while GPU 1 computes micro-batch `m`)
- [x] Track per-stage overlap telemetry and verify exact numerical results across 8 concurrent micro-batches

### Phase 8 — Tier 2B: Tensor-Parallel Sharded Tensors & Fast Vulkan All-Reduce (`TensorParallelEngine`) *(Completed)*
- [x] Implement `TensorParallelEngine` (`include/vkpool/tensor_parallel.hpp`, `src/core/tensor_parallel.cpp`) for splitting tensors across all `N` pooled GPUs, dispatching SPIR-V kernels concurrently across every GPU's compute queue, and running a fast pinned-RAM All-Reduce (`SUM` / `MEAN` / `MAX`)
- [x] Verify parallel 2-GPU compute + exact All-Reduce numerical convergence

### Phase 9 — Tier 3: Async Double-Buffered 256 GiB RAM-to-VRAM Prefetcher (`TieredPrefetcher`) *(Completed)*
- [x] Implement `TieredPrefetcher` (`include/vkpool/tiered_prefetcher.hpp`, `src/core/tiered_prefetcher.cpp`) with a VRAM hot cache (LRU eviction + pinned shared layers) backed by pinned host RAM and a background async DMA prefetch worker
- [x] Verify LRU eviction, cache hits, async prefetch overlap, and exact SPIR-V compute on streamed MoE experts / overflow layers

### Phase 10 — Tier 4A/B: Sparse Virtual Buffers & Heterogeneous Multi-Vendor Pooling *(Completed)*
- [x] Implement `SparseVirtualBuffer` (`include/vkpool/sparse_buffer.hpp`, `src/core/sparse_buffer.cpp`) exposing a single contiguous logical buffer larger than any individual GPU's VRAM via page-table chunking across GPU 0 + GPU 1 (with native `sparseBinding` detection)
- [x] Support mixed-vendor heterogeneous GPU pooling (AMD + Intel + NVIDIA) with capability intersection & VRAM-proportional budgets

### Phase 11 — Tier 4C: Networked Multi-Machine GPU Pooling Transport (`NetTransport` + `vkpool-cli serve`) *(Completed)*
- [x] Implement `NetPoolServer` & `NetPoolClient` (`include/vkpool/net_transport.hpp`, `src/core/net_transport.cpp`) over Linux TCP (`TCP_NODELAY` + 16 MiB socket buffers) supporting remote `ALLOC`, `FREE`, `UPLOAD`, `DOWNLOAD`, and `DISPATCH_SPIRV`
- [x] Add `vkpool-cli serve [port]` subcommand to expose a remote Linux machine's Vulkan GPUs over the network
- [x] Verify end-to-end remote SPIR-V compute execution over localhost TCP in `test_tier4_sparse_and_net`

### Phase 12 — Token/sec Hot-Path Throughput Optimizations *(Completed)*
- [x] **Zero-Churn Reusable `ExecSlot` Pool**: pre-allocate `VkDescriptorPool`, `VkCommandBuffer`, and `VkFence` per device in `PoolEngine` and `TensorParallelEngine` (`vkResetDescriptorPool` + `vkResetCommandBuffer` + `vkResetFences` on hot path)
- [x] **Persistent Worker Pool & Zero-Malloc All-Reduce**: eliminate per-token `std::thread` spawns and `std::vector` heap allocations in `TensorParallelEngine::all_reduce_f32`
- [x] **Pipelined `TransferEngine::download_from_buffer`**: overlap GPU DMA read of chunk `k+1` with host RAM `memcpy` of chunk `k`
- [x] **`vkpool-cli bench-toks [layers]`**: measure 32-layer All-Reduce sync latency (`ms/token`, `µs/layer`, and sync-ceiling `tok/s`)

---

## Verification Commands

```bash
cmake -S packages/vkpool -B packages/vkpool/build -DCMAKE_BUILD_TYPE=Release
cmake --build packages/vkpool/build -j
ctest --test-dir packages/vkpool/build --timeout 15 --output-on-failure -V
VKPOOL_SIMULATE_MULTI_GPU=2 ./packages/vkpool/build/vkpool-cli info
VKPOOL_SIMULATE_MULTI_GPU=2 ./packages/vkpool/build/vkpool-cli run -- vulkaninfo --summary
```
