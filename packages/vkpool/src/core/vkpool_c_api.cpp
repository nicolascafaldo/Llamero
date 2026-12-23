#include "vkpool/pool_engine.hpp"
#include "vkpool/vkpool.h"

#include <cstdlib>
#include <cstring>

struct vkpool_context_s {
    vkpool::PoolEngine engine;
};

namespace {

uint32_t env_u32(const char* name, uint32_t fallback) {
    const char* v = std::getenv(name);
    if (!v || !*v) return fallback;
    char* end = nullptr;
    unsigned long parsed = std::strtoul(v, &end, 10);
    return (end == v) ? fallback : static_cast<uint32_t>(parsed);
}

float env_float(const char* name, float fallback) {
    const char* v = std::getenv(name);
    if (!v || !*v) return fallback;
    char* end = nullptr;
    float parsed = std::strtof(v, &end);
    return (end == v) ? fallback : parsed;
}

} // namespace

extern "C" {

void vkpool_config_default(vkpool_config_t* out_cfg) {
    if (!out_cfg) return;
    std::memset(out_cfg, 0, sizeof(*out_cfg));
    out_cfg->placement_policy = VKPOOL_PLACE_SEQUENTIAL_WATERMARK;
    out_cfg->gpu_watermark = env_float("VKPOOL_WATERMARK", 0.90f);
    out_cfg->staging_chunk_bytes =
        static_cast<size_t>(env_u32("VKPOOL_STAGING_MB", 32)) * 1024ULL * 1024ULL;
    out_cfg->staging_ring_depth = env_u32("VKPOOL_RING_DEPTH", 4);
    out_cfg->enable_dmabuf_p2p = env_u32("VKPOOL_DMABUF_P2P", 1) != 0 ? 1 : 0;
    out_cfg->enable_host_overflow = env_u32("VKPOOL_HOST_OVERFLOW", 1) != 0 ? 1 : 0;
    out_cfg->host_overflow_limit_bytes = 0; // auto
    out_cfg->simulate_multi_gpu_count = env_u32("VKPOOL_SIMULATE_MULTI_GPU", 0);
}

vkpool_result_t vkpool_create(const vkpool_config_t* cfg, vkpool_context_t* out_ctx) {
    if (!out_ctx) return VKPOOL_ERR_INVALID_ARG;
    vkpool_config_t effective{};
    if (cfg) {
        effective = *cfg;
    } else {
        vkpool_config_default(&effective);
    }

    auto* ctx = new (std::nothrow) vkpool_context_s();
    if (!ctx) return VKPOOL_ERR_OOM;

    vkpool_result_t res = ctx->engine.initialize(effective, VK_NULL_HANDLE);
    if (res != VKPOOL_OK) {
        delete ctx;
        return res;
    }
    *out_ctx = ctx;
    return VKPOOL_OK;
}

void vkpool_destroy(vkpool_context_t ctx) {
    if (!ctx) return;
    ctx->engine.shutdown();
    delete ctx;
}

uint32_t vkpool_get_device_count(vkpool_context_t ctx) {
    return ctx ? ctx->engine.device_count() : 0;
}

vkpool_result_t vkpool_get_device_info(vkpool_context_t ctx, uint32_t index, vkpool_device_info_t* out_info) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.get_device_info(index, out_info);
}

vkpool_result_t vkpool_get_telemetry(vkpool_context_t ctx, vkpool_telemetry_t* out_telemetry) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.get_telemetry(out_telemetry);
}

vkpool_result_t vkpool_buffer_alloc(
    vkpool_context_t ctx,
    size_t size_bytes,
    vkpool_buffer_hint_t hint,
    vkpool_buffer_id_t* out_id
) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.alloc_buffer(size_bytes, hint, out_id);
}

vkpool_result_t vkpool_buffer_free(vkpool_context_t ctx, vkpool_buffer_id_t id) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.free_buffer(id);
}

int32_t vkpool_buffer_home_device(vkpool_context_t ctx, vkpool_buffer_id_t id) {
    if (!ctx) return -2;
    return ctx->engine.buffer_home_device(id);
}

vkpool_result_t vkpool_buffer_upload(
    vkpool_context_t ctx,
    vkpool_buffer_id_t id,
    const void* src,
    size_t size_bytes,
    size_t dst_offset
) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.upload_buffer(id, src, size_bytes, dst_offset);
}

vkpool_result_t vkpool_buffer_download(
    vkpool_context_t ctx,
    vkpool_buffer_id_t id,
    void* dst,
    size_t size_bytes,
    size_t src_offset
) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.download_buffer(id, dst, size_bytes, src_offset);
}

vkpool_result_t vkpool_buffer_copy(
    vkpool_context_t ctx,
    vkpool_buffer_id_t src_id,
    size_t src_offset,
    vkpool_buffer_id_t dst_id,
    size_t dst_offset,
    size_t size_bytes
) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.copy_buffer(src_id, src_offset, dst_id, dst_offset, size_bytes);
}

vkpool_result_t vkpool_dispatch_spirv(
    vkpool_context_t ctx,
    const uint32_t* spirv_code,
    size_t spirv_byte_size,
    const char* entry_point,
    const vkpool_buffer_id_t* buffer_ids,
    const int* buffer_is_written,
    uint32_t buffer_count,
    const void* push_constants,
    uint32_t push_constant_bytes,
    uint32_t group_x,
    uint32_t group_y,
    uint32_t group_z
) {
    if (!ctx) return VKPOOL_ERR_INVALID_ARG;
    return ctx->engine.dispatch_spirv(
        spirv_code,
        spirv_byte_size,
        entry_point,
        buffer_ids,
        buffer_is_written,
        buffer_count,
        push_constants,
        push_constant_bytes,
        group_x,
        group_y,
        group_z
    );
}

} // extern "C"
