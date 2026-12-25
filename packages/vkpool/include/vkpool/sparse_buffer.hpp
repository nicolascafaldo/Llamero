#pragma once

#include "vkpool/vkpool.h"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace vkpool {

/**
 * Tier 4A: Sparse Virtual Buffers
 *
 * Presents a single contiguous logical buffer (`total_bytes`, e.g. 28 GiB)
 * larger than any individual GPU's VRAM (16 GiB) by page-mapping fixed-size
 * chunks across GPU 0, GPU 1, ..., and host overflow seamlessly.
 */
class SparseVirtualBuffer {
public:
    SparseVirtualBuffer() = default;
    ~SparseVirtualBuffer();

    SparseVirtualBuffer(const SparseVirtualBuffer&) = delete;
    SparseVirtualBuffer& operator=(const SparseVirtualBuffer&) = delete;

    vkpool_result_t allocate(
        vkpool_context_t ctx,
        size_t total_bytes,
        size_t page_bytes,
        vkpool_buffer_hint_t hint = VKPOOL_HINT_WEIGHT_PINNED
    );

    void free();

    vkpool_result_t upload(const void* src, size_t size_bytes, size_t dst_offset);
    vkpool_result_t download(void* dst, size_t size_bytes, size_t src_offset) const;

    size_t total_bytes() const { return total_bytes_; }
    size_t page_bytes() const { return page_bytes_; }
    size_t page_count() const { return pages_.size(); }

    /** Returns the home GPU index [0..N-1] (or -1 for host overflow) of each page. */
    std::vector<int32_t> page_home_devices() const;
    vkpool_buffer_id_t page_buffer_id(size_t page_idx) const;

private:
    struct PageEntry {
        vkpool_buffer_id_t buf_id = 0;
        size_t size = 0;
        int32_t home_device = -1;
    };

    vkpool_context_t ctx_ = nullptr;
    size_t total_bytes_ = 0;
    size_t page_bytes_ = 0;
    std::vector<PageEntry> pages_;
};

} // namespace vkpool
