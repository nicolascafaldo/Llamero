#pragma once

#include "vkpool/vkpool.h"

#include <vulkan/vulkan.h>

#include <cstddef>
#include <cstdint>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace vkpool {

/**
 * Pure placement planner separated from Vulkan allocation calls so it can be
 * thoroughly unit-tested without GPU hardware and shared by both the core
 * engine and the transparent Vulkan layer.
 */
class PlacementPlanner {
public:
    struct DeviceBudget {
        uint32_t device_index = 0;
        uint64_t total_vram_bytes = 0;
        uint64_t used_vram_bytes = 0;
        uint64_t max_allocation_bytes = 0;
    };

    PlacementPlanner(
        std::vector<DeviceBudget> budgets,
        vkpool_placement_policy_t policy,
        float gpu_watermark,
        bool enable_host_overflow,
        uint64_t host_overflow_limit_bytes
    );

    /**
     * Pick the target GPU index for an allocation of `size_bytes`.
     * Returns GPU index [0..N-1], or -1 for host-RAM overflow tier, or -2 on OOM.
     * Also reserves the bytes in the planner's accounting.
     */
    int32_t plan_and_reserve(size_t size_bytes, vkpool_buffer_hint_t hint);

    /** Release previously reserved bytes when a buffer is freed. */
    void release(int32_t device_index, size_t size_bytes);

    uint64_t used_vram(uint32_t device_index) const;
    uint64_t total_used_vram() const;
    uint64_t total_vram() const;
    uint64_t host_overflow_used() const;
    uint32_t device_count() const { return static_cast<uint32_t>(budgets_.size()); }

private:
    bool can_fit_on_device(uint32_t idx, size_t size_bytes, bool respect_watermark) const;

    mutable std::mutex mu_;
    std::vector<DeviceBudget> budgets_;
    vkpool_placement_policy_t policy_;
    float watermark_;
    bool enable_host_overflow_;
    uint64_t host_overflow_limit_;
    uint64_t host_overflow_used_ = 0;
    uint32_t rr_cursor_ = 0;
};

/**
 * Tracks a single unified virtual buffer backed by a real VkBuffer + VkDeviceMemory
 * on its home GPU (or pinned host-visible memory if spilled to host overflow).
 */
struct VirtualBuffer {
    struct ShadowCopy {
        VkBuffer buffer = VK_NULL_HANDLE;
        VkDeviceMemory memory = VK_NULL_HANDLE;
    };

    vkpool_buffer_id_t id = 0;
    size_t size_bytes = 0;
    vkpool_buffer_hint_t hint = VKPOOL_HINT_AUTO;

    /** Home GPU index [0..N-1], or -1 if living in host-RAM overflow. */
    int32_t home_device = -1;

    /**
     * Lazy write-back coherency: GPU index currently holding the freshest data.
     * Avoids copying intermediate activations back to home_device between
     * consecutive layers executing on the same secondary GPU.
     */
    int32_t latest_valid_device = -1;

    /** Real Vulkan backing on `home_device` (or device 0 for host-overflow). */
    VkBuffer vk_buffer = VK_NULL_HANDLE;
    VkDeviceMemory vk_memory = VK_NULL_HANDLE;
    void* host_mapped_ptr = nullptr;
    bool is_pinned_weight = false;

    /** Persistent shadow buffers cached per peer GPU index. */
    std::unordered_map<uint32_t, ShadowCopy> shadows;

    /** Optional exported dma-buf fd when P2P sharing is enabled. */
    int dmabuf_fd = -1;
};

} // namespace vkpool
