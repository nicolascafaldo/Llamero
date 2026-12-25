#include "vkpool/transfer_engine.hpp"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <unistd.h>

namespace vkpool {

TransferEngine::~TransferEngine() {
    shutdown();
}

VkResult TransferEngine::initialize(
    DeviceManager* devices,
    size_t staging_chunk_bytes,
    uint32_t staging_ring_depth,
    bool enable_dmabuf_p2p
) {
    shutdown();
    devices_ = devices;
    chunk_bytes_ = std::max<size_t>(staging_chunk_bytes, 64ULL * 1024ULL);
    ring_depth_ = std::clamp<uint32_t>(staging_ring_depth, 2u, 8u);
    enable_dmabuf_p2p_ = enable_dmabuf_p2p;

    if (!devices_ || devices_->device_count() == 0) {
        return VK_ERROR_INITIALIZATION_FAILED;
    }

    const size_t n = devices_->device_count();
    p2p_channels_.clear();
    p2p_channels_.resize(n * n);
    for (uint32_t s = 0; s < n; ++s) {
        for (uint32_t d = 0; d < n; ++d) {
            auto& ch = p2p_channels_[static_cast<size_t>(s) * n + d];
            ch.src_device = s;
            ch.dst_device = d;
            ch.mutex = std::make_unique<std::mutex>();
        }
    }

    rings_.resize(n);
    for (uint32_t i = 0; i < devices_->device_count(); ++i) {
        VkResult res = create_staging_ring(i);
        if (res != VK_SUCCESS) {
            shutdown();
            return res;
        }
    }
    return VK_SUCCESS;
}

VkResult TransferEngine::create_staging_ring(uint32_t device_idx) {
    auto& dev = devices_->device(device_idx);
    auto& ring = rings_[device_idx];
    ring.device_index = device_idx;
    ring.mutex = std::make_unique<std::mutex>();
    ring.slots.resize(ring_depth_);

    // Cap staging chunk to 1/16th of device budget so small simulated test budgets work cleanly
    const size_t effective_chunk = std::min<size_t>(
        chunk_bytes_,
        std::max<size_t>(256ULL * 1024ULL, static_cast<size_t>(dev.vram_total_bytes / 16ULL))
    );
    if (effective_chunk < chunk_bytes_) {
        chunk_bytes_ = effective_chunk;
    }

    for (uint32_t s = 0; s < ring_depth_; ++s) {
        auto& slot = ring.slots[s];

        VkBufferCreateInfo bci{};
        bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
        bci.size = chunk_bytes_;
        bci.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
        bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

        VkResult res = vkCreateBuffer(dev.device, &bci, nullptr, &slot.buffer);
        if (res != VK_SUCCESS) return res;

        VkMemoryRequirements req{};
        vkGetBufferMemoryRequirements(dev.device, slot.buffer, &req);

        uint32_t mem_type = DeviceManager::find_memory_type(
            dev.memory_properties,
            req.memoryTypeBits,
            VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
            VK_MEMORY_PROPERTY_HOST_CACHED_BIT
        );
        if (mem_type == UINT32_MAX) {
            mem_type = DeviceManager::find_memory_type(
                dev.memory_properties,
                req.memoryTypeBits,
                VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                0
            );
        }
        if (mem_type == UINT32_MAX) return VK_ERROR_OUT_OF_HOST_MEMORY;

        VkMemoryAllocateInfo mai{};
        mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
        mai.allocationSize = req.size;
        mai.memoryTypeIndex = mem_type;

        res = vkAllocateMemory(dev.device, &mai, nullptr, &slot.memory);
        if (res != VK_SUCCESS) return res;

        res = vkBindBufferMemory(dev.device, slot.buffer, slot.memory, 0);
        if (res != VK_SUCCESS) return res;

        // Persistently map pinned host-visible staging memory
        res = vkMapMemory(dev.device, slot.memory, 0, chunk_bytes_, 0, &slot.mapped);
        if (res != VK_SUCCESS) return res;

        VkCommandBufferAllocateInfo cbai{};
        cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
        cbai.commandPool = dev.transfer_cmd_pool;
        cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
        cbai.commandBufferCount = 1;

        {
            std::lock_guard<std::mutex> lock(*dev.transfer_mutex);
            res = vkAllocateCommandBuffers(dev.device, &cbai, &slot.cmd);
        }
        if (res != VK_SUCCESS) return res;

        VkFenceCreateInfo fci{};
        fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
        fci.flags = VK_FENCE_CREATE_SIGNALED_BIT;
        res = vkCreateFence(dev.device, &fci, nullptr, &slot.fence);
        if (res != VK_SUCCESS) return res;
    }

    return VK_SUCCESS;
}

void TransferEngine::shutdown() {
    if (!devices_) return;
    for (auto& ch : p2p_channels_) {
        if (ch.src_device < devices_->device_count()) {
            VkDevice sdev = devices_->device(ch.src_device).device;
            if (sdev != VK_NULL_HANDLE) {
                if (ch.src_buf != VK_NULL_HANDLE) vkDestroyBuffer(sdev, ch.src_buf, nullptr);
                if (ch.src_mem != VK_NULL_HANDLE) vkFreeMemory(sdev, ch.src_mem, nullptr);
            }
        }
        if (ch.dst_device < devices_->device_count()) {
            VkDevice ddev = devices_->device(ch.dst_device).device;
            if (ddev != VK_NULL_HANDLE) {
                if (ch.dst_buf != VK_NULL_HANDLE) vkDestroyBuffer(ddev, ch.dst_buf, nullptr);
                if (ch.dst_mem != VK_NULL_HANDLE) vkFreeMemory(ddev, ch.dst_mem, nullptr);
            }
        }
    }
    p2p_channels_.clear();

    for (auto& ring : rings_) {
        if (ring.device_index >= devices_->device_count()) continue;
        auto& dev = devices_->device(ring.device_index);
        if (dev.device == VK_NULL_HANDLE) continue;
        vkDeviceWaitIdle(dev.device);
        for (auto& slot : ring.slots) {
            if (slot.fence != VK_NULL_HANDLE) vkDestroyFence(dev.device, slot.fence, nullptr);
            if (slot.cmd != VK_NULL_HANDLE) {
                vkFreeCommandBuffers(dev.device, dev.transfer_cmd_pool, 1, &slot.cmd);
            }
            if (slot.mapped) vkUnmapMemory(dev.device, slot.memory);
            if (slot.buffer != VK_NULL_HANDLE) vkDestroyBuffer(dev.device, slot.buffer, nullptr);
            if (slot.memory != VK_NULL_HANDLE) vkFreeMemory(dev.device, slot.memory, nullptr);
        }
    }
    rings_.clear();
    devices_ = nullptr;
}

VkResult TransferEngine::upload_to_buffer(
    uint32_t dst_device,
    VkBuffer dst_buffer,
    size_t dst_offset,
    const void* src_host,
    size_t size_bytes
) {
    if (size_bytes == 0) return VK_SUCCESS;
    auto& dev = devices_->device(dst_device);
    auto& ring = rings_.at(dst_device);

    std::lock_guard<std::mutex> ring_lock(*ring.mutex);
    const auto* src_bytes = static_cast<const uint8_t*>(src_host);
    size_t remaining = size_bytes;
    size_t offset = 0;

    while (remaining > 0) {
        const size_t chunk = std::min(remaining, chunk_bytes_);
        auto& slot = ring.slots[ring.cursor];
        ring.cursor = (ring.cursor + 1) % ring_depth_;

        vkWaitForFences(dev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
        vkResetFences(dev.device, 1, &slot.fence);

        std::memcpy(slot.mapped, src_bytes + offset, chunk);

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        vkResetCommandBuffer(slot.cmd, 0);
        vkBeginCommandBuffer(slot.cmd, &bi);

        VkBufferCopy region{};
        region.srcOffset = 0;
        region.dstOffset = dst_offset + offset;
        region.size = chunk;
        vkCmdCopyBuffer(slot.cmd, slot.buffer, dst_buffer, 1, &region);
        vkEndCommandBuffer(slot.cmd);

        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &slot.cmd;

        {
            std::lock_guard<std::mutex> qlock(*dev.transfer_mutex);
            VkResult res = vkQueueSubmit(dev.transfer_queue, 1, &si, slot.fence);
            if (res != VK_SUCCESS) return res;
        }

        offset += chunk;
        remaining -= chunk;
    }

    // Wait for all in-flight ring slots on this device so data is visible to compute
    std::vector<VkFence> fences;
    fences.reserve(ring.slots.size());
    for (const auto& slot : ring.slots) fences.push_back(slot.fence);
    return vkWaitForFences(dev.device, static_cast<uint32_t>(fences.size()), fences.data(), VK_TRUE, UINT64_MAX);
}

VkResult TransferEngine::download_from_buffer(
    uint32_t src_device,
    VkBuffer src_buffer,
    size_t src_offset,
    void* dst_host,
    size_t size_bytes
) {
    if (size_bytes == 0) return VK_SUCCESS;
    auto& dev = devices_->device(src_device);
    auto& ring = rings_.at(src_device);

    std::lock_guard<std::mutex> ring_lock(*ring.mutex);
    auto* dst_bytes = static_cast<uint8_t*>(dst_host);

    struct InFlight {
        uint32_t slot_idx;
        size_t offset;
        size_t size;
    };
    std::vector<InFlight> inflight;
    inflight.reserve(ring_depth_);

    size_t launched = 0;
    size_t completed = 0;

    auto launch_chunk = [&](size_t off, size_t sz) -> VkResult {
        const uint32_t sidx = ring.cursor;
        ring.cursor = (ring.cursor + 1) % ring_depth_;
        auto& slot = ring.slots[sidx];

        vkWaitForFences(dev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
        vkResetFences(dev.device, 1, &slot.fence);

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        vkResetCommandBuffer(slot.cmd, 0);
        vkBeginCommandBuffer(slot.cmd, &bi);

        VkBufferCopy region{};
        region.srcOffset = src_offset + off;
        region.dstOffset = 0;
        region.size = sz;
        vkCmdCopyBuffer(slot.cmd, src_buffer, slot.buffer, 1, &region);
        vkEndCommandBuffer(slot.cmd);

        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &slot.cmd;

        {
            std::lock_guard<std::mutex> qlock(*dev.transfer_mutex);
            VkResult res = vkQueueSubmit(dev.transfer_queue, 1, &si, slot.fence);
            if (res != VK_SUCCESS) return res;
        }
        inflight.push_back(InFlight{ sidx, off, sz });
        return VK_SUCCESS;
    };

    // Prime pipeline with up to 2 chunks
    while (launched < size_bytes && inflight.size() < std::min<uint32_t>(2u, ring_depth_)) {
        const size_t chunk = std::min(size_bytes - launched, chunk_bytes_);
        VkResult res = launch_chunk(launched, chunk);
        if (res != VK_SUCCESS) return res;
        launched += chunk;
    }

    size_t head = 0;
    while (completed < size_bytes) {
        const InFlight cur = inflight[head++];
        auto& slot = ring.slots[cur.slot_idx];
        vkWaitForFences(dev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
        std::memcpy(dst_bytes + cur.offset, slot.mapped, cur.size);
        completed += cur.size;

        if (launched < size_bytes) {
            const size_t chunk = std::min(size_bytes - launched, chunk_bytes_);
            VkResult res = launch_chunk(launched, chunk);
            if (res != VK_SUCCESS) return res;
            launched += chunk;
        }
    }

    return VK_SUCCESS;
}

VkResult TransferEngine::copy_same_device(
    uint32_t device_idx,
    VkBuffer src_buffer,
    size_t src_offset,
    VkBuffer dst_buffer,
    size_t dst_offset,
    size_t size_bytes
) {
    if (size_bytes == 0) return VK_SUCCESS;
    auto& dev = devices_->device(device_idx);
    auto& ring = rings_.at(device_idx);

    std::lock_guard<std::mutex> ring_lock(*ring.mutex);
    auto& slot = ring.slots[ring.cursor];
    ring.cursor = (ring.cursor + 1) % ring_depth_;

    vkWaitForFences(dev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
    vkResetFences(dev.device, 1, &slot.fence);

    VkCommandBufferBeginInfo bi{};
    bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    vkResetCommandBuffer(slot.cmd, 0);
    vkBeginCommandBuffer(slot.cmd, &bi);

    VkBufferCopy region{};
    region.srcOffset = src_offset;
    region.dstOffset = dst_offset;
    region.size = size_bytes;
    vkCmdCopyBuffer(slot.cmd, src_buffer, dst_buffer, 1, &region);
    vkEndCommandBuffer(slot.cmd);

    VkSubmitInfo si{};
    si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
    si.commandBufferCount = 1;
    si.pCommandBuffers = &slot.cmd;

    {
        std::lock_guard<std::mutex> qlock(*dev.transfer_mutex);
        VkResult res = vkQueueSubmit(dev.transfer_queue, 1, &si, slot.fence);
        if (res != VK_SUCCESS) return res;
    }

    return vkWaitForFences(dev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
}

bool TransferEngine::ensure_dmabuf_channel_locked(DmabufPeerChannel& ch) {
    if (ch.attempted) return ch.supported;
    ch.attempted = true;
    ch.supported = false;

    auto& sdev = devices_->device(ch.src_device);
    auto& ddev = devices_->device(ch.dst_device);
    if (!sdev.supports_dmabuf_p2p || !ddev.supports_dmabuf_p2p || !sdev.pfn_get_memory_fd) {
        return false;
    }

    constexpr VkExternalMemoryHandleTypeFlagBits kHandleType =
        VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT;

    const size_t cap = chunk_bytes_;
    VkExternalMemoryBufferCreateInfo ext_bci{};
    ext_bci.sType = VK_STRUCTURE_TYPE_EXTERNAL_MEMORY_BUFFER_CREATE_INFO;
    ext_bci.handleTypes = kHandleType;

    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.pNext = &ext_bci;
    bci.size = cap;
    bci.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

    int dmabuf_fd = -1;
    bool fd_transferred = false;

    auto abort_init = [&]() {
        if (ch.dst_buf != VK_NULL_HANDLE) {
            vkDestroyBuffer(ddev.device, ch.dst_buf, nullptr);
            ch.dst_buf = VK_NULL_HANDLE;
        }
        if (ch.dst_mem != VK_NULL_HANDLE) {
            vkFreeMemory(ddev.device, ch.dst_mem, nullptr);
            ch.dst_mem = VK_NULL_HANDLE;
        }
        if (dmabuf_fd >= 0 && !fd_transferred) close(dmabuf_fd);
        if (ch.src_buf != VK_NULL_HANDLE) {
            vkDestroyBuffer(sdev.device, ch.src_buf, nullptr);
            ch.src_buf = VK_NULL_HANDLE;
        }
        if (ch.src_mem != VK_NULL_HANDLE) {
            vkFreeMemory(sdev.device, ch.src_mem, nullptr);
            ch.src_mem = VK_NULL_HANDLE;
        }
        return false;
    };

    if (vkCreateBuffer(sdev.device, &bci, nullptr, &ch.src_buf) != VK_SUCCESS) return abort_init();

    VkMemoryRequirements src_req{};
    vkGetBufferMemoryRequirements(sdev.device, ch.src_buf, &src_req);
    uint32_t src_mem_type = DeviceManager::find_memory_type(
        sdev.memory_properties, src_req.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0
    );
    if (src_mem_type == UINT32_MAX) return abort_init();

    VkExportMemoryAllocateInfo export_ai{};
    export_ai.sType = VK_STRUCTURE_TYPE_EXPORT_MEMORY_ALLOCATE_INFO;
    export_ai.handleTypes = kHandleType;

    VkMemoryAllocateInfo src_mai{};
    src_mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    src_mai.pNext = &export_ai;
    src_mai.allocationSize = src_req.size;
    src_mai.memoryTypeIndex = src_mem_type;

    if (vkAllocateMemory(sdev.device, &src_mai, nullptr, &ch.src_mem) != VK_SUCCESS ||
        vkBindBufferMemory(sdev.device, ch.src_buf, ch.src_mem, 0) != VK_SUCCESS) {
        return abort_init();
    }

    VkMemoryGetFdInfoKHR get_fd{};
    get_fd.sType = VK_STRUCTURE_TYPE_MEMORY_GET_FD_INFO_KHR;
    get_fd.memory = ch.src_mem;
    get_fd.handleType = kHandleType;
    if (sdev.pfn_get_memory_fd(sdev.device, &get_fd, &dmabuf_fd) != VK_SUCCESS || dmabuf_fd < 0) {
        return abort_init();
    }

    if (vkCreateBuffer(ddev.device, &bci, nullptr, &ch.dst_buf) != VK_SUCCESS) return abort_init();

    VkMemoryRequirements dst_req{};
    vkGetBufferMemoryRequirements(ddev.device, ch.dst_buf, &dst_req);
    uint32_t dst_mem_type = DeviceManager::find_memory_type(
        ddev.memory_properties, dst_req.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0
    );
    if (dst_mem_type == UINT32_MAX) {
        dst_mem_type = DeviceManager::find_memory_type(ddev.memory_properties, dst_req.memoryTypeBits, 0, 0);
    }
    if (dst_mem_type == UINT32_MAX) return abort_init();

    VkImportMemoryFdInfoKHR import_fd{};
    import_fd.sType = VK_STRUCTURE_TYPE_IMPORT_MEMORY_FD_INFO_KHR;
    import_fd.handleType = kHandleType;
    import_fd.fd = dmabuf_fd;

    VkMemoryAllocateInfo dst_mai{};
    dst_mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    dst_mai.pNext = &import_fd;
    dst_mai.allocationSize = std::max(src_req.size, dst_req.size);
    dst_mai.memoryTypeIndex = dst_mem_type;

    if (vkAllocateMemory(ddev.device, &dst_mai, nullptr, &ch.dst_mem) != VK_SUCCESS) {
        return abort_init();
    }
    fd_transferred = true;

    if (vkBindBufferMemory(ddev.device, ch.dst_buf, ch.dst_mem, 0) != VK_SUCCESS) {
        return abort_init();
    }

    ch.capacity_bytes = cap;
    ch.supported = true;
    return true;
}

bool TransferEngine::try_copy_dmabuf_p2p(
    uint32_t src_device,
    VkBuffer src_buffer,
    size_t src_offset,
    uint32_t dst_device,
    VkBuffer dst_buffer,
    size_t dst_offset,
    size_t size_bytes
) {
    if (!enable_dmabuf_p2p_ || !devices_) return false;
    const uint32_t n = devices_->device_count();
    if (src_device >= n || dst_device >= n || src_device == dst_device) return false;

    const size_t pair_idx = static_cast<size_t>(src_device) * n + dst_device;
    if (pair_idx >= p2p_channels_.size()) return false;

    auto& ch = p2p_channels_[pair_idx];
    std::lock_guard<std::mutex> lock(*ch.mutex);
    if (!ensure_dmabuf_channel_locked(ch)) {
        return false;
    }

    const auto t0 = std::chrono::steady_clock::now();
    size_t copied = 0;
    while (copied < size_bytes) {
        const size_t chunk = std::min(size_bytes - copied, ch.capacity_bytes);
        if (copy_same_device(src_device, src_buffer, src_offset + copied, ch.src_buf, 0, chunk) != VK_SUCCESS ||
            copy_same_device(dst_device, ch.dst_buf, 0, dst_buffer, dst_offset + copied, chunk) != VK_SUCCESS) {
            ch.supported = false;
            return false;
        }
        copied += chunk;
    }

    const auto t1 = std::chrono::steady_clock::now();
    const uint64_t elapsed_ns = static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::nanoseconds>(t1 - t0).count()
    );
    cross_gpu_transfers_.fetch_add(1, std::memory_order_relaxed);
    cross_gpu_bytes_.fetch_add(size_bytes, std::memory_order_relaxed);
    dmabuf_p2p_transfers_.fetch_add(1, std::memory_order_relaxed);
    total_transfer_ns_.fetch_add(elapsed_ns, std::memory_order_relaxed);
    return true;
}

VkResult TransferEngine::copy_cross_device(
    uint32_t src_device,
    VkBuffer src_buffer,
    size_t src_offset,
    uint32_t dst_device,
    VkBuffer dst_buffer,
    size_t dst_offset,
    size_t size_bytes
) {
    if (size_bytes == 0) return VK_SUCCESS;
    if (src_device == dst_device) {
        return copy_same_device(src_device, src_buffer, src_offset, dst_buffer, dst_offset, size_bytes);
    }

    // Fast path: Linux dma-buf P2P when supported by both GPUs & PCIe topology
    if (try_copy_dmabuf_p2p(src_device, src_buffer, src_offset, dst_device, dst_buffer, dst_offset, size_bytes)) {
        return VK_SUCCESS;
    }

    const auto t0 = std::chrono::steady_clock::now();

    auto& sdev = devices_->device(src_device);
    auto& ddev = devices_->device(dst_device);
    auto& sring = rings_.at(src_device);
    auto& dring = rings_.at(dst_device);

    // Lock rings in canonical order to prevent deadlocks on concurrent bidirectional transfers
    std::unique_lock<std::mutex> lock_a(src_device < dst_device ? *sring.mutex : *dring.mutex);
    std::unique_lock<std::mutex> lock_b(src_device < dst_device ? *dring.mutex : *sring.mutex);

    // Pipelined double/multi-buffered transfer:
    // While chunk k+1 is downloading from src_device -> pinned RAM,
    // chunk k is copied into dst_device's pinned staging buffer and DMA-uploaded to dst_device.
    struct PendingChunk {
        uint32_t src_slot_idx = 0;
        size_t offset = 0;
        size_t size = 0;
    };

    std::vector<PendingChunk> pipeline;
    pipeline.reserve(ring_depth_);

    size_t launched = 0;
    size_t completed = 0;

    auto launch_src_download = [&](size_t off, size_t sz) -> VkResult {
        uint32_t sidx = sring.cursor;
        sring.cursor = (sring.cursor + 1) % ring_depth_;
        auto& slot = sring.slots[sidx];

        vkWaitForFences(sdev.device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
        vkResetFences(sdev.device, 1, &slot.fence);

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        vkResetCommandBuffer(slot.cmd, 0);
        vkBeginCommandBuffer(slot.cmd, &bi);

        VkBufferCopy region{};
        region.srcOffset = src_offset + off;
        region.dstOffset = 0;
        region.size = sz;
        vkCmdCopyBuffer(slot.cmd, src_buffer, slot.buffer, 1, &region);
        vkEndCommandBuffer(slot.cmd);

        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &slot.cmd;

        {
            std::lock_guard<std::mutex> qlock(*sdev.transfer_mutex);
            VkResult res = vkQueueSubmit(sdev.transfer_queue, 1, &si, slot.fence);
            if (res != VK_SUCCESS) return res;
        }
        pipeline.push_back(PendingChunk{ sidx, off, sz });
        return VK_SUCCESS;
    };

    auto retire_to_dst = [&](const PendingChunk& pc) -> VkResult {
        auto& sslot = sring.slots[pc.src_slot_idx];
        vkWaitForFences(sdev.device, 1, &sslot.fence, VK_TRUE, UINT64_MAX);

        uint32_t didx = dring.cursor;
        dring.cursor = (dring.cursor + 1) % ring_depth_;
        auto& dslot = dring.slots[didx];

        vkWaitForFences(ddev.device, 1, &dslot.fence, VK_TRUE, UINT64_MAX);
        vkResetFences(ddev.device, 1, &dslot.fence);

        // Host RAM copy between pinned staging rings (runs at DDR4/DDR5 bandwidth, ~40-100 GB/s)
        std::memcpy(dslot.mapped, sslot.mapped, pc.size);

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        vkResetCommandBuffer(dslot.cmd, 0);
        vkBeginCommandBuffer(dslot.cmd, &bi);

        VkBufferCopy region{};
        region.srcOffset = 0;
        region.dstOffset = dst_offset + pc.offset;
        region.size = pc.size;
        vkCmdCopyBuffer(dslot.cmd, dslot.buffer, dst_buffer, 1, &region);
        vkEndCommandBuffer(dslot.cmd);

        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &dslot.cmd;

        {
            std::lock_guard<std::mutex> qlock(*ddev.transfer_mutex);
            return vkQueueSubmit(ddev.transfer_queue, 1, &si, dslot.fence);
        }
    };

    // Prime pipeline with up to 2 chunks
    while (launched < size_bytes && pipeline.size() < std::min<uint32_t>(2u, ring_depth_)) {
        const size_t sz = std::min(size_bytes - launched, chunk_bytes_);
        VkResult res = launch_src_download(launched, sz);
        if (res != VK_SUCCESS) return res;
        launched += sz;
    }

    size_t head = 0;
    while (completed < size_bytes) {
        const PendingChunk pc = pipeline[head++];
        VkResult res = retire_to_dst(pc);
        if (res != VK_SUCCESS) return res;
        completed += pc.size;

        if (launched < size_bytes) {
            const size_t sz = std::min(size_bytes - launched, chunk_bytes_);
            res = launch_src_download(launched, sz);
            if (res != VK_SUCCESS) return res;
            launched += sz;
        }
    }

    // Ensure all destination uploads have completed before returning
    std::vector<VkFence> dfences;
    dfences.reserve(dring.slots.size());
    for (const auto& slot : dring.slots) dfences.push_back(slot.fence);
    VkResult wait_res = vkWaitForFences(
        ddev.device, static_cast<uint32_t>(dfences.size()), dfences.data(), VK_TRUE, UINT64_MAX
    );

    const auto t1 = std::chrono::steady_clock::now();
    const uint64_t elapsed_ns = static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::nanoseconds>(t1 - t0).count()
    );

    cross_gpu_transfers_.fetch_add(1, std::memory_order_relaxed);
    cross_gpu_bytes_.fetch_add(size_bytes, std::memory_order_relaxed);
    host_staged_transfers_.fetch_add(1, std::memory_order_relaxed);
    total_transfer_ns_.fetch_add(elapsed_ns, std::memory_order_relaxed);

    return wait_res;
}

TransferEngine::Stats TransferEngine::stats() const {
    Stats s{};
    s.cross_gpu_transfers = cross_gpu_transfers_.load(std::memory_order_relaxed);
    s.cross_gpu_bytes = cross_gpu_bytes_.load(std::memory_order_relaxed);
    s.dmabuf_p2p_transfers = dmabuf_p2p_transfers_.load(std::memory_order_relaxed);
    s.host_staged_transfers = host_staged_transfers_.load(std::memory_order_relaxed);
    s.total_transfer_ns = total_transfer_ns_.load(std::memory_order_relaxed);
    return s;
}

} // namespace vkpool
