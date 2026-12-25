#include "vkpool/tensor_parallel.hpp"

#include <algorithm>
#include <cstring>
#include <thread>
#include <vector>

namespace vkpool {

TensorParallelEngine::TensorParallelEngine(DeviceManager* devices, TransferEngine* transfer)
    : devices_(devices), transfer_(transfer) {}

vkpool_result_t TensorParallelEngine::alloc_sharded(size_t shard_bytes, ShardedTensor* out_tensor) {
    if (!devices_ || !out_tensor || shard_bytes == 0 || devices_->device_count() == 0) {
        return VKPOOL_ERR_INVALID_ARG;
    }

    const uint32_t n = devices_->device_count();
    ShardedTensor t{};
    t.shard_bytes = shard_bytes;
    t.device_indices.resize(n);
    t.buffers.assign(n, VK_NULL_HANDLE);
    t.memories.assign(n, VK_NULL_HANDLE);

    for (uint32_t i = 0; i < n; ++i) {
        t.device_indices[i] = i;
        auto& dev = devices_->device(i);

        VkBufferCreateInfo bci{};
        bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
        bci.size = std::max<size_t>(shard_bytes, 16);
        bci.usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT |
                    VK_BUFFER_USAGE_TRANSFER_SRC_BIT |
                    VK_BUFFER_USAGE_TRANSFER_DST_BIT;
        bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

        if (vkCreateBuffer(dev.device, &bci, nullptr, &t.buffers[i]) != VK_SUCCESS) {
            free_sharded(&t);
            return VKPOOL_ERR_VULKAN;
        }

        VkMemoryRequirements req{};
        vkGetBufferMemoryRequirements(dev.device, t.buffers[i], &req);
        uint32_t mtype = DeviceManager::find_memory_type(
            dev.memory_properties, req.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0
        );
        if (mtype == UINT32_MAX) {
            mtype = DeviceManager::find_memory_type(
                dev.memory_properties, req.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, 0
            );
        }

        VkMemoryAllocateInfo mai{};
        mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
        mai.allocationSize = req.size;
        mai.memoryTypeIndex = mtype;

        if (vkAllocateMemory(dev.device, &mai, nullptr, &t.memories[i]) != VK_SUCCESS ||
            vkBindBufferMemory(dev.device, t.buffers[i], t.memories[i], 0) != VK_SUCCESS) {
            free_sharded(&t);
            return VKPOOL_ERR_VULKAN;
        }
    }

    *out_tensor = std::move(t);
    return VKPOOL_OK;
}

void TensorParallelEngine::free_sharded(ShardedTensor* tensor) {
    if (!tensor || !devices_) return;
    for (size_t i = 0; i < tensor->device_indices.size(); ++i) {
        const uint32_t d = tensor->device_indices[i];
        if (d >= devices_->device_count()) continue;
        VkDevice dev = devices_->device(d).device;
        if (dev == VK_NULL_HANDLE) continue;
        if (i < tensor->buffers.size() && tensor->buffers[i] != VK_NULL_HANDLE) {
            vkDestroyBuffer(dev, tensor->buffers[i], nullptr);
        }
        if (i < tensor->memories.size() && tensor->memories[i] != VK_NULL_HANDLE) {
            vkFreeMemory(dev, tensor->memories[i], nullptr);
        }
    }
    *tensor = ShardedTensor{};
}

vkpool_result_t TensorParallelEngine::upload_shards(
    const ShardedTensor& tensor,
    const std::vector<const void*>& per_shard_src
) {
    if (!transfer_ || per_shard_src.size() != tensor.buffers.size()) {
        return VKPOOL_ERR_INVALID_ARG;
    }
    for (size_t i = 0; i < tensor.buffers.size(); ++i) {
        if (!per_shard_src[i]) return VKPOOL_ERR_INVALID_ARG;
        VkResult r = transfer_->upload_to_buffer(
            tensor.device_indices[i], tensor.buffers[i], 0, per_shard_src[i], tensor.shard_bytes
        );
        if (r != VK_SUCCESS) return VKPOOL_ERR_VULKAN;
    }
    return VKPOOL_OK;
}

vkpool_result_t TensorParallelEngine::broadcast_to_shards(
    const ShardedTensor& tensor,
    const void* src_host,
    size_t bytes
) {
    if (!transfer_ || !src_host || bytes > tensor.shard_bytes) return VKPOOL_ERR_INVALID_ARG;
    for (size_t i = 0; i < tensor.buffers.size(); ++i) {
        VkResult r = transfer_->upload_to_buffer(
            tensor.device_indices[i], tensor.buffers[i], 0, src_host, bytes
        );
        if (r != VK_SUCCESS) return VKPOOL_ERR_VULKAN;
    }
    return VKPOOL_OK;
}

vkpool_result_t TensorParallelEngine::download_shard(
    const ShardedTensor& tensor,
    uint32_t shard_idx,
    void* dst_host,
    size_t bytes
) {
    if (!transfer_ || !dst_host || shard_idx >= tensor.buffers.size() || bytes > tensor.shard_bytes) {
        return VKPOOL_ERR_INVALID_ARG;
    }
    VkResult r = transfer_->download_from_buffer(
        tensor.device_indices[shard_idx], tensor.buffers[shard_idx], 0, dst_host, bytes
    );
    return r == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

vkpool_result_t TensorParallelEngine::dispatch_parallel_spirv(
    const uint32_t* spirv_code,
    size_t spirv_byte_size,
    const char* entry_point,
    const std::vector<const ShardedTensor*>& tensors,
    const void* push_constants,
    uint32_t push_constant_bytes,
    uint32_t group_x,
    uint32_t group_y,
    uint32_t group_z
) {
    if (!devices_ || !spirv_code || spirv_byte_size == 0 || !entry_point || tensors.empty()) {
        return VKPOOL_ERR_INVALID_ARG;
    }

    const uint32_t n = devices_->device_count();
    const uint32_t binding_count = static_cast<uint32_t>(tensors.size());
    std::vector<VkResult> results(n, VK_SUCCESS);
    std::vector<std::thread> threads;
    threads.reserve(n);

    for (uint32_t d = 0; d < n; ++d) {
        threads.emplace_back([&, d]() {
            auto& dev = devices_->device(d);

            VkShaderModuleCreateInfo smci{};
            smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
            smci.codeSize = spirv_byte_size;
            smci.pCode = spirv_code;

            VkShaderModule sm = VK_NULL_HANDLE;
            VkResult res = vkCreateShaderModule(dev.device, &smci, nullptr, &sm);

            std::vector<VkDescriptorSetLayoutBinding> bindings(binding_count);
            for (uint32_t b = 0; b < binding_count; ++b) {
                bindings[b].binding = b;
                bindings[b].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
                bindings[b].descriptorCount = 1;
                bindings[b].stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
            }

            VkDescriptorSetLayoutCreateInfo dslci{};
            dslci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
            dslci.bindingCount = binding_count;
            dslci.pBindings = bindings.data();
            VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
            if (res == VK_SUCCESS) res = vkCreateDescriptorSetLayout(dev.device, &dslci, nullptr, &dsl);

            VkPushConstantRange pcr{ VK_SHADER_STAGE_COMPUTE_BIT, 0, push_constant_bytes };
            VkPipelineLayoutCreateInfo plci{};
            plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
            plci.setLayoutCount = 1;
            plci.pSetLayouts = &dsl;
            if (push_constant_bytes > 0) {
                plci.pushConstantRangeCount = 1;
                plci.pPushConstantRanges = &pcr;
            }
            VkPipelineLayout pl = VK_NULL_HANDLE;
            if (res == VK_SUCCESS) res = vkCreatePipelineLayout(dev.device, &plci, nullptr, &pl);

            VkComputePipelineCreateInfo cpci{};
            cpci.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
            cpci.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
            cpci.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
            cpci.stage.module = sm;
            cpci.stage.pName = entry_point;
            cpci.layout = pl;
            VkPipeline pipe = VK_NULL_HANDLE;
            if (res == VK_SUCCESS) res = vkCreateComputePipelines(dev.device, VK_NULL_HANDLE, 1, &cpci, nullptr, &pipe);

            VkDescriptorPoolSize dps{ VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, binding_count };
            VkDescriptorPoolCreateInfo dpci{};
            dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
            dpci.maxSets = 1;
            dpci.poolSizeCount = 1;
            dpci.pPoolSizes = &dps;
            VkDescriptorPool dpool = VK_NULL_HANDLE;
            VkDescriptorSet dset = VK_NULL_HANDLE;
            if (res == VK_SUCCESS) res = vkCreateDescriptorPool(dev.device, &dpci, nullptr, &dpool);
            if (res == VK_SUCCESS) {
                VkDescriptorSetAllocateInfo dsai{};
                dsai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
                dsai.descriptorPool = dpool;
                dsai.descriptorSetCount = 1;
                dsai.pSetLayouts = &dsl;
                res = vkAllocateDescriptorSets(dev.device, &dsai, &dset);
            }

            if (res == VK_SUCCESS) {
                std::vector<VkDescriptorBufferInfo> dbis(binding_count);
                std::vector<VkWriteDescriptorSet> writes(binding_count);
                for (uint32_t b = 0; b < binding_count; ++b) {
                    dbis[b] = VkDescriptorBufferInfo{ tensors[b]->buffers[d], 0, tensors[b]->shard_bytes };
                    writes[b].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
                    writes[b].dstSet = dset;
                    writes[b].dstBinding = b;
                    writes[b].descriptorCount = 1;
                    writes[b].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
                    writes[b].pBufferInfo = &dbis[b];
                }
                vkUpdateDescriptorSets(dev.device, binding_count, writes.data(), 0, nullptr);

                std::lock_guard<std::mutex> qlock(*dev.compute_mutex);
                VkCommandBuffer cmd = VK_NULL_HANDLE;
                VkCommandBufferAllocateInfo cbai{};
                cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
                cbai.commandPool = dev.compute_cmd_pool;
                cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
                cbai.commandBufferCount = 1;
                res = vkAllocateCommandBuffers(dev.device, &cbai, &cmd);
                if (res == VK_SUCCESS) {
                    VkCommandBufferBeginInfo bi{};
                    bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
                    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
                    vkBeginCommandBuffer(cmd, &bi);
                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl, 0, 1, &dset, 0, nullptr);
                    if (push_constants && push_constant_bytes > 0) {
                        vkCmdPushConstants(cmd, pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, push_constant_bytes, push_constants);
                    }
                    vkCmdDispatch(cmd, group_x, group_y, group_z);
                    vkEndCommandBuffer(cmd);

                    VkFence fence = VK_NULL_HANDLE;
                    VkFenceCreateInfo fci{};
                    fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
                    vkCreateFence(dev.device, &fci, nullptr, &fence);

                    VkSubmitInfo si{};
                    si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
                    si.commandBufferCount = 1;
                    si.pCommandBuffers = &cmd;
                    res = vkQueueSubmit(dev.compute_queue, 1, &si, fence);
                    if (res == VK_SUCCESS) {
                        res = vkWaitForFences(dev.device, 1, &fence, VK_TRUE, UINT64_MAX);
                    }
                    if (fence != VK_NULL_HANDLE) vkDestroyFence(dev.device, fence, nullptr);
                    vkFreeCommandBuffers(dev.device, dev.compute_cmd_pool, 1, &cmd);
                }
            }

            if (dpool != VK_NULL_HANDLE) vkDestroyDescriptorPool(dev.device, dpool, nullptr);
            if (pipe != VK_NULL_HANDLE) vkDestroyPipeline(dev.device, pipe, nullptr);
            if (pl != VK_NULL_HANDLE) vkDestroyPipelineLayout(dev.device, pl, nullptr);
            if (dsl != VK_NULL_HANDLE) vkDestroyDescriptorSetLayout(dev.device, dsl, nullptr);
            if (sm != VK_NULL_HANDLE) vkDestroyShaderModule(dev.device, sm, nullptr);
            results[d] = res;
        });
    }

    for (auto& t : threads) {
        if (t.joinable()) t.join();
    }

    for (VkResult r : results) {
        if (r != VK_SUCCESS) return VKPOOL_ERR_VULKAN;
    }
    return VKPOOL_OK;
}

vkpool_result_t TensorParallelEngine::all_reduce_f32(
    const ShardedTensor& tensor,
    size_t float_count,
    AllReduceOp op
) {
    if (!transfer_ || float_count == 0 || float_count * sizeof(float) > tensor.shard_bytes) {
        return VKPOOL_ERR_INVALID_ARG;
    }

    const size_t n = tensor.buffers.size();
    const size_t bytes = float_count * sizeof(float);
    std::vector<std::vector<float>> partials(n, std::vector<float>(float_count));

    // Download all partial shards in parallel across PCIe
    std::vector<VkResult> dl_res(n, VK_SUCCESS);
    {
        std::vector<std::thread> workers;
        workers.reserve(n);
        for (size_t i = 0; i < n; ++i) {
            workers.emplace_back([&, i]() {
                dl_res[i] = transfer_->download_from_buffer(
                    tensor.device_indices[i], tensor.buffers[i], 0, partials[i].data(), bytes
                );
            });
        }
        for (auto& w : workers) w.join();
    }
    for (VkResult r : dl_res) {
        if (r != VK_SUCCESS) return VKPOOL_ERR_VULKAN;
    }

    // Fast host-RAM reduction
    std::vector<float> reduced = partials[0];
    for (size_t s = 1; s < n; ++s) {
        const auto& src = partials[s];
        if (op == AllReduceOp::Max) {
            for (size_t k = 0; k < float_count; ++k) {
                reduced[k] = std::max(reduced[k], src[k]);
            }
        } else {
            for (size_t k = 0; k < float_count; ++k) {
                reduced[k] += src[k];
            }
        }
    }
    if (op == AllReduceOp::Mean && n > 1) {
        const float inv = 1.0f / static_cast<float>(n);
        for (size_t k = 0; k < float_count; ++k) {
            reduced[k] *= inv;
        }
    }

    // Broadcast reduced result back to all shards in parallel
    std::vector<VkResult> ul_res(n, VK_SUCCESS);
    {
        std::vector<std::thread> workers;
        workers.reserve(n);
        for (size_t i = 0; i < n; ++i) {
            workers.emplace_back([&, i]() {
                ul_res[i] = transfer_->upload_to_buffer(
                    tensor.device_indices[i], tensor.buffers[i], 0, reduced.data(), bytes
                );
            });
        }
        for (auto& w : workers) w.join();
    }
    for (VkResult r : ul_res) {
        if (r != VK_SUCCESS) return VKPOOL_ERR_VULKAN;
    }

    return VKPOOL_OK;
}

} // namespace vkpool
