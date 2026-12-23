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

} // namespace

int main() {
    // Force 2x 16 MiB simulated slices on single-device CI hosts (or use 2 real GPUs if present)
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 0);

    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);
    cfg.placement_policy = VKPOOL_PLACE_SEQUENTIAL_WATERMARK;
    cfg.gpu_watermark = 0.75f; // 12 MiB per GPU before spilling to GPU 1
    cfg.simulate_multi_gpu_count = 2;

    vkpool_context_t ctx = nullptr;
    vkpool_result_t res = vkpool_create(&cfg, &ctx);
    VKPOOL_CHECK(res == VKPOOL_OK && ctx != nullptr);

    const uint32_t dev_count = vkpool_get_device_count(ctx);
    VKPOOL_CHECK(dev_count >= 2);

    // Layer 1 weights (10 MiB) -> lands on GPU 0 (10 MiB <= 12 MiB watermark)
    // Layer 2 weights (10 MiB) -> spills to GPU 1 (10 + 10 = 20 > 12 MiB watermark on GPU 0!)
    constexpr uint32_t N = (10 * 1024 * 1024) / sizeof(float); // 2,621,440 floats (10 MiB)
    const size_t weight_bytes = N * sizeof(float);

    vkpool_buffer_id_t w1 = 0, w2 = 0, x_in = 0, h_mid = 0, y_out = 0;
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, weight_bytes, VKPOOL_HINT_WEIGHT_PINNED, &w1) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, weight_bytes, VKPOOL_HINT_WEIGHT_PINNED, &w2) == VKPOOL_OK);

    const int32_t w1_dev = vkpool_buffer_home_device(ctx, w1);
    const int32_t w2_dev = vkpool_buffer_home_device(ctx, w2);
    std::cout << "Layer 1 weights placed on GPU " << w1_dev
              << ", Layer 2 weights placed on GPU " << w2_dev << "\n";
    VKPOOL_CHECK(w1_dev == 0);
    VKPOOL_CHECK(w2_dev == 1);

    // Small activation tensors (4096 floats = 16 KiB)
    constexpr uint32_t ACT_N = 4096;
    const size_t act_bytes = ACT_N * sizeof(float);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, act_bytes, VKPOOL_HINT_ACTIVATION, &x_in) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, act_bytes, VKPOOL_HINT_ACTIVATION, &h_mid) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, act_bytes, VKPOOL_HINT_ACTIVATION, &y_out) == VKPOOL_OK);

    // Upload weights & input activation:
    // Layer 1: h = x * 2.0 + 1.0  (runs on GPU 0)
    // Layer 2: y = h * 3.0 + 0.5  (runs on GPU 1; only 16 KiB h_mid crosses PCIe!)
    std::vector<float> host_w1(ACT_N, 2.0f);
    std::vector<float> host_w2(ACT_N, 3.0f);
    std::vector<float> host_x(ACT_N);
    for (uint32_t i = 0; i < ACT_N; ++i) host_x[i] = static_cast<float>(i % 100) * 0.25f;

    VKPOOL_CHECK(vkpool_buffer_upload(ctx, w1, host_w1.data(), act_bytes, 0) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_upload(ctx, w2, host_w2.data(), act_bytes, 0) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_upload(ctx, x_in, host_x.data(), act_bytes, 0) == VKPOOL_OK);

    auto spirv = load_spirv(VKPOOL_TEST_SPV_PATH);
    const uint32_t groups = (ACT_N + 255) / 256;

    // Dispatch Layer 1 (routed to GPU 0 where w1 lives)
    vkpool_buffer_id_t l1_bufs[3] = { w1, x_in, h_mid };
    int l1_written[3] = { 0, 0, 1 };
    PushParams p1{ ACT_N, 1.0f };
    VKPOOL_CHECK(vkpool_dispatch_spirv(
        ctx, spirv.data(), spirv.size() * sizeof(uint32_t), "main",
        l1_bufs, l1_written, 3, &p1, sizeof(p1), groups, 1, 1) == VKPOOL_OK);

    // Dispatch Layer 2 (routed to GPU 1 where w2 lives; stages h_mid automatically!)
    vkpool_buffer_id_t l2_bufs[3] = { w2, h_mid, y_out };
    int l2_written[3] = { 0, 0, 1 };
    PushParams p2{ ACT_N, 0.5f };
    VKPOOL_CHECK(vkpool_dispatch_spirv(
        ctx, spirv.data(), spirv.size() * sizeof(uint32_t), "main",
        l2_bufs, l2_written, 3, &p2, sizeof(p2), groups, 1, 1) == VKPOOL_OK);

    // Download final output and verify numerical accuracy
    std::vector<float> host_y(ACT_N, 0.0f);
    VKPOOL_CHECK(vkpool_buffer_download(ctx, y_out, host_y.data(), act_bytes, 0) == VKPOOL_OK);

    for (uint32_t i = 0; i < ACT_N; ++i) {
        const float expected = (host_x[i] * 2.0f + 1.0f) * 3.0f + 0.5f;
        VKPOOL_CHECK(std::fabs(host_y[i] - expected) < 1e-4f);
    }

    vkpool_telemetry_t tel{};
    VKPOOL_CHECK(vkpool_get_telemetry(ctx, &tel) == VKPOOL_OK);
    std::cout << "Telemetry: dispatches=" << tel.total_dispatches
              << " (local=" << tel.local_dispatches
              << ", cross_gpu=" << tel.cross_gpu_dispatches
              << "), cross_gpu_bytes=" << tel.cross_gpu_bytes_transferred << "\n";

    VKPOOL_CHECK(tel.total_dispatches == 2);
    VKPOOL_CHECK(tel.cross_gpu_dispatches >= 1);
    // Crucial performance invariant: 10 MiB weights NEVER crossed PCIe!
    VKPOOL_CHECK(tel.cross_gpu_bytes_transferred < 1024 * 1024);

    vkpool_buffer_free(ctx, y_out);
    vkpool_buffer_free(ctx, h_mid);
    vkpool_buffer_free(ctx, x_in);
    vkpool_buffer_free(ctx, w2);
    vkpool_buffer_free(ctx, w1);
    vkpool_destroy(ctx);

    std::cout << "[PASS] test_core_vulkan (2-GPU chained SPIR-V compute with weight pinning)\n";
    return 0;
}
