#include "vkpool/device_manager.hpp"
#include "vkpool/dispatch_router.hpp"
#include "vkpool/memory_allocator.hpp"
#include "vkpool/transfer_engine.hpp"
#include "vkpool/vkpool.h"

#include <vulkan/vk_layer.h>
#include <vulkan/vulkan.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#if defined(__GNUC__) || defined(__clang__)
#define VKPOOL_LAYER_EXPORT __attribute__((visibility("default")))
#else
#define VKPOOL_LAYER_EXPORT
#endif

namespace {

inline void* dispatch_key(void* handle) {
    return *reinterpret_cast<void**>(handle);
}

uint32_t read_env_u32(const char* name, uint32_t fallback) {
    const char* v = std::getenv(name);
    if (!v || !*v) return fallback;
    char* end = nullptr;
    unsigned long parsed = std::strtoul(v, &end, 10);
    return (end == v) ? fallback : static_cast<uint32_t>(parsed);
}

uint64_t read_env_u64(const char* name, uint64_t fallback) {
    const char* v = std::getenv(name);
    if (!v || !*v) return fallback;
    char* end = nullptr;
    unsigned long long parsed = std::strtoull(v, &end, 10);
    return (end == v) ? fallback : static_cast<uint64_t>(parsed);
}

float read_env_float(const char* name, float fallback) {
    const char* v = std::getenv(name);
    if (!v || !*v) return fallback;
    char* end = nullptr;
    float parsed = std::strtof(v, &end);
    return (end == v) ? fallback : parsed;
}

uint64_t compute_device_local_vram(const VkPhysicalDeviceMemoryProperties& mem_props) {
    uint64_t total = 0;
    for (uint32_t i = 0; i < mem_props.memoryHeapCount; ++i) {
        if (mem_props.memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) {
            total += mem_props.memoryHeaps[i].size;
        }
    }
    if (total == 0) {
        for (uint32_t i = 0; i < mem_props.memoryHeapCount; ++i) {
            total = std::max<uint64_t>(total, mem_props.memoryHeaps[i].size);
        }
    }
    return total;
}

struct InstanceDispatch {
    PFN_vkGetInstanceProcAddr GetInstanceProcAddr = nullptr;
    PFN_vkDestroyInstance DestroyInstance = nullptr;
    PFN_vkEnumeratePhysicalDevices EnumeratePhysicalDevices = nullptr;
    PFN_vkGetPhysicalDeviceProperties GetPhysicalDeviceProperties = nullptr;
    PFN_vkGetPhysicalDeviceProperties2 GetPhysicalDeviceProperties2 = nullptr;
    PFN_vkGetPhysicalDeviceMemoryProperties GetPhysicalDeviceMemoryProperties = nullptr;
    PFN_vkGetPhysicalDeviceMemoryProperties2 GetPhysicalDeviceMemoryProperties2 = nullptr;
    PFN_vkGetPhysicalDeviceQueueFamilyProperties GetPhysicalDeviceQueueFamilyProperties = nullptr;
    PFN_vkCreateDevice CreateDevice = nullptr;
};

struct MemberPhysicalDevice {
    VkPhysicalDevice handle = VK_NULL_HANDLE;
    VkPhysicalDeviceProperties props{};
    VkPhysicalDeviceMemoryProperties mem_props{};
    uint64_t vram_bytes = 0;
    bool is_simulated = false;
};

struct InstanceState {
    VkInstance instance = VK_NULL_HANDLE;
    InstanceDispatch next{};
    bool enumerated = false;
    std::vector<MemberPhysicalDevice> members;
    VkPhysicalDevice virtual_phys = VK_NULL_HANDLE;
};

struct DeviceDispatch {
    PFN_vkGetDeviceProcAddr GetDeviceProcAddr = nullptr;
    PFN_vkDestroyDevice DestroyDevice = nullptr;
    PFN_vkGetDeviceQueue GetDeviceQueue = nullptr;
    PFN_vkAllocateMemory AllocateMemory = nullptr;
    PFN_vkFreeMemory FreeMemory = nullptr;
    PFN_vkMapMemory MapMemory = nullptr;
    PFN_vkUnmapMemory UnmapMemory = nullptr;
    PFN_vkCreateBuffer CreateBuffer = nullptr;
    PFN_vkDestroyBuffer DestroyBuffer = nullptr;
    PFN_vkBindBufferMemory BindBufferMemory = nullptr;
    PFN_vkGetBufferMemoryRequirements GetBufferMemoryRequirements = nullptr;

    PFN_vkCreateShaderModule CreateShaderModule = nullptr;
    PFN_vkDestroyShaderModule DestroyShaderModule = nullptr;
    PFN_vkCreateDescriptorSetLayout CreateDescriptorSetLayout = nullptr;
    PFN_vkDestroyDescriptorSetLayout DestroyDescriptorSetLayout = nullptr;
    PFN_vkCreatePipelineLayout CreatePipelineLayout = nullptr;
    PFN_vkDestroyPipelineLayout DestroyPipelineLayout = nullptr;
    PFN_vkCreateComputePipelines CreateComputePipelines = nullptr;
    PFN_vkDestroyPipeline DestroyPipeline = nullptr;
    PFN_vkCreateDescriptorPool CreateDescriptorPool = nullptr;
    PFN_vkDestroyDescriptorPool DestroyDescriptorPool = nullptr;
    PFN_vkAllocateDescriptorSets AllocateDescriptorSets = nullptr;
    PFN_vkUpdateDescriptorSets UpdateDescriptorSets = nullptr;

    PFN_vkCreateCommandPool CreateCommandPool = nullptr;
    PFN_vkDestroyCommandPool DestroyCommandPool = nullptr;
    PFN_vkAllocateCommandBuffers AllocateCommandBuffers = nullptr;
    PFN_vkFreeCommandBuffers FreeCommandBuffers = nullptr;
    PFN_vkBeginCommandBuffer BeginCommandBuffer = nullptr;
    PFN_vkEndCommandBuffer EndCommandBuffer = nullptr;
    PFN_vkResetCommandBuffer ResetCommandBuffer = nullptr;
    PFN_vkCmdBindPipeline CmdBindPipeline = nullptr;
    PFN_vkCmdBindDescriptorSets CmdBindDescriptorSets = nullptr;
    PFN_vkCmdPushConstants CmdPushConstants = nullptr;
    PFN_vkCmdDispatch CmdDispatch = nullptr;
    PFN_vkCmdCopyBuffer CmdCopyBuffer = nullptr;
    PFN_vkQueueSubmit QueueSubmit = nullptr;
    PFN_vkQueueWaitIdle QueueWaitIdle = nullptr;
    PFN_vkCreateFence CreateFence = nullptr;
    PFN_vkDestroyFence DestroyFence = nullptr;
    PFN_vkWaitForFences WaitForFences = nullptr;
};

struct PooledMemoryRecord {
    uint32_t owner_device = 0; // 0 = primary, 1..N-1 = secondary
    VkDeviceMemory real_memory = VK_NULL_HANDLE;
    VkDeviceSize size = 0;
    uint32_t memory_type_index = 0;
    bool is_device_local = false;
    bool is_host_visible = false;
};

struct PooledBufferRecord {
    VkBufferCreateInfo create_info{};
    uint32_t owner_device = 0;
    VkBuffer real_buffer = VK_NULL_HANDLE; // handle on owner_device
    VkDeviceMemory bound_memory = VK_NULL_HANDLE;
    VkDeviceSize bound_offset = 0;
    bool bound = false;
    bool is_host_visible = false;
};

struct ShaderModuleRecord {
    std::vector<uint32_t> spirv;
};

struct DescriptorSetLayoutRecord {
    std::vector<VkDescriptorSetLayoutBinding> bindings;
};

struct PipelineLayoutRecord {
    std::vector<VkDescriptorSetLayout> set_layouts;
    std::vector<VkPushConstantRange> push_ranges;
};

struct ComputePipelineRecord {
    VkShaderModule shader_module = VK_NULL_HANDLE;
    std::string entry_point;
    VkPipelineLayout layout = VK_NULL_HANDLE;
};

struct DescriptorBindingInfo {
    VkBuffer buffer = VK_NULL_HANDLE;
    VkDeviceSize offset = 0;
    VkDeviceSize range = VK_WHOLE_SIZE;
    VkDescriptorType type = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
};

struct DescriptorSetRecord {
    VkDescriptorSetLayout layout = VK_NULL_HANDLE;
    std::unordered_map<uint32_t, DescriptorBindingInfo> bindings;
};

struct RecordedOp {
    enum class Kind { CopyBuffer, Dispatch } kind = Kind::CopyBuffer;

    // CopyBuffer fields
    VkBuffer src_buffer = VK_NULL_HANDLE;
    VkBuffer dst_buffer = VK_NULL_HANDLE;
    std::vector<VkBufferCopy> regions;

    // Dispatch fields
    VkPipeline pipeline = VK_NULL_HANDLE;
    VkPipelineLayout layout = VK_NULL_HANDLE;
    std::vector<VkDescriptorSet> bound_sets;
    std::vector<uint8_t> push_constants;
    uint32_t group_x = 1;
    uint32_t group_y = 1;
    uint32_t group_z = 1;
};

struct CommandBufferState {
    bool has_cross_gpu_ops = false;
    VkPipeline bound_pipeline = VK_NULL_HANDLE;
    VkPipelineLayout bound_layout = VK_NULL_HANDLE;
    std::vector<VkDescriptorSet> bound_sets;
    std::vector<uint8_t> push_constants;
    std::vector<RecordedOp> ops;
};

struct DeviceState {
    VkDevice primary_device = VK_NULL_HANDLE;
    InstanceState* instance_state = nullptr;
    DeviceDispatch next{};
    VkPhysicalDeviceMemoryProperties primary_mem_props{};
    uint32_t primary_compute_qf = 0;
    VkQueue primary_queue = VK_NULL_HANDLE;
    VkCommandPool primary_helper_pool = VK_NULL_HANDLE;
    uint32_t member_count = 1;

    // Lazily initialized outside vkCreateDevice (avoids Khronos loader_lock deadlock)
    std::unique_ptr<vkpool::DeviceManager> secondary_mgr;
    std::unique_ptr<vkpool::TransferEngine> secondary_transfer;
    bool secondary_init_attempted = false;
    std::unique_ptr<vkpool::PlacementPlanner> planner;

    std::mutex mu;
    std::unordered_map<uint64_t, std::unique_ptr<PooledMemoryRecord>> memories;
    std::unordered_map<uint64_t, PooledBufferRecord> buffers;
    std::unordered_map<uint64_t, ShaderModuleRecord> shaders;
    std::unordered_map<uint64_t, DescriptorSetLayoutRecord> ds_layouts;
    std::unordered_map<uint64_t, PipelineLayoutRecord> pipe_layouts;
    std::unordered_map<uint64_t, ComputePipelineRecord> pipelines;
    std::unordered_map<uint64_t, DescriptorSetRecord> desc_sets;
    std::unordered_map<VkCommandBuffer, CommandBufferState> cmd_buffers;
};

struct DeferredShutdownQueue {
    struct Entry {
        std::unique_ptr<vkpool::TransferEngine> transfer;
        std::unique_ptr<vkpool::DeviceManager> mgr;
    };
    std::mutex mu;
    std::vector<Entry> pending;

