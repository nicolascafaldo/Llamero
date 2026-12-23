#include "vkpool/pool_engine.hpp"

#include <algorithm>
#include <cstring>
#include <vector>

namespace vkpool {

PoolEngine::~PoolEngine() {
    shutdown();
}

vkpool_result_t PoolEngine::initialize(const vkpool_config_t& cfg, VkInstance external_instance) {
    shutdown();
    config_ = cfg;

    std::string err;
    VkResult res = devices_.initialize(
        external_instance,
        cfg.simulate_multi_gpu_count,
        cfg.enable_dmabuf_p2p != 0,
        &err
    );
    if (res != VK_SUCCESS || devices_.device_count() == 0) {
        return res == VK_ERROR_INITIALIZATION_FAILED ? VKPOOL_ERR_NO_DEVICES : VKPOOL_ERR_VULKAN;
    }

    std::vector<PlacementPlanner::DeviceBudget> budgets;
    budgets.reserve(devices_.device_count());
    for (uint32_t i = 0; i < devices_.device_count(); ++i) {
        const auto& d = devices_.device(i);
        PlacementPlanner::DeviceBudget b{};
        b.device_index = i;
        b.total_vram_bytes = d.vram_total_bytes;
        b.used_vram_bytes = 0;
        b.max_allocation_bytes = d.max_allocation_bytes;
        budgets.push_back(b);
    }

    planner_ = std::make_unique<PlacementPlanner>(
        std::move(budgets),
        cfg.placement_policy,
        cfg.gpu_watermark,
        cfg.enable_host_overflow != 0,
        cfg.host_overflow_limit_bytes
    );

    res = transfer_.initialize(
        &devices_,
        cfg.staging_chunk_bytes,
        cfg.staging_ring_depth,
        cfg.enable_dmabuf_p2p != 0
    );
    if (res != VK_SUCCESS) {
        shutdown();
        return VKPOOL_ERR_VULKAN;
    }

    initialized_ = true;
    return VKPOOL_OK;
}

void PoolEngine::shutdown() {
    if (!initialized_ && devices_.device_count() == 0) return;

    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        for (auto& [id, vb] : buffers_) {
            const uint32_t dev_idx = vb.home_device >= 0 ? static_cast<uint32_t>(vb.home_device) : 0u;
            if (dev_idx < devices_.device_count()) {
                if (vb.host_mapped_ptr && vb.vk_memory != VK_NULL_HANDLE) {
                    vkUnmapMemory(devices_.device(dev_idx).device, vb.vk_memory);
                }
                destroy_device_buffer(dev_idx, vb.vk_buffer, vb.vk_memory);
            }
        }
        buffers_.clear();
    }

    transfer_.shutdown();
    planner_.reset();
    devices_.shutdown();
    initialized_ = false;
}

VkResult PoolEngine::create_device_buffer(
    uint32_t device_idx,
    size_t size_bytes,
    VkBufferUsageFlags usage,
    VkMemoryPropertyFlags mem_flags,
    VkBuffer* out_buf,
    VkDeviceMemory* out_mem
) {
    auto& dev = devices_.device(device_idx);

    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = std::max<size_t>(size_bytes, 16);
    bci.usage = usage;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

    VkBuffer buf = VK_NULL_HANDLE;
    VkResult res = vkCreateBuffer(dev.device, &bci, nullptr, &buf);
    if (res != VK_SUCCESS) return res;

    VkMemoryRequirements req{};
    vkGetBufferMemoryRequirements(dev.device, buf, &req);

    uint32_t mem_type = DeviceManager::find_memory_type(dev.memory_properties, req.memoryTypeBits, mem_flags, 0);
    if (mem_type == UINT32_MAX) {
        mem_type = DeviceManager::find_memory_type(
            dev.memory_properties, req.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, 0
        );
    }
    if (mem_type == UINT32_MAX) {
        vkDestroyBuffer(dev.device, buf, nullptr);
        return VK_ERROR_OUT_OF_DEVICE_MEMORY;
    }

    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = req.size;
    mai.memoryTypeIndex = mem_type;

    VkDeviceMemory mem = VK_NULL_HANDLE;
    res = vkAllocateMemory(dev.device, &mai, nullptr, &mem);
    if (res != VK_SUCCESS) {
        vkDestroyBuffer(dev.device, buf, nullptr);
        return res;
    }

    res = vkBindBufferMemory(dev.device, buf, mem, 0);
    if (res != VK_SUCCESS) {
        vkFreeMemory(dev.device, mem, nullptr);
        vkDestroyBuffer(dev.device, buf, nullptr);
        return res;
    }

    *out_buf = buf;
    *out_mem = mem;
    return VK_SUCCESS;
}

