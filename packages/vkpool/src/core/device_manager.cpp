#include "vkpool/device_manager.hpp"

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <limits>
#include <set>

namespace vkpool {

namespace {

bool is_amd_gfx803_device(uint32_t vendor_id, uint32_t device_id) {
    if (vendor_id != 0x1002) {
        return false;
    }
    // Polaris 10/11/12/20/21/30 (gfx803): Ellesmere, Baffin, Lexa, Radeon Pro WX 7100, RX 470/480/570/580/590
    return (device_id >= 0x67C0 && device_id <= 0x67FF) ||
           (device_id >= 0x6980 && device_id <= 0x699F);
}

uint64_t compute_device_local_vram(const VkPhysicalDeviceMemoryProperties& mem_props) {
    uint64_t total = 0;
    for (uint32_t i = 0; i < mem_props.memoryHeapCount; ++i) {
        if (mem_props.memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) {
            total += mem_props.memoryHeaps[i].size;
        }
    }
    // Fallback for CPU/software drivers like llvmpipe where heaps may lack DEVICE_LOCAL
    if (total == 0) {
        for (uint32_t i = 0; i < mem_props.memoryHeapCount; ++i) {
            total = std::max<uint64_t>(total, mem_props.memoryHeaps[i].size);
        }
    }
    return total;
}

uint64_t read_env_u64(const char* name, uint64_t fallback) {
    const char* val = std::getenv(name);
    if (!val || !*val) return fallback;
    char* end = nullptr;
    unsigned long long parsed = std::strtoull(val, &end, 10);
    if (end == val) return fallback;
    return static_cast<uint64_t>(parsed);
}

} // namespace

DeviceManager::~DeviceManager() {
    shutdown();
}

uint32_t DeviceManager::find_memory_type(
    const VkPhysicalDeviceMemoryProperties& mem_props,
    uint32_t type_filter,
    VkMemoryPropertyFlags required_flags,
    VkMemoryPropertyFlags preferred_flags
) {
    // First pass: match required + preferred
    if (preferred_flags != 0) {
        for (uint32_t i = 0; i < mem_props.memoryTypeCount; ++i) {
            if ((type_filter & (1u << i)) != 0) {
                const auto flags = mem_props.memoryTypes[i].propertyFlags;
                if ((flags & (required_flags | preferred_flags)) == (required_flags | preferred_flags)) {
                    return i;
                }
            }
        }
    }
    // Second pass: match required only
    for (uint32_t i = 0; i < mem_props.memoryTypeCount; ++i) {
        if ((type_filter & (1u << i)) != 0) {
            const auto flags = mem_props.memoryTypes[i].propertyFlags;
            if ((flags & required_flags) == required_flags) {
                return i;
            }
        }
    }
    return UINT32_MAX;
}

VkResult DeviceManager::initialize(
    VkInstance external_instance,
    uint32_t simulate_multi_gpu_count,
    bool enable_dmabuf_p2p,
    std::string* out_error
) {
    shutdown();

    if (external_instance != VK_NULL_HANDLE) {
        instance_ = external_instance;
        owns_instance_ = false;
    } else {
        VkApplicationInfo app_info{};
        app_info.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
        app_info.pApplicationName = "vkpool";
        app_info.applicationVersion = VK_MAKE_VERSION(0, 1, 0);
        app_info.pEngineName = "vkpool_core";
        app_info.engineVersion = VK_MAKE_VERSION(0, 1, 0);
        app_info.apiVersion = VK_API_VERSION_1_2;

        VkInstanceCreateInfo create_info{};
        create_info.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
        create_info.pApplicationInfo = &app_info;

        VkResult res = vkCreateInstance(&create_info, nullptr, &instance_);
        if (res != VK_SUCCESS) {
            if (out_error) *out_error = "vkCreateInstance failed";
            return res;
        }
        owns_instance_ = true;
    }

    uint32_t phys_count = 0;
    VkResult res = vkEnumeratePhysicalDevices(instance_, &phys_count, nullptr);
    if (res != VK_SUCCESS || phys_count == 0) {
        if (out_error) *out_error = "No Vulkan physical devices found";
        shutdown();
        return res == VK_SUCCESS ? VK_ERROR_INITIALIZATION_FAILED : res;
    }

    std::vector<VkPhysicalDevice> all_phys(phys_count);
    res = vkEnumeratePhysicalDevices(instance_, &phys_count, all_phys.data());
    if (res != VK_SUCCESS) {
        if (out_error) *out_error = "vkEnumeratePhysicalDevices failed";
        shutdown();
        return res;
    }

    // Prefer discrete GPUs (e.g., 2x AMD 16 GiB cards); fall back to all devices
    // when no discrete GPUs exist (e.g., integrated GPU or Lavapipe in CI).
    const bool include_non_discrete = (std::getenv("VKPOOL_INCLUDE_ALL_DEVICES") != nullptr);
    std::vector<VkPhysicalDevice> selected;
    for (VkPhysicalDevice pd : all_phys) {
        VkPhysicalDeviceProperties props{};
        vkGetPhysicalDeviceProperties(pd, &props);
        if (props.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU || include_non_discrete) {
            selected.push_back(pd);
        }
    }
    if (selected.empty()) {
        selected = all_phys;
    }

    // Optional single-device simulation mode for testing multi-GPU pooling on CI/Lavapipe
    bool is_simulated = false;
    if (selected.size() == 1 && simulate_multi_gpu_count > 1) {
        VkPhysicalDevice base = selected[0];
        selected.assign(simulate_multi_gpu_count, base);
        is_simulated = true;
    }

    const uint64_t override_vram_mb = read_env_u64("VKPOOL_VRAM_BUDGET_MB", 0);

    devices_.reserve(selected.size());
    for (uint32_t idx = 0; idx < selected.size(); ++idx) {
        PooledDevice dev{};
        dev.pool_index = idx;
        dev.physical_device = selected[idx];
        dev.is_simulated_slice = is_simulated;

        vkGetPhysicalDeviceProperties(dev.physical_device, &dev.properties);
        vkGetPhysicalDeviceMemoryProperties(dev.physical_device, &dev.memory_properties);
        VkPhysicalDeviceFeatures feats{};
        vkGetPhysicalDeviceFeatures(dev.physical_device, &feats);
        dev.supports_sparse_binding = (feats.sparseBinding == VK_TRUE);

        dev.is_amd_gfx803 = is_amd_gfx803_device(dev.properties.vendorID, dev.properties.deviceID);

        uint64_t raw_vram = compute_device_local_vram(dev.memory_properties);
        if (override_vram_mb > 0) {
            dev.vram_total_bytes = override_vram_mb * 1024ULL * 1024ULL;
        } else if (is_simulated) {
            dev.vram_total_bytes = std::max<uint64_t>(
                64ULL * 1024ULL * 1024ULL,
                raw_vram / selected.size()
            );
        } else {
            dev.vram_total_bytes = raw_vram;
        }

        // Safe single-allocation upper bound (respecting driver & gfx803 limits)
        uint64_t max_buf = dev.properties.limits.maxStorageBufferRange;
        if (max_buf == 0) {
            max_buf = 1024ULL * 1024ULL * 1024ULL; // 1 GiB conservative fallback
        }
        dev.max_allocation_bytes = std::min<uint64_t>(
            dev.vram_total_bytes,
            std::max<uint64_t>(max_buf, 256ULL * 1024ULL * 1024ULL)
        );
        if (dev.is_amd_gfx803) {
            // RADV on gfx803 handles chunks <= 4 GiB cleanly without VM page-table stalls
            dev.max_allocation_bytes = std::min<uint64_t>(
                dev.max_allocation_bytes,
                4ULL * 1024ULL * 1024ULL * 1024ULL
            );
        }

        // Inspect queue families: pick compute queue + dedicated transfer queue if available
        uint32_t qf_count = 0;
        vkGetPhysicalDeviceQueueFamilyProperties(dev.physical_device, &qf_count, nullptr);
        std::vector<VkQueueFamilyProperties> qfs(qf_count);
        vkGetPhysicalDeviceQueueFamilyProperties(dev.physical_device, &qf_count, qfs.data());

        for (uint32_t q = 0; q < qf_count; ++q) {
            const auto flags = qfs[q].queueFlags;
            if ((flags & VK_QUEUE_COMPUTE_BIT) && dev.compute_queue_family == UINT32_MAX) {
                dev.compute_queue_family = q;
            }
            // Prefer dedicated async DMA transfer queue (TRANSFER without GRAPHICS/COMPUTE)
            if ((flags & VK_QUEUE_TRANSFER_BIT) &&
                !(flags & VK_QUEUE_GRAPHICS_BIT) &&
                !(flags & VK_QUEUE_COMPUTE_BIT) &&
                dev.transfer_queue_family == UINT32_MAX) {
                dev.transfer_queue_family = q;
                dev.has_dedicated_transfer_queue = true;
            }
        }
        if (dev.compute_queue_family == UINT32_MAX) {
            if (out_error) *out_error = "Physical device lacks a compute queue family";
            shutdown();
            return VK_ERROR_FEATURE_NOT_PRESENT;
        }
        if (dev.transfer_queue_family == UINT32_MAX) {
            dev.transfer_queue_family = dev.compute_queue_family;
            dev.has_dedicated_transfer_queue = false;
        }

        // Inspect supported device extensions (dma-buf, external memory fd, timeline semaphore)
        uint32_t ext_count = 0;
        vkEnumerateDeviceExtensionProperties(dev.physical_device, nullptr, &ext_count, nullptr);
        std::vector<VkExtensionProperties> exts(ext_count);
        vkEnumerateDeviceExtensionProperties(dev.physical_device, nullptr, &ext_count, exts.data());

        auto has_ext = [&](const char* name) {
            for (const auto& e : exts) {
                if (std::strcmp(e.extensionName, name) == 0) return true;
            }
            return false;
        };

        std::vector<const char*> enabled_exts;
        if (enable_dmabuf_p2p &&
            has_ext(VK_KHR_EXTERNAL_MEMORY_EXTENSION_NAME) &&
            has_ext(VK_KHR_EXTERNAL_MEMORY_FD_EXTENSION_NAME)) {
            enabled_exts.push_back(VK_KHR_EXTERNAL_MEMORY_EXTENSION_NAME);
            enabled_exts.push_back(VK_KHR_EXTERNAL_MEMORY_FD_EXTENSION_NAME);
            dev.supports_external_memory_fd = true;
            if (has_ext(VK_EXT_EXTERNAL_MEMORY_DMA_BUF_EXTENSION_NAME)) {
                enabled_exts.push_back(VK_EXT_EXTERNAL_MEMORY_DMA_BUF_EXTENSION_NAME);
                dev.supports_dmabuf_p2p = true;
            }
        }
        if (dev.properties.apiVersion >= VK_API_VERSION_1_2 ||
            has_ext(VK_KHR_TIMELINE_SEMAPHORE_EXTENSION_NAME)) {
            dev.supports_timeline_semaphore = true;
        }

        // Build queue create infos
        std::set<uint32_t> unique_qfs = { dev.compute_queue_family, dev.transfer_queue_family };
        std::vector<VkDeviceQueueCreateInfo> queue_infos;
        float queue_priority = 1.0f;
        for (uint32_t qf : unique_qfs) {
            VkDeviceQueueCreateInfo qci{};
            qci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
            qci.queueFamilyIndex = qf;
            qci.queueCount = 1;
            qci.pQueuePriorities = &queue_priority;
            queue_infos.push_back(qci);
        }

        VkDeviceCreateInfo dci{};
        dci.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
        dci.queueCreateInfoCount = static_cast<uint32_t>(queue_infos.size());
        dci.pQueueCreateInfos = queue_infos.data();
        dci.enabledExtensionCount = static_cast<uint32_t>(enabled_exts.size());
        dci.ppEnabledExtensionNames = enabled_exts.empty() ? nullptr : enabled_exts.data();

        res = vkCreateDevice(dev.physical_device, &dci, nullptr, &dev.device);
        if (res != VK_SUCCESS) {
            if (out_error) *out_error = "vkCreateDevice failed for pool device " + std::to_string(idx);
            shutdown();
            return res;
        }

        vkGetDeviceQueue(dev.device, dev.compute_queue_family, 0, &dev.compute_queue);
        vkGetDeviceQueue(dev.device, dev.transfer_queue_family, 0, &dev.transfer_queue);

        if (dev.supports_external_memory_fd) {
            dev.pfn_get_memory_fd = reinterpret_cast<PFN_vkGetMemoryFdKHR>(
                vkGetDeviceProcAddr(dev.device, "vkGetMemoryFdKHR")
            );
        }

        dev.compute_mutex = std::make_unique<std::mutex>();
        dev.transfer_mutex = std::make_unique<std::mutex>();

        // Create command pools
        VkCommandPoolCreateInfo cpci{};
        cpci.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
        cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
        cpci.queueFamilyIndex = dev.compute_queue_family;
        res = vkCreateCommandPool(dev.device, &cpci, nullptr, &dev.compute_cmd_pool);
        if (res != VK_SUCCESS) {
            if (out_error) *out_error = "vkCreateCommandPool (compute) failed";
            shutdown();
            return res;
        }

        cpci.queueFamilyIndex = dev.transfer_queue_family;
        res = vkCreateCommandPool(dev.device, &cpci, nullptr, &dev.transfer_cmd_pool);
        if (res != VK_SUCCESS) {
            if (out_error) *out_error = "vkCreateCommandPool (transfer) failed";
            shutdown();
            return res;
        }

        // Resolve canonical memory type indices
        dev.device_local_mem_type = find_memory_type(
            dev.memory_properties, ~0u, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0
        );
        if (dev.device_local_mem_type == UINT32_MAX) {
            dev.device_local_mem_type = find_memory_type(
                dev.memory_properties, ~0u, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, 0
            );
        }

        dev.host_visible_coherent_mem_type = find_memory_type(
            dev.memory_properties,
            ~0u,
            VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
            VK_MEMORY_PROPERTY_HOST_CACHED_BIT
        );
        if (dev.host_visible_coherent_mem_type == UINT32_MAX) {
            dev.host_visible_coherent_mem_type = find_memory_type(
                dev.memory_properties,
                ~0u,
                VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                0
            );
        }

        dev.host_cached_mem_type = find_memory_type(
            dev.memory_properties,
            ~0u,
            VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_CACHED_BIT,
            VK_MEMORY_PROPERTY_HOST_COHERENT_BIT
        );

        devices_.push_back(std::move(dev));
    }

    return VK_SUCCESS;
}

void DeviceManager::shutdown() {
    for (auto& dev : devices_) {
        if (dev.device != VK_NULL_HANDLE) {
            vkDeviceWaitIdle(dev.device);
            if (dev.transfer_cmd_pool != VK_NULL_HANDLE) {
                vkDestroyCommandPool(dev.device, dev.transfer_cmd_pool, nullptr);
            }
            if (dev.compute_cmd_pool != VK_NULL_HANDLE) {
                vkDestroyCommandPool(dev.device, dev.compute_cmd_pool, nullptr);
            }
            vkDestroyDevice(dev.device, nullptr);
            dev.device = VK_NULL_HANDLE;
        }
    }
    devices_.clear();

    if (owns_instance_ && instance_ != VK_NULL_HANDLE) {
        vkDestroyInstance(instance_, nullptr);
    }
    instance_ = VK_NULL_HANDLE;
    owns_instance_ = false;
}

uint64_t DeviceManager::total_vram_bytes() const {
    uint64_t sum = 0;
    for (const auto& d : devices_) {
        sum += d.vram_total_bytes;
    }
    return sum;
}

uint64_t DeviceManager::intersected_max_allocation_bytes() const {
    if (devices_.empty()) return 0;
    uint64_t min_alloc = std::numeric_limits<uint64_t>::max();
    for (const auto& d : devices_) {
        min_alloc = std::min(min_alloc, d.max_allocation_bytes);
    }
    return min_alloc;
}

} // namespace vkpool