    void enqueue(std::unique_ptr<vkpool::TransferEngine> transfer, std::unique_ptr<vkpool::DeviceManager> mgr) {
        if (!mgr && !transfer) return;
        std::lock_guard<std::mutex> lock(mu);
        pending.push_back(Entry{ std::move(transfer), std::move(mgr) });
    }

    void drain() {
        std::vector<Entry> to_close;
        {
            std::lock_guard<std::mutex> lock(mu);
            to_close.swap(pending);
        }
        for (auto& e : to_close) {
            if (e.transfer) e.transfer->shutdown();
            if (e.mgr) e.mgr->shutdown();
        }
    }

    ~DeferredShutdownQueue() {
        // Destructor runs during dlclose while libvulkan holds loader_lock; do not re-enter libvulkan.
        for (auto& e : pending) {
            (void)e.transfer.release();
            (void)e.mgr.release();
        }
        pending.clear();
    }
};

std::mutex g_global_mutex;
std::unordered_map<void*, std::unique_ptr<InstanceState>> g_instances;
std::unordered_map<void*, std::unique_ptr<DeviceState>> g_devices;
DeferredShutdownQueue g_deferred_shutdown;

InstanceState* get_instance_state(void* dispatchable_handle) {
    std::lock_guard<std::mutex> lock(g_global_mutex);
    auto it = g_instances.find(dispatch_key(dispatchable_handle));
    return it == g_instances.end() ? nullptr : it->second.get();
}

DeviceState* get_device_state(void* dispatchable_device_handle) {
    std::lock_guard<std::mutex> lock(g_global_mutex);
    auto it = g_devices.find(dispatch_key(dispatchable_device_handle));
    return it == g_devices.end() ? nullptr : it->second.get();
}

void ensure_enumerated(InstanceState* inst) {
    if (!inst || inst->enumerated) return;

    uint32_t count = 0;
    if (inst->next.EnumeratePhysicalDevices(inst->instance, &count, nullptr) != VK_SUCCESS || count == 0) {
        return;
    }
    std::vector<VkPhysicalDevice> phys(count);
    if (inst->next.EnumeratePhysicalDevices(inst->instance, &count, phys.data()) != VK_SUCCESS) {
        return;
    }

    const bool include_all = (std::getenv("VKPOOL_INCLUDE_ALL_DEVICES") != nullptr);
    std::vector<VkPhysicalDevice> selected;
    for (VkPhysicalDevice pd : phys) {
        VkPhysicalDeviceProperties props{};
        inst->next.GetPhysicalDeviceProperties(pd, &props);
        if (props.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU || include_all) {
            selected.push_back(pd);
        }
    }
    if (selected.empty()) selected = phys;

    const uint32_t sim_count = read_env_u32("VKPOOL_SIMULATE_MULTI_GPU", 0);
    bool is_sim = false;
    if (selected.size() == 1 && sim_count > 1) {
        VkPhysicalDevice base = selected[0];
        selected.assign(sim_count, base);
        is_sim = true;
    }

    const uint64_t override_vram_mb = read_env_u64("VKPOOL_VRAM_BUDGET_MB", 0);

    inst->members.clear();
    for (VkPhysicalDevice pd : selected) {
        MemberPhysicalDevice m{};
        m.handle = pd;
        m.is_simulated = is_sim;
        inst->next.GetPhysicalDeviceProperties(pd, &m.props);
        inst->next.GetPhysicalDeviceMemoryProperties(pd, &m.mem_props);
        uint64_t raw = compute_device_local_vram(m.mem_props);
        m.vram_bytes = (override_vram_mb > 0) ? (override_vram_mb * 1024ULL * 1024ULL) : raw;
        inst->members.push_back(m);
    }

    inst->virtual_phys = inst->members.empty() ? VK_NULL_HANDLE : inst->members[0].handle;
    inst->enumerated = true;
}

uint64_t sum_member_vram(const InstanceState* inst) {
    uint64_t total = 0;
    for (const auto& m : inst->members) total += m.vram_bytes;
    return total;
}

void patch_physical_device_properties(const InstanceState* inst, VkPhysicalDeviceProperties* props) {
    if (!inst || !props || inst->members.size() <= 1) return;
    char unified_name[VK_MAX_PHYSICAL_DEVICE_NAME_SIZE];
    std::snprintf(
        unified_name,
        sizeof(unified_name),
        "vkpool Unified GPU (%ux %.200s)",
        static_cast<unsigned>(inst->members.size()),
        inst->members[0].props.deviceName
    );
    std::strncpy(props->deviceName, unified_name, VK_MAX_PHYSICAL_DEVICE_NAME_SIZE - 1);
    props->deviceName[VK_MAX_PHYSICAL_DEVICE_NAME_SIZE - 1] = '\0';

    for (const auto& m : inst->members) {
        if (m.props.limits.maxStorageBufferRange > 0) {
            props->limits.maxStorageBufferRange = std::min(
                props->limits.maxStorageBufferRange,
                m.props.limits.maxStorageBufferRange
            );
        }
    }
}

void patch_memory_properties(const InstanceState* inst, VkPhysicalDeviceMemoryProperties* mem_props) {
    if (!inst || !mem_props || inst->members.size() <= 1) return;
    const uint64_t combined_vram = sum_member_vram(inst);

    bool patched = false;
    for (uint32_t i = 0; i < mem_props->memoryHeapCount; ++i) {
        if (mem_props->memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) {
            mem_props->memoryHeaps[i].size = combined_vram;
            patched = true;
            break;
        }
    }
    if (!patched && mem_props->memoryHeapCount > 0) {
        mem_props->memoryHeaps[0].size = combined_vram;
    }
}

bool ensure_secondary_mgr(DeviceState* dstate) {
    if (!dstate || dstate->member_count <= 1) return false;
    std::lock_guard<std::mutex> lock(dstate->mu);
    if (dstate->secondary_mgr) return true;
    if (dstate->secondary_init_attempted) return false;
    dstate->secondary_init_attempted = true;

    const char* prev_layers = std::getenv("VK_INSTANCE_LAYERS");
    std::string saved_layers = prev_layers ? prev_layers : "";
    const char* prev_disable = std::getenv("VKPOOL_DISABLE");
    std::string saved_disable = prev_disable ? prev_disable : "";

    unsetenv("VK_INSTANCE_LAYERS");
    setenv("VKPOOL_DISABLE", "1", 1);

    auto mgr = std::make_unique<vkpool::DeviceManager>();
    const uint32_t sim_count = read_env_u32("VKPOOL_SIMULATE_MULTI_GPU", 0);
    const bool enable_p2p = read_env_u32("VKPOOL_DMABUF_P2P", 1) != 0;
    if (mgr->initialize(VK_NULL_HANDLE, sim_count, enable_p2p, nullptr) == VK_SUCCESS &&
        mgr->device_count() > 1) {
        auto xfer = std::make_unique<vkpool::TransferEngine>();
        const size_t chunk = static_cast<size_t>(read_env_u32("VKPOOL_STAGING_MB", 32)) * 1024ULL * 1024ULL;
        const uint32_t depth = read_env_u32("VKPOOL_RING_DEPTH", 4);
        if (xfer->initialize(mgr.get(), chunk, depth, enable_p2p) == VK_SUCCESS) {
            dstate->secondary_mgr = std::move(mgr);
            dstate->secondary_transfer = std::move(xfer);
        } else {
            mgr->shutdown();
        }
    }

    if (prev_layers) setenv("VK_INSTANCE_LAYERS", saved_layers.c_str(), 1);
    if (prev_disable) {
        setenv("VKPOOL_DISABLE", saved_disable.c_str(), 1);
    } else {
        unsetenv("VKPOOL_DISABLE");
    }
    return dstate->secondary_mgr != nullptr;
}

// ---------------------------------------------------------------------------
// Primary (GPU 0) & Cross-GPU Transfer Helpers for Command-Buffer Replay
// ---------------------------------------------------------------------------

VkResult ensure_primary_helper_pool(DeviceState* dstate) {
    if (dstate->primary_helper_pool != VK_NULL_HANDLE) return VK_SUCCESS;
    VkCommandPoolCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
    cpci.flags = VK_COMMAND_POOL_CREATE_TRANSIENT_BIT | VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    cpci.queueFamilyIndex = dstate->primary_compute_qf;
    return dstate->next.CreateCommandPool(dstate->primary_device, &cpci, nullptr, &dstate->primary_helper_pool);
}

VkResult primary_submit_one_shot(
    DeviceState* dstate,
    VkQueue queue,
    const std::function<void(VkCommandBuffer)>& record_fn
) {
    VkResult res = ensure_primary_helper_pool(dstate);
    if (res != VK_SUCCESS) return res;

    VkCommandBufferAllocateInfo cbai{};
    cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
    cbai.commandPool = dstate->primary_helper_pool;
    cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    cbai.commandBufferCount = 1;

    VkCommandBuffer cmd = VK_NULL_HANDLE;
    res = dstate->next.AllocateCommandBuffers(dstate->primary_device, &cbai, &cmd);
    if (res != VK_SUCCESS) return res;

    VkCommandBufferBeginInfo bi{};
    bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    dstate->next.BeginCommandBuffer(cmd, &bi);
    record_fn(cmd);
    dstate->next.EndCommandBuffer(cmd);

    VkFence fence = VK_NULL_HANDLE;
    VkFenceCreateInfo fci{};
    fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
    dstate->next.CreateFence(dstate->primary_device, &fci, nullptr, &fence);

    VkSubmitInfo si{};
    si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
    si.commandBufferCount = 1;
    si.pCommandBuffers = &cmd;
    res = dstate->next.QueueSubmit(queue, 1, &si, fence);
    if (res == VK_SUCCESS) {
        res = dstate->next.WaitForFences(dstate->primary_device, 1, &fence, VK_TRUE, UINT64_MAX);
    }
    if (fence != VK_NULL_HANDLE) dstate->next.DestroyFence(dstate->primary_device, fence, nullptr);
    dstate->next.FreeCommandBuffers(dstate->primary_device, dstate->primary_helper_pool, 1, &cmd);
    return res;
}

VkResult read_buffer_to_host(
    DeviceState* dstate,
    VkQueue primary_queue,
    const PooledBufferRecord& rec,
    VkDeviceSize offset,
    VkDeviceSize size,
    void* dst_host
) {
    if (size == 0) return VK_SUCCESS;
    if (rec.owner_device > 0) {
        return dstate->secondary_transfer->download_from_buffer(
            rec.owner_device, rec.real_buffer, static_cast<size_t>(offset), dst_host, static_cast<size_t>(size)
        );
    }

    // GPU 0: if host-visible, map directly; otherwise stage via temporary host-coherent buffer
    if (rec.is_host_visible && rec.bound_memory != VK_NULL_HANDLE) {
        void* mapped = nullptr;
        VkResult res = dstate->next.MapMemory(
            dstate->primary_device, rec.bound_memory, rec.bound_offset + offset, size, 0, &mapped
        );
        if (res == VK_SUCCESS) {
            std::memcpy(dst_host, mapped, static_cast<size_t>(size));
            dstate->next.UnmapMemory(dstate->primary_device, rec.bound_memory);
            return VK_SUCCESS;
        }
    }

    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = size;
    bci.usage = VK_BUFFER_USAGE_TRANSFER_DST_BIT;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

    VkBuffer stage_buf = VK_NULL_HANDLE;
    VkDeviceMemory stage_mem = VK_NULL_HANDLE;
    VkResult res = dstate->next.CreateBuffer(dstate->primary_device, &bci, nullptr, &stage_buf);
    if (res != VK_SUCCESS) return res;

    VkMemoryRequirements req{};
    dstate->next.GetBufferMemoryRequirements(dstate->primary_device, stage_buf, &req);
    uint32_t mtype = vkpool::DeviceManager::find_memory_type(
        dstate->primary_mem_props,
        req.memoryTypeBits,
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
        0
    );
    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = req.size;
    mai.memoryTypeIndex = mtype;
    res = dstate->next.AllocateMemory(dstate->primary_device, &mai, nullptr, &stage_mem);
    if (res == VK_SUCCESS) {
        res = dstate->next.BindBufferMemory(dstate->primary_device, stage_buf, stage_mem, 0);
    }
    if (res == VK_SUCCESS) {
        res = primary_submit_one_shot(dstate, primary_queue, [&](VkCommandBuffer cmd) {
            VkBufferCopy region{ offset, 0, size };
            dstate->next.CmdCopyBuffer(cmd, rec.real_buffer, stage_buf, 1, &region);
        });
    }
    if (res == VK_SUCCESS) {
        void* mapped = nullptr;
        res = dstate->next.MapMemory(dstate->primary_device, stage_mem, 0, size, 0, &mapped);
        if (res == VK_SUCCESS) {
            std::memcpy(dst_host, mapped, static_cast<size_t>(size));
            dstate->next.UnmapMemory(dstate->primary_device, stage_mem);
        }
    }
    if (stage_buf != VK_NULL_HANDLE) dstate->next.DestroyBuffer(dstate->primary_device, stage_buf, nullptr);
    if (stage_mem != VK_NULL_HANDLE) dstate->next.FreeMemory(dstate->primary_device, stage_mem, nullptr);
    return res;
}

VkResult write_host_to_buffer(
    DeviceState* dstate,
    VkQueue primary_queue,
    const PooledBufferRecord& rec,
    VkDeviceSize offset,
    VkDeviceSize size,
    const void* src_host
) {
    if (size == 0) return VK_SUCCESS;
    if (rec.owner_device > 0) {
        return dstate->secondary_transfer->upload_to_buffer(
            rec.owner_device, rec.real_buffer, static_cast<size_t>(offset), src_host, static_cast<size_t>(size)
        );
    }

    if (rec.is_host_visible && rec.bound_memory != VK_NULL_HANDLE) {
        void* mapped = nullptr;
        VkResult res = dstate->next.MapMemory(
            dstate->primary_device, rec.bound_memory, rec.bound_offset + offset, size, 0, &mapped
        );
        if (res == VK_SUCCESS) {
            std::memcpy(mapped, src_host, static_cast<size_t>(size));
            dstate->next.UnmapMemory(dstate->primary_device, rec.bound_memory);
            return VK_SUCCESS;
        }
    }

    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = size;
    bci.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

    VkBuffer stage_buf = VK_NULL_HANDLE;
    VkDeviceMemory stage_mem = VK_NULL_HANDLE;
    VkResult res = dstate->next.CreateBuffer(dstate->primary_device, &bci, nullptr, &stage_buf);
    if (res != VK_SUCCESS) return res;

    VkMemoryRequirements req{};
    dstate->next.GetBufferMemoryRequirements(dstate->primary_device, stage_buf, &req);
    uint32_t mtype = vkpool::DeviceManager::find_memory_type(
        dstate->primary_mem_props,
        req.memoryTypeBits,
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
        0
    );
    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = req.size;
    mai.memoryTypeIndex = mtype;
    res = dstate->next.AllocateMemory(dstate->primary_device, &mai, nullptr, &stage_mem);
    if (res == VK_SUCCESS) {
        res = dstate->next.BindBufferMemory(dstate->primary_device, stage_buf, stage_mem, 0);
    }
    if (res == VK_SUCCESS) {
        void* mapped = nullptr;
        res = dstate->next.MapMemory(dstate->primary_device, stage_mem, 0, size, 0, &mapped);
        if (res == VK_SUCCESS) {
            std::memcpy(mapped, src_host, static_cast<size_t>(size));
            dstate->next.UnmapMemory(dstate->primary_device, stage_mem);
        }
    }
    if (res == VK_SUCCESS) {
        res = primary_submit_one_shot(dstate, primary_queue, [&](VkCommandBuffer cmd) {
            VkBufferCopy region{ 0, offset, size };
            dstate->next.CmdCopyBuffer(cmd, stage_buf, rec.real_buffer, 1, &region);
        });
    }
    if (stage_buf != VK_NULL_HANDLE) dstate->next.DestroyBuffer(dstate->primary_device, stage_buf, nullptr);
    if (stage_mem != VK_NULL_HANDLE) dstate->next.FreeMemory(dstate->primary_device, stage_mem, nullptr);
    return res;
}

VkResult replay_copy_op(DeviceState* dstate, VkQueue primary_queue, const RecordedOp& op) {
    PooledBufferRecord src_rec{}, dst_rec{};
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto sit = dstate->buffers.find(reinterpret_cast<uint64_t>(op.src_buffer));
        auto dit = dstate->buffers.find(reinterpret_cast<uint64_t>(op.dst_buffer));
        if (sit == dstate->buffers.end() || dit == dstate->buffers.end()) return VK_ERROR_UNKNOWN;
        src_rec = sit->second;
        dst_rec = dit->second;
    }

