#include "vkpool/tiered_prefetcher.hpp"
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
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 0);

    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);
    cfg.simulate_multi_gpu_count = 2;

    vkpool_context_t ctx = nullptr;
    VKPOOL_CHECK(vkpool_create(&cfg, &ctx) == VKPOOL_OK);

    constexpr uint32_t N = 4096;
    constexpr size_t EXPERT_BYTES = N * sizeof(float); // 16 KiB per expert

    // Hot cache budget holds 3 experts at a time (48 KiB), while 5 experts live in RAM
    vkpool::TieredPrefetcher prefetcher(ctx, 3 * EXPERT_BYTES);

    // Expert 0 is pinned (shared attention weights); Experts 1..4 are cold MoE experts
    for (uint64_t eid = 0; eid < 5; ++eid) {
        std::vector<float> weights(N, static_cast<float>(eid + 1));
        VKPOOL_CHECK(prefetcher.register_expert(eid, weights.data(), EXPERT_BYTES, eid == 0) == VKPOOL_OK);
    }

    // Prefetch Expert 1 asynchronously, then acquire Experts 1, 2, 3, 4 (forcing LRU eviction!)
    prefetcher.prefetch_async(1);

    vkpool_buffer_id_t x_buf = 0, y_buf = 0;
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, EXPERT_BYTES, VKPOOL_HINT_ACTIVATION, &x_buf) == VKPOOL_OK);
    VKPOOL_CHECK(vkpool_buffer_alloc(ctx, EXPERT_BYTES, VKPOOL_HINT_ACTIVATION, &y_buf) == VKPOOL_OK);

    std::vector<float> host_x(N, 2.0f);
    VKPOOL_CHECK(vkpool_buffer_upload(ctx, x_buf, host_x.data(), EXPERT_BYTES, 0) == VKPOOL_OK);

    auto spirv = load_spirv(VKPOOL_TEST_SPV_PATH);
    const int written[3] = { 0, 0, 1 };
    PushParams params{ N, 0.5f };

    for (uint64_t eid : { 1ULL, 2ULL, 3ULL, 4ULL, 0ULL }) {
        vkpool_buffer_id_t w_buf = 0;
        VKPOOL_CHECK(prefetcher.acquire_expert(eid, &w_buf) == VKPOOL_OK);

        vkpool_buffer_id_t bufs[3] = { w_buf, x_buf, y_buf };
        VKPOOL_CHECK(vkpool_dispatch_spirv(
            ctx, spirv.data(), spirv.size() * sizeof(uint32_t), "main",
            bufs, written, 3, &params, sizeof(params), (N + 255) / 256, 1, 1) == VKPOOL_OK);

        std::vector<float> host_y(N, 0.0f);
        VKPOOL_CHECK(vkpool_buffer_download(ctx, y_buf, host_y.data(), EXPERT_BYTES, 0) == VKPOOL_OK);
        const float expected = 2.0f * static_cast<float>(eid + 1) + 0.5f;
        VKPOOL_CHECK(std::fabs(host_y[0] - expected) < 1e-4f);
    }

    const auto stats = prefetcher.stats();
    std::cout << "Prefetcher stats: hits=" << stats.cache_hits
              << ", misses=" << stats.cache_misses
              << ", async_prefetches=" << stats.async_prefetches
              << ", evictions=" << stats.evictions << "\n";

    // Expert 0 was pinned (cache hit!) and at least 2 evictions occurred under 48 KiB cap
    VKPOOL_CHECK(stats.cache_hits >= 1);
    VKPOOL_CHECK(stats.evictions >= 2);

    vkpool_buffer_free(ctx, y_buf);
    vkpool_buffer_free(ctx, x_buf);
    vkpool_destroy(ctx);

    std::cout << "[PASS] test_tier3_prefetcher\n";
    return 0;
}
