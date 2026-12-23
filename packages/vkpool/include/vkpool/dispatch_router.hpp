#pragma once

#include "vkpool/vkpool.h"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace vkpool {

/**
 * Pure routing decision engine for multi-GPU compute dispatches.
 *
 * Core principle for high-performance AI inference across 2x16 GiB GPUs:
 *   - NEVER migrate large weight tensors across PCIe.
 *   - Route each compute dispatch to the GPU holding the highest weighted byte
 *     score (pinned weights get a 10x gravity multiplier so compute ALWAYS
 *     executes where the model weights live!).
 *   - Only small mismatched activation/output buffers are staged across PCIe.
 */
struct DispatchOperand {
    vkpool_buffer_id_t buffer_id = 0;
    int32_t home_device = -1;
    size_t size_bytes = 0;
    vkpool_buffer_hint_t hint = VKPOOL_HINT_AUTO;
    bool is_written = false;
    bool is_pinned_weight = false;
};

struct DispatchPlan {
    /** Physical GPU index chosen to execute this compute dispatch. */
    uint32_t target_device = 0;
    /** True if all operands already reside on `target_device` (zero PCIe traffic). */
    bool is_purely_local = true;
    /** Indices into the input operand array that must be staged IN before dispatch. */
    std::vector<uint32_t> operands_to_stage_in;
    /** Indices into the input operand array that must be synced OUT after dispatch. */
    std::vector<uint32_t> operands_to_sync_out;
    /** Estimated cross-GPU transfer bytes for telemetry & cost modeling. */
    uint64_t estimated_transfer_bytes = 0;
};

class DispatchRouter {
public:
    static DispatchPlan plan_dispatch(
        uint32_t device_count,
        const std::vector<DispatchOperand>& operands
    );
};

} // namespace vkpool