    if (src_rec.owner_device == 0 && dst_rec.owner_device == 0) {
        return primary_submit_one_shot(dstate, primary_queue, [&](VkCommandBuffer cmd) {
            dstate->next.CmdCopyBuffer(
                cmd, src_rec.real_buffer, dst_rec.real_buffer,
                static_cast<uint32_t>(op.regions.size()), op.regions.data()
            );
        });
    }

    if (src_rec.owner_device > 0 && dst_rec.owner_device > 0) {
        for (const auto& r : op.regions) {
            VkResult res = dstate->secondary_transfer->copy_cross_device(
                src_rec.owner_device, src_rec.real_buffer, static_cast<size_t>(r.srcOffset),
                dst_rec.owner_device, dst_rec.real_buffer, static_cast<size_t>(r.dstOffset),
                static_cast<size_t>(r.size)
            );
            if (res != VK_SUCCESS) return res;
        }
        return VK_SUCCESS;
    }

    // Cross-boundary copy between GPU 0 (primary_device) and GPU k >= 1 (secondary_mgr)
    for (const auto& r : op.regions) {
        std::vector<uint8_t> bounce(static_cast<size_t>(r.size));
        VkResult res = read_buffer_to_host(dstate, primary_queue, src_rec, r.srcOffset, r.size, bounce.data());
        if (res != VK_SUCCESS) return res;
        res = write_host_to_buffer(dstate, primary_queue, dst_rec, r.dstOffset, r.size, bounce.data());
        if (res != VK_SUCCESS) return res;
    }
    return VK_SUCCESS;
}

