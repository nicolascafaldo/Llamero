#include "vkpool/net_transport.hpp"
#include "vkpool/sparse_buffer.hpp"
#include "vkpool/vkpool.h"

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <vector>

#define VKPOOL_CHECK(cond)                                                            \
    do {                                                                              \
        if (!(cond)) {                                                                \
            std::cerr << "CHECK FAILED at " << __FILE__ << ":" << __LINE__            \
                      << ": " #cond "\n";                                             \
            std::exit(1);                                                             \
        }                                                                             \
    } while (0)

namespace {

std::vector<uint32_t> load_spirv(const char* path) {
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    VKPOOL_CHECK(f.is_open());
    const size_t size = static_cast<size_t>(f.tellg());
    VKPOOL_CHECK(size > 0 && (size % 4 == 0));
    f.seekg(0, std::ios::beg);
    std::vector<uint32_t> words(size / 4);
    f.read(reinterpret_cast<char*>(words.data()), static_cast<std::streamsize>(size));
    return words;
}

struct PushParams {
    uint32_t count;
    float bias;
};

void test_sparse_virtual_buffer() {
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 0);

    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);
    cfg.gpu_watermark = 0.75f; // 12 MiB per GPU
    cfg.simulate_multi_gpu_count = 2;

    vkpool_context_t ctx = nullptr;
    VKPOOL_CHECK(vkpool_create(&cfg, &ctx) == VKPOOL_OK);

    // Allocate a SINGLE 20 MiB contiguous SparseVirtualBuffer across 2x 16 MiB GPUs (12 MiB watermark each)
    // 5 pages x 4 MiB: pages 0..2 land on GPU 0 (12 MiB), pages 3..4 land on GPU 1 (8 MiB)!
    constexpr size_t PAGE_BYTES = 4ULL * 1024ULL * 1024ULL;
    constexpr size_t TOTAL_BYTES = 20ULL * 1024ULL * 1024ULL;

    vkpool::SparseVirtualBuffer svb;
    VKPOOL_CHECK(svb.allocate(ctx, TOTAL_BYTES, PAGE_BYTES) == VKPOOL_OK);
    VKPOOL_CHECK(svb.page_count() == 5);

    auto homes = svb.page_home_devices();
    VKPOOL_CHECK(homes[0] == 0 && homes[1] == 0 && homes[2] == 0);
    VKPOOL_CHECK(homes[3] == 1 && homes[4] == 1);

    // Upload & download a slice straddling the GPU 0 -> GPU 1 page boundary (at 11 MiB .. 13 MiB)!
    constexpr size_t STRADDLE_OFF = 11ULL * 1024ULL * 1024ULL;
    constexpr size_t STRADDLE_LEN = 2ULL * 1024ULL * 1024ULL;
    std::vector<uint8_t> src(STRADDLE_LEN), dst(STRADDLE_LEN, 0);
    for (size_t i = 0; i < STRADDLE_LEN; ++i) src[i] = static_cast<uint8_t>((i * 7 + 13) & 0xFF);

    VKPOOL_CHECK(svb.upload(src.data(), STRADDLE_LEN, STRADDLE_OFF) == VKPOOL_OK);
    VKPOOL_CHECK(svb.download(dst.data(), STRADDLE_LEN, STRADDLE_OFF) == VKPOOL_OK);
    VKPOOL_CHECK(src == dst);

    svb.free();
    vkpool_destroy(ctx);
    std::cout << "[PASS] test_sparse_virtual_buffer (20 MiB buffer straddling GPU 0 + GPU 1)\n";
}

void test_networked_gpu_pool_tcp() {
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 0);

    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);
    cfg.simulate_multi_gpu_count = 2;

    vkpool_context_t ctx = nullptr;
    VKPOOL_CHECK(vkpool_create(&cfg, &ctx) == VKPOOL_OK);

    vkpool::NetPoolServer server(ctx);
    VKPOOL_CHECK(server.start("127.0.0.1", 0));
    const uint16_t port = server.bound_port();
    VKPOOL_CHECK(port > 0);

    vkpool::NetPoolClient client;
    VKPOOL_CHECK(client.connect_to("127.0.0.1", port));

    uint32_t remote_devs = 0;
    uint64_t remote_vram = 0;
    VKPOOL_CHECK(client.ping(&remote_devs, &remote_vram));
    VKPOOL_CHECK(remote_devs >= 2);
    VKPOOL_CHECK(remote_vram > 0);

    constexpr uint32_t N = 2048;
    constexpr size_t BYTES = N * sizeof(float);
    vkpool_buffer_id_t w = 0, x = 0, y = 0;
    VKPOOL_CHECK(client.alloc_buffer(BYTES, VKPOOL_HINT_WEIGHT_PINNED, &w) == VKPOOL_OK);
    VKPOOL_CHECK(client.alloc_buffer(BYTES, VKPOOL_HINT_ACTIVATION, &x) == VKPOOL_OK);
    VKPOOL_CHECK(client.alloc_buffer(BYTES, VKPOOL_HINT_ACTIVATION, &y) == VKPOOL_OK);

    std::vector<float> hw(N, 3.0f), hx(N, 4.0f), hy(N, 0.0f);
    VKPOOL_CHECK(client.upload(w, hw.data(), BYTES, 0) == VKPOOL_OK);
    VKPOOL_CHECK(client.upload(x, hx.data(), BYTES, 0) == VKPOOL_OK);

    auto spirv = load_spirv(VKPOOL_TEST_SPV_PATH);
    const vkpool_buffer_id_t bufs[3] = { w, x, y };
    const int written[3] = { 0, 0, 1 };
    PushParams params{ N, 2.5f };

    VKPOOL_CHECK(client.dispatch_spirv(
        spirv.data(), spirv.size() * sizeof(uint32_t), "main",
        bufs, written, 3, &params, sizeof(params), (N + 255) / 256, 1, 1) == VKPOOL_OK);

    VKPOOL_CHECK(client.download(y, hy.data(), BYTES, 0) == VKPOOL_OK);
    for (uint32_t i = 0; i < N; ++i) {
        VKPOOL_CHECK(std::fabs(hy[i] - 14.5f) < 1e-4f);
    }

    VKPOOL_CHECK(client.free_buffer(y) == VKPOOL_OK);
    VKPOOL_CHECK(client.free_buffer(x) == VKPOOL_OK);
    VKPOOL_CHECK(client.free_buffer(w) == VKPOOL_OK);

    client.disconnect();
    server.stop();
    vkpool_destroy(ctx);
    std::cout << "[PASS] test_networked_gpu_pool_tcp (remote SPIR-V compute on port " << port << ")\n";
}

} // namespace

int main() {
    test_sparse_virtual_buffer();
    test_networked_gpu_pool_tcp();
    return 0;
}
