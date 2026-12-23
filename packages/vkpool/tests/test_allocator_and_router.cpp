#include "vkpool/dispatch_router.hpp"
#include "vkpool/memory_allocator.hpp"

#include <cstdlib>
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

constexpr uint64_t GiB = 1024ULL * 1024ULL * 1024ULL;
constexpr uint64_t MiB = 1024ULL * 1024ULL;

void test_sequential_watermark_2x16g() {
    // Simulate two 16 GiB AMD gfx803 cards pooled into 32 GiB with 90% watermark (14.4 GiB/card)
    std::vector<vkpool::PlacementPlanner::DeviceBudget> budgets = {
        { 0, 16 * GiB, 0, 4 * GiB },
        { 1, 16 * GiB, 0, 4 * GiB },
    };

    vkpool::PlacementPlanner planner(
        budgets,
        VKPOOL_PLACE_SEQUENTIAL_WATERMARK,
        0.90f,
        true,
        128 * GiB
    );

    VKPOOL_CHECK(planner.total_vram() == 32 * GiB);

    // Allocate 28 layers of 1 GiB each (28 GiB total model weights!)
    // First 14 layers should fill GPU 0 contiguously (14 GiB <= 14.4 GiB watermark).
    // Next 14 layers should fill GPU 1 contiguously (14 GiB <= 14.4 GiB watermark).
    for (int layer = 0; layer < 14; ++layer) {
        int32_t dev = planner.plan_and_reserve(1 * GiB, VKPOOL_HINT_WEIGHT_PINNED);
        VKPOOL_CHECK(dev == 0);
    }
    for (int layer = 14; layer < 28; ++layer) {
        int32_t dev = planner.plan_and_reserve(1 * GiB, VKPOOL_HINT_WEIGHT_PINNED);
        VKPOOL_CHECK(dev == 1);
    }

    VKPOOL_CHECK(planner.used_vram(0) == 14 * GiB);
    VKPOOL_CHECK(planner.used_vram(1) == 14 * GiB);
    VKPOOL_CHECK(planner.total_used_vram() == 28 * GiB);
    VKPOOL_CHECK(planner.host_overflow_used() == 0);

    // Next 4 GiB uses the remaining hard headroom (2 GiB on GPU 0 + 2 GiB on GPU 1)
    VKPOOL_CHECK(planner.plan_and_reserve(2 * GiB, VKPOOL_HINT_KV_CACHE) == 0);
    VKPOOL_CHECK(planner.plan_and_reserve(2 * GiB, VKPOOL_HINT_KV_CACHE) == 1);
    VKPOOL_CHECK(planner.total_used_vram() == 32 * GiB);

    // Next allocation spills cleanly into the 256 GiB host-RAM overflow tier (-1)
    VKPOOL_CHECK(planner.plan_and_reserve(1 * GiB, VKPOOL_HINT_WEIGHT_PINNED) == -1);
    VKPOOL_CHECK(planner.host_overflow_used() == 1 * GiB);

    // Releasing restores budgets accurately
    planner.release(-1, 1 * GiB);
    planner.release(1, 2 * GiB);
    VKPOOL_CHECK(planner.host_overflow_used() == 0);
    VKPOOL_CHECK(planner.used_vram(1) == 14 * GiB);

    std::cout << "[PASS] test_sequential_watermark_2x16g\n";
}

void test_dispatch_router_pins_weights() {
    // Layer 20: 128 MiB weight matrix lives on GPU 1, 256 KiB activation arrived from GPU 0,
    // 256 KiB output buffer lives on GPU 1.
    // Router MUST execute on GPU 1 and stage ONLY the 256 KiB input activation (never the 128 MiB weight!).
    std::vector<vkpool::DispatchOperand> ops = {
        { 1, 1, 128 * MiB, VKPOOL_HINT_WEIGHT_PINNED, false, true },
        { 2, 0, 256 * 1024, VKPOOL_HINT_ACTIVATION, false, false },
        { 3, 1, 256 * 1024, VKPOOL_HINT_ACTIVATION, true, false },
    };

    const auto plan = vkpool::DispatchRouter::plan_dispatch(2, ops);
    VKPOOL_CHECK(plan.target_device == 1);
    VKPOOL_CHECK(!plan.is_purely_local);
    VKPOOL_CHECK(plan.operands_to_stage_in.size() == 1);
    VKPOOL_CHECK(plan.operands_to_stage_in[0] == 1); // only operand 1 (256 KiB activation)
    VKPOOL_CHECK(plan.operands_to_sync_out.empty()); // output already lives on GPU 1
    VKPOOL_CHECK(plan.estimated_transfer_bytes == 256 * 1024);

    // Purely local layer on GPU 0: zero PCIe traffic
    std::vector<vkpool::DispatchOperand> local_ops = {
        { 10, 0, 128 * MiB, VKPOOL_HINT_WEIGHT_PINNED, false, true },
        { 11, 0, 256 * 1024, VKPOOL_HINT_ACTIVATION, false, false },
        { 12, 0, 256 * 1024, VKPOOL_HINT_ACTIVATION, true, false },
    };
    const auto local_plan = vkpool::DispatchRouter::plan_dispatch(2, local_ops);
    VKPOOL_CHECK(local_plan.target_device == 0);
    VKPOOL_CHECK(local_plan.is_purely_local);
    VKPOOL_CHECK(local_plan.estimated_transfer_bytes == 0);

    std::cout << "[PASS] test_dispatch_router_pins_weights\n";
}

} // namespace

int main() {
    test_sequential_watermark_2x16g();
    test_dispatch_router_pins_weights();
    return 0;
}