VkResult replay_dispatch_op(DeviceState* dstate, VkQueue primary_queue, const RecordedOp& op) {
    ComputePipelineRecord pipe_rec{};
    ShaderModuleRecord shader_rec{};
    PipelineLayoutRecord pl_rec{};
    std::vector<DescriptorSetRecord> sets;

    struct BoundOperand {
        uint32_t set_idx = 0;
        uint32_t binding = 0;
        DescriptorBindingInfo info{};
        PooledBufferRecord buf_rec{};
        VkDeviceSize effective_size = 0;
    };
    std::vector<BoundOperand> bound_ops;

    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto pit = dstate->pipelines.find(reinterpret_cast<uint64_t>(op.pipeline));
        if (pit == dstate->pipelines.end()) return VK_ERROR_UNKNOWN;
        pipe_rec = pit->second;

        auto sit = dstate->shaders.find(reinterpret_cast<uint64_t>(pipe_rec.shader_module));
        if (sit == dstate->shaders.end()) return VK_ERROR_UNKNOWN;
        shader_rec = sit->second;

        auto plit = dstate->pipe_layouts.find(reinterpret_cast<uint64_t>(pipe_rec.layout));
        if (plit == dstate->pipe_layouts.end()) return VK_ERROR_UNKNOWN;
        pl_rec = plit->second;

        for (uint32_t s = 0; s < op.bound_sets.size(); ++s) {
            auto dsit = dstate->desc_sets.find(reinterpret_cast<uint64_t>(op.bound_sets[s]));
            if (dsit == dstate->desc_sets.end()) continue;
            for (const auto& [binding_idx, binfo] : dsit->second.bindings) {
                auto bit = dstate->buffers.find(reinterpret_cast<uint64_t>(binfo.buffer));
                if (bit == dstate->buffers.end()) continue;
                BoundOperand bo{};
                bo.set_idx = s;
                bo.binding = binding_idx;
                bo.info = binfo;
                bo.buf_rec = bit->second;
                bo.effective_size = (binfo.range == VK_WHOLE_SIZE)
                    ? (bo.buf_rec.create_info.size - binfo.offset)
                    : binfo.range;
                bound_ops.push_back(bo);
            }
        }
    }

    // Use DispatchRouter to select optimal GPU (pins large weights in place!)
    std::vector<vkpool::DispatchOperand> router_ops;
    router_ops.reserve(bound_ops.size());
    for (size_t i = 0; i < bound_ops.size(); ++i) {
        vkpool::DispatchOperand dop{};
        dop.buffer_id = i + 1;
        dop.home_device = static_cast<int32_t>(bound_ops[i].buf_rec.owner_device);
        dop.size_bytes = static_cast<size_t>(bound_ops[i].effective_size);
        dop.is_pinned_weight = (bound_ops[i].effective_size >= 4ULL * 1024ULL * 1024ULL);
        dop.hint = dop.is_pinned_weight ? VKPOOL_HINT_WEIGHT_PINNED : VKPOOL_HINT_ACTIVATION;
        // Conservatively sync back non-weight buffers if staged across GPUs
        dop.is_written = !dop.is_pinned_weight;
        router_ops.push_back(dop);
    }

    const auto plan = vkpool::DispatchRouter::plan_dispatch(dstate->member_count, router_ops);
    const uint32_t target = plan.target_device;

    // Fast path: all operands live on GPU 0 (primary_device)
    if (target == 0 && plan.is_purely_local) {
        return primary_submit_one_shot(dstate, primary_queue, [&](VkCommandBuffer cmd) {
            dstate->next.CmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, op.pipeline);
            if (!op.bound_sets.empty()) {
                dstate->next.CmdBindDescriptorSets(
                    cmd, VK_PIPELINE_BIND_POINT_COMPUTE, op.layout,
                    0, static_cast<uint32_t>(op.bound_sets.size()), op.bound_sets.data(),
                    0, nullptr
                );
            }
            if (!op.push_constants.empty()) {
                dstate->next.CmdPushConstants(
                    cmd, op.layout, VK_SHADER_STAGE_COMPUTE_BIT,
                    0, static_cast<uint32_t>(op.push_constants.size()), op.push_constants.data()
                );
            }
            dstate->next.CmdDispatch(cmd, op.group_x, op.group_y, op.group_z);
        });
    }

    // Target is secondary GPU (target >= 1) OR cross-GPU staging is required
    if (target == 0 && !plan.is_purely_local) {
        // Fallback: run on GPU 1 if secondary_mgr is available and any operand is on GPU 1
        // Otherwise stage onto GPU 0 (handled uniformly below via secondary_mgr when target > 0)
    }

    const uint32_t exec_dev = (target > 0) ? target : 1u;
    if (!ensure_secondary_mgr(dstate)) return VK_ERROR_INITIALIZATION_FAILED;
    auto& dev = dstate->secondary_mgr->device(exec_dev);

    // Stage any off-device operands onto `exec_dev`
    struct Shadow {
        VkBuffer buf = VK_NULL_HANDLE;
        VkDeviceMemory mem = VK_NULL_HANDLE;
    };
    std::vector<Shadow> shadows(bound_ops.size());
    std::vector<VkBuffer> target_bufs(bound_ops.size(), VK_NULL_HANDLE);
    std::vector<VkDeviceSize> target_offsets(bound_ops.size(), 0);

    auto cleanup_shadows = [&]() {
        for (auto& sh : shadows) {
            if (sh.buf != VK_NULL_HANDLE) vkDestroyBuffer(dev.device, sh.buf, nullptr);
            if (sh.mem != VK_NULL_HANDLE) vkFreeMemory(dev.device, sh.mem, nullptr);
        }
    };

    for (size_t i = 0; i < bound_ops.size(); ++i) {
        const auto& bo = bound_ops[i];
        if (bo.buf_rec.owner_device == exec_dev) {
            target_bufs[i] = bo.buf_rec.real_buffer;
            target_offsets[i] = bo.info.offset;
            continue;
        }

        VkBufferCreateInfo bci{};
        bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
        bci.size = std::max<VkDeviceSize>(bo.effective_size, 16);
        bci.usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
        bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

        if (vkCreateBuffer(dev.device, &bci, nullptr, &shadows[i].buf) != VK_SUCCESS) {
            cleanup_shadows();
            return VK_ERROR_OUT_OF_DEVICE_MEMORY;
        }
        VkMemoryRequirements req{};
        vkGetBufferMemoryRequirements(dev.device, shadows[i].buf, &req);
        uint32_t mtype = vkpool::DeviceManager::find_memory_type(
            dev.memory_properties, req.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0
        );
        if (mtype == UINT32_MAX) {
            mtype = vkpool::DeviceManager::find_memory_type(
                dev.memory_properties, req.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, 0
            );
        }
        VkMemoryAllocateInfo mai{};
        mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
        mai.allocationSize = req.size;
        mai.memoryTypeIndex = mtype;
        if (vkAllocateMemory(dev.device, &mai, nullptr, &shadows[i].mem) != VK_SUCCESS ||
            vkBindBufferMemory(dev.device, shadows[i].buf, shadows[i].mem, 0) != VK_SUCCESS) {
            cleanup_shadows();
            return VK_ERROR_OUT_OF_DEVICE_MEMORY;
        }

        // Copy data from home device -> shadow on exec_dev
        if (bo.buf_rec.owner_device > 0) {
            VkResult r = dstate->secondary_transfer->copy_cross_device(
                bo.buf_rec.owner_device, bo.buf_rec.real_buffer, static_cast<size_t>(bo.info.offset),
                exec_dev, shadows[i].buf, 0, static_cast<size_t>(bo.effective_size)
            );
            if (r != VK_SUCCESS) {
                cleanup_shadows();
                return r;
            }
        } else {
            std::vector<uint8_t> bounce(static_cast<size_t>(bo.effective_size));
            VkResult r = read_buffer_to_host(dstate, primary_queue, bo.buf_rec, bo.info.offset, bo.effective_size, bounce.data());
            if (r == VK_SUCCESS) {
                r = dstate->secondary_transfer->upload_to_buffer(
                    exec_dev, shadows[i].buf, 0, bounce.data(), bounce.size()
                );
            }
            if (r != VK_SUCCESS) {
                cleanup_shadows();
                return r;
            }
        }

        target_bufs[i] = shadows[i].buf;
        target_offsets[i] = 0;
    }

    // Mirror shader, descriptor set layout, pipeline layout, and compute pipeline on exec_dev
    VkShaderModuleCreateInfo smci{};
    smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    smci.codeSize = shader_rec.spirv.size() * sizeof(uint32_t);
    smci.pCode = shader_rec.spirv.data();

    VkShaderModule sm = VK_NULL_HANDLE;
    VkResult res = vkCreateShaderModule(dev.device, &smci, nullptr, &sm);

    std::vector<VkDescriptorSetLayoutBinding> bindings;
    bindings.reserve(bound_ops.size());
    for (const auto& bo : bound_ops) {
        VkDescriptorSetLayoutBinding b{};
        b.binding = bo.binding;
        b.descriptorType = bo.info.type;
        b.descriptorCount = 1;
        b.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
        bindings.push_back(b);
    }

    VkDescriptorSetLayoutCreateInfo dslci{};
    dslci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    dslci.bindingCount = static_cast<uint32_t>(bindings.size());
    dslci.pBindings = bindings.data();

    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    if (res == VK_SUCCESS) res = vkCreateDescriptorSetLayout(dev.device, &dslci, nullptr, &dsl);

    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = 1;
    plci.pSetLayouts = &dsl;
    plci.pushConstantRangeCount = static_cast<uint32_t>(pl_rec.push_ranges.size());
    plci.pPushConstantRanges = pl_rec.push_ranges.empty() ? nullptr : pl_rec.push_ranges.data();

    VkPipelineLayout pl = VK_NULL_HANDLE;
    if (res == VK_SUCCESS) res = vkCreatePipelineLayout(dev.device, &plci, nullptr, &pl);

    VkComputePipelineCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
    cpci.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    cpci.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    cpci.stage.module = sm;
    cpci.stage.pName = pipe_rec.entry_point.c_str();
    cpci.layout = pl;

    VkPipeline pipe = VK_NULL_HANDLE;
    if (res == VK_SUCCESS) res = vkCreateComputePipelines(dev.device, VK_NULL_HANDLE, 1, &cpci, nullptr, &pipe);

    VkDescriptorPoolSize dps{ VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, std::max<uint32_t>(1u, static_cast<uint32_t>(bound_ops.size())) };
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
        std::vector<VkDescriptorBufferInfo> dbis(bound_ops.size());
        std::vector<VkWriteDescriptorSet> writes(bound_ops.size());
        for (size_t i = 0; i < bound_ops.size(); ++i) {
            dbis[i].buffer = target_bufs[i];
            dbis[i].offset = target_offsets[i];
            dbis[i].range = bound_ops[i].effective_size;

            writes[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
            writes[i].dstSet = dset;
            writes[i].dstBinding = bound_ops[i].binding;
            writes[i].descriptorCount = 1;
            writes[i].descriptorType = bound_ops[i].info.type;
            writes[i].pBufferInfo = &dbis[i];
        }
        vkUpdateDescriptorSets(dev.device, static_cast<uint32_t>(writes.size()), writes.data(), 0, nullptr);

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
            if (!op.push_constants.empty()) {
                vkCmdPushConstants(
                    cmd, pl, VK_SHADER_STAGE_COMPUTE_BIT,
                    0, static_cast<uint32_t>(op.push_constants.size()), op.push_constants.data()
                );
            }
            vkCmdDispatch(cmd, op.group_x, op.group_y, op.group_z);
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

    // Sync any modified staged buffers back to their home GPU
    if (res == VK_SUCCESS) {
        for (size_t i = 0; i < bound_ops.size(); ++i) {
            if (shadows[i].buf == VK_NULL_HANDLE) continue;
            if (router_ops[i].is_pinned_weight) continue;
            const auto& bo = bound_ops[i];
            if (bo.buf_rec.owner_device > 0) {
                res = dstate->secondary_transfer->copy_cross_device(
                    exec_dev, shadows[i].buf, 0,
                    bo.buf_rec.owner_device, bo.buf_rec.real_buffer, static_cast<size_t>(bo.info.offset),
                    static_cast<size_t>(bo.effective_size)
                );
            } else {
                std::vector<uint8_t> bounce(static_cast<size_t>(bo.effective_size));
                res = dstate->secondary_transfer->download_from_buffer(
                    exec_dev, shadows[i].buf, 0, bounce.data(), bounce.size()
                );
                if (res == VK_SUCCESS) {
                    res = write_host_to_buffer(
                        dstate, primary_queue, bo.buf_rec, bo.info.offset, bo.effective_size, bounce.data()
                    );
                }
            }
            if (res != VK_SUCCESS) break;
        }
    }

    cleanup_shadows();
    return res;
}

