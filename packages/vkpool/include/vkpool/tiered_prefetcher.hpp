#pragma once

#include "vkpool/vkpool.h"

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <list>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <vector>

namespace vkpool {

/**
 * Tier 3: Async Double-Buffered 256 GiB RAM-to-VRAM Layer / MoE Expert Prefetcher
 *
 * Keeps shared attention layers and hottest MoE experts resident in the 32 GiB
 * combined VRAM hot cache (LRU eviction), while cold experts live in 256 GiB
 * system RAM and are asynchronously DMA-prefetched ahead of compute.
 */
struct PrefetcherStats {
    uint64_t cache_hits = 0;
    uint64_t cache_misses = 0;
    uint64_t evictions = 0;
    uint64_t async_prefetches = 0;
    uint64_t bytes_streamed_from_ram = 0;
    uint64_t current_vram_used_bytes = 0;
};

class TieredPrefetcher {
public:
    TieredPrefetcher(vkpool_context_t ctx, size_t vram_cache_budget_bytes);
    ~TieredPrefetcher();

    TieredPrefetcher(const TieredPrefetcher&) = delete;
    TieredPrefetcher& operator=(const TieredPrefetcher&) = delete;

    /** Register an expert/layer tensor backed in host RAM. If `pinned`, never evicted. */
    vkpool_result_t register_expert(
        uint64_t expert_id,
        const void* host_data,
        size_t size_bytes,
        bool pinned = false
    );

    /** Enqueue background async DMA prefetch from RAM -> VRAM. */
    void prefetch_async(uint64_t expert_id);

    /**
     * Acquire a VRAM-resident `vkpool_buffer_id_t` for `expert_id`.
     * Waits if an async prefetch is currently in flight; otherwise streams it synchronously.
     */
    vkpool_result_t acquire_expert(uint64_t expert_id, vkpool_buffer_id_t* out_buf);

    PrefetcherStats stats() const;

private:
    struct ExpertEntry {
        uint64_t id = 0;
        std::vector<uint8_t> ram_backing;
        bool pinned = false;
        vkpool_buffer_id_t vram_buf = 0;
        bool loading = false;
        std::list<uint64_t>::iterator lru_it;
        bool in_lru = false;
    };

    void worker_loop();
    vkpool_result_t ensure_loaded_locked(uint64_t expert_id, std::unique_lock<std::mutex>& lock, bool is_prefetch);
    void evict_until_fits_locked(size_t needed_bytes);

    vkpool_context_t ctx_ = nullptr;
    size_t vram_budget_ = 0;
    size_t vram_used_ = 0;

    mutable std::mutex mu_;
    std::condition_variable cv_;
    std::condition_variable prefetch_cv_;
    std::unordered_map<uint64_t, ExpertEntry> experts_;
    std::list<uint64_t> lru_order_; // front = most recently used, back = least recently used

    std::deque<uint64_t> prefetch_queue_;
    bool stop_worker_ = false;
    std::thread worker_;

    PrefetcherStats stats_{};
};

} // namespace vkpool
