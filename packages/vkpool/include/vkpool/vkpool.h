#ifndef VKPOOL_H
#define VKPOOL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * vkpool — Application-agnostic Linux Vulkan Multi-GPU Unified VRAM Pool
 *
 * Pools N discrete Vulkan GPUs (e.g., 2x 16 GiB AMD gfx803 / RADV cards) into
 * one unified virtual VRAM space (e.g., 32 GiB) using:
 *   1. Locality-preserving sequential watermark placement (layer weights stay
 *      contiguous on one card and NEVER migrate across PCIe).
 *   2. Smart compute dispatch routing (dispatches run on the GPU owning the
 *      largest/weight operand; only small activations cross PCIe).
 *   3. Pipelined pinned host-RAM staging ring + optional dma-buf P2P fast path.
 */

typedef struct vkpool_context_s* vkpool_context_t;
typedef uint64_t vkpool_buffer_id_t;

typedef enum vkpool_result_e {
    VKPOOL_OK = 0,
    VKPOOL_ERR_INVALID_ARG = -1,
    VKPOOL_ERR_NO_DEVICES = -2,
    VKPOOL_ERR_VULKAN = -3,
    VKPOOL_ERR_OOM = -4,
    VKPOOL_ERR_NOT_FOUND = -5,
    VKPOOL_ERR_INTERNAL = -6
} vkpool_result_t;

typedef enum vkpool_placement_policy_e {
    /** Fill GPU 0 up to watermark, then GPU 1, etc. Best for transformer layers. */
    VKPOOL_PLACE_SEQUENTIAL_WATERMARK = 0,
    /** Place on whichever GPU currently has the most free VRAM. */
    VKPOOL_PLACE_LEAST_USED = 1,
    /** Round-robin across GPUs. */
    VKPOOL_PLACE_ROUND_ROBIN = 2
} vkpool_placement_policy_t;

typedef enum vkpool_buffer_hint_e {
    VKPOOL_HINT_AUTO = 0,
    /** Static model weights: pinned to home GPU, never migrated on dispatch. */
    VKPOOL_HINT_WEIGHT_PINNED = 1,
    /** Ephemeral activation / scratch tensor: cheap to stage across GPUs. */
    VKPOOL_HINT_ACTIVATION = 2,
    /** KV cache or recurrent state: locality-preferred. */
    VKPOOL_HINT_KV_CACHE = 3
} vkpool_buffer_hint_t;

typedef struct vkpool_config_s {
    /** Placement policy for new allocations. */
    vkpool_placement_policy_t placement_policy;
    /** Fraction of each GPU's DEVICE_LOCAL heap to fill before advancing (0.50..0.98, default 0.90). */
    float gpu_watermark;
    /** Pinned host-RAM staging ring chunk size in bytes (default 32 MiB). */
    size_t staging_chunk_bytes;
    /** Number of ring buffers per GPU pair for pipelined async transfers (default 4). */
    uint32_t staging_ring_depth;
    /** Enable dma-buf P2P when kernel/RADV supports VK_EXT_external_memory_dma_buf (1=yes, 0=no). */
    int enable_dmabuf_p2p;
    /** Enable host-RAM overflow tier if combined VRAM is exhausted (1=yes, 0=no). */
    int enable_host_overflow;
    /** Max host-RAM overflow budget in bytes (0 = auto up to 50% of system RAM). */
    uint64_t host_overflow_limit_bytes;
    /**
     * Development/CI testing: if > 1 and only 1 physical Vulkan device exists
     * (e.g. Lavapipe), create N logical device slices over it to test multi-GPU pooling.
     * Set to 0 in production.
     */
    uint32_t simulate_multi_gpu_count;
} vkpool_config_t;

typedef struct vkpool_device_info_s {
    uint32_t pool_index;
    char name[256];
    uint32_t vendor_id;
    uint32_t device_id;
    uint64_t vram_total_bytes;
    uint64_t vram_used_bytes;
    uint64_t max_allocation_bytes;
    int supports_dmabuf_p2p;
    int supports_timeline_semaphore;
    int is_simulated_slice;
} vkpool_device_info_t;