// ---------------------------------------------------------------------------
// Intercepted Instance Functions
// ---------------------------------------------------------------------------

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreateInstance(
    const VkInstanceCreateInfo* pCreateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkInstance* pInstance
) {
    auto* chain_info = reinterpret_cast<VkLayerInstanceCreateInfo*>(
        const_cast<void*>(pCreateInfo->pNext)
    );
    while (chain_info &&
           !(chain_info->sType == VK_STRUCTURE_TYPE_LOADER_INSTANCE_CREATE_INFO &&
             chain_info->function == VK_LAYER_LINK_INFO)) {
        chain_info = reinterpret_cast<VkLayerInstanceCreateInfo*>(
            const_cast<void*>(chain_info->pNext)
        );
    }
    if (!chain_info || !chain_info->u.pLayerInfo) {
        return VK_ERROR_INITIALIZATION_FAILED;
    }

    PFN_vkGetInstanceProcAddr next_gipa = chain_info->u.pLayerInfo->pfnNextGetInstanceProcAddr;
    chain_info->u.pLayerInfo = chain_info->u.pLayerInfo->pNext;

    auto next_create = reinterpret_cast<PFN_vkCreateInstance>(next_gipa(VK_NULL_HANDLE, "vkCreateInstance"));
    if (!next_create) return VK_ERROR_INITIALIZATION_FAILED;

    VkResult res = next_create(pCreateInfo, pAllocator, pInstance);
    if (res != VK_SUCCESS) return res;

    auto state = std::make_unique<InstanceState>();
    state->instance = *pInstance;
    state->next.GetInstanceProcAddr = next_gipa;
    state->next.DestroyInstance =
        reinterpret_cast<PFN_vkDestroyInstance>(next_gipa(*pInstance, "vkDestroyInstance"));
    state->next.EnumeratePhysicalDevices =
        reinterpret_cast<PFN_vkEnumeratePhysicalDevices>(next_gipa(*pInstance, "vkEnumeratePhysicalDevices"));
    state->next.GetPhysicalDeviceProperties =
        reinterpret_cast<PFN_vkGetPhysicalDeviceProperties>(next_gipa(*pInstance, "vkGetPhysicalDeviceProperties"));
    state->next.GetPhysicalDeviceProperties2 =
        reinterpret_cast<PFN_vkGetPhysicalDeviceProperties2>(next_gipa(*pInstance, "vkGetPhysicalDeviceProperties2"));
    state->next.GetPhysicalDeviceMemoryProperties =
        reinterpret_cast<PFN_vkGetPhysicalDeviceMemoryProperties>(
            next_gipa(*pInstance, "vkGetPhysicalDeviceMemoryProperties")
        );
    state->next.GetPhysicalDeviceMemoryProperties2 =
        reinterpret_cast<PFN_vkGetPhysicalDeviceMemoryProperties2>(
            next_gipa(*pInstance, "vkGetPhysicalDeviceMemoryProperties2")
        );
    state->next.GetPhysicalDeviceQueueFamilyProperties =
        reinterpret_cast<PFN_vkGetPhysicalDeviceQueueFamilyProperties>(
            next_gipa(*pInstance, "vkGetPhysicalDeviceQueueFamilyProperties")
        );
    state->next.CreateDevice =
        reinterpret_cast<PFN_vkCreateDevice>(next_gipa(*pInstance, "vkCreateDevice"));

    {
        std::lock_guard<std::mutex> lock(g_global_mutex);
        g_instances[dispatch_key(*pInstance)] = std::move(state);
    }
    return VK_SUCCESS;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyInstance(
    VkInstance instance,
    const VkAllocationCallbacks* pAllocator
) {
    if (!instance) return;
    PFN_vkDestroyInstance next_destroy = nullptr;
    {
        std::lock_guard<std::mutex> lock(g_global_mutex);
        auto it = g_instances.find(dispatch_key(instance));
        if (it != g_instances.end()) {
            next_destroy = it->second->next.DestroyInstance;
            g_instances.erase(it);
        }
    }
    if (next_destroy) next_destroy(instance, pAllocator);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_EnumeratePhysicalDevices(
    VkInstance instance,
    uint32_t* pPhysicalDeviceCount,
    VkPhysicalDevice* pPhysicalDevices
) {
    InstanceState* inst = get_instance_state(instance);
    if (!inst) return VK_ERROR_INITIALIZATION_FAILED;

    ensure_enumerated(inst);
    if (inst->virtual_phys == VK_NULL_HANDLE) {
        *pPhysicalDeviceCount = 0;
        return VK_SUCCESS;
    }

    if (!pPhysicalDevices) {
        *pPhysicalDeviceCount = 1;
        return VK_SUCCESS;
    }
    if (*pPhysicalDeviceCount == 0) {
        return VK_INCOMPLETE;
    }
    pPhysicalDevices[0] = inst->virtual_phys;
    *pPhysicalDeviceCount = 1;
    return VK_SUCCESS;
}

VKAPI_ATTR void VKAPI_CALL vkpool_GetPhysicalDeviceProperties(
    VkPhysicalDevice physicalDevice,
    VkPhysicalDeviceProperties* pProperties
) {
    InstanceState* inst = get_instance_state(physicalDevice);
    if (!inst) return;
    ensure_enumerated(inst);
    inst->next.GetPhysicalDeviceProperties(physicalDevice, pProperties);
    patch_physical_device_properties(inst, pProperties);
}

VKAPI_ATTR void VKAPI_CALL vkpool_GetPhysicalDeviceProperties2(
    VkPhysicalDevice physicalDevice,
    VkPhysicalDeviceProperties2* pProperties
) {
    InstanceState* inst = get_instance_state(physicalDevice);
    if (!inst) return;
    ensure_enumerated(inst);
    if (inst->next.GetPhysicalDeviceProperties2) {
        inst->next.GetPhysicalDeviceProperties2(physicalDevice, pProperties);
    } else {
        inst->next.GetPhysicalDeviceProperties(physicalDevice, &pProperties->properties);
    }
    patch_physical_device_properties(inst, &pProperties->properties);
}

VKAPI_ATTR void VKAPI_CALL vkpool_GetPhysicalDeviceMemoryProperties(
    VkPhysicalDevice physicalDevice,
    VkPhysicalDeviceMemoryProperties* pMemoryProperties
) {
    InstanceState* inst = get_instance_state(physicalDevice);
    if (!inst) return;
    ensure_enumerated(inst);
    inst->next.GetPhysicalDeviceMemoryProperties(physicalDevice, pMemoryProperties);
    patch_memory_properties(inst, pMemoryProperties);
}

VKAPI_ATTR void VKAPI_CALL vkpool_GetPhysicalDeviceMemoryProperties2(
    VkPhysicalDevice physicalDevice,
    VkPhysicalDeviceMemoryProperties2* pMemoryProperties
) {
    InstanceState* inst = get_instance_state(physicalDevice);
    if (!inst) return;
    ensure_enumerated(inst);
    if (inst->next.GetPhysicalDeviceMemoryProperties2) {
        inst->next.GetPhysicalDeviceMemoryProperties2(physicalDevice, pMemoryProperties);
    } else {
        inst->next.GetPhysicalDeviceMemoryProperties(physicalDevice, &pMemoryProperties->memoryProperties);
    }
    patch_memory_properties(inst, &pMemoryProperties->memoryProperties);

    if (inst->members.size() > 1 && pMemoryProperties) {
        const uint64_t combined_vram = sum_member_vram(inst);
        auto* next_struct = reinterpret_cast<VkBaseOutStructure*>(pMemoryProperties->pNext);
        while (next_struct) {
            if (next_struct->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MEMORY_BUDGET_PROPERTIES_EXT) {
                auto* budget = reinterpret_cast<VkPhysicalDeviceMemoryBudgetPropertiesEXT*>(next_struct);
                for (uint32_t i = 0; i < pMemoryProperties->memoryProperties.memoryHeapCount; ++i) {
                    if (pMemoryProperties->memoryProperties.memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) {
                        budget->heapBudget[i] = combined_vram;
                        break;
                    }
                }
            }
            next_struct = next_struct->pNext;
        }
    }
}

// ---------------------------------------------------------------------------
// Intercepted Device Creation, Memory, Buffers, Pipelines & Compute Dispatch
// ---------------------------------------------------------------------------

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreateDevice(
    VkPhysicalDevice physicalDevice,
    const VkDeviceCreateInfo* pCreateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkDevice* pDevice
) {
    auto* chain_info = reinterpret_cast<VkLayerDeviceCreateInfo*>(
        const_cast<void*>(pCreateInfo->pNext)
    );
    while (chain_info &&
           !(chain_info->sType == VK_STRUCTURE_TYPE_LOADER_DEVICE_CREATE_INFO &&
             chain_info->function == VK_LAYER_LINK_INFO)) {
        chain_info = reinterpret_cast<VkLayerDeviceCreateInfo*>(
            const_cast<void*>(chain_info->pNext)
        );
    }
    if (!chain_info || !chain_info->u.pLayerInfo) {
        return VK_ERROR_INITIALIZATION_FAILED;
    }

    PFN_vkGetInstanceProcAddr next_gipa = chain_info->u.pLayerInfo->pfnNextGetInstanceProcAddr;
    PFN_vkGetDeviceProcAddr next_gdpa = chain_info->u.pLayerInfo->pfnNextGetDeviceProcAddr;
    chain_info->u.pLayerInfo = chain_info->u.pLayerInfo->pNext;

    InstanceState* inst = get_instance_state(physicalDevice);
    if (!inst) return VK_ERROR_INITIALIZATION_FAILED;
    ensure_enumerated(inst);

    auto next_create_dev = reinterpret_cast<PFN_vkCreateDevice>(next_gipa(inst->instance, "vkCreateDevice"));
    if (!next_create_dev) return VK_ERROR_INITIALIZATION_FAILED;

    VkResult res = next_create_dev(physicalDevice, pCreateInfo, pAllocator, pDevice);
    if (res != VK_SUCCESS) return res;

    auto dstate = std::make_unique<DeviceState>();
    dstate->primary_device = *pDevice;
    dstate->instance_state = inst;
    dstate->primary_mem_props = inst->members[0].mem_props;
    if (pCreateInfo->queueCreateInfoCount > 0 && pCreateInfo->pQueueCreateInfos) {
        dstate->primary_compute_qf = pCreateInfo->pQueueCreateInfos[0].queueFamilyIndex;
    }

#define LOAD_DEV_FN(field, name) \
    dstate->next.field = reinterpret_cast<PFN_vk##name>(next_gdpa(*pDevice, "vk" #name))

    dstate->next.GetDeviceProcAddr = next_gdpa;
    LOAD_DEV_FN(DestroyDevice, DestroyDevice);
    LOAD_DEV_FN(GetDeviceQueue, GetDeviceQueue);
    LOAD_DEV_FN(AllocateMemory, AllocateMemory);
    LOAD_DEV_FN(FreeMemory, FreeMemory);
    LOAD_DEV_FN(MapMemory, MapMemory);
    LOAD_DEV_FN(UnmapMemory, UnmapMemory);
    LOAD_DEV_FN(CreateBuffer, CreateBuffer);
    LOAD_DEV_FN(DestroyBuffer, DestroyBuffer);
    LOAD_DEV_FN(BindBufferMemory, BindBufferMemory);
    LOAD_DEV_FN(GetBufferMemoryRequirements, GetBufferMemoryRequirements);

    LOAD_DEV_FN(CreateShaderModule, CreateShaderModule);
    LOAD_DEV_FN(DestroyShaderModule, DestroyShaderModule);
    LOAD_DEV_FN(CreateDescriptorSetLayout, CreateDescriptorSetLayout);
    LOAD_DEV_FN(DestroyDescriptorSetLayout, DestroyDescriptorSetLayout);
    LOAD_DEV_FN(CreatePipelineLayout, CreatePipelineLayout);
    LOAD_DEV_FN(DestroyPipelineLayout, DestroyPipelineLayout);
    LOAD_DEV_FN(CreateComputePipelines, CreateComputePipelines);
    LOAD_DEV_FN(DestroyPipeline, DestroyPipeline);
    LOAD_DEV_FN(CreateDescriptorPool, CreateDescriptorPool);
    LOAD_DEV_FN(DestroyDescriptorPool, DestroyDescriptorPool);
    LOAD_DEV_FN(AllocateDescriptorSets, AllocateDescriptorSets);
    LOAD_DEV_FN(UpdateDescriptorSets, UpdateDescriptorSets);

    LOAD_DEV_FN(CreateCommandPool, CreateCommandPool);
    LOAD_DEV_FN(DestroyCommandPool, DestroyCommandPool);
    LOAD_DEV_FN(AllocateCommandBuffers, AllocateCommandBuffers);
    LOAD_DEV_FN(FreeCommandBuffers, FreeCommandBuffers);
    LOAD_DEV_FN(BeginCommandBuffer, BeginCommandBuffer);
    LOAD_DEV_FN(EndCommandBuffer, EndCommandBuffer);
    LOAD_DEV_FN(ResetCommandBuffer, ResetCommandBuffer);
    LOAD_DEV_FN(CmdBindPipeline, CmdBindPipeline);
    LOAD_DEV_FN(CmdBindDescriptorSets, CmdBindDescriptorSets);
    LOAD_DEV_FN(CmdPushConstants, CmdPushConstants);
    LOAD_DEV_FN(CmdDispatch, CmdDispatch);
    LOAD_DEV_FN(CmdCopyBuffer, CmdCopyBuffer);
    LOAD_DEV_FN(QueueSubmit, QueueSubmit);
    LOAD_DEV_FN(QueueWaitIdle, QueueWaitIdle);
    LOAD_DEV_FN(CreateFence, CreateFence);
    LOAD_DEV_FN(DestroyFence, DestroyFence);
    LOAD_DEV_FN(WaitForFences, WaitForFences);
#undef LOAD_DEV_FN

    dstate->member_count = static_cast<uint32_t>(std::max<size_t>(1, inst->members.size()));
    std::vector<vkpool::PlacementPlanner::DeviceBudget> budgets;
    budgets.reserve(dstate->member_count);
    for (uint32_t i = 0; i < dstate->member_count; ++i) {
        vkpool::PlacementPlanner::DeviceBudget b{};
        b.device_index = i;
        b.total_vram_bytes = inst->members[i].vram_bytes;
        b.used_vram_bytes = 0;
        b.max_allocation_bytes = b.total_vram_bytes;
        budgets.push_back(b);
    }

    dstate->planner = std::make_unique<vkpool::PlacementPlanner>(
        std::move(budgets),
        VKPOOL_PLACE_SEQUENTIAL_WATERMARK,
        read_env_float("VKPOOL_WATERMARK", 0.90f),
        true,
        0
    );

    {
        std::lock_guard<std::mutex> lock(g_global_mutex);
        g_devices[dispatch_key(*pDevice)] = std::move(dstate);
    }
    return VK_SUCCESS;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyDevice(
    VkDevice device,
    const VkAllocationCallbacks* pAllocator
) {
    if (!device) return;
    std::unique_ptr<DeviceState> dstate;
    {
        std::lock_guard<std::mutex> lock(g_global_mutex);
        auto it = g_devices.find(dispatch_key(device));
        if (it != g_devices.end()) {
            dstate = std::move(it->second);
            g_devices.erase(it);
        }
    }
    if (!dstate) return;

    if (dstate->primary_helper_pool != VK_NULL_HANDLE && dstate->next.DestroyCommandPool) {
        dstate->next.DestroyCommandPool(device, dstate->primary_helper_pool, nullptr);
    }
    if (dstate->secondary_mgr || dstate->secondary_transfer) {
        g_deferred_shutdown.enqueue(std::move(dstate->secondary_transfer), std::move(dstate->secondary_mgr));
    }
    if (dstate->next.DestroyDevice) {
        dstate->next.DestroyDevice(device, pAllocator);
    }
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_AllocateMemory(
    VkDevice device,
    const VkMemoryAllocateInfo* pAllocateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkDeviceMemory* pMemory
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate || !pAllocateInfo || !pMemory) return VK_ERROR_INITIALIZATION_FAILED;
    g_deferred_shutdown.drain();

    const uint32_t mem_idx = pAllocateInfo->memoryTypeIndex;
    const VkMemoryPropertyFlags prop_flags =
        mem_idx < dstate->primary_mem_props.memoryTypeCount
            ? dstate->primary_mem_props.memoryTypes[mem_idx].propertyFlags
            : 0;
    const bool is_device_local = (prop_flags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT) != 0;
    const bool is_host_visible = (prop_flags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) != 0;
    const bool has_secondaries = dstate->member_count > 1;

    int32_t chosen = 0;
    if (is_device_local && dstate->planner && has_secondaries) {
        chosen = dstate->planner->plan_and_reserve(
            static_cast<size_t>(pAllocateInfo->allocationSize),
            VKPOOL_HINT_AUTO
        );
        if (chosen < 0) chosen = 0;
    }

    if (chosen > 0 && !ensure_secondary_mgr(dstate)) {
        if (dstate->planner) {
            dstate->planner->release(chosen, static_cast<size_t>(pAllocateInfo->allocationSize));
        }
        chosen = 0;
    }

    if (chosen == 0) {
        VkResult res = dstate->next.AllocateMemory(device, pAllocateInfo, pAllocator, pMemory);
        if (res != VK_SUCCESS && is_device_local && has_secondaries && ensure_secondary_mgr(dstate)) {
            chosen = 1;
        } else {
            if (res == VK_SUCCESS) {
                auto rec = std::make_unique<PooledMemoryRecord>();
                rec->owner_device = 0;
                rec->real_memory = *pMemory;
                rec->size = pAllocateInfo->allocationSize;
                rec->memory_type_index = mem_idx;
                rec->is_device_local = is_device_local;
                rec->is_host_visible = is_host_visible;
                std::lock_guard<std::mutex> lock(dstate->mu);
                dstate->memories[reinterpret_cast<uint64_t>(*pMemory)] = std::move(rec);
            } else if (is_device_local && dstate->planner && has_secondaries) {
                dstate->planner->release(0, static_cast<size_t>(pAllocateInfo->allocationSize));
            }
            return res;
        }
    }

    auto& sec = dstate->secondary_mgr->device(static_cast<uint32_t>(chosen));
    VkMemoryAllocateInfo sec_ai = *pAllocateInfo;
    if (sec.device_local_mem_type != UINT32_MAX) {
        sec_ai.memoryTypeIndex = sec.device_local_mem_type;
    }

    VkDeviceMemory real_mem = VK_NULL_HANDLE;
    VkResult res = vkAllocateMemory(sec.device, &sec_ai, nullptr, &real_mem);
    if (res != VK_SUCCESS) {
        if (dstate->planner) dstate->planner->release(chosen, static_cast<size_t>(pAllocateInfo->allocationSize));
        return res;
    }

    auto rec = std::make_unique<PooledMemoryRecord>();
    rec->owner_device = static_cast<uint32_t>(chosen);
    rec->real_memory = real_mem;
    rec->size = pAllocateInfo->allocationSize;
    rec->memory_type_index = sec_ai.memoryTypeIndex;
    rec->is_device_local = true;
    rec->is_host_visible = false;

    auto* raw_ptr = rec.get();
    VkDeviceMemory synth_handle = reinterpret_cast<VkDeviceMemory>(raw_ptr);
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->memories[reinterpret_cast<uint64_t>(synth_handle)] = std::move(rec);
    }
    *pMemory = synth_handle;
    return VK_SUCCESS;
}

VKAPI_ATTR void VKAPI_CALL vkpool_FreeMemory(
    VkDevice device,
    VkDeviceMemory memory,
    const VkAllocationCallbacks* pAllocator
) {
    if (memory == VK_NULL_HANDLE) return;
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;

    std::unique_ptr<PooledMemoryRecord> rec;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto it = dstate->memories.find(reinterpret_cast<uint64_t>(memory));
        if (it != dstate->memories.end()) {
            rec = std::move(it->second);
            dstate->memories.erase(it);
        }
    }

    const bool has_secondaries = dstate->member_count > 1;
    if (!rec || rec->owner_device == 0) {
        dstate->next.FreeMemory(device, rec ? rec->real_memory : memory, pAllocator);
        if (rec && rec->is_device_local && dstate->planner && has_secondaries) {
            dstate->planner->release(0, static_cast<size_t>(rec->size));
        }
        return;
    }

    auto& sec = dstate->secondary_mgr->device(rec->owner_device);
    vkFreeMemory(sec.device, rec->real_memory, nullptr);
    if (dstate->planner) {
        dstate->planner->release(static_cast<int32_t>(rec->owner_device), static_cast<size_t>(rec->size));
    }
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_MapMemory(
    VkDevice device,
    VkDeviceMemory memory,
    VkDeviceSize offset,
    VkDeviceSize size,
    VkMemoryMapFlags flags,
    void** ppData
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;

    uint32_t owner = 0;
    VkDeviceMemory real_mem = memory;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto it = dstate->memories.find(reinterpret_cast<uint64_t>(memory));
        if (it != dstate->memories.end()) {
            owner = it->second->owner_device;
            real_mem = it->second->real_memory;
        }
    }

    if (owner == 0) {
        return dstate->next.MapMemory(device, real_mem, offset, size, flags, ppData);
    }
    auto& sec = dstate->secondary_mgr->device(owner);
    return vkMapMemory(sec.device, real_mem, offset, size, flags, ppData);
}

VKAPI_ATTR void VKAPI_CALL vkpool_UnmapMemory(VkDevice device, VkDeviceMemory memory) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;

    uint32_t owner = 0;
    VkDeviceMemory real_mem = memory;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto it = dstate->memories.find(reinterpret_cast<uint64_t>(memory));
        if (it != dstate->memories.end()) {
            owner = it->second->owner_device;
            real_mem = it->second->real_memory;
        }
    }

    if (owner == 0) {
        dstate->next.UnmapMemory(device, real_mem);
        return;
    }
    auto& sec = dstate->secondary_mgr->device(owner);
    vkUnmapMemory(sec.device, real_mem);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreateBuffer(
    VkDevice device,
    const VkBufferCreateInfo* pCreateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkBuffer* pBuffer
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;

    // Ensure TRANSFER_SRC | TRANSFER_DST on primary buffers so cross-GPU staging always works
    VkBufferCreateInfo patched = *pCreateInfo;
    patched.usage |= VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;

    VkResult res = dstate->next.CreateBuffer(device, &patched, pAllocator, pBuffer);
    if (res == VK_SUCCESS) {
        PooledBufferRecord brec{};
        brec.create_info = patched;
        brec.create_info.pNext = nullptr;
        brec.create_info.pQueueFamilyIndices = nullptr;
        brec.owner_device = 0;
        brec.real_buffer = *pBuffer;
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->buffers[reinterpret_cast<uint64_t>(*pBuffer)] = brec;
    }
    return res;
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_BindBufferMemory(
    VkDevice device,
    VkBuffer buffer,
    VkDeviceMemory memory,
    VkDeviceSize memoryOffset
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;

    uint32_t mem_owner = 0;
    VkDeviceMemory real_mem = memory;
    bool is_host_vis = false;
    VkBufferCreateInfo bci{};
    bool found_buf = false;

    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto mit = dstate->memories.find(reinterpret_cast<uint64_t>(memory));
        if (mit != dstate->memories.end()) {
            mem_owner = mit->second->owner_device;
            real_mem = mit->second->real_memory;
            is_host_vis = mit->second->is_host_visible;
        }
        auto bit = dstate->buffers.find(reinterpret_cast<uint64_t>(buffer));
        if (bit != dstate->buffers.end()) {
            bci = bit->second.create_info;
            found_buf = true;
        }
    }

    if (mem_owner == 0) {
        VkResult res = dstate->next.BindBufferMemory(device, buffer, real_mem, memoryOffset);
        if (res == VK_SUCCESS) {
            std::lock_guard<std::mutex> lock(dstate->mu);
            auto bit = dstate->buffers.find(reinterpret_cast<uint64_t>(buffer));
            if (bit != dstate->buffers.end()) {
                bit->second.bound_memory = real_mem;
                bit->second.bound_offset = memoryOffset;
                bit->second.is_host_visible = is_host_vis;
                bit->second.bound = true;
            }
        }
        return res;
    }

    if (!found_buf) return VK_ERROR_UNKNOWN;
    auto& sec = dstate->secondary_mgr->device(mem_owner);
    VkBuffer sec_buf = VK_NULL_HANDLE;
    VkResult res = vkCreateBuffer(sec.device, &bci, nullptr, &sec_buf);
    if (res != VK_SUCCESS) return res;

    res = vkBindBufferMemory(sec.device, sec_buf, real_mem, memoryOffset);
    if (res != VK_SUCCESS) {
        vkDestroyBuffer(sec.device, sec_buf, nullptr);
        return res;
    }

    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto bit = dstate->buffers.find(reinterpret_cast<uint64_t>(buffer));
        if (bit != dstate->buffers.end()) {
            bit->second.owner_device = mem_owner;
            bit->second.real_buffer = sec_buf;
            bit->second.bound_memory = real_mem;
            bit->second.bound_offset = memoryOffset;
            bit->second.bound = true;
        }
    }
    return VK_SUCCESS;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyBuffer(
    VkDevice device,
    VkBuffer buffer,
    const VkAllocationCallbacks* pAllocator
) {
    if (buffer == VK_NULL_HANDLE) return;
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;

    PooledBufferRecord brec{};
    bool found = false;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto it = dstate->buffers.find(reinterpret_cast<uint64_t>(buffer));
        if (it != dstate->buffers.end()) {
            brec = it->second;
            dstate->buffers.erase(it);
            found = true;
        }
    }

    if (found && brec.owner_device > 0 && brec.real_buffer != VK_NULL_HANDLE && dstate->secondary_mgr) {
        auto& sec = dstate->secondary_mgr->device(brec.owner_device);
        vkDestroyBuffer(sec.device, brec.real_buffer, nullptr);
    }
    dstate->next.DestroyBuffer(device, buffer, pAllocator);
}

