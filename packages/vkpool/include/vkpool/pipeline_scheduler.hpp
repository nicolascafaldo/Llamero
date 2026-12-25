#pragma once

#include "vkpool/pool_engine.hpp"

#include <cstdint>
#include <functional>
#include <vector>

namespace vkpool {

/**
 * Tier 2A: Async Micro-Batch Pipeline Parallelism (PipelineScheduler)
 *
 * Keeps all pooled GPUs busy simultaneously by overlapping micro-batches across
 * pipeline stages: while GPU 1 computes Stage 1 for micro-batch M0, GPU 0
 * simultaneously computes Stage 0 for micro-batch M1.
 */
struct PipelineStageSpec {
    uint32_t device_index = 0;
    /** Function executed for micro-batch `mb_idx` on `device_index`. Return true on success. */
    std::function<bool(uint32_t mb_idx)> execute_fn;
};

struct PipelineScheduleStats {
    uint32_t microbatch_count = 0;
    uint32_t stage_count = 0;
    uint64_t concurrent_overlap_events = 0;
    double total_wall_ms = 0.0;
    std::vector<double> stage_busy_ms;
};

class PipelineScheduler {
public:
    /**
     * Execute `microbatch_count` micro-batches through `stages` in parallel
     * pipeline order (one worker thread per stage, handoff queues between stages).
     */
    static bool run(
        const std::vector<PipelineStageSpec>& stages,
        uint32_t microbatch_count,
        PipelineScheduleStats* out_stats = nullptr
    );
};

} // namespace vkpool
