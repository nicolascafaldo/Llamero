#include "vkpool/pool_engine.hpp"

#include <algorithm>
#include <cstring>
#include <vector>

namespace vkpool {

namespace {

uint64_t hash_pipeline_key(
    uint32_t device_idx,
    const uint32_t* spirv_code,
    size_t spirv_byte_size,
    const char* entry_point,
    uint32_t buffer_count,
    uint32_t push_constant_bytes
) {
    // 64-bit FNV-1a hash
    uint64_t h = 14695981039346656037ULL;
    auto mix_bytes = [&](const void* ptr, size_t len) {
        const auto* p = static_cast<const uint8_t*>(ptr);
        for (size_t i = 0; i < len; ++i) {
            h ^= static_cast<uint64_t>(p[i]);
            h *= 1099511628211ULL;
        }
    };
    mix_bytes(&device_idx, sizeof(device_idx));
    mix_bytes(&buffer_count, sizeof(buffer_count));
    mix_bytes(&push_constant_bytes, sizeof(push_constant_bytes));
    if (entry_point) mix_bytes(entry_point, std::strlen(entry_point));
    mix_bytes(spirv_code, spirv_byte_size);
    return h;
}

} // namespace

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
    if (res != VK_SUCCESS || init_exec_slots() != VK_SUCCESS) {
        shutdown();
        return VKPOOL_ERR_VULKAN;
    }

    initialized_ = true;
    return VKPOOL_OK;
}