// ---------------------------------------------------------------------------
// Shader, Pipeline, Descriptor & Command Buffer Interception
// ---------------------------------------------------------------------------

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreateShaderModule(
    VkDevice device,
    const VkShaderModuleCreateInfo* pCreateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkShaderModule* pShaderModule
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult res = dstate->next.CreateShaderModule(device, pCreateInfo, pAllocator, pShaderModule);
    if (res == VK_SUCCESS && pCreateInfo && pCreateInfo->pCode && pCreateInfo->codeSize > 0) {
        ShaderModuleRecord rec{};
        rec.spirv.assign(pCreateInfo->pCode, pCreateInfo->pCode + (pCreateInfo->codeSize / sizeof(uint32_t)));
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->shaders[reinterpret_cast<uint64_t>(*pShaderModule)] = std::move(rec);
    }
    return res;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyShaderModule(
    VkDevice device,
    VkShaderModule shaderModule,
    const VkAllocationCallbacks* pAllocator
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->shaders.erase(reinterpret_cast<uint64_t>(shaderModule));
    }
    dstate->next.DestroyShaderModule(device, shaderModule, pAllocator);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreateDescriptorSetLayout(
    VkDevice device,
    const VkDescriptorSetLayoutCreateInfo* pCreateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkDescriptorSetLayout* pSetLayout
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult res = dstate->next.CreateDescriptorSetLayout(device, pCreateInfo, pAllocator, pSetLayout);
    if (res == VK_SUCCESS && pCreateInfo) {
        DescriptorSetLayoutRecord rec{};
        if (pCreateInfo->pBindings && pCreateInfo->bindingCount > 0) {
            rec.bindings.assign(pCreateInfo->pBindings, pCreateInfo->pBindings + pCreateInfo->bindingCount);
        }
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->ds_layouts[reinterpret_cast<uint64_t>(*pSetLayout)] = std::move(rec);
    }
    return res;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyDescriptorSetLayout(
    VkDevice device,
    VkDescriptorSetLayout descriptorSetLayout,
    const VkAllocationCallbacks* pAllocator
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->ds_layouts.erase(reinterpret_cast<uint64_t>(descriptorSetLayout));
    }
    dstate->next.DestroyDescriptorSetLayout(device, descriptorSetLayout, pAllocator);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreatePipelineLayout(
    VkDevice device,
    const VkPipelineLayoutCreateInfo* pCreateInfo,
    const VkAllocationCallbacks* pAllocator,
    VkPipelineLayout* pPipelineLayout
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult res = dstate->next.CreatePipelineLayout(device, pCreateInfo, pAllocator, pPipelineLayout);
    if (res == VK_SUCCESS && pCreateInfo) {
        PipelineLayoutRecord rec{};
        if (pCreateInfo->pSetLayouts && pCreateInfo->setLayoutCount > 0) {
            rec.set_layouts.assign(pCreateInfo->pSetLayouts, pCreateInfo->pSetLayouts + pCreateInfo->setLayoutCount);
        }
        if (pCreateInfo->pPushConstantRanges && pCreateInfo->pushConstantRangeCount > 0) {
            rec.push_ranges.assign(
                pCreateInfo->pPushConstantRanges,
                pCreateInfo->pPushConstantRanges + pCreateInfo->pushConstantRangeCount
            );
        }
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->pipe_layouts[reinterpret_cast<uint64_t>(*pPipelineLayout)] = std::move(rec);
    }
    return res;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyPipelineLayout(
    VkDevice device,
    VkPipelineLayout pipelineLayout,
    const VkAllocationCallbacks* pAllocator
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->pipe_layouts.erase(reinterpret_cast<uint64_t>(pipelineLayout));
    }
    dstate->next.DestroyPipelineLayout(device, pipelineLayout, pAllocator);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_CreateComputePipelines(
    VkDevice device,
    VkPipelineCache pipelineCache,
    uint32_t createInfoCount,
    const VkComputePipelineCreateInfo* pCreateInfos,
    const VkAllocationCallbacks* pAllocator,
    VkPipeline* pPipelines
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult res = dstate->next.CreateComputePipelines(
        device, pipelineCache, createInfoCount, pCreateInfos, pAllocator, pPipelines
    );
    if (res == VK_SUCCESS && pCreateInfos && pPipelines) {
        std::lock_guard<std::mutex> lock(dstate->mu);
        for (uint32_t i = 0; i < createInfoCount; ++i) {
            ComputePipelineRecord rec{};
            rec.shader_module = pCreateInfos[i].stage.module;
            rec.entry_point = pCreateInfos[i].stage.pName ? pCreateInfos[i].stage.pName : "main";
            rec.layout = pCreateInfos[i].layout;
            dstate->pipelines[reinterpret_cast<uint64_t>(pPipelines[i])] = std::move(rec);
        }
    }
    return res;
}

VKAPI_ATTR void VKAPI_CALL vkpool_DestroyPipeline(
    VkDevice device,
    VkPipeline pipeline,
    const VkAllocationCallbacks* pAllocator
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->pipelines.erase(reinterpret_cast<uint64_t>(pipeline));
    }
    dstate->next.DestroyPipeline(device, pipeline, pAllocator);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_AllocateDescriptorSets(
    VkDevice device,
    const VkDescriptorSetAllocateInfo* pAllocateInfo,
    VkDescriptorSet* pDescriptorSets
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    VkResult res = dstate->next.AllocateDescriptorSets(device, pAllocateInfo, pDescriptorSets);
    if (res == VK_SUCCESS && pAllocateInfo && pDescriptorSets) {
        std::lock_guard<std::mutex> lock(dstate->mu);
        for (uint32_t i = 0; i < pAllocateInfo->descriptorSetCount; ++i) {
            DescriptorSetRecord rec{};
            rec.layout = pAllocateInfo->pSetLayouts ? pAllocateInfo->pSetLayouts[i] : VK_NULL_HANDLE;
            dstate->desc_sets[reinterpret_cast<uint64_t>(pDescriptorSets[i])] = std::move(rec);
        }
    }
    return res;
}

VKAPI_ATTR void VKAPI_CALL vkpool_UpdateDescriptorSets(
    VkDevice device,
    uint32_t descriptorWriteCount,
    const VkWriteDescriptorSet* pDescriptorWrites,
    uint32_t descriptorCopyCount,
    const VkCopyDescriptorSet* pDescriptorCopies
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;

    // Filter out writes referencing buffers whose memory lives on secondary GPUs
    // (the primary driver must not receive unbound primary VkBuffer handles)
    std::vector<VkWriteDescriptorSet> primary_writes;
    primary_writes.reserve(descriptorWriteCount);

    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        for (uint32_t i = 0; i < descriptorWriteCount; ++i) {
            const auto& w = pDescriptorWrites[i];
            bool touches_secondary = false;
            if (w.pBufferInfo &&
                (w.descriptorType == VK_DESCRIPTOR_TYPE_STORAGE_BUFFER ||
                 w.descriptorType == VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER)) {
                auto& ds = dstate->desc_sets[reinterpret_cast<uint64_t>(w.dstSet)];
                DescriptorBindingInfo info{};
                info.buffer = w.pBufferInfo[0].buffer;
                info.offset = w.pBufferInfo[0].offset;
                info.range = w.pBufferInfo[0].range;
                info.type = w.descriptorType;
                ds.bindings[w.dstBinding] = info;

                auto bit = dstate->buffers.find(reinterpret_cast<uint64_t>(info.buffer));
                if (bit != dstate->buffers.end() && bit->second.owner_device > 0) {
                    touches_secondary = true;
                }
            }
            if (!touches_secondary) {
                primary_writes.push_back(w);
            }
        }
    }

    if (!primary_writes.empty() || descriptorCopyCount > 0) {
        dstate->next.UpdateDescriptorSets(
            device,
            static_cast<uint32_t>(primary_writes.size()),
            primary_writes.empty() ? nullptr : primary_writes.data(),
            descriptorCopyCount,
            pDescriptorCopies
        );
    }
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_BeginCommandBuffer(
    VkCommandBuffer commandBuffer,
    const VkCommandBufferBeginInfo* pBeginInfo
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->cmd_buffers[commandBuffer] = CommandBufferState{};
    }
    return dstate->next.BeginCommandBuffer(commandBuffer, pBeginInfo);
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_ResetCommandBuffer(
    VkCommandBuffer commandBuffer,
    VkCommandBufferResetFlags flags
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        dstate->cmd_buffers.erase(commandBuffer);
    }
    return dstate->next.ResetCommandBuffer(commandBuffer, flags);
}

VKAPI_ATTR void VKAPI_CALL vkpool_FreeCommandBuffers(
    VkDevice device,
    VkCommandPool commandPool,
    uint32_t commandBufferCount,
    const VkCommandBuffer* pCommandBuffers
) {
    DeviceState* dstate = get_device_state(device);
    if (!dstate) return;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        for (uint32_t i = 0; i < commandBufferCount; ++i) {
            dstate->cmd_buffers.erase(pCommandBuffers[i]);
        }
    }
    dstate->next.FreeCommandBuffers(device, commandPool, commandBufferCount, pCommandBuffers);
}

VKAPI_ATTR void VKAPI_CALL vkpool_CmdBindPipeline(
    VkCommandBuffer commandBuffer,
    VkPipelineBindPoint pipelineBindPoint,
    VkPipeline pipeline
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return;
    bool forward = true;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto& cb = dstate->cmd_buffers[commandBuffer];
        if (pipelineBindPoint == VK_PIPELINE_BIND_POINT_COMPUTE) {
            cb.bound_pipeline = pipeline;
        }
        forward = !cb.has_cross_gpu_ops;
    }
    if (forward) dstate->next.CmdBindPipeline(commandBuffer, pipelineBindPoint, pipeline);
}

