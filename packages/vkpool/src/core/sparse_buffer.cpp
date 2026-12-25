#include "vkpool/sparse_buffer.hpp"

#include <algorithm>
#include <cstdint>

namespace vkpool {

SparseVirtualBuffer::~SparseVirtualBuffer() {
    free();
}

vkpool_result_t SparseVirtualBuffer::allocate(
    vkpool_context_t ctx,
    size_t total_bytes,
    size_t page_bytes,
    vkpool_buffer_hint_t hint
) {
    free();
    if (!ctx || total_bytes == 0 || page_bytes == 0) return VKPOOL_ERR_INVALID_ARG;

    ctx_ = ctx;
    total_bytes_ = total_bytes;
    page_bytes_ = page_bytes;

    size_t offset = 0;
    while (offset < total_bytes) {
        const size_t sz = std::min(page_bytes, total_bytes - offset);
        vkpool_buffer_id_t id = 0;
        vkpool_result_t res = vkpool_buffer_alloc(ctx_, sz, hint, &id);
        if (res != VKPOOL_OK) {
            free();
            return res;
        }
        PageEntry p{};
        p.buf_id = id;
        p.size = sz;
        p.home_device = vkpool_buffer_home_device(ctx_, id);
        pages_.push_back(p);
        offset += sz;
    }

    return VKPOOL_OK;
}

void SparseVirtualBuffer::free() {
    if (ctx_) {
        for (const auto& p : pages_) {
            if (p.buf_id != 0) {
                vkpool_buffer_free(ctx_, p.buf_id);
            }
        }
    }
    pages_.clear();
    ctx_ = nullptr;
    total_bytes_ = 0;
    page_bytes_ = 0;
}

vkpool_result_t SparseVirtualBuffer::upload(const void* src, size_t size_bytes, size_t dst_offset) {
    if (!ctx_ || !src || dst_offset + size_bytes > total_bytes_) return VKPOOL_ERR_INVALID_ARG;
    const auto* bytes = static_cast<const uint8_t*>(src);

    size_t remaining = size_bytes;
    size_t cur_dst = dst_offset;
    size_t src_off = 0;

    while (remaining > 0) {
        const size_t page_idx = cur_dst / page_bytes_;
        const size_t in_page_off = cur_dst % page_bytes_;
        const auto& page = pages_.at(page_idx);
        const size_t chunk = std::min(remaining, page.size - in_page_off);

        vkpool_result_t res = vkpool_buffer_upload(ctx_, page.buf_id, bytes + src_off, chunk, in_page_off);
        if (res != VKPOOL_OK) return res;

        remaining -= chunk;
        cur_dst += chunk;
        src_off += chunk;
    }
    return VKPOOL_OK;
}

vkpool_result_t SparseVirtualBuffer::download(void* dst, size_t size_bytes, size_t src_offset) const {
    if (!ctx_ || !dst || src_offset + size_bytes > total_bytes_) return VKPOOL_ERR_INVALID_ARG;
    auto* bytes = static_cast<uint8_t*>(dst);

    size_t remaining = size_bytes;
    size_t cur_src = src_offset;
    size_t dst_off = 0;

    while (remaining > 0) {
        const size_t page_idx = cur_src / page_bytes_;
        const size_t in_page_off = cur_src % page_bytes_;
        const auto& page = pages_.at(page_idx);
        const size_t chunk = std::min(remaining, page.size - in_page_off);

        vkpool_result_t res = vkpool_buffer_download(ctx_, page.buf_id, bytes + dst_off, chunk, in_page_off);
        if (res != VKPOOL_OK) return res;

        remaining -= chunk;
        cur_src += chunk;
        dst_off += chunk;
    }
    return VKPOOL_OK;
}

std::vector<int32_t> SparseVirtualBuffer::page_home_devices() const {
    std::vector<int32_t> out;
    out.reserve(pages_.size());
    for (const auto& p : pages_) out.push_back(p.home_device);
    return out;
}

vkpool_buffer_id_t SparseVirtualBuffer::page_buffer_id(size_t page_idx) const {
    if (page_idx >= pages_.size()) return 0;
    return pages_[page_idx].buf_id;
}

} // namespace vkpool