void PoolEngine::destroy_device_buffer(uint32_t device_idx, VkBuffer buf, VkDeviceMemory mem) {
    auto& dev = devices_.device(device_idx);
    if (dev.device == VK_NULL_HANDLE) return;
    if (buf != VK_NULL_HANDLE) vkDestroyBuffer(dev.device, buf, nullptr);
    if (mem != VK_NULL_HANDLE) vkFreeMemory(dev.device, mem, nullptr);
}

vkpool_result_t PoolEngine::get_device_info(uint32_t index, vkpool_device_info_t* out_info) const {
    if (!initialized_ || !out_info || index >= devices_.device_count()) {
        return VKPOOL_ERR_INVALID_ARG;
    }
    const auto& d = devices_.device(index);
    std::memset(out_info, 0, sizeof(*out_info));
    out_info->pool_index = d.pool_index;
    std::strncpy(out_info->name, d.properties.deviceName, sizeof(out_info->name) - 1);
    out_info->vendor_id = d.properties.vendorID;
    out_info->device_id = d.properties.deviceID;
    out_info->vram_total_bytes = d.vram_total_bytes;
    out_info->vram_used_bytes = planner_ ? planner_->used_vram(index) : 0;
    out_info->max_allocation_bytes = d.max_allocation_bytes;
    out_info->supports_dmabuf_p2p = d.supports_dmabuf_p2p ? 1 : 0;
    out_info->supports_timeline_semaphore = d.supports_timeline_semaphore ? 1 : 0;
    out_info->is_simulated_slice = d.is_simulated_slice ? 1 : 0;
    return VKPOOL_OK;
}

vkpool_result_t PoolEngine::get_telemetry(vkpool_telemetry_t* out_telemetry) const {
    if (!initialized_ || !out_telemetry) return VKPOOL_ERR_INVALID_ARG;
    const auto ts = transfer_.stats();

    std::memset(out_telemetry, 0, sizeof(*out_telemetry));
    out_telemetry->device_count = devices_.device_count();
    out_telemetry->total_vram_bytes = planner_ ? planner_->total_vram() : 0;
    out_telemetry->used_vram_bytes = planner_ ? planner_->total_used_vram() : 0;
    out_telemetry->host_overflow_used_bytes = planner_ ? planner_->host_overflow_used() : 0;
    out_telemetry->total_dispatches = total_dispatches_.load(std::memory_order_relaxed);
    out_telemetry->local_dispatches = local_dispatches_.load(std::memory_order_relaxed);
    out_telemetry->cross_gpu_dispatches = cross_gpu_dispatches_.load(std::memory_order_relaxed);
    out_telemetry->cross_gpu_transfers = ts.cross_gpu_transfers;
    out_telemetry->cross_gpu_bytes_transferred = ts.cross_gpu_bytes;
    out_telemetry->dmabuf_p2p_transfers = ts.dmabuf_p2p_transfers;
    out_telemetry->host_staged_transfers = ts.host_staged_transfers;
    if (ts.total_transfer_ns > 0) {
        const double sec = static_cast<double>(ts.total_transfer_ns) * 1e-9;
        const double gb = static_cast<double>(ts.cross_gpu_bytes) / (1024.0 * 1024.0 * 1024.0);
        out_telemetry->avg_transfer_bandwidth_gbps = gb / sec;
    }
    return VKPOOL_OK;
}

vkpool_result_t PoolEngine::alloc_buffer(size_t size_bytes, vkpool_buffer_hint_t hint, vkpool_buffer_id_t* out_id) {
    if (!initialized_ || !out_id || size_bytes == 0) return VKPOOL_ERR_INVALID_ARG;

    const int32_t target = planner_->plan_and_reserve(size_bytes, hint);
    if (target == -2) {
        return VKPOOL_ERR_OOM;
    }

    const uint32_t vk_dev_idx = target >= 0 ? static_cast<uint32_t>(target) : 0u;
    const VkMemoryPropertyFlags mem_flags = (target >= 0)
        ? VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT
        : (VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);

    const VkBufferUsageFlags usage =
        VK_BUFFER_USAGE_STORAGE_BUFFER_BIT |
        VK_BUFFER_USAGE_TRANSFER_SRC_BIT |
        VK_BUFFER_USAGE_TRANSFER_DST_BIT;

    VirtualBuffer vb{};
    vb.id = next_buffer_id_.fetch_add(1, std::memory_order_relaxed);
    vb.size_bytes = size_bytes;
    vb.hint = hint;
    vb.home_device = target;
    vb.is_pinned_weight = (hint == VKPOOL_HINT_WEIGHT_PINNED) ||
                          (hint == VKPOOL_HINT_AUTO && size_bytes >= 16ULL * 1024ULL * 1024ULL);

    VkResult res = create_device_buffer(vk_dev_idx, size_bytes, usage, mem_flags, &vb.vk_buffer, &vb.vk_memory);
    if (res != VK_SUCCESS) {
        planner_->release(target, size_bytes);
        return VKPOOL_ERR_VULKAN;
    }

    if (target == -1) {
        vkMapMemory(devices_.device(vk_dev_idx).device, vb.vk_memory, 0, size_bytes, 0, &vb.host_mapped_ptr);
    }

    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        buffers_[vb.id] = vb;
    }

    *out_id = vb.id;
    return VKPOOL_OK;
}