VKAPI_ATTR void VKAPI_CALL vkpool_CmdBindDescriptorSets(
    VkCommandBuffer commandBuffer,
    VkPipelineBindPoint pipelineBindPoint,
    VkPipelineLayout layout,
    uint32_t firstSet,
    uint32_t descriptorSetCount,
    const VkDescriptorSet* pDescriptorSets,
    uint32_t dynamicOffsetCount,
    const uint32_t* pDynamicOffsets
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return;
    bool forward = true;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto& cb = dstate->cmd_buffers[commandBuffer];
        if (pipelineBindPoint == VK_PIPELINE_BIND_POINT_COMPUTE) {
            cb.bound_layout = layout;
            if (cb.bound_sets.size() < firstSet + descriptorSetCount) {
                cb.bound_sets.resize(firstSet + descriptorSetCount, VK_NULL_HANDLE);
            }
            for (uint32_t i = 0; i < descriptorSetCount; ++i) {
                cb.bound_sets[firstSet + i] = pDescriptorSets[i];
                auto dsit = dstate->desc_sets.find(reinterpret_cast<uint64_t>(pDescriptorSets[i]));
                if (dsit != dstate->desc_sets.end()) {
                    for (const auto& [bidx, binfo] : dsit->second.bindings) {
                        auto bit = dstate->buffers.find(reinterpret_cast<uint64_t>(binfo.buffer));
                        if (bit != dstate->buffers.end() && bit->second.owner_device > 0) {
                            cb.has_cross_gpu_ops = true;
                        }
                    }
                }
            }
        }
        forward = !cb.has_cross_gpu_ops;
    }
    if (forward) {
        dstate->next.CmdBindDescriptorSets(
            commandBuffer, pipelineBindPoint, layout, firstSet, descriptorSetCount,
            pDescriptorSets, dynamicOffsetCount, pDynamicOffsets
        );
    }
}

