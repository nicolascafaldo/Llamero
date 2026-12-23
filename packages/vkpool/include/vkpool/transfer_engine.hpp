#pragma once

#include "vkpool/device_manager.hpp"
#include "vkpool/memory_allocator.hpp"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <vector>

namespace vkpool {

/**
 * Pipelined cross-GPU & host-to-GPU transfer engine.
 *
 * Design for 2x16 GiB AMD gfx803 + 256 GiB system RAM:
 *  - Pre-allocates persistently mapped, host-coherent staging ring buffers on
 *    every pooled GPU so zero allocations occur on the hot path.
 *  - Uses dedicated VK_QUEUE_TRANSFER_BIT DMA queues when available.
 *  - Pipelines large cross-GPU transfers in chunks (e.g. 32 MiB double/quad
 *    buffered) so GPU0 -> pinned RAM and pinned RAM -> GPU1 overlap on PCIe.
 *  - Supports dma-buf P2P fast path when kernel/RADV exposes external memory fd.
 */
class TransferEngine {
public:
    TransferEngine() = default;
    ~TransferEngine();

    TransferEngine(const TransferEngine&) = delete;
    TransferEngine& operator=(const TransferEngine&) = delete;

    VkResult initialize(
        DeviceManager* devices,
        size_t staging_chunk_bytes,
        uint32_t staging_ring_depth,
        bool enable_dmabuf_p2p
    );

    void shutdown();

    /** Upload from arbitrary host memory to a buffer on `dst_device`. */
    VkResult upload_to_buffer(
        uint32_t dst_device,
        VkBuffer dst_buffer,
        size_t dst_offset,
        const void* src_host,
        size_t size_bytes
    );

    /** Download from a buffer on `src_device` to arbitrary host memory. */
    VkResult download_from_buffer(
        uint32_t src_device,
        VkBuffer src_buffer,
        size_t src_offset,
        void* dst_host,
        size_t size_bytes
    );

    /** Copy between two buffers on the SAME GPU (pure VRAM DMA, zero PCIe). */
    VkResult copy_same_device(
        uint32_t device_idx,
        VkBuffer src_buffer,
        size_t src_offset,
        VkBuffer dst_buffer,
        size_t dst_offset,
        size_t size_bytes
    );

    /**
     * Copy between two buffers on DIFFERENT GPUs via pipelined pinned host-RAM
     * ring (or dma-buf P2P when supported).
     */
    VkResult copy_cross_device(
        uint32_t src_device,
        VkBuffer src_buffer,
        size_t src_offset,
        uint32_t dst_device,
        VkBuffer dst_buffer,
        size_t dst_offset,
        size_t size_bytes
    );

    struct Stats {
        uint64_t cross_gpu_transfers = 0;
        uint64_t cross_gpu_bytes = 0;
        uint64_t dmabuf_p2p_transfers = 0;
        uint64_t host_staged_transfers = 0;
        uint64_t total_transfer_ns = 0;
    };

    Stats stats() const;

private:
    struct StagingSlot {
        VkBuffer buffer = VK_NULL_HANDLE;
        VkDeviceMemory memory = VK_NULL_HANDLE;
        void* mapped = nullptr;
        VkCommandBuffer cmd = VK_NULL_HANDLE;
        VkFence fence = VK_NULL_HANDLE;
    };

    struct DeviceStagingRing {
        uint32_t device_index = 0;
        std::vector<StagingSlot> slots;
        std::unique_ptr<std::mutex> mutex;
        uint32_t cursor = 0;
    };

    struct DmabufPeerChannel {
        uint32_t src_device = 0;
        uint32_t dst_device = 0;
        bool attempted = false;
        bool supported = false;
        size_t capacity_bytes = 0;
        VkBuffer src_buf = VK_NULL_HANDLE;
        VkDeviceMemory src_mem = VK_NULL_HANDLE;
        VkBuffer dst_buf = VK_NULL_HANDLE;
        VkDeviceMemory dst_mem = VK_NULL_HANDLE;
        std::unique_ptr<std::mutex> mutex;
    };

    VkResult create_staging_ring(uint32_t device_idx);
    bool ensure_dmabuf_channel_locked(DmabufPeerChannel& ch);

    /**
     * Attempt zero-copy Linux dma-buf P2P transfer using a persistent pre-exported
     * peer ring buffer (zero per-transfer GEM allocations or fd imports).
     */
    bool try_copy_dmabuf_p2p(
        uint32_t src_device,
        VkBuffer src_buffer,
        size_t src_offset,
        uint32_t dst_device,
        VkBuffer dst_buffer,
        size_t dst_offset,
        size_t size_bytes
    );

    DeviceManager* devices_ = nullptr;
    size_t chunk_bytes_ = 32 * 1024 * 1024;
    uint32_t ring_depth_ = 4;
    bool enable_dmabuf_p2p_ = true;
    std::vector<DeviceStagingRing> rings_;
    std::vector<DmabufPeerChannel> p2p_channels_;

    std::atomic<uint64_t> cross_gpu_transfers_{0};
    std::atomic<uint64_t> cross_gpu_bytes_{0};
    std::atomic<uint64_t> dmabuf_p2p_transfers_{0};
    std::atomic<uint64_t> host_staged_transfers_{0};
    std::atomic<uint64_t> total_transfer_ns_{0};
};

} // namespace vkpool
