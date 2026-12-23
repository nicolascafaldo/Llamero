#include "vkpool/memory_allocator.hpp"

#include <algorithm>
#include <limits>

namespace vkpool {

PlacementPlanner::PlacementPlanner(
    std::vector<DeviceBudget> budgets,
    vkpool_placement_policy_t policy,
    float gpu_watermark,
    bool enable_host_overflow,
    uint64_t host_overflow_limit_bytes
)
    : budgets_(std::move(budgets)),
      policy_(policy),
      watermark_(std::clamp(gpu_watermark, 0.50f, 0.99f)),
      enable_host_overflow_(enable_host_overflow),
      host_overflow_limit_(host_overflow_limit_bytes) {}

bool PlacementPlanner::can_fit_on_device(uint32_t idx, size_t size_bytes, bool respect_watermark) const {
    if (idx >= budgets_.size()) return false;
    const auto& b = budgets_[idx];
    if (b.max_allocation_bytes > 0 && size_bytes > b.max_allocation_bytes) {
        return false;
    }
    const uint64_t cap = respect_watermark
        ? static_cast<uint64_t>(static_cast<double>(b.total_vram_bytes) * static_cast<double>(watermark_))
        : b.total_vram_bytes;
    return b.used_vram_bytes + size_bytes <= cap;
}

int32_t PlacementPlanner::plan_and_reserve(size_t size_bytes, vkpool_buffer_hint_t hint) {
    std::lock_guard<std::mutex> lock(mu_);
    if (budgets_.empty()) {
        return -2;
    }

    auto try_pick = [&](bool respect_watermark) -> int32_t {
        if (policy_ == VKPOOL_PLACE_SEQUENTIAL_WATERMARK) {
            // Fill GPU 0 up to watermark, then GPU 1, etc.
            // This keeps consecutive transformer layers contiguous on one GPU
            // so activations cross PCIe only ONCE at the GPU0 -> GPU1 boundary.
            for (uint32_t i = 0; i < budgets_.size(); ++i) {
                if (can_fit_on_device(i, size_bytes, respect_watermark)) {
                    return static_cast<int32_t>(i);
                }
            }
            return -2;
        }

        if (policy_ == VKPOOL_PLACE_LEAST_USED) {
            int32_t best = -2;
            uint64_t best_free = 0;
            for (uint32_t i = 0; i < budgets_.size(); ++i) {
                if (can_fit_on_device(i, size_bytes, respect_watermark)) {
                    const uint64_t free_bytes = budgets_[i].total_vram_bytes - budgets_[i].used_vram_bytes;
                    if (best == -2 || free_bytes > best_free) {
                        best = static_cast<int32_t>(i);
                        best_free = free_bytes;
                    }
                }
            }
            return best;
        }

        // VKPOOL_PLACE_ROUND_ROBIN
        for (uint32_t step = 0; step < budgets_.size(); ++step) {
            const uint32_t idx = (rr_cursor_ + step) % static_cast<uint32_t>(budgets_.size());
            if (can_fit_on_device(idx, size_bytes, respect_watermark)) {
                rr_cursor_ = (idx + 1) % static_cast<uint32_t>(budgets_.size());
                return static_cast<int32_t>(idx);
            }
        }
        return -2;
    };

    // Pass 1: respect watermark (leaves headroom for activations & KV cache on each card)
    int32_t chosen = try_pick(true);

    // Pass 2: if watermark full (e.g. small activation/KV allocation), allow filling up to hard VRAM cap
    if (chosen < 0 && hint != VKPOOL_HINT_WEIGHT_PINNED) {
        chosen = try_pick(false);
    }
    // Pass 2b: even for weights, if all GPUs hit watermark, use remaining hard headroom before spilling to RAM
    if (chosen < 0) {
        chosen = try_pick(false);
    }

    if (chosen >= 0) {
        budgets_[static_cast<uint32_t>(chosen)].used_vram_bytes += size_bytes;
        return chosen;
    }

    // Pass 3: host-RAM overflow tier (256 GiB system RAM safety net)
    if (enable_host_overflow_) {
        if (host_overflow_limit_ == 0 || host_overflow_used_ + size_bytes <= host_overflow_limit_) {
            host_overflow_used_ += size_bytes;
            return -1;
        }
    }

    return -2;
}

void PlacementPlanner::release(int32_t device_index, size_t size_bytes) {
    std::lock_guard<std::mutex> lock(mu_);
    if (device_index >= 0 && static_cast<uint32_t>(device_index) < budgets_.size()) {
        auto& used = budgets_[static_cast<uint32_t>(device_index)].used_vram_bytes;
        used = (used >= size_bytes) ? (used - size_bytes) : 0;
    } else if (device_index == -1) {
        host_overflow_used_ = (host_overflow_used_ >= size_bytes) ? (host_overflow_used_ - size_bytes) : 0;
    }
}

uint64_t PlacementPlanner::used_vram(uint32_t device_index) const {
    std::lock_guard<std::mutex> lock(mu_);
    if (device_index >= budgets_.size()) return 0;
    return budgets_[device_index].used_vram_bytes;
}

uint64_t PlacementPlanner::total_used_vram() const {
    std::lock_guard<std::mutex> lock(mu_);
    uint64_t sum = 0;
    for (const auto& b : budgets_) sum += b.used_vram_bytes;
    return sum;
}

uint64_t PlacementPlanner::total_vram() const {
    std::lock_guard<std::mutex> lock(mu_);
    uint64_t sum = 0;
    for (const auto& b : budgets_) sum += b.total_vram_bytes;
    return sum;
}

uint64_t PlacementPlanner::host_overflow_used() const {
    std::lock_guard<std::mutex> lock(mu_);
    return host_overflow_used_;
}

} // namespace vkpool
