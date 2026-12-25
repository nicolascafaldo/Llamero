#include "vkpool/net_transport.hpp"

#include <arpa/inet.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cstring>
#include <vector>

namespace vkpool {

namespace {

constexpr uint32_t kFrameMagic = 0x4C504B56u; // 'VKPL'

enum class Opcode : uint32_t {
    Ping = 1,
    Alloc = 2,
    Free = 3,
    Upload = 4,
    Download = 5,
    DispatchSpirv = 6,
};

struct FrameHeader {
    uint32_t magic;
    uint32_t opcode;
    uint64_t payload_len;
};

void tune_socket(int fd) {
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
    int buf_sz = 4 * 1024 * 1024;
    setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &buf_sz, sizeof(buf_sz));
    setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &buf_sz, sizeof(buf_sz));
}

bool send_all(int fd, const void* data, size_t len) {
    const auto* p = static_cast<const uint8_t*>(data);
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, p + sent, len - sent, MSG_NOSIGNAL);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

bool recv_all(int fd, void* data, size_t len) {
    auto* p = static_cast<uint8_t*>(data);
    size_t recvd = 0;
    while (recvd < len) {
        ssize_t n = recv(fd, p + recvd, len - recvd, 0);
        if (n <= 0) return false;
        recvd += static_cast<size_t>(n);
    }
    return true;
}

bool send_frame(int fd, uint32_t opcode, const void* payload, uint64_t len) {
    FrameHeader hdr{ kFrameMagic, opcode, len };
    if (!send_all(fd, &hdr, sizeof(hdr))) return false;
    if (len > 0 && payload) {
        if (!send_all(fd, payload, static_cast<size_t>(len))) return false;
    }
    return true;
}

bool recv_frame(int fd, uint32_t* out_opcode, std::vector<uint8_t>* out_payload) {
    FrameHeader hdr{};
    if (!recv_all(fd, &hdr, sizeof(hdr))) return false;
    if (hdr.magic != kFrameMagic || hdr.payload_len > 512ULL * 1024ULL * 1024ULL) return false;
    out_payload->resize(static_cast<size_t>(hdr.payload_len));
    if (hdr.payload_len > 0) {
        if (!recv_all(fd, out_payload->data(), static_cast<size_t>(hdr.payload_len))) return false;
    }
    *out_opcode = hdr.opcode;
    return true;
}

template <typename T>
void append_pod(std::vector<uint8_t>& buf, const T& v) {
    const auto* p = reinterpret_cast<const uint8_t*>(&v);
    buf.insert(buf.end(), p, p + sizeof(T));
}

template <typename T>
bool read_pod(const std::vector<uint8_t>& buf, size_t& off, T* out) {
    if (off + sizeof(T) > buf.size()) return false;
    std::memcpy(out, buf.data() + off, sizeof(T));
    off += sizeof(T);
    return true;
}

} // namespace

// ---------------------------------------------------------------------------
// NetPoolServer
// ---------------------------------------------------------------------------

NetPoolServer::NetPoolServer(vkpool_context_t ctx) : ctx_(ctx) {}

NetPoolServer::~NetPoolServer() {
    stop();
}