VKAPI_ATTR void VKAPI_CALL vkpool_CmdPushConstants(
    VkCommandBuffer commandBuffer,
    VkPipelineLayout layout,
    VkShaderStageFlags stageFlags,
    uint32_t offset,
    uint32_t size,
    const void* pValues
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return;
    bool forward = true;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto& cb = dstate->cmd_buffers[commandBuffer];
        if (cb.push_constants.size() < offset + size) {
            cb.push_constants.resize(offset + size, 0);
        }
        if (pValues && size > 0) {
            std::memcpy(cb.push_constants.data() + offset, pValues, size);
        }
        forward = !cb.has_cross_gpu_ops;
    }
    if (forward) {
        dstate->next.CmdPushConstants(commandBuffer, layout, stageFlags, offset, size, pValues);
    }
}

VKAPI_ATTR void VKAPI_CALL vkpool_CmdCopyBuffer(
    VkCommandBuffer commandBuffer,
    VkBuffer srcBuffer,
    VkBuffer dstBuffer,
    uint32_t regionCount,
    const VkBufferCopy* pRegions
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return;
    bool forward = true;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto& cb = dstate->cmd_buffers[commandBuffer];
        auto sit = dstate->buffers.find(reinterpret_cast<uint64_t>(srcBuffer));
        auto dit = dstate->buffers.find(reinterpret_cast<uint64_t>(dstBuffer));
        const uint32_t sowner = (sit != dstate->buffers.end()) ? sit->second.owner_device : 0u;
        const uint32_t downer = (dit != dstate->buffers.end()) ? dit->second.owner_device : 0u;
        if (sowner > 0 || downer > 0) {
            cb.has_cross_gpu_ops = true;
        }
        RecordedOp op{};
        op.kind = RecordedOp::Kind::CopyBuffer;
        op.src_buffer = srcBuffer;
        op.dst_buffer = dstBuffer;
        if (pRegions && regionCount > 0) {
            op.regions.assign(pRegions, pRegions + regionCount);
        }
        cb.ops.push_back(std::move(op));
        forward = !cb.has_cross_gpu_ops;
    }
    if (forward) {
        dstate->next.CmdCopyBuffer(commandBuffer, srcBuffer, dstBuffer, regionCount, pRegions);
    }
}

VKAPI_ATTR void VKAPI_CALL vkpool_CmdDispatch(
    VkCommandBuffer commandBuffer,
    uint32_t groupCountX,
    uint32_t groupCountY,
    uint32_t groupCountZ
) {
    DeviceState* dstate = get_device_state(commandBuffer);
    if (!dstate) return;
    bool forward = true;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        auto& cb = dstate->cmd_buffers[commandBuffer];
        RecordedOp op{};
        op.kind = RecordedOp::Kind::Dispatch;
        op.pipeline = cb.bound_pipeline;
        op.layout = cb.bound_layout;
        op.bound_sets = cb.bound_sets;
        op.push_constants = cb.push_constants;
        op.group_x = groupCountX;
        op.group_y = groupCountY;
        op.group_z = groupCountZ;
        cb.ops.push_back(std::move(op));
        forward = !cb.has_cross_gpu_ops;
    }
    if (forward) {
        dstate->next.CmdDispatch(commandBuffer, groupCountX, groupCountY, groupCountZ);
    }
}

VKAPI_ATTR VkResult VKAPI_CALL vkpool_QueueSubmit(
    VkQueue queue,
    uint32_t submitCount,
    const VkSubmitInfo* pSubmits,
    VkFence fence
) {
    DeviceState* dstate = get_device_state(queue);
    if (!dstate) return VK_ERROR_INITIALIZATION_FAILED;

    bool any_cross_gpu = false;
    {
        std::lock_guard<std::mutex> lock(dstate->mu);
        for (uint32_t s = 0; s < submitCount; ++s) {
            for (uint32_t c = 0; c < pSubmits[s].commandBufferCount; ++c) {
                auto it = dstate->cmd_buffers.find(pSubmits[s].pCommandBuffers[c]);
                if (it != dstate->cmd_buffers.end() && it->second.has_cross_gpu_ops) {
                    any_cross_gpu = true;
                    break;
                }
            }
            if (any_cross_gpu) break;
        }
    }

    if (!any_cross_gpu) {
        return dstate->next.QueueSubmit(queue, submitCount, pSubmits, fence);
    }

    // Replay recorded operations in exact submission order across GPU 0 and GPU 1..N-1
    for (uint32_t s = 0; s < submitCount; ++s) {
        for (uint32_t c = 0; c < pSubmits[s].commandBufferCount; ++c) {
            std::vector<RecordedOp> ops;
            {
                std::lock_guard<std::mutex> lock(dstate->mu);
                auto it = dstate->cmd_buffers.find(pSubmits[s].pCommandBuffers[c]);
                if (it != dstate->cmd_buffers.end()) {
                    ops = it->second.ops;
                }
            }
            for (const auto& op : ops) {
                VkResult res = (op.kind == RecordedOp::Kind::CopyBuffer)
                    ? replay_copy_op(dstate, queue, op)
                    : replay_dispatch_op(dstate, queue, op);
                if (res != VK_SUCCESS) return res;
            }
        }
    }

    // Signal caller's fence cleanly via empty submit on primary queue
    if (fence != VK_NULL_HANDLE) {
        return dstate->next.QueueSubmit(queue, 0, nullptr, fence);
    }
    return VK_SUCCESS;
}

// ---------------------------------------------------------------------------
// Dispatch Entry Points
// ---------------------------------------------------------------------------

VKAPI_ATTR PFN_vkVoidFunction VKAPI_CALL vkpool_GetDeviceProcAddr(VkDevice device, const char* pName) {
    if (!pName) return nullptr;
#define INTERCEPT_DEV(name) \
    if (std::strcmp(pName, "vk" #name) == 0) return reinterpret_cast<PFN_vkVoidFunction>(vkpool_##name)

    INTERCEPT_DEV(GetDeviceProcAddr);
    INTERCEPT_DEV(DestroyDevice);
    INTERCEPT_DEV(AllocateMemory);
    INTERCEPT_DEV(FreeMemory);
    INTERCEPT_DEV(MapMemory);
    INTERCEPT_DEV(UnmapMemory);
    INTERCEPT_DEV(CreateBuffer);
    INTERCEPT_DEV(BindBufferMemory);
    INTERCEPT_DEV(DestroyBuffer);

    INTERCEPT_DEV(CreateShaderModule);
    INTERCEPT_DEV(DestroyShaderModule);
    INTERCEPT_DEV(CreateDescriptorSetLayout);
    INTERCEPT_DEV(DestroyDescriptorSetLayout);
    INTERCEPT_DEV(CreatePipelineLayout);
    INTERCEPT_DEV(DestroyPipelineLayout);
    INTERCEPT_DEV(CreateComputePipelines);
    INTERCEPT_DEV(DestroyPipeline);
    INTERCEPT_DEV(AllocateDescriptorSets);
    INTERCEPT_DEV(UpdateDescriptorSets);
    INTERCEPT_DEV(BeginCommandBuffer);
    INTERCEPT_DEV(ResetCommandBuffer);
    INTERCEPT_DEV(FreeCommandBuffers);
    INTERCEPT_DEV(CmdBindPipeline);
    INTERCEPT_DEV(CmdBindDescriptorSets);
    INTERCEPT_DEV(CmdPushConstants);
    INTERCEPT_DEV(CmdCopyBuffer);
    INTERCEPT_DEV(CmdDispatch);
    INTERCEPT_DEV(QueueSubmit);
#undef INTERCEPT_DEV

    DeviceState* dstate = get_device_state(device);
    if (!dstate || !dstate->next.GetDeviceProcAddr) return nullptr;
    return dstate->next.GetDeviceProcAddr(device, pName);
}

VKAPI_ATTR PFN_vkVoidFunction VKAPI_CALL vkpool_GetInstanceProcAddr(VkInstance instance, const char* pName) {
    if (!pName) return nullptr;
    if (std::strcmp(pName, "vkGetInstanceProcAddr") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_GetInstanceProcAddr);
    if (std::strcmp(pName, "vkCreateInstance") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_CreateInstance);
    if (std::strcmp(pName, "vkDestroyInstance") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_DestroyInstance);
    if (std::strcmp(pName, "vkEnumeratePhysicalDevices") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_EnumeratePhysicalDevices);
    if (std::strcmp(pName, "vkGetPhysicalDeviceProperties") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_GetPhysicalDeviceProperties);
    if (std::strcmp(pName, "vkGetPhysicalDeviceProperties2") == 0 ||
        std::strcmp(pName, "vkGetPhysicalDeviceProperties2KHR") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_GetPhysicalDeviceProperties2);
    if (std::strcmp(pName, "vkGetPhysicalDeviceMemoryProperties") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_GetPhysicalDeviceMemoryProperties);
    if (std::strcmp(pName, "vkGetPhysicalDeviceMemoryProperties2") == 0 ||
        std::strcmp(pName, "vkGetPhysicalDeviceMemoryProperties2KHR") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_GetPhysicalDeviceMemoryProperties2);
    if (std::strcmp(pName, "vkCreateDevice") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_CreateDevice);
    if (std::strcmp(pName, "vkGetDeviceProcAddr") == 0)
        return reinterpret_cast<PFN_vkVoidFunction>(vkpool_GetDeviceProcAddr);

    if (!instance) return nullptr;
    InstanceState* inst = get_instance_state(instance);
    if (!inst || !inst->next.GetInstanceProcAddr) return nullptr;
    return inst->next.GetInstanceProcAddr(instance, pName);
}

} // namespace

extern "C" {

VKPOOL_LAYER_EXPORT VKAPI_ATTR VkResult VKAPI_CALL
vkNegotiateLoaderLayerInterfaceVersion(VkNegotiateLayerInterface* pVersionStruct) {
    if (!pVersionStruct || pVersionStruct->sType != LAYER_NEGOTIATE_INTERFACE_STRUCT) {
        return VK_ERROR_INITIALIZATION_FAILED;
    }
    if (pVersionStruct->loaderLayerInterfaceVersion >= 2) {
        pVersionStruct->loaderLayerInterfaceVersion = 2;
        pVersionStruct->pfnGetInstanceProcAddr = vkpool_GetInstanceProcAddr;
        pVersionStruct->pfnGetDeviceProcAddr = vkpool_GetDeviceProcAddr;
        pVersionStruct->pfnGetPhysicalDeviceProcAddr = nullptr;
    }
    return VK_SUCCESS;
}

} // extern "C"
