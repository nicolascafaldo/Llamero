#pragma once

#include "vkpool/device_manager.hpp"
#include "vkpool/transfer_engine.hpp"
#include "vkpool/vkpool.h"

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <vector>

namespace vkpool {

/**
 * Tier 2B: Tensor-Parallel Sharded Tensors & Fast Vulkan All-Reduce
 *
 * Splits weight/activation tensors across all N pooled GPUs so every card's
 * VRAM bandwidth contributes to single-stream token generation, then performs a
 * fast zero-malloc All-Reduce over the small hidden-state output vector using
 * cached pipelines, reusable ExecSlots, and persistent per-GPU worker threads.
 */
enum class AllReduceOp {
    Sum = 0,
    Mean = 1,
    Max = 2
};

struct ShardedTensor {
    size_t shard_bytes = 0;
    std::vector<uint32_t> device_indices;
    std::vector<VkBuffer> buffers;
    std::vector<VkDeviceMemory> memories;
};

class TensorParallelEngine {
public:
    TensorParallelEngine(DeviceManager* devices, TransferEngine* transfer);
    ~TensorParallelEngine();

    TensorParallelEngine(const TensorParallelEngine&) = delete;
    TensorParallelEngine& operator=(const TensorParallelEngine&) = delete;

    /** Allocate an identical-sized shard on every pooled GPU [0..N-1]. */
    vkpool_result_t alloc_sharded(size_t shard_bytes, ShardedTensor* out_tensor);
    void free_sharded(ShardedTensor* tensor);

    /** Upload distinct per-shard host data onto each GPU shard. */
    vkpool_result_t upload_shards(
        const ShardedTensor& tensor,
        const std::vector<const void*>& per_shard_src
    );

    /** Replicate identical host data onto all GPU shards (e.g. input activation x). */
    vkpool_result_t broadcast_to_shards(
        const ShardedTensor& tensor,
        const void* src_host,
        size_t bytes
    );

    /** Download a specific GPU shard back to host RAM. */
    vkpool_result_t download_shard(
        const ShardedTensor& tensor,
        uint32_t shard_idx,
        void* dst_host,
        size_t bytes
    );

    /**
     * Dispatch a SPIR-V compute shader concurrently across all N GPUs, binding
     * each GPU's own local shard from `tensors` at binding `0..tensor_count-1`.
     * Uses cached pipelines, reusable ExecSlots, and persistent worker threads.
     */
    vkpool_result_t dispatch_parallel_spirv(
        const uint32_t* spirv_code,
        size_t spirv_byte_size,
        const char* entry_point,
        const std::vector<const ShardedTensor*>& tensors,
        const void* push_constants,
        uint32_t push_constant_bytes,
        uint32_t group_x,
        uint32_t group_y,
        uint32_t group_z
    );

    /**
     * Fast zero-malloc Vulkan All-Reduce over float32 shards across all N GPUs
     * and broadcast the reduced result back to every shard.
     */
    vkpool_result_t all_reduce_f32(
        const ShardedTensor& tensor,
        size_t float_count,
        AllReduceOp op = AllReduceOp::Sum
    );

private:
    struct CachedPipeline {
        uint32_t device_idx = 0;
        VkShaderModule sm = VK_NULL_HANDLE;
        VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
        VkPipelineLayout pl = VK_NULL_HANDLE;
        VkPipeline pipe = VK_NULL_HANDLE;
    };

    struct ExecSlot {
        VkDescriptorPool dpool = VK_NULL_HANDLE;
        VkCommandBuffer cmd = VK_NULL_HANDLE;
        VkFence fence = VK_NULL_HANDLE;
    };

    void run_parallel_on_workers(const std::function<void(uint32_t)>& fn);
    VkResult get_or_create_pipeline(
        uint32_t device_idx,
        const uint32_t* spirv_code,
        size_t spirv_byte_size,
        const char* entry_point,
        uint32_t binding_count,
        uint32_t push_constant_bytes,
        CachedPipeline* out_cp
    );

    DeviceManager* devices_ = nullptr;
    TransferEngine* transfer_ = nullptr;

    std::vector<ExecSlot> exec_slots_;
    std::mutex pipe_cache_mu_;
    std::unordered_map<uint64_t, CachedPipeline> pipe_cache_;

    // Reusable All-Reduce scratch buffers (avoid per-token malloc)
    std::vector<std::vector<float>> partials_scratch_;
    std::vector<float> reduced_scratch_;

    // Persistent per-GPU worker pool
    std::mutex work_mu_;
    std::condition_variable work_cv_;
    std::condition_variable done_cv_;
    std::function<void(uint32_t)> current_task_;
    uint64_t task_gen_ = 0;
    uint32_t workers_remaining_ = 0;
    bool stop_workers_ = false;
    std::vector<std::thread> workers_;
};

} // namespace vkpool
