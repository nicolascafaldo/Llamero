#pragma once

#include <vulkan/vulkan.h>

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace vkpool {

/**
 * Represents one physical Vulkan GPU participating in the unified memory pool
 * (or a simulated slice in single-GPU CI/devbox testing).
 */
struct PooledDevice {
    uint32_t pool_index = 0;
    VkPhysicalDevice physical_device = VK_NULL_HANDLE;
    VkDevice device = VK_NULL_HANDLE;

    VkPhysicalDeviceProperties properties{};
    VkPhysicalDeviceMemoryProperties memory_properties{};

    uint32_t compute_queue_family = UINT32_MAX;
    uint32_t transfer_queue_family = UINT32_MAX;
    VkQueue compute_queue = VK_NULL_HANDLE;
    VkQueue transfer_queue = VK_NULL_HANDLE;
    bool has_dedicated_transfer_queue = false;

    VkCommandPool compute_cmd_pool = VK_NULL_HANDLE;
    VkCommandPool transfer_cmd_pool = VK_NULL_HANDLE;

    // Mutexes protecting queue submission & command pool allocation per device
    std::unique_ptr<std::mutex> compute_mutex;
    std::unique_ptr<std::mutex> transfer_mutex;

    // Memory type indices
    uint32_t device_local_mem_type = UINT32_MAX;
    uint32_t host_visible_coherent_mem_type = UINT32_MAX;
    uint32_t host_cached_mem_type = UINT32_MAX;

    // VRAM & capability metadata
    uint64_t vram_total_bytes = 0;
    uint64_t max_allocation_bytes = 0;
    bool supports_dmabuf_p2p = false;
    bool supports_external_memory_fd = false;
    bool supports_timeline_semaphore = false;
    bool supports_sparse_binding = false;
    bool is_amd_gfx803 = false;
    bool is_simulated_slice = false;
    PFN_vkGetMemoryFdKHR pfn_get_memory_fd = nullptr;

    std::string display_name() const { return std::string(properties.deviceName); }
    const char* vendor_name() const {
        switch (properties.vendorID) {
            case 0x1002: return "AMD";
            case 0x10DE: return "NVIDIA";
            case 0x8086: return "Intel";
            case 0x10005: return "Mesa/Lavapipe";
            default: return "Other";
        }
    }
};

/**
 * Discovers discrete Vulkan GPUs on Linux, intersects compute capabilities,
 * detects AMD gfx803/RADV quirks, and initializes logical devices + dedicated
 * compute & DMA transfer queues for each pooled GPU.
 */
class DeviceManager {
public:
    DeviceManager() = default;
    ~DeviceManager();

    DeviceManager(const DeviceManager&) = delete;
    DeviceManager& operator=(const DeviceManager&) = delete;

    /**
     * Initialize Vulkan instance and discover/open all eligible GPUs.
     * If `external_instance` is non-null, borrows it (used by the Vulkan layer);
     * otherwise creates and owns a dedicated VkInstance.
     */
    VkResult initialize(
        VkInstance external_instance,
        uint32_t simulate_multi_gpu_count,
        bool enable_dmabuf_p2p,
        std::string* out_error = nullptr
    );

    void shutdown();

    VkInstance instance() const { return instance_; }
    uint32_t device_count() const { return static_cast<uint32_t>(devices_.size()); }
    PooledDevice& device(uint32_t index) { return devices_.at(index); }
    const PooledDevice& device(uint32_t index) const { return devices_.at(index); }
    const std::vector<PooledDevice>& devices() const { return devices_; }

    /** Sum of DEVICE_LOCAL VRAM across all pooled GPUs. */
    uint64_t total_vram_bytes() const;

    /** Safe single-allocation upper bound across the pool. */
    uint64_t intersected_max_allocation_bytes() const;

    /** Find a memory type index matching required flags on a given physical device. */
    static uint32_t find_memory_type(
        const VkPhysicalDeviceMemoryProperties& mem_props,
        uint32_t type_filter,
        VkMemoryPropertyFlags required_flags,
        VkMemoryPropertyFlags preferred_flags = 0
    );

private:
    bool owns_instance_ = false;
    VkInstance instance_ = VK_NULL_HANDLE;
    std::vector<PooledDevice> devices_;
};

} // namespace vkpool
