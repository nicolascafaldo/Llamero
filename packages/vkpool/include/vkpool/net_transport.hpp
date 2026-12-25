#pragma once

#include "vkpool/vkpool.h"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <string>
#include <thread>
#include <vector>

namespace vkpool {

/**
 * Tier 4C: Networked Multi-Machine GPU Pooling Transport (TCP / RDMA-ready)
 *
 * Exposes a remote Linux machine's Vulkan GPU pool over TCP (TCP_NODELAY +
 * large socket buffers) so homelab nodes can pool VRAM across machines.
 */
class NetPoolServer {
public:
    explicit NetPoolServer(vkpool_context_t ctx);
    ~NetPoolServer();

    NetPoolServer(const NetPoolServer&) = delete;
    NetPoolServer& operator=(const NetPoolServer&) = delete;

    /** Start listening on `bind_addr`:`port` (use port=0 for ephemeral OS port). */
    bool start(const std::string& bind_addr, uint16_t port);
    void stop();

    uint16_t bound_port() const { return bound_port_; }
    bool is_running() const { return running_.load(std::memory_order_relaxed); }

private:
    void accept_loop();
    void handle_client(int client_fd);

    vkpool_context_t ctx_ = nullptr;
    int listen_fd_ = -1;
    uint16_t bound_port_ = 0;
    std::atomic<bool> running_{false};
    std::thread accept_thread_;
};

class NetPoolClient {
public:
    NetPoolClient() = default;
    ~NetPoolClient();

    NetPoolClient(const NetPoolClient&) = delete;
    NetPoolClient& operator=(const NetPoolClient&) = delete;

    bool connect_to(const std::string& host, uint16_t port);
    void disconnect();
    bool is_connected() const { return sock_fd_ >= 0; }

    bool ping(uint32_t* out_device_count, uint64_t* out_total_vram_bytes);
    vkpool_result_t alloc_buffer(size_t size_bytes, vkpool_buffer_hint_t hint, vkpool_buffer_id_t* out_id);
    vkpool_result_t free_buffer(vkpool_buffer_id_t id);
    vkpool_result_t upload(vkpool_buffer_id_t id, const void* src, size_t size_bytes, size_t dst_offset);
    vkpool_result_t download(vkpool_buffer_id_t id, void* dst, size_t size_bytes, size_t src_offset);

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

private:
    int sock_fd_ = -1;
};

} // namespace vkpool
