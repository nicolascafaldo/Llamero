#include "vkpool/device_manager.hpp"
#include "vkpool/pipeline_scheduler.hpp"
#include "vkpool/tensor_parallel.hpp"
#include "vkpool/transfer_engine.hpp"
#include "vkpool/vkpool.h"

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <thread>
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

void test_pipeline_scheduler_overlap() {
    constexpr uint32_t MB_COUNT = 8;
    std::vector<int> values(MB_COUNT, 0);

    std::vector<vkpool::PipelineStageSpec> stages = {
        { 0, [&](uint32_t mb) {
            std::this_thread::sleep_for(std::chrono::milliseconds(4));
            values[mb] = static_cast<int>(mb + 1) * 2;
            return true;
        }},
        { 1, [&](uint32_t mb) {
            std::this_thread::sleep_for(std::chrono::milliseconds(4));
            values[mb] += 10;
            return true;
        }},
    };

    vkpool::PipelineScheduleStats stats{};
    VKPOOL_CHECK(vkpool::PipelineScheduler::run(stages, MB_COUNT, &stats));
    VKPOOL_CHECK(stats.microbatch_count == MB_COUNT);
    VKPOOL_CHECK(stats.stage_count == 2);
    VKPOOL_CHECK(stats.concurrent_overlap_events >= 1);

    for (uint32_t m = 0; m < MB_COUNT; ++m) {
        VKPOOL_CHECK(values[m] == static_cast<int>(m + 1) * 2 + 10);
    }

    std::cout << "[PASS] test_pipeline_scheduler_overlap (overlaps="
              << stats.concurrent_overlap_events << ", wall=" << stats.total_wall_ms << " ms)\n";
}

void test_tensor_parallel_all_reduce() {
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 0);
    vkpool::DeviceManager dm;
    VKPOOL_CHECK(dm.initialize(VK_NULL_HANDLE, 2, true) == VK_SUCCESS);
    VKPOOL_CHECK(dm.device_count() >= 2);

    vkpool::TransferEngine xfer;
    VKPOOL_CHECK(xfer.initialize(&dm, 1024 * 1024, 4, true) == VK_SUCCESS);

    vkpool::TensorParallelEngine tp(&dm, &xfer);

    constexpr uint32_t N = 1024;
    constexpr size_t BYTES = N * sizeof(float);

    vkpool::ShardedTensor w_sh{}, x_sh{}, y_sh{};
    VKPOOL_CHECK(tp.alloc_sharded(BYTES, &w_sh) == VKPOOL_OK);
    VKPOOL_CHECK(tp.alloc_sharded(BYTES, &x_sh) == VKPOOL_OK);
    VKPOOL_CHECK(tp.alloc_sharded(BYTES, &y_sh) == VKPOOL_OK);

    // GPU 0 holds w0 = 2.0, GPU 1 holds w1 = 4.0; broadcast x[i] = i * 0.5
    std::vector<float> w0(N, 2.0f), w1(N, 4.0f), x(N);
    for (uint32_t i = 0; i < N; ++i) x[i] = static_cast<float>(i) * 0.5f;

    VKPOOL_CHECK(tp.upload_shards(w_sh, { w0.data(), w1.data() }) == VKPOOL_OK);
    VKPOOL_CHECK(tp.broadcast_to_shards(x_sh, x.data(), BYTES) == VKPOOL_OK);

    auto spirv = load_spirv(VKPOOL_TEST_SPV_PATH);
    PushParams params{ N, 1.0f };
    // Each GPU computes y_shard = x * w_shard + 1.0 concurrently
    VKPOOL_CHECK(tp.dispatch_parallel_spirv(
        spirv.data(), spirv.size() * sizeof(uint32_t), "main",
        { &w_sh, &x_sh, &y_sh }, &params, sizeof(params), (N + 255) / 256, 1, 1) == VKPOOL_OK);

    // All-Reduce SUM: y = (2*x + 1) + (4*x + 1) = 6*x + 2
    VKPOOL_CHECK(tp.all_reduce_f32(y_sh, N, vkpool::AllReduceOp::Sum) == VKPOOL_OK);

    std::vector<float> out0(N, 0.0f), out1(N, 0.0f);
    VKPOOL_CHECK(tp.download_shard(y_sh, 0, out0.data(), BYTES) == VKPOOL_OK);
    VKPOOL_CHECK(tp.download_shard(y_sh, 1, out1.data(), BYTES) == VKPOOL_OK);

    for (uint32_t i = 0; i < N; ++i) {
        const float expected = 6.0f * x[i] + 2.0f;
        VKPOOL_CHECK(std::fabs(out0[i] - expected) < 1e-3f);
        VKPOOL_CHECK(std::fabs(out1[i] - expected) < 1e-3f);
    }

    tp.free_sharded(&y_sh);
    tp.free_sharded(&x_sh);
    tp.free_sharded(&w_sh);
    xfer.shutdown();
    dm.shutdown();

    std::cout << "[PASS] test_tensor_parallel_all_reduce\n";
}

} // namespace

int main() {
    test_pipeline_scheduler_overlap();
    test_tensor_parallel_all_reduce();
    return 0;
}
