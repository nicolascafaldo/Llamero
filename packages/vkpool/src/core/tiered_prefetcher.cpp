#include "vkpool/tiered_prefetcher.hpp"

#include <cstring>

namespace vkpool {

TieredPrefetcher::TieredPrefetcher(vkpool_context_t ctx, size_t vram_cache_budget_bytes)
    : ctx_(ctx), vram_budget_(vram_cache_budget_bytes) {
    worker_ = std::thread([this]() { worker_loop(); });
}

TieredPrefetcher::~TieredPrefetcher() {
    {
        std::lock_guard<std::mutex> lock(mu_);
        stop_worker_ = true;
    }
    prefetch_cv_.notify_all();
    if (worker_.joinable()) worker_.join();

    std::lock_guard<std::mutex> lock(mu_);
    for (auto& [id, e] : experts_) {
        if (e.vram_buf != 0 && ctx_) {
            vkpool_buffer_free(ctx_, e.vram_buf);
            e.vram_buf = 0;
        }
    }
    experts_.clear();
    lru_order_.clear();
}

vkpool_result_t TieredPrefetcher::register_expert(
    uint64_t expert_id,
    const void* host_data,
    size_t size_bytes,
    bool pinned
) {
    if (!ctx_ || !host_data || size_bytes == 0) return VKPOOL_ERR_INVALID_ARG;

    std::unique_lock<std::mutex> lock(mu_);
    if (experts_.find(expert_id) != experts_.end()) {
        return VKPOOL_ERR_INVALID_ARG;
    }

    ExpertEntry entry{};
    entry.id = expert_id;
    entry.ram_backing.resize(size_bytes);
    std::memcpy(entry.ram_backing.data(), host_data, size_bytes);
    entry.pinned = pinned;

    experts_[expert_id] = std::move(entry);

    if (pinned) {
        // Pinned experts are immediately loaded and locked in VRAM
        return ensure_loaded_locked(expert_id, lock, false);
    }
    return VKPOOL_OK;
}

void TieredPrefetcher::prefetch_async(uint64_t expert_id) {
    {
        std::lock_guard<std::mutex> lock(mu_);
        auto it = experts_.find(expert_id);
        if (it == experts_.end() || it->second.vram_buf != 0 || it->second.loading) {
            return;
        }
        prefetch_queue_.push_back(expert_id);
    }
    prefetch_cv_.notify_one();
}

vkpool_result_t TieredPrefetcher::acquire_expert(uint64_t expert_id, vkpool_buffer_id_t* out_buf) {
    if (!out_buf) return VKPOOL_ERR_INVALID_ARG;

    std::unique_lock<std::mutex> lock(mu_);
    auto it = experts_.find(expert_id);
    if (it == experts_.end()) return VKPOOL_ERR_NOT_FOUND;

    // Wait if background prefetch worker is currently loading this expert
    while (it->second.loading) {
        cv_.wait(lock);
        it = experts_.find(expert_id);
        if (it == experts_.end()) return VKPOOL_ERR_NOT_FOUND;
    }

    if (it->second.vram_buf != 0) {
        ++stats_.cache_hits;
        if (!it->second.pinned && it->second.in_lru) {
            lru_order_.erase(it->second.lru_it);
            lru_order_.push_front(expert_id);
            it->second.lru_it = lru_order_.begin();
        }
        *out_buf = it->second.vram_buf;
        return VKPOOL_OK;
    }

    vkpool_result_t res = ensure_loaded_locked(expert_id, lock, false);
    if (res != VKPOOL_OK) return res;

    *out_buf = experts_[expert_id].vram_buf;
    return VKPOOL_OK;
}

void TieredPrefetcher::evict_until_fits_locked(size_t needed_bytes) {
    while (vram_used_ + needed_bytes > vram_budget_ && !lru_order_.empty()) {
        const uint64_t victim_id = lru_order_.back();
        lru_order_.pop_back();
        auto vit = experts_.find(victim_id);
        if (vit == experts_.end()) continue;
        auto& victim = vit->second;
        victim.in_lru = false;
        if (victim.vram_buf != 0) {
            vkpool_buffer_free(ctx_, victim.vram_buf);
            victim.vram_buf = 0;
            const size_t sz = victim.ram_backing.size();
            vram_used_ = (vram_used_ >= sz) ? (vram_used_ - sz) : 0;
            ++stats_.evictions;
        }
    }
    stats_.current_vram_used_bytes = vram_used_;
}

vkpool_result_t TieredPrefetcher::ensure_loaded_locked(
    uint64_t expert_id,
    std::unique_lock<std::mutex>& lock,
    bool is_prefetch
) {
    auto it = experts_.find(expert_id);
    if (it == experts_.end()) return VKPOOL_ERR_NOT_FOUND;
    if (it->second.vram_buf != 0) return VKPOOL_OK;

    const size_t sz = it->second.ram_backing.size();
    if (sz > vram_budget_) return VKPOOL_ERR_OOM;

    evict_until_fits_locked(sz);
    it->second.loading = true;

    // Copy pointer/size; ram_backing is immutable after registration
    const void* src_ptr = it->second.ram_backing.data();
    lock.unlock();

    vkpool_buffer_id_t buf = 0;
    vkpool_result_t res = vkpool_buffer_alloc(ctx_, sz, VKPOOL_HINT_WEIGHT_PINNED, &buf);
    if (res == VKPOOL_OK) {
        res = vkpool_buffer_upload(ctx_, buf, src_ptr, sz, 0);
        if (res != VKPOOL_OK) {
            vkpool_buffer_free(ctx_, buf);
            buf = 0;
        }
    }

    lock.lock();
    auto it2 = experts_.find(expert_id);
    if (it2 != experts_.end()) {
        it2->second.loading = false;
        if (res == VKPOOL_OK) {
            it2->second.vram_buf = buf;
            vram_used_ += sz;
            if (!it2->second.pinned) {
                lru_order_.push_front(expert_id);
                it2->second.lru_it = lru_order_.begin();
                it2->second.in_lru = true;
            }
            if (is_prefetch) {
                ++stats_.async_prefetches;
            } else {
                ++stats_.cache_misses;
            }
            stats_.bytes_streamed_from_ram += sz;
            stats_.current_vram_used_bytes = vram_used_;
        }
    } else if (buf != 0) {
        vkpool_buffer_free(ctx_, buf);
    }

    cv_.notify_all();
    return res;
}

void TieredPrefetcher::worker_loop() {
    std::unique_lock<std::mutex> lock(mu_);
    while (true) {
        prefetch_cv_.wait(lock, [&]() { return stop_worker_ || !prefetch_queue_.empty(); });
        if (stop_worker_) break;

        const uint64_t id = prefetch_queue_.front();
        prefetch_queue_.pop_front();

        auto it = experts_.find(id);
        if (it != experts_.end() && it->second.vram_buf == 0 && !it->second.loading) {
            (void)ensure_loaded_locked(id, lock, true);
        }
    }
}

PrefetcherStats TieredPrefetcher::stats() const {
    std::lock_guard<std::mutex> lock(mu_);
    return stats_;
}

} // namespace vkpool