vkpool_result_t PoolEngine::free_buffer(vkpool_buffer_id_t id) {
    VirtualBuffer vb{};
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto it = buffers_.find(id);
        if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        vb = it->second;
        buffers_.erase(it);
    }

    const uint32_t vk_dev_idx = vb.home_device >= 0 ? static_cast<uint32_t>(vb.home_device) : 0u;
    if (vb.host_mapped_ptr && vb.vk_memory != VK_NULL_HANDLE) {
        vkUnmapMemory(devices_.device(vk_dev_idx).device, vb.vk_memory);
    }
    destroy_device_buffer(vk_dev_idx, vb.vk_buffer, vb.vk_memory);
    planner_->release(vb.home_device, vb.size_bytes);
    return VKPOOL_OK;
}

int32_t PoolEngine::buffer_home_device(vkpool_buffer_id_t id) const {
    std::lock_guard<std::mutex> lock(buffers_mutex_);
    auto it = buffers_.find(id);
    if (it == buffers_.end()) return -2;
    return it->second.home_device;
}

vkpool_result_t PoolEngine::upload_buffer(
    vkpool_buffer_id_t id,
    const void* src,
    size_t size_bytes,
    size_t dst_offset
) {
    if (!src) return VKPOOL_ERR_INVALID_ARG;
    VirtualBuffer vb{};
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto it = buffers_.find(id);
        if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        vb = it->second;
    }
    if (dst_offset + size_bytes > vb.size_bytes) return VKPOOL_ERR_INVALID_ARG;

    if (vb.home_device == -1 && vb.host_mapped_ptr) {
        std::memcpy(static_cast<uint8_t*>(vb.host_mapped_ptr) + dst_offset, src, size_bytes);
        return VKPOOL_OK;
    }

    VkResult res = transfer_.upload_to_buffer(
        static_cast<uint32_t>(vb.home_device), vb.vk_buffer, dst_offset, src, size_bytes
    );
    return res == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

vkpool_result_t PoolEngine::download_buffer(
    vkpool_buffer_id_t id,
    void* dst,
    size_t size_bytes,
    size_t src_offset
) {
    if (!dst) return VKPOOL_ERR_INVALID_ARG;
    VirtualBuffer vb{};
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto it = buffers_.find(id);
        if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        vb = it->second;
    }
    if (src_offset + size_bytes > vb.size_bytes) return VKPOOL_ERR_INVALID_ARG;

    if (vb.home_device == -1 && vb.host_mapped_ptr) {
        std::memcpy(dst, static_cast<const uint8_t*>(vb.host_mapped_ptr) + src_offset, size_bytes);
        return VKPOOL_OK;
    }

    VkResult res = transfer_.download_from_buffer(
        static_cast<uint32_t>(vb.home_device), vb.vk_buffer, src_offset, dst, size_bytes
    );
    return res == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