bool NetPoolServer::start(const std::string& bind_addr, uint16_t port) {
    stop();
    if (!ctx_) return false;

    listen_fd_ = socket(AF_INET, SOCK_STREAM, 0);
    if (listen_fd_ < 0) return false;

    int reuse = 1;
    setsockopt(listen_fd_, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    if (bind_addr.empty() || bind_addr == "0.0.0.0") {
        addr.sin_addr.s_addr = INADDR_ANY;
    } else {
        if (inet_pton(AF_INET, bind_addr.c_str(), &addr.sin_addr) <= 0) {
            close(listen_fd_);
            listen_fd_ = -1;
            return false;
        }
    }

    if (bind(listen_fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0 ||
        listen(listen_fd_, 16) < 0) {
        close(listen_fd_);
        listen_fd_ = -1;
        return false;
    }

    sockaddr_in actual{};
    socklen_t alen = sizeof(actual);
    if (getsockname(listen_fd_, reinterpret_cast<sockaddr*>(&actual), &alen) == 0) {
        bound_port_ = ntohs(actual.sin_port);
    }

    running_.store(true, std::memory_order_relaxed);
    accept_thread_ = std::thread([this]() { accept_loop(); });
    return true;
}

void NetPoolServer::stop() {
    running_.store(false, std::memory_order_relaxed);
    if (listen_fd_ >= 0) {
        shutdown(listen_fd_, SHUT_RDWR);
        close(listen_fd_);
        listen_fd_ = -1;
    }
    if (accept_thread_.joinable()) {
        accept_thread_.join();
    }
}

void NetPoolServer::accept_loop() {
    while (running_.load(std::memory_order_relaxed)) {
        sockaddr_in cli{};
        socklen_t len = sizeof(cli);
        int cfd = accept(listen_fd_, reinterpret_cast<sockaddr*>(&cli), &len);
        if (cfd < 0) break;
        tune_socket(cfd);
        std::thread([this, cfd]() { handle_client(cfd); }).detach();
    }
}

void NetPoolServer::handle_client(int client_fd) {
    uint32_t op_raw = 0;
    std::vector<uint8_t> req;
    while (recv_frame(client_fd, &op_raw, &req)) {
        const auto op = static_cast<Opcode>(op_raw);
        std::vector<uint8_t> resp;
        size_t off = 0;

        if (op == Opcode::Ping) {
            vkpool_telemetry_t tel{};
            vkpool_get_telemetry(ctx_, &tel);
            append_pod(resp, tel.device_count);
            append_pod(resp, tel.total_vram_bytes);
            send_frame(client_fd, op_raw, resp.data(), resp.size());
        } else if (op == Opcode::Alloc) {
            uint64_t sz = 0;
            int32_t hint = 0;
            vkpool_buffer_id_t id = 0;
            int32_t rc = VKPOOL_ERR_INVALID_ARG;
            if (read_pod(req, off, &sz) && read_pod(req, off, &hint)) {
                rc = vkpool_buffer_alloc(ctx_, static_cast<size_t>(sz), static_cast<vkpool_buffer_hint_t>(hint), &id);
            }
            append_pod(resp, rc);
            append_pod(resp, id);
            send_frame(client_fd, op_raw, resp.data(), resp.size());
        } else if (op == Opcode::Free) {
            vkpool_buffer_id_t id = 0;
            int32_t rc = read_pod(req, off, &id) ? vkpool_buffer_free(ctx_, id) : VKPOOL_ERR_INVALID_ARG;
            append_pod(resp, rc);
            send_frame(client_fd, op_raw, resp.data(), resp.size());
        } else if (op == Opcode::Upload) {
            vkpool_buffer_id_t id = 0;
            uint64_t dst_off = 0, sz = 0;
            int32_t rc = VKPOOL_ERR_INVALID_ARG;
            if (read_pod(req, off, &id) && read_pod(req, off, &dst_off) && read_pod(req, off, &sz) &&
                off + sz <= req.size()) {
                rc = vkpool_buffer_upload(ctx_, id, req.data() + off, static_cast<size_t>(sz), static_cast<size_t>(dst_off));
            }
            append_pod(resp, rc);
            send_frame(client_fd, op_raw, resp.data(), resp.size());
        } else if (op == Opcode::Download) {
            vkpool_buffer_id_t id = 0;
            uint64_t src_off = 0, sz = 0;
            int32_t rc = VKPOOL_ERR_INVALID_ARG;
            if (read_pod(req, off, &id) && read_pod(req, off, &src_off) && read_pod(req, off, &sz)) {
                std::vector<uint8_t> tmp(static_cast<size_t>(sz));
                rc = vkpool_buffer_download(ctx_, id, tmp.data(), static_cast<size_t>(sz), static_cast<size_t>(src_off));
                append_pod(resp, rc);
                if (rc == VKPOOL_OK) {
                    resp.insert(resp.end(), tmp.begin(), tmp.end());
                }
            } else {
                append_pod(resp, rc);
            }
            send_frame(client_fd, op_raw, resp.data(), resp.size());
        } else if (op == Opcode::DispatchSpirv) {
            uint32_t gx = 1, gy = 1, gz = 1, buf_count = 0, ep_len = 0, spirv_bytes = 0, push_bytes = 0;
            int32_t rc = VKPOOL_ERR_INVALID_ARG;
            if (read_pod(req, off, &gx) && read_pod(req, off, &gy) && read_pod(req, off, &gz) &&
                read_pod(req, off, &buf_count) && read_pod(req, off, &ep_len) &&
                read_pod(req, off, &spirv_bytes) && read_pod(req, off, &push_bytes)) {
                const size_t needed =
                    buf_count * (sizeof(vkpool_buffer_id_t) + sizeof(int32_t)) + ep_len + spirv_bytes + push_bytes;
                if (off + needed <= req.size() && buf_count > 0 && ep_len > 0 && spirv_bytes > 0) {
                    std::vector<vkpool_buffer_id_t> ids(buf_count);
                    std::vector<int> written(buf_count);
                    for (uint32_t i = 0; i < buf_count; ++i) read_pod(req, off, &ids[i]);
                    for (uint32_t i = 0; i < buf_count; ++i) {
                        int32_t w = 0;
                        read_pod(req, off, &w);
                        written[i] = w;
                    }
                    std::string ep(reinterpret_cast<const char*>(req.data() + off), ep_len);
                    off += ep_len;
                    const auto* spirv_ptr = reinterpret_cast<const uint32_t*>(req.data() + off);
                    off += spirv_bytes;
                    const void* push_ptr = push_bytes > 0 ? (req.data() + off) : nullptr;
                    rc = vkpool_dispatch_spirv(
                        ctx_, spirv_ptr, spirv_bytes, ep.c_str(),
                        ids.data(), written.data(), buf_count,
                        push_ptr, push_bytes, gx, gy, gz
                    );
                }
            }
            append_pod(resp, rc);
            send_frame(client_fd, op_raw, resp.data(), resp.size());
        } else {
            break;
        }
    }
    close(client_fd);
}

// ---------------------------------------------------------------------------
// NetPoolClient
// ---------------------------------------------------------------------------

NetPoolClient::~NetPoolClient() {
    disconnect();
}

bool NetPoolClient::connect_to(const std::string& host, uint16_t port) {
    disconnect();

    addrinfo hints{};
    hints.ai_family = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* res = nullptr;
    if (getaddrinfo(host.c_str(), std::to_string(port).c_str(), &hints, &res) != 0 || !res) {
        return false;
    }

    int fd = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    if (fd < 0) {
        freeaddrinfo(res);
        return false;
    }
    if (connect(fd, res->ai_addr, res->ai_addrlen) < 0) {
        close(fd);
        freeaddrinfo(res);
        return false;
    }
    freeaddrinfo(res);
    tune_socket(fd);
    sock_fd_ = fd;
    return true;
}

void NetPoolClient::disconnect() {
    if (sock_fd_ >= 0) {
        close(sock_fd_);
        sock_fd_ = -1;
    }
}

bool NetPoolClient::ping(uint32_t* out_device_count, uint64_t* out_total_vram_bytes) {
    if (sock_fd_ < 0) return false;
    if (!send_frame(sock_fd_, static_cast<uint32_t>(Opcode::Ping), nullptr, 0)) return false;
    uint32_t rop = 0;
    std::vector<uint8_t> resp;
    if (!recv_frame(sock_fd_, &rop, &resp)) return false;
    size_t off = 0;
    uint32_t devs = 0;
    uint64_t vram = 0;
    if (!read_pod(resp, off, &devs) || !read_pod(resp, off, &vram)) return false;
    if (out_device_count) *out_device_count = devs;
    if (out_total_vram_bytes) *out_total_vram_bytes = vram;
    return true;
}

vkpool_result_t NetPoolClient::alloc_buffer(
    size_t size_bytes,
    vkpool_buffer_hint_t hint,
    vkpool_buffer_id_t* out_id
) {
    if (sock_fd_ < 0 || !out_id) return VKPOOL_ERR_INVALID_ARG;
    std::vector<uint8_t> req;
    const uint64_t sz = size_bytes;
    const int32_t h = static_cast<int32_t>(hint);
    append_pod(req, sz);
    append_pod(req, h);
    if (!send_frame(sock_fd_, static_cast<uint32_t>(Opcode::Alloc), req.data(), req.size())) {
        return VKPOOL_ERR_INTERNAL;
    }
    uint32_t rop = 0;
    std::vector<uint8_t> resp;
    if (!recv_frame(sock_fd_, &rop, &resp)) return VKPOOL_ERR_INTERNAL;
    size_t off = 0;
    int32_t rc = VKPOOL_ERR_INTERNAL;
    vkpool_buffer_id_t id = 0;
    if (!read_pod(resp, off, &rc) || !read_pod(resp, off, &id)) return VKPOOL_ERR_INTERNAL;
    *out_id = id;
    return static_cast<vkpool_result_t>(rc);
}

vkpool_result_t NetPoolClient::free_buffer(vkpool_buffer_id_t id) {
    if (sock_fd_ < 0) return VKPOOL_ERR_INVALID_ARG;
    std::vector<uint8_t> req;
    append_pod(req, id);
    if (!send_frame(sock_fd_, static_cast<uint32_t>(Opcode::Free), req.data(), req.size())) {
        return VKPOOL_ERR_INTERNAL;
    }
    uint32_t rop = 0;
    std::vector<uint8_t> resp;
    if (!recv_frame(sock_fd_, &rop, &resp)) return VKPOOL_ERR_INTERNAL;
    size_t off = 0;
    int32_t rc = VKPOOL_ERR_INTERNAL;
    read_pod(resp, off, &rc);
    return static_cast<vkpool_result_t>(rc);
}

vkpool_result_t NetPoolClient::upload(
    vkpool_buffer_id_t id,
    const void* src,
    size_t size_bytes,
    size_t dst_offset
) {
    if (sock_fd_ < 0 || !src) return VKPOOL_ERR_INVALID_ARG;
    std::vector<uint8_t> req;
    req.reserve(sizeof(id) + 16 + size_bytes);
    const uint64_t off64 = dst_offset, sz64 = size_bytes;
    append_pod(req, id);
    append_pod(req, off64);
    append_pod(req, sz64);
    const auto* p = static_cast<const uint8_t*>(src);
    req.insert(req.end(), p, p + size_bytes);
    if (!send_frame(sock_fd_, static_cast<uint32_t>(Opcode::Upload), req.data(), req.size())) {
        return VKPOOL_ERR_INTERNAL;
    }
    uint32_t rop = 0;
    std::vector<uint8_t> resp;
    if (!recv_frame(sock_fd_, &rop, &resp)) return VKPOOL_ERR_INTERNAL;
    size_t off = 0;
    int32_t rc = VKPOOL_ERR_INTERNAL;
    read_pod(resp, off, &rc);
    return static_cast<vkpool_result_t>(rc);
}

vkpool_result_t NetPoolClient::download(
    vkpool_buffer_id_t id,
    void* dst,
    size_t size_bytes,
    size_t src_offset
) {
    if (sock_fd_ < 0 || !dst) return VKPOOL_ERR_INVALID_ARG;
    std::vector<uint8_t> req;
    const uint64_t off64 = src_offset, sz64 = size_bytes;
    append_pod(req, id);
    append_pod(req, off64);
    append_pod(req, sz64);
    if (!send_frame(sock_fd_, static_cast<uint32_t>(Opcode::Download), req.data(), req.size())) {
        return VKPOOL_ERR_INTERNAL;
    }
    uint32_t rop = 0;
    std::vector<uint8_t> resp;
    if (!recv_frame(sock_fd_, &rop, &resp)) return VKPOOL_ERR_INTERNAL;
    size_t off = 0;
    int32_t rc = VKPOOL_ERR_INTERNAL;
    if (!read_pod(resp, off, &rc)) return VKPOOL_ERR_INTERNAL;
    if (rc == VKPOOL_OK) {
        if (off + size_bytes > resp.size()) return VKPOOL_ERR_INTERNAL;
        std::memcpy(dst, resp.data() + off, size_bytes);
    }
    return static_cast<vkpool_result_t>(rc);
}

vkpool_result_t NetPoolClient::dispatch_spirv(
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
    if (sock_fd_ < 0 || !spirv_code || !entry_point || !buffer_ids || buffer_count == 0) {
        return VKPOOL_ERR_INVALID_ARG;
    }
    const uint32_t ep_len = static_cast<uint32_t>(std::strlen(entry_point));
    const uint32_t spv_len = static_cast<uint32_t>(spirv_byte_size);

    std::vector<uint8_t> req;
    append_pod(req, group_x);
    append_pod(req, group_y);
    append_pod(req, group_z);
    append_pod(req, buffer_count);
    append_pod(req, ep_len);
    append_pod(req, spv_len);
    append_pod(req, push_constant_bytes);
    for (uint32_t i = 0; i < buffer_count; ++i) append_pod(req, buffer_ids[i]);
    for (uint32_t i = 0; i < buffer_count; ++i) {
        int32_t w = (buffer_is_written && buffer_is_written[i] != 0) ? 1 : 0;
        append_pod(req, w);
    }
    req.insert(req.end(), entry_point, entry_point + ep_len);
    const auto* spv_bytes = reinterpret_cast<const uint8_t*>(spirv_code);
    req.insert(req.end(), spv_bytes, spv_bytes + spv_len);
    if (push_constants && push_constant_bytes > 0) {
        const auto* pb = static_cast<const uint8_t*>(push_constants);
        req.insert(req.end(), pb, pb + push_constant_bytes);
    }

    if (!send_frame(sock_fd_, static_cast<uint32_t>(Opcode::DispatchSpirv), req.data(), req.size())) {
        return VKPOOL_ERR_INTERNAL;
    }
    uint32_t rop = 0;
    std::vector<uint8_t> resp;
    if (!recv_frame(sock_fd_, &rop, &resp)) return VKPOOL_ERR_INTERNAL;
    size_t off = 0;
    int32_t rc = VKPOOL_ERR_INTERNAL;
    read_pod(resp, off, &rc);
    return static_cast<vkpool_result_t>(rc);
}

} // namespace vkpool