typedef struct vkpool_telemetry_s {
    uint32_t device_count;
    uint64_t total_vram_bytes;
    uint64_t used_vram_bytes;
    uint64_t host_overflow_used_bytes;
    uint64_t total_dispatches;
    uint64_t local_dispatches;
    uint64_t cross_gpu_dispatches;
    uint64_t cross_gpu_transfers;
    uint64_t cross_gpu_bytes_transferred;
    uint64_t dmabuf_p2p_transfers;
    uint64_t host_staged_transfers;
    double avg_transfer_bandwidth_gbps;
} vkpool_telemetry_t;

/** Populate a vkpool_config_t with sensible defaults (and VKPOOL_* env overrides). */
void vkpool_config_default(vkpool_config_t* out_cfg);

/** Create a standalone multi-GPU Vulkan pool context. */
vkpool_result_t vkpool_create(const vkpool_config_t* cfg, vkpool_context_t* out_ctx);

/** Destroy a pool context and release all GPU/host allocations. */
void vkpool_destroy(vkpool_context_t ctx);

/** Query number of pooled GPUs and per-GPU metadata. */
uint32_t vkpool_get_device_count(vkpool_context_t ctx);
vkpool_result_t vkpool_get_device_info(vkpool_context_t ctx, uint32_t index, vkpool_device_info_t* out_info);

/** Query unified telemetry & transfer statistics. */
vkpool_result_t vkpool_get_telemetry(vkpool_context_t ctx, vkpool_telemetry_t* out_telemetry);

/** Allocate a unified virtual buffer across the GPU pool. */
vkpool_result_t vkpool_buffer_alloc(
    vkpool_context_t ctx,
    size_t size_bytes,
    vkpool_buffer_hint_t hint,
    vkpool_buffer_id_t* out_id
);

/** Free a unified virtual buffer. */
vkpool_result_t vkpool_buffer_free(vkpool_context_t ctx, vkpool_buffer_id_t id);

/** Query which physical GPU currently owns the buffer (-1 if host overflow). */
int32_t vkpool_buffer_home_device(vkpool_context_t ctx, vkpool_buffer_id_t id);

/** Upload host data into a unified virtual buffer (regardless of which GPU owns it). */
vkpool_result_t vkpool_buffer_upload(
    vkpool_context_t ctx,
    vkpool_buffer_id_t id,
    const void* src,
    size_t size_bytes,
    size_t dst_offset
);

/** Download data from a unified virtual buffer back to host RAM. */
vkpool_result_t vkpool_buffer_download(
    vkpool_context_t ctx,
    vkpool_buffer_id_t id,
    void* dst,
    size_t size_bytes,
    size_t src_offset
);

/** Explicitly copy between any two pooled buffers (same-GPU or cross-GPU). */
vkpool_result_t vkpool_buffer_copy(
    vkpool_context_t ctx,
    vkpool_buffer_id_t src_id,
    size_t src_offset,
    vkpool_buffer_id_t dst_id,
    size_t dst_offset,
    size_t size_bytes
);

/**
 * Execute a SPIR-V compute shader over a list of unified buffers.
 * Automatically picks the optimal GPU (the one holding the largest/weight buffer),
 * stages any mismatched small operands via the transfer engine, executes, and
 * syncs modified outputs back to their home GPU if needed.
 */
vkpool_result_t vkpool_dispatch_spirv(
    vkpool_context_t ctx,
    const uint32_t* spirv_code,
    size_t spirv_byte_size,
    const char* entry_point,
    const vkpool_buffer_id_t* buffer_ids,
    const int* buffer_is_written,
    uint32_t buffer_count,
    const void* push_constants,
    uint32_t push_constant_bytes,
    uint32_t group_x,
    uint32_t group_y,
    uint32_t group_z
);

#ifdef __cplusplus
}
#endif

#endif /* VKPOOL_H */
