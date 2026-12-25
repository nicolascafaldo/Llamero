#include "vkpool/pipeline_scheduler.hpp"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

namespace vkpool {

namespace {

struct StageQueue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<int32_t> items; // >= 0: microbatch index; -1: shutdown sentinel
};

} // namespace

bool PipelineScheduler::run(
    const std::vector<PipelineStageSpec>& stages,
    uint32_t microbatch_count,
    PipelineScheduleStats* out_stats
) {
    if (stages.empty() || microbatch_count == 0) {
        if (out_stats) {
            *out_stats = PipelineScheduleStats{};
        }
        return true;
    }

    const auto t_start = std::chrono::steady_clock::now();
    const size_t num_stages = stages.size();

    std::vector<StageQueue> queues(num_stages);
    std::vector<double> stage_ms(num_stages, 0.0);
    std::atomic<uint32_t> active_stages{0};
    std::atomic<uint64_t> overlap_events{0};
    std::atomic<bool> failed{false};

    // Prime stage 0 with all micro-batch indices
    {
        std::lock_guard<std::mutex> lock(queues[0].mu);
        for (uint32_t m = 0; m < microbatch_count; ++m) {
            queues[0].items.push_back(static_cast<int32_t>(m));
        }
        queues[0].items.push_back(-1);
    }

    std::vector<std::thread> workers;
    workers.reserve(num_stages);

    for (size_t s = 0; s < num_stages; ++s) {
        workers.emplace_back([&, s]() {
            double busy = 0.0;
            while (true) {
                int32_t mb = -1;
                {
                    std::unique_lock<std::mutex> lock(queues[s].mu);
                    queues[s].cv.wait(lock, [&]() { return !queues[s].items.empty(); });
                    mb = queues[s].items.front();
                    queues[s].items.pop_front();
                }

                if (mb < 0) {
                    if (s + 1 < num_stages) {
                        std::lock_guard<std::mutex> lock(queues[s + 1].mu);
                        queues[s + 1].items.push_back(-1);
                        queues[s + 1].cv.notify_one();
                    }
                    break;
                }

                if (failed.load(std::memory_order_relaxed)) {
                    continue;
                }

                const uint32_t now_active = active_stages.fetch_add(1, std::memory_order_relaxed) + 1;
                if (now_active >= 2) {
                    overlap_events.fetch_add(1, std::memory_order_relaxed);
                }

                const auto st0 = std::chrono::steady_clock::now();
                const bool ok = stages[s].execute_fn
                    ? stages[s].execute_fn(static_cast<uint32_t>(mb))
                    : true;
                const auto st1 = std::chrono::steady_clock::now();
                busy += std::chrono::duration<double, std::milli>(st1 - st0).count();

                active_stages.fetch_sub(1, std::memory_order_relaxed);

                if (!ok) {
                    failed.store(true, std::memory_order_relaxed);
                }

                if (s + 1 < num_stages) {
                    std::lock_guard<std::mutex> lock(queues[s + 1].mu);
                    queues[s + 1].items.push_back(mb);
                    queues[s + 1].cv.notify_one();
                }
            }
            stage_ms[s] = busy;
        });
    }

    for (auto& w : workers) {
        if (w.joinable()) w.join();
    }

    const auto t_end = std::chrono::steady_clock::now();
    if (out_stats) {
        out_stats->microbatch_count = microbatch_count;
        out_stats->stage_count = static_cast<uint32_t>(num_stages);
        out_stats->concurrent_overlap_events = overlap_events.load(std::memory_order_relaxed);
        out_stats->total_wall_ms = std::chrono::duration<double, std::milli>(t_end - t_start).count();
        out_stats->stage_busy_ms = std::move(stage_ms);
    }

    return !failed.load(std::memory_order_relaxed);
}

} // namespace vkpool
