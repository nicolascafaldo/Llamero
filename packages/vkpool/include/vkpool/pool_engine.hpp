#pragma once

#include "vkpool/device_manager.hpp"
#include "vkpool/dispatch_router.hpp"
#include "vkpool/memory_allocator.hpp"
#include "vkpool/transfer_engine.hpp"
#include "vkpool/vkpool.h"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace vkpool {

/**
 * Top-level C++20 multi-GPU Vulkan pool engine.
 * Can be used directly via C++/C API or wrapped by the transparent Vulkan layer.
 */
class PoolEngine {
public:
    PoolEngine() = default;
    ~PoolEngine();

    PoolEngine(const PoolEngine&) = delete;
    PoolEngine& operator=(const PoolEngine&) = delete;

    vkpool_result_t initialize(const vkpool_config_t& cfg, VkInstance external_instance = VK_NULL_HANDLE);
    void shutdown();

    uint32_t device_count() const { return devices_.device_count(); }
    vkpool_result_t get_device_info(uint32_t index, vkpool_device_info_t* out_info) const;
    vkpool_result_t get_telemetry(vkpool_telemetry_t* out_telemetry) const;

    vkpool_result_t alloc_buffer(size_t size_bytes, vkpool_buffer_hint_t hint, vkpool_buffer_id_t* out_id);
    vkpool_result_t free_buffer(vkpool_buffer_id_t id);
    int32_t buffer_home_device(vkpool_buffer_id_t id) const;

    vkpool_result_t upload_buffer(vkpool_buffer_id_t id, const void* src, size_t size_bytes, size_t dst_offset);
    vkpool_result_t download_buffer(vkpool_buffer_id_t id, void* dst, size_t size_bytes, size_t src_offset);
    vkpool_result_t copy_buffer(
        vkpool_buffer_id_t src_id,
        size_t src_offset,
        vkpool_buffer_id_t dst_id,
        size_t dst_offset,
        size_t size_bytes
    );

    vkpool_result_t dispatch_spirv(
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

    DeviceManager& device_manager() { return devices_; }
    TransferEngine& transfer_engine() { return transfer_; }
    PlacementPlanner* planner() { return planner_.get(); }

private:
    struct CachedPipeline {
        uint32_t device_idx = 0;
        VkShaderModule shader_mod = VK_NULL_HANDLE;
        VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
        VkPipelineLayout pipe_layout = VK_NULL_HANDLE;
        VkPipeline pipeline = VK_NULL_HANDLE;
    };

    struct ExecSlot {
        VkDescriptorPool dpool = VK_NULL_HANDLE;
        VkCommandBuffer cmd = VK_NULL_HANDLE;
        VkFence fence = VK_NULL_HANDLE;
        std::unique_ptr<std::mutex> mutex;
    };

    VkResult init_exec_slots();
    void destroy_exec_slots();

    VkResult get_or_create_pipeline(
        uint32_t device_idx,
        const uint32_t* spirv_code,
        size_t spirv_byte_size,
        const char* entry_point,
        uint32_t buffer_count,
        uint32_t push_constant_bytes,
        CachedPipeline* out_cached
    );

    VkBuffer get_buffer_on_device_locked(VirtualBuffer& vb, uint32_t dev_idx);

    VkResult create_device_buffer(
        uint32_t device_idx,
        size_t size_bytes,
        VkBufferUsageFlags usage,
        VkMemoryPropertyFlags mem_flags,
        VkBuffer* out_buf,
        VkDeviceMemory* out_mem
    );

    void destroy_device_buffer(uint32_t device_idx, VkBuffer buf, VkDeviceMemory mem);

    vkpool_config_t config_{};
    bool initialized_ = false;

    DeviceManager devices_;
    std::unique_ptr<PlacementPlanner> planner_;
    TransferEngine transfer_;
    std::vector<ExecSlot> exec_slots_;

    mutable std::mutex buffers_mutex_;
    std::unordered_map<vkpool_buffer_id_t, VirtualBuffer> buffers_;
    std::atomic<vkpool_buffer_id_t> next_buffer_id_{1};

    std::mutex pipeline_cache_mutex_;
    std::unordered_map<uint64_t, CachedPipeline> pipeline_cache_;

    std::atomic<uint64_t> total_dispatches_{0};
    std::atomic<uint64_t> local_dispatches_{0};
    std::atomic<uint64_t> cross_gpu_dispatches_{0};
};

} // namespace vkpool