vkpool_result_t PoolEngine::copy_buffer(
    vkpool_buffer_id_t src_id,
    size_t src_offset,
    vkpool_buffer_id_t dst_id,
    size_t dst_offset,
    size_t size_bytes
) {
    VirtualBuffer src_vb{}, dst_vb{};
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto sit = buffers_.find(src_id);
        auto dit = buffers_.find(dst_id);
        if (sit == buffers_.end() || dit == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        src_vb = sit->second;
        dst_vb = dit->second;
    }
    if (src_offset + size_bytes > src_vb.size_bytes || dst_offset + size_bytes > dst_vb.size_bytes) {
        return VKPOOL_ERR_INVALID_ARG;
    }

    const uint32_t sdev = src_vb.home_device >= 0 ? static_cast<uint32_t>(src_vb.home_device) : 0u;
    const uint32_t ddev = dst_vb.home_device >= 0 ? static_cast<uint32_t>(dst_vb.home_device) : 0u;

    VkResult res = transfer_.copy_cross_device(
        sdev, src_vb.vk_buffer, src_offset, ddev, dst_vb.vk_buffer, dst_offset, size_bytes
    );
    return res == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

vkpool_result_t PoolEngine::dispatch_spirv(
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
) {
    if (!initialized_ || !spirv_code || spirv_byte_size == 0 || !entry_point ||
        !buffer_ids || buffer_count == 0) {
        return VKPOOL_ERR_INVALID_ARG;
    }

    // 1. Gather operand metadata and plan dispatch routing
    std::vector<VirtualBuffer> vbs(buffer_count);
    std::vector<DispatchOperand> ops(buffer_count);
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        for (uint32_t i = 0; i < buffer_count; ++i) {
            auto it = buffers_.find(buffer_ids[i]);
            if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
            vbs[i] = it->second;
            ops[i].buffer_id = vbs[i].id;
            ops[i].home_device = vbs[i].home_device;
            ops[i].size_bytes = vbs[i].size_bytes;
            ops[i].hint = vbs[i].hint;
            ops[i].is_written = (buffer_is_written && buffer_is_written[i] != 0);
            ops[i].is_pinned_weight = vbs[i].is_pinned_weight;
        }
    }

    const DispatchPlan plan = DispatchRouter::plan_dispatch(devices_.device_count(), ops);
    const uint32_t target = plan.target_device;
    auto& dev = devices_.device(target);

    total_dispatches_.fetch_add(1, std::memory_order_relaxed);
    if (plan.is_purely_local) {
        local_dispatches_.fetch_add(1, std::memory_order_relaxed);
    } else {
        cross_gpu_dispatches_.fetch_add(1, std::memory_order_relaxed);
    }

    // 2. Stage any off-device operands into temporary shadow buffers on `target`
    std::vector<VkBuffer> bound_buffers(buffer_count, VK_NULL_HANDLE);
    std::vector<ShadowBuffer> shadows(buffer_count);

    for (uint32_t i = 0; i < buffer_count; ++i) {
        if (vbs[i].home_device == static_cast<int32_t>(target)) {
            bound_buffers[i] = vbs[i].vk_buffer;
        }
    }

    auto cleanup_shadows = [&]() {
        for (auto& sh : shadows) {
            if (sh.buffer != VK_NULL_HANDLE || sh.memory != VK_NULL_HANDLE) {
                destroy_device_buffer(sh.device_idx, sh.buffer, sh.memory);
            }
        }
    };

    for (uint32_t idx : plan.operands_to_stage_in) {
        ShadowBuffer sh{};
        sh.device_idx = target;
        sh.size_bytes = vbs[idx].size_bytes;
        VkResult res = create_device_buffer(
            target,
            vbs[idx].size_bytes,
            VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
            VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT,
            &sh.buffer,
            &sh.memory
        );
        if (res != VK_SUCCESS) {
            cleanup_shadows();
            return VKPOOL_ERR_VULKAN;
        }
        shadows[idx] = sh;
        bound_buffers[idx] = sh.buffer;

        const uint32_t src_dev = vbs[idx].home_device >= 0 ? static_cast<uint32_t>(vbs[idx].home_device) : 0u;
        res = transfer_.copy_cross_device(
            src_dev, vbs[idx].vk_buffer, 0, target, sh.buffer, 0, vbs[idx].size_bytes
        );
        if (res != VK_SUCCESS) {
            cleanup_shadows();
            return VKPOOL_ERR_VULKAN;
        }
    }

    // 3. Build shader module, descriptor set layout, pipeline, and dispatch on `target`
    VkShaderModuleCreateInfo smci{};
    smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    smci.codeSize = spirv_byte_size;
    smci.pCode = spirv_code;

    VkShaderModule shader_mod = VK_NULL_HANDLE;
    VkResult res = vkCreateShaderModule(dev.device, &smci, nullptr, &shader_mod);
    if (res != VK_SUCCESS) {
        cleanup_shadows();
        return VKPOOL_ERR_VULKAN;
    }

    std::vector<VkDescriptorSetLayoutBinding> bindings(buffer_count);
    for (uint32_t i = 0; i < buffer_count; ++i) {
        bindings[i].binding = i;
        bindings[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        bindings[i].descriptorCount = 1;
        bindings[i].stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    }

    VkDescriptorSetLayoutCreateInfo dslci{};
    dslci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    dslci.bindingCount = buffer_count;
    dslci.pBindings = bindings.data();

    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    res = vkCreateDescriptorSetLayout(dev.device, &dslci, nullptr, &dsl);

    VkPushConstantRange pcr{};
    pcr.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    pcr.offset = 0;
    pcr.size = push_constant_bytes;

    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = 1;
    plci.pSetLayouts = &dsl;
    if (push_constant_bytes > 0) {
        plci.pushConstantRangeCount = 1;
        plci.pPushConstantRanges = &pcr;
    }

    VkPipelineLayout pipe_layout = VK_NULL_HANDLE;
    if (res == VK_SUCCESS) {
        res = vkCreatePipelineLayout(dev.device, &plci, nullptr, &pipe_layout);
    }

    VkComputePipelineCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
    cpci.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    cpci.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    cpci.stage.module = shader_mod;
    cpci.stage.pName = entry_point;
    cpci.layout = pipe_layout;

    VkPipeline pipeline = VK_NULL_HANDLE;
    if (res == VK_SUCCESS) {
        res = vkCreateComputePipelines(dev.device, VK_NULL_HANDLE, 1, &cpci, nullptr, &pipeline);
    }

    VkDescriptorPoolSize dps{};
    dps.type = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
    dps.descriptorCount = buffer_count;

    VkDescriptorPoolCreateInfo dpci{};
    dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
    dpci.maxSets = 1;
    dpci.poolSizeCount = 1;
    dpci.pPoolSizes = &dps;

    VkDescriptorPool dpool = VK_NULL_HANDLE;
    VkDescriptorSet dset = VK_NULL_HANDLE;
    if (res == VK_SUCCESS) {
        res = vkCreateDescriptorPool(dev.device, &dpci, nullptr, &dpool);
    }
    if (res == VK_SUCCESS) {
        VkDescriptorSetAllocateInfo dsai{};
        dsai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
        dsai.descriptorPool = dpool;
        dsai.descriptorSetCount = 1;
        dsai.pSetLayouts = &dsl;
        res = vkAllocateDescriptorSets(dev.device, &dsai, &dset);
    }

    if (res == VK_SUCCESS) {
        std::vector<VkDescriptorBufferInfo> dbi(buffer_count);
        std::vector<VkWriteDescriptorSet> writes(buffer_count);
        for (uint32_t i = 0; i < buffer_count; ++i) {
            dbi[i].buffer = bound_buffers[i];
            dbi[i].offset = 0;
            dbi[i].range = vbs[i].size_bytes;

            writes[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
            writes[i].dstSet = dset;
            writes[i].dstBinding = i;
            writes[i].descriptorCount = 1;
            writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
            writes[i].pBufferInfo = &dbi[i];
        }
        vkUpdateDescriptorSets(dev.device, buffer_count, writes.data(), 0, nullptr);

        VkCommandBuffer cmd = VK_NULL_HANDLE;
        VkFence fence = VK_NULL_HANDLE;
        {
            std::lock_guard<std::mutex> lock(*dev.compute_mutex);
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
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipeline);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_layout, 0, 1, &dset, 0, nullptr);
                if (push_constants && push_constant_bytes > 0) {
                    vkCmdPushConstants(cmd, pipe_layout, VK_SHADER_STAGE_COMPUTE_BIT, 0, push_constant_bytes, push_constants);
                }
                vkCmdDispatch(cmd, group_x, group_y, group_z);
                vkEndCommandBuffer(cmd);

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
    }

    if (dpool != VK_NULL_HANDLE) vkDestroyDescriptorPool(dev.device, dpool, nullptr);
    if (pipeline != VK_NULL_HANDLE) vkDestroyPipeline(dev.device, pipeline, nullptr);
    if (pipe_layout != VK_NULL_HANDLE) vkDestroyPipelineLayout(dev.device, pipe_layout, nullptr);
    if (dsl != VK_NULL_HANDLE) vkDestroyDescriptorSetLayout(dev.device, dsl, nullptr);
    if (shader_mod != VK_NULL_HANDLE) vkDestroyShaderModule(dev.device, shader_mod, nullptr);

    // 4. Sync any modified shadow buffers back to their home GPU
    if (res == VK_SUCCESS) {
        for (uint32_t idx : plan.operands_to_sync_out) {
            const uint32_t dst_dev = vbs[idx].home_device >= 0 ? static_cast<uint32_t>(vbs[idx].home_device) : 0u;
            res = transfer_.copy_cross_device(
                target, shadows[idx].buffer, 0, dst_dev, vbs[idx].vk_buffer, 0, vbs[idx].size_bytes
            );
            if (res != VK_SUCCESS) break;
        }
    }

    cleanup_shadows();
    return res == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

} // namespace vkpool