void PoolEngine::shutdown() {
    if (!initialized_ && devices_.device_count() == 0) return;

    destroy_exec_slots();

    {
        std::lock_guard<std::mutex> lock(pipeline_cache_mutex_);
        for (auto& [key, cp] : pipeline_cache_) {
            if (cp.device_idx < devices_.device_count()) {
                VkDevice dev = devices_.device(cp.device_idx).device;
                if (dev != VK_NULL_HANDLE) {
                    if (cp.pipeline != VK_NULL_HANDLE) vkDestroyPipeline(dev, cp.pipeline, nullptr);
                    if (cp.pipe_layout != VK_NULL_HANDLE) vkDestroyPipelineLayout(dev, cp.pipe_layout, nullptr);
                    if (cp.dsl != VK_NULL_HANDLE) vkDestroyDescriptorSetLayout(dev, cp.dsl, nullptr);
                    if (cp.shader_mod != VK_NULL_HANDLE) vkDestroyShaderModule(dev, cp.shader_mod, nullptr);
                }
            }
        }
        pipeline_cache_.clear();
    }

    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        for (auto& [id, vb] : buffers_) {
            for (auto& [sdev, sh] : vb.shadows) {
                if (sdev < devices_.device_count()) {
                    destroy_device_buffer(sdev, sh.buffer, sh.memory);
                }
            }
            vb.shadows.clear();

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

VkResult PoolEngine::init_exec_slots() {
    destroy_exec_slots();
    const uint32_t n = devices_.device_count();
    exec_slots_.resize(n);
    for (uint32_t i = 0; i < n; ++i) {
        auto& dev = devices_.device(i);
        auto& slot = exec_slots_[i];
        slot.mutex = std::make_unique<std::mutex>();

        VkDescriptorPoolSize dps{ VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 64 };
        VkDescriptorPoolCreateInfo dpci{};
        dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
        dpci.maxSets = 4;
        dpci.poolSizeCount = 1;
        dpci.pPoolSizes = &dps;
        VkResult res = vkCreateDescriptorPool(dev.device, &dpci, nullptr, &slot.dpool);
        if (res != VK_SUCCESS) return res;

        VkCommandBufferAllocateInfo cbai{};
        cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
        cbai.commandPool = dev.compute_cmd_pool;
        cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
        cbai.commandBufferCount = 1;
        {
            std::lock_guard<std::mutex> lock(*dev.compute_mutex);
            res = vkAllocateCommandBuffers(dev.device, &cbai, &slot.cmd);
        }
        if (res != VK_SUCCESS) return res;

        VkFenceCreateInfo fci{};
        fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
        res = vkCreateFence(dev.device, &fci, nullptr, &slot.fence);
        if (res != VK_SUCCESS) return res;
    }
    return VK_SUCCESS;
}

void PoolEngine::destroy_exec_slots() {
    for (uint32_t i = 0; i < exec_slots_.size(); ++i) {
        if (i >= devices_.device_count()) break;
        auto& dev = devices_.device(i);
        auto& slot = exec_slots_[i];
        if (dev.device == VK_NULL_HANDLE) continue;
        if (slot.fence != VK_NULL_HANDLE) vkDestroyFence(dev.device, slot.fence, nullptr);
        if (slot.cmd != VK_NULL_HANDLE) {
            vkFreeCommandBuffers(dev.device, dev.compute_cmd_pool, 1, &slot.cmd);
        }
        if (slot.dpool != VK_NULL_HANDLE) vkDestroyDescriptorPool(dev.device, slot.dpool, nullptr);
    }
    exec_slots_.clear();
}

VkBuffer PoolEngine::get_buffer_on_device_locked(VirtualBuffer& vb, uint32_t dev_idx) {
    const uint32_t home_vk = vb.home_device >= 0 ? static_cast<uint32_t>(vb.home_device) : 0u;
    if (dev_idx == home_vk) {
        return vb.vk_buffer;
    }
    auto it = vb.shadows.find(dev_idx);
    if (it != vb.shadows.end()) {
        return it->second.buffer;
    }
    VirtualBuffer::ShadowCopy sh{};
    VkResult res = create_device_buffer(
        dev_idx,
        vb.size_bytes,
        VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
        VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT,
        &sh.buffer,
        &sh.memory
    );
    if (res != VK_SUCCESS) return VK_NULL_HANDLE;
    vb.shadows[dev_idx] = sh;
    return sh.buffer;
}

VkResult PoolEngine::get_or_create_pipeline(
    uint32_t device_idx,
    const uint32_t* spirv_code,
    size_t spirv_byte_size,
    const char* entry_point,
    uint32_t buffer_count,
    uint32_t push_constant_bytes,
    CachedPipeline* out_cached
) {
    const uint64_t key = hash_pipeline_key(
        device_idx, spirv_code, spirv_byte_size, entry_point, buffer_count, push_constant_bytes
    );
    {
        std::lock_guard<std::mutex> lock(pipeline_cache_mutex_);
        auto it = pipeline_cache_.find(key);
        if (it != pipeline_cache_.end()) {
            *out_cached = it->second;
            return VK_SUCCESS;
        }
    }

    auto& dev = devices_.device(device_idx);
    CachedPipeline cp{};
    cp.device_idx = device_idx;

    VkShaderModuleCreateInfo smci{};
    smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    smci.codeSize = spirv_byte_size;
    smci.pCode = spirv_code;

    VkResult res = vkCreateShaderModule(dev.device, &smci, nullptr, &cp.shader_mod);
    if (res != VK_SUCCESS) return res;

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
    res = vkCreateDescriptorSetLayout(dev.device, &dslci, nullptr, &cp.dsl);

    VkPushConstantRange pcr{};
    pcr.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    pcr.offset = 0;
    pcr.size = push_constant_bytes;

    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = 1;
    plci.pSetLayouts = &cp.dsl;
    if (push_constant_bytes > 0) {
        plci.pushConstantRangeCount = 1;
        plci.pPushConstantRanges = &pcr;
    }
    if (res == VK_SUCCESS) {
        res = vkCreatePipelineLayout(dev.device, &plci, nullptr, &cp.pipe_layout);
    }

    VkComputePipelineCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
    cpci.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    cpci.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    cpci.stage.module = cp.shader_mod;
    cpci.stage.pName = entry_point;
    cpci.layout = cp.pipe_layout;
    if (res == VK_SUCCESS) {
        res = vkCreateComputePipelines(dev.device, VK_NULL_HANDLE, 1, &cpci, nullptr, &cp.pipeline);
    }

    if (res != VK_SUCCESS) {
        if (cp.pipeline != VK_NULL_HANDLE) vkDestroyPipeline(dev.device, cp.pipeline, nullptr);
        if (cp.pipe_layout != VK_NULL_HANDLE) vkDestroyPipelineLayout(dev.device, cp.pipe_layout, nullptr);
        if (cp.dsl != VK_NULL_HANDLE) vkDestroyDescriptorSetLayout(dev.device, cp.dsl, nullptr);
        if (cp.shader_mod != VK_NULL_HANDLE) vkDestroyShaderModule(dev.device, cp.shader_mod, nullptr);
        return res;
    }

    {
        std::lock_guard<std::mutex> lock(pipeline_cache_mutex_);
        pipeline_cache_[key] = cp;
    }
    *out_cached = cp;
    return VK_SUCCESS;
}

vkpool_result_t PoolEngine::get_device_info(uint32_t index, vkpool_device_info_t* out_info) const {
    if (!initialized_ || !out_info || index >= devices_.device_count()) {
        return VKPOOL_ERR_INVALID_ARG;
    }
    const auto& d = devices_.device(index);
    std::memset(out_info, 0, sizeof(*out_info));
    out_info->pool_index = d.pool_index;
    std::snprintf(out_info->name, sizeof(out_info->name), "%.255s", d.properties.deviceName);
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
    vb.latest_valid_device = static_cast<int32_t>(vk_dev_idx);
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
        buffers_[vb.id] = std::move(vb);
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
        vb = std::move(it->second);
        buffers_.erase(it);
    }

    for (auto& [sdev, sh] : vb.shadows) {
        if (sdev < devices_.device_count()) {
            destroy_device_buffer(sdev, sh.buffer, sh.memory);
        }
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
    int32_t home_dev = -1;
    VkBuffer vk_buf = VK_NULL_HANDLE;
    void* mapped = nullptr;
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto it = buffers_.find(id);
        if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        if (dst_offset + size_bytes > it->second.size_bytes) return VKPOOL_ERR_INVALID_ARG;
        home_dev = it->second.home_device;
        vk_buf = it->second.vk_buffer;
        mapped = it->second.host_mapped_ptr;
        it->second.latest_valid_device = home_dev >= 0 ? home_dev : 0;
    }

    if (home_dev == -1 && mapped) {
        std::memcpy(static_cast<uint8_t*>(mapped) + dst_offset, src, size_bytes);
        return VKPOOL_OK;
    }

    VkResult res = transfer_.upload_to_buffer(
        static_cast<uint32_t>(home_dev), vk_buf, dst_offset, src, size_bytes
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
    int32_t home_dev = -1;
    uint32_t valid_dev = 0;
    VkBuffer valid_buf = VK_NULL_HANDLE;
    void* mapped = nullptr;
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto it = buffers_.find(id);
        if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        auto& vb = it->second;
        if (src_offset + size_bytes > vb.size_bytes) return VKPOOL_ERR_INVALID_ARG;
        home_dev = vb.home_device;
        mapped = vb.host_mapped_ptr;
        valid_dev = vb.latest_valid_device >= 0
            ? static_cast<uint32_t>(vb.latest_valid_device)
            : (vb.home_device >= 0 ? static_cast<uint32_t>(vb.home_device) : 0u);
        valid_buf = get_buffer_on_device_locked(vb, valid_dev);
    }

    if (home_dev == -1 && mapped && valid_dev == 0) {
        std::memcpy(dst, static_cast<const uint8_t*>(mapped) + src_offset, size_bytes);
        return VKPOOL_OK;
    }

    VkResult res = transfer_.download_from_buffer(valid_dev, valid_buf, src_offset, dst, size_bytes);
    return res == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

vkpool_result_t PoolEngine::copy_buffer(
    vkpool_buffer_id_t src_id,
    size_t src_offset,
    vkpool_buffer_id_t dst_id,
    size_t dst_offset,
    size_t size_bytes
) {
    uint32_t sdev = 0, ddev = 0;
    VkBuffer sbuf = VK_NULL_HANDLE, dbuf = VK_NULL_HANDLE;
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        auto sit = buffers_.find(src_id);
        auto dit = buffers_.find(dst_id);
        if (sit == buffers_.end() || dit == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
        if (src_offset + size_bytes > sit->second.size_bytes ||
            dst_offset + size_bytes > dit->second.size_bytes) {
            return VKPOOL_ERR_INVALID_ARG;
        }
        sdev = sit->second.latest_valid_device >= 0
            ? static_cast<uint32_t>(sit->second.latest_valid_device)
            : (sit->second.home_device >= 0 ? static_cast<uint32_t>(sit->second.home_device) : 0u);
        sbuf = get_buffer_on_device_locked(sit->second, sdev);

        ddev = dit->second.home_device >= 0 ? static_cast<uint32_t>(dit->second.home_device) : 0u;
        dbuf = dit->second.vk_buffer;
        dit->second.latest_valid_device = static_cast<int32_t>(ddev);
    }

    VkResult res = transfer_.copy_cross_device(sdev, sbuf, src_offset, ddev, dbuf, dst_offset, size_bytes);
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

    // 1. Gather operand residency & plan dispatch routing (uses latest_valid_device!)
    std::vector<DispatchOperand> ops(buffer_count);
    std::vector<size_t> op_sizes(buffer_count);
    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        for (uint32_t i = 0; i < buffer_count; ++i) {
            auto it = buffers_.find(buffer_ids[i]);
            if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
            const auto& vb = it->second;
            ops[i].buffer_id = vb.id;
            ops[i].home_device = vb.latest_valid_device >= 0 ? vb.latest_valid_device : vb.home_device;
            ops[i].size_bytes = vb.size_bytes;
            ops[i].hint = vb.hint;
            ops[i].is_written = (buffer_is_written && buffer_is_written[i] != 0);
            ops[i].is_pinned_weight = vb.is_pinned_weight;
            op_sizes[i] = vb.size_bytes;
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

    // 2. Resolve persistent buffers on `target` & stage ONLY operands whose latest_valid_device != target
    struct StageCopy {
        uint32_t src_dev;
        VkBuffer src_buf;
        VkBuffer dst_buf;
        size_t size;
    };
    std::vector<VkBuffer> bound_buffers(buffer_count, VK_NULL_HANDLE);
    std::vector<StageCopy> stage_copies;

    {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        for (uint32_t i = 0; i < buffer_count; ++i) {
            auto it = buffers_.find(buffer_ids[i]);
            if (it == buffers_.end()) return VKPOOL_ERR_NOT_FOUND;
            auto& vb = it->second;
            VkBuffer target_buf = get_buffer_on_device_locked(vb, target);
            if (target_buf == VK_NULL_HANDLE) return VKPOOL_ERR_VULKAN;
            bound_buffers[i] = target_buf;

            const uint32_t cur_dev = vb.latest_valid_device >= 0
                ? static_cast<uint32_t>(vb.latest_valid_device)
                : (vb.home_device >= 0 ? static_cast<uint32_t>(vb.home_device) : 0u);
            const bool is_write_only = ops[i].is_written && !vb.is_pinned_weight;
            if (cur_dev != target && !is_write_only) {
                VkBuffer src_buf = get_buffer_on_device_locked(vb, cur_dev);
                stage_copies.push_back(StageCopy{ cur_dev, src_buf, target_buf, vb.size_bytes });
            }
        }
    }

    for (const auto& sc : stage_copies) {
        VkResult xres = transfer_.copy_cross_device(sc.src_dev, sc.src_buf, 0, target, sc.dst_buf, 0, sc.size);
        if (xres != VK_SUCCESS) return VKPOOL_ERR_VULKAN;
    }

    // 3. Look up (or compile & cache) pipeline on `target` and execute on reusable ExecSlot
    CachedPipeline cp{};
    VkResult res = get_or_create_pipeline(
        target, spirv_code, spirv_byte_size, entry_point, buffer_count, push_constant_bytes, &cp
    );
    if (res != VK_SUCCESS) return VKPOOL_ERR_VULKAN;

    auto& slot = exec_slots_.at(target);
    {
        std::lock_guard<std::mutex> slock(*slot.mutex);
        res = vkResetDescriptorPool(dev.device, slot.dpool, 0);
        VkDescriptorSet dset = VK_NULL_HANDLE;
        if (res == VK_SUCCESS) {
            VkDescriptorSetAllocateInfo dsai{};
            dsai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
            dsai.descriptorPool = slot.dpool;
            dsai.descriptorSetCount = 1;
            dsai.pSetLayouts = &cp.dsl;
            res = vkAllocateDescriptorSets(dev.device, &dsai, &dset);
        }

        if (res == VK_SUCCESS) {
            std::vector<VkDescriptorBufferInfo> dbi(buffer_count);
            std::vector<VkWriteDescriptorSet> writes(buffer_count);
            for (uint32_t i = 0; i < buffer_count; ++i) {
                dbi[i].buffer = bound_buffers[i];
                dbi[i].offset = 0;
                dbi[i].range = op_sizes[i];

                writes[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
                writes[i].dstSet = dset;
                writes[i].dstBinding = i;
                writes[i].descriptorCount = 1;
                writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
                writes[i].pBufferInfo = &dbi[i];
            }
            vkUpdateDescriptorSets(dev.device, buffer_count, writes.data(), 0, nullptr);

            std::lock_guard<std::mutex> qlock(*dev.compute_mutex);
            VkCommandBufferBeginInfo bi{};
            bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
            bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
            vkResetCommandBuffer(slot.cmd, 0);
            vkBeginCommandBuffer(slot.cmd, &bi);
            vkCmdBindPipeline(slot.cmd, VK_PIPELINE_BIND_POINT_COMPUTE, cp.pipeline);
            vkCmdBindDescriptorSets(slot.cmd, VK_PIPELINE_BIND_POINT_COMPUTE, cp.pipe_layout, 0, 1, &dset, 0, nullptr);
            if (push_constants && push_constant_bytes > 0) {
                vkCmdPushConstants(slot.cmd, cp.pipe_layout, VK_SHADER_STAGE_COMPUTE_BIT, 0, push_constant_bytes, push_constants);
            }
            vkCmdDispatch(slot.cmd, group_x, group_y, group_z);
            vkEndCommandBuffer(slot.cmd);

            vkResetFences(dev.device, 1, &slot.fence);
            VkSubmitInfo si{};
            si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
            si.commandBufferCount = 1;
            si.pCommandBuffers = &slot.cmd;
            res = vkQueueSubmit(dev.compute_queue, 1, &si, slot.fence);
            if (res == VK_SUCCESS) {
                res = vkWaitForFences(dev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
            }
        }
    }

    // 4. Lazy write-back: mark written buffers as latest-valid on `target` WITHOUT copying back to home_device!
    if (res == VK_SUCCESS) {
        std::lock_guard<std::mutex> lock(buffers_mutex_);
        for (uint32_t i = 0; i < buffer_count; ++i) {
            if (ops[i].is_written) {
                auto it = buffers_.find(buffer_ids[i]);
                if (it != buffers_.end()) {
                    it->second.latest_valid_device = static_cast<int32_t>(target);
                }
            }
        }
    }

    return res == VK_SUCCESS ? VKPOOL_OK : VKPOOL_ERR_VULKAN;
}

} // namespace vkpool
