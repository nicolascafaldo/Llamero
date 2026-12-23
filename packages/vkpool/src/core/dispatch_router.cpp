#include "vkpool/dispatch_router.hpp"

#include <algorithm>
#include <vector>

namespace vkpool {

DispatchPlan DispatchRouter::plan_dispatch(
    uint32_t device_count,
    const std::vector<DispatchOperand>& operands
) {
    DispatchPlan plan{};
    if (device_count == 0 || operands.empty()) {
        plan.target_device = 0;
        plan.is_purely_local = true;
        return plan;
    }

    // Score each GPU by weighted byte residency.
    // Pinned weights receive a 10x gravity multiplier so compute dispatches
    // ALWAYS run where the model weights live and never drag huge weights across PCIe.
    std::vector<uint64_t> scores(device_count, 0);
    for (const auto& op : operands) {
        if (op.home_device < 0 || static_cast<uint32_t>(op.home_device) >= device_count) {
            continue;
        }
        uint64_t weight = static_cast<uint64_t>(op.size_bytes);
        if (op.is_pinned_weight || op.hint == VKPOOL_HINT_WEIGHT_PINNED) {
            weight *= 10ULL;
        } else if (op.hint == VKPOOL_HINT_KV_CACHE) {
            weight *= 4ULL;
        } else if (op.is_written) {
            // Slight bias toward output locality when no weights dominate
            weight = (weight * 3ULL) / 2ULL;
        }
        scores[static_cast<uint32_t>(op.home_device)] += std::max<uint64_t>(weight, 1ULL);
    }

    uint32_t best_dev = 0;
    uint64_t best_score = 0;
    for (uint32_t d = 0; d < device_count; ++d) {
        if (scores[d] > best_score) {
            best_score = scores[d];
            best_dev = d;
        }
    }

    plan.target_device = best_dev;
    plan.is_purely_local = true;

    for (uint32_t i = 0; i < operands.size(); ++i) {
        const auto& op = operands[i];
        if (op.home_device != static_cast<int32_t>(best_dev)) {
            plan.is_purely_local = false;
            plan.operands_to_stage_in.push_back(i);
            plan.estimated_transfer_bytes += op.size_bytes;
            if (op.is_written) {
                plan.operands_to_sync_out.push_back(i);
                plan.estimated_transfer_bytes += op.size_bytes;
            }
        }
    }

    return plan;
}

} // namespace vkpool
