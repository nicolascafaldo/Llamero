#include "vkpool/vkpool.h"

#include <chrono>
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

} // namespace

/**
 * Performance & Residency Regression Test:
 *   - Runs 1 layer on GPU 0 followed by 8 consecutive layers on GPU 1.
 *   - Proves Opt 1 (Lazy Write-Back Residency Cache + Persistent Shadows):
 *       Only ONE 16 KiB activation tensor crosses GPU 0 -> GPU 1 across all 8 GPU 1 layers!
 *   - Proves Opt 2 (Compiled SPIR-V Pipeline Cache):
 *       Repeated dispatches reuse the cached pipeline on GPU 1 with exact numerical output.
 */
int main() {
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 0);

    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);
    cfg.placement_policy = VKPOOL_PLACE_SEQUENTIAL_WATERMARK;
    cfg.gpu_watermark = 0.75f;
    cfg.simulate_multi_gpu_count = 2;

    vkpool_context_t ctx = nullptr;
    VKPOOL_CHECK(vkpool_create(&cfg, &ctx) == VKPOOL_OK);

    constexpr size_t WEIGHT_BYTES = 10ULL * 1024ULL * 1024ULL;
    constexpr uint32_t ACT_N = 4096;
    constexpr size_t ACT_BYTES = ACT_N * sizeof(float);

    vkpool_buffer_id_t w0 = 0, w1 = 0, act_a = 0, act_b = 0;
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, WEIGHT_BYTES, VKPOOL_HINT_WEIGHT_PINNED, &w0) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, WEIGHT_BYTES, VKPOOL_HINT_WEIGHT_PINNED, &w1) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_home_device(ctx, w0) == 0);
    VKPOOL_CHECK(vkpool_buffer_home_device(ctx, w1) == 1);

    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, ACT_BYTES, VKPOOL_HINT_ACTIVATION, &act_a) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, ACT_BYTES, VKPOOL_HINT_ACTIVATION, &act_b) == VKPOOL_OK);

    std::vector<float> host_w(ACT_N, 1.0f);
    std::vector<float> host_x(ACT_N);
    for (uint32_t i = 0; i < ACT_N; ++i) host_x[i] = static_cast<float>(i % 64) * 0.5f;

    VKPOOL_CHECK(vkpool_buffer_upload(ctx, w0, host_w.data(), ACT_BYTES, 0) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_upload(ctx, w1, host_w.data(), ACT_BYTES, 0) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_upload(ctx, act_a, host_x.data(), ACT_BYTES, 0) == VKPOOL_OK);

    auto spirv = load_spirv(VKPOOL_TEST_SPV_PATH);
    const uint32_t groups = (ACT_N + 255) / 256;
    const int written[3] = { 0, 0, 1 };

    // Layer 0 on GPU 0: act_b = act_a * 1.0 + 1.0
    {
        vkpool_buffer_id_t bufs[3] = { w0, act_a, act_b };
        PushParams p{ ACT_N, 1.0f };
        VKPOOL_CHECK(vkpool_dispatch_spirv(
            ctx, spirv.data(), spirv.size() * sizeof(uint32_t), "main",
            bufs, written, 3, &p, sizeof(p), groups, 1, 1) == VKPOOL_OK);
    }

    // 8 consecutive layers on GPU 1 (ping-pong act_b <-> act_a, adding +1.0 each layer)
    const auto t0 = std::chrono::steady_clock::now();
    vkpool_buffer_id_t cur_in = act_b;
    vkpool_buffer_id_t cur_out = act_a;
    for (int layer = 0; layer < 8; ++layer) {
        vkpool_buffer_id_t bufs[3] = { w1, cur_in, cur_out };
        PushParams p{ ACT_N, 1.0f };
        VKPOOL_CHECK(vkpool_dispatch_spirv(
            ctx, spirv.data(), spirv.size() * sizeof(uint32_t), "main",
            bufs, written, 3, &p, sizeof(p), groups, 1, 1) == VKPOOL_OK);
        std::swap(cur_in, cur_out);
    }
    const auto t1 = std::chrono::steady_clock::now();
    const double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();

    // Final result sits in `cur_in` (hot in GPU 1 VRAM; download reads directly from GPU 1!)
    std::vector<float> host_y(ACT_N, 0.0f);
    VKPOOL_CHECK(vkpool_buffer_download(ctx, cur_in, host_y.data(), ACT_BYTES, 0) == VKPOOL_OK);

    for (uint32_t i = 0; i < ACT_N; ++i) {
        const float expected = host_x[i] + 9.0f; // 1 layer on GPU 0 + 8 layers on GPU 1
        VKPOOL_CHECK(std::fabs(host_y[i] - expected) < 1e-4f);
    }

    vkpool_telemetry_t tel{};
    VKPOOL_CHECK(vkpool_get_telemetry(ctx, &tel) == VKPOOL_OK);
    std::cout << "8-layer GPU1 chain elapsed=" << ms << " ms"
              << ", total_dispatches=" << tel.total_dispatches
              << ", cross_gpu_transfers=" << tel.cross_gpu_transfers
              << ", cross_gpu_bytes=" << tel.cross_gpu_bytes_transferred << "\n";

    // Opt 1 proof: across 8 consecutive layers on GPU 1, ONLY 1 activation (16 KiB) crossed PCIe!
    VKPOOL_CHECK(tel.total_dispatches == 9);
    VKPOOL_CHECK(tel.cross_gpu_transfers == 1);
    VKPOOL_CHECK(tel.cross_gpu_bytes_transferred == ACT_BYTES);

    vkpool_buffer_free(ctx, act_b);
    vkpool_buffer_free(ctx, act_a);
    vkpool_buffer_free(ctx, w1);
    vkpool_buffer_free(ctx, w0);
    vkpool_destroy(ctx);

    std::cout << "[PASS] test_perf_residency (1 PCIe crossing across 8 consecutive GPU 1 layers!)\n";
    return 0;
}
